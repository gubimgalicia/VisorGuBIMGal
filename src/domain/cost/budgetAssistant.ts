/**
 * Privacy-first Budget Assistant (C8):
 * 1. Explicit data-sharing policies (`localOnly` by default — zero bytes leave the device)
 *    with deterministic payload redaction and exact preview (`buildExternalPayload`).
 * 2. Offline deterministic natural-language query & command engine in `es`, `gl`, `en`
 *    using exclusively `budgetAmounts`, `budgetMargins`, `editBudget`, `compareBudgets` and `roundTo`.
 * 3. Safe change proposal preview (`previewAssistantChange`) so neither local commands nor
 *    an optional external LLM can ever mutate the budget without exact PEM/Total preview and 1-step undo.
 */

import { intlTag } from '../../shared/i18n/format';
import { parseAmount } from './amountText';
import { budgetAmounts, type BudgetAmounts } from './amounts';
import { findItem, searchable, titleOf } from './budgetRows';
import { compareBudgets } from './compareBudgets';
import { leavesOf } from './costLinks';
import { editBudget, EditError, type BudgetChange, type EditRefusal } from './editBudget';
import { budgetMargins, costOf } from './itemCosts';
import { roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import { evaluateSafetyStudy } from './safetyHealth';
import { evaluateMaintenancePlan } from './maintenanceManual';
import { computeWasteSummary } from './wasteManagement';
import { computeCarbonSummary } from './carbonFootprint';
import { evaluateQualityPlan } from './qualityControl';
import { conceptOf, type Budget, type BudgetItem } from './types';

export type DataSharingScope =
  | 'localOnly'
  | 'structureOnly'
  | 'budgetNoThirdParty'
  | 'selectedContext';

export interface AssistantPrivacyConfig {
  scope: DataSharingScope;
  /** Optional OpenAI-compatible chat completions URL (e.g. http://localhost:11434/v1/chat/completions). */
  endpointUrl: string;
  /** Model identifier sent to the external/local endpoint. */
  model: string;
  /** Only used when `scope === 'selectedContext'`: include A3 cost/margin totals. */
  includeInternalCosts: boolean;
  /** Only used when `scope === 'selectedContext'`: include C2–C6 technical module summaries. */
  includeTechnicalModules: boolean;
}

export const DEFAULT_ASSISTANT_CONFIG: AssistantPrivacyConfig = {
  scope: 'localOnly',
  endpointUrl: '',
  model: '',
  includeInternalCosts: false,
  includeTechnicalModules: false
};

export interface AssistantProposedAction {
  summary: string;
  change: BudgetChange;
  skippedCount?: number;
}

export interface AssistantChangePreview {
  ok: true;
  beforePem: number;
  afterPem: number;
  deltaPem: number;
  beforeTotal: number;
  afterTotal: number;
  deltaTotal: number;
  changedItems: number;
}

export interface AssistantChangeRefusal {
  ok: false;
  refusal: EditRefusal;
}

export type AssistantPreviewResult = AssistantChangePreview | AssistantChangeRefusal;

export interface AssistantItemRef {
  id: string;
  code: string;
  title: string;
  amount: number;
}

export interface AssistantReply {
  text: string;
  items?: readonly AssistantItemRef[];
  proposal?: {
    action: AssistantProposedAction;
    preview: AssistantPreviewResult;
  };
  source: 'local' | 'external';
}

export interface ExternalPayloadPreview {
  allowed: boolean;
  scope: DataSharingScope;
  /** Exact JSON string that would be attached as budget context if an external call is made. */
  payloadText: string;
  bytes: number;
  includedFields: readonly string[];
  strippedFields: readonly string[];
}

function langOf(locale: string): 'es' | 'gl' | 'en' {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return 'gl';
  if (norm.startsWith('en')) return 'en';
  return 'es';
}

function fmtMoneyPlain(value: number, budget: Pick<Budget, 'currency' | 'decimals'>, locale: string): string {
  const dec = Math.abs(budget.decimals.amount);
  try {
    const nf = new Intl.NumberFormat(intlTag(locale || 'es-ES'), {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
      useGrouping: true
    });
    return budget.currency ? `${nf.format(value)} ${budget.currency}` : nf.format(value);
  } catch {
    return `${value.toFixed(dec)} ${budget.currency}`.trim();
  }
}

function fmtPct(value: number, locale: string): string {
  try {
    return `${new Intl.NumberFormat(intlTag(locale || 'es-ES'), { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(value)} %`;
  } catch {
    return `${value.toFixed(1)} %`;
  }
}

const fmtNumber = (value: number, locale: string): string => {
  try {
    return new Intl.NumberFormat(intlTag(locale || 'es-ES'), { maximumFractionDigits: 6, useGrouping: false }).format(value);
  } catch {
    return String(value);
  }
};

const RATE_NAMES = {
  es: { vat: 'IVA', overhead: 'gastos generales', profit: 'beneficio industrial', discount: 'baja' },
  gl: { vat: 'IVE', overhead: 'gastos xerais', profit: 'beneficio industrial', discount: 'baixa' },
  en: { vat: 'VAT', overhead: 'overhead', profit: 'profit', discount: 'discount' }
} as const;

/** What asks for a change, and not for an answer. */
const ORDER =
  /^[¿¡]?\s*(?:por favor,?\s+|please\s+)?(?:no\s+|don't\s+|do not\s+)?(?:(?:quiero|quisiera|querr[ií]a|puedes|podr[ií]as|quero|quixera|podes|poder[ií]as|can you|could you|i want to|i would like to)\s+)?(?:sub[ea]s?|subir|incrementar?|aumentar?|baj[ae]s?|bajar|rebajar?|baix[ae]s?|baixar|reduc[ei]r?|cambi[ae]r?|modifi(?:car?|que)|establec(?:er?|a)|actuali(?:zar?|ce)|corr[ei](?:gir|xir|ge|xe)|multiplicar?|divid[ei]r?|duplicar?|apli(?:car?|que)|muev[ea]|mov[ea]|mover|mud[ae]r?|pon|pone?r|poñer|fix[ae]r?|fij[ae]r?|a[ñn]ad[ei]r?|engad[ei]r?|crear?|borrar?|elimin[ae]r?|quitar?|increase|raise|decrease|lower|reduce|scale|set|change|modify|update|apply|multiply|divide|double|duplicate|add|new|create|delete|remove|move)\s/i;
/** What asks for the summary. */
const SUMMARY = /(resum|summar|\btota(l|is|les|ls)\b|\bpem\b|\bpec\b|presupuesto|orzamento|\bbudget\b|ayuda|axuda|\bhelp\b|(cuanto|canto|how much) .*(obra|works?|project)\b)/;

/**
 * Builds the exact, redacted context payload according to the chosen `DataSharingScope`.
 * Under `localOnly`, returns `allowed: false` and empty payload so zero budget data can ever be sent.
 */
export function buildExternalPayload(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  config: AssistantPrivacyConfig
): ExternalPayloadPreview {
  const { budget, amounts } = read;
  if (config.scope === 'localOnly') {
    return {
      allowed: false,
      scope: 'localOnly',
      payloadText: '',
      bytes: 0,
      includedFields: [],
      strippedFields: ['all']
    };
  }

  const leaves = leavesOf(budget.root);
  const MAX_ITEMS = 250;

  if (config.scope === 'structureOnly') {
    const data = {
      scope: 'structureOnly',
      chapters: budget.root.children.filter((c) => c.chapter).map((c) => ({
        code: c.code,
        itemCount: leavesOf(c).length
      })),
      items: leaves.slice(0, MAX_ITEMS).map((it) => ({
        code: it.code,
        unit: conceptOf(budget, it.concept)?.unit ?? '',
        summary: titleOf(budget, it.concept).slice(0, 120)
      })),
      truncated: leaves.length > MAX_ITEMS
    };
    const payloadText = JSON.stringify(data, null, 2);
    return {
      allowed: true,
      scope: 'structureOnly',
      payloadText,
      bytes: new TextEncoder().encode(payloadText).byteLength,
      includedFields: ['codes', 'units', 'summaries'],
      strippedFields: ['prices', 'quantities', 'amounts', 'costs', 'thirdParties', 'attachments', 'owner']
    };
  }

  if (config.scope === 'budgetNoThirdParty') {
    const data = {
      scope: 'budgetNoThirdParty',
      currency: budget.currency,
      rates: budget.rates,
      totals: {
        pem: amounts.pem,
        pec: amounts.pec,
        total: amounts.total
      },
      chapters: budget.root.children.filter((c) => c.chapter).map((c) => ({
        code: c.code,
        summary: titleOf(budget, c.concept).slice(0, 120),
        pem: amounts.items.get(c.id)?.amount ?? 0
      })),
      items: leaves.slice(0, MAX_ITEMS).map((it) => ({
        code: it.code,
        unit: conceptOf(budget, it.concept)?.unit ?? '',
        summary: titleOf(budget, it.concept).slice(0, 120),
        quantity: it.quantity,
        price: amounts.items.get(it.id)?.price ?? 0,
        amount: amounts.items.get(it.id)?.amount ?? 0
      })),
      truncated: leaves.length > MAX_ITEMS
    };
    const payloadText = JSON.stringify(data, null, 2);
    return {
      allowed: true,
      scope: 'budgetNoThirdParty',
      payloadText,
      bytes: new TextEncoder().encode(payloadText).byteLength,
      includedFields: ['codes', 'units', 'summaries', 'quantities', 'salePrices', 'totals'],
      strippedFields: ['costs', 'offers', 'suppliers', 'contracts', 'deliveries', 'invoices', 'accounting', 'attachments', 'owner']
    };
  }

  // selectedContext: budget + optional internal costs / technical module summaries (never binary files or suppliers/invoices PII)
  const data: Record<string, unknown> = {
    scope: 'selectedContext',
    currency: budget.currency,
    rates: budget.rates,
    totals: {
      pem: amounts.pem,
      pec: amounts.pec,
      total: amounts.total
    },
    chapters: budget.root.children.filter((c) => c.chapter).map((c) => ({
      code: c.code,
      summary: titleOf(budget, c.concept).slice(0, 120),
      pem: amounts.items.get(c.id)?.amount ?? 0
    })),
    items: leaves.slice(0, MAX_ITEMS).map((it) => ({
      code: it.code,
      unit: conceptOf(budget, it.concept)?.unit ?? '',
      summary: titleOf(budget, it.concept).slice(0, 120),
      quantity: it.quantity,
      price: amounts.items.get(it.id)?.price ?? 0,
      amount: amounts.items.get(it.id)?.amount ?? 0
    })),
    truncated: leaves.length > MAX_ITEMS
  };

  const includedFields = ['codes', 'units', 'summaries', 'quantities', 'salePrices', 'totals'];
  const strippedFields = ['files', 'attachments', 'suppliers', 'invoices', 'accounting'];

  if (config.includeInternalCosts) {
    const margins = budgetMargins(read);
    const rootMargin = margins?.items.get(budget.root.id);
    if (margins && rootMargin) {
      data.internalCosts = {
        totalCost: rootMargin.cost,
        comparedSale: rootMargin.sale,
        missingCount: margins.missing.length
      };
      includedFields.push('internalCosts');
    }
  } else {
    strippedFields.push('internalCosts');
  }

  if (config.includeTechnicalModules) {
    const safety = evaluateSafetyStudy(read);
    const maint = evaluateMaintenancePlan(read);
    const waste = computeWasteSummary(read);
    const carbon = computeCarbonSummary(read);
    const quality = evaluateQualityPlan(read);
    data.technicalModules = {
      safetyPem: safety.safetyPem,
      maintenanceAnnualCost: maint.annualAvgCost,
      wasteTonnes: waste.totals.weightT,
      carbonTonnesCo2e: roundTo(carbon.totals.gwpTonnesCo2e, 2),
      qualityChecks: quality.totals.totalChecks
    };
    includedFields.push('technicalModules');
  } else {
    strippedFields.push('technicalModules');
  }

  const payloadText = JSON.stringify(data, null, 2);
  return {
    allowed: true,
    scope: 'selectedContext',
    payloadText,
    bytes: new TextEncoder().encode(payloadText).byteLength,
    includedFields,
    strippedFields
  };
}

/** Exact dry-run preview of a proposed `BudgetChange` using `editBudget`, `budgetAmounts` and `compareBudgets`. */
export function previewAssistantChange(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  change: BudgetChange
): AssistantPreviewResult {
  try {
    const edited = editBudget(read, change);
    const afterAmounts = budgetAmounts(edited.budget, read.amounts.basis);
    const dec = read.budget.decimals.amount;
    const cmp = compareBudgets(read, { budget: edited.budget, amounts: afterAmounts });
    const changedItems = cmp.items.filter((r) => r.status !== 'unchanged').length;
    return {
      ok: true,
      beforePem: read.amounts.pem,
      afterPem: afterAmounts.pem,
      deltaPem: roundTo(afterAmounts.pem - read.amounts.pem, dec),
      beforeTotal: read.amounts.total,
      afterTotal: afterAmounts.total,
      deltaTotal: roundTo(afterAmounts.total - read.amounts.total, dec),
      changedItems
    };
  } catch (err) {
    if (err instanceof EditError) return { ok: false, refusal: err.reason };
    return { ok: false, refusal: 'notFound' };
  }
}

/** The figure of a sentence, read as this language writes it: `1.250` is a thousand and something in Spanish. */
const amountIn = (raw: string, locale: string): number | null => parseAmount(raw.replace(/[.,]+$/, ''), locale || 'es-ES');

/** Every place where an item is. The same code is often in several chapters. */
function itemsByCodeToken(budget: Budget, token: string): BudgetItem[] {
  const target = token.trim().toUpperCase();
  if (!target) return [];
  const leaves = leavesOf(budget.root);
  const byId = leaves.filter((leaf) => leaf.id.toUpperCase() === target);
  return byId.length > 0 ? byId : leaves.filter((leaf) => leaf.code.toUpperCase() === target);
}

const findItemByCodeToken = (budget: Budget, token: string): BudgetItem | null => itemsByCodeToken(budget, token)[0] ?? null;

function findChapterByCodeToken(budget: Budget, token: string): BudgetItem | null {
  const target = token.trim().toUpperCase();
  if (!target) return null;
  const visit = (node: BudgetItem): BudgetItem | null => {
    if (node.chapter && node.id !== budget.root.id && (node.code.toUpperCase() === target || node.id.toUpperCase() === target)) {
      return node;
    }
    for (const c of node.children) {
      const hit = visit(c);
      if (hit) return hit;
    }
    return null;
  };
  return visit(budget.root);
}

/**
 * Parses an optional structured JSON action block from an external LLM response,
 * validating it strictly into a safe `BudgetChange` proposal (never bypassing `editBudget`).
 */
export function parseExternalActionProposal(
  rawText: string,
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string
): { action: AssistantProposedAction; preview: AssistantPreviewResult } | null {
  const match = rawText.match(/```json\s*([\s\S]*?)```/i);
  if (!match) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const act = typeof obj.action === 'string' ? obj.action : '';

  if (act === 'setPrice' && typeof obj.code === 'string' && typeof obj.price === 'number' && Number.isFinite(obj.price) && obj.price >= 0) {
    const item = findItemByCodeToken(read.budget, obj.code);
    if (!item) return null;
    const change: BudgetChange = { do: 'price', id: item.id, price: roundTo(obj.price, read.budget.decimals.itemPrice) };
    const action: AssistantProposedAction = {
      summary: `${item.code}: ${fmtMoneyPlain(change.price, read.budget, locale)}`,
      change
    };
    return { action, preview: previewAssistantChange(read, change) };
  }

  if (act === 'setQuantity' && typeof obj.code === 'string' && typeof obj.quantity === 'number' && Number.isFinite(obj.quantity)) {
    const [item, ...others] = itemsByCodeToken(read.budget, obj.code);
    // Nobody said which of them.
    if (!item || others.length > 0) return null;
    const change: BudgetChange = { do: 'quantity', id: item.id, quantity: roundTo(obj.quantity, read.budget.decimals.quantity) };
    const action: AssistantProposedAction = {
      summary: `${item.code}: ${change.quantity}`,
      change
    };
    return { action, preview: previewAssistantChange(read, change) };
  }

  if (act === 'scalePrices' && typeof obj.percent === 'number' && Number.isFinite(obj.percent) && obj.percent > -100 && obj.percent <= 500) {
    const named = typeof obj.chapter === 'string' && obj.chapter.trim() !== '';
    const scopeChapter = named ? findChapterByCodeToken(read.budget, obj.chapter as string) : null;
    if (obj.chapter !== undefined && obj.chapter !== null && obj.chapter !== '' && !scopeChapter) return null;
    const built = buildScalePricesAction(read, obj.percent, scopeChapter, locale);
    if (!built) return null;
    return { action: built, preview: previewAssistantChange(read, built.change) };
  }

  if (act === 'setRate' && typeof obj.rate === 'string' && typeof obj.value === 'number' && Number.isFinite(obj.value) && obj.value >= 0 && obj.value <= 100) {
    if (!['overhead', 'profit', 'discount', 'vat', 'indirect'].includes(obj.rate)) return null;
    const change: BudgetChange = { do: 'general', rates: { [obj.rate]: obj.value } };
    const action: AssistantProposedAction = {
      summary: `${obj.rate} → ${obj.value}%`,
      change
    };
    return { action, preview: previewAssistantChange(read, change) };
  }

  return null;
}

function buildScalePricesAction(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  percent: number,
  chapter: BudgetItem | null,
  locale: string
): AssistantProposedAction | null {
  const { budget, amounts } = read;
  const factor = 1 + percent / 100;
  if (factor <= 0) return null;
  const scopeLeaves = leavesOf(chapter ?? budget.root);
  const byConcept = new Map<string, number>();
  let skipped = 0;

  for (const leaf of scopeLeaves) {
    if (amounts.percentItems.has(leaf.id)) {
      skipped++;
      continue;
    }
    const concept = conceptOf(budget, leaf.concept);
    if (!concept) continue;
    if (byConcept.has(leaf.concept)) continue;
    const curPrice = amounts.items.get(leaf.id)?.price ?? 0;
    const nextPrice = roundTo(curPrice * factor, budget.decimals.itemPrice);
    byConcept.set(leaf.concept, Math.max(0, nextPrice));
  }

  if (byConcept.size === 0) return null;
  const prices = [...byConcept.entries()];
  const lang = langOf(locale);
  const sign = percent >= 0 ? `+${percent}%` : `${percent}%`;
  const where = chapter ? chapter.code : lang === 'en' ? 'whole budget' : lang === 'gl' ? 'todo o orzamento' : 'todo el presupuesto';
  const summary =
    lang === 'en'
      ? `Adjust unit prices by ${sign} (${where}, ${prices.length} concepts)`
      : lang === 'gl'
        ? `Axustar prezos unitarios un ${sign} (${where}, ${prices.length} conceptos)`
        : `Ajustar precios unitarios un ${sign} (${where}, ${prices.length} conceptos)`;

  return {
    summary,
    change: { do: 'prices', prices },
    skippedCount: skipped
  };
}

/** What a change of prices does that its figures do not say. */
function scaleNotes(read: Pick<ReadBudget, 'budget'>, action: AssistantProposedAction, chapter: BudgetItem | null, lang: 'es' | 'gl' | 'en'): string {
  const notes: string[] = [];
  if (chapter && action.change.do === 'prices') {
    const inside = new Set(leavesOf(chapter).map((leaf) => leaf.id));
    const changed = new Set(action.change.prices.map(([key]) => key));
    const shared = new Set(leavesOf(read.budget.root).flatMap((leaf) => (!inside.has(leaf.id) && changed.has(leaf.concept) ? [leaf.concept] : []))).size;
    if (shared > 0) notes.push(lang === 'en' ? `${shared} of these prices are also in other chapters, and change there too.` : lang === 'gl' ? `${shared} destes prezos tamén están noutros capítulos, e cambian alí tamén.` : `${shared} de estos precios también están en otros capítulos, y cambian allí también.`);
  }
  if (action.skippedCount) notes.push(lang === 'en' ? `Percentage items are not changed by hand: ${action.skippedCount}.` : lang === 'gl' ? `As partidas de porcentaxe non se cambian a man: ${action.skippedCount}.` : `Las partidas de porcentaje no se cambian a mano: ${action.skippedCount}.`);
  return notes.map((note) => `\n${note}`).join('');
}

/**
 * Built-in 100% offline local assistant: answers budget queries and proposes safe, previewed edits.
 * Zero network calls, deterministic results based strictly on domain calculations.
 */
export function runLocalAssistant(
  prompt: string,
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string
): AssistantReply {
  const { budget, amounts } = read;
  const lang = langOf(locale);
  const raw = prompt.trim();
  const norm = searchable(raw);
  const leaves = leavesOf(budget.root);
  const money = (v: number) => fmtMoneyPlain(v, budget, locale);

  // --- 1. Edit commands (propose with exact preview, never apply automatically) ---

  // 1a. Scale prices: "sube precios 5%", "baja precios 3% en C01", "increase prices 10%"
  const scaleRe = /(sube|subir|incrementa|aumenta|baja|bajar|baixa|baixar|reduce|reducir|increase|raise|decrease|lower|scale)\s+(?:los\s+|os\s+|the\s+)?(?:precios?|prezos?|prices?)\s+(?:un\s+|by\s+)?(-?[\d.,]+)\s*%?(?:\s+(?:en|in|de|del|do|no|of)\s+(?:el\s+|o\s+|the\s+)?(?:cap[ií]tulo\s+|chapter\s+)?([a-z0-9._-]+))?(.*)$/i;
  const scaleMatch = raw.match(scaleRe);
  if (scaleMatch) {
    // What is left unread could say where, or to what: the whole budget is not changed because of it.
    if (/[\p{L}\d]/u.test(scaleMatch[4])) {
      return {
        source: 'local',
        text:
          lang === 'en'
            ? `“${scaleMatch[4].trim()}” was not understood, and nothing is proposed. Write “increase prices 5%” or “increase prices 5% in CHAPTER”.`
            : lang === 'gl'
              ? `Non se entende «${scaleMatch[4].trim()}», e non se propón nada. Escribe «subir prezos 5%» ou «subir prezos 5% en CAPÍTULO».`
              : `No se entiende «${scaleMatch[4].trim()}», y no se propone nada. Escribe «subir precios 5%» o «subir precios 5% en CAPÍTULO».`
      };
    }
    const verb = searchable(scaleMatch[1]);
    const num = amountIn(scaleMatch[2], locale);
    if (num !== null && num > 0 && num < 500) {
      const isDown = /^(baja|baixa|reduc|decrease|lower)/.test(verb);
      const signedPct = isDown ? -Math.abs(num) : Math.abs(num);
      const chapToken = scaleMatch[3];
      const chap = chapToken ? findChapterByCodeToken(budget, chapToken) : null;
      if (chapToken && !chap) {
        return {
          source: 'local',
          text:
            lang === 'en'
              ? `Chapter "${chapToken}" was not found in the open budget.`
              : lang === 'gl'
                ? `Non se atopou o capítulo «${chapToken}» no orzamento aberto.`
                : `No se encontró el capítulo «${chapToken}» en el presupuesto abierto.`
        };
      }
      const action = buildScalePricesAction(read, signedPct, chap, locale);
      if (action) {
        const preview = previewAssistantChange(read, action.change);
        return {
          source: 'local',
          text:
            (lang === 'en'
              ? `Proposal prepared: ${action.summary}. Review the PEM/Total preview below before applying.`
              : lang === 'gl'
                ? `Proposta preparada: ${action.summary}. Revisa a vista previa de PEM/Total antes de aplicar.`
                : `Propuesta preparada: ${action.summary}. Revisa la vista previa de PEM/Total antes de aplicar.`) + scaleNotes(read, action, chap, lang),
          proposal: { action, preview }
        };
      }
    }
  }

  // 1b. Change single item price: "cambia precio HOR01 a 150", "set price HOR01 to 150"
  const priceItemRe = /(?:cambia|cambiar|pon|poner|poñer|fixa|fija|set)\s+(?:el\s+|o\s+|the\s+)?(?:precio|prezo|price)\s+(?:de\s+|of\s+)?([a-z0-9._/-]+)\s+(?:a|to|=)\s*([\d.,]+)/i;
  const priceItemMatch = raw.match(priceItemRe);
  if (priceItemMatch) {
    const item = findItemByCodeToken(budget, priceItemMatch[1]);
    const val = amountIn(priceItemMatch[2], locale);
    if (!item) {
      return {
        source: 'local',
        text:
          lang === 'en'
            ? `Item "${priceItemMatch[1]}" was not found.`
            : lang === 'gl'
              ? `Non se atopou a partida «${priceItemMatch[1]}».`
              : `No se encontró la partida «${priceItemMatch[1]}».`
      };
    }
    if (val !== null && val >= 0) {
      const price = roundTo(val, budget.decimals.itemPrice);
      const change: BudgetChange = { do: 'price', id: item.id, price };
      const action: AssistantProposedAction = {
        summary:
          lang === 'en'
            ? `Set price of ${item.code} (${titleOf(budget, item.concept)}) to ${money(price)}`
            : lang === 'gl'
              ? `Cambiar prezo de ${item.code} (${titleOf(budget, item.concept)}) a ${money(price)}`
              : `Cambiar precio de ${item.code} (${titleOf(budget, item.concept)}) a ${money(price)}`,
        change
      };
      return {
        source: 'local',
        text: action.summary,
        items: [{ id: item.id, code: item.code, title: titleOf(budget, item.concept), amount: amounts.items.get(item.id)?.amount ?? 0 }],
        proposal: { action, preview: previewAssistantChange(read, change) }
      };
    }
  }

  // 1c. Change single item quantity: "cambia medicion HOR01 a 200", "set quantity HOR01 to 200"
  const qtyItemRe = /(?:cambia|cambiar|pon|poner|poñer|fixa|fija|set)\s+(?:la\s+|a\s+|the\s+)?(?:medici[oó]n|cantidad|cantidade|quantity|qty)\s+(?:de\s+|of\s+)?([a-z0-9._/-]+)\s+(?:a|to|=)\s*(-?[\d.,]+)/i;
  const qtyItemMatch = raw.match(qtyItemRe);
  if (qtyItemMatch) {
    const places = itemsByCodeToken(budget, qtyItemMatch[1]);
    const item = places[0];
    if (places.length > 1) {
      const where = places.map((p) => p.id).slice(0, 12).join(', ');
      return {
        source: 'local',
        text:
          lang === 'en'
            ? `“${item.code}” is in ${places.length} places: ${where}. Write the one you mean instead of the code.`
            : lang === 'gl'
              ? `«${item.code}» está en ${places.length} sitios: ${where}. Escribe o que queres no canto do código.`
              : `«${item.code}» está en ${places.length} sitios: ${where}. Escribe el que quieres en lugar del código.`,
        items: places.slice(0, 12).map((p) => ({ id: p.id, code: p.code, title: titleOf(budget, p.concept), amount: amounts.items.get(p.id)?.amount ?? 0 }))
      };
    }
    const val = amountIn(qtyItemMatch[2], locale);
    if (!item) {
      return {
        source: 'local',
        text:
          lang === 'en'
            ? `Item "${qtyItemMatch[1]}" was not found.`
            : lang === 'gl'
              ? `Non se atopou a partida «${qtyItemMatch[1]}».`
              : `No se encontró la partida «${qtyItemMatch[1]}».`
      };
    }
    if (val !== null) {
      const quantity = roundTo(val, budget.decimals.quantity);
      const change: BudgetChange = { do: 'quantity', id: item.id, quantity };
      const action: AssistantProposedAction = {
        summary:
          lang === 'en'
            ? `Set quantity of ${item.code} to ${fmtNumber(quantity, locale)}`
            : lang === 'gl'
              ? `Cambiar medición de ${item.code} a ${fmtNumber(quantity, locale)}`
              : `Cambiar medición de ${item.code} a ${fmtNumber(quantity, locale)}`,
        change
      };
      return {
        source: 'local',
        text: action.summary,
        items: [{ id: item.id, code: item.code, title: titleOf(budget, item.concept), amount: amounts.items.get(item.id)?.amount ?? 0 }],
        proposal: { action, preview: previewAssistantChange(read, change) }
      };
    }
  }

  // 1d. Change general rate (VAT / overhead / profit / discount): "cambia IVA a 10%"
  const rateRe = /(?:cambia|cambiar|pon|poner|poñer|set)\s+(?:el\s+|la\s+|los\s+|o\s+|a\s+|os\s+|the\s+)?(iva|ive|vat|gastos generales|gastos xerais|overhead|beneficio|profit|baja|baixa|discount)\s+(?:a|al|ao|to|=)\s*([\d.,]+)\s*%?/i;
  const rateMatch = raw.match(rateRe);
  if (rateMatch) {
    const token = searchable(rateMatch[1]);
    const val = amountIn(rateMatch[2], locale);
    if (val !== null && val >= 0 && val <= 100) {
      const key =
        /iva|ive|vat/.test(token)
          ? 'vat'
          : /gastos|overhead/.test(token)
            ? 'overhead'
            : /beneficio|profit/.test(token)
              ? 'profit'
              : 'discount';
      const change: BudgetChange = { do: 'general', rates: { [key]: val } };
      const action: AssistantProposedAction = {
        summary:
          lang === 'en'
            ? `Change ${RATE_NAMES.en[key]} to ${fmtNumber(val, locale)}%`
            : lang === 'gl'
              ? `Cambiar ${RATE_NAMES.gl[key]} ao ${fmtNumber(val, locale)} %`
              : `Cambiar ${RATE_NAMES.es[key]} al ${fmtNumber(val, locale)} %`,
        change
      };
      return {
        source: 'local',
        text: action.summary,
        proposal: { action, preview: previewAssistantChange(read, change) }
      };
    }
  }

  // 1e. Add chapter: "añade capitulo C99 Seguridad", "add chapter C99 Safety"
  const addChapRe = /(?:a[ñn]ade|a[ñn]adir|engade|engadir|crea|crear|add|new)\s+(?:un\s+|o\s+)?(?:cap[ií]tulo|chapter)\s+([a-z0-9._-]+)\s+(.+)/i;
  const addChapMatch = raw.match(addChapRe);
  if (addChapMatch) {
    const code = addChapMatch[1].trim();
    const summaryTitle = addChapMatch[2].trim();
    const change: BudgetChange = {
      do: 'add',
      parent: budget.root.id,
      at: budget.root.children.length,
      chapter: true,
      code,
      summary: summaryTitle
    };
    const action: AssistantProposedAction = {
      summary:
        lang === 'en'
          ? `Add chapter ${code} — ${summaryTitle}`
          : lang === 'gl'
            ? `Engadir capítulo ${code} — ${summaryTitle}`
            : `Añadir capítulo ${code} — ${summaryTitle}`,
      change
    };
    return {
      source: 'local',
      text: action.summary,
      proposal: { action, preview: previewAssistantChange(read, change) }
    };
  }

  // What asks for a change is not answered with a summary: it would seem done.
  if (ORDER.test(raw)) {
    return {
      source: 'local',
      text:
        lang === 'en'
          ? 'That order was not understood, and nothing is proposed. What can be asked for: “increase prices 5% in CHAPTER”, “set price CODE to 150”, “set quantity CODE to 20”, “set VAT to 10%” or “add chapter CODE Title”.'
          : lang === 'gl'
            ? 'Non se entende a orde, e non se propón nada. Podes pedir: «subir prezos 5% en CAPÍTULO», «cambiar prezo CÓDIGO a 150», «cambiar medición CÓDIGO a 20», «cambiar IVE a 10%» ou «engadir capítulo CÓDIGO Título».'
            : 'No se entiende la orden, y no se propone nada. Puedes pedir: «subir precios 5% en CAPÍTULO», «cambiar precio CÓDIGO a 150», «cambiar medición CÓDIGO a 20», «cambiar IVA a 10%» o «añadir capítulo CÓDIGO Título».'
    };
  }

  // --- 2. Read-only analytical queries ---

  // 2a. Explicit search command first so words like "Acero" never collide with "cero" in audit keywords
  const searchRe = /^(?:buscar|busca|atopar|encontrar|search|find|partida)\s+(.+)$/i;
  const searchMatch = raw.match(searchRe);
  if (searchMatch) {
    const words = searchable(searchMatch[1]).split(/\s+/).filter(Boolean);
    const hits = leaves
      .filter((it) => {
        const hay = searchable(`${it.code} ${titleOf(budget, it.concept)}`);
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 12);
    const refs: AssistantItemRef[] = hits.map((it) => ({
      id: it.id,
      code: it.code,
      title: titleOf(budget, it.concept),
      amount: amounts.items.get(it.id)?.amount ?? 0
    }));
    if (refs.length === 0) {
      return {
        source: 'local',
        text:
          lang === 'en'
            ? `No items matched "${searchMatch[1]}".`
            : lang === 'gl'
              ? `Ningunha partida coincide con «${searchMatch[1]}».`
              : `Ninguna partida coincide con «${searchMatch[1]}».`
      };
    }
    const lines = refs.map((r) => `- ${r.code}: ${r.title} → ${money(r.amount)}`);
    return { source: 'local', text: lines.join('\n'), items: refs };
  }

  // 2b. Top N most expensive items
  if (/(mas cara|mais cara|mayores|maiores|\btop\s*\d*|most expensive|largest|costos[ao]s)/.test(norm)) {
    const nMatch = raw.match(/\b(\d{1,2})\b/);
    const limit = Math.max(1, Math.min(20, nMatch ? Number(nMatch[1]) : 5));
    const ranked = leaves
      .map((it) => ({
        id: it.id,
        code: it.code,
        title: titleOf(budget, it.concept),
        amount: amounts.items.get(it.id)?.amount ?? 0
      }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, limit);

    const lines = ranked.map((r, i) => {
      const share = amounts.pem > 0 ? fmtPct((r.amount / amounts.pem) * 100, locale) : '0 %';
      return `${i + 1}. ${r.code} — ${r.title}: ${money(r.amount)} (${share})`;
    });
    const header =
      lang === 'en'
        ? `Top ${ranked.length} items by amount (PEM ${money(amounts.pem)}):`
        : lang === 'gl'
          ? `As ${ranked.length} partidas de maior importe (PEM ${money(amounts.pem)}):`
          : `Las ${ranked.length} partidas de mayor importe (PEM ${money(amounts.pem)}):`;
    return { source: 'local', text: [header, ...lines].join('\n'), items: ranked };
  }

  // 2c. Audit / diagnostics (zero price, zero quantity, missing cost A3, missing 3D GUIDs)
  if (/(\baudit|\brevisa|\berrores|\berros|sin precio|sen prezo|without price|sin coste|sen custo|without cost|\bcero\b|\bzero\b|\bmissing\b|\bfallo|\bincidencia)/.test(norm)) {
    const zeroPrice = leaves.filter((it) => !amounts.percentItems.has(it.id) && (amounts.items.get(it.id)?.price ?? 0) === 0);
    const zeroQty = leaves.filter((it) => !amounts.percentItems.has(it.id) && it.quantity === 0);
    const negativeQty = leaves.filter((it) => it.quantity < 0);
    const noCost = leaves.filter((it) => !amounts.percentItems.has(it.id) && costOf(budget, it) === undefined);
    const withGuid = leaves.filter((it) => it.lines.some((l) => l.guids.length > 0));
    const refs: AssistantItemRef[] = zeroPrice.slice(0, 8).map((it) => ({
      id: it.id,
      code: it.code,
      title: titleOf(budget, it.concept),
      amount: amounts.items.get(it.id)?.amount ?? 0
    }));
    const lines =
      lang === 'en'
        ? [
            `Budget audit (${leaves.length} items):`,
            `- Items with price 0: ${zeroPrice.length}`,
            `- Items with quantity 0: ${zeroQty.length}`,
            `- Items with negative quantity: ${negativeQty.length}`,
            `- Items without internal cost (A3): ${noCost.length}`,
            `- Items linked to 3D GUIDs: ${withGuid.length} / ${leaves.length}`
          ]
        : lang === 'gl'
          ? [
              `Auditoría do orzamento (${leaves.length} partidas):`,
              `- Partidas con prezo 0: ${zeroPrice.length}`,
              `- Partidas con medición 0: ${zeroQty.length}`,
              `- Partidas con medición negativa: ${negativeQty.length}`,
              `- Partidas sen prezo de custo (A3): ${noCost.length}`,
              `- Partidas ligadas a elementos 3D (GUID): ${withGuid.length} / ${leaves.length}`
            ]
          : [
              `Auditoría del presupuesto (${leaves.length} partidas):`,
              `- Partidas con precio 0: ${zeroPrice.length}`,
              `- Partidas con medición 0: ${zeroQty.length}`,
              `- Partidas con medición negativa: ${negativeQty.length}`,
              `- Partidas sin precio de coste (A3): ${noCost.length}`,
              `- Partidas enlazadas a elementos 3D (GUID): ${withGuid.length} / ${leaves.length}`
            ];
    return { source: 'local', text: lines.join('\n'), items: refs.length > 0 ? refs : undefined };
  }

  // 2c. Chapters breakdown
  if (/(capitulo|chapter)/.test(norm)) {
    const chapters = budget.root.children.filter((c) => c.chapter);
    const lines = chapters.map((ch) => {
      const amt = amounts.items.get(ch.id)?.amount ?? 0;
      const share = amounts.pem > 0 ? fmtPct((amt / amounts.pem) * 100, locale) : '0 %';
      return `- ${ch.code} ${titleOf(budget, ch.concept)}: ${money(amt)} (${share}, ${leavesOf(ch).length})`;
    });
    const head =
      lang === 'en'
        ? `Chapters (${chapters.length}) — PEM ${money(amounts.pem)}:`
        : lang === 'gl'
          ? `Capítulos (${chapters.length}) — PEM ${money(amounts.pem)}:`
          : `Capítulos (${chapters.length}) — PEM ${money(amounts.pem)}:`;
    return { source: 'local', text: [head, ...lines].join('\n') };
  }

  // 2e. Technical modules status (safety, maintenance, waste, carbon, quality)
  if (/(seguridad|seguridade|safety|mantenimiento|mantemento|maintenance|residuo|waste|carbono|huella|pegada|carbon|calidad|calidade|quality)/.test(norm)) {
    const safety = evaluateSafetyStudy(read);
    const maint = evaluateMaintenancePlan(read);
    const waste = computeWasteSummary(read);
    const carbon = computeCarbonSummary(read);
    const quality = evaluateQualityPlan(read);
    const lines =
      lang === 'en'
        ? [
            'Technical modules summary:',
            `- Health & Safety (C5): ${safety.measures.length} measures, PEM ${money(safety.safetyPem)} (${safety.requirement.requiredType.toUpperCase()})`,
            `- Maintenance (C6): ${maint.tasks.length} tasks, annual avg ${money(maint.annualAvgCost)}, ${maint.coveredGuids.length} 3D elements`,
            `- Waste (C2): ${waste.totals.weightT} t, est. cost ${money(waste.totals.managementCost)}`,
            `- Carbon (C3): ${roundTo(carbon.totals.gwpTonnesCo2e, 2)} t CO2e (${carbon.totals.coveredItems}/${carbon.totals.totalItems} items)`,
            `- Quality (C4): ${quality.totals.totalChecks} checks, ${quality.totals.failedCount} failed`
          ]
        : lang === 'gl'
          ? [
              'Resumo de módulos técnicos:',
              `- Seguridade e saúde (C5): ${safety.measures.length} medidas, PEM ${money(safety.safetyPem)} (${safety.requirement.requiredType.toUpperCase()})`,
              `- Mantemento (C6): ${maint.tasks.length} tarefas, custo anual ${money(maint.annualAvgCost)}, ${maint.coveredGuids.length} elem. 3D`,
              `- Residuos (C2): ${waste.totals.weightT} t, custo est. ${money(waste.totals.managementCost)}`,
              `- Pegada de carbono (C3): ${roundTo(carbon.totals.gwpTonnesCo2e, 2)} t CO2e (${carbon.totals.coveredItems}/${carbon.totals.totalItems} partidas)`,
              `- Calidade (C4): ${quality.totals.totalChecks} controis, ${quality.totals.failedCount} non conformes`
            ]
          : [
              'Resumen de módulos técnicos:',
              `- Seguridad y salud (C5): ${safety.measures.length} medidas, PEM ${money(safety.safetyPem)} (${safety.requirement.requiredType.toUpperCase()})`,
              `- Mantenimiento (C6): ${maint.tasks.length} tareas, coste anual ${money(maint.annualAvgCost)}, ${maint.coveredGuids.length} elem. 3D`,
              `- Residuos (C2): ${waste.totals.weightT} t, coste est. ${money(waste.totals.managementCost)}`,
              `- Huella de carbono (C3): ${roundTo(carbon.totals.gwpTonnesCo2e, 2)} t CO2e (${carbon.totals.coveredItems}/${carbon.totals.totalItems} partidas)`,
              `- Calidad (C4): ${quality.totals.totalChecks} controles, ${quality.totals.failedCount} no conformes`
            ];
    return { source: 'local', text: lines.join('\n') };
  }

  // 2f. Default / Budget summary ("resumen", "total", "pem", or help)
  const chapters = budget.root.children.filter((c) => c.chapter);
  const margins = budgetMargins(read);
  const rootMargin = margins?.items.get(budget.root.id);
  const lines =
    lang === 'en'
      ? [
          `Budget summary — ${budget.header.title || titleOf(budget, budget.root.concept) || budget.root.code}:`,
          `- Chapters: ${chapters.length} · Items: ${leaves.length}`,
          `- PEM: ${money(amounts.pem)} · PEC: ${money(amounts.pec)} · Total (incl. VAT ${budget.rates.vat}%): ${money(amounts.total)}`,
          ...(margins && rootMargin ? [`- Internal cost (A3): ${money(rootMargin.cost)} (missing ${margins.missing.length})`] : []),
          'Try: "top 5 most expensive", "audit budget", "chapters", "search concrete", "increase prices 5%", "set price CODE to 120", "change VAT to 10%", "add chapter C99 Misc".'
        ]
      : lang === 'gl'
        ? [
            `Resumo do orzamento — ${budget.header.title || titleOf(budget, budget.root.concept) || budget.root.code}:`,
            `- Capítulos: ${chapters.length} · Partidas: ${leaves.length}`,
            `- PEM: ${money(amounts.pem)} · PEC: ${money(amounts.pec)} · Total (IVE ${budget.rates.vat} %): ${money(amounts.total)}`,
            ...(margins && rootMargin ? [`- Prezo de custo (A3): ${money(rootMargin.cost)} (sen custo: ${margins.missing.length})`] : []),
            'Proba: «top 5 máis caras», «auditar orzamento», «capítulos», «buscar formigón», «subir prezos 5%», «cambiar prezo COD a 120», «cambiar IVE a 10%», «engadir capítulo C99 Varios».'
          ]
        : [
            `Resumen del presupuesto — ${budget.header.title || titleOf(budget, budget.root.concept) || budget.root.code}:`,
            `- Capítulos: ${chapters.length} · Partidas: ${leaves.length}`,
            `- PEM: ${money(amounts.pem)} · PEC: ${money(amounts.pec)} · Total (IVA ${budget.rates.vat} %): ${money(amounts.total)}`,
            ...(margins && rootMargin ? [`- Coste previsto (A3): ${money(rootMargin.cost)} (sin coste: ${margins.missing.length})`] : []),
            'Prueba: «top 5 más caras», «auditar presupuesto», «capítulos», «buscar hormigón», «subir precios 5%», «cambiar precio COD a 120», «cambiar IVA a 10%», «añadir capítulo C99 Varios».'
          ];
  // A summary that nobody has asked for is not the answer.
  if (norm !== '' && !SUMMARY.test(norm))
    lines.unshift(
      lang === 'en'
        ? 'The question was not understood. This is the whole budget:'
        : lang === 'gl'
          ? 'Non se entendeu a pregunta. Isto é o orzamento enteiro:'
          : 'No se ha entendido la pregunta. Esto es el presupuesto entero:'
    );
  return { source: 'local', text: lines.join('\n') };
}
