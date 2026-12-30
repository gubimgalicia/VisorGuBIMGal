import type { ElementDetails, ElementMesh } from '../../domain/kernel/KernelPort';

/**
 * Quantities of one element: what its IFC file declares (`IfcElementQuantity`, converted to SI)
 * and what its exact f64 mesh measures. Shared by the CSV export and the properties panel.
 */

export interface MeshQuantities {
  /** Total surface area of every triangle, m². */
  area: number;
  /** Enclosed volume, m³. Only trustworthy when `closed`. */
  volume: number;
  /**
   * Every edge, once vertices at the same position are merged, is shared by exactly two
   * triangles running it in opposite directions: the mesh encloses a volume.
   */
  closed: boolean;
  triangles: number;
}

export interface DeclaredQuantity {
  /** Converted to m, m², m³ or kg. */
  value: number;
  /** Name as written in the file, such as `NetVolume` or `NetWeight`. */
  name: string;
  /** Quantity set it came from, such as `Qto_WallBaseQuantities`. */
  setName: string;
}

export interface DeclaredQuantities {
  length?: DeclaredQuantity;
  area?: DeclaredQuantity;
  volume?: DeclaredQuantity;
  weight?: DeclaredQuantity;
}

/** Where the volume used for an element comes from. */
export type VolumeSource = 'ifc' | 'mesh' | 'mesh-ifc-rejected' | 'open-mesh' | 'none';

/** Geometric QA status comparing IFC declared volume against exact closed f64 mesh volume. */
export type QtoQaStatus =
  | 'ok'
  | 'mesh-only'
  | 'divergence'
  | 'rejected'
  | 'open-mesh'
  | 'no-geometry';

export interface ElementQuantities {
  length: number;
  area: number;
  volume: number;
  volumeSource: VolumeSource;
  /** Declared weight in kg when available; absent when the element has no convertible weight. */
  weight?: number;
}

export interface DetailedElementQuantities extends ElementQuantities {
  declaredLength?: number;
  declaredArea?: number;
  declaredVolume?: number;
  declaredWeight?: number;
  meshArea: number;
  meshVolume: number;
  meshClosed: boolean;
  triangles: number;
  /** Signed percentage `((meshVolume - declaredVolume) / declaredVolume) * 100` when closed mesh and positive declared volume. */
  volumeDiffPct: number | null;
  qaStatus: QtoQaStatus;
  /** Declared length along the element. Absent when the file only gives its height, width... */
  usableLength?: number;
  /** Declared area. Absent when `area` is the surface of the mesh, which adds up every face. */
  usableArea?: number;
  /** Declared weight in kg. Absent when the element has no trustworthy weight (never 0 by default). */
  usableWeight?: number;
}

const LENGTH_KEYS: readonly string[] = [
  'netlength',
  'length',
  'grosslength',
  'height',
  'depth',
  'width',
  'perimeter'
];

/** Of the keys above, those that measure along the element. */
const RUN_LENGTH_KEYS = new Set(['netlength', 'length', 'grosslength']);

const AREA_KEYS: readonly string[] = [
  'netarea',
  'netsidearea',
  'netfootprintarea',
  'area',
  'grossarea',
  'grosssidearea',
  'grossfootprintarea'
];

const VOLUME_KEYS: readonly string[] = ['netvolume', 'volume', 'grossvolume'];

const WEIGHT_KEYS: readonly string[] = [
  'netweight',
  'weight',
  'grossweight',
  'totalweight',
  'netmass',
  'mass',
  'grossmass'
];

const EMPTY_MESH: MeshQuantities = { area: 0, volume: 0, closed: false, triangles: 0 };

/**
 * Surface area, enclosed volume and closedness of an element's evaluated f64 mesh. Vertices at
 * the same position are merged first, since the kernel repeats them across creases. A mesh whose
 * triangles all wind inwards still counts as closed; its volume is returned positive.
 */
