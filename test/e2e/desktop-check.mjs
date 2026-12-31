// Desktop shell check (E9, Windows only): drives the real VisorGuBIMGal.exe through WebView2's
// remote debugging port. Needs `pnpm run desktop:build` first (it reads the staged folder
// desktop/target/release/bundle/stage) and builds the debug shell for the save check.
//
//   D1 an .ifc passed on the command line (path with spaces and ñ) opens in the native x86-64
//      kernel (E8), served from https://app.gubim.localhost with the desktop CSP, WebGPU active,
//      and zero bytes copied over https://gubim-file.localhost.
//   D2 a second launch with another .ifc exits at once and the first window opens it: two models,
//      one VisorGuBIMGal process.
//   D3 registerIfcPath gives a token again for a file the user gave the shell and refuses any other
//      path (release). Then (debug shell, which may register any path for this) a 300 MB file read
//      through gubim-file.localhost in 16 MiB ranges, as the app reads it, arrives intact (size and
//      per-MB markers) while the shell's peak working set grows by less than 256 MB (E4). One
//      whole-file response peaked at 2.4 GB: WebView2 copies responses.
//   D4 (debug shell) the page cannot leave the app: a link to another site, followed in place or
//      in a new window, is handed to the user's browser (here a log, GUBIM_DESKTOP_TEST_EXTERNAL_LOG)
//      and never requested by the WebView; the page and its model stay.
//   D5 the bridge refuses an unknown command with ok:false.
//   D6 saving (debug shell, dialog replaced by GUBIM_DESKTOP_TEST_SAVE_DIR): the CSV and GLB
//      exports land on disk with their real content.
//   D7 no console errors, exceptions or CSP violations.
//   D9 (debug shell) a BC3 budget opens under the desktop CSP, is compared with its model through the
//      native kernel, and a certification and the quantities of the model are saved as BC3 files.
//   D10 (debug shell) the budget reports are saved as PDF and Excel, with the total of the panel.
//   D11 (debug shell) the budget in its own window: an item of a price bank, a closed certification, a new price, a
//      report and the BC3 file, which has the money that both windows show. It goes back under the model.
//   D12 (debug shell) a budget made from the model by rules, and updated from them as one step to undo.
//   D13 (debug shell) a photo attached to an item is seen under the desktop CSP, goes into the PDF, and is saved with an
//      offer in the data file of the budget.
//   D14 (debug shell) the revision of prices with its indices, the safety study saved as PDF and Excel, a task of the
//      maintenance manual, and a change of the assistant that is applied.
//   D8 the shell's own messages (errors, phases, dialogs) follow the page's language.
// Usage: node test/e2e/desktop-check.mjs [outDir]   (outDir outside the repo; default <tmp>/gubim-desktop)
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../../scripts/lib/ts-resolve.mjs';
import { connect, sleep } from './cdp.mjs';

registerTsResolve();
const { readBudget } = await import('../../src/domain/cost/readBudget.ts');
const { readXlsxRowsByColumnLetters } = await import('../../src/domain/spreadsheet/xlsxReader.ts');

if (process.platform !== 'win32') {
  console.log('desktop-check: Windows only, skipped');
  process.exit(0);
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STAGE = path.join(REPO, 'desktop', 'target', 'release', 'bundle', 'stage');
const EXE = path.join(STAGE, 'VisorGuBIMGal.exe');
const DEBUG_EXE = path.join(REPO, 'desktop', 'target', 'debug', 'VisorGuBIMGal.exe');
const OUT = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'gubim-desktop'));
if (OUT.startsWith(REPO)) throw new Error('outDir must be outside the repo');
if (!existsSync(EXE)) throw new Error(`missing ${EXE}: run pnpm run desktop:build`);
rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const fileA = path.join(OUT, 'modelo planta ñ.ifc');
const fileB = path.join(OUT, 'segundo.ifc');
copyFileSync(path.join(REPO, 'public', 'samples', 'SimpleWall.ifc'), fileA);
copyFileSync(path.join(REPO, 'public', 'samples', 'ManySimpleWalls.ifc'), fileB);
const cspFile = readFileSync(path.join(REPO, 'desktop', 'content-security-policy.txt'), 'utf8').trim();

const PORT = 9555;
const envFor = (profile, extra = {}) => ({
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  GUBIM_DESKTOP_DATA_DIR: path.join(OUT, profile),
  ...extra
});

