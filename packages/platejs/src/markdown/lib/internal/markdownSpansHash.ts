import {
  type Descendant,
  isElementNode,
  isTextNode,
  sameValue,
} from '../../../core';
import { sha256HexSync } from '../../../internal/edge-crypto';
import type {
  BlockIdSpanMap,
  BlockSpanEntry,
  EditorDocumentValue,
  MarkdownDiagnostic,
  SpanFidelity,
} from '../types';
import { getMarkdownFrontmatter } from './markdownFrontmatter';

export { sha256HexSync };

const OBSIDIAN_BLOCK_ID_PATTERN = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

export type RawBlockSpan = Readonly<{
  endOffset: number;
  groupEndOffset: number;
  groupStartOffset: number;
  sourceExplicitId?: string;
  startOffset: number;
}>;

type NormalizedBlockSpanEntry = Readonly<{
  blockId: string;
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: SpanFidelity;
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

export type AtomicSpanGroup = Readonly<{
  blockIds: readonly string[];
  entries: readonly NormalizedBlockSpanEntry[];
  groupEndOffset: number;
  groupStartOffset: number;
}>;

export const getElementId = (
  node: Descendant | undefined
): string | undefined => {
  if (!node || !isElementNode(node)) return undefined;
  const { id } = node as Readonly<Record<string, unknown>>;

  return typeof id === 'string' && id.length > 0 ? id : undefined;
};

const canonicalizeListId = (
  rawListId: unknown,
  map: Map<string, string>
): string | undefined => {
  if (typeof rawListId !== 'string' || rawListId.length === 0) {
    return undefined;
  }
  let canonical = map.get(rawListId);

  if (!canonical) {
    canonical = `list#${map.size}`;
    map.set(rawListId, canonical);
  }

  return canonical;
};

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
  if (isTextNode(node) || !isElementNode(node)) return node;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node).sort()) {
    if (key === 'id') continue;
    if (key === 'listId') {
      if (listIdMap) {
        const canonical = canonicalizeListId(
          (node as Readonly<Record<string, unknown>>).listId,
          listIdMap
        );

        if (canonical) out.listId = canonical;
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
    if (isTextNode(child)) {
      if (child.text.length > 0 || lastLeaf === null) {
        lastLeaf = child;
      }
    } else if (isElementNode(child)) {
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
  if (!isElementNode(node)) return undefined;
  const lastLeaf = findLastTextLeaf(node.children);

  if (!lastLeaf || lastLeaf.code === true) return undefined;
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
  baseSpans: BlockIdSpanMap | readonly BlockSpanEntry[],
  baseDoc?: EditorDocumentValue,
  baseText = ''
): readonly AtomicSpanGroup[] => {
  const baseNodesById = new Map<
    string,
    Readonly<{ index: number; node: Descendant }>
  >();

  if (baseDoc) {
    for (let i = 0; i < baseDoc.children.length; i += 1) {
      const child = baseDoc.children[i];
      const id = getElementId(child);

      if (id && !baseNodesById.has(id)) {
        baseNodesById.set(id, { index: i, node: child });
      }
    }
  }

  const normalized: NormalizedBlockSpanEntry[] = [];

  const pushEntry = (
    entry: BlockSpanEntry,
    fallbackId: string | undefined,
    fallbackIndex: number
  ) => {
    const rawBlockId =
      typeof entry.blockId === 'string' && entry.blockId.length > 0
        ? entry.blockId
        : fallbackId;
    const baseInfo = rawBlockId ? baseNodesById.get(rawBlockId) : undefined;
    const blockIndex = entry.blockIndex ?? baseInfo?.index ?? fallbackIndex;
    const docNode = baseInfo?.node ?? baseDoc?.children[blockIndex];
    const resolvedBlockId = rawBlockId ?? getElementId(docNode);

    if (!resolvedBlockId) return;

    const encodedHash =
      entry.encodedHash ?? (docNode ? semanticBlockHash(docNode) : undefined);

    if (!encodedHash) return;

    normalized.push({
      blockId: resolvedBlockId,
      blockIndex,
      encodedHash,
      endOffset: entry.endOffset,
      ...(entry.explicitBlockId !== undefined
        ? { explicitBlockId: entry.explicitBlockId }
        : {}),
      fidelity: entry.fidelity ?? 'exact',
      groupEndOffset: entry.groupEndOffset ?? entry.endOffset,
      groupStartOffset: entry.groupStartOffset ?? entry.startOffset,
      rawHash:
        entry.rawHash ??
        sha256HexSync(baseText.slice(entry.startOffset, entry.endOffset)),
      startOffset: entry.startOffset,
    });
  };

  if (Array.isArray(baseSpans)) {
    for (let i = 0; i < baseSpans.length; i += 1) {
      pushEntry(baseSpans[i], undefined, i);
    }
  } else {
    let idx = 0;

    for (const [key, entry] of Object.entries(baseSpans)) {
      pushEntry(entry, key, idx);
      idx += 1;
    }
  }

  normalized.sort(
    (a, b) => a.blockIndex - b.blockIndex || a.startOffset - b.startOffset
  );

  const groups: Array<{
    blockIds: string[];
    entries: NormalizedBlockSpanEntry[];
    groupEndOffset: number;
    groupStartOffset: number;
  }> = [];

  for (const entry of normalized) {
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
    if (!isElementNode(node)) return null;

    return (
      canonicalizeListId(
        (node as Readonly<Record<string, unknown>>).listId,
        map
      ) ?? null
    );
  });
};

export const documentsSemanticallyEqual = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean => {
  if (!sameValue(getMarkdownFrontmatter(left), getMarkdownFrontmatter(right))) {
    return false;
  }
  if (left.children.length !== right.children.length) return false;
  const leftListMap = new Map<string, string>();
  const rightListMap = new Map<string, string>();

  for (let i = 0; i < left.children.length; i += 1) {
    if (
      !sameValue(
        stripTransientIdentity(left.children[i], leftListMap),
        stripTransientIdentity(right.children[i], rightListMap)
      )
    ) {
      return false;
    }
  }

  return true;
};
