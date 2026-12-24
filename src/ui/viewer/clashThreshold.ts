/**
 * K1 (docs/14): ignore hard clashes whose penetration is below a threshold.
 *
 * The threshold is applied to an existing clash result, without running the detection again.
 * Soft clashes (`penetrationM = 0`, reported by gap) are never hidden by it.
 */
import type { ClashDisplayEntry } from './clashDetector';

/**
 * Reads the «Ignorar penetraciones menores de (mm)» field. Accepts a decimal comma.
 * Empty, negative or non-numeric input means no threshold (0).
 */
export function parseIgnoreBelowMm(text: string): number {
  const value = Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** True when a hard clash penetrates strictly less than `thresholdMm`. */
export function isBelowPenetrationThreshold(
  entry: Pick<ClashDisplayEntry, 'kind' | 'penetrationM'>,
  thresholdMm: number
): boolean {
  return thresholdMm > 0 && entry.kind === 'hard' && entry.penetrationM * 1000 < thresholdMm;
}

export interface ClashThresholdSplit<T> {
  /** Entries shown, counted, exported to DXF/CSV and saved as BCF. Input order is kept. */
  kept: T[];
  /** Hard clashes below the threshold. Input order is kept. */
  ignored: T[];
}

export function splitByPenetrationThreshold<T extends Pick<ClashDisplayEntry, 'kind' | 'penetrationM'>>(
  entries: readonly T[],
  thresholdMm: number
): ClashThresholdSplit<T> {
  const kept: T[] = [];
  const ignored: T[] = [];
  for (const entry of entries) {
    (isBelowPenetrationThreshold(entry, thresholdMm) ? ignored : kept).push(entry);
  }
  return { kept, ignored };
}
