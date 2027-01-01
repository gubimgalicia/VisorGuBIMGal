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

export interface Bc3SpecLink {
  sectionCode: string;
  paragraph: string;
  /** Where it holds, or empty when it is everywhere. */
  territory: string;
}

export interface ParsedBc3Specs {
  /** Catalog of section labels defined by `~L||SEC\TITLE\...|`. */
  sectionTitles: ReadonlyMap<string, string>;
  /** Direct clauses keyed by bare concept or specification code. */
  clausesByCode: ReadonlyMap<string, readonly Bc3SpecClause[]>;
  /** By concept, the paragraphs (`~J`) that it has: `~Q | CONCEPT\ | SECTION \ PARAGRAPH \ TERRITORY; \ ... |`. */
  linksByConcept: ReadonlyMap<string, readonly Bc3SpecLink[]>;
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
  const linkCells = new Map<string, string[]>();
  const territories = new Map<string, string>();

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
    if (tag !== 'L' && tag !== 'Q' && tag !== 'J' && tag !== 'W') continue;

    if (tag === 'Q') {
      // The last one of a concept takes the place of those before.
      const cells = (fields[2] ?? '').split('\\').map((c) => c.trim());
      for (const concept of (fields[1] ?? '').split('\\').map(bareCode).filter(Boolean)) linkCells.set(concept, cells);
      continue;
    }
    if (tag === 'W') {
      const cells = (fields[1] ?? '').split('\\').map((c) => c.trim());
      for (let i = 0; i + 1 < cells.length; i += 2) territories.set(cells[i], cells[i + 1]);
      continue;
    }

    const code = bareCode(fields[1] ?? '');
    // The fields after it are names of files, not texts.
    const cells = (fields[2] ?? '').split('\\');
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

    // A paragraph is only its text: its section is in `~Q`.
    if (tag === 'J') pushClause(code, '', cells.join('\n'), tag);
    else if (cells.length === 1) {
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

  const linksByConcept = new Map<string, Bc3SpecLink[]>();
  for (const [concept, cells] of linkCells) {
    // Some files leave the territory out, though the standard has a place for it.
    const width = cells[2] && !cells[2].includes(';') && sectionTitles.has(cells[2]) ? 2 : 3;
    const links: Bc3SpecLink[] = [];
    for (let i = 0; i + 1 < cells.length; i += width) {
      if (!cells[i + 1]) continue;
      const where = width === 3 ? (cells[i + 2] ?? '').split(';').map((w) => w.trim()).filter((w) => w !== '' && w !== '*') : [];
      links.push({ sectionCode: cells[i], paragraph: bareCode(cells[i + 1]), territory: where.map((w) => territories.get(w) || w).join(', ') });
    }
    linksByConcept.set(concept, links);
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

  const collect = (specCode: string, link?: Bc3SpecLink) => {
    for (const own of parsed.clausesByCode.get(specCode) ?? []) {
      const title = link && (parsed.sectionTitles.get(link.sectionCode) || link.sectionCode);
      const clause = link ? { ...own, sectionCode: link.sectionCode, sectionTitle: link.territory ? `${title} (${link.territory})` : title! } : own;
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
      collect(linked.paragraph, linked);
    }
  }
  return out;
}
