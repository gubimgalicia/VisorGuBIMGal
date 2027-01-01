// Minimal CDP client over Node's global WebSocket, plus Chrome launch helpers.
// CHROME_PATH overrides the browser; E2E_CHROME_FLAGS adds flags (space-separated), e.g. on a
// Linux CI runner without a GPU: --no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const DEFAULT_CHROME = {
  win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  linux: '/usr/bin/google-chrome',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LAUNCH_TIMEOUT_MS = Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 45_000;
const MAX_LAUNCH_ATTEMPTS = 2;

async function stopProcess(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  try { proc.kill(); } catch {}
  await Promise.race([exited, sleep(3000)]);
  if (proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL'); } catch {}
    await Promise.race([exited, sleep(1000)]);
  }
}

async function launchOnce({ chrome, args, port, profileDir, timeoutMs }) {
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  mkdirSync(profileDir, { recursive: true });
  const cleanupProfile = () => {
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {}
  };
  const proc = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderrTail = '';
  const onStderr = (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  };
  proc.stderr?.on('data', onStderr);

  let exited = null;
  let spawnError = null;
  const onProcessExit = () => {
    try { proc.kill(); } catch {}
    cleanupProfile();
  };
  process.once('exit', onProcessExit);
  proc.once('error', (err) => { spawnError = err; });
  proc.once('exit', (code, signal) => {
    exited = { code, signal };
    process.off('exit', onProcessExit);
    proc.stderr?.destroy();
    cleanupProfile();
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !exited && !spawnError) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2000)
      });
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page');
        if (page) {
          proc.stderr?.off('data', onStderr);
          proc.stderr?.resume();
          return { proc, wsUrl: page.webSocketDebuggerUrl };
        }
      }
    } catch {}
    await sleep(150);
  }

  process.off('exit', onProcessExit);
  await stopProcess(proc);
  cleanupProfile();
  const reason = spawnError
    ? `spawn error: ${spawnError.message}`
    : exited
      ? `exited early (code=${exited.code}, signal=${exited.signal})`
      : `timed out after ${timeoutMs} ms`;
  const detail = stderrTail.trim() ? `\n${stderrTail.trim()}` : '';
  throw new Error(`Chrome did not start (${reason}): ${chrome}${detail}`);
}

export async function launch({ port, profileDir, width = 1400 }) {
  const chrome = process.env.CHROME_PATH || DEFAULT_CHROME[process.platform];
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-component-update',
    '--disable-background-networking',
    '--disable-default-apps',
    `--window-size=${width},900`,
    '--force-device-scale-factor=1',
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : []),
    ...(process.env.E2E_CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean),
    'about:blank'
  ];
  let lastError;
  for (let attempt = 1; attempt <= MAX_LAUNCH_ATTEMPTS; attempt++) {
    try {
      return await launchOnce({ chrome, args, port, profileDir, timeoutMs: LAUNCH_TIMEOUT_MS });
    } catch (err) {
      lastError = err;
      if (attempt < MAX_LAUNCH_ATTEMPTS) await sleep(300);
    }
  }
  throw lastError;
}

/** gpu: as the browser is. gl2: no navigator.gpu. none: WebGPU present but no adapter. */
export async function applyMode(send, mode) {
  if (mode === 'gl2') {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });"
    });
  } else if (mode === 'none') {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'if (navigator.gpu) navigator.gpu.requestAdapter = async () => null;'
    });
  } else if (mode !== 'gpu') {
    throw new Error(`unknown mode ${mode}`);
  }
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params);
    }
  };
  // A page that has gone answers nothing: whoever waits for it would wait for ever.
  ws.onclose = () => {
    for (const { reject } of pending.values()) reject(new Error('the page was closed'));
    pending.clear();
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (ws.readyState > 1) return reject(new Error('the page was closed'));
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
  };
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(
        `eval failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}\n${expression.slice(0, 300)}`
      );
    }
    return res.result.value;
  };
  return { ws, send, on, evaluate, close: () => ws.close() };
}

export { sleep };

/**
 * True once the view on screen is final: the camera is not moving (moving frames are drawn small),
 * and antialiasing is off or its average of jittered frames
 * (src/infrastructure/renderer/antialias.ts) is complete. Until then each frame still changes the
 * image a little, so a screenshot compared with a reference must wait for this.
 */
export const AA_SETTLED = `(() => { const r = window.__gubim_dev__ && window.__gubim_dev__.activeRenderer; if (!r) return true; if (r.viewMoving) return false; if (!r.getAntialias || !r.getAntialias()) return true; return r.getDebugStats().antialiasSamples >= 16; })()`;

/** The next page starts empty: without this it brings back the models of the one before (docs/18). */
export const forgetSession = (send, base) =>
  send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'indexeddb' });
