import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import type { BudgetAmounts } from './amounts';
import { titleOf } from './budgetRows';
import { roundTo } from './measurement';
import { conceptOf, type BreakdownLine, type Budget, type BudgetItem, type BudgetRates } from './types';

/** A budget paired with its evaluated amounts (always from `budgetAmounts` / `amountsAfter`). */
export interface BudgetWithAmounts {
  budget: Budget;
  amounts: BudgetAmounts;
}

export interface CompareBudgetsOptions {
  /**
   * When true (default), items not matched by exact path (`BudgetItem.id`) are paired by concept code
   * (or alias) across chapters and flagged with `changes.moved = true`.
   */
  matchMovedByCode?: boolean;
}

export type BudgetDiffStatus = 'unchanged' | 'changed' | 'added' | 'removed';

export interface AmountDelta {
  base: number;
  other: number;
  delta: number;
  /** `delta / |base|` so the sign always matches `delta`; `null` when `base === 0`. */
  deltaPct: number | null;
}

export interface BudgetItemChangeFlags {
  quantity: boolean;
  price: boolean;
  amount: boolean;
  unit: boolean;
  summary: boolean;
  text: boolean;
  breakdown: boolean;
  moved: boolean;
  /** True when quantity, unit price, or amount changed. */
  money: boolean;
  /** True when any non-monetary attribute (unit, summary, text, breakdown, or chapter path) changed. */
  metadata: boolean;
}

export interface BudgetItemDiff {
  /** Unique stable key across the comparison (`baseId` if present, otherwise `otherId`). */
  key: string;
  status: BudgetDiffStatus;
  baseId: string | null;
  otherId: string | null;
  code: string;
  /** Non-null when paired via concept alias with a different code in `other`. */
  otherCode: string | null;
  /** Top-level chapter key in `base` (or `other` when added); `''` for root-level items. */
  chapterKey: string;
  baseChapterKey: string | null;
  otherChapterKey: string | null;
  baseChapterPath: string;
  otherChapterPath: string;
  unit: string;
  otherUnit: string;
  summary: string;
  otherSummary: string;
  baseQuantity: number;
  otherQuantity: number;
  deltaQuantity: number;
  basePrice: number;
  otherPrice: number;
  deltaPrice: number;
  baseAmount: number;
  otherAmount: number;
  deltaAmount: number;
  /** `deltaAmount / |baseAmount|`, or `null` when `baseAmount === 0`. */
  deltaAmountPct: number | null;
  /** Analytical breakdown of change for matched non-percent items: `(otherQty - baseQty) * basePrice`. */
  quantityEffect: number;
  /** Analytical breakdown of change for matched non-percent items: `otherQty * (otherPrice - basePrice)`. */
  priceEffect: number;
  isPercent: boolean;
  changes: BudgetItemChangeFlags;
}

export interface BudgetDiffCounts {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  moved: number;
  unitChanged: number;
  total: number;
}

export interface BudgetChapterDiff {
  /** Unique stable key (`baseId` if present, otherwise `otherId`, or `''` for direct root items). */
  key: string;
  status: BudgetDiffStatus;
  baseId: string | null;
  otherId: string | null;
  code: string;
  title: string;
  otherTitle: string;
  /** Depth in chapter hierarchy (0 = top-level chapter). */
  depth: number;
  /** True for the synthetic bucket holding leaf items placed directly under `root`. */
  isRootDirect: boolean;
  baseAmount: number;
  otherAmount: number;
  deltaAmount: number;
  deltaPct: number | null;
  counts: BudgetDiffCounts;
  /** Matched items that left this chapter (moved to another chapter in `other`). */
  movedOut: number;
  /** Matched items that entered this chapter (moved from another chapter in `base`). */
  movedIn: number;
  subchapters: BudgetChapterDiff[];
}

export interface BudgetTotalsDiff {
  pem: AmountDelta;
  overhead: AmountDelta;
  profit: AmountDelta;
  pec: AmountDelta;
  discount: AmountDelta;
  vat: AmountDelta;
  total: AmountDelta;
  /** Sum of `otherAmount` for added items. */
  addedAmount: number;
  /** Sum of `-baseAmount` for removed items. */
  removedAmount: number;
  /** Sum of `deltaAmount` for changed items. */
  changedAmount: number;
}

export interface RateDifference {
  field: keyof BudgetRates;
  base: number;
  other: number;
}

export interface BudgetComparison {
  items: BudgetItemDiff[];
  chapters: BudgetChapterDiff[];
  totals: BudgetTotalsDiff;
  counts: BudgetDiffCounts;
  currencyMismatch: { base: string; other: string } | null;
  ratesDiffer: RateDifference[];
  decimalsDiffer: boolean;
  priceBankWarning: { base: boolean; other: boolean };
  amountDecimals: number;
  priceDecimals: number;
}

