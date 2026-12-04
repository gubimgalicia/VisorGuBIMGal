import type { FilePort } from '../domain/files/FilePort';
import type { KernelPort } from '../domain/kernel/KernelPort';
import { DesktopFilePort, isDesktopHost } from './files/DesktopFilePort';
import { WebFilePort } from './files/WebFilePort';
import { NativeKernelAdapter } from './kernel/NativeKernelAdapter';
import { WasmKernelAdapter } from './kernel/WasmKernelAdapter';
import { AutoRenderer } from './renderer/AutoRenderer';

const desktop = isDesktopHost();

export const kernel: KernelPort = desktop ? new NativeKernelAdapter() : new WasmKernelAdapter();
export const renderer = new AutoRenderer();
export const filePort: FilePort = desktop ? new DesktopFilePort() : new WebFilePort();
