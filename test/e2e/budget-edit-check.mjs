// Browser E2E check of the budget editor: with the keyboard, the mouse and the clipboard, saved to a file, after a
// reload, in its own window, in a small screen and with 60,000 items.
// Usage: node budget-edit-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../../scripts/lib/ts-resolve.mjs';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

registerTsResolve();
const { readBudget } = await import('../../src/domain/cost/readBudget.ts');

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');
const PLAN = readFileSync(path.join(FIXTURES, 'building-5d.plan.json'), 'utf8');
const DOWNLOADS = path.resolve(outDir, `edit-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });
const BIG = path.resolve(outDir, `edit-${mode}-big.bc3`);
{
  // 60000 items.
  const out = ['~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Grande|0|'];
  let chapters = '';
  for (let c = 0; c < 200; c++) {
    let items = '';
    for (let i = 0; i < 300; i++) {
      items += `${c}.${i}\\1\\2\\`;
      out.push(`~C|${c}.${i}|m2|Partida ${c}-${i}|3.5|~T|${c}.${i}|${'Texto de la partida. '.repeat(20)}|`);
    }
    out.push(`~C|c${c}#||Cap ${c}|0|~D|c${c}#|${items}|`);
    chapters += `c${c}#\\1\\1\\`;
  }
  writeFileSync(BIG, `${out.join('')}~D|R##|${chapters}|`, 'latin1');
}

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9620 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-edit-${mode}`) });
const errors = [];
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const euros = (value) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', useGrouping: true }).format(Number(value));

async function page(url) {
  const cdp = await connect(url);
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
  cdp.on('Runtime.consoleAPICalled', (p) => p.type === 'error' && errors.push(p.args.map((a) => a.value ?? a.description).join(' ')));
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const ev = cdp.evaluate;
  return {
    cdp, ev,
    async waitFor(expr, timeout = 30000) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        try {
          const v = await ev(expr);
          if (v) return v;
        } catch {}
        await sleep(100);
      }
      throw new Error('timeout ' + expr);
    },
    click: (id) => ev(`document.querySelector('${q(id)}').click(); true`),
    clickItem: (id) => ev(`document.querySelector('${q('budget-row')}[data-item-id="${id}"] button[aria-pressed]').click(); true`),
    /** As a click of the user: without it the browser opens no window. */
    press: (id) => cdp.send('Runtime.evaluate', { expression: `document.querySelector('${q(id)}').click()`, userGesture: true }),
    text: (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`),
    async setFile(selector, file) {
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    },
    set: (selector, value) =>
      ev(`(() => { const el = document.querySelector('${selector}'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    /** As a person at the keyboard. */
    async key(name, { ctrl, shift, alt } = {}) {
      const codes = { Enter: 13, Tab: 9, Escape: 27, Delete: 46, Insert: 45, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, F2: 113, ' ': 32 };
      const modifiers = (alt ? 1 : 0) + (ctrl ? 2 : 0) + (shift ? 8 : 0);
      const text = name === 'Enter' ? '\r' : name.length === 1 && !ctrl && !alt ? name : undefined;
      const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
      const commands = { c: ['copy'], x: ['cut'], v: ['paste'] }[ctrl ? name : ''];
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, windowsVirtualKeyCode: code, modifiers, ...(text ? { text } : {}), ...(commands ? { commands } : {}) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, windowsVirtualKeyCode: code, modifiers });
    },
    async type(text) {
      for (const char of text) await this.key(char);
    },
    /** Presses a cell with the mouse, where it is. */
    async cell(row, column, { ctrl, shift, times = 1 } = {}) {
      const where = () => ev(`(async () => { const c = document.querySelector('${row} [data-col="${column}"]'); c.scrollIntoView({ block: 'nearest' }); await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); const r = c.getBoundingClientRect(); return [r.right - 5, r.y + r.height / 2]; })()`);
      // Where it stays, and not where it was while the panels were still moving.
      let at = await where();
      for (let i = 0; i < 20; i++) {
        const now = await where();
        if (now.join() === at.join()) break;
        at = now;
      }
      for (let i = 1; i <= times; i++) for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: i, modifiers: (ctrl ? 2 : 0) + (shift ? 8 : 0) });
      }
    },
    async shot(name) {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(outDir, `edit-${mode}-${name}.png`), Buffer.from(data, 'base64'));
    }
  };
}
const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
/** The window that the viewer has just opened. */
async function popup(view) {
  for (let i = 0; i < 100; i++) {
    const found = (await targets()).find((t) => t.type === 'page' && t.url.includes(`view=${view}`));
    if (found) return page(found.webSocketDebuggerUrl);
    await sleep(100);
  }
  throw new Error(`no ${view} window`);
}
const opened = async (view) => (await targets()).some((t) => t.type === 'page' && t.url.includes(`view=${view}`));
/** Long tasks: nothing moves while one runs. */
const WATCH = `(() => { window.__worst = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__worst = Math.max(window.__worst, e.duration); }).observe({ type: 'longtask' }); return true; })()`;
const row = (id) => `[data-testid="budget-row"][data-item-id="${id}"]`;
const line = (n) => `[data-testid="budget-lines"] [data-testid="budget-line"]:nth-child(${n})`;
const near = (a, b) => Math.abs(a - b) < 0.005;

let main;
try {
  main = await page(wsUrl);
  await applyMode(main.cdp.send, mode);
  const store = (expr) => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const { schedule4dStore: p } = await import('/src/ui/stores/schedule4dStore.ts'); const s = b.getState(); return ${expr}; })()`);
  const pem = () => store('s.read.amounts.pem');
  const amount = (id) => store(`s.read.amounts.items.get('${id}')?.amount ?? null`);
  /** Read, and not only on its way. */
  const isOpen = (name) => main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => { const s = b.getState(); return !!s.read && s.source.name.endsWith('${name}'); })`, 60000);
  const codes = () => store(`s.read.budget.root.children.map((c) => [c.code, c.children.map((i) => i.code)])`);
  await main.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }).catch(() => main.cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }));
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));

  // From nothing, without the mouse.
  await main.click('budget-maximise');
  await main.click('budget-new');
  await main.waitFor(has('budget-new-dialog'));
  await main.type('Casa');
  await main.key('Enter');
  await main.waitFor(`${has('budget-edit-bar')} && !${has('budget-new-dialog')}`);
  await isOpen('Casa.bc3');
  await main.click('budget-add-chapter');
  await main.waitFor(has('budget-cell-input'));
  await main.type('Muros');
  await main.key('Enter');
  await main.key('Insert');
  await main.waitFor(has('budget-cell-input'));
  await main.type('Ladrillo');
  await main.key('Tab');
  await main.type('12,5');
  await main.key('Tab');
  await main.type('30');
  await main.key('Enter');
  check('BE1 a new budget, with a chapter and an item, is made with the keyboard alone', near(await pem(), 375) && JSON.stringify(await codes()) === '[["01",["01.01"]]]', { pem: await pem(), codes: await codes(), problem: await main.text('budget-edit-problem') });
  await main.shot('new');
  await main.key('z', { ctrl: true });
  const undone = await pem();
  await main.key('y', { ctrl: true });
  check('BE2 undo and redo with the keyboard', undone === 0 && near(await pem(), 375), { undone, again: await pem() });

  // The budget of the building, with its plan and a certification.
  await main.setFile(q('budget-file'), BC3);
  await isOpen('building-5d.bc3');
  const offered = await main.text('budget-undo');
  await main.ev(`import('/src/ui/stores/schedule4dStore.ts').then(({ schedule4dStore: p }) => { p.setSchedule(JSON.parse(${JSON.stringify(PLAN)})); return true; })`);
  await store(`(b.putCertification({ number: 1, date: '2027-01-31', quantities: { '01/01.01': 2, '02/02.02': 50 } }), true)`);
  const links = () => store(`p.getState().schedule.steps.flatMap((t) => (t.cost_links ?? []).map((l) => l.item_id)).sort()`);
  await store(`(p.upsertStep({ ...p.getState().schedule.steps[0], cost_links: [{ item_id: '01/01.01', share: 1 }] }), true)`);
  const before = { pem: await pem(), links: await links(), certified: await store(`s.certifications[0].quantities`) };
  check('BE3 opening another file over a budget that no file has offers the way back', !!offered && before.links.includes('01/01.01'), { offered, links: before.links });

  await main.cell(row('01'), 'code', { times: 2 });
  await main.waitFor(has('budget-cell-input'));
  await main.key('End');
  for (let i = 0; i < 2; i++) await main.ev(`(() => { const i = document.querySelector('${q('budget-cell-input')}'); i.setSelectionRange(0, i.value.length); return true; })()`);
  await main.type('CIM');
  await main.key('Enter');
  /** Where the keyboard is, and whether the detail is open. */
  const place = () => main.ev(`[[...document.querySelectorAll('${q('budget-row')} [data-col]')].filter((e) => /current/.test(e.className)).map((e) => e.closest('[data-item-id]').dataset.itemId + ':' + e.dataset.col).join(), ${has('budget-detail')}]`);
  const below = await place();
  const renamed = { links: await links(), certified: await store(`s.certifications[0].quantities`), pem: await pem() };
  await main.key('z', { ctrl: true });
  const back = { links: await links(), certified: await store(`s.certifications[0].quantities`), pem: await pem() };
  check('BE4 a new code takes the tasks and what is certified along, and undoing brings all back',
    renamed.links.includes('CIM/01.01') && renamed.certified['CIM/01.01'] === 2 && renamed.pem === before.pem && JSON.stringify(back) === JSON.stringify({ links: before.links, certified: before.certified, pem: before.pem }), { renamed, back });

  // The cursor was lost: it went to the first row, and what was typed next, to another item.
  const again = await place();
  await sleep(300);
  const later = await place();
  await main.cell(row('02/02.01'), 'code', { times: 2 });
  await main.waitFor(has('budget-cell-input'));
  await main.ev(`document.querySelector('${q('budget-cell-input')}').select(); true`);
  await main.type('A1');
  await main.key('Enter');
  await main.type('A2');
  await main.key('Enter');
  const inARow = await codes();
  await main.key('z', { ctrl: true });
  await main.key('z', { ctrl: true });
  check('BE4b after a new code Enter goes to the row below, and undoing stays in its row with the detail open',
    String(below) === 'CIM/01.01:code,true' && String(again) === '01:code,true' && String(later) === String(again) && JSON.stringify(inARow).includes('["02",["A1","A2"]]') && (await pem()) === before.pem,
    { below, again, later, inARow });

  // The first press moved the table, or opened the detail: the second one was on another item.
  await main.click('budget-maximise');
  const typingIn = () => main.ev(`document.querySelector('${q('budget-cell-input')}')?.closest('[data-item-id]').dataset.itemId ?? null`);
  const doublePress = async (id, { detail }) => {
    await main.key('Escape');
    await store(`(b.select(${detail ? "'01'" : 'null'}), true)`);
    await main.waitFor(`${has('budget-detail')} === ${detail}`);
    // The row is half hidden at the bottom. What is pressed is where it was before the first press.
    const at = await main.ev(`(async () => {
      const [table, cell] = [document.querySelector('${q('budget-table')}'), document.querySelector('${row(id)} [data-col="price"]')];
      const frames = async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
      await frames();
      table.scrollTop += cell.getBoundingClientRect().top + 13 - table.getBoundingClientRect().top - table.clientHeight;
      await frames();
      const r = cell.getBoundingClientRect();
      return [r.right - 5, r.top + 6];
    })()`);
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) await main.cdp.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount });
      await main.ev('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    }
    return typingIn();
  };
  const pressedAt = [await doublePress('03/03.01', { detail: true }), await doublePress('03/03.01', { detail: false })];
  await main.key('Escape');
  await main.click('budget-maximise');
  check('BE4c a double press on a row at the edge, or with the detail closed, types in that row', pressedAt.join() === '03/03.01,03/03.01', { pressedAt });

  // Prices, and figures that are not.
  await main.cell(row('02/02.02'), 'price');
  await main.type('70,5');
  await main.key('Enter');
  const said = await main.text('budget-effect');
  const dearer = await amount('02/02.02');
  await main.cell(row('02/02.02'), 'price');
  await main.type('7x');
  await main.key('Enter');
  const problem = await main.text('budget-edit-problem');
  await main.key('Escape');
  check('BE5 a price changes its amount and says what it does to the certification; text is no price',
    near(dearer, 11139) && said.includes('certificación') && !!problem && (await amount('02/02.02')) === dearer, { dearer, said, problem });

  // Lines from a spreadsheet, over those of the item.
  await main.cell(row('04/04.02'), 'summary');
  await main.waitFor(has('budget-lines'));
  await main.shot('lines');
  const paste = (text, where) => main.ev(`(() => { const d = new DataTransfer(); d.setData('text/plain', ${JSON.stringify(text)}); document.querySelector('${q(where)}').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
  await main.cell(line(1), 'comment');
  await paste('Eje A\t2\t3,5\r\nEje B\t1\t1.250,25\r\n', 'budget-lines');
  const pasted = await store(`(() => { const i = s.read.budget.root.children[3].children[1]; return [i.quantity, i.lines.length]; })()`);
  await paste('Eje C\t2\tdos\r\n', 'budget-lines');
  const refused = [await main.text('budget-edit-problem'), await store(`s.read.budget.root.children[3].children[1].lines.length`)];
  await main.cell(line(3), 'comment');
  await main.type('=a*b/2');
  await main.key('Tab');
  await main.type('4');
  await main.key('Tab');
  await main.type('5');
  await main.key('Enter');
  const formula = await store(`s.read.budget.root.children[3].children[1].quantity`);
  await main.shot('formula');
  check('BE6 lines pasted from a spreadsheet and a formula; one wrong figure and nothing is pasted',
    near(pasted[0], 1257.25) && pasted[1] === 2 && !!refused[0] && refused[1] === 2 && near(formula, 1267.25), { pasted, refused, formula, lines: await store(`s.read.budget.root.children[3].children[1].lines`) });

  // Breakdown.
  await main.cell(row('01/01.01'), 'summary');
  await main.waitFor(has('budget-tab-breakdown'));
  await main.click('budget-tab-breakdown');
  await main.waitFor(has('budget-breakdown'));
  const priceBefore = await store(`s.read.amounts.items.get('01/01.01').price`);
  await main.click('budget-part-add');
  await main.type('MO9');
  await main.key('Tab');
  await main.shot('breakdown');
  await main.cell(`[data-testid="budget-breakdown"] [data-testid="budget-part"]:nth-child(4)`, 'price');
  await main.type('10');
  await main.key('Enter');
  const priceAfter = await store(`s.read.amounts.items.get('01/01.01').price`);
  check('BE7 a new material in a breakdown makes the price dearer', near(priceAfter - priceBefore, 10), { priceBefore, priceAfter, problem: await main.text('budget-edit-problem') });

  // Something certified and linked is not deleted without asking.
  await main.cell(row('01/01.01'), 'summary');
  const whole = await pem();
  await main.key('Delete');
  await main.waitFor(has('budget-delete-dialog'));
  const question = await main.text('budget-delete-dialog');
  await main.key('Escape');
  await main.waitFor(`!${has('budget-delete-dialog')}`);
  const kept = await pem();
  await main.key('Delete');
  await main.waitFor(has('budget-delete-dialog'));
  await main.click('budget-delete-confirm');
  const gone = { item: await amount('01/01.01'), links: await links(), certified: await store(`s.certifications[0].quantities`) };
  await main.key('z', { ctrl: true });
  const returned = { pem: await pem(), links: await links(), certified: await store(`s.certifications[0].quantities`) };
  check('BE8 deleting something certified and linked asks first, and undoing brings everything back',
    question.includes('certificado') && question.includes('tareas') && kept === whole && gone.item === null && !gone.links.includes('01/01.01') && !('01/01.01' in gone.certified) &&
      returned.pem === whole && returned.links.includes('01/01.01') && returned.certified['01/01.01'] === 2, { question, gone, returned });

  // Cut and paste to another chapter, and copies.
  await main.cell(row('03/03.02'), 'summary');
  await main.key('x', { ctrl: true });
  await main.cell(row('04'), 'summary');
  await main.key('v', { ctrl: true });
  const moved = await codes();
  await main.cell(row('04/04.01'), 'summary');
  await main.key('c', { ctrl: true });
  await main.key('v', { ctrl: true });
  const copied = await codes();
  await main.key('ArrowUp', { alt: true });
  const lifted = await codes();
  check('BE9 rows are cut, copied, pasted and moved with the keyboard', moved[3][1].includes('03.02') && !moved[2][1].includes('03.02') && copied[3][1].length === moved[3][1].length + 1 && String(lifted[3]) !== String(copied[3]), { moved, copied, lifted });

  // To an amount.
  await main.click('budget-adjust');
  await main.waitFor(has('budget-adjust-dialog'));
  await main.type('50000');
  await main.click('budget-adjust-calculate');
  await main.waitFor(has('budget-adjust-result'));
  const adjusted = { reached: await main.text('budget-adjust-reached'), gap: await main.text('budget-adjust-gap'), untouched: await pem() };
  await main.shot('adjust');
  await main.click('budget-adjust-apply');
  await main.waitFor(`!${has('budget-adjust-dialog')}`);
  const reached = await pem();
  check('BE10 adjusting shows the result before applying it', euros(reached) === adjusted.reached && adjusted.untouched !== reached && Math.abs(reached - 50000) < 5, { adjusted, reached });

  // To a file, which is read here again.
  const unsaved = await main.ev(`document.querySelector('${q('budget-save')}').hasAttribute('data-unsaved')`);
  await main.key('s', { ctrl: true });
  const file = path.join(DOWNLOADS, 'building-5d.bc3');
  for (let i = 0; i < 100 && !existsSync(file); i++) await sleep(100);
  await main.waitFor(has('budget-file-notice'));
  await sleep(300);
  const written = readBudget(new Uint8Array(readFileSync(file))).value;
  const now = await store(`[s.read.amounts.pem, s.read.amounts.total, s.read.amounts.items.size]`);
  // What went well is not said in the colour of a warning.
  const plain = await main.ev(`(() => { const p = document.querySelector('${q('budget-file-notice')}'); const probe = p.appendChild(document.createElement('i')); probe.style.color = 'var(--status-warn)'; const warn = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(p).color !== warn; })()`);
  check('BE11 the saved file has the same money, and the sign of unsaved changes goes',
    unsaved && plain && String([written.amounts.pem, written.amounts.total, written.amounts.items.size]) === String(now) && !(await main.ev(`document.querySelector('${q('budget-save')}').hasAttribute('data-unsaved')`)),
    { unsaved, now, notice: await main.text('budget-file-notice') });

  // Another session goes on from here.
  await main.cell(row('02/02.02'), 'price');
  await main.type('60');
  await main.key('Enter');
  const last = await store(`[s.read.amounts.pem, s.revision, JSON.stringify(s.certifications)]`);
  await sleep(900);
  await main.cdp.send('Page.reload');
  await main.waitFor(`!!window.__gubim_dev__`);
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => !!b.getState().read)`);
  const next = await store(`[s.read.amounts.pem, s.revision, JSON.stringify(s.certifications)]`);
  check('BE12 after a reload the changes are there, still unsaved', String(next) === String(last) && (await store('s.saved !== s.revision')), { last: last.slice(0, 2), next: next.slice(0, 2) });

  // In its own window.
  await main.waitFor(`document.querySelector('.tab-s4d')`);
  if (!(await main.ev(has('budget-detach')))) {
    await main.ev(`document.querySelector('.tab-s4d').click(); true`);
    await main.waitFor(has('open-budget'));
    await main.click('open-budget');
  }
  await main.waitFor(has('budget-detach'));
  await main.press('budget-detach');
  const win = await popup('budget');
  await win.waitFor(has('budget-totals'));
  await win.waitFor(`document.querySelector('${q('budget-pem')}').textContent === ${JSON.stringify(euros(last[0]))}`);
  await win.click('budget-edit');
  await win.waitFor(has('budget-edit-bar'));
  await win.cell(row('01'), 'code');
  await win.type('ZAP');
  await win.key('Enter');
  await win.cell(row('02/02.02'), 'price');
  await win.type('61');
  await win.key('Enter');
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().read.amounts.items.get('02/02.02').price === 61)`);
  const there = await store(`[s.read.budget.root.children[0].id, s.certifications[0].quantities['ZAP/01.01'], s.read.amounts.pem]`);
  const here = await win.text('budget-pem');
  await win.key('z', { ctrl: true });
  await win.key('z', { ctrl: true });
  await win.waitFor(`document.querySelector('${q('budget-pem')}').textContent === ${JSON.stringify(euros(last[0]))} && !!document.querySelector('${row('01')}')`);
  await sleep(300);
  check('BE13 what is changed in the window is changed in the viewer, and undone too',
    there[0] === 'ZAP' && there[1] === 2 && euros(there[2]) === here && (await pem()) === last[0] && (await store('s.read.budget.root.children[0].id')) === '01', { there, here });

  // Languages and a small screen.
  const languages = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/ui/stores/workspaceStore.ts').then(({ workspaceStore: w }) => { w.setLocale('${locale}'); return true; })`);
    await win.waitFor(`document.documentElement.lang.startsWith('${locale}')`);
    languages[locale] = await win.text('budget-edit-bar');
  }
  await win.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const small = await win.ev(`(() => { const t = document.querySelector('${q('budget-table')}').getBoundingClientRect(); return { wide: document.documentElement.scrollWidth > innerWidth, rows: Math.round(Math.min(t.bottom, innerHeight) - t.top) }; })()`);
  await win.shot('800');
  await win.click('budget-adjust');
  await win.waitFor(has('budget-adjust-dialog'));
  const fits = await win.ev(`(() => { const r = document.querySelector('${q('budget-adjust-apply')}').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth && r.width > 0; })()`);
  await win.shot('800-adjust');
  await win.key('Escape');
  await win.cdp.send('Emulation.clearDeviceMetricsOverride');
  check('BE14 it speaks three languages and fits in 800x600', new Set(Object.values(languages)).size === 3 && !small.wide && small.rows > 100 && fits, { small, fits });

  // 60,000 items.
  // It closes its own window, maybe before it answers.
  await win.click('budget-dock-btn').catch(() => {});
  await main.waitFor(has('budget-totals'));
  // Rows cut in a budget that is no longer there.
  if (!(await main.ev(has('budget-edit-bar')))) await main.click('budget-edit');
  await main.waitFor(`!!document.querySelector('${row('03/03.01')} [data-col="summary"]')`);
  await main.cell(row('03/03.01'), 'summary');
  await main.key('x', { ctrl: true });
  await main.setFile(q('budget-file'), BC3);
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => { const s = b.getState(); return s.reading === null && s.revision === null; })`);
  const fresh = await codes();
  await main.cell(row('04'), 'summary');
  await main.key('v', { ctrl: true });
  if (await main.ev(has('budget-conflict-dialog'))) await main.click('budget-conflict-rename');
  const after = await codes();
  check('BE17 what was cut in one budget moves nothing in another: it is copied', String(after[2]) === String(fresh[2]) && after[3][1].length === fresh[3][1].length + 1, { fresh, after });

  await main.setFile(q('budget-file'), BIG);
  await isOpen('big.bc3');
  await sleep(1500);
  if (!(await main.ev(has('budget-edit-bar')))) await main.click('budget-edit');
  await main.waitFor(has('budget-edit-bar'));
  await main.ev(`document.querySelector('${row('c0')} button[aria-expanded]').click(); true`);
  await main.waitFor(`!!document.querySelector('${row('c0/0.0')}')`);
  await main.ev(WATCH);
  const took = {};
  for (const [name, column, text] of [['price', 'price', '4'], ['quantity', 'quantity', '3'], ['summary', 'summary', 'x'], ['code', 'code', 'ZZ']]) {
    await main.cell(row('c0/0.1'), column);
    await main.type(text);
    await main.ev('window.__worst = 0; true');
    await main.key('Enter');
    await sleep(700);
    took[name] = Math.round(await main.ev('window.__worst'));
  }
  await main.ev('window.__worst = 0; true');
  await main.key('z', { ctrl: true });
  await sleep(700);
  took.undo = Math.round(await main.ev('window.__worst'));
  check('BE15 with 60,000 items an edit is felt as immediate', Object.values(took).every((ms) => ms < 500), took);
  check('BE16 no errors', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  await main?.shot('failed').catch(() => {});
  check('HARNESS', false, { error: String(err), errors: errors.slice(0, 5) });
} finally {
  proc.kill();
}
await sleep(300);
process.exit(results.every(Boolean) ? 0 : 1);
