import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import type { RendererPort } from '../../domain/kernel/RendererPort';
import type { Vec3 } from '../../domain/measure/geometry';
import { coordinateText, measurementText, type Measurement } from '../viewer/measure';
import { t } from '../i18n';
import type { MeasureController, MeasureState } from '../viewer/MeasureController';

interface MeasureOverlayProps {
  controller: MeasureController;
  renderer: RendererPort;
}

type Screen = { x: number; y: number } | null;

/** The lines a measurement draws, as pairs of points, and where its label goes. */
function figure(
  measurement: Measurement,
  closed: boolean
): { segments: [Vec3, Vec3][]; anchor: Vec3 | null; dashed: [Vec3, Vec3][] } {
  const p = measurement.points;
  const pairs = (points: Vec3[]): [Vec3, Vec3][] => points.slice(1).map((point, i) => [points[i], point]);
  switch (measurement.kind) {
    case 'height': {
      if (p.length < 2) return { segments: [], anchor: null, dashed: [] };
      const corner: Vec3 = [p[0][0], p[0][1], p[1][2]];
      const middle: Vec3 = [p[0][0], p[0][1], (p[0][2] + p[1][2]) / 2];
      return { segments: [[p[0], corner]], anchor: middle, dashed: [[corner, p[1]]] };
    }
    case 'area': {
      const segments = pairs(p);
      if (closed && p.length >= 3) segments.push([p[p.length - 1], p[0]]);
      const mean = (axis: 0 | 1 | 2) => p.reduce((sum, point) => sum + point[axis], 0) / p.length;
      return { segments, anchor: closed && p.length >= 3 ? [mean(0), mean(1), mean(2)] : null, dashed: [] };
    }
    case 'angle':
      return { segments: pairs(p), anchor: p.length === 3 ? p[1] : null, dashed: [] };
    case 'coordinate':
      return { segments: [], anchor: p[0] ?? null, dashed: [] };
    case 'chain': {
      const segments = pairs(p);
      if (measurement.closed && p.length > 2) segments.push([p[p.length - 1], p[0]]);
      return { segments, anchor: p.length >= 2 ? p[Math.floor(p.length / 2)] : null, dashed: [] };
    }
    default: {
      const anchor: Vec3 | null =
        p.length === 2 ? [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2, (p[0][2] + p[1][2]) / 2] : null;
      return { segments: pairs(p), anchor, dashed: [] };
    }
  }
}

