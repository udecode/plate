import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
  sameValue,
} from './clone';
import { isObj, isNumber, isString } from './plugin-utils';
import { countWork } from './ports';
import { compileSchema, type CompiledSchema } from './schema';
import type { RecordCollectionRef, RootVisitor } from './tx-types';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  isElementNode,
} from './types';

export const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});

export const DEFAULT_TX_SCHEMA: CompiledSchema = compileSchema([]);

export const STRUCTURAL_KEYS = new Set(['children', 'text', 'type']);

let splitPersistedIdCounter = 0;

const SPLIT_ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';

export const setContentRootsCache = new WeakMap<
  DocumentValue,
  WeakMap<CompiledSchema, ReadonlySet<string>>
>();

function allocateSplitId(_prevId?: string): string {
  countWork('id.generatorDraw');
  splitPersistedIdCounter += 1;
  let nonce = '';
  if (
    globalThis.crypto !== undefined &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      nonce += SPLIT_ID_ALPHABET[byte & 63];
    }
  } else {
    nonce = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
  }
  return `el_${nonce}_${splitPersistedIdCounter.toString(36)}`;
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

export const TABLE_CELL_NODE_TYPES =
  /*#__PURE__*/
  new Set([
    'table-cell',
    'tableCell',
    'tableHeader',
    'tableHeaderCell',
    'td',
    'th',
  ]);

function normalizeSelectionRoot(root: unknown): string | undefined {
  return isString(root) && root.length > 0 && root !== 'main'
    ? root
    : undefined;
}

export function normalizeSelectionInput(
  selection: Selection | null
): Selection | null {
  if (!selection) return null;
  const cloned = cloneValue(selection) as unknown as Record<string, unknown>;
  if (
    !isString(cloned.kind) &&
    Array.isArray(cloned.path) &&
    isNumber(cloned.offset) &&
    !cloned.anchor &&
    !cloned.focus
  ) {
    const normRoot = normalizeSelectionRoot(cloned.root);
    const rootProp = normRoot ? { root: normRoot } : {};
    const anchorPt: Point = {
      offset: cloned.offset,
      path: cloned.path as Path,
      ...rootProp,
    };
    const focusPt: Point = {
      offset: cloned.offset,
      path: (cloned.path as Path).slice(),
      ...rootProp,
    };
    return {
      anchor: anchorPt,
      focus: focusPt,
      kind: 'text',
      ...rootProp,
    };
  }
  if (
    !isString(cloned.kind) &&
    cloned.anchor &&
    cloned.focus &&
    (cloned.type === undefined || cloned.type === 'text')
  ) {
    delete cloned.type;
    cloned.kind = 'text';
  }
  if (cloned.kind === 'text') {
    const anchorRec = cloned.anchor as Record<string, unknown> | undefined;
    const focusRec = cloned.focus as Record<string, unknown> | undefined;
    const normRoot =
      normalizeSelectionRoot(cloned.root) ??
      normalizeSelectionRoot(anchorRec?.root) ??
      normalizeSelectionRoot(focusRec?.root);
    if (normRoot) {
      cloned.root = normRoot;
      if (anchorRec) anchorRec.root = normRoot;
      if (focusRec) focusRec.root = normRoot;
    } else {
      delete cloned.root;
      if (anchorRec) delete anchorRec.root;
      if (focusRec) delete focusRec.root;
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
  return roots && Object.hasOwn(roots, name) ? roots[name] : undefined;
}

export function readRecordSafe(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined,
  collection: string,
  id: string
): unknown {
  assertSafeObjectKey(collection, 'record collection');
  if (!records || !Object.hasOwn(records, collection)) return undefined;
  const col = records[collection];
  return col && Object.hasOwn(col, id) ? col[id] : undefined;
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
    prev[k] = Object.hasOwn(current, k) ? cloneValue(current[k]) : undefined;
    next[k] = patch[k] === undefined ? undefined : cloneValue(patch[k]);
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
    blockProps.id = allocateSplitId(blockProps.id);
  }
  if (props) Object.assign(blockProps, cloneValue(props));
  return blockProps;
}

export const extractLeafMarks = (source: Readonly<Record<string, unknown>>) => {
  const marks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key !== 'text' && value !== undefined && value !== false) {
      marks[key] = value;
    }
  }
  return marks;
};

