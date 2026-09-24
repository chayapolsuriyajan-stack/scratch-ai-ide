// WebGPU implementation of the `gpu_train_batch n` procedure in projects/tictactoe-rl/stage.gs.
// Same semantics as the blocks: play n episodes with a frozen policy, sum
// adv * (onehot(a) - p) per visited (state, cell), then theta += alpha * sum / n.
// One GPU thread plays one game. Gradients accumulate as fixed-point i32 atomics.

const THETA_LEN = 177147; // 3^9 states * 9 cells
// Fixed-point scale for the i32 gradient atomics. Each contribution is at most 2 in magnitude and a state
// can be hit by all n games, so 2 * n * scale must stay below 2^31.
const MAX_SCALE = 16384;
const scaleFor = n => Math.min(MAX_SCALE, Math.floor(2 ** 30 / (2 * n)));
const WG = 64;

const WGSL = /* wgsl */ `
struct Params { n: u32, seed: u32, opp_mode: u32, pad0: u32, baseline: f32, alpha: f32, scale: f32, pad1: f32 }
@group(0) @binding(0) var<storage, read_write> theta: array<f32>;
@group(0) @binding(1) var<storage, read_write> grad: array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> stats: array<atomic<i32>, 3>;
@group(0) @binding(3) var<uniform> P: Params;

const LINES = array<vec3<u32>, 8>(
  vec3(0u,1u,2u), vec3(3u,4u,5u), vec3(6u,7u,8u), vec3(0u,3u,6u),
  vec3(1u,4u,7u), vec3(2u,5u,8u), vec3(0u,4u,8u), vec3(2u,4u,6u));

var<private> rng: u32;
var<private> board: array<u32, 9>;

fn pcg() -> u32 {
  let s = rng * 747796405u + 2891336453u;
  rng = s;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn rnd() -> f32 { return f32(pcg() >> 8u) / 16777216.0; }

fn state() -> u32 {
  var s = 0u; var p = 1u;
  for (var i = 0u; i < 9u; i++) { s += board[i] * p; p *= 3u; }
  return s;
}

// softmax over legal cells of state s (legal = base-3 digit is 0); max-subtracted for f32 safety
fn probs(s: u32) -> array<f32, 9> {
  var out: array<f32, 9>;
  var mx = -3.0e38; var p = 1u;
  for (var i = 0u; i < 9u; i++) {
    if ((s / p) % 3u == 0u) { mx = max(mx, theta[s * 9u + i]); }
    p *= 3u;
  }
  var sum = 0.0; p = 1u;
  for (var i = 0u; i < 9u; i++) {
    if ((s / p) % 3u == 0u) { out[i] = exp(theta[s * 9u + i] - mx); sum += out[i]; } else { out[i] = -1.0; }
    p *= 3u;
  }
  for (var i = 0u; i < 9u; i++) { if (out[i] >= 0.0) { out[i] /= sum; } }
  return out; // -1 marks illegal
}

fn check(moves: u32) -> u32 {
  var w = 0u;
  for (var k = 0u; k < 8u; k++) {
    let l = LINES[k]; let v = board[l.x];
    if (v != 0u && board[l.y] == v && board[l.z] == v) { w = v; }
  }
  if (w == 0u && moves == 9u) { w = 3u; }
  return w;
}

// same scan order as find_line in stage.gs; returns cell index or 9 (none)
fn find_line(who: u32) -> u32 {
  for (var k = 0u; k < 8u; k++) {
    let l = LINES[k];
    if (board[l.x] == who && board[l.y] == who && board[l.z] == 0u) { return l.z; }
    if (board[l.x] == who && board[l.z] == who && board[l.y] == 0u) { return l.y; }
    if (board[l.y] == who && board[l.z] == who && board[l.x] == 0u) { return l.x; }
  }
  return 9u;
}

@compute @workgroup_size(${WG})
fn play(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= P.n) { return; }
  rng = P.seed ^ (gid.x * 2654435769u); pcg(); pcg();
  for (var i = 0u; i < 9u; i++) { board[i] = 0u; }
  var smart = P.opp_mode;
  if (P.opp_mode == 2u) { smart = select(0u, 1u, rnd() < 0.5); }
  var ts: array<u32, 5>; var ta: array<u32, 5>; var tl = 0u;
  var moves = 0u; var w = 0u;
  loop {
    let s = state();
    let p = probs(s);
    let r = rnd(); var cum = 0.0; var a = 9u; var last = 0u;
    for (var i = 0u; i < 9u; i++) {
      if (p[i] >= 0.0) { last = i; cum += p[i]; if (a == 9u && r < cum) { a = i; } }
    }
    if (a == 9u) { a = last; }
    ts[tl] = s; ta[tl] = a; tl++;
    board[a] = 1u; moves++; w = check(moves);
    if (w != 0u) { break; }
    var o = 9u;
    if (smart == 1u) { o = find_line(2u); if (o == 9u) { o = find_line(1u); } }
    if (o == 9u) { o = min(u32(rnd() * 9.0), 8u); loop { if (board[o] == 0u) { break; } o = min(u32(rnd() * 9.0), 8u); } }
    board[o] = 2u; moves++; w = check(moves);
    if (w != 0u) { break; }
  }
  var g = 0.0;
  if (w == 1u) { g = 1.0; atomicAdd(&stats[0], 1); }
  else if (w == 2u) { g = -1.0; atomicAdd(&stats[1], 1); }
  else { atomicAdd(&stats[2], 1); }
  let adv = g - P.baseline;
  for (var t = 0u; t < tl; t++) {
    let s = ts[t]; let p = probs(s);
    for (var u = 0u; u < 9u; u++) {
      if (p[u] >= 0.0) {
        var d = -p[u];
        if (u == ta[t]) { d = 1.0 - p[u]; }
        atomicAdd(&grad[s * 9u + u], i32(round(adv * d * P.scale)));
      }
    }
  }
}

@compute @workgroup_size(${WG})
fn apply(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= arrayLength(&theta)) { return; }
  let g = atomicExchange(&grad[i], 0);
  if (g != 0) { theta[i] += P.alpha * f32(g) / P.scale / f32(P.n); }
}
`;

