import type { UpdateChannel, UpdatePort, UpdateStatus } from '../../domain/updater/UpdatePort';

interface WebViewBridge {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

function bridgeOf(win: unknown): WebViewBridge | null {
  if (!win || typeof win !== 'object') return null;
  const chrome = (win as { chrome?: { webview?: unknown } }).chrome;
  const webview = chrome?.webview as Partial<WebViewBridge> | undefined;
  return webview && typeof webview.postMessage === 'function' && typeof webview.addEventListener === 'function'
    ? (webview as WebViewBridge)
    : null;
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/**
 * Desktop implementation of `UpdatePort` talking to the Win32 + WebView2 shell (`desktop/src/host.rs`).
 * Uses message IDs starting at 2_000_000_000 to stay disjoint from `DesktopFilePort` and `NativeKernelAdapter`.
 */
export class DesktopUpdatePort implements UpdatePort {
  readonly supported = true;
  private nextId = 2_000_000_000;
  private readonly waiting = new Map<number, Pending>();
  private readonly listeners = new Set<(status: UpdateStatus) => void>();
  private readonly host: WebViewBridge | null;

  constructor(host: WebViewBridge | null = bridgeOf(typeof window !== 'undefined' ? window : undefined)) {
    this.host = host;
    this.host?.addEventListener('message', (event) => this.onMessage(event.data));
  }

  async getState(): Promise<UpdateStatus> {
    return (await this.call('updaterGetState')) as UpdateStatus;
  }

  async setChannel(channel: UpdateChannel): Promise<UpdateStatus> {
    return (await this.call('updaterSetChannel', { channel })) as UpdateStatus;
  }

  async checkForUpdates(): Promise<UpdateStatus> {
    return (await this.call('updaterCheck')) as UpdateStatus;
  }

  async installUpdate(): Promise<void> {
    await this.call('updaterInstall');
  }

  onStatus(listener: (status: UpdateStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private call(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.host) {
      return Promise.reject(new Error('Desktop host unavailable.'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.host!.postMessage({ id, cmd, args });
    });
  }

  private onMessage(raw: unknown): void {
    const msg = typeof raw === 'string' ? safeJson(raw) : raw;
    if (!msg || typeof msg !== 'object') return;
    const record = msg as Record<string, unknown>;
    if (record.event === 'updater-status' && record.status && typeof record.status === 'object') {
      const status = record.status as UpdateStatus;
      for (const listener of this.listeners) {
        listener(status);
      }
      return;
    }
    if (typeof record.id !== 'number') return;
    const pending = this.waiting.get(record.id);
    if (!pending) return;
    this.waiting.delete(record.id);
    if (record.ok === true) {
      pending.resolve(record.result);
    } else {
      pending.reject(new Error(typeof record.error === 'string' ? record.error : 'Update error.'));
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
