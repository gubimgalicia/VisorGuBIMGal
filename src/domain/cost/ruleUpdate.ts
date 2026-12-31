import { budgetAmounts, directCosts, priceWithIndirect, type BudgetAmounts } from './amounts';
import { leavesOf } from './costLinks';
import { titleOf } from './budgetRows';
import type { RuleEvaluationResult } from './budgetRules';
import { ADJUSTMENT, adjustmentConcept, clipOf, editBudget, isAdjustment, withPrice, type BudgetChange, type BudgetClip } from './editBudget';
import { lineValue, roundTo } from './measurement';
import { conceptOf, type Budget, type BudgetItem, type MeasurementLine } from './types';

export type RuleDiffStatus = 'changed' | 'added' | 'removed' | 'unchanged';

export interface RuleDiffRow {
  status: RuleDiffStatus;
  itemId: string;
  code: string;
  unit: string;
  summary: string;
  oldQuantity: number;
  newQuantity: number;
  quantityDelta: number;
  unitPrice: number;
  oldAmount: number;
  newAmount: number;
  /** Lines without an element, which stay. */
  manualLinesKept: number;
}

/** What the rules would do to a budget, with the budget that comes out, so that what is seen is what is done. */
export interface RuleUpdatePlan {
  rows: RuleDiffRow[];
  changedCount: number;
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  /** Items that no rule measures: nothing in them changes. */
  manualItemsPreserved: number;
  oldPem: number;
  newPem: number;
  pemDelta: number;
  /** Files that the budget was measured with and are not among these. What it has of them stays. */
  missingFiles: string[];
  /** Null: there is nothing to change. */
  change: BudgetChange | null;
  budget: Budget;
  amounts: BudgetAmounts;
}

interface Update {
  lines: readonly MeasurementLine[];
  factor?: number;
}

const byHand = (line: MeasurementLine) => line.guids.length === 0;

const add = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/**
 * What changes in a budget when its model is measured again. Only the lines with elements of the items that a
 * rule has: prices, texts, what was written by hand and every other item stay. Evaluate the rules with the
 * decimals of this budget.
 */
