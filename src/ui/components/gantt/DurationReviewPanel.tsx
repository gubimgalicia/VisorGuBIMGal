import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import type { DurationReview, MeasureState } from '../../../domain/schedule4d/quantityDuration';
import { t } from '../../i18n';
import { AlertTriangle, Ruler, X } from '../icons';
import { LazyRows } from '../LazyRows';
import styles from './DurationReviewPanel.module.css';
import { measureLabel, quantityText, quantityWarnings } from './production';

export interface DurationReviewPanelProps {
  reviews: readonly DurationReview[];
  /** The measurement these reviews come from; null when it was cancelled or the models changed. */
  state: MeasureState | null;
  hasModel: boolean;
  onMeasure: () => void;
  onCancel: () => void;
  onApply: (stepIds: ReadonlySet<string>) => void;
  onSelectStep: (stepId: string) => void;
  onClose: () => void;
}

/** What needs a decision goes first. */
const ORDER: Record<DurationReview['status'], number> = { change: 0, unmeasured: 1, held: 2, same: 3 };
const ROW_PX = 74;

/** Durations that the quantities of the model would change. Nothing changes until it is applied. */
export const DurationReviewPanel: Component<DurationReviewPanelProps> = (props) => {
  /** Boxes the user has changed. At first, all but the durations written by hand are ticked. */
  const [chosen, setChosen] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const isTicked = (r: DurationReview) => r.status === 'change' && (chosen().get(r.stepId) ?? !r.manual);
  const rows = createMemo(() =>
    props.reviews.filter((r) => r.status !== 'same').sort((a, b) => ORDER[a.status] - ORDER[b.status])
  );
  const sameCount = () => props.reviews.length - rows().length;
  const ticked = createMemo(() => new Set(rows().filter(isTicked).map((r) => r.stepId)));
  const changes = createMemo(() => rows().filter((r) => r.status === 'change'));
  const tickAll = (value: boolean) => setChosen(new Map(changes().map((r) => [r.stepId, value])));

  return (
    <aside class={styles.panel} data-testid="gantt-durations-panel" aria-label={t('gantt.production.reviewHeading')}>
      <header class={styles.header}>
        <div class={styles.title}>
          <Ruler size={16} aria-hidden="true" />
          <span>{t('gantt.production.reviewHeading')}</span>
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          aria-label={t('gantt.production.closeReview')}
          title={t('gantt.production.closeReview')}
          onClick={() => props.onClose()}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <div class={styles.status} role="status">
        <Show when={props.hasModel} fallback={t('gantt.production.needModel')}>
          <Show when={props.state} fallback={t('gantt.production.notMeasured')}>
            {(state) => (
              <Show
                when={state().status !== 'measuring'}
                fallback={t('gantt.production.measuring', { done: state().done, total: state().total })}
              >
                <Show
                  when={state().status === 'done'}
                  fallback={t('gantt.production.failed', { message: state().message ?? '' })}
                >
                  {t('gantt.production.summary', { changes: changes().length, same: sameCount() })}
                </Show>
              </Show>
            )}
          </Show>
        </Show>
      </div>

      <div class={styles.body} data-lazy-scroll>
        <LazyRows items={rows()} rowPx={ROW_PX}>
          {(r) => (
            <div role="listitem" class={styles.row} data-testid="gantt-duration-review" data-step-id={r.stepId}>
              <input
                type="checkbox"
                checked={isTicked(r)}
                disabled={r.status !== 'change'}
                aria-label={t('gantt.production.applyTo', { name: r.name })}
                onChange={(e) => {
                  const value = e.currentTarget.checked;
                  setChosen((prev) => new Map(prev).set(r.stepId, value));
                }}
              />
              <div class={styles.detail}>
                <button type="button" class={styles.name} onClick={() => props.onSelectStep(r.stepId)}>
                  {r.name}
                </button>
                <Show
                  when={r.status !== 'unmeasured'}
                  fallback={
                    <span class={styles.warning}>
                      <AlertTriangle size={12} aria-hidden="true" />
                      <span>{t('gantt.production.rowUnmeasured', { measure: measureLabel(r.measure) })}</span>
                    </span>
                  }
                >
                  <span>
                    {t('gantt.production.rowQuantity', {
                      before: r.oldQuantity > 0 ? quantityText(r.oldQuantity, r.measure) : '—',
                      after: quantityText(r.newQuantity, r.measure)
                    })}
                  </span>
                  <strong>{t('gantt.production.rowDays', { before: r.oldDays, count: r.newDays })}</strong>
                  <Show when={r.status === 'held'}>
                    <span class={styles.note}>{t('gantt.production.heldHint')}</span>
                  </Show>
                  <Show when={r.status === 'change' && r.manual}>
                    <span class={styles.note}>{t('gantt.production.manualNote')}</span>
                  </Show>
                  <For each={quantityWarnings(r)}>
                    {(text) => (
                      <span class={styles.warning}>
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>{text}</span>
                      </span>
                    )}
                  </For>
                </Show>
              </div>
            </div>
          )}
        </LazyRows>
      </div>

      <footer class={styles.actions}>
        <Show
          when={props.state?.status !== 'measuring'}
          fallback={
            <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onCancel()}>
              {t('schedule4d.cancelBtn')}
            </button>
          }
        >
          <button
            type="button"
            class="btn btn-primary btn-xs"
            disabled={ticked().size === 0}
            data-testid="gantt-durations-apply"
            onClick={() => props.onApply(ticked())}
          >
            {t('gantt.production.applyBtn', { count: ticked().size })}
          </button>
          <Show when={changes().length > 1}>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              onClick={() => tickAll(ticked().size < changes().length)}
            >
              {ticked().size < changes().length ? t('gantt.production.tickAll') : t('gantt.production.tickNone')}
            </button>
          </Show>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={!props.hasModel}
            data-testid="gantt-durations-measure"
            onClick={() => props.onMeasure()}
          >
            {t('gantt.production.measureAgain')}
          </button>
        </Show>
      </footer>
    </aside>
  );
};
