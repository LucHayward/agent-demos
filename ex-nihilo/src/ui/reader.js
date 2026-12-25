/* ─────────────────────────────────────────────────────────────────────────────
   READER — this page's own source, file by file, with a list of contents.
   ───────────────────────────────────────────────────────────────────────────── */
E.reader = ({ root, files }) => {
  const { $, el } = E, PARTS = { engine: 'Engine', audio: 'Score', scenes: 'Acts', ui: 'Page' };
  const count = n => n.toLocaleString('en'), code = root.querySelector('.code'), [ink] = code.children;

  // Every line is a box of its own, so that one that is longer than the window is wide can go on below, a little further in. A comment may span several.
  const lines = f => {
    const rows = f.src.split('\n'); let open = '';
    return E.highlight(f.src, f.name.endsWith('.js')).split('\n').map((html, i) => {
      const s = open + html, at = s.lastIndexOf('<i '); open = at > s.lastIndexOf('</i>') ? s.slice(at, s.indexOf('>', at) + 1) : '';
      return `<div style="--in:${rows[i].search(/\S|$/)}ch">${s}${open && '</i>'}</div>`;
    }).join('');
  };
  const show = f => {
    for (const x of files) x.button?.setAttribute('aria-current', x === f);
    $('file').textContent = f.path; ink.innerHTML = lines(f); code.scrollTo(0, 0);
  };
  const part = ([dir, title]) => {
    const mine = files.filter(f => f.dir === dir); if (!mine.length) return [];
    for (const f of mine) f.button = el('button', { onclick: () => show(f) }, el('span', {}, f.name), el('span', {}, count(f.lines)));
    return [el('h3', {}, title), ...mine.map(f => f.button)];
  };
  const colophon = el('p', {}, 'This is the text of the page you have open, read back from the page itself.');
  $('files').append(...Object.entries(PARTS).flatMap(part), colophon);
  $('extent').textContent = `${count(files.reduce((n, f) => n + f.lines, 0))} lines in ${files.length} files`;

  // Opens at the file of an act, or at the beginning.
  return { open(id) { show(files.find(f => f.name.endsWith(`-${id}.js`)) || files[0]); } };
};
