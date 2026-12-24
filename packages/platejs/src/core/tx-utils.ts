import {
  getOwn,
  assertSafeObjectKey,
  cloneValue,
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

export { EMPTY_META } from './commit-pipeline';

let splitPersistedIdCounter = 0;

export const setContentRootsCache =
  /*#__PURE__*/
  new WeakMap<DocumentValue, WeakMap<CompiledSchema, ReadonlySet<string>>>();

function allocateSplitId(): string {
  countWork('id.generatorDraw');
  splitPersistedIdCounter += 1;
  return `el_${globalThis.crypto?.randomUUID?.().slice(-12) ?? Math.random().toString(36).slice(2, 10)}_${splitPersistedIdCounter.toString(36)}`;
}

export function dedupeNodeSelectionPaths(paths: readonly Path[]): Path[] {
  const sorted = paths
    .filter((p): p is Path => Array.isArray(p) && p.length > 0)
    .map((p) => p.slice())
    .sort(pathCompare);
  const deduped: Path[] = [];
  for (const p of sorted) {
    const prev = deduped.at(-1);
    if (prev && pathStartsWith(p, prev)) continue;
    deduped.push(p);
  }
  return deduped;
}

export function normalizeSelectionInput(
  selection: Selection | null
): Selection | null {
  if (!selection) return null;
  let cloned = cloneValue(selection) as unknown as Record<string, unknown>;
  if (!isString(cloned.kind)) {
    if (
      Array.isArray(cloned.path) &&
      isNumber(cloned.offset) &&
      !cloned.anchor &&
      !cloned.focus
    ) {
      const anchor = { offset: cloned.offset, path: cloned.path as Path };
      cloned = {
        anchor,
        focus: { ...anchor, path: anchor.path.slice() },
        kind: 'text',
        root: cloned.root,
      };
    } else if (
      cloned.anchor &&
      cloned.focus &&
      (cloned.type === undefined || cloned.type === 'text')
    ) {
      delete cloned.type;
      cloned.kind = 'text';
    }
  }
  if (cloned.kind === 'text') {
    const a = cloned.anchor as Record<string, unknown> | undefined;
    const f = cloned.focus as Record<string, unknown> | undefined;
    const normRoot =
      normalizeSelectionRoot(cloned.root) ??
      normalizeSelectionRoot(a?.root) ??
      normalizeSelectionRoot(f?.root);
    for (const pt of [cloned, a, f]) {
      if (!pt) continue;
      if (normRoot) pt.root = normRoot;
      else delete pt.root;
    }
  } else if (cloned.root === 'main' || cloned.root === '') {
    delete cloned.root;
  }
  return cloned as unknown as Selection;
}

export function resolveCollectionKey(collection: RecordCollectionRef): string {
  return isString(collection)
    ? collection
    : String(collection?.key ?? collection?.name ?? '');
}

export function copyOwnSafeProps(
  source: object,
  excludeKey: string
): Record<string, unknown> {
  const rec = source as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(rec)) {
    if (k !== excludeKey && isSafeObjectKey(k)) {
      out[k] = cloneValue(rec[k]);
    }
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
): {
  readonly hasChanges: boolean;
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} {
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
  const blockProps = node ? copyOwnSafeProps(node, 'children') : {};
  if (node?.listType) {
    delete blockProps.listStart;
    delete blockProps.listRestart;
  }
  if (isString(blockProps.id) && (!props || !Object.hasOwn(props, 'id'))) {
    blockProps.id = allocateSplitId();
  }
  if (props) Object.assign(blockProps, cloneValue(props));
  return blockProps;
}

export const extractLeafMarks = (source: Readonly<Record<string, unknown>>) => {
  const marks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key !== 'text' && value != null && value !== false) {
      marks[key] = value;
    }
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
    const nextMarks = extractLeafMarks(marks);
    const node = { ...nextMarks, text };
    const same = hasSameLeafMarks(leaf, node);
    if (!leaf.text || same) {
      if (!same) {
        const patch: Record<string, unknown> = { ...nextMarks };
        for (const k in leaf) {
          if (k !== 'text' && !Object.hasOwn(nextMarks, k)) {
            patch[k] = undefined;
          }
        }
        tx.setLeafMarks(pt.path, patch, root);
      }
      const at = leaf.text ? off : 0;
      tx.insertText(pt.path, at, text, root);
      return {
        keepMarks:
          atEnd && Object.keys(nextMarks).some(nonInc) ? nextMarks : null,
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

export { visitAllRootRefs, visitRootRefs } from './commit-pipeline';

export function reserveRootKey(
  used: Set<string>,
  prefix: string,
  firstSuffix = 2,
  reserved?: Set<string>
): string {
  let suffix = firstSuffix;
  let key = `${prefix}:${suffix}`;
  while (used.has(key) || reserved?.has(key)) {
    suffix += 1;
    key = `${prefix}:${suffix}`;
  }
  used.add(key);
  return key;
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
  for (const k of Object.keys(p)) {
    if (!Object.hasOwn(n, k)) onDelete(k);
  }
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
