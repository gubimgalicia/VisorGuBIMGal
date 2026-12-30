import type { Vec3 } from '../../domain/measure/geometry';
import type { Camera } from './Camera';
import { WalkMotion, walkInput, walkKey, walkSpeed, type WalkKey } from './walkMotion';

/**
 * Default 3D viewport picker cursor: crisp pointer arrow with a subtle Galicia-blue CAD selection
 * box, hotspot at the arrow tip `(3, 2)`. Falls back to the OS default arrow.
 */
export const PICKER_CURSOR =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M3 2L3 18.5L7.6 14.3L10.8 21L13.2 19.8L10 13.2L16.2 13.2Z' fill='%23f8fafc' stroke='%230f172a' stroke-width='1.5' stroke-linejoin='round'/%3E%3Crect x='14.5' y='14.5' width='7' height='7' rx='1' fill='none' stroke='%230099cc' stroke-width='1.5'/%3E%3Ccircle cx='18' cy='18' r='1.1' fill='%23f8fafc' stroke='%230f172a' stroke-width='0.6'/%3E%3C/svg%3E") 3 2, default`;

/** Travel in CSS pixels, from where the pointer went down, under which a release still picks. */
const CLICK_SLOP = 3;

export interface CanvasInputHandlers {
  /** A pointer went down: the user takes the camera. */
  onPress?(): void;
  /** The camera moved and the view needs a frame. */
  onViewChange(): void;
  /** A press and release that did not move, in CSS pixels from the canvas's top left. */
  onClick(cssX: number, cssY: number): void;
  /** A mouse moving with no button down, in CSS pixels; null once it leaves the canvas. */
  onHover?(at: { x: number; y: number } | null): void;
  /** The mouse cursor while no button is down; `PICKER_CURSOR` if not given. */
  idleCursor?(): string;
  /** Returns the 3D world point under `(cssX, cssY)` to use as the orbit pivot on pointer down. */
  getOrbitPivot?(cssX: number, cssY: number): Vec3 | null | Promise<Vec3 | null>;
}

interface Pair {
  midX: number;
  midY: number;
  separation: number;
}

interface OrbitGesture {
  cancelled: boolean;
  resolved: boolean;
  pivot: Vec3 | null;
  moves: Array<[number, number]>;
}

/**
 * Mouse, pen, touch, and walking keyboard on the canvas, all active at once. One pointer orbits
 * around the pointed 3D surface (or looks around in place while walking a storey), or pans with the
 * middle or right button or Shift; the wheel and two touches zoom, and two touches moving together
 * pan; WASD, the arrows, Q/E and Page Up/Down walk; a press that does not move picks.
 * Returns a function that removes everything it added.
 */
