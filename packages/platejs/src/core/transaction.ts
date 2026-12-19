import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathIsAncestor,
  pathStartsWith,
  sameValue,
} from './clone';
import type { PluginHandleAccess } from './plugins';
import { countWork } from './ports';
import {
  applyTreePropertyDefaults,
  compileSchema,
  type CompiledSchema,
} from './schema';
import { allocateElementId } from './session';
import { mapPath } from './step-mapping';
import { normalizeRoot } from './step-validate';
import {
  applyStep,
  getNodeAtDoc,
  mapSelection,
  type StepNodeObserver,
} from './steps';
import { SelectionApi } from './tree-api';
import {
  createTxDeleteHelpers,
  findInListDir,
  hasSameLeafMarks,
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

function dedupeNodeSelectionPaths(paths: readonly Path[]): Path[] {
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

const TABLE_CELL_NODE_TYPES = new Set([
  'table-cell',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'td',
  'th',
]);

function extractFilterNodeTypes(typeSpec: unknown): ReadonlySet<string> | null {
  if (typeSpec === undefined || typeSpec === null) return null;
  const items = Array.isArray(typeSpec) ? typeSpec : [typeSpec];
  const out = new Set<string>();
  for (const item of items) {
    if (typeof item === 'string') {
      out.add(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const handle =
        rec.handle && typeof rec.handle === 'object'
          ? (rec.handle as Record<string, unknown>)
          : rec.base && typeof rec.base === 'object'
            ? (rec.base as Record<string, unknown>)
            : null;
      const spec =
        (handle?.spec && typeof handle.spec === 'object'
          ? (handle.spec as Record<string, unknown>)
          : null) ??
        (rec.spec && typeof rec.spec === 'object'
          ? (rec.spec as Record<string, unknown>)
          : null);
      const schemaSpec =
        (rec.schema && typeof rec.schema === 'object'
          ? (rec.schema as Record<string, unknown>)
          : null) ??
        (handle?.schema && typeof handle.schema === 'object'
          ? (handle.schema as Record<string, unknown>)
          : null) ??
        (spec?.schema && typeof spec.schema === 'object'
          ? (spec.schema as Record<string, unknown>)
          : null);
      const nodeSpec =
        (rec.node && typeof rec.node === 'object'
          ? (rec.node as Record<string, unknown>)
          : null) ??
        (handle?.node && typeof handle.node === 'object'
          ? (handle.node as Record<string, unknown>)
          : null) ??
        (spec?.node && typeof spec.node === 'object'
          ? (spec.node as Record<string, unknown>)
          : null);
      const resolved =
        typeof schemaSpec?.type === 'string' && schemaSpec.type.length > 0
          ? schemaSpec.type
          : typeof nodeSpec?.type === 'string' && nodeSpec.type.length > 0
            ? nodeSpec.type
            : typeof handle?.key === 'string' && handle.key.length > 0
              ? handle.key
              : typeof rec.key === 'string' && rec.key.length > 0
                ? rec.key
                : typeof handle?.name === 'string' && handle.name.length > 0
                  ? handle.name
                  : typeof rec.name === 'string' && rec.name.length > 0
                    ? rec.name
                    : undefined;
      if (resolved) out.add(resolved);
    }
  }
  return out;
}

function readPersistedStateField<T>(
  doc: DocumentValue,
  field: {
    readonly collab?: string;
    readonly initial: () => T;
    readonly key?: string;
    readonly persist?: {
      readonly decode?: (raw: unknown) => T;
      readonly encode?: (value: T) => unknown;
    };
  }
): { readonly found: boolean; readonly value?: T } {
  const key = typeof field.key === 'string' ? field.key : undefined;
  if (!key || (!field.persist && field.collab !== 'shared')) {
    return { found: false };
  }
  const recs = doc.records;
  if (recs && typeof recs === 'object') {
    for (const setName of ['shared-state', 'v4.registers'] as const) {
      const col = Object.hasOwn(recs, setName) ? recs[setName] : undefined;
      if (!col || typeof col !== 'object' || !Object.hasOwn(col, key)) continue;
      const entry = col[key];
      if (!entry || typeof entry !== 'object' || !('value' in entry)) continue;
      let raw = (entry as { readonly value?: unknown }).value;
      if (
        raw &&
        typeof raw === 'object' &&
        'value' in raw &&
        Object.keys(raw).length === 1
      ) {
        raw = (raw as { readonly value?: unknown }).value;
      }
      const decoded =
        typeof field.persist?.decode === 'function'
          ? field.persist.decode(raw)
          : (raw as T);
      return { found: true, value: decoded };
    }
  }
  if (
    doc.meta &&
    typeof doc.meta === 'object' &&
    Object.hasOwn(doc.meta, key)
  ) {
    let raw = doc.meta[key];
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      'value' in raw &&
      (Object.keys(raw).length === 1 ||
        (Object.keys(raw).length === 2 && 'version' in raw))
    ) {
      raw = (raw as { readonly value?: unknown }).value;
    }
    const decoded =
      typeof field.persist?.decode === 'function'
        ? field.persist.decode(raw)
        : (raw as T);
    return { found: true, value: decoded };
  }
  return { found: false };
}

function normalizeSelectionRoot(root: unknown): string | undefined {
  return typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;
}

function normalizeSelectionInput(
  selection: Selection | null
): Selection | null {
  if (!selection) return null;
  const cloned = cloneValue(selection) as unknown as Record<string, unknown>;
  if (
    typeof cloned.kind !== 'string' &&
    Array.isArray(cloned.path) &&
    typeof cloned.offset === 'number' &&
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
    typeof cloned.kind !== 'string' &&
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
  return typeof collection === 'string'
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
  readonly replaceChildren: (...args: any[]) => any;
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
      nextChildren: DocumentValue | readonly Descendant[]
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
  assertSafeObjectKey(id, 'record id');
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
  if (
    typeof blockProps.id === 'string' &&
    (!props || !Object.hasOwn(props, 'id'))
  ) {
    blockProps.id = allocateSplitId(blockProps.id);
  }
  if (props) Object.assign(blockProps, cloneValue(props));
  return blockProps;
}

const optRoot = (root?: string): { readonly root?: string } =>
  root !== undefined ? { root } : {};

const parentAndIndex = (path: Path): readonly [Path, number] => [
  path.slice(0, -1),
  path.at(-1) ?? 0,
];

function isUnknownPreserveSchema(schema: CompiledSchema): boolean {
  const rec = schema as Readonly<Record<string, unknown>>;
  if (rec.unknown === 'preserve' || rec.unknownPolicy === 'preserve') {
    return true;
  }
  const cfg = rec.schemaConfig ?? rec.config;
  return Boolean(
    cfg &&
    typeof cfg === 'object' &&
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
  readonly beforeStoredMarks: Readonly<Record<string, unknown>> | null;
  readonly beforeValue: DocumentValue;
  readonly editor?: unknown;
  readonly getNodeKey?: (node: object) => import('./types').NodeKey;
  readonly isNonEditableElement?: (type: string) => boolean;
  readonly isSuggesting?: () => boolean;
  readonly onReplaceNode: StepNodeObserver;
  readonly projectForRead?: (value: DocumentValue) => DocumentValue;
  readonly resolvePlugin?: (handle: {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  }) => unknown;
  readonly schema?: CompiledSchema;
  readonly stateFields?: Map<object, unknown>;
}): TransactionRunnerState {
  let curValue = params.beforeValue;
  let curSel = params.beforeSel;
  let curStoredMarks = params.beforeStoredMarks;
  const recordedSteps: Step[] = [];
  let stagedFields: Map<object, unknown> | null = null;
  let emittedEffects: Array<{
    readonly type: unknown;
    readonly value: unknown;
  }> | null = null;
  let txTags: Set<string> | null = null;
  let removedChildRootCandidates: Set<string> | null = null;
  let saveFlag: boolean | undefined;
  let mergeFlag: boolean | undefined;
  let valueReplaced = false;
  let repairRequested = false;
  let sealed = false;
  const activeSchema = params.schema ?? DEFAULT_TX_SCHEMA;

  const isSharedChildRootSlot = (elType: string, slot: string): boolean => {
    const declared = activeSchema.getElementContentRoots(elType);
    const slotSpec =
      declared && Object.hasOwn(declared, slot) ? declared[slot] : undefined;
    return Boolean(
      slotSpec &&
      typeof slotSpec === 'object' &&
      (slotSpec as { readonly ownership?: unknown }).ownership === 'shared'
    );
  };

  const resolveCopyDropPolicy = (
    rawProp: unknown
  ): { readonly drop: boolean; readonly generate?: () => unknown } => {
    if (!rawProp || typeof rawProp !== 'object') return { drop: false };
    const rec = rawProp as Record<string, unknown>;
    const lifecycle =
      rec.lifecycle && typeof rec.lifecycle === 'object'
        ? (rec.lifecycle as Record<string, unknown>)
        : undefined;
    const val =
      rec.value && typeof rec.value === 'object'
        ? (rec.value as Record<string, unknown>)
        : undefined;
    const valOpts =
      val?.opts && typeof val.opts === 'object'
        ? (val.opts as Record<string, unknown>)
        : undefined;
    const recOpts =
      rec.opts && typeof rec.opts === 'object'
        ? (rec.opts as Record<string, unknown>)
        : undefined;
    const copyMode =
      rec.copy ??
      lifecycle?.copy ??
      val?.copy ??
      valOpts?.copy ??
      recOpts?.copy;
    if (copyMode !== 'drop') return { drop: false };
    const gen =
      typeof rec.generate === 'function'
        ? (rec.generate as () => unknown)
        : typeof val?.generate === 'function'
          ? (val.generate as () => unknown)
          : typeof valOpts?.generate === 'function'
            ? (valOpts.generate as () => unknown)
            : typeof recOpts?.generate === 'function'
              ? (recOpts.generate as () => unknown)
              : undefined;
    return { drop: true, ...(gen ? { generate: gen } : {}) };
  };

  const matchesElementPropTarget = (
    targetSpec: unknown,
    elType: string,
    groups: ReadonlySet<string>
  ): boolean => {
    if (targetSpec === undefined || targetSpec === null) return true;
    if (typeof targetSpec !== 'object') return false;
    const t = targetSpec as Record<string, unknown>;
    if (t.kind === 'all' || t.kind === 'anyElement') return true;
    if (t.kind === 'type' && typeof t.type === 'string') {
      return t.type === elType;
    }
    if (
      (t.kind === 'types' || t.kind === 'elements') &&
      Array.isArray(t.types)
    ) {
      return t.types.includes(elType);
    }
    if (t.kind === 'group' && typeof t.group === 'string') {
      return groups.has(t.group);
    }
    if (t.kind === 'groups' && Array.isArray(t.groups)) {
      return t.groups.some((g) => typeof g === 'string' && groups.has(g));
    }
    if (t.kind === 'any' && Array.isArray(t.rules)) {
      return t.rules.some((sub) =>
        matchesElementPropTarget(sub, elType, groups)
      );
    }
    return false;
  };

  const applyCopyPropertyPolicies = (list: Descendant[]): Descendant[] => {
    const schemaRec = activeSchema as Readonly<Record<string, unknown>>;
    const schemaPropsArr = Array.isArray(schemaRec.properties)
      ? (schemaRec.properties as readonly unknown[])
      : undefined;
    return list.map((node) => {
      if (!isElementNode(node)) return node;
      const elDef = activeSchema.element(node.type) as
        | {
            readonly group?: string;
            readonly groups?: readonly string[];
            readonly properties?: Readonly<Record<string, unknown>>;
          }
        | undefined;
      const elProps = elDef?.properties;
      let nextRec: Record<string, unknown> | undefined;

      const applyOne = (propKey: string, rawProp: unknown) => {
        if (!isSafeObjectKey(propKey)) return;
        const policy = resolveCopyDropPolicy(rawProp);
        if (!policy.drop) return;
        nextRec ??= { ...node };
        if (policy.generate) {
          nextRec[propKey] = policy.generate();
        } else {
          delete nextRec[propKey];
        }
      };

      if (elProps && typeof elProps === 'object') {
        for (const [k, rawProp] of Object.entries(elProps)) {
          applyOne(k, rawProp);
        }
      }

      if (schemaPropsArr && schemaPropsArr.length > 0) {
        const groupSet = new Set<string>();
        if (typeof elDef?.group === 'string') {
          for (const g of elDef.group.split(/\s+/)) {
            if (g) groupSet.add(g);
          }
        }
        if (Array.isArray(elDef?.groups)) {
          for (const g of elDef.groups) {
            if (typeof g === 'string' && g) groupSet.add(g);
          }
        }
        for (const entry of schemaPropsArr) {
          if (!entry || typeof entry !== 'object') continue;
          const propRec = entry as Record<string, unknown>;
          if (
            propRec.placement !== 'element' ||
            typeof propRec.key !== 'string'
          ) {
            continue;
          }
          if (!matchesElementPropTarget(propRec.target, node.type, groupSet)) {
            continue;
          }
          applyOne(propRec.key, propRec);
        }
      }

      const nextChildren = applyCopyPropertyPolicies(
        node.children as Descendant[]
      );
      if (nextRec) {
        nextRec.children = nextChildren;
        return nextRec as unknown as ElementNode;
      }
      return nextChildren !== node.children
        ? { ...node, children: nextChildren }
        : node;
    });
  };

  const isSetChildRootSlot = (elType: string, slot: string): boolean => {
    const declared = activeSchema.getElementContentRoots(elType);
    const slotSpec =
      declared && Object.hasOwn(declared, slot) ? declared[slot] : undefined;
    const structure =
      slotSpec && typeof slotSpec === 'object'
        ? (slotSpec as { readonly structure?: unknown }).structure
        : undefined;
    return Boolean(
      structure &&
      typeof structure === 'object' &&
      (structure as { readonly kind?: unknown }).kind === 'set'
    );
  };

  const getSetContentRoots = (): ReadonlySet<string> => {
    let bySchema = setContentRootsCache.get(curValue);
    const cached = bySchema?.get(activeSchema);
    if (cached) return cached;
    const found = new Set<string>();
    const scanNodes = (nodes: readonly Descendant[]): void => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        const cr = n.childRoots;
        if (cr && typeof cr === 'object') {
          for (const [slot, refKey] of Object.entries(cr)) {
            if (
              typeof refKey === 'string' &&
              refKey.length > 0 &&
              isSetChildRootSlot(n.type, slot)
            ) {
              found.add(refKey);
            }
          }
        }
        if (n.children.length > 0) scanNodes(n.children);
      }
    };
    scanNodes(curValue.children);
    if (curValue.roots) {
      for (const [key, rootNodes] of Object.entries(curValue.roots)) {
        if (Object.hasOwn(curValue.roots, key) && Array.isArray(rootNodes)) {
          scanNodes(rootNodes);
        }
      }
    }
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
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const cr = node.childRoots;
      if (cr && typeof cr === 'object') {
        for (const [slot, refKey] of Object.entries(cr)) {
          if (
            typeof refKey === 'string' &&
            isSafeObjectKey(refKey) &&
            !isSharedChildRootSlot(node.type, slot)
          ) {
            out.add(refKey);
          }
        }
      }
      collectExclusiveChildRoots(node.children, out);
    }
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
      const externalRefCounts = new Map<string, number>();
      const scanRefs = (
        nodes: readonly Descendant[],
        ownerRoot: string | undefined
      ): void => {
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          const cr = n.childRoots;
          if (cr && typeof cr === 'object') {
            for (const val of Object.values(cr)) {
              if (typeof val === 'string' && val !== ownerRoot) {
                externalRefCounts.set(
                  val,
                  (externalRefCounts.get(val) ?? 0) + 1
                );
              }
            }
          }
          scanRefs(n.children, ownerRoot);
        }
      };
      scanRefs(curValue.children, undefined);
      for (const [rootName, rootNodes] of Object.entries(curValue.roots)) {
        if (
          Object.hasOwn(curValue.roots, rootName) &&
          Array.isArray(rootNodes)
        ) {
          scanRefs(rootNodes, rootName);
        }
      }
      const toDelete: string[] = [];
      for (const candidate of [...removedChildRootCandidates]) {
        if (!Object.hasOwn(curValue.roots, candidate)) {
          removedChildRootCandidates.delete(candidate);
          continue;
        }
        if ((externalRefCounts.get(candidate) ?? 0) === 0) {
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

  const readPointRoot = (pt: Point): string | undefined => pt.root;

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
    const fallback =
      range.root !== undefined
        ? outerVal
        : rawOptRoot !== undefined
          ? optVal
          : undefined;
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
    if (
      rawAt &&
      typeof rawAt === 'object' &&
      !Array.isArray(rawAt) &&
      typeof (rawAt as { readonly root?: unknown }).root === 'string'
    ) {
      const atRoot = normalizeRoot((rawAt as { readonly root: string }).root);
      return rawOptRoot !== undefined && optVal !== atRoot
        ? INVALID_ROOT
        : atRoot;
    }
    if (rawOptRoot !== undefined) return optVal;
    return rawAt === undefined && curSel?.kind === 'text'
      ? normalizeRoot(curSel.root)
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
    explicitRoot?: string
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
          return { node: n, path: p, ...(root !== undefined ? { root } : {}) };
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
    if (inMain) return inMain;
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
        ...(explicitRoot !== undefined ? { root: explicitRoot } : {}),
      };
    }
    if (typeof at === 'string' || typeof at === 'number') {
      const keyStr = String(at);
      const found = findNodeAcrossRoots(
        (n) =>
          (params.getNodeKey !== undefined &&
            String(params.getNodeKey(n)) === keyStr) ||
          (isElementNode(n) && n.id === keyStr),
        explicitRoot
      );
      return found
        ? {
            path: found.path,
            ...(found.root !== undefined ? { root: found.root } : {}),
          }
        : null;
    }
    if (at && typeof at === 'object') {
      if ('path' in at && Array.isArray((at as { path?: unknown }).path)) {
        const pt = at as { readonly path: Path; readonly root?: string };
        const r = explicitRoot ?? pt.root;
        return { path: pt.path, ...(r !== undefined ? { root: r } : {}) };
      }
      if ('anchor' in at && (at as { anchor?: { path?: unknown } }).anchor) {
        const sel = at as {
          readonly anchor: { readonly path: Path };
          readonly root?: string;
        };
        const r = explicitRoot ?? sel.root;
        return {
          path: sel.anchor.path,
          ...(r !== undefined ? { root: r } : {}),
        };
      }
      if ('children' in at || 'text' in at) {
        const found = findNodeAcrossRoots((n) => n === at, explicitRoot);
        return found
          ? {
              path: found.path,
              ...(found.root !== undefined ? { root: found.root } : {}),
            }
          : null;
      }
    }
    return null;
  };

  const pushStep = (step: Step) => {
    assertOpen();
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
    if (effectiveStep.kind === 'setSelection') {
      curSel = effectiveStep.next;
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
    const explicit = typeof sel.root === 'string' ? sel.root : undefined;
    if (explicit !== undefined) return normalizeRoot(explicit);
    if (sel.kind === 'text') {
      return normalizeRoot(SelectionApi.root(sel));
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
        ...(pt.root !== undefined ? { root: pt.root } : {}),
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

    if (next.kind === 'multi-range') {
      const primary = next.ranges[0];
      if (!primary) return next;
      const anchorSlot = primary.anchor.path[0];
      const focusSlot = primary.focus.path[0];
      const keep =
        prevMember !== null &&
        anchorSlot !== undefined &&
        focusSlot !== undefined &&
        prevMember >= Math.min(anchorSlot, focusSlot) &&
        prevMember <= Math.max(anchorSlot, focusSlot)
          ? prevMember
          : (anchorSlot ?? 0);
      const ranges: Array<{ readonly anchor: Point; readonly focus: Point }> =
        [];
      for (const r of next.ranges) {
        const clamped = clampRangeToSetMember(
          nextRoot,
          r.anchor,
          r.focus,
          keep
        );
        if (clamped) ranges.push(clamped);
      }
      if (ranges.length === 0) {
        return {
          anchorPath: [keep],
          focusPath: [keep],
          kind: 'node',
          mode: 'block',
          paths: [[keep]],
          root: nextRoot,
        };
      }
      return { ...next, ranges };
    }

    if (next.kind === 'grid') return next;

    const anchorSlot = next.anchor.path[0];
    const focusSlot = next.focus.path[0];
    if (
      anchorSlot === undefined ||
      focusSlot === undefined ||
      anchorSlot === focusSlot
    ) {
      return next;
    }
    const keep =
      prevMember !== null &&
      prevMember >= Math.min(anchorSlot, focusSlot) &&
      prevMember <= Math.max(anchorSlot, focusSlot)
        ? prevMember
        : anchorSlot;
    const clamped = clampRangeToSetMember(
      nextRoot,
      next.anchor,
      next.focus,
      keep
    );
    if (!clamped) {
      return {
        anchorPath: [keep],
        focusPath: [keep],
        kind: 'node',
        mode: 'block',
        paths: [[keep]],
        root: nextRoot,
      };
    }
    return {
      ...next,
      anchor: clamped.anchor,
      focus: clamped.focus,
    };
  };

  const resolvePathSelection = (
    pathInput: readonly number[]
  ): Selection | null => {
    const rootChildren = curValue.children;
    const findEdge = (
      nodes: readonly Descendant[],
      prefix: readonly number[],
      fromEnd: boolean
    ): { readonly offset: number; readonly path: Path } | null => {
      const len = nodes.length;
      for (let i = 0; i < len; i += 1) {
        const idx = fromEnd ? len - 1 - i : i;
        const node = nodes[idx];
        const nextPath = [...prefix, idx];
        if (isTextNode(node)) {
          return { offset: fromEnd ? node.text.length : 0, path: nextPath };
        }
        if (isElementNode(node) && node.children.length > 0) {
          const found = findEdge(node.children, nextPath, fromEnd);
          if (found) return found;
        }
      }
      return null;
    };
    let targetNodes: readonly Descendant[] = rootChildren;
    if (pathInput.length > 0) {
      const node = getNode(pathInput);
      if (!node) return null;
      if (isTextNode(node)) {
        return {
          anchor: { offset: 0, path: [...pathInput] },
          focus: { offset: node.text.length, path: [...pathInput] },
          kind: 'text',
        };
      }
      targetNodes = node.children;
    }
    const anchor = findEdge(targetNodes, pathInput, false);
    const focus = findEdge(targetNodes, pathInput, true);
    if (!anchor || !focus) return null;
    return { anchor, focus, kind: 'text' };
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
    if (Array.isArray(at)) {
      const pt = findEdgeTextPoint(at, true, normRoot);
      return pt ? { offset: pt.offset, path: pt.path, root: normRoot } : null;
    }
    const sel = matchingTextSelection(optR, normRoot);
    if (sel) {
      const [start] = orderRangePoints(sel.anchor, sel.focus);
      return {
        offset: start.offset,
        path: start.path,
        root: hasExplicitRoot ? normRoot : normalizeRoot(sel.root),
      };
    }
    const lastPt = findEdgeTextPoint([], true, normRoot);
    return lastPt
      ? { offset: lastPt.offset, path: lastPt.path, root: normRoot }
      : null;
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
      for (let len = sel.anchor.path.length - 1; len >= 1; len -= 1) {
        const candPath = sel.anchor.path.slice(0, len);
        const candNode = getNode(candPath, targetRoot);
        if (candNode && opts.match(candNode, candPath)) {
          return { at: candPath, target: candNode, targetRoot };
        }
      }
      return null;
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
    if (path.length === 0 && normRoot === undefined) {
      for (const n of nodes) {
        if (
          isElementNode(n) &&
          !activeSchema.allowsElementType('root', n.type)
        ) {
          return false;
        }
      }
      return true;
    }
    if (path.length > 0) {
      const parentNode = getNode(path, normRoot);
      if (parentNode && isElementNode(parentNode)) {
        for (const n of nodes) {
          if (
            isElementNode(n) &&
            !activeSchema.allowsElementType(parentNode.type, n.type)
          ) {
            return false;
          }
        }
      }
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
        throw new Error(
          `Cannot delete unknown element "${locked.type}" with childRoots while schema unknown policy is "preserve".`
        );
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
      typeof props.type === 'string' &&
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
      typeof props.type === 'string' &&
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
        (k !== 'type' ||
          (isElementNode(node) && typeof v === 'string' && v.length > 0))
    );
    if (!diff.hasChanges) return;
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

  const entries = function* entries(opts?: TxNodeQueryOptions) {
    const match = opts?.match;
    function* walk(
      nodes: readonly Descendant[],
      prefix: Path
    ): IterableIterator<readonly [Descendant, Path]> {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (!match || match(n, p)) yield [n, p] as const;
        if (isElementNode(n)) yield* walk(n.children, p);
      }
    }
    yield* walk(getRootChildren(opts?.root), []);
  } as TxNodesHelper['entries'];

  const blocks = (opts?: TxNodeQueryOptions<ElementNode>) => {
    const match = opts?.match;
    const out: Array<readonly [ElementNode, Path]> = [];
    for (const [n, p] of entries({ root: opts?.root })) {
      if (isElementNode(n) && (!match || match(n, p))) {
        out.push([n, p] as const);
      }
    }
    return out;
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

  const insertTextAtSelection = (
    text: string,
    opts?: {
      readonly at?: Path | Point | Selection | null;
      readonly root?: string;
    }
  ): void => {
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
      if (!leaf || !isTextNode(leaf)) return;
      const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
      const isNonInclusiveMark = (key: string): boolean => {
        const prop = activeSchema.property?.({ key, placement: 'text' }) as
          | { readonly lifecycle?: { readonly inclusive?: boolean } }
          | undefined;
        return prop?.lifecycle?.inclusive === false;
      };
      const extractLeafMarks = (node: TextNode): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node)) {
          if (k !== 'text' && v !== undefined && v !== false) out[k] = v;
        }
        return out;
      };
      if (activeStoredMarks !== null) {
        const nextMarks: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(activeStoredMarks)) {
          if (k !== 'text' && v !== undefined && v !== false) {
            nextMarks[k] = v;
          }
        }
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
          pushRootStep(
            {
              insert: text,
              kind: 'spliceText',
              offset: 0,
              path: pt.path,
              removed: '',
            },
            pt.root
          );
          curStoredMarks = null;
          if (!opts?.at && sel) {
            setCollapsedSelection(
              { offset: text.length, path: pt.path },
              pt.root
            );
          }
          return;
        }
        if (sameValue(leafMarks, nextMarks)) {
          const keepNonInclusive =
            safeOffset === leaf.text.length &&
            Object.keys(nextMarks).some(isNonInclusiveMark);
          pushRootStep(
            {
              insert: text,
              kind: 'spliceText',
              offset: safeOffset,
              path: pt.path,
              removed: '',
            },
            pt.root
          );
          curStoredMarks = null;
          if (!opts?.at && sel) {
            setCollapsedSelection(
              { offset: safeOffset + text.length, path: pt.path },
              pt.root
            );
          }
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
        curStoredMarks = null;
        if (!opts?.at && sel) {
          setCollapsedSelection(
            { offset: text.length, path: [...parentPath, insertIdx] },
            pt.root
          );
        }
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
            pushRootStep(
              {
                insert: text,
                kind: 'spliceText',
                offset: 0,
                path: nextSibPath,
                removed: '',
              },
              pt.root
            );
          } else {
            insertNodes(parentPath, leafIdx + 1, [targetLeaf], pt.root);
          }
          if (!opts?.at && sel) {
            setCollapsedSelection(
              { offset: text.length, path: nextSibPath },
              pt.root
            );
          }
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
      pushRootStep(
        {
          insert: text,
          kind: 'spliceText',
          offset: safeOffset,
          path: pt.path,
          removed: '',
        },
        pt.root
      );
      if (!opts?.at && sel) {
        setCollapsedSelection(
          { offset: safeOffset + text.length, path: pt.path },
          pt.root
        );
      }
      if (keepReplacedNonInclusive && replacedMarks) {
        curStoredMarks = replacedMarks;
      }
    } else if (
      opts?.at === undefined ||
      (Array.isArray(opts.at) && opts.at.length === 0)
    ) {
      const nextLeaf: Record<string, unknown> = { text };
      if (activeStoredMarks) {
        for (const [k, v] of Object.entries(activeStoredMarks)) {
          if (k !== 'text' && v !== undefined && v !== false) {
            nextLeaf[k] = v;
          }
        }
        curStoredMarks = null;
      }
      insertNodes(
        [],
        0,
        [{ children: [nextLeaf as TextNode], type: 'paragraph' }],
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
    if (!leaf || !isTextNode(leaf)) return;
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
    if (!node || !isTextNode(node)) return;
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
      if (
        step.kind === 'spliceChildren' &&
        step.removed.length > 0 &&
        step.path.length > 0
      ) {
        const origRoot = normalizeRoot(step.root);
        const origKey = `${origRoot ?? ''}:${step.path.join(',')}`;
        const forceSel = pendingEmptyRepairForceSel.has(origKey);
        let mappedPath: Path | null = step.path;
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

  const repairInlineBoundariesAt = (
    parentPath: Path,
    root: string | undefined,
    recurse: boolean
  ): void => {
    const normRoot = normalizeRoot(root);
    const repairNode = (path: Path): void => {
      const live = getNode(path, normRoot);
      if (
        !live ||
        !isElementNode(live) ||
        activeSchema.isVoid(live.type) ||
        live.children.length === 0
      ) {
        return;
      }
      if (recurse) {
        for (let i = 0; i < live.children.length; i += 1) {
          const ch = live.children[i];
          if (ch && isElementNode(ch) && !activeSchema.isVoid(ch.type)) {
            repairNode([...path, i]);
          }
        }
      }
      const afterChildren = getNode(path, normRoot);
      if (
        !afterChildren ||
        !isElementNode(afterChildren) ||
        afterChildren.children.length === 0
      ) {
        return;
      }
      let hasInlineChild = false;
      for (const ch of afterChildren.children) {
        if (ch && isElementNode(ch) && activeSchema.isInline(ch.type)) {
          hasInlineChild = true;
          break;
        }
      }
      if (!hasInlineChild) return;

      const lastIdx = afterChildren.children.length - 1;
      const lastChild = afterChildren.children[lastIdx];
      if (
        lastChild &&
        isElementNode(lastChild) &&
        activeSchema.isInline(lastChild.type)
      ) {
        insertNodes(path, lastIdx + 1, [{ text: '' }], normRoot);
      }
      for (let i = lastIdx; i >= 0; i -= 1) {
        const current = getNode(path, normRoot);
        if (
          !current ||
          !isElementNode(current) ||
          i >= current.children.length
        ) {
          continue;
        }
        const child = current.children[i];
        if (
          !child ||
          !isElementNode(child) ||
          !activeSchema.isInline(child.type)
        ) {
          continue;
        }
        const prev = i > 0 ? current.children[i - 1] : undefined;
        if (!prev || !isTextNode(prev)) {
          insertNodes(path, i, [{ text: '' }], normRoot);
        }
      }
    };

    if (parentPath.length === 0) {
      if (!recurse) return;
      const list = getRootChildren(normRoot);
      for (let i = 0; i < list.length; i += 1) {
        const ch = list[i];
        if (ch && isElementNode(ch) && !activeSchema.isVoid(ch.type)) {
          repairNode([i]);
        }
      }
      return;
    }
    repairNode(parentPath);
  };

  const repairInlineBoundaries = (): void => {
    const stepCount = recordedSteps.length;
    if (stepCount === 0) return;
    let hasStructural = false;
    for (let i = 0; i < stepCount; i += 1) {
      const k = recordedSteps[i]?.kind;
      if (
        k === 'spliceChildren' ||
        k === 'splitNode' ||
        k === 'joinNodes' ||
        k === 'moveNode' ||
        k === 'rootOp'
      ) {
        hasStructural = true;
        break;
      }
    }
    if (!hasStructural) return;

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

    for (let i = 0; i < stepCount; i += 1) {
      const step = recordedSteps[i];
      if (!step) continue;
      for (let t = targets.length - 1; t >= 0; t -= 1) {
        const cur = targets[t];
        if (!cur) continue;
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
            if (ins && isElementNode(ins) && !activeSchema.isVoid(ins.type)) {
              pushTarget([...step.path, step.index + j], r, true);
            }
          }
          break;
        }
        case 'splitNode': {
          const r = normalizeRoot(step.root);
          if (step.path.length > 1) {
            pushTarget(step.path.slice(0, -1), r, false);
          }
          pushTarget(step.path, r, false);
          const nextSibling = step.path.slice();
          const lastIdx = nextSibling.at(-1);
          if (lastIdx !== undefined) {
            nextSibling[nextSibling.length - 1] = lastIdx + 1;
            pushTarget(nextSibling, r, false);
          }
          break;
        }
        case 'joinNodes': {
          const r = normalizeRoot(step.root);
          if (step.path.length > 1) {
            pushTarget(step.path.slice(0, -1), r, false);
          }
          const lastIdx = step.path.at(-1);
          if (lastIdx !== undefined && lastIdx > 0) {
            const prevSibling = step.path.slice();
            prevSibling[prevSibling.length - 1] = lastIdx - 1;
            pushTarget(prevSibling, r, false);
          }
          break;
        }
        case 'moveNode': {
          const fromR = normalizeRoot(step.fromRoot);
          const toR = normalizeRoot(step.toRoot);
          if (step.from.length > 1) {
            pushTarget(step.from.slice(0, -1), fromR, false);
          }
          if (step.to.length > 1) {
            pushTarget(step.to.slice(0, -1), toR, false);
          }
          pushTarget(step.to, toR, true);
          break;
        }
        case 'rootOp': {
          if (step.op === 'create') {
            pushTarget([], normalizeRoot(step.root), true);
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
        typeof prev.id !== 'string' ||
        prev.id.length === 0
      ) {
        return undefined;
      }
      const curChunks = getDocMainChunks(curValue);
      for (let j = 0; j < curChunks.length; j += 1) {
        const n = chunkedGet(curChunks, j);
        if (n && isElementNode(n) && n.id === prev.id) {
          return undefined;
        }
      }
      return prev.id;
    };

    const isNonConvertibleBlock = (type: string): boolean =>
      activeSchema.isVoid(type) ||
      type === 'table' ||
      type === 'table_grid' ||
      type === 'grid' ||
      type === 'table-row' ||
      type === 'tableRow' ||
      type === 'tr' ||
      type === 'table-cell' ||
      type === 'tableCell' ||
      type === 'td' ||
      type === 'table-header' ||
      type === 'tableHeader' ||
      type === 'th';

    for (let i = 0; i < constraint.prefix.length; i += 1) {
      const slot = constraint.prefix[i];
      if (!slot) continue;
      const chunks = getDocMainChunks(curValue);
      const child = i < chunks.length ? chunkedGet(chunks, i) : undefined;
      let matchesSlot = Boolean(
        child && isElementNode(child) && child.type === slot.type
      );
      if (matchesSlot && child && isElementNode(child)) {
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
    root?: string
  ): void => {
    if (parentPath.length === 0) return;
    const normRoot = normalizeRoot(root);
    const parent = getNode(parentPath, normRoot);
    if (!parent || !isElementNode(parent) || parent.children.length <= 1) {
      return;
    }
    for (let i = parent.children.length - 1; i >= 1; i -= 1) {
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

  const pruneRedundantEmptyLeaves = (blockPath: Path, root?: string): void => {
    const normRoot = normalizeRoot(root);
    const initial = getNode(blockPath, normRoot);
    if (!initial || !isElementNode(initial) || initial.children.length <= 1) {
      return;
    }
    let len = initial.children.length;
    for (let i = len - 1; i >= 0 && len > 1; i -= 1) {
      const block = getNode(blockPath, normRoot);
      if (!block || !isElementNode(block) || block.children.length <= 1) break;
      const child = block.children[i];
      if (!isTextNode(child) || child.text.length > 0) continue;
      const prev = i > 0 ? block.children[i - 1] : undefined;
      const next =
        i + 1 < block.children.length ? block.children[i + 1] : undefined;
      const prevIsInline =
        prev !== undefined &&
        isElementNode(prev) &&
        activeSchema.isInline(prev.type);
      const nextIsInline =
        next !== undefined &&
        isElementNode(next) &&
        activeSchema.isInline(next.type);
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
        if (prev && isTextNode(prev) && hasSameLeafMarks(prev, node)) {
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
      targetNode = blockNode && isElementNode(blockNode) ? blockNode : null;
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
    pruneRedundantEmptyLeaves(targetPath, normRoot);
    pruneRedundantEmptyLeaves(rightPath, normRoot);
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
    if (typeof path === 'string') {
      insertTextAtSelection(
        path,
        offset && typeof offset === 'object' ? offset : undefined
      );
      return;
    }
    if (typeof text !== 'string' || text.length === 0) return;
    pushRootStep(
      {
        insert: text,
        kind: 'spliceText',
        offset: typeof offset === 'number' ? offset : 0,
        path,
        removed: '',
      },
      normalizeRoot(root)
    );
  };

  const collectNodeText = (node: Descendant): string =>
    isElementNode(node)
      ? node.children.map(collectNodeText).join('')
      : node.text;

  const isTableElementType = (type: string): boolean =>
    type === 'table' ||
    type === 'table_grid' ||
    type === 'table-row' ||
    type === 'tableRow' ||
    type === 'tr' ||
    type === 'table-cell' ||
    type === 'tableCell' ||
    type === 'td' ||
    type === 'table-header' ||
    type === 'tableHeader' ||
    type === 'th';

  const coversWholeRoot = (
    anchor: Point,
    focus: Point,
    root?: string
  ): boolean => {
    const normRoot = normalizeRoot(root);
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
    if (!leaf || !isTextNode(leaf) || leaf.text.length > 0) return null;
    const parentPath = at.path.slice(0, -1);
    const parent = getNode(parentPath, normRoot);
    if (!parent || !isElementNode(parent)) return null;
    if (
      !activeSchema.isInline(parent.type) ||
      activeSchema.isVoid(parent.type) ||
      params.isNonEditableElement?.(parent.type)
    ) {
      return null;
    }
    return collectNodeText(parent).length === 0 ? parentPath : null;
  };

  const removeEmptyEditableInlineAt = (
    inlinePath: Path,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    const [parentPath, idx] = parentAndIndex(inlinePath);
    removeNodes(parentPath, idx, 1, normRoot);
    const parent = getNode(parentPath, normRoot);
    if (!parent || !isElementNode(parent)) return null;
    if (idx > 0 && idx < parent.children.length) {
      const left = parent.children[idx - 1];
      const right = parent.children[idx];
      if (isTextNode(left) && isTextNode(right)) {
        const leftLen = left.text.length;
        if (hasSameLeafMarks(left, right)) {
          txHandle.joinNodes([...parentPath, idx], normRoot);
        }
        return { offset: leftLen, path: [...parentPath, idx - 1] };
      }
    }
    if (idx > 0) {
      const prevPt = findEdgeTextPoint(
        [...parentPath, idx - 1],
        true,
        normRoot
      );
      if (prevPt) return prevPt;
    }
    if (idx < parent.children.length) {
      const nextPt = findEdgeTextPoint([...parentPath, idx], false, normRoot);
      if (nextPt) return nextPt;
    }
    const insertAt = Math.min(idx, parent.children.length);
    insertNodes(parentPath, insertAt, [{ text: '' }], normRoot);
    return { offset: 0, path: [...parentPath, insertAt] };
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
    if (
      !parent ||
      !isElementNode(parent) ||
      !activeSchema.isInline(parent.type) ||
      activeSchema.isVoid(parent.type)
    ) {
      return landed;
    }
    const remainingText = collectNodeText(parent);
    if (remainingText.length === 0) return landed;
    const [grandParentPath, inlineIdx] = parentAndIndex(parentPath);
    const parentStart = findEdgeTextPoint(parentPath, false, normRoot);
    if (
      start.offset === 0 &&
      parentStart &&
      pathCompare(landed.path, parentStart.path) === 0 &&
      landed.offset === parentStart.offset &&
      inlineIdx > 0
    ) {
      const prevPath = [...grandParentPath, inlineIdx - 1];
      const prevSib = getNode(prevPath, normRoot);
      if (prevSib && isTextNode(prevSib)) {
        return { offset: prevSib.text.length, path: prevPath };
      }
    }
    const parentEnd = findEdgeTextPoint(parentPath, true, normRoot);
    if (
      end.offset > start.offset &&
      start.offset >= remainingText.length &&
      parentEnd &&
      pathCompare(landed.path, parentEnd.path) === 0 &&
      landed.offset === parentEnd.offset
    ) {
      const nextPath = [...grandParentPath, inlineIdx + 1];
      const nextSib = getNode(nextPath, normRoot);
      if (nextSib && isTextNode(nextSib)) {
        return { offset: 0, path: nextPath };
      }
    }
    return landed;
  };

  const insertInlineSliceAtPoint = (
    pt: Point,
    inlineNodes: readonly Descendant[],
    root?: string
  ): void => {
    const normRoot = normalizeRoot(root);
    const [parentPath, leafIdx] = parentAndIndex(pt.path);
    const leaf = getNode(pt.path, normRoot);
    let insertIdx = leafIdx;
    if (leaf && isTextNode(leaf)) {
      if (pt.offset > 0 && pt.offset < leaf.text.length) {
        splitLeaf(pt.path, pt.offset, normRoot);
        insertIdx = leafIdx + 1;
      } else if (pt.offset >= leaf.text.length && leaf.text.length > 0) {
        insertIdx = leafIdx + 1;
      }
    }
    const parentNode = getNode(parentPath, normRoot);
    const prevSib =
      insertIdx > 0 && parentNode && isElementNode(parentNode)
        ? parentNode.children[insertIdx - 1]
        : undefined;
    const nextSib =
      parentNode && isElementNode(parentNode)
        ? parentNode.children[insertIdx]
        : undefined;
    const coalescedInline = coalesceAdjacentLeaves(inlineNodes);
    const toInsert: Descendant[] = [];
    let lastUserOffset = 0;
    for (const item of coalescedInline) {
      const itemIsInline =
        isElementNode(item) && activeSchema.isInline(item.type);
      const prevOut = toInsert.at(-1) ?? prevSib;
      if (itemIsInline && !(prevOut && isTextNode(prevOut))) {
        toInsert.push({ text: '' });
      }
      lastUserOffset = toInsert.length;
      toInsert.push(item);
    }
    const lastInserted = toInsert.at(-1);
    if (
      lastInserted &&
      isElementNode(lastInserted) &&
      activeSchema.isInline(lastInserted.type) &&
      !(nextSib && isTextNode(nextSib))
    ) {
      toInsert.push({ text: '' });
    }
    insertNodes(parentPath, insertIdx, toInsert, normRoot);
    const lastUserPath = [...parentPath, insertIdx + lastUserOffset];
    const lastIsInlineVoid = Boolean(
      lastInserted &&
      isElementNode(lastInserted) &&
      activeSchema.isInline(lastInserted.type) &&
      activeSchema.isVoid(lastInserted.type)
    );
    const trailingSpacerPath = [...parentPath, insertIdx + lastUserOffset + 1];
    const trailingSpacer = lastIsInlineVoid
      ? getNode(trailingSpacerPath, normRoot)
      : null;
    const endPt =
      lastIsInlineVoid && trailingSpacer && isTextNode(trailingSpacer)
        ? { offset: 0, path: trailingSpacerPath }
        : findEdgeTextPoint(lastUserPath, true, normRoot);
    if (endPt) setCollapsedSelection(endPt, normRoot);
    // Coalesce adjacent text leaves with identical marks around the inserted slice.
    const afterInsertParent = getNode(parentPath, normRoot);
    if (afterInsertParent && isElementNode(afterInsertParent)) {
      const endCheckIdx = Math.min(
        afterInsertParent.children.length - 1,
        insertIdx + toInsert.length
      );
      for (let ci = endCheckIdx; ci >= Math.max(1, insertIdx); ci -= 1) {
        const liveP = getNode(parentPath, normRoot);
        if (!liveP || !isElementNode(liveP) || ci >= liveP.children.length) {
          continue;
        }
        const left = liveP.children[ci - 1];
        const right = liveP.children[ci];
        if (
          isTextNode(left) &&
          isTextNode(right) &&
          hasSameLeafMarks(left, right)
        ) {
          txHandle.joinNodes([...parentPath, ci], normRoot);
        }
      }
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
      const rawNext = txDelete.deleteExpandedTextRange(
        sel.anchor,
        sel.focus,
        selRoot,
        false
      );
      if (rawNext) {
        const nextPt = moveExpandedInlineEdgeDeleteOutside(
          sel.anchor,
          sel.focus,
          rawNext,
          selRoot
        );
        setCollapsedSelection(nextPt, selRoot);
      }
      return;
    }
    const unit = opts?.unit ?? 'character';
    const distance = Math.max(1, opts?.distance ?? 1);
    if (unit === 'character' && distance === 1) {
      const emptyInlinePath = getEmptyEditableInlinePathAtPoint(
        sel.anchor,
        selRoot
      );
      if (emptyInlinePath) {
        const nextPt = removeEmptyEditableInlineAt(emptyInlinePath, selRoot);
        if (nextPt) setCollapsedSelection(nextPt, selRoot);
        return;
      }
    }
    txDelete.deleteTextFromHandle({
      distance,
      reverse: isBackward,
      ...(selRoot !== undefined ? { root: selRoot } : {}),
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
    if (typeof n.id === 'string' && n.id.length > 0) return n.id;
    const rec = n as Readonly<Record<string, unknown>>;
    if (typeof rec.shapeId === 'string' && rec.shapeId.length > 0) {
      return `shapeId:${rec.shapeId}`;
    }
    return null;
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
      const matchNeedsPatch = new Array<boolean>(insertSlice.length).fill(
        false
      );
      let matchedCount = 0;
      for (let j = 0; j < insertSlice.length; j += 1) {
        const target = insertSlice[j];
        const targetId = getDiffNodeId(target);
        if (targetId !== null) {
          for (let i = 0; i < oldSpan.length; i += 1) {
            if (usedOld.has(i)) continue;
            if (
              getDiffNodeId(oldSpan[i]) === targetId &&
              nodesEqual(oldSpan[i], target)
            ) {
              usedOld.add(i);
              matchForInsert[j] = i;
              matchedCount += 1;
              break;
            }
          }
        }
      }
      for (let j = 0; j < insertSlice.length; j += 1) {
        if (matchForInsert[j] !== -1) continue;
        const target = insertSlice[j];
        for (let i = 0; i < oldSpan.length; i += 1) {
          if (usedOld.has(i)) continue;
          if (nodesEqual(oldSpan[i], target)) {
            usedOld.add(i);
            matchForInsert[j] = i;
            matchedCount += 1;
            break;
          }
        }
      }
      if (allowInPlacePatch && root !== undefined) {
        for (let j = 0; j < insertSlice.length; j += 1) {
          if (matchForInsert[j] !== -1) continue;
          const target = insertSlice[j];
          if (!isElementNode(target)) continue;
          const targetId = getDiffNodeId(target);
          if (targetId === null) continue;
          for (let i = 0; i < oldSpan.length; i += 1) {
            if (usedOld.has(i)) continue;
            const cand = oldSpan[i];
            if (isElementNode(cand) && getDiffNodeId(cand) === targetId) {
              usedOld.add(i);
              matchForInsert[j] = i;
              matchNeedsPatch[j] = true;
              matchedCount += 1;
              break;
            }
          }
        }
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
            matchNeedsPatch[j] = true;
            matchedCount += 1;
          }
        }
      }
      if (matchedCount > 0) {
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
            if (!matchNeedsPatch[j]) continue;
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

  const txHandle: Transaction = {
    anchor: () => null,
    authored: {
      propose: (opts?: Readonly<Record<string, unknown>>) => {
        assertOpen();
        (txTags ??= new Set<string>()).add('authored:propose');
        if (typeof opts?.id === 'string' && opts.id.length > 0) {
          return opts.id;
        }
        const used = new Set<string>();
        const sugs = curValue.records?.suggestions;
        if (sugs && typeof sugs === 'object') {
          for (const k of Object.keys(sugs)) used.add(k);
        }
        const collectIds = (nodes: readonly Descendant[]): void => {
          for (const n of nodes) {
            const marks = (n as { readonly authored?: unknown }).authored;
            if (Array.isArray(marks)) {
              for (const m of marks) {
                if (!m || typeof m !== 'object') continue;
                const rec = m as Record<string, unknown>;
                for (const field of ['change', 'groupId', 'id']) {
                  const val = rec[field];
                  if (typeof val === 'string' && val.length > 0) used.add(val);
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
        const rawActor =
          typeof opts?.authorId === 'string' && opts.authorId.length > 0
            ? opts.authorId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16)
            : '';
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
        readonly at?: Path | Point | Selection | NodeKey | string;
        readonly root?: string;
        readonly select?: boolean;
        readonly [key: string]: unknown;
      }) => {
        const curSelRoot =
          curSel && 'root' in curSel && typeof curSel.root === 'string'
            ? curSel.root
            : undefined;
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
        const root = normalizeRoot(opts?.root ?? atRec?.root ?? curSelRoot);
        let targetPaths: Path[] = [];
        if (Array.isArray(opts?.at) && opts.at.length > 0) {
          targetPaths = [opts.at as Path];
        } else if (typeof opts?.at === 'string') {
          const found = txHandle.nodes.get(opts.at, { root });
          if (found && found[1].length > 0) targetPaths = [found[1]];
        } else if (
          atRec?.kind === 'node' &&
          Array.isArray(atRec.paths) &&
          atRec.paths.length > 0
        ) {
          targetPaths = atRec.paths
            .filter((p) => Array.isArray(p) && p.length > 0)
            .map((p) => p.slice());
        } else if (Array.isArray(atRec?.path) && atRec.path.length > 0) {
          targetPaths = [atRec.path.slice()];
        } else if (
          Array.isArray(atRec?.anchor?.path) &&
          atRec.anchor.path.length > 0
        ) {
          targetPaths = [[atRec.anchor.path[0]]];
        } else if (curSel?.kind === 'node' && curSel.paths.length > 0) {
          targetPaths = curSel.paths
            .filter((p) => p.length > 0)
            .map((p) => p.slice());
        } else if (curSel?.kind === 'text' && curSel.anchor.path.length > 0) {
          targetPaths = [[curSel.anchor.path[0]]];
        }
        if (targetPaths.length === 0) return false;
        targetPaths.sort(pathCompare);
        const dedupedPaths: Path[] = [];
        for (const p of targetPaths) {
          const prev = dedupedPaths.at(-1);
          if (prev && pathStartsWith(p, prev)) continue;
          dedupedPaths.push(p);
        }
        const nodesToDup: Descendant[] = [];
        for (const p of dedupedPaths) {
          const n = getNode(p, root);
          if (n) nodesToDup.push(n);
        }
        if (nodesToDup.length === 0) return false;
        const lastPath = dedupedPaths.at(-1);
        if (!lastPath) return false;
        const parentPath = lastPath.slice(0, -1);
        const index = (lastPath.at(-1) ?? 0) + 1;

        const usedRootKeys = new Set<string>(Object.keys(curValue.roots ?? {}));
        const copiedExclusiveRoots: Array<readonly [string, Descendant[]]> = [];
        const remapShapeIdsInRoot = (items: Descendant[]): Descendant[] => {
          const shapeIdMap = new Map<string, string>();
          let seq = 0;
          for (const item of items) {
            if (!isElementNode(item)) continue;
            const rawSid = (item as Readonly<Record<string, unknown>>).shapeId;
            if (typeof rawSid === 'string' && rawSid.length > 0) {
              seq += 1;
              const fresh = `${rawSid}_${Date.now().toString(36)}_${seq}_${Math.random().toString(36).slice(2, 6)}`;
              shapeIdMap.set(rawSid, fresh);
            }
          }
          if (shapeIdMap.size === 0) return items;
          return items.map((item) => {
            if (!isElementNode(item)) return item;
            const rec = item as Readonly<Record<string, unknown>>;
            let next: Record<string, unknown> | undefined;
            if (
              typeof rec.shapeId === 'string' &&
              shapeIdMap.has(rec.shapeId)
            ) {
              next ??= { ...rec };
              next.shapeId = shapeIdMap.get(rec.shapeId);
            }
            if (
              rec.place &&
              typeof rec.place === 'object' &&
              !Array.isArray(rec.place)
            ) {
              const placeRec = rec.place as Readonly<Record<string, unknown>>;
              if (
                typeof placeRec.frame === 'string' &&
                shapeIdMap.has(placeRec.frame)
              ) {
                next ??= { ...rec };
                next.place = {
                  ...placeRec,
                  frame: shapeIdMap.get(placeRec.frame),
                };
              }
            }
            for (const endKey of ['start', 'end'] as const) {
              const endVal = rec[endKey];
              if (
                endVal &&
                typeof endVal === 'object' &&
                !Array.isArray(endVal)
              ) {
                const endRec = endVal as Readonly<Record<string, unknown>>;
                if (
                  typeof endRec.shape === 'string' &&
                  shapeIdMap.has(endRec.shape)
                ) {
                  next ??= { ...rec };
                  next[endKey] = {
                    ...endRec,
                    shape: shapeIdMap.get(endRec.shape),
                  };
                }
              }
            }
            return (next as unknown as Descendant) ?? item;
          });
        };
        const cloneWithExclusiveRoots = (
          list: readonly Descendant[]
        ): Descendant[] =>
          list.map((item) => {
            if (!isElementNode(item)) return cloneValue(item);
            const clonedItem = cloneValue(item);
            const cr = clonedItem.childRoots;
            let nextCr: Record<string, string | undefined> | undefined;
            if (cr && typeof cr === 'object') {
              for (const [slot, refKey] of Object.entries(cr)) {
                if (
                  typeof refKey === 'string' &&
                  isSafeObjectKey(refKey) &&
                  !isSharedChildRootSlot(clonedItem.type, slot)
                ) {
                  const srcRoot = readRootSafe(curValue.roots, refKey);
                  if (srcRoot !== undefined) {
                    let suffix = 2;
                    let freshKey = `${refKey}:${suffix}`;
                    while (usedRootKeys.has(freshKey)) {
                      suffix += 1;
                      freshKey = `${refKey}:${suffix}`;
                    }
                    usedRootKeys.add(freshKey);
                    const clonedRootNodes = remapShapeIdsInRoot(
                      applyCopyPropertyPolicies(
                        cloneWithExclusiveRoots(srcRoot)
                      )
                    );
                    copiedExclusiveRoots.push([freshKey, clonedRootNodes]);
                    nextCr ??= { ...cr };
                    nextCr[slot] = freshKey;
                  }
                }
              }
            }
            const nextChildren = cloneWithExclusiveRoots(clonedItem.children);
            return nextCr || nextChildren !== clonedItem.children
              ? {
                  ...clonedItem,
                  ...(nextCr ? { childRoots: nextCr } : {}),
                  children: nextChildren,
                }
              : clonedItem;
          });

        const clonedNodes = applyCopyPropertyPolicies(
          cloneWithExclusiveRoots(nodesToDup)
        );
        for (const [copyName, copyNodes] of copiedExclusiveRoots) {
          createRoot(copyName, copyNodes);
        }
        txHandle.insertNodes(parentPath, index, clonedNodes, root);
        const insertedPath: Path = [...parentPath, index];
        if (opts?.select) {
          const startPt = txHandle.points.start(insertedPath, root);
          if (startPt) {
            txHandle.setSelection({
              anchor: startPt,
              focus: startPt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          }
        }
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
        const root = normalizeRoot(
          opts?.root ?? (curSel?.kind === 'text' ? curSel.root : undefined)
        );
        const resolveBlockRefPath = (ref: unknown): Path | null => {
          if (Array.isArray(ref) && ref.length > 0) return ref as Path;
          if (typeof ref === 'string') {
            const found = txHandle.nodes.get(ref, { root });
            if (found && found[1].length > 0) return found[1];
          }
          return null;
        };
        const isEmptyParaBlock = (node: Descendant | null): boolean =>
          Boolean(
            node &&
            isElementNode(node) &&
            node.type === 'paragraph' &&
            node.children.every((c) => isTextNode(c) && c.text === '')
          );
        let parentPath: Path = [];
        let index: number;
        let replacedEmpty = false;
        const afterPath = resolveBlockRefPath(opts?.after);
        const beforePath = resolveBlockRefPath(opts?.before);
        const atPath = resolveBlockRefPath(opts?.at);
        if (afterPath) {
          parentPath = afterPath.slice(0, -1);
          const afterIdx = afterPath.at(-1) ?? 0;
          if (
            opts?.replaceEmpty &&
            isEmptyParaBlock(getNode(afterPath, root))
          ) {
            index = afterIdx;
            replacedEmpty = true;
          } else {
            index = afterIdx + 1;
          }
        } else if (beforePath) {
          parentPath = beforePath.slice(0, -1);
          const beforeIdx = beforePath.at(-1) ?? 0;
          index = beforeIdx;
          if (
            opts?.replaceEmpty &&
            isEmptyParaBlock(getNode(beforePath, root))
          ) {
            replacedEmpty = true;
          }
        } else if (atPath) {
          parentPath = atPath.slice(0, -1);
          index = atPath.at(-1) ?? 0;
          if (opts?.replaceEmpty && isEmptyParaBlock(getNode(atPath, root))) {
            replacedEmpty = true;
          }
        } else if (curSel?.kind === 'text' && curSel.anchor.path.length > 0) {
          const curBlockIdx = curSel.anchor.path[0];
          if (
            opts?.replaceEmpty &&
            isEmptyParaBlock(getNode([curBlockIdx], root))
          ) {
            index = curBlockIdx;
            replacedEmpty = true;
          } else {
            index = curBlockIdx + 1;
          }
        } else {
          index =
            root && curValue.roots && Object.hasOwn(curValue.roots, root)
              ? curValue.roots[root].length
              : getDocMainChunks(curValue).length;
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
          const startPt = txHandle.points.start(insertedPath, root);
          if (startPt) {
            txHandle.setSelection({
              anchor: startPt,
              focus: startPt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          }
        }
        return insertedPath;
      },
      reset: (opts?: {
        readonly at?: unknown;
        readonly root?: string;
        readonly unset?: string | readonly string[];
      }) => {
        const curSelRoot =
          curSel && 'root' in curSel && typeof curSel.root === 'string'
            ? curSel.root
            : undefined;
        const rawAtRoot =
          opts?.at &&
          typeof opts.at === 'object' &&
          'root' in (opts.at as Record<string, unknown>) &&
          typeof (opts.at as { readonly root?: unknown }).root === 'string'
            ? (opts.at as { readonly root: string }).root
            : undefined;
        let root = normalizeRoot(opts?.root ?? rawAtRoot ?? curSelRoot);
        const collectLowestForPaths = (
          paths: readonly Path[]
        ): Array<readonly [ElementNode, Path]> => {
          const seen = new Set<string>();
          const collected: Array<readonly [ElementNode, Path]> = [];
          for (const p of paths) {
            for (const entry of txHandle.nodes.blocks({
              at: p,
              mode: 'lowest',
              root,
            })) {
              const key = entry[1].join(',');
              if (!seen.has(key)) {
                seen.add(key);
                collected.push(entry);
              }
            }
          }
          return collected;
        };
        let matched: Array<readonly [ElementNode, Path]>;
        const rawAt = opts?.at;
        if (
          rawAt &&
          typeof rawAt === 'object' &&
          !Array.isArray(rawAt) &&
          (rawAt as { readonly kind?: unknown }).kind === 'node' &&
          Array.isArray((rawAt as { readonly paths?: unknown }).paths)
        ) {
          matched = collectLowestForPaths(
            (rawAt as { readonly paths: readonly Path[] }).paths
          );
        } else if (typeof rawAt === 'string' || typeof rawAt === 'number') {
          const loc = resolveLocationPath(rawAt, root);
          if (loc) {
            ({ root } = loc);
            matched = txHandle.nodes.blocks({
              at: loc.path,
              mode: 'lowest',
              root,
            });
          } else {
            matched = [];
          }
        } else if (
          rawAt === undefined &&
          curSel?.kind === 'node' &&
          curSel.paths.length > 0
        ) {
          matched = collectLowestForPaths(curSel.paths);
        } else {
          matched = txHandle.nodes.blocks({
            at: rawAt as any,
            mode: 'lowest',
            root,
          });
        }
        if (matched.length === 0) return false;
        const defaultType =
          activeSchema.nodes.has('paragraph') || !activeSchema.nodes.has('p')
            ? 'paragraph'
            : 'p';
        const unsetKeys: string[] =
          opts?.unset === undefined
            ? []
            : Array.isArray(opts.unset)
              ? opts.unset.filter((k): k is string => typeof k === 'string')
              : typeof opts.unset === 'string'
                ? [opts.unset]
                : [];
        const getRequiredPrefixSlot = (path: Path) => {
          const idx = path.at(-1);
          if (idx === undefined) return undefined;
          if (path.length === 1) {
            return activeSchema.rootConstraint?.prefix[idx];
          }
          const parent = getNode(path.slice(0, -1), root);
          if (!parent || !isElementNode(parent)) return undefined;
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
        const curSelRoot =
          curSel && 'root' in curSel && typeof curSel.root === 'string'
            ? curSel.root
            : undefined;
        const root = normalizeRoot(opts?.root ?? curSelRoot);
        if (Array.isArray(opts?.at)) {
          txHandle.setNodeProps(opts.at, props, root);
          return true;
        }
        if (typeof opts?.at === 'string') {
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

        const defaultType =
          opts?.defaultType ??
          (activeSchema.nodes.has('paragraph')
            ? 'paragraph'
            : activeSchema.nodes.has('p')
              ? 'p'
              : 'paragraph');

        let leafBlockPath: Path =
          startPath.length > 1 ? startPath.slice(0, -1) : [startPath[0]];
        const directNode = getNode(startPath, selRoot);
        if (
          directNode &&
          isElementNode(directNode) &&
          !activeSchema.isInline(directNode.type)
        ) {
          leafBlockPath = startPath;
        } else {
          while (leafBlockPath.length > 1) {
            const anc = getNode(leafBlockPath, selRoot);
            if (anc && isElementNode(anc) && !activeSchema.isInline(anc.type)) {
              break;
            }
            leafBlockPath = leafBlockPath.slice(0, -1);
          }
        }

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
              typeof activeSchema.rootMax === 'number' &&
              getRootChildren(selRoot).length >= activeSchema.rootMax
            ) {
              return 'full';
            }
            return 'allowed';
          }
          const parent = getNode(path.slice(0, -1), selRoot);
          if (!parent || !isElementNode(parent)) return 'disallowed';
          if (!activeSchema.allowsElementType(parent.type, defaultType)) {
            return 'disallowed';
          }
          const parentSchema = activeSchema.element(parent.type) as
            | { readonly contentMax?: number }
            | undefined;
          if (
            typeof parentSchema?.contentMax === 'number' &&
            parent.children.length >= parentSchema.contentMax
          ) {
            return 'full';
          }
          return 'allowed';
        };
        const parentAllowsDefault = (path: Path): boolean =>
          parentBlockStatus(path) === 'allowed';

        let exitedPath: Path | null = null;
        if (typeof opts?.match === 'function') {
          for (let depth = leafBlockPath.length; depth >= 1; depth -= 1) {
            const cand = leafBlockPath.slice(0, depth);
            const node = getNode(cand, selRoot);
            if (
              node &&
              isElementNode(node) &&
              opts.match(node, cand) &&
              parentAllowsDefault(cand)
            ) {
              exitedPath = cand;
              break;
            }
          }
          if (!exitedPath) return false;
        } else if (leafBlockPath.length > 1) {
          for (let depth = leafBlockPath.length - 1; depth >= 1; depth -= 1) {
            const cand = leafBlockPath.slice(0, depth);
            const status = parentBlockStatus(cand);
            if (status === 'allowed') {
              exitedPath = cand;
              break;
            }
            if (status === 'full') {
              return false;
            }
          }
          if (!exitedPath) return false;
        } else {
          if (!parentAllowsDefault([leafBlockPath[0]])) return false;
          exitedPath = [leafBlockPath[0]];
        }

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
        const nextPt = txHandle.points.start(insertedPath, selRoot) ?? {
          offset: 0,
          path: [...insertedPath, 0],
        };
        txHandle.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(selRoot !== undefined ? { root: selRoot } : {}),
        });
        return true;
      },
      insert: (opts?: {
        readonly at?: Path | Point | Selection | null;
        readonly root?: string;
      }) => {
        const pt = resolveActiveTextPoint(opts?.at, opts?.root);
        if (!pt) return;
        const selRoot = pt.root;
        let splitPt: Point = { offset: pt.offset, path: pt.path };
        if (!opts?.at && curSel?.kind === 'text') {
          const isExpanded =
            pathCompare(curSel.anchor.path, curSel.focus.path) !== 0 ||
            curSel.anchor.offset !== curSel.focus.offset;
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
        let blockPath: Path =
          splitPt.path.length > 1
            ? splitPt.path.slice(0, -1)
            : [splitPt.path[0] ?? 0];
        while (blockPath.length > 1) {
          const anc = getNode(blockPath, selRoot);
          if (anc && isElementNode(anc) && !activeSchema.isInline(anc.type)) {
            break;
          }
          blockPath = blockPath.slice(0, -1);
        }
        const nextBlockPath: Path = [
          ...blockPath.slice(0, -1),
          (blockPath.at(-1) ?? 0) + 1,
        ];
        if (splitPt.path.length > blockPath.length + 1) {
          const inlinePath = splitPt.path.slice(0, blockPath.length + 1);
          const inlineIdx = inlinePath.at(-1) ?? 0;
          const blockNode = getNode(blockPath, selRoot);
          const leaf = getNode(splitPt.path, selRoot);
          const blockType =
            blockNode && isElementNode(blockNode)
              ? blockNode.type
              : 'paragraph';
          const blockChildCount =
            blockNode && isElementNode(blockNode)
              ? blockNode.children.length
              : 0;
          if (
            leaf &&
            isTextNode(leaf) &&
            splitPt.offset > 0 &&
            splitPt.offset < leaf.text.length
          ) {
            txHandle.splitLeaf(splitPt.path, splitPt.offset, selRoot);
            let curPath = splitPt.path;
            while (curPath.length > blockPath.length + 1) {
              const parentPath = curPath.slice(0, -1);
              const idx = curPath.at(-1) ?? 0;
              txHandle.splitNode(parentPath, idx + 1, undefined, selRoot);
              curPath = parentPath;
            }
            txHandle.splitNode(blockPath, inlineIdx + 1, undefined, selRoot);
          } else if (leaf && isTextNode(leaf) && splitPt.offset === 0) {
            if (inlineIdx === 0) {
              txHandle.insertNodes(
                blockPath.slice(0, -1),
                blockPath.at(-1) ?? 0,
                [{ children: [{ text: '' }], type: blockType }],
                selRoot
              );
            } else {
              txHandle.splitNode(blockPath, inlineIdx, undefined, selRoot);
            }
          } else if (inlineIdx + 1 >= blockChildCount) {
            txHandle.insertNodes(
              blockPath.slice(0, -1),
              (blockPath.at(-1) ?? 0) + 1,
              [{ children: [{ text: '' }], type: blockType }],
              selRoot
            );
          } else {
            txHandle.splitNode(blockPath, inlineIdx + 1, undefined, selRoot);
          }
        } else {
          txHandle.splitNode(splitPt.path, splitPt.offset, undefined, selRoot);
        }
        const nextPt = txHandle.points.start(nextBlockPath, selRoot) ?? {
          offset: 0,
          path: [...nextBlockPath, 0],
        };
        txHandle.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(selRoot !== undefined ? { root: selRoot } : {}),
        });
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
      if (!leaf || !isTextNode(leaf)) {
        throw new Error(`deleteText expected text node at [${path.join(',')}]`);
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
      const isPersistedShared =
        typeof field.key === 'string' &&
        field.key.length > 0 &&
        (field.persist !== undefined || field.collab === 'shared');
      if (isPersistedShared) {
        const persisted = readPersistedStateField(curValue, field);
        if (persisted.found) {
          return persisted.value as T;
        }
        return field.initial();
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
          if (merged && isElementNode(merged)) {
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
        const patch: Record<string, unknown> =
          typeof keyOrMap === 'string'
            ? { [keyOrMap]: value }
            : { ...keyOrMap };
        if (!curSel || curSel.kind !== 'text') {
          const next: Record<string, unknown> = { ...curStoredMarks };
          for (const [pk, pv] of Object.entries(patch)) {
            if (pv === undefined) delete next[pk];
            else next[pk] = pv;
          }
          txHandle.setStoredMarks(Object.keys(next).length > 0 ? next : null);
          return;
        }
        const sel = curSel;
        const cmp = pathCompare(sel.anchor.path, sel.focus.path);
        const backward =
          cmp > 0 || (cmp === 0 && sel.anchor.offset > sel.focus.offset);
        const start = backward ? sel.focus : sel.anchor;
        const end = backward ? sel.anchor : sel.focus;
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
          const next: Record<string, unknown> = {};
          const leaf = getNode(start.path, sel.root);
          let hadLeafMarks = false;
          if (leaf && isTextNode(leaf)) {
            for (const [lk, lv] of Object.entries(leaf)) {
              if (lk !== 'text' && lv !== undefined && lv !== false) {
                hadLeafMarks = true;
                if (curStoredMarks === null) {
                  next[lk] = lv;
                }
              }
            }
          }
          if (curStoredMarks !== null) {
            Object.assign(next, curStoredMarks);
          }
          for (const [pk, pv] of Object.entries(patch)) {
            if (pv === undefined) delete next[pk];
            else next[pk] = pv;
          }
          txHandle.setStoredMarks(
            Object.keys(next).length > 0 || hadLeafMarks ? next : null
          );
          return;
        }
        if (cmp === 0) {
          const leaf = getNode(start.path, sel.root);
          if (!leaf || !isTextNode(leaf)) return;
          const from = Math.max(0, Math.min(start.offset, leaf.text.length));
          const to = Math.max(from, Math.min(end.offset, leaf.text.length));
          const parentPath = start.path.slice(0, -1);
          const leafIdx = start.path.at(-1) ?? 0;
          if (to < leaf.text.length) {
            txHandle.splitLeaf(start.path, to, sel.root);
          }
          if (from > 0) {
            txHandle.splitLeaf(start.path, from, sel.root);
          }
          const targetPath: Path = [
            ...parentPath,
            leafIdx + (from > 0 ? 1 : 0),
          ];
          txHandle.setLeafMarks(targetPath, patch, sel.root);
          const nextStart: Point = { offset: 0, path: targetPath };
          const nextEnd: Point = { offset: to - from, path: targetPath };
          txHandle.setSelection({
            anchor: backward ? nextEnd : nextStart,
            focus: backward ? nextStart : nextEnd,
            kind: 'text',
            ...(sel.root !== undefined ? { root: sel.root } : {}),
          });
          mergeAdjacentEqualMarkLeaves(parentPath, sel.root);
          return;
        }
        const startLeaf = getNode(start.path, sel.root);
        const endLeaf = getNode(end.path, sel.root);
        const splitEnd = Boolean(
          endLeaf &&
          isTextNode(endLeaf) &&
          end.offset > 0 &&
          end.offset < endLeaf.text.length
        );
        const splitStart = Boolean(
          startLeaf &&
          isTextNode(startLeaf) &&
          start.offset > 0 &&
          start.offset < startLeaf.text.length
        );
        const startAtEnd = Boolean(
          !splitStart &&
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
          leavesToMark.push(p);
        }
        const touchedParents = new Map<string, Path>();
        for (const lp of leavesToMark) {
          txHandle.setLeafMarks(lp, patch, sel.root);
          const parentPath = lp.slice(0, -1);
          if (parentPath.length > 0) {
            const pk = parentPath.join(',');
            if (!touchedParents.has(pk)) touchedParents.set(pk, parentPath);
          }
        }
        if (splitStart || splitEnd) {
          const nextStartPt: Point = splitStart
            ? { offset: 0, path: nextStartPath }
            : start;
          const nextEndPt: Point = { offset: end.offset, path: nextEndPath };
          txHandle.setSelection({
            anchor: backward ? nextEndPt : nextStartPt,
            focus: backward ? nextStartPt : nextEndPt,
            kind: 'text',
            ...(sel.root !== undefined ? { root: sel.root } : {}),
          });
        }
        for (const parentPath of touchedParents.values()) {
          mergeAdjacentEqualMarkLeaves(parentPath, sel.root);
        }
      },
      remove: (key: string) => {
        if (!curSel || curSel.kind !== 'text') {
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
          const baseMarks: Record<string, unknown> = {};
          if (curStoredMarks !== null) {
            Object.assign(baseMarks, curStoredMarks);
          } else {
            const leaf = getNode(curSel.anchor.path, curSel.root);
            if (leaf && isTextNode(leaf)) {
              for (const [k, v] of Object.entries(leaf)) {
                if (k !== 'text' && v !== undefined && v !== false) {
                  baseMarks[k] = v;
                }
              }
            }
          }
          if (baseMarks[key] === value) {
            delete baseMarks[key];
          } else {
            baseMarks[key] = value;
          }
          txHandle.setStoredMarks(baseMarks);
          return;
        }
        const start =
          cmp < 0 || (cmp === 0 && curSel.anchor.offset <= curSel.focus.offset)
            ? curSel.anchor
            : curSel.focus;
        const end = start === curSel.anchor ? curSel.focus : curSel.anchor;
        let activeLeaf: Descendant | null = getNode(start.path, curSel.root);
        if (
          cmp !== 0 &&
          activeLeaf &&
          isTextNode(activeLeaf) &&
          activeLeaf.text.length > 0 &&
          start.offset >= activeLeaf.text.length
        ) {
          for (const [n, p] of txHandle.nodes.entries({
            at: curSel,
            root: curSel.root,
          })) {
            if (!isTextNode(n)) continue;
            const cmpS = pathCompare(p, start.path);
            const cmpE = pathCompare(p, end.path);
            if (cmpS <= 0 || cmpE > 0) continue;
            if (cmpE === 0 && end.offset === 0) continue;
            activeLeaf = n;
            break;
          }
        }
        const isActive = Boolean(
          activeLeaf && isTextNode(activeLeaf) && activeLeaf[key] === value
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
        for (let len = at.length - 1; len >= 1; len -= 1) {
          const p = at.slice(0, len);
          const n = getNode(p, targetRoot);
          if (
            n &&
            isElementNode(n) &&
            (!targetTypes || targetTypes.has(n.type)) &&
            (!match || match(n, p))
          ) {
            return [n, p] as const;
          }
        }
        return undefined;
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
      }) => {
        const match = opts?.match;
        const mode = opts?.mode ?? 'all';
        const selRoot = normalizeRoot(
          opts?.root ??
            (opts?.at &&
            typeof opts.at === 'object' &&
            typeof opts.at.root === 'string'
              ? (opts.at.root as string)
              : getSelectionRoot(curSel))
        );
        const rawAt = opts?.at;
        const scopeCandidate = rawAt !== undefined ? rawAt : curSel;
        const resolveScopedTarget = (
          target: unknown
        ): {
          readonly kind: 'cells' | 'nodes';
          readonly paths: readonly Path[];
        } | null => {
          if (!target || typeof target !== 'object' || Array.isArray(target)) {
            return null;
          }
          const rec = target as Record<string, unknown>;
          if (rec.kind === 'grid') {
            if (Array.isArray(rec.paths) && rec.paths.length > 0) {
              const validPaths = rec.paths.filter(
                (p): p is Path =>
                  Array.isArray(p) && p.every((n) => typeof n === 'number')
              );
              if (validPaths.length > 0) {
                return { kind: 'cells', paths: validPaths };
              }
            }
            const { anchorCell, focusCell, tablePath } = rec;
            if (
              Array.isArray(tablePath) &&
              Array.isArray(anchorCell) &&
              Array.isArray(focusCell) &&
              typeof anchorCell[0] === 'number' &&
              typeof anchorCell[1] === 'number' &&
              typeof focusCell[0] === 'number' &&
              typeof focusCell[1] === 'number'
            ) {
              const minR = Math.min(anchorCell[0], focusCell[0]);
              const maxR = Math.max(anchorCell[0], focusCell[0]);
              const minC = Math.min(anchorCell[1], focusCell[1]);
              const maxC = Math.max(anchorCell[1], focusCell[1]);
              const derived: Path[] = [];
              for (let r = minR; r <= maxR; r += 1) {
                for (let c = minC; c <= maxC; c += 1) {
                  derived.push([...(tablePath as Path), r, c]);
                }
              }
              if (derived.length > 0) return { kind: 'cells', paths: derived };
            }
            return { kind: 'cells', paths: [] };
          }
          if (
            rec.kind === 'node' &&
            Array.isArray(rec.paths) &&
            rec.paths.length > 0
          ) {
            const validPaths = rec.paths.filter(
              (p): p is Path =>
                Array.isArray(p) && p.every((n) => typeof n === 'number')
            );
            if (validPaths.length > 0) {
              return { kind: 'nodes', paths: validPaths };
            }
          }
          return null;
        };
        const scopedTarget = resolveScopedTarget(scopeCandidate);
        const scopedCellPaths =
          scopedTarget?.kind === 'cells' ? scopedTarget.paths : null;
        let rangeStart: Path | null = null;
        let rangeEnd: Path | null = null;
        let scopePath: Path | null = null;
        let scopeIsBlock = true;
        if (scopedTarget === null) {
          if (Array.isArray(rawAt)) {
            scopePath = rawAt as Path;
            if (scopePath.length > 0) {
              const sn = getNode(scopePath, selRoot);
              scopeIsBlock = Boolean(
                sn && isElementNode(sn) && !activeSchema.isInline(sn.type)
              );
            }
          } else if (rawAt && typeof rawAt === 'object') {
            if (
              'anchor' in rawAt &&
              'focus' in rawAt &&
              rawAt.anchor &&
              rawAt.focus
            ) {
              const cmp = pathCompare(rawAt.anchor.path, rawAt.focus.path);
              rangeStart = cmp <= 0 ? rawAt.anchor.path : rawAt.focus.path;
              rangeEnd = cmp <= 0 ? rawAt.focus.path : rawAt.anchor.path;
            } else if ('path' in rawAt && Array.isArray(rawAt.path)) {
              rangeStart = rawAt.path as Path;
              rangeEnd = rawAt.path as Path;
            }
          } else if (rawAt === undefined && curSel?.kind === 'text') {
            const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
            rangeStart = cmp <= 0 ? curSel.anchor.path : curSel.focus.path;
            rangeEnd = cmp <= 0 ? curSel.focus.path : curSel.anchor.path;
          }
        }
        const pathIntersectsScope = (p: Path): boolean => {
          if (scopedTarget?.kind === 'nodes') {
            return scopedTarget.paths.some(
              (np) =>
                (p.length <= np.length && p.every((v, i) => np[i] === v)) ||
                (p.length >= np.length && np.every((v, i) => p[i] === v))
            );
          }
          if (scopePath !== null) {
            if (scopePath.length === 0) return true;
            if (
              !scopeIsBlock &&
              p.length <= scopePath.length &&
              p.every((v, i) => scopePath[i] === v)
            ) {
              return true;
            }
            return (
              p.length >= scopePath.length &&
              scopePath.every((v, i) => p[i] === v)
            );
          }
          if (rangeStart !== null && rangeEnd !== null) {
            const isPrefixOfStart =
              p.length <= rangeStart.length &&
              p.every((v, i) => rangeStart[i] === v);
            const isPrefixOfEnd =
              p.length <= rangeEnd.length &&
              p.every((v, i) => rangeEnd[i] === v);
            if (isPrefixOfStart || isPrefixOfEnd) return true;
            return (
              pathCompare(rangeStart, p) <= 0 && pathCompare(p, rangeEnd) <= 0
            );
          }
          return true;
        };
        const out: Array<readonly [ElementNode, Path]> = [];
        const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
          let anyMatchedDescendant = false;
          for (let i = 0; i < nodes.length; i += 1) {
            const n = nodes[i];
            const p = [...prefix, i];
            if (!isElementNode(n) || activeSchema.isInline(n.type)) continue;
            if (
              scopePath !== null &&
              scopePath.length > 0 &&
              scopeIsBlock &&
              p.length < scopePath.length &&
              p.every((v, idx) => scopePath[idx] === v)
            ) {
              if (walk(n.children, p)) {
                anyMatchedDescendant = true;
              }
              continue;
            }
            if (!pathIntersectsScope(p)) continue;
            const selfMatches = !match || match(n, p);
            if (mode === 'highest') {
              if (selfMatches) {
                out.push([n, p] as const);
                anyMatchedDescendant = true;
              } else if (walk(n.children, p)) {
                anyMatchedDescendant = true;
              }
            } else if (mode === 'lowest') {
              const childMatched = walk(n.children, p);
              if (!childMatched && selfMatches) {
                out.push([n, p] as const);
                anyMatchedDescendant = true;
              } else if (childMatched) {
                anyMatchedDescendant = true;
              }
            } else {
              if (selfMatches) {
                out.push([n, p] as const);
                anyMatchedDescendant = true;
              }
              if (walk(n.children, p)) {
                anyMatchedDescendant = true;
              }
            }
          }
          return anyMatchedDescendant;
        };
        if (scopedCellPaths !== null) {
          const seenCells = new Set<string>();
          const sortedCells = [...scopedCellPaths].sort(pathCompare);
          for (const cellPath of sortedCells) {
            const key = cellPath.join(',');
            if (seenCells.has(key)) continue;
            seenCells.add(key);
            const cellNode = getNode(cellPath, selRoot);
            if (cellNode && isElementNode(cellNode)) {
              walk(cellNode.children, cellPath);
            }
          }
          return out;
        }
        walk(getRootChildren(selRoot), []);
        return out;
      },
      byId: (id: string, root?: string) => {
        const normRoot = normalizeRoot(root);
        for (const [node, path] of blocks({ root: normRoot })) {
          if (node.id === id) {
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
        let rangeStart: Path | null = null;
        let rangeEnd: Path | null = null;
        let effectiveRoot = opts?.root;
        if (Array.isArray(rawAt)) {
          scopePath = rawAt.length > 0 ? (rawAt as Path) : null;
        } else if (typeof rawAt === 'string' || typeof rawAt === 'number') {
          const loc = resolveLocationPath(rawAt, effectiveRoot);
          if (!loc) return;
          scopePath = loc.path.length > 0 ? loc.path : null;
          effectiveRoot = loc.root;
        } else if (rawAt && typeof rawAt === 'object') {
          if (
            effectiveRoot === undefined &&
            typeof (rawAt as { readonly root?: unknown }).root === 'string'
          ) {
            effectiveRoot = (rawAt as { readonly root: string }).root;
          }
          if (
            'anchor' in rawAt &&
            'focus' in rawAt &&
            rawAt.anchor &&
            rawAt.focus
          ) {
            const cmp = pathCompare(rawAt.anchor.path, rawAt.focus.path);
            rangeStart = cmp <= 0 ? rawAt.anchor.path : rawAt.focus.path;
            rangeEnd = cmp <= 0 ? rawAt.focus.path : rawAt.anchor.path;
          } else if ('path' in rawAt && Array.isArray(rawAt.path)) {
            rangeStart = rawAt.path as Path;
            rangeEnd = rawAt.path as Path;
          }
        }
        const pathInScope = (p: Path): boolean => {
          if (scopePath !== null) {
            return (
              p.length >= scopePath.length &&
              scopePath.every((v, idx) => p[idx] === v)
            );
          }
          if (rangeStart !== null && rangeEnd !== null) {
            const isPrefixOfStart =
              p.length <= rangeStart.length &&
              p.every((v, idx) => rangeStart[idx] === v);
            const isPrefixOfEnd =
              p.length <= rangeEnd.length &&
              p.every((v, idx) => rangeEnd[idx] === v);
            if (isPrefixOfStart || isPrefixOfEnd) return true;
            return (
              pathCompare(rangeStart, p) <= 0 && pathCompare(p, rangeEnd) <= 0
            );
          }
          return true;
        };
        const prefixMatchesTarget = (prefix: Path, target: Path): boolean => {
          if (prefix.length > target.length) return false;
          for (let k = 0; k < prefix.length; k += 1) {
            if (prefix[k] !== target[k]) return false;
          }
          return true;
        };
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
          } else if (rangeStart !== null && rangeEnd !== null) {
            if (
              depth < rangeStart.length &&
              prefixMatchesTarget(prefix, rangeStart)
            ) {
              minI = Math.max(0, rangeStart[depth]);
            }
            if (
              depth < rangeEnd.length &&
              prefixMatchesTarget(prefix, rangeEnd)
            ) {
              maxI = Math.min(nodes.length - 1, rangeEnd[depth]);
            }
          }
          for (let i = minI; i <= maxI; i += 1) {
            const n = nodes[i];
            const p = [...prefix, i];
            const inScope = pathInScope(p);
            const matchesType =
              !targetTypes || (isElementNode(n) && targetTypes.has(n.type));
            if (inScope && matchesType && (!match || match(n, p))) {
              yield [n, p] as const;
            }
            if (isElementNode(n)) {
              if (
                rangeEnd !== null &&
                scopePath === null &&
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
        const root =
          typeof opts === 'string'
            ? opts
            : typeof opts?.root === 'string'
              ? opts.root
              : undefined;
        const loc = resolveLocationPath(at, normalizeRoot(root));
        if (!loc) return undefined;
        const found = getNode(loc.path, loc.root);
        return found ? ([found, loc.path] as const) : undefined;
      }) as TxNodesHelper['get'],
      insert: (
        nodes: Descendant | readonly Descendant[],
        opts?: { readonly at?: any; readonly root?: string }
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
        if (!loc || loc.path.length === 0) return;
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
            if (!parent || !isElementNode(parent)) break;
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
          const insertIdx =
            hoisted && ptOffset === 0 ? blockIdx : blockIdx + (hoisted ? 1 : 0);
          txHandle.insertNodes(parentPath, insertIdx, list, loc.root);
          return;
        }
        if (
          isImplicitTextSel &&
          !insertingBlock &&
          list.some((n) => isElementNode(n) && activeSchema.isInline(n.type))
        ) {
          let pt: Point = sel.anchor;
          if (isRangeExpanded(sel.anchor, sel.focus)) {
            const collapsed = txDelete.deleteExpandedTextRange(
              sel.anchor,
              sel.focus,
              targetRoot
            );
            if (collapsed) pt = collapsed;
          }
          const [parentPath, leafIdx] = parentAndIndex(pt.path);
          const leaf = getNode(pt.path, targetRoot);
          let insertIdx = leafIdx;
          if (leaf && isTextNode(leaf)) {
            if (pt.offset > 0 && pt.offset < leaf.text.length) {
              txHandle.splitLeaf(pt.path, pt.offset, targetRoot);
              insertIdx = leafIdx + 1;
            } else if (pt.offset >= leaf.text.length && leaf.text.length > 0) {
              insertIdx = leafIdx + 1;
            }
          }
          const firstInserted = list[0];
          const lastInserted = list.at(-1);
          const parentAfterSplit = getNode(parentPath, targetRoot);
          const prevSib =
            insertIdx > 0 && parentAfterSplit && isElementNode(parentAfterSplit)
              ? parentAfterSplit.children[insertIdx - 1]
              : undefined;
          const nextSib =
            parentAfterSplit && isElementNode(parentAfterSplit)
              ? parentAfterSplit.children[insertIdx]
              : undefined;
          const needsLeadingText =
            firstInserted !== undefined &&
            isElementNode(firstInserted) &&
            activeSchema.isInline(firstInserted.type) &&
            !(prevSib && isTextNode(prevSib));
          const needsTrailingText =
            lastInserted !== undefined &&
            isElementNode(lastInserted) &&
            activeSchema.isInline(lastInserted.type) &&
            !(nextSib && isTextNode(nextSib));
          const toInsert = [
            ...(needsLeadingText ? [{ text: '' }] : []),
            ...list,
            ...(needsTrailingText ? [{ text: '' }] : []),
          ];
          txHandle.insertNodes(parentPath, insertIdx, toInsert, targetRoot);
          const lastUserIdx =
            insertIdx + (needsLeadingText ? 1 : 0) + list.length - 1;
          const lastUserPath = [...parentPath, lastUserIdx];
          const endPt = findEdgeTextPoint(lastUserPath, true, targetRoot);
          if (endPt) setCollapsedSelection(endPt, targetRoot);
          return;
        }
        const [parentPath, index] = parentAndIndex(loc.path);
        txHandle.insertNodes(parentPath, index, list, loc.root);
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
          const fromParent = opts.at.slice(0, -1);
          const fromIdx = opts.at.at(-1) ?? 0;
          let isPrefix = true;
          for (let i = 0; i < fromParent.length; i += 1) {
            if (fromParent[i] !== opts.to[i]) {
              isPrefix = false;
              break;
            }
          }
          if (isPrefix && fromIdx < opts.to[fromParent.length]) {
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
            if (fallbackBlock && isElementNode(fallbackBlock)) {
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
        const nodeSel =
          rawAt &&
          typeof rawAt === 'object' &&
          !Array.isArray(rawAt) &&
          (rawAt as { readonly kind?: unknown }).kind === 'node' &&
          Array.isArray((rawAt as { readonly paths?: unknown }).paths)
            ? (rawAt as {
                readonly paths: readonly Path[];
                readonly root?: string;
              })
            : rawAt === undefined && curSel?.kind === 'node'
              ? curSel
              : null;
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
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
          if (selectedBlocks.length > 0) {
            for (let i = selectedBlocks.length - 1; i >= 0; i -= 1) {
              removeSinglePath(selectedBlocks[i][1], targetRoot);
            }
            return;
          }
        }
        const loc = resolveLocationPath(
          rawAt ?? curSel,
          normalizeRoot(opts?.root)
        );
        if (!loc || loc.path.length === 0) return;
        let removePath = loc.path;
        if (rawAt === undefined) {
          const n = getNode(removePath, loc.root);
          if (n && isTextNode(n) && removePath.length > 1) {
            removePath = removePath.slice(0, -1);
          }
        }
        removeSinglePath(removePath, loc.root);
      },
      replace: (
        nodes: Descendant | readonly Descendant[],
        opts?: { readonly at?: any; readonly root?: string }
      ) => {
        const loc = resolveLocationPath(opts?.at, normalizeRoot(opts?.root));
        if (!loc || loc.path.length === 0) return;
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const [parentPath, idx] = parentAndIndex(loc.path);
        txHandle.removeNodes(parentPath, idx, 1, loc.root);
        txHandle.insertNodes(parentPath, idx, list, loc.root);
        if (parentPath.length > 0) {
          mergeAdjacentEqualMarkLeaves(parentPath, loc.root);
        }
      },
      replaceChildren: (
        nodes: readonly Descendant[],
        opts?: TxPathOpts & { readonly count?: number; readonly index?: number }
      ) => {
        const at = opts?.at ?? [];
        const startIdx = opts?.index ?? 0;
        const normRoot = normalizeRoot(opts?.root);
        const target = at.length > 0 ? getNode(at, normRoot) : null;
        const existing =
          at.length === 0
            ? getRootChildren(normRoot).length
            : target && isElementNode(target)
              ? target.children.length
              : 0;
        const avail = Math.max(0, existing - startIdx);
        const removeCount =
          opts?.count !== undefined ? Math.min(opts.count, avail) : avail;
        if (removeCount > 0) {
          txHandle.removeNodes(at, startIdx, removeCount, normRoot);
        }
        if (nodes.length > 0) {
          const afterRemoveCount =
            at.length === 0
              ? getRootChildren(normRoot).length
              : (() => {
                  const updatedTarget = getNode(at, normRoot);
                  return updatedTarget && isElementNode(updatedTarget)
                    ? updatedTarget.children.length
                    : 0;
                })();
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
        }
      ) => {
        const normRoot = normalizeRoot(opts?.root);
        if (opts?.split === true && isRangeLike(opts.at)) {
          const rangeAt = opts.at;
          const rangeRoot = normalizeRoot(
            opts.root ??
              (typeof rangeAt.root === 'string' ? rangeAt.root : undefined) ??
              (typeof (rangeAt.anchor as { readonly root?: unknown }).root ===
              'string'
                ? (rangeAt.anchor as { readonly root: string }).root
                : undefined)
          );
          const cmp = pathCompare(rangeAt.anchor.path, rangeAt.focus.path);
          const backward =
            cmp > 0 ||
            (cmp === 0 && rangeAt.anchor.offset > rangeAt.focus.offset);
          const start = backward ? rangeAt.focus : rangeAt.anchor;
          const end = backward ? rangeAt.anchor : rangeAt.focus;
          if (pathCompare(start.path, end.path) === 0) {
            if (end.offset > start.offset) {
              const leaf = getNode(start.path, rangeRoot);
              if (
                leaf &&
                isTextNode(leaf) &&
                (!opts.match || opts.match(leaf, start.path))
              ) {
                let targetPath = start.path;
                const endOff = Math.min(end.offset, leaf.text.length);
                const startOff = Math.max(0, start.offset);
                if (endOff < leaf.text.length) {
                  txHandle.splitLeaf(targetPath, endOff, rangeRoot);
                }
                if (startOff > 0) {
                  txHandle.splitLeaf(targetPath, startOff, rangeRoot);
                  targetPath = [
                    ...targetPath.slice(0, -1),
                    (targetPath.at(-1) ?? 0) + 1,
                  ];
                }
                txHandle.setLeafMarks(targetPath, props, rangeRoot);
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
          for (const [n, p] of entries({ root: rangeRoot })) {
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
            if (!leaf || !isTextNode(leaf)) continue;
            let targetPath = p;
            if (pathCompare(p, end.path) === 0) {
              if (end.offset <= 0) continue;
              if (end.offset < leaf.text.length) {
                txHandle.splitLeaf(targetPath, end.offset, rangeRoot);
              }
            } else if (pathCompare(p, start.path) === 0) {
              if (start.offset >= leaf.text.length) continue;
              if (start.offset > 0) {
                txHandle.splitLeaf(targetPath, start.offset, rangeRoot);
                targetPath = [
                  ...targetPath.slice(0, -1),
                  (targetPath.at(-1) ?? 0) + 1,
                ];
              }
            }
            txHandle.setLeafMarks(targetPath, props, rangeRoot);
            if (targetPath.length > 1) {
              const parentP = targetPath.slice(0, -1);
              touchedParents.set(parentP.join(','), parentP);
            }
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
              (opts.at &&
              typeof opts.at === 'object' &&
              !Array.isArray(opts.at) &&
              typeof (opts.at as { readonly root?: unknown }).root === 'string'
                ? (opts.at as { readonly root: string }).root
                : undefined)
          );
          if (typeof opts.at === 'string' || typeof opts.at === 'number') {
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
              if (p.length > 1) {
                const parentP = p.slice(0, -1);
                touchedParents.set(parentP.join(','), parentP);
              }
            } else {
              txHandle.setNodeProps(p, props, matchedRoot);
            }
          }
          for (const parentP of touchedParents.values()) {
            mergeAdjacentEqualMarkLeaves(parentP, matchedRoot);
          }
          return;
        }
        if (opts?.match && opts?.at === undefined) {
          const hit = resolveWrapTarget({ match: opts.match, root: normRoot });
          if (hit) {
            const targetNode = getNode(hit.at, hit.targetRoot);
            const isTextTarget = Boolean(targetNode && isTextNode(targetNode));
            txHandle.setNodeProps(hit.at, props, hit.targetRoot);
            if (isTextTarget && hit.at.length > 1) {
              mergeAdjacentEqualMarkLeaves(hit.at.slice(0, -1), hit.targetRoot);
            }
          }
          return;
        }
        const loc = resolveLocationPath(opts?.at ?? curSel, normRoot);
        if (!loc) return;
        let targetPath = loc.path;
        if (opts?.at === undefined) {
          const n = getNode(targetPath, loc.root);
          if (n && isTextNode(n) && targetPath.length > 1) {
            targetPath = targetPath.slice(0, -1);
          }
        }
        const targetNode = getNode(targetPath, loc.root);
        const isTextTarget = Boolean(targetNode && isTextNode(targetNode));
        txHandle.setNodeProps(targetPath, props, loc.root);
        if (isTextTarget && targetPath.length > 1) {
          mergeAdjacentEqualMarkLeaves(targetPath.slice(0, -1), loc.root);
        }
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
                  ...(typeof rawAt.root === 'string'
                    ? { root: rawAt.root as string }
                    : {}),
                } as Point & { readonly root?: string })
              : rawAt === undefined && curSel?.kind === 'text'
                ? ({
                    ...curSel.anchor,
                    ...(curSel.root !== undefined ? { root: curSel.root } : {}),
                  } as Point & { readonly root?: string })
                : null;
        if (pt && pt.path.length >= 2) {
          const splitRoot = normalizeRoot(opts?.root ?? pt.root);
          const blockPath = pt.path.slice(0, -1);
          const leafIdx = pt.path.at(-1) ?? 0;
          const leaf = getNode(pt.path, splitRoot);
          if (leaf && isTextNode(leaf)) {
            if (pt.offset > 0 && pt.offset < leaf.text.length) {
              txHandle.splitLeaf(pt.path, pt.offset, splitRoot);
              txHandle.splitNode(blockPath, leafIdx + 1, undefined, splitRoot);
            } else {
              const blockNode = getNode(blockPath, splitRoot);
              const childCount =
                blockNode && isElementNode(blockNode)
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
              if (splitPos >= childCount) {
                const parentPath = blockPath.slice(0, -1);
                const blockIdx = blockPath.at(-1) ?? 0;
                const blockType =
                  blockNode && isElementNode(blockNode)
                    ? blockNode.type
                    : 'paragraph';
                txHandle.insertNodes(
                  parentPath,
                  blockIdx + 1,
                  [{ children: [{ text: '' }], type: blockType }],
                  splitRoot
                );
              } else if (splitPos <= 0) {
                const parentPath = blockPath.slice(0, -1);
                const blockIdx = blockPath.at(-1) ?? 0;
                const blockType =
                  blockNode && isElementNode(blockNode)
                    ? blockNode.type
                    : 'paragraph';
                txHandle.insertNodes(
                  parentPath,
                  blockIdx,
                  [{ children: [{ text: '' }], type: blockType }],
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
        }
      ) => {
        const patch: Record<string, unknown> = {};
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          patch[k] = undefined;
        }
        if (opts?.split === true || opts?.match !== undefined) {
          txHandle.nodes.set(patch, opts);
          return;
        }
        const loc = resolveLocationPath(opts?.at, normalizeRoot(opts?.root));
        if (!loc) return;
        const targetNode = getNode(loc.path, loc.root);
        const isTextTarget = Boolean(targetNode && isTextNode(targetNode));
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
          const findBlockOf = (leafPath: Path): Path => {
            let cur = leafPath.slice(0, -1);
            while (cur.length > 1) {
              const anc = getNode(cur, targetRoot);
              if (
                anc &&
                isElementNode(anc) &&
                !activeSchema.isInline(anc.type)
              ) {
                return cur;
              }
              cur = cur.slice(0, -1);
            }
            return cur.length > 0 ? cur : leafPath.slice(0, 1);
          };
          const initialSel = matchingTextSelection(opts.root, targetRoot);
          if (
            !initialSel ||
            !isRangeExpanded(initialSel.anchor, initialSel.focus)
          ) {
            return false;
          }
          if (
            pathCompare(
              findBlockOf(initialSel.anchor.path),
              findBlockOf(initialSel.focus.path)
            ) !== 0
          ) {
            return false;
          }
          if (opts.replace) {
            const matchingInlines: Path[] = [];
            for (const [n, p] of txHandle.nodes.entries({
              at: initialSel,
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
          }
          const sel = matchingTextSelection(opts.root, targetRoot);
          if (!sel || !isRangeExpanded(sel.anchor, sel.focus)) return false;
          const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
          const blockPath = findBlockOf(startPt.path);
          if (pathCompare(blockPath, findBlockOf(endPt.path)) !== 0) {
            return false;
          }
          if (pathCompare(startPt.path, endPt.path) === 0) {
            const leaf = getNode(startPt.path, targetRoot);
            if (!leaf || !isTextNode(leaf)) return false;
            const [parentPath, baseLeafIdx] = parentAndIndex(startPt.path);
            const selectedText = leaf.text.slice(startPt.offset, endPt.offset);
            const leafMarks: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(leaf)) {
              if (k !== 'text' && v !== undefined) leafMarks[k] = v;
            }
            const prefixText = leaf.text.slice(0, startPt.offset);
            const suffixText = leaf.text.slice(endPt.offset);
            const wrappedNode: ElementNode = {
              ...cloneValue(wrapper),
              children: [{ ...leafMarks, text: selectedText }],
            };
            const parentNode = getNode(parentPath, targetRoot);
            const prevSib =
              baseLeafIdx > 0 && parentNode && isElementNode(parentNode)
                ? parentNode.children[baseLeafIdx - 1]
                : undefined;
            const nextSib =
              parentNode && isElementNode(parentNode)
                ? parentNode.children[baseLeafIdx + 1]
                : undefined;
            const replacement: Descendant[] = [];
            if (prefixText.length > 0) {
              replacement.push({ ...leafMarks, text: prefixText });
            } else if (!prevSib || !isTextNode(prevSib)) {
              replacement.push({ text: '' });
            }
            const wrappedOffset = replacement.length;
            replacement.push(wrappedNode);
            if (suffixText.length > 0) {
              replacement.push({ ...leafMarks, text: suffixText });
            } else if (!nextSib || !isTextNode(nextSib)) {
              replacement.push({ text: '' });
            }
            removeNodes(parentPath, baseLeafIdx, 1, targetRoot);
            insertNodes(parentPath, baseLeafIdx, replacement, targetRoot);
            const wrappedLeafPath = [
              ...parentPath,
              baseLeafIdx + wrappedOffset,
              0,
            ];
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
            if (!blockNode || !isElementNode(blockNode)) return false;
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
            const prevSib =
              firstIdx > 0 ? blockNode.children[firstIdx - 1] : undefined;
            const nextSib = blockNode.children[lastIdx + 1];
            const needsLeading = !prevSib || !isTextNode(prevSib);
            const needsTrailing = !nextSib || !isTextNode(nextSib);
            const wrappedNode: ElementNode = {
              ...cloneValue(wrapper),
              children: wrappedChildren,
            };
            const replacement: Descendant[] = [
              ...(needsLeading ? [{ text: '' }] : []),
              wrappedNode,
              ...(needsTrailing ? [{ text: '' }] : []),
            ];
            removeNodes(
              blockPath,
              firstIdx,
              lastIdx - firstIdx + 1,
              targetRoot
            );
            insertNodes(blockPath, firstIdx, replacement, targetRoot);
            const wrappedPath = [
              ...blockPath,
              firstIdx + (needsLeading ? 1 : 0),
            ];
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
              let wrapParentPath: Path | null = null;
              let wrapStartIdx = -1;
              let wrapEndIdx = -1;

              if (opts?.match) {
                const findMatchingAncestor = (leafPath: Path): Path | null => {
                  for (let len = leafPath.length - 1; len >= 1; len -= 1) {
                    const candPath = leafPath.slice(0, len);
                    const candNode = getNode(candPath, targetRoot);
                    if (candNode && opts.match?.(candNode, candPath)) {
                      return candPath;
                    }
                  }
                  return null;
                };
                const startMatch = findMatchingAncestor(startPt.path);
                const endMatch = findMatchingAncestor(endPt.path);
                if (
                  startMatch &&
                  endMatch &&
                  startMatch.length === endMatch.length &&
                  pathCompare(
                    startMatch.slice(0, -1),
                    endMatch.slice(0, -1)
                  ) === 0
                ) {
                  const sIdx = startMatch.at(-1) ?? 0;
                  const eIdx = endMatch.at(-1) ?? 0;
                  if (sIdx < eIdx) {
                    wrapParentPath = startMatch.slice(0, -1);
                    wrapStartIdx = sIdx;
                    wrapEndIdx = eIdx;
                  }
                }
              } else {
                let lcaLen = 0;
                while (
                  lcaLen < startPt.path.length &&
                  lcaLen < endPt.path.length &&
                  startPt.path[lcaLen] === endPt.path[lcaLen]
                ) {
                  lcaLen += 1;
                }
                if (
                  lcaLen < startPt.path.length &&
                  lcaLen < endPt.path.length
                ) {
                  const sIdx = startPt.path[lcaLen];
                  const eIdx = endPt.path[lcaLen];
                  if (sIdx < eIdx) {
                    const candidateParent = startPt.path.slice(0, lcaLen);
                    const siblings =
                      candidateParent.length === 0
                        ? getRootChildren(targetRoot)
                        : (() => {
                            const p = getNode(candidateParent, targetRoot);
                            return p && isElementNode(p) ? p.children : [];
                          })();
                    const span = siblings.slice(sIdx, eIdx + 1);
                    const allBlocks =
                      span.length > 1 &&
                      (candidateParent.length === 0 ||
                        span.every(
                          (ch) =>
                            isElementNode(ch) && !activeSchema.isInline(ch.type)
                        ));
                    if (allBlocks) {
                      wrapParentPath = candidateParent;
                      wrapStartIdx = sIdx;
                      wrapEndIdx = eIdx;
                    }
                  }
                }
              }

              if (
                wrapParentPath !== null &&
                wrapStartIdx >= 0 &&
                wrapEndIdx > wrapStartIdx
              ) {
                const siblings =
                  wrapParentPath.length === 0
                    ? getRootChildren(targetRoot)
                    : (() => {
                        const p = getNode(wrapParentPath, targetRoot);
                        return p && isElementNode(p) ? p.children : [];
                      })();
                const wrappedChildren = siblings
                  .slice(wrapStartIdx, wrapEndIdx + 1)
                  .map((n) => cloneValue(n));
                if (wrappedChildren.length > 0) {
                  const wrappedNode = {
                    ...cloneValue(wrapper),
                    children: wrappedChildren,
                  };
                  if (
                    !canInsertNodesAt(wrapParentPath, [wrappedNode], targetRoot)
                  ) {
                    return false;
                  }
                  const prevSel = curSel;
                  const parentPath = wrapParentPath;
                  const startIdx = wrapStartIdx;
                  const endIdx = wrapEndIdx;
                  removeNodes(
                    parentPath,
                    startIdx,
                    endIdx - startIdx + 1,
                    targetRoot
                  );
                  insertNodes(parentPath, startIdx, [wrappedNode], targetRoot);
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
    plugins: {},
    points: {
      after: (
        target: Path | Descendant | import('./types').NodeKey | string,
        root?: string
      ): Point | null => {
        const loc = resolveLocationPath(target, root);
        if (!loc || loc.path.length === 0) return null;
        const normRoot = normalizeRoot(loc.root ?? root);
        const [parentPath, idx] = parentAndIndex(loc.path);
        const nextSib = [...parentPath, idx + 1];
        const nextNode = getNode(nextSib, normRoot);
        return nextNode && isTextNode(nextNode)
          ? {
              offset: 0,
              path: nextSib,
              ...(normRoot ? { root: normRoot } : {}),
            }
          : null;
      },
      before: (
        target: Path | Descendant | import('./types').NodeKey | string,
        root?: string
      ): Point | null => {
        const loc = resolveLocationPath(target, root);
        if (!loc || loc.path.length === 0) return null;
        const normRoot = normalizeRoot(loc.root ?? root);
        const lastIdx = loc.path.at(-1) ?? 0;
        if (lastIdx === 0) return null;
        const prevSib = [...loc.path.slice(0, -1), lastIdx - 1];
        const prevNode = getNode(prevSib, normRoot);
        if (prevNode && isTextNode(prevNode)) {
          return {
            offset: prevNode.text.length,
            path: prevSib,
            ...(normRoot ? { root: normRoot } : {}),
          };
        }
        return txHandle.points.end(prevSib, normRoot);
      },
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
        if (typeof toOrRoot === 'string') {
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
            if (!leaf || !isTextNode(leaf)) return null;
            return {
              offset: Math.max(0, Math.min(leaf.text.length, target.offset)),
              path: target.path,
              ...(ptRoot !== undefined ? { root: ptRoot } : {}),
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
          return edge === 'start'
            ? txHandle.points.start(loc.path, loc.root)
            : txHandle.points.end(loc.path, loc.root);
        };

        if (at !== undefined && isRangeLike(at) && toLoc === undefined) {
          const r = normalizeRoot(
            explicitRoot ??
              at.root ??
              (at.anchor as { readonly root?: string }).root
          );
          const anchor = resolveEndpoint(at.anchor, 'start', r);
          const focus = resolveEndpoint(at.focus, 'end', r);
          if (!anchor || !focus) return null;
          return {
            anchor,
            focus,
            ...(r !== undefined ? { root: r } : {}),
          };
        }

        const resolvedRoot = normalizeRoot(
          explicitRoot ??
            (isPointLike(at)
              ? (at as { readonly root?: string }).root
              : isRangeLike(at)
                ? (at.root ?? (at.anchor as { readonly root?: string }).root)
                : undefined) ??
            (isPointLike(toLoc)
              ? (toLoc as { readonly root?: string }).root
              : isRangeLike(toLoc)
                ? (toLoc.root ??
                  (toLoc.anchor as { readonly root?: string }).root)
                : undefined)
        );
        const anchor = resolveEndpoint(at, 'start', resolvedRoot);
        const focus = resolveEndpoint(toLoc ?? at, 'end', resolvedRoot);
        if (!anchor || !focus) return null;
        return {
          anchor,
          focus,
          ...(resolvedRoot !== undefined ? { root: resolvedRoot } : {}),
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
        if (!patch || typeof patch !== 'object') return;
        const key = resolveCollectionKey(collection);
        const existing = txHandle.records.get(key, id);
        const base =
          existing && typeof existing === 'object' && !Array.isArray(existing)
            ? { ...(existing as Record<string, unknown>) }
            : {};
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
              if (typeof k === 'string') delete base[k];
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
          throw new Error(
            `Cannot fork into existing editor root "${newRoot}".`
          );
        }

        const loc = resolveLocationPath(
          options.at,
          normalizeRoot(options.root)
        );
        const ownerPath = loc?.path;
        const ownerRoot = loc?.root;
        const ownerNode = ownerPath ? getNode(ownerPath, ownerRoot) : null;
        if (!ownerPath || !ownerNode || !isElementNode(ownerNode)) {
          throw new Error(
            `Cannot fork content root slot "${options.slot}" without a valid element target.`
          );
        }

        const existingChildRoots =
          ownerNode.childRoots && typeof ownerNode.childRoots === 'object'
            ? (ownerNode.childRoots as Readonly<Record<string, string>>)
            : undefined;
        const oldRoot =
          existingChildRoots && Object.hasOwn(existingChildRoots, options.slot)
            ? existingChildRoots[options.slot]
            : undefined;
        if (typeof oldRoot !== 'string' || !isSafeObjectKey(oldRoot)) {
          throw new Error(
            `Element at [${ownerPath.join(', ')}] holds no declared content root in slot "${options.slot}".`
          );
        }

        const sourceChildren = readRootSafe(curValue.roots, oldRoot);
        if (sourceChildren === undefined) {
          throw new Error(`Cannot fork missing content root "${oldRoot}".`);
        }

        let hasOtherHolder = false;
        const scanOtherHolder = (
          nodes: readonly Descendant[],
          scanRoot: string | undefined,
          prefix: Path
        ): void => {
          for (let i = 0; i < nodes.length && !hasOtherHolder; i += 1) {
            const n = nodes[i];
            if (!isElementNode(n)) continue;
            const curPath = [...prefix, i];
            const cr = n.childRoots;
            if (cr && typeof cr === 'object') {
              for (const [slot, refKey] of Object.entries(cr)) {
                if (
                  refKey === oldRoot &&
                  (scanRoot !== ownerRoot ||
                    pathCompare(curPath, ownerPath) !== 0 ||
                    slot !== options.slot)
                ) {
                  hasOtherHolder = true;
                  return;
                }
              }
            }
            if (n.children.length > 0) {
              scanOtherHolder(n.children, scanRoot, curPath);
            }
          }
        };
        scanOtherHolder(curValue.children, undefined, []);
        if (!hasOtherHolder && curValue.roots) {
          for (const [rName, rNodes] of Object.entries(curValue.roots)) {
            if (
              !hasOtherHolder &&
              Object.hasOwn(curValue.roots, rName) &&
              Array.isArray(rNodes)
            ) {
              scanOtherHolder(rNodes, rName, []);
            }
          }
        }

        const rootRemap = new Map<string, string>([[oldRoot, newRoot]]);
        const copiedExclusiveRoots: Array<readonly [string, Descendant[]]> = [];
        let forkedContent: Descendant[];

        if (hasOtherHolder) {
          const usedKeys = new Set<string>(Object.keys(curValue.roots ?? {}));
          usedKeys.add(newRoot);
          const cloneAndForkExclusive = (
            list: readonly Descendant[]
          ): Descendant[] =>
            list.map((node) => {
              if (!isElementNode(node)) return cloneValue(node);
              const cloned = cloneValue(node);
              const cr = cloned.childRoots;
              let nextCr: Record<string, string | undefined> | undefined;
              if (cr && typeof cr === 'object') {
                for (const [slot, refKey] of Object.entries(cr)) {
                  if (
                    typeof refKey === 'string' &&
                    isSafeObjectKey(refKey) &&
                    !isSharedChildRootSlot(cloned.type, slot)
                  ) {
                    const nestedSrc = readRootSafe(curValue.roots, refKey);
                    if (nestedSrc !== undefined) {
                      let freshKey = rootRemap.get(refKey);
                      if (!freshKey) {
                        let suffix = 2;
                        freshKey = `${refKey}:${suffix}`;
                        while (usedKeys.has(freshKey)) {
                          suffix += 1;
                          freshKey = `${refKey}:${suffix}`;
                        }
                        usedKeys.add(freshKey);
                        rootRemap.set(refKey, freshKey);
                        copiedExclusiveRoots.push([
                          freshKey,
                          applyCopyPropertyPolicies(
                            cloneAndForkExclusive(nestedSrc)
                          ),
                        ]);
                      }
                      nextCr ??= { ...cr };
                      nextCr[slot] = freshKey;
                    }
                  }
                }
              }
              const nextChildren = cloneAndForkExclusive(cloned.children);
              return nextCr || nextChildren !== cloned.children
                ? {
                    ...cloned,
                    ...(nextCr ? { childRoots: nextCr } : {}),
                    children: nextChildren,
                  }
                : cloned;
            });
          forkedContent = applyCopyPropertyPolicies(
            cloneAndForkExclusive(sourceChildren)
          );
        } else {
          forkedContent = cloneValue(sourceChildren as Descendant[]);
        }

        const prevSel = curSel;

        for (const [copyName, copyNodes] of copiedExclusiveRoots) {
          createRoot(copyName, copyNodes);
        }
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
        const focusedCopyMatchesFork = (): boolean => {
          if (!focusedCopy) return true;
          const copyRoot = normalizeRoot(focusedCopy.ownerRoot);
          if (
            copyRoot === ownerRoot &&
            Array.isArray(focusedCopy.ownerPath) &&
            pathCompare(focusedCopy.ownerPath, ownerPath) === 0 &&
            (focusedCopy.slot === undefined ||
              focusedCopy.slot === options.slot)
          ) {
            return true;
          }
          if (
            copyRoot === ownerRoot &&
            Array.isArray(focusedCopy.ownerPath) &&
            pathIsAncestor(ownerPath, focusedCopy.ownerPath)
          ) {
            return true;
          }
          if (copyRoot !== undefined && rootRemap.has(copyRoot)) {
            return true;
          }
          return false;
        };
        const shouldRemapSelection =
          !hasOtherHolder || focusedCopyMatchesFork();

        if (shouldRemapSelection && prevSel && prevSel.kind !== 'record') {
          if (prevSel.kind === 'text') {
            const selRoot = normalizeRoot(
              prevSel.root ??
                (() => {
                  try {
                    return SelectionApi.root(prevSel);
                  } catch {
                    return undefined;
                  }
                })()
            );
            const mappedRoot = selRoot ? rootRemap.get(selRoot) : undefined;
            if (mappedRoot) {
              setSelection({
                ...prevSel,
                anchor: { ...prevSel.anchor, root: mappedRoot },
                focus: { ...prevSel.focus, root: mappedRoot },
                root: mappedRoot,
              });
            }
          } else if (prevSel.kind === 'node' || prevSel.kind === 'grid') {
            const selRoot = normalizeRoot(prevSel.root ?? undefined);
            const mappedRoot = selRoot ? rootRemap.get(selRoot) : undefined;
            if (mappedRoot) {
              setSelection({ ...prevSel, root: mappedRoot });
            }
          } else if (prevSel.kind === 'multi-range') {
            const firstRoot = normalizeRoot(
              prevSel.root ??
                (() => {
                  try {
                    return SelectionApi.root(prevSel.ranges[0]);
                  } catch {
                    return undefined;
                  }
                })()
            );
            const mappedRoot = firstRoot ? rootRemap.get(firstRoot) : undefined;
            if (
              mappedRoot &&
              prevSel.ranges.every((r) => {
                try {
                  return (
                    normalizeRoot(SelectionApi.root(r) ?? prevSel.root) ===
                    firstRoot
                  );
                } catch {
                  return false;
                }
              })
            ) {
              setSelection({
                ...prevSel,
                ranges: prevSel.ranges.map((r) => ({
                  anchor: { ...r.anchor, root: mappedRoot },
                  focus: { ...r.focus, root: mappedRoot },
                })),
                root: mappedRoot,
              });
            }
          }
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
          const isSkippedElement = (el: ElementNode): boolean => {
            if (activeSchema.isVoid(el.type)) return true;
            if (params.isNonEditableElement?.(el.type)) return true;
            const behavior = activeSchema.getElementBehavior?.(el.type);
            if (
              behavior &&
              (!behavior.selectable || behavior.readOnly || behavior.void)
            ) {
              return true;
            }
            const def = activeSchema.element(el.type) as
              | { readonly readOnly?: boolean; readonly selectable?: boolean }
              | undefined;
            return def?.selectable === false || def?.readOnly === true;
          };
          const findEdgeEditableLeaf = (
            node: Descendant,
            path: Path,
            fromEnd: boolean
          ): readonly [TextNode, Path] | null => {
            if (isTextNode(node)) return [node, path];
            if (isSkippedElement(node)) return null;
            const start = fromEnd ? node.children.length - 1 : 0;
            const inc = fromEnd ? -1 : 1;
            for (let i = start; i >= 0 && i < node.children.length; i += inc) {
              const hit = findEdgeEditableLeaf(
                node.children[i],
                [...path, i],
                fromEnd
              );
              if (hit) return hit;
            }
            return null;
          };
          const findAdjacentEditableLeaf = (
            path: Path,
            dirReverse: boolean
          ): readonly [TextNode, Path] | null => {
            let curPath = path;
            while (curPath.length > 0) {
              const parentPath = curPath.slice(0, -1);
              const idx = curPath.at(-1) ?? 0;
              const siblings =
                parentPath.length === 0
                  ? getRootChildren(selRoot)
                  : (() => {
                      const p = getNode(parentPath, selRoot);
                      return p && isElementNode(p) ? p.children : [];
                    })();
              const inc = dirReverse ? -1 : 1;
              for (
                let sibIdx = idx + inc;
                sibIdx >= 0 && sibIdx < siblings.length;
                sibIdx += inc
              ) {
                const hit = findEdgeEditableLeaf(
                  siblings[sibIdx],
                  [...parentPath, sibIdx],
                  dirReverse
                );
                if (hit) return hit;
              }
              curPath = parentPath;
            }
            return null;
          };
          const findEnclosingBlockPath = (leafPath: Path): Path => {
            for (let len = leafPath.length - 1; len >= 1; len -= 1) {
              const ancPath = leafPath.slice(0, len);
              const anc = getNode(ancPath, selRoot);
              if (
                anc &&
                isElementNode(anc) &&
                !activeSchema.isInline(anc.type)
              ) {
                return ancPath;
              }
            }
            return leafPath.slice(0, 1);
          };
          const movePt = (pt: Point): Point => {
            let cur: Point = { offset: pt.offset, path: pt.path };
            for (let s = 0; s < steps; s += 1) {
              const leaf = getNode(cur.path, selRoot);
              if (!leaf || !isTextNode(leaf)) break;
              if (!reverse) {
                if (cur.offset < leaf.text.length) {
                  cur = { offset: cur.offset + 1, path: cur.path };
                  continue;
                }
                const next = findAdjacentEditableLeaf(cur.path, false);
                if (!next) break;
                const [nextLeaf, nextPath] = next;
                const sameBlock =
                  pathCompare(
                    findEnclosingBlockPath(cur.path),
                    findEnclosingBlockPath(nextPath)
                  ) === 0;
                cur = {
                  offset:
                    unit !== 'offset' && sameBlock && nextLeaf.text.length > 0
                      ? 1
                      : 0,
                  path: nextPath,
                };
              } else {
                if (cur.offset > 0) {
                  cur = { offset: cur.offset - 1, path: cur.path };
                  continue;
                }
                const prev = findAdjacentEditableLeaf(cur.path, true);
                if (!prev) break;
                const [prevLeaf, prevPath] = prev;
                const sameBlock =
                  pathCompare(
                    findEnclosingBlockPath(cur.path),
                    findEnclosingBlockPath(prevPath)
                  ) === 0;
                cur = {
                  offset:
                    unit !== 'offset' && sameBlock && prevLeaf.text.length > 0
                      ? prevLeaf.text.length - 1
                      : prevLeaf.text.length,
                  path: prevPath,
                };
              }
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
          const explicitRoot = normalizeRoot(
            typeof opts?.root === 'string' ? opts.root : undefined
          );
          let resolvedRoot = explicitRoot;
          const resolveNodeTarget = (item: unknown): Path | null => {
            if (Array.isArray(item)) return item as Path;
            if (typeof item === 'string' || typeof item === 'number') {
              const keyStr = String(item);
              const { getNodeKey } = params;
              const hit =
                (getNodeKey !== undefined
                  ? findNodeAcrossRoots(
                      (n) => String(getNodeKey(n)) === keyStr,
                      resolvedRoot
                    )
                  : null) ??
                findNodeAcrossRoots(
                  (n) => isElementNode(n) && n.id === keyStr,
                  resolvedRoot
                );
              if (hit) {
                if (resolvedRoot === undefined && hit.root !== undefined) {
                  resolvedRoot = hit.root;
                }
                return hit.path;
              }
              return null;
            }
            if (item && typeof item === 'object') {
              const hit = findNodeAcrossRoots((n) => n === item, resolvedRoot);
              if (hit) {
                if (resolvedRoot === undefined && hit.root !== undefined) {
                  resolvedRoot = hit.root;
                }
                return hit.path;
              }
            }
            return null;
          };
          const paths: Path[] = [];
          for (const item of targets ?? []) {
            const p = resolveNodeTarget(item);
            if (p) paths.push(p);
          }
          if (paths.length === 0) {
            txHandle.setSelection(null);
            return;
          }
          const mode = typeof opts?.mode === 'string' ? opts.mode : 'block';
          const anchorPath =
            (opts?.anchor !== undefined
              ? resolveNodeTarget(opts.anchor)
              : null) ?? paths[0];
          const focusPath =
            (opts?.focus !== undefined
              ? resolveNodeTarget(opts.focus)
              : null) ?? paths.at(-1);
          txHandle.setSelection({
            anchorPath,
            focusPath,
            kind: 'node',
            mode,
            paths,
            ...(resolvedRoot !== undefined ? { root: resolvedRoot } : {}),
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
        typeof field.key === 'string' &&
        field.key.length > 0 &&
        (field.persist !== undefined || field.collab === 'shared')
      ) {
        const encoded =
          typeof field.persist?.encode === 'function'
            ? field.persist.encode(value)
            : value;
        if (field.collab === 'shared') {
          txHandle.setRecord('shared-state', field.key, { value: encoded });
        } else {
          txHandle.setMeta({
            [field.key]:
              typeof field.persist?.version === 'number'
                ? { value: encoded, version: field.persist.version }
                : { value: encoded },
          });
        }
        return;
      }
      (stagedFields ??= new Map<object, unknown>()).set(field, value);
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
            typeof textSel.root === 'string'
              ? textSel.root
              : (() => {
                  try {
                    return SelectionApi.root(textSel);
                  } catch {
                    return undefined;
                  }
                })()
          );
          const wasWholeRoot = coversWholeRoot(
            textSel.anchor,
            textSel.focus,
            resolvedRoot
          );
          const rawNext = txDelete.deleteExpandedTextRange(
            textSel.anchor,
            textSel.focus,
            resolvedRoot
          );
          if (rawNext) {
            const nextPt = moveExpandedInlineEdgeDeleteOutside(
              textSel.anchor,
              textSel.focus,
              rawNext,
              resolvedRoot
            );
            setCollapsedSelection(nextPt, resolvedRoot);
          }
          if (wasWholeRoot) {
            resetWholeRootBlock(resolvedRoot);
          }
        } else if (targetSel.kind === 'node') {
          const deduped = dedupeNodeSelectionPaths(targetSel.paths);
          const nodeRoot =
            typeof targetSel.root === 'string' ? targetSel.root : undefined;
          for (let i = deduped.length - 1; i >= 0; i -= 1) {
            const p = deduped[i];
            txHandle.removeNodes(p.slice(0, -1), p.at(-1) ?? 0, 1, nodeRoot);
          }
          txHandle.setSelection(null);
        }
      },
      replace: (slice: any, opts?: Record<string, unknown>): boolean => {
        if (!slice || typeof slice !== 'object') return false;
        const rawNodes = Array.isArray(slice.content)
          ? (slice.content as readonly Descendant[])
          : Array.isArray(slice.fragment)
            ? (slice.fragment as readonly Descendant[])
            : [];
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
            if (cr && typeof cr === 'object') {
              for (const [slot, refKey] of Object.entries(cr)) {
                if (typeof refKey === 'string' && remap.has(refKey)) {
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
          const sharedSliceRoots = new Set<string>();
          const scanSharedRefs = (list: readonly Descendant[]): void => {
            for (const n of list) {
              if (!isElementNode(n)) continue;
              const cr = n.childRoots;
              if (cr && typeof cr === 'object') {
                for (const [slot, refKey] of Object.entries(cr)) {
                  if (
                    typeof refKey === 'string' &&
                    isSharedChildRootSlot(n.type, slot)
                  ) {
                    sharedSliceRoots.add(refKey);
                  }
                }
              }
              scanSharedRefs(n.children);
            }
          };
          scanSharedRefs(rawNodes);
          for (const rootNodes of Object.values(sliceRoots)) {
            if (Array.isArray(rootNodes)) {
              scanSharedRefs(rootNodes as readonly Descendant[]);
            }
          }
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
            if (!usedRootKeys.has(rootKey)) {
              usedRootKeys.add(rootKey);
              entriesToCreate.push([
                rootKey,
                rootNodes as readonly Descendant[],
              ]);
            } else if (!sharedSliceRoots.has(rootKey)) {
              let suffix = 2;
              let freshKey = `${rootKey}:${suffix}`;
              while (
                usedRootKeys.has(freshKey) ||
                reservedSliceKeys.has(freshKey)
              ) {
                suffix += 1;
                freshKey = `${rootKey}:${suffix}`;
              }
              usedRootKeys.add(freshKey);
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
        const rawAt = opts?.at;
        let normalizedAt: Selection | undefined;
        if (
          rawAt &&
          typeof rawAt === 'object' &&
          !('anchor' in rawAt) &&
          !('kind' in rawAt) &&
          'path' in rawAt &&
          'offset' in rawAt &&
          Array.isArray(rawAt.path) &&
          typeof rawAt.offset === 'number'
        ) {
          const atRec = rawAt as Readonly<Record<string, unknown>>;
          const pt: Point = {
            offset: rawAt.offset,
            path: rawAt.path as Path,
          };
          normalizedAt = {
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(typeof atRec.root === 'string' ? { root: atRec.root } : {}),
          };
        } else {
          normalizedAt = rawAt as Selection | undefined;
        }
        const targetSel = normalizedAt ?? curSel;
        const selRoot =
          (typeof opts?.root === 'string' ? opts.root : undefined) ??
          (targetSel &&
          'root' in targetSel &&
          typeof targetSel.root === 'string'
            ? targetSel.root
            : targetSel &&
                'anchor' in targetSel &&
                typeof (targetSel.anchor as { readonly root?: unknown })
                  ?.root === 'string'
              ? (targetSel.anchor as { readonly root: string }).root
              : undefined);
        const proposing = Boolean(params.isSuggesting?.());

        const allTextOnly = nodes.every((n) => isTextNode(n));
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
          const root =
            selRoot ??
            textSel.root ??
            (() => {
              try {
                return SelectionApi.root(textSel);
              } catch {
                return undefined;
              }
            })();
          const activeStoredMarks = curStoredMarks;
          const isExpanded =
            pathCompare(textSel.anchor.path, textSel.focus.path) !== 0 ||
            textSel.anchor.offset !== textSel.focus.offset;
          const wasWholeRoot =
            isExpanded && coversWholeRoot(textSel.anchor, textSel.focus, root);
          let pt = isExpanded
            ? (txDelete.deleteExpandedTextRange(
                textSel.anchor,
                textSel.focus,
                root
              ) ?? textSel.anchor)
            : textSel.anchor;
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
                txHandle.setSelection({
                  anchor: pt,
                  focus: pt,
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
                txHandle.setStoredMarks(activeStoredMarks);
                insertTextAtSelection(combinedText, { root });
                return true;
              }
              txHandle.insertText(pt.path, pt.offset, combinedText, root);
              const nextPt = {
                offset: pt.offset + combinedText.length,
                path: pt.path,
              };
              txHandle.setSelection({
                anchor: nextPt,
                focus: nextPt,
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            }
            return true;
          }

          const blockPath =
            pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0];
          const parentPath = blockPath.slice(0, -1);
          const blockIdx = blockPath.at(-1) ?? 0;
          const curBlock = getNode(blockPath, root);
          const isEmptyTextBlock = Boolean(
            curBlock &&
            isElementNode(curBlock) &&
            !activeSchema.isVoid(curBlock.type) &&
            !activeSchema.isInline(curBlock.type) &&
            curBlock.children.length === 1 &&
            isTextNode(curBlock.children[0]) &&
            curBlock.children[0].text.length === 0
          );
          const isEmptyParagraph =
            isEmptyTextBlock &&
            ((curBlock as ElementNode).type === 'paragraph' ||
              (curBlock as ElementNode).type === 'p');
          const isInlineOrText = (n: Descendant): boolean =>
            isTextNode(n) ||
            (isElementNode(n) && activeSchema.isInline(n.type));
          const startsWithNonTextBlock =
            nodes.length > 0 &&
            isElementNode(nodes[0]) &&
            !activeSchema.isInline(nodes[0].type) &&
            (activeSchema.isVoid(nodes[0].type) ||
              activeSchema.isObject(nodes[0].type) ||
              nodes[0].type === 'image' ||
              nodes[0].type === 'img' ||
              !nodes[0].children.every(isInlineOrText));

          const allInlineOrText = nodes.every(isInlineOrText);
          const openStart =
            typeof slice.openStart === 'number' ? slice.openStart : 0;
          const openEnd = typeof slice.openEnd === 'number' ? slice.openEnd : 0;
          const singleOpenInlineBlock =
            !allInlineOrText &&
            nodes.length === 1 &&
            isElementNode(nodes[0]) &&
            !activeSchema.isInline(nodes[0].type) &&
            !activeSchema.isVoid(nodes[0].type) &&
            (openStart > 0 || openEnd > 0) &&
            nodes[0].children.length > 0 &&
            nodes[0].children.every(isInlineOrText);

          const hasConflictingBlockProps = (el: ElementNode): boolean => {
            for (const k of Object.keys(el)) {
              if (k === 'type' || k === 'children' || k === 'id') continue;
              if ((el as Record<string, unknown>)[k] !== undefined) return true;
            }
            return false;
          };
          const singleClosedPlainParagraph =
            !allInlineOrText &&
            nodes.length === 1 &&
            isElementNode(nodes[0]) &&
            (nodes[0].type === 'paragraph' || nodes[0].type === 'p') &&
            !activeSchema.isInline(nodes[0].type) &&
            !activeSchema.isVoid(nodes[0].type) &&
            nodes[0].children.length > 0 &&
            nodes[0].children.every(isInlineOrText) &&
            !hasConflictingBlockProps(nodes[0]) &&
            Boolean(
              curBlock &&
              isElementNode(curBlock) &&
              !isEmptyTextBlock &&
              curBlock.children.every(isInlineOrText)
            );

          if (
            allInlineOrText ||
            (singleOpenInlineBlock && !isEmptyParagraph) ||
            singleClosedPlainParagraph
          ) {
            if (proposing) {
              txHandle.authored?.propose?.();
            }
            const inlineNodes = allInlineOrText
              ? nodes
              : (nodes[0] as ElementNode).children;
            insertInlineSliceAtPoint(pt, inlineNodes, root);
            return true;
          }

          if (
            proposing &&
            nodes.length === 1 &&
            isElementNode(nodes[0]) &&
            nodes[0].type === 'paragraph' &&
            nodes[0].children.every((c) => isTextNode(c)) &&
            !isEmptyParagraph &&
            curBlock &&
            isElementNode(curBlock) &&
            curBlock.type === 'paragraph'
          ) {
            txHandle.authored?.propose?.();
            const inlineNodes = nodes[0].children.filter(
              (c) => isTextNode(c) && c.text.length > 0
            );
            if (inlineNodes.length > 0) {
              const leafIdx = pt.path.at(-1) ?? 0;
              const leaf = getNode(pt.path, root);
              let insertChildIdx = leafIdx;
              if (leaf && isTextNode(leaf)) {
                if (pt.offset > 0 && pt.offset < leaf.text.length) {
                  txHandle.splitLeaf(pt.path, pt.offset, root);
                  insertChildIdx = leafIdx + 1;
                } else if (
                  pt.offset >= leaf.text.length &&
                  leaf.text.length > 0
                ) {
                  insertChildIdx = leafIdx + 1;
                }
              }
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
              const endPt = findEdgeTextPoint(lastInsertedPath, true, root);
              if (endPt) setCollapsedSelection(endPt, root);
            }
            return true;
          }

          if (proposing) {
            txHandle.authored?.propose?.();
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
            if (
              typeof el.listStyleType === 'string' &&
              el.listStyleType.length > 0
            ) {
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
          const getListDepth = (el: ElementNode): number =>
            typeof el.indent === 'number' && el.indent >= 1
              ? Math.floor(el.indent)
              : 1;
          const rebaseListSliceNodes = (
            sliceNodes: readonly Descendant[],
            target: Descendant | null | undefined
          ): readonly Descendant[] => {
            const hasTopLevelList = sliceNodes.some(
              (n) => isElementNode(n) && getListKind(n) !== null
            );
            if (!hasTopLevelList) return sliceNodes;
            const targetEl =
              target && isElementNode(target) && getListKind(target) !== null
                ? target
                : null;
            const targetKind = targetEl ? getListKind(targetEl) : null;
            const landingDepth = targetEl ? getListDepth(targetEl) : 1;
            const depths = new WeakMap<ElementNode, number>();
            const ancestors: Array<{
              readonly landed: number;
              readonly source: number;
            }> = [];
            let firstListSourceId: string | null | undefined;
            for (const n of sliceNodes) {
              if (!isElementNode(n) || getListKind(n) === null) {
                ancestors.length = 0;
                continue;
              }
              if (firstListSourceId === undefined) {
                firstListSourceId =
                  typeof n.listId === 'string' && n.listId.length > 0
                    ? n.listId
                    : null;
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
              depths.set(n, landed);
              ancestors.push({ landed, source });
            }
            let joinedHeadSeen = false;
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
              if (!isElementNode(n)) return n;
              const kind = getListKind(n);
              if (kind === null) return n;
              const landed = depths.get(n);
              if (landed === undefined) return n;
              const sourceId =
                typeof n.listId === 'string' && n.listId.length > 0
                  ? n.listId
                  : null;
              const joinsTarget = Boolean(
                targetEl && sourceId === firstListSourceId
              );
              const isJoinedHead = joinsTarget && !joinedHeadSeen;
              if (joinsTarget) joinedHeadSeen = true;
              const next: Record<string, unknown> = { ...n, indent: landed };
              if (joinsTarget && targetEl) {
                if (
                  typeof targetEl.listId === 'string' &&
                  targetEl.listId.length > 0
                ) {
                  next.listId = targetEl.listId;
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
                if (isJoinedHead) {
                  if (targetEl.listRestart !== undefined) {
                    next.listRestart = targetEl.listRestart;
                  } else {
                    delete next.listRestart;
                  }
                  if (targetEl.listStart !== undefined) {
                    next.listStart = targetEl.listStart;
                  } else {
                    delete next.listStart;
                  }
                }
              } else {
                next.listId = getRemappedListId(sourceId ?? `__anon_${kind}`);
              }
              return next as unknown as ElementNode;
            });
          };
          const rebasedNodes = rebaseListSliceNodes(nodes, curBlock);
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
              typeof activeSchema.rootMax === 'number' &&
              getRootChildren(root).length + netDelta > activeSchema.rootMax
            ) {
              return true;
            }
            return false;
          };

          const rootPrefixLen =
            parentPath.length === 0 && (!root || root === 'main')
              ? (activeSchema.rootConstraint?.prefix.length ?? 0)
              : 0;
          const inRequiredPrefix =
            rootPrefixLen > 0 && blockIdx < rootPrefixLen;

          if (
            !inRequiredPrefix &&
            (isEmptyParagraph || (isEmptyTextBlock && startsWithNonTextBlock))
          ) {
            if (violatesRootConstraints(rebasedNodes.length - 1)) return false;
            txHandle.insertNodes(parentPath, blockIdx, rebasedNodes, root);
            txHandle.removeNodes(
              parentPath,
              blockIdx + rebasedNodes.length,
              1,
              root
            );
            const lastPath = [
              ...parentPath,
              blockIdx + rebasedNodes.length - 1,
            ];
            const endPt = txHandle.points.end(lastPath, root);
            if (endPt) {
              txHandle.setSelection({
                anchor: endPt,
                focus: endPt,
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            }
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
            rebasedNodes.length === 1 &&
            isMergeableTextBlock(curBlock) &&
            !isMergeableTextBlock(rebasedNodes[0])
          ) {
            const blockStart = txHandle.points.start(blockPath, root);
            const blockEnd = txHandle.points.end(blockPath, root);
            const atBlockStart = Boolean(
              blockStart &&
              pathCompare(pt.path, blockStart.path) === 0 &&
              pt.offset === blockStart.offset
            );
            const atBlockEnd = Boolean(
              blockEnd &&
              pathCompare(pt.path, blockEnd.path) === 0 &&
              pt.offset === blockEnd.offset
            );
            if (!atBlockStart && !atBlockEnd) {
              if (violatesRootConstraints(2)) return false;
              txHandle.splitNode(pt.path, pt.offset, undefined, root);
              txHandle.insertNodes(
                parentPath,
                blockIdx + 1,
                rebasedNodes,
                root
              );
              const endPt = txHandle.points.end(
                [...parentPath, blockIdx + 1],
                root
              );
              if (endPt) {
                txHandle.setSelection({
                  anchor: endPt,
                  focus: endPt,
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
              }
              return true;
            }
          }

          if (
            !inRequiredPrefix &&
            rebasedNodes.length > 1 &&
            isMergeableTextBlock(curBlock)
          ) {
            const blockStart = txHandle.points.start(blockPath, root);
            const blockEnd = txHandle.points.end(blockPath, root);
            const atBlockStart = Boolean(
              blockStart &&
              pathCompare(pt.path, blockStart.path) === 0 &&
              pt.offset === blockStart.offset
            );
            const atBlockEnd = Boolean(
              blockEnd &&
              pathCompare(pt.path, blockEnd.path) === 0 &&
              pt.offset === blockEnd.offset
            );
            const firstNode = rebasedNodes[0];
            const lastNode = rebasedNodes.at(-1);

            if (atBlockStart && isMergeableTextBlock(lastNode)) {
              const leading = rebasedNodes.slice(0, -1);
              if (violatesRootConstraints(leading.length)) return false;
              txHandle.insertNodes(parentPath, blockIdx, leading, root);
              const shiftedBlockPath = [
                ...parentPath,
                blockIdx + leading.length,
              ];
              const shiftedStart = txHandle.points.start(
                shiftedBlockPath,
                root
              );
              if (shiftedStart) {
                insertInlineSliceAtPoint(shiftedStart, lastNode.children, root);
              }
              return true;
            }

            if (atBlockEnd && isMergeableTextBlock(firstNode)) {
              const trailing = rebasedNodes.slice(1);
              if (violatesRootConstraints(trailing.length)) return false;
              insertInlineSliceAtPoint(pt, firstNode.children, root);
              txHandle.insertNodes(parentPath, blockIdx + 1, trailing, root);
              const lastPath = [...parentPath, blockIdx + trailing.length];
              const endPt = txHandle.points.end(lastPath, root);
              if (endPt) {
                txHandle.setSelection({
                  anchor: endPt,
                  focus: endPt,
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
              }
              return true;
            }

            if (
              !atBlockStart &&
              !atBlockEnd &&
              (isMergeableTextBlock(firstNode) ||
                isMergeableTextBlock(lastNode))
            ) {
              const mergeFirst = isMergeableTextBlock(firstNode);
              const mergeLast = isMergeableTextBlock(lastNode);
              const middle = rebasedNodes.slice(
                mergeFirst ? 1 : 0,
                mergeLast ? -1 : undefined
              );
              if (violatesRootConstraints(1 + middle.length)) return false;
              txHandle.splitNode(pt.path, pt.offset, undefined, root);
              let rightBlockIdx = blockIdx + 1;
              if (mergeFirst) {
                const leftEnd = txHandle.points.end(blockPath, root);
                if (leftEnd) {
                  insertInlineSliceAtPoint(leftEnd, firstNode.children, root);
                }
              }
              if (middle.length > 0) {
                txHandle.insertNodes(parentPath, rightBlockIdx, middle, root);
                rightBlockIdx += middle.length;
              }
              if (mergeLast) {
                const rightStart = txHandle.points.start(
                  [...parentPath, rightBlockIdx],
                  root
                );
                if (rightStart) {
                  insertInlineSliceAtPoint(rightStart, lastNode.children, root);
                }
              } else {
                const endPt = txHandle.points.end(
                  [...parentPath, rightBlockIdx - 1],
                  root
                );
                if (endPt) {
                  txHandle.setSelection({
                    anchor: endPt,
                    focus: endPt,
                    kind: 'text',
                    ...(root !== undefined ? { root } : {}),
                  });
                }
              }
              return true;
            }
          }

          if (violatesRootConstraints(rebasedNodes.length)) return false;
          const insertIdx = inRequiredPrefix
            ? Math.max(blockIdx + 1, rootPrefixLen)
            : blockIdx + 1;
          txHandle.insertNodes(parentPath, insertIdx, rebasedNodes, root);
          const lastPath = [...parentPath, insertIdx + rebasedNodes.length - 1];
          const endPt = txHandle.points.end(lastPath, root);
          if (endPt) {
            txHandle.setSelection({
              anchor: endPt,
              focus: endPt,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            });
          }
          return true;
        }

        if (proposing) {
          txHandle.authored?.propose?.();
        }

        if (targetSel?.kind === 'grid') {
          const rawGridPaths = (
            targetSel as { readonly paths?: readonly Path[] }
          ).paths;
          const gridCellPaths: readonly Path[] = (() => {
            if (Array.isArray(rawGridPaths) && rawGridPaths.length > 0) {
              const validPaths = rawGridPaths.filter(
                (p): p is Path =>
                  Array.isArray(p) && p.every((n) => typeof n === 'number')
              );
              if (validPaths.length > 0) return validPaths;
            }
            const minR = Math.min(
              targetSel.anchorCell[0],
              targetSel.focusCell[0]
            );
            const maxR = Math.max(
              targetSel.anchorCell[0],
              targetSel.focusCell[0]
            );
            const minC = Math.min(
              targetSel.anchorCell[1],
              targetSel.focusCell[1]
            );
            const maxC = Math.max(
              targetSel.anchorCell[1],
              targetSel.focusCell[1]
            );
            const derived: Path[] = [];
            for (let r = minR; r <= maxR; r += 1) {
              for (let c = minC; c <= maxC; c += 1) {
                derived.push([...targetSel.tablePath, r, c]);
              }
            }
            return derived;
          })();
          if (gridCellPaths.length > 0) {
            const isInlineOrText = (n: Descendant): boolean =>
              isTextNode(n) ||
              (isElementNode(n) && activeSchema.isInline(n.type));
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
            const seenCells = new Set<string>();
            const sortedCells = [...gridCellPaths].sort(pathCompare);
            for (const cellPath of sortedCells) {
              const key = cellPath.join(',');
              if (seenCells.has(key)) continue;
              seenCells.add(key);
              const cellNode = getNode(cellPath, selRoot);
              if (!cellNode || !isElementNode(cellNode)) continue;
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
          for (let i = deduped.length - 1; i >= 0; i -= 1) {
            const p = deduped[i];
            txHandle.removeNodes(p.slice(0, -1), p.at(-1) ?? 0, 1, selRoot);
          }
          txHandle.insertNodes(parentPath, insertIdx, nodes, selRoot);
          const lastInsertedPath = [
            ...parentPath,
            insertIdx + nodes.length - 1,
          ];
          const endPt = txHandle.points.end(lastInsertedPath, selRoot);
          if (endPt) {
            txHandle.setSelection({
              anchor: endPt,
              focus: endPt,
              kind: 'text',
              ...(selRoot !== undefined ? { root: selRoot } : {}),
            });
          }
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

      const isTableRow = (n: unknown): n is ElementNode =>
        isElementNode(n) &&
        (n.type === 'tr' || n.type === 'tableRow' || n.type === 'table-row');

      const getSpan = (
        cell: Readonly<Record<string, unknown>>,
        key: 'colSpan' | 'rowSpan'
      ): number => {
        const raw = cell[key];
        return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 1
          ? Math.min(1000, raw)
          : 1;
      };

      const inferTableTypes = (
        rows: readonly ElementNode[]
      ): {
        readonly cellType: string;
        readonly paraType: string;
        readonly rowType: string;
      } => {
        const rowType = rows[0]?.type ?? 'tr';
        let cellType = rowType === 'tableRow' ? 'tableCell' : 'td';
        let paraType = activeSchema.nodes.has('paragraph') ? 'paragraph' : 'p';
        for (const row of rows) {
          for (const ch of row.children) {
            if (!isElementNode(ch)) continue;
            if (
              ch.type === 'td' ||
              ch.type === 'tableCell' ||
              ch.type === 'table-cell'
            ) {
              cellType = ch.type;
              const inner = ch.children[0];
              if (inner && isElementNode(inner)) paraType = inner.type;
              return { cellType, paraType, rowType };
            }
            const inner = ch.children[0];
            if (inner && isElementNode(inner)) paraType = inner.type;
          }
        }
        return { cellType, paraType, rowType };
      };

      const buildGrid = (rows: readonly ElementNode[]) => {
        const height = rows.length;
        const occupied = new Map<string, PlacedCell>();
        const byRow: PlacedCell[][] = Array.from({ length: height }, () => []);
        let width = 0;
        for (let r = 0; r < height; r += 1) {
          const row = rows[r];
          let col = 0;
          for (let c = 0; c < row.children.length; c += 1) {
            const child = row.children[c];
            if (!isElementNode(child)) continue;
            while (occupied.has(`${r}:${col}`)) col += 1;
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
                const slot = `${rr}:${cc}`;
                if (!occupied.has(slot)) occupied.set(slot, placed);
              }
            }
            if (col + cs > width) width = col + cs;
            col += cs;
          }
        }
        return { byRow, height, occupied, width };
      };

      const resolveTableContext = (
        tablePathOrOpts?: Path | TableAxisOpts,
        explicitIndex?: number
      ): {
        readonly cellIdx: number | null;
        readonly containerNode: ElementNode;
        readonly containerPath: Path;
        readonly explicitIdx: number | undefined;
        readonly opts: TableAxisOpts | undefined;
        readonly rowChildIndices: readonly number[];
        readonly rowIdx: number | null;
        readonly rows: readonly ElementNode[];
        readonly selRoot: string | undefined;
      } | null => {
        const opts: TableAxisOpts | undefined =
          !Array.isArray(tablePathOrOpts) &&
          tablePathOrOpts &&
          typeof tablePathOrOpts === 'object'
            ? (tablePathOrOpts as TableAxisOpts)
            : undefined;
        const selRoot = normalizeRoot(opts?.root ?? getSelectionRoot(curSel));
        let candidatePath: Path | null = null;
        if (Array.isArray(tablePathOrOpts)) {
          candidatePath = tablePathOrOpts as Path;
        } else if (Array.isArray(opts?.at)) {
          candidatePath = opts.at;
        } else if (opts?.at && typeof opts.at === 'object') {
          if ('path' in opts.at && Array.isArray(opts.at.path)) {
            candidatePath = opts.at.path;
          } else if ('kind' in opts.at) {
            if (opts.at.kind === 'text') {
              candidatePath = opts.at.anchor.path;
            } else if (opts.at.kind === 'node' && opts.at.paths.length > 0) {
              candidatePath = opts.at.paths[0];
            } else if (opts.at.kind === 'grid') {
              candidatePath = opts.at.tablePath;
            }
          }
        } else if (curSel) {
          if (curSel.kind === 'text') candidatePath = curSel.anchor.path;
          else if (curSel.kind === 'node' && curSel.paths.length > 0) {
            candidatePath = curSel.paths[0];
          } else if (curSel.kind === 'grid') {
            candidatePath = curSel.tablePath;
          }
        }
        if (!candidatePath || candidatePath.length === 0) return null;

        let tablePath: Path | null = null;
        for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
          const prefix = candidatePath.slice(0, depth);
          const node = getNode(prefix, selRoot);
          if (node && isElementNode(node) && node.type === 'table') {
            tablePath = prefix;
            break;
          }
        }
        if (!tablePath) return null;

        let containerPath: Path = tablePath;
        const tableNode = getNode(tablePath, selRoot);
        if (!tableNode || !isElementNode(tableNode)) return null;
        let containerNode: ElementNode = tableNode;
        if (candidatePath.length > tablePath.length) {
          const maybeSectionIdx = candidatePath[tablePath.length];
          const maybeSection = tableNode.children[maybeSectionIdx];
          if (
            maybeSection &&
            isElementNode(maybeSection) &&
            (maybeSection.type === 'tbody' ||
              maybeSection.type === 'thead' ||
              maybeSection.type === 'tfoot')
          ) {
            containerPath = [...tablePath, maybeSectionIdx];
            containerNode = maybeSection;
          }
        }
        const rows: ElementNode[] = [];
        const rowChildIndices: number[] = [];
        for (let i = 0; i < containerNode.children.length; i += 1) {
          const child = containerNode.children[i];
          if (isTableRow(child)) {
            rows.push(child);
            rowChildIndices.push(i);
          }
        }
        if (rows.length === 0) return null;

        const rowDepth = containerPath.length;
        const rawRowChildIdx =
          candidatePath.length > rowDepth ? candidatePath[rowDepth] : null;
        const mappedRowIdx =
          rawRowChildIdx !== null
            ? rowChildIndices.indexOf(rawRowChildIdx)
            : -1;
        const rowIdx = mappedRowIdx >= 0 ? mappedRowIdx : null;
        const cellIdx =
          candidatePath.length > rowDepth + 1
            ? candidatePath[rowDepth + 1]
            : null;
        const explicitIdx =
          typeof explicitIndex === 'number'
            ? explicitIndex
            : typeof opts?.index === 'number'
              ? opts.index
              : undefined;

        return {
          cellIdx,
          containerNode,
          containerPath,
          explicitIdx,
          opts,
          rowChildIndices,
          rowIdx,
          rows,
          selRoot,
        };
      };

      const removeRow = (
        tablePathOrOpts?: Path | TableAxisOpts,
        explicitIndex?: number
      ): boolean => {
        const ctx = resolveTableContext(tablePathOrOpts, explicitIndex);
        if (!ctx) return false;
        const rowIndex = ctx.explicitIdx ?? ctx.rowIdx ?? 0;
        if (
          !Number.isSafeInteger(rowIndex) ||
          rowIndex < 0 ||
          ctx.rows.length <= 1 ||
          rowIndex >= ctx.rows.length
        ) {
          return false;
        }
        const grid = buildGrid(ctx.rows);
        const { cellType, paraType } = inferTableTypes(ctx.rows);

        for (let r = 0; r < rowIndex; r += 1) {
          for (const placed of grid.byRow[r]) {
            if (placed.rowSpan > 1 && r + placed.rowSpan > rowIndex) {
              const nextRs = placed.rowSpan - 1;
              txHandle.setNodeProps(
                [...ctx.containerPath, ctx.rowChildIndices[r], placed.c],
                { rowSpan: nextRs > 1 ? nextRs : undefined },
                ctx.selRoot
              );
            }
          }
        }

        if (rowIndex + 1 < ctx.rows.length) {
          const nextRowPlaced = grid.byRow[rowIndex + 1];
          const carryOvers = grid.byRow[rowIndex].filter(
            (p) => p.rowSpan > 1 && rowIndex + p.rowSpan > rowIndex + 1
          );
          let insertedOffset = 0;
          for (const carry of carryOvers) {
            const nextRs = carry.rowSpan - 1;
            const insertAt =
              nextRowPlaced.filter((p) => p.col < carry.col).length +
              insertedOffset;
            const clonedCarry = cloneValue(carry.cell) as Record<
              string,
              unknown
            >;
            if (nextRs > 1) {
              clonedCarry.rowSpan = nextRs;
            } else {
              delete clonedCarry.rowSpan;
            }
            if (carry.colSpan > 1) {
              clonedCarry.colSpan = carry.colSpan;
            }
            if (
              typeof clonedCarry.type !== 'string' ||
              clonedCarry.type.length === 0
            ) {
              clonedCarry.type = cellType;
            }
            if (
              !Array.isArray(clonedCarry.children) ||
              clonedCarry.children.length === 0
            ) {
              clonedCarry.children = [
                { children: [{ text: '' }], type: paraType },
              ];
            }
            const carryCell = clonedCarry as unknown as ElementNode;
            txHandle.insertNodes(
              [...ctx.containerPath, ctx.rowChildIndices[rowIndex + 1]],
              insertAt,
              [carryCell],
              ctx.selRoot
            );
            insertedOffset += 1;
          }
        }

        txHandle.removeNodes(
          ctx.containerPath,
          ctx.rowChildIndices[rowIndex],
          1,
          ctx.selRoot
        );
        return true;
      };

      const insertRow = (
        tablePathOrOpts?: Path | TableAxisOpts,
        explicitIndex?: number
      ): boolean => {
        const ctx = resolveTableContext(tablePathOrOpts, explicitIndex);
        if (!ctx) return false;
        const targetIndex =
          ctx.explicitIdx !== undefined
            ? ctx.explicitIdx
            : ctx.rowIdx !== null
              ? ctx.opts?.before
                ? ctx.rowIdx
                : ctx.rowIdx + 1
              : ctx.rows.length;
        if (!Number.isSafeInteger(targetIndex) || targetIndex < 0) return false;
        const clampedRow = Math.min(targetIndex, ctx.rows.length);
        const grid = buildGrid(ctx.rows);
        const { cellType, paraType, rowType } = inferTableTypes(ctx.rows);

        let spanningCols = 0;
        for (let r = 0; r < clampedRow; r += 1) {
          for (const placed of grid.byRow[r]) {
            if (placed.rowSpan > 1 && r + placed.rowSpan > clampedRow) {
              spanningCols += placed.colSpan;
              txHandle.setNodeProps(
                [...ctx.containerPath, ctx.rowChildIndices[r], placed.c],
                { rowSpan: placed.rowSpan + 1 },
                ctx.selRoot
              );
            }
          }
        }
        const colsToCreate = Math.max(1, grid.width - spanningCols);
        const newRow: ElementNode = {
          children: Array.from({ length: colsToCreate }, () => ({
            children: [{ children: [{ text: '' }], type: paraType }],
            type: cellType,
          })),
          type: rowType,
        };
        const insertChildIdx =
          clampedRow < ctx.rowChildIndices.length
            ? ctx.rowChildIndices[clampedRow]
            : (ctx.rowChildIndices.at(-1) ?? -1) + 1;
        txHandle.insertNodes(
          ctx.containerPath,
          insertChildIdx,
          [newRow],
          ctx.selRoot
        );
        return true;
      };

      const resolveColIndex = (
        ctx: NonNullable<ReturnType<typeof resolveTableContext>>,
        grid: ReturnType<typeof buildGrid>,
        mode: 'delete' | 'insert'
      ): number => {
        if (ctx.explicitIdx !== undefined) return ctx.explicitIdx;
        if (ctx.rowIdx !== null && ctx.cellIdx !== null) {
          const hit = grid.byRow[ctx.rowIdx]?.find((p) => p.c === ctx.cellIdx);
          if (hit) {
            return mode === 'insert'
              ? ctx.opts?.before
                ? hit.col
                : hit.col + hit.colSpan
              : hit.col;
          }
        }
        return mode === 'insert' ? grid.width : 0;
      };

      const removeColumn = (
        tablePathOrOpts?: Path | TableAxisOpts,
        explicitIndex?: number
      ): boolean => {
        const ctx = resolveTableContext(tablePathOrOpts, explicitIndex);
        if (!ctx) return false;
        const grid = buildGrid(ctx.rows);
        const colIndex = resolveColIndex(ctx, grid, 'delete');
        if (
          !Number.isSafeInteger(colIndex) ||
          colIndex < 0 ||
          grid.width <= 1 ||
          colIndex >= grid.width
        ) {
          return false;
        }
        for (let r = 0; r < ctx.rows.length; r += 1) {
          const hit = grid.occupied.get(`${r}:${colIndex}`);
          if (!hit || hit.r !== r) continue;
          const rowPath: Path = [...ctx.containerPath, ctx.rowChildIndices[r]];
          if (hit.colSpan > 1) {
            const nextCs = hit.colSpan - 1;
            txHandle.setNodeProps(
              [...rowPath, hit.c],
              { colSpan: nextCs > 1 ? nextCs : undefined },
              ctx.selRoot
            );
          } else if (grid.width > 1) {
            txHandle.removeNodes(rowPath, hit.c, 1, ctx.selRoot);
          }
        }
        return true;
      };

      const insertColumn = (
        tablePathOrOpts?: Path | TableAxisOpts,
        explicitIndex?: number
      ): boolean => {
        const ctx = resolveTableContext(tablePathOrOpts, explicitIndex);
        if (!ctx) return false;
        const grid = buildGrid(ctx.rows);
        const rawCol = resolveColIndex(ctx, grid, 'insert');
        if (!Number.isSafeInteger(rawCol) || rawCol < 0) return false;
        const colIndex = Math.min(rawCol, grid.width);
        const { cellType, paraType } = inferTableTypes(ctx.rows);

        for (let r = 0; r < ctx.rows.length; r += 1) {
          const rowPath: Path = [...ctx.containerPath, ctx.rowChildIndices[r]];
          const occupant =
            colIndex > 0 && colIndex < grid.width
              ? grid.occupied.get(`${r}:${colIndex}`)
              : undefined;
          if (
            occupant &&
            occupant.col < colIndex &&
            occupant.col + occupant.colSpan > colIndex
          ) {
            if (occupant.r === r) {
              txHandle.setNodeProps(
                [...rowPath, occupant.c],
                { colSpan: occupant.colSpan + 1 },
                ctx.selRoot
              );
            }
            continue;
          }
          const insertIdx = grid.byRow[r].filter(
            (p) => p.col < colIndex
          ).length;
          txHandle.insertNodes(
            rowPath,
            insertIdx,
            [
              {
                children: [{ children: [{ text: '' }], type: paraType }],
                type: cellType,
              },
            ],
            ctx.selRoot
          );
        }
        return true;
      };

      return {
        deleteColumn: removeColumn,
        deleteRow: removeRow,
        insertColumn,
        insertRow,
        removeColumn,
        removeRow,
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
          txDelete.deleteTextFromHandle(pathOrOpts, offset, length, root);
          return;
        }
        const opts =
          pathOrOpts && typeof pathOrOpts === 'object'
            ? (pathOrOpts as Record<string, unknown>)
            : undefined;
        const rawOptRoot =
          typeof opts?.root === 'string' ? opts.root : undefined;
        const deleteOptRoot = normalizeRoot(rawOptRoot);
        const rawAt = opts?.at;
        if (isRangeLike(rawAt) && isRangeExpanded(rawAt.anchor, rawAt.focus)) {
          const resolved = resolveRangeRoot(rawAt, rawOptRoot);
          if (resolved === INVALID_ROOT) return;
          const wasWholeRoot = coversWholeRoot(
            rawAt.anchor,
            rawAt.focus,
            resolved
          );
          const stepsBefore = recordedSteps.length;
          txDelete.deleteTextFromHandle(pathOrOpts, offset, length, root);
          if (wasWholeRoot && recordedSteps.length > stepsBefore) {
            resetWholeRootBlock(resolved);
          }
          return;
        }
        if (rawAt === undefined && curSel?.kind === 'text') {
          const curSelRoot = normalizeRoot(curSel.root);
          if (rawOptRoot !== undefined && deleteOptRoot !== curSelRoot) {
            return;
          }
          const selRoot = curSelRoot;
          if (isRangeExpanded(curSel.anchor, curSel.focus)) {
            const prevAnchor = curSel.anchor;
            const prevFocus = curSel.focus;
            const wasWholeRoot = coversWholeRoot(
              prevAnchor,
              prevFocus,
              selRoot
            );
            const stepsBefore = recordedSteps.length;
            txDelete.deleteTextFromHandle(pathOrOpts, offset, length, root);
            if (recordedSteps.length === stepsBefore) return;
            if (curSel?.kind === 'text') {
              const adjusted = moveExpandedInlineEdgeDeleteOutside(
                prevAnchor,
                prevFocus,
                curSel.anchor,
                selRoot
              );
              if (
                pathCompare(adjusted.path, curSel.anchor.path) !== 0 ||
                adjusted.offset !== curSel.anchor.offset
              ) {
                setCollapsedSelection(adjusted, selRoot);
              }
            }
            if (wasWholeRoot) {
              resetWholeRootBlock(selRoot);
            }
            return;
          }
          const unit = typeof opts?.unit === 'string' ? opts.unit : 'character';
          const rawDist = opts?.distance;
          const distance =
            typeof rawDist === 'number' &&
            Number.isFinite(rawDist) &&
            rawDist >= 1
              ? Math.floor(rawDist)
              : 1;
          if (unit === 'character' && distance === 1) {
            const emptyInlinePath = getEmptyEditableInlinePathAtPoint(
              curSel.anchor,
              selRoot
            );
            if (emptyInlinePath) {
              const nextPt = removeEmptyEditableInlineAt(
                emptyInlinePath,
                selRoot
              );
              if (nextPt) setCollapsedSelection(nextPt, selRoot);
              return;
            }
          }
        }
        txDelete.deleteTextFromHandle(pathOrOpts, offset, length, root);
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
        if (Array.isArray(at)) {
          if (at.length === 0) {
            return getRootChildren(root).map(collectNodeText).join('\n');
          }
          const n = getNode(at, root);
          return n ? collectNodeText(n) : '';
        }
        if (isRangeLike(at)) {
          const rangeRoot = normalizeRoot(
            root ??
              (typeof at.root === 'string'
                ? at.root
                : typeof (at.anchor as { readonly root?: unknown }).root ===
                    'string'
                  ? (at.anchor as { readonly root: string }).root
                  : undefined)
          );
          const [start, end] = orderRangePoints(at.anchor, at.focus);
          if (pathCompare(start.path, end.path) === 0) {
            const leaf = getNode(start.path, rangeRoot);
            return leaf && isTextNode(leaf)
              ? leaf.text.slice(start.offset, end.offset)
              : '';
          }
          let out = '';
          for (const [n, p] of txHandle.nodes.entries({ root: rangeRoot })) {
            if (!isTextNode(n)) continue;
            const cmpS = pathCompare(p, start.path);
            const cmpE = pathCompare(p, end.path);
            if (cmpS < 0 || cmpE > 0) continue;
            const sOff = cmpS === 0 ? start.offset : 0;
            const eOff = cmpE === 0 ? end.offset : n.text.length;
            out += n.text.slice(sOff, eOff);
          }
          return out;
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

        let found: {
          readonly node: Descendant;
          readonly path: Path;
          readonly root?: string;
        } | null = null;
        if (explicitRoot === 'main') {
          for (const [n, p] of txHandle.nodes.entries()) {
            if (matchesNode(n)) {
              found = { node: n, path: p };
              break;
            }
          }
        } else {
          found = findNodeAcrossRoots(
            (n) => matchesNode(n),
            explicitRoot !== undefined ? normalizeRoot(explicitRoot) : undefined
          );
        }
        if (!found) return null;
        const key = (
          params.getNodeKey
            ? params.getNodeKey(found.node)
            : isElementNode(found.node) && typeof found.node.id === 'string'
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
      replace: (next: DocumentValue | readonly Descendant[]) => {
        assertOpen();
        valueReplaced = true;
        const nextDoc = Array.isArray(next) ? null : (next as DocumentValue);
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
        if (!nextDoc) return;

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
        for (const col of new Set([
          ...Object.keys(prevRecs),
          ...Object.keys(nextRecs),
        ])) {
          diffRecordMaps(
            Object.hasOwn(prevRecs, col) ? prevRecs[col] : undefined,
            Object.hasOwn(nextRecs, col) ? nextRecs[col] : undefined,
            (id) => deleteRecord(col, id),
            (id, val) => setRecord(col, id, val)
          );
        }
        const rawMeta = (nextDoc as { metadata?: unknown }).metadata;
        const metaPatch: Record<string, unknown> = {};
        diffRecordMaps(
          curValue.meta ?? EMPTY_META,
          {
            ...(rawMeta && typeof rawMeta === 'object' ? rawMeta : {}),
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
        if (
          'selection' in nextDoc &&
          (nextDoc as { readonly selection?: Selection | null }).selection !==
            undefined
        ) {
          txHandle.setSelection(
            (nextDoc as { readonly selection: Selection | null }).selection
          );
        }
      },
    }),
    view: {},
  };

  const txDelete = createTxDeleteHelpers(
    txHandle,
    resolveRangeRoot,
    setCollapsedSelection
  );

  const txProxy = new Proxy(
    txHandle as unknown as Record<PropertyKey, unknown>,
    {
      get(target, prop, receiver) {
        if (prop in target) {
          return Reflect.get(target, prop, receiver);
        }
        if (typeof prop === 'string' && prop !== 'then' && prop !== 'toJSON') {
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
    getTags: () => (txTags ? Array.from(txTags) : EMPTY_TX_TAGS),
    hasFieldChanges: () => (stagedFields ? stagedFields.size > 0 : false),
    isRepairRequested: () => repairRequested,
    isValueReplace: () => valueReplaced,
    repairEmptyElements,
    repairInlineBoundaries,
    repairRootPrefix,
    seal: () => {
      sealed = true;
    },
    txHandle: txProxy,
  };
}