export function computeMeshQuantities(mesh: ElementMesh | null | undefined): MeshQuantities {
  if (!mesh || mesh.positions.length < 9 || mesh.indices.length < 3) return EMPTY_MESH;
  const pos = mesh.positions;
  const idx = mesh.indices;
  const vertexCount = Math.floor(pos.length / 3);

  // Merge vertices that share a position, so edges across creases pair up.
  const welded = new Uint32Array(vertexCount);
  const byPosition = new Map<string, number>();
  for (let v = 0; v < vertexCount; v++) {
    const key = `${pos[v * 3]},${pos[v * 3 + 1]},${pos[v * 3 + 2]}`;
    const existing = byPosition.get(key);
    if (existing === undefined) {
      byPosition.set(key, v);
      welded[v] = v;
    } else {
      welded[v] = existing;
    }
  }

  // Measured from the first vertex, so large georeferenced coordinates keep their precision.
  const refX = pos[0];
  const refY = pos[1];
  const refZ = pos[2];
  let area = 0;
  let sixVolume = 0;
  let triangles = 0;
  const directed = new Map<number, number>();
  let manifold = true;

  for (let i = 0; i + 2 < idx.length; i += 3) {
    const ia = idx[i];
    const ib = idx[i + 1];
    const ic = idx[i + 2];
    if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) {
      manifold = false;
      continue;
    }
    const a = ia * 3;
    const b = ib * 3;
    const c = ic * 3;
    const ax = pos[a] - refX;
    const ay = pos[a + 1] - refY;
    const az = pos[a + 2] - refZ;
    const bx = pos[b] - refX;
    const by = pos[b + 1] - refY;
    const bz = pos[b + 2] - refZ;
    const cx = pos[c] - refX;
    const cy = pos[c + 1] - refY;
    const cz = pos[c + 2] - refZ;

    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    area += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
    sixVolume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    triangles++;

    const wa = welded[ia];
    const wb = welded[ib];
    const wc = welded[ic];
    // A triangle with a repeated corner has no area and adds no volume: leave it out of the edges.
    if (wa === wb || wb === wc || wc === wa) continue;
    for (const [from, to] of [
      [wa, wb],
      [wb, wc],
      [wc, wa]
    ] as const) {
      const key = from * vertexCount + to;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }

  let closed = manifold && directed.size > 0;
  if (closed) {
    for (const [key, count] of directed) {
      const from = Math.floor(key / vertexCount);
      const to = key - from * vertexCount;
      if (count !== 1 || directed.get(to * vertexCount + from) !== 1) {
        closed = false;
        break;
      }
    }
  }

  return { area, volume: Math.abs(sixVolume) / 6, closed, triangles };
}

/**
 * Volume (m³) of a mesh that bounds a solid, or null when it has gaps. Unlike `closed`, parts that
 * share an edge are fine, such as the bars of a railing: what the sum of signed tetrahedra needs is
 * only that every edge is run as many times one way as the other.
 */
export function enclosedVolumeM3(mesh: ElementMesh | null | undefined): number | null {
  if (!mesh) return null;
  const { closed, volume, triangles } = computeMeshQuantities(mesh);
  if (triangles === 0) return null;
  if (closed) return volume;

  const { positions: pos, indices: idx } = mesh;
  const vertexCount = Math.floor(pos.length / 3);
  const byPosition = new Map<string, number>();
  const welded = new Uint32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    const key = `${pos[v * 3]},${pos[v * 3 + 1]},${pos[v * 3 + 2]}`;
    const first = byPosition.get(key) ?? v;
    byPosition.set(key, first);
    welded[v] = first;
  }
  const net = new Map<number, number>();
  for (let i = 0; i + 2 < idx.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = idx[i + e];
      const b = idx[i + ((e + 1) % 3)];
      if (a >= vertexCount || b >= vertexCount) return null;
      const from = welded[a];
      const to = welded[b];
      if (from === to) continue;
      const key = Math.min(from, to) * vertexCount + Math.max(from, to);
      net.set(key, (net.get(key) ?? 0) + (from < to ? 1 : -1));
    }
  }
  for (const count of net.values()) if (count !== 0) return null;
  return volume;
}

const SI_PREFIXES: ReadonlyArray<readonly [string, number]> = [
  ['da', 1e1],
  ['m', 1e-3],
  ['c', 1e-2],
  ['d', 1e-1],
  ['k', 1e3],
  ['h', 1e2],
  ['M', 1e6],
  ['G', 1e9],
  ['µ', 1e-6],
  ['μ', 1e-6],
  ['n', 1e-9]
];

const POUND_KG = 0.45359237;

