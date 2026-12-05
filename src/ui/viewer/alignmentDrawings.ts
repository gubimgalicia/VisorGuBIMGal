import type { DrawingCut, DrawingOptions } from '../../domain/drawings/DrawingTypes';
import type { KernelPort } from '../../domain/kernel/KernelPort';
import type { ModelBounds, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  evaluateAlignment,
  evaluateVerticalProfile,
  formatStationPk,
  MIN_STATION_STEP_M,
  pkDecimalsForStep,
  sampleAlignmentPolyline,
  sampleAlignmentStations,
  type BoundAlignment
} from '../../domain/alignment/landXml';
import type { SectionState } from './section';
import { StreamingZipEntry, writeZip, type DeflatedZipEntry, type ZipEntry } from '../../domain/archive/zipArchive';

/**
 * Pure alignment drawing engine for L2:
 * - Cross-section normal to the horizontal alignment at a single PK (Cut::Plane + 3D section).
 * - Batch cross-sections every N m between two PKs packaged as a ZIP + summary CSV.
 * - Plan view sheet (SVG + DXF R12) with alignment centerline, perpendicular PK ticks and labels.
 * - Longitudinal profile sheet (SVG + DXF R12) from `<Profile><ProfAlign>` with design grade line,
 *   vertical curves, model elevation envelope, and civil guitar table (PK / elevation / grade).
 */

export interface AlignmentCrossSectionSpec {
  station: number;
  pkLabel: string;
  origin: [number, number, number];
  normal: [number, number, number];
  cut: DrawingCut;
}

export interface AlignmentBatchSectionInfo {
  station: number;
  pkLabel: string;
  easting: number;
  northing: number;
  elevation: number | null;
  dxfPath: string;
  svgPath: string;
}

export interface AlignmentBatchZipResult {
  fileName: string;
  zipBytes: Uint8Array;
  sections: AlignmentBatchSectionInfo[];
  summaryCsv: string;
  /** Path of the combined DXF of every section inside the ZIP; null when the kernel has none. */
  combinedDxfPath: string | null;
}

/** Name of the combined DXF holding every section of a batch, one framed cell per PK. */
export const COMBINED_SECTIONS_DXF = 'secciones_all.dxf';

/** Cell title in the combined DXF: the PK and the projection depth the section was cut with. */
export function combinedSectionTitle(pkLabel: string, depth: number | undefined): string {
  return depth === undefined
    ? `PK ${pkLabel} (prof. sin límite)`
    : `PK ${pkLabel} (prof. ${depth.toFixed(3)} m)`;
}

export interface AlignmentVectorSheet {
  svg: string;
  dxf: string;
  fileBaseName: string;
  stationCount: number;
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeFileSlug(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'eje';
}

function dxfHeader(layers: readonly { name: string; color: number }[]): string[] {
  const lines = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$ACADVER',
    '1',
    'AC1009',
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'TABLES',
    '0',
    'TABLE',
    '2',
    'LAYER',
    '70',
    String(layers.length)
  ];
  for (const layer of layers) {
    lines.push('0', 'LAYER', '2', layer.name, '70', '0', '62', String(layer.color), '6', 'CONTINUOUS');
  }
  lines.push('0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');
  return lines;
}

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number): string[] {
  return [
    '0',
    'LINE',
    '8',
    layer,
    '10',
    x1.toFixed(4),
    '20',
    y1.toFixed(4),
    '30',
    '0.0',
    '11',
    x2.toFixed(4),
    '21',
    y2.toFixed(4),
    '31',
    '0.0'
  ];
}

function dxfText(
  layer: string,
  x: number,
  y: number,
  height: number,
  text: string,
  rotationDeg = 0
): string[] {
  const ascii = text
    .replace(/[^\x20-\x7E]/g, ' ')
    .slice(0, 200);
  const out = [
    '0',
    'TEXT',
    '8',
    layer,
    '10',
    x.toFixed(4),
    '20',
    y.toFixed(4),
    '30',
    '0.0',
    '40',
    height.toFixed(4),
    '1',
    ascii
  ];
  if (Math.abs(rotationDeg) > 1e-3) {
    out.push('50', rotationDeg.toFixed(2));
  }
  return out;
}

function dxfFooter(lines: string[]): string {
  lines.push('0', 'ENDSEC', '0', 'EOF', '');
  return lines.join('\r\n');
}

/**
 * Computes the exact transverse cut plane normal to the horizontal alignment at `station`
 * (normal = unit tangent in local model XY, origin = evaluated axis point at Z mid).
 */
export function buildAlignmentCrossSectionCut(
  bound: BoundAlignment,
  station: number,
  options?: {
    depth?: number;
    bounds?: ModelBounds | null;
    flip?: boolean;
    /** Decimals in the PK label (default 2 = cm). */
    pkDecimals?: number;
  }
): AlignmentCrossSectionSpec {
  const sample = bound.evaluateLocal(station);
  const profileZ = bound.alignment.profile
    ? evaluateVerticalProfile(bound.alignment.profile, sample.station).elevation
    : null;
  const fallbackZ = options?.bounds
    ? (options.bounds.min.z + options.bounds.max.z) / 2
    : 0;
  const z = profileZ ?? fallbackZ;
  const sign = options?.flip ? -1 : 1;
  const normal: [number, number, number] = [
    sample.tangent[0] * sign,
    sample.tangent[1] * sign,
    0
  ];
  const origin: [number, number, number] = [sample.point[0], sample.point[1], z];
  const cut: DrawingCut = {
    kind: 'plane',
    origin,
    normal,
    // 0 is a real depth (the cut alone); only undefined means unlimited projection.
    ...(options?.depth !== undefined && options.depth >= 0 ? { depth: options.depth } : {})
  };
  return {
    station: sample.station,
    pkLabel: formatStationPk(sample.station, options?.pkDecimals ?? 2),
    origin,
    normal,
    cut
  };
}

