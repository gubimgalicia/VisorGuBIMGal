// T-184: point coordinates, their CSV, and edge lines that run through neighbouring elements.
// Synthetic geometry checks every rule exactly; then both bridge models in test/models/bridges
// (gitignored, local only) run the whole path the app takes: stream, element boxes, neighbours
// of the same class, and the line along a girder. Without them that part is SKIPPED, unless
// GUBIM_REQUIRE_MODELS=1, which makes their absence a failure.
// Usage: node --experimental-strip-types test/t184-coordinates-edge-chain-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve extensionless and directory imports (../../shared/i18n) under Node ESM.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
      throw err;
    }
  }
});

const { accumulateElementBoxes, elementsAt } = await import('../src/domain/kernel/elementBoxes.ts');
const { EdgeGraph, traceEdgeChain, MAX_TURN_DEGREES } = await import('../src/domain/measure/edgeChain.ts');
const { snapEdge, snapMesh } = await import('../src/domain/measure/snap.ts');
const { createNeighbourLookup, elementEntries } = await import('../src/ui/viewer/elementIndex.ts');
const { buildCoordinatesCsv, coordinateMeasurements } = await import('../src/ui/viewer/coordinatesCsv.ts');
const { addSourcedPoint, chainLength, coordinateText, measurementText, startMeasurement } = await import(
  '../src/ui/viewer/measure.ts'
);
const { setLocale } = await import('../src/shared/i18n/index.ts');
setLocale('es');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const nearVec = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));

/** A mesh with only the given visible edges (no triangles), positions as [x, y, z] corners. */
function edgeMesh(corners, edges) {
  return {
    positions: new Float64Array(corners.flat()),
    indices: new Uint32Array(0),
    edges: new Uint32Array(edges.flat())
  };
}

// ---------------------------------------------------------------- element boxes

await test('boxes: f32 records, absolute through the origin; an element split across batches grows', () => {
  const boxes = new Map();
  const shapes = new Map();
  accumulateElementBoxes(
    {
      origin: [100, 200, 300],
      vertexFormat: 'f32',
      quantBox: null,
      positions: new Float32Array([0, 0, 0, 1, 2, 3, -1, 5, 0.5]),
      meshTable: new Uint32Array([7, 0, 2, 0, 0, 0, 0, 9, 2, 1, 0, 0, 0, 0]),
      shapes: [],
      instanceTable: new Uint32Array(0),
      instanceTransforms: new Float32Array(0)
    },
    boxes,
    shapes
  );
  assert.ok(nearVec([...boxes.get(7)], [100, 200, 300, 101, 202, 303]));
  assert.ok(nearVec([...boxes.get(9)], [99, 205, 300.5, 99, 205, 300.5]));
  // Element 7 again, in another batch further on.
  accumulateElementBoxes(
    {
      origin: [110, 200, 300],
      vertexFormat: 'f32',
      quantBox: null,
      positions: new Float32Array([4, 0, 10]),
      meshTable: new Uint32Array([7, 0, 1, 0, 0, 0, 0]),
      shapes: [],
      instanceTable: new Uint32Array(0),
      instanceTransforms: new Float32Array(0)
    },
    boxes,
    shapes
  );
  assert.ok(nearVec([...boxes.get(7)], [100, 200, 300, 114, 202, 310]));
});

await test('boxes: q16 positions on the batch grid, record index in the fourth word ignored', () => {
  const boxes = new Map();
  accumulateElementBoxes(
    {
      origin: [1000, 0, 0],
      vertexFormat: 'q16',
      quantBox: { min: [-5, 0, 2], max: [5, 20, 4] },
      positions: new Uint16Array([0, 0, 0, 0, 65535, 65535, 65535, 0, 32767, 0, 65535, 1]),
      meshTable: new Uint32Array([3, 0, 2, 0, 0, 0, 0, 4, 2, 1, 0, 0, 0, 0]),
      shapes: [],
      instanceTable: new Uint32Array(0),
      instanceTransforms: new Float32Array(0)
    },
    boxes,
    new Map()
  );
  assert.ok(nearVec([...boxes.get(3)], [995, 0, 2, 1005, 20, 4], 1e-9));
  const x = 1000 - 5 + (32767 * 10) / 65535;
  assert.ok(nearVec([...boxes.get(4)], [x, 0, 4, x, 0, 4], 1e-9));
});