export function attachCanvasInput(
  canvas: HTMLCanvasElement,
  camera: Camera,
  handlers: CanvasInputHandlers
): () => void {
  /** Pointers down on the canvas, at their last applied position. */
  const pointers = new Map<number, { x: number; y: number }>();
  let panning = false;
  let activeOrbit: OrbitGesture | null = null;
  let pressX = 0;
  let pressY = 0;
  let pressButton = 0;
  /** Since the first pointer went down: it travelled, or a second one joined. */
  let moved = false;
  let multi = false;
  /** The first two pointers as last applied; the pair is applied once per frame, so both fingers
   *  of one touch move land together and a two-finger pan does not wobble the zoom. */
  let lastPair: Pair | null = null;
  let pairFrame = 0;

  /** C24: walking a storey holds the eye's height, so a drag looks around rather than orbits. */
  const walkingStorey = (): boolean => camera.getEyeLock() !== null;

  const cancelActiveOrbit = () => {
    if (activeOrbit) {
      activeOrbit.cancelled = true;
      activeOrbit.moves.length = 0;
      activeOrbit = null;
    }
  };

  const applyOrbitDelta = (pivot: Vec3 | null, dx: number, dy: number) => {
    if (pivot) {
      camera.orbitAround(pivot, dx, dy);
    } else {
      camera.orbit(dx, dy);
    }
  };

  const pairOf = (): Pair | null => {
    if (pointers.size < 2) return null;
    const [a, b] = pointers.values();
    return {
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      separation: Math.hypot(b.x - a.x, b.y - a.y)
    };
  };

  const applyPair = () => {
    pairFrame = 0;
    const pair = pairOf();
    if (!pair || !lastPair) {
      lastPair = pair;
      return;
    }
    if (pair.separation >= 1 && lastPair.separation >= 1) {
      camera.zoomBy(lastPair.separation / pair.separation);
    }
    camera.pan(pair.midX - lastPair.midX, pair.midY - lastPair.midY);
    lastPair = pair;
    handlers.onViewChange();
  };

  /** Applies any pending two-finger move, or drops it, before the set of pointers changes. */
  const settlePair = (apply: boolean) => {
    if (pairFrame) {
      cancelAnimationFrame(pairFrame);
      pairFrame = 0;
      if (apply) applyPair();
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    handlers.onPress?.();
    if (pointers.size === 0) {
      moved = false;
      multi = false;
      pressX = e.clientX;
      pressY = e.clientY;
      pressButton = e.button;
      panning = e.pointerType !== 'touch' && (e.button === 1 || e.button === 2 || e.shiftKey);
      if (!panning && !walkingStorey() && handlers.getOrbitPivot) {
        const rect = canvas.getBoundingClientRect();
        const gesture: OrbitGesture = {
          cancelled: false,
          resolved: false,
          pivot: null,
          moves: []
        };
        activeOrbit = gesture;
        const syncOrAsync = handlers.getOrbitPivot(e.clientX - rect.left, e.clientY - rect.top);
        if (syncOrAsync && typeof (syncOrAsync as PromiseLike<Vec3 | null>).then === 'function') {
          const settle = (pivot: Vec3 | null) => {
            if (gesture.cancelled) return;
            gesture.resolved = true;
            gesture.pivot = pivot;
            if (gesture.moves.length > 0) {
              for (const [bx, by] of gesture.moves) {
                applyOrbitDelta(pivot, bx, by);
              }
              gesture.moves.length = 0;
              handlers.onViewChange();
            }
          };
          (syncOrAsync as PromiseLike<Vec3 | null>).then(settle, () => settle(null));
        } else {
          gesture.resolved = true;
          gesture.pivot = (syncOrAsync as Vec3 | null) ?? null;
        }
      } else {
        activeOrbit = null;
      }
      if (e.pointerType === 'mouse' && panning) canvas.style.cursor = 'move';
    } else {
      settlePair(true);
      multi = true;
      cancelActiveOrbit();
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastPair = pairOf();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that is already gone cannot be captured; its release still arrives.
    }
  };

  const idleCursor = () => handlers.idleCursor?.() ?? PICKER_CURSOR;

  const onPointerMove = (e: PointerEvent) => {
    const pointer = pointers.get(e.pointerId);
    if (!pointer) {
      if (e.pointerType === 'mouse' && pointers.size === 0 && handlers.onHover) {
        const rect = canvas.getBoundingClientRect();
        handlers.onHover({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      }
      return;
    }
    if (!moved && Math.hypot(e.clientX - pressX, e.clientY - pressY) > CLICK_SLOP) {
      moved = true;
      if (e.pointerType === 'mouse' && !panning) canvas.style.cursor = 'grabbing';
    }

    if (pointers.size >= 2) {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      if (!pairFrame) pairFrame = requestAnimationFrame(applyPair);
      return;
    }

    const dx = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (panning) {
      camera.pan(dx, dy);
      handlers.onViewChange();
    } else if (walkingStorey()) {
      camera.look(dx, dy);
      handlers.onViewChange();
    } else if (activeOrbit && !activeOrbit.resolved) {
      activeOrbit.moves.push([dx, dy]);
    } else {
      applyOrbitDelta(activeOrbit?.pivot ?? null, dx, dy);
      handlers.onViewChange();
    }
  };

  const release = (e: PointerEvent, completed: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    settlePair(completed);
    const wasOnly = pointers.size === 1;
    pointers.delete(e.pointerId);
    lastPair = pairOf();
    if (pointers.size > 0) return;

    panning = false;
    const isClick = completed && wasOnly && !moved && !multi && pressButton === 0;
    if (!completed || isClick || multi) {
      cancelActiveOrbit();
    } else {
      activeOrbit = null;
    }
    if (e.pointerType === 'mouse') canvas.style.cursor = idleCursor();
    if (isClick) {
      const rect = canvas.getBoundingClientRect();
      handlers.onClick(e.clientX - rect.left, e.clientY - rect.top);
    }
  };

  const onPointerUp = (e: PointerEvent) => release(e, true);
  const onPointerCancel = (e: PointerEvent) => release(e, false);

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // Walking a storey, the wheel steps along the floor; otherwise it zooms (Camera.zoomBy).
    if (walkingStorey() && camera.getPose().projection !== 'orthographic') {
      const step = Math.max(0.3, Math.min(20, camera.getDistance() * 0.08));
      camera.walk(e.deltaY < 0 ? step : -step, 0, 0);
    } else {
      camera.zoom(e.deltaY);
    }
    handlers.onViewChange();
  };

  // Walking keyboard: held keys move the camera every frame, easing in and out (walkMotion.ts),
  // rather than one step per keydown, which waits on the system's key repeat.
  /** The keys held, by event code (or key), and the movement each stands for. */
  const heldKeys = new Map<string, WalkKey>();
  /** Keys pressed since the last frame: a tap shorter than a frame still nudges the camera. */
  const freshKeys = new Set<string>();
  /** Keys released before any frame saw them: dropped after the next one. */
  const releasedKeys = new Set<string>();
  const motion = new WalkMotion();
  let running = false;
  let walkFrame = 0;
  let lastFrameTime: number | null = null;

  const stopWalking = () => {
    heldKeys.clear();
    freshKeys.clear();
    releasedKeys.clear();
    motion.stop();
    if (walkFrame) cancelAnimationFrame(walkFrame);
    walkFrame = 0;
    lastFrameTime = null;
  };

  const walkTick = (time: number) => {
    walkFrame = 0;
    // The first frame of a walk has no previous one: take a 60 Hz frame so a press moves at once.
    const dt = lastFrameTime === null ? 1 / 60 : (time - lastFrameTime) / 1000;
    lastFrameTime = time;
    const input = walkInput(heldKeys.values(), running);
    const [forward, right, up] = motion.step(input, dt, walkSpeed(camera.getDistance(), running));
    freshKeys.clear();
    for (const id of releasedKeys) heldKeys.delete(id);
    releasedKeys.clear();
    if (forward !== 0 || right !== 0 || up !== 0) {
      camera.walk(forward, right, up);
      handlers.onViewChange();
    }
    if (heldKeys.size > 0 || motion.moving) {
      walkFrame = requestAnimationFrame(walkTick);
    } else {
      lastFrameTime = null;
    }
  };

  const keyId = (e: KeyboardEvent) => e.code || e.key.toLowerCase();

  /**
   * Keys walk only when nothing else has the keyboard: the 3D view itself, or the page with
   * nothing focused. A field, a list or a panel's tabs keep their keys (arrows, letters).
   */
  const keyboardIsFree = (target: EventTarget | null): boolean => {
    if (!target || target === canvas) return true;
    if (typeof window !== 'undefined' && target === window) return true;
    if (typeof document === 'undefined') return false;
    return target === document.body || target === document.documentElement || target === document;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    running = e.shiftKey;
    if (!keyboardIsFree(e.target)) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const key = walkKey(e);
    if (!key) return;
    e.preventDefault();
    const id = keyId(e);
    releasedKeys.delete(id);
    if (!heldKeys.has(id)) freshKeys.add(id);
    heldKeys.set(id, key);
    if (!walkFrame && typeof requestAnimationFrame === 'function') walkFrame = requestAnimationFrame(walkTick);
  };

  const onKeyUp = (e: KeyboardEvent) => {
    running = e.shiftKey;
    const id = keyId(e);
    if (!heldKeys.has(id)) return;
    if (freshKeys.has(id)) releasedKeys.add(id);
    else heldKeys.delete(id);
  };

  /** A key let go while the window is not focused never reports its keyup: stop rather than run on. */
  const onFocusLost = () => {
    heldKeys.clear();
    freshKeys.clear();
    releasedKeys.clear();
  };
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) stopWalking();
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && pointers.size === 0) handlers.onHover?.(null);
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('lostpointercapture', onPointerCancel);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('pointerleave', onPointerLeave);
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onFocusLost);
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
  // The browser must not scroll or zoom the page under a finger on the canvas.
  canvas.style.touchAction = 'none';
  canvas.style.cursor = idleCursor();

  return () => {
    stopWalking();
    settlePair(false);
    cancelActiveOrbit();
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    canvas.removeEventListener('lostpointercapture', onPointerCancel);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContextMenu);
    canvas.removeEventListener('pointerleave', onPointerLeave);
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onFocusLost);
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
