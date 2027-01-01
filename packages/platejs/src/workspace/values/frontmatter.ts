import {
  type ParsedFrontmatterFields,
  type StrictFrontmatterScalar,
  invalidFrontmatter,
  parseStrictScalarValue,
  stripInlineFrontmatterComment,
  unquoteStrictScalar,
} from './frontmatter-scalar';
import { isPrototypeKey } from './guards';

export type { StrictFrontmatterScalar } from './frontmatter-scalar';

const UTF8_DECODER_FATAL = new TextDecoder('utf-8', { fatal: true });
const BOM = '\uFEFF';
const NO_FIELDS: Readonly<Record<string, StrictFrontmatterScalar>> =
  Object.freeze({});

const malformed = (code: string, detail: string) => ({
  code,
  detail,
  status: 'malformed' as const,
});

function validateFrontmatterKey(
  rawKey: string,
  seenLower: Set<string>
): ReturnType<typeof invalidFrontmatter> | null {
  if (rawKey.length === 0 || isPrototypeKey(rawKey)) {
    return invalidFrontmatter(
      'frontmatter-disallowed-key',
      `Disallowed frontmatter key "${rawKey}".`
    );
  }
  const lowerKey = rawKey.toLowerCase();
  if (seenLower.has(lowerKey)) {
    return invalidFrontmatter(
      'frontmatter-duplicate-key',
      `Duplicate frontmatter key "${rawKey}".`
    );
  }
  seenLower.add(lowerKey);
  return null;
}

function parseStrictYamlLines(body: string): ParsedFrontmatterFields {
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
      return invalidFrontmatter(
        'frontmatter-yaml-unexpected-indent',
        `Unexpected indented YAML line "${trimmed}".`
      );
    }
    if (
      /^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed) ||
      /^%(?:YAML|TAG)\b/i.test(trimmed)
    ) {
      return invalidFrontmatter(
        'frontmatter-embedded-fence',
        `Embedded frontmatter fence or directive "${trimmed}".`
      );
    }
    if (/^[?{[&*!|>%@`]/.test(trimmed) || trimmed.startsWith('<<')) {
      return invalidFrontmatter(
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
        return invalidFrontmatter(
          'frontmatter-malformed-quoted-key',
          `Malformed quoted YAML key "${trimmed}".`
        );
      }
      const unquoted = unquoteStrictScalar(trimmed.slice(0, endQuote + 1));
      if (!unquoted.ok) {
        return invalidFrontmatter(
          'frontmatter-invalid-quoted-key',
          `Invalid quoted YAML key "${trimmed}".`
        );
      }
      rawKey = unquoted.value;
      rest = trimmed.slice(endQuote + 2);
    } else {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        return invalidFrontmatter(
          'frontmatter-malformed-yaml-line',
          `Malformed YAML line "${trimmed}".`
        );
      }
      rawKey = trimmed.slice(0, colonIdx).trim();
      if (/[{}[\]&*!|>%@`?]/.test(rawKey)) {
        return invalidFrontmatter(
          'frontmatter-unsupported-key-syntax',
          `Unsupported YAML key syntax "${rawKey}".`
        );
      }
      rest = trimmed.slice(colonIdx + 1);
    }

    const keyErr = validateFrontmatterKey(rawKey, seenLower);
    if (keyErr) return keyErr;

    if (rest.length > 0 && !rest.startsWith(' ') && !rest.startsWith('\t')) {
      return invalidFrontmatter(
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
          return invalidFrontmatter(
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

function parseStrictTomlLines(body: string): ParsedFrontmatterFields {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed)) {
      return invalidFrontmatter(
        'frontmatter-embedded-fence',
        `Embedded frontmatter fence "${trimmed}" inside TOML block.`
      );
    }
    if (trimmed.startsWith('[')) {
      return invalidFrontmatter(
        'frontmatter-toml-table-header',
        `Unsupported TOML table header "${trimmed}" in strict frontmatter.`
      );
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      return invalidFrontmatter(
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
      return invalidFrontmatter(
        'frontmatter-invalid-toml-key',
        `Invalid TOML key "${keyPart}".`
      );
    }
    const keyErr = validateFrontmatterKey(unquoted.value, seenLower);
    if (keyErr) return keyErr;
    const parsedValue = parseStrictScalarValue(
      trimmed.slice(eqIdx + 1),
      'toml'
    );
    if (!parsedValue.ok) return parsedValue;
    fields[unquoted.value] = parsedValue.value;
  }

  return { fields, ok: true };
}

const LOOKS_LIKE_YAML_SETTING =
  /^[ \t]*(?:"[^"]*"|'[^']*'|[^\s#\-?:,[\]{}&*!|>'"%@\u0060<+=~][^\r\n]*?[ \t]*:(?:[ \t]|$)|\{|<<[ \t]*:|[?&*!|>])/;

const LOOKS_LIKE_TOML_SETTING = /^[ \t]*[A-Za-z0-9_.-]+[ \t]*=/;

export function parseFrontmatterBlock(
  body: string,
  format: 'toml' | 'yaml'
): ParsedFrontmatterFields {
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
      fields: NO_FIELDS,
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