/** Converts an alignment cross-section cut into a live 3D `SectionState` (`mode: 'face'`). */
export function buildAlignment3dSection(
  prev: SectionState,
  spec: AlignmentCrossSectionSpec
): SectionState {
  return {
    ...prev,
    mode: 'face',
    face: {
      origin: [...spec.origin],
      normal: [...spec.normal],
      offset: 0
    }
  };
}

/**
 * Generates transverse cross-section DXF + SVG drawings every `stepMeters` between `startSta`
 * and `endSta` via `Cut::Plane`, plus a `sections_summary.csv` and, when the kernel can build
 * one, a combined DXF with every section in a PK-ordered grid, bundled into a ZIP archive.
 */
export async function exportAlignmentSectionsZip(
  modelIds: readonly ModelId[],
  bound: BoundAlignment,
  kernel: Pick<KernelPort, 'generateDrawing' | 'exportDrawing' | 'discardDrawing'> &
    Partial<
      Pick<KernelPort, 'createDrawingGrid' | 'addDrawingToGrid' | 'writeDrawingGrid' | 'discardDrawingGrid'>
    >,
  options: {
    startStation: number;
    endStation: number;
    stepMeters: number;
    depth?: number;
    bounds?: ModelBounds | null;
    includeHiddenLines?: boolean;
    includeHatching?: boolean;
    signal?: AbortSignal;
    onProgress?: (phase: string, pct: number) => void;
  }
): Promise<AlignmentBatchZipResult> {
  const stations = sampleAlignmentStations(
    bound.alignment,
    options.stepMeters,
    options.startStation,
    options.endStation
  );
  const enc = new TextEncoder();
  const entries: (ZipEntry | DeflatedZipEntry)[] = [];
  const sections: AlignmentBatchSectionInfo[] = [];
  const slug = sanitizeFileSlug(bound.alignment.name);
  const includeHidden = options.includeHiddenLines ?? true;
  const includeHatch = options.includeHatching ?? true;
  const pkDecimals = pkDecimalsForStep(options.stepMeters, 2);
  // A kernel without grid support still exports every section; only the combined DXF is left out.
  const canGrid = !!(
    kernel.createDrawingGrid &&
    kernel.addDrawingToGrid &&
    kernel.writeDrawingGrid &&
    kernel.discardDrawingGrid
  );
  const gridId = canGrid ? await kernel.createDrawingGrid!() : null;
  let combinedDxfPath: string | null = null;

  try {
    for (let i = 0; i < stations.length; i++) {
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const sta = stations[i];
      const spec = buildAlignmentCrossSectionCut(bound, sta, {
        depth: options.depth,
        bounds: options.bounds,
        pkDecimals
      });
      const pct = Math.round(((i + 0.5) / Math.max(1, stations.length)) * 100);
      options.onProgress?.(`PK ${spec.pkLabel} (${i + 1}/${stations.length})`, pct);

      const drawOpts: DrawingOptions = {
        cut: spec.cut,
        frame: { kind: 'project' },
        includeProjection: true,
        includeHiddenLines: includeHidden,
        includeHatching: includeHatch
      };
      const generated = await kernel.generateDrawing([...modelIds], drawOpts);
      try {
        const safePk = spec.pkLabel.replace(/[^0-9+.-]/g, '_');
        const seq = String(i + 1).padStart(3, '0');
        const baseFile = `PK_${safePk}_${seq}`;
        const dxfRes = await kernel.exportDrawing(generated.drawingId, {
          format: 'dxf',
          fileName: baseFile,
          units: 'm',
          showHiddenLines: includeHidden,
          showHatching: includeHatch
        });
        const svgRes = await kernel.exportDrawing(generated.drawingId, {
          format: 'svg',
          fileName: baseFile,
          units: 'm',
          showHiddenLines: includeHidden,
          showHatching: includeHatch
        });
        const dxfBytes =
          typeof dxfRes.content === 'string' ? enc.encode(dxfRes.content) : dxfRes.content;
        const svgBytes =
          typeof svgRes.content === 'string' ? enc.encode(svgRes.content) : svgRes.content;
        const dxfPath = `dxf/${baseFile}.dxf`;
        const svgPath = `svg/${baseFile}.svg`;
        entries.push({ name: dxfPath, data: dxfBytes });
        entries.push({ name: svgPath, data: svgBytes });
        if (gridId !== null) {
          await kernel.addDrawingToGrid!(gridId, generated.drawingId, {
            pkM: sta,
            pkLabel: spec.pkLabel,
            title: combinedSectionTitle(spec.pkLabel, spec.cut.depth)
          });
        }

        const mapSample = bound.evaluateLocal(sta);
        const elev = bound.alignment.profile
          ? evaluateVerticalProfile(bound.alignment.profile, sta).elevation
          : null;
        sections.push({
          station: sta,
          pkLabel: spec.pkLabel,
          easting: mapSample.point[0],
          northing: mapSample.point[1],
          elevation: elev,
          dxfPath,
          svgPath
        });
      } finally {
        await kernel.discardDrawing(generated.drawingId);
      }
    }

    if (gridId !== null && sections.length > 0) {
      options.onProgress?.(COMBINED_SECTIONS_DXF, 100);
      // Deflated piece by piece as the kernel streams it: a long batch never sits whole in memory.
      const combined = new StreamingZipEntry(COMBINED_SECTIONS_DXF);
      await kernel.writeDrawingGrid!(
        gridId,
        { includeHiddenLines: includeHidden, includeHatching: includeHatch },
        (chunk) => combined.write(chunk),
        options.signal
      );
      entries.push(await combined.finish());
      combinedDxfPath = COMBINED_SECTIONS_DXF;
    }
  } finally {
    if (gridId !== null) await kernel.discardDrawingGrid!(gridId);
  }

  const csvRows = [
    'Index,PK,Station_m,LocalX_m,LocalY_m,ProfileZ_m,DXF,SVG',
    ...sections.map((s, idx) =>
      [
        idx + 1,
        s.pkLabel,
        s.station.toFixed(3),
        s.easting.toFixed(4),
        s.northing.toFixed(4),
        s.elevation !== null ? s.elevation.toFixed(4) : '',
        s.dxfPath,
        s.svgPath
      ].join(',')
    )
  ];
  const summaryCsv = csvRows.join('\r\n') + '\r\n';
  entries.push({ name: 'sections_summary.csv', data: enc.encode(summaryCsv) });

  const zipBytes = await writeZip(entries);
  options.onProgress?.('ZIP', 100);
  return {
    fileName: `${slug}_secciones_PK.zip`,
    zipBytes,
    sections,
    summaryCsv,
    combinedDxfPath
  };
}

