import {
  getNodeAtDoc,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Selection,
  type TextSelection,
  type Transaction,
} from '../../core';
import { mapPoint } from '../../core/step-mapping';
import type { CompositionLeaseState } from '../ime-runtime';
import {
  readPointRoot,
  comparePoints,
  isCollapsedSelection,
  sameTextLeafMarks,
  findFirstLeafPath,
  findLastLeafPoint,
  findEnclosingBlockEl,
} from '../input-helpers';
import { collectOwnLeafTextNodes, computeTextDiff } from '../reconciler';
import { writeDOMSelectionPoints } from '../selection-writes';
import type { InputHandlers } from './handler-types';

export function beginComposition(
  lease: CompositionLeaseState,
  point: Point | null
) {
  lease.active = true;
  lease.bufferedData = '';
  lease.epoch += 1;
  lease.deferredResync = false;
  lease.startPoint = point;
  lease.blockIndex = point?.path[0] ?? 0;
}

const mergeCompositionStartHistory: InputHandlers['mergeCompositionStartHistory'] =
  (editor) => {
    const hist = editor.getPort(HistoryReplayPort);
    const rawJson = hist?.toJSON?.() as
      | {
          readonly redos?: readonly unknown[];
          readonly schema?: Record<string, unknown>;
          readonly undos?: ReadonlyArray<Record<string, unknown>>;
          readonly version?: number;
        }
      | undefined;
    if (
      hist?.restore &&
      rawJson &&
      Array.isArray(rawJson.undos) &&
      rawJson.undos.length >= 2
    ) {
      const prevEntry = rawJson.undos.at(-2);
      const lastEntry = rawJson.undos.at(-1);
      if (
        prevEntry?.origin === 'input:compositionStart' &&
        lastEntry?.origin === 'input:compositionEnd'
      ) {
        const mergedEntry = {
          ...lastEntry,
          effects: [
            ...(Array.isArray(prevEntry.effects) ? prevEntry.effects : []),
            ...(Array.isArray(lastEntry.effects) ? lastEntry.effects : []),
          ],
          selectionAfter: lastEntry.selectionAfter,
          selectionBefore: prevEntry.selectionBefore,
          steps: [
            ...(Array.isArray(lastEntry.steps) ? lastEntry.steps : []),
            ...(Array.isArray(prevEntry.steps) ? prevEntry.steps : []),
          ],
        };
        hist.restore({
          ...rawJson,
          undos: [...rawJson.undos.slice(0, -2), mergedEntry],
        });
      }
    }
  };

const relocateCompositionSelection: InputHandlers['relocateCompositionSelection'] =
  (commit, nextSel, root) => {
    const afterDoc = commit.after;
    const rootChildren = root
      ? afterDoc.roots && Object.hasOwn(afterDoc.roots, root)
        ? afterDoc.roots[root]
        : []
      : afterDoc.children;
    let relocated: Point | null = null;
    let searchPath = nextSel.anchor.path;
    while (searchPath.length > 0 && !relocated) {
      const parentPath = searchPath.slice(0, -1);
      const idx = searchPath.at(-1) ?? 0;
      const siblings =
        parentPath.length === 0
          ? rootChildren
          : (() => {
              const pNode = getNodeAtDoc(afterDoc, parentPath, root);
              return pNode && isElementNode(pNode) ? pNode.children : null;
            })();
      if (siblings && siblings.length > 0) {
        if (idx > 0) {
          const prevIdx = Math.min(idx - 1, siblings.length - 1);
          relocated = findLastLeafPoint(siblings[prevIdx], [
            ...parentPath,
            prevIdx,
          ]);
        } else {
          const sib = siblings[0];
          relocated = isTextNode(sib)
            ? { offset: 0, path: [...parentPath, 0] }
            : {
                offset: 0,
                path: findFirstLeafPath(sib.children, [...parentPath, 0]),
              };
        }
        break;
      }
      searchPath = parentPath;
    }
    if (!relocated && rootChildren.length > 0) {
      relocated = { offset: 0, path: findFirstLeafPath(rootChildren, []) };
    }
    return relocated;
  };

