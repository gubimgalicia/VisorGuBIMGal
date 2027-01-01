/**
 * Domain engine for Quality Control (C4): inspection & testing plan, test results tracking,
 * sampling-frequency verification against budget quantities, QC budget (% PEM), and
 * non-conformity integration with BCF topics.
 */

import { en, es, gl, intlTag } from '../../shared/i18n';
import type { BcfTopic } from '../bcf/bcfTypes';
import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import { extraTable, type ExtraRow } from './budgetExtras';
import { findItem, titleOf } from './budgetRows';
import { roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget } from './types';
import { workLeavesOf } from './safetyHealth';
import {
  QUALITY_CATEGORIES,
  type QualityCategory,
  type QualityCheck,
  type QualityResult
} from './qualityData';

export type QualityCheckStatus = 'planned' | 'inProgress' | 'passed' | 'conditional' | 'nonConforming';

export interface QualityResultEvaluation {
  result: QualityResult;
  bcfStatus: string | null;
  bcfMissing: boolean;
  needsBcf: boolean;
}

export interface QualityCheckEvaluation {
  key: string;
  check: QualityCheck;
  status: QualityCheckStatus;
  executedCount: number;
  passedCount: number;
  failedCount: number;
  conditionalCount: number;
  pendingCount: number;
  estimatedCost: number;
  itemQuantity: number | null;
  itemUnit: string;
  itemGone: boolean;
  recommendedLots: number | null;
  underSampled: boolean;
  results: readonly QualityResultEvaluation[];
}

export interface QualityCategorySummary {
  category: QualityCategory;
  checks: number;
  planned: number;
  executed: number;
  passed: number;
  failed: number;
  estimatedCost: number;
}

export interface QualitySummary {
  checks: QualityCheckEvaluation[];
  byCategory: QualityCategorySummary[];
  totals: {
    totalChecks: number;
    totalPlanned: number;
    totalExecuted: number;
    passedCount: number;
    failedCount: number;
    conditionalCount: number;
    pendingCount: number;
    compliancePct: number;
    estimatedCost: number;
    pem: number;
    pemSharePercent: number;
    openBcfCount: number;
    failWithoutBcfCount: number;
    underSampledCount: number;
    goneItemsCount: number;
  };
}

const numSuffix = (key: string): number => Number(key.replace(/^\D+/, '')) || 0;

/** All quality checks in creation order. */
export function qualityChecksOf(budget: Pick<Budget, 'extras'>): Array<[key: string, check: QualityCheck]> {
  return Object.entries(extraTable(budget, 'quality')).sort(
    ([a], [b]) => numSuffix(a) - numSuffix(b) || (a < b ? -1 : 1)
  );
}

export function nextQualityKey(budget: Pick<Budget, 'extras'>): string {
  const max = qualityChecksOf(budget).reduce((m, [k]) => Math.max(m, numSuffix(k)), 0);
  return `qc${max + 1}`;
}

export function nextQualityCode(budget: Pick<Budget, 'extras'>, offset = 0): string {
  const max = qualityChecksOf(budget).reduce((m, [, c]) => {
    const match = c.code.match(/(\d+)$/);
    return Math.max(m, match ? Number(match[1]) : 0);
  }, 0);
  return `ENS-${String(max + 1 + offset).padStart(3, '0')}`;
}

export function nextResultId(results: readonly QualityResult[]): string {
  const max = results.reduce((m, r) => Math.max(m, numSuffix(r.id)), 0);
  return `r${max + 1}`;
}

const CLOSED_BCF = new Set(['closed', 'resolved', 'cerrada', 'resuelta']);

