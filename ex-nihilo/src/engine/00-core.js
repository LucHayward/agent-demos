/* ─────────────────────────────────────────────────────────────────────────────
   CORE — a small WebGL2 layer, maths, input. No libraries.
   Everything hangs off one object, E. Scenes only ever talk to E.
   ───────────────────────────────────────────────────────────────────────────── */
const QS = new URLSearchParams(location.search);
const E = {
  scenes: [], byId: Object.create(null), factories: [],
  glsl: Object.create(null),          // shader chunks for #include <name>
  programs: [],
  q: 2,                               // quality tier 0..3, set at boot
  frame: 0,
  dev: QS.has('dev'),
};

// An act, as its factory returns it. All of it may be left out but frame().
//   init()                 computes what the act starts from. It may be a generator that yields how far it is, 0..1.
//   soon, later            promises: for the rest of what the act needs, and for what it goes on computing after init().
//   resize(W, H)           makes what depends on the size of the picture.
//   enter({ part, free })  begins again: a part of the film, or, if free, a visit in which people may touch things.
//   frame(out, s)          draws one frame into out. s: t and dt, seconds in the act; dur, how long the act is, and u = t / dur; T, seconds in the film;
//                          part, free; W, H; q, the quality 0..3; frame, a counter; beat, bar and m, the music (kick, bass and so on, 0..1).
//   facts(s)               the numbers shown while it runs.  tests: see E.runTest.
//   controls, actions      its sliders, whose values are in `c`, and its buttons.  about: the text beside them.
//   tap(input), hand       a click on the picture, and whether it would do something here.  say(): the answer.  miss: the answer where there is nothing.
//   edited()               one of its shaders has been changed by hand.
//   post, res              how the picture is developed, over E.postDefaults, and its size as a share of the window's.
E.scene = (id, factory) => { E.factories.push([id, factory]); };

/* ── context ──────────────────────────────────────────────────────────────── */
E.initGL = canvas => {
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false,
    powerPreference: 'high-performance', preserveDrawingBuffer: E.dev,
  });
  if (!gl) throw new Error('This needs WebGL2, and the browser did not provide it.');
  E.canvas = canvas; E.gl = gl;
  E.ext = {
    cbf: gl.getExtension('EXT_color_buffer_float'),
    blend32: gl.getExtension('EXT_float_blend'),
    linear32: gl.getExtension('OES_texture_float_linear'),
    timer: gl.getExtension('EXT_disjoint_timer_query_webgl2'),
    parallel: gl.getExtension('KHR_parallel_shader_compile'),
    aniso: gl.getExtension('EXT_texture_filter_anisotropic'),
  };
  if (!E.ext.cbf) throw new Error('This needs float render targets (EXT_color_buffer_float).');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  E.gpuName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown GPU';
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  E.emptyVAO = gl.createVertexArray();

  const F = gl.FLOAT, H = gl.HALF_FLOAT, B = gl.UNSIGNED_BYTE, U = gl.UNSIGNED_INT;
  E.formats = {
    r8: [gl.R8, gl.RED, B], rg8: [gl.RG8, gl.RG, B], rgba8: [gl.RGBA8, gl.RGBA, B],
    r16f: [gl.R16F, gl.RED, H], rg16f: [gl.RG16F, gl.RG, H], rgba16f: [gl.RGBA16F, gl.RGBA, H],
    r32f: [gl.R32F, gl.RED, F], rg32f: [gl.RG32F, gl.RG, F], rgba32f: [gl.RGBA32F, gl.RGBA, F],
    r11f: [gl.R11F_G11F_B10F, gl.RGB, H],
    r32ui: [gl.R32UI, gl.RED_INTEGER, U], rg32ui: [gl.RG32UI, gl.RG_INTEGER, U], rgba32ui: [gl.RGBA32UI, gl.RGBA_INTEGER, U],
  };
  return gl;
};

