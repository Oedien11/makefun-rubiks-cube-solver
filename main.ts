// Two-phase Rubik's Cube solver (Kociemba's algorithm), my own implementation.
//
// Reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) for every instance.
//
// The cube model uses the competition's published move definitions (the six
// face turns and the facelet layout of the kit's generator/subject/cube.mjs).
// The search itself is written from the algorithm: phase 1 drives the cube
// into the subgroup H (oriented corners and edges, slice edges in the slice)
// with pruning tables built by breadth-first search at startup; phase 2
// finishes inside H with its own pruning tables. The search is iterative
// deepening over the total length, so it returns the shortest solution it
// can find inside a fixed node budget, and a generous final pass always
// returns a correct solution.
//
// Deterministic by construction: fixed node budgets only, no wall clock,
// no randomness, no file or environment reads besides the input/output
// directories. Two runs on the same set write identical bytes.
//
// Node 22, no dependencies, plain JavaScript in a .ts file.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// The six face turns, as cubie permutations and orientation changes
// (kit's cube.mjs BASIC: U R F D L B; corners URF UFL ULB UBR DFR DLF DBL
// DRB, edges UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const IDENTITY = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

// (a * b): apply b after a, in the kit's multiply convention.
function mul(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = b.cp[to]; cp[to] = a.cp[f]; co[to] = (a.co[f] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = b.ep[to]; ep[to] = a.ep[f]; eo[to] = (a.eo[f] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power, power 0 quarter, 1 half, 2 counter-quarter.
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let cur = IDENTITY;
  for (let p = 0; p < 3; p++) { cur = mul(cur, BASIC[f]); MOVE.push(cur); }
}
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B
// Phase-2 moves (the subgroup H generators): U U2 U' D D2 D' R2 L2 F2 B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Facelet layout (kit's cube.mjs header): facelet indices of each cubie.
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { j = k; break; }
    }
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = -1; let o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) { j = k; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        const ec = EDGE_COLOR[k];
        if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
      }
    }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function applyMoves(cube, moves) {
  let c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  for (const m of moves) c = mul(c, MOVE[m]);
  return c;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function coFromTwist(t) {
  const co = new Array(8); let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function eoFromFlip(f) {
  const eo = new Array(12); let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = (f / 2) | 0; s += eo[i]; }
  eo[11] = s % 2;
  return eo;
}
// Positions of the four slice edges (FR FL BL BR) as a combination index;
// the solved cube (positions 8,9,10,11) is 494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4);
}
function epFromSlice(s) {
  const pos = new Array(4);
  let rem = s;
  let d = 11; while (cnk(d, 4) > rem) d--; pos[3] = d; rem -= cnk(d, 4);
  let c = pos[3] - 1; while (cnk(c, 3) > rem) c--; pos[2] = c; rem -= cnk(c, 3);
  let b = pos[2] - 1; while (cnk(b, 2) > rem) b--; pos[1] = b; rem -= cnk(b, 2);
  let a = pos[1] - 1; while (cnk(a, 1) > rem) a--; pos[0] = a;
  const ep = new Array(12);
  const isSlice = new Array(12).fill(false);
  for (const p of pos) isSlice[p] = true;
  let sk = 0; let ek = 0;
  for (let i = 0; i < 12; i++) ep[i] = isSlice[i] ? 8 + sk++ : ek++;
  return ep;
}
// Factorial number system over the first n entries (values compared, not offset).
function permOf(arr, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFrom(idx, n, base) {
  const arr = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  let rem = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (rem / f) | 0;
    rem -= q * f;
    arr[i] = base + avail[q];
    avail.splice(q, 1);
  }
  return arr;
}
function slicePermOf(ep) {
  let idx = 0;
  for (let k = 0; k < 4; k++) {
    let c = 0;
    for (let j = k + 1; j < 4; j++) if (ep[8 + j] < ep[8 + k]) c++;
    idx += c * FACT[3 - k];
  }
  return idx;
}

