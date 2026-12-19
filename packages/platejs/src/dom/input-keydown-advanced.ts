import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  HOOK_INTERCEPT_TX,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
import { usesAppleDOMHotkeys } from './hotkeys';
import type { InputPointerState } from './input-pointer-drag';
import { ensureDomRichModule, getDomRichModule } from './input-rich-registry';
import { getDomTableModule } from './input-table-registry';
import type { DOMSyncTrack, MountedBlockSlotView } from './types';

export interface InputKeydownAdvancedContext {
  readonly ORIGIN_INSERT: string;
  readonly clearNonTextDomSelection: (clearDom?: boolean) => void;
  readonly codePointStep: (
    text: string,
    offset: number,
    forward: boolean
  ) => number;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitObjectNodeSelection: (
    tx: Transaction,
    blockPath: Path
  ) => void;
  readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
  readonly deleteRangeTx: (sel: TextSelection, origin: string) => void;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteTextTx: (
    path: Path,
    offset: number,
    length: number,
    nextCaret: Point,
    origin: string,
    merge: boolean
  ) => void;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly fromDOMPoint: (
    editable: HTMLElement,
    getBlock: (index: number) => Descendant | null,
    domNode: Node,
    domOffset: number,
    hintIdx?: number
  ) => Point | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getActiveTextPoint: () => Point | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getMemberEdgePoint: (
    memberIdx: number,
    atEnd: boolean
  ) => Point | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly hasActiveProjectedViewSelection: () => boolean;
  readonly hasCmdMw: (name: string) => boolean;
  readonly hasEqualTextMarks: (a: TextNode, b: TextNode) => boolean;
  readonly inEditable: (node: Node) => boolean;
  readonly insertParagraphAfterVoid: (voidPath: Path, origin: string) => void;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isIgnoredNonTextComposition: () => boolean;
  readonly isInlineTypeName: (
    type: string,
    isSchemaInline: (t: string) => boolean
  ) => boolean;
  readonly isObjectBlock: (node: Descendant | null | undefined) => boolean;
  readonly isPathInsideHiddenSkipBoundary: (path: Path) => boolean;
  readonly isPathInsidePrefix: (path: Path, prefix: Path) => boolean;
  readonly isPointOrSelectionReadOnly: (
    sel: TextSelection | null,
    pt?: Point | null
  ) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isRecentlyIgnoredNonTextComposition: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isSetRoot: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableRowNode: (node: Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: ElementNode) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly markBeforeInputHandled: () => void;
  readonly nextSiblingPath: (path: Path, delta?: number) => Path;
  readonly performInsertLineBreak: (
    isRange: boolean,
    activeSel: TextSelection | null
  ) => void;
  readonly ps: InputPointerState;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly root: string | undefined;
  readonly runCmdMwInTx: <T>(
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => T,
    meta: {
      readonly merge?: boolean;
      readonly origin: string;
      readonly tags?: readonly string[];
    }
  ) => { readonly committed: unknown; readonly result: T | undefined };
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => Commit | null;
  readonly scheduleCaretReveal: () => void;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly clearAndroidCtrlState: () => void;
  readonly compLease: { readonly active: boolean };
  readonly getCachedDomSel: () => {
    readonly aNode: Node | null;
    readonly aOff: number;
    readonly fNode: Node | null;
    readonly fOff: number;
  };
  readonly getPendingAndroidCtrlDelete: () => {
    readonly inputType: string;
  } | null;
  readonly handleCharDelete: (
    forward: boolean,
    sel: TextSelection | null,
    isRange: boolean
  ) => void;
  readonly hasExternalTextHeldSelection: () => boolean;
  readonly hasUnmountedVirtualizedSelection: () => boolean;
  readonly isAndroid: boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  readonly shouldGuardProjectedSelection: (
    domSel: globalThis.Selection | null
  ) => boolean;
  readonly withRoot: (pt: Point) => Point;
}

export interface InputKeydownAdvancedController {
  readonly deleteVoidPaths: (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ) => boolean;
  readonly handleBeforeInputNonText: (
    event: InputEvent,
    rawCurSel: Selection
  ) => void;
  readonly handleBeforeInputTranspose: (
    event: InputEvent,
    isRange: boolean
  ) => void;
  readonly handleBeforeInputWordLineDelete: (
    event: InputEvent,
    inputType: string,
    activeSel: TextSelection | null,
    isRange: boolean,
    beforeInputTargetRange: TextSelection | null
  ) => void;
  readonly handleKeyDownPost: (
    event: KeyboardEvent,
    isApple: boolean,
    getLiveOrActiveTextPoint: () => Point | null
  ) => void;
  readonly onKeyUpEditable: (rawEvent: Event) => void;
  readonly runDeferredAndroidCtrlDelete: (deferredType: string) => void;
  readonly handleKeyDownPre: (
    event: KeyboardEvent,
    isApple: boolean,
    getLiveOrActiveTextPoint: () => Point | null
  ) => void;
}

