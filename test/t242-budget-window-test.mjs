// The budget in its own window: what it shows is always what the viewer has, and no change is lost, repeated
// or applied to another budget. Run: node --experimental-strip-types test/t242-budget-window-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { evaluateCertification } = await import('../src/domain/cost/certification.ts');
const { createMemoryBroadcastHub, buildWindowUrl, openWindowChannelId } = await import('../src/domain/windowBridge.ts');
const { createBudgetStore, withCertification } = await import('../src/ui/stores/budgetStore.ts');
const B = await import('../src/ui/components/cost/budgetBridge.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(what, name) {
  for (let i = 0; i < 400; i++) {
    if (await what()) return;
    await wait(5);
  }
  assert.fail(`never: ${name}`);
}

const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const bc3 = ({ title = 'Obra', price = 10, items = ['P', 'Q'] } = {}) =>
  latin(
    `~V|x|FIEBDC-3/2020|p||ANSI||2|\n~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\EUR\\|\n~C|R##||${title}|0|\n~D|R##|A#\\1\\1\\|\n~C|A#||a|\n` +
      `~D|A#|${items.map((i) => `${i}\\1\\100\\`).join('')}|\n` + items.map((i) => `~C|${i}|m2|${i}|${price}|\n`).join('')
  );
const file = (options, name = 'a.bc3') => new File([bc3(options)], name);
const reader = async (bytes, charset) => readBudget(bytes, charset);
const cert = (number, quantities, date = '2026-03-31') => ({ number, date, quantities });

let channel = 0;
/** The viewer, with a store of its own, and its answer to the requests that matter here. */
function viewer(hub, id, store = createBudgetStore(reader)) {
  const keys = new WeakMap();
  const extra = { comparison: null, steps: null, marked: [], asked: [], open: [], docked: 0 };
  const transport = B.budgetHostTransport(id, hub);
  const collect = () => {
    const { source, read, base, undo, history, past, future, ...s } = store.getState();
    if (base && !keys.has(base)) keys.set(base, `${Math.random()}`);
    return {
      ...s, key: base ? keys.get(base) : null, source: read && source, canGoBack: undo !== null, certificationSteps: history.length, undoSteps: past.length, redoSteps: future.length, saving: false, fileNotice: null, picked: null,
      marked: extra.marked, steps: extra.steps, linking: false, linkReport: null, canUndoLinks: false, elements: null, hasModels: false,
      colors: 'item', comparison: extra.comparison, canPropose: false, notice: null, locale: 'gl'
    };
  };
  const host = B.createBudgetHost({
    transport, collect,
    draft: () => store.draft()?.patch ?? null,
    act(r) {
      extra.asked.push(r);
      if (r.do === 'select') store.select(r.id);
      else if (r.do === 'open') void store.open(r.file);
      else if (r.do === 'edit') {
        if (store.getState().revision === r.from) store.edit(r.change, r.to);
      } else if (r.do === 'undo-edit') store.undoEdit();
      else if (r.do === 'redo-edit') store.redoEdit();
      else if (r.do === 'undo-certification') store.undoCertification();
      else if (r.do === 'remove-certification') store.removeCertification(r.number);
      else if (r.do === 'edit-certification') {
        const now = store.getState().certifications.find((c) => c.number === r.edit.was);
        if (now) store.putCertification(B.applyEdit(now, r.edit), now.number);
      }
    },
    onDock: () => extra.docked++,
    onOpen: (open) => extra.open.push(open)
  });
  store.subscribe(host.changed);
  return { store, host, extra, transport };
}
function budgetWindow(hub, id, read = reader) {
  const transport = B.budgetWindowTransport(id, hub);
  const mirror = B.createBudgetMirror({ send: (m) => transport.send(m), read });
  const heard = [];
  transport.onMessage((m) => {
    heard.push(m);
    mirror.receive(m);
  });
  const ready = () => transport.send({ kind: 'ready', from: mirror.from, last: mirror.lastRequest() });
  ready();
  return { mirror, transport, heard, ready, state: mirror.getState, panel: mirror.panel };
}
const pair = async (options) => {
  const hub = createMemoryBroadcastHub();
  const id = `c${channel++}`;
  const v = viewer(hub, id);
  if (options !== null) await v.store.open(file(options));
  const w = budgetWindow(hub, id);
  if (options !== null) await until(() => w.state().read, 'read in the window');
  return { hub, id, v, w };
};

