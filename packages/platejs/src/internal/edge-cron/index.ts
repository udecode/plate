export type ParseVixieCronFieldOptions = Readonly<{
  allowSingleStep?: boolean;
  capStep?: boolean;
  maxLength?: number;
  maxListItems?: number;
  maxStep?: number;
  normalizeSevenToZero?: boolean;
  trimField?: boolean;
  trimParts?: boolean;
  wildcardMax?: number;
}>;

export type ParseVixieCronFieldResult =
  | Readonly<{
      ok: true;
      valueSet: ReadonlySet<number>;
      values: readonly number[];
      /** Whether a part of the list starts with `*`. */
      wildcard: boolean;
    }>
  | Readonly<{ ok: false; reason: string }>;

function parseStrictUnsignedInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Pure ES2023+DOM Vixie 5-field cron token parser shared by database,
 * automation, and workspace cron schedulers.
 */
export function parseVixieCronField(
  raw: string,
  min: number,
  max: number,
  options: ParseVixieCronFieldOptions = {}
): ParseVixieCronFieldResult {
  const {
    allowSingleStep = true,
    capStep = true,
    maxLength,
    maxListItems,
    maxStep,
    normalizeSevenToZero = false,
    trimField = true,
    trimParts = false,
    wildcardMax = max,
  } = options;

  const text = trimField ? raw.trim() : raw;
  if (!text) return { ok: false, reason: 'Empty cron field.' };
  if (maxLength !== undefined && text.length > maxLength) {
    return { ok: false, reason: 'Cron field exceeds maximum length.' };
  }

  const parts = text.split(',');
  if (
    parts.length === 0 ||
    (maxListItems !== undefined && parts.length > maxListItems)
  ) {
    return { ok: false, reason: `Malformed list segment in '${raw}'.` };
  }

  const wildcard = parts.some((part) => part.trimStart().startsWith('*'));
  const effectiveMax = normalizeSevenToZero ? Math.max(max, 7) : max;
  const resolvedMaxStep = maxStep ?? max - min + 1;
  const valueSet = new Set<number>();

  for (const part of parts) {
    const segment = trimParts ? part.trim() : part;
    if (!segment) {
      return { ok: false, reason: `Malformed list segment in '${raw}'.` };
    }
    const slashParts = segment.split('/');
    if (slashParts.length > 2) {
      return { ok: false, reason: `Invalid step syntax '${segment}'.` };
    }

    const [rangePart, stepPart] = slashParts;
    let step = 1;
    if (stepPart !== undefined) {
      const parsedStep = parseStrictUnsignedInt(stepPart);
      if (parsedStep === null || parsedStep <= 0) {
        return { ok: false, reason: `Invalid step '${stepPart}'.` };
      }
      if (capStep && parsedStep > resolvedMaxStep) {
        return { ok: false, reason: `Step '${parsedStep}' out of range.` };
      }
      step = parsedStep;
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = wildcardMax;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) {
        return { ok: false, reason: `Invalid range '${rangePart}'.` };
      }
      const parsedStart = parseStrictUnsignedInt(bounds[0] ?? '');
      const parsedEnd = parseStrictUnsignedInt(bounds[1] ?? '');
      if (parsedStart === null || parsedEnd === null) {
        return { ok: false, reason: `Invalid range '${rangePart}'.` };
      }
      if (parsedStart > parsedEnd) {
        return {
          ok: false,
          reason: `Descending range '${rangePart}' is invalid.`,
        };
      }
      start = parsedStart;
      end = parsedEnd;
    } else {
      const single = parseStrictUnsignedInt(rangePart);
      if (single === null) {
        return { ok: false, reason: `Invalid number '${rangePart}'.` };
      }
      if (stepPart !== undefined && !allowSingleStep) {
        return {
          ok: false,
          reason: `Single-value step '${segment}' requires an explicit range.`,
        };
      }
      start = single;
      end = stepPart !== undefined ? effectiveMax : single;
    }

    if (start < min || end > effectiveMax) {
      return { ok: false, reason: `Value out of range in '${segment}'.` };
    }

    for (let value = start; value <= end; value += step) {
      valueSet.add(normalizeSevenToZero && value === 7 ? 0 : value);
    }
  }

  if (valueSet.size === 0) {
    return { ok: false, reason: `Field '${raw}' produced no values.` };
  }

  return {
    ok: true,
    values: [...valueSet].sort((a, b) => a - b),
    valueSet,
    wildcard,
  };
}