/** Evaluates the Quality Control Plan, checking sampling vs budget quantities and BCF non-conformities. */
export function evaluateQualityPlan(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  bcfTopics: readonly Pick<BcfTopic, 'guid' | 'topicStatus' | 'title'>[] = []
): QualitySummary {
  const { budget, amounts } = read;
  const amtDec = budget.decimals.amount;
  const entries = qualityChecksOf(budget);
  const bcfByGuid = new Map(bcfTopics.map((tp) => [tp.guid.toLowerCase(), tp]));

  const catMap = new Map<QualityCategory, QualityCategorySummary>(
    QUALITY_CATEGORIES.map((category) => [
      category,
      { category, checks: 0, planned: 0, executed: 0, passed: 0, failed: 0, estimatedCost: 0 }
    ])
  );

  let totalPlanned = 0;
  let totalExecuted = 0;
  let passedCount = 0;
  let failedCount = 0;
  let conditionalCount = 0;
  let pendingCount = 0;
  let estimatedCost = 0;
  let openBcfCount = 0;
  let failWithoutBcfCount = 0;
  let underSampledCount = 0;
  let goneItemsCount = 0;

  const checks: QualityCheckEvaluation[] = entries.map(([key, check]) => {
    const linked = check.itemId !== null ? findItem(budget.root, check.itemId) : null;
    const itemGone = check.itemId === null && check.itemCode !== '';
    if (itemGone) goneItemsCount++;

    const itemQuantity = linked ? linked.quantity : null;
    const itemUnit = linked ? (conceptOf(budget, linked.concept)?.unit ?? '') : '';
    const recommendedLots =
      check.lotSize !== null && check.lotSize > 0 && itemQuantity !== null && Math.abs(itemQuantity) > 0
        ? Math.max(1, Math.ceil(Math.abs(itemQuantity) / check.lotSize))
        : null;
    const underSampled = recommendedLots !== null && check.plannedCount < recommendedLots;
    if (underSampled) underSampledCount++;

    let pass = 0;
    let fail = 0;
    let cond = 0;
    let pend = 0;

    const evalResults: QualityResultEvaluation[] = check.results.map((result) => {
      if (result.status === 'pass') pass++;
      else if (result.status === 'fail') fail++;
      else if (result.status === 'conditional') cond++;
      else pend++;

      const bcf = result.bcfTopicGuid ? bcfByGuid.get(result.bcfTopicGuid.toLowerCase()) : undefined;
      const bcfStatus = bcf?.topicStatus ?? null;
      const bcfMissing = Boolean(result.bcfTopicGuid && !bcf);
      const needsBcf = result.status === 'fail' && !result.bcfTopicGuid;

      if (needsBcf) failWithoutBcfCount++;
      if (bcf && !CLOSED_BCF.has(bcf.topicStatus.trim().toLowerCase())) openBcfCount++;

      return { result, bcfStatus, bcfMissing, needsBcf };
    });

    const executed = pass + fail + cond;
    const cost = roundTo(check.plannedCount * check.unitCost, amtDec);

    let status: QualityCheckStatus = 'planned';
    if (fail > 0) status = 'nonConforming';
    else if (cond > 0) status = 'conditional';
    else if (executed >= check.plannedCount && pass === executed && executed > 0) status = 'passed';
    else if (check.results.length > 0) status = 'inProgress';

    totalPlanned += check.plannedCount;
    totalExecuted += executed;
    passedCount += pass;
    failedCount += fail;
    conditionalCount += cond;
    pendingCount += pend;
    estimatedCost = roundTo(estimatedCost + cost, amtDec);

    const cat = catMap.get(check.category)!;
    cat.checks++;
    cat.planned += check.plannedCount;
    cat.executed += executed;
    cat.passed += pass;
    cat.failed += fail;
    cat.estimatedCost = roundTo(cat.estimatedCost + cost, amtDec);

    return {
      key,
      check,
      status,
      executedCount: executed,
      passedCount: pass,
      failedCount: fail,
      conditionalCount: cond,
      pendingCount: pend,
      estimatedCost: cost,
      itemQuantity,
      itemUnit,
      itemGone,
      recommendedLots,
      underSampled,
      results: evalResults
    };
  });

  const pem = amounts.pem;
  const pemSharePercent = pem > 0 ? roundTo((estimatedCost / pem) * 100, 2) : 0;
  const compliancePct = totalExecuted > 0 ? roundTo((passedCount / totalExecuted) * 100, 1) : 0;

  return {
    checks,
    byCategory: [...catMap.values()],
    totals: {
      totalChecks: checks.length,
      totalPlanned,
      totalExecuted,
      passedCount,
      failedCount,
      conditionalCount,
      pendingCount,
      compliancePct,
      estimatedCost,
      pem,
      pemSharePercent,
      openBcfCount,
      failWithoutBcfCount,
      underSampledCount,
      goneItemsCount
    }
  };
}

/**
 * Builds a BCF 3.0 `BcfTopic` representing a Quality Control non-conformity (C4 -> BCF integration).
 * Pure domain builder: caller supplies `guid` and `nowIso` and commits to `bcfStore.addPendingTopic`.
 */
