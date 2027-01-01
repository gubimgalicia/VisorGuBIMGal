const LOCK_NAME = 'visor-gubim-scene';
/** Set while models are being restored: still there at the next start, the tab died doing it. */
const RESTORING_KEY = 'visor-gubim-restoring';

const TICK_MS = 100;

/**
 * Aborts after `ms` in which the page could answer. While it is busy starting the clock stands still: the lock may
 * have been given to it meanwhile, and it has not had the time to hear of it.
 */
function idleTimeout(ms: number): AbortSignal {
  const control = new AbortController();
  let left = Math.ceil(ms / TICK_MS);
  const tick = (): void => {
    if (--left < 0) control.abort();
    else setTimeout(tick, TICK_MS);
  };
  setTimeout(tick, TICK_MS);
  return control.signal;
}

/**
 * One tab at a time keeps the scene: two would overwrite each other's models. A reload waits for
 * the page it replaces to let go; another tab goes on without.
 */
export function holdScene(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.locks) return Promise.resolve(true);
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const waitMs = entry?.type === 'reload' ? 3000 : 300;
  return new Promise((resolve) => {
    const take = (): Promise<never> => {
      resolve(true);
      // Held until the page goes.
      return new Promise(() => {});
    };
    // Claim an uncontended lock without a timeout so a busy startup cannot abort it;
    // only wait with a timeout when another page actually holds the lock.
    navigator.locks
      .request(LOCK_NAME, { ifAvailable: true }, (lock) => (lock ? take() : false))
      .then((got) => {
        if (got !== false) return;
        return navigator.locks.request(LOCK_NAME, { signal: idleTimeout(waitMs) }, () => take());
      })
      .catch(() => resolve(false));
  });
}

export const restoringMark = {
  isSet: (): boolean => {
    try {
      return localStorage.getItem(RESTORING_KEY) !== null;
    } catch {
      return false;
    }
  },
  set: (on: boolean): void => {
    try {
      if (on) localStorage.setItem(RESTORING_KEY, '1');
      else localStorage.removeItem(RESTORING_KEY);
    } catch {
      // Without storage a restore that kills the tab is tried again: nothing to do about it.
    }
  }
};