await test('the address of the window, and the planner keeps its own', () => {
  const url = new URL(buildWindowUrl('https://x.org/app/?model=1', 'budget', 'c 1'));
  assert.deepEqual([url.searchParams.get('view'), url.searchParams.get('channel')], ['budget', 'c 1']);
});

await test('the window reads the same budget, to the cent, and shows what the viewer has', async () => {
  const { v, w } = await pair({ price: 12.35 });
  assert.deepEqual(w.state().read, v.store.getState().read);
  assert.deepEqual([w.state().locale, w.state().source.name, w.state().behind], ['gl', 'a.bc3', false]);
  assert.equal(w.panel.getState().undo, null);
});

await test('an item chosen on either side is chosen on the other', async () => {
  const { v, w } = await pair({});
  w.panel.select('A/P');
  assert.equal(v.store.getState().selectedId, 'A/P');
  v.store.show('A/Q');
  await wait();
  assert.deepEqual([w.state().selectedId, w.state().shown], ['A/Q', 1]);
});

await test('two quick changes of a certification: neither undoes the other, though the viewer is slow', async () => {
  const { v, w } = await pair({});
  v.store.putCertification(cert(1, { 'A/P': 1, 'A/Q': 2 }));
  await wait();
  const now = () => w.state().certifications[0];
  assert.equal(w.panel.putCertification({ ...now(), quantities: { ...now().quantities, 'A/P': 50 } }, 1), true);
  assert.equal(now().quantities['A/P'], 50, 'seen at once');
  assert.equal(w.panel.putCertification({ ...now(), quantities: { ...now().quantities, 'A/Q': 60 } }, 1), true);
  await wait();
  assert.deepEqual(v.store.getState().certifications[0].quantities, { 'A/P': 50, 'A/Q': 60 });
  assert.deepEqual(w.state().certifications, v.store.getState().certifications);
  // An item that is no longer certified, and one step of undo for each change.
  w.panel.putCertification({ ...now(), quantities: { 'A/Q': 60 } }, 1);
  await wait();
  assert.deepEqual(v.store.getState().certifications[0].quantities, { 'A/Q': 60 });
  w.panel.undoCertification();
  await wait();
  assert.deepEqual(now().quantities, { 'A/P': 50, 'A/Q': 60 });
  assert.equal(w.panel.getState().history.length, v.store.getState().history.length);
});

await test('a state sent before the viewer knew of a change does not take it off the screen', async () => {
  const hub = createMemoryBroadcastHub();
  const sent = [];
  const mirror = B.createBudgetMirror({ send: (m) => sent.push(m), read: reader });
  const patch = { key: 'k', source: { name: 'a', charset: null, file: new Blob([bc3()]) }, certification: 1, certifications: { numbers: [1], changed: [cert(1, { 'A/P': 1 })] } };
  mirror.receive({ kind: 'state', all: true, done: { [mirror.from]: 0 }, patch });
  await until(() => mirror.getState().read, 'read');
  mirror.panel.putCertification(cert(1, { 'A/P': 9 }), 1);
  mirror.receive({ kind: 'state', all: false, done: { [mirror.from]: 0 }, patch: { selectedId: 'A/Q' } });
  assert.equal(mirror.getState().certifications[0].quantities['A/P'], 9);
  assert.equal(mirror.getState().selectedId, null);
  mirror.receive({ kind: 'state', all: false, done: { [mirror.from]: 1 }, patch: { certifications: { numbers: [1], changed: [cert(1, { 'A/P': 8 })] } } });
  assert.equal(mirror.getState().certifications[0].quantities['A/P'], 8, 'in the end, what the viewer says');
  assert.equal(mirror.getState().selectedId, 'A/Q');
  assert.ok(hub);
});

await test('a change of another tab meanwhile is not undone by one of the window', async () => {
  const { v, w } = await pair({});
  v.store.putCertification(cert(1, { 'A/P': 1, 'A/Q': 2 }));
  await wait();
  const seen = w.state().certifications[0];
  // The other tab changes Q, and the window does not know yet when it changes P.
  v.store.receiveCertifications([cert(1, { 'A/P': 1, 'A/Q': 77 })]);
  w.panel.putCertification({ ...seen, quantities: { ...seen.quantities, 'A/P': 5 } }, 1);
  await wait();
  assert.deepEqual(v.store.getState().certifications[0].quantities, { 'A/P': 5, 'A/Q': 77 });
  assert.deepEqual(w.state().certifications[0].quantities, { 'A/P': 5, 'A/Q': 77 });
  // One that the other tab has removed does not come back with a single item in it.
  v.store.removeCertification(1);
  w.panel.putCertification({ ...w.state().certifications[0], quantities: { 'A/P': 6, 'A/Q': 77 } }, 1);
  await wait();
  assert.deepEqual([v.store.getState().certifications, w.state().certifications], [[], []]);
});