interface LeafEntry {
  item: BudgetItem;
  topChapterId: string;
  parentChapterId: string;
  ancestorChapterIds: string[];
  chapterPath: string;
  codes: string[];
}

const RATE_FIELDS: readonly (keyof BudgetRates)[] = ['indirect', 'overhead', 'profit', 'discount', 'vat'];

function noNegZero(value: number): number {
  return value === 0 ? 0 : value;
}

function makeDelta(base: number, other: number, decimals: number): AmountDelta {
  const delta = noNegZero(roundTo(other - base, decimals));
  return {
    base,
    other,
    delta,
    deltaPct: base !== 0 ? noNegZero(delta / Math.abs(base)) : null
  };
}

function emptyCounts(): BudgetDiffCounts {
  return { added: 0, removed: 0, changed: 0, unchanged: 0, moved: 0, unitChanged: 0, total: 0 };
}

function addCount(target: BudgetDiffCounts, diff: BudgetItemDiff): void {
  target.total++;
  if (diff.status === 'added') target.added++;
  else if (diff.status === 'removed') target.removed++;
  else if (diff.status === 'changed') target.changed++;
  else target.unchanged++;
  if (diff.changes.moved) target.moved++;
  if (diff.changes.unit) target.unitChanged++;
}

function collectLeaves(budget: Budget): LeafEntry[] {
  const out: LeafEntry[] = [];
  const walk = (
    node: BudgetItem,
    topChapterId: string,
    parentChapterId: string,
    ancestorIds: string[],
    pathCodes: string[]
  ): void => {
    for (const child of node.children) {
      if (child.chapter) {
        const nextTop = topChapterId === '' ? child.id : topChapterId;
        walk(child, nextTop, child.id, [...ancestorIds, child.id], [...pathCodes, child.code]);
      } else {
        const concept = conceptOf(budget, child.concept);
        const aliases = concept?.aliases ?? [];
        const codes = [child.code, ...aliases].filter((c) => c !== '');
        out.push({
          item: child,
          topChapterId,
          parentChapterId,
          ancestorChapterIds: ancestorIds,
          chapterPath: pathCodes.join(' / '),
          codes
        });
      }
    }
  };
  walk(budget.root, '', '', [], []);
  return out;
}

function breakdownsEqual(a: readonly BreakdownLine[], b: readonly BreakdownLine[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const la = a[i];
    const lb = b[i];
    if (la.code !== lb.code) return false;
    if (Math.abs(la.factor - lb.factor) > 1e-9) return false;
    if (Math.abs(la.yield - lb.yield) > 1e-9) return false;
    const pa = la.percentCodes ?? [];
    const pb = lb.percentCodes ?? [];
    if (pa.length !== pb.length) return false;
    for (let j = 0; j < pa.length; j++) {
      if (pa[j] !== pb[j]) return false;
    }
  }
  return true;
}

