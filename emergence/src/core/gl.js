// Tiny WebGL2 toolkit: programs with uniform reflection, float render targets, draws.
(() => {
  'use strict';
  const EM = window.EM;

  const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n';
  const VS_FULLSCREEN = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  function preprocess(src, seen = new Set()) {
    return src.replace(/^[ \t]*#include[ \t]+<(\w+)>[ \t]*$/gm, (_, name) => {
      if (seen.has(name)) return '';
      if (EM.glsl[name] === undefined) throw new Error(`unknown #include <${name}>`);
      seen.add(name);
      return preprocess(EM.glsl[name], seen);
    });
  }

  EM.createGL = function createGL(canvas) {
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('This demo needs WebGL2.');
    const ext = {
      colorFloat: gl.getExtension('EXT_color_buffer_float'),
      linearFloat: gl.getExtension('OES_texture_float_linear'),
      floatBlend: gl.getExtension('EXT_float_blend'),
      timer: gl.getExtension('EXT_disjoint_timer_query_webgl2'),
    };
    if (!ext.colorFloat) throw new Error('This demo needs float render targets (EXT_color_buffer_float).');
    const emptyVAO = gl.createVertexArray();

    const FMT = {
      rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
      r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE],
      rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT],
      rg16f: [gl.RG16F, gl.RG, gl.HALF_FLOAT],
      r16f: [gl.R16F, gl.RED, gl.HALF_FLOAT],
      rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT],
      rg32f: [gl.RG32F, gl.RG, gl.FLOAT],
      r32f: [gl.R32F, gl.RED, gl.FLOAT],
    };

    function compile(type, src, label) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        const lines = src.split('\n');
        const excerpts = [...log.matchAll(/ERROR:\s*\d+:(\d+)/g)].slice(0, 3).map((m) => {
          const n = +m[1];
          return lines.slice(Math.max(0, n - 3), n + 1).map((l, i) => `${Math.max(0, n - 3) + i + 1}| ${l}`).join('\n');
        });
        throw new Error(`shader compile failed [${label}]\n${log}\n${excerpts.join('\n---\n')}`);
      }
      return sh;
    }

    const SAMPLERS = new Map([
      [gl.SAMPLER_2D, gl.TEXTURE_2D], [gl.INT_SAMPLER_2D, gl.TEXTURE_2D], [gl.UNSIGNED_INT_SAMPLER_2D, gl.TEXTURE_2D],
      [gl.SAMPLER_3D, gl.TEXTURE_3D], [gl.SAMPLER_2D_ARRAY, gl.TEXTURE_2D_ARRAY], [gl.SAMPLER_CUBE, gl.TEXTURE_CUBE_MAP],
    ]);

    // program(fragmentSource, {name, vertex, varyings}). Sources omit the #version line.
    // Without `vertex` you get a fullscreen triangle that provides `in vec2 vUv`.
    function program(fragment, opts = {}) {
      const name = opts.name || 'anonymous';
      const vs = compile(gl.VERTEX_SHADER, opts.vertex ? HEADER + preprocess(opts.vertex) : VS_FULLSCREEN, `${name}.vert`);
      const fs = compile(gl.FRAGMENT_SHADER, HEADER + preprocess(fragment || 'void main(){}'), `${name}.frag`);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      if (opts.varyings) gl.transformFeedbackVaryings(prog, opts.varyings, gl.SEPARATE_ATTRIBS);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(`program link failed [${name}]: ${gl.getProgramInfoLog(prog)}`);
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      const uniforms = Object.create(null);
      let unit = 0;
      gl.useProgram(prog);
      const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(prog, i);
        const loc = gl.getUniformLocation(prog, info.name);
        if (loc === null) continue;
        const u = { loc, type: info.type, size: info.size };
        if (SAMPLERS.has(info.type)) {
          u.unit = unit;
          gl.uniform1iv(loc, Array.from({ length: info.size }, (_, k) => unit + k));
          unit += info.size;
        }
        uniforms[info.name.replace(/\[0\]$/, '')] = u;
      }

      function set(values) {
        gl.useProgram(prog);
        for (const key in values) {
          const u = uniforms[key];
          const v = values[key];
          if (!u || v === undefined || v === null) continue;
          if (u.unit !== undefined) {
            const list = Array.isArray(v) ? v : [v];
            list.forEach((t, k) => {
              gl.activeTexture(gl.TEXTURE0 + u.unit + k);
              gl.bindTexture(SAMPLERS.get(u.type), t.tex !== undefined ? t.tex : t);
            });
            continue;
          }
          switch (u.type) {
            case gl.FLOAT: u.size > 1 ? gl.uniform1fv(u.loc, v) : gl.uniform1f(u.loc, v); break;
            case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
            case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
            case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break;
            case gl.INT: case gl.BOOL: u.size > 1 ? gl.uniform1iv(u.loc, v) : gl.uniform1i(u.loc, v); break;
            case gl.INT_VEC2: gl.uniform2iv(u.loc, v); break;
            case gl.INT_VEC3: gl.uniform3iv(u.loc, v); break;
            case gl.INT_VEC4: gl.uniform4iv(u.loc, v); break;
            case gl.UNSIGNED_INT: u.size > 1 ? gl.uniform1uiv(u.loc, v) : gl.uniform1ui(u.loc, v); break;
            case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
            case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
            default: throw new Error(`unsupported uniform type for ${key} in ${name}`);
          }
        }
      }
      return { prog, name, uniforms, set, use: () => gl.useProgram(prog) };
    }

    // texture(w, h, {format, filter: 'linear'|'nearest', wrap: 'clamp'|'repeat'|'mirror', data})
    function texture(width, height, opts = {}) {
      const { format = 'rgba16f', filter = 'linear', wrap = 'clamp', data = null } = opts;
      const f = FMT[format];
      if (!f) throw new Error(`unknown texture format ${format}`);
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, f[0], width, height, 0, f[1], data instanceof Float32Array ? gl.FLOAT : f[2], data);
      let flt = filter === 'linear' ? gl.LINEAR : gl.NEAREST;
      if (flt === gl.LINEAR && format.endsWith('32f') && !ext.linearFloat) flt = gl.NEAREST;
      const w = wrap === 'repeat' ? gl.REPEAT : wrap === 'mirror' ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, flt);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, flt);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, w);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, w);
      return { tex, w: width, h: height, format, dispose: () => gl.deleteTexture(tex) };
    }

    // target(w, h, {format, filter, wrap, count (MRT), depth}) -> framebuffer + texture(s), zero-initialised
    function target(width, height, opts = {}) {
      width = Math.max(1, Math.round(width));
      height = Math.max(1, Math.round(height));
      const textures = Array.from({ length: opts.count || 1 }, () => texture(width, height, opts));
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.tex, 0));
      if (textures.length > 1) gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      let depth = null;
      if (opts.depth) {
        depth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      }
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`incomplete framebuffer 0x${status.toString(16)}`);
      return {
        fbo, textures, tex: textures[0].tex, w: width, h: height, format: opts.format || 'rgba16f',
        dispose() {
          gl.deleteFramebuffer(fbo);
          textures.forEach((t) => t.dispose());
          if (depth) gl.deleteRenderbuffer(depth);
        },
      };
    }

    function pingpong(width, height, opts) {
      let a = target(width, height, opts);
      let b = target(width, height, opts);
      return {
        get read() { return a; },
        get write() { return b; },
        get w() { return a.w; },
        get h() { return a.h; },
        swap() { [a, b] = [b, a]; },
        dispose() { a.dispose(); b.dispose(); },
      };
    }

    function setBlend(mode) {
      if (mode === 'none') { gl.disable(gl.BLEND); return; }
      gl.enable(gl.BLEND);
      gl.blendEquation(mode === 'max' ? gl.MAX : gl.FUNC_ADD);
      if (mode === 'add' || mode === 'max') gl.blendFunc(gl.ONE, gl.ONE);
      else if (mode === 'alpha') gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else if (mode === 'premult') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else throw new Error(`unknown blend mode ${mode}`);
    }

    // draw(prog, uniforms, target|null, {mode, count, instances, blend, depth, clear:[r,g,b,a], viewport:[x,y,w,h]})
    function draw(prog, uniforms, dst, o = {}) {
      const { mode = gl.TRIANGLES, count = 3, first = 0, instances = 0, blend = 'none', depth = false, clear = null, viewport = null } = o;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
      if (viewport) gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
      else gl.viewport(0, 0, dst ? dst.w : gl.drawingBufferWidth, dst ? dst.h : gl.drawingBufferHeight);
      if (depth) { gl.enable(gl.DEPTH_TEST); gl.depthMask(true); } else gl.disable(gl.DEPTH_TEST);
      if (clear) {
        gl.clearColor(clear[0], clear[1], clear[2], clear[3] ?? 0);
        gl.clear(gl.COLOR_BUFFER_BIT | (depth ? gl.DEPTH_BUFFER_BIT : 0));
      }
      setBlend(blend);
      gl.useProgram(prog.prog);
      if (uniforms) prog.set(uniforms);
      gl.bindVertexArray(o.vao || emptyVAO);
      if (instances) gl.drawArraysInstanced(mode, first, count, instances);
      else gl.drawArrays(mode, first, count);
      gl.bindVertexArray(null);
    }

    function clear(dst, r = 0, g = 0, b = 0, a = 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
      gl.clearColor(r, g, b, a);
      gl.clear(gl.COLOR_BUFFER_BIT | (dst ? 0 : gl.DEPTH_BUFFER_BIT));
    }

    // Read back RGBA pixels (Float32Array for float targets, Uint8Array otherwise).
    function read(src, x = 0, y = 0, w = src.w, h = src.h) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, src.fbo);
      const float = src.format.endsWith('f');
      const out = float ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4);
      gl.readPixels(x, y, w, h, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, out);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return out;
    }

    function copy(src, dst) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst.fbo);
      gl.blitFramebuffer(0, 0, src.w, src.h, 0, 0, dst.w, dst.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // Texture fed from a 2D canvas (premultiplied, flipped so uv (0,0) is bottom-left).
    function canvasTexture(source) {
      const t = texture(1, 1, { format: 'rgba8' });
      t.upload = (src) => {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        t.w = src.width;
        t.h = src.height;
        return t;
      };
      if (source) t.upload(source);
      return t;
    }

    return {
      gl, ext, program, texture, target, pingpong, draw, clear, read, copy, canvasTexture,
      quad: draw,
      points: (prog, count, uniforms, dst, o = {}) => draw(prog, uniforms, dst, { ...o, mode: gl.POINTS, count }),
    };
  };
})();
