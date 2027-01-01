// Browser check of the update pop-up of the desktop app, with a stand-in for the desktop shell
// (`window.chrome.webview`): the page never downloads or installs anything.
// Usage: node update-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const { proc, wsUrl } = await launch({
  port: 9430 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9),
  profileDir: path.resolve(outDir, `profile-update-${mode}`)
});
const cdp = await connect(wsUrl);
const exceptions = [];
cdp.on('Runtime.exceptionThrown', (p) => {
  const text = p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? '';
  // The stand-in refuses every command but those of the updater.
  if (!text.startsWith('Error: stand-in')) exceptions.push(text);
});
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);
// `__shell.latest` is the version on the server. The hourly check runs every second.
await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const listeners = new Set();
    const say = (data) => setTimeout(() => listeners.forEach((l) => l({ data })), 0);
    const status = (state, more) => ({ supported: true, channel: 'beta', currentVersion: '1.0.0', state, ...more });
    const found = (state, more) => status(state, { update: { channel: 'beta', currentVersion: '1.0.0', availableVersion: shell.latest, tag: '', pubDate: '', notes: '' }, ...more });
    const shell = window.__shell = {
      latest: new URLSearchParams(location.search).get('latest'), checks: 0, installs: 0,
      emit: (state, more) => say({ event: 'updater-status', status: found(state, more) }),
      fail: (error) => say({ event: 'updater-status', status: status('error', { error }) })
    };
    const answer = {
      updaterGetState: () => status('idle'),
      updaterCheck: () => { shell.checks++; const s = shell.latest ? found('available') : status('up-to-date'); say({ event: 'updater-status', status: s }); return s; },
      updaterInstall: () => { shell.installs++; shell.emit('downloading', { progress: { downloaded: 0, total: 100 } }); return true; }
    };
    window.chrome = window.chrome ?? {};
    Object.defineProperty(window.chrome, 'webview', { configurable: true, value: {
      postMessage: (m) => { if (m?.id !== undefined) say(answer[m.cmd] ? { id: m.id, ok: true, result: answer[m.cmd]() } : { id: m.id, ok: false, error: 'stand-in' }); },
      addEventListener: (type, l) => { if (type === 'message') listeners.add(l); },
      removeEventListener: (type, l) => listeners.delete(l)
    } });
    const every = window.setInterval;
    window.setInterval = (f, ms, ...rest) => every(f, ms === 3600000 ? 1000 : ms, ...rest);
  })();`
});

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(50);
  }
  throw new Error('timeout ' + expr);
}
const DIALOG = `document.querySelector('[data-testid="update-prompt"]')`;
const isOpen = () => ev(`!!${DIALOG}?.open`);
const click = (id) => ev(`document.querySelector('[data-testid="${id}"]').click(), true`);
const press = async (key, code) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' ? { text: '\r' } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
};
const load = async (query) => {
  await cdp.send('Page.navigate', { url: base + query });
  await waitFor(`!!window.__shell && !!document.querySelector('[data-testid="about-btn"]') && document.readyState === 'complete'`, 45000);
};

try {
  // U1: found at start
  await load('?latest=1.1.0');
  await waitFor(`${DIALOG}?.open`);
  const first = await ev(`(() => { const d = ${DIALOG}; return { text: d.textContent, focus: document.activeElement === d, modal: d.matches(':modal') }; })()`);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `update-${mode}.png`), Buffer.from(data, 'base64'));
  await press('Enter', 13);
  check(
    'U1 the pop-up names both versions, and a key pressed as it opens starts nothing',
    /1\.1\.0/.test(first.text) && /1\.0\.0/.test(first.text) && first.focus && first.modal && (await ev('__shell.installs')) === 0 && (await isOpen()),
    first
  );

  // U2: put off; an app left open is told of the next version
  await press('Escape', 27);
  await waitFor(`!${DIALOG}`);
  await sleep(2500);
  const again = await isOpen();
  const badge = await ev(`!!document.querySelector('[data-testid="update-available-btn"]')`);
  check('U2 Escape puts it off and the header button stays', !again && badge, { again, badge });

  // U3: a version released while the app is open, and nobody interrupted
  await load('');
  await waitFor('__shell.checks >= 2');
  await ev(`(() => { __shell.latest = '1.2.0'; window.__move = setInterval(() => window.dispatchEvent(new PointerEvent('pointermove')), 200); })()`);
  await waitFor(`!!document.querySelector('[data-testid="update-available-btn"]')`);
  await sleep(2500);
  const whileMoving = await isOpen();
  await click('about-btn');
  await ev('clearInterval(__move)');
  await sleep(2500);
  const overAbout = await isOpen();
  await click('about-close');
  await waitFor(`${DIALOG}?.open`);
  const checks = await ev('__shell.checks');
  await sleep(1500);
  const settled = (await ev('__shell.checks')) === checks;
  check(
    'U3 a version released later is announced, once the user pauses and «About» is closed',
    !whileMoving && !overAbout && settled,
    { whileMoving, overAbout, settled }
  );

  // U3b: someone who turns the model from the start, with pauses shorter than a second
  await load('?latest=1.1.0');
  await waitFor(`!!document.querySelector('[data-testid="update-available-btn"]')`);
  const mouse = (type, x, y, held) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y, button: held || type !== 'mouseMoved' ? 'left' : 'none', buttons: held ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const began = Date.now();
  let heldOpen = false;
  let shownAfter = null;
  while (shownAfter === null && Date.now() - began < 15000) {
    await mouse('mousePressed', 600, 400, true);
    for (let i = 1; i <= 8; i++) {
      await mouse('mouseMoved', 600 + i * 6, 400 + i * 2, true);
      await sleep(30);
    }
    // The button stays down with the mouse still: the model is being held.
    await sleep(600);
    heldOpen ||= await isOpen();
    await mouse('mouseReleased', 648, 416, false);
    await sleep(600);
    if (await isOpen()) shownAfter = Date.now() - began;
  }
  check('U3b it also appears to someone who keeps turning the model, never with the button down', shownAfter !== null && !heldOpen, { shownAfter, heldOpen });
  await load('');
  await waitFor('__shell.checks >= 1');
  await ev(`__shell.latest = '1.2.0'`);
  await waitFor(`${DIALOG}?.open`);
  await click('update-prompt-install');
  await click('update-prompt-later');
  const early = { installs: await ev('__shell.installs'), open: await isOpen() };
  check('U3c a click that was on its way as it opens does nothing', early.installs === 0 && early.open, early);
  await sleep(1000);

  // U4: download, hidden, failure
  await click('update-prompt-install');
  await waitFor(`!!${DIALOG}?.querySelector('progress')`);
  await ev(`__shell.emit('downloading', { progress: { downloaded: 40, total: 100 } })`);
  await waitFor(`${DIALOG}.querySelector('progress').value === 40`);
  const noSecond = await ev(`!document.querySelector('[data-testid="update-prompt-install"]')`);
  await click('update-prompt-later');
  await waitFor(`!${DIALOG}`);
  await ev(`__shell.fail('sin red')`);
  await waitFor(`${DIALOG}?.open && ${DIALOG}.querySelector('[role="alert"]')`);
  const error = await ev(`${DIALOG}.querySelector('[role="alert"]').textContent`);
  await click('update-prompt-install');
  await waitFor(`!!${DIALOG}?.querySelector('progress')`);
  const installs = await ev('__shell.installs');
  check(
    'U4 progress, and a failure brings the hidden pop-up back to try again',
    noSecond && /sin red/.test(error) && installs === 2,
    { noSecond, error, installs }
  );
} catch (err) {
  check('HARNESS', false, String(err?.stack ?? err));
} finally {
  check('U5 no exceptions', exceptions.length === 0, exceptions.slice(0, 5));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`update ${mode}: ${results.length - failed}/${results.length} pass`);
  process.exitCode = failed ? 1 : 0;
  cdp.close();
  proc.kill();
}
