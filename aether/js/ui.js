/* AETHER.UI - HUD, intro, idle behavior, keyboard router, fallback.
   Classic script. Attaches to window.AETHER.

   Extension API:
     AETHER.UI.registerKey("space", fn) / registerKey("arrowright", fn) ...
     AETHER.UI.setNav(items, activeId, onSelect)
     AETHER.UI.setCaption(name, index, total)
     AETHER.UI.showToast(text)
*/
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  var UI = {
    app: null,
    ready: false,
    manualHidden: false,
    introActive: true,
    textOpen: false,
    ema: 1 / 60,
    fps: 60,
    statTimer: 0,
    lastActivity: 0,
    onIntroSkip: null,
    keyHandlers: Object.create(null),
    navItems: [],
    navActive: null,
    navOnSelect: null,
    _focusReturn: null,
    el: {},

    init: function (app) {
      this.app = app;
      var ids = [
        "hud", "fps", "particles", "caption", "form-index", "form-name",
        "form-nav", "intro", "intro-bar-fill", "fallback", "fallback-title",
        "fallback-message", "fallback-detail", "fallback-reload",
        "text-overlay", "text-form", "text-input", "toast"
      ];
      for (var i = 0; i < ids.length; i++) {
        this.el[ids[i]] = document.getElementById(ids[i]);
      }
      this.lastActivity = performance.now() / 1000;
      this.ema = 1 / 60;

      var self = this;
      /* Pointer movement only reveals the HUD. Intro skip is reserved for
         deliberate input (pointerdown, keydown, wheel) so a casual mouse
         nudge cannot cut the cold open short. */
      window.addEventListener("pointermove", function () {
        self.noteActivity();
      }, { passive: true });
      window.addEventListener("pointerdown", function () {
        self.noteActivity();
        self._skipIntroIfActive();
      }, { passive: true });
      window.addEventListener("keydown", function (e) {
        self._onKey(e);
      });
      window.addEventListener("wheel", function () {
        self.noteActivity();
        self._skipIntroIfActive();
      }, { passive: true });

      if (this.el["fallback-reload"]) {
        this.el["fallback-reload"].addEventListener("click", function () {
          window.location.reload();
        });
      }

      if (this.el["text-form"]) {
        this.el["text-form"].addEventListener("submit", function (e) {
          e.preventDefault();
          self.closeTextInput(true);
        });
      }
      if (this.el["text-input"]) {
        this.el["text-input"].addEventListener("keydown", function (e) {
          /* Enter/Escape during IME composition belong to the IME. */
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            self.closeTextInput(false);
          } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            self.closeTextInput(true);
          }
        });
      }
      if (this.el["text-overlay"]) {
        this.el["text-overlay"].addEventListener("pointerdown", function (e) {
          if (e.target === self.el["text-overlay"]) self.closeTextInput(false);
        });
        this.el["text-overlay"].addEventListener("keydown", function (e) {
          /* The input is the only focusable control: keep Tab inside. */
          if (e.key === "Tab") {
            e.preventDefault();
            if (self.el["text-input"]) {
              try {
                self.el["text-input"].focus();
              } catch (err) { /* focus is best-effort */ }
            }
          }
        });
      }

      this.syncNavAvailability();
    },

    /* The nav fades rather than unmounting, so keep it out of the tab order
       and pointer hit-testing whenever it is not visibly shown. */
    syncNavAvailability: function () {
      var nav = this.el["form-nav"];
      if (!nav) return;
      var body = document.body;
      var available = this.ready && !this.manualHidden &&
        body.classList.contains("ui-ready") && !body.classList.contains("ui-hidden");
      if (available) {
        if (nav.hasAttribute("inert")) nav.removeAttribute("inert");
      } else if (!nav.hasAttribute("inert")) {
        nav.setAttribute("inert", "");
      }
    },

    _skipIntroIfActive: function () {
      if (this.introActive && this.onIntroSkip) this.onIntroSkip();
    },

    registerKey: function (key, fn) {
      this.keyHandlers[key.toLowerCase()] = fn;
    },

    _onKey: function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      var tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable)) return;
      if (this.textOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          this.closeTextInput(false);
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      this.noteActivity();
      this._skipIntroIfActive();

      var key = e.key.toLowerCase();
      if (key === " ") key = "space";
      /* Native button activation (Space/Enter on a focused nav dot or the
         fallback reload button) must not also trigger the global shortcut. */
      if (tag === "BUTTON" && (key === "space" || key === "enter")) return;
      /* After a fatal error or context loss, GL work is no longer valid. */
      if (this.app && this.app.running === false) return;
      if (key === "h") {
        e.preventDefault();
        if (e.repeat) return;
        this.toggleUI();
        return;
      }
      if (key === "f") {
        e.preventDefault();
        if (e.repeat) return;
        this.toggleFullscreen();
        return;
      }
      var handler = this.keyHandlers[key];
      if (handler) {
        e.preventDefault();
        handler(e);
      }
    },

    noteActivity: function () {
      this.lastActivity = performance.now() / 1000;
      if (this.ready && !this.manualHidden) {
        document.body.classList.remove("ui-hidden");
      }
      this.syncNavAvailability();
    },

    setReady: function (ready) {
      this.ready = ready;
      document.body.classList.toggle("ui-ready", ready);
      if (ready) {
        /* One staggered reveal after the intro; idle returns use the
           normal simultaneous fade. */
        document.body.classList.add("ui-stagger");
        if (this._staggerTimer) clearTimeout(this._staggerTimer);
        this._staggerTimer = setTimeout(function () {
          document.body.classList.remove("ui-stagger");
        }, 1900);
        this.noteActivity();
      }
      this.syncNavAvailability();
    },

    toggleUI: function () {
      this.manualHidden = !this.manualHidden;
      document.body.classList.toggle("ui-hidden", this.manualHidden);
      if (!this.manualHidden) this.noteActivity();
      this.syncNavAvailability();
    },

    toggleFullscreen: function () {
      var doc = document;
      try {
        var request;
        if (!doc.fullscreenElement) {
          var root = doc.documentElement;
          if (root.requestFullscreen) request = root.requestFullscreen();
        } else if (doc.exitFullscreen) {
          request = doc.exitFullscreen();
        }
        if (request && typeof request.catch === "function") {
          request.catch(function () { /* fullscreen is best-effort */ });
        }
      } catch (err) { /* fullscreen is best-effort */ }
    },

    openTextInput: function () {
      if (!this.el["text-overlay"] || !this.el["text-input"]) return;
      this._focusReturn = document.activeElement;
      this.textOpen = true;
      this.el["text-overlay"].hidden = false;
      document.body.classList.add("text-open");
      var input = this.el["text-input"];
      var current = AETHER.Forms && AETHER.Forms.text ? AETHER.Forms.text : "";
      input.value = current;
      setTimeout(function () {
        try {
          input.focus();
          input.select();
        } catch (err) { /* focus is best-effort */ }
      }, 0);
      this.noteActivity();
      this._skipIntroIfActive();
    },

    closeTextInput: function (commit) {
      if (!this.textOpen) return;
      this.textOpen = false;
      var value = this.el["text-input"] ? this.el["text-input"].value.trim() : "";
      if (this.el["text-overlay"]) this.el["text-overlay"].hidden = true;
      document.body.classList.remove("text-open");
      if (this.el["text-input"]) this.el["text-input"].blur();
      if (commit && value && AETHER.Forms) {
        AETHER.Forms.setText(value);
        if (this.app && typeof this.app.morphTo === "function") this.app.morphTo("text");
      }
      var returnTo = this._focusReturn;
      this._focusReturn = null;
      try {
        if (returnTo && typeof returnTo.focus === "function") {
          returnTo.focus({ preventScroll: true });
        } else if (this.app && this.app.canvas) {
          this.app.canvas.focus({ preventScroll: true });
        }
      } catch (err) { /* focus restore is best-effort */ }
      this.noteActivity();
    },

    showToast: function (text) {
      var el = this.el.toast;
      if (!el) return;
      el.textContent = text;
      el.classList.add("toast-show");
      if (this._toastTimer) clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(function () {
        el.classList.remove("toast-show");
      }, 1800);
    },

    tick: function (rawDt) {
      if (rawDt > 0 && rawDt < 1) {
        this.ema += (rawDt - this.ema) * 0.06;
        this.fps = 1 / Math.max(this.ema, 1e-4);
      }

      if (this.ready && !this.manualHidden && !this.textOpen) {
        var idle = performance.now() / 1000 - this.lastActivity;
        if (idle > 3 && !document.body.classList.contains("ui-hidden")) {
          document.body.classList.add("ui-hidden");
          this.syncNavAvailability();
        }
      }

      this.statTimer += rawDt;
      if (this.statTimer >= 0.25) {
        this.statTimer = 0;
        if (this.el.fps) this.el.fps.textContent = String(Math.round(this.fps));
      }
    },

    setParticleCount: function (count) {
      if (this.el.particles) this.el.particles.textContent = count.toLocaleString("en-US");
    },

    setCaption: function (name, index, total) {
      var self = this;
      var caption = this.el.caption;
      if (!caption) return;
      caption.classList.add("caption-swap");
      if (this._captionTimer) clearTimeout(this._captionTimer);
      this._captionTimer = setTimeout(function () {
        self.el["form-name"].textContent = name;
        self.el["form-index"].textContent =
          "FORM " + String(index).padStart(2, "0") + " / " + String(total).padStart(2, "0");
        caption.classList.remove("caption-swap");
      }, 230);
    },

    setNav: function (items, activeId, onSelect) {
      this.navItems = items;
      this.navActive = activeId;
      this.navOnSelect = onSelect;
      var nav = this.el["form-nav"];
      if (!nav) return;
      nav.textContent = "";
      for (var i = 0; i < items.length; i++) {
        (function (item) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "nav-dot" + (item.id === activeId ? " active" : "");
          if (item.id === activeId) btn.setAttribute("aria-current", "true");
          btn.setAttribute("aria-label", item.name);
          btn.setAttribute("data-form", item.id);
          var tip = document.createElement("span");
          tip.className = "nav-tip";
          tip.textContent = item.name;
          btn.appendChild(tip);
          btn.addEventListener("click", function () {
            if (onSelect) onSelect(item.id);
          });
          nav.appendChild(btn);
        })(items[i]);
      }
      this.syncNavAvailability();
    },

    setActiveNav: function (id) {
      this.navActive = id;
      var nav = this.el["form-nav"];
      if (!nav) return;
      var dots = nav.querySelectorAll(".nav-dot");
      for (var i = 0; i < dots.length; i++) {
        var isActive = dots[i].getAttribute("data-form") === id;
        dots[i].classList.toggle("active", isActive);
        if (isActive) {
          dots[i].setAttribute("aria-current", "true");
        } else {
          dots[i].removeAttribute("aria-current");
        }
      }
    },

    setIntroProgress: function (p) {
      if (this.el["intro-bar-fill"]) {
        this.el["intro-bar-fill"].style.transform = "scaleX(" + Math.min(1, Math.max(0, p)) + ")";
      }
    },

    finishIntro: function () {
      if (!this.introActive) return;
      this.introActive = false;
      this.setIntroProgress(1);
      if (this.el.intro) this.el.intro.classList.add("intro-done");
    },

    showFallback: function (title, message, detail) {
      this.introActive = false;
      this.textOpen = false;
      if (this.el.intro) this.el.intro.classList.add("intro-done");
      if (this.el["text-overlay"]) this.el["text-overlay"].hidden = true;
      document.body.classList.remove("text-open");
      if (this.el["fallback-title"]) this.el["fallback-title"].textContent = title;
      if (this.el["fallback-message"]) this.el["fallback-message"].textContent = message;
      if (this.el["fallback-detail"]) this.el["fallback-detail"].textContent = detail || "";
      if (this.el.fallback) this.el.fallback.hidden = false;
      this.ready = false;
      document.body.classList.remove("ui-ready");
      this.syncNavAvailability();
      var reload = this.el["fallback-reload"];
      if (reload) {
        setTimeout(function () {
          try {
            reload.focus({ preventScroll: true });
          } catch (err) { /* focus is best-effort */ }
        }, 0);
      }
    },

    showFatal: function (error) {
      var message = error && error.message ? error.message : String(error);
      this.showFallback(
        "Unable to start AETHER",
        "The renderer hit an unexpected error while starting. Your browser may not support the required WebGL2 features, or the graphics context was lost.",
        message
      );
    }
  };

  AETHER.UI = UI;
})();