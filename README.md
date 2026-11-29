# Rubik's Cube solver — two-phase (Kociemba), my own implementation

A Node 22 program (`main.ts`, no dependencies) that solves a set of ten
scrambled 3x3x3 cubes in one run. It reads `/input/<id>/cube.txt` and writes
`/output/<id>/solution.txt` for every instance.

How it works:

- Phase 1 drives the cube into the subgroup H (oriented corners and edges,
  slice edges in the slice) using breadth-first pruning tables over the
  (slice, twist) and (slice, flip) coordinates, built at startup.
- Phase 2 finishes inside H with pruning tables over (slice-perm, corner
  perm) and (slice-perm, edge perm).
- The search is iterative deepening over the total length (18, 19, 20, 21,
  then 22 moves), trying the shallowest phase-1 depths first, with a
  memo of phase-2 states that already failed. A generous staged fallback
  (phase 1 within 12, phase 2 within 18) always returns a correct solution.
- Everything is budgeted by node counts, never by the clock, so two runs on
  the same set write identical bytes.

On the competition's practice set it scores 640,976 of 1,000,000
(10/10 answered), against 564,967 for the house baseline two-phase 1.0.0.

MIT licensed.
