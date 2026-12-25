/* ─────────────────────────────────────────────────────────────────────────────
   CHECKS — every act measured against a known answer, one test at a time, on
   the machine in front of the viewer. The needle shows where the measurement fell
   between the limits; failures are shown as plainly as passes. Each row says what
   it ran, and the page says how many of them ran what the viewer has changed.
   One check of each act follows the hand of whoever changes its physics, and says
   what it finds in the picture.
   ───────────────────────────────────────────────────────────────────────────── */
// Beside a picture there is less room: what was measured, what came out, what should have. A symbol stands behind every number, words are said once.
E.worded = unit => unit.length > 3;
E.finding = ({ name, got, expect, limit, unit }) => {
  const short = x => !Number.isFinite(x) ? 'no result' : Number.isInteger(x) || Math.abs(x) < 1e-3 || Math.abs(x) >= 1e5 ? E.number(x)
    : (+x.toPrecision(4)).toLocaleString('en', { maximumFractionDigits: 6 }).replace('-', '−');
  return [name, E.withUnit(short(got), Number.isFinite(got) && !E.worded(unit) ? unit : ''),
    `should be ${E.withUnit(expect || !limit ? short(expect) : `under ${short(limit)}`, unit)}`];
};

E.checks = ({ root, onDone }) => {
  const list = E.$('tests'), count = E.$('count'), bench = E.$('bench'), { shaders, worded } = E;
  const told = new Map();                                                // version of the shaders → how many checks passed
  let turn = 0, last = Promise.resolve(), follow = true;
  for (const type of ['wheel', 'pointerdown', 'keydown']) root.addEventListener(type, () => { follow = false; }, { passive: true });

  const cell = (name, ...kids) => E.el('span', { className: name }, ...kids), note = (...kids) => E.el('small', {}, ...kids);
  const see = li => li.scrollIntoView({ block: 'center', behavior: 'smooth' });

  // One test after the other, once `ready`. A new round, or stop(), ends the one before, but never in the middle of a test. → results, or null if it was ended
  const measure = (tests, before, after, ready) => {
    const mine = ++turn;
    return last = last.then(async () => {
      const results = []; await ready;
      for (const [i, test] of tests.entries()) {
        await before(i); if (mine !== turn) return null;
        const r = await E.runTest(test); if (mine !== turn) return null;
        results.push(r); after(i, r);
      }
      return results;
    });
  };

  // What a check ran, from the record of what it ran.
  const ran = ({ ran }) => !ran.length ? 'JavaScript' : ran.some(shaders.drawn) ? 'the shader you see' : ran.find(p => p.apart?.length)?.apart ?? `a test shader${ran.some(shaders.related) ? ' with the same formulas' : ''}`;
  // What the viewer has changed, and how many of these checks ran it. All of them can pass and still say nothing about the change.
  const about = results => {
    const all = shaders.byHand(), names = xs => xs.map(x => x.name).join(', ').replace(/, ([^,]*)$/, ' and $1'), it = all.length > 1 ? 'them' : 'it';
    if (!all.length) return '';
    const n = results.filter(r => r.ran.some(shaders.changed)).length, idle = all.filter(x => !results.some(r => r.ran.some(p => shaders.parts(p).has(x))));
    return n ? `You changed ${names(all)}. ${n} of these checks use${n > 1 ? '' : 's'} ${it}.${idle.length ? ` None runs ${names(idle)}.` : ''}` : `None of these checks runs ${names(all)}, which you changed.`;
  };

  const row = (act, test) => {
    const unit = test.unit || '';
    const put = (node, value) => {
      const number = E.number(value);
      node.replaceChildren(...E.raised(worded(unit) ? number : E.withUnit(number, unit)), ...(worded(unit) ? [note(E.raised(unit))] : []));
      return node;
    };
    const got = cell('got'), needle = E.el('i'), off = cell('off'), verdict = cell('verdict'), error = E.el('pre'), tag = note();
    const li = E.el('li', {}, cell('act', act, tag), cell('name', E.raised(test.name), note(E.raised(test.source || ''))),
      got, put(cell('want'), test.expect), cell('dial', needle), off, verdict, error);
    li.dataset.state = 'waiting';
    return {
      li,
      start() { li.dataset.state = 'running'; got.textContent = 'measuring'; if (follow) see(li); },
      finish(r) {
        const of = r.limit ? r.err / r.limit : r.err ? Infinity : 0, side = Math.sign(r.got - r.expect) || 1;
        li.dataset.state = r.pass ? 'pass' : 'fail'; tag.textContent = ran(r);
        Number.isFinite(r.got) ? put(got, r.got) : got.textContent = 'no result';
        const [k, sign] = r.relative ? [100, '%'] : [1, ''];
        if (Number.isFinite(r.err)) {
          const [by, most] = E.errorOf(k * r.err, k * r.limit);
          off.replaceChildren(...E.raised(by + sign), note(E.raised(`at most ${most}${sign}`)));
        }
        verdict.textContent = r.pass ? 'pass' : 'fail';
        needle.style.left = `${50 + 50 * clamp(side * of, -1.12, 1.12)}%`;
        error.textContent = r.error ?? '';
      },
    };
  };

  return {
    get summary() { return told.get(shaders.version) ?? null; },
    stop() { turn++; return last; },
    one(test) { return last = last.then(() => E.runTest(test)); },       // a single one, after those that are being run
    // The checks of one act, for the editor: how many passed, what that says about the change, and what failed. The one that belongs to the physics of the
    // act comes first. Then a quantity that came out wrong says more than a ratio, and a ratio more than an error that is not zero.
    async act(id, tell) {
      const tests = E.byId[id].tests || []; let shown = 0;
      const results = await measure(tests, async i => { if (performance.now() - shown < 80) return; tell(`Checking, ${i} of ${tests.length}`); await E.painted(); shown = performance.now(); }, () => {});
      if (!results) return null;
      const failed = results.filter(r => !r.pass), own = E.PHYSICS[id] && E.physics(id).check;
      const rank = r => own && r.name.startsWith(own) ? 0 : !Number.isFinite(r.got) ? 5 : !r.expect ? 3 : Math.abs(r.got / r.expect - 1) < 0.05 ? 4 : r.unit ? 1 : 2;
      failed.sort((a, b) => rank(a) - rank(b));
      return { passed: results.length - failed.length, total: results.length, about: about(results), failed: failed.map(E.finding) };
    },
    async run(ready) {
      let t0; const jobs = E.segments.filter(g => !g.part).flatMap(g =>
        (E.byId[g.id].tests || []).map((test, i) => ({ test, row: row(i ? '' : E.SCRIPT[g.id].name, test) })));
      let passed = 0; follow = true;
      const tell = () => { count.replaceChildren(E.el('b', {}, passed), ` of ${jobs.length}`); };
      list.replaceChildren(...jobs.map(j => j.row.li)); root.scrollTop = 0; tell();
      bench.textContent = 'Measuring on this machine, now';
      const results = await measure(jobs.map(j => j.test), i => { t0 ??= performance.now(); jobs[i].row.start(); return E.painted(); }, (i, r) => { if (r.pass) passed++; jobs[i].row.finish(r); tell(); }, ready);
      if (!results) return;
      const summary = { passed, total: results.length }; told.set(shaders.version, summary);
      const seconds = ((performance.now() - t0) / 1000).toFixed(1), wrong = results.length - passed;
      bench.textContent = [wrong && `${wrong} did not pass.`, `Measured on this machine in ${seconds} seconds.`, about(results)].filter(Boolean).join(' ');
      if (follow) see(list.querySelector('[data-state=fail]') || list.firstChild);
      onDone(summary);
    },
  };
};

