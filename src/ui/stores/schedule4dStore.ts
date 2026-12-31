import type { IdChange } from '../../domain/cost/budgetPatch';
import { t } from '../i18n';
import { removeSteps } from '../components/gantt/ganttBulk';
import { createStore } from './createStore';
import { endOvertakenLeveling } from '../../domain/schedule4d/leveling';
import type { ImportReport } from '../../domain/schedule4d/importPlan';
import { withKnownResources } from '../../domain/schedule4d/resources';
import {
  resolveScheduleDates,
  scheduleAuditKey,
  stepBindingKey,
  todayIsoUtc
} from '../../domain/schedule4d/schedule';
import {
  isValidConstructionMethod,
  type ConstructabilityReport,
  type ConstructionMethod,
  type SiteEquipment
} from '../../domain/schedule4d/constructabilityTypes';
import {
  isValidIsoDate,
  isValidVisual4dPreset,
  normalizeStepLinks,
  type ConstructionSchedule,
  type NamedBaseline,
  type NamedCalendar,
  type PlanResource,
  type ScheduleBaseline,
  type ScheduleStep,
  type StepCostLink,
  type StepDependency,
  type StepMatchesMap,
  type Visual4dPreset,
  type WorkCalendar
} from '../../domain/schedule4d/types';

export type Unscheduled4dMode = 'show' | 'ghost' | 'hide';

export interface Schedule4dState {
  schedule: ConstructionSchedule | null;
  activeDate: string;
  /** When true, 4D visual states override 3D element display & colors. */
  enabled: boolean;
  visualPreset: Visual4dPreset;
  ghostPending: boolean;
  colorCompletedOriginal: boolean;
  useTaskColors: boolean;
  unscheduledMode: Unscheduled4dMode;
  showCriticalPath: boolean;
  selectedStepId: string | null;
  detachedOpen: boolean;
  /** The browser could not keep the plan as it is now for the next session. */
  notSaved: boolean;
  /** Who plays the simulation. Not saved. */
  playback: 'planner' | 'panel' | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Transient resolved element matches for the active schedule (not persisted to IndexedDB). */
  stepMatches: StepMatchesMap;
  matchesVersion: number;
  /** The matches above do not follow the latest bindings or models yet; a new resolution is due. */
  matchesStale: boolean;
  /** Counts `clearMatches()` calls: the models changed, so everything must be resolved again. */
  matchesResetCount: number;
  /** Transient 4D constructability audit state (not persisted to IndexedDB). */
  constructabilityReport: ConstructabilityReport | null;
  inspectedIssueId: string | null;
  /** Trajectory scrub fraction `[0, 1]` when inspecting a swept/rotation collision in 3D. */
  maneuverScrubT: number;
  showEquipmentOverlay: boolean;
  /** Equipment ID currently awaiting a 3D viewport click to pick its `[x, y, z]` base position. */
  pickingEquipmentId: string | null;
  /** What the last import changed or left out. Goes with its plan (not persisted). */
  importReport: ImportReport | null;
}

const MAX_HISTORY = 50;

export type CostLinksByStep = ReadonlyMap<string, readonly StepCostLink[]>;

function presetVisualFlags(preset: Visual4dPreset): Pick<
  Schedule4dState,
  'visualPreset' | 'ghostPending' | 'colorCompletedOriginal' | 'useTaskColors' | 'unscheduledMode'
> {
  switch (preset) {
    case 'as-built':
      return {
        visualPreset: 'as-built',
        ghostPending: false,
        colorCompletedOriginal: true,
        useTaskColors: false,
        unscheduledMode: 'show'
      };
    case 'task-colors':
      return {
        visualPreset: 'task-colors',
        ghostPending: false,
        colorCompletedOriginal: false,
        useTaskColors: true,
        unscheduledMode: 'ghost'
      };
    default:
      return {
        visualPreset: preset,
        ghostPending: true,
        colorCompletedOriginal: false,
        useTaskColors: false,
        unscheduledMode: 'ghost'
      };
  }
}

