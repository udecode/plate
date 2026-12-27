import { isPrototypeKey } from './guards';

const UTF8_DECODER_FATAL = new TextDecoder('utf-8', { fatal: true });
const BOM = '\uFEFF';

/** Scalar or inline list accepted in strict YAML and TOML metadata. */
export type StrictFrontmatterScalar =
  | boolean
  | null
  | number
  | string
  | readonly StrictFrontmatterScalar[];

const invalid = (code: string, detail: string) => ({
  code,
  detail,
  ok: false as const,
});
const malformed = (code: string, detail: string) => ({
  code,
  detail,
  status: 'malformed' as const,
});

type ParsedFields =
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      ok: true;
    }>
  | ReturnType<typeof invalid>;

function stripInlineFrontmatterComment(raw: string): string {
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

function unquoteStrictScalar(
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

function parseStrictScalarValue(
  raw: string,
  format: 'toml' | 'yaml'
):
  | Readonly<{ ok: true; value: StrictFrontmatterScalar }>
  | ReturnType<typeof invalid> {
  const cleaned = stripInlineFrontmatterComment(raw);
  if (cleaned.length === 0) {
    if (format === 'toml') {
      return invalid('frontmatter-toml-empty', 'Empty TOML value.');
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
    return invalid(
      'frontmatter-unsupported-scalar',
      `Unsupported YAML/TOML scalar construct "${cleaned}".`
    );
  }
  if (cleaned.startsWith('[')) {
    if (!cleaned.endsWith(']')) {
      return invalid(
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
      return invalid(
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
      : invalid(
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
    return invalid(
      'frontmatter-toml-unquoted',
      `Malformed unquoted TOML scalar "${cleaned}".`
    );
  }
  if (/[[\]{}]/.test(cleaned) || /(?:^|[^\\]):(?:[ \t]|$)/.test(cleaned)) {
    return invalid(
      'frontmatter-yaml-unquoted-indicator',
      `Malformed unquoted YAML scalar "${cleaned}".`
    );
  }
  return { ok: true, value: cleaned };
}

function parseStrictYamlLines(body: string): ParsedFields {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^[ \t]/.test(line)) {
      return invalid(
        'frontmatter-yaml-unexpected-indent',
        `Unexpected indented YAML line "${trimmed}".`
      );
    }
    if (
      /^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed) ||
      /^%(?:YAML|TAG)\b/i.test(trimmed)
    ) {
      return invalid(
        'frontmatter-embedded-fence',
        `Embedded frontmatter fence or directive "${trimmed}".`
      );
    }
    if (/^[?{[&*!|>%@`]/.test(trimmed) || trimmed.startsWith('<<')) {
      return invalid(
        'frontmatter-unsupported-construct',
        `Unsupported YAML construct "${trimmed}".`
      );
    }

    let rawKey = '';
    let rest = '';
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
      const quote = trimmed[0];
      let endQuote = -1;
      for (let j = 1; j < trimmed.length; j += 1) {
        if (quote === '"' && trimmed[j] === '\\') {
          j += 1;
          continue;
        }
        if (trimmed[j] === quote) {
          endQuote = j;
          break;
        }
      }
      if (endQuote === -1 || trimmed[endQuote + 1] !== ':') {
        return invalid(
          'frontmatter-malformed-quoted-key',
          `Malformed quoted YAML key "${trimmed}".`
        );
      }
      const unquoted = unquoteStrictScalar(trimmed.slice(0, endQuote + 1));
      if (!unquoted.ok) {
        return invalid(
          'frontmatter-invalid-quoted-key',
          `Invalid quoted YAML key "${trimmed}".`
        );
      }
      rawKey = unquoted.value;
      rest = trimmed.slice(endQuote + 2);
    } else {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        return invalid(
          'frontmatter-malformed-yaml-line',
          `Malformed YAML line "${trimmed}".`
        );
      }
      rawKey = trimmed.slice(0, colonIdx).trim();
      if (/[{}[\]&*!|>%@`?]/.test(rawKey)) {
        return invalid(
          'frontmatter-unsupported-key-syntax',
          `Unsupported YAML key syntax "${rawKey}".`
        );
      }
      rest = trimmed.slice(colonIdx + 1);
    }

    if (rawKey.length === 0 || isPrototypeKey(rawKey)) {
      return invalid(
        'frontmatter-disallowed-key',
        `Disallowed frontmatter key "${rawKey}".`
      );
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenLower.has(lowerKey)) {
      return invalid(
        'frontmatter-duplicate-key',
        `Duplicate frontmatter key "${rawKey}".`
      );
    }
    seenLower.add(lowerKey);

    if (rest.length > 0 && !rest.startsWith(' ') && !rest.startsWith('\t')) {
      return invalid(
        'frontmatter-malformed-separator',
        `Malformed YAML key separator "${trimmed}".`
      );
    }
    const cleanedRest = stripInlineFrontmatterComment(rest);
    if (cleanedRest.length === 0) {
      const listItems: StrictFrontmatterScalar[] = [];
      let nextIdx = i + 1;
      let sawBlockList = false;
      while (nextIdx < lines.length) {
        const subLine = lines[nextIdx];
        const subTrimmed = subLine.trim();
        if (subTrimmed.length === 0 || subTrimmed.startsWith('#')) {
          nextIdx += 1;
          continue;
        }
        if (!/^[ \t]+/.test(subLine)) break;
        if (!subTrimmed.startsWith('-')) {
          return invalid(
            'frontmatter-nested-yaml-block',
            `Unsupported nested YAML block under "${rawKey}".`
          );
        }
        sawBlockList = true;
        const parsedItem = parseStrictScalarValue(
          subTrimmed.slice(1).trim(),
          'yaml'
        );
        if (!parsedItem.ok) return parsedItem;
        listItems.push(parsedItem.value);
        nextIdx += 1;
      }
      fields[rawKey] = sawBlockList ? listItems : null;
      i = nextIdx;
      continue;
    }

    const parsedValue = parseStrictScalarValue(cleanedRest, 'yaml');
    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
    i += 1;
  }

  return { fields, ok: true };
}

function parseStrictTomlLines(body: string): ParsedFields {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed)) {
      return invalid(
        'frontmatter-embedded-fence',
        `Embedded frontmatter fence "${trimmed}" inside TOML block.`
      );
    }
    if (trimmed.startsWith('[')) {
      return invalid(
        'frontmatter-toml-table-header',
        `Unsupported TOML table header "${trimmed}" in strict frontmatter.`
      );
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      return invalid(
        'frontmatter-malformed-toml-line',
        `Malformed TOML line "${trimmed}".`
      );
    }
    const keyPart = trimmed.slice(0, eqIdx).trim();
    const unquoted =
      keyPart.startsWith('"') || keyPart.startsWith("'")
        ? unquoteStrictScalar(keyPart)
        : { ok: true as const, value: keyPart };
    if (!unquoted.ok || unquoted.value.length === 0) {
      return invalid(
        'frontmatter-invalid-toml-key',
        `Invalid TOML key "${keyPart}".`
      );
    }
    const rawKey = unquoted.value;
    if (isPrototypeKey(rawKey)) {
      return invalid(
        'frontmatter-disallowed-key',
        `Disallowed frontmatter key "${rawKey}".`
      );
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenLower.has(lowerKey)) {
      return invalid(
        'frontmatter-duplicate-key',
        `Duplicate frontmatter key "${rawKey}".`
      );
    }
    seenLower.add(lowerKey);
    const parsedValue = parseStrictScalarValue(
      trimmed.slice(eqIdx + 1),
      'toml'
    );
    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
  }

  return { fields, ok: true };
}

const LOOKS_LIKE_YAML_SETTING =
  /^[ \t]*(?:"[^"]*"|'[^']*'|[^\s#\-?:,[\]{}&*!|>'"%@\u0060<+=~][^\r\n]*?[ \t]*:(?:[ \t]|$)|\{|<<[ \t]*:|[?&*!|>])/;

const LOOKS_LIKE_TOML_SETTING = /^[ \t]*[A-Za-z0-9_.-]+[ \t]*=/;

export function parseFrontmatterBlock(
  body: string,
  format: 'toml' | 'yaml'
): ParsedFields {
  return format === 'yaml'
    ? parseStrictYamlLines(body)
    : parseStrictTomlLines(body);
}

export function parseFrontmatter(source: string | Uint8Array) {
  let text: string;
  if (typeof source === 'string') {
    text = source;
  } else {
    try {
      text = UTF8_DECODER_FATAL.decode(source);
    } catch {
      return malformed('frontmatter-invalid-utf8', 'File is not valid UTF-8.');
    }
  }

  const normalized = (text.startsWith(BOM) ? text.slice(1) : text).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const lines = normalized.split('\n');
  const firstLine = lines[0] ?? '';

  if (/^%(?:YAML|TAG)\b/i.test(firstLine.trim())) {
    return malformed(
      'frontmatter-directive-denied',
      'Frontmatter directives (%YAML/%TAG) are denied fail-closed.'
    );
  }

  const format: 'toml' | 'yaml' | null = /^---[ \t]*$/.test(firstLine)
    ? 'yaml'
    : /^\+\+\+[ \t]*$/.test(firstLine)
      ? 'toml'
      : null;

  if (!format) {
    return Object.freeze({ status: 'absent' });
  }

  const closePattern =
    format === 'yaml' ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
  let closeLineIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (closePattern.test(lines[i])) {
      closeLineIndex = i;
      break;
    }
  }

  if (
    closeLineIndex !== -1 &&
    format === 'yaml' &&
    /^\.\.\.[ \t]*$/.test(lines[closeLineIndex])
  ) {
    return malformed(
      'frontmatter-yaml-ellipsis-denied',
      'YAML frontmatter closed with "..." is denied fail-closed.'
    );
  }

  if (closeLineIndex === -1) {
    const restLines = lines.slice(1);
    const hasSettingLike = restLines.some((line) =>
      format === 'yaml'
        ? LOOKS_LIKE_YAML_SETTING.test(line)
        : LOOKS_LIKE_TOML_SETTING.test(line)
    );
    if (hasSettingLike) {
      return malformed(
        'frontmatter-unclosed-fence',
        `Unclosed ${format} frontmatter fence containing key-value settings.`
      );
    }
    return Object.freeze({ status: 'absent' });
  }

  const rawBody = lines.slice(1, closeLineIndex).join('\n');
  if (rawBody.trim().length === 0) {
    return Object.freeze({
      fields: Object.freeze({}),
      format,
      raw: rawBody,
      status: 'valid',
    });
  }

  const parsed = parseFrontmatterBlock(rawBody, format);
  if (!parsed.ok) return malformed(parsed.code, parsed.detail);

  return Object.freeze({
    fields: parsed.fields,
    format,
    raw: rawBody,
    status: 'valid',
  });
}