await test('boxes: instances transform their shape box; the shape may come in an earlier batch', () => {
  const boxes = new Map();
  const shapes = new Map();
  const empty = {
    vertexFormat: 'f32',
    quantBox: null,
    positions: new Float32Array(0),
    meshTable: new Uint32Array(0)
  };
  accumulateElementBoxes(
    {
      ...empty,
      origin: [0, 0, 0],
      shapes: [{ shapeId: 1, box: { min: [-1, -1, -1], max: [1, 1, 1] } }],
      instanceTable: new Uint32Array(0),
      instanceTransforms: new Float32Array(0)
    },
    boxes,
    shapes
  );
  // Column-major 3x4: x scaled by 2, then moved by (5, 0, 0); the batch origin adds (0, 10, 0).
  accumulateElementBoxes(
    {
      ...empty,
      origin: [0, 10, 0],
      shapes: [],
      instanceTable: new Uint32Array([42, 1, 0, 0]),
      instanceTransforms: new Float32Array([2, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0])
    },
    boxes,
    shapes
  );
  assert.ok(nearVec([...boxes.get(42)], [3, 9, -1, 7, 11, 1]));
});

await test('elementsAt: boxes holding the point within the tolerance, among the candidates only', () => {
  const boxes = new Map([
    [1, new Float64Array([0, 0, 0, 1, 1, 1])],
    [2, new Float64Array([1.0005, 0, 0, 2, 1, 1])],
    [3, new Float64Array([5, 5, 5, 6, 6, 6])]
  ]);
  assert.deepEqual(elementsAt(boxes, [1, 0.5, 0.5], 1e-3), [1, 2]);
  assert.deepEqual(elementsAt(boxes, [1, 0.5, 0.5], 1e-4), [1]);
  assert.deepEqual(elementsAt(boxes, [1, 0.5, 0.5], 1e-3, [2, 3]), [2]);
});

// ---------------------------------------------------------------- edge chains

// An edge along a gentle bend in element A, p0..p4, turning 5 degrees at each corner; at p4 the
// end face turns 90 degrees. Element B carries the edge on from p4 (0.4 mm off) to p6.
const bend = (i) => {
  const a = (i * 5 * Math.PI) / 180;
  let x = 0;
  let y = 0;
  for (let k = 0; k < i; k++) {
    x += 10 * Math.cos((k * 5 * Math.PI) / 180);
    y += 10 * Math.sin((k * 5 * Math.PI) / 180);
  }
  return [x, y, 0, a];
};
const P = [0, 1, 2, 3, 4].map((i) => bend(i).slice(0, 3));
const heading = (20 * Math.PI) / 180;
const p5 = [P[4][0] + 10 * Math.cos(heading), P[4][1] + 10 * Math.sin(heading), 0];
const p6 = [p5[0] + 10 * Math.cos(heading), p5[1] + 10 * Math.sin(heading), 0];
const corner = [P[4][0] - 3 * Math.sin(heading), P[4][1] + 3 * Math.cos(heading), 0];
const meshA = edgeMesh([...P, corner], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]);
const meshB = edgeMesh([[P[4][0] + 0.0004, P[4][1], 0], p5, p6, [p5[0], p5[1], -2]], [[0, 1], [1, 2], [1, 3]]);

await test('chain: follows a bend through its corners and stops where the end face turns 90 degrees', async () => {
  const graph = new EdgeGraph();
  graph.add('A', meshA);
  const chain = await traceEdgeChain(graph, graph.pointOf('A', 1), graph.pointOf('A', 2));
  assert.equal(chain.points.length, 5);
  assert.ok(nearVec(chain.points[0], P[0]) || nearVec(chain.points[0], P[4]));
  assert.ok(near(chain.length, 40, 1e-9));
  assert.equal(chain.closed, false);
  assert.equal(chain.truncated, false);
});

