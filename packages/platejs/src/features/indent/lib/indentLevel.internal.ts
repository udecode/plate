export const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/**
 * `value` as an indent level the schema accepts, or undefined when it is not a
 * positive safe integer.
 */
export const toIndentLevel = (value: number) =>
  isPositiveSafeInteger(value) ? value : undefined;

export const isPositiveIndentPx = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const isNonZeroIndentPx = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value !== 0;

export const clampToIndentMax = (
  level: number,
  indentMax: number | null
): number | null => {
  if (typeof indentMax !== 'number' || !Number.isFinite(indentMax)) {
    return level;
  }

  const max = Math.trunc(indentMax);

  if (max <= 0) return null;

  return Math.min(level, max);
};

export const clampIndentPxToMax = (
  px: number,
  indentMax: number | null,
  offsetPx: number
): number | null => {
  if (typeof indentMax !== 'number' || !Number.isFinite(indentMax)) {
    return px;
  }

  const max = Math.trunc(indentMax);

  if (max <= 0) return null;
  if (offsetPx <= 0) return px;

  return Math.min(px, max * offsetPx);
};

const GRID_EPSILON = 1e-4;

export const isExactIndentStep = (
  indentPx: number,
  offsetPx: number
): boolean => {
  if (offsetPx <= 0) return false;

  const ratio = indentPx / offsetPx;
  const rounded = Math.round(ratio);

  return rounded > 0 && Math.abs(ratio - rounded) <= GRID_EPSILON;
};
