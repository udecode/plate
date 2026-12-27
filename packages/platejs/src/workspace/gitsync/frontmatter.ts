import { isPrototypeKey } from '../values';
import { splitLinesPreservingOffsets } from './markdown';
import { parseGitSourceDocument } from './parse';
import type {
  FrontmatterVisibilityInspection,
  GitFrontmatterBlock,
  GitFrontmatterField,
  GitFrontmatterPatch,
  GitFrontmatterPatchResult,
  ParseGitSourceOptions,
} from './types';

function splitCommentOutsideQuotes(valuePart: string): {
  comment: string | undefined;
  rawValue: string;
} {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < valuePart.length; i += 1) {
    const ch = valuePart[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(valuePart[i - 1]))) {
      return {
        comment: valuePart.slice(i),
        rawValue: valuePart.slice(0, i).trimEnd(),
      };
    }
  }
  return { comment: undefined, rawValue: valuePart.trimEnd() };
}

function unquoteScalar(raw: string): {
  quoteStyle: 'double' | 'none' | 'single';
  unclosed: boolean;
  value: string;
} {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    if (trimmed.length >= 2 && trimmed.endsWith('"')) {
      const inner = trimmed.slice(1, -1);
      const decoded = inner.replace(
        /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([nrt"\\]))/g,
        (
          full,
          u4: string | undefined,
          x2: string | undefined,
          ch: string | undefined
        ) => {
          if (u4) return String.fromCharCode(Number.parseInt(u4, 16));
          if (x2) return String.fromCharCode(Number.parseInt(x2, 16));
          if (ch === 'n') return '\n';
          if (ch === 'r') return '\r';
          if (ch === 't') return '\t';
          if (ch === '"' || ch === '\\') return ch;
          return full;
        }
      );
      return {
        quoteStyle: 'double',
        unclosed: false,
        value: decoded,
      };
    }
    return { quoteStyle: 'double', unclosed: true, value: trimmed };
  }
  if (trimmed.startsWith("'")) {
    if (trimmed.length >= 2 && trimmed.endsWith("'")) {
      return {
        quoteStyle: 'single',
        unclosed: false,
        value: trimmed.slice(1, -1).replace(/''/g, "'"),
      };
    }
    return { quoteStyle: 'single', unclosed: true, value: trimmed };
  }
  return { quoteStyle: 'none', unclosed: false, value: trimmed };
}

/**
 * Parses top-level YAML or TOML frontmatter fields capturing complete multi-line value spans
 * and marking nested maps, block scalars, anchors, tags, and duplicate keys unsupported for lossy edits.
 */
export function parseFrontmatterFields(
  frontmatter: GitFrontmatterBlock
): readonly GitFrontmatterField[] {
  const lines = frontmatter.value.split('\n');
  const fields: GitFrontmatterField[] = [];
  const seenKeys = new Map<string, number[]>();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }

    if (frontmatter.format === 'toml') {
      if (trimmed.startsWith('[')) {
        // TOML table section — keep unsupported for scalar line patch
        let end = i;
        while (
          end + 1 < lines.length &&
          !lines[end + 1].trim().startsWith('[')
        ) {
          end += 1;
        }
        fields.push({
          editable: false,
          endLine: frontmatter.startLine + 1 + end,
          key: trimmed,
          quoteStyle: 'none',
          rawKey: trimmed,
          rawValue: lines.slice(i + 1, end + 1).join('\n'),
          startLine: frontmatter.startLine + 1 + i,
          unsupported: true,
          unsupportedReason: 'toml-table-section',
          value: '',
        });
        i = end + 1;
        continue;
      }
      const eqMatch =
        /^("(?:\\.|[^"\n])+"|'[^'\n]+'|[A-Za-z0-9_.-]+)[ \t]*=[ \t]*(.*)$/.exec(
          line
        );
      if (!eqMatch) {
        i += 1;
        continue;
      }
      const rawKey = eqMatch[1];
      const key = unquoteScalar(rawKey).value;
      const { comment, rawValue } = splitCommentOutsideQuotes(eqMatch[2]);
      const unq = unquoteScalar(rawValue);
      let end = i;
      if (rawValue.startsWith('"""') && !rawValue.slice(3).includes('"""')) {
        while (end + 1 < lines.length) {
          end += 1;
          if (lines[end].includes('"""')) break;
        }
      } else if (
        rawValue.startsWith("'''") &&
        !rawValue.slice(3).includes("'''")
      ) {
        while (end + 1 < lines.length) {
          end += 1;
          if (lines[end].includes("'''")) break;
        }
      } else if (rawValue.startsWith('[') || rawValue.startsWith('{')) {
        const openCh = rawValue[0];
        const closeCh = openCh === '[' ? ']' : '}';
        let depth = 0;
        let scanLine = i;
        while (scanLine < lines.length) {
          const text = scanLine === i ? rawValue : lines[scanLine];
          for (const ch of text) {
            if (ch === openCh) depth += 1;
            else if (ch === closeCh) depth = Math.max(0, depth - 1);
          }
          end = scanLine;
          if (depth === 0) break;
          scanLine += 1;
        }
      }
      const isMultiline =
        end > i ||
        rawValue.startsWith('"""') ||
        rawValue.startsWith("'''") ||
        unq.unclosed ||
        rawValue.startsWith('[') ||
        rawValue.startsWith('{');
      const idx = fields.length;
      const list = seenKeys.get(key) ?? [];
      list.push(idx);
      seenKeys.set(key, list);
      fields.push({
        ...(comment ? { comment } : {}),
        editable: !isMultiline && !isPrototypeKey(key),
        endLine: frontmatter.startLine + 1 + end,
        key,
        quoteStyle: unq.quoteStyle,
        rawKey,
        rawValue:
          end > i
            ? [rawValue, ...lines.slice(i + 1, end + 1)].join('\n')
            : rawValue,
        startLine: frontmatter.startLine + 1 + i,
        ...(isMultiline
          ? { unsupported: true, unsupportedReason: 'toml-complex-value' }
          : {}),
        value: unq.value,
      });
      i = end + 1;
      continue;
    }

    // YAML top-level key (zero leading indentation)
    const yamlMatch =
      /^("(?:\\.|[^"\n])+"|'(?:''|[^'\n])+'|[^:#[\]{},\s\n][^:\n]*?)[ \t]*:[ \t]*(.*)$/.exec(
        line
      );
    if (!yamlMatch) {
      i += 1;
      continue;
    }

    const rawKey = yamlMatch[1].trimEnd();
    const key = unquoteScalar(rawKey).value;
    const { comment, rawValue } = splitCommentOutsideQuotes(yamlMatch[2]);

    // Collect any indented continuation lines OR 0-indent YAML block sequence items belonging to this key
    const isZeroIndentSeqItem = (l: string): boolean =>
      rawValue === '' && /^-[ \t]+|^-$/.test(l);
    let end = i;
    while (end + 1 < lines.length) {
      const next = lines[end + 1];
      if (next.trim() === '' || next.trim().startsWith('#')) {
        // Blank or comment line stays part of continuation only if followed by indented content or 0-indent sequence item
        let peek = end + 2;
        while (
          peek < lines.length &&
          (lines[peek].trim() === '' || lines[peek].trim().startsWith('#'))
        ) {
          peek += 1;
        }
        if (
          peek < lines.length &&
          (/^[ \t]+/.test(lines[peek]) || isZeroIndentSeqItem(lines[peek]))
        ) {
          end = peek;
          continue;
        }
        break;
      }
      if (/^[ \t]+/.test(next) || isZeroIndentSeqItem(next)) {
        end += 1;
        continue;
      }
      break;
    }

    const hasContinuation = end > i;
    const isBlockScalar = /^[|>][+-]?\d*$/.test(rawValue);
    const isTaggedOrAnchored =
      rawValue.startsWith('!') ||
      rawValue.startsWith('&') ||
      rawValue.startsWith('*');
    const isFlowCollection =
      rawValue.startsWith('[') || rawValue.startsWith('{');
    const unq = unquoteScalar(rawValue);

    let resolvedValue = unq.value;
    let unsupportedReason: string | undefined;

    if (isBlockScalar && hasContinuation) {
      const blockLines = lines.slice(i + 1, end + 1);
      const minIndent = blockLines
        .filter((l) => l.trim().length > 0)
        .reduce(
          (min, l) => Math.min(min, l.length - l.trimStart().length),
          Infinity
        );
      const dedented = blockLines.map((l) =>
        l.trim().length === 0
          ? ''
          : l.slice(Number.isFinite(minIndent) ? minIndent : 0)
      );
      resolvedValue = rawValue.startsWith('>')
        ? dedented.join(' ').trim()
        : dedented.join('\n').trim();
      unsupportedReason = 'yaml-multiline-block-scalar';
    } else if (hasContinuation) {
      unsupportedReason = 'yaml-nested-or-multiline';
    } else if (isTaggedOrAnchored) {
      unsupportedReason = 'yaml-tag-or-anchor';
    } else if (unq.unclosed) {
      unsupportedReason = 'yaml-unclosed-quote';
    } else if (isFlowCollection) {
      unsupportedReason = 'yaml-flow-collection';
    } else if (isPrototypeKey(key)) {
      unsupportedReason = 'prototype-key';
    }

    const idx = fields.length;
    const list = seenKeys.get(key) ?? [];
    list.push(idx);
    seenKeys.set(key, list);

    fields.push({
      ...(comment ? { comment } : {}),
      editable: unsupportedReason === undefined,
      endLine: frontmatter.startLine + 1 + end,
      key,
      quoteStyle: unq.quoteStyle,
      rawKey,
      rawValue: hasContinuation
        ? [rawValue, ...lines.slice(i + 1, end + 1)].join('\n')
        : rawValue,
      startLine: frontmatter.startLine + 1 + i,
      ...(unsupportedReason ? { unsupported: true, unsupportedReason } : {}),
      value: resolvedValue,
    });

    i = end + 1;
  }

  // Mark duplicate keys non-editable so surgical patch never silently mutates one of two duplicates
  const duplicateIndexes = new Set<number>();
  for (const indexes of seenKeys.values()) {
    if (indexes.length > 1) {
      for (const idx of indexes) duplicateIndexes.add(idx);
    }
  }
  if (duplicateIndexes.size === 0) return fields;
  return fields.map((f, idx) =>
    duplicateIndexes.has(idx)
      ? {
          ...f,
          editable: false,
          unsupported: true,
          unsupportedReason: 'duplicate-key',
        }
      : f
  );
}

