import { chunkedGet, getDocMainChunks } from './chunk-list';
import { assertSafeObjectKey, cloneValue, isSafeObjectKey } from './clone';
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

/** Mutable step-recording handle passed to editor.tx callbacks. */
export interface Transaction {
  readonly createRoot: (name: string, children?: readonly Descendant[]) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly getValue: () => DocumentValue;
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
  readonly moveNode: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => void;
  readonly pushStep: (step: Step) => void;
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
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
  readonly splitLeaf: (path: Path, position: number, root?: string) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly steps: readonly Step[];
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