export const trackCompositionCommit: InputHandlers['trackCompositionCommit'] = (
  ctx,
  commit,
  compSelection
) => {
  const { compLease, root, slotView, withRoot } = ctx;
  const isRemoteCommit =
    commit.meta.origin === 'remote' ||
    commit.meta.origin === 'sync:remote' ||
    commit.tags.includes('remote');
  const extractMatchingSetSelection = (
    next: Selection | null
  ): TextSelection | null => {
    if (!next || next.kind !== 'text') return null;
    const selRoot = next.root === 'main' ? undefined : next.root;
    const rawAnchorRoot = readPointRoot(next.anchor);
    const anchorRoot =
      selRoot ?? (rawAnchorRoot === 'main' ? undefined : rawAnchorRoot);
    if (anchorRoot !== root) return null;
    return {
      anchor: {
        offset: next.anchor.offset,
        path: [...next.anchor.path],
        ...(root !== undefined ? { root } : {}),
      },
      focus: {
        offset: next.focus.offset,
        path: [...next.focus.path],
        ...(root !== undefined ? { root } : {}),
      },
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    };
  };
  let nextSel: TextSelection | null = compSelection;
  for (let stepIdx = 0; stepIdx < commit.steps.length; stepIdx += 1) {
    const step = commit.steps[stepIdx];
    if (step.kind === 'setSelection') {
      if (!isRemoteCommit) {
        const explicit = extractMatchingSetSelection(step.next);
        if (explicit) nextSel = explicit;
      }
      continue;
    }
    if (!nextSel) break;
    const nextAnchor: Point | null = mapPoint(
      nextSel.anchor,
      step,
      nextSel.root
    );
    const nextFocus: Point | null = mapPoint(nextSel.focus, step, nextSel.root);
    if (!nextAnchor || !nextFocus) {
      const surviving: Point | null = nextAnchor ?? nextFocus;
      if (surviving) {
        nextSel = {
          anchor: withRoot(surviving),
          focus: withRoot(surviving),
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        };
        continue;
      }
      const relocated = relocateCompositionSelection(commit, nextSel, root);
      nextSel = relocated
        ? {
            anchor: withRoot(relocated),
            focus: withRoot(relocated),
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          }
        : null;
      if (!isRemoteCommit) {
        for (let j = stepIdx + 1; j < commit.steps.length; j += 1) {
          const later = commit.steps[j];
          if (later.kind === 'setSelection') {
            const explicit = extractMatchingSetSelection(later.next);
            if (explicit) nextSel = explicit;
          }
        }
      }
      break;
    }
    nextSel = { ...nextSel, anchor: nextAnchor, focus: nextFocus };
  }
  if (nextSel) {
    const nextBlockIdx = nextSel.anchor.path[0] ?? 0;
    if (nextBlockIdx !== compLease.blockIndex) {
      slotView.unpinBlock?.(compLease.blockIndex, 'composition');
      compLease.blockIndex = nextBlockIdx;
      slotView.pinBlock?.(nextBlockIdx, 'composition');
    }
  }
  return nextSel;
};