export class TicTacToeReinforceKernel {
  static async create (device) {
    const k = new TicTacToeReinforceKernel();
    k.device = device;
    const module = device.createShaderModule({code: WGSL});
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter(m => m.type === 'error');
    if (errors.length) throw new Error('WGSL: ' + errors.map(m => `${m.lineNum}:${m.message}`).join('; '));
    const layout = device.createBindGroupLayout({entries: [0, 1, 2].map(binding => ({
      binding, visibility: GPUShaderStage.COMPUTE, buffer: {type: 'storage'}
    })).concat([{binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: {type: 'uniform'}}])});
    const pl = device.createPipelineLayout({bindGroupLayouts: [layout]});
    k.play = device.createComputePipeline({layout: pl, compute: {module, entryPoint: 'play'}});
    k.apply = device.createComputePipeline({layout: pl, compute: {module, entryPoint: 'apply'}});
    const S = GPUBufferUsage;
    k.theta = device.createBuffer({size: THETA_LEN * 4, usage: S.STORAGE | S.COPY_DST | S.COPY_SRC});
    k.grad = device.createBuffer({size: THETA_LEN * 4, usage: S.STORAGE}); // zero-initialised; apply() re-zeroes
    k.stats = device.createBuffer({size: 16, usage: S.STORAGE | S.COPY_DST | S.COPY_SRC});
    k.params = device.createBuffer({size: 32, usage: S.UNIFORM | S.COPY_DST});
    k.readTheta = device.createBuffer({size: THETA_LEN * 4, usage: S.MAP_READ | S.COPY_DST});
    k.readStats = device.createBuffer({size: 16, usage: S.MAP_READ | S.COPY_DST});
    k.bind = device.createBindGroup({layout, entries: [k.theta, k.grad, k.stats, k.params]
      .map((buffer, binding) => ({binding, resource: {buffer}}))});
    return k;
  }

  /** theta: Float32Array(177147). Returns updated theta plus win/loss/draw counts. */
  async run ({theta, n, oppMode, baseline, alpha, seed = (Math.random() * 2 ** 32) >>> 0}) {
    const d = this.device;
    const p = new ArrayBuffer(32);
    new Uint32Array(p, 0, 4).set([n, seed, oppMode, 0]);
    new Float32Array(p, 16, 4).set([baseline, alpha, scaleFor(n), 0]);
    d.queue.writeBuffer(this.params, 0, p);
    d.queue.writeBuffer(this.theta, 0, theta);
    d.queue.writeBuffer(this.stats, 0, new Int32Array(4));
    const enc = d.createCommandEncoder();
    let pass = enc.beginComputePass();
    pass.setBindGroup(0, this.bind);
    pass.setPipeline(this.play);
    pass.dispatchWorkgroups(Math.ceil(n / WG));
    pass.end();
    pass = enc.beginComputePass();
    pass.setBindGroup(0, this.bind);
    pass.setPipeline(this.apply);
    pass.dispatchWorkgroups(Math.ceil(THETA_LEN / WG));
    pass.end();
    enc.copyBufferToBuffer(this.theta, 0, this.readTheta, 0, THETA_LEN * 4);
    enc.copyBufferToBuffer(this.stats, 0, this.readStats, 0, 16);
    d.queue.submit([enc.finish()]);
    await Promise.all([this.readTheta.mapAsync(GPUMapMode.READ), this.readStats.mapAsync(GPUMapMode.READ)]);
    const out = new Float32Array(this.readTheta.getMappedRange().slice(0));
    const [wins, losses, draws] = new Int32Array(this.readStats.getMappedRange().slice(0));
    this.readTheta.unmap();
    this.readStats.unmap();
    return {theta: out, wins, losses, draws};
  }
}

export {THETA_LEN};
