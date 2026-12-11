import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import { Check, Download, Trash2, X } from './icons';
import { getMeasureKinds, canClose, isCoordinateKind, measurementText, type MeasureKind } from '../viewer/measure';
import type { MeasureController, MeasureState } from '../viewer/MeasureController';
import {
  CSV_LABEL_FIELDS,
  type CsvExportOptions,
  type CsvGroupBy,
  type CsvLabelField
} from '../viewer/csvExport';
import { t } from '../i18n';

interface MeasureBarProps {
  controller: MeasureController;
  onExportCsv?: (options: CsvExportOptions) => void;
  /** Saves the marked coordinates and edge lines as CSV. */
  onExportCoordinates?: () => void;
  isExportingCsv?: boolean;
  /** Property, quantity and attribute names offered for the per-element label. */
  availableProperties?: readonly string[];
}

export const MeasureBar: Component<MeasureBarProps> = (props) => {
  const [state, setState] = createSignal<MeasureState>(props.controller.getState());
  const [groupBy, setGroupBy] = createSignal<CsvGroupBy>('class');
  const [labelField, setLabelField] = createSignal<CsvLabelField>('name');
  const [labelProperty, setLabelProperty] = createSignal('');
  const exportOptions = (): CsvExportOptions => ({
    groupBy: groupBy(),
    label: { field: labelField(), propertyName: labelProperty().trim() || undefined }
  });
  const exportDisabled = () =>
    (props.isExportingCsv ?? false) ||
    (groupBy() === 'element' && labelField() === 'property' && !labelProperty().trim());

  createEffect(() => {
    const controller = props.controller;
    setState(controller.getState());
    const stop = controller.subscribe(() => setState(controller.getState()));
    onCleanup(stop);
  });

  // Read inside a memo so the labels follow a language switch (es / gl / en).
  const measureKinds = createMemo(() => getMeasureKinds());
  const labels = createMemo(
    () =>
      Object.fromEntries(measureKinds().map(({ kind: k, label }) => [k, label])) as Record<
        MeasureKind,
        string
      >
  );
  const hint = () => measureKinds().find((item) => item.kind === state().kind)?.hint;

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
          <For each={measureKinds()}>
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
            <option value="element">{t('measure.csvByElement')}</option>
          </select>
          <button
            type="button"
            class="btn btn-secondary btn-sm csv-export-btn"
            style={{ 'white-space': 'nowrap' }}
            disabled={exportDisabled()}
            onClick={() => props.onExportCsv?.(exportOptions())}
            title={t('measure.csvExportTitle')}
          >
            <Download size={12} />
            <span>{props.isExportingCsv ? t('measure.csvExporting') : t('measure.csvLabel')}</span>
          </button>
        </div>
        <Show when={groupBy() === 'element'}>
          <div class="display-bar-row">
            <span class="display-bar-label">{t('measure.csvLabelFieldLabel')}</span>
            <select
              class="select csv-label-select"
              value={labelField()}
              onChange={(event) => setLabelField(event.currentTarget.value as CsvLabelField)}
              title={t('measure.csvLabelTitle')}
            >
              <For each={CSV_LABEL_FIELDS}>
                {(field) => <option value={field}>{t(`csv.labels.${field}`)}</option>}
              </For>
            </select>
            <Show when={labelField() === 'property'}>
              <input
                type="text"
                class="input csv-label-property"
                list="csv-label-property-options"
                value={labelProperty()}
                onInput={(event) => setLabelProperty(event.currentTarget.value)}
                placeholder={t('measure.csvPropertyPlaceholder')}
                title={t('measure.csvPropertyTitle')}
                style={{ flex: '1', 'min-width': '0' }}
              />
              <datalist id="csv-label-property-options">
                <For each={props.availableProperties ?? []}>{(name) => <option value={name} />}</For>
              </datalist>
            </Show>
          </div>
        </Show>
      </Show>

      <Show when={props.onExportCoordinates && state().measurements.some((m) => isCoordinateKind(m.kind))}>
        <div class="display-bar-row">
          <span class="display-bar-label">{t('measure.coordCsvLabel')}</span>
          <button
            type="button"
            class="btn btn-secondary btn-sm coordinates-csv-btn"
            style={{ 'white-space': 'nowrap' }}
            onClick={() => props.onExportCoordinates?.()}
            title={t('measure.coordCsvTitle')}
          >
            <Download size={12} />
            <span>{t('measure.csvLabel')}</span>
          </button>
        </div>
      </Show>

      <Show when={state().tracing}>
        <div class="display-bar-status measure-tracing">{t('measure.tracing')}</div>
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
                  <span class="measure-kind">{labels()[measurement.kind]}</span>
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