const BIDI_RTL_RE =
  /[\u0590-\u08FF\u200F\u202B\u202E\uFB1D-\uFDFF\uFE70-\uFEFC]/;
export const isKeyUpNavKey = (k: string): boolean =>
  k === 'Home' || k === 'End' || k.startsWith('Arrow') || k.startsWith('Page');

function findWordBackwardStart(text: string, offset: number): number {
  let i = offset;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
}

export function createInputKeydownAdvancedController(
  ctx: InputKeydownAdvancedContext
): InputKeydownAdvancedController {
  const {
    ORIGIN_INSERT,
    clearNonTextDomSelection,
    codePointStep,
    commitCollapsedSelection,
    comparePoints,
    deleteRangeTx,
    deleteTextTx,
    doc,
    editable,
    editor,
    findEnclosingTableCellPath,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    fromDOMPoint,
    getActiveSelection,
    getActiveTextPoint,
    getBlock,
    getDefaultParagraphType,
    getDomSel,
    getSelectionHintIdx,
    hasActiveProjectedViewSelection,
    hasCmdMw,
    inEditable,
    insertParagraphAfterVoid,
    isCollapsedSelection,
    isForeign,
    isInlineTypeName,
    isObjectBlock,
    isPointOrSelectionReadOnly,
    isSchemaInline,
    isSetRoot,
    isTableCellNode,
    isTableRowNode,
    isVoidBlock,
    markBeforeInputHandled,
    performInsertLineBreak,
    ps,
    readNode,
    resolveBlockPathForPoint,
    root,
    runCmdMwInTx,
    runTx,
    scheduleCaretReveal,
    slotView,
    syncSelectionToDOM,
    withRoot,
  } = ctx;

  const isResettableHeading = (node: Descendant | null): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      (node.type === 'heading' || /^h[1-6]$/.test(node.type))
    );

  const runWithDeleteMw = (
    direction: 'backward' | 'forward',
    unit: 'character' | 'line' | 'word',
    origin: string,
    merge: boolean,
    fn: () => void
  ) => {
    if (hasCmdMw('delete')) {
      runCmdMwInTx('delete', { direction, unit }, fn, {
        merge,
        origin,
        tags: ['semantic-command'],
      });
      syncSelectionToDOM();
    } else {
      fn();
    }
  };

  const deleteLineForwardAt = (
    pt: Point,
    origin: string,
    resetHeading: boolean
  ): boolean => {
    const blockPath = pt.path.slice(0, -1);
    const blockNode = readNode(blockPath);
    const leaf = readNode(pt.path);
    if (!blockNode || !isElementNode(blockNode) || !leaf || !isTextNode(leaf)) {
      return false;
    }
    const leafIdx = pt.path.at(-1) ?? 0;
    const tailLen = leaf.text.length - pt.offset;
    const trailingSibs = blockNode.children.length - 1 - leafIdx;
    if (tailLen <= 0 && trailingSibs <= 0) return false;
    const becomesEmpty =
      resetHeading &&
      leafIdx === 0 &&
      pt.offset === 0 &&
      blockNode.children.length >= 1;
    runTx((tx) => {
      if (trailingSibs > 0) {
        tx.removeNodes(blockPath, leafIdx + 1, trailingSibs, root);
      }
      if (tailLen > 0) {
        tx.deleteText(pt.path, pt.offset, tailLen, root);
      }
      if (becomesEmpty && isResettableHeading(blockNode)) {
        tx.setNodeProps(
          blockPath,
          {
            ...(blockNode.level !== undefined ? { level: undefined } : {}),
            type: 'paragraph',
          },
          root
        );
      }
      commitCollapsedSelection(tx, pt);
    }, origin);
    return true;
  };

  const deleteVoidPaths = (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ): boolean => {
    const rich = getDomRichModule();
    if (rich) return rich.deleteVoidPathsRich(ctx, paths, forward, origin);
    const valid = paths
      .filter((p) => p.length > 0 && readNode(p) !== null)
      .sort((a, b) => pathCompare(b, a));
    if (valid.length === 0) return false;
    const defaultParaType = getDefaultParagraphType();
    const committed = runTx((tx) => {
      for (const p of valid) {
        tx.removeNodes(p.slice(0, -1), p.at(-1) ?? 0, 1, root);
      }
      const val = tx.getValue();
      const rootNodes = root
        ? val.roots && Object.hasOwn(val.roots, root)
          ? val.roots[root]
          : []
        : val.children;
      if (rootNodes.length === 0) {
        if ((editor.kit.hookMask & HOOK_INTERCEPT_TX) === 0) {
          tx.insertNodes(
            [],
            0,
            [{ children: [{ text: '' }], type: defaultParaType }],
            root
          );
        }
        commitCollapsedSelection(tx, { offset: 0, path: [0, 0] });
      } else {
        const lastIdx = valid.at(-1)?.[0] ?? 0;
        const nextIdx = Math.min(
          !forward && lastIdx > 0 ? lastIdx - 1 : lastIdx,
          rootNodes.length - 1
        );
        commitCollapsedSelection(
          tx,
          !forward && lastIdx > 0
            ? findLastLeafPoint(rootNodes[nextIdx], [nextIdx])
            : {
                offset: 0,
                path: isElementNode(rootNodes[nextIdx])
                  ? findFirstLeafPath(rootNodes[nextIdx].children, [nextIdx])
                  : [nextIdx],
              }
        );
      }
    }, origin);
    return committed !== null;
  };

  const handleLineBackwardDelete = (
    origin: string,
    activeSel: TextSelection | null,
    isRange: boolean
  ): boolean => {
    if (isRange && activeSel) {
      deleteRangeTx(activeSel, origin);
      return true;
    }
    const domSel = getDomSel();
    const pt =
      (domSel?.isCollapsed &&
      domSel.focusNode &&
      inEditable(domSel.focusNode) &&
      !isForeign(domSel.focusNode)
        ? fromDOMPoint(
            editable,
            getBlock,
            domSel.focusNode,
            domSel.focusOffset,
            getSelectionHintIdx()
          )
        : null) ?? getActiveTextPoint();
    if (!pt) return false;
    const leaf = readNode(pt.path);

    // At the start of a soft-break line (immediately after '\n'), delete only that '\n'.
    if (
      leaf &&
      isTextNode(leaf) &&
      pt.offset > 0 &&
      leaf.text[pt.offset - 1] === '\n'
    ) {
      deleteTextTx(
        pt.path,
        pt.offset - 1,
        1,
        { offset: pt.offset - 1, path: pt.path },
        origin,
        false
      );
      return true;
    }

    const blockPath = resolveBlockPathForPoint(pt);
    const blockNode = readNode(blockPath);
    if (!blockNode || !isElementNode(blockNode)) return false;

    const softLineStartInLeaf =
      leaf && isTextNode(leaf) && pt.offset > 0
        ? leaf.text.lastIndexOf('\n', pt.offset - 1) + 1
        : 0;

    let lineStartPt: Point | null =
      getDomRichModule()?.probeDomLineStartForBackwardDelete(
        ctx,
        pt,
        blockPath,
        softLineStartInLeaf
      ) ?? null;

    if (!lineStartPt) {
      if (leaf && isTextNode(leaf) && softLineStartInLeaf > 0) {
        lineStartPt = { offset: softLineStartInLeaf, path: pt.path };
      } else {
        lineStartPt = {
          offset: 0,
          path: findFirstLeafPath(blockNode.children, blockPath),
        };
      }
    }

    if (comparePoints(lineStartPt, pt) >= 0) return false;
    if (pathEquals(lineStartPt.path, pt.path)) {
      deleteTextTx(
        pt.path,
        lineStartPt.offset,
        pt.offset - lineStartPt.offset,
        lineStartPt,
        origin,
        false
      );
    } else {
      deleteRangeTx(
        {
          anchor: lineStartPt,
          focus: pt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        },
        origin
      );
    }
    return true;
  };

  const handleBeforeInputNonText = (
    event: InputEvent,
    rawCurSel: Selection
  ) => {
    if (rawCurSel && rawCurSel.kind !== 'text') {
      // native-override: non-text node or grid selection owns editing mutations instead of native contenteditable DOM edits
      event.preventDefault();
      if (
        ctx.isIgnoredNonTextComposition() ||
        ctx.isRecentlyIgnoredNonTextComposition() ||
        event.isComposing ||
        event.inputType === 'insertCompositionText' ||
        event.inputType === 'insertFromComposition' ||
        event.inputType === 'deleteCompositionText'
      ) {
        markBeforeInputHandled();
        clearNonTextDomSelection(event.inputType === 'insertFromComposition');
        return;
      }
      if (
        rawCurSel.kind === 'node' &&
        (event.inputType === 'deleteContentBackward' ||
          event.inputType === 'deleteContentForward')
      ) {
        const forward = event.inputType === 'deleteContentForward';
        deleteVoidPaths(
          rawCurSel.paths,
          forward,
          forward ? 'input:deleteForward' : 'input:deleteBackward'
        );
      } else if (
        rawCurSel.kind === 'node' &&
        rawCurSel.paths.length > 0 &&
        !isSetRoot() &&
        (event.inputType === 'insertText' ||
          event.inputType === 'insertReplacementText')
      ) {
        const data = event.data ?? '';
        if (data.length > 0) {
          const defaultParaType = getDefaultParagraphType();
          const selPath =
            rawCurSel.paths.length === 1 ? rawCurSel.paths[0] : null;
          const selNode = selPath ? readNode(selPath) : null;
          const parentPath =
            selPath && selPath.length > 1 ? selPath.slice(0, -1) : null;
          const parentNode = parentPath ? readNode(parentPath) : null;
          const isContainerDisallowingParaInParent = Boolean(
            selPath &&
            selNode &&
            isElementNode(selNode) &&
            !isVoidBlock(selNode) &&
            parentNode &&
            isElementNode(parentNode) &&
            (!editor.kit.schema.allowsElementType(
              parentNode.type,
              defaultParaType
            ) ||
              parentNode.type === 'columnGroup' ||
              parentNode.type === 'column_group' ||
              isTableRowNode(parentNode))
          );
          const applyNodeTextReplace = (textToInsert: string) =>
            runTx((tx) => {
              if (
                isContainerDisallowingParaInParent &&
                selPath &&
                selNode &&
                isElementNode(selNode)
              ) {
                tx.insertNodes(
                  selPath,
                  0,
                  [
                    {
                      children: [{ text: textToInsert }],
                      type: defaultParaType,
                    },
                  ],
                  root
                );
                if (selNode.children.length > 0) {
                  tx.removeNodes(selPath, 1, selNode.children.length, root);
                }
                commitCollapsedSelection(tx, {
                  offset: textToInsert.length,
                  path: [...selPath, 0, 0],
                });
                return;
              }
              tx.slice.replace(
                {
                  content: [
                    {
                      children: [{ text: textToInsert }],
                      type: defaultParaType,
                    },
                  ],
                  openEnd: 0,
                  openStart: 0,
                },
                root !== undefined ? { root } : undefined
              );
            }, 'input:insertText');
          const committed = hasCmdMw('insertText')
            ? runCmdMwInTx(
                'insertText',
                { text: data },
                (resolved) => {
                  const nextText =
                    typeof resolved === 'string'
                      ? resolved
                      : resolved &&
                          typeof resolved === 'object' &&
                          typeof (resolved as { readonly text?: unknown })
                            .text === 'string'
                        ? (resolved as { readonly text: string }).text
                        : data;
                  return applyNodeTextReplace(nextText);
                },
                {
                  merge: false,
                  origin: ORIGIN_INSERT,
                  tags: ['semantic-command'],
                }
              ).committed
            : applyNodeTextReplace(data);
          if (committed) {
            markBeforeInputHandled();
            syncSelectionToDOM();
          }
        }
      } else {
        markBeforeInputHandled();
        clearNonTextDomSelection();
      }
    }
  };

  const handleBeforeInputWordLineDelete = (
    event: InputEvent,
    inputType: string,
    activeSel: TextSelection | null,
    isRange: boolean,
    beforeInputTargetRange: TextSelection | null
  ) => {
    const rich = getDomRichModule();
    if (rich) {
      rich.handleBeforeInputWordLineDeleteRich(
        ctx,
        event,
        inputType,
        activeSel,
        isRange,
        beforeInputTargetRange,
        runWithDeleteMw,
        deleteLineForwardAt,
        handleLineBackwardDelete
      );
      return;
    }
    // native-override: run model word/line deletion transaction instead of browser DOM mutation
    event.preventDefault();
    markBeforeInputHandled();
    const origin = `input:${inputType}`;
    if (isRange && activeSel) {
      deleteRangeTx(activeSel, origin);
      return;
    }
    const pt = getActiveTextPoint();
    if (!pt || inputType === 'deleteByCut') return;
    if (inputType.includes('LineBackward')) {
      handleLineBackwardDelete(origin, activeSel, isRange);
    } else if (inputType.includes('LineForward')) {
      deleteLineForwardAt(pt, origin, true);
    } else if (inputType === 'deleteWordBackward') {
      const leaf = readNode(pt.path);
      if (leaf && isTextNode(leaf) && pt.offset > 0) {
        const startOff = findWordBackwardStart(leaf.text, pt.offset);
        if (pt.offset > startOff) {
          deleteTextTx(
            pt.path,
            startOff,
            pt.offset - startOff,
            { offset: startOff, path: pt.path },
            origin,
            true
          );
        }
      }
    }
  };

  const handleBeforeInputTranspose = (event: InputEvent, isRange: boolean) => {
    if (event.inputType === 'insertTranspose') {
      const rich = getDomRichModule();
      if (rich) {
        rich.handleBeforeInputTranspose(ctx, event, isRange);
      } else {
        void ensureDomRichModule();
      }
    }
  };

  const handleKeyDownPre = (
    event: KeyboardEvent,
    isApple: boolean,
    _getLiveOrActiveTextPoint: () => Point | null
  ) => {
    if (
      event.defaultPrevented ||
      (!event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key.length === 1)
    ) {
      return;
    }
    if (
      !ctx.isReadOnly() &&
      isApple &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'o'
    ) {
      const rich = getDomRichModule();
      if (rich?.handleMacOpenLine(ctx, event)) {
        return;
      }
      if (!rich) void ensureDomRichModule();
    }
    const isMacLineStart =
      isApple &&
      !event.metaKey &&
      !event.altKey &&
      event.ctrlKey &&
      event.key.toLowerCase() === 'a';
    const isMacLineEnd =
      isApple &&
      !event.metaKey &&
      !event.altKey &&
      event.ctrlKey &&
      event.key.toLowerCase() === 'e';
    if (
      !event.defaultPrevented &&
      ((!event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === 'Home' || event.key === 'End')) ||
        isMacLineStart ||
        isMacLineEnd)
    ) {
      const domSel = getDomSel();
      const isEnd = event.key === 'End' || isMacLineEnd;
      const activeSel = getActiveSelection();
      const toPt = (
        n: Node | null | undefined,
        o: number,
        h: number | undefined
      ) =>
        n && inEditable(n) && !isForeign(n)
          ? fromDOMPoint(editable, getBlock, n, o, h)
          : null;
      const liveFocusPt = domSel
        ? toPt(domSel.focusNode, domSel.focusOffset, getSelectionHintIdx())
        : null;
      const liveAnchorPt = domSel
        ? toPt(
            domSel.anchorNode,
            domSel.anchorOffset,
            liveFocusPt?.path[0] ?? getSelectionHintIdx()
          )
        : null;
      const effectiveFocus = liveFocusPt ?? activeSel?.focus ?? null;
      const effectiveAnchor =
        liveAnchorPt ?? activeSel?.anchor ?? effectiveFocus;
      const focusBlockPath = effectiveFocus
        ? resolveBlockPathForPoint(effectiveFocus)
        : null;
      const focusBlockNode = focusBlockPath ? readNode(focusBlockPath) : null;
      const moved =
        getDomRichModule()?.handleBidiHomeEnd(
          ctx,
          event,
          isEnd,
          effectiveFocus,
          focusBlockNode,
          activeSel
        ) ?? false;
      if (
        !moved &&
        effectiveFocus &&
        effectiveAnchor &&
        focusBlockPath &&
        focusBlockNode
      ) {
        const findSoftBreakEdge = (
          node: Descendant,
          path: Path,
          fromEnd: boolean
        ): Point | null => {
          let hit: Point | null = null;
          const walk = (cur: Descendant, p: Path): boolean => {
            if (isTextNode(cur)) {
              const cmp = pathCompare(p, effectiveFocus.path);
              if (fromEnd) {
                if (cmp < 0) return false;
                const nl = cur.text.indexOf(
                  '\n',
                  cmp === 0 ? effectiveFocus.offset : 0
                );
                if (nl !== -1) {
                  hit = { offset: nl, path: p };
                  return true;
                }
              } else {
                if (cmp > 0) return true;
                const end = cmp === 0 ? effectiveFocus.offset : cur.text.length;
                const nl = cur.text.lastIndexOf('\n', end - 1);
                if (end > 0 && nl !== -1) hit = { offset: nl + 1, path: p };
              }
              return false;
            }
            for (let i = 0; i < cur.children.length; i += 1) {
              if (walk(cur.children[i], [...p, i])) return true;
            }
            return false;
          };
          walk(node, path);
          return hit;
        };
        const edgePt =
          findSoftBreakEdge(focusBlockNode, focusBlockPath, isEnd) ??
          (isEnd
            ? findLastLeafPoint(focusBlockNode, focusBlockPath)
            : {
                offset: 0,
                path: isElementNode(focusBlockNode)
                  ? findFirstLeafPath(focusBlockNode.children, focusBlockPath)
                  : focusBlockPath,
              });
        if (edgePt) {
          // native-override: move caret to computed soft-break or block edge in model instead of browser line navigation
          event.preventDefault();
          const nextAnchor = event.shiftKey ? effectiveAnchor : edgePt;
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: withRoot(nextAnchor),
                focus: withRoot(edgePt),
                kind: 'text',
                ...(root && root !== 'main' ? { root } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
          syncSelectionToDOM(undefined, true);
        }
      }
    }
  };

  const handleKeyDownPost = (
    event: KeyboardEvent,
    isApple: boolean,
    getLiveOrActiveTextPoint: () => Point | null
  ) => {
    if (event.defaultPrevented || event.key.length === 1) return;
    if (
      !ctx.isReadOnly() &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      event.key === 'Backspace'
    ) {
      const pt = getLiveOrActiveTextPoint();
      if (pt) {
        const leaf = readNode(pt.path);
        if (leaf && isTextNode(leaf) && pt.offset > 0) {
          const startOff = findWordBackwardStart(leaf.text, pt.offset);
          const delLen = pt.offset - startOff;
          if (delLen > 0) {
            // native-override: delete word backward via model transaction so marks and command middleware stay consistent
            event.preventDefault();
            runWithDeleteMw(
              'backward',
              'word',
              'input:deleteWordBackward',
              true,
              () =>
                deleteTextTx(
                  pt.path,
                  startOff,
                  delLen,
                  { offset: startOff, path: pt.path },
                  'input:deleteWordBackward',
                  true
                )
            );
            return;
          }
        }
      }
    }
    if (
      !ctx.isReadOnly() &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'Backspace' &&
      usesAppleDOMHotkeys(editable.ownerDocument)
    ) {
      // native-override: macOS Cmd+Backspace deletes to line start via model transaction instead of native DOM deletion
      event.preventDefault();
      const activeSel = getActiveSelection();
      const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
      runWithDeleteMw(
        'backward',
        'line',
        'input:deleteSoftLineBackward',
        false,
        () =>
          handleLineBackwardDelete(
            'input:deleteSoftLineBackward',
            activeSel,
            isRange
          )
      );
      return;
    }
    if (
      isSetRoot() &&
      isKeyUpNavKey(event.key) &&
      getDomRichModule()?.handleSetRootMemberArrow(ctx, event)
    ) {
      return;
    }
    if (
      !event.altKey &&
      !isSetRoot() &&
      ((event.metaKey &&
        !event.ctrlKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')) ||
        (event.ctrlKey &&
          !event.metaKey &&
          (event.key === 'Home' || event.key === 'End')))
    ) {
      const toEnd = event.key === 'ArrowDown' || event.key === 'End';
      const children = editor.read.children(root);
      if (children.length > 0) {
        const lastChild = children.at(-1);
        const edgePt: Point =
          toEnd && lastChild
            ? findLastLeafPoint(lastChild, [children.length - 1])
            : {
                offset: 0,
                path: isElementNode(children[0])
                  ? findFirstLeafPath(children[0].children, [0])
                  : [0],
              };
        const activeSel = getActiveSelection();
        const nextAnchor =
          event.shiftKey && activeSel ? activeSel.anchor : edgePt;
        // native-override: jump selection to document start or end in model across virtualized or multi-block content
        event.preventDefault();
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: withRoot(nextAnchor),
              focus: withRoot(edgePt),
              kind: 'text',
              ...(root && root !== 'main' ? { root } : {}),
            });
          },
          { origin: 'dom:selection', save: false }
        );
        syncSelectionToDOM();
        return;
      }
    }
    if (
      !ctx.isReadOnly() &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key === 'Enter'
    ) {
      const rawSel = editor.read.selection();
      if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
        const lastPath = rawSel.paths.at(-1);
        if (lastPath) {
          const lastNode = readNode(lastPath);
          if (lastPath.length === 1 || isObjectBlock(lastNode)) {
            // native-override: Enter on selected object or block node inserts trailing paragraph through model transaction
            event.preventDefault();
            insertParagraphAfterVoid(
              lastPath,
              event.shiftKey ? 'input:insertLineBreak' : 'input:insertParagraph'
            );
            return;
          }
        }
      }
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const voidPath = findEnclosingVoidPath(sel.anchor.path);
        if (
          voidPath &&
          voidPath.length === 1 &&
          !isInlineTypeName(
            (readNode(voidPath) as ElementNode | null)?.type ?? '',
            isSchemaInline
          )
        ) {
          // native-override: Enter inside void block inserts trailing paragraph through model instead of mutating void DOM
          event.preventDefault();
          insertParagraphAfterVoid(
            voidPath,
            event.shiftKey ? 'input:insertLineBreak' : 'input:insertParagraph'
          );
          return;
        }
      }
      if (event.shiftKey) {
        const activePt = getActiveTextPoint();
        if ((sel || activePt) && !isPointOrSelectionReadOnly(sel, activePt)) {
          // native-override: Shift+Enter inserts soft newline through model transaction on keydown
          event.preventDefault();
          performInsertLineBreak(
            sel !== null && !isCollapsedSelection(sel),
            sel
          );
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      !ctx.isReadOnly() &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'Backspace' || event.key === 'Delete')
    ) {
      const forward = event.key === 'Delete';
      const origin = forward ? 'input:deleteForward' : 'input:deleteBackward';
      const rawSel = editor.read.selection();
      if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
        // native-override: Backspace or Delete on node selection removes selected nodes through model transaction
        event.preventDefault();
        if (hasCmdMw('delete')) {
          runCmdMwInTx(
            'delete',
            { direction: forward ? 'forward' : 'backward', unit: 'character' },
            () => deleteVoidPaths(rawSel.paths, forward, origin),
            { merge: false, origin, tags: ['semantic-command'] }
          );
        } else {
          deleteVoidPaths(rawSel.paths, forward, origin);
        }
        syncSelectionToDOM();
        return;
      }
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const voidPath = findEnclosingVoidPath(sel.anchor.path);
        if (voidPath) {
          // native-override: Backspace or Delete on collapsed selection inside void deletes void node in model
          event.preventDefault();
          if (hasCmdMw('delete')) {
            runCmdMwInTx(
              'delete',
              {
                direction: forward ? 'forward' : 'backward',
                unit: 'character',
              },
              () => deleteVoidPaths([voidPath], forward, origin),
              { merge: false, origin, tags: ['semantic-command'] }
            );
          } else {
            deleteVoidPaths([voidPath], forward, origin);
          }
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.shiftKey &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown')
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const isVertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
        const isForward =
          event.key === 'ArrowRight' || event.key === 'ArrowDown';
        const { focus } = sel;
        const leaf = readNode(focus.path);
        const parentPath = focus.path.slice(0, -1);
        const leafIdx = focus.path.at(-1) ?? 0;
        const parentNode = readNode(parentPath);
        let nextFocus: Point | null = null;
        const richShift = getDomRichModule()?.handleRichShiftArrowKeyDown(
          ctx,
          event,
          sel
        );
        if (richShift?.handled) return;
        const richNextFocus = richShift?.nextFocus;
        if (richNextFocus) {
          nextFocus = richNextFocus;
        } else if (
          !isVertical &&
          !event.isTrusted &&
          !hasActiveProjectedViewSelection() &&
          leaf &&
          isTextNode(leaf) &&
          parentNode &&
          isElementNode(parentNode)
        ) {
          const atEdge = isForward
            ? focus.offset >= leaf.text.length
            : focus.offset <= 0;
          if (atEdge) {
            const adjIdx = leafIdx + (isForward ? 1 : -1);
            const adjSib = parentNode.children[adjIdx];
            if (adjSib && isTextNode(adjSib) && adjSib.text.length > 0) {
              const step = isForward
                ? codePointStep(adjSib.text, 0, true)
                : codePointStep(adjSib.text, adjSib.text.length, false);
              nextFocus = {
                offset: isForward ? step : adjSib.text.length - step,
                path: [...parentPath, adjIdx],
              };
            }
          } else if (
            (isForward && focus.offset < leaf.text.length) ||
            (!isForward && focus.offset > 0)
          ) {
            const step = codePointStep(leaf.text, focus.offset, isForward);
            nextFocus = {
              offset: isForward
                ? Math.min(leaf.text.length, focus.offset + step)
                : Math.max(0, focus.offset - step),
              path: focus.path,
            };
          }
        }
        if (nextFocus) {
          // native-override: apply computed Shift+Arrow selection step across grapheme or void boundaries in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: withRoot(sel.anchor),
                focus: withRoot(nextFocus),
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            },
            { origin: 'input:shiftArrowVoid', save: false }
          );
          syncSelectionToDOM();
          return;
        }
      }
    }
    const stepCollapsedGrapheme = (
      pt: Point,
      isForward: boolean
    ): { readonly handledBoundary: boolean; readonly nextPt: Point | null } => {
      const leaf = readNode(pt.path);
      const parentPath = pt.path.slice(0, -1);
      const parentNode = readNode(parentPath);
      const leafIdx = pt.path.at(-1) ?? 0;
      if (
        findEnclosingVoidPath(pt.path) ||
        !leaf ||
        !isTextNode(leaf) ||
        !parentNode ||
        !isElementNode(parentNode)
      ) {
        return { handledBoundary: false, nextPt: null };
      }
      if (isForward ? pt.offset < leaf.text.length : pt.offset > 0) {
        const step = codePointStep(leaf.text, pt.offset, isForward);
        return {
          handledBoundary: false,
          nextPt: {
            offset: isForward
              ? Math.min(leaf.text.length, pt.offset + step)
              : Math.max(0, pt.offset - step),
            path: pt.path,
          },
        };
      }
      const dir = isForward ? 1 : -1;
      let adjTextIdx = -1;
      let skippedNonSelectable = false;
      let hitSelectableElement = false;
      for (
        let i = leafIdx + dir;
        i >= 0 && i < parentNode.children.length;
        i += dir
      ) {
        const sib = parentNode.children[i];
        if (isTextNode(sib)) {
          if (sib.text.length > 0) {
            adjTextIdx = i;
            break;
          }
        } else if (
          isElementNode(sib) &&
          !editor.kit.schema.getElementBehavior(sib.type).selectable
        ) {
          skippedNonSelectable = true;
        } else {
          hitSelectableElement = true;
          break;
        }
      }
      if (adjTextIdx !== -1) {
        const adjLeaf = parentNode.children[adjTextIdx] as TextNode;
        const step = codePointStep(
          adjLeaf.text,
          isForward ? 0 : adjLeaf.text.length,
          isForward
        );
        return {
          handledBoundary: false,
          nextPt: {
            offset: isForward
              ? Math.min(adjLeaf.text.length, step)
              : Math.max(0, adjLeaf.text.length - step),
            path: [...parentPath, adjTextIdx],
          },
        };
      }
      const atParentEdge = isForward
        ? leafIdx === parentNode.children.length - 1
        : leafIdx === 0;
      if (
        (atParentEdge || (skippedNonSelectable && !hitSelectableElement)) &&
        !isInlineTypeName(parentNode.type, isSchemaInline) &&
        !isTableCellNode(parentNode) &&
        !findEnclosingTableCellPath(pt.path) &&
        !isSetRoot()
      ) {
        const curBlockPath = resolveBlockPathForPoint(pt);
        if (curBlockPath.length === 1) {
          const adjBlockIdx = curBlockPath[0] + dir;
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (
            adjBlock &&
            !(
              isElementNode(adjBlock) &&
              !editor.kit.schema.getElementBehavior(adjBlock.type).selectable
            )
          ) {
            return {
              handledBoundary: false,
              nextPt: isForward
                ? {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  }
                : findLastLeafPoint(adjBlock, [adjBlockIdx]),
            };
          }
          return { handledBoundary: true, nextPt: null };
        }
      }
      return { handledBoundary: skippedNonSelectable, nextPt: null };
    };
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown') &&
      getDomRichModule()?.handleRichArrowKeyDown(
        ctx,
        event,
        stepCollapsedGrapheme
      )
    ) {
      return;
    }
    if (getDomTableModule()?.handleTableKeyDown(ctx, event)) {
      return;
    }
    if (
      !ctx.isReadOnly() &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'ArrowLeft'
    ) {
      const sel = getActiveSelection();
      if (
        sel &&
        sel.anchor.offset === 0 &&
        pathCompare(sel.anchor.path, sel.focus.path) === 0 &&
        sel.anchor.offset === sel.focus.offset &&
        sel.anchor.path.length === 2 &&
        sel.anchor.path[0] > 0 &&
        sel.anchor.path[1] === 0
      ) {
        const prevIdx = sel.anchor.path[0] - 1;
        const prevBlock = getBlock(prevIdx);
        if (
          prevBlock &&
          isElementNode(prevBlock) &&
          prevBlock.children.length === 1 &&
          isTextNode(prevBlock.children[0]) &&
          prevBlock.children[0].text.length === 0
        ) {
          // native-override: place caret directly into empty previous block in model so zero-width span is not skipped
          event.preventDefault();
          const targetPt: Point = { offset: 0, path: [prevIdx, 0] };
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, targetPt);
            },
            { origin: 'input:arrowLeftEmptyBlock', save: false }
          );
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      getDomRichModule()?.handleWordAndParagraphArrowKeyDown(
        ctx,
        event,
        isApple
      )
    ) {
      return;
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const isForward = event.key === 'ArrowRight';
        const pt = sel.anchor;
        const topBlock = getBlock(pt.path[0] ?? 0);
        const collectText = (n: Descendant): string =>
          isTextNode(n) ? n.text : n.children.map(collectText).join('');
        const blockElForDir =
          slotView.getBlockElement(pt.path[0] ?? 0) ?? editable;
        const isRtlOrBidi =
          (doc.defaultView?.getComputedStyle?.(blockElForDir)?.direction ??
            'ltr') === 'rtl' ||
          (topBlock !== null && BIDI_RTL_RE.test(collectText(topBlock)));
        if (!isRtlOrBidi) {
          const { handledBoundary, nextPt } = stepCollapsedGrapheme(
            pt,
            isForward
          );
          if (nextPt || handledBoundary) {
            // native-override: step collapsed LTR caret by full grapheme cluster in model without splitting surrogates
            event.preventDefault();
            if (nextPt) {
              const resolvedNext = nextPt;
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, resolvedNext);
                },
                { origin: 'dom:selection', save: false }
              );
              syncSelectionToDOM(undefined, true);
              scheduleCaretReveal();
            }
            return;
          }
        }
      }
    }
    if (
      !ctx.isReadOnly() &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'Delete'
    ) {
      const pt = getActiveTextPoint();
      if (pt && deleteLineForwardAt(pt, 'input:deleteHardLineForward', false)) {
        // native-override: macOS Cmd+Delete removes remainder of line through model transaction instead of native DOM
        event.preventDefault();
      }
    }
  };

  const onKeyUpEditable = (rawEvent: Event) => {
    ps.pendingKeyNavClamp = null;
    const rich = getDomRichModule();
    if (rich) {
      rich.handleKeyUpEditableRich(ctx, rawEvent);
      return;
    }
    if (
      isKeyUpNavKey((rawEvent as KeyboardEvent).key) &&
      !ctx.compLease.active &&
      editor.read.selection()?.kind === 'text'
    ) {
      const domSel = getDomSel();
      const cached = ctx.getCachedDomSel();
      if (
        domSel?.anchorNode &&
        inEditable(domSel.anchorNode) &&
        (domSel.anchorNode !== cached.aNode ||
          domSel.anchorOffset !== cached.aOff)
      ) {
        ctx.onSelectionChange();
      }
    }
  };

  const runDeferredAndroidCtrlDelete = (deferredType: string) => {
    getDomRichModule()?.runDeferredAndroidCtrlDelete(ctx, deferredType);
  };

  return {
    deleteVoidPaths,
    onKeyUpEditable,
    runDeferredAndroidCtrlDelete,
    handleBeforeInputNonText,
    handleBeforeInputTranspose,
    handleBeforeInputWordLineDelete,
    handleKeyDownPost,
    handleKeyDownPre,
  };
}
