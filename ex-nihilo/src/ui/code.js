/* ─────────────────────────────────────────────────────────────────────────────
   CODE — colours for source text; the files this page was made of, cut out of the
   page itself; and its shaders, as the pieces they were written in.
   ───────────────────────────────────────────────────────────────────────────── */
E.NUMBER = String.raw`\b0x[\da-fA-F]+u?\b|\b\d+(?:\.\d*)?(?:[eE][-+]?\d+)?[uf]?(?!\w)|\B\.\d+(?:[eE][-+]?\d+)?f?`;

// JavaScript and GLSL at once: most of the shaders live inside template strings.
E.highlight = (() => {
  const GLSL = 'uniform|in|out|inout|flat|layout|precision|struct|void|bool|u?int|float|[iub]?vec[234]|mat[234]|u?sampler\\w+|discard';
  const JS = 'const|let|function|class|constructor|extends|new|of|await|async|yield|typeof|throw|try|catch|finally|this|null|undefined';
  const BOTH = 'if|else|for|while|do|break|continue|return|true|false';
  const COMMENT = String.raw`\/\*[^]*?(?:\*\/|(?![^]))|\/\/.*`, STRING = String.raw`'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"`;
  const TOKEN = new RegExp(String.raw`(${COMMENT})|(${STRING})|(^[ \t]*#\w+|\b(?:${GLSL}|${JS}|${BOTH})\b)|(${E.NUMBER})|[&<]`, 'gm');
  const safe = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return (src, script = true) => src.replace(TOKEN, (all, comment, string, word, number) => {
    const kind = comment ? 'c' : string ? 's' : !script ? '' : word ? 'k' : number ? 'n' : '';
    return kind ? `<i class="${kind}">${safe(all)}</i>` : safe(all);
  });
})();

// `page` is the text of the whole document as it was sent. The build leaves a marker line before each script.
E.files = page => {
  const cut = (from, to) => { const i = page.indexOf(from) + from.length; return page.slice(i, page.indexOf(to, i)); };
  const parts = cut('<script>\n', '\nE.build = ').split(/\/\* ═══ (.+?) ═══ \*\/\n/), files = [];
  for (let i = 1; i < parts.length; i += 2) files.push({ path: parts[i], src: parts[i + 1] });
  files.push({ path: 'src/ui/body.html', src: cut('<body>\n', '\n<script>') }, { path: 'src/ui/style.css', src: cut('<style>\n', '\n</style>') });
  for (const f of files) { f.src = f.src.trimEnd(); f.lines = f.src.split('\n').length; [, f.dir, f.name] = /([^/]+)\/([^/]+)$/.exec(f.path); }
  return files;
};

// The shortest list of changes that turns rows a into rows b: [from, to, rows to put there].
E.difference = (a, b) => {
  let head = 0, tail = 0; const most = Math.min(a.length, b.length);
  while (head < most && a[head] === b[head]) head++;
  while (tail < most - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const n = a.length - head - tail, m = b.length - head - tail, same = (i, j) => i < n && j < m && a[head + i] === b[head + j];
  const common = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)), out = [];                   // [i][j]: rows still in common after i and j
  for (let i = n; i--;) for (let j = m; j--;) common[i][j] = same(i, j) ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  for (let i = 0, j = 0; i < n || j < m;) {
    if (same(i, j)) { i++; j++; continue; }
    const from = i, put = j;
    while ((i < n || j < m) && !same(i, j)) i < n && (j === m || common[i + 1][j] >= common[i][j + 1]) ? i++ : j++;
    out.push([head + from, head + i, b.slice(head + put, head + j)]);
  }
  return out;
};

