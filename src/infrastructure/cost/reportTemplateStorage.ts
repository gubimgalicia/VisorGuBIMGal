import { normalizeReportTemplate, type ReportTemplate } from '../../domain/cost/reportTemplates';

export const REPORT_TEMPLATES_STORAGE_KEY = 'gubim.reportTemplates.v1';

export type TemplateSaveFailureReason = 'quota' | 'unavailable';

export type TemplateSaveResult =
  | { ok: true }
  | { ok: false; reason: TemplateSaveFailureReason };

export interface StoredReportTemplates {
  templates: ReportTemplate[];
  activeId: string | null;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Loads saved report templates from browser storage, discarding corrupt entries cleanly. */
export function loadReportTemplates(storage?: KeyValueStorage | null): StoredReportTemplates {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return { templates: [], activeId: null };
  try {
    const raw = store.getItem(REPORT_TEMPLATES_STORAGE_KEY);
    if (!raw) return { templates: [], activeId: null };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { templates: [], activeId: null };
    }
    const obj = parsed as Record<string, unknown>;
    const list = Array.isArray(obj.templates) ? obj.templates : [];
    const seen = new Set<string>();
    const templates: ReportTemplate[] = [];
    for (const item of list) {
      const clean = normalizeReportTemplate(item);
      if (clean && !seen.has(clean.id)) {
        seen.add(clean.id);
        templates.push(clean);
      }
    }
    const activeId =
      typeof obj.activeId === 'string' && seen.has(obj.activeId) ? obj.activeId : null;
    return { templates, activeId };
  } catch {
    return { templates: [], activeId: null };
  }
}

/**
 * Persists user report templates to browser storage. Never swallows errors silently:
 * returns `{ ok: false, reason }` so the UI warns the user when data cannot be saved.
 */
export function saveReportTemplates(
  templates: readonly ReportTemplate[],
  activeId: string | null,
  storage?: KeyValueStorage | null
): TemplateSaveResult {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return { ok: false, reason: 'unavailable' };
  try {
    const payload = JSON.stringify({ version: 1, activeId, templates });
    store.setItem(REPORT_TEMPLATES_STORAGE_KEY, payload);
    return { ok: true };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const isQuota =
      name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      String(err).toLowerCase().includes('quota');
    return { ok: false, reason: isQuota ? 'quota' : 'unavailable' };
  }
}

/**
 * Changes the stored templates, which another window may have changed since this one read them. With nowhere to
 * store them, it changes the ones that this window has.
 */
export function changeReportTemplates(
  change: (templates: ReportTemplate[]) => ReportTemplate[],
  activeId: string | null,
  mine: readonly ReportTemplate[],
  storage?: KeyValueStorage | null
): { templates: ReportTemplate[]; result: TemplateSaveResult } {
  const stored = loadReportTemplates(storage).templates;
  const templates = change(stored.length > 0 ? stored : [...mine]);
  return { templates, result: saveReportTemplates(templates, activeId, storage) };
}
