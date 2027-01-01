import { ADJUSTMENT, budgetAmounts, directCosts, priceWithIndirect, type BudgetAmounts, type PriceBasis } from './amounts';
import { encodeId, isElementId } from './bc3Read';
import { extraOf, extrasAfter, filesNamedBy, isExtraTable, TABLES, withFilesHere, withRows, type ExtraRow } from './budgetExtras';
import { put, type IdChange } from './budgetPatch';
import { carryIndex, directUsers, isNamed, keysWithCode, usersOf } from './conceptIndex';
import { lineValue, roundTo, withFactor } from './measurement';
import { carryPriceSetCount, conceptsInTree, conceptWithSets, fittedPrices, MAX_PRICE_SETS, priceAt, pricedAt, priceSetCount, setIn, withPriceAt, type PriceSet } from './priceSets';
import {
  conceptOf,
  DEFAULT_DECIMALS,
  type BreakdownLine,
  type Budget,
  type BudgetDecimals,
  type BudgetItem,
  type BudgetRates,
  type Concept,
  type MeasurementLine
} from './types';

/** Items with the concepts that they need, to put them in this budget or in another one. */
export interface BudgetClip {
  items: BudgetItem[];
  concepts: Record<string, Concept>;
  /** What the BC3 has no place for, of those concepts, when a copy has it too, and the files that it names. */
  extras?: readonly ExtraRow[];
  /** What each price of those concepts is for. Without it, they are those of the budget that they go to. */
  priceLabels?: readonly string[];
}

/** How to resolve a concept conflict when inserting a clip from another budget or price bank. */
export type InsertConflict = 'keep' | 'rename' | 'replace';

/** One change of a budget, as plain data. */
export type BudgetChange =
  /** Of a chapter, an item, a material or the work itself. */
  | { do: 'concept'; key: string; fields: { unit?: string; summary?: string; text?: string } }
  | { do: 'code'; key: string; code: string }
  /** What one unit costs, as the table shows it: with indirect costs. */
  | { do: 'price'; id: string; price: number }
  /** The same for many, by concept. */
  | { do: 'prices'; prices: ReadonlyArray<readonly [key: string, price: number]> }
  /** Of something that is used in breakdowns, and has none. */
  | { do: 'unit-price'; key: string; price: number }
  /**
   * The prices that each concept has: which ones, in what order and with what name. The first is the one that counts.
   * See `priceSets.ts`.
   */
  | { do: 'price-sets'; sets: readonly PriceSet[] }
  /** The written prices of what has no breakdown, each in its place, as `priceTable` shows them. */
  | { do: 'set-prices'; prices: ReadonlyArray<readonly [key: string, index: number, price: number]> }
  | { do: 'quantity'; id: string; quantity: number }
  | { do: 'factor'; id: string; factor: number }
  | { do: 'lines'; id: string; lines: readonly MeasurementLine[] }
  /** The model measured again, as one step: other lines, items that go and others that come. See `planRuleUpdate`. */
  | {
      do: 'measure';
      items: ReadonlyArray<{ id: string; lines: readonly MeasurementLine[]; factor?: number }>;
      gone: readonly string[];
      added: ReadonlyArray<{ parent: string; clip: BudgetClip }>;
      bimFiles: readonly string[];
    }
  /** `created`: concepts that its lines name and the budget does not have yet. */
  | { do: 'breakdown'; key: string; lines: readonly BreakdownLine[]; created?: readonly Concept[] }
  | { do: 'add'; parent: string; at: number; chapter: boolean; code?: string; summary?: string; unit?: string; price?: number; quantity?: number }
  /**
   * `conflict`: what to do with a concept that is here with the same code and says something else.
   * `price`: what one unit of its only item costs, whatever its breakdown adds up to.
   */
  | { do: 'insert'; parent: string; at: number; clip: BudgetClip; conflict?: InsertConflict | Readonly<Record<string, InsertConflict>>; price?: number }
  | { do: 'move'; ids: readonly string[]; parent: string; at: number }
  | { do: 'duplicate' | 'delete'; ids: readonly string[] }
  | { do: 'general'; rates?: Partial<BudgetRates>; currency?: string }
  /** How each figure is rounded. The quantities are added up again. See `budgetDecimals.ts`. */
  | { do: 'decimals'; decimals: Partial<BudgetDecimals> }
  /** What a BC3 has no place for. See `budgetExtras.ts`. */
  | { do: 'extras'; rows: readonly ExtraRow[] }
  /** One after another, as one step. Each one names the items as the ones before left them. */
  | { do: 'several'; changes: readonly BudgetChange[] };

export type EditRefusal =
  | 'notFound'
  | 'badCode'
  | 'takenCode'
  /** A `%` makes something a percentage, so it cannot come or go with a new code. */
  | 'percentCode'
  | 'badNumber'
  | 'badFormula'
  /** The quantity is what its lines add up to. */
  | 'hasLines'
  /** Its price comes from somewhere else: a chapter, a percentage, or a breakdown that adds up to nothing. */
  | 'noPrice'
  /** The chapter would be inside itself, or a price would be made of itself. */
  | 'cycle'
  /** The chapter is in several places: what comes in or out of one would do so in all. */
  | 'sharedChapter'
  /** Two prices with the same name, or none. */
  | 'badLabel'
  | 'root'
  | 'tooDeep';

export class EditError extends Error {
  readonly reason: EditRefusal;
  constructor(reason: EditRefusal) {
    super(reason);
    this.name = 'EditError';
    this.reason = reason;
  }
}

const refuse = (reason: EditRefusal): never => {
  throw new EditError(reason);
};

export interface EditResult {
  budget: Budget;
  ids: IdChange;
  /** Keys of the concepts that are not as they were. */
  changed: ReadonlySet<string>;
  /** What to go to afterwards. */
  select?: string;
}

const NO_IDS: IdChange = { moved: new Map(), added: [] };
const MAX_CODE = 20;
const MAX_LEVELS = 60;
const PERCENT = /[%&]/;
/** The line that takes a price with a breakdown to the one that somebody wants. */
export { ADJUSTMENT };

// --- What the file can hold --------------------------------------------------
// What is on screen has to be what will be read back, so the characters of the format are changed here.

