import { intlTag } from '../../../shared/i18n/format';
import { createSignal, createUniqueId, For, Index, Show, type Component } from 'solid-js';
import { DEFAULT_WORKDAYS } from '../../../domain/schedule4d/calendar';
import type { ConstructionSchedule, NamedCalendar, WorkCalendar } from '../../../domain/schedule4d/types';
import { formatDay, getIntlLocale, t } from '../../i18n';
import { Plus, Trash2, X } from '../icons';
import styles from './GanttChart.module.css';
import { isPlausibleDate } from './ganttLayout';

/** From Monday to Sunday, as numbered by `WorkCalendar`. */
const WEEK: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

const weekdayName = (day: number, weekday: 'short' | 'long'): string =>
  // 2023-01-01 was a Sunday.
  new Intl.DateTimeFormat(intlTag(getIntlLocale()), { weekday, timeZone: 'UTC' }).format(new Date(Date.UTC(2023, 0, 1 + day)));

const shortName = (day: number) => weekdayName(day, 'short');
const longName = (day: number) => weekdayName(day, 'long');

const workdaysOf = (calendar: WorkCalendar): readonly number[] =>
  calendar.workdays?.length ? calendar.workdays : DEFAULT_WORKDAYS;

/** Name of the "working days" option, with the days that it means in this calendar. */
export function workdaysLabel(calendar: WorkCalendar): string {
  const days = workdaysOf(calendar);
  if (days.length === DEFAULT_WORKDAYS.length && DEFAULT_WORKDAYS.every((d) => days.includes(d))) {
    return t('gantt.calendarModeWorkdays');
  }
  const names = WEEK.filter((d) => days.includes(d)).map((d) => shortName(d));
  return t('planning.calendars.workdaysOf', { days: names.join(', ') });
}

/** Working week and holidays of one calendar. */
const CalendarFields: Component<{
  calendar: WorkCalendar;
  /** Holidays that can be copied here; none for the project calendar itself. */
  projectHolidays: readonly string[];
  onChange: (patch: WorkCalendar) => void;
}> = (props) => {
  const radioName = createUniqueId();
  const [draft, setDraft] = createSignal('');
  const holidays = () => [...(props.calendar.holidays ?? [])].sort();
  const days = () => workdaysOf(props.calendar);
  const change = (patch: Partial<WorkCalendar>) => {
    const { mode, workdays, holidays: dates } = props.calendar;
    props.onChange({ mode, ...(workdays ? { workdays } : {}), ...(dates ? { holidays: dates } : {}), ...patch });
  };
  const toggleDay = (day: number) =>
    change({ workdays: WEEK.filter((d) => (d === day) !== days().includes(d)) });
  const addHolidays = (dates: readonly string[]) => change({ holidays: [...new Set([...holidays(), ...dates])].sort() });
  const missing = () => props.projectHolidays.filter((d) => !holidays().includes(d));

  return (
    <>
      <label class={styles.option}>
        <input
          type="radio"
          name={radioName}
          checked={props.calendar.mode === 'calendar'}
          data-testid="gantt-calendars-every-day"
          onChange={() => change({ mode: 'calendar' })}
        />
        <span>{t('gantt.calendarModeCalendar')}</span>
      </label>
      <label class={styles.option}>
        <input
          type="radio"
          name={radioName}
          checked={props.calendar.mode === 'workdays'}
          data-testid="gantt-calendars-workdays"
          onChange={() => change({ mode: 'workdays' })}
        />
        <span>{t('planning.calendars.chosenDays')}</span>
      </label>
      <Show when={props.calendar.mode === 'workdays'}>
        <div class={styles.weekdays} role="group" aria-label={t('planning.calendars.chosenDays')}>
          <For each={WEEK}>
            {(day) => (
              <label class={styles.option} title={longName(day)}>
                <input
                  type="checkbox"
                  checked={days().includes(day)}
                  // A week without working days would have no end.
                  disabled={days().length === 1 && days().includes(day)}
                  aria-label={longName(day)}
                  data-testid={`gantt-calendars-day-${day}`}
                  onChange={() => toggleDay(day)}
                />
                <span>{shortName(day)}</span>
              </label>
            )}
          </For>
        </div>
        <div class={styles.popoverHeader}>{t('gantt.holidaysLabel')}</div>
        <ul class={styles.holidayList}>
          <For each={holidays()}>
            {(date) => (
              <li>
                <span>{formatDay(date)}</span>
                <button
                  type="button"
                  class={styles.iconBtn}
                  title={t('gantt.removeHolidayTitle')}
                  aria-label={`${t('gantt.removeHolidayTitle')}: ${formatDay(date)}`}
                  onClick={() => change({ holidays: holidays().filter((h) => h !== date) })}
                >
                  <X size={12} />
                </button>
              </li>
            )}
          </For>
        </ul>
        <form
          class={styles.fieldRow}
          onSubmit={(e) => {
            e.preventDefault();
            if (!isPlausibleDate(draft())) return;
            addHolidays([draft()]);
            setDraft('');
          }}
        >
          <input
            type="date"
            class="input"
            min="1900-01-01"
            max="2200-12-31"
            value={draft()}
            aria-label={t('gantt.holidaysLabel')}
            data-testid="gantt-calendars-holiday"
            onInput={(e) => setDraft(e.currentTarget.value)}
          />
          <button type="submit" class="btn btn-secondary btn-xs" disabled={!isPlausibleDate(draft())}>
            {t('gantt.addHolidayBtn')}
          </button>
        </form>
        <Show when={missing().length > 0}>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="gantt-calendars-copy-holidays"
            onClick={() => addHolidays(missing())}
          >
            {t('planning.calendars.copyHolidays', { count: missing().length })}
          </button>
        </Show>
      </Show>
    </>
  );
};

