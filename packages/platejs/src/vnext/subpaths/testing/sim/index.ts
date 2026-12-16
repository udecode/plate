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
