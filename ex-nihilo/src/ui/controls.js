/* ─────────────────────────────────────────────────────────────────────────────
   CONTROLS — keys, buttons, pointer and fingers, turned into the shell's commands.
   ───────────────────────────────────────────────────────────────────────────── */
E.controls = ({ ui, canvas, commands }) => {
  const KEYS = {
    ' ': 'pause', ArrowLeft: 'previous', ArrowRight: 'next',
    PageUp: 'previous', PageDown: 'next',                              // a presenter's remote sends these
    m: 'mute', f: 'fullscreen', h: 'hush', t: 'checks', e: 'editor', s: 'source', n: 'notes', '?': 'help', 0: 'title',
  };
  const OPENER = { checks: 'checks', editor: 'editor', reader: 'source', help: 'help' };      // the key that opened a panel also closes it

  // The command a key means at this moment, if any.
  const meaning = (key, focus) => {
    const command = KEYS[key], playing = ui.mode === 'tour' || ui.mode === 'explore', press = key === ' ' || key === 'Enter';
    if (key === 'Escape') return ui.panel ? 'close' : { tour: 'explore', explore: 'film' }[ui.mode];
    if (!playing && ui.mode !== 'title' && ui.mode !== 'end') return null;
    if (focus.matches('textarea, select') || focus.matches('button') && press) return null;   // these belong to whatever has the focus
    if (focus.matches('input') && /^(Arrow|Home|End|Page)/.test(key)) return null;
    if (ui.panel && command === OPENER[ui.panel]) return 'close';
    if (ui.panel && ui.panel !== 'editor') return /^(mute|fullscreen|checks|source|help)$/.test(command) ? command : null;
    if (/^[1-9]$/.test(key)) return 'act';
    if (ui.mode === 'title' && (press || command === 'next')) return 'begin';
    return playing || !/^(pause|previous|next)$/.test(command) ? command : null;
  };
  addEventListener('keydown', e => {
    if (e.repeat) { if (e.target.matches('button')) e.preventDefault(); return; }       // a key that is held down counts once, on a button too
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key, chord = e.ctrlKey || e.metaKey || e.altKey;
    const command = !chord && meaning(key, e.target); if (!command) return;
    commands[command](+key); e.preventDefault();                       // Esc too: left alone, it also ends the full screen of a Mac's window
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (e.detail) b.blur();                                            // after a click with the mouse, the space bar should still mean "pause"
    commands[b.dataset.do]?.();
  });

  // When the pointer last moved. Keys do not bring the controls back, except Tab, which is looking for them.
  let stirred = 0;
  const stir = e => { if (!e.key || e.key === 'Tab') stirred = performance.now(); };
  for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown']) addEventListener(type, stir, { passive: true, capture: true });

  let asleep = false;                                                  // paused because the tab was hidden
  document.addEventListener('visibilitychange', () => {
    const sleep = document.hidden && !ui.paused, wake = !document.hidden && asleep && ui.paused;
    if (sleep || wake) commands.pause();
    asleep = sleep;
  });

  let press = null;                                                    // where and when the picture was pressed, while it may still be a click

  // Two fingers: keep them from the one-finger drag of E.initInput, and turn the distance between them into zoom.
  const fingers = new Map(), spread = () => { const [a, b] = fingers.values(); return Math.hypot(a.x - b.x, a.y - b.y); };
  const touch = e => {
    if (e.pointerType !== 'touch') return;
    const before = fingers.size === 2 && spread(), lifted = e.type === 'pointerup' || e.type === 'pointercancel';
    if (lifted) fingers.delete(e.pointerId);
    else if (e.type === 'pointerdown' || fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size > 1) press = null;
    if (lifted || fingers.size !== 2) return;
    if (before) E.input.tzoom = clamp(E.input.tzoom * before / spread(), 0.25, 4);
    E.input.down = false; e.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) canvas.addEventListener(type, touch, true);
  canvas.addEventListener('dblclick', () => { E.resetInput(); ui.stale = true; });

  // A press that neither moves nor lasts, with one finger, is a click on the picture. Any other turns it.
  canvas.addEventListener('pointerdown', e => { press = e.button ? null : { x: e.clientX, y: e.clientY, at: e.timeStamp }; });
  canvas.addEventListener('pointermove', e => {
    const touching = e.pointerType === 'touch'; E.input.over = !touching;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > (touching ? 12 : 5)) press = null;
  });
  canvas.addEventListener('pointerleave', () => { E.input.over = false; });
  canvas.addEventListener('click', e => { if (press && e.detail === 1 && e.timeStamp - press.at < 400) commands.tap(); press = null; });

  return {
    still: now => now - stirred > 2000,
    rest() { stirred = -Infinity; },                                   // as if the pointer had not moved for a while
  };
};
