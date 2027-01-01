import type { UpdateStateKind, UpdateStatus } from '../../domain/updater/UpdatePort';

/**
 * When the update pop-up appears. No SolidJS (`test/t224-update-timing-test.mjs`).
 */

/** An app left open hears of a new version within this time. */
export const RECHECK_MS = 60 * 60 * 1000;
/** The pop-up waits for this long without a click, a key or a mouse move. */
export const QUIET_MS = 1500;
/** Someone who keeps turning the model never stops for that long: after this wait, a short pause will do. */
export const PATIENCE_MS = 5000;
export const SHORT_QUIET_MS = 400;
/** The buttons of the pop-up ignore the click that was already on its way to the model. */
export const CLICK_GUARD_MS = 500;
/** The pause with the cursor in a text field: someone may be thinking what to write. */
export const QUIET_EDITING_MS = 10_000;

/**
 * A failed check forgets the update that the last one found, so an app that already offers one does
 * not ask again.
 */
export function shouldRecheck(state: UpdateStateKind): boolean {
  return state === 'idle' || state === 'up-to-date' || state === 'error';
}

/** `postponed`: the version that the user put off since the app started. */
export function versionToOffer(status: UpdateStatus, postponed: string | null): string | null {
  if (!status.supported || status.state !== 'available') return null;
  const version = status.update?.availableVersion;
  return version && version !== postponed ? version : null;
}

/** «Update now» restarts the app: it must not come up under a click or a key meant for something else. */
export function isQuiet(sinceLastInput: number, editing: boolean, waited = 0): boolean {
  if (editing) return sinceLastInput >= QUIET_EDITING_MS;
  return sinceLastInput >= (waited >= PATIENCE_MS ? SHORT_QUIET_MS : QUIET_MS);
}