/**
 * Generates an alignment plan sheet (SVG + DXF R12) in local model coordinates with the
 * centerline curve, perpendicular PK ticks, PK text labels every `stepMeters`, and optional
 * model bounding boxes for spatial context.
 */
export function generateAlignmentPlanSheet(
  bound: BoundAlignment,
  options?: {
    stepMeters?: number;
    startStation?: number;
    endStation?: number;
    modelBoxes?: ReadonlyArray<{ name: string; bounds: ModelBounds }>;
  }
): AlignmentVectorSheet {
  const alignment = bound.alignment;
  const step = Math.max(MIN_STATION_STEP_M, options?.stepMeters ?? Math.max(10, Math.round(alignment.length / 10)));
  const pkDecimals = pkDecimalsForStep(step, 2);
  const startSta = options?.startStation ?? alignment.staStart;
  const endSta = options?.endStation ?? alignment.staEnd;

  const polylineLocal = sampleAlignmentPolyline(alignment, Math.min(2, step / 4), startSta, endSta).map(
    (s) => bound.evaluateLocal(s.station)
  );
  const pkStations = sampleAlignmentStations(alignment, step, startSta, endSta);
  const pkSamples = pkStations.map((sta) => bound.evaluateLocal(sta));

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const s of polylineLocal) expand(s.point[0], s.point[1]);
  for (const box of options?.modelBoxes ?? []) {
    expand(box.bounds.min.x, box.bounds.min.y);
    expand(box.bounds.max.x, box.bounds.max.y);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 10;
    maxY = 10;
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const extent = Math.max(spanX, spanY);
  const pad = extent * 0.14;
  const tickHalf = Math.max(0.4, extent * 0.018);
  const labelOffset = tickHalf * 1.9;
  const textH = Math.max(0.35, extent * 0.022);
  const strokeW = Math.max(0.06, extent * 0.004);

  const vbX = minX - pad;
  const vbY = -(maxY + pad);
  const vbW = spanX + pad * 2;
  const vbH = spanY + pad * 2;

  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX.toFixed(3)} ${vbY.toFixed(3)} ${vbW.toFixed(3)} ${vbH.toFixed(3)}" style="background:#0b1120">`,
    `<title>${xmlEsc(alignment.name)} — Planta con PKs</title>`
  ];

  const dxf = dxfHeader([
    { name: 'ALIGN_AXIS', color: 4 },
    { name: 'ALIGN_TICKS', color: 5 },
    { name: 'ALIGN_PK_TEXT', color: 7 },
    { name: 'MODEL_BOUNDS', color: 8 }
  ]);

  // Model bounding boxes (subtle footprint reference)
  for (const box of options?.modelBoxes ?? []) {
    const x = box.bounds.min.x;
    const y = box.bounds.min.y;
    const w = box.bounds.max.x - box.bounds.min.x;
    const h = box.bounds.max.y - box.bounds.min.y;
    svgParts.push(
      `<rect x="${x.toFixed(3)}" y="${(-box.bounds.max.y).toFixed(3)}" width="${w.toFixed(3)}" height="${h.toFixed(3)}" fill="rgba(148,163,184,0.12)" stroke="#64748b" stroke-width="${(strokeW * 0.7).toFixed(4)}" stroke-dasharray="${(strokeW * 3).toFixed(3)} ${(strokeW * 2).toFixed(3)}" />`
    );
    dxf.push(
      ...dxfLine('MODEL_BOUNDS', x, y, x + w, y),
      ...dxfLine('MODEL_BOUNDS', x + w, y, x + w, y + h),
      ...dxfLine('MODEL_BOUNDS', x + w, y + h, x, y + h),
      ...dxfLine('MODEL_BOUNDS', x, y + h, x, y)
    );
  }

  // Centerline polyline
  if (polylineLocal.length >= 2) {
    const pts = polylineLocal.map((p) => `${p.point[0].toFixed(3)},${(-p.point[1]).toFixed(3)}`).join(' ');
    svgParts.push(
      `<polyline points="${pts}" fill="none" stroke="#0099cc" stroke-width="${(strokeW * 1.6).toFixed(4)}" stroke-linecap="round" stroke-linejoin="round" />`
    );
    for (let i = 1; i < polylineLocal.length; i++) {
      const a = polylineLocal[i - 1].point;
      const b = polylineLocal[i].point;
      dxf.push(...dxfLine('ALIGN_AXIS', a[0], a[1], b[0], b[1]));
    }
  }

  // Perpendicular PK ticks and labels
  for (const sample of pkSamples) {
    const [px, py] = sample.point;
    const [nx, ny] = sample.rightNormal;
    const x1 = px - nx * tickHalf;
    const y1 = py - ny * tickHalf;
    const x2 = px + nx * tickHalf;
    const y2 = py + ny * tickHalf;
    const lx = px + nx * labelOffset;
    const ly = py + ny * labelOffset;
    const pkText = formatStationPk(sample.station, pkDecimals);
    svgParts.push(
      `<line x1="${x1.toFixed(3)}" y1="${(-y1).toFixed(3)}" x2="${x2.toFixed(3)}" y2="${(-y2).toFixed(3)}" stroke="#33bce8" stroke-width="${strokeW.toFixed(4)}" />`,
      `<text x="${lx.toFixed(3)}" y="${(-ly).toFixed(3)}" fill="#f8fafc" font-family="ui-monospace,monospace" font-size="${textH.toFixed(3)}" dominant-baseline="middle">${xmlEsc(pkText)}</text>`
    );
    dxf.push(...dxfLine('ALIGN_TICKS', x1, y1, x2, y2));
    dxf.push(...dxfText('ALIGN_PK_TEXT', lx, ly, textH * 0.85, pkText));
  }

  svgParts.push('</svg>');
  return {
    svg: svgParts.join('\n'),
    dxf: dxfFooter(dxf),
    fileBaseName: `${sanitizeFileSlug(alignment.name)}-planta-pk`,
    stationCount: pkSamples.length
  };
}

