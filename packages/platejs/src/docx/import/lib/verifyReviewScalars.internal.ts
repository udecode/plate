import { canonicalizeValue } from './verifyReviewShared.internal';

export type NormalizedListLevelEntry = Readonly<{
  extra: string | undefined;
  label: string | undefined;
  restartAfter: number | undefined;
  start: number | undefined;
  style: string | undefined;
}>;

export type RawOrParsed<T> = Readonly<{
  raw: string | undefined;
  value: T | undefined;
}>;

export type TwipScalar = RawOrParsed<number>;

type NormalizedTabStop = Readonly<{
  alignment: string;
  positionPx: number;
}>;

export type NormalizedTabStops = RawOrParsed<readonly NormalizedTabStop[]>;

const INVALID = Symbol('invalid');
const EMPTY_RAW_OR_PARSED: RawOrParsed<never> = {
  raw: undefined,
  value: undefined,
};

const rawOrParsed = <T>(
  value: unknown,
  parse: (v: unknown) => T | undefined | typeof INVALID
): RawOrParsed<T> => {
  if (value === undefined) return EMPTY_RAW_OR_PARSED;
  const parsed = parse(value);

  return parsed === INVALID
    ? { raw: JSON.stringify(canonicalizeValue(value)), value: undefined }
    : { raw: undefined, value: parsed };
};

const approxMatch = (a: number, b: number, tolerance: number): boolean =>
  Math.abs(a - b) <= tolerance;

const rawOrParsedMatch = <T>(
  a: RawOrParsed<T> | undefined,
  b: RawOrParsed<T> | undefined,
  eq: (x: T, y: T) => boolean
): boolean => {
  const left = a ?? EMPTY_RAW_OR_PARSED;
  const right = b ?? EMPTY_RAW_OR_PARSED;

  if (left.raw !== right.raw) return false;
  if (left.value === undefined) return right.value === undefined;

  return right.value !== undefined && eq(left.value, right.value);
};

export const defaultListStyleForType = (
  listType: string | undefined
): string | undefined =>
  listType === 'numbered'
    ? 'decimal'
    : listType === 'bulleted'
      ? 'disc'
      : undefined;

export const canonicalListStyle = (
  listType: string | undefined,
  listStyle: unknown,
  listLevels: unknown,
  indent: number
): string | undefined => {
  if (typeof listStyle === 'string' && listStyle.length > 0) {
    return listStyle;
  }
  if (
    listType &&
    listLevels &&
    typeof listLevels === 'object' &&
    !Array.isArray(listLevels)
  ) {
    const levelEntry = (listLevels as Record<string, unknown>)[
      String(Math.max(1, indent))
    ];

    if (
      levelEntry &&
      typeof levelEntry === 'object' &&
      !Array.isArray(levelEntry)
    ) {
      const levelStyle = (levelEntry as Record<string, unknown>).style;

      if (typeof levelStyle === 'string' && levelStyle.length > 0) {
        return levelStyle;
      }
    }
  }

  return defaultListStyleForType(listType);
};

export const parseListLevels = (
  value: unknown
): RawOrParsed<Readonly<Record<string, NormalizedListLevelEntry>>> =>
  rawOrParsed(value, (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return INVALID;
    const levels: Record<string, NormalizedListLevelEntry> = {};

    for (const key of Object.keys(v).sort()) {
      const entry = (v as Record<string, unknown>)[key];

      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return INVALID;
      }
      const rec = entry as Record<string, unknown>;
      const extraRecord: Record<string, unknown> = {};
      let label: string | undefined;
      let restartAfter: number | undefined;
      let start: number | undefined;
      let style: string | undefined;

      for (const prop of Object.keys(rec).sort()) {
        const val = rec[prop];

        if (val === undefined) continue;
        if (prop === 'label' && typeof val === 'string') {
          if (val !== `%${key}.`) label = val;
        } else if (
          prop === 'start' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          if (val !== 1) start = val;
        } else if (
          prop === 'restartAfter' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          restartAfter = val;
        } else if (
          prop === 'style' &&
          typeof val === 'string' &&
          val.length > 0
        ) {
          style = val;
        } else {
          extraRecord[prop] = canonicalizeValue(val);
        }
      }
      const extra =
        Object.keys(extraRecord).length > 0
          ? JSON.stringify(extraRecord)
          : undefined;

      if (
        label !== undefined ||
        restartAfter !== undefined ||
        start !== undefined ||
        style !== undefined ||
        extra !== undefined
      ) {
        levels[key] = { extra, label, restartAfter, start, style };
      }
    }

    return Object.keys(levels).length > 0 ? levels : undefined;
  });

