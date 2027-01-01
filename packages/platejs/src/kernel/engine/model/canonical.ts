import type { Json, Rule, Schema } from '../../model/types';

export class KernelRefusalError extends Error {
  readonly status = 'refused' as const;
  declare readonly code: string;
  declare readonly blockers: readonly string[];
  constructor(code: string, message: string, blockers: readonly string[] = []) {
    super(message);
    this.code = code;
    this.blockers = blockers;
    this.name = 'KernelRefusalError';
  }
}

export function refuse(code: string, detail = code): never {
  throw new KernelRefusalError(code, detail);
}
export const unbalanced: () => never = () => refuse('unbalanced');

export function copyJson<T>(value: T, above: unknown[] = []): T {
  if (value && typeof value === 'object') {
    if (above.includes(value)) refuse('malformed', 'Cyclic JSON');
    above.push(value);
    const copy = Array.isArray(value)
      ? value.map((item) => copyJson(item, above))
      : copyKeys({ ...value }, above);
    above.pop();
    return copy as T;
  }
  if (typeof value === 'string') {
    if (!(value as unknown as { isWellFormed(): boolean }).isWellFormed()) {
      refuse('invalid-point');
    }
  } else if (
    value !== null &&
    typeof value !== 'boolean' &&
    !Number.isFinite(value)
  ) {
    refuse('malformed', 'Invalid JSON');
  }
  return value;
}
/** Replaces what a shallow copy shares with its source, except for one key that the caller copies. */
export function copyKeys<T extends object>(
  copy: T,
  above: unknown[],
  except?: string
): T {
  const held = copy as Record<string, unknown>;
  for (const key of Object.keys(held)) {
    copyJson(key);
    if (held[key] !== undefined && key !== except) {
      held[key] = copyJson(held[key], above);
    }
  }
  return copy;
}
/** JSON with its keys in order, so that equal values are equal text. A key without a value counts as none. */
export function stableJson(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson)}]`;
  const data = value as Record<string, unknown>;
  return `{${Object.keys(data)
    .filter((k) => data[k] !== undefined)
    .sort()
    .map((k) => `${stableJson(k)}:${stableJson(data[k])}`)}}`;
}
export const canonicalStringify = (value: unknown): string =>
  stableJson(copyJson(value));
export const sameJson = (a: unknown, b: unknown): boolean =>
  canonicalStringify(a) === canonicalStringify(b);

export function canonicalParse<T = Json>(raw: string): T {
  if (typeof raw !== 'string') {
    refuse('malformed', 'Invalid JSON');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    refuse('malformed', 'Invalid JSON');
  }
  if (canonicalStringify(parsed) !== raw) {
    refuse('malformed', 'Non-canonical JSON');
  }
  return parsed as T;
}

/** Two 64-bit FNV-1a lanes. The second also mixes in each position. */
function fnv1a64Hex(input: string): string {
  const lane = (start: bigint, step: number) => {
    let hash = start;
    for (let i = 0; i < input.length; i += 1) {
      const next = BigInt(input.charCodeAt(i) + step * (i + 1));
      hash = BigInt.asUintN(64, (hash ^ next) * 0x1_00_00_00_01_b3n);
    }
    return hash.toString(16).padStart(16, '0');
  };
  return (
    lane(0xcb_f2_9c_e4_84_22_23_25n, 0) + lane(0x84_22_23_25_cb_f2_9c_e4n, 1)
  );
}

/** Refuses a schema that is broken. The result reads the id of the schema, which takes longer than the rest of it. */
export function validateSchemaContract(schema: Schema): () => string {
  const { id, marks, nodes, roots, rules } = schema;
  if (!Array.isArray(rules) || typeof id !== 'string' || !id) {
    refuse('missing-rule-id', 'Invalid schema');
  }
  copyJson(id);
  const seen = new Set<string>();
  const entries = rules.map((r: Rule) => {
    if (!r || typeof r.id !== 'string' || !r.id || seen.has(r.id)) {
      refuse('missing-rule-id', 'Invalid or duplicate Rule.id');
    }
    seen.add(r.id);
    return [r.id, r.type, r.fills ?? null, r.builtin ?? null, r.params ?? null];
  });
  const contract = copyJson({ marks, nodes, roots, rules: entries });
  return () => `schema:v1:${fnv1a64Hex(stableJson(contract))}`;
}
