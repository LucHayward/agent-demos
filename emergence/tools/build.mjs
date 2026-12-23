#!/usr/bin/env node
// Builds emergence.html (everything inlined) and dev.html (loads src/ directly) from src/shell.html.
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CORE = ['util', 'glsl', 'gl', 'post', 'tex', 'ui', 'engine'].map((n) => `src/core/${n}.js`);
const AUDIO = ['src/audio/music.js'];
const SCENES = ['ignition', 'gravity', 'spacetime', 'worlds', 'flow', 'life', 'mind', 'finale'].map((n) => `src/scenes/${n}.js`);

// The page may not load anything from the network: no connect, img, font or script hosts.
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:; media-src blob:">`;

export function build() {
  const shell = readFileSync(join(ROOT, 'src/shell.html'), 'utf8');
  const files = [...CORE, ...AUDIO, ...SCENES];
  const present = files.filter((f) => existsSync(join(ROOT, f)));
  const sources = present.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]);
  const info = {
    files: sources.length,
    lines: sources.reduce((n, [, s]) => n + s.split('\n').length - 1, 0),
    bytes: sources.reduce((n, [, s]) => n + Buffer.byteLength(s), 0),
  };
  const inline = [
    `<script>window.EM = window.EM || {}; EM.buildInfo = ${JSON.stringify(info)};</script>`,
    ...sources.map(([f, s]) => `<script>\n// ---- ${f} ----\n${s.replace(/<\/(script)/gi, '<\\/$1')}</script>`),
    '<script>EM.boot();</script>',
  ].join('\n');
  writeFileSync(join(ROOT, 'emergence.html'), shell.replace('<!--CSP-->', () => CSP).replace('<!--SCRIPTS-->', () => inline));

  const loader = `<script>
(() => {
  window.EM = window.EM || {}; EM.buildInfo = ${JSON.stringify(info)};
  const only = new URLSearchParams(location.search).get('only')?.split(',');
  const files = ${JSON.stringify([...CORE, ...AUDIO])}.concat(
    ${JSON.stringify(SCENES)}.filter((f) => !only || only.some((n) => f.endsWith('/' + n + '.js'))));
  let i = 0;
  (function next() {
    if (i >= files.length) { EM.boot(); return; }
    const s = document.createElement('script');
    s.src = files[i++];
    s.onload = next;
    s.onerror = () => { console.warn('missing ' + s.src); next(); };
    document.body.appendChild(s);
  })();
})();
</script>`;
  writeFileSync(join(ROOT, 'dev.html'), shell.replace('<!--CSP-->', '').replace('<!--SCRIPTS-->', () => loader));
  return { ...info, missing: files.filter((f) => !present.includes(f)) };
}

// realpath: without it, running this through a symlinked path silently builds nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = build();
  console.log(`emergence.html: ${r.files} files, ${r.lines} lines, ${(r.bytes / 1024).toFixed(0)} KB of source`);
  if (r.missing.length) console.log(`missing: ${r.missing.join(', ')}`);
}
