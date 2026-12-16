/**
 * Antialiasing, shared by both renderers.
 *
 * While the camera moves (a drag, the wheel, walking), each frame is drawn as cheaply as it can be:
 * no antialiasing at all, the frame of a viewer without it. WebGL2 also draws it at one pixel per
 * CSS pixel (`movingRenderSize`) in the corner of its scene framebuffer and stretches it in the copy
 * to the canvas it makes anyway: on a 2x screen, a quarter of the pixels. WebGPU draws straight to
 * the canvas at full size, because there the offscreen texture and the stretch pass cost more than
 * the pixels they save (measured on an Intel UHD 630, 2504x1778: 9.8 ms a frame at full size, 13 to
 * 17 ms at a quarter). Once the camera has been still for `AA_SETTLE_MS`, the view is drawn again at
 * full resolution and refined. Other changes (a selection, a preset view, a model loading) draw at
 * full resolution at once.
 *
 * At full resolution the scene draws into one of two textures, sample n of the average into
 * texture n % 2:
 *
 * - Sample 0 is not shifted, and goes from its texture to the canvas through FXAA, one full-screen
 *   pass.
 * - Once nothing has changed for `AA_SETTLE_MS`, the renderer draws up to `AA_SAMPLES` frames,
 *   each with the projection shifted by a different fraction of a pixel (`aaJitter`), and keeps
 *   their running average in a half-float texture (sample 1 first copies in sample 0, which the
 *   other texture still holds). That is supersampling spread over time: polygon outlines, the
 *   depth edges of C17 and features thinner than a pixel come out with their real coverage. The
 *   average goes to the canvas through FXAA, which fades out as samples come in
 *   (`aaFxaaStrength`), so the still image ends as the plain average.
 * - Refining stays out of the way of interaction. It waits `AA_SETTLE_MS` after the last change,
 *   so nothing extra is drawn in the gaps between the pointer moves of a slow drag or between the
 *   notches of a wheel. Each sample, and the full-resolution frame after a move, is drawn only once
 *   the GPU has finished the frame before, so at most one is ever queued in front of the frame
 *   that answers the next input.
 *
 * FXAA here is the simple, directional form: it measures the luma gradient over the four diagonal
 * neighbours, then blurs along the edge (across the gradient) with two or four taps, keeping the
 * two-tap result when the four-tap one leaves the local luma range. Written from the published
 * description of the method (T. Lottes, "FXAA", NVIDIA white paper, 2009).
 */

/** Frames averaged once the view stops changing; then rendering stops until it changes again. */
export const AA_SAMPLES = 16;

/** Samples after which FXAA is off: from then on the average alone is smoother. */
export const AA_FXAA_FADE = 8;

/**
 * Stillness, in milliseconds, before the jittered samples start: longer than the gaps between the
 * events of a drag or a wheel, short enough that the sharp image follows soon after a stop.
 */
export const AA_SETTLE_MS = 200;

/** Milliseconds still to wait at `now` before refining a view last changed at `lastChange`. */
export function aaRefineDelay(now: number, lastChange: number): number {
  return Math.max(0, lastChange + AA_SETTLE_MS - now);
}

/**
 * Size drawn while the camera moves, for a `width` x `height` canvas at `pixelRatio` device pixels
 * per CSS pixel: one pixel per CSS pixel, never more than the canvas. The full canvas on a 1x screen.
 */
export function movingRenderSize(width: number, height: number, pixelRatio: number): [number, number] {
  const scale = 1 / Math.max(1, pixelRatio);
  return [Math.max(1, Math.min(width, Math.round(width * scale))), Math.max(1, Math.min(height, Math.round(height * scale)))];
}

/** Element `index` of the van der Corput sequence in `base`, in [0, 1). */
function radicalInverse(index: number, base: number): number {
  let result = 0;
  let fraction = 1 / base;
  let i = index;
  while (i > 0) {
    result += (i % base) * fraction;
    i = Math.floor(i / base);
    fraction /= base;
  }
  return result;
}

/**
 * Sub-pixel offset of sample `k`, in pixels, each axis in [-0.5, 0.5). Sample 0 is not shifted, so
 * the first still frame is the one the moving camera showed. The rest follow the Halton (2, 3)
 * sequence, which spreads any prefix of it evenly over the pixel.
 */
export function aaJitter(k: number): [number, number] {
  if (k <= 0) return [0, 0];
  return [radicalInverse(k, 2) - 0.5, radicalInverse(k, 3) - 0.5];
}

/** FXAA strength for an average of `samples` frames: 1 for one frame, falling to 0. */
export function aaFxaaStrength(samples: number): number {
  return Math.max(0, Math.min(1, 1 - (samples - 1) / AA_FXAA_FADE));
}

/**
 * Shifts the column-major projection `m` (16 floats from `offset`) by `(jx, jy)` pixels of a
 * `width` x `height` target: clip x and y gain the shift times clip w, so the shift is the same in
 * perspective (w = -z) and orthographic projection (w = 1).
 */
export function jitterProjection(
  m: Float32Array,
  offset: number,
  jx: number,
  jy: number,
  width: number,
  height: number
): void {
  if (jx === 0 && jy === 0) return;
  const dx = (2 * jx) / Math.max(1, width);
  const dy = (2 * jy) / Math.max(1, height);
  for (let c = 0; c < 4; c++) {
    const w = m[offset + c * 4 + 3];
    m[offset + c * 4] += dx * w;
    m[offset + c * 4 + 1] += dy * w;
  }
}

