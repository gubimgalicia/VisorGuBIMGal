import { createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type Component } from 'solid-js';
import {
  buildExternalPayload,
  runLocalAssistant,
  type AssistantPrivacyConfig,
  type AssistantReply,
  type DataSharingScope
} from '../../../domain/cost/budgetAssistant';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import {
  loadAssistantConfig,
  queryExternalAssistant,
  saveAssistantConfig
} from '../../../infrastructure/cost/assistantClient';
import { formatBytes, getIntlLocale, t } from '../../i18n';
import { AlertTriangle, Sparkles, Undo2, WifiOff, X } from '../icons';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './BudgetAssistantDialog.module.css';

interface ChatTurn {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  reply?: AssistantReply;
  applied?: boolean;
  /** The budget that the proposal was worked out with. */
  budget?: ReadBudget['budget'];
}

const SCOPES: readonly DataSharingScope[] = [
  'localOnly',
  'structureOnly',
  'budgetNoThirdParty',
  'selectedContext'
];

/**
 * Privacy-first Budget Assistant (C8):
 * - Defaults to `localOnly` (zero data leaves the device) with built-in offline analytical queries
 *   and safe proposed edits that ALWAYS preview exact PEM/Total deltas before 1-step undoable apply.
 * - Optional external/local LLM provider (OpenAI-compatible / Ollama) gated by explicit data-sharing scope
 *   and live byte-for-byte payload preview.
 */
