import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  hasSameLeafMarks,
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathIsAncestor,
  pathStartsWith,
  sameValue,
} from './clone';
import type { Editor } from './editor-types';
import type { ElementIdDraft } from './element-ids';
import {
  collectBlocks,
  collectNodeText,
  rangeText,
  extractFilterNodeTypes,
  findAncestor,
  intersectsRange,
  queryBounds,
} from './node-query';
import {
  assertEnvelopeSchema,
  readPersistedStateField,
  validateSharedStateRecords,
} from './persistence';
import {
  isObj,
  isNumber,
  isString,
  isFunction,
  asObject,
  nonEmptyString,
} from './plugin-utils';
import type { PluginHandleAccess } from './plugins';
import { countWork, HistoryReplayPort } from './ports';
import {
  applyTreePropertyDefaults,
  compileSchema,
  type CompiledSchema,
  EditorSchemaValidationError,
} from './schema';
import {
  gridPaths,
  selectedCells,
  TABLE_BOUNDARY_TYPES,
  TABLE_ROW_TYPES,
} from './selected-cells';
import {
  explicitRootOf,
  resolveSelectionRoot,
  trySelectionRoot,
} from './selection-root';
import { allocateElementId } from './session';
import { mapPath } from './step-mapping';
import { normalizeRoot } from './step-validate';
import {
  applyStep,
  getNodeAtDoc,
  mapSelection,
  type StepNodeObserver,
} from './steps';
import {
  commonPathLength,
  createTxDeleteHelpers,
  findInListDir,
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
  orderRangePoints,
} from './tx-delete';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Point,
  Selection,
  Step,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';
import { recordViewPlacement } from './view-carets';

const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const DEFAULT_TX_SCHEMA: CompiledSchema = compileSchema([]);
const STRUCTURAL_KEYS = new Set(['children', 'text', 'type']);
let splitPersistedIdCounter = 0;
const SPLIT_ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';
const setContentRootsCache = new WeakMap<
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

function normalizeSelectionInput(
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

type ResolveTxHandle<T> = T extends { readonly handle: infer H }
  ? ResolveTxHandle<H>
  : T extends { readonly base: infer B }
    ? ResolveTxHandle<B>
    : T;

type ExtractTxPluginAccess<THandle> =
  ResolveTxHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => PluginHandleAccess<any, infer TCommands, infer TApi, any>;
  }
    ? ([TCommands[keyof TCommands]] extends [never]
        ? any
        : TCommands & { readonly [command: string]: (...args: any[]) => any }) &
        ([TApi[keyof TApi]] extends [never]
          ? any
          : TApi & { readonly [method: string]: (...args: any[]) => any })
    : any;

type ExtractTxPluginNode<T> =
  ResolveTxHandle<T> extends { readonly __nodeType?: infer N }
    ? N extends Descendant
      ? N
      : Descendant
    : Descendant;

type RecordCollectionRef =
  | string
  | { readonly key?: string; readonly name?: string };

function resolveCollectionKey(collection: RecordCollectionRef): string {
  return isString(collection)
    ? collection
    : String(collection?.key ?? collection?.name ?? '');
}

type NodeLocation =
  | Descendant
  | import('./types').NodeKey
  | Path
  | Point
  | Selection
  | string
  | null
  | undefined;

type TxPathOpts = { readonly at?: Path; readonly root?: string };

