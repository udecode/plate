import { dequal } from 'dequal';

import {
  type BlockIdSpanMap,
  type BlockSpanEntry,
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  TextApi,
} from '../../../core';
import { sha256HexSync } from '../../../internal/edge-crypto';
import type { MarkdownDiagnostic } from '../types';
import { getMarkdownFrontmatter } from './markdownFrontmatter';

const OBSIDIAN_BLOCK_ID_PATTERN = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

export type RawBlockSpan = Readonly<{
  endOffset: number;
  groupEndOffset: number;
  groupStartOffset: number;
  sourceExplicitId?: string;
  startOffset: number;
}>;

export type AtomicSpanGroup = Readonly<{
  blockIds: readonly string[];
  entries: readonly BlockSpanEntry[];
  groupEndOffset: number;
  groupStartOffset: number;
}>;

export const detectLineEnding = (source: string): '\n' | '\r\n' => {
  const crlf = source.indexOf('\r\n');
  const lf = source.indexOf('\n');

  if (crlf !== -1 && (lf === -1 || crlf < lf)) return '\r\n';

  return '\n';
};

export const normalizeLineEnding = (
  text: string,
  ending: '\n' | '\r\n'
): string => {
  const lf = text.replaceAll(/\r\n?/g, '\n');

  return ending === '\r\n' ? lf.replaceAll('\n', '\r\n') : lf;
};

const stripTransientIdentity = (
  node: Descendant,
  listIdMap?: Map<string, string>
): unknown => {
  if (TextApi.isText(node)) return node;
  if (!ElementApi.isElement(node)) return node;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node).sort()) {
    if (key === 'id') continue;
    if (key === 'listId') {
      if (listIdMap) {
        const rawListId = (node as Readonly<Record<string, unknown>>).listId;

        if (typeof rawListId === 'string' && rawListId.length > 0) {
          let canonical = listIdMap.get(rawListId);

          if (!canonical) {
            canonical = `list#${listIdMap.size}`;
            listIdMap.set(rawListId, canonical);
          }
          out.listId = canonical;
        }
      }
      continue;
    }
    if (key === 'children') {
      out.children = node.children.map((child) =>
        stripTransientIdentity(child, listIdMap)
      );
    } else {
      out[key] = (node as Readonly<Record<string, unknown>>)[key];
    }
  }

  return out;
};

export const semanticBlockHash = (node: Descendant): string =>
  sha256HexSync(JSON.stringify(stripTransientIdentity(node)));

const findLastTextLeaf = (
  children: readonly Descendant[]
): Readonly<Record<string, unknown>> | null => {
  let lastLeaf: Readonly<Record<string, unknown>> | null = null;

  for (const child of children) {
    if (TextApi.isText(child)) {
      if (child.text.length > 0 || lastLeaf === null) {
        lastLeaf = child;
      }
    } else if (ElementApi.isElement(child)) {
      const nested = findLastTextLeaf(child.children);

      if (nested !== null) {
        lastLeaf = nested;
      }
    }
  }

  return lastLeaf;
};

export const extractTrailingObsidianBlockId = (
  node: Descendant,
  rawSlice: string
): string | undefined => {
  if (!ElementApi.isElement(node)) return undefined;
  const lastLeaf = findLastTextLeaf(node.children);

  if (!lastLeaf) return undefined;
  if (lastLeaf.code === true) return undefined;
  const lastText = typeof lastLeaf.text === 'string' ? lastLeaf.text : '';
  const match = OBSIDIAN_BLOCK_ID_PATTERN.exec(lastText);

  if (!match?.[1]) return undefined;

  const trimmedRaw = rawSlice.trimEnd();
  const suffix = `^${match[1]}`;

  if (!trimmedRaw.endsWith(suffix)) return undefined;
  const caretPos = trimmedRaw.length - suffix.length;

  if (caretPos > 0) {
    const prevCh = trimmedRaw[caretPos - 1];

    if (prevCh !== ' ' && prevCh !== '\t') return undefined;
  }

  return match[1];
};

export const diagnosticOverlapsSpan = (
  diagnostic: MarkdownDiagnostic,
  span: RawBlockSpan
): boolean => {
  if (!('impact' in diagnostic) || diagnostic.impact !== 'lossy') {
    return false;
  }
  if (!('source' in diagnostic) || !diagnostic.source) return false;
  const start = diagnostic.source.start?.offset;
  const end = diagnostic.source.end?.offset;

  if (typeof start !== 'number') return false;
  const diagEnd = typeof end === 'number' ? end : start;

  return start < span.groupEndOffset && diagEnd >= span.groupStartOffset;
};

export const buildAtomicSpanGroups = (
  baseSpans: BlockIdSpanMap
): readonly AtomicSpanGroup[] => {
  const sorted = Object.values(baseSpans).sort(
    (a, b) => a.blockIndex - b.blockIndex
  );
  const groups: Array<{
    blockIds: string[];
    entries: BlockSpanEntry[];
    groupEndOffset: number;
    groupStartOffset: number;
  }> = [];

  for (const entry of sorted) {
    const prev = groups.at(-1);

    if (
      prev &&
      prev.groupStartOffset === entry.groupStartOffset &&
      prev.groupEndOffset === entry.groupEndOffset
    ) {
      prev.blockIds.push(entry.blockId);
      prev.entries.push(entry);
    } else {
      groups.push({
        blockIds: [entry.blockId],
        entries: [entry],
        groupEndOffset: entry.groupEndOffset,
        groupStartOffset: entry.groupStartOffset,
      });
    }
  }

  return groups;
};

export const canonicalListStructure = (
  doc: EditorDocumentValue
): ReadonlyArray<string | null> => {
  const map = new Map<string, string>();

  return doc.children.map((node) => {
    if (!ElementApi.isElement(node)) return null;
    const rawListId = (node as Readonly<Record<string, unknown>>).listId;

    if (typeof rawListId !== 'string' || rawListId.length === 0) return null;
    let canonical = map.get(rawListId);

    if (!canonical) {
      canonical = `list#${map.size}`;
      map.set(rawListId, canonical);
    }

    return canonical;
  });
};

export const documentsSemanticallyEqual = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean => {
  if (!dequal(getMarkdownFrontmatter(left), getMarkdownFrontmatter(right))) {
    return false;
  }
  if (left.children.length !== right.children.length) return false;
  const leftListMap = new Map<string, string>();
  const rightListMap = new Map<string, string>();

  for (let i = 0; i < left.children.length; i += 1) {
    if (
      !dequal(
        stripTransientIdentity(left.children[i], leftListMap),
        stripTransientIdentity(right.children[i], rightListMap)
      )
    ) {
      return false;
    }
  }

  return true;
};