function initialSchedule4dState(): Schedule4dState {
  return {
    schedule: null,
    activeDate: todayIsoUtc(),
    enabled: false,
    ...presetVisualFlags('status'),
    showCriticalPath: true,
    selectedStepId: null,
    detachedOpen: false,
    notSaved: false,
    playback: null,
    canUndo: false,
    canRedo: false,
    stepMatches: {},
    matchesVersion: 0,
    matchesStale: false,
    matchesResetCount: 0,
    constructabilityReport: null,
    inspectedIssueId: null,
    maneuverScrubT: 0.5,
    showEquipmentOverlay: true,
    pickingEquipmentId: null,
    importReport: null
  };
}

/** Deep equality of plain data; an absent field equals an undefined one. */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return (
    Object.keys(x).every((key) => sameData(x[key], y[key])) &&
    Object.keys(y).every((key) => key in x || y[key] === undefined)
  );
}

function cloneScheduleSnapshot(schedule: ConstructionSchedule | null): ConstructionSchedule | null {
  if (!schedule) return null;
  // Eleven baselines in each of fifty undo steps add up. They are never changed in place: share them.
  const { baseline, baselines, ...rest } = schedule;
  return { ...structuredClone(rest), ...(baseline ? { baseline } : {}), ...(baselines ? { baselines } : {}) };
}

/**
 * Persistent 4D construction schedule store (S4D + interactive Gantt planner).
 * Persisted to IndexedDB via P1 `sessionSync.ts`, drives live 3D 4D visualization,
 * detached 2nd-monitor Gantt sync, and date-based clash detection filtering in `ClashPanel`.
 */
