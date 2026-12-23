/* AETHER.GL - WebGL2 helpers, feature detection, shared GLSL noise.
   Classic script. Attaches to window.AETHER. No imports. */
(function () {
  "use strict";

  var AETHER = (window.AETHER = window.AETHER || {});

  var GL = {};

  /* ------------------------------------------------------------------ */
  /* Shader compilation                                                  */
  /* ------------------------------------------------------------------ */

  function compileShader(gl, type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      var kind = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
      throw new Error("AETHER.GL: " + kind + " shader compile failed\n" + log + "\n--- source ---\n" + source);
    }
    return shader;
  }

  function linkProgram(gl, vsSource, fsSource) {
    var vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      var log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error("AETHER.GL: program link failed\n" + log);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return program;
  }

  /* Cache the named uniforms of a program once, at init time. */
  function uniformMap(gl, program, names) {
    var map = {};
    for (var i = 0; i < names.length; i++) {
      map[names[i]] = gl.getUniformLocation(program, names[i]);
    }
    return map;
  }

  /* ------------------------------------------------------------------ */
  /* Fullscreen triangle (gl_VertexID, no buffers)                       */
  /* ------------------------------------------------------------------ */

  var FULLSCREEN_VS = "#version 300 es\n" +
    "precision highp float;\n" +
    "out vec2 vUv;\n" +
    "void main() {\n" +
    "  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n" +
    "  vUv = p;\n" +
    "  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n" +
    "}\n";

  var COPY_FS = "#version 300 es\n" +
    "precision highp float;\n" +
    "precision highp sampler2D;\n" +
    "in vec2 vUv;\n" +
    "uniform sampler2D uTex;\n" +
    "out vec4 outColor;\n" +
    "void main() { outColor = texture(uTex, vUv); }\n";

  var quadCache = new WeakMap();

  function quad(gl) {
    var entry = quadCache.get(gl);
    if (!entry) {
      entry = {
        vao: gl.createVertexArray(),
        copyProgram: linkProgram(gl, FULLSCREEN_VS, COPY_FS),
        copyUniform: null
      };
      entry.copyUniform = gl.getUniformLocation(entry.copyProgram, "uTex");
      quadCache.set(gl, entry);
    }
    return entry;
  }

  function bindQuad(gl) {
    gl.bindVertexArray(quad(gl).vao);
  }

  function drawFullscreen(gl) {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* Blit a texture to a framebuffer (null framebuffer = screen). */
  function blit(gl, srcTex, dstFbo, width, height) {
    var entry = quad(gl);
    var prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    var prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    var prevViewport = gl.getParameter(gl.VIEWPORT);

    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo || null);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(entry.copyProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(entry.copyUniform, 0);
    gl.bindVertexArray(entry.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.useProgram(prevProgram);
    gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
  }

  /* ------------------------------------------------------------------ */
  /* Framebuffer objects                                                 */
  /* ------------------------------------------------------------------ */

  function createFBO(gl, width, height, options) {
    options = options || {};
    var internalFormat = options.internalFormat || gl.RGBA16F;
    var format = options.format || gl.RGBA;
    var type = options.type || gl.HALF_FLOAT;
    var filter = options.filter || gl.NEAREST;

    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, null);

    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

    var status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      throw new Error("AETHER.GL: framebuffer incomplete (0x" + status.toString(16) + ")");
    }

    return {
      tex: tex,
      fbo: fbo,
      width: width,
      height: height,
      attach: function (unit) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        return unit;
      },
      dispose: function () {
        gl.deleteTexture(tex);
        gl.deleteFramebuffer(fbo);
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Feature detection                                                   */
  /* ------------------------------------------------------------------ */

  function createContext(canvas, options) {
    options = options || {};
    var gl = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance",
        /* Same-tick snapshot capture does not need a preserved buffer, and
           leaving it on costs a full-frame copy every composited frame. */
        preserveDrawingBuffer: options.preserveDrawingBuffer === true
      });
    } catch (e) {
      gl = null;
    }
    return gl;
  }

  function testColorTarget(gl, internalFormat, type) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, gl.RGBA, type, null);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    var ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    return ok;
  }

  /*
   * supports(gl) -> caps object.
   * Verifies WebGL2 and float color targets. Particle state requires
   * RGBA32F: half-float positions quantize slow motion into visible steps.
   * HDR rendering uses RGBA16F. Never throws. caps.ok === false means the
   * app must show the fallback.
   */
  function supports(gl) {
    var caps = {
      ok: false,
      webgl2: false,
      extColorBufferFloat: false,
      extColorBufferHalfFloat: false,
      rgba32f: false,
      rgba16f: false,
      floatLinear: false,
      halfFloatLinear: false,
      sim: null,
      hdr: null,
      reason: ""
    };

    if (!gl) {
      caps.reason = "webgl2";
      return caps;
    }
    caps.webgl2 = true;

    caps.extColorBufferFloat = !!gl.getExtension("EXT_color_buffer_float");
    caps.extColorBufferHalfFloat = !!gl.getExtension("EXT_color_buffer_half_float");
    caps.floatLinear = !!gl.getExtension("OES_texture_float_linear");
    caps.halfFloatLinear = !!gl.getExtension("OES_texture_half_float_linear");

    if (!caps.extColorBufferFloat && !caps.extColorBufferHalfFloat) {
      caps.reason = "float-buffer";
      return caps;
    }

    if (caps.extColorBufferFloat) {
      caps.rgba32f = testColorTarget(gl, gl.RGBA32F, gl.FLOAT);
    }
    caps.rgba16f = testColorTarget(gl, gl.RGBA16F, gl.HALF_FLOAT);

    if (!caps.rgba32f) {
      caps.reason = "rgba32f";
      return caps;
    }
    if (!caps.rgba16f) {
      caps.reason = "float-buffer";
      return caps;
    }

    caps.sim = { internalFormat: gl.RGBA32F, type: gl.FLOAT };
    /* Linear filtering of RGBA16F is core in WebGL2.
       OES_texture_half_float_linear is a WebGL1 extension and is null here;
       halfFloatLinear is kept for diagnostics only. */
    caps.hdr = {
      internalFormat: gl.RGBA16F,
      type: gl.HALF_FLOAT,
      filter: gl.LINEAR
    };
    caps.ok = true;
    return caps;
  }

  /* ------------------------------------------------------------------ */
  /* Shared GLSL: Ashima 3D simplex noise + curl noise                   */
  /* ------------------------------------------------------------------ */

  var noiseGLSL = [
    "/* Simplex noise (C) 2011 Ashima Arts (Ian McEwan), MIT License. */",
    "vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }",
    "vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }",
    "vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }",
    "vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }",
    "float snoise(vec3 v) {",
    "  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);",
    "  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);",
    "  vec3 i = floor(v + dot(v, C.yyy));",
    "  vec3 x0 = v - i + dot(i, C.xxx);",
    "  vec3 g = step(x0.yzx, x0.xyz);",
    "  vec3 l = 1.0 - g;",
    "  vec3 i1 = min(g.xyz, l.zxy);",
    "  vec3 i2 = max(g.xyz, l.zxy);",
    "  vec3 x1 = x0 - i1 + C.xxx;",
    "  vec3 x2 = x0 - i2 + C.yyy;",
    "  vec3 x3 = x0 - D.yyy;",
    "  i = mod289(i);",
    "  vec4 p = permute(permute(permute(",
    "      i.z + vec4(0.0, i1.z, i2.z, 1.0))",
    "      + i.y + vec4(0.0, i1.y, i2.y, 1.0))",
    "      + i.x + vec4(0.0, i1.x, i2.x, 1.0));",
    "  float n_ = 0.142857142857; // 1.0 / 7.0",
    "  vec3 ns = n_ * D.wyz - D.xzx;",
    "  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);",
    "  vec4 x_ = floor(j * ns.z);",
    "  vec4 y_ = floor(j - 7.0 * x_);",
    "  vec4 x = x_ * ns.x + ns.yyyy;",
    "  vec4 y = y_ * ns.x + ns.yyyy;",
    "  vec4 h = 1.0 - abs(x) - abs(y);",
    "  vec4 b0 = vec4(x.xy, y.xy);",
    "  vec4 b1 = vec4(x.zw, y.zw);",
    "  vec4 s0 = floor(b0) * 2.0 + 1.0;",
    "  vec4 s1 = floor(b1) * 2.0 + 1.0;",
    "  vec4 sh = -step(h, vec4(0.0));",
    "  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;",
    "  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;",
    "  vec3 p0 = vec3(a0.xy, h.x);",
    "  vec3 p1 = vec3(a0.zw, h.y);",
    "  vec3 p2 = vec3(a1.xy, h.z);",
    "  vec3 p3 = vec3(a1.zw, h.w);",
    "  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));",
    "  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;",
    "  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);",
    "  m = m * m;",
    "  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));",
    "}",
    "",
    "/* Divergence-free curl of a 3-component simplex potential.",
    "   Forward differences: 12 noise taps per evaluation. */",
    "vec3 aetherPotential(vec3 p) {",
    "  return vec3(",
    "    snoise(p),",
    "    snoise(p + vec3(19.1, 7.7, 3.4)),",
    "    snoise(p + vec3(-5.3, 13.7, 9.2))",
    "  );",
    "}",
    "vec3 curlNoise(vec3 p) {",
    "  const float e = 0.12;",
    "  vec3 p0 = aetherPotential(p);",
    "  vec3 dx = (aetherPotential(p + vec3(e, 0.0, 0.0)) - p0) / e;",
    "  vec3 dy = (aetherPotential(p + vec3(0.0, e, 0.0)) - p0) / e;",
    "  vec3 dz = (aetherPotential(p + vec3(0.0, 0.0, e)) - p0) / e;",
    "  vec3 c = vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x);",
    "  return c * inversesqrt(max(dot(c, c), 1e-8));",
    "}"
  ].join("\n");

  GL.compileShader = compileShader;
  GL.linkProgram = linkProgram;
  GL.uniformMap = uniformMap;
  GL.createFBO = createFBO;
  GL.createContext = createContext;
  GL.supports = supports;
  GL.bindQuad = bindQuad;
  GL.drawFullscreen = drawFullscreen;
  GL.blit = blit;
  GL.FULLSCREEN_VS = FULLSCREEN_VS;
  GL.noiseGLSL = noiseGLSL;

  AETHER.GL = GL;
})();