function shellPids() {
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq VisorGuBIMGal.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  return r.stdout
    .split(/\r?\n/)
    .filter((l) => l.startsWith('"VisorGuBIMGal.exe"'))
    .map((l) => Number(l.split('","')[1]));
}
function peakWorkingSet(pid) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PeakWorkingSet64`], { encoding: 'utf8' });
  return Number(r.stdout.trim());
}
function killShells() {
  for (const pid of shellPids()) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)]);
}

async function attach() {
  let target = null;
  for (let i = 0; i < 150 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('https://app.gubim.localhost'));
    } catch {}
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('no WebView2 page on the debugging port');
  const cdp = await connect(target.webSocketDebuggerUrl);
  const errors = [];
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
  });
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry.level === 'error') errors.push(`log ${p.entry.source}: ${p.entry.text}`);
  });
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');
  const waitFor = async (expr, timeout = 60000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try {
        const v = await cdp.evaluate(expr);
        if (v) return v;
      } catch {}
      await sleep(150);
    }
    throw new Error('timeout ' + expr);
  };
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('input[type=file][accept=".ifc"]')`);
  await cdp.evaluate(`(window.__csp = [], document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)), true)`);
  return { cdp, errors, waitFor };
}

/** Sends one request over the shell bridge from inside the page and returns its reply. */
const bridgeCall = (cdp, cmd, args) =>
  cdp.evaluate(`new Promise((resolve) => {
    const id = 900000 + Math.floor(Math.random() * 1000);
    const onMsg = (e) => { if (e.data && e.data.id === id) { window.chrome.webview.removeEventListener('message', onMsg); resolve(e.data); } };
    window.chrome.webview.addEventListener('message', onMsg);
    window.chrome.webview.postMessage({ id, cmd: ${JSON.stringify(cmd)}, args: ${JSON.stringify(args ?? null)} });
  })`);

async function shot(cdp, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}