export function createSchedule4dStore() {
  const store = createStore<Schedule4dState>(initialSchedule4dState);
  let undoStack: Array<ConstructionSchedule | null> = [];
  let redoStack: Array<ConstructionSchedule | null> = [];
  /** The plans to go back to, as they were before the items of the budget changed their names. */
  const renamedFrom = new WeakMap<ConstructionSchedule, { token: object; schedule: ConstructionSchedule }>();
  /** Undo steps there were just after the last import: with fewer, its plan is gone. */
  let importedAt = 0;

  const pushUndo = (prevSchedule: ConstructionSchedule | null): void => {
    undoStack.push(cloneScheduleSnapshot(prevSchedule));
    if (undoStack.length > MAX_HISTORY) {
      undoStack.shift();
      importedAt--;
    }
    redoStack = [];
  };

  const resetHistory = (): void => {
    undoStack = [];
    redoStack = [];
  };

  /** The planner window is open or not whatever the schedule: it must keep receiving updates. */
  const resetState = (): void => {
    store.setState((cur) => ({
      ...initialSchedule4dState(),
      detachedOpen: cur.detachedOpen,
      // Only a save that works says otherwise: what is stored is still the plan of before.
      notSaved: cur.notSaved,
      matchesVersion: cur.matchesVersion + 1,
      matchesResetCount: cur.matchesResetCount + 1
    }));
  };

  /** State without a schedule. Everything that described the old one goes with it. */
  const withoutSchedule = (cur: Schedule4dState): Schedule4dState => ({
    ...cur,
    schedule: null,
    enabled: false,
    selectedStepId: null,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    stepMatches: {},
    matchesVersion: cur.matchesVersion + 1,
    matchesStale: false,
    constructabilityReport: null,
    inspectedIssueId: null,
    pickingEquipmentId: null,
    importReport: null
  });

  /**
   * Matches to show for `next`. Those of a step whose binding did not change are still right, so
   * moving, renaming or recolouring a task needs no new resolution. A step with a new binding keeps
   * its old matches until then (`stale`), or the whole model would flash as unscheduled.
   */
  const carryMatches = (
    cur: Schedule4dState,
    next: ConstructionSchedule,
    replaced: boolean
  ): { stepMatches: StepMatchesMap; stale: boolean } => {
    const previous = new Map((cur.schedule?.steps ?? []).map((s) => [s.id, stepBindingKey(s)]));
    const stepMatches: StepMatchesMap = {};
    let stale = cur.matchesStale;
    for (const step of next.steps) {
      const same = previous.get(step.id) === stepBindingKey(step);
      if (!same) stale = true;
      const matches = cur.stepMatches[step.id];
      if (matches && (same || !replaced)) stepMatches[step.id] = matches;
    }
    return { stepMatches, stale };
  };

  const commitSchedule = (
    nextRaw: ConstructionSchedule,
    opts?: {
      resetActiveDate?: boolean;
      enable?: boolean;
      recordUndo?: boolean;
    }
  ): void => {
    const prev = store.getState();
    // Loading a plan and undo bring their own dates.
    const resolved = resolveScheduleDates(opts ? nextRaw : endOvertakenLeveling(prev.schedule, nextRaw));
    // An edit that changes nothing must not cost the redo history. Loading a plan and undo go on.
    if (!opts && sameData(prev.schedule, resolved.schedule)) return;
    if (opts?.recordUndo !== false) {
      pushUndo(prev.schedule);
    }
    const nextSelected =
      prev.selectedStepId && resolved.schedule.steps.some((s) => s.id === prev.selectedStepId)
        ? prev.selectedStepId
        : null;
    const { stepMatches, stale } = carryMatches(prev, resolved.schedule, opts?.resetActiveDate === true);
    const keepReport =
      prev.constructabilityReport !== null &&
      prev.schedule !== null &&
      scheduleAuditKey(prev.schedule) === scheduleAuditKey(resolved.schedule);
    store.setState((cur) => ({
      ...cur,
      schedule: resolved.schedule,
      activeDate:
        opts?.resetActiveDate || !isValidIsoDate(cur.activeDate)
          ? resolved.minDate
          : cur.activeDate,
      enabled: opts?.enable ?? cur.enabled,
      selectedStepId: nextSelected,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      stepMatches,
      matchesVersion: cur.matchesVersion + 1,
      matchesStale: stale,
      constructabilityReport: keepReport ? cur.constructabilityReport : null,
      inspectedIssueId: keepReport ? cur.inspectedIssueId : null,
      // Undoing its creation, or another plan, may take away the equipment being placed.
      pickingEquipmentId: resolved.schedule.site_equipment?.some((e) => e.id === cur.pickingEquipmentId)
        ? cur.pickingEquipmentId
        : null,
      importReport: opts?.resetActiveDate ? null : cur.importReport
    }));
  };

  return {
    ...store,

    setSchedule(raw: ConstructionSchedule | null, options?: { enable?: boolean }): void {
      const prev = store.getState();
      if (!raw) {
        if (prev.schedule !== null) pushUndo(prev.schedule);
        store.setState(withoutSchedule);
        return;
      }
      commitSchedule(raw, { resetActiveDate: true, enable: options?.enable, recordUndo: true });
    },

    /** A plan read from a file, with what the user should know about it. */
    loadImported(schedule: ConstructionSchedule, report: ImportReport): void {
      commitSchedule(schedule, { resetActiveDate: true, enable: true, recordUndo: true });
      importedAt = undoStack.length;
      store.setState({ importReport: report });
    },

    setImportReport(importReport: ImportReport | null): void {
      store.setState({ importReport });
    },

    upsertStep(step: ScheduleStep): void {
      const prev = store.getState();
      const base: ConstructionSchedule = prev.schedule ?? {
        version: '1.0',
        project_name: t('schedule4d.defaultProjectName'),
        start_date: step.start_date || todayIsoUtc(),
        steps: []
      };
      const exists = base.steps.some((s) => s.id === step.id);
      const nextSteps = exists
        ? base.steps.map((s) => (s.id === step.id ? { ...step } : s))
        : [...base.steps, { ...step }];
      commitSchedule({ ...base, steps: nextSteps });
    },

    batchUpdateSteps(steps: ScheduleStep[]): void {
      const prev = store.getState();
      const base: ConstructionSchedule = prev.schedule ?? {
        version: '1.0',
        project_name: t('schedule4d.defaultProjectName'),
        start_date: steps[0]?.start_date || todayIsoUtc(),
        steps: []
      };
      commitSchedule({ ...base, steps: steps.map((s) => ({ ...s })) });
    },

    removeStep(stepId: string): void {
      const prev = store.getState();
      // The planner window may ask twice: an empty edit would cost the redo history.
      if (!prev.schedule?.steps.some((s) => s.id === stepId)) return;
      commitSchedule({ ...prev.schedule, steps: removeSteps(prev.schedule.steps, new Set([stepId])) });
    },

    addStepLink(targetStepId: string, link: StepDependency): void {
      const prev = store.getState();
      if (!prev.schedule || link.pred_id === targetStepId) return;
      const known = (id: string) => prev.schedule!.steps.some((s) => s.id === id);
      if (!known(targetStepId) || !known(link.pred_id)) return;
      const nextSteps = prev.schedule.steps.map((s) => {
        if (s.id !== targetStepId) return s;
        const current = normalizeStepLinks(s).filter((l) => l.pred_id !== link.pred_id);
        const nextLinks: StepDependency[] = [
          ...current,
          { pred_id: link.pred_id, type: link.type, lag_days: Math.round(link.lag_days) }
        ];
        return {
          ...s,
          links: nextLinks,
          depends_on: nextLinks.map((l) => l.pred_id),
          lag_days: nextLinks[0]?.lag_days ?? 0
        };
      });
      commitSchedule({ ...prev.schedule, steps: nextSteps });
    },

    removeStepLink(targetStepId: string, predId: string): void {
      const prev = store.getState();
      const target = prev.schedule?.steps.find((s) => s.id === targetStepId);
      if (!prev.schedule || !target || !normalizeStepLinks(target).some((l) => l.pred_id === predId)) return;
      const nextSteps = prev.schedule.steps.map((s) => {
        if (s.id !== targetStepId) return s;
        const nextLinks = normalizeStepLinks(s).filter((l) => l.pred_id !== predId);
        return {
          ...s,
          links: nextLinks,
          depends_on: nextLinks.map((l) => l.pred_id),
          lag_days: nextLinks[0]?.lag_days ?? 0
        };
      });
      commitSchedule({ ...prev.schedule, steps: nextSteps });
    },

    linkGuidsToStep(stepId: string, guids: readonly string[]): void {
      const prev = store.getState();
      if (!prev.schedule || guids.length === 0) return;
      const clean = guids.map((g) => g.trim()).filter(Boolean);
      if (clean.length === 0) return;
      let changed = false;
      const nextSteps = prev.schedule.steps.map((s) => {
        if (s.id !== stepId) return s;
        const merged = [...new Set([...s.ifc_guids, ...clean])];
        if (merged.length !== s.ifc_guids.length) changed = true;
        return { ...s, ifc_guids: merged };
      });
      if (!changed) return;
      commitSchedule({ ...prev.schedule, steps: nextSteps });
    },

    unlinkGuidsFromStep(stepId: string, guids: readonly string[]): void {
      const prev = store.getState();
      if (!prev.schedule || guids.length === 0) return;
      const removeSet = new Set(guids.map((g) => g.trim()).filter(Boolean));
      if (removeSet.size === 0) return;
      let changed = false;
      const nextSteps = prev.schedule.steps.map((s) => {
        if (s.id !== stepId) return s;
        const kept = s.ifc_guids.filter((g) => !removeSet.has(g.trim()));
        if (kept.length !== s.ifc_guids.length) changed = true;
        return { ...s, ifc_guids: kept };
      });
      if (!changed) return;
      commitSchedule({ ...prev.schedule, steps: nextSteps });
    },

    /** New `cost_links` of some tasks, as one step to undo. */
    setCostLinks(changes: ReadonlyMap<string, readonly StepCostLink[]>): void {
      const prev = store.getState();
      if (!prev.schedule || changes.size === 0) return;
      commitSchedule({
        ...prev.schedule,
        steps: prev.schedule.steps.map((s) => {
          const links = changes.get(s.id);
          return links ? { ...s, cost_links: links.length > 0 ? links.map((l) => ({ ...l })) : undefined } : s;
        })
      });
    },

    /**
     * The items of the budget have other names. It is not a step to undo: the plan is the same, and so are the
     * ones to go back to, or going back would bring links to nothing. Returns the links that the plan of now
     * loses, to give them back in `restore` if the items come back. `token` is the same both ways.
     */
    renameCostItems({ moved }: IdChange, token: object, restore?: CostLinksByStep): CostLinksByStep {
      const lost = new Map<string, StepCostLink[]>();
      const rename = (schedule: ConstructionSchedule, isNow: boolean): ConstructionSchedule => {
        let changed = false;
        const steps = schedule.steps.map((step) => {
          const links = step.cost_links ?? [];
          const back = (isNow && restore?.get(step.id)) || [];
          if (back.length === 0 && !links.some((l) => moved.has(l.item_id))) return step;
          changed = true;
          const kept: StepCostLink[] = [];
          for (const link of links) {
            const item_id = moved.has(link.item_id) ? moved.get(link.item_id)! : link.item_id;
            if (item_id !== null) kept.push({ ...link, item_id });
            else if (isNow) lost.set(step.id, [...(lost.get(step.id) ?? []), link]);
          }
          const known = new Set(kept.map((l) => l.item_id));
          kept.push(...back.filter((l) => !known.has(l.item_id)));
          return { ...step, cost_links: kept.length > 0 ? kept : undefined };
        });
        return changed ? { ...schedule, steps } : schedule;
      };
      const past = (schedule: ConstructionSchedule | null) => {
        if (!schedule) return null;
        const before = renamedFrom.get(schedule);
        if (before?.token === token) return before.schedule;
        const next = rename(schedule, false);
        if (next !== schedule) renamedFrom.set(next, { token, schedule });
        return next;
      };
      undoStack = undoStack.map(past);
      redoStack = redoStack.map(past);
      const { schedule } = store.getState();
      let next = schedule && rename(schedule, true);
      if (schedule && next !== schedule) {
        // Untouched meanwhile, it is the same plan again and not a copy with its links in another order.
        const before = renamedFrom.get(schedule);
        if (before?.token === token) next = before.schedule;
        else renamedFrom.set(next!, { token, schedule });
      }
      if (next !== schedule) store.setState({ schedule: next });
      return lost;
    },

    setCalendar(calendar: WorkCalendar): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      commitSchedule({
        ...prev.schedule,
        calendar: {
          mode: calendar.mode,
          ...(calendar.workdays ? { workdays: [...calendar.workdays] } : {}),
          ...(calendar.holidays ? { holidays: [...calendar.holidays] } : {})
        }
      });
    },

    /** Replaces the calendars of the tasks. Those with a deleted one go back to the project calendar. */
    setCalendars(calendars: readonly NamedCalendar[]): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      const known = new Set(calendars.map((c) => c.id));
      commitSchedule({
        ...prev.schedule,
        calendars: calendars.length > 0 ? [...calendars] : undefined,
        steps: prev.schedule.steps.map((s) =>
          s.calendar_id && !known.has(s.calendar_id) ? { ...s, calendar_id: undefined } : s
        )
      });
    },

    /** Replaces the resources. A deleted one also leaves the tasks that used it. */
    setResources(resources: readonly PlanResource[]): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      const known = new Set(resources.map((r) => r.id));
      commitSchedule({
        ...prev.schedule,
        resources: resources.length > 0 ? [...resources] : undefined,
        steps: prev.schedule.steps.map((s) => withKnownResources(s, (id) => known.has(id)))
      });
    },

    setTracking(patch: { status_date?: string | null; baseline?: ScheduleBaseline | null; baselines?: NamedBaseline[] | null; crew_distance_m?: number }): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      const next: ConstructionSchedule = { ...prev.schedule };
      if (patch.status_date !== undefined) next.status_date = patch.status_date ?? undefined;
      if (patch.baseline !== undefined) next.baseline = patch.baseline ?? undefined;
      if (patch.baselines !== undefined) next.baselines = patch.baselines ?? undefined;
      if (patch.crew_distance_m !== undefined) next.crew_distance_m = patch.crew_distance_m || undefined;
      commitSchedule(next);
    },

    setDefaultMethod(method: ConstructionMethod): void {
      if (!isValidConstructionMethod(method)) return;
      const prev = store.getState();
      if (!prev.schedule) return;
      commitSchedule(
        {
          ...prev.schedule,
          default_method: method
        }
      );
    },

    upsertEquipment(equipment: SiteEquipment): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      const existing = prev.schedule.site_equipment ?? [];
      const found = existing.some((e) => e.id === equipment.id);
      const copy: SiteEquipment = {
        ...equipment,
        base: [equipment.base[0], equipment.base[1], equipment.base[2]]
      };
      const nextList = found
        ? existing.map((e) => (e.id === equipment.id ? copy : e))
        : [...existing, copy];
      commitSchedule(
        {
          ...prev.schedule,
          site_equipment: nextList
        }
      );
    },

    /** Adds several at once, as a single step to undo. */
    addEquipment(added: readonly SiteEquipment[]): void {
      const prev = store.getState();
      if (!prev.schedule || added.length === 0) return;
      commitSchedule({
        ...prev.schedule,
        site_equipment: [...(prev.schedule.site_equipment ?? []), ...added]
      });
    },

    removeEquipment(equipmentId: string): void {
      const prev = store.getState();
      if (!prev.schedule?.site_equipment?.some((e) => e.id === equipmentId)) return;
      const nextList = (prev.schedule.site_equipment ?? []).filter((e) => e.id !== equipmentId);
      const nextSteps = prev.schedule.steps.map((s) =>
        s.install?.equipment_id === equipmentId
          ? { ...s, install: { ...s.install, equipment_id: undefined } }
          : s
      );
      commitSchedule(
        {
          ...prev.schedule,
          site_equipment: nextList,
          steps: nextSteps
        }
      );
    },

    toggleEquipmentVisibility(equipmentId: string): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      const nextList = (prev.schedule.site_equipment ?? []).map((e) =>
        e.id === equipmentId ? { ...e, visible: e.visible === false } : e
      );
      commitSchedule(
        {
          ...prev.schedule,
          site_equipment: nextList
        },
        { recordUndo: false }
      );
    },

    setConstructabilityReport(report: ConstructabilityReport | null): void {
      store.setState((cur) => ({
        ...cur,
        constructabilityReport: report,
        inspectedIssueId:
          report && cur.inspectedIssueId && report.issues.some((i) => i.id === cur.inspectedIssueId)
            ? cur.inspectedIssueId
            : null
      }));
    },

    setInspectedIssue(issueId: string | null, scrubT?: number): void {
      store.setState((cur) => ({
        ...cur,
        inspectedIssueId: issueId,
        maneuverScrubT:
          typeof scrubT === 'number' && Number.isFinite(scrubT)
            ? Math.max(0, Math.min(1, scrubT))
            : cur.maneuverScrubT
      }));
    },

    setManeuverScrubT(t: number): void {
      if (!Number.isFinite(t)) return;
      const clamped = Math.max(0, Math.min(1, t));
      if (store.getState().maneuverScrubT === clamped) return;
      store.setState({ maneuverScrubT: clamped });
    },

    setShowEquipmentOverlay(showEquipmentOverlay: boolean): void {
      store.setState({ showEquipmentOverlay });
    },

    setPickingEquipmentId(pickingEquipmentId: string | null): void {
      if (store.getState().pickingEquipmentId === pickingEquipmentId) return;
      store.setState({ pickingEquipmentId });
    },

    undo(): boolean {
      if (undoStack.length === 0) return false;
      const prev = store.getState();
      redoStack.push(cloneScheduleSnapshot(prev.schedule));
      if (redoStack.length > MAX_HISTORY) redoStack.shift();
      const restored = undoStack.pop() ?? null;
      if (undoStack.length < importedAt) store.setState({ importReport: null });
      if (!restored) {
        store.setState(withoutSchedule);
        return true;
      }
      commitSchedule(restored, { recordUndo: false });
      return true;
    },

    redo(): boolean {
      if (redoStack.length === 0) return false;
      const prev = store.getState();
      undoStack.push(cloneScheduleSnapshot(prev.schedule));
      if (undoStack.length > MAX_HISTORY) undoStack.shift();
      const restored = redoStack.pop() ?? null;
      if (!restored) {
        store.setState(withoutSchedule);
        return true;
      }
      commitSchedule(restored, { recordUndo: false });
      return true;
    },

    setActiveDate(dateIso: string): void {
      if (!isValidIsoDate(dateIso)) return;
      if (store.getState().activeDate === dateIso) return;
      store.setState({ activeDate: dateIso });
    },

    setEnabled(enabled: boolean): void {
      if (store.getState().enabled === enabled) return;
      store.setState({ enabled });
    },

    setVisualPreset(preset: Visual4dPreset): void {
      if (!isValidVisual4dPreset(preset)) return;
      store.setState(presetVisualFlags(preset));
    },

    setGhostPending(ghostPending: boolean): void {
      store.setState({ ghostPending });
    },

    setColorCompletedOriginal(colorCompletedOriginal: boolean): void {
      store.setState({ colorCompletedOriginal });
    },

    setUseTaskColors(useTaskColors: boolean): void {
      store.setState({ useTaskColors });
    },

    setUnscheduledMode(unscheduledMode: Unscheduled4dMode): void {
      store.setState({ unscheduledMode });
    },

    setShowCriticalPath(showCriticalPath: boolean): void {
      store.setState({ showCriticalPath });
    },

    setSelectedStepId(selectedStepId: string | null): void {
      if (store.getState().selectedStepId === selectedStepId) return;
      store.setState({ selectedStepId });
    },

    setDetachedOpen(detachedOpen: boolean): void {
      if (store.getState().detachedOpen === detachedOpen) return;
      store.setState({ detachedOpen });
    },

    setNotSaved(notSaved: boolean): void {
      store.setState({ notSaved });
    },

    /** The last one to start plays; stopping does nothing to the other. */
    setPlaying(who: 'planner' | 'panel', playing: boolean): void {
      const { playback } = store.getState();
      if (playing ? playback !== who : playback === who) store.setState({ playback: playing ? who : null });
    },

    setStepMatches(stepMatches: StepMatchesMap): void {
      store.setState((prev) => ({
        ...prev,
        stepMatches,
        matchesVersion: prev.matchesVersion + 1,
        matchesStale: false
      }));
    },

    clearMatches(): void {
      store.setState((prev) => ({
        ...prev,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1,
        matchesStale: prev.schedule !== null,
        matchesResetCount: prev.matchesResetCount + 1,
        // Its elements may be gone, or be others.
        constructabilityReport: null,
        inspectedIssueId: null
      }));
    },

    hydrate(
      schedule: ConstructionSchedule | null,
      activeDate?: string,
      visualPreset?: Visual4dPreset
    ): void {
      resetHistory();
      if (!schedule) {
        resetState();
        return;
      }
      const resolved = resolveScheduleDates(schedule);
      const presetFlags =
        visualPreset && isValidVisual4dPreset(visualPreset)
          ? presetVisualFlags(visualPreset)
          : {};
      store.setState((prev) => ({
        ...prev,
        ...presetFlags,
        schedule: resolved.schedule,
        activeDate: activeDate && isValidIsoDate(activeDate) ? activeDate : resolved.minDate,
        enabled: false,
        selectedStepId: null,
        canUndo: false,
        canRedo: false,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1,
        matchesStale: true,
        constructabilityReport: null,
        inspectedIssueId: null,
        pickingEquipmentId: null
      }));
    },

    clearAll(): void {
      resetHistory();
      resetState();
    }
  };
}

export type Schedule4dStore = ReturnType<typeof createSchedule4dStore>;
export const schedule4dStore = createSchedule4dStore();
