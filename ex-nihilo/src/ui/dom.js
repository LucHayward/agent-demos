/* ─────────────────────────────────────────────────────────────────────────────
   PAGE — small helpers shared by everything on the page that is not a picture.
   ───────────────────────────────────────────────────────────────────────────── */
E.$ = id => document.getElementById(id);

// E.el('button', { className: 'x', onclick }, 'text', child, …)
E.el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.flat().filter(k => k || k === 0));
  return e;
};

E.superscript = n => String(n).replace(/[-−\d]/g, c => '⁰¹²³⁴⁵⁶⁷⁸⁹'[c] ?? '⁻');
E.power = n => `10${E.superscript(n)}`;
// The same text with its small letters set as such: 10⁻⁶, Ωₘ, v_c, e^(−t), and Λ after Ω. A font that has ³ need not have ⁰, and then the two do not match.
E.raised = text => text.replaceAll('ΩΛ', 'Ω_Λ').split(/([⁰-⁹⁻¹²³]+|[₀-ₜ]+|[_^](?:\([^)]*\)|(?:[\p{L}\d−½]|\.(?=\d))+))/u)
  .map((s, i) => i % 2 ? E.el(/^[_₀-ₜ]/.test(s) ? 'sub' : 'sup', {}, s.replace(/^[_^]\(?|\)$/g, '').normalize('NFKC')) : s);

// Five significant figures; the very large and the very small as 2.1000 × 10⁻⁶.
E.number = x => {
  if (!Number.isFinite(x)) return '—';
  if (Number.isInteger(x) && Math.abs(x) < 1e7) return x.toLocaleString('en').replace('-', '−');
  if (Math.abs(x) >= 1e5 || Math.abs(x) < 1e-3) { const [m, e] = x.toExponential(3).split('e'); return `${m.replace('-', '−')} × ${E.power(+e)}`; }
  return x.toPrecision(5).replace('-', '−');
};

// An error and the most it may be, with as many decimals as that limit deserves: ['0.0052', '0.01'].
E.errorOf = (error, limit) => {
  const places = Math.max(0, 1 - Math.floor(Math.log10(0.99 * limit))), tiny = places > 5;
  const power = x => { const [m, e] = x.toExponential(1).split('e'); return x ? `${+m} × ${E.power(+e)}` : '0'; };
  return [tiny || !+error.toFixed(places) ? power(error) : error.toFixed(places), tiny ? power(limit) : String(+limit.toPrecision(2))];
};

// 50° and 1.5× are written close, 6.3 kpc is not.
E.withUnit = (number, unit) => /^[°×%]$/.test(unit) ? number + unit : unit ? `${number} ${unit}` : number;

// Facts in a row, which may break between two of them but not inside one.
E.row = (...facts) => facts.filter(Boolean).map(f => f.replaceAll(' ', '\u00a0')).join(' · ');

// The room that a live fact is given in a row, { length, … } in letters. It keeps that of its longest number for two seconds, so that its
// neighbours do not tremble with its digits; otherwise it is as wide as it is.
E.room = (was, fact, seconds) => {
  const words = fact.replace(/[\d.,]/g, '');
  return was?.words === words && was.length > fact.length && Math.abs(seconds - was.seen) < 2 ? was : { words, length: fact.length, seen: seconds };
};

// Text in which the figures stand out from the words around them.
E.figures = (node, text) => {
  node.replaceChildren(...text.split(/(\s+)/).map(w => /\d/.test(w) ? E.el('b', {}, w) : w));
  return node;
};

// Unicode maths in pieces, for a printer to set: [piece, raised, lowered, function, variable]. (² ᵐ ᵥ _x _{max})
E.mathParts = text => {
  const RAISED = '[²³¹⁰-ⁿʰ-ʸᴬ-ᵡᶜ-ᶿ]+', LOWERED = String.raw`[₀-ₜᵢ-ᵪⱼ]+|_\{[^}]*\}|_\w+`;
  const FUNCTION = '(?:sin|cos|tan|log|exp|ln|max|min)(?![a-z])|[A-Z]{3,}';
  const VARIABLE = String.raw`(?:(?![Α-Ω])[\p{Lu}\p{Ll}][\u0300-\u036f]?)+`;
  return [...text.replaceAll('-', '−').matchAll(new RegExp(String.raw`(${RAISED})|(${LOWERED})|(${FUNCTION})|(${VARIABLE})|\s+|[^]`, 'gu'))];
};
// The same on the page: variables in italics, functions upright, real superscripts and subscripts. Statements separated by commas each start
// a line if they do not fit side by side. A long one breaks only before an operator, outside brackets.
E.equation = (node, text) => {
  const small = c => c.replace(/[_{}]/g, '').normalize('NFKC').match(/\p{L}+|[^\p{L}]+/gu)
    .map(x => /^\p{Ll}$/u.test(x) ? E.el('i', {}, x) : x);             // an index is a variable, “max” is a word
  const parts = E.mathParts(text), statements = [[]];
  let depth = 0;
  parts.forEach(([c, raised, lowered, , variable], i) => {
    const line = statements.at(-1), next = parts[i + 1]?.[0] ?? '';
    if (raised || lowered) line.push(E.el(raised ? 'sup' : 'sub', {}, small(c)));
    else if (variable) line.push(E.el('i', {}, c));
    else if (/\s/.test(c)) { if (line.length) line.push(!depth && /^[=−+≈∝←→]/.test(next) ? ' ' : '\u00a0'.repeat(c.length)); }
    else {
      depth += '([{'.includes(c) - ')]}'.includes(c); line.push(c === '/' ? '/\u2060' : c);
      if (c === ',' && !depth) statements.push([]);
    }
  });
  node.replaceChildren(...statements.map(line => E.el('span', {}, line)));
  return node;
};

// What went wrong, then where. Only Chrome's stack begins with the message.
E.trace = e => {
  const at = e?.stack || '';
  return (at.includes(e?.message) ? at : `${e}\n${at}`).replace(/\b(?:file|https?):\S*?:(?=\d+:\d+)/g, 'line ');
};

// Two animation frames: long enough for the browser to have painted what was just changed.
E.painted = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
