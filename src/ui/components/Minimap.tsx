import { createEffect, createMemo, createSignal, onCleanup, Show, type Component } from 'solid-js';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { CameraPose, RendererPort } from '../../domain/kernel/RendererPort';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  dxfExtents,
  eyeOf,
  sheetFrame,
  storeyAt,
  svgPlanSheet,
  pinCone,
  viewCone,
  type MinimapFrame
} from '../viewer/minimap';
import { storeyLevels } from '../viewer/planDepth';
import { t } from '../i18n';
import { widenForPreview } from './drawingPreview';

const SIZE = 200;
const CUT_ABOVE_FLOOR = 1.2;
const CUT_DEPTH = 1.25;
const FRAME_INTERVAL_MS = 100;
const HORIZONTAL_FOV = 2 * Math.atan(Math.tan(Math.PI / 8) * (16 / 9));
const CONE_FRACTION = 0.18;

export interface FrameSignal {
  subscribe(listener: () => void): () => void;
}

interface Plan {
  svg: string;
  frame: MinimapFrame;
  width: number;
  height: number;
  storeyName: string;
}

interface MinimapProps {
  kernel: KernelPort;
  renderer: RendererPort;
  models: readonly ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree | null | undefined>;
  frames: FrameSignal;
  storey?: { name: string; level: number } | null;
}