interface OverlayLine {
  className: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface OverlayFill {
  points: string;
}

interface OverlayDot {
  x: number;
  y: number;
  r: number;
}

interface OverlayLabel {
  /** 0 for the live readout under the pointer. */
  id: number;
  kind: string;
  x: number;
  y: number;
  value: string;
  /** Shown one under another instead of `value`: a point's X, Y and Z. */
  lines?: string[];
}

/** A point's X, Y and Z as three label lines. */
function coordinateLines(point: Vec3): string[] {
  const { x, y, z } = coordinateText(point);
  return [`X ${x}`, `Y ${y}`, `Z ${z}`];
}

export const MeasureOverlay: Component<MeasureOverlayProps> = (props) => {
  const [state, setState] = createSignal<MeasureState>(props.controller.getState());
  const [frameTick, setFrameTick] = createSignal(0);

  createEffect(() => {
    const controller = props.controller;
    setState(controller.getState());
    const stopState = controller.subscribe(() => setState(controller.getState()));
    const stopFrame = controller.subscribeFrame(() => setFrameTick((c) => c + 1));
    onCleanup(() => {
      stopState();
      stopFrame();
    });
  });

  const active = () => {
    const s = state();
    return Boolean(s.kind) || s.measurements.length > 0;
  };

  const scene = createMemo(() => {
    frameTick(); // track camera movement frames
    const { draft, measurements, hover, hoverEdge, kind } = state();
    const project = (point: Vec3): Screen => props.renderer.project(point);

    const fills: OverlayFill[] = [];
    const lines: OverlayLine[] = [];
    const dots: OverlayDot[] = [];
    const labels: OverlayLabel[] = [];

    const pushLine = (a: Vec3, b: Vec3, className: string) => {
      const pa = project(a);
      const pb = project(b);
      if (pa && pb) lines.push({ className, x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y });
    };
    const pushDot = (point: Vec3, r = 3) => {
      const at = project(point);
      if (at) dots.push({ ...at, r });
    };

    for (const measurement of measurements) {
      const { segments, anchor, dashed } = figure(measurement, true);
      if (measurement.kind === 'area') {
        const corners = measurement.points.map(project);
        if (corners.every(Boolean)) {
          fills.push({ points: corners.map((c) => `${c!.x},${c!.y}`).join(' ') });
        }
      }
      for (const [a, b] of segments) pushLine(a, b, 'measure-line');
      for (const [a, b] of dashed) pushLine(a, b, 'measure-line measure-dashed');
      const dotRadius = measurement.kind === 'chain' ? 2 : 3;
      for (const point of measurement.points) pushDot(point, dotRadius);
      const at = anchor && project(anchor);
      if (at) {
        labels.push({
          id: measurement.id,
          kind: measurement.kind,
          x: at.x,
          y: at.y,
          value: measurementText(measurement).value,
          lines: measurement.kind === 'coordinate' ? coordinateLines(measurement.points[0]) : undefined
        });
      }
    }

    if (draft) {
      const { segments } = figure(draft, false);
      for (const [a, b] of segments) pushLine(a, b, 'measure-line measure-draft');
      for (const point of draft.points) pushDot(point);
      const last = draft.points[draft.points.length - 1];
      if (last && hover) {
        pushLine(last, hover.point, 'measure-line measure-draft measure-dashed');
        if (draft.kind === 'area' && draft.points.length >= 2) {
          pushLine(hover.point, draft.points[0], 'measure-line measure-draft measure-dashed');
        }
      }
    }

    // The chain tool shows the edge a click would follow.
    if (hoverEdge) pushLine(hoverEdge[0], hoverEdge[1], 'measure-line measure-hover-edge');

    const marker = hover ? project(hover.point) : null;
    // The coordinate tool reads out the point under the pointer before the click.
    if (kind === 'coordinate' && hover && marker) {
      labels.push({
        id: 0,
        kind: 'hover',
        x: marker.x,
        y: marker.y,
        value: '',
        lines: [...coordinateLines(hover.point), t(`measure.snapKinds.${hover.kind}`)]
      });
    }
    return { fills, lines, dots, labels, hover, marker };
  });

  return (
    <Show when={active()}>
      <div class="measure-overlay">
        <svg class="measure-svg">
          <For each={scene().fills}>
            {(fill) => <polygon class="measure-fill" points={fill.points} />}
          </For>
          <For each={scene().lines}>
            {(ln) => <line class={ln.className} x1={ln.x1} y1={ln.y1} x2={ln.x2} y2={ln.y2} />}
          </For>
          <For each={scene().dots}>
            {(pt) => <circle class="measure-point" cx={pt.x} cy={pt.y} r={pt.r} />}
          </For>
          <Show when={scene().marker && scene().hover}>
            <g
              class="measure-snap"
              data-kind={scene().hover!.kind}
              transform={`translate(${scene().marker!.x} ${scene().marker!.y})`}
            >
              <Show when={scene().hover!.kind === 'vertex'}>
                <rect x={-5} y={-5} width={10} height={10} />
              </Show>
              <Show when={scene().hover!.kind === 'edge'}>
                <polygon points="0,-6 6,0 0,6 -6,0" />
              </Show>
              <Show when={scene().hover!.kind === 'surface'}>
                <circle r={4} />
              </Show>
            </g>
          </Show>
        </svg>
        <For each={scene().labels}>
          {(lbl) => (
            <div
              class="measure-label tabular-nums"
              classList={{ 'measure-label-lines': Boolean(lbl.lines), 'measure-hover-label': lbl.id === 0 }}
              data-id={lbl.id}
              data-kind={lbl.kind}
              style={{ left: `${lbl.x}px`, top: `${lbl.y}px` }}
            >
              <Show when={lbl.lines} fallback={lbl.value}>
                <For each={lbl.lines}>{(text) => <div>{text}</div>}</For>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
};
