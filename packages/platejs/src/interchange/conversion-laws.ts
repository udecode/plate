import type { Editor } from '../core';

export type FormatRootKey = string;

export type FormatLossPolicy = 'allow' | 'reject';

export type FormatProjection = 'accepted' | 'proposed';

export const FORMAT_PROJECTION_REQUIRED_MESSAGE =
  'Exporting a document with suggestions requires projection "accepted" or "proposed".';

export type TextParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

export const DEFAULT_TEXT_PARSE_LIMITS: TextParseLimits = Object.freeze({
  maxBytes: 5 * 1024 * 1024,
  maxDepth: 256,
  maxNodes: 100_000,
});

/** Validate that a format options bag is a plain object (or omitted when optional). */
export const assertOptionsObject = (
  formatLabel: string,
  options: unknown,
  optional = false
): void => {
  if (optional && options === undefined) return;
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError(`${formatLabel} options must be an object.`);
  }
};

/** Validate a detached format options bag and its required `plugins` array upfront. */
export const assertDetachedPlugins = (
  formatLabel: string,
  options: unknown
): void => {
  assertOptionsObject(formatLabel, options);
  if (!Array.isArray((options as Readonly<{ plugins?: unknown }>).plugins)) {
    throw new TypeError(`${formatLabel} requires a plugins array.`);
  }
};

/** Validate and default a format `lossPolicy` option upfront. */
export const resolveLossPolicy = (
  lossPolicy?: FormatLossPolicy
): FormatLossPolicy => {
  if (
    lossPolicy !== undefined &&
    lossPolicy !== 'allow' &&
    lossPolicy !== 'reject'
  ) {
    throw new TypeError('lossPolicy must be "allow" or "reject".');
  }

  return lossPolicy ?? 'reject';
};

/** Validate an authored export `projection` option upfront before compilation or assertion. */
export const resolveFormatProjection = (
  projection?: FormatProjection
): FormatProjection | undefined => {
  if (
    projection !== undefined &&
    projection !== 'accepted' &&
    projection !== 'proposed'
  ) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }

  return projection;
};

/** Validate and default positive safe-integer format resource limits upfront. */
export const resolvePositiveIntegerLimits = <
  T extends Readonly<Record<string, number>>,
>(
  defaults: T,
  overrides: Partial<T> | undefined,
  messages: Readonly<{
    invalidLimit: (key: string) => string;
    notObject: string;
  }>
): T => {
  if (overrides === undefined) return defaults;
  if (
    typeof overrides !== 'object' ||
    overrides === null ||
    Array.isArray(overrides)
  ) {
    throw new TypeError(messages.notObject);
  }

  const resolved: Record<string, number> = { ...defaults };

  for (const key of Object.keys(defaults)) {
    const value = overrides[key];

    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      throw new TypeError(messages.invalidLimit(key));
    }
    resolved[key] = value;
  }

  return Object.freeze(resolved) as T;
};

/** Validate and default text-format (`HTML` / `Markdown`) resource limits upfront. */
export const resolveTextParseLimits = (
  formatLabel: string,
  overrides?: Partial<TextParseLimits>
): TextParseLimits =>
  resolvePositiveIntegerLimits(DEFAULT_TEXT_PARSE_LIMITS, overrides, {
    invalidLimit: (key) =>
      `${formatLabel} parse limit "${key}" must be a positive safe integer.`,
    notObject: `${formatLabel} parse limits must be an object.`,
  });

/** Project one schema-repair model location into a frozen diagnostic record. */
export const repairLocation = <
  T extends Readonly<{
    path: readonly number[];
    property?: string;
    root: FormatRootKey;
  }>,
>(
  location: T
) =>
  Object.freeze({
    path: location.path,
    ...(location.property ? { property: location.property } : {}),
    root: location.root,
  });

/** Distinguish a live Plate editor instance from a detached document value. */
export const isLiveEditor = (source: unknown): source is Editor =>
  typeof source === 'object' &&
  source !== null &&
  !Array.isArray(source) &&
  'state' in source &&
  'doc' in source &&
  'plugins' in source &&
  typeof (source as { update?: unknown }).update === 'function';

/**
 * Partition diagnostics with every `'error'` before every non-error diagnostic,
 * returning `null` when no error diagnostic is present.
 */
export const partitionErrorFirstDiagnostics = <
  T extends Readonly<{ severity: 'error' | 'info' | 'warning' }>,
>(
  diagnostics: readonly T[]
): readonly [Extract<T, Readonly<{ severity: 'error' }>>, ...T[]] | null => {
  const errors: Array<Extract<T, Readonly<{ severity: 'error' }>>> = [];
  const rest: T[] = [];

  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === 'error') {
      errors.push(diagnostic as Extract<T, Readonly<{ severity: 'error' }>>);
    } else {
      rest.push(diagnostic);
    }
  }

  if (errors.length === 0) return null;

  return Object.freeze([...errors, ...rest]) as readonly [
    Extract<T, Readonly<{ severity: 'error' }>>,
    ...T[],
  ];
};

/** Partition a failed conversion's diagnostics error-first, throwing when no error exists. */
export const assertErrorFirstDiagnostics = <
  T extends Readonly<{ severity: 'error' | 'info' | 'warning' }>,
>(
  formatLabel: string,
  diagnostics: readonly T[]
): readonly [Extract<T, Readonly<{ severity: 'error' }>>, ...T[]] => {
  const partitioned = partitionErrorFirstDiagnostics(diagnostics);

  if (!partitioned) {
    throw new Error(
      `Failed ${formatLabel} result requires at least one error.`
    );
  }

  return partitioned;
};
