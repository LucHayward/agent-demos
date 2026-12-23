/* AETHER.App - boot, quality selection, main loop, intro, resilience.
   Classic script. Attaches to window.AETHER. */
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  var QUALITY_STEPS = [256, 512, 1024];

  /* Adaptive post-quality ladder. The particle count is never changed here;
     Q remains the only manual control. Steps are deliberately silent so an
     audience never sees a cascade of quality toasts during a presentation. */
  var ADAPTIVE_LEVELS = [
    { ca: true, grain: true, bloom: 2, dprCap: 1.5, label: "FULL" },
    { ca: false, grain: false, bloom: 2, dprCap: 1.5, label: "CA + GRAIN OFF" },
    { ca: false, grain: false, bloom: 1, dprCap: 1.5, label: "BLOOM SOFT" },
    { ca: false, grain: false, bloom: 0, dprCap: 1.5, label: "BLOOM OFF" },
    { ca: false, grain: false, bloom: 0, dprCap: 1.0, label: "PIXEL RATIO 1.0" }
  ];

  var App = {
    canvas: null,
    gl: null,
    camera: null,
    sim: null,
    renderer: null,
    quality: null,
    time: 0,
    last: 0,
    running: false,
    failed: false,
    intro: null,
    currentForm: "galaxy",
    reducedMotion: false,
    /* Crisp Mode (B): native device pixel ratio, bloom off. Adaptive level
       changes still apply to other effects but cannot touch DPR or bloom. */
    crisp: false,
    adapt: { level: 0, ema: 1 / 60, over: 0, under: 0 },
    _pointerWorld: [0, 0, 0],
    _lastAspect: 0,

    boot: function () {
      try {
        this.canvas = document.getElementById("gl");
        if (!this.canvas) {
          throw new Error("Missing <canvas id=\"gl\">");
        }

        AETHER.UI.init(this);

        var gl = AETHER.GL.createContext(this.canvas, { preserveDrawingBuffer: false });
        if (!gl) {
          AETHER.UI.showFallback(
            "WebGL2 required",
            "AETHER is a GPU particle universe and needs WebGL2 with floating-point render targets. This browser did not provide a WebGL2 context.",
            "Try a current version of Chrome, Edge, Firefox, or Safari with hardware acceleration enabled."
          );
          return;
        }
        this.gl = gl;

        var caps = AETHER.GL.supports(gl);
        AETHER.caps = caps;
        if (!caps.ok) {
          var title = "Floating-point buffers unavailable";
          var message =
            "AETHER simulates every particle on the GPU in floating-point textures. This device or browser does not expose the required render targets, so the simulation cannot run.";
          if (caps.reason === "rgba32f") {
            title = "32-bit float buffers unavailable";
            message =
              "AETHER keeps particle positions in RGBA32F textures so slow motion stays smooth. This device or browser cannot render into 32-bit float targets, and a half-float fallback would visibly quantize the simulation.";
          }
          AETHER.UI.showFallback(
            title,
            message,
            "Required: WebGL2 + EXT_color_buffer_float with RGBA32F and RGBA16F render targets. Try enabling hardware acceleration or updating your browser."
          );
          return;
        }

        this.quality = this._detectQuality();
        AETHER.quality = this.quality;

        this.camera = new AETHER.Camera(this.canvas, {
          distance: 12.5,
          yaw: 0.6,
          pitch: 0.42,
          fov: 50
        });
        this.camera.onActivity = function () {
          AETHER.UI.noteActivity();
        };

        this.sim = new AETHER.Sim(gl, this.quality.texSize);
        this.renderer = new AETHER.Renderer(gl);

        this.reducedMotion = !!(window.matchMedia &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches);
        this.camera.reducedMotion = this.reducedMotion;
        this.renderer.reducedMotion = this.reducedMotion;
        if (this.reducedMotion) this.sim.params.flow *= 0.25;
        this._applyAdaptiveLevel(0, false);

        AETHER.UI.onIntroSkip = function () {
          App.skipIntro();
        };
        AETHER.UI.setParticleCount(this.sim.count);
        AETHER.UI.setCaption("Spiral Galaxy", 1, AETHER.Forms.order.length);
        AETHER.UI.setNav(AETHER.Forms.list(), "galaxy", function (id) {
          App.morphTo(id);
        });
        AETHER.UI.setIntroProgress(0);

        this._bindKeys();

        this.time = 0;
        this.last = performance.now() / 1000;
        this.running = true;
        var introDuration = this.reducedMotion ? 1.4 : 3.4;
        /* Reduced motion keeps the cold-open dolly short: start near home
           rather than from far out. */
        var introFrom = this.camera.homeDistance * (this.reducedMotion ? 1.15 : 3.2);
        var introStart = this.camera.dolly(
          introFrom,
          this.camera.homeDistance,
          introDuration,
          AETHER.Camera.easeOutCubic
        );
        this.intro = { active: true, start: introStart, duration: introDuration };

        this._bindGlobalEvents();
        this.resize();
        requestAnimationFrame(this._frameBound);
      } catch (error) {
        this.fail(error);
      }
    },

    _bindKeys: function () {
      var UI = AETHER.UI;
      UI.registerKey("space", function (e) {
        if (e && e.repeat) return;
        App.nextForm(1);
      });
      UI.registerKey("arrowright", function (e) {
        if (e && e.repeat) return;
        App.nextForm(1);
      });
      UI.registerKey("arrowleft", function (e) {
        if (e && e.repeat) return;
        App.nextForm(-1);
      });
      UI.registerKey("c", function (e) {
        if (e && e.repeat) return;
        App.cyclePalette();
      });
      UI.registerKey("t", function (e) {
        if (e && e.repeat) return;
        UI.openTextInput();
      });
      UI.registerKey("p", function (e) {
        if (e && e.repeat) return;
        App.snapshot();
      });
      UI.registerKey("q", function (e) {
        if (e && e.repeat) return;
        App.cycleQuality();
      });
      UI.registerKey("b", function (e) {
        if (e && e.repeat) return;
        App.toggleCrisp();
      });
      AETHER.Forms.order.forEach(function (id, index) {
        if (index >= 9) return;
        UI.registerKey(String(index + 1), function (e) {
          if (e && e.repeat) return;
          App.morphTo(id);
        });
      });
    },

    _detectQuality: function () {
      var memory = navigator.deviceMemory || 0;
      var cores = navigator.hardwareConcurrency || 0;
      /* 512^2 (262k) is the safe cinematic default. 1024^2 is available
         manually through Q, but never selected automatically: a cold open
         should not begin by melting a laptop GPU. Very small devices start
         at 256^2. */
      var texSize = 512;
      if ((memory > 0 && memory <= 2) || (cores > 0 && cores <= 2)) {
        texSize = 256;
      }
      return {
        texSize: texSize,
        dpr: Math.min(window.devicePixelRatio || 1, 1.5),
        dprCap: 1.5
      };
    },

    _applyAdaptiveLevel: function (level, notify) {
      var max = ADAPTIVE_LEVELS.length - 1;
      level = Math.max(0, Math.min(max, level));
      var cfg = ADAPTIVE_LEVELS[level];
      this.adapt.level = level;

      if (this.renderer) {
        this.renderer.caPixels = cfg.ca ? 2.5 : 0;
        this.renderer.grainAmount = cfg.grain ? 0.015 : 0;
        this.renderer.bloomIterations = this.crisp ? 0 : cfg.bloom;
      }
      if (this.quality) this.quality.dprCap = cfg.dprCap;
      this.resize();

      if (notify) {
        AETHER.UI.showToast("QUALITY · " + cfg.label);
        AETHER.UI.noteActivity();
      }
    },

    /* EMA frame-time governor. Sustained >24ms for 3s drops one rung;
       sustained <14ms for 10s restores one. Particle count is untouched and
       changes are silent (no audience-facing toasts). */
    _updateAdaptive: function (rawDt) {
      var ad = this.adapt;
      if (this.intro && this.intro.active) {
        ad.ema = rawDt;
        ad.over = 0;
        ad.under = 0;
        return;
      }

      ad.ema += (rawDt - ad.ema) * 0.06;

      if (ad.level < ADAPTIVE_LEVELS.length - 1 && ad.ema > 0.024) {
        ad.over += rawDt;
        if (ad.over >= 3) {
          ad.over = 0;
          ad.under = 0;
          this._applyAdaptiveLevel(ad.level + 1, false);
        }
      } else {
        ad.over = 0;
      }

      if (ad.level > 0 && ad.ema < 0.014) {
        ad.under += rawDt;
        if (ad.under >= 10) {
          ad.over = 0;
          ad.under = 0;
          this._applyAdaptiveLevel(ad.level - 1, false);
        }
      } else {
        ad.under = 0;
      }
    },

    _bindGlobalEvents: function () {
      var self = this;

      window.addEventListener("resize", function () {
        self.resize();
      });

      document.addEventListener("visibilitychange", function () {
        self.last = performance.now() / 1000;
        self.adapt.over = 0;
        self.adapt.under = 0;
      });

      window.addEventListener("blur", function () {
        /* Camera clears its own pointer/drag state; also drop any force
           and pause adaptive timing so a background tab cannot step down. */
        self.adapt.over = 0;
        self.adapt.under = 0;
        if (self.sim) {
          self.sim.setPointer(
            self._pointerWorld[0],
            self._pointerWorld[1],
            self._pointerWorld[2],
            0,
            0
          );
        }
      });

      this.canvas.addEventListener("aether:tap", function (e) {
        if (!self.running || self.failed) return;
        if (self.intro && self.intro.active) self.skipIntro();
        var world = self.camera.screenToWorld(e.detail.nx, e.detail.ny, self.camera.distance);
        self.sim.shockwave(world, self.time, self.reducedMotion ? 10 : 34);
        AETHER.UI.noteActivity();
      });

      this.canvas.addEventListener("webglcontextlost", function (e) {
        e.preventDefault();
        self.running = false;
        AETHER.UI.showFallback(
          "Graphics context lost",
          "The GPU context was interrupted, so the particle simulation has stopped. Reload the page to start a fresh universe.",
          "If this keeps happening, close other GPU-intensive tabs and check hardware acceleration."
        );
      });
    },

    morphTo: function (id) {
      if (!this.running || this.failed) return;
      var form = AETHER.Forms.get(id);
      if (!form || !this.sim) return;
      if (id !== "text" && id === this.currentForm) return;

      this.sim.morphTo(id);
      this.currentForm = id;
      var index = AETHER.Forms.order.indexOf(id);
      AETHER.UI.setActiveNav(id);
      AETHER.UI.setCaption(form.name, index + 1, AETHER.Forms.order.length);
      AETHER.UI.noteActivity();
    },

    nextForm: function (direction) {
      var order = AETHER.Forms.order;
      if (!order.length) return;
      var index = order.indexOf(this.currentForm);
      if (index < 0) index = 0;
      var next = (index + direction + order.length) % order.length;
      this.morphTo(order[next]);
    },

    cyclePalette: function () {
      if (!this.running || this.failed || !this.renderer) return;
      var palette = this.renderer.cyclePalette(performance.now() / 1000);
      if (palette) AETHER.UI.showToast("PALETTE · " + palette.name.toUpperCase());
    },

    cycleQuality: function () {
      if (!this.running || this.failed || !this.sim) return;
      var current = this.quality.texSize;
      var index = QUALITY_STEPS.indexOf(current);
      var next = QUALITY_STEPS[(index + 1 + QUALITY_STEPS.length) % QUALITY_STEPS.length];
      if (next === current) return;
      this.quality.texSize = next;
      this.sim.setSize(next);
      AETHER.UI.setParticleCount(this.sim.count);
      AETHER.UI.showToast("QUALITY · " + this.sim.count.toLocaleString("en-US") + " PARTICLES");
      AETHER.UI.noteActivity();
    },

    toggleCrisp: function () {
      if (!this.running || this.failed || !this.renderer || !this.canvas) return;
      if (!this.gl || this.gl.isContextLost()) return;
      this.crisp = !this.crisp;
      /* Reapply the current rung so bloom and DPR follow the new mode, and
         restart the governor's timers so the switch itself cannot step. */
      this.adapt.over = 0;
      this.adapt.under = 0;
      try {
        this._applyAdaptiveLevel(this.adapt.level, false);
      } catch (error) {
        this.fail(error);
        return;
      }
      if (this.crisp) {
        AETHER.UI.showToast(
          "CRISP · " + this.canvas.width + "×" + this.canvas.height + " NATIVE · BLOOM OFF"
        );
      } else {
        AETHER.UI.showToast("CRISP OFF · ADAPTIVE QUALITY");
      }
      AETHER.UI.noteActivity();
    },

    snapshot: function () {
      if (!this.running || this.failed || !this.renderer || !this.canvas) return;
      var self = this;
      try {
        /* preserveDrawingBuffer is off for compositing performance. Render
           and capture in the same task so the drawing buffer is still the
           frame we just produced. */
        this.renderer.render(this.camera, this.sim, this.time);
        if (!this.canvas.toBlob) {
          AETHER.UI.showToast("SNAPSHOT UNSUPPORTED");
          return;
        }
        this.canvas.toBlob(function (blob) {
          try {
            if (!blob) {
              AETHER.UI.showToast("SNAPSHOT FAILED");
              return;
            }
            var url = URL.createObjectURL(blob);
            var link = document.createElement("a");
            link.href = url;
            link.download = "aether-" + self.currentForm + "-" + Date.now() + ".png";
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(function () {
              URL.revokeObjectURL(url);
            }, 10000);
            AETHER.UI.showToast("snapshot saved");
          } catch (error) {
            AETHER.UI.showToast("SNAPSHOT FAILED");
          }
        }, "image/png");
      } catch (error) {
        AETHER.UI.showToast("SNAPSHOT FAILED");
      }
    },

    resize: function () {
      if (!this.renderer || !this.camera) return;
      /* After a fatal error or context loss the fallback is showing;
         reallocating framebuffers would only throw. */
      if (this.failed || !this.gl || this.gl.isContextLost()) return;
      var cap = this.quality && this.quality.dprCap ? this.quality.dprCap : 1.5;
      var nativeDpr = window.devicePixelRatio || 1;
      var dpr = this.crisp ? nativeDpr : Math.min(nativeDpr, cap);
      this.quality.dpr = dpr;
      var width = Math.max(1, Math.floor(window.innerWidth * dpr));
      var height = Math.max(1, Math.floor(window.innerHeight * dpr));
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      this.camera.resize(width, height);
      this.renderer.resize(width, height);
      /* Re-frame aspect-sensitive forms (portrait text) only when the
         aspect actually changed, so ordinary resizes do not fight zoom. */
      if (this.sim && this.camera._aspect !== this._lastAspect) {
        this._lastAspect = this.camera._aspect;
        var form = AETHER.Forms.get(this.currentForm);
        if (form && form.preset && form.preset.fit) {
          this.sim.applyCameraFit(form.preset);
        }
      }
    },

    skipIntro: function (mode) {
      if (!this.intro || !this.intro.active) return;
      this.intro.active = false;
      /* Natural completion lands exactly on home. A deliberate skip eases
         the remaining distance instead of snapping the camera. */
      this.camera.finishDolly(mode === "auto" ? 0 : this.reducedMotion ? 0.2 : 0.9);
      AETHER.UI.finishIntro();
      AETHER.UI.setReady(true);
    },

    frame: function (nowMs) {
      if (!this.running || this.failed) return;
      try {
        requestAnimationFrame(this._frameBound);
        if (document.hidden) {
          this.last = nowMs / 1000;
          return;
        }

        var now = nowMs / 1000;
        var rawDt = now - this.last;
        this.last = now;
        if (!(rawDt > 0)) rawDt = 1 / 60;
        if (rawDt > 0.25) rawDt = 0.25;

        AETHER.UI.tick(rawDt);
        this._updateAdaptive(rawDt);

        var dt = Math.min(rawDt, 0.033);

        this.time += dt;
        /* Wall-clock now drives the dolly; the clamped dt drives the
           simulation. Both the dolly and intro timeline use the same
           start and duration, so they finish together at any frame rate. */
        this.camera.update(dt, now);

        if (this.intro && this.intro.active) {
          var elapsed = now - this.intro.start;
          AETHER.UI.setIntroProgress(elapsed / this.intro.duration);
          if (elapsed >= this.intro.duration) {
            this.skipIntro("auto");
          }
        }

        var pointer = this.camera.pointer;
        if (pointer.inside) {
          this.camera.screenToWorld(
            pointer.nx,
            pointer.ny,
            this.camera.distance,
            this._pointerWorld
          );
          if (pointer.down) {
            this.sim.setPointer(
              this._pointerWorld[0],
              this._pointerWorld[1],
              this._pointerWorld[2],
              1.5,
              0.12
            );
          } else {
            this.sim.setPointer(
              this._pointerWorld[0],
              this._pointerWorld[1],
              this._pointerWorld[2],
              0.1,
              0.55
            );
          }
        } else {
          /* Keep the last world point; zero force is stable on leave. */
          this.sim.setPointer(
            this._pointerWorld[0],
            this._pointerWorld[1],
            this._pointerWorld[2],
            0,
            0
          );
        }

        this.sim.step(dt, this.time);
        this.renderer.render(this.camera, this.sim, this.time);
      } catch (error) {
        this.fail(error);
      }
    },

    fail: function (error) {
      if (this.failed) return;
      this.failed = true;
      this.running = false;
      try {
        AETHER.UI.showFatal(error);
      } catch (e) {
        var fallback = document.getElementById("fallback");
        if (fallback) fallback.hidden = false;
      }
    }
  };

  App._frameBound = function (ms) {
    App.frame(ms);
  };

  AETHER.App = App;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      App.boot();
    });
  } else {
    App.boot();
  }
})();