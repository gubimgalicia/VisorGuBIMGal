import { createEffect, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import { Check, Download, Trash2, X } from './icons';
import { getMeasureKinds, canClose, measurementText, type MeasureKind } from '../viewer/measure';
import type { MeasureController, MeasureState } from '../viewer/MeasureController';
import type { CsvGroupBy } from '../viewer/csvExport';
import { t } from '../i18n';

interface MeasureBarProps {
  controller: MeasureController;
  onExportCsv?: (groupBy: CsvGroupBy) => void;
  isExportingCsv?: boolean;
}

export const MeasureBar: Component<MeasureBarProps> = (props) => {
  const [state, setState] = createSignal<MeasureState>(props.controller.getState());
  const [groupBy, setGroupBy] = createSignal<CsvGroupBy>('class');

  createEffect(() => {
    const controller = props.controller;
    setState(controller.getState());
    const stop = controller.subscribe(() => setState(controller.getState()));
    onCleanup(stop);
  });

  const measureKinds = getMeasureKinds();
  const labels = Object.fromEntries(measureKinds.map(({ kind: k, label }) => [k, label])) as Record<
    MeasureKind,
    string
  >;
  const hint = () => measureKinds.find((item) => item.kind === state().kind)?.hint;

  // Escape starts the measurement in hand again; Enter closes an area.
  createEffect(() => {
    if (!state().kind) return;
    const controller = props.controller;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (event.key === 'Escape') controller.cancelDraft();
      if (event.key === 'Enter') controller.closeDraft();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  return (
    <div class="measure-bar">
      <div class="display-bar-row">
        <span class="display-bar-label">{t('measure.label')}</span>
        <select
          class="select measure-mode"
          value={state().kind ?? ''}
          onChange={(event) =>
            props.controller.setKind((event.currentTarget.value || null) as MeasureKind | null)
          }
          title={t('measure.label')}
        >
          <option value="">{t('measure.noneOption')}</option>
          <For each={measureKinds}>
            {(item) => <option value={item.kind}>{item.label}</option>}
          </For>
        </select>
        <Show when={state().draft && canClose(state().draft!)}>
          <button
            type="button"
            class="btn btn-ghost btn-icon measure-close"
            onClick={() => props.controller.closeDraft()}
            title={t('measure.closeAreaTitle')}
          >
            <Check size={14} />
          </button>
        </Show>
        <Show when={state().measurements.length > 0}>
          <button
            type="button"
            class="btn btn-ghost btn-icon measure-clear"
            onClick={() => props.controller.clear()}
            title={t('measure.clearAllTitle')}
          >
            <Trash2 size={14} />
          </button>
        </Show>
      </div>

      <Show when={props.onExportCsv}>
        <div class="display-bar-row">
          <span class="display-bar-label">{t('measure.csvLabel')}</span>
          <select
            class="select csv-group-select"
            value={groupBy()}
            onChange={(event) => setGroupBy(event.currentTarget.value as CsvGroupBy)}
            title={t('measure.csvGroupTitle')}
          >
            <option value="class">{t('measure.csvByClass')}</option>
            <option value="storey">{t('measure.csvByStorey')}</option>
          </select>
          <button
            type="button"
            class="btn btn-secondary btn-sm csv-export-btn"
            style={{ 'white-space': 'nowrap' }}
            disabled={props.isExportingCsv ?? false}
            onClick={() => props.onExportCsv?.(groupBy())}
            title={t('measure.csvExportTitle')}
          >
            <Download size={12} />
            <span>{props.isExportingCsv ? t('measure.csvExporting') : t('measure.csvLabel')}</span>
          </button>
        </div>
      </Show>

      <Show when={hint()}>
        <div class="display-bar-status measure-hint">
          {hint()}
          <Show when={state().draft && state().draft!.points.length > 0}>
            {t('measure.draftHintSuffix', { count: state().draft!.points.length })}
          </Show>
        </div>
      </Show>

      <Show when={state().measurements.length > 0}>
        <ul class="measure-list">
          <For each={state().measurements}>
            {(measurement) => {
              const info = () => measurementText(measurement);
              return (
                <li
                  class="measure-result"
                  data-kind={measurement.kind}
                  data-id={measurement.id}
                  title={info().detail}
                >
                  <span class="measure-kind">{labels[measurement.kind]}</span>
                  <span class="measure-value tabular-nums">{info().value}</span>
                  <button
                    type="button"
                    class="btn btn-ghost btn-icon measure-delete"
                    onClick={() => props.controller.remove(measurement.id)}
                    title={t('measure.deleteOneTitle')}
                  >
                    <X size={12} />
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </div>
  );
};
