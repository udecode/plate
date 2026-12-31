import type { Json, Rule, Schema } from '../../model/types';

export class KernelRefusalError extends Error {
  readonly status = 'refused' as const;
  readonly code: string;
  readonly blockers: readonly string[];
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
export function unbalanced(): never {
  refuse('unbalanced');
}

export function isMidSurrogatePair(text: string, offset: number): boolean {
  return offset > 0 && (text.codePointAt(offset - 1) ?? 0) > 0xff_ff;
}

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
function write(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(write)}]`;
  const data = value as Record<string, unknown>;
  return `{${Object.keys(data)
    .filter((k) => data[k] !== undefined)
    .sort()
    .map((k) => `${write(k)}:${write(data[k])}`)}}`;
}
export const canonicalStringify = (value: unknown): string =>
  write(copyJson(value));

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

/** Two 64-bit FNV-1a lanes held as 32-bit halves. The second also mixes in each position. */
function fnv1a64Hex(input: string): string {
  const lane = (start: number, end: number, step: number) => {
    let high = start;
    let low = end;
    for (let i = 0; i < input.length; i += 1) {
      const mixed = (low ^ (input.charCodeAt(i) + step * (i + 1))) >>> 0;
      low = mixed * 435;
      high = (high * 435 + mixed * 256 + ((low / 2 ** 32) | 0)) >>> 0;
      low >>>= 0;
    }
    return (
      high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0')
    );
  };
  return (
    lane(0xcb_f2_9c_e4, 0x84_22_23_25, 0) +
    lane(0x84_22_23_25, 0xcb_f2_9c_e4, 1)
  );
}

export function validateSchemaContract(schema: Schema) {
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
  const digest = fnv1a64Hex(
    canonicalStringify({ marks, nodes, roots, rules: entries })
  );
  return `schema:v1:${digest}`;
}
