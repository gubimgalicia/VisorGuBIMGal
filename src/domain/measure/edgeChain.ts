import type { ElementMesh } from '../kernel/KernelPort';
import { dot, length, sub, type Vec3 } from './geometry';

/** Corners of different elements closer than this are one point of a chain: 1 mm. */
export const WELD_TOLERANCE = 1e-3;

/** A chain goes on through a corner only if it turns less than this there. */
export const MAX_TURN_DEGREES = 30;

/** Most points one chain may gather, so a runaway walk always ends. */
export const MAX_CHAIN_POINTS = 100_000;

/**
 * The visible edges of one or more element meshes as one graph, their corners welded across
 * elements within `tolerance`, so an edge that runs through several elements (a girder cast in
 * segments) is one line. Grows as meshes are added.
 */
export class EdgeGraph {
  private readonly tolerance: number;
  private readonly points: Vec3[] = [];
  /** The element that brought each point, by its key. */
  private readonly owners: string[] = [];
  private readonly neighbours: Set<number>[] = [];
  private readonly cells = new Map<string, number[]>();
  /** Each added element's corners, as graph points, by its key. */
  private readonly vertexMaps = new Map<string, Int32Array>();

  constructor(tolerance = WELD_TOLERANCE) {
    this.tolerance = tolerance;
  }

  has(key: string): boolean {
    return this.vertexMaps.has(key);
  }

  get elementCount(): number {
    return this.vertexMaps.size;
  }

  point(id: number): Vec3 {
    return this.points[id];
  }

  owner(id: number): string {
    return this.owners[id];
  }

  neighboursOf(id: number): ReadonlySet<number> {
    return this.neighbours[id];
  }

  /** The graph point of corner `index` of the element added as `key`; -1 when none. */
  pointOf(key: string, index: number): number {
    return this.vertexMaps.get(key)?.[index] ?? -1;
  }

  /** Adds an element's visible edges. Adding the same key twice does nothing. */
  add(key: string, mesh: ElementMesh): void {
    if (this.vertexMaps.has(key)) return;
    const map = new Int32Array(mesh.positions.length / 3).fill(-1);
    this.vertexMaps.set(key, map);
    const { positions, edges } = mesh;
    const at = (index: number): number => {
      if (map[index] < 0) {
        map[index] = this.weld([positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]], key);
      }
      return map[index];
    };
    for (let e = 0; e + 1 < edges.length; e += 2) {
      const a = at(edges[e]);
      const b = at(edges[e + 1]);
      if (a === b) continue;
      this.neighbours[a].add(b);
      this.neighbours[b].add(a);
    }
  }

  private cellKey(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }

  /** The point within tolerance of `p`, or a new one. */
  private weld(p: Vec3, key: string): number {
    const size = this.tolerance;
    const cx = Math.floor(p[0] / size);
    const cy = Math.floor(p[1] / size);
    const cz = Math.floor(p[2] / size);
    // A point within tolerance lies in this cell or one next to it.
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const id of this.cells.get(this.cellKey(cx + dx, cy + dy, cz + dz)) ?? []) {
            if (length(sub(this.points[id], p)) <= size) return id;
          }
        }
      }
    }
    const id = this.points.length;
    this.points.push(p);
    this.owners.push(key);
    this.neighbours.push(new Set());
    const cell = this.cellKey(cx, cy, cz);
    const list = this.cells.get(cell);
    if (list) list.push(id);
    else this.cells.set(cell, [id]);
    return id;
  }
}

/**
 * Continuations this close to the straightest count as equally straight; the shortest of them is
 * taken. Where a mesh has a T-junction, one long edge lies over two short ones: taking the short
 * step keeps the vertex between them, whichever way the line is walked.
 */
export const STRAIGHT_TIE_DEGREES = 0.5;

/** Angle in radians between two non-zero vectors. */
function angle(a: Vec3, b: Vec3): number {
  const cos = dot(a, b) / (length(a) * length(b));
  return Math.acos(Math.max(-1, Math.min(1, cos)));
}