await test('a number that is taken is refused at once; a date typed digit by digit is one step of undo', async () => {
  const { v, w } = await pair({});
  v.store.putCertification(cert(1, { 'A/P': 1 }));
  v.store.putCertification(cert(2, { 'A/P': 2 }));
  await wait();
  const asked = v.extra.asked.length;
  assert.equal(w.panel.putCertification(cert(1, { 'A/P': 2 }), 2), false);
  assert.equal(v.extra.asked.length, asked);
  const steps = v.store.getState().history.length;
  for (const date of ['0002-04-30', '0020-04-30', '0202-04-30', '2026-04-30']) {
    const now = w.state().certifications[1];
    w.panel.putCertification({ ...now, date }, 2);
    await wait();
  }
  assert.equal(v.store.getState().certifications[1].date, '2026-04-30');
  assert.equal(v.store.getState().history.length, steps + 1);
  assert.equal(withCertification([cert(1, {})], cert(1, {}), null), null);
});

await test('budget replaced: a change of the old one does not reach the new one, nor are they mixed on screen', async () => {
  const hub = createMemoryBroadcastHub();
  const v = viewer(hub, 'swap');
  await v.store.open(file({ title: 'Obra' }));
  v.store.putCertification(cert(1, { 'A/P': 10 }));
  const w = budgetWindow(hub, 'swap', async (bytes, charset) => {
    await wait(30);
    return readBudget(bytes, charset);
  });
  await until(() => w.state().read, 'read');
  const pemOf = ({ read, certifications }) => evaluateCertification(read.budget, read.amounts, certifications[0]).cumulativePem;
  const amounts = [];
  w.mirror.subscribe((s) => s.read && s.certifications.length && amounts.push(pemOf(s)));
  // The same project with other prices: its certifications go on.
  await v.store.open(file({ title: 'Obra', price: 20 }, 'b.bc3'));
  await wait();
  assert.deepEqual([w.state().behind, w.state().reading, w.state().source.name], [true, 'b.bc3', 'a.bc3']);
  const attended = v.extra.asked.length;
  w.panel.putCertification(cert(1, { 'A/P': 99 }), 1);
  await wait();
  assert.equal(v.extra.asked.length, attended, 'it was asked of the old budget');
  await until(() => !w.state().behind, 'the new one');
  assert.equal(v.store.getState().certifications[0].quantities['A/P'], 10);
  assert.deepEqual([w.state().source.name, pemOf(w.state())], ['b.bc3', 200]);
  assert.ok(!amounts.includes(1980), 'never the quantities of one with the prices of the other');
});

await test('budget replaced while the window still reads the one before: only the last one is shown', async () => {
  const hub = createMemoryBroadcastHub();
  const id = 'slow';
  const v = viewer(hub, id);
  await v.store.open(file({ items: ['OLD'] }, 'old.bc3'));
  const shown = [];
  const w = budgetWindow(hub, id, async (bytes, charset) => {
    const result = readBudget(bytes, charset);
    // The first takes longer than the second.
    await wait(result.value.budget.concepts.OLD ? 80 : 5);
    return result;
  });
  w.mirror.subscribe((s) => s.read && shown.push(s.source.name));
  await wait(10);
  await v.store.open(file({ items: ['NEW'], title: 'Otra' }, 'new.bc3'));
  await wait(150);
  assert.deepEqual([...new Set(shown)], ['new.bc3']);
  assert.ok(w.state().read.budget.concepts.NEW);
  v.store.close();
  await wait();
  assert.deepEqual([w.state().read, w.state().source, w.state().behind], [null, null, false]);
});

await test('a file opened from the window opens in the viewer, and one that is no BC3 is told', async () => {
  const { v, w } = await pair(null);
  w.panel.open(file({}, 'c.bc3'));
  await until(() => w.state().read, 'opened');
  assert.equal(v.store.getState().source.name, 'c.bc3');
  w.panel.open(new File(['photo'], 'photo.bc3'));
  await until(() => w.state().error, 'told');
  assert.deepEqual(w.state().error, { name: 'photo.bc3', notBc3: true });
  assert.ok(w.state().read, 'the one before stays');
});

