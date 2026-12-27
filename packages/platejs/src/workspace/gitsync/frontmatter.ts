import { parseFrontmatterFields } from './frontmatter-parse';
import { parseGitSourceDocument } from './parse';
import type {
  FrontmatterVisibilityInspection,
  ParseGitSourceOptions,
} from './types';

function stripYamlCommentOutsideQuotes(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function stripQuotedYamlSegments(line: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') {
        quote = null;
        out += '""';
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") {
        quote = null;
        out += "''";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractHiddenLeadingFrontmatter(source: string): string | null {
  const withoutBom = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const lines = withoutBom.split(/\r?\n/);
  let idx = 0;
  let skippedPrefix = false;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (trimmed === '' || /^%(?:YAML|TAG)\b/i.test(trimmed)) {
      skippedPrefix = true;
      idx += 1;
      continue;
    }
    break;
  }
  if (!skippedPrefix || idx >= lines.length) return null;
  const open = lines[idx].trimEnd();
  if (open !== '---' && open !== '+++') return null;
  const closeFn =
    open === '---'
      ? (s: string) => s === '---' || s === '...'
      : (s: string) => s === '+++';
  for (let j = idx + 1; j < lines.length; j += 1) {
    if (closeFn(lines[j].trimEnd())) {
      return lines.slice(idx + 1, j).join('\n');
    }
  }
  return null;
}

function countRawVisibilitySignals(rawFrontmatterValue: string): {
  count: number;
  hasExplicitMultilineKey: boolean;
} {
  const rawLines = rawFrontmatterValue.split('\n');
  let count = 0;
  let hasExplicitMultilineKey = false;
  let pendingExplicitKey = false;
  for (const rawLine of rawLines) {
    const uncommented = stripYamlCommentOutsideQuotes(rawLine);
    const trimmed = uncommented.trim();
    if (!trimmed) continue;

    if (pendingExplicitKey) {
      if (
        /^(?:"visibility"|'visibility'|visibility)(?:\s|:|$)/i.test(trimmed)
      ) {
        count += 1;
        hasExplicitMultilineKey = true;
      }
      pendingExplicitKey = false;
      continue;
    }

    if (/^\?$/.test(trimmed)) {
      pendingExplicitKey = true;
      continue;
    }

    if (
      /^\s*(?:"visibility"|'visibility'|visibility)\s*[:=]/i.test(
        uncommented
      ) ||
      /^\s*\?\s*(?:"visibility"|'visibility'|visibility)(?:\s|$)/i.test(
        uncommented
      )
    ) {
      count += 1;
      continue;
    }

    const unquoted = stripQuotedYamlSegments(uncommented);
    if (/[{,]\s*(?:"visibility"|'visibility'|visibility)\s*:/i.test(unquoted)) {
      count += 1;
    }
  }
  return { count, hasExplicitMultilineKey };
}

/**
 * Inspects frontmatter `visibility` with strict allow-list semantics:
 * any case/quoted/duplicate/multiline/tagged visibility key is detected, and `resolvedPublic`
 * is `true` ONLY when a single unambiguous plain scalar equals `public`.
 */
export function inspectFrontmatterVisibility(
  source: string,
  options?: ParseGitSourceOptions
): FrontmatterVisibilityInspection {
  const parsed = parseGitSourceDocument(source, options);
  if (!parsed.frontmatter) {
    const hidden = extractHiddenLeadingFrontmatter(source);
    if (hidden !== null) {
      const hiddenSignals = countRawVisibilitySignals(hidden);
      if (hiddenSignals.count > 0) {
        return {
          hasVisibilityKey: true,
          isAmbiguous: true,
          rawValues: [],
          resolvedPublic: false,
          resolvedValue: null,
        };
      }
    }
    return {
      hasVisibilityKey: false,
      isAmbiguous: false,
      rawValues: [],
      resolvedPublic: false,
      resolvedValue: null,
    };
  }

  const fields = parseFrontmatterFields(parsed.frontmatter);
  const matching = fields.filter((f) => f.key.toLowerCase() === 'visibility');

  const rawSignals = countRawVisibilitySignals(parsed.frontmatter.value);
  const rawVisibilityLineCount = rawSignals.count;

  if (matching.length === 0 && rawVisibilityLineCount === 0) {
    return {
      hasVisibilityKey: false,
      isAmbiguous: false,
      rawValues: [],
      resolvedPublic: false,
      resolvedValue: null,
    };
  }

  const rawValues = matching.map((m) => m.value);
  if (
    matching.length !== 1 ||
    rawVisibilityLineCount > 1 ||
    rawSignals.hasExplicitMultilineKey
  ) {
    return {
      hasVisibilityKey: true,
      isAmbiguous: true,
      rawValues,
      resolvedPublic: false,
      resolvedValue: null,
    };
  }

  const only = matching[0];
  if (only.unsupported) {
    return {
      hasVisibilityKey: true,
      isAmbiguous: true,
      rawValues,
      resolvedPublic: false,
      resolvedValue: only.value.trim().toLowerCase() || null,
    };
  }

  const normalized = only.value.trim().toLowerCase();
  return {
    hasVisibilityKey: true,
    isAmbiguous: false,
    rawValues,
    resolvedPublic: normalized === 'public',
    resolvedValue: normalized || null,
  };
}
