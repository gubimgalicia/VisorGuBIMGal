import { createSignal, createUniqueId, For, Match, Show, Switch, type Component } from 'solid-js';
import type { NamedCalendar, PlanResource, ProductionMeasure, StationAdvance, StepKind } from '../../../domain/schedule4d/types';
import { PRODUCTION_MEASURES, STATION_ADVANCES, STEP_COLORS } from '../../../domain/schedule4d/types';
import { t } from '../../i18n';
import { Copy, Link2, Trash2, X } from '../icons';
import styles from './GanttChart.module.css';
import type { BulkChange } from './ganttBulk';
import { advanceLabel } from './GanttTimeline';
import { measureLabel, measureUnit } from './production';
import { parseUnits } from './ResourcesPanel';

type BulkField = BulkChange['field'];
const FIELDS: readonly BulkField[] = ['duration', 'percent', 'phase', 'kind', 'color', 'calendar', 'resource', 'advance', 'production'];
const KINDS: readonly StepKind[] = ['construct', 'demolish', 'temporary'];

function fieldLabel(field: BulkField): string {
  switch (field) {
    case 'duration':
      return t('schedule4d.stepDurationLabel');
    case 'percent':
      return t('gantt.percentLabel');
    case 'phase':
      return t('schedule4d.stepPhaseLabel');
    case 'kind':
      return t('schedule4d.stepKindLabel');
    case 'calendar':
      return t('gantt.calendarLabel');
    case 'resource':
      return t('planning.resources.one');
    case 'advance':
      return t('gantt.advanceLabel');
    case 'production':
      return t('gantt.production.bulkField');
    default:
      return t('gantt.bulkColor');
  }
}

function kindLabel(kind: StepKind): string {
  if (kind === 'demolish') return t('schedule4d.kindDemolish');
  return kind === 'temporary' ? t('schedule4d.kindTemporary') : t('schedule4d.kindConstruct');
}

export interface GanttBulkBarProps {
  count: number;
  /** Result of the last action, when it needs saying. */
  notice: string;
  phases: readonly string[];
  calendars: readonly NamedCalendar[];
  resources: readonly PlanResource[];
  onMove: (days: number) => void;
  onChange: (change: BulkChange) => void;
  onLink: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClear: () => void;
}

