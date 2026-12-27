import * as C from '../../core';
import * as CMD from '../../core/command';
import * as CP from '../../core/commit-pipeline';
import { collectNodeText } from '../../core/node-query';
import {
  getOrInit,
  isFunction,
  isObj,
  isString,
} from '../../core/plugin-utils';
import { mapPath, mapPoint } from '../../core/step-mapping';
import { normalizeRoot } from '../../core/step-validate';
import * as TF from '../../core/transfer-formats';
import { isPointLike, isRangeLike } from '../../core/tx-delete';
import { optRoot, parentAndIndex } from '../../core/tx-utils';
import { clampOffset, elOf, getAttr, isIdleEl, isNode } from '../dom-tree';
import { runEditableKeyDownHandler } from '../editable-keydown.internal';
import {
  isEditableActiveTarget,
  isInsideNonEditableDescendant,
  isOwnedBlockVoidContentNode,
} from '../editing-host';
import {
  type DispatcherTarget,
  getDocumentHostDispatcher,
  listen,
} from '../host/dispatcher';
import { isAltGraphEvent } from '../hotkey-match.internal';
import {
  DEFER_COMPOSITION_MERGE_TAG,
  isComposingKeyEvent,
} from '../ime-runtime';
import * as IH from '../input-helpers';
import {
  lineEdge,
  navigationPoint,
  removeInlineAndMergeSiblings,
  resolveBounceFreeMotion,
  wordDeleteOffset,
} from '../motion';
import {
  createDOMObserver,
  type DOMObserver,
  getComposedEventTarget,
} from '../observer';
import {
  getActiveElement,
  isIOSBrowser,
  usesAppleDOMHotkeys,
} from '../platform';
import { posAtCoords } from '../pointer';
import { toDOMPoint } from '../reconciler';
import * as SW from '../selection-writes';
import { bindEditorStages, type Listener } from '../stages';
import type * as T from '../types';
import { historyKey, replayHistory, watchKeyboard } from './android';
import * as OPS from './commands';
import {
  collectDirtyDOMMutations,
  collectLeafOwnedDomTexts,
  computeTextDelta,
  readLogicalLeafText,
  resolveLeafTextSliceBounds,
} from './dom-diff';
import { inputFeatures } from './features';
import { insertMarkedText } from './marks';
import { isObjectBlock } from './object-selection';
import { fromDOMPoint, getDeco, isExcludedCopyBlock } from './points';
import type { Transfer, TransferMount } from './transfer';

export type ControllerOptions = T.MountOptions &
  TransferMount['options'] & {
    readonly remount?: () => void;
    readonly repairBlock: (index: number, block: C.Descendant) => void;
  };

/** Lifecycle and selection-sync handle returned by attachInputController. */
export interface InputControllerHandle {
  readonly afterCommit: (
    commit: C.Commit,
    track: T.DOMSyncTrack,
    structureChanged: boolean,
    isLocal: boolean,
    focused: boolean
  ) => boolean;
  readonly beforeCommit: () => T.DOMSyncTrack;
  readonly deferComp: (blockIndex: number) => void;
  readonly destroy: () => void;
  readonly isComposing: () => boolean;
  readonly observer: DOMObserver;
  readonly onFocusIn: () => void;
  readonly onSessionSwapped: () => void;
  readonly settleInput: () => void;
  readonly syncSelectionToDOM: (
    track?: T.DOMSyncTrack,
    forceResetRanges?: boolean | 'repaint',
    overrideSel?: C.TextSelection | null
  ) => void;
  readonly syncView: (focused: boolean) => boolean;
  readonly updateHandlers: (patch: Partial<T.MountOptions>) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
}

interface CompositionState {
  baseLeafText: string;
  basePath: C.Path | null;
  blockIndex: number;
  data: string;
  interveningSteps: C.Step[];
  mergedWithStart: boolean;
  nodeReplace: boolean;
  parentPath: C.Path | null;
  startPoint: C.Point | null;
}

interface PlatformFlags {
  readonly android: boolean;
  readonly mobile: boolean;
  readonly safari: boolean;
}

const UA_CACHE =
  /*#__PURE__*/
  new WeakMap<
    Document,
    { readonly flags: PlatformFlags; readonly ua: string }
  >();

const readPlatformFlags = (doc: Document): PlatformFlags => {
  const ua = doc.defaultView?.navigator?.userAgent ?? '';
  const hit = UA_CACHE.get(doc);
  if (hit && hit.ua === ua) return hit.flags;
  const android = /Android/i.test(ua);
  const flags: PlatformFlags = {
    android,
    mobile: android || isIOSBrowser(doc),
    safari: /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua),
  };
  UA_CACHE.set(doc, { flags, ua });
  return flags;
};

const IME_HOST_STYLE = 'position:fixed;pointer-events:none;';
const MANAGED_EVENTS = [
  'beforeinput',
  'blur',
  'click',
  'compositionend',
  'compositionstart',
  'compositionupdate',
  'copy',
  'cut',
  'dragend',
  'dragover',
  'dragstart',
  'drop',
  'focus',
  'input',
  'keydown',
  'keyup',
  'mousedown',
  'paste',
  'pointerdown',
] as const;

/**
 * Single split-ownership DOM input engine backed by one real MutationObserver DOMObserver.
 * Browser owns plain inline text, IME, autocorrect, and spellcheck directly in the DOM;
 * model owns structural splits, merges, cross-boundary deletes, shortcuts, clipboard, and object/void selection.
 */