export const Minimap: Component<MinimapProps> = (props) => {
  const [pose, setPose] = createSignal<CameraPose | null>(props.renderer.getCameraPose());
  const [plan, setPlan] = createSignal<Plan | null>(null);
  const [planError, setPlanError] = createSignal<string | null>(null);
  const [isGenerating, setIsGenerating] = createSignal<boolean>(false);
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  createEffect(() => {
    const frames = props.frames;
    const renderer = props.renderer;
    let last = 0;
    let timer: number | null = null;
    const update = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      last = performance.now();
      setPose(renderer.getCameraPose());
    };
    const unsubscribe = frames.subscribe(() => {
      const now = performance.now();
      const wait = FRAME_INTERVAL_MS - (now - last);
      if (wait <= 0) {
        update();
      } else if (timer === null) {
        timer = window.setTimeout(update, wait);
      }
    });
    update();
    onCleanup(() => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    });
  });

  const storeys = createMemo(() =>
    storeyLevels(props.models.map((model) => props.spatialTrees[model.id]))
  );
  const eye = createMemo(() => {
    const p = pose();
    return p ? eyeOf(p) : null;
  });
  const storey = createMemo(() => {
    if (props.storey) return props.storey;
    const e = eye();
    return e ? storeyAt(e[2], storeys()) : null;
  });
  const storeyLevel = createMemo(() => storey()?.level ?? null);
  const storeyName = createMemo(() => storey()?.name ?? null);

  const modelIds = createMemo(() => props.models.map((model) => model.id));
  const modelKey = createMemo(() => [...modelIds()].sort().join('\u0000'));
  // A model has bounds once its geometry has streamed: cut it before that and the plan misses it.
  const hasBounds = createMemo(() => props.models.some((model) => model.bounds));

  createEffect(() => {
    const level = storeyLevel();
    const name = storeyName();
    modelKey(); // track model set changes
    const ready = hasBounds();
    const ids = modelIds();
    const kernel = props.kernel;

    if (level === null || name === null || ids.length === 0 || !ready) {
      setPlan(null);
      setPlanError(null);
      setIsGenerating(false);
      return;
    }

    let cancelled = false;
    let drawingId: string | null = null;
    setIsGenerating(true);
    setPlanError(null);

    const generate = async () => {
      try {
        const generated = await kernel.generateDrawing(ids, {
          cut: { kind: 'plan', elevation: level + CUT_ABOVE_FLOOR, depth: CUT_DEPTH },
          frame: { kind: 'project' },
          includeProjection: false,
          includeHiddenLines: false,
          includeHatching: false
        });
        const generatedId = generated.drawingId;
        drawingId = generatedId;
        if (cancelled) return;

        const exportAs = (format: 'svg' | 'dxf') =>
          kernel.exportDrawing(generatedId, {
            format,
            fileName: 'minimap',
            units: 'm',
            showHiddenLines: false,
            showHatching: false
          });
        // The SVG is what the map shows; the DXF header says where that sheet lies in the model.
        const [exported, located] = await Promise.all([exportAs('svg'), exportAs('dxf')]);
        if (cancelled) return;

        const svg =
          typeof exported.content === 'string'
            ? exported.content
            : new TextDecoder().decode(exported.content);
        const sheet = svgPlanSheet(svg);
        if (!sheet) throw new Error(t('minimap.badViewBox'));

        const extents = dxfExtents(located.content);
        if (!extents) throw new Error(t('minimap.badExtents'));
        const frame = sheetFrame(sheet, extents);

        if (cancelled || !mounted) return;
        setPlan({
          svg: widenForPreview(svg, { width: SIZE, height: SIZE }),
          frame,
          width: sheet.width,
          height: sheet.height,
          storeyName: name
        });
      } catch (err) {
        if (!cancelled && mounted) {
          setPlan(null);
          setPlanError(err instanceof Error ? err.message : t('minimap.failed'));
        }
      } finally {
        if (drawingId) {
          const id = drawingId;
          drawingId = null;
          void kernel.discardDrawing(id);
        }
        if (!cancelled && mounted) setIsGenerating(false);
      }
    };

    void generate();
    onCleanup(() => {
      cancelled = true;
      if (drawingId) {
        const id = drawingId;
        drawingId = null;
        void kernel.discardDrawing(id);
      }
    });
  });

  const eyeRadius = createMemo(() => {
    const p = plan();
    return p ? (3 * Math.max(p.width, p.height)) / SIZE : 0;
  });

  const pinned = createMemo(() => {
    const curPose = pose();
    const curEye = eye();
    const curPlan = plan();
    if (!curPose || !curEye || !curPlan) return null;
    const raw = viewCone(
      curPlan.frame,
      curEye,
      curPose.target,
      HORIZONTAL_FOV,
      Math.max(curPlan.width, curPlan.height) * CONE_FRACTION
    );
    return raw ? pinCone(raw, curPlan.width, curPlan.height, 2 * eyeRadius()) : null;
  });

  return (
    <div class="minimap-widget" aria-label={t('minimap.ariaLabel')}>
      <div class="minimap-map">
        <Show
          when={plan()}
          fallback={
            <div class="minimap-empty">{isGenerating() ? t('minimap.computing') : t('minimap.noPlan')}</div>
          }
        >
          {(curPlan) => <div class="minimap-plan" innerHTML={curPlan().svg} />}
        </Show>
        <Show when={plan() && pinned()?.cone}>
          <svg
            class="minimap-overlay"
            viewBox={`0 0 ${plan()!.width} ${plan()!.height}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
          >
            <polygon
              class="minimap-cone"
              points={`${pinned()!.cone.apex.x},${pinned()!.cone.apex.y} ${pinned()!.cone.left.x},${pinned()!.cone.left.y} ${pinned()!.cone.right.x},${pinned()!.cone.right.y}`}
              vector-effect="non-scaling-stroke"
            />
            <circle
              class={pinned()!.outside ? 'minimap-eye minimap-eye-outside' : 'minimap-eye'}
              cx={pinned()!.cone.apex.x}
              cy={pinned()!.cone.apex.y}
              r={eyeRadius()}
              vector-effect="non-scaling-stroke"
            />
          </svg>
        </Show>
      </div>
      <div class="minimap-storey" title={planError() ?? undefined}>
        <Show
          when={planError()}
          fallback={
            plan()
              ? plan()!.storeyName
              : isGenerating()
                ? t('minimap.computingPlan')
                : storeyName()
                  ? storeyName()
                  : t('minimap.noStoreys')
          }
        >
          <span class="minimap-error">{planError()}</span>
        </Show>
      </div>
    </div>
  );
};