/**
 * Generates a longitudinal profile sheet (SVG + DXF R12) along `[startStation, endStation]`:
 * - Design vertical alignment (`<Profile><ProfAlign>`) grade line + vertical curves (`ParaCurve`/`CircCurve`).
 * - Optional model elevation band (min/max Z) when models are loaded.
 * - Civil engineering guitar table underneath (PK, Cota rasante, Pendiente %).
 */
export function generateLongitudinalProfileSheet(
  bound: BoundAlignment,
  options?: {
    stepMeters?: number;
    startStation?: number;
    endStation?: number;
    verticalExaggeration?: number;
    modelBounds?: ModelBounds | null;
  }
): AlignmentVectorSheet {
  const alignment = bound.alignment;
  const profile = alignment.profile ?? null;
  const startSta = Math.max(alignment.staStart, options?.startStation ?? alignment.staStart);
  const endSta = Math.min(alignment.staEnd, options?.endStation ?? alignment.staEnd);
  const length = Math.max(MIN_STATION_STEP_M, endSta - startSta);
  const step = Math.max(MIN_STATION_STEP_M, options?.stepMeters ?? Math.max(10, Math.round(length / 8)));
  const pkDecimals = pkDecimalsForStep(step);
  const vExag = Math.max(1, Math.min(20, options?.verticalExaggeration ?? 5));

  const gridStations = sampleAlignmentStations(alignment, step, startSta, endSta);
  const denseStations = sampleAlignmentStations(alignment, Math.min(1, step / 8), startSta, endSta);

  const profileSamples = profile
    ? denseStations.map((s) => evaluateVerticalProfile(profile, s))
    : [];
  const gridProfileSamples = profile
    ? gridStations.map((s) => evaluateVerticalProfile(profile, s))
    : [];

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of profileSamples) {
    if (s.elevation < minZ) minZ = s.elevation;
    if (s.elevation > maxZ) maxZ = s.elevation;
  }
  if (options?.modelBounds) {
    if (options.modelBounds.min.z < minZ) minZ = options.modelBounds.min.z;
    if (options.modelBounds.max.z > maxZ) maxZ = options.modelBounds.max.z;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    minZ = 0;
    maxZ = 10;
  }
  const zMargin = Math.max(1, (maxZ - minZ) * 0.15);
  const datumZ = Math.floor(minZ - zMargin);
  const topZ = Math.ceil(maxZ + zMargin);
  const zSpan = Math.max(2, topZ - datumZ);

  // Coordinate space for SVG (pixels) and DXF (meters, scaled by vExag on Y)
  const plotW = 760;
  const plotH = 260;
  const marginL = 78;
  const marginR = 24;
  const marginT = 34;
  const guitarRowH = 24;
  const guitarH = guitarRowH * 3;
  const totalW = marginL + plotW + marginR;
  const totalH = marginT + plotH + guitarH + 18;

  const xOf = (sta: number) => marginL + ((sta - startSta) / length) * plotW;
  const yOf = (z: number) => marginT + plotH - ((z - datumZ) / zSpan) * plotH;

  const svg: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" style="background:#0b1120;font-family:ui-monospace,monospace">`,
    `<text x="${marginL}" y="20" fill="#f8fafc" font-size="13" font-weight="600">${xmlEsc(alignment.name)} — Perfil longitudinal (EV ${vExag}x · Plano comp. ${datumZ.toFixed(1)} m)</text>`
  ];

  const dxf = dxfHeader([
    { name: 'PROF_GRID', color: 8 },
    { name: 'PROF_RASANTE', color: 4 },
    { name: 'PROF_MODEL_ENV', color: 3 },
    { name: 'PROF_GUITAR', color: 7 }
  ]);

  // Plot border + horizontal elevation gridlines
  svg.push(
    `<rect x="${marginL}" y="${marginT}" width="${plotW}" height="${plotH}" fill="#0f172a" stroke="#334155" stroke-width="1" />`
  );
  const zTicks = 4;
  for (let i = 0; i <= zTicks; i++) {
    const zVal = datumZ + (zSpan * i) / zTicks;
    const py = yOf(zVal);
    svg.push(
      `<line x1="${marginL}" y1="${py.toFixed(1)}" x2="${marginL + plotW}" y2="${py.toFixed(1)}" stroke="#1e2b42" stroke-width="1" />`,
      `<text x="${marginL - 6}" y="${py.toFixed(1)}" fill="#94a3b8" font-size="10" text-anchor="end" dominant-baseline="middle">${zVal.toFixed(1)} m</text>`
    );
    const dxfY = (zVal - datumZ) * vExag;
    dxf.push(...dxfLine('PROF_GRID', 0, dxfY, length, dxfY));
  }

  // Optional model Z envelope band
  if (options?.modelBounds) {
    const yTop = yOf(options.modelBounds.max.z);
    const yBot = yOf(options.modelBounds.min.z);
    svg.push(
      `<rect x="${marginL}" y="${yTop.toFixed(1)}" width="${plotW}" height="${Math.max(1, yBot - yTop).toFixed(1)}" fill="rgba(52,211,153,0.12)" stroke="#34d399" stroke-width="1" stroke-dasharray="4 3" />`
    );
    const dyMin = (options.modelBounds.min.z - datumZ) * vExag;
    const dyMax = (options.modelBounds.max.z - datumZ) * vExag;
    dxf.push(
      ...dxfLine('PROF_MODEL_ENV', 0, dyMin, length, dyMin),
      ...dxfLine('PROF_MODEL_ENV', 0, dyMax, length, dyMax)
    );
  }

  // Vertical PK gridlines + guitar columns
  const guitarTop = marginT + plotH;
  svg.push(
    `<rect x="${marginL}" y="${guitarTop}" width="${plotW}" height="${guitarH}" fill="#111c32" stroke="#334155" stroke-width="1" />`,
    `<line x1="${marginL}" y1="${guitarTop + guitarRowH}" x2="${marginL + plotW}" y2="${guitarTop + guitarRowH}" stroke="#334155" stroke-width="1" />`,
    `<line x1="${marginL}" y1="${guitarTop + guitarRowH * 2}" x2="${marginL + plotW}" y2="${guitarTop + guitarRowH * 2}" stroke="#334155" stroke-width="1" />`,
    `<text x="${marginL - 6}" y="${guitarTop + 15}" fill="#cbd5e1" font-size="10" text-anchor="end">PK</text>`,
    `<text x="${marginL - 6}" y="${guitarTop + guitarRowH + 15}" fill="#33bce8" font-size="10" text-anchor="end">Rasante</text>`,
    `<text x="${marginL - 6}" y="${guitarTop + guitarRowH * 2 + 15}" fill="#94a3b8" font-size="10" text-anchor="end">Pend. %</text>`
  );

  const labelStepStride = Math.max(1, Math.ceil(gridStations.length / 8));
  for (let i = 0; i < gridStations.length; i++) {
    const sta = gridStations[i];
    const px = xOf(sta);
    const pkStr = formatStationPk(sta, pkDecimals);
    const profSample = gridProfileSamples[i] ?? null;
    svg.push(
      `<line x1="${px.toFixed(1)}" y1="${marginT}" x2="${px.toFixed(1)}" y2="${guitarTop + guitarH}" stroke="#1e2b42" stroke-width="1" />`
    );
    if (i % labelStepStride === 0 || i === gridStations.length - 1) {
      const anchor = i === 0 ? 'start' : i === gridStations.length - 1 ? 'end' : 'middle';
      svg.push(
        `<text x="${px.toFixed(1)}" y="${guitarTop + 15}" fill="#f8fafc" font-size="9.5" text-anchor="${anchor}">${xmlEsc(pkStr)}</text>`
      );
      if (profSample) {
        svg.push(
          `<text x="${px.toFixed(1)}" y="${guitarTop + guitarRowH + 15}" fill="#33bce8" font-size="9.5" text-anchor="${anchor}">${profSample.elevation.toFixed(2)}</text>`,
          `<text x="${px.toFixed(1)}" y="${guitarTop + guitarRowH * 2 + 15}" fill="#cbd5e1" font-size="9.5" text-anchor="${anchor}">${(profSample.grade * 100).toFixed(2)}%</text>`
        );
      }
    }
    const dx = sta - startSta;
    dxf.push(...dxfLine('PROF_GRID', dx, 0, dx, zSpan * vExag));
    dxf.push(...dxfText('PROF_GUITAR', dx, -Math.max(1.5, zSpan * vExag * 0.08), Math.max(0.6, length * 0.012), pkStr));
  }

  // Rasante (design vertical alignment polyline + PVI dots)
  if (profileSamples.length >= 2) {
    const pts = profileSamples
      .map((s) => `${xOf(s.station).toFixed(2)},${yOf(s.elevation).toFixed(2)}`)
      .join(' ');
    svg.push(
      `<polyline points="${pts}" fill="none" stroke="#0099cc" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />`
    );
    for (let i = 1; i < profileSamples.length; i++) {
      const a = profileSamples[i - 1];
      const b = profileSamples[i];
      dxf.push(
        ...dxfLine(
          'PROF_RASANTE',
          a.station - startSta,
          (a.elevation - datumZ) * vExag,
          b.station - startSta,
          (b.elevation - datumZ) * vExag
        )
      );
    }
    for (const v of profile!.vertices) {
      if (v.station >= startSta && v.station <= endSta) {
        const ev = evaluateVerticalProfile(profile!, v.station);
        svg.push(
          `<circle cx="${xOf(v.station).toFixed(1)}" cy="${yOf(ev.elevation).toFixed(1)}" r="3.5" fill="#33bce8" stroke="#0b1120" stroke-width="1" />`
        );
      }
    }
  } else {
    svg.push(
      `<text x="${marginL + plotW / 2}" y="${marginT + plotH / 2}" fill="#94a3b8" font-size="12" text-anchor="middle">Sin rasante &lt;ProfAlign&gt; en LandXML (solo planta horizontal)</text>`
    );
  }

  svg.push('</svg>');
  return {
    svg: svg.join('\n'),
    dxf: dxfFooter(dxf),
    fileBaseName: `${sanitizeFileSlug(alignment.name)}-perfil-longitudinal`,
    stationCount: gridStations.length
  };
}

