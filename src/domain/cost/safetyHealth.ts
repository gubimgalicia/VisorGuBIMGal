/**
 * Safety & Health Study (Estudio de Seguridad y Salud — C5, RD 1627/1997).
 * Evaluates legal ESS vs EBSS thresholds, calculates the S&S budget with `roundTo`,
 * builds the occupational risk matrix, proposes orientative measures from the open budget,
 * inserts a dedicated S&S chapter into the main budget via `BudgetClip` (`editBudget`),
 * and exports complete documents (HTML, Markdown, Excel `.xlsx` with live formulas).
 */

import { intlTag } from '../../shared/i18n/format';
import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import { budgetAmounts, type BudgetAmounts, type PriceBasis } from './amounts';
import { extraOf, extraTable, type ExtraRow } from './budgetExtras';
import { findItem, searchable, titleOf } from './budgetRows';
import { leavesOf } from './costLinks';
import { directFor, editBudget, type BudgetClip } from './editBudget';
import { roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import {
  defaultSafetyStudyMeta,
  SAFETY_CATEGORIES,
  SAFETY_RISKS,
  SAFETY_STUDY_KEY,
  type SafetyCategory,
  type SafetyMeasure,
  type SafetyRiskCode,
  type SafetyStudyMeta,
  type SafetyStudyType
} from './safetyData';
import { conceptOf, type Budget, type BudgetItem, type Concept } from './types';

/** Legal threshold of RD 1627/1997 art. 4.1.a (75 million ESP = 450,759.08 EUR). */
export const RD1627_PEC_THRESHOLD_EUR = 450_759.08;
export const RD1627_WORKDAYS_THRESHOLD = 500;
export const RD1627_SIMULTANEOUS_WORKERS_THRESHOLD = 20;
export const RD1627_DURATION_DAYS_THRESHOLD = 30;
const WORKING_DAYS_PER_MONTH = 21;

export type SafetyTrigger = 'pec' | 'simultaneous' | 'manDays' | 'specialWorks';

export interface SafetyRequirementEval {
  requiredType: SafetyStudyType;
  selectedType: SafetyStudyType;
  /** True when legal criteria require full ESS but the user selected EBSS. */
  mismatch: boolean;
  triggers: readonly SafetyTrigger[];
  evaluatedPec: number;
  estimatedWorkingDays: number;
  estimatedManDays: number;
  /** Non-null when budget currency is not EUR (RD 1627/1997 threshold is defined in EUR). */
  currencyNote: string | null;
}

export interface SafetyMeasureRow {
  key: string;
  measure: SafetyMeasure;
  amount: number;
  /** Linked items that still exist in the budget. */
  linkedItemLabels: readonly string[];
}

export interface SafetyCategorySummary {
  category: SafetyCategory;
  count: number;
  amount: number;
  sharePct: number;
}

export interface SafetyRiskRow {
  risk: SafetyRiskCode;
  measureCount: number;
  measureCodes: readonly string[];
  linkedItemCount: number;
  standards: readonly string[];
}

export type SafetyWarningKind =
  | 'essRequired'
  | 'nonEurThreshold'
  | 'zeroAmountMeasure'
  | 'missingEssentialCategory'
  | 'existingChapterDiff'
  | 'estimatedMeasures';

export interface SafetyWarning {
  kind: SafetyWarningKind;
  detail?: string;
}

export interface SafetySummary {
  meta: SafetyStudyMeta;
  requirement: SafetyRequirementEval;
  measures: readonly SafetyMeasureRow[];
  byCategory: readonly SafetyCategorySummary[];
  riskMatrix: readonly SafetyRiskRow[];
  safetyPem: number;
  workPem: number;
  shareOfPemPct: number;
  hasEstimated: boolean;
  /** Existing Safety & Health chapter detected in the open budget (if any). */
  existingChapter: { id: string; code: string; title: string; pem: number; difference: number } | null;
  warnings: readonly SafetyWarning[];
}

export interface SafetyLocaleText {
  docTitleEss: string;
  docTitleEbss: string;
  secMemory: string;
  secRequirement: string;
  secRisks: string;
  secSpecs: string;
  secBudget: string;
  secSummary: string;
  labelProject: string;
  labelPromoter: string;
  labelAuthor: string;
  labelCoordinator: string;
  labelLocation: string;
  labelDuration: string;
  labelWorkers: string;
  labelManDays: string;
  labelEmergency: string;
  labelStudyType: string;
  labelRequired: string;
  labelSafetyPem: string;
  labelWorkPem: string;
  labelSharePem: string;
  colCode: string;
  colCategory: string;
  colTitle: string;
  colUnit: string;
  colQty: string;
  colPrice: string;
  colAmount: string;
  colRisk: string;
  colMeasures: string;
  colStandard: string;
  colNotes: string;
  totalLabel: string;
  estimatedNote: string;
  sheetSummary: string;
  sheetBudget: string;
  sheetRisks: string;
  defaultGeneralConditions: string;
  categories: Record<SafetyCategory, string>;
  risks: Record<SafetyRiskCode, string>;
  triggers: Record<SafetyTrigger, string>;
}

const LOCALE_TEXT: Record<'es' | 'gl' | 'en', SafetyLocaleText> = {
  es: {
    docTitleEss: 'Estudio de Seguridad y Salud (ESS)',
    docTitleEbss: 'Estudio Básico de Seguridad y Salud (EBSS)',
    secMemory: '1. Memoria descriptiva y datos de la obra',
    secRequirement: '2. Justificación normativa (RD 1627/1997 art. 4)',
    secRisks: '3. Evaluación y matriz de riesgos laborales',
    secSpecs: '4. Pliego de condiciones particulares de seguridad y salud',
    secBudget: '5. Mediciones y presupuesto de seguridad y salud',
    secSummary: '6. Resumen por capítulos de seguridad y salud',
    labelProject: 'Obra / Proyecto',
    labelPromoter: 'Promotor',
    labelAuthor: 'Autor del estudio',
    labelCoordinator: 'Coordinador de S&S',
    labelLocation: 'Emplazamiento',
    labelDuration: 'Plazo previsto (meses)',
    labelWorkers: 'Trabajadores (máx. / medio)',
    labelManDays: 'Volumen estimado (jornadas)',
    labelEmergency: 'Centro asistencial / Emergencias',
    labelStudyType: 'Modalidad seleccionada',
    labelRequired: 'Modalidad exigible (RD 1627/1997)',
    labelSafetyPem: 'Presupuesto S&S (PEM)',
    labelWorkPem: 'PEM de la obra',
    labelSharePem: '% sobre PEM',
    colCode: 'Código',
    colCategory: 'Capítulo S&S',
    colTitle: 'Unidad / Medida preventiva',
    colUnit: 'Ud.',
    colQty: 'Medición',
    colPrice: 'Precio',
    colAmount: 'Importe',
    colRisk: 'Riesgo laboral',
    colMeasures: 'Medidas vinculadas',
    colStandard: 'Normativa',
    colNotes: 'Prescripciones preventivas',
    totalLabel: 'TOTAL PRESUPUESTO SEGURIDAD Y SALUD',
    estimatedNote: 'Aviso: algunas partidas proceden de una propuesta orientativa y deben ser revisadas y adaptadas por el técnico redactor.',
    sheetSummary: 'Resumen S&S',
    sheetBudget: 'Presupuesto S&S',
    sheetRisks: 'Matriz riesgos',
    defaultGeneralConditions:
      'Serán de obligado cumplimiento el RD 1627/1997 sobre disposiciones mínimas de seguridad y salud en obras de construcción, la Ley 31/1995 de Prevención de Riesgos Laborales, el RD 773/1997 sobre EPIs, el RD 485/1997 sobre señalización y el RD 1215/1997 sobre equipos de trabajo. Antes del inicio de los trabajos el contratista redactará el Plan de Seguridad y Salud en el Trabajo para su aprobación por el Coordinador.',
    categories: {
      collective: 'Protecciones colectivas',
      ppe: 'Equipos de protección individual (EPI)',
      facilities: 'Instalaciones de higiene y bienestar',
      signage: 'Señalización, vallado y accesos',
      training: 'Formación, medicina laboral y coordinación',
      emergency: 'Emergencias, primeros auxilios y extinción'
    },
    risks: {
      fallHeight: 'Caídas de personas a distinto nivel',
      fallSame: 'Caídas al mismo nivel y tropiezos',
      burial: 'Sepultamiento y desprendimiento de tierras',
      struckBy: 'Caída de objetos, golpes y proyecciones',
      electrical: 'Contactos eléctricos directos e indirectos',
      entrapment: 'Atrapamientos y aplastamientos',
      machinery: 'Atropellos, vuelcos y uso de maquinaria',
      chemical: 'Exposición a polvo, ruido y agentes químicos',
      ergonomic: 'Sobreesfuerzos y manipulación manual de cargas',
      fire: 'Incendio y explosión'
    },
    triggers: {
      pec: 'PEC de obra igual o superior a 450.759,08 EUR (art. 4.1.a)',
      simultaneous: 'Plazo > 30 días laborables con más de 20 trabajadores simultáneos (art. 4.1.b)',
      manDays: 'Volumen de mano de obra superior a 500 jornadas-trabajador (art. 4.1.c)',
      specialWorks: 'Obras de túneles, galerías, conducciones subterráneas o presas (art. 4.1.d)'
    }
  },
  gl: {
    docTitleEss: 'Estudo de Seguridade e Saúde (ESS)',
    docTitleEbss: 'Estudo Básico de Seguridade e Saúde (EBSS)',
    secMemory: '1. Memoria descritiva e datos da obra',
    secRequirement: '2. Xustificación normativa (RD 1627/1997 art. 4)',
    secRisks: '3. Avaliación e matriz de riscos laborais',
    secSpecs: '4. Prego de condicións particulares de seguridade e saúde',
    secBudget: '5. Medicións e orzamento de seguridade e saúde',
    secSummary: '6. Resumo por capítulos de seguridade e saúde',
    labelProject: 'Obra / Proxecto',
    labelPromoter: 'Promotor',
    labelAuthor: 'Autor do estudo',
    labelCoordinator: 'Coordinador de S&S',
    labelLocation: 'Emprazamento',
    labelDuration: 'Prazo previsto (meses)',
    labelWorkers: 'Traballadores (máx. / medio)',
    labelManDays: 'Volume estimado (xornadas)',
    labelEmergency: 'Centro asistencial / Emerxencias',
    labelStudyType: 'Modalidade seleccionada',
    labelRequired: 'Modalidade esixible (RD 1627/1997)',
    labelSafetyPem: 'Orzamento S&S (PEM)',
    labelWorkPem: 'PEM da obra',
    labelSharePem: '% sobre PEM',
    colCode: 'Código',
    colCategory: 'Capítulo S&S',
    colTitle: 'Unidade / Medida preventiva',
    colUnit: 'Ud.',
    colQty: 'Medición',
    colPrice: 'Prezo',
    colAmount: 'Importe',
    colRisk: 'Risco laboral',
    colMeasures: 'Medidas vinculadas',
    colStandard: 'Normativa',
    colNotes: 'Prescricións preventivas',
    totalLabel: 'TOTAL ORZAMENTO SEGURIDADE E SAÚDE',
    estimatedNote: 'Aviso: algunhas partidas proceden dunha proposta orientativa e deben ser revisadas e adaptadas polo técnico redactor.',
    sheetSummary: 'Resumo S&S',
    sheetBudget: 'Orzamento S&S',
    sheetRisks: 'Matriz riscos',
    defaultGeneralConditions:
      'Serán de obrigado cumprimento o RD 1627/1997 sobre disposicións mínimas de seguridade e saúde en obras de construción, a Lei 31/1995 de Prevención de Riscos Laborais, o RD 773/1997 sobre EPI, o RD 485/1997 sobre sinalización e o RD 1215/1997 sobre equipos de traballo. Antes do inicio dos traballos o contratista redactará o Plan de Seguridade e Saúde no Traballo para a súa aprobación polo Coordinador.',
    categories: {
      collective: 'Proteccións colectivas',
      ppe: 'Equipos de protección individual (EPI)',
      facilities: 'Instalacións de hixiene e benestar',
      signage: 'Sinalización, valado e accesos',
      training: 'Formación, medicina laboral e coordinación',
      emergency: 'Emerxencias, primeiros auxilios e extinción'
    },
    risks: {
      fallHeight: 'Caídas de persoas a distinto nivel',
      fallSame: 'Caídas ao mesmo nivel e tropezos',
      burial: 'Sepultamento e desprendemento de terras',
      struckBy: 'Caída de obxectos, golpes e proxeccións',
      electrical: 'Contactos eléctricos directos e indirectos',
      entrapment: 'Atrapamentos e esmagamentos',
      machinery: 'Atropelos, envorcos e uso de maquinaria',
      chemical: 'Exposición a po, ruído e axentes químicos',
      ergonomic: 'Sobreesforzos e manipulación manual de cargas',
      fire: 'Incendio e explosión'
    },
    triggers: {
      pec: 'PEC de obra igual ou superior a 450.759,08 EUR (art. 4.1.a)',
      simultaneous: 'Prazo > 30 días laborables con máis de 20 traballadores simultáneos (art. 4.1.b)',
      manDays: 'Volume de man de obra superior a 500 xornadas-traballador (art. 4.1.c)',
      specialWorks: 'Obras de túneles, galerías, conducións subterráneas ou presas (art. 4.1.d)'
    }
  },
  en: {
    docTitleEss: 'Health & Safety Study (ESS)',
    docTitleEbss: 'Basic Health & Safety Study (EBSS)',
    secMemory: '1. Project description and site data',
    secRequirement: '2. Regulatory threshold check (RD 1627/1997 art. 4)',
    secRisks: '3. Occupational risk assessment matrix',
    secSpecs: '4. Health & safety technical specifications',
    secBudget: '5. Health & safety bill of quantities and budget',
    secSummary: '6. Summary by safety chapter',
    labelProject: 'Project / Work',
    labelPromoter: 'Client / Promoter',
    labelAuthor: 'Study author',
    labelCoordinator: 'H&S Coordinator',
    labelLocation: 'Site location',
    labelDuration: 'Planned duration (months)',
    labelWorkers: 'Workers (peak / average)',
    labelManDays: 'Estimated volume (man-days)',
    labelEmergency: 'Medical centre / Emergency',
    labelStudyType: 'Selected study type',
    labelRequired: 'Required study type (RD 1627/1997)',
    labelSafetyPem: 'H&S Budget (PEM)',
    labelWorkPem: 'Work PEM',
    labelSharePem: '% of PEM',
    colCode: 'Code',
    colCategory: 'H&S Chapter',
    colTitle: 'Safety measure / item',
    colUnit: 'Unit',
    colQty: 'Quantity',
    colPrice: 'Unit price',
    colAmount: 'Amount',
    colRisk: 'Occupational risk',
    colMeasures: 'Linked measures',
    colStandard: 'Standard',
    colNotes: 'Preventive specifications',
    totalLabel: 'TOTAL HEALTH & SAFETY BUDGET',
    estimatedNote: 'Notice: some items come from an orientative proposal and must be reviewed and adapted by the safety author.',
    sheetSummary: 'H&S Summary',
    sheetBudget: 'H&S Budget',
    sheetRisks: 'Risk Matrix',
    defaultGeneralConditions:
      'Works shall comply with RD 1627/1997 on minimum health and safety requirements at temporary or mobile construction sites, Occupational Risk Prevention Act 31/1995, PPE regulation RD 773/1997, safety signage RD 485/1997 and work equipment RD 1215/1997. Before starting site works the contractor must prepare the Site Health & Safety Plan for approval by the Coordinator.',
    categories: {
      collective: 'Collective protection',
      ppe: 'Personal protective equipment (PPE)',
      facilities: 'Welfare and hygiene facilities',
      signage: 'Signage, fencing and site access',
      training: 'Training, occupational health and coordination',
      emergency: 'Emergency, first aid and firefighting'
    },
    risks: {
      fallHeight: 'Falls from height',
      fallSame: 'Slips, trips and falls on same level',
      burial: 'Excavation collapse and burial',
      struckBy: 'Falling objects, impacts and flying particles',
      electrical: 'Direct and indirect electrical contact',
      entrapment: 'Entrapment and crushing',
      machinery: 'Vehicle strike, overturn and machinery hazards',
      chemical: 'Exposure to dust, noise and chemical agents',
      ergonomic: 'Manual handling and musculoskeletal strain',
      fire: 'Fire and explosion'
    },
    triggers: {
      pec: 'Contract budget (PEC) >= 450,759.08 EUR (art. 4.1.a)',
      simultaneous: 'Duration > 30 working days with > 20 simultaneous workers (art. 4.1.b)',
      manDays: 'Total labour volume > 500 man-days (art. 4.1.c)',
      specialWorks: 'Tunnels, galleries, underground conduits or dams (art. 4.1.d)'
    }
  }
};

export function safetyLocaleFor(locale: string): SafetyLocaleText {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return LOCALE_TEXT.gl;
  if (norm.startsWith('en')) return LOCALE_TEXT.en;
  return LOCALE_TEXT.es;
}

export function safetyMetaOf(budget: Pick<Budget, 'extras' | 'header'>): SafetyStudyMeta {
  const stored = extraOf(budget, 'safetyStudy', SAFETY_STUDY_KEY);
  if (stored) return stored;
  const base = defaultSafetyStudyMeta();
  return {
    ...base,
    promoter: budget.header.owner || '',
    author: ''
  };
}

export function safetyMeasuresOf(budget: Pick<Budget, 'extras'>): Array<[key: string, measure: SafetyMeasure]> {
  const table = extraTable(budget, 'safety');
  return Object.entries(table).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
}

export function nextSafetyKey(budget: Pick<Budget, 'extras'>): string {
  const table = extraTable(budget, 'safety');
  for (let i = 1; ; i++) {
    const key = `ss${i}`;
    if (!Object.hasOwn(table, key)) return key;
  }
}

export function nextSafetyCode(budget: Pick<Budget, 'extras'>): string {
  const used = new Set(Object.values(extraTable(budget, 'safety')).map((m) => m.code.toUpperCase()));
  for (let i = 1; ; i++) {
    const code = `SYS-${String(i).padStart(2, '0')}`;
    if (!used.has(code)) return code;
  }
}

/** Evaluates RD 1627/1997 art. 4 criteria to determine whether full ESS or basic EBSS is required. */
export function evaluateSafetyRequirement(
  budget: Pick<Budget, 'currency'>,
  amounts: Pick<BudgetAmounts, 'pem' | 'pec'>,
  meta: SafetyStudyMeta
): SafetyRequirementEval {
  const evaluatedPec = amounts.pec > 0 ? amounts.pec : amounts.pem;
  const estimatedWorkingDays = Math.max(1, Math.round(meta.durationMonths * WORKING_DAYS_PER_MONTH));
  const estimatedManDays =
    meta.workDaysOverride !== null
      ? meta.workDaysOverride
      : Math.round(meta.avgWorkers * estimatedWorkingDays);
  const currency = (budget.currency || 'EUR').trim().toUpperCase();
  const isEur = currency === 'EUR' || currency === '';

  const triggers: SafetyTrigger[] = [];
  if (isEur && evaluatedPec >= RD1627_PEC_THRESHOLD_EUR) triggers.push('pec');
  if (
    estimatedWorkingDays > RD1627_DURATION_DAYS_THRESHOLD &&
    meta.maxWorkers > RD1627_SIMULTANEOUS_WORKERS_THRESHOLD
  ) {
    triggers.push('simultaneous');
  }
  if (estimatedManDays > RD1627_WORKDAYS_THRESHOLD) triggers.push('manDays');
  if (meta.undergroundOrSpecial) triggers.push('specialWorks');

  const requiredType: SafetyStudyType = triggers.length > 0 ? 'ess' : 'ebss';
  return {
    requiredType,
    selectedType: meta.studyType,
    mismatch: requiredType === 'ess' && meta.studyType === 'ebss',
    triggers,
    evaluatedPec,
    estimatedWorkingDays,
    estimatedManDays,
    currencyNote: isEur ? null : currency
  };
}

const SAFETY_CHAPTER_RE = /\b(seguridad\s+y\s+salud|seguridade\s+e\s+saude|health\s*(&|and)\s*safety|s\s*&\s*s|ess\b|ebss\b|seguridad\s+obra)\b/i;

/** The chapters of safety, which may be several and inside others. */
function safetyChaptersOf({ budget, amounts }: Pick<ReadBudget, 'budget' | 'amounts'>): { id: string; code: string; title: string; pem: number }[] {
  const visit = (ch: BudgetItem): { id: string; code: string; title: string; pem: number }[] => {
    if (!ch.chapter) return [];
    const title = titleOf(budget, ch.concept);
    const isSafety = SAFETY_CHAPTER_RE.test(searchable(`${ch.code} ${title}`)) || /^(ss|sys|syss)$/i.test(ch.code.trim());
    return isSafety ? [{ id: ch.id, code: ch.code, title, pem: amounts.items.get(ch.id)?.amount ?? 0 }] : ch.children.flatMap(visit);
  };
  return budget.root.children.flatMap(visit);
}

/** The items of the work itself, without those of the chapters of safety: they are means, and not part of what is built. */
export function workLeavesOf(read: Pick<ReadBudget, 'budget' | 'amounts'>): BudgetItem[] {
  const safety = new Set(safetyChaptersOf(read).map((ch) => ch.id));
  const visit = (item: BudgetItem): BudgetItem[] => (safety.has(item.id) ? [] : item.chapter ? item.children.flatMap(visit) : leavesOf(item));
  return read.budget.root.children.flatMap(visit);
}

/** Full evaluation of the Safety & Health Study: budget, categories, risk matrix, thresholds and warnings. */
export function evaluateSafetyStudy(read: Pick<ReadBudget, 'budget' | 'amounts'>): SafetySummary {
  const { budget, amounts } = read;
  const meta = safetyMetaOf(budget);
  const requirement = evaluateSafetyRequirement(budget, amounts, meta);
  const entries = safetyMeasuresOf(budget);
  const dec = budget.decimals.amount;

  const measures: SafetyMeasureRow[] = [];
  const catTotals = new Map<SafetyCategory, { count: number; amount: number }>();
  for (const cat of SAFETY_CATEGORIES) catTotals.set(cat, { count: 0, amount: 0 });

  const riskAcc = new Map<
    SafetyRiskCode,
    { codes: string[]; items: Set<string>; standards: Set<string> }
  >();
  for (const r of SAFETY_RISKS) {
    riskAcc.set(r, { codes: [], items: new Set(), standards: new Set() });
  }

  let safetyPemRaw = 0;
  let hasEstimated = false;
  let zeroAmountCount = 0;

  for (const [key, written] of entries) {
    // With the decimals of the budget, as its chapter has them once it is inserted.
    const measure = { ...written, quantity: roundTo(written.quantity, budget.decimals.quantity), unitPrice: roundTo(written.unitPrice, budget.decimals.itemPrice) };
    const amount = roundTo(measure.quantity * measure.unitPrice, dec);
    safetyPemRaw += amount;
    if (measure.estimated) hasEstimated = true;
    if (amount === 0) zeroAmountCount++;

    const linkedItemLabels: string[] = [];
    for (const itemId of measure.itemIds) {
      const found = findItem(budget.root, itemId);
      if (found) {
        linkedItemLabels.push(`${found.code} ${titleOf(budget, found.concept)}`.trim());
      }
    }

    measures.push({ key, measure, amount, linkedItemLabels });

    const c = catTotals.get(measure.category)!;
    c.count += 1;
    c.amount = roundTo(c.amount + amount, dec);

    for (const risk of measure.risks) {
      const bucket = riskAcc.get(risk);
      if (!bucket) continue;
      if (measure.code) bucket.codes.push(measure.code);
      for (const id of measure.itemIds) bucket.items.add(id);
      if (measure.standard.trim()) bucket.standards.add(measure.standard.trim());
    }
  }

  const safetyPem = roundTo(safetyPemRaw, dec);
  const inBudget = safetyChaptersOf(read);
  const existing = inBudget[0];
  const workPem = roundTo(inBudget.reduce((rest, ch) => rest - ch.pem, amounts.pem), dec);
  const shareOfPemPct = workPem > 0 ? roundTo((safetyPem / workPem) * 100, 2) : 0;

  const byCategory: SafetyCategorySummary[] = SAFETY_CATEGORIES.map((category) => {
    const bucket = catTotals.get(category)!;
    return {
      category,
      count: bucket.count,
      amount: bucket.amount,
      sharePct: safetyPem > 0 ? roundTo((bucket.amount / safetyPem) * 100, 1) : 0
    };
  });

  const riskMatrix: SafetyRiskRow[] = [];
  for (const risk of SAFETY_RISKS) {
    const bucket = riskAcc.get(risk)!;
    if (bucket.codes.length === 0) continue;
    riskMatrix.push({
      risk,
      measureCount: bucket.codes.length,
      measureCodes: bucket.codes,
      linkedItemCount: bucket.items.size,
      standards: [...bucket.standards]
    });
  }

  const existingChapter = existing
    ? { ...existing, difference: roundTo(safetyPem - existing.pem, dec) }
    : null;

  const warnings: SafetyWarning[] = [];
  if (requirement.mismatch) warnings.push({ kind: 'essRequired' });
  if (requirement.currencyNote) warnings.push({ kind: 'nonEurThreshold', detail: requirement.currencyNote });
  if (zeroAmountCount > 0) warnings.push({ kind: 'zeroAmountMeasure', detail: String(zeroAmountCount) });
  if (measures.length > 0) {
    const missingEssential = (['collective', 'ppe'] as const).filter((c) => (catTotals.get(c)?.count ?? 0) === 0);
    if (missingEssential.length > 0) {
      warnings.push({ kind: 'missingEssentialCategory', detail: missingEssential.join(',') });
    }
  }
  if (existingChapter && measures.length > 0 && Math.abs(existingChapter.difference) >= 0.01) {
    warnings.push({ kind: 'existingChapterDiff', detail: existingChapter.code });
  }
  if (hasEstimated) warnings.push({ kind: 'estimatedMeasures' });

  return {
    meta,
    requirement,
    measures,
    byCategory,
    riskMatrix,
    safetyPem,
    workPem,
    shareOfPemPct,
    hasEstimated,
    existingChapter,
    warnings
  };
}

interface ProposalTemplate {
  suffix: string;
  category: SafetyCategory;
  unit: string;
  unitPrice: number;
  risks: readonly SafetyRiskCode[];
  standard: string;
  match?: RegExp;
  qtyFn: (ctx: { months: number; maxWorkers: number; matchedCount: number }) => number;
  titles: Record<'es' | 'gl' | 'en', string>;
  notes: Record<'es' | 'gl' | 'en', string>;
}

const PROPOSAL_TEMPLATES: readonly ProposalTemplate[] = [
  {
    suffix: 'COL-BAR',
    category: 'collective',
    unit: 'm',
    unitPrice: 18.5,
    risks: ['fallHeight', 'struckBy'],
    standard: 'RD 1627/1997 · UNE-EN 13374',
    match: /(hormigon|estructura|forjado|cubierta|fachada|andamio|albanil|structure|slab|roof|facade|concrete)/i,
    qtyFn: ({ matchedCount }) => Math.max(40, matchedCount * 25),
    titles: {
      es: 'Barandilla de protección de borde clase A (suministro, montaje y desmontaje)',
      gl: 'Varanda de protección de bordo clase A (subministración, montaxe e desmontaxe)',
      en: 'Edge protection guardrail system Class A (supply, erection and dismantling)'
    },
    notes: {
      es: 'Altura mínima 1,00 m con barra intermedia y rodapié de 15 cm en bordes de forjado, huecos y plataformas.',
      gl: 'Altura mínima 1,00 m con barra intermedia e rodapé de 15 cm en bordos de forxado, ocos e plataformas.',
      en: 'Minimum height 1.00 m with mid-rail and 15 cm toe-board along slab edges, openings and platforms.'
    }
  },
  {
    suffix: 'COL-ENT',
    category: 'collective',
    unit: 'm2',
    unitPrice: 24.0,
    risks: ['burial', 'fallHeight', 'machinery'],
    standard: 'RD 1627/1997 · NTE-ADZ',
    match: /(excav|zanja|vaciado|tierra|ciment|desmonte|trench|excavation|foundation|earthwork)/i,
    qtyFn: ({ matchedCount }) => Math.max(30, matchedCount * 20),
    titles: {
      es: 'Entibación ligera / protección perimetral de zanjas y excavaciones',
      gl: 'Entibación lixeira / protección perimetral de gabias e escavacións',
      en: 'Trench shoring and perimeter edge protection for excavations'
    },
    notes: {
      es: 'Entibación obligatoria en zanjas de profundidad > 1,30 m o terreno inestable; acopios a distancia >= 2,00 m del borde.',
      gl: 'Entibación obrigatoria en gabias de profundidade > 1,30 m ou terreo inestable; acopios a distancia >= 2,00 m do bordo.',
      en: 'Mandatory shoring in trenches deeper than 1.30 m or unstable soil; spoil heaps kept >= 2.00 m from edge.'
    }
  },
  {
    suffix: 'COL-ELE',
    category: 'collective',
    unit: 'ud',
    unitPrice: 380.0,
    risks: ['electrical', 'fire'],
    standard: 'REBT ITC-BT-33 · RD 614/2001',
    qtyFn: ({ months }) => Math.max(1, Math.ceil(months / 12)),
    titles: {
      es: 'Cuadro eléctrico provisional de obra con protección diferencial 30 mA y puesta a tierra',
      gl: 'Cadro eléctrico provisional de obra con protección diferencial 30 mA e posta a terra',
      en: 'Temporary site electrical distribution board with 30 mA RCD and earthing'
    },
    notes: {
      es: 'Grado de protección IP45/IK08, verificación periódica de diferenciales y mantenimiento por instalador autorizado.',
      gl: 'Grao de protección IP45/IK08, verificación periódica de diferenciais e mantemento por instalador autorizado.',
      en: 'IP45/IK08 enclosure, periodic RCD test and maintenance by licensed electrical technician.'
    }
  },
  {
    suffix: 'EPI-KIT',
    category: 'ppe',
    unit: 'ud',
    unitPrice: 95.0,
    risks: ['struckBy', 'fallSame', 'chemical', 'ergonomic'],
    standard: 'RD 773/1997 · Reglamento (UE) 2016/425',
    qtyFn: ({ maxWorkers }) => Math.max(6, Math.ceil(maxWorkers * 1.25)),
    titles: {
      es: 'Equipo básico de protección individual por operario (casco, calzado S3, guantes, gafas y chaleco)',
      gl: 'Equipo básico de protección individual por operario (casco, calzado S3, luvas, lentes e chaleco)',
      en: 'Basic PPE kit per worker (helmet, S3 boots, gloves, safety glasses and hi-vis vest)'
    },
    notes: {
      es: 'Equipos con marcado CE, entrega registrada con firma del operario y reposición inmediata en caso de deterioro.',
      gl: 'Equipos con marcado CE, entrega rexistrada con sinatura do operario e reposición inmediata en caso de deterioración.',
      en: 'CE-marked equipment, signed issue log per worker and immediate replacement when damaged.'
    }
  },
  {
    suffix: 'EPI-ARN',
    category: 'ppe',
    unit: 'ud',
    unitPrice: 135.0,
    risks: ['fallHeight'],
    standard: 'UNE-EN 361 · UNE-EN 355',
    match: /(hormigon|estructura|cubierta|fachada|andamio|tejado|roof|facade|structure|steel|acero)/i,
    qtyFn: ({ maxWorkers }) => Math.max(2, Math.ceil(maxWorkers * 0.4)),
    titles: {
      es: 'Arnés anticaídas con absorbedor de energía y elemento de amarre',
      gl: 'Arnés anticaídas con absorbedor de enerxía e elemento de amarre',
      en: 'Full-body fall-arrest harness with energy absorber and lanyard'
    },
    notes: {
      es: 'Uso obligatorio en trabajos en altura sin protección colectiva completa; revisión anual certificada.',
      gl: 'Uso obrigatorio en traballos en altura sen protección colectiva completa; revisión anual certificada.',
      en: 'Mandatory for work at height where collective protection is incomplete; annual certified inspection.'
    }
  },
  {
    suffix: 'INS-CAS',
    category: 'facilities',
    unit: 'mes',
    unitPrice: 460.0,
    risks: ['ergonomic', 'chemical'],
    standard: 'RD 1627/1997 Anexo IV',
    qtyFn: ({ months }) => Math.max(1, Math.ceil(months)),
    titles: {
      es: 'Alquiler y mantenimiento de caseta de vestuario, aseo químico y comedor de obra',
      gl: 'Alugueiro e mantemento de caseta de vestiario, aseo químico e comedor de obra',
      en: 'Rental and maintenance of site welfare cabin, changing room and sanitary unit'
    },
    notes: {
      es: 'Dotada de taquillas individuales, agua caliente/potable, calefacción y limpieza periódica conforme al Anexo IV.',
      gl: 'Dotada de taquillas individuais, auga quente/potable, calefacción e limpeza periódica conforme ao Anexo IV.',
      en: 'Equipped with individual lockers, potable water, heating and periodic cleaning per Annex IV.'
    }
  },
  {
    suffix: 'SEN-VAL',
    category: 'signage',
    unit: 'm',
    unitPrice: 14.0,
    risks: ['machinery', 'fallSame', 'struckBy'],
    standard: 'RD 485/1997',
    qtyFn: () => 60,
    titles: {
      es: 'Vallado perimetral de obra de 2,00 m de altura con señalización normalizada de seguridad',
      gl: 'Valado perimetral de obra de 2,00 m de altura con sinalización normalizada de seguridade',
      en: '2.00 m site perimeter fencing with standardised safety and access signage'
    },
    notes: {
      es: 'Separación física de accesos de peatones y vehículos; cartelería de uso obligatorio de EPI y prohibición de acceso.',
      gl: 'Separación física de accesos de peóns e vehículos; cartelería de uso obrigatorio de EPI e prohibición de acceso.',
      en: 'Physical separation of pedestrian and vehicle entrances; mandatory PPE and restricted access signage.'
    }
  },
  {
    suffix: 'FOR-MED',
    category: 'training',
    unit: 'ud',
    unitPrice: 75.0,
    risks: ['ergonomic', 'chemical', 'entrapment'],
    standard: 'Ley 31/1995 art. 19 y 22',
    qtyFn: ({ maxWorkers }) => Math.max(4, maxWorkers),
    titles: {
      es: 'Reconocimiento médico inicial y formación específica de prevención en obra',
      gl: 'Recoñecemento médico inicial e formación específica de prevención en obra',
      en: 'Initial occupational medical check-up and site-specific H&S induction'
    },
    notes: {
      es: 'Certificado de aptitud médica y acreditación de formación preventiva antes de incorporarse a la obra.',
      gl: 'Certificado de aptitude médica e acreditación de formación preventiva antes de incorporarse á obra.',
      en: 'Fitness-for-work medical certificate and safety induction record prior to site entry.'
    }
  },
  {
    suffix: 'EME-BOT',
    category: 'emergency',
    unit: 'ud',
    unitPrice: 210.0,
    risks: ['fire', 'electrical'],
    standard: 'RD 486/1997 · RIPCI RD 513/2017',
    qtyFn: () => 1,
    titles: {
      es: 'Dotación de botiquín homologado de obra y extintores portátiles (polvo ABC 6 kg y CO2 5 kg)',
      gl: 'Dotación de botiquín homologado de obra e extintores portátiles (po ABC 6 kg e CO2 5 kg)',
      en: 'Site first-aid kit and portable fire extinguishers (6 kg ABC powder and 5 kg CO2)'
    },
    notes: {
      es: 'Ubicados en lugar visible y señalizado junto a accesos y cuadro eléctrico; revisión periódica y plano de evacuación.',
      gl: 'Situados en lugar visible e sinalizado xunto a accesos e cadro eléctrico; revisión periódica e plano de evacuación.',
      en: 'Placed in visible signposted locations near exits and electrical board; periodic inspection and evacuation map.'
    }
  }
];

/**
 * Generates an orientative Safety & Health Study proposal tailored to the open budget's trades and size.
 * Idempotent: never overwrites existing measures or duplicates already-proposed template codes.
 */
export function suggestSafetyStudy(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string
): { rows: ExtraRow[]; created: number; recommendedType: SafetyStudyType } {
  const norm = (locale || 'es').trim().toLowerCase();
  const lang: 'es' | 'gl' | 'en' = norm.startsWith('gl') ? 'gl' : norm.startsWith('en') ? 'en' : 'es';
  const meta = safetyMetaOf(read.budget);
  const req = evaluateSafetyRequirement(read.budget, read.amounts, meta);

  const leaves = workLeavesOf(read).filter((it) => !read.amounts.percentItems.has(it.id));
  const existingTable = extraTable(read.budget, 'safety');
  const existingCodes = new Set(Object.values(existingTable).map((m) => m.code.toUpperCase()));

  const rows: ExtraRow[] = [];
  let keyCounter = 1;
  const allocKey = (): string => {
    while (Object.hasOwn(existingTable, `ss${keyCounter}`)) keyCounter++;
    return `ss${keyCounter++}`;
  };

  let created = 0;
  for (const tpl of PROPOSAL_TEMPLATES) {
    const code = `SYS-${tpl.suffix}`;
    if (existingCodes.has(code.toUpperCase())) continue;

    const matchedIds: string[] = [];
    if (tpl.match) {
      for (const leaf of leaves) {
        const hay = searchable(`${leaf.code} ${titleOf(read.budget, leaf.concept)}`);
        if (tpl.match.test(hay)) matchedIds.push(leaf.id);
      }
      // If a trade-specific template matches nothing and the budget has items, skip it.
      if (matchedIds.length === 0 && leaves.length > 0) continue;
    }

    const quantity = tpl.qtyFn({
      months: meta.durationMonths,
      maxWorkers: meta.maxWorkers,
      matchedCount: matchedIds.length
    });

    const measure: SafetyMeasure = {
      code,
      title: tpl.titles[lang],
      category: tpl.category,
      unit: tpl.unit,
      quantity,
      unitPrice: tpl.unitPrice,
      risks: tpl.risks,
      preventiveNotes: tpl.notes[lang],
      standard: tpl.standard,
      itemIds: matchedIds.slice(0, 12),
      estimated: true
    };
    rows.push(['safety', allocKey(), measure]);
    existingCodes.add(code.toUpperCase());
    created++;
  }

  // Update metadata only if not stored yet or if studyType should match requiredType when empty before.
  const hasStoredMeta = extraOf(read.budget, 'safetyStudy', SAFETY_STUDY_KEY) !== undefined;
  if (!hasStoredMeta) {
    const nextMeta: SafetyStudyMeta = {
      ...meta,
      studyType: req.requiredType,
      generalConditions: meta.generalConditions || LOCALE_TEXT[lang].defaultGeneralConditions
    };
    rows.push(['safetyStudy', SAFETY_STUDY_KEY, nextMeta]);
  }

  return { rows, created, recommendedType: req.requiredType };
}

/**
 * Builds a `BudgetClip` containing a full Safety & Health chapter (`SS`) with one leaf item per measure,
 * ready to insert into the main budget in a single undoable `store.edit({ do: 'insert', ... })`.
 */
export function buildSafetyChapterClip(
  budget: Budget,
  basis: PriceBasis,
  locale: string
): { clip: BudgetClip; chapterCode: string } | null {
  const entries = safetyMeasuresOf(budget);
  if (entries.length === 0) return null;
  const text = safetyLocaleFor(locale);
  const dec = budget.decimals;

  const sanitizeCode = (raw: string, fallback: string): string => {
    const cleaned = raw.trim().replace(/[\s~|\\#;%&]+/g, '').slice(0, 20);
    return cleaned || fallback;
  };

  const chapterCode = 'SS';
  const chapterKey = `${chapterCode}#`;
  const concepts: Record<string, Concept> = {
    [chapterKey]: {
      code: chapterCode,
      unit: '',
      summary: text.sheetSummary === 'H&S Summary' ? 'Health & Safety' : text.sheetSummary === 'Resumo S&S' ? 'Seguridade e saúde' : 'Seguridad y salud',
      text: safetyMetaOf(budget).generalConditions || text.defaultGeneralConditions,
      prices: [0],
      type: 'chapter',
      breakdown: []
    }
  };

  const usedCodes = new Set<string>([chapterCode.toUpperCase()]);
  const children: BudgetItem[] = [];

  for (let i = 0; i < entries.length; i++) {
    const [, m] = entries[i];
    let code = sanitizeCode(m.code, `SYS${String(i + 1).padStart(2, '0')}`);
    let suffix = 2;
    while (usedCodes.has(code.toUpperCase())) {
      code = `${code.slice(0, 17)}_${suffix++}`;
    }
    usedCodes.add(code.toUpperCase());

    const riskNames = m.risks.map((r) => text.risks[r]).join('; ');
    const longText = [
      `${text.colCategory}: ${text.categories[m.category]}`,
      m.standard ? `${text.colStandard}: ${m.standard}` : '',
      riskNames ? `${text.colRisk}: ${riskNames}` : '',
      m.preventiveNotes
    ]
      .filter(Boolean)
      .join('\n');

    const unitPrice = roundTo(m.unitPrice, dec.itemPrice);
    const quantity = roundTo(m.quantity, dec.quantity);

    concepts[code] = {
      code,
      unit: m.unit || 'ud',
      summary: m.title,
      text: longText,
      // The study has the whole price, and the budget may add its indirect costs to it.
      prices: [directFor(unitPrice, budget, basis, 6)],
      type: 'unclassified',
      breakdown: []
    };

    children.push({
      id: `${chapterCode}/${code}`,
      code,
      concept: code,
      chapter: false,
      quantity,
      factor: 1,
      lines: [],
      children: []
    });
  }

  const chapterItem: BudgetItem = {
    id: chapterCode,
    code: chapterCode,
    concept: chapterKey,
    chapter: true,
    quantity: 1,
    factor: 1,
    lines: [],
    children
  };

  return {
    clip: { items: [chapterItem], concepts },
    chapterCode
  };
}

/** Exact PEM preview of inserting the Safety & Health chapter using `editBudget` + `budgetAmounts`. */
export function previewSafetyChapterInsert(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string
): { beforePem: number; afterPem: number; deltaPem: number; itemCount: number } | null {
  const built = buildSafetyChapterClip(read.budget, read.amounts.basis, locale);
  if (!built) return null;
  const result = editBudget(read, {
    do: 'insert',
    parent: read.budget.root.id,
    at: read.budget.root.children.length,
    clip: built.clip,
    conflict: 'rename'
  });
  const afterAmounts = budgetAmounts(result.budget, read.amounts.basis);
  const dec = read.budget.decimals.amount;
  return {
    beforePem: read.amounts.pem,
    afterPem: afterAmounts.pem,
    deltaPem: roundTo(afterAmounts.pem - read.amounts.pem, dec),
    itemCount: built.clip.items[0].children.length
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmtNum(value: number, signed: number, locale: string): string {
  const decimals = Math.abs(signed);
  try {
    return new Intl.NumberFormat(intlTag(locale || 'es-ES'), {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(value);
  } catch {
    return value.toFixed(decimals);
  }
}

/** Complete printable HTML Safety & Health Study (Memory, Risk Matrix, Specs and S&S Budget). */
export function safetyStudyToHtml(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string,
  projectName?: string
): string {
  const summary = evaluateSafetyStudy(read);
  const text = safetyLocaleFor(locale);
  const { meta, requirement } = summary;
  const cur = read.budget.currency || 'EUR';
  const decAmt = read.budget.decimals.amount;
  const decQty = read.budget.decimals.quantity;
  const decPrice = read.budget.decimals.itemPrice;
  const docTitle = meta.studyType === 'ess' ? text.docTitleEss : text.docTitleEbss;
  const project = projectName || read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || '-';

  const triggerList = requirement.triggers.length
    ? `<ul>${requirement.triggers.map((tr) => `<li>${escapeHtml(text.triggers[tr])}</li>`).join('')}</ul>`
    : `<p>${escapeHtml(text.docTitleEbss)}</p>`;

  const riskRows = summary.riskMatrix
    .map(
      (r) => `<tr>
        <td>${escapeHtml(text.risks[r.risk])}</td>
        <td>${escapeHtml(r.measureCodes.join(', '))}</td>
        <td>${escapeHtml(r.standards.join(' · ') || '-')}</td>
      </tr>`
    )
    .join('');

  const measureRows = summary.measures
    .map(
      (row) => `<tr>
        <td>${escapeHtml(row.measure.code)}</td>
        <td>${escapeHtml(text.categories[row.measure.category])}</td>
        <td><strong>${escapeHtml(row.measure.title)}</strong>${row.measure.preventiveNotes ? `<br><small>${escapeHtml(row.measure.preventiveNotes)}</small>` : ''}</td>
        <td>${escapeHtml(row.measure.unit)}</td>
        <td class="num">${escapeHtml(fmtNum(row.measure.quantity, decQty, locale))}</td>
        <td class="num">${escapeHtml(fmtNum(row.measure.unitPrice, decPrice, locale))} ${escapeHtml(cur)}</td>
        <td class="num">${escapeHtml(fmtNum(row.amount, decAmt, locale))} ${escapeHtml(cur)}</td>
      </tr>`
    )
    .join('');

  const catRows = summary.byCategory
    .filter((c) => c.count > 0)
    .map(
      (c) => `<tr>
        <td>${escapeHtml(text.categories[c.category])}</td>
        <td class="num">${c.count}</td>
        <td class="num">${escapeHtml(fmtNum(c.amount, decAmt, locale))} ${escapeHtml(cur)}</td>
        <td class="num">${escapeHtml(fmtNum(c.sharePct, 1, locale))} %</td>
      </tr>`
    )
    .join('');

  const specs = meta.generalConditions.trim() || text.defaultGeneralConditions;

  return `<!doctype html>
<html lang="${escapeHtml((locale || 'es').slice(0, 2))}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(docTitle)} — ${escapeHtml(project)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #1e293b; max-width: 980px; margin: 24px auto; padding: 0 16px; line-height: 1.45; font-size: 13px; }
  h1 { font-size: 20px; border-bottom: 2px solid #0f172a; padding-bottom: 6px; }
  h2 { font-size: 15px; margin-top: 22px; color: #0f172a; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .total td { font-weight: 700; background: #f8fafc; }
  .note { background: #fef3c7; border: 1px solid #f59e0b; padding: 8px 10px; border-radius: 4px; margin: 10px 0; }
  .meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 16px; margin: 8px 0; }
</style>
</head>
<body>
  <h1>${escapeHtml(docTitle)}</h1>
  ${summary.hasEstimated ? `<div class="note">${escapeHtml(text.estimatedNote)}</div>` : ''}
  <h2>${escapeHtml(text.secMemory)}</h2>
  <div class="meta">
    <div><strong>${escapeHtml(text.labelProject)}:</strong> ${escapeHtml(project)}</div>
    <div><strong>${escapeHtml(text.labelPromoter)}:</strong> ${escapeHtml(meta.promoter || '-')}</div>
    <div><strong>${escapeHtml(text.labelAuthor)}:</strong> ${escapeHtml(meta.author || '-')}</div>
    <div><strong>${escapeHtml(text.labelCoordinator)}:</strong> ${escapeHtml(meta.coordinator || '-')}</div>
    <div><strong>${escapeHtml(text.labelLocation)}:</strong> ${escapeHtml(meta.location || '-')}</div>
    <div><strong>${escapeHtml(text.labelDuration)}:</strong> ${meta.durationMonths}</div>
    <div><strong>${escapeHtml(text.labelWorkers)}:</strong> ${meta.maxWorkers} / ${meta.avgWorkers}</div>
    <div><strong>${escapeHtml(text.labelManDays)}:</strong> ${requirement.estimatedManDays}</div>
    <div><strong>${escapeHtml(text.labelEmergency)}:</strong> ${escapeHtml([meta.emergencyCenter, meta.emergencyPhone].filter(Boolean).join(' · ') || '112')}</div>
  </div>
  ${meta.siteDescription ? `<p>${escapeHtml(meta.siteDescription)}</p>` : ''}

  <h2>${escapeHtml(text.secRequirement)}</h2>
  <p><strong>${escapeHtml(text.labelStudyType)}:</strong> ${escapeHtml(docTitle)} &middot; <strong>${escapeHtml(text.labelRequired)}:</strong> ${escapeHtml(requirement.requiredType === 'ess' ? text.docTitleEss : text.docTitleEbss)}</p>
  ${triggerList}

  <h2>${escapeHtml(text.secRisks)}</h2>
  <table>
    <thead><tr><th>${escapeHtml(text.colRisk)}</th><th>${escapeHtml(text.colMeasures)}</th><th>${escapeHtml(text.colStandard)}</th></tr></thead>
    <tbody>${riskRows || `<tr><td colspan="3">-</td></tr>`}</tbody>
  </table>

  <h2>${escapeHtml(text.secSpecs)}</h2>
  <p>${escapeHtml(specs).replaceAll('\n', '<br>')}</p>

  <h2>${escapeHtml(text.secBudget)}</h2>
  <table>
    <thead>
      <tr>
        <th>${escapeHtml(text.colCode)}</th>
        <th>${escapeHtml(text.colCategory)}</th>
        <th>${escapeHtml(text.colTitle)}</th>
        <th>${escapeHtml(text.colUnit)}</th>
        <th class="num">${escapeHtml(text.colQty)}</th>
        <th class="num">${escapeHtml(text.colPrice)}</th>
        <th class="num">${escapeHtml(text.colAmount)}</th>
      </tr>
    </thead>
    <tbody>
      ${measureRows || `<tr><td colspan="7">-</td></tr>`}
      <tr class="total">
        <td colspan="6">${escapeHtml(text.totalLabel)}</td>
        <td class="num">${escapeHtml(fmtNum(summary.safetyPem, decAmt, locale))} ${escapeHtml(cur)}</td>
      </tr>
    </tbody>
  </table>

  <h2>${escapeHtml(text.secSummary)}</h2>
  <table>
    <thead>
      <tr>
        <th>${escapeHtml(text.colCategory)}</th>
        <th class="num">${escapeHtml(text.colMeasures)}</th>
        <th class="num">${escapeHtml(text.colAmount)}</th>
        <th class="num">%</th>
      </tr>
    </thead>
    <tbody>
      ${catRows || `<tr><td colspan="4">-</td></tr>`}
      <tr class="total">
        <td colspan="2">${escapeHtml(text.labelSafetyPem)} (${escapeHtml(fmtNum(summary.shareOfPemPct, 2, locale))} % ${escapeHtml(text.labelWorkPem)})</td>
        <td class="num">${escapeHtml(fmtNum(summary.safetyPem, decAmt, locale))} ${escapeHtml(cur)}</td>
        <td class="num">100,0 %</td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;
}

/** Markdown export of the Safety & Health Study. */
export function safetyStudyToMarkdown(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string,
  projectName?: string
): string {
  const summary = evaluateSafetyStudy(read);
  const text = safetyLocaleFor(locale);
  const { meta, requirement } = summary;
  const cur = read.budget.currency || 'EUR';
  const docTitle = meta.studyType === 'ess' ? text.docTitleEss : text.docTitleEbss;
  const project = projectName || read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || '-';

  const lines: string[] = [
    `# ${docTitle}`,
    ''
  ];
  if (summary.hasEstimated) {
    lines.push(`> ${text.estimatedNote}`, '');
  }
  lines.push(
    `## ${text.secMemory}`,
    `- **${text.labelProject}:** ${project}`,
    `- **${text.labelPromoter}:** ${meta.promoter || '-'}`,
    `- **${text.labelAuthor}:** ${meta.author || '-'}`,
    `- **${text.labelCoordinator}:** ${meta.coordinator || '-'}`,
    `- **${text.labelLocation}:** ${meta.location || '-'}`,
    `- **${text.labelDuration}:** ${meta.durationMonths}`,
    `- **${text.labelWorkers}:** ${meta.maxWorkers} / ${meta.avgWorkers}`,
    `- **${text.labelManDays}:** ${requirement.estimatedManDays}`,
    `- **${text.labelEmergency}:** ${[meta.emergencyCenter, meta.emergencyPhone].filter(Boolean).join(' · ') || '112'}`,
    ''
  );
  if (meta.siteDescription) lines.push(meta.siteDescription, '');

  lines.push(
    `## ${text.secRequirement}`,
    `- **${text.labelStudyType}:** ${docTitle}`,
    `- **${text.labelRequired}:** ${requirement.requiredType === 'ess' ? text.docTitleEss : text.docTitleEbss}`
  );
  for (const tr of requirement.triggers) lines.push(`- ${text.triggers[tr]}`);
  lines.push('');

  lines.push(`## ${text.secRisks}`, `| ${text.colRisk} | ${text.colMeasures} | ${text.colStandard} |`, '|---|---|---|');
  for (const r of summary.riskMatrix) {
    lines.push(`| ${text.risks[r.risk]} | ${r.measureCodes.join(', ')} | ${r.standards.join(' · ') || '-'} |`);
  }
  lines.push('');

  lines.push(`## ${text.secSpecs}`, meta.generalConditions.trim() || text.defaultGeneralConditions, '');

  lines.push(
    `## ${text.secBudget}`,
    `| ${text.colCode} | ${text.colCategory} | ${text.colTitle} | ${text.colUnit} | ${text.colQty} | ${text.colPrice} | ${text.colAmount} |`,
    '|---|---|---|---|---:|---:|---:|'
  );
  for (const row of summary.measures) {
    lines.push(
      `| ${row.measure.code} | ${text.categories[row.measure.category]} | ${row.measure.title} | ${row.measure.unit} | ${row.measure.quantity} | ${row.measure.unitPrice} ${cur} | ${row.amount} ${cur} |`
    );
  }
  lines.push(
    `| **${text.totalLabel}** | | | | | | **${summary.safetyPem} ${cur}** |`,
    '',
    `- **${text.labelSharePem}:** ${summary.shareOfPemPct} %`
  );
  return lines.join('\n');
}

/** Standalone 3-sheet Excel `.xlsx` workbook for the Safety & Health Study with live formulas. */
export async function safetyStudyToExcelBytes(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string,
  projectName?: string
): Promise<Uint8Array> {
  const summary = evaluateSafetyStudy(read);
  const text = safetyLocaleFor(locale);
  const { meta, requirement } = summary;
  const project = projectName || read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || '-';
  const decAmt = read.budget.decimals.amount;

  const summaryRows: XlsxCellInput[][] = [
    [{ value: text.labelProject, style: 'header' }, { value: project }, '', ''],
    [{ value: text.labelPromoter, style: 'header' }, { value: meta.promoter }, '', ''],
    [{ value: text.labelAuthor, style: 'header' }, { value: meta.author }, '', ''],
    [{ value: text.labelCoordinator, style: 'header' }, { value: meta.coordinator }, '', ''],
    [{ value: text.labelRequired, style: 'header' }, { value: requirement.requiredType === 'ess' ? text.docTitleEss : text.docTitleEbss }, '', ''],
    [{ value: text.labelSafetyPem, style: 'header' }, { value: summary.safetyPem, style: 'totalMoney' }, '', ''],
    [{ value: text.labelWorkPem, style: 'header' }, { value: summary.workPem, style: 'money' }, '', ''],
    [{ value: text.labelSharePem, style: 'header' }, { value: summary.shareOfPemPct / 100, style: 'percent' }, '', ''],
    ['', '', '', ''],
    [
      { value: text.colCategory, style: 'header' },
      { value: text.colMeasures, style: 'header' },
      { value: text.colAmount, style: 'header' },
      { value: '%', style: 'header' }
    ]
  ];

  for (const cat of summary.byCategory) {
    if (cat.count === 0) continue;
    summaryRows.push([
      { value: text.categories[cat.category] },
      { value: cat.count, style: 'quantity' },
      { value: cat.amount, style: 'money' },
      { value: cat.sharePct / 100, style: 'percent' }
    ]);
  }

  const budgetRows: XlsxCellInput[][] = [];
  for (let i = 0; i < summary.measures.length; i++) {
    const row = summary.measures[i];
    const rNum = i + 2;
    budgetRows.push([
      { value: row.measure.code },
      { value: text.categories[row.measure.category] },
      { value: row.measure.title },
      { value: row.measure.unit },
      { value: row.measure.quantity, style: 'quantity' },
      { value: row.measure.unitPrice, style: 'price' },
      { formula: `ROUND(E${rNum}*F${rNum},${decAmt})`, value: row.amount, style: 'money' },
      { value: row.measure.standard },
      { value: row.measure.preventiveNotes }
    ]);
  }
  const totalRowIdx = summary.measures.length + 2;
  budgetRows.push([
    { value: text.totalLabel, style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    summary.measures.length > 0
      ? { formula: `ROUND(SUM(G2:G${totalRowIdx - 1}),${decAmt})`, value: summary.safetyPem, style: 'totalMoney' }
      : { value: 0, style: 'totalMoney' },
    { value: '', style: 'total' },
    { value: '', style: 'total' }
  ]);

  const riskRows: XlsxCellInput[][] = summary.riskMatrix.map((r) => [
    { value: text.risks[r.risk] },
    { value: r.measureCodes.join(', ') },
    { value: r.standards.join(' · ') }
  ]);

  const sheets: XlsxWriteSheet[] = [
    {
      name: text.sheetSummary.slice(0, 31),
      headers: [meta.studyType === 'ess' ? text.docTitleEss : text.docTitleEbss, '', '', ''],
      rows: summaryRows,
      colWidths: [34, 24, 18, 12],
      freezeRow: 1
    },
    {
      name: text.sheetBudget.slice(0, 31),
      headers: [
        text.colCode,
        text.colCategory,
        text.colTitle,
        text.colUnit,
        text.colQty,
        text.colPrice,
        text.colAmount,
        text.colStandard,
        text.colNotes
      ],
      rows: budgetRows,
      colWidths: [14, 26, 44, 8, 12, 14, 16, 22, 42],
      freezeRow: 1
    },
    {
      name: text.sheetRisks.slice(0, 31),
      headers: [text.colRisk, text.colMeasures, text.colStandard],
      rows: riskRows,
      colWidths: [38, 28, 30],
      freezeRow: 1
    }
  ];

  return writeXlsxWorkbook(sheets);
}
