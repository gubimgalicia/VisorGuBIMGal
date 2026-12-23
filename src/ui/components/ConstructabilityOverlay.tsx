import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import type { RendererPort } from '../../domain/kernel/RendererPort';
import {
  isEquipmentActiveOnDate,
  isEquipmentCompatible
} from '../../domain/schedule4d/constructabilityDefaults';
import type {
  Aabb6,
  ConstructabilityIssue,
  SiteEquipment,
  Vec3Tuple
} from '../../domain/schedule4d/constructabilityTypes';
import {
  BOX_WIREFRAME_EDGES,
  buildConcretePumpRig,
  buildMobileCraneRig,
  buildTowerCraneRig,
  evaluateManeuverMatrixAtT,
  mat4Identity,
  transformBoxCorners,
  type EquipmentRigGeometry
} from '../../domain/schedule4d/trajectory';
import { formatConstructabilityMarkerPill } from '../viewer/constructabilityUi';

export interface ConstructabilityOverlayProps {
  equipment: readonly SiteEquipment[];
  activeDate: string;
  showEquipment: boolean;
  inspectedIssue: ConstructabilityIssue | null;
  maneuverScrubT: number;
  renderer: RendererPort;
  subscribeFrame: (cb: () => void) => () => void;
}

interface ProjectedLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  className: string;
}

interface ProjectedPill {
  key: string;
  x: number;
  y: number;
  text: string;
  className: string;
}

interface ProjectedMarker {
  x: number;
  y: number;
  severity: 'error' | 'warning';
}

function sampleCircle3D(center: Vec3Tuple, radius: number, segments = 40): Vec3Tuple[] {
  const pts: Vec3Tuple[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push([center[0] + Math.cos(a) * radius, center[1] + Math.sin(a) * radius, center[2]]);
  }
  return pts;
}

function buildRigForEquipment(eq: SiteEquipment, targetBox: Aabb6 | null): EquipmentRigGeometry {
  if (eq.kind === 'tower-crane') return buildTowerCraneRig(eq, targetBox);
  if (eq.kind === 'mobile-crane') return buildMobileCraneRig(eq, targetBox);
  return buildConcretePumpRig(eq, targetBox);
}

/**
 * Projects 4D constructability graphics onto the 3D viewport via `renderer.project()`:
 * - Site cranes (tower/mobile) and concrete pumps (3-segment articulated boom + hose + reach rings),
 * - Inspected swept maneuver wireframe at `maneuverScrubT` (+ ghost start pose, pivot & arc),
 * - Workspace hazard boxes and exact 3D collision markers.
 * Works identically across WebGPU, WebGL2, and software backends.
 */