export interface DevelopedElevationOptions {
  startStation?: number;
  endStation?: number;
  stepMeters?: number;
  /** Signed lateral offset from axis in metres (+ right, - left). */
  lateralOffset?: number;
  /** Side of the cut surface to project behind the cut ('right' or 'left'). */
  lookSide?: 'right' | 'left';
  /** Projection depth behind the cut surface in metres (0 = cut only, undefined = unlimited). */
  depth?: number;
  includeHiddenLines?: boolean;
  includeHatching?: boolean;
  /** Coordinate frame for developed drawing (`'map'` unrolls federated georeferenced models in shared CRS). */
  frame?: DrawingOptions['frame'];
  /** Model vertical offset `localToMap[14]` if `<ProfAlign>` elevations are in map Z while the cut is in local Z. */
  verticalShiftZ?: number;
  /** Model vertical scale `localToMap[10]` when converting `<ProfAlign>` map Z to local Z (`project` frame). */
  verticalScaleZ?: number;
  onProgress?: (phase: string, pct: number) => void;
}

export interface DevelopedElevationSheet extends AlignmentVectorSheet {
  diagnosticsCount: number;
  hasGeometry: boolean;
}


/**
 * Frame for an L3 developed elevation over these models. The `project` frame takes every model's
 * coordinates as shared, as the 3D view does, which misplaces federated models whose
 * `IfcMapConversion` differ. When two or more models are drawn, each has a `localToMap` and they
 * are not all the same, draw in the `map` frame so each model goes through its own conversion.
 */
