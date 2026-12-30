import type { Vec3 } from '../measure/geometry';
import type { TerrainTileId } from './terrain';

/** What the camera sees, in absolute model coordinates. */
export interface TerrainView {
  eye: Vec3;
  /** Pixels per metre: at one metre's distance in perspective, everywhere otherwise. */
  pixelScale: number;
  perspective: boolean;
  mayShow(min: Vec3, max: Vec3): boolean;
}

export interface TerrainStatus {
  loading: boolean;
  /** Tiles that could not be loaded and are waiting to be asked for again. */
  failed: number;
}

/** Where the tiles come from. */
export interface TerrainFeed<T> {
  maxZoom: number;
  load(id: TerrainTileId, signal: AbortSignal): Promise<T>;
}

export interface TerrainStreamerOptions<T> extends TerrainFeed<T> {
  roots: readonly TerrainTileId[];
  /**
   * Takes the place of the tile with that key, if any. Must lead to another `update`: the new tile
   * may be what the view was waiting for.
   */
  add(key: string, tile: T): void;
  remove(key: string): void;
  /** The tiles to draw, given only when they change. Together they cover the roots once. */
  draw(keys: readonly string[]): void;
  onStatus(status: TerrainStatus): void;
  now?(): number;
}

/** Metres per degree of latitude over the pixels of an image tile. */
const TEXEL_M_PER_DEGREE = 111320 / 256;
/** A tile is split once a pixel of its image covers more than this on screen. */
const MAX_TEXEL_PX = 1.5;
const PARALLEL_LOADS = 8;
/** Some 350 kB of texture each. Tiles the view needs are kept even above this. */
const MAX_TILES = 300;
const RETRY_MS = 30_000;

interface LoadedTile {
  min: Vec3;
  max: Vec3;
  lastUsed: number;
  /** Which feed it came from: see `refresh`. */
  feed: TerrainFeed<unknown>;
}

export function terrainTileKey({ z, x, y }: TerrainTileId): string {
  return `${z}/${x}/${y}`;
}

function childrenOf({ z, x, y }: TerrainTileId): TerrainTileId[] {
  return [0, 1, 2, 3].map((i) => ({ z: z + 1, x: x * 2 + (i & 1), y: y * 2 + (i >> 1) }));
}

/** Screen pixels covered by one image pixel at the tile's nearest point. */
function texelPixels(z: number, tile: LoadedTile, view: TerrainView): number {
  const perMetre = (180 / 2 ** z) * TEXEL_M_PER_DEGREE * view.pixelScale;
  if (!view.perspective) return perMetre;
  const away = view.eye.map((e, k) => Math.max(tile.min[k] - e, 0, e - tile.max[k]));
  return perMetre / Math.max(1, Math.hypot(...away));
}

/**
 * Keeps the ground as detailed as the view needs: small tiles near the camera, large ones far off.
 * A tile gives way to its four children only once all four are here, so there are never holes.
 */
export class TerrainStreamer<T extends { min: Vec3; max: Vec3 }> {
  private readonly options: TerrainStreamerOptions<T>;
  private readonly tiles = new Map<string, LoadedTile>();
  private readonly loading = new Set<string>();
  private readonly retryAt = new Map<string, number>();
  private readonly abort = new AbortController();
  private queue: { id: TerrainTileId; priority: number }[] = [];
  private drawn: readonly string[] = [];
  private feed: TerrainFeed<T>;
  private updates = 0;

  constructor(options: TerrainStreamerOptions<T>) {
    this.options = options;
    this.feed = options;
  }

  /** Call after every frame: it only acts on what changed. */
  update(view: TerrainView): void {
    if (this.abort.signal.aborted) return;
    this.updates++;
    this.queue = [];
    const draw: string[] = [];
    for (const root of this.options.roots) this.visit(root, view, draw);
    this.queue.sort((a, b) => b.priority - a.priority);
    this.pump();

    if (draw.join() !== this.drawn.join()) {
      this.drawn = draw;
      this.options.draw(draw);
    }
    this.evict();
  }

  /** Loads everything again from another feed. What is on screen stays until its new tile is here. */
  refresh(feed: TerrainFeed<T>): void {
    this.feed = feed;
    this.retryAt.clear();
  }

  /** Stops loading. The caller frees what it was given. */
  dispose(): void {
    this.abort.abort();
    this.queue = [];
  }

  private visit(id: TerrainTileId, view: TerrainView, draw: string[]): void {
    const key = terrainTileKey(id);
    const tile = this.tiles.get(key);
    if (!tile) {
      this.want(id, Infinity);
      return;
    }
    tile.lastUsed = this.updates;
    const pixels = texelPixels(id.z, tile, view);
    if (id.z < this.feed.maxZoom && pixels > MAX_TEXEL_PX && view.mayShow(tile.min, tile.max)) {
      const children = childrenOf(id);
      const missing = children.filter((child) => !this.tiles.has(terrainTileKey(child)));
      if (missing.length === 0) {
        for (const child of children) this.visit(child, view, draw);
        return;
      }
      for (const child of missing) this.want(child, pixels);
      // The ones already here must outlive the wait for the rest.
      for (const child of children) {
        const loaded = this.tiles.get(terrainTileKey(child));
        if (loaded) loaded.lastUsed = this.updates;
      }
    }
    if (tile.feed !== this.feed) this.want(id, pixels);
    draw.push(key);
  }

  private want(id: TerrainTileId, priority: number): void {
    const key = terrainTileKey(id);
    if (this.loading.has(key) || (this.retryAt.get(key) ?? 0) > this.now()) return;
    this.queue.push({ id, priority });
  }

  private pump(): void {
    while (this.loading.size < PARALLEL_LOADS) {
      const next = this.queue.shift();
      if (!next) break;
      void this.loadOne(next.id);
    }
    this.options.onStatus({ loading: this.loading.size > 0, failed: this.retryAt.size });
  }

  private async loadOne(id: TerrainTileId): Promise<void> {
    const key = terrainTileKey(id);
    const { signal } = this.abort;
    const { feed } = this;
    this.loading.add(key);
    try {
      const tile = await feed.load(id, signal);
      if (signal.aborted) return;
      this.retryAt.delete(key);
      const replaced = this.tiles.has(key);
      this.tiles.set(key, { min: tile.min, max: tile.max, lastUsed: this.updates, feed });
      this.options.add(key, tile);
      if (replaced && this.drawn.includes(key)) this.options.draw(this.drawn);
    } catch (err) {
      if (signal.aborted) return;
      if (feed === this.feed) this.retryAt.set(key, this.now() + RETRY_MS);
      console.warn(`Terrain tile ${key} failed:`, err);
    } finally {
      this.loading.delete(key);
    }
    this.pump();
  }

  private evict(): void {
    const excess = this.tiles.size - MAX_TILES;
    if (excess <= 0) return;
    const unused = [...this.tiles]
      .filter(([, tile]) => tile.lastUsed < this.updates)
      .sort(([, a], [, b]) => a.lastUsed - b.lastUsed)
      .slice(0, excess);
    for (const [key] of unused) {
      this.tiles.delete(key);
      this.options.remove(key);
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}