const TWIST_N = 2187; const FLIP_N = 2048; const SLICE_N = 495;
const CP_N = 40320; const EP8_N = 40320; const SP_N = 24;
const SLICE_SOLVED = 494;

// ---------------------------------------------------------------- move tables
const twistMove = new Int32Array(TWIST_N * 18);
const flipMove = new Int32Array(FLIP_N * 18);
const sliceMove = new Int32Array(SLICE_N * 18);
const cpMove = new Int32Array(CP_N * 10);
const ep8Move = new Int32Array(EP8_N * 10);
const spMove = new Int32Array(SP_N * 10);

for (let t = 0; t < TWIST_N; t++) {
  const co = coFromTwist(t);
  for (let m = 0; m < 18; m++) {
    const mv = MOVE[m];
    const co2 = new Array(8);
    for (let to = 0; to < 8; to++) co2[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
    twistMove[t * 18 + m] = twistOf(co2);
  }
}
for (let f = 0; f < FLIP_N; f++) {
  const eo = eoFromFlip(f);
  for (let m = 0; m < 18; m++) {
    const mv = MOVE[m];
    const eo2 = new Array(12);
    for (let to = 0; to < 12; to++) eo2[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
    flipMove[f * 18 + m] = flipOf(eo2);
  }
}
for (let s = 0; s < SLICE_N; s++) {
  const ep = epFromSlice(s);
  for (let m = 0; m < 18; m++) {
    const mv = MOVE[m];
    const ep2 = new Array(12);
    for (let to = 0; to < 12; to++) ep2[to] = ep[mv.ep[to]];
    sliceMove[s * 18 + m] = sliceOf(ep2);
  }
}
for (let c = 0; c < CP_N; c++) {
  const cp = permFrom(c, 8, 0);
  for (let pm = 0; pm < 10; pm++) {
    const mv = MOVE[P2[pm]];
    const cp2 = new Array(8);
    for (let to = 0; to < 8; to++) cp2[to] = cp[mv.cp[to]];
    cpMove[c * 10 + pm] = permOf(cp2, 8);
  }
}
for (let e = 0; e < EP8_N; e++) {
  const ep8 = permFrom(e, 8, 0);
  for (let pm = 0; pm < 10; pm++) {
    const mv = MOVE[P2[pm]];
    const ep2 = new Array(8);
    for (let to = 0; to < 8; to++) ep2[to] = ep8[mv.ep[to]];
    ep8Move[e * 10 + pm] = permOf(ep2, 8);
  }
}
for (let s = 0; s < SP_N; s++) {
  const sp = permFrom(s, 4, 8);
  for (let pm = 0; pm < 10; pm++) {
    const mv = MOVE[P2[pm]];
    const sp2 = new Array(4);
    for (let k = 0; k < 4; k++) sp2[k] = sp[mv.ep[8 + k] - 8];
    spMove[s * 10 + pm] = permOf(sp2, 4);
  }
}

// ------------------------------------------------------------- pruning tables
// Breadth-first depths from the solved state. Phase 1: (slice, twist) and
// (slice, flip); the heuristic is their max. Phase 2: (slice-perm, corner
// perm) and (slice-perm, edge perm); the heuristic is their max.
function bfsCombined(size, start, next) {
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  prun[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s] + 1;
    for (let m = 0; m < next.moves; m++) {
      const ns = next.fn(s, m);
      if (prun[ns] < 0) { prun[ns] = d; queue[tail++] = ns; }
    }
  }
  return prun;
}

const prunTS = bfsCombined(SLICE_N * TWIST_N, SLICE_SOLVED * TWIST_N + 0, {
  moves: 18,
  fn: (s, m) => {
    const slice = (s / TWIST_N) | 0;
    const twist = s % TWIST_N;
    return sliceMove[slice * 18 + m] * TWIST_N + twistMove[twist * 18 + m];
  },
});
const prunFS = bfsCombined(SLICE_N * FLIP_N, SLICE_SOLVED * FLIP_N + 0, {
  moves: 18,
  fn: (s, m) => {
    const slice = (s / FLIP_N) | 0;
    const flip = s % FLIP_N;
    return sliceMove[slice * 18 + m] * FLIP_N + flipMove[flip * 18 + m];
  },
});
const prunCP = bfsCombined(SP_N * CP_N, 0, {
  moves: 10,
  fn: (s, pm) => {
    const sp = (s / CP_N) | 0;
    const cp = s % CP_N;
    return spMove[sp * 10 + pm] * CP_N + cpMove[cp * 10 + pm];
  },
});
const prunEP = bfsCombined(SP_N * EP8_N, 0, {
  moves: 10,
  fn: (s, pm) => {
    const sp = (s / EP8_N) | 0;
    const ep = s % EP8_N;
    return spMove[sp * 10 + pm] * EP8_N + ep8Move[ep * 10 + pm];
  },
});

// ------------------------------------------------------------------- search
const BUDGET_EXCEEDED = { budget: true };
const GLOBAL_BUDGET = { global: true };
let nodeCount = 0;
let nodeLimit = 0;
// Nodes spent in the optimisation loop over the whole run: the wall budget
// is 60 seconds for the set, and a node budget is the deterministic way to
// stay inside it (about 20M nodes a second here). The safe fallback below
// is exempt: it is fast and must always run.
let optNodes = 0;
const OPT_NODE_CAP = 300000000;
let inSafe = false;
function tick() {
  nodeCount++;
  if (nodeCount > nodeLimit) throw BUDGET_EXCEEDED;
  if (!inSafe) {
    optNodes++;
    if (optNodes > OPT_NODE_CAP) throw GLOBAL_BUDGET;
  }
}

function dfs2(cp, ep8, sp, depth, maxDepth, prevFace, path) {
  tick();
  const h = Math.max(prunCP[sp * CP_N + cp], prunEP[sp * EP8_N + ep8]);
  if (h === 0) return true;
  if (depth === maxDepth || depth + h > maxDepth) return false;
  for (let pm = 0; pm < 10; pm++) {
    const m = P2[pm];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path.push(m);
    if (dfs2(cpMove[cp * 10 + pm], ep8Move[ep8 * 10 + pm], spMove[sp * 10 + pm], depth + 1, maxDepth, f, path)) return true;
    path.pop();
  }
  return false;
}

// Enumerate phase-1 paths into H (depth at most d1, tight pruning d + h <= d1).
// onH(path, depth) is called for each path that reaches H; returning true
// stops the enumeration. Returns true when stopped.
function enumPhase1(twist, flip, slice, depth, d1, prevFace, path, onH) {
  tick();
  const h = Math.max(prunTS[slice * TWIST_N + twist], prunFS[slice * FLIP_N + flip]);
  if (h === 0 && onH(path, depth)) return true;
  if (depth === d1 || depth + h > d1) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path.push(m);
    if (enumPhase1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth + 1, d1, f, path, onH)) return true;
    path.pop();
  }
  return false;
}

