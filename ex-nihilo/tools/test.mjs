// Run the physics and correctness checks on the real shaders.   node tools/test.mjs [scene] [--q=2] [--json=file]
import { writeFileSync } from 'node:fs';
import { open } from './session.mjs';
import { parseArgs } from './build.mjs';
const a = parseArgs(process.argv.slice(2)), id = a._[0], s = await open({ only: id, q: +(a.q ?? 2), quiet: false });
let fail = 0;
try {
  await s.b.eval(`E.fixedRes = 1; E.setSize(640, 290, 0)`);
  const res = await s.b.eval(`E.devAPI.tests(${id ? `'${id}'` : ''})`), f = x => x === null || x === undefined ? 'n/a' : Number.isInteger(x) && Math.abs(x) < 1e9 ? x.toLocaleString('en-US') : Math.abs(x) >= 1e4 || (x && Math.abs(x) < 1e-3) ? x.toExponential(3) : +x.toPrecision(5) + '';
  for (const r of res) {
    if (!r.pass) fail++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.scene.padEnd(7)} ${r.name}\n      measured ${f(r.got)} ${r.unit}, expected ${f(r.expect)}, off by ${r.err === null ? 'n/a' : r.relative ? (r.err * 100).toFixed(3) + '%' : f(r.err)} (limit ${r.relative ? r.limit * 100 + '%' : f(r.limit)}), ${r.ms.toFixed(0)} ms${r.source ? `\n      ${r.source}` : ''}${r.error ? `\n      ${r.error}` : ''}`);
  }
  console.log(`\n${res.length - fail}/${res.length} passed`);
  if (a.json) writeFileSync(a.json, JSON.stringify(res, null, 1));
} catch (e) { fail++; console.error(String(e.message || e)); } finally { await s.cleanup(); }
process.exit(fail || s.bad ? 1 : 0);