/** FXAA tuning, the same in both shading languages. */
const FXAA_EDGE_MIN = '0.03125';
const FXAA_EDGE_REL = '0.125';
const FXAA_REDUCE_MUL = '0.125';
const FXAA_REDUCE_MIN = '0.0078125';
const FXAA_SPAN_MAX = '8.0';

/** Full-screen triangle from gl_VertexID, shared by the accumulation and resolve passes. */
export const AA_VERTEX_GLSL = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** Accumulation: the frame's colour, blended into the average by a constant weight. */
export const AA_ACCUMULATE_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_frame;
out vec4 outColor;
void main() {
  outColor = vec4(texelFetch(u_frame, ivec2(gl_FragCoord.xy), 0).rgb, 1.0);
}
`;

/** Resolve: sample 0, or the average, through FXAA at strength `u_strength`, to the canvas. */
export const AA_RESOLVE_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_image;
uniform float u_strength;
out vec4 outColor;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

void main() {
  vec2 texel = 1.0 / vec2(textureSize(u_image, 0));
  vec2 uv = gl_FragCoord.xy * texel;
  vec3 m = texture(u_image, uv).rgb;
  if (u_strength <= 0.0) { outColor = vec4(m, 1.0); return; }
  float lNW = luma(texture(u_image, uv + vec2(-1.0, -1.0) * texel).rgb);
  float lNE = luma(texture(u_image, uv + vec2(1.0, -1.0) * texel).rgb);
  float lSW = luma(texture(u_image, uv + vec2(-1.0, 1.0) * texel).rgb);
  float lSE = luma(texture(u_image, uv + vec2(1.0, 1.0) * texel).rgb);
  float lM = luma(m);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(${FXAA_EDGE_MIN}, lMax * ${FXAA_EDGE_REL})) { outColor = vec4(m, 1.0); return; }
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float reduce = max((lNW + lNE + lSW + lSE) * 0.25 * ${FXAA_REDUCE_MUL}, ${FXAA_REDUCE_MIN});
  float scale = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * scale, vec2(-${FXAA_SPAN_MAX}), vec2(${FXAA_SPAN_MAX})) * texel;
  vec3 a = 0.5 * (texture(u_image, uv + dir * (1.0 / 3.0 - 0.5)).rgb + texture(u_image, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 b = 0.5 * a + 0.25 * (texture(u_image, uv - dir * 0.5).rgb + texture(u_image, uv + dir * 0.5).rgb);
  float lB = luma(b);
  vec3 smoothed = (lB < lMin || lB > lMax) ? a : b;
  outColor = vec4(mix(m, smoothed, u_strength), 1.0);
}
`;

const AA_VERTEX_WGSL = /* wgsl */ `
@vertex
fn vs_aa(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** WebGPU accumulation, as AA_ACCUMULATE_GLSL. */
export const AA_ACCUMULATE_WGSL = /* wgsl */ `
@group(0) @binding(0) var aaFrame: texture_2d<f32>;
${AA_VERTEX_WGSL}
@fragment
fn fs_accumulate(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  return vec4<f32>(textureLoad(aaFrame, vec2<i32>(position.xy), 0).rgb, 1.0);
}
`;

/** WebGPU resolve, as AA_RESOLVE_GLSL. */
export const AA_RESOLVE_WGSL = /* wgsl */ `
struct ResolveParams {
  strength: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

@group(0) @binding(0) var aaImage: texture_2d<f32>;
@group(0) @binding(1) var aaSampler: sampler;
@group(0) @binding(2) var<uniform> aaParams: ResolveParams;
${AA_VERTEX_WGSL}
fn luma(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.299, 0.587, 0.114)); }

fn tap(uv: vec2<f32>) -> vec3<f32> { return textureSampleLevel(aaImage, aaSampler, uv, 0.0).rgb; }

@fragment
fn fs_resolve(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let texel = 1.0 / vec2<f32>(textureDimensions(aaImage));
  let uv = position.xy * texel;
  let m = tap(uv);
  if (aaParams.strength <= 0.0) { return vec4<f32>(m, 1.0); }
  let lNW = luma(tap(uv + vec2<f32>(-1.0, -1.0) * texel));
  let lNE = luma(tap(uv + vec2<f32>(1.0, -1.0) * texel));
  let lSW = luma(tap(uv + vec2<f32>(-1.0, 1.0) * texel));
  let lSE = luma(tap(uv + vec2<f32>(1.0, 1.0) * texel));
  let lM = luma(m);
  let lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  let lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(${FXAA_EDGE_MIN}, lMax * ${FXAA_EDGE_REL})) { return vec4<f32>(m, 1.0); }
  var dir = vec2<f32>(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  let reduce = max((lNW + lNE + lSW + lSE) * 0.25 * ${FXAA_REDUCE_MUL}, ${FXAA_REDUCE_MIN});
  let scale = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * scale, vec2<f32>(-${FXAA_SPAN_MAX}), vec2<f32>(${FXAA_SPAN_MAX})) * texel;
  let a = 0.5 * (tap(uv + dir * (1.0 / 3.0 - 0.5)) + tap(uv + dir * (2.0 / 3.0 - 0.5)));
  let b = 0.5 * a + 0.25 * (tap(uv - dir * 0.5) + tap(uv + dir * 0.5));
  let lB = luma(b);
  let smoothed = select(b, a, lB < lMin || lB > lMax);
  return vec4<f32>(mix(m, smoothed, aaParams.strength), 1.0);
}
`;
