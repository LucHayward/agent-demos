/* AETHER.Sim - GPU particle simulation (GPGPU ping-pong).
   Classic script. Attaches to window.AETHER.

   State textures (size x size, RGBA float):
     position: xyz = world position, w = per-particle seed
     velocity: xyz = world velocity, w = unused

   Two fragment passes per step:
     1) velocity: spring-to-target + curl flow + shockwave + pointer + bounds
     2) position: semi-implicit Euler integration with soft radius clamp

   Morphing keeps two target textures (A = previous, B = next) and a
   uniform uMix. Each particle blends on its own delayed clock:
     t = smoothstep(seed*0.45, seed*0.45+0.55, uMix)
     target = mix(A, B, t)
   A is baked from the currently visible blend before B is replaced, so
   interrupted morphs never pop or create texture feedback loops. */
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  var VELOCITY_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp int;\n" +
    "precision highp sampler2D;\n" +
    "uniform sampler2D uPos;\n" +
    "uniform sampler2D uVel;\n" +
    "uniform sampler2D uTargetA;\n" +
    "uniform sampler2D uTargetB;\n" +
    "uniform float uMix;\n" +
    "uniform float uTime;\n" +
    "uniform float uDt;\n" +
    "uniform float uSpring;\n" +
    "uniform float uDamping;\n" +
    "uniform float uFlow;\n" +
    "uniform vec3 uShockCenter;\n" +
    "uniform float uShockStart;\n" +
    "uniform float uShockStrength;\n" +
    "uniform vec3 uPointer;\n" +
    "uniform float uPointerStrength;\n" +
    "uniform float uPointerSwirl;\n" +
    "out vec4 outVel;\n" +
    AETHER.GL.noiseGLSL + "\n" +
    "void main() {\n" +
    "  ivec2 tc = ivec2(gl_FragCoord.xy);\n" +
    "  vec4 p = texelFetch(uPos, tc, 0);\n" +
    "  vec4 v = texelFetch(uVel, tc, 0);\n" +
    "  vec4 targetA = texelFetch(uTargetA, tc, 0);\n" +
    "  vec4 targetB = texelFetch(uTargetB, tc, 0);\n" +
    "  float seed = p.w;\n" +
    "  float morphT = smoothstep(targetA.w * 0.45, targetA.w * 0.45 + 0.55, uMix);\n" +
    "  vec3 target = mix(targetA.xyz, targetB.xyz, morphT);\n" +
    "  float stagger = smoothstep(0.0, 1.0, clamp((uTime - seed * 1.4) / 1.1, 0.0, 1.0));\n" +
    "  float spring = uSpring * mix(0.72, 1.28, seed) * stagger;\n" +
    "  vec3 pos = p.xyz;\n" +
    "  vec3 vel = v.xyz;\n" +
    "  vec3 acc = (target - pos) * spring;\n" +
    "  vec3 flow = curlNoise(pos * 0.22 + vec3(0.0, uTime * 0.02, uTime * 0.015));\n" +
    "  acc += flow * (uFlow * (0.25 + 0.75 * stagger));\n" +
    "  float age = uTime - uShockStart;\n" +
    "  if (age > 0.0 && age < 1.8) {\n" +
    "    vec3 d = pos - uShockCenter;\n" +
    "    float dist = length(d) + 0.0001;\n" +
    "    float x = (dist - age * 10.0) * 1.4;\n" +
    "    float band = exp(-x * x);\n" +
    "    float fade = 1.0 - age / 1.8;\n" +
    "    acc += (d / dist) * (band * fade * uShockStrength);\n" +
    "  }\n" +
    "  if (uPointerStrength > 0.001 || abs(uPointerSwirl) > 0.001) {\n" +
    "    vec3 pd = pos - uPointer;\n" +
    "    float d2 = dot(pd, pd);\n" +
    "    float fall = exp(-d2 * 0.15);\n" +
    "    acc += normalize(pd + vec3(0.00001)) * (uPointerStrength * fall);\n" +
    "    vec3 tangent = vec3(-pd.z, 0.0, pd.x);\n" +
    "    acc += tangent * (uPointerSwirl * fall);\n" +
    "  }\n" +
    "  float r = length(pos);\n" +
    "  float over = smoothstep(26.0, 60.0, r);\n" +
    "  acc -= normalize(pos + vec3(0.000001)) * (over * 30.0);\n" +
    "  vel += acc * uDt;\n" +
    "  vel *= exp(-uDamping * uDt);\n" +
    "  float speed = length(vel);\n" +
    "  if (speed > 40.0) vel *= 40.0 / speed;\n" +
    "  if (isnan(vel.x) || isnan(vel.y) || isnan(vel.z)) vel = vec3(0.0);\n" +
    "  outVel = vec4(vel, 1.0);\n" +
    "}\n";

  var POSITION_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp int;\n" +
    "precision highp sampler2D;\n" +
    "uniform sampler2D uPos;\n" +
    "uniform sampler2D uVel;\n" +
    "uniform float uDt;\n" +
    "out vec4 outPos;\n" +
    "void main() {\n" +
    "  ivec2 tc = ivec2(gl_FragCoord.xy);\n" +
    "  vec4 p = texelFetch(uPos, tc, 0);\n" +
    "  vec3 vel = texelFetch(uVel, tc, 0).xyz;\n" +
    "  vec3 pos = p.xyz + vel * uDt;\n" +
    "  float r = length(pos);\n" +
    "  float soft = smoothstep(55.0, 80.0, r);\n" +
    "  if (r > 0.0001) pos -= pos * (soft * 0.08);\n" +
    "  if (r > 80.0) pos *= 80.0 / r;\n" +
    "  if (isnan(pos.x) || isnan(pos.y) || isnan(pos.z) || isinf(pos.x) || isinf(pos.y) || isinf(pos.z)) {\n" +
    "    pos = vec3(0.0);\n" +
    "  }\n" +
    "  outPos = vec4(pos, p.w);\n" +
    "}\n";

  var BLEND_BAKE_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp int;\n" +
    "precision highp sampler2D;\n" +
    "uniform sampler2D uA;\n" +
    "uniform sampler2D uB;\n" +
    "uniform float uMix;\n" +
    "out vec4 outColor;\n" +
    "void main() {\n" +
    "  ivec2 tc = ivec2(gl_FragCoord.xy);\n" +
    "  vec4 a = texelFetch(uA, tc, 0);\n" +
    "  vec4 b = texelFetch(uB, tc, 0);\n" +
    "  float t = smoothstep(a.w * 0.45, a.w * 0.45 + 0.55, uMix);\n" +
    "  outColor = vec4(mix(a.xyz, b.xyz, t), a.w);\n" +
    "}\n";

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function clamp(x, lo, hi) {
    return x < lo ? lo : x > hi ? hi : x;
  }

  function nowSeconds() {
    return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  }

  function Sim(gl, size) {
    this.gl = gl;
    this.size = size || (AETHER.quality && AETHER.quality.texSize) || 512;
    this.count = this.size * this.size;
    this.read = 0;

    this.params = {
      spring: 2.6,
      damping: 2.8,
      flow: 0.9
    };

    this.shockCenter = new Float32Array(3);
    this.shockStart = -1000;
    this.shockStrength = 34;
    this.pointer = { x: 0, y: 0, z: 0, strength: 0, swirl: 0 };
    this.targetA = null;
    this.targetB = null;
    this.target = null;
    this.mix = 1;
    this.morph = null;
    this.currentForm = "galaxy";
    this._lastTime = 0;

    this._initPrograms();
    this._initTextures("galaxy");
  }

  Sim.prototype._initPrograms = function () {
    var gl = this.gl;
    this.velProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, VELOCITY_FS);
    this.posProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, POSITION_FS);
    this.bakeProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, BLEND_BAKE_FS);

    this.velU = AETHER.GL.uniformMap(gl, this.velProgram, [
      "uPos", "uVel", "uTargetA", "uTargetB", "uMix", "uTime", "uDt",
      "uSpring", "uDamping", "uFlow", "uShockCenter", "uShockStart",
      "uShockStrength", "uPointer", "uPointerStrength", "uPointerSwirl"
    ]);
    this.posU = AETHER.GL.uniformMap(gl, this.posProgram, ["uPos", "uVel", "uDt"]);
    this.bakeU = AETHER.GL.uniformMap(gl, this.bakeProgram, ["uA", "uB", "uMix"]);

    gl.useProgram(this.velProgram);
    gl.uniform1i(this.velU.uPos, 0);
    gl.uniform1i(this.velU.uVel, 1);
    gl.uniform1i(this.velU.uTargetA, 2);
    gl.uniform1i(this.velU.uTargetB, 3);
    gl.useProgram(this.posProgram);
    gl.uniform1i(this.posU.uPos, 0);
    gl.uniform1i(this.posU.uVel, 1);
    gl.useProgram(this.bakeProgram);
    gl.uniform1i(this.bakeU.uA, 0);
    gl.uniform1i(this.bakeU.uB, 1);
    gl.useProgram(null);
  };

  Sim.prototype._createStateFBO = function (data) {
    var gl = this.gl;
    var caps = AETHER.caps;
    var fbo = AETHER.GL.createFBO(gl, this.size, this.size, {
      internalFormat: caps.sim.internalFormat,
      format: gl.RGBA,
      type: caps.sim.type,
      filter: gl.NEAREST
    });
    if (data) {
      gl.bindTexture(gl.TEXTURE_2D, fbo.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.size, this.size, gl.RGBA, gl.FLOAT, data);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    return fbo;
  };

  Sim.prototype._initTextures = function (formId) {
    var count = this.count;
    var positions = new Float32Array(count * 4);
    var velocities = new Float32Array(count * 4);

    /* Initial state: a large, sparse random sphere shell. The staggered
       spring pulls it into the target form so the galaxy condenses. */
    for (var i = 0; i < count; i++) {
      var z = Math.random() * 2 - 1;
      var a = Math.random() * Math.PI * 2;
      var r = 15 + Math.random() * 9;
      var k = Math.sqrt(Math.max(0, 1 - z * z));
      positions[i * 4] = Math.cos(a) * k * r;
      positions[i * 4 + 1] = z * r;
      positions[i * 4 + 2] = Math.sin(a) * k * r;
      positions[i * 4 + 3] = Math.random();
    }

    this.pos = [this._createStateFBO(positions), this._createStateFBO(null)];
    this.vel = [this._createStateFBO(velocities), this._createStateFBO(null)];

    var target = AETHER.Forms.generate(this.gl, formId || "galaxy", this.size);
    this.targetA = this._normalizeTarget(target);
    this.targetB = this.targetA;
    this.target = this.targetB;
    this.mix = 1;
    this.morph = null;
    this.currentForm = formId || "galaxy";
  };

  Sim.prototype._normalizeTarget = function (result) {
    if (result instanceof WebGLTexture) return result;
    if (result && result.texture instanceof WebGLTexture) return result.texture;
    if (result instanceof Float32Array) {
      var gl = this.gl;
      var caps = AETHER.caps;
      var fbo = AETHER.GL.createFBO(gl, this.size, this.size, {
        internalFormat: caps.sim.internalFormat,
        format: gl.RGBA,
        type: caps.sim.type,
        filter: gl.NEAREST
      });
      gl.bindTexture(gl.TEXTURE_2D, fbo.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.size, this.size, gl.RGBA, gl.FLOAT, result);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteFramebuffer(fbo.fbo);
      return fbo.tex;
    }
    throw new Error("AETHER.Sim: unsupported target type from AETHER.Forms");
  };

  /* Render the exact target blend currently visible into a fresh texture.
     Called before replacing A/B so interrupted morphs stay continuous. */
  Sim.prototype._bakeTarget = function (texA, texB, mixValue) {
    var gl = this.gl;
    var caps = AETHER.caps;
    var target = AETHER.GL.createFBO(gl, this.size, this.size, {
      internalFormat: caps.sim.internalFormat,
      format: gl.RGBA,
      type: caps.sim.type,
      filter: gl.NEAREST
    });

    var prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    var prevViewport = gl.getParameter(gl.VIEWPORT);
    var prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, this.size, this.size);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.bakeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texA);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texB);
    gl.uniform1f(this.bakeU.uMix, mixValue);
    AETHER.GL.bindQuad(gl);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
    gl.useProgram(prevProgram);
    gl.activeTexture(gl.TEXTURE0);

    gl.deleteFramebuffer(target.fbo);
    target.fbo = null;
    return target.tex;
  };

  Sim.prototype.applyPreset = function (preset) {
    if (!preset) return;
    var app = AETHER.App;
    var reduced = !!(app && app.reducedMotion);
    if (preset.spring !== undefined) this.params.spring = preset.spring;
    if (preset.damping !== undefined) this.params.damping = preset.damping;
    if (preset.flow !== undefined) {
      this.params.flow = preset.flow * (reduced ? 0.25 : 1);
    }

    if (app && app.renderer) {
      if (preset.pointSize !== undefined) app.renderer.pointSize = preset.pointSize;
      if (preset.exposure !== undefined) app.renderer.exposure = preset.exposure;
      /* Per-form emission trim, default 1. Dense forms (text) lower it so
         overlapping additive sprites stay colored instead of clipping. */
      app.renderer.emission = preset.emission !== undefined ? preset.emission : 1;
    }
    if (app && app.camera) {
      if (preset.distance !== undefined || preset.fit) this.applyCameraFit(preset);
      app.camera.autoOrbitSpeed = reduced
        ? 0
        : preset.autoOrbit !== undefined
        ? preset.autoOrbit
        : 0.05;
      if (preset.faceCamera) {
        var turn = Math.PI * 2;
        app.camera.yawGoal = Math.round(app.camera.yawGoal / turn) * turn;
        app.camera.pitchGoal = 0.18;
      }
    }
  };

  /* Frame a form by its world-space extents. Portrait aspects need more
     distance to keep text (and any framed form) from clipping. */
  Sim.prototype.applyCameraFit = function (preset) {
    var app = AETHER.App;
    if (!app || !app.camera || !preset) return;
    var cam = app.camera;
    var distance = preset.distance !== undefined ? preset.distance : cam.homeDistance;
    if (preset.fit) {
      var tanHalf = Math.tan(cam.fov * 0.5);
      var aspect = Math.max(0.25, cam._aspect || 1);
      var fitHeight = preset.fit.height / Math.max(0.01, 2 * tanHalf);
      var fitWidth = preset.fit.width / Math.max(0.01, 2 * tanHalf * aspect);
      distance = Math.max(distance, fitHeight, fitWidth);
    }
    if (!cam.setDollyTarget(distance)) {
      cam.distanceGoal = clamp(distance, cam.minDistance, cam.maxDistance);
    }
  };

  Sim.prototype.morphTo = function (id, options) {
    options = options || {};
    var form = AETHER.Forms.get(id);
    if (!form) throw new Error("AETHER.Sim: unknown form \"" + id + "\"");

    var gl = this.gl;
    var oldA = this.targetA;
    var oldB = this.targetB;

    /* Snapshot the visible blend first. If both targets are the same
       texture this is still safe: it is only sampled, never rendered to. */
    var baked = oldA ? this._bakeTarget(oldA, oldB || oldA, this.mix) : null;
    var result = AETHER.Forms.generate(gl, id, this.size);
    var next = this._normalizeTarget(result);

    if (oldA) gl.deleteTexture(oldA);
    if (oldB && oldB !== oldA) gl.deleteTexture(oldB);

    this.targetA = baked || next;
    this.targetB = next;
    this.target = next;
    this.mix = 0;
    this.currentForm = id;
    this.morph = {
      start: nowSeconds(),
      duration: Math.max(0.2, options.duration || (id === "text" ? 3.4 : 2.2))
    };

    this.applyPreset(form.preset);
    return next;
  };

  Sim.prototype.setTargetForm = function (id) {
    return this.morphTo(id);
  };

  Sim.prototype.setSize = function (size) {
    size = size | 0;
    if (!size || size === this.size) return false;
    var gl = this.gl;
    var formId = this.currentForm || "galaxy";

    for (var i = 0; i < 2; i++) {
      this.pos[i].dispose();
      this.vel[i].dispose();
    }
    if (this.targetA) gl.deleteTexture(this.targetA);
    if (this.targetB && this.targetB !== this.targetA) gl.deleteTexture(this.targetB);
    this.targetA = null;
    this.targetB = null;
    this.target = null;

    this.size = size;
    this.count = size * size;
    this.read = 0;
    this._initTextures(formId);
    return true;
  };

  Sim.prototype.shockwave = function (center, time, strength) {
    this.shockCenter[0] = center[0];
    this.shockCenter[1] = center[1];
    this.shockCenter[2] = center[2];
    this.shockStart = time;
    if (strength !== undefined) this.shockStrength = strength;
  };

  Sim.prototype.setPointer = function (x, y, z, strength, swirl) {
    this.pointer.x = x;
    this.pointer.y = y;
    this.pointer.z = z;
    this.pointer.strength = strength;
    this.pointer.swirl = swirl || 0;
  };

  Sim.prototype.step = function (dt, time) {
    var gl = this.gl;
    this._lastTime = time;

    if (this.morph) {
      var t = clamp((nowSeconds() - this.morph.start) / this.morph.duration, 0, 1);
      this.mix = easeInOutCubic(t);
      if (t >= 1) {
        this.mix = 1;
        this.morph = null;
      }
    }

    var write = 1 - this.read;

    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.viewport(0, 0, this.size, this.size);
    AETHER.GL.bindQuad(gl);

    /* Pass 1: velocity. */
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.vel[write].fbo);
    gl.useProgram(this.velProgram);
    this.pos[this.read].attach(0);
    this.vel[this.read].attach(1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.targetA);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.targetB);
    gl.uniform1f(this.velU.uMix, this.mix);
    gl.uniform1f(this.velU.uTime, time);
    gl.uniform1f(this.velU.uDt, dt);
    gl.uniform1f(this.velU.uSpring, this.params.spring);
    gl.uniform1f(this.velU.uDamping, this.params.damping);
    gl.uniform1f(this.velU.uFlow, this.params.flow);
    gl.uniform3f(this.velU.uShockCenter, this.shockCenter[0], this.shockCenter[1], this.shockCenter[2]);
    gl.uniform1f(this.velU.uShockStart, this.shockStart);
    gl.uniform1f(this.velU.uShockStrength, this.shockStrength);
    gl.uniform3f(this.velU.uPointer, this.pointer.x, this.pointer.y, this.pointer.z);
    gl.uniform1f(this.velU.uPointerStrength, this.pointer.strength);
    gl.uniform1f(this.velU.uPointerSwirl, this.pointer.swirl);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    /* Pass 2: position (semi-implicit Euler). */
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pos[write].fbo);
    gl.useProgram(this.posProgram);
    this.pos[this.read].attach(0);
    this.vel[write].attach(1);
    gl.uniform1f(this.posU.uDt, dt);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(null);
    gl.activeTexture(gl.TEXTURE0);

    this.read = write;
    return this.pos[this.read].tex;
  };

  Object.defineProperty(Sim.prototype, "positionTexture", {
    get: function () {
      return this.pos[this.read].tex;
    }
  });

  Sim.prototype.dispose = function () {
    var gl = this.gl;
    for (var i = 0; i < 2; i++) {
      this.pos[i].dispose();
      this.vel[i].dispose();
    }
    if (this.targetA) gl.deleteTexture(this.targetA);
    if (this.targetB && this.targetB !== this.targetA) gl.deleteTexture(this.targetB);
    gl.deleteProgram(this.velProgram);
    gl.deleteProgram(this.posProgram);
    gl.deleteProgram(this.bakeProgram);
  };

  AETHER.Sim = Sim;
})();