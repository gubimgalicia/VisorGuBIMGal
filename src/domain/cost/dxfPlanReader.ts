/**
 * Pure TypeScript 2D ASCII DXF reader for plan quantity takeoff (A10).
 * Parses HEADER ($INSUNITS), TABLES (LAYER colors), BLOCKS, and ENTITIES
 * (LINE, LWPOLYLINE with bulges, POLYLINE/VERTEX, CIRCLE, ARC, ELLIPSE, SOLID/3DFACE, TEXT/MTEXT, INSERT).
 */

export interface PlanPoint {
  x: number;
  y: number;
}

export interface PlanBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PlanLayer {
  name: string;
  color: string;
  visible: boolean;
  entityCount: number;
}

export interface PlanTextLabel {
  x: number;
  y: number;
  text: string;
  height: number;
  layer: string;
}

export interface PlanVectorEntity {
  id: string;
  kind: 'line' | 'polyline' | 'polygon' | 'circle' | 'arc';
  layer: string;
  color?: string;
  /** Sampled 2D vertices in plan units (closed shapes repeat first point only if needed; check `closed`). */
  points: readonly PlanPoint[];
  closed: boolean;
  /** Exact length in plan units (including curved arc/bulge segments). */
  length: number;
  /** Exact enclosed area in plan units² when `closed === true`, else `0`. */
  area: number;
  /** Circle/arc center for center-snapping. */
  center?: PlanPoint;
}

export type DxfUnitCode = 0 | 1 | 2 | 4 | 5 | 6 | 7;

export interface ParsedDxfPlan {
  entities: readonly PlanVectorEntity[];
  texts: readonly PlanTextLabel[];
  layers: readonly PlanLayer[];
  bounds: PlanBounds;
  /** `$INSUNITS` code from DXF header (`6` = meters, `5` = cm, `4` = mm, `1` = inches, `2` = feet, `0` = unitless). */
  insUnits: number;
  /** Inferred meters per DXF unit, or `null` if unitless / unknown. */
  metersPerUnit: number | null;
  warnings: readonly string[];
}

const INSUNITS_TO_METERS: Record<number, number> = {
  1: 0.0254, // inches
  2: 0.3048, // feet
  4: 0.001, // millimeters
  5: 0.01, // centimeters
  6: 1, // meters
  7: 1000, // kilometers
  10: 0.9144, // yards
  14: 0.1 // decimeters
};

/** Standard AutoCAD Color Index (ACI) approximations for legible rendering on dark/light canvas. */
const ACI_COLORS: Record<number, string> = {
  1: '#ef4444',
  2: '#eab308',
  3: '#22c55e',
  4: '#06b6d4',
  5: '#3b82f6',
  6: '#d946ef',
  7: '#cbd5e1',
  8: '#64748b',
  9: '#94a3b8'
};

function aciToColor(aci: number | undefined): string {
  if (!aci || !Number.isFinite(aci)) return '#94a3b8';
  const idx = Math.abs(Math.trunc(aci));
  if (ACI_COLORS[idx]) return ACI_COLORS[idx];
  const hue = (idx * 37) % 360;
  return `hsl(${hue}, 65%, 58%)`;
}

interface DxfPair {
  code: number;
  value: string;
}

function readPairs(text: string): DxfPair[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: DxfPair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) continue;
    pairs.push({ code, value: lines[i + 1].trim() });
  }
  return pairs;
}