await test('chain: loads the neighbour where the line reaches it, welds within 1 mm, goes on to its end', async () => {
  const graph = new EdgeGraph();
  graph.add('A', meshA);
  const asked = [];
  const expand = (point) => {
    asked.push(point);
    if (Math.hypot(point[0] - P[4][0], point[1] - P[4][1]) < 1e-3 && !graph.has('B')) graph.add('B', meshB);
  };
  const chain = await traceEdgeChain(graph, graph.pointOf('A', 0), graph.pointOf('A', 1), { expand });
  assert.equal(chain.points.length, 7);
  assert.deepEqual(chain.owners, ['A', 'A', 'A', 'A', 'A', 'B', 'B']);
  assert.ok(nearVec(chain.points[6], p6, 1e-9));
  assert.ok(near(chain.length, 60, 1e-6));
  // B's corner at p4 is A's, not a second point 0.4 mm away.
  assert.equal(graph.pointOf('B', 0), graph.pointOf('A', 4));
  // B's branch at p5 turns 90 degrees down: not taken.
  assert.ok(chain.points.every((p) => p[2] === 0));
  assert.ok(asked.length >= 7);
  // Any segment of the line gives the same line.
  for (const [key, a, b] of [['B', 1, 2], ['A', 3, 4]]) {
    const again = await traceEdgeChain(graph, graph.pointOf(key, a), graph.pointOf(key, b));
    const ends = (c) => [c.points[0], c.points.at(-1)].map((p) => p.map((v) => v.toFixed(6)).join()).sort().join('|');
    assert.equal(ends(again), ends(chain));
    assert.equal(again.points.length, 7);
  }
});

await test('chain: a loop comes back to its start and is closed; the straighter of two branches wins', async () => {
  const square = edgeMesh([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1], [1, 2], [2, 3], [3, 0]]);
  const g1 = new EdgeGraph();
  g1.add('S', square);
  const open = await traceEdgeChain(g1, g1.pointOf('S', 0), g1.pointOf('S', 1));
  assert.equal(open.points.length, 2, `turns of 90 degrees exceed ${MAX_TURN_DEGREES}`);
  const loop = await traceEdgeChain(g1, g1.pointOf('S', 0), g1.pointOf('S', 1), { maxTurnDegrees: 95 });
  assert.equal(loop.closed, true);
  assert.equal(loop.points.length, 4);
  assert.ok(near(loop.length, 4));

  const fork = edgeMesh(
    [[0, 0, 0], [1, 0, 0], [2, Math.tan((20 * Math.PI) / 180), 0], [2, Math.tan((10 * Math.PI) / 180), 0]],
    [[0, 1], [1, 2], [1, 3]]
  );
  const g2 = new EdgeGraph();
  g2.add('F', fork);
  const chain = await traceEdgeChain(g2, g2.pointOf('F', 0), g2.pointOf('F', 1));
  assert.ok(nearVec(chain.points.at(-1), [2, Math.tan((10 * Math.PI) / 180), 0]));
});

await test('chain: a T-junction keeps its middle vertex, walked either way or clicked on the long edge', async () => {
  // 0-1-2-3 along x; a long edge 1-3 lies over 1-2 and 2-3, as where two triangulations meet.
  const t = edgeMesh([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0]], [[0, 1], [1, 3], [1, 2], [2, 3], [3, 4]]);
  const g = new EdgeGraph();
  g.add('T', t);
  for (const [a, b] of [[0, 1], [3, 4], [1, 3], [3, 1], [2, 3]]) {
    const chain = await traceEdgeChain(g, g.pointOf('T', a), g.pointOf('T', b));
    assert.equal(chain.points.length, 5, `clicked ${a}-${b}`);
    assert.ok(near(chain.length, 4), `clicked ${a}-${b}: ${chain.length}`);
  }
});

await test('chain: a runaway line stops at the most points and says so', async () => {
  const n = 50;
  const corners = Array.from({ length: n }, (_, i) => [i, 0, 0]);
  const edges = Array.from({ length: n - 1 }, (_, i) => [i, i + 1]);
  const g = new EdgeGraph();
  g.add('L', edgeMesh(corners, edges));
  const chain = await traceEdgeChain(g, g.pointOf('L', 0), g.pointOf('L', 1), { maxPoints: 10 });
  assert.equal(chain.truncated, true);
  assert.equal(chain.points.length, 10);
});

