import { For, Show, type Component } from 'solid-js';
import type { ColorByMode, ColorLegendItem } from '../viewer/colorByProperty';
import { t } from '../i18n';

interface ColorByBarProps {
  mode: ColorByMode;
  propertyName: string;
  availableProperties: readonly string[];
  legend: readonly ColorLegendItem[];
  compareActive?: boolean;
  overrideMode?: 'compare' | 'clash' | null;
  onChangeMode: (mode: ColorByMode) => void;
  onChangePropertyName: (name: string) => void;
}

export const ColorByBar: Component<ColorByBarProps> = (props) => {
  const activeOverride = () =>
    props.overrideMode !== undefined
      ? props.overrideMode
      : props.compareActive
        ? 'compare'
        : null;

  return (
    <div
      class="display-bar color-by-bar"
      role="region"
      aria-label={t('colorBy.regionAriaLabel')}
    >
      <div class="display-bar-row">
        <span class="display-bar-label">{t('colorBy.label')}</span>
        <select
          class="select color-by-select"
          value={activeOverride() ?? props.mode}
          onChange={(e) => {
            const v = e.currentTarget.value;
            if (v !== 'compare' && v !== 'clash') {
              props.onChangeMode(v as ColorByMode);
            }
          }}
          title={t('colorBy.selectTitle')}
        >
          <option value="none">{t('colorBy.modeNone')}</option>
          <option value="class">{t('colorBy.modeClass')}</option>
          <option value="storey">{t('colorBy.modeStorey')}</option>
          <option value="material">{t('colorBy.modeMaterial')}</option>
          <option value="property">{t('colorBy.modeProperty')}</option>
          <Show when={activeOverride() === 'compare'}>
            <option value="compare">{t('colorBy.modeCompare')}</option>
          </Show>
          <Show when={activeOverride() === 'clash'}>
            <option value="clash">{t('colorBy.modeClash')}</option>
          </Show>
        </select>
      </div>

      <Show when={!activeOverride() && props.mode === 'property'}>
        <div class="display-bar-row" style={{ 'margin-top': '2px' }}>
          <input
            type="text"
            class="input color-prop-input"
            list="color-prop-suggestions"
            value={props.propertyName}
            onInput={(e) => props.onChangePropertyName(e.currentTarget.value)}
            onChange={(e) => props.onChangePropertyName(e.currentTarget.value)}
            placeholder={t('colorBy.propertyPlaceholder')}
            style={{
              flex: 1,
              'min-width': 0,
              height: '24px',
              padding: '2px 6px',
              'font-size': '11px',
              'border-radius': '4px',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              'background-color': 'rgba(30, 41, 59, 0.9)',
              color: '#f8fafc'
            }}
          />
          <datalist id="color-prop-suggestions">
            <For each={props.availableProperties}>
              {(prop) => <option value={prop} />}
            </For>
          </datalist>
        </div>
      </Show>

      <Show when={props.legend.length > 0}>
        <ul
          class="color-legend"
          style={{
            'list-style': 'none',
            padding: '4px 4px 2px',
            margin: 0,
            'max-height': '140px',
            'overflow-y': 'auto',
            display: 'flex',
            'flex-direction': 'column',
            gap: '3px'
          }}
        >
          <For each={props.legend}>
            {(item) => (
              <li
                class="color-legend-item"
                data-label={item.label}
                style={{
                  display: 'flex',
                  'align-items': 'center',
                  'justify-content': 'space-between',
                  gap: '6px',
                  'font-size': '11px',
                  color: '#e2e8f0'
                }}
              >
                <div style={{ display: 'flex', 'align-items': 'center', gap: '6px', 'min-width': 0, flex: 1 }}>
                  <span
                    class="color-legend-swatch"
                    style={{
                      width: '10px',
                      height: '10px',
                      'border-radius': '2px',
                      'background-color': item.hex,
                      'flex-shrink': 0,
                      border: '1px solid rgba(255, 255, 255, 0.25)'
                    }}
                  />
                  <span
                    class="color-legend-label"
                    style={{
                      overflow: 'hidden',
                      'text-overflow': 'ellipsis',
                      'white-space': 'nowrap'
                    }}
                    title={item.label}
                  >
                    {item.label}
                  </span>
                </div>
                <span
                  class="color-legend-count tabular-nums"
                  style={{
                    color: 'var(--text-muted)',
                    'font-size': '10px',
                    'flex-shrink': 0
                  }}
                >
                  {item.count}
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
};