/** Conversion-based mass units, by lower-cased name, as kg factors. */
const NAMED_MASS_UNITS: ReadonlyMap<string, number> = new Map([
  ['kg', 1],
  ['kilogram', 1],
  ['kilograms', 1],
  ['kilogramme', 1],
  ['kilogrammes', 1],
  ['kilo', 1],
  ['kilos', 1],
  ['g', 1e-3],
  ['gram', 1e-3],
  ['grams', 1e-3],
  ['gramme', 1e-3],
  ['grammes', 1e-3],
  ['mg', 1e-6],
  ['milligram', 1e-6],
  ['milligrams', 1e-6],
  ['milligramme', 1e-6],
  ['milligrammes', 1e-6],
  ['megagram', 1000],
  ['megagrams', 1000],
  ['t', 1000],
  ['tm', 1000],
  ['tn', 1000],
  ['tonne', 1000],
  ['tonnes', 1000],
  ['metric ton', 1000],
  ['metric tons', 1000],
  ['tonelada', 1000],
  ['toneladas', 1000],
  ['lb', POUND_KG],
  ['lbs', POUND_KG],
  ['lbm', POUND_KG],
  ['pound', POUND_KG],
  ['pounds', POUND_KG],
  ['pound-mass', POUND_KG],
  ['avoirdupois pound', POUND_KG],
  ['oz', POUND_KG / 16],
  ['ounce', POUND_KG / 16],
  ['ounces', POUND_KG / 16],
  ['short ton', POUND_KG * 2000],
  ['us ton', POUND_KG * 2000],
  ['long ton', POUND_KG * 2240],
  ['uk ton', POUND_KG * 2240],
  ['imperial ton', POUND_KG * 2240]
]);

/**
 * Factor that turns a mass value in `unit` into kilograms, or undefined when the unit is not a
 * mass unit. No unit means the value is already in kilograms. Case-sensitive SI prefixes on `g`
 * run first so `Mg` (1000 kg) and `mg` (1e-6 kg) do not collide.
 */
export function massKgFactor(unit: string | undefined): number | undefined {
  const label = (unit ?? '').trim();
  if (!label) return 1;
  if (label === 'kg') return 1;
  if (label === 'g') return 1e-3;
  if (label.endsWith('g')) {
    const prefix = label.slice(0, -1);
    const factor = SI_PREFIXES.find(([p]) => p === prefix)?.[1];
    if (factor !== undefined) return factor * 1e-3;
  }
  return NAMED_MASS_UNITS.get(label.toLowerCase());
}

const FOOT = 0.3048;
const INCH = 0.0254;
const YARD = 0.9144;

/** Conversion-based units, by lower-cased name, as m^power factors. */
const NAMED_UNITS: ReadonlyMap<string, readonly [number, 1 | 2 | 3]> = new Map([
  ['foot', [FOOT, 1]],
  ['feet', [FOOT, 1]],
  ['ft', [FOOT, 1]],
  ['inch', [INCH, 1]],
  ['in', [INCH, 1]],
  ['yard', [YARD, 1]],
  ['yd', [YARD, 1]],
  ['square foot', [FOOT ** 2, 2]],
  ['square feet', [FOOT ** 2, 2]],
  ['ft²', [FOOT ** 2, 2]],
  ['sq ft', [FOOT ** 2, 2]],
  ['square inch', [INCH ** 2, 2]],
  ['in²', [INCH ** 2, 2]],
  ['square yard', [YARD ** 2, 2]],
  ['cubic foot', [FOOT ** 3, 3]],
  ['cubic feet', [FOOT ** 3, 3]],
  ['ft³', [FOOT ** 3, 3]],
  ['cu ft', [FOOT ** 3, 3]],
  ['cubic inch', [INCH ** 3, 3]],
  ['in³', [INCH ** 3, 3]],
  ['cubic yard', [YARD ** 3, 3]],
  ['litre', [1e-3, 3]],
  ['liter', [1e-3, 3]],
  ['l', [1e-3, 3]]
]);

/**
 * Factor that turns a value in `unit` into m^power, or undefined when the unit is not one of
 * that dimension. No unit means the value is already in metres. The kernel labels SI units with
 * the prefix applied before the power (`mm³` is 1e-9 m³), and leaves values raw.
 */
export function siFactor(unit: string | undefined, power: 1 | 2 | 3): number | undefined {
  const label = (unit ?? '').trim();
  if (!label) return 1;
  const suffix = power === 1 ? 'm' : power === 2 ? 'm²' : 'm³';
  const alt = power === 1 ? 'm' : `m${power}`;
  for (const base of [suffix, alt]) {
    if (label === base) return 1;
    if (label.endsWith(base)) {
      const prefix = label.slice(0, -base.length);
      const factor = SI_PREFIXES.find(([p]) => p === prefix)?.[1];
      if (factor !== undefined) return factor ** power;
    }
  }
  const named = NAMED_UNITS.get(label.toLowerCase());
  if (named && named[1] === power) return named[0];
  return undefined;
}

