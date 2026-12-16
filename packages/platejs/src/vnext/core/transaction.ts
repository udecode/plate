import { chunkedGet, getDocMainChunks } from './chunk-list';
import { assertSafeObjectKey, cloneValue, isSafeObjectKey } from './clone';
import type { PluginHandleAccess } from './plugins';
import { countWork } from './ports';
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
} from './types';
import { isElementNode, isTextNode } from './types';

const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const STRUCTURAL_KEYS = new Set(['children', 'text', 'type']);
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

interface TxNodesHelper {
  readonly above: {
    <P extends { readonly key: string }>(options: {
      readonly at?: any;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (options?: {
      readonly at?: any;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly [key: string]: unknown;
    }): readonly [ElementNode, Path] | undefined;
  };
  readonly block: (options?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (options?: {
    readonly at?: any;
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
      readonly at?: any;
      readonly match: (node: Descendant, path: Path) => node is T;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(options: {
      readonly at?: any;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [ExtractTxPluginNode<P>, Path]>;
    (options?: {
      readonly at?: any;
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
    readonly delete: (collection: any, id: string) => void;
    readonly drop: (collection: any, id: string) => void;
    readonly entries: (
      collection: any
    ) => ReadonlyArray<readonly [string, any]>;
    readonly get: (collection: any, id?: string) => any;
    readonly has: (collection: any, id: string) => boolean;
    readonly patch: (collection: any, id: string, patch?: any) => void;
    readonly put: (collection: any, id: string, value?: any) => void;
    readonly set: (collection: any, id: string, value?: any) => void;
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
  readonly setField: (field: any, value: any) => void;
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
  readonly getCurSel: () => Selection | null;
  readonly getCurStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly getCurValue: () => DocumentValue;
  readonly getSteps: () => readonly Step[];
  readonly seal: () => void;
  readonly txHandle: Transaction;
}

export function createTransactionHandle(params: {
  readonly beforeSel: Selection | null;
  readonly beforeStoredMarks: Readonly<Record<string, unknown>> | null;
  readonly beforeValue: DocumentValue;
  readonly onReplaceNode: StepNodeObserver;
  readonly projectForRead?: (value: DocumentValue) => DocumentValue;
}): TransactionRunnerState {
  let curValue = params.beforeValue;
  let curSel = params.beforeSel;
  let curStoredMarks = params.beforeStoredMarks;
  const recordedSteps: Step[] = [];
  let sealed = false;

  const assertOpen = () => {
    if (sealed) {
      throw new Error('Transaction handle cannot be used after commit');
    }
  };

  const getNode = (path: Path, root?: string): Descendant | null =>
    getNodeAtDoc(curValue, path, root);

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

  const txHandle: Transaction = {
    anchor: () => null,
    authored: {},
    blocks: {},
    break: {},
    children: (root?: string) =>
      root && curValue.roots && Object.hasOwn(curValue.roots, root)
        ? curValue.roots[root]
        : curValue.children,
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
    getField: <T>(field: { readonly initial: () => T }): T => field.initial(),
    getValue: () =>
      params.projectForRead ? params.projectForRead(curValue) : curValue,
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
      if (text.length === 0) return;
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
        fn();
      },
      withoutSaving: (fn: () => void) => {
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
      }) => {
        const match = opts?.match;
        const at: Path = Array.isArray(opts?.at) ? opts.at : [];
        for (let len = at.length; len >= 1; len -= 1) {
          const p = at.slice(0, len);
          const n = getNodeAtDoc(curValue, p, opts?.root);
          if (n && isElementNode(n) && (!match || match(n, p))) {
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
        const rootNodes =
          opts?.root &&
          curValue.roots &&
          Object.hasOwn(curValue.roots, opts.root)
            ? curValue.roots[opts.root]
            : curValue.children;
        walk(rootNodes, []);
        return out;
      },
      byId: (id: string, root?: string) => {
        for (const [node, path] of txHandle.nodes.blocks({ root })) {
          if (node.id === id) {
            return {
              key: id as unknown as import('./types').NodeKey,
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
        const rootNodes =
          opts?.root &&
          curValue.roots &&
          Object.hasOwn(curValue.roots, opts.root)
            ? curValue.roots[opts.root]
            : curValue.children;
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
        nodes: readonly Descendant[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const at = opts?.at ?? [0];
        const parentPath = at.slice(0, -1);
        const index = at.at(-1) ?? 0;
        txHandle.insertNodes(parentPath, index, nodes, opts?.root);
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
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const at = opts?.at ?? [];
        const existing =
          at.length === 0
            ? curValue.children.length
            : (() => {
                const target = getNode(at, opts?.root);
                return target && isElementNode(target)
                  ? target.children.length
                  : 0;
              })();
        if (existing > 0) txHandle.removeNodes(at, 0, existing, opts?.root);
        if (nodes.length > 0) txHandle.insertNodes(at, 0, nodes, opts?.root);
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
      unwrap: () => {},
      wrap: () => {},
    },
    plugin: <THandle extends { readonly key: string }>(_handle: THandle) =>
      ({}) as ExtractTxPluginAccess<THandle>,
    plugins: {},
    points: {},
    ranges: {},
    records: {
      delete: (collection: any, id: string) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        txHandle.deleteRecord(key, id);
      },
      drop: (collection: any, id: string) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        txHandle.deleteRecord(key, id);
      },
      entries: (collection: any) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        const col =
          curValue.records && Object.hasOwn(curValue.records, key)
            ? curValue.records[key]
            : undefined;
        return col ? Object.entries(col) : [];
      },
      get: (collection: any, id?: string) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        const col =
          curValue.records && Object.hasOwn(curValue.records, key)
            ? curValue.records[key]
            : undefined;
        if (id === undefined) return col;
        return col && Object.hasOwn(col, id) ? col[id] : undefined;
      },
      has: (collection: any, id: string) =>
        txHandle.records.get(collection, id) !== undefined,
      patch: (collection: any, id: string, patch?: any) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        const existing = txHandle.records.get(key, id);
        txHandle.setRecord(
          key,
          id,
          existing && typeof existing === 'object'
            ? { ...(existing as Record<string, unknown>), ...patch }
            : patch
        );
      },
      put: (collection: any, id: string, value?: any) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        txHandle.setRecord(key, id, value);
      },
      set: (collection: any, id: string, value?: any) => {
        const key =
          typeof collection === 'string'
            ? collection
            : String(collection?.key ?? collection?.name ?? '');
        txHandle.setRecord(key, id, value);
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
    schema: {
      allowsElementType: () => true,
      canInsert: () => true,
      canPlace: () => true,
      canWrap: () => true,
      createDefaultChild: () => ({
        children: [{ text: '' }],
        type: 'paragraph',
      }),
      element: () => undefined,
      getVocabulary: () => undefined,
      identity: {},
      isBlock: () => true,
      isBlockContent: () => true,
      isInline: () => false,
      isVoid: () => false,
      nodes: new Map(),
      property: () => undefined,
    },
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
        collapse: () => {},
        move: () => {},
        select: (selection: Selection | null) =>
          txHandle.setSelection(selection),
        set: (selection: Selection | null) => txHandle.setSelection(selection),
      }
    ),
    setField: () => {},
    slice: {
      replace: (slice: any) => {
        if (slice && Array.isArray(slice.content)) {
          txHandle.insertNodes([], 0, slice.content);
        }
      },
    },
    table: {},
    tags: {
      add: () => {},
      has: () => false,
    },
    text: {
      delete: (path: Path, offset: number, length: number, root?: string) =>
        txHandle.deleteText(path, offset, length, root),
      insert: (path: Path, offset: number, text: string, root?: string) =>
        txHandle.insertText(path, offset, text, root),
    },
    unique: {},
    value: Object.assign(() => txHandle.getValue(), {
      get: () => txHandle.getValue(),
      replace: (next: DocumentValue | readonly Descendant[]) => {
        const nextChildren = Array.isArray(next)
          ? next
          : (next as DocumentValue).children;
        const prevLen = curValue.children.length;
        if (prevLen > 0) txHandle.removeNodes([], 0, prevLen);
        if (nextChildren.length > 0) txHandle.insertNodes([], 0, nextChildren);
      },
    }),
    view: {},
  };

  return {
    getCurSel: () => curSel,
    getCurStoredMarks: () => curStoredMarks,
    getCurValue: () => curValue,
    getSteps: () => recordedSteps,
    seal: () => {
      sealed = true;
    },
    txHandle,
  };
}
