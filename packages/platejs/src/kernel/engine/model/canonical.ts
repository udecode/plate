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

const hasLoneSurrogate = (value: string) => /[\uD800-\uDFFF]/u.test(value);

export function isMidSurrogatePair(text: string, offset: number): boolean {
  return offset > 0 && (text.codePointAt(offset - 1) ?? 0) > 0xff_ff;
}

function json(
  value: unknown,
  write: boolean,
  seen = new Set<object>()
): string {
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) refuse('malformed', 'Cyclic JSON');
    seen.add(value);
    const array = Array.isArray(value);
    const parts: string[] = [];
    const visit = (v: unknown) => json(v, write, seen);
    if (array) {
      for (const v of value) {
        const part = visit(v);
        if (write) parts.push(part);
      }
    } else {
      const data = value as Record<string, unknown>;
      const keys = Object.keys(data);
      for (const k of write ? keys.sort() : keys) {
        const name = visit(k);
        if (data[k] === undefined) continue;
        const part = visit(data[k]);
        if (write) parts.push(`${name}:${part}`);
      }
    }
    seen.delete(value);
    return array ? `[${parts.join(',')}]` : `{${parts.join(',')}}`;
  }
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) refuse('invalid-point');
  } else if (
    value !== null &&
    typeof value !== 'boolean' &&
    !Number.isFinite(value)
  ) {
    refuse('malformed', 'Invalid JSON');
  }
  return write ? JSON.stringify(value) : '';
}
export function assertValidUnicode(value: unknown) {
  json(value, false);
}
export function canonicalStringify(value: unknown) {
  return json(value, true);
}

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
  assertValidUnicode(id);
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