/** Every convertible candidate for the first key in `keys` that the element declares. */
function candidates(
  details: Pick<ElementDetails, 'propertySets'>,
  keys: readonly string[],
  power: 1 | 2 | 3
): DeclaredQuantity[] {
  for (const key of keys) {
    const found: DeclaredQuantity[] = [];
    for (const pset of details.propertySets) {
      for (const prop of pset.properties) {
        if (prop.kind !== 'quantity') continue;
        if (prop.name.trim().toLowerCase() !== key) continue;
        if (typeof prop.value !== 'number' || !Number.isFinite(prop.value) || prop.value < 0) continue;
        const factor = siFactor(prop.unit, power);
        if (factor === undefined) continue;
        found.push({ value: prop.value * factor, name: prop.name, setName: pset.name });
      }
    }
    if (found.length > 0) return found;
  }
  return [];
}

/** Every convertible weight candidate, preferring standard IFC weight names over other IfcQuantityWeight entries. */
function weightCandidates(details: Pick<ElementDetails, 'propertySets'>): DeclaredQuantity[] {
  const isWeightQuantity = (prop: ElementDetails['propertySets'][number]['properties'][number]) => {
    if (prop.kind !== 'quantity') return false;
    if (prop.type && prop.type.startsWith('IfcQuantity') && prop.type !== 'IfcQuantityWeight') return false;
    return typeof prop.value === 'number' && Number.isFinite(prop.value) && prop.value >= 0;
  };
  for (const key of WEIGHT_KEYS) {
    const found: DeclaredQuantity[] = [];
    for (const pset of details.propertySets) {
      for (const prop of pset.properties) {
        if (!isWeightQuantity(prop)) continue;
        if (prop.name.trim().toLowerCase() !== key) continue;
        const factor = massKgFactor(prop.unit);
        if (factor === undefined) continue;
        found.push({ value: (prop.value as number) * factor, name: prop.name, setName: pset.name });
      }
    }
    if (found.length > 0) return found;
  }
  // Fallback for localized or custom IfcQuantityWeight names (e.g. `PesoNeto`).
  const typed: DeclaredQuantity[] = [];
  for (const pset of details.propertySets) {
    for (const prop of pset.properties) {
      if (prop.kind !== 'quantity' || prop.type !== 'IfcQuantityWeight') continue;
      if (typeof prop.value !== 'number' || !Number.isFinite(prop.value) || prop.value < 0) continue;
      const factor = massKgFactor(prop.unit);
      if (factor === undefined) continue;
      typed.push({ value: prop.value * factor, name: prop.name, setName: pset.name });
    }
  }
  return typed;
}

/** How far apart two positive values are, as a factor (1 = equal). */
function ratio(a: number, b: number): number {
  if (a <= 0 || b <= 0) return Infinity;
  return a > b ? a / b : b / a;
}

/**
 * The element's own `IfcElementQuantity` values, in SI, preferring Net over plain over Gross.
 * A quantity in a unit that cannot be converted is left out.
 *
 * Some exporters write the same quantity twice, one of them in the wrong unit (millimetre values
 * in a file that declares m³), even inside one set. Given the element's closed mesh, the
 * candidate nearest to it wins: the volume nearest the mesh volume, the area nearest half its
 * surface (one face of a wall or slab). The mesh only chooses between duplicates here. Without
 * it, area and length come from the volume's set when it has them, else the first one.
 */
export function extractDeclaredQuantities(
  details: Pick<ElementDetails, 'propertySets'> | null | undefined,
  closedMesh?: Pick<MeshQuantities, 'volume' | 'area'>
): DeclaredQuantities {
  if (!details?.propertySets) return {};
  const result: DeclaredQuantities = {};
  const nearest = (list: DeclaredQuantity[], target: number | undefined) =>
    target !== undefined && target > 0
      ? list.reduce<DeclaredQuantity | undefined>(
          (best, c) => (!best || ratio(c.value, target) < ratio(best.value, target) ? c : best),
          undefined
        )
      : undefined;
  const volumes = candidates(details, VOLUME_KEYS, 3);
  const volume = nearest(volumes, closedMesh?.volume) ?? volumes[0];
  const sameSet = (list: DeclaredQuantity[]) =>
    (volume && list.find((c) => c.setName === volume.setName)) ?? list[0];
  const areas = candidates(details, AREA_KEYS, 2);
  const length = sameSet(candidates(details, LENGTH_KEYS, 1));
  const area = (areas.length > 1 ? nearest(areas, closedMesh && closedMesh.area / 2) : undefined) ?? sameSet(areas);
  const weight = sameSet(weightCandidates(details));
  if (length) result.length = length;
  if (area) result.area = area;
  if (volume) result.volume = volume;
  if (weight) result.weight = weight;
  return result;
}

/**
 * A declared volume this many times larger or smaller than the element's closed mesh is taken for
 * a unit or export error, and the mesh volume is used instead. Openings the kernel could not cut
 * or a gross volume on a net element stay well inside this.
 */