// While the number that is an act's physics is moved, the check that belongs to it is measured again and again, and what it finds stands in the
// picture in the type of the captions, for the whole room. It stays there for as long as the check fails.
E.gauge = ({ root, measure }) => {
  const [name, value, known] = root.children;
  const times = { web: [1000], life: [900], mind: [250] };             // its last two, in milliseconds. In the other acts it is quick
  let act = null, held = false, due = false, moved = 0, began = 0, leaving, busy = null;
  const test = () => E.byId[act].tests?.find(t => t.name.startsWith(E.physics(act).check)), slow = () => Math.min(...times[act] ?? [0]) > 100;
  const write = (state, got, want) => {
    root.className = `on ${state}`; name.textContent = E.physics(act).check;
    value.replaceChildren(...E.raised(got)); known.replaceChildren(...E.raised(want));
    const em = parseFloat(getComputedStyle(value).fontSize);             // it keeps the width of its longest number, so that the words stand still
    value.style.minWidth = state && `${value.offsetWidth / em}em`;
  };
  const wait = () => { const { expect, tol, abs, unit = '' } = test(); write('', 'measuring', E.finding({ expect, limit: abs ?? tol, unit })[2]); };
  const leave = () => { act = null; due = false; clearTimeout(leaving); root.classList.remove('on'); };
  const settle = () => {
    const over = act && !held && !(root.matches('.fail') && E.shaders.version);         // with nothing changed a red one goes as well
    clearTimeout(leaving); if (over) leaving = setTimeout(leave, root.matches('.pass, .fail') ? 3000 : 0);
  };
  // Four times a second while the number moves, every time after the picture has followed. A slow one waits until the hand rests, or lets go.
  const follow = () => busy ??= rounds().finally(() => { busy = null; });
  const rounds = async () => {
    while (due) {
      const id = act, early = held ? (slow() ? moved + 300 : began + 250) - performance.now() : 0; if (early > 0) { await E.sleep(early); continue; }
      await E.painted(); if (id !== act) continue;
      due = false; began = performance.now(); const r = await measure(test()), [, got, want] = E.finding(r);
      times[id] = [times[id]?.at(-1) ?? 0, r.ms]; if (id !== act || due && slow()) continue;
      write(r.pass ? 'pass' : 'fail', !r.expect && r.limit ? `off by ${got}` : got, want);
    }
  };
  return {
    take(id) {
      if (id !== act) { leave(); value.style.minWidth = ''; }
      act = id; held = true; clearTimeout(leaving);
      if (!test()) act = null; else if (!slow()) { due = true; follow(); } else if (!root.matches('.on')) wait();
    },
    moves() { moved = performance.now(); },
    changed() {                                                         // the shaders were
      if (!act) return;
      clearTimeout(leaving); moved = performance.now(); due = true; if (slow()) wait();
      follow().then(settle);
    },
    async letGo() { held = false; await busy; settle(); return !!act; },  // is it still there?
    leave,
  };
};
