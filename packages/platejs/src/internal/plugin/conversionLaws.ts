import type { RootKey } from '../../core';
import type { Editor } from '../../lib/editor';

export type FormatLossPolicy = 'allow' | 'reject';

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
    root: RootKey;
  }>,
>(
  location: T
) =>
  Object.freeze({
    path: location.path,
    ...(location.property ? { property: location.property } : {}),
    root: location.root,
  });

/** Whether a detached-or-editor conversion input is a live `Editor` or `EditorView`. */
export const isLiveEditor = (source: unknown): source is Editor =>
  typeof source === 'object' &&
  source !== null &&
  typeof (source as Readonly<{ read?: unknown }>).read === 'function';

/**
 * Partition diagnostics with every `'error'` before every `'warning'`,
 * returning `null` when no error diagnostic is present.
 */
export const partitionErrorFirstDiagnostics = <
  T extends Readonly<{ severity: 'error' | 'warning' }>,
>(
  diagnostics: readonly T[]
): readonly [Extract<T, Readonly<{ severity: 'error' }>>, ...T[]] | null => {
  const errors: Array<Extract<T, Readonly<{ severity: 'error' }>>> = [];
  const warnings: T[] = [];

  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === 'error') {
      errors.push(diagnostic as Extract<T, Readonly<{ severity: 'error' }>>);
    } else {
      warnings.push(diagnostic);
    }
  }

  if (errors.length === 0) return null;

  return Object.freeze([...errors, ...warnings]) as readonly [
    Extract<T, Readonly<{ severity: 'error' }>>,
    ...T[],
  ];
};
