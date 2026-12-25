# EX NIHILO

![Twelve stills from the film](preview.jpg)

A film that your computer works out while you watch it. In 256 seconds it goes from the Big Bang to a neural network that draws the universe, and each act turns into the next: a ring of light into a sunrise, a bubble into a cell, a nerve into a wire. It is made of nine simulations: gravity, two colliding galaxies, a black hole, the weather of a planet, a mountain range worn down by rain, dividing cells, nerve cells, a computer built from NAND gates, and the network.

It is one HTML file of 1.5 MB. There are no images, no recordings and no libraries in it. It loads nothing and sends nothing: its security policy starts with `default-src 'none'`, as you can see in the first lines of the file. The music is computed as well.

Claude Opus 5.6 wrote all of it, apart from a few short pieces of published code that are listed in `CREDITS.md`. The brief was one short message that asked for the most ambitious visual demo it could make. It named no subject.

| File | What it is |
|---|---|
| `ex-nihilo.html` | The piece itself. Open this one |
| `making-of.jpg` | One of the first pictures of each act, 1 to 2 hours after the start, above the finished one |
| `src/`, `tools/` | The source, and the programs that build, test and record it |
| `CREDITS.md` | The published code and research it builds on |

Videos are not kept in this repo. The tools make them, see [Build it yourself](#build-it-yourself).

## Watch it

Download `ex-nihilo.html` and open it in Chrome or Edge, on a laptop that is plugged in, with the sound on. Wait for Begin, press F for the full screen, and click Begin.

The title appears at once. The Begin button comes after about 5 seconds, the first time on a machine after about 12. Nothing is being downloaded: the page compiles its shaders, lets 13 days of weather pass, wears down a mountain range and wires the processor. The letters are made of the particles of the first act. Move the mouse through them while you wait.

## Show it to an audience

Seven minutes, and as much again for the questions. Plug the laptop in and open the page before they come. Click once beside the buttons: the title has music, so that is your sound check.

1. Say one thing first: this is not a video, the page computes every picture while you watch. Press F and click Begin. At the black hole, when the line about the billion steps of bent light has gone, press the space bar, turn the hole with the mouse, and press the space bar again. Then let it run without a word.
2. **Is it a video?** On the last page click "Change the physics". The page goes back to the black hole, opens the shader that is running and drags one number to 0: the one that bends light. The hole shrinks to a black ball, and in large type you read what its shadow measures now and what it should measure. Click "Revert", then "Close".
3. **Is it live?** Drag the picture to look round. Pull the slider for the spin: the numbers at the bottom left follow. Press 5 and click "Four times the rain": in 10 seconds the mountains are half as high.
4. **Is it a computer?** Press 8 and click "Break a gate". One of 5,203 NAND gates is now stuck. The machine draws its picture again, the wrong cells turn red, and a line counts them. That takes about 12 seconds. Now let somebody point at another gate, anywhere in the brown field under the word MULTIPLIER, and click it. (The picture and the ROM are memory, not gates.) About one gate in seven changes nothing, and the line says so. Click "Repair it".
5. **Who says that it is right?** Press T. The page runs 81 checks on your machine, in about 20 seconds. Press T again to close them.
6. Press S. That is all of the source, as it runs.

Only 3 minutes? At the title press 8: the film starts at the computer and ends a minute later. Then do steps 2, 4 and 5.

For doubters:

- **Is the network rigged?** Press 9 and click "Start from random numbers". It learns the picture all the same. Give it 20 seconds.
- **Is the universe a recording?** Press 1 and click "Switch gravity off". When the number in the code has gone down to 0, click "Close", then "Film". The film will say "And there was gravity." over an empty screen. Afterwards, while this act is still on, click "Explore", then "Put everything back".

| If this happens | Do this |
|---|---|
| A question during the film | Space bar, drag the picture, space bar |
| You have left the film | "Film" at the top right, or Esc: it starts this act again |
| The code is too small for the back of the room | After the film press command and + (ctrl and + on Windows and Linux) four times, on a projector with 720 lines twice |
| A key writes into the code | Esc. The page forgets what does not compile |
| Fewer than 81 checks pass | Something may still be changed. Close the checks. If a gate is broken, click "Repair it". If not, press E and click "Revert". Then press T again |
| The page has stopped | Reload it, wait for Begin, and press the number of the act |
| Nothing works | Play a recording. You have to make it beforehand, see [Build it yourself](#build-it-yourself) |

| Key | |
|---|---|
| space | Pause. The paused picture can still be turned with the mouse |
| ← → | Previous or next act |
| 1 – 9 | Go to an act |
| esc | Leave the film and explore the act you are in, with sliders, buttons and a free camera. Again: back to the film. In full screen the browser may keep the first press for itself |
| T | Run the 81 checks |
| E | Edit the shaders while they run. Any number can be dragged |
| S | Read the source of the page |
| N | Show the score while it plays |
| M, F, H | Sound, full screen, hide all text |
| 0, ? | The title, all keys |

## What is computed, and how we know

Five results that are easy to check:

- **The first act runs backwards.** It plays the universe 13 billion years forwards and then back. Of 2,097,152 particles none is out of place, to the last bit.
- **The computer is real.** The gates compute every clock cycle that the film shows: 87 million bits by the end, none wrong. The picture it draws is right in all 4,096 cells, and the same machine finds the 564 primes below 4,096.
- **The black hole has the right size.** Its shadow is 10.393 GM/c² wide. Theory says 10.392.
- **The nerve cells obey the equations of 1952.** Set to the giant axon of a squid, they give what Hodgkin and Huxley calculated by hand: a spike of 90.4 mV (theirs 90.5) that runs at 18.6 m/s (theirs 18.8).
- **The network learns on your graphics card.** Its 133,123 derivatives, taken together, agree with double precision to better than one part in a million.

The page checks these and more when you press T. Of its 81 checks, 51 compare with a published or an exact result, 27 with a second calculation done another way, and 3 with numbers from its own earlier runs.

To test the checks, a reviewer planted 26 errors in copies of the source: a constant 1% or 5% off, or one slip in an equation or in the logic. The checks noticed 24. They missed a sodium gate that recovers 1% too slowly and a wrong constant in the way the network learns.

This is a part of them, as measured on the laptop it was written on:

| Act | What runs | What is checked | Should be | Measured |
|---|---|---|---|---|
| 1 Gravity | 2,097,152 particles that attract one another (fewer on a slower card) | How much a ripple grows in an expanding universe | 39.25 × | 39.10 × |
| 2 Light | 1,048,576 stars in the pull of two merging galaxies | 64 stars flown through the whole act, against double precision: median miss | 0 | 22 light-years |
| | | Stars lost by a disc that turns with the passing galaxy, for each one lost if it turns against it. The same in double precision | 3.26 | 3.27 |
| 3 The hole | About a billion steps of light a second through the space round a spinning black hole, more in a larger window | Bending of light that passes at a distance | 0.041221 rad | 0.041208 rad |
| 4 A world | Two layers of air on a turning sphere, and sunlight in the air above it | Growth of the fastest storm, from two-layer theory | 1.028 a day | 1.037 a day |
| | | Speed of a planetary wave (Haurwitz 1940) | 12.20° a day | 12.27° a day |
| 5 Rain | 1.28 million years of rivers and landslides on 262,144 points of rock | Slope of a river against the area it drains, as a power, on a test block without landslides | 0.5 | 0.5005 |
| | | The land of the film: erosion divided by uplift | 1 | 1.03 |
| 6 Copies | Two chemicals that react and spread on a 128³ grid | An independent solver in double precision, worst point after 200 steps | 0 | 0.00001 |
| | | How far the second chemical reaches from a drop before it has faded to 1/e | 1.458 voxels | 1.448 voxels |
| 7 Signals | 384 neurons, every branch solved as a cable with the equations of Hodgkin and Huxley | Shock that is just enough to fire | 6 to 7 mV | 6.5 mV |
| 8 Sand | A 16-bit computer of 5,203 NAND gates, placed and wired while the page loads | 20,000 random instructions against an emulator written apart from the gates: bits that differ | 0 | 0 of 3,640,000 |
| | | 19,690 faults planted in the gates, one at a time, less 54 that change no result: caught by that check | 19,636 | 19,636 |
| 9 Looking up | A network of 133,123 parameters that learns while you watch | A test picture after 1,080 steps, against a separate program in C and double precision (`tools/mind.c`): mean squared error | 0.0000868 | 0.0000868 |

## What is drawn

Not everything in the picture is physics, and the page says so in every act. The main liberties:

- **Gravity.** The colours are chosen, and the fire at the start has far too much contrast. What each galaxy looks like is drawn by lot.
- **Light.** The stars feel the pull of both galaxies, but they do not pull on one another. A few waves of extra gravity stand in for the churning of the merger. The finest dust is drawn.
- **The hole.** The clumps in the gas are a random pattern, and its colour is that of a much cooler gas. At the end the film switches the disc off, to show its echoes.
- **A world.** Hurricanes and small clouds are added. The aurora is thousands of times too bright.
- **Rain.** Where the land rises and where the lake lies was set by hand. The trees, the ice ages and the lightning are added.
- **Copies.** The rates of the chemistry were found by a search through more than a thousand runs. How a drop divides at those rates is up to the chemistry, when it divides is up to a clock, in time with the music. In the last seconds the film changes the rates, so that the cells run together into tubes.
- **Signals.** The branches are 7 times too thick, or they could not be seen. The synapse is 4 times too big, its gap 25 times too wide. Time runs hundreds of times slower.
- **Sand.** The memories are blocks and not gates. Above 50 kHz, which the film never reaches, an emulator runs ahead and the gates check it.
- **Looking up.** The first layer of the network starts as waves laid out in order, so that its wall of glass can be read. The hall, the black water and the light on the threads are stage design. The learning is not.

## How it was made

One instance of the model was the director. It wrote the story, the engine and the brief for each act, gave each act to a specialist, looked at what came back, and decided. The specialists and reviewers were 86 more instances of the same model, up to 12 at a time, in Claude Code on one MacBook Pro.

Every act went through the same loop: build it, have it judged by agents who had not built it, repair what they found, and have the repairs confirmed by somebody new. At the end six fresh agents tried to take the finished piece apart, each from another side, and six others tried to refute what they had found. A shader that compiles says nothing about how it looks, so the agents rendered their work and looked at it, about 9,900 pictures in all. This is where each act began, and below it where it ended:

![One of the first pictures of each act, and below it the finished one](making-of.jpg)

Not all of it went well the first time. The law on the screen beside the mountains left out half of what the code did. In one version the galaxies flashed more often than is safe. An early README told the presenter to press Esc in full screen, where the browser keeps that key for itself. Reviews and measurements found all three, and they are repaired.

It took about 60 hours from the first message to the last check, nights and breaks included, and about 32,600 tool calls. A person started it, asked now and then how it was going, and changed nothing.

## What has not been tested

- It was built and measured on one machine, a MacBook Pro with an M5 Pro chip, in Chrome. The checks also pass in Firefox and in WebKit, the engine of Safari, on the same machine. Nobody has tried it on Windows, on Linux, on a phone or on a projector.
- On a slower graphics card the page lowers its own quality until the film runs smoothly. That was tried with an artificial brake, not with a slow card.
- The music was written by a model that cannot hear. Its timing, loudness and balance were measured. Whether it is any good, you decide.
- The film contains bright flashes. The usual limit for photosensitive viewers is three in any second. In recordings of the film there were at most three.

## Build it yourself

You need Node 22 or later and Chrome. There are no packages to install. The tools have only been run on a Mac. Elsewhere, set the variable `CHROME` to the path of Chrome if they do not find it.

```
node tools/build.mjs                 writes ex-nihilo.html
node tools/test.mjs                  runs all checks in a headless Chrome
node tools/shot.mjs hole --t=12      a picture of one act
node tools/mind.mjs                  trains the network once more with a separate program, in C; needs a C compiler, and OpenBLAS if this is not a Mac
node tools/record.mjs --w=1920 --h=1080
                                     records the film as ex-nihilo.mp4; needs ffmpeg, like the next two
node tools/record.mjs --w=1920 --h=1080 --cut=tools/teaser.json --out=teaser.mp4
                                     51 seconds of the film
node tools/live.mjs                  hands-on.mp4: 45 seconds of the page in use. A script moves the mouse
```

Each tool explains itself in its first lines. Apart from its result, it leaves files only in `.work/`.