export const optRoot = (root?: string): { readonly root?: string } =>
  root !== undefined ? { root } : {};

export const parentAndIndex = (path: Path): readonly [Path, number] => [
  path.slice(0, -1),
  path.at(-1) ?? 0,
];

export function visitRootRefs(
  nodes: readonly Descendant[],
  visit: RootVisitor,
  owner?: string
): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const refs = node.childRoots;
    if (isObj(refs)) {
      for (const [slot, ref] of Object.entries(refs)) {
        if (isString(ref) && visit(ref, node, slot, owner)) {
          return true;
        }
      }
    }
    if (node.children.length && visitRootRefs(node.children, visit, owner)) {
      return true;
    }
  }
  return false;
}

export function visitAllRootRefs(
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, unknown>> | undefined,
  visit: RootVisitor
): boolean {
  if (visitRootRefs(nodes, visit)) return true;
  if (roots) {
    for (const [name, list] of Object.entries(roots)) {
      if (Array.isArray(list) && visitRootRefs(list, visit, name)) return true;
    }
  }
  return false;
}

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

export function remapShapeIdsInRoot(items: Descendant[]): Descendant[] {
  const shapeIdMap = new Map<string, string>();
  let seq = 0;
  for (const item of items) {
    if (!isElementNode(item)) continue;
    const rawSid = (item as Readonly<Record<string, unknown>>).shapeId;
    if (isString(rawSid) && rawSid.length > 0) {
      seq += 1;
      const fresh = `${rawSid}_${Date.now().toString(36)}_${seq}_${Math.random().toString(36).slice(2, 6)}`;
      shapeIdMap.set(rawSid, fresh);
    }
  }
  if (shapeIdMap.size === 0) return items;
  return items.map((item) => {
    if (!isElementNode(item)) return item;
    let next: ElementNode = item;
    const id = isString(item.shapeId) && shapeIdMap.get(item.shapeId);
    if (id) next = { ...item, shapeId: id };
    for (const key of ['place', 'start', 'end'] as const) {
      const target = item[key];
      if (!isObj(target) || Array.isArray(target)) {
        continue;
      }
      const field = key === 'place' ? 'frame' : 'shape';
      const ref = (target as Readonly<Record<string, unknown>>)[field];
      const mapped = isString(ref) && shapeIdMap.get(ref);
      if (mapped) next = { ...next, [key]: { ...target, [field]: mapped } };
    }
    return next;
  });
}

export function isUnknownPreserveSchema(schema: CompiledSchema): boolean {
  const rec = schema as Readonly<Record<string, unknown>>;
  if (rec.unknown === 'preserve' || rec.unknownPolicy === 'preserve') {
    return true;
  }
  const cfg = rec.schemaConfig ?? rec.config;
  return Boolean(
    isObj(cfg) &&
    (cfg as Readonly<Record<string, unknown>>).unknown === 'preserve'
  );
}

export function findLockedUnknownChildRootNode(
  nodes: readonly Descendant[],
  schema: CompiledSchema
): ElementNode | null {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const cr = (node as { readonly childRoots?: unknown }).childRoots;
    const hasChildRoots =
      typeof cr === 'object' &&
      cr !== null &&
      !Array.isArray(cr) &&
      Object.keys(cr).length > 0;
    if (hasChildRoots && schema.element(node.type) === undefined) {
      return node;
    }
    if (node.children.length > 0) {
      const nested = findLockedUnknownChildRootNode(node.children, schema);
      if (nested) return nested;
    }
  }
  return null;
}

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
