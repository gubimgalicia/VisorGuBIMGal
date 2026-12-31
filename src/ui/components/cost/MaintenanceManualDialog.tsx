import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import { searchable, titleOf } from '../../../domain/cost/budgetRows';
import { leavesOf } from '../../../domain/cost/costLinks';
import {
  MAINTENANCE_MANUAL_KEY,
  MAINTENANCE_ROLES,
  MAINTENANCE_SYSTEMS,
  type MaintenanceManualMeta,
  type MaintenanceRole,
  type MaintenanceSystem,
  type MaintenanceTask
} from '../../../domain/cost/maintenanceData';
import {
  evaluateMaintenancePlan,
  maintenanceManualToExcelBytes,
  maintenanceManualToHtml,
  maintenanceManualToMarkdown,
  nextMaintenanceCode,
  nextMaintenanceKey,
  suggestMaintenancePlan,
  type MaintenanceTaskEval
} from '../../../domain/cost/maintenanceManual';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import { generateBudgetPdfInWorker } from '../../viewer/budgetReportRunner';
import { AlertTriangle, Download, Eye, FileSpreadsheet, Plus, Printer, Search, Settings2, Sparkles, Trash2, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import { formatEditable, formatMoney, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './MaintenanceManualDialog.module.css';

const ROW_PX = 28;

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'manual-mantenimiento';
}

/**
 * Interactive Building Operation & Maintenance Manual (C6) dialog:
 * preventive maintenance plan linked to budget items and 3D BIM `#GUID`s,
 * multi-year lifecycle cost calendar, 3D element highlighting and PDF/Excel/HTML/Markdown export.
 */
export const MaintenanceManualDialog: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;

  const [tab, setTab] = createSignal<'plan' | 'calendar' | 'docs'>('plan');
  const [query, setQuery] = createSignal('');
  const [sysFilter, setSysFilter] = createSignal<'all' | MaintenanceSystem>('all');
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Task editor draft
  const [codeDraft, setCodeDraft] = createSignal('');
  const [titleDraft, setTitleDraft] = createSignal('');
  const [sysDraft, setSysDraft] = createSignal<MaintenanceSystem>('roof');
  const [freqDraft, setFreqDraft] = createSignal('12');
  const [firstYearDraft, setFirstYearDraft] = createSignal('1');
  const [roleDraft, setRoleDraft] = createSignal<MaintenanceRole>('technician');
  const [costDraft, setCostDraft] = createSignal('0');
  const [lifeDraft, setLifeDraft] = createSignal('');
  const [itemDraft, setItemDraft] = createSignal('');
  const [guidsDraft, setGuidsDraft] = createSignal('');
  const [stdDraft, setStdDraft] = createSignal('');
  const [instrDraft, setInstrDraft] = createSignal('');

  // Manual metadata draft
  const [bldgDraft, setBldgDraft] = createSignal('');
  const [addrDraft, setAddrDraft] = createSignal('');
  const [useDraft, setUseDraft] = createSignal('');
  const [authorDraft, setAuthorDraft] = createSignal('');
  const [handoverDraft, setHandoverDraft] = createSignal('');
  const [horizonDraft, setHorizonDraft] = createSignal('10');
  const [rulesDraft, setRulesDraft] = createSignal('');
  const [emergDraft, setEmergDraft] = createSignal('');

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => {
      props.tools.showElements(null);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    });
    dialogRef?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  const summary = createMemo(() => evaluateMaintenancePlan(props.read));
  const budgetLeaves = createMemo(() =>
    leavesOf(props.read.budget.root).filter((it) => !props.read.amounts.percentItems.has(it.id))
  );

  const filteredTasks = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    const sf = sysFilter();
    return summary().tasks.filter((row) => {
      if (sf !== 'all' && row.task.system !== sf) return false;
      if (words.length === 0) return true;
      const hay = searchable(`${row.task.code} ${row.task.title} ${row.task.standard}`);
      return words.every((w) => hay.includes(w));
    });
  });

  const selectedTask = createMemo<MaintenanceTaskEval | null>(() => {
    const k = selectedKey();
    if (k) {
      const hit = summary().tasks.find((m) => m.key === k);
      if (hit) return hit;
    }
    return filteredTasks()[0] ?? null;
  });

  // Only when they change: any other edit would take away what is being written.
  const same = { equals: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b) };
  const savedMeta = createMemo(() => summary().meta, undefined, same);
  const savedTask = createMemo(() => ({ key: selectedTask()?.key, task: selectedTask()?.task }), undefined, same);

  createEffect(() => {
    const tk = savedTask().task;
    if (!tk) return;
    setCodeDraft(tk.code);
    setTitleDraft(tk.title);
    setSysDraft(tk.system);
    setFreqDraft(formatEditable(tk.frequencyMonths));
    setFirstYearDraft(formatEditable(tk.firstDueYear));
    setRoleDraft(tk.responsible);
    setCostDraft(formatEditable(tk.unitCost));
    setLifeDraft(tk.serviceLifeYears !== null ? formatEditable(tk.serviceLifeYears) : '');
    setItemDraft(tk.itemIds[0] ?? '');
    setGuidsDraft(tk.guids.join(', '));
    setStdDraft(tk.standard);
    setInstrDraft(tk.instructions);
  });

  createEffect(() => {
    const meta = savedMeta();
    setBldgDraft(meta.buildingName);
    setAddrDraft(meta.address);
    setUseDraft(meta.useType);
    setAuthorDraft(meta.author);
    setHandoverDraft(meta.handoverDate);
    setHorizonDraft(formatEditable(meta.horizonYears));
    setRulesDraft(meta.generalUseRules);
    setEmergDraft(meta.emergencyInstructions);
  });

  const applyRows = (rows: ExtraRow[], successText?: string) => {
    if (rows.length === 0) return;
    const refusal = props.store.edit({ do: 'extras', rows });
    if (refusal) {
      setNotice({ kind: 'error', text: t(`cost.edit.no.${refusal}` as 'cost.edit.no.notFound') });
    } else if (successText) {
      setNotice({ kind: 'info', text: successText });
    }
  };

  const handleSuggest = () => {
    const { rows, created } = suggestMaintenancePlan(props.read, getIntlLocale());
    if (rows.length === 0) {
      setNotice({ kind: 'info', text: t('costTools.maintenance.suggestNothing') });
      return;
    }
    applyRows(rows, t('costTools.maintenance.suggestDone', { count: created }));
  };

  const handleAddTask = () => {
    const key = nextMaintenanceKey(props.read.budget);
    const code = nextMaintenanceCode(props.read.budget);
    const task: MaintenanceTask = {
      code,
      title: t('costTools.maintenance.newTaskTitle'),
      system: 'other',
      frequencyMonths: 12,
      firstDueYear: 1,
      responsible: 'technician',
      unitCost: 0,
      serviceLifeYears: null,
      itemIds: [],
      guids: [],
      instructions: '',
      standard: 'CTE'
    };
    applyRows([['maintenance', key, task]]);
    setSelectedKey(key);
  };

  const handleSaveTask = () => {
    const sel = selectedTask();
    if (!sel) return;
    const title = titleDraft().trim();
    if (!title) {
      setNotice({ kind: 'error', text: t('costTools.maintenance.titleRequired') });
      return;
    }
    const locale = getIntlLocale();
    const freq = parseAmount(freqDraft(), locale);
    const firstYr = parseAmount(firstYearDraft(), locale);
    const cost = parseAmount(costDraft(), locale);
    const rawLife = lifeDraft().trim();
    const life = rawLife === '' ? null : parseAmount(rawLife, locale);
    if (
      freq === null ||
      freq < 1 ||
      freq > 600 ||
      firstYr === null ||
      firstYr < 0 ||
      firstYr > 100 ||
      cost === null ||
      cost < 0 ||
      (rawLife !== '' && (life === null || life < 1 || life > 200))
    ) {
      setNotice({ kind: 'error', text: t('costTools.maintenance.invalidNumber') });
      return;
    }
    const chosenItem = itemDraft().trim();
    const itemIds = chosenItem
      ? // The one that is shown is changed for another. The rest stay.
        [chosenItem, ...sel.task.itemIds.slice(1).filter((id) => id !== chosenItem)]
      : [];
    const guids = guidsDraft()
      .split(/[\s,;]+/)
      .map((g) => g.trim())
      .filter(Boolean);

    const updated: MaintenanceTask = {
      code: codeDraft().trim() || sel.task.code,
      title,
      system: sysDraft(),
      frequencyMonths: Math.round(freq),
      firstDueYear: Math.round(firstYr),
      responsible: roleDraft(),
      unitCost: cost,
      serviceLifeYears: life === null ? null : Math.round(life),
      itemIds,
      guids: [...new Set(guids)],
      instructions: instrDraft(),
      standard: stdDraft().trim()
    };
    applyRows([['maintenance', sel.key, updated]], t('costTools.maintenance.savedNotice'));
  };

  const handleDeleteTask = (key: string) => {
    applyRows([['maintenance', key, null]]);
    if (selectedKey() === key) setSelectedKey(null);
  };

  const handleSaveMeta = () => {
    const horizon = parseAmount(horizonDraft(), getIntlLocale());
    if (horizon === null || horizon < 1 || horizon > 100) {
      setNotice({ kind: 'error', text: t('costTools.maintenance.invalidNumber') });
      return;
    }
    const next: MaintenanceManualMeta = {
      buildingName: bldgDraft().trim(),
      address: addrDraft().trim(),
      useType: useDraft().trim(),
      author: authorDraft().trim(),
      handoverDate: handoverDraft().trim(),
      horizonYears: Math.round(horizon),
      generalUseRules: rulesDraft(),
      emergencyInstructions: emergDraft()
    };
    applyRows([['maintenanceManual', MAINTENANCE_MANUAL_KEY, next]], t('costTools.maintenance.metaSaved'));
  };

  const handleExportPdf = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      const { bytes } = await generateBudgetPdfInWorker(props.read.budget, props.read.amounts, {
        kind: 'maintenance',
        paper: 'A4',
        orientation: 'portrait',
        locale: getIntlLocale(),
        header: { project: bldgDraft().trim() || props.read.budget.header.title || props.budgetName },
        maintenanceSummary: summary()
      });
      const filename = `${sanitizeStem(props.budgetName)}-manual-mantenimiento.pdf`;
      const ok = await props.onSaveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.reports.pdfFilterName'),
        extensions: ['pdf']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.maintenance.exportedNotice', { filename }) });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportExcel = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      const bytes = await maintenanceManualToExcelBytes(props.read, getIntlLocale(), props.budgetName);
      const filename = `${sanitizeStem(props.budgetName)}-manual-mantenimiento.xlsx`;
      const ok = await props.onSaveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.reports.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.maintenance.exportedNotice', { filename }) });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportHtml = async () => {
    const html = maintenanceManualToHtml(props.read, getIntlLocale(), props.budgetName);
    const filename = `${sanitizeStem(props.budgetName)}-manual-mantenimiento.html`;
    const ok = await props.onSaveFile({
      defaultName: filename,
      content: new TextEncoder().encode(html),
      mimeType: 'text/html;charset=utf-8',
      filterName: t('costTools.specs.htmlFilterName'),
      extensions: ['html']
    });
    if (ok) setNotice({ kind: 'info', text: t('costTools.maintenance.exportedNotice', { filename }) });
  };

  const handleExportMd = async () => {
    const md = maintenanceManualToMarkdown(props.read, getIntlLocale(), props.budgetName);
    const filename = `${sanitizeStem(props.budgetName)}-manual-mantenimiento.md`;
    const ok = await props.onSaveFile({
      defaultName: filename,
      content: new TextEncoder().encode(md),
      mimeType: 'text/markdown;charset=utf-8',
      filterName: t('costTools.specs.mdFilterName'),
      extensions: ['md']
    });
    if (ok) setNotice({ kind: 'info', text: t('costTools.maintenance.exportedNotice', { filename }) });
  };

  const money = (v: number) => formatMoney(v, props.read.budget);

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.maintenance.dialogTitle')}
        data-testid="maintenance-dialog"
        tabIndex={-1}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Settings2 size={15} />
            <span>{t('costTools.maintenance.dialogTitle')}</span>
          </h2>
          <div class={styles.tabs} role="tablist" aria-label={t('costTools.maintenance.dialogTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'plan'}
              class={`btn btn-xs ${tab() === 'plan' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="maintenance-tab-plan"
              onClick={() => setTab('plan')}
            >
              {t('costTools.maintenance.tabPlan')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'calendar'}
              class={`btn btn-xs ${tab() === 'calendar' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="maintenance-tab-calendar"
              onClick={() => setTab('calendar')}
            >
              {t('costTools.maintenance.tabCalendar')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'docs'}
              class={`btn btn-xs ${tab() === 'docs' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="maintenance-tab-docs"
              onClick={() => setTab('docs')}
            >
              {t('costTools.maintenance.tabDocs')}
            </button>
          </div>
          <div class={styles.headerActions}>
            <button type="button" class="btn btn-secondary btn-xs" data-testid="maintenance-suggest" onClick={handleSuggest}>
              <Sparkles size={12} />
              <span>{t('costTools.maintenance.suggestBtn')}</span>
            </button>
            <button type="button" class="btn btn-secondary btn-xs" data-testid="maintenance-add" onClick={handleAddTask}>
              <Plus size={12} />
              <span>{t('costTools.maintenance.addBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.notice} ${n().kind === 'error' ? styles.noticeError : ''}`} role="status">
              <span>{n().text}</span>
              <button type="button" class="btn btn-ghost btn-xs" aria-label={t('common.close')} onClick={() => setNotice(null)}>
                <X size={12} />
              </button>
            </div>
          )}
        </Show>

        <div class={styles.content}>
          <div class={styles.kpiGrid}>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.maintenance.kpiAnnual')}</span>
              <span class={styles.kpiValue} data-testid="maintenance-kpi-annual">{money(summary().annualAvgCost)}</span>
              <span class={styles.kpiSub}>
                {t('costTools.maintenance.kpiShareSub', { pct: formatNumber(summary().annualShareOfPemPct, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}
              </span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.maintenance.kpiHorizon', { years: summary().meta.horizonYears })}</span>
              <span class={styles.kpiValue} data-testid="maintenance-kpi-horizon">{money(summary().totalHorizonCost)}</span>
              <span class={styles.kpiSub}>{t('costTools.maintenance.kpiTasksSub', { count: summary().tasks.length })}</span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.maintenance.kpiElements')}</span>
              <span class={styles.kpiValue} data-testid="maintenance-kpi-elements">{summary().coveredGuids.length}</span>
              <span class={styles.kpiSub}>
                {t('costTools.maintenance.kpiCoverageSub', { covered: summary().coveredBudgetGuidsCount, total: summary().budgetGuidsCount })}
              </span>
            </div>
          </div>

          <Show when={summary().hasEstimated}>
            <div class={styles.alertBox}>
              <AlertTriangle size={14} />
              <span>{t('costTools.maintenance.warnEstimated')}</span>
            </div>
          </Show>

          <Switch>
            <Match when={tab() === 'plan'}>
              <div class={styles.split}>
                <div class={styles.listPane}>
                  <div class={styles.filterRow}>
                    <label class={styles.searchBox}>
                      <Search size={12} />
                      <input
                        type="search"
                        class="input"
                        value={query()}
                        placeholder={t('costTools.maintenance.searchPlaceholder')}
                        aria-label={t('costTools.maintenance.searchPlaceholder')}
                        onInput={(e) => setQuery(e.currentTarget.value)}
                      />
                    </label>
                    <select
                      class="select"
                      aria-label={t('costTools.maintenance.filterSystem')}
                      value={sysFilter()}
                      onChange={(e) => setSysFilter(e.currentTarget.value as 'all' | MaintenanceSystem)}
                    >
                      <option value="all">{t('costTools.maintenance.allSystems')}</option>
                      <For each={MAINTENANCE_SYSTEMS}>
                        {(sys) => (
                          <option value={sys}>
                            {t(`costTools.maintenance.systems.${sys}` as 'costTools.maintenance.systems.roof')}
                          </option>
                        )}
                      </For>
                    </select>
                  </div>

                  <div class={styles.lazyTable} data-lazy-scroll>
                    <div class={`${styles.taskRow} ${styles.rowHead}`}>
                      <span>{t('costTools.maintenance.colCode')}</span>
                      <span>{t('costTools.maintenance.colTitle')}</span>
                      <span class={styles.num}>{t('costTools.maintenance.colFreqShort')}</span>
                      <span class={styles.num}>{t('costTools.maintenance.colElemShort')}</span>
                      <span class={styles.num}>{t('costTools.maintenance.colHorizonCost')}</span>
                    </div>
                    <Show
                      when={filteredTasks().length > 0}
                      fallback={<div class={styles.empty}>{t('costTools.maintenance.emptyPlan')}</div>}
                    >
                      <LazyRows items={filteredTasks()} rowPx={ROW_PX}>
                        {(row) => (
                          <div
                            class={`${styles.taskRow} ${selectedTask()?.key === row.key ? styles.taskRowSelected : ''}`}
                            data-testid={`maintenance-task-${row.key}`}
                            onClick={() => setSelectedKey(row.key)}
                          >
                            <span class={styles.ellipsis}>{row.task.code}</span>
                            <span class={styles.ellipsis} title={row.task.title}>{row.task.title}</span>
                            <span class={styles.num}>{t('costTools.maintenance.monthsShort', { count: row.task.frequencyMonths })}</span>
                            <span class={styles.num}>{row.resolvedGuids.length}</span>
                            <span class={styles.num}>{money(row.horizonCost)}</span>
                          </div>
                        )}
                      </LazyRows>
                    </Show>
                  </div>
                </div>

                <div class={styles.detailPane}>
                  <Show
                    when={selectedTask()}
                    fallback={<div class={styles.empty}>{t('costTools.maintenance.selectTaskHint')}</div>}
                  >
                    {(sel) => (
                      <>
                        <div class={styles.sectionTitle}>
                          <span>{t('costTools.maintenance.editTaskHeading')}</span>
                          <div class={styles.actionsRow}>
                            <Show when={sel().resolvedGuids.length > 0}>
                              <button
                                type="button"
                                class="btn btn-secondary btn-xs"
                                data-testid="maintenance-show-3d"
                                onClick={() => props.tools.showElements(sel().resolvedGuids)}
                              >
                                <Eye size={12} />
                                <span>{t('costTools.maintenance.showIn3dBtn', { count: sel().resolvedGuids.length })}</span>
                              </button>
                            </Show>
                            <button
                              type="button"
                              class="btn btn-ghost btn-xs"
                              title={t('costTools.maintenance.deleteBtn')}
                              aria-label={t('costTools.maintenance.deleteBtn')}
                              onClick={() => handleDeleteTask(sel().key)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>

                        <div class={styles.formGrid}>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.colCode')}</span>
                            <input type="text" class="input" value={codeDraft()} onInput={(e) => setCodeDraft(e.currentTarget.value)} />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.colSystem')}</span>
                            <select class="select" value={sysDraft()} onChange={(e) => setSysDraft(e.currentTarget.value as MaintenanceSystem)}>
                              <For each={MAINTENANCE_SYSTEMS}>
                                {(sys) => (
                                  <option value={sys}>
                                    {t(`costTools.maintenance.systems.${sys}` as 'costTools.maintenance.systems.roof')}
                                  </option>
                                )}
                              </For>
                            </select>
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.colResponsible')}</span>
                            <select class="select" value={roleDraft()} onChange={(e) => setRoleDraft(e.currentTarget.value as MaintenanceRole)}>
                              <For each={MAINTENANCE_ROLES}>
                                {(role) => (
                                  <option value={role}>
                                    {t(`costTools.maintenance.roles.${role}` as 'costTools.maintenance.roles.user')}
                                  </option>
                                )}
                              </For>
                            </select>
                          </label>
                        </div>

                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.maintenance.colTitle')}</span>
                          <input type="text" class="input" value={titleDraft()} onInput={(e) => setTitleDraft(e.currentTarget.value)} />
                        </label>

                        <div class={styles.formGrid}>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.freqMonthsLabel')}</span>
                            <input type="text" class="input" data-testid="maintenance-freq-input" value={freqDraft()} onInput={(e) => setFreqDraft(e.currentTarget.value)} />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.firstYearLabel')}</span>
                            <input type="text" class="input" value={firstYearDraft()} onInput={(e) => setFirstYearDraft(e.currentTarget.value)} />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.unitCostLabel')}</span>
                            <input type="text" class="input" data-testid="maintenance-cost-input" value={costDraft()} onInput={(e) => setCostDraft(e.currentTarget.value)} />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.serviceLifeLabel')}</span>
                            <input type="text" class="input" value={lifeDraft()} onInput={(e) => setLifeDraft(e.currentTarget.value)} />
                          </label>
                        </div>

                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.maintenance.linkedItemLabel')}</span>
                          <select class="select" value={itemDraft()} onChange={(e) => setItemDraft(e.currentTarget.value)}>
                            <option value="">{t('costTools.maintenance.noLinkedItem')}</option>
                            <For each={budgetLeaves().slice(0, 400)}>
                              {(leaf) => (
                                <option value={leaf.id}>
                                  {leaf.code} — {titleOf(props.read.budget, leaf.concept)}
                                </option>
                              )}
                            </For>
                          </select>
                        </label>

                        <div class={styles.formGrid}>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.guidsLabel')}</span>
                            <input type="text" class="input" value={guidsDraft()} onInput={(e) => setGuidsDraft(e.currentTarget.value)} />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.maintenance.standardLabel')}</span>
                            <input type="text" class="input" value={stdDraft()} onInput={(e) => setStdDraft(e.currentTarget.value)} />
                          </label>
                        </div>

                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.maintenance.instructionsLabel')}</span>
                          <textarea class="input" rows={3} value={instrDraft()} onInput={(e) => setInstrDraft(e.currentTarget.value)} />
                        </label>

                        <div class={styles.actionsRow}>
                          <button type="button" class="btn btn-primary btn-xs" data-testid="maintenance-save-task" onClick={handleSaveTask}>
                            {t('costTools.maintenance.saveTaskBtn')}
                          </button>
                        </div>
                      </>
                    )}
                  </Show>
                </div>
              </div>
            </Match>

            <Match when={tab() === 'calendar'}>
              <div class={styles.sectionTitle}>{t('costTools.maintenance.calendarHeading')}</div>
              <div class={styles.tableWrap}>
                <table class={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('costTools.maintenance.colYear')}</th>
                      <th class={styles.num}>{t('costTools.maintenance.colOperations')}</th>
                      <th>{t('costTools.maintenance.colTasks')}</th>
                      <th class={styles.num}>{t('costTools.maintenance.colHorizonCost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={summary().byYear}>
                      {(yr) => (
                        <tr>
                          <td>
                            {t('costTools.maintenance.yearLabel', {
                              year: yr.yearIndex,
                              cal: yr.calendarYear ? ` (${yr.calendarYear})` : ''
                            })}
                          </td>
                          <td class={styles.num}>{yr.operationCount}</td>
                          <td class={styles.muted}>{yr.taskCodes.join(', ') || '-'}</td>
                          <td class={styles.num}>{money(yr.totalCost)}</td>
                        </tr>
                      )}
                    </For>
                    <tr class={styles.rowTotal}>
                      <td colSpan={3}>{t('costTools.maintenance.totalLabel')}</td>
                      <td class={styles.num}>{money(summary().totalHorizonCost)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div class={styles.sectionTitle}>{t('costTools.maintenance.bySystemHeading')}</div>
              <div class={styles.tableWrap}>
                <table class={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('costTools.maintenance.colSystem')}</th>
                      <th class={styles.num}>{t('costTools.maintenance.colOperations')}</th>
                      <th class={styles.num}>{t('costTools.maintenance.colElemShort')}</th>
                      <th class={styles.num}>{t('costTools.maintenance.colHorizonCost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={summary().bySystem.filter((s) => s.taskCount > 0)}>
                      {(sys) => (
                        <tr>
                          <td>{t(`costTools.maintenance.systems.${sys.system}` as 'costTools.maintenance.systems.roof')}</td>
                          <td class={styles.num}>{sys.taskCount}</td>
                          <td class={styles.num}>{sys.elementCount}</td>
                          <td class={styles.num}>{money(sys.horizonCost)}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
            </Match>

            <Match when={tab() === 'docs'}>
              <div class={styles.docBox}>
                <div class={styles.sectionTitle}>{t('costTools.maintenance.exportHeading')}</div>
                <div class={styles.actionsRow}>
                  <button type="button" class="btn btn-primary btn-xs" disabled={busy()} data-testid="maintenance-export-pdf" onClick={() => void handleExportPdf()}>
                    <Printer size={12} />
                    <span>{t('costTools.maintenance.exportPdfBtn')}</span>
                  </button>
                  <button type="button" class="btn btn-secondary btn-xs" disabled={busy()} data-testid="maintenance-export-xlsx" onClick={() => void handleExportExcel()}>
                    <FileSpreadsheet size={12} />
                    <span>{t('costTools.maintenance.exportXlsxBtn')}</span>
                  </button>
                  <button type="button" class="btn btn-secondary btn-xs" data-testid="maintenance-export-html" onClick={() => void handleExportHtml()}>
                    <Download size={12} />
                    <span>{t('costTools.maintenance.exportHtmlBtn')}</span>
                  </button>
                  <button type="button" class="btn btn-secondary btn-xs" data-testid="maintenance-export-md" onClick={() => void handleExportMd()}>
                    <Download size={12} />
                    <span>{t('costTools.maintenance.exportMdBtn')}</span>
                  </button>
                </div>

                <div class={styles.sectionTitle}>{t('costTools.maintenance.metaHeading')}</div>
                <div class={styles.formGrid}>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.maintenance.buildingLabel')}</span>
                    <input type="text" class="input" value={bldgDraft()} onInput={(e) => setBldgDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.maintenance.addressLabel')}</span>
                    <input type="text" class="input" value={addrDraft()} onInput={(e) => setAddrDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.maintenance.useTypeLabel')}</span>
                    <input type="text" class="input" value={useDraft()} onInput={(e) => setUseDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.maintenance.authorLabel')}</span>
                    <input type="text" class="input" value={authorDraft()} onInput={(e) => setAuthorDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.maintenance.handoverLabel')}</span>
                    <input type="date" class="input" value={handoverDraft()} onInput={(e) => setHandoverDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.maintenance.horizonLabel')}</span>
                    <input type="text" class="input" value={horizonDraft()} onInput={(e) => setHorizonDraft(e.currentTarget.value)} />
                  </label>
                </div>

                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.maintenance.generalRulesLabel')}</span>
                  <textarea class="input" rows={3} value={rulesDraft()} onInput={(e) => setRulesDraft(e.currentTarget.value)} />
                </label>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.maintenance.emergencyLabel')}</span>
                  <textarea class="input" rows={3} value={emergDraft()} onInput={(e) => setEmergDraft(e.currentTarget.value)} />
                </label>

                <div class={styles.actionsRow}>
                  <button type="button" class="btn btn-primary btn-xs" data-testid="maintenance-save-meta" onClick={handleSaveMeta}>
                    {t('costTools.maintenance.saveMetaBtn')}
                  </button>
                </div>
              </div>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
};