export function developedElevationFrame(
  models: readonly Pick<ModelRecord, 'coordinateReference'>[]
): DrawingOptions['frame'] {
  if (models.length < 2) return { kind: 'project' };
  const mats = models.map((m) => m.coordinateReference?.localToMap);
  if (!mats.every((mat) => Array.isArray(mat) && mat.length === 16)) return { kind: 'project' };
  const first = mats[0]!;
  const differ = mats.some((mat) => mat!.some((v, k) => Math.abs(v - first[k]) > 1e-9));
  return differ ? { kind: 'map' } : { kind: 'project' };
}
/**
 * Samples the bound horizontal alignment into `[stationPk, x, y]` points in local model space
 * over `[startPk, endPk]` (with a small buffer so elements straddling the ends project cleanly).
 */
export function sampleDevelopedAlignmentSamples(
  bound: BoundAlignment,
  startPk: number,
  endPk: number,
  inMapFrame = false
): [number, number, number][] {
  const alignment = bound.alignment;
  const lo = Math.max(alignment.staStart, Math.min(startPk, endPk));
  const hi = Math.min(alignment.staEnd, Math.max(startPk, endPk));
  // Extend slightly past [lo, hi] when the alignment continues so straddling elements develop cleanly.
  const buf = Math.min(20, Math.max(2, (hi - lo) * 0.05));
  const s0 = Math.max(alignment.staStart, lo - buf);
  const s1 = Math.min(alignment.staEnd, hi + buf);

  const stations = new Set<number>([s0, lo, hi, s1]);
  for (const seg of alignment.segments) {
    const segStart = seg.staStart;
    const segEnd = seg.staStart + seg.length;
    if (segEnd < s0 || segStart > s1) continue;
    const a = Math.max(s0, segStart);
    const b = Math.min(s1, segEnd);
    stations.add(a);
    stations.add(b);
    if (seg.kind === 'line') continue;
    // Curves and clothoid spirals: sample finely so chord error stays below ~1 mm.
    const step = Math.max(0.5, Math.min(2.0, (b - a) / 16));
    const count = Math.min(2000, Math.max(2, Math.ceil((b - a) / step)));
    for (let i = 1; i < count; i++) {
      stations.add(a + ((b - a) * i) / count);
    }
  }

  const ordered = [...stations].filter((s) => s >= s0 - 1e-9 && s <= s1 + 1e-9).sort((a, b) => a - b);
  const out: [number, number, number][] = [];
  for (const sta of ordered) {
    if (out.length > 0 && Math.abs(sta - out[out.length - 1][0]) < 1e-6) continue;
    const sample = inMapFrame ? evaluateAlignment(alignment, sta) : bound.evaluateLocal(sta);
    out.push([sta, sample.point[0], sample.point[1]]);
  }
  return out;
}

/** Reads `$EXTMIN` / `$EXTMAX` (in metres) from a `cad-slicer` DXF R12 buffer. */
export function parseDxfDrawingBounds(
  dxfBytes: Uint8Array | string
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const text = typeof dxfBytes === 'string' ? dxfBytes : new TextDecoder('latin1').decode(dxfBytes);
  const lines = text.split(/\r?\n/);
  let minX = NaN;
  let minY = NaN;
  let maxX = NaN;
  let maxY = NaN;
  let section: 'none' | 'extmin' | 'extmax' = 'none';

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code === '0' && val === 'ENDSEC') break;
    if (code === '9') {
      if (val === '$EXTMIN') section = 'extmin';
      else if (val === '$EXTMAX') section = 'extmax';
      else section = 'none';
      continue;
    }
    if (section === 'extmin') {
      if (code === '10') minX = Number(val);
      else if (code === '20') minY = Number(val);
    } else if (section === 'extmax') {
      if (code === '10') maxX = Number(val);
      else if (code === '20') maxY = Number(val);
    }
  }

  if ([minX, minY, maxX, maxY].every(Number.isFinite) && maxX >= minX && maxY >= minY) {
    return { minX, minY, maxX, maxY };
  }
  return null;
}

/**
 * Superimposes vertical PK gridlines, `PK 0+000` labels, elevation Z ticks, and `<ProfAlign>`
 * design grade line (`RASANTE`) onto a `cad-slicer` developed elevation SVG + DXF R12.
 */
