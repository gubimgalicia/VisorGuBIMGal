/**
 * Operation & Maintenance Manual (Manual de uso y mantenimiento — C6) with preventive plan linked to BIM elements.
 * Evaluates multi-year schedule and lifecycle costs with `roundTo`, links tasks to budget items and 3D `#GUID`s,
 * generates orientative CTE/RITE/REBT/RIPCI plans, and exports PDF/Excel/HTML/Markdown manuals.
 */

import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import { extraOf, extraTable, type ExtraRow } from './budgetExtras';
import { findItem, searchable, titleOf } from './budgetRows';
import { addMonths } from './cashFlow';
import { leavesOf } from './costLinks';
import {
  defaultMaintenanceManualMeta,
  MAINTENANCE_MANUAL_KEY,
  MAINTENANCE_SYSTEMS,
  type MaintenanceManualMeta,
  type MaintenanceRole,
  type MaintenanceSystem,
  type MaintenanceTask
} from './maintenanceData';
import { roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import type { Budget, BudgetItem } from './types';

export interface MaintenanceOccurrence {
  yearIndex: number;
  /** ISO date YYYY-MM-DD when `handoverDate` is set, otherwise empty. */
  date: string;
  taskKey: string;
  taskCode: string;
  taskTitle: string;
  system: MaintenanceSystem;
  responsible: MaintenanceRole;
  cost: number;
}

export interface MaintenanceTaskEval {
  key: string;
  task: MaintenanceTask;
  /** Combined explicit GUIDs + live GUIDs from linked budget items' measurement lines. */
  resolvedGuids: readonly string[];
  linkedItemLabels: readonly string[];
  occurrencesInHorizon: number;
  horizonCost: number;
  annualAvgCost: number;
}

export interface MaintenanceSystemSummary {
  system: MaintenanceSystem;
  taskCount: number;
  elementCount: number;
  horizonCost: number;
  annualAvgCost: number;
}

export interface MaintenanceYearRow {
  yearIndex: number;
  calendarYear: number | null;
  operationCount: number;
  totalCost: number;
  taskCodes: readonly string[];
}

export interface MaintenanceSummary {
  meta: MaintenanceManualMeta;
  tasks: readonly MaintenanceTaskEval[];
  bySystem: readonly MaintenanceSystemSummary[];
  byYear: readonly MaintenanceYearRow[];
  totalHorizonCost: number;
  annualAvgCost: number;
  workPem: number;
  annualShareOfPemPct: number;
  /** All deduplicated BIM element GUIDs covered by the maintenance plan. */
  coveredGuids: readonly string[];
  /** Total deduplicated BIM element GUIDs present across the budget's measurement lines. */
  budgetGuidsCount: number;
  coveredBudgetGuidsCount: number;
  hasEstimated: boolean;
}

export interface MaintenanceLocaleText {
  docTitle: string;
  secIntro: string;
  secRules: string;
  secPlan: string;
  secCalendar: string;
  secEmergency: string;
  labelBuilding: string;
  labelAddress: string;
  labelUse: string;
  labelAuthor: string;
  labelHandover: string;
  labelHorizon: string;
  labelAnnualCost: string;
  labelHorizonCost: string;
  labelCoverage: string;
  colCode: string;
  colSystem: string;
  colTitle: string;
  colFrequency: string;
  colResponsible: string;
  colElements: string;
  colUnitCost: string;
  colHorizonCost: string;
  colStandard: string;
  colInstructions: string;
  colYear: string;
  colOperations: string;
  colTasks: string;
  totalLabel: string;
  estimatedNote: string;
  everyMonths: string;
  yearPrefix: string;
  sheetSummary: string;
  sheetPlan: string;
  sheetCalendar: string;
  defaultGeneralUse: string;
  defaultEmergency: string;
  systems: Record<MaintenanceSystem, string>;
  roles: Record<MaintenanceRole, string>;
}

const LOCALE_TEXT: Record<'es' | 'gl' | 'en', MaintenanceLocaleText> = {
  es: {
    docTitle: 'Manual de Uso y Mantenimiento del Edificio',
    secIntro: '1. Identificación del edificio y parámetros del plan',
    secRules: '2. Instrucciones generales de uso y conservación',
    secPlan: '3. Plan de mantenimiento preventivo enlazado al modelo BIM',
    secCalendar: '4. Calendario plurianual de operaciones y costes',
    secEmergency: '5. Actuación en caso de emergencia o avería grave',
    labelBuilding: 'Edificio / Obra',
    labelAddress: 'Dirección / Emplazamiento',
    labelUse: 'Uso característico',
    labelAuthor: 'Autor del manual',
    labelHandover: 'Fecha de entrega / puesta en servicio',
    labelHorizon: 'Horizonte del plan (años)',
    labelAnnualCost: 'Coste medio anual',
    labelHorizonCost: 'Coste total en horizonte',
    labelCoverage: 'Elementos 3D cubiertos',
    colCode: 'Código',
    colSystem: 'Sistema',
    colTitle: 'Operación de mantenimiento',
    colFrequency: 'Periodicidad',
    colResponsible: 'Responsable',
    colElements: 'Elem. 3D',
    colUnitCost: 'Coste/op.',
    colHorizonCost: 'Coste horizonte',
    colStandard: 'Normativa',
    colInstructions: 'Instrucciones de uso y mantenimiento',
    colYear: 'Año',
    colOperations: 'Operaciones',
    colTasks: 'Tareas previstas',
    totalLabel: 'TOTAL PLAN DE MANTENIMIENTO',
    estimatedNote: 'Aviso: algunas operaciones proceden de una propuesta orientativa y deben adaptarse a los equipos y fabricantes finalmente instalados.',
    everyMonths: 'Cada {months} meses',
    yearPrefix: 'Año',
    sheetSummary: 'Resumen mantenimiento',
    sheetPlan: 'Plan mantenimiento',
    sheetCalendar: 'Calendario anual',
    defaultGeneralUse:
      'El edificio y sus instalaciones deben destinarse únicamente al uso previsto en proyecto. No se alterarán elementos estructurales, impermeabilizaciones ni sectorizaciones de incendios sin proyecto técnico y licencia. Conserve las garantías, certificados de instalación y el registro fechado de cada revisión.',
    defaultEmergency:
      'Ante fuga de agua, corte la llave general y avise al servicio técnico. Ante olor a gas o fallo eléctrico, corte el suministro, ventile sin accionar interruptores y llame al 112. Ante incendio, active la alarma, evacúe ordenadamente sin usar ascensores y avise a los bomberos (112).',
    systems: {
      structure: 'Cimentación y estructura',
      envelope: 'Fachadas y carpintería exterior',
      roof: 'Cubiertas e impermeabilización',
      finishes: 'Particiones y acabados interiores',
      plumbing: 'Fontanería y saneamiento',
      electrical: 'Instalación eléctrica y alumbrado',
      hvac: 'Climatización, ventilación y ACS',
      fire: 'Protección contra incendios',
      accessibility: 'Ascensores y accesibilidad',
      other: 'Otros sistemas y urbanización'
    },
    roles: {
      user: 'Usuario / Propiedad',
      technician: 'Técnico competente',
      authorizedCompany: 'Empresa mantenedora autorizada'
    }
  },
  gl: {
    docTitle: 'Manual de Uso e Mantemento do Edificio',
    secIntro: '1. Identificación do edificio e parámetros do plan',
    secRules: '2. Instrucións xerais de uso e conservación',
    secPlan: '3. Plan de mantemento preventivo ligado ao modelo BIM',
    secCalendar: '4. Calendario plurianual de operacións e custos',
    secEmergency: '5. Actuación en caso de emerxencia ou avaría grave',
    labelBuilding: 'Edificio / Obra',
    labelAddress: 'Enderezo / Emprazamento',
    labelUse: 'Uso característico',
    labelAuthor: 'Autor do manual',
    labelHandover: 'Data de entrega / posta en servizo',
    labelHorizon: 'Horizonte do plan (anos)',
    labelAnnualCost: 'Custo medio anual',
    labelHorizonCost: 'Custo total no horizonte',
    labelCoverage: 'Elementos 3D cubertos',
    colCode: 'Código',
    colSystem: 'Sistema',
    colTitle: 'Operación de mantemento',
    colFrequency: 'Periodicidade',
    colResponsible: 'Responsable',
    colElements: 'Elem. 3D',
    colUnitCost: 'Custo/op.',
    colHorizonCost: 'Custo horizonte',
    colStandard: 'Normativa',
    colInstructions: 'Instrucións de uso e mantemento',
    colYear: 'Ano',
    colOperations: 'Operacións',
    colTasks: 'Tarefas previstas',
    totalLabel: 'TOTAL PLAN DE MANTEMENTO',
    estimatedNote: 'Aviso: algunhas operacións proceden dunha proposta orientativa e deben adaptarse aos equipos e fabricantes finalmente instalados.',
    everyMonths: 'Cada {months} meses',
    yearPrefix: 'Ano',
    sheetSummary: 'Resumo mantemento',
    sheetPlan: 'Plan mantemento',
    sheetCalendar: 'Calendario anual',
    defaultGeneralUse:
      'O edificio e as súas instalacións deben destinarse unicamente ao uso previsto en proxecto. Non se alterarán elementos estruturais, impermeabilizacións nin sectorizacións de incendios sen proxecto técnico e licenza. Conserve as garantías, certificados de instalación e o rexistro datado de cada revisión.',
    defaultEmergency:
      'Ante fuga de auga, corte a chave xeral e avise ao servizo técnico. Ante cheiro a gas ou fallo eléctrico, corte a subministración, ventile sen accionar interruptores e chame ao 112. Ante incendio, active a alarma, evacúe ordenadamente sen usar ascensores e avise aos bombeiros (112).',
    systems: {
      structure: 'Cimentación e estrutura',
      envelope: 'Fachadas e carpintaría exterior',
      roof: 'Cubertas e impermeabilización',
      finishes: 'Particións e acabados interiores',
      plumbing: 'Fontanaría e saneamento',
      electrical: 'Instalación eléctrica e iluminación',
      hvac: 'Climatización, ventilación e AQS',
      fire: 'Protección contra incendios',
      accessibility: 'Ascensores e accesibilidade',
      other: 'Outros sistemas e urbanización'
    },
    roles: {
      user: 'Usuario / Propiedade',
      technician: 'Técnico competente',
      authorizedCompany: 'Empresa mantedora autorizada'
    }
  },
  en: {
    docTitle: 'Building Operation & Maintenance Manual',
    secIntro: '1. Building identification and plan parameters',
    secRules: '2. General use and conservation instructions',
    secPlan: '3. Preventive maintenance plan linked to BIM elements',
    secCalendar: '4. Multi-year operations and lifecycle cost calendar',
    secEmergency: '5. Emergency and critical fault procedures',
    labelBuilding: 'Building / Project',
    labelAddress: 'Address / Location',
    labelUse: 'Building use',
    labelAuthor: 'Manual author',
    labelHandover: 'Handover / commissioning date',
    labelHorizon: 'Planning horizon (years)',
    labelAnnualCost: 'Average annual cost',
    labelHorizonCost: 'Total horizon cost',
    labelCoverage: 'Linked 3D elements',
    colCode: 'Code',
    colSystem: 'System',
    colTitle: 'Maintenance operation',
    colFrequency: 'Interval',
    colResponsible: 'Responsible',
    colElements: '3D Elem.',
    colUnitCost: 'Cost/op.',
    colHorizonCost: 'Horizon cost',
    colStandard: 'Standard',
    colInstructions: 'Operation & maintenance instructions',
    colYear: 'Year',
    colOperations: 'Operations',
    colTasks: 'Scheduled tasks',
    totalLabel: 'TOTAL MAINTENANCE PLAN',
    estimatedNote: 'Notice: some operations come from an orientative proposal and should be adapted to the installed equipment and manufacturer manuals.',
    everyMonths: 'Every {months} months',
    yearPrefix: 'Year',
    sheetSummary: 'Maintenance summary',
    sheetPlan: 'Maintenance plan',
    sheetCalendar: 'Annual calendar',
    defaultGeneralUse:
      'Use the building and its technical systems strictly for their intended design purpose. Do not modify structural members, waterproofing membranes or fire compartments without technical design approval. Retain warranties, commissioning certificates and dated inspection logs.',
    defaultEmergency:
      'In case of water leak, close the main shut-off valve and call maintenance. If gas odour or electrical fault occurs, isolate supply, ventilate without switching electrical devices and call 112. In case of fire, trigger alarm, evacuate without using lifts and call emergency services (112).',
    systems: {
      structure: 'Foundations & structure',
      envelope: 'Facades & exterior glazing',
      roof: 'Roofs & waterproofing',
      finishes: 'Partitions & interior finishes',
      plumbing: 'Plumbing & drainage',
      electrical: 'Electrical & lighting',
      hvac: 'HVAC, ventilation & DHW',
      fire: 'Fire protection systems',
      accessibility: 'Lifts & accessibility',
      other: 'Other systems & site works'
    },
    roles: {
      user: 'Owner / Occupant',
      technician: 'Qualified technician',
      authorizedCompany: 'Licensed maintenance contractor'
    }
  }
};

export function maintenanceLocaleFor(locale: string): MaintenanceLocaleText {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return LOCALE_TEXT.gl;
  if (norm.startsWith('en')) return LOCALE_TEXT.en;
  return LOCALE_TEXT.es;
}

export function maintenanceMetaOf(budget: Pick<Budget, 'extras' | 'header' | 'root' | 'concepts'>): MaintenanceManualMeta {
  const stored = extraOf(budget, 'maintenanceManual', MAINTENANCE_MANUAL_KEY);
  if (stored) return stored;
  const base = defaultMaintenanceManualMeta();
  return {
    ...base,
    buildingName: budget.header.title || titleOf(budget, budget.root.concept) || ''
  };
}

export function maintenanceTasksOf(budget: Pick<Budget, 'extras'>): Array<[key: string, task: MaintenanceTask]> {
  const table = extraTable(budget, 'maintenance');
  return Object.entries(table).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
}

export function nextMaintenanceKey(budget: Pick<Budget, 'extras'>): string {
  const table = extraTable(budget, 'maintenance');
  for (let i = 1; ; i++) {
    const key = `mt${i}`;
    if (!Object.hasOwn(table, key)) return key;
  }
}

export function nextMaintenanceCode(budget: Pick<Budget, 'extras'>): string {
  const used = new Set(Object.values(extraTable(budget, 'maintenance')).map((m) => m.code.toUpperCase()));
  for (let i = 1; ; i++) {
    const code = `MNT-${String(i).padStart(2, '0')}`;
    if (!used.has(code)) return code;
  }
}

function guidsOfBudgetItem(item: BudgetItem): string[] {
  const out = new Set<string>();
  const visit = (node: BudgetItem) => {
    for (const line of node.lines) {
      for (const g of line.guids) {
        if (g.trim()) out.add(g.trim());
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(item);
  return [...out];
}

/** Evaluates the Operation & Maintenance Plan across the configured horizon, including BIM element coverage. */
export function evaluateMaintenancePlan(read: Pick<ReadBudget, 'budget' | 'amounts'>): MaintenanceSummary {
  const { budget, amounts } = read;
  const meta = maintenanceMetaOf(budget);
  const entries = maintenanceTasksOf(budget);
  const dec = budget.decimals.amount;
  const horizon = Math.max(1, meta.horizonYears);
  const horizonMonths = horizon * 12;

  const budgetGuids = new Set<string>();
  for (const leaf of leavesOf(budget.root)) {
    for (const line of leaf.lines) {
      for (const g of line.guids) if (g.trim()) budgetGuids.add(g.trim());
    }
  }

  const baseYear = /^\d{4}-\d{2}-\d{2}$/.test(meta.handoverDate) ? Number(meta.handoverDate.slice(0, 4)) : null;
  const yearBuckets = new Map<number, { count: number; cost: number; codes: Set<string> }>();
  for (let y = 1; y <= horizon; y++) yearBuckets.set(y, { count: 0, cost: 0, codes: new Set() });

  const sysBuckets = new Map<MaintenanceSystem, { count: number; guids: Set<string>; cost: number }>();
  for (const sys of MAINTENANCE_SYSTEMS) sysBuckets.set(sys, { count: 0, guids: new Set(), cost: 0 });

  const coveredAll = new Set<string>();
  const tasks: MaintenanceTaskEval[] = [];
  let totalHorizonRaw = 0;
  let hasEstimated = false;

  for (const [key, task] of entries) {
    if (task.estimated) hasEstimated = true;
    const guidSet = new Set<string>(task.guids);
    const linkedItemLabels: string[] = [];
    for (const itemId of task.itemIds) {
      const found = findItem(budget.root, itemId);
      if (!found) continue;
      linkedItemLabels.push(`${found.code} ${titleOf(budget, found.concept)}`.trim());
      for (const g of guidsOfBudgetItem(found)) guidSet.add(g);
    }
    const resolvedGuids = [...guidSet];
    for (const g of resolvedGuids) coveredAll.add(g);

    // Compute occurrences inside [1..horizonMonths]
    let occCount = 0;
    const startMonth = task.firstDueYear === 0 ? Math.min(task.frequencyMonths, 12) : task.firstDueYear * 12;
    const step = Math.max(1, task.frequencyMonths);
    const occCost = roundTo(task.unitCost, dec);
    for (let m = startMonth; m <= horizonMonths; m += step) {
      const yearIndex = Math.min(horizon, Math.max(1, Math.ceil(m / 12)));
      occCount++;
      const yb = yearBuckets.get(yearIndex)!;
      yb.count++;
      yb.cost = roundTo(yb.cost + occCost, dec);
      if (task.code) yb.codes.add(task.code);
      if (meta.handoverDate) {
        // Touch addMonths so date validation stays consistent with cashFlow utility
        addMonths(meta.handoverDate, m);
      }
    }

    const horizonCost = roundTo(occCount * occCost, dec);
    const annualAvgCost = roundTo(horizonCost / horizon, dec);
    totalHorizonRaw += horizonCost;

    tasks.push({
      key,
      task,
      resolvedGuids,
      linkedItemLabels,
      occurrencesInHorizon: occCount,
      horizonCost,
      annualAvgCost
    });

    const sb = sysBuckets.get(task.system)!;
    sb.count++;
    sb.cost = roundTo(sb.cost + horizonCost, dec);
    for (const g of resolvedGuids) sb.guids.add(g);
  }

  const totalHorizonCost = roundTo(totalHorizonRaw, dec);
  const annualAvgCost = roundTo(totalHorizonCost / horizon, dec);
  const workPem = amounts.pem;
  const annualShareOfPemPct = workPem > 0 ? roundTo((annualAvgCost / workPem) * 100, 2) : 0;

  const bySystem: MaintenanceSystemSummary[] = MAINTENANCE_SYSTEMS.map((system) => {
    const sb = sysBuckets.get(system)!;
    return {
      system,
      taskCount: sb.count,
      elementCount: sb.guids.size,
      horizonCost: sb.cost,
      annualAvgCost: roundTo(sb.cost / horizon, dec)
    };
  });

  const byYear: MaintenanceYearRow[] = [];
  for (let y = 1; y <= horizon; y++) {
    const yb = yearBuckets.get(y)!;
    byYear.push({
      yearIndex: y,
      calendarYear: baseYear !== null ? baseYear + y : null,
      operationCount: yb.count,
      totalCost: yb.cost,
      taskCodes: [...yb.codes]
    });
  }

  let coveredBudgetGuidsCount = 0;
  for (const g of budgetGuids) if (coveredAll.has(g)) coveredBudgetGuidsCount++;

  return {
    meta,
    tasks,
    bySystem,
    byYear,
    totalHorizonCost,
    annualAvgCost,
    workPem,
    annualShareOfPemPct,
    coveredGuids: [...coveredAll],
    budgetGuidsCount: budgetGuids.size,
    coveredBudgetGuidsCount,
    hasEstimated
  };
}

interface MaintenanceTemplate {
  suffix: string;
  system: MaintenanceSystem;
  frequencyMonths: number;
  firstDueYear: number;
  responsible: MaintenanceRole;
  unitCost: number;
  serviceLifeYears: number;
  standard: string;
  match?: RegExp;
  titles: Record<'es' | 'gl' | 'en', string>;
  instructions: Record<'es' | 'gl' | 'en', string>;
}

const MAINTENANCE_TEMPLATES: readonly MaintenanceTemplate[] = [
  {
    suffix: 'EST',
    system: 'structure',
    frequencyMonths: 60,
    firstDueYear: 5,
    responsible: 'technician',
    unitCost: 450,
    serviceLifeYears: 50,
    standard: 'Código Estructural · CTE DB-SE',
    match: /(hormigon|estructura|pilar|forjado|ciment|acero|structure|slab|column|foundation|concrete)/i,
    titles: {
      es: 'Inspección visual de estructura, fisuras, flechas y corrosión de armaduras',
      gl: 'Inspección visual de estrutura, fisuras, frechas e corrosión de armaduras',
      en: 'Visual structural inspection for cracks, deflection and reinforcement corrosion'
    },
    instructions: {
      es: 'Comprobar aparición de fisuras activas, humedades en pilares o forjados y estado de apoyos. No abrir huecos ni sobrecargar sin cálculo.',
      gl: 'Comprobar aparición de fisuras activas, humidades en piares ou forxados e estado de apoios. Non abrir ocos nin sobrecargar sen cálculo.',
      en: 'Inspect for active cracking, dampness on columns/slabs and bearing conditions. Do not cut openings or overload without engineering review.'
    }
  },
  {
    suffix: 'CUB',
    system: 'roof',
    frequencyMonths: 12,
    firstDueYear: 1,
    responsible: 'user',
    unitCost: 220,
    serviceLifeYears: 20,
    standard: 'CTE DB-HS 1',
    match: /(cubierta|impermeab|tejado|sumidero|canal|roof|waterproof|gutter)/i,
    titles: {
      es: 'Limpieza de cubierta, canalones y sumideros y revisión de impermeabilización',
      gl: 'Limpeza de cuberta, canlóns e sumidoiros e revisión da impermeabilización',
      en: 'Roof, gutter and drain cleaning and waterproofing membrane inspection'
    },
    instructions: {
      es: 'Retirar hojas y sedimentos antes de la época de lluvias; revisar remates perimetrales, juntas y ausencia de encharcamientos.',
      gl: 'Retirar follas e sedimentos antes da época de choivas; revisar remates perimetrais, xuntas e ausencia de encharcamentos.',
      en: 'Clear leaves and debris before rainy season; inspect flashings, joints and ensure free drainage without ponding.'
    }
  },
  {
    suffix: 'FAC',
    system: 'envelope',
    frequencyMonths: 36,
    firstDueYear: 3,
    responsible: 'technician',
    unitCost: 380,
    serviceLifeYears: 30,
    standard: 'CTE DB-HS 1 · CTE DB-HE',
    match: /(fachada|carpinter|ventana|vidrio|revestimiento|muro|facade|window|wall|cladding|glazing)/i,
    titles: {
      es: 'Revisión de fachadas, sellados de carpintería exterior y juntas de dilatación',
      gl: 'Revisión de fachadas, selados de carpintaría exterior e xuntas de dilatación',
      en: 'Facade inspection, exterior window sealants and expansion joints check'
    },
    instructions: {
      es: 'Verificar estanqueidad de juntas, herrajes de carpintería, desprendimientos de revestimientos y desagües de vierteaguas.',
      gl: 'Verificar estanqueidade de xuntas, ferraxes de carpintaría, desprendementos de revestimentos e desaugadoiros de peitorís.',
      en: 'Check sealant tightness, window hardware, cladding adhesion and sill weep holes.'
    }
  },
  {
    suffix: 'FON',
    system: 'plumbing',
    frequencyMonths: 12,
    firstDueYear: 1,
    responsible: 'user',
    unitCost: 180,
    serviceLifeYears: 25,
    standard: 'CTE DB-HS 4 · CTE DB-HS 5',
    match: /(fontaner|saneam|tuber|bajante|arqueta|sanitario|plumb|pipe|drain|sanitary)/i,
    titles: {
      es: 'Revisión de llaves de corte, arquetas de saneamiento y estanqueidad de tuberías',
      gl: 'Revisión de chaves de corte, arquetas de saneamento e estanqueidade de tubaxes',
      en: 'Shut-off valves, drainage manholes and piping tightness inspection'
    },
    instructions: {
      es: 'Accionar llaves de corte semestralmente para evitar agarrotamiento; limpiar sifones y arquetas registrables.',
      gl: 'Accionar chaves de corte semestralmente para evitar agarrotamento; limpar sifóns e arquetas rexistrables.',
      en: 'Operate shut-off valves every 6 months to prevent seizing; clean traps and inspection chambers.'
    }
  },
  {
    suffix: 'ELE',
    system: 'electrical',
    frequencyMonths: 12,
    firstDueYear: 1,
    responsible: 'authorizedCompany',
    unitCost: 240,
    serviceLifeYears: 25,
    standard: 'REBT RD 842/2002',
    match: /(electr|cuadro|alumbrado|ilumin|cable|puesta a tierra|lighting|power|panel)/i,
    titles: {
      es: 'Comprobación de cuadro eléctrico, diferenciales y resistencia de puesta a tierra',
      gl: 'Comprobación de cadro eléctrico, diferenciais e resistencia de posta a terra',
      en: 'Electrical switchboard, RCD trip test and earthing resistance check'
    },
    instructions: {
      es: 'Pulsar el botón de prueba de interruptores diferenciales mensualmente; medición anual de puesta a tierra en época seca.',
      gl: 'Premer o botón de proba dos interruptores diferenciais mensualmente; medición anual de posta a terra en época seca.',
      en: 'Press RCD test button monthly; perform annual earthing resistance test during dry season.'
    }
  },
  {
    suffix: 'CLI',
    system: 'hvac',
    frequencyMonths: 12,
    firstDueYear: 1,
    responsible: 'authorizedCompany',
    unitCost: 320,
    serviceLifeYears: 15,
    standard: 'RITE RD 1027/2007',
    match: /(clima|calefac|ventil|bomba de calor|aeroterm|caldera|hvac|heating|cooling|ventilation)/i,
    titles: {
      es: 'Mantenimiento preventivo anual de equipos de climatización, ventilación y ACS',
      gl: 'Mantemento preventivo anual de equipos de climatización, ventilación e AQS',
      en: 'Annual preventive service of HVAC, ventilation and domestic hot water systems'
    },
    instructions: {
      es: 'Limpieza de filtros, comprobación de presiones, eficiencia térmica y registro en libro de mantenimiento RITE.',
      gl: 'Limpeza de filtros, comprobación de presións, eficiencia térmica e rexistro no libro de mantemento RITE.',
      en: 'Clean filters, check pressures and thermal efficiency, and log service in HVAC maintenance record.'
    }
  },
  {
    suffix: 'PCI',
    system: 'fire',
    frequencyMonths: 12,
    firstDueYear: 1,
    responsible: 'authorizedCompany',
    unitCost: 260,
    serviceLifeYears: 20,
    standard: 'RIPCI RD 513/2017 · CTE DB-SI',
    titles: {
      es: 'Revisión anual de equipos de protección contra incendios, extintores y alumbrado de emergencia',
      gl: 'Revisión anual de equipos de protección contra incendios, extintores e iluminación de emerxencia',
      en: 'Annual inspection of fire protection equipment, extinguishers and emergency lighting'
    },
    instructions: {
      es: 'Mantener despejados recorridos de evacuación y equipos PCI; retimbrado quinquenal de extintores por empresa habilitada.',
      gl: 'Manter despexados percorridos de evacuación e equipos PCI; retimbrado quinquenal de extintores por empresa habilitada.',
      en: 'Keep escape routes and fire equipment unobstructed; 5-year pressure re-testing by licensed contractor.'
    }
  }
];

/**
 * Generates an orientative Operation & Maintenance Plan linked to matching budget items and their 3D `#GUID`s.
 * Idempotent: never duplicates or overwrites existing maintenance tasks.
 */
export function suggestMaintenancePlan(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string
): { rows: ExtraRow[]; created: number } {
  const norm = (locale || 'es').trim().toLowerCase();
  const lang: 'es' | 'gl' | 'en' = norm.startsWith('gl') ? 'gl' : norm.startsWith('en') ? 'en' : 'es';
  const leaves = leavesOf(read.budget.root).filter((it) => !read.amounts.percentItems.has(it.id));
  const existing = extraTable(read.budget, 'maintenance');
  const existingCodes = new Set(Object.values(existing).map((t) => t.code.toUpperCase()));

  const rows: ExtraRow[] = [];
  let idx = 1;
  const allocKey = (): string => {
    while (Object.hasOwn(existing, `mt${idx}`)) idx++;
    return `mt${idx++}`;
  };

  let created = 0;
  for (const tpl of MAINTENANCE_TEMPLATES) {
    const code = `MNT-${tpl.suffix}`;
    if (existingCodes.has(code.toUpperCase())) continue;

    const matchedIds: string[] = [];
    const matchedGuids = new Set<string>();
    if (tpl.match) {
      for (const leaf of leaves) {
        const hay = searchable(`${leaf.code} ${titleOf(read.budget, leaf.concept)}`);
        if (tpl.match.test(hay)) {
          matchedIds.push(leaf.id);
          for (const g of guidsOfBudgetItem(leaf)) matchedGuids.add(g);
        }
      }
      if (matchedIds.length === 0 && leaves.length > 0) continue;
    }

    const task: MaintenanceTask = {
      code,
      title: tpl.titles[lang],
      system: tpl.system,
      frequencyMonths: tpl.frequencyMonths,
      firstDueYear: tpl.firstDueYear,
      responsible: tpl.responsible,
      unitCost: tpl.unitCost,
      serviceLifeYears: tpl.serviceLifeYears,
      itemIds: matchedIds.slice(0, 20),
      guids: [...matchedGuids],
      instructions: tpl.instructions[lang],
      standard: tpl.standard,
      estimated: true
    };
    rows.push(['maintenance', allocKey(), task]);
    existingCodes.add(code.toUpperCase());
    created++;
  }

  if (!extraOf(read.budget, 'maintenanceManual', MAINTENANCE_MANUAL_KEY)) {
    const base = maintenanceMetaOf(read.budget);
    rows.push([
      'maintenanceManual',
      MAINTENANCE_MANUAL_KEY,
      {
        ...base,
        generalUseRules: base.generalUseRules || LOCALE_TEXT[lang].defaultGeneralUse,
        emergencyInstructions: base.emergencyInstructions || LOCALE_TEXT[lang].defaultEmergency
      }
    ]);
  }

  return { rows, created };
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function fmtNum(value: number, decimals: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale || 'es-ES', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(value);
  } catch {
    return value.toFixed(decimals);
  }
}

/** Printable HTML Building Operation & Maintenance Manual. */
export function maintenanceManualToHtml(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string,
  projectName?: string
): string {
  const summary = evaluateMaintenancePlan(read);
  const text = maintenanceLocaleFor(locale);
  const { meta } = summary;
  const cur = read.budget.currency || 'EUR';
  const dec = read.budget.decimals.amount;
  const building = meta.buildingName || projectName || read.budget.header.title || '-';

  const taskRows = summary.tasks
    .map(
      (row) => `<tr>
        <td>${escapeHtml(row.task.code)}</td>
        <td>${escapeHtml(text.systems[row.task.system])}</td>
        <td><strong>${escapeHtml(row.task.title)}</strong>${row.task.instructions ? `<br><small>${escapeHtml(row.task.instructions)}</small>` : ''}</td>
        <td>${escapeHtml(text.everyMonths.replace('{months}', String(row.task.frequencyMonths)))}</td>
        <td>${escapeHtml(text.roles[row.task.responsible])}</td>
        <td class="num">${row.resolvedGuids.length}</td>
        <td class="num">${escapeHtml(fmtNum(row.task.unitCost, dec, locale))} ${escapeHtml(cur)}</td>
        <td class="num">${escapeHtml(fmtNum(row.horizonCost, dec, locale))} ${escapeHtml(cur)}</td>
      </tr>`
    )
    .join('');

  const yearRows = summary.byYear
    .map(
      (y) => `<tr>
        <td>${escapeHtml(text.yearPrefix)} ${y.yearIndex}${y.calendarYear ? ` (${y.calendarYear})` : ''}</td>
        <td class="num">${y.operationCount}</td>
        <td>${escapeHtml(y.taskCodes.join(', ') || '-')}</td>
        <td class="num">${escapeHtml(fmtNum(y.totalCost, dec, locale))} ${escapeHtml(cur)}</td>
      </tr>`
    )
    .join('');

  const generalUse = meta.generalUseRules.trim() || text.defaultGeneralUse;
  const emergency = meta.emergencyInstructions.trim() || text.defaultEmergency;

  return `<!doctype html>
<html lang="${escapeHtml((locale || 'es').slice(0, 2))}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(text.docTitle)} — ${escapeHtml(building)}</title>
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
  <h1>${escapeHtml(text.docTitle)}</h1>
  ${summary.hasEstimated ? `<div class="note">${escapeHtml(text.estimatedNote)}</div>` : ''}
  <h2>${escapeHtml(text.secIntro)}</h2>
  <div class="meta">
    <div><strong>${escapeHtml(text.labelBuilding)}:</strong> ${escapeHtml(building)}</div>
    <div><strong>${escapeHtml(text.labelAddress)}:</strong> ${escapeHtml(meta.address || '-')}</div>
    <div><strong>${escapeHtml(text.labelUse)}:</strong> ${escapeHtml(meta.useType || '-')}</div>
    <div><strong>${escapeHtml(text.labelAuthor)}:</strong> ${escapeHtml(meta.author || '-')}</div>
    <div><strong>${escapeHtml(text.labelHandover)}:</strong> ${escapeHtml(meta.handoverDate || '-')}</div>
    <div><strong>${escapeHtml(text.labelHorizon)}:</strong> ${meta.horizonYears}</div>
    <div><strong>${escapeHtml(text.labelAnnualCost)}:</strong> ${escapeHtml(fmtNum(summary.annualAvgCost, dec, locale))} ${escapeHtml(cur)} (${escapeHtml(fmtNum(summary.annualShareOfPemPct, 2, locale))} % PEM)</div>
    <div><strong>${escapeHtml(text.labelCoverage)}:</strong> ${summary.coveredGuids.length}</div>
  </div>

  <h2>${escapeHtml(text.secRules)}</h2>
  <p>${escapeHtml(generalUse).replaceAll('\n', '<br>')}</p>

  <h2>${escapeHtml(text.secPlan)}</h2>
  <table>
    <thead>
      <tr>
        <th>${escapeHtml(text.colCode)}</th>
        <th>${escapeHtml(text.colSystem)}</th>
        <th>${escapeHtml(text.colTitle)}</th>
        <th>${escapeHtml(text.colFrequency)}</th>
        <th>${escapeHtml(text.colResponsible)}</th>
        <th class="num">${escapeHtml(text.colElements)}</th>
        <th class="num">${escapeHtml(text.colUnitCost)}</th>
        <th class="num">${escapeHtml(text.colHorizonCost)}</th>
      </tr>
    </thead>
    <tbody>
      ${taskRows || `<tr><td colspan="8">-</td></tr>`}
      <tr class="total">
        <td colspan="7">${escapeHtml(text.totalLabel)} (${meta.horizonYears})</td>
        <td class="num">${escapeHtml(fmtNum(summary.totalHorizonCost, dec, locale))} ${escapeHtml(cur)}</td>
      </tr>
    </tbody>
  </table>

  <h2>${escapeHtml(text.secCalendar)}</h2>
  <table>
    <thead>
      <tr>
        <th>${escapeHtml(text.colYear)}</th>
        <th class="num">${escapeHtml(text.colOperations)}</th>
        <th>${escapeHtml(text.colTasks)}</th>
        <th class="num">${escapeHtml(text.colHorizonCost)}</th>
      </tr>
    </thead>
    <tbody>${yearRows}</tbody>
  </table>

  <h2>${escapeHtml(text.secEmergency)}</h2>
  <p>${escapeHtml(emergency).replaceAll('\n', '<br>')}</p>
</body>
</html>`;
}

/** Markdown export of the Operation & Maintenance Manual. */
export function maintenanceManualToMarkdown(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string,
  projectName?: string
): string {
  const summary = evaluateMaintenancePlan(read);
  const text = maintenanceLocaleFor(locale);
  const { meta } = summary;
  const cur = read.budget.currency || 'EUR';
  const building = meta.buildingName || projectName || read.budget.header.title || '-';

  const lines: string[] = [`# ${text.docTitle}`, ''];
  if (summary.hasEstimated) lines.push(`> ${text.estimatedNote}`, '');
  lines.push(
    `## ${text.secIntro}`,
    `- **${text.labelBuilding}:** ${building}`,
    `- **${text.labelAddress}:** ${meta.address || '-'}`,
    `- **${text.labelUse}:** ${meta.useType || '-'}`,
    `- **${text.labelHandover}:** ${meta.handoverDate || '-'}`,
    `- **${text.labelHorizon}:** ${meta.horizonYears}`,
    `- **${text.labelAnnualCost}:** ${summary.annualAvgCost} ${cur} (${summary.annualShareOfPemPct} % PEM)`,
    `- **${text.labelCoverage}:** ${summary.coveredGuids.length}`,
    '',
    `## ${text.secRules}`,
    meta.generalUseRules.trim() || text.defaultGeneralUse,
    '',
    `## ${text.secPlan}`,
    `| ${text.colCode} | ${text.colSystem} | ${text.colTitle} | ${text.colFrequency} | ${text.colResponsible} | ${text.colElements} | ${text.colHorizonCost} |`,
    '|---|---|---|---|---|---:|---:|'
  );
  for (const row of summary.tasks) {
    lines.push(
      `| ${row.task.code} | ${text.systems[row.task.system]} | ${row.task.title} | ${text.everyMonths.replace('{months}', String(row.task.frequencyMonths))} | ${text.roles[row.task.responsible]} | ${row.resolvedGuids.length} | ${row.horizonCost} ${cur} |`
    );
  }
  lines.push(
    `| **${text.totalLabel}** | | | | | | **${summary.totalHorizonCost} ${cur}** |`,
    '',
    `## ${text.secEmergency}`,
    meta.emergencyInstructions.trim() || text.defaultEmergency
  );
  return lines.join('\n');
}

/** Standalone 3-sheet Excel `.xlsx` workbook for the Maintenance Manual with live formulas. */
export async function maintenanceManualToExcelBytes(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  locale: string,
  projectName?: string
): Promise<Uint8Array> {
  const summary = evaluateMaintenancePlan(read);
  const text = maintenanceLocaleFor(locale);
  const { meta } = summary;
  const dec = read.budget.decimals.amount;
  const building = meta.buildingName || projectName || read.budget.header.title || '-';

  const summaryRows: XlsxCellInput[][] = [
    [{ value: text.labelBuilding, style: 'header' }, { value: building }, '', ''],
    [{ value: text.labelAddress, style: 'header' }, { value: meta.address }, '', ''],
    [{ value: text.labelHandover, style: 'header' }, { value: meta.handoverDate }, '', ''],
    [{ value: text.labelHorizon, style: 'header' }, { value: meta.horizonYears, style: 'quantity' }, '', ''],
    [{ value: text.labelAnnualCost, style: 'header' }, { value: summary.annualAvgCost, style: 'money' }, '', ''],
    [{ value: text.labelHorizonCost, style: 'header' }, { value: summary.totalHorizonCost, style: 'totalMoney' }, '', ''],
    [{ value: text.labelCoverage, style: 'header' }, { value: summary.coveredGuids.length, style: 'quantity' }, '', ''],
    ['', '', '', ''],
    [
      { value: text.colSystem, style: 'header' },
      { value: text.colOperations, style: 'header' },
      { value: text.colElements, style: 'header' },
      { value: text.colHorizonCost, style: 'header' }
    ]
  ];
  for (const s of summary.bySystem) {
    if (s.taskCount === 0) continue;
    summaryRows.push([
      { value: text.systems[s.system] },
      { value: s.taskCount, style: 'quantity' },
      { value: s.elementCount, style: 'quantity' },
      { value: s.horizonCost, style: 'money' }
    ]);
  }

  const planRows: XlsxCellInput[][] = summary.tasks.map((row, idx) => {
    const rNum = idx + 2;
    return [
      row.task.code,
      text.systems[row.task.system],
      row.task.title,
      row.task.frequencyMonths,
      text.roles[row.task.responsible],
      { value: row.resolvedGuids.length, style: 'quantity' },
      { value: row.occurrencesInHorizon, style: 'quantity' },
      { value: row.task.unitCost, style: 'price' },
      { formula: `ROUND(G${rNum}*H${rNum},${dec})`, value: row.horizonCost, style: 'money' },
      row.task.standard
    ];
  });
  const totalIdx = summary.tasks.length + 2;
  planRows.push([
    { value: text.totalLabel, style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    { value: '', style: 'total' },
    summary.tasks.length > 0
      ? { formula: `ROUND(SUM(I2:I${totalIdx - 1}),${dec})`, value: summary.totalHorizonCost, style: 'totalMoney' }
      : { value: 0, style: 'totalMoney' },
    { value: '', style: 'total' }
  ]);

  const calendarRows: XlsxCellInput[][] = summary.byYear.map((y) => [
    `${text.yearPrefix} ${y.yearIndex}${y.calendarYear ? ` (${y.calendarYear})` : ''}`,
    { value: y.operationCount, style: 'quantity' },
    y.taskCodes.join(', '),
    { value: y.totalCost, style: 'money' }
  ]);

  const sheets: XlsxWriteSheet[] = [
    {
      name: text.sheetSummary.slice(0, 31),
      headers: [text.docTitle, '', '', ''],
      rows: summaryRows,
      colWidths: [34, 24, 14, 18],
      freezeRow: 1
    },
    {
      name: text.sheetPlan.slice(0, 31),
      headers: [
        text.colCode,
        text.colSystem,
        text.colTitle,
        text.colFrequency,
        text.colResponsible,
        text.colElements,
        text.colOperations,
        text.colUnitCost,
        text.colHorizonCost,
        text.colStandard
      ],
      rows: planRows,
      colWidths: [14, 26, 40, 12, 24, 10, 10, 14, 16, 22],
      freezeRow: 1
    },
    {
      name: text.sheetCalendar.slice(0, 31),
      headers: [text.colYear, text.colOperations, text.colTasks, text.colHorizonCost],
      rows: calendarRows,
      colWidths: [18, 12, 42, 16],
      freezeRow: 1
    }
  ];

  return writeXlsxWorkbook(sheets);
}
