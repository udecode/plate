import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  extractSlice,
  getNodeAtDoc,
  HistoryReplayPort,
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
import { getCaretViewportRect } from './mount-scroll';
import { toDOMPoint } from './reconciler';
import {
  clearDOMSelection,
  modifyDOMSelection,
  writeDOMSelectionPoints,
} from './selection-writes';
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

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function findWordBoundaryBackwardOffset(text: string, offset: number): number {
  let i = Math.max(0, Math.min(offset, text.length));
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  if (i > 0) {
    if (WORD_CHAR_RE.test(text[i - 1])) {
      while (i > 0 && WORD_CHAR_RE.test(text[i - 1])) i -= 1;
    } else {
      while (
        i > 0 &&
        !/\s/.test(text[i - 1]) &&
        !WORD_CHAR_RE.test(text[i - 1])
      ) {
        i -= 1;
      }
    }
  }
  return i;
}

function findWordBoundaryForwardOffset(text: string, offset: number): number {
  let i = Math.max(0, Math.min(offset, text.length));
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (i < text.length) {
    if (WORD_CHAR_RE.test(text[i])) {
      while (i < text.length && WORD_CHAR_RE.test(text[i])) i += 1;
    } else {
      while (
        i < text.length &&
        !/\s/.test(text[i]) &&
        !WORD_CHAR_RE.test(text[i])
      ) {
        i += 1;
      }
    }
  }
  return i;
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
    codePointStep,
    commitCollapsedSelection,
    commitObjectNodeSelection,
    comparePoints,
    deleteRangeTx,
    deleteSelectionInTx,
    deleteTextTx,
    doc,
    editable,
    editor,
    findEnclosingTableCellPath,
    findEnclosingTablePath,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    fromDOMPoint,
    getActiveSelection,
    getActiveTextPoint,
    getBlock,
    getDefaultParagraphType,
    getDomSel,
    getMemberEdgePoint,
    getSelectionHintIdx,
    hasActiveProjectedViewSelection,
    hasCmdMw,
    hasEqualTextMarks,
    inEditable,
    insertParagraphAfterVoid,
    isForeign,
    isInlineTypeName,
    isObjectBlock,
    isPathInsideHiddenSkipBoundary,
    isPathInsidePrefix,
    isPointOrSelectionReadOnly,
    isSchemaInline,
    isSetRoot,
    isTableCellNode,
    isTableRowNode,
    isTextOnlyCellNode,
    isVoidBlock,
    markBeforeInputHandled,
    nextSiblingPath,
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

  const findEnclosingObjectBlockPath = (path: Path): Path | null => {
    for (let len = 1; len <= path.length; len += 1) {
      const prefix = path.slice(0, len);
      const node = readNode(prefix);
      if (isObjectBlock(node)) return prefix;
    }
    return null;
  };
  const getObjectBlockTextLength = (node: Descendant): number => {
    if (isTextNode(node)) return node.text.length;
    let total = 0;
    for (const ch of node.children) total += getObjectBlockTextLength(ch);
    return total;
  };
  const findElementDomForPath = (path: Path): HTMLElement | null => {
    if (path.length === 0) return null;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl || path.length === 1) return blockEl;
    const node = readNode(path);
    const key = node ? editor.read.key(node, root) : null;
    if (key !== null) {
      const keyStr = String(key);
      const found = blockEl.querySelector<HTMLElement>(
        `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"]`
      );
      if (found) return found;
    }
    return blockEl;
  };
  const findObjectCaptionEl = (
    blockEl: HTMLElement | null
  ): HTMLElement | null => {
    if (!blockEl) return null;
    return (
      blockEl.querySelector<HTMLElement>('figcaption') ??
      blockEl.querySelector<HTMLElement>('[data-widget-content="true"]')
    );
  };
  const isCaptionElementVisible = (
    captionEl: HTMLElement | null,
    stopAt: HTMLElement | null
  ): boolean => {
    if (!captionEl || !captionEl.isConnected) return false;
    const win = doc.defaultView;
    let cur: HTMLElement | null = captionEl;
    while (cur && cur !== stopAt && cur !== editable) {
      if (cur.hidden || cur.hasAttribute('hidden')) return false;
      if (typeof win?.getComputedStyle === 'function') {
        const cs = win.getComputedStyle(cur);
        if (
          cs.display === 'none' ||
          cs.visibility === 'hidden' ||
          cs.contentVisibility === 'hidden'
        ) {
          return false;
        }
      }
      cur = cur.parentElement;
    }
    if (typeof win?.getComputedStyle === 'function') {
      const cs = win.getComputedStyle(captionEl);
      if (cs.position !== 'fixed') {
        const rect = captionEl.getBoundingClientRect?.();
        if (rect && rect.width === 0 && rect.height === 0) {
          const hostRect = (stopAt ?? editable).getBoundingClientRect?.();
          if (hostRect && (hostRect.width > 0 || hostRect.height > 0)) {
            return false;
          }
        }
      }
    }
    return true;
  };
  const hasEnterableCaption = (
    blockPath: Path,
    blockNode: ElementNode
  ): boolean => {
    const blockEl = findElementDomForPath(blockPath);
    if (!blockEl) return getObjectBlockTextLength(blockNode) > 0;
    const captionEl = findObjectCaptionEl(blockEl);
    if (!captionEl) return false;
    return isCaptionElementVisible(captionEl, blockEl);
  };

  const isCollapsedSelection = (sel: TextSelection): boolean =>
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset;

  const isResettableHeading = (node: Descendant | null): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      (node.type === 'heading' || /^h[1-6]$/.test(node.type))
    );

  const deleteVoidPaths = (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ): boolean => {
    const rawValid = paths
      .filter((p) => p.length > 0 && readNode(p) !== null)
      .sort((a, b) => pathCompare(a, b));
    // Drop descendant paths whose strict ancestor is already being deleted.
    const deduped: Path[] = [];
    for (const p of rawValid) {
      const prev = deduped.at(-1);
      if (
        prev &&
        prev.length <= p.length &&
        prev.every((seg, i) => p[i] === seg)
      ) {
        continue;
      }
      deduped.push(p);
    }
    const validPaths = deduped.reverse();
    if (validPaths.length === 0) return false;
    const removedWereBlocks = new Map<string, boolean>();
    const affectedParentPaths: Path[] = [];
    const seenParents = new Set<string>();
    for (const p of validPaths) {
      const node = readNode(p);
      const pParent = p.slice(0, -1);
      const pKey = pParent.join(',');
      if (!seenParents.has(pKey)) {
        seenParents.add(pKey);
        affectedParentPaths.push(pParent);
      }
      if (
        node &&
        isElementNode(node) &&
        !isInlineTypeName(node.type, isSchemaInline)
      ) {
        removedWereBlocks.set(pKey, true);
      }
    }
    const defaultParaType = getDefaultParagraphType();
    const committed = runTx((tx) => {
      let lastParentPath: Path = [];
      let lastIdx = 0;
      for (const p of validPaths) {
        const parentPath = p.slice(0, -1);
        const idx = p.at(-1) ?? 0;
        tx.removeNodes(parentPath, idx, 1, root);
        lastParentPath = parentPath;
        lastIdx = idx;
      }
      const val = tx.getValue();
      const rootNodes = root
        ? val.roots && Object.hasOwn(val.roots, root)
          ? val.roots[root]
          : []
        : val.children;
      if (lastParentPath.length === 0) {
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
        } else if (!forward && lastIdx > 0) {
          const prevIdx = Math.min(lastIdx - 1, rootNodes.length - 1);
          commitCollapsedSelection(
            tx,
            findLastLeafPoint(rootNodes[prevIdx], [prevIdx])
          );
        } else {
          const nextIdx = Math.min(lastIdx, rootNodes.length - 1);
          const nextBlock = rootNodes[nextIdx];
          commitCollapsedSelection(tx, {
            offset: 0,
            path: isElementNode(nextBlock)
              ? findFirstLeafPath(nextBlock.children, [nextIdx])
              : [nextIdx],
          });
        }
        return;
      }
      for (const affParent of affectedParentPaths) {
        if (affParent.length === 0) continue;
        const containerNode = getNodeAtDoc(tx.getValue(), affParent, root);
        if (
          containerNode &&
          isElementNode(containerNode) &&
          containerNode.children.length === 0
        ) {
          const wasBlockRemoval =
            removedWereBlocks.get(affParent.join(',')) === true;
          if (wasBlockRemoval) {
            tx.insertNodes(
              affParent,
              0,
              [{ children: [{ text: '' }], type: defaultParaType }],
              root
            );
          } else {
            tx.insertNodes(affParent, 0, [{ text: '' }], root);
          }
        }
      }
      const parentAfter = getNodeAtDoc(tx.getValue(), lastParentPath, root);
      if (parentAfter && isElementNode(parentAfter)) {
        const deletedInline =
          removedWereBlocks.get(lastParentPath.join(',')) !== true;
        if (
          deletedInline &&
          lastIdx > 0 &&
          lastIdx < parentAfter.children.length
        ) {
          const prevSib = parentAfter.children[lastIdx - 1];
          const nextSib = parentAfter.children[lastIdx];
          if (
            isTextNode(prevSib) &&
            isTextNode(nextSib) &&
            hasEqualTextMarks(prevSib, nextSib)
          ) {
            const joinOffset = prevSib.text.length;
            if (nextSib.text.length > 0) {
              tx.insertText(
                [...lastParentPath, lastIdx - 1],
                joinOffset,
                nextSib.text,
                root
              );
            }
            tx.removeNodes(lastParentPath, lastIdx, 1, root);
            commitCollapsedSelection(tx, {
              offset: joinOffset,
              path: [...lastParentPath, lastIdx - 1],
            });
            return;
          }
        }
        if (
          !forward &&
          lastIdx > 0 &&
          lastIdx - 1 < parentAfter.children.length
        ) {
          const prevIdx = lastIdx - 1;
          commitCollapsedSelection(
            tx,
            findLastLeafPoint(parentAfter.children[prevIdx], [
              ...lastParentPath,
              prevIdx,
            ])
          );
        } else if (lastIdx < parentAfter.children.length) {
          const atSib = parentAfter.children[lastIdx];
          commitCollapsedSelection(
            tx,
            isTextNode(atSib)
              ? { offset: 0, path: [...lastParentPath, lastIdx] }
              : {
                  offset: 0,
                  path: findFirstLeafPath(atSib.children, [
                    ...lastParentPath,
                    lastIdx,
                  ]),
                }
          );
        } else if (parentAfter.children.length > 0) {
          const prevIdx = parentAfter.children.length - 1;
          commitCollapsedSelection(
            tx,
            findLastLeafPoint(parentAfter.children[prevIdx], [
              ...lastParentPath,
              prevIdx,
            ])
          );
        }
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
    const livePt =
      domSel &&
      domSel.isCollapsed &&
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
        : null;
    const pt = livePt ?? getActiveTextPoint();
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

    let lineStartPt: Point | null = null;

    if (
      domSel &&
      domSel.anchorNode &&
      domSel.focusNode &&
      inEditable(domSel.focusNode) &&
      !isForeign(domSel.focusNode)
    ) {
      const origAnchorNode = domSel.anchorNode;
      const origAnchorOffset = domSel.anchorOffset;
      const origFocusNode = domSel.focusNode;
      const origFocusOffset = domSel.focusOffset;
      let modified = false;
      ps.suppressSelectionSync = true;
      try {
        modified = modifyDOMSelection(
          domSel,
          'move',
          'backward',
          'lineboundary'
        );
        if (
          modified &&
          domSel.focusNode &&
          inEditable(domSel.focusNode) &&
          !isForeign(domSel.focusNode)
        ) {
          const cand = fromDOMPoint(
            editable,
            getBlock,
            domSel.focusNode,
            domSel.focusOffset,
            pt.path[0]
          );
          if (
            cand &&
            isPathInsidePrefix(cand.path, blockPath) &&
            comparePoints(cand, pt) < 0
          ) {
            if (
              pathEquals(cand.path, pt.path) &&
              cand.offset < softLineStartInLeaf
            ) {
              lineStartPt = { offset: softLineStartInLeaf, path: pt.path };
            } else {
              lineStartPt = cand;
            }
          }
        }
      } catch {
        // Fall through to model-level line boundary resolution.
      } finally {
        try {
          if (
            modified &&
            origAnchorNode.isConnected &&
            origFocusNode.isConnected
          ) {
            writeDOMSelectionPoints(
              domSel,
              origAnchorNode,
              origAnchorOffset,
              origFocusNode,
              origFocusOffset,
              { doc }
            );
          }
        } catch {
          // Ignore selection restore failures on detached nodes.
        }
        ps.suppressSelectionSync = false;
      }
    }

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
    if (
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward' ||
      inputType === 'deleteByCut'
    ) {
      // native-override: canonical word/line/cut deletion through vNext steps
      event.preventDefault();
      const origin = `input:${inputType}`;
      const isForward =
        inputType === 'deleteWordForward' ||
        inputType === 'deleteSoftLineForward' ||
        inputType === 'deleteHardLineForward';
      const isLineForward =
        inputType === 'deleteSoftLineForward' ||
        inputType === 'deleteHardLineForward';
      const isLineBackward =
        inputType === 'deleteSoftLineBackward' ||
        inputType === 'deleteHardLineBackward';
      const runDefaultExtendedDelete = () => {
        if (isRange && activeSel) {
          deleteRangeTx(activeSel, origin);
          return;
        }
        if (inputType === 'deleteByCut') return;
        if (
          beforeInputTargetRange &&
          !isCollapsedSelection(beforeInputTargetRange)
        ) {
          const [from, to] =
            comparePoints(
              beforeInputTargetRange.anchor,
              beforeInputTargetRange.focus
            ) <= 0
              ? [beforeInputTargetRange.anchor, beforeInputTargetRange.focus]
              : [beforeInputTargetRange.focus, beforeInputTargetRange.anchor];
          if (pathEquals(from.path, to.path)) {
            const delLen = to.offset - from.offset;
            const leaf = isLineBackward ? readNode(from.path) : null;
            const crossesSoftBreak =
              isLineBackward &&
              leaf !== null &&
              isTextNode(leaf) &&
              delLen > 1 &&
              leaf.text.slice(from.offset, to.offset).includes('\n');
            if (delLen > 0 && !crossesSoftBreak) {
              deleteTextTx(
                from.path,
                from.offset,
                delLen,
                from,
                origin,
                inputType === 'deleteWordBackward'
              );
              return;
            }
          } else if (
            pathEquals(
              resolveBlockPathForPoint(from),
              resolveBlockPathForPoint(to)
            )
          ) {
            const hasNewline = (nodes: readonly Descendant[]): boolean =>
              nodes.some((n) =>
                isTextNode(n) ? n.text.includes('\n') : hasNewline(n.children)
              );
            const crossesSoftBreak =
              isLineBackward &&
              hasNewline(
                extractSlice(editor.read.children(root), from, to).fragment
              );
            if (!crossesSoftBreak) {
              deleteRangeTx(beforeInputTargetRange, origin);
              return;
            }
          }
        }
        const pt = getActiveTextPoint();
        if (!pt) return;

        if (isForward) {
          const blockPath = pt.path.slice(0, -1);
          const blockNode = readNode(blockPath);
          const leaf = readNode(pt.path);
          if (!leaf || !isTextNode(leaf)) return;

          if (isLineForward && blockNode && isElementNode(blockNode)) {
            const leafIdx = pt.path.at(-1) ?? 0;
            const tailLen = leaf.text.length - pt.offset;
            const trailingSibs = blockNode.children.length - 1 - leafIdx;
            if (tailLen <= 0 && trailingSibs <= 0) return;
            const becomesEmpty =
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
                    ...(blockNode.level !== undefined
                      ? { level: undefined }
                      : {}),
                    type: 'paragraph',
                  },
                  root
                );
              }
              commitCollapsedSelection(tx, pt);
            }, origin);
            return;
          }

          if (pt.offset >= leaf.text.length) return;
          let endOff = pt.offset;
          while (endOff < leaf.text.length && /\s/.test(leaf.text[endOff])) {
            endOff += 1;
          }
          while (endOff < leaf.text.length && !/\s/.test(leaf.text[endOff])) {
            endOff += 1;
          }
          const delLen = endOff - pt.offset;
          if (delLen <= 0) return;
          deleteTextTx(pt.path, pt.offset, delLen, pt, origin, false);
          return;
        }

        if (isLineBackward) {
          handleLineBackwardDelete(origin, activeSel, isRange);
          return;
        }
        const leaf = readNode(pt.path);
        if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return;
        const startOff = findWordBackwardStart(leaf.text, pt.offset);
        const delLen = pt.offset - startOff;
        if (delLen <= 0) return;
        deleteTextTx(
          pt.path,
          startOff,
          delLen,
          { offset: startOff, path: pt.path },
          origin,
          inputType === 'deleteWordBackward'
        );
      };
      markBeforeInputHandled();
      if (inputType !== 'deleteByCut' && hasCmdMw('delete')) {
        runCmdMwInTx(
          'delete',
          {
            direction: isForward ? 'forward' : 'backward',
            unit: isLineForward || isLineBackward ? 'line' : 'word',
          },
          runDefaultExtendedDelete,
          { merge: false, origin, tags: ['semantic-command'] }
        );
        syncSelectionToDOM();
      } else {
        runDefaultExtendedDelete();
      }
    }
  };

  const handleBeforeInputTranspose = (event: InputEvent, isRange: boolean) => {
    if (event.inputType === 'insertTranspose') {
      // native-override: transpose adjacent characters through model transaction so marks and selection stay canonical
      event.preventDefault();
      markBeforeInputHandled();
      if (isRange) return;
      const pt = getActiveTextPoint();
      if (!pt) return;
      const leaf = readNode(pt.path);
      if (
        !leaf ||
        !isTextNode(leaf) ||
        leaf.text.length < 2 ||
        pt.offset <= 0
      ) {
        return;
      }
      let firstStart: number;
      let splitOff: number;
      let secondEnd: number;
      if (pt.offset < leaf.text.length) {
        const backStep = codePointStep(leaf.text, pt.offset, false);
        const fwdStep = codePointStep(leaf.text, pt.offset, true);
        if (backStep <= 0 || fwdStep <= 0) return;
        firstStart = pt.offset - backStep;
        splitOff = pt.offset;
        secondEnd = pt.offset + fwdStep;
      } else {
        const secondStep = codePointStep(leaf.text, pt.offset, false);
        const firstStep = codePointStep(
          leaf.text,
          pt.offset - secondStep,
          false
        );
        if (secondStep <= 0 || firstStep <= 0) return;
        secondEnd = pt.offset;
        splitOff = pt.offset - secondStep;
        firstStart = splitOff - firstStep;
      }
      const swapped =
        leaf.text.slice(splitOff, secondEnd) +
        leaf.text.slice(firstStart, splitOff);
      const nextCaret: Point = { offset: secondEnd, path: pt.path };
      runTx(
        (tx) => {
          tx.deleteText(pt.path, firstStart, secondEnd - firstStart, root);
          tx.insertText(pt.path, firstStart, swapped, root);
          commitCollapsedSelection(tx, nextCaret);
        },
        'input:insertTranspose',
        false
      );
    }
  };

  const handleKeyDownPre = (
    event: KeyboardEvent,
    isApple: boolean,
    _getLiveOrActiveTextPoint: () => Point | null
  ) => {
    if (
      !event.defaultPrevented &&
      !ctx.isReadOnly() &&
      isApple &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'o'
    ) {
      const sel = getActiveSelection();
      if (sel && !isPointOrSelectionReadOnly(sel)) {
        // native-override: macOS Ctrl+O open-line inserts newline after caret while keeping selection on original line
        event.preventDefault();
        if (isCollapsedSelection(sel)) {
          const voidBlockPath = findEnclosingVoidPath(sel.anchor.path);
          if (
            voidBlockPath &&
            voidBlockPath.length === 1 &&
            !isInlineTypeName(
              (readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
              isSchemaInline
            )
          ) {
            insertParagraphAfterVoid(voidBlockPath, 'input:openLine');
            scheduleCaretReveal();
            syncSelectionToDOM();
            return;
          }
          const blockPath = resolveBlockPathForPoint(sel.anchor);
          const blockNode = readNode(blockPath);
          if (
            blockNode &&
            isElementNode(blockNode) &&
            isTableCellNode(blockNode) &&
            isTextOnlyCellNode(blockNode)
          ) {
            return;
          }
          const parentPath = blockPath.slice(0, -1);
          const insertIdx = blockPath.at(-1) ?? 0;
          const defaultType = getDefaultParagraphType();
          runTx((tx) => {
            tx.insertNodes(
              parentPath,
              insertIdx,
              [{ children: [{ text: '' }], type: defaultType }],
              root
            );
            commitCollapsedSelection(tx, {
              offset: 0,
              path: [...blockPath, 0],
            });
          }, 'input:openLine');
        } else {
          runTx((tx) => {
            const pt = deleteSelectionInTx(tx, sel, 'replace');
            tx.splitNode(pt.path, pt.offset, undefined, root);
            const nextBlockPath = nextSiblingPath(resolveBlockPathForPoint(pt));
            const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
            if (
              nextBlock &&
              isElementNode(nextBlock) &&
              nextBlock.children.length === 0
            ) {
              tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
            }
            commitCollapsedSelection(tx, {
              offset: 0,
              path: [...nextBlockPath, 0],
            });
          }, 'input:openLine');
        }
        scheduleCaretReveal();
        syncSelectionToDOM();
        return;
      }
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
      const liveFocusPt =
        domSel?.focusNode &&
        inEditable(domSel.focusNode) &&
        !isForeign(domSel.focusNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.focusNode,
              domSel.focusOffset,
              getSelectionHintIdx()
            )
          : null;
      const liveAnchorPt =
        domSel?.anchorNode &&
        inEditable(domSel.anchorNode) &&
        !isForeign(domSel.anchorNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.anchorNode,
              domSel.anchorOffset,
              liveFocusPt?.path[0] ?? getSelectionHintIdx()
            )
          : null;
      const effectiveFocus = liveFocusPt ?? activeSel?.focus ?? null;
      const effectiveAnchor =
        liveAnchorPt ?? activeSel?.anchor ?? effectiveFocus;

      const collectBlockPlainText = (n: Descendant): string =>
        isTextNode(n) ? n.text : n.children.map(collectBlockPlainText).join('');
      const focusBlockPath = effectiveFocus
        ? resolveBlockPathForPoint(effectiveFocus)
        : null;
      const focusBlockNode = focusBlockPath ? readNode(focusBlockPath) : null;
      const focusBlockEl =
        domSel?.focusNode instanceof Element
          ? domSel.focusNode
          : (domSel?.focusNode?.parentElement ?? editable);
      const computedDir =
        doc.defaultView?.getComputedStyle?.(focusBlockEl)?.direction ?? 'ltr';
      const hasBidi =
        computedDir === 'rtl' ||
        (focusBlockNode !== null &&
          BIDI_RTL_RE.test(collectBlockPlainText(focusBlockNode)));

      let moved = false;
      if (
        hasBidi &&
        domSel &&
        domSel.focusNode &&
        inEditable(domSel.focusNode) &&
        !isForeign(domSel.focusNode)
      ) {
        const beforeNode = domSel.focusNode;
        const beforeOffset = domSel.focusOffset;
        const beforeMember = isSetRoot() ? effectiveFocus?.path[0] : undefined;
        try {
          if (
            modifyDOMSelection(
              domSel,
              event.shiftKey ? 'extend' : 'move',
              isEnd ? 'forward' : 'backward',
              'lineboundary'
            ) &&
            domSel.anchorNode &&
            domSel.focusNode &&
            inEditable(domSel.anchorNode) &&
            inEditable(domSel.focusNode) &&
            !isForeign(domSel.anchorNode) &&
            !isForeign(domSel.focusNode)
          ) {
            const nextAnchor = fromDOMPoint(
              editable,
              getBlock,
              domSel.anchorNode,
              domSel.anchorOffset,
              getSelectionHintIdx()
            );
            const nextFocus = fromDOMPoint(
              editable,
              getBlock,
              domSel.focusNode,
              domSel.focusOffset,
              nextAnchor?.path[0] ?? getSelectionHintIdx()
            );
            if (
              nextAnchor &&
              nextFocus &&
              (beforeMember === undefined || nextFocus.path[0] === beforeMember)
            ) {
              // native-override: keep line-edge selection clamped inside current member instead of crossing native boundaries
              event.preventDefault();
              moved = true;
              if (
                domSel.focusNode !== beforeNode ||
                domSel.focusOffset !== beforeOffset ||
                !activeSel ||
                comparePoints(activeSel.anchor, nextAnchor) !== 0 ||
                comparePoints(activeSel.focus, nextFocus) !== 0
              ) {
                editor.tx(
                  (tx) => {
                    tx.setSelection({
                      anchor: withRoot(nextAnchor),
                      focus: withRoot(nextFocus),
                      kind: 'text',
                      ...(root && root !== 'main' ? { root } : {}),
                    });
                  },
                  { origin: 'dom:selection', save: false }
                );
              }
            }
          }
        } catch {
          // Fall through to model-level line/block edge resolution
        }
      }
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
          const leaves: Array<{ readonly path: Path; readonly text: string }> =
            [];
          const walk = (cur: Descendant, p: Path) => {
            if (isTextNode(cur)) {
              leaves.push({ path: p, text: cur.text });
            } else {
              for (let i = 0; i < cur.children.length; i += 1) {
                walk(cur.children[i], [...p, i]);
              }
            }
          };
          walk(node, path);
          if (fromEnd) {
            for (const entry of leaves) {
              const cmp = pathCompare(entry.path, effectiveFocus.path);
              if (cmp < 0) continue;
              const startFrom = cmp === 0 ? effectiveFocus.offset : 0;
              const nlIdx = entry.text.indexOf('\n', startFrom);
              if (nlIdx !== -1) return { offset: nlIdx, path: entry.path };
            }
          } else {
            for (let i = leaves.length - 1; i >= 0; i -= 1) {
              const entry = leaves[i];
              const cmp = pathCompare(entry.path, effectiveFocus.path);
              if (cmp > 0) continue;
              const sliceEnd =
                cmp === 0 ? effectiveFocus.offset : entry.text.length;
              const nlIdx = entry.text.slice(0, sliceEnd).lastIndexOf('\n');
              if (nlIdx !== -1) return { offset: nlIdx + 1, path: entry.path };
            }
          }
          return null;
        };
        const findBlockEdge = (
          node: Descendant,
          path: Path,
          fromEnd: boolean
        ): Point | null => {
          if (isTextNode(node)) {
            return { offset: fromEnd ? node.text.length : 0, path };
          }
          if (isElementNode(node)) {
            const start = fromEnd ? node.children.length - 1 : 0;
            const step = fromEnd ? -1 : 1;
            for (let i = start; i >= 0 && i < node.children.length; i += step) {
              const hit = findBlockEdge(
                node.children[i],
                [...path, i],
                fromEnd
              );
              if (hit) return hit;
            }
          }
          return null;
        };
        const edgePt =
          findSoftBreakEdge(focusBlockNode, focusBlockPath, isEnd) ??
          findBlockEdge(focusBlockNode, focusBlockPath, isEnd);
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
    if (
      !event.defaultPrevented &&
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
            const runWordDel = () =>
              deleteTextTx(
                pt.path,
                startOff,
                delLen,
                { offset: startOff, path: pt.path },
                'input:deleteWordBackward',
                true
              );
            if (hasCmdMw('delete')) {
              runCmdMwInTx(
                'delete',
                { direction: 'backward', unit: 'word' },
                runWordDel,
                {
                  merge: true,
                  origin: 'input:deleteWordBackward',
                  tags: ['semantic-command'],
                }
              );
              syncSelectionToDOM();
            } else {
              runWordDel();
            }
          }
        }
      }
    }
    if (
      !event.defaultPrevented &&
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
      const runLineDel = () =>
        handleLineBackwardDelete(
          'input:deleteSoftLineBackward',
          activeSel,
          isRange
        );
      if (hasCmdMw('delete')) {
        runCmdMwInTx(
          'delete',
          { direction: 'backward', unit: 'line' },
          runLineDel,
          {
            merge: false,
            origin: 'input:deleteSoftLineBackward',
            tags: ['semantic-command'],
          }
        );
        syncSelectionToDOM();
      } else {
        runLineDel();
      }
      return;
    }
    if (
      !event.defaultPrevented &&
      isSetRoot() &&
      (event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'Home' ||
        event.key === 'End' ||
        event.key === 'PageUp' ||
        event.key === 'PageDown')
    ) {
      const domSel = getDomSel();
      const hintIdx = getSelectionHintIdx();
      const liveAnchor =
        domSel?.anchorNode &&
        inEditable(domSel.anchorNode) &&
        !isForeign(domSel.anchorNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.anchorNode,
              domSel.anchorOffset,
              hintIdx
            )
          : (getActiveSelection()?.anchor ?? null);
      const liveFocus =
        domSel?.focusNode &&
        inEditable(domSel.focusNode) &&
        !isForeign(domSel.focusNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.focusNode,
              domSel.focusOffset,
              liveAnchor?.path[0] ?? hintIdx
            )
          : (getActiveSelection()?.focus ?? null);
      if (liveAnchor && liveFocus) {
        const memberIdx = liveAnchor.path[0];
        const memberStart = getMemberEdgePoint(memberIdx, false);
        const memberEnd = getMemberEdgePoint(memberIdx, true);
        const collapsed = comparePoints(liveAnchor, liveFocus) === 0;
        const isBackwardKey =
          event.key === 'ArrowUp' ||
          event.key === 'ArrowLeft' ||
          event.key === 'PageUp';
        const isForwardKey =
          event.key === 'ArrowDown' ||
          event.key === 'ArrowRight' ||
          event.key === 'PageDown';
        if (
          memberStart &&
          isBackwardKey &&
          comparePoints(liveFocus, memberStart) <= 0 &&
          (event.shiftKey || collapsed)
        ) {
          // native-override: clamp backward arrow navigation at isolated member start boundary
          event.preventDefault();
          ps.pendingKeyNavClamp = null;
          return;
        }
        if (
          memberEnd &&
          isForwardKey &&
          comparePoints(liveFocus, memberEnd) >= 0 &&
          (event.shiftKey || collapsed)
        ) {
          // native-override: clamp forward arrow navigation at isolated member end boundary
          event.preventDefault();
          ps.pendingKeyNavClamp = null;
          return;
        }
        ps.pendingKeyNavClamp = {
          anchor: liveAnchor,
          memberIdx,
          shiftKey: event.shiftKey,
        };
      }
    }
    if (
      !event.defaultPrevented &&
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
      !event.defaultPrevented &&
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
      !event.defaultPrevented &&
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
      !event.defaultPrevented &&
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
        const focusVoidPath = findEnclosingVoidPath(focus.path);
        if (focusVoidPath && focusVoidPath.length === 1 && !isSetRoot()) {
          const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (adjBlock) {
            nextFocus = isForward
              ? {
                  offset: 0,
                  path: isElementNode(adjBlock)
                    ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                    : [adjBlockIdx],
                }
              : findLastLeafPoint(adjBlock, [adjBlockIdx]);
          }
        } else if (focusVoidPath && focusVoidPath.length > 1) {
          if (!isVertical) {
            const voidParentPath = focusVoidPath.slice(0, -1);
            const voidIdx = focusVoidPath.at(-1) ?? 0;
            const voidParentNode = readNode(voidParentPath);
            if (voidParentNode && isElementNode(voidParentNode)) {
              const adjIdx = voidIdx + (isForward ? 1 : -1);
              if (adjIdx >= 0 && adjIdx < voidParentNode.children.length) {
                const adjChild = voidParentNode.children[adjIdx];
                if (isTextNode(adjChild)) {
                  nextFocus = {
                    offset: isForward ? 0 : adjChild.text.length,
                    path: [...voidParentPath, adjIdx],
                  };
                } else if (isElementNode(adjChild)) {
                  nextFocus =
                    !isForward && !isVoidBlock(adjChild)
                      ? findLastLeafPoint(adjChild, [...voidParentPath, adjIdx])
                      : {
                          offset: 0,
                          path: findFirstLeafPath(adjChild.children, [
                            ...voidParentPath,
                            adjIdx,
                          ]),
                        };
                }
              } else if (voidParentPath.length === 1 && !isSetRoot()) {
                const adjBlockIdx = voidParentPath[0] + (isForward ? 1 : -1);
                const adjBlock =
                  adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
                if (adjBlock) {
                  nextFocus = isForward
                    ? {
                        offset: 0,
                        path: isElementNode(adjBlock)
                          ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                          : [adjBlockIdx],
                      }
                    : findLastLeafPoint(adjBlock, [adjBlockIdx]);
                }
              }
            }
          } else if (!isSetRoot()) {
            const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
            const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
            if (adjBlock) {
              nextFocus = isForward
                ? {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  }
                : findLastLeafPoint(adjBlock, [adjBlockIdx]);
            }
          }
        } else if (
          !isVertical &&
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
            if (adjSib && isElementNode(adjSib) && isVoidBlock(adjSib)) {
              nextFocus = {
                offset: 0,
                path: findFirstLeafPath(adjSib.children, [
                  ...parentPath,
                  adjIdx,
                ]),
              };
            } else if (
              !isSetRoot() &&
              ((isForward && leafIdx === parentNode.children.length - 1) ||
                (!isForward && leafIdx === 0))
            ) {
              const blockIdx = focus.path[0] ?? 0;
              const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
              const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
              if (
                adjBlock &&
                isElementNode(adjBlock) &&
                isVoidBlock(adjBlock) &&
                !isInlineTypeName(adjBlock.type, isSchemaInline)
              ) {
                nextFocus = {
                  offset: 0,
                  path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
                };
              }
            } else if (
              !event.isTrusted &&
              !hasActiveProjectedViewSelection() &&
              adjSib &&
              isTextNode(adjSib) &&
              adjSib.text.length > 0
            ) {
              const step = isForward
                ? (adjSib.text.codePointAt(0) ?? 0) > 0xff_ff
                  ? 2
                  : 1
                : adjSib.text.length >= 2 &&
                    adjSib.text.charCodeAt(adjSib.text.length - 1) >= 0xdc_00 &&
                    adjSib.text.charCodeAt(adjSib.text.length - 1) <= 0xdf_ff
                  ? 2
                  : 1;
              nextFocus = {
                offset: isForward ? step : adjSib.text.length - step,
                path: [...parentPath, adjIdx],
              };
            }
          } else if (!event.isTrusted && !hasActiveProjectedViewSelection()) {
            if (isForward && focus.offset < leaf.text.length) {
              const step =
                (leaf.text.codePointAt(focus.offset) ?? 0) > 0xff_ff ? 2 : 1;
              nextFocus = {
                offset: Math.min(leaf.text.length, focus.offset + step),
                path: focus.path,
              };
            } else if (!isForward && focus.offset > 0) {
              const prevCode = leaf.text.charCodeAt(focus.offset - 1);
              const step =
                focus.offset >= 2 && prevCode >= 0xdc_00 && prevCode <= 0xdf_ff
                  ? 2
                  : 1;
              nextFocus = {
                offset: Math.max(0, focus.offset - step),
                path: focus.path,
              };
            }
          }
        } else if (isVertical && !isSetRoot()) {
          const blockIdx = focus.path[0] ?? 0;
          const curBlock = getBlock(blockIdx);
          const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (
            curBlock &&
            isElementNode(curBlock) &&
            adjBlock &&
            isElementNode(adjBlock) &&
            isVoidBlock(adjBlock) &&
            !isInlineTypeName(adjBlock.type, isSchemaInline)
          ) {
            const edgePt: Point = isForward
              ? findLastLeafPoint(curBlock, [blockIdx])
              : {
                  offset: 0,
                  path: findFirstLeafPath(curBlock.children, [blockIdx]),
                };
            let shouldEnterVoid = comparePoints(focus, edgePt) === 0;
            if (!shouldEnterVoid) {
              const focusDom = toDOMPoint(slotView, focus, null, getBlock);
              const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
              if (!focusDom || !edgeDom) {
                shouldEnterVoid = true;
              } else {
                const focusRange = doc.createRange();
                focusRange.setStart(focusDom[0], focusDom[1]);
                focusRange.collapse(true);
                const focusRect =
                  focusRange.getClientRects()[0] ??
                  focusRange.getBoundingClientRect();
                const edgeRange = doc.createRange();
                edgeRange.setStart(edgeDom[0], edgeDom[1]);
                edgeRange.collapse(true);
                const edgeRect =
                  edgeRange.getClientRects()[0] ??
                  edgeRange.getBoundingClientRect();
                if (
                  !focusRect ||
                  !edgeRect ||
                  (focusRect.height === 0 && focusRect.width === 0) ||
                  (edgeRect.height === 0 && edgeRect.width === 0)
                ) {
                  shouldEnterVoid = true;
                } else {
                  const tol = Math.max(4, (focusRect.height || 16) * 0.6);
                  shouldEnterVoid = isForward
                    ? Math.abs(focusRect.bottom - edgeRect.bottom) <= tol
                    : Math.abs(focusRect.top - edgeRect.top) <= tol;
                }
              }
            }
            if (shouldEnterVoid) {
              nextFocus = {
                offset: 0,
                path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
              };
            }
          }
        }
        if (!nextFocus && !isSetRoot()) {
          const rootChildren = editor.read.children(root);
          const readChildrenAt = (
            parentP: Path
          ): readonly Descendant[] | null => {
            let list: readonly Descendant[] = rootChildren;
            for (const idx of parentP) {
              const child = list[idx];
              if (!child || !isElementNode(child)) return null;
              list = child.children;
            }
            return list;
          };
          const descendLeaf = (
            startNode: Descendant,
            startPath: Path,
            forward: boolean
          ): { readonly length: number; readonly path: Path } | null => {
            let cur: Descendant = startNode;
            const p = [...startPath];
            while (isElementNode(cur)) {
              if (cur.children.length === 0) return null;
              const idx = forward ? 0 : cur.children.length - 1;
              p.push(idx);
              cur = cur.children[idx];
            }
            return isTextNode(cur)
              ? { length: cur.text.length, path: p }
              : null;
          };
          const stepLeaf = (
            fromPath: Path,
            stepDir: 1 | -1
          ): { readonly length: number; readonly path: Path } | null => {
            for (let d = fromPath.length - 1; d >= 0; d -= 1) {
              const parentP = fromPath.slice(0, d);
              const siblings = readChildrenAt(parentP);
              if (!siblings) continue;
              for (
                let idx = fromPath[d] + stepDir;
                idx >= 0 && idx < siblings.length;
                idx += stepDir
              ) {
                const hit = descendLeaf(
                  siblings[idx],
                  [...parentP, idx],
                  stepDir > 0
                );
                if (hit) return hit;
              }
            }
            return null;
          };
          const curLeafNode = readNode(focus.path);
          if (curLeafNode && isTextNode(curLeafNode)) {
            const atHorizEdge =
              !isVertical &&
              (isForward
                ? focus.offset >= curLeafNode.text.length
                : focus.offset <= 0);
            if (atHorizEdge || isVertical) {
              const stepDir: 1 | -1 = isForward ? 1 : -1;
              let cand = stepLeaf(focus.path, stepDir);
              if (isVertical) {
                const curBlockPath = resolveBlockPathForPoint(focus);
                while (
                  cand &&
                  pathEquals(
                    resolveBlockPathForPoint({ offset: 0, path: cand.path }),
                    curBlockPath
                  )
                ) {
                  cand = stepLeaf(cand.path, stepDir);
                }
              }
              if (cand && isPathInsideHiddenSkipBoundary(cand.path)) {
                while (cand && isPathInsideHiddenSkipBoundary(cand.path)) {
                  cand = stepLeaf(cand.path, stepDir);
                }
                if (cand) {
                  nextFocus = {
                    offset: isVertical
                      ? isForward
                        ? 0
                        : cand.length
                      : isForward
                        ? Math.min(1, cand.length)
                        : Math.max(0, cand.length - 1),
                    path: cand.path,
                  };
                } else {
                  // native-override: stop horizontal selection expansion cleanly at document boundary without native leak
                  event.preventDefault();
                  return;
                }
              }
            }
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
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown')
    ) {
      const isBlockElementRtl = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        const win = doc.defaultView;
        return typeof win?.getComputedStyle === 'function'
          ? win.getComputedStyle(el).direction === 'rtl'
          : false;
      };
      const rawNodeSel = editor.read.selection();
      if (rawNodeSel?.kind === 'node' && rawNodeSel.paths.length > 0) {
        const rawNodeRoot =
          'root' in rawNodeSel && typeof rawNodeSel.root === 'string'
            ? rawNodeSel.root === 'main'
              ? undefined
              : rawNodeSel.root
            : undefined;
        if (rawNodeRoot === root) {
          const objPath = rawNodeSel.paths[0];
          const objNode = readNode(objPath);
          if (objNode && isElementNode(objNode) && isObjectBlock(objNode)) {
            const isObjRtl = isBlockElementRtl(
              findElementDomForPath(objPath) ?? editable
            );
            const isBackward =
              event.key === 'ArrowUp' ||
              (isObjRtl
                ? event.key === 'ArrowRight'
                : event.key === 'ArrowLeft');
            if (!isBackward && hasEnterableCaption(objPath, objNode)) {
              const capStart: Point = {
                offset: 0,
                path: findFirstLeafPath(objNode.children, objPath),
              };
              // native-override: forward arrow from selected object enters editable caption instead of skipping node
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, capStart);
                },
                { origin: 'input:arrowIntoCaption', save: false }
              );
              syncSelectionToDOM();
              return;
            }
            const parentPath = objPath.slice(0, -1);
            const curIdx = objPath.at(-1) ?? 0;
            const adjIdx = curIdx + (isBackward ? -1 : 1);
            const adjPath: Path = [...parentPath, adjIdx];
            const adjNode = adjIdx >= 0 ? readNode(adjPath) : null;
            if (adjNode) {
              // native-override: arrow key from selected object moves selection to adjacent sibling block in model
              event.preventDefault();
              editor.tx(
                (tx) => {
                  if (
                    adjNode &&
                    isElementNode(adjNode) &&
                    isObjectBlock(adjNode)
                  ) {
                    if (isBackward && hasEnterableCaption(adjPath, adjNode)) {
                      commitCollapsedSelection(
                        tx,
                        findLastLeafPoint(adjNode, adjPath)
                      );
                    } else {
                      commitObjectNodeSelection(tx, adjPath);
                    }
                  } else if (isBackward) {
                    commitCollapsedSelection(
                      tx,
                      findLastLeafPoint(adjNode, adjPath)
                    );
                  } else {
                    commitCollapsedSelection(tx, {
                      offset: 0,
                      path: isElementNode(adjNode)
                        ? findFirstLeafPath(adjNode.children, adjPath)
                        : adjPath,
                    });
                  }
                },
                { origin: 'input:arrowOutOfObject', save: false }
              );
              syncSelectionToDOM();
              return;
            }
            // native-override: keep object node selected at root edge when no adjacent sibling exists
            event.preventDefault();
            return;
          }
        }
      }
      const sel = getActiveSelection();
      if (sel) {
        if (
          isCollapsedSelection(sel) &&
          (event.key === 'ArrowRight' || event.key === 'ArrowDown') &&
          editable.hasAttribute('data-editor-owner-root')
        ) {
          const rootChildren = editor.read.children(root);
          const lastIdx = rootChildren.length - 1;
          const lastPt =
            lastIdx >= 0
              ? findLastLeafPoint(rootChildren[lastIdx], [lastIdx])
              : null;
          let atTrailingEnd = Boolean(
            lastPt && comparePoints(sel.anchor, lastPt) >= 0
          );
          if (
            !atTrailingEnd &&
            event.key === 'ArrowDown' &&
            lastPt &&
            sel.anchor.path[0] === lastIdx
          ) {
            const leaf = readNode(sel.anchor.path);
            if (
              !leaf ||
              !isTextNode(leaf) ||
              !leaf.text.slice(sel.anchor.offset).includes('\n')
            ) {
              atTrailingEnd = true;
            }
          }
          if (atTrailingEnd) {
            const ownerEditable =
              editable.parentElement?.closest<HTMLElement>(
                '[data-editor="true"]'
              ) ?? null;
            let hasFollowingEditable = false;
            if (ownerEditable) {
              let topChild: HTMLElement | null = editable;
              while (
                topChild &&
                topChild.parentElement &&
                topChild.parentElement !== ownerEditable
              ) {
                topChild = topChild.parentElement;
              }
              if (topChild && topChild.parentElement === ownerEditable) {
                for (
                  let sib = topChild.nextElementSibling as HTMLElement | null;
                  sib;
                  sib = sib.nextElementSibling as HTMLElement | null
                ) {
                  if (
                    sib.hasAttribute('data-editor-spacer') ||
                    sib.hasAttribute('data-virtual-spacer') ||
                    sib.hasAttribute('data-editor-root-chrome-ignore') ||
                    sib.hasAttribute('data-editor-drop-cursor') ||
                    sib.hasAttribute('data-editor-view-selection')
                  ) {
                    continue;
                  }
                  hasFollowingEditable = true;
                  break;
                }
              }
            }
            if (!hasFollowingEditable) {
              // native-override: block native arrow escape when no editable sibling follows current position
              event.preventDefault();
              return;
            }
          }
        }
        const isBackward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
        if (!isCollapsedSelection(sel)) {
          if (
            findEnclosingVoidPath(sel.anchor.path) ||
            findEnclosingVoidPath(sel.focus.path)
          ) {
            const cmp = comparePoints(sel.anchor, sel.focus);
            const targetPt = isBackward
              ? cmp <= 0
                ? sel.anchor
                : sel.focus
              : cmp >= 0
                ? sel.anchor
                : sel.focus;
            // native-override: collapse expanded selection to directional edge in model instead of browser collapse
            event.preventDefault();
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'input:arrowVoidCollapse', save: false }
            );
            syncSelectionToDOM();
            return;
          }
        } else {
          const voidPath = findEnclosingVoidPath(sel.anchor.path);
          const isHorizontalArrow =
            event.key === 'ArrowLeft' || event.key === 'ArrowRight';
          if (voidPath && voidPath.length === 1) {
            const blockIdx = voidPath[0];
            const adjBlockIdx = blockIdx + (isBackward ? -1 : 1);
            const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
            if (adjBlock) {
              const targetPt: Point = isBackward
                ? findLastLeafPoint(adjBlock, [adjBlockIdx])
                : {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  };
              // native-override: step caret across void block boundary into adjacent block in model
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, targetPt);
                },
                { origin: 'input:arrowOutOfVoid', save: false }
              );
              syncSelectionToDOM();
              return;
            }
          } else if (voidPath && voidPath.length > 1 && isHorizontalArrow) {
            const parentPath = voidPath.slice(0, -1);
            const voidIdx = voidPath.at(-1) ?? 0;
            const parentNode = readNode(parentPath);
            let targetPt: Point | null = null;
            if (parentNode && isElementNode(parentNode)) {
              const adjIdx = voidIdx + (isBackward ? -1 : 1);
              if (adjIdx >= 0 && adjIdx < parentNode.children.length) {
                const adjChild = parentNode.children[adjIdx];
                if (isTextNode(adjChild)) {
                  targetPt = {
                    offset: isBackward ? adjChild.text.length : 0,
                    path: [...parentPath, adjIdx],
                  };
                } else if (isElementNode(adjChild)) {
                  targetPt =
                    isBackward && !isVoidBlock(adjChild)
                      ? findLastLeafPoint(adjChild, [...parentPath, adjIdx])
                      : {
                          offset: 0,
                          path: findFirstLeafPath(adjChild.children, [
                            ...parentPath,
                            adjIdx,
                          ]),
                        };
                }
              } else if (parentPath.length === 1) {
                const adjBlockIdx = parentPath[0] + (isBackward ? -1 : 1);
                const adjBlock =
                  adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
                if (adjBlock) {
                  targetPt = isBackward
                    ? findLastLeafPoint(adjBlock, [adjBlockIdx])
                    : {
                        offset: 0,
                        path: isElementNode(adjBlock)
                          ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                          : [adjBlockIdx],
                      };
                }
              }
            }
            if (targetPt) {
              const resolvedTarget = targetPt;
              // native-override: move caret past inline void or block boundary to computed target point in model
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, resolvedTarget);
                },
                { origin: 'input:arrowOutOfVoid', save: false }
              );
              syncSelectionToDOM();
              return;
            }
          } else if (!voidPath) {
            if (isHorizontalArrow && sel.anchor.path.length >= 2) {
              const leaf = readNode(sel.anchor.path);
              const parentPath = sel.anchor.path.slice(0, -1);
              const leafIdx = sel.anchor.path.at(-1) ?? 0;
              const parentNode = readNode(parentPath);
              if (
                leaf &&
                isTextNode(leaf) &&
                parentNode &&
                isElementNode(parentNode) &&
                (isBackward
                  ? sel.anchor.offset <= 0
                  : sel.anchor.offset >= leaf.text.length)
              ) {
                const adjIdx = leafIdx + (isBackward ? -1 : 1);
                const adjChild =
                  adjIdx >= 0 && adjIdx < parentNode.children.length
                    ? parentNode.children[adjIdx]
                    : null;
                if (
                  adjChild &&
                  isElementNode(adjChild) &&
                  isVoidBlock(adjChild) &&
                  isInlineTypeName(adjChild.type, isSchemaInline)
                ) {
                  const targetPt: Point = {
                    offset: 0,
                    path: findFirstLeafPath(adjChild.children, [
                      ...parentPath,
                      adjIdx,
                    ]),
                  };
                  // native-override: step into adjacent inline element leaf in model without trapping browser caret
                  event.preventDefault();
                  editor.tx(
                    (tx) => {
                      commitCollapsedSelection(tx, targetPt);
                    },
                    { origin: 'input:arrowIntoVoid', save: false }
                  );
                  syncSelectionToDOM();
                  return;
                }
              }
            }
            if (!isSetRoot()) {
              const isAtBlockVisualEdge = (
                blockNodeForEdge: ElementNode,
                blockPathForEdge: Path,
                edgeBackward: boolean
              ): boolean => {
                if (isHorizontalArrow) {
                  const edgePt: Point = edgeBackward
                    ? {
                        offset: 0,
                        path: findFirstLeafPath(
                          blockNodeForEdge.children,
                          blockPathForEdge
                        ),
                      }
                    : findLastLeafPoint(blockNodeForEdge, blockPathForEdge);
                  return comparePoints(sel.anchor, edgePt) === 0;
                }
                const edgePt: Point = edgeBackward
                  ? {
                      offset: 0,
                      path: findFirstLeafPath(
                        blockNodeForEdge.children,
                        blockPathForEdge
                      ),
                    }
                  : findLastLeafPoint(blockNodeForEdge, blockPathForEdge);
                if (comparePoints(sel.anchor, edgePt) === 0) return true;
                const caretRect = getCaretViewportRect(editable);
                const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
                if (!caretRect || !edgeDom) return true;
                const edgeRange = doc.createRange();
                edgeRange.setStart(edgeDom[0], edgeDom[1]);
                edgeRange.collapse(true);
                const edgeRect =
                  edgeRange.getClientRects()[0] ??
                  edgeRange.getBoundingClientRect();
                if (
                  !edgeRect ||
                  (edgeRect.height === 0 && edgeRect.width === 0)
                ) {
                  return true;
                }
                const tol = Math.max(4, (caretRect.height || 16) * 0.6);
                return edgeBackward
                  ? Math.abs(caretRect.top - edgeRect.top) <= tol
                  : Math.abs(caretRect.bottom - edgeRect.bottom) <= tol;
              };

              const enclosingObjPath = findEnclosingObjectBlockPath(
                sel.anchor.path
              );
              if (enclosingObjPath) {
                const enclosingObj = readNode(enclosingObjPath);
                const enclosingBlockEl =
                  findElementDomForPath(enclosingObjPath);
                const captionBackward = isHorizontalArrow
                  ? isBlockElementRtl(enclosingBlockEl)
                    ? event.key === 'ArrowRight'
                    : event.key === 'ArrowLeft'
                  : isBackward;
                if (
                  enclosingObj &&
                  isElementNode(enclosingObj) &&
                  isObjectBlock(enclosingObj) &&
                  isAtBlockVisualEdge(
                    enclosingObj,
                    enclosingObjPath,
                    captionBackward
                  )
                ) {
                  if (captionBackward) {
                    // native-override: backward arrow at caption start selects enclosing object node in model
                    event.preventDefault();
                    editor.tx(
                      (tx) => {
                        commitObjectNodeSelection(tx, enclosingObjPath);
                      },
                      { origin: 'input:arrowOutOfCaption', save: false }
                    );
                    syncSelectionToDOM();
                    return;
                  }
                  const nextAdjPath = nextSiblingPath(enclosingObjPath);
                  const nextAdjNode = readNode(nextAdjPath);
                  if (nextAdjNode) {
                    // native-override: forward arrow at caption end exits object block to next sibling in model
                    event.preventDefault();
                    editor.tx(
                      (tx) => {
                        if (isObjectBlock(nextAdjNode)) {
                          commitObjectNodeSelection(tx, nextAdjPath);
                        } else {
                          commitCollapsedSelection(tx, {
                            offset: 0,
                            path: isElementNode(nextAdjNode)
                              ? findFirstLeafPath(
                                  nextAdjNode.children,
                                  nextAdjPath
                                )
                              : nextAdjPath,
                          });
                        }
                      },
                      { origin: 'input:arrowOutOfCaption', save: false }
                    );
                    syncSelectionToDOM();
                    return;
                  }
                }
              }

              const curBlockPath = resolveBlockPathForPoint(sel.anchor);
              const curParentPath = curBlockPath.slice(0, -1);
              const curSibIdx = curBlockPath.at(-1) ?? 0;
              const curBlock = readNode(curBlockPath);
              const curBlockEl = findElementDomForPath(curBlockPath);
              const blockMoveBackward = isHorizontalArrow
                ? isBlockElementRtl(curBlockEl)
                  ? event.key === 'ArrowRight'
                  : event.key === 'ArrowLeft'
                : isBackward;
              const adjSibIdx = curSibIdx + (blockMoveBackward ? -1 : 1);
              const adjBlockPath: Path = [...curParentPath, adjSibIdx];
              const adjBlock = adjSibIdx >= 0 ? readNode(adjBlockPath) : null;
              if (
                curBlock &&
                isElementNode(curBlock) &&
                adjBlock &&
                isElementNode(adjBlock) &&
                (isObjectBlock(adjBlock) ||
                  (isVoidBlock(adjBlock) &&
                    !isInlineTypeName(adjBlock.type, isSchemaInline))) &&
                isAtBlockVisualEdge(curBlock, curBlockPath, blockMoveBackward)
              ) {
                // native-override: select adjacent object or void block in model when crossing visual block edge
                event.preventDefault();
                if (isObjectBlock(adjBlock)) {
                  editor.tx(
                    (tx) => {
                      if (
                        blockMoveBackward &&
                        hasEnterableCaption(adjBlockPath, adjBlock)
                      ) {
                        commitCollapsedSelection(
                          tx,
                          findLastLeafPoint(adjBlock, adjBlockPath)
                        );
                      } else {
                        commitObjectNodeSelection(tx, adjBlockPath);
                      }
                    },
                    { origin: 'input:arrowIntoObject', save: false }
                  );
                } else {
                  const targetPt: Point = {
                    offset: 0,
                    path: findFirstLeafPath(adjBlock.children, adjBlockPath),
                  };
                  editor.tx(
                    (tx) => {
                      commitCollapsedSelection(tx, targetPt);
                    },
                    { origin: 'input:arrowIntoVoid', save: false }
                  );
                }
                syncSelectionToDOM();
                return;
              }
            }
          }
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
      if (isForward) {
        if (pt.offset < leaf.text.length) {
          const step = codePointStep(leaf.text, pt.offset, true);
          return {
            handledBoundary: false,
            nextPt: {
              offset: Math.min(leaf.text.length, pt.offset + step),
              path: pt.path,
            },
          };
        }
        let nextTextIdx = -1;
        let skippedNonSelectable = false;
        let hitSelectableElement = false;
        for (let i = leafIdx + 1; i < parentNode.children.length; i += 1) {
          const sib = parentNode.children[i];
          if (isTextNode(sib)) {
            if (sib.text.length > 0) {
              nextTextIdx = i;
              break;
            }
          } else if (
            isElementNode(sib) &&
            !editor.kit.schema.getElementBehavior(sib.type).selectable
          ) {
            skippedNonSelectable = true;
            continue;
          } else {
            hitSelectableElement = true;
            break;
          }
        }
        if (nextTextIdx !== -1) {
          const nextLeaf = parentNode.children[nextTextIdx] as TextNode;
          const step = codePointStep(nextLeaf.text, 0, true);
          return {
            handledBoundary: false,
            nextPt: {
              offset: Math.min(nextLeaf.text.length, step),
              path: [...parentPath, nextTextIdx],
            },
          };
        }
        if (
          (leafIdx === parentNode.children.length - 1 ||
            (skippedNonSelectable && !hitSelectableElement)) &&
          !isInlineTypeName(parentNode.type, isSchemaInline) &&
          !isTableCellNode(parentNode) &&
          !findEnclosingTableCellPath(pt.path) &&
          !isSetRoot()
        ) {
          const curBlockPath = resolveBlockPathForPoint(pt);
          if (curBlockPath.length === 1) {
            const nextBlockIdx = curBlockPath[0] + 1;
            const nextBlock = getBlock(nextBlockIdx);
            if (
              nextBlock &&
              !(
                isElementNode(nextBlock) &&
                !editor.kit.schema.getElementBehavior(nextBlock.type).selectable
              )
            ) {
              return {
                handledBoundary: false,
                nextPt: {
                  offset: 0,
                  path: isElementNode(nextBlock)
                    ? findFirstLeafPath(nextBlock.children, [nextBlockIdx])
                    : [nextBlockIdx],
                },
              };
            }
            return { handledBoundary: true, nextPt: null };
          }
        }
        if (skippedNonSelectable) {
          return { handledBoundary: true, nextPt: null };
        }
        return { handledBoundary: false, nextPt: null };
      }
      if (pt.offset > 0) {
        const step = codePointStep(leaf.text, pt.offset, false);
        return {
          handledBoundary: false,
          nextPt: {
            offset: Math.max(0, pt.offset - step),
            path: pt.path,
          },
        };
      }
      let prevTextIdx = -1;
      let skippedNonSelectable = false;
      let hitSelectableElement = false;
      for (let i = leafIdx - 1; i >= 0; i -= 1) {
        const sib = parentNode.children[i];
        if (isTextNode(sib)) {
          if (sib.text.length > 0) {
            prevTextIdx = i;
            break;
          }
        } else if (
          isElementNode(sib) &&
          !editor.kit.schema.getElementBehavior(sib.type).selectable
        ) {
          skippedNonSelectable = true;
          continue;
        } else {
          hitSelectableElement = true;
          break;
        }
      }
      if (prevTextIdx !== -1) {
        const prevLeaf = parentNode.children[prevTextIdx] as TextNode;
        const step = codePointStep(prevLeaf.text, prevLeaf.text.length, false);
        return {
          handledBoundary: false,
          nextPt: {
            offset: Math.max(0, prevLeaf.text.length - step),
            path: [...parentPath, prevTextIdx],
          },
        };
      }
      if (
        (leafIdx === 0 || (skippedNonSelectable && !hitSelectableElement)) &&
        !isInlineTypeName(parentNode.type, isSchemaInline) &&
        !isTableCellNode(parentNode) &&
        !findEnclosingTableCellPath(pt.path) &&
        !isSetRoot()
      ) {
        const curBlockPath = resolveBlockPathForPoint(pt);
        if (curBlockPath.length === 1) {
          const prevBlockIdx = curBlockPath[0] - 1;
          if (prevBlockIdx >= 0) {
            const prevBlock = getBlock(prevBlockIdx);
            if (
              prevBlock &&
              !(
                isElementNode(prevBlock) &&
                !editor.kit.schema.getElementBehavior(prevBlock.type).selectable
              )
            ) {
              return {
                handledBoundary: false,
                nextPt: findLastLeafPoint(prevBlock, [prevBlockIdx]),
              };
            }
            return { handledBoundary: true, nextPt: null };
          }
          return { handledBoundary: true, nextPt: null };
        }
      }
      if (skippedNonSelectable) {
        return { handledBoundary: true, nextPt: null };
      }
      return { handledBoundary: false, nextPt: null };
    };
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const blockElForWm =
          slotView.getBlockElement(sel.focus.path[0] ?? 0) ?? editable;
        const cs = doc.defaultView?.getComputedStyle?.(blockElForWm);
        const wm = cs?.writingMode ?? '';
        if (wm.startsWith('vertical-') || wm.startsWith('sideways-')) {
          const inlineReversed =
            (wm === 'sideways-lr') !== (cs?.direction === 'rtl');
          const isForward = (event.key === 'ArrowDown') !== inlineReversed;
          let nextPt: Point | null = null;
          let handledBoundary = false;
          if (!isCollapsedSelection(sel)) {
            nextPt =
              comparePoints(sel.anchor, sel.focus) <= 0
                ? isForward
                  ? sel.focus
                  : sel.anchor
                : isForward
                  ? sel.anchor
                  : sel.focus;
          } else {
            ({ handledBoundary, nextPt } = stepCollapsedGrapheme(
              sel.anchor,
              isForward
            ));
          }
          if (nextPt || handledBoundary) {
            // native-override: step across grapheme cluster or inline boundary in model so caret never splits emoji or escapes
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
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'ArrowDown'
    ) {
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const tablePath = findEnclosingTablePath(sel.anchor.path);
        if (
          tablePath &&
          tablePath.length === 1 &&
          tablePath[0] === editor.read.blockCount(root) - 1
        ) {
          const tableNode = readNode(tablePath);
          const cellPath = findEnclosingTableCellPath(sel.anchor.path);
          if (
            tableNode &&
            isElementNode(tableNode) &&
            cellPath &&
            cellPath.length >= 2 &&
            cellPath[1] === tableNode.children.length - 1
          ) {
            const leaf = readNode(sel.anchor.path);
            if (!leaf || !isTextNode(leaf) || !leaf.text.includes('\n')) {
              // native-override: prevent browser ArrowDown from escaping last table row when cell has single visual line
              event.preventDefault();
              return;
            }
          }
        }
      }
    }
    if (
      !event.defaultPrevented &&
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
        sel.anchor.offset === sel.focus.offset
      ) {
        const cellPath = findEnclosingTableCellPath(sel.anchor.path);
        if (
          cellPath &&
          cellPath.length >= 3 &&
          sel.anchor.path.length === cellPath.length + 1 &&
          sel.anchor.path[cellPath.length] === 0
        ) {
          const rowPath = cellPath.slice(0, -1);
          const cellIdx = cellPath.at(-1) ?? 0;
          let prevCellPath: Path | null = null;
          if (cellIdx > 0) {
            prevCellPath = [...rowPath, cellIdx - 1];
          } else {
            const rowIdx = rowPath.at(-1) ?? 0;
            if (rowIdx > 0) {
              const prevRowPath = [...rowPath.slice(0, -1), rowIdx - 1];
              const prevRow = readNode(prevRowPath);
              if (
                prevRow &&
                isElementNode(prevRow) &&
                prevRow.children.length > 0
              ) {
                prevCellPath = [...prevRowPath, prevRow.children.length - 1];
              }
            }
          }
          const prevCell = prevCellPath ? readNode(prevCellPath) : null;
          if (
            prevCellPath &&
            prevCell &&
            isElementNode(prevCell) &&
            isTableCellNode(prevCell) &&
            prevCell.children.length === 1 &&
            isTextNode(prevCell.children[0]) &&
            prevCell.children[0].text.length === 0
          ) {
            // native-override: place caret directly into empty previous table cell in model instead of browser skip
            event.preventDefault();
            const targetPt: Point = { offset: 0, path: [...prevCellPath, 0] };
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'input:arrowLeftEmptyCell', save: false }
            );
            syncSelectionToDOM();
            return;
          }
        }
        if (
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
    }
    // Model-owned word movement: Option+ArrowLeft/Right on Apple, Ctrl+ArrowLeft/Right (honoring Shift)
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      ((isApple && event.altKey && !event.ctrlKey) ||
        (event.ctrlKey && !event.altKey))
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const isForward = event.key === 'ArrowRight';
        const basePt =
          !event.shiftKey && !isCollapsedSelection(sel)
            ? isForward
              ? comparePoints(sel.anchor, sel.focus) >= 0
                ? sel.anchor
                : sel.focus
              : comparePoints(sel.anchor, sel.focus) <= 0
                ? sel.anchor
                : sel.focus
            : sel.focus;
        const blockPath = resolveBlockPathForPoint(basePt);
        const blockNode = readNode(blockPath);
        if (blockNode && isElementNode(blockNode)) {
          const leaves: Array<{
            readonly end: number;
            readonly path: Path;
            readonly start: number;
            readonly text: string;
          }> = [];
          let fullText = '';
          const walkLeaves = (node: Descendant, p: Path) => {
            if (isTextNode(node)) {
              const start = fullText.length;
              fullText += node.text;
              leaves.push({
                end: fullText.length,
                path: p,
                start,
                text: node.text,
              });
            } else if (isElementNode(node)) {
              for (let i = 0; i < node.children.length; i += 1) {
                walkLeaves(node.children[i], [...p, i]);
              }
            }
          };
          walkLeaves(blockNode, blockPath);
          const curLeafEntry = leaves.find((l) =>
            pathEquals(l.path, basePt.path)
          );
          let nextFocus: Point | null = null;
          if (curLeafEntry) {
            const globalOff = curLeafEntry.start + basePt.offset;
            const atBlockEdge = isForward
              ? globalOff >= fullText.length
              : globalOff <= 0;
            if (!atBlockEdge) {
              const targetOff = isForward
                ? findWordBoundaryForwardOffset(fullText, globalOff)
                : findWordBoundaryBackwardOffset(fullText, globalOff);
              for (let i = 0; i < leaves.length; i += 1) {
                const entry = leaves[i];
                if (isForward) {
                  if (targetOff <= entry.end && targetOff >= entry.start) {
                    if (
                      targetOff === entry.start &&
                      i > 0 &&
                      leaves[i - 1].end === targetOff
                    ) {
                      nextFocus = {
                        offset: leaves[i - 1].text.length,
                        path: leaves[i - 1].path,
                      };
                    } else {
                      nextFocus = {
                        offset: targetOff - entry.start,
                        path: entry.path,
                      };
                    }
                    break;
                  }
                } else if (targetOff >= entry.start && targetOff <= entry.end) {
                  if (
                    targetOff === entry.end &&
                    i + 1 < leaves.length &&
                    leaves[i + 1].start === targetOff &&
                    leaves[i + 1].text.length > 0
                  ) {
                    nextFocus = { offset: 0, path: leaves[i + 1].path };
                  } else {
                    nextFocus = {
                      offset: targetOff - entry.start,
                      path: entry.path,
                    };
                  }
                  break;
                }
              }
            } else if (!isSetRoot()) {
              const curCell = findEnclosingTableCellPath(basePt.path);
              const topIdx = basePt.path[0] ?? 0;
              const adjIdx = topIdx + (isForward ? 1 : -1);
              const adjBlock = adjIdx >= 0 ? getBlock(adjIdx) : null;
              if (!curCell && adjBlock) {
                nextFocus = isForward
                  ? {
                      offset: 0,
                      path: isElementNode(adjBlock)
                        ? findFirstLeafPath(adjBlock.children, [adjIdx])
                        : [adjIdx],
                    }
                  : findLastLeafPoint(adjBlock, [adjIdx]);
              }
            }
          }
          // native-override: move word navigation caret through model word boundaries across blocks and inline nodes
          event.preventDefault();
          if (nextFocus) {
            const resolvedNext = nextFocus;
            const nextAnchor = event.shiftKey ? sel.anchor : resolvedNext;
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: withRoot(nextAnchor),
                  focus: withRoot(resolvedNext),
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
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
    // Apple Option+(Shift+)ArrowUp/Down: move/extend to paragraph start/end (or prev/next paragraph edge)
    if (
      !event.defaultPrevented &&
      isApple &&
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const isDown = event.key === 'ArrowDown';
        const basePt =
          !event.shiftKey && !isCollapsedSelection(sel)
            ? isDown
              ? comparePoints(sel.anchor, sel.focus) >= 0
                ? sel.anchor
                : sel.focus
              : comparePoints(sel.anchor, sel.focus) <= 0
                ? sel.anchor
                : sel.focus
            : sel.focus;
        const blockPath = resolveBlockPathForPoint(basePt);
        const blockNode = readNode(blockPath);
        let nextFocus: Point | null = null;
        if (blockNode && isElementNode(blockNode)) {
          const edgePt: Point = isDown
            ? findLastLeafPoint(blockNode, blockPath)
            : {
                offset: 0,
                path: findFirstLeafPath(blockNode.children, blockPath),
              };
          if (comparePoints(basePt, edgePt) !== 0) {
            nextFocus = edgePt;
          } else if (!isSetRoot()) {
            const curCell = findEnclosingTableCellPath(basePt.path);
            const topIdx = basePt.path[0] ?? 0;
            const adjIdx = topIdx + (isDown ? 1 : -1);
            const adjBlock = adjIdx >= 0 ? getBlock(adjIdx) : null;
            if (!curCell && adjBlock) {
              nextFocus = isDown
                ? findLastLeafPoint(adjBlock, [adjIdx])
                : {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjIdx])
                      : [adjIdx],
                  };
            }
          }
        }
        // native-override: move block-level navigation caret through model paragraph boundaries across blocks
        event.preventDefault();
        if (nextFocus) {
          const resolvedNext = nextFocus;
          const nextAnchor = event.shiftKey ? sel.anchor : resolvedNext;
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: withRoot(nextAnchor),
                focus: withRoot(resolvedNext),
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
          syncSelectionToDOM(undefined, true);
          scheduleCaretReveal();
        }
        return;
      }
    }
    if (
      !event.defaultPrevented &&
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
      !event.defaultPrevented &&
      !ctx.isReadOnly() &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'Delete'
    ) {
      const pt = getActiveTextPoint();
      if (pt) {
        const blockPath = pt.path.slice(0, -1);
        const blockNode = readNode(blockPath);
        const leaf = readNode(pt.path);
        if (blockNode && isElementNode(blockNode) && leaf && isTextNode(leaf)) {
          const leafIdx = pt.path.at(-1) ?? 0;
          const tailLen = leaf.text.length - pt.offset;
          const trailingSibs = blockNode.children.length - 1 - leafIdx;
          if (tailLen > 0 || trailingSibs > 0) {
            // native-override: macOS Cmd+Delete removes remainder of line through model transaction instead of native DOM
            event.preventDefault();
            runTx((tx) => {
              if (trailingSibs > 0) {
                tx.removeNodes(blockPath, leafIdx + 1, trailingSibs, root);
              }
              if (tailLen > 0) {
                tx.deleteText(pt.path, pt.offset, tailLen, root);
              }
              commitCollapsedSelection(tx, pt);
            }, 'input:deleteHardLineForward');
          }
        }
      }
    }
  };

  const onKeyUpEditable = (rawEvent: Event) => {
    ps.pendingKeyNavClamp = null;
    const curRawSel = editor.read.selection();
    const curRawSelKind = curRawSel?.kind;
    if (
      !ctx.compLease.active &&
      (curRawSelKind === 'grid' || curRawSelKind === 'node')
    ) {
      const rawSelRoot = (curRawSel as { readonly root?: string }).root;
      const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      if (normRawSelRoot === root) {
        const domSel = getDomSel();
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.isCollapsed &&
          domSel.anchorNode &&
          inEditable(domSel.anchorNode) &&
          !ctx.isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
          !isForeign(domSel.anchorNode)
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            ctx.setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      }
    }
    if (
      !ctx.compLease.active &&
      curRawSelKind !== 'grid' &&
      curRawSelKind !== 'node' &&
      !hasActiveProjectedViewSelection() &&
      !ctx.hasExternalTextHeldSelection() &&
      !ctx.hasUnmountedVirtualizedSelection()
    ) {
      const domSel = getDomSel();
      if (
        !ctx.shouldGuardProjectedSelection(domSel) &&
        domSel?.anchorNode &&
        domSel.focusNode &&
        inEditable(domSel.anchorNode) &&
        !ctx.isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
        !isForeign(domSel.anchorNode) &&
        (domSel.anchorNode !== ctx.getCachedDomSel().aNode ||
          domSel.anchorOffset !== ctx.getCachedDomSel().aOff ||
          domSel.focusNode !== ctx.getCachedDomSel().fNode ||
          domSel.focusOffset !== ctx.getCachedDomSel().fOff)
      ) {
        ctx.onSelectionChange();
      }
    }
    if (!ctx.isAndroid || !ctx.getPendingAndroidCtrlDelete()) return;
    const event = rawEvent as KeyboardEvent;
    const lowerKey = event.key.toLowerCase();
    if (lowerKey === 'z' || event.code === 'KeyZ') {
      ctx.clearAndroidCtrlState();
      if (!ctx.isReadOnly()) {
        const hist = editor.getPort(HistoryReplayPort);
        if (hist) {
          if (event.shiftKey) hist.redo();
          else hist.undo();
          syncSelectionToDOM();
        }
      }
      return;
    }
    if (lowerKey === 'y' || event.code === 'KeyY') {
      ctx.clearAndroidCtrlState();
      if (!ctx.isReadOnly()) {
        const hist = editor.getPort(HistoryReplayPort);
        if (hist) {
          hist.redo();
          syncSelectionToDOM();
        }
      }
      return;
    }
    if (event.key === 'Backspace' || event.code === 'Backspace') {
      const deferred = ctx.getPendingAndroidCtrlDelete();
      ctx.clearAndroidCtrlState();
      if (deferred && !ctx.isReadOnly()) {
        runDeferredAndroidCtrlDelete(deferred.inputType);
      }
    }
  };

  const runDeferredAndroidCtrlDelete = (deferredType: string) => {
    if (ctx.isReadOnly()) return;
    const curSel = getActiveSelection();
    const curIsRange = curSel !== null && !isCollapsedSelection(curSel);
    if (deferredType === 'deleteContentBackward') {
      ctx.handleCharDelete(false, curSel, curIsRange);
    } else {
      const pt = getActiveTextPoint();
      if (pt) {
        const leaf = readNode(pt.path);
        if (leaf && isTextNode(leaf) && pt.offset > 0) {
          const startOff = findWordBackwardStart(leaf.text, pt.offset);
          const delLen = pt.offset - startOff;
          if (delLen > 0) {
            deleteTextTx(
              pt.path,
              startOff,
              delLen,
              { offset: startOff, path: pt.path },
              'input:deleteWordBackward',
              true
            );
          }
        }
      }
    }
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