await test('a budget that the window cannot read is told, and the notice can be closed', async () => {
  const hub = createMemoryBroadcastHub();
  const v = viewer(hub, 'bad');
  await v.store.open(file({}));
  const w = budgetWindow(hub, 'bad', async () => ({ ok: false, notBc3: false }));
  await until(() => w.state().error, 'told');
  assert.equal(w.state().error.name, 'a.bc3');
  w.panel.dismissError();
  await wait();
  assert.equal(w.state().error, null);
});

await test('the viewer is loaded again: the window goes on with the new page and its changes are attended to', async () => {
  const { hub, id, v, w } = await pair({});
  w.panel.select('A/P');
  w.panel.select('A/Q');
  await wait();
  v.host.dispose();
  assert.equal(w.heard.at(-1).kind, 'host-closing');
  const again = viewer(hub, id);
  w.transport.send({ kind: 'ping', from: w.mirror.from });
  assert.equal(w.heard.at(-1).kind, 'pong');
  w.ready();
  assert.equal(w.state().read, null);
  await again.store.open(file({ price: 30 }));
  await until(() => w.state().read, 'read again');
  assert.equal(w.state().read.amounts.pem, 6000);
  w.panel.select('A/P');
  await wait();
  assert.deepEqual([again.store.getState().selectedId, w.state().selectedId], ['A/P', 'A/P']);
});

await test('found again without having changed, the budget is not read twice', async () => {
  const { w } = await pair({});
  const { read } = w.state();
  w.ready();
  await wait(20);
  assert.equal(w.state().read, read);
});

await test('two windows of the same budget: each one gets its answer, and closing one leaves the other', async () => {
  const { hub, id, v, w } = await pair({});
  const other = budgetWindow(hub, id);
  await until(() => other.state().read, 'read');
  other.panel.select('A/P');
  w.panel.select('A/Q');
  await wait();
  assert.deepEqual([w.state().selectedId, other.state().selectedId], ['A/Q', 'A/Q']);
  other.transport.send({ kind: 'closing', from: other.mirror.from });
  assert.equal(v.extra.open.at(-1), true);
  w.transport.send({ kind: 'closing', from: w.mirror.from });
  assert.equal(v.extra.open.at(-1), false);
});

await test('only what changes travels', async () => {
  const { v, w } = await pair({});
  v.store.putCertification(cert(1, { 'A/P': 1 }));
  v.store.putCertification(cert(2, { 'A/P': 2 }));
  await wait();
  w.heard.length = 0;
  v.store.select('A/P');
  await wait();
  assert.deepEqual(w.heard.map((m) => Object.keys(m.patch)), [['selectedId']]);
  v.store.putCertification(cert(2, { 'A/P': 3 }), 2);
  await wait();
  assert.deepEqual(w.heard.at(-1).patch.certifications.changed.map((c) => c.number), [2]);
  assert.deepEqual(w.state().certifications, v.store.getState().certifications);
  v.host.changed();
  await wait();
  assert.equal(w.heard.length, 2, 'nothing has changed');
});

await test('60,000 rows of a comparison arrive whole, in parts; one that is replaced never mixes', async () => {
  const { v, w } = await pair({});
  const result = (n, tag) => ({ rows: Array.from({ length: n }, (_, i) => ({ itemId: `${tag}${i}`, guids: [] })), summary: { totalItems: n } });
  v.extra.comparison = { status: 'done', result: result(60_000, 'a') };
  v.host.changed();
  await wait(1);
  v.extra.comparison = { status: 'done', result: result(5_001, 'b') };
  v.host.changed();
  await until(() => w.state().comparison?.status === 'done', 'arrived');
  await wait(50);
  const { rows } = w.state().comparison.result;
  assert.equal(rows.length, 5_001);
  assert.ok(rows.every((r, i) => r.itemId === `b${i}`));
  v.extra.comparison = { status: 'done', result: result(60_000, 'c') };
  v.host.changed();
  await until(() => w.state().comparison.result?.rows.length === 60_000, 'the big one');
  assert.ok(Math.max(...w.heard.filter((m) => m.kind === 'rows').map((m) => m.rows.length)) <= 2000);
  v.extra.comparison = { status: 'done', result: result(0, 'd') };
  v.host.changed();
  await until(() => w.state().comparison.result?.rows.length === 0, 'an empty one');
});

