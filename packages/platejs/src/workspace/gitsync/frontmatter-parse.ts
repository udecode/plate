import { isPrototypeKey } from '../values';
import type { GitFrontmatterBlock, GitFrontmatterField } from './types';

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
      return { quoteStyle: 'double', unclosed: false, value: decoded };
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

    const isZeroIndentSeqItem = (l: string): boolean =>
      rawValue === '' && /^-[ \t]+|^-$/.test(l);
    let end = i;
    while (end + 1 < lines.length) {
      const next = lines[end + 1];
      if (next.trim() === '' || next.trim().startsWith('#')) {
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

  // Mark duplicate keys non-editable so surgical patch never silently mutates one of two duplicates.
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
