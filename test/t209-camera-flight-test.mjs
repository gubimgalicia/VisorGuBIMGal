// Unit tests for the flight of the camera to what the user asks to see.
// Run: node --experimental-strip-types test/t209-camera-flight-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { Camera } = await import('../src/infrastructure/renderer/Camera.ts');
const { CameraFlight, flightPath } = await import('../src/infrastructure/renderer/cameraFlight.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b)), `${a} != ${b}`);
const pose = (x, y, distance, azimuth = 0, elevation = 0.5) => ({ target: [x, y, 0], distance, azimuth, elevation });
const steps = Array.from({ length: 201 }, (_, i) => i / 200);

test('starts where the camera is, ends at its goal and never jumps', () => {
  for (const [from, to] of [
    [pose(0, 0, 50), pose(3000, 400, 20)],
    [pose(0, 0, 5000), pose(1, 0, 3)],
    [pose(0, 0, 10), pose(0, 0, 900)],
    [pose(0, 0, 10), pose(0, 0, 10)],
    [pose(536000, 4747000, 40), pose(536050, 4747000, 40)]
  ]) {
    const path = flightPath(from, to);
    const first = path.at(0);
    const beforeLast = path.at(1 - 1e-9);
    for (const [got, want] of [[first, from], [beforeLast, to], [path.at(1), to]]) {
      near(got.distance, want.distance);
      got.target.forEach((v, i) => near(v, want.target[i], 1e-5));
    }
    let previous = first;
    for (const t of steps) {
      const at = path.at(t);
      assert.ok([...at.target, at.distance].every(Number.isFinite) && at.distance > 0);
      const jump = Math.hypot(at.target[0] - previous.target[0], at.target[1] - previous.target[1]) / Math.min(at.distance, previous.distance);
      assert.ok(jump < 0.3, `moves ${jump} of the view in one step`);
      previous = at;
    }
    assert.ok(path.seconds >= 0.6 && path.seconds <= 2.5);
  }
});

test('backs off to cross a long way, and not for a short one', () => {
  const highest = (path) => Math.max(...steps.map((t) => path.at(t).distance));
  assert.ok(highest(flightPath(pose(0, 0, 50), pose(3000, 0, 50))) > 1000);
  assert.ok(highest(flightPath(pose(0, 0, 50), pose(5, 0, 50))) < 55);
});

test('turns the short way round', () => {
  near(flightPath(pose(0, 0, 10, 3), pose(9, 0, 10, -3)).at(0.5).azimuth, Math.PI);
});

/** Runs the animation frames by hand. */
function world({ reduced = false } = {}) {
  let next = null;
  globalThis.requestAnimationFrame = (cb) => ((next = cb), 1);
  globalThis.cancelAnimationFrame = () => (next = null);
  globalThis.matchMedia = () => ({ matches: reduced });
  const camera = new Camera();
  const flight = new CameraFlight(camera, () => {});
  const bounds = { min: { x: 990, y: 0, z: 0 }, max: { x: 1010, y: 20, z: 10 } };
  const goal = new Camera();
  goal.fitToBounds(bounds, true);
  let time = 0;
  return {
    camera,
    flight,
    goal: goal.getPose(),
    go: () => flight.to(() => camera.fitToBounds(bounds, true)),
    run: (ms) => {
      for (const end = time + ms; time < end && next; time += 16) {
        const cb = next;
        next = null;
        cb(time);
      }
    }
  };
}

test('the camera travels and stops exactly at its goal', () => {
  const w = world();
  const start = w.camera.getPose();
  w.go();
  assert.deepEqual(w.camera.getPose(), start);
  w.run(400);
  assert.ok(w.camera.getPose().target[0] > 0 && w.camera.getPose().target[0] < 1000);
  w.run(5000);
  assert.deepEqual(w.camera.getPose(), w.goal);
});

test('whoever moves the camera on the way keeps it', () => {
  const w = world();
  w.go();
  w.run(400);
  w.camera.zoomBy(1.1);
  const mine = w.camera.getPose();
  w.run(5000);
  assert.deepEqual(w.camera.getPose(), mine);

  const pressed = world();
  pressed.go();
  pressed.run(400);
  const there = pressed.camera.getPose();
  pressed.flight.stop();
  pressed.run(5000);
  assert.deepEqual(pressed.camera.getPose(), there);
});

test('a change of projection on the way stays', () => {
  const w = world();
  w.go();
  w.run(400);
  w.camera.setProjection('orthographic');
  w.run(5000);
  assert.deepEqual(w.camera.getPose(), { ...w.goal, projection: 'orthographic' });
});

test('goes straight there for who asks for less motion', () => {
  const w = world({ reduced: true });
  w.go();
  assert.deepEqual(w.camera.getPose(), w.goal);
});

console.log(`${passed} passed`);
