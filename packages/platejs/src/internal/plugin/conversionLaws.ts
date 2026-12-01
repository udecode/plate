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

const TEXT_LIMIT_KEYS: ReadonlyArray<keyof TextParseLimits> = [
  'maxBytes',
  'maxDepth',
  'maxNodes',
];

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

/** Validate and default text-format (`HTML` / `Markdown`) resource limits upfront. */
export const resolveTextParseLimits = (
  formatLabel: string,
  overrides?: Partial<TextParseLimits>
): TextParseLimits => {
  if (overrides === undefined) return DEFAULT_TEXT_PARSE_LIMITS;
  if (
    typeof overrides !== 'object' ||
    overrides === null ||
    Array.isArray(overrides)
  ) {
    throw new TypeError(`${formatLabel} parse limits must be an object.`);
  }

  const resolved: Record<keyof TextParseLimits, number> = {
    ...DEFAULT_TEXT_PARSE_LIMITS,
  };

  for (const key of TEXT_LIMIT_KEYS) {
    const value = overrides[key];

    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      throw new TypeError(
        `${formatLabel} parse limit "${key}" must be a positive safe integer.`
      );
    }
    resolved[key] = value;
  }

  return Object.freeze(resolved);
};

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