export interface CalendarsPanelProps {
  schedule: ConstructionSchedule;
  onProjectCalendar: (calendar: WorkCalendar) => void;
  /** The whole list. Tasks with a calendar that is no longer in it go back to that of the project. */
  onCalendars: (calendars: NamedCalendar[]) => void;
  onClose: () => void;
}

/** The project calendar and the others that its tasks may follow. */
export const CalendarsPanel: Component<CalendarsPanelProps> = (props) => {
  /** Empty for the project calendar. */
  const [chosen, setChosen] = createSignal('');
  const [deleting, setDeleting] = createSignal(false);
  const list = () => props.schedule.calendars ?? [];
  const current = () => list().find((c) => c.id === chosen());
  const project = (): WorkCalendar => props.schedule.calendar ?? { mode: 'calendar' };
  const uses = (id: string) => props.schedule.steps.filter((s) => s.calendar_id === id).length;
  const choose = (id: string) => {
    setDeleting(false);
    setChosen(id);
  };
  const change = (patch: Partial<NamedCalendar>) =>
    props.onCalendars(list().map((c) => (c.id === chosen() ? { ...c, ...patch } : c)));
  const add = () => {
    let n = 1;
    while (list().some((c) => c.id === `C${n}`)) n++;
    let i = list().length + 1;
    const nameOf = () => t('planning.calendars.newName', { n: i });
    while (list().some((c) => c.name === nameOf())) i++;
    props.onCalendars([...list(), { ...project(), mode: 'workdays', id: `C${n}`, name: nameOf() }]);
    choose(`C${n}`);
  };
  const remove = () => {
    const id = chosen();
    choose('');
    props.onCalendars(list().filter((c) => c.id !== id));
  };

  return (
    <aside class={styles.editor} aria-label={t('planning.calendars.title')} data-testid="gantt-calendars-panel">
      <div class={styles.editorHeader}>
        <span>{t('planning.calendars.title')}</span>
        <button
          type="button"
          class={styles.iconBtn}
          title={t('planning.calendars.close')}
          aria-label={t('planning.calendars.close')}
          onClick={() => props.onClose()}
        >
          <X size={14} />
        </button>
      </div>
      <div class={styles.editorBody}>
        <div class={styles.choiceList} role="group" aria-label={t('planning.calendars.title')}>
          {/* Index keeps the focus on the chosen button when the plan changes. */}
          <Index each={[{ id: '', name: t('planning.calendars.project') }, ...list()]}>
            {(item) => (
              <button
                type="button"
                class={`btn btn-xs ${chosen() === item().id ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={chosen() === item().id}
                data-testid="gantt-calendars-item"
                onClick={() => choose(item().id)}
              >
                <span>{item().name}</span>
                <Show when={item().id}>
                  <span>{t('planning.calendars.uses', { count: uses(item().id) })}</span>
                </Show>
              </button>
            )}
          </Index>
          <button type="button" class="btn btn-secondary btn-xs" data-testid="gantt-calendars-add" onClick={add}>
            <Plus size={12} />
            <span>{t('planning.calendars.add')}</span>
          </button>
        </div>

        <Show
          when={current()}
          fallback={
            <fieldset class={styles.fieldset}>
              <legend>{t('planning.calendars.project')}</legend>
              <CalendarFields calendar={project()} projectHolidays={[]} onChange={(c) => props.onProjectCalendar(c)} />
            </fieldset>
          }
        >
          {(calendar) => (
            <fieldset class={styles.fieldset}>
              <legend>{calendar().name}</legend>
              <label class={styles.field}>
                <span>{t('planning.calendars.nameLabel')}</span>
                <input
                  class="input"
                  value={calendar().name}
                  data-testid="gantt-calendars-name"
                  onChange={(e) => {
                    const name = e.currentTarget.value.trim();
                    if (name && name !== calendar().name) change({ name });
                    else e.currentTarget.value = calendar().name;
                  }}
                />
              </label>
              <CalendarFields
                calendar={calendar()}
                projectHolidays={project().holidays ?? []}
                onChange={(patch) => change(patch)}
              />
              <Show
                when={deleting()}
                fallback={
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="gantt-calendars-delete"
                    onClick={() => (uses(calendar().id) > 0 ? setDeleting(true) : remove())}
                  >
                    <Trash2 size={12} />
                    <span>{t('planning.calendars.delete')}</span>
                  </button>
                }
              >
                <div role="alert">{t('planning.calendars.deleteInUse', { count: uses(calendar().id) })}</div>
                <div class={styles.fieldRow}>
                  <button type="button" class="btn btn-secondary btn-xs" onClick={() => setDeleting(false)}>
                    {t('schedule4d.cancelBtn')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-primary btn-xs"
                    data-testid="gantt-calendars-delete-confirm"
                    onClick={remove}
                  >
                    {t('planning.calendars.delete')}
                  </button>
                </div>
              </Show>
            </fieldset>
          )}
        </Show>
        <div class={styles.hint}>{t('planning.calendars.hint')}</div>
      </div>
    </aside>
  );
};