/* ── textures ─────────────────────────────────────────────────────────────── */
class Tex {
  // { w, h, d?, layers?, fmt, filter: 'linear'|'nearest'|'mip', wrap: 'clamp'|'repeat'|'mirror', data?, aniso? }
  constructor(o) {
    const gl = E.gl;
    Object.assign(this, { fmt: 'rgba16f', filter: 'linear', wrap: 'clamp', d: 0, layers: 0 }, o);
    this.data = undefined;
    this.id = gl.createTexture();
    this.target = this.d ? gl.TEXTURE_3D : this.layers ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    const [internal] = E.formats[this.fmt];
    const T = this.target, depth = this.d || this.layers;
    this.levels = this.filter === 'mip' ? 1 + Math.floor(Math.log2(Math.max(this.w, this.h, this.d))) : 1;
    gl.bindTexture(T, this.id);
    if (depth) gl.texStorage3D(T, this.levels, internal, this.w, this.h, depth);
    else gl.texStorage2D(T, this.levels, internal, this.w, this.h);
    let f = this.filter;
    if (f !== 'nearest' && this.fmt.endsWith('32f') && !E.ext.linear32) f = 'nearest';
    if (this.fmt.endsWith('ui')) f = 'nearest';
    const wrap = { clamp: gl.CLAMP_TO_EDGE, repeat: gl.REPEAT, mirror: gl.MIRRORED_REPEAT }[this.wrap];
    gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, f === 'nearest' ? gl.NEAREST : f === 'mip' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, f === 'nearest' ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(T, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(T, gl.TEXTURE_WRAP_T, wrap);
    if (depth) gl.texParameteri(T, gl.TEXTURE_WRAP_R, this.layers ? gl.CLAMP_TO_EDGE : wrap);
    if (o.aniso && E.ext.aniso) gl.texParameterf(T, E.ext.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(o.aniso, 16));
    if (o.data) this.upload(o.data);
  }
  upload(data, { x = 0, y = 0, z = 0, w = this.w, h = this.h, d = this.d || this.layers, level = 0 } = {}) {
    const gl = E.gl; let [, format, type] = E.formats[this.fmt];
    if (data instanceof Float32Array && type === gl.HALF_FLOAT) type = gl.FLOAT;
    gl.bindTexture(this.target, this.id);
    if (d) gl.texSubImage3D(this.target, level, x, y, z, w, h, d, format, type, data);
    else gl.texSubImage2D(this.target, level, x, y, w, h, format, type, data);
    if (this.filter === 'mip') this.mip();
    return this;
  }
  mip() { E.gl.bindTexture(this.target, this.id); E.gl.generateMipmap(this.target); return this; }
  free() { E.gl.deleteTexture(this.id); this.id = null; }
}
E.tex = o => new Tex(o);

/* ── render targets ───────────────────────────────────────────────────────── */
class Target {
  // { w, h, fmt: 'rgba16f' | ['rgba16f','r32f',…], depth?: true | 'tex', filter, wrap } or { tex: Tex | Tex[] }
  constructor(o) {
    const gl = E.gl;
    const fmts = o.tex ? null : [].concat(o.fmt || 'rgba16f');
    this.tex = o.tex ? [].concat(o.tex) : fmts.map(fmt => new Tex({ ...o, fmt, depth: undefined }));
    this.w = this.tex[0].w; this.h = this.tex[0].h;
    this.f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.f);
    this.tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.id, 0));
    gl.drawBuffers(this.tex.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    if (o.depth === 'tex') {
      this.z = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.z);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, this.w, this.h);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.z, 0);
      this.depth = { id: this.z, target: gl.TEXTURE_2D, w: this.w, h: this.h };   // usable as a sampler
    } else if (o.depth) {
      this.rb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.w, this.h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.rb);
    }
    this.owned = !o.tex;
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`framebuffer incomplete 0x${st.toString(16)} (${this.tex.map(t => t.fmt)} ${this.w}x${this.h})`);
  }
  get t() { return this.tex[0]; }
  free() {
    const gl = E.gl;
    if (this.owned) this.tex.forEach(t => t.free());
    if (this.rb) gl.deleteRenderbuffer(this.rb);
    if (this.z) gl.deleteTexture(this.z);
    gl.deleteFramebuffer(this.f);
  }
}
E.target = o => new Target(o);

// Two targets that swap: read .r (last result), draw into .w, then .swap().
E.pair = o => {
  const p = { a: new Target(o), b: new Target(o), swap() { const t = p.a; p.a = p.b; p.b = t; }, free() { p.a.free(); p.b.free(); } };
  Object.defineProperties(p, { r: { get: () => p.a }, w: { get: () => p.b }, t: { get: () => p.a.t } });
  return p;
};

