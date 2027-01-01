/** What the viewer and a window of its own, the planner or the budget, need to talk to each other. */

/** Minimal BroadcastChannel-compatible interface so tests can inject an in-memory bus. */
export interface BroadcastChannelLike {
  postMessage(data: unknown): void;
  close(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type ChannelFactory = (name: string) => BroadcastChannelLike;

export interface BridgeTransport<TOut, TIn> {
  send(msg: TOut): void;
  onMessage(listener: (msg: TIn) => void): () => void;
  dispose(): void;
}

export type WindowView = 'gantt' | 'budget';

/** The address of a window of the viewer, on the channel that joins them. */
export function buildWindowUrl(baseHref: string, view: WindowView, channelId: string): string {
  const url = new URL(baseHref);
  url.searchParams.set('view', view);
  url.searchParams.set('channel', channelId);
  return url.toString();
}

function isEnvelope(raw: unknown): raw is { source: string; msg: { kind: string } } {
  if (!raw || typeof raw !== 'object') return false;
  const { source, msg } = raw as Record<string, unknown>;
  return typeof source === 'string' && typeof msg === 'object' && msg !== null && typeof (msg as Record<string, unknown>).kind === 'string';
}

function defaultChannelFactory(name: string): BroadcastChannelLike {
  if (typeof BroadcastChannel !== 'undefined') {
    const native = new BroadcastChannel(name);
    let currentHandler: ((ev: { data: unknown }) => void) | null = null;
    return {
      postMessage(data: unknown) {
        native.postMessage(data);
      },
      close() {
        currentHandler = null;
        native.onmessage = null;
        native.close();
      },
      get onmessage() {
        return currentHandler;
      },
      set onmessage(handler: ((ev: { data: unknown }) => void) | null) {
        currentHandler = handler;
        native.onmessage = handler ? (ev) => handler({ data: ev.data }) : null;
      }
    };
  }
  // Safe no-op fallback for non-browser environments without an injected test bus.
  return {
    postMessage() {},
    close() {},
    onmessage: null
  };
}

/**
 * One side of a typed bridge over BroadcastChannel. Ignores what its own role says, so loopback never
 * triggers self-handling, and what comes from any other role than `peer`.
 */
export function createBridge<TOut, TIn>(
  channelName: string,
  role: string,
  peer: string,
  factory: ChannelFactory = defaultChannelFactory
): BridgeTransport<TOut, TIn> {
  const channel = factory(channelName);
  const listeners = new Set<(msg: TIn) => void>();
  let disposed = false;

  channel.onmessage = (ev) => {
    if (disposed || !isEnvelope(ev.data) || ev.data.source !== peer) return;
    for (const listener of listeners) listener(ev.data.msg as TIn);
  };

  return {
    send(msg) {
      if (!disposed) channel.postMessage({ source: role, msg });
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      channel.onmessage = null;
      channel.close();
    }
  };
}

/** In-memory BroadcastChannel hub for Node unit tests (zero browser globals required). */
export function createMemoryBroadcastHub(): ChannelFactory {
  const rooms = new Map<string, Set<BroadcastChannelLike>>();
  return (name: string): BroadcastChannelLike => {
    let peers = rooms.get(name);
    if (!peers) {
      peers = new Set();
      rooms.set(name, peers);
    }
    const ch: BroadcastChannelLike = {
      onmessage: null,
      postMessage(data: unknown) {
        const cloned = structuredClone(data);
        for (const peer of peers!) {
          if (peer === ch) continue;
          peer.onmessage?.({ data: cloned });
        }
      },
      close() {
        peers!.delete(ch);
      }
    };
    peers.add(ch);
    return ch;
  };
}

const CHANNEL_KEY = 'gubim-window-channel';

/**
 * The name of the channel between this tab and its windows. It outlives a reload of the tab, so that the
 * windows find the viewer again. While the page is open nothing is stored: a copy of the tab takes the
 * storage along, and two viewers must never answer the same window.
 */
export function openWindowChannelId(): { id: string; stop: () => void } {
  const storage = (act: (s: Storage) => string | null | void): string | null => {
    try {
      return act(sessionStorage) ?? null;
    } catch {
      // Blocked: the windows do not outlive a reload.
      return null;
    }
  };
  const take = () => {
    const last = storage((s) => s.getItem(CHANNEL_KEY));
    storage((s) => s.removeItem(CHANNEL_KEY));
    return last;
  };
  const id = take() ?? `win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const onHide = () => void storage((s) => s.setItem(CHANNEL_KEY, id));
  const onShow = () => void take();
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
  }
  return {
    id,
    stop: () => {
      if (typeof window === 'undefined') return;
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
    }
  };
}