export function overlayDevelopedElevationAnnotations(
  baseSvg: string,
  baseDxf: string,
  bound: BoundAlignment,
  options: {
    startPk: number;
    endPk: number;
    stepMeters: number;
    verticalShiftZ?: number;
    verticalScaleZ?: number;
  }
): { svg: string; dxf: string; stationCount: number; hasGeometry: boolean } {
  const alignment = bound.alignment;
  const startPk = Math.max(alignment.staStart, Math.min(options.startPk, options.endPk));
  const endPk = Math.min(alignment.staEnd, Math.max(options.startPk, options.endPk));
  const step = Math.max(MIN_STATION_STEP_M, options.stepMeters);
  const pkDecimals = pkDecimalsForStep(step);
  const vShift = Number.isFinite(options.verticalShiftZ) ? options.verticalShiftZ! : 0;
  const vScale =
    Number.isFinite(options.verticalScaleZ) && Math.abs(options.verticalScaleZ!) > 1e-9
      ? options.verticalScaleZ!
      : 1;

  const pkStations = sampleAlignmentStations(alignment, step, startPk, endPk);
  const profile = alignment.profile ?? null;
  const denseStations = profile
    ? sampleAlignmentStations(alignment, Math.min(2, Math.max(0.5, (endPk - startPk) / 80)), startPk, endPk)
    : [];
  const rasantePts = profile
    ? denseStations.map((s) => {
        const ev = evaluateVerticalProfile(profile, s);
        return [s, (ev.elevation - vShift) / vScale] as const;
      })
    : [];

  const dxfBounds = parseDxfDrawingBounds(baseDxf);
  const hasGeometry = dxfBounds !== null && (dxfBounds.maxX > dxfBounds.minX || dxfBounds.maxY > dxfBounds.minY);

  // Derive exact world -> SVG transform matching crates/cad-slicer/src/svg.rs:
  //   sx = x - lowX + margin, sy = highY - y + margin
  let lowX = dxfBounds?.minX ?? startPk;
  let highX = dxfBounds?.maxX ?? endPk;
  let lowY = dxfBounds?.minY ?? (rasantePts.length > 0 ? Math.min(...rasantePts.map((p) => p[1])) - 2 : 0);
  let highY = dxfBounds?.maxY ?? (rasantePts.length > 0 ? Math.max(...rasantePts.map((p) => p[1])) + 2 : 10);
  if (highX <= lowX) highX = lowX + Math.max(1, endPk - startPk);
  if (highY <= lowY) highY = lowY + 10;

  const span = Math.max(highX - lowX, highY - lowY, 1e-3);
  const margin = Math.max(span * 0.02, 0.01);
  const strokeThin = Math.max(0.001, Math.min(0.08, span / 900));
  const fontH = Math.max(0.15, Math.min(2.5, span * 0.016));
  const extraBottom = fontH * 2.2;

  const toSvgX = (pk: number) => pk - lowX + margin;
  const toSvgY = (z: number) => highY - z + margin;

  // Build SVG overlay layer (inserted before closing </svg>, extending viewBox slightly at bottom for PK text).
  const overlaySvg: string[] = [];
  const dxfExtra: string[] = [];

  const gridTopY = highY;
  const gridBotY = lowY;
  const labelStride = Math.max(1, Math.ceil(pkStations.length / 10));

  overlaySvg.push('<g class="l3-pk-grid">');
  for (let i = 0; i < pkStations.length; i++) {
    const pk = pkStations[i];
    const pkLabel = formatStationPk(pk, pkDecimals);
    const sx = toSvgX(pk);
    overlaySvg.push(
      `<line x1="${sx.toFixed(4)}" y1="${toSvgY(gridTopY).toFixed(4)}" x2="${sx.toFixed(4)}" y2="${toSvgY(gridBotY).toFixed(4)}" stroke="#38bdf8" stroke-opacity="0.35" stroke-width="${strokeThin.toFixed(4)}" stroke-dasharray="${(strokeThin * 4).toFixed(4)} ${(strokeThin * 3).toFixed(4)}"/>`
    );
    if (i % labelStride === 0 || i === pkStations.length - 1) {
      const anchor = i === 0 ? 'start' : i === pkStations.length - 1 ? 'end' : 'middle';
      const labelY = toSvgY(gridBotY) + fontH * 1.25;
      overlaySvg.push(
        `<text x="${sx.toFixed(4)}" y="${labelY.toFixed(4)}" fill="#0284c7" font-family="ui-monospace,monospace" font-size="${fontH.toFixed(4)}" text-anchor="${anchor}">${xmlEsc(pkLabel)}</text>`
      );
    }
    dxfExtra.push(...dxfLine('L3_PK_GRID', pk, gridBotY, pk, gridTopY));
    dxfExtra.push(...dxfText('L3_PK_TEXT', pk, gridBotY - fontH * 1.2, fontH * 0.85, pkLabel));
  }
  overlaySvg.push('</g>');

  // Horizontal elevation Z ticks on left edge.
  const zTicks = 4;
  overlaySvg.push('<g class="l3-z-grid">');
  for (let i = 0; i <= zTicks; i++) {
    const zVal = gridBotY + ((gridTopY - gridBotY) * i) / zTicks;
    const sy = toSvgY(zVal);
    overlaySvg.push(
      `<line x1="${toSvgX(lowX).toFixed(4)}" y1="${sy.toFixed(4)}" x2="${toSvgX(highX).toFixed(4)}" y2="${sy.toFixed(4)}" stroke="#94a3b8" stroke-opacity="0.22" stroke-width="${(strokeThin * 0.8).toFixed(4)}"/>`,
      `<text x="${(toSvgX(lowX) + fontH * 0.2).toFixed(4)}" y="${(sy - fontH * 0.25).toFixed(4)}" fill="#64748b" font-family="ui-monospace,monospace" font-size="${(fontH * 0.85).toFixed(4)}">Z ${zVal.toFixed(1)} m</text>`
    );
  }
  overlaySvg.push('</g>');

  // Superimpose LandXML <Profile><ProfAlign> rasante grade line when present.
  if (rasantePts.length >= 2) {
    const ptsAttr = rasantePts
      .map(([pk, z]) => `${toSvgX(pk).toFixed(4)},${toSvgY(z).toFixed(4)}`)
      .join(' ');
    overlaySvg.push(
      `<polyline points="${ptsAttr}" fill="none" stroke="#e11d48" stroke-width="${(strokeThin * 2.4).toFixed(4)}" stroke-dasharray="${(strokeThin * 8).toFixed(4)} ${(strokeThin * 4).toFixed(4)}" stroke-linejoin="round"/>`
    );
    for (let i = 1; i < rasantePts.length; i++) {
      const [pk0, z0] = rasantePts[i - 1];
      const [pk1, z1] = rasantePts[i];
      dxfExtra.push(...dxfLine('L3_RASANTE', pk0, z0, pk1, z1));
    }
  }

  let finalSvg: string;
  if (baseSvg.includes('</svg>') && hasGeometry) {
    // Expand viewBox height slightly to leave room for the PK labels at the bottom.
    const vbMatch = /viewBox="([^"]+)"/.exec(baseSvg);
    let patched = baseSvg;
    if (vbMatch) {
      const nums = vbMatch[1].trim().split(/[\s,]+/).map(Number);
      if (nums.length === 4 && nums.every(Number.isFinite)) {
        const nextH = nums[3] + extraBottom;
        patched = patched.replace(
          vbMatch[0],
          `viewBox="${nums[0]} ${nums[1]} ${nums[2]} ${nextH.toFixed(4)}"`
        );
      }
    }
    finalSvg = patched.replace('</svg>', `${overlaySvg.join('\n')}\n</svg>`);
  } else {
    // Fallback standalone sheet when no geometry intersected the developed slice.
    const w = highX - lowX + margin * 2;
    const h = highY - lowY + margin * 2 + extraBottom;
    finalSvg = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toFixed(4)} ${h.toFixed(4)}">`,
      ...overlaySvg,
      '</svg>'
    ].join('\n');
  }

  // Inject L3_PK_GRID / L3_PK_TEXT / L3_RASANTE entities cleanly before ENDSEC / EOF in DXF.
  const endMarker = /\r?\n0\r?\nENDSEC\r?\n0\r?\nEOF\s*$/;
  let finalDxf: string;
  if (hasGeometry && endMarker.test(baseDxf)) {
    finalDxf = baseDxf.replace(
      endMarker,
      `\r\n${dxfExtra.join('\r\n')}\r\n0\r\nENDSEC\r\n0\r\nEOF\r\n`
    );
  } else {
    const fresh = dxfHeader([
      { name: 'L3_PK_GRID', color: 4 },
      { name: 'L3_PK_TEXT', color: 7 },
      { name: 'L3_RASANTE', color: 1 }
    ]);
    fresh.push(...dxfExtra);
    finalDxf = dxfFooter(fresh);
  }

  return {
    svg: finalSvg,
    dxf: finalDxf,
    stationCount: pkStations.length,
    hasGeometry
  };
}