export function createInputEngine(
  editable: HTMLElement,
  editor: C.Editor,
  slotView: T.MountedBlockSlotView,
  foreignSurfaces: T.ForeignSurfaceRegistry,
  initialOptions: ControllerOptions
): InputControllerHandle {
  const doc = editable.ownerDocument;
  const root = normalizeRoot(initialOptions.root ?? editor?.state.root);
  const platform = readPlatformFlags(doc);
  const dispatcher = getDocumentHostDispatcher(doc);
  const deferredCompBlocks = new Set<number>();

  let options = initialOptions;
  let readOnly = initialOptions.readOnly === true;
  let destroyed = false;
  let listenersBound = false;
  let pointerCaptureBound = false;
  let captureListener: EventListenerObject | null = null;
  let stagesHandle: ReturnType<typeof bindEditorStages> | null = null;
  let keyboardWatcher: ReturnType<typeof watchKeyboard> | null = null;
  let transfer: Transfer | null = null;
  let transferEvents: Map<string, EventListener[]> | null = null;
  let transferCleanups: Array<() => void> = [];
  let transferCtx: (TransferMount & Record<string, unknown>) | null = null;

  let composing: CompositionState | null = null;
  let compositionEndedAt = 0;
  let nodeImeHost: HTMLSpanElement | null = null;
  let hiddenNodeEls: HTMLElement[] = [];

  let flushScheduled = false;
  let armedInputOrigin: string | null = null;
  let armedCaretAfter: number | undefined;
  let pendingUncancelable: (() => void) | null = null;
  let inNativeCommit = false;
  let inCommandDepth = 0;
  let writingSelection = false;
  let domSyncedDuringTx = false;
  let activeTextNode: Node | null = null;
  let syncedSelection: C.TextSelection | null = null;
  let pinnedCaret: C.Point | null = null;
  let cancelProvisional: (() => void) | null = null;

  let pointerState: 0 | 1 | 2 | 3 = 0;
  let dragSelectAnchor: C.Point | null = null;
  let dragSelectOrigin = { x: 0, y: 0 };
  let tripleClickPoint: C.Point | null = null;
  let docMoveCleanup: (() => void) | null = null;
  let dragFromBlock: number | null = null;
  let plainPasteArmed = false;
  let navHistory: {
    dir: string | null;
    prev1: C.Point | null;
    prev2: C.Point | null;
  } = {
    dir: null,
    prev1: null,
    prev2: null,
  };

  const blockAt = (i: number) => C.blockAt(editor, i, root);
  const makeRange = (a: C.Point, b = a) => OPS.makeRange(root, a, b);
  const setPoint = (tx: C.Transaction, a: C.Point, b = a) =>
    OPS.setPoint(root, tx, a, b);
  const textBlock = (p: C.Path, tx?: C.Transaction) =>
    OPS.textBlockPathOf(editor, root, p, tx);
  const adjPt = (p: C.Point, fwd: boolean) =>
    OPS.adjacentPoint(editor, root, p, fwd);
  const hasFlag = (p: C.Point, ro: boolean) =>
    OPS.hasAncestorFlag(editor, root, p, ro);
  const isLocked = (sel: C.TextSelection) =>
    OPS.isSelectionLocked(editor, root, sel);
  const isVoid = (sel: C.Selection | null | undefined) =>
    OPS.isVoidCaret(editor, root, sel);
  const runRules = (
    pt: C.Point,
    tr: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
    txt = ''
  ) => OPS.applyInputRules(editor, root, pt, tr, txt);

  const isFocused = () => getActiveElement(doc) === editable;
  const isSetRoot = () =>
    getAttr(editable, 'data-editor-root-structure') === 'set';
  const isPointerPressed = (): boolean =>
    pointerState === 1 ||
    pointerState === 2 ||
    Boolean(transfer?.isPointerPressed()) ||
    Boolean(peerController?.isPointerPressed());
  const pinCaretEdge = (sel: C.TextSelection | null) => {
    pinnedCaret =
      sel && !isPointerPressed() && IH.isCollapsedSelection(sel)
        ? sel.focus
        : null;
  };
  const isProjectedSelection = (): boolean => {
    const e = editor as {
      __externalTextHeldSelection?: boolean;
      __projectedViewSelection?: unknown;
    };
    return Boolean(
      e.__externalTextHeldSelection ||
      e.__projectedViewSelection ||
      (CP.unwrapParentEditor(editor) as { __projectedViewSelection?: unknown })
        .__projectedViewSelection
    );
  };
  const isForeignTarget = (target: EventTarget | null): boolean => {
    if (foreignSurfaces.contains(target)) return true;
    const m =
      target !== editable
        ? elOf(target)?.closest?.(
            'input,textarea,select,[data-foreign-surface]'
          )
        : null;
    return Boolean(m && m !== editable && editable.contains(m));
  };
  const isForeignEvent = (ev: Event) =>
    isForeignTarget(getComposedEventTarget(ev));
  const inEditable = (node: Node | null): boolean =>
    Boolean(
      node &&
      editable.contains(node) &&
      !IH.isInsideNestedEditorRoot(editable, node) &&
      (!foreignSurfaces.contains(node) ||
        isOwnedBlockVoidContentNode(editable, node, foreignSurfaces))
    );
  const textSelection = (): C.TextSelection | null => {
    const s = editor.state.selection;
    return s?.kind === 'text' && IH.selectionRoot(s) === root ? s : null;
  };
  const toDomPoint = (pt: C.Point) => toDOMPoint(slotView, pt, null, blockAt);
  const hitCoords = (e: MouseEvent) =>
    posAtCoords(editable, blockAt, e.clientX, e.clientY);
  const eventBlockIndex = (ev: Event): number | undefined => {
    const t = getComposedEventTarget(ev);
    return isNode(t)
      ? IH.findEnclosingBlockEl(editable, t)?.__edBlockIdx
      : undefined;
  };
  const repairBlock = (index: number) => {
    const b = blockAt(index);
    if (b) options.repairBlock(index, b);
  };
  const revealKeyboard = () => {
    keyboardWatcher ??= watchKeyboard(editable, options.scrollContainer);
    keyboardWatcher?.reveal();
  };
  const clearPointerOp = () => {
    dragSelectAnchor = null;
    tripleClickPoint = null;
    docMoveCleanup?.();
    docMoveCleanup = null;
  };
  const clearNodeImeHost = () => {
    if (nodeImeHost) {
      observer.ignore(() => nodeImeHost?.remove());
      nodeImeHost = null;
    }
    for (const el of hiddenNodeEls) el.style.opacity = '';
    hiddenNodeEls = [];
  };
  const clearEditableSelection = () => {
    const dom = SW.getSelectionForEditable(editable);
    if (
      dom?.rangeCount &&
      (inEditable(dom.anchorNode) || inEditable(dom.focusNode))
    ) {
      SW.clearDOMSelection(dom, SW.getTreeForEditable(editable));
    }
  };
  const resetTransientState = () => {
    composing = null;
    armedInputOrigin = null;
    armedCaretAfter = undefined;
    pendingUncancelable = null;
    slotView.clearPins?.('composition');
    deferredCompBlocks.clear();
    pinnedCaret = null;
    dragFromBlock = null;
    pointerState = 0;
    clearNodeImeHost();
    SW.restoreUnlockedInlineVoids(editable);
  };

  const readSelection = (pts = observer.sample()): C.TextSelection | null => {
    if (!pts || !inEditable(pts.anchor[0]) || !inEditable(pts.focus[0])) {
      return null;
    }
    const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
    const a = fromDOMPoint(editable, blockAt, aN, aO);
    const same = aN === fN && aO === fO;
    const b = same ? a : fromDOMPoint(editable, blockAt, fN, fO);
    if (!a || !b) return null;
    if (isSetRoot() && a.path[0] !== b.path[0]) {
      const i = a.path[0];
      const m = blockAt(i);
      return C.isElementNode(m)
        ? makeRange(
            a,
            i < b.path[0]
              ? IH.findLastLeafPoint(m, [i])
              : IH.firstLeafPoint(m.children, [i])
          )
        : null;
    }
    if (same) {
      const assoc = SW.getRecordedSelectionAssoc(
        SW.getTreeForEditable(editable)
      );
      if (assoc !== undefined) return makeRange({ ...a, assoc });
    }
    return makeRange(a, b);
  };
  const activeSelection = () => textSelection() ?? readSelection();

  const writeDomSelection = (
    aN: Node,
    aO: number,
    fN: Node,
    fO: number,
    opts?: Parameters<DOMObserver['writeSelection']>[4]
  ): boolean => {
    if (destroyed) return false;
    writingSelection = true;
    try {
      return observer.writeSelection(aN, aO, fN, fO, {
        ...opts,
        foreignSurfaces: opts?.foreignSurfaces ?? foreignSurfaces,
      });
    } finally {
      writingSelection = false;
    }
  };

  const canReplaceNode = (
    sel: Extract<C.Selection, { kind: 'node' }>
  ): boolean =>
    Boolean(
      sel.paths.length &&
      IH.selectionRoot(sel) === root &&
      !readOnly &&
      !isSetRoot() &&
      !options.nodeSelectionFocus &&
      !sel.paths.some((p) => hasFlag({ offset: 0, path: p }, true))
    );

  const inNodeImeHost = (): boolean => {
    const dom = nodeImeHost?.isConnected
      ? SW.getSelectionForEditable(editable)
      : null;
    return Boolean(dom?.isCollapsed && nodeImeHost?.contains(dom.anchorNode));
  };

  const parkNodeImeHost = () => {
    const dom = SW.getSelectionForEditable(editable);
    if (
      dom?.rangeCount &&
      dom.anchorNode?.isConnected &&
      !inEditable(dom.anchorNode)
    ) {
      return;
    }
    if (nodeImeHost?.parentNode !== editable || nodeImeHost.textContent) {
      nodeImeHost?.remove();
      const host = doc.createElement('span');
      host.setAttribute('data-editor-root-chrome-ignore', 'true');
      host.setAttribute('data-editor-node-selection-ime', 'true');
      host.appendChild(doc.createElement('br'));
      observer.ignore(() => editable.appendChild(host));
      nodeImeHost = host;
    }
    nodeImeHost.style.cssText = `${IME_HOST_STYLE}top:0;opacity:0`;
    writeDomSelection(nodeImeHost, 0, nodeImeHost, 0, { force: true });
  };

  const syncSelectionToDOM = (
    _track?: T.DOMSyncTrack,
    force?: boolean | 'repaint',
    override?: C.TextSelection | null
  ) => {
    if (destroyed || composing || isProjectedSelection()) return;
    const current = override ?? editor.state.selection;
    if (current?.kind === 'node' || current?.kind === 'grid') {
      syncedSelection = null;
      if (IH.selectionRoot(current) !== root) return;
      const isNodeSel = current.kind === 'node';
      const focusTarget = isNodeSel
        ? IH.nodeFocusTarget(editable, options.nodeSelectionFocus)
        : null;
      const active = getActiveElement(doc);
      if (
        focusTarget?.isConnected &&
        focusTarget !== active &&
        !isPointerPressed() &&
        isIdleEl(active, doc)
      ) {
        focusTarget.focus({ preventScroll: true });
      }
      if (
        isNodeSel &&
        canReplaceNode(current) &&
        isFocused() &&
        !isPointerPressed()
      ) {
        parkNodeImeHost();
      } else {
        clearNodeImeHost();
        clearEditableSelection();
      }
      return;
    }
    clearNodeImeHost();
    const sel = override ?? textSelection();
    if (!sel || (!force && !readOnly && !isFocused())) return;
    const a = toDomPoint(sel.anchor);
    const b = IH.isCollapsedSelection(sel) ? a : toDomPoint(sel.focus);
    if (!a || !b) return;
    if (
      writeDomSelection(a[0], a[1], b[0], b[1], {
        assoc: sel.focus.assoc,
        backward: IH.comparePoints(sel.anchor, sel.focus) > 0,
        force,
      })
    ) {
      activeTextNode = a[0];
    }
    syncedSelection = sel;
    pinCaretEdge(sel);
  };

  const commitSelection = (
    next: C.Selection | null,
    syncForce?: boolean,
    origin = 'dom:selection'
  ) => {
    editor.tx((tx) => tx.setSelection(next), { origin, save: false });
    if (syncForce !== undefined) syncSelectionToDOM(undefined, syncForce);
  };

  const txSync = (
    fn: (tx: C.Transaction) => void,
    origin: string,
    force?: boolean
  ): boolean => {
    domSyncedDuringTx = false;
    const c = editor.tx(fn, { origin });
    if (c && (!domSyncedDuringTx || force)) {
      syncSelectionToDOM(undefined, force);
    }
    return Boolean(c);
  };

  const semTx = (
    fn: (tx: C.Transaction) => void,
    origin: string,
    merge?: boolean
  ): C.Commit | null => {
    domSyncedDuringTx = false;
    const c = editor.tx(fn, { merge, origin, tags: ['semantic-command'] });
    if (!domSyncedDuringTx && !inNativeCommit) syncSelectionToDOM();
    return c;
  };

  const runHistory = (redo: boolean) =>
    Boolean(replayHistory(editor, redo) && (syncSelectionToDOM(), true));

  const readTargetRange = (
    ev: InputEvent
  ): readonly [C.Point, C.Point] | null => {
    try {
      const t = ev.getTargetRanges?.()[0];
      if (!t || !inEditable(t.startContainer) || !inEditable(t.endContainer)) {
        return null;
      }
      const a = fromDOMPoint(
        editable,
        blockAt,
        t.startContainer,
        t.startOffset
      );
      const b = fromDOMPoint(editable, blockAt, t.endContainer, t.endOffset);
      return a && b ? [a, b] : null;
    } catch {
      return null;
    }
  };

  const canImportSelection = (
    active = getActiveElement(doc),
    liveDom = SW.getSelectionForEditable(editable)
  ) =>
    !isForeignTarget(active) &&
    (isIdleEl(active, doc) ||
      isEditableActiveTarget(editable, active, foreignSurfaces) ||
      !liveDom?.isCollapsed) &&
    !isProjectedSelection() &&
    !SW.isVirtualHideSuppressed(editable);

  const isInlineAt = (pt: C.Point) => {
    const n = C.nodeGet(editor, OPS.parentOf(pt.path), root);
    return C.isElementNode(n) && editor.state.schema.isInline(n);
  };

  const isInlinePeer = (p: C.Point, other: C.Point): boolean => {
    const leaf = C.nodeGet(editor, p.path, root);
    if (!C.isTextNode(leaf)) return false;
    const pBp = textBlock(p.path);
    const pIn = isInlineAt(p);
    for (const fwd of [false, true]) {
      if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
      const n = adjPt(p, fwd);
      if (
        n &&
        !IH.comparePoints(n, other) &&
        C.pathEquals(textBlock(n.path), pBp) &&
        !C.pathEquals(OPS.parentOf(n.path), OPS.parentOf(p.path)) &&
        (pIn || isInlineAt(n))
      ) {
        return true;
      }
    }
    return false;
  };

  const importSelection = (force?: boolean | Event) => {
    if (
      writingSelection ||
      composing ||
      destroyed ||
      armedInputOrigin !== null
    ) {
      return;
    }
    const active = getActiveElement(doc);
    const liveDom = SW.getSelectionForEditable(editable);
    SW.restoreUnlockedInlineVoids(
      editable,
      liveDom?.isCollapsed ? null : liveDom?.anchorNode,
      liveDom?.isCollapsed ? null : liveDom?.focusNode
    );
    if (!canImportSelection(active, liveDom)) return;
    peerController?.observeSelection();
    if (
      (
        editable as HTMLElement & {
          __edShouldGuardProjectedSelection?: (s: Selection | null) => boolean;
        }
      ).__edShouldGuardProjectedSelection?.(liveDom)
    ) {
      return;
    }
    const pts = observer.sample();
    if (pts && observer.isSpuriousFocusReset(pts)) {
      syncSelectionToDOM(undefined, true);
      return;
    }
    const prev = textSelection();
    const changed = observer.readSelection(pts);
    if (force !== true && prev && prev === syncedSelection && pts && !changed) {
      return;
    }
    const next = readSelection(pts);
    if (
      !readOnly &&
      isIdleEl(active, doc) &&
      editor.lastCommit()?.docChanged &&
      !isPointerPressed() &&
      prev &&
      !IH.isCollapsedSelection(prev) &&
      next &&
      IH.isCollapsedSelection(next)
    ) {
      return;
    }
    if (
      !next &&
      readOnly &&
      prev &&
      !IH.isCollapsedSelection(prev) &&
      !liveDom?.rangeCount &&
      !peerController?.hasPeers()
    ) {
      commitSelection(null);
    }
    const curSel = editor.state.selection;
    const isObjSel = curSel?.kind === 'node' || curSel?.kind === 'grid';
    if (
      isObjSel &&
      !isPointerPressed() &&
      (typeof force !== 'object' || force.isTrusted) &&
      next &&
      IH.isCollapsedSelection(next)
    ) {
      syncSelectionToDOM();
    }
    if (!next || isObjSel) return;
    if (
      pinnedCaret &&
      !isPointerPressed() &&
      prev &&
      IH.isCollapsedSelection(prev) &&
      !IH.comparePoints(prev.focus, pinnedCaret) &&
      IH.isCollapsedSelection(next) &&
      isInlinePeer(prev.focus, next.focus)
    ) {
      return;
    }
    const apply = () => {
      if (
        !prev ||
        IH.comparePoints(prev.anchor, next.anchor) ||
        IH.comparePoints(prev.focus, next.focus)
      ) {
        commitSelection(next);
      }
      syncedSelection = textSelection();
    };
    if (peerController) peerController.importSelection(next, apply);
    else apply();
  };

  const applyTextInTx = (
    tx: C.Transaction,
    sel: C.TextSelection,
    text: string,
    origin: string,
    collapsed: boolean,
    typing: boolean,
    initialMarks: Record<string, unknown> | null
  ) => {
    const f = inputFeatures(editor);
    if (f.applyModelEdit?.(editor, tx, sel, text, origin, root)) return;
    let marks = initialMarks;
    let pt = collapsed
      ? sel.anchor
      : OPS.eraseRange(
          editor,
          root,
          slotView,
          clearEditableSelection,
          tx,
          sel,
          text ? 'replace' : 'delete'
        );
    if (
      collapsed &&
      typing &&
      f.insertTextExitingInlineLink?.(tx, pt, text, getTransferCtx())
    ) {
      return;
    }
    if (typing && !collapsed && !marks) {
      marks = OPS.leafMarksOf(C.getNodeAtDoc(tx.getValue(), pt.path, root));
    }
    const lines =
      origin === 'input:insertLineBreak' || typing
        ? [text]
        : text.replaceAll('\r\n', '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (i) {
        const leaf = C.getNodeAtDoc(tx.getValue(), pt.path, root);
        if (
          origin === 'input:insertParagraph' &&
          C.isTextNode(leaf) &&
          leaf.text[pt.offset] === '\n'
        ) {
          C.textDeleteAt(tx, pt, 1, root);
        }
        pt = OPS.splitBlockAt(editor, root, tx, pt);
        if (i === 1 && lines.length > 2 && origin !== 'input:insertParagraph') {
          const bPath = OPS.parentOf(pt.path);
          const block = C.getNodeAtDoc(tx.getValue(), bPath, root);
          const nextLeaf = C.getNodeAtDoc(tx.getValue(), pt.path, root);
          const pType = OPS.paraTypeOf(editor);
          if (
            !pt.offset &&
            !pt.path.at(-1) &&
            C.isElementNode(block) &&
            block.type === pType &&
            Object.keys(block).every(
              (k) => k === 'type' || k === 'children' || k === 'id'
            ) &&
            C.isTextNode(nextLeaf) &&
            Object.keys(nextLeaf).length === 1
          ) {
            const [par, idx] = parentAndIndex(bPath);
            const mid = lines.slice(1, -1);
            tx.insertNodes(
              par,
              idx,
              mid.map((t) => ({ children: [{ text: t }], type: pType })),
              root
            );
            pt = { offset: 0, path: [...par, idx + mid.length, 0] };
            i = lines.length - 1;
          }
        }
        setPoint(tx, pt);
      }
      if (lines[i]) {
        pt = insertMarkedText(tx, pt, lines[i], marks, root);
        marks = null;
      }
    }
    if (!text || text === '\n') {
      setPoint(tx, pt);
      const active = C.getNodeAtDoc(tx.getValue(), pt.path, root);
      const carry = OPS.leafMarksOf(C.nodeGet(editor, sel.anchor.path, root));
      if (carry) {
        if (
          !text &&
          platform.android &&
          !C.pathEquals(sel.anchor.path, pt.path)
        ) {
          tx.setStoredMarks(carry);
        } else if (C.isTextNode(active) && !active.text) {
          tx.setLeafMarks(
            pt.path,
            Object.fromEntries(Object.keys(carry).map((k) => [k, undefined])),
            root
          );
          tx.setStoredMarks(carry);
        }
      }
      if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
    }
  };

  const runCommand = (
    name: string,
    input: unknown,
    origin: string,
    next: (
      value: unknown,
      tx?: C.Transaction,
      cmd?: CMD.Command<any, any>
    ) => unknown,
    merge?: boolean
  ): unknown => {
    const { builtinCommands, commandOverrides } = editor.state.plugins;
    const cmd = builtinCommands?.get(name);
    if (!cmd || !CMD.hasCommandOverrides(commandOverrides, cmd)) {
      return next(input);
    }
    const committed = semTx(
      (tx) => {
        inCommandDepth += 1;
        try {
          CMD.runCommandWithBase(
            tx,
            cmd as any,
            input as any,
            commandOverrides,
            (t, val) => {
              next(val, t, cmd);
              return true;
            }
          );
        } finally {
          inCommandDepth -= 1;
        }
      },
      origin,
      merge
    );
    const liveSel = editor.state.selection;
    const pt =
      liveSel?.kind === 'text' && IH.selectionRoot(liveSel) === root
        ? liveSel.focus
        : null;
    if (committed && pt && name === 'insertText') runRules(pt, 'insert', '');
    return Boolean(committed);
  };

  const runInputSurface = (
    targetSel: C.TextSelection,
    origin: string,
    merge: boolean | undefined,
    text: string | null,
    force = false
  ): boolean | null => {
    if (!IH.isCollapsedSelection(targetSel)) return null;
    const rules = C.facet(editor, C.inputRuleFacet);
    const isBreak = text === null;
    const targetName = isBreak ? 'insertBreak' : 'insertText';
    if (
      !rules.some(
        ({ target, trigger }) =>
          target === targetName && OPS.matchesRuleTrigger(trigger, text, force)
      )
    ) {
      return null;
    }
    const builtin = editor.state.plugins.builtinCommands?.get(targetName);
    const dispatchFn = (rules.find((r: any) => isFunction(r.dispatch)) as any)
      ?.dispatch;
    if (!builtin && !dispatchFn) return null;
    return Boolean(
      semTx(
        (tx) => {
          const cur = editor.state.selection;
          const textCur =
            cur?.kind === 'text' && IH.selectionRoot(cur) === root ? cur : null;
          if (
            force ||
            !textCur ||
            !IH.isCollapsedSelection(textCur) ||
            IH.comparePoints(targetSel.focus, textCur.focus)
          ) {
            tx.setSelection(targetSel);
          }
          if (builtin) {
            tx.run(builtin, isBreak ? { root } : { text });
            return;
          }
          const rt = CP.getSurfaceRuntime(editor);
          if (rt) {
            dispatchFn(rt, tx, targetName, text ?? '', (rep: unknown) => {
              if (isBreak) {
                setPoint(
                  tx,
                  OPS.splitBlockAt(editor, root, tx, targetSel.focus, false)
                );
                return;
              }
              const val = isString(rep) ? rep : (text ?? '');
              if (!val) return;
              const s = tx.selection();
              const t = s?.kind === 'text' ? s : targetSel;
              applyTextInTx(
                tx,
                t,
                val,
                origin,
                IH.isCollapsedSelection(t),
                false,
                null
              );
            });
          }
        },
        origin,
        merge
      )
    );
  };

  const applyTextEdit = (
    rawSel: C.TextSelection,
    text: string,
    origin: string,
    opts?: { readonly merge?: boolean; readonly provisional?: boolean }
  ): boolean => {
    const collapsed = IH.isCollapsedSelection(rawSel);
    const sel =
      OPS.expandAtomicSelection(editor, root, slotView, rawSel) ?? rawSel;
    if (readOnly || destroyed || isLocked(sel) || (text && isVoid(sel))) {
      return false;
    }
    const typing =
      origin === 'input:insertText' || origin === 'input:compositionEnd';
    if (typing && collapsed && runRules(sel.focus, 'beforeInsert', text)) {
      syncSelectionToDOM();
      return true;
    }
    const initialMarks =
      typing || text === '\n'
        ? (CP.EDITOR_INTERNALS.get(
            CP.unwrapParentEditor(editor)
          )?.getStoredMarks?.() ?? null)
        : null;
    let nested = 0;
    const committed = semTx(
      (tx) => {
        const n0 = tx.steps.length;
        try {
          if (composing) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
          if (origin === 'clipboard:paste') tx.tags.add('paste');
          applyTextInTx(tx, sel, text, origin, collapsed, typing, initialMarks);
        } finally {
          nested = tx.steps.length - n0;
        }
      },
      origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
      opts?.merge ??
        (origin === 'input:insertText' && collapsed ? undefined : false)
    );
    if (platform.android && typing) revealKeyboard();
    if (inCommandDepth > 0) return true;
    if (opts?.provisional && committed) {
      const s = editor.getSession();
      const v = editor.state.docVersion;
      const cancel = () => {
        if (s === editor.getSession() && editor.state.docVersion === v) {
          editor.applySteps(C.invertSteps(committed.steps), {
            origin: 'clipboard:cancel',
            save: false,
          });
        }
      };
      cancelProvisional = cancel;
      queueMicrotask(() => {
        if (cancelProvisional === cancel) cancelProvisional = null;
      });
    }
    const liveSel = editor.state.selection;
    const caret =
      liveSel?.kind === 'text' && IH.selectionRoot(liveSel) === root
        ? liveSel.focus
        : null;
    if (committed && caret && typing) runRules(caret, 'insert', text);
    return Boolean(committed || nested > 0);
  };

  const runInsertText = (
    sel: C.TextSelection,
    text: string,
    origin = 'input:insertText',
    merge?: boolean
  ): boolean => {
    const comp = origin === 'input:compositionEnd';
    let targetSel = sel;
    const pt =
      comp &&
      C.facet(editor, C.inputRuleFacet).length &&
      IH.isCollapsedSelection(sel)
        ? inputFeatures(editor).compositionPoint?.(
            editor,
            sel.focus,
            text,
            root
          )
        : null;
    if (pt) targetSel = makeRange(pt);
    const handled = runInputSurface(targetSel, origin, merge, text, comp);
    if (handled !== null) return handled;
    return Boolean(
      runCommand(
        'insertText',
        { text },
        origin,
        (value) => {
          const rec = isObj(value)
            ? (value as { at?: unknown; text?: string })
            : undefined;
          const at = rec?.at;
          const nextSel = isRangeLike(at)
            ? makeRange(at.anchor, at.focus)
            : isPointLike(at)
              ? makeRange(at)
              : targetSel;
          const nextText = isString(rec?.text) ? rec.text : text;
          return nextText
            ? applyTextEdit(nextSel, nextText, origin, { merge })
            : false;
        },
        merge
      )
    );
  };

  const joinBoundary = (
    left: C.Point,
    right: C.Point,
    leaf: C.TextNode,
    fwd: boolean,
    origin: string
  ) => {
    const { schema } = editor.state;
    const lp = textBlock(left.path);
    const rp = textBlock(right.path);
    const tail = C.nodeGet(editor, lp, root);
    const after = C.nodeGet(editor, rp, root);
    const nested = lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0];
    if (!nested && !C.pathEquals(OPS.parentOf(lp), OPS.parentOf(rp))) return;
    const cell =
      nested &&
      C.isElementNode(tail) &&
      schema.element(tail.type)?.structure?.role === 'cell';
    const rl = !nested && fwd ? C.nodeGet(editor, right.path, root) : null;
    const nl =
      C.isTextNode(rl) &&
      !right.offset &&
      C.isElementNode(tail) &&
      C.isElementNode(after) &&
      !schema.element(tail.type)?.isolating &&
      !schema.element(after.type)?.isolating
        ? rl.text.indexOf('\n')
        : -1;
    txSync(
      (tx) => {
        if (cell) {
          if (
            !fwd &&
            C.isElementNode(after) &&
            after.children.length === 1 &&
            !leaf.text
          ) {
            OPS.dropAt(root, tx, [rp[0]]);
          }
        } else if (nl >= 0 && C.isTextNode(rl)) {
          if (nl) C.textInsertAt(tx, left, rl.text.slice(0, nl), root);
          C.textDeleteAt(tx, { offset: 0, path: right.path }, nl + 1, root);
        } else if (nested) {
          if (
            !OPS.isJoinable(editor, root, lp, tx) ||
            !OPS.isJoinable(editor, root, rp, tx)
          ) {
            return;
          }
          const dest = IH.nextSiblingPath(lp);
          tx.moveNode(rp, dest, root);
          tx.joinNodes(dest, root);
        } else if (OPS.canJoin(editor, root, lp, rp, tx)) {
          tx.joinNodes(rp, root);
        } else return;
        setPoint(tx, left);
      },
      origin,
      cell
    );
  };

  const removeDefault = (sel: C.TextSelection, type: string) => {
    const fwd = type.endsWith('Forward');
    const word = type.startsWith('deleteWord');
    const origin = `input:${type}`;
    if (!IH.isCollapsedSelection(sel)) {
      applyTextEdit(sel, '', origin);
      return;
    }
    if (type === 'deleteByCut' || type === 'deleteByDrag') return;
    let p = sel.focus;
    let leaf = C.nodeGet(editor, p.path, root);
    if (!C.isTextNode(leaf)) return;
    const { schema } = editor.state;
    const dropInline = (path: C.Path) =>
      txSync((tx) => {
        const [par, idx] = parentAndIndex(path);
        setPoint(
          tx,
          removeInlineAndMergeSiblings({ root }, tx, par, idx, p, true)
        );
      }, origin);
    if (fwd ? p.offset === leaf.text.length : !p.offset) {
      const owner = OPS.parentOf(p.path);
      const ownerNode = C.nodeGet(editor, owner, root);
      if (
        !leaf.text &&
        C.isElementNode(ownerNode) &&
        schema.isInline(ownerNode) &&
        !hasFlag(p, false)
      ) {
        dropInline(owner);
        return;
      }
      const other = adjPt(p, fwd);
      const otherBlk = other ? slotView.getBlockElement(other.path[0]) : null;
      if (
        !other ||
        (p.path[0] !== other.path[0] &&
          otherBlk &&
          (otherBlk.matches('[data-editor-dom-coverage-boundary]') ||
            otherBlk.querySelector('[data-editor-dom-coverage-boundary]')))
      ) {
        return;
      }
      const parent = OPS.parentOf(other.path);
      const node = C.nodeGet(editor, parent, root);
      if (
        C.isElementNode(node) &&
        schema.isInline(node) &&
        (schema.isVoid(node) || schema.getElementBehavior(node).readOnly)
      ) {
        if (!hasFlag(p, true)) dropInline(parent);
        return;
      }
      if (hasFlag(other, true)) return;
      if (hasFlag(other, false) && other.path.length === 2) {
        const block = C.nodeGet(editor, [p.path[0]], root);
        const empty = !leaf.text;
        txSync((tx) => {
          if (
            empty &&
            p.path.length === 2 &&
            C.isElementNode(block) &&
            block.children.length === 1
          ) {
            OPS.dropAt(root, tx, [p.path[0]]);
            setPoint(tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              isObjectBlock(editor, node)
                ? OPS.makeObjectSelection(root, parent)
                : makeRange(other)
            );
          }
        }, origin);
        return;
      }
      if (!C.pathEquals(textBlock(other.path), textBlock(p.path))) {
        const [l, r] = fwd ? [p, other] : [other, p];
        joinBoundary(l, r, leaf, fwd, origin);
        return;
      }
      p = other;
      leaf = C.nodeGet(editor, p.path, root);
      if (!C.isTextNode(leaf)) return;
    }
    const target = getDeco()?.del(
      slotView.getBlockElement,
      blockAt,
      makeRange(p),
      fwd,
      word
    );
    if (target) {
      applyTextEdit(target, '', origin);
      return;
    }
    let off = word
      ? wordDeleteOffset(leaf.text, p.offset, fwd)
      : p.offset + (fwd ? 1 : -1) * IH.codePointStep(leaf.text, p.offset, fwd);
    if (type.includes('Line')) {
      const [s, e] = IH.lineBounds(leaf.text, p.offset);
      if ((fwd ? e : s) !== p.offset) off = fwd ? e : s;
    }
    applyTextEdit(makeRange(p, { offset: off, path: p.path }), '', origin);
  };

  const runDelete = (sel: C.TextSelection, type: string): boolean => {
    const fwd = type.endsWith('Forward');
    const init = {
      at: IH.isCollapsedSelection(sel) ? undefined : sel,
      direction: fwd ? ('forward' as const) : ('backward' as const),
      unit: type.includes('Word')
        ? ('word' as const)
        : type.includes('Line')
          ? ('line' as const)
          : ('character' as const),
    };
    return Boolean(
      runCommand('delete', init, `input:${type}`, (val, tx, cmd) => {
        const r = isObj(val) ? (val as Record<string, any>) : null;
        if (
          !r ||
          !tx ||
          r === init ||
          (r.at === init.at &&
            (r.unit ?? init.unit) === init.unit &&
            (r.distance ?? 1) === 1 &&
            (r.direction ?? init.direction) === init.direction &&
            (r.reverse ?? !fwd) === !fwd &&
            r.offset === undefined &&
            r.length === undefined &&
            (r.root ?? root) === root)
        ) {
          removeDefault(sel, type);
          return;
        }
        if (!tx.selection() && r.at === undefined) tx.setSelection(sel);
        cmd?.run(tx, r);
      })
    );
  };

  const runInsertBreak = (sel: C.TextSelection, soft: boolean) => {
    if (soft && !root && editor.state.plugins.pluginKeys.has('singleLine')) {
      return;
    }
    const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
    if (!soft) {
      if (
        !isLocked(sel) &&
        runInputSurface(sel, origin, false, null) !== null
      ) {
        return;
      }
      if (runRules(sel.focus, 'break', '\n')) return;
    }
    runCommand(
      soft ? 'insertSoftBreak' : 'insertBreak',
      optRoot(root),
      origin,
      (val, tx, cmd) => {
        const rec =
          !soft && isObj(val)
            ? (val as { at?: unknown; root?: string; splitReset?: unknown })
            : undefined;
        if (
          tx &&
          rec &&
          (rec.at !== undefined ||
            rec.splitReset !== undefined ||
            (rec.root !== undefined && rec.root !== root))
        ) {
          cmd?.run(tx, rec);
          return;
        }
        applyTextEdit(sel, '\n', origin);
      }
    );
  };

  const handleSpecialEdit = (
    current: C.Selection | null,
    sel: C.TextSelection | null,
    type: string,
    text = '',
    fromKey = false,
    canReplace = false,
    isComposingEvent = false
  ) => {
    const origin = `input:${type}`;
    const back = type.endsWith('Backward');
    const run = (tx: C.Transaction) => {
      if (
        inputFeatures(editor).applyModelEdit?.(
          editor,
          tx,
          current,
          text,
          origin,
          root
        )
      ) {
        return;
      }
      if (current?.kind === 'node') {
        const rep =
          text &&
          canReplace &&
          !isComposingEvent &&
          (type === 'insertText' ||
            type === 'insertReplacementText' ||
            type === 'compositionEnd');
        if (!rep && (text || !fromKey)) return;
        const cmd = editor.state.plugins.builtinCommands?.get(
          rep ? 'replaceSlice' : 'removeNodes'
        );
        if (cmd) {
          (tx.run as (c: unknown, i: unknown) => unknown)(
            cmd,
            rep
              ? { root, slice: { content: [OPS.makePara(editor, text)] } }
              : { options: { at: current } }
          );
        } else {
          OPS.removeNodeSelInTx(
            editor,
            root,
            tx,
            current.paths,
            rep ? text : undefined
          );
        }
        return;
      }
      if (!fromKey || !sel) return;
      const path = OPS.parentOf(sel.focus.path);
      if (path.length > 1) {
        const [par, idx] = parentAndIndex(path);
        setPoint(
          tx,
          removeInlineAndMergeSiblings({ root }, tx, par, idx, sel.focus, true)
        );
      } else {
        const pt = adjPt(sel.focus, !back) ?? adjPt(sel.focus, back);
        OPS.dropAt(root, tx, [path[0]]);
        if (pt) {
          setPoint(tx, {
            ...pt,
            path: [
              pt.path[0] - Number(pt.path[0] > path[0]),
              ...pt.path.slice(1),
            ],
          });
        }
      }
    };
    if (fromKey || current?.kind === 'node') txSync(run, origin);
    else editor.tx(run, { origin });
  };

  const repairAndSync = (indices: Iterable<number>) => {
    for (const i of indices) repairBlock(i);
    syncSelectionToDOM(undefined, true);
  };

  const commitTextDelta = (
    path: C.Path,
    delta: {
      readonly deleted: number;
      readonly inserted: string;
      readonly start: number;
    },
    caret: C.Point,
    origin: string,
    merge?: boolean,
    storedMarks?: Record<string, unknown> | null
  ) =>
    Boolean(
      editor.tx(
        (tx) => {
          if (delta.deleted > 0) {
            tx.deleteText(path, delta.start, delta.deleted, root);
          }
          if (delta.inserted.length > 0) {
            if (storedMarks) {
              insertMarkedText(
                tx,
                { offset: delta.start, path },
                delta.inserted,
                storedMarks,
                root
              );
              return;
            }
            tx.insertText(path, delta.start, delta.inserted, root);
          }
          setPoint(tx, caret);
        },
        { merge, origin, tags: ['semantic-command'] }
      )
    );

  const flushMutations = (
    records: readonly MutationRecord[],
    hint?: {
      readonly fallbackBlockIndex?: number;
      readonly focusNode?: Node | null;
      readonly merge?: boolean;
      readonly origin?: string;
      readonly userInitiated?: boolean;
    }
  ) => {
    const userSignal = Boolean(
      hint?.userInitiated || armedInputOrigin !== null
    );
    const origin = hint?.origin ?? armedInputOrigin ?? 'input:insertText';
    const preferredCaret = armedCaretAfter;
    armedInputOrigin = null;
    armedCaretAfter = undefined;
    if (!userSignal) return;

    const { dirtyBlocks, dirtyText, editableChildList, structural } =
      collectDirtyDOMMutations(
        editable,
        foreignSurfaces,
        records,
        hint?.focusNode,
        hint?.fallbackBlockIndex
      );
    if (!dirtyText.size && !dirtyBlocks.size && !structural) return;
    if (readOnly || editor.state.readOnly) {
      if (editableChildList && options.remount) options.remount();
      else repairAndSync(dirtyBlocks.size ? dirtyBlocks : [0]);
      return;
    }
    const domSel = SW.getSelectionForEditable(editable);

    if (dirtyText.size === 1 && !structural) {
      const [textNode] = dirtyText;
      const pt = textNode.isConnected
        ? fromDOMPoint(editable, blockAt, textNode, 0)
        : null;
      const leaf = pt ? C.nodeGet(editor, pt.path, root) : null;
      if (pt && C.isTextNode(leaf)) {
        const slice = getDeco()?.slice(textNode);
        const [sliceStart, sliceEnd] = slice
          ? [slice[0], slice[1] ?? leaf.text.length]
          : resolveLeafTextSliceBounds(
              textNode,
              leaf.text.length,
              pt.offset,
              editable,
              foreignSurfaces
            );
        const isPartialSlice =
          Boolean(slice) || sliceStart > 0 || sliceEnd < leaf.text.length;
        const expectedText = leaf.text.slice(sliceStart, sliceEnd);
        const { hasTrailingSentinel, text: logicalText } = readLogicalLeafText(
          textNode,
          expectedText
        );
        const rawLocalCaret =
          domSel?.isCollapsed && domSel.anchorNode === textNode
            ? Math.min(
                logicalText.length,
                Math.max(
                  0,
                  domSel.anchorOffset -
                    Number(textNode.data.startsWith('\uFEFF'))
                )
              )
            : preferredCaret !== undefined
              ? Math.min(
                  logicalText.length,
                  Math.max(0, preferredCaret - sliceStart)
                )
              : undefined;
        const localDelta = computeTextDelta(
          expectedText,
          logicalText,
          rawLocalCaret
        );
        if (!localDelta) return;
        const delta = {
          deleted: localDelta.deleted,
          inserted: localDelta.inserted,
          start: sliceStart + localDelta.start,
        };
        const rangeSel = makeRange(
          { offset: delta.start, path: pt.path },
          { offset: delta.start + delta.deleted, path: pt.path }
        );
        if (isLocked(rangeSel) || hasFlag(rangeSel.anchor, false)) {
          repairAndSync([pt.path[0]]);
          return;
        }
        const storedMarks =
          delta.inserted.length > 0
            ? (CP.EDITOR_INTERNALS.get(
                CP.unwrapParentEditor(editor)
              )?.getStoredMarks?.() ?? null)
            : null;
        const caretAfter: C.Point = {
          offset:
            rawLocalCaret !== undefined
              ? sliceStart + rawLocalCaret
              : delta.start + delta.inserted.length,
          path: pt.path,
        };
        const { builtinCommands, commandOverrides } = editor.state.plugins;
        const insertCmd = builtinCommands?.get('insertText');
        const delCmd = builtinCommands?.get('delete');
        const hasInsertOv = Boolean(
          !storedMarks &&
          delta.deleted === 0 &&
          delta.inserted.length > 0 &&
          (C.facet(editor, C.inputRuleFacet).length > 0 ||
            (insertCmd && CMD.hasCommandOverrides(commandOverrides, insertCmd)))
        );
        const hasDelOv = Boolean(
          delta.deleted > 0 &&
          delta.inserted.length === 0 &&
          delCmd &&
          CMD.hasCommandOverrides(commandOverrides, delCmd)
        );
        let committed = false;
        inNativeCommit = true;
        try {
          if (hasInsertOv) {
            committed = runInsertText(
              rangeSel,
              delta.inserted,
              origin,
              hint?.merge
            );
          } else if (hasDelOv) {
            const delType =
              origin === 'input:deleteContentForward'
                ? 'deleteContentForward'
                : 'deleteContentBackward';
            const delTarget =
              delta.deleted > 1
                ? rangeSel
                : makeRange({
                    offset:
                      delType === 'deleteContentForward'
                        ? delta.start
                        : delta.start + delta.deleted,
                    path: pt.path,
                  });
            committed = runDelete(delTarget, delType);
          } else {
            committed = commitTextDelta(
              pt.path,
              delta,
              caretAfter,
              origin,
              hint?.merge,
              storedMarks
            );
          }
        } finally {
          inNativeCommit = false;
        }
        if (!committed) {
          repairAndSync([pt.path[0]]);
          return;
        }
        if (delta.inserted.length > 0 && !hasInsertOv) {
          runRules(caretAfter, 'insert', delta.inserted);
        }
        const latest = C.nodeGet(editor, pt.path, root);
        const expectedLatestSlice = C.isTextNode(latest)
          ? latest.text.slice(
              sliceStart,
              isPartialSlice
                ? sliceEnd - localDelta.deleted + localDelta.inserted.length
                : latest.text.length
            )
          : null;
        const expectedDomData =
          expectedLatestSlice === null
            ? null
            : hasTrailingSentinel && expectedLatestSlice.endsWith('\n')
              ? `${expectedLatestSlice}\n`
              : expectedLatestSlice;
        if (
          !(
            !storedMarks &&
            !isPartialSlice &&
            textNode.isConnected &&
            expectedDomData !== null &&
            textNode.data === expectedDomData
          )
        ) {
          repairAndSync([pt.path[0]]);
        }
        return;
      }
    }

    if (
      (editableChildList ||
        slotView.getMountedCount() !== C.blockCount(editor, root)) &&
      options.remount
    ) {
      options.remount();
      if (
        origin === 'input:deleteContentBackward' ||
        origin === 'input:deleteContentForward'
      ) {
        const sel = textSelection();
        if (sel) runDelete(sel, origin.slice(6));
      }
      syncSelectionToDOM(undefined, true);
      return;
    }

    for (const bi of dirtyBlocks) {
      const block = blockAt(bi);
      const el = slotView.getBlockElement(bi);
      if (el && block) {
        const mappedLeaves = collectLeafOwnedDomTexts(
          el,
          block,
          bi,
          editable,
          foreignSurfaces,
          blockAt,
          editor,
          root
        );
        for (const entry of mappedLeaves) {
          const delta = computeTextDelta(entry.leaf.text, entry.text);
          if (!delta) continue;
          const rangeSel = makeRange(
            { offset: delta.start, path: entry.path },
            { offset: delta.start + delta.deleted, path: entry.path }
          );
          if (isLocked(rangeSel) || hasFlag(rangeSel.anchor, false)) continue;
          const caret: C.Point = {
            offset: delta.start + delta.inserted.length,
            path: entry.path,
          };
          if (
            commitTextDelta(entry.path, delta, caret, origin, hint?.merge) &&
            delta.inserted.length > 0
          ) {
            runRules(caret, 'insert', delta.inserted);
          }
        }
      }
      repairBlock(bi);
    }
    if (structural && !dirtyBlocks.size) {
      if (options.remount) options.remount();
      else repairBlock(0);
    }
    syncSelectionToDOM(undefined, true);
  };

  const getTransferCtx = (): TransferMount & Record<string, unknown> =>
    (transferCtx ??= {
      commitCollapsedSelection: setPoint,
      compLease: {
        get active() {
          return composing !== null;
        },
      },
      deleteSelectionInTx: (
        tx: C.Transaction,
        sel: C.TextSelection,
        mode: 'delete' | 'replace' = 'delete'
      ) =>
        OPS.eraseRange(
          editor,
          root,
          slotView,
          clearEditableSelection,
          tx,
          sel,
          mode
        ),
      edit: (s: C.TextSelection, t: string, o: string, p?: boolean) =>
        applyTextEdit(s, t, o, { provisional: p }),
      editable,
      editor,
      findEnclosingBlockEl: IH.findEnclosingBlockEl,
      foreignSurfaces,
      getActiveSelection: activeSelection,
      getSelectionClaims: () => peerController?.claims ?? null,
      getSelectionForEditable: SW.getSelectionForEditable,
      get getUploadSubmitFn() {
        return inputFeatures(editor).getUploadSubmitFn;
      },
      inEditable,
      isCollapsedSelection: IH.isCollapsedSelection,
      isDestroyed: () => destroyed,
      isForeign: isForeignTarget,
      isInsideNestedEditorRoot: IH.isInsideNestedEditorRoot,
      isReadOnly: () => readOnly,
      isSchemaInline: (t: string) => editor.state.schema.isInline(t),
      onSelectionChange: importSelection,
      get options() {
        return options;
      },
      range: makeRange,
      readDOMSelectionRange: SW.readDOMSelectionRange,
      readNode: (p: C.Path) => C.nodeGet(editor, p, root),
      root,
      runInputRules: runRules,
      setCachedDomSel: (n: Node | null) => {
        activeTextNode = n;
      },
      slotView,
      syncSelectionToDOM,
      takePlainPasteShortcut: () => {
        const armed = plainPasteArmed;
        plainPasteArmed = false;
        return armed;
      },
      toDOMPoint,
    });

  const observer = createDOMObserver();
  observer.connect(editable, {
    onMutations: () => {
      if (
        destroyed ||
        composing ||
        flushScheduled ||
        armedInputOrigin === null
      ) {
        return;
      }
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        if (destroyed || composing || armedInputOrigin === null) return;
        const records = observer.takeMutations();
        if (records.length) flushMutations(records);
      });
    },
  });

  let peerController: ReturnType<
    NonNullable<ControllerOptions['peerViews']>['createController']
  > | null = initialOptions.peerViews
    ? initialOptions.peerViews.createController({
        editable,
        editor,
        isExternalPointerPressed: isPointerPressed,
        readSelection,
        selection: textSelection,
        sync: syncSelectionToDOM,
      })
    : null;

  const canBrowserOwnLeaf = (
    sel: C.TextSelection,
    isInsert: boolean
  ): C.TextNode | null => {
    if (
      !IH.isCollapsedSelection(sel) ||
      isProjectedSelection() ||
      isLocked(sel) ||
      isVoid(sel) ||
      C.facet(editor, C.capabilityFacet).some(
        (c) => (c.hookMask & C.HOOK_BEFORE_COMMIT) !== 0
      )
    ) {
      return null;
    }
    const feats = inputFeatures(editor);
    if (
      feats.applyModelEdit ||
      feats.requireModelInput?.(editor) ||
      (isInsert && feats.insertTextExitingInlineLink)
    ) {
      return null;
    }
    const leaf = C.nodeGet(editor, sel.focus.path, root);
    if (!C.isTextNode(leaf)) return null;
    const domSel = SW.getSelectionForEditable(editable);
    const tn = domSel?.anchorNode;
    return domSel?.isCollapsed &&
      tn &&
      tn.nodeType === 3 &&
      inEditable(tn) &&
      !getDeco()?.slice(tn)
      ? leaf
      : null;
  };

  const canBrowserOwnInsert = (
    sel: C.TextSelection,
    data: string,
    tp: readonly [C.Point, C.Point] | null
  ): boolean =>
    !(tp && IH.comparePoints(tp[0], tp[1])) &&
    !editor.state.storedMarks &&
    Boolean(canBrowserOwnLeaf(sel, true)) &&
    !C.facet(editor, C.inputRuleFacet).some((r) =>
      r.match
        ? (r.on ?? 'insert') === 'beforeInsert'
        : r.target === 'insertText' && OPS.matchesRuleTrigger(r.trigger, data)
    );

  const canBrowserOwnDelete = (
    sel: C.TextSelection,
    type: string,
    tp?: readonly [C.Point, C.Point] | null
  ): boolean => {
    if (
      (type !== 'deleteContentBackward' && type !== 'deleteContentForward') ||
      (tp && IH.comparePoints(tp[0], tp[1]))
    ) {
      return false;
    }
    const leaf = canBrowserOwnLeaf(sel, false);
    if (!leaf) return false;
    const fwd = type === 'deleteContentForward';
    if (fwd ? sel.focus.offset >= leaf.text.length : sel.focus.offset <= 0) {
      return false;
    }
    if (leaf.text.length <= 1 && OPS.leafMarksOf(leaf)) return false;
    return !getDeco()?.del(slotView.getBlockElement, blockAt, sel, fwd, false);
  };

  const startCompositionAt = (
    startPoint: C.Point | null,
    nodeReplace: boolean,
    mergedWithStart: boolean
  ) => {
    const blockIndex = startPoint?.path[0] ?? 0;
    const basePath = startPoint ? [...startPoint.path] : null;
    const baseLeaf = basePath ? C.nodeGet(editor, basePath, root) : null;
    const baseLeafText = C.isTextNode(baseLeaf) ? baseLeaf.text : '';
    const parentPath =
      basePath && basePath.length > 1
        ? OPS.parentOf(basePath)
        : blockIndex >= 0
          ? [blockIndex]
          : null;
    composing = {
      baseLeafText,
      basePath,
      blockIndex,
      data: '',
      interveningSteps: [],
      mergedWithStart,
      nodeReplace,
      parentPath,
      startPoint,
    };
    slotView.clearPins?.('composition');
    if (blockIndex >= 0) slotView.pinBlock?.(blockIndex, 'composition');
  };

  const onCompositionStart = (ev: Event) => {
    if (readOnly || editor.state.readOnly || composing) return;
    const curSel = editor.state.selection;
    if (curSel?.kind === 'node') {
      if (!canReplaceNode(curSel)) return;
      const idx = curSel.paths[0]?.[0] ?? 0;
      if (platform.mobile) revealKeyboard();
      startCompositionAt({ offset: 0, path: [idx, 0] }, true, false);
      if (inNodeImeHost() && nodeImeHost) {
        const r = slotView.getBlockElement(idx)?.getBoundingClientRect();
        nodeImeHost.style.cssText = `${IME_HOST_STYLE}left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
        for (const p of curSel.paths) {
          const b = p.length === 1 ? slotView.getBlockElement(p[0]) : null;
          if (b) {
            b.style.opacity = '0';
            hiddenNodeEls.push(b);
          }
        }
      }
      return;
    }
    const sel = textSelection();
    if (isVoid(sel)) return;
    const mergedWithStart = Boolean(
      sel &&
      !IH.isCollapsedSelection(sel) &&
      ev.isTrusted &&
      !C.pathEquals(sel.anchor.path, sel.focus.path) &&
      applyTextEdit(sel, '', 'input:compositionStart')
    );
    if (platform.mobile) revealKeyboard();
    startCompositionAt(
      activeSelection()?.focus ?? { offset: 0, path: [0, 0] },
      false,
      mergedWithStart
    );
  };

  const commitTransformedComposition = (
    state: CompositionState,
    records: readonly MutationRecord[],
    data: string
  ): boolean => {
    if (!state.basePath || state.blockIndex < 0) return false;
    const { dirtyText } = collectDirtyDOMMutations(
      editable,
      foreignSurfaces,
      records,
      SW.getSelectionForEditable(editable)?.focusNode ?? null,
      state.blockIndex
    );
    const hasSplit = state.interveningSteps.some((s) => s.kind === 'splitNode');
    const commitFallbackData = (): boolean => {
      const { startPoint } = state;
      if (!data || !startPoint) return true;
      const targetLeaf = C.nodeGet(editor, startPoint.path, root);
      if (!C.isTextNode(targetLeaf)) return false;
      const insOff = Math.max(
        0,
        Math.min(startPoint.offset, targetLeaf.text.length)
      );
      editor.tx(
        (tx) => {
          tx.insertText(startPoint.path, insOff, data, root);
          setPoint(tx, {
            offset: insOff + data.length,
            path: startPoint.path,
          });
        },
        {
          merge: state.mergedWithStart,
          origin: 'input:compositionEnd',
          tags: ['semantic-command'],
        }
      );
      return true;
    };
    const compBlockEl = slotView.getBlockElement(state.blockIndex);
    let liveText: string | null = null;
    if (dirtyText.size === 1) {
      const [tn] = dirtyText;
      if (tn.isConnected && (!compBlockEl || compBlockEl.contains(tn))) {
        liveText = readLogicalLeafText(tn, state.baseLeafText).text;
      }
    }
    if (liveText === null && hasSplit) {
      return commitFallbackData();
    }
    if (liveText === null) {
      const blk = blockAt(state.blockIndex);
      const el = slotView.getBlockElement(state.blockIndex);
      if (el && blk) {
        const mapped = collectLeafOwnedDomTexts(
          el,
          blk,
          state.blockIndex,
          editable,
          foreignSurfaces,
          blockAt,
          editor,
          root
        );
        const match =
          mapped.find(
            (e) => state.basePath && C.pathEquals(e.path, state.basePath)
          ) ?? (mapped.length === 1 ? mapped[0] : undefined);
        if (match) liveText = match.text;
      }
    }
    if (liveText === null) return hasSplit ? commitFallbackData() : false;
    const localDelta = computeTextDelta(state.baseLeafText, liveText);
    if (!localDelta) return hasSplit ? commitFallbackData() : true;

    // Map local IME splice range [start, start+deleted] through all intervening remote steps
    // without erasing remote peer insertions.
    let segs: Array<{ end: number; path: C.Path; start: number }> = [
      {
        end: localDelta.start + localDelta.deleted,
        path: state.basePath,
        start: localDelta.start,
      },
    ];
    let insertPt: C.Point | null = {
      offset: localDelta.start,
      path: state.basePath,
    };
    for (const step of state.interveningSteps) {
      insertPt = insertPt ? mapPoint(insertPt, step, root, 1) : null;
      const nextSegs: typeof segs = [];
      for (const seg of segs) {
        const sRoot = 'root' in step ? normalizeRoot(step.root) : undefined;
        if (
          step.kind === 'spliceText' &&
          sRoot === root &&
          C.pathEquals(step.path, seg.path)
        ) {
          const rStart = step.offset;
          const rEnd = step.offset + step.removed.length;
          const rShift = step.insert.length - step.removed.length;
          if (seg.start === seg.end) continue;
          if (rEnd <= seg.start) {
            nextSegs.push({
              end: seg.end + rShift,
              path: seg.path,
              start: seg.start + rShift,
            });
          } else if (rStart >= seg.end) {
            nextSegs.push(seg);
          } else {
            // Overlap: preserve remote inserted text; only delete remaining original chars.
            if (seg.start < rStart) {
              nextSegs.push({ end: rStart, path: seg.path, start: seg.start });
            }
            if (seg.end > rEnd) {
              nextSegs.push({
                end: seg.end + rShift,
                path: seg.path,
                start: rEnd + rShift,
              });
            }
          }
        } else {
          const pA = mapPoint(
            { offset: seg.start, path: seg.path },
            step,
            root,
            1
          );
          const pB = mapPoint(
            { offset: seg.end, path: seg.path },
            step,
            root,
            -1
          );
          if (
            pA &&
            pB &&
            C.pathEquals(pA.path, pB.path) &&
            pB.offset >= pA.offset
          ) {
            nextSegs.push({ end: pB.offset, path: pA.path, start: pA.offset });
          }
        }
      }
      segs = nextSegs;
    }
    if (!insertPt) return false;
    const targetLeaf = C.nodeGet(editor, insertPt.path, root);
    if (!C.isTextNode(targetLeaf)) return false;

    const finalInsertPt = insertPt;
    editor.tx(
      (tx) => {
        // Delete surviving local-removed segments from end to start so offsets stay valid.
        const sameLeafDel = segs
          .filter(
            (s) => s.end > s.start && C.pathEquals(s.path, finalInsertPt.path)
          )
          .sort((a, b) => b.start - a.start);
        let insOff = finalInsertPt.offset;
        for (const s of sameLeafDel) {
          const cur = C.getNodeAtDoc(tx.getValue(), s.path, root);
          if (!C.isTextNode(cur)) continue;
          const start = Math.max(0, Math.min(s.start, cur.text.length));
          const end = Math.max(start, Math.min(s.end, cur.text.length));
          if (end > start) {
            tx.deleteText(s.path, start, end - start, root);
            if (insOff >= end) insOff -= end - start;
            else if (insOff > start) insOff = start;
          }
        }
        const curLeaf = C.getNodeAtDoc(tx.getValue(), finalInsertPt.path, root);
        if (C.isTextNode(curLeaf)) {
          insOff = Math.max(0, Math.min(insOff, curLeaf.text.length));
          if (localDelta.inserted.length > 0) {
            tx.insertText(
              finalInsertPt.path,
              insOff,
              localDelta.inserted,
              root
            );
          }
          setPoint(tx, {
            offset: insOff + localDelta.inserted.length,
            path: finalInsertPt.path,
          });
        }
      },
      {
        merge: state.mergedWithStart,
        origin: 'input:compositionEnd',
        tags: ['semantic-command'],
      }
    );
    return true;
  };

  const finishComposition = (data: string) => {
    const state = composing;
    if (!state) return;
    composing = null;
    compositionEndedAt = Date.now();
    slotView.clearPins?.('composition');
    const deferred = [...deferredCompBlocks];
    deferredCompBlocks.clear();
    const records = observer.takeMutations();
    const current = editor.state.selection;
    clearNodeImeHost();
    if (state.blockIndex < 0 && !state.nodeReplace) {
      for (const i of deferred) repairBlock(i);
      syncSelectionToDOM(undefined, true);
      return;
    }
    if (state.nodeReplace && current?.kind === 'node') {
      if (data) {
        handleSpecialEdit(
          current,
          null,
          'compositionEnd',
          data,
          false,
          canReplaceNode(current),
          false
        );
      }
    } else if (state.interveningSteps.length > 0) {
      commitTransformedComposition(state, records, data);
    } else {
      flushMutations(records, {
        fallbackBlockIndex: state.blockIndex,
        focusNode: SW.getSelectionForEditable(editable)?.focusNode ?? null,
        merge: state.mergedWithStart,
        origin: 'input:compositionEnd',
        userInitiated: true,
      });
    }
    for (const i of deferred) repairBlock(i);
    if (state.blockIndex >= 0) repairBlock(state.blockIndex);
    syncSelectionToDOM(undefined, true);
  };

  const onBeforeInput = (ev: InputEvent) => {
    const type = ev.inputType;
    if (ev.defaultPrevented || isForeignEvent(ev)) return;
    const isComp =
      ev.isComposing ||
      type === 'insertCompositionText' ||
      type === 'deleteCompositionText';
    const current = editor.state.selection;
    if (!readOnly && !composing && current?.kind === 'node' && isComp) {
      onCompositionStart(ev);
      if (!composing) {
        // native-override: block stray browser composition mutation when node selection cannot start composition
        ev.preventDefault();
        return;
      }
    }
    if (
      readOnly ||
      editor.state.readOnly ||
      (current?.kind === 'text' && isLocked(current))
    ) {
      // native-override: prevent browser DOM mutation when editor is read-only or selection is locked
      ev.preventDefault();
      return;
    }
    if (type === 'insertFromPaste') {
      // native-override: clipboard paste is owned by the paste handler and model sanitizer
      ev.preventDefault();
      transfer?.onBeforePaste?.();
      return;
    }
    if (type === 'insertFromDrop' || type.startsWith('format')) {
      // native-override: drop insertion and browser formatting commands are owned by model plugins
      ev.preventDefault();
      return;
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      // native-override: route browser history beforeinput to the model undo and redo stack
      ev.preventDefault();
      runHistory(type === 'historyRedo');
      return;
    }
    if (
      composing &&
      (type === 'insertParagraph' ||
        type === 'insertLineBreak' ||
        type === 'deleteByCut')
    ) {
      finishComposition(composing.data);
    }
    if (
      !composing &&
      isFocused() &&
      !CP.EDITOR_INTERNALS.get(editor)?.getStoredMarks?.() &&
      !inputFeatures(editor).requireModelInput?.(editor) &&
      (!current || (current.kind === 'text' && !hasFlag(current.focus, false)))
    ) {
      importSelection();
    }
    const sel = activeSelection();
    if (
      isVoid(sel) &&
      (isComp || /^insert(?!Paragraph$|LineBreak$)/.test(type))
    ) {
      // native-override: prevent browser from injecting text directly inside void element hosts
      ev.preventDefault();
      return;
    }
    if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
      if (!composing) startCompositionAt(sel?.focus ?? null, false, false);
      if (composing) {
        composing.data =
          type === 'deleteCompositionText' ? '' : (ev.data ?? '');
      }
      return;
    }
    if (composing) {
      if (
        (type === 'insertFromComposition' || type === 'insertText') &&
        ev.data != null
      ) {
        composing.data = ev.data;
      }
      return;
    }
    if (type === 'insertFromComposition') {
      // native-override: compositionend already committed the IME delta so suppress duplicate browser commit
      ev.preventDefault();
      return;
    }
    if (!sel || (current && current.kind !== 'text')) {
      if (
        (inputFeatures(editor).applyModelEdit || current?.kind === 'node') &&
        /^(?:delete|insert)/.test(type)
      ) {
        // native-override: delegate node selection or custom model-edit interception to editor commands
        ev.preventDefault();
        handleSpecialEdit(
          current,
          null,
          type,
          ev.data ?? '',
          false,
          current?.kind === 'node' ? canReplaceNode(current) : false,
          ev.isComposing
        );
      }
      return;
    }
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      // native-override: structural block split and soft line break are owned by model commands
      ev.preventDefault();
      runInsertBreak(sel, type === 'insertLineBreak');
      return;
    }
    if (type === 'insertTranspose' && IH.isCollapsedSelection(sel)) {
      // native-override: apply macOS character transpose atomically in the model transaction
      ev.preventDefault();
      const { offset, path } = sel.focus;
      const leaf = C.nodeGet(editor, path, root);
      if (!C.isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
      const end = Math.min(
        offset + IH.codePointStep(leaf.text, offset, true),
        leaf.text.length
      );
      const mid = end - IH.codePointStep(leaf.text, end, false);
      const start = mid - IH.codePointStep(leaf.text, mid, false);
      applyTextEdit(
        makeRange({ offset: start, path }, { offset: end, path }),
        leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
        'input:insertTranspose'
      );
      return;
    }
    if (type === 'insertReplacementText') {
      const tp = readTargetRange(ev);
      const data = ev.data ?? ev.dataTransfer?.getData('text/plain') ?? '';
      if (canBrowserOwnInsert(sel, data, tp)) {
        armedInputOrigin = 'dom:autocorrect';
        armedCaretAfter = (tp ? tp[0].offset : sel.focus.offset) + data.length;
        return;
      }
      const target = tp ? makeRange(tp[0], tp[1]) : sel;
      if (!ev.cancelable) {
        pendingUncancelable = () => {
          if (!applyTextEdit(target, data, 'dom:autocorrect')) {
            repairBlock(target.focus.path[0] ?? 0);
          }
        };
        return;
      }
      // native-override: apply autocorrect replacement in model when selection crosses structural boundaries
      ev.preventDefault();
      if (!applyTextEdit(target, data, 'dom:autocorrect')) {
        repairBlock(target.focus.path[0] ?? 0);
      }
      return;
    }
    if (type === 'insertText' || type === 'insertFromYank') {
      const data = ev.data ?? '';
      if (!data) return;
      const tp = IH.isCollapsedSelection(sel) ? readTargetRange(ev) : null;
      if (type === 'insertText' && canBrowserOwnInsert(sel, data, tp)) {
        armedInputOrigin = 'input:insertText';
        armedCaretAfter = (tp ? tp[0].offset : sel.focus.offset) + data.length;
        return;
      }
      const target =
        tp && C.pathEquals(textBlock(tp[0].path), textBlock(tp[1].path))
          ? makeRange(tp[0], tp[1])
          : sel;
      if (!ev.cancelable) {
        pendingUncancelable = () => {
          runInsertText(target, data, 'input:insertText');
        };
        return;
      }
      // native-override: insert text via model when selection crosses blocks, marks, or pending styles
      ev.preventDefault();
      runInsertText(target, data, 'input:insertText');
      return;
    }
    if (type.startsWith('delete')) {
      const tp = IH.isCollapsedSelection(sel) ? readTargetRange(ev) : null;
      const staleForwardCrossBlock = Boolean(
        type === 'deleteContentBackward' &&
        tp &&
        IH.comparePoints(tp[0], tp[1]) < 0 &&
        !C.pathEquals(textBlock(tp[0].path), textBlock(tp[1].path)) &&
        (!platform.android ||
          Boolean(editor.lastCommit()?.docChanged) ||
          IH.comparePoints(tp[0], sel.anchor) !== 0)
      );
      const validTp = staleForwardCrossBlock ? null : tp;
      if (!staleForwardCrossBlock && canBrowserOwnDelete(sel, type, validTp)) {
        armedInputOrigin = `input:${type}`;
        armedCaretAfter =
          type === 'deleteContentForward'
            ? sel.focus.offset
            : Math.max(0, sel.focus.offset - 1);
        return;
      }
      const target =
        validTp &&
        IH.comparePoints(validTp[0], validTp[1]) &&
        (type.startsWith('deleteContent') ||
          (/^(?:deleteWord|deleteSoftLine|deleteHardLine)/.test(type) &&
            C.pathEquals(
              textBlock(validTp[0].path),
              textBlock(validTp[1].path)
            )))
          ? makeRange(validTp[0], validTp[1])
          : sel;
      if (!ev.cancelable) {
        pendingUncancelable = () => {
          runDelete(target, type);
          if (slotView.getMountedCount() !== C.blockCount(editor, root)) {
            options.remount?.();
          }
        };
        return;
      }
      // native-override: run structural or cross-block deletion through model delete commands
      ev.preventDefault();
      runDelete(target, type);
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = ev;
    const keyLower = key?.toLowerCase() ?? '';
    const plain = !altKey && !metaKey && !ctrlKey;
    const charKey = isString(key) && key.length === 1;
    const composingKey = isComposingKeyEvent(ev);
    const foreign = isForeignTarget(getComposedEventTarget(ev));
    const apple = usesAppleDOMHotkeys(ev);
    plainPasteArmed =
      !foreign &&
      shiftKey &&
      metaKey === apple &&
      ctrlKey === !apple &&
      !isAltGraphEvent(ev) &&
      (keyLower === 'v' || ev.code?.toLowerCase() === 'keyv');

    const isNavKey = /^(Arrow|Home|End)/.test(key);
    if (!foreign) {
      if (!composingKey) {
        if (composing && isTrusted) finishComposition(composing.data);
        if (canImportSelection() && observer.readSelection()) {
          importSelection(true);
        }
      }
      if (
        platform.safari &&
        key === 'Enter' &&
        plain &&
        !shiftKey &&
        Date.now() - compositionEndedAt < 100
      ) {
        compositionEndedAt = 0;
        // native-override: suppress WebKit post-composition Enter that follows IME confirmation
        ev.preventDefault();
        return;
      }
      if (!composing && !ev.defaultPrevented) peerController?.claim();
      if (
        runEditableKeyDownHandler(
          editable,
          ev,
          editor,
          readOnly,
          composing !== null
        ) ||
        (platform.mobile && shiftKey && plain && charKey)
      ) {
        return;
      }
      if (isNavKey) {
        pinnedCaret = null;
        peerController?.openKeyGesture();
      }
    }

    const redo = historyKey(ev);
    if (
      !readOnly &&
      redo !== undefined &&
      (!foreign || (!ev.defaultPrevented && !composing)) &&
      runHistory(redo)
    ) {
      // native-override: route undo and redo keyboard shortcuts to the model history engine
      ev.preventDefault();
      return;
    }
    if (foreign) return;

    const lineKey =
      ctrlKey &&
      !metaKey &&
      !altKey &&
      !platform.android &&
      (keyLower === 'a' || keyLower === 'e') &&
      apple;
    const setRoot = isSetRoot();
    if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
      const blocks = C.childrenGet(editor, root);
      const idx = setRoot ? activeSelection()?.focus.path[0] : undefined;
      const last = idx === undefined ? blocks.at(-1) : blocks[idx];
      if (!last) return;
      // native-override: select-all spans the full document model including non-text and void blocks
      ev.preventDefault();
      commitSelection(
        makeRange(
          idx === undefined
            ? IH.firstLeafPoint(blocks)
            : IH.firstLeafPoint(last.children, [idx]),
          IH.findLastLeafPoint(last, [idx ?? blocks.length - 1])
        ),
        true,
        'input:selectAll'
      );
      return;
    }

    const cur = editor.state.selection;
    const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
    const sel =
      isTrusted && cur?.kind === 'text' && horiz && !isProjectedSelection()
        ? (readSelection() ?? textSelection())
        : activeSelection();
    const back = key === 'Backspace';
    const del = key === 'Delete';
    const delType = del ? 'deleteContentForward' : 'deleteContentBackward';
    const voidFocus = Boolean(sel && hasFlag(sel.focus, false));
    const collapsed = Boolean(sel && IH.isCollapsedSelection(sel));

    if (back || del) {
      if (readOnly || (sel && isLocked(sel))) {
        // native-override: block backspace and delete keys when editor is read-only or locked
        ev.preventDefault();
        return;
      }
      if (cur?.kind === 'node' || (collapsed && voidFocus)) {
        // native-override: remove selected void or node block through model delete handling
        ev.preventDefault();
        handleSpecialEdit(
          cur,
          sel,
          delType,
          '',
          true,
          cur?.kind === 'node' ? canReplaceNode(cur) : false
        );
        return;
      }
    }
    if (
      !readOnly &&
      cur?.kind === 'node' &&
      !setRoot &&
      plain &&
      !composingKey &&
      charKey
    ) {
      if (!inNodeImeHost()) {
        // native-override: replace selected void node with typed character through model command
        ev.preventDefault();
        handleSpecialEdit(
          cur,
          sel,
          'insertText',
          key,
          true,
          canReplaceNode(cur)
        );
      }
      return;
    }

    const feats = inputFeatures(editor);
    const objArrow = () =>
      feats.objectArrow?.(getTransferCtx(), ev, cur, sel, (p) => textBlock(p));
    if (!sel) {
      objArrow();
      return;
    }

    if (!readOnly && !metaKey && !altKey) {
      if (
        key === 'Enter' &&
        !ctrlKey &&
        sel.focus.path.length === 2 &&
        voidFocus
      ) {
        // native-override: insert adjacent paragraph on Enter from a focused void block
        ev.preventDefault();
        txSync(
          (tx) => OPS.insertParaAt(editor, root, tx, [sel.focus.path[0] + 1]),
          'input:insertParagraph',
          true
        );
        return;
      }
      if (ctrlKey && key === 'o') {
        // native-override: macOS Ctrl+O inserts a newline after the caret without moving selection
        ev.preventDefault();
        editor.tx(
          (tx) => {
            applyTextEdit(sel, '\n', 'input:insertParagraph');
            tx.setSelection(sel);
          },
          { origin: 'input:insertParagraph' }
        );
        return;
      }
    }
    if (feats.table?.handleTableKeyDown(getTransferCtx(), ev) || objArrow()) {
      return;
    }

    const navCommit = (pt: C.Point) =>
      commitSelection(
        makeRange(shiftKey ? sel.anchor : pt, pt),
        true,
        'input:navigation'
      );
    const navDir = plain && horiz ? key : null;
    if (navDir !== navHistory.dir) {
      navHistory = { dir: navDir, prev1: null, prev2: null };
    }

    if (isNavKey && !setRoot && (shiftKey || collapsed)) {
      if (
        !composing &&
        !ev.isComposing &&
        isFocused() &&
        !SW.getSelectionForEditable(editable)?.rangeCount &&
        !isProjectedSelection()
      ) {
        syncSelectionToDOM(undefined, true);
      }
      let next = navigationPoint(
        editor,
        ev,
        sel.focus,
        adjPt,
        root,
        slotView.navigateVertical,
        (x, y) => posAtCoords(editable, blockAt, x, y),
        slotView.getBlockElement,
        toDomPoint
      );
      if (next && navDir) {
        next = resolveBounceFreeMotion(sel.focus, next, navHistory.prev2, () =>
          adjPt(sel.focus, navDir === 'ArrowRight')
        );
        navHistory.prev2 = navHistory.prev1;
        navHistory.prev1 = sel.focus;
      }
      if (next) {
        // native-override: move selection using model navigation across void, hidden, and nested blocks
        ev.preventDefault();
        const win = doc.defaultView;
        if (
          shiftKey &&
          collapsed &&
          win &&
          !editable.dispatchEvent(
            new win.Event('selectstart', { bubbles: true, cancelable: true })
          )
        ) {
          return;
        }
        navCommit(next);
        return;
      }
    }

    if (metaKey && !readOnly && (del || back)) {
      // native-override: run Cmd+Backspace or Cmd+Delete line deletion through model commands
      ev.preventDefault();
      const dom = SW.getSelectionForEditable(editable);
      if (dom && collapsed) {
        SW.modifyDOMSelection(
          dom,
          'extend',
          del ? 'forward' : 'backward',
          'lineboundary'
        );
      }
      runDelete(
        readSelection() ?? sel,
        del ? 'deleteSoftLineForward' : 'deleteSoftLineBackward'
      );
      return;
    }

    if (lineKey || key === 'Home' || key === 'End') {
      pinnedCaret = null;
      // native-override: jump caret to visual or block line edge through model selection
      ev.preventDefault();
      const edge = lineEdge(
        editor,
        SW.getSelectionForEditable(editable),
        sel.focus,
        slotView.getBlockElement(sel.focus.path[0]),
        key === 'End' || keyLower === 'e',
        adjPt,
        (p) => textBlock(p),
        root
      );
      if (edge) navCommit(edge);
      else importSelection();
      return;
    }

    if (!readOnly && plain && !composing && !composingKey) {
      if (key === 'Enter' && !voidFocus) {
        // native-override: handle Enter block splitting and soft breaks in the model
        ev.preventDefault();
        runInsertBreak(sel, shiftKey);
      } else if ((back || del) && !shiftKey) {
        if (!canBrowserOwnDelete(sel, delType)) {
          // native-override: handle cross-block, mark-boundary, or empty-leaf deletion in the model
          ev.preventDefault();
          runDelete(sel, delType);
        } else {
          armedInputOrigin = `input:${delType}`;
          armedCaretAfter = del
            ? sel.focus.offset
            : Math.max(0, sel.focus.offset - 1);
        }
      }
    }
  };

  const onTripleClickUp = (ev: MouseEvent) => {
    const pt = tripleClickPoint;
    if (pt) clearPointerOp();
    const dom = SW.getSelectionForEditable(editable);
    if (
      !pt ||
      ev.defaultPrevented ||
      composing ||
      ev.button ||
      ev.detail < 3 ||
      (!readOnly && !isFocused()) ||
      (dom && !dom.isCollapsed)
    ) {
      return;
    }
    const leaf = C.nodeGet(editor, pt.path, root);
    let sel: C.TextSelection | null = null;
    if (C.isTextNode(leaf) && leaf.text.includes('\n')) {
      const [s, e] = IH.lineBounds(
        leaf.text,
        clampOffset(pt.offset, leaf.text.length)
      );
      sel = makeRange(
        { offset: s, path: pt.path },
        { offset: e, path: pt.path }
      );
    } else {
      const p = textBlock(pt.path);
      const block = C.nodeGet(editor, p, root);
      const { schema } = editor.state;
      if (C.isElementNode(block) && !schema.isVoid(block)) {
        const nbp = IH.nextSiblingPath(p);
        const nb = C.nodeGet(editor, nbp, root);
        const ns =
          C.isElementNode(nb) &&
          !schema.isVoid(nb) &&
          !schema.element(nb.type)?.isolating
            ? IH.firstLeafPoint(nb.children, nbp)
            : null;
        sel = makeRange(
          IH.firstLeafPoint(block.children, p),
          ns && C.pathEquals(textBlock(ns.path), nbp)
            ? ns
            : IH.findLastLeafPoint(block, p)
        );
      }
    }
    if (sel && !IH.isCollapsedSelection(sel)) commitSelection(sel, true);
  };

  const onPointerDown = (ev: PointerEvent) => {
    const target = getComposedEventTarget(ev);
    if (
      ev.defaultPrevented ||
      ev.button ||
      isForeignTarget(target) ||
      inputFeatures(editor).mountPointer ||
      isSetRoot()
    ) {
      return;
    }
    peerController?.onPointerDown();
    const blockIdx = eventBlockIndex(ev);
    const tEl = elOf(target);
    if (blockIdx != null && !tEl?.closest?.('[data-widget-content]')) {
      const node = blockAt(blockIdx);
      if (C.isElementNode(node)) {
        if (isObjectBlock(editor, node)) {
          commitSelection(OPS.makeObjectSelection(root, [blockIdx]));
          return;
        }
        if (editor.state.schema.isVoid(node)) {
          if (!readOnly) {
            // native-override: select clicked void block in model instead of placing native caret
            ev.preventDefault();
            editable.focus({ preventScroll: true });
          }
          commitSelection(
            makeRange(IH.firstLeafPoint(node.children, [blockIdx])),
            readOnly ? undefined : true
          );
          return;
        }
      }
    }
    const chrome = tEl?.closest(
      'button,[data-editor-drag-handle],[draggable="true"]'
    );
    let anchor: C.Point | null = null;
    if (
      !(
        (tEl &&
          (!tEl.isContentEditable ||
            (chrome && chrome !== editable && editable.contains(chrome)))) ||
        ev.shiftKey ||
        ev.detail > 1 ||
        ev.pointerType === 'touch' ||
        isProjectedSelection() ||
        editable.querySelector(
          '[data-editor-content-root-key],[data-editor-root-structure="set"]'
        )
      )
    ) {
      const pt = hitCoords(ev);
      const sel = textSelection();
      const [s0, s1] =
        sel && !IH.isCollapsedSelection(sel)
          ? IH.orderedSelectionPoints(sel)
          : [];
      if (
        pt &&
        !hasFlag(pt, false) &&
        !(
          s0 &&
          s1 &&
          IH.comparePoints(pt, s0) >= 0 &&
          IH.comparePoints(pt, s1) <= 0
        )
      ) {
        anchor = pt;
      }
    }
    dragSelectAnchor = anchor;
    dragSelectOrigin = { x: ev.clientX, y: ev.clientY };
    if (anchor) {
      docMoveCleanup?.();
      docMoveCleanup = dispatcher.on('pointermove', (e) => {
        const pe = e as PointerEvent;
        if (!dragSelectAnchor) return;
        if (isProjectedSelection() || !(pe.buttons & 1)) {
          clearPointerOp();
          return;
        }
        const t = getComposedEventTarget(pe);
        if (
          (isNode(t) && !inEditable(t)) ||
          Math.max(
            Math.abs(pe.clientX - dragSelectOrigin.x),
            Math.abs(pe.clientY - dragSelectOrigin.y)
          ) < 3
        ) {
          return;
        }
        const f = hitCoords(pe);
        if (f) commitSelection(makeRange(dragSelectAnchor, f), true);
      });
    }
  };

  const onClick = (ev: MouseEvent) => {
    pointerState = 0;
    const target = getComposedEventTarget(ev);
    if (isForeignTarget(target)) return;
    if (!ev.defaultPrevented) {
      if (ev.isTrusted) {
        if (inputFeatures(editor).requireModelInput?.(editor)) {
          importSelection();
        }
        if (
          !readOnly &&
          !composing &&
          isFocused() &&
          !SW.getSelectionForEditable(editable)?.rangeCount &&
          !editor.state.selection
        ) {
          const b0 = blockAt(0);
          const pt =
            hitCoords(ev) ??
            (C.isElementNode(b0) ? IH.firstLeafPoint(b0.children, [0]) : null);
          if (pt) commitSelection(makeRange(pt), true);
        }
      }
      if (
        editor.state.selection?.kind === 'node' &&
        !elOf(target)?.closest?.(
          'button,[contenteditable="false"],[data-editor-void]'
        )
      ) {
        const next = readSelection();
        if (next && !hasFlag(next.focus, false)) commitSelection(next);
      }
    }
    if (!options.onSemanticClick) return;
    for (let el = elOf(target); el && el !== editable; el = el.parentElement) {
      for (const attrName of [
        'data-comment-id',
        'data-suggestion-id',
        'data-semantic-link',
      ]) {
        const attrValue = getAttr(el, attrName);
        if (attrValue != null) {
          options.onSemanticClick({
            attrName,
            attrValue,
            element: el,
            event: ev,
          });
          return;
        }
      }
    }
  };

  const onPaste = (ev: ClipboardEvent) => {
    if (ev.defaultPrevented || isForeignEvent(ev)) return;
    const data = ev.clipboardData;
    if (!data) return;
    if (plainPasteArmed) {
      plainPasteArmed = false;
      TF.markPlainTextPaste(data);
    }
    // native-override: sanitize and insert clipboard content through the model paste pipeline
    ev.preventDefault();
    if (readOnly) return;
    const rawSel = activeSelection();
    const sel = OPS.expandAtomicSelection(editor, root, slotView, rawSel);
    const feats = inputFeatures(editor);
    if (feats.writeClipboardSelection && sel && sel !== rawSel) {
      commitSelection(sel, undefined, 'input:atomic-expand');
    }
    const upload =
      !TF.isPlainTextPaste(data) &&
      data.files?.length &&
      feats.getUploadSubmitFn?.(editor);
    const inserted = Boolean(
      upload
        ? upload(data.files, { replaceEmpty: true })
        : runCommand('insertData', data, 'clipboard:paste', (dt: any) => {
            const txt = dt?.getData
              ? String(dt.getData('text/plain') ?? '')
              : isString(dt?.text)
                ? dt.text
                : '';
            if (!txt) return false;
            if (!sel && !C.blockCount(editor, root)) {
              return editor.tx(
                (tx) => {
                  tx.tags.add('paste');
                  OPS.insertParaAt(editor, root, tx, [0], txt);
                },
                { merge: false, origin: 'clipboard:paste' }
              );
            }
            if (
              sel &&
              !TF.isPlainTextPaste(dt) &&
              runRules(sel.focus, 'paste', txt)
            ) {
              return true;
            }
            return (
              sel &&
              applyTextEdit(sel, txt, 'clipboard:paste', {
                provisional:
                  !IH.isCollapsedSelection(sel) &&
                  !dt?.types &&
                  Boolean(dt?.getData?.('text/html')),
              })
            );
          })
    );
    options.onPasteResult?.({ diagnostics: [], inserted });
    syncSelectionToDOM();
  };

  const onCopyCut = (ev: ClipboardEvent) => {
    const data = ev.clipboardData;
    const current = editor.state.selection;
    const rawSel = activeSelection();
    const nodeSel =
      current?.kind === 'node' && current.paths.length ? current : null;
    if (
      !data ||
      ev.defaultPrevented ||
      isForeignEvent(ev) ||
      (!nodeSel && (!rawSel || IH.isCollapsedSelection(rawSel)))
    ) {
      return;
    }
    // native-override: serialize model slice to clipboard instead of raw decorated DOM markup
    ev.preventDefault();
    const kept = nodeSel
      ? nodeSel.paths.filter(
          (p) => !(p.length === 1 && isExcludedCopyBlock(editor, root, p[0]))
        )
      : null;
    if (kept && !kept.length) return;
    const sel = nodeSel
      ? rawSel
      : OPS.expandAtomicSelection(editor, root, slotView, rawSel);
    const writeCb = inputFeatures(editor).writeClipboardSelection;
    if (writeCb) {
      const filtered =
        nodeSel && kept && kept.length !== nodeSel.paths.length
          ? { ...nodeSel, paths: kept }
          : null;
      const nextSel = filtered ?? (sel && sel !== rawSel ? sel : null);
      if (nextSel) commitSelection(nextSel, undefined, 'input:clipboard-scope');
      writeCb(editor, data);
      if (filtered && nodeSel && ev.type !== 'cut') {
        commitSelection(nodeSel, undefined, 'input:clipboard-scope');
      }
    } else {
      let text = '';
      if (kept) {
        text = kept
          .map((p) => collectNodeText(C.nodeGet(editor, p, root)))
          .join('\n');
      } else if (sel) {
        const [a, b] = IH.orderedSelectionPoints(sel);
        for (
          let cur: C.Point | null = a, prev = a.path[0];
          cur;
          cur = adjPt(cur, true)
        ) {
          if (cur.path[0] > prev) {
            text += '\n'.repeat(cur.path[0] - prev);
            prev = cur.path[0];
          }
          const leaf = C.nodeGet(editor, cur.path, root);
          const end = C.pathEquals(cur.path, b.path);
          if (C.isTextNode(leaf)) {
            text += leaf.text.slice(
              cur === a ? a.offset : 0,
              end ? b.offset : undefined
            );
          }
          if (end) break;
        }
      }
      data.setData('text/plain', text);
    }
    if (ev.type === 'cut' && !readOnly) {
      if (kept) {
        txSync(
          (tx) => OPS.removeNodeSelInTx(editor, root, tx, kept),
          'clipboard:cut'
        );
      } else if (sel) applyTextEdit(sel, '', 'clipboard:cut');
    }
  };

  const dispatch = (ev: Event): boolean => {
    if (destroyed) return false;
    const transferHandlers = transferEvents?.get(ev.type);
    if (transferHandlers) {
      for (const fn of transferHandlers) fn(ev);
      return true;
    }
    switch (ev.type) {
      case 'beforeinput': {
        onBeforeInput(ev as InputEvent);
        return true;
      }
      case 'input': {
        const ie = ev as InputEvent;
        if (!isForeignEvent(ie) && !composing) {
          if (pendingUncancelable) {
            const run = pendingUncancelable;
            pendingUncancelable = null;
            observer.takeMutations();
            run();
            return true;
          }
          const inputType = ie.inputType || 'insertText';
          const origin =
            inputType === 'insertReplacementText'
              ? 'dom:autocorrect'
              : inputType.startsWith('delete')
                ? `input:${inputType}`
                : 'input:insertText';
          flushMutations(observer.takeMutations(), {
            focusNode: SW.getSelectionForEditable(editable)?.focusNode ?? null,
            origin,
            userInitiated: true,
          });
        }
        return true;
      }
      case 'compositionstart': {
        onCompositionStart(ev);
        return true;
      }
      case 'compositionupdate': {
        if (composing) composing.data = (ev as CompositionEvent).data ?? '';
        return true;
      }
      case 'compositionend': {
        if (composing) {
          finishComposition((ev as CompositionEvent).data ?? composing.data);
        }
        return true;
      }
      case 'keydown': {
        onKeyDown(ev as KeyboardEvent);
        return true;
      }
      case 'keyup': {
        const ke = ev as KeyboardEvent;
        const k = editor.state.selection?.kind;
        const isArrow = isString(ke.key) && ke.key.startsWith('Arrow');
        if (k === 'grid' || (k === 'node' && isArrow)) syncSelectionToDOM();
        else if (ke.shiftKey && isArrow) importSelection();
        return true;
      }
      case 'focus': {
        observer.noteFocus();
        const ps = pointerState;
        const extPressed =
          Boolean(transfer?.isPointerPressed()) ||
          Boolean(peerController?.isPointerPressed());
        pointerState = 0;
        if (ps === 3) {
          if (readSelection()) importSelection();
        } else if (
          !extPressed &&
          ps !== 1 &&
          (ps !== 2 || !SW.getSelectionForEditable(editable)?.rangeCount)
        ) {
          const shown = readSelection();
          if (shown && !IH.isCollapsedSelection(shown)) importSelection();
          else {
            syncSelectionToDOM(
              undefined,
              true,
              peerController?.parkedText() ?? null
            );
          }
        }
        return true;
      }
      case 'blur': {
        pointerState = 0;
        armedInputOrigin = null;
        armedCaretAfter = undefined;
        clearPointerOp();
        SW.restoreUnlockedInlineVoids(editable);
        if (!composing) clearNodeImeHost();
        return true;
      }
      case 'click': {
        onClick(ev as MouseEvent);
        return true;
      }
      case 'mousedown': {
        const me = ev as MouseEvent;
        if (tripleClickPoint) clearPointerOp();
        if (me.defaultPrevented || composing) return true;
        const feats = inputFeatures(editor);
        if (!feats.mountPointer) peerController?.onMouseDown();
        feats.handleCodeBlockPointerDown?.(getTransferCtx(), me, me);
        const tEl = elOf(getComposedEventTarget(me));
        if (
          !me.defaultPrevented &&
          !me.button &&
          me.detail >= 3 &&
          !(me.shiftKey || me.ctrlKey || me.metaKey || me.altKey) &&
          tEl?.isContentEditable &&
          inEditable(tEl)
        ) {
          const pt = hitCoords(me);
          if (pt) {
            clearPointerOp();
            tripleClickPoint = pt;
            docMoveCleanup = dispatcher.on('mouseup', (e) =>
              onTripleClickUp(e as MouseEvent)
            );
          }
        }
        return true;
      }
      case 'pointerdown': {
        onPointerDown(ev as PointerEvent);
        return true;
      }
      case 'dragstart': {
        const de = ev as DragEvent;
        if (dragSelectAnchor && !de.defaultPrevented) {
          // native-override: suppress native text drag while pointer drag-selecting across blocks
          de.preventDefault();
        } else if (
          options.dragRuntime ||
          C.facet(editor, C.slotFacet).has('dragRuntime')
        ) {
          options.dragSession?.handleDragStart(de);
        } else if (!readOnly) dragFromBlock = eventBlockIndex(de) ?? null;
        return true;
      }
      case 'dragover': {
        const de = ev as DragEvent;
        if (
          dragFromBlock !== null ||
          (!readOnly &&
            !isForeignEvent(de) &&
            de.dataTransfer?.types.includes('Files') &&
            inputFeatures(editor).getUploadSubmitFn?.(editor))
        ) {
          // native-override: accept internal block drag or uploadable file drop over the editable
          de.preventDefault();
        }
        return true;
      }
      case 'dragend': {
        dragFromBlock = null;
        return true;
      }
      case 'drop': {
        const de = ev as DragEvent;
        const from = dragFromBlock;
        dragFromBlock = null;
        if (readOnly || de.defaultPrevented || isForeignEvent(de)) return true;
        if (
          de.dataTransfer?.files?.length &&
          inputFeatures(editor).handleDroppedFilesUpload?.(
            getTransferCtx(),
            de,
            de,
            de,
            de.dataTransfer.files
          )
        ) {
          return true;
        }
        const to = eventBlockIndex(de);
        if (from !== null && to !== undefined && from !== to) {
          // native-override: reorder dragged block in the document model instead of mutating DOM
          de.preventDefault();
          editor.tx(
            (tx) => tx.moveNode([from], [from < to ? to - 1 : to], root),
            { origin: 'input:drop' }
          );
        }
        return true;
      }
      case 'paste': {
        onPaste(ev as ClipboardEvent);
        return true;
      }
      case 'copy':
      case 'cut': {
        onCopyCut(ev as ClipboardEvent);
        return true;
      }
      default: {
        return false;
      }
    }
  };

  const handleEvent = (ev: Event): boolean => {
    if (destroyed) return false;
    if (ev.target !== editable) {
      if (IH.isInsideNestedEditorRoot(editable, ev.target)) return false;
      const isKey = ev.type === 'keydown';
      if (isKey || ev.type.startsWith('composition')) {
        const el = elOf(ev.target);
        const foreign = foreignSurfaces.contains(ev.target);
        const source = el === doc.activeElement ? getActiveElement(doc) : el;
        if (
          (foreign && foreign.kind !== 'foreign-widget') ||
          source?.closest('input,textarea,select') ||
          ((foreign ||
            source?.closest('button') ||
            (isKey && el && isInsideNonEditableDescendant(editable, el))) &&
            (!isKey ||
              historyKey(ev as KeyboardEvent) === undefined ||
              (source as HTMLElement | null)?.isContentEditable))
        ) {
          return false;
        }
      }
    }
    return dispatch(ev);
  };
  const eventListener: EventListenerObject = { handleEvent };

  const syncStages = () => {
    const s1 = options.stages;
    if (s1?.length || inputFeatures(editor).stages.length) {
      if (!stagesHandle) {
        if (listenersBound) {
          for (const ev of MANAGED_EVENTS) {
            listen(editable, ev, eventListener, false);
          }
          listenersBound = false;
        }
        const run: EventListener = (ev) => dispatch(ev);
        stagesHandle = bindEditorStages(
          editor,
          editable,
          () => MANAGED_EVENTS.map((ev): Listener => [editable, ev, run]),
          foreignSurfaces,
          s1 ?? []
        );
      } else {
        stagesHandle.update(s1 ?? []);
      }
      return;
    }
    if (stagesHandle) {
      stagesHandle.destroy();
      stagesHandle = null;
    }
    if (!listenersBound && !destroyed) {
      for (const ev of MANAGED_EVENTS) {
        listen(editable, ev, eventListener, true);
      }
      listenersBound = true;
    }
  };

  const syncPointerCapture = () => {
    const need = Boolean(inputFeatures(editor).mountPointer);
    if (need === pointerCaptureBound) return;
    if (need) {
      captureListener ??= {
        handleEvent: (ev) => {
          if (!destroyed) {
            for (const fn of transferEvents?.get(`+${ev.type}`) ?? []) fn(ev);
          }
        },
      };
      listen(editable, 'pointerdown', captureListener, true, true);
      pointerCaptureBound = true;
    } else if (captureListener) {
      listen(editable, 'pointerdown', captureListener, false, true);
      pointerCaptureBound = false;
    }
  };

  const unmountTransfer = () => {
    for (const off of transferCleanups) off();
    transferCleanups = [];
    transferEvents = null;
    transfer?.destroy();
    transfer = null;
  };

  const mountTransfer = () => {
    unmountTransfer();
    const mountCb = inputFeatures(editor).mountClipboard;
    if (!mountCb) return;
    const tr = mountCb(getTransferCtx());
    transfer = tr;
    const managedSet = new Set<string>(MANAGED_EVENTS);
    for (const [target, event, fn, cap] of tr.listeners) {
      if (target === editable) {
        getOrInit(
          (transferEvents ??= new Map()),
          cap ? `+${event}` : event,
          () => []
        ).push(fn);
        if (cap) {
          if (event !== 'pointerdown') {
            captureListener ??= {
              handleEvent: (ev) => {
                if (!destroyed) {
                  for (const h of transferEvents?.get(`+${ev.type}`) ?? []) {
                    h(ev);
                  }
                }
              },
            };
            const capL = captureListener;
            listen(editable, event, capL, true, true);
            transferCleanups.push(() =>
              listen(editable, event, capL, false, true)
            );
          }
        } else if (!managedSet.has(event)) {
          listen(editable, event, eventListener, true);
          transferCleanups.push(() =>
            listen(editable, event, eventListener, false)
          );
        }
      } else if (target === doc && !cap) {
        transferCleanups.push(dispatcher.on(event, fn));
      } else {
        listen(target, event, fn, true, Boolean(cap));
        transferCleanups.push(() =>
          listen(target, event, fn, false, Boolean(cap))
        );
      }
    }
  };

  const wake = () => {
    if (destroyed) return;
    keyboardWatcher ??= watchKeyboard(editable, options.scrollContainer);
    dispatcher.wp();
  };

  const handle: DispatcherTarget & InputControllerHandle = {
    _doc(ev: Event) {
      if (ev.type === 'keydown') {
        pointerState = 0;
        if (
          readOnly &&
          (ev.target === doc || isIdleEl(ev.target, doc)) &&
          readSelection()
        ) {
          onKeyDown(ev as KeyboardEvent);
        }
        return;
      }
      importSelection(ev);
    },
    _ptr(ev: Event, hit: boolean) {
      const t = getComposedEventTarget(ev);
      const inside = hit && isNode(t) && inEditable(t);
      const touch = (ev as PointerEvent).pointerType === 'touch';
      if (ev.type === 'pointerdown') {
        armedInputOrigin = null;
        armedCaretAfter = undefined;
        pointerState = inside ? (touch ? 2 : 1) : 0;
        if (inside) {
          pinnedCaret = null;
          if (touch) revealKeyboard();
        }
        return;
      }
      if (ev.type === 'pointercancel') {
        pointerState = 0;
        clearPointerOp();
        SW.restoreUnlockedInlineVoids(editable);
        return;
      }
      const wasTouch = pointerState === 2;
      const wasDown = pointerState === 1 || wasTouch;
      pointerState = wasTouch && inside ? 3 : 0;
      if (dragSelectAnchor) clearPointerOp();
      if (wasDown && inside && touch) {
        const s = readSelection();
        if (s && IH.isCollapsedSelection(s) && hasFlag(s.focus, false)) {
          const after = adjPt(s.focus, true);
          if (after?.path[0] === s.focus.path[0]) {
            commitSelection(makeRange(after), true);
          }
        }
      }
    },
    afterCommit(commit, track, structureChanged, isLocal, focusedNow) {
      if (commit.kitChanged) {
        syncStages();
        syncPointerCapture();
        mountTransfer();
      }
      if (composing) {
        for (const step of commit.steps) {
          if (step.kind !== 'setSelection') {
            composing.interveningSteps.push(step);
          }
          if (composing.startPoint) {
            composing.startPoint = mapPoint(composing.startPoint, step, root);
          }
          if (composing.startPoint) {
            composing.parentPath = textBlock(composing.startPoint.path);
          } else if (composing.parentPath) {
            composing.parentPath = mapPath(composing.parentPath, step, root);
          }
        }
        composing.blockIndex = composing.parentPath
          ? (composing.parentPath[0] ?? -1)
          : -1;
        const target = composing.blockIndex;
        deferredCompBlocks.delete(target);
        const stale = deferredCompBlocks.size ? [...deferredCompBlocks] : null;
        deferredCompBlocks.clear();
        if (target < 0) {
          slotView.clearPins?.('composition');
        } else if (!slotView.isPinned?.(target, 'composition')) {
          slotView.clearPins?.('composition');
          slotView.pinBlock?.(target, 'composition');
        }
        if (stale) for (const i of stale) repairBlock(i);
      }
      const origin = commit.meta.origin ?? '';
      if (origin !== 'dom:selection') pinCaretEdge(textSelection());
      const baseShouldSync =
        (commit.selectionChanged || structureChanged) &&
        origin !== 'dom:selection' &&
        origin !== 'footnote:focus-definition' &&
        (isLocal || structureChanged || !SW.isVirtualHideSuppressed(editable));
      const nativeNoSync =
        inNativeCommit &&
        !commit.sessionSwapped &&
        !commit.kitChanged &&
        commit.docChanged &&
        commit.steps.length > 0 &&
        commit.steps.every(
          (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
        ) &&
        !track.written &&
        !track.structural;
      if (peerController) {
        domSyncedDuringTx = true;
        return peerController.afterCommit(
          commit,
          track,
          structureChanged,
          baseShouldSync,
          nativeNoSync,
          focusedNow
        );
      }
      if (!baseShouldSync) return false;
      domSyncedDuringTx = true;
      if (!nativeNoSync) syncSelectionToDOM(undefined, false);
      return true;
    },
    beforeCommit() {
      peerController?.beforeCommit();
      return { node: activeTextNode, structural: false, written: false };
    },
    deferComp(blockIndex: number) {
      if (composing) deferredCompBlocks.add(blockIndex);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stagesHandle?.destroy();
      stagesHandle = null;
      if (listenersBound) {
        for (const ev of MANAGED_EVENTS) {
          listen(editable, ev, eventListener, false);
        }
        listenersBound = false;
      }
      if (pointerCaptureBound && captureListener) {
        listen(editable, 'pointerdown', captureListener, false, true);
        pointerCaptureBound = false;
      }
      clearPointerOp();
      unmountTransfer();
      resetTransientState();
      keyboardWatcher?.destroy();
      keyboardWatcher = null;
      observer.disconnect();
      dispatcher.del(handle);
      peerController?.destroy();
      peerController = null;
      SW.forgetDOMSelectionRecordWithin(
        SW.getTreeForEditable(editable),
        editable
      );
    },
    editable,
    focus: () => editable.focus(),
    handleEvent,
    isComposing: () => composing !== null,
    isReadOnly: () => readOnly,
    observer,
    onFocusIn() {
      wake();
      const fns = transferEvents?.get('focusin');
      if (fns) {
        const ev = new (doc.defaultView?.Event ?? Event)('focusin');
        for (const fn of fns) fn(ev);
      }
      revealKeyboard();
      if (!isPointerPressed() && peerController?.claim(false)) {
        syncSelectionToDOM(undefined, true);
      }
    },
    onSessionSwapped() {
      resetTransientState();
      transfer?.onSessionSwapped();
    },
    settleInput() {
      if (destroyed || composing) return;
      if (pendingUncancelable) {
        const run = pendingUncancelable;
        pendingUncancelable = null;
        observer.takeMutations();
        run();
        return;
      }
      const records = observer.takeMutations();
      if (records.length) {
        flushMutations(records, {
          focusNode: SW.getSelectionForEditable(editable)?.focusNode ?? null,
          userInitiated: true,
        });
      }
    },
    syncSelectionToDOM,
    syncView: (focusedNow) =>
      peerController
        ? peerController.sync(focusedNow)
        : (syncSelectionToDOM(), true),
    updateHandlers(patch) {
      options = { ...options, ...patch };
      if ('stages' in patch) syncStages();
    },
    updateReadOnly(next) {
      readOnly = next;
      if (next) {
        cancelProvisional?.();
        cancelProvisional = null;
        resetTransientState();
      }
    },
    wake,
  };

  dispatcher.add(handle, Boolean(peerController));
  syncStages();
  syncPointerCapture();
  mountTransfer();
  return handle;
}
