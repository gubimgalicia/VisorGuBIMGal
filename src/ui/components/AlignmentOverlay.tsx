import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import type { RendererPort } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import {
  bindAlignmentToModel,
  evaluateVerticalProfile,
  formatStationPk,
  sampleAlignmentPolyline,
  sampleAlignmentStations
} from '../../domain/alignment/landXml';
import type { LoadedAlignmentEntry } from '../stores/alignmentStore';

export interface AlignmentOverlayProps {
  entries: LoadedAlignmentEntry[];
  activeId: string | null;
  models: ModelRecord[];
  renderer: RendererPort;
  subscribeFrame: (cb: () => void) => () => void;
}

interface ProjectedSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  active: boolean;
}

interface ProjectedPkLabel {
  key: string;
  x: number;
  y: number;
  text: string;
  active: boolean;
}

/**
 * Projects visible LandXML alignments onto the 3D viewport via `renderer.project()` (L1).
 * Works identically across WebGPU, WebGL2, and software backends without shader changes.
 */
export const AlignmentOverlay: Component<AlignmentOverlayProps> = (props) => {
  const [frameTick, setFrameTick] = createSignal(0);

  createEffect(() => {
    const stop = props.subscribeFrame(() => setFrameTick((c) => c + 1));
    onCleanup(stop);
  });

  const visibleEntries = createMemo(() => props.entries.filter((e) => e.visible));

  const primaryModel = createMemo(
    () => props.models.find((m) => m.status === 'ready') ?? props.models[0] ?? null
  );

  const projected = createMemo(() => {
    frameTick(); // recompute on every camera move
    const list = visibleEntries();
    if (list.length === 0) return { segments: [] as ProjectedSegment[], labels: [] as ProjectedPkLabel[] };

    const pm = primaryModel();
    const fallbackZ = pm?.bounds ? pm.bounds.min.z : 0;
    const segments: ProjectedSegment[] = [];
    const labels: ProjectedPkLabel[] = [];

    for (const entry of list) {
      const active = entry.id === props.activeId;
      const entryModel = entry.modelId ? props.models.find((m) => m.id === entry.modelId) ?? pm : pm;
      const entryFallbackZ = entryModel?.bounds ? entryModel.bounds.min.z : fallbackZ;
      const rawMat = entryModel?.coordinateReference?.localToMap;
      const shiftZ = rawMat && rawMat.length === 16 && Number.isFinite(rawMat[14]) ? rawMat[14] : 0;
      const scaleZ =
        rawMat && rawMat.length === 16 && Number.isFinite(rawMat[10]) && rawMat[10] !== 0
          ? rawMat[10]
          : 1;
      const toLocalZ = (mapZ: number) => (mapZ - shiftZ) / scaleZ;
      const bound = bindAlignmentToModel(
        entry.alignment,
        entryModel?.coordinateReference,
        entryModel?.bounds
      );
      const step = Math.max(1, Math.min(10, entry.alignment.length / 40));
      const samples = sampleAlignmentPolyline(entry.alignment, step).map((s) =>
        bound.evaluateLocal(s.station)
      );

      let prevPt: { x: number; y: number } | null = null;
      for (const sample of samples) {
        const z = entry.alignment.profile
          ? toLocalZ(evaluateVerticalProfile(entry.alignment.profile, sample.station).elevation)
          : entryFallbackZ;
        const proj = props.renderer.project([sample.point[0], sample.point[1], z]);
        if (proj && prevPt) {
          segments.push({ x1: prevPt.x, y1: prevPt.y, x2: proj.x, y2: proj.y, active });
        }
        prevPt = proj;
      }

      const pkStep = Math.max(5, Math.round(entry.alignment.length / 6));
      const pkStations = sampleAlignmentStations(entry.alignment, pkStep, undefined, undefined, 16);
      for (const sta of pkStations) {
        const sample = bound.evaluateLocal(sta);
        const z = entry.alignment.profile
          ? toLocalZ(evaluateVerticalProfile(entry.alignment.profile, sta).elevation)
          : entryFallbackZ;
        const proj = props.renderer.project([sample.point[0], sample.point[1], z]);
        if (proj) {
          labels.push({
            key: `${entry.id}-${sta}`,
            x: proj.x,
            y: proj.y,
            text: formatStationPk(sta, 0),
            active
          });
        }
      }
    }

    return { segments, labels };
  });

  return (
    <Show when={visibleEntries().length > 0}>
      <div class="alignment-overlay" data-testid="alignment-3d-overlay">
        <svg class="alignment-overlay-svg">
          <For each={projected().segments}>
            {(seg) => (
              <line
                class={seg.active ? 'alignment-line-active' : 'alignment-line'}
                x1={seg.x1}
                y1={seg.y1}
                x2={seg.x2}
                y2={seg.y2}
              />
            )}
          </For>
        </svg>
        <For each={projected().labels}>
          {(lbl) => (
            <div
              class={`alignment-pk-pill tabular-nums ${lbl.active ? 'active' : ''}`}
              style={{ left: `${lbl.x}px`, top: `${lbl.y}px` }}
            >
              {lbl.text}
            </div>
          )}
        </For>
      </div>
    </Show>
  );
};
