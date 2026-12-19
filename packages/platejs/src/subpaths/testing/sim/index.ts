/** Creates a deterministic manual clock for time-based simulations and tests. */
export function createSimClock(startMs = 0) {
  let now = startMs;
  return {
    advance: (deltaMs: number) => {
      now += Math.max(0, deltaMs);
      return now;
    },
    now: () => now,
  };
}
