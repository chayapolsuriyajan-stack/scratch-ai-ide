// Loads an .sb3 into VANILLA scratch-vm (npm, not TurboWarp), trains, and plays a game.
// Proves the export runs in stock Scratch 3 without the IDE's GPU accelerator.
// usage: node vanilla-ttt.js <file.sb3> [batches]
const fs = require('fs');
const VM = require('scratch-vm');


(async () => {
  const vm = new VM();
  await vm.loadProject(fs.readFileSync(process.argv[2]));
  const stage = vm.runtime.getTargetForStage();
  const v = n => Object.values(stage.variables).find(x => x.name === n);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  vm.start();
  vm.greenFlag();
  while (v('status').value !== 'Press TRAIN') await sleep(50);
  v('batches').value = Number(process.argv[3] || 10);
  const t0 = Date.now();
  vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'train'});
  let last = -1;
  while (v('status').value !== 'Trained! Press PLAY') {
    await sleep(200);
    if (v('episodes').value !== last) {
      last = v('episodes').value;
      console.log(`${last} games  W ${v('win_pct').value}  L ${v('loss_pct').value}  D ${v('draw_pct').value}  (${v('accel').value}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
  }
  const secs = (Date.now() - t0) / 1000;
  console.log(`episodes/min: ${Math.round(v('episodes').value / secs * 60)}`);

  vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'play'});
  await sleep(200);
  const board = () => v('board').value.join('');
  console.log('AI opens:', board(), v('status').value);
  while (v('turn').value == 2) {
    v('click').value = v('board').value.findIndex(x => x == 0) + 1;
    vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'human_move'});
    await sleep(200);
    console.log('you ->', v('click').value, board(), v('status').value);
  }
  vm.quit();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