function num(v: string | undefined, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Distance between two 2D points. */
function dist(a: PlanPoint, b: PlanPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Signed shoelace area of a polygon in plan units². */
function shoelaceSigned(pts: readonly PlanPoint[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s * 0.5;
}

/**
 * Expands a DXF polyline segment with bulge `b = tan(theta/4)` into sampled points,
 * returning exact arc length and signed circular segment area contribution.
 */
function expandBulgeSegment(
  p1: PlanPoint,
  p2: PlanPoint,
  bulge: number
): { midPoints: PlanPoint[]; length: number; signedSectorArea: number } {
  const chord = dist(p1, p2);
  if (chord < 1e-12 || Math.abs(bulge) < 1e-7) {
    return { midPoints: [], length: chord, signedSectorArea: 0 };
  }
  const theta = 4 * Math.atan(bulge); // signed included angle in radians
  const absTheta = Math.abs(theta);
  const sinHalf = Math.sin(absTheta / 2);
  if (sinHalf < 1e-12) return { midPoints: [], length: chord, signedSectorArea: 0 };
  const radius = chord / (2 * sinHalf);
  const arcLength = radius * absTheta;
  // Signed area between chord and arc: positive for CCW bulge (>0), negative for CW (<0)
  const signedSectorArea = Math.sign(bulge) * 0.5 * radius * radius * (absTheta - Math.sin(absTheta));

  // Center of arc
  const mx = (p1.x + p2.x) * 0.5;
  const my = (p1.y + p2.y) * 0.5;
  const ux = (p2.x - p1.x) / chord;
  const uy = (p2.y - p1.y) / chord;
  // Left perpendicular (-uy, ux)
  const h = (chord * (1 - bulge * bulge)) / (4 * bulge);
  const cx = mx - uy * h;
  const cy = my + ux * h;

  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.min(48, Math.ceil(absTheta / (Math.PI / 18))));
  const midPoints: PlanPoint[] = [];
  for (let i = 1; i < steps; i++) {
    const a = startAngle + (theta * i) / steps;
    midPoints.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
  return { midPoints, length: arcLength, signedSectorArea };
}

interface RawEntity {
  type: string;
  layer: string;
  color?: string;
  points?: PlanPoint[];
  bulges?: number[];
  closed?: boolean;
  center?: PlanPoint;
  radius?: number;
  startAngleDeg?: number;
  endAngleDeg?: number;
  majorAxis?: PlanPoint;
  ratio?: number;
  startParam?: number;
  endParam?: number;
  text?: string;
  textHeight?: number;
  blockName?: string;
  insertPt?: PlanPoint;
  scaleX?: number;
  scaleY?: number;
  rotationDeg?: number;
}

function parseEntityGroups(pairs: readonly DxfPair[], start: number, end: number): RawEntity[] {
  const out: RawEntity[] = [];
  let i = start;
  while (i < end) {
    if (pairs[i].code !== 0) {
      i++;
      continue;
    }
    const type = pairs[i].value.toUpperCase();
    i++;
    if (type === 'ENDSEC' || type === 'ENDBLK' || type === 'EOF') break;

    if (type === 'POLYLINE') {
      let layer = '0';
      let color: string | undefined;
      let closed = false;
      while (i < end && pairs[i].code !== 0) {
        const { code, value } = pairs[i++];
        if (code === 8) layer = value || '0';
        else if (code === 62) color = aciToColor(num(value));
        else if (code === 70) closed = (Math.trunc(num(value)) & 1) !== 0;
      }
      const points: PlanPoint[] = [];
      const bulges: number[] = [];
      while (i < end) {
        if (pairs[i].code === 0) {
          const sub = pairs[i].value.toUpperCase();
          i++;
          if (sub === 'SEQEND') {
            while (i < end && pairs[i].code !== 0) i++;
            break;
          }
          if (sub === 'VERTEX') {
            let x = 0;
            let y = 0;
            let bulge = 0;
            while (i < end && pairs[i].code !== 0) {
              const { code, value } = pairs[i++];
              if (code === 10) x = num(value);
              else if (code === 20) y = num(value);
              else if (code === 42) bulge = num(value);
            }
            points.push({ x, y });
            bulges.push(bulge);
            continue;
          }
        } else {
          i++;
        }
      }
      if (points.length >= 2) {
        out.push({ type: 'LWPOLYLINE', layer, color, points, bulges, closed });
      }
      continue;
    }

    const ent: RawEntity = { type, layer: '0' };
    let x1 = 0;
    let y1 = 0;
    let x2 = 0;
    let y2 = 0;
    let x3 = 0;
    let y3 = 0;
    let x4 = 0;
    let y4 = 0;
    let has4 = false;
    const lwPts: PlanPoint[] = [];
    const lwBulges: number[] = [];
    let curPt: PlanPoint | null = null;
    let curBulge = 0;

    while (i < end && pairs[i].code !== 0) {
      const { code, value } = pairs[i++];
      if (code === 8) ent.layer = value || '0';
      else if (code === 62) ent.color = aciToColor(num(value));
      else if (type === 'LWPOLYLINE') {
        if (code === 70) ent.closed = (Math.trunc(num(value)) & 1) !== 0;
        else if (code === 10) {
          if (curPt) {
            lwPts.push(curPt);
            lwBulges.push(curBulge);
          }
          curPt = { x: num(value), y: 0 };
          curBulge = 0;
        } else if (code === 20 && curPt) {
          curPt.y = num(value);
        } else if (code === 42) {
          curBulge = num(value);
        }
      } else if (type === 'LINE') {
        if (code === 10) x1 = num(value);
        else if (code === 20) y1 = num(value);
        else if (code === 11) x2 = num(value);
        else if (code === 21) y2 = num(value);
      } else if (type === 'CIRCLE' || type === 'ARC') {
        if (code === 10) x1 = num(value);
        else if (code === 20) y1 = num(value);
        else if (code === 40) ent.radius = Math.abs(num(value));
        else if (code === 50) ent.startAngleDeg = num(value);
        else if (code === 51) ent.endAngleDeg = num(value);
      } else if (type === 'ELLIPSE') {
        if (code === 10) x1 = num(value);
        else if (code === 20) y1 = num(value);
        else if (code === 11) x2 = num(value);
        else if (code === 21) y2 = num(value);
        else if (code === 40) ent.ratio = num(value, 1);
        else if (code === 41) ent.startParam = num(value, 0);
        else if (code === 42) ent.endParam = num(value, Math.PI * 2);
      } else if (type === 'SOLID' || type === '3DFACE') {
        if (code === 10) x1 = num(value);
        else if (code === 20) y1 = num(value);
        else if (code === 11) x2 = num(value);
        else if (code === 21) y2 = num(value);
        else if (code === 12) x3 = num(value);
        else if (code === 22) y3 = num(value);
        else if (code === 13) { x4 = num(value); has4 = true; }
        else if (code === 23) { y4 = num(value); has4 = true; }
      } else if (type === 'TEXT' || type === 'MTEXT') {
        if (code === 10) x1 = num(value);
        else if (code === 20) y1 = num(value);
        else if (code === 40) ent.textHeight = num(value, 0.25);
        else if (code === 1) ent.text = (ent.text ?? '') + value;
        else if (code === 3) ent.text = (ent.text ?? '') + value;
      } else if (type === 'INSERT') {
        if (code === 2) ent.blockName = value;
        else if (code === 10) x1 = num(value);
        else if (code === 20) y1 = num(value);
        else if (code === 41) ent.scaleX = num(value, 1);
        else if (code === 42) ent.scaleY = num(value, 1);
        else if (code === 50) ent.rotationDeg = num(value, 0);
      }
    }

    if (type === 'LWPOLYLINE') {
      if (curPt) {
        lwPts.push(curPt);
        lwBulges.push(curBulge);
      }
      if (lwPts.length >= 2) {
        ent.points = lwPts;
        ent.bulges = lwBulges;
        out.push(ent);
      }
    } else if (type === 'LINE') {
      ent.points = [{ x: x1, y: y1 }, { x: x2, y: y2 }];
      out.push(ent);
    } else if (type === 'CIRCLE' || type === 'ARC') {
      if ((ent.radius ?? 0) > 0) {
        ent.center = { x: x1, y: y1 };
        out.push(ent);
      }
    } else if (type === 'ELLIPSE') {
      ent.center = { x: x1, y: y1 };
      ent.majorAxis = { x: x2, y: y2 };
      out.push(ent);
    } else if (type === 'SOLID' || type === '3DFACE') {
      const pts = has4
        ? [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x4, y: y4 }, { x: x3, y: y3 }]
        : [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x3, y: y3 }];
      ent.points = pts;
      ent.closed = true;
      out.push(ent);
    } else if ((type === 'TEXT' || type === 'MTEXT') && ent.text) {
      ent.center = { x: x1, y: y1 };
      out.push(ent);
    } else if (type === 'INSERT' && ent.blockName) {
      ent.insertPt = { x: x1, y: y1 };
      out.push(ent);
    }
  }
  return out;
}

interface Transform2D {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  cos: number;
  sin: number;
}

const IDENTITY_TX: Transform2D = { tx: 0, ty: 0, sx: 1, sy: 1, cos: 1, sin: 0 };

function applyTx(p: PlanPoint, t: Transform2D): PlanPoint {
  const lx = p.x * t.sx;
  const ly = p.y * t.sy;
  return {
    x: t.tx + lx * t.cos - ly * t.sin,
    y: t.ty + lx * t.sin + ly * t.cos
  };
}

function cleanMText(raw: string): string {
  return raw
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .trim();
}

/**
 * Parses an ASCII DXF file string into 2D measurable entities, layers, text labels and bounds.
 */
export function parseDxfPlan(text: string): ParsedDxfPlan {
  const pairs = readPairs(text);
  const warnings: string[] = [];
  let insUnits = 0;
  const layerColors = new Map<string, string>();
  const blocks = new Map<string, { base: PlanPoint; entities: RawEntity[] }>();
  let topEntities: RawEntity[] = [];

  // Scan sections
  let i = 0;
  while (i < pairs.length) {
    if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'SECTION' && i + 1 < pairs.length && pairs[i + 1].code === 2) {
      const sectionName = pairs[i + 1].value.toUpperCase();
      i += 2;
      const start = i;
      while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC')) i++;
      const end = i;
      if (i < pairs.length) i++; // skip ENDSEC

      if (sectionName === 'HEADER') {
        for (let j = start; j + 1 < end; j++) {
          if (pairs[j].code === 9 && pairs[j].value.toUpperCase() === '$INSUNITS') {
            insUnits = Math.trunc(num(pairs[j + 1].value, 0));
          }
        }
      } else if (sectionName === 'TABLES') {
        let j = start;
        while (j < end) {
          if (pairs[j].code === 0 && pairs[j].value.toUpperCase() === 'LAYER') {
            j++;
            let name = '';
            let aci = 7;
            while (j < end && pairs[j].code !== 0) {
              if (pairs[j].code === 2) name = pairs[j].value;
              else if (pairs[j].code === 62) aci = num(pairs[j].value, 7);
              j++;
            }
            if (name) layerColors.set(name, aciToColor(aci));
          } else {
            j++;
          }
        }
      } else if (sectionName === 'BLOCKS') {
        let j = start;
        while (j < end) {
          if (pairs[j].code === 0 && pairs[j].value.toUpperCase() === 'BLOCK') {
            j++;
            let name = '';
            let bx = 0;
            let by = 0;
            while (j < end && pairs[j].code !== 0) {
              if (pairs[j].code === 2) name = pairs[j].value;
              else if (pairs[j].code === 10) bx = num(pairs[j].value);
              else if (pairs[j].code === 20) by = num(pairs[j].value);
              j++;
            }
            const bStart = j;
            while (j < end && !(pairs[j].code === 0 && pairs[j].value.toUpperCase() === 'ENDBLK')) j++;
            if (name && !name.startsWith('*Paper_Space')) {
              blocks.set(name, { base: { x: bx, y: by }, entities: parseEntityGroups(pairs, bStart, j) });
            }
            if (j < end) j++;
          } else {
            j++;
          }
        }
      } else if (sectionName === 'ENTITIES') {
        topEntities = parseEntityGroups(pairs, start, end);
      }
    } else {
      i++;
    }
  }

  const entities: PlanVectorEntity[] = [];
  const texts: PlanTextLabel[] = [];
  const layerCounts = new Map<string, number>();
  let nextId = 1;

  const addLayerCount = (layer: string) => {
    layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1);
  };

  const emitRaw = (raw: RawEntity, tx: Transform2D, parentLayer: string | null, depth: number) => {
    const layer = raw.layer === '0' && parentLayer ? parentLayer : raw.layer;
    const color = raw.color ?? layerColors.get(layer);
    const uniformScale = Math.abs(Math.abs(tx.sx) - Math.abs(tx.sy)) < 1e-6 ? Math.abs(tx.sx) : null;

    if (raw.type === 'INSERT' && raw.blockName && depth < 6) {
      const blk = blocks.get(raw.blockName);
      if (!blk) return;
      const rad = ((raw.rotationDeg ?? 0) * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      const sx = raw.scaleX ?? 1;
      const sy = raw.scaleY ?? 1;
      const ins = raw.insertPt ?? { x: 0, y: 0 };
      const childTx: Transform2D = {
        tx: tx.tx + (ins.x - blk.base.x * sx) * tx.sx * tx.cos - (ins.y - blk.base.y * sy) * tx.sy * tx.sin,
        ty: tx.ty + (ins.x - blk.base.x * sx) * tx.sx * tx.sin + (ins.y - blk.base.y * sy) * tx.sy * tx.cos,
        sx: tx.sx * sx,
        sy: tx.sy * sy,
        cos: tx.cos * c - tx.sin * s,
        sin: tx.sin * c + tx.cos * s
      };
      for (const sub of blk.entities) emitRaw(sub, childTx, layer, depth + 1);
      return;
    }

    if ((raw.type === 'TEXT' || raw.type === 'MTEXT') && raw.text && raw.center) {
      const p = applyTx(raw.center, tx);
      texts.push({
        x: p.x,
        y: p.y,
        text: cleanMText(raw.text),
        height: Math.abs((raw.textHeight ?? 0.25) * tx.sy),
        layer
      });
      return;
    }

    if (raw.type === 'LINE' && raw.points && raw.points.length === 2) {
      const p1 = applyTx(raw.points[0], tx);
      const p2 = applyTx(raw.points[1], tx);
      const length = dist(p1, p2);
      if (length < 1e-12) return;
      addLayerCount(layer);
      entities.push({
        id: `dxf-${nextId++}`,
        kind: 'line',
        layer,
        color,
        points: [p1, p2],
        closed: false,
        length,
        area: 0
      });
      return;
    }

    if (raw.type === 'CIRCLE' && raw.center && raw.radius) {
      const steps = 48;
      const pts: PlanPoint[] = [];
      for (let k = 0; k < steps; k++) {
        const a = (k / steps) * Math.PI * 2;
        pts.push(applyTx({ x: raw.center.x + raw.radius * Math.cos(a), y: raw.center.y + raw.radius * Math.sin(a) }, tx));
      }
      const center = applyTx(raw.center, tx);
      const r = uniformScale !== null ? raw.radius * uniformScale : raw.radius * Math.sqrt(Math.abs(tx.sx * tx.sy));
      const length =
        uniformScale !== null
          ? 2 * Math.PI * r
          : pts.reduce((acc, p, idx) => acc + dist(p, pts[(idx + 1) % pts.length]), 0);
      const area = Math.PI * raw.radius * raw.radius * Math.abs(tx.sx * tx.sy);
      addLayerCount(layer);
      entities.push({
        id: `dxf-${nextId++}`,
        kind: 'circle',
        layer,
        color,
        points: pts,
        closed: true,
        length,
        area,
        center
      });
      return;
    }

    if (raw.type === 'ARC' && raw.center && raw.radius) {
      const startDeg = raw.startAngleDeg ?? 0;
      let endDeg = raw.endAngleDeg ?? 360;
      while (endDeg <= startDeg) endDeg += 360;
      const sweepRad = ((endDeg - startDeg) * Math.PI) / 180;
      const steps = Math.max(6, Math.min(48, Math.ceil(sweepRad / (Math.PI / 18))));
      const pts: PlanPoint[] = [];
      for (let k = 0; k <= steps; k++) {
        const a = (startDeg * Math.PI) / 180 + (sweepRad * k) / steps;
        pts.push(applyTx({ x: raw.center.x + raw.radius * Math.cos(a), y: raw.center.y + raw.radius * Math.sin(a) }, tx));
      }
      const center = applyTx(raw.center, tx);
      const length =
        uniformScale !== null
          ? raw.radius * uniformScale * sweepRad
          : pts.slice(1).reduce((acc, p, idx) => acc + dist(pts[idx], p), 0);
      addLayerCount(layer);
      entities.push({
        id: `dxf-${nextId++}`,
        kind: 'arc',
        layer,
        color,
        points: pts,
        closed: false,
        length,
        area: 0,
        center
      });
      return;
    }

    if (raw.type === 'ELLIPSE' && raw.center && raw.majorAxis) {
      const aLen = Math.hypot(raw.majorAxis.x, raw.majorAxis.y);
      if (aLen < 1e-12) return;
      const ratio = Math.abs(raw.ratio ?? 1);
      const ux = raw.majorAxis.x / aLen;
      const uy = raw.majorAxis.y / aLen;
      const bx = -uy * aLen * ratio;
      const by = ux * aLen * ratio;
      const t0 = raw.startParam ?? 0;
      const t1 = raw.endParam ?? Math.PI * 2;
      const full = Math.abs(t1 - t0) >= Math.PI * 2 - 1e-4;
      const steps = 40;
      const pts: PlanPoint[] = [];
      for (let k = 0; k <= (full ? steps - 1 : steps); k++) {
        const a = t0 + ((t1 - t0) * k) / steps;
        const p = {
          x: raw.center.x + raw.majorAxis.x * Math.cos(a) + bx * Math.sin(a),
          y: raw.center.y + raw.majorAxis.y * Math.cos(a) + by * Math.sin(a)
        };
        pts.push(applyTx(p, tx));
      }
      let length = 0;
      for (let k = 1; k < pts.length; k++) length += dist(pts[k - 1], pts[k]);
      if (full && pts.length > 2) length += dist(pts[pts.length - 1], pts[0]);
      const area = full ? Math.PI * aLen * (aLen * ratio) * Math.abs(tx.sx * tx.sy) : 0;
      addLayerCount(layer);
      entities.push({
        id: `dxf-${nextId++}`,
        kind: full ? 'polygon' : 'polyline',
        layer,
        color,
        points: pts,
        closed: full,
        length,
        area,
        center: applyTx(raw.center, tx)
      });
      return;
    }

    if ((raw.type === 'LWPOLYLINE' || raw.type === 'SOLID' || raw.type === '3DFACE') && raw.points && raw.points.length >= 2) {
      const closed =
        Boolean(raw.closed) ||
        (raw.points.length >= 3 && dist(raw.points[0], raw.points[raw.points.length - 1]) < 1e-6);
      const basePts =
        closed && raw.points.length >= 3 && dist(raw.points[0], raw.points[raw.points.length - 1]) < 1e-6
          ? raw.points.slice(0, -1)
          : raw.points;
      const bulges = raw.bulges ?? [];
      const sampled: PlanPoint[] = [];
      let totalLength = 0;
      let sectorArea = 0;
      const segCount = closed ? basePts.length : basePts.length - 1;

      for (let s = 0; s < segCount; s++) {
        const p1 = basePts[s];
        const p2 = basePts[(s + 1) % basePts.length];
        const b = bulges[s] ?? 0;
        sampled.push(applyTx(p1, tx));
        const expanded = expandBulgeSegment(p1, p2, b);
        for (const mp of expanded.midPoints) sampled.push(applyTx(mp, tx));
        if (uniformScale !== null) {
          totalLength += expanded.length * uniformScale;
        } else {
          const chain = [applyTx(p1, tx), ...expanded.midPoints.map((mp) => applyTx(mp, tx)), applyTx(p2, tx)];
          for (let k = 1; k < chain.length; k++) totalLength += dist(chain[k - 1], chain[k]);
        }
        sectorArea += expanded.signedSectorArea;
      }
      if (!closed) sampled.push(applyTx(basePts[basePts.length - 1], tx));

      const polyArea = closed
        ? Math.abs((shoelaceSigned(basePts) + sectorArea) * tx.sx * tx.sy)
        : 0;
      addLayerCount(layer);
      entities.push({
        id: `dxf-${nextId++}`,
        kind: closed ? 'polygon' : 'polyline',
        layer,
        color,
        points: sampled,
        closed,
        length: totalLength,
        area: polyArea
      });
    }
  };

  for (const raw of topEntities) emitRaw(raw, IDENTITY_TX, null, 0);

  if (entities.length === 0) {
    warnings.push('empty');
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of entities) {
    for (const p of e.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 10;
    maxY = 10;
  }

  const layers: PlanLayer[] = [...layerCounts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, entityCount]) => ({
      name,
      color: layerColors.get(name) ?? '#94a3b8',
      visible: true,
      entityCount
    }));

  const metersPerUnit = INSUNITS_TO_METERS[insUnits] ?? null;

  return {
    entities,
    texts,
    layers,
    bounds: { minX, minY, maxX, maxY },
    insUnits,
    metersPerUnit,
    warnings
  };
}