// ---------------------------------------------------------------- edge snap

await test('snapEdge: the visible edge nearest the pointer, with its corners; nothing far from any edge', () => {
  // A unit plate at z = 0 seen from above: 100 px per metre, the ray straight down.
  const plate = snapMesh({
    positions: new Float64Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    edges: new Uint32Array([0, 1, 1, 2, 2, 3, 0, 3])
  });
  const viewport = {
    project: (p) => ({ x: p[0] * 100, y: p[1] * 100 }),
    rayAt: (x, y) => ({ origin: [x / 100, y / 100, 10], direction: [0, 0, -1] })
  };
  const hit = snapEdge(plate, viewport, { x: 50, y: 97 }, []);
  assert.deepEqual([hit.a, hit.b], [2, 3]);
  assert.ok(nearVec(hit.point, [0.5, 1, 0]));
  // Near a corner it still gives an edge, not a vertex.
  const atCorner = snapEdge(plate, viewport, { x: 99, y: 2 }, []);
  assert.ok(atCorner && [atCorner.a, atCorner.b].includes(1));
  assert.equal(snapEdge(plate, viewport, { x: 50, y: 50 }, []), null);
  // A section plane that removes the edge's whole side.
  assert.equal(snapEdge(plate, viewport, { x: 50, y: 97 }, [{ normal: [0, 1, 0], offset: 0.9 }]), null);
});

// ---------------------------------------------------------------- measurements and CSV

await test('coordinate and chain measurements: text, length, and CSV rows per point', () => {
  const ref = { modelId: 'm1', expressId: 12 };
  const step = addSourcedPoint(startMeasurement('coordinate', 1), [263840.0142, 4751900.7261, 1121.2289], {
    snap: 'vertex',
    ref
  });
  const point = step.done;
  assert.ok(point && !step.draft, 'one point completes a coordinate');
  assert.deepEqual(coordinateText(point.points[0]), { x: '263840.014', y: '4751900.726', z: '1121.229' });
  assert.equal(measurementText(point).value, 'X 263840.014 · Y 4751900.726 · Z 1121.229');
  assert.equal(measurementText(point).detail, 'vértice');

  const chain = {
    id: 2,
    kind: 'chain',
    points: [[0, 0, 0], [3, 4, 0], [3, 4, 12]],
    sources: [
      { snap: 'chain', ref },
      { snap: 'chain', ref },
      { snap: 'chain', ref: { modelId: 'm1', expressId: 13 } }
    ]
  };
  assert.equal(chainLength(chain), 17);
  assert.ok(measurementText(chain).value.startsWith('17.000'));
  assert.ok(measurementText(chain).value.endsWith('3 puntos'));
  assert.equal(chainLength({ ...chain, closed: true }), 17 + 13);

  const distance = { id: 3, kind: 'distance', points: [[0, 0, 0], [1, 0, 0]] };
  assert.deepEqual(coordinateMeasurements([distance, point, chain]).map((m) => m.id), [1, 2]);
  const csv = buildCoordinatesCsv([distance, point, chain], (r) =>
    r.expressId === 12
      ? { fileName: 'Puente.ifc', ifcType: 'IfcBeam', name: 'Viga cajón, tramo 1', globalId: 'G12' }
      : { fileName: 'Puente.ifc', ifcType: 'IfcBeam', name: 'Viga 13', globalId: 'G13' }
  );
  assert.ok(csv.startsWith('﻿'));
  const rows = csv.slice(1).split('\r\n');
  assert.equal(rows[0], 'Medición,Tipo,Punto,X,Y,Z,Ajuste,Modelo,Clase IFC,Nombre,GlobalId');
  assert.equal(rows.length, 1 + 1 + 3, 'a row per point; the distance is not a coordinate');
  assert.equal(rows[1], '1,Coordenadas,1,263840.014,4751900.726,1121.229,vértice,Puente.ifc,IfcBeam,"Viga cajón, tramo 1",G12');
  assert.equal(rows[4], '2,Línea de arista,3,3.000,4.000,12.000,línea de arista,Puente.ifc,IfcBeam,Viga 13,G13');
});