function compareChapterLists(
  baseChildren: readonly BudgetItem[],
  otherChildren: readonly BudgetItem[],
  base: BudgetWithAmounts,
  other: BudgetWithAmounts,
  depth: number,
  amountDecimals: number,
  itemDiffsByBaseChapter: ReadonlyMap<string, BudgetItemDiff[]>,
  itemDiffsByOtherChapter: ReadonlyMap<string, BudgetItemDiff[]>,
  movedOutByTop: ReadonlyMap<string, number>,
  movedInByTop: ReadonlyMap<string, number>,
  otherToBaseTopKey: ReadonlyMap<string, string>
): BudgetChapterDiff[] {
  const baseChapters = baseChildren.filter((c) => c.chapter);
  const otherChapters = otherChildren.filter((c) => c.chapter);

  const otherById = new Map<string, BudgetItem>();
  for (const ch of otherChapters) otherById.set(ch.id, ch);

  const pairedOtherIds = new Set<string>();
  const pairs: Array<{ baseCh: BudgetItem | null; otherCh: BudgetItem | null }> = [];

  // Pass 1: exact chapter id
  const unmatchedBaseIdx: number[] = [];
  for (let i = 0; i < baseChapters.length; i++) {
    const bch = baseChapters[i];
    const och = otherById.get(bch.id) ?? null;
    if (och) {
      pairedOtherIds.add(och.id);
      pairs.push({ baseCh: bch, otherCh: och });
    } else {
      unmatchedBaseIdx.push(pairs.length);
      pairs.push({ baseCh: bch, otherCh: null });
    }
  }

  // Pass 2: unmatched chapters by exact code in order
  if (unmatchedBaseIdx.length > 0) {
    const otherByCode = new Map<string, BudgetItem[]>();
    for (const och of otherChapters) {
      if (pairedOtherIds.has(och.id)) continue;
      const list = otherByCode.get(och.code) ?? [];
      list.push(och);
      otherByCode.set(och.code, list);
    }
    for (const idx of unmatchedBaseIdx) {
      const bch = pairs[idx].baseCh!;
      const list = otherByCode.get(bch.code);
      const match = list?.shift();
      if (match) {
        pairedOtherIds.add(match.id);
        pairs[idx].otherCh = match;
      }
    }
  }

  // Remaining unmatched chapters from `other` are added
  for (const och of otherChapters) {
    if (!pairedOtherIds.has(och.id)) {
      pairs.push({ baseCh: null, otherCh: och });
    }
  }

  const results: BudgetChapterDiff[] = [];
  for (const { baseCh, otherCh } of pairs) {
    const key = baseCh?.id ?? otherCh!.id;
    const baseAmount = baseCh ? (base.amounts.items.get(baseCh.id)?.amount ?? 0) : 0;
    const otherAmount = otherCh ? (other.amounts.items.get(otherCh.id)?.amount ?? 0) : 0;
    const delta = makeDelta(baseAmount, otherAmount, amountDecimals);
    const title = baseCh ? titleOf(base.budget, baseCh.concept) : titleOf(other.budget, otherCh!.concept);
    const otherTitle = otherCh ? titleOf(other.budget, otherCh.concept) : '';
    const subchapters = compareChapterLists(
      baseCh?.children ?? [],
      otherCh?.children ?? [],
      base,
      other,
      depth + 1,
      amountDecimals,
      itemDiffsByBaseChapter,
      itemDiffsByOtherChapter,
      movedOutByTop,
      movedInByTop,
      otherToBaseTopKey
    );

    const counts = emptyCounts();
    const seenKeys = new Set<string>();
    const collectFrom = (list: readonly BudgetItemDiff[] | undefined) => {
      if (!list) return;
      for (const d of list) {
        if (seenKeys.has(d.key)) continue;
        seenKeys.add(d.key);
        addCount(counts, d);
      }
    };
    if (baseCh) collectFrom(itemDiffsByBaseChapter.get(baseCh.id));
    if (otherCh) collectFrom(itemDiffsByOtherChapter.get(otherCh.id));

    let movedOut = 0;
    let movedIn = 0;
    if (depth === 0) {
      movedOut = movedOutByTop.get(key) ?? 0;
      movedIn = movedInByTop.get(key) ?? 0;
      if (otherCh && otherToBaseTopKey.get(otherCh.id) === key && otherCh.id !== key) {
        movedIn += movedInByTop.get(otherCh.id) ?? 0;
      }
    }

    let status: BudgetDiffStatus;
    if (!baseCh) status = 'added';
    else if (!otherCh) status = 'removed';
    else if (
      delta.delta !== 0 ||
      title.trim() !== otherTitle.trim() ||
      counts.added > 0 ||
      counts.removed > 0 ||
      counts.changed > 0 ||
      movedOut > 0 ||
      movedIn > 0 ||
      subchapters.some((sc) => sc.status !== 'unchanged')
    ) {
      status = 'changed';
    } else {
      status = 'unchanged';
    }

    results.push({
      key,
      status,
      baseId: baseCh?.id ?? null,
      otherId: otherCh?.id ?? null,
      code: baseCh?.code ?? otherCh!.code,
      title,
      otherTitle,
      depth,
      isRootDirect: false,
      baseAmount: delta.base,
      otherAmount: delta.other,
      deltaAmount: delta.delta,
      deltaPct: delta.deltaPct,
      counts,
      movedOut,
      movedIn,
      subchapters
    });
  }
  return results;
}

/**
 * Pure domain comparison of two budgets with their evaluated amounts.
 * Stateless and UI-independent so A1 (budget comparison), A2 (contractor bids),
 * and B1 (change orders) all share the same matching and money logic.
 */