export function planRuleUpdate(
  budget: Budget,
  amounts: BudgetAmounts,
  evaluation: RuleEvaluationResult,
  { dropMissing = false }: { dropMissing?: boolean } = {}
): RuleUpdatePlan {
  const measured = evaluation.budget;
  const missingFiles = budget.bimFiles.filter((f) => !evaluation.files.has(f));
  /** A file that is not open may have it, and then nobody knows whether it is still there. */
  const mayBeElsewhere = missingFiles.length > 0 && !dropMissing;
  const unmeasurable = new Set(evaluation.unmeasurable.map((u) => `${u.itemCode} ${u.element.globalId.trim()}`));
  const value = (line: MeasurementLine) => roundTo(lineValue(line) ?? 0, budget.decimals.lineQuantity);

  // A chapter in several places is one: its items are measured once, and change in all of them.
  const now: BudgetItem[] = [];
  const twins = new Map<string, string[]>();
  const first = new Map<string, BudgetItem>();
  const visit = (chapter: BudgetItem) =>
    chapter.children.forEach((item, i) => {
      if (item.chapter) return visit(item);
      if (amounts.percentItems.has(item.id)) return;
      const place = `${i} ${chapter.concept}`;
      const known = first.get(place);
      if (known) return add(twins, known.id, item.id);
      first.set(place, item);
      now.push(item);
    });
  visit(budget.root);
  const nowByCode = new Map<string, BudgetItem[]>();
  for (const item of now) add(nowByCode, item.code, item);
  const news = leavesOf(measured.root);
  const newsByCode = new Map<string, BudgetItem[]>();
  for (const item of news) add(newsByCode, item.code, item);

  // --- Which item is which ---
  const claimed = new Set<string>();
  const groups: Array<{ code: string; next: BudgetItem | null; items: BudgetItem[] }> = [];
  const added: BudgetItem[] = [];
  const claim = (code: string, next: BudgetItem | null, items: BudgetItem[]) => {
    for (const i of items) claimed.add(i.id);
    groups.push({ code, next, items });
  };
  const loose: BudgetItem[] = [];
  for (const next of news) {
    const same = nowByCode.get(next.code) ?? [];
    // The same item in several chapters: when the rules do not say which, each one keeps its elements.
    const items = newsByCode.get(next.code)!.length > 1 ? same.filter((i) => i.id === next.id) : same;
    if (items.length > 0) claim(next.code, next, items);
    else loose.push(next);
  }
  const textOf = (from: Budget, item: BudgetItem) => {
    const concept = conceptOf(from, item.concept);
    return `${concept?.unit.trim()} ${concept?.summary.trim()}`.toLowerCase();
  };
  const byText = new Map<string, BudgetItem[]>();
  if (loose.length > 0) for (const item of now) if (!claimed.has(item.id) && !newsByCode.has(item.code)) add(byText, textOf(budget, item), item);
  for (const next of loose) {
    // With another code, but the same text and at least half of the elements.
    const guids = new Set(next.lines.flatMap((l) => l.guids));
    const renamed = byText.get(textOf(measured, next))?.find((item) => {
      if (claimed.has(item.id)) return false;
      const own = new Set(item.lines.flatMap((l) => l.guids));
      return [...own].filter((g) => guids.has(g)).length * 2 >= Math.max(own.size, guids.size, 1);
    });
    if (renamed) claim(next.code, next, [renamed]);
    else added.push(next);
  }
  for (const code of new Set(evaluation.perRule.map((r) => r.itemCode))) {
    const left = (nowByCode.get(code) ?? []).filter((i) => !claimed.has(i.id));
    if (left.length > 0) claim(code, null, left);
  }

  // --- The lines of each ---
  const updates = new Map<string, Update>();
  const gone: string[] = [];
  for (const { code, next, items } of groups) {
    const fresh = new Map<string, MeasurementLine>();
    const nameless: MeasurementLine[] = [];
    for (const line of next?.lines ?? []) line.guids.length > 0 ? fresh.set(line.guids[0], line) : nameless.push(line);
    const namelessNames = new Set(nameless.map((l) => l.comment));
    const home = new Map<string, BudgetItem>();
    for (const item of items) for (const l of item.lines) for (const g of l.guids) if (!home.has(g)) home.set(g, item);
    const newcomers = next && (items.find((i) => i.id === next.id) ?? items.find((i) => !i.lines.every(byHand)) ?? items[0]);
    const used = new Set<string>();
    const take = (guid: string): MeasurementLine[] => {
      const line = used.has(guid) ? undefined : fresh.get(guid);
      used.add(guid);
      return line ? [line] : [];
    };
    const stays = (guid: string) => unmeasurable.has(`${code} ${guid}`) || (mayBeElsewhere && !evaluation.guids.has(guid));

    for (const item of items) {
      const lines = item.lines.flatMap((line): MeasurementLine[] => {
        if (byHand(line)) return namelessNames.has(line.comment) ? [] : [line];
        if (line.guids.some((g) => !fresh.has(g) && stays(g))) {
          for (const g of line.guids) used.add(g);
          return [line];
        }
        const own = line.guids.filter((g) => home.get(g) === item);
        const with_ = own.flatMap(take);
        if (with_.length === 0) return [];
        const same = own.length === line.guids.length && with_.length === own.length;
        if (same && value(line) === roundTo(with_.reduce((sum, l) => sum + value(l), 0), budget.decimals.lineQuantity)) return [line];
        return with_.length === 1 ? [{ ...with_[0], comment: line.comment || with_[0].comment }] : with_;
      });
      if (item === newcomers) {
        for (const [guid] of fresh) if (!home.has(guid)) lines.push(...take(guid));
        lines.push(...nameless);
      }
      if (lines.length === 0) {
        if (item.lines.length > 0) gone.push(item.id);
        continue;
      }
      const factor = next?.factor ?? item.factor;
      const alike = lines.length === item.lines.length && lines.every((l, i) => l === item.lines[i] || saysTheSame(l, item.lines[i]));
      if (!alike || (factor ?? 1) !== (item.factor ?? 1)) updates.set(item.id, { lines, ...(factor !== undefined ? { factor } : {}) });
    }
  }

  // --- What is new, each in the chapter of its rule ---
  const chapters = new Map<string, BudgetItem>();
  const learn = (item: BudgetItem) => {
    if (item !== budget.root && !chapters.has(item.code)) chapters.set(item.code, item);
    for (const c of item.children) if (c.chapter) learn(c);
  };
  learn(budget.root);
  const clips: Array<{ parent: string; clip: BudgetClip }> = [];
  for (const chapter of measured.root.children) {
    const items = chapter.children.filter((i) => added.includes(i));
    if (items.length === 0) continue;
    const here = chapters.get(chapter.code);
    const ids = items.map((i) => i.id);
    const clip = priced(budget, amounts, evaluation, clipOf(measured, ids));
    clips.push(
      here
        ? { parent: here.id, clip }
        : { parent: '', clip: { items: [{ ...chapter, children: clip.items }], concepts: { ...clip.concepts, [chapter.concept]: conceptOf(measured, chapter.concept)! } } }
    );
  }

  const change: BudgetChange | null =
    updates.size === 0 && gone.length === 0 && clips.length === 0
      ? null
      : {
          do: 'measure',
          items: [...updates].flatMap(([id, u]) => [id, ...(twins.get(id) ?? [])].map((place) => ({ id: place, ...u }))),
          gone,
          added: clips,
          bimFiles: [...new Set([...(dropMissing ? [] : budget.bimFiles), ...evaluation.files])].sort()
        };
  const result = change ? editBudget({ budget, amounts }, change) : null;
  const after = result?.budget ?? budget;
  const afterAmounts = result ? budgetAmounts(after, amounts.basis) : amounts;

  // --- What to say ---
  const afterById = new Map(leavesOf(after.root).map((i) => [i.id, i]));
  const rowOf = (status: RuleDiffStatus, was: BudgetItem | null, is: BudgetItem | null): RuleDiffRow => {
    const [item, from, source] = is ? [is, after, afterAmounts] : [was!, budget, amounts];
    const [oldQuantity, newQuantity] = [was?.quantity ?? 0, is?.quantity ?? 0];
    return {
      status,
      itemId: was?.id ?? item.id,
      code: item.code,
      unit: conceptOf(from, item.concept)?.unit ?? '',
      summary: titleOf(from, item.concept) || item.code,
      oldQuantity,
      newQuantity,
      quantityDelta: roundTo(newQuantity - oldQuantity, budget.decimals.quantity),
      unitPrice: source.items.get(item.id)?.price ?? 0,
      oldAmount: was ? (amounts.items.get(was.id)?.amount ?? 0) : 0,
      newAmount: is ? (afterAmounts.items.get(is.id)?.amount ?? 0) : 0,
      manualLinesKept: is && was ? is.lines.filter(byHand).length : 0
    };
  };
  const moved = result?.ids.moved;
  const out = new Set(gone);
  const rows: RuleDiffRow[] = [];
  for (const { items } of groups) {
    for (const item of items) {
      if (out.has(item.id)) rows.push(rowOf('removed', item, null));
      else rows.push(rowOf(updates.has(item.id) ? 'changed' : 'unchanged', item, afterById.get(moved?.get(item.id) ?? item.id) ?? null));
    }
  }
  for (const id of result?.ids.added ?? []) {
    const item = afterById.get(id);
    if (item) rows.push(rowOf('added', null, item));
  }
  const order: Record<RuleDiffStatus, number> = { removed: 0, added: 1, changed: 2, unchanged: 3 };
  rows.sort((a, b) => order[a.status] - order[b.status]);
  const count = (status: RuleDiffStatus) => rows.filter((r) => r.status === status).length;
  return {
    rows,
    changedCount: count('changed'),
    addedCount: count('added'),
    removedCount: count('removed'),
    unchangedCount: count('unchanged'),
    manualItemsPreserved: now.length - claimed.size,
    oldPem: amounts.pem,
    newPem: afterAmounts.pem,
    pemDelta: roundTo(afterAmounts.pem - amounts.pem, budget.decimals.amount),
    missingFiles,
    change,
    budget: after,
    amounts: afterAmounts
  };
}

