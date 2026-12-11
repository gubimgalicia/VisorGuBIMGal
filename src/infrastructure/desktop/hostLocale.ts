import { getLocale, subscribeLocale, type LocaleId } from '../../shared/i18n';

/** What the shell's bridge offers that this needs (composition.ts passes the bridge in). */
export interface HostPoster {
  postMessage(message: unknown): void;
}

/**
 * Tells the desktop shell the page's language now and on every switch, so the messages it builds
 * itself (errors, progress phases, native dialogs; `desktop/src/i18n.rs`) match the app. The shell
 * does not reply to `setLocale`. Returns a function that stops the sync.
 */
export function syncHostLocale(
  host: HostPoster,
  read: () => LocaleId = getLocale,
  subscribe: (listener: () => void) => () => void = subscribeLocale
): () => void {
  let sent: LocaleId | null = null;
  const send = () => {
    const locale = read();
    if (locale === sent) return;
    sent = locale;
    host.postMessage({ id: 0, cmd: 'setLocale', args: { locale } });
  };
  send();
  return subscribe(send);
}