/* ── shaders ──────────────────────────────────────────────────────────────── */
// A piece is one text with a place of its own: a chunk in E.glsl, or one of the two texts of a program. #include puts pieces together. Some acts
// also paste the same lines into several programs; those are found by comparing. What is changed is changed in every program that has it.
E.shaders = (() => {
  const INCLUDE = /^\s*#include\s*<([\w-]+)>/, COMMON = new Set(Object.keys(E.glsl));      // what the engine offers. Acts add their own later, when they are built.
  const known = new WeakMap(), original = new Map();                     // piece by owner and key; changed program → the program it came as

  // The margin a text has in its JavaScript is taken off once.
  const flush = src => {
    const rows = src.trim().split('\n'), margin = Math.min(...rows.slice(1).filter(r => r.trim()).map(r => r.search(/\S/)));
    return rows.map((r, i) => i ? r.slice(margin) : r).join('\n');
  };
  class Piece {
    constructor(name, at, key) { Object.assign(this, { name, at, key }); this.text = this.shipped = flush(at[key]); }
    get text() { return this.at[this.key]; }
    set text(text) { this.at[this.key] = text; }
    get changed() { return this.text !== this.shipped; }
    read() {                                                             // its lines without their indents, and the names of what it includes
      if (this.seen !== this.text) { this.seen = this.text; this.lines = this.text.split('\n').map(r => r.trim()); this.names = this.lines.map(r => INCLUDE.exec(r)?.[1]).filter(Boolean); }
      return this;
    }
  }
  const piece = (name, at, key) => {
    if (!known.has(at)) known.set(at, new Map());
    const mine = known.get(at); if (!mine.has(key)) mine.set(key, new Piece(name, at, key)); return mine.get(key);
  };
  const chunk = name => piece(name, E.glsl, name), own = p => [piece(p.name, p, 'fs'), piece(p.name, p, 'vs')];
  const parts = p => { const all = new Set(own(p)); for (const x of all) for (const name of x.read().names) if (name in E.glsl) all.add(chunk(name)); return all; };      // grows while it is read
  const users = x => E.programs.filter(p => parts(p).has(x)), changed = p => [...parts(p)].some(x => x.changed);

  // The rows of a piece with its #includes written out, as E.include does it: each with the piece and line it is from, and `by`, what included that piece.
  const rows = (x, written = () => true, by, seen = new Set()) => x.text.split('\n').flatMap((text, line) => {
    const name = INCLUDE.exec(text)?.[1]; if (!name || seen.has(name) || !written(name) || !(name in E.glsl)) return [{ text, piece: x, line, by }];
    return rows(chunk(name), written, { piece: x, line, by }, seen.add(name));
  });
  // What the editor shows of a piece: everything that an act wrote is written out, a comment says whose text begins wherever it changes hands,
  // and `remark` may put another above the first row that it has something to say about. These comments belong to no piece.
  const open = (root, remark = () => '') => {
    let last = null, said = '';
    const doc = rows(root, name => !COMMON.has(name)).flatMap(r => {
      const out = [], put = text => out.push({ text }), shared = r.piece.at === E.glsl, n = r.piece !== last && shared && users(r.piece).length;
      if (n) put(`// shared: ${r.piece.name}, used by ${n} shader${n > 1 ? 's' : ''}`); else if (r.piece !== last && last) put(`// ${r.piece.name}`);
      if (!said && (said = remark(r.text))) put(said);
      last = r.piece; out.push(r); return out;
    });
    return Object.assign(doc, { remark });
  };

  /* ── what a new text means for the pieces ── */
  // Lines from..to of a piece, wherever else they stand. It is the same text if at least 100 characters around the place agree, or all there is.
  const twins = (x, from, to) => {
    const a = x.read().lines, n = to - from, found = [];
    for (const y of new Set([...Object.keys(E.glsl).map(chunk), ...E.programs.flatMap(own)])) {
      const b = y.read().lines; let best = 0, at = 0; if (y === x) continue;
      for (let k = 0; k + n <= b.length; k++) {
        let i = 0, up = 0, down = 0; while (i < n && a[from + i] === b[k + i]) i++; if (i < n) continue;
        while (up < from && up < k && a[from - up - 1] === b[k - up - 1]) up++;
        while (to + down < a.length && k + n + down < b.length && a[to + down] === b[k + n + down]) down++;
        const all = up + n + down === a.length && a.length === b.length, size = all ? Infinity : a.slice(from - up, to + down).join('').length;
        if ((n || up && down) && size >= 100 && size > best) { best = size; at = k; }
      }
      if (best) found.push({ piece: y, from: at, to: at + n });
    }
    return found;
  };
  // What counts of a text when it is compared with another: no notes, no margins, no empty lines.
  const code = rows => rows.map(r => r.trim()).filter(r => r && !r.startsWith('//')), written = name => !COMMON.has(name);
  // Whoever pastes a shader of their own over all of a text means that program alone, and exactly what is on the screen.
  const alone = (root, doc, fresh, row) => {
    const notes = new Set(doc.filter(r => !r.piece).map(r => r.text)), at = [], mine = fresh.filter((r, i) => !notes.has(r) && at.push(i));
    return { texts: new Map([[root, mine.join('\n')]]), edited: [root], where: new Map([[root, at]]), row };
  };
  // From what is in the editor and what it was opened with: the new text of every piece concerned; the pieces that were edited; and `where`, for the
  // lines of a piece the rows of the editor that they are in.
  const rewrite = (root, doc, draft) => {
    const fresh = draft.split('\n'), cuts = [], work = E.difference(doc.map(r => r.text), fresh), where = new Map(), row = work[0]?.[0] ?? 0; let shift = 0, next = 0;
    const words = rows => code(rows.map(r => r.text)).filter(r => /\w/.test(r)).length;
    const gone = words(doc.filter((_, i) => work.some(([from, to]) => i >= from && i < to))); if (gone > 4 && gone > words(doc) / 2) return alone(root, doc, fresh, row);
    const same = to => { for (; next < to; next++) { const { piece, line } = doc[next]; if (piece) (where.get(piece) ?? where.set(piece, []).get(piece))[line] = next + shift; } };
    for (const [from, to, put] of work) { same(from); next = to; shift += put.length - (to - from); }
    same(doc.length); shift = 0;
    for (const [from, to, put] of work) {
      const row = from + shift, gone = doc.slice(from, to).filter(r => r.piece), one = put.length && new Set(gone.map(r => r.piece)).size === 1, lines = new Map(); shift += put.length - (to - from);
      if (!gone.length && put.length) {                                  // only new lines: they belong with the line above or, below a note, with the next
        const above = doc[from - 1]?.piece, near = above ? doc[from - 1] : doc.slice(from).find(r => r.piece), line = near.line + (above ? 1 : 0);
        cuts.push({ piece: near.piece, from: line, to: line, put, row }); continue;
      }
      // A chunk that is taken out as a whole stays what it is for others: only its #include goes.
      const take = r => { if (!one && !where.has(r.piece) && r.by) take(r.by); else lines.set(r.piece, (lines.get(r.piece) ?? new Set()).add(r.line)); };
      gone.forEach(take); const start = cuts.length;
      for (const [x, set] of lines) for (const line of [...set].sort((a, b) => a - b)) {
        const last = cuts.length > start && cuts.at(-1); if (last && last.piece === x && last.to === line) last.to++; else cuts.push({ piece: x, from: line, to: line + 1, put: last ? [] : put, row });
      }
    }
    const texts = new Map(), all = cuts.flatMap(c => [c, ...twins(c.piece, c.from, c.to).map(t => ({ ...c, ...t }))]).sort((a, b) => b.from - a.from);
    for (const { piece, from, to, put, row } of all) {
      const now = texts.get(piece) ?? piece.text.split('\n'), at = where.get(piece) ?? []; at.length = now.length;
      now.splice(from, to - from, ...put); at.splice(from, to - from, ...put.map((_, i) => row + i)); texts.set(piece, now); where.set(piece, at);
    }
    const put = new Map([...texts].map(([x, now]) => [x, now.join('\n')])), typed = fresh.some(r => { const name = INCLUDE.exec(r)?.[1]; return name in E.glsl && written(name); });
    // Put together again it has to be what is on the screen. (An #include that was typed is only now written out.)
    if (!typed && under(put, () => code(rows(root, written).map(r => r.text)).join('\n')) !== code(fresh).join('\n')) return alone(root, doc, fresh, row);
    return { texts: put, edited: cuts.map(c => c.piece), where, row };
  };

  /* ── changing them ── */
  const byHand = new Set(); let version = 0, count = 0, holding = [];    // the pieces changed by hand, not for holding the same lines as another; 0: all as it came; programs with a held number
  // The places a program writes to. The driver does not draw with one that leaves a place out, and says so only on the console.
  const outputs = p => [...p.srcF.matchAll(/\bout\s+(?:highp\s+)?\w+\s+(\w+)/g)].map(m => E.gl.getFragDataLocation(p.p, m[1])).filter(n => n >= 0);
  const under = (texts, f) => {                                          // f, as if these texts were already in place
    const was = [...texts.keys()].map(x => [x, x.text]); for (const [x, text] of texts) x.text = text;
    try { return f(); } finally { for (const [x, text] of was) x.text = text; }
  };
  // Compiles every program that the draft of an opened piece would change, beside the ones that are running, and exchanges them all, or none.
  // `wanted` is asked before the exchange, for a newer draft may have come. → { doc, programs, ms }, or { errors: row → what is wrong }, or null.
  // With `held`, a type, the draft says HELD where a number is being dragged. The programs then take that number from set(), and the text is still the old one.
  const HELD = '_held', change = async (root, doc, draft, wanted, held) => {
    const t0 = performance.now(), { texts, edited, where, row } = rewrite(root, doc, draft), errors = new Map(), rowOf = r => where.get(r?.piece)?.[r.line];
    const tell = (n, what) => { if (!errors.has(n)) errors.set(n, what); };                            // row stands for what is not in the editor: the first that differs
    for (const [piece, text] of texts) text.split('\n').forEach((r, line) => {
      const name = INCLUDE.exec(r)?.[1]; if (name && !(name in E.glsl)) tell(rowOf({ piece, line }) ?? row, `there is no shared text called <${name}>`);
    });
    if (errors.size) return { errors };
    const programs = E.programs.filter(p => !held && holding.includes(p) || [...parts(p)].some(x => texts.has(x))), trials = under(texts, () => programs.map(p => { const t = p.again(held && `uniform ${held} ${HELD};\n`); t.start(); return t; }));
    while (!trials.every(t => t.done())) await new Promise(r => setTimeout(r, 4));
    const drop = () => { trials.forEach(t => t.free()); return null; };
    if (!wanted()) return drop();
    trials.forEach((t, i) => {
      const elsewhere = programs[i].name === root.name ? '' : `${t.name}, which shares this text: `;
      try {
        const all = outputs(programs[i]), left = outputs(t.finish()), lost = all.filter(n => !left.includes(n));
        if (lost.length) tell(row, `${elsewhere}it draws into ${all.length} textures at once and has to write to each: layout(location = ${lost[0]}) out is missing`);
      } catch (e) {
        if (!e.logs) throw e;                                            // the GPU was lost
        for (const [stage, log] of Object.entries(e.logs)) for (const [, n, what] of log.matchAll(/^ERROR: (?:-?\d+:(-?\d+): )?(?:'' : )?(.*)/gm)) {
          // The driver counts lines in the assembled text.
          const [fs, vs] = own(programs[i]), at = n > 0 ? under(texts, () => rowOf(rows(stage === 'vertex' ? vs : fs)[n - t.assemble('').split('\n').length])) : undefined;
          tell(at ?? row, at === undefined ? elsewhere + what : what);
        }
        if (e.link) tell(row, elsewhere + e.link.split('\n')[0]);
      }
    });
    if (errors.size) { drop(); return { errors: new Map([...errors].sort(([a], [b]) => a - b)) }; }
    const old = [...texts.keys()].map(x => [x, x.text]);
    programs.forEach((p, i) => { p.swap(trials[i]); if (original.has(p)) trials[i].free(); else original.set(p, trials[i]); });
    holding = held ? holding.concat(programs) : [];
    if (held) for (const [x, text] of old) x.text = text;                // swap() took the texts along
    if (held) return { programs, set(x) { for (const p of programs) { E.gl.useProgram(p.p); p.set({ [HELD]: x }); } } };
    for (const [x, text] of texts) x.text = text;
    edited.forEach(x => byHand.add(x)); if (texts.size) version = [...original.keys()].some(changed) ? ++count : 0;
    return { doc: open(root, doc.remark), programs, ms: performance.now() - t0 };
  };
  const restore = () => {
    const programs = [...original.keys()]; for (const [p, t] of original) { p.swap(t); t.free(); } original.clear();
    for (const name in E.glsl) if (known.get(E.glsl)?.has(name)) chunk(name).text = chunk(name).shipped;
    byHand.clear(); version = 0; holding = []; return programs;
  };

  /* ── who has what ── */
  // Programs of one text, whatever else they differ in, are one entry in the menu: nine lines in ten are the same.
  const alike = (p, q) => {
    const [a, b] = [p, q].map(p => [...own(p)[0].read().lines]), most = Math.max(a.length, b.length), same = a.filter(r => { const i = b.indexOf(r); if (i >= 0) b[i] = null; return i >= 0; });
    return same.length >= 0.9 * most;
  };
  const families = list => list.reduce((all, p) => { const f = all.find(f => alike(f[0], p)); f ? f.push(p) : all.push([p]); return all; }, []);
  const drawn = p => p.drew !== undefined && !p.apart;                   // it has made something of the picture. One that only works out numbers stands apart
  const acts = x => !(x.at === E.glsl && COMMON.has(x.name)), seen = x => acts(x) && (x.at === E.glsl ? users(x) : [x.at]).some(drawn);
  const related = p => [...parts(p)].some(x => seen(x) || acts(x) && x.read().lines.some((_, i) => twins(x, i, i + 1).some(t => seen(t.piece))));      // lines of an act, not only of the engine

  return {
    HELD, open, change, restore, parts, families, changed, drawn, related,
    get version() { return version; },
    text: p => own(p)[0],
    common: () => [...COMMON].map(chunk).filter(x => users(x).length),
    byHand: () => [...byHand].filter(x => x.changed),                    // what was changed by hand, and is still not as it came
  };
})();