export function buildQualityBcfTopic(
  check: QualityCheck,
  result: QualityResult,
  options: {
    guid: string;
    nowIso: string;
    author?: string;
    locale?: string;
    itemGuids?: readonly string[];
  }
): BcfTopic {
  const s = qualityStringsFor(options.locale ?? 'es');
  const guids = [...new Set([...check.guids, ...(options.itemGuids ?? [])])].filter(Boolean);
  const titleParts = [s.bcfPrefix, check.code || check.title, result.lot ? `(${result.lot})` : ''].filter(Boolean);
  const descLines = [
    `${s.colTitle}: ${check.title}`,
    check.itemCode ? `${s.colItem}: ${check.itemCode} — ${check.itemSummary}` : '',
    check.standard ? `${s.colStandard}: ${check.standard}` : '',
    result.lot ? `${s.colLot}: ${result.lot}` : '',
    result.date ? `${s.colDate}: ${result.date}` : '',
    result.lab ? `${s.colLab}: ${result.lab}` : '',
    result.requiredValue ? `${s.colRequired}: ${result.requiredValue}` : '',
    result.measuredValue ? `${s.colMeasured}: ${result.measuredValue}` : '',
    result.note ? `${s.colNote}: ${result.note}` : ''
  ].filter(Boolean);

  return {
    guid: options.guid.toLowerCase(),
    topicType: 'Issue',
    topicStatus: 'Open',
    priority: result.status === 'fail' ? 'High' : 'Normal',
    referenceLinks: [],
    title: `${titleParts.join(' ')} — ${check.title}`.slice(0, 140),
    labels: [s.bcfLabelQuality, s.bcfLabelNc],
    creationDate: options.nowIso,
    creationAuthor: options.author || 'guBIM',
    description: descLines.join('\n'),
    documentReferences: [],
    relatedTopics: [],
    comments: [],
    viewpoints:
      guids.length > 0
        ? [
            {
              guid: `${options.guid.toLowerCase().slice(0, 24)}000000000001`,
              index: 0,
              camera: null,
              selection: guids.map((ifcGuid) => ({ ifcGuid })),
              visibility: null,
              coloring: [
                {
                  color: result.status === 'fail' ? 'DC2626' : 'D97706',
                  components: guids.map((ifcGuid) => ({ ifcGuid }))
                }
              ],
              lines: [],
              clippingPlanes: [],
              bitmaps: []
            }
          ]
        : [],
    files: []
  };
}

// --- Orientative Quality Control Plan generator --------------------------------------------

const normText = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const normUnit = (u: string): string => u.trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\.$/, '');

