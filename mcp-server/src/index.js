#!/usr/bin/env node
// Scratch AI IDE MCP server (stdio). Lets an AI read, edit, run and export projects in the
// live IDE. The code representation is goboscript: a project is a folder of .gs files that can
// be edited like any other source code, then pushed (compiled + hot-reloaded) into the IDE.
import fs from 'node:fs/promises';
import path from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {startBridge, call, isConnected, BRIDGE_PORT} from './bridge.js';
import {PATHS, decompile, compile, carryState, checkVanilla, readSources, tempDir} from './gobo.js';

const DEFAULT_DIR = path.join(PATHS.workspace, 'current');
const resolveDir = dir => (dir ? path.resolve(PATHS.root, dir) : DEFAULT_DIR);

const text = obj => ({content: [{type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)}]});
const fail = e => ({isError: true, content: [{type: 'text', text: e.message || String(e)}]});
const tool = fn => async args => {
    try {
        return await fn(args);
    } catch (e) {
        return fail(e);
    }
};

const pullLive = async () => Buffer.from((await call('saveProject', {}, 120000)).sb3, 'base64');

// compile `dir`, optionally carry runtime state over from the live project, load into the IDE
const push = async (dir, keepState) => {
    const {sb3: compiled, log} = await compile(dir);
    let sb3 = compiled;
    let carried = 0;
    if (keepState) ({sb3, carried} = await carryState(compiled, await pullLive()));
    await call('loadProject', {sb3: sb3.toString('base64')}, 120000);
    const info = await call('info');
    return {loaded: true, dir, carriedValues: carried, compiler: log.split('\n').slice(-3).join('\n'),
        targets: info.targets, gpu: info.gpu.active};
};

const server = new McpServer({name: 'scratch-ai-ide', version: '0.1.0'}, {
    instructions: [
        'Controls a live Scratch 3 IDE (TurboWarp-based) in the browser. Code is goboscript text',
        '(https://aspiz.uk/goboscript/docs): one folder per project, stage.gs + one <Sprite>.gs per sprite,',
        'assets/ for costumes/sounds, goboscript.toml for layer order.',
        'Workflow: project_pull -> edit the .gs files on disk with normal file tools -> project_push',
        '(compiles and hot-reloads; variable/list values are kept). Or use project_write for small edits.',
        'Then run_green_flag / broadcast / get_vars / screenshot_stage to verify, export_sb3 to save a',
        'vanilla-Scratch-3-compatible file. Custom blocks named gpu_* may run on the GPU (see gpu_status).'
    ].join(' ')
});

server.registerTool('ide_status', {
    description: 'Is the IDE connected? Lists sprites, block counts, running threads, turbo mode and GPU accelerator state.'
}, tool(async () => text(isConnected() ? await call('info') :
    {connected: false, hint: `open the IDE (http://localhost:8601); bridge listens on ws://127.0.0.1:${BRIDGE_PORT}`})));

server.registerTool('project_pull', {
    description: 'Decompile the live IDE project into a goboscript folder on disk (default workspace/current) ' +
        'and return the source text. Edit those files, then call project_push.',
    inputSchema: {dir: z.string().optional().describe('target folder, relative to the repo root'),
        include_source: z.boolean().default(true)}
}, tool(async ({dir, include_source}) => {
    const out = resolveDir(dir);
    const {truncated} = await decompile(await pullLive(), out);
    const files = await readSources(out);
    return text({dir: out, files: Object.keys(files), largeListsOmittedFromSource: truncated,
        note: truncated.length ? 'large list contents stay in the IDE; project_push keeps them (keep_state)' : undefined,
        source: include_source ? files : undefined});
}));

server.registerTool('project_push', {
    description: 'Compile a goboscript folder and hot-reload it into the IDE. Returns compiler errors verbatim on failure. ' +
        'keep_state (default true) keeps current variable/list values, e.g. a trained model.',
    inputSchema: {dir: z.string().optional(), keep_state: z.boolean().default(true)}
}, tool(async ({dir, keep_state}) => text(await push(resolveDir(dir), keep_state))));

server.registerTool('project_write', {
    description: 'Write/replace goboscript files and hot-reload. Starts from the live IDE project (so edits made by hand ' +
        'in the block editor are kept), overlays the given files, compiles and loads. Paths are relative to the project folder, ' +
        'e.g. "stage.gs", "Player.gs", "goboscript.toml". Use copy_assets to bring in image/sound files from disk.',
    inputSchema: {
        files: z.record(z.string()).describe('path -> full file content'),
        delete_files: z.array(z.string()).default([]),
        copy_assets: z.record(z.string()).default({}).describe('project-relative dest -> absolute source path'),
        from_scratch: z.boolean().default(false).describe('ignore the live project and build only from the given files'),
        keep_state: z.boolean().default(true)
    }
}, tool(async ({files, delete_files, copy_assets, from_scratch, keep_state}) => {
    const dir = await tempDir('write');
    if (!from_scratch) await decompile(await pullLive(), dir);
    for (const f of delete_files) await fs.rm(path.join(dir, f), {force: true});
    for (const [rel, src] of Object.entries(copy_assets)) {
        await fs.mkdir(path.dirname(path.join(dir, rel)), {recursive: true});
        await fs.copyFile(src, path.join(dir, rel));
    }
    for (const [rel, content] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(dir, rel)), {recursive: true});
        await fs.writeFile(path.join(dir, rel), content);
    }
    const result = await push(dir, keep_state && !from_scratch);
    await fs.rm(DEFAULT_DIR, {recursive: true, force: true});
    await fs.cp(dir, DEFAULT_DIR, {recursive: true}); // keep workspace/current in sync with the IDE
    return text({...result, dir: DEFAULT_DIR});
}));

