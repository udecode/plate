/** Scalar or inline list accepted in strict YAML and TOML metadata. */
export type StrictFrontmatterScalar =
  | boolean
  | null
  | number
  | string
  | readonly StrictFrontmatterScalar[];

export const invalidFrontmatter = (code: string, detail: string) => ({
  code,
  detail,
  ok: false as const,
});

export type ParsedFrontmatterFields =
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      ok: true;
    }>
  | ReturnType<typeof invalidFrontmatter>;

export function stripInlineFrontmatterComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')
    ) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

export function unquoteStrictScalar(
  raw: string
): Readonly<{ ok: true; value: string }> | Readonly<{ ok: false }> {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) return { ok: false };
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'string'
        ? { ok: true, value: parsed }
        : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) return { ok: false };
    return { ok: true, value: raw.slice(1, -1).replaceAll("''", "'") };
  }
  return { ok: true, value: raw };
}

export function parseStrictScalarValue(
  raw: string,
  format: 'toml' | 'yaml'
):
  | Readonly<{ ok: true; value: StrictFrontmatterScalar }>
  | ReturnType<typeof invalidFrontmatter> {
  const cleaned = stripInlineFrontmatterComment(raw);
  if (cleaned.length === 0) {
    if (format === 'toml') {
      return invalidFrontmatter('frontmatter-toml-empty', 'Empty TOML value.');
    }
    return { ok: true, value: '' };
  }
  if (
    /^[&*{!|>%@`?]/.test(cleaned) ||
    cleaned === '|-' ||
    cleaned === '>-' ||
    cleaned === '|+' ||
    cleaned === '>+'
  ) {
    return invalidFrontmatter(
      'frontmatter-unsupported-scalar',
      `Unsupported YAML/TOML scalar construct "${cleaned}".`
    );
  }
  if (cleaned.startsWith('[')) {
    if (!cleaned.endsWith(']')) {
      return invalidFrontmatter(
        'frontmatter-unclosed-array',
        `Unclosed inline array "${cleaned}".`
      );
    }
    const inner = cleaned.slice(1, -1).trim();
    if (inner.length === 0) return { ok: true, value: [] };
    const items: StrictFrontmatterScalar[] = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === '\\' && inDouble && i + 1 < inner.length) {
        current += ch + inner[i + 1];
        i += 1;
        continue;
      }
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === ',' && !inSingle && !inDouble) {
        const parsed = parseStrictScalarValue(current, format);
        if (!parsed.ok) return parsed;
        items.push(parsed.value);
        current = '';
        continue;
      }
      current += ch;
    }
    if (inSingle || inDouble) {
      return invalidFrontmatter(
        'frontmatter-unterminated-quote',
        'Unterminated quote inside inline array.'
      );
    }
    if (current.trim().length > 0) {
      const parsed = parseStrictScalarValue(current, format);
      if (!parsed.ok) return parsed;
      items.push(parsed.value);
    }
    return { ok: true, value: items };
  }
  if (cleaned.startsWith('"') || cleaned.startsWith("'")) {
    const unquoted = unquoteStrictScalar(cleaned);
    return unquoted.ok
      ? { ok: true, value: unquoted.value }
      : invalidFrontmatter(
          'frontmatter-malformed-quote',
          `Malformed quoted string "${cleaned}".`
        );
  }
  if (cleaned === 'true') return { ok: true, value: true };
  if (cleaned === 'false') return { ok: true, value: false };
  if (format === 'yaml' && (cleaned === 'null' || cleaned === '~')) {
    return { ok: true, value: null };
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (Number.isFinite(num)) return { ok: true, value: num };
  }
  if (
    format === 'toml' &&
    /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?$/.test(
      cleaned
    )
  ) {
    return { ok: true, value: cleaned };
  }
  if (format === 'toml') {
    return invalidFrontmatter(
      'frontmatter-toml-unquoted',
      `Malformed unquoted TOML scalar "${cleaned}".`
    );
  }
  if (/[[\]{}]/.test(cleaned) || /(?:^|[^\\]):(?:[ \t]|$)/.test(cleaned)) {
    return invalidFrontmatter(
      'frontmatter-yaml-unquoted-indicator',
      `Malformed unquoted YAML scalar "${cleaned}".`
    );
  }
  return { ok: true, value: cleaned };
}
