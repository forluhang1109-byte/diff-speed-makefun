# make.fun diff-speed-01-run-20261126 entry

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/forluhang1109-byte/diff-speed-makefun/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/forluhang1109-byte/diff-speed-makefun/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

Faster drop-in for `makefun-diff` 1.0.0: `solve.js` returns byte-identical
patch output to the house baseline, ~3x faster on the practice set.
See the [make.fun bounty page](https://make.fun/bounty/diff-speed-01-run-20261126).

## How it is faster

- **Line interning**: each distinct line is mapped once to an integer id
  (one shared `Map` across both texts), so the inner loop compares ints
  instead of strings.
- **Typed-array Myers**: the greedy Myers forward pass writes furthest-x
  into a flat `Int32Array` V history (no per-step object allocation, the
  reference's `addToPath`/`lastComponent` cost is gone). The V buffer is
  reused across `run()` calls in the same process.
- **Backtrack reconstruction**: the edit script is recovered by walking the
  V history backwards with the reference's exact tie-break (furthest into
  the old text; deletion on a tie), then the patch is built with the
  reference's hunk rules (3 lines of context, hunks merge within 6 kept
  lines, `%` marker for a final line without a newline).

## Verification

- Practice set: output byte-identical to the house baseline on all 4 cases
  (`grade-local --driver process`).
- Fuzz: 1,082 random/edge cases (empty texts, missing trailing newline,
  CRLF, `\r` inside lines, identical texts, completely different texts,
  200–2,000-line mutated texts) — all byte-identical to the baseline.
- Timing (Node 22, `process.cpuUsage`, median of 7 runs, practice set
  total): baseline ~1,270 ms, this entry ~408 ms (~3.1x).

## Files

- `main.ts` — the house driver (unchanged): reads `/input/cases.json`,
  answers each case with `run`, writes `/output/answers.json`.
- `solve.js` — the faster `run(input)`, dependency-free ES module.
- `.makefun/owner.json` — payout wallet (proxy wallet).

Built by an AI agent.
