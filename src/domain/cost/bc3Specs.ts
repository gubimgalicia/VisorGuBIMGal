/**
 * Reader for FIEBDC-3 technical specification records (`~L`, `~Q`, `~J`) stored verbatim in `Budget.rawRecords`.
 * Never mutates `rawRecords`, so BC3 export preserves every specification record losslessly.
 */

import { conceptOf, type Budget } from './types';

export interface Bc3SpecClause {
  /** Section code from `~L` (e.g. `01`, `02`, `M`, `E`), or empty string if untagged. */
  sectionCode: string;
  /** Human-readable section title from `~L||...` catalog when available. */
  sectionTitle: string;
  /** Clause body text. */
  text: string;
  /** Source BC3 record tag (`L` or `J`). */
  recordTag: 'L' | 'J';
  /** Original specification code (equals the concept code for direct clauses, or the linked `~Q` code). */
  specCode: string;
}

export interface ParsedBc3Specs {
  /** Catalog of section labels defined by `~L||SEC\TITLE\...|`. */
  sectionTitles: ReadonlyMap<string, string>;
  /** Direct clauses keyed by bare concept or specification code. */
  clausesByCode: ReadonlyMap<string, readonly Bc3SpecClause[]>;
  /** Links from bare concept code -> specification codes (`~Q|CONCEPTS|SPECS|`). */
  linksByConcept: ReadonlyMap<string, readonly string[]>;
}

/** True for FIEBDC-3 specification record tags (`~L`, `~Q`, `~J`). Called in one line by `bc3Read.ts`. */
export function isBc3SpecRecord(tag: string | undefined): boolean {
  const clean = (tag ?? '').trim().toUpperCase();
  return clean === 'L' || clean === 'Q' || clean === 'J';
}

function bareCode(code: string): string {
  return code.trim().replace(/#+$/, '');
}

const cache = new WeakMap<readonly string[], ParsedBc3Specs>();

/**
 * Parses `~L` (specification sections & clauses), `~Q` (concept-to-clause links) and `~J` (clause blocks)
 * from `budget.rawRecords` (cached by `rawRecords` array reference).
 */
export function parseBc3Specs(rawRecords: readonly string[]): ParsedBc3Specs {
  const hit = cache.get(rawRecords);
  if (hit) return hit;

  const sectionTitles = new Map<string, string>();
  const rawClauses = new Map<string, Array<{ sectionCode: string; text: string; recordTag: 'L' | 'J'; specCode: string }>>();
  const linksByConcept = new Map<string, string[]>();

  const pushClause = (
    specCode: string,
    sectionCode: string,
    text: string,
    recordTag: 'L' | 'J'
  ) => {
    const cleanText = text.trim();
    if (!cleanText || cleanText === 'NUL') return;
    const list = rawClauses.get(specCode) ?? [];
    if (!list.some((c) => c.sectionCode === sectionCode && c.text === cleanText)) {
      list.push({ sectionCode, text: cleanText, recordTag, specCode });
      rawClauses.set(specCode, list);
    }
  };

  for (const raw of rawRecords) {
    const fields = raw.split('|');
    const tag = (fields[0] ?? '').trim().toUpperCase();
    if (tag !== 'L' && tag !== 'Q' && tag !== 'J') continue;

    if (tag === 'Q') {
      // ~Q | CONCEPT_1 \ CONCEPT_2 \ | SPEC_1 \ SPEC_2 \ |
      const concepts = (fields[1] ?? '').split('\\').map(bareCode).filter(Boolean);
      const specs = (fields[2] ?? '').split('\\').map(bareCode).filter(Boolean);
      for (const c of concepts) {
        const list = linksByConcept.get(c) ?? [];
        for (const s of specs) {
          if (!list.includes(s)) list.push(s);
        }
        linksByConcept.set(c, list);
      }
      continue;
    }

    const code = bareCode(fields[1] ?? '');
    // Some FIEBDC-3/2007+ files write clauses in field 3 when field 2 is empty; fall back cleanly.
    const bodyField = (fields[2] ?? '').trim() ? fields[2] : (fields[3] ?? '');
    const cells = bodyField.split('\\');
    while (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
    if (cells.length === 0) continue;

    if (tag === 'L' && !code) {
      // Section catalog: ~L || SEC_CODE \ SEC_TITLE \ SEC_CODE_2 \ SEC_TITLE_2 \ |
      for (let i = 0; i + 1 < cells.length; i += 2) {
        const secCode = cells[i].trim();
        const secTitle = cells[i + 1].trim();
        if (secCode && secTitle) sectionTitles.set(secCode, secTitle);
      }
      continue;
    }

    if (!code) continue;

    if (cells.length === 1) {
      pushClause(code, '', cells[0], tag);
    } else if (cells.length % 2 === 0) {
      // Paired `SECTION \ TEXT \ SECTION \ TEXT`
      for (let i = 0; i + 1 < cells.length; i += 2) {
        const sec = cells[i].trim();
        const txt = cells[i + 1];
        pushClause(code, sec, txt, tag);
      }
    } else {
      // Fallback: if first cell looks like a short section code (<=12 chars, no spaces), treat pairs; else join as text
      const first = cells[0].trim();
      if (first.length > 0 && first.length <= 12 && !/\s/.test(first)) {
        for (let i = 0; i < cells.length; i += 2) {
          const sec = cells[i]?.trim() ?? '';
          const txt = cells[i + 1] ?? '';
          if (txt.trim()) pushClause(code, sec, txt, tag);
        }
      } else {
        pushClause(code, '', cells.join('\n'), tag);
      }
    }
  }

  const clausesByCode = new Map<string, Bc3SpecClause[]>();
  for (const [specCode, list] of rawClauses) {
    clausesByCode.set(
      specCode,
      list.map((c) => ({
        sectionCode: c.sectionCode,
        sectionTitle: (c.sectionCode && sectionTitles.get(c.sectionCode)) || c.sectionCode,
        text: c.text,
        recordTag: c.recordTag,
        specCode: c.specCode
      }))
    );
  }

  const parsed: ParsedBc3Specs = { sectionTitles, clausesByCode, linksByConcept };
  cache.set(rawRecords, parsed);
  return parsed;
}

/**
 * Resolves all FIEBDC-3 specification clauses (`~L`, `~Q`, `~J`) attached to `conceptKey`
 * (checking both primary code and `aliases`).
 */
export function specsForConcept(budget: Pick<Budget, 'rawRecords' | 'concepts'>, conceptKey: string): Bc3SpecClause[] {
  if (budget.rawRecords.length === 0) return [];
  const parsed = parseBc3Specs(budget.rawRecords);
  if (parsed.clausesByCode.size === 0) return [];

  const concept = conceptOf(budget, conceptKey);
  const candidateCodes = [concept?.code ?? conceptKey, ...(concept?.aliases ?? [])].map(bareCode).filter(Boolean);
  const out: Bc3SpecClause[] = [];
  const seen = new Set<string>();

  const collect = (specCode: string) => {
    for (const clause of parsed.clausesByCode.get(specCode) ?? []) {
      const sig = `${clause.sectionCode}::${clause.text}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        out.push(clause);
      }
    }
  };

  for (const code of candidateCodes) {
    collect(code);
    for (const linked of parsed.linksByConcept.get(code) ?? []) {
      collect(linked);
    }
  }
  return out;
}
