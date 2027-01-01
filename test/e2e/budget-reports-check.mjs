// Browser E2E check for G1: budget PDF reports dialog, preview, es/gl/en, keyboard, 800x600,
// PDF & Excel worker export + binary read-back, and 60,000-item responsiveness.
// Usage: node budget-reports-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');
const dlDir = path.resolve(outDir, `downloads-reports-${mode}`);
rmSync(dlDir, { recursive: true, force: true });
mkdirSync(dlDir, { recursive: true });

// 60,000-item BC3 for responsiveness check
const bigBc3 = (() => {
  const out = ['~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Grande 60k|0|'];
  const chapters = [];
  for (let c = 0; c < 200; c++) {
    let items = '';
    for (let i = 0; i < 300; i++) {
      items += `${c}.${i}\\1\\2\\`;
      out.push(`~C|${c}.${i}|m2|Partida ${c}-${i}|3.5|`);
    }
    out.push(`~C|c${c}#||Cap ${c}|0|~D|c${c}#|${items}|`);
    chapters.push(`c${c}#\\1\\1\\`);
  }
  const full = path.resolve(outDir, `reports-${mode}-big60k.bc3`);
  writeFileSync(full, `${out.join('')}~D|R##|${chapters.join('')}|`, 'latin1');
  return full;
})();

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9510 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-reports-${mode}`)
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
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 30000) {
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
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};
const setSelect = (selector, value) =>
  ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);

async function waitForDownload(ext, timeout = 30000) {
  const { readdirSync } = await import('node:fs');
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const files = readdirSync(dlDir).filter((f) => f.endsWith(ext) && !f.endsWith('.crdownload'));
    if (files.length > 0) {
      const full = path.join(dlDir, files[0]);
      const bytes = readFileSync(full);
      if (bytes.length > 100) return { name: files[0], bytes };
    }
    await sleep(150);
  }
  throw new Error(`download timeout for ${ext}`);
}

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);

  // Open budget panel & load building-5d.bc3
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3);
  await waitFor(has('budget-totals'));

  // Go to Certifications view, add a certification, and open Reports dialog
  await click(q('budget-view-certify'));
  await waitFor(has('cert-add'));
  await click(q('cert-add'));
  await waitFor(has('budget-reports-open'));
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));

  // R1: Dialog shows preview for all 8 reports
  const seenReports = [];
  for (const kind of ['measurements', 'budget', 'summary', 'priceTable1', 'priceTable2', 'priceJustification', 'resources', 'certification']) {
    await setSelect(q('report-kind'), kind);
    await sleep(80);
    const hasSvg = await ev(`!!document.querySelector('${q('report-preview-stage')} svg')`);
    if (hasSvg) seenReports.push(kind);
  }
  const room = await ev(`(() => { const date = document.querySelector('${q('budget-report-dialog')} input[type="date"]'); let side = date.parentElement; while (!/auto|scroll/.test(getComputedStyle(side).overflowY)) side = side.parentElement; return [side.scrollWidth, side.clientWidth]; })()`);
  check('R7 the fields of a report have room beside the preview', room[0] <= room[1], { room });
  check('R1 all 8 report types render live SVG preview in the dialog', seenReports.length === 8, { seenReports });

  // R2: Export PDF via worker and verify real %PDF-1.4 bytes downloaded
  await setSelect(q('report-kind'), 'priceTable1');
  await sleep(100);
  await click(q('report-export-pdf'));
  const pdfDl = await waitForDownload('.pdf');
  const pdfStr = new TextDecoder('latin1').decode(pdfDl.bytes);
  check(
    'R2 PDF export downloads valid PDF 1.4 with %%EOF and figures in words',
    pdfStr.startsWith('%PDF-1.4') && pdfStr.trimEnd().endsWith('%%EOF') && pdfStr.includes('OCHENTA Y SEIS EUROS'),
    { file: pdfDl.name, size: pdfDl.bytes.length }
  );

  // R3: Export Excel via worker and verify valid ZIP/XLSX downloaded
  await click(q('report-export-excel'));
  const xlsxDl = await waitForDownload('.xlsx');
  check(
    'R3 Excel export downloads valid .xlsx (PK ZIP header)',
    xlsxDl.bytes[0] === 0x50 && xlsxDl.bytes[1] === 0x4b && xlsxDl.bytes.length > 1500,
    { file: xlsxDl.name, size: xlsxDl.bytes.length }
  );

  // R4: Works in gl and en locales, and fits 800x600 screen, and closes with Escape
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(150);
  const fits800 = await ev(`(() => {
    const r = document.querySelector('${q('budget-report-dialog')}').getBoundingClientRect();
    const pdfBtn = document.querySelector('${q('report-export-pdf')}').getBoundingClientRect();
    return r.width <= 800 && r.height <= 600 && pdfBtn.bottom <= 600 && pdfBtn.right <= 800;
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(100);
  const glTitle = await text('budget-report-dialog');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(100);
  const enTitle = await text('budget-report-dialog');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);

  // Close with Escape key
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
  const closedByEsc = !(await ev(has('budget-report-dialog')));
  check(
    'R4 dialog fits 800x600, translates to gl/en, and closes with Escape',
    fits800 && glTitle.includes('Informes do orzamento') && enTitle.includes('Budget reports') && closedByEsc,
    { fits800, closedByEsc }
  );

  // Restore viewport and test 60,000 items without freezing the page
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await click(q('budget-view-items'));
  await waitFor(has('budget-pem'));
  await setFile(q('budget-file'), bigBc3);
  await waitFor(`document.querySelector('${q('budget-pem')}')?.textContent.startsWith('420')`, 30000);
  await click(q('budget-view-certify'));
  await waitFor(has('budget-reports-open'));

  await ev(`window.__worst = 0; (() => { let last = performance.now(); const f = (now) => { window.__worst = Math.max(window.__worst, now - last); last = now; requestAnimationFrame(f); }; requestAnimationFrame(f); })(); true`);
  await click(q('budget-reports-open'));
  await waitFor(has('report-truncated'));
  const truncText = await text('report-truncated');
  const worst = await ev('Math.round(window.__worst)');
  check(
    'R5 60,000-item budget opens report preview without freezing the page and shows truncation notice',
    /60[.,\s]?000/.test(truncText ?? '') && worst < 1500,
    { truncText, worst }
  );

  check('R6 no console or runtime errors', errors.length === 0, { errors });
} finally {
  cdp.close();
  proc.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nbudget-reports-check (${mode}): ${results.length - failed.length}/${results.length} pass`);
process.exit(failed.length === 0 ? 0 : 1);