export const parseTwipScalar = (value: unknown): TwipScalar =>
  rawOrParsed(value, (v) =>
    typeof v === 'number' && Number.isFinite(v) ? v : INVALID
  );

export const twipScalarMatch = (
  a: TwipScalar | undefined,
  b: TwipScalar | undefined
): boolean => rawOrParsedMatch(a, b, (x, y) => approxMatch(x, y, 0.1));

export const parseNormalizedTabStops = (value: unknown): NormalizedTabStops =>
  rawOrParsed(value, (v) => {
    if (!Array.isArray(v)) return INVALID;
    const stops: NormalizedTabStop[] = [];

    for (const item of v) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return INVALID;
      }
      const rec = item as Record<string, unknown>;
      const keys = Object.keys(rec).filter((k) => rec[k] !== undefined);

      if (
        keys.length !== 2 ||
        typeof rec.alignment !== 'string' ||
        typeof rec.positionPx !== 'number' ||
        !Number.isFinite(rec.positionPx)
      ) {
        return INVALID;
      }
      stops.push({ alignment: rec.alignment, positionPx: rec.positionPx });
    }

    return stops.length > 0 ? stops : undefined;
  });

export const tabStopsMatch = (
  a: NormalizedTabStops | undefined,
  b: NormalizedTabStops | undefined
): boolean =>
  rawOrParsedMatch(
    a,
    b,
    (x, y) =>
      x.length === y.length &&
      x.every(
        (stop, idx) =>
          stop.alignment === y[idx].alignment &&
          approxMatch(stop.positionPx, y[idx].positionPx, 0.1)
      )
  );

export const parseColumnWidths = (
  value: unknown
): RawOrParsed<readonly number[]> =>
  rawOrParsed(value, (v) =>
    Array.isArray(v) &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
      ? (v as number[])
      : INVALID
  );

export const columnWidthsMatch = (
  a: RawOrParsed<readonly number[]> | undefined,
  b: RawOrParsed<readonly number[]> | undefined
): boolean => {
  const left = a ?? EMPTY_RAW_OR_PARSED;
  const right = b ?? EMPTY_RAW_OR_PARSED;

  if (left.raw !== right.raw) return false;
  if (left.value === undefined) return true;

  const rightValues = right.value;

  return (
    rightValues !== undefined &&
    left.value.length === rightValues.length &&
    left.value.every((w, idx) => approxMatch(w, rightValues[idx], 3))
  );
};

const parsePxNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+(?:\.\d+)?px$/i.test(value.trim())) {
    const parsed = Number.parseFloat(value);

    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }

  return undefined;
};

const nonPxDimension = (value: unknown): string | undefined =>
  value === undefined || parsePxNumber(value) !== undefined
    ? undefined
    : JSON.stringify(canonicalizeValue(value));

export const effectiveImageDimensions = (
  record: Record<string, unknown>
): Readonly<{
  height: number | undefined;
  rawHeight: string | undefined;
  rawWidth: string | undefined;
  width: number | undefined;
}> => {
  const naturalWidth = parsePxNumber(record.naturalWidth);
  const naturalHeight = parsePxNumber(record.naturalHeight);
  const width = parsePxNumber(record.width) ?? naturalWidth;
  const height =
    parsePxNumber(record.height) ??
    (width !== undefined &&
    naturalWidth !== undefined &&
    naturalHeight !== undefined
      ? Math.round((width / naturalWidth) * naturalHeight)
      : naturalHeight);

  return {
    height,
    rawHeight: nonPxDimension(record.height),
    rawWidth: nonPxDimension(record.width),
    width,
  };
};

export const imageDimensionsMatch = (
  reviewDim: number | undefined,
  wordDim: number | undefined
): boolean =>
  reviewDim === undefined ||
  (wordDim !== undefined && approxMatch(reviewDim, wordDim, 2));