const YAML_AMBIGUOUS_SCALAR =
  /^(?:y|yes|n|no|on|off|true|false|null|~|0[0-9]+|0x[0-9a-f_]+|0o[0-7_]+|0b[01_]+|[-+]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][-+]?\d+)?|\d{4}-\d{2}-\d{2}(?:[tT ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:[zZ]|[+-]\d{2}:?\d{2})?)?|\.nan|\.inf|-\.inf|\+\.inf)$/i;

export const YAML_BOOL_RE = /^(?:true|false)$/i;

export const YAML_NUMBER_RE =
  /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

function coercePreservedScalarType(
  val: boolean | number | string,
  existing: GitFrontmatterField | undefined
): boolean | number | string {
  if (typeof val !== 'string' || !existing || existing.quoteStyle !== 'none') {
    return val;
  }
  const orig = existing.rawValue.trim();
  if (YAML_BOOL_RE.test(orig) && YAML_BOOL_RE.test(val.trim())) {
    return val.trim().toLowerCase() === 'true';
  }
  if (YAML_NUMBER_RE.test(orig) && YAML_NUMBER_RE.test(val.trim())) {
    const num = Number(val.trim());
    if (Number.isFinite(num)) return num;
  }
  return val;
}

function formatYamlScalar(
  value: boolean | number | string,
  preferredQuote: 'double' | 'none' | 'single'
): string {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  const needsQuote =
    value === '' ||
    value.trim() !== value ||
    YAML_AMBIGUOUS_SCALAR.test(value) ||
    /^[-?:](?:\s|$)/.test(value) ||
    /[:#[\]{},&*!|>'"%@`\r\n]/.test(value);

  if (preferredQuote === 'single' && !value.includes('\n')) {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (preferredQuote === 'double' || needsQuote) {
    return `"${value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')}"`;
  }
  return value;
}

function formatTomlScalar(
  value: boolean | number | string,
  preferredQuote: 'double' | 'none' | 'single'
): string {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (
    preferredQuote === 'single' &&
    !value.includes("'") &&
    !value.includes('\n')
  ) {
    return `'${value}'`;
  }
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}"`;
}

/**
 * Surgically patches YAML or TOML frontmatter while preserving untouched lines, comments,
 * key order, quote styles, and YAML 1.1 safe quoting. Refuses unsupported/multiline/duplicate keys.
 */
export function patchFrontmatterRaw(
  frontmatter: GitFrontmatterBlock,
  patch: GitFrontmatterPatch
): GitFrontmatterPatchResult {
  if (!patch || typeof patch !== 'object') {
    return { error: 'Invalid frontmatter patch object', key: '', ok: false };
  }
  if (patch.remove !== undefined && !Array.isArray(patch.remove)) {
    return {
      error: 'frontmatterPatch.remove must be an array of keys',
      key: '',
      ok: false,
    };
  }
  if (
    patch.set !== undefined &&
    (typeof patch.set !== 'object' ||
      patch.set === null ||
      Array.isArray(patch.set))
  ) {
    return {
      error: 'frontmatterPatch.set must be a plain key-value object',
      key: '',
      ok: false,
    };
  }

  const fields = parseFrontmatterFields(frontmatter);
  const fieldByKey = new Map<string, GitFrontmatterField>();
  for (const field of fields) {
    if (!fieldByKey.has(field.key)) {
      fieldByKey.set(field.key, field);
    }
  }

  const removeSet = new Set<string>();
  for (const item of patch.remove ?? []) {
    if (typeof item !== 'string') {
      return {
        error: 'frontmatterPatch.remove keys must be strings',
        key: '',
        ok: false,
      };
    }
    removeSet.add(item);
  }
  const setEntries = Object.entries(patch.set ?? {});

  for (const key of removeSet) {
    if (isPrototypeKey(key)) {
      return { error: `Prototype key "${key}" is forbidden`, key, ok: false };
    }
    const existing = fieldByKey.get(key);
    if (existing && !existing.editable) {
      return {
        error: `Cannot remove unsupported frontmatter key "${key}" (${existing.unsupportedReason})`,
        key,
        ok: false,
      };
    }
  }

  for (const [key, val] of setEntries) {
    if (
      typeof val !== 'string' &&
      typeof val !== 'number' &&
      typeof val !== 'boolean'
    ) {
      return {
        error: `Invalid frontmatter value type for key "${key}"`,
        key,
        ok: false,
      };
    }
    if (isPrototypeKey(key) || !/^[A-Za-z0-9_.-]+$/.test(key)) {
      return { error: `Invalid frontmatter key "${key}"`, key, ok: false };
    }
    const existing = fieldByKey.get(key);
    if (existing && !existing.editable) {
      return {
        error: `Cannot patch unsupported frontmatter key "${key}" (${existing.unsupportedReason})`,
        key,
        ok: false,
      };
    }
  }

  const rawLines = splitLinesPreservingOffsets(frontmatter.raw);
  const defaultEol =
    rawLines[0]?.eol || (frontmatter.raw.includes('\r\n') ? '\r\n' : '\n');
  const openLine = rawLines[0];
  const closeLine = rawLines.at(-1);
  const innerSplitLines = rawLines.slice(1, Math.max(1, rawLines.length - 1));
  const lineMutations = new Map<number, string | null>();
  const changedKeys: string[] = [];

  for (const key of removeSet) {
    const existing = fieldByKey.get(key);
    if (!existing) continue;
    const localIdx = existing.startLine - (frontmatter.startLine + 1);
    lineMutations.set(localIdx, null);
    changedKeys.push(key);
  }

  const appendedLines: string[] = [];
  for (const [key, val] of setEntries) {
    if (removeSet.has(key)) continue;
    const existing = fieldByKey.get(key);
    const typedVal = coercePreservedScalarType(val, existing);
    const formatted =
      frontmatter.format === 'toml'
        ? formatTomlScalar(typedVal, existing?.quoteStyle ?? 'double')
        : formatYamlScalar(typedVal, existing?.quoteStyle ?? 'none');

    if (existing) {
      const localIdx = existing.startLine - (frontmatter.startLine + 1);
      const currentLine = innerSplitLines[localIdx]?.text ?? '';
      const commentSuffix = existing.comment ? ` ${existing.comment}` : '';
      const sep = frontmatter.format === 'toml' ? ' = ' : ': ';
      const nextLine = `${existing.rawKey}${sep}${formatted}${commentSuffix}`;
      if (nextLine !== currentLine) {
        lineMutations.set(localIdx, nextLine);
        changedKeys.push(key);
      }
    } else {
      const sep = frontmatter.format === 'toml' ? ' = ' : ': ';
      appendedLines.push(`${key}${sep}${formatted}`);
      changedKeys.push(key);
    }
  }

  // Locate first real TOML [table] header line using parsed fields (avoids splitting inside multiline values)
  const firstTomlTableLineOffset =
    frontmatter.format === 'toml'
      ? (() => {
          const tableField = fields.find(
            (f) => f.unsupportedReason === 'toml-table-section'
          );
          return tableField
            ? tableField.startLine - (frontmatter.startLine + 1)
            : -1;
        })()
      : -1;

  const nextInner: Array<{ eol: string; text: string }> = [];
  let unchangedLines = 0;
  let firstTomlTableInsertPos = -1;
  for (let i = 0; i < innerSplitLines.length; i += 1) {
    if (
      frontmatter.format === 'toml' &&
      firstTomlTableInsertPos === -1 &&
      i === firstTomlTableLineOffset
    ) {
      firstTomlTableInsertPos = nextInner.length;
    }
    const orig = innerSplitLines[i];
    if (lineMutations.has(i)) {
      const replacement = lineMutations.get(i);
      if (replacement !== null && replacement !== undefined) {
        nextInner.push({ eol: orig.eol || defaultEol, text: replacement });
      }
    } else {
      nextInner.push({ eol: orig.eol || defaultEol, text: orig.text });
      unchangedLines += 1;
    }
  }
  if (appendedLines.length > 0) {
    const appendedEntries = appendedLines.map((text) => ({
      eol: defaultEol,
      text,
    }));
    if (frontmatter.format === 'toml' && firstTomlTableInsertPos !== -1) {
      nextInner.splice(firstTomlTableInsertPos, 0, ...appendedEntries);
    } else {
      nextInner.push(...appendedEntries);
    }
  }

  const raw = `${openLine?.text ?? frontmatter.openFence}${openLine?.eol || defaultEol}${nextInner
    .map((l) => `${l.text}${l.eol}`)
    .join('')}${closeLine?.text ?? frontmatter.closeFence}`;

  return {
    changedKeys,
    ok: true,
    raw,
    unchangedLines,
  };
}

/**
 * Inspects frontmatter `visibility` with strict allow-list semantics:
 * any case/quoted/duplicate/multiline/tagged visibility key is detected, and `resolvedPublic`
 * is `true` ONLY when a single unambiguous plain scalar equals `public`.
 */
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

    // Flow-mapping visibility key inside `{ ... }` (ignoring quoted scalar values on other keys)
    const unquoted = stripQuotedYamlSegments(uncommented);
    if (/[{,]\s*(?:"visibility"|'visibility'|visibility)\s*:/i.test(unquoted)) {
      count += 1;
    }
  }
  return { count, hasExplicitMultilineKey };
}

/** Evaluates inspect frontmatter visibility in the GitSync markdown span, conflict, and vault sync engine. */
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

  // Also check uncommented raw lines for flow-mapping, explicit `?`, or malformed/tagged visibility-like keys the parser skipped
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
    // Even if multiline scalar resolved to 'internal', treat non-plain/tagged/multiline visibility as ambiguous for public allow-list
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
