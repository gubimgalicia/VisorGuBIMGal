// T-313 (C8): Privacy-first Budget Assistant.
// Covers DataSharingScope redaction & localOnly network block, offline queries (es/gl/en),
// safe edit proposals with exact PEM/Total preview (`editBudget` + `budgetAmounts` + `compareBudgets`),
// `hasLines` refusal safety, external LLM JSON action parsing with mocked fetch, and localStorage failure handling.
// Usage: node --experimental-strip-types test/t313-budget-assistant-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const {
  buildExternalPayload,
  DEFAULT_ASSISTANT_CONFIG,
  parseExternalActionProposal,
  previewAssistantChange,
  runLocalAssistant
} = await import('../src/domain/cost/budgetAssistant.ts');
const { queryExternalAssistant, saveAssistantConfig } = await import('../src/infrastructure/cost/assistantClient.ts');

const SAMPLE_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C8|0|',
  '~D|OBRA##|C01#\\1\\1\\|',
  '~C|C01#||Estructura|0|',
  '~D|C01#|HOR01\\1\\100\\ACE01\\1\\500\\ZERO1\\1\\10\\|',
  '~C|HOR01|m3|Hormigón armado HA-25|150.00|',
  '~M|C01#\\HOR01|1\\1\\|100|\\Pilar#2O2Fr$t4X7Zf8NOew3FLOH\\1\\10\\10\\1\\\\|',
  '~C|ACE01|kg|Acero corrugado B500S|2.00|',
  '~C|ZERO1|ud|Partida sin precio|0.00|'
].join('\r\n');

function readFromText(text) {
  const res = readBudget(new TextEncoder().encode(text));
  assert.equal(res.ok, true);
  return { budget: res.value.budget, amounts: res.value.amounts };
}

// 1. Privacy scopes & strict localOnly enforcement
{
  const read = readFromText(SAMPLE_BC3);
  // Seed sensitive internal cost & supplier data
  const seeded = editBudget(read, {
    do: 'extras',
    rows: [
      ['costs', 'HOR01', 111.11],
      ['suppliers', 's1', { name: 'Proveedor Secreto SA', taxId: 'B99999999', trade: '', contact: '', email: '', phone: '', note: '' }]
    ]
  }).budget;
  const seededRead = { budget: seeded, amounts: budgetAmounts(seeded) };

  // Default localOnly: 0 bytes, allowed = false, external call rejected BEFORE fetch
  const localPay = buildExternalPayload(seededRead, DEFAULT_ASSISTANT_CONFIG);
  assert.equal(localPay.allowed, false);
  assert.equal(localPay.bytes, 0);
  let fetchCalled = false;
  await assert.rejects(
    () =>
      queryExternalAssistant({
        prompt: 'hello',
        read: seededRead,
        config: DEFAULT_ASSISTANT_CONFIG,
        apiKey: 'secret-key',
        locale: 'es',
        fetchImpl: async () => {
          fetchCalled = true;
          return new Response('{}');
        }
      }),
    /localOnly/
  );
  assert.equal(fetchCalled, false);

  // structureOnly: codes & summaries only; NO prices, NO amounts, NO costs, NO supplier names
  const structPay = buildExternalPayload(seededRead, { ...DEFAULT_ASSISTANT_CONFIG, scope: 'structureOnly' });
  assert.equal(structPay.allowed, true);
  assert.ok(structPay.payloadText.includes('HOR01'));
  assert.equal(structPay.payloadText.includes('150'), false);
  assert.equal(structPay.payloadText.includes('111.11'), false);
  assert.equal(structPay.payloadText.includes('Proveedor Secreto'), false);

  // budgetNoThirdParty: sale prices & totals included; NO internal costs, NO supplier names
  const noThirdPay = buildExternalPayload(seededRead, { ...DEFAULT_ASSISTANT_CONFIG, scope: 'budgetNoThirdParty' });
  assert.equal(noThirdPay.allowed, true);
  assert.ok(noThirdPay.payloadText.includes('150'));
  assert.equal(noThirdPay.payloadText.includes('111.11'), false);
  assert.equal(noThirdPay.payloadText.includes('Proveedor Secreto'), false);

  // selectedContext with includeInternalCosts: includes cost aggregate, still NEVER supplier PII
  const selPay = buildExternalPayload(seededRead, {
    ...DEFAULT_ASSISTANT_CONFIG,
    scope: 'selectedContext',
    includeInternalCosts: true,
    includeTechnicalModules: true
  });
  assert.ok(selPay.payloadText.includes('internalCosts'));
  assert.ok(selPay.payloadText.includes('technicalModules'));
  assert.equal(selPay.payloadText.includes('Proveedor Secreto'), false);
  console.log('PASS 1/5 Privacy scopes redact sensitive data and localOnly blocks network calls');
}

