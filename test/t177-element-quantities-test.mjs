// Element quantities: mesh volume with a closed-mesh check, declared IFC quantities in SI, and
// the per-element CSV export with a chosen label.
// node --experimental-strip-types test/t177-element-quantities-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve extensionless relative imports and directory imports (such as ../i18n) under Node ESM.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});

const { computeMeshQuantities, enclosedVolumeM3, extractDeclaredQuantities, resolveElementQuantities, siFactor } =
  await import('../src/ui/viewer/elementQuantities.ts');
const { buildMedicionesCsv, resolveElementLabel } = await import('../src/ui/viewer/csvExport.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
  passed++;
}

const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected}`);

/**
 * An axis-aligned box as the kernel delivers it: 4 vertices per face (repeated across creases),
 * two outward triangles per face. `origin` lets a test move it far from the origin.
 */
function box(sx, sy, sz, origin = [0, 0, 0], { dropFace = false, flip = false } = {}) {
  const [ox, oy, oz] = origin;
  const p = (x, y, z) => [ox + x * sx, oy + y * sy, oz + z * sz];
  // Each face: 4 corners counter-clockwise seen from outside.
  const faces = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], // bottom (-z)
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], // top (+z)
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], // front (-y)
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], // back (+y)
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], // left (-x)
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)] // right (+x)
  ];
  const used = dropFace ? faces.slice(1) : faces;
  const positions = [];
  const indices = [];
  for (const face of used) {
    const base = positions.length / 3;
    for (const corner of face) positions.push(...corner);
    const tris = [
      [0, 1, 2],
      [0, 2, 3]
    ];
    for (const [a, b, c] of tris) {
      if (flip) indices.push(base + a, base + c, base + b);
      else indices.push(base + a, base + b, base + c);
    }
  }
  return {
    positions: new Float64Array(positions),
    indices: new Uint32Array(indices),
    edges: new Uint32Array()
  };
}

await test('a closed box: exact volume and area, reported closed', () => {
  const q = computeMeshQuantities(box(2, 3, 4));
  near(q.volume, 24);
  near(q.area, 2 * (6 + 8 + 12));
  assert.equal(q.closed, true);
  assert.equal(q.triangles, 12);
});

await test('far from the origin (georeferenced coordinates) the volume keeps its precision', () => {
  const q = computeMeshQuantities(box(0.012, 0.012, 1, [536_000.25, 4_712_345.5, 312.75]));
  // Rounding the inputs alone at 4.7e6 m costs ~1e-7 relative; the formula must add no more.
  near(q.volume, 0.012 * 0.012, 0.012 * 0.012 * 1e-6);
  assert.equal(q.closed, true);
});

await test('inward-wound triangles still give a positive volume and count as closed', () => {
  const q = computeMeshQuantities(box(1, 1, 1, [0, 0, 0], { flip: true }));
  near(q.volume, 1);
  assert.equal(q.closed, true);
});

await test('a box missing a face is open', () => {
  const q = computeMeshQuantities(box(1, 1, 1, [0, 0, 0], { dropFace: true }));
  assert.equal(q.closed, false);
});

await test('two separate closed boxes add up and stay closed', () => {
  const a = box(1, 1, 1);
  const b = box(2, 1, 1, [5, 0, 0]);
  const offset = a.positions.length / 3;
  const mesh = {
    positions: new Float64Array([...a.positions, ...b.positions]),
    indices: new Uint32Array([...a.indices, ...Array.from(b.indices, (i) => i + offset)]),
    edges: new Uint32Array()
  };
  const q = computeMeshQuantities(mesh);
  near(q.volume, 3);
  assert.equal(q.closed, true);
});

await test('enclosedVolumeM3: parts sharing an edge still enclose a volume, a gap does not', () => {
  const a = box(1, 1, 1);
  const b = box(1, 1, 1, [1, 1, 0]); // touches the first along one vertical edge
  const offset = a.positions.length / 3;
  const touching = {
    positions: new Float64Array([...a.positions, ...b.positions]),
    indices: new Uint32Array([...a.indices, ...Array.from(b.indices, (i) => i + offset)]),
    edges: new Uint32Array()
  };
  assert.equal(computeMeshQuantities(touching).closed, false);
  near(enclosedVolumeM3(touching), 2);
  near(enclosedVolumeM3(box(2, 3, 4)), 24);
  assert.equal(enclosedVolumeM3(box(1, 1, 1, [0, 0, 0], { dropFace: true })), null);
  assert.equal(enclosedVolumeM3(null), null);
});

await test('no mesh: zero quantities, not closed', () => {
  assert.deepEqual(computeMeshQuantities(null), { area: 0, volume: 0, closed: false, triangles: 0 });
});

await test('siFactor reads SI prefixes before the power and common imperial units', () => {
  assert.equal(siFactor(undefined, 3), 1);
  assert.equal(siFactor('m³', 3), 1);
  near(siFactor('mm³', 3), 1e-9, 1e-24);
  near(siFactor('cm³', 3), 1e-6, 1e-21);
  near(siFactor('mm²', 2), 1e-6, 1e-21);
  near(siFactor('mm', 1), 1e-3, 1e-18);
  near(siFactor('cubic foot', 3), 0.3048 ** 3, 1e-15);
  assert.equal(siFactor('m²', 3), undefined);
  assert.equal(siFactor('kg', 3), undefined);
});

const qto = (props) => ({
  propertySets: [
    { name: 'Pset_Common', properties: [{ name: 'Volume', value: 99, kind: 'property' }] },
    { name: 'Qto_Base', properties: props.map((p) => ({ kind: 'quantity', ...p })) }
  ]
});

await test('declared quantities: Net wins, only quantities count, units become SI', () => {
  const d = extractDeclaredQuantities(
    qto([
      { name: 'GrossVolume', value: 3_000_000_000, unit: 'mm³' },
      { name: 'NetVolume', value: 2_500_000_000, unit: 'mm³' },
      { name: 'NetSideArea', value: 1_500_000, unit: 'mm²' },
      { name: 'Length', value: 4000, unit: 'mm' }
    ])
  );
  near(d.volume.value, 2.5, 1e-12);
  assert.equal(d.volume.name, 'NetVolume');
  assert.equal(d.volume.setName, 'Qto_Base');
  near(d.area.value, 1.5, 1e-12);
  near(d.length.value, 4, 1e-12);
});

await test('a declared quantity in a unit of the wrong kind is ignored', () => {
  const d = extractDeclaredQuantities(qto([{ name: 'NetVolume', value: 5, unit: 'kg' }]));
  assert.equal(d.volume, undefined);
});

await test('resolveElementQuantities says where the volume came from', () => {
  assert.equal(resolveElementQuantities(qto([{ name: 'NetVolume', value: 2 }]), box(1, 1, 1)).volumeSource, 'ifc');
  const fromMesh = resolveElementQuantities({ propertySets: [] }, box(1, 2, 1));
  assert.equal(fromMesh.volumeSource, 'mesh');
  near(fromMesh.volume, 2);
  assert.equal(
    resolveElementQuantities({ propertySets: [] }, box(1, 1, 1, [0, 0, 0], { dropFace: true })).volumeSource,
    'open-mesh'
  );
  assert.equal(resolveElementQuantities({ propertySets: [] }, null).volumeSource, 'none');
});

await test('a quantity written twice (one in the wrong unit): the closed mesh picks it, area follows its set', () => {
  // As some exporters write it: a set in millimetre values in a file that declares m³ and m².
  const element = {
    propertySets: [
      {
        name: 'Qto_Wrong',
        properties: [
          { name: 'NetVolume', value: 3_200_000_000, kind: 'quantity', unit: 'm³' },
          { name: 'NetSideArea', value: 16_000_000, kind: 'quantity', unit: 'm²' }
        ]
      },
      {
        name: 'Qto_Right',
        properties: [
          { name: 'NetSideArea', value: 14.047, kind: 'quantity', unit: 'm²' },
          { name: 'NetVolume', value: 2.809, kind: 'quantity', unit: 'm³' }
        ]
      }
    ]
  };
  const d = extractDeclaredQuantities(element, { volume: 3.0, area: 34 });
  assert.equal(d.volume.setName, 'Qto_Right');
  near(d.volume.value, 2.809);
  near(d.area.value, 14.047);
  // Without a mesh to compare with, the first one stays.
  assert.equal(extractDeclaredQuantities(element).volume.setName, 'Qto_Wrong');
  const q = resolveElementQuantities(element, box(4, 0.2, 4));
  assert.equal(q.volumeSource, 'ifc');
  near(q.volume, 2.809);
  near(q.area, 14.047);
  // Both in one set, as in the sample wall: area chosen against half the mesh surface.
  const oneSet = { propertySets: [{ name: 'BaseQuantities', properties: [...element.propertySets[0].properties, ...element.propertySets[1].properties] }] };
  const q1 = resolveElementQuantities(oneSet, box(4, 0.2, 4));
  near(q1.volume, 2.809);
  near(q1.area, 14.047);
});

await test('a declared volume over 10x off the closed mesh is rejected for the mesh volume', () => {
  const element = qto([
    { name: 'NetVolume', value: 3_200_000_000, unit: 'm³' },
    { name: 'NetSideArea', value: 16_000_000, unit: 'm²' }
  ]);
  const q = resolveElementQuantities(element, box(4, 0.2, 4));
  assert.equal(q.volumeSource, 'mesh-ifc-rejected');
  near(q.volume, 3.2);
  // Its set's area goes with it: the mesh area is used.
  near(q.area, 2 * (0.8 + 16 + 0.8));
  // Within 10x it stays declared (an opening the mesh lacks, a gross volume).
  assert.equal(resolveElementQuantities(qto([{ name: 'NetVolume', value: 2.4 }]), box(4, 0.2, 4)).volumeSource, 'ifc');
  // An open mesh never overrules the file.
  assert.equal(
    resolveElementQuantities(element, box(4, 0.2, 4, [0, 0, 0], { dropFace: true })).volumeSource,
    'ifc'
  );
});

const details = {
  name: 'Pila P-3',
  globalId: '2O2Fr$t4X7Zf8NOew3FLOH',
  attributes: { Tag: '348921', ObjectType: 'Pila tipo A', Description: { type: 'IfcText', value: 'Fuste' } },
  typeObject: { expressId: 9, type: 'IfcColumnType', name: 'Pila circular D1500' },
  propertySets: [{ name: 'Datos', properties: [{ name: 'Marca', value: 'P3', kind: 'property' }] }]
};
const entry = { expressId: 42, name: 'Pila P-3' };

await test('resolveElementLabel reads each label field', () => {
  assert.equal(resolveElementLabel(entry, details, { field: 'name' }), 'Pila P-3');
  assert.equal(resolveElementLabel(entry, details, { field: 'tag' }), '348921');
  assert.equal(resolveElementLabel(entry, details, { field: 'globalId' }), '2O2Fr$t4X7Zf8NOew3FLOH');
  assert.equal(resolveElementLabel(entry, details, { field: 'objectType' }), 'Pila tipo A');
  assert.equal(resolveElementLabel(entry, details, { field: 'typeName' }), 'Pila circular D1500');
  assert.equal(resolveElementLabel(entry, details, { field: 'description' }), 'Fuste');
  assert.equal(resolveElementLabel(entry, details, { field: 'expressId' }), '#42');
  assert.equal(resolveElementLabel(entry, details, { field: 'property', propertyName: 'marca' }), 'P3');
  assert.equal(resolveElementLabel(entry, details, { field: 'property', propertyName: 'Nada' }), '');
});

const row = (expressId, label, volume, volumeSource, extra = {}) => ({
  modelId: 'm1',
  modelName: 'Model.ifc',
  expressId,
  ifcClass: 'IfcColumn',
  name: `Elemento ${expressId}`,
  storey: 'Sin planta',
  globalId: `G${expressId}`,
  length: 0,
  area: 1,
  volume,
  volumeSource,
  label,
  ...extra
});

await test('per-element CSV: one row per element, chosen label first, sorted naturally, with totals', () => {
  const rows = [row(3, 'P10', 1.5, 'mesh'), row(1, 'P2', 0.25, 'ifc'), row(2, '', 0.125, 'open-mesh')];
  const csv = buildMedicionesCsv(rows, 'element', { field: 'property', propertyName: 'Marca' });
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.length, 5);
  assert.equal(
    lines[0],
    'Marca,Clase IFC,Nombre,GlobalId,Planta,Longitud (m),Área (m²),Volumen (m³),Origen del volumen'
  );
  // Empty label sorts first and says which element it is; P2 before P10.
  assert.match(lines[1], /^Sin valor \(#2\),IfcColumn,Elemento 2,G2,/);
  assert.match(lines[1], /0\.1250,Malla abierta \(no fiable\)$/);
  assert.match(lines[2], /^P2,.*0\.2500,IFC declarado$/);
  assert.match(lines[3], /^P10,.*1\.5000,Malla cerrada$/);
  assert.match(lines[4], /^TOTAL,3,.*1\.8750,$/);
});

await test('per-element CSV drops the column the label already shows, adds the model when several', () => {
  const csv = buildMedicionesCsv(
    [row(1, 'Pila', 1, 'mesh'), row(2, 'Viga', 1, 'mesh', { modelId: 'm2', modelName: 'Other.ifc' })],
    'element',
    { field: 'name' }
  );
  const header = csv.slice(1).split('\r\n')[0];
  assert.equal(
    header,
    'Nombre,Clase IFC,GlobalId,Planta,Modelo,Longitud (m),Área (m²),Volumen (m³),Origen del volumen'
  );
});

await test('grouped CSV still works and counts elements without a reliable volume', () => {
  const csv = buildMedicionesCsv([row(1, '', 1, 'mesh'), row(2, '', 2, 'open-mesh')], 'class');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'Clase IFC,Elementos,Longitud (m),Área (m²),Volumen (m³),Elementos sin volumen fiable');
  assert.equal(lines[1], 'IfcColumn,2,0.000,2.000,3.000,1');
  assert.equal(lines[2], 'TOTAL,2,0.000,2.000,3.000,1');
});

console.log(`\nt177 element quantities: ${passed} passed`);
