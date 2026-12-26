import {
  assertSafeObjectKey,
  cloneValue,
  getOwn,
  hasSameLeafMarks,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
  sameValue,
} from './clone';
import { asObject, isNumber, isObj, isString } from './plugin-utils';
import { countWork } from './ports';
import { type CompiledSchema, findElement } from './schema';
import { normalizeMappedRoot as normalizeSelectionRoot } from './step-mapping';
import { getNodeAtDoc } from './steps';
import type { RecordCollectionRef, Transaction } from './tx-types';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from './types';

export { EMPTY_META, visitAllRootRefs } from './commit-pipeline';

let splitIdSeq = 0;

export const setContentRootsCache =
  /*#__PURE__*/
  new WeakMap<DocumentValue, WeakMap<CompiledSchema, ReadonlySet<string>>>();

function allocateSplitId(): string {
  countWork('id.generatorDraw');
  splitIdSeq += 1;
  return `el_${globalThis.crypto?.randomUUID?.().slice(-12) ?? Math.random().toString(36).slice(2, 10)}_${splitIdSeq.toString(36)}`;
}

export function dedupeNodeSelectionPaths(paths: readonly Path[]): Path[] {
  const sorted = paths
    .filter((p): p is Path => Array.isArray(p) && p.length > 0)
    .map((p) => p.slice())
    .sort(pathCompare);
  const out: Path[] = [];
  for (const p of sorted) {
    const prev = out.at(-1);
    if (!prev || !pathStartsWith(p, prev)) out.push(p);
  }
  return out;
}

export function normalizeSelectionInput(
  selection: Selection | null
): Selection | null {
  if (!selection) return null;
  let cl = cloneValue(selection) as unknown as Record<string, unknown>;
  if (!isString(cl.kind)) {
    if (
      Array.isArray(cl.path) &&
      isNumber(cl.offset) &&
      !cl.anchor &&
      !cl.focus
    ) {
      const a = { offset: cl.offset, path: cl.path as Path };
      cl = {
        anchor: a,
        focus: { ...a, path: a.path.slice() },
        kind: 'text',
        root: cl.root,
      };
    } else if (
      cl.anchor &&
      cl.focus &&
      (cl.type === undefined || cl.type === 'text')
    ) {
      delete cl.type;
      cl.kind = 'text';
    }
  }
  if (cl.kind === 'text') {
    const a = cl.anchor as Record<string, unknown> | undefined;
    const f = cl.focus as Record<string, unknown> | undefined;
    const nr =
      normalizeSelectionRoot(cl.root) ??
      normalizeSelectionRoot(a?.root) ??
      normalizeSelectionRoot(f?.root);
    for (const pt of [cl, a, f]) {
      if (!pt) continue;
      if (nr) pt.root = nr;
      else delete pt.root;
    }
  } else if (cl.root === 'main' || cl.root === '') {
    delete cl.root;
  }
  return cl as unknown as Selection;
}

export const resolveCollectionKey = (c: RecordCollectionRef): string =>
  isString(c) ? c : String(c?.key ?? c?.name ?? '');

export function copyOwnSafeProps(
  source: object,
  excludeKey: string
): Record<string, unknown> {
  const rec = source as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(rec)) {
    if (k !== excludeKey && isSafeObjectKey(k)) out[k] = cloneValue(rec[k]);
  }
  return out;
}

export function readRootSafe(
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  name: string
): readonly Descendant[] | undefined {
  assertSafeObjectKey(name, 'root name');
  return getOwn(roots, name);
}

export function readRecordSafe(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined,
  collection: string,
  id: string
): unknown {
  assertSafeObjectKey(collection, 'record collection');
  return getOwn(getOwn(records, collection), id);
}

export function diffObjectPatch(
  current: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
  keyLabel: string,
  allowKey?: (key: string, value: unknown) => boolean
) {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const k of Object.keys(patch)) {
    if (allowKey && !allowKey(k, patch[k])) continue;
    assertSafeObjectKey(k, keyLabel);
    prev[k] = cloneValue(getOwn(current, k));
    next[k] = cloneValue(patch[k]);
    hasChanges = true;
  }
  return { hasChanges, next, prev };
}

export function buildSplitBlockProps(
  node: ElementNode | null,
  props?: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const bp = node ? copyOwnSafeProps(node, 'children') : {};
  if (node?.listType) {
    delete bp.listStart;
    delete bp.listRestart;
  }
  if (isString(bp.id) && (!props || !Object.hasOwn(props, 'id'))) {
    bp.id = allocateSplitId();
  }
  if (props) Object.assign(bp, cloneValue(props));
  return bp;
}

export const extractLeafMarks = (source: Readonly<Record<string, unknown>>) => {
  const marks: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (k !== 'text' && v != null && v !== false) marks[k] = v;
  }
  return marks;
};

