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
  isTablePart,
  isVoidLikeHeuristic,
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
    if (isTextNode(clean) || isVoidLikeHeuristic(clean)) {
      return { ...clean, authored: [makeMark()] };
    }
    if (isElementNode(clean)) {
      const shouldTagEl = markElements || isTablePart(clean);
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

const copySafeDecodedProps = (
  raw: Readonly<Record<string, unknown>>,
  target: Record<string, unknown>,
  skipKeys: ReadonlySet<string>
): void => {
  for (const key of Object.keys(raw)) {
    if (skipKeys.has(key) || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
      continue;
    }
    const val = raw[key];
    if (val !== undefined && typeof val !== 'function') {
      target[key] = cloneValue(val);
    }
  }
};

const TEXT_SKIP = new Set(['text']);
const ELEMENT_SKIP = new Set(['children', 'type']);

function sanitizeDecodedNode(raw: unknown): Descendant | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.text === 'string') {
    const leaf: Record<string, unknown> = { text: raw.text };
    copySafeDecodedProps(raw, leaf, TEXT_SKIP);
    return leaf as unknown as TextNode;
  }
  if (typeof raw.type === 'string' && Array.isArray(raw.children)) {
    const children = sanitizeNodeList(raw.children);
    if (children.length === 0) children.push({ text: '' });
    const el: Record<string, unknown> = { children, type: raw.type };
    copySafeDecodedProps(raw, el, ELEMENT_SKIP);
    return el as unknown as ElementNode;
  }
  return null;
}

const sanitizeNodeList = (items: readonly unknown[]): Descendant[] => {
  const out: Descendant[] = [];
  for (const item of items) {
    const clean = sanitizeDecodedNode(item);
    if (clean) out.push(clean);
  }
  return out;
};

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
  if (!rawEncoded || typeof globalThis.atob !== 'function') return null;
  try {
    const parsed = JSON.parse(
      decodeURIComponent(globalThis.atob(rawEncoded))
    ) as {
      readonly slice?: {
        readonly content?: readonly unknown[];
        readonly openEnd?: unknown;
        readonly openStart?: unknown;
        readonly records?: unknown;
        readonly roots?: unknown;
      };
    };
    const rawSlice = parsed?.slice;
    if (!Array.isArray(rawSlice?.content) || rawSlice.content.length === 0) {
      return null;
    }
    const nodes = sanitizeNodeList(rawSlice.content);
    if (nodes.length === 0) return null;
    let sanitizedRoots: Record<string, readonly Descendant[]> | undefined;
    if (isPlainRecord(rawSlice.roots)) {
      const rootsOut: Record<string, readonly Descendant[]> = {};
      for (const [rootKey, rawRootNodes] of Object.entries(rawSlice.roots)) {
        if (isSafeObjectKey(rootKey) && Array.isArray(rawRootNodes)) {
          rootsOut[rootKey] = sanitizeNodeList(rawRootNodes);
        }
      }
      if (Object.keys(rootsOut).length > 0) sanitizedRoots = rootsOut;
    }
    const readEdge = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) ? v : 0;
    return {
      content: nodes,
      openEnd: readEdge(rawSlice.openEnd),
      openStart: readEdge(rawSlice.openStart),
      ...(isPlainRecord(rawSlice.records)
        ? { records: cloneValue(rawSlice.records) }
        : {}),
      ...(sanitizedRoots ? { roots: sanitizedRoots } : {}),
    };
  } catch {
    return null;
  }
}
