// Writes a small building as three files that belong together: the model (building-5d.ifc), its
// budget (building-5d.bc3, FIEBDC-3/2024) and its plan (building-5d.plan.json), plus the values to
// expect from them (building-5d.expected.json). Everything comes from the design below; amounts are
// calculated with integers, never by the app.
// usage: node building-5d.mjs <out dir>
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] ?? '.';

// ---------------------------------------------------------------- design (metres)
const STOREYS = [
  { key: 'PB', name: 'Planta baja', z: 0 },
  { key: 'P1', name: 'Planta primera', z: 3 }
];
const HEIGHT = 2.8;
const GRID = [1.5, 5, 8.5].flatMap((x) => [2, 6].map((y) => [x, y]));

/** size: x, y, z; at: centre in plan and bottom. */
const elements = [];
let serial = 0;
const element = (e) => {
  // 22 characters of the IFC alphabet, and one with $ and _, which a reader must not cut.
  const guid = serial === 0 ? '2Bc3$5D_Gubim000000000' : `2Bc35DGubim${String(serial).padStart(11, '0')}`;
  serial++;
  elements.push({ guid, ...e });
};
GRID.forEach(([x, y], i) => {
  element({ group: 'footing', cls: 'IFCFOOTING', tail: '.PAD_FOOTING.', name: `Zapata Z${i + 1}`, storey: 0, size: [1.2, 1.2, 0.5], at: [x, y, -0.5], codes: '01.01' });
});
GRID.forEach(([x, y], i) => {
  element({ group: 'rebar', cls: 'IFCREINFORCINGMESH', name: `Parrilla Z${i + 1}`, storey: 0, size: [1, 1, 0.02], at: [x, y, -0.45], kg: 45, codes: '01.02' });
});
STOREYS.forEach((s, storey) => {
  GRID.forEach(([x, y], i) => {
    // No BC3 property: these can only be linked by the GUID in the budget.
    element({ group: `column-${s.key}`, cls: 'IFCCOLUMN', tail: '.COLUMN.', name: `Pilar ${s.key}-${i + 1}`, storey, size: [0.3, 0.3, HEIGHT], at: [x, y, s.z] });
  });
  element({ group: `slab-${s.key}`, cls: 'IFCSLAB', tail: '.FLOOR.', name: `Forjado ${s.key}`, storey, size: [10, 8, 0.2], at: [5, 4, s.z + HEIGHT], codes: '02.02' });
  for (const [i, [length, x, y, alongX]] of [
    [10, 5, 0.1, true],
    [10, 5, 7.9, true],
    [7.6, 0.1, 4, false],
    [7.6, 9.9, 4, false]
  ].entries()) {
    // Two items on one element, from the outside in (annex 9).
    element({ group: `wall-${s.key}`, cls: 'IFCWALL', tail: '.SOLIDWALL.', name: `Muro ${s.key}-${i + 1}`, storey, length, size: alongX ? [length, 0.2, HEIGHT] : [0.2, length, HEIGHT], at: [x, y, s.z], codes: '03.02,03.01' });
  }
  element({ group: 'toilet', cls: 'IFCSANITARYTERMINAL', tail: '.TOILETPAN.', name: `Inodoro ${s.key}`, storey, size: [0.4, 0.6, 0.4], at: [2.5, 0.8, s.z], codes: '04.01' });
});
const groupOf = (...keys) => elements.filter((e) => keys.includes(e.group));
const round = (n, d) => Number(n.toFixed(d));
const volumeOf = (e) => round(e.size[0] * e.size[1] * e.size[2], 6);

// ---------------------------------------------------------------- model
const R = (x) => (Number.isInteger(x) ? `${x}.` : String(round(x, 6)));
/** Text of a STEP file: what is not ASCII goes as \X2\. */
const S = (text) =>
  `'${text.replace(/'/g, "''").replace(/[^\x20-\x7e]/g, (c) => `\\X2\\${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}\\X0\\`)}'`;
