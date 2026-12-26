import { getOwn, isSafeObjectKey } from './clone';
import { EDITOR_INTERNALS } from './commit-pipeline';
import type { Editor } from './editor-types';
import {
  isFunction,
  isObj,
  isPlainObj as isRec,
  isString,
} from './plugin-utils';
import {
  attachTxScope,
  mintRawPath,
  mintRawPoint,
  type RawOpts,
  type TxScopeResolver,
} from './scope-coords';
import { getRootOpt } from './selection-root';
import { bindTxRun, buildTxReadState } from './tx';
import { getTxDraft } from './tx-internal';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { optRoot, readRecordSafe, resolveCollectionKey } from './tx-utils';
import type { DocumentValue, Path, Selection } from './types';

type OptRec = Record<string, unknown>;
type LensErrFn = (message: string, code?: string) => Error;

export const VIEW_LENS_ERROR_FACTORIES =
  /*#__PURE__*/
  new WeakMap<object, LensErrFn>();

export const makeLensError = (msg: string, code?: string, fn?: LensErrFn) =>
  fn
    ? fn(msg, code)
    : Object.assign(new Error(msg), code ? { code } : undefined);

export const readDocRecord = (
  doc: Pick<DocumentValue, 'records'>,
  col: RecordCollectionRef,
  id?: string
) => {
  const k = resolveCollectionKey(col);
  if (!isSafeObjectKey(k)) return undefined;
  return id === undefined
    ? getOwn(doc.records, k)
    : readRecordSafe(doc.records, k, id);
};

export function finalizeScopedTx(
  rawTx: Transaction,
  overrides: OptRec,
  resolver: TxScopeResolver,
  extra?: PropertyDescriptorMap
): Transaction {
  const tx: Transaction = Object.create(rawTx, {
    '~state': {
      configurable: true,
      enumerable: true,
      get: () => buildTxReadState(tx),
    },
    ...extra,
  });
  Object.assign(tx, overrides);
  Object.defineProperty(tx, 'run', {
    configurable: true,
    value: bindTxRun(rawTx, tx),
  });
  attachTxScope(tx, resolver);
  return tx;
}

const ROOT_BY_ARG = [
  ['children'],
  ['joinNodes'],
  ['insertNode', 'setLeafMarks', 'setNodeProps', 'splitLeaf'],
  ['deleteText', 'insertNodes', 'removeNodes', 'splitNode'],
] as const;

export function wrapRootScopedTransaction(
  rawTx: Transaction,
  scopedRoot: string,
  txEditor?: Editor
): Transaction {
  const resR = (r?: string) => (r === 'main' ? undefined : (r ?? scopedRoot));
  const mapSel = (s: Selection | null): Selection | null =>
    !s || s.kind === 'record' || !isRec(s) || getRootOpt(s) !== undefined
      ? s
      : ({
          ...(s as unknown as OptRec),
          root: scopedRoot,
        } as unknown as Selection);
  const mapOpts = <T extends OptRec | undefined>(o: T): RawOpts<T> =>
    (!o
      ? { root: scopedRoot }
      : o.root === undefined
        ? getRootOpt(o.at) !== undefined
          ? o
          : { ...o, root: scopedRoot }
        : o.root === 'main'
          ? { ...o, root: undefined }
          : o) as RawOpts<T>;
  const noop = () => undefined;
  const id = <T>(x: T) => x;
  const resolver: TxScopeResolver = {
    assertSubtreeFullyVisible: noop,
    canJoinAt: (p) => Boolean(p.length && (p.at(-1) ?? 0) > 0),
    defaultRoot: scopedRoot,
    findRawPathForNode: noop,
    findViewEntry: noop,
    getViewChildren: (r) => rawTx.children(resR(r)),
    getViewDoc: () => rawTx.getValue(),
    getViewSelection: () => {
      const sel = rawTx.selection();
      return (sel?.root ?? 'main') === scopedRoot ? sel : null;
    },
    getViewStoredMarks: () => getTxDraft(rawTx).curStoredMarks,
    hasInsertProjection: false,
    isProjected: false,
    prepareInsertBlock: id,
    readViewRecord: (c, rid) => readDocRecord(rawTx.getValue(), c, rid),
    resolveRoot: resR,
    toRawAt: id,
    toRawLeafPath: mintRawPath,
    toRawMovePaths: (f, t) => [mintRawPath(f), mintRawPath(t)],
    toRawOpts: mapOpts,
    toRawPath: mintRawPath,
    toRawPoint: mintRawPoint,
    toRawSelection: mapSel,
    toRawTextPoint: (path, offset, r) =>
      mintRawPoint({ offset, path, ...optRoot(resR(r)) }),
    txEditor,
  };
  const ov: OptRec = {
    insertText: (p: Path | string, o: unknown, t?: string, r?: string) => {
      if (isString(p)) {
        (rawTx.insertText as (...x: unknown[]) => unknown).call(
          rawTx,
          p,
          mapOpts(isRec(o) ? (o as OptRec) : undefined)
        );
      } else {
        rawTx.insertText(p, o as number, t ?? '', resR(r));
      }
    },
    moveNode: (f: Path, t: Path, fr?: string, tr?: string) =>
      rawTx.moveNode(f, t, resR(fr), resR(tr)),
    setSelection: (s: Selection | null) => rawTx.setSelection(mapSel(s)),
  };
  ROOT_BY_ARG.forEach((ks, i) => {
    for (const k of ks) {
      ov[k] = (...a: unknown[]) => {
        a[i] = resR(a[i] as string | undefined);
        return (rawTx[k] as (...x: unknown[]) => unknown).apply(rawTx, a);
      };
    }
  });
  return finalizeScopedTx(rawTx, ov, resolver);
}

/** Returns the underlying root editor, throwing `LENS_OWNER_ESCAPE` if any ancestor scope has a lens. */
export function rootEditor(editor: Editor): Editor {
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const ctl = EDITOR_INTERNALS.get(cur);
    const lens = ctl?.getViewScopeChain?.()?.find((s) => Boolean(s.lens))?.lens;
    if (isObj(lens)) {
      throw makeLensError(
        'Cannot access underlying runtime owner of a lensed EditorView',
        'LENS_OWNER_ESCAPE',
        (lens as { readonly createLensError?: LensErrFn }).createLensError
      );
    }
    const p =
      ctl?.parentEditor ??
      ((cur as { readonly editor?: unknown }).editor as Editor | undefined);
    if (isObj(p) && p !== cur && isFunction(p.getPort)) cur = p;
    else break;
  }
  return cur;
}
