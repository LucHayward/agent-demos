#!/usr/bin/env node
// Drives the built page exactly as a viewer would (real clicks and keys) and screenshots each step.
//   node tools/live.mjs [--w=1600] [--h=900] [--out=shots/live] [--script='wait:2;click:#begin;wait:3;shot:a;key:x;wait:1;shot:b']
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { build, ROOT } from './build.mjs';

const flags = Object.fromEntries(process.argv.slice(2).map((a) => {
  const at = a.indexOf('=');
  return at < 0 ? [a.slice(2), true] : [a.slice(2, at), a.slice(at + 1)];
}));
const width = +(flags.w || 1600), height = +(flags.h || 900);
const out = resolve(flags.out || join(ROOT, 'shots/live'));
mkdirSync(out, { recursive: true });
const script = flags.script || 'wait:2;shot:splash;click:#begin;wait:4;shot:show;key:3;wait:3;shot:act3;key:h;key:x;wait:1;shot:hood';

build();
const browser = await launch({ width, height });
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
try {
  const started = Date.now();
  await browser.goto(pathToFileURL(join(ROOT, 'emergence.html')).href);
  await browser.eval(`new Promise((r) => { const w = () => (document.getElementById('buttons') && !document.getElementById('buttons').hidden ? r() : setTimeout(w, 50)); w(); })`, { timeout: 180000 });
  console.log(`ready for input after ${((Date.now() - started) / 1000).toFixed(1)} s`);
  for (const step of script.split(';').filter(Boolean)) {
    const [cmd, arg = ''] = [step.slice(0, step.indexOf(':')), step.slice(step.indexOf(':') + 1)];
    if (cmd === 'wait') await sleep(+arg);
    else if (cmd === 'shot') { const f = join(out, `${arg}.png`); writeFileSync(f, await browser.screenshot()); console.log(f); }
    else if (cmd === 'click') {
      const [x, y] = await browser.eval(`(() => { const r = document.querySelector('${arg}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await browser.page('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    } else if (cmd === 'drag') {
      const [x0, y0, x1, y1] = arg.split(',').map(Number);
      await browser.page('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 30; i++) {
        await browser.page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / 30, y: y0 + ((y1 - y0) * i) / 30, button: 'left', buttons: 1 });
        await sleep(0.033);
      }
      await browser.page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
    } else if (cmd === 'key') {
      const named = { Space: [' ', 32], Enter: ['Enter', 13], ArrowRight: ['ArrowRight', 39], ArrowLeft: ['ArrowLeft', 37] };
      const [key, code] = named[arg] || [arg, arg.toUpperCase().charCodeAt(0)];
      await browser.page('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, text: key.length === 1 ? key : undefined });
      await browser.page('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code });
    } else if (cmd === 'eval') console.log(await browser.eval(arg));
    else throw new Error(`unknown step ${step}`);
  }
  const logs = [...new Set(browser.logs)];
  if (logs.length) console.log(`--- console (${logs.length})\n${logs.slice(0, 30).map((l) => l.slice(0, 1200)).join('\n')}`);
} finally {
  await browser.close();
}
