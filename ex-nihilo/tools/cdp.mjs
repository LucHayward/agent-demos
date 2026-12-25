// Minimal Chrome DevTools client over --remote-debugging-pipe: no npm packages, no listening port.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mac = process.platform === 'darwin';
const CHROME = process.env.CHROME || (mac ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');

export async function launch({ width = 1280, height = 720, dpr = 1, args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'exn-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${dir}`,
    ...(mac ? ['--use-angle=metal'] : []), '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--hide-scrollbars',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required', '--force-color-profile=srgb',
    `--window-size=${width},${height}`,
    // Only for running inside an outer sandbox (macOS cannot nest them). Off by default.
    ...(process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : []),
    ...args, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

  let stderr = '';
  proc.stderr.on('data', d => { stderr = (stderr + d).slice(-8000); });
  const [, , , wr, rd] = proc.stdio;
  let id = 0, buf = [];
  const pending = new Map(), listeners = [];
  let dead = null;
  const fail = why => { dead = why; for (const p of pending.values()) p.reject(new Error(why)); pending.clear(); };
  proc.on('exit', c => fail(`chrome exited (${c})\n${stderr.slice(-1500)}`));
  wr.on('error', () => {});
  rd.on('data', chunk => {
    let s = 0, z;
    while ((z = chunk.indexOf(0, s)) !== -1) {
      buf.push(chunk.subarray(s, z));
      const msg = JSON.parse(Buffer.concat(buf).toString('utf8'));
      buf = []; s = z + 1;
      if (msg.id) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (p) msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
      } else for (const l of listeners) l(msg);
    }
    if (s < chunk.length) buf.push(chunk.subarray(s));
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (dead) return reject(new Error(dead));
    const m = { id: ++id, method, params }; if (sessionId) m.sessionId = sessionId;
    pending.set(m.id, { resolve, reject, method });
    wr.write(JSON.stringify(m) + '\0');
  });

  const { targetInfos } = await send('Target.getTargets');
  const target = targetInfos.find(t => t.type === 'page') || await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const S = (m, p) => send(m, p, sessionId);
  const logs = [];
  let onLog = null;
  const push = (level, text) => { logs.push({ level, text }); onLog?.(level, text); };
  listeners.push(m => {
    if (m.method === 'Runtime.consoleAPICalled')
      push(m.params.type, m.params.args.map(a => a.value ?? a.description ?? JSON.stringify(a.preview ?? '')).join(' '));
    if (m.method === 'Runtime.exceptionThrown') {
      const e = m.params.exceptionDetails;
      push('exception', (e.exception?.description || e.text) + ` @${e.lineNumber + 1}:${e.columnNumber + 1}`);
    }
    if (m.method === 'Log.entryAdded') push(m.params.entry.level, m.params.entry.text);
  });
  await S('Page.enable'); await S('Runtime.enable'); await S('Log.enable');
  await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });

  return {
    S, logs, listeners, proc,
    set onLog(f) { onLog = f; },
    async goto(url) {
      const done = new Promise(r => { const l = m => { if (m.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(l), 1); r(); } }; listeners.push(l); });
      const { errorText } = await S('Page.navigate', { url });
      if (errorText) throw new Error(`navigate: ${errorText}`);
      await done;
    },
    async eval(expression, { timeout = 600000 } = {}) {
      const r = await S('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async png() { return Buffer.from((await S('Page.captureScreenshot', { format: 'png' })).data, 'base64'); },
    async close() {
      try { await Promise.race([send('Browser.close'), new Promise(r => setTimeout(r, 2000))]); } catch {}
      if (proc.exitCode === null) proc.kill('SIGKILL');
      await new Promise(r => setTimeout(r, 150));
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
    },
  };
}
