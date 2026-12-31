import type { Bc3WriteWarning } from '../../../domain/cost/bc3Write';
import { roundTo } from '../../../domain/cost/measurement';
import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from 'solid-js';
import {
  certifiedPem,
  evaluateCertification,
  matchCertification,
  nextCertified,
  proposeCertificationFromProgress,
  type Bc3CertificationLimit,
  type Certification
} from '../../../domain/cost/certification';
import { elementFractions } from '../../../domain/cost/certifiedLines';
import { compareBudgetWithModel, type ModelElementQuantities, type QuantityComparisonResult } from '../../../domain/cost/compareQuantities';
import type { BcfTopic } from '../../../domain/bcf/bcfTypes';
import type { PlanMonth } from '../../../domain/cost/cashFlow';
import { leavesOf, type CostLinks } from '../../../domain/cost/costLinks';
import type { CostAllocation } from '../../../domain/cost/costTasks';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { ColorSchemeResult } from '../../../domain/display/displayTypes';
import type { FilePort, SaveFileOptions } from '../../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../../domain/models/ModelRecord';
import type { EarnedValue } from '../../../domain/schedule4d/earnedValue';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import type { ConstructionSchedule } from '../../../domain/schedule4d/types';
import { readBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { t } from '../../i18n';
import { formatMoney } from './costFormat';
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
/** Without its pictures, which are heavy. */
export type TopicName = Pick<BcfTopic, 'guid' | 'title' | 'topicStatus'>;

export interface BudgetTools {
  hasModels: Accessor<boolean>;
  colors: Accessor<BudgetColors>;
  setColors: (colors: BudgetColors) => void;
  comparison: Accessor<Comparison | null>;
  compare: () => void;
  stopComparing: () => void;
  /** Null paints them no more. */
  showElements: (guids: readonly string[] | null) => void;
  /** Elements chosen in the 3D view to certify their lines. Null: they are not being chosen. */
  picking: Accessor<readonly string[] | null>;
  setPicking: (guids: readonly string[] | null) => void;
  certifications: Accessor<readonly Certification[]>;
  certification: Accessor<Certification | null>;
  previous: Accessor<Certification | null>;
  /** Null when no item has a task: there is no progress to take. */
  propose: Accessor<(() => void) | null>;
  addCertification: () => void;
  importCertification: (file: File) => void;
  exportCertification: (file: { bytes: Uint8Array; filename: string; warnings: readonly Bc3WriteWarning[]; bc3Limitations?: readonly Bc3CertificationLimit[] }) => void;
  /** Earned value of the 4D plan when available (for G3 final cost forecast EAC). */
  earnedValue: Accessor<EarnedValue | null>;
  /** What the plan does in each month, in money. Null without a plan that is linked to the budget. */
  planMonths: Accessor<readonly PlanMonth[] | null>;
  /** BCF issues of the project, to link the tests that fail. The viewer's window has them, and is the one that saves them. */
  topics: Accessor<readonly TopicName[]>;
  addTopic: (topic: BcfTopic) => void;
  /** Saves any binary or text file (e.g. PDF reports or Excel workbooks) through the host FilePort. */
  saveFile?: (options: SaveFileOptions) => Promise<boolean>;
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

/** What a saved file has that is not as it was. Null when nothing changed. */
export function writtenText(warnings: readonly Bc3WriteWarning[]): string | null {
  const said = warnings.map(({ kind, count }) => t(`cost.written.${kind}`, { count }));
  return said.length > 0 ? said.join(' ') : null;
}

/** Items with no GUID in the open models, and the elements that name them in their `BC3` property. */
export function guidsByProperty(
  read: ReadBudget,
  links: CostLinks,
  index: ReadonlyMap<ModelId, ModelElements>
): Map<string, readonly string[]> {
  const { byCode, guids: open } = elementsOfSteps([], {}, index).open;
  return new Map(
    leavesOf(read.budget.root).flatMap((item) => {
      // A model exported again may have other GUIDs. The property is still there.
      const guids = links.guids.get(item.id)?.some((g) => open.has(g)) ? undefined : byCode.get(item.code);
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
    current: certification.quantities,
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
  earnedValue: Accessor<EarnedValue | null>;
  planMonths: Accessor<readonly PlanMonth[] | null>;
  topics: Accessor<readonly TopicName[]>;
  addTopic: (topic: BcfTopic) => void;
  /** GUID of the element selected in the 3D view. */
  picked: Accessor<string | null>;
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
  const [picking, setPicking] = createSignal<readonly string[] | null>(null);
  createEffect(
    on(
      host.picked,
      (guid) => {
        const mine = untrack(picking);
        if (mine && guid && !mine.includes(guid)) setPicking([...mine, guid]);
      },
      { defer: true }
    )
  );
  // Choosing goes on while there is somewhere to say it.
  createEffect(on(host.active, (active) => !active && setPicking(null)));
  const hidden = createMemo(() => new Set(host.models().filter((m) => !m.visible).map((m) => m.id)));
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
    const wanted = host.active() && read() !== null && (colors() !== 'item' || shown() !== null || picking() !== null);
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
    // While choosing, only what is chosen has a colour, unless there is nothing yet.
    const chosen = picking()?.length ? picking() : null;
    const guids = chosen ?? shown();
    if (guids) {
      const wanted = new Set(guids);
      const matches = Object.fromEntries(
        [...models].map(([id, { byGuid }]) => [id, [...byGuid].flatMap(([guid, expressId]) => (wanted.has(guid) ? [expressId] : []))])
      );
      const found = Object.values(matches).reduce((sum, ids) => sum + ids.length, 0);
      return itemColors({ itemId: '', matches, found, missing: 0, byProperty: false }, t(chosen ? 'cost.certLines.legend' : 'costTools.compare.statusDiffers'));
    }
    const counted = new Set<string>();
    const elements = [...models].reverse().flatMap(([modelId, { byGuid }]) =>
      [...byGuid].map(([globalId, expressId]) => {
        const uncounted = hidden().has(modelId) || counted.has(globalId);
        if (!uncounted) counted.add(globalId);
        return { modelId, expressId, globalId, uncounted };
      })
    );
    const extraGuidsByItemId = guidsByProperty(now, known, models);
    if (colors() === 'cost') return buildCostColorScheme({ elements, ...now, extraGuidsByItemId });
    const current = certification();
    if (colors() !== 'certification' || !current) return null;
    return buildCertificationColorScheme({
      elements,
      budget: now.budget,
      certifiedFractionByItemId: evaluateCertification(now.budget, now.amounts, current).fractionByItemId,
      lineFractions: elementFractions(now.budget, current),
      extraGuidsByItemId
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
  // The elements of the comparison make way for those of the item that the user goes to.
  createEffect(on(useStoreSelector(store, (s) => s.selectedId), (id) => id !== null && setShown(null), { defer: true }));
  createEffect(on(read, () => (setNotice(null), setPicking(null)), { defer: true }));
  // What is chosen is for one certification, while it can be changed.
  createEffect(on(createMemo(() => (certification()?.closed ? null : (certification()?.number ?? null))), () => setPicking(null), { defer: true }));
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
    if (!now || !allocation || !schedule || !current || current.closed || allocation.byItem.size === 0) return null;
    return () => {
      const next = proposal(now, allocation, schedule, current, previous());
      if (!store.putCertification(next, current.number)) return;
      const left = Object.keys(certification()?.lines ?? {});
      const count = Object.keys(current.lines ?? {}).filter((id) => !left.includes(id)).length;
      setNotice(count > 0 ? { text: t('cost.certLines.leftByPlan', { count }), failed: false } : null);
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
      const lastClosed = certifications().filter((c) => c.closed).at(-1)?.number ?? 0;
      // Nor does it go before a closed one, which counts from the one before it.
      const taken = found.certification.number < lastClosed || certifications().some((c) => c.number === found.certification.number);
      const number = taken ? nextNumber() : found.certification.number;
      const certification = { ...found.certification, number };
      store.putCertification(certification);
      // Its prices may be others: here everything is valued with those of the budget.
      const { currency, decimals } = now.budget;
      const inFile = result.value.amounts.pem;
      const here = certifiedPem(now.budget, now.amounts, certification);
      const differs = Math.abs(inFile - here) > 0.01 * (1 + Object.keys(certification.quantities).length);
      const money = (value: number) => formatMoney(roundTo(value, 2), { currency, decimals });
      const said = [
        t('cost.certImported', { number }),
        ...(differs ? [t('cost.certOtherAmount', { file: money(inFile), here: money(here) })] : []),
        ...(taken ? [t('cost.certRenumbered', { number: found.certification.number })] : []),
        ...(found.isType3 ? [] : [t('cost.certNotType3')]),
        ...(found.unmatchedItems.length > 0 ? [t('cost.certUnmatched', { count: found.unmatchedItems.length })] : [])
      ];
      setNotice({ text: said.join(' '), failed: found.unmatchedItems.length > 0 || !found.isType3 || differs });
    } catch (err) {
      console.error('Certification:', err);
      fail();
    }
  };
  const exportCertification = async ({ bytes, filename, warnings, bc3Limitations }: Parameters<BudgetTools['exportCertification']>[0]): Promise<void> => {
    setNotice(null);
    try {
      const saved = await host.filePort.saveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/octet-stream',
        filterName: t('costTools.bc3Export.filterName'),
        extensions: ['bc3']
      });
      const changed = writtenText(warnings);
      const limText =
        bc3Limitations && bc3Limitations.length > 0
          ? t('costTools.closing.bc3LimitsWarning', {
              items: bc3Limitations.map((l) => t(`costTools.closing.bc3Limit_${l}` as 'costTools.closing.bc3Limit_closedStatus')).join(', ')
            })
          : null;
      if (saved) setNotice({ text: [t('cost.certExported', { filename }), changed, limText].filter(Boolean).join(' '), failed: changed !== null || limText !== null });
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
    picking,
    setPicking: (guids) => {
      const now = host.picked();
      // The one that is already selected is the first.
      setPicking(picking() === null && guids && now ? [now] : guids);
    },
    certifications,
    certification,
    previous,
    propose,
    addCertification: () => {
      const last = certifications().at(-1);
      store.putCertification({
        number: nextNumber(),
        date: host.schedule()?.status_date ?? todayIsoUtc(),
        // They are cumulative: the next one starts where the last one ended (never copying `closed`).
        ...nextCertified(last ?? { quantities: {} }),
        ...(last?.materialsOnSite ? { materialsOnSite: last.materialsOnSite.map((m) => ({ ...m })) } : {})
      });
    },
    importCertification: (file) => void importCertification(file),
    earnedValue: host.earnedValue,
    planMonths: host.planMonths,
    topics: host.topics,
    addTopic: host.addTopic,
    exportCertification: (file) => void exportCertification(file),
    saveFile: (options) => host.filePort.saveFile(options),
    notice,
    dismissNotice: () => setNotice(null)
  };
}

