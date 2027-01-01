/**
 * Domain generator for Technical Specifications ("Pliego de Condiciones" — C1)
 * assembled from budget chapters, item descriptions, FIEBDC-3 `~L`/`~Q`/`~J` clauses,
 * breakdown material/resource texts, and open BC3 price banks.
 */

import { en, es, gl, type I18nCatalogue } from '../../shared/i18n';
import { specsForConcept, type Bc3SpecClause } from './bc3Specs';
import { titleOf } from './budgetRows';
import { conceptOf, type Budget, type BudgetItem, type Concept } from './types';

export interface SpecBankSource {
  name: string;
  budget: Budget;
}

export interface SpecificationClauseItem {
  sectionCode: string;
  sectionTitle: string;
  text: string;
  source: 'budget-bc3' | 'bank-bc3';
  bankName?: string;
}

export interface SpecificationEntry {
  code: string;
  unit: string;
  summary: string;
  /** Descriptive technical text from the budget or enriched from a bank. */
  longText: string;
  /** Where `longText` came from (`null` if no long text exists anywhere). */
  longTextSource: 'budget' | 'bank' | null;
  longTextBankName?: string;
  /** Structured FIEBDC-3 `~L`/`~Q`/`~J` specification clauses. */
  clauses: readonly SpecificationClauseItem[];
  /** True when neither long text nor specification clauses were found. */
  missingSpec: boolean;
}

export interface SpecificationChapter {
  id: string;
  code: string;
  title: string;
  depth: number;
  longText: string;
  longTextSource: 'budget' | 'bank' | null;
  longTextBankName?: string;
  clauses: readonly SpecificationClauseItem[];
  items: readonly SpecificationEntry[];
}

export interface SpecificationStats {
  chapterCount: number;
  itemCount: number;
  itemsWithClauses: number;
  itemsWithTextOnly: number;
  itemsMissingSpecs: number;
  enrichedFromBanks: number;
  resourceCount: number;
}

export interface SpecificationDocument {
  projectTitle: string;
  generalConditions: string;
  chapters: readonly SpecificationChapter[];
  resources: readonly SpecificationEntry[];
  stats: SpecificationStats;
  /** Codes of items that have no descriptive text and no `~L`/`~Q`/`~J` clauses. */
  missingCodes: readonly string[];
}

export interface BuildSpecificationsOptions {
  /** Top-level chapter ids to include. Omit or empty = all chapters. */
  chapterIds?: readonly string[];
  /** Include long texts (`concept.text`) from budget chapters and items. Default true. */
  includeLongTexts?: boolean;
  /** Include FIEBDC-3 `~L`/`~Q`/`~J` specification clauses. Default true. */
  includeBc3Clauses?: boolean;
  /** Open BC3 price banks used to enrich missing texts or `~L`/`~Q`/`~J` clauses. */
  banks?: readonly SpecBankSource[];
  /** Include deduplicated breakdown materials/machinery/labor technical catalog. Default false. */
  includeResources?: boolean;
  /** Include general administrative/technical conditions preamble. Default true. */
  includeGeneralConditions?: boolean;
  /** Custom general conditions text (overrides default locale boilerplate when non-empty). */
  generalConditionsText?: string;
  /** Locale (`es`, `gl`, `en`) for default general conditions & export headings. */
  locale?: string;
}

type SpecStrings = I18nCatalogue['costTools']['specs'];

function specStringsFor(locale = 'es'): SpecStrings {
  const norm = locale.trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.costTools.specs;
  if (norm.startsWith('en')) return en.costTools.specs;
  return es.costTools.specs;
}

interface BankLookup {
  name: string;
  budget: Budget;
  byCode: Map<string, string>;
}

function indexBanks(banks: readonly SpecBankSource[]): BankLookup[] {
  return banks.map(({ name, budget }) => {
    const byCode = new Map<string, string>();
    for (const [key, c] of Object.entries(budget.concepts)) {
      if (c.missing) continue;
      if (!byCode.has(c.code)) byCode.set(c.code, key);
      for (const alias of c.aliases ?? []) {
        if (!byCode.has(alias)) byCode.set(alias, key);
      }
    }
    return { name, budget, byCode };
  });
}

