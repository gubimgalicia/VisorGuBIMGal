import { createSignal, type Accessor } from 'solid-js';
import { writeBc3 } from '../../../domain/cost/bc3Write';
import { emptyBudget } from '../../../domain/cost/editBudget';
import type { FilePort } from '../../../domain/files/FilePort';
import { saveBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { diffBudgets } from '../../../domain/cost/budgetPatch';
import { t } from '../../i18n';
import type { BudgetStore } from '../../stores/budgetStore';
import { formatMoney } from './costFormat';
import { writtenText } from './budgetTools';

export interface FileNotice {
  text: string;
  failed: boolean;
}

/** What makes a file of the open budget, or a budget out of nothing. */
export interface BudgetFiles {
  saving: Accessor<boolean>;
  save: () => void;
  create: (title: string) => void;
  notice: Accessor<FileNotice | null>;
  dismissNotice: () => void;
  /** GUID of the element selected in the 3D view. */
  picked: Accessor<string | null>;
}

const fileName = (name: string): string => {
  const stem = name.replace(/\.[^.]{1,5}$/, '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').trim();
  return `${stem || t('cost.edit.newName')}.bc3`;
};

/** No other budget has it: two new ones are not two versions of the same work. */
const newCode = (now = new Date()): string => `P${now.toISOString().replace(/\D/g, '').slice(2, 14)}`;

export function newBudgetFile(title: string): File {
  const { bytes } = writeBc3(emptyBudget(newCode(), title), { charset: 'UTF-8' });
  return new File([bytes as Uint8Array<ArrayBuffer>], fileName(title));
}

export function createBudgetFiles(host: { store: BudgetStore; filePort: Pick<FilePort, 'saveFile'>; picked: Accessor<string | null> }): BudgetFiles {
  const { store } = host;
  const [saving, setSaving] = createSignal(false);
  const [notice, setNotice] = createSignal<FileNotice | null>(null);

  const save = async (): Promise<void> => {
    const { source, read, base, revision } = store.getState();
    if (!source || !read || !base || saving()) return;
    setSaving(true);
    setNotice(null);
    const name = fileName(source.name);
    const fail = (): void => {
      setNotice({ text: t('cost.certNotSaved', { name }), failed: true });
    };
    try {
      const bytes = new Uint8Array(await source.file.arrayBuffer());
      const saved = await saveBudgetInWorker(bytes, source.charset ?? undefined, diffBudgets(base.budget, read.budget));
      if (!saved) return fail();
      const written = await host.filePort.saveFile({
        defaultName: name,
        content: saved.bytes,
        mimeType: 'application/octet-stream',
        filterName: t('costTools.bc3Export.filterName'),
        extensions: ['bc3']
      });
      if (!written) return;
      const wrong = saved.different.length > 0 || saved.pem !== null;
      // It may have been changed, or closed, while it was being written.
      if (!wrong && store.getState().base === base) store.markSaved(revision);
      const money = (value: number) => formatMoney(value, read.budget);
      const said = [
        t('cost.edit.savedIn', { name }),
        ...(saved.different.length > 0 ? [t('cost.edit.savedDifferent', { count: saved.different.length, first: saved.different.slice(0, 3).join(', ') })] : []),
        ...(saved.pem ? [t('cost.edit.savedPem', { now: money(saved.pem.now), read: money(saved.pem.read) })] : [])
      ];
      const changed = writtenText(saved.warnings);
      setNotice({ text: [...said, changed].filter(Boolean).join(' '), failed: wrong || changed !== null });
    } catch (err) {
      console.error('Budget file:', err);
      fail();
    } finally {
      setSaving(false);
    }
  };

  return {
    saving,
    save: () => void save(),
    create: (title) => void store.open(newBudgetFile(title)),
    notice,
    dismissNotice: () => setNotice(null),
    picked: host.picked
  };
}