export const DECLARED_VOLUME_MAX_RATIO = 10;

/** Default percentage divergence threshold between IFC declared volume and closed f64 mesh volume. */
export const DEFAULT_QA_TOLERANCE_PCT = 5;

/** Classifies QA status from resolved volume source and signed mesh-vs-IFC difference percentage. */
export function classifyVolumeQaStatus(
  volumeSource: VolumeSource,
  volumeDiffPct: number | null,
  qaTolerancePct = DEFAULT_QA_TOLERANCE_PCT
): QtoQaStatus {
  if (volumeSource === 'mesh-ifc-rejected') return 'rejected';
  if (volumeSource === 'open-mesh') return 'open-mesh';
  if (volumeSource === 'none') return 'no-geometry';
  if (volumeSource === 'mesh') return 'mesh-only';
  if (
    volumeDiffPct !== null &&
    Number.isFinite(volumeDiffPct) &&
    Math.abs(volumeDiffPct) > Math.max(0, qaTolerancePct)
  ) {
    return 'divergence';
  }
  return 'ok';
}

/**
 * Full quantities and geometric volume QA breakdown for one element.
 * Reused by the QTO inspector panel (Q1), Excel/CSV exports, and `resolveElementQuantities`.
 */
export function resolveElementQuantitiesDetailed(
  details: Pick<ElementDetails, 'propertySets'> | null | undefined,
  mesh: ElementMesh | null | undefined,
  qaTolerancePct = DEFAULT_QA_TOLERANCE_PCT
): DetailedElementQuantities {
  const fromMesh = computeMeshQuantities(mesh);
  const meshVolume = fromMesh.closed ? fromMesh.volume : undefined;
  const declared = extractDeclaredQuantities(details, fromMesh.closed ? fromMesh : undefined);

  const rejected =
    declared.volume !== undefined &&
    meshVolume !== undefined &&
    ratio(declared.volume.value, meshVolume) > DECLARED_VOLUME_MAX_RATIO;

  let volumeSource: VolumeSource;
  if (rejected) volumeSource = 'mesh-ifc-rejected';
  else if (declared.volume) volumeSource = 'ifc';
  else if (fromMesh.triangles === 0) volumeSource = 'none';
  else volumeSource = fromMesh.closed ? 'mesh' : 'open-mesh';

  const volumeDiffPct =
    fromMesh.closed && declared.volume !== undefined && declared.volume.value > 0
      ? ((fromMesh.volume - declared.volume.value) / declared.volume.value) * 100
      : null;

  const qaStatus = classifyVolumeQaStatus(volumeSource, volumeDiffPct, qaTolerancePct);

  // A rejected volume's set is not trusted for area, length or weight either.
  const trusted = (q?: DeclaredQuantity) =>
    rejected && q?.setName === declared.volume?.setName ? undefined : q;
  const area = trusted(declared.area);
  const run = trusted(declared.length);
  const weight = trusted(declared.weight);
  return {
    length: declared.length?.value ?? 0,
    area: area?.value ?? fromMesh.area,
    volume: rejected || !declared.volume ? fromMesh.volume : declared.volume.value,
    volumeSource,
    weight: weight?.value,
    declaredLength: declared.length?.value,
    declaredArea: declared.area?.value,
    declaredVolume: declared.volume?.value,
    declaredWeight: declared.weight?.value,
    meshArea: fromMesh.area,
    meshVolume: fromMesh.volume,
    meshClosed: fromMesh.closed,
    triangles: fromMesh.triangles,
    volumeDiffPct,
    qaStatus,
    usableLength: run && RUN_LENGTH_KEYS.has(run.name.trim().toLowerCase()) ? run.value : undefined,
    usableArea: area?.value,
    usableWeight: weight?.value
  };
}

/**
 * Length, area, volume and declared weight for one element, preferring the quantities its file
 * declares and falling back to its exact mesh. `volumeSource` says which one the volume is.
 */
export function resolveElementQuantities(
  details: Pick<ElementDetails, 'propertySets'> | null | undefined,
  mesh: ElementMesh | null | undefined
): ElementQuantities {
  const { length, area, volume, volumeSource, weight } = resolveElementQuantitiesDetailed(details, mesh);
  return weight === undefined ? { length, area, volume, volumeSource } : { length, area, volume, volumeSource, weight };
}

/** What the properties panel shows for the selected element while its mesh is measured. */
export type SelectedQuantities =
  | { status: 'loading'; declared: DeclaredQuantities }
  | { status: 'ready'; declared: DeclaredQuantities; mesh: MeshQuantities }
  | { status: 'error'; declared: DeclaredQuantities; message: string };