function findInBank(concept: Concept, bank: BankLookup): string | null {
  const candidates = [concept.code, ...(concept.aliases ?? [])];
  for (const code of candidates) {
    const key = bank.byCode.get(code);
    if (key !== undefined) return key;
  }
  return null;
}

function mergeClauses(
  budgetClauses: readonly Bc3SpecClause[],
  bankClauses: ReadonlyArray<{ clause: Bc3SpecClause; bankName: string }>
): SpecificationClauseItem[] {
  const out: SpecificationClauseItem[] = [];
  const seen = new Set<string>();
  for (const c of budgetClauses) {
    const sig = `${c.sectionCode}::${c.text}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({
      sectionCode: c.sectionCode,
      sectionTitle: c.sectionTitle,
      text: c.text,
      source: 'budget-bc3'
    });
  }
  for (const { clause, bankName } of bankClauses) {
    const sig = `${clause.sectionCode}::${clause.text}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({
      sectionCode: clause.sectionCode,
      sectionTitle: clause.sectionTitle,
      text: clause.text,
      source: 'bank-bc3',
      bankName
    });
  }
  return out;
}

/**
 * Assembles a structured Technical Specifications ("Pliego de Condiciones") document from
 * the open budget's chapters, items, FIEBDC-3 `~L`/`~Q`/`~J` clauses, breakdown resources,
 * and any open price banks.
 */
