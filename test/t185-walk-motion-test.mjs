// First-person keyboard movement: held keys walk the camera every frame at a steady speed, easing
// in and out, instead of one step per keydown. The pure motion in walkMotion.ts, then canvasInput
// driven by fake keys and a hand-cranked requestAnimationFrame.
// node --experimental-strip-types test/t185-walk-motion-test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
        if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
      }
      throw err;
    }
  }
});

const { RUN_FACTOR, WalkMotion, walkInput, walkKey, walkSpeed } = await import('../src/infrastructure/renderer/walkMotion.ts');
const { Camera } = await import('../src/infrastructure/renderer/Camera.ts');

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};
const close = (actual, expected, what, epsilon) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${what}: expected ${expected} +- ${epsilon}, got ${actual}`);
};

const FRAME = 1 / 60;
const forward = { forward: 1, right: 0, up: 0, run: false };
const idle = { forward: 0, right: 0, up: 0, run: false };

await check('holding a key reaches the held speed within a few tenths of a second and keeps it', () => {
  const motion = new WalkMotion();
  let travelled = 0;
  for (let i = 0; i < 30; i++) travelled += motion.step(forward, FRAME, 4)[0]; // half a second
  const lastFrame = motion.step(forward, FRAME, 4)[0];
  close(lastFrame / FRAME, 4, 'speed after 0.5 s', 0.01);
  assert.ok(travelled > 1.5 && travelled < 2, `about 2 m less the ease-in, got ${travelled}`);
});

await check('the first frame already moves: no wait for the key repeat', () => {
  const motion = new WalkMotion();
  const [f, r, u] = motion.step(forward, FRAME, 4);
  assert.ok(f > 0 && r === 0 && u === 0, `moved ${f}, ${r}, ${u}`);
});

await check('letting go glides to rest in a short distance, then reports rest', () => {
  const motion = new WalkMotion();
  for (let i = 0; i < 60; i++) motion.step(forward, FRAME, 4);
  let glide = 0;
  let frames = 0;
  while (motion.moving && frames < 600) {
    glide += motion.step(idle, FRAME, 4)[0];
    frames++;
  }
  assert.equal(motion.moving, false);
  assert.ok(frames < 60, `at rest within a second, took ${frames} frames`);
  assert.ok(glide > 0.2 && glide < 0.6, `a short glide of about 0.4 m, got ${glide}`);
});

await check('the distance walked does not depend on the frame rate', () => {
  const walk = (dt) => {
    const motion = new WalkMotion();
    let travelled = 0;
    for (let t = 0; t < 1 - 1e-9; t += dt) travelled += motion.step(forward, dt, 4)[0];
    return travelled;
  };
  close(walk(1 / 30), walk(1 / 144), '30 Hz against 144 Hz', 0.03);
});

await check('diagonals are no faster than straight lines, and Shift runs', () => {
  const motion = new WalkMotion();
  let step = [0, 0, 0];
  for (let i = 0; i < 120; i++) step = motion.step({ forward: 1, right: 1, up: 0, run: false }, FRAME, 4);
  close(Math.hypot(...step) / FRAME, 4, 'diagonal speed', 1e-6);
  close(step[0], step[1], 'forward equals right', 1e-12);
  assert.equal(walkSpeed(5, true), walkSpeed(5, false) * RUN_FACTOR);
  close(walkSpeed(5, false), 4, 'storey walk speed (distance 5 m)', 1e-12);
  assert.equal(walkSpeed(0.01, false), 1.5, 'never slower than a stroll');
  assert.equal(walkSpeed(1e9, false), 400, 'never faster than a fast flight');
});

await check('a stalled frame does not leap the camera', () => {
  const motion = new WalkMotion();
  for (let i = 0; i < 60; i++) motion.step(forward, FRAME, 4);
  const leap = motion.step(forward, 5, 4)[0];
  assert.ok(leap <= 4 * 0.05 + 1e-9, `at most one 50 ms frame, got ${leap}`);
});

await check('keys map by position, and by character only without a code; opposite keys cancel', () => {
  assert.equal(walkKey({ code: 'KeyW', key: 'z' }), 'forward', 'AZERTY Z sits where W does');
  assert.equal(walkKey({ code: 'KeyZ', key: 'w' }), null);
  assert.equal(walkKey({ key: 'W' }), 'forward');
  assert.equal(walkKey({ code: 'ArrowLeft', key: 'ArrowLeft' }), 'left');
  assert.equal(walkKey({ code: 'KeyF', key: 'f' }), null);
  assert.deepEqual(walkInput(['forward', 'back', 'right', 'up'], true), { forward: 0, right: 1, up: 1, run: true });
});

// ---- canvasInput, with a fake window and a hand-cranked requestAnimationFrame ----

const windowListeners = new Map();
globalThis.window = {
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(fn);
  },
  removeEventListener(type, fn) {
    windowListeners.get(type)?.delete(fn);
  }
};
const fire = (type, event = {}) => {
  let prevented = false;
  for (const fn of windowListeners.get(type) ?? []) {
    fn({ target: null, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => (prevented = true), ...event });
  }
  return prevented;
};
let frameQueue = [];
let clock = 0;
globalThis.requestAnimationFrame = (fn) => {
  frameQueue.push(fn);
  return frameQueue.length;
};
globalThis.cancelAnimationFrame = () => {
  frameQueue = [];
};
const runFrames = (count) => {
  for (let i = 0; i < count && frameQueue.length > 0; i++) {
    clock += 1000 / 60;
    const queued = frameQueue;
    frameQueue = [];
    for (const fn of queued) fn(clock);
  }
};

const { attachCanvasInput } = await import('../src/infrastructure/renderer/canvasInput.ts');
const canvas = {
  style: {},
  addEventListener() {},
  removeEventListener() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
};
const setup = () => {
  const camera = new Camera();
  camera.setAspect(16 / 9);
  // Looking along +Y from 5 m away, level: forward is +Y, right is +X.
  camera.setPose({ target: [0, 0, 0], distance: 5, azimuth: -Math.PI / 2, elevation: 0, projection: 'perspective' });
  let views = 0;
  const detach = attachCanvasInput(canvas, camera, {
    onViewChange: () => views++,
    onClick: () => {}
  });
  return { camera, detach, views: () => views };
};

await check('holding W walks forward smoothly, every frame, and stops gliding after release', () => {
  const { camera, detach, views } = setup();
  assert.equal(fire('keydown', { code: 'KeyW', key: 'w' }), true, 'the key is taken');
  const positions = [];
  for (let i = 0; i < 30; i++) {
    runFrames(1);
    positions.push(camera.getTarget()[1]);
  }
  const steps = positions.slice(1).map((y, i) => y - positions[i]);
  assert.ok(steps.every((s) => s > 0), 'moved forward on every frame');
  assert.ok(steps.slice(1).every((s, i) => s >= steps[i] - 1e-12), 'speeding up, never jerking back');
  close(steps.at(-1) * 60, 4, 'held speed, m/s', 0.05);
  assert.ok(Math.abs(camera.getTarget()[0]) < 1e-9, 'no sideways drift');
  // OS key repeat keeps sending keydowns: they change nothing.
  fire('keydown', { code: 'KeyW', key: 'w', repeat: true });
  fire('keyup', { code: 'KeyW', key: 'w' });
  const released = camera.getTarget()[1];
  runFrames(120);
  const rest = camera.getTarget()[1];
  assert.ok(rest > released && rest - released < 0.6, `glides ${rest - released} m`);
  assert.equal(frameQueue.length, 0, 'the loop ends at rest');
  assert.ok(views() >= 30);
  detach();
});

await check('a tap shorter than a frame still nudges the camera', () => {
  const { camera, detach } = setup();
  fire('keydown', { code: 'KeyW', key: 'w' });
  fire('keyup', { code: 'KeyW', key: 'w' });
  runFrames(120);
  const moved = camera.getTarget()[1];
  assert.ok(moved > 0 && moved < 0.2, `a small nudge, got ${moved}`);
  detach();
});

await check('losing focus stops a held key; the keys walk with no mode to switch on', () => {
  const { camera, detach } = setup();
  fire('keydown', { code: 'KeyD', key: 'd' });
  runFrames(10);
  fire('blur');
  runFrames(120);
  const x = camera.getTarget()[0];
  assert.ok(x > 0, 'walked right');
  runFrames(60);
  assert.equal(camera.getTarget()[0], x, 'at rest after the blur');

  // The canvas itself holding focus walks too, with no first-person mode to switch on first.
  assert.equal(fire('keydown', { code: 'KeyW', key: 'w', target: canvas }), true, 'W is taken');
  fire('keyup', { code: 'KeyW', key: 'w', target: canvas });
  runFrames(120);
  assert.ok(camera.getTarget()[1] > 0, 'walked forward');
  assert.equal(frameQueue.length, 0);
  detach();
});

await check('a panel holding the keyboard keeps its arrows and letters', () => {
  const { camera, detach } = setup();
  const tab = { tagName: 'BUTTON' };
  assert.equal(fire('keydown', { code: 'ArrowDown', key: 'ArrowDown', target: tab }), false);
  assert.equal(fire('keydown', { code: 'KeyW', key: 'w', target: { tagName: 'DIV', isContentEditable: false } }), false);
  runFrames(30);
  assert.deepEqual(camera.getTarget(), [0, 0, 0]);
  detach();
});

await check('typing in a field, or Ctrl+key, does not walk', () => {
  const { camera, detach } = setup();
  fire('keydown', { code: 'KeyW', key: 'w', target: { tagName: 'INPUT' } });
  fire('keydown', { code: 'KeyS', key: 's', ctrlKey: true });
  runFrames(30);
  assert.deepEqual(camera.getTarget(), [0, 0, 0]);
  detach();
});

console.log(`\nt185-walk-motion-test: ${passed}/12 pass`);
