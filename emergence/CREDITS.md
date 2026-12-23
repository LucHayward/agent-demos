# Credits

There are no libraries or asset files here, but plenty of the maths, and a few short pieces of code,
come from published work.

## Code adapted from other projects

| File | What | Source |
|---|---|---|
| `src/core/post.js` | ACES tone-map fit | Stephen Hill's fit, from BakingLab by MJP and David Neubelt (MIT) |
| `src/scenes/worlds.js` | atmosphere transmittance table mapping | Eric Bruneton, precomputed_atmospheric_scattering (BSD-3-Clause) |
| `src/scenes/finale.js` | distance field from antialiased text | as in Mapbox TinySDF (BSD-2-Clause), using the Felzenszwalb and Huttenlocher distance transform |
| `src/core/glsl.js` | `pcg` and `pcg3d` hashes | Jarzynski and Olano, *Hash Functions for GPU Rendering* (JCGT, 2020), after O'Neill's PCG |
| `src/core/glsl.js` | `hsv2rgb`, cosine palette | Sam Hocevar, Inigo Quilez |
| `src/core/util.js` | `mulberry32`, FNV-1a hash | Tommy Ettinger; Fowler, Noll and Vo (both public domain) |

The licence notices for the first three are at the end of this file.

## Formulas and constants

- Blackbody colour: Kim et al. cubic fit to the Planckian locus; the sRGB matrix and curve (IEC 61966-2-1)
- CIE 1931 colour matching: Wyman, Sloan and Shirley's Gaussian fit (JCGT, 2013)
- Bessel J1 and erf: Abramowitz and Stegun, 9.4.4, 9.4.6 and 7.1.26
- Morton order bit tricks: Sean Anderson's *Bit Twiddling Hacks*, Fabian Giesen
- Audio filters: Robert Bristow-Johnson's *Audio EQ Cookbook*
- Sampling: Martin Roberts' R2 sequence, the Shirley and Chiu concentric disc map

## Methods

The code for these was written for this project.

- **Image:** Jimenez's bloom filters, Karis average, Perlin gradient noise, curl noise (Bridson et al.),
  Fritsch-Carlson and Catmull-Rom splines
- **Ignition:** Arnold-Beltrami-Childress flow, Airy diffraction pattern
- **Gravity:** restricted N-body (Toomre and Toomre, 1972), Hernquist halo, Chandrasekhar friction,
  Barker's equation, Schmidt law, asinh stretch (Lupton et al.)
- **Spacetime:** Schwarzschild light paths, Synge's shadow angle, Shakura-Sunyaev disc
- **Worlds:** Hillaire's multiple scattering, Rayleigh, Cornette-Shanks and Henyey-Greenstein phase
  functions, Cox-Munk sea glint, Beckmann, Schlick, Lommel-Seeliger, Musgrave ridged noise, Worley noise
- **Flow:** Stam's stable fluids on a MAC grid, MacCormack advection (Selle et al.), vorticity
  confinement (Fedkiw et al.), multigrid
- **Life:** Jeff Jones' Physarum model, the Tokyo experiment of Tero et al., Prim's algorithm
- **Mind:** SIREN (Sitzmann et al.), Adam (Kingma and Ba)
- **Finale:** marching squares
- **Sound:** Andrew Simper's state-variable filter, Karplus-Strong strings, FM synthesis (Chowning),
  feedback delay network reverb, Wolfram's Rule 110

## Licence notices

### ACES fit (BakingLab), MIT

```
Copyright (c) 2016 MJP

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

### Transmittance mapping (precomputed_atmospheric_scattering), BSD-3-Clause

```
Copyright (c) 2017 Eric Bruneton
Copyright (c) 2008 INRIA
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holders nor the names of its
   contributors may be used to endorse or promote products derived from this
   software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

### Distance field initialisation (TinySDF), BSD-2-Clause

```
Copyright (c) 2016-2024 Mapbox, Inc.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```