killShells();
let session = null;
try {
  // D1
  const first = spawn(EXE, [fileA], { env: envFor('profile-release'), stdio: 'ignore' });
  session = await attach();
  const { cdp, errors, waitFor } = session;
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`, 90000);
  const d1 = await cdp.evaluate(`(() => ({
    origin: location.origin,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? null,
    // The backend badge is in «Acerca de» since the header clean-up.
    badge: (() => { document.querySelector('[data-testid="about-btn"]')?.click(); const b = document.querySelector('.status-badge')?.textContent?.trim() ?? null; document.querySelector('[data-testid="about-close"]')?.click(); return b; })(),
    card: document.querySelector('.model-card')?.textContent ?? '',
    kernelMode: window.__gubim_kernel_mode__ ?? null,
    file: performance.getEntriesByType('resource').filter((e) => e.name.startsWith('https://gubim-file.localhost/')).map((e) => ({ name: e.name, size: e.decodedBodySize }))
  }))()`);
  const kInfo = await bridgeCall(cdp, 'kernel:info', {});
  check(
    'D1 launch argument opens via native x86-64 kernel (E8); app origin, desktop CSP, WebGPU, zero HTTP file copies',
    d1.origin === 'https://app.gubim.localhost' &&
      d1.csp === cspFile &&
      /WebGPU/.test(d1.badge ?? '') &&
      d1.card.includes('modelo planta ñ.ifc') &&
      d1.kernelMode === 'native' &&
      kInfo.ok === true &&
      kInfo.result?.native === true &&
      d1.file.length === 0,
    { ...d1, card: d1.card.slice(0, 80), kernelInfo: kInfo.result }
  );
  await shot(cdp, 'D1-first-model');

  // D2
  const pidsBefore = shellPids();
  const t0 = Date.now();
  const second = spawnSync(EXE, [fileB], { env: envFor('profile-release'), timeout: 20000 });
  const secondMs = Date.now() - t0;
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 2`, 90000);
  const pidsAfter = shellPids();
  const cards = await cdp.evaluate(`[...document.querySelectorAll('.model-card')].map((c) => c.textContent.includes('segundo.ifc'))`);
  check(
    'D2 second launch hands its file over and exits; one shell process; two models',
    second.status === 0 && secondMs < 15000 && pidsAfter.length === 1 && pidsBefore.length === 1 && pidsAfter[0] === first.pid && cards.includes(true),
    { exit: second.status, secondMs, pidsBefore, pidsAfter, firstPid: first.pid }
  );
  await shot(cdp, 'D2-second-instance');

  // D3 (release): the page may ask again by path only for a file the user gave the shell; any
  // other path is refused, so a page cannot read files the user never chose.
  const MB = 1 << 20;
  const stranger = path.join(OUT, 'ajeno.ifc');
  writeFileSync(stranger, 'ISO-10303-21;');
  const regGiven = await bridgeCall(cdp, 'registerIfcPath', { path: fileA });
  const regStranger = await bridgeCall(cdp, 'registerIfcPath', { path: stranger });
  check(
    'D3 registerIfcPath: a file the user gave is accepted again, any other path is refused',
    regGiven.ok === true && typeof regGiven.result?.token === 'string' && regStranger.ok === true && regStranger.result === null,
    { given: regGiven.result, stranger: regStranger.result }
  );

  // D5
  const d5 = await bridgeCall(cdp, 'deleteEverything', {});
  check('D5 unknown bridge command is refused', d5.ok === false && /desconocida/.test(d5.error), d5);

  // D8: the shell's own messages follow the page's language (C18, desktop/src/i18n.rs). The
  // language the page had is put back, since the shell's profile keeps it.
  // The language selector is in «Acerca de» since the header clean-up: open it for D8.
  await cdp.evaluate(`document.querySelector('[data-testid="about-btn"]').click()`);
  const localeSel = `document.querySelector('[data-testid="locale-select"]')`;
  const prevLocale = await cdp.evaluate(`${localeSel}?.value ?? 'es'`);
  const setLang = (v) =>
    cdp.evaluate(`(() => { const s = ${localeSel}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
  await setLang('en');
  const d8en = await bridgeCall(cdp, 'deleteEverything', {});
  await setLang('gl');
  const d8gl = await bridgeCall(cdp, 'deleteEverything', {});
  await setLang(prevLocale);
  const d8back = await bridgeCall(cdp, 'deleteEverything', {});
  await cdp.evaluate(`document.querySelector('[data-testid="about-close"]')?.click()`);
  check(
    'D8 shell messages follow the page language (en, gl, then back)',
    /^Unknown command: /.test(d8en.error) && /^Orde descoñecida: /.test(d8gl.error) && d8back.error === d5.error,
    { en: d8en.error, gl: d8gl.error, back: d8back.error, prevLocale }
  );

  const csp = await cdp.evaluate('window.__csp');
  check('D7 release shell: no console errors, exceptions or CSP violations', errors.length === 0 && csp.length === 0, { errors: errors.slice(0, 5), csp });

  cdp.close();
  killShells();
  await sleep(800);

  // D6
  const build = spawnSync('cargo', ['build'], { cwd: path.join(REPO, 'desktop'), stdio: 'inherit', shell: true });
  if (build.status !== 0) throw new Error('cargo build (debug) failed');
  const saves = path.join(OUT, 'saves');
  const externalLog = path.join(OUT, 'external.log');
  mkdirSync(saves, { recursive: true });
  const dbgShell = spawn(DEBUG_EXE, ['--app-dir', path.join(STAGE, 'app'), fileA], {
    env: envFor('profile-debug', {
      GUBIM_DESKTOP_TEST_SAVE_DIR: saves,
      GUBIM_DESKTOP_TEST_EXTERNAL_LOG: externalLog,
      GUBIM_DESKTOP_TEST_REGISTER_ANY: '1'
    }),
    stdio: 'ignore'
  });
  session = await attach();
  const dbg = session;
  await dbg.waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`, 90000);

  // D3 (debug shell, GUBIM_DESKTOP_TEST_REGISTER_ANY lets it register a file no one picked)
  const big = path.join(OUT, 'grande.ifc');
  const fd = openSync(big, 'w');
  const chunk = Buffer.alloc(MB, 0x20);
  for (let i = 0; i < 300; i++) {
    chunk.write(`#MB${String(i).padStart(4, '0')}`, 0, 'latin1');
    writeSync(fd, chunk);
  }
  closeSync(fd);
  const peak0 = peakWorkingSet(dbgShell.pid);
  const reg = await bridgeCall(dbg.cdp, 'registerIfcPath', { path: big });
  const read = await dbg.cdp.evaluate(`(async () => {
    const t = performance.now();
    const token = ${JSON.stringify(reg.result?.token ?? '')}, size = ${JSON.stringify(reg.result?.size ?? 0)}, CHUNK = 16 * ${MB};
    const u8 = new Uint8Array(size);
    for (let start = 0; start < size; start += CHUNK) {
      const end = Math.min(start + CHUNK, size);
      const r = await fetch('https://gubim-file.localhost/' + encodeURIComponent(token) + '?start=' + start + '&end=' + end);
      u8.set(new Uint8Array(await r.arrayBuffer()), start);
    }
    const ms = performance.now() - t;
    let markers = 0;
    for (let i = 0; i < 300; i++) {
      const s = String.fromCharCode(...u8.subarray(i * ${MB}, i * ${MB} + 7));
      if (s === '#MB' + String(i).padStart(4, '0')) markers++;
    }
    return { bytes: u8.length, markers, ms: Math.round(ms) };
  })()`);
  const peak1 = peakWorkingSet(dbgShell.pid);
  const growthMb = (peak1 - peak0) / MB;
  check(
    'D3 300 MB file read in ranges arrives intact; shell peak working set grows < 256 MB',
    reg.ok === true && read.bytes === 300 * MB && read.markers === 300 && growthMb < 256,
    { token: reg.result?.token, ...read, peakBeforeMb: +(peak0 / MB).toFixed(1), peakAfterMb: +(peak1 / MB).toFixed(1), growthMb: +growthMb.toFixed(1) }
  );

  await dbg.cdp.evaluate(`if (![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'CSV')) document.querySelector('[data-testid="dock-measure"]')?.click(), true`);
  await dbg.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'CSV')`, 5000);
  await dbg.cdp.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'CSV').click(), true`);
  const waitFile = async (pred) => {
    for (let i = 0; i < 100; i++) {
      const f = readdirSync(saves).find(pred);
      if (f) {
        await sleep(300);
        return path.join(saves, f);
      }
      await sleep(200);
    }
    return null;
  };
  const csvPath = await waitFile((n) => n.endsWith('.csv'));
  await dbg.cdp.evaluate(`if (![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Exportar GLB')) document.querySelector('[data-testid="dock-display"]')?.click(), true`);
  await dbg.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Exportar GLB')`, 5000);
  await dbg.cdp.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Exportar GLB').click(), true`);
  const glbPath = await waitFile((n) => n.endsWith('.glb'));
  const csv = csvPath ? readFileSync(csvPath, 'utf8') : '';
  const glb = glbPath ? readFileSync(glbPath) : Buffer.alloc(0);
  const glbOk = glb.length > 20 && glb.toString('latin1', 0, 4) === 'glTF' && glb.readUInt32LE(8) === glb.length;
  check(
    'D6 CSV and GLB exports are saved through the shell with their real content',
    !!csvPath && csv.split(/\r?\n/).length > 2 && /muro|wall|IfcWall/i.test(csv) && glbOk,
    { csv: csvPath && path.basename(csvPath), csvLines: csv.split(/\r?\n/).length, glb: glbPath && path.basename(glbPath), glbBytes: glb.length, glbOk }
  );
  await shot(dbg.cdp, 'D6-debug-saved');

  // D9
  const q = (id) => `[data-testid="${id}"]`;
  const press = (selector) => dbg.cdp.evaluate(`(document.querySelector('${selector}').click(), true)`);
  const seen = (id) => dbg.waitFor(`!!document.querySelector('${q(id)}')`, 20000);
  const textOf = (id) => dbg.cdp.evaluate(`document.querySelector('${q(id)}')?.textContent ?? ''`);
  const give = async (selector, file) => {
    const { root } = await dbg.cdp.send('DOM.getDocument');
    const { nodeId } = await dbg.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    await dbg.cdp.send('DOM.setFileInputFiles', { nodeId, files: [path.resolve(REPO, 'test/fixtures/generated', file)] });
  };
  await give('input[type=file][accept=".ifc"]', 'building-5d.ifc');
  await dbg.waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 2`, 60000);
  await give(q('bc3-file-input'), 'building-5d.bc3');
  await seen('budget-view-compare');
  await press(q('budget-view-compare'));
  await seen('budget-compare-run');
  await press(q('budget-compare-run'));
  await seen('quantity-compare-panel');
  const compared = await textOf('quantity-compare-summary');
  await shot(dbg.cdp, 'D9-compared');
  await press(q('budget-view-certify'));
  await press(q('cert-add'));
  await seen('cert-quantity');
  await dbg.cdp.evaluate(`(() => { const el = document.querySelector('${q('cert-quantity')}'); el.value = '2'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await press(q('cert-export-btn'));
  const certPath = await waitFile((n) => n.endsWith('#certificacion001.bc3'));
  await seen('cert-notice');
  await press('.tab-qto');
  await press(q('qto-calculate-btn'));
  await seen('qto-export-bc3-btn');
  await press(q('qto-export-bc3-btn'));
  await seen('bc3-export-confirm-btn');
  await press(q('bc3-export-confirm-btn'));
  const qtoPath = await waitFile((n) => n.endsWith('.bc3') && !n.includes('#'));
  const certText = certPath ? readFileSync(certPath, 'latin1') : '';
  const qtoText = qtoPath ? readFileSync(qtoPath, 'latin1') : '';
  const guids = (qtoText.match(/#[0-9A-Za-z_$]{22}/g) ?? []).length;
  await shot(dbg.cdp, 'D9-saved');
  check(
    'D9 a budget is compared with its model, and a certification and the quantities are saved as BC3',
    /5 coinciden/.test(compared) && /1 difiere/.test(compared) && certText.startsWith('~V|') && certText.includes('~M|') && qtoText.startsWith('~V|') && guids >= 30,
    { compared, cert: certPath && path.basename(certPath), certBytes: certText.length, qto: qtoPath && path.basename(qtoPath), guids }
  );

  // D10
  const plain = (text) => (text ?? '').replace(/[\s\u00a0\u202f]/g, ' ').replace(/ ?€/, '').trim();
  const number = (text) => Number(plain(text).replace(/\./g, '').replace(',', '.'));
  /** The first new file like that, once it is whole. */
  const saved = async (pred, act) => {
    for (const f of readdirSync(saves).filter(pred)) rmSync(path.join(saves, f));
    await act();
    const file = await waitFile(pred);
    return file && readFileSync(file);
  };
  /** Its total, and those of its report on paper and in Excel, saved from there. */
  const reports = async (page) => {
    const has = (id) => `!!document.querySelector('${q(id)}')`;
    const click = async (id) => (await page.waitFor(has(id), 20000), page.cdp.evaluate(`(document.querySelector('${q(id)}').click(), true)`));
    await click('budget-view-items');
    const pem = await page.cdp.evaluate(`document.querySelector('${q('budget-pem')}').textContent`);
    await click('budget-reports-open');
    await page.waitFor(has('budget-report-dialog'), 20000);
    await page.cdp.evaluate(`(() => { const el = document.querySelector('${q('report-kind')}'); el.value = 'budget'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await page.waitFor(`!!document.querySelector('${q('report-preview-stage')} svg')`, 20000);
    const pdf = await saved((n) => n.endsWith('.pdf'), () => click('report-export-pdf'));
    await page.waitFor(`!document.querySelector('${q('report-export-excel')}').disabled`, 20000);
    const book = await saved((n) => n.endsWith('.xlsx'), () => click('report-export-excel'));
    await page.waitFor(`!document.querySelector('${q('report-export-pdf')}').disabled`, 20000);
    await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.waitFor(`!${has('budget-report-dialog')}`, 10000);
    const paper = pdf ? pdf.toString('latin1') : '';
    const { rows } = book ? await readXlsxRowsByColumnLetters(new Uint8Array(book), { sheetName: 'Resumen', startRow: 1 }) : { rows: [] };
    return {
      pem: plain(pem), pdfBytes: paper.length, onPaper: paper.startsWith('%PDF-1.4') && paper.trimEnd().endsWith('%%EOF') && paper.includes(plain(pem)),
      xlsxBytes: book?.length ?? 0, inBook: rows.some((r) => Object.values(r.cells).some((v) => Math.abs(Number(v) - number(pem)) < 0.005))
    };
  };
  await press('.tab-s4d');
  const d10 = await reports(dbg);
  await shot(dbg.cdp, 'D10-reports');
  check('D10 the budget reports are saved as PDF and Excel with the total of the panel', d10.pem === '26.048,91' && d10.onPaper && d10.inBook, d10);

  // D11
  const pressAsUser = (id) => dbg.cdp.send('Runtime.evaluate', { expression: `document.querySelector('${q(id)}').click()`, userGesture: true });
  const budgetWindows = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((t) => t.type === 'page' && t.url.includes('view=budget'));
  await pressAsUser('budget-detach');
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    [target] = await budgetWindows();
    if (!target) await sleep(100);
  }
  if (!target) throw new Error('the budget window did not open');
  const win = { cdp: await connect(target.webSocketDebuggerUrl) };
  win.cdp.on('Runtime.consoleAPICalled', (p) => p.type === 'error' && dbg.errors.push(`window: ${p.args.map((a) => a.value ?? a.description).join(' ')}`));
  win.cdp.on('Runtime.exceptionThrown', (p) => dbg.errors.push(`window: ${p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text}`));
  await win.cdp.send('Runtime.enable');
  await win.cdp.send('Page.enable');
  win.waitFor = async (expr, timeout = 20000) => {
    for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(150)) {
      const v = await win.cdp.evaluate(expr).catch(() => null);
      if (v) return v;
    }
    throw new Error(`timeout in the budget window: ${expr}`);
  };
  const there = (id) => `!!document.querySelector('${q(id)}')`;
  const pressThere = async (id) => (await win.waitFor(there(id)), win.cdp.evaluate(`(document.querySelector('${q(id)}').click(), true)`));
  const textThere = (id) => win.cdp.evaluate(`document.querySelector('${q(id)}')?.textContent ?? ''`);
  await win.waitFor(there('budget-totals'));
  const opened = plain(await textThere('budget-pem'));
  await pressThere('price-banks-open');
  await win.waitFor(there('price-banks-dialog'));
  {
    const { root } = await win.cdp.send('DOM.getDocument');
    const { nodeId } = await win.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: q('price-bank-file-input') });
    await win.cdp.send('DOM.setFileInputFiles', { nodeId, files: [path.join(REPO, 'test/fixtures/generated/building-5d.bc3')] });
  }
  await pressThere('bank-row-02.02');
  await pressThere('bank-copy-btn');
  await win.waitFor(there('bank-notice'));
  await pressThere('price-banks-close');
  await pressThere('budget-view-certify');
  await pressThere('cert-close-btn');
  await win.waitFor(there('cert-closed-badge'));
  await pressThere('cert-add');
  await win.waitFor(`!${there('cert-closed-badge')}`);
  await pressThere('cert-new-price-btn');
  await win.waitFor(there('new-price-dialog'));
  await win.cdp.evaluate(`(() => { for (const [id, v] of [['new-price-summary', 'Desde la ventana'], ['new-price-qty', '2'], ['new-price-price', '10,5']]) { const el = document.querySelector('[data-testid="' + id + '"]'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
  await pressThere('new-price-submit');
  await win.waitFor(`!${there('new-price-dialog')}`);
  await sleep(300);
  const fromWindow = await reports(win);
  await shot(win.cdp, 'D11-window');
  const kept = await saved((n) => n === 'building-5d.bc3', () => pressThere('budget-save'));
  const written = kept && readBudget(new Uint8Array(kept)).value;
  // It closes its own window, maybe before it answers.
  await pressThere('budget-dock-btn').catch(() => {});
  await seen('budget-pem');
  for (let i = 0; i < 50 && (await budgetWindows()).length > 0; i++) await sleep(100);
  const docked = { pem: plain(await textOf('budget-pem')), windows: (await budgetWindows()).length };
  win.cdp.close();
  // 64,90 of the bank and 2 × 10,50.
  check('D11 the budget works in its own window: a bank, closing, a new price, reports and the BC3 file, and it goes back',
    opened === '26.048,91' && fromWindow.pem === '26.134,81' && fromWindow.onPaper && fromWindow.inBook && written?.amounts.pem === 26134.81 &&
      Object.values(written.budget.concepts).some((c) => c.summary === 'Desde la ventana') && docked.pem === fromWindow.pem && docked.windows === 0,
    { opened, fromWindow, bc3: written?.amounts.pem ?? null, docked });

  // D12
  const rulesFile = path.join(OUT, 'reglas.json');
  writeFileSync(rulesFile, JSON.stringify({ version: 1, name: 'Obra de reglas', rules: [
    { id: 'a', enabled: true, filter: { ifcClass: 'IfcFooting' }, chapterCode: '01', chapterName: 'Cimentación', itemCode: '01.01', unit: 'm3', summary: 'Zapatas', price: 86.88, measure: 'volume' },
    { id: 'b', enabled: true, filter: { ifcClass: 'IfcColumn' }, chapterCode: '02', chapterName: 'Estructura', itemCode: '02.01', unit: 'm3', summary: 'Pilares', price: 100, measure: 'volume' }
  ] }));
  await press('.tab-qto');
  await seen('qto-rules-btn');
  await press(q('qto-rules-btn'));
  await seen('budget-rules-dialog');
  await give(q('rules-json-input'), rulesFile);
  await dbg.waitFor(`document.querySelectorAll('${q('rule-stats')}').length === 2 && !document.querySelector('${q('rules-create-budget')}').disabled`, 40000);
  await press(q('rules-create-budget'));
  await dbg.waitFor(`!document.querySelector('${q('budget-rules-dialog')}')`, 20000);
  await seen('budget-pem');
  await dbg.waitFor(`!document.querySelector('${q('budget-pem')}').textContent.startsWith('26.134')`, 20000);
  const made = number(await textOf('budget-pem'));
  await press('.tab-qto');
  await press(q('qto-rules-btn'));
  await seen('budget-rules-dialog');
  await dbg.waitFor(`document.querySelectorAll('${q('rule-factor')}').length > 0`, 20000);
  await dbg.cdp.evaluate(`(() => { const el = document.querySelector('${q('rule-factor')}'); el.value = '2'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await seen('rules-tab-diff');
  await press(q('rules-tab-diff'));
  await dbg.waitFor(`document.querySelector('${q('rules-apply-update')}')?.disabled === false`, 20000);
  await press(q('rules-apply-update'));
  await sleep(500);
  const updated = number(await textOf('budget-pem'));
  await shot(dbg.cdp, 'D12-rules');
  await dbg.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await dbg.waitFor(`!document.querySelector('${q('budget-rules-dialog')}')`, 10000);
  await press(q('budget-view-items'));
  if (!(await dbg.cdp.evaluate(`!!document.querySelector('${q('budget-edit-bar')}')`))) await press(q('budget-edit'));
  await seen('budget-edit-bar');
  const undoBtn = await dbg.cdp.evaluate(`(() => { const b = [...document.querySelectorAll('${q('budget-edit-bar')} button')].find((x) => /Deshacer/.test(x.title + x.textContent + (x.getAttribute('aria-label') ?? ''))); b?.click(); return !!b; })()`);
  await sleep(300);
  const undoneTo = number(await textOf('budget-pem'));
  // 4,32 m³ of footings, once and then with a factor of 2.
  check('D12 a budget is made from the model by rules, and updated from them as one step to undo',
    made > 375.32 && Math.abs(updated - made - 375.32) < 0.011 && undoBtn && undoneTo === made, { made, updated, undoneTo });

  // D13
  const photo = path.join(OUT, 'foto.png');
  writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  if (await dbg.cdp.evaluate(`!!document.querySelector('${q('budget-edit-bar')}')`)) await press(q('budget-edit'));
  const zapatas = `${q('budget-row')}[data-item-id$="01.01"] button[aria-pressed]`;
  await dbg.waitFor(`!!document.querySelector('${zapatas}')`, 10000);
  await press(zapatas);
  await seen('budget-tab-attachments');
  await press(q('budget-tab-attachments'));
  await seen('attachment-add-btn');
  await give(q('attachment-file-input'), photo);
  const drawn = await dbg.waitFor(`document.querySelector('${q('item-attachments-tab')} img')?.naturalWidth`, 20000);
  await press(q('budget-reports-open'));
  await dbg.waitFor(`document.querySelector('${q('report-preview-stage')} svg')?.innerHTML.includes('<image')`, 20000);
  const withPhoto = await saved((n) => n.endsWith('.pdf'), () => press(q('report-export-pdf')));
  await dbg.waitFor(`!document.querySelector('${q('report-export-pdf')}').disabled`, 20000);
  await dbg.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await dbg.waitFor(`!document.querySelector('${q('budget-report-dialog')}')`, 10000);
  await press(q('budget-view-compare'));
  await seen('budget-compare-offers-tab');
  await press(q('budget-compare-offers-tab'));
  await seen('offers-add-btn');
  await give(q('offers-file-input'), 'building-5d.bc3');
  await dbg.waitFor(`document.querySelectorAll('[data-testid^="offer-card-"]').length === 1`, 20000);
  await shot(dbg.cdp, 'D13-offers');
  const data = await saved((n) => n.endsWith('.datos5d'), () => press(q('budget-save-data')));
  const kept5d = data?.toString('latin1') ?? '';
  const hasImage = withPhoto?.toString('latin1').includes('/DCTDecode') ?? false;
  check('D13 a photo of an item is seen, printed and saved with an offer in the data file', drawn === 1 && hasImage && kept5d.startsWith('PK') && /files\//.test(kept5d),
    { drawn, hasImage, dataBytes: kept5d.length });

  // D14
  const escape = async (id) => {
    await dbg.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await dbg.waitFor(`!document.querySelector('${q(id)}')`, 10000);
  };
  const fill = (id, value) =>
    dbg.cdp.evaluate(`(() => { const el = document.querySelector('${q(id)}'); el.value = '${value}'; for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true })); return true; })()`);
  await press(q('budget-view-results'));
  await seen('results-revision');
  await press(q('results-revision'));
  await seen('revision-formula');
  await fill('revision-formula', '811');
  await seen('revision-signed');
  await fill('revision-signed', '2025-01-20');
  await dbg.waitFor(`document.querySelector('${q('revision-base')}')?.value === '2025-01'`, 10000);
  await press(q('safety-open'));
  await seen('safety-dialog');
  await press(q('safety-suggest'));
  await seen('safety-kpi-pem');
  await press(q('safety-tab-docs'));
  await seen('safety-export-pdf');
  const safetyPdf = await saved((n) => n.endsWith('seguridad-salud.pdf'), () => press(q('safety-export-pdf')));
  await dbg.waitFor(`!document.querySelector('${q('safety-export-xlsx')}').disabled`, 20000);
  const safetyXlsx = await saved((n) => n.endsWith('seguridad-salud.xlsx'), () => press(q('safety-export-xlsx')));
  await escape('safety-dialog');
  await press(q('maintenance-open'));
  await seen('maintenance-dialog');
  await press(q('maintenance-suggest'));
  await dbg.waitFor(`document.querySelectorAll('[data-testid^="maintenance-task-"]').length > 0`, 10000);
  await escape('maintenance-dialog');
  // Only this view shows the total.
  await press(q('budget-view-items'));
  await seen('budget-pem');
  const pemBefore = number(await textOf('budget-pem'));
  await press(q('assistant-open'));
  await seen('assistant-dialog');
  await fill('assistant-input', 'reducir precios 10%');
  await press(q('assistant-send'));
  await seen('assistant-apply-proposal');
  await press(q('assistant-apply-proposal'));
  await sleep(500);
  await shot(dbg.cdp, 'D14-assistant');
  await escape('assistant-dialog');
  const pemAfter = number(await textOf('budget-pem'));
  check('D14 the revision of prices, the safety study, the maintenance manual and the assistant work on the desktop',
    safetyPdf?.toString('latin1').startsWith('%PDF') && safetyXlsx?.toString('latin1').startsWith('PK') && Math.abs(pemAfter / pemBefore - 0.9) < 0.002,
    { pdf: safetyPdf?.length, xlsx: safetyXlsx?.length, pemBefore, pemAfter });

  const csp2 = await dbg.cdp.evaluate('window.__csp');
  check('D7 debug shell: no console errors, exceptions or CSP violations', dbg.errors.length === 0 && csp2.length === 0, { errors: dbg.errors.slice(0, 5), csp: csp2 });

  // D4: a stand-in for another site, counting the requests that reach it.
  const hits = [];
  const site = createServer((req, res) => {
    hits.push(req.url);
    res.end('<html><body>fuera</body></html>');
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const siteUrl = `http://127.0.0.1:${site.address().port}`;
  await dbg.cdp.evaluate(`(location.href = '${siteUrl}/en-sitio', true)`).catch(() => {});
  await sleep(1500);
  await dbg.cdp.evaluate(`(window.open('${siteUrl}/ventana-nueva'), true)`).catch(() => {});
  await sleep(1500);
  const d4 = await dbg.cdp.evaluate(`({ origin: location.origin, models: document.querySelectorAll('.model-card[data-status="ready"]').length })`);
  const handedOver = existsSync(externalLog) ? readFileSync(externalLog, 'utf8').trim().split(/\r?\n/) : [];
  site.close();
  check(
    "D4 links to other sites go to the user's browser; the WebView never requests them and stays on the app",
    d4.origin === 'https://app.gubim.localhost' &&
      d4.models === 2 &&
      hits.length === 0 &&
      JSON.stringify(handedOver) === JSON.stringify([`${siteUrl}/en-sitio`, `${siteUrl}/ventana-nueva`]),
    { ...d4, hits, handedOver }
  );
  dbg.cdp.close();
} catch (err) {
  console.log('FAIL exception', err.stack ?? err);
  results.push(false);
  try {
    if (session) await shot(session.cdp, '99-error');
  } catch {}
} finally {
  killShells();
  await sleep(1000);
  for (const name of ['profile-release', 'profile-debug', 'grande.ifc']) {
    rmSync(path.join(OUT, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
const ok = results.length > 0 && results.every(Boolean);
console.log(`desktop: ${results.filter(Boolean).length}/${results.length} pass (output ${OUT})`);
process.exit(ok ? 0 : 1);
