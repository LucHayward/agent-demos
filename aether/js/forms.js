/* AETHER.Forms - registry of mathematical particle forms.
   Classic script. Attaches to window.AETHER.

   Registry contract:
     AETHER.Forms.register({
       id: "galaxy",
       name: "Spiral Galaxy",
       preset: { spring, damping, flow, pointSize, exposure, emission, distance },
       generate: function (gl, size) { ... }
     });

   generate(gl, size) returns the particle target as one of:
     - WebGLTexture (GPU path, RGBA float, size x size), or
     - Float32Array of length size*size*4 (CPU path, xyz+seed per texel).
   The simulation uploads/normalizes whichever it receives.

   All analytic forms share one generation shader selected by uForm.
   Text uses the CPU canvas-rasterization path. */
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  var Forms = {
    registry: Object.create(null),
    order: [],
    text: "AETHER",
    register: function (form) {
      if (!form || !form.id || typeof form.generate !== "function") {
        throw new Error("AETHER.Forms: a form needs {id, name, generate(gl, size)}");
      }
      if (!this.registry[form.id]) this.order.push(form.id);
      this.registry[form.id] = form;
      return form;
    },
    get: function (id) {
      return this.registry[id] || null;
    },
    list: function () {
      var out = [];
      for (var i = 0; i < this.order.length; i++) out.push(this.registry[this.order[i]]);
      return out;
    },
    generate: function (gl, id, size) {
      var form = this.get(id);
      if (!form) throw new Error("AETHER.Forms: unknown form \"" + id + "\"");
      return form.generate(gl, size);
    },
    setText: function (text) {
      this.text = String(text === undefined || text === null ? "" : text);
      return this.text;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Shared GPU form-generation shader                                   */
  /* ------------------------------------------------------------------ */

  var FORM_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp int;\n" +
    "out vec4 outColor;\n" +
    "uniform int uForm;\n" +
    "uniform float uSeed;\n" +
    "uniform float uSize;\n" +
    "uniform float uRadius;\n" +
    "const float TAU = 6.28318530718;\n" +
    "const float PI = 3.14159265359;\n" +
    "\n" +
    "float hash12(vec2 p) {\n" +
    "  vec3 p3 = fract(vec3(p.xyx) * 0.1031);\n" +
    "  p3 += dot(p3, p3.yzx + 33.33 + uSeed * 0.017);\n" +
    "  return fract((p3.x + p3.y) * p3.z);\n" +
    "}\n" +
    "\n" +
    AETHER.GL.noiseGLSL + "\n" +
    "\n" +
    "vec3 formGalaxy(vec2 pid, float h1, float h2, float h3, float h4, float h5, float h6, float h7, float h8) {\n" +
    "  vec3 pos;\n" +
    "  if (h1 < 0.14) {\n" +
    "    float r = pow(h2, 2.1) * 1.45;\n" +
    "    float z = h3 * 2.0 - 1.0;\n" +
    "    float a = h4 * TAU;\n" +
    "    float k = sqrt(max(0.0, 1.0 - z * z));\n" +
    "    pos = vec3(cos(a) * k, z * 0.82, sin(a) * k) * r;\n" +
    "  } else {\n" +
    "    float armCount = 5.0;\n" +
    "    float r = 0.3 + pow(h2, 1.55) * uRadius;\n" +
    "    float arm = floor(h3 * armCount);\n" +
    "    float armAngle = arm * (TAU / armCount);\n" +
    "    float spiral = 2.45 * log(r * 0.55 + 0.35);\n" +
    "    float spread = (h4 - 0.5) * (0.24 + r * 0.075);\n" +
    "    float haze = step(0.86, h8);\n" +
    "    float armTheta = armAngle + spiral + spread;\n" +
    "    float hazeTheta = h4 * TAU + r * 0.35;\n" +
    "    float theta = mix(armTheta, hazeTheta, haze * 0.8);\n" +
    "    float rr = r + (h6 - 0.5) * 0.5;\n" +
    "    float sigma = 0.05 + 0.42 * exp(-r * 0.55);\n" +
    "    float gauss = sqrt(-2.0 * log(max(h7, 1e-5))) * cos(TAU * h5);\n" +
    "    float y = gauss * sigma;\n" +
    "    y += sin(theta * 2.0 + r * 0.6) * 0.05 * smoothstep(2.0, 7.0, r);\n" +
    "    pos = vec3(cos(theta) * rr, y, sin(theta) * rr);\n" +
    "  }\n" +
    "  return pos;\n" +
    "}\n" +
    "\n" +
    "vec3 formTorusKnot(float h1, float h2, float h3) {\n" +
    "  float t = h1 * TAU;\n" +
    "  float p = 2.0;\n" +
    "  float q = 3.0;\n" +
    "  float r = 2.0 + cos(q * t);\n" +
    "  vec3 center = vec3(r * cos(p * t), r * sin(p * t), sin(q * t)) * 1.55;\n" +
    "  float t2 = t + 0.012;\n" +
    "  float r2 = 2.0 + cos(q * t2);\n" +
    "  vec3 next = vec3(r2 * cos(p * t2), r2 * sin(p * t2), sin(q * t2)) * 1.55;\n" +
    "  vec3 tangent = normalize(next - center + vec3(1e-6));\n" +
    "  vec3 ref = abs(tangent.y) < 0.94 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);\n" +
    "  vec3 normal = normalize(cross(tangent, ref));\n" +
    "  vec3 binormal = normalize(cross(tangent, normal));\n" +
    "  float a = h2 * TAU;\n" +
    "  float tube = 0.46 * sqrt(h3);\n" +
    "  return center + (normal * cos(a) + binormal * sin(a)) * tube;\n" +
    "}\n" +
    "\n" +
    "vec3 formLorenz(float h1, float h2, float h3) {\n" +
    "  vec3 p = vec3((h1 - 0.5) * 18.0, (h2 - 0.5) * 18.0, 4.0 + h3 * 28.0);\n" +
    "  const float dt = 0.0065;\n" +
    "  for (int i = 0; i < 80; i++) {\n" +
    "    vec3 d = vec3(10.0 * (p.y - p.x), p.x * (28.0 - p.z) - p.y, p.x * p.y - 2.6666667 * p.z);\n" +
    "    p += d * dt;\n" +
    "  }\n" +
    "  return vec3(p.x, p.z - 26.0, p.y) * 0.30;\n" +
    "}\n" +
    "\n" +
    "vec3 formHelix(float h1, float h2, float h3, float h4, float h5, float h6, float h7) {\n" +
    "  float t = h1;\n" +
    "  float y = (t - 0.5) * 10.5;\n" +
    "  float angle = t * TAU * 3.0;\n" +
    "  float radius = 2.35;\n" +
    "  if (h3 < 0.30) {\n" +
    "    /* Quantize rung height and angle so the rungs read as discrete\n" +
    "       steps instead of a continuous ribbon. */\n" +
    "    float rungCount = 26.0;\n" +
    "    float rt = (floor(h1 * rungCount) + 0.5) / rungCount;\n" +
    "    float ry = (rt - 0.5) * 10.5;\n" +
    "    float ra = rt * TAU * 3.0;\n" +
    "    vec3 p1 = vec3(cos(ra) * radius, ry, sin(ra) * radius);\n" +
    "    vec3 p2 = vec3(cos(ra + PI) * radius, ry, sin(ra + PI) * radius);\n" +
    "    vec3 rung = mix(p1, p2, h4);\n" +
    "    rung += (vec3(h5, h6, h7) - 0.5) * 0.14;\n" +
    "    return rung;\n" +
    "  }\n" +
    "  float strand = step(0.5, h2) * PI;\n" +
    "  float rr = radius + (h4 - 0.5) * 0.3;\n" +
    "  return vec3(cos(angle + strand) * rr, y + (h5 - 0.5) * 0.22, sin(angle + strand) * rr);\n" +
    "}\n" +
    "\n" +
    "vec3 formOrb(vec2 pid, float h1, float h2, float h3, float h4, float h5, float h6, float h7) {\n" +
    "  float count = max(1.0, uSize * uSize);\n" +
    "  float index = pid.y * uSize + pid.x;\n" +
    "  float phi = acos(clamp(1.0 - 2.0 * (index + 0.5) / count, -1.0, 1.0));\n" +
    "  /* Fibonacci spiral with bounded angle (no huge-radian precision loss). */\n" +
    "  float theta = sqrt(count * PI) * phi;\n" +
    "  float sy = sin(phi);\n" +
    "  vec3 dir = vec3(cos(theta) * sy, cos(phi), sin(theta) * sy);\n" +
    "  float n = snoise(dir * 2.35 + vec3(uSeed * 0.11));\n" +
    "  vec3 shell = dir * (4.25 + n * 0.5);\n" +
    "  vec3 innerDir = normalize(dir + (vec3(h3, h4, h5) - 0.5) * 0.95 + vec3(1e-5));\n" +
    "  vec3 inner = innerDir * (0.7 + 2.7 * pow(h6, 1.35));\n" +
    "  float shellMix = smoothstep(0.16, 0.58, h2);\n" +
    "  vec3 pos = mix(inner, shell, shellMix);\n" +
    "  if (h1 > 0.88) {\n" +
    "    pos = dir * (0.25 + 0.85 * h7);\n" +
    "  }\n" +
    "  return pos;\n" +
    "}\n" +
    "\n" +
    "vec3 formBlackHole(float h1, float h2, float h3, float h4, float h5, float h6) {\n" +
    "  vec3 p;\n" +
    "  if (h1 < 0.86) {\n" +
    "    float r = 1.25 + pow(h2, 1.6) * 8.8;\n" +
    "    float arm = floor(h3 * 3.0);\n" +
    "    float spiral = 3.3 * log(r * 0.5 + 0.4);\n" +
    "    float theta = arm * (TAU / 3.0) + spiral + (h4 - 0.5) * (0.26 + 0.055 * r);\n" +
    "    float thickness = 0.045 + 0.3 * exp(-r * 0.34);\n" +
    "    float y = (h5 + h6 - 1.0) * thickness;\n" +
    "    p = vec3(cos(theta) * r, y, sin(theta) * r);\n" +
    "  } else {\n" +
    "    float direction = h2 < 0.5 ? -1.0 : 1.0;\n" +
    "    float len = 1.4 + pow(h3, 1.25) * 5.2;\n" +
    "    float spread = 0.1 + len * 0.035;\n" +
    "    p = vec3((h4 - 0.5) * spread, direction * len, (h5 - 0.5) * spread);\n" +
    "  }\n" +
    "  float c = cos(0.48);\n" +
    "  float s = sin(0.48);\n" +
    "  return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);\n" +
    "}\n" +
    "\n" +
    "void main() {\n" +
    "  vec2 pid = floor(gl_FragCoord.xy);\n" +
    "  float h1 = hash12(pid + vec2(0.0, 0.0));\n" +
    "  float h2 = hash12(pid + vec2(17.0, 9.0));\n" +
    "  float h3 = hash12(pid + vec2(41.0, 23.0));\n" +
    "  float h4 = hash12(pid + vec2(73.0, 5.0));\n" +
    "  float h5 = hash12(pid + vec2(109.0, 31.0));\n" +
    "  float h6 = hash12(pid + vec2(151.0, 47.0));\n" +
    "  float h7 = hash12(pid + vec2(197.0, 61.0));\n" +
    "  float h8 = hash12(pid + vec2(233.0, 97.0));\n" +
    "  float seed = hash12(pid + vec2(251.0, 83.0));\n" +
    "  vec3 pos = vec3(0.0);\n" +
    "  if (uForm == 0) {\n" +
    "    pos = formGalaxy(pid, h1, h2, h3, h4, h5, h6, h7, h8);\n" +
    "  } else if (uForm == 1) {\n" +
    "    pos = formTorusKnot(h1, h2, h3);\n" +
    "  } else if (uForm == 2) {\n" +
    "    pos = formLorenz(h1, h2, h3);\n" +
    "  } else if (uForm == 3) {\n" +
    "    pos = formHelix(h1, h2, h3, h4, h5, h6, h7);\n" +
    "  } else if (uForm == 4) {\n" +
    "    pos = formOrb(pid, h1, h2, h3, h4, h5, h6, h7);\n" +
    "  } else {\n" +
    "    pos = formBlackHole(h1, h2, h3, h4, h5, h6);\n" +
    "  }\n" +
    "  outColor = vec4(pos, seed);\n" +
    "}\n";

  var formProgram = null;
  var formUniforms = null;

  function generateGPUForm(gl, size, formIndex, seedValue) {
    if (!formProgram) {
      formProgram = AETHER.GL.linkProgram(gl, AETHER.GL.FULLSCREEN_VS, FORM_FS);
      formUniforms = AETHER.GL.uniformMap(gl, formProgram, ["uForm", "uSeed", "uSize", "uRadius"]);
    }

    var caps = AETHER.caps;
    var simFormat = caps && caps.sim ? caps.sim : { internalFormat: gl.RGBA32F, type: gl.FLOAT };

    var prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    var prevViewport = gl.getParameter(gl.VIEWPORT);
    var prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);

    var target = AETHER.GL.createFBO(gl, size, size, {
      internalFormat: simFormat.internalFormat,
      format: gl.RGBA,
      type: simFormat.type,
      filter: gl.NEAREST
    });

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(formProgram);
    gl.uniform1i(formUniforms.uForm, formIndex);
    gl.uniform1f(formUniforms.uSeed, seedValue);
    gl.uniform1f(formUniforms.uSize, size);
    gl.uniform1f(formUniforms.uRadius, 7.0);
    AETHER.GL.bindQuad(gl);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
    gl.useProgram(prevProgram);

    /* Keep the texture, release only the framebuffer. */
    gl.deleteFramebuffer(target.fbo);
    target.fbo = null;
    return target.tex;
  }

  /* ------------------------------------------------------------------ */
  /* CPU text rasterization -> sampled target array                      */
  /* ------------------------------------------------------------------ */

  var textCanvas = null;
  var textCtx = null;

  function hashString(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function normalizedText() {
    var chars = Array.from(Forms.text || "");
    var text = chars.slice(0, 24).join("").trim();
    return text;
  }

  function fillEmptyRing(data, count, rand) {
    for (var i = 0; i < count; i++) {
      var a = rand() * Math.PI * 2;
      var r = 3.1 + (rand() - 0.5) * 0.22;
      data[i * 4] = Math.cos(a) * r;
      data[i * 4 + 1] = (rand() - 0.5) * 0.22;
      data[i * 4 + 2] = Math.sin(a) * r;
      data[i * 4 + 3] = rand();
    }
  }

  function generateText(gl, size) {
    var count = size * size;
    var data = new Float32Array(count * 4);
    var text = normalizedText();
    var rand = mulberry32(hashString(text + ":" + size));

    if (!text) {
      fillEmptyRing(data, count, rand);
      return data;
    }

    if (!textCanvas) {
      textCanvas = document.createElement("canvas");
      textCanvas.width = 1024;
      textCanvas.height = 256;
      textCtx = textCanvas.getContext("2d", { willReadFrequently: true });
    }

    var W = textCanvas.width;
    var H = textCanvas.height;
    var ctx = textCtx;
    if (!ctx) {
      fillEmptyRing(data, count, rand);
      return data;
    }
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    var fontSize = 172;
    var fontStack = '"Helvetica Neue", Arial, sans-serif';
    ctx.font = "600 " + fontSize + "px " + fontStack;
    while (fontSize > 42 && ctx.measureText(text).width > W - 80) {
      fontSize -= 8;
      ctx.font = "600 " + fontSize + "px " + fontStack;
    }
    ctx.fillText(text, W / 2, H / 2 + fontSize * 0.04);

    var pixels = ctx.getImageData(0, 0, W, H).data;
    var lit = [];
    var minX = W;
    var minY = H;
    var maxX = -1;
    var maxY = -1;
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        if (pixels[(y * W + x) * 4 + 3] > 120) {
          lit.push(y * W + x);
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (!lit.length) {
      fillEmptyRing(data, count, rand);
      return data;
    }

    var bw = Math.max(1, maxX - minX + 1);
    var bh = Math.max(1, maxY - minY + 1);
    var scale = Math.min(14.5 / bw, 7.2 / bh);
    var cx = (minX + maxX) * 0.5;
    var cy = (minY + maxY) * 0.5;

    for (var i = 0; i < count; i++) {
      var pick = lit[(rand() * lit.length) | 0];
      var px = pick % W;
      var py = (pick / W) | 0;
      var jitterX = (rand() - 0.5) * 1.1;
      var jitterY = (rand() - 0.5) * 1.1;
      data[i * 4] = (px - cx + jitterX) * scale;
      data[i * 4 + 1] = -(py - cy + jitterY) * scale;
      data[i * 4 + 2] = (rand() - 0.5) * 0.42;
      data[i * 4 + 3] = rand();
    }
    return data;
  }

  /* ------------------------------------------------------------------ */
  /* Registry                                                            */
  /* ------------------------------------------------------------------ */

  Forms.register({
    id: "galaxy",
    name: "Spiral Galaxy",
    preset: { spring: 2.6, damping: 2.8, flow: 0.9, pointSize: 0.085, exposure: 1.15, distance: 12.5 },
    generate: function (gl, size) {
      return generateGPUForm(gl, size, 0, 1.0);
    }
  });

  Forms.register({
    id: "torusKnot",
    name: "Torus Knot",
    preset: { spring: 3.0, damping: 3.0, flow: 0.55, pointSize: 0.08, exposure: 1.12, distance: 11.0 },
    generate: function (gl, size) {
      return generateGPUForm(gl, size, 1, 2.3);
    }
  });

  Forms.register({
    id: "lorenz",
    name: "Lorenz Attractor",
    preset: { spring: 2.7, damping: 2.7, flow: 0.45, pointSize: 0.075, exposure: 1.15, distance: 15.5, fit: { width: 13.5, height: 14.5 } },
    generate: function (gl, size) {
      return generateGPUForm(gl, size, 2, 4.7);
    }
  });

  Forms.register({
    id: "helix",
    name: "Double Helix",
    preset: { spring: 3.2, damping: 3.0, flow: 0.42, pointSize: 0.08, exposure: 1.15, distance: 12.5 },
    generate: function (gl, size) {
      return generateGPUForm(gl, size, 3, 7.1);
    }
  });

  Forms.register({
    id: "orb",
    name: "Luminous Orb",
    preset: { spring: 2.6, damping: 2.9, flow: 0.72, pointSize: 0.085, exposure: 1.16, distance: 11.0 },
    generate: function (gl, size) {
      return generateGPUForm(gl, size, 4, 11.3);
    }
  });

  Forms.register({
    id: "text",
    name: "Particle Text",
    preset: { spring: 4.0, damping: 3.5, flow: 0.16, pointSize: 0.068, exposure: 1.2, emission: 0.55, distance: 12.5, autoOrbit: 0, faceCamera: true, fit: { width: 15.4, height: 8.0 } },
    generate: function (gl, size) {
      return generateText(gl, size);
    }
  });

  Forms.register({
    id: "blackhole",
    name: "Black Hole",
    preset: { spring: 3.0, damping: 3.2, flow: 0.6, pointSize: 0.08, exposure: 1.22, distance: 15.0, fit: { width: 20.5, height: 13.0 } },
    generate: function (gl, size) {
      return generateGPUForm(gl, size, 5, 17.9);
    }
  });

  AETHER.Forms = Forms;
})();