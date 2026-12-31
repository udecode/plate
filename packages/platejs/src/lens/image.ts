import { type DocumentJSON, isElementNode, type NodeJSON } from '../core';
import { sameJson } from '../core/json';
import type { EditorLens } from './types';

type Rows = readonly NodeJSON[];
type Sources = Array<number | undefined>;

/** The top-level blocks of a root, or undefined when the document does not have it. */
export const rowsOf = (doc: DocumentJSON, root: string): Rows | undefined =>
  root === 'main'
    ? doc.children
    : doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : undefined;

const withRows = (doc: DocumentJSON, root: string, rows: Rows): DocumentJSON =>
  root === 'main'
    ? { ...doc, children: rows }
    : { ...doc, roots: { ...doc.roots, [root]: rows } };

/** The blocks of one root, stored and shown, and which stored block each shown one comes from. */
export interface RootImage {
  readonly shown: Rows;
  /** The stored index behind each shown block, or undefined when that is not certain. */
  readonly sources: Readonly<Sources>;
  /** All blocks of the root, or the children of the hoisted one. */
  readonly stored: Rows;
  /** The one shown block of each stored index that has exactly one. */
  readonly views: ReadonlyMap<number, NodeJSON>;
}

/** A document next to what a lens shows of it. */
export interface LensImage {
  readonly lens: EditorLens;
  readonly prepared: unknown;
  readonly raw: DocumentJSON;
  readonly roots: Map<string, RootImage>;
  readonly value: DocumentJSON;
}

/** Projects a document through a lens and keeps both sides, to compare them block by block. */
export const lensImageOf = (
  lens: EditorLens,
  raw: DocumentJSON
): LensImage => ({
  lens,
  prepared: lens.definition.prepare?.(raw),
  raw,
  roots: new Map(),
  value: lens.projectValue(raw),
});

/** The index of each key that occurs once. A repeated key names no block. */
function indexOnce<K>(
  rows: Rows,
  keyOf: (node: NodeJSON) => K | undefined
): ReadonlyMap<K, number | undefined> {
  const out = new Map<K, number | undefined>();
  for (const [index, node] of rows.entries()) {
    const key = keyOf(node);
    if (key !== undefined) out.set(key, out.has(key) ? undefined : index);
  }
  return out;
}

const idOf = ({ id }: NodeJSON): string | undefined =>
  typeof id === 'string' ? id : undefined;

/** Letters only, so that a mask for numbers cannot match a probe id. */
function lettersOf(serial: number): string {
  let out = '';
  for (let rest = serial; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    out = String.fromCodePoint(97 + ((rest - 1) % 26)) + out;
  }
  return out;
}

function idsIn(...docs: readonly DocumentJSON[]): ReadonlySet<string> {
  const ids = new Set<string>();
  const collect = (node: NodeJSON) => {
    if (typeof node.id === 'string') ids.add(node.id);
    node.children?.forEach(collect);
  };
  for (const { children, roots = {} } of docs) {
    for (const rows of [children, ...Object.values(roots)]) {
      rows.forEach(collect);
    }
  }
  return ids;
}

/**
 * Finds the stored block behind each shown one. A stored id or the node itself names most of them. A block without an
 * id that the lens rebuilt is found by projecting the document again with marks on it: symbols first, which spreading
 * copies, then ids for a lens that copies string keys only. A probe counts only when it leaves the projection as it was.
 */
function sourcesOf(
  { lens, raw, value }: LensImage,
  root: string,
  stored: Rows,
  shown: Rows,
  parent: number | undefined
): Sources {
  const byId = indexOnce(stored, idOf);
  let byNode: ReadonlyMap<NodeJSON, number | undefined> | undefined;
  const sources: Sources = shown.map((node) => {
    const id = idOf(node);
    if (id !== undefined) return byId.get(id);
    byNode ??= indexOnce(stored, (each) => each);
    return byNode.get(node);
  });
  const isDone = () =>
    shown.every(
      (node, i) => idOf(node) !== undefined || sources[i] !== undefined
    );
  if (isDone()) return sources;

  const project = (marked: Rows): DocumentJSON | null => {
    const rows =
      parent === undefined
        ? marked
        : (rowsOf(raw, root) ?? []).map((node, i) =>
            i === parent && isElementNode(node)
              ? { ...node, children: marked }
              : node
          );
    try {
      return lens.projectValue(withRows(raw, root, rows));
    } catch {
      return null;
    }
  };

  const origin = Symbol('lens.origin');
  const bySymbol = project(stored.map((node, i) => ({ ...node, [origin]: i })));
  if (bySymbol && sameJson(bySymbol, value)) {
    for (const [i, node] of (rowsOf(bySymbol, root) ?? []).entries()) {
      const at: unknown = Reflect.get(node, origin);
      if (typeof at === 'number') sources[i] ??= at;
    }
  }
  if (isDone()) return sources;

  const used = idsIn(raw, value);
  const tokens = new Map<string, number>();
  let serial = 0;
  const byToken = project(
    stored.map((node, i) => {
      if (!isElementNode(node) || idOf(node) !== undefined) return node;
      let id: string;
      do {
        serial += 1;
        id = `plateorigin${lettersOf(serial)}`;
      } while (used.has(id));
      tokens.set(id, i);
      return { ...node, id };
    })
  );
  if (!byToken) return sources;
  const found: Sources = [];
  const restored = (rowsOf(byToken, root) ?? []).map((node, i): NodeJSON => {
    const at = tokens.get(idOf(node) ?? '');
    found[i] = at;
    if (at === undefined || !isElementNode(node)) return node;
    const { id: _, ...rest } = node;
    const source = stored[at];
    return Object.hasOwn(source, 'id')
      ? { ...rest, id: source.id as string | undefined }
      : rest;
  });
  if (sameJson(withRows(byToken, root, restored), value)) {
    for (const [i, at] of found.entries()) sources[i] ??= at;
  }
  return sources;
}

/** The index of the block whose children a lens shows in place of the root, or undefined without one. */
export const hoistedIndex = (
  { blockParent }: EditorLens,
  root: string,
  rows: Rows
): number | undefined => (root === 'main' ? blockParent?.(rows) : undefined);

/** One root of an image. Each root is worked out once. */
export function rootImageOf(image: LensImage, root: string): RootImage {
  const known = image.roots.get(root);
  if (known) return known;
  const rows = rowsOf(image.raw, root) ?? [];
  const parent = hoistedIndex(image.lens, root, rows);
  const stored = parent === undefined ? rows : (rows[parent]?.children ?? []);
  const shown = rowsOf(image.value, root) ?? [];
  const sources = sourcesOf(image, root, stored, shown, parent);
  const views = new Map<number, NodeJSON>();
  const repeated = new Set<number>();
  for (const [i, at] of sources.entries()) {
    if (at === undefined) continue;
    if (views.has(at)) repeated.add(at);
    views.set(at, shown[i]);
  }
  for (const at of repeated) views.delete(at);
  const out: RootImage = {
    shown,
    sources: sources.map((at) =>
      at === undefined || repeated.has(at) ? undefined : at
    ),
    stored,
    views,
  };
  image.roots.set(root, out);
  return out;
}
