// @sunday/eval — statistics for the scoreboard (QUALITY_PLAN E7).
//
// Everything here is pure and seeded, so a published table reproduces exactly.
//
// - wilson(): 95% interval for one run's pass rate (k of n distinct tasks).
// - taskBootstrapCI(): interval when there are repeats. Repeats of the same
//   task are correlated, so we resample TASKS (each carrying its mean over
//   repeats), never individual task-runs. Pooling repeats into one Wilson
//   interval would pretend 5 × 27 runs are 135 independent tasks.
// - pairedComparison(): profile A vs B on the same tasks and model (e.g.
//   Sunday "full" vs "bare"). Per-task difference of mean pass, bootstrap
//   interval over tasks, and an exact McNemar test on first-repeat pairs.
//   `significant` is true only when the interval excludes zero.

/** z for a two-sided 95% interval. */
export const Z95 = 1.959963984540054;

export interface Interval {
  low: number;
  high: number;
}

/** Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = Z95): Interval {
  if (n <= 0) return { low: 0, high: 1 };
  if (k < 0 || k > n) throw new Error(`wilson: k=${k} outside 0..${n}`);
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/** Small, fast, seedable PRNG (mulberry32). Returns floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Percentile bootstrap of the mean of `values`, resampling the values. */
export function bootstrapMeanCI(
  values: number[],
  opts: { resamples?: number; seed?: number; level?: number } = {},
): Interval {
  const n = values.length;
  if (n === 0) return { low: 0, high: 0 };
  const resamples = opts.resamples ?? 10_000;
  const alpha = (1 - (opts.level ?? 0.95)) / 2;
  const rand = seededRandom(opts.seed ?? 1);
  const means = new Array<number>(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rand() * n)];
    means[r] = s / n;
  }
  means.sort((a, b) => a - b);
  return { low: quantile(means, alpha), high: quantile(means, 1 - alpha) };
}

/** Per-task pass outcomes across repeats: taskId → [pass, pass, ...]. */
export type TaskOutcomes = Map<string, boolean[]>;

/** Mean pass per task (the cluster unit for every interval with repeats). */
export function perTaskRates(outcomes: TaskOutcomes): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, passes] of outcomes) out.set(id, mean(passes.map((p) => (p ? 1 : 0))));
  return out;
}

/** Interval for the pass rate when tasks have repeats: bootstrap over tasks. */
export function taskBootstrapCI(outcomes: TaskOutcomes, seed = 1): Interval {
  return bootstrapMeanCI([...perTaskRates(outcomes).values()], { seed });
}

/**
 * Pass-rate interval at the task level. One repeat: Wilson over tasks. With
 * repeats: the union of the task bootstrap and a Wilson interval over the
 * distinct tasks (k = sum of per-task pass rates). The bootstrap collapses to
 * zero width when every task passes (or fails); Wilson keeps the honest
 * small-sample width there, and the union keeps the between-repeat spread.
 */
export function taskLevelCI(outcomes: TaskOutcomes, seed = 1): Interval {
  const rates = [...perTaskRates(outcomes).values()];
  const repeated = [...outcomes.values()].some((p) => p.length > 1);
  const w = wilson(rates.reduce((a, b) => a + b, 0), rates.length);
  if (!repeated) return w;
  const b = taskBootstrapCI(outcomes, seed);
  return { low: Math.min(w.low, b.low), high: Math.max(w.high, b.high) };
}

/** Two-sided exact binomial (sign) test, p = 0.5: McNemar on discordant pairs. */
export function mcnemarExact(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  if (n === 0) return 1;
  const k = Math.min(onlyA, onlyB);
  // P(X <= k) for X ~ Bin(n, 0.5), computed in log space to stay stable.
  let logC = 0; // log C(n, 0)
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    tail += Math.exp(logC - n * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

export interface PairedComparison {
  /** Tasks present in both profiles (the comparison uses only these). */
  tasks: number;
  rateA: number;
  rateB: number;
  /** Mean over tasks of (rateA − rateB). */
  diff: number;
  ci: Interval;
  /** First-repeat pairs: tasks only A passed, only B passed. */
  onlyA: number;
  onlyB: number;
  mcnemarP: number;
  /** True only when the bootstrap interval excludes zero. */
  significant: boolean;
}

/** Compare two profiles on the same tasks and model, paired by task. */
export function pairedComparison(a: TaskOutcomes, b: TaskOutcomes, seed = 1): PairedComparison {
  const shared = [...a.keys()].filter((id) => b.has(id)).sort();
  const ra = perTaskRates(a);
  const rb = perTaskRates(b);
  const diffs = shared.map((id) => (ra.get(id) ?? 0) - (rb.get(id) ?? 0));
  let onlyA = 0;
  let onlyB = 0;
  for (const id of shared) {
    const pa = a.get(id)![0];
    const pb = b.get(id)![0];
    if (pa && !pb) onlyA++;
    if (pb && !pa) onlyB++;
  }
  const ci = bootstrapMeanCI(diffs, { seed });
  return {
    tasks: shared.length,
    rateA: mean(shared.map((id) => ra.get(id) ?? 0)),
    rateB: mean(shared.map((id) => rb.get(id) ?? 0)),
    diff: mean(diffs),
    ci,
    onlyA,
    onlyB,
    mcnemarP: mcnemarExact(onlyA, onlyB),
    significant: shared.length > 0 && (ci.low > 0 || ci.high < 0),
  };
}
