import type { KernelPort } from '../../domain/kernel/KernelPort';
import type { RendererPort, SectionPlane } from '../../domain/kernel/RendererPort';
import type { ElementRef, ModelId } from '../../domain/models/ModelRecord';
import { EdgeGraph, traceEdgeChain } from '../../domain/measure/edgeChain';
import type { Vec3 } from '../../domain/measure/geometry';
import { snap, snapEdge, snapMesh, VERTEX_RADIUS, type Snap, type SnapMesh } from '../../domain/measure/snap';
import {
  addPoint,
  addSourcedPoint,
  canClose,
  closeArea,
  startMeasurement,
  type MeasureKind,
  type Measurement,
  type PointSource
} from './measure';

export interface MeasureState {
  /** The tool in use; null while clicks select. */
  kind: MeasureKind | null;
  /** The measurement being marked, with the points so far. */
  draft: Measurement | null;
  measurements: readonly Measurement[];
  /** Where a click would put the next point. */
  hover: Snap | null;
  /** The edge a click would follow, in the chain tool. */
  hoverEdge: [Vec3, Vec3] | null;
  /** A chain is being followed: neighbouring elements may still be loading. */
  tracing: boolean;
}

/**
 * Elements of the same model that may carry on an edge at `point`: what the chain tool loads
 * when a line reaches the end of the elements it has. The app answers from the boxes it gathered
 * while the model streamed in.
 */
export type NeighbourLookup = (ref: ElementRef, point: Vec3) => ElementRef[];

/** Most elements one chain may load, so a click never loads a whole model. */
export const MAX_CHAIN_ELEMENTS = 200;

const keyOf = ({ modelId, expressId }: ElementRef): string => `${modelId}#${expressId}`;

function refOfKey(key: string): ElementRef {
  const at = key.lastIndexOf('#');
  return { modelId: key.slice(0, at), expressId: Number(key.slice(at + 1)) };
}

/** Element meshes kept for snapping, most recent last. */
const CACHED_MESHES = 8;

/** Offsets in CSS pixels tried in turn when nothing is drawn right under the pointer. */
const PROBES: readonly (readonly [number, number])[] = [
  [0, 0],
  [VERTEX_RADIUS / 2, 0],
  [-VERTEX_RADIUS / 2, 0],
  [0, VERTEX_RADIUS / 2],
  [0, -VERTEX_RADIUS / 2]
];

type Position = { x: number; y: number };

/**
 * The measuring tool, outside React so the overlay can redraw every frame on its own. Points
 * snap to what the renderer draws under the pointer, through the kernel's mesh of that element.
 */
export class MeasureController {
  private readonly renderer: RendererPort;
  private readonly kernel: KernelPort;
  private readonly neighbours?: NeighbourLookup;
  private state: MeasureState = {
    kind: null,
    draft: null,
    measurements: [],
    hover: null,
    hoverEdge: null,
    tracing: false
  };
  private readonly listeners = new Set<() => void>();
  private readonly frameListeners = new Set<() => void>();
  private readonly meshes = new Map<string, Promise<SnapMesh | null>>();
  private planes: readonly SectionPlane[] = [];
  private nextId = 1;
  /** Bumped whenever the tool changes, so answers that arrive late are dropped. */
  private generation = 0;
  private hovering = false;
  /** The latest position asked for while a hover ran; undefined when none. */
  private pendingHover: Position | null | undefined = undefined;
  /** Clicks in order: a second must not land before the first. */
  private clicks: Promise<void> = Promise.resolve();

  constructor(renderer: RendererPort, kernel: KernelPort, neighbours?: NeighbourLookup) {
    this.renderer = renderer;
    this.kernel = kernel;
    this.neighbours = neighbours;
  }

  getState = (): MeasureState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called after every drawn frame. */
  subscribeFrame = (listener: () => void): (() => void) => {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  };

  frame = (): void => {
    for (const listener of this.frameListeners) listener();
  };

