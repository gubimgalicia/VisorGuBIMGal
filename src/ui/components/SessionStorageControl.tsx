import { createSignal, onMount, Show, type Component } from 'solid-js';
import { Trash2 } from './icons';
import { sessionPersistence, type SessionSummary } from '../../infrastructure/storage/sessionDb';
import { clearSessionAndReset } from '../stores/sessionSync';
import { t } from '../i18n';

/**
 * Displays what local IndexedDB session data is stored in this browser
 * (open models, saved views, BCF topics, clash rules, UI layout) and allows clearing it.
 */
export const SessionStorageControl: Component = () => {
  const [summary, setSummary] = createSignal<SessionSummary | null>(null);
  const [busy, setBusy] = createSignal(false);

  const refresh = () => {
    sessionPersistence
      .getSummary()
      .then((res) => setSummary(res))
      .catch(() => setSummary(null));
  };

  onMount(refresh);

  const clearSession = async () => {
    setBusy(true);
    try {
      await clearSessionAndReset();
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const hasData = () => {
    const s = summary();
    return (
      s !== null &&
      s.available &&
      (s.modelsCount > 0 || s.viewsCount > 0 || s.bcfTopicsCount > 0 || s.selectionSetsCount > 0 || s.hasClashPrefs || s.hasUiPrefs || s.hasWork)
    );
  };

  const label = () => {
    const s = summary();
    if (s === null || !s.available) return t('session.unavailable');
    const kept = t('session.summary', { models: s.modelsCount, views: s.viewsCount, topics: s.bcfTopicsCount });
    return s.hasWork ? `${kept} ${t('session.work')}` : kept;
  };

  return (
    <div
      class="session-storage-control"
      data-testid="session-storage-control"
      style={{
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        'font-size': '12px',
        color: 'var(--text-muted)'
      }}
    >
      <span title={t('session.tooltip')} data-testid="session-summary">
        {label()}
      </span>
      <Show when={hasData()}>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          data-testid="session-clear-btn"
          onClick={() => void clearSession()}
          disabled={busy()}
          title={t('session.clearTitle')}
        >
          <Trash2 size={14} />
          <span>{t('session.clearLabel')}</span>
        </button>
      </Show>
    </div>
  );
};
