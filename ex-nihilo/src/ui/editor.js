/* ─────────────────────────────────────────────────────────────────────────────
   EDITOR — change the shaders of the act on screen while it runs. A new text goes
   to every program that has it, to all of them together, or to none: then what is
   wrong stands at its line, and the last version that worked keeps running.
   Each act opens at the line that is its physics. Any number can be dragged, and
   that one can be told to move by itself.
   ───────────────────────────────────────────────────────────────────────────── */

// For each act: the program to open; the code to find in it; the number in that code, whatever it has become since; what to make of it; what then
// happens; the check that then has to fail; and what the button that does it says. For an act that shows less and less of it as time goes on, also the
// age in seconds from which it first begins again. And whether it begins again afterwards: what gravity has made does not go away with it.
E.PHYSICS = {
  web: ['web.poisson', 'g = 1.0*k*strength/(k2', '1.0', 0, 'No gravity: nothing falls together.',
    'Growth of a ripple', 'Switch gravity off', Infinity, true],
  galaxy: ['galaxy.step', '#define GH 2.60913', '2.60913', 0, 'No dark matter: the outer stars fly off.',
    'Once around, at this pace', 'Remove the dark matter', 10],
  hole: ['hole.image', '3.0*(K - 2.0*a*lam + a*a)', '3.0', 0, 'Gravity no longer bends light: the hole is a black ball.',
    'Diameter of the shadow, no spin', 'Let light go straight'],
  planet: ['atmosphere', 'ATM_BR vec3(4.848e-3, 11.49e-3, 28.75e-3)', '28.75e-3', 0, 'The air no longer scatters blue: the sea turns black.',
    'Colour of the zenith', 'Take away the blue sky'],
  land: ['land.sweep', 'k < 4', '4', 0, 'Mountains cast no shadow: the valley lights up.',
    'Shadow of a long ridge', 'Take away the shadows'],
  life: ['life.react', 'F*(1.0 - c.x)', '1.0', 0, 'No more food: the cells starve.',
    'Cells after six rounds', 'Starve the cells'],
  nerve: ['nerve.step', 'gK = 36.0*o.w', '36.0', 0, 'No potassium channels: a cell that has fired stays on.',
    'Resting potential', 'Block the potassium'],
  chip: ['chip.gate', 'int[4](1, 1, 1, 0)', '0', 1, 'Every gate now says 1, whatever comes in: the machine is stuck.',
    'State bits the gates get wrong', 'Stick every gate at 1'],
  mind: ['mind.activate', 'float g = 1.0;', '1.0', 0, 'The neurons no longer answer: the picture fades.',
    'What it knows', 'Silence the neurons'],
};
E.physics = id => {
  const [name, code, number, to, effect, check, press, old = Infinity, anew = false] = E.PHYSICS[id], say = `Drag this ${number} to ${to}. ${effect}`;
  const i = code.indexOf(number), plain = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`(${plain(code.slice(0, i))})(${E.NUMBER})${plain(code.slice(i + number.length))}`);
  // Where the number stands in a row of source, and how many others come before it.
  const at = row => { const m = line.exec(row), from = m?.index + m?.[1].length; return m && { from, was: m[2], nth: row.slice(0, from).match(new RegExp(E.NUMBER, 'g'))?.length ?? 0 }; };
  const now = () => {                                                   // what it is in the text that is running
    const p = E.programs.find(p => p.name === name), texts = p ? [...E.shaders.parts(p)].map(x => x.text) : [E.glsl[name] ?? ''];
    for (const row of texts.join('\n').split('\n')) { const it = at(row); if (it) return parseFloat(it.was); }
  };
  return { name, number, to, say: `// ${say}`, check, press, old, anew, at, now, there: () => now() === to, moved: () => now() !== parseFloat(number) };
};

