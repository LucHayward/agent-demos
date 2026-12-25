# Credits

There are no libraries, pictures or recordings here, but most of the science, and a few short pieces of
code, come from published work. The papers behind each act are listed in the page itself: press esc
during the act and open **More**.

## Code adapted from other projects

| File | What | Source | Licence |
|---|---|---|---|
| `src/engine/20-post.js`, `src/scenes/09-mind.js` | ACES film curve and its inverse | Stephen Hill's fit, from [BakingLab](https://github.com/TheRealMJP/BakingLab) by MJP and David Neubelt | MIT |
| `src/engine/20-post.js` | AgX film curve | Benjamin Wrensch, [Minimal AgX Implementation](https://web.archive.org/web/20260218051208/https://iolite-engine.com/blog_posts/minimal_agx_implementation), with values from Troy Sobotka's AgX | MIT |
| `src/engine/20-post.js` | Catmull-Rom texture filter | MJP, [SampleTextureCatmullRom](https://gist.github.com/TheRealMJP/c83b8c0f46b63f3a88a5986f4fa982b1); leaving out the corners is Jorge Jimenez's idea | MIT |
| `src/engine/20-post.js`, `src/scenes/05-land.js` | clipping the last frame's colour, in the anti-aliasing | Lasse Jon Fuglsang Pedersen, [temporal](https://github.com/playdeadgames/temporal) (Playdead) | MIT |
| `src/engine/10-glsl.js` | noise with its gradient, cellular noise, capsule distance, smooth minimum, where a ray meets a sphere | [Inigo Quilez](https://iquilezles.org/articles/) | MIT |
| `src/scenes/06-life.js`, `07-nerve.js`, `09-mind.js` | normals from four samples, distance to an arc | Inigo Quilez | MIT |
| `src/engine/10-glsl.js` | `pcg` hash | Melissa O'Neill, [PCG](https://github.com/imneme/pcg-c) | MIT |
| `src/engine/10-glsl.js` | `pcg2` and `pcg3` hashes | Mark Jarzynski and Marc Olano, [PCG3D](https://github.com/markjarzynski/PCG3D) | MIT |
| `src/engine/10-glsl.js`, `src/scenes/04-planet.js` | layout of the table of the air's transmittance | Eric Bruneton, [precomputed_atmospheric_scattering](https://github.com/ebruneton/precomputed_atmospheric_scattering) | BSD-3-Clause |
| `src/scenes/06-life.js` | smoothing along outlines | Timothy Lottes' FXAA, in the short form of 2011 that Armin Ronacher's [webgl-meincraft](https://github.com/mitsuhiko/webgl-meincraft) uses | BSD-3-Clause |
| `tools/audio.mjs` | loudness filter | Jan Kokemüller, [libebur128](https://github.com/jiixyj/libebur128) | MIT |
| `src/engine/00-core.js` and three more | `mulberry32` random numbers | Tommy Ettinger | public domain |
| `src/audio/10-sound.js`, `60-desk.js` | state-variable filter | Andrew Simper, Cytomic | public domain |
| `src/scenes/08-chip.js` | counting bits, turning a matrix of bits | Sean Anderson, *Bit Twiddling Hacks*; Henry S. Warren, *Hacker's Delight* | public domain; free to use |

The notices for the MIT and BSD code are at the end of this file. The build copies them to the end of
`ex-nihilo.html`.

## Formulas and constants

- **Air and light:** Hillaire (2020) for haze, ozone and repeated scattering; Peck and Reeder (1972) for the
  refraction of air; Cornette and Shanks's phase function (1992); Hestroffer and Magnan (1998) for the edge of
  the Sun; Cox and Munk (1954) for the glitter of the sea
- **Colour:** Kang et al.'s fit to black-body light (2002), sRGB (IEC 61966-2-1) and BT.709, the metals of
  *Real-Time Rendering* (Akenine-Möller et al., 2018)
- **The sky:** Bardeen, Bond, Kaiser and Szalay (1986), Sugiyama (1995), Fixsen (2009), the Planck
  Collaboration (2018); Cardelli, Clayton and Mathis (1989) for dust
- **Nerves:** Hodgkin and Huxley (1952), Destexhe, Mainen and Sejnowski (1994)
- **The network:** the three coefficients of the Muon optimiser (Jordan et al., 2024)
- **Sound:** Rigaud, David and Daudet (2013) for piano strings; Perrin, Charnley and de Pont (1983) for bells;
  the table in the Csound manual, compiled by John Bower, for glasses; Rossing (1982) for kettledrums;
  Dattorro (1997) for four delays of the reverberator
- **Noise and sampling:** interleaved gradient noise (Jimenez, 2014), the R2 sequence (Roberts, 2018), Bayer's
  dither (1973), Marsaglia's xorshift (2003), and mixing steps of MurmurHash3 (Appleby), xxHash (Collet) and
  FNV (Fowler, Noll and Vo)
- **Other:** the error function from Abramowitz and Stegun (7.1.26), a test case by Williamson et al. (1992), WCAG 2.1
  for flashes, ITU-R BS.1770 and EBU R 128 for loudness

## Methods

The code for these was written for this project, except for what the table above names.

- **Image:** bloom (Jimenez, 2014; Karis, 2013), temporal anti-aliasing (Karis, 2014; Salvi, 2016), B-spline filtering
  (Sigg and Hadwiger, 2005), blue noise by void and cluster (Ulichney, 1993), noise by Perlin, Worley and Musgrave,
  Gabor noise (Lagae et al., 2009), textures that follow a flow (Max and Becker, 1995; Neyret, 2003), joint
  bilateral upsampling (Kopf et al., 2007), motion blur (McGuire et al., 2012), LEAN mapping (Olano and Baker,
  2010), diffraction (Stam, 1999), Schlick's Fresnel term, maximum mipmaps (Tevs et al., 2008), interleaved sampling
  (Keller and Heidrich, 2001), monotone curves (Fritsch and Butland, 1984)
- **Depth of field in one pass:** the idea is from [Dennis Gustafsson's blog](https://blog.voxagon.se/2018/05/04/bokeh-depth-of-field-in-single-pass.html)
- **Gullies as waves across the slope, each finer set following the last:** the idea is from Clay John's
  [Eroded Terrain Noise](https://www.shadertoy.com/view/MtGcWh)
- **Waves close to the lens, shaped like exp(sin x − 1):** as in afl_ext's [Very fast procedural ocean](https://www.shadertoy.com/view/MdXyzX)
- **Gravity:** particle-mesh (Hockney and Eastwood, 1988), Zel'dovich's approximation, integer leapfrog
  (Levesque and Verlet, 1993), Stockham's transform
- **Light:** restricted three-body encounters (Toomre and Toomre, 1972), potentials of Miyamoto and Nagai (1975) and
  Hernquist (1990), Kalnajs's spirals (1973), sheets in phase space (Abel et al., 2012), asinh stretch (Lupton et al., 2004)
- **The hole:** Kerr geodesics (Carter, 1968; Bardeen, 1973; Mino, 2003), disc (Page and Thorne, 1974), ray
  bundles (James et al., 2015)
- **A world:** two-layer weather model (Phillips, 1956), advection (Pierrehumbert, 1998), light in clouds (Wrenninge et al., 2013),
  terrain from rivers (Génevaux et al., 2013), priority-flood (Barnes et al., 2014)
- **Rain:** stream power erosion (Braun and Willett, 2013), flow through lakes (Cordonnier et al., 2019), debris
  flows (Stock and Dietrich, 2003)
- **Copies:** the Gray-Scott reaction (Pearson, 1993), distance from the logarithm of a
  diffusing field (Varadhan, 1967; Crane et al., 2013)
- **Signals:** cable theory (Rall, 1959), branching (Cuntz et al., 2010), Rush and Larsen's step (1978), short-term
  plasticity (Tsodyks and Markram, 1997)
- **Sand:** simulated annealing (Kirkpatrick et al., 1983), maze routing (Lee, 1961; Hart et al., 1968), array multiplier
  (Baugh and Wooley, 1973)
- **Looking up:** SIREN (Sitzmann et al., 2020), Adam (Kingma and Ba, 2015), decoupled weight decay (Loshchilov and
  Hutter, 2019), lazy training (Chizat et al., 2019)
- **Sound:** PADsynth (Nasca, 2011), feedback delay networks (Jot and Chaigne, 1991), performance rules (Friberg et al.,
  2006), coupled strings (Weinreich, 1977), finding the tune by summing harmonics (Salamon and
  Gómez, 2012) and with Viterbi's algorithm

## Licence notices

### MIT

For the ACES and AgX film curves, the Catmull-Rom filter, the noise, distances and normals by Inigo Quilez, the
hashes, the clipping in the anti-aliasing and the loudness filter.

```
Copyright (c) 2016 MJP
Copyright (c) 2019 MJP
Copyright (c) 2024 Missing Deadlines (Benjamin Wrensch)
Copyright © 2013 Inigo Quilez
Copyright © 2017 Inigo Quilez
Copyright © 2019 Inigo Quilez
Copyright (c) 2014-2017 Melissa O'Neill and PCG Project contributors
Copyright 2020 Mark Jarzynski & Marc Olano
Copyright (c) [2015] [Playdead]
Copyright (c) 2011 Jan Kokemüller

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### BSD-3-Clause: layout of the transmittance table (precomputed_atmospheric_scattering)

```
Copyright (c) 2017 Eric Bruneton
Copyright (c) 2008 INRIA
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holders nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF
THE POSSIBILITY OF SUCH DAMAGE.
```

### BSD-3-Clause: smoothing along outlines (webgl-meincraft)

```
Copyright (c) 2011 by Armin Ronacher.

Some rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.

    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.

    * The names of the contributors may not be used to endorse or
      promote products derived from this software without specific
      prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### BSD-3-Clause: FXAA

```
Copyright (c) 2014-2015, NVIDIA CORPORATION. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
 * Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
 * Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
 * Neither the name of NVIDIA CORPORATION nor the names of its
   contributors may be used to endorse or promote products derived
   from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS ``AS IS'' AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT OWNER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY
OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
