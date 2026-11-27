// Faster drop-in for makefun-diff 1.0.0.
// Same exact output as the house baseline (byte-identical patch), faster Myers:
//  - lines are interned to integer ids once, so the inner loop compares ints
//  - Myers forward pass writes furthest-x into a flat Int32Array (no per-step objects)
//  - the edit script is recovered by backtracking the V history (same tie-break:
//    furthest into the old text, deletion on a tie), then the patch is built
//    with the reference's hunk rules.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

/** Tokenize + intern. Returns { lines: string[], ids: Int32Array }. */
function tokenizeIds(text, map) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + 1);
  const ids = new Int32Array(last + 1);
  let n = 0;
  for (let i = 0; i < last; i++) {
    const line = parts[i] + '\n';
    lines[n] = line;
    let id = map.get(line);
    if (id === undefined) { id = map.size; map.set(line, id); }
    ids[n] = id;
    n++;
  }
  if (parts[last] !== '') {
    const line = parts[last];
    lines[n] = line;
    let id = map.get(line);
    if (id === undefined) { id = map.size; map.set(line, id); }
    ids[n] = id;
    n++;
  }
  lines.length = n;
  return { lines, ids: ids.subarray(0, n) };
}

/**
 * Myers forward pass on interned id arrays A (len N) and B (len M).
 * Returns { D, kFinal, V } where V is the flat Int32Array history:
 * row d starts at d*d, entry j (0..d) is X[d][k] for k = 2j-d.
 * X[d][k] = furthest old-lines consumed on diagonal k after d edits + snake,
 * or -1 when no path reaches that diagonal.
 */
let _Vcache = null;
let _Vcap = 0;
function myersForward(A, B, N, M) {
  let V = _Vcache;
  let cap = _Vcap;
  if (V === null) {
    cap = 2048;
    V = new Int32Array(cap * cap + 2 * cap + 1);
    _Vcache = V; _Vcap = cap;
  }
  const ensure = (d) => {
    if (d <= cap) return;
    let ncap = cap;
    while (ncap < d) ncap *= 2;
    const nV = new Int32Array(ncap * ncap + 2 * ncap + 1);
    nV.set(V);
    V = nV;
    _Vcache = V; _Vcap = ncap;
    cap = ncap;
  };

  let x = 0;
  while (x < N && x < M && A[x] === B[x]) x++;
  V[0] = x;
  if (x >= N && x >= M) return { D: 0, kFinal: 0, V };

  const maxEdit = N + M;
  for (let d = 1; d <= maxEdit; d++) {
    ensure(d);
    const pb = (d - 1) * (d - 1);
    const cb = d * d;
    let k = -d;
    let prevJm1 = -1; // V[pb + j - 1] carried from previous j
    for (let j = 0; j <= d; j++, k += 2) {
      // ins candidate source: V[pb + j] (valid for j < d)
      const prevJ = j < d ? V[pb + j] : -1;
      const delVal = prevJm1;
      const insVal = prevJ;
      let delX = -2;
      if (delVal >= 0 && delVal < N) delX = delVal + 1;
      let insX = -2;
      if (insVal >= 0 && insVal - k <= M) insX = insVal;
      if (delX === -2 && insX === -2) { V[cb + j] = -1; prevJm1 = prevJ; continue; }
      let x0 = delX >= insX ? delX : insX;
      let y0 = x0 - k;
      while (x0 < N && y0 < M && A[x0] === B[y0]) { x0++; y0++; }
      V[cb + j] = x0;
      if (x0 >= N && y0 >= M) return { D: d, kFinal: k, V };
      prevJm1 = prevJ;
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * Backtrack the V history into runs [{kind, count}] (kind 0=KEEP,1=DELETE,2=INSERT),
 * in forward order, coalesced. A/B are the interned middle arrays, N/M their lengths.
 */
function myersRuns(A, B, N, M, fwd) {
  const { D, kFinal, V } = fwd;
  const KEEP = 0, DEL = 1, INS = 2;
  if (D === 0) {
    // identical middles (or both empty): one KEEP run if anything
    return N > 0 ? [{ kind: KEEP, count: N }] : [];
  }
  const rev = [];
  let d = D, k = kFinal, x = N;
  while (d > 0) {
    const j = (k + d) >> 1;
    const pb = (d - 1) * (d - 1);
    const delVal = j >= 1 ? V[pb + j - 1] : -1;
    const insVal = j < d ? V[pb + j] : -1;
    const delX = (delVal >= 0 && delVal < N) ? delVal + 1 : -2;
    const insX = (insVal >= 0 && insVal - k <= M) ? insVal : -2;
    let xEdit, isDel;
    if (delX >= insX) { xEdit = delX; isDel = true; } else { xEdit = insX; isDel = false; }
    const snake = x - xEdit;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: isDel ? DEL : INS, count: 1 });
    if (isDel) { d--; k--; x = delVal; } else { d--; k++; x = insVal; }
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  // reverse + coalesce
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

const KEEP = 0, DELETE = 1, INSERT = 2;

/** The patch of input.old into input.new, byte-identical to makefun-diff 1.0.0. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const ta = tokenizeIds(input.old, map);
  const tb = tokenizeIds(input.new, map);
  const a = ta.lines, b = tb.lines;
  const A = ta.ids, B = tb.ids;
  const n = a.length, m = b.length;

  // Common prefix, then common suffix of what is left (on interned ids).
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const midA = A.subarray(prefix, prefix + N);
  const midB = B.subarray(prefix, prefix + M);
  const fwd = myersForward(midA, midB, N, M);
  const midRuns = myersRuns(midA, midB, N, M, fwd);

  // Assemble runs: [KEEP prefix] + midRuns + [KEEP suffix], coalesced.
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, prefix);
  for (const r of midRuns) pushRun(r.kind, r.count);
  pushRun(KEEP, suffix);

  // Change runs: each a stretch of deletions/insertions between kept lines.
  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // Hunks: change runs at most 2*CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const line = a[at];
        out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = a[c.o + i];
        out.push(line.endsWith('\n') ? `-${line}` : `-${line}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = b[c.p + i];
        out.push(line.endsWith('\n') ? `+${line}` : `+${line}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = a[at];
      out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
    }
  }
  return out.join('');
}