export interface EdgeChain {
  /** In order along the line, from one end to the other. */
  points: Vec3[];
  /** The key of the element each point came from. */
  owners: string[];
  /** The line came back to where it began. */
  closed: boolean;
  /** Sum of its segments, in metres. */
  length: number;
  /** The walk stopped at MAX_CHAIN_POINTS, not at an end. */
  truncated: boolean;
}

export interface TraceOptions {
  maxTurnDegrees?: number;
  maxPoints?: number;
  /**
   * Called at each point the walk reaches, before it picks the next segment: a chance to add the
   * meshes of other elements found there to the graph. Awaited.
   */
  expand?: (point: Vec3) => Promise<void> | void;
}

/**
 * The line of visible edges through the segment from graph point `a` to `b`: from that segment
 * it goes on both ways through each corner along the straightest next segment, while that turns
 * less than `maxTurnDegrees`, and stops where nothing goes on so straight. A click on the edge of
 * a girder gives the whole edge, from one end of the girder to the other.
 */
export async function traceEdgeChain(
  graph: EdgeGraph,
  a: number,
  b: number,
  options: TraceOptions = {}
): Promise<EdgeChain> {
  const maxTurn = ((options.maxTurnDegrees ?? MAX_TURN_DEGREES) * Math.PI) / 180;
  const maxPoints = options.maxPoints ?? MAX_CHAIN_POINTS;
  const tie = (STRAIGHT_TIE_DEGREES * Math.PI) / 180;
  const distance = (i: number, j: number) => length(sub(graph.point(j), graph.point(i)));

  /** Of `cur`'s neighbours but `prev`, the straightest on from `direction`, or -1 when none. */
  const straightest = (cur: number, prev: number, direction: Vec3): { next: number; turn: number } => {
    const turns: Array<[number, number]> = [];
    let least = Infinity;
    for (const next of graph.neighboursOf(cur)) {
      if (next === prev) continue;
      const turn = angle(direction, sub(graph.point(next), graph.point(cur)));
      turns.push([next, turn]);
      if (turn < least) least = turn;
    }
    let next = -1;
    for (const [candidate, turn] of turns) {
      if (turn <= least + tie && (next < 0 || distance(cur, candidate) < distance(cur, next))) next = candidate;
    }
    return { next, turn: least };
  };

  // A click on a long edge that lies over shorter ones: start from the shortest piece of it, so
  // the vertices along the clicked edge are on the line too.
  for (;;) {
    const along = sub(graph.point(b), graph.point(a));
    let shorter = -1;
    for (const next of graph.neighboursOf(a)) {
      if (next === b || distance(a, next) >= distance(a, b)) continue;
      if (angle(along, sub(graph.point(next), graph.point(a))) > tie) continue;
      if (shorter < 0 || distance(a, next) < distance(a, shorter)) shorter = next;
    }
    if (shorter < 0) break;
    b = shorter;
  }
  const seen = new Set<number>([a, b]);
  let closed = false;
  let truncated = false;

  const walk = async (from: number, to: number, start: number): Promise<number[]> => {
    const out: number[] = [];
    let prev = from;
    let cur = to;
    for (;;) {
      await options.expand?.(graph.point(cur));
      const { next: best, turn: bestTurn } = straightest(cur, prev, sub(graph.point(cur), graph.point(prev)));
      if (best < 0 || bestTurn > maxTurn) return out;
      if (best === start) {
        closed = true;
        return out;
      }
      if (seen.has(best)) return out;
      if (seen.size >= maxPoints) {
        truncated = true;
        return out;
      }
      seen.add(best);
      out.push(best);
      prev = cur;
      cur = best;
    }
  };

  await options.expand?.(graph.point(a));
  const forward = await walk(a, b, a);
  const backward = closed ? [] : await walk(b, a, b);
  const ids = [...backward.reverse(), a, b, ...forward];
  const points = ids.map((id) => graph.point(id));
  let total = 0;
  for (let i = 1; i < points.length; i++) total += length(sub(points[i], points[i - 1]));
  if (closed) total += length(sub(points[0], points[points.length - 1]));
  return { points, owners: ids.map((id) => graph.owner(id)), closed, length: total, truncated };
}