export function compareBudgets(
  base: BudgetWithAmounts,
  other: BudgetWithAmounts,
  options?: CompareBudgetsOptions
): BudgetComparison {
  const matchMovedByCode = options?.matchMovedByCode !== false;
  const amountDecimals = Math.max(Math.abs(base.budget.decimals.amount), Math.abs(other.budget.decimals.amount));
  const priceDecimals = Math.max(Math.abs(base.budget.decimals.itemPrice), Math.abs(other.budget.decimals.itemPrice));

  const baseLeaves = collectLeaves(base.budget);
  const otherLeaves = collectLeaves(other.budget);

  const otherById = new Map<string, number>();
  for (let i = 0; i < otherLeaves.length; i++) otherById.set(otherLeaves[i].item.id, i);

  const matchedOtherIdx = new Set<number>();
  const matchedPairForBase: Array<number | null> = new Array(baseLeaves.length).fill(null);

  // Pass 1: exact item path (`BudgetItem.id`)
  for (let i = 0; i < baseLeaves.length; i++) {
    const idx = otherById.get(baseLeaves[i].item.id);
    if (idx !== undefined) {
      matchedPairForBase[i] = idx;
      matchedOtherIdx.add(idx);
    }
  }

  // Pass 2: remaining unmatched leaves paired by code (first) or alias (second)
  if (matchMovedByCode) {
    const otherByExactCode = new Map<string, number[]>();
    const otherByAnyCode = new Map<string, number[]>();
    for (let i = 0; i < otherLeaves.length; i++) {
      if (matchedOtherIdx.has(i)) continue;
      const entry = otherLeaves[i];
      const exactList = otherByExactCode.get(entry.item.code) ?? [];
      exactList.push(i);
      otherByExactCode.set(entry.item.code, exactList);
      for (const code of entry.codes) {
        const anyList = otherByAnyCode.get(code) ?? [];
        anyList.push(i);
        otherByAnyCode.set(code, anyList);
      }
    }

    const popFree = (queue: number[] | undefined): number | null => {
      if (!queue) return null;
      while (queue.length > 0) {
        const candidate = queue.shift()!;
        if (!matchedOtherIdx.has(candidate)) return candidate;
      }
      return null;
    };

    // Pass 2a: exact code match first
    for (let i = 0; i < baseLeaves.length; i++) {
      if (matchedPairForBase[i] !== null) continue;
      const hit = popFree(otherByExactCode.get(baseLeaves[i].item.code));
      if (hit !== null) {
        matchedPairForBase[i] = hit;
        matchedOtherIdx.add(hit);
      }
    }

    // Pass 2b: alias match for anything still unpaired
    for (let i = 0; i < baseLeaves.length; i++) {
      if (matchedPairForBase[i] !== null) continue;
      for (const code of baseLeaves[i].codes) {
        const hit = popFree(otherByAnyCode.get(code));
        if (hit !== null) {
          matchedPairForBase[i] = hit;
          matchedOtherIdx.add(hit);
          break;
        }
      }
    }
  }

  // Map top-level chapter ids in `other` to their paired `base` chapter key when matched by code
  const baseTopChapters = base.budget.root.children.filter((c) => c.chapter);
  const otherTopChapters = other.budget.root.children.filter((c) => c.chapter);
  const baseTopById = new Set(baseTopChapters.map((c) => c.id));
  const baseTopByCode = new Map<string, string[]>();
  for (const ch of baseTopChapters) {
    const list = baseTopByCode.get(ch.code) ?? [];
    list.push(ch.id);
    baseTopByCode.set(ch.code, list);
  }
  const otherToBaseTopKey = new Map<string, string>();
  const usedBaseTop = new Set<string>();
  for (const och of otherTopChapters) {
    if (baseTopById.has(och.id)) {
      otherToBaseTopKey.set(och.id, och.id);
      usedBaseTop.add(och.id);
    }
  }
  for (const och of otherTopChapters) {
    if (otherToBaseTopKey.has(och.id)) continue;
    const candidates = baseTopByCode.get(och.code) ?? [];
    const free = candidates.find((id) => !usedBaseTop.has(id));
    if (free) {
      otherToBaseTopKey.set(och.id, free);
      usedBaseTop.add(free);
    }
  }

  const canonicalOtherTopKey = (otherTopId: string): string =>
    otherTopId === '' ? '' : (otherToBaseTopKey.get(otherTopId) ?? otherTopId);

  const items: BudgetItemDiff[] = [];
  const counts = emptyCounts();
  let addedAmount = 0;
  let removedAmount = 0;
  let changedAmount = 0;

  const itemDiffsByBaseChapter = new Map<string, BudgetItemDiff[]>();
  const itemDiffsByOtherChapter = new Map<string, BudgetItemDiff[]>();
  const rootDirectDiffs: BudgetItemDiff[] = [];
  const movedOutByTop = new Map<string, number>();
  const movedInByTop = new Map<string, number>();

  const pushDiff = (
    diff: BudgetItemDiff,
    baseAncestors: readonly string[],
    otherAncestors: readonly string[]
  ): void => {
    items.push(diff);
    addCount(counts, diff);
    for (const chId of baseAncestors) {
      const list = itemDiffsByBaseChapter.get(chId) ?? [];
      list.push(diff);
      itemDiffsByBaseChapter.set(chId, list);
    }
    for (const chId of otherAncestors) {
      const list = itemDiffsByOtherChapter.get(chId) ?? [];
      list.push(diff);
      itemDiffsByOtherChapter.set(chId, list);
    }
    if (diff.chapterKey === '' || diff.otherChapterKey === '') rootDirectDiffs.push(diff);
  };

  for (let i = 0; i < baseLeaves.length; i++) {
    const baseEntry = baseLeaves[i];
    const otherIdx = matchedPairForBase[i];
    const otherEntry = otherIdx !== null ? otherLeaves[otherIdx] : null;
    const bItem = baseEntry.item;
    const bConcept = conceptOf(base.budget, bItem.concept);
    const bFig = base.amounts.items.get(bItem.id);
    const basePrice = bFig?.price ?? 0;
    const baseAmount = bFig?.amount ?? 0;
    const baseQty = bItem.quantity;
    const baseUnit = bConcept?.unit ?? '';
    const baseSummary = titleOf(base.budget, bItem.concept);
    const baseIsPercent = base.amounts.percentItems.has(bItem.id);

    if (!otherEntry) {
      const deltaAmount = noNegZero(roundTo(-baseAmount, amountDecimals));
      removedAmount = roundTo(removedAmount + deltaAmount, amountDecimals);
      pushDiff({
        key: bItem.id,
        status: 'removed',
        baseId: bItem.id,
        otherId: null,
        code: bItem.code,
        otherCode: null,
        chapterKey: baseEntry.topChapterId,
        baseChapterKey: baseEntry.topChapterId,
        otherChapterKey: null,
        baseChapterPath: baseEntry.chapterPath,
        otherChapterPath: '',
        unit: baseUnit,
        otherUnit: '',
        summary: baseSummary,
        otherSummary: '',
        baseQuantity: baseQty,
        otherQuantity: 0,
        deltaQuantity: noNegZero(roundTo(-baseQty, 10)),
        basePrice,
        otherPrice: 0,
        deltaPrice: noNegZero(roundTo(-basePrice, priceDecimals)),
        baseAmount,
        otherAmount: 0,
        deltaAmount,
        deltaAmountPct: baseAmount !== 0 ? noNegZero(deltaAmount / Math.abs(baseAmount)) : null,
        quantityEffect: deltaAmount,
        priceEffect: 0,
        isPercent: baseIsPercent,
        changes: {
          quantity: true,
          price: false,
          amount: deltaAmount !== 0,
          unit: false,
          summary: false,
          text: false,
          breakdown: false,
          moved: false,
          money: true,
          metadata: false
        }
      }, baseEntry.ancestorChapterIds, []);
      continue;
    }

    const oItem = otherEntry.item;
    const oConcept = conceptOf(other.budget, oItem.concept);
    const oFig = other.amounts.items.get(oItem.id);
    const otherPrice = oFig?.price ?? 0;
    const otherAmount = oFig?.amount ?? 0;
    const otherQty = oItem.quantity;
    const otherUnit = oConcept?.unit ?? '';
    const otherSummary = titleOf(other.budget, oItem.concept);
    const otherIsPercent = other.amounts.percentItems.has(oItem.id);
    const isPercent = baseIsPercent || otherIsPercent;

    const deltaQuantity = noNegZero(roundTo(otherQty - baseQty, 10));
    const deltaPrice = noNegZero(roundTo(otherPrice - basePrice, priceDecimals));
    const deltaAmount = noNegZero(roundTo(otherAmount - baseAmount, amountDecimals));

    const qtyChanged = Math.abs(otherQty - baseQty) > 1e-9;
    const priceChanged = deltaPrice !== 0;
    const amountChanged = deltaAmount !== 0;
    const unitChanged = baseUnit.trim() !== otherUnit.trim();
    const summaryChanged = baseSummary.trim() !== otherSummary.trim();
    const textChanged = (bConcept?.text ?? '').trim() !== (oConcept?.text ?? '').trim();
    const breakdownChanged = !breakdownsEqual(bConcept?.breakdown ?? [], oConcept?.breakdown ?? []);
    const moved = bItem.id !== oItem.id;
    const money = qtyChanged || priceChanged || amountChanged;
    const metadata = unitChanged || summaryChanged || textChanged || breakdownChanged || moved;
    const status: BudgetDiffStatus = money || metadata ? 'changed' : 'unchanged';

    if (status === 'changed') {
      changedAmount = roundTo(changedAmount + deltaAmount, amountDecimals);
    }

    const otherTopCanonical = canonicalOtherTopKey(otherEntry.topChapterId);
    if (baseEntry.topChapterId !== otherTopCanonical) {
      movedOutByTop.set(baseEntry.topChapterId, (movedOutByTop.get(baseEntry.topChapterId) ?? 0) + 1);
      movedInByTop.set(otherTopCanonical, (movedInByTop.get(otherTopCanonical) ?? 0) + 1);
    }

    const quantityEffect = isPercent ? 0 : noNegZero(roundTo((otherQty - baseQty) * basePrice, amountDecimals));
    const priceEffect = isPercent ? 0 : noNegZero(roundTo(otherQty * (otherPrice - basePrice), amountDecimals));

    pushDiff({
      key: bItem.id,
      status,
      baseId: bItem.id,
      otherId: oItem.id,
      code: bItem.code,
      otherCode: oItem.code !== bItem.code ? oItem.code : null,
      chapterKey: baseEntry.topChapterId,
      baseChapterKey: baseEntry.topChapterId,
      otherChapterKey: otherTopCanonical,
      baseChapterPath: baseEntry.chapterPath,
      otherChapterPath: otherEntry.chapterPath,
      unit: baseUnit,
      otherUnit,
      summary: baseSummary,
      otherSummary,
      baseQuantity: baseQty,
      otherQuantity: otherQty,
      deltaQuantity,
      basePrice,
      otherPrice,
      deltaPrice,
      baseAmount,
      otherAmount,
      deltaAmount,
      deltaAmountPct: baseAmount !== 0 ? noNegZero(deltaAmount / Math.abs(baseAmount)) : null,
      quantityEffect,
      priceEffect,
      isPercent,
      changes: {
        quantity: qtyChanged,
        price: priceChanged,
        amount: amountChanged,
        unit: unitChanged,
        summary: summaryChanged,
        text: textChanged,
        breakdown: breakdownChanged,
        moved,
        money,
        metadata
      }
    }, baseEntry.ancestorChapterIds, otherEntry.ancestorChapterIds);
  }

  // Unmatched leaves in `other` are added
  for (let i = 0; i < otherLeaves.length; i++) {
    if (matchedOtherIdx.has(i)) continue;
    const otherEntry = otherLeaves[i];
    const oItem = otherEntry.item;
    const oConcept = conceptOf(other.budget, oItem.concept);
    const oFig = other.amounts.items.get(oItem.id);
    const otherPrice = oFig?.price ?? 0;
    const otherAmount = oFig?.amount ?? 0;
    const otherQty = oItem.quantity;
    const otherUnit = oConcept?.unit ?? '';
    const otherSummary = titleOf(other.budget, oItem.concept);
    const otherIsPercent = other.amounts.percentItems.has(oItem.id);
    const chapterKey = canonicalOtherTopKey(otherEntry.topChapterId);
    const deltaAmount = noNegZero(roundTo(otherAmount, amountDecimals));
    addedAmount = roundTo(addedAmount + deltaAmount, amountDecimals);

    pushDiff({
      key: `added:${oItem.id}`,
      status: 'added',
      baseId: null,
      otherId: oItem.id,
      code: oItem.code,
      otherCode: null,
      chapterKey,
      baseChapterKey: null,
      otherChapterKey: chapterKey,
      baseChapterPath: '',
      otherChapterPath: otherEntry.chapterPath,
      unit: otherUnit,
      otherUnit,
      summary: otherSummary,
      otherSummary,
      baseQuantity: 0,
      otherQuantity: otherQty,
      deltaQuantity: noNegZero(roundTo(otherQty, 10)),
      basePrice: 0,
      otherPrice,
      deltaPrice: noNegZero(roundTo(otherPrice, priceDecimals)),
      baseAmount: 0,
      otherAmount,
      deltaAmount,
      deltaAmountPct: null,
      quantityEffect: deltaAmount,
      priceEffect: 0,
      isPercent: otherIsPercent,
      changes: {
        quantity: true,
        price: false,
        amount: deltaAmount !== 0,
        unit: false,
        summary: false,
        text: false,
        breakdown: false,
        moved: false,
        money: true,
        metadata: false
      }
    }, [], otherEntry.ancestorChapterIds);
  }

  // Chapter-by-chapter comparison (exact amounts from BudgetAmounts)
  const chapters = compareChapterLists(
    base.budget.root.children,
    other.budget.root.children,
    base,
    other,
    0,
    amountDecimals,
    itemDiffsByBaseChapter,
    itemDiffsByOtherChapter,
    movedOutByTop,
    movedInByTop,
    otherToBaseTopKey
  );

  // Synthetic bucket when either budget has direct leaf items under root (outside any chapter)
  const rootDiffs = rootDirectDiffs;
  if (rootDiffs.length > 0) {
    const baseDirect = roundTo(
      base.budget.root.children
        .filter((c) => !c.chapter)
        .reduce((sum, item) => sum + (base.amounts.items.get(item.id)?.amount ?? 0), 0),
      amountDecimals
    );
    const otherDirect = roundTo(
      other.budget.root.children
        .filter((c) => !c.chapter)
        .reduce((sum, item) => sum + (other.amounts.items.get(item.id)?.amount ?? 0), 0),
      amountDecimals
    );
    const delta = makeDelta(baseDirect, otherDirect, amountDecimals);
    const rootCounts = emptyCounts();
    for (const d of rootDiffs) addCount(rootCounts, d);
    const movedOut = movedOutByTop.get('') ?? 0;
    const movedIn = movedInByTop.get('') ?? 0;
    const hasBaseDirect = base.budget.root.children.some((c) => !c.chapter);
    const hasOtherDirect = other.budget.root.children.some((c) => !c.chapter);
    const status: BudgetDiffStatus = !hasBaseDirect
      ? 'added'
      : !hasOtherDirect
        ? 'removed'
        : delta.delta !== 0 || rootCounts.added > 0 || rootCounts.removed > 0 || rootCounts.changed > 0 || movedOut > 0 || movedIn > 0
          ? 'changed'
          : 'unchanged';
    chapters.push({
      key: '',
      status,
      baseId: hasBaseDirect ? '' : null,
      otherId: hasOtherDirect ? '' : null,
      code: '',
      title: '',
      otherTitle: '',
      depth: 0,
      isRootDirect: true,
      baseAmount: delta.base,
      otherAmount: delta.other,
      deltaAmount: delta.delta,
      deltaPct: delta.deltaPct,
      counts: rootCounts,
      movedOut,
      movedIn,
      subchapters: []
    });
  }

  const totals: BudgetTotalsDiff = {
    pem: makeDelta(base.amounts.pem, other.amounts.pem, amountDecimals),
    overhead: makeDelta(base.amounts.overhead, other.amounts.overhead, amountDecimals),
    profit: makeDelta(base.amounts.profit, other.amounts.profit, amountDecimals),
    pec: makeDelta(base.amounts.pec, other.amounts.pec, amountDecimals),
    discount: makeDelta(base.amounts.discount, other.amounts.discount, amountDecimals),
    vat: makeDelta(base.amounts.vat, other.amounts.vat, amountDecimals),
    total: makeDelta(base.amounts.total, other.amounts.total, amountDecimals),
    addedAmount: noNegZero(addedAmount),
    removedAmount: noNegZero(removedAmount),
    changedAmount: noNegZero(changedAmount)
  };

  const baseCurr = base.budget.currency.trim().toUpperCase();
  const otherCurr = other.budget.currency.trim().toUpperCase();
  const currencyMismatch = baseCurr !== otherCurr ? { base: baseCurr, other: otherCurr } : null;

  const ratesDiffer: RateDifference[] = [];
  for (const field of RATE_FIELDS) {
    if (Math.abs(base.budget.rates[field] - other.budget.rates[field]) > 1e-9) {
      ratesDiffer.push({ field, base: base.budget.rates[field], other: other.budget.rates[field] });
    }
  }

  const decimalsDiffer =
    Math.abs(base.budget.decimals.amount) !== Math.abs(other.budget.decimals.amount) ||
    Math.abs(base.budget.decimals.itemPrice) !== Math.abs(other.budget.decimals.itemPrice) ||
    Math.abs(base.budget.decimals.quantity) !== Math.abs(other.budget.decimals.quantity);

  return {
    items,
    chapters,
    totals,
    counts,
    currencyMismatch,
    ratesDiffer,
    decimalsDiffer,
    priceBankWarning: {
      base: base.budget.kind === 'priceBank',
      other: other.budget.kind === 'priceBank'
    },
    amountDecimals,
    priceDecimals
  };
}

