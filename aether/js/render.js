/* AETHER.Renderer - additive HDR particle renderer + cinematic post chain.
   Classic script. Attaches to window.AETHER.

   Pipeline:
     particles -> RGBA16F HDR target
       -> half-res bright-pass (soft threshold) -> separable 9-tap Gaussian
          blur ping-pong (N iterations)
       -> composite: additive bloom, exposure, ACES filmic tonemap,
          vignette, radial chromatic aberration, film grain, gamma -> screen

   Adaptive quality drives three settings on the renderer:
     caPixels (0 disables), grainAmount (0 disables), bloomIterations
     (0 bypasses every bloom pass). The composite shader branches on the
     same uniforms, so disabled effects cost nothing.

   Extension point: assign renderer.postChain = function (renderer,
   hdrTexture) { ... renderer.composite(hdrTexture); } on a Renderer
   instance to replace the built-in chain. */
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  /* Palettes are display-linear particle colors plus a tiny display-referred
     background tint. a = inner/mid, b = outer, c = hot core. */
  var Palettes = [
    {
      id: "nebula",
      name: "Nebula",
      a: [0.46, 0.30, 0.98],
      b: [0.20, 0.74, 1.0],
      c: [1.0, 0.44, 0.76],
      bg: [0.004, 0.003, 0.010]
    },
    {
      id: "ember",
      name: "Ember",
      a: [1.0, 0.40, 0.10],
      b: [0.82, 0.10, 0.07],
      c: [1.0, 0.84, 0.42],
      bg: [0.010, 0.003, 0.002]
    },
    {
      id: "glacier",
      name: "Glacier",
      a: [0.62, 0.84, 1.0],
      b: [0.88, 0.95, 1.0],
      c: [0.32, 0.56, 1.0],
      bg: [0.003, 0.005, 0.011]
    },
    {
      id: "aurora",
      name: "Aurora",
      a: [0.22, 0.98, 0.52],
      b: [0.08, 0.76, 0.72],
      c: [0.64, 0.38, 1.0],
      bg: [0.002, 0.008, 0.006]
    },
    {
      id: "solar",
      name: "Solar",
      a: [1.0, 0.70, 0.18],
      b: [1.0, 0.95, 0.78],
      c: [1.0, 0.46, 0.08],
      bg: [0.010, 0.006, 0.002]
    }
  ];

  var PARTICLE_VS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp int;\n" +
    "precision highp sampler2D;\n" +
    "uniform sampler2D uPos;\n" +
    "uniform int uTexSize;\n" +
    "uniform mat4 uProj;\n" +
    "uniform mat4 uView;\n" +
    "uniform float uPointScale;\n" +
    "uniform float uPointSize;\n" +
    "uniform float uTime;\n" +
    "uniform float uIntensity;\n" +
    "uniform float uMotion;\n" +
    "uniform vec3 uColorA;\n" +
    "uniform vec3 uColorB;\n" +
    "uniform vec3 uColorC;\n" +
    "out vec3 vColor;\n" +
    "void main() {\n" +
    "  ivec2 tc = ivec2(gl_VertexID % uTexSize, gl_VertexID / uTexSize);\n" +
    "  vec4 data = texelFetch(uPos, tc, 0);\n" +
    "  vec3 pos = data.xyz;\n" +
    "  float seed = data.w;\n" +
    "  vec4 mv = uView * vec4(pos, 1.0);\n" +
    "  gl_Position = uProj * mv;\n" +
    "  float depth = max(0.1, -mv.z);\n" +
    "  float size = uPointSize * mix(0.6, 1.4, seed);\n" +
    "  gl_PointSize = clamp(size * uPointScale / depth, 1.0, 14.0);\n" +
    "  float r = length(pos);\n" +
    "  float band = smoothstep(0.6, 9.0, r + (seed - 0.5) * 1.8);\n" +
    "  vec3 col = mix(uColorA, uColorB, band);\n" +
    "  float core = 1.0 - smoothstep(0.0, 2.6, r);\n" +
    "  col = mix(col, uColorC, core);\n" +
    "  col += uColorC * pow(core, 3.0) * 0.32;\n" +
    "  float twinkle = mix(1.0, 0.88 + 0.22 * sin(uTime * 1.7 + seed * 40.0), uMotion);\n" +
    "  vColor = col * twinkle * uIntensity;\n" +
    "}\n";

  var PARTICLE_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "in vec3 vColor;\n" +
    "out vec4 fragColor;\n" +
    "void main() {\n" +
    "  vec2 d = gl_PointCoord - vec2(0.5);\n" +
    "  float r2 = dot(d, d) * 4.0;\n" +
    "  if (r2 > 1.0) discard;\n" +
    "  float edge = exp(-3.4);\n" +
    "  float a = max(0.0, (exp(-r2 * 3.4) - edge) / (1.0 - edge));\n" +
    "  fragColor = vec4(vColor * a * 1.15, 1.0);\n" +
    "}\n";

  /* Soft-knee bright pass. Threshold ~1.0 in linear HDR; the knee keeps
     mid-bright detail from clipping the bloom into a flat white wash. */
  var BRIGHT_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp sampler2D;\n" +
    "in vec2 vUv;\n" +
    "uniform sampler2D uTex;\n" +
    "uniform float uThreshold;\n" +
    "uniform float uKnee;\n" +
    "out vec4 outColor;\n" +
    "void main() {\n" +
    "  vec3 c = max(texture(uTex, vUv).rgb, vec3(0.0));\n" +
    "  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));\n" +
    "  float soft = clamp(lum - uThreshold + uKnee, 0.0, 2.0 * uKnee);\n" +
    "  soft = soft * soft / max(4.0 * uKnee, 1e-4);\n" +
    "  float hard = max(lum - uThreshold, 0.0);\n" +
    "  float contribution = max(soft, hard) / max(lum, 1e-4);\n" +
    "  outColor = vec4(c * max(contribution, 0.0), 1.0);\n" +
    "}\n";

  /* 9-tap Gaussian, run once per axis per iteration. Weights sum to 1. */
  var BLUR_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp sampler2D;\n" +
    "in vec2 vUv;\n" +
    "uniform sampler2D uTex;\n" +
    "uniform vec2 uStep;\n" +
    "out vec4 outColor;\n" +
    "void main() {\n" +
    "  vec2 d1 = uStep;\n" +
    "  vec2 d2 = uStep * 2.0;\n" +
    "  vec2 d3 = uStep * 3.0;\n" +
    "  vec2 d4 = uStep * 4.0;\n" +
    "  vec3 c = texture(uTex, vUv).rgb * 0.2270270270;\n" +
    "  c += texture(uTex, vUv + d1).rgb * 0.1945945946;\n" +
    "  c += texture(uTex, vUv - d1).rgb * 0.1945945946;\n" +
    "  c += texture(uTex, vUv + d2).rgb * 0.1216216216;\n" +
    "  c += texture(uTex, vUv - d2).rgb * 0.1216216216;\n" +
    "  c += texture(uTex, vUv + d3).rgb * 0.0540540541;\n" +
    "  c += texture(uTex, vUv - d3).rgb * 0.0540540541;\n" +
    "  c += texture(uTex, vUv + d4).rgb * 0.0162162162;\n" +
    "  c += texture(uTex, vUv - d4).rgb * 0.0162162162;\n" +
    "  outColor = vec4(c, 1.0);\n" +
    "}\n";

  var COMPOSITE_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp sampler2D;\n" +
    "in vec2 vUv;\n" +
    "uniform sampler2D uScene;\n" +
    "uniform sampler2D uBloom;\n" +
    "uniform float uExposure;\n" +
    "uniform float uBloomStrength;\n" +
    "uniform float uCaPixels;\n" +
    "uniform vec2 uResolution;\n" +
    "uniform float uVignette;\n" +
    "uniform float uGrain;\n" +
    "uniform float uTime;\n" +
    "uniform vec3 uBg;\n" +
    "out vec4 outColor;\n" +
    "vec3 acesFilmic(vec3 x) {\n" +
    "  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);\n" +
    "}\n" +
    "float hash12(vec2 p) {\n" +
    "  vec3 p3 = fract(vec3(p.xyx) * 0.1031);\n" +
    "  p3 += dot(p3, p3.yzx + 33.33);\n" +
    "  return fract((p3.x + p3.y) * p3.z);\n" +
    "}\n" +
    "void main() {\n" +
    "  vec2 d = vUv - 0.5;\n" +
    "  float r2 = clamp(dot(d, d) * 2.0, 0.0, 1.0);\n" +
    "  vec3 hdr;\n" +
    "  if (uCaPixels > 0.01) {\n" +
    "    vec2 dir = d / max(length(d), 1e-5);\n" +
    "    vec2 offset = dir * ((uCaPixels * r2) / uResolution);\n" +
    "    hdr.r = texture(uScene, vUv + offset).r;\n" +
    "    hdr.g = texture(uScene, vUv).g;\n" +
    "    hdr.b = texture(uScene, vUv - offset).b;\n" +
    "  } else {\n" +
    "    hdr = texture(uScene, vUv).rgb;\n" +
    "  }\n" +
    "  if (uBloomStrength > 0.001) {\n" +
    "    hdr += texture(uBloom, vUv).rgb * uBloomStrength;\n" +
    "  }\n" +
    "  hdr = max(hdr, vec3(0.0));\n" +
    "  vec3 col = acesFilmic(hdr * uExposure);\n" +
    "  float vig = 1.0 - uVignette * smoothstep(0.12, 1.0, r2);\n" +
    "  col *= vig;\n" +
    "  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));\n" +
    "  col += uBg;\n" +
    "  if (uGrain > 0.0001) {\n" +
    "    float g = hash12(gl_FragCoord.xy + vec2(uTime * 113.0, uTime * 57.0));\n" +
    "    col += (g - 0.5) * uGrain;\n" +
    "  }\n" +
    "  outColor = vec4(col, 1.0);\n" +
    "}\n";

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerp3(out, a, b, t) {
    out[0] = lerp(a[0], b[0], t);
    out[1] = lerp(a[1], b[1], t);
    out[2] = lerp(a[2], b[2], t);
    return out;
  }

  function createHdrTarget(gl, width, height) {
    var caps = AETHER.caps;
    return AETHER.GL.createFBO(gl, width, height, {
      internalFormat: caps.hdr.internalFormat,
      format: gl.RGBA,
      type: caps.hdr.type,
      filter: caps.hdr.filter
    });
  }

  function Renderer(gl) {
    this.gl = gl;
    this.width = 1;
    this.height = 1;
    this.hdr = null;
    this.bloomA = null;
    this.bloomB = null;
    this._bloomActive = false;
    this._time = 0;

    this.exposure = 1.15;
    this.pointSize = 0.085;
    this.bloomStrength = 0.7;
    this.bloomThreshold = 1.0;
    this.bloomKnee = 0.5;
    this.bloomIterations = 2;
    this.caPixels = 2.5;
    this.grainAmount = 0.015;
    this.vignette = 0.28;
    this.postChain = null;
    this.reducedMotion = false;
    /* Count-normalized emission: 512^2 is the reference exposure. Q and
       any future count changes therefore do not blow out the frame.
       emission is a per-form trim on top of that normalization (dense
       typography needs less gain than a sparse galaxy). */
    this.referenceCount = 262144;
    this.emission = 1;

    this.colorA = new Float32Array(3);
    this.colorB = new Float32Array(3);
    this.colorC = new Float32Array(3);
    this.bg = new Float32Array(3);
    this.paletteIndex = 0;
    this.paletteAnim = null;
    this._applyPalette(0);

    this.particleProgram = AETHER.GL.linkProgram(gl, PARTICLE_VS, PARTICLE_FS);
    this.brightProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, BRIGHT_FS);
    this.blurProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, BLUR_FS);
    this.compositeProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, COMPOSITE_FS);

    this.particleU = AETHER.GL.uniformMap(gl, this.particleProgram, [
      "uPos", "uTexSize", "uProj", "uView", "uPointScale", "uPointSize",
      "uTime", "uIntensity", "uMotion", "uColorA", "uColorB", "uColorC"
    ]);
    this.brightU = AETHER.GL.uniformMap(gl, this.brightProgram, [
      "uTex", "uThreshold", "uKnee"
    ]);
    this.blurU = AETHER.GL.uniformMap(gl, this.blurProgram, ["uTex", "uStep"]);
    this.compositeU = AETHER.GL.uniformMap(gl, this.compositeProgram, [
      "uScene", "uBloom", "uExposure", "uBloomStrength", "uCaPixels",
      "uResolution", "uVignette", "uGrain", "uTime", "uBg"
    ]);

    this.vao = gl.createVertexArray();

    gl.useProgram(this.particleProgram);
    gl.uniform1i(this.particleU.uPos, 0);
    gl.useProgram(this.brightProgram);
    gl.uniform1i(this.brightU.uTex, 0);
    gl.useProgram(this.blurProgram);
    gl.uniform1i(this.blurU.uTex, 0);
    gl.useProgram(this.compositeProgram);
    gl.uniform1i(this.compositeU.uScene, 0);
    gl.uniform1i(this.compositeU.uBloom, 1);
    gl.useProgram(null);
  }

  Renderer.prototype._applyPalette = function (index) {
    var p = AETHER.Palettes[index] || AETHER.Palettes[0];
    this.colorA.set(p.a);
    this.colorB.set(p.b);
    this.colorC.set(p.c);
    this.bg.set(p.bg);
    this.paletteIndex = index;
    this.paletteAnim = null;
  };

  Renderer.prototype.setPalette = function (index, time, duration) {
    var count = AETHER.Palettes.length;
    index = ((index % count) + count) % count;
    if (this.paletteAnim && this.paletteAnim.to === index) return;
    if (!this.paletteAnim && index === this.paletteIndex) return;

    this.paletteAnim = {
      fromA: Array.prototype.slice.call(this.colorA),
      fromB: Array.prototype.slice.call(this.colorB),
      fromC: Array.prototype.slice.call(this.colorC),
      fromBg: Array.prototype.slice.call(this.bg),
      to: index,
      start: time || 0,
      duration: duration || 0.6
    };
    this.paletteIndex = index;
  };

  Renderer.prototype.cyclePalette = function (time) {
    this.setPalette(this.paletteIndex + 1, time, 0.6);
    return AETHER.Palettes[this.paletteIndex];
  };

  Renderer.prototype.updatePalette = function (time) {
    var anim = this.paletteAnim;
    if (!anim) return;
    var t = (time - anim.start) / anim.duration;
    if (!(t >= 0)) t = 0;
    if (t > 1) t = 1;
    var e = t * t * (3 - 2 * t);
    var p = AETHER.Palettes[anim.to];
    lerp3(this.colorA, anim.fromA, p.a, e);
    lerp3(this.colorB, anim.fromB, p.b, e);
    lerp3(this.colorC, anim.fromC, p.c, e);
    lerp3(this.bg, anim.fromBg, p.bg, e);
    if (t >= 1) {
      this.colorA.set(p.a);
      this.colorB.set(p.b);
      this.colorC.set(p.c);
      this.bg.set(p.bg);
      this.paletteAnim = null;
    }
  };

  Renderer.prototype.resize = function (width, height) {
    width = Math.max(1, width | 0);
    height = Math.max(1, height | 0);
    if (this.hdr && this.width === width && this.height === height && this.bloomA && this.bloomB) {
      return;
    }
    this.width = width;
    this.height = height;

    if (this.hdr) this.hdr.dispose();
    if (this.bloomA) this.bloomA.dispose();
    if (this.bloomB) this.bloomB.dispose();

    this.hdr = createHdrTarget(this.gl, width, height);
    this.bloomA = createHdrTarget(this.gl, Math.max(1, width >> 1), Math.max(1, height >> 1));
    this.bloomB = createHdrTarget(this.gl, Math.max(1, width >> 1), Math.max(1, height >> 1));
    this._bloomActive = false;
  };

  Renderer.prototype.setColors = function (core, mid, edge) {
    if (core) this.colorC.set(core);
    if (mid) this.colorB.set(mid);
    if (edge) this.colorA.set(edge);
  };

  Renderer.prototype.renderParticles = function (camera, sim, time) {
    var gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.particleProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sim.positionTexture);
    gl.uniform1i(this.particleU.uTexSize, sim.size);
    gl.uniformMatrix4fv(this.particleU.uProj, false, camera.proj);
    gl.uniformMatrix4fv(this.particleU.uView, false, camera.view);
    gl.uniform1f(this.particleU.uPointScale, this.height / (2 * Math.tan(camera.fov / 2)));
    gl.uniform1f(this.particleU.uPointSize, this.pointSize);
    gl.uniform1f(this.particleU.uTime, time);
    var intensity = Math.min(
      4,
      Math.max(0.25, this.referenceCount / Math.max(1, sim.count))
    );
    intensity *= this.emission;
    gl.uniform1f(this.particleU.uIntensity, intensity);
    gl.uniform1f(this.particleU.uMotion, this.reducedMotion ? 0 : 1);
    gl.uniform3fv(this.particleU.uColorA, this.colorA);
    gl.uniform3fv(this.particleU.uColorB, this.colorB);
    gl.uniform3fv(this.particleU.uColorC, this.colorC);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.POINTS, 0, sim.count);
    gl.bindVertexArray(null);

    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  /* Bright-pass + separable blur ping-pong at half resolution. When
     adaptive quality sets bloomIterations to 0 this whole path is skipped. */
  Renderer.prototype.renderPostChain = function () {
    var gl = this.gl;
    var iterations = this.bloomIterations | 0;
    var useBloom = iterations > 0 && this.bloomStrength > 0.001 && this.bloomA && this.bloomB;

    if (useBloom) {
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      AETHER.GL.bindQuad(gl);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomA.fbo);
      gl.viewport(0, 0, this.bloomA.width, this.bloomA.height);
      gl.useProgram(this.brightProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.hdr.tex);
      gl.uniform1f(this.brightU.uThreshold, this.bloomThreshold);
      gl.uniform1f(this.brightU.uKnee, this.bloomKnee);
      AETHER.GL.drawFullscreen(gl);

      gl.useProgram(this.blurProgram);
      for (var i = 0; i < iterations; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomB.fbo);
        gl.viewport(0, 0, this.bloomB.width, this.bloomB.height);
        gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
        gl.uniform2f(this.blurU.uStep, 1 / this.bloomA.width, 0);
        AETHER.GL.drawFullscreen(gl);

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomA.fbo);
        gl.viewport(0, 0, this.bloomA.width, this.bloomA.height);
        gl.bindTexture(gl.TEXTURE_2D, this.bloomB.tex);
        gl.uniform2f(this.blurU.uStep, 0, 1 / this.bloomB.height);
        AETHER.GL.drawFullscreen(gl);
      }

      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(null);
      this._bloomActive = true;
    } else {
      this._bloomActive = false;
    }

    this.composite(this.hdr.tex);
  };

  Renderer.prototype.composite = function (tex) {
    var gl = this.gl;
    var bloomOn = !!(this._bloomActive && this.bloomA);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.compositeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bloomOn ? this.bloomA.tex : tex);
    gl.uniform1f(this.compositeU.uExposure, this.exposure);
    gl.uniform1f(this.compositeU.uBloomStrength, bloomOn ? this.bloomStrength : 0);
    gl.uniform1f(this.compositeU.uCaPixels, this.caPixels);
    gl.uniform2f(this.compositeU.uResolution, this.width, this.height);
    gl.uniform1f(this.compositeU.uVignette, this.vignette);
    gl.uniform1f(this.compositeU.uGrain, this.reducedMotion ? 0 : this.grainAmount);
    gl.uniform1f(this.compositeU.uTime, this._time);
    gl.uniform3fv(this.compositeU.uBg, this.bg);
    AETHER.GL.bindQuad(gl);
    AETHER.GL.drawFullscreen(gl);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.activeTexture(gl.TEXTURE0);
  };

  Renderer.prototype.render = function (camera, sim, time) {
    if (!this.hdr) return;
    this._time = time;
    this.updatePalette(performance.now() / 1000);
    this.renderParticles(camera, sim, time);
    if (this.postChain) {
      this._bloomActive = false;
      this.postChain(this, this.hdr.tex);
    } else {
      this.renderPostChain();
    }
  };

  Renderer.prototype.dispose = function () {
    if (this.hdr) this.hdr.dispose();
    if (this.bloomA) this.bloomA.dispose();
    if (this.bloomB) this.bloomB.dispose();
    this.gl.deleteProgram(this.particleProgram);
    this.gl.deleteProgram(this.brightProgram);
    this.gl.deleteProgram(this.blurProgram);
    this.gl.deleteProgram(this.compositeProgram);
    this.gl.deleteVertexArray(this.vao);
  };

  AETHER.Palettes = Palettes;
  AETHER.Renderer = Renderer;
})();