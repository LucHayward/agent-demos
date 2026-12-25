/* ─────────────────────────────────────────────────────────────────────────────
   NOTES — the score, made visible. A hairline to a note: time runs to the right,
   pitch upwards, and what is louder is brighter. A noise has no pitch, or all of
   them at once, so it is an upright stroke. Both pictures are drawn from the list
   that the orchestra plays from, E.score.notes().
     E.notes.strip(ctx, box, T, alpha, unit)   the seconds around film time T, for the upper bar of the film
     E.notes.whole(canvas, unit)               all 256 of them, for the last page
   ───────────────────────────────────────────────────────────────────────────── */
E.notes = (() => {
  const LOW = 24, HIGH = 122;                                            // the pitches at the lower and the upper edge
  const WHITE = '250,243,232', GOLD = '255,186,104', SILK = '196,108,236';
  // What is bowed, blown, sung or held on a synthesiser sounds as long as it is written, and is silk. Everything else is struck, and fades while it rings.
  const SUNG = /strings|violins|horns|trumpets|choir|air|organ|pedal|ondes|lead|bass|reese|sub|swarm|glide|riser/;
  // Where a noise lies between the lowest pitch and the highest.
  const NOISE = { kick: [0, 0.14], snare: [0.32, 0.52], clap: [0.36, 0.56], snap: [0.45, 0.65], hat: [0.8, 0.88] }, BROAD = [0, 1];
  let list;
  const notes = () => list ??= (E.score?.notes() || []).map(({ t, dur, midi, voice, vel }) => {
    const sung = SUNG.test(voice), tint = sung ? SILK : midi === null || /taiko|tom|timpani|boom/.test(voice) ? GOLD : WHITE;
    return { t, dur, vel, sung, tint, noise: midi === null && (NOISE[voice] || BROAD), height: clamp((midi - LOW) / (HIGH - LOW)) };
  });

  const whole = (canvas, unit) => {
    const ctx = canvas.getContext('2d'), { width: w, height: h } = canvas, thick = Math.max(1, Math.round(unit / 16));
    const X = t => w * t / E.LENGTH, Y = k => Math.round((h - thick) * (1 - k));
    const thin = Math.min(1, w / thick / 1200);                           // on a narrow screen many strokes fall on one pixel
    ctx.clearRect(0, 0, w, h); ctx.globalCompositeOperation = 'lighter';
    for (const { t, dur, vel, sung, tint, noise, height } of notes()) {
      const x = X(t), long = Math.max(2 * thick, X(dur)), a = vel ** 1.4 * (noise ? thin : 1);
      const fill = (x0, y0, x1, y1, ...stops) => {
        const g = ctx.createLinearGradient(x0, y0, x1, y1); stops.forEach(([at, a]) => g.addColorStop(at, `rgba(${tint},${a})`)); ctx.fillStyle = g;
      };
      if (noise) {
        const [low, high] = noise.map(Y); fill(0, high, 0, low, [0, 0], [0.5, 0.34 * a], [1, 0]); ctx.fillRect(x, high, thick, low - high);
      } else {
        sung ? fill(x, 0, x + long, 0, [0, 0.4 * a], [0.2, 0.85 * a], [0.8, 0.7 * a], [1, 0]) : fill(x, 0, x + long, 0, [0, a], [0.35, 0.45 * a], [1, 0]);
        ctx.fillRect(x, Y(height), long, thick);
      }
    }
  };

  let glow;
  const spark = () => {                                                  // the light round a note that sounds
    if (glow) return glow;
    glow = document.createElement('canvas'); glow.width = glow.height = 64;
    const g = glow.getContext('2d'), fall = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (let i = 0; i <= 8; i++) fall.addColorStop(i / 8, `rgba(${WHITE},${(1 - i / 8) ** 3})`);
    g.fillStyle = fall; g.fillRect(0, 0, 64, 64); return glow;
  };
  const strip = (ctx, { x, y, w, h, from = 0 }, T, alpha, unit) => {
    const SPAN = 4, now = x + w / 2, thick = Math.max(1, Math.round(unit / 16));
    const X = t => now + (t - T) * w / 2 / SPAN, Y = k => Math.round(y + (h - thick) * (1 - k));
    const across = tint => {                                             // soft at both ends
      const g = ctx.createLinearGradient(x, 0, x + w, 0);
      for (const [at, a] of [[from, 0], [from + 0.25, 1], [0.7, 1], [1, 0]]) g.addColorStop(Math.min(1, at), `rgba(${tint},${a})`);
      return g;
    };
    const paint = { [WHITE]: across(WHITE), [GOLD]: across(GOLD), [SILK]: across(SILK) };
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    for (const { t, dur, vel, sung, tint, noise, height } of notes()) {
      const age = T - t; if (age < -SPAN) break;
      if (age - dur > SPAN) continue;
      const lit = age < 0 ? 0 : sung ? smooth(0, 0.06, age) * smooth(dur + 0.3, dur, age) : Math.exp(-age / (0.1 + 0.3 * dur));
      const a = Math.max(X(t), x), long = Math.max(2 * thick, Math.min(X(t + dur), x + w) - a), [low, high] = noise ? noise.map(Y) : [Y(height) + thick, Y(height)];
      const wide = noise ? thick : long, light = alpha * vel * (noise ? 0.6 : 1);
      ctx.fillStyle = paint[tint]; ctx.globalAlpha = light * (age < 0 ? 0.36 : 0.2 + 0.7 * lit); ctx.fillRect(a, high, wide, low - high);
      if (lit < 0.03) continue;
      ctx.fillStyle = paint[WHITE]; ctx.globalAlpha = (sung ? 0.4 : 0.85) * light * lit; ctx.fillRect(a, high, wide, low - high);
      if (noise) continue;
      const r = unit * (0.5 + 0.5 * vel); ctx.globalAlpha = 0.26 * light * lit; ctx.drawImage(spark(), (sung ? now : a) - r, high - r, 2 * r, 2 * r);
    }
    ctx.restore();
  };
  return { strip, whole };
})();
