import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import {
  AlertCircle,
  AlertTriangle,
  BookmarkPlus,
  CheckCircle,
  Eye,
  EyeOff,
  Focus,
  MapPin,
  MousePointerClick,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X
} from './icons';
import type { ElementBoxes } from '../../domain/kernel/elementBoxes';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ModelBounds, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import type { ElementRef } from '../../domain/models/ModelRecord';
import {
  ConstructabilityAuditCancelled,
  runConstructabilityAudit
} from '../../domain/schedule4d/constructability';
import { suggestMobileCranes, type CranePlan } from '../../domain/schedule4d/cranePlanner';
import { scheduleAuditKey } from '../../domain/schedule4d/schedule';
import type { ConstructionSchedule } from '../../domain/schedule4d/types';
import { suggestSiteEquipment } from '../../domain/schedule4d/constructabilityDefaults';
import type {
  ConcretePumpSpec,
  ConstructabilityIssue,
  ConstructabilityIssueCategory,
  ConstructionMethod,
  MobileCraneSpec,
  SiteEquipment,
  SiteEquipmentKind,
  TowerCraneSpec
} from '../../domain/schedule4d/constructabilityTypes';
import { formatNumber, t } from '../i18n';
import { schedule4dStore, useStore } from '../stores';
import { formatConstructabilityIssueTitle } from '../viewer/constructabilityUi';
import { enclosedVolumeM3 } from '../viewer/elementQuantities';
import { LazyRows } from './LazyRows';

export interface ConstructabilitySectionProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  getElementBoxes: (modelId: ModelId) => ElementBoxes | undefined;
  kernel: Pick<KernelPort, 'getElementDetails' | 'detectSweptCollisions' | 'elementMesh'>;
  onStartPickEquipmentBase?: (equipmentId: string) => void;
  onCancelPickEquipmentBase?: () => void;
  onInspectIssue?: (issue: ConstructabilityIssue) => void;
  onClearInspectIssue?: () => void;
  onSaveIssueAsBcf?: (issue: ConstructabilityIssue) => Promise<void>;
}

function combinedModelBounds(models: readonly ModelRecord[]): ModelBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let found = false;
  for (const m of models) {
    if (m.status !== 'ready' || !m.bounds) continue;
    found = true;
    minX = Math.min(minX, m.bounds.min.x);
    minY = Math.min(minY, m.bounds.min.y);
    minZ = Math.min(minZ, m.bounds.min.z);
    maxX = Math.max(maxX, m.bounds.max.x);
    maxY = Math.max(maxY, m.bounds.max.y);
    maxZ = Math.max(maxZ, m.bounds.max.z);
  }
  if (!found) return null;
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

/** Number input that puts the saved value back when the text is not a number in range. */
const NumberField: Component<{
  label: string;
  /** Undefined when the value is not set. */
  value: number | undefined;
  min?: number;
  /** The range starts above `min`, not at it. */
  positive?: boolean;
  /** Clearing the field unsets the value. */
  optional?: boolean;
  step: number;
  onCommit: (value: number | undefined) => void;
}> = (props) => {
  const shown = () => (props.value === undefined ? '' : String(props.value));
  return (
    <label class="c4d-field">
      <span>{props.label}</span>
      <input
        type="number"
        min={props.min}
        step={props.step}
        class="input tabular-nums"
        value={shown()}
        onChange={(e) => {
          const raw = e.currentTarget.value.trim();
          const value = Number(raw);
          const inRange =
            raw !== '' &&
            Number.isFinite(value) &&
            (props.min === undefined || value >= props.min) &&
            (!props.positive || value > 0);
          if (inRange) props.onCommit(value);
          else if (props.optional) props.onCommit(undefined);
          e.currentTarget.value = shown();
        }}
      />
    </label>
  );
};

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, i) => id === b[i]);