export const BudgetAssistantDialog: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;
  let inputRef!: HTMLInputElement;
  let abortCtrl: AbortController | null = null;
  let nextTurnId = 1;

  const [tab, setTab] = createSignal<'chat' | 'privacy'>('chat');
  const [config, setConfig] = createSignal<AssistantPrivacyConfig>(loadAssistantConfig());
  // API key stays strictly in memory (never written to localStorage, BC3 or .datos5d).
  const [apiKey, setApiKey] = createSignal('');
  const [prompt, setPrompt] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [turns, setTurns] = createSignal<ChatTurn[]>([
    {
      id: nextTurnId++,
      role: 'assistant',
      text: t('costTools.assistant.welcomeMessage')
    }
  ]);

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => {
      abortCtrl?.abort();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    });
    dialogRef?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  const payloadPreview = createMemo(() => buildExternalPayload(props.read, config()));
  const canUseExternal = createMemo(
    () => config().scope !== 'localOnly' && /^https?:\/\//i.test(config().endpointUrl.trim())
  );

  const persistConfig = (next: AssistantPrivacyConfig) => {
    setConfig(next);
    const res = saveAssistantConfig(next);
    if (!res.ok) {
      setNotice({ kind: 'error', text: t('costTools.assistant.notSavedNotice') });
    } else {
      setNotice({ kind: 'info', text: t('costTools.assistant.privacySavedNotice') });
    }
  };

  const sendQuery = async (textOverride?: string) => {
    const q = (textOverride ?? prompt()).trim();
    if (!q || busy()) return;
    setPrompt('');
    setNotice(null);
    setTurns((prev) => [...prev, { id: nextTurnId++, role: 'user', text: q }]);

    if (!canUseExternal()) {
      const { budget } = props.read;
      const reply = runLocalAssistant(q, props.read, getIntlLocale());
      setTurns((prev) => [...prev, { id: nextTurnId++, role: 'assistant', text: reply.text, reply, budget }]);
      return;
    }

    setBusy(true);
    abortCtrl = new AbortController();
    const asked = props.read;
    try {
      const reply = await queryExternalAssistant({
        prompt: q,
        read: asked,
        config: config(),
        apiKey: apiKey(),
        locale: getIntlLocale(),
        signal: abortCtrl.signal
      });
      setTurns((prev) => [...prev, { id: nextTurnId++, role: 'assistant', text: reply.text, reply, budget: asked.budget }]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Graceful fallback note: offer local answer without leaking anything
      setNotice({ kind: 'error', text: t('costTools.assistant.externalError', { message: msg }) });
      const { budget } = props.read;
      const fallback = runLocalAssistant(q, props.read, getIntlLocale());
      setTurns((prev) => [...prev, { id: nextTurnId++, role: 'assistant', text: fallback.text, reply: fallback, budget }]);
    } finally {
      abortCtrl = null;
      setBusy(false);
    }
  };

  const handleApplyProposal = (turnId: number) => {
    const turn = turns().find((item) => item.id === turnId);
    const prop = turn?.reply?.proposal;
    if (!prop || !prop.preview.ok || turn?.applied) return;
    // Its prices are those of then: applied now, it would take back what was changed since.
    if (turn.budget !== props.read.budget) {
      setNotice({ kind: 'error', text: t('costTools.assistant.outdatedNotice') });
      return;
    }
    const refusal = props.store.edit(prop.action.change);
    if (refusal) {
      setNotice({ kind: 'error', text: t(`cost.edit.no.${refusal}` as 'cost.edit.no.notFound') });
      return;
    }
    setTurns((prev) => prev.map((item) => (item.id === turnId ? { ...item, applied: true } : item)));
    setNotice({ kind: 'info', text: t('costTools.assistant.appliedNotice') });
  };

  const handleUndo = () => {
    props.store.undoEdit();
    setNotice({ kind: 'info', text: t('costTools.assistant.undoneNotice') });
  };

  const money = (v: number) => formatMoney(v, props.read.budget);

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy()) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.assistant.dialogTitle')}
        data-testid="assistant-dialog"
        tabIndex={-1}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Sparkles size={15} />
            <span>{t('costTools.assistant.dialogTitle')}</span>
          </h2>
          <div class={styles.tabs} role="tablist" aria-label={t('costTools.assistant.dialogTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'chat'}
              class={`btn btn-xs ${tab() === 'chat' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="assistant-tab-chat"
              onClick={() => setTab('chat')}
            >
              {t('costTools.assistant.tabChat')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'privacy'}
              class={`btn btn-xs ${tab() === 'privacy' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="assistant-tab-privacy"
              onClick={() => setTab('privacy')}
            >
              {t('costTools.assistant.tabPrivacy')}
            </button>
          </div>
          <span
            class={`${styles.privacyPill} ${config().scope !== 'localOnly' ? styles.privacyExternal : ''}`}
            data-testid="assistant-privacy-pill"
          >
            <Show when={config().scope === 'localOnly'}>
              <WifiOff size={11} />
            </Show>
            <span>{t(`costTools.assistant.scopeShort_${config().scope}` as 'costTools.assistant.scopeShort_localOnly')}</span>
          </span>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="assistant-undo"
              onClick={handleUndo}
            >
              <Undo2 size={12} />
              <span>{t('costTools.assistant.undoBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.notice} ${n().kind === 'error' ? styles.noticeError : ''}`} role="status" data-testid="assistant-notice">
              <span>{n().text}</span>
              <button type="button" class="btn btn-ghost btn-xs" aria-label={t('common.close')} onClick={() => setNotice(null)}>
                <X size={12} />
              </button>
            </div>
          )}
        </Show>

        <div class={styles.content}>
          <Switch>
            <Match when={tab() === 'chat'}>
              <div class={styles.quickChips}>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="assistant-quick-summary"
                  onClick={() => void sendQuery(t('costTools.assistant.quickSummaryPrompt'))}
                >
                  {t('costTools.assistant.quickSummaryLabel')}
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="assistant-quick-top"
                  onClick={() => void sendQuery(t('costTools.assistant.quickTopPrompt'))}
                >
                  {t('costTools.assistant.quickTopLabel')}
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="assistant-quick-audit"
                  onClick={() => void sendQuery(t('costTools.assistant.quickAuditPrompt'))}
                >
                  {t('costTools.assistant.quickAuditLabel')}
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="assistant-quick-scale"
                  onClick={() => void sendQuery(t('costTools.assistant.quickScalePrompt'))}
                >
                  {t('costTools.assistant.quickScaleLabel')}
                </button>
              </div>

              <div class={styles.messages} data-testid="assistant-messages">
                <For each={turns()}>
                  {(turn) => (
                    <div class={`${styles.msg} ${turn.role === 'user' ? styles.msgUser : styles.msgBot}`}>
                      <span class={styles.msgRole}>
                        {turn.role === 'user'
                          ? t('costTools.assistant.roleUser')
                          : turn.reply?.source === 'external'
                            ? t('costTools.assistant.roleExternal')
                            : t('costTools.assistant.roleLocal')}
                      </span>
                      <pre class={styles.msgText}>{turn.text}</pre>

                      <Show when={turn.reply?.items && turn.reply.items.length > 0}>
                        <div class={styles.itemLinks}>
                          <For each={turn.reply!.items!}>
                            {(item) => (
                              <button
                                type="button"
                                class="btn btn-secondary btn-xs"
                                title={item.title}
                                onClick={() => props.store.select(item.id)}
                              >
                                {item.code}
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>

                      <Show when={turn.reply?.proposal}>
                        {(prop) => (
                          <div
                            class={`${styles.proposalBox} ${!prop().preview.ok ? styles.proposalRefused : ''}`}
                            data-testid={`assistant-proposal-${turn.id}`}
                          >
                            <strong>{prop().action.summary}</strong>
                            <Show
                              when={prop().preview.ok ? prop().preview : null}
                              fallback={
                                <span>
                                  {t(
                                    `cost.edit.no.${(prop().preview as { ok: false; refusal: string }).refusal}` as 'cost.edit.no.notFound'
                                  )}
                                </span>
                              }
                            >
                              {(okPrev) => (
                                <>
                                  <div class={styles.proposalMetrics}>
                                    <span>
                                      {t('costTools.assistant.previewPem', {
                                        before: money((okPrev() as { beforePem: number }).beforePem),
                                        after: money((okPrev() as { afterPem: number }).afterPem),
                                        delta: money((okPrev() as { deltaPem: number }).deltaPem)
                                      })}
                                    </span>
                                    <span>
                                      {t('costTools.assistant.previewTotal', {
                                        before: money((okPrev() as { beforeTotal: number }).beforeTotal),
                                        after: money((okPrev() as { afterTotal: number }).afterTotal)
                                      })}
                                    </span>
                                  </div>
                                  <div class={styles.actionsRow}>
                                    <button
                                      type="button"
                                      class="btn btn-primary btn-xs"
                                      disabled={turn.applied}
                                      data-testid="assistant-apply-proposal"
                                      onClick={() => handleApplyProposal(turn.id)}
                                    >
                                      {turn.applied
                                        ? t('costTools.assistant.appliedBtn')
                                        : t('costTools.assistant.applyBtn')}
                                    </button>
                                  </div>
                                </>
                              )}
                            </Show>
                          </div>
                        )}
                      </Show>
                    </div>
                  )}
                </For>
              </div>

              <form
                class={styles.composer}
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendQuery();
                }}
              >
                <input
                  ref={inputRef}
                  type="text"
                  class="input"
                  data-testid="assistant-input"
                  value={prompt()}
                  disabled={busy()}
                  placeholder={t('costTools.assistant.inputPlaceholder')}
                  aria-label={t('costTools.assistant.inputPlaceholder')}
                  onInput={(e) => setPrompt(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  class="btn btn-primary btn-xs"
                  disabled={busy() || !prompt().trim()}
                  data-testid="assistant-send"
                >
                  {busy() ? t('costTools.assistant.sendingBtn') : t('costTools.assistant.sendBtn')}
                </button>
              </form>
            </Match>

            <Match when={tab() === 'privacy'}>
              <div class={styles.docBox}>
                <div class={styles.sectionTitle}>{t('costTools.assistant.privacyHeading')}</div>
                <p class={styles.muted}>{t('costTools.assistant.privacyLead')}</p>

                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.assistant.scopeLabel')}</span>
                  <select
                    class="select"
                    data-testid="assistant-scope-select"
                    value={config().scope}
                    onChange={(e) => persistConfig({ ...config(), scope: e.currentTarget.value as DataSharingScope })}
                  >
                    <For each={SCOPES}>
                      {(s) => (
                        <option value={s}>
                          {t(`costTools.assistant.scope_${s}` as 'costTools.assistant.scope_localOnly')}
                        </option>
                      )}
                    </For>
                  </select>
                </label>

                <Show when={config().scope === 'selectedContext'}>
                  <div class={styles.actionsRow}>
                    <label class={styles.actionsRow}>
                      <input
                        type="checkbox"
                        checked={config().includeInternalCosts}
                        onChange={(e) => persistConfig({ ...config(), includeInternalCosts: e.currentTarget.checked })}
                      />
                      <span>{t('costTools.assistant.includeCostsLabel')}</span>
                    </label>
                    <label class={styles.actionsRow}>
                      <input
                        type="checkbox"
                        checked={config().includeTechnicalModules}
                        onChange={(e) => persistConfig({ ...config(), includeTechnicalModules: e.currentTarget.checked })}
                      />
                      <span>{t('costTools.assistant.includeModulesLabel')}</span>
                    </label>
                  </div>
                </Show>

                <Show when={config().scope !== 'localOnly'}>
                  <div class={styles.formGrid}>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>{t('costTools.assistant.endpointLabel')}</span>
                      <input
                        type="url"
                        class="input"
                        data-testid="assistant-endpoint-input"
                        placeholder={t('costTools.assistant.endpointPlaceholder')}
                        value={config().endpointUrl}
                        onChange={(e) => persistConfig({ ...config(), endpointUrl: e.currentTarget.value })}
                      />
                    </label>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>{t('costTools.assistant.modelLabel')}</span>
                      <input
                        type="text"
                        class="input"
                        placeholder={t('costTools.assistant.modelPlaceholder')}
                        value={config().model}
                        onChange={(e) => persistConfig({ ...config(), model: e.currentTarget.value })}
                      />
                    </label>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>{t('costTools.assistant.apiKeyLabel')}</span>
                      <input
                        type="password"
                        class="input"
                        autocomplete="off"
                        placeholder={t('costTools.assistant.apiKeyPlaceholder')}
                        value={apiKey()}
                        onInput={(e) => setApiKey(e.currentTarget.value)}
                      />
                    </label>
                  </div>
                  <p class={styles.muted}>
                    <AlertTriangle size={12} /> {t('costTools.assistant.apiKeyMemoryNote')}
                  </p>
                </Show>
              </div>

              <div class={styles.docBox}>
                <div class={styles.sectionTitle}>
                  {t('costTools.assistant.payloadPreviewHeading', {
                    size: formatBytes(payloadPreview().bytes)
                  })}
                </div>
                <Show
                  when={payloadPreview().allowed}
                  fallback={
                    <p class={styles.muted} data-testid="assistant-payload-blocked">
                      {t('costTools.assistant.payloadBlockedNote')}
                    </p>
                  }
                >
                  <pre class={styles.payloadPre} data-testid="assistant-payload-preview">
                    {payloadPreview().payloadText}
                  </pre>
                </Show>
              </div>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
};