const lines = [];
const add = (text) => {
  lines.push(`#${lines.length + 1}=${text};`);
  return `#${lines.length}`;
};
let aux = 0;
const gid = () => `'1AuxGubim5D${String(aux++).padStart(11, '0')}'`;
const point = (...c) => add(`IFCCARTESIANPOINT((${c.map(R).join(',')}))`);
const up = add('IFCDIRECTION((0.,0.,1.))');
const east = add('IFCDIRECTION((1.,0.,0.))');
const axes = (...c) => add(`IFCAXIS2PLACEMENT3D(${point(...c)},${up},${east})`);
const placement = (parent, ...c) => add(`IFCLOCALPLACEMENT(${parent},${axes(...c)})`);

const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${axes(0, 0, 0)},$)`);
const body = add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${context},$,.MODEL_VIEW.,$)`);
const units = add(
  `IFCUNITASSIGNMENT((${[
    add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)'),
    add('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)'),
    add('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)'),
    add('IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.)'),
    add('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)')
  ].join(',')}))`
);
const project = add(`IFCPROJECT(${gid()},$,${S('Edificio 5D de prueba')},$,$,$,$,(${context}),${units})`);
const buildingPlace = placement('$', 0, 0, 0);
const building = add(`IFCBUILDING(${gid()},$,${S('Edificio')},$,$,${buildingPlace},$,$,.ELEMENT.,$,$,$)`);
add(`IFCRELAGGREGATES(${gid()},$,$,$,${project},(${building}))`);
const storeyRefs = STOREYS.map((s) => {
  const place = placement(buildingPlace, 0, 0, s.z);
  return { place, ref: add(`IFCBUILDINGSTOREY(${gid()},$,${S(s.name)},$,$,${place},$,$,.ELEMENT.,${R(s.z)})`) };
});
add(`IFCRELAGGREGATES(${gid()},$,$,$,${building},(${storeyRefs.map((s) => s.ref).join(',')}))`);

