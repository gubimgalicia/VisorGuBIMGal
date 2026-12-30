import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from 'solid-js';
import {
  evaluateCertification,
  matchCertification,
  proposeCertificationFromProgress,
  type Certification
} from '../../../domain/cost/certification';
import { compareBudgetWithModel, type ModelElementQuantities, type QuantityComparisonResult } from '../../../domain/cost/compareQuantities';
import { leavesOf, type CostLinks } from '../../../domain/cost/costLinks';
import type { CostAllocation } from '../../../domain/cost/costTasks';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { ColorSchemeResult } from '../../../domain/display/displayTypes';
import type { FilePort } from '../../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../../domain/models/ModelRecord';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import type { ConstructionSchedule } from '../../../domain/schedule4d/types';
import { readBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { t } from '../../i18n';
import type { BudgetStore } from '../../stores/budgetStore';
import { useStoreSelector } from '../../stores/useStore';
import { elementsOfSteps, itemColors, type ModelElements } from '../../viewer/budgetElements';
import { buildCertificationColorScheme, buildCostColorScheme } from '../../viewer/costColors';
import { collectQtoRows, type QtoElementRow } from '../../viewer/qtoEngine';

/** What the budget paints in the 3D view while its panel is open. */
export type BudgetColors = 'item' | 'cost' | 'certification';

export type Comparison =
  | { status: 'running'; done: number; total: number }
  | { status: 'done'; result: QuantityComparisonResult }
  | { status: 'failed' };

/** What the panel can do with the open budget, besides looking at it. */
export interface BudgetTools {
  hasModels: Accessor<boolean>;
  colors: Accessor<BudgetColors>;
  setColors: (colors: BudgetColors) => void;
  comparison: Accessor<Comparison | null>;
  compare: () => void;
  stopComparing: () => void;
  showElements: (guids: readonly string[]) => void;
  certifications: Accessor<readonly Certification[]>;
  certification: Accessor<Certification | null>;
  previous: Accessor<Certification | null>;
  /** Null when no item has a task: there is no progress to take. */
  propose: Accessor<(() => void) | null>;
  addCertification: () => void;
  importCertification: (file: File) => void;
  exportCertification: (file: { bytes: Uint8Array; filename: string }) => void;
  /** What the last file imported or saved had to say. */
  notice: Accessor<{ text: string; failed: boolean } | null>;
  dismissNotice: () => void;
}

/** Only figures that can be trusted: an open mesh has no volume. */
export function modelQuantities(rows: readonly QtoElementRow[]): Map<string, ModelElementQuantities> {
  const byGuid = new Map<string, ModelElementQuantities>();
  for (const row of rows) {
    if (!row.globalId) continue;
    const noVolume = row.qaStatus === 'open-mesh' || row.qaStatus === 'no-geometry';
    // As in the plan, the same GUID in two open models belongs to the last one.
    byGuid.set(row.globalId, {
      volume: noVolume ? undefined : row.volume,
      usableArea: row.usableArea,
      usableLength: row.usableLength,
      usableWeight: row.usableWeight,
      doubtfulVolume: row.qaStatus === 'divergence' || row.qaStatus === 'rejected'
    });
  }
  return byGuid;
}

/** Elements that the budget does not name by GUID, and that name the item in their `BC3` property. */
export function guidsByProperty(
  read: ReadBudget,
  links: CostLinks,
  index: ReadonlyMap<ModelId, ModelElements>
): Map<string, readonly string[]> {
  const { byCode } = elementsOfSteps([], {}, index).open;
  return new Map(
    leavesOf(read.budget.root).flatMap((item) => {
      const guids = links.guids.has(item.id) ? undefined : byCode.get(item.code);
      return guids?.length ? [[item.id, guids] as const] : [];
    })
  );
}

/**
 * The progress of the plan as the next state of a certification. Items without a task keep what they have:
 * the plan says nothing of them, and somebody may have written it by hand.
 */
export function proposal(
  read: ReadBudget,
  allocation: CostAllocation,
  schedule: ConstructionSchedule,
  certification: Certification,
  previous: Certification | null
): Certification {
  const proposed = proposeCertificationFromProgress(read.budget, allocation, schedule.steps, {
    ...certification,
    previous,
    percentItems: read.amounts.percentItems
  });
  const unplanned = Object.entries(certification.quantities).filter(([id]) => !allocation.byItem.has(id));
  return { ...certification, quantities: { ...proposed.quantities, ...Object.fromEntries(unplanned) } };
}

export function createBudgetTools(host: {
  store: BudgetStore;
  /** The panel is on screen. */
  active: Accessor<boolean>;
  read: Accessor<ReadBudget | null>;
  links: Accessor<CostLinks | null>;
  models: Accessor<readonly ModelRecord[]>;
  spatialTrees: Accessor<Record<ModelId, SpatialTree>>;
  indexElements: (
    models: ReadonlyArray<{ id: ModelId; tree: SpatialTree | null }>
  ) => Promise<Map<ModelId, ModelElements>>;
  kernel: Pick<KernelPort, 'getElementDetails' | 'elementMesh'>;
  schedule: Accessor<ConstructionSchedule | null>;
  allocation: Accessor<CostAllocation | null>;
  filePort: Pick<FilePort, 'saveFile'>;
}): BudgetTools & { scheme: Accessor<ColorSchemeResult | null> } {
  const { store, read, links } = host;
  const ready = createMemo(() => host.models().filter((m) => m.status === 'ready'), [], {
    // Showing or hiding a model changes its record, and not what it has inside.
    equals: (a, b) => a.length === b.length && a.every((m, i) => m.id === b[i].id)
  });
  const [colors, setColors] = createSignal<BudgetColors>('item');
  const [index, setIndex] = createSignal<Map<ModelId, ModelElements> | null>(null);
  const [shown, setShown] = createSignal<readonly string[] | null>(null);
  const [comparison, setComparison] = createSignal<Comparison | null>(null);
  const [notice, setNotice] = createSignal<{ text: string; failed: boolean } | null>(null);
  const treesOf = () => {
    const trees = host.spatialTrees();
    return ready().map((m) => ({ id: m.id, tree: trees[m.id] ?? null }));
  };

  const certifications = useStoreSelector(store, (s) => s.certifications);
  const chosen = useStoreSelector(store, (s) => s.certification);
  const certification = createMemo(() => certifications().find((c) => c.number === chosen()) ?? null);
  const previous = createMemo(() => certifications().filter((c) => c.number < (chosen() ?? 0)).at(-1) ?? null);

  // --- 3D colours -----------------------------------------------------------
  let ticket = 0;
  createEffect(() => {
    const mine = ++ticket;
    const wanted = host.active() && read() !== null && (colors() !== 'item' || shown() !== null);
    const models = treesOf();
    if (!wanted || models.length === 0) {
      setIndex(null);
      return;
    }
    void host.indexElements(models).then(
      (found) => mine === ticket && setIndex(found),
      (err: unknown) => {
        // A model closed meanwhile starts this again.
        if (mine !== ticket) return;
        setIndex(null);
        console.error('Budget colours:', err);
      }
    );
  });
  const scheme = createMemo((): ColorSchemeResult | null => {
    const now = read();
    const known = links();
    const models = index();
    if (!now || !known || !models) return null;
    const guids = shown();
    if (guids) {
      const wanted = new Set(guids);
      const matches = Object.fromEntries(
        [...models].map(([id, { byGuid }]) => [id, [...byGuid].flatMap(([guid, expressId]) => (wanted.has(guid) ? [expressId] : []))])
      );
      const found = Object.values(matches).reduce((sum, ids) => sum + ids.length, 0);
      return itemColors({ itemId: '', matches, found, missing: 0, byProperty: false }, t('costTools.compare.statusDiffers'));
    }
    const elements = [...models].flatMap(([modelId, { byGuid }]) =>
      [...byGuid].map(([globalId, expressId]) => ({ modelId, expressId, globalId }))
    );
    if (colors() === 'cost') return buildCostColorScheme({ elements, ...now });
    const current = certification();
    if (colors() !== 'certification' || !current) return null;
    return buildCertificationColorScheme({
      elements,
      budget: now.budget,
      certifiedFractionByItemId: evaluateCertification(now.budget, now.amounts, current).fractionByItemId,
      extraGuidsByItemId: guidsByProperty(now, known, models)
    });
  });

  // --- Comparison with the model --------------------------------------------
  let running: AbortController | null = null;
  const stopComparing = () => {
    running?.abort();
    running = null;
    setComparison(null);
    setShown(null);
  };
  // What was measured belongs to that budget and those models.
  createEffect(on([read, ready], stopComparing, { defer: true }));
  createEffect(on(read, () => setNotice(null), { defer: true }));
  createEffect(on(certifications, (list) => list.length === 0 && setColors((c) => (c === 'certification' ? 'item' : c))));
  onCleanup(() => running?.abort());

  const compare = async (): Promise<void> => {
    const now = read();
    const known = links();
    if (!now || !known || ready().length === 0) return;
    stopComparing();
    const { signal } = (running = new AbortController());
    setComparison({ status: 'running', done: 0, total: 0 });
    try {
      const models = await host.indexElements(treesOf());
      const extraGuidsByItemId = guidsByProperty(now, known, models);
      const linked = new Set([...known.byGuid.keys(), ...[...extraGuidsByItemId.values()].flat()]);
      const rows = await collectQtoRows({
        models: ready(),
        spatialTrees: host.spatialTrees(),
        kernel: host.kernel,
        includeHiddenModels: true,
        // Measuring takes time: only what the budget speaks of.
        allowedByModel: Object.fromEntries(
          [...models].map(([id, { byGuid }]) => [id, [...byGuid].flatMap(([guid, expressId]) => (linked.has(guid) ? [expressId] : []))])
        ),
        onProgress: (done, total) => !signal.aborted && setComparison({ status: 'running', done, total }),
        signal
      });
      if (signal.aborted) return;
      setComparison({
        status: 'done',
        result: compareBudgetWithModel(now.budget, now.amounts, modelQuantities(rows), { extraGuidsByItemId })
      });
    } catch (err) {
      if (signal.aborted) return;
      console.error('Budget comparison:', err);
      setComparison({ status: 'failed' });
    }
  };

  // --- Certifications --------------------------------------------------------
  const nextNumber = () => (certifications().at(-1)?.number ?? 0) + 1;
  const propose = createMemo(() => {
    const now = read();
    const allocation = host.allocation();
    const schedule = host.schedule();
    const current = certification();
    if (!now || !allocation || !schedule || !current || allocation.byItem.size === 0) return null;
    return () => {
      const next = proposal(now, allocation, schedule, current, previous());
      store.putCertification(next, current.number);
    };
  });
  const importCertification = async (file: File): Promise<void> => {
    const now = read();
    if (!now) return;
    setNotice(null);
    const fail = (): void => {
      setNotice({ text: t('cost.certUnreadable', { name: file.name }), failed: true });
    };
    try {
      const result = await readBudgetInWorker(new Uint8Array(await file.arrayBuffer()), undefined, new AbortController().signal);
      // The budget may have been closed meanwhile.
      if (read() !== now) return;
      if (!result.ok) return fail();
      const found = matchCertification(result.value.budget, now.budget);
      if (Object.keys(found.certification.quantities).length === 0) {
        setNotice({ text: t('cost.certNothing', { name: file.name }), failed: true });
        return;
      }
      // Nothing is replaced: it takes the next number when its own is in use.
      const taken = certifications().some((c) => c.number === found.certification.number);
      const number = taken ? nextNumber() : found.certification.number;
      store.putCertification({ ...found.certification, number });
      const said = [
        t('cost.certImported', { number }),
        ...(taken ? [t('cost.certRenumbered', { number: found.certification.number })] : []),
        ...(found.isType3 ? [] : [t('cost.certNotType3')]),
        ...(found.unmatchedItems.length > 0 ? [t('cost.certUnmatched', { count: found.unmatchedItems.length })] : [])
      ];
      setNotice({ text: said.join(' '), failed: found.unmatchedItems.length > 0 || !found.isType3 });
    } catch (err) {
      console.error('Certification:', err);
      fail();
    }
  };
  const exportCertification = async ({ bytes, filename }: { bytes: Uint8Array; filename: string }): Promise<void> => {
    setNotice(null);
    try {
      const saved = await host.filePort.saveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/octet-stream',
        filterName: t('costTools.bc3Export.filterName'),
        extensions: ['bc3']
      });
      if (saved) setNotice({ text: t('qto.exportedStatus', { filename }), failed: false });
    } catch (err) {
      console.error('Certification:', err);
      setNotice({ text: t('cost.certNotSaved', { name: filename }), failed: true });
    }
  };

  return {
    scheme,
    hasModels: () => ready().length > 0,
    colors,
    setColors: (next) => {
      setShown(null);
      setColors(next);
    },
    comparison,
    compare: () => void compare(),
    stopComparing,
    showElements: (guids) => setShown(guids),
    certifications,
    certification,
    previous,
    propose,
    addCertification: () => {
      const last = certifications().at(-1);
      store.putCertification({
        number: nextNumber(),
        date: host.schedule()?.status_date ?? todayIsoUtc(),
        // They are cumulative: the next one starts where the last one ended.
        quantities: { ...last?.quantities }
      });
    },
    importCertification: (file) => void importCertification(file),
    exportCertification: (file) => void exportCertification(file),
    notice,
    dismissNotice: () => setNotice(null)
  };
}

