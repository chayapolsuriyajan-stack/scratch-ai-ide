// push a goboscript folder into the live IDE over MCP (keeps state), green flag, save a screenshot
// usage: node tests/mcp-push.mjs projects/tictactoe-rl out.png
import {Client} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StdioClientTransport} from '../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const client = new Client({name: 'push', version: '1'});
await client.connect(new StdioClientTransport({command: process.execPath, args: ['mcp-server/src/index.js'], cwd: root}));
const call = (name, args = {}) => client.callTool({name, arguments: args}, undefined, {timeout: 300000});
for (let i = 0; i < 20; i++) { const r = await call('ide_status'); if (!r.content[0].text.includes('"connected": false')) break; await new Promise(r => setTimeout(r, 1000)); }
const r = await call('project_push', {dir: process.argv[2]});
console.log(r.content[0].text.slice(0, 400));
await call('run_green_flag');
await new Promise(r => setTimeout(r, 1500));
const shot = await call('screenshot_stage');
fs.writeFileSync(process.argv[3], Buffer.from(shot.content[0].data, 'base64'));
await client.close();
process.exit(0);
