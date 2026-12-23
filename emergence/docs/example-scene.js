// Example act: particle state in a ping-pong texture, drawn as points, with a title card and x-ray view.
// Not part of the build. To run it, copy it over src/scenes/ignition.js (it uses that act's id) and rebuild.
EM.scene({
  id: 'ignition', title: 'Example', tagline: 'particles stepped on the GPU and drawn as points',
  math: '\\mathbf{p} \\leftarrow R(\\Delta t\\,(1 - \\frac{|\\mathbf{p}|}{2}))\\,\\mathbf{p}',
  facts: ['4096 points', 'one ping-pong pass'],
  create(G, env) {
    const N = 64;
    const state = G.pingpong(N, N, { format: 'rgba32f', filter: 'nearest' });
    const init = G.program(`in vec2 vUv; out vec4 o; uniform float uSeed;
#include <hash>
void main(){ vec3 h = hash33(vec3(gl_FragCoord.xy, uSeed)); o = vec4(h.xy*2.0-1.0, h.z, 1.0); }`, { name: 'init' });
    const step = G.program(`in vec2 vUv; out vec4 o; uniform sampler2D uS; uniform float uDt;
#include <common>
void main(){ vec4 p = texelFetch(uS, ivec2(gl_FragCoord.xy), 0); p.xy = rot2(uDt*(1.0-length(p.xy)*0.5))*p.xy; o = p; }`, { name: 'step' });
    const draw = G.program(`in vec3 vC; out vec4 o; void main(){ float d = length(gl_PointCoord-0.5); o = vec4(vC*smoothstep(0.5,0.0,d),1.0);} `, { name: 'draw', vertex: `
uniform sampler2D uS; uniform float uSize, uAspect; out vec3 vC;
#include <color>
void main(){ ivec2 t = ivec2(gl_VertexID % 64, gl_VertexID / 64); vec4 p = texelFetch(uS, t, 0); gl_Position = vec4(p.x/uAspect, p.y, 0.0, 1.0); gl_PointSize = uSize; vC = blackbody(2000.0 + p.z*9000.0)*2.0; }` });
    const reset = () => G.quad(init, { uSeed: 3 }, state.read);
    reset();
    return {
      reset,
      update(ctx) { G.quad(step, { uS: state.read, uDt: ctx.dt }, state.write); state.swap(); },
      render(dst, ctx) { G.points(draw, N * N, { uS: state.read, uSize: 9 * dst.h / 720, uAspect: dst.w / dst.h }, dst, { blend: 'add' }); },
      debug() { return [{ label: 'positions (rgba32f)', tex: state.read, mode: 'signed' }]; },
      stats() { return ['live stat line']; },
    };
  },
});
