import { createSignal, Show, type Component } from 'solid-js';
import { Download, RefreshCw, ShieldCheck } from './icons';
import type { UpdateChannel, UpdateStatus } from '../../domain/updater/UpdatePort';
import { updatePort } from '../../infrastructure/composition';
import { t } from '../i18n';
import { RECHECK_MS, shouldRecheck } from './updateTiming';

const [status, setStatus] = createSignal<UpdateStatus>({
  supported: updatePort.supported,
  channel: 'stable',
  currentVersion: '',
  state: 'idle'
});
const [manualErrorVisible, setManualErrorVisible] = createSignal(false);

export { status as updateStatus };

let initialized = false;

export function ensureInitialized(): void {
  if (initialized || !updatePort.supported) return;
  initialized = true;
  updatePort.onStatus((next) => setStatus(next));
  void updatePort
    .getState()
    .then((initial) => {
      setStatus(initial);
      // Silent startup check: only surface updates, never nag offline users on launch.
      if (initial.state === 'idle') {
        void updatePort.checkForUpdates().catch(() => {});
      }
    })
    .catch(() => {});
  setInterval(() => {
    if (shouldRecheck(status().state)) void updatePort.checkForUpdates().catch(() => {});
  }, RECHECK_MS);
}

/** Downloads, verifies and installs the update that was found; the app then restarts. */
export async function installUpdate(): Promise<void> {
  setManualErrorVisible(true);
  try {
    await updatePort.installUpdate();
  } catch (err) {
    setStatus((prev) => ({
      ...prev,
      state: 'error',
      error: err instanceof Error ? err.message : String(err)
    }));
  }
}

export function downloadPercent(st: UpdateStatus): number {
  const p = st.progress;
  if (!p || p.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((p.downloaded / p.total) * 100)));
}

function channelLabel(channel: UpdateChannel): string {
  return channel === 'beta' ? t('updater.channelBeta') : t('updater.channelStable');
}

function formatUpdaterError(raw: string | undefined): string {
  if (!raw) return '';
  if (raw === 'signing-key-missing') return t('updater.signingKeyMissing');
  return t('updater.errorPrefix', { message: raw });
}

interface UpdateBadgeProps {
  onOpenAbout: () => void;
}

/**
 * Subtle version tag displayed next to the brand title in the desktop header bar.
 */
export const AppVersionTag: Component = () => {
  ensureInitialized();
  return (
    <Show when={status().supported && status().currentVersion}>
      <span
        data-testid="app-version-tag"
        title={t('updater.versionLabel', { version: status().currentVersion })}
        style={{
          'font-size': '11px',
          'font-family': 'var(--font-mono)',
          color: 'var(--text-muted)',
          'padding-left': '2px',
          'user-select': 'none'
        }}
      >
        {t('updater.versionShort', { version: status().currentVersion })}
      </span>
    </Show>
  );
};

/**
 * Compact header notification pill shown only on desktop when a signed update is available,
 * downloading, or installing. Clicking opens the About dialog with release notes and the install action.
 */
export const UpdateHeaderBadge: Component<UpdateBadgeProps> = (props) => {
  ensureInitialized();

  const visible = () => {
    const st = status();
    return (
      st.supported &&
      (st.state === 'available' || st.state === 'downloading' || st.state === 'installing')
    );
  };

  const label = () => {
    const st = status();
    if (st.state === 'downloading') {
      return t('updater.downloading', { percent: downloadPercent(st) });
    }
    if (st.state === 'installing') {
      return t('updater.installing');
    }
    const ver = st.update?.availableVersion ?? '';
    return st.channel === 'beta'
      ? t('updater.availableBadgeBeta', { version: ver })
      : t('updater.availableBadge', { version: ver });
  };

  return (
    <Show when={visible()}>
      <button
        type="button"
        class="btn btn-primary btn-sm"
        data-testid="update-available-btn"
        onClick={() => props.onOpenAbout()}
        title={t('updater.availableTitle', {
          version: status().update?.availableVersion ?? '',
          channel: channelLabel(status().channel)
        })}
      >
        <Download size={13} />
        <span>{label()}</span>
      </button>
    </Show>
  );
};

/**
 * Desktop update controls rendered inside the About dialog: current version, Stable/Beta channel
 * selector, manual update check, verified Ed25519 update prompt, and download progress.
 */
