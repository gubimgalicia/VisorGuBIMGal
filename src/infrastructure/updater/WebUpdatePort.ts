import type { UpdateChannel, UpdatePort, UpdateStatus } from '../../domain/updater/UpdatePort';

const UNSUPPORTED: UpdateStatus = {
  supported: false,
  channel: 'stable',
  currentVersion: '',
  state: 'idle'
};

export class WebUpdatePort implements UpdatePort {
  readonly supported = false;

  async getState(): Promise<UpdateStatus> {
    return { ...UNSUPPORTED };
  }

  async setChannel(_channel: UpdateChannel): Promise<UpdateStatus> {
    return { ...UNSUPPORTED };
  }

  async checkForUpdates(): Promise<UpdateStatus> {
    return { ...UNSUPPORTED };
  }

  async installUpdate(): Promise<void> {}

  onStatus(_listener: (status: UpdateStatus) => void): () => void {
    return () => {};
  }
}