await test('random changes on both sides end the same on both', async () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const { v, w } = await pair({});
  v.store.putCertification(cert(1, {}));
  v.store.putCertification(cert(2, {}));
  await wait();
  for (let i = 0; i < 400; i++) {
    const side = random(2) ? w.panel : v.store;
    const list = side.getState().certifications;
    const now = list[random(list.length)];
    if (now) {
      const quantities = { ...now.quantities };
      const id = ['A/P', 'A/Q'][random(2)];
      if (random(4) === 0) delete quantities[id];
      else quantities[id] = random(1000) / 10;
      side.putCertification({ ...now, quantities }, now.number);
    }
    if (random(9) === 0) side.undoCertification();
    if (random(3) === 0) await wait();
  }
  await wait();
  assert.deepEqual(w.state().certifications, v.store.getState().certifications);
  assert.equal(w.state().certification, v.store.getState().certification);
});

await test('the channel outlives a reload of the tab, but a copy of the tab gets its own', () => {
  const kept = new Map();
  const listeners = new Map();
  globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, x) => kept.set(k, x), removeItem: (k) => kept.delete(k) };
  globalThis.window = { addEventListener: (k, f) => listeners.set(k, f), removeEventListener: (k) => listeners.delete(k) };
  const first = openWindowChannelId();
  assert.equal(kept.size, 0, 'nothing for a copy to take');
  assert.notEqual(openWindowChannelId().id, first.id);
  kept.clear();
  const { id } = openWindowChannelId();
  listeners.get('pagehide')();
  assert.equal(openWindowChannelId().id, id, 'loaded again');
  assert.equal(kept.size, 0);
  delete globalThis.sessionStorage;
  assert.ok(openWindowChannelId().id, 'blocked storage is no error');
  delete globalThis.window;
});

await test('what is changed in the window is at once in it and then in the viewer, and the same', async () => {
  const { v, w } = await pair({});
  v.store.putCertification(cert(1, { 'A/P': 40 }));
  await until(() => w.state().certifications.length === 1, 'the certification');
  w.panel.select('A/P');
  assert.equal(w.panel.edit({ do: 'code', key: 'A', code: '01' }), null);
  assert.equal(w.panel.edit({ do: 'price', id: '01/P', price: 12 }), null);
  assert.equal(w.panel.edit({ do: 'price', id: 'A/P', price: 12 }), 'notFound');
  assert.equal(w.state().read.amounts.pem, 2200);
  assert.deepEqual(w.state().certifications[0].quantities, { '01/P': 40 });
  assert.equal(w.state().selectedId, '01/P');
  await until(() => v.store.getState().read.amounts.pem === 2200, 'the viewer');
  await until(() => w.state().past.length === 2 && w.state().effect.certified, 'what the viewer says');
  const same = () => {
    assert.deepEqual(w.state().read.budget, v.store.getState().read.budget);
    assert.equal(w.state().read.amounts.pem, v.store.getState().read.amounts.pem);
    assert.equal(w.state().revision, v.store.getState().revision);
    assert.deepEqual(w.state().certifications, [...v.store.getState().certifications]);
    assert.equal(w.state().behind, false);
  };
  same();
  w.panel.undoEdit();
  w.panel.undoEdit();
  await until(() => w.state().revision === null, 'undone');
  same();
  w.panel.redoEdit();
  await until(() => w.state().revision !== null, 'done again');
  same();
});

await test('the viewer and the window change it at the same time: both end with what the viewer has', async () => {
  const { v, w, hub, id } = await pair({});
  v.store.edit({ do: 'price', id: 'A/Q', price: 7 });
  w.panel.edit({ do: 'price', id: 'A/P', price: 12 });
  await until(() => w.state().revision === v.store.getState().revision && !w.state().behind, 'the same revision');
  assert.deepEqual(w.state().read.budget, v.store.getState().read.budget);
  assert.equal(w.state().read.amounts.pem, 1700);
  // And a window that opens now begins with the changes.
  const other = budgetWindow(hub, id);
  await until(() => other.state().read, 'the other window');
  assert.equal(other.state().read.amounts.pem, 1700);
});

console.log(`t242: ${passed} passed`);
