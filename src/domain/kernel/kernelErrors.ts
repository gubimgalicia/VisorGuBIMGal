import type { KernelErrorCode } from './KernelPort';

/**
 * Whether a `KernelErrorCode` indicates that a model's Worker trapped or ran out of WASM memory.
 */
export function isFatalWorkerErrorCode(code: KernelErrorCode): boolean {
  return code === 'internal' || code === 'out-of-memory';
}
