/* ─────────────────────────────────────────────────────────────────────────────
   STAGE — where the picture sits in the window, and at what size.
   ───────────────────────────────────────────────────────────────────────────── */
E.stage = ({ ui, filming, onLayout }) => {
  const { $ } = E, hud = $('hud'), NARROW = 820, box = id => $(id).getBoundingClientRect();
  const page = { key: '', slide: 0 };             // measured in CSS pixels; `k` canvas pixels to each

  // The picture's canvas is capped by tier and scaled up by the browser. Words are always drawn at the full resolution of the screen.
  const fit = () => {
    const w = innerWidth, h = innerHeight, dpr = devicePixelRatio || 1;
    const beside = ui.mode === 'explore' && !ui.hush, narrow = w <= NARROW;          // the label has a place of its own, and the picture the rest
    const shut = filming() && ui.T >= E.CUES.bang ? 1 : 0;               // the frame changes shape once, behind the flash of the bang
    const key = [w, h, dpr, shut, ui.mode, beside].join();
    if (page.key === key) return;
    const k = E.density(), W = Math.round(w * dpr), H = Math.round(h * dpr);
    Object.assign(page, { key, w, h, dpr, k, slides: null }); ui.stale = true;
    E.setSize(Math.round(w * k), Math.round(h * k), shut);
    if (hud.width !== W || hud.height !== H) { hud.width = W; hud.height = H; }
    const L = E.overlay.layout(W, H, dpr);
    const places = { head: L.head, tools: L.tools, top: L.top, line: L.line, edge: L.edge, caption: L.caption.y, size: L.caption.size, low: L.low };
    for (const at in places) document.body.style.setProperty(`--at-${at}`, `${places[at] / dpr}px`);
    document.body.classList.toggle('wide', !L.inBar);
    onLayout();
    if (beside && narrow) {                                              // on a narrow screen the label hangs under the picture
      const top = box('label').top; Object.assign(E.view, { y: Math.round((h - top) * k), h: Math.round(top * k) });
    } else if (ui.mode === 'explore') {
      const room = beside ? box('label').left - L.edge / dpr : w;
      page.slides = { label: 0, editor: Math.max(0, (room - box('editor').left) / 2) };
      page.slide = page.slides[neighbour()]; E.view.w = Math.round(room * k);
    }
    aim();
  };

  // The picture stays in the middle of the room it has. The editor takes more of the window than the label: the picture slides, at the same size.
  const neighbour = () => ui.panel === 'editor' ? 'editor' : 'label';
  const aim = (dt = 0) => {
    const { k, slides } = page, v = E.view;
    if (slides) { page.slide = lerp(slides[neighbour()], page.slide, Math.exp(-5 * dt)); v.x = -Math.round(page.slide * k); }
    E.viewRect = { x: v.x / k, y: page.h - (v.y + v.h) / k, w: v.w / k, h: v.h / k };          // from the top left, as the pointer is
  };

  const sliding = () => !!page.slides && Math.abs(page.slides[neighbour()] - page.slide) > 0.5;

  return { page, fit, aim, sliding };
};