E.editor = ({ onChange, beforeFirst, onHand }) => {
  const { $, el, shaders } = E, [text, ink, gutter, page, pick, verdict, answer, revert] = ['text', 'ink', 'gutter', 'page', 'pick', 'verdict', 'answer', 'revert'].map($);
  const view = page.parentElement, owner = p => p.name.split('.')[0], source = () => doc.map(r => r.text).join('\n');
  let entries = [], root = null, doc = [], hint = null;                 // what the menu offers; the text that is open, row by row; the physics of the act
  let wrong = new Map(), turn = 0, timer = 0;                           // row → what is wrong there; counts what puts an end to a compilation under way
  let drag = null, grid = null;                                         // the number that is held; how wide a letter is, and how high a line

  const draft = () => drag?.src ?? text.value, isHint = row => !!hint && row?.trim() === hint.say;
  const paint = () => {
    const rows = draft().split('\n'), html = E.highlight(rows.join('\n')).split('\n'), i = rows.findIndex(isHint), it = i >= 0 && hint.at(rows[i + 1]);
    if (it) {
      let n = 0; html[i] = `${html[i].replace(/^\s*/, '$&<b class="hint">').replace(hint.number, '<i class="n">$&</i>')}</b>`;
      html[i + 1] = html[i + 1].replace(/<i class="n/g, all => n++ === it.nth ? `${all} it` : all);
    }
    ink.innerHTML = `${html.join('\n')}\n`;
    gutter.innerHTML = rows.map((_, i) => wrong.has(i) ? `<b>${i + 1}</b>` : i + 1).join('\n');
  };

  /* ── compiling ────────────────────────────────────────────────────────── */
  const relabel = () => {
    entries.forEach((e, i) => { pick.options[i].textContent = e.names.join(', ') + (e.changed() ? ' (changed)' : ''); });
    revert.disabled = !wrong.size && !shaders.version;
  };
  // Whoever keeps tables that were made with the old programs is told.
  const exchanged = programs => {
    for (const id of new Set(programs.map(owner))) (id === 'atm' ? E.atmosphere : E.byId[id])?.edited?.();
    answer.textContent = ''; onChange();
  };
  const report = r => {
    const was = wrong.size; wrong = r.errors ?? new Map();
    if (r.errors) {
      verdict.replaceChildren(...[...wrong].slice(0, 3).map(([n, what]) => el('button', { onclick: () => goTo(n) }, `Line ${n + 1}  ${what}`)), el('span', {}, 'Still running the last version that worked.'));
      return;
    }
    const names = r.programs.map(p => p.name), at = E.frame, mine = turn;
    if (!names.length) { if (was) verdict.textContent = 'This is what is running.'; return; }
    verdict.textContent = `Compiled in ${r.ms.toFixed(0)} ms: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.`;
    exchanged(r.programs);
    setTimeout(() => { if (mine === turn && doc === r.doc && !r.programs.some(p => p.drew >= at)) verdict.append(' The picture does not need it at the moment.'); }, 900);
  };
  // One batch at a time, and then the newest draft.
  let next = null, work = null;
  const compile = () => { clearTimeout(timer); next = draft(); return work ??= batches().finally(() => { work = null; }); };
  const batches = async () => {
    while (next !== null) {
      const mine = turn, src = next; next = null;
      if (!shaders.version && src !== source()) { await beforeFirst(); if (mine !== turn || next !== null) continue; }
      const r = await shaders.change(root, doc, src, () => mine === turn); if (!r || mine !== turn) continue;
      if (r.doc) doc = r.doc;
      report(r);
      if (r.doc && !drag && text.value === src && source() !== src) {                      // an #include has come or gone, and is written out again
        const i = text.selectionStart; text.value = source(); text.setSelectionRange(i, i);
      }
      relabel(); paint(); await new Promise(requestAnimationFrame);
    }
  };
  const goTo = n => {
    const rows = text.value.split('\n'), start = rows.slice(0, n).reduce((sum, r) => sum + r.length + 1, 0);
    select(start, start + rows[n].length);
    view.scrollTo({ top: Math.max(0, n - 6) * grid.line, behavior: 'smooth' });
  };
  const select = (from, to) => { text.setSelectionRange(from, to); text.focus({ preventScroll: true }); };
  // Replaces a stretch of text as if it had been typed: the only way that keeps the browser's undo history.
  const type = (from, to, what) => { select(from, to); document.execCommand('insertText', false, what); };

  /* ── numbers that can be dragged ──────────────────────────────────────── */
  const metrics = () => {
    const s = getComputedStyle(text), probe = el('span', {}, '0'.repeat(100)); ink.append(probe);
    const ch = probe.getBoundingClientRect().width / 100; probe.remove(); ink.style.setProperty('--gutter', `${gutter.offsetWidth}px`);
    return { ch, line: parseFloat(s.lineHeight) };
  };
  const numberAt = (e, slack = 0) => {
    const box = text.getBoundingClientRect(), rows = text.value.split('\n');
    const row = Math.floor((e.clientY - box.top) / grid.line), col = (e.clientX - box.left) / grid.ch; if (rows[row] === undefined) return null;
    const over = (i, s) => col >= i - slack && col <= i + s.length + slack, offset = n => rows.slice(0, n).reduce((sum, r) => sum + r.length + 1, 0);
    const found = (n, i, was) => ({
      start: offset(n) + i, end: offset(n) + i + was.length, was, caret: offset(row) + Math.round(col),
      physics: isHint(rows[n - 1]) && hint.at(rows[n])?.from === i,
    });
    if (isHint(rows[row])) {                                            // the number in the sentence stands for the one in the line below it
      const it = hint.at(rows[row + 1]), { left, right } = ink.querySelector('.hint .n').getBoundingClientRect(), more = slack * grid.ch;
      return it && e.clientX >= left - more && e.clientX <= right + more ? found(row + 1, it.from, it.was) : null;
    }
    for (const m of rows[row].replace(/\/\/.*/, '').matchAll(new RegExp(E.NUMBER, 'g'))) if (over(m.index, m[0])) return found(row, m.index, m[0]);
    return null;
  };
  // 150 pixels take any number down to 0, or to its double. It keeps its decimals, and whether it is a float.
  const hex = s => /^0x/.test(s), nudged = (was, dx) => {
    if (hex(was)) return `0x${clamp(Math.round(parseInt(was) * (1 + dx / 150)), 0, 0xffffffff).toString(16)}${/u$/.test(was) ? 'u' : ''}`;
    const [, digits, rest] = /^([\d.]+)(.*)$/.exec(was), places = (digits.split('.')[1] || '').length, v = parseFloat(digits), least = 10 ** -places;
    const power = 10 ** Math.floor(Math.log10(v / 50)), step = v ? Math.max(least, [5, 2, 1].find(k => k * power <= v / 50) * power) : least;
    return Math.max(0, v + Math.round((v || 5 * least) * dx / 150 / step) * step).toFixed(places) + (digits.endsWith('.') ? '.' : '') + rest;
  };
  text.addEventListener('pointermove', e => { if (!drag) page.classList.toggle('dragging', !e.buttons && !!numberAt(e)); });
  // While a number is held it is a uniform in every program that has it, so that the picture follows at once. Where the language wants
  // a constant, as in the size of an array, it follows as fast as this GPU can compile. When it is let go, the text itself is compiled.
  const put = (d, what) => d.before.slice(0, d.start) + what + d.before.slice(d.end);
  const hold = async d => {
    await work;                                                         // what was typed just before comes first
    if (d === drag && !shaders.version) await beforeFirst(); if (d !== drag) return;
    const r = await shaders.change(root, doc, put(d, shaders.HELD), () => d === drag, !hex(d.was) && /[.e]|f$/i.test(d.was) ? 'float' : /u$/.test(d.was) ? 'uint' : 'int');
    if (d === drag) { d.held = r; follow(d); }
  };
  const follow = d => {
    if (d.held?.set) { d.held.set(hex(d.now) ? parseInt(d.now) : parseFloat(d.now)); exchanged(d.held.programs); } else if (d.held) compile(); else d.holding ??= hold(d);
  };
  // `onHand` is told when the number that is the physics of the act is taken, when the hand moves, and how it is let go: 'left' or 'changed'. When
  // any other number is taken it is told null.
  const take = (n, x) => { drag = { ...n, x, now: n.was, before: text.value, src: text.value }; onHand(n.physics ? 'taken' : null); };
  const pull = (x, times = 1) => {
    if (drag.physics) onHand('moved');
    const now = nudged(drag.was, (x - drag.x) * times); if (now === drag.now) return;
    drag.now = now; drag.src = put(drag, now); paint(); follow(drag);
  };
  const letGo = () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.now !== d.was) type(d.start, d.end, d.now);
    if (d.now === d.was && !d.alone) select(d.caret, d.caret);          // a click, or back where it began
    else text.blur();                                                   // the keys still mean what they mean everywhere else
    const mine = turn; compile().then(() => { if (d.physics && !drag) onHand(d.now === d.was || mine !== turn ? 'left' : 'changed'); });
  };
  text.addEventListener('mousedown', e => {
    const n = e.button === 0 && !e.shiftKey && numberAt(e); if (n) { e.preventDefault(); take(n, e.clientX); }
  });
  addEventListener('mousemove', e => { if (drag && !drag.alone) pull(e.clientX, e.shiftKey ? 10 : 1); });
  addEventListener('mouseup', () => { if (!drag?.alone) letGo(); });
  addEventListener('keydown', e => {                                    // a command finds the text as it is on the screen
    if (!/^(Shift|Control|Alt|Meta)$/.test(e.key) && !(drag?.alone && e.repeat)) letGo();
  }, true);
  // A finger that sets out sideways from a number drags it. Any other scrolls.
  let from = null; const finger = e => ({ clientX: e.touches[0].clientX, clientY: e.touches[0].clientY });
  text.addEventListener('touchstart', e => { from = e.touches.length === 1 ? finger(e) : null; }, { passive: true });
  text.addEventListener('touchmove', e => {
    const at = finger(e), aside = from && Math.abs(at.clientX - from.clientX) > Math.abs(at.clientY - from.clientY), n = aside && (numberAt(from) || numberAt(from, 1.5));
    from = null; if (n) take(n, at.clientX);
    if (drag) { e.preventDefault(); pull(at.clientX); }
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) text.addEventListener(type, letGo);
  // Whoever reaches for a number that moves by itself has it. The second press of a double click on its button does not count.
  const takeOver = e => { if (drag?.alone) e.detail > 1 ? e.stopPropagation() : letGo(); };
  for (const type of ['mousedown', 'touchstart']) addEventListener(type, takeOver, true);

  /* ── typing ───────────────────────────────────────────────────────────── */
  text.addEventListener('input', () => { paint(); clearTimeout(timer); timer = setTimeout(compile, 300); });
  text.addEventListener('keydown', e => {
    if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); type(text.selectionStart, text.selectionEnd, '  '); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); compile(); }
  });

  /* ── choosing a text ──────────────────────────────────────────────────── */
  const read = () => {
    turn++; next = drag = null; clearTimeout(timer); wrong = new Map();
    doc = shaders.open(root, row => hint?.at(row) ? row.match(/^\s*/)[0] + hint.say : '');
    text.value = source(); relabel(); paint(); grid = metrics();
  };
  const show = entry => {
    root = entry.piece; pick.value = entries.indexOf(entry); read(); verdict.textContent = 'Change anything. Any number can be dragged.';
    const rows = doc.map(r => r.text), i = rows.findIndex(isHint), end = i < 0 ? 0 : (hint.at(rows[i + 1]).from + 12) * grid.ch + gutter.offsetWidth;
    view.scrollTo(Math.max(0, end - view.clientWidth), Math.max(0, i * grid.line - view.clientHeight / 3));
  };
  addEventListener('resize', () => {                                     // the letters follow the window, and the same lines stay in view
    if (!root) return;
    const was = grid; grid = metrics(); view.scrollTo(view.scrollLeft * grid.ch / was.ch, view.scrollTop * grid.line / was.line);
  });
  const ready = async () => { if (root) await compile(); };              // resolves when what is running is what is written
  pick.onchange = async () => { await ready(); show(entries[pick.value]); };

  return {
    ready,
    restore() { const programs = shaders.restore(); if (root) read(); verdict.textContent = 'Everything is as it came.'; exchanged(programs); },
    // Opens at the physics of the act or, if that cannot be found, at the first of its longest programs, which is usually the one that draws the picture.
    async open(id) {
      await ready();
      hint = E.PHYSICS[id] ? E.physics(id) : null; entries = []; answer.textContent = '';
      const group = (title, list) => el('optgroup', { label: title }, list.map(e => el('option', { value: entries.push(e) - 1 })));
      const programs = list => shaders.families(list).map(f => ({ piece: shaders.text(f[0]), names: f.map(p => p.name), changed: () => f.some(shaders.changed) }));
      const chunks = shaders.common().map(x => ({ piece: x, names: [x.name], changed: () => x.changed }));
      const mine = programs(E.programs.filter(p => owner(p) === id)), shared = [...programs(E.programs.filter(p => !E.byId[owner(p)])), ...chunks];
      pick.replaceChildren(group(`Shaders in “${E.SCRIPT[id].name}”`, mine), group('Shared by all acts', shared));
      const length = e => e.piece.text.length, longest = Math.max(...mine.map(length));
      show(entries.find(e => e.names.includes(hint?.name)) || mine.find(e => length(e) > 0.9 * longest) || shared[0]);
    },
    // Moves the number of the physics to where its sentence wants it, as a hand would, and lets go. A key or a press takes over.
    async move() {
      const rows = text.value.split('\n'), i = rows.findIndex(isHint), it = i >= 0 && hint.at(rows[i + 1]); if (!it || drag) return;
      const start = rows.slice(0, i + 1).reduce((sum, r) => sum + r.length + 1, 0) + it.from, v = parseFloat(it.was);
      take({ start, end: start + it.was.length, was: it.was, physics: true, alone: true }, 0); revert.disabled = false;
      const d = drag, way = (hint.to ? 150 : 165) * (hint.to - v) / (v || 5);
      follow(d); await Promise.all([d.holding, E.sleep(1500)]);         // time to see how it was
      for (let k = 0, t0 = performance.now(); k < 1 && d === drag; await new Promise(requestAnimationFrame)) {
        k = step01(t0, t0 + 2500, performance.now()); pull(way * smooth(0, 1, k));
      }
      if (d === drag) letGo();
    },
    // How many checks passed, and up to three that did not; or a line of text while they run.
    answer(r) {
      if (!r?.total) { answer.textContent = r ?? ''; return; }
      const failed = r.failed.slice(0, 3).map(([name, got, want]) => el('p', {}, E.raised(name), ': ', el('b', {}, E.raised(got)), ', ', E.raised(want), '.'));
      answer.replaceChildren(el('span', {}, `${r.passed} of ${r.total}`), el('span', {}, ...failed.length ? failed : [r.about]));
    },
  };
};
