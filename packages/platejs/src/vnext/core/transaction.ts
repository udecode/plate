import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
  sameValue,
} from './clone';
import type { PluginHandleAccess } from './plugins';
import { countWork } from './ports';
import { compileSchema, type CompiledSchema } from './schema';
import {
  applyStep,
  getNodeAtDoc,
  mapSelection,
  type StepNodeObserver,
} from './steps';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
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
const DEFAULT_INLINE_TYPES = new Set([
  'a',
  'comment',
  'date',
  'inline_equation',
  'link',
  'mention',
  'span',
]);
const DEFAULT_VOID_TYPES = new Set(['hr', 'image', 'img']);
const TABLE_BOUNDARY_TYPES = new Set([
  'table',
  'table-cell',
  'table-header',
  'table-row',
  'tableCell',
  'tableHeader',
  'tableRow',
  'td',
  'th',
  'tr',
]);
let splitPersistedIdCounter = 0;

function allocateSplitId(prevId: string): string {
  splitPersistedIdCounter += 1;
  const nonce =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prevId}_s${nonce}_${splitPersistedIdCounter}`;
}

function normalizeSelectionInput(
  selection: Selection | null
): Selection | null {
  if (!selection) return null;
  const cloned = cloneValue(selection) as unknown as Record<string, unknown>;
  if (
    typeof cloned.kind !== 'string' &&
    cloned.anchor &&
    cloned.focus &&
    (cloned.type === undefined || cloned.type === 'text')
  ) {
    delete cloned.type;
    cloned.kind = 'text';
  }
  return cloned as unknown as Selection;
}

type ResolveTxHandle<T> = T extends { readonly base: infer B } ? B : T;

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

interface TxNodesHelper {
  readonly above: {
    <P extends { readonly key: string }>(options: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (options?: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly [key: string]: unknown;
    }): readonly [ElementNode, Path] | undefined;
  };
  readonly block: (options?: {
    readonly at?: NodeLocation;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (options?: {
    readonly at?: NodeLocation;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => Array<readonly [ElementNode, Path]>;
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
    <T extends Descendant>(options: {
      readonly at?: NodeLocation;
      readonly match: (node: Descendant, path: Path) => node is T;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(options: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [ExtractTxPluginNode<P>, Path]>;
    (options?: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [any, Path]>;
  };
  readonly get: {
    <P extends { readonly key: string }>(
      at:
        | Path
        | Point
        | Selection
        | import('./types').NodeKey
        | Descendant
        | string
        | undefined,
      opts: { readonly type: P; readonly [key: string]: unknown }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (
      at?:
        | Path
        | Point
        | Selection
        | import('./types').NodeKey
        | Descendant
        | string,
      opts?: string | Record<string, unknown>
    ): readonly [Descendant, Path] | undefined;
  };
  readonly insert: (...args: any[]) => any;
  readonly move: (...args: any[]) => any;
  readonly remove: (...args: any[]) => any;
  readonly replace: (...args: any[]) => any;
  readonly replaceChildren: (...args: any[]) => any;
  readonly set: (...args: any[]) => any;
  readonly some: (options?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => boolean;
  readonly split: (...args: any[]) => any;
  readonly toArray: (
    options?: Record<string, unknown>
  ) => Array<readonly [Descendant, Path]>;
  readonly unset: (...args: any[]) => any;
  readonly unwrap: (...args: any[]) => any;
  readonly wrap: (...args: any[]) => any;
}

/** Mutable step-recording handle passed to editor.tx callbacks. */
export interface Transaction {
  readonly anchor: any;
  readonly authored: any;
  readonly blocks: any;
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
  readonly getField: <T>(field: { readonly initial: () => T }) => T;
  readonly getValue: () => DocumentValue;
  readonly history: any;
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
  readonly plugin: <THandle extends { readonly key: string }>(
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
    readonly select: (...args: any[]) => any;
    readonly set: (...args: any[]) => any;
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
  readonly unique: any;
  readonly value: (() => DocumentValue) & {
    readonly get: () => DocumentValue;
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

export interface TransactionRunnerState {
  readonly applyStagedFields: () => void;
  readonly getCurSel: () => Selection | null;
  readonly getCurStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly getCurValue: () => DocumentValue;
  readonly getHistoryFlags: () => {
    readonly merge?: boolean;
    readonly save?: boolean;
  };
  readonly getSteps: () => readonly Step[];
  readonly getTags: () => readonly string[];
  readonly hasFieldChanges: () => boolean;
  readonly seal: () => void;
  readonly txHandle: Transaction;
}

export function createTransactionHandle(params: {
  readonly beforeSel: Selection | null;
  readonly beforeStoredMarks: Readonly<Record<string, unknown>> | null;
  readonly beforeValue: DocumentValue;
  readonly getNodeKey?: (node: object) => import('./types').NodeKey;
  readonly onReplaceNode: StepNodeObserver;
  readonly projectForRead?: (value: DocumentValue) => DocumentValue;
  readonly resolvePlugin?: (handle: { readonly key: string }) => unknown;
  readonly schema?: CompiledSchema;
  readonly stateFields?: Map<object, unknown>;
}): TransactionRunnerState {
  let curValue = params.beforeValue;
  let curSel = params.beforeSel;
  let curStoredMarks = params.beforeStoredMarks;
  const recordedSteps: Step[] = [];
  const stagedFields = new Map<object, unknown>();
  const txTags = new Set<string>();
  let saveFlag: boolean | undefined;
  let mergeFlag: boolean | undefined;
  let sealed = false;
  const activeSchema = params.schema ?? DEFAULT_TX_SCHEMA;

  const assertOpen = () => {
    if (sealed) {
      throw new Error('Transaction handle cannot be used after commit');
    }
  };

  const getNode = (path: Path, root?: string): Descendant | null =>
    getNodeAtDoc(curValue, path, root === 'main' ? undefined : root);

  const getRootChildren = (root?: string): readonly Descendant[] => {
    if (root === undefined || root === 'main') return curValue.children;
    return isSafeObjectKey(root) &&
      curValue.roots &&
      Object.hasOwn(curValue.roots, root)
      ? curValue.roots[root]
      : [];
  };

  const findFirstTextPointInNode = (
    node: Descendant,
    path: Path,
    root?: string
  ): Point | null => {
    if (isTextNode(node)) {
      return { offset: 0, path, ...(root ? { root } : {}) };
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const pt = findFirstTextPointInNode(node.children[i], [...path, i], root);
      if (pt) return pt;
    }
    return null;
  };

  const findLastTextPointInNode = (
    node: Descendant,
    path: Path,
    root?: string
  ): Point | null => {
    if (isTextNode(node)) {
      return { offset: node.text.length, path, ...(root ? { root } : {}) };
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const pt = findLastTextPointInNode(node.children[i], [...path, i], root);
      if (pt) return pt;
    }
    return null;
  };

  const findFirstTextPoint = (
    targetPath: Path,
    root?: string
  ): Point | null => {
    if (targetPath.length === 0) {
      const list = getRootChildren(root);
      for (let i = 0; i < list.length; i += 1) {
        const pt = findFirstTextPointInNode(list[i], [i], root);
        if (pt) return pt;
      }
      return null;
    }
    const target = getNode(targetPath, root);
    return target ? findFirstTextPointInNode(target, targetPath, root) : null;
  };

  const pushStep = (step: Step) => {
    assertOpen();
    if (step.kind === 'setSelection') {
      curSel = step.next;
    } else {
      curValue = applyStep(curValue, step, params.onReplaceNode);
      curSel = mapSelection(curSel, step);
    }
    recordedSteps.push(step);
    countWork('tx.step');
  };

  const resolveActiveTextPoint = (
    at?: Path | Point | Selection | null,
    root?: string
  ): {
    readonly offset: number;
    readonly path: Path;
    readonly root?: string;
  } | null => {
    if (at && typeof at === 'object' && !Array.isArray(at)) {
      if ('anchor' in at && 'focus' in at && at.anchor) {
        return {
          offset: at.anchor.offset,
          path: at.anchor.path,
          root: root ?? at.root,
        };
      }
      if ('path' in at && 'offset' in at) {
        return {
          offset: at.offset,
          path: at.path,
          root: root ?? at.root,
        };
      }
    }
    if (Array.isArray(at)) {
      const target = getNode(at, root);
      if (target && isTextNode(target)) {
        return { offset: target.text.length, path: at, root };
      }
      if (target && isElementNode(target)) {
        const pt = findLastTextPointInNode(target, at, root);
        if (pt) return { offset: pt.offset, path: pt.path, root };
      }
    }
    if (
      curSel?.kind === 'text' &&
      (root === undefined || root === curSel.root)
    ) {
      const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
      const start =
        cmp < 0 || (cmp === 0 && curSel.anchor.offset <= curSel.focus.offset)
          ? curSel.anchor
          : curSel.focus;
      return {
        offset: start.offset,
        path: start.path,
        root: root ?? curSel.root,
      };
    }
    const lastPt = findLastTextPoint([], root);
    if (lastPt) {
      return { offset: lastPt.offset, path: lastPt.path, root };
    }
    return null;
  };

  const findLastTextPoint = (targetPath: Path, root?: string): Point | null => {
    if (targetPath.length === 0) {
      const list = getRootChildren(root);
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const pt = findLastTextPointInNode(list[i], [i], root);
        if (pt) return pt;
      }
      return null;
    }
    const target = getNode(targetPath, root);
    return target ? findLastTextPointInNode(target, targetPath, root) : null;
  };

  const findAdjacentTextLeaf = (
    path: Path,
    direction: 'next' | 'prev',
    root?: string
  ): { readonly leaf: TextNode; readonly path: Path } | null => {
    let prevFound: { readonly leaf: TextNode; readonly path: Path } | null =
      null;
    let returnNext = false;
    for (const [n, p] of txHandle.nodes.entries(
      root !== undefined ? { root } : undefined
    )) {
      if (!isTextNode(n)) continue;
      if (returnNext) return { leaf: n, path: p };
      if (pathEquals(p, path)) {
        if (direction === 'prev') return prevFound;
        returnNext = true;
      } else {
        prevFound = { leaf: n, path: p };
      }
    }
    return null;
  };

  const hasSameLeafMarks = (a: Descendant, b: Descendant): boolean => {
    if (!isTextNode(a) || !isTextNode(b)) return false;
    const aKeys = Object.keys(a)
      .filter((k) => k !== 'text' && a[k] !== undefined)
      .sort();
    const bKeys = Object.keys(b)
      .filter((k) => k !== 'text' && b[k] !== undefined)
      .sort();
    return (
      aKeys.length === bKeys.length &&
      aKeys.every((k, idx) => k === bKeys[idx] && Object.is(a[k], b[k]))
    );
  };

  const isInlineElementAt = (path: Path, root?: string): boolean => {
    if (path.length < 2) return false;
    const node = getNode(path, root);
    if (!node || !isElementNode(node)) return false;
    if (activeSchema.isInline(node.type)) return true;
    const parent = getNode(path.slice(0, -1), root);
    if (parent && isElementNode(parent) && parent.children.some(isTextNode)) {
      return true;
    }
    return DEFAULT_INLINE_TYPES.has(node.type);
  };

  const findTextBlockPath = (leafPath: Path, root?: string): Path => {
    let cur = leafPath.slice(0, -1);
    while (cur.length >= 2 && isInlineElementAt(cur, root)) {
      cur = cur.slice(0, -1);
    }
    return cur;
  };

  const isVoidElement = (node: Descendant | null | undefined): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      (activeSchema.isVoid(node.type) || DEFAULT_VOID_TYPES.has(node.type))
    );

  const hasVoidAncestor = (path: Path, root?: string): boolean => {
    for (let len = 1; len <= path.length; len += 1) {
      if (isVoidElement(getNode(path.slice(0, len), root))) return true;
    }
    return false;
  };

  const hasVoidBetween = (pathA: Path, pathB: Path, root?: string): boolean => {
    let commonLen = 0;
    const minLen = Math.min(pathA.length, pathB.length);
    while (commonLen < minLen && pathA[commonLen] === pathB[commonLen]) {
      commonLen += 1;
    }
    if (commonLen >= minLen) return false;
    const parentPath = pathA.slice(0, commonLen);
    const lo = Math.min(pathA[commonLen], pathB[commonLen]);
    const hi = Math.max(pathA[commonLen], pathB[commonLen]);
    for (let idx = lo + 1; idx < hi; idx += 1) {
      if (isVoidElement(getNode([...parentPath, idx], root))) return true;
    }
    return false;
  };

  const findTableBoundaryPath = (path: Path, root?: string): Path | null => {
    for (let len = path.length; len >= 1; len -= 1) {
      const p = path.slice(0, len);
      const n = getNode(p, root);
      if (n && isElementNode(n) && TABLE_BOUNDARY_TYPES.has(n.type)) {
        return p;
      }
    }
    return null;
  };

  const crossesTableBoundary = (
    pathA: Path,
    pathB: Path,
    root?: string
  ): boolean => {
    const a = findTableBoundaryPath(pathA, root);
    const b = findTableBoundaryPath(pathB, root);
    if (a === null && b === null) return false;
    if (a === null || b === null) return true;
    return !pathEquals(a, b);
  };

  const isEmptyInlineElement = (node: Descendant): boolean => {
    if (!isElementNode(node)) return false;
    if (activeSchema.isVoid(node.type) || DEFAULT_VOID_TYPES.has(node.type)) {
      return false;
    }
    for (const ch of node.children) {
      if (isTextNode(ch)) {
        if (ch.text.length > 0) return false;
      } else if (!isEmptyInlineElement(ch)) {
        return false;
      }
    }
    return true;
  };

  const pruneEmptyAncestors = (
    startPath: Path,
    stopLen: number,
    root?: string
  ): void => {
    let cur = startPath;
    while (cur.length > stopLen) {
      const node = getNode(cur, root);
      if (
        node &&
        isElementNode(node) &&
        node.children.length === 0 &&
        !TABLE_BOUNDARY_TYPES.has(node.type)
      ) {
        txHandle.removeNodes(cur.slice(0, -1), cur.at(-1) ?? 0, 1, root);
        cur = cur.slice(0, -1);
      } else {
        break;
      }
    }
  };

  const deleteExpandedTextRange = (
    anchor: Point,
    focus: Point,
    root?: string
  ): Point => {
    const cmp = pathCompare(anchor.path, focus.path);
    const start =
      cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset) ? anchor : focus;
    const end = start === anchor ? focus : anchor;

    if (cmp === 0) {
      if (end.offset > start.offset) {
        txHandle.deleteText(
          start.path,
          start.offset,
          end.offset - start.offset,
          root
        );
      }
      return { offset: start.offset, path: start.path };
    }

    const startBlockPath = findTextBlockPath(start.path, root);
    const endBlockPath = findTextBlockPath(end.path, root);
    const sameBlock = pathEquals(startBlockPath, endBlockPath);
    const crossesTable =
      !sameBlock && crossesTableBoundary(startBlockPath, endBlockPath, root);

    let commonLen = 0;
    const minLen = Math.min(start.path.length, end.path.length);
    while (
      commonLen < minLen &&
      start.path[commonLen] === end.path[commonLen]
    ) {
      commonLen += 1;
    }

    // 1. Trim end leaf from 0..end.offset and strip preceding siblings up to commonAncestor + 1
    const endLeaf = getNode(end.path, root);
    if (endLeaf && isTextNode(endLeaf) && end.offset > 0) {
      const delLen = Math.min(end.offset, endLeaf.text.length);
      if (delLen > 0) {
        txHandle.deleteText(end.path, 0, delLen, root);
      }
    }
    const endStripStop = crossesTable
      ? Math.max(commonLen, endBlockPath.length - 1)
      : commonLen;
    for (let depth = end.path.length - 1; depth > endStripStop; depth -= 1) {
      const childIdx = end.path[depth];
      if (childIdx > 0) {
        txHandle.removeNodes(end.path.slice(0, depth), 0, childIdx, root);
      }
    }

    // 2. Remove middle siblings strictly between start and end under commonAncestor
    const commonAncestor = start.path.slice(0, commonLen);
    const sChild = start.path[commonLen];
    const eChild = end.path[commonLen];
    if (!crossesTable && eChild - sChild > 1) {
      txHandle.removeNodes(
        commonAncestor,
        sChild + 1,
        eChild - sChild - 1,
        root
      );
    }

    // 3. Trim start leaf from start.offset..end and strip following siblings up to commonAncestor + 1
    const startLeaf = getNode(start.path, root);
    if (
      startLeaf &&
      isTextNode(startLeaf) &&
      startLeaf.text.length > start.offset
    ) {
      txHandle.deleteText(
        start.path,
        start.offset,
        startLeaf.text.length - start.offset,
        root
      );
    }
    const startStripStop = crossesTable
      ? Math.max(commonLen, startBlockPath.length - 1)
      : commonLen;
    for (
      let depth = start.path.length - 1;
      depth > startStripStop;
      depth -= 1
    ) {
      const parentPath = start.path.slice(0, depth);
      const parentNode = getNode(parentPath, root);
      if (parentNode && isElementNode(parentNode)) {
        const afterStart = start.path[depth] + 1;
        const trailingCount = parentNode.children.length - afterStart;
        if (trailingCount > 0) {
          txHandle.removeNodes(parentPath, afterStart, trailingCount, root);
        }
      }
    }

    let resultPath: Path = start.path;
    let resultOffset = start.offset;

    const pruneEmptyStartInline = () => {
      while (resultPath.length > startBlockPath.length + 1) {
        const inlinePath = resultPath.slice(0, -1);
        const inlineNode = getNode(inlinePath, root);
        if (!inlineNode || !isEmptyInlineElement(inlineNode)) break;
        const parentPath = inlinePath.slice(0, -1);
        const idx = inlinePath.at(-1) ?? 0;
        txHandle.removeNodes(parentPath, idx, 1, root);
        const parentNode = getNode(parentPath, root);
        if (parentNode && isElementNode(parentNode)) {
          if (idx > 0 && isTextNode(parentNode.children[idx - 1])) {
            const prevText = parentNode.children[idx - 1] as TextNode;
            resultPath = [...parentPath, idx - 1];
            resultOffset = prevText.text.length;
            return;
          }
          if (idx < parentNode.children.length) {
            const nextPt = findFirstTextPointInNode(
              parentNode.children[idx],
              [...parentPath, idx],
              root
            );
            if (nextPt) {
              resultPath = nextPt.path;
              resultOffset = 0;
              return;
            }
          }
          if (
            parentNode.children.length === 0 &&
            pathEquals(parentPath, startBlockPath)
          ) {
            txHandle.insertNodes(parentPath, 0, [{ text: '' }], root);
            resultPath = [...parentPath, 0];
            resultOffset = 0;
            return;
          }
        }
        resultPath = parentPath;
        resultOffset = 0;
      }
    };

    if (sameBlock) {
      // 4a. Same text-block: prune emptied inline elements/leaves and merge adjacent matching text leaves
      const rightPath = [...commonAncestor, sChild + 1];
      const rightNode = getNode(rightPath, root);
      if (
        rightNode &&
        ((isTextNode(rightNode) && rightNode.text.length === 0) ||
          isEmptyInlineElement(rightNode))
      ) {
        txHandle.removeNodes(commonAncestor, sChild + 1, 1, root);
      }
      pruneEmptyStartInline();
      if (
        resultPath.length === commonAncestor.length + 1 &&
        pathEquals(resultPath.slice(0, -1), commonAncestor)
      ) {
        const idx = resultPath.at(-1) ?? 0;
        const parent = getNode(commonAncestor, root);
        if (
          parent &&
          isElementNode(parent) &&
          idx + 1 < parent.children.length
        ) {
          const cur = parent.children[idx];
          const next = parent.children[idx + 1];
          if (isTextNode(cur) && isTextNode(next)) {
            if (next.text.length === 0) {
              txHandle.removeNodes(commonAncestor, idx + 1, 1, root);
            } else if (hasSameLeafMarks(cur, next)) {
              txHandle.joinNodes([...commonAncestor, idx + 1], root);
            }
          }
        }
      }
      return { offset: resultOffset, path: resultPath };
    }

    // 4b. Cross-block delete: merge inline children between lowest enclosing text-blocks
    pruneEmptyStartInline();
    if (crossesTable) {
      return { offset: resultOffset, path: resultPath };
    }

    const survivingEndBlockPath: Path = [
      ...commonAncestor,
      sChild + 1,
      ...new Array<number>(
        Math.max(0, endBlockPath.length - commonLen - 1)
      ).fill(0),
    ];
    const survivingEndBlock = getNode(survivingEndBlockPath, root);
    if (
      survivingEndBlock &&
      isElementNode(survivingEndBlock) &&
      survivingEndBlock.children.length > 0 &&
      isEmptyInlineElement(survivingEndBlock.children[0])
    ) {
      txHandle.removeNodes(survivingEndBlockPath, 0, 1, root);
    }

    const startBlock = getNode(startBlockPath, root);
    const endBlockAfter = getNode(survivingEndBlockPath, root);
    if (
      startBlock &&
      endBlockAfter &&
      isElementNode(startBlock) &&
      isElementNode(endBlockAfter) &&
      !hasVoidAncestor(startBlockPath, root) &&
      !hasVoidAncestor(survivingEndBlockPath, root) &&
      activeSchema.canPlace(endBlockAfter.children, {
        parentType: startBlock.type,
      })
    ) {
      const endInlineChildren = endBlockAfter.children;
      const isTrivialEmptyEnd =
        endInlineChildren.length === 0 ||
        (endInlineChildren.length === 1 &&
          isTextNode(endInlineChildren[0]) &&
          endInlineChildren[0].text.length === 0 &&
          Object.keys(endInlineChildren[0]).length === 1);
      const insertIdx = startBlock.children.length;
      if (!isTrivialEmptyEnd) {
        txHandle.insertNodes(
          startBlockPath,
          insertIdx,
          cloneValue(endInlineChildren),
          root
        );
        if (insertIdx > 0) {
          const mergedStart = getNode(startBlockPath, root);
          if (mergedStart && isElementNode(mergedStart)) {
            const leftLeaf = mergedStart.children[insertIdx - 1];
            const rightLeaf = mergedStart.children[insertIdx];
            if (
              leftLeaf &&
              rightLeaf &&
              isTextNode(leftLeaf) &&
              isTextNode(rightLeaf) &&
              hasSameLeafMarks(leftLeaf, rightLeaf)
            ) {
              txHandle.joinNodes([...startBlockPath, insertIdx], root);
            }
          }
        }
      }
      txHandle.removeNodes(
        survivingEndBlockPath.slice(0, -1),
        survivingEndBlockPath.at(-1) ?? 0,
        1,
        root
      );
      pruneEmptyAncestors(survivingEndBlockPath.slice(0, -1), commonLen, root);
    }

    return { offset: resultOffset, path: resultPath };
  };

  const insertTextAtSelection = (
    text: string,
    opts?: {
      readonly at?: Path | Point | Selection | null;
      readonly root?: string;
    }
  ): void => {
    if (text.length === 0) return;
    const selMatchesRoot =
      curSel?.kind === 'text' && (!opts?.root || opts.root === curSel.root);
    let collapsedAfterDelete: Point | null = null;
    if (!opts?.at && selMatchesRoot && curSel?.kind === 'text') {
      const sel = curSel;
      const isExpanded =
        pathCompare(sel.anchor.path, sel.focus.path) !== 0 ||
        sel.anchor.offset !== sel.focus.offset;
      if (isExpanded) {
        collapsedAfterDelete = deleteExpandedTextRange(
          sel.anchor,
          sel.focus,
          sel.root
        );
      }
    }
    const pt = collapsedAfterDelete
      ? {
          offset: collapsedAfterDelete.offset,
          path: collapsedAfterDelete.path,
          root:
            opts?.root ?? (curSel?.kind === 'text' ? curSel.root : undefined),
        }
      : resolveActiveTextPoint(opts?.at, opts?.root);
    if (pt) {
      const leaf = getNode(pt.path, pt.root);
      const safeOffset =
        leaf && isTextNode(leaf)
          ? Math.max(0, Math.min(pt.offset, leaf.text.length))
          : Math.max(0, pt.offset);
      pushStep({
        insert: text,
        kind: 'spliceText',
        offset: safeOffset,
        path: pt.path,
        removed: '',
        ...(pt.root !== undefined ? { root: pt.root } : {}),
      });
      if (!opts?.at && selMatchesRoot) {
        const nextPt = { offset: safeOffset + text.length, path: pt.path };
        txHandle.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(pt.root !== undefined ? { root: pt.root } : {}),
        });
      }
    } else {
      txHandle.insertNodes(
        [],
        0,
        [{ children: [{ text }], type: 'paragraph' }],
        opts?.root
      );
    }
  };

  const txHandle: Transaction = {
    anchor: () => null,
    authored: {},
    blocks: {},
    break: {},
    children: (root?: string) => getRootChildren(root),
    command: () => false,
    createRoot: (
      name,
      children = [{ children: [{ text: '' }], type: 'paragraph' }]
    ) => {
      assertSafeObjectKey(name, 'root name');
      const prev = readRootSafe(curValue.roots, name);
      pushStep({
        kind: 'rootOp',
        next: cloneValue(children),
        op: 'create',
        ...(prev !== undefined ? { prev: cloneValue(prev) } : {}),
        root: name,
      });
    },
    deleteRecord: (collection, id) => {
      const prev = readRecordSafe(curValue.records, collection, id);
      if (prev === undefined) return;
      pushStep({
        collection,
        id,
        kind: 'recordOp',
        next: undefined,
        prev: cloneValue(prev),
      });
    },
    deleteRoot: (name) => {
      const prev = readRootSafe(curValue.roots, name);
      if (prev === undefined) return;
      pushStep({
        kind: 'rootOp',
        op: 'delete',
        prev,
        root: name,
      });
    },
    deleteText: (path, offset, length, root) => {
      if (length <= 0) return;
      const leaf = getNode(path, root);
      if (!leaf || !isTextNode(leaf)) {
        throw new Error(`deleteText expected text node at [${path.join(',')}]`);
      }
      const removed = leaf.text.slice(offset, offset + length);
      if (removed.length === 0) return;
      pushStep({
        insert: '',
        kind: 'spliceText',
        offset,
        path,
        removed,
        ...(root !== undefined ? { root } : {}),
      });
    },
    dom: {},
    getField: <T>(field: { readonly initial: () => T }): T => {
      if (stagedFields.has(field)) {
        return stagedFields.get(field) as T;
      }
      if (params.stateFields?.has(field)) {
        return params.stateFields.get(field) as T;
      }
      return field.initial();
    },
    getValue: () =>
      params.projectForRead ? params.projectForRead(curValue) : curValue,
    insertNode: (path, node, root) => {
      const parentPath = path.slice(0, -1);
      const index = path.at(-1) ?? 0;
      txHandle.insertNodes(parentPath, index, [node], root);
    },
    insertNodes: (path, index, nodes, root) => {
      if (nodes.length === 0) return;
      pushStep({
        index,
        insert: cloneValue(nodes),
        kind: 'spliceChildren',
        path,
        removed: [],
        ...(root !== undefined ? { root } : {}),
      });
    },
    insertText: (path, offset, text, root) => {
      if (typeof (path as unknown) === 'string') {
        insertTextAtSelection(
          path as unknown as string,
          offset as unknown as
            | {
                readonly at?: Path | Point | Selection | null;
                readonly root?: string;
              }
            | undefined
        );
        return;
      }
      if (typeof text !== 'string' || text.length === 0) return;
      pushStep({
        insert: text,
        kind: 'spliceText',
        offset,
        path,
        removed: '',
        ...(root !== undefined ? { root } : {}),
      });
    },
    joinNodes: (path, root) => {
      const idx = path.at(-1);
      if (idx === undefined || idx <= 0) return;
      const parentPath = path.slice(0, -1);
      const prevNode = getNode([...parentPath, idx - 1], root);
      const curNode = getNode(path, root);
      if (!prevNode || !curNode) return;
      if (isElementNode(curNode)) {
        const prevProps = copyOwnSafeProps(curNode, 'children');
        const position = isElementNode(prevNode) ? prevNode.children.length : 0;
        pushStep({
          kind: 'joinNodes',
          path,
          position,
          prevProps,
          ...(root !== undefined ? { root } : {}),
        });
        // Merge adjacent text leaves at the join boundary when marks match.
        if (position > 0) {
          const mergedEl = getNode([...parentPath, idx - 1], root);
          if (mergedEl && isElementNode(mergedEl)) {
            const leftLeaf = mergedEl.children[position - 1];
            const rightLeaf = mergedEl.children[position];
            if (
              leftLeaf &&
              rightLeaf &&
              isTextNode(leftLeaf) &&
              isTextNode(rightLeaf)
            ) {
              const leftKeys = Object.keys(leftLeaf)
                .filter((k) => k !== 'text')
                .sort();
              const rightKeys = Object.keys(rightLeaf)
                .filter((k) => k !== 'text')
                .sort();
              const sameMarks =
                leftKeys.length === rightKeys.length &&
                leftKeys.every(
                  (k, i) =>
                    k === rightKeys[i] && Object.is(leftLeaf[k], rightLeaf[k])
                );
              if (sameMarks) {
                pushStep({
                  kind: 'joinNodes',
                  path: [...parentPath, idx - 1, position],
                  position: leftLeaf.text.length,
                  prevProps: copyOwnSafeProps(rightLeaf, 'text'),
                  ...(root !== undefined ? { root } : {}),
                });
              }
            }
          }
        }
        return;
      }
      if (isTextNode(prevNode) && isTextNode(curNode)) {
        pushStep({
          kind: 'joinNodes',
          path,
          position: prevNode.text.length,
          prevProps: copyOwnSafeProps(curNode, 'text'),
          ...(root !== undefined ? { root } : {}),
        });
      }
    },
    moveNode: (from, to, fromRoot, toRoot) => {
      pushStep({
        from,
        ...(fromRoot !== undefined ? { fromRoot } : {}),
        kind: 'moveNode',
        to,
        ...(toRoot !== undefined ? { toRoot } : {}),
      });
    },
    pushStep,
    removeNodes: (path, index, count, root) => {
      if (count <= 0) return;
      let removed: Descendant[];
      if (path.length === 0 && root === undefined) {
        const chunks = getDocMainChunks(curValue);
        const end = Math.min(chunks.length, index + count);
        removed = [];
        for (let i = Math.max(0, index); i < end; i += 1) {
          const item = chunkedGet(chunks, i);
          if (item) removed.push(item);
        }
      } else {
        const parentChildren =
          path.length === 0 && root !== undefined
            ? readRootSafe(curValue.roots, root)
            : (getNode(path, root) as ElementNode | null)?.children;
        if (!parentChildren) return;
        removed = parentChildren.slice(index, index + count);
      }
      if (removed.length === 0) return;
      // Preserve live node refs inside removed so invertStep + applyStep restores NodeKeys on undo.
      pushStep({
        index,
        insert: [],
        kind: 'spliceChildren',
        path,
        removed,
        ...(root !== undefined ? { root } : {}),
      });
    },
    setLeafMarks: (path, marks, root) => {
      const leaf = getNode(path, root);
      if (!leaf || !isTextNode(leaf)) return;
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(marks)) {
        if (STRUCTURAL_KEYS.has(k)) continue;
        assertSafeObjectKey(k, 'mark key');
        prev[k] = Object.hasOwn(leaf, k) ? cloneValue(leaf[k]) : undefined;
        next[k] = marks[k] === undefined ? undefined : cloneValue(marks[k]);
      }
      if (Object.keys(next).length === 0) return;
      pushStep({
        kind: 'setLeafMarks',
        next,
        path,
        prev,
        ...(root !== undefined ? { root } : {}),
      });
    },
    setMeta: (patch) => {
      const curMeta = curValue.meta ?? EMPTY_META;
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) {
        assertSafeObjectKey(k, 'meta key');
        prev[k] = Object.hasOwn(curMeta, k)
          ? cloneValue(curMeta[k])
          : undefined;
        next[k] = patch[k] === undefined ? undefined : cloneValue(patch[k]);
      }
      if (Object.keys(next).length === 0) return;
      pushStep({ kind: 'setMeta', next, prev });
    },
    setNodeProps: (path, props, root) => {
      const node = getNode(path, root);
      if (!node) return;
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(props)) {
        if (k === 'children' || k === 'text') continue;
        if (
          k === 'type' &&
          (!isElementNode(node) ||
            typeof props[k] !== 'string' ||
            props[k].length === 0)
        ) {
          continue;
        }
        assertSafeObjectKey(k, 'node prop key');
        prev[k] = Object.hasOwn(node, k)
          ? cloneValue((node as Record<string, unknown>)[k])
          : undefined;
        next[k] = props[k] === undefined ? undefined : cloneValue(props[k]);
      }
      if (Object.keys(next).length === 0) return;
      pushStep({
        kind: 'setProps',
        next,
        path,
        prev,
        ...(root !== undefined ? { root } : {}),
      });
    },
    setRecord: (collection, id, value) => {
      const prev = readRecordSafe(curValue.records, collection, id);
      if (prev === undefined && value === undefined) return;
      pushStep({
        collection,
        id,
        kind: 'recordOp',
        next: value === undefined ? undefined : cloneValue(value),
        prev: prev === undefined ? undefined : cloneValue(prev),
      });
    },
    setSelection: (selection) => {
      assertOpen();
      const prev = curSel;
      const next = normalizeSelectionInput(selection);
      curStoredMarks = null;
      pushStep({ kind: 'setSelection', next, prev });
    },
    setStoredMarks: (marks) => {
      assertOpen();
      curStoredMarks = marks ? cloneValue(marks) : null;
    },
    splitLeaf: (path, position, root) => {
      const node = getNode(path, root);
      if (!node || !isTextNode(node)) return;
      pushStep({
        kind: 'splitNode',
        path,
        position,
        props: copyOwnSafeProps(node, 'text'),
        ...(root !== undefined ? { root } : {}),
      });
    },
    splitNode: (path, position, props, root) => {
      const node = getNode(path, root);
      if (!node) return;
      if (isTextNode(node)) {
        pushStep({
          kind: 'splitNode',
          path,
          position,
          props: copyOwnSafeProps(node, 'text'),
          ...(root !== undefined ? { root } : {}),
        });
        if (path.length >= 2) {
          const blockPath = path.slice(0, -1);
          const childIdx = (path.at(-1) ?? 0) + 1;
          const blockNode = getNode(blockPath, root);
          const blockProps =
            blockNode && isElementNode(blockNode)
              ? copyOwnSafeProps(blockNode, 'children')
              : {};
          if (
            typeof blockProps.id === 'string' &&
            (!props || !Object.hasOwn(props, 'id'))
          ) {
            blockProps.id = allocateSplitId(blockProps.id);
          }
          if (props) Object.assign(blockProps, cloneValue(props));
          pushStep({
            kind: 'splitNode',
            path: blockPath,
            position: childIdx,
            props: blockProps,
            ...(root !== undefined ? { root } : {}),
          });
        }
        return;
      }
      const blockProps = copyOwnSafeProps(node, 'children');
      if (
        typeof blockProps.id === 'string' &&
        (!props || !Object.hasOwn(props, 'id'))
      ) {
        blockProps.id = allocateSplitId(blockProps.id);
      }
      if (props) Object.assign(blockProps, cloneValue(props));
      pushStep({
        kind: 'splitNode',
        path,
        position,
        props: blockProps,
        ...(root !== undefined ? { root } : {}),
      });
    },
    get steps() {
      return recordedSteps;
    },
    history: {
      withoutMerging: (fn: () => void) => {
        mergeFlag = false;
        fn();
      },
      withoutSaving: (fn: () => void) => {
        saveFlag = false;
        fn();
      },
    },
    key: () => '',
    marks: {
      set: (
        path: Path,
        marks: Readonly<Record<string, unknown>>,
        root?: string
      ) => txHandle.setLeafMarks(path, marks, root),
      setStored: (marks: Readonly<Record<string, unknown>> | null) =>
        txHandle.setStoredMarks(marks),
    },
    nodes: {
      above: (opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
        readonly type?: string | { readonly key?: string };
      }) => {
        const match = opts?.match;
        const targetType =
          typeof opts?.type === 'string'
            ? opts.type
            : opts?.type && typeof opts.type.key === 'string'
              ? opts.type.key
              : undefined;
        const rawAt = opts?.at;
        const targetRoot =
          opts?.root ??
          (rawAt === undefined && curSel?.kind === 'text'
            ? curSel.root
            : undefined);
        const at: Path = Array.isArray(rawAt)
          ? rawAt
          : rawAt && typeof rawAt === 'object' && Array.isArray(rawAt.path)
            ? (rawAt.path as Path)
            : curSel?.kind === 'text' &&
                (opts?.root === undefined || opts.root === curSel.root)
              ? curSel.anchor.path
              : [];
        for (let len = at.length; len >= 1; len -= 1) {
          const p = at.slice(0, len);
          const n = getNode(p, targetRoot);
          if (
            n &&
            isElementNode(n) &&
            (!targetType || n.type === targetType) &&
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
        readonly root?: string;
      }) => txHandle.nodes.blocks(opts)[0],
      blocks: (opts?: {
        readonly at?: any;
        readonly match?: (node: ElementNode, path: Path) => boolean;
        readonly root?: string;
      }) => {
        const match = opts?.match;
        const out: Array<readonly [ElementNode, Path]> = [];
        const walk = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const n = nodes[i];
            const p = [...prefix, i];
            if (isElementNode(n)) {
              if (!match || match(n, p)) out.push([n, p] as const);
              walk(n.children, p);
            }
          }
        };
        const rootNodes = getRootChildren(opts?.root);
        walk(rootNodes, []);
        return out;
      },
      byId: (id: string, root?: string) => {
        for (const [node, path] of txHandle.nodes.blocks({ root })) {
          if (node.id === id) {
            return {
              key: params.getNodeKey ? params.getNodeKey(node) : id,
              node,
              path,
              root,
            };
          }
        }
        return undefined;
      },
      entries: function* entries(opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
      }) {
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
        const rootNodes = getRootChildren(opts?.root);
        yield* walk(rootNodes, []);
      } as TxNodesHelper['entries'],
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
        if (Array.isArray(at)) {
          const found = getNode(at, root);
          return found ? ([found, at] as const) : undefined;
        }
        return undefined;
      }) as TxNodesHelper['get'],
      insert: (
        nodes: Descendant | readonly Descendant[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const targetRoot =
          opts?.root ??
          (opts?.at === undefined && curSel?.kind === 'text'
            ? curSel.root
            : undefined);
        const matchingTextSel =
          curSel?.kind === 'text' && curSel.root === targetRoot ? curSel : null;
        let at: Path = opts?.at ?? matchingTextSel?.anchor.path ?? [0];
        let hoisted = false;
        if (
          opts?.at === undefined &&
          matchingTextSel !== null &&
          list.some((n) => isElementNode(n) && !params.schema?.isInline(n.type))
        ) {
          while (at.length > 1) {
            const parentPath = at.slice(0, -1);
            const parentNode = getNode(parentPath, targetRoot);
            if (!parentNode || !isElementNode(parentNode)) break;
            const disallowedBySchema =
              params.schema?.isBlockContent(parentNode.type) === false ||
              list.some(
                (n) =>
                  isElementNode(n) &&
                  params.schema?.allowsElementType(parentNode.type, n.type) ===
                    false
              );
            if (parentNode.children.some(isTextNode) || disallowedBySchema) {
              at = parentPath;
              hoisted = true;
            } else {
              break;
            }
          }
        }
        const parentPath = at.slice(0, -1);
        const index = (at.at(-1) ?? 0) + (hoisted ? 1 : 0);
        txHandle.insertNodes(parentPath, index, list, targetRoot);
      },
      move: (opts?: { readonly at?: Path; readonly to?: Path }) => {
        if (opts?.at && opts?.to) txHandle.moveNode(opts.at, opts.to);
      },
      remove: (opts?: { readonly at?: Path; readonly root?: string }) => {
        const at = opts?.at;
        if (!at || at.length === 0) return;
        txHandle.removeNodes(at.slice(0, -1), at.at(-1) ?? 0, 1, opts?.root);
      },
      replace: (
        nodes: Descendant | readonly Descendant[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const at = opts?.at;
        if (!at || at.length === 0) return;
        const list = Array.isArray(nodes) ? nodes : [nodes];
        txHandle.removeNodes(at.slice(0, -1), at.at(-1) ?? 0, 1, opts?.root);
        txHandle.insertNodes(at.slice(0, -1), at.at(-1) ?? 0, list, opts?.root);
      },
      replaceChildren: (
        nodes: readonly Descendant[],
        opts?: {
          readonly at?: Path;
          readonly count?: number;
          readonly index?: number;
          readonly root?: string;
        }
      ) => {
        const at = opts?.at ?? [];
        const startIdx = opts?.index ?? 0;
        const existing =
          at.length === 0
            ? opts?.root !== undefined
              ? getRootChildren(opts.root).length
              : getDocMainChunks(curValue).length
            : (() => {
                const target = getNode(at, opts?.root);
                return target && isElementNode(target)
                  ? target.children.length
                  : 0;
              })();
        const removeCount =
          opts?.count !== undefined
            ? Math.min(opts.count, Math.max(0, existing - startIdx))
            : Math.max(0, existing - startIdx);
        if (removeCount > 0) {
          txHandle.removeNodes(at, startIdx, removeCount, opts?.root);
        }
        if (nodes.length > 0) {
          txHandle.insertNodes(at, startIdx, nodes, opts?.root);
        }
      },
      set: (
        props: Readonly<Record<string, unknown>>,
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        if (!opts?.at) return;
        txHandle.setNodeProps(opts.at, props, opts.root);
      },
      some: (opts?: Record<string, unknown>) =>
        !txHandle.nodes.entries(opts).next().done,
      split: (opts?: {
        readonly at?: Path;
        readonly position?: number;
        readonly root?: string;
      }) => {
        if (!opts?.at) return;
        txHandle.splitNode(opts.at, opts.position ?? 0, undefined, opts.root);
      },
      toArray: (opts?: Record<string, unknown>) =>
        Array.from(txHandle.nodes.entries(opts)),
      unset: (
        keys: string | readonly string[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        if (!opts?.at) return;
        const list = Array.isArray(keys) ? keys : [keys];
        const patch: Record<string, unknown> = {};
        for (const k of list) patch[k] = undefined;
        txHandle.setNodeProps(opts.at, patch, opts.root);
      },
      unwrap: (opts?: {
        readonly at?: Path;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
      }) => {
        const at =
          opts?.at ??
          (curSel?.kind === 'text' &&
          (opts?.root === undefined || opts.root === curSel.root)
            ? curSel.anchor.path.slice(0, 1)
            : undefined);
        if (!at || at.length === 0) return;
        const target = getNode(at, opts?.root);
        if (!target || !isElementNode(target)) return;
        if (opts?.match && !opts.match(target, at)) return;
        const parentPath = at.slice(0, -1);
        const idx = at.at(-1) ?? 0;
        const lifted = cloneValue(target.children);
        txHandle.removeNodes(parentPath, idx, 1, opts?.root);
        if (lifted.length > 0) {
          txHandle.insertNodes(parentPath, idx, lifted, opts?.root);
        }
      },
      wrap: (
        wrapper: ElementNode,
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const at =
          opts?.at ??
          (curSel?.kind === 'text' &&
          (opts?.root === undefined || opts.root === curSel.root)
            ? curSel.anchor.path.slice(0, 1)
            : undefined);
        if (!at || at.length === 0) return;
        const target = getNode(at, opts?.root);
        if (!target) return;
        const parentPath = at.slice(0, -1);
        const idx = at.at(-1) ?? 0;
        const wrapped: ElementNode = {
          ...cloneValue(wrapper),
          children: [cloneValue(target)],
        };
        txHandle.removeNodes(parentPath, idx, 1, opts?.root);
        txHandle.insertNodes(parentPath, idx, [wrapped], opts?.root);
      },
    },
    plugin: <THandle extends { readonly key: string }>(handle: THandle) =>
      (params.resolvePlugin?.(handle) ?? {}) as ExtractTxPluginAccess<THandle>,
    plugins: {},
    points: {
      after: (target: Path | Descendant, root?: string): Point | null => {
        const targetPath = Array.isArray(target)
          ? target
          : (() => {
              for (const [n, p] of txHandle.nodes.entries({ root })) {
                if (n === target) return p;
              }
              return null;
            })();
        if (!targetPath || targetPath.length === 0) return null;
        const nextSib = [
          ...targetPath.slice(0, -1),
          (targetPath.at(-1) ?? 0) + 1,
        ];
        const nextNode = getNode(nextSib, root);
        if (nextNode && isTextNode(nextNode)) {
          return { offset: 0, path: nextSib, ...(root ? { root } : {}) };
        }
        return null;
      },
      end: (target?: Path | Descendant, root?: string): Point | null => {
        const targetPath =
          target === undefined
            ? []
            : Array.isArray(target)
              ? target
              : (() => {
                  for (const [n, p] of txHandle.nodes.entries({ root })) {
                    if (n === target) return p;
                  }
                  return null;
                })();
        if (!targetPath) return null;
        return findLastTextPoint(targetPath, root);
      },
      start: (target?: Path | Descendant, root?: string): Point | null => {
        const targetPath =
          target === undefined
            ? []
            : Array.isArray(target)
              ? target
              : (() => {
                  for (const [n, p] of txHandle.nodes.entries({ root })) {
                    if (n === target) return p;
                  }
                  return null;
                })();
        if (!targetPath) return null;
        return findFirstTextPoint(targetPath, root);
      },
    },
    ranges: {},
    records: {
      delete: (collection: RecordCollectionRef, id: string) => {
        txHandle.deleteRecord(resolveCollectionKey(collection), id);
      },
      drop: (collection: RecordCollectionRef, id: string) => {
        txHandle.deleteRecord(resolveCollectionKey(collection), id);
      },
      entries: (collection: RecordCollectionRef) => {
        const key = resolveCollectionKey(collection);
        const col =
          curValue.records && Object.hasOwn(curValue.records, key)
            ? curValue.records[key]
            : undefined;
        return col ? Object.entries(col) : [];
      },
      get: (collection: RecordCollectionRef, id?: string) => {
        const key = resolveCollectionKey(collection);
        const col =
          curValue.records && Object.hasOwn(curValue.records, key)
            ? curValue.records[key]
            : undefined;
        if (id === undefined) return col;
        return col && Object.hasOwn(col, id) ? col[id] : undefined;
      },
      has: (collection: RecordCollectionRef, id: string) =>
        txHandle.records.get(collection, id) !== undefined,
      patch: (
        collection: RecordCollectionRef,
        id: string,
        patch?: Record<string, unknown>
      ) => {
        const key = resolveCollectionKey(collection);
        const existing = txHandle.records.get(key, id);
        txHandle.setRecord(
          key,
          id,
          existing && typeof existing === 'object'
            ? { ...(existing as Record<string, unknown>), ...patch }
            : patch
        );
      },
      put: (collection: RecordCollectionRef, id: string, value?: unknown) => {
        txHandle.setRecord(resolveCollectionKey(collection), id, value);
      },
      set: (collection: RecordCollectionRef, id: string, value?: unknown) => {
        txHandle.setRecord(resolveCollectionKey(collection), id, value);
      },
    },
    roots: {
      create: (name: string, children?: readonly Descendant[]) =>
        txHandle.createRoot(name, children),
      delete: (name: string) => txHandle.deleteRoot(name),
      replace: (
        name: string,
        children: DocumentValue | readonly Descendant[]
      ) => {
        const nextKids = Array.isArray(children)
          ? children
          : (children as DocumentValue).children;
        txHandle.deleteRoot(name);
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
          const edge = opts?.edge ?? 'anchor';
          let pt: Point = curSel.anchor;
          if (edge === 'focus') {
            pt = curSel.focus;
          } else if (edge === 'start' || edge === 'end') {
            const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
            const anchorFirst =
              cmp < 0 ||
              (cmp === 0 && curSel.anchor.offset <= curSel.focus.offset);
            pt =
              edge === 'start'
                ? anchorFirst
                  ? curSel.anchor
                  : curSel.focus
                : anchorFirst
                  ? curSel.focus
                  : curSel.anchor;
          }
          txHandle.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(curSel.root !== undefined ? { root: curSel.root } : {}),
          });
        },
        move: (opts?: {
          readonly distance?: number;
          readonly edge?: 'anchor' | 'focus';
          readonly reverse?: boolean;
          readonly unit?: 'character' | 'line' | 'offset' | 'word';
        }) => {
          if (!curSel || curSel.kind !== 'text') return;
          const selRoot = curSel.root;
          const dist = Math.max(0, opts?.distance ?? 1);
          const delta = opts?.reverse ? -dist : dist;
          const movePt = (pt: Point): Point => {
            const leaf = getNode(pt.path, selRoot);
            const max = leaf && isTextNode(leaf) ? leaf.text.length : pt.offset;
            const nextOffset = Math.max(0, Math.min(max, pt.offset + delta));
            return { offset: nextOffset, path: pt.path };
          };
          const nextAnchor =
            opts?.edge === 'focus' ? curSel.anchor : movePt(curSel.anchor);
          const nextFocus =
            opts?.edge === 'anchor' ? curSel.focus : movePt(curSel.focus);
          txHandle.setSelection({
            anchor: nextAnchor,
            focus: nextFocus,
            kind: 'text',
            ...(curSel.root !== undefined ? { root: curSel.root } : {}),
          });
        },
        select: (selection: Selection | null) =>
          txHandle.setSelection(selection),
        set: (selection: Selection | null) => txHandle.setSelection(selection),
      }
    ),
    setField: <T>(field: { readonly initial: () => T }, value: T) => {
      assertOpen();
      stagedFields.set(field, value);
    },
    slice: {
      replace: (slice: any) => {
        if (slice && Array.isArray(slice.content)) {
          txHandle.insertNodes([], 0, slice.content);
        }
      },
    },
    table: {},
    tags: {
      add: (tag: string) => {
        assertOpen();
        txTags.add(tag);
      },
      has: (tag: string) => txTags.has(tag),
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
        const opts: Record<string, unknown> | undefined =
          pathOrOpts &&
          typeof pathOrOpts === 'object' &&
          !Array.isArray(pathOrOpts)
            ? (pathOrOpts as Record<string, unknown>)
            : undefined;
        const optRoot = typeof opts?.root === 'string' ? opts.root : undefined;
        const reverse = opts?.reverse !== false;
        const rawAt = opts?.at;
        let targetPt: Point | null = null;
        let targetRoot: string | undefined = optRoot;
        let updateSelection = false;

        if (rawAt !== undefined) {
          if (
            rawAt &&
            typeof rawAt === 'object' &&
            !Array.isArray(rawAt) &&
            'anchor' in rawAt &&
            'focus' in rawAt
          ) {
            const atSel = rawAt as {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            };
            const rangeRoot = optRoot ?? atSel.root;
            const atExpanded =
              pathCompare(atSel.anchor.path, atSel.focus.path) !== 0 ||
              atSel.anchor.offset !== atSel.focus.offset;
            if (atExpanded) {
              deleteExpandedTextRange(atSel.anchor, atSel.focus, rangeRoot);
              return;
            }
            targetPt = atSel.anchor;
            targetRoot = rangeRoot;
          } else if (
            rawAt &&
            typeof rawAt === 'object' &&
            !Array.isArray(rawAt) &&
            'path' in rawAt &&
            'offset' in rawAt &&
            Array.isArray((rawAt as { path: unknown }).path)
          ) {
            const pt = rawAt as Point;
            targetPt = { offset: pt.offset, path: pt.path };
            targetRoot = optRoot ?? pt.root;
          } else if (Array.isArray(rawAt)) {
            const resolved = reverse
              ? findLastTextPoint(rawAt as Path, optRoot)
              : findFirstTextPoint(rawAt as Path, optRoot);
            if (!resolved) return;
            targetPt = { offset: resolved.offset, path: resolved.path };
            targetRoot = optRoot;
          } else {
            return;
          }
        } else {
          if (curSel?.kind !== 'text') return;
          const sel = curSel;
          if (optRoot !== undefined && optRoot !== sel.root) return;
          targetRoot = optRoot ?? sel.root;
          const isExpanded =
            pathCompare(sel.anchor.path, sel.focus.path) !== 0 ||
            sel.anchor.offset !== sel.focus.offset;
          if (isExpanded) {
            const nextPt = deleteExpandedTextRange(
              sel.anchor,
              sel.focus,
              targetRoot
            );
            txHandle.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(targetRoot !== undefined ? { root: targetRoot } : {}),
            });
            return;
          }
          targetPt = sel.anchor;
          updateSelection = true;
        }

        if (!targetPt) return;

        const distance =
          typeof opts?.distance === 'number' &&
          Number.isFinite(opts.distance) &&
          opts.distance >= 1
            ? Math.floor(opts.distance)
            : 1;
        const unit = typeof opts?.unit === 'string' ? opts.unit : 'character';
        const leaf = getNode(targetPt.path, targetRoot);
        if (!leaf || !isTextNode(leaf)) return;
        const clampedOffset = Math.max(
          0,
          Math.min(targetPt.offset, leaf.text.length)
        );
        const anchorPt: Point = { offset: clampedOffset, path: targetPt.path };

        if (!reverse) {
          if (anchorPt.offset < leaf.text.length) {
            const avail = leaf.text.length - anchorPt.offset;
            let delLen = Math.min(distance, avail);
            if (unit === 'block' || unit === 'line') {
              delLen = avail;
            } else if (unit === 'word') {
              let endOff = anchorPt.offset;
              for (
                let d = 0;
                d < distance && endOff < leaf.text.length;
                d += 1
              ) {
                while (
                  endOff < leaf.text.length &&
                  /\s/.test(leaf.text[endOff])
                ) {
                  endOff += 1;
                }
                while (
                  endOff < leaf.text.length &&
                  !/\s/.test(leaf.text[endOff])
                ) {
                  endOff += 1;
                }
              }
              delLen = Math.max(1, endOff - anchorPt.offset);
            }
            txHandle.deleteText(
              anchorPt.path,
              anchorPt.offset,
              delLen,
              targetRoot
            );
            return;
          }
          const nextLeaf = findAdjacentTextLeaf(
            anchorPt.path,
            'next',
            targetRoot
          );
          if (!nextLeaf) return;
          const curBlockPath = findTextBlockPath(anchorPt.path, targetRoot);
          const nextBlockPath = findTextBlockPath(nextLeaf.path, targetRoot);
          const sameBlock = pathEquals(curBlockPath, nextBlockPath);
          if (
            hasVoidAncestor(anchorPt.path, targetRoot) ||
            hasVoidAncestor(nextLeaf.path, targetRoot) ||
            (!sameBlock &&
              (crossesTableBoundary(curBlockPath, nextBlockPath, targetRoot) ||
                hasVoidBetween(curBlockPath, nextBlockPath, targetRoot)))
          ) {
            return;
          }
          const toOffset =
            sameBlock && nextLeaf.leaf.text.length > 0
              ? Math.min(distance, nextLeaf.leaf.text.length)
              : 0;
          const nextPt = deleteExpandedTextRange(
            anchorPt,
            { offset: toOffset, path: nextLeaf.path },
            targetRoot
          );
          if (updateSelection) {
            txHandle.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(targetRoot !== undefined ? { root: targetRoot } : {}),
            });
          }
          return;
        }

        if (anchorPt.offset > 0) {
          let delLen = Math.min(distance, anchorPt.offset);
          if (unit === 'block' || unit === 'line') {
            delLen = anchorPt.offset;
          } else if (unit === 'word') {
            let startOff = anchorPt.offset;
            for (let d = 0; d < distance && startOff > 0; d += 1) {
              while (startOff > 0 && /\s/.test(leaf.text[startOff - 1])) {
                startOff -= 1;
              }
              while (startOff > 0 && !/\s/.test(leaf.text[startOff - 1])) {
                startOff -= 1;
              }
            }
            delLen = Math.max(1, anchorPt.offset - startOff);
          }
          const nextOffset = anchorPt.offset - delLen;
          txHandle.deleteText(anchorPt.path, nextOffset, delLen, targetRoot);
          if (updateSelection) {
            const nextPt = { offset: nextOffset, path: anchorPt.path };
            txHandle.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(targetRoot !== undefined ? { root: targetRoot } : {}),
            });
          }
          return;
        }

        const prevLeaf = findAdjacentTextLeaf(
          anchorPt.path,
          'prev',
          targetRoot
        );
        if (!prevLeaf) return;
        const curBlockPath = findTextBlockPath(anchorPt.path, targetRoot);
        const prevBlockPath = findTextBlockPath(prevLeaf.path, targetRoot);
        const sameBlock = pathEquals(curBlockPath, prevBlockPath);
        if (
          hasVoidAncestor(anchorPt.path, targetRoot) ||
          hasVoidAncestor(prevLeaf.path, targetRoot) ||
          (!sameBlock &&
            (crossesTableBoundary(prevBlockPath, curBlockPath, targetRoot) ||
              hasVoidBetween(prevBlockPath, curBlockPath, targetRoot)))
        ) {
          return;
        }
        const fromOffset =
          sameBlock && prevLeaf.leaf.text.length > 0
            ? Math.max(0, prevLeaf.leaf.text.length - distance)
            : prevLeaf.leaf.text.length;
        const nextPt = deleteExpandedTextRange(
          { offset: fromOffset, path: prevLeaf.path },
          anchorPt,
          targetRoot
        );
        if (updateSelection) {
          txHandle.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
        }
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?:
          | number
          | {
              readonly at?: Path | Point | Selection | null;
              readonly root?: string;
            },
        text?: string,
        root?: string
      ) => {
        if (typeof pathOrText === 'string') {
          insertTextAtSelection(
            pathOrText,
            offsetOrOpts && typeof offsetOrOpts === 'object'
              ? offsetOrOpts
              : undefined
          );
          return;
        }
        txHandle.insertText(
          pathOrText,
          typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
          text ?? '',
          root
        );
      },
    },
    unique: {},
    value: Object.assign(() => txHandle.getValue(), {
      get: () => txHandle.getValue(),
      replace: (next: DocumentValue | readonly Descendant[]) => {
        const isArrayInput = Array.isArray(next);
        const nextDoc = isArrayInput ? null : (next as DocumentValue);
        const nextChildren = isArrayInput ? next : (nextDoc?.children ?? []);

        const prevLen = getDocMainChunks(curValue).length;
        if (prevLen > 0) txHandle.removeNodes([], 0, prevLen);
        if (nextChildren.length > 0) txHandle.insertNodes([], 0, nextChildren);

        if (!nextDoc) return;

        // Replace named roots (delete removed roots, create/update next roots)
        const prevRoots = curValue.roots;
        const nextRoots = nextDoc.roots;
        if (prevRoots) {
          for (const rName of Object.keys(prevRoots)) {
            if (!nextRoots || !Object.hasOwn(nextRoots, rName)) {
              txHandle.deleteRoot(rName);
            }
          }
        }
        if (nextRoots) {
          for (const rName of Object.keys(nextRoots)) {
            if (Object.hasOwn(nextRoots, rName)) {
              if (
                prevRoots &&
                Object.hasOwn(prevRoots, rName) &&
                sameValue(prevRoots[rName], nextRoots[rName])
              ) {
                continue;
              }
              txHandle.createRoot(rName, nextRoots[rName]);
            }
          }
        }

        // Replace records (delete stale records, upsert next records)
        const prevRecords = curValue.records;
        const nextRecords = nextDoc.records;
        if (prevRecords) {
          for (const col of Object.keys(prevRecords)) {
            if (!Object.hasOwn(prevRecords, col)) continue;
            const prevCol = prevRecords[col];
            const nextCol =
              nextRecords && Object.hasOwn(nextRecords, col)
                ? nextRecords[col]
                : undefined;
            if (!prevCol) continue;
            for (const id of Object.keys(prevCol)) {
              if (!Object.hasOwn(prevCol, id)) continue;
              if (!nextCol || !Object.hasOwn(nextCol, id)) {
                txHandle.deleteRecord(col, id);
              }
            }
          }
        }
        if (nextRecords) {
          for (const col of Object.keys(nextRecords)) {
            if (!Object.hasOwn(nextRecords, col)) continue;
            const nextCol = nextRecords[col];
            if (!nextCol) continue;
            const prevCol =
              prevRecords && Object.hasOwn(prevRecords, col)
                ? prevRecords[col]
                : undefined;
            for (const id of Object.keys(nextCol)) {
              if (!Object.hasOwn(nextCol, id)) continue;
              if (
                prevCol &&
                Object.hasOwn(prevCol, id) &&
                sameValue(prevCol[id], nextCol[id])
              ) {
                continue;
              }
              txHandle.setRecord(col, id, nextCol[id]);
            }
          }
        }

        // Replace meta / metadata (clear stale keys, set new keys)
        const prevMeta = curValue.meta ?? EMPTY_META;
        const rawMeta =
          nextDoc.meta && typeof nextDoc.meta === 'object'
            ? nextDoc.meta
            : undefined;
        const rawMetadata =
          'metadata' in nextDoc &&
          nextDoc.metadata &&
          typeof nextDoc.metadata === 'object'
            ? (nextDoc.metadata as Readonly<Record<string, unknown>>)
            : undefined;
        const nextMeta: Readonly<Record<string, unknown>> =
          rawMeta && rawMetadata
            ? { ...rawMetadata, ...rawMeta }
            : (rawMeta ?? rawMetadata ?? EMPTY_META);
        const metaPatch: Record<string, unknown> = {};
        for (const k of Object.keys(prevMeta)) {
          if (!Object.hasOwn(nextMeta, k)) {
            metaPatch[k] = undefined;
          }
        }
        for (const k of Object.keys(nextMeta)) {
          if (
            Object.hasOwn(nextMeta, k) &&
            !sameValue(prevMeta[k], nextMeta[k])
          ) {
            metaPatch[k] = nextMeta[k];
          }
        }
        if (Object.keys(metaPatch).length > 0) {
          txHandle.setMeta(metaPatch);
        }
      },
    }),
    view: {},
  };

  return {
    applyStagedFields: () => {
      if (!params.stateFields) return;
      for (const [field, value] of stagedFields) {
        params.stateFields.set(field, value);
      }
    },
    getCurSel: () => curSel,
    getCurStoredMarks: () => curStoredMarks,
    getCurValue: () => curValue,
    getHistoryFlags: () => ({
      ...(mergeFlag !== undefined ? { merge: mergeFlag } : {}),
      ...(saveFlag !== undefined ? { save: saveFlag } : {}),
    }),
    getSteps: () => recordedSteps,
    getTags: () => Array.from(txTags),
    hasFieldChanges: () => stagedFields.size > 0,
    seal: () => {
      sealed = true;
    },
    txHandle,
  };
}
