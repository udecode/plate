import {
  getNodeAtDoc,
  type Path,
  pathEquals,
  type Point,
  type ElementNode,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  isStruckNode,
  isVoidElementLike,
  makeCollapsedTextSel,
} from '../node-helpers';
import { getHostEditor } from './session';
import { applyInlineDelete } from './track-delete';
import { applyInlineInsert } from './track-insert';
import { applyInlineRangeDelete } from './track-range-delete';
import {
  type AuthoredTxContext,
  makeInlineMark,
  recordTextDelete,
  recordTextInsert,
} from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPath,
  isInlineReviewMode,
  recordExpandedRangeDelete,
  resolvePointFromAt,
} from './tx-nav';

export function createSuggestTextCoreHandlers(ctx: AuthoredTxContext) {
  return {
    delete: (
      pathOrOpts?: Path | Record<string, unknown>,
      offset?: number,
      length?: number,
      root?: string
    ) => {
      const inline = isInlineReviewMode(ctx);
      if (Array.isArray(pathOrOpts)) {
        if (inline) {
          applyInlineDelete(
            ctx,
            pathOrOpts,
            offset ?? 0,
            length ?? 0,
            root,
            false
          );
        } else {
          recordTextDelete(ctx, pathOrOpts, offset ?? 0, length ?? 0, root);
        }
        return;
      }
      if (pathOrOpts && typeof pathOrOpts === 'object') {
        const optsObj = pathOrOpts as Record<string, unknown>;
        const optRoot = typeof optsObj.root === 'string' ? optsObj.root : root;
        const { at } = optsObj;
        if (at && typeof at === 'object' && !Array.isArray(at)) {
          const atRec = at as Record<string, unknown>;
          const anchorRoot =
            atRec.anchor &&
            typeof atRec.anchor === 'object' &&
            typeof (atRec.anchor as { root?: unknown }).root === 'string'
              ? (atRec.anchor as { root: string }).root
              : undefined;
          const focusRoot =
            atRec.focus &&
            typeof atRec.focus === 'object' &&
            typeof (atRec.focus as { root?: unknown }).root === 'string'
              ? (atRec.focus as { root: string }).root
              : undefined;
          const atRoot =
            typeof atRec.root === 'string'
              ? atRec.root
              : (anchorRoot ?? focusRoot ?? optRoot);
          if (atRec.anchor && atRec.focus) {
            const nextPt = inline
              ? applyInlineRangeDelete(
                  ctx,
                  atRec.anchor as { offset: number; path: Path },
                  atRec.focus as { offset: number; path: Path },
                  atRoot,
                  optsObj.reverse === false
                )
              : recordExpandedRangeDelete(
                  ctx,
                  atRec.anchor as { offset: number; path: Path },
                  atRec.focus as { offset: number; path: Path },
                  atRoot
                );
            const curSel = ctx.tx.selection();
            if (curSel?.kind === 'text') {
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
              if (inline) {
                applyInlineDelete(
                  ctx,
                  atRec.path as Path,
                  startOff,
                  actualLen,
                  atRoot,
                  false
                );
              } else {
                recordTextDelete(
                  ctx,
                  atRec.path as Path,
                  startOff,
                  actualLen,
                  atRoot
                );
              }
            }
            return;
          }
        }
      }
      const curSel = ctx.tx.selection();
      if (curSel?.kind === 'text') {
        const isExpanded =
          !pathEquals(curSel.anchor.path, curSel.focus.path) ||
          curSel.anchor.offset !== curSel.focus.offset;
        if (isExpanded) {
          const nextPt = inline
            ? applyInlineRangeDelete(
                ctx,
                curSel.anchor,
                curSel.focus,
                curSel.root
              )
            : recordExpandedRangeDelete(
                ctx,
                curSel.anchor,
                curSel.focus,
                curSel.root
              );
          ctx.tx.setSelection(makeCollapsedTextSel(nextPt, curSel.root));
        } else if (curSel.anchor.offset > 0) {
          const nextPt = inline
            ? (applyInlineDelete(
                ctx,
                curSel.anchor.path,
                curSel.anchor.offset - 1,
                1,
                curSel.root,
                false
              ) ?? {
                offset: curSel.anchor.offset - 1,
                path: curSel.anchor.path,
              })
            : (recordTextDelete(
                ctx,
                curSel.anchor.path,
                curSel.anchor.offset - 1,
                1,
                curSel.root
              ),
              {
                offset: curSel.anchor.offset - 1,
                path: curSel.anchor.path,
              });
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
      if (typeof pathOrText !== 'string' || pathOrText.length === 0) {
        return;
      }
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
          const startPt = inline
            ? applyInlineRangeDelete(
                ctx,
                atObj.anchor as { offset: number; path: Path },
                atObj.focus as { offset: number; path: Path },
                atRoot,
                true
              )
            : recordExpandedRangeDelete(
                ctx,
                atObj.anchor as { offset: number; path: Path },
                atObj.focus as { offset: number; path: Path },
                atRoot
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
        const curBlockPath = findBlockAncestorPath(
          ctx,
          curDoc,
          curSel.anchor.path,
          selRoot
        );
        const curBlock = getNodeAtDoc(curDoc, curBlockPath, selRoot);
        const inVoidBlock = Boolean(
          curBlock && isVoidElementLike(getHostEditor(ctx.session), curBlock)
        );
        if (!inVoidBlock) {
          const isExpanded =
            !pathEquals(curSel.anchor.path, curSel.focus.path) ||
            curSel.anchor.offset !== curSel.focus.offset;
          const targetPt = isExpanded
            ? inline
              ? applyInlineRangeDelete(
                  ctx,
                  curSel.anchor,
                  curSel.focus,
                  selRoot,
                  true
                )
              : recordExpandedRangeDelete(
                  ctx,
                  curSel.anchor,
                  curSel.focus,
                  selRoot
                )
            : curSel.anchor;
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
      const curVal = ctx.tx.getValue();
      const selRoot =
        optRoot ??
        (curSel && 'root' in curSel && typeof curSel.root === 'string'
          ? curSel.root
          : undefined);
      const docRoot = normalizeRoot(selRoot);
      const rootNodes =
        docRoot && curVal.roots && Object.hasOwn(curVal.roots, docRoot)
          ? curVal.roots[docRoot]
          : curVal.children;
      const allStruckOrVoid = rootNodes.every(
        (n) =>
          isVoidElementLike(getHostEditor(ctx.session), n) || isStruckNode(n)
      );
      if (inline && allStruckOrVoid) {
        ctx.session.allowInternalInlineAuthored = true;
        const insertMark = makeInlineMark(ctx, 'insert');
        const newPara: ElementNode = {
          authored: [insertMark],
          children: [
            {
              authored: [insertMark],
              text: pathOrText,
            },
          ],
          type: 'paragraph',
        };
        ctx.origInsertNodes([], 0, [newPara], docRoot);
        const nextPt: Point = {
          offset: pathOrText.length,
          path: [0, 0],
        };
        ctx.tx.setSelection(makeCollapsedTextSel(nextPt, docRoot));
        return;
      }
      if (curSel?.kind === 'text') return;
      const firstPath = findFirstTextPath(rootNodes);
      if (firstPath) {
        doInsert(firstPath, 0, pathOrText, docRoot);
      }
    },
  };
}
