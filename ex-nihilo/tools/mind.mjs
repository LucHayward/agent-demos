// The network of the last act trained once more by a separate program, tools/mind.c, in double precision on the processor, beside what the page gets.
//   node tools/mind.mjs        needs a C compiler and a BLAS. On a Mac both come with the command line tools; elsewhere install OpenBLAS
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { open } from './session.mjs';
import { ROOT } from './build.mjs';

const dir = join(ROOT, '.work/mind-c'), input = join(dir, 'given.bin'), program = join(dir, 'mind'); mkdirSync(dir, { recursive: true });
const s = await open({ only: 'mind', w: 640, h: 290 }); let page;
try {
  page = await s.b.eval(`(async () => {
    const act = E.byId.mind, given = act.given(), run = name => act.tests.find(t => t.name === name).run();
    const text = a => {
      const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = '';
      for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s);
    };
    const flat = w => Float64Array.from(w.flatMap(m => m.flatMap(row => [...row]))), piano = E.CUES.loss.findLast(([T]) => T < 229)[1];
    return {
      rings: await run('What it knows after 300 steps'),
      words: piano * await run('What is wrong with the words when they go'),
      universe: await run('What is wrong with the picture at the end'),
      given: [flat(given.rings), flat(given.film), Float32Array.from(given.words), Float32Array.from(given.universe)].map(text),
    };
  })()`);
} finally { await s.cleanup(); }
writeFileSync(input, Buffer.concat(page.given.map(p => Buffer.from(p, 'base64'))));
const blas = process.platform === 'darwin' ? ['-DACCELERATE_NEW_LAPACK', '-framework', 'Accelerate'] : ['-lopenblas', '-lm'];
execFileSync('cc', ['-O2', '-o', program, join(ROOT, 'tools/mind.c'), ...blas], { stdio: 'inherit' });
const t0 = Date.now(), c = Object.fromEntries(execFileSync(program, [input], { encoding: 'utf8' }).trim().split('\n').map(l => l.split(' ')));
const line = (name, a, b, d) => console.log(name.padEnd(58), a.padStart(12), b.padStart(12), d.padStart(12));
line('', 'page', 'mind.c', 'apart');
line('rings of colour after 300 steps, dB', page.rings.toFixed(5), (+c.rings).toFixed(5), Math.abs(page.rings - c.rings).toExponential(1));
for (const [key, name] of [['words', 'the words after 630 steps, mean squared error'], ['universe', 'the universe after 1,080 steps, mean squared error']])
  line(name, page[key].toExponential(4), (+c[key]).toExponential(4), `${(100 * Math.abs(page[key] / c[key] - 1)).toFixed(3)}%`);
console.log(`mind.c took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
rmSync(input);
