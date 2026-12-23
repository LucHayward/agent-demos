// A small TeX-subset typesetter on canvas 2D: fractions, scripts, accents, greek, big operators.
(() => {
  'use strict';
  const EM = window.EM;

  const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ',
    omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };
  const SYMBOLS = {
    nabla: '∇', partial: '∂', cdot: '·', times: '×', pm: '±', leftarrow: '←', rightarrow: '→', to: '→',
    propto: '∝', approx: '≈', infty: '∞', sim: '∼', le: '≤', ge: '≥', in: '∈', equiv: '≡', ast: '∗', odot: '⊙',
    ell: 'ℓ', langle: '⟨', rangle: '⟩', ldots: '…', cdots: '⋯', mid: '|',
  };
  const FUNCS = new Set(['max', 'min', 'arg', 'log', 'sin', 'cos', 'exp', 'tanh', 'argmax']);
  const BINARY = new Set(['=', '+', '−', '←', '→', '∝', '≈', '×', '·', '±', '∼', '≤', '≥', '∈', '∗', '⊙', '≡']);
  const OPEN = new Set(['(', '[', '⟨', '{']);
  const SERIF = '"STIX Two Text", "STIXGeneral", "Cambria", "Times New Roman", serif';
  const MATH = '"STIX Two Math", "STIXGeneral", "Cambria Math", "Times New Roman", serif';

  function tokenize(src) {
    const out = [];
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (ch === '\\') {
        let j = i + 1;
        while (j < src.length && /[a-zA-Z]/.test(src[j])) j++;
        if (j === i + 1) j++;
        out.push({ cmd: src.slice(i + 1, j) });
        i = j - 1;
      } else if ('{}^_'.includes(ch)) out.push({ op: ch });
      else if (!/\s/.test(ch)) out.push({ ch });
    }
    return out;
  }

  const restyle = (node, style) => {
    if (node.k === 'sym') node.style = style;
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach((n) => restyle(n, style));
      else if (v && typeof v === 'object') restyle(v, style);
    }
    return node;
  };

  function parse(src) {
    const tk = tokenize(src);
    let p = 0;
    const sym = (ch, style) => ({ k: 'sym', ch, style });
    const group = () => {
      const items = [];
      while (p < tk.length && tk[p].op !== '}') items.push(scripted());
      p++;
      return { k: 'row', items };
    };
    const arg = () => {
      if (tk[p] && tk[p].op === '{') { p++; return group(); }
      return atom();
    };
    function atom() {
      const t = tk[p++];
      if (!t) return { k: 'row', items: [] };
      if (t.op === '{') return group();
      if (t.op) return sym(t.op, 'rm');
      if (t.ch !== undefined) {
        const ch = t.ch === '-' ? '−' : t.ch === "'" ? '′' : t.ch;
        return sym(ch, /[A-Za-z]/.test(ch) ? 'it' : 'rm');
      }
      const c = t.cmd;
      if (c === 'frac') { const num = arg(); return { k: 'frac', num, den: arg() }; }
      if (c === 'sqrt') return { k: 'sqrt', body: arg() };
      if (c === 'mathbf') return restyle(arg(), 'bf');
      if (c === 'mathrm' || c === 'text') return restyle(arg(), 'rm');
      if (['dot', 'ddot', 'hat', 'vec', 'bar', 'tilde'].includes(c)) return { k: 'accent', type: c, body: arg() };
      if (c === 'sum') return { k: 'big', ch: '∑' };
      if (c === 'prod') return { k: 'big', ch: '∏' };
      if (c === 'int') return { k: 'big', ch: '∫' };
      if (c in GREEK) return sym(GREEK[c], /[α-ω]/.test(GREEK[c]) ? 'it' : 'rm');
      if (c in SYMBOLS) return sym(SYMBOLS[c], 'rm');
      if (FUNCS.has(c)) return { k: 'func', name: c };
      if (c === ',') return { k: 'space', em: 0.17 };
      if (c === ';') return { k: 'space', em: 0.3 };
      if (c === 'quad') return { k: 'space', em: 1 };
      if (c === '!') return { k: 'space', em: -0.17 };
      return sym(c, 'rm');
    }
    function scripted() {
      let node = atom();
      while (tk[p] && (tk[p].op === '^' || tk[p].op === '_')) {
        const which = tk[p++].op === '^' ? 'sup' : 'sub';
        if (node.k !== 'script' || node[which]) node = { k: 'script', base: node };
        node[which] = arg();
      }
      return node;
    }
    const items = [];
    while (p < tk.length) items.push(scripted());
    return { k: 'row', items };
  }

  const text = (ctx, str, font, extra = 0) => {
    ctx.font = font;
    const m = ctx.measureText(str);
    return {
      w: m.width + extra, a: m.actualBoundingBoxAscent, d: m.actualBoundingBoxDescent,
      draw(c, x, y) { c.font = font; c.fillText(str, x, y); },
    };
  };
  const padded = (b, l, r = l) => ({ w: b.w + l + r, a: b.a, d: b.d, draw: (c, x, y) => b.draw(c, x + l, y) });

  function layout(ctx, node, size) {
    switch (node.k) {
      case 'sym': {
        const font = node.style === 'it' ? `italic ${size}px ${SERIF}`
          : node.style === 'bf' ? `bold ${size}px ${SERIF}` : `${size}px ${MATH}`;
        return text(ctx, node.ch, font, node.style === 'it' ? size * 0.05 : 0);
      }
      case 'func':
        return padded(text(ctx, node.name, `${size}px ${SERIF}`), 0, size * 0.12);
      case 'space':
        return { w: node.em * size, a: 0, d: 0, draw() {} };
      case 'row': {
        let prev = null;
        const boxes = node.items.map((item) => {
          let b = layout(ctx, item, size);
          if (item.k === 'sym' && BINARY.has(item.ch)) {
            const unary = !prev || (prev.k === 'sym' && (BINARY.has(prev.ch) || OPEN.has(prev.ch)));
            if (!unary) b = padded(b, size * (item.ch === '·' ? 0.14 : 0.25));
          }
          prev = item;
          return b;
        });
        return {
          w: boxes.reduce((s, b) => s + b.w, 0),
          a: Math.max(0, ...boxes.map((b) => b.a)),
          d: Math.max(0, ...boxes.map((b) => b.d)),
          draw(c, x, y) { for (const b of boxes) { b.draw(c, x, y); x += b.w; } },
        };
      }
      case 'script': {
        const base = layout(ctx, node.base, size);
        const s = size * 0.68;
        const sup = node.sup && layout(ctx, node.sup, s);
        const sub = node.sub && layout(ctx, node.sub, s);
        if (node.base.k === 'big' && node.base.ch !== '∫') {
          const w = Math.max(base.w, sup ? sup.w : 0, sub ? sub.w : 0);
          const supY = -base.a - size * 0.1 - (sup ? sup.d : 0);
          const subY = base.d + size * 0.1 + (sub ? sub.a : 0);
          return {
            w: w + size * 0.12, a: sup ? sup.a - supY : base.a, d: sub ? sub.d + subY : base.d,
            draw(c, x, y) {
              base.draw(c, x + (w - base.w) / 2, y);
              if (sup) sup.draw(c, x + (w - sup.w) / 2, y + supY);
              if (sub) sub.draw(c, x + (w - sub.w) / 2, y + subY);
            },
          };
        }
        const supY = -Math.max(base.a - s * 0.35, size * 0.4);
        const subY = Math.max(base.d + s * 0.2, size * 0.18);
        return {
          w: base.w + Math.max(sup ? sup.w : 0, sub ? sub.w : 0) + size * 0.06,
          a: Math.max(base.a, sup ? sup.a - supY : 0),
          d: Math.max(base.d, sub ? sub.d + subY : 0),
          draw(c, x, y) {
            base.draw(c, x, y);
            if (sup) sup.draw(c, x + base.w + size * 0.04, y + supY);
            if (sub) sub.draw(c, x + base.w + size * 0.01, y + subY);
          },
        };
      }
      case 'big': {
        const b = text(ctx, node.ch, `${size * 1.45}px ${MATH}`);
        const shift = (b.a - b.d) / 2 - size * 0.27;
        return { w: b.w + size * 0.08, a: b.a - shift, d: b.d + shift, draw: (c, x, y) => b.draw(c, x, y + shift) };
      }
      case 'frac': {
        const n = layout(ctx, node.num, size * 0.86);
        const d = layout(ctx, node.den, size * 0.86);
        const axis = -size * 0.28, gap = size * 0.14, th = Math.max(1, size * 0.05);
        const w = Math.max(n.w, d.w) + size * 0.24;
        const ny = axis - gap - n.d, dy = axis + gap + d.a;
        return {
          w: w + size * 0.12, a: n.a - ny, d: d.d + dy,
          draw(c, x, y) {
            x += size * 0.06;
            n.draw(c, x + (w - n.w) / 2, y + ny);
            d.draw(c, x + (w - d.w) / 2, y + dy);
            c.fillRect(x, y + axis - th / 2, w, th);
          },
        };
      }
      case 'sqrt': {
        const b = layout(ctx, node.body, size);
        const lead = size * 0.55, top = b.a + size * 0.16;
        return {
          w: b.w + lead + size * 0.1, a: top + size * 0.05, d: b.d,
          draw(c, x, y) {
            c.save();
            c.strokeStyle = c.fillStyle;
            c.lineWidth = Math.max(1, size * 0.05);
            c.beginPath();
            c.moveTo(x, y - size * 0.25);
            c.lineTo(x + lead * 0.25, y - size * 0.3);
            c.lineTo(x + lead * 0.5, y + b.d);
            c.lineTo(x + lead * 0.85, y - top);
            c.lineTo(x + lead + b.w + size * 0.06, y - top);
            c.stroke();
            c.restore();
            b.draw(c, x + lead, y);
          },
        };
      }
      case 'accent': {
        const b = layout(ctx, node.body, size);
        const lift = b.a + size * 0.12;
        return {
          w: b.w, a: b.a + size * 0.3, d: b.d,
          draw(c, x, y) {
            b.draw(c, x, y);
            const cx = x + b.w / 2 + size * 0.02, cy = y - lift;
            c.save();
            c.strokeStyle = c.fillStyle;
            c.lineWidth = Math.max(1, size * 0.05);
            const dot = (dx) => { c.beginPath(); c.arc(cx + dx, cy, size * 0.048, 0, Math.PI * 2); c.fill(); };
            c.beginPath();
            if (node.type === 'dot') dot(0);
            else if (node.type === 'ddot') { dot(-size * 0.1); dot(size * 0.1); }
            else if (node.type === 'hat') { c.moveTo(cx - size * 0.16, cy + size * 0.05); c.lineTo(cx, cy - size * 0.08); c.lineTo(cx + size * 0.16, cy + size * 0.05); c.stroke(); }
            else if (node.type === 'bar') { c.moveTo(cx - size * 0.2, cy); c.lineTo(cx + size * 0.2, cy); c.stroke(); }
            else if (node.type === 'tilde') { c.moveTo(cx - size * 0.18, cy + size * 0.03); c.bezierCurveTo(cx - size * 0.06, cy - size * 0.12, cx + size * 0.06, cy + size * 0.1, cx + size * 0.18, cy - size * 0.05); c.stroke(); }
            else { c.moveTo(cx - size * 0.2, cy); c.lineTo(cx + size * 0.22, cy); c.moveTo(cx + size * 0.11, cy - size * 0.08); c.lineTo(cx + size * 0.22, cy); c.lineTo(cx + size * 0.11, cy + size * 0.08); c.stroke(); }
            c.restore();
          },
        };
      }
      default:
        throw new Error(`tex: unknown node ${node.k}`);
    }
  }

  const cache = new Map();
  EM.tex = {
    // layout(ctx2d, source, pixelSize) -> {w, a (ascent), d (descent), draw(ctx, x, baselineY)}
    layout(ctx, source, size) {
      if (!cache.has(source)) cache.set(source, parse(source));
      return layout(ctx, cache.get(source), size);
    },
  };
})();
