// First-person keyboard movement that feels like a game: held keys set a direction, and the
// velocity eases towards that direction at a steady speed, then eases back to rest on release.
// Nothing here touches the DOM or the camera: canvasInput.ts feeds it the keys and a frame time,
// and walks the camera by what it returns.

/** Which way the held keys point, each axis -1, 0 or 1, in the camera's forward, right and up. */
export interface WalkInput {
  forward: number;
  right: number;
  up: number;
  /** Shift: move `RUN_FACTOR` times faster. */
  run: boolean;
}

/** Walking speed, metres per second, per metre of distance from the eye to the camera target. */
const SPEED_PER_DISTANCE_M = 0.8;
/** Bounds on the walking speed, m/s: a slow stroll in a tight room, a fast flight over a long model. */
const MIN_SPEED = 1.5;
const MAX_SPEED = 400;
/** Shift multiplies the speed by this. */
export const RUN_FACTOR = 2.5;
/** Seconds to cover about 63 % of the way to the held speed when starting, and back to rest when stopping. */
const ACCELERATION_TIME = 0.08;
const DECELERATION_TIME = 0.1;
/** Below this speed, m/s, with no key held, the camera is at rest. */
const REST_SPEED = 0.01;
/** The longest frame taken into account, s: a stalled tab must not leap the camera when it resumes. */
const MAX_FRAME = 0.05;

/**
 * The held speed in m/s for a camera `distance` metres from its target. Walking a storey keeps that
 * distance at 5 m (WALK_DISTANCE), about 4 m/s; flying over a large model goes faster.
 */
export function walkSpeed(distance: number, run: boolean): number {
  const base = Number.isFinite(distance) ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, distance * SPEED_PER_DISTANCE_M)) : MIN_SPEED;
  return run ? base * RUN_FACTOR : base;
}

/** The camera-relative velocity, eased frame by frame. */
export class WalkMotion {
  private velocity: [number, number, number] = [0, 0, 0];

  /**
   * Advances by `dt` seconds towards the held direction at `speed` m/s and returns how far to move,
   * metres, along forward, right and up. Holding two keys (W and D) is no faster than one.
   */
  step(input: WalkInput, dt: number, speed: number): [number, number, number] {
    const seconds = Number.isFinite(dt) ? Math.min(MAX_FRAME, Math.max(0, dt)) : 0;
    const length = Math.hypot(input.forward, input.right, input.up);
    const scale = length > 0 && Number.isFinite(speed) ? speed / length : 0;
    const wanted = [input.forward * scale, input.right * scale, input.up * scale];
    const ease = 1 - Math.exp(-seconds / (length > 0 ? ACCELERATION_TIME : DECELERATION_TIME));
    const moved: [number, number, number] = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      const start = this.velocity[axis];
      const end = start + (wanted[axis] - start) * ease;
      this.velocity[axis] = end;
      // The mean of the two speeds, so the distance does not depend on the frame rate's phase.
      moved[axis] = ((start + end) / 2) * seconds;
    }
    if (length === 0 && Math.hypot(...this.velocity) < REST_SPEED) this.velocity = [0, 0, 0];
    return moved;
  }

  /** Still gliding: some speed left over from keys that were let go. */
  get moving(): boolean {
    return this.velocity.some((value) => value !== 0);
  }

  /** Halts at once, with no glide. */
  stop(): void {
    this.velocity = [0, 0, 0];
  }
}

/** The movement a keyboard key stands for, by its physical position (`code`), else by its `key`. */
export type WalkKey = 'forward' | 'back' | 'right' | 'left' | 'up' | 'down';

const BY_CODE: Record<string, WalkKey> = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyD: 'right',
  ArrowRight: 'right',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyE: 'up',
  PageUp: 'up',
  KeyQ: 'down',
  PageDown: 'down'
};

const BY_KEY: Record<string, WalkKey> = {
  w: 'forward',
  arrowup: 'forward',
  s: 'back',
  arrowdown: 'back',
  d: 'right',
  arrowright: 'right',
  a: 'left',
  arrowleft: 'left',
  e: 'up',
  pageup: 'up',
  q: 'down',
  pagedown: 'down'
};

/**
 * By position when the event says where the key is, so WASD sits under the same fingers on every
 * layout; by the character only for an event without a `code`.
 */
export function walkKey(event: { code?: string; key?: string }): WalkKey | null {
  if (event.code) return BY_CODE[event.code] ?? null;
  return (event.key && BY_KEY[event.key.toLowerCase()]) || null;
}

/** The direction held by a set of keys; opposite keys cancel. */
export function walkInput(keys: Iterable<WalkKey>, run: boolean): WalkInput {
  const held = new Set(keys);
  const axis = (plus: WalkKey, minus: WalkKey) => (held.has(plus) ? 1 : 0) - (held.has(minus) ? 1 : 0);
  return { forward: axis('forward', 'back'), right: axis('right', 'left'), up: axis('up', 'down'), run };
}
