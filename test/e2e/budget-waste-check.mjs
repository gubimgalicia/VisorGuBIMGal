// Browser E2E check for C2 (Construction & Demolition Waste Management: BC3 ~X waste indicators,
// RD 105/2008 orientative suggestion + undo, manual item rule editing, mandatory separation thresholds,
// PDF report preview in BudgetReportDialog, Tab focus trap, Escape, 800x600 layout, gl/en locales, zero errors).
// Usage: node budget-waste-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const BC3_PATH = path.join(outDir, 'obra-c2.bc3');
writeFileSync(
  BC3_PATH,
  [
    '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|OBRA##||Edificio C2|0|',
    '~D|OBRA##|C01#\\1\\1\\|',
    '~C|C01#||Demolición y estructura|0|',
    '~D|C01#|DEM01\\1\\100\\HOR01\\1\\25\\AMI01\\1\\10\\|',
    '~C|DEM01|m3|Demolición de estructura de hormigón armado|40.00|',
    '~C|HOR01|m3|Hormigón armado HA-25|130.00|',
    '~C|AMI01|m2|Retirada de fibrocemento con amianto|35.00|',
    '~X||RCD_170101\\Hormigón\\m3\\|',
    '~X|HOR01|RCD_170101\\0.05\\|'
  ].join('\r\n'),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9810 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-waste-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});

await cdp.send('Log.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  throw new Error('timeout ' + expr);
}
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const click = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent?.trim() ?? null`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);

  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3_PATH);
  await waitFor(has('waste-open'));

  // C2-1: Open Waste dialog -> reads ~X from HOR01, then Suggest adds DEM01 (>80 t mandatory) & AMI01 (hazardous)
  await click(q('waste-open'));
  await waitFor(has('waste-dialog'));
  const beforeWeight = await text('waste-kpi-weight');
  await click(q('waste-suggest'));
  await waitFor(has('waste-mandatory-alert'));
  const hasHaz = await ev(has('waste-hazardous-alert'));
  const afterWeight = await text('waste-kpi-weight');
  check(
    'C2-1-x-and-suggest',
    beforeWeight !== afterWeight && hasHaz && (await ev(has('waste-ler-170101'))),
    { beforeWeight, afterWeight, hasHaz }
  );

  // C2-2: Items tab allows adding manual LER rule and Study tab saves study config
  await click(q('waste-tab-items'));
  await waitFor(has('waste-items-list'));
  await click(q('waste-item-HOR01'));
  await click(q('waste-add-rule'));
  await waitFor(has('waste-rule-w1'));
  await click(q('waste-tab-study'));
  await waitFor(has('waste-save-study'));
  await click(q('waste-save-study'));
  const savedNotice = await text('waste-notice');
  check('C2-2-items-and-study', Boolean(savedNotice && savedNotice.length > 0), { savedNotice });

  // R4-A01: a floor area that is no number is not saved, and no packaging is worked out from another one
  await ev(`(() => { const el = document.querySelector('${q('waste-area')}'); el.value = '12abc'; for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true })); return true; })()`);
  await click(q('waste-save-study'));
  const refusedArea = await text('waste-notice');
  await click(q('waste-tab-summary'));
  await click(q('waste-add-packaging'));
  const packaging = await ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.budget.extras?.wasteStudy?.study?.extraLines.length ?? 0)()`);
  check('C2-5-area-that-is-no-number', /12abc/.test(refusedArea) && packaging === 0, { refusedArea, packaging });

  // C2-3: 800x600 viewport, Tab focus trap, gl/en locales, Escape close
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 18; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('waste-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="waste-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="waste-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="waste-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('waste-dialog')}`);
  check(
    'C2-3-800x600-i18n',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Xestión de residuos/i.test(glTitle) && /Waste management/i.test(enTitle),
    { ...fit, outside, glTitle, enTitle }
  );

  // C2-4: BudgetReportDialog previews Waste Management PDF
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  await ev(`(() => {
    const sel = document.querySelector('${q('report-kind')}');
    sel.value = 'waste';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  const hasWasteSvg = await ev(`document.querySelector('[data-testid="report-preview-stage"] svg')?.textContent?.includes('17 01 01') ?? false`);
  check('C2-4-report-dialog', hasWasteSvg && errors.length === 0, { hasWasteSvg, errors });

  // R6-U1: the tools are in a menu with their names, whole on a small screen, and the focus comes back to it
  const press = async (key) => {
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: { Escape: 27, ArrowDown: 40 }[key] });
    await sleep(120);
  };
  const point = async (id) => {
    const [x, y] = await ev(`(() => { const r = document.querySelector('${q(id)}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(150);
  };
  const focused = () => ev(`document.activeElement?.dataset?.testid ?? ''`);
  await ev(`document.querySelector('${q('budget-report-dialog')} button')?.focus(); true`);
  await press('Escape');
  await waitFor(`!${has('budget-report-dialog')}`);
  await point('budget-tools');
  const lines = await ev(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].filter((el) => el.offsetParent).map((el) => {
    const r = el.getBoundingClientRect();
    return { name: el.textContent.trim(), seen: el.contains(document.elementFromPoint(r.x + 9, r.y + r.height / 2)) };
  })`);
  const firstLine = await focused();
  await press('ArrowDown');
  const secondLine = await focused();
  await point('waste-open');
  await waitFor(has('waste-dialog'));
  const menuShut = await ev(`document.querySelector('${q('budget-tools')}').getAttribute('aria-expanded') === 'false'`);
  await press('Escape');
  await waitFor(`!${has('waste-dialog')}`);
  const backTo = await focused();
  check('U1-tools-menu', lines.length === 9 && lines.every((l) => l.name && l.seen) && firstLine !== secondLine && menuShut && backTo === 'budget-tools' && errors.length === 0, {
    lines, firstLine, secondLine, menuShut, backTo
  });

  // R6-B01: this browser knows no Galician, and wrote and read the numbers as its own language does
  await cdp.send('Emulation.setLocaleOverride', { locale: 'en-US' });
  const galician = await ev(`(async () => {
    const i18n = await import('/src/ui/i18n/index.ts');
    const { parseAmount } = await import('/src/domain/cost/amountText.ts');
    const { budgetReportToSvgPages } = await import('/src/domain/cost/budgetReport.ts');
    const { budget, amounts } = (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read;
    i18n.setLocale('gl');
    const tag = i18n.getIntlLocale();
    const svg = budgetReportToSvgPages(budget, amounts, { kind: 'waste', locale: tag, paper: 'A4', orientation: 'portrait', header: {} }).pages[0];
    const found = { knows: Intl.NumberFormat.supportedLocalesOf('gl').length > 0, shown: i18n.formatNumber(1234567.5), read: parseAmount('1,250', tag), paper: /\\d,\\d{2} €/.test(svg), title: /Estudo|Xestión/.test(svg) };
    i18n.setLocale('es');
    return found;
  })()`);
  await cdp.send('Emulation.setLocaleOverride', {});
  check('B01-numbers-in-galician', galician.shown === '1.234.567,5' && galician.read === 1.25 && galician.paper && galician.title, galician);
} catch (err) {
  check('C2-fatal', false, { error: String(err), errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