export function insertTextLeaf(
  tx: Pick<
    Transaction,
    | 'getValue'
    | 'insertNodes'
    | 'insertText'
    | 'schema'
    | 'setLeafMarks'
    | 'splitLeaf'
  >,
  pt: Point,
  text: string,
  marks: Readonly<Record<string, unknown>> | null,
  root?: string
) {
  const getNode = (p: Path) => getNodeAtDoc(tx.getValue(), p, root);
  const leaf = getNode(pt.path);
  if (!isTextNode(leaf)) return null;
  const off = Math.max(0, Math.min(pt.offset, leaf.text.length));
  const atEnd = leaf.text.length > 0 && off === leaf.text.length;
  const [parent, idx] = parentAndIndex(pt.path);
  const nonInc = (k: string) =>
    tx.schema?.property?.({ key: k, placement: 'text' })?.lifecycle
      ?.inclusive === false;
  const insert = (at: number, node: Record<string, unknown>) => {
    tx.insertNodes(parent, at, [node as Descendant], root);
    return {
      keepMarks: null,
      point: { offset: text.length, path: [...parent, at] },
    };
  };
  if (marks !== null) {
    const nm = extractLeafMarks(marks);
    const node = { ...nm, text };
    const same = hasSameLeafMarks(leaf, node);
    if (!leaf.text || same) {
      if (!same) {
        const patch: Record<string, unknown> = { ...nm };
        for (const k in leaf) {
          if (k !== 'text' && !Object.hasOwn(nm, k)) patch[k] = undefined;
        }
        tx.setLeafMarks(pt.path, patch, root);
      }
      const at = leaf.text ? off : 0;
      tx.insertText(pt.path, at, text, root);
      return {
        keepMarks: atEnd && Object.keys(nm).some(nonInc) ? nm : null,
        point: { offset: at + text.length, path: pt.path },
      };
    }
    if (off > 0 && off < leaf.text.length) tx.splitLeaf(pt.path, off, root);
    return insert(idx + Number(off > 0), node);
  }
  if (atEnd && tx.schema) {
    const nextPath = [...parent, idx + 1];
    const nextSib = getNode(nextPath);
    const kept: Record<string, unknown> = {};
    let dropped = false;
    for (const [k, v] of Object.entries(extractLeafMarks(leaf))) {
      if (nonInc(k) && !(isTextNode(nextSib) && sameValue(nextSib[k], v))) {
        dropped = true;
      } else kept[k] = v;
    }
    if (dropped) {
      const target = { ...kept, text };
      if (!nextSib || !hasSameLeafMarks(target, nextSib)) {
        return insert(idx + 1, target);
      }
      tx.insertText(nextPath, 0, text, root);
      return {
        keepMarks: null,
        point: { offset: text.length, path: nextPath },
      };
    }
  }
  tx.insertText(pt.path, off, text, root);
  return {
    keepMarks: null,
    point: { offset: off + text.length, path: pt.path },
  };
}

export const optRoot = (root?: string): { readonly root?: string } =>
  root !== undefined ? { root } : {};
export const parentAndIndex = (path: Path): readonly [Path, number] => [
  path.slice(0, -1),
  path.at(-1) ?? 0,
];

export function reserveRootKey(
  used: Set<string>,
  prefix: string,
  firstSuffix = 2,
  reserved?: Set<string>
): string {
  let s = firstSuffix;
  let k = `${prefix}:${s}`;
  while (used.has(k) || reserved?.has(k)) {
    s += 1;
    k = `${prefix}:${s}`;
  }
  used.add(k);
  return k;
}

export function isUnknownPreserveSchema(schema: CompiledSchema): boolean {
  const rec = schema as Readonly<Record<string, unknown>>;
  return (
    rec.unknown === 'preserve' ||
    rec.unknownPolicy === 'preserve' ||
    asObject(rec.schemaConfig ?? rec.config)?.unknown === 'preserve'
  );
}

export const findLockedUnknownChildRootNode = (
  nodes: readonly Descendant[],
  schema: CompiledSchema
): ElementNode | null =>
  findElement(nodes, (node) => {
    const cr = node.childRoots;
    return isObj(cr) &&
      !Array.isArray(cr) &&
      Object.keys(cr).length &&
      !schema.element(node.type)
      ? node
      : null;
  });

export function diffRecordMaps<V>(
  prev: Readonly<Record<string, V>> | undefined,
  next: Readonly<Record<string, V>> | undefined,
  onDelete: (key: string) => void,
  onSet: (key: string, value: V) => void
): void {
  const p = prev ?? {};
  const n = next ?? {};
  for (const k of Object.keys(p)) if (!Object.hasOwn(n, k)) onDelete(k);
  for (const k of Object.keys(n)) {
    if (!Object.hasOwn(p, k) || !sameValue(p[k], n[k])) onSet(k, n[k]);
  }
}

export function collectRecordPatch(
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  skip?: (k: string) => boolean
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  diffRecordMaps(
    prev,
    next,
    (k) => {
      if (!skip?.(k)) patch[k] = undefined;
    },
    (k, v) => {
      if (!skip?.(k)) patch[k] = v;
    }
  );
  return Object.keys(patch).length ? patch : null;
}