/** Actions for the selected tasks. It sits under the chart, so selecting never moves the rows. */
export const GanttBulkBar: Component<GanttBulkBarProps> = (props) => {
  const listId = createUniqueId();
  const [days, setDays] = createSignal('1');
  const [chosenField, setField] = createSignal<BulkField>('duration');
  const [number, setNumber] = createSignal('');
  const [phase, setPhase] = createSignal('');
  const [kind, setKind] = createSignal<StepKind>('construct');
  const [color, setColor] = createSignal(STEP_COLORS[0]);
  const [advance, setAdvance] = createSignal<StationAdvance>('fixed');
  const [calendar, setCalendar] = createSignal('');
  const fields = () =>
    FIELDS.filter(
      (id) => (id !== 'calendar' || props.calendars.length > 0) && (id !== 'resource' || props.resources.length > 0)
    );
  // The last calendar or resource may be deleted while its field is chosen.
  const field = () => (fields().includes(chosenField()) ? chosenField() : fields()[0]);
  const [resource, setResource] = createSignal('');
  const resourceId = () => (props.resources.find((r) => r.id === resource()) ?? props.resources[0])?.id;
  const [units, setUnits] = createSignal('1');
  // The calendar may be deleted while the bar is open.
  const calendarId = () => (props.calendars.some((c) => c.id === calendar()) ? calendar() : '');
  const [measure, setMeasure] = createSignal<ProductionMeasure>('volume');
  const [rate, setRate] = createSignal('');
  const [crews, setCrews] = createSignal('1');

  const parse = (raw: string) => (raw.trim() === '' ? NaN : Math.round(Number(raw)));
  const canMove = () => Number.isFinite(parse(days())) && parse(days()) !== 0;
  const change = (): BulkChange | null => {
    const which = field();
    if (which === 'phase') return phase().trim() ? { field: which, value: phase() } : null;
    if (which === 'kind') return { field: which, value: kind() };
    if (which === 'advance') return { field: which, value: advance() };
    if (which === 'calendar') return { field: which, value: calendarId() };
    if (which === 'resource') {
      const [id, value] = [resourceId(), parseUnits(units())];
      return id && value !== null ? { field: which, value: { resource_id: id, units: value } } : null;
    }
    if (which === 'color') return { field: which, value: color() };
    if (which === 'production') {
      const value = { measure: measure(), rate_per_day: Number(rate()), crews: Number(crews()) };
      return value.rate_per_day > 0 && value.crews > 0 ? { field: which, value } : null;
    }
    const value = parse(number());
    return value >= 0 && (which === 'duration' || value <= 100) ? { field: which, value } : null;
  };

  return (
    <div class={styles.bulkBar} role="group" aria-label={t('gantt.bulkLabel')} data-testid="gantt-bulk-bar">
      <strong data-testid="gantt-bulk-count">{t('gantt.bulkCount', { count: props.count })}</strong>
      <form
        class={styles.group}
        onSubmit={(e) => {
          e.preventDefault();
          if (canMove()) props.onMove(parse(days()));
        }}
      >
        <label class={styles.option} title={t('gantt.bulkMoveTitle')}>
          <span>{t('gantt.bulkMove')}</span>
          <input
            type="number"
            step={1}
            class="input"
            value={days()}
            data-testid="gantt-bulk-days"
            onInput={(e) => setDays(e.currentTarget.value)}
          />
        </label>
        <button type="submit" class="btn btn-secondary btn-xs" disabled={!canMove()} data-testid="gantt-bulk-move">
          {t('gantt.bulkMoveBtn')}
        </button>
      </form>
      <form
        class={styles.group}
        onSubmit={(e) => {
          e.preventDefault();
          const next = change();
          if (next) props.onChange(next);
        }}
      >
        <select
          class="select"
          aria-label={t('gantt.bulkField')}
          value={field()}
          data-testid="gantt-bulk-field"
          onChange={(e) => setField(e.currentTarget.value as BulkField)}
        >
          <For each={fields()}>
            {(id) => (
              <option value={id} selected={id === field()}>
                {fieldLabel(id)}
              </option>
            )}
          </For>
        </select>
        <Switch>
          <Match when={field() === 'duration' || field() === 'percent'}>
            <input
              type="number"
              class="input"
              min={0}
              max={field() === 'percent' ? 100 : undefined}
              step={1}
              aria-label={fieldLabel(field())}
              value={number()}
              data-testid="gantt-bulk-value"
              onInput={(e) => setNumber(e.currentTarget.value)}
            />
          </Match>
          <Match when={field() === 'phase'}>
            <input
              class={`input ${styles.bulkPhase}`}
              list={listId}
              aria-label={fieldLabel(field())}
              placeholder={t('schedule4d.stepPhasePlaceholder')}
              value={phase()}
              data-testid="gantt-bulk-value"
              onInput={(e) => setPhase(e.currentTarget.value)}
            />
            <datalist id={listId}>
              <For each={props.phases}>{(name) => <option value={name} />}</For>
            </datalist>
          </Match>
          <Match when={field() === 'kind'}>
            <select
              class="select"
              aria-label={fieldLabel(field())}
              value={kind()}
              data-testid="gantt-bulk-value"
              onChange={(e) => setKind(e.currentTarget.value as StepKind)}
            >
              <For each={KINDS}>{(id) => <option value={id}>{kindLabel(id)}</option>}</For>
            </select>
          </Match>
          <Match when={field() === 'advance'}>
            <select
              class="select"
              aria-label={fieldLabel(field())}
              value={advance()}
              data-testid="gantt-bulk-value"
              onChange={(e) => setAdvance(e.currentTarget.value as StationAdvance)}
            >
              <For each={STATION_ADVANCES}>{(id) => <option value={id}>{advanceLabel(id)}</option>}</For>
            </select>
          </Match>
          <Match when={field() === 'calendar'}>
            <select
              class="select"
              aria-label={fieldLabel(field())}
              value={calendarId()}
              data-testid="gantt-bulk-value"
              onChange={(e) => setCalendar(e.currentTarget.value)}
            >
              <option value="">{t('planning.calendars.project')}</option>
              {/* `selected`: a change of the plan makes the options again. */}
              <For each={props.calendars}>
                {(c) => (
                  <option value={c.id} selected={c.id === calendarId()}>
                    {c.name}
                  </option>
                )}
              </For>
            </select>
          </Match>
          <Match when={field() === 'resource'}>
            <select
              class="select"
              aria-label={fieldLabel(field())}
              value={resourceId()}
              data-testid="gantt-bulk-value"
              onChange={(e) => setResource(e.currentTarget.value)}
            >
              {/* `selected`: a change of the plan makes the options again. */}
              <For each={props.resources}>
                {(r) => (
                  <option value={r.id} selected={r.id === resourceId()}>
                    {r.name}
                  </option>
                )}
              </For>
            </select>
            <label class={styles.option} title={t('planning.resources.bulkTitle')}>
              <span>{t('planning.resources.used')}</span>
              <input
                type="number"
                class="input"
                min={0}
                step="any"
                value={units()}
                data-testid="gantt-bulk-units"
                onInput={(e) => setUnits(e.currentTarget.value)}
              />
            </label>
          </Match>
          <Match when={field() === 'production'}>
            <select
              class="select"
              aria-label={t('gantt.production.measureLabel')}
              value={measure()}
              data-testid="gantt-bulk-measure"
              onChange={(e) => setMeasure(e.currentTarget.value as ProductionMeasure)}
            >
              <For each={PRODUCTION_MEASURES}>{(id) => <option value={id}>{measureLabel(id)}</option>}</For>
            </select>
            <label class={styles.option}>
              <span>{t('gantt.production.rateLabel', { unit: measureUnit(measure()) })}</span>
              <input
                type="number"
                class="input"
                min={0}
                step="any"
                value={rate()}
                data-testid="gantt-bulk-rate"
                onInput={(e) => setRate(e.currentTarget.value)}
              />
            </label>
            <label class={styles.option}>
              <span>{t('gantt.production.crewsLabel')}</span>
              <input
                type="number"
                class="input"
                min={0}
                step="any"
                value={crews()}
                data-testid="gantt-bulk-crews"
                onInput={(e) => setCrews(e.currentTarget.value)}
              />
            </label>
          </Match>
          <Match when={field() === 'color'}>
            <input
              type="color"
              aria-label={fieldLabel(field())}
              value={color()}
              data-testid="gantt-bulk-value"
              onInput={(e) => setColor(e.currentTarget.value)}
            />
          </Match>
        </Switch>
        <button type="submit" class="btn btn-secondary btn-xs" disabled={!change()} data-testid="gantt-bulk-apply">
          {t('gantt.bulkApply')}
        </button>
      </form>
      <div class={styles.group}>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          disabled={props.count < 2}
          title={t('gantt.bulkLinkTitle')}
          data-testid="gantt-bulk-link"
          onClick={() => props.onLink()}
        >
          <Link2 size={12} />
          <span>{t('gantt.bulkLink')}</span>
        </button>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          title={t('gantt.bulkDuplicateTitle')}
          data-testid="gantt-bulk-duplicate"
          onClick={() => props.onDuplicate()}
        >
          <Copy size={12} />
          <span>{t('gantt.bulkDuplicate')}</span>
        </button>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          data-testid="gantt-bulk-delete"
          onClick={() => props.onDelete()}
        >
          <Trash2 size={12} />
          <span>{t('gantt.bulkDelete')}</span>
        </button>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="gantt-bulk-clear" onClick={() => props.onClear()}>
          <X size={12} />
          <span>{t('gantt.bulkClear')}</span>
        </button>
      </div>
      <span role="status" data-testid="gantt-bulk-notice">
        <Show when={props.notice}>{props.notice}</Show>
      </span>
    </div>
  );
};
