import { For, Show, type Component } from 'solid-js';
import { Info, Tag, Hash, FileSpreadsheet, Box } from './icons';
import type { AttributeValue, SelectedElementDetails } from '../../domain/models/ModelRecord';
import type { ElementShare } from '../../domain/cost/costLinks';
import { titleOf } from '../../domain/cost/budgetRows';
import { conceptOf, type Budget } from '../../domain/cost/types';
import type { SelectedQuantities } from '../viewer/elementQuantities';
import { formatMoney, formatQuantity as formatMeasured } from './cost/costFormat';
import { formatFixed, t } from '../i18n';

interface PropertiesPanelProps {
  element: SelectedElementDetails | null;
  /** Measured on the selected element's mesh; null when nothing is selected. */
  quantities?: SelectedQuantities | null;
  /** Its items in the open budget. */
  cost?: ElementCost | null;
  onOpenBudgetItem?: (itemId: string) => void;
}

export interface ElementCost {
  budget: Budget;
  shares: readonly ElementShare[];
}

/** Enough decimals that a small part (a bar, a bolt) does not read as zero. */
function formatQuantity(value: number, unit: string): string {
  const decimals = value >= 1 ? 3 : value >= 0.001 ? 4 : 7;
  return `${formatFixed(value, decimals, { decimalStyle: 'locale' })} ${unit}`;
}

function formatPercent(value: number): string {
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatFixed(value, 1, { decimalStyle: 'locale' })} %`;
}

const QuantitiesCard: Component<{ quantities: SelectedQuantities }> = (props) => {
  const declared = () => props.quantities.declared.volume;
  const mesh = () => (props.quantities.status === 'ready' ? props.quantities.mesh : null);
  const difference = () => {
    const m = mesh();
    const d = declared();
    if (!m || !m.closed || !d || d.value <= 0) return null;
    return ((m.volume - d.value) / d.value) * 100;
  };
  return (
    <div class="pset-card quantities-card">
      <div class="pset-header">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
          <Box size={13} />
          <span>{t('properties.quantitiesHeading')}</span>
        </div>
        <Show when={mesh()}>
          {(m) => (
            <Show
              when={m().triangles > 0}
              fallback={<span class="quantities-badge">{t('properties.noGeometry')}</span>}
            >
              <span
                class={`quantities-badge ${m().closed ? 'is-closed' : 'is-open'}`}
                title={m().closed ? t('properties.closedMeshTitle') : t('properties.openMeshTitle')}
              >
                {m().closed ? t('properties.closedMesh') : t('properties.openMesh')}
              </span>
            </Show>
          )}
        </Show>
      </div>
      <table class="pset-table">
        <tbody>
          <Show when={props.quantities.status === 'loading'}>
            <tr>
              <td>{t('properties.meshVolume')}</td>
              <td>{t('properties.quantitiesCalculating')}</td>
            </tr>
          </Show>
          <Show when={props.quantities.status === 'error' ? props.quantities.message : null}>
            {(message) => (
              <tr>
                <td>{t('properties.meshVolume')}</td>
                <td>{t('properties.quantitiesError', { message: message() })}</td>
              </tr>
            )}
          </Show>
          <Show when={mesh()?.triangles ? mesh() : null}>
            {(m) => (
              <>
                <tr class="quantities-volume">
                  <td>{t('properties.meshVolume')}</td>
                  <td
                    class={m().closed ? undefined : 'quantities-unreliable'}
                    title={m().closed ? undefined : t('properties.openMeshTitle')}
                  >
                    {formatQuantity(m().volume, 'm³')}
                  </td>
                </tr>
                <tr>
                  <td>{t('properties.meshArea')}</td>
                  <td>{formatQuantity(m().area, 'm²')}</td>
                </tr>
              </>
            )}
          </Show>
          <Show when={declared()}>
            {(d) => (
              <tr>
                <td title={t('properties.declaredVolumeTitle', { name: d().name, set: d().setName })}>
                  {t('properties.declaredVolume')}
                </td>
                <td>{formatQuantity(d().value, 'm³')}</td>
              </tr>
            )}
          </Show>
          <Show when={difference() !== null ? { diff: difference()! } : null} keyed>
            {({ diff }) => (
              <tr>
                <td>{t('properties.volumeDifference')}</td>
                <td
                  class={Math.abs(diff) > 5 ? 'quantities-unreliable' : undefined}
                  title={Math.abs(diff) > 5 ? t('properties.volumeDifferenceTitle') : undefined}
                >
                  {formatPercent(diff)}
                </td>
              </tr>
            )}
          </Show>
        </tbody>
      </table>
    </div>
  );
};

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

const CostCard: Component<{ cost: ElementCost; onOpen: (itemId: string) => void }> = (props) => {
  const measured = () => props.cost.shares.filter((s) => s.amount !== null);
  const total = () => measured().reduce((sum, s) => sum + (s.amount ?? 0), 0);
  return (
    <div class="pset-card quantities-card" data-testid="element-cost">
      <div class="pset-header">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
          <FileSpreadsheet size={13} />
          <span>{t('cost.title')}</span>
        </div>
      </div>
      <table class="pset-table">
        <tbody>
          <For each={props.cost.shares}>
            {({ item, quantity, amount }) => (
              <tr data-testid="element-cost-item">
                <td>
                  <button
                    type="button"
                    class="cost-item-link"
                    title={t('cost.openItem')}
                    onClick={() => props.onOpen(item.id)}
                  >
                    {item.code} {titleOf(props.cost.budget, item.concept)}
                  </button>
                </td>
                <td>
                  <Show when={amount !== null && quantity !== null} fallback={t('cost.notMeasured')}>
                    {formatMoney(amount ?? 0, props.cost.budget)}
                    <br />
                    <span class="cost-item-quantity">
                      {formatMeasured(quantity ?? 0, props.cost.budget)} {conceptOf(props.cost.budget, item.concept)?.unit}
                    </span>
                  </Show>
                </td>
              </tr>
            )}
          </For>
          <Show when={measured().length > 1}>
            <tr class="quantities-volume">
              <td>{t('cost.total')}</td>
              <td data-testid="element-cost-total">{formatMoney(total(), props.cost.budget)}</td>
            </tr>
          </Show>
        </tbody>
      </table>
    </div>
  );
};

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

          <Show when={props.quantities}>{(q) => <QuantitiesCard quantities={q()} />}</Show>
          <Show when={props.cost}>{(cost) => <CostCard cost={cost()} onOpen={(id) => props.onOpenBudgetItem?.(id)} />}</Show>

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
