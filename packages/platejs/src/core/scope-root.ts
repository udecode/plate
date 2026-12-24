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
import { TX_BAG_FACTORIES } from './surfaces';
import type { Range } from './tree-api';
import { scopedTxExtraProp } from './tx';
import { getTxDraft } from './tx-internal';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { optRoot, readRecordSafe, resolveCollectionKey } from './tx-utils';
import type { Path, Selection } from './types';
import { textInsertAt } from './verbs/text-at';

type OptRec = Record<string, unknown>;

export const VIEW_LENS_ERROR_FACTORIES =
  /*#__PURE__*/
  new WeakMap<object, (message: string, code?: string) => Error>();

export const SCOPED_BAGS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    'blocks break marks nodes points ranges records roots selection slice text value'.split(
      ' '
    )
  );

const ROOT_PATH_ARG: Readonly<Record<string, number>> = {
  children: 0,
  deleteText: 3,
  insertNode: 2,
  insertNodes: 3,
  joinNodes: 1,
  removeNodes: 3,
  setLeafMarks: 2,
  setNodeProps: 2,
  splitLeaf: 2,
  splitNode: 3,
};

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
  const overrides: Record<PropertyKey, unknown> = {
    insertText: (
      a: Path | string,
      b?: number | OptRec,
      c?: string,
      r?: string
    ) =>
      isString(a)
        ? (rawTx.insertText as (...x: unknown[]) => unknown)(
            a,
            mapOpts(isRec(b) ? b : undefined)
          )
        : textInsertAt(
            rawTx,
            { offset: b as number, path: a },
            c as string,
            resolveRoot(r)
          ),
    moveNode: (from: Path, to: Path, fr?: string, tr?: string) =>
      rawTx.moveNode(from, to, resolveRoot(fr), resolveRoot(tr)),
    setSelection: (sel: Selection | null) => {
      rawTx.setSelection(mapSelectionToRaw(sel));
    },
  };
  const factories = TX_BAG_FACTORIES.get(Object.getPrototypeOf(rawTx));
  const bagCache = new Map<PropertyKey, unknown>();
  const scopedTx = new Proxy(rawTx, {
    get: (t, p) => {
      if (p === '~state' || p === 'run') {
        return scopedTxExtraProp(rawTx, scopedTx, p);
      }
      if (Object.hasOwn(overrides, p)) return overrides[p];
      if (SCOPED_BAGS.has(p) && factories) {
        if (bagCache.has(p)) return bagCache.get(p);
        const create = factories.get(p as string);
        if (create) {
          const bag = create(scopedTx);
          bagCache.set(p, bag);
          return bag;
        }
      }
      if (isString(p) && Object.hasOwn(ROOT_PATH_ARG, p)) {
        const rootIdx = ROOT_PATH_ARG[p];
        const fn = Reflect.get(t, p, t) as (...a: unknown[]) => unknown;
        return (...rawArgs: unknown[]) => {
          const args = rawArgs.slice();
          args[rootIdx] = resolveRoot(args[rootIdx] as string | undefined);
          return fn.apply(t, args);
        };
      }
      return Reflect.get(t, p, t);
    },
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
    if (lensed?.lens) {
      const msg =
        'Cannot access underlying runtime owner of a lensed EditorView';
      throw (
        lensed.lens.createLensError?.(msg, 'LENS_OWNER_ESCAPE') ??
        Object.assign(new Error(msg), { code: 'LENS_OWNER_ESCAPE' })
      );
    }
    const parent =
      internals?.parentEditor ??
      ((cur as { readonly editor?: unknown }).editor as Editor | undefined);
    if (isObj(parent) && parent !== cur && isFunction(parent.getPort)) {
      cur = parent as Editor;
    } else break;
  }
  return cur;
}