export const handleRichCompositionStart: InputHandlers['handleRichCompositionStart'] =
  (ctx, event) => {
    const {
      commitCollapsedSelection,
      deleteSelectionInTx,
      getActiveSelection,
      ps,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    if (!event.isTrusted || ctx.isReadOnly()) return;
    const activeSel = getActiveSelection();
    if (
      !activeSel ||
      isCollapsedSelection(activeSel) ||
      pathEquals(activeSel.anchor.path, activeSel.focus.path)
    ) {
      return;
    }
    ps.pointerDownInEditable = false;
    ps.pointerDownDragAnchor = null;
    ps.pointerDownTableAnchor = null;
    const startCommit = runTx(
      (tx: Transaction) => {
        const pt = deleteSelectionInTx(tx, activeSel, 'replace');
        const parentPath = pt.path.slice(0, -1);
        const leafIdx = pt.path.at(-1) ?? 0;
        const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
        if (parentNode && isElementNode(parentNode)) {
          const curLeaf = parentNode.children[leafIdx];
          const nextLeaf = parentNode.children[leafIdx + 1];
          if (
            curLeaf &&
            nextLeaf &&
            isTextNode(curLeaf) &&
            isTextNode(nextLeaf) &&
            sameTextLeafMarks(curLeaf, nextLeaf)
          ) {
            if (nextLeaf.text.length > 0) {
              tx.insertText(pt.path, curLeaf.text.length, nextLeaf.text, root);
            }
            tx.removeNodes(parentPath, leafIdx + 1, 1, root);
          }
        }
        commitCollapsedSelection(tx, pt);
      },
      'input:compositionStart',
      false
    );
    ctx.setCompStartedWithStartTx(startCommit !== null);
    syncSelectionToDOM(undefined, true);
  };

export const handleRichCompositionUpdate: InputHandlers['handleRichCompositionUpdate'] =
  (ctx, rawEvent) => {
    const data =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : '';
    if (data.length === 0) return;
    const { compLease, editable, getDomSel, inEditable } = ctx;
    const keepCaretAfterFirstPreedit = () => {
      ctx.setCancelPreeditCaretInput(null);
      if (ctx.isDestroyed() || !compLease.active) return;
      const domSel = getDomSel();
      if (
        !domSel?.isCollapsed ||
        domSel.anchorNode?.nodeType !== 3 ||
        !inEditable(domSel.anchorNode)
      ) {
        return;
      }
      const tn = domSel.anchorNode as globalThis.Text;
      const startOff =
        (compLease.startPoint?.offset ?? 0) +
        (tn.data.startsWith('\uFEFF') ? 1 : 0);
      const expectedOff = startOff + data.length;
      if (
        domSel.anchorOffset !== expectedOff &&
        expectedOff <= tn.data.length &&
        tn.data.slice(startOff, expectedOff) === data
      ) {
        try {
          writeDOMSelectionPoints(domSel, tn, expectedOff, tn, expectedOff, {
            collapseWhenEqual: true,
          });
        } catch {
          // Ignore DOM selection collapse errors during active composition.
        }
      }
    };
    editable.addEventListener('input', keepCaretAfterFirstPreedit, {
      once: true,
    });
    ctx.setCancelPreeditCaretInput(() => {
      editable.removeEventListener('input', keepCaretAfterFirstPreedit);
    });
  };

export const handleRichCompositionEnd: InputHandlers['handleRichCompositionEnd'] =
  (ctx, rawEvent) => {
    const {
      commitInsertText,
      deleteSelectionInTx,
      editor,
      getActiveSelection,
      getActiveTextPoint,
      getBlock,
      getExplicitStoredMarks,
      hasCmdMw,
      insertTextWithStoredMarks,
      maybeScrollForSoftKeyboard,
      resyncBlock,
      runCmdMwInTx,
      runInputRules,
      runTx,
      slotView,
      syncSelectionToDOM,
    } = ctx;
    const {
      data,
      deferredIdx,
      hadStartTx,
      trackedCompSel,
      trackedStoredMarks,
    } = rawEvent as unknown as {
      data: string;
      deferredIdx: number;
      hadStartTx: boolean;
      trackedCompSel: TextSelection | null;
      trackedStoredMarks: Readonly<Record<string, unknown>> | null;
    };
    const activeSel = trackedCompSel ?? getActiveSelection();
    const curPt = activeSel
      ? comparePoints(activeSel.anchor, activeSel.focus) <= 0
        ? activeSel.anchor
        : activeSel.focus
      : getActiveTextPoint();
    if (!curPt) return;
    const blockIdx = curPt.path[0] ?? 0;
    if (data.length === 0) {
      resyncBlock(blockIdx);
      if (deferredIdx >= 0 && trackedCompSel) {
        runTx(
          (tx: Transaction) => {
            tx.setSelection(trackedCompSel);
          },
          'input:compositionEnd',
          false
        );
      }
      syncSelectionToDOM(undefined, true);
      return;
    }
    const commitComposedText = (
      inserted: string,
      usePostMwSelection: boolean
    ): Point | null => {
      const effectiveSel = usePostMwSelection
        ? (getActiveSelection() ?? activeSel)
        : activeSel;
      const effectivePt = usePostMwSelection
        ? (getActiveTextPoint() ?? curPt)
        : curPt;
      if (!effectivePt) return null;
      const storedMarks = usePostMwSelection
        ? getExplicitStoredMarks()
        : trackedCompSel !== null
          ? trackedStoredMarks
          : editor.read.marks();
      if (storedMarks === null) {
        return commitInsertText(
          inserted,
          'input:compositionEnd',
          false,
          effectiveSel,
          effectivePt
        );
      }
      let nextCaret: Point | null = null;
      const hasRange = Boolean(
        effectiveSel && !isCollapsedSelection(effectiveSel)
      );
      const committed = runTx(
        (tx: Transaction) => {
          const pt = hasRange
            ? deleteSelectionInTx(tx, effectiveSel as TextSelection, 'replace')
            : effectivePt;
          if (!hasRange) {
            const linkExitCaret = ctx.insertTextExitingInlineLink(
              tx,
              pt,
              inserted
            );
            if (linkExitCaret) {
              nextCaret = linkExitCaret;
              return;
            }
          }
          nextCaret = insertTextWithStoredMarks(tx, pt, inserted, storedMarks);
        },
        'input:compositionEnd',
        false
      );
      return committed || ctx.getActiveOuterCmdTxDepth() > 0 ? nextCaret : null;
    };
    let caretAfter: Point | null = null;
    if (hasCmdMw('insertText')) {
      const selBeforeMw = getActiveSelection();
      let baseRan = false;
      runCmdMwInTx(
        'insertText',
        { text: data },
        (resolved: unknown) => {
          baseRan = true;
          const nextText =
            typeof resolved === 'string'
              ? resolved
              : resolved &&
                  typeof resolved === 'object' &&
                  typeof (resolved as { readonly text?: unknown }).text ===
                    'string'
                ? (resolved as { readonly text: string }).text
                : data;
          const selAfterMw = getActiveSelection();
          const selectionMovedByMw = Boolean(
            selAfterMw &&
            (!selBeforeMw ||
              !pathEquals(selAfterMw.anchor.path, selBeforeMw.anchor.path) ||
              selAfterMw.anchor.offset !== selBeforeMw.anchor.offset ||
              !pathEquals(selAfterMw.focus.path, selBeforeMw.focus.path) ||
              selAfterMw.focus.offset !== selBeforeMw.focus.offset)
          );
          caretAfter = commitComposedText(nextText, selectionMovedByMw);
          return caretAfter;
        },
        {
          merge: false,
          origin: 'input:compositionEnd',
          tags: ['semantic-command'],
        }
      );
      if (!baseRan) caretAfter = getActiveTextPoint();
    } else {
      caretAfter = commitComposedText(data, false);
    }
    if (hadStartTx && caretAfter) mergeCompositionStartHistory(editor);
    if (caretAfter) runInputRules(caretAfter);
    if (!caretAfter) {
      resyncBlock(blockIdx);
      syncSelectionToDOM();
    } else {
      const resyncIdx = caretAfter.path[0] ?? blockIdx;
      const blockNode = getBlock(resyncIdx);
      const blockEl = slotView.getBlockElement(resyncIdx);
      const isSinglePlainLeaf =
        blockNode &&
        isElementNode(blockNode) &&
        blockNode.children.length === 1 &&
        isTextNode(blockNode.children[0]) &&
        Object.keys(blockNode.children[0]).length === 1;
      if (
        (isSinglePlainLeaf && blockEl && blockEl.childNodes.length > 1) ||
        (blockNode && isElementNode(blockNode) && blockNode.children.length > 1)
      ) {
        resyncBlock(resyncIdx);
        syncSelectionToDOM();
      } else if (deferredIdx >= 0) {
        syncSelectionToDOM();
      }
    }
    maybeScrollForSoftKeyboard();
  };

export const handleOnInputFallbackRich: InputHandlers['handleOnInputFallbackRich'] =
  (ctx, rawEvent, pendingNonCancel) => {
    const {
      ORIGIN_INSERT,
      applyTextInsertWithMw,
      clearNonTextDomSelection,
      commitCollapsedSelection,
      compLease,
      editable,
      editor,
      findEnclosingVoidPath,
      getActiveSelection,
      getActiveTextPoint,
      getBlock,
      getDomSel,
      getExplicitStoredMarks,
      getSelectionHintIdx,
      hasCmdMw,
      inEditable,
      isForeign,
      isPointOrSelectionReadOnly,
      isSessionBound,
      maybeScrollForSoftKeyboard,
      resyncBlock,
      root,
      runCmdMwInTx,
      runInputRules,
      runTx,
      scheduleCaretReveal,
      setCachedDomSel,
      syncSelectionToDOM,
    } = ctx;
    const repairRejectedInputDom = (
      primaryBlockIdx: number | null,
      sel?: TextSelection | null,
      forceSelectionSync = false
    ) => {
      const repaired = new Set<number>();
      const repairIdx = (idx: number | null | undefined) => {
        if (typeof idx === 'number' && !repaired.has(idx)) {
          repaired.add(idx);
          resyncBlock(idx);
        }
      };
      repairIdx(primaryBlockIdx);
      repairIdx(sel?.anchor.path[0]);
      repairIdx(sel?.focus.path[0]);
      if (repaired.size > 0) {
        if (forceSelectionSync) setCachedDomSel(null, 0, null, 0);
        syncSelectionToDOM(undefined, forceSelectionSync);
      }
    };

    if (pendingNonCancel) {
      if (
        !compLease.active &&
        !ctx.isReadOnly() &&
        isSessionBound(
          pendingNonCancel.boundSession,
          pendingNonCancel.boundEpoch
        )
      ) {
        const activeSel = getActiveSelection();
        const effectiveSel = pendingNonCancel.targetRange ?? activeSel;
        const effectiveIsRange =
          effectiveSel !== null && !isCollapsedSelection(effectiveSel);
        const basePt = pendingNonCancel.targetRange
          ? pendingNonCancel.targetRange.anchor
          : getActiveTextPoint();
        const domAnchor = getDomSel()?.anchorNode ?? null;
        const domBlockEl =
          domAnchor && inEditable(domAnchor)
            ? findEnclosingBlockEl(editable, domAnchor, getSelectionHintIdx())
            : null;
        const fallbackBlockIdx =
          (domBlockEl && typeof domBlockEl.__edBlockIdx === 'number'
            ? domBlockEl.__edBlockIdx
            : null) ??
          basePt?.path[0] ??
          effectiveSel?.anchor.path[0] ??
          null;
        if (
          (effectiveIsRange || basePt) &&
          !isPointOrSelectionReadOnly(effectiveSel, basePt) &&
          !(!effectiveIsRange && basePt && findEnclosingVoidPath(basePt.path))
        ) {
          const caretAfter = applyTextInsertWithMw(
            pendingNonCancel.data,
            effectiveSel,
            basePt,
            getExplicitStoredMarks()
          );
          if (caretAfter) {
            resyncBlock(caretAfter.path[0]);
            runInputRules(caretAfter);
            setCachedDomSel(null, 0, null, 0);
            syncSelectionToDOM(undefined, true);
            scheduleCaretReveal();
            maybeScrollForSoftKeyboard();
          } else {
            repairRejectedInputDom(fallbackBlockIdx, effectiveSel, true);
          }
        } else {
          repairRejectedInputDom(fallbackBlockIdx, effectiveSel, true);
        }
      }
      return;
    }
    if (
      ctx.isIgnoredNonTextComposition() ||
      ctx.isRecentlyIgnoredNonTextComposition() ||
      (!compLease.active &&
        editor.read.selection() !== null &&
        editor.read.selection()?.kind !== 'text')
    ) {
      if (!isForeign(rawEvent.target)) clearNonTextDomSelection(true);
      return;
    }
    if (
      ctx.getLastBeforeInputHandled() ||
      compLease.active ||
      ctx.isReadOnly() ||
      isForeign(rawEvent.target)
    ) {
      return;
    }
    const inputEv = rawEvent as InputEvent;
    const evType =
      typeof inputEv.inputType === 'string' ? inputEv.inputType : '';
    if (
      evType &&
      evType !== 'insertText' &&
      evType !== 'insertReplacementText'
    ) {
      return;
    }
    const data = typeof inputEv.data === 'string' ? inputEv.data : null;
    const domSel = getDomSel();
    const activeSel = getActiveSelection();
    const activePt = getActiveTextPoint();
    const anchorNode = domSel?.anchorNode ?? null;
    const blockEl =
      anchorNode && inEditable(anchorNode)
        ? findEnclosingBlockEl(editable, anchorNode, getSelectionHintIdx())
        : null;
    const blockIdx =
      blockEl && typeof blockEl.__edBlockIdx === 'number'
        ? blockEl.__edBlockIdx
        : null;
    if (isPointOrSelectionReadOnly(activeSel, activePt)) {
      repairRejectedInputDom(blockIdx ?? activePt?.path[0] ?? null, activeSel);
      return;
    }
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    if (isRange && data !== null) {
      const caretAfter = applyTextInsertWithMw(
        data,
        activeSel,
        null,
        editor.read.marks()
      );
      if (caretAfter) {
        resyncBlock(caretAfter.path[0]);
        runInputRules(caretAfter);
        syncSelectionToDOM();
      } else {
        repairRejectedInputDom(blockIdx, activeSel);
      }
      return;
    }
    if (blockEl && blockIdx !== null) {
      const blockNode = getBlock(blockIdx);
      if (
        blockNode &&
        isElementNode(blockNode) &&
        blockNode.children.length === 1 &&
        isTextNode(blockNode.children[0])
      ) {
        const modelText = blockNode.children[0].text;
        const domText = collectOwnLeafTextNodes(blockEl)
          .map((t) => t.data.replaceAll('\uFEFF', ''))
          .join('');
        if (modelText.endsWith('\n') && domText === `${modelText}\n`) return;
        if (domText !== modelText) {
          const {
            insert: insStr,
            prefix,
            remLen: delLen,
          } = computeTextDiff(modelText, domText);
          const path: Path = [blockIdx, 0];
          const caretAfter: Point = { offset: prefix + insStr.length, path };
          const applyDiff = () =>
            runTx((tx: Transaction) => {
              if (delLen > 0) tx.deleteText(path, prefix, delLen, root);
              if (insStr.length > 0) tx.insertText(path, prefix, insStr, root);
              commitCollapsedSelection(tx, caretAfter);
            }, ORIGIN_INSERT);
          const committed =
            insStr.length > 0 && hasCmdMw('insertText')
              ? runCmdMwInTx('insertText', { text: insStr }, applyDiff, {
                  origin: ORIGIN_INSERT,
                  tags: ['semantic-command'],
                }).committed
              : applyDiff();
          if (committed) {
            resyncBlock(blockIdx);
            runInputRules(caretAfter);
            syncSelectionToDOM();
          } else {
            repairRejectedInputDom(blockIdx, activeSel);
          }
          return;
        }
      }
    }
    if (data !== null && data.length > 0 && activePt) {
      const caretAfter = applyTextInsertWithMw(data, activeSel, activePt, null);
      if (caretAfter) {
        resyncBlock(caretAfter.path[0]);
        runInputRules(caretAfter);
        syncSelectionToDOM();
      } else {
        repairRejectedInputDom(blockIdx ?? activePt.path[0], activeSel);
      }
    }
  };
