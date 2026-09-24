// GPU accelerator for Scratch custom blocks.
//
// A kernel is registered against a custom block's proccode (e.g. "gpu_train_batch n: %s"). When
// WebGPU is available and the loaded project has everything the kernel needs, the kernel is
// installed as a TurboWarp "addon block". Addon blocks override the custom block's definition in
// both the interpreter and the compiler, and a returned Promise pauses the calling Scratch thread.
// Otherwise the project's own blocks run unchanged. Nothing is written into the saved .sb3,
// so exports stay vanilla Scratch 3.

import {TicTacToeReinforceKernel, THETA_LEN} from './tictactoe-reinforce.js';

const defs = [];
const state = {
    webgpu: false,
    adapter: null,
    error: null,
    enabled: true,
    active: [], // proccodes currently overridden
    lastRun: null // {proccode, episodes, ms, episodesPerMin}
};
let device = null;
let vmRef = null;

/**
 * @param {object} def
 * @param {string} def.proccode custom block proccode to override
 * @param {string[]} def.arguments argument names, in order
 * @param {function(Target): boolean} def.matches does the loaded project have what the kernel needs?
 * @param {function(GPUDevice): Promise<object>} def.create build GPU resources once
 * @param {function(object, object, Target): Promise<number>} def.run (instance, args, stage) => episodes processed
 */
export const registerGpuKernel = def => {
    defs.push({...def, instance: null});
    if (vmRef) sync();
};

export const gpuStatus = () => ({...state, registered: defs.map(d => d.proccode)});

export const setGpuEnabled = on => {
    state.enabled = !!on;
    sync();
    return gpuStatus();
};

const uninstall = proccode => {
    delete vmRef.runtime.addonBlocks[proccode];
};

// Install or remove each kernel's override to match the current project and settings.
const sync = () => {
    if (!vmRef) return;
    const stage = vmRef.runtime.getTargetForStage();
    const active = [];
    for (const def of defs) {
        const on = state.enabled && device && def.instance && stage && def.matches(stage);
        if (on) {
            vmRef.runtime.addAddonBlock({
                procedureCode: def.proccode,
                arguments: def.arguments,
                hidden: true,
                callback: args => runKernel(def, args)
            });
            active.push(def.proccode);
        } else {
            uninstall(def.proccode);
        }
    }
    vmRef.runtime.resetAllCaches(); // recompile scripts so they pick up the change
    state.active = active;
};

const runKernel = async (def, args) => {
    const stage = vmRef.runtime.getTargetForStage();
    const t0 = performance.now();
    const episodes = await def.run(def.instance, args, stage);
    const ms = performance.now() - t0;
    state.lastRun = {proccode: def.proccode, episodes, ms: +ms.toFixed(2),
        episodesPerMin: Math.round(episodes / ms * 60000)};
};

export const installGpuAccelerator = async vm => {
    vmRef = vm;
    // Re-check whenever the set of targets changes (project load, sprite add/delete).
    vm.on('targetsUpdate', () => sync());
    vm.runtime.on('PROJECT_START', () => sync());
    try {
        if (!navigator.gpu) throw new Error('WebGPU not available in this browser');
        const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
        if (!adapter) throw new Error('no WebGPU adapter');
        device = await adapter.requestDevice();
        const info = adapter.info || {};
        state.adapter = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'unknown';
        state.webgpu = true;
        device.lost.then(e => {
            state.webgpu = false;
            state.error = `GPU device lost: ${e.message}`;
            device = null;
            sync();
        });
        for (const def of defs) def.instance = await def.create(device);
    } catch (e) {
        state.error = e.message;
    }
    sync();
};

// ---- tic-tac-toe REINFORCE (projects/tictactoe-rl) ----

const varOf = (stage, name) => stage.lookupVariableByNameAndType(name, '', true);
const listOf = (stage, name) => stage.lookupVariableByNameAndType(name, 'list', true);
const NEEDED_VARS = ['alpha', 'opp_mode', 'baseline', 'bw', 'bl', 'bd', 'gsum', 'accel'];

registerGpuKernel({
    proccode: 'gpu_train_batch n: %s',
    arguments: ['n'],
    matches: stage => NEEDED_VARS.every(n => varOf(stage, n)) && !!listOf(stage, 'theta'),
    create: dev => TicTacToeReinforceKernel.create(dev),
    run: async (kernel, args, stage) => {
        const n = Math.min(Math.floor(Number(args.n) || 0), 4000000);
        const theta = listOf(stage, 'theta');
        if (n < 1 || theta.value.length !== THETA_LEN) return 0;
        const num = name => Number(varOf(stage, name).value) || 0;
        const baseline = num('baseline');
        const r = await kernel.run({
            theta: Float32Array.from(theta.value, Number),
            n,
            oppMode: Math.max(0, Math.min(2, Math.round(num('opp_mode')))),
            baseline,
            alpha: num('alpha')
        });
        theta.value = Array.from(r.theta);
        theta._monitorUpToDate = false;
        const gsum = r.wins - r.losses;
        varOf(stage, 'bw').value = r.wins;
        varOf(stage, 'bl').value = r.losses;
        varOf(stage, 'bd').value = r.draws;
        varOf(stage, 'gsum').value = gsum;
        varOf(stage, 'baseline').value = baseline + 0.1 * (gsum / n - baseline);
        varOf(stage, 'accel').value = 'GPU';
        return n;
    }
});
