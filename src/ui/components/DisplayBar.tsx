import { createSignal, For, Show, type Component } from 'solid-js';
import { Focus, EyeOff, Ghost, Eye, Download, X, Map as MapIcon } from './icons';
import type { ElementRef } from '../../domain/models/ModelRecord';
import {
  describeTarget,
  type ClassCount,
  type DisplayRule,
  type DisplayTarget
} from '../viewer/displayRule';
import { t } from '../i18n';

interface DisplayBarProps {
  classes: ClassCount[];
  rule: DisplayRule;
  selectedRef: ElementRef | null;
  onIsolate: (target: DisplayTarget) => void;
  onHide: (target: DisplayTarget) => void;
  onToggleGhost: () => void;
  onShowAll: () => void;
  onExportGlb?: () => void;
  onCancelGlb?: () => void;
  isExportingGlb?: boolean;
  glbProgress?: { completed: number; total: number } | null;
  /** The floor-plan minimap in the corner of the 3D view. Off by default. */
  showMinimap?: boolean;
  onToggleMinimap?: () => void;
}

export const DisplayBar: Component<DisplayBarProps> = (props) => {
  const [chosenClass, setChosenClass] = createSignal('');
  const classType = () => (props.classes.some((item) => item.type === chosenClass()) ? chosenClass() : '');
  const classTarget = (): DisplayTarget | null => (classType() ? { by: 'class', type: classType() } : null);
  const selectionTarget = (): DisplayTarget | null =>
    props.selectedRef ? { by: 'element', ref: props.selectedRef } : null;
  const active = () => props.rule.isolate !== null || props.rule.hidden.length > 0;

  return (
    <div class="display-bar">
      <div class="display-bar-row">
        <select
          class="select display-class"
          value={classType()}
          onChange={(event) => setChosenClass(event.currentTarget.value)}
          title={t('display.classTitle')}
        >
          <option value="">{t('display.classPlaceholder')}</option>
          <For each={props.classes}>
            {(item) => (
              <option value={item.type}>
                {t('display.classOption', { type: item.type, count: item.count })}
              </option>
            )}
          </For>
        </select>
        <button
          type="button"
          class="btn btn-ghost btn-icon display-isolate-class"
          disabled={!classTarget()}
          onClick={() => {
            const target = classTarget();
            if (target) props.onIsolate(target);
          }}
          title={t('display.isolateClassTitle')}
        >
          <Focus size={14} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon display-hide-class"
          disabled={!classTarget()}
          onClick={() => {
            const target = classTarget();
            if (target) props.onHide(target);
          }}
          title={t('display.hideClassTitle')}
        >
          <EyeOff size={14} />
        </button>
      </div>

      <div class="display-bar-row">
        <span class="display-bar-label">{t('display.selectionLabel')}</span>
        <button
          type="button"
          class="btn btn-ghost btn-icon display-isolate-selection"
          disabled={!selectionTarget()}
          onClick={() => {
            const target = selectionTarget();
            if (target) props.onIsolate(target);
          }}
          title={t('display.isolateSelectionTitle')}
        >
          <Focus size={14} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon display-hide-selection"
          disabled={!selectionTarget()}
          onClick={() => {
            const target = selectionTarget();
            if (target) props.onHide(target);
          }}
          title={t('display.hideSelectionTitle')}
        >
          <EyeOff size={14} />
        </button>
        <div class="display-bar-separator" />
        <button
          type="button"
          class={`btn btn-ghost btn-icon display-ghost ${props.rule.ghost ? 'active' : ''}`}
          aria-pressed={props.rule.ghost}
          onClick={() => props.onToggleGhost()}
          title={t('display.ghostTitle')}
        >
          <Ghost size={14} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon display-show-all"
          disabled={!active()}
          onClick={() => props.onShowAll()}
          title={t('display.showAllTitle')}
        >
          <Eye size={14} />
        </button>
      </div>

      <Show when={props.onExportGlb}>
        <div class="display-bar-row">
          <span class="display-bar-label">
            {props.isExportingGlb && props.glbProgress
              ? t('display.glbProgressLabel', {
                  completed: props.glbProgress.completed,
                  total: props.glbProgress.total
                })
              : t('display.scene3dLabel')}
          </span>
          <Show when={props.onToggleMinimap}>
            <button
              type="button"
              class={`btn btn-ghost btn-icon minimap-toggle-btn ${props.showMinimap ? 'active' : ''}`}
              aria-pressed={props.showMinimap ?? false}
              onClick={() => props.onToggleMinimap?.()}
              title={t('display.minimapTitle')}
            >
              <MapIcon size={14} />
            </button>
          </Show>
          <Show
            when={props.isExportingGlb && props.onCancelGlb}
            fallback={
              <button
                type="button"
                class="btn btn-secondary btn-sm gltf-export-btn"
                style={{ 'white-space': 'nowrap' }}
                disabled={props.isExportingGlb ?? false}
                onClick={() => props.onExportGlb?.()}
                title={t('display.exportGlbTitle')}
              >
                <Download size={12} />
                <span>{t('display.exportGlbLabel')}</span>
              </button>
            }
          >
            <button
              type="button"
              class="btn btn-secondary btn-sm gltf-cancel-btn"
              style={{ 'white-space': 'nowrap' }}
              onClick={() => props.onCancelGlb?.()}
              title={t('display.cancelGlbTitle')}
            >
              <X size={12} />
              <span>{t('common.cancel')}</span>
            </button>
          </Show>
        </div>
      </Show>

      <Show when={active()}>
        <div class="display-bar-status">
          <Show when={props.rule.isolate}>
            <div>{t('display.isolatedStatus', { target: describeTarget(props.rule.isolate!) })}</div>
          </Show>
          <Show when={props.rule.hidden.length > 0}>
            <div>
              {t('display.hiddenStatus', {
                targets: props.rule.hidden.map(describeTarget).join(', ')
              })}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
};
