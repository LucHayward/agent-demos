// Shared by shot / perf / test: build a dev page, take a GPU slot, open it in headless Chrome.
import { mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { build, ROOT } from './build.mjs';

const LOCKS = join(ROOT, '.work/locks'), SLOTS = 4, sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = d => { try { process.kill(+readFileSync(join(d, 'pid'), 'utf8'), 0); return true; } catch { return false; } };
const grab = name => {
  const d = join(LOCKS, name);
  try { mkdirSync(d); } catch { if (existsSync(join(d, 'pid')) && !alive(d)) { rmSync(d, { recursive: true, force: true }); try { mkdirSync(d); } catch { return null; } } else return null; }
  writeFileSync(join(d, 'pid'), String(process.pid)); return d;
};
// Pages left behind by runs that were killed.
const sweep = () => {
  const dir = join(ROOT, '.work/build'); if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) { const pid = +/-(\d+)\.html$/.exec(f)?.[1]; if (!pid) continue; try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') rmSync(join(dir, f), { force: true }); } }
};
// Several people (or agents) can share one GPU: up to four at once, or one alone when timing.
export async function acquire(exclusive) {
  mkdirSync(LOCKS, { recursive: true });
  const ours = n => { try { return +readFileSync(join(LOCKS, n, 'pid'), 'utf8') === process.ppid; } catch { return false; } };
  if (readdirSync(LOCKS).some(ours)) return () => {};                    // whoever started this run holds a slot for it already
  const held = [];
  const drop = () => { for (const d of held.splice(0)) rmSync(d, { recursive: true, force: true }); };
  process.on('exit', drop); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { drop(); process.exit(130); });
  if (exclusive) for (;;) {
    let g; while (!(g = grab('exclusive'))) await sleep(150 + Math.random() * 200); held.push(g);
    const patience = Date.now() + 90000;
    for (let i = 0; i < SLOTS && g; i++) { while (!(g = grab(`gpu-${i}`)) && Date.now() < patience) await sleep(100); if (g) held.push(g); }
    if (g) break;
    drop(); await sleep(3000 + Math.random() * 3000);                    // whoever holds the last slot may be waiting for us: let them through
  } else for (;;) {
    const ex = join(LOCKS, 'exclusive');
    if (!existsSync(ex) || !alive(ex)) { let g = null; for (let i = 0; i < SLOTS && !g; i++) g = grab(`gpu-${i}`); if (g) { held.push(g); break; } }
    await sleep(120 + Math.random() * 180);
  }
  return drop;
}

export async function open({ only, w = 1280, h = 582, q = 2, exclusive = false, audio = false, extra = [], quiet = false, args, limit = 300 } = {}) {
  sweep();
  const page = join(ROOT, '.work/build', `${[].concat(only || 'all').join('-').replace(/,/g, '-')}-${process.pid}.html`);
  build({ dev: true, only, out: page, audio, extra });
  const drop = await acquire(exclusive);
  let b;
  const cleanup = async () => { clearTimeout(watchdog); try { await b?.close(); } finally { rmSync(page, { force: true }); drop(); } };
  // Never hold a slot for ever: a runaway shader or an await that never settles ends here.
  const watchdog = setTimeout(async () => { console.error(`gave up after ${limit} s`); await cleanup(); process.exit(3); }, limit * 1000);
  try {
    b = await launch({ width: w, height: h, args });
    const seen = new Map(); let bad = false;
    b.onLog = (level, text) => {
      if (/GPU stall due to ReadPixels|GL_CLOSE_PATH_NV/.test(text)) return;
      const n = (seen.get(text) || 0) + 1; seen.set(text, n);
      if (['error', 'exception', 'assert'].includes(level)) bad = true;
      if (n <= 2 && !(quiet && level === 'log')) console.log(`  [${level}] ${text.slice(0, 3000)}`); else if (n === 3) console.log(`  [${level}] (repeats) ${text.slice(0, 80)}`);
    };
    await b.goto(pathToFileURL(page).href + '?dev=1');
    const t0 = Date.now();
    const ids = only ? JSON.stringify([].concat(only).join(',').split(',')) : 'undefined';
    await b.eval(`E.boot(document.getElementById('gl'), { q: ${q}, only: ${ids} }).then(() => { const e = E.gl.getError(); if (e) console.error('GL error 0x' + e.toString(16) + ' during init'); })`);
    return { b, cleanup, bootMs: Date.now() - t0, get bad() { return bad; } };
  } catch (e) { await cleanup(); throw e; }
}