export function buildSpecifications(
  budget: Budget,
  options: BuildSpecificationsOptions = {}
): SpecificationDocument {
  const includeLongTexts = options.includeLongTexts !== false;
  const includeBc3Clauses = options.includeBc3Clauses !== false;
  const includeResources = Boolean(options.includeResources);
  const includeGeneral = options.includeGeneralConditions !== false;
  const strings = specStringsFor(options.locale);
  const bankLookups = indexBanks(options.banks ?? []);

  const selectedTopIds =
    options.chapterIds && options.chapterIds.length > 0 ? new Set(options.chapterIds) : null;

  const chapters: SpecificationChapter[] = [];
  const missingCodes: string[] = [];
  const missingSet = new Set<string>();
  const resourceKeys = new Set<string>();
  let totalItems = 0;
  let itemsWithClauses = 0;
  let itemsWithTextOnly = 0;
  let itemsMissingSpecs = 0;
  let enrichedFromBanks = 0;

  const resolveConceptSpec = (
    conceptKey: string,
    fallbackCode: string
  ): {
    concept: Concept | undefined;
    longText: string;
    longTextSource: 'budget' | 'bank' | null;
    longTextBankName?: string;
    clauses: SpecificationClauseItem[];
    wasEnriched: boolean;
  } => {
    const concept = conceptOf(budget, conceptKey);
    const budgetText = includeLongTexts ? (concept?.text ?? '').trim() : '';
    const budgetClauses = includeBc3Clauses ? specsForConcept(budget, conceptKey) : [];

    let longText = budgetText;
    let longTextSource: 'budget' | 'bank' | null = budgetText ? 'budget' : null;
    let longTextBankName: string | undefined;
    const bankClauses: Array<{ clause: Bc3SpecClause; bankName: string }> = [];
    let wasEnriched = false;

    const probe: Concept = concept ?? {
      code: fallbackCode,
      unit: '',
      summary: '',
      prices: [],
      breakdown: []
    };

    for (const bank of bankLookups) {
      const bankKey = findInBank(probe, bank);
      if (bankKey === null) continue;
      const bankConcept = conceptOf(bank.budget, bankKey);
      if (includeLongTexts && !longText && bankConcept?.text?.trim()) {
        longText = bankConcept.text.trim();
        longTextSource = 'bank';
        longTextBankName = bank.name;
        wasEnriched = true;
      }
      if (includeBc3Clauses) {
        const bClauses = specsForConcept(bank.budget, bankKey);
        if (bClauses.length > 0) {
          for (const clause of bClauses) bankClauses.push({ clause, bankName: bank.name });
        }
      }
    }

    const clauses = mergeClauses(budgetClauses, bankClauses);
    if (clauses.some((c) => c.source === 'bank-bc3')) wasEnriched = true;

    return { concept, longText, longTextSource, longTextBankName, clauses, wasEnriched };
  };

  const collectBreakdownResources = (conceptKey: string, visited: Set<string>) => {
    const c = conceptOf(budget, conceptKey);
    if (!c) return;
    for (const line of c.breakdown) {
      if (visited.has(line.code)) continue;
      visited.add(line.code);
      const child = conceptOf(budget, line.code);
      if (!child || child.chapter || /[%&]/.test(child.code)) continue;
      if (child.breakdown.length > 0) {
        collectBreakdownResources(line.code, visited);
      } else {
        resourceKeys.add(line.code);
      }
    }
  };

  const visitChapter = (chapter: BudgetItem, depth: number) => {
    const chSpec = resolveConceptSpec(chapter.concept, chapter.code);
    const items: SpecificationEntry[] = [];
    const seenConceptsInChapter = new Set<string>();

    for (const child of chapter.children) {
      if (child.chapter) continue;
      if (seenConceptsInChapter.has(child.concept)) continue;
      seenConceptsInChapter.add(child.concept);

      const resolved = resolveConceptSpec(child.concept, child.code);
      if (includeResources) collectBreakdownResources(child.concept, new Set<string>());

      const missingSpec = !resolved.longText && resolved.clauses.length === 0;
      totalItems++;
      if (resolved.clauses.length > 0) itemsWithClauses++;
      else if (resolved.longText) itemsWithTextOnly++;
      else {
        itemsMissingSpecs++;
        if (!missingSet.has(child.code)) {
          missingSet.add(child.code);
          missingCodes.push(child.code);
        }
      }
      if (resolved.wasEnriched) enrichedFromBanks++;

      items.push({
        code: child.code,
        unit: resolved.concept?.unit ?? '',
        summary: titleOf(budget, child.concept),
        longText: resolved.longText,
        longTextSource: resolved.longTextSource,
        ...(resolved.longTextBankName ? { longTextBankName: resolved.longTextBankName } : {}),
        clauses: resolved.clauses,
        missingSpec
      });
    }

    chapters.push({
      id: chapter.id,
      code: chapter.code,
      title: titleOf(budget, chapter.concept),
      depth,
      longText: chSpec.longText,
      longTextSource: chSpec.longTextSource,
      ...(chSpec.longTextBankName ? { longTextBankName: chSpec.longTextBankName } : {}),
      clauses: chSpec.clauses,
      items
    });

    for (const child of chapter.children) {
      if (child.chapter) visitChapter(child, depth + 1);
    }
  };

  // Top-level items directly under root (rare, e.g. flat budgets)
  const rootLeafs = budget.root.children.filter((c) => !c.chapter);
  if (rootLeafs.length > 0 && !selectedTopIds) {
    visitChapter({ ...budget.root, children: rootLeafs }, 0);
  }
  for (const child of budget.root.children) {
    if (!child.chapter) continue;
    if (selectedTopIds && !selectedTopIds.has(child.id)) continue;
    visitChapter(child, 0);
  }

  // Optional breakdown materials/resources catalog
  const resources: SpecificationEntry[] = [];
  if (includeResources) {
    for (const key of [...resourceKeys].sort()) {
      const resolved = resolveConceptSpec(key, key);
      if (!resolved.longText && resolved.clauses.length === 0) continue;
      resources.push({
        code: resolved.concept?.code ?? key,
        unit: resolved.concept?.unit ?? '',
        summary: resolved.concept?.summary ?? key,
        longText: resolved.longText,
        longTextSource: resolved.longTextSource,
        ...(resolved.longTextBankName ? { longTextBankName: resolved.longTextBankName } : {}),
        clauses: resolved.clauses,
        missingSpec: false
      });
    }
  }

  const projectTitle =
    budget.header.title || titleOf(budget, budget.root.concept) || budget.root.code || strings.defaultTitle;
  const generalConditions = includeGeneral
    ? (options.generalConditionsText?.trim() || strings.defaultGeneralText)
    : '';

  return {
    projectTitle,
    generalConditions,
    chapters,
    resources,
    stats: {
      chapterCount: chapters.length,
      itemCount: totalItems,
      itemsWithClauses,
      itemsWithTextOnly,
      itemsMissingSpecs,
      enrichedFromBanks,
      resourceCount: resources.length
    },
    missingCodes
  };
}

