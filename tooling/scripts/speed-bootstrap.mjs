// Keep in sync with benchmarks/cross-editor/bootstrap-ci.mjs across worktrees.
export function median(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const half = Math.floor(values.length / 2);
  return values.length % 2
    ? ordered[half]
    : (ordered[half - 1] + ordered[half]) / 2;
}

export function bootstrapCI(
  baseline,
  candidate,
  { scenario = '', minEffectPct = 0 } = {}
) {
  if (!Number.isFinite(minEffectPct) || minEffectPct < 0) {
    throw new RangeError('Invalid minEffectPct');
  }
  for (const pool of [baseline, candidate]) {
    if (
      !pool.length ||
      pool.some(
        (n) => !Number.isFinite(n) || n < 0 || (pool === baseline && n === 0)
      )
    ) {
      throw new RangeError(
        'Expected positive baseline and nonnegative candidate timings'
      );
    }
  }
  let state = 2_166_136_261;
  for (let i = 0; i < scenario.length; i++) {
    state = Math.imul(state ^ scenario.charCodeAt(i), 16_777_619);
  }
  const draw = (pool) => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let bits = Math.imul(state ^ (state >>> 15), state | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return pool[
      Math.floor((((bits ^ (bits >>> 14)) >>> 0) * pool.length) / 2 ** 32)
    ];
  };
  const sample = (pool) => median(pool.map(() => draw(pool)));
  const saved = (a, b) => (100 * (a - b)) / a;
  const before = [...baseline].sort((x, y) => x - y);
  const after = [...candidate].sort((x, y) => x - y);
  const distribution = Array.from({ length: 1000 }, () =>
    saved(sample(before), sample(after))
  ).sort((a, b) => a - b);
  const ci95Low = distribution[Math.round(0.025 * (distribution.length - 1))];
  const ci95High = distribution[Math.round(0.975 * (distribution.length - 1))];
  return {
    improvementPct: saved(median(baseline), median(candidate)),
    ci95Low,
    ci95High,
    minEffectPct,
    accepted: ci95Low > 0 && ci95Low >= minEffectPct,
    classification:
      ci95Low > 0 ? 'improved' : ci95High < 0 ? 'regressed' : 'inconclusive',
  };
}
