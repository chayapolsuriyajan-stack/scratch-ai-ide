// project_pull (live IDE -> .gs) -> edit Hud.gs text -> project_write -> verify edit + trained theta kept
import {Client} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StdioClientTransport} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = new Client({name: 'rt', version: '1'});
await client.connect(new StdioClientTransport({command: process.execPath, args: ['mcp-server/src/index.js'], cwd: root}));
const call = async (name, args = {}) => {
    const r = await client.callTool({name, arguments: args}, undefined, {timeout: 300000});
    if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
    return JSON.parse(r.content[0].text);
};
for (let i = 0; i < 20; i++) { const r = await client.callTool({name: 'ide_status', arguments: {}}); if (!r.content[0].text.includes('"connected": false')) break; await new Promise(r => setTimeout(r, 1000)); }
const thetaSum = async () => { const l = await call('get_list', {name: 'theta', start: 1, count: 177147}); return [l.length, l.items.reduce((a, b) => a + Math.abs(+b), 0).toFixed(1)]; };
console.log('theta before (len, sum|x|):', await thetaSum());
const pulled = await call('project_pull', {});
console.log('pulled files:', pulled.files, 'omitted lists:', pulled.largeListsOmittedFromSource);
const hud = pulled.source['Hud.gs'];
console.log('Hud.gs as decompiled:\n' + hud);
const edited = hud.replace('" | games "', '" | AI games "');
if (edited === hud) throw new Error('edit anchor not found');
const w = await call('project_write', {files: {'Hud.gs': edited}});
console.log('write:', {loaded: w.loaded, carried: w.carriedValues, gpu: w.gpu});
console.log('theta after (len, sum|x|):', await thetaSum());
await call('run_green_flag');
await new Promise(r => setTimeout(r, 1500));
const shot = await client.callTool({name: 'screenshot_stage', arguments: {}});
(await import('node:fs')).writeFileSync(path.join(root, 'workspace', 'roundtrip.png'), Buffer.from(shot.content[0].data, 'base64'));
await client.close();
process.exit(0);