const saysTheSame = (a: MeasurementLine, b: MeasurementLine) =>
  a.kind === b.kind && a.comment === b.comment && a.formula === b.formula && a.dims.every((d, i) => d === b.dims[i]) && a.guids.join() === b.guids.join();

/** The items with the price of their rule, however this budget reads prices. */
function priced(budget: Budget, { basis }: BudgetAmounts, evaluation: RuleEvaluationResult, clip: BudgetClip): BudgetClip {
  const concepts = { ...clip.concepts };
  const here: Budget = { ...budget, concepts };
  const direct = directCosts(here);
  const priceOf = new Map(evaluation.perRule.map((r) => [r.itemCode, r.price]));
  for (const { concept: key } of clip.items) {
    const price = priceOf.get(key)!;
    const written = concepts[key].prices[0] || 0;
    const calculated = direct(key) || 0;
    const cost = basis.from === 'written' ? written || calculated : calculated || written;
    if (priceWithIndirect(cost, budget, basis) === price) continue;
    concepts[key] = withPrice(here, basis, key, price, direct(key));
    if (concepts[key].breakdown.some(isAdjustment)) concepts[ADJUSTMENT] ??= conceptOf(budget, ADJUSTMENT) ?? adjustmentConcept();
  }
  return { ...clip, concepts };
}