  private set(patch: Partial<MeasureState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  setKind(kind: MeasureKind | null): void {
    this.generation += 1;
    this.renderer.setPointerMode(kind ? 'measure' : 'select');
    this.set({
      kind,
      draft: kind ? startMeasurement(kind, this.nextId++) : null,
      hover: null,
      hoverEdge: null,
      tracing: false
    });
  }

  setPlanes(planes: readonly SectionPlane[]): void {
    this.planes = planes;
  }

  /** Drops the meshes of a closed model. Measurements stay: they are only points. */
  forgetModel(modelId: ModelId): void {
    for (const key of [...this.meshes.keys()]) {
      if (key.startsWith(`${modelId}#`)) this.meshes.delete(key);
    }
  }

  remove(id: number): void {
    this.set({ measurements: this.state.measurements.filter((m) => m.id !== id) });
  }

  clear(): void {
    this.generation += 1;
    const { kind } = this.state;
    this.set({
      measurements: [],
      draft: kind ? startMeasurement(kind, this.nextId++) : null,
      hover: null,
      hoverEdge: null,
      tracing: false
    });
  }

  /** Puts back the finished measurements of a saved session. */
  restore(measurements: readonly Measurement[]): void {
    this.nextId = Math.max(this.nextId, ...measurements.map((m) => m.id + 1));
    this.set({ measurements });
  }

  /** Starts the measurement in hand again, keeping the tool. */
  cancelDraft(): void {
    const { kind } = this.state;
    if (kind) this.set({ draft: startMeasurement(kind, this.nextId++) });
  }

  /** Finishes an area from the points marked so far, if there are enough. */
  closeDraft(): void {
    const { draft, kind } = this.state;
    const closed = draft && closeArea(draft);
    if (!closed || !kind) return;
    this.set({
      measurements: [...this.state.measurements, closed],
      draft: startMeasurement(kind, this.nextId++)
    });
  }

  /** A click in measure mode. */
  point = (x: number, y: number): Promise<void> => {
    this.clicks = this.clicks.then(() => this.addAt(x, y)).catch((error) => {
      console.error('Error al medir:', error);
    });
    return this.clicks;
  };

  private async addAt(x: number, y: number): Promise<void> {
    const { draft } = this.state;
    if (!draft) return;
    // Clicking the first corner again closes an area.
    if (canClose(draft)) {
      const first = this.renderer.project(draft.points[0]);
      if (first && Math.hypot(first.x - x, first.y - y) <= VERTEX_RADIUS) {
        this.closeDraft();
        return;
      }
    }
    if (draft.kind === 'chain') {
      await this.addChain(x, y, draft);
      return;
    }
    const generation = this.generation;
    const found = await this.resolve(x, y);
    const current = this.state.draft;
    if (!found || generation !== this.generation || !current || current.id !== draft.id) return;
    const step =
      current.kind === 'coordinate'
        ? addSourcedPoint(current, found.snap.point, { snap: found.snap.kind, ref: found.ref })
        : addPoint(current, found.snap.point);
    if (step.done) {
      this.set({
        measurements: [...this.state.measurements, step.done],
        draft: startMeasurement(step.done.kind, this.nextId++)
      });
    } else {
      this.set({ draft: step.draft });
    }
  }

  /** The mouse in measure mode; positions that arrive while one is worked out wait their turn. */
  hover = (at: Position | null): void => {
    if (this.hovering) {
      this.pendingHover = at;
      return;
    }
    void this.runHover(at);
  };

  private async runHover(at: Position | null): Promise<void> {
    this.hovering = true;
    try {
      let next: Position | null | undefined = at;
      while (next !== undefined) {
        this.pendingHover = undefined;
        const generation = this.generation;
        if (this.state.kind === 'chain') {
          const edge = next ? await this.resolveEdge(next.x, next.y) : null;
          if (generation === this.generation && this.state.kind) {
            this.set({
              hover: edge ? { kind: 'edge', point: edge.point } : null,
              hoverEdge: edge ? [edge.pa, edge.pb] : null
            });
          }
        } else {
          const found = next ? await this.resolve(next.x, next.y) : null;
          if (generation === this.generation && this.state.kind) {
            this.set({ hover: found?.snap ?? null, hoverEdge: null });
          }
        }
        next = this.pendingHover;
      }
    } catch (error) {
      console.error('Error al medir:', error);
    } finally {
      this.hovering = false;
    }
  }

  /** The element drawn under the pointer, or near it. */
  private async pickRef(x: number, y: number): Promise<ElementRef | null> {
    let ref: ElementRef | null = null;
    if (this.renderer.pickFirst) {
      // One pick pass for every probe (A15).
      ref = (await this.renderer.pickFirst(x, y, PROBES))?.ref ?? null;
    } else {
      for (const [dx, dy] of PROBES) {
        ref = await this.renderer.pick(x + dx, y + dy);
        if (ref) break;
      }
    }
    return ref;
  }

  private viewport() {
    return {
      project: (point: Snap['point']) => this.renderer.project(point),
      rayAt: (px: number, py: number) => this.renderer.rayAt(px, py)
    };
  }

  private async resolve(x: number, y: number): Promise<{ snap: Snap; ref: ElementRef } | null> {
    const ref = await this.pickRef(x, y);
    if (!ref) return null;
    const mesh = await this.mesh(ref);
    if (!mesh) return null;
    const found = snap(mesh, this.viewport(), { x, y }, this.planes);
    return found && { snap: found, ref };
  }

  /** The visible edge under the pointer, with the mesh it belongs to. */
  private async resolveEdge(
    x: number,
    y: number
  ): Promise<{ ref: ElementRef; mesh: SnapMesh; a: number; b: number; point: Vec3; pa: Vec3; pb: Vec3 } | null> {
    const ref = await this.pickRef(x, y);
    if (!ref) return null;
    const mesh = await this.mesh(ref);
    if (!mesh) return null;
    const edge = snapEdge(mesh, this.viewport(), { x, y }, this.planes);
    if (!edge) return null;
    const corner = (i: number): Vec3 => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
    return { ref, mesh, ...edge, pa: corner(edge.a), pb: corner(edge.b) };
  }

  /**
   * Follows the edge under the pointer through its element, and through neighbouring elements of
   * the same model that carry it on, and keeps the whole line as one measurement.
   */
  private async addChain(x: number, y: number, draft: Measurement): Promise<void> {
    const generation = this.generation;
    const edge = await this.resolveEdge(x, y);
    if (!edge || generation !== this.generation) return;
    this.set({ tracing: true });
    try {
      const graph = new EdgeGraph();
      graph.add(keyOf(edge.ref), edge.mesh);
      const expand = async (point: Vec3): Promise<void> => {
        if (!this.neighbours || graph.elementCount >= MAX_CHAIN_ELEMENTS) return;
        for (const ref of this.neighbours(edge.ref, point)) {
          const key = keyOf(ref);
          if (graph.has(key) || graph.elementCount >= MAX_CHAIN_ELEMENTS) continue;
          const mesh = await this.mesh(ref);
          if (mesh) graph.add(key, mesh);
        }
      };
      const key = keyOf(edge.ref);
      const chain = await traceEdgeChain(graph, graph.pointOf(key, edge.a), graph.pointOf(key, edge.b), { expand });
      const current = this.state.draft;
      if (generation !== this.generation || !current || current.id !== draft.id) return;
      const sources: PointSource[] = chain.owners.map((owner) => ({ snap: 'chain', ref: refOfKey(owner) }));
      const done: Measurement = {
        id: current.id,
        kind: 'chain',
        points: chain.points.map((p) => [p[0], p[1], p[2]]),
        sources,
        closed: chain.closed,
        truncated: chain.truncated
      };
      this.set({
        measurements: [...this.state.measurements, done],
        draft: startMeasurement('chain', this.nextId++)
      });
    } finally {
      if (generation === this.generation) this.set({ tracing: false });
    }
  }

  private mesh({ modelId, expressId }: ElementRef): Promise<SnapMesh | null> {
    const key = `${modelId}#${expressId}`;
    let entry = this.meshes.get(key);
    if (entry) {
      this.meshes.delete(key);
    } else {
      entry = this.kernel.elementMesh(modelId, expressId).then(
        (mesh) => mesh && snapMesh(mesh),
        () => {
          this.meshes.delete(key);
          return null;
        }
      );
    }
    this.meshes.set(key, entry);
    while (this.meshes.size > CACHED_MESHES) {
      this.meshes.delete(this.meshes.keys().next().value as string);
    }
    return entry;
  }
}
