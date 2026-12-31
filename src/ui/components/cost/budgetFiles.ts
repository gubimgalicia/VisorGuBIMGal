import { createSignal, type Accessor } from 'solid-js';
import { writeBc3 } from '../../../domain/cost/bc3Write';
import { countExtras } from '../../../domain/cost/budgetExtras';
import { emptyBudget } from '../../../domain/cost/editBudget';
import { EXTRAS_EXTENSION, openingExtras, readExtras, writeExtras } from '../../../domain/cost/extrasFile';
import type { FilePort } from '../../../domain/files/FilePort';
import { saveBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { diffBudgets } from '../../../domain/cost/budgetPatch';
import type { Budget } from '../../../domain/cost/types';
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
  /** What the BC3 has no place for, into a file of its own. */
  saveData: () => void;
  /** What such a file has takes the place of what the budget has. It is a change, and it is undone. */
  openData: (file: File) => void;
  create: (title: string) => void;
  notice: Accessor<FileNotice | null>;
  dismissNotice: () => void;
  /** GUID of the element selected in the 3D view. */
  picked: Accessor<string | null>;
}

/** What the budget has and its BC3 does not, in words. Null when there is nothing. */
export function extrasText(budget: Pick<Budget, 'extras'>): string | null {
  const found = countExtras(budget.extras).map(([table, count]) => t(`cost.extras.tables.${table}`, { count }));
  return found.length > 0 ? found.join(', ') : null;
}

const fileName = (name: string, extension = 'bc3'): string => {
  const stem = name.replace(/\.[^.]{1,5}$/, '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').trim();
  return `${stem || t('cost.edit.newName')}.${extension}`;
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
      // Whoever sends the BC3, or keeps only that, has to know what stays here.
      const extras = extrasText(read.budget);
      const left = extras && t('cost.extras.notInBc3', { what: extras });
      setNotice({ text: [...said, changed, left].filter(Boolean).join(' '), failed: wrong || changed !== null || left !== null });
    } catch (err) {
      console.error('Budget file:', err);
      fail();
    } finally {
      setSaving(false);
    }
  };

  const saveData = async (): Promise<void> => {
    const { source, read, base, revision } = store.getState();
    const what = read && extrasText(read.budget);
    if (!source || !read || !what || saving()) return;
    setSaving(true);
    setNotice(null);
    const name = fileName(source.name, EXTRAS_EXTENSION);
    try {
      const written = await host.filePort.saveFile({
        defaultName: name,
        content: await writeExtras(read.budget),
        mimeType: 'application/octet-stream',
        filterName: t('cost.extras.filterName'),
        extensions: [EXTRAS_EXTENSION]
      });
      if (!written) return;
      if (store.getState().base === base) store.markDataSaved(revision);
      setNotice({ text: t('cost.extras.savedIn', { name, what }), failed: false });
    } catch (err) {
      console.error('Budget data:', err);
      setNotice({ text: t('cost.certNotSaved', { name }), failed: true });
    } finally {
      setSaving(false);
    }
  };

  const openData = async (file: File): Promise<void> => {
    const say = (text: string, failed: boolean): void => {
      setNotice({ text, failed });
    };
    const { name } = file;
    setNotice(null);
    try {
      const { read: before } = store.getState();
      if (!before) return say(t('cost.extras.needsBudget', { name }), true);
      const found = await readExtras(new Uint8Array(await file.arrayBuffer()));
      if ('refused' in found) return say(t(`cost.extras.refused.${found.refused}`, { name }), true);
      // It may have been changed, or closed, meanwhile.
      const { read, base } = store.getState();
      if (!read || base?.warnings !== before.warnings) return;
      const { rows, found: count, left, other } = openingExtras(read.budget, found);
      const lost = left + found.unread;
      // Nothing of ours goes away for a file that says nothing of this budget.
      if (count === 0) return say(t('cost.extras.nothing', { name }), true);
      if (rows.length > 0) {
        const refused = store.edit({ do: 'extras', rows });
        if (refused) return say(t(`cost.edit.no.${refused}`), true);
      }
      if (lost === 0) store.markDataSaved(store.getState().revision);
      const what = extrasText(store.getState().read!.budget) ?? '';
      const said = [
        t('cost.extras.opened', { name, what }),
        ...(other ? [t('cost.extras.other', { title: found.budget.title || found.budget.code })] : []),
        ...(left > 0 ? [t('cost.extras.left', { count: left })] : []),
        ...(found.unread > 0 ? [t('cost.extras.unread', { count: found.unread })] : [])
      ];
      say(said.join(' '), other || lost > 0);
    } catch (err) {
      console.error('Budget data:', err);
      say(t('cost.unreadable', { name }), true);
    }
  };

  return {
    saving,
    save: () => void save(),
    saveData: () => void saveData(),
    openData: (file) => void openData(file),
    create: (title) => void store.open(newBudgetFile(title)),
    notice,
    dismissNotice: () => setNotice(null),
    picked: host.picked
  };
}
