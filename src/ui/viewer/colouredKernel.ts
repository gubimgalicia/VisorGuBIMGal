import type { DrawingColouring } from '../../domain/drawings/DrawingTypes';
import type { KernelPort } from '../../domain/kernel/KernelPort';

/**
 * The same kernel, with every drawing it generates coloured by `colouring`. Used for the
 * alignment helpers, which build several drawings each. Without a colouring it is the kernel
 * itself. Other methods run on the real kernel, so its own state is never shadowed.
 */
export function withDrawingColouring<K extends Pick<KernelPort, 'generateDrawing'>>(
  kernel: K,
  colouring: DrawingColouring | undefined
): K {
  if (!colouring) return kernel;
  const generateDrawing: KernelPort['generateDrawing'] = (modelIds, options, onProgress) =>
    kernel.generateDrawing(modelIds, { ...options, colouring }, onProgress);
  return new Proxy(kernel, {
    get(target, property) {
      if (property === 'generateDrawing') return generateDrawing;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}
