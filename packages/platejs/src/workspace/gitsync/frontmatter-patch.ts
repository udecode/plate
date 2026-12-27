import { isPrototypeKey } from '../values';
import { parseFrontmatterFields } from './frontmatter-parse';
import { splitLinesPreservingOffsets } from './markdown';
import type {
  GitFrontmatterBlock,
  GitFrontmatterField,
  GitFrontmatterPatch,
  GitFrontmatterPatchResult,
} from './types';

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

function escapeDoubleQuoted(value: string): string {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}"`;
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
    return escapeDoubleQuoted(value);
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
  return escapeDoubleQuoted(value);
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
    const sep = frontmatter.format === 'toml' ? ' = ' : ': ';

    if (existing) {
      const localIdx = existing.startLine - (frontmatter.startLine + 1);
      const currentLine = innerSplitLines[localIdx]?.text ?? '';
      const commentSuffix = existing.comment ? ` ${existing.comment}` : '';
      const nextLine = `${existing.rawKey}${sep}${formatted}${commentSuffix}`;
      if (nextLine !== currentLine) {
        lineMutations.set(localIdx, nextLine);
        changedKeys.push(key);
      }
    } else {
      appendedLines.push(`${key}${sep}${formatted}`);
      changedKeys.push(key);
    }
  }

  // Locate first real TOML [table] header line using parsed fields (avoids splitting inside multiline values).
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