// Render into slices of a 3D (or array) texture: up to 8 consecutive layers per draw.
E.layerTarget = (tex, first, count = 1) => {
  const gl = E.gl, f = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  const bufs = [];
  for (let i = 0; i < count; i++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, tex.id, 0, first + i);
    bufs.push(gl.COLOR_ATTACHMENT0 + i);
  }
  gl.drawBuffers(bufs);
  return { f, w: tex.w, h: tex.h, tex: [tex], first, count, free() { gl.deleteFramebuffer(f); } };
};

// Multisampled colour + depth. Draw into it, then .resolve(target).
E.msaa = ({ w, h, samples = 4, fmt = 'rgba16f' }) => {
  const gl = E.gl, f = gl.createFramebuffer(), c = gl.createRenderbuffer(), z = gl.createRenderbuffer();
  const internal = E.formats[fmt][0];
  const max = gl.getInternalformatParameter(gl.RENDERBUFFER, internal, gl.SAMPLES)[0] || 0;
  const n = Math.min(samples, max);
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.bindRenderbuffer(gl.RENDERBUFFER, c); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, internal, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c);
  gl.bindRenderbuffer(gl.RENDERBUFFER, z); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.DEPTH_COMPONENT24, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z);
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`msaa framebuffer incomplete 0x${st.toString(16)}`);
  return {
    f, w, h, samples: n,
    resolve(out) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, out.f);
      gl.disable(gl.SCISSOR_TEST);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, out.w, out.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
    free() { gl.deleteFramebuffer(f); gl.deleteRenderbuffer(c); gl.deleteRenderbuffer(z); },
  };
};

