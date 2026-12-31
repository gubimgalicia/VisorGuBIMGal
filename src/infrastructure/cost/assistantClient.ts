/**
 * Infrastructure adapter for the Budget Assistant (C8):
 * - Persists non-sensitive privacy & endpoint preferences in `localStorage` (`gubim.assistantConfig.v1`)
 *   with explicit failure reporting (never silently drops save failures).
 * - NEVER stores API keys on disk or in `localStorage`.
 * - Enforces the `DataSharingScope` gate: under `'localOnly'`, no network call can ever be sent.
 */

import {
  buildExternalPayload,
  DEFAULT_ASSISTANT_CONFIG,
  parseExternalActionProposal,
  type AssistantPrivacyConfig,
  type AssistantReply,
  type DataSharingScope
} from '../../domain/cost/budgetAssistant';
import type { ReadBudget } from '../../domain/cost/readBudget';

const STORAGE_KEY = 'gubim.assistantConfig.v1';
const SCOPES = new Set<string>(['localOnly', 'structureOnly', 'budgetNoThirdParty', 'selectedContext']);

export type AssistantSaveResult = { ok: true } | { ok: false; reason: 'unavailable' | 'quota' };

export function loadAssistantConfig(): AssistantPrivacyConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_ASSISTANT_CONFIG };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ASSISTANT_CONFIG };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_ASSISTANT_CONFIG };
    const scope = typeof parsed.scope === 'string' && SCOPES.has(parsed.scope)
      ? (parsed.scope as DataSharingScope)
      : 'localOnly';
    return {
      scope,
      endpointUrl: typeof parsed.endpointUrl === 'string' ? parsed.endpointUrl : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      includeInternalCosts: parsed.includeInternalCosts === true,
      includeTechnicalModules: parsed.includeTechnicalModules === true
    };
  } catch {
    return { ...DEFAULT_ASSISTANT_CONFIG };
  }
}

export function saveAssistantConfig(config: AssistantPrivacyConfig): AssistantSaveResult {
  try {
    if (typeof localStorage === 'undefined') return { ok: false, reason: 'unavailable' };
    // Never store API keys here — only privacy policy & non-secret endpoint metadata.
    const clean: AssistantPrivacyConfig = {
      scope: SCOPES.has(config.scope) ? config.scope : 'localOnly',
      endpointUrl: config.endpointUrl.trim(),
      model: config.model.trim(),
      includeInternalCosts: Boolean(config.includeInternalCosts),
      includeTechnicalModules: Boolean(config.includeTechnicalModules)
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    return { ok: true };
  } catch (err) {
    const isQuota =
      err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014);
    return { ok: false, reason: isQuota ? 'quota' : 'unavailable' };
  }
}

/**
 * Calls a user-configured OpenAI-compatible chat completions endpoint (or local Ollama endpoint)
 * ONLY when `config.scope !== 'localOnly'` and an endpoint URL is explicitly provided.
 */
export async function queryExternalAssistant(params: {
  prompt: string;
  read: Pick<ReadBudget, 'budget' | 'amounts'>;
  config: AssistantPrivacyConfig;
  apiKey: string;
  locale: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<AssistantReply> {
  const { prompt, read, config, apiKey, locale, signal, fetchImpl = fetch } = params;
  const payload = buildExternalPayload(read, config);
  if (!payload.allowed) {
    throw new Error('localOnly');
  }
  const url = config.endpointUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('badEndpoint');
  }

  const systemPrompt = [
    'You are a construction budget assistant for VisorGuBIMGal.',
    'Answer concisely in the user language based strictly on the provided JSON context.',
    'If the user asks to modify the budget, include a fenced ```json``` block with one of:',
    '{"action":"setPrice","code":"ITEM_CODE","price":123.45}',
    '{"action":"setQuantity","code":"ITEM_CODE","quantity":10}',
    '{"action":"scalePrices","percent":5,"chapter":"OPTIONAL_CHAPTER_CODE"}',
    '{"action":"setRate","rate":"vat","value":10}',
    'Never invent data missing from the context.'
  ].join(' ');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: config.model.trim() || 'gpt-4o-mini',
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Context (${payload.scope}):\n${payload.payloadText}\n\nRequest: ${prompt}` }
      ]
    })
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    message?: { content?: string };
  };
  const content =
    json?.choices?.[0]?.message?.content?.trim() ||
    json?.message?.content?.trim() ||
    '';

  const parsedProposal = parseExternalActionProposal(content, read, locale);
  return {
    source: 'external',
    text: content,
    proposal: parsedProposal ?? undefined
  };
}
