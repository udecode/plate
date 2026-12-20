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
  pathIsAncestor,
  pathEquals,
  type Point,
  type Selection,
  type TextSelection,
  type Transaction,
} from '../core';
import { collectNodeText } from '../core/node-query';
import {
  comparePoints,
  moveCaret,
  isCollapsedSelection,
  codePointStep,
  findFirstLeafPath,
  findLastLeafPoint,
  isInlineTypeName,
} from './input-helpers';
import type { InputPointerState } from './input-pointer-drag';
import { ensureDomRichModule, getDomRichModule } from './input-rich-registry';
import { getDomTableModule } from './input-table-registry';
import { usesAppleDOMHotkeys } from './platform';
import type { DOMSyncTrack, MountedBlockSlotView } from './types';

export interface InputKeydownAdvancedContext {
  readonly ORIGIN_INSERT: string;
  readonly clearNonTextDomSelection: (clearDom?: boolean) => void;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitObjectNodeSelection: (
    tx: Transaction,
    blockPath: Path
  ) => void;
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
  readonly inEditable: (node: Node) => boolean;
  readonly insertParagraphAfterVoid: (voidPath: Path, origin: string) => void;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isIgnoredNonTextComposition: () => boolean;
  readonly isObjectBlock: (node: Descendant | null | undefined) => boolean;
  readonly isPathInsideHiddenSkipBoundary: (path: Path) => boolean;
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

function blockEdge(node: Descendant, path: Path, end: boolean): Point {
  if (end) return findLastLeafPoint(node, path);
  return {
    offset: 0,
    path: isElementNode(node) ? findFirstLeafPath(node.children, path) : path,
  };
}

function stepInLeaf(
  text: string,
  path: Path,
  offset: number,
  forward: boolean
): Point {
  const step = codePointStep(text, offset, forward);
  return {
    offset: forward
      ? Math.min(text.length, offset + step)
      : Math.max(0, offset - step),
    path,
  };
}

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
    commitCollapsedSelection,
    deleteRangeTx,
    deleteTextTx,
    editable,
    editor,
    findEnclosingVoidPath,
    fromDOMPoint,
    getActiveSelection,
    getActiveTextPoint,
    getBlock,
    getDefaultParagraphType,
    getDomSel,
    getSelectionHintIdx,
    hasCmdMw,
    inEditable,
    insertParagraphAfterVoid,
    isForeign,
    isObjectBlock,
    isPointOrSelectionReadOnly,
    isSchemaInline,
    isSetRoot,
    markBeforeInputHandled,
    performInsertLineBreak,
    readNode,
    resolveBlockPathForPoint,
    root,
    runCmdMwInTx,
    runTx,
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
    fn: () => void,
    syncWithoutMiddleware = false
  ) => {
    if (hasCmdMw('delete')) {
      runCmdMwInTx('delete', { direction, unit }, fn, {
        merge,
        origin,
        tags: ['semantic-command'],
      });
    } else {
      fn();
      if (!syncWithoutMiddleware) return;
    }
    syncSelectionToDOM();
  };

  const deleteWordBackward = (pt: Point, event?: KeyboardEvent) => {
    const leaf = readNode(pt.path);
    if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return false;
    const start = findWordBackwardStart(leaf.text, pt.offset);
    const length = pt.offset - start;
    if (!(length > 0)) return false;
    const origin = 'input:deleteWordBackward';
    const apply = () =>
      deleteTextTx(
        pt.path,
        start,
        length,
        { offset: start, path: pt.path },
        origin,
        true
      );
    if (event) {
      // native-override: Alt+Backspace uses the model's word boundary and command middleware
      event.preventDefault();
      runWithDeleteMw('backward', 'word', origin, true, apply);
    } else {
      apply();
    }
    return true;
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
        const previous = !forward && lastIdx > 0;
        const nextIdx = Math.min(
          previous ? lastIdx - 1 : lastIdx,
          rootNodes.length - 1
        );
        commitCollapsedSelection(
          tx,
          blockEdge(rootNodes[nextIdx], [nextIdx], previous)
        );
      }
    }, origin);
    return committed !== null;
  };

  const deleteSelectedObjects = (
    event: KeyboardEvent,
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ) => {
    // native-override: Backspace and Delete remove selected objects through the model
    event.preventDefault();
    runWithDeleteMw(
      forward ? 'forward' : 'backward',
      'character',
      origin,
      false,
      () => deleteVoidPaths(paths, forward, origin),
      true
    );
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
    const softLineStartInLeaf =
      isTextNode(leaf) && pt.offset > 0
        ? leaf.text.lastIndexOf('\n', pt.offset - 1) + 1
        : 0;
    // At the start of a soft-break line, delete only the preceding newline.
    if (softLineStartInLeaf > 0 && softLineStartInLeaf === pt.offset) {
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

    const lineStartPt =
      getDomRichModule()?.probeDomLineStartForBackwardDelete(
        ctx,
        pt,
        blockPath,
        softLineStartInLeaf
      ) ??
      (softLineStartInLeaf > 0
        ? { offset: softLineStartInLeaf, path: pt.path }
        : blockEdge(blockNode, blockPath, false));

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
            !ctx.isVoidBlock(selNode) &&
            parentNode &&
            isElementNode(parentNode) &&
            (!editor.kit.schema.allowsElementType(
              parentNode.type,
              defaultParaType
            ) ||
              parentNode.type === 'columnGroup' ||
              parentNode.type === 'column_group' ||
              ctx.isTableRowNode(parentNode))
          );
          const applyNodeTextReplace = (textToInsert: string) =>
            runTx((tx) => {
              const content = [
                { children: [{ text: textToInsert }], type: defaultParaType },
              ];
              if (
                isContainerDisallowingParaInParent &&
                selPath &&
                selNode &&
                isElementNode(selNode)
              ) {
                tx.insertNodes(selPath, 0, content, root);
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
                  content,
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
      deleteWordBackward(pt);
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

  const selectRange = (
    anchor: Point,
    focus: Point,
    origin = 'dom:selection',
    selectionRoot = root && root !== 'main' ? root : undefined
  ) => {
    editor.tx(
      (tx) => {
        tx.setSelection({
          anchor: withRoot(anchor),
          focus: withRoot(focus),
          kind: 'text',
          ...(selectionRoot !== undefined ? { root: selectionRoot } : {}),
        });
      },
      { origin, save: false }
    );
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
    const lineKey =
      isApple && !event.metaKey && !event.altKey && event.ctrlKey
        ? event.key.toLowerCase()
        : '';
    if (!ctx.isReadOnly() && !event.shiftKey && lineKey === 'o') {
      const rich = getDomRichModule();
      if (rich?.handleMacOpenLine(ctx, event)) return;
      if (!rich) void ensureDomRichModule();
    }
    if (
      !event.defaultPrevented &&
      ((!event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === 'Home' || event.key === 'End')) ||
        lineKey === 'a' ||
        lineKey === 'e')
    ) {
      const domSel = getDomSel();
      const isEnd = event.key === 'End' || lineKey === 'e';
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
          path: Path
        ): Point | null => {
          if (isTextNode(node)) {
            const cmp = pathCompare(path, effectiveFocus.path);
            if (isEnd) {
              if (cmp < 0) return null;
              const offset = node.text.indexOf(
                '\n',
                cmp === 0 ? effectiveFocus.offset : 0
              );
              return offset === -1 ? null : { offset, path };
            }
            if (cmp > 0) return null;
            const end = cmp === 0 ? effectiveFocus.offset : node.text.length;
            const offset =
              end > 0 ? node.text.lastIndexOf('\n', end - 1) + 1 : 0;
            return offset ? { offset, path } : null;
          }
          const count = node.children.length;
          const start = pathIsAncestor(path, effectiveFocus.path)
            ? effectiveFocus.path[path.length]
            : isEnd
              ? 0
              : count - 1;
          for (
            let index = isEnd ? start : Math.min(start, count - 1);
            index >= 0 && index < count;
            index += isEnd ? 1 : -1
          ) {
            const hit = findSoftBreakEdge(node.children[index], [
              ...path,
              index,
            ]);
            if (hit) return hit;
          }
          return null;
        };
        const edgePt =
          findSoftBreakEdge(focusBlockNode, focusBlockPath) ??
          blockEdge(focusBlockNode, focusBlockPath, isEnd);
        // native-override: move the caret to the model's soft break or block edge
        event.preventDefault();
        selectRange(event.shiftKey ? effectiveAnchor : edgePt, edgePt);
        syncSelectionToDOM(undefined, true);
      }
    }
  };

  const nonSelectable = (node: Descendant) =>
    isElementNode(node) &&
    !editor.kit.schema.getElementBehavior(node.type).selectable;

  const readStepContext = (point: Point) => {
    const leaf = readNode(point.path);
    const parentPath = point.path.slice(0, -1);
    return { leaf, parentPath, parentNode: readNode(parentPath) };
  };

  // Shift only crosses into an adjacent text leaf. A collapsed caret can skip
  // non-selectable siblings and continue into the next block.
  const stepGrapheme = (
    pt: Point,
    isForward: boolean,
    extend?: ReturnType<typeof readStepContext>
  ): { readonly handledBoundary: boolean; readonly nextPt: Point | null } => {
    const { leaf, parentPath, parentNode } = extend ?? readStepContext(pt);
    const leafIdx = pt.path.at(-1) ?? 0;
    if (
      (!extend && findEnclosingVoidPath(pt.path)) ||
      !leaf ||
      !isTextNode(leaf) ||
      !parentNode ||
      !isElementNode(parentNode)
    ) {
      return { handledBoundary: false, nextPt: null };
    }
    if (isForward ? pt.offset < leaf.text.length : pt.offset > 0) {
      return {
        handledBoundary: false,
        nextPt: stepInLeaf(leaf.text, pt.path, pt.offset, isForward),
      };
    }
    const dir = isForward ? 1 : -1;
    let skippedNonSelectable = false;
    for (
      let i = leafIdx + dir;
      i >= 0 && i < parentNode.children.length;
      i += dir
    ) {
      const sib = parentNode.children[i];
      if (isTextNode(sib)) {
        if (sib.text.length > 0) {
          return {
            handledBoundary: false,
            nextPt: stepInLeaf(
              sib.text,
              [...parentPath, i],
              isForward ? 0 : sib.text.length,
              isForward
            ),
          };
        }
      } else if (!extend && nonSelectable(sib)) {
        skippedNonSelectable = true;
      } else {
        return { handledBoundary: skippedNonSelectable, nextPt: null };
      }
      if (extend) break;
    }
    const atParentEdge = isForward
      ? leafIdx === parentNode.children.length - 1
      : leafIdx === 0;
    if (
      !extend &&
      (atParentEdge || skippedNonSelectable) &&
      !isInlineTypeName(parentNode.type, isSchemaInline) &&
      !ctx.isTableCellNode(parentNode) &&
      !ctx.findEnclosingTableCellPath(pt.path) &&
      !isSetRoot()
    ) {
      const curBlockPath = resolveBlockPathForPoint(pt);
      if (curBlockPath.length === 1) {
        const adjBlockIdx = curBlockPath[0] + dir;
        const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
        if (adjBlock && !nonSelectable(adjBlock)) {
          return {
            handledBoundary: false,
            nextPt: blockEdge(adjBlock, [adjBlockIdx], !isForward),
          };
        }
        return { handledBoundary: true, nextPt: null };
      }
    }
    return { handledBoundary: skippedNonSelectable, nextPt: null };
  };

  const handleKeyDownPost = (
    event: KeyboardEvent,
    isApple: boolean,
    getLiveOrActiveTextPoint: () => Point | null
  ) => {
    if (event.defaultPrevented || event.key.length === 1) return;
    const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
    const plain = !metaKey && !ctrlKey && !altKey;
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const arrow = horizontal || vertical;
    if (
      !ctx.isReadOnly() &&
      altKey &&
      !ctrlKey &&
      !metaKey &&
      !shiftKey &&
      key === 'Backspace'
    ) {
      const pt = getLiveOrActiveTextPoint();
      if (pt && deleteWordBackward(pt, event)) return;
    }
    if (
      !ctx.isReadOnly() &&
      metaKey &&
      !ctrlKey &&
      !altKey &&
      !shiftKey &&
      key === 'Backspace' &&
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
      isKeyUpNavKey(key) &&
      getDomRichModule()?.handleSetRootMemberArrow(ctx, event)
    ) {
      return;
    }
    if (
      !altKey &&
      !isSetRoot() &&
      ((metaKey && !ctrlKey && vertical) ||
        (ctrlKey && !metaKey && (key === 'Home' || key === 'End')))
    ) {
      const toEnd = key === 'ArrowDown' || key === 'End';
      const children = editor.read.children(root);
      if (children.length > 0) {
        const index = toEnd ? children.length - 1 : 0;
        const edgePt = blockEdge(children[index], [index], toEnd);
        const activeSel = getActiveSelection();
        const nextAnchor = shiftKey && activeSel ? activeSel.anchor : edgePt;
        // native-override: jump selection to document start or end in model across virtualized or multi-block content
        event.preventDefault();
        selectRange(nextAnchor, edgePt);
        syncSelectionToDOM();
        return;
      }
    }
    if (!ctx.isReadOnly() && plain && key === 'Enter') {
      const rawSel = editor.read.selection();
      const lastPath =
        rawSel?.kind === 'node' ? rawSel.paths.at(-1) : undefined;
      const enterAfter = (path: Path) => {
        // native-override: insert a paragraph after a selected object or enclosing void block
        event.preventDefault();
        insertParagraphAfterVoid(
          path,
          shiftKey ? 'input:insertLineBreak' : 'input:insertParagraph'
        );
      };
      if (lastPath) {
        const lastNode = readNode(lastPath);
        if (lastPath.length === 1 || isObjectBlock(lastNode)) {
          enterAfter(lastPath);
          return;
        }
      }
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const voidPath = findEnclosingVoidPath(sel.anchor.path);
        if (
          voidPath?.length === 1 &&
          !isInlineTypeName(
            (readNode(voidPath) as ElementNode | null)?.type ?? '',
            isSchemaInline
          )
        ) {
          enterAfter(voidPath);
          return;
        }
      }
      if (shiftKey) {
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
      plain &&
      !shiftKey &&
      (key === 'Backspace' || key === 'Delete')
    ) {
      const forward = key === 'Delete';
      const origin = forward ? 'input:deleteForward' : 'input:deleteBackward';
      const rawSel = editor.read.selection();
      if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
        deleteSelectedObjects(event, rawSel.paths, forward, origin);
        return;
      }
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const voidPath = findEnclosingVoidPath(sel.anchor.path);
        if (voidPath) {
          deleteSelectedObjects(event, [voidPath], forward, origin);
          return;
        }
      }
    }
    if (plain && shiftKey && arrow) {
      const sel = getActiveSelection();
      if (sel) {
        const stepContext = readStepContext(sel.focus);
        const richShift = getDomRichModule()?.handleRichShiftArrowKeyDown(
          ctx,
          event,
          sel
        );
        if (richShift?.handled) return;
        const nextFocus =
          richShift?.nextFocus ??
          (horizontal &&
          !event.isTrusted &&
          !ctx.hasActiveProjectedViewSelection()
            ? stepGrapheme(sel.focus, key === 'ArrowRight', stepContext).nextPt
            : null);
        if (nextFocus) {
          // native-override: apply computed Shift+Arrow selection step across grapheme or void boundaries in model
          event.preventDefault();
          selectRange(sel.anchor, nextFocus, 'input:shiftArrowVoid', root);
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      plain &&
      !shiftKey &&
      arrow &&
      getDomRichModule()?.handleRichArrowKeyDown(ctx, event, stepGrapheme)
    ) {
      return;
    }
    if (getDomTableModule()?.handleTableKeyDown(ctx, event)) {
      return;
    }
    if (!ctx.isReadOnly() && plain && !shiftKey && key === 'ArrowLeft') {
      const sel = getActiveSelection();
      if (
        sel &&
        sel.anchor.offset === 0 &&
        isCollapsedSelection(sel) &&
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
          moveCaret(
            ctx,
            { offset: 0, path: [prevIdx, 0] },
            'input:arrowLeftEmptyBlock'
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
    if (plain && !shiftKey && horizontal) {
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const isForward = key === 'ArrowRight';
        const pt = sel.anchor;
        const topBlock = getBlock(pt.path[0] ?? 0);
        const blockElForDir =
          ctx.slotView.getBlockElement(pt.path[0] ?? 0) ?? editable;
        const isRtlOrBidi =
          (ctx.doc.defaultView?.getComputedStyle?.(blockElForDir)?.direction ??
            'ltr') === 'rtl' ||
          (topBlock !== null && BIDI_RTL_RE.test(collectNodeText(topBlock)));
        if (!isRtlOrBidi) {
          const { handledBoundary, nextPt } = stepGrapheme(pt, isForward);
          if (nextPt || handledBoundary) {
            // native-override: step collapsed LTR caret by full grapheme cluster in model without splitting surrogates
            event.preventDefault();
            if (nextPt) {
              moveCaret(ctx, nextPt);
              syncSelectionToDOM(undefined, true);
              ctx.scheduleCaretReveal();
            }
            return;
          }
        }
      }
    }
    if (
      !ctx.isReadOnly() &&
      metaKey &&
      !ctrlKey &&
      !altKey &&
      !shiftKey &&
      key === 'Delete'
    ) {
      const pt = getActiveTextPoint();
      if (pt && deleteLineForwardAt(pt, 'input:deleteHardLineForward', false)) {
        // native-override: macOS Cmd+Delete removes remainder of line through model transaction instead of native DOM
        event.preventDefault();
      }
    }
  };

  const onKeyUpEditable = (rawEvent: Event) => {
    ctx.ps.pendingKeyNavClamp = null;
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