await test('neighbour lookup: same model and IFC class, box holding the point, never the element itself', () => {
  const tree = {
    root: {
      expressId: 1,
      type: 'IfcProject',
      children: [
        {
          expressId: 2,
          type: 'IfcBridgePart',
          children: [],
          elements: [
            { expressId: 10, type: 'IfcBeam', name: 'Tramo 1', via: 'contains' },
            { expressId: 11, type: 'IfcBeam', name: 'Tramo 2', via: 'contains' },
            { expressId: 20, type: 'IfcReinforcingBar', via: 'contains' }
          ]
        }
      ],
      elements: []
    }
  };
  assert.equal(elementEntries(tree).get(11).name, 'Tramo 2');
  const boxes = new Map([
    [10, new Float64Array([0, 0, 0, 10, 1, 1])],
    [11, new Float64Array([10, 0, 0, 20, 1, 1])],
    [20, new Float64Array([0, 0, 0, 20, 1, 1])],
    [30, new Float64Array([0, 0, 0, 20, 1, 1])]
  ]);
  const lookup = createNeighbourLookup(() => boxes, () => tree);
  assert.deepEqual(lookup({ modelId: 'm', expressId: 10 }, [10, 0.5, 0.5]), [{ modelId: 'm', expressId: 11 }]);
  assert.deepEqual(lookup({ modelId: 'm', expressId: 10 }, [5, 0.5, 0.5]), []);
  // Not in the tree: any element whose box holds the point.
  assert.deepEqual(
    lookup({ modelId: 'm', expressId: 30 }, [10, 0.5, 0.5]).map((r) => r.expressId),
    [10, 11, 20]
  );
});

// ---------------------------------------------------------------- the bridge models