/** Proposes an orientative Quality Control testing plan from the open budget's items (1 undoable step). */
export function suggestQualityPlan(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale = 'es'
): { rows: ExtraRow[]; created: number } {
  const { budget, amounts } = read;
  const s = qualityStringsFor(locale);
  const existingItemIds = new Set(qualityChecksOf(budget).map(([, c]) => c.itemId).filter(Boolean));
  const rows: ExtraRow[] = [];
  let keyBase = qualityChecksOf(budget).reduce((m, [k]) => Math.max(m, numSuffix(k)), 0);
  let codeOffset = 0;

  for (const item of workLeavesOf(read)) {
    if (amounts.percentItems.has(item.id) || existingItemIds.has(item.id) || item.quantity <= 0) continue;
    const concept = conceptOf(budget, item.concept);
    if (!concept) continue;
    const text = normText(`${concept.code} ${concept.summary} ${concept.text ?? ''}`);
    const u = normUnit(concept.unit);
    const guids = [...new Set(item.lines.flatMap((l) => l.guids))];

    let tpl: {
      title: string;
      category: QualityCategory;
      standard: string;
      frequency: string;
      lotSize: number | null;
      unitCost: number;
    } | null = null;

    if (/\b(hormigon|formigon|concrete|zapata|pilar|forjado|solera)\b/.test(text) && u === 'm3') {
      tpl = {
        title: s.templates.concrete,
        category: 'material',
        standard: 'UNE-EN 12390-3 / Código Estructural',
        frequency: '1 / 100 m³',
        lotSize: 100,
        unitCost: 95
      };
    } else if (/\b(acero|aceiro|ferralla|armadura|rebar|steel)\b/.test(text) && (u === 'kg' || u === 't')) {
      tpl = {
        title: s.templates.steel,
        category: 'reception',
        standard: 'UNE-EN ISO 15630-1 / Código Estructural',
        frequency: u === 'kg' ? '1 / 40.000 kg' : '1 / 40 t',
        lotSize: u === 'kg' ? 40000 : 40,
        unitCost: 140
      };
    } else if (/\b(excavacion|terraplen|relleno|compactacion|zahorra|subbase|earthwork)\b/.test(text) && u === 'm3') {
      tpl = {
        title: s.templates.earthworks,
        category: 'execution',
        standard: 'UNE 103501 / PG-3',
        frequency: '1 / 500 m³',
        lotSize: 500,
        unitCost: 85
      };
    } else if (/\b(impermeabiliz|cubierta|lamina|waterproof|roof)\b/.test(text) && u === 'm2') {
      tpl = {
        title: s.templates.waterproofing,
        category: 'service',
        standard: 'CTE DB-HS1',
        frequency: '1 / 500 m²',
        lotSize: 500,
        unitCost: 120
      };
    } else if (/\b(ladrillo|fabrica|bloque|tabique|mamposteria|brick|masonry)\b/.test(text) && u === 'm2') {
      tpl = {
        title: s.templates.masonry,
        category: 'reception',
        standard: 'CTE DB-SE-F / UNE-EN 771',
        frequency: '1 / 500 m²',
        lotSize: 500,
        unitCost: 70
      };
    } else if (/\b(fontaneria|tuberia|tubaxe|saneamiento|calefaccion|climatiz|plumbing|hvac)\b/.test(text)) {
      tpl = {
        title: s.templates.plumbing,
        category: 'service',
        standard: 'CTE DB-HS4 / RITE',
        frequency: '1 / circuito',
        lotSize: null,
        unitCost: 110
      };
    } else if (/\b(electric|cable|cuadro|alumbrado|iluminacion|lighting)\b/.test(text)) {
      tpl = {
        title: s.templates.electrical,
        category: 'service',
        standard: 'REBT ITC-BT-19 / UNE-HD 60364',
        frequency: '1 / instalación',
        lotSize: null,
        unitCost: 130
      };
    }

    if (!tpl) continue;
    keyBase++;
    const plannedCount =
      tpl.lotSize !== null && tpl.lotSize > 0 ? Math.max(1, Math.ceil(item.quantity / tpl.lotSize)) : 1;
    const check: QualityCheck = {
      code: nextQualityCode(budget, codeOffset++),
      title: tpl.title,
      category: tpl.category,
      itemId: item.id,
      itemCode: item.code,
      itemSummary: titleOf(budget, item.concept),
      standard: tpl.standard,
      frequency: tpl.frequency,
      lotSize: tpl.lotSize,
      plannedCount,
      unitCost: tpl.unitCost,
      guids,
      results: [],
      notes: ''
    };
    rows.push(['quality', `qc${keyBase}`, check]);
  }

  return { rows, created: rows.length };
}

// --- Document exporters (Markdown, HTML, Excel) ---------------------------------------------

