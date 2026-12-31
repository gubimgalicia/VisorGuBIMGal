// Price banks (G4): read-only BC3 banks beside the budget, copy item/chapter with breakdowns/percentages/texts,
// conflict resolution (keep/replace/rename + synonyms), decimals/currency/unpriced, price comparison & update,
// large bank search, and session fit/overflow persistence.
// Run: node --experimental-strip-types test/t248-price-banks-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { findItem } = await import('../src/domain/cost/budgetRows.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createPriceBankStore } = await import('../src/ui/stores/priceBankStore.ts');
const {
  budgetChapters,
  compareBudgetWithBank,
  prepareBankCopy,
  previewBankPriceUpdate,
  searchBankRows
} = await import('../src/domain/cost/priceBank.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const utf8 = (text) => new TextEncoder().encode(text);
const parse = (text) => {
  const res = readBudget(typeof text === 'string' ? utf8(text) : text);
  assert.ok(res.ok, 'expected valid BC3');
  return res.value;
};

const syncReader = async (bytes, charset) => readBudget(bytes, charset);

const HEAD_BUDGET = '~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const HEAD_BANK = '~V|x|FIEBDC-3/2020|bank||UTF-8||0|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const GUID = '0123456789ABCDEFGHIJKL';

const TARGET_BC3 =
  `${HEAD_BUDGET}` +
  `~C|OBRA##||Edificio Demo|0|~D|OBRA##|C1#\\1\\1\\C2#\\1\\1\\|` +
  `~C|C1#||Cimentación|0|~D|C1#|A\\1\\10\\B\\1\\4\\%QC\\1\\0.015\\|` +
  `~C|C2#||Estructura|0|~D|C2#|SYN\\1\\5\\UNP\\1\\2\\|` +
  `~C|A|m2|Solera|20|~T|A|Solera existente en obra|` +
  `~C|B|m3|Hormigón|100|~D|B|MO\\1\\1\\MT\\1\\2\\|` +
  `~C|SYN\\BANK_SYN|m2|Forjado|30|` +
  `~C|UNP|ud|Elemento especial|40|` +
  `~C|MO\\MO_ALT|h|Oficial 1ª|20|` +
  `~C|MT|kg|Cemento obra|40|` +
  `~C|%QC|%|Control de calidad|0|`;

// Purely invented synthetic price bank (never commercial)
const BANK_BC3 =
  `${HEAD_BANK}` +
  `~C|BANCO##||Banco Sintético 2026|0|~D|BANCO##|BC1#\\1\\1\\BC2#\\1\\1\\|` +
  `~C|BC1#||Albañilería|0|~D|BC1#|NEW1\\1\\1\\A\\1\\1\\|` +
  `~C|BC2#||Capítulo Completo|0|~D|BC2#|CH_ITEM\\1\\1\\%CH_PCT\\1\\0.025\\|` +
  `~C|NEW1|m2|Fábrica de ladrillo|0|~T|NEW1|Fábrica de ladrillo cerámico hueco doble recibida con mortero.|` +
  `~D|NEW1|AUX1\\1\\1\\LAB_N\\1\\0.5\\%MED\\1\\0.02\\|` +
  `~C|AUX1|m3|Mortero auxiliar|0|~D|AUX1|MAT_N\\1\\2\\|` +
  `~C|MAT_N|kg|Arena lavada|15|~C|LAB_N|h|Peón albañil|18|~C|%MED|%|Medios auxiliares|0|` +
  `~C|A|m2|Solera del banco|25|~T|A|Texto actualizado del banco|` +
  `~C|B|m3|Hormigón banco|90|~D|B|MO_ALT\\1\\1\\MT\\1\\2\\|` +
  `~C|MO_ALT|h|Oficial banco|22|` +
  `~C|MT|kg|Cemento banco|34|` +
  `~C|BANK_SYN|m2|Forjado banco|35|` +
  `~C|UNP|ud|Elemento sin valorar||` +
  `~C|CH_ITEM|m|Rodapié cerámico|12.5|~T|CH_ITEM|Rodapié colocado con cemento cola.|` +
  `~C|%CH_PCT|%|Pequeño material capítulo|0|`;

await test('copy item and whole chapter via budgetStore.edit in one undo step, with breakdown, percentages and texts', async () => {
  const store = createBudgetStore(syncReader);
  await store.open(new File([utf8(TARGET_BC3)], 'obra.bc3'));
  const beforeRead = store.getState().read;
  assert.ok(beforeRead);
  const beforePem = beforeRead.amounts.pem;

  // 1) Copy an item with nested auxiliary price, resources, breakdown percentage (%MED) and long text
  const bank = parse(BANK_BC3);
  const prep = prepareBankCopy(beforeRead.budget, beforeRead.amounts, bank.budget, bank.amounts, ['BC1/NEW1']);
  assert.equal(prep.conflicts.length, 0);
  assert.equal(prep.currencyMismatch, null);
  assert.equal(prep.decimalsMismatch, false);
  assert.deepEqual(prep.unpricedCodes, []);

  const change = prep.buildChange('C2', beforeRead.budget.root.children[1].children.length);
  assert.ok(change);
  assert.equal(store.edit(change), null);
  assert.equal(store.getState().past.length, 1, 'inserted in exactly one undo step');

  const afterItem = store.getState().read;
  const inserted = findItem(afterItem.budget.root, 'C2/NEW1');
  assert.ok(inserted);
  assert.equal(afterItem.budget.concepts.NEW1.text, 'Fábrica de ladrillo cerámico hueco doble recibida con mortero.');
  assert.ok(afterItem.budget.concepts.AUX1, 'nested auxiliary concept brought');
  assert.ok(afterItem.budget.concepts.MAT_N, 'nested resource brought');
  assert.ok(afterItem.budget.concepts['%MED'], 'percentage concept inside breakdown brought');
  // Price: AUX1 = 2*15 = 30; LAB_N = 0.5*18 = 9; subtotal = 39; %MED = 2% of 39 = 0.78 -> total 39.78
  assert.equal(afterItem.amounts.items.get('C2/NEW1')?.price, 39.78);
  assert.equal(afterItem.amounts.pem, Math.round((beforePem + 39.78) * 100) / 100);

  // Round-trip through BC3 write + read preserves exact PEM
  const round = parse(writeBc3(afterItem.budget, { charset: 'UTF-8' }).bytes);
  assert.equal(round.amounts.pem, afterItem.amounts.pem);

  // Undo restores exact prior state in 1 step
  store.undoEdit();
  assert.equal(store.getState().read.amounts.pem, beforePem);
  assert.equal(findItem(store.getState().read.budget.root, 'C2/NEW1'), null);

  // 2) Copy an entire chapter containing a chapter-level percentage item (%CH_PCT = 2.5%)
  const prepCh = prepareBankCopy(beforeRead.budget, beforeRead.amounts, bank.budget, bank.amounts, ['BC2']);
  const chChange = prepCh.buildChange('', beforeRead.budget.root.children.length);
  assert.ok(chChange);
  assert.equal(store.edit(chChange), null);
  const afterCh = store.getState().read;
  const copiedCh = findItem(afterCh.budget.root, 'BC2');
  assert.ok(copiedCh && copiedCh.chapter);
  assert.equal(copiedCh.children.length, 2);
  const pctChild = copiedCh.children[1];
  assert.equal(pctChild.quantity, 0.025, 'percentage item inside copied chapter preserves its 2.5% quantity');
  // Chapter total: 12.50 + 2.5% of 12.50 (0.31) = 12.81
  assert.equal(afterCh.amounts.items.get('BC2')?.amount, 12.81);
  store.undoEdit();
  assert.equal(store.getState().read.amounts.pem, beforePem);

  // 3) Another budget used as a read-only bank strips other building's measurement lines & GUIDs
  const otherBudgetBc3 =
    `${HEAD_BUDGET}~C|OTRA##||Otra Obra|0|~D|OTRA##|OC#\\1\\1\\|~C|OC#||Cap|0|~D|OC#|X1\\1\\12\\|` +
    `~C|X1|m2|Partida externa|50|~M|OC#\\X1|1\\1\\|12|\\Muro#${GUID}\\3\\4\\\\\\|`;
  const otherBank = parse(otherBudgetBc3);
  const prepOther = prepareBankCopy(beforeRead.budget, beforeRead.amounts, otherBank.budget, otherBank.amounts, ['OC/X1']);
  assert.equal(store.edit(prepOther.buildChange('C2', 0)), null);
  const copiedX1 = findItem(store.getState().read.budget.root, 'C2/X1');
  assert.ok(copiedX1);
  assert.equal(copiedX1.lines.length, 0, 'measurement lines/GUIDs from another budget are stripped');
  assert.equal(copiedX1.quantity, 1);
});

await test('conflict resolution: keep ours, use bank, copy with new code, per-code mixed, and synonyms (aliases)', async () => {
  const store = createBudgetStore(syncReader);
  await store.open(new File([utf8(TARGET_BC3)], 'obra.bc3'));
  const bank = parse(BANK_BC3);

  // Copy item B from bank into C2: B conflicts on B, MT, and MO (matched via synonym MO_ALT -> MO!)
  const baseRead = store.getState().read;
  const prep = prepareBankCopy(baseRead.budget, baseRead.amounts, bank.budget, bank.amounts, ['B']);
  // Note: B is not in bank tree root (only in concepts), let's test via a bank where B is in tree!
  assert.equal(prep.clip.items.length, 0);

  const bankWithB = parse(
    `${HEAD_BANK}~C|BNK##||Banco|0|~D|BNK##|CAP#\\1\\1\\|~C|CAP#||Cap|0|~D|CAP#|B\\1\\1\\A\\1\\1\\|` +
    `~C|B|m3|Hormigón banco|90|~D|B|MO_ALT\\1\\1\\MT\\1\\2\\|` +
    `~C|MO_ALT|h|Oficial banco|22|~C|MT|kg|Cemento banco|34|~C|A|m2|Solera del banco|25|`
  );

  const prepB = prepareBankCopy(baseRead.budget, baseRead.amounts, bankWithB.budget, bankWithB.amounts, ['CAP/B']);
  const byKey = new Map(prepB.conflicts.map((c) => [c.key, c]));
  assert.ok(byKey.has('B'), 'detects direct code conflict on B');
  assert.ok(byKey.has('MT'), 'detects breakdown resource conflict on MT');
  assert.ok(byKey.has('MO'), 'detects synonym conflict MO_ALT -> MO');
  assert.equal(byKey.get('MO').matchedByAlias, true);
  assert.equal(byKey.get('MO').bankCode, 'MO_ALT');

  // Case 1: Keep ours (all) into C2 -> C2/B uses target's B (price 100)
  const keepChange = prepB.buildChange('C2', 0, 'keep');
  assert.equal(store.edit(keepChange), null);
  assert.equal(store.getState().read.amounts.items.get('C2/B')?.price, 100);
  assert.equal(store.getState().read.budget.concepts.MO.prices[0], 20);
  store.undoEdit();

  // Case 2: Use bank's (all = 'replace') into C1 (where B already sits!) -> updates C1/B in place without duplicate C1/B#2
  const replaceChange = prepB.buildChange('C1', 0, 'replace');
  assert.equal(store.edit(replaceChange), null);
  const afterReplace = store.getState().read;
  assert.equal(findItem(afterReplace.budget.root, 'C1/B#2'), null, 'does not duplicate existing item in same chapter');
  assert.equal(findItem(afterReplace.budget.root, 'C1/B')?.quantity, 4, 'keeps existing measurement quantity');
  assert.equal(afterReplace.budget.concepts.MO.prices[0], 22, 'synonym MO updated to bank price');
  assert.deepEqual(afterReplace.budget.concepts.MO.aliases, ['MO_ALT'], 'preserves existing aliases on replaced concept');
  assert.equal(afterReplace.budget.concepts.MT.prices[0], 34);
  assert.equal(afterReplace.amounts.items.get('C1/B')?.price, 90);
  // Undo reverts all replaced concepts in ONE step
  store.undoEdit();
  assert.equal(store.getState().read.amounts.items.get('C1/B')?.price, 100);
  assert.equal(store.getState().read.budget.concepts.MO.prices[0], 20);

  // Case 3: Copy with another code ('rename') into C2 -> B-2 uses bank's 90 €, while C1/B stays at 100 €
  const renameChange = prepB.buildChange('C2', 0, 'rename');
  assert.equal(store.edit(renameChange), null);
  const afterRename = store.getState().read;
  assert.equal(afterRename.amounts.items.get('C1/B')?.price, 100, 'original item untouched');
  assert.equal(afterRename.amounts.items.get('C2/B-2')?.price, 90, 'renamed copy has bank price');
  store.undoEdit();

  // Case 4: Per-code mixed resolutions: keep MO (20 €), replace MT (34 €), replace B -> B becomes 20 + 2*34 = 88 €
  const mixedChange = prepB.buildChange('C1', 0, { B: 'replace', MO: 'keep', MT: 'replace' });
  assert.equal(store.edit(mixedChange), null);
  assert.equal(store.getState().read.budget.concepts.MO.prices[0], 20);
  assert.equal(store.getState().read.budget.concepts.MT.prices[0], 34);
  assert.equal(store.getState().read.amounts.items.get('C1/B')?.price, 88);
  store.undoEdit();

  // Case 5: Copying A into C1 (where A already exists) with 'keep' is a clean no-op (returns null)
  const prepA = prepareBankCopy(baseRead.budget, baseRead.amounts, bankWithB.budget, bankWithB.amounts, ['CAP/A']);
  assert.equal(prepA.buildChange('C1', 0, 'keep'), null, 'keeping an item already in target chapter is a no-op');

  // Case 6: Cycle guard when replacing an existing breakdown resource with a bank breakdown that references its parent
  const cycleBank = parse(
    `${HEAD_BANK}~C|CYC##||Ciclo|0|~D|CYC##|CC#\\1\\1\\|~C|CC#||Cap|0|~D|CC#|MT\\1\\1\\|~C|MT|kg|Cemento circular|10|~D|MT|B\\1\\1\\|~C|B|m3|Hormigon|100|`
  );
  const prepCycle = prepareBankCopy(baseRead.budget, baseRead.amounts, cycleBank.budget, cycleBank.amounts, ['CC/MT']);
  assert.equal(store.edit(prepCycle.buildChange('C2', 0, { MT: 'replace', B: 'keep' })), 'cycle', 'cycle via replace is refused');
});

await test('other decimals, different currency, items without a price, and percentages inside breakdowns', async () => {
  const store = createBudgetStore(syncReader);
  await store.open(new File([utf8(TARGET_BC3)], 'obra.bc3'));
  const target = store.getState().read;

  const foreignBankBc3 =
    '~V|x|FIEBDC-3/2020|bank||UTF-8||0|~K||0\\13\\6\\0\\21|3\\4\\\\3\\4\\\\4\\4\\4\\4\\4\\4\\4\\4\\USD\\|' +
    '~C|FB##||Foreign Bank|0|~D|FB##|FC#\\1\\1\\|~C|FC#||Cap|0|~D|FC#|PREC\\1\\1\\NOPRICE\\1\\1\\PCTBD\\1\\1\\|' +
    '~C|PREC|ud|Pieza precisa|12.3456|' +
    '~C|NOPRICE|ud|Sin precio aún||' +
    '~C|PCTBD|m2|Con porcentaje interno|0|~D|PCTBD||R1\\1\\1\\%P1\\R2\\1\\1\\\\%P1\\1\\0.025\\\\|' +
    '~C|R1|h|Recurso 1|10|~C|R2|kg|Recurso 2|20|~C|%P1|%|Porcentaje R1|0|';
  const foreignBank = parse(foreignBankBc3);

  const prep = prepareBankCopy(target.budget, target.amounts, foreignBank.budget, foreignBank.amounts, ['FC/PREC', 'FC/NOPRICE', 'FC/PCTBD']);
  assert.deepEqual(prep.currencyMismatch, { bank: 'USD', target: 'EUR' });
  assert.equal(prep.decimalsMismatch, true);
  assert.deepEqual(prep.unpricedCodes, ['NOPRICE']);

  assert.equal(store.edit(prep.buildChange('C2', 0)), null);
  const after = store.getState().read;
  assert.equal(after.amounts.items.get('C2/PREC')?.price, 12.35, '4-decimal price rounded to target 2 decimals');
  assert.equal(after.amounts.items.get('C2/NOPRICE')?.price, 0, 'unpriced item copied as 0');
  // PCTBD: R1 (10) + R2 (20) + 2.5% of R1 (0.25) = 30.25 — percentage yield 0.025 was NOT truncated!
  assert.equal(after.amounts.items.get('C2/PCTBD')?.price, 30.25);
});

await test('compare budget prices with bank and selectively update with exact PEM/Total preview in one undo step', async () => {
  const store = createBudgetStore(syncReader);
  await store.open(new File([utf8(TARGET_BC3)], 'obra.bc3'));
  const target = store.getState().read;
  const bank = parse(BANK_BC3);

  const cmp = compareBudgetWithBank(target.budget, target.amounts, bank.budget, bank.amounts);
  assert.equal(cmp.currencyMismatch, null);
  assert.equal(cmp.matchedCount, 4, 'matches A, B, SYN (via alias BANK_SYN), and UNP');
  assert.equal(cmp.differingCount, 3, 'A, B and SYN differ');
  assert.equal(cmp.unpricedInBankCount, 1, 'UNP has no price in bank');

  const synRow = cmp.rows.find((r) => r.targetKey === 'SYN');
  assert.ok(synRow && synRow.matchedByAlias && synRow.bankCode === 'BANK_SYN' && synRow.bankPrice === 35);
  const unpRow = cmp.rows.find((r) => r.targetKey === 'UNP');
  assert.ok(unpRow && !unpRow.bankHasPrice && unpRow.bankPrice === null);

  // Select A (+5 €/m2 * 10 = +50 €, PLUS 1.5% on %QC in C1 = +0.75 €!) and SYN (+5 * 5 = +25 €), plus UNP (must be ignored!)
  const preview = previewBankPriceUpdate(target.budget, target.amounts, cmp, new Set(['A', 'SYN', 'UNP']));
  assert.ok(preview);
  assert.equal(preview.updatedCount, 2, 'unpriced UNP is safely ignored');
  // C1 before: A=200 + B=400 = 600, %QC=9.00 -> 609.00; C2 before: SYN=150 + UNP=80 = 230 -> PEM before = 839.00
  // C1 after: A=250 + B=400 = 650, %QC=9.75 -> 659.75; C2 after: SYN=175 + UNP=80 = 255 -> PEM after = 914.75
  assert.equal(preview.beforePem, 839);
  assert.equal(preview.afterPem, 914.75);
  assert.equal(preview.pemDelta, 75.75);

  assert.equal(store.edit(preview.change), null);
  const after = store.getState().read;
  assert.equal(after.amounts.pem, preview.afterPem, 'applied PEM matches preview to the exact cent');
  assert.equal(after.amounts.total, preview.afterTotal, 'applied Total matches preview to the exact cent');
  assert.equal(after.amounts.items.get('C2/UNP')?.price, 40, 'unpriced bank item never overwrote budget price');

  // Undo reverts all price updates in one step
  store.undoEdit();
  assert.equal(store.getState().read.amounts.pem, preview.beforePem);

  // Chapters helper includes root + C1 + C2
  assert.deepEqual(
    budgetChapters(target.budget).map((c) => c.id),
    ['', 'C1', 'C2']
  );
});

await test('large bank (20,000 items / multi-MB) search stays fast and session store enforces fit/overflow', async () => {
  // Build a synthetic ~2.5 MB BC3 bank with 20,000 items across 20 chapters
  const parts = [HEAD_BANK, '~C|BIG##||Banco Grande|0|'];
  const chRefs = [];
  for (let c = 1; c <= 20; c++) chRefs.push(`C${c}#\\1\\1\\`);
  parts.push(`~D|BIG##|${chRefs.join('')}|`);
  for (let c = 1; c <= 20; c++) {
    const refs = [];
    for (let i = 1; i <= 1000; i++) {
      const code = `P${c}_${i}`;
      refs.push(`${code}\\1\\1\\`);
      const alias = c === 17 && i === 42 ? '\\SINONIMO_UNICO' : '';
      parts.push(`~C|${code}${alias}|m2|Hormigón armado tipo ${c}-${i}|${(10 + (i % 90)).toFixed(2)}|`);
    }
    parts.push(`~C|C${c}#||Capítulo ${c}|0|~D|C${c}#|${refs.join('')}|`);
  }
  const bigBytes = utf8(parts.join('\n'));
  assert.ok(bigBytes.byteLength > 1_000_000, 'synthetic bank is multi-MB');
  const bigBank = parse(bigBytes);

  const t0 = performance.now();
  const many = searchBankRows(bigBank.budget, new Set(), 'hormigon', 200);
  const dt = performance.now() - t0;
  assert.ok(dt < 1500, `search across 20,000 items took ${dt.toFixed(1)} ms`);
  assert.equal(many.totalMatches, 20000);
  assert.equal(many.truncated, true);
  assert.ok(many.rows.length <= 200);

  const byAlias = searchBankRows(bigBank.budget, new Set(), 'sinonimo_unico', 50);
  assert.equal(byAlias.totalMatches, 1);
  assert.ok(byAlias.rows.some((r) => r.item.code === 'P17_42'));

  // Session persistence fit vs overflow in priceBankStore
  const memDb = new Map();
  let forceQuota = false;
  const persistence = {
    async loadAll() {
      return [...memDb.values()];
    },
    async save(entry, maxBytes) {
      if (forceQuota) return { saved: false, reason: 'quota' };
      let sum = 0;
      for (const [k, v] of memDb) if (k !== entry.id) sum += v.size;
      if (sum + entry.size > maxBytes) return { saved: false, reason: 'too-large' };
      memDb.set(entry.id, entry);
      return { saved: true };
    },
    async remove(id) {
      memDb.delete(id);
    }
  };

  const bankStore = createPriceBankStore({ reader: syncReader, persistence, maxSessionBytes: 50_000 });
  const smallId = await bankStore.openBytes('pequeno.bc3', utf8(BANK_BC3));
  const bigId = await bankStore.openBytes('grande.bc3', bigBytes);

  const state = bankStore.getState();
  assert.equal(state.banks.length, 2, 'both banks open simultaneously without closing each other');
  const small = state.banks.find((b) => b.id === smallId);
  const big = state.banks.find((b) => b.id === bigId);
  assert.equal(small.status, 'ready');
  assert.equal(small.savedInSession, true);
  assert.equal(big.status, 'ready');
  assert.equal(big.savedInSession, false);
  assert.equal(big.notSavedReason, 'too-large');

  // Quota error path
  forceQuota = true;
  const quotaId = await bankStore.openBytes('cuota.bc3', utf8(BANK_BC3));
  const quotaBank = bankStore.getState().banks.find((b) => b.id === quotaId);
  assert.equal(quotaBank.status, 'ready');
  assert.equal(quotaBank.savedInSession, false);
  assert.equal(quotaBank.notSavedReason, 'quota');

  // Restore in a fresh session only restores what fit (smallId)
  forceQuota = false;
  const freshStore = createPriceBankStore({ reader: syncReader, persistence, maxSessionBytes: 50_000 });
  await freshStore.restore();
  assert.equal(freshStore.getState().banks.length, 1);
  assert.equal(freshStore.getState().banks[0].name, 'pequeno.bc3');
  assert.equal(freshStore.getState().banks[0].savedInSession, true);

  // Closing removes from persistence
  freshStore.close(freshStore.getState().banks[0].id);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(memDb.size, 0);
});

console.log(`t248-price-banks-test: ${passed} passed`);
