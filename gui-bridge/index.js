// Entry point, called once from gui/src/lib/vm-manager-hoc.jsx after the VM is created.
import * as accelerator from './gpu/accelerator.js';
import {connectBridge} from './bridge-client.js';

let installed = false;

export const installAiIde = vm => {
    if (installed) return;
    installed = true;
    accelerator.installGpuAccelerator(vm);
    connectBridge(vm);
    window.aiIde = {vm, ...accelerator}; // handy from the devtools console
};
