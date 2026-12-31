/** Helpers for values in order from the least to the most that they allow. */
export const isOneOf = <T extends string>(
  order: readonly T[],
  value: unknown
): value is T => order.includes(value as T);

/** An unknown ceiling allows nothing, so every known value is above it. */
export const isAbove = <T extends string>(
  order: readonly T[],
  value: T,
  ceiling: T
): boolean => order.indexOf(value) > order.indexOf(ceiling);

/** The least that all of the values allow. An unknown value counts as the least. */
export const least = <T extends string>(
  order: readonly T[],
  values: readonly T[]
): T => order[Math.max(0, Math.min(...values.map((v) => order.indexOf(v))))];
