// Concatenates src/ into one HTML file. No bundler, no minifier: what ships is what you read.
//   node tools/build.mjs                         → ex-nihilo.html
//   node tools/build.mjs --dev --only=hole --out=x.html   (engine + chosen scenes, no UI; used by the other tools)
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const parseArgs = argv => {
  const o = { _: [] };
  for (const a of argv) { const m = a.match(/^--([\w-]+)(?:=(.*))?$/s); m ? o[m[1]] = m[2] ?? true : o._.push(a); }
  return o;
};
const js = dir => { const d = resolve(ROOT, dir); return existsSync(d) ? readdirSync(d).filter(f => f.endsWith('.js')).sort().map(f => join(dir, f)) : []; };
const sceneId = f => f.match(/([a-z]+)\.js$/)[1];

export function build({ dev = false, only, out, audio = !dev, scenes = 'src/scenes', extra = [] } = {}) {
  const ids = only ? [].concat(only).join(',').split(',') : null;
  const files = [...js('src/engine'), ...(audio ? js('src/audio') : []), ...js(scenes).filter(f => !ids || ids.includes(sceneId(f))), ...(dev ? extra : js('src/ui'))];
  const code = files.map(f => {
    const src = readFileSync(resolve(ROOT, f), 'utf8');
    if (/<\/script/i.test(src)) throw new Error(`${f} contains a closing script tag`);
    return `\n/* ═══ ${f} ═══ */\n${src}`;
  }).join('\n');
  const read = p => existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), 'utf8') : '';
  // default-src 'none': the browser refuses every fetch that is not allowed here by name.
  const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; worker-src blob:; base-uri 'none'; form-action 'none'`;
  const page = dev ? [] : ['src/ui/body.html', 'src/ui/style.css'], long = p => readFileSync(resolve(ROOT, p), 'utf8').trimEnd().split('\n').length;
  const stats = { lines: [...files, ...page].reduce((n, p) => n + long(p), 0), files: files.length + page.length };      // counted as the page counts them, see S
  // The licences of the published code ask to go with it: the end of CREDITS.md follows the page as a comment.
  const [, notices = ''] = dev ? [] : read('CREDITS.md').split('\n## Licence notices\n');
  if (!dev && (!notices || notices.includes('--'))) throw new Error('CREDITS.md needs a part "Licence notices", without double hyphens');
  const html = `<!doctype html>
${dev ? '' : '<!-- The licences of the published code in this file are at its end. -->\n'}<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>EX NIHILO: a universe in one file</title>
<link rel="icon" href="data:,">
<style>
${dev ? 'html,body{margin:0;background:#000;overflow:hidden}canvas{display:block;position:absolute;left:0;top:0}' : read('src/ui/style.css')}
</style>
</head>
<body>
${dev ? '<canvas id="gl"></canvas>' : read('src/ui/body.html')}
<script>
(() => { 'use strict';
${code}
${dev ? 'window.E = E;' : `E.build = ${JSON.stringify(stats)};\nE.main();`}
})();
</script>
</body>
</html>
${dev ? '' : `<!--\nLicence notices\n\n${notices.replace(/^```\n/gm, '').trim()}\n-->\n`}`;
  const path = out ? resolve(out) : join(ROOT, 'ex-nihilo.html');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, html);
  return { path, bytes: Buffer.byteLength(html), ...stats };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2)), r = build({ dev: !!a.dev, only: a.only, out: a.out, scenes: a.scenes, audio: a.audio === undefined ? undefined : a.audio !== '0' });
  console.log(`${r.path}\n${(r.bytes / 1024).toFixed(0)} KB, ${r.lines} lines, ${r.files} source files`);
}