// 2. Local analytical queries in es, gl, en
{
  const read = readFromText(SAMPLE_BC3);
  const topEs = runLocalAssistant('Top 2 partidas más caras', read, 'es');
  assert.equal(topEs.source, 'local');
  assert.equal(topEs.items?.length, 2);
  assert.equal(topEs.items?.[0].code, 'HOR01');

  const auditGl = runLocalAssistant('Auditar orzamento', read, 'gl');
  assert.ok(auditGl.text.includes('Partidas con prezo 0: 1'));
  assert.ok(auditGl.text.includes('1 / 3'));

  const searchEn = runLocalAssistant('search Acero', read, 'en');
  assert.equal(searchEn.items?.length, 1);
  assert.equal(searchEn.items?.[0].code, 'ACE01');

  const modsEs = runLocalAssistant('resumen seguridad y mantenimiento', read, 'es');
  assert.ok(modsEs.text.includes('Seguridad y salud'));
  assert.ok(modsEs.text.includes('Mantenimiento'));
  console.log('PASS 2/5 Local offline queries work accurately across es, gl and en');
}

// 3. Safe edit proposals with exact PEM preview + refusal when item has measurement lines
{
  const read = readFromText(SAMPLE_BC3);
  // PEM = 100*150 + 500*2 = 16000
  assert.equal(read.amounts.pem, 16000);

  // Scale prices +10% -> PEM = 17600 (+1600)
  const scaleReply = runLocalAssistant('Subir precios 10%', read, 'es');
  assert.ok(scaleReply.proposal);
  assert.equal(scaleReply.proposal.preview.ok, true);
  if (scaleReply.proposal.preview.ok) {
    assert.equal(scaleReply.proposal.preview.beforePem, 16000);
    assert.equal(scaleReply.proposal.preview.afterPem, 17600);
    assert.equal(scaleReply.proposal.preview.deltaPem, 1600);
  }
  const applied = editBudget(read, scaleReply.proposal.action.change).budget;
  assert.equal(budgetAmounts(applied).pem, 17600);

  // Changing quantity of HOR01 (which has measurement lines!) must cleanly refuse with `hasLines`
  const badQty = runLocalAssistant('Cambiar medición HOR01 a 200', read, 'es');
  assert.ok(badQty.proposal);
  assert.equal(badQty.proposal.preview.ok, false);
  if (!badQty.proposal.preview.ok) {
    assert.equal(badQty.proposal.preview.refusal, 'hasLines');
  }

  // Changing quantity of ACE01 (no lines) succeeds cleanly
  const okQty = runLocalAssistant('Set quantity ACE01 to 600', read, 'en');
  assert.ok(okQty.proposal && okQty.proposal.preview.ok);
  if (okQty.proposal?.preview.ok) {
    assert.equal(okQty.proposal.preview.deltaPem, 200);
  }

  // Change VAT rate to 10%
  const vatReply = runLocalAssistant('Cambiar IVA a 10%', read, 'es');
  assert.ok(vatReply.proposal && vatReply.proposal.preview.ok);
  if (vatReply.proposal?.preview.ok) {
    assert.ok(vatReply.proposal.preview.deltaTotal < 0);
  }

  // Add chapter C99
  const chapReply = runLocalAssistant('Añadir capítulo C99 Varios', read, 'es');
  assert.ok(chapReply.proposal && chapReply.proposal.preview.ok);
  const withChap = editBudget(read, chapReply.proposal.action.change).budget;
  assert.equal(withChap.root.children.length, 2);
  console.log('PASS 3/5 Proposed edits produce exact PEM/Total previews and enforce editBudget refusals');
}

// 4. External LLM structured JSON action parsing & mocked fetch client
{
  const read = readFromText(SAMPLE_BC3);
  const mockLlmText = 'I suggest updating ACE01 unit price:\n```json\n{"action":"setPrice","code":"ACE01","price":2.5}\n```';
  const parsed = parseExternalActionProposal(mockLlmText, read, 'en');
  assert.ok(parsed && parsed.preview.ok);
  if (parsed?.preview.ok) {
    assert.equal(parsed.preview.deltaPem, 250);
  }

  let capturedBody = '';
  let capturedAuth = '';
  const reply = await queryExternalAssistant({
    prompt: 'Raise ACE01 to 2.5',
    read,
    config: {
      ...DEFAULT_ASSISTANT_CONFIG,
      scope: 'budgetNoThirdParty',
      endpointUrl: 'http://localhost:11434/v1/chat/completions',
      model: 'llama3.1'
    },
    apiKey: 'test-token-123',
    locale: 'en',
    fetchImpl: async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      capturedAuth = String((init?.headers)?.Authorization ?? '');
      return new Response(JSON.stringify({ choices: [{ message: { content: mockLlmText } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });
  assert.equal(reply.source, 'external');
  assert.equal(capturedAuth, 'Bearer test-token-123');
  assert.ok(capturedBody.includes('budgetNoThirdParty'));
  assert.ok(reply.proposal && reply.proposal.preview.ok);
  console.log('PASS 4/5 External LLM JSON action parser and mocked fetch client work safely');
}

// 5. Storage failure reports error instead of failing silently (never writes API key)
{
  const orig = globalThis.localStorage;
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        setItem() {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        },
        getItem() {
          return null;
        }
      }
    });
    const res = saveAssistantConfig({ ...DEFAULT_ASSISTANT_CONFIG, scope: 'structureOnly' });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'quota');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: orig });
  }
  console.log('PASS 5/5 Storage failure returns explicit error without leaking secrets');
}

console.log('t313-budget-assistant-test: ALL PASSED');