export const ConstructabilityOverlay: Component<ConstructabilityOverlayProps> = (props) => {
  const [frameTick, setFrameTick] = createSignal(0);

  createEffect(() => {
    const stop = props.subscribeFrame(() => setFrameTick((c) => c + 1));
    onCleanup(stop);
  });

  const visibleEquipment = createMemo(() => {
    if (!props.showEquipment) return [];
    return props.equipment.filter(
      (eq) => eq.visible !== false && isEquipmentActiveOnDate(eq, props.activeDate)
    );
  });

  const active = () => visibleEquipment().length > 0 || props.inspectedIssue !== null;

  const scene = createMemo(() => {
    frameTick();
    const lines: ProjectedLine[] = [];
    const pills: ProjectedPill[] = [];
    let marker: ProjectedMarker | null = null;

    const project = (pt: Vec3Tuple) => props.renderer.project([pt[0], pt[1], pt[2]]);

    const pushLine = (a: Vec3Tuple, b: Vec3Tuple, className: string) => {
      const pa = project(a);
      const pb = project(b);
      if (pa && pb) lines.push({ x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, className });
    };

    const pushPolyline = (pts: readonly Vec3Tuple[], className: string) => {
      for (let i = 1; i < pts.length; i++) {
        pushLine(pts[i - 1], pts[i], className);
      }
    };

    const pushBoxCorners = (corners: readonly Vec3Tuple[], className: string) => {
      for (const [i, j] of BOX_WIREFRAME_EDGES) {
        pushLine(corners[i], corners[j], className);
      }
    };

    const issue = props.inspectedIssue;

    // 1) Draw visible site equipment (cranes & concrete pumps)
    for (const eq of visibleEquipment()) {
      const targetBox =
        issue &&
        (issue.equipmentId === eq.id ||
          (!issue.equipmentId && isEquipmentCompatible(eq, issue.method)))
          ? issue.primaryElement.box
          : null;
      const rig = buildRigForEquipment(eq, targetBox);
      const isPump = eq.kind === 'concrete-pump';

      for (const seg of rig.lines) {
        const cls =
          seg.role === 'pump-boom'
            ? 'c4d-line-pump-boom'
            : seg.role === 'pump-hose'
              ? 'c4d-line-pump-hose'
              : seg.role === 'hoist'
                ? 'c4d-line-hoist'
                : seg.role === 'outrigger'
                  ? 'c4d-line-outrigger'
                  : 'c4d-line-crane';
        pushLine(seg.p0, seg.p1, cls);
      }

      // Ground-plane reach envelope circle & min-radius ring
      pushPolyline(
        sampleCircle3D(rig.reachCircleCenter, rig.reachRadiusM, 48),
        isPump ? 'c4d-ring-pump' : 'c4d-ring-crane'
      );
      if (rig.minRadiusM > 0.5) {
        pushPolyline(sampleCircle3D(rig.reachCircleCenter, rig.minRadiusM, 24), 'c4d-ring-min');
      }

      const labelPos = project(rig.anchorPoint);
      if (labelPos) {
        pills.push({
          key: `eq-${eq.id}`,
          x: labelPos.x,
          y: labelPos.y,
          text: `${eq.name} (${Math.round(rig.reachRadiusM)} m)`,
          className: isPump ? 'c4d-pill c4d-pill-pump' : 'c4d-pill c4d-pill-crane'
        });
      }
    }

    // 2) Draw inspected issue's maneuver wireframe, workspace zone, and 3D collision marker
    if (issue) {
      const prev = issue.maneuverPreview;
      if (prev) {
        // Ghost start pose (t = 0)
        const startMat = evaluateManeuverMatrixAtT(prev.movingBox, prev.maneuver, prev, 0);
        pushBoxCorners(transformBoxCorners(prev.movingBox, startMat), 'c4d-wire-ghost');

        // Active scrubbed pose at maneuverScrubT
        const curMat = evaluateManeuverMatrixAtT(
          prev.movingBox,
          prev.maneuver,
          prev,
          props.maneuverScrubT
        );
        pushBoxCorners(transformBoxCorners(prev.movingBox, curMat), 'c4d-wire-active');

        if (prev.pivotLine) {
          pushLine(prev.pivotLine[0], prev.pivotLine[1], 'c4d-line-pivot');
        }
        if (prev.guidePath && prev.guidePath.length >= 2) {
          pushPolyline(prev.guidePath, 'c4d-line-guide');
        }
      }

      if (issue.zoneBox) {
        pushBoxCorners(transformBoxCorners(issue.zoneBox, mat4Identity()), 'c4d-wire-zone');
      }

      const pt = project(issue.point);
      if (pt) {
        marker = { x: pt.x, y: pt.y, severity: issue.severity };
        pills.push({
          key: `issue-${issue.id}`,
          x: pt.x,
          y: pt.y - 16,
          text: formatConstructabilityMarkerPill(issue),
          className:
            issue.severity === 'error' ? 'c4d-pill c4d-pill-error' : 'c4d-pill c4d-pill-warn'
        });
      }
    }

    return { lines, pills, marker };
  });

  return (
    <Show when={active()}>
      <div class="c4d-overlay" data-testid="constructability-3d-overlay">
        <svg class="c4d-overlay-svg">
          <For each={scene().lines}>
            {(ln) => (
              <line
                class={ln.className}
                x1={ln.x1}
                y1={ln.y1}
                x2={ln.x2}
                y2={ln.y2}
              />
            )}
          </For>
          <Show when={scene().marker}>
            {(m) => (
              <g
                class={m().severity === 'error' ? 'c4d-marker-error' : 'c4d-marker-warn'}
                transform={`translate(${m().x} ${m().y})`}
              >
                <polygon points="0,-8 8,0 0,8 -8,0" />
                <circle r={2.5} />
              </g>
            )}
          </Show>
        </svg>
        <For each={scene().pills}>
          {(pill) => (
            <div class={pill.className} style={{ left: `${pill.x}px`, top: `${pill.y}px` }}>
              {pill.text}
            </div>
          )}
        </For>
      </div>
    </Show>
  );
};
