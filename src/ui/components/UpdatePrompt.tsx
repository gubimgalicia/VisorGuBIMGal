import { createEffect, createMemo, createSignal, onCleanup, Show, type Component } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Download } from './icons';
import { t } from '../i18n';
import { downloadPercent, ensureInitialized, installUpdate, updateStatus } from './UpdateControl';
import { CLICK_GUARD_MS, isQuiet, versionToOffer } from './updateTiming';
import styles from './UpdatePrompt.module.css';

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'keydown'] as const;

function isEditing(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));
}

/**
 * Pop-up of the desktop app for a new signed version. «Later» puts it off until the next start or
 * the next version; the header button stays.
 */
export const UpdatePrompt: Component = () => {
  ensureInitialized();
  const [open, setOpen] = createSignal(false);
  const [postponed, setPostponed] = createSignal<string | null>(null);
  /** The update was started here, so a failure is told here too. */
  const [started, setStarted] = createSignal(false);
  const [version, setVersion] = createSignal('');
  let openedAt = -Infinity;

  const offer = createMemo(() => versionToOffer(updateStatus(), postponed()));
  const state = createMemo(() => updateStatus().state);
  const failed = () => started() && state() === 'error';
  const working = () => state() === 'downloading' || state() === 'installing';

  createEffect(() => {
    const next = offer();
    if (!next || open()) return;
    const since = performance.now();
    let last = since;
    /** A mouse button is down, even if the mouse is still: the model is being turned. */
    let held = false;
    const onInput = (e: Event) => {
      last = performance.now();
      if (e instanceof PointerEvent) held = e.type !== 'pointercancel' && e.buttons !== 0;
    };
    for (const name of INPUT_EVENTS) window.addEventListener(name, onInput, { capture: true, passive: true });
    const timer = setInterval(() => {
      const now = performance.now();
      if (held || !isQuiet(now - last, isEditing(), now - since)) return;
      // «About» shows the same update, and walking holds the mouse.
      if (document.querySelector('[aria-modal="true"]') || document.pointerLockElement) return;
      setVersion(next);
      openedAt = now;
      setOpen(true);
    }, 250);
    onCleanup(() => {
      clearInterval(timer);
      for (const name of INPUT_EVENTS) window.removeEventListener(name, onInput, { capture: true });
    });
  });

  // Hidden during the download: a failure brings it back.
  createEffect(() => {
    if (failed()) setOpen(true);
  });

  // The channel was changed, or the update started from «About» while this was open.
  createEffect(() => {
    if (open() && !started() && state() !== 'available') setOpen(false);
  });

  const close = () => {
    setPostponed(version());
    if (!working()) setStarted(false);
    setOpen(false);
  };

  const onButton = (action: () => void) => () => {
    if (performance.now() - openedAt >= CLICK_GUARD_MS) action();
  };

  const install = () => {
    setStarted(true);
    void installUpdate();
  };

  return (
    <Show when={open()}>
      <Portal>
        <dialog
          ref={(el) =>
            queueMicrotask(() => {
              if (!el.isConnected) return;
              el.showModal();
              // Not on a button: a key pressed at this moment must not start the update.
              el.focus();
            })
          }
          class={styles.dialog}
          tabIndex={-1}
          aria-labelledby="update-prompt-title"
          data-testid="update-prompt"
          on:keydown={(e: KeyboardEvent) => e.stopPropagation()}
          on:close={close}
        >
          <h2 id="update-prompt-title" class={styles.title}>
            <Download size={16} />
            <span>{t('updater.availableSummary', { version: version() })}</span>
          </h2>
          <div class={styles.body}>
            <Show
              when={!working()}
              fallback={
                <>
                  <p role="status">
                    {state() === 'installing'
                      ? t('updater.installing')
                      : t('updater.downloading', { percent: downloadPercent(updateStatus()) })}
                  </p>
                  <progress max={100} value={state() === 'installing' ? 100 : downloadPercent(updateStatus())} />
                </>
              }
            >
              <p>{t('updater.promptCurrent', { version: updateStatus().currentVersion })}</p>
              <Show when={updateStatus().update?.notes}>
                <p class={styles.notes}>{updateStatus().update?.notes}</p>
              </Show>
              <Show when={failed()}>
                <p role="alert" class={styles.error}>
                  {t('updater.installFailed', { message: updateStatus().error ?? '' })}
                </p>
              </Show>
            </Show>
            <p>{t('updater.promptRestart')}</p>
          </div>
          <div class={styles.actions}>
            <button type="button" class="btn btn-secondary" data-testid="update-prompt-later" onClick={onButton(close)}>
              {working() ? t('updater.hide') : t('updater.later')}
            </button>
            <Show when={!working()}>
              <button type="button" class="btn btn-primary" data-testid="update-prompt-install" onClick={onButton(install)}>
                <Download size={14} />
                <span>{failed() ? t('updater.retry') : t('updater.installNow')}</span>
              </button>
            </Show>
          </div>
        </dialog>
      </Portal>
    </Show>
  );
};
