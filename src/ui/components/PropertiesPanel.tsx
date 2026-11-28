import { For, Show, type Component } from 'solid-js';
import { Info, Tag, Hash, FileSpreadsheet } from './icons';
import type { AttributeValue, SelectedElementDetails } from '../../domain/models/ModelRecord';
import { t } from '../i18n';

interface PropertiesPanelProps {
  element: SelectedElementDetails | null;
}

function formatAttributeValue(val: AttributeValue): string {
  if (val === null) return '-';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (Array.isArray(val)) {
    return val.map(formatAttributeValue).join(', ');
  }
  if ('ref' in val) {
    return `#${val.ref}`;
  }
  if ('enum' in val) {
    return `.${val.enum}.`;
  }
  return `${val.type}(${formatAttributeValue(val.value)})`;
}

export const PropertiesPanel: Component<PropertiesPanelProps> = (props) => {
  return (
    <Show
      when={props.element}
      fallback={
        <div style={{ padding: '24px 12px', 'text-align': 'center', color: 'var(--text-muted)', 'font-size': '13px' }}>
          <Info size={32} style={{ margin: '0 auto 10px', opacity: 0.4 }} />
          <p style={{ 'font-weight': 500 }}>{t('properties.emptyTitle')}</p>
          <p style={{ 'font-size': '11px', 'margin-top': '4px' }}>
            {t('properties.emptyHint')}
          </p>
        </div>
      }
    >
      {(element) => (
        <div>
          {/* Element identification header */}
          <div
            style={{
              background: 'rgba(30, 41, 59, 0.9)',
              padding: '12px',
              'border-radius': '6px',
              border: '1px solid var(--border-default)',
              'margin-bottom': '12px'
            }}
          >
            <div style={{ display: 'flex', 'align-items': 'center', gap: '6px', color: 'var(--accent)', 'margin-bottom': '4px' }}>
              <Tag size={14} />
              <span style={{ 'font-size': '13px', 'font-weight': 600 }}>{element().type}</span>
            </div>
            <div style={{ 'font-size': '12px', 'font-weight': 500, color: 'var(--text-primary)', 'margin-bottom': '8px' }}>
              {element().name || t('properties.unnamed')}
            </div>

            <div style={{ display: 'flex', 'flex-wrap': 'wrap', gap: '6px', 'font-size': '11px' }}>
              <span class="meta-chip tabular-nums">
                <Hash size={10} style={{ display: 'inline', 'margin-right': '2px' }} />
                #{element().expressId}
              </span>
              <Show when={element().globalId}>
                <span class="meta-chip" title={element().globalId}>
                  {element().globalId!.slice(0, 14)}...
                </span>
              </Show>
              <span class="meta-chip" style={{ color: 'var(--text-muted)' }}>
                {element().modelName}
              </span>
            </div>
          </div>

          {/* Property Sets */}
          <div style={{ 'margin-bottom': '8px' }}>
            <span style={{ 'font-size': '11px', color: 'var(--text-muted)', 'text-transform': 'uppercase', 'font-weight': 600 }}>
              {t('properties.propertySetsHeading', { count: element().propertySets.length })}
            </span>
          </div>

          <For each={element().propertySets}>
            {(pset) => (
              <div class="pset-card">
                <div class="pset-header">
                  <span>{pset.name}</span>
                  <Show when={pset.properties.length > 0}>
                    <span style={{ 'font-size': '10px', color: 'var(--text-muted)' }}>
                      {t('properties.propsCount', { count: pset.properties.length })}
                    </span>
                  </Show>
                </div>
                <table class="pset-table">
                  <tbody>
                    <For each={pset.properties}>
                      {(prop) => {
                        const hasValue = prop.value !== null && prop.value !== undefined;
                        const text = hasValue
                          ? [prop.value, prop.unit].filter((part) => part !== undefined).join(' ')
                          : '-';
                        return (
                          <tr>
                            <td title={prop.name}>{prop.name}</td>
                            <td title={text}>{text}</td>
                          </tr>
                        );
                      }}
                    </For>
                  </tbody>
                </table>
              </div>
            )}
          </For>

          {/* Attributes */}
          <Show when={Object.keys(element().attributes).length > 0}>
            <div class="pset-card" style={{ 'margin-top': '12px' }}>
              <div class="pset-header">
                <div style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
                  <FileSpreadsheet size={13} />
                  <span>{t('properties.attributesHeading')}</span>
                </div>
              </div>
              <table class="pset-table">
                <tbody>
                  <For each={Object.entries(element().attributes)}>
                    {([key, val]) => (
                      <tr>
                        <td>{key}</td>
                        <td>{formatAttributeValue(val)}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
};