const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ');
const plain = (text: string): string => {
  const clean = text.replace(/~/g, '-').replace(/[|\\]/g, '/').replace(/\x1a/g, '');
  // In the format, the word alone empties the field.
  return clean.trim() === 'NUL' ? 'Nul' : clean;
};
export const cleanText = (text: string): string => plain(oneLine(text)).trim();
const cleanLongText = (text: string): string => plain(text).trimEnd();
const cleanComment = (text: string): string => plain(oneLine(text)).replace(/#/g, '-').trimEnd();

/** The code as it will be written, or null when it cannot be one. */
export function cleanCode(text: string): string | null {
  const code = text.trim();
  return code === '' || code.length > MAX_CODE || /[~|\\#;\s\x00-\x1f]/.test(code) || code === 'NUL' ? null : code;
}

const finite = (value: number): number => (Number.isFinite(value) && Math.abs(value) < 1e12 ? value : refuse('badNumber'));

function cleanLine(line: MeasurementLine): MeasurementLine {
  const comment = line.kind === 'formula' ? cleanComment(line.formula || line.comment).trim() : cleanComment(line.comment);
  for (const d of line.dims) if (d !== null) finite(d);
  const guids = [...new Set(line.guids.map((g) => g.trim()))].filter(isElementId);
  const clean: MeasurementLine = { kind: line.kind, comment, guids, dims: line.dims };
  if (line.kind === 'formula') {
    clean.formula = comment;
    if (lineValue(clean) === null) refuse('badFormula');
  }
  return clean;
}

const isBlank = (line: MeasurementLine) =>
  line.kind === 'normal' && !line.comment && line.guids.length === 0 && line.dims.every((d) => d === null);

/** Whether the lines give the quantity, or only say something about it. */
export const hasSum = (lines: readonly MeasurementLine[]): boolean =>
  lines.some((l) => l.kind === 'formula' || (l.kind === 'normal' && l.dims.some((d) => d !== null)));

export const sumOfLines = (lines: readonly MeasurementLine[], { decimals }: Pick<Budget, 'decimals'>): number =>
  roundTo(lines.reduce((sum, l) => sum + roundTo(lineValue(l) ?? 0, decimals.lineQuantity), 0), decimals.quantity);

const replaced = <T>(list: readonly T[], at: number, value: T): T[] => list.map((v, i) => (i === at ? value : v));
const inserted = <T>(list: readonly T[], at: number, ...values: T[]): T[] => {
  const next = [...list];
  next.splice(Math.max(0, at), 0, ...values);
  return next;
};

// --- The tree ------------------------------------------------------------------

/** The items from the root to this one. */
export function pathTo(root: BudgetItem, id: string): BudgetItem[] {
  const path = [root];
  while (path.at(-1)!.id !== id) {
    const next = path.at(-1)!.children.find((c) => id === c.id || id.startsWith(`${c.id}/`));
    if (!next) return refuse('notFound');
    path.push(next);
  }
  return path;
}

const itemAt = (budget: Budget, id: string): BudgetItem => pathTo(budget.root, id).at(-1)!;

/** The same object when nothing in it changes. The children go first. */
function mapTree(item: BudgetItem, change: (item: BudgetItem) => BudgetItem): BudgetItem {
  let children = item.children;
  item.children.forEach((child, i) => {
    const next = mapTree(child, change);
    if (next === child) return;
    if (children === item.children) children = [...children];
    children[i] = next;
  });
  return change(children === item.children ? item : { ...item, children });
}

/** Changes one item, wherever it is. */
function mapItem(budget: Budget, id: string, change: (item: BudgetItem) => BudgetItem): BudgetItem {
  const path = pathTo(budget.root, id);
  let next = change(path.at(-1)!);
  if (saysTheSame(next, path.at(-1)!)) return budget.root;
  for (let i = path.length - 2; i >= 0; i--) {
    const at = path[i].children.indexOf(path[i + 1]);
    next = { ...path[i], children: replaced(path[i].children, at, next) };
  }
  return next;
}

/** The items that have each concept. */
function placesOf(root: BudgetItem, key: string): BudgetItem[] {
  const found: BudgetItem[] = [];
  const visit = (item: BudgetItem) => {
    if (item.concept === key) found.push(item);
    item.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** Where a concept is: how many times in the tree, and how many prices have it in their breakdown. */
export function usesOf(budget: Budget, key: string): { places: number; prices: number } {
  return { places: placesOf(budget.root, key).length, prices: directUsers(budget, key).length };
}

/** The mark of an item that has no name yet. No code can have it. */
const FRESH = '\0';

const fresh = (item: BudgetItem): BudgetItem => {
  const { label: _, ...rest } = item;
  return { ...rest, id: FRESH, children: item.children.map(fresh) };
};

/**
 * Gives each item the name that the reader would give it, so that what is saved and opened again is the same.
 * What is as it was in the same place keeps its object.
 */
function renumber(before: BudgetItem, root: BudgetItem): { root: BudgetItem; ids: IdChange } {
  const moved = new Map<string, string | null>();
  const added: string[] = [];
  const known = new Set<BudgetItem>();
  const learn = (item: BudgetItem) => {
    known.add(item);
    item.children.forEach(learn);
  };
  learn(before);
  const seen = new Set<string>();
  const name = (item: BudgetItem, id: string, levels: number): BudgetItem => {
    if (levels > MAX_LEVELS) refuse('tooDeep');
    if (item.id === FRESH) added.push(id);
    else seen.add(item.id);
    if (item.id !== FRESH && item.id !== id) moved.set(item.id, id);
    if (item.id === id && known.has(item)) {
      const all = (i: BudgetItem) => i.children.forEach((c) => (seen.add(c.id), all(c)));
      all(item);
      return item;
    }
    const times = new Map<string, number>();
    const children = item.children.map((child) => {
      const n = (times.get(child.code) ?? 0) + 1;
      times.set(child.code, n);
      return name(child, `${id ? `${id}/` : ''}${encodeId(child.code)}${n > 1 ? `#${n}` : ''}`, levels + 1);
    });
    return { ...item, id, children };
  };
  const next = name(root, '', 0);
  const gone = (item: BudgetItem) => {
    if (!seen.has(item.id)) moved.set(item.id, null);
    item.children.forEach(gone);
  };
  gone(before);
  return { root: next, ids: { moved, added } };
}

// --- Codes -----------------------------------------------------------------------

/** The codes that are in use, with those that the change itself is taking. */
class Codes {
  private readonly own = new Set<string>();
  private readonly budget: Budget;
  constructor(budget: Budget) {
    this.budget = budget;
  }
  has(code: string): boolean {
    return this.own.has(code) || isNamed(this.budget, code);
  }
  add(code: string): void {
    this.own.add(code);
  }
}

/** `01.02` gives `01.03`; anything else, a number after it. */
function freeCode(taken: Codes, base: string, count: boolean): string {
  const [, head, digits] = /^(.*?)(\d+)$/.exec(base) ?? [];
  if (count && digits) {
    for (let n = Number(digits) + 1; n < Number(digits) + 10_000; n++) {
      const code = `${head}${String(n).padStart(digits.length, '0')}`;
      if (code.length <= MAX_CODE && !taken.has(code)) return code;
    }
  }
  for (let n = 2; ; n++) {
    const code = `${base.slice(0, MAX_CODE - 1 - String(n).length)}-${n}`;
    if (!taken.has(code)) return code;
  }
}

function nextCode(budget: Budget, parent: BudgetItem, chapter: boolean, taken: Codes): string {
  const last = parent.children.filter((c) => c.chapter === chapter && !PERCENT.test(c.code)).at(-1);
  if (last) return freeCode(taken, last.code, true);
  const inside = parent === budget.root ? '' : `${parent.code}.`;
  const first = `${inside}01`;
  return first.length <= MAX_CODE && !taken.has(first) ? first : freeCode(taken, first.slice(0, MAX_CODE), first.length <= MAX_CODE);
}

/** Records that the viewer keeps and that begin with the code of what they speak of. */
const NAMED = /^(\s*[LQJGFAXR]\s*\|\s*)([^|\\#]+?)(#*\s*(?=[|\\]))/i;
function recordWith(raw: string, from: string, to: string): string {
  if (/^\s*D\s*\|/i.test(raw)) {
    // A chapter that found no place, with what it contains.
    return raw.replace(/(^|[|\\])([^|\\]*)/g, (all, mark: string, cell: string) =>
      cell.trim().replace(/#+$/, '') === from ? `${mark}${cell.replace(from, () => to)}` : all
    );
  }
  return raw.replace(NAMED, (all, start: string, code: string, end: string) => (code.trim() === from ? `${start}${to}${end}` : all));
}

// --- Prices ----------------------------------------------------------------------

export const isAdjustment = (line: BreakdownLine) => line.code === ADJUSTMENT;

/** The direct cost that gives this price, with as few decimals as possible. */
export function directFor(price: number, budget: Budget, basis: PriceBasis, finest: number): number {
  const about = basis.addIndirect ? price / (1 + budget.rates.indirect / 100) : price;
  const first = Math.abs(budget.decimals.breakdownAmount);
  let best = roundTo(about, first);
  const gap = (direct: number) => Math.abs(priceWithIndirect(direct, budget, basis) - price);
  for (let decimals = first; decimals <= Math.max(first, finest); decimals++) {
    for (const n of [0, 1, -1, 2, -2]) {
      const direct = roundTo(roundTo(about, decimals) + n * 10 ** -decimals, decimals);
      if (gap(direct) < gap(best)) best = direct;
      if (gap(best) === 0) return best;
    }
  }
  return best;
}

/**
 * The concept with that price. One with a breakdown gets a last line that makes up the difference, so the
 * price goes on being the sum of what it has. Any other gets the price written.
 */
export function withPrice(budget: Budget, basis: PriceBasis, key: string, price: number, direct: number | null): Concept {
  const concept = conceptOf(budget, key) ?? refuse('notFound');
  const { breakdownAmount } = budget.decimals;
  const lines = concept.breakdown.filter((l) => !isAdjustment(l));
  const isAdjusted = lines.length < concept.breakdown.length;
  // Without a price written, that of the breakdown would come back: for a price of 0, it has to give 0 too.
  const toZero = basis.from === 'written' && price === 0 && !!direct;
  const write = (breakdown: BreakdownLine[]): Concept => {
    const { missing: _, ...known } = concept;
    return { ...known, breakdown, prices: withPriceAt(concept.prices, 0, directFor(price, budget, basis, 6), priceSetCount(budget)) };
  };
  if (toZero) return { ...write(lines), breakdown: [...lines, { code: ADJUSTMENT, factor: 1, yield: -1 }] };
  if (basis.from === 'written' || (!direct && !isAdjusted)) return write(direct ? concept.breakdown : lines);
  const base =
    !isAdjusted
      ? (direct ?? 0)
      : (directCosts({ ...budget, concepts: { ...pick(budget, key), [key]: { ...concept, breakdown: lines } } })(key) ?? 0);
  const wanted = directFor(price, budget, basis, 0);
  const delta = roundTo(wanted - base, breakdownAmount);
  if (delta === 0) return { ...concept, breakdown: lines };
  if (base === 0) return write(lines);
  let part = delta / base;
  for (let decimals = 4; decimals <= 12; decimals++) {
    const short = roundTo(delta / base, decimals);
    if (roundTo(short * base, breakdownAmount) !== delta) continue;
    part = short;
    break;
  }
  return { ...concept, breakdown: [...lines, { code: ADJUSTMENT, factor: 1, yield: part }] };
}

/** A concept with everything that its breakdown needs, at any depth. */
function pick(budget: Pick<Budget, 'concepts'>, ...keys: string[]): Record<string, Concept> {
  const found: Record<string, Concept> = {};
  while (keys.length > 0) {
    const key = keys.pop()!;
    const concept = conceptOf(budget, key);
    if (!concept || Object.hasOwn(found, key)) continue;
    put(found, key, concept);
    for (const line of concept.breakdown) keys.push(line.code);
  }
  return found;
}

export const adjustmentConcept = (): Concept => ({ code: ADJUSTMENT, unit: '%', summary: 'Ajuste de precio', prices: [0], breakdown: [] });

/** Items with a price of their own: what is written, or what the breakdown gives. */
const isPriced = (item: BudgetItem, amounts: BudgetAmounts) => !item.chapter && !amounts.percentItems.has(item.id);

/** Whether a price written by hand counts, or the lines of the breakdown give it. */
export function priceIsWritten(budget: Budget, { basis }: BudgetAmounts, key: string): boolean {
  if (basis.from === 'written' || !conceptOf(budget, key)?.breakdown.length) return true;
  return !directCosts({ ...budget, concepts: pick(budget, key) })(key) && !conceptOf(budget, key)!.breakdown.some(isAdjustment);
}

// --- Changes ---------------------------------------------------------------------

/** Whether two concepts, or two items without their children, say the same. */
function saysTheSame(a: object, b: object): boolean {
  const [x, y] = [a, b] as Array<Record<string, unknown>>;
  const names = new Set([...Object.keys(x), ...Object.keys(y)]);
  names.delete('children');
  return [...names].every((name) => x[name] === y[name] || JSON.stringify(x[name]) === JSON.stringify(y[name]));
}

/** Takes notes of the concepts that change, and copies the list only once. */
class Concepts {
  readonly changed = new Set<string>();
  private copy: Record<string, Concept> | null = null;
  private readonly budget: Budget;
  constructor(budget: Budget) {
    this.budget = budget;
  }
  get all(): Record<string, Concept> {
    return this.copy ?? this.budget.concepts;
  }
  set(key: string, concept: Concept | null): void {
    const now = Object.hasOwn(this.all, key) ? this.all[key] : null;
    if (now === concept || (now && concept && saysTheSame(now, concept))) return;
    this.copy ??= { ...this.budget.concepts };
    if (concept) put(this.copy, key, concept);
    else delete this.copy[key];
    this.changed.add(key);
  }
}

/** The outermost of these items, in the order of the budget. */
export function topmost(root: BudgetItem, ids: Iterable<string>): BudgetItem[] {
  const wanted = new Set(ids);
  const found: BudgetItem[] = [];
  const visit = (item: BudgetItem) => {
    if (item !== root && wanted.has(item.id)) found.push(item);
    else item.children.forEach(visit);
  };
  visit(root);
  return found;
}

export function clipOf(budget: Budget, ids: Iterable<string>): BudgetClip {
  const items = topmost(budget.root, ids);
  const keys: string[] = [];
  const visit = (item: BudgetItem) => {
    keys.push(item.concept);
    item.children.forEach(visit);
  };
  items.forEach(visit);
  const concepts = pick(budget, ...keys);
  const rows = Object.keys(budget.extras ?? {}).flatMap((table) => {
    if (!isExtraTable(table) || !TABLES[table].copied) return [];
    return Object.keys(concepts).flatMap((key) => {
      const value = extraOf(budget, table, key);
      return value === undefined ? [] : [[table, key, value] as unknown as ExtraRow];
    });
  });
  const extras = [...rows, ...filesNamedBy(budget.extras, rows)];
  const priceLabels = budget.header.priceLabels;
  const several = priceLabels.length > 0 || Object.values(concepts).some((c) => c.prices.length > 1);
  return { items, concepts, ...(extras.length > 0 ? { extras } : {}), ...(several ? { priceLabels } : {}) };
}

const sameConcept = (a: Concept, b: Concept): boolean => {
  const said = ({ code, unit, summary, text = '', prices, type = '', chapter = false, breakdown }: Concept) =>
    JSON.stringify([code, unit, summary, text, prices, type, chapter, breakdown.map((l) => [l.code, l.factor, l.yield, l.percentCodes ?? []])]);
  return a === b || said(a) === said(b);
};

/** The clip with the prices that this budget has: the second zone of another one is not our second zone. */
const fitted = (budget: Budget, clip: BudgetClip): BudgetClip =>
  clip.priceLabels ? { ...clip, concepts: fittedPrices(clip.concepts, clip.priceLabels, budget) } : clip;

/** The concepts of a clip that this budget has with the same code and another content. */
export function conflictsOf(budget: Budget, clip: BudgetClip): string[] {
  return Object.entries(fitted(budget, clip).concepts).flatMap(([key, concept]) => {
    const here = conceptOf(budget, key);
    return here && !here.missing && !sameConcept(here, concept) ? [key] : [];
  });
}

/** Another budget with this change. The first one stays as it was. Throws `EditError` when it cannot be. */
export function editBudget({ budget, amounts }: { budget: Budget; amounts: BudgetAmounts }, change: BudgetChange): EditResult {
  const concepts = new Concepts(budget);
  const { basis } = amounts;
  /** The concepts that have another key now. */
  const keys = new Map<string, string>();
  const done = (rest: Partial<Budget> = {}, ids = NO_IDS, select?: string): EditResult => {
    const next: Budget = { ...budget, ...rest, concepts: concepts.all };
    if (budget.extras && next.extras === budget.extras && (ids !== NO_IDS || concepts.changed.size > 0)) next.extras = extrasAfter(budget, next, ids, keys);
    if (!next.extras) delete next.extras;
    carryIndex(budget, next, concepts.changed);
    carryPriceSetCount(budget, next, concepts.changed);
    return { budget: next, ids, changed: concepts.changed, ...(select !== undefined ? { select } : {}) };
  };
  /** The tree with other children in these chapters, wherever they are. */
  const withTree = (root: BudgetItem, select?: (ids: IdChange) => string | undefined, rest: Partial<Budget> = {}): EditResult => {
    const named = renumber(budget.root, root);
    return done({ ...rest, root: named.root }, named.ids, select?.(named.ids));
  };
  const childrenOf = (key: string, change: (children: BudgetItem[]) => BudgetItem[]) =>
    mapTree(budget.root, (item) => (item.chapter && item.concept === key ? { ...item, children: change(item.children) } : item));
  /** When the written prices count, those of what uses something move with it. */
  const followed = (): void => {
    if (basis.from !== 'written') return;
    const next = { ...budget, concepts: { ...concepts.all } };
    carryIndex(budget, next, concepts.changed);
    const users = usersOf(next, [...concepts.changed]);
    const count = priceSetCount(next);
    for (let at = 0; at < count; at++) {
      const was = directCosts(pricedAt(budget, at));
      const now = directCosts(pricedAt(next, at));
      for (const key of users) {
        const concept = concepts.all[key];
        const [before, after] = [was(key), now(key)];
        if (!concept?.breakdown.length || !before || after === null || before === after || !priceAt(concept, at)) continue;
        const price = roundTo((priceAt(concept, at) * after) / before, budget.decimals.itemPrice);
        concepts.set(key, { ...concept, prices: withPriceAt(concept.prices, at, price, count) });
      }
    }
  };
  const chapterAt = (id: string): BudgetItem => {
    const item = itemAt(budget, id);
    return item.chapter ? item : refuse('notFound');
  };
  const single = (key: string) => placesOf(budget.root, key).length === 1 || refuse('sharedChapter');

  switch (change.do) {
    case 'concept': {
      const { missing: _, text: before, ...concept } = conceptOf(budget, change.key) ?? refuse('notFound');
      const { unit, summary, text } = change.fields;
      const now = text === undefined ? before : cleanLongText(text);
      concepts.set(change.key, {
        ...concept,
        ...(unit !== undefined ? { unit: cleanText(unit) } : {}),
        ...(summary !== undefined ? { summary: cleanText(summary) } : {}),
        ...(now?.trim() ? { text: now } : {})
      });
      return done();
    }

    case 'code': {
      const { key } = change;
      const concept = conceptOf(budget, key) ?? refuse('notFound');
      const code = cleanCode(change.code) ?? refuse('badCode');
      if (code === concept.code) return done();
      if (PERCENT.test(code) || PERCENT.test(concept.code)) refuse('percentCode');
      if (isNamed(budget, code) && !concept.aliases?.includes(code)) refuse('takenCode');
      const old = concept.code;
      const aliases = concept.aliases?.filter((a) => a !== code);
      const renamed: Concept = { ...concept, code };
      if (aliases?.length) renamed.aliases = aliases;
      else delete renamed.aliases;
      // Two chapters may have shared the old code. Then the percentages that name it are still about the other.
      const alone = keysWithCode(budget, old).length === 1;
      const percents = <T extends { percentCodes?: string[] }>(line: T): T =>
        alone && line.percentCodes?.includes(old) ? { ...line, percentCodes: line.percentCodes.map((c) => (c === old ? code : c)) } : line;
      // Whoever names it as a percentage has it as a line too, or the name says nothing.
      for (const k of directUsers(budget, key)) {
        const c = budget.concepts[k];
        concepts.set(k, { ...c, breakdown: c.breakdown.map((l) => percents(l.code === key ? { ...l, code } : l)) });
      }
      concepts.set(key, null);
      keys.set(key, code);
      concepts.set(code, { ...renamed, breakdown: concept.breakdown.map(percents) });
      const root = mapTree(budget.root, (item) => {
        const next = percents(item);
        return item.concept === key ? { ...next, concept: code, code } : next;
      });
      const rawRecords = alone ? budget.rawRecords.map((raw) => recordWith(raw, old, code)) : budget.rawRecords;
      return withTree(root, undefined, {
        ...(rawRecords.some((r, i) => r !== budget.rawRecords[i]) ? { rawRecords } : {})
      });
    }

    case 'price': {
      const item = itemAt(budget, change.id);
      if (!isPriced(item, amounts)) refuse('noPrice');
      return editBudget({ budget, amounts }, { do: 'prices', prices: [[item.concept, change.price]] });
    }

    case 'prices': {
      const direct = directCosts(budget);
      let adjusted = false;
      for (const [key, price] of change.prices) {
        const next = withPrice(budget, basis, key, roundTo(finite(price), budget.decimals.itemPrice), direct(key));
        adjusted ||= next.breakdown.some(isAdjustment);
        concepts.set(key, next);
      }
      if (adjusted && !conceptOf(budget, ADJUSTMENT)) concepts.set(ADJUSTMENT, adjustmentConcept());
      return done();
    }

    case 'unit-price': {
      const concept = conceptOf(budget, change.key);
      if (concept?.chapter || concept?.breakdown.length || PERCENT.test(change.key)) refuse('noPrice');
      const price = roundTo(finite(change.price), budget.decimals.simplePrice);
      const { missing: _, ...known } = concept ?? { code: change.key, unit: '', summary: '', prices: [], breakdown: [] };
      concepts.set(change.key, { ...known, prices: withPriceAt(known.prices, 0, price, priceSetCount(budget)) });
      followed();
      return done();
    }

    case 'price-sets': {
      const count = priceSetCount(budget);
      const sets = change.sets.map((set) => ({ ...set, name: cleanText(set.name) }));
      if (sets.length === 0 || sets.length > MAX_PRICE_SETS) refuse('badNumber');
      if (sets.some(({ from, times = 1 }) => !Number.isInteger(from) || from < 0 || from >= count || !(times > 0 && times < 1e6))) refuse('badNumber');
      const names = sets.flatMap(({ name }) => (name ? [name.toLocaleLowerCase()] : []));
      // One that nobody named may stay so. A new one without a name would not be told apart.
      if (new Set(names).size < names.length || sets.some(({ name, times }) => !name && times !== undefined)) refuse('badLabel');
      for (const [key, concept] of Object.entries(budget.concepts)) concepts.set(key, conceptWithSets(concept, sets, budget));
      const priceLabels = sets.map(({ name }) => name);
      while (priceLabels.at(-1) === '') priceLabels.pop();
      const old = budget.header.priceLabels;
      const same = old.length === priceLabels.length && old.every((name, i) => name === priceLabels[i]);
      return done(same ? {} : { header: { ...budget.header, priceLabels } });
    }

    case 'set-prices': {
      const count = priceSetCount(budget);
      const inTree = conceptsInTree(budget.root);
      for (const [key, index, price] of change.prices) {
        const concept = conceptOf({ concepts: concepts.all }, key) ?? refuse('notFound');
        if (concept.chapter || concept.breakdown.length > 0 || PERCENT.test(concept.code)) refuse('noPrice');
        if (!Number.isInteger(index) || index < 0 || index >= count) refuse('notFound');
        const { itemPrice, simplePrice } = budget.decimals;
        const written = inTree.has(key) ? directFor(roundTo(finite(price), itemPrice), budget, basis, 6) : roundTo(finite(price), simplePrice);
        const { missing: _, ...known } = concept;
        concepts.set(key, { ...known, prices: withPriceAt(known.prices, index, written, count) });
      }
      followed();
      return done();
    }

    case 'quantity': {
      const item = itemAt(budget, change.id);
      if (item.chapter) refuse('notFound');
      if (hasSum(item.lines)) refuse('hasLines');
      // A percentage is a part: 1.5 % needs more decimals than a measurement.
      const percent = amounts.percentItems.has(item.id);
      const measured = percent ? finite(change.quantity) : roundTo(finite(change.quantity), budget.decimals.quantity);
      return done({ root: mapItem(budget, item.id, (i) => measuredAs(i, measured, i.factor, budget)) });
    }

    case 'factor': {
      const path = pathTo(budget.root, change.id);
      const [parent, item] = path.slice(-2);
      if (!item || item.chapter) refuse('notFound');
      const factor = finite(change.factor);
      const at = parent.children.indexOf(item);
      // The file says it once for the chapter, wherever it is.
      const root = mapTree(budget.root, (chapter) => {
        if (chapter.concept !== parent.concept || chapter.children[at]?.concept !== item.concept) return chapter;
        const child = chapter.children[at];
        const next = measuredAs(child, child.measured ?? child.quantity, factor, budget);
        return saysTheSame(next, child) ? chapter : { ...chapter, children: replaced(chapter.children, at, next) };
      });
      return done({ root });
    }

    case 'lines': {
      const item = itemAt(budget, change.id);
      if (item.chapter) refuse('notFound');
      return done({ root: mapItem(budget, item.id, (i) => withLines(i, change.lines, i.factor, budget)) });
    }

    case 'measure': {
      const next = new Map<BudgetItem, (typeof change.items)[number]>();
      for (const of of change.items) {
        const item = itemAt(budget, of.id);
        if (item.chapter) refuse('notFound');
        next.set(item, of);
      }
      const root = mapTree(budget.root, (item) => {
        const of = next.get(item);
        return of ? withLines(item, of.lines, of.factor, budget) : item;
      });
      let now: EditResult = done({ root, bimFiles: [...change.bimFiles] });
      const then = (step: BudgetChange) => {
        const after = editBudget({ budget: now.budget, amounts }, step);
        now = { ...after, ids: joinIds(now.ids, after.ids), changed: new Set([...now.changed, ...after.changed]) };
      };
      if (change.gone.length > 0) then({ do: 'delete', ids: change.gone });
      for (const { parent, clip } of change.added) {
        const id = now.ids.moved.get(parent) ?? parent;
        then({ do: 'insert', parent: id, at: itemAt(now.budget, id).children.length, clip });
      }
      return { ...now, select: undefined };
    }

    case 'breakdown': {
      const concept = conceptOf(budget, change.key) ?? refuse('notFound');
      if (concept.chapter) refuse('noPrice');
      // One that a breakdown names and nobody describes may be described now.
      for (const next of change.created ?? []) {
        const code = cleanCode(next.code) ?? refuse('badCode');
        const here = conceptOf(budget, code);
        if (here ? !here.missing : isNamed(budget, code) && directUsers(budget, code).length === 0) refuse('takenCode');
        const unit = cleanText(next.unit);
        const prices = [roundTo(finite(next.prices[0] ?? 0), budget.decimals.simplePrice)];
        concepts.set(code, { code, unit, summary: cleanText(next.summary), prices, ...(next.type ? { type: next.type } : {}), breakdown: [] });
      }
      const lines = change.lines.map((line) => {
        const code = cleanCodeOf(line.code, concepts.all);
        if (conceptOf({ concepts: concepts.all }, code)?.chapter) refuse('cycle');
        return { ...line, code, factor: finite(line.factor), yield: finite(line.yield) };
      });
      const { missing: _, ...known } = concept;
      if (lines.some(isAdjustment) && !conceptOf(budget, ADJUSTMENT)) concepts.set(ADJUSTMENT, adjustmentConcept());
      const inside = pick({ concepts: concepts.all }, ...lines.map((l) => l.code));
      if (Object.hasOwn(inside, change.key) || lines.some((l) => l.code === change.key)) refuse('cycle');
      concepts.set(change.key, { ...known, breakdown: lines });
      followed();
      return done();
    }

    case 'add': {
      const parent = chapterAt(change.parent);
      const taken = new Codes(budget);
      const code = change.code ? (cleanCode(change.code) ?? refuse('badCode')) : nextCode(budget, parent, change.chapter, taken);
      if (taken.has(code)) refuse('takenCode');
      const bank = budget.kind === 'priceBank';
      const written: Concept = {
        code,
        unit: change.chapter ? '' : cleanText(change.unit ?? 'ud'),
        summary: cleanText(change.summary ?? ''),
        prices: [],
        ...(change.chapter ? { chapter: true } : {}),
        breakdown: []
      };
      concepts.set(code, change.chapter ? written : withPrice({ ...budget, concepts: { [code]: written } }, basis, code, roundTo(finite(change.price ?? 0), budget.decimals.itemPrice), null));
      const quantity = change.chapter || bank ? 1 : roundTo(finite(change.quantity ?? 0), budget.decimals.quantity);
      const item = (): BudgetItem => ({ id: FRESH, concept: code, code, chapter: change.chapter, children: [], quantity, lines: [] });
      const root = childrenOf(parent.concept, (all) => inserted(all, change.at, item()));
      return withTree(root, ({ added }) => added.find((id) => (change.parent ? id.startsWith(`${change.parent}/`) : true)));
    }

    case 'insert': {
      const parent = chapterAt(change.parent);
      const clip = fitted(budget, change.clip);
      const conflict = change.conflict ?? 'rename';
      const actionOf = (key: string): InsertConflict => (typeof conflict === 'string' ? conflict : Object.hasOwn(conflict, key) ? conflict[key] : 'rename');
      const here = new Set(parent.children.map((c) => c.concept));
      const { names, replacedKeys } = bring(budget, concepts, clip, parent, actionOf);
      for (const key of replacedKeys) {
        const lines = concepts.all[key]?.breakdown ?? [];
        if (lines.length === 0) continue;
        const inside = pick({ concepts: concepts.all }, ...lines.map((l) => l.code));
        if (Object.hasOwn(inside, key) || lines.some((l) => l.code === key)) refuse('cycle');
      }
      const copy = (item: BudgetItem): BudgetItem => {
        const key = names.get(item.concept) ?? item.concept;
        const { code } = concepts.all[key] ?? refuse('notFound');
        const percentCodes = item.percentCodes?.map((c) => names.get(c) ?? c);
        return { ...item, concept: key, code, ...(percentCodes ? { percentCodes } : {}), children: item.children.map(copy) };
      };
      const toInsert = clip.items.filter((i) => !(!i.chapter && here.has(i.concept) && replacedKeys.has(i.concept)));
      const items = toInsert.map((i) => fresh(copy(i)));
      if (change.price !== undefined) {
        const key = items.length === 1 && !items[0].chapter ? items[0].concept : refuse('notFound');
        const price = roundTo(finite(change.price), budget.decimals.itemPrice);
        const now = { ...budget, concepts: concepts.all };
        const next = withPrice(now, basis, key, price, directCosts(now)(key));
        concepts.set(key, next);
        if (next.breakdown.some(isAdjustment) && !conceptOf(budget, ADJUSTMENT)) concepts.set(ADJUSTMENT, adjustmentConcept());
      }
      const above = pathTo(budget.root, change.parent).map((i) => i.concept);
      const inside = (item: BudgetItem): boolean => above.includes(item.concept) || item.children.some(inside);
      if (items.some(inside)) refuse('cycle');
      if (replacedKeys.size > 0) followed();
      // Of what is new here. What was here has its own.
      const brought = (clip.extras ?? []).flatMap(([table, key, value]) =>
        table !== 'files' && names.has(key) && !replacedKeys.has(key) ? [[table, names.get(key)!, value] as unknown as ExtraRow] : []
      );
      const extras = brought.length > 0 ? { extras: withRows(budget.extras, withFilesHere(budget.extras, brought, clip.extras ?? [])) } : {};
      if (items.length === 0) {
        const first = clip.items[0];
        const existingId = first ? parent.children.find((c) => c.concept === first.concept)?.id : undefined;
        return done({}, NO_IDS, existingId);
      }
      const root = childrenOf(parent.concept, (all) => inserted(all, change.at, ...items));
      return withTree(root, ({ added }) => added.find((id) => (change.parent ? id.startsWith(`${change.parent}/`) : true)), extras);
    }

    case 'duplicate': {
      const items = topmost(budget.root, change.ids);
      if (items.length === 0) refuse('notFound');
      // One after another, each next to its own, as a single step.
      let now: EditResult = done();
      let select: string | undefined;
      for (const { id } of items) {
        const path = pathTo(now.budget.root, now.ids.moved.get(id) ?? id);
        const [parent, item] = path.slice(-2);
        const next = editBudget(
          { budget: now.budget, amounts },
          { do: 'insert', parent: parent.id, at: parent.children.indexOf(item) + 1, clip: clipOf(now.budget, [item.id]) }
        );
        select ??= next.select;
        now = { ...next, ids: joinIds(now.ids, next.ids), changed: new Set([...now.changed, ...next.changed]) };
      }
      return { ...now, ...(select ? { select } : {}) };
    }

    case 'delete': {
      const items = topmost(budget.root, change.ids);
      if (items.length === 0) refuse(change.ids.includes('') ? 'root' : 'notFound');
      const parents = new Map<string, Set<number>>();
      for (const item of items) {
        const [parent] = pathTo(budget.root, item.id).slice(-2);
        const at = parents.get(parent.concept) ?? new Set();
        parents.set(parent.concept, at.add(parent.children.indexOf(item)));
      }
      const root = mapTree(budget.root, (item) => {
        const gone = item.chapter ? parents.get(item.concept) : undefined;
        return gone ? { ...item, children: item.children.filter((_, i) => !gone.has(i)) } : item;
      });
      forgetUnused(budget, root, concepts);
      return withTree(root, () => undefined);
    }

    case 'move': {
      const items = topmost(budget.root, change.ids);
      if (items.length === 0) refuse('notFound');
      const target = chapterAt(change.parent);
      const path = pathTo(budget.root, change.parent);
      const going = new Set(items);
      const parentsOf = items.map((item) => pathTo(budget.root, item.id).at(-2)!);
      const at = Math.min(Math.max(0, change.at), target.children.length);
      if (parentsOf.every((p) => p === target)) {
        // Another order, in every place where the chapter is.
        const from = items.map((item) => target.children.indexOf(item));
        const root = childrenOf(target.concept, (all) => {
          const moved = from.map((i) => all[i]);
          const stays = (_: BudgetItem, i: number) => !from.includes(i);
          return [...all.slice(0, at).filter(stays), ...moved, ...all.slice(at).filter((x, i) => stays(x, i + at))].map(unlabelled);
        });
        return withTree(root, ({ moved }) => moved.get(items[0].id) ?? items[0].id);
      }
      if (path.some((p) => going.has(p))) refuse('cycle');
      const above = new Set(path.map((p) => p.concept));
      const inside = (item: BudgetItem): boolean => above.has(item.concept) || item.children.some(inside);
      if (items.some(inside)) refuse('cycle');
      for (const { concept } of [target, ...parentsOf]) single(concept);
      const stays = (item: BudgetItem) => !going.has(item);
      const visit = (item: BudgetItem): BudgetItem => {
        if (!item.chapter) return item;
        const list = item === target ? [...item.children.slice(0, at).filter(stays), ...items.map(unlabelled), ...item.children.slice(at).filter(stays)] : item.children.filter(stays);
        const children = list.map((c) => (going.has(c) ? c : visit(c)));
        const same = children.length === item.children.length && children.every((c, i) => c === item.children[i]);
        return same ? item : { ...item, children };
      };
      return withTree(visit(budget.root), ({ moved }) => moved.get(items[0].id) ?? items[0].id);
    }

    case 'general': {
      const rates = { ...budget.rates };
      for (const [name, value] of Object.entries(change.rates ?? {})) {
        if (value !== undefined) rates[name as keyof BudgetRates] = finite(value);
      }
      const { currency } = change;
      if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) refuse('badCode');
      return done({ rates: saysTheSame(rates, budget.rates) ? budget.rates : rates, ...(currency !== undefined ? { currency } : {}) });
    }

    case 'decimals': {
      const decimals = { ...budget.decimals };
      for (const [name, value] of Object.entries(change.decimals)) {
        if (value === undefined) continue;
        if (!Object.hasOwn(decimals, name) || !Number.isInteger(value) || Math.abs(value) > 10) refuse('badNumber');
        decimals[name as keyof BudgetDecimals] = value;
      }
      if (saysTheSame(decimals, budget.decimals)) return { budget, ids: NO_IDS, changed: concepts.changed };
      const next = { ...budget, decimals };
      const root = mapTree(budget.root, (item) => {
        // A percentage is a part, and has the decimals that it needs.
        if (item.chapter || amounts.percentItems.has(item.id)) return item;
        const now = measuredAs(item, remeasured(item, budget, next), item.factor, next);
        return saysTheSame(now, item) ? item : now;
      });
      return done({ decimals, root });
    }

    case 'several': {
      let now = done();
      for (const step of change.changes) {
        const { percentItems } = amounts;
        const next = editBudget({ budget: now.budget, amounts: { ...amounts, percentItems: new Set([...percentItems].flatMap((id) => (now.ids.moved.has(id) ? (now.ids.moved.get(id) ?? []) : id))) } }, step);
        now = { ...next, ids: joinIds(now.ids, next.ids), changed: new Set([...now.changed, ...next.changed]) };
      }
      return now;
    }

    case 'extras': {
      const rows = change.rows.map(([table, key, value]) => {
        if (!isExtraTable(table)) return refuse('notFound');
        const clean = value === null ? null : (TABLES[table].clean(value) ?? refuse('badNumber'));
        // Of something that is not here nobody would see it, nor take it away.
        if (clean !== null && TABLES[table].by === 'concept' && !conceptOf(budget, key)) refuse('notFound');
        if (clean !== null && TABLES[table].by === 'item') itemAt(budget, key);
        return [table, key, clean] as unknown as ExtraRow;
      });
      const extras = withRows(budget.extras, rows);
      return extras === budget.extras ? { budget, ids: NO_IDS, changed: concepts.changed } : done({ extras });
    }
  }
}

/** The label that a program prints is a place in the budget. */
const unlabelled = (item: BudgetItem): BudgetItem => {
  if (item.label === undefined) return item;
  const { label: _, ...rest } = item;
  return rest;
};

/** An item with another measurement or factor. */
function measuredAs(item: BudgetItem, measured: number, factor: number | undefined, { decimals }: Budget): BudgetItem {
  const { factor: _, measured: __, ...rest } = item;
  if (factor === undefined || factor === 1) return { ...rest, quantity: measured };
  return { ...rest, quantity: withFactor(measured, factor, item.code, decimals.quantity), factor, measured };
}

/** The measurement with other decimals, before the factor. What was written by hand is rounded. */
function remeasured(item: BudgetItem, before: Budget, after: Budget): number {
  const { quantity, lineQuantity } = after.decimals;
  const now = item.measured ?? item.quantity;
  const same = quantity === before.decimals.quantity;
  if (same && lineQuantity === before.decimals.lineQuantity) return now;
  // The sum of lines that cannot be worked out here is the one of the file.
  if (hasSum(item.lines) && item.lines.every((l) => lineValue(l) !== null)) {
    // A file may write more decimals than it says. Rounding what is rounded would not be the sum of its lines.
    const written = (/\.(\d+)$/.exec(String(now))?.[1] ?? '').length;
    if (now === sumOfLines(item.lines, { decimals: { ...before.decimals, quantity: written } })) return sumOfLines(item.lines, after);
    const exact = item.lines.reduce((sum, l) => sum + lineValue(l)!, 0);
    if (!same && now === roundTo(exact, written)) return roundTo(exact, quantity);
  }
  return same ? now : roundTo(now, quantity);
}

function withLines(item: BudgetItem, next: readonly MeasurementLine[], factor: number | undefined, budget: Budget): BudgetItem {
  const lines = next.map(cleanLine);
  while (lines.length > 0 && isBlank(lines.at(-1)!)) lines.pop();
  // Without anything to add up, what was measured by hand stays. What the old lines gave goes with them.
  const measured = hasSum(lines) ? sumOfLines(lines, budget) : hasSum(item.lines) ? 0 : (item.measured ?? item.quantity);
  return { ...measuredAs(item, measured, factor, budget), lines };
}

/** The key of what a line names: a concept that is here, or a code that nobody describes. */
function cleanCodeOf(code: string, concepts: Record<string, Concept>): string {
  return Object.hasOwn(concepts, code) ? code : (cleanCode(code) ?? refuse('badCode'));
}

/** One change after another. */
export function joinIds(first: IdChange, next: IdChange): IdChange {
  const added = new Set(first.added);
  const moved = new Map<string, string | null>();
  for (const [from, to] of first.moved) moved.set(from, to === null ? null : (next.moved.has(to) ? next.moved.get(to)! : to));
  // What came in with the first is not something that was there.
  const came = new Set([...first.moved.values()].filter((id) => id !== null));
  for (const [from, to] of next.moved) {
    if (added.delete(from)) {
      if (to !== null) added.add(to);
    } else if (!came.has(from)) moved.set(from, to);
  }
  for (const id of next.added) added.add(id);
  return { moved, added: [...added] };
}

/** What only the items that go had. The materials stay: another price may use them. */
function forgetUnused(budget: Budget, root: BudgetItem, concepts: Concepts): void {
  const used = new Set<string>();
  const learn = (item: BudgetItem) => {
    used.add(item.concept);
    item.children.forEach(learn);
  };
  learn(root);
  const chapters = [...used].some((key) => key !== root.concept && conceptOf(budget, key)?.chapter);
  const inTree = new Set<string>();
  const before = (item: BudgetItem) => {
    inTree.add(item.concept);
    item.children.forEach(before);
  };
  before(budget.root);
  if (root.children.length === 0 && !chapters) {
    // In a file without items, a list of materials would be read as the items.
    for (const key of Object.keys(budget.concepts)) if (key !== root.concept) concepts.set(key, null);
    return;
  }
  const going = [...inTree].filter((key) => !used.has(key));
  // One that is part of another price stays, whether that price goes or not: it is a material by now.
  for (const key of going) if (directUsers(budget, key).length === 0) concepts.set(key, null);
}

/**
 * Brings the concepts of a clip, and says which ones have another code here. A chapter is always another
 * chapter, and an item that its new chapter already has is another item.
 */
function bring(
  budget: Budget,
  concepts: Concepts,
  clip: BudgetClip,
  parent: BudgetItem,
  actionOf: (key: string) => InsertConflict
): { names: Map<string, string>; replacedKeys: Set<string> } {
  const names = new Map<string, string>();
  const replacedKeys = new Set<string>();
  const taken = new Codes(budget);
  const here = new Set(parent.children.map((c) => c.concept));
  const top = new Set(clip.items.map((i) => i.concept));
  const clash = new Set(conflictsOf(budget, clip));
  /** Ours stays, with its own breakdown: nothing of the other one is needed for it. */
  const stays = (key: string): boolean =>
    clash.has(key) && !clip.concepts[key].chapter && !conceptOf(budget, key)?.chapter && !(top.has(key) && here.has(key)) && actionOf(key) === 'keep';
  const needed = new Set<string>();
  const waiting: string[] = [];
  const visit = (item: BudgetItem) => {
    waiting.push(item.concept);
    item.children.forEach(visit);
  };
  clip.items.forEach(visit);
  while (waiting.length > 0) {
    const key = waiting.pop()!;
    if (needed.has(key) || !Object.hasOwn(clip.concepts, key)) continue;
    needed.add(key);
    if (!stays(key)) for (const line of clip.concepts[key].breakdown) waiting.push(line.code);
  }
  const keys = Object.keys(clip.concepts).filter((key) => needed.has(key) || clash.has(key) && actionOf(key) === 'replace');
  const another = new Set<string>();
  for (const key of keys) {
    const { chapter, code } = clip.concepts[key];
    const known = conceptOf(budget, key);
    const isPercent = PERCENT.test(code);
    // One of our chapters is never what an item of theirs is.
    const action = known?.chapter && !chapter ? 'rename' : actionOf(key);
    if (chapter) {
      if (taken.has(code)) {
        another.add(key);
        names.set(key, freeCode(taken, code, false));
        taken.add(names.get(key)!);
      } else if (!known || known.missing) {
        another.add(key);
        names.set(key, code);
      }
    } else if (known && !known.missing && clash.has(key) && action === 'replace') {
      another.add(key);
      names.set(key, key);
      replacedKeys.add(key);
    } else if ((known && top.has(key) && here.has(key)) || (clash.has(key) && action === 'rename')) {
      another.add(key);
      // The part before the mark says what the percentage applies to.
      const at = code.search(PERCENT);
      names.set(key, isPercent ? `${code.slice(0, at + 1)}${freeCode(taken, code.slice(at + 1) || 'P', false)}` : freeCode(taken, code, false));
      taken.add(names.get(key)!);
    } else if (!known || known.missing) {
      another.add(key);
      names.set(key, code);
    }
  }
  // A price made of something that has another code here is another price too.
  for (let before = -1; before !== another.size; ) {
    before = another.size;
    for (const key of keys) {
      if (another.has(key) || stays(key) || !clip.concepts[key].breakdown.some((l) => names.has(l.code) && names.get(l.code) !== l.code)) continue;
      another.add(key);
      names.set(key, freeCode(taken, clip.concepts[key].code, false));
      taken.add(names.get(key)!);
    }
  }
  for (const key of another) {
    const code = names.get(key)!;
    const { aliases: _, ...concept } = clip.concepts[key];
    const existing = replacedKeys.has(key) ? conceptOf(budget, key) : undefined;
    concepts.set(code, {
      ...concept,
      code,
      ...(existing?.aliases?.length ? { aliases: existing.aliases } : {}),
      breakdown: concept.breakdown.map((l) => ({
        ...l,
        code: names.get(l.code) ?? l.code,
        ...(l.percentCodes ? { percentCodes: l.percentCodes.map((c) => names.get(c) ?? c) } : {})
      }))
    });
  }
  return { names, replacedKeys };
}

/** A budget with nothing in it. */
export function emptyBudget(code: string, title: string, currency = 'EUR'): Budget {
  const concept: Concept = { code, unit: '', summary: cleanText(title), prices: [], chapter: true, breakdown: [] };
  return {
    kind: 'budget',
    header: { owner: '', version: 'FIEBDC-3/2020', date: '', program: 'VisorGuBIMGal', title: cleanText(title), priceLabels: [], comment: '', baseUrl: '' },
    currency,
    root: { id: '', concept: code, code, chapter: true, children: [], quantity: 1, lines: [] },
    concepts: { [code]: concept },
    rates: { indirect: 0, overhead: 13, profit: 6, discount: 0, vat: 21 },
    decimals: { ...DEFAULT_DECIMALS },
    bimFiles: [],
    rawRecords: []
  };
}

/**
 * The budget as it goes into a file. The prices and totals that are written next to a breakdown or a chapter
 * are brought up to date where they changed since `opened`, and nowhere else: a file may say something else
 * than its breakdown, and that is not ours to correct.
 */
export function budgetToSave(
  now: { budget: Budget; amounts: BudgetAmounts },
  opened: { budget: Budget; amounts: BudgetAmounts }
): Budget {
  const { budget, amounts } = now;
  if (budget === opened.budget) return budget;
  const concepts = new Concepts(budget);
  const count = priceSetCount(budget);
  for (let at = 0; at < count; at++) {
    const from = setIn(budget, at, opened.budget);
    const priced = pricedAt(budget, at);
    const { items } = at === 0 ? amounts : budgetAmounts(priced, amounts.basis);
    const direct = directCosts(priced);
    const before = new Map<string, number>();
    if (from >= 0) {
      const was = from === 0 ? opened.amounts : budgetAmounts(pricedAt(opened.budget, from), opened.amounts.basis);
      const learn = (item: BudgetItem) => {
        if (!before.has(item.concept)) before.set(item.concept, was.items.get(item.id)?.price ?? 0);
        item.children.forEach(learn);
      };
      learn(opened.budget.root);
    }
    const visit = (item: BudgetItem) => {
      item.children.forEach(visit);
      const concept = conceptOf({ concepts: concepts.all }, item.concept);
      const price = items.get(item.id)?.price ?? 0;
      const isRoot = item === budget.root;
      if (!concept || amounts.percentItems.has(item.id)) return;
      // The total that is written says how the file is read. One that was not the first says so for the first time.
      const isNew = at === 0 && from !== 0 && item.chapter;
      if (isRoot ? budget.kind === 'priceBank' : before.get(item.concept) === price && !isNew) return;
      // Of the prices that do not count, only what is another figure now.
      if (at > 0 && before.get(item.concept) === price) return;
      if (!isRoot && item.chapter && concept.prices.length === 0) return;
      // Without anything in its breakdown, the written price is the one that counts, and has no indirect costs.
      if (!item.chapter && (!concept.breakdown.length || amounts.basis.from === 'written' || !direct(item.concept))) return;
      if (priceAt(concept, at) !== price || concept.prices.length === 0) {
        concepts.set(item.concept, { ...concept, prices: withPriceAt(concept.prices, at, price, count) });
      }
    };
    visit(budget.root);
  }
  return { ...budget, concepts: concepts.all };
}
