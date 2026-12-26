import {
  cloneValue,
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type TextNode,
} from '../core';
import type { AuthoredApi } from './contracts';
import {
  isReviewMarkKey,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
  stripReviewMarksFromNode,
} from './node-helpers';
import { isPlainRecord } from './verdict-helpers';

export interface PasteTracker {
  active: number;
  pendingHtml: number;
  readonly pendingHtmlReleases: Set<() => void>;
}

export const PORT_PASTE_STATE = new WeakMap<AuthoredApi, PasteTracker>();

export function markPastedNodesInserted(
  nodes: readonly Descendant[],
  makeMark: () => Record<string, unknown>,
  markElements = false
): Descendant[] {
  return nodes.map((node) => {
    const clean = stripReviewMarksFromNode(node);
    if (isTextNode(clean)) {
      return {
        ...clean,
        authored: [makeMark()],
      };
    }
    if (isElementNode(clean)) {
      const isVoidLike =
        clean.children.length === 1 &&
        isTextNode(clean.children[0]) &&
        clean.children[0].text === '' &&
        clean.type !== 'paragraph' &&
        clean.type !== 'p';
      if (isVoidLike) {
        return {
          ...clean,
          authored: [makeMark()],
        };
      }
      const isGridPart =
        isTableElement(clean) ||
        isTableRowElement(clean) ||
        isTableCellElement(clean);
      const shouldTagEl = markElements || isGridPart;
      return {
        ...clean,
        ...(shouldTagEl ? { authored: [makeMark()] } : {}),
        children: markPastedNodesInserted(
          clean.children,
          makeMark,
          shouldTagEl
        ),
      };
    }
    return clean;
  });
}

function sanitizeDecodedNode(raw: unknown): Descendant | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.text === 'string') {
    const leaf: Record<string, unknown> = { text: raw.text };
    for (const key of Object.keys(raw)) {
      if (key === 'text' || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
        continue;
      }
      const val = raw[key];
      if (val !== undefined && typeof val !== 'function') {
        leaf[key] = cloneValue(val);
      }
    }
    return leaf as unknown as TextNode;
  }
  if (typeof raw.type === 'string' && Array.isArray(raw.children)) {
    const children: Descendant[] = [];
    for (const child of raw.children) {
      const parsed = sanitizeDecodedNode(child);
      if (parsed) children.push(parsed);
    }
    if (children.length === 0) children.push({ text: '' });
    const el: Record<string, unknown> = { children, type: raw.type };
    for (const key of Object.keys(raw)) {
      if (
        key === 'type' ||
        key === 'children' ||
        isReviewMarkKey(key) ||
        !isSafeObjectKey(key)
      ) {
        continue;
      }
      const val = raw[key];
      if (val !== undefined && typeof val !== 'function') {
        el[key] = cloneValue(val);
      }
    }
    return el as unknown as ElementNode;
  }
  return null;
}

export interface DecodedEditorFragmentSlice {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

export function decodeEditorFragmentHtml(
  html: string
): DecodedEditorFragmentSlice | null {
  const match = /data-editor-fragment=(?:"([^"]+)"|'([^']+)')/i.exec(html);
  const rawEncoded = match?.[1] ?? match?.[2];
  if (!rawEncoded) return null;
  try {
    if (typeof globalThis.atob !== 'function') return null;
    const decodedStr = globalThis.atob(rawEncoded);
    const json = decodeURIComponent(decodedStr);
    const parsed = JSON.parse(json) as {
      readonly slice?: {
        readonly content?: readonly unknown[];
        readonly openEnd?: unknown;
        readonly openStart?: unknown;
        readonly records?: unknown;
        readonly roots?: unknown;
      };
    };
    const rawSlice = parsed?.slice;
    const content = rawSlice?.content;
    if (!Array.isArray(content) || content.length === 0) return null;
    const nodes: Descendant[] = [];
    for (const item of content) {
      const clean = sanitizeDecodedNode(item);
      if (clean) nodes.push(clean);
    }
    if (nodes.length === 0) return null;
    let sanitizedRoots: Record<string, readonly Descendant[]> | undefined;
    if (isPlainRecord(rawSlice?.roots)) {
      const rootsOut: Record<string, readonly Descendant[]> = {};
      for (const [rootKey, rawRootNodes] of Object.entries(rawSlice.roots)) {
        if (!isSafeObjectKey(rootKey) || !Array.isArray(rawRootNodes)) continue;
        const cleanRootNodes: Descendant[] = [];
        for (const item of rawRootNodes) {
          const clean = sanitizeDecodedNode(item);
          if (clean) cleanRootNodes.push(clean);
        }
        rootsOut[rootKey] = cleanRootNodes;
      }
      if (Object.keys(rootsOut).length > 0) {
        sanitizedRoots = rootsOut;
      }
    }
    const openStart =
      typeof rawSlice?.openStart === 'number' &&
      Number.isFinite(rawSlice.openStart)
        ? rawSlice.openStart
        : 0;
    const openEnd =
      typeof rawSlice?.openEnd === 'number' && Number.isFinite(rawSlice.openEnd)
        ? rawSlice.openEnd
        : 0;
    return {
      content: nodes,
      openEnd,
      openStart,
      ...(isPlainRecord(rawSlice?.records)
        ? { records: cloneValue(rawSlice.records) }
        : {}),
      ...(sanitizedRoots ? { roots: sanitizedRoots } : {}),
    };
  } catch {
    return null;
  }
}