export interface ComparisonExcelLabels {
  sheetChapters: string;
  sheetItems: string;
  baseLabel: string;
  otherLabel: string;
  colCode: string;
  colChapter: string;
  colUnit: string;
  colItem: string;
  colStatus: string;
  colBaseQty: string;
  colOtherQty: string;
  colDeltaQty: string;
  colBasePrice: string;
  colOtherPrice: string;
  colDeltaPrice: string;
  colBaseAmount: string;
  colOtherAmount: string;
  colDeltaAmount: string;
  colDeltaPct: string;
  colAdded: string;
  colRemoved: string;
  colChanged: string;
  rootDirectTitle: string;
  rowPem: string;
  rowOverhead: string;
  rowProfit: string;
  rowPec: string;
  rowDiscount: string;
  rowVat: string;
  rowTotal: string;
  statusLabels: Record<BudgetDiffStatus, string>;
}

/** Exports a budget comparison to a two-sheet `.xlsx` workbook (Chapters + Items). */
export async function budgetComparisonToXlsx(
  comparison: BudgetComparison,
  labels: ComparisonExcelLabels,
  currency: string
): Promise<Uint8Array> {
  const moneyFmt = currency ? `#,##0.00 "${currency}";-#,##0.00 "${currency}"` : '#,##0.00;-#,##0.00';
  const chapterRows: XlsxCellInput[][] = comparison.chapters.map((ch) => [
    ch.code,
    ch.isRootDirect ? labels.rootDirectTitle : ch.title,
    labels.statusLabels[ch.status],
    { value: ch.baseAmount, style: 'money' },
    { value: ch.otherAmount, style: 'money' },
    { value: ch.deltaAmount, style: 'money' },
    { value: ch.deltaPct, style: 'percent' },
    { value: ch.counts.added, style: 'number' },
    { value: ch.counts.removed, style: 'number' },
    { value: ch.counts.changed, style: 'number' }
  ]);

  const pushTotal = (name: string, delta: AmountDelta, style: 'subtotal' | 'total') => {
    const moneyStyle = style === 'total' ? 'totalMoney' : 'subtotalMoney';
    const pctStyle = style === 'total' ? 'totalPercent' : 'chapterPercent';
    chapterRows.push([
      '',
      { value: name, style },
      '',
      { value: delta.base, style: moneyStyle },
      { value: delta.other, style: moneyStyle },
      { value: delta.delta, style: moneyStyle },
      { value: delta.deltaPct, style: pctStyle },
      '',
      '',
      ''
    ]);
  };

  chapterRows.push(['', '', '', '', '', '', '', '', '', '']);
  pushTotal(labels.rowPem, comparison.totals.pem, 'subtotal');
  if (comparison.totals.overhead.base !== 0 || comparison.totals.overhead.other !== 0) {
    pushTotal(labels.rowOverhead, comparison.totals.overhead, 'subtotal');
  }
  if (comparison.totals.profit.base !== 0 || comparison.totals.profit.other !== 0) {
    pushTotal(labels.rowProfit, comparison.totals.profit, 'subtotal');
  }
  if (
    comparison.totals.pec.base !== comparison.totals.pem.base ||
    comparison.totals.pec.other !== comparison.totals.pem.other
  ) {
    pushTotal(labels.rowPec, comparison.totals.pec, 'subtotal');
  }
  if (comparison.totals.discount.base !== 0 || comparison.totals.discount.other !== 0) {
    pushTotal(labels.rowDiscount, comparison.totals.discount, 'subtotal');
  }
  if (comparison.totals.vat.base !== 0 || comparison.totals.vat.other !== 0) {
    pushTotal(labels.rowVat, comparison.totals.vat, 'subtotal');
  }
  pushTotal(labels.rowTotal, comparison.totals.total, 'total');

  const itemRows: XlsxCellInput[][] = comparison.items.map((it) => [
    labels.statusLabels[it.status],
    it.baseChapterPath || it.otherChapterPath,
    it.code,
    it.unit || it.otherUnit,
    it.summary || it.otherSummary,
    { value: it.baseQuantity, style: 'quantity' },
    { value: it.otherQuantity, style: 'quantity' },
    { value: it.deltaQuantity, style: 'quantity' },
    { value: it.basePrice, style: 'price' },
    { value: it.otherPrice, style: 'price' },
    { value: it.deltaPrice, style: 'price' },
    { value: it.baseAmount, style: 'money' },
    { value: it.otherAmount, style: 'money' },
    { value: it.deltaAmount, style: 'money' },
    { value: it.deltaAmountPct, style: 'percent' }
  ]);

  const sheets: XlsxWriteSheet[] = [
    {
      name: labels.sheetChapters,
      headers: [
        labels.colCode,
        labels.colChapter,
        labels.colStatus,
        `${labels.colBaseAmount} (${labels.baseLabel})`,
        `${labels.colOtherAmount} (${labels.otherLabel})`,
        labels.colDeltaAmount,
        labels.colDeltaPct,
        labels.colAdded,
        labels.colRemoved,
        labels.colChanged
      ],
      rows: chapterRows,
      colWidths: [14, 38, 14, 16, 16, 16, 12, 10, 10, 10],
      freezeRow: 1
    },
    {
      name: labels.sheetItems,
      headers: [
        labels.colStatus,
        labels.colChapter,
        labels.colCode,
        labels.colUnit,
        labels.colItem,
        labels.colBaseQty,
        labels.colOtherQty,
        labels.colDeltaQty,
        labels.colBasePrice,
        labels.colOtherPrice,
        labels.colDeltaPrice,
        labels.colBaseAmount,
        labels.colOtherAmount,
        labels.colDeltaAmount,
        labels.colDeltaPct
      ],
      rows: itemRows,
      colWidths: [14, 18, 16, 8, 38, 12, 12, 12, 12, 12, 12, 15, 15, 15, 12],
      freezeRow: 1
    }
  ];

  return writeXlsxWorkbook(sheets, {
    numberFormats: {
      money: moneyFmt,
      price: moneyFmt
    }
  });
}