interface TxNodeQueryOptions<TNode extends Descendant = Descendant> {
  readonly at?: NodeLocation;
  readonly match?: (node: TNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: string;
  readonly [key: string]: unknown;
}

interface TxNodesHelper {
  readonly above: {
    <P extends { readonly key: string }>(
      options: TxNodeQueryOptions & { readonly type: P }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (options?: TxNodeQueryOptions): readonly [ElementNode, Path] | undefined;
  };
  readonly block: (
    options?: TxNodeQueryOptions<ElementNode>
  ) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (
    options?: TxNodeQueryOptions<ElementNode>
  ) => Array<readonly [ElementNode, Path]>;
  readonly byId: (
    id: string,
    root?: string
  ) =>
    | {
        readonly key: import('./types').NodeKey;
        readonly node: ElementNode;
        readonly path: Path;
        readonly root?: string;
      }
    | undefined;
  readonly entries: {
    <T extends Descendant>(
      options: TxNodeQueryOptions & {
        readonly match: (node: Descendant, path: Path) => node is T;
      }
    ): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(
      options: TxNodeQueryOptions & { readonly type: P }
    ): IterableIterator<readonly [ExtractTxPluginNode<P>, Path]>;
    (options?: TxNodeQueryOptions): IterableIterator<readonly [any, Path]>;
  };
  readonly find: (options?: {
    readonly at?: NodeLocation;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly reverse?: boolean;
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => readonly [Descendant, Path] | undefined;
  readonly get: {
    <P extends { readonly key: string }>(
      at: NodeLocation,
      opts: { readonly type: P; readonly [key: string]: unknown }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (
      at?: NodeLocation,
      opts?: string | Record<string, unknown>
    ): readonly [Descendant, Path] | undefined;
  };
  readonly insert: (...args: any[]) => any;
  readonly merge: (options?: {
    readonly at?: Path;
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => void;
  readonly move: (...args: any[]) => any;
  readonly remove: (...args: any[]) => any;
  readonly replace: (...args: any[]) => any;
  readonly replaceChildren: (
    nodes: readonly Descendant[],
    options?: {
      readonly at?: NodeLocation;
      readonly count?: number;
      readonly index?: number;
      readonly preserveKeys?: boolean;
      readonly root?: string;
    }
  ) => void;
  readonly set: (...args: any[]) => any;
  readonly some: (options?: TxNodeQueryOptions) => boolean;
  readonly split: (...args: any[]) => any;
  readonly toArray: (
    options?: Record<string, unknown>
  ) => Array<readonly [Descendant, Path]>;
  readonly unset: (...args: any[]) => any;
  readonly unwrap: (...args: any[]) => any;
  readonly wrap: (...args: any[]) => any;
}

interface TxBlocksHelper {
  readonly duplicate: (opts?: {
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }) => Path | false;
  readonly insert: (
    nodes: Descendant | readonly Descendant[],
    opts?: {
      readonly after?: Path | NodeKey | string;
      readonly at?: Path | Point | Selection | NodeKey | string;
      readonly before?: Path | NodeKey | string;
      readonly replaceEmpty?: boolean;
      readonly root?: string;
      readonly select?: boolean;
      readonly [key: string]: unknown;
    }
  ) => Path | false;
  readonly reset: (opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }) => boolean;
  readonly set: (
    props: Readonly<Record<string, unknown>>,
    opts?: {
      readonly at?: Path | Point | Selection | NodeKey | string;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
    }
  ) => boolean;
  readonly [key: string]: unknown;
}

interface TxHistoryHelper {
  readonly isolate: () => void;
  readonly merge: () => void;
  readonly newBatch: () => void;
  readonly restore: (snapshot: unknown) => boolean;
  readonly skip: () => void;
  readonly withoutMerging: (fn: () => void) => void;
  readonly withoutSaving: (fn: () => void) => void;
  readonly [key: string]: unknown;
}

/** Mutable step-recording handle passed to editor.tx callbacks. */
export interface Transaction {
  readonly anchor: any;
  readonly authored: any;
  readonly blocks: TxBlocksHelper;
  readonly break: any;
  readonly children: (root?: string) => readonly Descendant[];
  readonly command: any;
  readonly createRoot: (name: string, children?: readonly Descendant[]) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly dom: any;
  readonly effects: {
    readonly emit: (type: unknown, value: unknown) => void;
  };
  readonly getField: <T>(field: { readonly initial: () => T }) => T;
  readonly getValue: () => DocumentValue;
  readonly history: TxHistoryHelper;
  readonly insertNode: (path: Path, node: Descendant, root?: string) => void;
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => void;
  readonly insertText: (
    path: Path,
    offset: number,
    text: string,
    root?: string
  ) => void;
  readonly joinNodes: (path: Path, root?: string) => void;
  readonly key: (...args: any[]) => any;
  readonly marks: any;
  readonly moveNode: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => void;
  readonly nodes: TxNodesHelper;
  readonly plugin: <
    THandle extends {
      readonly handle?: { readonly key: string };
      readonly key?: string;
    },
  >(
    handle: THandle
  ) => ExtractTxPluginAccess<THandle>;
  readonly plugins: any;
  readonly points: any;
  readonly pushStep: (step: Step) => void;
  readonly ranges: any;
  readonly records: {
    readonly delete: (collection: RecordCollectionRef, id: string) => void;
    readonly drop: (collection: RecordCollectionRef, id: string) => void;
    readonly entries: (
      collection: RecordCollectionRef
    ) => ReadonlyArray<readonly [string, any]>;
    readonly get: (collection: RecordCollectionRef, id?: string) => any;
    readonly has: (collection: RecordCollectionRef, id: string) => boolean;
    readonly patch: (
      collection: RecordCollectionRef,
      id: string,
      patch?: Record<string, unknown>
    ) => void;
    readonly put: (
      collection: RecordCollectionRef,
      id: string,
      value?: unknown
    ) => void;
    readonly set: (
      collection: RecordCollectionRef,
      id: string,
      value?: unknown
    ) => void;
  };
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly roots: {
    readonly create: (root: string, value: any) => any;
    readonly delete: (root: string) => any;
    readonly fork: (
      root: string,
      options: Readonly<{
        readonly at: Path | Descendant | import('./types').NodeKey | string;
        readonly root?: string;
        readonly slot: string;
      }>
    ) => any;
    readonly replace: (root: string, value: any) => any;
  };
  readonly schema: import('./schema').CompiledSchema;
  readonly selection: (() =>
    | (Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    | null) & {
    readonly collapse: (...args: any[]) => any;
    readonly move: (...args: any[]) => any;
    readonly nodeMode?: () => string | null;
    readonly select: (...args: any[]) => any;
    readonly set: (...args: any[]) => any;
    readonly setNodes: (
      targets: readonly any[],
      options?: Readonly<Record<string, unknown>>
    ) => void;
  };
  readonly setField: <T>(
    field: { readonly initial: () => T },
    value: T
  ) => void;
  readonly setLeafMarks: (
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setMeta: (patch: Readonly<Record<string, unknown>>) => void;
  readonly setNodeProps: (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setRecord: (collection: string, id: string, value: unknown) => void;
  readonly setSelection: (selection: Selection | null) => void;
  readonly setStoredMarks: (
    marks: Readonly<Record<string, unknown>> | null
  ) => void;
  readonly slice: {
    readonly delete: (options?: Record<string, unknown>) => any;
    readonly get: () => import('./tree-api').ContentSlice;
    readonly replace: (slice: any, options?: Record<string, unknown>) => any;
  };
  readonly splitLeaf: (path: Path, position: number, root?: string) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly steps: readonly Step[];
  readonly table: any;
  readonly tags: {
    readonly add: (tag: string) => void;
    readonly has?: (tag: string) => boolean;
  };
  readonly text: any;
  readonly unique: {
    readonly holder: (
      property: string,
      value: unknown,
      opts?: { readonly root?: string }
    ) => Readonly<{
      key: import('./types').NodeKey;
      path: Path;
      root: string;
    }> | null;
  };
  readonly value: (() => DocumentValue) & {
    readonly get: () => DocumentValue;
    readonly repair: () => void;
    readonly replace: (
      nextChildren:
        | DocumentValue
        | readonly Descendant[]
        | {
            readonly document: DocumentValue;
            readonly schema: import('./schema').SchemaIdentity;
            readonly selection?: Selection | null;
          },
      options?: { readonly records: 'replace' }
    ) => void;
  };
  readonly view: any;
}

function copyOwnSafeProps(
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

function readRootSafe(
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  name: string
): readonly Descendant[] | undefined {
  assertSafeObjectKey(name, 'root name');
  return roots && Object.hasOwn(roots, name) ? roots[name] : undefined;
}

function readRecordSafe(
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

function diffObjectPatch(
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

function buildSplitBlockProps(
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

const extractLeafMarks = (source: Readonly<Record<string, unknown>>) => {
  const marks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key !== 'text' && value !== undefined && value !== false) {
      marks[key] = value;
    }
  }
  return marks;
};

const optRoot = (root?: string): { readonly root?: string } =>
  root !== undefined ? { root } : {};

const parentAndIndex = (path: Path): readonly [Path, number] => [
  path.slice(0, -1),
  path.at(-1) ?? 0,
];

type RootVisitor = (
  ref: string,
  node: ElementNode,
  slot: string,
  owner?: string
) => boolean | void;

function visitRootRefs(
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

function reserveRootKey(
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

function remapShapeIdsInRoot(items: Descendant[]): Descendant[] {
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

function isUnknownPreserveSchema(schema: CompiledSchema): boolean {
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

function findLockedUnknownChildRootNode(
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

function diffRecordMaps<V>(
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

export interface TransactionRunnerState {
  readonly getReconfiguration: () => readonly [unknown, unknown] | undefined;
  readonly applyStagedFields: () => void;
  readonly gcOrphanedChildRoots: () => void;
  readonly getCurSel: () => Selection | null;
  readonly getCurStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly getCurValue: () => DocumentValue;
  readonly getEffects: () => ReadonlyArray<{
    readonly type: unknown;
    readonly value: unknown;
  }>;
  readonly getHistoryFlags: () => {
    readonly merge?: boolean;
    readonly save?: boolean;
  };
  readonly getSteps: () => readonly Step[];
  readonly getTags: () => readonly string[];
  readonly hasFieldChanges: () => boolean;
  readonly isRepairRequested: () => boolean;
  readonly isValueReplace: () => boolean;
  readonly isPureReplacement: () => boolean;
  readonly repairEmptyElements: () => void;
  readonly repairInlineBoundaries: () => void;
  readonly repairRootPrefix: () => void;
  readonly seal: () => void;
  readonly txHandle: Transaction;
}

const EMPTY_TX_EFFECTS: ReadonlyArray<{
  readonly type: unknown;
  readonly value: unknown;
}> = Object.freeze([]);
const EMPTY_TX_TAGS: readonly string[] = Object.freeze([]);
const EMPTY_HISTORY_FLAGS: {
  readonly merge?: boolean;
  readonly save?: boolean;
} = Object.freeze({});

export function createTransactionHandle(params: {
  readonly beforeSel: Selection | null;
  readonly ids?: ElementIdDraft;
  readonly beforeStoredMarks: Readonly<Record<string, unknown>> | null;
  readonly beforeValue: DocumentValue;
  readonly editor?: unknown;
  readonly getNodeKey?: (node: object) => import('./types').NodeKey;
  readonly isNonEditableElement?: (type: string) => boolean;
  readonly isSuggesting?: () => boolean;
  readonly maxLength?: number;
  readonly onReplaceNode: StepNodeObserver;
  readonly projectForRead?: (value: DocumentValue) => DocumentValue;
  readonly resolvePlugin?: (handle: {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  }) => unknown;
  readonly schema?: CompiledSchema;
  readonly stateFields?: Map<object, unknown>;
}): TransactionRunnerState {
  countWork('tx.build');
  let curValue = params.beforeValue;
  let curSel = params.beforeSel;
  let curStoredMarks = params.beforeStoredMarks;
  const recordedSteps: Step[] = [];
  let stagedFields: Map<object, unknown> | null = null;
  let reconfiguration: readonly [unknown, unknown] | undefined;
  let emittedEffects: Array<{
    readonly type: unknown;
    readonly value: unknown;
  }> | null = null;
  let txTags: Set<string> | null = null;
  let removedChildRootCandidates: Set<string> | null = null;
  let saveFlag: boolean | undefined;
  let mergeFlag: boolean | undefined;
  let replacing = false;
  let valueReplaced = false;
  let replacementEnd = -1;
  let repairRequested = false;
  let sealed = false;
  const activeSchema = params.schema ?? DEFAULT_TX_SCHEMA;

  const rootSlot = (elType: string, slot: string) => {
    const declared = activeSchema.getElementContentRoots(elType);
    return declared && Object.hasOwn(declared, slot)
      ? asObject(declared[slot])
      : undefined;
  };
  const isSharedChildRootSlot = (elType: string, slot: string) =>
    rootSlot(elType, slot)?.ownership === 'shared';

  const applyCopyPropertyPolicies = (
    list: readonly Descendant[]
  ): Descendant[] =>
    list.map((node) => {
      if (!isElementNode(node)) return node;
      const copy = { ...node };
      const def = activeSchema.element(node.type) as
        | import('./schema').NodeSchema
        | undefined;
      if (def?.properties) {
        for (const [key, raw] of Object.entries(def.properties)) {
          const rec = asObject(raw);
          if (!rec || !isSafeObjectKey(key)) continue;
          const lifecycle = asObject(rec.lifecycle);
          const val = asObject(rec.value);
          const valOpts = asObject(val?.opts);
          const recOpts = asObject(rec.opts);
          const copyMode =
            rec.copy ??
            lifecycle?.copy ??
            val?.copy ??
            valOpts?.copy ??
            recOpts?.copy;
          if (copyMode !== 'drop') continue;
          const gen = isFunction(rec.generate)
            ? rec.generate
            : isFunction(val?.generate)
              ? val.generate
              : isFunction(valOpts?.generate)
                ? valOpts.generate
                : isFunction(recOpts?.generate)
                  ? recOpts.generate
                  : undefined;
          if (gen) copy[key] = gen();
          else delete copy[key];
        }
      }
      for (const key of Object.keys(node)) {
        if (
          key === 'type' ||
          key === 'children' ||
          (def?.properties && Object.hasOwn(def.properties, key))
        ) {
          continue;
        }
        if (
          activeSchema.property({ key, type: node.type, placement: 'element' })
            ?.lifecycle?.copy === 'drop'
        ) {
          delete copy[key];
        }
      }
      copy.children = applyCopyPropertyPolicies(node.children);
      return copy;
    });

  const isSetChildRootSlot = (elType: string, slot: string) =>
    asObject(rootSlot(elType, slot)?.structure)?.kind === 'set';

  const getSetContentRoots = (): ReadonlySet<string> => {
    let bySchema = setContentRootsCache.get(curValue);
    const cached = bySchema?.get(activeSchema);
    if (cached) return cached;
    const found = new Set<string>();
    visitAllRootRefs(curValue.children, curValue.roots, (ref, node, slot) => {
      if (ref && isSetChildRootSlot(node.type, slot)) found.add(ref);
    });
    if (!bySchema) {
      bySchema = new WeakMap();
      setContentRootsCache.set(curValue, bySchema);
    }
    bySchema.set(activeSchema, found);
    return found;
  };

  const isSetContentRoot = (rootName: string | undefined): boolean => {
    if (!rootName || rootName === 'main') return false;
    if (!curValue.roots || !Object.hasOwn(curValue.roots, rootName)) {
      return false;
    }
    return getSetContentRoots().has(rootName);
  };

  const collectExclusiveChildRoots = (
    nodes: readonly Descendant[],
    out: Set<string>
  ): void => {
    visitRootRefs(nodes, (ref, node, slot) => {
      if (isSafeObjectKey(ref) && !isSharedChildRootSlot(node.type, slot)) {
        out.add(ref);
      }
    });
  };

  const gcOrphanedChildRoots = (): void => {
    if (
      !removedChildRootCandidates ||
      removedChildRootCandidates.size === 0 ||
      !curValue.roots
    ) {
      return;
    }
    while (removedChildRootCandidates.size > 0 && curValue.roots) {
      const referenced = new Set<string>();
      visitAllRootRefs(
        curValue.children,
        curValue.roots,
        (ref, _node, _slot, owner) => {
          if (ref !== owner) referenced.add(ref);
        }
      );
      const toDelete: string[] = [];
      for (const candidate of [...removedChildRootCandidates]) {
        if (!Object.hasOwn(curValue.roots, candidate)) {
          removedChildRootCandidates.delete(candidate);
          continue;
        }
        if (!referenced.has(candidate)) {
          toDelete.push(candidate);
        }
      }
      if (toDelete.length === 0) break;
      for (const rootName of toDelete) {
        const prevNodes = readRootSafe(curValue.roots, rootName);
        if (prevNodes) {
          collectExclusiveChildRoots(prevNodes, removedChildRootCandidates);
        }
        removedChildRootCandidates.delete(rootName);
        deleteRoot(rootName);
      }
    }
  };

  const assertOpen = () => {
    if (sealed) {
      throw new Error('Transaction handle cannot be used after commit');
    }
  };

  const getNode = (path: Path, root?: string): Descendant | null =>
    getNodeAtDoc(curValue, path, normalizeRoot(root));

  const getRootChildren = (root?: string): readonly Descendant[] => {
    const norm = normalizeRoot(root);
    if (norm === undefined) return curValue.children;
    return isSafeObjectKey(norm) &&
      curValue.roots &&
      Object.hasOwn(curValue.roots, norm)
      ? curValue.roots[norm]
      : [];
  };
  const childrenAt = (path: Path, root?: string): readonly Descendant[] => {
    if (!path.length) return getRootChildren(root);
    const n = getNode(path, root);
    return isElementNode(n) ? n.children : [];
  };
  const getDefaultBlockType = () =>
    activeSchema.nodes.has('paragraph') || !activeSchema.nodes.has('p')
      ? 'paragraph'
      : 'p';

  const readPointRoot = (pt: Point) => pt.root;
  const resolveRangeRoot = (
    range: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    },
    rawOptRoot?: string
  ): string | undefined | typeof INVALID_ROOT => {
    const optVal = normalizeRoot(rawOptRoot);
    const outerVal = normalizeRoot(range.root);
    const fallback = range.root !== undefined ? outerVal : optVal;
    const aRoot = readPointRoot(range.anchor);
    const fRoot = readPointRoot(range.focus);
    const effAnchor = aRoot !== undefined ? normalizeRoot(aRoot) : fallback;
    const effFocus = fRoot !== undefined ? normalizeRoot(fRoot) : fallback;
    return effAnchor !== effFocus ||
      (range.root !== undefined && effAnchor !== outerVal) ||
      (rawOptRoot !== undefined && effAnchor !== optVal)
      ? INVALID_ROOT
      : effAnchor;
  };

  const resolveTxTarget = (
    rawOptRoot?: string,
    rawAt?: unknown
  ): string | undefined | typeof INVALID_ROOT => {
    if (isRangeLike(rawAt)) return resolveRangeRoot(rawAt, rawOptRoot);
    const optVal = normalizeRoot(rawOptRoot);
    const requestedRoot = Array.isArray(rawAt)
      ? undefined
      : explicitRootOf(rawAt);
    if (requestedRoot !== undefined) {
      const atRoot = normalizeRoot(requestedRoot);
      return rawOptRoot !== undefined && optVal !== atRoot
        ? INVALID_ROOT
        : atRoot;
    }
    if (rawOptRoot !== undefined) return optVal;
    return rawAt === undefined &&
      (curSel?.kind === 'text' || curSel?.kind === 'node')
      ? normalizeRoot(curSel.root ?? undefined)
      : undefined;
  };

  const matchingTextSelection = (
    rawOptRoot: string | undefined,
    targetRoot: string | undefined
  ) =>
    curSel?.kind === 'text' &&
    (rawOptRoot === undefined || targetRoot === normalizeRoot(curSel.root))
      ? curSel
      : null;

  const findEdgeTextPoint = (
    targetPath: Path,
    isLast: boolean,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    const walkList = (list: readonly Descendant[], pre: Path): Point | null =>
      findInListDir(list, isLast, (node, i) => walkNode(node, [...pre, i]));
    const walkNode = (node: Descendant, path: Path): Point | null =>
      isTextNode(node)
        ? { offset: isLast ? node.text.length : 0, path, ...optRoot(normRoot) }
        : walkList(node.children, path);
    if (targetPath.length === 0) {
      return walkList(getRootChildren(normRoot), []);
    }
    const target = getNode(targetPath, normRoot);
    return target ? walkNode(target, targetPath) : null;
  };

  const stampElementIds = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.map((node) => {
      // A detached node retains its key when moved to another root in this transaction.
      const tracker = params.onReplaceNode;
      if (
        typeof tracker === 'object' &&
        tracker.hasNodeKey(node) &&
        !tracker.isLiveNode(node)
      ) {
        return node;
      }
      if (!isElementNode(node)) return cloneValue(node);
      const cloned = cloneValue(node) as ElementNode & Record<string, unknown>;
      const withChildren: ElementNode = {
        ...cloned,
        children: stampElementIds(cloned.children),
      };
      return activeSchema.applyNodePropertyDefaults
        ? activeSchema.applyNodePropertyDefaults(withChildren)
        : withChildren;
    });

  const findNodeAcrossRoots = (
    predicate: (
      node: Descendant,
      path: Path,
      root: string | undefined
    ) => boolean,
    explicitRoot?: string,
    mainOnly = false
  ): {
    readonly node: Descendant;
    readonly path: Path;
    readonly root?: string;
  } | null => {
    const searchTree = (
      nodes: readonly Descendant[],
      prefix: Path,
      root: string | undefined
    ): {
      readonly node: Descendant;
      readonly path: Path;
      readonly root?: string;
    } | null => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (predicate(n, p, root)) {
          return { node: n, path: p, ...optRoot(root) };
        }
        if (isElementNode(n)) {
          const found = searchTree(n.children, p, root);
          if (found) return found;
        }
      }
      return null;
    };
    if (explicitRoot !== undefined) {
      const list = readRootSafe(curValue.roots, explicitRoot);
      return list ? searchTree(list, [], explicitRoot) : null;
    }
    const inMain = searchTree(curValue.children, [], undefined);
    if (inMain || mainOnly) return inMain;
    if (curValue.roots) {
      for (const rootName of Object.keys(curValue.roots)) {
        if (!Object.hasOwn(curValue.roots, rootName)) continue;
        const list = curValue.roots[rootName];
        if (!list) continue;
        const found = searchTree(list, [], rootName);
        if (found) return found;
      }
    }
    return null;
  };

  const resolveLocationPath = (
    at: unknown,
    explicitRoot?: string
  ): { readonly path: Path; readonly root?: string } | null => {
    if (Array.isArray(at)) {
      return {
        path: at as Path,
        ...optRoot(explicitRoot),
      };
    }
    if (isString(at) || isNumber(at)) {
      const keyStr = String(at);
      return findNodeAcrossRoots(
        (n) =>
          (params.getNodeKey !== undefined &&
            String(params.getNodeKey(n)) === keyStr) ||
          (isElementNode(n) && n.id === keyStr),
        explicitRoot
      );
    }
    if (at && typeof at === 'object') {
      if ('id' in at && isString(at.id) && !('children' in at)) {
        return resolveLocationPath(at.id, explicitRoot);
      }
      if ('path' in at && Array.isArray((at as { path?: unknown }).path)) {
        const pt = at as { readonly path: Path; readonly root?: string };
        const r = explicitRoot ?? pt.root;
        return { path: pt.path, ...optRoot(r) };
      }
      if ('anchor' in at && (at as { anchor?: { path?: unknown } }).anchor) {
        const sel = at as {
          readonly anchor: { readonly path: Path };
          readonly root?: string;
        };
        const r = explicitRoot ?? sel.root;
        return {
          path: sel.anchor.path,
          ...optRoot(r),
        };
      }
      if ('children' in at || 'text' in at) {
        return findNodeAcrossRoots((n) => n === at, explicitRoot);
      }
    }
    return null;
  };

  const pushStep = (step: Step) => {
    assertOpen();
    if (step.kind === 'recordOp') {
      activeSchema.validateRecord?.(step.collection, step.next);
    }
    let effectiveStep = step;
    if (activeSchema.hasPropertyDefaults) {
      if (step.kind === 'spliceChildren' && step.insert.length > 0) {
        const defaulted = applyTreePropertyDefaults(step.insert, activeSchema);
        if (defaulted !== step.insert) {
          effectiveStep = { ...step, insert: defaulted };
        }
      } else if (
        step.kind === 'rootOp' &&
        step.op === 'create' &&
        step.next &&
        step.next.length > 0
      ) {
        const defaulted = applyTreePropertyDefaults(step.next, activeSchema);
        if (defaulted !== step.next) {
          effectiveStep = { ...step, next: defaulted };
        }
      }
    }
    if (params.ids && !replacing) {
      effectiveStep = params.ids.prepare(curValue, effectiveStep);
    }
    if (effectiveStep.kind === 'setSelection') {
      curSel = effectiveStep.next;
      if (curSel && params.editor) {
        recordViewPlacement(params.editor as Editor, curSel);
      }
    } else {
      curValue = applyStep(curValue, effectiveStep, params.onReplaceNode);
      curSel = mapSelection(curSel, effectiveStep);
    }
    recordedSteps.push(effectiveStep);
    countWork('tx.step');
  };

  const pushRootStep = (step: Record<string, unknown>, normRoot?: string) => {
    pushStep(
      (normRoot !== undefined ? { ...step, root: normRoot } : step) as Step
    );
  };

  const getSelectionRoot = (sel: Selection | null): string | undefined => {
    if (!sel || sel.kind === 'record') return undefined;
    const explicit = explicitRootOf(sel);
    if (explicit !== undefined) return normalizeRoot(explicit);
    if (sel.kind === 'text') {
      return normalizeRoot(resolveSelectionRoot(sel));
    }
    return undefined;
  };

  const getSelectionMember = (sel: Selection | null): number | null => {
    if (!sel) return null;
    if (sel.kind === 'node') {
      const slot = sel.paths[0]?.[0];
      return slot !== undefined && sel.paths.every((p) => p[0] === slot)
        ? slot
        : null;
    }
    if (sel.kind === 'grid') {
      return sel.tablePath[0] ?? null;
    }
    if (sel.kind === 'multi-range') {
      const slot = sel.ranges[0]?.anchor.path[0];
      return slot !== undefined &&
        sel.ranges.every(
          (r) => r.anchor.path[0] === slot && r.focus.path[0] === slot
        )
        ? slot
        : null;
    }
    if (sel.kind === 'record') return null;
    const anchorSlot = sel.anchor.path[0];
    const focusSlot = sel.focus.path[0];
    return anchorSlot !== undefined && anchorSlot === focusSlot
      ? anchorSlot
      : null;
  };

  const clampRangeToSetMember = (
    rootName: string,
    anchor: Point,
    focus: Point,
    slot: number
  ): { readonly anchor: Point; readonly focus: Point } | null => {
    const start = findEdgeTextPoint([slot], false, rootName);
    const end = findEdgeTextPoint([slot], true, rootName);
    if (!start || !end) return null;
    const clampPoint = (pt: Point): Point => {
      const at = pt.path[0] ?? slot;
      if (at === slot) return pt;
      const edge = at < slot ? start : end;
      return {
        offset: edge.offset,
        path: edge.path,
        ...optRoot(pt.root),
      };
    };
    return {
      anchor: clampPoint(anchor),
      focus: clampPoint(focus),
    };
  };

  const settleSetRootSelection = (
    next: Selection | null,
    prev: Selection | null
  ): Selection | null => {
    if (!next || next.kind === 'record') return next;
    const nextRoot = getSelectionRoot(next);
    if (!nextRoot || !isSetContentRoot(nextRoot)) return next;
    const prevMember =
      getSelectionRoot(prev) === nextRoot ? getSelectionMember(prev) : null;

    if (next.kind === 'node') {
      if (next.paths.length === 0 || next.paths.every((p) => p.length === 1)) {
        return next;
      }
      const slots = new Set(
        next.paths
          .map((p) => p[0])
          .filter((slot): slot is number => slot !== undefined)
      );
      if (slots.size <= 1) return next;
      const keep =
        prevMember !== null && slots.has(prevMember)
          ? prevMember
          : (next.anchorPath?.[0] ?? next.paths[0][0]);
      const paths = next.paths.filter((p) => p[0] === keep);
      if (paths.length === 0) return prev;
      return {
        ...next,
        anchorPath:
          next.anchorPath && next.anchorPath[0] === keep
            ? next.anchorPath
            : paths[0],
        focusPath:
          next.focusPath && next.focusPath[0] === keep
            ? next.focusPath
            : (paths.at(-1) ?? paths[0]),
        mode: paths.length === 1 ? next.mode : 'block',
        paths,
      };
    }

    if (next.kind === 'grid') return next;
    const primary = next.kind === 'multi-range' ? next.ranges[0] : next;
    if (!primary) return next;
    const anchorSlot = primary.anchor.path[0];
    const focusSlot = primary.focus.path[0];
    if (
      next.kind === 'text' &&
      (anchorSlot === undefined ||
        focusSlot === undefined ||
        anchorSlot === focusSlot)
    ) {
      return next;
    }
    const keep =
      prevMember !== null &&
      anchorSlot !== undefined &&
      focusSlot !== undefined &&
      prevMember >= Math.min(anchorSlot, focusSlot) &&
      prevMember <= Math.max(anchorSlot, focusSlot)
        ? prevMember
        : (anchorSlot ?? 0);
    if (next.kind === 'multi-range') {
      const ranges = [];
      for (const range of next.ranges) {
        const clamped = clampRangeToSetMember(
          nextRoot,
          range.anchor,
          range.focus,
          keep
        );
        if (clamped) ranges.push(clamped);
      }
      if (ranges.length) return { ...next, ranges };
    } else {
      const clamped = clampRangeToSetMember(
        nextRoot,
        next.anchor,
        next.focus,
        keep
      );
      if (clamped) return { ...next, ...clamped };
    }
    return {
      anchorPath: [keep],
      focusPath: [keep],
      kind: 'node',
      mode: 'block',
      paths: [[keep]],
      root: nextRoot,
    };
  };

  const resolvePathSelection = (path: Path): Selection | null => {
    const anchor = findEdgeTextPoint(path, false);
    const focus = anchor && findEdgeTextPoint(path, true);
    return anchor && focus ? { anchor, focus, kind: 'text' } : null;
  };

  const setSelection = (selection: Selection | null) => {
    assertOpen();
    const prev = curSel;
    const resolvedInput = Array.isArray(selection)
      ? resolvePathSelection(selection)
      : selection;
    const next = settleSetRootSelection(
      normalizeSelectionInput(resolvedInput),
      prev
    );
    curStoredMarks = null;
    pushStep({ kind: 'setSelection', next, prev });
  };

  const setCollapsedSelection = (pt: Point, root?: string): void => {
    setSelection({ anchor: pt, focus: pt, kind: 'text', ...optRoot(root) });
  };
  const selectEdge = (path: Path, root?: string, last = true): void => {
    const point = findEdgeTextPoint(path, last, root);
    if (point) setCollapsedSelection(point, root);
  };

  const selectBlockStart = (path: Path, root?: string) =>
    setCollapsedSelection(
      txHandle.points.start(path, root) ?? { offset: 0, path: [...path, 0] },
      root
    );

  const resolveActiveTextPoint = (
    at?: Path | Point | Selection | null,
    root?: string,
    hasExplicitRoot = false
  ): {
    readonly offset: number;
    readonly path: Path;
    readonly root?: string;
  } | null => {
    const normRoot = normalizeRoot(root);
    const optR = hasExplicitRoot ? (normRoot ?? 'main') : undefined;
    if (isRangeLike(at) || isPointLike(at)) {
      const r = resolveTxTarget(optR, at);
      if (r === INVALID_ROOT) return null;
      const pt = isRangeLike(at) ? at.anchor : at;
      return { offset: pt.offset, path: pt.path, root: r };
    }
    const sel = !Array.isArray(at) && matchingTextSelection(optR, normRoot);
    if (sel) {
      const [start] = orderRangePoints(sel.anchor, sel.focus);
      return {
        offset: start.offset,
        path: start.path,
        root: hasExplicitRoot ? normRoot : normalizeRoot(sel.root),
      };
    }
    const lastPt = findEdgeTextPoint(
      Array.isArray(at) ? at : [],
      true,
      normRoot
    );
    return lastPt
      ? { offset: lastPt.offset, path: lastPt.path, root: normRoot }
      : null;
  };

  const enclosingBlock = (path: Path, root?: string): Path => {
    for (let len = path.length - 1; len > 1; len -= 1) {
      const prefix = path.slice(0, len);
      const ancestor = getNode(prefix, root);
      if (isElementNode(ancestor) && !activeSchema.isInline(ancestor.type)) {
        return prefix;
      }
    }
    return path.slice(0, 1);
  };

  const matchingAncestor = (
    path: Path,
    root: string | undefined,
    match: (node: Descendant, path: Path) => boolean
  ) => {
    for (let len = path.length - 1; len >= 1; len -= 1) {
      const at = path.slice(0, len);
      const target = getNode(at, root);
      if (target && match(target, at)) return { at, target, targetRoot: root };
    }
    return null;
  };

  const nodeSelectionAt = (at: unknown) => {
    if (at === undefined && curSel?.kind === 'node') return curSel;
    if (
      isObj(at) &&
      !Array.isArray(at) &&
      at.kind === 'node' &&
      Array.isArray(at.paths)
    ) {
      return at as { readonly paths: readonly Path[]; readonly root?: string };
    }
    return null;
  };

  const resolveNodeTarget = (at: unknown, root?: string) => {
    const loc = resolveLocationPath(at ?? curSel, root);
    if (
      loc &&
      at === undefined &&
      loc.path.length > 1 &&
      isTextNode(getNode(loc.path, loc.root))
    ) {
      return { path: loc.path.slice(0, -1), root: loc.root };
    }
    return loc;
  };

  const removeSelectedPaths = (paths: readonly Path[], root?: string) => {
    for (let i = paths.length - 1; i >= 0; i -= 1) {
      const [parent, index] = parentAndIndex(paths[i]);
      txHandle.removeNodes(parent, index, 1, root);
    }
  };

  const resolveWrapTarget = (opts?: {
    readonly at?: Path;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
  }) => {
    const targetRoot = resolveTxTarget(opts?.root, opts?.at);
    if (targetRoot === INVALID_ROOT) return null;
    if (opts?.at) {
      if (opts.at.length === 0) return null;
      const target = getNode(opts.at, targetRoot);
      return target ? { at: opts.at, target, targetRoot } : null;
    }
    const sel = matchingTextSelection(opts?.root, targetRoot);
    if (!sel || sel.anchor.path.length === 0) return null;
    if (opts?.match) {
      return matchingAncestor(sel.anchor.path, targetRoot, opts.match);
    }
    const at = sel.anchor.path.slice(0, 1);
    const target = getNode(at, targetRoot);
    return target ? { at, target, targetRoot } : null;
  };

  const remapTextSelectionIfCleared = (
    prevSel: Selection | null,
    targetRoot: string | undefined,
    matches: (path: Path) => boolean,
    remapPath: (path: Path) => Path
  ): void => {
    if (
      curSel !== null ||
      prevSel?.kind !== 'text' ||
      normalizeRoot(prevSel.root) !== targetRoot ||
      !matches(prevSel.anchor.path) ||
      !matches(prevSel.focus.path)
    ) {
      return;
    }
    setSelection({
      anchor: {
        offset: prevSel.anchor.offset,
        path: remapPath(prevSel.anchor.path),
      },
      focus: {
        offset: prevSel.focus.offset,
        path: remapPath(prevSel.focus.path),
      },
      kind: 'text',
      ...optRoot(targetRoot),
    });
  };

  const getRecordCollection = (collection: RecordCollectionRef) => {
    const key = resolveCollectionKey(collection);
    return curValue.records && Object.hasOwn(curValue.records, key)
      ? curValue.records[key]
      : undefined;
  };

  const canInsertNodesAt = (
    path: Path,
    nodes: readonly Descendant[],
    root?: string
  ): boolean => {
    const normRoot = normalizeRoot(root);
    const parent = path.length ? getNode(path, normRoot) : null;
    if (path.length ? !isElementNode(parent) : normRoot !== undefined) {
      return true;
    }
    const type = isElementNode(parent) ? parent.type : 'root';
    for (const n of nodes) {
      if (!isElementNode(n) || activeSchema.allowsElementType(type, n.type)) {
        continue;
      }
      if (!path.length && activeSchema.hasNamedRoots) {
        throw new TypeError(
          `Element ${n.type} is not allowed in the document root.`
        );
      }
      if (normRoot && n.childRoots) {
        throw new EditorSchemaValidationError(
          `Element "${type}" cannot contain "${n.type}".`
        );
      }
      return false;
    }
    return true;
  };

  const insertNodes = (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => {
    if (nodes.length === 0) return;
    const normRoot = normalizeRoot(root);
    if (!canInsertNodesAt(path, nodes, normRoot)) return;
    pushRootStep(
      {
        index,
        insert: stampElementIds(nodes),
        kind: 'spliceChildren',
        path,
        removed: [],
      },
      normRoot
    );
  };

  const removeNodes = (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => {
    if (count <= 0) return;
    const normRoot = normalizeRoot(root);
    let removed: Descendant[];
    if (path.length === 0 && normRoot === undefined) {
      const chunks = getDocMainChunks(curValue);
      const end = Math.min(chunks.length, index + count);
      removed = [];
      for (let i = Math.max(0, index); i < end; i += 1) {
        const item = chunkedGet(chunks, i);
        if (item) removed.push(item);
      }
    } else {
      const parentChildren =
        path.length === 0 && normRoot !== undefined
          ? readRootSafe(curValue.roots, normRoot)
          : (getNode(path, normRoot) as ElementNode | null)?.children;
      if (!parentChildren) return;
      removed = parentChildren.slice(index, index + count);
    }
    if (removed.length === 0) return;
    if (isUnknownPreserveSchema(activeSchema)) {
      const locked = findLockedUnknownChildRootNode(removed, activeSchema);
      if (locked) {
        throw new Error(`Cannot delete preserved unknown "${locked.type}"`);
      }
    }
    // Preserve live node refs inside removed so invertStep + applyStep restores NodeKeys on undo.
    pushRootStep(
      { index, insert: [], kind: 'spliceChildren', path, removed },
      normRoot
    );
    if (curValue.roots) {
      collectExclusiveChildRoots(
        removed,
        (removedChildRootCandidates ??= new Set<string>())
      );
    }
  };

  const setNodeProps = (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    const normRoot = normalizeRoot(root);
    const node = getNode(path, normRoot);
    if (!node) return;
    if (
      isElementNode(node) &&
      isString(props.type) &&
      props.type.length > 0 &&
      props.type !== node.type
    ) {
      if (path.length === 1 && normRoot === undefined) {
        if (!activeSchema.allowsElementType('root', props.type)) return;
      } else if (path.length > 1) {
        const parentNode = getNode(path.slice(0, -1), normRoot);
        if (
          parentNode &&
          isElementNode(parentNode) &&
          !activeSchema.allowsElementType(parentNode.type, props.type)
        ) {
          return;
        }
      }
    }
    let effectiveProps = props;
    if (
      isElementNode(node) &&
      isString(props.type) &&
      props.type.length > 0 &&
      props.type !== node.type &&
      activeSchema.hasPropertyDefaults &&
      activeSchema.applyNodePropertyDefaults
    ) {
      const candidate = { ...node, ...props } as ElementNode;
      const defaulted = activeSchema.applyNodePropertyDefaults(candidate);
      if (defaulted !== candidate) {
        const mergedProps: Record<string, unknown> = { ...props };
        const defRec = defaulted as Readonly<Record<string, unknown>>;
        for (const k of Object.keys(defRec)) {
          if (
            k !== 'children' &&
            k !== 'type' &&
            !Object.hasOwn(mergedProps, k) &&
            !Object.hasOwn(node, k)
          ) {
            mergedProps[k] = defRec[k];
          }
        }
        effectiveProps = mergedProps;
      }
    }
    const diff = diffObjectPatch(
      node,
      effectiveProps,
      'node prop key',
      (k, v) =>
        k !== 'children' &&
        k !== 'text' &&
        (k !== 'type' || (isElementNode(node) && isString(v) && v.length > 0))
    );
    if (!diff.hasChanges) return;
    // Validate the final draft at admission. Only a lossy clone can hide a
    // malformed property, such as a nested key stripped from an action payload.
    if (
      activeSchema.hasPropertyValidators &&
      isElementNode(node) &&
      Object.keys(diff.next).some(
        (key) => !sameValue(effectiveProps[key], diff.next[key])
      )
    ) {
      activeSchema.validateNodeProps?.(
        { ...node, ...effectiveProps },
        (key) => {
          if (
            Object.hasOwn(diff.next, key) &&
            !sameValue(effectiveProps[key], diff.next[key])
          ) {
            throw new EditorSchemaValidationError(
              `Editor element property "${key}" fails custom property validation.`
            );
          }
        }
      );
    }
    pushRootStep(
      { kind: 'setProps', next: diff.next, path, prev: diff.prev },
      normRoot
    );
  };

  const setMeta = (patch: Readonly<Record<string, unknown>>) => {
    const diff = diffObjectPatch(
      curValue.meta ?? EMPTY_META,
      patch,
      'meta key'
    );
    if (diff.hasChanges) {
      pushStep({ kind: 'setMeta', next: diff.next, prev: diff.prev });
    }
  };

  const replaceWrapNode = (
    opts:
      | (TxPathOpts & {
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly replace?: boolean;
          readonly split?: boolean;
        })
      | undefined,
    buildNext: (target: Descendant, at: Path) => readonly Descendant[] | null,
    matchSel: (at: Path, p: Path) => boolean,
    remapSel: (at: Path, parentPath: Path, idx: number, p: Path) => Path
  ): boolean => {
    const hit = resolveWrapTarget(opts);
    if (!hit) return false;
    const { at, target, targetRoot } = hit;
    const replacement = buildNext(target, at);
    if (
      at.length === 1 &&
      (!targetRoot || targetRoot === 'main') &&
      activeSchema.rootConstraint?.prefix[at[0]]
    ) {
      const slot = activeSchema.rootConstraint.prefix[at[0]];
      if (
        replacement?.length !== 1 ||
        !isElementNode(replacement[0]) ||
        replacement[0].type !== slot.type
      ) {
        return false;
      }
    }
    if (replacement === null) return false;
    const prevSel = curSel;
    const [parentPath, idx] = parentAndIndex(at);
    if (
      replacement.length > 0 &&
      !canInsertNodesAt(parentPath, replacement, targetRoot)
    ) {
      return false;
    }
    removeNodes(parentPath, idx, 1, targetRoot);
    if (replacement.length > 0) {
      insertNodes(parentPath, idx, replacement, targetRoot);
    }
    remapTextSelectionIfCleared(
      prevSel,
      targetRoot,
      (p) => matchSel(at, p),
      (p) => remapSel(at, parentPath, idx, p)
    );
    return true;
  };

  const rootTextLength = (root?: string) =>
    getRootChildren(root).reduce(
      (sum, node) => sum + collectNodeText(node).length,
      0
    );

  const spliceText = (
    path: Path,
    offset: number,
    insert: string,
    root?: string
  ) =>
    pushRootStep(
      { insert, kind: 'spliceText', offset, path, removed: '' },
      root
    );

  const insertTextAtSelection = (
    input: string,
    opts?: {
      readonly at?: Path | Point | Selection | null;
      readonly root?: string;
    }
  ): void => {
    let text = input;
    if (text.length === 0) return;
    const activeStoredMarks = curStoredMarks;
    const rawOptRoot = opts?.root;
    const hasOptRoot = rawOptRoot !== undefined;
    const targetRoot = resolveTxTarget(rawOptRoot, opts?.at);
    if (targetRoot === INVALID_ROOT) return;
    const sel = matchingTextSelection(rawOptRoot, targetRoot);

    let collapsedAfterDelete: Point | null = null;
    const rangeToDelete = isRangeLike(opts?.at)
      ? opts.at
      : !opts?.at && sel
        ? sel
        : null;
    if (
      rangeToDelete &&
      isRangeExpanded(rangeToDelete.anchor, rangeToDelete.focus)
    ) {
      if (
        txDelete.hasVoidAncestor(rangeToDelete.anchor.path, targetRoot) ||
        txDelete.hasVoidAncestor(rangeToDelete.focus.path, targetRoot)
      ) {
        return;
      }
      collapsedAfterDelete = txDelete.deleteExpandedTextRange(
        rangeToDelete.anchor,
        rangeToDelete.focus,
        targetRoot
      );
      if (!collapsedAfterDelete) return;
    }

    if (
      Array.isArray(opts?.at) &&
      opts.at.length > 0 &&
      txDelete.hasVoidAncestor(opts.at, targetRoot)
    ) {
      return;
    }

    if (params.maxLength !== undefined) {
      const used = rootTextLength(targetRoot);
      text = text.slice(0, Math.max(0, params.maxLength - used));
      if (!text) return;
    }
    if (
      opts?.at === undefined &&
      curSel?.kind === 'node' &&
      normalizeRoot(curSel.root ?? undefined) === targetRoot
    ) {
      if (
        curSel.paths.some((path) => {
          const node = getNode(path, targetRoot);
          return (
            isElementNode(node) &&
            node.childRoots &&
            activeSchema.isVoid(node.type)
          );
        })
      ) {
        return;
      }
      const type = getDefaultBlockType();
      txHandle.slice.replace({
        content: [{ type, children: [{ text, ...activeStoredMarks }] }],
      });
      return;
    }
    const pt = collapsedAfterDelete
      ? {
          offset: collapsedAfterDelete.offset,
          path: collapsedAfterDelete.path,
          root: targetRoot,
        }
      : resolveActiveTextPoint(
          opts?.at,
          targetRoot,
          hasOptRoot || opts?.at !== undefined
        );
    if (pt) {
      if (txDelete.hasVoidAncestor(pt.path, pt.root)) return;
      const leaf = getNode(pt.path, pt.root);
      if (!isTextNode(leaf)) return;
      const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
      const isNonInclusiveMark = (key: string): boolean => {
        const prop = activeSchema.property?.({ key, placement: 'text' }) as
          | { readonly lifecycle?: { readonly inclusive?: boolean } }
          | undefined;
        return prop?.lifecycle?.inclusive === false;
      };
      const finishInsertion = (path: Path, offset: number) => {
        if (activeStoredMarks !== null) curStoredMarks = null;
        if (!opts?.at && sel) {
          setCollapsedSelection(
            { offset: offset + text.length, path },
            pt.root
          );
        }
      };
      if (activeStoredMarks !== null) {
        const nextMarks = extractLeafMarks(activeStoredMarks);
        const leafMarks = extractLeafMarks(leaf);
        if (leaf.text.length === 0) {
          const markPatch: Record<string, unknown> = {};
          for (const k of Object.keys(leafMarks)) {
            if (!Object.hasOwn(nextMarks, k)) markPatch[k] = undefined;
          }
          for (const [k, v] of Object.entries(nextMarks)) {
            markPatch[k] = v;
          }
          if (Object.keys(markPatch).length > 0) {
            setLeafMarks(pt.path, markPatch, pt.root);
          }
        }
        if (!leaf.text.length || sameValue(leafMarks, nextMarks)) {
          const keepNonInclusive =
            leaf.text.length > 0 &&
            safeOffset === leaf.text.length &&
            Object.keys(nextMarks).some(isNonInclusiveMark);
          const offset = leaf.text.length ? safeOffset : 0;
          spliceText(pt.path, offset, text, pt.root);
          finishInsertion(pt.path, offset);
          if (keepNonInclusive) {
            curStoredMarks = nextMarks;
          }
          return;
        }
        const [parentPath, leafIdx] = parentAndIndex(pt.path);
        let insertIdx = leafIdx;
        if (safeOffset > 0 && safeOffset < leaf.text.length) {
          splitLeaf(pt.path, safeOffset, pt.root);
          insertIdx = leafIdx + 1;
        } else if (safeOffset >= leaf.text.length) {
          insertIdx = leafIdx + 1;
        }
        insertNodes(parentPath, insertIdx, [{ ...nextMarks, text }], pt.root);
        finishInsertion([...parentPath, insertIdx], 0);
        return;
      }
      if (
        !collapsedAfterDelete &&
        leaf.text.length > 0 &&
        safeOffset === leaf.text.length
      ) {
        const leafMarks = extractLeafMarks(leaf);
        const markKeys = Object.keys(leafMarks);
        if (markKeys.some(isNonInclusiveMark)) {
          const keptMarks: Record<string, unknown> = {};
          for (const k of markKeys) {
            if (!isNonInclusiveMark(k)) keptMarks[k] = leafMarks[k];
          }
          const [parentPath, leafIdx] = parentAndIndex(pt.path);
          const nextSibPath: Path = [...parentPath, leafIdx + 1];
          const nextSib = getNode(nextSibPath, pt.root);
          const targetLeaf: TextNode = { ...keptMarks, text };
          if (
            nextSib &&
            isTextNode(nextSib) &&
            hasSameLeafMarks(targetLeaf, nextSib)
          ) {
            spliceText(nextSibPath, 0, text, pt.root);
          } else {
            insertNodes(parentPath, leafIdx + 1, [targetLeaf], pt.root);
          }
          finishInsertion(nextSibPath, 0);
          return;
        }
      }
      const replacedMarks =
        collapsedAfterDelete && safeOffset === leaf.text.length
          ? extractLeafMarks(leaf)
          : null;
      const keepReplacedNonInclusive = Boolean(
        replacedMarks && Object.keys(replacedMarks).some(isNonInclusiveMark)
      );
      spliceText(pt.path, safeOffset, text, pt.root);
      finishInsertion(pt.path, safeOffset);
      if (keepReplacedNonInclusive && replacedMarks) {
        curStoredMarks = replacedMarks;
      }
    } else if (
      opts?.at === undefined ||
      (Array.isArray(opts.at) && opts.at.length === 0)
    ) {
      const nextLeaf = {
        text,
        ...(activeStoredMarks && extractLeafMarks(activeStoredMarks)),
      };
      if (activeStoredMarks) curStoredMarks = null;
      insertNodes(
        [],
        0,
        [{ children: [nextLeaf], type: 'paragraph' }],
        targetRoot
      );
    }
  };

  const createRoot = (
    name: string,
    children: readonly Descendant[] = [
      { children: [{ text: '' }], type: 'paragraph' },
    ]
  ) => {
    assertSafeObjectKey(name, 'root name');
    const prev = readRootSafe(curValue.roots, name);
    pushStep({
      kind: 'rootOp',
      next: stampElementIds(children),
      op: 'create',
      ...(prev !== undefined ? { prev: cloneValue(prev) } : {}),
      root: name,
    });
  };
  const deleteRecord = (collection: string, id: string) => {
    const prev = readRecordSafe(curValue.records, collection, id);
    if (prev === undefined) return;
    pushStep({
      collection,
      id,
      kind: 'recordOp',
      next: undefined,
      prev: cloneValue(prev),
    });
  };
  const deleteRoot = (name: string) => {
    const prev = readRootSafe(curValue.roots, name);
    if (prev === undefined) return;
    pushStep({ kind: 'rootOp', op: 'delete', prev, root: name });
  };
  const getValue = () =>
    params.projectForRead ? params.projectForRead(curValue) : curValue;
  const setLeafMarks = (
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    const normRoot = normalizeRoot(root);
    const leaf = getNode(path, normRoot);
    if (!isTextNode(leaf)) return;
    const diff = diffObjectPatch(
      leaf,
      marks,
      'mark key',
      (k) => !STRUCTURAL_KEYS.has(k)
    );
    if (!diff.hasChanges) return;
    pushRootStep(
      { kind: 'setLeafMarks', next: diff.next, path, prev: diff.prev },
      normRoot
    );
  };
  const setRecord = (collection: string, id: string, value: unknown) => {
    const prev = readRecordSafe(curValue.records, collection, id);
    if (prev === undefined && value === undefined) return;
    pushStep({
      collection,
      id,
      kind: 'recordOp',
      next: value === undefined ? undefined : cloneValue(value),
      prev: prev === undefined ? undefined : cloneValue(prev),
    });
  };
  const setStoredMarks = (marks: Readonly<Record<string, unknown>> | null) => {
    assertOpen();
    curStoredMarks = marks ? cloneValue(marks) : null;
  };
  const splitLeaf = (path: Path, position: number, root?: string) => {
    const normRoot = normalizeRoot(root);
    const node = getNode(path, normRoot);
    if (!isTextNode(node)) return;
    pushRootStep(
      {
        kind: 'splitNode',
        path,
        position,
        props: copyOwnSafeProps(node, 'text'),
      },
      normRoot
    );
  };
  const moveNode = (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => {
    const normFrom = normalizeRoot(fromRoot);
    const normTo = normalizeRoot(toRoot);
    pushStep({
      from,
      ...(normFrom !== undefined ? { fromRoot: normFrom } : {}),
      kind: 'moveNode',
      to,
      ...(normTo !== undefined ? { toRoot: normTo } : {}),
    });
  };
  const createDefaultChildForElement = (parentType: string): Descendant => {
    const def = activeSchema.element(parentType) as
      | { readonly content?: string; readonly defaultChild?: string }
      | undefined;
    if (def?.defaultChild || def?.content) {
      const candidate = activeSchema.createDefaultChild(parentType) as
        | Descendant
        | undefined;
      if (candidate && (isTextNode(candidate) || isElementNode(candidate))) {
        return candidate;
      }
    }
    return { text: '' };
  };

  const pendingEmptyRepairForceSel = new Set<string>();

  const repairEmptyElementAt = (
    parentPath: Path,
    root?: string,
    forceSelection = false
  ): void => {
    if (parentPath.length === 0) return;
    const normRoot = normalizeRoot(root);
    const parent = getNode(parentPath, normRoot);
    if (
      !parent ||
      !isElementNode(parent) ||
      activeSchema.isVoid(parent.type) ||
      parent.children.length > 0
    ) {
      return;
    }
    const defaultChild = createDefaultChildForElement(parent.type);
    insertNodes(parentPath, 0, [defaultChild], normRoot);
    if (forceSelection || curSel === null) {
      const childPath: Path = [...parentPath, 0];
      const startPt = findEdgeTextPoint(childPath, false, normRoot) ?? {
        offset: 0,
        path: childPath,
      };
      setCollapsedSelection(startPt, normRoot);
    }
  };

  const repairEmptyElements = (): void => {
    const seen = new Set<string>();
    const targets: Array<readonly [Path, string | undefined, boolean]> = [];
    for (let i = 0; i < recordedSteps.length; i += 1) {
      const step = recordedSteps[i];
      const moved = step.kind === 'moveNode';
      if (
        moved ||
        (step.kind === 'spliceChildren' && step.removed.length > 0)
      ) {
        const path = moved ? step.from.slice(0, -1) : step.path;
        if (!path.length) continue;
        const origRoot = normalizeRoot(moved ? step.fromRoot : step.root);
        const origKey = `${origRoot ?? ''}:${path.join(',')}`;
        const forceSel = pendingEmptyRepairForceSel.has(origKey);
        let mappedPath: Path | null = path;
        let mappedRoot: string | undefined = origRoot;
        for (let j = i + 1; j < recordedSteps.length; j += 1) {
          const nextStep = recordedSteps[j];
          if (nextStep.kind === 'moveNode') {
            const fromRoot = normalizeRoot(nextStep.fromRoot);
            const toRoot = normalizeRoot(nextStep.toRoot);
            if (
              fromRoot === mappedRoot &&
              pathStartsWith(mappedPath, nextStep.from)
            ) {
              mappedPath = [
                ...nextStep.to,
                ...mappedPath.slice(nextStep.from.length),
              ];
              mappedRoot = toRoot;
              continue;
            }
          }
          mappedPath = mapPath(mappedPath, nextStep, mappedRoot);
          if (mappedPath === null) break;
        }
        if (mappedPath === null || mappedPath.length === 0) continue;
        const key = `${mappedRoot ?? ''}:${mappedPath.join(',')}`;
        if (!seen.has(key)) {
          seen.add(key);
          targets.push([mappedPath, mappedRoot, forceSel]);
        }
      }
    }
    pendingEmptyRepairForceSel.clear();
    for (const [parentPath, root, forceSel] of targets) {
      repairEmptyElementAt(parentPath, root, forceSel);
    }
  };

  const isInline = (node: unknown): node is ElementNode =>
    isElementNode(node) && activeSchema.isInline(node.type);

  const repairInlineBoundariesAt = (
    parentPath: Path,
    root: string | undefined,
    recurse: boolean
  ): void => {
    const normRoot = normalizeRoot(root);
    const repairNode = (path: Path): void => {
      const live = path.length ? getNode(path, normRoot) : null;
      if (
        path.length &&
        (!isElementNode(live) || activeSchema.isVoid(live.type))
      ) {
        return;
      }
      const initial = isElementNode(live)
        ? live.children
        : getRootChildren(normRoot);
      if (recurse) {
        for (let i = 0; i < initial.length; i += 1) {
          const child = initial[i];
          if (isElementNode(child) && !activeSchema.isVoid(child.type)) {
            repairNode([...path, i]);
          }
        }
      }
      if (!path.length || !initial.length) return;
      const children = recurse ? childrenAt(path, normRoot) : initial;
      // Inserting right to left keeps the unvisited sibling indices stable.
      for (let i = children.length - 1; i >= 0; i -= 1) {
        if (!isInline(children[i])) continue;
        if (i === children.length - 1) {
          insertNodes(path, i + 1, [{ text: '' }], normRoot);
        }
        if (!isTextNode(children[i - 1])) {
          insertNodes(path, i, [{ text: '' }], normRoot);
        }
      }
    };

    repairNode(parentPath);
  };

  const repairInlineBoundaries = (): void => {
    const stepCount = recordedSteps.length;
    if (stepCount === 0) return;
    const firstStructural = recordedSteps.findIndex(
      ({ kind }) =>
        kind === 'spliceChildren' ||
        kind === 'splitNode' ||
        kind === 'joinNodes' ||
        kind === 'moveNode' ||
        kind === 'rootOp'
    );
    if (firstStructural === -1) return;

    type InlineTarget = {
      path: Path;
      recurse: boolean;
      root: string | undefined;
    };
    const targets: InlineTarget[] = [];
    const pushTarget = (
      path: Path,
      root: string | undefined,
      recurse: boolean
    ): void => {
      targets.push({ path, recurse, root: normalizeRoot(root) });
    };

    for (let i = firstStructural; i < stepCount; i += 1) {
      const step = recordedSteps[i];
      for (let t = targets.length - 1; t >= 0; t -= 1) {
        const cur = targets[t];
        if (cur.path.length === 0) {
          if (
            step.kind === 'rootOp' &&
            normalizeRoot(step.root) === cur.root &&
            step.op === 'delete'
          ) {
            targets.splice(t, 1);
          }
          continue;
        }
        const mapped = mapPath(cur.path, step, cur.root);
        if (mapped === null) {
          targets.splice(t, 1);
        } else {
          cur.path = mapped;
          if (
            step.kind === 'moveNode' &&
            normalizeRoot(step.fromRoot) === cur.root &&
            pathStartsWith(cur.path, step.to)
          ) {
            cur.root = normalizeRoot(step.toRoot);
          }
        }
      }

      switch (step.kind) {
        case 'spliceChildren': {
          const r = normalizeRoot(step.root);
          if (step.path.length > 0) {
            pushTarget(step.path, r, false);
          }
          for (let j = 0; j < step.insert.length; j += 1) {
            const ins = step.insert[j];
            if (isElementNode(ins) && !activeSchema.isVoid(ins.type)) {
              pushTarget([...step.path, step.index + j], r, true);
            }
          }
          break;
        }
        case 'splitNode':
        case 'joinNodes': {
          const { path, root } = step;
          if (path.length > 1) pushTarget(path.slice(0, -1), root, false);
          const split = step.kind === 'splitNode';
          if (split) pushTarget(path, root, false);
          const index = path.at(-1);
          if (index !== undefined && (split || index > 0)) {
            const sibling = path.slice();
            sibling[path.length - 1] = index + (split ? 1 : -1);
            pushTarget(sibling, root, false);
          }
          break;
        }
        case 'moveNode': {
          if (step.from.length > 1) {
            pushTarget(step.from.slice(0, -1), step.fromRoot, false);
          }
          if (step.to.length > 1) {
            pushTarget(step.to.slice(0, -1), step.toRoot, false);
          }
          pushTarget(step.to, step.toRoot, true);
          break;
        }
        case 'rootOp': {
          if (step.op === 'create') {
            pushTarget([], step.root, true);
          }
          break;
        }
        default: {
          break;
        }
      }
    }

    const byKey = new Map<string, InlineTarget>();
    for (const target of targets) {
      const key = `${target.root ?? ''}:${target.path.join(',')}`;
      const prev = byKey.get(key);
      if (!prev || (target.recurse && !prev.recurse)) {
        byKey.set(key, target);
      }
    }
    const ordered = [...byKey.values()].sort(
      (a, b) => b.path.length - a.path.length
    );
    for (const target of ordered) {
      repairInlineBoundariesAt(target.path, target.root, target.recurse);
    }
  };

  const repairRootPrefix = (): void => {
    const constraint = activeSchema.rootConstraint;
    if (!constraint || constraint.prefix.length === 0) return;
    const hasMainRootChange = recordedSteps.some(
      (s) =>
        s.kind !== 'setSelection' &&
        s.kind !== 'setMeta' &&
        s.kind !== 'recordOp' &&
        s.kind !== 'setLeafMarks' &&
        s.kind !== 'spliceText' &&
        (!('root' in s) || s.root === undefined || s.root === 'main')
    );
    if (!hasMainRootChange) return;

    const makeFreshBlock = (
      type: string,
      props?: Readonly<Record<string, unknown>>
    ): ElementNode => {
      const child = createDefaultChildForElement(type);
      return {
        ...(props ? cloneValue(props) : {}),
        children: [child],
        type,
      };
    };

    const beforeChunks = getDocMainChunks(params.beforeValue);
    const getVacatedSlotId = (slotIdx: number): string | undefined => {
      if (slotIdx >= beforeChunks.length) return undefined;
      const prev = chunkedGet(beforeChunks, slotIdx);
      if (
        !prev ||
        !isElementNode(prev) ||
        !isString(prev.id) ||
        prev.id.length === 0
      ) {
        return undefined;
      }
      const curChunks = getDocMainChunks(curValue);
      for (let j = 0; j < curChunks.length; j += 1) {
        const n = chunkedGet(curChunks, j);
        if (isElementNode(n) && n.id === prev.id) {
          return undefined;
        }
      }
      return prev.id;
    };

    const isNonConvertibleBlock = (type: string): boolean =>
      activeSchema.isVoid(type) || type === 'grid' || isTableElementType(type);

    for (let i = 0; i < constraint.prefix.length; i += 1) {
      const slot = constraint.prefix[i];
      if (!slot) continue;
      const chunks = getDocMainChunks(curValue);
      const child = i < chunks.length ? chunkedGet(chunks, i) : undefined;
      let matchesSlot = Boolean(
        isElementNode(child) && child.type === slot.type
      );
      if (matchesSlot && isElementNode(child)) {
        for (const [k, v] of Object.entries(slot.properties)) {
          if (!Object.is((child as Record<string, unknown>)[k], v)) {
            matchesSlot = false;
            break;
          }
        }
      }
      if (!matchesSlot) {
        const slotWasRemoved = recordedSteps.some(
          (s) =>
            s.kind === 'spliceChildren' &&
            s.path.length === 0 &&
            (!s.root || s.root === 'main') &&
            s.index <= i &&
            s.removed.length > s.insert.length
        );
        const vacatedId = getVacatedSlotId(i);
        if (
          !slotWasRemoved &&
          vacatedId === undefined &&
          child &&
          isElementNode(child) &&
          !isNonConvertibleBlock(child.type) &&
          !isNonConvertibleBlock(slot.type)
        ) {
          txHandle.setNodeProps([i], { ...slot.properties, type: slot.type });
        } else {
          const nextProps =
            vacatedId !== undefined
              ? { ...slot.properties, id: vacatedId }
              : slot.properties;
          txHandle.insertNodes([], i, [makeFreshBlock(slot.type, nextProps)]);
        }
      }
    }

    if (constraint.remainderMin > 0) {
      const targetLen = constraint.prefix.length + constraint.remainderMin;
      const curLen = getDocMainChunks(curValue).length;
      if (curLen < targetLen) {
        const def = constraint.remainderDefault ?? { type: 'paragraph' };
        const extra: ElementNode[] = [];
        for (let k = curLen; k < targetLen; k += 1) {
          extra.push(makeFreshBlock(def.type, def.properties));
        }
        txHandle.insertNodes([], curLen, extra);
      }
    }
  };

  const mergeAdjacentEqualMarkLeaves = (
    parentPath: Path,
    root?: string,
    from = 1,
    to = Infinity
  ): void => {
    if (parentPath.length === 0) return;
    const normRoot = normalizeRoot(root);
    const parent = getNode(parentPath, normRoot);
    if (!isElementNode(parent) || parent.children.length <= 1) {
      return;
    }
    for (let i = Math.min(parent.children.length - 1, to); i >= from; i -= 1) {
      const liveParent = getNode(parentPath, normRoot);
      if (
        !liveParent ||
        !isElementNode(liveParent) ||
        i >= liveParent.children.length
      ) {
        continue;
      }
      const left = liveParent.children[i - 1];
      const right = liveParent.children[i];
      if (
        isTextNode(left) &&
        isTextNode(right) &&
        hasSameLeafMarks(left, right)
      ) {
        txHandle.joinNodes([...parentPath, i], normRoot);
      }
    }
  };

  const markLeafRange = (
    path: Path,
    length: number,
    from: number,
    to: number,
    patch: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    let target = path;
    if (to < length) txHandle.splitLeaf(path, to, root);
    if (from > 0) {
      txHandle.splitLeaf(path, from, root);
      const [parent, index] = parentAndIndex(path);
      target = [...parent, index + 1];
    }
    txHandle.setLeafMarks(target, patch, root);
    return target;
  };

  const trackLeafParent = (parents: Map<string, Path>, path: Path) => {
    if (path.length > 1) {
      const parent = path.slice(0, -1);
      parents.set(parent.join(','), parent);
    }
  };

  const pruneRedundantEmptyLeaves = (blockPath: Path, root?: string): void => {
    const normRoot = normalizeRoot(root);
    const initial = getNode(blockPath, normRoot);
    if (!isElementNode(initial) || initial.children.length <= 1) {
      return;
    }
    let len = initial.children.length;
    for (let i = len - 1; i >= 0 && len > 1; i -= 1) {
      const block = getNode(blockPath, normRoot);
      if (!isElementNode(block) || block.children.length <= 1) break;
      const child = block.children[i];
      if (!isTextNode(child) || child.text.length > 0) continue;
      const prev = i > 0 ? block.children[i - 1] : undefined;
      const next =
        i + 1 < block.children.length ? block.children[i + 1] : undefined;
      const prevIsInline = isInline(prev);
      const nextIsInline = isInline(next);
      if (
        (!prevIsInline || (next !== undefined && isTextNode(next))) &&
        (!nextIsInline || (prev !== undefined && isTextNode(prev)))
      ) {
        removeNodes(blockPath, i, 1, normRoot);
        len -= 1;
      }
    }
  };

  const coalesceAdjacentLeaves = (
    list: readonly Descendant[]
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of list) {
      if (isTextNode(node)) {
        const prev = out.at(-1);
        if (isTextNode(prev) && hasSameLeafMarks(prev, node)) {
          out[out.length - 1] = { ...prev, text: prev.text + node.text };
        } else {
          out.push(node);
        }
      } else {
        out.push({
          ...node,
          children: coalesceAdjacentLeaves(node.children),
        });
      }
    }
    return out;
  };

  const splitNode = (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    const normRoot = normalizeRoot(root);
    const node = getNode(path, normRoot);
    if (!node) return;
    let targetPath = path;
    let targetPos = position;
    let targetNode: ElementNode | null = isElementNode(node) ? node : null;
    if (isTextNode(node)) {
      splitLeaf(path, position, normRoot);
      if (path.length < 2) return;
      const [blockPath, idx] = parentAndIndex(path);
      const blockNode = getNode(blockPath, normRoot);
      targetPath = blockPath;
      targetPos = idx + 1;
      targetNode = isElementNode(blockNode) ? blockNode : null;
    }
    pushRootStep(
      {
        kind: 'splitNode',
        path: targetPath,
        position: targetPos,
        props: buildSplitBlockProps(targetNode, props),
      },
      normRoot
    );
    const rightPath: Path = [
      ...targetPath.slice(0, -1),
      (targetPath.at(-1) ?? 0) + 1,
    ];
    if (!targetNode || targetNode.children.length > 2) {
      pruneRedundantEmptyLeaves(targetPath, normRoot);
      pruneRedundantEmptyLeaves(rightPath, normRoot);
    }
  };
  const siblingPoint =
    (before: boolean) =>
    (
      target: Path | Descendant | NodeKey | string,
      root?: string
    ): Point | null => {
      const loc = resolveLocationPath(target, root);
      if (!loc?.path.length) return null;
      const normRoot = normalizeRoot(loc.root ?? root);
      const [parent, index] = parentAndIndex(loc.path);
      if (before && index === 0) return null;
      const path = [...parent, index + (before ? -1 : 1)];
      const node = getNode(path, normRoot);
      if (isTextNode(node)) {
        return {
          offset: before ? node.text.length : 0,
          path,
          ...optRoot(normRoot || undefined),
        };
      }
      return before ? findEdgeTextPoint(path, true, normRoot) : null;
    };
  const edgePoint =
    (isLast: boolean) =>
    (
      target?: Path | Descendant | import('./types').NodeKey | string,
      root?: string
    ): Point | null => {
      if (target === undefined) {
        const normRoot = normalizeRoot(root);
        return findEdgeTextPoint([], isLast, normRoot);
      }
      const loc = resolveLocationPath(target, root);
      if (!loc) return null;
      const normRoot = normalizeRoot(loc.root ?? root);
      return findEdgeTextPoint(loc.path, isLast, normRoot);
    };
  const getRecRef = (collection: RecordCollectionRef, id?: string) => {
    const col = getRecordCollection(collection);
    if (id === undefined) return col;
    return col && Object.hasOwn(col, id) ? col[id] : undefined;
  };
  const deleteRecRef = (collection: RecordCollectionRef, id: string) =>
    deleteRecord(resolveCollectionKey(collection), id);
  const setRecRef = (
    collection: RecordCollectionRef,
    id: string,
    value?: unknown
  ) => setRecord(resolveCollectionKey(collection), id, value);

  const insertText = (
    path: Path | string,
    offset?:
      | number
      | {
          readonly at?: Path | Point | Selection | null;
          readonly root?: string;
        },
    text?: string,
    root?: string
  ) => {
    if (isString(path)) {
      insertTextAtSelection(path, isObj(offset) ? offset : undefined);
      return;
    }
    if (!isString(text) || text.length === 0) return;
    spliceText(path, isNumber(offset) ? offset : 0, text, normalizeRoot(root));
  };

  const isTableElementType = (type: string): boolean =>
    type === 'table_grid' || TABLE_BOUNDARY_TYPES.has(type);

  const coversWholeRoot = (
    anchor: Point,
    focus: Point,
    root?: string
  ): boolean => {
    const normRoot = normalizeRoot(root);
    // Clearing all text in a set still leaves its members in place.
    if (isSetContentRoot(normRoot)) return false;
    const rootChildren = getRootChildren(normRoot);
    if (rootChildren.length === 0) return false;
    const firstTop = rootChildren[0];
    if (
      firstTop &&
      isElementNode(firstTop) &&
      activeSchema.isVoid(firstTop.type)
    ) {
      return false;
    }
    const [start, end] = orderRangePoints(anchor, focus);
    const firstPt = findEdgeTextPoint([], false, normRoot);
    const lastPt = findEdgeTextPoint([], true, normRoot);
    if (!firstPt || !lastPt) return false;
    return (
      pathCompare(start.path, firstPt.path) === 0 &&
      start.offset === 0 &&
      pathCompare(end.path, lastPt.path) === 0 &&
      end.offset >= lastPt.offset
    );
  };

  const resetWholeRootBlock = (root?: string): void => {
    const normRoot = normalizeRoot(root);
    const defaultType =
      activeSchema.identity().kind === 'named' &&
      activeSchema.element('paragraph') === undefined &&
      activeSchema.element('p') !== undefined
        ? 'p'
        : 'paragraph';
    const currentChildren = getRootChildren(normRoot);
    if (
      currentChildren.some(
        (child) => isElementNode(child) && isTableElementType(child.type)
      ) &&
      currentChildren.every((child) => collectNodeText(child).length === 0)
    ) {
      removeNodes([], 0, currentChildren.length, normRoot);
      insertNodes(
        [],
        0,
        [{ children: [{ text: '' }], type: defaultType }],
        normRoot
      );
      setCollapsedSelection({ offset: 0, path: [0, 0] }, normRoot);
      return;
    }
    if (getRootChildren(normRoot).length !== 1) return;
    while (true) {
      const top = getNode([0], normRoot);
      if (
        !top ||
        !isElementNode(top) ||
        activeSchema.isVoid(top.type) ||
        isTableElementType(top.type) ||
        top.children.length !== 1 ||
        !isElementNode(top.children[0]) ||
        activeSchema.isInline(top.children[0].type) ||
        activeSchema.isVoid(top.children[0].type)
      ) {
        break;
      }
      txHandle.nodes.unwrap({ at: [0], root: normRoot });
    }
    const kept = getNode([0], normRoot);
    if (
      kept &&
      isElementNode(kept) &&
      !activeSchema.isVoid(kept.type) &&
      !isTableElementType(kept.type) &&
      kept.children.every((c) => isTextNode(c) && c.text.length === 0)
    ) {
      const patch: Record<string, unknown> = {};
      if (kept.type !== defaultType) {
        patch.type = defaultType;
      }
      for (const k of Object.keys(kept)) {
        if (k !== 'children' && k !== 'id' && k !== 'type') {
          patch[k] = undefined;
        }
      }
      if (Object.keys(patch).length > 0) {
        setNodeProps([0], patch, normRoot);
      }
    }
    if (curSel === null) {
      const startPt = findEdgeTextPoint([0], false, normRoot);
      if (startPt) setCollapsedSelection(startPt, normRoot);
    }
  };

  const getEmptyEditableInlinePathAtPoint = (
    at: Point,
    root?: string
  ): Path | null => {
    if (at.offset !== 0 || at.path.length < 2) return null;
    const normRoot = normalizeRoot(root);
    const leaf = getNode(at.path, normRoot);
    if (!isTextNode(leaf) || leaf.text.length > 0) return null;
    const parentPath = at.path.slice(0, -1);
    const parent = getNode(parentPath, normRoot);
    if (!isElementNode(parent)) return null;
    if (
      !activeSchema.isInline(parent.type) ||
      activeSchema.isVoid(parent.type) ||
      params.isNonEditableElement?.(parent.type)
    ) {
      return null;
    }
    return collectNodeText(parent).length === 0 ? parentPath : null;
  };

  const deleteEmptyInline = (pt: Point, root?: string): boolean => {
    const path = getEmptyEditableInlinePathAtPoint(pt, root);
    if (!path) return false;
    const next = txDelete.removeAndSettleInline(path, undefined, root, true);
    if (next) setCollapsedSelection(next, root);
    return true;
  };

  const moveExpandedInlineEdgeDeleteOutside = (
    anchor: Point,
    focus: Point,
    landed: Point,
    root?: string
  ): Point => {
    if (!isRangeExpanded(anchor, focus) || landed.path.length < 2) {
      return landed;
    }
    const normRoot = normalizeRoot(root);
    const [start, end] = orderRangePoints(anchor, focus);
    const parentPath = landed.path.slice(0, -1);
    if (
      pathCompare(start.path.slice(0, -1), parentPath) !== 0 ||
      pathCompare(end.path.slice(0, -1), parentPath) !== 0
    ) {
      return landed;
    }
    const parent = getNode(parentPath, normRoot);
    if (!isInline(parent) || activeSchema.isVoid(parent.type)) {
      return landed;
    }
    const remainingText = collectNodeText(parent);
    if (remainingText.length === 0) return landed;
    const [grandParentPath, inlineIdx] = parentAndIndex(parentPath);
    const before = start.offset === 0 && inlineIdx > 0;
    const after =
      end.offset > start.offset && start.offset >= remainingText.length;
    if (before || after) {
      const edge = findEdgeTextPoint(parentPath, after, normRoot);
      if (edge && !isRangeExpanded(landed, edge)) {
        const path = [...grandParentPath, inlineIdx + (after ? 1 : -1)];
        const sibling = getNode(path, normRoot);
        if (isTextNode(sibling)) {
          return { offset: after ? 0 : sibling.text.length, path };
        }
      }
    }
    return landed;
  };

  const beginSuggestion = () => {
    if (txTags?.has('authored:propose')) return true;
    if (!params.isSuggesting?.()) return false;
    txHandle.authored?.propose?.();
    return true;
  };

  const splitForInsertion = (pt: Point, root?: string): number => {
    const index = pt.path.at(-1) ?? 0;
    const leaf = getNode(pt.path, root);
    if (!isTextNode(leaf) || !leaf.text.length || !(pt.offset > 0)) {
      return index;
    }
    if (pt.offset < leaf.text.length) splitLeaf(pt.path, pt.offset, root);
    return index + 1;
  };

  const insertInlineAtPoint = (
    pt: Point,
    nodes: readonly Descendant[],
    root?: string,
    options?: { readonly select?: boolean }
  ): void => {
    const parentPath = pt.path.slice(0, -1);
    const insertIdx = splitForInsertion(pt, root);
    const parent = getNode(parentPath, root);
    const siblings = isElementNode(parent) ? parent.children : [];
    const nextSib = siblings[insertIdx];
    const toInsert: Descendant[] = [];
    for (const item of options ? nodes : coalesceAdjacentLeaves(nodes)) {
      if (
        (!options || !toInsert.length) &&
        isInline(item) &&
        !isTextNode(toInsert.at(-1) ?? siblings[insertIdx - 1])
      ) {
        toInsert.push({ text: '' });
      }
      toInsert.push(item);
    }
    const last = toInsert.at(-1);
    const lastIndex = insertIdx + toInsert.length - 1;
    const lastPath = [...parentPath, lastIndex];
    const endsInline = isInline(last);
    if (endsInline && !isTextNode(nextSib)) toInsert.push({ text: '' });
    txHandle.insertNodes(parentPath, insertIdx, toInsert, root);
    if (options) {
      const endPt =
        isElementNode(last) && activeSchema.isVoid(last) && !options.select
          ? txHandle.points.after(lastPath, root)
          : findEdgeTextPoint(lastPath, true, root);
      if (
        isTextNode(last) &&
        isTextNode(nextSib) &&
        sameValue(
          copyOwnSafeProps(last, 'text'),
          copyOwnSafeProps(nextSib, 'text')
        )
      ) {
        txHandle.joinNodes([...parentPath, lastIndex + 1], root);
      }
      if (endPt) setCollapsedSelection(endPt, root);
      return;
    }
    const trailingPath = [...parentPath, lastIndex + 1];
    if (
      endsInline &&
      activeSchema.isVoid(last.type) &&
      isTextNode(getNode(trailingPath, root))
    ) {
      setCollapsedSelection({ offset: 0, path: trailingPath }, root);
    } else {
      selectEdge(lastPath, root);
    }
    mergeAdjacentEqualMarkLeaves(
      parentPath,
      root,
      Math.max(1, insertIdx),
      insertIdx + toInsert.length
    );
  };

  const insertInlineSliceAtPoint = (
    pt: Point,
    nodes: readonly Descendant[],
    root?: string
  ) => insertInlineAtPoint(pt, nodes, normalizeRoot(root));

  const adjacentVoidBlock = (pt: Point, root?: string, backward = true) => {
    if (pt.path.length < 2) return null;
    const block = txHandle.nodes.block({ at: pt, root });
    if (!block) return null;
    const [parent, index] = parentAndIndex(block[1]);
    const edge = findEdgeTextPoint(block[1], !backward, root);
    if (!edge || isRangeExpanded(pt, edge) || (backward && !index)) {
      return null;
    }
    const adjacent = [...parent, index + (backward ? -1 : 1)];
    const node = getNode(adjacent, root);
    if (
      !node ||
      !isElementNode(node) ||
      !activeSchema.isVoid(node.type) ||
      !activeSchema.getElementBehavior(node.type).selectable
    ) {
      return null;
    }
    return findEdgeTextPoint(adjacent, backward, root);
  };

  const deleteAndCollapse = (
    { anchor, focus }: { anchor: Point; focus: Point },
    root?: string,
    unhang = true
  ) => {
    const next = txDelete.deleteExpandedTextRange(anchor, focus, root, unhang);
    if (next) {
      setCollapsedSelection(
        moveExpandedInlineEdgeDeleteOutside(anchor, focus, next, root),
        root
      );
    }
  };

  const deleteInDirection = (
    isBackward: boolean,
    opts?: {
      readonly distance?: number;
      readonly root?: string;
      readonly unit?: 'character' | 'line' | 'word';
    }
  ): void => {
    if (!curSel || curSel.kind !== 'text') return;
    const sel = curSel;
    const selRoot = normalizeRoot(sel.root);
    if (opts?.root !== undefined && normalizeRoot(opts.root) !== selRoot) {
      return;
    }
    if (isRangeExpanded(sel.anchor, sel.focus)) {
      deleteAndCollapse(sel, selRoot, false);
      return;
    }
    const unit = opts?.unit ?? 'character';
    const distance = Math.max(1, opts?.distance ?? 1);
    if (unit === 'character' && distance === 1) {
      const block = txHandle.nodes.block({ at: sel.anchor, root: selRoot });
      if (block && activeSchema.isVoid(block[0].type)) {
        const [parent, index] = parentAndIndex(block[1]);
        txHandle.nodes.remove({ at: block[1], root: selRoot });
        const point =
          findEdgeTextPoint(block[1], false, selRoot) ??
          (index > 0
            ? findEdgeTextPoint([...parent, index - 1], true, selRoot)
            : null);
        if (point) setCollapsedSelection(point, selRoot);
        return;
      }
      const adjacent = adjacentVoidBlock(sel.anchor, selRoot, isBackward);
      if (adjacent) {
        setCollapsedSelection(adjacent, selRoot);
        return;
      }
      if (deleteEmptyInline(sel.anchor, selRoot)) return;
    }
    txDelete.deleteAtPoint(sel.anchor, selRoot, true, {
      distance,
      reverse: isBackward,
      unit,
    });
  };

  const nodesEqual = (
    a: Descendant | undefined,
    b: Descendant | undefined
  ): boolean => {
    if (a === b) return true;
    if (a === undefined || b === undefined) return false;
    if (!isElementNode(a) || !isElementNode(b)) {
      return sameValue(a, b);
    }
    if (a.type !== b.type || a.children.length !== b.children.length) {
      return false;
    }
    const ignoreId = b.id === undefined;
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    for (const k of aKeys) {
      if (k === 'children' || (ignoreId && k === 'id')) continue;
      if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
    }
    for (const k of bKeys) {
      if (k === 'children' || (ignoreId && k === 'id')) continue;
      if (!Object.hasOwn(a, k)) return false;
    }
    for (let i = 0; i < a.children.length; i += 1) {
      if (!nodesEqual(a.children[i], b.children[i])) return false;
    }
    return true;
  };
  const getDiffNodeId = (n: Descendant): string | null => {
    if (!isElementNode(n)) return null;
    const id = nonEmptyString(n.id);
    if (id) return id;
    const shapeId = nonEmptyString(n.shapeId);
    return shapeId ? `shapeId:${shapeId}` : null;
  };
  const patchElementInPlace = (
    path: Path,
    prevEl: ElementNode,
    nextEl: ElementNode,
    root: string
  ): void => {
    const ignoreId = nextEl.id === undefined;
    const propPatch: Record<string, unknown> = {};
    let hasPropPatch = false;
    const prevRec = prevEl as Readonly<Record<string, unknown>>;
    const nextRec = nextEl as Readonly<Record<string, unknown>>;
    for (const k of Object.keys(prevRec)) {
      if (k === 'children' || (ignoreId && k === 'id')) continue;
      if (!Object.hasOwn(nextRec, k)) {
        propPatch[k] = undefined;
        hasPropPatch = true;
      }
    }
    for (const k of Object.keys(nextRec)) {
      if (k === 'children' || (ignoreId && k === 'id')) continue;
      if (!Object.hasOwn(prevRec, k) || !sameValue(prevRec[k], nextRec[k])) {
        propPatch[k] = nextRec[k];
        hasPropPatch = true;
      }
    }
    if (hasPropPatch) {
      txHandle.setNodeProps(path, propPatch, root);
    }
    diffChildList(
      path,
      (i) => prevEl.children[i],
      prevEl.children.length,
      nextEl.children,
      root,
      true
    );
  };
  const diffChildList = (
    parentPath: Path,
    getPrev: (index: number) => Descendant | undefined,
    prevLen: number,
    nextList: readonly Descendant[],
    root: string | undefined,
    allowInPlacePatch: boolean
  ): void => {
    const nextLen = nextList.length;
    let prefix = 0;
    const minLen = Math.min(prevLen, nextLen);
    while (prefix < minLen && nodesEqual(getPrev(prefix), nextList[prefix])) {
      prefix += 1;
    }
    let suffix = 0;
    const maxSuffix = minLen - prefix;
    while (
      suffix < maxSuffix &&
      nodesEqual(getPrev(prevLen - 1 - suffix), nextList[nextLen - 1 - suffix])
    ) {
      suffix += 1;
    }
    const removeCount = prevLen - prefix - suffix;
    const insertSlice = nextList.slice(prefix, nextLen - suffix);
    if (removeCount === 0 && insertSlice.length === 0) return;
    let handledWithMoves = false;
    if (
      removeCount > 0 &&
      insertSlice.length > 0 &&
      removeCount <= 512 &&
      insertSlice.length <= 512
    ) {
      const oldSpan: Descendant[] = [];
      for (let i = 0; i < removeCount; i += 1) {
        const node = getPrev(prefix + i);
        if (node !== undefined) oldSpan.push(node);
      }
      const usedOld = new Set<number>();
      const matchForInsert = new Array<number>(insertSlice.length).fill(-1);
      const matchNeedsPatch = new Set<number>();
      const matchSpan = (mode: 'exact' | 'content' | 'patch') => {
        for (
          let j = 0;
          j < insertSlice.length && usedOld.size < oldSpan.length;
          j += 1
        ) {
          if (matchForInsert[j] !== -1) continue;
          const target = insertSlice[j];
          const id = mode === 'content' ? null : getDiffNodeId(target);
          if (mode !== 'content' && id === null) continue;
          for (let i = 0; i < oldSpan.length; i += 1) {
            if (usedOld.has(i)) continue;
            const prev = oldSpan[i];
            if (id !== null && getDiffNodeId(prev) !== id) continue;
            if (mode === 'patch') matchNeedsPatch.add(j);
            else if (!nodesEqual(prev, target)) continue;
            usedOld.add(i);
            matchForInsert[j] = i;
            break;
          }
        }
      };
      matchSpan('exact');
      matchSpan('content');
      if (allowInPlacePatch && root !== undefined) {
        matchSpan('patch');
        if (oldSpan.length === insertSlice.length) {
          for (let j = 0; j < insertSlice.length; j += 1) {
            if (matchForInsert[j] !== -1 || usedOld.has(j)) continue;
            const cand = oldSpan[j];
            const target = insertSlice[j];
            if (!isElementNode(cand) || !isElementNode(target)) continue;
            const candId = getDiffNodeId(cand);
            const targetId = getDiffNodeId(target);
            if (candId !== null && targetId !== null && candId !== targetId) {
              continue;
            }
            usedOld.add(j);
            matchForInsert[j] = j;
            matchNeedsPatch.add(j);
          }
        }
      }
      if (usedOld.size) {
        handledWithMoves = true;
        const liveIds: number[] = [];
        for (let i = 0; i < oldSpan.length; i += 1) liveIds.push(i);
        let k = liveIds.length - 1;
        while (k >= 0) {
          if (!usedOld.has(liveIds[k])) {
            let runStart = k;
            while (runStart > 0 && !usedOld.has(liveIds[runStart - 1])) {
              runStart -= 1;
            }
            const runLen = k - runStart + 1;
            txHandle.removeNodes(parentPath, prefix + runStart, runLen, root);
            liveIds.splice(runStart, runLen);
            k = runStart - 1;
          } else {
            k -= 1;
          }
        }
        for (let j = 0; j < insertSlice.length; j += 1) {
          const matchedOldId = matchForInsert[j];
          if (matchedOldId !== -1) {
            const curPos = liveIds.indexOf(matchedOldId);
            if (curPos !== -1 && curPos !== j) {
              txHandle.moveNode(
                [...parentPath, prefix + curPos],
                [...parentPath, prefix + j],
                root,
                root
              );
              const [moved] = liveIds.splice(curPos, 1);
              liveIds.splice(j, 0, moved);
            }
          } else {
            txHandle.insertNodes(
              parentPath,
              prefix + j,
              [insertSlice[j]],
              root
            );
            liveIds.splice(j, 0, -1);
          }
        }
        if (allowInPlacePatch && root !== undefined) {
          for (let j = 0; j < insertSlice.length; j += 1) {
            if (!matchNeedsPatch.has(j)) continue;
            const matchedOldId = matchForInsert[j];
            if (matchedOldId === -1) continue;
            patchElementInPlace(
              [...parentPath, prefix + j],
              oldSpan[matchedOldId] as ElementNode,
              insertSlice[j] as ElementNode,
              root
            );
          }
        }
      }
    }
    if (!handledWithMoves) {
      if (removeCount > 0) {
        txHandle.removeNodes(parentPath, prefix, removeCount, root);
      }
      if (insertSlice.length > 0) {
        txHandle.insertNodes(parentPath, prefix, insertSlice, root);
      }
    }
  };

  const acceptsMarks = (path: Path, root?: string) => {
    const parent = getNode(path.slice(0, -1), root);
    return (
      !parent ||
      !isElementNode(parent) ||
      activeSchema.nodes.get(parent.type)?.marks?.length !== 0
    );
  };
  const copyWithRoots = (
    nodes: readonly Descendant[],
    fork?: Map<string, string>
  ): Descendant[] => {
    const used = new Set(Object.keys(curValue.roots ?? {}));
    if (fork) for (const key of fork.values()) used.add(key);
    const copies: Array<readonly [string, Descendant[]]> = [];
    const retainedLists = fork
      ? undefined
      : new Set(nodes.filter(isElementNode).map((node) => node.listId));
    const nestedLists = new Map<string, string>();
    const copyList = (list: readonly Descendant[]): Descendant[] =>
      list.map((item) => {
        if (!isElementNode(item)) return cloneValue(item);
        const copy = cloneValue(item);
        let { listId } = copy;
        if (retainedLists && isString(listId) && !retainedLists.has(listId)) {
          const id = nestedLists.get(listId) ?? `list_${allocateElementId()}`;
          nestedLists.set(listId, id);
          listId = id;
        }
        const refs = copy.childRoots;
        let childRoots: Record<string, string | undefined> | undefined;
        if (isObj(refs)) {
          for (const [slot, ref] of Object.entries(refs)) {
            if (
              !isString(ref) ||
              !isSafeObjectKey(ref) ||
              isSharedChildRootSlot(copy.type, slot)
            ) {
              continue;
            }
            const source = readRootSafe(curValue.roots, ref);
            if (!source) continue;
            let key = fork?.get(ref);
            if (!key) {
              key = reserveRootKey(used, ref);
              fork?.set(ref, key);
              const children = applyCopyPropertyPolicies(copyList(source));
              copies.push([
                key,
                fork ? children : remapShapeIdsInRoot(children),
              ]);
            }
            childRoots ??= { ...refs };
            childRoots[slot] = key;
          }
        }
        return {
          ...copy,
          ...(listId !== copy.listId ? { listId } : {}),
          ...(childRoots ? { childRoots } : {}),
          children: copyList(copy.children),
        };
      });
    const result = applyCopyPropertyPolicies(copyList(nodes));
    for (const [key, children] of copies) createRoot(key, children);
    return result;
  };

  const txHandle: Transaction = {
    anchor: () => null,
    authored: {
      propose: (opts?: Readonly<Record<string, unknown>>) => {
        assertOpen();
        (txTags ??= new Set<string>()).add('authored:propose');
        const id = nonEmptyString(opts?.id);
        if (id) return id;
        const used = new Set<string>();
        const sugs = curValue.records?.suggestions;
        if (isObj(sugs)) {
          for (const k of Object.keys(sugs)) used.add(k);
        }
        const collectIds = (nodes: readonly Descendant[]): void => {
          for (const n of nodes) {
            const marks = (n as { readonly authored?: unknown }).authored;
            if (Array.isArray(marks)) {
              for (const m of marks) {
                if (!isObj(m)) continue;
                const rec = m;
                for (const field of ['change', 'groupId', 'id']) {
                  const val = nonEmptyString(rec[field]);
                  if (val) used.add(val);
                }
              }
            }
            if (isElementNode(n) && n.children.length > 0) {
              collectIds(n.children);
            }
          }
        };
        collectIds(curValue.children);
        if (curValue.roots) {
          for (const rNodes of Object.values(curValue.roots)) {
            if (Array.isArray(rNodes)) collectIds(rNodes);
          }
        }
        const rawActor = nonEmptyString(opts?.authorId)
          ?.replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 16);
        const prefix = rawActor ? `authored_${rawActor}_` : 'authored_';
        for (let attempt = 0; attempt < 32; attempt += 1) {
          const nonce =
            globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 12) ??
            `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
          const candidate = `${prefix}${nonce}`;
          if (!used.has(candidate)) return candidate;
        }
        return `${prefix}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      },
    },
    blocks: {
      duplicate: (opts?: {
        readonly to?: Path;
        readonly at?: Path | Point | Selection | NodeKey | string;
        readonly root?: string;
        readonly select?: boolean;
        readonly [key: string]: unknown;
      }) => {
        const curSelRoot = explicitRootOf(curSel);
        const atRec =
          opts?.at && typeof opts.at === 'object' && !Array.isArray(opts.at)
            ? (opts.at as {
                readonly anchor?: { readonly path?: Path };
                readonly kind?: unknown;
                readonly path?: Path;
                readonly paths?: readonly Path[];
                readonly root?: string;
              })
            : undefined;
        let root = normalizeRoot(opts?.root ?? atRec?.root ?? curSelRoot);
        let targetPaths: readonly Path[] = [];
        if (Array.isArray(opts?.at) && opts.at.length > 0) {
          targetPaths = [opts.at as Path];
        } else if (isString(opts?.at)) {
          const found = resolveLocationPath(opts.at, opts.root);
          if (found?.path.length) {
            ({ root } = found);
            targetPaths = [found.path];
          }
        } else if (
          atRec?.kind === 'node' &&
          Array.isArray(atRec.paths) &&
          atRec.paths.length > 0
        ) {
          targetPaths = atRec.paths;
        } else if (Array.isArray(atRec?.path) && atRec.path.length > 0) {
          targetPaths = [atRec.path.slice()];
        } else if (
          Array.isArray(atRec?.anchor?.path) &&
          atRec.anchor.path.length > 0
        ) {
          targetPaths = [[atRec.anchor.path[0]]];
        } else if (curSel?.kind === 'node' && curSel.paths.length > 0) {
          targetPaths = curSel.paths;
        } else if (curSel?.kind === 'text' && curSel.anchor.path.length > 0) {
          targetPaths = [[curSel.anchor.path[0]]];
        }
        const dedupedPaths = dedupeNodeSelectionPaths(targetPaths);
        const nodesToDup: Descendant[] = [];
        for (const p of dedupedPaths) {
          const n = getNode(p, root);
          if (n) nodesToDup.push(n);
        }
        if (nodesToDup.length === 0) return false;
        const lastPath = dedupedPaths.at(-1);
        if (!lastPath) return false;
        const parentPath = (opts?.to ?? lastPath).slice(0, -1);
        const index = opts?.to?.at(-1) ?? (lastPath.at(-1) ?? 0) + 1;

        if (
          root &&
          !parentPath.length &&
          nodesToDup.every((n) => isString(n.shapeId))
        ) {
          const owner = params.editor as Editor | undefined;
          const board = owner?.kit.pluginsByKey.get('board');
          if (board && owner) {
            const ids = nodesToDup.map((n) => String(n.shapeId));
            const reader = owner.plugin(board.handle).read as {
              slice: (ids: string[]) => unknown;
            };
            const slice = reader.slice(ids);
            if (slice) {
              const ops = txHandle.plugin(board.handle) as {
                insertCopy: (
                  slice: unknown,
                  opts: { board: string }
                ) => string[] | undefined;
              };
              const at = getRootChildren(root).length;
              return ops.insertCopy(slice, { board: root })?.length
                ? [at]
                : false;
            }
          }
        }
        const clonedNodes = copyWithRoots(nodesToDup);
        txHandle.insertNodes(parentPath, index, clonedNodes, root);
        const editor = params.editor as
          | import('./editor-types').Editor
          | undefined;
        const ink = editor?.kit.pluginsByKey.get('ink');
        if (ink && !root) {
          const inserted = clonedNodes.map((_, offset) =>
            getNode([...parentPath, index + offset], root)
          );
          txHandle.plugin(ink.handle).duplicateBlocks?.(nodesToDup, inserted);
        }
        const insertedPath: Path = [...parentPath, index];
        if (opts?.select) selectEdge(insertedPath, root, false);
        return insertedPath;
      },
      insert: (
        nodes: Descendant | readonly Descendant[],
        opts?: {
          readonly after?: Path | NodeKey | string;
          readonly at?: Path | Point | Selection | NodeKey | string;
          readonly before?: Path | NodeKey | string;
          readonly replaceEmpty?: boolean;
          readonly root?: string;
          readonly select?: boolean;
          readonly [key: string]: unknown;
        }
      ) => {
        const list = Array.isArray(nodes) ? nodes : [nodes];
        if (list.length === 0) return false;
        const ref = opts?.after ?? opts?.before ?? opts?.at;
        const resolvedRoot = resolveTxTarget(
          opts?.root ??
            (Array.isArray(ref) &&
            curSel?.kind === 'text' &&
            opts?.at === undefined
              ? curSel.root
              : undefined),
          ref
        );
        if (resolvedRoot === INVALID_ROOT) return false;
        const loc =
          ref === undefined
            ? undefined
            : resolveLocationPath(ref, resolvedRoot);
        if (ref !== undefined && !loc) return false;
        const root = loc?.root ?? resolvedRoot;
        if (isRangeLike(ref) && !getNode(ref.focus.path, root)) return false;
        const implicit =
          ref === undefined && matchingTextSelection(opts?.root, root);
        let path = loc?.path ?? (implicit ? implicit.anchor.path : undefined);
        if (path && opts?.at === undefined) {
          const node = getNode(path, root);
          if (!node) return false;
          if (isTextNode(node)) path = path.slice(0, -1);
        }
        const parentPath = path?.slice(0, -1) ?? [];
        const current = path ? getNode(path, root) : null;
        const candidate = list[0];
        const empty =
          current &&
          isElementNode(current) &&
          current.children.every((c) => isTextNode(c) && !c.text);
        const after = opts?.before === undefined && opts?.at === undefined;
        const replace = after && (opts?.replaceEmpty ?? Boolean(implicit));
        const same =
          empty &&
          list.length === 1 &&
          isElementNode(candidate) &&
          current.type === candidate.type &&
          current.listType === candidate.listType;
        if (
          path &&
          same &&
          replace &&
          opts?.reuse !== false &&
          opts?.replaceEmpty === true &&
          !activeSchema.isVoid(current)
        ) {
          const { children: _children, type: _type, ...props } = candidate;
          if (Object.keys(props).length) {
            txHandle.setNodeProps(path, props, root);
          }
          if (opts.select) {
            const pt = txHandle.points.start(path, root);
            if (pt) txHandle.selection.set(pt);
          }
          return path;
        }
        const replacedEmpty = Boolean(
          replace &&
          empty &&
          current.type === 'paragraph' &&
          (!current.listType || opts?.reuse !== false)
        );
        const index = path
          ? (path.at(-1) ?? 0) + (after && !replacedEmpty ? 1 : 0)
          : getRootChildren(root).length;
        if (parentPath.length) {
          const parent = getNode(parentPath, root);
          if (
            !parent ||
            !isElementNode(parent) ||
            !activeSchema.canPlace(list, { parent, replace: replacedEmpty })
          ) {
            return false;
          }
        }
        const hadSelInReplaced = Boolean(
          replacedEmpty &&
          curSel?.kind === 'text' &&
          curSel.anchor.path.length > 0 &&
          pathCompare(curSel.anchor.path.slice(0, parentPath.length + 1), [
            ...parentPath,
            index,
          ]) === 0
        );
        if (replacedEmpty) {
          txHandle.removeNodes(parentPath, index, 1, root);
        }
        txHandle.insertNodes(parentPath, index, list, root);
        const insertedPath: Path = [...parentPath, index];
        if (opts?.select || hadSelInReplaced) {
          selectEdge(insertedPath, root, false);
        }
        return insertedPath;
      },
      reset: (opts?: {
        readonly at?: unknown;
        readonly root?: string;
        readonly unset?: string | readonly string[];
      }) => {
        let root = normalizeRoot(
          opts?.root ?? explicitRootOf(opts?.at) ?? explicitRootOf(curSel)
        );
        let at = opts?.at;
        const selection = nodeSelectionAt(at);
        let matched: Array<readonly [ElementNode, Path]>;
        if (selection && (at !== undefined || selection.paths.length)) {
          const seen = new Set<string>();
          matched = [];
          for (const path of selection.paths) {
            for (const entry of txHandle.nodes.blocks({
              at: path,
              mode: 'lowest',
              root,
            })) {
              const key = entry[1].join(',');
              if (!seen.has(key)) {
                seen.add(key);
                matched.push(entry);
              }
            }
          }
        } else {
          if (isString(at) || isNumber(at)) {
            const loc = resolveLocationPath(at, root);
            if (!loc) return false;
            ({ root, path: at } = loc);
          }
          matched = txHandle.nodes.blocks({
            at: at as NodeLocation,
            mode: 'lowest',
            root,
          });
        }
        if (matched.length === 0) return false;
        const defaultType = getDefaultBlockType();
        const unsetKeys: string[] =
          opts?.unset === undefined
            ? []
            : Array.isArray(opts.unset)
              ? opts.unset.filter((k): k is string => isString(k))
              : isString(opts.unset)
                ? [opts.unset]
                : [];
        const getRequiredPrefixSlot = (path: Path) => {
          const idx = path.at(-1);
          if (idx === undefined) return undefined;
          if (path.length === 1) {
            return activeSchema.rootConstraint?.prefix[idx];
          }
          const parent = getNode(path.slice(0, -1), root);
          if (!isElementNode(parent)) return undefined;
          return activeSchema.nodes.get(parent.type)?.contentPrefix?.[idx];
        };
        for (const [, path] of matched) {
          if (getRequiredPrefixSlot(path)) continue;
          if (path.length > 1) {
            const parent = getNode(path.slice(0, -1), root);
            if (
              parent &&
              isElementNode(parent) &&
              !activeSchema.allowsElementType(parent.type, defaultType)
            ) {
              return false;
            }
          }
        }
        for (const [node, path] of matched) {
          const prefixSlot = getRequiredPrefixSlot(path);
          const targetType = prefixSlot ? prefixSlot.type : defaultType;
          const patch: Record<string, unknown> = {};
          if (node.type !== targetType) {
            patch.type = targetType;
          }
          if (prefixSlot) {
            for (const [pk, pv] of Object.entries(prefixSlot.properties)) {
              if ((node as Record<string, unknown>)[pk] !== pv) {
                patch[pk] = pv;
              }
            }
          }
          for (const k of unsetKeys) {
            if (
              k !== 'type' &&
              k !== 'children' &&
              !(prefixSlot && Object.hasOwn(prefixSlot.properties, k)) &&
              Object.hasOwn(node, k)
            ) {
              patch[k] = undefined;
            }
          }
          if (Object.keys(patch).length > 0) {
            txHandle.setNodeProps(path, patch, root);
          }
        }
        return true;
      },
      set: (
        props: Readonly<Record<string, unknown>>,
        opts?: {
          readonly at?: Path | Point | Selection | NodeKey | string;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
        }
      ) => {
        const root = normalizeRoot(opts?.root ?? explicitRootOf(curSel));
        if (Array.isArray(opts?.at)) {
          txHandle.setNodeProps(opts.at, props, root);
          return true;
        }
        if (isString(opts?.at)) {
          const found = txHandle.nodes.get(opts.at, { root });
          if (found) {
            txHandle.setNodeProps(found[1], props, root);
            return true;
          }
        }
        const targets: Path[] = [];
        const sel =
          opts?.at && typeof opts.at === 'object' && 'anchor' in opts.at
            ? (opts.at as Selection)
            : curSel;
        if (sel?.kind === 'node' && sel.paths.length > 0) {
          for (const p of sel.paths) targets.push(p);
        } else if (sel?.kind === 'text') {
          const matchedBlocks = txHandle.nodes.blocks({
            at: sel,
            match: opts?.match as
              | ((node: ElementNode, path: Path) => boolean)
              | undefined,
            mode: 'lowest',
            root,
          });
          for (const [, p] of matchedBlocks) {
            targets.push(p);
          }
        }
        if (targets.length === 0) return false;
        for (const p of targets) {
          txHandle.setNodeProps(p, props, root);
        }
        return true;
      },
    },
    break: {
      exit: (opts?: {
        readonly at?: Path | Point | Selection | null;
        readonly before?: boolean;
        readonly defaultType?: string;
        readonly match?: (node: ElementNode, path: Path) => boolean;
        readonly root?: string;
      }): boolean => {
        let startPath: Path | null = null;
        let selRoot = normalizeRoot(opts?.root);
        if (Array.isArray(opts?.at)) {
          startPath = opts.at;
          if (selRoot === undefined) {
            selRoot = getSelectionRoot(curSel);
          }
        } else if (opts?.at !== undefined && opts.at !== null) {
          const pt = resolveActiveTextPoint(opts.at, opts.root);
          if (pt) {
            startPath = pt.path;
            selRoot = pt.root;
          } else if (
            typeof opts.at === 'object' &&
            'kind' in opts.at &&
            opts.at.kind === 'node' &&
            opts.at.paths.length > 0
          ) {
            startPath = opts.at.paths[0];
            if (selRoot === undefined) {
              selRoot = getSelectionRoot(opts.at);
            }
          }
        } else if (curSel?.kind === 'node' && curSel.paths.length > 0) {
          startPath = curSel.paths[0];
          if (selRoot === undefined) {
            selRoot = getSelectionRoot(curSel);
          }
        } else {
          const pt = resolveActiveTextPoint(undefined, opts?.root);
          if (pt) {
            startPath = pt.path;
            selRoot = pt.root;
          }
        }
        if (!startPath || startPath.length === 0) return false;

        const defaultType = opts?.defaultType ?? getDefaultBlockType();

        const directNode = getNode(startPath, selRoot);
        const leafBlockPath =
          isElementNode(directNode) && !activeSchema.isInline(directNode.type)
            ? startPath
            : enclosingBlock(startPath, selRoot);
        const parentBlockStatus = (
          path: Path
        ): 'allowed' | 'disallowed' | 'full' => {
          if (path.length <= 1) {
            if (
              (selRoot === undefined || selRoot === 'main') &&
              !activeSchema.allowsElementType('root', defaultType)
            ) {
              return 'disallowed';
            }
            if (
              (selRoot === undefined || selRoot === 'main') &&
              isNumber(activeSchema.rootMax) &&
              getRootChildren(selRoot).length >= activeSchema.rootMax
            ) {
              return 'full';
            }
            return 'allowed';
          }
          const parent = getNode(path.slice(0, -1), selRoot);
          if (!isElementNode(parent)) return 'disallowed';
          if (!activeSchema.allowsElementType(parent.type, defaultType)) {
            return 'disallowed';
          }
          const parentSchema = activeSchema.element(parent.type) as
            | { readonly contentMax?: number }
            | undefined;
          if (
            isNumber(parentSchema?.contentMax) &&
            parent.children.length >= parentSchema.contentMax
          ) {
            return 'full';
          }
          return 'allowed';
        };
        const match = isFunction(opts?.match);
        let exitedPath: Path | null = null;
        const depth = leafBlockPath.length;
        for (let i = match || depth <= 1 ? depth : depth - 1; i >= 1; i -= 1) {
          const cand = leafBlockPath.slice(0, i);
          if (match) {
            const node = getNode(cand, selRoot);
            if (!isElementNode(node) || !opts.match(node, cand)) continue;
          }
          const status = parentBlockStatus(cand);
          if (status === 'allowed') {
            exitedPath = cand;
            break;
          }
          if (!match && status === 'full') return false;
        }
        if (!exitedPath) return false;
        if (!getNode(exitedPath, selRoot)) return false;
        const parentPath = exitedPath.slice(0, -1);
        const idx = exitedPath.at(-1) ?? 0;
        const insertIdx = opts?.before ? idx : idx + 1;
        txHandle.insertNodes(
          parentPath,
          insertIdx,
          [{ children: [{ text: '' }], type: defaultType }],
          selRoot
        );
        const insertedPath: Path = [...parentPath, insertIdx];
        selectBlockStart(insertedPath, selRoot);
        return true;
      },
      insert: (opts?: {
        readonly at?: Path | Point | Selection | null;
        readonly root?: string;
        readonly splitReset?: { readonly unset?: readonly string[] };
      }) => {
        const pt = resolveActiveTextPoint(opts?.at, opts?.root);
        if (!pt) return;
        const selRoot = pt.root;
        const crossesBlocks =
          !opts?.at &&
          curSel?.kind === 'text' &&
          pathCompare(
            curSel.anchor.path.slice(0, -1),
            curSel.focus.path.slice(0, -1)
          ) !== 0;
        let splitPt: Point = { offset: pt.offset, path: pt.path };
        if (!opts?.at && curSel?.kind === 'text') {
          const isExpanded = isRangeExpanded(curSel.anchor, curSel.focus);
          if (isExpanded) {
            const collapsed = txDelete.deleteExpandedTextRange(
              curSel.anchor,
              curSel.focus,
              curSel.root
            );
            if (!collapsed) return;
            splitPt = collapsed;
          }
        }
        const blockPath = splitPt.path.length
          ? enclosingBlock(splitPt.path, selRoot)
          : [0];
        const nextBlockPath: Path = [
          ...blockPath.slice(0, -1),
          (blockPath.at(-1) ?? 0) + 1,
        ];
        const owner = getNode(blockPath, selRoot);
        if (owner && isElementNode(owner) && activeSchema.isVoid(owner.type)) {
          txHandle.break.exit({ at: blockPath, root: selRoot });
          return;
        }
        const exit =
          owner &&
          isElementNode(owner) &&
          activeSchema.nodes.get(owner.type)?.isolating;
        if (splitPt.path.length > blockPath.length + 1) {
          const inlinePath = splitPt.path.slice(0, blockPath.length + 1);
          const inlineIdx = inlinePath.at(-1) ?? 0;
          const leaf = getNode(splitPt.path, selRoot);
          const blockChildCount = isElementNode(owner)
            ? owner.children.length
            : 0;
          if (
            leaf &&
            isTextNode(leaf) &&
            splitPt.offset > 0 &&
            splitPt.offset < leaf.text.length
          ) {
            txHandle.splitLeaf(splitPt.path, splitPt.offset, selRoot);
            let curPath = splitPt.path;
            while (curPath.length > blockPath.length) {
              const [parentPath, idx] = parentAndIndex(curPath);
              txHandle.splitNode(parentPath, idx + 1, undefined, selRoot);
              curPath = parentPath;
            }
          } else {
            const before = isTextNode(leaf) && splitPt.offset === 0;
            const index = before ? inlineIdx : inlineIdx + 1;
            if (before ? index === 0 : index >= blockChildCount) {
              const [parent, blockIndex] = parentAndIndex(blockPath);
              const type = isElementNode(owner) ? owner.type : 'paragraph';
              txHandle.insertNodes(
                parent,
                blockIndex + (before ? 0 : 1),
                [{ children: [{ text: '' }], type }],
                selRoot
              );
            } else {
              txHandle.splitNode(blockPath, index, undefined, selRoot);
            }
          }
        } else {
          txHandle.splitNode(splitPt.path, splitPt.offset, undefined, selRoot);
        }
        const task = getNode(blockPath, selRoot);
        const resetTask =
          task &&
          isElementNode(task) &&
          task.listType === 'task' &&
          task.checked === true;
        if (resetTask || opts?.splitReset) {
          // A replacement may already have collapsed the selected tasks into
          // an empty one. Only a surviving tail keeps the original check.
          const tail = getNode(nextBlockPath, selRoot);
          const atStart =
            !crossesBlocks &&
            splitPt.offset === 0 &&
            tail &&
            isElementNode(tail) &&
            tail.children.some(
              (child) => isElementNode(child) || child.text.length > 0
            ) &&
            splitPt.path.slice(blockPath.length).every((index) => index === 0);
          const at = atStart ? blockPath : nextBlockPath;
          if (resetTask) txHandle.setNodeProps(at, { checked: false }, selRoot);
          if (opts?.splitReset) {
            txHandle.blocks.reset({
              at,
              root: selRoot,
              unset: opts.splitReset.unset,
            });
          }
        }
        if (exit) {
          const next = getNode(nextBlockPath, selRoot);
          const parent =
            blockPath.length > 1
              ? getNode(blockPath.slice(0, -1), selRoot)
              : null;
          const type =
            parent && isElementNode(parent)
              ? activeSchema.nodes.get(parent.type)?.defaultChild
              : activeSchema.rootConstraint?.remainderDefault?.type;
          if (next && isElementNode(next)) {
            txHandle.nodes.replace(
              { type: type ?? 'paragraph', children: next.children },
              { at: nextBlockPath, root: selRoot }
            );
          }
        }
        selectBlockStart(nextBlockPath, selRoot);
      },
    },
    children: getRootChildren,
    command: () => false,
    createRoot,
    deleteRecord,
    deleteRoot,
    deleteText: (path, offset, length, root) => {
      if (length <= 0) return;
      const normRoot = normalizeRoot(root);
      const leaf = getNode(path, normRoot);
      if (!isTextNode(leaf)) {
        throw new Error(`Expected text at [${path.join(',')}]`);
      }
      const removed = leaf.text.slice(offset, offset + length);
      if (removed.length === 0) return;
      pushRootStep(
        { insert: '', kind: 'spliceText', offset, path, removed },
        normRoot
      );
    },
    dom: {},
    effects: {
      emit: (type: unknown, value: unknown) => {
        assertOpen();
        (emittedEffects ??= []).push({ type, value });
      },
    },
    getField: <T>(field: {
      readonly collab?: string;
      readonly initial: () => T;
      readonly key?: string;
      readonly persist?: {
        readonly decode?: (raw: unknown) => T;
        readonly encode?: (value: T) => unknown;
      };
    }): T => {
      const key = isString(field.key) ? field.key : undefined;
      if (key && (field.persist !== undefined || field.collab === 'shared')) {
        return field.persist || field.collab === 'shared'
          ? readPersistedStateField(curValue, key, field, 'transaction')
          : field.initial();
      }
      if (stagedFields?.has(field)) {
        return stagedFields.get(field) as T;
      }
      if (params.stateFields?.has(field)) {
        return params.stateFields.get(field) as T;
      }
      return field.initial();
    },
    getValue,
    insertNode: (path, node, root) => {
      const [parentPath, index] = parentAndIndex(path);
      txHandle.insertNodes(parentPath, index, [node], root);
    },
    insertNodes,
    insertText,
    joinNodes: (path, root) => {
      const idx = path.at(-1);
      if (idx === undefined || idx <= 0) return;
      const normRoot = normalizeRoot(root);
      const prevPath = [...path.slice(0, -1), idx - 1];
      const prevNode = getNode(prevPath, normRoot);
      const curNode = getNode(path, normRoot);
      if (!prevNode || !curNode) return;
      const pushJoin = (
        p: Path,
        position: number,
        src: Descendant,
        exclude: string
      ) =>
        pushRootStep(
          {
            kind: 'joinNodes',
            path: p,
            position,
            prevProps: copyOwnSafeProps(src, exclude),
          },
          normRoot
        );
      if (isElementNode(curNode)) {
        const pos = isElementNode(prevNode) ? prevNode.children.length : 0;
        pushJoin(path, pos, curNode, 'children');
        if (pos > 0) {
          const merged = getNode(prevPath, normRoot);
          if (isElementNode(merged)) {
            const left = merged.children[pos - 1];
            const right = merged.children[pos];
            if (
              left &&
              right &&
              isTextNode(left) &&
              isTextNode(right) &&
              hasSameLeafMarks(left, right)
            ) {
              pushJoin([...prevPath, pos], left.text.length, right, 'text');
            }
          }
        }
      } else if (isTextNode(prevNode) && isTextNode(curNode)) {
        pushJoin(path, prevNode.text.length, curNode, 'text');
      }
    },
    moveNode,
    pushStep,
    removeNodes,
    setLeafMarks,
    setMeta,
    setNodeProps,
    setRecord,
    setSelection,
    setStoredMarks,
    splitLeaf,
    splitNode,
    get steps() {
      return Object.freeze(recordedSteps.slice());
    },
    history: {
      isolate: () => {
        mergeFlag = false;
        (txTags ??= new Set<string>()).add('history-isolate');
      },
      merge: () => {
        mergeFlag = true;
      },
      newBatch: () => {
        mergeFlag = false;
      },
      restore: (snapshot) => {
        assertOpen();
        return (
          (params.editor as Editor | undefined)
            ?.getPort(HistoryReplayPort)
            ?.restore?.(snapshot) ?? false
        );
      },
      skip: () => {
        saveFlag = false;
      },
      withoutMerging: (fn: () => void) => {
        mergeFlag = false;
        fn();
      },
      withoutSaving: (fn: () => void) => {
        saveFlag = false;
        fn();
      },
    },
    key: (node?: unknown) => {
      if (Array.isArray(node)) {
        const target = getNode(node);
        return target && params.getNodeKey ? params.getNodeKey(target) : '';
      }
      if (node && typeof node === 'object' && params.getNodeKey) {
        return params.getNodeKey(node);
      }
      return '';
    },
    marks: {
      add: (
        keyOrMap: string | Readonly<Record<string, unknown>>,
        value: unknown = true
      ) => {
        const patch: Record<string, unknown> = isString(keyOrMap)
          ? { [keyOrMap]: value }
          : { ...keyOrMap };
        const cells = selectedCells(curSel, getNode);
        if (cells) {
          for (const at of cells.paths) {
            txHandle.nodes.set(patch, {
              at,
              match: (node: Descendant, path: Path) =>
                isTextNode(node) && acceptsMarks(path, cells.root),
              root: cells.root,
            });
          }
          return;
        }
        const patchStoredMarks = (
          next: Record<string, unknown>,
          hadLeafMarks = false
        ) => {
          for (const [key, mark] of Object.entries(patch)) {
            if (mark === undefined) delete next[key];
            else next[key] = mark;
          }
          txHandle.setStoredMarks(
            Object.keys(next).length || hadLeafMarks ? next : null
          );
        };
        if (curSel?.kind !== 'text') {
          patchStoredMarks({ ...curStoredMarks });
          return;
        }
        const sel = curSel;
        const cmp = pathCompare(sel.anchor.path, sel.focus.path);
        const backward =
          cmp > 0 || (cmp === 0 && sel.anchor.offset > sel.focus.offset);
        const start = backward ? sel.focus : sel.anchor;
        const end = backward ? sel.anchor : sel.focus;
        if (
          cmp === 0 &&
          !acceptsMarks(start.path, sel.root) &&
          !Object.hasOwn(patch, 'authored')
        ) {
          return;
        }
        if (cmp === 0 && start.offset === end.offset) {
          if (start.path.length >= 2) {
            const parent = getNode(start.path.slice(0, -1), sel.root);
            if (
              parent &&
              isElementNode(parent) &&
              activeSchema.nodes.get(parent.type)?.markableVoid
            ) {
              txHandle.setLeafMarks(start.path, patch, sel.root);
              return;
            }
          }
          const leaf = getNode(start.path, sel.root);
          const marks = isTextNode(leaf) ? extractLeafMarks(leaf) : {};
          patchStoredMarks(
            curStoredMarks === null ? marks : Object.assign({}, curStoredMarks),
            Object.keys(marks).length > 0
          );
          return;
        }
        const selectMarkedRange = (first: Point, last: Point) => {
          txHandle.setSelection({
            anchor: backward ? last : first,
            focus: backward ? first : last,
            kind: 'text',
            ...optRoot(sel.root),
          });
        };
        if (cmp === 0) {
          const leaf = getNode(start.path, sel.root);
          if (!isTextNode(leaf)) return;
          const from = Math.max(0, Math.min(start.offset, leaf.text.length));
          const to = Math.max(from, Math.min(end.offset, leaf.text.length));
          const targetPath = markLeafRange(
            start.path,
            leaf.text.length,
            from,
            to,
            patch,
            sel.root
          );
          const nextStart: Point = { offset: 0, path: targetPath };
          const nextEnd: Point = { offset: to - from, path: targetPath };
          selectMarkedRange(nextStart, nextEnd);
          mergeAdjacentEqualMarkLeaves(targetPath.slice(0, -1), sel.root);
          return;
        }
        const startLeaf = getNode(start.path, sel.root);
        const endLeaf = getNode(end.path, sel.root);
        const shouldSplit = (point: Point, leaf: Descendant | null) =>
          acceptsMarks(point.path, sel.root) &&
          isTextNode(leaf) &&
          point.offset > 0 &&
          point.offset < leaf.text.length;
        const splitEnd = shouldSplit(end, endLeaf);
        const splitStart = shouldSplit(start, startLeaf);
        const startAtEnd = Boolean(
          !splitStart &&
          acceptsMarks(start.path, sel.root) &&
          startLeaf &&
          isTextNode(startLeaf) &&
          startLeaf.text.length > 0 &&
          start.offset >= startLeaf.text.length
        );
        if (splitEnd) {
          txHandle.splitLeaf(end.path, end.offset, sel.root);
        }
        if (splitStart) {
          txHandle.splitLeaf(start.path, start.offset, sel.root);
        }
        const nextStartPath: Path = splitStart
          ? [...start.path.slice(0, -1), (start.path.at(-1) ?? 0) + 1]
          : start.path;
        const nextEndPath: Path =
          splitStart &&
          start.path.length === end.path.length &&
          start.path.slice(0, -1).every((v, i) => v === end.path[i])
            ? [...end.path.slice(0, -1), (end.path.at(-1) ?? 0) + 1]
            : end.path;
        const leavesToMark: Path[] = [];
        for (const [n, p] of txHandle.nodes.entries({ root: sel.root })) {
          if (!isTextNode(n)) continue;
          const cmpS = pathCompare(p, nextStartPath);
          const cmpE = pathCompare(p, nextEndPath);
          if (cmpS < 0 || cmpE > 0) continue;
          if (cmpS === 0 && startAtEnd) continue;
          if (cmpE === 0 && end.offset === 0) continue;
          if (acceptsMarks(p, sel.root) || Object.hasOwn(patch, 'authored')) {
            leavesToMark.push(p);
          }
        }
        const touchedParents = new Map<string, Path>();
        for (const lp of leavesToMark) {
          txHandle.setLeafMarks(lp, patch, sel.root);
          trackLeafParent(touchedParents, lp);
        }
        if (splitStart || splitEnd) {
          const nextStartPt: Point = splitStart
            ? { offset: 0, path: nextStartPath }
            : start;
          const nextEndPt: Point = { offset: end.offset, path: nextEndPath };
          selectMarkedRange(nextStartPt, nextEndPt);
        }
        for (const parentPath of touchedParents.values()) {
          mergeAdjacentEqualMarkLeaves(parentPath, sel.root);
        }
      },
      remove: (key: string) => {
        if (curSel?.kind !== 'text' && !selectedCells(curSel, getNode)) {
          if (curStoredMarks) {
            const next = { ...curStoredMarks };
            delete next[key];
            txHandle.setStoredMarks(Object.keys(next).length > 0 ? next : null);
          }
          return;
        }
        txHandle.marks.add({ [key]: undefined });
      },
      set: (
        path: Path,
        marks: Readonly<Record<string, unknown>>,
        root?: string
      ) => txHandle.setLeafMarks(path, marks, root),
      setStored: (marks: Readonly<Record<string, unknown>> | null) =>
        txHandle.setStoredMarks(marks),
      toggle: (key: string, value: unknown = true) => {
        if (!curSel || curSel.kind !== 'text') {
          const isActive = curStoredMarks?.[key] === value;
          if (isActive) {
            txHandle.marks.remove(key);
          } else {
            txHandle.marks.add(key, value);
          }
          return;
        }
        const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
        if (cmp === 0 && curSel.anchor.offset === curSel.focus.offset) {
          if (
            key !== 'authored' &&
            !acceptsMarks(curSel.anchor.path, curSel.root)
          ) {
            return;
          }
          const leaf =
            curStoredMarks === null
              ? getNode(curSel.anchor.path, curSel.root)
              : null;
          const baseMarks: Record<string, unknown> = isTextNode(leaf)
            ? extractLeafMarks(leaf)
            : Object.assign({}, curStoredMarks);
          if (baseMarks[key] === value) {
            delete baseMarks[key];
          } else {
            baseMarks[key] = value;
          }
          txHandle.setStoredMarks(baseMarks);
          return;
        }
        const [start, end] = orderRangePoints(curSel.anchor, curSel.focus);
        let activeLeaf: Descendant | null = getNode(start.path, curSel.root);
        if (
          cmp !== 0 &&
          activeLeaf &&
          isTextNode(activeLeaf) &&
          activeLeaf.text.length > 0 &&
          (start.offset >= activeLeaf.text.length ||
            !acceptsMarks(start.path, curSel.root))
        ) {
          for (const [n, p] of txHandle.nodes.entries({
            at: curSel,
            root: curSel.root,
          })) {
            if (!isTextNode(n)) continue;
            const cmpS = pathCompare(p, start.path);
            const cmpE = pathCompare(p, end.path);
            if (cmpS <= 0 || cmpE > 0 || !acceptsMarks(p, curSel.root)) {
              continue;
            }
            if (cmpE === 0 && end.offset === 0) continue;
            activeLeaf = n;
            break;
          }
        }
        const isActive = Boolean(
          isTextNode(activeLeaf) && activeLeaf[key] === value
        );
        if (isActive) {
          txHandle.marks.remove(key);
        } else {
          txHandle.marks.add(key, value);
        }
      },
    },
    nodes: {
      above: (opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
        readonly type?: unknown;
      }) => {
        const match = opts?.match;
        const targetTypes = extractFilterNodeTypes(opts?.type);
        const rawAt = opts?.at;
        const targetRoot = resolveTxTarget(opts?.root, rawAt);
        if (targetRoot === INVALID_ROOT) return undefined;
        const at: Path = Array.isArray(rawAt)
          ? rawAt
          : isRangeLike(rawAt)
            ? rawAt.anchor.path
            : isPointLike(rawAt)
              ? rawAt.path
              : rawAt === undefined
                ? (matchingTextSelection(opts?.root, targetRoot)?.anchor.path ??
                  [])
                : [];
        return findAncestor(getNode, at, targetRoot, targetTypes, match);
      },
      block: (opts?: {
        readonly at?: any;
        readonly match?: (node: ElementNode, path: Path) => boolean;
        readonly mode?: 'all' | 'highest' | 'lowest';
        readonly root?: string;
      }) => txHandle.nodes.blocks({ mode: opts?.mode ?? 'lowest', ...opts })[0],
      blocks: (opts?: {
        readonly at?: any;
        readonly match?: (node: ElementNode, path: Path) => boolean;
        readonly mode?: 'all' | 'highest' | 'lowest';
        readonly root?: string;
      }) =>
        collectBlocks({
          at: opts?.at === undefined ? curSel : opts.at,
          getNode,
          getRootChildren,
          match: opts?.match,
          mode: opts?.mode,
          root: normalizeRoot(
            opts?.root ?? explicitRootOf(opts?.at) ?? getSelectionRoot(curSel)
          ),
          schema: activeSchema,
        }),
      byId: (id: string, root?: string) => {
        const normRoot = normalizeRoot(root);
        for (const [node, path] of txHandle.nodes.entries({ root: normRoot })) {
          if (isElementNode(node) && node.id === id) {
            return {
              key: params.getNodeKey ? params.getNodeKey(node) : id,
              node,
              path,
              ...optRoot(normRoot),
            };
          }
        }
        return undefined;
      },
      entries: function* nodeEntries(opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
        readonly type?: unknown;
      }) {
        const match = opts?.match;
        const targetTypes = extractFilterNodeTypes(opts?.type);
        const rawAt = opts?.at;
        let scopePath: Path | null = null;
        let bounds: readonly [Path, Path] | null = null;
        let effectiveRoot = opts?.root;
        if (Array.isArray(rawAt)) {
          scopePath = rawAt.length > 0 ? (rawAt as Path) : null;
        } else if (isString(rawAt) || isNumber(rawAt)) {
          const loc = resolveLocationPath(rawAt, effectiveRoot);
          if (!loc) return;
          scopePath = loc.path.length > 0 ? loc.path : null;
          effectiveRoot = loc.root;
        } else if (rawAt && typeof rawAt === 'object') {
          if (effectiveRoot === undefined) {
            effectiveRoot = explicitRootOf(rawAt);
          }
          bounds = queryBounds(rawAt);
        }
        const rangeStart = bounds?.[0];
        const rangeEnd = bounds?.[1];
        function* walk(
          nodes: readonly Descendant[],
          prefix: Path
        ): IterableIterator<readonly [Descendant, Path]> {
          const depth = prefix.length;
          let minI = 0;
          let maxI = nodes.length - 1;
          if (scopePath !== null && depth < scopePath.length) {
            const targetIdx = scopePath[depth];
            if (targetIdx < 0 || targetIdx >= nodes.length) return;
            minI = targetIdx;
            maxI = targetIdx;
          } else if (rangeStart && rangeEnd) {
            if (pathIsAncestor(prefix, rangeStart)) {
              minI = Math.max(0, rangeStart[depth]);
            }
            if (pathIsAncestor(prefix, rangeEnd)) {
              maxI = Math.min(nodes.length - 1, rangeEnd[depth]);
            }
          }
          for (let i = minI; i <= maxI; i += 1) {
            const n = nodes[i];
            const p = [...prefix, i];
            const inScope = scopePath
              ? pathStartsWith(p, scopePath)
              : intersectsRange(p, bounds);
            const matchesType =
              !targetTypes || (isElementNode(n) && targetTypes.has(n.type));
            if (inScope && matchesType && (!match || match(n, p))) {
              yield [n, p] as const;
            }
            if (isElementNode(n)) {
              if (
                rangeEnd &&
                p.length >= rangeEnd.length &&
                pathCompare(p, rangeEnd) >= 0
              ) {
                continue;
              }
              yield* walk(n.children, p);
            }
          }
        }
        yield* walk(getRootChildren(effectiveRoot), []);
      } as TxNodesHelper['entries'],
      find: (opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
      }) => {
        const effectiveOpts =
          opts?.at === undefined &&
          curSel?.kind === 'text' &&
          (opts?.root === undefined ||
            normalizeRoot(opts.root) === normalizeRoot(curSel.root))
            ? { ...opts, at: curSel }
            : opts;
        const iter = txHandle.nodes.entries(effectiveOpts)[Symbol.iterator]();
        const first = iter.next();
        return first.done ? undefined : first.value;
      },
      get: ((
        at?: Path | Selection | import('./types').NodeKey | Descendant | string,
        opts?: string | Record<string, unknown>
      ) => {
        const root = isString(opts) ? opts : explicitRootOf(opts);
        const loc = resolveLocationPath(at, normalizeRoot(root));
        if (!loc) return undefined;
        const found = getNode(loc.path, loc.root);
        return found ? ([found, loc.path] as const) : undefined;
      }) as TxNodesHelper['get'],
      insert: (
        nodes: Descendant | readonly Descendant[],
        opts?: {
          readonly at?: any;
          readonly root?: string;
          readonly select?: boolean;
        }
      ) => {
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const targetRoot = resolveTxTarget(opts?.root, opts?.at);
        if (targetRoot === INVALID_ROOT) return;
        const isPointInput = isPointLike(opts?.at);
        const sel = matchingTextSelection(opts?.root, targetRoot);
        const isImplicitTextSel = opts?.at === undefined && sel !== null;
        const loc =
          opts?.at !== undefined
            ? resolveLocationPath(opts.at, targetRoot)
            : sel !== null
              ? { path: sel.anchor.path, root: targetRoot }
              : {
                  path: [getRootChildren(targetRoot).length],
                  root: targetRoot,
                };
        if (!loc || loc.path.length === 0 || !list.length) return;
        const insertAt = (parent: Path, index: number) => {
          txHandle.insertNodes(parent, index, list, loc.root);
          if (opts?.select) {
            selectEdge([...parent, index + list.length - 1], loc.root);
          }
        };
        const insertingBlock = list.some(
          (n) => isElementNode(n) && !activeSchema.isInline(n.type)
        );
        if (
          (isPointInput || isImplicitTextSel) &&
          insertingBlock &&
          loc.path.length >= 2
        ) {
          let at: Path = loc.path;
          let hoisted = false;
          const { schema } = params;
          while (at.length > 1) {
            const parentPath = at.slice(0, -1);
            const parent = getNode(parentPath, loc.root);
            if (!isElementNode(parent)) break;
            if (
              !parent.children.some(isTextNode) &&
              schema?.isBlockContent(parent.type) !== false &&
              !list.some(
                (n) =>
                  isElementNode(n) &&
                  schema?.allowsElementType(parent.type, n.type) === false
              )
            ) {
              break;
            }
            at = parentPath;
            hoisted = true;
          }
          const [parentPath, blockIdx] = parentAndIndex(at);
          const ptOffset = isPointInput
            ? ((opts?.at as { readonly offset?: number } | undefined)?.offset ??
              0)
            : sel?.kind === 'text'
              ? sel.anchor.offset
              : 0;
          if (
            isPointInput &&
            at.length === loc.path.length - 1 &&
            isTextNode(getNode(loc.path, loc.root)) &&
            canInsertNodesAt(parentPath, list, loc.root)
          ) {
            txHandle.splitNode(loc.path, ptOffset, undefined, loc.root);
            insertAt(parentPath, blockIdx + 1);
            return;
          }
          const insertIdx =
            hoisted && ptOffset === 0 ? blockIdx : blockIdx + (hoisted ? 1 : 0);
          insertAt(parentPath, insertIdx);
          return;
        }
        if (isImplicitTextSel && !insertingBlock && list.some(isInline)) {
          const [start] = orderRangePoints(sel.anchor, sel.focus);
          if (!canInsertNodesAt(start.path.slice(0, -1), list, targetRoot)) {
            return;
          }
          const proposing = beginSuggestion();
          let pt: Point = start;
          if (isRangeExpanded(sel.anchor, sel.focus)) {
            if (proposing) {
              txHandle.slice.delete({ at: sel });
              const collapsed = txHandle.selection();
              if (collapsed?.kind !== 'text') return;
              pt = collapsed.anchor;
            } else {
              const collapsed = txDelete.deleteExpandedTextRange(
                sel.anchor,
                sel.focus,
                targetRoot
              );
              if (!collapsed) return;
              pt = collapsed;
            }
          }
          insertInlineAtPoint(pt, list, targetRoot, opts ?? {});
          return;
        }
        const [parentPath, index] = parentAndIndex(loc.path);
        insertAt(parentPath, index);
      },
      merge: (opts?: { readonly at?: Path; readonly root?: string }) => {
        const targetRoot = resolveTxTarget(opts?.root, opts?.at);
        if (targetRoot === INVALID_ROOT) return;
        const sel = matchingTextSelection(opts?.root, targetRoot);
        const at =
          opts?.at ?? (sel !== null ? sel.anchor.path.slice(0, 1) : undefined);
        if (!at || at.length === 0 || (at.at(-1) ?? 0) === 0) return;
        txHandle.joinNodes(at, targetRoot);
      },
      move: (opts?: {
        readonly at?: Path;
        readonly fromRoot?: string;
        readonly root?: string;
        readonly to?: Path;
        readonly toRoot?: string;
      }) => {
        if (!opts?.at || !opts?.to) return;
        const fromRoot = normalizeRoot(opts.fromRoot ?? opts.root);
        const toRoot = normalizeRoot(opts.toRoot ?? opts.root);
        if (!getNode(opts.at, fromRoot)) return;
        if (toRoot !== undefined && !readRootSafe(curValue.roots, toRoot)) {
          return;
        }
        if (fromRoot === toRoot && pathStartsWith(opts.to, opts.at)) {
          return;
        }
        let adjustedTo = opts.to;
        if (
          fromRoot === toRoot &&
          opts.at.length > 0 &&
          opts.to.length > opts.at.length
        ) {
          const [fromParent, fromIdx] = parentAndIndex(opts.at);
          if (
            pathStartsWith(opts.to, fromParent) &&
            fromIdx < opts.to[fromParent.length]
          ) {
            const copy = [...opts.to];
            copy[fromParent.length] -= 1;
            adjustedTo = copy;
          }
        }
        moveNode(opts.at, adjustedTo, fromRoot, toRoot);
      },
      remove: (opts?: { readonly at?: any; readonly root?: string }) => {
        const removeSinglePath = (path: Path, targetRoot?: string) => {
          if (path.length === 0 || !getNode(path, targetRoot)) return;
          const [parentPath, idx] = parentAndIndex(path);
          const prevSel = curSel;
          const hadSelectionInParent =
            parentPath.length > 0 &&
            prevSel?.kind === 'text' &&
            normalizeRoot(prevSel.root) === normalizeRoot(targetRoot) &&
            (pathIsAncestor(parentPath, prevSel.anchor.path) ||
              pathIsAncestor(parentPath, prevSel.focus.path));
          txHandle.removeNodes(parentPath, idx, 1, targetRoot);
          if (parentPath.length > 0) {
            mergeAdjacentEqualMarkLeaves(parentPath, targetRoot);
          } else if (getRootChildren(targetRoot).length === 0) {
            const fallbackBlock = activeSchema.createDefaultChild('root');
            if (isElementNode(fallbackBlock)) {
              txHandle.insertNodes([], 0, [fallbackBlock], targetRoot);
              const startPt = findEdgeTextPoint([0], false, targetRoot) ?? {
                offset: 0,
                path: [0, 0],
              };
              setCollapsedSelection(startPt, targetRoot);
            }
          }
          if (hadSelectionInParent) {
            pendingEmptyRepairForceSel.add(
              `${normalizeRoot(targetRoot) ?? ''}:${parentPath.join(',')}`
            );
          }
        };
        const rawAt = opts?.at;
        const nodeSel = nodeSelectionAt(rawAt);
        if (nodeSel) {
          const targetRoot = normalizeRoot(nodeSel.root ?? opts?.root);
          const deduped = dedupeNodeSelectionPaths(nodeSel.paths);
          for (let i = deduped.length - 1; i >= 0; i -= 1) {
            removeSinglePath(deduped[i], targetRoot);
          }
          return;
        }
        if (rawAt === undefined && curSel?.kind === 'text') {
          const targetRoot = normalizeRoot(curSel.root ?? opts?.root);
          const selectedBlocks = txHandle.nodes.blocks({
            at: curSel,
            mode: 'lowest',
            ...optRoot(targetRoot),
          });
          if (selectedBlocks.length > 0) {
            for (let i = selectedBlocks.length - 1; i >= 0; i -= 1) {
              removeSinglePath(selectedBlocks[i][1], targetRoot);
            }
            return;
          }
        }
        const loc = resolveNodeTarget(rawAt, normalizeRoot(opts?.root));
        if (loc?.path.length) removeSinglePath(loc.path, loc.root);
      },
      replace: (
        nodes: Descendant | readonly Descendant[],
        opts?: {
          readonly at?: any;
          readonly root?: string;
          readonly foldIntoInsert?: boolean;
        }
      ) => {
        const loc = resolveLocationPath(opts?.at, normalizeRoot(opts?.root));
        if (!loc || loc.path.length === 0) return;
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const [parentPath, idx] = parentAndIndex(loc.path);
        const removed = getNode(loc.path, loc.root);
        if (
          removed &&
          params.ids &&
          !params.isSuggesting?.() &&
          canInsertNodesAt(parentPath, list, loc.root) &&
          !isUnknownPreserveSchema(activeSchema)
        ) {
          pushRootStep(
            {
              kind: 'spliceChildren',
              index: idx,
              insert: stampElementIds(list),
              removed: [removed],
              path: parentPath,
            },
            loc.root
          );
          if (opts?.foldIntoInsert && list.length === 1) {
            // Omit transient clipboard data from both the forward and inverse history.
            const replacement = recordedSteps.at(-1);
            let i = recordedSteps.length - 2;
            while (i >= 0 && recordedSteps[i].kind === 'setSelection') i -= 1;
            const prior = recordedSteps[i];
            if (
              prior?.kind === 'spliceChildren' &&
              replacement?.kind === 'spliceChildren' &&
              prior.root === replacement.root &&
              pathCompare(prior.path, parentPath) === 0 &&
              nodesEqual(prior.insert[idx - prior.index], removed)
            ) {
              const insert = prior.insert.slice();
              insert[idx - prior.index] = replacement.insert[0];
              recordedSteps[i] = { ...prior, insert };
              recordedSteps.pop();
            }
          }
          if (curValue.roots) {
            collectExclusiveChildRoots(
              [removed],
              (removedChildRootCandidates ??= new Set())
            );
          }
        } else {
          txHandle.removeNodes(parentPath, idx, 1, loc.root);
          txHandle.insertNodes(parentPath, idx, list, loc.root);
        }
        if (parentPath.length > 0) {
          mergeAdjacentEqualMarkLeaves(parentPath, loc.root);
        }
      },
      replaceChildren: (nodes, opts) => {
        const loc = resolveLocationPath(
          opts?.at ?? [],
          normalizeRoot(opts?.root)
        );
        if (!loc) return;
        const { path: at, root: normRoot } = loc;
        const startIdx = opts?.index ?? 0;
        const existing = childrenAt(at, normRoot).length;
        const avail = Math.max(0, existing - startIdx);
        const removeCount =
          opts?.count !== undefined ? Math.min(opts.count, avail) : avail;
        if (
          opts?.preserveKeys &&
          removeCount === nodes.length &&
          nodes.every((node, i) =>
            nodesEqual(
              getNode([...at, startIdx + i], normRoot) ?? undefined,
              node
            )
          )
        ) {
          return;
        }
        if (removeCount > 0) {
          txHandle.removeNodes(at, startIdx, removeCount, normRoot);
        }
        if (nodes.length > 0) {
          const afterRemoveCount = childrenAt(at, normRoot).length;
          const keptDeleted = Math.max(
            0,
            afterRemoveCount - (existing - removeCount)
          );
          txHandle.insertNodes(at, startIdx + keptDeleted, nodes, normRoot);
        }
      },
      set: (
        props: Readonly<Record<string, unknown>>,
        opts?: {
          readonly at?: any;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
          readonly split?: boolean;
          readonly type?: string;
        }
      ) => {
        const normRoot = normalizeRoot(opts?.root);
        if (opts?.type && opts.at === undefined) {
          const cells = selectedCells(curSel, getNode);
          if (cells && (opts.root === undefined || cells.root === normRoot)) {
            for (const at of cells.paths) {
              txHandle.nodes.set(props, {
                at,
                match: (node: Descendant, path: Path) =>
                  isElementNode(node) &&
                  node.type === opts.type &&
                  (!opts.match || opts.match(node, path)),
                root: cells.root,
              });
            }
            return;
          }
        }
        if (opts?.type && isRangeLike(opts.at)) {
          for (const [, path] of txHandle.nodes.blocks({
            at: opts.at,
            root: normRoot,
            type: opts.type,
          })) {
            txHandle.setNodeProps(path, props, normRoot);
          }
          return;
        }
        if (opts?.split === true && isRangeLike(opts.at)) {
          const rangeAt = opts.at;
          const rangeRoot = normalizeRoot(
            opts.root ??
              explicitRootOf(rangeAt) ??
              explicitRootOf(rangeAt.anchor)
          );
          const [start, end] = orderRangePoints(rangeAt.anchor, rangeAt.focus);
          if (pathCompare(start.path, end.path) === 0) {
            if (end.offset > start.offset) {
              const leaf = getNode(start.path, rangeRoot);
              if (
                leaf &&
                isTextNode(leaf) &&
                (!opts.match || opts.match(leaf, start.path))
              ) {
                const targetPath = markLeafRange(
                  start.path,
                  leaf.text.length,
                  Math.max(0, start.offset),
                  Math.min(end.offset, leaf.text.length),
                  props,
                  rangeRoot
                );
                if (targetPath.length > 1) {
                  mergeAdjacentEqualMarkLeaves(
                    targetPath.slice(0, -1),
                    rangeRoot
                  );
                }
              }
            }
            return;
          }
          const leaves: Path[] = [];
          for (const [n, p] of txHandle.nodes.entries({ root: rangeRoot })) {
            if (!isTextNode(n)) continue;
            if (pathCompare(p, start.path) < 0) continue;
            if (pathCompare(p, end.path) > 0) break;
            if (opts.match && !opts.match(n, p)) continue;
            leaves.push(p);
          }
          const touchedParents = new Map<string, Path>();
          for (let i = leaves.length - 1; i >= 0; i -= 1) {
            const p = leaves[i];
            const leaf = getNode(p, rangeRoot);
            if (!isTextNode(leaf)) continue;
            const atEnd = pathCompare(p, end.path) === 0;
            const atStart = pathCompare(p, start.path) === 0;
            if (
              (atEnd && end.offset <= 0) ||
              (atStart && start.offset >= leaf.text.length)
            ) {
              continue;
            }
            const target = markLeafRange(
              p,
              leaf.text.length,
              atStart ? start.offset : 0,
              atEnd ? end.offset : leaf.text.length,
              props,
              rangeRoot
            );
            trackLeafParent(touchedParents, target);
          }
          for (const parentP of touchedParents.values()) {
            mergeAdjacentEqualMarkLeaves(parentP, rangeRoot);
          }
          return;
        }
        if (opts?.match && opts?.at !== undefined) {
          let resolvedAt = opts.at;
          let matchedRoot = normalizeRoot(
            opts.root ??
              (Array.isArray(opts.at) ? undefined : explicitRootOf(opts.at))
          );
          if (isString(opts.at) || isNumber(opts.at)) {
            const loc = resolveLocationPath(opts.at, matchedRoot);
            if (!loc) return;
            resolvedAt = loc.path;
            matchedRoot = loc.root;
          }
          const matchedEntries = Array.from(
            txHandle.nodes.entries({
              at: resolvedAt,
              match: opts.match,
              root: matchedRoot,
            })
          );
          const touchedParents = new Map<string, Path>();
          for (let i = matchedEntries.length - 1; i >= 0; i -= 1) {
            const [n, p] = matchedEntries[i];
            if (isTextNode(n)) {
              txHandle.setLeafMarks(p, props, matchedRoot);
              trackLeafParent(touchedParents, p);
            } else {
              txHandle.setNodeProps(p, props, matchedRoot);
            }
          }
          for (const parentP of touchedParents.values()) {
            mergeAdjacentEqualMarkLeaves(parentP, matchedRoot);
          }
          return;
        }
        const setAt = (path: Path, root?: string) => {
          const text = isTextNode(getNode(path, root));
          txHandle.setNodeProps(path, props, root);
          if (text && path.length > 1) {
            mergeAdjacentEqualMarkLeaves(path.slice(0, -1), root);
          }
        };
        if (opts?.match && opts?.at === undefined) {
          const hit = resolveWrapTarget({ match: opts.match, root: normRoot });
          if (hit) setAt(hit.at, hit.targetRoot);
          return;
        }
        const loc = resolveNodeTarget(opts?.at, normRoot);
        if (loc) setAt(loc.path, loc.root);
      },
      some: (opts?: TxNodeQueryOptions) => {
        const effectiveOpts =
          opts && opts.at === undefined && curSel?.kind === 'text'
            ? { ...opts, at: curSel }
            : opts;
        return !txHandle.nodes.entries(effectiveOpts).next().done;
      },
      split: (opts?: {
        readonly always?: boolean;
        readonly at?: any;
        readonly position?: number;
        readonly root?: string;
      }) => {
        const rawAt = opts?.at;
        const pt =
          rawAt &&
          typeof rawAt === 'object' &&
          !Array.isArray(rawAt) &&
          'path' in rawAt &&
          'offset' in rawAt
            ? (rawAt as Point & { readonly root?: string })
            : rawAt &&
                typeof rawAt === 'object' &&
                !Array.isArray(rawAt) &&
                'anchor' in rawAt &&
                rawAt.anchor
              ? ({
                  ...(rawAt.anchor as Point),
                  ...(isString(rawAt.root)
                    ? { root: rawAt.root as string }
                    : {}),
                } as Point & { readonly root?: string })
              : rawAt === undefined && curSel?.kind === 'text'
                ? ({
                    ...curSel.anchor,
                    ...optRoot(curSel.root),
                  } as Point & { readonly root?: string })
                : null;
        if (pt && pt.path.length >= 2) {
          const splitRoot = normalizeRoot(opts?.root ?? pt.root);
          const blockPath = pt.path.slice(0, -1);
          const leafIdx = pt.path.at(-1) ?? 0;
          const leaf = getNode(pt.path, splitRoot);
          if (isTextNode(leaf)) {
            if (pt.offset > 0 && pt.offset < leaf.text.length) {
              txHandle.splitLeaf(pt.path, pt.offset, splitRoot);
              txHandle.splitNode(blockPath, leafIdx + 1, undefined, splitRoot);
            } else {
              const blockNode = getNode(blockPath, splitRoot);
              const childCount = isElementNode(blockNode)
                ? blockNode.children.length
                : 1;
              const trailingEmptyAfterElement =
                pt.offset === 0 &&
                leaf.text.length === 0 &&
                leafIdx > 0 &&
                leafIdx === childCount - 1 &&
                blockNode &&
                isElementNode(blockNode) &&
                isElementNode(blockNode.children[leafIdx - 1]);
              const splitPos =
                pt.offset === 0 && !trailingEmptyAfterElement
                  ? leafIdx
                  : leafIdx + 1;
              if (splitPos >= childCount || splitPos <= 0) {
                const [parentPath, blockIdx] = parentAndIndex(blockPath);
                const type = isElementNode(blockNode)
                  ? blockNode.type
                  : 'paragraph';
                txHandle.insertNodes(
                  parentPath,
                  blockIdx + (splitPos >= childCount ? 1 : 0),
                  [{ children: [{ text: '' }], type }],
                  splitRoot
                );
              } else {
                txHandle.splitNode(blockPath, splitPos, undefined, splitRoot);
              }
            }
            return;
          }
        }
        if (!Array.isArray(rawAt)) return;
        txHandle.splitNode(
          rawAt as Path,
          opts?.position ?? 0,
          undefined,
          opts?.root
        );
      },
      toArray: (opts?: TxNodeQueryOptions) =>
        Array.from(txHandle.nodes.entries(opts)),
      unset: (
        keys: string | readonly string[],
        opts?: {
          readonly at?: any;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
          readonly split?: boolean;
          readonly type?: string;
        }
      ) => {
        const patch: Record<string, unknown> = {};
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          patch[k] = undefined;
        }
        if (
          opts?.split === true ||
          opts?.match !== undefined ||
          (opts?.type &&
            opts.at === undefined &&
            selectedCells(curSel, getNode))
        ) {
          txHandle.nodes.set(patch, opts);
          return;
        }
        const loc = resolveLocationPath(opts?.at, normalizeRoot(opts?.root));
        if (!loc) return;
        const targetNode = getNode(loc.path, loc.root);
        const isTextTarget = isTextNode(targetNode);
        txHandle.setNodeProps(loc.path, patch, loc.root);
        if (isTextTarget && loc.path.length > 1) {
          mergeAdjacentEqualMarkLeaves(loc.path.slice(0, -1), loc.root);
        }
      },
      unwrap: (
        opts?: TxPathOpts & {
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly split?: boolean;
        }
      ) => {
        if (opts?.split && !opts.at) {
          const hit = resolveWrapTarget(opts);
          if (!hit) return false;
          const { at, target, targetRoot } = hit;
          if (
            !isElementNode(target) ||
            (opts.match && !opts.match(target, at))
          ) {
            return false;
          }
          const sel = matchingTextSelection(opts.root, targetRoot);
          if (sel) {
            const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
            const startIdx = pathIsAncestor(at, startPt.path)
              ? startPt.path[at.length]
              : 0;
            const endIdx = pathIsAncestor(at, endPt.path)
              ? endPt.path[at.length]
              : target.children.length - 1;
            if (startIdx > 0 || endIdx < target.children.length - 1) {
              const before = target.children.slice(0, startIdx);
              const middle = target.children.slice(startIdx, endIdx + 1);
              const after = target.children.slice(endIdx + 1);
              const replacement: Descendant[] = [
                ...(before.length > 0
                  ? [{ ...cloneValue(target), children: cloneValue(before) }]
                  : []),
                ...cloneValue(middle),
                ...(after.length > 0
                  ? [{ ...cloneValue(target), children: cloneValue(after) }]
                  : []),
              ];
              const prevSel = curSel;
              const [parentPath, idx] = parentAndIndex(at);
              const beforeCount = before.length > 0 ? 1 : 0;
              removeNodes(parentPath, idx, 1, targetRoot);
              if (replacement.length > 0) {
                insertNodes(parentPath, idx, replacement, targetRoot);
              }
              remapTextSelectionIfCleared(
                prevSel,
                targetRoot,
                (p) => pathIsAncestor(at, p),
                (p) => {
                  const childIdx = p[at.length];
                  if (childIdx < startIdx) {
                    return [
                      ...parentPath,
                      idx,
                      childIdx,
                      ...p.slice(at.length + 1),
                    ];
                  }
                  if (childIdx <= endIdx) {
                    return [
                      ...parentPath,
                      idx + beforeCount + (childIdx - startIdx),
                      ...p.slice(at.length + 1),
                    ];
                  }
                  return [
                    ...parentPath,
                    idx + beforeCount + middle.length,
                    childIdx - endIdx - 1,
                    ...p.slice(at.length + 1),
                  ];
                }
              );
              return true;
            }
          }
        }
        return replaceWrapNode(
          opts,
          (target, at) =>
            isElementNode(target) && (!opts?.match || opts.match(target, at))
              ? cloneValue(target.children)
              : null,
          pathIsAncestor,
          (at, parentPath, idx, p) => [
            ...parentPath,
            idx + p[at.length],
            ...p.slice(at.length + 1),
          ]
        );
      },
      wrap: (
        wrapper: ElementNode,
        opts?: TxPathOpts & {
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly replace?: boolean;
          readonly split?: boolean;
        }
      ) => {
        if (opts?.split && activeSchema.isInline(wrapper.type) && !opts.at) {
          const targetRoot = resolveTxTarget(opts.root, undefined);
          if (targetRoot === INVALID_ROOT) return false;
          const findBlockOf = (path: Path) => enclosingBlock(path, targetRoot);
          const selectedRange = () => {
            const sel = matchingTextSelection(opts.root, targetRoot);
            if (!sel || !isRangeExpanded(sel.anchor, sel.focus)) return null;
            const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
            const blockPath = findBlockOf(startPt.path);
            return pathCompare(blockPath, findBlockOf(endPt.path)) === 0
              ? { sel, blockPath, startPt, endPt }
              : null;
          };
          let range = selectedRange();
          if (!range) return false;
          if (opts.replace) {
            const matchingInlines: Path[] = [];
            for (const [n, p] of txHandle.nodes.entries({
              at: range.sel,
              root: targetRoot,
            })) {
              if (isElementNode(n) && n.type === wrapper.type) {
                matchingInlines.push(p);
              }
            }
            matchingInlines.sort((a, b) => pathCompare(b, a));
            for (const p of matchingInlines) {
              txHandle.nodes.unwrap({ at: p, root: targetRoot });
            }
            range = selectedRange();
            if (!range) return false;
          }
          const { startPt, endPt, blockPath } = range;
          const wrapLeaves = (
            parent: Path,
            first: number,
            last: number,
            children: TextNode[],
            prefix?: TextNode,
            suffix?: TextNode
          ) => {
            const node = getNode(parent, targetRoot);
            const siblings = isElementNode(node) ? node.children : [];
            const replacement: Descendant[] = [];
            if (prefix?.text) replacement.push(prefix);
            else if (!first || !isTextNode(siblings[first - 1])) {
              replacement.push({ text: '' });
            }
            const path = [...parent, first + replacement.length];
            replacement.push({ ...cloneValue(wrapper), children });
            if (suffix?.text) replacement.push(suffix);
            else if (!isTextNode(siblings[last + 1])) {
              replacement.push({ text: '' });
            }
            removeNodes(parent, first, last - first + 1, targetRoot);
            insertNodes(parent, first, replacement, targetRoot);
            return path;
          };
          if (pathCompare(startPt.path, endPt.path) === 0) {
            const leaf = getNode(startPt.path, targetRoot);
            if (!isTextNode(leaf)) return false;
            const [parentPath, baseLeafIdx] = parentAndIndex(startPt.path);
            const selectedText = leaf.text.slice(startPt.offset, endPt.offset);
            const leafMarks: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(leaf)) {
              if (k !== 'text' && v !== undefined) leafMarks[k] = v;
            }
            const prefixText = leaf.text.slice(0, startPt.offset);
            const suffixText = leaf.text.slice(endPt.offset);
            const wrappedPath = wrapLeaves(
              parentPath,
              baseLeafIdx,
              baseLeafIdx,
              [{ ...leafMarks, text: selectedText }],
              { ...leafMarks, text: prefixText },
              { ...leafMarks, text: suffixText }
            );
            const wrappedLeafPath = [...wrappedPath, 0];
            setSelection({
              anchor: { offset: 0, path: wrappedLeafPath },
              focus: { offset: selectedText.length, path: wrappedLeafPath },
              kind: 'text',
              ...optRoot(targetRoot),
            });
            return true;
          }
          if (
            startPt.path.length === blockPath.length + 1 &&
            endPt.path.length === blockPath.length + 1
          ) {
            const endLeaf = getNode(endPt.path, targetRoot);
            const startLeaf = getNode(startPt.path, targetRoot);
            if (
              !startLeaf ||
              !isTextNode(startLeaf) ||
              !endLeaf ||
              !isTextNode(endLeaf)
            ) {
              return false;
            }
            let firstIdx = startPt.path.at(-1) ?? 0;
            let lastIdx = endPt.path.at(-1) ?? 0;
            if (endPt.offset > 0 && endPt.offset < endLeaf.text.length) {
              splitLeaf(endPt.path, endPt.offset, targetRoot);
            } else if (endPt.offset === 0) {
              lastIdx -= 1;
            }
            if (startPt.offset > 0 && startPt.offset < startLeaf.text.length) {
              splitLeaf(startPt.path, startPt.offset, targetRoot);
              firstIdx += 1;
              lastIdx += 1;
            } else if (
              startPt.offset >= startLeaf.text.length &&
              startLeaf.text.length > 0
            ) {
              firstIdx += 1;
            }
            if (firstIdx > lastIdx) return false;
            const blockNode = getNode(blockPath, targetRoot);
            if (!isElementNode(blockNode)) return false;
            const sliceChildren = blockNode.children.slice(
              firstIdx,
              lastIdx + 1
            );
            const wrappedChildren: TextNode[] = [];
            for (const ch of sliceChildren) {
              if (isTextNode(ch)) {
                wrappedChildren.push(cloneValue(ch));
              } else {
                return false;
              }
            }
            const wrappedPath = wrapLeaves(
              blockPath,
              firstIdx,
              lastIdx,
              wrappedChildren
            );
            const wrapStart = findEdgeTextPoint(wrappedPath, false, targetRoot);
            const wrapEnd = findEdgeTextPoint(wrappedPath, true, targetRoot);
            if (wrapStart && wrapEnd) {
              setSelection({
                anchor: wrapStart,
                focus: wrapEnd,
                kind: 'text',
                ...optRoot(targetRoot),
              });
            }
            return true;
          }
          return false;
        }
        if (!opts?.at) {
          const targetRoot = resolveTxTarget(opts?.root, undefined);
          if (targetRoot !== INVALID_ROOT) {
            const sel = matchingTextSelection(opts?.root, targetRoot);
            if (
              sel &&
              sel.anchor.path.length > 0 &&
              sel.focus.path.length > 0
            ) {
              const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
              const match = opts?.match;
              const first = match
                ? matchingAncestor(startPt.path, targetRoot, match)?.at
                : startPt.path;
              const last = match
                ? matchingAncestor(endPt.path, targetRoot, match)?.at
                : endPt.path;
              if (first && last) {
                const depth = commonPathLength(first, last);
                const startIdx = first[depth];
                const endIdx = last[depth];
                if (
                  startIdx < endIdx &&
                  startIdx >= 0 &&
                  (!match ||
                    (depth === first.length - 1 && depth === last.length - 1))
                ) {
                  const parentPath = first.slice(0, depth);
                  const span = childrenAt(parentPath, targetRoot).slice(
                    startIdx,
                    endIdx + 1
                  );
                  if (
                    match ||
                    (span.length > 1 &&
                      (!depth ||
                        span.every(
                          (n) =>
                            isElementNode(n) && !activeSchema.isInline(n.type)
                        )))
                  ) {
                    const wrappedChildren = span.map((n) => cloneValue(n));
                    if (wrappedChildren.length > 0) {
                      const wrappedNode = {
                        ...cloneValue(wrapper),
                        children: wrappedChildren,
                      };
                      if (
                        !canInsertNodesAt(parentPath, [wrappedNode], targetRoot)
                      ) {
                        return false;
                      }
                      const prevSel = curSel;
                      removeNodes(
                        parentPath,
                        startIdx,
                        endIdx - startIdx + 1,
                        targetRoot
                      );
                      insertNodes(
                        parentPath,
                        startIdx,
                        [wrappedNode],
                        targetRoot
                      );
                      remapTextSelectionIfCleared(
                        prevSel,
                        targetRoot,
                        (p) =>
                          pathStartsWith(p, parentPath) &&
                          p.length > parentPath.length &&
                          p[parentPath.length] >= startIdx &&
                          p[parentPath.length] <= endIdx,
                        (p) => [
                          ...parentPath,
                          startIdx,
                          p[parentPath.length] - startIdx,
                          ...p.slice(parentPath.length + 1),
                        ]
                      );
                      return true;
                    }
                  }
                }
              }
            }
          }
        }
        return replaceWrapNode(
          opts,
          (target) => [
            { ...cloneValue(wrapper), children: [cloneValue(target)] },
          ],
          (at, p) => pathStartsWith(p, at),
          (at, _parentPath, _idx, p) => [...at, 0, ...p.slice(at.length)]
        );
      },
    },
    plugin: <
      THandle extends {
        readonly handle?: { readonly key: string };
        readonly key?: string;
      },
    >(
      handle: THandle
    ) =>
      (params.resolvePlugin?.(handle) ?? {}) as ExtractTxPluginAccess<THandle>,
    plugins: {
      reconfigure: (
        slot: unknown,
        next: unknown,
        options?: {
          migrate?: (input: { document: DocumentValue }) => DocumentValue;
        }
      ) => {
        assertOpen();
        if (reconfiguration) {
          throw new Error(
            'Cannot reconfigure two plugin compartments in one transaction.'
          );
        }
        if (
          options?.migrate &&
          options.migrate({ document: curValue }) !== curValue
        ) {
          throw new Error(
            'Use value.replace to migrate a document before reconfiguration.'
          );
        }
        reconfiguration = [slot, next];
      },
      has: (handle: string | { readonly key: string }) => {
        const owner = params.editor as
          | import('./editor-types').Editor
          | undefined;
        return isString(handle)
          ? Boolean(owner?.kit.pluginsByKey.has(handle))
          : Boolean(owner?.plugin(handle).installed);
      },
    },
    points: {
      after: siblingPoint(false),
      before: siblingPoint(true),
      end: edgePoint(true),
      start: edgePoint(false),
    },
    ranges: {
      get: (
        at?:
          | Path
          | Point
          | Selection
          | Descendant
          | import('./types').NodeKey
          | string,
        toOrRoot?:
          | Path
          | Point
          | Selection
          | Descendant
          | import('./types').NodeKey
          | string
          | null,
        rootArg?: string
      ) => {
        let toLoc:
          | Path
          | Point
          | Selection
          | Descendant
          | import('./types').NodeKey
          | string
          | undefined;
        let explicitRoot = rootArg;
        if (isString(toOrRoot)) {
          const isRootName =
            rootArg === undefined &&
            (toOrRoot === 'main' ||
              Boolean(
                curValue.roots && Object.hasOwn(curValue.roots, toOrRoot)
              ));
          if (isRootName) {
            explicitRoot = toOrRoot;
          } else {
            toLoc = toOrRoot;
          }
        } else if (toOrRoot !== undefined && toOrRoot !== null) {
          toLoc = toOrRoot;
        }

        const resolveEndpoint = (
          target: unknown,
          edge: 'end' | 'start',
          r?: string
        ): Point | null => {
          if (isPointLike(target)) {
            const ptRoot = normalizeRoot(
              r ?? (target as { readonly root?: string }).root
            );
            const leaf = getNode(target.path, ptRoot);
            if (!isTextNode(leaf)) return null;
            return {
              offset: Math.max(0, Math.min(leaf.text.length, target.offset)),
              path: target.path,
              ...optRoot(ptRoot),
            };
          }
          if (isRangeLike(target)) {
            const rRoot = normalizeRoot(
              r ??
                target.root ??
                (target.anchor as { readonly root?: string }).root
            );
            const [s, e] = orderRangePoints(target.anchor, target.focus);
            return resolveEndpoint(edge === 'start' ? s : e, edge, rRoot);
          }
          const loc =
            target === undefined
              ? { path: [] as Path, root: normalizeRoot(r) }
              : resolveLocationPath(target, normalizeRoot(r));
          if (!loc) return null;
          return findEdgeTextPoint(loc.path, edge === 'end', loc.root);
        };

        const endpointRoot = (point: unknown) =>
          isPointLike(point)
            ? point.root
            : isRangeLike(point)
              ? (point.root ?? readPointRoot(point.anchor))
              : undefined;
        const singleRange =
          toLoc === undefined && isRangeLike(at) ? at : undefined;
        const resolvedRoot = normalizeRoot(
          explicitRoot ??
            (singleRange
              ? (singleRange.root ?? readPointRoot(singleRange.anchor))
              : (endpointRoot(at) ?? endpointRoot(toLoc)))
        );
        const anchor = resolveEndpoint(
          singleRange ? singleRange.anchor : at,
          'start',
          resolvedRoot
        );
        const focus = resolveEndpoint(
          singleRange ? singleRange.focus : (toLoc ?? at),
          'end',
          resolvedRoot
        );
        if (!anchor || !focus) return null;
        return {
          anchor,
          focus,
          ...optRoot(resolvedRoot),
        };
      },
    },
    records: {
      delete: deleteRecRef,
      drop: deleteRecRef,
      entries: (collection: RecordCollectionRef) => {
        const col = getRecordCollection(collection);
        return col ? Object.entries(col) : [];
      },
      get: getRecRef,
      has: (collection: RecordCollectionRef, id: string) =>
        getRecRef(collection, id) !== undefined,
      patch: (
        collection: RecordCollectionRef,
        id: string,
        patch?: Record<string, unknown>
      ) => {
        if (!isObj(patch)) return;
        const key = resolveCollectionKey(collection);
        const existing = txHandle.records.get(key, id);
        const base =
          isObj(existing) && !Array.isArray(existing) ? { ...existing } : {};
        const patchKeys = Object.keys(patch);
        const isStructuredPatch =
          patchKeys.length > 0 &&
          patchKeys.every((k) => k === 'set' || k === 'unset') &&
          ((patch.set !== undefined &&
            typeof patch.set === 'object' &&
            patch.set !== null &&
            !Array.isArray(patch.set)) ||
            Array.isArray(patch.unset));
        if (isStructuredPatch) {
          if (
            patch.set &&
            typeof patch.set === 'object' &&
            !Array.isArray(patch.set)
          ) {
            for (const [k, v] of Object.entries(
              patch.set as Record<string, unknown>
            )) {
              if (v === undefined) delete base[k];
              else base[k] = v;
            }
          }
          if (Array.isArray(patch.unset)) {
            for (const k of patch.unset) {
              if (isString(k)) delete base[k];
            }
          }
          txHandle.setRecord(key, id, base);
          return;
        }
        txHandle.setRecord(key, id, { ...base, ...patch });
      },
      put: setRecRef,
      set: setRecRef,
    },
    roots: {
      create: createRoot,
      delete: deleteRoot,
      fork: (
        newRoot: string,
        options: Readonly<{
          readonly at: Path | Descendant | import('./types').NodeKey | string;
          readonly root?: string;
          readonly slot: string;
        }>
      ) => {
        assertOpen();
        assertSafeObjectKey(newRoot, 'root name');
        if (
          newRoot === 'main' ||
          readRootSafe(curValue.roots, newRoot) !== undefined
        ) {
          throw new Error(`Root "${newRoot}" exists`);
        }

        const loc = resolveLocationPath(
          options.at,
          normalizeRoot(options.root)
        );
        const ownerPath = loc?.path;
        const ownerRoot = loc?.root;
        const ownerNode = ownerPath ? getNode(ownerPath, ownerRoot) : null;
        if (!ownerPath || !isElementNode(ownerNode)) {
          throw new Error(`Invalid target for root slot "${options.slot}"`);
        }

        const existingChildRoots =
          ownerNode.childRoots && typeof ownerNode.childRoots === 'object'
            ? (ownerNode.childRoots as Readonly<Record<string, string>>)
            : undefined;
        const oldRoot =
          existingChildRoots && Object.hasOwn(existingChildRoots, options.slot)
            ? existingChildRoots[options.slot]
            : undefined;
        if (!isString(oldRoot) || !isSafeObjectKey(oldRoot)) {
          throw new Error(`No root in slot "${options.slot}"`);
        }

        const sourceChildren = readRootSafe(curValue.roots, oldRoot);
        if (sourceChildren === undefined) {
          throw new Error(`Missing root "${oldRoot}"`);
        }

        let seenOwner = false;
        const hasOtherHolder = visitAllRootRefs(
          curValue.children,
          curValue.roots,
          (ref, node, slot, owner) => {
            if (ref !== oldRoot) return false;
            if (
              seenOwner ||
              node !== ownerNode ||
              slot !== options.slot ||
              owner !== ownerRoot
            ) {
              return true;
            }
            seenOwner = true;
            return false;
          }
        );
        const rootRemap = new Map<string, string>([[oldRoot, newRoot]]);
        const prevSel = curSel;
        const forkedContent = hasOtherHolder
          ? copyWithRoots(sourceChildren, rootRemap)
          : cloneValue(sourceChildren as Descendant[]);
        createRoot(newRoot, forkedContent);

        setNodeProps(
          ownerPath,
          {
            childRoots: {
              ...existingChildRoots,
              [options.slot]: newRoot,
            },
          },
          ownerRoot
        );

        if (!hasOtherHolder) {
          deleteRoot(oldRoot);
        }

        const focusedCopy = (
          params.editor as
            | {
                readonly __focusedContentRootCopy?: {
                  readonly ownerPath?: readonly number[];
                  readonly ownerRoot?: string;
                  readonly slot?: string;
                } | null;
              }
            | undefined
        )?.__focusedContentRootCopy;
        if (hasOtherHolder && focusedCopy) {
          const copyRoot = normalizeRoot(focusedCopy.ownerRoot);
          const path = focusedCopy.ownerPath;
          const matches =
            copyRoot === ownerRoot &&
            Array.isArray(path) &&
            (pathIsAncestor(ownerPath, path) ||
              (pathCompare(path, ownerPath) === 0 &&
                (focusedCopy.slot === undefined ||
                  focusedCopy.slot === options.slot)));
          if (
            !matches &&
            !(copyRoot !== undefined && rootRemap.has(copyRoot))
          ) {
            return;
          }
        }
        if (!prevSel || prevSel.kind === 'record') return;
        const multi = prevSel.kind === 'multi-range';
        const selRoot = normalizeRoot(
          prevSel.root ??
            (multi
              ? trySelectionRoot(prevSel.ranges[0])
              : prevSel.kind === 'text'
                ? trySelectionRoot(prevSel)
                : undefined)
        );
        const root = selRoot && rootRemap.get(selRoot);
        if (!root) return;
        const remap = (range: { anchor: Point; focus: Point }) => ({
          anchor: { ...range.anchor, root },
          focus: { ...range.focus, root },
        });
        if (multi) {
          try {
            if (
              prevSel.ranges.some(
                (r) =>
                  normalizeRoot(resolveSelectionRoot(r) ?? prevSel.root) !==
                  selRoot
              )
            ) {
              return;
            }
          } catch {
            return;
          }
          setSelection({ ...prevSel, ranges: prevSel.ranges.map(remap), root });
        } else if (prevSel.kind === 'text') {
          setSelection({ ...prevSel, ...remap(prevSel), root });
        } else if (prevSel.kind === 'node' || prevSel.kind === 'grid') {
          setSelection({ ...prevSel, root });
        }
      },
      replace: (
        name: string,
        children: DocumentValue | readonly Descendant[]
      ) => {
        const nextKids = Array.isArray(children)
          ? children
          : (children as DocumentValue).children;
        const existing = readRootSafe(curValue.roots, name);
        if (existing !== undefined) {
          if (existing !== nextKids) {
            diffChildList(
              [],
              (i) => existing[i],
              existing.length,
              nextKids,
              name,
              true
            );
          }
          return;
        }
        txHandle.createRoot(name, nextKids);
      },
    },
    schema: activeSchema,
    selection: Object.assign(
      () =>
        curSel as
          | (Selection & {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            })
          | null,
      {
        collapse: (opts?: {
          readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
        }) => {
          if (!curSel || curSel.kind !== 'text') return;
          const edge = opts?.edge;
          const [startPt, endPt] = orderRangePoints(
            curSel.anchor,
            curSel.focus
          );
          setCollapsedSelection(
            edge === 'focus'
              ? curSel.focus
              : edge === 'start'
                ? startPt
                : edge === 'end'
                  ? endPt
                  : curSel.anchor,
            curSel.root
          );
        },
        move: (opts?: {
          readonly distance?: number;
          readonly edge?: 'anchor' | 'focus';
          readonly reverse?: boolean;
          readonly unit?: 'character' | 'line' | 'offset' | 'word';
        }) => {
          if (!curSel || curSel.kind !== 'text') return;
          const selRoot = curSel.root;
          const reverse = Boolean(opts?.reverse);
          const steps = Math.max(0, opts?.distance ?? 1);
          const unit = opts?.unit ?? 'character';
          if (
            unit === 'line' &&
            reverse &&
            steps === 1 &&
            !opts?.edge &&
            !isRangeExpanded(curSel.anchor, curSel.focus)
          ) {
            const previous = adjacentVoidBlock(curSel.focus, selRoot);
            if (previous) {
              setCollapsedSelection(previous, selRoot);
              return;
            }
          }
          let crossedInlineAtom = false;
          const isSkippedElement = (el: ElementNode): boolean => {
            const behavior = activeSchema.getElementBehavior(el.type);
            if (behavior.inline && behavior.void && !behavior.selectable) {
              crossedInlineAtom = true;
            }
            if (behavior.markableVoid) {
              return !behavior.selectable || behavior.readOnly;
            }
            if (params.isNonEditableElement?.(el.type)) return true;
            return !behavior.selectable || behavior.readOnly || behavior.void;
          };
          const movePt = (pt: Point): Point => {
            let cur: Point = { offset: pt.offset, path: pt.path };
            for (let s = 0; s < steps; s += 1) {
              const leaf = getNode(cur.path, selRoot);
              if (!isTextNode(leaf)) break;
              if (reverse ? cur.offset > 0 : cur.offset < leaf.text.length) {
                cur = {
                  offset: cur.offset + (reverse ? -1 : 1),
                  path: cur.path,
                };
                continue;
              }
              crossedInlineAtom = false;
              const adjacent = txDelete.findAdjacentTextLeaf(
                cur.path,
                reverse,
                selRoot,
                isSkippedElement
              );
              if (!adjacent) break;
              const [nextLeaf, path] = adjacent;
              const { length } = nextLeaf.text;
              const advance =
                unit !== 'offset' &&
                !crossedInlineAtom &&
                length > 0 &&
                pathCompare(
                  enclosingBlock(cur.path, selRoot),
                  enclosingBlock(path, selRoot)
                ) === 0
                  ? 1
                  : 0;
              cur = { offset: reverse ? length - advance : advance, path };
            }
            return cur;
          };
          setSelection({
            anchor:
              opts?.edge === 'focus' ? curSel.anchor : movePt(curSel.anchor),
            focus:
              opts?.edge === 'anchor' ? curSel.focus : movePt(curSel.focus),
            kind: 'text',
            ...optRoot(curSel.root),
          });
        },
        nodeMode: () =>
          curSel?.kind === 'node' ? (curSel.mode ?? 'block') : null,
        select: (selection: Selection | null) =>
          txHandle.setSelection(selection),
        set: (selection: Selection | null) => txHandle.setSelection(selection),
        setNodes: (
          targets: readonly any[],
          opts?: Readonly<Record<string, unknown>>
        ) => {
          let resolvedRoot = normalizeRoot(explicitRootOf(opts));
          const resolveSelectedPath = (item: unknown): Path | null => {
            if (Array.isArray(item)) return item;
            let hit;
            if (isString(item) || isNumber(item)) {
              const key = String(item);
              const { getNodeKey } = params;
              hit =
                (getNodeKey !== undefined
                  ? findNodeAcrossRoots(
                      (n) => String(getNodeKey(n)) === key,
                      resolvedRoot
                    )
                  : null) ??
                findNodeAcrossRoots(
                  (n) => isElementNode(n) && n.id === key,
                  resolvedRoot
                );
            } else if (isObj(item)) {
              hit = findNodeAcrossRoots((n) => n === item, resolvedRoot);
            }
            resolvedRoot ??= hit?.root;
            return hit?.path ?? null;
          };
          const paths: Path[] = [];
          for (const item of targets ?? []) {
            const p = resolveSelectedPath(item);
            if (p) paths.push(p);
          }
          if (paths.length === 0) {
            txHandle.setSelection(null);
            return;
          }
          const mode = isString(opts?.mode) ? opts.mode : 'block';
          const anchorPath = resolveSelectedPath(opts?.anchor) ?? paths[0];
          const focusPath = resolveSelectedPath(opts?.focus) ?? paths.at(-1);
          txHandle.setSelection({
            anchorPath,
            focusPath,
            kind: 'node',
            mode,
            paths,
            ...optRoot(resolvedRoot),
          });
        },
      }
    ),
    setField: <T>(
      field: {
        readonly collab?: string;
        readonly initial: () => T;
        readonly key?: string;
        readonly persist?: {
          readonly decode?: (raw: unknown) => T;
          readonly encode?: (value: T) => unknown;
          readonly version?: number;
        };
      },
      value: T
    ) => {
      assertOpen();
      if (
        isString(field.key) &&
        field.key.length > 0 &&
        (field.persist !== undefined || field.collab === 'shared')
      ) {
        const encoded = isFunction(field.persist?.encode)
          ? field.persist.encode(value)
          : value;
        if (field.collab === 'shared') {
          txHandle.setRecord('shared-state', field.key, { value: encoded });
        } else {
          txHandle.setMeta({
            [field.key]: isNumber(field.persist?.version)
              ? { value: encoded, version: field.persist.version }
              : { value: encoded },
          });
        }
        return;
      }
      (stagedFields ??= new Map<object, unknown>()).set(field, value);
      if (field.key) {
        txHandle.effects.emit({ key: `state:${field.key}` }, value);
      }
    },
    slice: {
      delete: (opts?: Record<string, unknown>) => {
        const at = opts?.at as Selection | undefined;
        const targetSel = at ?? curSel;
        if (!targetSel) return;
        if (
          targetSel.kind === 'text' ||
          ('anchor' in targetSel && 'focus' in targetSel)
        ) {
          const textSel = targetSel as {
            readonly anchor: Point & { readonly root?: string };
            readonly focus: Point & { readonly root?: string };
            readonly root?: string;
          };
          const resolvedRoot = normalizeRoot(
            explicitRootOf(textSel) ?? trySelectionRoot(textSel)
          );
          const wasWholeRoot = coversWholeRoot(
            textSel.anchor,
            textSel.focus,
            resolvedRoot
          );
          deleteAndCollapse(textSel, resolvedRoot);
          if (wasWholeRoot) {
            resetWholeRootBlock(resolvedRoot);
          }
        } else if (targetSel.kind === 'node') {
          const deduped = dedupeNodeSelectionPaths(targetSel.paths);
          const nodeRoot = explicitRootOf(targetSel);
          removeSelectedPaths(deduped, nodeRoot);
          txHandle.setSelection(null);
        }
      },
      get: () => {
        const editor = params.editor as Editor | undefined;
        if (!editor || !curSel) {
          return { content: [], openEnd: 0, openStart: 0 };
        }
        return editor.read.slice.export({ at: curSel });
      },
      replace: (slice: any, opts?: Record<string, unknown>): boolean => {
        if (!slice || typeof slice !== 'object') return false;
        let rawNodes = Array.isArray(slice.content)
          ? (slice.content as readonly Descendant[])
          : Array.isArray(slice.fragment)
            ? (slice.fragment as readonly Descendant[])
            : [];
        const rawAt = opts?.at;
        let normalizedAt: Selection | undefined;
        if (isPointLike(rawAt) && !('anchor' in rawAt) && !('kind' in rawAt)) {
          const pt: Point = {
            offset: rawAt.offset,
            path: rawAt.path,
          };
          normalizedAt = {
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...optRoot(explicitRootOf(rawAt)),
          };
        } else {
          normalizedAt = rawAt as Selection | undefined;
        }
        const targetSel = normalizedAt ?? curSel;
        const selRoot =
          explicitRootOf(opts) ??
          explicitRootOf(targetSel) ??
          (targetSel && 'anchor' in targetSel
            ? explicitRootOf(targetSel.anchor)
            : undefined);
        if (params.maxLength !== undefined) {
          const used = rootTextLength(selRoot);
          const released =
            targetSel?.kind === 'node'
              ? dedupeNodeSelectionPaths(targetSel.paths).reduce(
                  (sum, path) =>
                    sum + txHandle.text.string(path, selRoot).length,
                  0
                )
              : targetSel?.kind === 'text'
                ? txHandle.text.string(targetSel, selRoot).length
                : 0;
          let remaining = Math.max(0, params.maxLength - used + released);
          const trim = (node: Descendant): Descendant[] => {
            if (isTextNode(node)) {
              const text = node.text.slice(0, remaining);
              remaining -= text.length;
              return text === node.text
                ? [node]
                : text
                  ? [{ ...node, text }]
                  : [];
            }
            if (!remaining && collectNodeText(node).length) return [];
            const children = node.children.flatMap(trim);
            return children.length || !node.children.length
              ? [{ ...node, children }]
              : [];
          };
          const incomplete = new Set<string>();
          rawNodes = rawNodes.flatMap((node) => {
            const kept = trim(node);
            if (
              isString(node.shapeId) &&
              (!kept.length ||
                collectNodeText(kept[0]).length < collectNodeText(node).length)
            ) {
              incomplete.add(node.shapeId);
            }
            return kept;
          });
          if (incomplete.size) {
            rawNodes = rawNodes.map((node) => {
              if (!isElementNode(node) || !isString(node.shapeId)) {
                return node;
              }
              const copy = { ...node };
              for (const key of ['start', 'end'] as const) {
                const end = node[key];
                if (
                  isObj(end) &&
                  'shape' in end &&
                  isString(end.shape) &&
                  incomplete.has(end.shape) &&
                  'x' in end &&
                  'y' in end
                ) {
                  copy[key] = { x: end.x, y: end.y };
                }
              }
              return copy;
            });
          }
          if (!rawNodes.length) return false;
        }
        const originalCount = Array.isArray(slice.content)
          ? slice.content.length
          : rawNodes.length;
        if (
          slice.openStart > 1 &&
          rawNodes.length === 1 &&
          isElementNode(rawNodes[0]) &&
          rawNodes[0].type === 'blockquote' &&
          rawNodes[0].children.some((n) => isElementNode(n) && n.listType)
        ) {
          rawNodes = rawNodes[0].children;
        }
        const rootKeyMap = new Map<string, string>();
        const rewriteChildRoots = (
          list: Descendant[],
          remap: ReadonlyMap<string, string>
        ): Descendant[] => {
          if (remap.size === 0) return list;
          return list.map((node) => {
            if (!isElementNode(node)) return node;
            const cr = node.childRoots;
            let nextCr: Record<string, string | undefined> | undefined;
            if (isObj(cr)) {
              for (const [slot, refKey] of Object.entries(cr)) {
                if (isString(refKey) && remap.has(refKey)) {
                  nextCr ??= { ...cr };
                  nextCr[slot] = remap.get(refKey);
                }
              }
            }
            const nextChildren = rewriteChildRoots(
              node.children as Descendant[],
              remap
            );
            return nextCr || nextChildren !== node.children
              ? {
                  ...node,
                  ...(nextCr ? { childRoots: nextCr } : {}),
                  children: nextChildren,
                }
              : node;
          });
        };
        if (slice.roots && typeof slice.roots === 'object') {
          const sliceRoots = slice.roots as Record<string, unknown>;
          const listSlice =
            Array.isArray(slice.content) &&
            slice.content.some(
              (n: Descendant) => isElementNode(n) && n.listType
            );
          const sharedSliceRoots = new Set<string>();
          visitAllRootRefs(rawNodes, sliceRoots, (ref, node, slot) => {
            if (isSharedChildRootSlot(node.type, slot)) {
              sharedSliceRoots.add(ref);
            }
          });
          const usedRootKeys = new Set<string>(
            Object.keys(curValue.roots ?? {})
          );
          const reservedSliceKeys = new Set<string>(Object.keys(sliceRoots));
          const entriesToCreate: Array<
            readonly [string, readonly Descendant[]]
          > = [];
          for (const [rootKey, rootNodes] of Object.entries(sliceRoots)) {
            if (!isSafeObjectKey(rootKey) || !Array.isArray(rootNodes)) {
              continue;
            }
            if (
              (!listSlice || sharedSliceRoots.has(rootKey)) &&
              !usedRootKeys.has(rootKey)
            ) {
              usedRootKeys.add(rootKey);
              entriesToCreate.push([
                rootKey,
                rootNodes as readonly Descendant[],
              ]);
            } else if (!sharedSliceRoots.has(rootKey)) {
              const freshKey = reserveRootKey(
                usedRootKeys,
                listSlice
                  ? `${rootKey}:copy`
                  : rootNodes.some((node) => isString(node?.shapeId))
                    ? `${rootKey}:${allocateElementId()}`
                    : rootKey,
                listSlice ? 1 : 2,
                reservedSliceKeys
              );
              rootKeyMap.set(rootKey, freshKey);
              entriesToCreate.push([
                freshKey,
                rootNodes as readonly Descendant[],
              ]);
            }
          }
          for (const [targetKey, rootNodes] of entriesToCreate) {
            txHandle.roots.create(
              targetKey,
              applyCopyPropertyPolicies(
                rewriteChildRoots(
                  cloneValue(rootNodes as Descendant[]),
                  rootKeyMap
                )
              )
            );
          }
        }
        if (rawNodes.length === 0) return false;
        const nodes = coalesceAdjacentLeaves(
          applyCopyPropertyPolicies(
            rewriteChildRoots(cloneValue(rawNodes as Descendant[]), rootKeyMap)
          )
        );
        const proposing = beginSuggestion();

        const allTextOnly = nodes.every((n) => isTextNode(n));
        const isInlineOrText = (n: Descendant): boolean =>
          isTextNode(n) || isInline(n);
        if (
          targetSel &&
          (targetSel.kind === 'text' ||
            ('anchor' in targetSel && 'focus' in targetSel))
        ) {
          const textSel = targetSel as {
            readonly anchor: Point & { readonly root?: string };
            readonly focus: Point & { readonly root?: string };
            readonly root?: string;
          };
          const root = selRoot ?? textSel.root ?? trySelectionRoot(textSel);
          const activeStoredMarks = curStoredMarks;
          const isExpanded = isRangeExpanded(textSel.anchor, textSel.focus);
          const wasWholeRoot =
            !proposing &&
            isExpanded &&
            coversWholeRoot(textSel.anchor, textSel.focus, root);
          let pt = textSel.anchor;
          if (isExpanded && proposing) {
            txHandle.slice.delete({ at: { ...textSel, kind: 'text', root } });
            const collapsed = txHandle.selection();
            if (!collapsed || collapsed.kind !== 'text') return false;
            pt = collapsed.anchor;
          } else if (isExpanded) {
            pt =
              txDelete.deleteExpandedTextRange(
                textSel.anchor,
                textSel.focus,
                root
              ) ?? pt;
          }
          if (wasWholeRoot) {
            resetWholeRootBlock(root);
            const resetStart = txHandle.points.start([0], root);
            if (resetStart) pt = resetStart;
          }

          if (allTextOnly) {
            const combinedText = nodes
              .map((n) => (isTextNode(n) ? n.text : ''))
              .join('');
            if (combinedText.length > 0) {
              if (activeStoredMarks !== null) {
                setCollapsedSelection(pt, root);
                txHandle.setStoredMarks(activeStoredMarks);
                insertTextAtSelection(combinedText, { root });
                return true;
              }
              txHandle.insertText(pt.path, pt.offset, combinedText, root);
              const nextPt = {
                offset: pt.offset + combinedText.length,
                path: pt.path,
              };
              setCollapsedSelection(nextPt, root);
            }
            return true;
          }

          const blockPath =
            pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0];
          const parentPath = blockPath.slice(0, -1);
          const blockIdx = blockPath.at(-1) ?? 0;
          const curBlock = getNode(blockPath, root);
          if (nodes.every(isInlineOrText)) {
            insertInlineSliceAtPoint(pt, nodes, root);
            return true;
          }
          const isEmptyTextBlock =
            isElementNode(curBlock) &&
            !activeSchema.isVoid(curBlock.type) &&
            !activeSchema.isInline(curBlock.type) &&
            curBlock.children.length === 1 &&
            isTextNode(curBlock.children[0]) &&
            curBlock.children[0].text.length === 0;
          const isEmptyParagraph =
            isEmptyTextBlock &&
            (curBlock.type === 'paragraph' || curBlock.type === 'p');
          const first = nodes[0];
          const startsWithNonTextBlock =
            isElementNode(first) &&
            !activeSchema.isInline(first.type) &&
            (activeSchema.isVoid(first.type) ||
              activeSchema.isObject(first.type) ||
              first.type === 'image' ||
              first.type === 'img' ||
              !first.children.every(isInlineOrText));
          const openStart = isNumber(slice.openStart) ? slice.openStart : 0;
          const openEnd = isNumber(slice.openEnd) ? slice.openEnd : 0;
          const hasConflictingBlockProps = (el: ElementNode): boolean => {
            for (const k of Object.keys(el)) {
              if (k === 'type' || k === 'children' || k === 'id') continue;
              if ((el as Record<string, unknown>)[k] !== undefined) return true;
            }
            return false;
          };
          const single =
            nodes.length === 1 && isElementNode(first) ? first : null;
          if (
            single &&
            !activeSchema.isInline(single.type) &&
            !activeSchema.isVoid(single.type) &&
            single.children.length > 0 &&
            single.children.every(isInlineOrText)
          ) {
            const openBlock =
              (openStart > 0 || openEnd > 0) &&
              (!isEmptyParagraph || (single.listType && originalCount === 1)) &&
              !activeSchema.isObject(single.type);
            const plainParagraph =
              (single.type === 'paragraph' || single.type === 'p') &&
              !hasConflictingBlockProps(single) &&
              isElementNode(curBlock) &&
              !isEmptyTextBlock &&
              curBlock.children.every(isInlineOrText);
            if (openBlock || plainParagraph) {
              insertInlineSliceAtPoint(pt, single.children, root);
              return true;
            }
          }
          if (
            proposing &&
            single?.type === 'paragraph' &&
            single.children.every(isTextNode) &&
            !isEmptyParagraph &&
            isElementNode(curBlock) &&
            curBlock.type === 'paragraph'
          ) {
            const inlineNodes = single.children.filter(
              (c) => isTextNode(c) && c.text.length > 0
            );
            if (inlineNodes.length > 0) {
              const insertChildIdx = splitForInsertion(pt, root);
              txHandle.insertNodes(
                blockPath,
                insertChildIdx,
                inlineNodes,
                root
              );
              const lastInsertedPath: Path = [
                ...blockPath,
                insertChildIdx + inlineNodes.length - 1,
              ];
              selectEdge(lastInsertedPath, root);
            }
            return true;
          }

          const getListKind = (
            el: ElementNode
          ): 'bulleted' | 'numbered' | 'task' | null => {
            if (
              el.listType === 'bulleted' ||
              el.listType === 'numbered' ||
              el.listType === 'task'
            ) {
              return el.listType;
            }
            if (isString(el.listStyleType) && el.listStyleType.length > 0) {
              const t = el.listStyleType.toLowerCase();
              if (t === 'todo' || t === 'task') return 'task';
              if (
                t === 'disc' ||
                t === 'circle' ||
                t === 'square' ||
                t === 'bulleted'
              ) {
                return 'bulleted';
              }
              return 'numbered';
            }
            return null;
          };
          const getListDepth = (el: Descendant): number =>
            isNumber(el.indent) && el.indent >= 1 ? Math.floor(el.indent) : 1;
          const rebaseListSliceNodes = (
            sliceNodes: readonly Descendant[],
            target: Descendant | null | undefined,
            outside = false
          ): readonly Descendant[] => {
            const hasTopLevelList = sliceNodes.some(
              (n) => isElementNode(n) && getListKind(n) !== null
            );
            if (!hasTopLevelList) return sliceNodes;
            const head = sliceNodes[0];
            const previous =
              !outside && blockIdx > 0 && isEmptyTextBlock
                ? getNode([...parentPath, blockIdx - 1], root)
                : null;
            const candidate =
              isElementNode(target) && getListKind(target) ? target : previous;
            const targetEl =
              candidate &&
              isElementNode(candidate) &&
              isElementNode(head) &&
              getListKind(candidate) === getListKind(head) &&
              getListKind(head) &&
              (candidate.type !== 'heading' || head.type === 'heading') &&
              !inRequiredPrefix
                ? candidate
                : null;
            const targetKind = targetEl ? getListKind(targetEl) : null;
            const landingDepth = targetEl ? getListDepth(targetEl) : 1;
            const ancestors: Array<{
              readonly landed: number;
              readonly source: number;
            }> = [];
            let firstListSourceId: string | null | undefined;
            const remappedListIds = new Map<string, string>();
            const getRemappedListId = (srcKey: string): string => {
              let minted = remappedListIds.get(srcKey);
              if (!minted) {
                minted = `list_${allocateElementId()}`;
                remappedListIds.set(srcKey, minted);
              }
              return minted;
            };
            return sliceNodes.map((n) => {
              const kind = isElementNode(n) ? getListKind(n) : null;
              if (kind === null) {
                ancestors.length = 0;
                return n;
              }
              const source = getListDepth(n);
              while (ancestors.length > 0) {
                const top = ancestors.at(-1);
                if (!top || top.source < source) break;
                ancestors.pop();
              }
              const parent = ancestors.at(-1);
              const landed = parent
                ? parent.landed + source - parent.source
                : landingDepth;
              ancestors.push({ landed, source });
              const sourceId = nonEmptyString(n.listId) ?? null;
              const isJoinedHead = firstListSourceId === undefined;
              if (isJoinedHead) firstListSourceId = sourceId;
              const next: Record<string, unknown> = { ...n, indent: landed };
              if (targetEl && sourceId === firstListSourceId) {
                const targetId = nonEmptyString(targetEl.listId);
                if (targetId) {
                  next.listId = targetId;
                } else {
                  delete next.listId;
                }
                if (targetEl.listLevels !== undefined) {
                  next.listLevels = targetEl.listLevels;
                } else {
                  delete next.listLevels;
                }
                if (landed === landingDepth && kind === targetKind) {
                  if (targetEl.listStyle !== undefined) {
                    next.listStyle = targetEl.listStyle;
                  } else {
                    delete next.listStyle;
                  }
                }
                if (isJoinedHead && targetEl === target && isEmptyTextBlock) {
                  if (targetEl.listRestart !== undefined) {
                    next.listRestart = targetEl.listRestart;
                  }
                  if (targetEl.listStart !== undefined) {
                    next.listStart = targetEl.listStart;
                  }
                }
              } else {
                next.listId = getRemappedListId(sourceId ?? `__anon_${kind}`);
                const delta = landed - source;
                if (delta && n.listLevels && typeof n.listLevels === 'object') {
                  const levels: Record<string, unknown> = {};
                  for (const [key, rule] of Object.entries(n.listLevels)) {
                    const depth = Number(key) + delta;
                    if (depth > 0) {
                      levels[depth] = isNumber(rule?.restartAfter)
                        ? {
                            ...rule,
                            restartAfter:
                              rule.restartAfter === 0
                                ? 0
                                : Math.max(0, rule.restartAfter + delta),
                          }
                        : rule;
                    }
                  }
                  next.listLevels = levels;
                }
              }
              return next as unknown as ElementNode;
            });
          };

          const rootPrefixLen =
            parentPath.length === 0 && (!root || root === 'main')
              ? (activeSchema.rootConstraint?.prefix.length ?? 0)
              : 0;
          const inRequiredPrefix =
            rootPrefixLen > 0 && blockIdx < rootPrefixLen;

          if (
            isEmptyTextBlock &&
            openStart &&
            nodes.length === 1 &&
            originalCount > 1 &&
            isElementNode(nodes[0]) &&
            !activeSchema.isObject(nodes[0].type) &&
            !collectNodeText(nodes[0])
          ) {
            return false;
          }
          const parent = parentPath.length
            ? getNode(parentPath, root)
            : undefined;
          if (
            isEmptyTextBlock &&
            parent &&
            isElementNode(parent) &&
            isElementNode(nodes[0]) &&
            getListKind(nodes[0]) &&
            !activeSchema.canPlace(nodes, { parent, replace: true })
          ) {
            const at = (parentPath.at(-1) ?? 0) + 1;
            const outer = parentPath.slice(0, -1);
            const landed = rebaseListSliceNodes(nodes, null, true);
            if (
              !outer.length &&
              landed.some(
                (n) =>
                  isElementNode(n) &&
                  !activeSchema.allowsElementType('root', n.type)
              )
            ) {
              return false;
            }
            txHandle.insertNodes(outer, at, landed, root);
            selectEdge([...outer, at + landed.length - 1], root);
            return true;
          }
          const rebasedNodes = [...rebaseListSliceNodes(nodes, curBlock)];
          const head = rebasedNodes[0];
          const listHead = isElementNode(head) && !!getListKind(head);
          const keepTarget =
            isEmptyTextBlock &&
            isElementNode(curBlock) &&
            isElementNode(head) &&
            openStart > 0 &&
            head.children.every(isInlineOrText) &&
            (inRequiredPrefix ||
              (!parentPath.length &&
                !activeSchema.allowsElementType('root', head.type)) ||
              !listHead ||
              (!!head.childRoots && !slice.roots));
          if (keepTarget) {
            rebasedNodes[0] = { ...curBlock, children: head.children };
          } else if (
            listHead &&
            isEmptyTextBlock &&
            isElementNode(curBlock) &&
            !head.id &&
            curBlock.id
          ) {
            rebasedNodes[0] = {
              ...head,
              id: curBlock.id,
              ...(curBlock.textAlign ? { textAlign: curBlock.textAlign } : {}),
            };
          }
          const violatesRootConstraints = (netDelta: number): boolean => {
            if (
              parentPath.length !== 0 ||
              (root !== undefined && root !== 'main')
            ) {
              return false;
            }
            for (const n of rebasedNodes) {
              if (
                isElementNode(n) &&
                !activeSchema.allowsElementType('root', n.type)
              ) {
                return true;
              }
            }
            if (
              isNumber(activeSchema.rootMax) &&
              getRootChildren(root).length + netDelta > activeSchema.rootMax
            ) {
              return true;
            }
            return false;
          };

          if (
            (keepTarget || !inRequiredPrefix) &&
            (isEmptyParagraph ||
              (isEmptyTextBlock &&
                (startsWithNonTextBlock || listHead || keepTarget)))
          ) {
            if (violatesRootConstraints(rebasedNodes.length - 1)) return false;
            txHandle.nodes.replace(rebasedNodes, { at: blockPath, root });
            selectEdge(
              [...parentPath, blockIdx + rebasedNodes.length - 1],
              root
            );
            return true;
          }

          const isMergeableTextBlock = (
            n: Descendant | null | undefined
          ): n is ElementNode =>
            Boolean(
              n &&
              isElementNode(n) &&
              !activeSchema.isVoid(n.type) &&
              !activeSchema.isObject(n.type) &&
              !activeSchema.isInline(n.type) &&
              n.children.length > 0 &&
              n.children.every(isInlineOrText)
            );

          if (
            !inRequiredPrefix &&
            isMergeableTextBlock(curBlock) &&
            (rebasedNodes.length > 1 || !isMergeableTextBlock(rebasedNodes[0]))
          ) {
            const atEdge = (edge: Point | null) =>
              !!edge && !isRangeExpanded(pt, edge);
            const atStart = atEdge(txHandle.points.start(blockPath, root));
            const atEnd = atEdge(txHandle.points.end(blockPath, root));
            const split = !atStart && !atEnd;
            const firstNode = rebasedNodes[0];
            const last = rebasedNodes.at(-1);
            const multiple = rebasedNodes.length > 1;
            const mergeLast =
              multiple && (atStart || split) && isMergeableTextBlock(last);
            const mergeFirst =
              multiple &&
              (split || (atEnd && !mergeLast)) &&
              isMergeableTextBlock(firstNode) &&
              (split ||
                openStart ||
                !isElementNode(last) ||
                !activeSchema.getElementSlicePolicy?.(last.type)?.endMatter);
            if (mergeFirst || mergeLast || (split && !multiple)) {
              const middle = multiple
                ? rebasedNodes.slice(
                    mergeFirst ? 1 : 0,
                    mergeLast ? -1 : undefined
                  )
                : rebasedNodes;
              if (violatesRootConstraints(middle.length + (split ? 1 : 0))) {
                return false;
              }
              if (split) {
                txHandle.splitNode(pt.path, pt.offset, undefined, root);
              }
              if (mergeFirst) {
                const end = split ? txHandle.points.end(blockPath, root) : pt;
                if (end) {
                  insertInlineSliceAtPoint(end, firstNode.children, root);
                }
              }
              const index = blockIdx + (split || mergeFirst ? 1 : 0);
              if (middle.length) {
                txHandle.insertNodes(parentPath, index, middle, root);
              }
              const right = index + middle.length;
              if (mergeLast) {
                const start = txHandle.points.start(
                  [...parentPath, right],
                  root
                );
                if (start) insertInlineSliceAtPoint(start, last.children, root);
              } else {
                selectEdge([...parentPath, right - 1], root);
              }
              return true;
            }
          }

          if (violatesRootConstraints(rebasedNodes.length)) return false;
          const insertIdx = inRequiredPrefix
            ? Math.max(blockIdx + 1, rootPrefixLen)
            : pt.offset === 0 &&
                pt.path.at(-1) === 0 &&
                !isEmptyTextBlock &&
                !openStart &&
                !openEnd
              ? blockIdx
              : blockIdx + 1;
          txHandle.insertNodes(parentPath, insertIdx, rebasedNodes, root);
          selectEdge(
            [...parentPath, insertIdx + rebasedNodes.length - 1],
            root
          );
          return true;
        }

        if (targetSel?.kind === 'grid') {
          const gridCellPaths = gridPaths(targetSel);
          if (gridCellPaths.length > 0) {
            const normalizeCellBlocks = (
              cellType: string,
              rawList: readonly Descendant[]
            ): Descendant[] => {
              const defaultChild = createDefaultChildForElement(cellType);
              const defaultBlockType = isElementNode(defaultChild)
                ? defaultChild.type
                : activeSchema.element('p') &&
                    !activeSchema.element('paragraph')
                  ? 'p'
                  : 'paragraph';
              const cellBlocks: Descendant[] = [];
              let inlineBuf: Descendant[] = [];
              const flushInline = () => {
                if (inlineBuf.length === 0) return;
                cellBlocks.push({
                  children: coalesceAdjacentLeaves(inlineBuf),
                  type: defaultBlockType,
                });
                inlineBuf = [];
              };
              const visit = (list: readonly Descendant[]) => {
                for (const item of list) {
                  if (isInlineOrText(item)) {
                    inlineBuf.push(item);
                    continue;
                  }
                  flushInline();
                  if (!isElementNode(item)) continue;
                  if (activeSchema.allowsElementType(cellType, item.type)) {
                    cellBlocks.push(item);
                  } else if (
                    TABLE_CELL_NODE_TYPES.has(item.type) &&
                    item.children.length > 0
                  ) {
                    visit(item.children);
                  } else if (
                    item.children.length > 0 &&
                    item.children.every(isInlineOrText)
                  ) {
                    cellBlocks.push({
                      children: coalesceAdjacentLeaves(item.children),
                      type: defaultBlockType,
                    });
                  } else if (item.children.length > 0) {
                    visit(item.children);
                  }
                }
              };
              visit(rawList);
              flushInline();
              return cellBlocks.length > 0 ? cellBlocks : [defaultChild];
            };
            for (const cellPath of gridCellPaths) {
              const cellNode = getNode(cellPath, selRoot);
              if (!isElementNode(cellNode)) continue;
              const cellBlocks = normalizeCellBlocks(
                cellNode.type,
                cloneValue(nodes)
              );
              if (cellNode.children.length > 0) {
                txHandle.removeNodes(
                  cellPath,
                  0,
                  cellNode.children.length,
                  selRoot
                );
              }
              txHandle.insertNodes(cellPath, 0, cellBlocks, selRoot);
            }
            return true;
          }
        }

        if (targetSel?.kind === 'node' && targetSel.paths.length > 0) {
          const deduped = dedupeNodeSelectionPaths(targetSel.paths);
          if (deduped.length === 0) return false;
          const firstPath = deduped[0];
          const parentPath = firstPath.slice(0, -1);
          const insertIdx = firstPath.at(-1) ?? 0;
          const destination = getNode(firstPath, selRoot);
          const first = nodes[0];
          let inserted: readonly Descendant[] = nodes;
          if (
            isElementNode(destination) &&
            isElementNode(first) &&
            first.listType
          ) {
            if (
              slice.openStart &&
              nodes.length === 1 &&
              !collectNodeText(destination)
            ) {
              inserted = [{ ...destination, children: first.children }];
            } else if (destination.listType === first.listType) {
              const join = (n: Descendant): Descendant => {
                if (!isElementNode(n)) return n;
                const out: ElementNode & { listId?: unknown } = {
                  ...n,
                  children: n.children.map(join),
                };
                if (n.listType && n.listId === first.listId) {
                  if (destination.listId === undefined) delete out.listId;
                  else out.listId = destination.listId;
                }
                return out;
              };
              inserted = nodes.map(join);
            }
          }
          removeSelectedPaths(deduped, selRoot);
          txHandle.insertNodes(parentPath, insertIdx, inserted, selRoot);
          selectEdge([...parentPath, insertIdx + nodes.length - 1], selRoot);
          return true;
        }

        const rootLen =
          selRoot && curValue.roots && Object.hasOwn(curValue.roots, selRoot)
            ? curValue.roots[selRoot].length
            : getDocMainChunks(curValue).length;
        txHandle.insertNodes([], rootLen, nodes, selRoot);
        return true;
      },
    },
    table: (() => {
      type TableAxisOpts = {
        readonly at?: Path | Point | Selection | null;
        readonly before?: boolean;
        readonly index?: number;
        readonly root?: string;
      };
      interface PlacedCell {
        readonly c: number;
        readonly cell: ElementNode;
        readonly col: number;
        readonly colSpan: number;
        readonly r: number;
        readonly rowSpan: number;
      }

      const getSpan = (
        cell: Readonly<Record<string, unknown>>,
        key: 'colSpan' | 'rowSpan'
      ): number => {
        const raw = cell[key];
        return isNumber(raw) && Number.isSafeInteger(raw) && raw > 1
          ? Math.min(1000, raw)
          : 1;
      };

      const buildGrid = (rows: readonly ElementNode[]) => {
        const height = rows.length;
        const occupied: PlacedCell[][] = Array.from(
          { length: height },
          () => []
        );
        const rowType = rows[0].type;
        let cellType: string | undefined;
        let paraType = activeSchema.nodes.has('paragraph') ? 'paragraph' : 'p';
        const byRow: PlacedCell[][] = Array.from({ length: height }, () => []);
        let width = 0;
        for (let r = 0; r < height; r += 1) {
          const row = rows[r];
          let col = 0;
          for (let c = 0; c < row.children.length; c += 1) {
            const child = row.children[c];
            if (!isElementNode(child)) continue;
            if (!cellType) {
              const inner = child.children[0];
              if (isElementNode(inner)) paraType = inner.type;
              if (
                child.type === 'td' ||
                child.type === 'tableCell' ||
                child.type === 'table-cell'
              ) {
                cellType = child.type;
              }
            }
            while (occupied[r][col]) col += 1;
            const cs = getSpan(child, 'colSpan');
            const rs = Math.min(height - r, getSpan(child, 'rowSpan'));
            const placed: PlacedCell = {
              c,
              cell: child,
              col,
              colSpan: cs,
              r,
              rowSpan: rs,
            };
            byRow[r].push(placed);
            for (let rr = r; rr < r + rs; rr += 1) {
              for (let cc = col; cc < col + cs; cc += 1) {
                occupied[rr][cc] ??= placed;
              }
            }
            if (col + cs > width) width = col + cs;
            col += cs;
          }
        }
        const emptyCell = (): ElementNode => ({
          children: [{ children: [{ text: '' }], type: paraType }],
          type: cellType ?? (rowType === 'tableRow' ? 'tableCell' : 'td'),
        });
        return { byRow, occupied, width, emptyCell, rowType };
      };

      const editAxis =
        (axis: 'row' | 'column', insert: boolean) =>
        (
          tablePathOrOpts?: Path | TableAxisOpts,
          explicitIndex?: number
        ): boolean => {
          const opts: TableAxisOpts | undefined = Array.isArray(tablePathOrOpts)
            ? undefined
            : asObject(tablePathOrOpts);
          const selRoot = normalizeRoot(opts?.root ?? getSelectionRoot(curSel));
          const target = Array.isArray(tablePathOrOpts)
            ? tablePathOrOpts
            : (opts?.at ?? curSel);
          let candidatePath: Path | undefined;
          if (Array.isArray(target)) candidatePath = target;
          else if (target && typeof target === 'object') {
            if ('path' in target && Array.isArray(target.path)) {
              candidatePath = target.path;
            } else if ('kind' in target) {
              if (target.kind === 'text') candidatePath = target.anchor.path;
              if (target.kind === 'node') candidatePath = target.paths[0];
              if (target.kind === 'grid') candidatePath = target.tablePath;
            }
          }
          if (!candidatePath?.length) return false;

          const table = findAncestor(
            getNode,
            candidatePath,
            selRoot,
            null,
            (node) => node.type === 'table',
            candidatePath.length
          );
          if (!table) return false;
          let [containerNode, containerPath] = table;
          if (candidatePath.length > containerPath.length) {
            const maybeSectionIdx = candidatePath[containerPath.length];
            const maybeSection = containerNode.children[maybeSectionIdx];
            if (
              maybeSection &&
              isElementNode(maybeSection) &&
              (maybeSection.type === 'tbody' ||
                maybeSection.type === 'thead' ||
                maybeSection.type === 'tfoot')
            ) {
              containerPath = [...containerPath, maybeSectionIdx];
              containerNode = maybeSection;
            }
          }
          const rows: ElementNode[] = [];
          const rowChildIndices: number[] = [];
          for (let i = 0; i < containerNode.children.length; i += 1) {
            const child = containerNode.children[i];
            if (isElementNode(child) && TABLE_ROW_TYPES.has(child.type)) {
              rows.push(child);
              rowChildIndices.push(i);
            }
          }
          if (!rows.length) return false;
          const rowIdx = rowChildIndices.indexOf(
            candidatePath[containerPath.length]
          );
          const after = insert && !opts?.before;
          const explicitIdx = isNumber(explicitIndex)
            ? explicitIndex
            : isNumber(opts?.index)
              ? opts.index
              : undefined;

          const validIndex = (index: number, size: number) =>
            Number.isSafeInteger(index) &&
            index >= 0 &&
            (insert || (size > 1 && index < size));
          const rowIndex =
            explicitIdx ??
            (rowIdx === -1
              ? insert
                ? rows.length
                : 0
              : rowIdx + (after ? 1 : 0));
          if (axis === 'row' && !validIndex(rowIndex, rows.length)) {
            return false;
          }
          const { byRow, occupied, width, emptyCell, rowType } =
            buildGrid(rows);
          const rowPath = (r: number) => [...containerPath, rowChildIndices[r]];
          const changeSpan = (hit: PlacedCell, key: 'rowSpan' | 'colSpan') => {
            const span = hit[key] + (insert ? 1 : -1);
            txHandle.setNodeProps(
              [...containerPath, rowChildIndices[hit.r], hit.c],
              { [key]: span > 1 ? span : undefined },
              selRoot
            );
          };
          if (axis === 'column') {
            const cellIdx = candidatePath[containerPath.length + 1];
            const cell =
              explicitIdx === undefined && cellIdx !== undefined
                ? byRow[rowIdx]?.find((p) => p.c === cellIdx)
                : undefined;
            const column =
              explicitIdx ??
              (cell
                ? cell.col + (after ? cell.colSpan : 0)
                : insert
                  ? width
                  : 0);
            if (!validIndex(column, width)) return false;
            const index = Math.min(column, width);
            for (let r = 0; r < rows.length; r += 1) {
              const hit = occupied[r][index];
              if (insert && (!hit || hit.col === index)) {
                const at = byRow[r].filter((p) => p.col < index).length;
                txHandle.insertNodes(rowPath(r), at, [emptyCell()], selRoot);
              } else if (hit?.r === r) {
                if (hit.colSpan > 1) changeSpan(hit, 'colSpan');
                else txHandle.removeNodes(rowPath(r), hit.c, 1, selRoot);
              }
            }
            return true;
          }
          const index = Math.min(rowIndex, rows.length);
          let spanningCols = 0;
          for (let r = 0; r < index; r += 1) {
            for (const cell of byRow[r]) {
              if (r + cell.rowSpan > index) {
                spanningCols += cell.colSpan;
                changeSpan(cell, 'rowSpan');
              }
            }
          }
          if (insert) {
            const at = rowChildIndices[index] ?? rowChildIndices[index - 1] + 1;
            const children = Array.from(
              { length: Math.max(1, width - spanningCols) },
              emptyCell
            );
            txHandle.insertNodes(
              containerPath,
              at,
              [{ children, type: rowType }],
              selRoot
            );
          } else {
            const nextRow = byRow[index + 1];
            let inserted = 0;
            for (const carry of byRow[index]) {
              if (carry.rowSpan <= 1) continue;
              const cell = { ...cloneValue(carry.cell) };
              if (carry.rowSpan > 2) cell.rowSpan = carry.rowSpan - 1;
              else delete cell.rowSpan;
              if (carry.colSpan > 1) cell.colSpan = carry.colSpan;
              if (!isString(cell.type) || !cell.type) {
                cell.type = emptyCell().type;
              }
              if (!cell.children.length) cell.children = emptyCell().children;
              const at =
                nextRow.filter((p) => p.col < carry.col).length + inserted;
              txHandle.insertNodes(rowPath(index + 1), at, [cell], selRoot);
              inserted += 1;
            }
            txHandle.removeNodes(
              containerPath,
              rowChildIndices[index],
              1,
              selRoot
            );
          }
          return true;
        };
      const removeColumn = editAxis('column', false);
      const removeRow = editAxis('row', false);
      const runTableCommand = (
        command: 'resize' | 'setCellBackground',
        input: unknown
      ): boolean => {
        assertOpen();
        const editor = params.editor as
          | import('./editor-types').Editor
          | undefined;
        const table = editor?.kit.pluginsByKey.get('table');
        if (!table) return false;
        const commands = txHandle.plugin(table.handle);
        return commands[command]?.(input) ?? false;
      };

      return {
        deleteColumn: removeColumn,
        deleteRow: removeRow,
        insertColumn: editAxis('column', true),
        insertRow: editAxis('row', true),
        removeColumn,
        removeRow,
        resize: (input: unknown) => runTableCommand('resize', input),
        setCellBackground: (input: unknown) =>
          runTableCommand('setCellBackground', input),
      };
    })(),
    tags: {
      add: (tag: string) => {
        assertOpen();
        (txTags ??= new Set<string>()).add(tag);
        if (tag === 'history-skip') {
          saveFlag = false;
        }
      },
      has: (tag: string) => (txTags ? txTags.has(tag) : false),
    },
    text: {
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => {
        if (Array.isArray(pathOrOpts)) {
          txHandle.deleteText(pathOrOpts, offset ?? 0, length ?? 0, root);
          return;
        }
        const opts = asObject(pathOrOpts);
        const at = opts?.at;
        const implicit = at === undefined;
        const rawRoot = explicitRootOf(opts);
        const resolved = resolveTxTarget(rawRoot, at);
        if (resolved === INVALID_ROOT) return;
        const range = implicit
          ? curSel?.kind === 'text'
            ? curSel
            : null
          : isRangeLike(at)
            ? at
            : null;
        if (range) {
          if (implicit && normalizeRoot(range.root) !== resolved) return;
          const { anchor, focus } = range;
          if (isRangeExpanded(anchor, focus)) {
            const whole = coversWholeRoot(anchor, focus, resolved);
            const before = recordedSteps.length;
            const hadSelection = curSel !== null;
            const next = txDelete.deleteExpandedTextRange(
              anchor,
              focus,
              resolved,
              opts?.hanging !== true
            );
            if ((implicit || (hadSelection && curSel === null)) && next) {
              setCollapsedSelection(next, resolved);
            }
            if (before === recordedSteps.length) return;
            if (implicit && curSel?.kind === 'text') {
              const adjusted = moveExpandedInlineEdgeDeleteOutside(
                anchor,
                focus,
                curSel.anchor,
                resolved
              );
              if (isRangeExpanded(adjusted, curSel.anchor)) {
                setCollapsedSelection(adjusted, resolved);
              }
            }
            if (whole) resetWholeRootBlock(resolved);
            return;
          }
          const distance = opts?.distance;
          if (
            implicit &&
            (!isString(opts?.unit) || opts.unit === 'character') &&
            (!isNumber(distance) ||
              !Number.isFinite(distance) ||
              distance < 2) &&
            deleteEmptyInline(anchor, resolved)
          ) {
            return;
          }
          txDelete.deleteAtPoint(anchor, resolved, implicit, opts);
        } else if (isPointLike(at)) {
          txDelete.deleteAtPoint(at, resolved, false, opts);
        } else if (Array.isArray(at)) {
          const point =
            opts?.reverse === false
              ? txHandle.points.start(at, resolved)
              : txHandle.points.end(at, resolved);
          if (point) txDelete.deleteAtPoint(point, resolved, false, opts);
        }
      },
      deleteBackward: (opts?: {
        readonly distance?: number;
        readonly root?: string;
        readonly unit?: 'character' | 'line' | 'word';
      }) => deleteInDirection(true, opts),
      deleteForward: (opts?: {
        readonly distance?: number;
        readonly root?: string;
        readonly unit?: 'character' | 'line' | 'word';
      }) => deleteInDirection(false, opts),
      insert: (
        textOrPath: string | Path,
        offsetOrOpts?: number | { readonly at?: any; readonly root?: string },
        text?: string,
        root?: string
      ) =>
        (txHandle.insertText as (...args: any[]) => any)(
          textOrPath,
          offsetOrOpts,
          text,
          root
        ),
      string: (
        at?:
          | Path
          | Selection
          | {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            },
        root?: string
      ): string => {
        if (Array.isArray(at) && at.length) {
          const n = getNode(at, root);
          return n ? collectNodeText(n) : '';
        }
        if (isRangeLike(at)) {
          const rangeRoot = normalizeRoot(
            root ?? explicitRootOf(at) ?? explicitRootOf(at.anchor)
          );
          return rangeText(at, rangeRoot, getNode, txHandle.nodes.entries);
        }
        return getRootChildren(root).map(collectNodeText).join('\n');
      },
    },
    unique: {
      holder: (
        property: string,
        value: unknown,
        opts?: { readonly root?: string }
      ) => {
        if (value === undefined) return null;
        const explicitRoot = opts?.root;
        const matchesNode = (n: Descendant): boolean =>
          isElementNode(n) &&
          Object.hasOwn(n, property) &&
          sameValue((n as Readonly<Record<string, unknown>>)[property], value);

        const found = findNodeAcrossRoots(
          matchesNode,
          normalizeRoot(explicitRoot),
          explicitRoot === 'main'
        );
        if (!found) return null;
        const key = (
          params.getNodeKey
            ? params.getNodeKey(found.node)
            : isElementNode(found.node) && isString(found.node.id)
              ? found.node.id
              : ''
        ) as import('./types').NodeKey;
        return Object.freeze({
          key,
          path: found.path,
          root: found.root ?? 'main',
        });
      },
    },
    value: Object.assign(getValue, {
      get: getValue,
      repair: () => {
        assertOpen();
        repairRequested = true;
      },
      replace: (input: Parameters<Transaction['value']['replace']>[0]) => {
        assertOpen();
        const next = 'document' in input ? input.document : input;
        if ('document' in input) {
          assertEnvelopeSchema(input, activeSchema.identity());
          activeSchema.assertDocument(next, { unknown: 'preserve' });
        }
        if ('records' in next) validateSharedStateRecords(next.records);
        const standalone = recordedSteps.length === 0;
        valueReplaced = true;
        const doc = Array.isArray(next) ? null : (next as DocumentValue);
        replacing = !!doc && !!params.ids;
        const nextDoc = doc && params.ids ? params.ids.fill(doc) : doc;
        const nextChildren = nextDoc
          ? nextDoc.children
          : (next as readonly Descendant[]);
        const prevChunks = getDocMainChunks(curValue);
        diffChildList(
          [],
          (i) => chunkedGet(prevChunks, i),
          prevChunks.length,
          nextChildren,
          undefined,
          false
        );
        if (!nextDoc) {
          if (standalone) replacementEnd = recordedSteps.length;
          return;
        }

        for (const rName of Object.keys(nextDoc.roots ?? {})) {
          assertSafeObjectKey(rName, 'root name');
        }
        const prevRoots = curValue.roots ?? {};
        const nextRoots = nextDoc.roots ?? {};
        for (const rName of Object.keys(prevRoots)) {
          if (!Object.hasOwn(nextRoots, rName)) deleteRoot(rName);
        }
        for (const rName of Object.keys(nextRoots)) {
          const nextRootNodes = Object.hasOwn(nextRoots, rName)
            ? nextRoots[rName]
            : undefined;
          if (nextRootNodes === undefined) continue;
          if (!Object.hasOwn(prevRoots, rName)) {
            createRoot(rName, nextRootNodes);
            continue;
          }
          const prevRootNodes = prevRoots[rName];
          if (prevRootNodes === nextRootNodes) continue;
          diffChildList(
            [],
            (i) => prevRootNodes[i],
            prevRootNodes.length,
            nextRootNodes,
            rName,
            true
          );
        }
        const prevRecs = curValue.records ?? {};
        const nextRecs = nextDoc.records ?? {};
        const retained =
          !('document' in input) &&
          !('records' in next) &&
          !txHandle.tags.has?.('collaboration-snapshot')
            ? (params.editor as Editor | undefined)?.kit.schemaConfig?.records
            : undefined;
        for (const col of new Set([
          ...Object.keys(prevRecs),
          ...Object.keys(nextRecs),
        ])) {
          if (
            isObj(retained) &&
            (retained as Record<string, { onReplace?: string }>)[col]
              ?.onReplace === 'retain'
          ) {
            continue;
          }
          diffRecordMaps(
            Object.hasOwn(prevRecs, col) ? prevRecs[col] : undefined,
            Object.hasOwn(nextRecs, col) ? nextRecs[col] : undefined,
            (id) => deleteRecord(col, id),
            (id, val) => setRecord(col, id, val)
          );
        }
        replacing = false;
        params.ids?.replace(curValue);
        const rawMeta = (nextDoc as { metadata?: unknown }).metadata;
        const metaPatch: Record<string, unknown> = {};
        diffRecordMaps(
          curValue.meta ?? EMPTY_META,
          {
            ...(isObj(rawMeta) ? rawMeta : {}),
            ...(nextDoc.meta && typeof nextDoc.meta === 'object'
              ? nextDoc.meta
              : {}),
          },
          (k) => {
            metaPatch[k] = undefined;
          },
          (k, v) => {
            metaPatch[k] = v;
          }
        );
        if (Object.keys(metaPatch).length > 0) setMeta(metaPatch);
        const { selection } = input as {
          readonly selection?: Selection | null;
        };
        if (selection !== undefined) txHandle.setSelection(selection);
        if (standalone) replacementEnd = recordedSteps.length;
      },
    }),
    view: {},
  };

  const txDelete = createTxDeleteHelpers(
    txHandle,
    setCollapsedSelection,
    getNode,
    childrenAt,
    findEdgeTextPoint
  );

  const txProxy = new Proxy(
    txHandle as unknown as Record<PropertyKey, unknown>,
    {
      get(target, prop, receiver) {
        if (prop in target) {
          return Reflect.get(target, prop, receiver);
        }
        if (isString(prop) && prop !== 'then' && prop !== 'toJSON') {
          const kit = (
            params.editor as
              | {
                  readonly kit?: {
                    readonly pluginsByKey?: ReadonlyMap<
                      string,
                      {
                        readonly handle?: {
                          readonly handle?: { readonly key: string };
                          readonly key?: string;
                        };
                      }
                    >;
                  };
                }
              | undefined
          )?.kit;
          const entry = kit?.pluginsByKey?.get(prop);
          if (entry?.handle) {
            return params.resolvePlugin?.(entry.handle);
          }
        }
        return undefined;
      },
    }
  ) as unknown as Transaction;

  return {
    applyStagedFields: () => {
      if (!params.stateFields || !stagedFields) return;
      for (const [field, value] of stagedFields) {
        params.stateFields.set(field, value);
      }
    },
    gcOrphanedChildRoots,
    getCurSel: () => curSel,
    getCurStoredMarks: () => curStoredMarks,
    getCurValue: () => curValue,
    getEffects: () =>
      emittedEffects ? emittedEffects.slice() : EMPTY_TX_EFFECTS,
    getHistoryFlags: () =>
      mergeFlag === undefined && saveFlag === undefined
        ? EMPTY_HISTORY_FLAGS
        : {
            ...(mergeFlag !== undefined ? { merge: mergeFlag } : {}),
            ...(saveFlag !== undefined ? { save: saveFlag } : {}),
          },
    getSteps: () => recordedSteps,
    getReconfiguration: () => reconfiguration,
    getTags: () => (txTags ? Array.from(txTags) : EMPTY_TX_TAGS),
    hasFieldChanges: () => (stagedFields ? stagedFields.size > 0 : false),
    isRepairRequested: () => repairRequested,
    isValueReplace: () => valueReplaced,
    isPureReplacement: () => recordedSteps.length === replacementEnd,
    repairEmptyElements,
    repairInlineBoundaries,
    repairRootPrefix,
    seal: () => {
      sealed = true;
    },
    txHandle: txProxy,
  };
}
