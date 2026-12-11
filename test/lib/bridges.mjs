// The two bridge models in test/models/bridges (gitignored: private, local only), opened in the
// WASM kernel under Node the way the app opens them: the geometry stream, element boxes gathered
// on the way, the spatial tree, and the edge-line tool's neighbour lookup. Shared by t184 and the
// browser check test/e2e/bridges-check.mjs, which compares the app with what this computes.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsResolve } from '../../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const at = (rel) => pathToFileURL(path.join(REPO, rel)).href;

export const BRIDGES_DIR = path.join(REPO, 'test/models/bridges');
/** Cast-in-place box girder, project coordinates (UTM-like), 119 MB. */
export const CAJON = path.join(BRIDGES_DIR, 'Puente_Viga_Cajon_ALLPLAN.ifc');
/** Precast girders on piers, local coordinates, 14 MB. */
export const PREFAB = path.join(BRIDGES_DIR, 'Puente_Vigas_Prefabricadas_ALLPLAN.ifc');

/** The seven IfcBeam segments of the box girder, abutment to abutment, as the line crosses them. */
export const CAJON_GIRDER = [12968, 19524, 18271, 17539, 21726, 20096, 24734];
/** Ends of the girder's top edge that runs through all seven segments. */
export const CAJON_TOP_EDGE = {
  start: [263840.014, 4751900.726, 1121.229],
  end: [263823.017, 4752041.697, 1119.948],
  /** Where that edge leaves the first span. */
  firstSpanEnd: [263828.599, 4751946.072, 1120.531],
  length: 142.842,
  points: 131
};

/**
 * True when both models are here. Without them, prints why the caller skips, or throws when
 * GUBIM_REQUIRE_MODELS=1 asks for them.
 */
export function bridgeModelsPresent(who) {
  if (existsSync(CAJON) && existsSync(PREFAB)) return true;
  const message = `bridge models missing from ${BRIDGES_DIR}`;
  if (process.env.GUBIM_REQUIRE_MODELS === '1') throw new Error(`${who}: ${message}`);
  console.log(`SKIP ${who} real-model checks: ${message}`);
  return false;
}

let kernel = null;
async function loadKernel() {
  if (!kernel) {
    const api = await import(at('src/infrastructure/kernel/pkg/wasm_api.js'));
    api.initSync({ module: readFileSync(path.join(REPO, 'src/infrastructure/kernel/pkg/wasm_api_bg.wasm')) });
    const [{ takeBatch }, boxes, chain, index] = await Promise.all([
      import(at('scripts/lib/take-batch.mjs')),
      import(at('src/domain/kernel/elementBoxes.ts')),
      import(at('src/domain/measure/edgeChain.ts')),
      import(at('src/ui/viewer/elementIndex.ts'))
    ]);
    kernel = { api, takeBatch, ...boxes, ...chain, ...index };
  }
  return kernel;
}

/** Opens a model as the app does. Call `free()` when done. */
export async function openBridge(file) {
  const k = await loadKernel();
  const model = new k.api.Model(readFileSync(file));
  const boxes = new Map();
  const shapes = new Map();
  model.startStream();
  for (let view; (view = model.nextBatch(65536)); ) k.accumulateElementBoxes(k.takeBatch(view), boxes, shapes);
  model.finishStream();
  const json = JSON.parse(model.spatialTreeJson());
  const tree = { root: json.root ?? json };
  const meshOf = (id) => {
    const view = model.elementMesh(id);
    if (!view) return null;
    const mesh = { positions: view.takePositions(), indices: view.takeIndices(), edges: view.takeEdges() };
    view.free();
    return mesh;
  };
  const lookup = k.createNeighbourLookup(() => boxes, () => tree);
  return { model, boxes, tree, meshOf, lookup, entries: k.elementEntries(tree), free: () => model.free() };
}

/** The edge line through edge number `e` of element `id`, loading neighbours as the app's tool does. */
export async function lineFrom(m, id, e) {
  const k = await loadKernel();
  const mesh = m.meshOf(id);
  const graph = new k.EdgeGraph();
  graph.add(`m#${id}`, mesh);
  const expand = (point) => {
    for (const ref of m.lookup({ modelId: 'm', expressId: id }, point)) {
      const key = `m#${ref.expressId}`;
      if (graph.has(key)) continue;
      const other = m.meshOf(ref.expressId);
      if (other) graph.add(key, other);
    }
  };
  const chain = await k.traceEdgeChain(
    graph,
    graph.pointOf(`m#${id}`, mesh.edges[e * 2]),
    graph.pointOf(`m#${id}`, mesh.edges[e * 2 + 1]),
    { expand }
  );
  return { ...chain, elements: [...new Set(chain.owners)].map((key) => Number(key.slice(2))) };
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The edge of element `id` with a corner at `point` whose other corner lies nearest `toward`. */
export function edgeAt(m, id, point, toward) {
  const mesh = m.meshOf(id);
  const p = (i) => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
  let best = -1;
  let bestScore = Infinity;
  for (let e = 0; e * 2 < mesh.edges.length; e++) {
    const [a, b] = [p(mesh.edges[e * 2]), p(mesh.edges[e * 2 + 1])];
    const score = Math.min(dist(a, point), dist(b, point)) + Math.min(dist(a, toward), dist(b, toward)) * 1e-3;
    if (score < bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best;
}

/** The edge of element `id` from corner `p` to corner `q`, as an edge number; -1 when none. */
export function edgeBetween(m, id, p, q) {
  const mesh = m.meshOf(id);
  const is = (i, point) => dist([mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]], point) < 1e-3;
  for (let e = 0; e * 2 < mesh.edges.length; e++) {
    const [a, b] = [mesh.edges[e * 2], mesh.edges[e * 2 + 1]];
    if ((is(a, p) && is(b, q)) || (is(a, q) && is(b, p))) return e;
  }
  return -1;
}

/** The box girder's top edge, through all seven segments, as the app's tool finds it. */
export async function cajonTopEdge(m) {
  const e = edgeAt(m, CAJON_GIRDER[0], CAJON_TOP_EDGE.start, CAJON_TOP_EDGE.firstSpanEnd);
  return lineFrom(m, CAJON_GIRDER[0], e);
}

/**
 * Every distinct edge line through element `id` that runs through all of `through`, lowest first.
 * An edge whose two corners already lie on a line found is not traced again.
 */
export async function linesThrough(m, id, through) {
  const mesh = m.meshOf(id);
  const key = (p) => p.map((v) => v.toFixed(3)).join();
  const corner = (i) => key([mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
  const covered = new Set();
  const lines = [];
  for (let e = 0; e * 2 < mesh.edges.length; e++) {
    if (covered.has(corner(mesh.edges[e * 2])) && covered.has(corner(mesh.edges[e * 2 + 1]))) continue;
    const line = await lineFrom(m, id, e);
    for (const p of line.points) covered.add(key(p));
    if (through.every((other) => line.elements.includes(other))) lines.push({ ...line, edge: e });
  }
  const low = (line) => Math.min(...line.points.map((p) => p[2]));
  return lines.sort((a, b) => low(a) - low(b));
}
