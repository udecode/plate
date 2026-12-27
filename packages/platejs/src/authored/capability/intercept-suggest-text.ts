import { getNodeAtDoc, type Path } from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  getDocRootNodes,
  isVoidElementLike,
  makeCollapsedTextSel,
} from '../node-helpers';
import { getHostEditor } from './session';
import { applyInlineDelete } from './track-delete';
import { applyInlineInsert, tryInsertIntoAllStruckRoot } from './track-insert';
import { applyInlineRangeDelete } from './track-range-delete';
import {
  type AuthoredTxContext,
  recordTextDelete,
  recordTextInsert,
} from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPath,
  getSelectionRoot,
  isCollapsedTextSel,
  isInlineReviewMode,
  recordExpandedRangeDelete,
  resolvePointFromAt,
} from './tx-nav';

export function createSuggestTextCoreHandlers(ctx: AuthoredTxContext) {
  const deleteRange = (
    inline: boolean,
    anchor: { readonly offset: number; readonly path: Path },
    focus: { readonly offset: number; readonly path: Path },
    root?: string,
    preferAfterStruck = false
  ) =>
    inline
      ? applyInlineRangeDelete(ctx, anchor, focus, root, preferAfterStruck)
      : recordExpandedRangeDelete(ctx, anchor, focus, root);

  const deleteAt = (
    inline: boolean,
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) =>
    inline
      ? (applyInlineDelete(ctx, path, offset, length, root, false) ?? {
          offset,
          path,
        })
      : (recordTextDelete(ctx, path, offset, length, root), { offset, path });

  return {
    delete: (
      pathOrOpts?: Path | Record<string, unknown>,
      offset?: number,
      length?: number,
      root?: string
    ) => {
      const inline = isInlineReviewMode(ctx);
      if (Array.isArray(pathOrOpts)) {
        deleteAt(inline, pathOrOpts, offset ?? 0, length ?? 0, root);
        return;
      }
      if (pathOrOpts && typeof pathOrOpts === 'object') {
        const optsObj = pathOrOpts as Record<string, unknown>;
        const optRoot = typeof optsObj.root === 'string' ? optsObj.root : root;
        const { at } = optsObj;
        if (at && typeof at === 'object' && !Array.isArray(at)) {
          const atRec = at as Record<string, unknown>;
          const readRoot = (v: unknown) =>
            v &&
            typeof v === 'object' &&
            typeof (v as { root?: unknown }).root === 'string'
              ? (v as { root: string }).root
              : undefined;
          const atRoot =
            typeof atRec.root === 'string'
              ? atRec.root
              : (readRoot(atRec.anchor) ?? readRoot(atRec.focus) ?? optRoot);
          if (atRec.anchor && atRec.focus) {
            const nextPt = deleteRange(
              inline,
              atRec.anchor as { offset: number; path: Path },
              atRec.focus as { offset: number; path: Path },
              atRoot,
              optsObj.reverse === false
            );
            if (ctx.tx.selection()?.kind === 'text') {
              ctx.tx.setSelection(makeCollapsedTextSel(nextPt, atRoot));
            }
            return;
          }
          if (Array.isArray(atRec.path) && typeof atRec.offset === 'number') {
            const delLen =
              typeof optsObj.length === 'number'
                ? optsObj.length
                : typeof optsObj.distance === 'number'
                  ? optsObj.distance
                  : 1;
            const startOff = Math.max(0, atRec.offset - delLen);
            const actualLen = atRec.offset - startOff;
            if (actualLen > 0) {
              deleteAt(inline, atRec.path as Path, startOff, actualLen, atRoot);
            }
            return;
          }
        }
      }
      const curSel = ctx.tx.selection();
      if (curSel?.kind === 'text') {
        if (!isCollapsedTextSel(curSel)) {
          const nextPt = deleteRange(
            inline,
            curSel.anchor,
            curSel.focus,
            curSel.root
          );
          ctx.tx.setSelection(makeCollapsedTextSel(nextPt, curSel.root));
        } else if (curSel.anchor.offset > 0) {
          const nextPt = deleteAt(
            inline,
            curSel.anchor.path,
            curSel.anchor.offset - 1,
            1,
            curSel.root
          );
          ctx.tx.setSelection(makeCollapsedTextSel(nextPt, curSel.root));
        }
      }
    },
    insert: (
      pathOrText: Path | string,
      offsetOrOpts?:
        | number
        | {
            readonly at?: unknown;
            readonly root?: string;
          },
      text?: string,
      root?: string
    ) => {
      const inline = isInlineReviewMode(ctx);
      const doInsert = (p: Path, off: number, str: string, r?: string) =>
        inline
          ? applyInlineInsert(ctx, p, off, str, r, true)
          : (recordTextInsert(ctx, p, off, str, r),
            { offset: off + str.length, path: p });
      if (Array.isArray(pathOrText)) {
        doInsert(
          pathOrText,
          typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
          text ?? '',
          root
        );
        return;
      }
      if (typeof pathOrText !== 'string' || pathOrText.length === 0) return;
      const opts =
        offsetOrOpts && typeof offsetOrOpts === 'object'
          ? offsetOrOpts
          : undefined;
      const optRoot = typeof opts?.root === 'string' ? opts.root : undefined;
      if (opts?.at !== undefined && opts.at !== null) {
        const atObj =
          typeof opts.at === 'object' && !Array.isArray(opts.at)
            ? (opts.at as Record<string, unknown>)
            : null;
        if (atObj?.anchor && atObj?.focus) {
          const atRoot = typeof atObj.root === 'string' ? atObj.root : optRoot;
          const startPt = deleteRange(
            inline,
            atObj.anchor as { offset: number; path: Path },
            atObj.focus as { offset: number; path: Path },
            atRoot,
            true
          );
          doInsert(startPt.path, startPt.offset, pathOrText, atRoot);
          return;
        }
        const pt = resolvePointFromAt(ctx, opts.at, optRoot);
        if (pt) {
          const savedSelection = ctx.redirectedSelection;
          const hasSelection = ctx.tx.selection() !== null;
          doInsert(pt.path, pt.offset, pathOrText, pt.root);
          if (!hasSelection) ctx.redirectedSelection = savedSelection;
          return;
        }
      }
      const curSel = ctx.tx.selection();
      if (curSel?.kind === 'text') {
        const selRoot = optRoot ?? curSel.root;
        const curDoc = ctx.tx.getValue();
        const curBlock = getNodeAtDoc(
          curDoc,
          findBlockAncestorPath(ctx, curDoc, curSel.anchor.path, selRoot),
          selRoot
        );
        if (
          !(curBlock && isVoidElementLike(getHostEditor(ctx.session), curBlock))
        ) {
          const targetPt = isCollapsedTextSel(curSel)
            ? curSel.anchor
            : deleteRange(inline, curSel.anchor, curSel.focus, selRoot, true);
          const nextPt = doInsert(
            targetPt.path,
            targetPt.offset,
            pathOrText,
            selRoot
          );
          if ((inline || ctx.session.state.viewMode === 'proposed') && nextPt) {
            ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
          }
          return;
        }
      }
      if (
        inline &&
        tryInsertIntoAllStruckRoot(ctx, pathOrText, curSel, optRoot, true)
      ) {
        return;
      }
      if (curSel?.kind === 'text') return;
      const docRoot = normalizeRoot(getSelectionRoot(curSel, optRoot));
      const firstPath = findFirstTextPath(
        getDocRootNodes(ctx.tx.getValue(), docRoot)
      );
      if (firstPath) doInsert(firstPath, 0, pathOrText, docRoot);
    },
  };
}
