import { createSignal, For, type Component } from 'solid-js';
import type { GanttPrintRequest } from '../../../domain/schedule4d/ganttBridge';
import { t } from '../../i18n';
import { PDF_PAPERS } from '../../viewer/svgToPdf';
import styles from './GanttChart.module.css';
import { isPlausibleDate } from './ganttLayout';

/** Paper, contents and period of the printed schedule. The 3D window makes and saves the PDF. */
export const PrintForm: Component<{
  hasBaseline: boolean;
  onPrint: (request: GanttPrintRequest) => void;
  onClose: () => void;
}> = (props) => {
  const [paper, setPaper] = createSignal<'A4' | 'A3'>('A3');
  const [critical, setCritical] = createSignal(true);
  const [baseline, setBaseline] = createSignal(true);
  const [from, setFrom] = createSignal('');
  const [to, setTo] = createSignal('');

  const valid = () =>
    (from() === '' || isPlausibleDate(from())) &&
    (to() === '' || isPlausibleDate(to())) &&
    (from() === '' || to() === '' || from() <= to());

  return (
    <form
      class={`${styles.popover} ${styles.printPopover}`}
      role="dialog"
      aria-label={t('gantt.printBtn')}
      data-testid="gantt-print-popover"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid()) return;
        props.onPrint({
          paper: paper(),
          showCritical: critical(),
          showBaseline: props.hasBaseline && baseline(),
          ...(from() ? { from: from() } : {}),
          ...(to() ? { to: to() } : {})
        });
        props.onClose();
      }}
    >
      <label class={styles.field}>
        <span>{t('gantt.printPaper')}</span>
        <select
          class="select"
          value={paper()}
          data-testid="gantt-print-paper"
          onChange={(e) => setPaper(e.currentTarget.value as 'A4' | 'A3')}
        >
          <For each={PDF_PAPERS}>{(name) => <option value={name}>{name}</option>}</For>
        </select>
      </label>
      <label class={styles.option}>
        <input type="checkbox" checked={critical()} onChange={(e) => setCritical(e.currentTarget.checked)} />
        <span>{t('gantt.criticalPathLabel')}</span>
      </label>
      <label class={styles.option}>
        <input
          type="checkbox"
          disabled={!props.hasBaseline}
          checked={props.hasBaseline && baseline()}
          onChange={(e) => setBaseline(e.currentTarget.checked)}
        />
        <span>{t('gantt.baselineLabel')}</span>
      </label>
      <label class={styles.field}>
        <span>{t('gantt.printFrom')}</span>
        <input
          type="date"
          class="input"
          min="1900-01-01"
          max="2200-12-31"
          value={from()}
          data-testid="gantt-print-from"
          onChange={(e) => setFrom(e.currentTarget.value)}
        />
      </label>
      <label class={styles.field}>
        <span>{t('gantt.printTo')}</span>
        <input
          type="date"
          class="input"
          min="1900-01-01"
          max="2200-12-31"
          value={to()}
          data-testid="gantt-print-to"
          onChange={(e) => setTo(e.currentTarget.value)}
        />
      </label>
      <button type="submit" class="btn btn-primary btn-xs" disabled={!valid()} data-testid="gantt-print-go">
        {t('gantt.printGo')}
      </button>
    </form>
  );
};