for (const e of elements) {
  const [sx, sy, sz] = e.size;
  const { place } = storeyRefs[e.storey];
  const profile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${add(`IFCAXIS2PLACEMENT2D(${point(0, 0)},$)`)},${R(sx)},${R(sy)})`);
  const solid = add(`IFCEXTRUDEDAREASOLID(${profile},${axes(0, 0, 0)},${up},${R(sz)})`);
  const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`)}))`);
  const at = placement(place, e.at[0], e.at[1], e.at[2] - STOREYS[e.storey].z);
  const tail = e.cls === 'IFCREINFORCINGMESH' ? '$,$,$,$,$,$,$,$,$,$,$,$' : e.tail;
  e.ref = add(`${e.cls}('${e.guid}',$,${S(e.name)},$,$,${at},${shape},$,${tail})`);

  const quantities = {
    footing: [['Volume', 'NetVolume', volumeOf(e)]],
    rebar: [['Weight', 'NetWeight', e.kg]],
    column: [['Length', 'Length', HEIGHT], ['Volume', 'NetVolume', volumeOf(e)]],
    slab: [['Area', 'NetArea', sx * sy], ['Volume', 'NetVolume', volumeOf(e)]],
    wall: [['Length', 'Length', e.length], ['Area', 'NetSideArea', round((e.length ?? 0) * HEIGHT, 6)], ['Volume', 'NetVolume', volumeOf(e)]],
    toilet: []
  }[e.group.split('-')[0]];
  if (quantities.length > 0) {
    const refs = quantities.map(([kind, name, value]) => add(`IFCQUANTITY${kind.toUpperCase()}('${name}',$,$,${R(value)},$)`));
    const set = add(`IFCELEMENTQUANTITY(${gid()},$,'BaseQuantities',$,$,(${refs.join(',')}))`);
    add(`IFCRELDEFINESBYPROPERTIES(${gid()},$,$,$,(${e.ref}),${set})`);
  }
  if (e.codes) {
    const property = add(`IFCPROPERTYSINGLEVALUE('BC3',$,IFCTEXT('${e.codes}'),$)`);
    const set = add(`IFCPROPERTYSET(${gid()},$,'BC3',$,(${property}))`);
    add(`IFCRELDEFINESBYPROPERTIES(${gid()},$,$,$,(${e.ref}),${set})`);
  }
}
STOREYS.forEach((_, i) => {
  const refs = elements.filter((e) => e.storey === i).map((e) => e.ref);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${gid()},$,$,$,(${refs.join(',')}),${storeyRefs[i].ref})`);
});
const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');
FILE_NAME('building-5d.ifc','2026-12-30T00:00:00',(''),(''),'building-5d.mjs','building-5d.mjs','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${lines.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

// ---------------------------------------------------------------- budget
// Integers in thousandths (quantities, yields) and cents (money). Halves go up, as ~K asks.
const milli = (n) => BigInt(Math.round(n * 1000));
const cents = (n) => BigInt(Math.round(n * 100));
const divide = (n, by) => (n + by / 2n) / by;
const fixed = (n, d) => {
  const text = String(n).padStart(d + 1, '0');
  return `${text.slice(0, -d)}.${text.slice(-d)}`;
};
/** Quantity of a line: the product of what is not empty, to three decimals. */
const lineQuantity = (dims) => {
  const used = dims.filter((d) => d !== null);
  return divide(used.reduce((p, d) => p * milli(d), 1n), 1000n ** BigInt(used.length - 1));
};
/** One line per element: as many units as GUIDs. */
const each = (list, dims) => list.map((e) => ({ comment: e.name, guid: e.guid, dims: [1, ...dims(e)] }));
const wallDims = (faces) => (e) => [e.length, faces, HEIGHT];

const RESOURCES = {
  O01: { unit: 'h', name: 'Peón ordinario', price: 18.5, type: 1 },
  P01: { unit: 'm3', name: 'Hormigón HA-25', price: 72.4, type: 3 },
  '%CI': { unit: '%', name: 'Costes indirectos', price: 0, type: 0 }
};
const CHAPTERS = [
  {
    code: '01', name: 'Cimentación', items: [
      { code: '01.01', unit: 'm3', name: 'Hormigón en zapatas', text: 'Hormigón HA-25 en zapatas aisladas,\r\nvertido y vibrado.', breakdown: [['O01', 0.45], ['P01', 1.05], ['%CI', 0.03]], lines: each(groupOf('footing'), (e) => e.size) },
      { code: '01.02', unit: 'kg', name: 'Acero B500S en zapatas', price: 1.35, lines: each(groupOf('rebar'), (e) => [e.kg, null, null]) }
    ]
  },
  {
    code: '02', name: 'Estructura', items: [
      { code: '02.01', unit: 'm3', name: 'Hormigón en pilares', price: 310.25, lines: each(groupOf('column-PB', 'column-P1'), (e) => e.size) },
      // The first floor says 78 m2 and the model has 80: the comparison with the model must find it.
      { code: '02.02', unit: 'm2', name: 'Forjado de losa maciza de 20 cm', price: 64.9, lines: each(groupOf('slab-PB', 'slab-P1'), (e) => [e.group === 'slab-P1' ? 9.75 : 10, 8, null]) }
    ]
  },
  {
    code: '03', name: 'Albañilería', items: [
      { code: '03.01', unit: 'm2', name: 'Muro de bloque de 20 cm', price: 38.75, lines: each(groupOf('wall-PB', 'wall-P1'), wallDims(null)) },
      { code: '03.02', unit: 'm2', name: 'Enfoscado a dos caras', price: 12.45, lines: each(groupOf('wall-PB', 'wall-P1'), wallDims(2)) }
    ]
  },
  {
    code: '04', name: 'Instalaciones y varios', items: [
      { code: '04.01', unit: 'u', name: 'Inodoro', price: 185, lines: each(groupOf('toilet'), () => [null, null, null]) },
      // Nothing in the model: money that no element can bring into the plan.
      { code: '04.02', unit: 'u', name: 'Control de calidad', price: 1200, lines: [{ comment: 'Partida alzada', dims: [1, null, null, null] }] }
    ]
  }
];

const DATE = '30122026';
const records = [
  // "2" is a budget, as opposed to a price bank or a certification.
  `~V|Prueba de VisorGuBIMGal|FIEBDC-3/2024\\${DATE}|building-5d.mjs||ANSI|Edificio 5D de prueba|2||||`,
  '~K|2\\3\\3\\3\\2\\2\\2\\2\\EUR\\|0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\3\\3\\3\\2\\EUR\\||',
  '~I|building-5d.ifc|'
];
const concept = (code, unit, name, price, type = 0) => records.push(`~C|${code}|${unit}|${name}|${price}|${DATE}|${type}|`);
const expectedItems = {};
let pem = 0n;
const chapterTotals = [];
for (const chapter of CHAPTERS) {
  let total = 0n;
  for (const item of chapter.items) {
    let price = item.price === undefined ? 0n : cents(item.price);
    let last = 0n;
    for (const [code, rate] of item.breakdown ?? []) {
      // A percentage goes on all the lines before it.
      last = code.startsWith('%') ? divide(price * milli(rate), 1000n) : divide(cents(RESOURCES[code].price) * milli(rate), 1000n);
      price += last;
    }
    item.cents = price;
    item.quantities = item.lines.map((l) => lineQuantity(l.dims));
    item.quantity = item.quantities.reduce((a, b) => a + b, 0n);
    item.amount = divide(item.quantity * price, 1000n);
    total += item.amount;
    expectedItems[item.code] = { unit: item.unit, quantity: fixed(item.quantity, 3), price: fixed(price, 2), amount: fixed(item.amount, 2), guids: item.lines.filter((l) => l.guid).length };
  }
  chapterTotals.push(total);
  pem += total;
}
concept('EDIF5D##', '', 'Edificio 5D de prueba', fixed(pem, 2));
records.push(`~D|EDIF5D##|${CHAPTERS.map((c) => `${c.code}#\\1\\1\\`).join('')}|`);
CHAPTERS.forEach((chapter, c) => {
  concept(`${chapter.code}#`, '', chapter.name, fixed(chapterTotals[c], 2));
  records.push(`~D|${chapter.code}#|${chapter.items.map((i) => `${i.code}\\1\\${fixed(i.quantity, 3)}\\`).join('')}|`);
  chapter.items.forEach((item, i) => {
    concept(item.code, item.unit, item.name, fixed(item.cents, 2));
    if (item.text) records.push(`~T|${item.code}|${item.text}|`);
    if (item.breakdown) records.push(`~D|${item.code}|${item.breakdown.map(([code, rate]) => `${code}\\1\\${rate.toFixed(3)}\\`).join('')}|`);
    const measured = item.lines.map((l) => {
      const [n, ...dims] = l.dims;
      const text = [n.toFixed(2), ...dims.map((d) => (d === null ? '' : d.toFixed(3)))].join('\\');
      return `\\${l.comment}${l.guid ? `#${l.guid}` : ''}\\${text}\\`;
    });
    records.push(`~M|${chapter.code}#\\${item.code}|${c + 1}\\${i + 1}\\|${fixed(item.quantity, 3)}|${measured.join('')}||`);
  });
});
for (const [code, r] of Object.entries(RESOURCES)) concept(code, r.unit, r.name, r.price.toFixed(2), r.type);
// A record that the viewer does not use: it must still be there after saving.
records.push('~A|01.01|hormigón\\zapata\\|');
const bc3 = Buffer.from(`${records.join('\r\n')}\r\n\x1a`, 'latin1');

// ---------------------------------------------------------------- plan (Monday to Friday)
const TASKS = [
  ['T1', 'Cimentación', 'Estructura', 5, [], ['footing', 'rebar']],
  ['T2', 'Pilares planta baja', 'Estructura', 4, ['T1'], ['column-PB']],
  ['T3', 'Forjado planta baja', 'Estructura', 5, ['T2'], ['slab-PB']],
  ['T4', 'Pilares planta primera', 'Estructura', 4, ['T3'], ['column-P1']],
  ['T5', 'Forjado planta primera', 'Estructura', 5, ['T4'], ['slab-P1']],
  ['T6', 'Muros planta baja', 'Acabados', 6, ['T3'], ['wall-PB']],
  ['T7', 'Muros planta primera', 'Acabados', 6, ['T5', 'T6'], ['wall-P1']],
  ['T8', 'Aparatos sanitarios', 'Acabados', 2, ['T7'], ['toilet']]
];
const iso = (date) => date.toISOString().slice(0, 10);
/** The day `days` working days after `from`; with 0, the first working day from there. */
const workday = (from, days) => {
  const date = new Date(`${from}T00:00:00Z`);
  for (;;) {
    if (![0, 6].includes(date.getUTCDay()) && days-- === 0) return iso(date);
    date.setUTCDate(date.getUTCDate() + 1);
  }
};
const START = '2027-01-11';
const steps = [];
const expectedTasks = {};
for (const [id, name, phase, days, after, groups] of TASKS) {
  const ends = after.map((p) => steps.find((s) => s.id === p).end_date).sort();
  const start = workday(ends.at(-1) ?? START, 0);
  // `end_date` is exclusive: the day after the last one of work.
  const next = new Date(`${workday(start, days - 1)}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const guids = groupOf(...groups).map((e) => e.guid);
  steps.push({ id, name, phase, kind: 'construct', duration_days: days, start_date: start, end_date: iso(next), depends_on: after, lag_days: 0, ifc_guids: guids });
  // The share of each item that the lines of these elements hold, in thousandths of its unit.
  const own = new Set(guids);
  const share = {};
  for (const item of CHAPTERS.flatMap((c) => c.items)) {
    const quantity = item.lines.reduce((sum, l, i) => (own.has(l.guid) ? sum + item.quantities[i] : sum), 0n);
    if (quantity > 0n) share[item.code] = fixed(quantity, 3);
  }
  expectedTasks[id] = { start_date: start, end_date: iso(next), quantities: share };
}
const plan = { version: '1.0', project_name: 'Edificio 5D de prueba', start_date: START, calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] }, steps };

const percent = (n, p) => divide(n * p, 100n);
const pec = pem + percent(pem, 13n) + percent(pem, 6n);
const unlinked = CHAPTERS.flatMap((c) => c.items).find((i) => i.code === '04.02').amount;
const expected = {
  pem: fixed(pem, 2),
  pec: fixed(pec, 2),
  withVat: fixed(pec + percent(pec, 21n), 2),
  linked: fixed(pem - unlinked, 2),
  unlinked: fixed(unlinked, 2),
  chapters: Object.fromEntries(CHAPTERS.map((c, i) => [c.code, fixed(chapterTotals[i], 2)])),
  items: expectedItems,
  tasks: expectedTasks,
  elements: Object.fromEntries(elements.map((e) => [e.guid, { name: e.name, volume: volumeOf(e), ...(e.kg ? { kg: e.kg } : {}) }])),
  modelDiffers: { '02.02': { budget: '158.000', model: '160.000' } }
};

fs.mkdirSync(out, { recursive: true });
const write = (name, content) => fs.writeFileSync(path.join(out, name), content);
write('building-5d.ifc', ifc);
write('building-5d.bc3', bc3);
write('building-5d.plan.json', `${JSON.stringify(plan, null, 2)}\n`);
write('building-5d.expected.json', `${JSON.stringify(expected, null, 2)}\n`);
console.log(`${elements.length} elements, PEM ${expected.pem}, unlinked ${expected.unlinked}`);