/* ── programs ─────────────────────────────────────────────────────────────── */
const GLSL_HEAD = `#version 300 es
precision highp float; precision highp int;
precision highp sampler2D; precision highp sampler3D; precision highp sampler2DArray;
precision highp usampler2D; precision highp isampler2D;
`;
const FSQ_VS = `out vec2 uv;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

E.include = (src, seen = new Set()) => src.replace(/^[ \t]*#include\s*<([\w-]+)>.*$/gm, (_, name) => {
  if (seen.has(name)) return '';
  seen.add(name);
  if (!(name in E.glsl)) throw new Error(`unknown shader chunk <${name}>`);
  return E.include(E.glsl[name], seen);
});

class Program {
  constructor(name, vs, fs, { defines = {} } = {}) {
    Object.assign(this, { name, vs, fs, defines, head: '', ready: false });
    E.programs.push(this);
  }
  assemble(src) {
    const d = Object.entries(this.defines).map(([k, v]) => `#define ${k} ${v === true ? '' : v}\n`).join('');
    return GLSL_HEAD + d + this.head + E.include(src);
  }
  // Compile and link are only *started* here, so the driver can do them all in parallel.
  start() {
    const gl = E.gl, mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    this.srcV = this.assemble(this.vs); this.srcF = this.assemble(this.fs);
    this.sv = mk(gl.VERTEX_SHADER, this.srcV); this.sf = mk(gl.FRAGMENT_SHADER, this.srcF);
    this.p = gl.createProgram();
    gl.attachShader(this.p, this.sv); gl.attachShader(this.p, this.sf); gl.linkProgram(this.p);
    this.started = true;
  }
  done() { return !E.ext.parallel || E.gl.getProgramParameter(this.p, E.ext.parallel.COMPLETION_STATUS_KHR); }
  finish() {
    const gl = E.gl;
    if (!this.started) this.start();
    if (gl.isContextLost()) throw new Error('the GPU was lost');           // every program would now fail, and none would say why
    if (!gl.getProgramParameter(this.p, gl.LINK_STATUS)) {
      const parts = [], logs = {};
      for (const [stage, s, src] of [['vertex', this.sv, this.srcV], ['fragment', this.sf, this.srcF]]) {
        if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) continue;
        const log = logs[stage] = gl.getShaderInfoLog(s) || '', lines = src.split('\n');
        const at = [...new Set([...log.matchAll(/ERROR: \d+:(\d+)/g)].map(m => +m[1]))].slice(0, 8);
        parts.push(`${stage} shader:\n${log.trim()}\n` + at.map(n =>
          lines.slice(Math.max(0, n - 2), n + 1).map((l, i) => `${Math.max(1, n - 1) + i}: ${l}`).join('\n')).join('\n  …\n'));
      }
      const link = parts.length ? '' : gl.getProgramInfoLog(this.p);
      throw Object.assign(new Error(`[${this.name}] ${parts.join('\n') || link}`), { logs, link });
    }
    gl.deleteShader(this.sv); gl.deleteShader(this.sf);
    this.u = new Map();
    let unit = 0;
    const n = gl.getProgramParameter(this.p, gl.ACTIVE_UNIFORMS);
    const samplers = new Set([gl.SAMPLER_2D, gl.SAMPLER_3D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_ARRAY, gl.UNSIGNED_INT_SAMPLER_2D, gl.INT_SAMPLER_2D, gl.SAMPLER_2D_SHADOW]);
    gl.useProgram(this.p);
    for (let i = 0; i < n; i++) {
      const a = gl.getActiveUniform(this.p, i), key = a.name.replace(/\[0\]$/, '');
      const loc = gl.getUniformLocation(this.p, a.name), rec = { loc, type: a.type, size: a.size };
      if (samplers.has(a.type)) {
        rec.unit = unit; unit += a.size;
        gl.uniform1iv(loc, Int32Array.from({ length: a.size }, (_, k) => rec.unit + k));
      }
      this.u.set(key, rec);
    }
    this.ready = true;
    return this;
  }
  use(values) {
    const gl = E.gl;
    if (!this.ready) this.finish();
    if (E.tested) E.tested.add(this); else this.drew = E.frame;            // what a check really ran, and when the picture last needed it
    gl.useProgram(this.p);
    if (values) this.set(values);
    return this;
  }
  set(values) {
    const gl = E.gl;
    for (const k in values) {
      const r = this.u.get(k); if (!r) continue;
      const v = values[k];
      if (v === undefined || v === null) throw new Error(`[${this.name}] uniform ${k} is ${v}`);
      if (r.unit !== undefined) {
        const list = Array.isArray(v) ? v : [v];
        list.forEach((t, i) => {
          const x = t.t || t;                     // Target / pair → its first texture
          gl.activeTexture(gl.TEXTURE0 + r.unit + i); gl.bindTexture(x.target, x.id);
        });
        continue;
      }
      switch (r.type) {
        case gl.FLOAT: r.size > 1 || v.length ? gl.uniform1fv(r.loc, v) : gl.uniform1f(r.loc, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(r.loc, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(r.loc, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(r.loc, v); break;
        case gl.INT: case gl.BOOL: r.size > 1 || v.length ? gl.uniform1iv(r.loc, v) : gl.uniform1i(r.loc, v); break;
        case gl.INT_VEC2: gl.uniform2iv(r.loc, v); break;
        case gl.INT_VEC3: gl.uniform3iv(r.loc, v); break;
        case gl.INT_VEC4: gl.uniform4iv(r.loc, v); break;
        case gl.UNSIGNED_INT: gl.uniform1ui(r.loc, v); break;
        case gl.UNSIGNED_INT_VEC2: gl.uniform2uiv(r.loc, v); break;
        case gl.FLOAT_MAT2: gl.uniformMatrix2fv(r.loc, false, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(r.loc, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(r.loc, false, v); break;
        default: throw new Error(`[${this.name}] uniform ${k}: unhandled type 0x${r.type.toString(16)}`);
      }
    }
    return this;
  }
  // Live editing. again() is the same program once more, from the text as it stands now and with `head` before it, to be compiled beside the
  // one that is running; swap() exchanges the two.
  again(head = '') { return Object.assign(Object.create(Program.prototype), { name: this.name, vs: this.vs, fs: this.fs, defines: this.defines, head, ready: false }); }
  swap(other) { const mine = { ...this }; Object.assign(this, other); Object.assign(other, mine); }
  free() { const gl = E.gl; gl.deleteShader(this.sv ?? null); gl.deleteShader(this.sf ?? null); gl.deleteProgram(this.p ?? null); }
}
E.program = (name, vs, fs, opts) => new Program(name, vs, fs, opts);
E.shader = (name, fs, opts) => new Program(name, FSQ_VS, fs, opts);    // full-screen fragment program; varying: uv

/* ── drawing ──────────────────────────────────────────────────────────────── */
E.blend = mode => {
  const gl = E.gl;
  if (!mode) { gl.disable(gl.BLEND); return; }
  gl.enable(gl.BLEND);
  gl.blendEquation(mode === 'max' ? gl.MAX : mode === 'min' ? gl.MIN : gl.FUNC_ADD);
  if (mode === 'add') gl.blendFunc(gl.ONE, gl.ONE);
  else if (mode === 'alpha') gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  else if (mode === 'premul') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  else if (mode === 'mul') gl.blendFunc(gl.DST_COLOR, gl.ZERO);
  else if (mode === 'max' || mode === 'min') gl.blendFunc(gl.ONE, gl.ONE);
  else throw new Error(`blend mode ${mode}`);
};

// Bind a target (null = the canvas) and set *all* fixed-function state from opts, so nothing leaks between passes.
// opts: { blend, depth: 'on'|'read'|'equal'|false, cull: 'back'|'front', clear: true|[r,g,b,a], viewport: [x,y,w,h], scissor: [x,y,w,h] }
E.begin = (target, o = {}) => {
  const gl = E.gl;
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.f : null);
  const w = target ? target.w : gl.drawingBufferWidth, h = target ? target.h : gl.drawingBufferHeight;
  gl.viewport(...(o.viewport || [0, 0, w, h]));
  if (o.scissor) { gl.enable(gl.SCISSOR_TEST); gl.scissor(...o.scissor); } else gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true, true, true, true); gl.depthMask(true);
  if (o.clear) {
    gl.clearColor(...(o.clear === true ? [0, 0, 0, 0] : o.clear)); gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | (o.depth || target?.rb || target?.z || target?.resolve ? gl.DEPTH_BUFFER_BIT : 0));
  }
  E.blend(o.blend);
  if (o.depth) {
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(o.depth === 'equal' ? gl.EQUAL : gl.LEQUAL); gl.depthMask(o.depth === 'on');
  } else gl.disable(gl.DEPTH_TEST);
  if (o.cull) { gl.enable(gl.CULL_FACE); gl.cullFace(o.cull === 'front' ? gl.FRONT : gl.BACK); } else gl.disable(gl.CULL_FACE);
};

// Full-screen pass.
E.pass = (prog, uniforms, target, o) => {
  const gl = E.gl;
  E.begin(target, o); prog.use(uniforms);
  gl.bindVertexArray(E.emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
};
// Attribute-less draw: the vertex shader works from gl_VertexID (and gl_InstanceID).
E.points = (prog, uniforms, count, target, o = {}) => {
  const gl = E.gl;
  E.begin(target, o); prog.use(uniforms);
  gl.bindVertexArray(E.emptyVAO);
  const mode = { points: gl.POINTS, lines: gl.LINES, strip: gl.TRIANGLE_STRIP, triangles: gl.TRIANGLES }[o.mode || 'points'];
  if (o.instances) gl.drawArraysInstanced(mode, o.first || 0, count, o.instances);
  else gl.drawArrays(mode, o.first || 0, count);
};
// Vertex buffers. attrs: [{ data, size, divisor?, type?, normalized?, int? }, …] bound to layout(location = index).
E.mesh = ({ attrs, index, count, mode = 'triangles', instances = 0 }) => {
  const gl = E.gl, vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const bufs = attrs.map((a, i) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, a.data, a.usage || gl.STATIC_DRAW);
    gl.enableVertexAttribArray(i);
    const type = a.type || (a.data instanceof Float32Array ? gl.FLOAT : a.data instanceof Uint8Array ? gl.UNSIGNED_BYTE : a.data instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT);
    a.int ? gl.vertexAttribIPointer(i, a.size, type, 0, 0) : gl.vertexAttribPointer(i, a.size, type, !!a.normalized, 0, 0);
    if (a.divisor) gl.vertexAttribDivisor(i, a.divisor);
    return b;
  });
  let itype = 0;
  if (index) {
    const b = gl.createBuffer(); bufs.push(b);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    itype = index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  }
  gl.bindVertexArray(null);
  const m = { triangles: gl.TRIANGLES, lines: gl.LINES, points: gl.POINTS, strip: gl.TRIANGLE_STRIP }[mode];
  const n = count ?? (index ? index.length : attrs[0].data.length / attrs[0].size);
  return {
    vao, bufs, count: n, instances,
    update(i, data) { gl.bindBuffer(gl.ARRAY_BUFFER, bufs[i]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); },
    draw(prog, uniforms, target, o = {}) {
      E.begin(target, o); prog.use(uniforms); this.raw(o);
    },
    raw(o = {}) {
      gl.bindVertexArray(vao);
      const c = o.count ?? n, k = o.instances ?? instances;
      if (index) k ? gl.drawElementsInstanced(m, c, itype, 0, k) : gl.drawElements(m, c, itype, 0);
      else k ? gl.drawArraysInstanced(m, 0, c, k) : gl.drawArrays(m, 0, c);
      gl.bindVertexArray(null);
    },
    free() { bufs.forEach(b => gl.deleteBuffer(b)); gl.deleteVertexArray(vao); },
  };
};
// Read back a float target. Slow: for tests and one-off measurements, never per frame.
E.read = (target, { x = 0, y = 0, w = target.w, h = target.h, attachment = 0 } = {}) => {
  const gl = E.gl, out = new Float32Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.f);
  gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachment);
  gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, out);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  return out;
};
// Non-blocking read of a small target; resolves a few frames later. Fine to call a few times a second.
E.readAsync = (target, { x = 0, y = 0, w = target.w, h = target.h } = {}) => new Promise(res => {
  const gl = E.gl, buf = gl.createBuffer(), n = w * h * 16;
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.f);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.bufferData(gl.PIXEL_PACK_BUFFER, n, gl.STREAM_READ);
  gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
  const poll = () => {
    const s = gl.clientWaitSync(sync, 0, 0);
    if (s === gl.TIMEOUT_EXPIRED) return setTimeout(poll, 4);
    gl.deleteSync(sync);
    const out = new Float32Array(w * h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.deleteBuffer(buf);
    res(out);
  };
  poll();
});