export const ConstructabilitySection: Component<ConstructabilitySectionProps> = (props) => {
  const s4d = useStore(schedule4dStore);

  const [checkEquipment, setCheckEquipment] = createSignal(true);
  const [checkSwept, setCheckSwept] = createSignal(true);
  const [checkSequence, setCheckSequence] = createSignal(true);
  const [checkWorkspace, setCheckWorkspace] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [progressPct, setProgressPct] = createSignal(0);
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);
  const [expandedEqId, setExpandedEqId] = createSignal<string | null>(null);
  const [categoryFilter, setCategoryFilter] = createSignal<'all' | ConstructabilityIssueCategory>('all');
  const [savingBcfId, setSavingBcfId] = createSignal<string | null>(null);
  const [scrubPlaying, setScrubPlaying] = createSignal(false);

  const schedule = () => s4d().schedule;
  const equipment = () => schedule()?.site_equipment ?? [];
  // Rows are keyed by id: every edit makes new equipment objects, and drawing the form again would
  // take the focus away from the field the user has just tabbed into.
  const equipmentIds = createMemo(() => equipment().map((e) => e.id), undefined, { equals: sameList });
  const defaultMethod = (): ConstructionMethod => schedule()?.default_method ?? 'auto';
  const hasCrane = createMemo(() =>
    equipment().some((e) => e.kind === 'tower-crane' || e.kind === 'mobile-crane')
  );
  const hasPump = createMemo(() => equipment().some((e) => e.kind === 'concrete-pump'));
  const report = () => s4d().constructabilityReport;

  const inspectedIssue = createMemo(() => {
    const rep = report();
    const id = s4d().inspectedIssueId;
    if (!rep || !id) return null;
    return rep.issues.find((i) => i.id === id) ?? null;
  });

  const filteredIssues = createMemo(() => {
    const rep = report();
    if (!rep) return [];
    const cat = categoryFilter();
    return cat === 'all' ? rep.issues : rep.issues.filter((i) => i.category === cat);
  });

  // Live scrub animation when previewing a swept/rotation collision
  createEffect(() => {
    if (!scrubPlaying()) return;
    if (!inspectedIssue()?.maneuverPreview) {
      setScrubPlaying(false);
      return;
    }
    const handle = window.setInterval(() => {
      const cur = schedule4dStore.getState().maneuverScrubT;
      const next = cur >= 1 ? 0 : Math.min(1, cur + 0.025);
      schedule4dStore.setManeuverScrubT(next);
    }, 50);
    onCleanup(() => window.clearInterval(handle));
  });

  const handleAddEquipment = (kind: SiteEquipmentKind) => {
    const bounds = combinedModelBounds(props.models);
    const created = suggestSiteEquipment(kind, bounds, equipment());
    schedule4dStore.upsertEquipment(created);
    setExpandedEqId(created.id);
  };

  const patchEquipment = (eq: SiteEquipment, patch: Record<string, unknown>) => {
    schedule4dStore.upsertEquipment({ ...eq, ...patch } as SiteEquipment);
  };

  const patchBase = (eq: SiteEquipment, axis: 0 | 1 | 2, val: number | undefined) => {
    if (val === undefined) return;
    const nextBase: [number, number, number] = [eq.base[0], eq.base[1], eq.base[2]];
    nextBase[axis] = val;
    schedule4dStore.upsertEquipment({ ...eq, base: nextBase });
  };

  const measureVolumeM3 = async (ref: ElementRef) =>
    enclosedVolumeM3(await props.kernel.elementMesh(ref.modelId, ref.expressId));

  let auditTicket = 0;
  const cancelAudit = () => {
    auditTicket++;
    setBusy(false);
  };
  onCleanup(cancelAudit);

  const auditContext = (sched: ConstructionSchedule, isCancelled: () => boolean) => {
    const boxesByModel: Record<ModelId, ElementBoxes | undefined> = {};
    for (const m of props.models) {
      if (m.status === 'ready') boxesByModel[m.id] = props.getElementBoxes(m.id);
    }
    const st = schedule4dStore.getState();
    return {
      schedule: sched,
      activeDate: st.activeDate,
      stepMatches: st.stepMatches,
      models: props.models,
      spatialTrees: props.spatialTrees,
      elementBoxesByModel: boxesByModel,
      unscheduledMode: st.unscheduledMode,
      kernel: props.kernel,
      measureVolumeM3,
      isCancelled
    };
  };

  const [planning, setPlanning] = createSignal(false);
  const [cranePlan, setCranePlan] = createSignal<CranePlan | null>(null);
  /** Until its cranes are removed or the suggestion is undone. */
  const shownPlan = () => {
    const plan = cranePlan();
    if (!plan || !schedule()) return null;
    return plan.cranes.every((crane) => equipmentIds().includes(crane.id)) ? plan : null;
  };
  let planTicket = 0;
  onCleanup(() => planTicket++);

  const handleSuggestCranes = async () => {
    const sched = schedule();
    if (!sched || planning()) return;
    const ticket = ++planTicket;
    setPlanning(true);
    setErrorMsg(null);
    setCranePlan(null);
    try {
      const plan = await suggestMobileCranes(auditContext(sched, () => ticket !== planTicket));
      if (ticket !== planTicket) return;
      const current = schedule();
      if (!current || scheduleAuditKey(current) !== scheduleAuditKey(sched)) {
        setErrorMsg(t('constructability.scheduleChanged'));
        return;
      }
      // Nothing linked to the model yet: one crane to start from.
      if (plan.lifts === 0) {
        handleAddEquipment('mobile-crane');
        return;
      }
      schedule4dStore.addEquipment(plan.cranes);
      setCranePlan(plan);
    } catch (err) {
      if (ticket !== planTicket || err instanceof ConstructabilityAuditCancelled) return;
      setErrorMsg(err instanceof Error ? err.message : t('common.unknownError'));
    } finally {
      if (ticket === planTicket) setPlanning(false);
    }
  };

  const runAudit = async (scope: 'active-date' | 'full-schedule') => {
    const sched = schedule();
    if (!sched) return;
    const ticket = ++auditTicket;
    setBusy(true);
    setProgressPct(0);
    setErrorMsg(null);
    setScrubPlaying(false);
    try {
      const result = await runConstructabilityAudit(
        auditContext(sched, () => ticket !== auditTicket),
        {
          scope,
          checkEquipment: checkEquipment(),
          checkSwept: checkSwept(),
          checkSequence: checkSequence(),
          checkWorkspace: checkWorkspace()
        },
        (_phase, pct) => {
          if (ticket === auditTicket) setProgressPct(pct);
        }
      );
      if (ticket !== auditTicket) return;
      // An edit made meanwhile, here or in the planner window, outdates the result.
      const current = schedule4dStore.getState().schedule;
      if (!current || scheduleAuditKey(current) !== scheduleAuditKey(sched)) {
        setErrorMsg(t('constructability.scheduleChanged'));
        return;
      }
      setCategoryFilter('all');
      schedule4dStore.setConstructabilityReport(result);
    } catch (err) {
      if (ticket !== auditTicket || err instanceof ConstructabilityAuditCancelled) return;
      setErrorMsg(err instanceof Error ? err.message : t('common.unknownError'));
    } finally {
      if (ticket === auditTicket) setBusy(false);
    }
  };

  const handleInspect = (issue: ConstructabilityIssue) => {
    setScrubPlaying(false);
    schedule4dStore.setInspectedIssue(issue.id, issue.t ?? 0.5);
    props.onInspectIssue?.(issue);
  };

  const handleSaveBcf = async (ev: MouseEvent, issue: ConstructabilityIssue) => {
    ev.stopPropagation();
    if (!props.onSaveIssueAsBcf) return;
    setSavingBcfId(issue.id);
    try {
      await props.onSaveIssueAsBcf(issue);
    } finally {
      setSavingBcfId(null);
    }
  };

  const equipmentKindLabel = (kind: SiteEquipmentKind): string => {
    if (kind === 'tower-crane') return t('constructability.kindTowerCrane');
    if (kind === 'mobile-crane') return t('constructability.kindMobileCrane');
    return t('constructability.kindConcretePump');
  };

  const categoryLabel = (cat: ConstructabilityIssueCategory): string => {
    if (cat === 'equipment') return t('constructability.catEquipment');
    if (cat === 'swept') return t('constructability.catSwept');
    if (cat === 'sequence') return t('constructability.catSequence');
    return t('constructability.catWorkspace');
  };

  return (
    <div class="c4d-section" data-testid="constructability-section">
      {/* 1) Construction Method Selector (Precast vs Cast-in-Situ / Concrete Pump) */}
      <div class="c4d-card">
        <div class="c4d-card-header">
          <span class="c4d-card-title">{t('constructability.methodHeading')}</span>
        </div>
        <p class="c4d-hint">{t('constructability.methodHint')}</p>
        <div class="c4d-method-group" role="radiogroup" aria-label={t('constructability.methodHeading')}>
          <button
            type="button"
            role="radio"
            aria-checked={defaultMethod() === 'precast'}
            class={`btn btn-xs ${defaultMethod() === 'precast' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="c4d-method-precast"
            onClick={() => schedule4dStore.setDefaultMethod('precast')}
          >
            {t('constructability.methodPrecast')}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultMethod() === 'cast-in-situ'}
            class={`btn btn-xs ${defaultMethod() === 'cast-in-situ' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="c4d-method-insitu"
            onClick={() => schedule4dStore.setDefaultMethod('cast-in-situ')}
          >
            {t('constructability.methodCastInSitu')}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultMethod() === 'auto'}
            class={`btn btn-xs ${defaultMethod() === 'auto' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="c4d-method-auto"
            onClick={() => schedule4dStore.setDefaultMethod('auto')}
          >
            {t('constructability.methodAuto')}
          </button>
        </div>

        {/* Guided equipment prompt matching selected construction method */}
        <Show when={defaultMethod() === 'cast-in-situ' && !hasPump()}>
          <div class="c4d-prompt-banner">
            <span>{t('constructability.needPumpPrompt')}</span>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="c4d-quick-add-pump"
              onClick={() => handleAddEquipment('concrete-pump')}
            >
              <Sparkles size={11} />
              <span>{t('constructability.autoPlacePumpBtn')}</span>
            </button>
          </div>
        </Show>
        <Show when={defaultMethod() !== 'cast-in-situ' && !hasCrane()}>
          <div class="c4d-prompt-banner">
            <span>{t('constructability.needCranePrompt')}</span>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="c4d-quick-add-crane"
              disabled={planning() || s4d().matchesStale}
              onClick={() => void handleSuggestCranes()}
            >
              <Sparkles size={11} />
              <span>
                {planning() ? t('constructability.planningCranes') : t('constructability.autoPlaceCraneBtn')}
              </span>
            </button>
          </div>
        </Show>
        <Show when={shownPlan()}>
          {(plan) => (
            <div class="c4d-hint" role="status" data-testid="c4d-crane-plan">
              <Show when={plan().cranes.length > 0}>
                <div>
                  {t('constructability.cranePlanDone', {
                    count: plan().cranes.length,
                    covered: plan().lifts - plan().uncovered,
                    lifts: plan().lifts
                  })}
                </div>
              </Show>
              <Show when={plan().uncovered > 0}>
                <div class="c4d-hint-warn">
                  {t('constructability.cranePlanUncovered', { count: plan().uncovered })}
                </div>
              </Show>
              <div>{t('constructability.cranePlanChart')}</div>
            </div>
          )}
        </Show>
      </div>

      {/* 2) Site Equipment Manager (Tower Cranes, Mobile Cranes, Concrete Pumps) */}
      <div class="c4d-card">
        <div class="c4d-card-header">
          <span class="c4d-card-title">
            {t('constructability.equipmentHeading', { count: equipment().length })}
          </span>
          <label class="qto-checkbox">
            <input
              type="checkbox"
              checked={s4d().showEquipmentOverlay}
              onChange={(e) => schedule4dStore.setShowEquipmentOverlay(e.currentTarget.checked)}
            />
            <span>{t('constructability.showOverlayLabel')}</span>
          </label>
        </div>

        <div class="c4d-eq-add-row">
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="c4d-add-tower-crane"
            onClick={() => handleAddEquipment('tower-crane')}
          >
            <Plus size={11} />
            <span>{t('constructability.addTowerCraneBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="c4d-add-mobile-crane"
            onClick={() => handleAddEquipment('mobile-crane')}
          >
            <Plus size={11} />
            <span>{t('constructability.addMobileCraneBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="c4d-add-concrete-pump"
            onClick={() => handleAddEquipment('concrete-pump')}
          >
            <Plus size={11} />
            <span>{t('constructability.addConcretePumpBtn')}</span>
          </button>
        </div>

        <Show when={s4d().pickingEquipmentId}>
          <div class="c4d-picking-notice">
            <MousePointerClick size={12} />
            <span>{t('constructability.pickingIn3dNotice')}</span>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              title={t('schedule4d.cancelBtn')}
              aria-label={t('schedule4d.cancelBtn')}
              onClick={() => props.onCancelPickEquipmentBase?.()}
            >
              <X size={12} />
            </button>
          </div>
        </Show>

        <Show
          when={equipment().length > 0}
          fallback={<div class="c4d-hint">{t('constructability.noEquipmentYet')}</div>}
        >
          <div class="c4d-eq-list">
            <For each={equipmentIds()}>
              {(id) => {
                const eq = createMemo<SiteEquipment>(
                  (previous) => equipment().find((e) => e.id === id) ?? previous,
                  equipment().find((e) => e.id === id)!
                );
                const isExpanded = () => expandedEqId() === id;
                const isPicking = () => s4d().pickingEquipmentId === id;
                const reachSummary = () => {
                  const e = eq();
                  if (e.kind === 'tower-crane') {
                    return t('constructability.eqReachSummary', { r: e.jibLengthM, h: e.mastHeightM });
                  }
                  if (e.kind === 'mobile-crane') {
                    return t('constructability.eqReachSummary', { r: e.maxRadiusM, h: e.maxTipHeightM });
                  }
                  return t('constructability.eqReachSummary', { r: e.horizontalReachM, h: e.verticalReachM });
                };

                return (
                  <div class={`c4d-eq-item ${isPicking() ? 'is-picking' : ''}`} data-eq-id={id}>
                    <div
                      class="c4d-eq-row"
                      onClick={() => setExpandedEqId(isExpanded() ? null : id)}
                    >
                      <span class={`c4d-eq-badge kind-${eq().kind}`}>
                        {equipmentKindLabel(eq().kind)}
                      </span>
                      <button type="button" class="c4d-eq-name" title={eq().name} aria-expanded={isExpanded()}>
                        {eq().name}
                      </button>
                      <span class="c4d-eq-meta tabular-nums">{reachSummary()}</span>
                      <button
                        type="button"
                        class={`btn btn-ghost btn-icon ${isPicking() ? 'active' : ''}`}
                        title={t('constructability.pickPositionTitle')}
                        aria-label={t('constructability.pickPositionTitle')}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isPicking()) props.onCancelPickEquipmentBase?.();
                          else props.onStartPickEquipmentBase?.(id);
                        }}
                      >
                        <MapPin size={11} />
                      </button>
                      <button
                        type="button"
                        class="btn btn-ghost btn-icon"
                        title={t('constructability.toggleEqVisTitle')}
                        aria-label={t('constructability.toggleEqVisTitle')}
                        onClick={(e) => {
                          e.stopPropagation();
                          schedule4dStore.toggleEquipmentVisibility(id);
                        }}
                      >
                        <Show when={eq().visible !== false} fallback={<EyeOff size={11} />}>
                          <Eye size={11} />
                        </Show>
                      </button>
                      <button
                        type="button"
                        class="btn btn-ghost btn-icon"
                        title={t('constructability.deleteEqTitle')}
                        aria-label={t('constructability.deleteEqTitle')}
                        onClick={(e) => {
                          e.stopPropagation();
                          schedule4dStore.removeEquipment(id);
                        }}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>

                    <Show when={isExpanded()}>
                      <div class="c4d-eq-form">
                        <label class="c4d-field">
                          <span>{t('constructability.eqNameLabel')}</span>
                          <input
                            class="input"
                            value={eq().name}
                            onChange={(e) => {
                              const name = e.currentTarget.value.trim();
                              if (name) patchEquipment(eq(), { name });
                              e.currentTarget.value = eq().name;
                            }}
                          />
                        </label>
                        <div class="c4d-xyz-grid">
                          <NumberField
                            label={t('constructability.baseXLabel')}
                            value={eq().base[0]}
                            step={0.5}
                            onCommit={(v) => patchBase(eq(), 0, v)}
                          />
                          <NumberField
                            label={t('constructability.baseYLabel')}
                            value={eq().base[1]}
                            step={0.5}
                            onCommit={(v) => patchBase(eq(), 1, v)}
                          />
                          <NumberField
                            label={t('constructability.baseZLabel')}
                            value={eq().base[2]}
                            step={0.5}
                            onCommit={(v) => patchBase(eq(), 2, v)}
                          />
                        </div>

                        <Show when={eq().kind === 'tower-crane'}>
                          {(() => {
                            const tc = () => eq() as TowerCraneSpec;
                            return (
                              <div class="c4d-params-grid">
                                <NumberField
                                  label={t('constructability.jibLengthLabel')}
                                  value={tc().jibLengthM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { jibLengthM: v })}
                                />
                                <NumberField
                                  label={t('constructability.mastHeightLabel')}
                                  value={tc().mastHeightM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { mastHeightM: v })}
                                />
                                <NumberField
                                  label={t('constructability.minRadiusLabel')}
                                  value={tc().minRadiusM}
                                  min={0}
                                  step={0.5}
                                  onCommit={(v) => patchEquipment(eq(), { minRadiusM: v })}
                                />
                                <NumberField
                                  label={t('constructability.maxCapLabel')}
                                  value={tc().maxCapacityKg}
                                  min={0}
                                  positive
                                  optional
                                  step={500}
                                  onCommit={(v) => patchEquipment(eq(), { maxCapacityKg: v })}
                                />
                                <NumberField
                                  label={t('constructability.tipCapLabel')}
                                  value={tc().tipCapacityKg}
                                  min={0}
                                  positive
                                  optional
                                  step={500}
                                  onCommit={(v) => patchEquipment(eq(), { tipCapacityKg: v })}
                                />
                              </div>
                            );
                          })()}
                        </Show>

                        <Show when={eq().kind === 'mobile-crane'}>
                          {(() => {
                            const mc = () => eq() as MobileCraneSpec;
                            return (
                              <div class="c4d-params-grid">
                                <NumberField
                                  label={t('constructability.maxRadiusLabel')}
                                  value={mc().maxRadiusM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { maxRadiusM: v })}
                                />
                                <NumberField
                                  label={t('constructability.minRadiusLabel')}
                                  value={mc().minRadiusM}
                                  min={0}
                                  step={0.5}
                                  onCommit={(v) => patchEquipment(eq(), { minRadiusM: v })}
                                />
                                <NumberField
                                  label={t('constructability.maxTipHeightLabel')}
                                  value={mc().maxTipHeightM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { maxTipHeightM: v })}
                                />
                                <NumberField
                                  label={t('constructability.maxBoomLabel')}
                                  value={mc().maxBoomLengthM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { maxBoomLengthM: v })}
                                />
                                <NumberField
                                  label={t('constructability.maxCapLabel')}
                                  value={mc().maxCapacityKg}
                                  min={0}
                                  positive
                                  optional
                                  step={500}
                                  onCommit={(v) => patchEquipment(eq(), { maxCapacityKg: v })}
                                />
                                <NumberField
                                  label={t('constructability.tipCapLabel')}
                                  value={mc().tipCapacityKg}
                                  min={0}
                                  positive
                                  optional
                                  step={500}
                                  onCommit={(v) => patchEquipment(eq(), { tipCapacityKg: v })}
                                />
                              </div>
                            );
                          })()}
                        </Show>

                        <Show when={eq().kind === 'concrete-pump'}>
                          {(() => {
                            const cp = () => eq() as ConcretePumpSpec;
                            return (
                              <div class="c4d-params-grid">
                                <NumberField
                                  label={t('constructability.pumpHorizReachLabel')}
                                  value={cp().horizontalReachM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { horizontalReachM: v })}
                                />
                                <NumberField
                                  label={t('constructability.pumpVertReachLabel')}
                                  value={cp().verticalReachM}
                                  min={0}
                                  positive
                                  step={1}
                                  onCommit={(v) => patchEquipment(eq(), { verticalReachM: v })}
                                />
                                <NumberField
                                  label={t('constructability.pumpHoseLabel')}
                                  value={cp().hoseDropLengthM}
                                  min={0}
                                  step={0.5}
                                  onCommit={(v) => patchEquipment(eq(), { hoseDropLengthM: v })}
                                />
                                <label class="c4d-field">
                                  <span>{t('constructability.pumpTypeLabel')}</span>
                                  <select
                                    class="select"
                                    value={cp().pumpType}
                                    onChange={(e) =>
                                      patchEquipment(eq(), {
                                        pumpType: e.currentTarget.value as ConcretePumpSpec['pumpType']
                                      })
                                    }
                                  >
                                    <option value="boom-truck">{t('constructability.pumpBoomTruck')}</option>
                                    <option value="line-pump">{t('constructability.pumpLinePump')}</option>
                                  </select>
                                </label>
                              </div>
                            );
                          })()}
                        </Show>
                      </div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>

      {/* 3) Audit Check Toggles & Run Buttons */}
      <div class="c4d-card">
        <div class="c4d-card-header">
          <span class="c4d-card-title">{t('constructability.checksHeading')}</span>
        </div>
        <div class="c4d-checks-grid">
          <label class="qto-checkbox">
            <input
              type="checkbox"
              checked={checkEquipment()}
              onChange={(e) => setCheckEquipment(e.currentTarget.checked)}
            />
            <span>{t('constructability.checkEquipment')}</span>
          </label>
          <label class="qto-checkbox">
            <input
              type="checkbox"
              checked={checkSwept()}
              onChange={(e) => setCheckSwept(e.currentTarget.checked)}
            />
            <span>{t('constructability.checkSwept')}</span>
          </label>
          <label class="qto-checkbox">
            <input
              type="checkbox"
              checked={checkSequence()}
              onChange={(e) => setCheckSequence(e.currentTarget.checked)}
            />
            <span>{t('constructability.checkSequence')}</span>
          </label>
          <label class="qto-checkbox">
            <input
              type="checkbox"
              checked={checkWorkspace()}
              onChange={(e) => setCheckWorkspace(e.currentTarget.checked)}
            />
            <span>{t('constructability.checkWorkspace')}</span>
          </label>
        </div>

        <div class="c4d-run-row">
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={busy() || s4d().matchesStale}
            data-testid="c4d-run-date-btn"
            onClick={() => void runAudit('active-date')}
          >
            <ShieldCheck size={12} />
            <span>{t('constructability.checkDateBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            disabled={busy() || s4d().matchesStale}
            data-testid="c4d-run-full-btn"
            onClick={() => void runAudit('full-schedule')}
          >
            <ShieldCheck size={12} />
            <span>{t('constructability.auditFullBtn')}</span>
          </button>
        </div>

        <Show when={busy()}>
          <div class="c4d-busy-row">
            <span class="search-busy tabular-nums" role="status">
              {t('constructability.runningAudit', { pct: progressPct() })}
            </span>
            <button type="button" class="btn btn-secondary btn-xs" data-testid="c4d-cancel-btn" onClick={cancelAudit}>
              {t('common.cancel')}
            </button>
          </div>
        </Show>
        <Show when={errorMsg()}>
          <div class="search-error">{errorMsg()}</div>
        </Show>
      </div>

      {/* 4) Interactive Maneuver Scrub Bar when inspecting a swept/rotation collision */}
      <Show when={inspectedIssue()}>
        {(iss) => (
          <div class="c4d-inspect-bar" data-testid="c4d-inspect-bar">
            <div class="c4d-inspect-top">
              <span class="c4d-inspect-title">{iss().primaryElement.name}</span>
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                title={t('constructability.clearInspectTitle')}
                aria-label={t('constructability.clearInspectTitle')}
                onClick={() => {
                  setScrubPlaying(false);
                  schedule4dStore.setInspectedIssue(null);
                  props.onClearInspectIssue?.();
                }}
              >
                <X size={12} />
              </button>
            </div>
            <Show when={iss().maneuverPreview}>
              <div class="c4d-scrub-row">
                <button
                  type="button"
                  class={`btn btn-icon ${scrubPlaying() ? 'btn-primary' : 'btn-secondary'}`}
                  title={scrubPlaying() ? t('schedule4d.pauseTitle') : t('constructability.playManeuverTitle')}
                  aria-label={scrubPlaying() ? t('schedule4d.pauseTitle') : t('constructability.playManeuverTitle')}
                  onClick={() => setScrubPlaying((p) => !p)}
                >
                  <Show when={scrubPlaying()} fallback={<Play size={11} />}>
                    <Pause size={11} />
                  </Show>
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  class="s4d-slider"
                  data-testid="c4d-maneuver-scrub"
                  aria-label={t('constructability.scrubManeuverLabel')}
                  value={Math.round(s4d().maneuverScrubT * 100)}
                  onInput={(e) => {
                    setScrubPlaying(false);
                    schedule4dStore.setManeuverScrubT(Number(e.currentTarget.value) / 100);
                  }}
                />
                <span class="c4d-scrub-pct tabular-nums">
                  {t('constructability.scrubPct', { pct: Math.round(s4d().maneuverScrubT * 100) })}
                </span>
              </div>
            </Show>
          </div>
        )}
      </Show>

      {/* 5) Audit Report & Issues List */}
      <Show when={report()}>
        {(rep) => (
          <div class="c4d-card" data-testid="c4d-report">
            <div class="c4d-summary-row tabular-nums">
              <span class="c4d-chip chip-err">
                {t('constructability.countErrors', { count: rep().counts.errors })}
              </span>
              <span class="c4d-chip chip-warn">
                {t('constructability.countWarnings', { count: rep().counts.warnings })}
              </span>
              <span class="c4d-meta-small">
                {t('constructability.checkedMeta', {
                  steps: rep().checkedSteps,
                  elements: rep().checkedElements,
                  ms: formatNumber(rep().elapsedMs, { maximumFractionDigits: 0 })
                })}
              </span>
            </div>

            {/* What was left out, so a short list is not taken for a clean site. */}
            <Show when={rep().checkedElements > 0 && rep().stepsWithoutElements > 0}>
              <div class="c4d-hint">
                {t('constructability.stepsNotLinked', { count: rep().stepsWithoutElements })}
              </div>
            </Show>
            <Show when={rep().skippedElements > 0}>
              <div class="c4d-hint c4d-hint-warn">
                {t('constructability.elementsSkipped', { count: rep().skippedElements })}
              </div>
            </Show>

            <Show
              when={rep().issues.length > 0}
              fallback={
                <Show
                  when={rep().checkedElements > 0}
                  fallback={
                    <div class="c4d-clean-banner is-empty" data-testid="c4d-nothing-checked">
                      <AlertTriangle size={14} />
                      <span>{t('constructability.nothingChecked')}</span>
                    </div>
                  }
                >
                  <div class="c4d-clean-banner">
                    <CheckCircle size={14} />
                    <span>{t('constructability.noIssuesFound')}</span>
                  </div>
                </Show>
              }
            >
              <div class="c4d-filter-row">
                <button
                  type="button"
                  class={`btn btn-xs ${categoryFilter() === 'all' ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setCategoryFilter('all')}
                >
                  {t('constructability.filterAll', { count: rep().counts.total })}
                </button>
                <For each={['equipment', 'swept', 'sequence', 'workspace'] as const}>
                  {(cat) => (
                    <Show when={rep().counts.byCategory[cat] > 0}>
                      <button
                        type="button"
                        class={`btn btn-xs ${categoryFilter() === cat ? 'btn-primary' : 'btn-ghost'}`}
                        onClick={() => setCategoryFilter(cat)}
                      >
                        {`${categoryLabel(cat)} (${rep().counts.byCategory[cat]})`}
                      </button>
                    </Show>
                  )}
                </For>
              </div>

              <div class="c4d-issues-list">
                <LazyRows items={filteredIssues()} rowPx={66}>
                  {(issue) => {
                    const isSelected = () => s4d().inspectedIssueId === issue.id;
                    return (
                      <div
                        role="listitem"
                        class={`c4d-issue-card sev-${issue.severity} ${isSelected() ? 'is-selected' : ''}`}
                        data-issue-code={issue.code}
                        onClick={() => handleInspect(issue)}
                      >
                        <div class="c4d-issue-top">
                          <Show
                            when={issue.severity === 'error'}
                            fallback={<AlertTriangle size={12} class="c4d-ico-warn" />}
                          >
                            <AlertCircle size={12} class="c4d-ico-err" />
                          </Show>
                          <span class="c4d-issue-cat">{categoryLabel(issue.category)}</span>
                          <span class="c4d-issue-date tabular-nums">{issue.date}</span>
                          <button
                            type="button"
                            class="btn btn-ghost btn-icon"
                            title={t('constructability.inspectIssueTitle')}
                            aria-label={t('constructability.inspectIssueTitle')}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleInspect(issue);
                            }}
                          >
                            <Focus size={11} />
                          </button>
                          <Show when={props.onSaveIssueAsBcf}>
                            <button
                              type="button"
                              class="btn btn-ghost btn-icon"
                              disabled={savingBcfId() === issue.id}
                              title={t('constructability.saveBcfTitle')}
                              aria-label={t('constructability.saveBcfTitle')}
                              onClick={(e) => void handleSaveBcf(e, issue)}
                            >
                              <BookmarkPlus size={11} />
                            </button>
                          </Show>
                        </div>
                        <div class="c4d-issue-msg">{formatConstructabilityIssueTitle(issue)}</div>
                        <div class="c4d-issue-sub">
                          <span>{issue.stepName}</span>
                          <Show when={issue.obstacleElement}>
                            <span>{` · ${issue.obstacleElement!.name}`}</span>
                          </Show>
                        </div>
                      </div>
                    );
                  }}
                </LazyRows>
              </div>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
};
