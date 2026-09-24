// End-to-end test over the real MCP protocol: spawns the server over stdio (as Claude Code does),
// waits for the IDE page to connect, pushes the tic-tac-toe project, trains it on the GPU and on
// the blocks, plays a move, and exports a checked .sb3.
// usage: node tests/mcp-e2e.mjs   (with the IDE open at http://localhost:8601)
import {Client} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StdioClientTransport} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = new Client({name: 'e2e', version: '1'});
await client.connect(new StdioClientTransport({command: process.execPath, args: ['mcp-server/src/index.js'], cwd: root}));

const call = async (name, args = {}) => {
    const r = await client.callTool({name, arguments: args}, undefined, {timeout: 900000});
    const body = r.content[0].type === 'text' ? r.content[0].text : `<${r.content[0].type} ${r.content[0].data.length} b64 chars>`;
    if (r.isError) throw new Error(`${name}: ${body}`);
    return body[0] === '{' ? JSON.parse(body) : body;
};
const step = (msg, obj) => console.log(`\n== ${msg}\n${obj === undefined ? '' : JSON.stringify(obj, null, 1).slice(0, 1500)}`);

console.log('tools:', (await client.listTools()).tools.map(t => t.name).join(', '));
for (let i = 0; i < 60; i++) {
    const s = await call('ide_status');
    if (s.connected !== false) break;
    if (i === 59) throw new Error('IDE never connected');
    await new Promise(r => setTimeout(r, 1000));
}

const fs = await import('node:fs/promises');
const src = path.join(root, 'projects', 'tictactoe-rl');
await fs.rm(path.join(root, 'workspace', 'e2e'), {recursive: true, force: true});
await fs.cp(src, path.join(root, 'workspace', 'e2e'), {recursive: true});
step('push tictactoe-rl', await call('project_push', {dir: 'workspace/e2e', keep_state: false}));
await call('turbo', {on: true});
await call('run_green_flag');
step('after flag', await call('wait_for_var', {name: 'status', equals: 'Press TRAIN', timeout_s: 60}).then(r => r.reached));

const train = async label => {
    await call('wait_for_var', {name: 'busy', equals: 0, timeout_s: 120});
    await call('set_var', {name: 'status', value: ''}); // so we don't read a stale "Trained!"
    await call('broadcast', {name: 'train'});
    const t0 = Date.now();
    const r = await call('wait_for_var', {name: 'status', equals: 'Trained! Press PLAY', timeout_s: 600});
    const v = r.vars;
    step(`${label}: reached=${r.reached} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
        {episodes: v.episodes, win: v.win_pct, loss: v.loss_pct, draw: v.draw_pct, accel: v.accel});
};

step('gpu_status', await call('gpu_status'));
await call('set_var', {name: 'batch', value: 16384});
await train('GPU training 40 x 16384');
step('gpu_status after', (await call('gpu_status')).lastRun);

await call('broadcast', {name: 'reset'});
await call('wait_for_var', {name: 'status', equals: 'Brain wiped. Press TRAIN', timeout_s: 60});
await call('gpu_enable', {on: false});
await call('set_var', {name: 'batch', value: 1024});
await train('BLOCKS training 40 x 1024 (GPU disabled)');
await call('gpu_enable', {on: true});

await call('wait_for_var', {name: 'busy', equals: 0, timeout_s: 120});
await call('broadcast', {name: 'play'});
await new Promise(r => setTimeout(r, 500));
step('AI opening move', (await call('get_list', {name: 'board'})).items);
step('screenshot', await call('screenshot_stage'));
step('export', await call('export_sb3', {file: 'workspace/e2e-export.sb3'}));
await client.close();
process.exit(0);