const bridges = await import('./lib/bridges.mjs');
if (bridges.bridgeModelsPresent('t184')) {
  const { CAJON, PREFAB, CAJON_GIRDER, CAJON_TOP_EDGE, openBridge, lineFrom, linesThrough, edgeBetween, cajonTopEdge } = bridges;

  /** Every listed element's mesh lies inside the box gathered from the stream (q16 keeps < 1 mm). */
  function checkBoxes(m, types) {
    let checked = 0;
    for (const [id, { type }] of m.entries) {
      if (!types.includes(type)) continue;
      const mesh = m.meshOf(id);
      if (!mesh) continue;
      const box = m.boxes.get(id);
      assert.ok(box, `#${id} ${type} has geometry but no box`);
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < mesh.positions.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], mesh.positions[i + k]);
          hi[k] = Math.max(hi[k], mesh.positions[i + k]);
        }
      }
      for (let k = 0; k < 3; k++) {
        assert.ok(
          near(box[k], lo[k], 2e-3) && near(box[k + 3], hi[k], 2e-3),
          `#${id} ${type} box axis ${k}: ${[...box]} vs ${lo} ${hi}`
        );
      }
      checked++;
    }
    return checked;
  }

  const prefab = await openBridge(PREFAB);
  await test('prefab bridge: every beam, slab, wall, column, footing, pile and bearing box matches its mesh to 2 mm', () => {
    const checked = checkBoxes(prefab, ['IfcBeam', 'IfcSlab', 'IfcWall', 'IfcColumn', 'IfcFooting', 'IfcPile', 'IfcBearing']);
    assert.ok(checked >= 100, `${checked} elements checked`);
  });

  await test('prefab bridge: a precast girder edge is one 43.339 m segment and does not run into the next span', async () => {
    const line = await lineFrom(prefab, 2259, 135);
    assert.equal(line.points.length, 2);
    assert.ok(near(line.length, 43.339, 5e-4), `${line.length}`);
    assert.deepEqual(line.elements, [2259]);
  });

  await test('prefab bridge: the curved deck edge is 177.655 m through 71 points; the pier cap edge 15.500 m', async () => {
    const deck = await lineFrom(prefab, 161687, 216);
    assert.equal(deck.points.length, 71);
    assert.ok(near(deck.length, 177.655, 5e-4), `${deck.length}`);
    const cap = await lineFrom(prefab, 220608, 6);
    assert.equal(cap.points.length, 2);
    assert.ok(near(cap.length, 15.5, 5e-4), `${cap.length}`);
  });
  prefab.free();

  const cajon = await openBridge(CAJON);
  await test('box girder bridge: girder and deck boxes match their meshes to 2 mm', () => {
    const checked = checkBoxes(cajon, ['IfcBeam', 'IfcSlab', 'IfcWall', 'IfcColumn', 'IfcFooting', 'IfcBearing']);
    assert.ok(checked >= 40, `${checked} elements checked`);
  });

  const { start: START, end: END } = CAJON_TOP_EDGE;
  let girderLine = null;
  await test('box girder bridge: a top edge clicked on the first span runs 142.842 m through all 7 girder segments', async () => {
    const line = await cajonTopEdge(cajon);
    girderLine = line;
    assert.equal(line.points.length, CAJON_TOP_EDGE.points);
    assert.ok(near(line.length, CAJON_TOP_EDGE.length, 5e-4), `${line.length}`);
    assert.deepEqual([...line.elements].sort(), [...CAJON_GIRDER].sort());
    const ends = [line.points[0], line.points.at(-1)].map((p) => p.map((v) => +v.toFixed(3)));
    assert.ok(
      (nearVec(ends[0], START, 1.5e-3) && nearVec(ends[1], END, 1.5e-3)) ||
        (nearVec(ends[0], END, 1.5e-3) && nearVec(ends[1], START, 1.5e-3)),
      JSON.stringify(ends)
    );
    // No rebar, tendon or deck slab joined in: the same IFC class only.
    assert.ok(line.elements.every((id) => cajon.entries.get(id).type === 'IfcBeam'));
  });

  await test('box girder bridge: six edge lines run through all 7 segments; any edge on one gives that line', async () => {
    const lines = await linesThrough(cajon, CAJON_GIRDER[0], CAJON_GIRDER);
    assert.deepEqual(
      lines.map((l) => `${l.length.toFixed(3)}/${l.points.length}`).sort(),
      ['137.570/131', '137.570/131', '138.879/191', '141.565/202', '142.842/131', '142.842/131']
    );
    // Every edge of the first segment with both corners on a line, T-junction edges included.
    const mesh = cajon.meshOf(CAJON_GIRDER[0]);
    const key = (p) => p.map((v) => v.toFixed(3)).join();
    const corner = (i) => key([mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
    let clicked = 0;
    for (const line of lines) {
      const on = new Set(line.points.map(key));
      const want = [...on].sort().join('|');
      for (let e = 0; e * 2 < mesh.edges.length; e++) {
        if (!on.has(corner(mesh.edges[e * 2])) || !on.has(corner(mesh.edges[e * 2 + 1]))) continue;
        const got = await lineFrom(cajon, CAJON_GIRDER[0], e);
        assert.equal([...new Set(got.points.map(key))].sort().join('|'), want, `edge ${e} of a ${line.length.toFixed(3)} m line`);
        clicked++;
      }
    }
    assert.ok(clicked >= 200, `${clicked} edges clicked`);
  });

  await test('box girder bridge: the same line from a segment of the last span', async () => {
    // A segment of that line inside the last span, as a user would click it there.
    const last = `m#${CAJON_GIRDER.at(-1)}`;
    const k = girderLine.owners.findIndex((owner, i) => i > 0 && owner === last && girderLine.owners[i - 1] === last);
    assert.ok(k > 0, 'the line has a segment in the last span');
    const e = edgeBetween(cajon, CAJON_GIRDER.at(-1), girderLine.points[k - 1], girderLine.points[k]);
    assert.ok(e >= 0);
    const line = await lineFrom(cajon, CAJON_GIRDER.at(-1), e);
    assert.equal(line.points.length, CAJON_TOP_EDGE.points);
    assert.ok(near(line.length, CAJON_TOP_EDGE.length, 5e-4), `${line.length}`);
  });
  cajon.free();
}

console.log(`t184-coordinates-edge-chain: all ${passed} checks passed`);
