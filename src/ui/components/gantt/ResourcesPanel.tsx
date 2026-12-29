import { createSignal, For, Index, Show, type Component } from 'solid-js';
import { usesResource } from '../../../domain/schedule4d/resources';
import {
  RESOURCE_KINDS,
  type ConstructionSchedule,
  type PlanResource,
  type ResourceKind
} from '../../../domain/schedule4d/types';
import { formatDay, t } from '../../i18n';
import { AlertTriangle, Plus, Trash2, X } from '../icons';
import styles from './GanttChart.module.css';
import { isPlausibleDate } from './ganttLayout';

function kindLabel(kind: ResourceKind): string {
  return kind === 'crew' ? t('planning.resources.kindCrew') : t('planning.resources.kindMachine');
}

/** Units written in a field; null when they are not a number from 0 up. */
export function parseUnits(raw: string): number | null {
  const units = raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(units) && units >= 0 ? units : null;
}

/** Changes of the units available from a date on. */
const AvailabilityFields: Component<{
  resource: PlanResource;
  onChange: (availability: PlanResource['availability']) => void;
}> = (props) => {
  const [date, setDate] = createSignal('');
  const [units, setUnits] = createSignal('');
  const list = () => [...(props.resource.availability ?? [])].sort((a, b) => a.from_date.localeCompare(b.from_date));
  const save = (next: NonNullable<PlanResource['availability']>) => props.onChange(next.length > 0 ? next : undefined);
  const ready = () => isPlausibleDate(date()) && parseUnits(units()) !== null;

  return (
    <>
      <div class={styles.popoverHeader}>{t('planning.resources.availability')}</div>
      <ul class={styles.holidayList}>
        <For each={list()}>
          {(change) => (
            <li data-testid="gantt-resources-change">
              <span>{t('planning.resources.fromDate', { date: formatDay(change.from_date), units: change.units })}</span>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('planning.resources.removeChange')}
                aria-label={`${t('planning.resources.removeChange')}: ${formatDay(change.from_date)}`}
                onClick={() => save(list().filter((c) => c.from_date !== change.from_date))}
              >
                <X size={12} />
              </button>
            </li>
          )}
        </For>
      </ul>
      <form
        class={styles.assignmentRow}
        onSubmit={(e) => {
          e.preventDefault();
          const value = parseUnits(units());
          if (!ready() || value === null) return;
          save([...list().filter((c) => c.from_date !== date()), { from_date: date(), units: value }]);
          setDate('');
          setUnits('');
        }}
      >
        <input
          type="date"
          class="input"
          min="1900-01-01"
          max="2200-12-31"
          value={date()}
          aria-label={t('planning.resources.changeDate')}
          title={t('planning.resources.changeDate')}
          data-testid="gantt-resources-change-date"
          onInput={(e) => setDate(e.currentTarget.value)}
        />
        <input
          type="number"
          class="input"
          min={0}
          step="any"
          value={units()}
          aria-label={t('planning.resources.units')}
          title={t('planning.resources.units')}
          data-testid="gantt-resources-change-units"
          onInput={(e) => setUnits(e.currentTarget.value)}
        />
        <button
          type="submit"
          class="btn btn-secondary btn-icon"
          disabled={!ready()}
          title={t('planning.resources.addChange')}
          aria-label={t('planning.resources.addChange')}
          data-testid="gantt-resources-change-add"
        >
          <Plus size={12} />
        </button>
      </form>
    </>
  );
};

export interface ResourcesPanelProps {
  schedule: ConstructionSchedule;
  /** Resources that each task lacks (`overloadedSteps`). */
  overloaded: ReadonlyMap<string, readonly string[]>;
  /** The whole list. Tasks lose the resources that are no longer in it. */
  onResources: (resources: PlanResource[]) => void;
  onClose: () => void;
}

