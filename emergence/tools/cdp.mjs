// Minimal Chrome DevTools Protocol client over --remote-debugging-pipe (no listening socket, no deps).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// Opt in only when Chrome's sandbox cannot start, e.g. inside a container or another sandbox.
const NO_SANDBOX = process.env.CHROME_NO_SANDBOX === '1';

export async function launch({ width = 1280, height = 720, dpr = 1 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'em-chrome-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-pipe', ...(NO_SANDBOX ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update',
    '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });

  const pending = new Map();
  const listeners = [];
  let nextId = 1;
  let buf = [];
  proc.stdio[4].on('data', (chunk) => {
    let start = 0;
    for (let i = chunk.indexOf(0); i !== -1; i = chunk.indexOf(0, start)) {
      buf.push(chunk.subarray(start, i));
      const msg = JSON.parse(Buffer.concat(buf).toString('utf8'));
      buf = [];
      start = i + 1;
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data || ''}`)) : resolve(msg.result);
      } else if (msg.method) {
        for (const fn of listeners) fn(msg.method, msg.params, msg.sessionId);
      }
    }
    if (start < chunk.length) buf.push(chunk.subarray(start));
  });
  proc.on('exit', () => {
    for (const { reject } of pending.values()) reject(new Error(`chrome exited\n${stderr}`));
    pending.clear();
  });

  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);

  const logs = [];
  listeners.push((method, p) => {
    if (method === 'Runtime.consoleAPICalled') {
      logs.push(`[${p.type}] ${p.args.map((a) => a.value ?? a.description ?? a.type).join(' ')}`);
    } else if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails;
      logs.push(`[exception] ${d.exception?.description || d.text} @ ${d.url || ''}:${d.lineNumber}`);
    } else if (method === 'Log.entryAdded' && p.entry.level !== 'verbose') {
      logs.push(`[${p.entry.level}] ${p.entry.text}`);
    }
  });

  await page('Page.enable');
  await page('Runtime.enable');
  await page('Log.enable');
  await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });

  return {
    page,
    logs,
    on: (fn) => listeners.push(fn),
    async goto(url) {
      const loaded = new Promise((res) => listeners.push((m) => { if (m === 'Page.loadEventFired') res(); }));
      await page('Page.navigate', { url });
      await loaded;
    },
    async eval(expression, { timeout = 120000 } = {}) {
      const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout, userGesture: true });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result.value;
    },
    async screenshot() {
      const { data } = await page('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(data, 'base64');
    },
    async close() {
      try { await send('Browser.close'); } catch { proc.kill('SIGKILL'); }
      await new Promise((res) => (proc.exitCode !== null ? res() : proc.on('exit', res)));
      try { rmSync(profile, { recursive: true, force: true }); } catch {}
    },
  };
}
