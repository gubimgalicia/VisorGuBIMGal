import { createSignal, onCleanup, onMount, type Accessor } from 'solid-js';

const PING_INTERVAL_MS = 2000;
/** Unanswered pings before the viewer counts as gone: loading a large IFC can block it for a while. */
const MAX_UNANSWERED_PINGS = 5;

/**
 * Whether the viewer that opened this window is still there. After it goes, the window keeps asking: a
 * viewer that comes back is found.
 */
export function createWindowLink(host: {
  /** Asks for everything there is to show. */
  ready: () => void;
  ping: () => void;
  closing: () => void;
  /** Something has come to show. */
  has: () => boolean;
}): { connected: Accessor<boolean>; heard: (kind: string, brings: boolean) => void } {
  const [connected, setConnected] = createSignal(true);
  // Counting pings rather than time: browsers slow the timers of a hidden window down.
  let unanswered = 0;

  onMount(() => {
    host.ready();
    const timer = window.setInterval(() => {
      if (unanswered >= MAX_UNANSWERED_PINGS) setConnected(false);
      unanswered++;
      if (host.has()) host.ping();
      else host.ready();
    }, PING_INTERVAL_MS);
    const onPageHide = () => host.closing();
    // A page restored from the back/forward cache has already said goodbye.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) host.ready();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    onCleanup(() => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      host.closing();
    });
  });

  return {
    connected,
    /** A message of the viewer. `brings`: with everything there is to show. */
    heard(kind, brings) {
      if (kind === 'host-closing') {
        setConnected(false);
        return;
      }
      unanswered = 0;
      if (connected()) return;
      // Back after an interruption: what is on screen may be out of date.
      if (!brings) host.ready();
      setConnected(true);
    }
  };
}
