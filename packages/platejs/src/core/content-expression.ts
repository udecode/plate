export interface ParsedContentRule {
  readonly allowBlocks: boolean;
  readonly allowInline: boolean;
  readonly allowText: boolean;
  readonly explicitTokens: ReadonlySet<string>;
  readonly firstConcreteToken: string | null;
  readonly max?: number;
  readonly min?: number;
}
export function parseContentExpression(content: string): ParsedContentRule {
  const s = content.trim();
  const explicitTokens = new Set<string>();
  let allowBlocks = false;
  let allowInline = false;
  let allowText = false;
  let firstConcreteToken: string | null = null;
  const m = /\{\s*(\d+)\s*(?:,\s*(\d*)\s*)?\}\s*$/.exec(s);
  const min = m ? Number(m[1]) : undefined;
  const max = m
    ? m[2] === undefined
      ? min
      : m[2]
        ? Number(m[2])
        : undefined
    : undefined;
  if (s && s !== 'none') {
    const clean = s
      .replaceAll(/[()|+?*]/g, ' ')
      .replaceAll(/\{\s*\d+\s*(?:,\s*\d*\s*)?\}/g, ' ');
    for (const t of clean.split(/\s+/)) {
      if (!t) continue;
      if (t === 'text') allowText = true;
      else if (t === 'inline') {
        allowInline = true;
        allowText = true;
      } else if (t === 'block') allowBlocks = true;
      else {
        explicitTokens.add(t);
        firstConcreteToken ??= t;
      }
    }
  }
  return {
    allowBlocks,
    allowInline,
    allowText,
    explicitTokens,
    firstConcreteToken,
    ...(max !== undefined && { max }),
    ...(min !== undefined && { min }),
  };
}
export const extractExcludedContentTypes = (spec: unknown): Set<string> => {
  const out = new Set<string>();
  const walk = (rule: unknown, neg: boolean): void => {
    if (!rule || typeof rule !== 'object') return;
    const r = rule as Record<string, unknown>;
    if (r.allowed !== undefined) {
      walk(r.allowed, neg);
      return;
    }
    const { kind: k, rules, types } = r;
    if (!neg) {
      if (k === 'not') walk(r.rule, true);
      else if (k === 'all' && Array.isArray(rules)) {
        for (const s of rules) walk(s, false);
      }
    } else if (k === 'type' && typeof r.type === 'string') out.add(r.type);
    else if ((k === 'types' || k === 'elements') && Array.isArray(types)) {
      for (const t of types) if (typeof t === 'string') out.add(t);
    } else if ((k === 'any' || k === 'all') && Array.isArray(rules)) {
      for (const s of rules) walk(s, true);
    }
  };
  walk(spec, false);
  return out;
};
