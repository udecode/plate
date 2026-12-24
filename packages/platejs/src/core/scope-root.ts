import { getOwn, isSafeObjectKey } from './clone';
import { EDITOR_INTERNALS } from './commit-pipeline';
import type { Editor } from './editor-types';
import { isFunction, isObj, isString } from './plugin-utils';
import {
  attachTxScope,
  mintRawPath,
  mintRawPoint,
  type RawOpts,
  type TxScopeResolver,
} from './scope-coords';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import type { Range } from './tree';
import { bindTxRun, buildTxReadState } from './tx';
import { getTxDraft, TX_DRAFT } from './tx-internal';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { optRoot, readRecordSafe, resolveCollectionKey } from './tx-utils';
import type { Descendant, Path, Selection } from './types';
import { textInsertAt } from './verbs/text-at';

type OptRec = Record<string, unknown>;

export const VIEW_LENS_ERROR_FACTORIES =
  /*#__PURE__*/
  new WeakMap<object, (message: string, code?: string) => Error>();

const isRec = (v: unknown): v is OptRec => isObj(v) && !Array.isArray(v);
const getRootOpt = (v: unknown): string | undefined =>
  explicitRootOf(v) ?? trySelectionRoot(v as Selection | Range | undefined);

export function wrapRootScopedTransaction(
  rawTx: Transaction,
  scopedRoot: string,
  txEditor?: Editor
): Transaction {
  const resolveRoot = (root?: string): string | undefined =>
    root === 'main' ? undefined : (root ?? scopedRoot);
  const mapSelectionToRaw = (sel: Selection | null): Selection | null =>
    !sel ||
    sel.kind === 'record' ||
    !isRec(sel) ||
    getRootOpt(sel) !== undefined
      ? sel
      : ({
          ...(sel as unknown as OptRec),
          root: scopedRoot,
        } as unknown as Selection);
  const mapOpts = <T extends OptRec | undefined>(opts: T): RawOpts<T> => {
    if (!opts) return { root: scopedRoot } as unknown as RawOpts<T>;
    return (
      opts.root === undefined
        ? getRootOpt(opts.at) !== undefined
          ? opts
          : { ...opts, root: scopedRoot }
        : opts.root === 'main'
          ? { ...opts, root: undefined }
          : opts
    ) as RawOpts<T>;
  };
  const readRecord = (col: RecordCollectionRef, id?: string) => {
    const key = resolveCollectionKey(col);
    if (!isSafeObjectKey(key)) return undefined;
    const { records } = rawTx.getValue();
    return id === undefined
      ? getOwn(records, key)
      : readRecordSafe(records, key, id);
  };
  const resolver: TxScopeResolver = {
    assertSubtreeFullyVisible: () => {},
    canJoinAt: (p) => Boolean(p.length && (p.at(-1) ?? 0) > 0),
    defaultRoot: scopedRoot,
    findRawPathForNode: () => undefined,
    findViewEntry: () => undefined,
    getViewChildren: (r) => rawTx.children(resolveRoot(r)),
    getViewDoc: () => rawTx.getValue(),
    getViewSelection: () => {
      const sel = rawTx.selection();
      return (sel?.root ?? 'main') === scopedRoot ? sel : null;
    },
    getViewStoredMarks: () => getTxDraft(rawTx).curStoredMarks,
    hasInsertProjection: false,
    isProjected: false,
    prepareInsertBlock: (node) => node,
    readViewRecord: readRecord,
    resolveRoot,
    toRawAt: (at) => at,
    toRawLeafPath: (p) => mintRawPath(p),
    toRawMovePaths: (from, to) => [mintRawPath(from), mintRawPath(to)],
    toRawOpts: mapOpts,
    toRawPath: (p) => mintRawPath(p),
    toRawPoint: (pt) => mintRawPoint(pt),
    toRawSelection: mapSelectionToRaw,
    toRawTextPoint: (path, offset, root) =>
      mintRawPoint({ offset, path, ...optRoot(resolveRoot(root)) }),
    txEditor,
  };

  const scopedTx: Transaction = {
    get '~state'() {
      return buildTxReadState(scopedTx);
    },
    children: (r?: string) => rawTx.children(resolveRoot(r)),
    createRoot: (name, children) => rawTx.createRoot(name, children),
    deleteRecord: (col, id) => rawTx.deleteRecord(col, id),
    deleteRoot: (name) => rawTx.deleteRoot(name),
    deleteText: (path, offset, length, r) =>
      rawTx.deleteText(path, offset, length, resolveRoot(r)),
    emit: (effect, value) => rawTx.emit(effect, value),
    getField: (field) => rawTx.getField(field),
    getValue: () => rawTx.getValue(),
    history: rawTx.history,
    insertNode: (path: Path, node: Descendant, r?: string) =>
      rawTx.insertNode(path, node, resolveRoot(r)),
    insertNodes: (path, index, nodes, r) =>
      rawTx.insertNodes(path, index, nodes, resolveRoot(r)),
    insertText: (path, offset, text, r) => {
      if (isString(path)) {
        (rawTx.insertText as (...x: unknown[]) => unknown)(
          path,
          mapOpts(isRec(offset) ? (offset as OptRec) : undefined)
        );
      } else {
        textInsertAt(rawTx, { offset, path }, text, resolveRoot(r));
      }
    },
    joinNodes: (path, r) => rawTx.joinNodes(path, resolveRoot(r)),
    key: (node) => rawTx.key(node),
    moveNode: (from, to, fr, tr) =>
      rawTx.moveNode(from, to, resolveRoot(fr), resolveRoot(tr)),
    pushStep: (step) => rawTx.pushStep(step),
    removeNodes: (path, index, count, r) =>
      rawTx.removeNodes(path, index, count, resolveRoot(r)),
    run: null as unknown as Transaction['run'],
    schema: rawTx.schema,
    selection: () => rawTx.selection(),
    setField: (field, value) => rawTx.setField(field, value),
    setLeafMarks: (path, marks, r) =>
      rawTx.setLeafMarks(path, marks, resolveRoot(r)),
    setMeta: (patch) => rawTx.setMeta(patch),
    setNodeProps: (path, props, r) =>
      rawTx.setNodeProps(path, props, resolveRoot(r)),
    setRecord: (col, id, val) => rawTx.setRecord(col, id, val),
    setSelection: (sel) => {
      rawTx.setSelection(mapSelectionToRaw(sel));
    },
    setStoredMarks: (marks) => rawTx.setStoredMarks(marks),
    splitLeaf: (path, pos, r) => rawTx.splitLeaf(path, pos, resolveRoot(r)),
    splitNode: (path, pos, props, r) =>
      rawTx.splitNode(path, pos, props, resolveRoot(r)),
    get steps() {
      return rawTx.steps;
    },
    tags: rawTx.tags,
  };
  Object.defineProperty(scopedTx, TX_DRAFT, { value: getTxDraft(rawTx) });
  Object.defineProperty(scopedTx, 'run', {
    configurable: true,
    value: bindTxRun(rawTx, scopedTx),
  });
  attachTxScope(scopedTx, resolver);
  return scopedTx;
}

/** Returns the underlying root editor, throwing `LENS_OWNER_ESCAPE` if any ancestor scope has a lens. */
export function rootEditor(editor: Editor): Editor {
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const internals = EDITOR_INTERNALS.get(cur);
    const lensed = internals
      ?.getViewScopeChain?.()
      ?.find((s) => Boolean(s.lens));
    if (lensed?.lens && isObj(lensed.lens)) {
      const lensObj = lensed.lens as {
        readonly createLensError?: (msg: string, code?: string) => Error;
      };
      const msg =
        'Cannot access underlying runtime owner of a lensed EditorView';
      throw (
        lensObj.createLensError?.(msg, 'LENS_OWNER_ESCAPE') ??
        Object.assign(new Error(msg), { code: 'LENS_OWNER_ESCAPE' })
      );
    }
    const parent =
      internals?.parentEditor ??
      ((cur as { readonly editor?: unknown }).editor as Editor | undefined);
    if (isObj(parent) && parent !== cur && isFunction(parent.getPort)) {
      cur = parent;
    } else break;
  }
  return cur;
}
