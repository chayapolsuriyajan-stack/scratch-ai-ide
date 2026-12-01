// WebSocket server the IDE page connects to (gui-bridge/bridge-client.js). Requests are
// {id, method, params}, and the page replies with {id, result} or {id, error}.
import {WebSocketServer} from 'ws';

export const BRIDGE_PORT = Number(process.env.SCRATCH_IDE_BRIDGE_PORT || 7780);

let page = null;
let nextId = 1;
const pending = new Map();

// Binding to loopback doesn't stop web pages: any site open in the user's browser can dial
// ws://127.0.0.1 and pose as the IDE. Browsers always send Origin, so require a local one
// (non-browser clients send none).
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export const startBridge = () => {
    const wss = new WebSocketServer({
        host: '127.0.0.1',
        port: BRIDGE_PORT,
        verifyClient: ({origin}) => !origin || LOCAL_ORIGIN.test(origin)
    });
    wss.on('connection', ws => {
        page = ws; // newest tab wins
        ws.on('message', raw => {
            let msg;
            try {
                msg = JSON.parse(raw.toString());
            } catch {
                return; // a malformed frame must not crash the server
            }
            const p = pending.get(msg?.id);
            if (!p) return;
            pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error));
            else p.resolve(msg.result);
        });
        ws.on('close', () => {
            if (page === ws) page = null;
        });
    });
    wss.on('error', e => console.error(`[bridge] ${e.message}`));
    return wss;
};

export const isConnected = () => !!page && page.readyState === page.OPEN;

export const call = (method, params = {}, timeoutMs = 60000) => new Promise((resolve, reject) => {
    if (!isConnected()) {
        reject(new Error('The Scratch AI IDE is not open. Start it (npm start in gui/) and open http://localhost:8601'));
        return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`IDE did not answer "${method}" within ${timeoutMs / 1000}s`));
    }, timeoutMs);
    pending.set(id, {resolve, reject, timer});
    page.send(JSON.stringify({id, method, params}));
});
