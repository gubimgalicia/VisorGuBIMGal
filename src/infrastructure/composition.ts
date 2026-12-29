import type { FilePort } from '../domain/files/FilePort';
import type { KernelPort } from '../domain/kernel/KernelPort';
import type { UpdatePort } from '../domain/updater/UpdatePort';
import { syncHostLocale } from './desktop/hostLocale';
import { DesktopFilePort, desktopBridge, isDesktopHost } from './files/DesktopFilePort';
import { WebFilePort } from './files/WebFilePort';
import { NativeKernelAdapter } from './kernel/NativeKernelAdapter';
import { WasmKernelAdapter } from './kernel/WasmKernelAdapter';
import { AutoRenderer } from './renderer/AutoRenderer';
import { DesktopUpdatePort } from './updater/DesktopUpdatePort';
import { WebUpdatePort } from './updater/WebUpdatePort';

const desktop = isDesktopHost();

export const kernel: KernelPort = desktop ? new NativeKernelAdapter() : new WasmKernelAdapter();
/** Prototype: `?terreno3d` in the address shows the terrain control and uses WebGL2. */
export const terrainPrototype = new URLSearchParams(window.location.search).has('terreno3d');
export const renderer = new AutoRenderer(terrainPrototype);
export const filePort: FilePort = desktop ? new DesktopFilePort() : new WebFilePort();
export const updatePort: UpdatePort = desktop ? new DesktopUpdatePort() : new WebUpdatePort();

// The shell's own messages follow the page's language.
const bridge = desktop ? desktopBridge() : null;
if (bridge) syncHostLocale(bridge);