// Merge adjacent moves on one face (F F2 -> F', U U' -> nothing): the net
// rotation is unchanged, so the solution stays correct and only gets shorter.
function simplify(moves) {
  const stack = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    const q = (m % 3) + 1;
    if (stack.length && ((stack[stack.length - 1] / 3) | 0) === f) {
      const top = stack.pop();
      const sum = (((top % 3) + 1 + q) % 4);
      if (sum !== 0) stack.push(f * 3 + (sum - 1));
    } else {
      stack.push(m);
    }
  }
  return stack;
}

// Generous staged pass: phase 1 to H within 12 moves (iterative deepening),
// then phase 2 within 18. A solution always exists, so this never fails.
function solveSafe(cube) {
  inSafe = true;
  try {
    return solveSafeInner(cube);
  } finally {
    inSafe = false;
  }
}

function solveSafeInner(cube) {
  const twist = twistOf(cube.co);
  const flip = flipOf(cube.eo);
  const slice = sliceOf(cube.ep);
  const h0 = Math.max(prunTS[slice * TWIST_N + twist], prunFS[slice * FLIP_N + flip]);
  for (let d1 = h0; d1 <= 12; d1++) {
    nodeCount = 0;
    nodeLimit = 5000000;
    const path1 = [];
    let inH = false;
    try {
      inH = enumPhase1(twist, flip, slice, 0, d1, -1, path1, () => true);
    } catch (e) {
      if (e !== BUDGET_EXCEEDED) throw e;
    }
    if (!inH) continue;
    const cubeH = applyMoves(cube, path1);
    const cp = permOf(cubeH.cp, 8);
    const ep8 = permOf(cubeH.ep.slice(0, 8), 8);
    const sp = slicePermOf(cubeH.ep);
    const h2 = Math.max(prunCP[sp * CP_N + cp], prunEP[sp * EP8_N + ep8]);
    for (let d2 = h2; d2 <= 18; d2++) {
      nodeCount = 0;
      nodeLimit = 5000000;
      const path2 = [];
      try {
        if (dfs2(cp, ep8, sp, 0, d2, -1, path2)) return simplify(path1.concat(path2));
      } catch (e) {
        if (e !== BUDGET_EXCEEDED) throw e;
      }
    }
  }
  return [];
}