/** Crews and machines of the plan, and how many there are. */
export const ResourcesPanel: Component<ResourcesPanelProps> = (props) => {
  const [chosen, setChosen] = createSignal('');
  const [deleting, setDeleting] = createSignal(false);
  const list = () => props.schedule.resources ?? [];
  const current = () => list().find((r) => r.id === chosen());
  const uses = (id: string) => props.schedule.steps.filter((s) => usesResource(s, id)).length;
  const short = (id: string) => [...props.overloaded.values()].filter((ids) => ids.includes(id)).length;
  const choose = (id: string) => {
    setDeleting(false);
    setChosen(id);
  };
  const change = (patch: Partial<PlanResource>) =>
    props.onResources(list().map((r) => (r.id === chosen() ? { ...r, ...patch } : r)));
  const add = (kind: ResourceKind) => {
    let n = 1;
    while (list().some((r) => r.id === `R${n}`)) n++;
    let i = 1;
    const nameOf = () => `${kindLabel(kind)} ${i}`;
    while (list().some((r) => r.name === nameOf())) i++;
    props.onResources([...list(), { id: `R${n}`, name: nameOf(), kind, units: 1 }]);
    choose(`R${n}`);
  };
  const remove = () => {
    const id = chosen();
    choose('');
    props.onResources(list().filter((r) => r.id !== id));
  };

  return (
    <aside class={styles.editor} aria-label={t('planning.resources.title')} data-testid="gantt-resources-panel">
      <div class={styles.editorHeader}>
        <span>{t('planning.resources.title')}</span>
        <button
          type="button"
          class={styles.iconBtn}
          title={t('planning.resources.close')}
          aria-label={t('planning.resources.close')}
          onClick={() => props.onClose()}
        >
          <X size={14} />
        </button>
      </div>
      <div class={styles.editorBody}>
        <Show when={list().length === 0}>
          <div class={styles.hint}>{t('planning.resources.empty')}</div>
        </Show>
        <div class={styles.choiceList} role="group" aria-label={t('planning.resources.title')}>
          <Index each={list()}>
            {(resource) => (
              <button
                type="button"
                class={`btn btn-xs ${chosen() === resource().id ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={chosen() === resource().id}
                data-testid="gantt-resources-item"
                onClick={() => choose(resource().id)}
              >
                <span>{`${resource().name} (${resource().units})`}</span>
                <span>{t('planning.resources.uses', { count: uses(resource().id) })}</span>
                <Show when={short(resource().id) > 0}>
                  <AlertTriangle size={12} aria-hidden="true" />
                  <strong>{t('planning.resources.short', { count: short(resource().id) })}</strong>
                </Show>
              </button>
            )}
          </Index>
        </div>
        <div class={styles.group}>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="gantt-resources-add-crew"
            onClick={() => add('crew')}
          >
            <Plus size={12} />
            <span>{t('planning.resources.addCrew')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="gantt-resources-add-machine"
            onClick={() => add('machine')}
          >
            <Plus size={12} />
            <span>{t('planning.resources.addMachine')}</span>
          </button>
        </div>

        <Show when={current()}>
          {(resource) => (
            <fieldset class={styles.fieldset}>
              <legend>{resource().name}</legend>
              <label class={styles.field}>
                <span>{t('planning.resources.name')}</span>
                <input
                  class="input"
                  value={resource().name}
                  data-testid="gantt-resources-name"
                  onChange={(e) => {
                    const name = e.currentTarget.value.trim();
                    if (name && name !== resource().name) change({ name });
                    else e.currentTarget.value = resource().name;
                  }}
                />
              </label>
              <div class={styles.fieldGrid}>
                <label class={styles.field}>
                  <span>{t('planning.resources.kind')}</span>
                  <select
                    class="select"
                    value={resource().kind}
                    data-testid="gantt-resources-kind"
                    onChange={(e) => change({ kind: e.currentTarget.value as ResourceKind })}
                  >
                    <For each={RESOURCE_KINDS}>{(kind) => <option value={kind}>{kindLabel(kind)}</option>}</For>
                  </select>
                </label>
                <label class={styles.field}>
                  <span>{t('planning.resources.units')}</span>
                  <input
                    type="number"
                    class="input"
                    min={0}
                    step="any"
                    value={resource().units}
                    data-testid="gantt-resources-units"
                    onChange={(e) => {
                      const units = parseUnits(e.currentTarget.value);
                      if (units !== null && units !== resource().units) change({ units });
                      else e.currentTarget.value = String(resource().units);
                    }}
                  />
                </label>
              </div>
              {/* Keyed: what is half written belongs to one resource. */}
              <Show when={resource().id} keyed>
                <AvailabilityFields resource={resource()} onChange={(availability) => change({ availability })} />
              </Show>
              <Show
                when={deleting()}
                fallback={
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="gantt-resources-delete"
                    onClick={() => (uses(resource().id) > 0 ? setDeleting(true) : remove())}
                  >
                    <Trash2 size={12} />
                    <span>{t('planning.resources.delete')}</span>
                  </button>
                }
              >
                <div role="alert">{t('planning.resources.deleteInUse', { count: uses(resource().id) })}</div>
                <div class={styles.fieldRow}>
                  <button type="button" class="btn btn-secondary btn-xs" onClick={() => setDeleting(false)}>
                    {t('schedule4d.cancelBtn')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-primary btn-xs"
                    data-testid="gantt-resources-delete-confirm"
                    onClick={remove}
                  >
                    {t('planning.resources.delete')}
                  </button>
                </div>
              </Show>
            </fieldset>
          )}
        </Show>
        <div class={styles.hint}>{t('planning.resources.hint')}</div>
      </div>
    </aside>
  );
};
