/* ─────────────────────────────────────────────────────────────────────────────
   SAND — a 16-bit processor, drawn and simulated down to the last gate.
   The machine is a netlist of two-input NAND gates and D flip-flops, placed and
   routed at boot by the code below; every signal wire on screen is one of its
   nets. It runs a program that draws the Mandelbrot set into its memory. ROM and
   RAM are modelled by behaviour, everything else is gates.
   The gates carry the state. At a slow clock they do so event by event, and the
   light of a wire is its value: amber for a one, blue-white where it switches. At
   a fast one all of them are worked out for each instruction, an emulator follows
   and is compared bit by bit, and the lights show how often each wire was measured
   to switch. Above 50 kHz, which the film never reaches, that takes too long. Then
   the emulator runs ahead, the gates check it, 32 half-cycles at once, and what
   does not fit into a frame runs on the emulator alone.
   Baugh & Wooley 1973 (signed array multiplier), Kirkpatrick et al. 1983
   (placement by annealing), Lee 1961 and Hart et al. 1968 (maze routing, A*).
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('chip', E => {
  // Where each signal lives in the net numbering: flip-flops first, then memory outputs and the clock, then one net per gate.
  const NET = { REG: 0, PC: 128, A: 144, B: 160, Z: 176, N: 177, C: 178, V: 179, FLOPS: 180, MEM: 180, CLK: 184, INS: 192, GATES: 208 };
  // Blocks on the die: west and south edge in routing tracks, standard-cell columns and rows. A cell column is 4 tracks wide, a row 10 deep.
  const PLAN = {
    REGISTERS: { u: 0, v: 0, cols: 64, rows: 30 }, ALU: { u: 300, v: 0, cols: 96, rows: 17 }, MULTIPLIER: { u: 300, v: 190, cols: 98, rows: 34 },
    CONTROL: { u: 0, v: 410, cols: 64, rows: 4 }, PC: { u: 0, v: 320, cols: 64, rows: 7 },
    ROM: { u: 0, v: 470, size: 112 }, RAM: { u: 118, v: 560, size: 320 },
  };
  const DIE = { u: -44, v: -44, w: 784, h: 968 }, SPINE = 278, PITCH = 28;      // the clock runs up the middle of the operand bus; nanometres per track, the finest wiring of a 5 nm process
  const KIND = { WIRE: 0, VIA: 1, SUPPLY: 2, NAND: 3, FLOP: 4, FILLER: 5, SIGN: 6, PAD: 7, MEMORY_LINE: 8, DIE: 9, RAM: 10, ROM: 11, PACKAGE: 12 };
  // Mask lettering: straight strokes and cut corners, as mask makers draw them. Two digits per point on a grid 4 wide and 6 high, strokes separated by spaces.
  const GLYPHS = {
    A: '000516364540 0343', B: '00063645443303 3342413000', C: '4536160501103041', E: '46060040 0333', F: '460600 0333', G: '45361605011030414323', H: '0006 4046 0343', I: '1030 2026 1636', L: '060040',
    M: '0006244640', N: '0006 0541 4640', O: '051636454130100105', P: '00063645443303', R: '00063645443303 1340', S: '453616050413334241301001', T: '0646 2620', U: '060110304146', W: '0600234046', X: '00014546 06054140',
    1: '052620', 2: '0516364544110040', 3: '0516364544334241301001 1333', 4: '30360242',
  };
  const SIGNS = [                                                                // each with its south-west corner and its size
    ['REGISTERS', 14, 252, 4.6], ['PC', 14, 334, 4.6], ['CONTROL', 14, 416, 4.6], ['ROM', 14, 591, 4.6],
    ['ALU', 318, 110, 7], ['MULTIPLIER', 318, 464, 6], ['FRAME BUFFER', 134, 527, 4.6], ['EX NIHILO', 476, 842, 4.6],
  ];
  const LAYERS = ['TRANSISTORS', 'METAL 1', 'METAL 2', 'METAL 3', 'METAL 4', 'POWER'];                          // written beside each layer, for when they are pulled apart

  /* ── from logic to layout ─────────────────────────────────────────────────── */
  // Runs in a worker, so it closes over nothing.
  const fabricate = ({ NET, PLAN, DIE, SPINE, KIND, GLYPHS, SIGNS, LAYERS, seed }) => {
    const random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const range = (n, f = k => k) => Array.from({ length: n }, (_, k) => f(k)), bits = f => range(16, f), word = base => bits(k => base + k);

    /* 1. The netlist. Gates are created inputs first, so evaluating them in order settles the whole machine in one sweep. */
    const ONE = -1, ZERO = -2, inA = [], inB = [], hint = [], next = new Uint16Array(NET.FLOPS), inverse = new Map();
    let here;                                                                    // where on the floor plan the gates being created would like to be
    const at = (block, x, y, fixed = false) => { here = { block, x, y, fixed }; };
    const nand = (a, b) => {
      if (a === ZERO || b === ZERO) return ONE;
      if (a === ONE) a = b;
      if (b === ONE) b = a;
      if (a === ONE) return ZERO;
      hint.push(here); inB.push(b);
      return NET.GATES + inA.push(a) - 1;
    };
    const not = a => { if (a < 0) return a === ONE ? ZERO : ONE; if (!inverse.has(a)) inverse.set(a, nand(a, a)); return inverse.get(a); };
    const and = (a, b) => { const n = nand(a, b); return n < 0 ? not(n) : nand(n, n); };
    const xor = (a, b) => { const n = nand(a, b); return nand(nand(a, n), nand(b, n)); };
    const mux = (select, off, on) => nand(nand(select, on), nand(not(select), off));
    const halves = xs => [xs.slice(0, xs.length >> 1), xs.slice(xs.length >> 1)];
    const all = xs => xs.length === 1 ? xs[0] : and(...halves(xs).map(all));
    const any = lows => lows.length === 1 ? not(lows[0]) : nand(...halves(lows).map(all));                         // OR of active-low lines
    const add = (...xs) => {                                                     // two or three bits → [sum, carry, a ^ b, !(a & b)]
      const [a, b, c = ZERO] = xs.filter(x => x !== ZERO);
      if (b === undefined) return [a, ZERO];
      const g = nand(a, b), p = nand(nand(a, g), nand(b, g));
      if (c === ZERO) return [p, not(g), p, g];
      if (c === ONE) return [not(p), nand(g, not(p)), p, g];
      const h = nand(p, c);
      return [nand(nand(p, h), nand(c, h)), nand(g, h), p, g];
    };
    const [REGS, ALU, MUL, CTL, PCU] = range(5), blocks = [PLAN.REGISTERS, PLAN.ALU, PLAN.MULTIPLIER, PLAN.CONTROL, PLAN.PC];
    const R = range(8, r => word(NET.REG + 16 * r)), PC = word(NET.PC), A = word(NET.A), B = word(NET.B), I = word(NET.INS), M = range(4, k => NET.MEM + k);

    // Decoder: sixteen opcode lines, active low, and the control signals made from them.
    at(CTL, 30, 1);
    const decode = (h, l) => range(4, k => and(k & 2 ? h : not(h), k & 1 ? l : not(l))), high = decode(I[15], I[14]), low = decode(I[13], I[12]), op = bits(k => nand(high[k >> 2], low[k & 3]));
    const useSum = any([op[0], op[1], op[9]]), useShift = any([op[5], op[6]]), useMul = any([op[7], op[8]]), useConst = any([op[10], op[11]]);
    const [subtract, useAnd, useOr, useXor, left, fixed, addConst, upper, load, store, branch, jump] = [1, 2, 3, 4, 5, 8, 9, 11, 12, 13, 14, 15].map(k => not(op[k]));
    const write = and(op[13], op[14]), setZN = nand(I[15], nand(not(I[14]), not(I[13]))), constant = bits(k => I[Math.min(k, 8)]);

    // Signed 16×16 multiplier: a carry-save array with one tile of cells per partial product, and a ripple adder along the top.
    // Its operands are gated, so it only switches when a multiplication is running.
    const operandA = bits(k => { at(ALU, 6 * k + 2, 15); return and(A[k], useMul); });
    const operandB = bits(k => { at(MUL, 0, 2 * k, true); const n = nand(B[k], useMul); at(MUL, 1, 2 * k, true); return nand(n, n); });
    const tile = (i, j, build) => {
      const from = inA.length, result = build();
      for (let g = from; g < inA.length; g++) { const s = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 6, 11][g - from]; hint[g] = { block: MUL, x: 2 + 6 * i + s % 6, y: 2 * j + (s > 5 ? 1 : 0), fixed: true }; }
      return result;
    };
    const partial = (i, j) => { const n = nand(operandA[i], operandB[j]); return (i === 15) !== (j === 15) ? n : nand(n, n); };
    const P = [], array = { from: inA.length, to: 0, operands: [...operandA, ...operandB] };                       // its gates have consecutive numbers, and read nothing else
    let rowSum = bits(i => tile(i, 0, () => partial(i, 0))), rowCarry = bits(() => ZERO);
    P[0] = rowSum[0];
    for (let j = 1; j < 16; j++) {
      const row = bits(i => tile(i, j, () => add(partial(i, j), i < 15 ? rowSum[i + 1] : ZERO, rowCarry[i])));
      rowSum = row.map(r => r[0]); rowCarry = row.map(r => r[1]); P[j] = rowSum[0];
    }
    for (let k = 16, carry = ONE; k < 32; k++) [P[k], carry] = tile(k - 16, 16, () => k < 31 ? add(rowSum[k - 15], rowCarry[k - 16], carry) : [not(xor(rowCarry[15], carry))]);
    array.to = inA.length;

    // Program counter: PC + 1, PC + offset, or a register.
    at(PCU, 56, 2);
    const condition = mux(I[11], mux(I[10], ONE, NET.Z), mux(I[10], NET.C, xor(NET.N, NET.V))), taken = and(branch, xor(condition, I[9])), link = [];
    for (let k = 0, carry = ZERO; k < 16; k++) {
      at(PCU, 4 * k + 1, 3);
      const step = k ? and(taken, constant[k]) : nand(taken, not(I[0]));
      [link[k], carry] = k < 15 ? add(PC[k], step, carry) : [xor(xor(PC[k], step), carry)];
      at(PCU, 4 * k + 1, 1); next[NET.PC + k] = mux(jump, link[k], A[k]);
    }

    // Arithmetic and logic share the first half of each full adder.
    const sum = [], both = [], either = [], differ = []; let carry = subtract, carry15;
    for (let k = 0; k < 16; k++) {
      at(ALU, 6 * k + 3, 4);
      const y = xor(mux(addConst, B[k], constant[k]), subtract); let p, g;
      if (k === 15) carry15 = carry;
      [sum[k], carry, p, g] = add(A[k], y, carry);
      differ[k] = p; both[k] = nand(g, g); either[k] = nand(g, not(p));
    }
    // One right shifter; the word is mirrored before and after for left shifts.
    let shifted = bits(k => { at(ALU, 6 * k + 3, 7); return mux(left, A[k], A[15 - k]); });
    for (let b = 0; b < 4; b++) { const x = shifted; shifted = bits(k => { at(ALU, 6 * k + 3, 8 + b); return mux(I[b], x[k], k + (1 << b) < 16 ? x[k + (1 << b)] : ZERO); }); }
    shifted = shifted.map((x, k) => { at(ALU, 6 * k + 3, 11); return mux(left, x, shifted[15 - k]); });
    // Fixed-point product (12 fraction bits), clipped to the largest number when bits 27–31 disagree.
    at(ALU, 90, 14);
    const top = P.slice(27), overflow = and(nand(...halves(top).map(all)), nand(...halves(top.map(not)).map(all))), clip = not(P[31]);
    const product = bits(k => { at(ALU, 6 * k + 3, 13); return mux(fixed, P[k], k < 15 ? mux(overflow, P[k + 12], clip) : P[31]); });
    // Result bus: nine sources, one of them selected.
    const W = bits(k => {
      at(ALU, 6 * k + 3, 9);
      return any([nand(useSum, sum[k]), nand(useAnd, both[k]), nand(useOr, either[k]), nand(useXor, differ[k]), nand(useShift, shifted[k]), nand(useMul, product[k]),
        nand(useConst, mux(upper, constant[k], k < 8 ? ZERO : I[k - 8])), nand(jump, link[k]), ...(k < 4 ? [nand(load, M[k])] : [])]);
    });
    at(ALU, 88, 6);
    next[NET.Z] = mux(setZN, NET.Z, all(W.map(not))); next[NET.N] = mux(setZN, NET.N, W[15]); next[NET.C] = mux(useSum, NET.C, carry); next[NET.V] = mux(useSum, NET.V, xor(carry15, carry));

    // Register file: every flip-flop either holds or loads the result bus; two 8:1 read ports feed the operand latches.
    const flopRow = r => Math.round(r * 3.75 + 1);
    at(REGS, 60, 14);
    const bank = [and(not(I[11]), write), and(I[11], write)], pick = decode(I[10], I[9]), select = [range(3, b => mux(addConst, I[6 + b], I[9 + b])), range(3, b => I[3 + b])];
    for (let r = 0; r < 8; r++) {
      at(REGS, 60, flopRow(r) + 1); const enable = and(bank[r >> 2], pick[r & 3]);
      for (let k = 0; k < 16; k++) { at(REGS, 4 * k + 2, flopRow(r) + 0.6); next[R[r][k]] = mux(enable, R[r][k], W[k]); }
    }
    [A, B].forEach((latch, port) => latch.forEach((n, k) => {
      let level = R.map(r => r[k]);
      for (let b = 0; b < 3; b++) level = range(level.length >> 1, i => {
        at(REGS, 4 * k + 1 + 2 * port, flopRow((i + 0.5) * (2 << b) - 0.5) + 0.8);
        return mux(select[port][b], level[2 * i], level[2 * i + 1]);
      });
      next[n] = level[0];
    }));
    const nGates = inA.length, nNets = NET.GATES + nGates;

    /* 2. Placement. Cells start near where the schematic wants them and are then shuffled by simulated annealing to shorten the wiring. */
    const pinNet = [], pinU = [], pinV = [], pin = (net, u, v) => { pinU.push(u); pinV.push(v); return pinNet.push(net) - 1; };
    const TAKEN = 1 << 20, sites = blocks.map(b => new Int32Array(b.cols * b.rows).fill(-1)), siteOf = new Int32Array(nGates), driver = new Int32Array(nNets).fill(-1);
    const mirror = (row, dv) => row & 1 ? 10 - dv : dv;                          // rows are mirrored in pairs so that neighbours share a supply rail
    const flops = [], placeFlop = (i, block, col, row) => {
      const p = blocks[block], u = p.u + 4 * col, v = p.v + 10 * row; sites[block].fill(TAKEN, row * p.cols + col, row * p.cols + col + 4);
      pin(next[i], u + 1, v + mirror(row, 3)); driver[i] = pin(i, u + 13, v + mirror(row, 6)); flops[i] = { u, v, row, clock: pin(NET.CLK, u + 6, v + mirror(row, 5)) };
    };
    for (let k = 0; k < 16; k++) { R.forEach((r, n) => placeFlop(r[k], REGS, 4 * k, flopRow(n))); placeFlop(PC[k], PCU, 4 * k, 2); placeFlop(A[k], ALU, 6 * k, 0); placeFlop(B[k], ALU, 6 * k, 1); }
    for (let k = 0; k < 4; k++) placeFlop(NET.Z + k, CTL, 44 + 5 * k, 0);
    const { ROM, RAM } = PLAN, trackA = k => 259 + k, trackB = k => 282 + k, romEdge = ROM.v - 2, ramEdge = RAM.v - 2, romPins = [], ramPins = [];
    for (let k = 0; k < 8; k++) romPins.push(pin(PC[k], ROM.u + 8 + 4 * k, romEdge));
    for (let k = 0; k < 16; k++) driver[I[k]] = pin(I[k], ROM.u + 44 + 4 * k, romEdge);
    for (let k = 0; k < 12; k++) ramPins.push(pin(A[k], trackA(k), ramEdge));
    for (let k = 0; k < 4; k++) { pin(B[k], trackB(k), ramEdge); driver[M[k]] = pin(M[k], trackB(6 + 2 * k), ramEdge); }
    pin(store, SPINE - 2, ramEdge); pin(NET.CLK, SPINE, ramEdge); driver[NET.CLK] = pin(NET.CLK, SPINE, -20);
    const gatePin = pinNet.length;
    for (let g = 0; g < nGates; g++) { pin(inA[g]); pin(inB[g]); driver[NET.GATES + g] = pin(NET.GATES + g); }
    const put = (g, s) => {
      const b = hint[g].block, p = blocks[b], row = s / p.cols | 0, u = p.u + 4 * (s % p.cols), v = p.v + 10 * row, q = gatePin + 3 * g;
      siteOf[g] = s; sites[b][s] = g;
      pinU[q] = u; pinV[q] = v + mirror(row, 3); pinU[q + 1] = u + 1; pinV[q + 1] = v + mirror(row, 6); pinU[q + 2] = u + 2; pinV[q + 2] = v + mirror(row, 4);
    };
    for (const pass of [true, false]) hint.forEach(({ block, x, y, fixed }, g) => {
      if (fixed !== pass) return;
      const { cols, rows } = blocks[block], free = sites[block]; let best = -1, near = Infinity;
      for (let r = 0, s = 0; r < rows; r++) for (let c = 0; c < cols; c++, s++) { const d = Math.abs(c - x) + 2.5 * Math.abs(r - Math.floor(y)); if (free[s] < 0 && d < near) { near = d; best = s; } }
      put(g, best);
    });
    const start = new Int32Array(nNets + 1), pinsOf = new Int32Array(pinNet.length);                               // the pins of net n are pinsOf[start[n] … start[n + 1])
    for (const n of pinNet) start[n + 1]++;
    for (let n = 0; n < nNets; n++) start[n + 1] += start[n];
    { const fill = start.slice(); pinNet.forEach((n, p) => { pinsOf[fill[n]++] = p; }); }
    const span = n => {                                                          // half the perimeter of the net's bounding box
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let i = start[n]; i < start[n + 1]; i++) { const u = pinU[pinsOf[i]], v = pinV[pinsOf[i]]; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
      return u1 - u0 + v1 - v0;
    };
    const loose = range(nGates).filter(g => !hint[g].fixed), MOVES = 700000, seen = new Int32Array(nNets), touched = [];
    for (let k = 1; k <= MOVES; k++) {
      const cool = (1 - k / MOVES) ** 2, reach = 3 + 40 * cool, g = loose[random() * loose.length | 0], b = hint[g].block, { cols, rows } = blocks[b], home = siteOf[g];
      const x = home % cols + Math.round((random() * 2 - 1) * reach), y = (home / cols | 0) + Math.round((random() - 0.5) * 0.8 * reach), site = y * cols + x;
      if (x < 0 || x >= cols || y < 0 || y >= rows || site === home) continue;
      const other = sites[b][site];
      if (other >= 0 && (other === TAKEN || hint[other].fixed)) continue;
      let change = 0; touched.length = 0;
      for (const c of other < 0 ? [g] : [g, other]) for (const n of [inA[c], inB[c], NET.GATES + c]) if (seen[n] !== k) { seen[n] = k; touched.push(n); change -= span(n); }
      sites[b][home] = -1; put(g, site); if (other >= 0) put(other, home);
      for (const n of touched) change += span(n);
      if (change > 0 && random() >= Math.exp(-change / (14 * cool + 1e-3))) { sites[b][site] = -1; put(g, home); if (other >= 0) put(other, site); }
    }

    /* 3. Routing. Four signal layers, alternately north–south and east–west. Each pin is joined to its net by A*; a path that has no choice
          but to cross other nets rips them up, and they are routed again. */
    const GU = DIE.w, LS = GU * DIE.h, FREE = -1, BLOCKED = 32767, own = new Int16Array(4 * LS).fill(FREE), fixedNode = new Uint8Array(4 * LS), inTree = new Uint8Array(4 * LS);
    const cost = new Float32Array(4 * LS), visit = new Int32Array(4 * LS), back = new Int32Array(4 * LS);
    const node = (l, u, v) => l * LS + (v - DIE.v) * GU + u - DIE.u, nodeU = n => n % GU + DIE.u, nodeV = n => (n / GU | 0) % DIE.h + DIE.v;
    const claim = (n, net) => { own[n] = net; fixedNode[n] = 1; }, pinNode = p => node(0, pinU[p], pinV[p]), fence = (l, u, v) => { if (own[node(l, u, v)] === FREE) claim(node(l, u, v), BLOCKED); };
    pinNet.forEach((net, p) => claim(pinNode(p), net));
    // Supply: straps on the top layer drop pillars to the rails between the rows, alternately power and ground.
    const straps = range(14, k => ({ v: 40 * k + 10 * (k & 1), rail: k & 1 })), pillars = [];
    for (const { v, rail } of straps) for (const b of blocks) if (v >= b.v && v <= b.v + 10 * b.rows) for (let u = b.u + 3; u < b.u + 4 * b.cols; u += 32) {
      if (range(4).some(l => own[node(l, u, v)] !== FREE)) continue;
      for (let l = 0; l < 4; l++) fence(l, u, v);
      pillars.push({ u, v, rail });
    }
    // The channel between the blocks is kept for the operand buses and the clock; everything else crosses underneath.
    const trunks = new Map([[NET.CLK, SPINE], ...A.map((n, k) => [n, trackA(k)]), ...B.map((n, k) => [n, trackB(k)])]);
    for (const [net, u] of trunks) for (let v = -20; v <= ramEdge; v++) claim(node(2, u, v), net);
    for (let v = -20; v < RAM.v; v++) for (let u = 256; u < 300; u++) { fence(2, u, v); fence(3, u, v); }
    for (const b of [ROM, RAM]) for (let v = b.v; v < b.v + b.size; v++) for (let u = b.u; u < b.u + b.size; u++) for (let l = 0; l < 4; l++) fence(l, u, v);

    const heapKey = new Float32Array(1 << 20), heapNode = new Int32Array(1 << 20); let heap = 0, stamp = 0;
    const push = (key, n) => { let i = heap++; for (let p; i && heapKey[p = (i - 1) >> 1] > key; i = p) { heapKey[i] = heapKey[p]; heapNode[i] = heapNode[p]; } heapKey[i] = key; heapNode[i] = n; };
    const pop = () => {
      const first = heapNode[0], key = heapKey[--heap], n = heapNode[heap]; let i = 0;
      for (let c; (c = 2 * i + 1) < heap; i = c) { if (c + 1 < heap && heapKey[c + 1] < heapKey[c]) c++; if (heapKey[c] >= key) break; heapKey[i] = heapKey[c]; heapNode[i] = heapNode[c]; }
      heapKey[i] = key; heapNode[i] = n; return first;
    };
    const search = (net, goal, tree, rip) => {                                   // cheapest path between a pin and the net's tree, listed from the tree outwards
      const gu = nodeU(goal), gv = nodeV(goal); let tu = 0, tv = 0, near = Infinity;
      for (const n of tree) { const d = Math.abs(nodeU(n) - gu) + Math.abs(nodeV(n) - gv) + (n / LS | 0); if (d < near) { near = d; tu = nodeU(n); tv = nodeV(n); } }
      const far = near > 70, step = far ? [1.8, 1.8, 1, 1] : [1, 1, 1.2, 1.2], slack = rip ? 60 : 24;           // long connections climb to the upper layers
      const u0 = Math.min(gu, tu) - slack, u1 = Math.max(gu, tu) + slack, v0 = Math.min(gv, tv) - slack, v1 = Math.max(gv, tv) + slack;
      const reach = (n, from, c) => {
        const o = own[n]; if (o !== FREE && o !== net) { if (fixedNode[n] || !rip) return; c += 30; }
        if (visit[n] === -stamp || (visit[n] === stamp && cost[n] <= c)) return;
        visit[n] = stamp; cost[n] = c; back[n] = from; push(c + (Math.abs(nodeU(n) - tu) + Math.abs(nodeV(n) - tv)) * 1.0001, n);
      };
      heap = 0; stamp++; reach(goal, -1, 0);
      while (heap) {
        const n = pop(); if (visit[n] === -stamp) continue;
        if (inTree[n]) { const path = []; for (let m = n; m >= 0; m = back[m]) path.push(m); return path; }
        visit[n] = -stamp;
        const l = n / LS | 0, u = nodeU(n), v = nodeV(n), c = cost[n];
        if (l & 1) { if (u > u0) reach(n - 1, n, c + step[l]); if (u < u1) reach(n + 1, n, c + step[l]); }
        else { if (v > v0) reach(n - GU, n, c + step[l]); if (v < v1) reach(n + GU, n, c + step[l]); }
        if (l < 3) reach(n + LS, n, c + 2.6);
        if (l > 0) reach(n - LS, n, c + 2.6);
      }
      return null;
    };
    const routes = [], queue = range(nNets).filter(n => start[n + 1] - start[n] > 1).sort((a, b) => trunks.has(b) - trunks.has(a) || span(a) - span(b) || a - b);
    for (const net of queue) {                                                   // grows while it is being read: ripped-up nets go to the back
      const root = pinNode(driver[net]), tree = [root], paths = routes[net] = [];
      inTree[root] = 1;
      const commit = path => { for (const n of path) { if (!inTree[n]) { inTree[n] = 1; tree.push(n); } own[n] = net; } paths.push(path); };
      if (trunks.has(net)) {
        const trunk = range(ramEdge + 21, i => node(2, trunks.get(net), i - 20));
        for (const n of trunk) inTree[n] = 1; inTree[root] = 0;
        const way = search(net, root, trunk, true).reverse(), k = trunk.indexOf(way[way.length - 1]);
        for (const n of trunk) inTree[n] = 0; inTree[root] = 1;
        commit(way); for (const arm of [trunk.slice(k), trunk.slice(0, k + 1).reverse()]) if (arm.length > 1) { arm.trunk = true; commit(arm); }
      }
      const loads = range(start[net + 1] - start[net], i => pinNode(pinsOf[start[net] + i])).filter(n => n !== root), away = n => Math.abs(nodeU(n) - nodeU(root)) + Math.abs(nodeV(n) - nodeV(root));
      for (const p of loads.sort((a, b) => away(a) - away(b) || a - b)) {
        if (inTree[p]) continue;
        let path = search(net, p, tree, false);
        if (!path && (path = search(net, p, tree, true))) for (const n of path) {
          const o = own[n]; if (o === FREE || o === net) continue;
          for (const q of routes[o]) for (const m of q) if (!fixedNode[m]) own[m] = FREE;
          routes[o] = null; queue.push(o);
        }
        if (path) commit(path);                                                  // or the pin stays loose, and the last check but one would find it
      }
      for (const n of tree) inTree[n] = 0;
    }

    /* 4. Geometry. Every straight run of metal and every stack of vias becomes a box that knows its net and its distance from the driver. */
    const foot = [], netOf = [], level = [], along = [], WIDTH = [0.26, 0.26, 0.3, 0.36], STACK = 0.24, distance = cost, reachPin = new Float32Array(pinNet.length);
    const [WEST, EAST, SOUTH, NORTH, DOWN, UP, STILL] = range(7);
    // Layers: 0 cells, 1 supply rails, 2–5 signal metal, 6 supply straps. A box between two layers fills the gap from the top of one to the bottom of the other.
    const box = (kind, net, u0, v0, u1, v1, lo, hi = lo, d = 0, length = 0, heading = STILL) => { foot.push(u0, v0, u1, v1); netOf.push(net); level.push(lo, hi, heading, kind); along.push(d, length); };
    const post = (kind, net, u, v, r, ...rest) => box(kind, net, u - r, v - r, u + r, v + r, ...rest);
    routes.forEach((paths, net) => {
      const root = driver[net], spine = net === NET.CLK ? 0.5 : 0; distance[pinNode(root)] = 1;
      post(KIND.VIA, net, pinU[root], pinV[root], STACK, 0, 2, 0, 1, UP);
      for (const q of paths) if (q.trunk) {                                      // cut a trunk where its last branch leaves
        const index = new Map(q.map((n, i) => [n, i])); q.length = 1 + Math.max(0, ...paths.map(p => p !== q && index.get(p[0]) || 0));
      }
      for (const q of paths) for (let i = 0, j; i + 1 < q.length; i = j) {
        const step = q[i + 1] - q[i]; for (j = i + 1; q[j + 1] - q[j] === step;) j++;
        for (let k = i + 1; k <= j; k++) distance[q[k]] = distance[q[i]] + k - i;
        const a = q[step > 0 ? i : j], b = q[step > 0 ? j : i], l = a / LS | 0, d = distance[q[i]];
        if (Math.abs(step) === LS) { post(KIND.VIA, net, nodeU(a), nodeV(a), STACK, 2 + l, 2 + (b / LS | 0), d, j - i, step > 0 ? UP : DOWN); continue; }
        const w = l === 2 && spine || WIDTH[l], end = WIDTH[l], ew = l & 1;
        box(KIND.WIRE, net, nodeU(a) - (ew ? end : w), nodeV(a) - (ew ? w : end), nodeU(b) + (ew ? end : w), nodeV(b) + (ew ? w : end), 2 + l, 2 + l, d, j - i,
          ew ? (step > 0 ? EAST : WEST) : (step > 0 ? NORTH : SOUTH));
      }
      for (let i = start[net]; i < start[net + 1]; i++) {
        const p = pinsOf[i]; if (p === root) continue;
        reachPin[p] = distance[pinNode(p)] + 1; post(KIND.VIA, net, pinU[p], pinV[p], STACK, 0, 2, reachPin[p] - 1, 1, DOWN);
      }
    });
    const supply = rail => nNets + rail, wordLine = row => nNets + 2 + row, bitLine = col => nNets + 66 + col;     // extra net numbers for what is not a gate output
    for (const b of blocks) for (let r = 0; r <= b.rows; r++) box(KIND.SUPPLY, supply((b.v / 10 + r) & 1), b.u - 2, b.v + 10 * r - 0.7, b.u + 4 * b.cols + 1, b.v + 10 * r + 0.7, 1);
    for (const { v, rail } of straps) box(KIND.SUPPLY, supply(rail), -14, v - 1.3, 706, v + 1.3, 6);
    for (const { u, v, rail } of pillars) post(KIND.SUPPLY, supply(rail), u, v, 0.4, 1, 6);
    blocks.forEach((b, i) => sites[i].forEach((g, s) => {
      if (g >= nGates) return;                                                   // taken by a flip-flop
      const row = s / b.cols | 0, u = b.u + 4 * (s % b.cols), v = b.v + 10 * row;
      box(g < 0 ? KIND.FILLER : KIND.NAND, g < 0 ? s : NET.GATES + g, u - 0.9, v + 0.8, u + 2.9, v + 9.2, 0, 0, row & 1);
    }));
    flops.forEach(({ u, v, row }, i) => box(KIND.FLOP, i, u - 0.9, v + 0.8, u + 14.9, v + 9.2, 0, 0, row & 1));
    box(KIND.DIE, 0, DIE.u, DIE.v, DIE.u + DIE.w, DIE.v + DIE.h, 0); box(KIND.PACKAGE, 0, -9000, -9000, 9700, 9900, 0);
    for (const kind of ['ROM', 'RAM']) { const b = PLAN[kind]; box(KIND[kind], 0, b.u, b.v, b.u + b.size, b.v + b.size, 0); }
    for (let i = 0; i < 128; i++) {
      const v = RAM.v + 2.5 * i + 0.02, u = RAM.u + 2.5 * i + 0.02;
      box(KIND.MEMORY_LINE, wordLine(63 - (i >> 1)), RAM.u - 6, v - 0.1, RAM.u + RAM.size + 2, v + 0.1, 3);
      box(KIND.MEMORY_LINE, bitLine(i >> 1), u - 0.1, RAM.v - 3, u + 0.1, RAM.v + RAM.size + 2, 2);
    }
    const engrave = (text, u, v, size, layer, beside) => [...text].forEach((letter, n) => (GLYPHS[letter] ?? '').split(' ').forEach(stroke => {   // one box per straight piece, from end to end, and a dark one under it
      const points = (stroke.match(/../g) ?? []).map(([x, y]) => [u + size * (6 * n + +x), v + size * +y]);
      points.slice(1).forEach((q, i) => { for (const under of [0, 1]) box(KIND.SIGN, under, ...points[i], ...q, layer, layer, beside, +(text === 'FRAME BUFFER')); });       // the name the tour shows first
    }));
    for (const sign of SIGNS) engrave(...sign, 6, 0);
    LAYERS.forEach((text, i) => engrave(text, SPINE + 24, -16, 5.5, i && i + 1, 1));
    const pad = (u, v) => { for (let l = 2; l < 7; l++) post(KIND.PAD, 0, u, v, 11, l); post(KIND.PAD, 0, u, v, 9.5, 0, 6); };        // all layers of metal, joined, to take the force of bonding
    for (let k = 0; k < 21; k++) for (const v of [DIE.v + 16, DIE.v + DIE.h - 16]) pad(DIE.u + 32 + 36 * k, v);
    for (let k = 0; k < 25; k++) for (const u of [DIE.u + 16, DIE.u + DIE.w - 16]) pad(u, DIE.v + 52 + 36 * k);

    // In square tiles, so that those out of sight need not be drawn, and each tile in three parts: what shines, vias, the rest. Long boxes are in tiles of their own.
    // Within a part from the top layer down, so that seen from above most of what is hidden is never shaded.
    const TILE = 160, LIT = 0, VIAS = 1, REST = 2, tiles = [], edges = i => foot.slice(4 * i, 4 * i + 4);
    const tileOf = netOf.map((_, i) => {
      const [u0, v0, u1, v1] = edges(i), kind = level[4 * i + 3], part = kind === KIND.WIRE || kind === KIND.MEMORY_LINE || kind === KIND.RAM ? LIT : kind === KIND.VIA ? VIAS : REST;
      return part + 3 * (Math.max(u1 - u0, v1 - v0) > TILE || along[2 * i] && kind === KIND.SIGN ? 0 : 1 + Math.floor((u0 + u1 - 2 * DIE.u) / 2 / TILE) + 8 * Math.floor((v0 + v1 - 2 * DIE.v) / 2 / TILE));
    });
    const order = netOf.map((_, i) => i).sort((a, b) => tileOf[a] - tileOf[b] || level[4 * b + 1] - level[4 * a + 1] || a - b), sorted = (list, size) => order.flatMap(i => list.slice(size * i, size * i + size));
    order.forEach((i, at) => {
      const id = tileOf[i], [u0, v0, u1, v1] = edges(i); let t = tiles[tiles.length - 1];
      if (t?.id !== id) tiles.push(t = { id, part: id % 3, long: id < 3, start: at, end: at, u0, v0, u1, v1 });
      t.end++; t.u0 = Math.min(t.u0, u0); t.v0 = Math.min(t.v0, v0); t.u1 = Math.max(t.u1, u1); t.v1 = Math.max(t.v1, v1);
    });

    /* 5. Static timing: the latest moment each net can still change after a clock edge, counting one unit per track of wire. */
    const GATE = 8, MEMORY = 60, launch = Float32Array.from(flops, f => reachPin[f.clock] + GATE), latest = new Float32Array(nNets);
    latest.set(launch);
    const arrival = pins => Math.max(...pins.map(p => latest[pinNet[p]] + reachPin[p])) + MEMORY, fetch = arrival(romPins), access = arrival(ramPins);
    latest.fill(fetch, NET.INS, NET.GATES); latest.fill(access, NET.MEM, NET.MEM + 4);
    const delayA = Float32Array.from(inA, (_, g) => reachPin[gatePin + 3 * g]), delayB = Float32Array.from(inB, (_, g) => reachPin[gatePin + 3 * g + 1]);
    for (let g = 0; g < nGates; g++) latest[NET.GATES + g] = Math.max(latest[inA[g]] + delayA[g], latest[inB[g]] + delayB[g]) + GATE;
    return {
      nGates, nNets, inA: Uint16Array.from(inA), inB: Uint16Array.from(inB), next, store, array, product: Uint16Array.from(P),
      delayA, delayB, launch, fetch, access, gateDelay: GATE, period: Math.ceil(latest.reduce((a, b) => Math.max(a, b))), tiles,
      boxes: { foot: Float32Array.from(sorted(foot, 4)), net: Uint16Array.from(sorted(netOf, 1)), level: Uint8Array.from(sorted(level, 4)), along: Float32Array.from(sorted(along, 2)) },
      pins: { net: Uint16Array.from(pinNet), u: Int16Array.from(pinU), v: Int16Array.from(pinV) },
    };
  };

  /* ── the instruction set ──────────────────────────────────────────────────── */
  // op rd, ra, rb  |  op rd, #imm9  |  bcc offset9. Sixteen bits: op[15:12] rd[11:9] ra[8:6] rb[5:3]. MLF is a fixed-point multiply.
  const OPS = ['ADD', 'SUB', 'AND', 'OR', 'XOR', 'SHL', 'SHR', 'MUL', 'MLF', 'ADDI', 'LDI', 'LUI', 'LD', 'ST', 'B', 'JAL'], CONDITIONS = ['', 'NV', 'EQ', 'NE', 'HS', 'LO', 'LT', 'GE'];
  const signed = x => (x << 16) >> 16;
  // Registers, flags, operand latches, the word last read, and for the picture: which cells were written and which instructions fetched.
  const newMachine = pc => ({
    pc, r: new Uint16Array(8), z: 0, n: 0, c: 0, v: 0, a: 0, b: 0, data: 0, ram: new Uint8Array(4096), count: 0, written: new Uint8Array(4096), fetched: new Uint8Array(256),
  });

  const twin = m => ({ ...m, r: m.r.slice(), ram: m.ram.slice(), written: m.written.slice(), fetched: m.fetched.slice() });

  // One instruction as a programmer sees it, written from the list above rather than from the netlist: the reference the gates are held to.
  const execute = (m, rom) => {
    const w = rom[m.pc & 255], op = w >> 12, rd = w >> 9 & 7, imm = (w << 23) >> 23, A = m.a = m.r[op === 9 ? rd : w >> 6 & 7], B = m.b = m.r[w >> 3 & 7], at = A & 4095;
    let W = 0, pc = m.pc + 1;
    m.data = m.ram[at]; m.count++; m.fetched[m.pc & 255] = 1;
    switch (op) {
      case 0: case 1: case 9: {
        const y = (op === 9 ? imm : op ? ~B : B) & 0xFFFF, t = A + y + (op === 1 ? 1 : 0);
        W = t & 0xFFFF; m.c = t >> 16; m.v = ((A ^ W) & (y ^ W)) >> 15; break;
      }
      case 2: W = A & B; break;
      case 3: W = A | B; break;
      case 4: W = A ^ B; break;
      case 5: W = A << (w & 15) & 0xFFFF; break;
      case 6: W = A >>> (w & 15); break;
      case 7: W = signed(A) * signed(B) & 0xFFFF; break;
      case 8: W = clamp((signed(A) * signed(B)) >> 12, -32768, 32767) & 0xFFFF; break;
      case 10: W = imm & 0xFFFF; break;
      case 11: W = (w & 255) << 8; break;
      case 12: W = m.data; break;
      case 13: m.ram[at] = B & 15; m.written[at] = 1; break;
      case 14: if ([1, m.z, m.c, m.n ^ m.v][rd >> 1] ^ rd & 1) pc = m.pc + imm; break;
      case 15: W = pc & 0xFFFF; pc = A; break;
    }
    if (op < 10) { m.z = W === 0 ? 1 : 0; m.n = W >> 15; }
    if (op !== 13 && op !== 14) m.r[rd] = W;
    m.pc = pc & 0xFFFF;
  };

  const assemble = text => {
    const labels = new Map(), lines = [];
    for (const raw of text.split('\n')) {
      const [, label, code] = raw.replace(/;.*/, '').match(/^\s*(?:(\w+):)?\s*(.*?)\s*$/);
      if (label) labels.set(label, lines.length);
      if (code) lines.push(code);
    }
    const rom = new Uint16Array(256);
    lines.forEach((line, pc) => {
      const [word, ...args] = line.split(/[\s,]+/), name = word.toUpperCase(), [p, q, r] = args.map(t => labels.has(t) ? labels.get(t) - pc : +t.replace(/[[\]r#]/g, ''));
      const condition = name[0] === 'B' ? CONDITIONS.indexOf(name.slice(1)) : -1, op = condition < 0 ? OPS.indexOf(name) : 14;
      if (op < 0) throw new Error(`unknown instruction: ${line}`);
      rom[pc] = op << 12 | (op === 14 ? condition << 9 | p & 511 : op === 13 ? q << 6 | p << 3 : op > 8 && op < 12 ? p << 9 | q & 511 : p << 9 | q << 6 | (op === 5 || op === 6 ? r : r << 3));
    });
    return { rom, labels };
  };
  const disassemble = w => {
    const op = w >> 12, d = `R${w >> 9 & 7}`, a = `R${w >> 6 & 7}`, b = `R${w >> 3 & 7}`, imm = (w << 23) >> 23, name = OPS[op];
    if (op === 14) return `B${CONDITIONS[w >> 9 & 7]} ${imm < 0 ? '−' : '+'}${Math.abs(imm)}`;
    return `${name} ` + (op === 13 ? `${b}, [${a}]` : op === 12 ? `${d}, [${a}]` : op === 15 ? `${d}, ${a}` : op > 8 && op < 12 ? `${d}, #${imm}` : `${d}, ${a}, ${op === 5 || op === 6 ? `#${w & 15}` : b}`);
  };

  const { rom, labels } = assemble(`
    ; Mandelbrot set. r0 cell, r1 + i·r2 = c, r3 + i·r4 = z, r7 = turns left. Twelve fraction bits.
    mandelbrot: ldi  r0, #0
            lui  r2, #0x15
            addi r2, #0xE0          ; top edge, +1.37
    row:    lui  r1, #0xDD
            addi r1, #0x3C          ; left edge, −2.17
    cell:   shl  r3, r1, #0         ; z = c
            shl  r4, r2, #0
            ldi  r7, #-32
    turn:   mlf  r5, r3, r3
            mlf  r6, r4, r4
            mlf  r4, r3, r4
            add  r3, r5, r6
            shr  r3, r3, #14        ; |z|² ≥ 4 ?
            bne  escaped
            add  r4, r4, r4
            add  r4, r4, r2         ; y ← 2xy + cy
            sub  r3, r5, r6
            add  r3, r3, r1         ; x ← x² − y² + cx
            addi r7, #1
            bne  turn
            b    store              ; still here after 32 turns: 0, inside
    escaped: shl r3, r7, #0
            addi r3, #17
            blt  store              ; 0–14 turns: keep the number
            ldi  r7, #15            ; more: 15
    store:  st   r7, [r0]           ; the memory keeps four bits
            addi r0, #1
            addi r1, #176
            shl  r3, r0, #10        ; end of a row of 64 ?
            bne  cell
            addi r2, #-176
            shl  r3, r0, #4         ; end of 4,096 cells ?
            bne  row
    stop:   b    stop

    ; Sieve of Eratosthenes. Cell n becomes 8 when n proves to be prime, and 1, 2 or 3 when a prime strikes it out.
    sieve:  ldi  r4, #8
            ldi  r5, #1
            ldi  r1, #1
    number: addi r1, #1
            shl  r3, r1, #4         ; end of 4,096 cells ?
            beq  done
            ld   r3, [r1]
            or   r3, r3, r3
            bne  number             ; struck out
            st   r4, [r1]
            shr  r3, r1, #6
            bne  number             ; p² is past the end
            mul  r2, r1, r1         ; multiples from p²
    strike: st   r5, [r2]
            add  r2, r2, r1
            shr  r3, r2, #12
            beq  strike
            addi r5, #1             ; three colours in turn
            shl  r3, r5, #14
            bne  number
            ldi  r5, #1
            b    number
    done:   b    done

    ; Conway's Life on a torus. Bit 3 is alive; every live cell adds one to the low bits of its eight neighbours.
    life:   ldi  r4, #8
            ldi  r7, #7
            ldi  r5, #0
            lui  r2, #0x62
            addi r2, #0x55
            ldi  r0, #0
    soup:   mul  r6, r6, r2         ; linear congruential generator
            addi r6, #41
            shr  r3, r6, #14
            st   r5, [r0]
            bne  empty
            st   r4, [r0]
    empty:  addi r0, #1
            shl  r3, r0, #4
            bne  soup
    count:  ld   r1, [r0]
            and  r1, r1, r4
            beq  dead
            addi r0, #-65
            ${[1, 1, 62, 2, 62, 1, 1, -65].map(next => `ld r3, [r0]\naddi r3, #1\nst r3, [r0]\naddi r0, #${next}`).join('\n')}
    dead:   addi r0, #1
            shl  r3, r0, #4
            bne  count
    update: ld   r1, [r0]
            shr  r3, r1, #3
            or   r3, r3, r1
            and  r3, r3, r7
            addi r3, #-3            ; lives if (count | alive) = 3
            st   r5, [r0]
            bne  after
            st   r4, [r0]
    after:  addi r0, #1
            shl  r3, r0, #4
            bne  update
            b    count`);

  /* ── simulating the gates ─────────────────────────────────────────────────── */
  // The gate itself is a shader, so that it can be changed while the machine runs. The simulators ask it for its answers when they are made.
  const gate = E.shader('chip.gate', `
    out vec4 o;
    // Everything this computer does is this one gate, thousands of times over.
    void main(){
      int NAND[4] = int[4](1, 1, 1, 0);   // what it answers to the inputs 00, 01, 10 and 11
      o = vec4(NAND[int(gl_FragCoord.x)]);
    }`);
  gate.apart = 'the gate you can edit';                                          // what the checks that ask it are said to have run: it draws nothing
  let answers = [], intact = true;                                               // −1 for a one, so that 32 gates can be worked out at once; and whether it is a NAND
  const askGate = () => {
    const t = E.target({ w: 4, h: 1, fmt: 'rgba32f', filter: 'nearest' }); E.pass(gate, {}, t);
    const said = E.read(t); t.free(); answers = [0, 1, 2, 3].map(i => said[4 * i] > 0.5 ? -1 : 0); intact = answers.join() === '-1,-1,-1,0';
  };
  const takeDown = (m, bus) => {                                                 // the state of machine m as the nets hold it; bus(at, n) reads n of them as a number
    m.r.forEach((_, r) => { m.r[r] = bus(16 * r, 16); });
    Object.assign(m, { pc: bus(NET.PC, 16), a: bus(NET.A, 16), b: bus(NET.B, 16), z: bus(NET.Z, 1), n: bus(NET.N, 1), c: bus(NET.C, 1), v: bus(NET.V, 1) });
  };
  // The fastest clock: 32 half-cycles per sweep. The emulator runs sixteen instructions ahead and leaves the machine's state at each half-cycle, one
  // bit of a 32-bit word per half-cycle. One pass over the netlist then evaluates all 32 at once, and every next state the gates compute must
  // be the state the emulator went to. If they all match, induction says the gates alone would have got there: exact, and 32 times faster.
  const parallelGates = (chip, program = rom) => {
    const { inA, inB, next, nNets } = chip, v = new Int32Array(nNets), last = new Uint8Array(nNets), G = NET.GATES, EVEN = 0x55555555;
    const ones = x => { x -= x >>> 1 & EVEN; x = (x & 0x33333333) + (x >>> 2 & 0x33333333); return Math.imul(x + (x >>> 4) & 0x0F0F0F0F, 0x01010101) >>> 24; };
    const sim = { v, last, toggles: new Uint32Array(nNets), high: new Uint32Array(nNets), sampled: 0, wrong: 0, checked: 0 };     // checked, wrong: state bits compared, and found to differ
    askGate();
    // The gates from g on, in netlist order. In two functions, because V8 makes the first a fifth faster when it stands alone.
    const nand = (g, end) => { for (; g < end; g++) v[G + g] = ~(v[inA[g]] & v[inB[g]]); };
    const other = (g, end) => { for (const [p, q, r, s] = answers; g < end; g++) { const a = v[inA[g]], b = v[inB[g]]; v[G + g] = ~a & (~b & p | b & q) | a & (~b & r | b & s); } };
    const ask = (g, end) => intact ? nand(g, end) : other(g, end);
    sim.sweep = () => ask(0, inA.length);
    // The state of machine m as pattern p, in the layout the transposition below expects.
    const snapshot = (m, p) => {
      for (let i = 0; i < 4; i++) v[32 * i + p] = m.r[2 * i] | m.r[2 * i + 1] << 16;
      v[128 + p] = m.pc; v[160 + p] = (m.z | m.n << 1 | m.c << 2 | m.v << 3) << 16; v[192 + p] = program[m.pc & 255];
    };
    const stateBit = (m, i) => i < NET.PC ? m.r[i >> 4] >> (i & 15) & 1 : i < NET.Z ? m.pc >> i - NET.PC & 1 : i === NET.Z ? m.z : i === NET.N ? m.n : i === NET.C ? m.c : m.v;
    const transpose = () => {
      for (let f = 0; f < G; f += 32) for (let j = 16, k = 0x0000FFFF; j; j >>= 1, k ^= k << j) for (let r = 0; r < 32; r = r + j + 1 & ~j) {
        const t = (v[f + r] >>> j ^ v[f + r + j]) & k; v[f + r + j] ^= t; v[f + r] ^= t << j;
      }
    };
    sim.burst = (m, count, sample) => {                                          // up to sixteen instructions; unused patterns repeat the last one
      const used = 2 * count, end = used - 1, mask = -1 >>> 32 - used; let stores = 0;
      v.fill(0, 0, G);
      for (let p = 0; p < used; p += 2) {
        snapshot(m, p); snapshot(m, p + 1);
        if (v[192 + p] >> 12 === 13) stores |= 3 << p;
        v[128 + p] |= m.a << 16; v[160 + p] |= m.b | m.ram[m.a & 4095] << 20;                          // first half: operands of the instruction before
        execute(m, program);
        v[129 + p] |= m.a << 16; v[161 + p] |= m.b | m.data << 20 | 1 << 24;                           // second half: its own
      }
      for (let f = 0; f < G; f += 32) v.fill(v[f + end], f + used, f + 32);
      transpose(); sim.sweep();
      for (let i = 0; i < NET.FLOPS; i++) {                                      // operand latches change after even half-cycles, all other flip-flops after odd ones
        const latch = i >= NET.A && i < NET.Z, after = latch ? v[i] >>> 1 : v[i] >>> 1 & ~(1 << end) | stateBit(m, i) << end;
        const differ = (v[next[i]] ^ after) & (latch ? EVEN : EVEN << 1) & mask;
        if (differ) sim.wrong += ones(differ);
      }
      sim.wrong += ones((v[chip.store] ^ stores) & mask); sim.checked += count * NET.FLOPS + used;
      if (!sample) return;
      for (let i = 0; i < nNets; i++) { const x = v[i]; sim.toggles[i] += ones(x ^ (x << 1 | last[i])); sim.high[i] += ones(x & mask); last[i] = x >>> 31; }
      sim.sampled += used;
    };
    // Every net of a machine that has just begun an instruction, in bit 0.
    sim.settle = m => { v.fill(0, 0, G); snapshot(m, 0); v[128] |= m.a << 16; v[160] |= m.b | m.ram[m.a & 4095] << 20; transpose(); sim.sweep(); };

    // The gates on their own, one instruction after another: what they answer becomes the state, right or wrong. Each is asked once: first those that
    // fetch the operands, then, with the operands latched, the rest. The array of the multiplier, half of all gates, is passed over while its operands
    // stay the same. The last instructions are taken in half-cycles and counted, for the lights. If there is a second machine, the emulator follows with it.
    const { from, to, operands } = chip.array, early = new Uint8Array(nNets), parts = [[], [], [], []], held = new Int32Array(32);
    for (let i = NET.A; i < NET.Z; i++) early[next[i]] = 1;
    for (let g = inA.length - 1; g >= 0; g--) if (early[G + g]) early[inA[g]] = early[inB[g]] = 1;
    for (let g = 0; g < inA.length; g++) {                                       // each part: where its stretches of consecutive gates begin and end
      const part = parts[early[G + g] ? 0 : g < from ? 1 : g < to ? 2 : 3]; if (part[part.length - 1] === g) part[part.length - 1]++; else part.push(g, g + 1);
    }
    const settle = part => { for (let k = 0; k < part.length; k += 2) ask(part[k], part[k + 1]); };
    const watch = clock => {
      v[NET.CLK] = clock; sim.sweep(); sim.sampled++;
      for (let i = 0; i < nNets; i++) { const x = v[i] & 1; sim.toggles[i] += x ^ last[i]; sim.high[i] += x; last[i] = x; }
    };
    const bus = (at, n) => { let x = 0; for (let k = 0; k < n; k++) x |= (v[at + k] & 1) << k; return x; }, put = (at, n, x) => { for (let k = 0; k < n; k++) v[at + k] = -(x >> k & 1); };
    const follow = (e, m, at) => {                                               // the same step on the emulator. Where the gates went wrong it goes on from where they are
      const stores = program[e.pc & 255] >> 12 === 13; execute(e, program); sim.checked += NET.FLOPS + 1;
      let wrong = +(stores !== !!v[chip.store]) + ones(bus(NET.PC, 16) ^ e.pc) + ones(bus(NET.A, 16) ^ e.a) + ones(bus(NET.B, 16) ^ e.b) + ones(bus(NET.Z, 4) ^ (e.z | e.n << 1 | e.c << 2 | e.v << 3));
      for (let r = 0; r < 8; r++) wrong += ones(bus(16 * r, 16) ^ e.r[r]);
      if (wrong) { const own = e.a & 4095; sim.wrong += wrong; takeDown(e, bus); e.ram[at] = m.ram[at]; e.ram[own] = m.ram[own]; }
    };
    sim.walk = (m, count, watched = 8, second = null) => {
      for (let i = 0; i < NET.FLOPS; i++) v[i] = -stateBit(m, i);
      put(NET.A, 16, m.a); put(NET.B, 16, m.b); put(NET.MEM, 4, m.ram[m.a & 4095]);
      for (let left = count, turned = 1; left > 0; left--) {
        const pc = bus(NET.PC, 8); put(NET.INS, 16, program[pc]);
        if (left > watched) settle(parts[0]); else watch(0);
        for (let i = NET.A; i < NET.Z; i++) v[i] = v[next[i]];
        const at = bus(NET.A, 12); put(NET.MEM, 4, m.ram[at]);
        if (left > watched) {
          settle(parts[1]); for (let i = 0; i < 32; i++) { const x = v[operands[i]]; turned |= x ^ held[i]; held[i] = x; }
          if (turned) settle(parts[2]); turned = 0; settle(parts[3]);
        } else watch(-1);
        if (v[chip.store]) { m.ram[at] = bus(NET.B, 4); m.written[at] = 1; }
        for (let i = 0; i < NET.FLOPS; i++) if (i < NET.A || i >= NET.Z) v[i] = v[next[i]];
        m.fetched[pc] = 1; m.count++; if (second) follow(second, m, at);
      }
      takeDown(m, bus);
    };
    return sim;
  };

  // Slow clock: every transition is an event that reaches each load after the wire between them, and a gate answers a fixed delay later unless
  // the cause has gone again by then. Glitches included: an array multiplier really does flicker before it settles.
  const eventGates = chip => {
    const { inA, inB, delayA, delayB, next, launch, fetch, access, gateDelay, nGates, nNets, store } = chip, G = NET.GATES;
    const start = new Int32Array(nNets + 1), sink = new Int32Array(2 * nGates), value = new Uint8Array(nNets), pin = new Uint8Array(2 * nGates), due = new Float64Array(nGates);
    for (let g = 0; g < nGates; g++) { start[inA[g] + 1]++; start[inB[g] + 1]++; }
    for (let n = 0; n < nNets; n++) start[n + 1] += start[n];
    { const fill = start.slice(); for (let g = 0; g < nGates; g++) { sink[fill[inA[g]]++] = 2 * g; sink[fill[inB[g]]++] = 2 * g + 1; } }
    const when = new Float64Array(1 << 17), what = new Int32Array(1 << 17), flips = new Float64Array(4 * nNets), flipped = new Uint8Array(nNets); let size = 0;
    const push = (t, event) => { let i = size++; for (let p; i && when[p = (i - 1) >> 1] > t; i = p) { when[i] = when[p]; what[i] = what[p]; } when[i] = t; what[i] = event; };
    const pop = () => {
      const first = what[0], t = when[--size], event = what[size]; let i = 0;
      for (let c; (c = 2 * i + 1) < size; i = c) { if (c + 1 < size && when[c + 1] < when[c]) c++; if (when[c] >= t) break; when[i] = when[c]; what[i] = what[c]; }
      when[i] = t; what[i] = event; return first;
    };
    const set = (n, bit, t) => {                                                 // net n takes a value at its driver at time t
      if (value[n] === bit) return;
      value[n] = bit; flips[4 * n + (flipped[n]++ & 3)] = t;
      for (let i = start[n]; i < start[n + 1]; i++) { const s = sink[i]; push(t + (s & 1 ? delayB : delayA)[s >> 1], s << 2 | bit << 1); }
    };
    const bus = (base, n) => { let x = 0; for (let k = 0; k < n; k++) x |= value[base + k] << k; return x; };
    const sim = { value, bus };
    sim.run = until => {
      while (size && when[0] <= until) {
        const t = when[0], event = pop(), s = event >> 2, g = s >> 1;
        if (event & 1) { if (due[g] === t) { due[g] = Infinity; set(G + g, value[G + g] ^ 1, t); } continue; }
        pin[s] = event >> 1 & 1;
        const out = answers[2 * pin[2 * g] + pin[2 * g + 1]] & 1;
        if (out === value[G + g]) due[g] = Infinity; else if (due[g] === Infinity) push(due[g] = t + gateDelay, s << 2 | 1);
      }
    };
    // A clock edge. Phase 1 takes the operands into their latches; phase 0 writes the result back and moves on to the next instruction.
    sim.edge = (t, phase, m) => {
      sim.run(Infinity);
      if (!phase && value[store]) { const at = bus(NET.A, 12); m.ram[at] = bus(NET.B, 4); m.written[at] = 1; }
      const D = next.map(n => value[n]), word = (base, n, x, late) => { for (let k = 0; k < n; k++) set(base + k, x >> k & 1, t + late); };
      set(NET.CLK, phase, t);
      for (let i = 0; i < NET.FLOPS; i++) if ((i >= NET.A && i < NET.Z) === (phase === 1)) set(i, D[i], t + launch[i]);
      word(NET.INS, 16, rom[bus(NET.PC, 8)], fetch); word(NET.MEM, 4, m.ram[bus(NET.A, 12)], access);
    };
    sim.load = v => {
      for (let n = 0; n < nNets; n++) value[n] = v[n] & 1;
      for (let g = 0; g < nGates; g++) { pin[2 * g] = value[inA[g]]; pin[2 * g + 1] = value[inB[g]]; }
      flips.fill(-1e9); due.fill(Infinity); size = 0;
    };
    sim.save = m => { sim.run(Infinity); takeDown(m, bus); };
    sim.ages = (n, now, out, at) => { for (let k = 0; k < 4; k++) out[at + k] = Math.min(now - flips[4 * n + (flipped[n] - 1 - k & 3)], 1e6); };       // time since the last four changes, newest first
    return sim;
  };

  // Layout versus schematic. Forget what each box was drawn for, find out from the geometry alone which boxes touch, and compare with the netlist.
  const extract = ({ boxes: { foot, level, net }, pins }) => {
    const GU = DIE.w, owner = new Int32Array(GU * DIE.h * 7).fill(-1), parent = Int32Array.from(net, (_, i) => i), find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    for (let i = 0; i < net.length; i++) if (level[4 * i + 3] <= KIND.SUPPLY) for (let l = level[4 * i]; l <= level[4 * i + 1]; l++)
      for (let v = Math.ceil(foot[4 * i + 1]); v <= foot[4 * i + 3]; v++) for (let u = Math.ceil(foot[4 * i]); u <= foot[4 * i + 2]; u++) {
        const cell = (l * DIE.h + v - DIE.v) * GU + u - DIE.u; if (owner[cell] < 0) owner[cell] = i; else parent[find(i)] = find(owner[cell]);
      }
    const netOf = new Map(), partOf = new Map(); let opens = 0, shorts = 0;
    pins.net.forEach((net, p) => {
      const part = find(owner[(pins.v[p] - DIE.v) * GU + pins.u[p] - DIE.u]);
      if (netOf.has(part) && netOf.get(part) !== net) shorts++;
      if (partOf.has(net) && partOf.get(net) !== part) opens++;
      netOf.set(part, net); partOf.set(net, part);
    });
    return { opens, shorts };
  };

  /* ── light ────────────────────────────────────────────────────────────────── */
  // Per quality level: size of the picture before it is developed, texels across the light map and the coverage map, gate-level bursts per frame,
  // bokeh spacing in pixels, steps through the haze, samples per pixel, and samples across a rounded edge.
  const TIER = [
    { scale: 0.8, glow: 512, cover: 1024, bursts: 40, spacing: 2.4, steps: 5, samples: 0, edge: 1 },
    { scale: 0.8, glow: 512, cover: 1024, bursts: 60, spacing: 2, steps: 7, samples: 2, edge: 1 },
    { scale: 1, glow: 1024, cover: 2048, bursts: 120, spacing: 1.1, steps: 16, samples: 4, edge: 3 },
    { scale: 1, glow: 1024, cover: 2048, bursts: 240, spacing: 0.8, steps: 24, samples: 4, edge: 3 },
  ][E.q];
  // The state of every net, two texels each: the ages of its last four transitions, then (value, share of time high, activity, activity over the last seconds).
  // Age is measured in tracks of travel, so what a wire shows d tracks from its driver is what the driver did when the age was d less.
  E.glsl['chip-net'] = `
    #include <common>
    uniform sampler2D uNets; uniform float uStep, uHead, uHot, uTail, uRush, uFast, uFlow;
    uniform float uSignal, uBits, uChase, uSurge;                                // brightness of the wires, and of the picture in the memory; 1 while an edge is slow enough to walk behind; how hot the logic runs
    const vec3 AMBER = vec3(1.0, 0.33, 0.055), BLUE = vec3(0.12, 0.56, 1.0);
    void netState(int n, out vec4 age, out vec4 state){
      ivec2 at = ivec2(n & 127, (n >> 7)*2); age = texelFetch(uNets, at, 0); state = texelFetch(uNets, at + ivec2(0, 1), 0);
    }
    // Passing edges with a fading tail, averaged over the time the shutter is open.
    float comet(vec4 u, float tail){ return dot(exp(-max(u - uStep, 0.0)/tail) - exp(-max(u, 0.0)/tail), vec4(tail/uStep)); }
    // exp(−kx²) averaged over a pixel w wide.
    float ridge(float x, float k, float w){ float wide = 1.0 + 0.5*k*w*w; return exp(-k*x*x/wide)/sqrt(wide); }
    // Light leaving the metal of a net at distance d from its driver, x away from the filament in the middle of the wire (1: the edge).
    // w: pixel size in x; px: pixel size along the wire, in tracks.
    vec3 signalLight(int net, vec4 age, vec4 state, float d, float x, float w, float px){
      vec4 u = age - d, arrived = clamp(u/uStep + 0.5, 0.0, 1.0);
      float level = saturate(state.x - (state.x*2.0 - 1.0)*dot(1.0 - arrived, vec4(1, -1, 1, -1))), core = ridge(x, 40.0, w), skin = ridge(x, 2.0, w);
      // A passing edge is white-hot and as wide as the wire, tapers off and cools to blue, then to a thread; a one is a thread of amber.
      float behind = u.x > 0.0 ? u.x : u.y > 0.0 ? u.y : u.z > 0.0 ? u.z : max(u.w, 0.0), taper = min(3.0 + 5.0*uChase + 3.0*behind/uHead, 14.0);
      vec3 white = mix(vec3(0.75, 0.94, 1.0), vec3(1.0, 0.92, 0.80), 0.6*uChase)*1.9, blue = BLUE*0.9*skin, thread = vec3(0.30, 0.76, 1.0)*1.6*core, amber = AMBER*0.18*skin + vec3(1.0, 0.41, 0.085)*1.8*core;
      vec3 edge = white*ridge(x, taper, w)*uHot*comet(u, uHead) + mix(1.3, 0.75, uRush)*blue*comet(u, uTail) + mix(2.4, 0.75, uRush)*thread*comet(u, 2.0*uTail);
      // Too fast to follow: draw traffic instead, with as many lights on the road as the net has been measured to switch.
      float lane = d - uFlow, slot = floor(lane/18.0), after = 18.0*slot + 18.0 - lane, busy = saturate(state.z*1.6);
      vec2 pick = hash2(ivec2(int(slot) & 1023, net));
      vec3 lights = step(pick.x, busy)*(0.35 + 1.4*pick.y*pick.y)*(blue*exp(-after/3.0) + thread*exp(-after/5.0) + white*ridge(x, 5.0, w)*exp(-after/0.8));
      lights = mix(lights, busy*vec3(0.030, 0.150, 0.330), smoothstep(1.0, 5.0, px))*(0.3 + 1.2*busy);         // from afar, their average; the busiest nets lead
      float cold = 1.0 - saturate(1.2*comet(u, 3.5*uTail));                      // amber waits until the blue has gone, or they mix to pink
      return uSurge*uSignal*mix(edge + amber*level*cold*cold*cold, 5.0*lights + 1.25*amber*smoothstep(0.25, 0.95, state.y)*(1.0 - busy)*(1.0 - busy), uFast);
    }
  `;
  // Everything a surface can see. The four signal layers are treated as thin sheets: one map says how much metal is where, another how
  // brightly it glows, and both are blurred in advance (mip levels), so a glossy reflection is one lookup per sheet it passes.
  E.glsl['chip-sees'] = `
    #include <chip-net>
    uniform sampler2D uCover, uAir; uniform mediump sampler2DArray uGlow;
    uniform float uBase[7], uTop[7], uTexels, uLamps, uDusk;               // uTexels: of the glow map, per track
    uniform float uFacing; uniform vec3 uKey;                                    // which way the camera looks; the travelling lamp: azimuth from there, elevation, strength
    const vec3 COPPER = vec3(0.955, 0.638, 0.538), ALUMINIUM = vec3(0.912, 0.914, 0.920);
    vec2 onMap(vec2 p){ return vec2(p.x + ${(SPINE - DIE.u).toFixed(1)}, ${(-DIE.v).toFixed(1)} - p.y)/vec2(${DIE.w}, ${DIE.h}); }
    float cover(vec2 p, int l, float size){ return textureLod(uCover, onMap(p), log2(max(size*2.6, 1.0)))[l]; }
    vec3 glow(vec2 p, int l, float size){ return textureLod(uGlow, vec3(onMap(p), l), log2(max(size*uTexels, 1.0))).rgb; }
    float sheet(int l){ return 0.5*(uBase[l + 2] + uTop[l + 2]); }
    float slab(float x, float h, float s){ return smoothstep(-h - s, -h + s, x) - smoothstep(h - s, h + s, x); }
    // The studio, a night set that turns with the camera. s blurs, in radians. Flat metal hardly sees the two side strips; only its
    // rounded edges do, which draws a thin line of light along every wire.
    vec3 studio(vec3 d, float s){
      float el = asin(clamp(d.y, -1.0, 1.0)), az = atan(d.x, -d.z) - uFacing; az -= TAU*floor(az/TAU + 0.5);
      vec3 c = vec3(0.16, 0.30, 0.36)*exp(-max(el, 0.0)/(0.09 + s))*(0.6 + 0.4*cos(az)*cos(el));                                    // horizon
      c += vec3(0.56, 0.79, 0.90)*slab(az - 0.20, 0.45, 0.25 + s)*slab(el - 0.13, 0.035, 0.03 + s);                                   // low key lamp
      c += vec3(2.24, 2.47, 2.60)*slab(az - 1.5, 0.6, 0.25 + s)*slab(el - 0.50, 0.20, 0.10 + s);                                      // cool strip on the right
      c += vec3(1.20, 0.60, 0.26)*slab(az + 1.5, 0.6, 0.25 + s)*slab(el - 0.42, 0.16, 0.10 + s);                                      // warm strip on the left
      c += vec3(0.52, 0.92, 1.05)*slab(az, 0.8, 0.4 + s)*slab(el - 0.68, 0.02, 0.05 + s);                                             // bright tube in the panel overhead; blue enough that copper returns grey
      c += vec3(3.4, 2.05, 1.0)*uKey.z*slab(az - uKey.x, 0.12, 0.10 + s)*slab(el - uKey.y, 0.17, 0.12 + s);                                    // a warm softbox that travels, so that level metal flashes in turn
      c += vec3(0.091, 0.231, 0.287)*(0.9*slab(az + 0.15, 1.1, 0.5 + s)*slab(el - 0.68, 0.13, 0.12 + s) + 0.03 + 0.10*smoothstep(0.1, 1.0, d.y));
      return c*uLamps;
    }
    float straps(float z, float s){                                              // supply straps overhead, in pairs every 80 tracks
      float v = mod(-z, 80.0); return step(-535.0, z)*step(z, 5.0)*(slab(v, 1.3, s) + slab(v - 80.0, 1.3, s) + slab(v - 50.0, 1.3, s));
    }
    // A level ray never gets out: it ends in lit haze.
    vec3 mist(vec3 p, vec3 r){ return textureLod(uAir, onMap(p.xz + normalize(r.xz + 1e-4)*24.0), 4.0).rgb*0.5 + uDusk*vec3(0.030, 0.072, 0.090); }
    // Radiance reaching p from direction r: up through the sheets to the studio, or down through them to the silicon.
    vec3 sees(vec3 p, vec3 r, float s){
      vec3 L = vec3(0); float T = 1.0, rise = r.y > 0.0 ? max(r.y, 0.03) : min(r.y, -0.03);
      for (int i = 0; i < 4; i++){
        int l = r.y > 0.0 ? i : 3 - i; float h = sheet(l) - p.y; if (h*rise < 0.0 || abs(h) < 0.5) continue;
        float t = h/rise; if (t > 260.0) continue;
        vec2 q = p.xz + r.xz*t; float size = max(s*t, 0.5*(uTop[l + 2] - uBase[l + 2])/abs(rise)), c = cover(q, l, size);
        L += T*(glow(q, l, size)*0.8 + c*COPPER*(r.y > 0.0 ? 0.004 : 0.0175*uLamps)); T *= 1.0 - c;
      }
      if (r.y <= 0.0) L += T*vec3(0.0035, 0.0056, 0.0070)*uLamps;
      else { float h = uBase[6] - p.y; if (h > 0.5) T *= 1.0 - straps(p.z + r.z*h/rise, 0.05 + s*h/rise); L += T*studio(r, s); }
      return mix(mist(p, r), L, smoothstep(0.0, 0.16 + s, abs(r.y)));
    }
    // Light falling on p from above (side = 1) or below (side = −1), for surfaces too rough to mirror it. From the glowing sheets, and in a: how much they let through.
    vec4 falling(vec3 p, float side){
      vec3 E = vec3(0); float T = 1.0; vec4 over = textureLod(uCover, onMap(p.xz), 3.5);
      for (int l = 0; l < 4; l++){
        float h = (sheet(l) - p.y)*side; if (h < 0.3) continue;
        ${TIER.edge > 1 ? 'E += glow(p.xz, l, h*1.6)/(1.0 + 0.02*h);' : ''} T *= 1.0 - 0.85*over[l];
      }
      ${TIER.edge > 1 ? '' : 'E = 0.6*textureLod(uAir, onMap(p.xz), 1.0).rgb;'}
      return vec4(E, side > 0.0 ? T : 0.0);
    }
    vec3 ambient(vec4 fall){ return fall.rgb + fall.a*vec3(0.035, 0.070, 0.084)*uLamps; }                       // with the studio past them
    vec3 ambient(vec3 p, float side){ return ambient(falling(p, side)); }
  `;

  // Every box of the layout, seen from above: which layer covers what (once), and how brightly it glows (every frame).
  const footprint = `
    layout(location=0) in vec4 aFoot; layout(location=1) in float aNet; layout(location=2) in vec4 aLevel; layout(location=3) in vec2 aAlong; uniform float uTexels;
    void place(out vec2 q, out float gain){                                      // thin wires are widened to a texel and dimmed to match
      vec2 mid = 0.5*(aFoot.xy + aFoot.zw), h = 0.5*(aFoot.zw - aFoot.xy), wide = max(h, vec2(0.65/uTexels));
      q = vec2(gl_VertexID & 1, gl_VertexID >> 2)*2.0 - 1.0; gain = h.x*h.y/(wide.x*wide.y);
      gl_Position = vec4((mid + q*wide + vec2(${SPINE - DIE.u}, ${-DIE.v}))/vec2(${DIE.w}, ${DIE.h})*2.0 - 1.0, 0, 1);
    }`;
  const coverMap = E.program('chip.cover', `${footprint}
    flat out vec4 vC;
    void main(){
      vec2 q; float gain; place(q, gain); int l = int(aLevel.x) - 2, kind = int(aLevel.w); vC = vec4(0);
      if (kind == ${KIND.WIRE} || kind == ${KIND.MEMORY_LINE}) vC[l] = gain; else gl_Position = vec4(0, 0, 2, 1);
    }`, `flat in vec4 vC; out vec4 o; void main(){ o = vC; }`);
  // Metal thinner than a pixel sparkles when it is drawn as boxes, so from afar something filtered takes over.
  E.glsl['chip-far'] = `
    uniform float uGrid, uApart, uSheets, uPixel;                                // uGrid: 1 at the end, when only points are left; uApart: 1 once the layers are pulled apart; uPixel: width of a pixel one track away
    float lineBoxes(float depth){ return smoothstep(1.2, 2.4, 0.2/max(uPixel*depth, 1e-4))*(1.0 - uGrid); }    // share of the memory's word and bit lines drawn as boxes; the memory paints on the rest
    float wireSheets(float depth){ return uSheets*smoothstep(0.4, 0.8, uPixel*depth); }                         // share of all other wires drawn as sheets, see chip.sheets
  `;
  E.glsl['chip-memory'] = `
    #include <chip-net>
    #include <chip-far>
    uniform sampler2D uMemory; uniform float uFlash;
    // A word keeps four bits, two by two. Each lit bit adds its own colour, so the sixteen values make a palette by adding light.
    const vec3 BITS[4] = vec3[4](vec3(0.016, 0.066, 0.41), vec3(0.0, 0.15, 0.29), vec3(0.09, 0.50, 0.80), vec3(1.0, 0.37, 0.065));
    vec3 bitLight(int value, int k){                                             // 16 more: a broken gate got this word wrong, and all four are red
      bool lit = (value >> k & 1) == 1; return value > 15 ? vec3(0.62, 0.022, 0.012)*(lit ? 1.0 : 0.28) : lit ? BITS[k] : vec3(0);
    }
    vec2 word(ivec2 at){ return texelFetch(uMemory, at, 0).rg*vec2(255.0, 1.0); }                       // value, and how recently it was touched: e-fold in 2.5 s for the RAM
    float written(vec2 w){ return uFlash*pow(w.y, 25.0); }                       // the flash of the write itself is over in a tenth of a second
    vec3 lineLight(float use){ return uSignal*use*mix(vec3(0.34, 0.13, 0.026), vec3(0.22, 0.48, 0.75), uFast); }      // word and bit lines: amber while they hold a one, blue-white when used in turn
    vec3 wordLight(vec2 w){ int x = int(w.x + 0.5); return (bitLight(x, 0) + bitLight(x, 1) + bitLight(x, 2) + bitLight(x, 3))*(0.8 + 0.9*w.y) + BLUE*4.0*written(w); }
  `;
  const glowMap = E.program('chip.glow', `${footprint}
    #include <chip-net>
    out vec2 vQ; out float vD, vGain; flat out vec4 vAge, vState; flat out ivec3 vIs;
    void main(){
      place(vQ, vGain); int kind = int(aLevel.w), way = int(aLevel.z); vIs = ivec3(int(aLevel.x) - 2, kind, int(aNet)); netState(vIs.z, vAge, vState);
      vD = aAlong.x + aAlong.y*(way == 0 ? 0.5 - 0.5*vQ.x : way == 1 ? 0.5 + 0.5*vQ.x : way == 2 ? 0.5 - 0.5*vQ.y : way == 3 ? 0.5 + 0.5*vQ.y : 0.0);
      if (kind == ${KIND.RAM}) vIs.x = 0;                                        // counted with the lowest metal, until that is lifted off
      else if (kind != ${KIND.WIRE} && kind != ${KIND.MEMORY_LINE}) gl_Position = vec4(0, 0, 2, 1);
    }`, `
    #include <chip-net>
    #include <chip-memory>
    in vec2 vQ; in float vD, vGain; flat in vec4 vAge, vState; flat in ivec3 vIs;
    layout(location=0) out vec3 g0; layout(location=1) out vec3 g1; layout(location=2) out vec3 g2; layout(location=3) out vec3 g3;
    void main(){
      vec3 c;
      if (vIs.y == ${KIND.RAM}){ vec2 at = (vQ*0.5 + 0.5)*64.0; c = uBits*1.6*saturate(1.0 - 5.0*uApart)*wordLight(word(ivec2(int(at.x), 63 - int(at.y)))); }
      else c = 0.6*vGain*(vIs.y == ${KIND.MEMORY_LINE} ? lineLight(vState.x) : signalLight(vIs.z, vAge, vState, vD, 0.0, 1.6, 40.0));             // averaged over the wire
      c = min(c, vec3(200)); g0 = vIs.x == 0 ? c : vec3(0); g1 = vIs.x == 1 ? c : vec3(0); g2 = vIs.x == 2 ? c : vec3(0); g3 = vIs.x == 3 ? c : vec3(0);
    }`);
  // All four layers together, 256 texels wide on every tier: what lights the air above them.
  const airMap = E.shader('chip.air', `
    in vec2 uv; out vec4 o; uniform mediump sampler2DArray uGlow;
    void main(){ float level = log2(float(textureSize(uGlow, 0).x)/256.0); vec3 c = vec3(0); for (int l = 0; l < 4; l++) c += textureLod(uGlow, vec3(uv, l), level).rgb; o = vec4(c, 1); }`);
  // Drawn copper is a patchwork of crystals. Tileable: slope of each crystal (rg), roughness and boundaries (b), slope² (a), so that
  // averaging in the distance turns relief into roughness.
  const grainMap = E.shader('chip.grain', `
    #include <common>
    in vec2 uv; out vec4 o;
    void main(){
      vec2 p = uv*64.0, best = vec2(9), id = vec2(0); ivec2 cell = ivec2(floor(p));
      for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++){
        ivec2 c = cell + ivec2(i, j); vec2 h = hash2((c + 64) % 64); float d = length((vec2(c) + h - p)*mix(vec2(1), vec2(0.7, 1.5), h.x));
        if (d < best.x){ best = vec2(d, best.x); id = h; } else if (d < best.y) best.y = d;
      }
      float scratch = 0.0, edge = smoothstep(0.10, 0.0, best.y - best.x); vec2 tilt = (hash2(ivec2(id*4096.0)) - 0.5)*(1.0 - edge);
      for (int k = 0; k < 40; k++){
        vec4 h = hash4(uint(k) + 91u); float a = floor(h.z*7.0) - 3.0, x = fract(uv.x + uv.y*a + h.x) - 0.5;
        scratch += smoothstep(0.0022, 0.0, abs(x)/sqrt(a*a + 1.0))*smoothstep(0.35, 0.1, abs(fract(uv.y + h.y) - 0.5))*h.w;
      }
      o = vec4(tilt*0.5 + 0.5, saturate(0.25 + 0.35*hash1(ivec2(id*8192.0)) + 0.55*edge + 0.5*scratch), dot(tilt, tilt)*2.0);
    }`);

  /* ── the picture ──────────────────────────────────────────────────────────── */
  const boxes = E.program('chip.box', `
    layout(location=0) in vec4 aFoot; layout(location=1) in float aNet; layout(location=2) in vec4 aLevel; layout(location=3) in vec2 aAlong;
    uniform mat4 uVP; uniform vec3 uEye, uCamX, uCamY, uCamZ; uniform float uBase[7], uTop[7]; uniform vec2 uSigns;      // width of the strokes: of the block names, and of FRAME BUFFER
    #include <chip-net>
    #include <chip-far>
    out vec3 vP, vL; out float vD; flat out vec3 vN, vH; flat out vec4 vAge, vState; flat out ivec3 vIs;
    // Of the eight corners of a box only the seven of the three faces turned to the eye are used: bits 0 to 2 of the vertex number say towards it or away, along
    // x, y and z. Corners 1, 2 and 4 belong to one face only. Every triangle ends in one of them and takes its flat normal from there.
    void main(){
      vec3 corner = vec3(gl_VertexID & 1, gl_VertexID >> 1 & 1, gl_VertexID >> 2); int lo = int(aLevel.x), hi = int(aLevel.y), way = int(aLevel.z), kind = int(aLevel.w);
      float y0 = lo == hi ? uBase[lo] : uTop[lo], y1 = lo == hi ? uTop[hi] : uBase[hi];                      // vias fill the gap between two layers
      if (kind == ${KIND.DIE}) { y0 = -14.0; y1 = 0.0; } else if (kind == ${KIND.PACKAGE}) { y0 = -60.0; y1 = -14.0; }
      vec3 a = vec3(aFoot.x, y0, -aFoot.w), b = vec3(aFoot.z, y1, -aFoot.y), mid = 0.5*(a + b), h = 0.5*(b - a), side = step(mid, uEye)*2.0 - 1.0, l = side*(corner*2.0 - 1.0);
      vIs = ivec3(kind, lo, int(aNet)); netState(vIs.z, vAge, vState);
      float depth = dot(mid + l*h - uEye, uCamZ), pick = hash1(uint(vIs.z)), whole = 1.0 - wireSheets(depth);
      if (kind == ${KIND.PAD}) h.xz *= max(1.0 - 16.0*uApart, 0.0);                       // in the way once the layers move
      else if (lo != hi) h.xz = mix(h.xz*whole, vec2(max(0.2, 0.6*uPixel*depth))*smoothstep(pick, pick + 0.03, 0.2*vState.w), uApart);     // pulled apart, the layers hang by threads: the busiest nets
      else if (kind == ${KIND.WIRE}) h.xz *= h.x < h.z ? vec2(whole, 1) : vec2(1, whole);
      bool hidden = min(h.x, h.z) < 1e-3 || kind == ${KIND.MEMORY_LINE} && lineBoxes(dot(mid - uEye, uCamZ) - dot(h, abs(uCamZ))) == 0.0;
      vL = l*h; vH = h; vP = mid + vL; vN = side*corner;
      float run = lo == hi ? aAlong.y : max(aAlong.y, uApart*(y1 - y0));         // a stretched via takes as long as it looks
      vD = aAlong.x + run*(way == 0 ? 0.5 - 0.5*l.x : way == 1 ? 0.5 + 0.5*l.x : way == 2 ? 0.5 + 0.5*l.z : way == 3 ? 0.5 - 0.5*l.z : way == 4 ? 0.5 - 0.5*l.y : way == 5 ? 0.5 + 0.5*l.y : 0.0);
      // Lettering: only the top face is left, a stroke at any angle, flat on the metal; or beside a layer and turned to the camera, once there is room between the layers.
      if (kind == ${KIND.SIGN}){
        bool label = aAlong.x > 0.0; float under = float(vIs.z), wide = 0.8 + under*(0.8 + 1.2*smoothstep(300.0, 900.0, uEye.y));
        float shown = label ? 1.7*smoothstep(28.0, 48.0, uBase[3] - uBase[2]) : aAlong.y > 0.0 ? uSigns.y : uSigns.x;
        vec2 on = normalize(aFoot.zw - aFoot.xy), end = corner.xz*2.0 - 1.0, at = (end.x < 0.0 ? aFoot.xy : aFoot.zw) + (on*end.x*(wide - 0.45) + vec2(-on.y, on.x)*end.y*wide)*shown;
        vP = label ? vec3(${DIE.u + DIE.w - SPINE}, y1, ${-DIE.v}) + normalize(uCamX)*at.x + normalize(uCamY)*at.y - uCamZ*(1.0 - under) : vec3(at.x, y1 + 0.5 - 0.4*under, -at.y); hidden = shown == 0.0;
      }
      gl_Position = hidden ? vec4(0, 0, 2, 1) : uVP*vec4(vP, 1);
    }`, `
    #include <chip-sees>
    #include <chip-memory>
    in vec3 vP, vL; in float vD; flat in vec3 vN, vH; flat in vec4 vAge, vState; flat in ivec3 vIs; out vec4 o;
    uniform vec3 uEye; uniform float uClose; uniform sampler2D uGrain;
    uniform vec2 uKeep;                                                          // 1 while the last points have the colours of the picture, and seconds until the next act
    uniform int uLines;                                                          // net number of the first word line, the bit lines follow
    float bar(float x, float h, float w){ return saturate((h - abs(x))/w + 0.5); }                       // |x| < h, antialiased over w
    // Reflectance of silicon under nm of nitride (n = 2): the waves from its two faces interfere, 2·n·d·cosθ apart, at 650, 532 and 450 nm.
    vec3 film(float nm, float c){ vec3 w = cos(8.0*PI*nm*sqrt(0.75 + 0.25*c*c)/vec3(650, 532, 450)); return (0.2296 + 0.2295*w)/(1.0132 + 0.2295*w); }

    vec2 on(int face, vec3 p){ return face == 0 ? p.zy : face == 1 ? p.xz : p.xy; }
    // w: pixel size in vL; dx, dy: how far vP moves from pixel to pixel; lamp: the metal's own light.
    vec3 metal(vec3 v, vec3 f0, float rough, float grit, vec3 lamp, vec3 w, vec3 dx, vec3 dy){
      vec3 n = vN, along = abs(vN); int face = along.x > 0.5 ? 0 : along.y > 0.5 ? 1 : 2;
      // Crystals are drawn out along the wire.
      vec3 drawn = (vH.y > max(vH.x, vH.z) ? vec3(1, 0.2, 1) : vH.x > vH.z ? vec3(0.2, 1, 1) : vec3(1, 1, 0.2))/7.0;
      vec4 g = vec4(0.5, 0.5, 0.51, 0.28);                                       // the average, which is all that is left further away
      if (max(w.x, w.z) < 0.5) g = textureGrad(uGrain, on(face, vP*drawn) + float(vIs.z & 15)*0.37, on(face, dx*drawn), on(face, dy*drawn));
      vec2 tilt = g.rg*2.0 - 1.0;
      n += (face == 0 ? vec3(0, tilt.y, tilt.x) : face == 1 ? vec3(tilt.x, 0, tilt.y) : vec3(tilt, 0))*grit;
      n = normalize(n); if (dot(n, v) < 0.02) n = normalize(n + v*(0.02 - dot(n, v)));
      rough = clamp(rough*(0.7 + 0.8*g.b) + 0.5*max(g.a*0.5 - dot(tilt, tilt)*0.25, 0.0), 0.08, 0.7);
      float s = 1.7*rough*rough; vec4 fall = falling(vP, n.y > -0.2 ? 1.0 : -1.0);
      vec3 m = reflect(-v, n), F = f0 + (1.0 - f0)*pow(1.0 - saturate(dot(n, v)), 5.0)*(1.0 - 0.6*rough), L = sees(vP, m, s);
      // Rounded edges: the last tenth of a track bends towards the next face, and its reflection sweeps past the lamps. A single sample would break
      // the thin lines of light along the wires up into beads. So: what share of this pixel is bent, from where to where, and what does it see
      // on the way? Lower edges only see the dark below.
      vec3 from = clamp((abs(vL) - 0.5*w - vH)*10.0 + 1.0, 0.0, 1.0)*(1.0 - along), to = clamp((abs(vL) + 0.5*w - vH)*10.0 + 1.0, 0.0, 1.0)*(1.0 - along);
      float share = saturate(max3(0.1*(to - from)/clamp(vH - abs(vL) + 0.5*w, 1e-3*w, w)))*min(0.3 + 1.4*g.b, 1.0);
      if (share > 0.02 && vL.y > -0.8*vH.y){
        vec3 lamps = vec3(0), haze = mist(vP, m); float wide = s + 0.2*max3(to*to - from*from);
        for (int k = 0; k < ${TIER.edge}; k++){
          vec3 bend = mix(from, to, (float(k) + 0.5)/${TIER.edge}.0), q = normalize(n + sign(vL)*bend*bend*0.9);
          q = reflect(-v, normalize(q + v*max(0.02 - dot(q, v), 0.0)));
          lamps += mix(haze, 0.8*fall.rgb + fall.a*studio(q, wide), smoothstep(0.0, 0.16 + wide, q.y))/${TIER.edge}.0;
        }
        L = mix(L, lamps, share);
      }
      // Two wires side by side mostly see each other, and light from further along the same layer.
      int l = vIs.y - 2; bool wire = l >= 0 && l < 4;
      if (face == 1 && wire) L += 0.5*glow(vP.xz, l, 6.0);                       // a light on the next wire grazes the top of this one
      else if (wire){
        vec2 q = vP.xz + vN.xz*0.95; float shut = cover(q, l, 0.4)*saturate((uTop[l + 2] - vP.y)*2.2), t = clamp(0.4/abs(m.y), 1.0, 5.0);
        L = mix(L, glow(q, l, 0.8)*0.9 + 0.0035*uLamps, shut) + (1.0 - shut)*glow(vP.xz + m.xz*t, l, 0.7*t)*0.8;
        if (uChase > 0.01) L += 0.8*uChase*(1.0 - shut)*glow(vP.xz + vN.xz*3.0, l, 6.0);                          // and the sides of the wires across the gap
      }
      vec3 c = F*(L*0.82 + ambient(fall)*(0.4 + 0.6*abs(n.y))*0.175) + lamp*(0.55 + 0.9*g.b);
      return c*mix(uClose, 1.0, smoothstep(6.0, 36.0, distance(uEye, vP)));
    }

    vec3 cellLight(vec3 v, vec2 w){                                              // transistors under oxide, drawn to the standard-cell layout
      float flop = float(vIs.x == ${KIND.FLOP}), bare = float(vIs.x == ${KIND.FILLER});
      vec2 c = vec2(vL.x + vH.x - 0.9, vH.z - vL.z + 0.8); if (vD > 0.5) c.y = 10.0 - c.y;               // every other row is upside down
      float pitch = flop > 0.5 ? 1.36 : 1.3, k = floor(c.x/pitch + 0.5), cut = flop*step(0.62, hash1(ivec2(int(k), vIs.z)));
      float n = bar(c.y - 2.55, 0.95, w.y)*(1.0 - cut*0.9), p = bar(c.y - 6.75, 1.45, w.y), wide = bar(vL.x, vH.x - 0.25, w.x);
      float gate = bar(c.x - k*pitch, 0.17, w.x)*bar(c.y - 4.8, 3.6, w.y)*(1.0 - bare);
      float hole = bar(fract(c.x/pitch)*pitch - 0.5*pitch, 0.17, w.x)*(bar(c.y - 2.55, 0.2, w.y) + bar(fract(c.y/1.1)*1.1 - 0.55, 0.2, w.y)*p);
      float uneven = 8.0*hash1(uint(vIs.z)) - 4.0 + 14.0*(vP.x*0.0011 + vP.z*0.0007), ci = saturate(v.y);
      vec3 R = mix(film(268.0 + uneven, ci), film(92.0 + uneven, ci), n*wide); R = mix(R, film(116.0 + uneven, ci), p*wide);
      R = mix(R, film(172.0 + uneven, ci), gate); R = mix(R, vec3(0.62, 0.58, 0.52), hole*wide*0.8);
      vec3 L = sees(vP, reflect(-v, vec3(0, 1, 0)), 0.10) + 0.5*ambient(vP, 1.0);
      // The contact of each output shows what the gate says: a city of windows.
      vec2 at = c - (flop > 0.5 ? vec2(13, 6) : vec2(2, 4)); float window = bar(at.x, 0.42, w.x)*bar(at.y, 0.42, w.y)*(1.0 - bare);
      return R*L + window*9.0*signalLight(vIs.z, vAge, vState, 0.0, 0.0, 1.6, 40.0);
    }
    vec3 floorLight(vec3 v, vec2 w){                                             // bare die: field oxide, rows of decoupling capacitors on the unused floor, and the seal ring
      vec2 q = vP.xz, inset = vH.xz - abs(vL.xz); float row = floor(q.y/10.0), y = q.y - 10.0*row - 5.0, wide = 6.0 + 10.0*floor(3.0*hash1(ivec2(int(row), 7)));
      float cell = floor(q.x/wide), x = q.x - wide*(cell + 0.5), ci = saturate(v.y);
      float edge = min(inset.x, inset.y), ring = slab(edge - 3.0, 0.6, w.x) + slab(edge - 5.2, 0.6, w.x), inside = step(9.0, edge);
      float uneven = 14.0*(q.x*0.0011 + q.y*0.0007) + 10.0*hash1(ivec2(int(cell), int(row))), kept = 0.3 + 0.7*step(hash1(ivec2(int(row), int(cell) + 77)), 0.6);
      vec3 R = mix(film(262.0 + uneven, ci), film(94.0 + uneven, ci), inside*bar(x, 0.5*wide - 0.7, w.x)*bar(y, 3.6, w.y)*kept);
      R = mix(R, vec3(0.30, 0.27, 0.25), max(ring, inside*bar(abs(y) - 5.0, 0.5, w.y)*0.7));
      return R*(sees(vP, reflect(-v, vec3(0, 1, 0)), 0.09) + 0.5*ambient(vP, 1.0));
    }
    // A slow breath of light passes over the last points, and over the first ones of the next act, which counts in units of 20 tracks.
    float breath(vec2 p, float t){ return 1.0 + 0.30*sin(0.55*p.x + 0.35*p.y - 2.4*t) + 0.20*sin(0.9*p.y - 0.4*p.x - 1.7*t); }
    float use(int net){ return texelFetch(uNets, ivec2(net & 127, (net >> 7)*2 + 1), 0).x; }
    // Lines 0.2 wide every 2.5 tracks, averaged over a pixel w wide.
    float lines(float x, float w){ return mix(min(bar(fract(x/2.5 + 0.5)*2.5 - 1.25, 0.1, w), 0.2/w), 0.08, smoothstep(0.75, 1.7, w)); }
    vec3 memoryLight(vec3 p, vec3 v, vec2 w, bool ram){
      vec4 plot = ram ? vec4(${PLAN.RAM.u - SPINE}, ${PLAN.RAM.v}, ${PLAN.RAM.size}, 0) : vec4(${PLAN.ROM.u - SPINE}, ${PLAN.ROM.v}, ${PLAN.ROM.size}, 64);
      vec2 q = vec2(p.x, -p.z) - plot.xy, t = q/plot.z, at = clamp(t, 0.0, 0.9999)*64.0, f = fract(at) - 0.5, px = w*64.0/plot.z; float inside = step(max(abs(t.x - 0.5), abs(t.y - 0.5)), 0.5);
      vec2 kept = word(ivec2(int(at.x), 63 - int(at.y) + int(plot.w)))*inside;
      vec3 r = reflect(-v, vec3(0, 1, 0)), sky = sees(vec3(p.x, uTop[3], p.z), r, 0.12);                  // what lies above the lines; the cells themselves light only what is below
      vec3 body = film(ram ? 256.0 : 262.0, saturate(v.y))*(sky + 0.8*glow(p.xz, 0, 1.5) + 0.35*ambient(p, 1.0));
      if (!ram)                                                                  // the program itself: one dot per bit, the word being fetched lit
        return body + bar(length(f), 0.25, max(px.x, px.y))*(kept.x > 0.5 ? vec3(0.0176, 0.0109, 0.0059)*uLamps + uSignal*(AMBER*0.05 + BLUE*4.0*kept.y) : uSignal*BLUE*0.10*kept.y);
      float point = bar(length(f), 0.128 + 0.172*uKeep.x*uKeep.x, 1.2*max(px.x, px.y))*inside, shrink = mix(1.0, 0.25, uGrid);         // at the end the four bits of each word draw together into one point
      f /= shrink; px /= shrink; int k = (f.x > 0.0 ? 1 : 0) + (f.y > 0.0 ? 0 : 2); vec2 c = (abs(f) - 0.25)*4.0, soft = px*4.0; float coarse = max(soft.x, soft.y);
      float well = bar(c.x, 0.62, soft.x)*bar(c.y, 0.62, soft.y), core = mix(exp(-2.6*dot(c, c)), 0.36, smoothstep(0.7, 2.0, coarse));
      vec3 bit = mix(bitLight(int(kept.x + 0.5), k), 0.25*wordLight(vec2(kept.x, 0.0))/0.8, smoothstep(0.8, 1.8, coarse))*6.5*(0.8 + 0.9*kept.y), hot = vec3(0.5, 0.85, 1.0)*7.0*written(kept);
      vec3 cell = body + uBits*(well*(bit*(0.45 + 1.3*core) + hot*(0.3 + core)) + bit*0.05*(1.0 - uGrid));
      float fine = (1.0 - lineBoxes(1.0/gl_FragCoord.w))*(1.0 - uApart); if (fine > 0.0){                      // the lines run over the bits, so they shift against them
        vec2 over = q + vec2(v.x, -v.z)/max(v.y, 0.05)*(vec2(uTop[2], uTop[3]) - p.y); ivec2 nth = clamp(ivec2(over/2.5 + 0.5), 0, 127) >> 1;
        cell = mix(cell, ALUMINIUM*0.63*sky + lineLight(use(uLines + 64 + nth.x)), fine*lines(over.x, 1.5*w.x));
        cell = mix(cell, ALUMINIUM*0.63*sky + lineLight(use(uLines + 63 - nth.y)), fine*lines(over.y, 1.5*w.y));
      }
      // The points keep the colours of their words until the next act takes over.
      vec3 colour = mix(vec3(1.19, 1.34, 1.49)*breath(vec2(p.x, p.z + 580.0)/20.0, uKeep.y), kept.x > 0.5 ? 0.03 + 1.7*wordLight(vec2(kept.x, 0.0)) : vec3(0.02, 0.03, 0.05), uKeep.x);
      return mix(cell, colour*point, uGrid);
    }
    vec3 packageLight(vec3 v, vec2 w){                                           // ceramic, with a gold finger waiting for each bond wire
      vec2 q = abs(vP.xz - vec2(${DIE.u + DIE.w / 2 - SPINE}, ${-DIE.v - DIE.h / 2})) - vec2(${DIE.w / 2}, ${DIE.h / 2}); bool east = q.x > q.y; float away = max(q.x, q.y), along = east ? vP.z : vP.x;
      float t = mod(along - (east ? ${-(DIE.v + 52)}.0 : ${DIE.u + 32 - SPINE}.0) + 18.0, 36.0) - 18.0;
      float finger = (1.0 - uApart)*step(min(q.x, q.y), -20.0)*bar(t, 9.0, east ? w.y : w.x)*bar(away - 205.0, 60.0, w.x + w.y);
      vec3 sky = studio(reflect(-v, vec3(0, 1, 0)), 0.30), glowing = textureLod(uAir, onMap(vP.xz), 6.0).rgb*exp(-away/90.0);
      return mix(vec3(0.030, 0.034, 0.038)*(sky + 2.0*glowing), vec3(0.55, 0.40, 0.20)*(sky + glowing), finger)*(0.3 + 0.7*smoothstep(0.0, 60.0, away));
    }
    void main(){
      vec3 v = uEye - vP; float dist = length(v); v /= dist; int kind = vIs.x; vec3 c;
      bool post = kind == ${KIND.VIA}, thin = kind == ${KIND.MEMORY_LINE};
      // Every derivative is taken here, before the first branch.
      vec3 under = uEye - v*(uEye.y - uTop[0])/max(v.y, 0.01), dx = dFdx(vP), dy = dFdy(vP), w = fwidth(vL) + 1e-4; vec2 wu = fwidth(under.xz);
      if (kind == ${KIND.WIRE} || kind == ${KIND.SUPPLY} || post || thin){
        // The filament runs along the top of a wire, but through the middle of a via, where it is seen from all sides.
        bool supply = kind == ${KIND.SUPPLY}, strap = supply && vIs.y > 1;         // straps: aluminium under a dark coat of titanium nitride
        vec2 off = vH.x < vH.z ? vec2(vL.x, w.x) : vec2(vL.z, w.z), aim = normalize(v.xz + 1e-4); float thick = supply ? 0.4 : min(vH.x, vH.z);
        float x = (post ? vL.x*aim.y - vL.z*aim.x : length(vec2(off.x, vH.y - vL.y)))/thick, wx = (post ? w.x + w.z : off.y + w.y)/thick;
        vec3 lamp = thin ? lineLight(vState.x) : signalLight(vIs.z, vAge, vState, vD + (2.0 + 3.0*uChase)*min(x*x, 2.0)*thick, x, wx, length(abs(dx) + abs(dy)));
        c = metal(v, strap ? ALUMINIUM*0.3 : thin ? ALUMINIUM*0.7 : COPPER, strap ? 0.28 : 0.24, strap ? 0.018 : 0.030, lamp, w, dx, dy);
        float whole = thin ? lineBoxes(1.0/gl_FragCoord.w) : 1.0; if (whole < 1.0) c = mix(memoryLight(under, v, wu, true), c, whole);
      } else if (kind == ${KIND.SIGN}) c = vIs.z > 0 ? vec3(0.004, 0.005, 0.006)*uLamps                                       // gold leaf on black; from high up, where gold is lost on copper, white
        : mix(vec3(1.0, 0.76, 0.42)*(0.8*sees(vP, reflect(-v, vec3(0, 1, 0)), 0.2) + 0.22*uLamps), vec3(0.80, 0.93, 1.0)*0.75*uLamps, smoothstep(300.0, 900.0, uEye.y));
      else if (kind == ${KIND.PAD}){                                             // below its top plate a pad is copper: a plate on every layer, and rows of vias in between
        c = metal(v, vIs.y < 6 ? COPPER : ALUMINIUM, 0.28, 0.018, vec3(0), w, dx, dy);
        if (vIs.y == 0) c *= bar(fract((vL.x*vN.z + vL.z*vN.x)/1.9)*1.9 - 0.95, 0.5, w.x + w.z);
      }
      else if (vN.y < 0.5) c = vec3(0.0021, 0.0028, 0.0035)*uLamps*(kind == ${KIND.PACKAGE} ? 0.3 : 1.0);
      else if (kind == ${KIND.DIE}) c = floorLight(v, w.xz);
      else if (kind == ${KIND.PACKAGE}) c = packageLight(v, w.xz);
      else if (kind == ${KIND.RAM} || kind == ${KIND.ROM}) c = memoryLight(vP, v, w.xz, kind == ${KIND.RAM});
      else c = cellLight(v, w.xz);
      if (kind != ${KIND.RAM} && !thin) c *= 1.0 - uGrid;
      c = max(c, 0.0); o = vec4(c/(1.0 + max3(c)), gl_FragCoord.w);              // compressed, so that antialiasing averages what the eye will see; alpha: 1/depth
    }`);

  // Gold bond wires, one from each pad: tubes along an arc, built in the vertex shader.
  const bonds = E.program('chip.bond', `
    #include <common>
    uniform mat4 uVP; uniform float uPadTop, uGauge; out vec3 vP, vN;
    vec3 arc(vec4 pad, float t){                                                 // off the pad steeply, over the edge, long way down to the finger
      float reach = 205.0*(1.0 - 0.10*hash1(uint(gl_InstanceID))), high = 58.0 + 14.0*hash1(uint(gl_InstanceID) + 99u);
      return vec3(pad.x, uPadTop, pad.y) + vec3(pad.z, 0, pad.w)*reach*t*t*(1.6 - 0.6*t) + vec3(0, high*4.0*t*(1.0 - t)*(1.35 - 0.7*t) - (uPadTop + 13.0)*t*t, 0);
    }
    void main(){
      int i = gl_InstanceID, side = i < 42 ? i & 1 : 2 + (i & 1), k = 36*(i < 42 ? i >> 1 : i - 42 >> 1);
      vec4 pad = side == 0 ? vec4(${DIE.u + 32 - SPINE} + k, ${-(DIE.v + 16)}, 0, 1) : side == 1 ? vec4(${DIE.u + 32 - SPINE} + k, ${-(DIE.v + DIE.h - 16)}, 0, -1)       // position, and which way is out
        : side == 2 ? vec4(${DIE.u + 16 - SPINE}, ${-(DIE.v + 52)} - k, -1, 0) : vec4(${DIE.u + DIE.w - 16 - SPINE}, ${-(DIE.v + 52)} - k, 1, 0);
      float t = float(gl_VertexID >> 3)/24.0, a = TAU*float(gl_VertexID & 7)/8.0; vec3 along = normalize(arc(pad, t + 0.01) - arc(pad, t - 0.01)), across = vec3(pad.w, 0, -pad.z);
      vN = normalize(cos(a)*across + sin(a)*cross(along, across)); vP = arc(pad, t) + vN*uGauge*(1.0 + 1.1*exp(-t*40.0)); gl_Position = uVP*vec4(vP, 1);
    }`, `
    #include <chip-sees>
    in vec3 vP, vN; out vec4 o; uniform vec3 uEye;
    void main(){
      // Rays that go down see the studio once more, mirrored in what they land on: the pad close to the foot, the dark die further out.
      vec3 v = normalize(uEye - vP), r = reflect(-v, normalize(vN)); float h = max(vP.y - 20.0, 0.0), down = smoothstep(0.12, -0.25, r.y);
      float shiny = mix(0.12, 0.9, smoothstep(18.0, 6.0, h*length(r.xz)/max(-r.y, 0.05)));
      vec3 c = vec3(1.0, 0.76, 0.42)*(studio(vec3(r.x, abs(r.y), r.z), 0.12 + 0.25*down)*mix(1.0, shiny, down) + 0.5*down*textureLod(uAir, onMap(vP.xz + r.xz*vP.y), 5.0).rgb*exp(-h/70.0));
      o = vec4(c/(1.0 + max3(c)), gl_FragCoord.w);
    }`);

  /* ── the lens ─────────────────────────────────────────────────────────────── */
  E.glsl['chip-lens'] = `
    #include <common>
    uniform vec3 uLens;                                                          // focus distance, blur of the far background in pixels, largest blur
    vec3 expand(vec3 c){ return c/max(1.0 - max3(c), 1.0/400.0); }
    float blur(float nearness){ return clamp(uLens.y*(1.0 - uLens.x*nearness), -uLens.z, uLens.z); }        // circle of confusion: negative in front of the focus
  `;
  // From far away the wires of a layer are thinner than a pixel and would sparkle. So each layer becomes a single sheet, drawn from the maps made
  // for the lighting, which are filtered already.
  const sheets = E.shader('chip.sheets', `
    #include <camera>
    #include <chip-sees>
    #include <chip-far>
    #include <chip-lens>
    in vec2 uv; out vec4 o; uniform sampler2D uShot;
    void main(){
      vec4 shot = texelFetch(uShot, ivec2(gl_FragCoord.xy), 0); vec3 rd = cameraRay(uv), L = vec3(0); rd.y = rd.y < 0.0 ? min(rd.y, -1e-4) : max(rd.y, 1e-4);
      bool down = rd.y < 0.0; vec2 run = rd.xz/rd.y, dx = dFdx(run), dy = dFdy(run); float T = 1.0, near = shot.a;
      // Level sheets all mirror the same part of the studio, each more faintly for the ones above it. Brighter than flat metal, to make up for the edges they do not show.
      vec3 sky = down ? studio(vec3(rd.x, -rd.y, rd.z), 0.19)*(1.0 + 0.4*uApart) + vec3(0.010, 0.021, 0.025)*uLamps : vec3(0.014, 0.027, 0.032)*uLamps;
      for (int i = 0; i < 5; i++){                                               // the nearest first; the fifth is the plate that carries the supply straps
        int l = down ? 4 - i : i; float h = sheet(l) - uEye.y, depth = h/rd.y*dot(rd, uCamZ), far = wireSheets(depth); if (far == 0.0 || 1.0/depth < shot.a || l == 4 && uApart == 0.0) continue;
        vec2 p = uEye.xz + run*h, over = abs(p - vec2(${DIE.u + DIE.w / 2 - SPINE}, ${-DIE.v - DIE.h / 2})) - vec2(${DIE.w / 2}, ${DIE.h / 2}); float edge = max(over.x, over.y), line = 2.0*uPixel*depth;
        if (edge < line){                                                        // a plate of tinted glass with a lit rim
          L += T*uApart*uLamps*(mix(vec3(0.004, 0.018, 0.028), vec3(0.030, 0.015, 0.006), float(l)/4.0) + vec3(0.20, 0.42, 0.52)*(1.0 - smoothstep(0.0, line, abs(edge))));
          T *= 1.0 - 0.12*uApart; near = max(near, uApart/depth);
        }
        if (l == 4) continue;
        if (uApart == 0.0 && max(abs(p.x), abs(p.y + ${PLAN.RAM.v + PLAN.RAM.size / 2}.0)) < ${PLAN.RAM.size / 2 + 5}.0) continue;           // the memory draws its own lines
        vec2 at = onMap(p), ax = h*dx/vec2(${DIE.w}, ${DIE.h}), ay = h*dy/vec2(${DIE.w}, ${DIE.h}); float a = far*textureGrad(uCover, at, ax, ay)[l];
        L += T*(a*T*COPPER*sky + far*(1.5 + 1.5*uApart)*textureGrad(uGlow, vec3(at, l), ax, ay).rgb); T *= 1.0 - a; near = mix(near, max(near, 1.0/depth), smoothstep(0.0, 0.2, a));
      }
      vec3 c = expand(shot.rgb)*T + L; o = vec4(c/(1.0 + max3(c)), near);
    }`);
  // Half size: the picture for the bokeh, and the light the air scatters towards the eye on the way.
  const haze = E.shader('chip.haze', `
    #include <camera>
    #include <chip-lens>
    in vec2 uv; layout(location=0) out vec4 o; layout(location=1) out vec4 air;
    uniform sampler2D uShot, uAir; uniform float uDense, uScatter, uDusk, uSky; uniform vec2 uAhead; uniform int uSteps;
    uniform float uFloor, uFar;                                                  // height above which the air thins out; distance at which the ground begins to fade
    const int ORDER[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);                  // each 4×4 block takes sixteen different offsets, and develop averages exactly those
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); vec3 c = vec3(0); float n = 0.0, near = 0.0;
      for (int k = 0; k < 4; k++){ vec4 s = texelFetch(uShot, 2*p + ivec2(k & 1, k >> 1), 0); c += s.rgb; n += s.a; near = max(near, s.a); }
      o = vec4(expand(c*0.25), blur(n*0.25));
      vec3 rd = cameraRay(uv), L = vec3(0); float slant = dot(rd, uCamZ), far = min(1.0/max(near*slant, 1.0/1400.0), 1400.0), T = 1.0, last = 0.0;
      float dither = (float(ORDER[(p.x & 3) + (p.y & 3)*4]) + 0.5)/16.0;
      float towards = dot(normalize(rd.xz + 1e-5), uAhead), ahead = 1.0 + 3.0*pow(saturate(towards), 12.0)*exp(-6.0*abs(rd.y));          // haze glows most towards the lamp
      for (int i = 0; i < 24; i++){                                              // steps grow with distance
        if (i == uSteps) break;
        float a = (float(i) + 1.0)/float(uSteps), end = far*a*a; vec3 q = uEye + rd*mix(last, end, dither);
        float h = max(q.y - uFloor, 0.0), s = exp(-uDense*exp(-h/40.0)*(end - last)); last = end;
        vec2 at = vec2(q.x + ${(SPINE - DIE.u).toFixed(1)}, ${(-DIE.v).toFixed(1)} - q.z)/vec2(${DIE.w}, ${DIE.h});
        L += T*(1.0 - s)*(textureLod(uAir, at, 1.6 + log2(1.0 + h*0.35)).rgb*uScatter/(1.0 + 0.012*h) + uDusk*vec3(0.010, 0.024, 0.030)*ahead); T *= s;
      }
      float gone = near > 0.0 ? smoothstep(uFar, 3.3*uFar, 1.0/(near*slant)) : 1.0;                          // the ground dissolves into the horizon
      air = vec4(L + T*gone*uSky*vec3(0.05, 0.10, 0.12)*exp(-7.0*abs(rd.y))*(0.6 + 0.4*towards), T*(1.0 - gone));
    }`);
  // Largest blur in each 16×16 block and its neighbours, so that sharp areas stop early.
  const reach = E.shader('chip.reach', `
    in vec2 uv; out vec4 o; uniform sampler2D uHalf; uniform int uFirst;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), size = textureSize(uHalf, 0) - 1; float m = 0.0;
      if (uFirst == 1) for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) m = max(m, abs(texelFetch(uHalf, min(p*8 + ivec2(i, j), size), 0).a));
      else for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) m = max(m, texelFetch(uHalf, clamp(p + ivec2(i, j), ivec2(0), size), 0).r);
      o = vec4(m);
    }`);
  // Bokeh in one pass. The samples are spread like the seeds of a sunflower, each standing for the same area. One counts as far as its own circle of
  // confusion reaches this pixel, and otherwise leaves the mean as it is (an idea of Gustafsson 2018).
  const bokeh = E.shader('chip.bokeh', `
    #include <common>
    #include <golden>
    in vec2 uv; out vec4 o; uniform sampler2D uHalf, uReach; uniform float uSpacing;
    void main(){
      vec4 here = textureLod(uHalf, uv, 0.0); vec3 mean = here.rgb; vec2 way = vec2(1, 0), texel = 1.0/vec2(textureSize(uHalf, 0));
      float own = 0.5*abs(here.a), farthest = 0.5*textureLod(uReach, uv, 0.0).r, front = 0.0, taps = 1.0;
      float level = 0.5*log2(TAU*uSpacing) - 0.4;                                // samples as wide as the gaps between them
      for (int i = 0; i < 160; i++, way = GOLDEN*way){
        float away = sqrt(uSpacing*(uSpacing + 2.0*float(i))); if (away > farthest) break;
        vec4 tap = textureLod(uHalf, uv + away*way*texel, level); float circle = 0.5*abs(tap.a);
        if (tap.a > here.a) circle = min(circle, 2.0*own);                       // what lies behind must not spread over what is sharp in front of it
        float reaches = smoothstep(-0.6, 0.6, circle - away); taps++;
        mean += (tap.rgb - mean)*reaches/taps; front += tap.a <= -0.5 ? reaches : 0.0;
      }
      o = vec4(mean, max(saturate(2.0*own - 0.6), saturate(3.0*front/taps)));
    }`);
  const develop = E.shader('chip.develop', `
    #include <chip-lens>
    in vec2 uv; out vec4 o; uniform sampler2D uShot, uSoft, uHalf, uHaze; uniform float uShade;
    void main(){
      vec4 shot = textureLod(uShot, uv, 0.0), soft = textureLod(uSoft, uv, 0.0), air = vec4(0);
      vec2 px = 1.0/vec2(textureSize(uHaze, 0)), p = uv*vec2(textureSize(uShot, 0)); float own = blur(shot.a), sum = 0.0;
      for (int k = 0; k < 4; k++){                                               // haze from in front of a bond wire must not bleed into what is behind it
        vec2 at = (floor(p*0.5 + 0.5) + vec2(k & 1, k >> 1)*2.0 - 1.0)*px; float apart = textureLod(uHalf, at, 0.0).a - own, w = 1.0/(0.01 + apart*apart);
        air += w*textureLod(uHaze, at, 0.0); sum += w;
      }
      air /= sum; o = vec4((mix(expand(shot.rgb), soft.rgb, soft.a)*air.a + air.rgb)*(1.0 - uShade*smoothstep(0.42, 0.22, uv.y)), 1);
    }`);
  // A broken gate carries a red lamp, which is as large in the picture from near as from afar. What shows is its glow in the haze, and less of it where
  // the ray ends at something in front of it, other than the glass between lifted layers.
  const beacon = E.shader('chip.beacon', `
    #include <common>
    #include <camera>
    in vec2 uv; out vec4 o; uniform sampler2D uShot; uniform vec3 uLamp; uniform float uApart;
    void main(){
      vec3 rd = cameraRay(uv), to = uLamp - uEye;
      float far = 1.0/max(texture(uShot, uv).a*dot(rd, uCamZ)*(1.0 - uApart), 1e-4), s = dot(to, rd), h = max(length(to - rd*s), 1e-2), angle = h/max(s, 1.0);
      o = vec4(vec3(1.0, 0.045, 0.018)*(12.0*exp(-angle/0.0032) + 1.2*exp(-angle/0.014))*max(atan((far - s)/h) + atan(s/h), 0.0)/PI, 0);
    }`);
  // The gate that a click would break has a thin line round it, always as far from it and as wide in the picture, however small the gate is.
  const outline = E.program('chip.outline', `
    uniform mat4 uVP; uniform vec4 uGate; out vec2 vP;                           // x and z of its middle, tracks to a thousandth of the height of the picture there, and how bright the line is
    void main(){
      vP = (vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.0 - 1.0)*(vec2(1.9, 4.2) + 40.0*uGate.z); gl_Position = uVP*vec4(uGate.x + vP.x, 0.5, uGate.y + vP.y, 1);
    }`, `
    #include <common>
    in vec2 vP; out vec4 o; uniform vec4 uGate; uniform float uFine;             // pixels to that thousandth
    void main(){
      vec2 px = vec2(length(vec2(dFdx(vP.x), dFdy(vP.x))), length(vec2(dFdx(vP.y), dFdy(vP.y)))), q = (abs(vP) - vec2(1.9, 4.2))/(px*uFine) - 3.0;
      float d = abs(length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 2.0), line = smoothstep(1.5, 0.5, d);
      o = vec4(vec3(1.0, 0.93, 0.80)*1.5*line, max(line, 0.6*smoothstep(6.0, 1.0, d)))*uGate.w;
    }`);

  /* ── the machine at work ──────────────────────────────────────────────────── */
  const HALT = 0xE000, LINES = 130;                                              // a branch to itself; extra "nets": two supplies, 64 word lines, 64 bit lines
  const making = E.work(fabricate, { NET, PLAN, DIE, SPINE, KIND, GLYPHS, SIGNS, LAYERS, seed: 1 });
  making.catch(() => {});                                                        // reported when init() awaits it

  // busy: how often each net switches per clock edge; duty: for what share of the time it is high; calm: busy, averaged over seconds.
  let chip, gates, events, busy, duty, calm;
  const run = {};                                                                // the machine, how far it is, and how fast it goes: see begin()
  const heat = new Float32Array(4096), fetched = new Float32Array(256), rows = new Float32Array(64), cols = new Float32Array(64), drawn = new Uint8Array(4096);
  const traces = [heat, fetched, rows, cols, drawn];                             // what the program has left behind; drawn: 1 for every cell it has written

  // The clock of the tour. The machine starts in the middle of an instruction; three multiplications follow, one per bar of the music, so slow
  // that each edge can be watched on its way through the logic. For each edge: when it comes, and how many tracks the wave then covers at a
  // steady pace, and until when. After that it rushes on, to be through all the logic by the next one.
  // The clock takes off a tenth of a second before the music drops, for that is what the light needs to fill the multiplier; the picture is finished when the drums stop.
  const EDGES = [[-1.94, 86, 1.5], [2, 900, 3.1], [3.5, 1500, 3.8], [4, 2900, 5.2], [5.5, 1500, 5.8], [6, 2900, 7.2]];
  const FIRST = 161156, SPIN = 7.9, CRUISE = 12.2, DONE = 20, IDLE = 2;            // instructions done beforehand; when the clock speeds up, stops speeding up, and the picture is finished; edges per second at SPIN
  // x: share of the time between two edges. Covers `reach` of the clock period at a steady pace in the first `share` of it, then accelerates.
  const bend = (x, reach, share) => { const pace = reach / share; return pace * x + (1 - pace) * Math.max(0, (x - share) / (1 - share)) ** 3; };
  let finalRate, growth;
  const planClock = left => {                                                    // left: edges still to run at SPIN
    let lo = 1e3, hi = 1e7;
    for (let k = 0; k < 60; k++) {
      finalRate = Math.sqrt(lo * hi); growth = Math.log(finalRate / IDLE) / (CRUISE - SPIN);
      if (finalRate / growth + (DONE - CRUISE) * finalRate < left) lo = finalRate; else hi = finalRate;
    }
  };
  const rateAt = t => t < SPIN ? 1 : Math.min(finalRate, IDLE * Math.exp(growth * (t - SPIN)));                    // edges per second
  const edgesAt = t => {                                                         // edges since the machine started
    if (t >= SPIN) return 1 + EDGES.length + (rateAt(t) - IDLE) / growth + finalRate * Math.max(0, t - CRUISE);
    let i = EDGES.length - 1; while (t < EDGES[i][0]) i--;
    const [from, tracks, until] = EDGES[i], length = (EDGES[i + 1]?.[0] ?? SPIN) - from;
    return 1 + i + bend((t - from) / length, tracks / chip.period, (until - from) / length);
  };

  const measure = share => {                                                     // what the last bursts have counted, blended into the running averages
    for (let n = 0; n < chip.nNets; n++) { busy[n] += (gates.toggles[n] / gates.sampled - busy[n]) * share; duty[n] += (gates.high[n] / gates.sampled - duty[n]) * share; }
    gates.toggles.fill(0); gates.high.fill(0); gates.sampled = 0;
  };
  const begin = (program, instructions = 0) => {
    const m = newMachine(labels.get(program)); for (let i = 0; i < instructions; i++) execute(m, rom);
    const ahead = twin(m);                                                       // look ahead, to know the traffic before it starts
    gates.last.fill(0); for (let b = 0; b < 8; b++) gates.burst(ahead, 16, true);              // the same every time, whatever has run before
    measure(1); calm.set(busy);
    m.written.fill(0); m.fetched.fill(0); gates.settle(m); events.load(gates.v); for (const x of traces) x.fill(0);
    // clock: edges since now; edge: the next one for the event-driven gates; done: instructions the fast ones have finished; front: the clock as a distance, in tracks
    Object.assign(run, { program, from: instructions, machine: m, second: null, clock: 0, edge: 0, done: 0, time: 0, front: 0, step: 1, speed: 0, glow: 0, rate: 0, flow: 0 });
    Object.assign(run, { drop: 0, chase: 0, fast: false, paused: false, stopAt: 0, idle: 0, writing: 0, repaired: false, homing: false });
    Object.assign(run, { cells: 0, latest: 0, wrong: 0 });                       // cells of the picture drawn so far, the instruction that drew the last of them, and how many are wrong
  };
  const OWN = 1e5;                                                               // edges per second that the gates manage by themselves, in about 2 ms a frame
  // Move the machine on to `clock` edges since begin(), at about `rate` edges per second: slowly event by event, faster one instruction after another, and
  // beyond OWN in bursts. second: the machine of the emulator that follows.
  const advance = (clock, rate, dt) => {
    const m = run.machine, P = chip.period, front = P * clock;
    if (run.fast && rate < 8) { gates.settle(m); events.load(gates.v); run.fast = false; run.edge = 2 * Math.ceil(clock / 2); }
    while (!run.fast && run.edge <= clock) {
      if (rate > 14 && run.edge && !(run.edge & 1)) { events.save(m); run.fast = true; run.done = run.edge / 2; }
      else { events.edge(run.edge * P, 1 - (run.edge & 1), m); m.count += run.edge++ & 1; }
    }
    if (run.fast) {
      let todo = Math.floor((clock + 1) / 2) - run.done; run.done += todo;
      if (fault) gates.walk(m, todo);                                            // nobody has to follow a machine that is known to be wrong
      else if (rate <= OWN || !intact) {
        if (intact && todo > 5000) for (run.second = null; todo > 1000; todo -= 16) gates.burst(m, 16);             // the film has been moved on: catch up
        gates.walk(m, intact ? todo : Math.min(todo, 256), 16, run.second ??= twin(m));
      }
      else for (let b = 0; todo > 0; b++, todo -= 16) {                          // beyond the gates' share of the frame the emulator goes on alone
        const n = Math.min(todo, 16); run.second = null; if (b < TIER.bursts) gates.burst(m, n, b < 6); else for (let i = 0; i < n; i++) execute(m, rom);
      }
    } else { run.second = null; events.run(front); }
    if (gates.sampled) measure(1 - Math.exp(-dt * (fault ? 3 : 9)));
    if (front > run.front || dt > 1e-3) { run.step = Math.max(0.5, front - run.front); run.speed = (front - run.front) / dt; }                          // a paused film is drawn again with next to no time gone by
    run.glow = Math.max(run.speed, run.glow * Math.exp(-dt / lerp(0.05, 0.35, run.drop)));       // what the wave leaves behind cools in its own time, however slowly the next one starts
    Object.assign(run, { clock, rate, front, flow: (run.flow + dt * lerp(90, 330, clamp(Math.log10(Math.max(rate, 1)) / 4.6))) % 36864 });
  };
  const counter = () => run.fast ? run.machine.pc : events.bus(NET.PC, 16);

  // A gate can be broken: one of its inputs is tied to 0, and a NAND gate then answers 1 whatever the other input says. 804 of the 5,203 gates can fail like that and every cell of the picture still comes out right; with 49 others
  // no cell is ever written, and with the rest the picture is wrong or unfinished. For each of those offered here: the clock, as on the slider, at
  // which its picture takes 11 to 15 seconds.
  const FAULTS = [[2472, 4.6], [2215, 4.15], [81, 4.6], [2487, 4.55], [21, 4.65], [2651, 3.9], [5171, 4.6], [2652, 4.3]];
  const ALONE = 4.65;                                                            // for any other: about as fast as OWN allows. The right picture takes 12 seconds then
  const LOW = NET.CLK + 1;                                                       // a net that nothing drives
  const tie = (gate, from, to) => { for (const pins of [chip.inA, chip.inB]) if (pins[gate] === from) pins[gate] = to; };       // an inverter has both of its pins on one net
  const BLOCKS = { REGISTERS: 'the registers', ALU: 'the ALU', MULTIPLIER: 'the multiplier', CONTROL: 'the control logic', PC: 'the program counter' };
  let fault = null, lent = null, presses = 0;                                    // lent: the clock that a fault has set, and the one before it
  let places, right, shown;                                                      // x and z of every gate; the picture as it should be; the last frame of this act
  const mend = () => {
    if (fault) { tie(fault.gate, LOW, fault.input); fault = null; events = eventGates(chip); gates.wrong = gates.checked = 0; }
  };
  const start = (program, clock) => { begin(program); scene.c.clock = run.slider = clock; };
  const lend = clock => { const { c } = scene; lent = { clock, own: lent?.clock === c.clock ? lent.own : c.clock }; return clock; };
  const snap = (gate, clock = FAULTS.find(f => f[0] === gate)?.[1] ?? ALONE) => {
    mend(); const x = places[2 * gate], z = places[2 * gate + 1], u = x + SPINE;
    const block = Object.keys(BLOCKS).find(b => { const { u: west, v, cols, rows } = PLAN[b]; return u > west - 2 && u < west + 4 * cols && -z > v && -z < v + 10 * rows; });
    fault = { gate, clock, input: chip.inA[gate], x, z, block: BLOCKS[block] }; tie(gate, fault.input, LOW);
    events = eventGates(chip); start('mandelbrot', lend(clock));
  };
  // In Explore it stays broken until it is repaired, also while the checks are open; but not once another act has been drawn, or the film. Then the clock is given back, too.
  const forget = film => { if (!film && E.info === shown) return; mend(); if (lent?.clock === scene.c.clock) scene.c.clock = lent.own; lent = null; };

  /* ── the act ──────────────────────────────────────────────────────────────── */
  const FACES = Uint16Array.from([7, 3, 2, 6, 7, 2, 3, 7, 1, 7, 5, 1, 5, 7, 4, 7, 6, 4]), RING = 8, RINGS = 25;       // the top of a box first; a bond wire is a tube of rings
  const TUBE = Uint16Array.from({ length: 6 * RING * (RINGS - 1) }, (_, i) => { const quad = i / 6 | 0, c = [0, 1, 2, 2, 1, 3][i % 6]; return RING * ((quad / RING | 0) + (c & 1)) + (quad + (c >> 1)) % RING; });
  const BASE = [0, 1.0, 2.8, 5.0, 7.8, 11.5, 19], TOP = [0.5, 1.5, 3.3, 5.5, 8.5, 12.4, 20.4], GAP = 125;           // heights of the layers in tracks, and how far apart they can be pulled
  let tiles, lit, wires, nets, netData, memory, memoryData, cover, grain, glow, glowTarget, air, full, multi, shot, bare, half, soft, near;

  const slot = n => (n >> 7) * 1024 + (n & 127) * 4;                             // where the two texels of net n are: here, and 512 further on
  const publish = (dt, judged) => {                                              // simulation state → textures; whatever was touched glows, and cools off. judged: cells that differ from the right picture are marked
    const m = run.machine, [cells, lines, fetches] = [0.4, 2.5, 5].map(rate => Math.exp(-dt * rate)), writes = m.written.reduce((a, b) => a + b, 0);
    run.writing = lerp(writes / Math.max(dt, 1e-3), run.writing, Math.exp(-dt * 3));             // cells written per second. A program that never stops would dazzle, so each write shines less
    const glare = Math.min(1, 1500 / run.writing);
    for (let k = 0; k < 64; k++) { rows[k] *= lines; cols[k] *= lines; }
    const over = run.idle > 0.2; let done = 0, wrong = 0;                        // once the machine has stopped, cells that it has left out are wrong too
    for (let i = 0; i < 4096; i++) {
      if (m.written[i]) { heat[i] = rows[i >> 6] = cols[i & 63] = drawn[i] = 1; m.written[i] = 0; } else heat[i] *= cells;
      const spoilt = judged && (over || drawn[i] === 1) && m.ram[i] !== right[i]; done += drawn[i]; if (spoilt) wrong++;
      memoryData[2 * i] = m.ram[i] + (spoilt ? 16 : 0); memoryData[2 * i + 1] = 255 * heat[i] * glare;
    }
    if (done !== run.cells) run.latest = m.count;
    run.cells = done; run.wrong = wrong;
    if (!run.fast) { const at = events.bus(NET.A, 12); rows[at >> 6] = cols[at & 63] = m.fetched[events.bus(NET.PC, 8)] = 1; }
    for (let w = 0; w < 256; w++) {
      fetched[w] = m.fetched[w] ? 1 : fetched[w] * fetches; m.fetched[w] = 0;
      for (let k = 0; k < 16; k++) memoryData[8193 + 32 * w + 2 * k] = 255 * fetched[w];
    }
    memory.upload(memoryData);
    for (let n = 0; n < chip.nNets; n++) {
      const i = slot(n); events.ages(n, run.front, netData, i);
      calm[n] += (busy[n] - calm[n]) * (1 - Math.exp(-dt / 2));
      netData[i + 512] = run.fast ? duty[n] : events.value[n]; netData[i + 513] = duty[n]; netData[i + 514] = busy[n]; netData[i + 515] = calm[n];
    }
    for (let k = 0; k < 128; k++) netData[slot(chip.nNets + 2 + k) + 512] = glare * (k < 64 ? rows[k] : cols[k - 64]);
    nets.upload(netData);
  };

  // The camera: time, the point it looks at (north is −z, the clock runs up x = 0), how far away it is, its heading (0 north, 90 east) and how
  // steeply it looks down, in degrees.
  const flight = path([
    [-0.5, 0.1, 7.4, -24, 21.4, -3.3, 10.8], [1.5, 1.4, 7.4, -68, 23.4, -0.2, 10.1],                       // behind the first pulse
    [2.2, 9, 6, -80, 28.4, 13.3, 12.2], [3, 20, 4.5, -92, 37.3, 26.9, 16.0], [3.5, 29, 3.9, -107, 52, 30, 18.6],                    // along the adder
    [4, 50, 0, -150, 99, 31.3, 19.5], [4.5, 70, 0, -214, 146, 33, 18], [5, 93, 0, -280, 192, 35.5, 16],      // up between two supply straps
    [5.5, 116, 0, -330, 207, 40.5, 14], [6, 135, 0, -364, 196, 46, 13], [6.5, 157, 0, -406, 206, 47, 15.2],                         // low over the metal, with the bond wires on the horizon
    [7, 157, 0, -433, 235, 42.5, 20.4], [7.5, 126, 0, -434, 261, 34.5, 25.4], [8, 91, 0, -432, 283, 25.5, 28],                      // and up, until the multiplier is in the picture
    [9, 44, 0, -468, 268, 9, 19], [10, 10, 0, -490, 218, 1, 12.5], [11, 4, 0, -540, 195, -2, 11.5],        // low along the operand buses
    [12, 2, 0, -600, 188, -3, 12.5], [13, 2, 0, -672, 205, 2, 18],
    [14.3, 8, 0, -745, 311, 16.8, 20.3], [15.2, 20, 0, -756, 264, 34.8, 14.5], [15.95, 14, 0, -742, 266, 35.0, 21.5],               // down to the memory
    [16.95, 17, 0, -634, 640, 40, 34], [17.85, -50, 0, -327, 1420, 45.5, 41],                               // back, until the whole machine is in the picture
    [18.4, -50, 0, -296, 1500, 46, 42], [19.5, -47, 0, -295, 1470, 43.5, 43], [20.3, -20, 0, -330, 1400, 40, 45],
    [21.3, 3, 0, -680, 570, 8, 80], [21.8, 0, 0, -698, 520, 1, 89],                                        // straight above the finished picture, held high to leave room for a line of text
    [22.5, 0, 0, -720, 208, 0, 90],                                                                        // and into it
  ].map(([t, x, y, z, far, ...turn]) => [t, [x, y, z, Math.log(far), ...turn]]));
  // What the tour looks at, and in what light, at time t.
  const tour = t => {
    const [x, y, z, far, heading, down] = flight(t), h = heading * Math.PI / 180, p = down * Math.PI / 180, level = [Math.sin(h), 0, -Math.cos(h)];
    const away = Math.exp(far) - 14 * clamp((t - 22.5) / 1.5) ** 3.1;            // the last 1.5 seconds follow the camera of the next act, at 20 tracks to its unit
    const sweep = smooth(6, 12.5, t), pass = smooth(17.6, 20.8, t);
    return {
      eye: V.add([x, y + away * Math.sin(p), z], V.mul(level, -away * Math.cos(p))), target: [x, y, z],
      up: V.add([0, 1, 0], V.mul(level, 1e3 * smooth(60, 85, down))),            // north is up when looking straight down
      fov: 40 + 12 * (1 - smooth(4, 13, t)), lift: 0,
      lamps: (1 + 0.45 * pulse(16.9, 18.4, 20.6, 21.4, t)) * (1 - 0.5 * smooth(18.4, 19.9, t)) * (1 - 0.7 * smooth(19.97, 20.22, t)),   // the studio
      key: t < 4 ? [0, 0.5, 0.35 * (1 - smooth(1.5, 3.5, t))]                    // its travelling lamp: on the first wire,
        : t < 15 ? [lerp(-0.75, 0.7, sweep), 0.62, pulse(5.5, 7.5, 11, 13, t)]   // over the copper,
        : [lerp(0.5, 0.16, pass), lerp(0.6, 0.9, pass), 0.5 * pulse(16.9, 18.3, 19.97, 20.22, t)],          // then over the finished machine
      surge: 1 + 7 * smooth(18, 19.95, t) ** 2 * (1 - smooth(19.97, 20.25, t)),  // the logic, but not the memory, runs hot towards the end,
      flare: 1 + 1.4 * pulse(19.93, 20, 20, 21.2, t),                            // and the finished picture lights up once
      signal: 1 - 0.92 * smooth(19.97, 20.22, t),                                // the last cell is written: the wires go dark, and the studio with them
      power: 1 - smooth(20.9, 22.5, t),                                          // everything goes dark but the picture
      stop: smooth(12.5, 17, t),                                                 // the lens closes for the picture, which is brighter than the wires
      shade: (0.4 + 0.1 * smooth(5.8, 6.6, t)) * pulse(3, 3.8, 9, 9.8, t),       // a graduated filter over the foreground, while it streams past and there are words on it
      // The blocks are named once every name is in the picture, FRAME BUFFER also before the camera goes down to it. In the dive they would be in the way.
      names: [smooth(17.4, 18, t), smooth(8.1, 8.8, t) * (1 - pulse(9.1, 9.7, 16.7, 17.3, t))].map(x => x * (1 - smooth(20.3, 20.9, t))),
      grid: smooth(21.7, 22.6, t), keep: [1 - smooth(23.1, 24, t), t - 24],               // its words draw together into points, and these forget their colours
    };
  };
  // Explore. With a gate broken, and until the right picture has been drawn again, the camera comes close, so that the memory and the lamp just fit into
  // the picture. It follows a point that itself follows the goal, and so sets off as gently as it arrives. near: 0 the usual view, 1 the close one.
  const TURN = 0.3, goal = { near: 0, x: 0, z: 0, away: 0 }, lead = { ...goal }, close = { ...goal };
  const approach = dt => {
    const k = 1 - Math.exp(-2.8 * dt), I = E.input; goal.near = fault || run.repaired ? 1 : 0;
    if (fault) {                                                                 // the view has to hold 200 tracks round the middle of the memory, and the lamp, but neither of them where the sentence stands
      const C = Math.cos(TURN), S = Math.sin(TURN), z = fault.z + 720, right = Math.max(200, C * fault.x + S * z), front = Math.max(200, C * z - S * fault.x);
      const [far, low] = front < 294 ? [1.656, 0.176] : [1.34, 0.105];           // these and 1.68 belong to this lens and angle
      goal.away = Math.max(far * (200 + front), 1.68 * (200 + right) * full[1] / full[0]);
      const x = right / 2 - 100 + 0.04 * goal.away, y = front / 2 - 100 + low * goal.away; goal.x = C * x - S * y; goal.z = S * x + C * y - 720;
    }
    for (const key in goal) {
      if (close.near < 1e-3 && key !== 'near') lead[key] = close[key] = goal[key];
      lead[key] += (goal[key] - lead[key]) * k; close[key] += (lead[key] - close[key]) * k;
    }
    if (I.down || Math.abs(I.yaw) + Math.abs(I.pitch) + Math.abs(I.tzoom - 1) < 1e-3) run.homing = false;    // the viewer's hand is stronger,
    if (run.homing) { I.yaw *= 1 - k; I.pitch *= 1 - k; I.tzoom = lerp(I.tzoom, 1, k); }                     // but what was turned before the press is let go of
  };
  const comeBack = () => { run.homing = true; E.input.yaw -= TAU * Math.round(E.input.yaw / TAU); };
  // The gate that is seen at a point of the picture, x and y from −1 to 1, or the nearest one: in the usual view a gate is only a few pixels wide.
  let sight;                                                                     // the camera of the last frame
  const gateAt = ({ x, y }) => {
    const { eye, fwd, right, up, fov, aspect } = sight, k = Math.tan(fov / 2), ray = V.add(fwd, V.add(V.mul(right, k * aspect * x), V.mul(up, k * y)));
    if (Math.max(Math.abs(x), Math.abs(y)) > 1 || ray[1] > -1e-3) return -1;
    const far = (TOP[0] - eye[1]) / ray[1], X = eye[0] + far * ray[0], Z = eye[2] + far * ray[2]; let gate = -1, least = (0.032 * k * far) ** 2;       // 1.6 % of the height of the picture
    for (let g = 0; g < chip.nGates; g++) {
      const a = Math.max(Math.abs(places[2 * g] - X) - 1.9, 0), b = Math.max(Math.abs(places[2 * g + 1] - Z) - 4.2, 0), off = a * a + b * b; if (off < least) { least = off; gate = g; }
    }
    return gate;
  };
  // Under a mouse at rest it is outlined, and the camera holds still, so that it is the one that a click then breaks. After a click not before the mouse moves again.
  const aim = { gate: -1, light: 0, held: 0, x: 0, y: 0, pressed: null };        // light: of the line round it; held: how long the camera has stood still for it; x, y: the last click; pressed: the gate that was pressed
  const point = dt => {
    const I = E.input, gate = sight && I.over && !I.down && (I.x !== aim.x || I.y !== aim.y) ? gateAt(I) : -1; scene.hand = gate >= 0; if (scene.hand) aim.gate = gate;
    aim.pressed = I.down && sight ? aim.pressed ?? gateAt(I) : null;
    aim.light += (scene.hand - aim.light) * (1 - Math.exp(-14 * Math.max(dt, 1 / 60))); aim.held += dt * aim.light;
  };
  // Lifting the layers only moves the camera back and up with them, so that cause and effect stay together.
  const roam = (t, c) => {
    const lift = smoother(0, 1, c.lift), near = close.near * (1 - lift), turn = lerp(0.66 + 0.2 * Math.sin(t * 0.05), TURN, near), down = lerp(0.62, 1.05, near);
    const away = lerp(lerp(1280, 2150, lift), close.away, near), target = [lerp(lerp(40, 120, lift), close.x, near), 2.6 * GAP * lift, lerp(-430, close.z, near)];
    return {
      eye: V.add(target, [-away * Math.sin(turn) * Math.cos(down), away * Math.sin(down), away * Math.cos(turn) * Math.cos(down)]), target, up: [0, 1, 0], fov: 40, lift,
      lamps: c.light * (1 + 0.8 * lift), key: [0.35 + 0.3 * Math.sin(0.11 * t), 0.75, 0.5 * (1 - lift)], signal: 1, power: 1, stop: 0.5 * (1 - lift), shade: 0, names: [1, 1], grid: 0, keep: [0, 0],
    };
  };

  const paint = (list, program, uniforms, target, options) => { E.begin(target, options); program.use(uniforms); for (const t of list) t.mesh.raw(options); };
  // The tiles inside the picture, the nearest first. Beyond `limit` wires and vias have become sheets.
  const inView = ({ vp }, roof, limit) => {
    const seen = [];
    for (const t of tiles) {
      let outside = 31, near = Infinity;
      for (let k = 0; k < 8; k++) {
        const x = (k & 1 ? t.u1 : t.u0) - SPINE, y = k & 2 ? roof : -60, z = -(k & 4 ? t.v1 : t.v0), [a, b, , w] = [0, 1, 2, 3].map(i => vp[i] * x + vp[i + 4] * y + vp[i + 8] * z + vp[i + 12]);
        outside &= (w < 0) | (a < -w) << 1 | (a > w) << 2 | (b < -w) << 3 | (b > w) << 4; near = Math.min(near, w);
      }
      if (!outside && (near < limit || t.long || t.part === 2)) seen.push({ ...t, near });
    }
    return seen.sort((a, b) => a.near - b.near);
  };

  const draw = (out, s, { eye, target, up, fov, lift, lamps, key, signal, power, stop, shade, names, grid, keep, surge = 1, flare = 1 }) => {
    const { w: W, h: H } = multi, raised = (y, i) => y + GAP * lift * Math.max(0, i - 1), base = BASE.map(raised), top = TOP.map(raised), apart = smooth(0, 0.3, lift);
    eye = E.orbit(eye, target, up);
    if (s.free) {                                                                // over the die the camera stays above the metal, or between the layers once they are apart; beside it above the wires
      const beside = Math.max(DIE.u - SPINE - eye[0], eye[0] - DIE.u - DIE.w + SPINE, eye[2] + DIE.v, -DIE.v - DIE.h - eye[2]);
      eye[1] = Math.max(eye[1], lerp(lerp(top[6] + 12, 40, lift), 0.16 * V.dist(eye, target), smooth(0, 150, beside)));
    }
    const away = V.dist(eye, target), cam = E.camera({ eye, target, up, fov, near: Math.max(0.4, 0.02 * (away - 400)), far: Math.max(4000, 5 * away) }, W, H); if (s.free) sight = cam;
    const facing = Math.atan2(cam.right[2], cam.right[0]), lens = [away, 3.2 * H / 872, 26 * H / 872];
    const distant = Math.max(apart, smooth(380, 640, away));                     // from here on wires are thinner than a pixel
    const high = smooth(30, 130, eye[1]), bits = (1 + 0.06 * s.m.kick) * lerp(1, 1.8, high) * lerp(1, 0.62, stop);              // the exposure opens up with height, as it would at night
    const rush = smooth(3000, 12000, run.glow), { chase } = run;                 // of the wave: 1 when it is too fast to follow, 1 when it is slow enough to walk behind
    lamps *= power;
    const u = {
      ...cam.u, uBase: base, uTop: top, uApart: apart, uSheets: distant, uPixel: 2 * Math.tan(cam.fov / 2) / H, uTexels: glow.w / DIE.w,
      uNets: nets, uLines: chip.nNets + 2, uMemory: memory, uCover: cover, uGlow: glow, uAir: air, uGrain: grain,
      // The wave: how far it came in this frame, how long and how hot its head is, how long its tail. Close to the lens a head fills much of the picture, and one
      // after another they would flicker, so there they are half as hot. Then the lights that stand for too many waves.
      uStep: run.step, uHead: 0.72 + 0.004 * run.speed + 0.1 * chase, uHot: lerp(26, 4, rush) * lerp(0.5, 1, smooth(45, 100, away)) + 220 * chase, uChase: chase,
      uTail: Math.max(1, 4.5 * (1 - chase) + Math.min(lerp(0.055, 0.12, run.drop) * run.glow, lerp(1500, 7000, run.drop))), uRush: rush,
      uFast: smooth(2.5, 7, run.rate), uFlow: run.flow,
      uSignal: power * signal * bits, uBits: bits * flare, uSurge: surge, uFlash: Math.min(1, 180 / run.writing), uGrid: grid, uKeep: keep,
      uClose: s.free ? 1 : 0.4,                                                  // brightness of metal right in front of the lens, where in the tour several wires a second stream past
      uLamps: lamps, uDusk: power, uFacing: facing, uKey: key, uSigns: names.map(x => x * smooth(45, 100, eye[1]) * lerp(1, 1.6, smooth(380, 1000, away)) * Math.max(0, 1 - 6 * apart)),
    };
    paint(lit, glowMap, { ...u, uStep: Math.max(run.step, 1.5 / u.uTexels) }, glowTarget, { blend: 'add', clear: true, count: 6 }); glow.mip();      // an edge shorter than a texel would flicker
    E.pass(airMap, { uGlow: glow }, air); air.t.mip();
    paint(inView(cam, top[6], distant === 1 ? 0.8 / u.uPixel : Infinity), boxes, u, multi, { depth: 'on', clear: true });
    if (!grid && lift < 0.03) wires.draw(bonds, { ...u, uPadTop: top[6], uGauge: 3.2 * (1 - smooth(0, 0.03, lift)) }, multi, { depth: 'on' });
    if (distant) { multi.resolve(bare); E.pass(sheets, { ...u, uShot: bare, uLens: lens }, shot); } else multi.resolve(shot);
    E.pass(haze, {
      ...cam.u, uLens: lens, uShot: shot, uAir: air, uDense: 0.0032 * power * (1 - apart), uFloor: top[5], uScatter: lerp(1.5, 2.1, high) * lerp(1, 0.28, stop),
      uDusk: power, uSky: lamps * (1 - 0.95 * apart), uFar: Math.max(900, 1.5 * away), uAhead: [Math.sin(facing), -Math.cos(facing)], uSteps: TIER.steps,
    }, half);
    E.pass(reach, { uHalf: half.tex[0], uFirst: 1 }, near.a); E.pass(reach, { uHalf: near.a, uFirst: 0 }, near.b);
    half.tex[0].mip(); E.pass(bokeh, { uHalf: half.tex[0], uReach: near.b, uSpacing: TIER.spacing }, soft);
    E.pass(develop, { uLens: lens, uShade: shade, uShot: shot, uSoft: soft, uHalf: half.tex[0], uHaze: half.tex[1] }, out);
    if (!s.free) return;
    if (fault) {                                                                 // the lamp hangs above the metal, between the gate and the eye, so that in the picture it is where the gate is
      const high = lerp(top[6] + 9, 4, smooth(0, 0.2, lift)), k = (high - TOP[0]) / (eye[1] - TOP[0]);
      E.pass(beacon, { ...cam.u, uShot: shot, uApart: apart, uLamp: [lerp(fault.x, eye[0], k), high, lerp(fault.z, eye[2], k)] }, out, { blend: 'add' });
    }
    if (aim.light > 0.01) {
      const at = [places[2 * aim.gate], TOP[0], places[2 * aim.gate + 1]], fine = 2 * Math.tan(cam.fov / 2) * V.dot(V.sub(at, eye), cam.fwd) / 1000;
      E.points(outline, { uVP: cam.vp, uGate: [at[0], at[2], fine, aim.light], uFine: full[1] / 1000 }, 4, out, { mode: 'strip', blend: 'premul' });
    }
  };

  /* ── checks ───────────────────────────────────────────────────────────────── */
  // A netlist put through its paces: each next() runs sixteen random instructions from a random state.
  const randomly = netlist => {
    const random = rng(8), any = () => random.int(65536), program = new Uint16Array(256), trial = parallelGates(netlist, program), m = newMachine(0); let turn = 0;
    trial.next = () => {
      if (turn++ % 50 === 0) { program.forEach((_, i) => { program[i] = any(); }); m.ram.forEach((_, i) => { m.ram[i] = any() & 15; }); }
      m.r.forEach((_, i) => { m.r[i] = any(); }); Object.assign(m, { pc: any(), a: any(), b: any() }); for (const flag of 'zncv') m[flag] = any() & 1;
      trial.burst(m, 16);
    };
    return trial;
  };
  // Runs a program to its end, photographs the picture with the camera of the film at 21.6 s, when all of it is in the frame, and reads the words off the
  // pixels. All of it on simulators of its own, and then the film is put back as it was.
  const photograph = program => {
    const W = 1920, H = 872, view = tour(21.6), picture = E.target({ w: W, h: H });
    const film = { ...run }, input = { ...E.input }, asked = full, parts = [gates, events, busy, duty, calm], kept = traces.map(x => x.slice());
    E.resetInput(); scene.resize(W, H); gates = parallelGates(chip); events = eventGates(chip); [busy, duty, calm] = [busy, duty, calm].map(x => new Float32Array(x.length));
    begin(program); const m = run.machine;
    while (rom[m.pc & 255] !== HALT && m.count < 8e5) if (fault) gates.walk(m, 1000, 0); else gates.burst(m, 16);             // with a gate broken they might never come to the end
    run.fast = true; run.machine.written.fill(0); publish(0.1);                  // long enough ago for no cell to glow from being written
    draw(picture, { m: { kick: 0 } }, view);
    const px = E.read(picture), { vp } = E.camera(view, W, H), { wrong } = gates;
    picture.free(); if (asked) scene.resize(...asked);
    Object.assign(E.input, input); Object.assign(run, film); [gates, events, busy, duty, calm] = parts; traces.forEach((x, k) => x.set(kept[k]));
    if (wrong && !fault) throw new Error(`the gates got ${wrong} state bits wrong on the way`);
    return Array.from({ length: 4096 }, (_, i) => [0, 1, 2, 3].reduce((word, bit) => {
      const x = PLAN.RAM.u - SPINE + 5 * (i & 63) + (bit & 1 ? 3.75 : 1.25), z = -PLAN.RAM.v - 5 * (63 - (i >> 6)) - (bit & 2 ? 1.25 : 3.75);
      const [a, b, w] = [0, 1, 3].map(k => vp[k] * x + vp[k + 4] * TOP[0] + vp[k + 8] * z + vp[k + 12]);
      const at = 4 * (Math.floor((b / w * 0.5 + 0.5) * H) * W + Math.floor((a / w * 0.5 + 0.5) * W)); return word | (Math.max(px[at], px[at + 2]) > 1) << bit;
    }, 0));
  };
  // The Mandelbrot program written down again as plain arithmetic, in 4096ths: products are rounded down and clipped, sums wrap round.
  const mandelbrotByRule = () => Array.from({ length: 4096 }, (_, i) => {
    const times = (a, b) => clamp(Math.floor(a * b / 4096), -32768, 32767), wrap = x => ((x + 32768) % 65536 + 65536) % 65536 - 32768, cx = -8900 + 176 * (i & 63), cy = 5600 - 176 * (i >> 6);
    for (let turn = 0, x = cx, y = cy; turn < 32; turn++) {
      const a = times(x, x), b = times(y, y), c = times(x, y); if (a + b >= 16384) return Math.min(turn, 15);
      y = wrap(2 * c + cy); x = wrap(a - b + cx);
    }
    return 0;
  });
  const tests = [
    { name: 'State bits the gates get wrong', unit: 'of 3,640,000', expect: 0, abs: 0,
      source: '20,000 random instructions from random states, against an emulator of the sixteen instructions, written apart from the gates', run: async () => {
      const trial = randomly(chip); for (let k = 0; k < 1250; k++) trial.next(); return trial.wrong;
    } },
    { name: 'State bits that go wrong when the gates run a program by themselves', unit: 'of 3,620,000', expect: 0, abs: 0,
      source: 'The first 20,000 instructions of the Mandelbrot program, as in the film. The emulator only follows, and is compared after each', run: async () => {
      const own = parallelGates(chip), m = newMachine(labels.get('mandelbrot')); own.walk(m, 20000, 0, twin(m)); return own.wrong;
    } },
    // Of the 54 faults that go unnoticed, 32 let the operands of an idle multiplier through and 16 let its result through, but either switch alone keeps
    // it off the bus. Five would show only for products that no two 16-bit numbers have: all 2³² pairs were tried. One repeats a condition the next gate tests again.
    { name: 'Faults planted in the gates, one at a time, and caught by that check', unit: 'of 19,690', expect: 19636, abs: 0,
      source: 'Every pin of every gate, stuck at 0 or at 1. The other 54 change no result: most are a second switch behind one that is already off', run: async () => {
      const broken = { ...chip, inA: chip.inA.slice(), inB: chip.inB.slice(), next: chip.next.slice() }, { inA, inB, next } = broken, trial = randomly(broken);
      const readers = Array.from({ length: chip.nNets }, () => []); let sum = 0;     // every place where a net is read
      for (const list of [inA, inB, next]) list.forEach((net, i) => readers[net].push([list, i])); readers[chip.store].push([broken, 'store']);
      const caught = (pins, net) => {                                            // when these pins read another net instead of their own
        const own = pins.map(([list, i]) => list[i]); for (const [list, i] of pins) list[i] = net;
        trial.wrong = 0; for (let k = 0; k < 1500 && !trial.wrong; k++) trial.next();
        pins.forEach(([list, i], k) => { list[i] = own[k]; }); return trial.wrong ? 1 : 0;
      };
      for (let g = 0; g < chip.nGates; g++) {
        const a = inA[g], b = inB[g];
        sum += caught([[inA, g]], LOW) + caught(readers[NET.GATES + g], LOW);    // an input at 0 is an output at 1
        if (a !== b) sum += caught([[inA, g]], b) + caught([[inB, g]], a);       // with one input at 1, a gate just inverts the other
      }
      return sum;
    } },
    { name: 'Wrong products from the array multiplier', unit: 'of 20,000', expect: 0, abs: 0,
      source: '20,000 random pairs of signed 16-bit numbers, against the multiplication built into JavaScript', run: async () => {
      const random = rng(9), { v, sweep } = parallelGates(chip); let wrong = 0;
      const read = (nets, p) => nets.reduce((x, n, k) => x | (v[n] >>> p & 1) << k, 0), bus = base => Array.from({ length: 16 }, (_, k) => base + k);
      v.fill(-1, NET.INS + 12, NET.INS + 15);                                    // MUL, in all 32 patterns
      for (let k = 0; k < 625; k++) {
        for (const n of [...bus(NET.A), ...bus(NET.B)]) v[n] = random.int(2 ** 32);
        sweep(); for (let p = 0; p < 32; p++) if (read(chip.product, p) !== Math.imul(signed(read(bus(NET.A), p)), signed(read(bus(NET.B), p)))) wrong++;
      }
      return wrong;
    } },
    { name: 'Finished Mandelbrot picture: cells that differ', unit: 'of 4,096', expect: 0, abs: 0,
      source: 'The same fixed-point arithmetic written in JavaScript. The picture is read back from pixels, as the camera of the film sees it at 21.6 s', run: async () => {
      const rule = mandelbrotByRule(); return photograph('mandelbrot').filter((word, i) => word !== rule[i]).length;
    } },
    { name: 'Primes below 4,096 left standing by the sieve', source: 'OEIS A007053: 564. Counted in the pixels', expect: 564, abs: 0, run: async () => photograph('sieve').filter(word => word & 8).length },
    { name: 'Metal on screen against the netlist: breaks and shorts', unit: 'on 16,196 pins', expect: 0, abs: 0,
      source: 'Layout versus schematic: boxes that touch are joined, and must connect exactly the pins that the netlist connects', run: async () => {
      const { opens, shorts } = extract(chip); return opens + shorts;
    } },
    { name: 'Wires that settle differently when every edge is followed on its way', unit: 'of 540,300', expect: 0, abs: 0,
      source: 'Two simulators, compared after each of 100 instructions: event by event with wire delays, or the whole netlist at once', run: async () => {
      const m = newMachine(labels.get('mandelbrot')), sweep = parallelGates(chip), slow = eventGates(chip), P = chip.period; let wrong = 0;
      for (let i = 0; i < 2000; i++) execute(m, rom);
      sweep.settle(m); slow.load(sweep.v); const memory = { ram: m.ram.slice(), written: m.written.slice() };
      for (let i = 0; i < 200; i++) {
        slow.edge(i * P, 1 - (i & 1), memory); slow.run(Infinity);
        if (i & 1) { execute(m, rom); sweep.settle(m); for (let n = 0; n < chip.nNets; n++) if ((n < NET.CLK || n >= NET.INS) && slow.value[n] !== (sweep.v[n] & 1)) wrong++; }
      }
      return wrong;
    } },
  ];

  const scene = {
    controls: [
      { id: 'clock', label: 'Clock', min: -1, max: 6, step: 0.05, value: 4, unit: 'log₁₀ Hz' },
      { id: 'lift', label: 'Lift the layers', min: 0, max: 1, step: 0.01, value: 0 },
      { id: 'light', label: 'Light', min: 0, max: 2, step: 0.02, value: 1 },
    ],
    actions: [
      { id: 'step', label: 'Single step', run() { run.stopAt = Math.floor(run.time) + 1.999; run.paused = true; } },       // lets the next clock edge ripple through, and stops
      { id: 'restart', label: 'Restart', run() { begin(run.program); } },
      { id: 'mandelbrot', label: 'Mandelbrot', run() { start('mandelbrot', fault ? lend(fault.clock) : 4); } },
      { id: 'sieve', label: 'Prime sieve', run() { start('sieve', 3.7); } },
      { id: 'life', label: 'Game of Life', run() { start('life', 5.2); } },
      { id: 'break', label: 'Break a gate', run() { snap(...FAULTS[presses++ % FAULTS.length]); comeBack(); } },
      { id: 'repair', label: 'Repair it', run() {                                // at the clock of the slider, or at ALONE if nobody has moved it since the gate broke
        const broken = !!fault, slow = broken && scene.c.clock === fault.clock; mend(); start('mandelbrot', slow ? lend(ALONE) : scene.c.clock); run.repaired = broken;
      } },
    ],
    about: {
      title: 'Sand', eq: 'q = ¬(a ∧ b)',
      text: 'A complete 16-bit computer with eight registers, sixteen instructions and a hardware multiplier, built from one kind of gate, NAND, which answers 0 only when '
        + 'both of its inputs are 1, and 180 flip-flops, which remember. When the page loads, the gates are placed and wired by the methods chip designers use, and every '
        + 'wire you see is one of the connections. The program works out the Mandelbrot set and writes it to memory, cell by cell; the film joins it at row 27 of 64. At a '
        + 'slow clock the light of a wire is its state: amber for a 1, blue-white where it switches. Set the clock to 1 Hz or press Single step to follow one edge through the '
        + 'logic. At a fast one the lights show how often each wire switches. The gates run the machine by themselves, and an emulator follows and compares every bit after every '
        + 'instruction. Only above 50 kHz is it the other way round: the emulator runs ahead, and the gates check as many of its steps as fit into a frame. A click on a gate '
        + 'ties one of its inputs to 0, so that it says 1 for ever, and a red lamp marks the place. The machine then begins the picture again, and cells that come out '
        + 'differently from the right picture are red. The next click breaks another gate '
        + 'instead. 15 % of all gates can fail like this without a single wrong cell, and some stop the machine at once; the eight behind “Break a gate” were chosen because one '
        + 'can see what they do. As long as a gate is broken, most of this act’s checks fail too. “Repair it” makes it whole. The two memories are simulated as blocks. With a '
        + 'wire every 28 nanometres, as on a 5-nanometre chip, the machine would measure 22 by 27 micrometres.',
      refs: ['Sheffer 1913, A set of five independent postulates for Boolean algebras', 'Baugh & Wooley 1973, A two’s complement parallel array multiplication algorithm',
        'Kirkpatrick, Gelatt & Vecchi 1983, Optimization by simulated annealing', 'Lee 1961, An algorithm for path connections and its applications',
        'Hart, Nilsson & Raphael 1968, A formal basis for the heuristic determination of minimum cost paths'],
    },
    post: { exposure: 1.1, bloom: 0.1, contrast: 1.04, vignette: 0.3, ca: 0.0001 },
    async *init() {
      const size = w => ({ w, h: 8 * Math.round(w * DIE.h / DIE.w / 8), filter: 'mip' });
      grain = E.target({ w: 512, h: 512, fmt: 'rgba8', filter: 'mip', wrap: 'repeat', aniso: 8 }); E.pass(grainMap, {}, grain); grain.t.mip();
      cover = E.target({ ...size(TIER.cover), fmt: 'rgba8', aniso: 8 }); air = E.target({ ...size(256), fmt: 'rgba16f' });
      glow = E.tex({ ...size(TIER.glow), layers: 4, fmt: 'r11f', aniso: 8 }); glowTarget = E.layerTarget(glow, 0, 4); yield 0.1;
      chip = await making; yield 0.6;
      gates = parallelGates(chip); events = eventGates(chip); duty = new Float32Array(chip.nNets); busy = new Float32Array(chip.nNets); calm = new Float32Array(chip.nNets);
      const { foot, net, level, along } = chip.boxes; places = new Float32Array(2 * chip.nGates);
      net.forEach((n, i) => { if (level[4 * i + 3] === KIND.NAND) places.set([(foot[4 * i] + foot[4 * i + 2]) / 2 - SPINE, -(foot[4 * i + 1] + foot[4 * i + 3]) / 2], 2 * (n - NET.GATES)); });
      const attrs = [foot.map((x, i) => i & 1 ? x : x - SPINE), net, level, along].map((data, i) => ({ data, size: [4, 1, 4, 2][i], divisor: 1 }));
      tiles = chip.tiles.map(t => ({ ...t, mesh: E.mesh({ attrs: attrs.map(a => ({ ...a, data: a.data.subarray(a.size * t.start, a.size * t.end) })), index: FACES, instances: t.end - t.start }) }));
      lit = tiles.filter(t => t.part === 0); wires = E.mesh({ attrs: [], index: TUBE, instances: 92 });
      const h = 2 * Math.ceil((chip.nNets + LINES) / 128); netData = new Float32Array(128 * h * 4); nets = E.tex({ w: 128, h, fmt: 'rgba32f', filter: 'nearest' });
      for (let n = 0; n < 64 * h; n++) netData.fill(1e6, slot(n), slot(n) + 4);  // nothing has switched yet
      netData.fill(1, slot(chip.nNets) + 512, slot(chip.nNets) + 514);           // the positive supply holds a one for ever
      memoryData = new Uint8Array(64 * 128 * 2); memory = E.tex({ w: 64, h: 128, fmt: 'rg8', filter: 'nearest' });       // RAM below, ROM bit by bit above
      for (let i = 0; i < 4096; i++) memoryData[8192 + 2 * i] = rom[i >> 4] >> 15 - (i & 15) & 1 ? 255 : 0;
      paint(lit, coverMap, { uTexels: TIER.cover / DIE.w }, cover, { blend: 'max', clear: true, count: 6 }); cover.t.mip();
      const m = newMachine(labels.get('mandelbrot')); while (rom[m.pc] !== HALT) execute(m, rom);
      planClock(2 * (m.count - FIRST) - EDGES.length - 1); right = m.ram; begin('mandelbrot');
    },
    resize(W, H) {
      [multi, shot, bare, half, soft, near?.a, near?.b].forEach(x => x?.free()); full = [W, H];
      const [w, h] = full.map(x => Math.round(x * TIER.scale)), halves = { w: w >> 1, h: h >> 1 }, blocks = { w: Math.ceil(halves.w / 8), h: Math.ceil(halves.h / 8), fmt: 'r16f' };
      multi = E.msaa({ w, h, samples: TIER.samples }); shot = E.target({ w, h }); bare = E.target({ w, h, filter: 'nearest' });
      half = E.target({ ...halves, fmt: ['rgba16f', 'rgba16f'], filter: 'mip' }); soft = E.target(halves); near = { a: E.target(blocks), b: E.target(blocks) };
    },
    // The gate was changed in the editor. Slow, the events have to start again from what every wire carries now.
    edited() { askGate(); gates.wrong = gates.checked = 0; if (!run.fast) { events.save(run.machine); gates.settle(run.machine); events.load(gates.v); } },
    enter({ free }) {
      forget(!free); if (fault) { snap(fault.gate, fault.clock); return; }       // the checks have been closed again
      begin('mandelbrot', free ? 230000 : FIRST); run.slider = scene.c.clock; aim.held = lead.near = close.near = 0; if (!free) run.front = chip.period * edgesAt(-0.5);
    },
    frame(out, s) {
      const c = scene.c; shown = s;
      if (s.free) {
        if (c.clock !== run.slider) { run.slider = c.clock; run.paused = false; }
        const rate = run.paused ? 0 : 2 * 10 ** (fault ? Math.min(c.clock, ALONE) : c.clock);
        run.time = run.paused ? clamp(run.time + 0.9 * s.dt, run.time, Math.max(run.time, run.stopAt)) : run.time + rate * s.dt;
        const whole = Math.floor(run.time), x = run.time - whole;
        advance(whole + lerp(x, bend(x, 0.38, 0.8), 1 - smooth(2, 10, rate)), rate, s.dt);
        run.idle = rom[counter() & 255] === HALT ? run.idle + s.dt : 0; if (run.idle > (fault ? 60 : 6)) begin(run.program);
        approach(s.dt); point(s.dt);
      } else {
        run.drop = pulse(SPIN - 0.05, SPIN, 8.6, 9.2, s.t);                      // the first edge of the free run leaves a long trail
        advance(Math.max(run.clock, edgesAt(s.t)), rateAt(s.t), s.dt); run.chase = Math.exp(-run.speed / 200);
      }
      publish(s.dt, s.free && fault && run.program === 'mandelbrot'); draw(out, s, s.free ? roam(s.t - aim.held, c) : tour(s.t));
    },
    tap({ x, y }) {                                                              // a click in Explore: whether there was a gate to break
      const gate = aim.pressed ?? gateAt({ x, y }); if (gate < 0) return false;
      Object.assign(aim, { x, y }); snap(gate); comeBack(); return true;
    },
    miss: 'No gate there. The brown and the blue fields are made of them.',
    say() {                                                                      // for the whole room, as long as a gate is broken
      if (!fault) return '';
      const n = x => x.toLocaleString('en'), { cells, wrong } = run, gate = `Gate ${n(fault.gate)}, in ${fault.block}, is broken`;
      if (run.program !== 'mandelbrot') return gate;
      if (cells === 4096 && !wrong) return `${gate},\nand the picture is right all the same`;
      const end = cells < 4096 && (run.idle > 0.2 ? 'has stopped' : run.machine.count - run.latest > 3e4 && 'is stuck');
      return end ? `${gate}:\nthe machine ${end} at cell ${n(cells + 1)} of 4,096` : `${gate}:\n${n(wrong)} of 4,096 cells wrong`;
    },
    get spoilt() { return fault && run.program === 'mandelbrot' ? run.wrong / right.length : 0; },     // the share of its picture that a broken gate has got wrong
    facts() {
      const m = run.machine, pc = counter(), n = x => x.toLocaleString('en'), size = tracks => Math.round(tracks * PITCH / 1000);
      const hz = run.rate / 2, [unit, name] = hz >= 1e6 ? [1e6, 'MHz'] : hz >= 1e3 ? [1e3, 'kHz'] : [1, 'Hz'];
      const clock = `clock ${(hz / unit).toPrecision(3)} ${name}, cycle ${n(m.count)}`, at = `PC 0x${pc.toString(16).toUpperCase().padStart(4, '0')}  ${disassemble(rom[pc & 255])}`;
      if (fault)                                                                 // nothing checks the gates now, but what they have done to the picture can be counted
        return [`gate ${n(fault.gate)} stuck at 1`, run.program === 'mandelbrot' && `${n(run.wrong)} of ${n(right.length)} cells wrong`, clock, at].filter(Boolean);
      return [`${n(chip.nGates)} NAND gates, ${size(DIE.w)} × ${size(DIE.h)} µm`, clock, at, `${n(gates.wrong)} of ${n(gates.checked)} state bits wrong`];
    },
    tests: tests.map(test => ({ ...test, run() { forget(); return test.run(); } })),                             // of the chip as it stands, broken or not
  };
  return scene;
});
