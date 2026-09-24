// Loads an .sb3 into VANILLA scratch-vm, runs the green flag briefly, and prints a summary.
// Exit code 0 = vanilla Scratch 3 accepts the project. Used by the MCP export check.
// usage: node vanilla-load.js <file.sb3>
const fs = require('fs');
const VM = require('scratch-vm');

console.warn = () => {}; // scratch-vm logs missing-storage noise for costumes in headless mode
(async () => {
    const vm = new VM();
    await vm.loadProject(fs.readFileSync(process.argv[2]));
    vm.start();
    vm.greenFlag();
    await new Promise(r => setTimeout(r, 1500));
    const targets = vm.runtime.targets.filter(t => t.isOriginal);
    const blocks = targets.reduce((n, t) => n + Object.keys(t.blocks._blocks).length, 0);
    console.log(`loaded in vanilla scratch-vm: ${targets.length} targets, ${blocks} blocks, ran green flag for 1.5s`);
    vm.quit();
    process.exit(0);
})().catch(e => {
    console.log(e && e.message ? e.message : String(e));
    process.exit(1);
});