export const UpdateControl: Component = () => {
  ensureInitialized();

  const busy = () => {
    const s = status().state;
    return s === 'checking' || s === 'downloading' || s === 'installing';
  };

  const onChannelChange = async (next: string) => {
    if (next !== 'stable' && next !== 'beta') return;
    setManualErrorVisible(true);
    try {
      const updated = await updatePort.setChannel(next);
      setStatus(updated);
      const checked = await updatePort.checkForUpdates();
      setStatus(checked);
    } catch (err) {
      setStatus((prev) => ({
        ...prev,
        state: 'error',
        error: err instanceof Error ? err.message : String(err)
      }));
    }
  };

  const onCheck = async () => {
    setManualErrorVisible(true);
    try {
      const checked = await updatePort.checkForUpdates();
      setStatus(checked);
    } catch (err) {
      setStatus((prev) => ({
        ...prev,
        state: 'error',
        error: err instanceof Error ? err.message : String(err)
      }));
    }
  };

  return (
    <Show when={status().supported}>
      <div
        class="updater-control"
        data-testid="updater-control"
        style={{
          display: 'flex',
          'flex-direction': 'column',
          gap: '8px',
          padding: '10px 16px',
          'border-top': '1px solid var(--surface-panel)',
          'background-color': 'var(--surface-panel)',
          'font-size': '12px',
          color: 'var(--text-secondary)'
        }}
      >
        <div
          style={{
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'space-between',
            'flex-wrap': 'wrap',
            gap: '8px'
          }}
        >
          <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
            <ShieldCheck size={14} color="var(--accent-text)" />
            <strong style={{ color: 'var(--text-primary)' }}>{t('updater.sectionTitle')}</strong>
            <Show when={status().currentVersion}>
              <span style={{ color: 'var(--text-muted)' }}>
                {t('updater.versionLabel', { version: status().currentVersion })}
              </span>
            </Show>
          </div>
          <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
            <label style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
              <span>{t('updater.channelLabel')}</span>
              <select
                class="header-locale-select"
                data-testid="updater-channel-select"
                aria-label={t('updater.channelAriaLabel')}
                value={status().channel}
                disabled={busy()}
                onChange={(e) => void onChannelChange(e.currentTarget.value)}
              >
                <option value="stable">{t('updater.channelStable')}</option>
                <option value="beta">{t('updater.channelBeta')}</option>
              </select>
            </label>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-testid="updater-check-btn"
              disabled={busy()}
              onClick={() => void onCheck()}
            >
              <RefreshCw size={12} />
              <span>{status().state === 'checking' ? t('updater.checking') : t('updater.checkNow')}</span>
            </button>
          </div>
        </div>

        <Show when={status().state === 'up-to-date'}>
          <div style={{ color: 'var(--text-muted)' }}>{t('updater.upToDate')}</div>
        </Show>

        <Show when={status().state === 'available' && status().update}>
          <div
            style={{
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'space-between',
              gap: '10px',
              padding: '8px 10px',
              'border-radius': '6px',
              'background-color': 'var(--surface-base)',
              border: '1px solid var(--border-default)'
            }}
          >
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '2px' }}>
              <strong style={{ color: 'var(--text-primary)' }}>
                {t('updater.availableSummary', { version: status().update!.availableVersion })}
              </strong>
              <Show when={status().update!.notes}>
                <span style={{ color: 'var(--text-muted)', 'white-space': 'pre-wrap' }}>
                  {status().update!.notes}
                </span>
              </Show>
            </div>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="updater-install-btn"
              onClick={() => void installUpdate()}
            >
              <Download size={13} />
              <span>{t('updater.installNow')}</span>
            </button>
          </div>
        </Show>

        <Show when={status().state === 'downloading'}>
          <div style={{ color: 'var(--accent-text)' }}>
            {t('updater.downloading', { percent: downloadPercent(status()) })}
          </div>
        </Show>

        <Show when={status().state === 'installing'}>
          <div style={{ color: 'var(--accent-text)' }}>{t('updater.installing')}</div>
        </Show>

        <Show when={status().state === 'error' && manualErrorVisible() && status().error}>
          <div style={{ color: '#f87171' }}>{formatUpdaterError(status().error)}</div>
        </Show>
      </div>
    </Show>
  );
};