/* ── maths ────────────────────────────────────────────────────────────────── */
const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const lerp = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const step01 = (a, b, x) => clamp((x - a) / (b - a));                                   // linear ramp
const smooth = (a, b, x) => { const t = step01(a, b, x); return t * t * (3 - 2 * t); };   // smoothstep
const smoother = (a, b, x) => { const t = step01(a, b, x); return t * t * t * (t * (t * 6 - 15) + 10); };
const pulse = (a, b, c, d, x) => smooth(a, b, x) * (1 - smooth(c, d, x));               // up over a..b, down over c..d

const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  mad: (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: a => Math.hypot(a[0], a[1], a[2]), dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  rot: (v, axis, ang) => {                                                              // Rodrigues
    const k = V.norm(axis), c = Math.cos(ang), s = Math.sin(ang), d = V.dot(k, v) * (1 - c), x = V.cross(k, v);
    return [v[0] * c + x[0] * s + k[0] * d, v[1] * c + x[1] * s + k[1] * d, v[2] * c + x[2] * s + k[2] * d];
  },
};
const M4 = {                                                                            // column-major, right-handed, clip z −1..1
  persp(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), d = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * d, -1, 0, 0, 2 * far * near * d, 0]);
  },
  look(eye, target, up = [0, 1, 0]) {
    const z = V.norm(V.sub(eye, target)); let x = V.cross(up, z);
    if (V.len(x) < 1e-6) x = V.cross([up[2], up[0], up[1]], z);
    x = V.norm(x); const y = V.cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -V.dot(x, eye), -V.dot(y, eye), -V.dot(z, eye), 1]);
  },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  },
  inv(m) {
    const a = Array.from(m), o = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let c = 0; c < 4; c++) {                                                       // Gauss-Jordan with partial pivoting
      let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(a[c * 4 + r]) > Math.abs(a[c * 4 + p])) p = r;
      if (p !== c) for (let k = 0; k < 4; k++) { [a[k * 4 + c], a[k * 4 + p]] = [a[k * 4 + p], a[k * 4 + c]]; [o[k * 4 + c], o[k * 4 + p]] = [o[k * 4 + p], o[k * 4 + c]]; }
      const d = 1 / a[c * 4 + c];
      for (let k = 0; k < 4; k++) { a[k * 4 + c] *= d; o[k * 4 + c] *= d; }
      for (let r = 0; r < 4; r++) if (r !== c) { const f = a[c * 4 + r]; for (let k = 0; k < 4; k++) { a[k * 4 + r] -= f * a[k * 4 + c]; o[k * 4 + r] -= f * o[k * 4 + c]; } }
    }
    return new Float32Array(o);
  },
};

