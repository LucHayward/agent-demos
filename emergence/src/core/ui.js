// Text overlay drawn to a 2D canvas and composited on top of the frame, so recordings include it.
(() => {
  'use strict';
  const EM = window.EM;
  const SANS = 'system-ui, -apple-system, "SF Pro Display", "Segoe UI", Helvetica, Arial, sans-serif';
  const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  EM.fonts = { SANS, MONO };

  const unit = (W, H) => Math.min(W / 1600, H / 900) * 1.0;

  EM.createUI = function createUI(G) {
    const canvas = document.createElement('canvas');
    const c = canvas.getContext('2d');
    const texture = G.canvasTexture();
    const blit = G.program(`in vec2 vUv; out vec4 o; uniform sampler2D uTex; void main() { o = texture(uTex, vUv); }`, { name: 'ui' });
    let signature = null;
    return {
      // items: [{sig, draw(ctx, W, H)}]. The canvas is only redrawn when a signature changes.
      render(W, H, items) {
        if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; signature = null; }
        if (!items.length) return;
        const next = items.map((i) => i.sig).join('|');
        if (next !== signature) {
          c.clearRect(0, 0, W, H);
          for (const item of items) { c.save(); item.draw(c, W, H); c.restore(); }
          texture.upload(canvas);
          signature = next;
        }
        G.draw(blit, { uTex: texture }, null, { blend: 'premult' });
      },
    };
  };

  EM.cards = {
    title(def, index, alpha) {
      return {
        sig: `title:${def.id}:${alpha.toFixed(3)}`,
        draw(c, W, H) {
          const u = unit(W, H);
          // Alpha goes into the colours: WebKit's fillText ignores globalAlpha when a shadow is set.
          const ink = (rgb, a = 1) => `rgba(${rgb},${(a * alpha).toFixed(3)})`;
          const scrim = c.createRadialGradient(0, H, 0, 0, H, 900 * u);
          scrim.addColorStop(0, ink('0,0,0', 0.72));
          scrim.addColorStop(0.55, ink('0,0,0', 0.38));
          scrim.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = scrim;
          c.fillRect(0, 0, W, H);
          const x = 72 * u - (1 - alpha) * 18 * u;
          let y = H - 66 * u;
          c.shadowColor = 'rgba(0,0,0,0.7)';
          c.shadowBlur = 12 * u;
          c.fillStyle = ink('225,232,245', 0.8);
          c.font = `300 ${21 * u}px ${SANS}`;
          c.fillText(def.tagline || '', x, y);
          y -= 40 * u;
          if (def.math) {
            c.fillStyle = ink('255,255,255');
            const box = EM.tex.layout(c, def.math, 34 * u);
            y -= box.d;
            box.draw(c, x, y);
            y -= box.a + 30 * u;
          } else y -= 10 * u;
          c.fillStyle = ink('255,255,255');
          c.font = `200 ${60 * u}px ${SANS}`;
          c.letterSpacing = `${7 * u}px`;
          c.fillText((def.title || def.id).toUpperCase(), x - 3 * u, y);
          y -= 64 * u;
          c.fillStyle = ink('143,208,255');
          c.font = `600 ${14 * u}px ${SANS}`;
          c.letterSpacing = `${6 * u}px`;
          c.fillText(`ACT ${NUMERALS[index] || ''}`, x, y);
          c.fillRect(x, y + 10 * u, 36 * u, 2 * u);
        },
      };
    },

    progress(T, alpha = 1) {
      const q = Math.round(T * 6) / 6;
      return {
        sig: `progress:${q}:${alpha.toFixed(2)}`,
        draw(c, W, H) {
          const u = unit(W, H);
          const gap = 5 * u, x0 = 72 * u, width = W - 144 * u;
          c.globalAlpha = alpha;
          let x = x0;
          for (const act of EM.ACTS) {
            const w = (width - gap * (EM.ACTS.length - 1)) * (act.duration / EM.DURATION);
            c.fillStyle = 'rgba(255,255,255,0.16)';
            c.fillRect(x, H - 26 * u, w, 2 * u);
            c.fillStyle = 'rgba(255,255,255,0.8)';
            c.fillRect(x, H - 26 * u, w * Math.max(0, Math.min(1, (q - act.start) / act.duration)), 2 * u);
            x += w + gap;
          }
        },
      };
    },

    hud(lines) {
      return {
        sig: `hud:${lines.join('~')}`,
        draw(c, W, H) {
          const u = unit(W, H);
          c.font = `${13.5 * u}px ${MONO}`;
          const w = Math.max(...lines.map((l) => c.measureText(l).width)) + 32 * u;
          c.fillStyle = 'rgba(5,8,14,0.74)';
          c.strokeStyle = 'rgba(143,208,255,0.35)';
          c.beginPath();
          c.roundRect(20 * u, 20 * u, w, lines.length * 21 * u + 24 * u, 10 * u);
          c.fill();
          c.stroke();
          lines.forEach((line, i) => {
            c.fillStyle = i === 0 ? '#8fd0ff' : 'rgba(232,238,248,0.92)';
            c.fillText(line, 36 * u, 48 * u + i * 21 * u);
          });
        },
      };
    },

    help(textLine, alpha) {
      return {
        sig: `help:${textLine}:${alpha.toFixed(2)}`,
        draw(c, W, H) {
          const u = unit(W, H);
          c.font = `400 ${14 * u}px ${SANS}`;
          c.textAlign = 'center';
          c.shadowColor = '#000';
          c.shadowBlur = 8 * u;
          c.fillStyle = `rgba(235,240,250,${(0.85 * alpha).toFixed(3)})`;   // not globalAlpha: see title()
          c.fillText(textLine, W / 2, H - 16 * u);
        },
      };
    },

    // Captions for x-ray tiles. tiles: [{x, y (from top), w, h, label}]
    labels(tiles) {
      return {
        sig: `labels:${tiles.map((t) => `${t.label}@${t.x},${t.y},${t.w}`).join(';')}`,
        draw(c, W, H) {
          const u = unit(W, H);
          c.font = `${12 * u}px ${MONO}`;
          for (const t of tiles) {
            c.strokeStyle = 'rgba(143,208,255,0.7)';
            c.strokeRect(t.x + 0.5, t.y + 0.5, t.w - 1, t.h - 1);
            c.fillStyle = 'rgba(0,0,0,0.7)';
            c.fillRect(t.x, t.y - 19 * u, Math.min(t.w, c.measureText(t.label).width + 14 * u), 19 * u);
            c.fillStyle = '#8fd0ff';
            c.fillText(t.label, t.x + 7 * u, t.y - 5 * u, t.w - 10 * u);
          }
        },
      };
    },
  };
})();
