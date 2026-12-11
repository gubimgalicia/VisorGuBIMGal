export type UpdateChannel = 'stable' | 'beta';

export interface UpdateInfo {
  channel: UpdateChannel;
  currentVersion: string;
  availableVersion: string;
  tag: string;
  pubDate: string;
  notes: string;
}

export interface UpdateDownloadProgress {
  downloaded: number;
  total: number;
}

export type UpdateStateKind =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

export interface UpdateStatus {
  supported: boolean;
  channel: UpdateChannel;
  currentVersion: string;
  state: UpdateStateKind;
  update?: UpdateInfo;
  progress?: UpdateDownloadProgress;
  error?: string;
}

/**
 * Application update port: implemented by the desktop host (WinHTTP + Ed25519 signature check)
 * and a no-op web adapter in the browser.
 */
export interface UpdatePort {
  readonly supported: boolean;
  getState(): Promise<UpdateStatus>;
  setChannel(channel: UpdateChannel): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  installUpdate(): Promise<void>;
  onStatus(listener: (status: UpdateStatus) => void): () => void;
}
