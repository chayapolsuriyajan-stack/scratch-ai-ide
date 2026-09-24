// In-page side of the MCP bridge. Connects to the MCP server's WebSocket and executes
// JSON-RPC style requests against the live VM: {id, method, params} -> {id, result} | {id, error}.

import {costumeUpload, soundUpload} from '../gui/src/lib/file-uploader.js';
import {gpuStatus, setGpuEnabled} from './gpu/accelerator.js';

const URL = 'ws://127.0.0.1:7780';

const b64ToBytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const bytesToB64 = bytes => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
};
const MIME = {svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    bmp: 'image/bmp', webp: 'image/webp', wav: 'audio/wav', mp3: 'audio/mpeg'};

const findTarget = (vm, name) => {
    if (!name) return vm.editingTarget || vm.runtime.getTargetForStage();
    const t = name === 'Stage' ? vm.runtime.getTargetForStage() : vm.runtime.getSpriteTargetByName(name);
    if (!t) throw new Error(`no sprite named "${name}"`);
    return t;
};

const describeValue = (v, max = 20) => (Array.isArray(v) ?
    {list: true, length: v.length, head: v.slice(0, max)} : v);

const methods = vm => ({
    info: () => ({
        targets: vm.runtime.targets.filter(t => t.isOriginal).map(t => ({
            name: t.getName(), isStage: t.isStage, costumes: t.getCostumes().length,
            sounds: t.getSounds().length, blocks: Object.keys(t.blocks._blocks).length
        })),
        editingTarget: vm.editingTarget && vm.editingTarget.getName(),
        running: vm.runtime.threads.length,
        turbo: vm.runtime.turboMode,
        compiler: vm.runtime.compilerOptions.enabled,
        gpu: gpuStatus()
    }),
    saveProject: async () => ({sb3: bytesToB64(new Uint8Array(await vm.saveProjectSb3('arraybuffer')))}),
    loadProject: async ({sb3}) => {
        vm.stopAll();
        await vm.loadProject(b64ToBytes(sb3).buffer);
        return {ok: true};
    },
    greenFlag: () => { vm.greenFlag(); return {ok: true}; },
    stop: () => { vm.stopAll(); return {ok: true}; },
    broadcast: ({name}) => {
        const threads = vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: name});
        return {started: threads.length};
    },
    getVars: ({target}) => {
        const out = {};
        const collect = t => {
            for (const v of Object.values(t.variables)) {
                if (v.type === 'broadcast_msg') continue;
                out[t.isStage ? v.name : `${t.getName()}.${v.name}`] = describeValue(v.value);
            }
        };
        if (target) collect(findTarget(vm, target));
        else vm.runtime.targets.filter(t => t.isOriginal).forEach(collect);
        return out;
    },
    getList: ({name, target, start = 1, count = 100}) => {
        const t = findTarget(vm, target || 'Stage');
        const list = t.lookupVariableByNameAndType(name, 'list');
        if (!list) throw new Error(`no list named "${name}"`);
        return {length: list.value.length, start, items: list.value.slice(start - 1, start - 1 + count)};
    },
    setVar: ({name, value, target}) => {
        const v = findTarget(vm, target || 'Stage').lookupVariableByNameAndType(name, '');
        if (!v) throw new Error(`no variable named "${name}"`);
        v.value = value;
        return {ok: true};
    },
    // Draw synchronously instead of requestSnapshot(): that waits for the next animation frame,
    // which never comes while the tab is hidden.
    screenshot: () => {
        vm.renderer.draw();
        return {png: vm.renderer.canvas.toDataURL('image/png').split(',')[1], tabHidden: document.hidden};
    },
    setTurbo: ({on}) => { vm.setTurboMode(!!on); return {turbo: vm.runtime.turboMode}; },
    addCostume: ({target, name, ext, data}) => new Promise((resolve, reject) => {
        const t = findTarget(vm, target);
        const type = MIME[ext.toLowerCase()];
        if (!type || type.startsWith('audio')) throw new Error(`unsupported costume type .${ext}`);
        costumeUpload(b64ToBytes(data).buffer, type, vm, costumes => {
            Promise.all(costumes.map((c, i) => {
                c.name = costumes.length > 1 ? `${name}${i + 1}` : name;
                return vm.addCostume(c.md5, c, t.id);
            })).then(() => resolve({added: costumes.length, target: t.getName()}), reject);
        }, err => reject(new Error(String(err))));
    }),
    addSound: ({target, name, ext, data}) => new Promise((resolve, reject) => {
        const t = findTarget(vm, target);
        const type = MIME[ext.toLowerCase()] || 'audio/unknown'; // unknown types get converted to wav
        soundUpload(b64ToBytes(data).buffer, type, vm.runtime.storage, sound => {
            sound.name = name;
            vm.addSound(sound, t.id).then(() => resolve({added: 1, target: t.getName()}), reject);
        }, err => reject(new Error(String(err))));
    }),
    gpuStatus: () => gpuStatus(),
    setGpu: ({on}) => setGpuEnabled(on)
});

export const connectBridge = vm => {
    const handlers = methods(vm);
    const connect = () => {
        let ws;
        try {
            ws = new WebSocket(URL);
        } catch (e) {
            setTimeout(connect, 3000);
            return;
        }
        ws.onmessage = async ev => {
            const {id, method, params} = JSON.parse(ev.data);
            try {
                if (!handlers[method]) throw new Error(`unknown method ${method}`);
                const result = await handlers[method](params || {});
                ws.send(JSON.stringify({id, result}));
            } catch (e) {
                ws.send(JSON.stringify({id, error: e.message || String(e)}));
            }
        };
        ws.onopen = () => ws.send(JSON.stringify({hello: 'scratch-ai-ide', href: location.href}));
        ws.onclose = () => setTimeout(connect, 2000);
    };
    connect();
};
