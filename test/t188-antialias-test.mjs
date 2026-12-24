// Antialiasing (src/infrastructure/renderer/antialias.ts): the sub-pixel jitter sequence, the
// FXAA fade, and the projection shift, checked against the camera's own matrices and against
// values worked out here (the Halton sequence by hand, clip coordinates by matrix product).
// node --experimental-strip-types test/t188-antialias-test.mjs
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

const { AA_FXAA_FADE, AA_SAMPLES, AA_SETTLE_MS, aaFxaaStrength, aaJitter, aaRefineDelay, jitterProjection, movingRenderSize } = await import(
  '../src/infrastructure/renderer/antialias.ts'
);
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

await check('sample 0 is not shifted, so the first still frame matches the moving one', () => {
  assert.deepEqual(aaJitter(0), [0, 0]);
});

await check('samples 1..4 are the Halton (2, 3) points, centred on the pixel', () => {
  // Base 2: 1/2, 1/4, 3/4, 1/8. Base 3: 1/3, 2/3, 1/9, 4/9.
  const expected = [
    [1 / 2, 1 / 3],
    [1 / 4, 2 / 3],
    [3 / 4, 1 / 9],
    [1 / 8, 4 / 9]
  ];
  expected.forEach(([x, y], i) => {
    const [jx, jy] = aaJitter(i + 1);
    close(jx, x - 0.5, `x of sample ${i + 1}`, 1e-12);
    close(jy, y - 0.5, `y of sample ${i + 1}`, 1e-12);
  });
});

await check('the samples are distinct, inside the pixel, and cover it evenly', () => {
  const points = Array.from({ length: AA_SAMPLES }, (_, k) => aaJitter(k));
  const keys = new Set(points.map(([x, y]) => `${x},${y}`));
  assert.equal(keys.size, AA_SAMPLES, 'no sample repeats');
  for (const [x, y] of points) {
    assert.ok(x >= -0.5 && x < 0.5 && y >= -0.5 && y < 0.5, `inside the pixel: ${x}, ${y}`);
  }
  // An edge across the pixel must be weighted by its real coverage, not by where a few samples
  // happen to fall. Base 3 does not split 16 points evenly (9 below the centre, 6 above), so the
  // test is the mean offset: under 1/20 of a pixel on each axis (-1/32 in x and -0.043 in y), so
  // the still image does not visibly drift from the moving one.
  for (const axis of [0, 1]) {
    const mean = points.reduce((sum, p) => sum + p[axis], 0) / AA_SAMPLES;
    assert.ok(Math.abs(mean) < 0.05, `axis ${axis}: mean offset ${mean}`);
  }
  // Each quarter of the pixel gets at least three of the sixteen.
  for (const [sx, sy] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    const n = points.filter(([x, y]) => (x < 0 ? -1 : 1) === sx && (y < 0 ? -1 : 1) === sy).length;
    assert.ok(n >= 3, `quadrant ${sx},${sy}: ${n}`);
  }
});

await check('FXAA is full on one frame, fades with more, and is off from the fade length on', () => {
  assert.equal(aaFxaaStrength(1), 1);
  for (let n = 2; n <= AA_SAMPLES; n++) assert.ok(aaFxaaStrength(n) <= aaFxaaStrength(n - 1), `falls at ${n}`);
  assert.ok(aaFxaaStrength(2) > 0 && aaFxaaStrength(2) < 1);
  assert.equal(aaFxaaStrength(AA_FXAA_FADE + 1), 0);
  assert.equal(aaFxaaStrength(AA_SAMPLES), 0);
});

/** Clip coordinates of absolute point `p` through the camera's projection and eye-relative view. */
function clipOf(uniforms, eye, p) {
  const rel = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2], 1];
  const mul = (m, off, v) => [0, 1, 2, 3].map((r) => m[off + r] * v[0] + m[off + 4 + r] * v[1] + m[off + 8 + r] * v[2] + m[off + 12 + r] * v[3]);
  return mul(uniforms, 0, mul(uniforms, 16, rel));
}

for (const projection of ['perspective', 'orthographic']) {
  await check(`${projection}: the shifted projection moves every point by the same fraction of a pixel`, () => {
    const camera = new Camera();
    const [width, height] = [1280, 720];
    camera.setAspect(width / height);
    camera.setPose({ target: [10, 20, 3], distance: 40, azimuth: 0.7, elevation: 0.5, projection });
    const base = new Float32Array(48);
    camera.writeUniforms(base);
    const eye = camera.getEye();
    const [jx, jy] = [0.375, -0.25];
    const shifted = Float32Array.from(base);
    jitterProjection(shifted, 0, jx, jy, width, height);
    assert.deepEqual(Array.from(shifted.subarray(16)), Array.from(base.subarray(16)), 'view and sections untouched');
    // Points near and far, on and off the axis: a shift that depended on depth would move them
    // by different amounts in perspective.
    for (const p of [[10, 20, 3], [0, 0, 0], [25, 5, 12], [-30, 40, -2]]) {
      const a = clipOf(base, eye, p);
      const b = clipOf(shifted, eye, p);
      close(b[3], a[3], 'w unchanged', 1e-9 * Math.abs(a[3]) + 1e-9);
      close(b[2], a[2], 'depth unchanged', 1e-6 * Math.abs(a[2]) + 1e-9);
      const dxPx = ((b[0] / b[3] - a[0] / a[3]) * width) / 2;
      const dyPx = ((b[1] / b[3] - a[1] / a[3]) * height) / 2;
      close(dxPx, jx, `x shift of ${p} in pixels`, 1e-3);
      close(dyPx, jy, `y shift of ${p} in pixels`, 1e-3);
    }
  });
}

await check('no shift leaves the projection exactly as written', () => {
  const camera = new Camera();
  const m = new Float32Array(48);
  camera.writeUniforms(m);
  const before = Array.from(m);
  jitterProjection(m, 0, 0, 0, 800, 600);
  assert.deepEqual(Array.from(m), before);
});

await check('refining waits for the view to be still, and no longer once it has been', () => {
  assert.ok(AA_SETTLE_MS >= 100 && AA_SETTLE_MS <= 400, 'longer than input gaps, short enough to follow a stop');
  assert.equal(aaRefineDelay(1000, 1000), AA_SETTLE_MS);
  assert.equal(aaRefineDelay(1000 + AA_SETTLE_MS / 2, 1000), AA_SETTLE_MS / 2);
  assert.equal(aaRefineDelay(1000 + AA_SETTLE_MS, 1000), 0);
  assert.equal(aaRefineDelay(5000, 1000), 0);
});

await check('a moving frame draws one pixel per CSS pixel, never more than the canvas', () => {
  assert.deepEqual(movingRenderSize(2504, 1778, 2), [1252, 889]);
  assert.deepEqual(movingRenderSize(1500, 900, 1.5), [1000, 600]);
  assert.deepEqual(movingRenderSize(800, 600, 1), [800, 600]);
  assert.deepEqual(movingRenderSize(800, 600, 0.5), [800, 600], 'a zoomed-out page never draws more');
  assert.deepEqual(movingRenderSize(1, 1, 2), [1, 1]);
});

console.log(`\nt188-antialias-test: ${passed}/9 pass`);
