// MCP upload path test: costume_add (png, svg) + sound_add (wav) -> export -> vanilla check
import {Client} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StdioClientTransport} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = new Client({name: 'assets', version: '1'});
await client.connect(new StdioClientTransport({command: process.execPath, args: ['mcp-server/src/index.js'], cwd: root}));
const call = async (name, args = {}) => {
    const r = await client.callTool({name, arguments: args}, undefined, {timeout: 300000});
    console.log(`${r.isError ? 'ERROR ' : ''}${name}: ${r.content[0].text || r.content[0].type}`.slice(0, 600));
};
for (let i = 0; i < 20; i++) { const r = await client.callTool({name: 'ide_status', arguments: {}}); if (!r.content[0].text.includes('"connected": false')) break; await new Promise(r => setTimeout(r, 1000)); }
const a = f => path.join(root, 'workspace', 'assets-test', f);
await call('costume_add', {file: a('orange.png'), sprite: 'Hud', name: 'orange'});
await call('costume_add', {file: a('star.svg'), sprite: 'Hud', name: 'star'});
await call('sound_add', {file: a('beep.wav'), sprite: 'Hud', name: 'beep'});
await call('export_sb3', {file: 'workspace/assets-export.sb3'});
await client.close();
process.exit(0);
