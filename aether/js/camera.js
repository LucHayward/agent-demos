/* AETHER.Camera - damped spherical orbit camera with local mat4 math.
   Classic script. Attaches to window.AETHER. No libraries. */
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  var WORLD_UP = [0, 1, 0];

  function clamp(x, lo, hi) {
    return x < lo ? lo : x > hi ? hi : x;
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  /* Critically damped spring toward a goal (Game Programming Gems 4). */
  function smoothDamp(current, target, vel, smoothTime, dt) {
    var omega = 2 / Math.max(0.0001, smoothTime);
    var x = omega * dt;
    var exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    var change = current - target;
    var temp = (vel.v + omega * change) * dt;
    vel.v = (vel.v - omega * temp) * exp;
    return target + (change + temp) * exp;
  }

  function perspective(out, fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    out[0] = f / aspect;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    out[4] = 0;
    out[5] = f;
    out[6] = 0;
    out[7] = 0;
    out[8] = 0;
    out[9] = 0;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[12] = 0;
    out[13] = 0;
    out[14] = (2 * far * near) / (near - far);
    out[15] = 0;
    return out;
  }

  function lookAt(out, eye, center, up) {
    var zx = eye[0] - center[0];
    var zy = eye[1] - center[1];
    var zz = eye[2] - center[2];
    var len = Math.hypot(zx, zy, zz) || 1;
    zx /= len;
    zy /= len;
    zz /= len;

    var xx = up[1] * zz - up[2] * zy;
    var xy = up[2] * zx - up[0] * zz;
    var xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len;
    xy /= len;
    xz /= len;

    var yx = zy * xz - zz * xy;
    var yy = zz * xx - zx * xz;
    var yz = zx * xy - zy * xx;

    out[0] = xx;
    out[1] = yx;
    out[2] = zx;
    out[3] = 0;
    out[4] = xy;
    out[5] = yy;
    out[6] = zy;
    out[7] = 0;
    out[8] = xz;
    out[9] = yz;
    out[10] = zz;
    out[11] = 0;
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    out[15] = 1;
    return out;
  }

  function Camera(canvas, options) {
    options = options || {};
    this.canvas = canvas;
    this.fov = ((options.fov || 50) * Math.PI) / 180;
    this.near = 0.1;
    this.far = 240;

    this.homeDistance = options.distance || 12.5;
    this.yaw = options.yaw !== undefined ? options.yaw : 0.6;
    this.pitch = options.pitch !== undefined ? options.pitch : 0.42;
    this.distance = this.homeDistance;

    this.yawGoal = this.yaw;
    this.pitchGoal = this.pitch;
    this.distanceGoal = this.distance;

    this.minDistance = 4.5;
    this.maxDistance = 60;
    this.minPitch = -1.45;
    this.maxPitch = 1.45;

    this.autoOrbitDelay = 4.0;
    this.autoOrbitSpeed = 0.05;
    this.reducedMotion = false;
    this.lastInteraction = performance.now() / 1000;

    this.dragging = false;
    this.pointer = { x: 0, y: 0, nx: 0, ny: 0, inside: false, down: false };
    this.parallax = { x: 0, y: 0 };

    this.onActivity = null;

    this._vel = {
      yaw: { v: 0 },
      pitch: { v: 0 },
      distance: { v: 0 }
    };

    this._dolly = null;
    this._aspect = 1;
    this._width = 1;
    this._height = 1;

    this.proj = new Float32Array(16);
    this.view = new Float32Array(16);
    this.position = new Float32Array(3);
    this.forward = new Float32Array(3);
    this.right = new Float32Array(3);
    this.up = new Float32Array(3);
    this.viewTarget = new Float32Array(3);

    this._bindEvents();
    this._updateMatrices();
  }

  Camera.prototype._now = function () {
    return performance.now() / 1000;
  };

  Camera.prototype._activity = function () {
    this.lastInteraction = this._now();
    if (this.onActivity) this.onActivity();
  };

  Camera.prototype._bindEvents = function () {
    var self = this;
    var canvas = this.canvas;

    canvas.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      self.dragging = true;
      self.pointer.down = true;
      self._downX = e.clientX;
      self._downY = e.clientY;
      self._lastX = e.clientX;
      self._lastY = e.clientY;
      self._downTime = self._now();
      self._moved = 0;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) { /* capture is best-effort */ }
      self._activity();
    });

    canvas.addEventListener("pointermove", function (e) {
      var rect = canvas.getBoundingClientRect();
      self.pointer.x = e.clientX;
      self.pointer.y = e.clientY;
      self.pointer.nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      self.pointer.ny = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
      self.pointer.inside = true;

      if (self.dragging) {
        var dx = e.clientX - self._lastX;
        var dy = e.clientY - self._lastY;
        self._lastX = e.clientX;
        self._lastY = e.clientY;
        self._moved += Math.abs(dx) + Math.abs(dy);
        self.yawGoal -= dx * 0.005;
        self.pitchGoal = clamp(self.pitchGoal + dy * 0.005, self.minPitch, self.maxPitch);
      }
      self._activity();
    });

    function endDrag(e) {
      if (!self.dragging) return;
      self.dragging = false;
      self.pointer.down = false;
      try {
        if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
      } catch (err) { /* best-effort */ }

      var duration = self._now() - self._downTime;
      if (self._moved < 7 && duration < 0.7) {
        canvas.dispatchEvent(new CustomEvent("aether:tap", {
          detail: {
            nx: self.pointer.nx,
            ny: self.pointer.ny,
            clientX: e.clientX,
            clientY: e.clientY
          }
        }));
      }
      self._activity();
    }

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", function () {
      self.dragging = false;
      self.pointer.down = false;
    });
    canvas.addEventListener("pointerleave", function () {
      self.pointer.inside = false;
    });
    window.addEventListener("blur", function () {
      self.dragging = false;
      self.pointer.down = false;
      self.pointer.inside = false;
    });
    canvas.addEventListener("contextmenu", function (e) {
      e.preventDefault();
    });

    canvas.addEventListener("wheel", function (e) {
      e.preventDefault();
      var delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 16;
      else if (e.deltaMode === 2) delta *= 400;
      /* Wheel is a user takeover: drop any dolly and zoom from where the
         camera is now. This listener runs before the window-level intro
         skip, so the skip finds no dolly to finish over the user's zoom. */
      self._dolly = null;
      self._vel.distance.v = 0;
      self.distanceGoal = clamp(
        self.distance * Math.exp(delta * 0.0011),
        self.minDistance,
        self.maxDistance
      );
      self._activity();
    }, { passive: false });
  };

  Camera.prototype.dolly = function (from, to, duration, ease) {
    this.distance = from;
    this.distanceGoal = from;
    this._vel.distance.v = 0;
    this._dolly = {
      from: from,
      to: to,
      duration: Math.max(0.01, duration),
      start: this._now(),
      elapsed: 0,
      ease: ease || easeOutCubic
    };
    return this._dolly.start;
  };

  /* Finish the current dolly. With a positive duration, ease from the
     current distance to the dolly target instead of snapping; used by the
     deliberate intro skip. With no duration, land exactly on the target. */
  Camera.prototype.finishDolly = function (duration) {
    var d = this._dolly;
    if (!d) return;
    if (duration > 0) {
      this._dolly = {
        from: this.distance,
        to: d.to,
        duration: duration,
        start: this._now(),
        elapsed: 0,
        ease: easeOutCubic
      };
      this.distanceGoal = this.distance;
      this._vel.distance.v = 0;
      return;
    }
    this.distance = d.to;
    this.distanceGoal = d.to;
    this._vel.distance.v = 0;
    this._dolly = null;
  };

  /* Retarget an active dolly so framing changes are not overwritten by it.
     The remaining leg is rebased from the current distance and keeps the
     original end time, so there is no jump and the intro stays in sync.
     Returns false when no dolly is active. */
  Camera.prototype.setDollyTarget = function (distance) {
    var d = this._dolly;
    if (!d) return false;
    var now = this._now();
    var remaining = d.start + d.duration - now;
    if (remaining <= 0.01) {
      /* Effectively finished: hand the new target to the spring. */
      this._dolly = null;
      return false;
    }
    d.to = clamp(distance, this.minDistance, this.maxDistance);
    d.from = this.distance;
    d.start = now;
    d.duration = remaining;
    d.elapsed = 0;
    return true;
  };

  Camera.prototype.isDollying = function () {
    return !!this._dolly;
  };

  Camera.prototype.resize = function (width, height) {
    this._width = Math.max(1, width);
    this._height = Math.max(1, height);
    this._aspect = this._width / this._height;
  };

  Camera.prototype.update = function (dt, now) {
    dt = Math.min(Math.max(dt, 0), 0.1);

    if (this._dolly) {
      var d = this._dolly;
      /* The dolly is driven by the same wall clock as the intro timeline,
         not the clamped simulation dt, so low frame rates cannot make the
         camera and intro diverge. */
      var clock = now !== undefined ? now : this._now();
      d.elapsed = clock - d.start;
      var t = clamp(d.elapsed / d.duration, 0, 1);
      var value = d.from + (d.to - d.from) * d.ease(t);
      this.distance = value;
      this.distanceGoal = value;
      this._vel.distance.v = 0;
      if (t >= 1) {
        this.distance = d.to;
        this.distanceGoal = d.to;
        this._dolly = null;
      }
    }

    var idleFor = this._now() - this.lastInteraction;
    if (!this.reducedMotion && !this.dragging && !this._dolly && idleFor > this.autoOrbitDelay) {
      this.yawGoal += this.autoOrbitSpeed * dt;
    }

    var px = 0;
    var py = 0;
    if (this.pointer.inside && !this.dragging) {
      px = this.pointer.nx;
      py = this.pointer.ny;
    }
    var ease = 1 - Math.exp(-dt * 4.5);
    this.parallax.x += (px - this.parallax.x) * ease;
    this.parallax.y += (py - this.parallax.y) * ease;

    this.yaw = smoothDamp(this.yaw, this.yawGoal, this._vel.yaw, 0.24, dt);
    this.pitch = smoothDamp(this.pitch, this.pitchGoal, this._vel.pitch, 0.24, dt);
    this.distance = smoothDamp(this.distance, this.distanceGoal, this._vel.distance, 0.3, dt);
    this.distance = clamp(this.distance, this.minDistance * 0.8, this.maxDistance * 1.2);

    this._updateMatrices();
  };

  Camera.prototype._updateMatrices = function () {
    var cp = Math.cos(this.pitch);
    var eye = this.position;
    eye[0] = Math.sin(this.yaw) * cp * this.distance;
    eye[1] = Math.sin(this.pitch) * this.distance;
    eye[2] = Math.cos(this.yaw) * cp * this.distance;

    var f = this.forward;
    var fl = Math.hypot(eye[0], eye[1], eye[2]) || 1;
    f[0] = -eye[0] / fl;
    f[1] = -eye[1] / fl;
    f[2] = -eye[2] / fl;

    var r = this.right;
    r[0] = Math.cos(this.yaw);
    r[1] = 0;
    r[2] = -Math.sin(this.yaw);

    var u = this.up;
    u[0] = r[1] * f[2] - r[2] * f[1];
    u[1] = r[2] * f[0] - r[0] * f[2];
    u[2] = r[0] * f[1] - r[1] * f[0];

    var parallaxScale = this.distance * 0.028;
    var vt = this.viewTarget;
    vt[0] = r[0] * this.parallax.x * parallaxScale + u[0] * this.parallax.y * parallaxScale * 0.7;
    vt[1] = r[1] * this.parallax.x * parallaxScale + u[1] * this.parallax.y * parallaxScale * 0.7;
    vt[2] = r[2] * this.parallax.x * parallaxScale + u[2] * this.parallax.y * parallaxScale * 0.7;

    lookAt(this.view, eye, vt, WORLD_UP);
    perspective(this.proj, this.fov, this._aspect, this.near, this.far);
  };

  /* World point on the plane through the orbit target at the given depth.
     Pass an optional 3-element array as `out` to avoid allocations. */
  Camera.prototype.screenToWorld = function (nx, ny, depth, out) {
    var d = depth !== undefined ? depth : this.distance;
    var tanHalf = Math.tan(this.fov / 2);
    var sx = nx * tanHalf * this._aspect * d;
    var sy = ny * tanHalf * d;
    var r = this.right;
    var u = this.up;
    var vt = this.viewTarget;
    var result = out || [0, 0, 0];
    result[0] = vt[0] + r[0] * sx + u[0] * sy;
    result[1] = vt[1] + r[1] * sx + u[1] * sy;
    result[2] = vt[2] + r[2] * sx + u[2] * sy;
    return result;
  };

  Camera.prototype.dispose = function () {
    /* Listeners live on the canvas; page lifetime matches the camera. */
  };

  AETHER.Camera = Camera;
  AETHER.Camera.easeOutCubic = easeOutCubic;
})();