/**
 * Generates an L3 developed longitudinal elevation along the LandXML alignment (`PK` vs `Z`):
 * unrolls curved & sloping structures straight via Rust `cad-slicer`, then superimposes
 * vertical PK gridlines, PK labels, Z ticks and `<ProfAlign>` rasante onto both SVG and DXF R12.
 */
export async function generateDevelopedElevationSheet(
  bound: BoundAlignment,
  modelIds: readonly ModelId[],
  kernel: Pick<KernelPort, 'generateDrawing' | 'exportDrawing' | 'discardDrawing'>,
  options: DevelopedElevationOptions = {}
): Promise<DevelopedElevationSheet> {
  const alignment = bound.alignment;
  const startPk = Math.max(alignment.staStart, options.startStation ?? alignment.staStart);
  const endPk = Math.min(alignment.staEnd, options.endStation ?? alignment.staEnd);
  const loPk = Math.min(startPk, endPk);
  const hiPk = Math.max(startPk, endPk);
  const length = Math.max(MIN_STATION_STEP_M, hiPk - loPk);
  const step = Math.max(MIN_STATION_STEP_M, options.stepMeters ?? Math.max(10, Math.round(length / 8)));
  const lateralOffset = Number.isFinite(options.lateralOffset) ? options.lateralOffset! : 0;
  const lookSide = options.lookSide === 'left' ? 'left' : 'right';
  const includeProjection = options.depth === undefined || options.depth > 0;
  const includeHiddenLines = includeProjection && (options.includeHiddenLines ?? true);
  const includeHatching = options.includeHatching ?? true;

  const frame: DrawingOptions['frame'] = options.frame ?? { kind: 'project' };
  const inMapFrame = frame.kind === 'map';
  const samples = sampleDevelopedAlignmentSamples(bound, loPk, hiPk, inMapFrame);
  const drawingOptions: DrawingOptions = {
    cut: {
      kind: 'developed',
      startPk: loPk,
      endPk: hiPk,
      lateralOffset,
      look: lookSide,
      samples,
      depth: options.depth
    },
    frame,
    includeProjection,
    includeHiddenLines,
    includeHatching
  };

  let drawingId: string | null = null;
  let diagnosticsCount = 0;
  let baseSvg = '';
  let baseDxf = '';
  try {
    const generated = await kernel.generateDrawing(modelIds, drawingOptions, options.onProgress);
    drawingId = generated.drawingId;
    diagnosticsCount = generated.diagnostics.filter((d) => d.severity !== 'info').length;

    const [svgExp, dxfExp] = await Promise.all([
      kernel.exportDrawing(drawingId, {
        format: 'svg',
        fileName: 'alzado-desarrollado',
        units: 'm',
        showHiddenLines: includeHiddenLines,
        showHatching: includeHatching
      }),
      kernel.exportDrawing(drawingId, {
        format: 'dxf',
        fileName: 'alzado-desarrollado',
        units: 'm',
        showHiddenLines: includeHiddenLines,
        showHatching: includeHatching
      })
    ]);

    baseSvg =
      typeof svgExp.content === 'string'
        ? svgExp.content
        : new TextDecoder('utf-8').decode(svgExp.content);
    baseDxf =
      typeof dxfExp.content === 'string'
        ? dxfExp.content
        : new TextDecoder('latin1').decode(dxfExp.content);
  } finally {
    if (drawingId) {
      void kernel.discardDrawing(drawingId).catch(() => undefined);
    }
  }

  const annotated = overlayDevelopedElevationAnnotations(baseSvg, baseDxf, bound, {
    startPk: loPk,
    endPk: hiPk,
    stepMeters: step,
    verticalShiftZ: inMapFrame ? 0 : options.verticalShiftZ,
    verticalScaleZ: inMapFrame ? 1 : options.verticalScaleZ
  });

  return {
    svg: annotated.svg,
    dxf: annotated.dxf,
    fileBaseName: `${sanitizeFileSlug(alignment.name)}-alzado-desarrollado`,
    stationCount: annotated.stationCount,
    diagnosticsCount,
    hasGeometry: annotated.hasGeometry
  };
}
