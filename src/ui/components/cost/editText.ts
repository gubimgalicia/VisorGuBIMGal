import type { BudgetAmounts } from '../../../domain/cost/amounts';
import { readBudget } from '../../../domain/cost/readBudget';
import { writeBc3 } from '../../../domain/cost/bc3Write';
import { titleOf } from '../../../domain/cost/budgetRows';
import { clipOf, emptyBudget, type BudgetClip } from '../../../domain/cost/editBudget';
import { conceptOf, type Budget, type LineDims, type MeasurementLine } from '../../../domain/cost/types';
import { formatNumber } from '../../i18n';
import { parseAmount } from './costFormat';

/** A figure to be typed over: as this language writes it, without thousands. */
export const numberText = (value: number): string => formatNumber(value, { useGrouping: false, maximumFractionDigits: 10 });

/** The cells of a copied table. A cell in quotes may have line breaks and quotes inside. */
export function cellsOf(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    rows.at(-1)!.push(cell);
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"' && cell === '' && closes(text, i)) quoted = true;
    else if (char === '\t') endCell();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      endCell();
      rows.push([]);
    } else cell += char;
  }
  if (cell !== '' || rows.at(-1)!.length > 0) endCell();
  else rows.pop();
  return rows;
}

/** The inches of `"3/4" pipe` are no quotes of a table: those end where the cell does. */
function closes(text: string, start: number): boolean {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] !== '"') continue;
    if (text[i + 1] === '"') i++;
    else return i + 1 === text.length || '\t\r\n'.includes(text[i + 1]);
  }
  return false;
}

const quote = (cell: string): string => (/["\t\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);
export const textOfCells = (rows: ReadonlyArray<readonly string[]>): string => rows.map((r) => r.map(quote).join('\t')).join('\r\n');

export type PastedLines =
  | { lines: MeasurementLine[]; count: number; /** Columns that do not fit. */ left: number }
  /** Something that is not a number where one goes. Nothing is pasted then. */
  | { row: number; text: string };

const LINE_COLUMNS = 5;
const EMPTY_LINE: MeasurementLine = { kind: 'normal', comment: '', guids: [], dims: [null, null, null, null] };

/**
 * The lines with a table of Excel over them, from that cell on: the comment is column 0 and the dimensions
 * are 1 to 4. A first row with only titles is left out.
 */
export function pasteLines(lines: readonly MeasurementLine[], at: { row: number; column: number }, text: string, locale: string): PastedLines {
  let rows = cellsOf(text);
  const { column } = at;
  const figures = (cells: readonly string[]) => cells.slice(Math.max(0, 1 - column), LINE_COLUMNS - column).map((c) => c.trim());
  const isTitle = (cells: readonly string[]) => {
    const found = figures(cells).filter(Boolean);
    return found.length > 0 && found.every((c) => !/\d/.test(c));
  };
  const skipped = rows.length > 1 && isTitle(rows[0]) ? 1 : 0;
  rows = rows.slice(skipped);
  const next = [...lines];
  for (const [i, cells] of rows.entries()) {
    const line = next[at.row + i] ?? EMPTY_LINE;
    const dims: LineDims = [...line.dims];
    let { comment } = line;
    for (let c = 0; c < cells.length && column + c < LINE_COLUMNS; c++) {
      const cell = cells[c].trim();
      if (column + c === 0) {
        comment = cell;
        continue;
      }
      const value = cell === '' ? null : parseAmount(cell, locale);
      if (value === null && cell !== '') return { row: i + skipped + 1, text: cell };
      dims[column + c - 1] = value;
    }
    const isSum = line.kind === 'partial' || line.kind === 'cumulative';
    const kind = isSum && dims.some((d) => d !== null) ? 'normal' : line.kind;
    const pasted: MeasurementLine = { ...line, kind, comment, dims };
    // The comment of a formula is the formula.
    next[at.row + i] = kind === 'formula' ? { ...pasted, formula: comment } : pasted;
  }
  const widest = Math.max(0, ...rows.map((r) => r.length));
  return { lines: next, count: rows.length, left: Math.max(0, column + widest - LINE_COLUMNS) };
}

// --- Items on the clipboard ----------------------------------------------------

/** A small budget with only those items: any program that reads BC3 text can take it. */
export function clipToBc3(clip: BudgetClip, from: Budget): string {
  const budget = emptyBudget('PORTAPAPELES', '', from.currency);
  const { bytes } = writeBc3(
    {
      ...budget,
      header: { ...budget.header, priceLabels: [...(clip.priceLabels ?? [])] },
      decimals: from.decimals,
      rates: from.rates,
      root: { ...budget.root, children: clip.items },
      concepts: { ...clip.concepts, ...budget.concepts }
    },
    { charset: 'UTF-8' }
  );
  return new TextDecoder().decode(bytes);
}

export const isBc3Text = (text: string): boolean => /^\s*~[VKC]\s*\|/i.test(text);

export function clipFromBc3(text: string): BudgetClip | null {
  const read = readBudget(new TextEncoder().encode(text), 'UTF-8');
  if (!read.ok) return null;
  const { budget } = read.value;
  const clip = clipOf(budget, budget.root.children.map((c) => c.id));
  return clip.items.length > 0 ? clip : null;
}

/** The items as a table, for Excel. */
export function clipToTable(clip: BudgetClip, budget: Budget, amounts: BudgetAmounts): string {
  const rows: string[][] = [];
  const visit = (item: (typeof clip.items)[number]) => {
    const figures = amounts.items.get(item.id);
    rows.push([
      item.code,
      conceptOf(budget, item.concept)?.unit ?? '',
      titleOf(budget, item.concept),
      item.chapter ? '' : numberText(item.quantity),
      item.chapter ? '' : numberText(figures?.price ?? 0),
      numberText(figures?.amount ?? 0)
    ]);
    item.children.forEach(visit);
  };
  clip.items.forEach(visit);
  return textOfCells(rows);
}