/** Exports an assembled `SpecificationDocument` to clean structured Markdown (`.md`). */
export function specificationsToMarkdown(doc: SpecificationDocument, locale = 'es'): string {
  const s = specStringsFor(locale);
  const lines: string[] = [];

  lines.push(`# ${s.docHeading}: ${doc.projectTitle}`);
  lines.push('');

  if (doc.generalConditions) {
    lines.push(`## 1. ${s.partGeneral}`);
    lines.push('');
    lines.push(doc.generalConditions);
    lines.push('');
  }

  lines.push(`## ${doc.generalConditions ? '2' : '1'}. ${s.partTechnical}`);
  lines.push('');

  for (const ch of doc.chapters) {
    const hashes = '#'.repeat(Math.min(5, 3 + ch.depth));
    lines.push(`${hashes} ${ch.code} — ${ch.title}`);
    lines.push('');
    if (ch.longText) {
      lines.push(ch.longText);
      lines.push('');
    }
    for (const c of ch.clauses) {
      const heading = c.sectionTitle || s.clauseGeneral;
      const src = c.bankName ? ` *(${c.bankName})*` : '';
      lines.push(`**${heading}**${src}: ${c.text}`);
      lines.push('');
    }
    for (const item of ch.items) {
      const unitStr = item.unit ? ` (${item.unit})` : '';
      lines.push(`#### ${item.code}${unitStr} — ${item.summary}`);
      lines.push('');
      if (item.longText) {
        const src = item.longTextBankName ? ` *(${item.longTextBankName})*` : '';
        lines.push(`${item.longText}${src}`);
        lines.push('');
      }
      for (const c of item.clauses) {
        const heading = c.sectionTitle || s.clauseGeneral;
        const src = c.bankName ? ` *(${c.bankName})*` : '';
        lines.push(`- **${heading}**${src}: ${c.text}`);
      }
      if (item.clauses.length > 0) lines.push('');
      if (item.missingSpec) {
        lines.push(`*${s.noSpecNote}*`);
        lines.push('');
      }
    }
  }

  if (doc.resources.length > 0) {
    const partNum = doc.generalConditions ? '3' : '2';
    lines.push(`## ${partNum}. ${s.partResources}`);
    lines.push('');
    for (const res of doc.resources) {
      const unitStr = res.unit ? ` (${res.unit})` : '';
      lines.push(`### ${res.code}${unitStr} — ${res.summary}`);
      lines.push('');
      if (res.longText) {
        lines.push(res.longText);
        lines.push('');
      }
      for (const c of res.clauses) {
        lines.push(`- **${c.sectionTitle || s.clauseGeneral}**: ${c.text}`);
      }
      if (res.clauses.length > 0) lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Exports an assembled `SpecificationDocument` to a standalone printable HTML document. */
export function specificationsToHtml(doc: SpecificationDocument, locale = 'es'): string {
  const s = specStringsFor(locale);
  const lang = locale.slice(0, 2) || 'es';
  const body: string[] = [];

  body.push(`<h1>${escapeHtml(s.docHeading)}: ${escapeHtml(doc.projectTitle)}</h1>`);

  if (doc.generalConditions) {
    body.push(`<section><h2>1. ${escapeHtml(s.partGeneral)}</h2>`);
    for (const para of doc.generalConditions.split(/\n{2,}/)) {
      body.push(`<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`);
    }
    body.push('</section>');
  }

  body.push(`<section><h2>${doc.generalConditions ? '2' : '1'}. ${escapeHtml(s.partTechnical)}</h2>`);
  for (const ch of doc.chapters) {
    body.push(`<article class="chapter depth-${Math.min(3, ch.depth)}">`);
    body.push(`<h3>${escapeHtml(ch.code)} — ${escapeHtml(ch.title)}</h3>`);
    if (ch.longText) body.push(`<p class="desc">${escapeHtml(ch.longText).replace(/\n/g, '<br>')}</p>`);
    for (const c of ch.clauses) {
      const src = c.bankName ? ` <span class="src">(${escapeHtml(c.bankName)})</span>` : '';
      body.push(`<p class="clause"><strong>${escapeHtml(c.sectionTitle || s.clauseGeneral)}:</strong>${src} ${escapeHtml(c.text).replace(/\n/g, '<br>')}</p>`);
    }
    for (const item of ch.items) {
      const unitStr = item.unit ? ` <span class="unit">(${escapeHtml(item.unit)})</span>` : '';
      body.push('<div class="item">');
      body.push(`<h4>${escapeHtml(item.code)}${unitStr} — ${escapeHtml(item.summary)}</h4>`);
      if (item.longText) {
        const src = item.longTextBankName ? ` <span class="src">(${escapeHtml(item.longTextBankName)})</span>` : '';
        body.push(`<p class="desc">${escapeHtml(item.longText).replace(/\n/g, '<br>')}${src}</p>`);
      }
      if (item.clauses.length > 0) {
        body.push('<ul>');
        for (const c of item.clauses) {
          const src = c.bankName ? ` <span class="src">(${escapeHtml(c.bankName)})</span>` : '';
          body.push(`<li><strong>${escapeHtml(c.sectionTitle || s.clauseGeneral)}:</strong>${src} ${escapeHtml(c.text).replace(/\n/g, '<br>')}</li>`);
        }
        body.push('</ul>');
      }
      if (item.missingSpec) body.push(`<p class="missing">${escapeHtml(s.noSpecNote)}</p>`);
      body.push('</div>');
    }
    body.push('</article>');
  }
  body.push('</section>');

  if (doc.resources.length > 0) {
    const partNum = doc.generalConditions ? '3' : '2';
    body.push(`<section><h2>${partNum}. ${escapeHtml(s.partResources)}</h2>`);
    for (const res of doc.resources) {
      const unitStr = res.unit ? ` <span class="unit">(${escapeHtml(res.unit)})</span>` : '';
      body.push('<div class="item">');
      body.push(`<h4>${escapeHtml(res.code)}${unitStr} — ${escapeHtml(res.summary)}</h4>`);
      if (res.longText) body.push(`<p class="desc">${escapeHtml(res.longText).replace(/\n/g, '<br>')}</p>`);
      if (res.clauses.length > 0) {
        body.push('<ul>');
        for (const c of res.clauses) {
          body.push(`<li><strong>${escapeHtml(c.sectionTitle || s.clauseGeneral)}:</strong> ${escapeHtml(c.text).replace(/\n/g, '<br>')}</li>`);
        }
        body.push('</ul>');
      }
      body.push('</div>');
    }
    body.push('</section>');
  }

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(s.docHeading)} — ${escapeHtml(doc.projectTitle)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color: #0f172a; max-width: 900px; margin: 24px auto; padding: 0 20px; line-height: 1.5; font-size: 13px; }
  h1 { font-size: 20px; border-bottom: 2px solid #1e3a8a; padding-bottom: 6px; color: #1e3a8a; }
  h2 { font-size: 16px; margin-top: 24px; color: #1e3a8a; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; }
  h3 { font-size: 14px; margin: 16px 0 6px; background: #f1f5f9; padding: 4px 8px; border-left: 3px solid #1e3a8a; }
  h4 { font-size: 13px; margin: 10px 0 4px; }
  .unit, .src { color: #475569; font-weight: 400; font-size: 12px; }
  .item { margin-left: 10px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
  .missing { color: #9a3412; font-style: italic; font-size: 12px; }
  ul { margin: 4px 0 6px 18px; padding: 0; }
  @media print { body { margin: 0; max-width: none; } }
</style>
</head>
<body>
${body.join('\n')}
</body>
</html>
`;
}
