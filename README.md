# Scratch AI IDE

A Scratch 3 editor that an AI can drive through MCP, with GPU-accelerated custom blocks and
`.sb3` export that opens in vanilla Scratch 3.

- **Editor.** TurboWarp's `scratch-gui` (pinned), so blocks, costumes, sounds, uploads, backdrops and
  `.sb3`/`.sprite3` files all behave exactly as in Scratch 3. Scripts run through TurboWarp's
  compiler, which turns them into JavaScript. Our changes to the editor are a two-line patch
  (`patches/turbowarp-gui.patch`).
- **Code as text.** The AI reads and writes projects as [goboscript](https://github.com/aspizu/goboscript)
  files (`.gs`), a text language that compiles to Scratch blocks. `.gs` → `.sb3` uses goboscript
  3.2.1, and `.sb3` → `.gs` uses [sb2gs](https://github.com/aspizu/sb2gs).
- **MCP server** (`mcp-server/`, stdio). The AI edits `.gs` files on disk like any other source
  code, then `project_push` compiles them and hot-reloads the live editor. Variable and list
  values, such as a trained model, are kept across reloads.
- **GPU blocks** (`gui-bridge/gpu/`). A custom block named `gpu_*` can have a WebGPU kernel
  registered for it. Inside this IDE the kernel replaces the block's own code, through TurboWarp's
  addon-block hook. Anywhere else, including vanilla Scratch, the block's own code runs. Nothing
  about this is saved into the `.sb3`.

**To try the demo without installing anything**, download
[`projects/tictactoe-rl/tictactoe-rl.sb3`](projects/tictactoe-rl/tictactoe-rl.sb3). Open it at
[scratch.mit.edu/create](https://scratch.mit.edu/create) (File → Load from your computer), click the
green flag, then TRAIN, then PLAY vs AI. In vanilla Scratch it trains on the plain blocks, just more
slowly than in this IDE.

## How it fits together

```
Claude Code ──stdio MCP──> mcp-server (Node)
                              ├─ goboscript.exe  (compile .gs -> .sb3)
                              ├─ sb2gs           (decompile .sb3 -> .gs)
                              └─ WebSocket :7780 <── gui-bridge (runs inside the editor page, holds the VM)
Browser: TurboWarp scratch-gui (blocks, costume/sound editors, compiler, WebGL stage)
            └─ gui-bridge/gpu: WebGPU kernels installed as addon blocks for gpu_* custom blocks
```

## Setup

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
cd gui; npx webpack-dev-server        # http://localhost:8601/editor.html
```

`.mcp.json` registers the server, so a Claude Code session opened in this folder gets these tools:
`ide_status`, `project_pull`, `project_push`, `project_write`, `run_green_flag`, `stop`, `broadcast`,
`get_vars`, `get_list`, `set_var`, `wait_for_var`, `screenshot_stage`, `turbo`, `costume_add`,
`sound_add`, `gpu_status`, `gpu_enable`, `export_sb3`, `check_sb3`.

Keep the IDE tab **visible** while it trains. Browsers throttle hidden tabs to about one frame per
second.

## Demo: tic-tac-toe with reinforcement learning (`projects/tictactoe-rl`)

- **The agent.** It plays X with a tabular softmax policy (`theta`: 3^9 board states × 9 cells).
- **The training.** It learns with batched REINFORCE: play a batch of games with the current
  policy, then apply the mean gradient. The training code is `gpu_train_batch n` in `stage.gs`.
- **The opponent.** Click the OPP button to switch between random, smart (wins if it can, else
  blocks, else random) and mixed.
- **The controls.** Click TRAIN, then PLAY vs AI. To make your move, click a cell.

Results measured on an NVIDIA Blackwell GPU:

| Path | Throughput | After training |
|---|---|---|
| WebGPU kernel (batch 16384) | about 25M games/min per batch call (440M/min in the standalone kernel benchmark) | 655k games in 2.7s, 0.2% losses |
| Blocks, TurboWarp compiler | 41k games in 1.1s | 0.7% losses |
| Blocks, vanilla scratch-vm | about 150k games/min | about 2% losses after 10k games |

## Tests

```bash
node tests/mcp-e2e.mjs          # over real MCP: push, GPU train, blocks train, play, screenshot, export+check
node tests/mcp-roundtrip.mjs    # pull live project -> edit .gs -> write back, trained theta preserved
node tests/mcp-assets.mjs       # costume_add png/svg + sound_add wav -> export -> vanilla check
node tests/vanilla-ttt.js projects/tictactoe-rl/tictactoe-rl.sb3 10   # vanilla scratch-vm, no IDE
```

## goboscript 3.2.1 workarounds (handled automatically in `mcp-server/src/gobo.js`)

- **String initial values.** `var x = "text";` is emitted as invalid JSON. The server compiles with
  those set to 0, then patches the strings back in.
- **Negative sprite properties.** `set_y -110;` doesn't parse, so it's quoted after decompiling
  and turned back into a number after compiling.
- **Large lists.** Lists over 200 items are left out of pulled source to keep it readable, and hot
  reload keeps their contents.
- **Local variables.** After a pull, local variables come back as globals such as
  `calc_probs_sum`. Keep hand-written source in `projects/` and push from there.

## License

GPL-3.0, the same license as [TurboWarp's scratch-gui](https://github.com/TurboWarp/scratch-gui), which
this project builds on and imports code from. goboscript and sb2gs are downloaded by `setup.ps1` and
keep their own licenses.