function solveCube(cube) {
  const twist = twistOf(cube.co);
  const flip = flipOf(cube.eo);
  const slice = sliceOf(cube.ep);
  const h0 = Math.max(prunTS[slice * TWIST_N + twist], prunFS[slice * FLIP_N + flip]);
  // States whose phase-2 search already failed, keyed by (corner perm,
  // edge perm, slice perm), with the largest limit it failed at: a failure
  // at a larger limit implies failure at any smaller one.
  const failed = new Map();
  let answer = null;
  // Shortest first: every cube of this competition is a 16-18 move scramble,
  // so an 18-move two-phase solution is sometimes in reach. For each total,
  // try the shallowest phase-1 depths first: they leave the most room for
  // phase 2, and the phase-1 enumeration is tightly pruned there.
  for (const maxTotal of [18, 19, 20, 21, 22]) {
    nodeCount = 0;
    nodeLimit = 10000000;
    try {
      for (let d1 = h0; d1 <= 12; d1++) {
        const limit2 = maxTotal - d1;
        if (limit2 < 0) break;
        const path1 = [];
        const stopped = enumPhase1(twist, flip, slice, 0, d1, -1, path1, (p1) => {
          const cubeH = applyMoves(cube, p1);
          const cp = permOf(cubeH.cp, 8);
          const ep8 = permOf(cubeH.ep.slice(0, 8), 8);
          const sp = slicePermOf(cubeH.ep);
          const key = (cp * EP8_N + ep8) * SP_N + sp;
          const prevFail = failed.get(key);
          if (prevFail !== undefined && prevFail >= limit2) return false;
          const path2 = [];
          if (dfs2(cp, ep8, sp, 0, limit2, -1, path2)) {
            answer = simplify(p1.concat(path2));
            return true;
          }
          failed.set(key, Math.max(prevFail === undefined ? -1 : prevFail, limit2));
          return false;
        });
        if (stopped) return answer;
      }
    } catch (e) {
      if (e === GLOBAL_BUDGET) break;
      if (e !== BUDGET_EXCEEDED) throw e;
    }
    if (answer) return answer;
  }
  return solveSafe(cube);
}

// ---------------------------------------------------------------------- main
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(IN).sort()) {
  const s = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(s);
  const moves = solveCube(cube);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
