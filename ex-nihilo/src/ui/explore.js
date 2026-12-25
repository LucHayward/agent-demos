/* ─────────────────────────────────────────────────────────────────────────────
   EXPLORE — the list of acts is a ruler of all the sizes in the film. Beside the
   picture stands its label, as in a museum: what it is, the law it obeys, what
   of it is computed and what is drawn, and what you can change. Below it are the
   simulation's own numbers, where the film has them.
   ───────────────────────────────────────────────────────────────────────────── */
E.explorer = ({ ruler, label, facts, pick, change, onChange, onPress }) => {
  const { TOP, BOTTOM } = E.overlay, svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const here = E.el('i', { className: 'here' });
  const acts = E.segments.filter(g => !g.part).map(g => ({ id: g.id, ...E.SCRIPT[g.id] }));
  for (const a of acts) {
    a.button = E.el('button', { onclick: () => pick(a.id) },
      E.el('span', { className: 'n' }, a.n), E.el('span', { className: 'name' }, a.name));
    a.button.setAttribute('aria-label', `${a.n}, ${a.name}`);
  }
  ruler.replaceChildren(svg, here, E.el('ol', {}, acts.map(a => E.el('li', {}, a.button))));
  let current = null, scene = null, words = null, sliders = [], buttons = [], factsAt = -1, saidAt = -1, saying = '';

  // What an act has to say to a whole room stands in the picture, where the film has its captions, and fades with the words it had. A number that
  // begins a line is the alarming one.
  const said = E.$('said'), tell = text => {
    if (text === saying) return;
    saying = text; said.classList.toggle('on', !!text);
    if (text) said.replaceChildren(...text.split('\n').flatMap(line => {
      const [, number, rest] = /^([1-9][\d,]*)?(.*)$/.exec(line); return [E.el('span', {}, E.el('b', {}, number), rest), ' '];
    }));
  };

  // Ticks, leaders and names. Acts of nearly the same size would overlap, so names are pushed apart and joined to their place
  // by a line.
  const layout = () => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize), W = ruler.clientWidth, H = ruler.clientHeight;
    if (!H) return;
    const axis = 3.1 * rem, foot = 2.6 * rem, y = e => Math.round((H - foot) * (TOP - e) / (TOP - BOTTOM)) + 0.5;
    const at = acts.map(a => a.scale ? y((a.scale[0] + a.scale[1]) / 2) : H - 0.5 * rem), to = at.slice();
    const gap = Math.max(1.75 * rem, 0.92 * acts[0].button.offsetHeight);
    for (let k = 0; k < 80; k++) for (let i = 1; i < to.length; i++) {
      const push = Math.max(0, gap - (to[i] - to[i - 1])) / 2; to[i - 1] -= push; to[i] += push;
    }
    let ticks = `M${axis} ${y(TOP)}V${y(BOTTOM)}`, text = '';
    for (let e = BOTTOM; e <= TOP; e++) {
      const major = e % 5 === 0; ticks += `M${axis} ${y(e)}h${-(major ? 0.55 : 0.28) * rem}`;
      if (major) text += `<text x="${axis - 0.9 * rem}" y="${y(e)}" dy=".35em">10<tspan dy="-.45em">${String(e).replace('-', '−')}</tspan></text>`;
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const leader = (a, i) => {                                          // from the act's place on the scale to its name
      const y1 = Math.floor(to[i]) + 0.5, x1 = axis + 0.95 * rem;
      const start = a.scale ? `M${axis + 0.3 * rem} ${at[i]}L${x1} ${y1}` : `M${x1 - 0.25 * rem} ${y1}H${x1}`;       // "looking up" has no place on it
      return `<path data-act="${a.id}" d="${start}h${0.6 * rem}"/>`;
    };
    svg.innerHTML = `<path d="${ticks}"/>${text}${acts.map(leader).join('')}`;
    acts.forEach((a, i) => {
      a.button.style.top = `${to[i]}px`;
      a.span = a.scale ? a.scale.map(y).sort((p, q) => p - q) : [H - 0.9 * rem, H - 0.1 * rem];      // some acts go up in size
    });
    mark();
  };
  const mark = () => {
    const a = acts.find(x => x.id === current); if (!a?.span) return;
    here.style.top = `${a.span[0]}px`; here.style.height = `${a.span[1] - a.span[0]}px`;
    for (const b of acts) b.button.setAttribute('aria-current', b === a);
    svg.querySelectorAll('[data-act]').forEach(p => p.classList.toggle('on', p.dataset.act === current));
  };

  const slider = c => {
    const home = c.value, value = E.el('output'), digits = Math.min(5, (String(c.step ?? 0.01).split('.')[1] || '').length);
    const [, log, unit] = /^(log₁₀ ?)?(.*)$/.exec(c.unit || '');          // a slider that moves in powers of ten still shows the number itself
    const symbol = /^(F|k|Ω.|D.\/D.)$/u.test(unit) && unit.replace('ΩΛ', 'Ω_{Λ}');      // not a unit but its name in the equation
    const format = log ? { maximumSignificantDigits: 2 } : { minimumFractionDigits: digits, maximumFractionDigits: digits };
    const text = v => E.withUnit((log ? 10 ** v : v).toLocaleString('en', format).replace('-', '−'), symbol ? '' : unit);
    const input = E.el('input', { type: 'range', min: c.min, max: c.max, step: c.step ?? 'any', value: scene.c[c.id] });
    const part = v => clamp((v - c.min) / (c.max - c.min)).toFixed(4);
    const show = () => { value.textContent = text(+input.value); input.style.setProperty('--at', part(input.value)); };
    input.style.setProperty('--home', part(home));
    input.oninput = () => { scene.c[c.id] = +input.value; show(); onChange(); };
    input.ondblclick = () => { input.value = home; input.oninput(); };
    show();
    const name = E.el('span', {}, c.label, symbol && [', ', E.equation(E.el('var'), symbol)]);
    return { c, input, show, row: E.el('label', { className: 'slider', title: 'Double-click to reset' }, name, value, input) };
  };

  return {
    acts, layout,
    show(id) {
      current = id; scene = E.byId[id]; factsAt = saidAt = -1; tell(''); said.replaceChildren();
      const act = acts.find(a => a.id === id), a = scene.about || {};
      sliders = (scene.controls || []).map(slider);
      const { press, there } = E.physics(id);
      const physics = { get label() { return E.shaders.version && there() ? 'Put everything back' : press; }, run: change };
      buttons = [physics, ...scene.actions || []].map(x => ({ x, b: E.el('button', { onclick() { x.run(); (x === physics ? onChange : onPress)(); } }, x.label) }));
      words = E.el('div', { className: 'words' },
        E.el('h2', {}, a.title || act.name),
        act.scale && E.el('p', { className: 'where' }, E.raised(`${E.power(act.scale[0])} to ${E.power(act.scale[1])} metres`)),
        a.eq && E.equation(E.el('p', { className: 'eq' }), a.eq),
        E.el('p', {}, act.what),
        E.el('p', { className: 'source' }, E.el('b', {}, 'Computed'), act.computed),
        E.el('p', { className: 'source' }, E.el('b', {}, 'Drawn'), act.drawn),
        E.el('details', {}, E.el('summary', {}, 'More'), a.text && E.el('p', {}, a.text),
          E.el('ul', { className: 'refs' }, (a.refs || []).map(r => E.el('li', {}, r)))));
      const actions = E.el('div', { className: 'actions' }, buttons.map(b => b.b));
      label.replaceChildren(words, E.el('div', { className: 'hands' }, sliders.map(s => s.row), actions));
      label.scrollTop = 0; facts.replaceChildren(); layout();
    },
    // Called every frame; reads the scene's live numbers five times a second, and what it says ten times.
    update(now, rate) {
      if (now - saidAt > 95) { saidAt = now; tell(scene.say?.() || ''); }
      if (now - factsAt < 200) return;
      factsAt = now;
      const list = [`drawn at ${E.info.W} × ${E.info.H}, ${Math.round(rate)} frames/s`, ...E.overlay.ask(scene, E.info)];
      while (facts.children.length > list.length) facts.lastChild.remove();
      list.forEach((text, i) => {
        const li = facts.children[i] || facts.appendChild(E.el('li', { className: i ? '' : 'pace' }));
        li.room = E.room(li.room, text, now / 1000); li.style.setProperty('--room', li.room.length);
        if (li.textContent !== text) E.figures(li, text);
      });
      for (const box of [label, words]) box.classList.toggle('more', box.scrollHeight - box.scrollTop - box.clientHeight > 4);
      for (const { x, b } of buttons) if (b.textContent !== x.label) b.textContent = x.label;            // actions may rename themselves
      for (const { c, input, show } of sliders) {                      // and move sliders
        if (document.activeElement !== input && +input.value !== scene.c[c.id]) { input.value = scene.c[c.id]; show(); }
      }
    },
  };
};