server.registerTool('run_green_flag', {description: 'Click the green flag.'},
    tool(async () => text(await call('greenFlag'))));
server.registerTool('stop', {description: 'Click the stop sign.'}, tool(async () => text(await call('stop'))));
server.registerTool('broadcast', {
    description: 'Send a broadcast message, as if a script ran "broadcast [name]".',
    inputSchema: {name: z.string()}
}, tool(async ({name}) => text(await call('broadcast', {name}))));

server.registerTool('get_vars', {
    description: 'Current values of all variables (lists summarised as length + first items). Sprite-local ones are "Sprite.var".',
    inputSchema: {target: z.string().optional().describe('only this sprite, or "Stage"')}
}, tool(async ({target}) => text(await call('getVars', {target}))));

server.registerTool('get_list', {
    description: 'Read a slice of a list (1-based).',
    inputSchema: {name: z.string(), target: z.string().optional(), start: z.number().int().default(1),
        count: z.number().int().default(100)}
}, tool(async args => text(await call('getList', args))));

server.registerTool('set_var', {
    description: 'Set a variable in the running project.',
    inputSchema: {name: z.string(), value: z.union([z.string(), z.number()]), target: z.string().optional()}
}, tool(async args => text(await call('setVar', args))));

server.registerTool('wait_for_var', {
    description: 'Poll until a variable equals a value (string compare), e.g. wait for status = "Trained! Press PLAY".',
    inputSchema: {name: z.string(), equals: z.union([z.string(), z.number()]), target: z.string().optional(),
        timeout_s: z.number().default(120)}
}, tool(async ({name, equals, target, timeout_s}) => {
    const key = target && target !== 'Stage' ? `${target}.${name}` : name;
    const t0 = Date.now();
    for (;;) {
        const vars = await call('getVars', {target});
        if (String(vars[key]) === String(equals)) return text({reached: true, seconds: (Date.now() - t0) / 1000, vars});
        if (Date.now() - t0 > timeout_s * 1000) return text({reached: false, last: vars[key], vars});
        await new Promise(r => setTimeout(r, 250));
    }
}));

server.registerTool('screenshot_stage', {description: 'PNG snapshot of the stage.'},
    tool(async () => ({content: [{type: 'image', mimeType: 'image/png', data: (await call('screenshot')).png}]})));

server.registerTool('turbo', {
    description: 'Turn turbo mode on/off (runs non-warp loops without waiting for screen refresh).',
    inputSchema: {on: z.boolean()}
}, tool(async ({on}) => text(await call('setTurbo', {on}))));

const asset = kind => tool(async ({sprite, file, name}) => {
    const data = (await fs.readFile(file)).toString('base64');
    const ext = path.extname(file).slice(1);
    const method = kind === 'costume' ? 'addCostume' : 'addSound';
    return text(await call(method, {target: sprite, name: name || path.basename(file, path.extname(file)), ext, data}));
});
server.registerTool('costume_add', {
    description: 'Upload an image file (svg/png/jpg/gif/bmp/webp) as a costume, exactly like the editor\'s Upload Costume button.',
    inputSchema: {file: z.string().describe('absolute path'), sprite: z.string().optional().describe('default: selected sprite; "Stage" for a backdrop'),
        name: z.string().optional()}
}, asset('costume'));
server.registerTool('sound_add', {
    description: 'Upload an audio file (wav/mp3; other formats are converted to wav) as a sound, like Upload Sound.',
    inputSchema: {file: z.string(), sprite: z.string().optional(), name: z.string().optional()}
}, asset('sound'));

server.registerTool('gpu_status', {
    description: 'WebGPU adapter, which gpu_* custom blocks are currently GPU-accelerated, and last run throughput.'
}, tool(async () => text(await call('gpuStatus'))));
server.registerTool('gpu_enable', {
    description: 'Enable/disable the GPU accelerator (disabled = the project\'s own blocks run, as in vanilla Scratch).',
    inputSchema: {on: z.boolean()}
}, tool(async ({on}) => text(await call('setGpu', {on}))));

server.registerTool('export_sb3', {
    description: 'Save the live project as .sb3 and verify it is vanilla Scratch 3 compatible ' +
        '(extensions, opcodes, list limits, assets, and a real load in vanilla scratch-vm).',
    inputSchema: {file: z.string().describe('output path, absolute or relative to the repo root')}
}, tool(async ({file}) => {
    const out = path.resolve(PATHS.root, file);
    const sb3 = await pullLive();
    await fs.mkdir(path.dirname(out), {recursive: true});
    await fs.writeFile(out, sb3);
    return text({file: out, bytes: sb3.length, compatibility: await checkVanilla(sb3)});
}));

server.registerTool('check_sb3', {
    description: 'Run the vanilla Scratch 3 compatibility check on an .sb3 file on disk.',
    inputSchema: {file: z.string()}
}, tool(async ({file}) => text(await checkVanilla(await fs.readFile(path.resolve(PATHS.root, file))))));

startBridge();
await server.connect(new StdioServerTransport());
