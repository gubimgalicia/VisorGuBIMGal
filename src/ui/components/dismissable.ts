import { createEffect, onCleanup, type Accessor } from 'solid-js';

/**
 * While `open()` is true, closes a popover on Escape or on a press outside `root()`. Escape also
 * gives focus back to `returnFocus()`, the control that opened it. Call it inside a component.
 */
export function dismissable(
  open: Accessor<boolean>,
  close: () => void,
  root: () => HTMLElement | undefined,
  returnFocus?: () => HTMLElement | null | undefined
): void {
  createEffect(() => {
    if (!open()) return;
    const onPointerDown = (event: PointerEvent) => {
      const element = root();
      if (element && !element.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
      returnFocus?.()?.focus();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    });
  });
}
