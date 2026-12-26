import {
  type ChunkedList,
  chunkedGet,
  type Descendant,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  type NodeKey,
  type Path,
  readStateOf,
} from '../core';
import { getDocRootNodes } from '../core/commit-pipeline';
import { normalizeRoot } from '../core/step-validate';

export const domChunks = (
  ed: Editor,
  root?: string
): ChunkedList<Descendant> | null => {
  const s = readStateOf(ed);
  const r = normalizeRoot(root ?? s.root);
  return r === undefined ? (s.getChunks?.() ?? null) : null;
};

export const domChildren = (
  ed: Editor,
  root?: string
): readonly Descendant[] => {
  const s = readStateOf(ed);
  return getDocRootNodes(s.doc, normalizeRoot(root ?? s.root));
};

export const domBlockCount = (ed: Editor, root?: string): number => {
  const c = domChunks(ed, root);
  return c ? c.length : domChildren(ed, root).length;
};

export const domBlockAt = (
  ed: Editor,
  index: number,
  root?: string
): Descendant | null => {
  if (index < 0) return null;
  const c = domChunks(ed, root);
  return c
    ? (chunkedGet(c, index) ?? null)
    : (domChildren(ed, root)[index] ?? null);
};

export const domNodeAt = (
  ed: Editor,
  path: Path,
  root?: string
): Descendant | null => {
  const s = readStateOf(ed);
  return getNodeAtDoc(s.doc, path, normalizeRoot(root ?? s.root));
};

export const domNodeKey = (
  ed: Editor,
  target: Descendant | Path,
  root?: string
): NodeKey | null => {
  const s = readStateOf(ed);
  const node = Array.isArray(target)
    ? getNodeAtDoc(s.doc, target, normalizeRoot(root ?? s.root))
    : target;
  return node && typeof node === 'object'
    ? (s.getNodeKey?.(node) ?? null)
    : null;
};

export const collectNodeText = (n: Descendant | null | undefined): string =>
  !n
    ? ''
    : isElementNode(n)
      ? n.children.map(collectNodeText).join('')
      : n.text;

export function domLocatePath(
  ed: Editor,
  target: Descendant | NodeKey,
  root?: string
): Path | null {
  const s = readStateOf(ed);
  const nr = normalizeRoot(root ?? s.root);
  const isKey = typeof target === 'string' || typeof target === 'number';
  const wantKey = isKey ? String(target) : null;
  const wantObj =
    wantKey !== null ? (s.getLiveNodeByKey?.(wantKey) ?? null) : target;
  const match = (n: Descendant) =>
    n === wantObj ||
    (wantKey !== null &&
      ((isElementNode(n) && n.id === wantKey) ||
        s.getNodeKey?.(n) === wantKey));
  const walk = (nodes: readonly Descendant[], pre: Path): Path | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...pre, i];
      if (match(n)) return p;
      if (isElementNode(n) && n.children.length) {
        const hit = walk(n.children, p);
        if (hit) return hit;
      }
    }
    return null;
  };
  if (nr === undefined) {
    const chunks = s.getChunks?.();
    if (chunks) {
      for (let ci = 0; ci < chunks.chunks.length; ci += 1) {
        const ch = chunks.chunks[ci];
        const base = chunks.offsets[ci];
        for (let i = 0; i < ch.length; i += 1) {
          const n = ch[i];
          if (match(n)) return [base + i];
          if (isElementNode(n) && n.children.length) {
            const hit = walk(n.children, [base + i]);
            if (hit) return hit;
          }
        }
      }
      return null;
    }
  }
  return walk(getDocRootNodes(s.doc, nr), []);
}
