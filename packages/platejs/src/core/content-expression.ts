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
  const trimmed = content.trim();
  const explicitTokens = new Set<string>();
  let allowBlocks = false;
  let allowInline = false;
  let allowText = false;
  let firstConcreteToken: string | null = null;
  let min: number | undefined;
  let max: number | undefined;

  const rangeMatch = /\{\s*(\d+)\s*(?:,\s*(\d*)\s*)?\}\s*$/.exec(trimmed);
  if (rangeMatch) {
    min = Number(rangeMatch[1]);
    if (rangeMatch[2] === undefined) {
      max = min;
    } else if (rangeMatch[2].length > 0) {
      max = Number(rangeMatch[2]);
    }
  }

  if (trimmed && trimmed !== 'none') {
    for (const tok of trimmed
      .replaceAll(/[()|+?*]/g, ' ')
      .replaceAll(/\{\s*\d+\s*(?:,\s*\d*\s*)?\}/g, ' ')
      .split(/\s+/)) {
      if (!tok) continue;
      if (tok === 'text') allowText = true;
      else if (tok === 'inline') {
        allowInline = true;
        allowText = true;
      } else if (tok === 'block') allowBlocks = true;
      else {
        explicitTokens.add(tok);
        firstConcreteToken ??= tok;
      }
    }
  }

  return {
    allowBlocks,
    allowInline,
    allowText,
    explicitTokens,
    firstConcreteToken,
    ...(max !== undefined ? { max } : {}),
    ...(min !== undefined ? { min } : {}),
  };
}

export const extractExcludedContentTypes = (spec: unknown): Set<string> => {
  const excluded = new Set<string>();
  const collectNegated = (rule: unknown): void => {
    if (!rule || typeof rule !== 'object') return;
    const r = rule as Record<string, unknown>;
    if (r.allowed !== undefined) {
      collectNegated(r.allowed);
      return;
    }
    if (r.kind === 'type' && typeof r.type === 'string') {
      excluded.add(r.type);
    } else if (
      (r.kind === 'types' || r.kind === 'elements') &&
      Array.isArray(r.types)
    ) {
      for (const t of r.types) {
        if (typeof t === 'string') excluded.add(t);
      }
    } else if (
      (r.kind === 'any' || r.kind === 'all') &&
      Array.isArray(r.rules)
    ) {
      for (const sub of r.rules) collectNegated(sub);
    }
  };
  const visit = (rule: unknown): void => {
    if (!rule || typeof rule !== 'object') return;
    const r = rule as Record<string, unknown>;
    if (r.allowed !== undefined) {
      visit(r.allowed);
      return;
    }
    if (r.kind === 'not' && r.rule !== undefined) {
      collectNegated(r.rule);
    } else if (r.kind === 'all' && Array.isArray(r.rules)) {
      for (const sub of r.rules) visit(sub);
    }
  };
  visit(spec);
  return excluded;
};