function qualityStringsFor(locale: string) {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.costTools.quality;
  if (norm.startsWith('en')) return en.costTools.quality;
  return es.costTools.quality;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** A bar or a new line would break the table. */
const cellText = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function fmtNum(v: number, locale: string, signed = 2): string {
  const dec = Math.abs(signed);
  try {
    return new Intl.NumberFormat(intlTag(locale), { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(v);
  } catch {
    return v.toFixed(dec);
  }
}

export function qualityPlanToMarkdown(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: QualitySummary,
  locale: string
): string {
  const s = qualityStringsFor(locale);
  const project = read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || s.defaultTitle;
  const cur = read.budget.currency || 'EUR';
  const amtDec = read.budget.decimals.amount;
  const lines: string[] = [];

  lines.push(`# ${s.docHeading}`);
  lines.push('');
  lines.push(`**${project}**`);
  lines.push('');
  lines.push(`- ${s.kpiChecks}: ${summary.totals.totalChecks} (${summary.totals.totalPlanned} ${s.colPlanned})`);
  lines.push(`- ${s.kpiExecuted}: ${summary.totals.totalExecuted} (${fmtNum(summary.totals.compliancePct, locale, 1)} %)`);
  lines.push(`- ${s.kpiFailed}: ${summary.totals.failedCount} · ${s.kpiOpenBcf}: ${summary.totals.openBcfCount}`);
  lines.push(
    `- ${s.kpiBudget}: ${fmtNum(summary.totals.estimatedCost, locale, amtDec)} ${cur} (${fmtNum(summary.totals.pemSharePercent, locale, 2)} % PEM)`
  );
  lines.push('');

  lines.push(`## 1. ${s.tabPlan}`);
  lines.push('');
  lines.push(`| ${s.colCode} | ${s.colTitle} | ${s.colCategory} | ${s.colItem} | ${s.colStandard} | ${s.colPlanned} | ${s.colExecuted} | ${s.colStatus} | ${s.colCost} |`);
  lines.push('|---|---|---|---|---|---:|---:|---|---:|');
  for (const row of summary.checks) {
    lines.push(
      `| ${cellText(row.check.code)} | ${cellText(row.check.title)} | ${s.categories[row.check.category]} | ${cellText(row.check.itemCode || '—')} | ${cellText(row.check.standard || '—')} | ${row.check.plannedCount} | ${row.executedCount} | ${s.statuses[row.status]} | ${fmtNum(row.estimatedCost, locale, amtDec)} ${cur} |`
    );
  }
  lines.push('');

  lines.push(`## 2. ${s.tabResults}`);
  lines.push('');
  const allResults = summary.checks.flatMap((c) => c.results.map((r) => ({ check: c.check, r })));
  if (allResults.length === 0) {
    lines.push(s.emptyResults);
  } else {
    lines.push(`| ${s.colCode} | ${s.colLot} | ${s.colDate} | ${s.colLab} | ${s.colMeasured} | ${s.colRequired} | ${s.colStatus} | ${s.colBcf} |`);
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const { check, r } of allResults) {
      const bcfText = r.result.bcfTopicGuid ? (r.bcfStatus ?? r.result.bcfTopicGuid.slice(0, 8)) : '—';
      lines.push(
        `| ${[check.code, r.result.lot, r.result.date, r.result.lab, r.result.measuredValue, r.result.requiredValue].map((x) => cellText(x || '—')).join(' | ')} | ${s.resultStatuses[r.result.status]} | ${bcfText} |`
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function qualityPlanToHtml(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: QualitySummary,
  locale: string
): string {
  const s = qualityStringsFor(locale);
  const project = read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || s.defaultTitle;
  const cur = read.budget.currency || 'EUR';
  const amtDec = read.budget.decimals.amount;
  const lang = (locale || 'es').slice(0, 2);

  const planRows = summary.checks
    .map(
      (row) =>
        `<tr${row.status === 'nonConforming' ? ' class="fail"' : ''}><td><code>${escapeHtml(row.check.code)}</code></td><td>${escapeHtml(row.check.title)}</td><td>${escapeHtml(s.categories[row.check.category])}</td><td>${escapeHtml(row.check.itemCode || '—')}</td><td>${escapeHtml(row.check.standard || '—')}</td><td class="num">${row.check.plannedCount}</td><td class="num">${row.executedCount}</td><td>${escapeHtml(s.statuses[row.status])}</td><td class="num">${escapeHtml(fmtNum(row.estimatedCost, locale, amtDec))} ${escapeHtml(cur)}</td></tr>`
    )
    .join('\n');

  const resRows = summary.checks
    .flatMap((c) =>
      c.results.map(
        (r) =>
          `<tr${r.result.status === 'fail' ? ' class="fail"' : ''}><td><code>${escapeHtml(c.check.code)}</code></td><td>${escapeHtml(r.result.lot || '—')}</td><td>${escapeHtml(r.result.date || '—')}</td><td>${escapeHtml(r.result.lab || '—')}</td><td>${escapeHtml(r.result.measuredValue || '—')}</td><td>${escapeHtml(r.result.requiredValue || '—')}</td><td>${escapeHtml(s.resultStatuses[r.result.status])}</td><td>${escapeHtml(r.result.bcfTopicGuid ? (r.bcfStatus ?? r.result.bcfTopicGuid.slice(0, 8)) : '—')}</td></tr>`
      )
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(s.docHeading)} — ${escapeHtml(project)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #0f172a; margin: 24px auto; max-width: 980px; line-height: 1.5; font-size: 13px; }
  h1 { font-size: 20px; border-bottom: 2px solid #1e3a8a; padding-bottom: 6px; margin-bottom: 4px; }
  h2 { font-size: 15px; color: #1e3a8a; margin-top: 22px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; }
  th { background: #1e3a8a; color: #fff; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.fail { background: #fef2f2; }
</style>
</head>
<body>
<h1>${escapeHtml(s.docHeading)}</h1>
<p><strong>${escapeHtml(project)}</strong> · ${escapeHtml(fmtNum(summary.totals.compliancePct, locale, 1))} % · ${escapeHtml(fmtNum(summary.totals.estimatedCost, locale, amtDec))} ${escapeHtml(cur)} (${escapeHtml(fmtNum(summary.totals.pemSharePercent, locale, 2))} % PEM)</p>
<h2>1. ${escapeHtml(s.tabPlan)}</h2>
<table>
<thead><tr><th>${escapeHtml(s.colCode)}</th><th>${escapeHtml(s.colTitle)}</th><th>${escapeHtml(s.colCategory)}</th><th>${escapeHtml(s.colItem)}</th><th>${escapeHtml(s.colStandard)}</th><th class="num">${escapeHtml(s.colPlanned)}</th><th class="num">${escapeHtml(s.colExecuted)}</th><th>${escapeHtml(s.colStatus)}</th><th class="num">${escapeHtml(s.colCost)}</th></tr></thead>
<tbody>${planRows || `<tr><td colspan="9">${escapeHtml(s.emptyPlan)}</td></tr>`}</tbody>
</table>
<h2>2. ${escapeHtml(s.tabResults)}</h2>
<table>
<thead><tr><th>${escapeHtml(s.colCode)}</th><th>${escapeHtml(s.colLot)}</th><th>${escapeHtml(s.colDate)}</th><th>${escapeHtml(s.colLab)}</th><th>${escapeHtml(s.colMeasured)}</th><th>${escapeHtml(s.colRequired)}</th><th>${escapeHtml(s.colStatus)}</th><th>${escapeHtml(s.colBcf)}</th></tr></thead>
<tbody>${resRows || `<tr><td colspan="8">${escapeHtml(s.emptyResults)}</td></tr>`}</tbody>
</table>
</body>
</html>`;
}

export async function qualityPlanToExcelBytes(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: QualitySummary,
  locale: string
): Promise<Uint8Array> {
  const s = qualityStringsFor(locale);
  const planRows: XlsxCellInput[][] = [
    ...summary.checks.map((row): XlsxCellInput[] => [
      row.check.code,
      row.check.title,
      s.categories[row.check.category],
      row.check.itemCode,
      row.check.standard,
      row.check.frequency,
      { value: row.check.plannedCount, style: 'number' },
      { value: row.executedCount, style: 'number' },
      { value: row.passedCount, style: 'number' },
      { value: row.failedCount, style: 'number' },
      s.statuses[row.status],
      { value: row.estimatedCost, style: 'money' }
    ]),
    [
      { value: s.totalLabel, style: 'total' },
      '',
      '',
      '',
      '',
      '',
      { value: summary.totals.totalPlanned, style: 'total' },
      { value: summary.totals.totalExecuted, style: 'total' },
      { value: summary.totals.passedCount, style: 'total' },
      { value: summary.totals.failedCount, style: 'total' },
      '',
      { value: summary.totals.estimatedCost, style: 'totalMoney' }
    ]
  ];

  const resultRows: XlsxCellInput[][] = summary.checks.flatMap((c) =>
    c.results.map((r): XlsxCellInput[] => [
      c.check.code,
      c.check.title,
      r.result.lot,
      r.result.date,
      r.result.lab,
      r.result.measuredValue,
      r.result.requiredValue,
      s.resultStatuses[r.result.status],
      r.result.bcfTopicGuid ? (r.bcfStatus ?? r.result.bcfTopicGuid) : '',
      r.result.note
    ])
  );

  const sheets: XlsxWriteSheet[] = [
    {
      name: s.sheetPlan.slice(0, 31),
      headers: [
        s.colCode,
        s.colTitle,
        s.colCategory,
        s.colItem,
        s.colStandard,
        s.colFrequency,
        s.colPlanned,
        s.colExecuted,
        s.colPassed,
        s.colFailed,
        s.colStatus,
        s.colCost
      ],
      rows: planRows,
      freezeRow: 1,
      colWidths: [12, 34, 16, 12, 24, 16, 10, 10, 10, 10, 16, 14]
    },
    {
      name: s.sheetResults.slice(0, 31),
      headers: [
        s.colCode,
        s.colTitle,
        s.colLot,
        s.colDate,
        s.colLab,
        s.colMeasured,
        s.colRequired,
        s.colStatus,
        s.colBcf,
        s.colNote
      ],
      rows: resultRows,
      freezeRow: 1,
      colWidths: [12, 30, 14, 12, 20, 16, 16, 14, 16, 28]
    }
  ];

  return writeXlsxWorkbook(sheets, {
    numberFormats: { money: '#,##0.00', quantity: '#,##0.000', percent: '0.0%' }
  });
}
