// goboscript (.gs -> .sb3) and sb2gs (.sb3 -> .gs) wrappers, plus the project.json helpers
// used by hot reload and the export check.
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PATHS = {
    root: ROOT,
    goboscript: process.env.GOBOSCRIPT || path.join(ROOT, 'tools', 'goboscript', 'goboscript.exe'),
    sb2gs: process.env.SB2GS || 'sb2gs',
    workspace: path.join(ROOT, 'workspace'),
    vanillaCheck: path.join(ROOT, 'tests', 'vanilla-load.js')
};

const run = (cmd, args, opts = {}) => new Promise(resolve => {
    execFile(cmd, args, {maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts}, (err, stdout, stderr) => {
        resolve({code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr,
            spawnError: err && err.code === 'ENOENT' ? `${cmd} not found` : null});
    });
});

export const tempDir = prefix => fs.mkdtemp(path.join(os.tmpdir(), `scratch-ai-ide-${prefix}-`));

// Lists longer than this are emptied before decompiling, so the .gs text stays readable.
// Hot reload restores their runtime contents (see carryState).
const MAX_LIST_IN_SOURCE = 200;

/** sb3 bytes -> goboscript project directory (overwritten). */
export const decompile = async (sb3, outDir) => {
    const zip = await JSZip.loadAsync(sb3);
    const project = JSON.parse(await zip.file('project.json').async('string'));
    const truncated = [];
    for (const [index, t] of project.targets.entries()) {
        // sb2gs needs fields that some writers (goboscript itself, a VM without a renderer) omit
        const defaults = t.isStage ?
            {volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null} :
            {volume: 100, layerOrder: index, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false,
                rotationStyle: 'all around'};
        for (const [k, v] of Object.entries(defaults)) if (!(k in t)) t[k] = v;
        for (const c of t.costumes || []) {
            if (c.rotationCenterX !== undefined && c.rotationCenterY !== undefined) continue;
            let w = 0, h = 0;
            if (c.dataFormat === 'svg' && zip.file(c.md5ext)) {
                const svg = await zip.file(c.md5ext).async('string');
                w = parseFloat((svg.match(/<svg[^>]*\swidth="([\d.]+)/) || [])[1]) || 0;
                h = parseFloat((svg.match(/<svg[^>]*\sheight="([\d.]+)/) || [])[1]) || 0;
            }
            c.rotationCenterX = w / 2;
            c.rotationCenterY = h / 2;
        }
        for (const b of Object.values(t.blocks || {})) {
            if (Array.isArray(b)) continue;
            b.fields = b.fields || {};
            b.inputs = b.inputs || {};
        }
        for (const [, list] of Object.entries(t.lists || {})) {
            if (list[1].length > MAX_LIST_IN_SOURCE) {
                truncated.push(`${t.name}.${list[0]} (${list[1].length} items)`);
                list[1] = [];
            }
        }
    }
    zip.file('project.json', JSON.stringify(project));
    const tmp = await tempDir('pull');
    const input = path.join(tmp, 'project.sb3');
    await fs.writeFile(input, await zip.generateAsync({type: 'nodebuffer'}));
    await fs.rm(outDir, {recursive: true, force: true});
    const r = await run(PATHS.sb2gs, [input, outDir]);
    if (r.code !== 0) throw new Error(`sb2gs failed: ${r.spawnError || r.stderr || r.stdout}`);
    // goboscript 3.2.1 can't parse negative literals in top-level sprite properties (`set_y -110;`,
    // fixed on goboscript master). Quote them; compile() turns them back into numbers.
    for (const f of await fs.readdir(outDir)) {
        if (!f.endsWith('.gs')) continue;
        const p = path.join(outDir, f);
        const src = await fs.readFile(p, 'utf8');
        const fixed = src.replace(/^(set_\w+|point_in_direction) (-[\d.]+);/gm, '$1 "$2";');
        if (fixed !== src) await fs.writeFile(p, fixed);
    }
    return {truncated};
};

/** goboscript project directory -> sb3 bytes. Throws with compiler diagnostics on failure. */
export const compile = async srcDir => {
    // goboscript 3.2.1 emits string initial values unquoted (`var s = "hi";` -> ["s",hi], invalid JSON).
    // Compile a copy with those initialisers set to 0, then patch the strings back in by name.
    const buildDir = await tempDir('build');
    const dir = path.join(buildDir, path.basename(srcDir));
    await fs.cp(srcDir, dir, {recursive: true});
    const stringInits = {}; // "<target>/<var>" -> string
    for (const f of await fs.readdir(dir)) {
        if (!f.endsWith('.gs')) continue;
        const target = f === 'stage.gs' ? 'Stage' : f.slice(0, -3);
        const p = path.join(dir, f);
        const src = await fs.readFile(p, 'utf8');
        const fixed = src.replace(/^var (\w+) = ("(?:[^"\\]|\\.)*");/gm, (_, name, str) => {
            stringInits[`${target}/${name}`] = JSON.parse(str);
            return `var ${name} = 0;`;
        });
        if (fixed !== src) await fs.writeFile(p, fixed);
    }
    const out = path.join(buildDir, 'out.sb3');
    const r = await run(PATHS.goboscript, ['build', '-i', dir, '-o', out]);
    // report diagnostics against the caller's folder, not the temp copy
    const log = `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, '').split(dir).join(srcDir).trim();
    let sb3;
    try {
        sb3 = await fs.readFile(out);
    } catch {
        throw new Error(`goboscript build failed:\n${r.spawnError || log}`);
    }
    if (r.code !== 0) throw new Error(`goboscript build failed:\n${log}`);
    const zip = await JSZip.loadAsync(sb3);
    const text = await zip.file('project.json').async('string');
    try {
        const project = JSON.parse(text);
        // restore string initialisers, and undo decompile()'s quoting of negative sprite properties
        let changed = false;
        for (const t of project.targets) {
            for (const v of Object.values(t.variables || {})) {
                const key = `${t.isStage ? 'Stage' : t.name}/${v[0]}`;
                if (key in stringInits) {
                    v[1] = stringInits[key];
                    changed = true;
                }
            }
            for (const k of ['x', 'y', 'size', 'direction', 'volume']) {
                if (typeof t[k] === 'string' && t[k].trim() !== '' && !isNaN(t[k])) {
                    t[k] = Number(t[k]);
                    changed = true;
                }
            }
        }
        if (changed) {
            zip.file('project.json', JSON.stringify(project));
            sb3 = await zip.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'});
        }
    } catch (e) {
        throw new Error(`goboscript produced invalid project.json (${e.message})`);
    }
    return {sb3, log};
};

const readProject = async sb3 => {
    const zip = await JSZip.loadAsync(sb3);
    return {zip, project: JSON.parse(await zip.file('project.json').async('string'))};
};

/**
 * Hot-reload support: copy current runtime values of variables/lists (matched by target + name)
 * from the live project into the freshly compiled one, so reloading code keeps trained data.
 */
export const carryState = async (compiledSb3, liveSb3) => {
    const {zip, project} = await readProject(compiledSb3);
    const {project: live} = await readProject(liveSb3);
    let carried = 0;
    for (const t of project.targets) {
        const lt = live.targets.find(x => x.name === t.name && x.isStage === t.isStage);
        if (!lt) continue;
        for (const kind of ['variables', 'lists']) {
            const byName = new Map(Object.values(lt[kind] || {}).map(v => [v[0], v[1]]));
            for (const v of Object.values(t[kind] || {})) {
                if (byName.has(v[0])) {
                    v[1] = byName.get(v[0]);
                    carried++;
                }
            }
        }
    }
    zip.file('project.json', JSON.stringify(project));
    return {sb3: await zip.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'}), carried};
};

const VANILLA_EXTENSIONS = new Set(['pen', 'wedo2', 'music', 'microbit', 'text2speech', 'translate',
    'videoSensing', 'ev3', 'makeymakey', 'boost', 'gdxfor']);
const CORE_PREFIXES = ['motion_', 'looks_', 'sound_', 'event_', 'control_', 'sensing_', 'operator_', 'data_',
    'procedures_', 'argument_', 'note', 'matrix', 'text'];

/** Static + runtime checks that an sb3 will open in vanilla Scratch 3. */
export const checkVanilla = async sb3 => {
    const problems = [];
    const warnings = [];
    let zip, project;
    try {
        ({zip, project} = await readProject(sb3));
    } catch (e) {
        return {ok: false, problems: [`project.json is not valid JSON: ${e.message}`], warnings};
    }
    for (const ext of project.extensions || []) {
        if (!VANILLA_EXTENSIONS.has(ext)) problems.push(`extension "${ext}" does not exist in vanilla Scratch 3`);
    }
    const extPrefixes = [...(project.extensions || [])].map(e => `${e}_`);
    for (const t of project.targets) {
        for (const b of Object.values(t.blocks || {})) {
            if (Array.isArray(b)) continue; // top-level variable/list reporter
            const known = CORE_PREFIXES.concat(extPrefixes).some(p => b.opcode.startsWith(p));
            if (!known) problems.push(`${t.name}: block "${b.opcode}" is not a vanilla Scratch block`);
            if (b.opcode === 'procedures_call' && b.mutation && b.mutation.proccode.startsWith('tw:')) {
                warnings.push(`${t.name}: TurboWarp-only "${b.mutation.proccode}" block does nothing in vanilla Scratch`);
            }
        }
        for (const l of Object.values(t.lists || {})) {
            if (l[1].length > 200000) problems.push(`${t.name}: list "${l[0]}" has ${l[1].length} items (vanilla limit 200000)`);
        }
        for (const asset of [...(t.costumes || []), ...(t.sounds || [])]) {
            if (!zip.file(asset.md5ext)) problems.push(`${t.name}: missing asset file ${asset.md5ext} (${asset.name})`);
        }
    }
    const tmp = path.join(await tempDir('check'), 'p.sb3');
    await fs.writeFile(tmp, sb3);
    const r = await run(process.execPath, [PATHS.vanillaCheck, tmp], {timeout: 120000});
    // scratch-vm prints asset-storage warnings in headless mode; the verdict is the last line
    const vanillaOut = `${r.stdout}${r.stderr}`.trim().split('\n').pop();
    if (r.code !== 0) problems.push(`vanilla scratch-vm failed to load it: ${vanillaOut}`);
    return {ok: problems.length === 0, problems, warnings, vanillaVm: r.code === 0 ? vanillaOut : 'failed'};
};

/** Recursively read all text source files of a goboscript project (for returning to the AI). */
export const readSources = async dir => {
    const out = {};
    const walk = async d => {
        for (const e of await fs.readdir(d, {withFileTypes: true})) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) await walk(p);
            else if (/\.(gs|toml)$/.test(e.name)) out[path.relative(dir, p).split(path.sep).join('/')] = await fs.readFile(p, 'utf8');
        }
    };
    await walk(dir);
    return out;
};
