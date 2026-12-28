import { createEffect, createMemo, createSignal, createUniqueId, For, Index, on, onCleanup, Show, untrack, type Component } from 'solid-js';
import type {
  ConstructionMethod,
  InstallManeuverKind,
  SiteEquipment,
  StepInstallSpec,
  TiltDirection
} from '../../../domain/schedule4d/constructabilityTypes';
import { calendarOf, type PlanCalendars } from '../../../domain/schedule4d/calendar';
import type { DetachedModelSummary, DetachedSelectionSummary } from '../../../domain/schedule4d/ganttBridge';
import { durationFromQuantity, isProductionMeasure, productionAfterResize, type MeasureState } from '../../../domain/schedule4d/quantityDuration';
import { addDaysIso, stepBindingKey, todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { withKnownResources } from '../../../domain/schedule4d/resources';
import { withPercent } from '../../../domain/schedule4d/tracking';
import {
  CONSTRAINT_TYPES,
  normalizeStepLinks,
  PRODUCTION_MEASURES,
  STATION_ADVANCES,
  STEP_COLORS,
  type ConstraintType,
  type ConstructionSchedule,
  type LinkType,
  type ProductionMeasure,
  type ScheduleBaseline,
  type ScheduleStep,
  type StepAssignment,
  type StationAdvance,
  type StepDependency,
  type StepKind,
  type StepProduction
} from '../../../domain/schedule4d/types';
import { formatNumber, t } from '../../i18n';
import { AlertTriangle, Link2, Plus, Trash2, Unlink2, X } from '../icons';
import styles from './GanttChart.module.css';
import {
  addScheduleDays,
  dependentStepIds,
  formatPsetFilter,
  isPlausibleDate,
  mergeInstall,
  newStepId,
  parsePsetFilter,
  remainingAfterResize,
  withStepLinks
} from './ganttLayout';
import { advanceLabel, constraintLabel, LINK_TYPES, linkTypeLabel } from './GanttTimeline';
import { measureLabel, measureUnit, newMeasureId, quantityText, quantityWarnings } from './production';
import { parseUnits } from './ResourcesPanel';

export interface GanttTaskEditorProps {
  /** Task to edit, or null to create one. Mount the form again to switch tasks. */
  step: ScheduleStep | null;
  steps: readonly ScheduleStep[];
  /** The calendars and resources that the task can use. */
  plan: PlanCalendars & Pick<ConstructionSchedule, 'resources'>;
  statusDate?: string;
  /** Its ids are taken too, even those of deleted tasks. */
  baseline?: ScheduleBaseline;
  equipment?: readonly SiteEquipment[];
  modelSummary: DetachedModelSummary;
  selectedElement: DetachedSelectionSummary | null;
  onSave: (step: ScheduleStep) => void;
  onCancel: () => void;
  onDelete?: (stepId: string) => void;
  /** Links the selected 3D element to an existing task. A new task keeps its links until saved. */
  onLinkSelected?: (stepId: string) => void;
  onUnlinkGuid?: (stepId: string, guid: string) => void;
  /** Elements linked to the task in the open models. */
  matchCount: number;
  measured: MeasureState | null;
  onMeasure: (requestId: string, stepId: string) => void;
  onCancelMeasure: (requestId: string) => void;
}

function blankStep(steps: readonly ScheduleStep[], baseline?: ScheduleBaseline): ScheduleStep {
  const last = steps[steps.length - 1];
  const start = last?.end_date ?? todayIsoUtc();
  return {
    id: newStepId(steps, baseline),
    name: '',
    phase: last?.phase ?? '',
    kind: 'construct',
    duration_days: 14,
    start_date: start,
    end_date: start,
    depends_on: last ? [last.id] : [],
    lag_days: 0,
    links: last ? [{ pred_id: last.id, type: 'FS', lag_days: 0 }] : [],
    color: STEP_COLORS[steps.length % STEP_COLORS.length],
    ifc_guids: []
  };
}

export const GanttTaskEditor: Component<GanttTaskEditorProps> = (props) => {
  const uid = createUniqueId();
  const initial = untrack(() => props.step ?? blankStep(props.steps, props.baseline));
  const isNew = untrack(() => props.step === null);
  /** The task as it is now: 3D links and other fields may change while the form is open. */
  const live = () => props.step ?? initial;

  const initialLinks = normalizeStepLinks(initial);
  const initialClasses = (initial.ifc_classes ?? []).join(', ');
  const initialPset = formatPsetFilter(initial.pset_filter);

  const [name, setName] = createSignal(initial.name);
  const [phase, setPhase] = createSignal(initial.phase);
  const [kind, setKind] = createSignal<StepKind>(initial.kind);
  const [start, setStart] = createSignal(initial.start_date);
  const [duration, setDuration] = createSignal(String(initial.duration_days));
  const [calendarId, setCalendarId] = createSignal(initial.calendar_id ?? '');
  const calendar = () => calendarOf(props.plan, { calendar_id: calendarId() });
  const [color, setColor] = createSignal(initial.color ?? STEP_COLORS[0]);
  const [notes, setNotes] = createSignal(initial.notes ?? '');
  const [links, setLinks] = createSignal<StepDependency[]>(initialLinks);
  const [setId, setSetId] = createSignal(initial.selection_set_id ?? '');
  const [ifcClasses, setIfcClasses] = createSignal(initialClasses);
  const [storey, setStorey] = createSignal(initial.storey ?? '');
  const [pset, setPset] = createSignal(initialPset);
  const [constraintType, setConstraintType] = createSignal<ConstraintType | ''>(initial.constraint?.type ?? '');
  const [constraintDate, setConstraintDate] = createSignal(initial.constraint?.date ?? '');
  const [deadline, setDeadline] = createSignal(initial.deadline ?? '');
  const [advance, setAdvance] = createSignal<StationAdvance>(initial.station_advance ?? 'forward');
  const [percent, setPercent] = createSignal(String(initial.percent_complete ?? 0));
  const [actualStart, setActualStart] = createSignal(initial.actual_start ?? '');
  const [actualFinish, setActualFinish] = createSignal(initial.actual_finish ?? '');
  const [newGuids, setNewGuids] = createSignal<string[]>([]);

  const initialProduction = initial.production;
  const [measure, setMeasure] = createSignal<ProductionMeasure | ''>(initialProduction?.measure ?? '');
  const [quantity, setQuantity] = createSignal(initialProduction?.quantity ? String(initialProduction.quantity) : '');
  const [rate, setRate] = createSignal(initialProduction ? String(initialProduction.rate_per_day) : '');
  const [crews, setCrews] = createSignal(String(initialProduction?.crews ?? 1));

  const [crewId, setCrewId] = createSignal(initialProduction?.crew_id ?? '');
  const resources = () => props.plan.resources ?? [];
  const knows = (id: string) => resources().some((r) => r.id === id);
  // Units stay as written, so that a half-typed number is not changed under the user.
  const initialUsed = (initial.assignments ?? []).map((a) => ({ id: a.resource_id, units: String(a.units) }));
  const [used, setUsed] = createSignal(initialUsed);
  const patchUsed = (index: number, patch: Partial<(typeof initialUsed)[number]>) =>
    setUsed((list) => list.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  const unusedResource = () => resources().find((r) => !used().some((a) => a.id === r.id));
  const usedValid = () => used().every((a) => (parseUnits(a.units) ?? 0) > 0);

  // Optional 4D Constructability installation overrides
  const initialInstall = initial.install ?? {};
  const [installMethod, setInstallMethod] = createSignal<ConstructionMethod>(initialInstall.method ?? 'auto');
  const [installManeuver, setInstallManeuver] = createSignal<InstallManeuverKind>(
    initialInstall.maneuver ?? 'auto'
  );
  const [installEquipmentId, setInstallEquipmentId] = createSignal<string>(
    initialInstall.equipment_id ?? ''
  );
  const [installTiltDir, setInstallTiltDir] = createSignal<TiltDirection>(
    initialInstall.tilt_direction ?? 'auto'
  );
  const [installApproachHeight, setInstallApproachHeight] = createSignal<string>(
    initialInstall.approach_height_m !== undefined ? String(initialInstall.approach_height_m) : ''
  );
  const [installRotationDeg, setInstallRotationDeg] = createSignal<string>(
    initialInstall.rotation_deg !== undefined ? String(initialInstall.rotation_deg) : ''
  );
  const [installWorkspaceMargin, setInstallWorkspaceMargin] = createSignal<string>(
    initialInstall.workspace_margin_m !== undefined ? String(initialInstall.workspace_margin_m) : ''
  );

  const phases = createMemo(() => [...new Set(props.steps.map((s) => s.phase.trim()).filter(Boolean))]);
  const guids = () => (isNew ? newGuids() : live().ifc_guids);
  /** Tasks that can precede this one: not itself, nor anything that already depends on it. */
  const candidates = createMemo(() => {
    const blocked = dependentStepIds(props.steps, initial.id);
    return props.steps.filter((s) => !blocked.has(s.id));
  });
  const nextCandidate = () => {
    const used = new Set(links().map((l) => l.pred_id));
    return candidates().find((s) => !used.has(s.id));
  };

  const durationDays = () => (duration().trim() === '' ? NaN : Math.round(Number(duration())));
  const valid = () =>
    name().trim() !== '' &&
    production() !== null &&
    usedValid() &&
    isPlausibleDate(start()) &&
    durationDays() >= 0 &&
    (constraintType() === '' || isPlausibleDate(constraintDate())) &&
    (deadline() === '' || isPlausibleDate(deadline())) &&
    percentValue() >= 0 &&
    percentValue() <= 100 &&
    (actualStart() === '' || isPlausibleDate(actualStart())) &&
    (actualFinish() === '' || (isPlausibleDate(actualFinish()) && actualStart() !== '' && actualFinish() >= actualStart()));

  /** What the form says: null while a value is missing, undefined when the task has no output. */
  const production = createMemo((): StepProduction | null | undefined => {
    const kind = measure();
    if (kind === '') return undefined;
    const [q, r, c] = [Number(quantity()), Number(rate()), Number(crews())];
    return q >= 0 && r > 0 && c > 0 
      ? { measure: kind, rate_per_day: r, crews: c, quantity: q, ...(crewId() ? { crew_id: crewId() } : {}) }
      : null;
  });
  const calculatedDays = () => {
    const p = production();
    return p ? durationFromQuantity(p) : null;
  };
  const durationHeld = () => actualStart() !== '' || durationDays() === 0;

  const [requestId, setRequestId] = createSignal<string | null>(null);
  const answer = createMemo(() => (requestId() !== null && props.measured?.requestId === requestId() ? props.measured : null));
  const measuring = () => answer()?.status === 'measuring';
  const bindingTouched = () =>
    setId() !== (initial.selection_set_id ?? '') ||
    ifcClasses() !== initialClasses ||
    storey() !== (initial.storey ?? '') ||
    pset() !== initialPset;
  const tally = createMemo(() => {
    const kind = measure();
    const found = answer()?.steps[initial.id];
    // Elements linked or unlinked since then are not in it.
    return kind !== '' && found?.binding === stepBindingKey(live()) ? found.quantities[kind] : undefined;
  });
  createEffect(
    on(tally, (found) => {
      if (found && found.counted > 0) setQuantity(String(found.value));
    })
  );
  const measureBlocked = () =>
    isNew || bindingTouched()
      ? t('gantt.production.saveFirst')
      : props.matchCount === 0
        ? t('gantt.production.noElements')
        : '';
  const startMeasure = () => {
    const id = newMeasureId();
    setRequestId(id);
    props.onMeasure(id, initial.id);
  };
  const stopMeasure = () => {
    const id = untrack(requestId);
    if (id !== null && untrack(measuring)) props.onCancelMeasure(id);
  };
  onCleanup(stopMeasure);

  const percentValue = () => (percent().trim() === '' ? NaN : Math.round(Number(percent())));
  const draftStep = (): ScheduleStep => ({
    ...initial,
    percent_complete: undefined,
    actual_start: actualStart() || undefined,
    actual_finish: undefined
  });
  /** The percentage and the actual dates follow each other, so they never disagree. */
  const changePercent = (raw: string) => {
    setPercent(raw);
    const value = percentValue();
    if (!(value >= 0 && value <= 100)) return;
    const next = value === 0 ? undefined : withPercent(draftStep(), value, props.statusDate);
    setActualStart(next?.actual_start ?? '');
    setActualFinish(next?.actual_finish ?? '');
  };
  const changeActualStart = (date: string) => {
    setActualStart(date);
    if (date) return;
    setActualFinish('');
    setPercent('0');
  };
  const changeActualFinish = (date: string) => {
    setActualFinish(date);
    if (date) {
      if (!actualStart()) setActualStart(initial.start_date < date ? initial.start_date : date);
      setPercent('100');
    } else if (percentValue() === 100) {
      setPercent('99');
    }
  };

  /** Links and these constraints decide the start, so the start field has nothing to say. */
  const startIsDerived = () =>
    actualStart() !== '' || links().length > 0 || ['SNET', 'FNET', 'MSO', 'MFO'].includes(constraintType());
  /** A new constraint starts from the dates the task has now. */
  const chooseConstraint = (type: ConstraintType | '') => {
    const wasFinish = constraintType().startsWith('F') || constraintType() === 'MFO';
    const isFinish = type.startsWith('F') || type === 'MFO';
    if (type && (!constraintDate() || constraintType() === '' || wasFinish !== isFinish)) {
      const days = durationDays();
      const lastDay =
        days > 0 && isPlausibleDate(start())
          ? addDaysIso(addScheduleDays(start(), days, calendar()), -1)
          : start();
      setConstraintDate(isFinish ? lastDay : start());
    }
    setConstraintType(type);
  };

  const patchLink = (index: number, patch: Partial<StepDependency>) =>
    setLinks((list) => list.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  const selectedGuid = () => props.selectedElement?.globalId?.trim();
  const canLinkSelected = () =>
    isNew ? Boolean(selectedGuid()) : Boolean(props.selectedElement && props.onLinkSelected);
  const linkSelected = () => {
    const guid = selectedGuid();
    if (!isNew) props.onLinkSelected?.(initial.id);
    else if (guid) setNewGuids((list) => (list.includes(guid) ? list : [...list, guid]));
  };
  const unlink = (guid: string) => {
    if (isNew) setNewGuids((list) => list.filter((g) => g !== guid));
    else props.onUnlinkGuid?.(initial.id, guid);
  };

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    if (!valid()) return;
    const current = live();
    // A field the user did not touch keeps its current value, which the chart or the other window
    // may have changed since the form was opened.
    const keep = <T,>(draft: T, before: T, now: T): T => (Object.is(draft, before) ? now : draft);
    const linksTouched = JSON.stringify(links()) !== JSON.stringify(initialLinks);
    const nextLinks = linksTouched ? links() : normalizeStepLinks(current);
    const startDate = keep(start(), initial.start_date, current.start_date);
    const days = keep(durationDays(), initial.duration_days, current.duration_days);
    const classList = ifcClasses().split(/[,;]/).map((c) => c.trim()).filter(Boolean);
    const nextCalendarId = keep(calendarId(), initial.calendar_id ?? '', current.calendar_id ?? '') || undefined;
    const datesKept =
      !isNew &&
      startDate === current.start_date &&
      days === current.duration_days &&
      nextCalendarId === current.calendar_id;
    const parseOptNum = (raw: string, min = 0): number | undefined => {
      if (!raw.trim()) return undefined;
      const n = Number(raw.replace(',', '.'));
      return Number.isFinite(n) && n >= min ? n : undefined;
    };
    const builtInstall: StepInstallSpec = {
      ...(installMethod() !== 'auto' ? { method: installMethod() } : {}),
      ...(installManeuver() !== 'auto' ? { maneuver: installManeuver() } : {}),
      ...(installEquipmentId() ? { equipment_id: installEquipmentId() } : {}),
      ...(installTiltDir() !== 'auto' ? { tilt_direction: installTiltDir() } : {}),
      ...(parseOptNum(installApproachHeight()) !== undefined
        ? { approach_height_m: parseOptNum(installApproachHeight()) }
        : {}),
      ...(parseOptNum(installRotationDeg(), -180) !== undefined
        ? { rotation_deg: parseOptNum(installRotationDeg(), -180) }
        : {}),
      ...(parseOptNum(installWorkspaceMargin()) !== undefined
        ? { workspace_margin_m: parseOptNum(installWorkspaceMargin()) }
        : {})
    };
    const constraintTouched =
      constraintType() !== (initial.constraint?.type ?? '') ||
      (constraintType() !== '' && constraintDate() !== initial.constraint?.date);
    const type = constraintType();
    const nextConstraint = constraintTouched
      ? type
        ? { type, date: constraintDate() }
        : undefined
      : current.constraint;
    const progressTouched =
      percentValue() !== (initial.percent_complete ?? 0) ||
      actualStart() !== (initial.actual_start ?? '') ||
      actualFinish() !== (initial.actual_finish ?? '');
    const progress = progressTouched
      ? {
          percent_complete: actualStart() ? percentValue() : undefined,
          remaining_days: undefined,
          actual_start: actualStart() || undefined,
          actual_finish: actualFinish() || undefined
        }
      : remainingAfterResize(current, days);
    const draft = production() ?? undefined;
    const productionTouched =
      JSON.stringify([draft?.measure, draft?.quantity, draft?.rate_per_day, draft?.crews, draft?.crew_id]) !==
      JSON.stringify([
        initialProduction?.measure,
        initialProduction?.quantity,
        initialProduction?.rate_per_day,
        initialProduction?.crews,
        initialProduction?.crew_id
      ]);
    const nextProduction = productionTouched
      ? productionAfterResize(draft, days).production
      : days === current.duration_days
        ? current.production
        : productionAfterResize(current.production, days).production;
    const usedTouched = JSON.stringify(used()) !== JSON.stringify(initialUsed);
    const nextUsed: StepAssignment[] = used().map((a) => ({ resource_id: a.id, units: Number(a.units) }));
    const edited: ScheduleStep = {
      ...current,
      assignments: usedTouched ? (nextUsed.length > 0 ? nextUsed : undefined) : current.assignments,
      production: nextProduction,
      name: keep(name(), initial.name, current.name).trim(),
      phase: keep(phase(), initial.phase, current.phase).trim() || t('schedule4d.defaultPhase'),
      kind: keep(kind(), initial.kind, current.kind),
      start_date: startDate,
      duration_days: days,
      end_date: datesKept
        ? current.end_date
        : addScheduleDays(startDate, days, calendarOf(props.plan, { calendar_id: nextCalendarId })),
      calendar_id: nextCalendarId,
      // A start written by hand ends the delay of levelling.
      leveling: startDate === current.start_date ? current.leveling : undefined,
      constraint: nextConstraint,
      ...progress,
      deadline: keep(deadline(), initial.deadline ?? '', current.deadline ?? '') || undefined,
      station_advance:
        advance() === (initial.station_advance ?? 'forward') ? current.station_advance : advance(),
      color: color() === (initial.color ?? STEP_COLORS[0]) ? current.color : color(),
      notes: keep(notes(), initial.notes ?? '', current.notes ?? '').trim() || undefined,
      selection_set_id: keep(setId(), initial.selection_set_id ?? '', current.selection_set_id ?? '') || undefined,
      ifc_classes:
        ifcClasses() === initialClasses ? current.ifc_classes : classList.length > 0 ? classList : undefined,
      storey: keep(storey(), initial.storey ?? '', current.storey ?? '').trim() || undefined,
      pset_filter:
        pset() === initialPset ? current.pset_filter : parsePsetFilter(pset(), initial.pset_filter?.pset),
      ifc_guids: [...guids()],
      install: mergeInstall(current.install, builtInstall)
    };
    // A resource may have been deleted while the form was open.
    const next = withKnownResources(edited, knows);
    props.onSave(linksTouched || isNew ? withStepLinks(next, nextLinks) : next);
  };

  return (
    <form
      class={styles.editor}
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        props.onCancel();
      }}
      aria-label={isNew ? t('gantt.newStepTitle') : t('gantt.editStepTitle')}
      data-testid="gantt-task-editor"
    >
      <div class={styles.editorHeader}>
        <span>{isNew ? t('gantt.newStepTitle') : t('gantt.editStepTitle')}</span>
        <button
          type="button"
          class={styles.iconBtn}
          title={t('schedule4d.cancelBtn')}
          aria-label={t('schedule4d.cancelBtn')}
          onClick={() => props.onCancel()}
        >
          <X size={14} />
        </button>
      </div>

      <div class={styles.editorBody}>
        <label class={styles.field}>
          <span>{t('schedule4d.stepNameLabel')}</span>
          <input
            class="input"
            required
            ref={(el) => queueMicrotask(() => el.focus())}
            value={name()}
            placeholder={t('schedule4d.stepNamePlaceholder')}
            data-testid="gantt-editor-name"
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <div class={styles.fieldGrid}>
          <label class={styles.field}>
            <span>{t('schedule4d.stepPhaseLabel')}</span>
            <input
              class="input"
              list={`${uid}-phases`}
              value={phase()}
              placeholder={t('schedule4d.stepPhasePlaceholder')}
              onInput={(e) => setPhase(e.currentTarget.value)}
            />
            <datalist id={`${uid}-phases`}>
              <For each={phases()}>{(value) => <option value={value} />}</For>
            </datalist>
          </label>
          <label class={styles.field}>
            <span>{t('schedule4d.stepKindLabel')}</span>
            <select class="select" value={kind()} onChange={(e) => setKind(e.currentTarget.value as StepKind)}>
              <option value="construct">{t('schedule4d.kindConstruct')}</option>
              <option value="demolish">{t('schedule4d.kindDemolish')}</option>
              <option value="temporary">{t('schedule4d.kindTemporary')}</option>
            </select>
          </label>
          <label class={styles.field}>
            <span>{t('schedule4d.stepStartLabel')}</span>
            <input
              type="date"
              class="input"
              min="1900-01-01"
              max="2200-12-31"
              disabled={startIsDerived()}
              value={start()}
              onInput={(e) => setStart(e.currentTarget.value)}
            />
          </label>
          <label class={styles.field}>
            <span>
              {durationDays() === 0 ? t('gantt.milestoneLabel') : t('schedule4d.stepDurationLabel')}
            </span>
            <input
              type="number"
              min={0}
              step={1}
              class="input"
              value={duration()}
              data-testid="gantt-editor-duration"
              onInput={(e) => setDuration(e.currentTarget.value)}
            />
          </label>
          <Show when={(props.plan.calendars?.length ?? 0) > 0}>
            <label class={styles.field}>
              <span>{t('gantt.calendarLabel')}</span>
              <select
                class="select"
                value={calendarId()}
                data-testid="gantt-editor-calendar"
                onChange={(e) => setCalendarId(e.currentTarget.value)}
              >
                <option value="">{t('planning.calendars.project')}</option>
                <For each={props.plan.calendars}>
                  {(c) => (
                    <option value={c.id} selected={c.id === calendarId()}>
                      {c.name}
                    </option>
                  )}
                </For>
              </select>
            </label>
          </Show>
          <label class={styles.field}>
            <span>{t('gantt.colorLabel')}</span>
            <input
              type="color"
              class={styles.colorInput}
              value={color()}
              onInput={(e) => setColor(e.currentTarget.value)}
            />
          </label>
        </div>

        <fieldset class={styles.fieldset} data-testid="gantt-editor-production">
          <legend>{t('gantt.production.heading')}</legend>
          <label class={styles.field}>
            <span>{t('gantt.production.measureLabel')}</span>
            <select
              class="select"
              value={measure()}
              data-testid="gantt-editor-measure"
              onChange={(e) => {
                const value = e.currentTarget.value;
                // The number was in other units.
                setQuantity('');
                setMeasure(isProductionMeasure(value) ? value : '');
              }}
            >
              <option value="">{t('gantt.production.none')}</option>
              <For each={PRODUCTION_MEASURES}>{(id) => <option value={id}>{measureLabel(id)}</option>}</For>
            </select>
          </label>
          <Show when={measure() || undefined}>
            {(kind) => (
              <>
                <div class={styles.fieldGrid}>
                  <label class={styles.field}>
                    <span>{t('gantt.production.quantityLabel', { unit: measureUnit(kind()) })}</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      class="input"
                      value={quantity()}
                      data-testid="gantt-editor-quantity"
                      onInput={(e) => setQuantity(e.currentTarget.value)}
                    />
                  </label>
                  <label class={styles.field}>
                    <span>{t('gantt.production.rateLabel', { unit: measureUnit(kind()) })}</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      required
                      class="input"
                      value={rate()}
                      data-testid="gantt-editor-rate"
                      onInput={(e) => setRate(e.currentTarget.value)}
                    />
                  </label>
                  <label class={styles.field}>
                    <span>{t('gantt.production.crewsLabel')}</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      required
                      class="input"
                      value={crews()}
                      data-testid="gantt-editor-crews"
                      onInput={(e) => setCrews(e.currentTarget.value)}
                    />
                  </label>
                  <Show when={resources().length > 0}>
                    <label class={styles.field} title={t('planning.resources.crewTitle')}>
                      <span>{t('planning.resources.crew')}</span>
                      <select
                        class="select"
                        value={crewId()}
                        data-testid="gantt-editor-crew"
                        onChange={(e) => setCrewId(e.currentTarget.value)}
                      >
                        <option value="">{t('planning.resources.noCrew')}</option>
                        <For each={resources().filter((r) => r.kind === 'crew' || r.id === crewId())}>
                          {(r) => (
                            <option value={r.id} selected={r.id === crewId()}>
                              {r.name}
                            </option>
                          )}
                        </For>
                      </select>
                    </label>
                  </Show>
                </div>
                <Show
                  when={!measuring()}
                  fallback={
                    <div class={styles.guidHeader}>
                      <span role="status">
                        {t('gantt.production.measuring', { done: answer()?.done ?? 0, total: answer()?.total ?? 0 })}
                      </span>
                      <button type="button" class="btn btn-secondary btn-xs" onClick={stopMeasure}>
                        {t('schedule4d.cancelBtn')}
                      </button>
                    </div>
                  }
                >
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    disabled={measureBlocked() !== ''}
                    data-testid="gantt-editor-measure-btn"
                    onClick={startMeasure}
                  >
                    {t('gantt.production.measureBtn')}
                  </button>
                </Show>
                <Show when={measureBlocked()}>
                  <div class={styles.hint}>{measureBlocked()}</div>
                </Show>
                <Show when={answer()?.status === 'failed'}>
                  <div class={styles.productionWarning} role="alert">
                    <AlertTriangle size={12} />
                    <span>{t('gantt.production.failed', { message: answer()?.message ?? '' })}</span>
                  </div>
                </Show>
                <Show when={tally()}>
                  {(found) => (
                    <div role="status">
                      <Show
                        when={found().counted > 0}
                        fallback={
                          <div class={styles.productionWarning}>
                            <AlertTriangle size={12} />
                            <span>{t('gantt.production.nothingUsable')}</span>
                          </div>
                        }
                      >
                        <For each={quantityWarnings(found())}>
                          {(text) => (
                            <div class={styles.productionWarning}>
                              <AlertTriangle size={12} />
                              <span>{text}</span>
                            </div>
                          )}
                        </For>
                      </Show>
                    </div>
                  )}
                </Show>
                <Show when={calculatedDays()}>
                  {(days) => (
                    <div class={styles.guidHeader}>
                      <span data-testid="gantt-editor-calculated">
                        {t('gantt.production.result', {
                          quantity: quantityText(Number(quantity()), kind()),
                          rate: formatNumber(Number(rate())),
                          crews: formatNumber(Number(crews())),
                          count: days()
                        })}
                      </span>
                      <Show when={!durationHeld() && days() !== durationDays()}>
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          data-testid="gantt-editor-use-days"
                          onClick={() => setDuration(String(days()))}
                        >
                          {t('gantt.production.useBtn', { count: days() })}
                        </button>
                      </Show>
                    </div>
                  )}
                </Show>
                <Show when={durationHeld()}>
                  <div class={styles.hint}>{t('gantt.production.heldHint')}</div>
                </Show>
              </>
            )}
          </Show>
        </fieldset>

        <Show when={resources().length > 0}>
          <fieldset class={styles.fieldset} data-testid="gantt-editor-resources">
            <legend>{t('planning.resources.title')}</legend>
            {/* Index keeps each row's inputs mounted while it is edited. */}
            <Index each={used()}>
              {(item, index) => (
                <div class={styles.assignmentRow} data-testid="gantt-editor-assignment">
                  <select
                    class="select"
                    value={item().id}
                    aria-label={t('planning.resources.one')}
                    onChange={(e) => patchUsed(index, { id: e.currentTarget.value })}
                  >
                    <For each={resources().filter((r) => r.id === item().id || !used().some((a) => a.id === r.id))}>
                      {(r) => (
                        <option value={r.id} selected={r.id === item().id}>
                          {r.name}
                        </option>
                      )}
                    </For>
                  </select>
                  <input
                    type="number"
                    class="input"
                    min={0}
                    step="any"
                    value={item().units}
                    aria-label={t('planning.resources.used')}
                    title={t('planning.resources.used')}
                    aria-invalid={!((parseUnits(item().units) ?? 0) > 0)}
                    onInput={(e) => patchUsed(index, { units: e.currentTarget.value })}
                  />
                  <button
                    type="button"
                    class={styles.iconBtn}
                    title={t('planning.resources.removeUse')}
                    aria-label={t('planning.resources.removeUse')}
                    onClick={() => setUsed((list) => list.filter((_, i) => i !== index))}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </Index>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              disabled={!unusedResource()}
              data-testid="gantt-editor-add-resource"
              onClick={() => {
                const resource = unusedResource();
                if (resource) setUsed((list) => [...list, { id: resource.id, units: '1' }]);
              }}
            >
              <Plus size={12} />
              <span>{t('planning.resources.addUse')}</span>
            </button>
          </fieldset>
        </Show>

        <fieldset class={styles.fieldset}>
          <legend>{t('gantt.dependenciesHeading')}</legend>
          <Show when={links().length === 0}>
            <div class={styles.hint}>{t('schedule4d.stepPredNone')}</div>
          </Show>
          {/* Index keeps each row's inputs mounted while its link is edited. */}
          <Index each={links()}>
            {(link, index) => (
              <div class={styles.linkRow} data-testid="gantt-editor-link">
                <select
                  class="select"
                  value={link().pred_id}
                  aria-label={t('gantt.dependenciesHeading')}
                  onChange={(e) => patchLink(index, { pred_id: e.currentTarget.value })}
                >
                  <Show when={!candidates().some((s) => s.id === link().pred_id)}>
                    <option value={link().pred_id}>{link().pred_id}</option>
                  </Show>
                  <For each={candidates()}>
                    {(s) => (
                      <option value={s.id} selected={s.id === link().pred_id}>
                        {s.name}
                      </option>
                    )}
                  </For>
                </select>
                <select
                  class="select"
                  value={link().type}
                  aria-label={t('gantt.linkEditorTitle')}
                  onChange={(e) => patchLink(index, { type: e.currentTarget.value as LinkType })}
                >
                  <For each={LINK_TYPES}>{(type) => <option value={type}>{linkTypeLabel(type)}</option>}</For>
                </select>
                <input
                  type="number"
                  step={1}
                  class="input"
                  value={link().lag_days}
                  aria-label={t('schedule4d.stepLagLabel')}
                  title={t('schedule4d.stepLagLabel')}
                  onChange={(e) => patchLink(index, { lag_days: Math.round(Number(e.currentTarget.value) || 0) })}
                />
                <button
                  type="button"
                  class={styles.iconBtn}
                  title={t('gantt.removeLinkTitle')}
                  aria-label={t('gantt.removeLinkTitle')}
                  onClick={() => setLinks((list) => list.filter((_, i) => i !== index))}
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </Index>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={!nextCandidate()}
            data-testid="gantt-editor-add-link"
            onClick={() => {
              const pred = nextCandidate();
              if (pred) setLinks((list) => [...list, { pred_id: pred.id, type: 'FS', lag_days: 0 }]);
            }}
          >
            <Plus size={12} />
            <span>{t('gantt.addLinkBtn')}</span>
          </button>
        </fieldset>

        <fieldset class={styles.fieldset}>
          <legend>{t('gantt.progressHeading')}</legend>
          <div class={styles.fieldGrid}>
            <label class={styles.field}>
              <span>{t('gantt.percentLabel')}</span>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                class="input"
                value={percent()}
                data-testid="gantt-editor-percent"
                onInput={(e) => changePercent(e.currentTarget.value)}
              />
            </label>
            <label class={styles.field}>
              <span>{t('gantt.actualStartLabel')}</span>
              <input
                type="date"
                class="input"
                min="1900-01-01"
                max="2200-12-31"
                value={actualStart()}
                data-testid="gantt-editor-actual-start"
                onChange={(e) => changeActualStart(e.currentTarget.value)}
              />
            </label>
            <label class={styles.field}>
              <span>{t('gantt.actualFinishLabel')}</span>
              <input
                type="date"
                class="input"
                min={actualStart() || '1900-01-01'}
                max="2200-12-31"
                value={actualFinish()}
                data-testid="gantt-editor-actual-finish"
                onChange={(e) => changeActualFinish(e.currentTarget.value)}
              />
            </label>
          </div>
        </fieldset>

        <fieldset class={styles.fieldset}>
          <legend>{t('gantt.constraintHeading')}</legend>
          <div class={styles.fieldGrid}>
            <label class={styles.field}>
              <span>{t('gantt.constraintLabel')}</span>
              <select
                class="select"
                value={constraintType()}
                data-testid="gantt-editor-constraint"
                onChange={(e) => chooseConstraint(e.currentTarget.value as ConstraintType | '')}
              >
                <option value="">{t('gantt.constraintNone')}</option>
                <For each={CONSTRAINT_TYPES}>
                  {(type) => <option value={type}>{constraintLabel(type)}</option>}
                </For>
              </select>
            </label>
            <label class={styles.field}>
              <span>{t('gantt.constraintDateLabel')}</span>
              <input
                type="date"
                class="input"
                min="1900-01-01"
                max="2200-12-31"
                disabled={constraintType() === ''}
                value={constraintType() === '' ? '' : constraintDate()}
                data-testid="gantt-editor-constraint-date"
                onInput={(e) => setConstraintDate(e.currentTarget.value)}
              />
            </label>
            <label class={styles.field}>
              <span>{t('gantt.deadlineLabel')}</span>
              <input
                type="date"
                class="input"
                min="1900-01-01"
                max="2200-12-31"
                value={deadline()}
                data-testid="gantt-editor-deadline"
                onInput={(e) => setDeadline(e.currentTarget.value)}
              />
            </label>
            <label class={styles.field} title={t('gantt.advanceTitle')}>
              <span>{t('gantt.advanceLabel')}</span>
              <select
                class="select"
                value={advance()}
                data-testid="gantt-editor-advance"
                onChange={(e) => setAdvance(e.currentTarget.value as StationAdvance)}
              >
                <For each={STATION_ADVANCES}>{(id) => <option value={id}>{advanceLabel(id)}</option>}</For>
              </select>
            </label>
          </div>
          <div class={styles.hint}>{t('gantt.constraintHint')}</div>
        </fieldset>

        <fieldset class={styles.fieldset}>
          <legend>{t('gantt.colElements')}</legend>
          <label class={styles.field}>
            <span>{t('schedule4d.stepBindSetLabel')}</span>
            <select class="select" value={setId()} onChange={(e) => setSetId(e.currentTarget.value)}>
              <option value="">{t('schedule4d.stepBindSetNone')}</option>
              <Show when={setId() && !props.modelSummary.selectionSets.some((s) => s.id === setId())}>
                <option value={setId()}>{setId()}</option>
              </Show>
              <For each={props.modelSummary.selectionSets}>
                {(s) => (
                  <option value={s.id} selected={s.id === setId()}>
                    {s.name}
                  </option>
                )}
              </For>
            </select>
          </label>
          <div class={styles.fieldGrid}>
            <label class={styles.field}>
              <span>{t('schedule4d.stepBindClassLabel')}</span>
              <input
                class="input"
                list={`${uid}-classes`}
                value={ifcClasses()}
                placeholder={t('schedule4d.stepBindClassPlaceholder')}
                onInput={(e) => setIfcClasses(e.currentTarget.value)}
              />
              <datalist id={`${uid}-classes`}>
                <For each={props.modelSummary.classes}>{(value) => <option value={value} />}</For>
              </datalist>
            </label>
            <label class={styles.field}>
              <span>{t('gantt.storeyLabel')}</span>
              <input
                class="input"
                list={`${uid}-storeys`}
                value={storey()}
                placeholder={t('gantt.storeyPlaceholder')}
                onInput={(e) => setStorey(e.currentTarget.value)}
              />
              <datalist id={`${uid}-storeys`}>
                <For each={props.modelSummary.storeys}>{(value) => <option value={value} />}</For>
              </datalist>
            </label>
          </div>
          <label class={styles.field}>
            <span>{t('schedule4d.stepBindPsetLabel')}</span>
            <input
              class="input"
              value={pset()}
              placeholder={t('schedule4d.stepBindPsetPlaceholder')}
              onInput={(e) => setPset(e.currentTarget.value)}
            />
          </label>

          <div class={styles.guidHeader}>
            <span>{t('gantt.linkedGuidsLabel', { count: guids().length })}</span>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              disabled={!canLinkSelected()}
              title={canLinkSelected() ? t('gantt.linkSelectedTitle') : t('gantt.noSelectionHint')}
              data-testid="gantt-editor-link-selected"
              onClick={linkSelected}
            >
              <Link2 size={12} />
              <span>{t('gantt.linkSelectedBtn')}</span>
            </button>
          </div>
          <Show when={guids().length > 0} fallback={<div class={styles.hint}>{t('gantt.noLinkedElements')}</div>}>
            <ul class={styles.guidList}>
              <For each={guids()}>
                {(guid) => (
                  <li>
                    <span>{guid}</span>
                    <button
                      type="button"
                      class={styles.iconBtn}
                      title={t('gantt.unlinkGuidTitle')}
                      aria-label={`${t('gantt.unlinkGuidTitle')}: ${guid}`}
                      onClick={() => unlink(guid)}
                    >
                      <Unlink2 size={12} />
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </fieldset>

        <fieldset class={styles.fieldset}>
          <legend>{t('constructability.stepInstallHeading')}</legend>
          <div class={styles.fieldGrid}>
            <label class={styles.field}>
              <span>{t('constructability.stepMethodLabel')}</span>
              <select
                class="select"
                value={installMethod()}
                onChange={(e) => setInstallMethod(e.currentTarget.value as ConstructionMethod)}
              >
                <option value="auto">{t('constructability.methodAuto')}</option>
                <option value="precast">{t('constructability.methodPrecast')}</option>
                <option value="cast-in-situ">{t('constructability.methodCastInSitu')}</option>
              </select>
            </label>
            <label class={styles.field}>
              <span>{t('constructability.stepManeuverLabel')}</span>
              <select
                class="select"
                value={installManeuver()}
                onChange={(e) => setInstallManeuver(e.currentTarget.value as InstallManeuverKind)}
              >
                <option value="auto">{t('constructability.maneuverAuto')}</option>
                <option value="vertical-drop">{t('constructability.maneuverVerticalDrop')}</option>
                <option value="tilt-up">{t('constructability.maneuverTiltUp')}</option>
                <option value="swing-in">{t('constructability.maneuverSwingIn')}</option>
                <option value="horizontal-slide">{t('constructability.maneuverHorizontalSlide')}</option>
                <option value="pour-in-place">{t('constructability.maneuverPourInPlace')}</option>
              </select>
            </label>
            <label class={styles.field}>
              <span>{t('constructability.stepEquipmentLabel')}</span>
              <select
                class="select"
                value={installEquipmentId()}
                onChange={(e) => setInstallEquipmentId(e.currentTarget.value)}
              >
                <option value="">{t('constructability.equipmentAutoNearest')}</option>
                <Show
                  when={
                    installEquipmentId() && !(props.equipment ?? []).some((eq) => eq.id === installEquipmentId())
                  }
                >
                  <option value={installEquipmentId()}>{installEquipmentId()}</option>
                </Show>
                <For each={props.equipment ?? []}>
                  {(eq) => (
                    <option value={eq.id} selected={eq.id === installEquipmentId()}>
                      {eq.name}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <label class={styles.field}>
              <span>{t('constructability.stepTiltDirLabel')}</span>
              <select
                class="select"
                value={installTiltDir()}
                onChange={(e) => setInstallTiltDir(e.currentTarget.value as TiltDirection)}
              >
                <option value="auto">{t('constructability.tiltAuto')}</option>
                <option value="+x">{t('constructability.tiltPosX')}</option>
                <option value="-x">{t('constructability.tiltNegX')}</option>
                <option value="+y">{t('constructability.tiltPosY')}</option>
                <option value="-y">{t('constructability.tiltNegY')}</option>
              </select>
            </label>
            <label class={styles.field}>
              <span>{t('constructability.stepApproachHeightLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.5}
                class="input"
                value={installApproachHeight()}
                placeholder="4.0"
                onInput={(e) => setInstallApproachHeight(e.currentTarget.value)}
              />
            </label>
            <label class={styles.field}>
              <span>{t('constructability.stepRotationDegLabel')}</span>
              <input
                type="number"
                min={-180}
                max={180}
                step="any"
                class="input"
                value={installRotationDeg()}
                placeholder="90"
                onInput={(e) => setInstallRotationDeg(e.currentTarget.value)}
              />
            </label>
            <label class={styles.field}>
              <span>{t('constructability.stepWorkspaceMarginLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.25}
                class="input"
                value={installWorkspaceMargin()}
                placeholder="1.0"
                onInput={(e) => setInstallWorkspaceMargin(e.currentTarget.value)}
              />
            </label>
          </div>
        </fieldset>

        <label class={styles.field}>
          <span>{t('gantt.notesLabel')}</span>
          <textarea
            class="input"
            rows={3}
            value={notes()}
            placeholder={t('gantt.notesPlaceholder')}
            onInput={(e) => setNotes(e.currentTarget.value)}
          />
        </label>
      </div>

      <div class={styles.editorActions}>
        <button type="submit" class="btn btn-primary btn-xs" disabled={!valid()} data-testid="gantt-editor-save">
          {t('schedule4d.saveStepBtn')}
        </button>
        <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onCancel()}>
          {t('schedule4d.cancelBtn')}
        </button>
        <Show when={!isNew && props.onDelete}>
          <button
            type="button"
            class={`btn btn-secondary btn-xs ${styles.deleteBtn}`}
            title={t('schedule4d.deleteStepTitle')}
            aria-label={t('schedule4d.deleteStepTitle')}
            data-testid="gantt-editor-delete"
            onClick={() => props.onDelete?.(initial.id)}
          >
            <Trash2 size={12} />
          </button>
        </Show>
      </div>
    </form>
  );
};
