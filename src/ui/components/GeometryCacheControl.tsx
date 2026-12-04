import { createSignal, onMount, Show, type Component } from 'solid-js';
import { Trash2 } from './icons';
import { kernel } from '../../infrastructure/composition';
import { cacheUsage, clearCache } from '../../infrastructure/kernel/geometryCache';
import { formatNumber, t } from '../i18n';

const megabytes = (bytes: number) =>
  t('cache.megabytes', {
    value: formatNumber(bytes / 1048576, { maximumFractionDigits: 1 })
  });

/**
 * What the geometry cache holds in this browser, and a way to empty it. Reopening a cached model
 * replays its geometry instead of evaluating it; the files never leave the browser.
 */
export const GeometryCacheControl: Component = () => {
  const [usage, setUsage] = createSignal<{ models: number; bytes: number } | null>(null);
  const [busy, setBusy] = createSignal(false);

  const refresh = () => {
    const readUsage = kernel.getCacheUsage ? () => kernel.getCacheUsage!() : cacheUsage;
    readUsage()
      .then((res) => setUsage(res))
      .catch(() => setUsage(null));
  };

  onMount(refresh);

  const empty = async () => {
    setBusy(true);
    try {
      if (kernel.clearCache) await kernel.clearCache();
      else await clearCache();
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const label = () => {
    const u = usage();
    return u === null
      ? t('cache.unavailable')
      : t('cache.summary', { count: u.models, size: megabytes(u.bytes) });
  };

  return (
    <div
      class="geometry-cache"
      style={{
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        'font-size': '12px',
        color: 'var(--text-muted)'
      }}
    >
      <span title={t('cache.tooltip')}>{label()}</span>
      <Show when={usage() !== null && usage()!.models > 0}>
        <button
          class="btn btn-ghost"
          onClick={() => void empty()}
          disabled={busy()}
          title={t('cache.emptyTitle')}
        >
          <Trash2 size={14} />
          <span>{t('common.empty')}</span>
        </button>
      </Show>
    </div>
  );
};