// Repeatable random numbers. Never use Math.random(): every run must be identical.
const rng = seed => {
  let a = (seed * 0x9E3779B1) >>> 0 || 1;
  const f = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  f.range = (lo, hi) => lo + (hi - lo) * f();
  f.normal = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(TAU * f());
  f.int = n => Math.floor(f() * n);
  f.sphere = () => { const z = f() * 2 - 1, p = f() * TAU, r = Math.sqrt(1 - z * z); return [r * Math.cos(p), r * Math.sin(p), z]; };
  return f;
};

// Smooth path through keys [[t, value], …]; value is a number or an array. C1 everywhere, holds at both ends.
const path = keys => {
  const T = keys.map(k => k[0]), P = keys.map(k => [].concat(k[1])), n = T.length, dim = P[0].length, scalar = !Array.isArray(keys[0][1]);
  const M = P.map((p, i) => p.map((_, d) => {
    if (n < 2) return 0;
    if (i === 0 || i === n - 1) return 0;
    const h0 = T[i] - T[i - 1], h1 = T[i + 1] - T[i], s0 = (P[i][d] - P[i - 1][d]) / h0, s1 = (P[i + 1][d] - P[i][d]) / h1;
    return (s0 * h1 + s1 * h0) / (h0 + h1);
  }));
  return t => {
    let r;
    if (t <= T[0]) r = P[0].slice(); else if (t >= T[n - 1]) r = P[n - 1].slice();
    else {
      let i = 0; while (t > T[i + 1]) i++;
      const h = T[i + 1] - T[i], x = (t - T[i]) / h, x2 = x * x, x3 = x2 * x;
      r = Array.from({ length: dim }, (_, d) =>
        (2 * x3 - 3 * x2 + 1) * P[i][d] + (x3 - 2 * x2 + x) * h * M[i][d] + (3 * x2 - 2 * x3) * P[i + 1][d] + (x3 - x2) * h * M[i + 1][d]);
    }
    return scalar ? r[0] : r;
  };
};
// The same for keys at uneven distances, where path() can swing past them. This never does: the slope at a key is the harmonic mean of those on
// either side, or level where they differ in sign (Fritsch & Butland 1984).
const through = keys => {
  const T = keys.map(k => k[0]), P = keys.map(k => [].concat(k[1])), n = T.length, scalar = !Array.isArray(keys[0][1]);
  const rise = (i, d) => (P[i + 1][d] - P[i][d]) / (T[i + 1] - T[i]);
  const slope = P.map((p, i) => p.map((_, d) => {
    const a = i && rise(i - 1, d), b = i < n - 1 && rise(i, d); return a * b > 0 ? 2 * a * b / (a + b) : 0;
  }));
  return t => {
    let i = 0; while (i < n - 2 && t > T[i + 1]) i++;
    const h = T[i + 1] - T[i], x = clamp((t - T[i]) / h), s = x * x * (3 - 2 * x), a = x * (1 - x) ** 2 * h, b = x * x * (x - 1) * h;
    const r = P[i].map((p, d) => lerp(p, P[i + 1][d], s) + a * slope[i][d] + b * slope[i + 1][d]); return scalar ? r[0] : r;
  };
};
// A camera bundle: everything a raster or ray-marching shader needs. jitter is a sub-pixel offset in pixels.
E.camera = ({ eye, target, up = [0, 1, 0], fov = 40, near = 0.05, far = 1000, roll = 0 }, W, H, jitter = [0, 0]) => {
  if (roll) up = V.rot(up, V.norm(V.sub(target, eye)), roll);
  const f = fov * Math.PI / 180, view = M4.look(eye, target, up), proj = M4.persp(f, W / H, near, far);
  const clean = M4.mul(proj, view);
  proj[8] += 2 * jitter[0] / W; proj[9] += 2 * jitter[1] / H;
  const vp = M4.mul(proj, view), z = V.norm(V.sub(target, eye)), x = V.norm(V.cross(z, up)), y = V.cross(x, z), k = Math.tan(f / 2);
  return {
    eye, target, fov: f, near, far, view, proj, vp, vpClean: clean, ivp: M4.inv(vp), right: x, up: y, fwd: z, aspect: W / H, jitter,
    // uniforms for #include <camera>: vec3 rd = cameraRay(uv)
    u: { uEye: eye, uCamX: V.mul(x, k * W / H), uCamY: V.mul(y, k), uCamZ: z, uJit: [-jitter[0] * 2 / W, -jitter[1] * 2 / H], uVP: vp },
  };
};

/* ── workers ──────────────────────────────────────────────────────────────── */
// Run a self-contained function off the main thread. It may not close over anything.
// E.work(function (args, post) { …; return result }, args, transferList?, onProgress?) → Promise
E.work = (fn, args, transfer = [], onMsg) => new Promise((resolve, reject) => {
  const src = `const F=(${fn.toString()});onmessage=async e=>{try{const r=await F(e.data,m=>postMessage({m}));
    const tr=[];const walk=x=>{if(!x||typeof x!=='object')return;if(ArrayBuffer.isView(x)){if(!tr.includes(x.buffer))tr.push(x.buffer);return;}for(const k in x)walk(x[k]);};walk(r);
    postMessage({r},tr);}catch(err){postMessage({e:String(err&&err.stack||err)});}};`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), w = new Worker(url);
  w.onmessage = ({ data }) => {
    if ('m' in data) return onMsg?.(data.m);
    w.terminate(); URL.revokeObjectURL(url);
    'e' in data ? reject(new Error(data.e)) : resolve(data.r);
  };
  w.onerror = e => { w.terminate(); reject(new Error(e.message || 'worker failed to start')); };
  w.postMessage(args, transfer);
});

/* ── input ────────────────────────────────────────────────────────────────── */
// yaw/pitch in radians, zoom as a multiplier. In the tour they spring back to rest; when exploring they stay put.
E.input = { x: 0, y: 0, down: false, yaw: 0, pitch: 0, zoom: 1, vyaw: 0, vpitch: 0, tzoom: 1, active: 0, moved: 0 };
E.initInput = el => {
  const I = E.input; let px = 0, py = 0;
  const pos = e => { const r = E.viewRect || { x: 0, y: 0, w: innerWidth, h: innerHeight }; I.x = ((e.clientX - r.x) / r.w) * 2 - 1; I.y = 1 - ((e.clientY - r.y) / r.h) * 2; };
  el.addEventListener('pointerdown', e => { I.down = true; px = e.clientX; py = e.clientY; pos(e); el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    pos(e); I.moved = performance.now();
    if (!I.down) return;
    const k = 3.2 / Math.min(innerWidth, innerHeight);
    I.vyaw = -(e.clientX - px) * k; I.vpitch = (e.clientY - py) * k; px = e.clientX; py = e.clientY;
    I.yaw += I.vyaw; I.pitch = clamp(I.pitch + I.vpitch, -1.5, 1.5);
  });
  const up = () => { I.down = false; };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', e => { e.preventDefault(); I.tzoom = clamp(I.tzoom * Math.exp(e.deltaY * 0.0011), 0.25, 4); }, { passive: false });
};
E.updateInput = (dt, free) => {
  const I = E.input, frames = 60 * dt;                                   // speeds are per sixtieth of a second
  if (!I.down) {
    I.yaw += I.vyaw * frames; I.pitch = clamp(I.pitch + I.vpitch * frames, -1.5, 1.5);
    const k = Math.exp(-dt * 5); I.vyaw *= k; I.vpitch *= k;
    if (!free) { const r = Math.exp(-dt * 1.4); I.yaw *= r; I.pitch *= r; I.tzoom = lerp(1, I.tzoom, r); }
  } else { const k = 0.5 ** frames; I.vyaw *= k; I.vpitch *= k; }
  I.zoom = lerp(I.tzoom, I.zoom, Math.exp(-dt * 9));
};
E.resetInput = () => Object.assign(E.input, { yaw: 0, pitch: 0, zoom: 1, tzoom: 1, vyaw: 0, vpitch: 0 });
// Apply the viewer's drag to a scripted camera: orbit the eye about the target, scale the distance.
E.orbit = (eye, target, up = [0, 1, 0], amount = 1) => {
  const I = E.input; let d = V.mul(V.sub(eye, target), I.zoom);
  d = V.rot(d, up, I.yaw * amount);
  const side = V.norm(V.cross(up, d)), el = Math.asin(clamp(V.dot(V.norm(d), V.norm(up)), -1, 1));
  const p = clamp(I.pitch * amount, -1.5 - el, 1.5 - el);
  return V.add(target, V.rot(d, side, -p));
};
