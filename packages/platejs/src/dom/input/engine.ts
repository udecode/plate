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
import {
  mapPath,
  mapPoint,
  transformSpliceInterval,
} from '../../core/step-mapping';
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
  type TextDelta,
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

interface CompState {
  baseLeafText: string;
  basePath: C.Path | null;
  beforeInputData: string | null;
  blockIndex: number;
  data: string;
  expandedSel: C.TextSelection | null;
  intervening: C.Step[];
  merged: boolean;
  nodeReplace: boolean;
  parentPath: C.Path | null;
  startPoint: C.Point | null;
}

const UA_CACHE =
  /*#__PURE__*/
  new WeakMap<
    Document,
    { android: boolean; mobile: boolean; safari: boolean; ua: string }
  >();

const readPlatform = (doc: Document) => {
  const ua = doc.defaultView?.navigator?.userAgent ?? '';
  const hit = UA_CACHE.get(doc);
  if (hit && hit.ua === ua) return hit;
  const android = /Android/i.test(ua);
  const info = {
    android,
    mobile: android || isIOSBrowser(doc),
    safari: /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua),
    ua,
  };
  UA_CACHE.set(doc, info);
  return info;
};

/** Wordgard-style split-ownership DOM input engine backed by one journaled DOMObserver. */
export function createInputEngine(
  editable: HTMLElement,
  editor: C.Editor,
  slotView: T.MountedBlockSlotView,
  foreignSurfaces: T.ForeignSurfaceRegistry,
  initialOptions: ControllerOptions
): InputControllerHandle {
  const doc = editable.ownerDocument;
  const root = normalizeRoot(initialOptions.root ?? editor?.state.root);
  const plat = readPlatform(doc);
  const dispatcher = getDocumentHostDispatcher(doc);
  const deferredComp = new Set<number>();

  let options = initialOptions;
  let readOnly = initialOptions.readOnly === true;
  let destroyed = false;
  let bound = false;
  let ptrCapBound = false;
  let capListener: EventListenerObject | null = null;
  let stages: ReturnType<typeof bindEditorStages> | null = null;
  let kbdWatch: ReturnType<typeof watchKeyboard> | null = null;
  let transfer: Transfer | null = null;
  let transferEvs: Map<string, EventListener[]> | null = null;
  let transferOffs: Array<() => void> = [];
  let transferCtx: (TransferMount & Record<string, unknown>) | null = null;

  let composing: CompState | null = null;
  let compEndedAt = 0;
  let terminalCompData: string | null = null;
  let rejectedComp = false;
  let ctrlHeld = false;
  let androidUnidentified = false;
  let pendingAndroidDelete:
    | [C.TextSelection, string, ReturnType<typeof setTimeout>]
    | null = null;
  let nodeImeHost: HTMLSpanElement | null = null;
  let hiddenEls: HTMLElement[] = [];

  let flushQueued = false;
  let armedOrigin: string | null = null;
  let armedCaret: number | undefined;
  let pendingUncancelable: (() => void) | null = null;
  let inNativeCommit = false;
  let cmdDepth = 0;
  let writingSel = false;
  let domSyncedInTx = false;
  let activeTextNode: Node | null = null;
  let syncedSel: C.TextSelection | null = null;
  let pinnedCaret: C.Point | null = null;

  let ptrState: 0 | 1 | 2 | 3 = 0;
  let dragAnchor: C.Point | null = null;
  let dragOrigin = { x: 0, y: 0 };
  let triplePt: C.Point | null = null;
  let docMoveOff: (() => void) | null = null;
  let dragFrom: number | null = null;
  let plainPaste = false;
  let navHist: { dir: string | null; p1: C.Point | null; p2: C.Point | null } =
    { dir: null, p1: null, p2: null };

  const blockAt = (i: number) => C.blockAt(editor, i, root);
  const nodeAt = (p: C.Path) => C.nodeGet(editor, p, root);
  const mkRange = (a: C.Point, b = a) => OPS.makeRange(root, a, b);
  const setPt = (tx: C.Transaction, a: C.Point, b = a) =>
    OPS.setPoint(root, tx, a, b);
  const tbPath = (p: C.Path, tx?: C.Transaction) =>
    OPS.textBlockPathOf(editor, root, p, tx);
  const sameTB = (a: C.Path, b: C.Path) => C.pathEquals(tbPath(a), tbPath(b));
  const adjPt = (p: C.Point, fwd: boolean) =>
    OPS.adjacentPoint(editor, root, p, fwd);
  const hasFlag = (p: C.Point, ro: boolean) =>
    OPS.hasAncestorFlag(editor, root, p, ro);
  const isLocked = (s: C.TextSelection) =>
    OPS.isSelectionLocked(editor, root, s);
  const isVoid = (s: C.Selection | null | undefined) =>
    OPS.isVoidCaret(editor, root, s);
  const runRules = (
    pt: C.Point,
    tr: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
    txt = ''
  ) => OPS.applyInputRules(editor, root, pt, tr, txt);

  const isFocused = () => getActiveElement(doc) === editable;
  const isSetRoot = () =>
    getAttr(editable, 'data-editor-root-structure') === 'set';
  const feats = () => inputFeatures(editor);
  const storedMarksOf = (ed = CP.unwrapParentEditor(editor)) =>
    CP.EDITOR_INTERNALS.get(ed)?.getStoredMarks?.() ?? null;
  const isPtrDown = () =>
    ptrState === 1 ||
    ptrState === 2 ||
    Boolean(transfer?.isPointerPressed()) ||
    Boolean(peer?.isPointerPressed());
  const pinCaret = (s: C.TextSelection | null) => {
    pinnedCaret =
      s && !isPtrDown() && IH.isCollapsedSelection(s) ? s.focus : null;
  };
  const isProjected = () => {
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
  const isForeign = (t: EventTarget | null) => {
    if (foreignSurfaces.contains(t)) return true;
    const m =
      t !== editable
        ? elOf(t)?.closest?.('input,textarea,select,[data-foreign-surface]')
        : null;
    return Boolean(m && m !== editable && editable.contains(m));
  };
  const isForeignEv = (ev: Event) => isForeign(getComposedEventTarget(ev));
  const inEditable = (n: Node | null) =>
    Boolean(
      n &&
      editable.contains(n) &&
      !IH.isInsideNestedEditorRoot(editable, n) &&
      (!foreignSurfaces.contains(n) ||
        isOwnedBlockVoidContentNode(editable, n, foreignSurfaces))
    );
  const textSel = (): C.TextSelection | null => {
    const s = editor.state.selection;
    return s?.kind === 'text' && IH.selectionRoot(s) === root ? s : null;
  };
  const toDomPt = (pt: C.Point) => toDOMPoint(slotView, pt, null, blockAt);
  const hitCoords = (e: MouseEvent) =>
    posAtCoords(editable, blockAt, e.clientX, e.clientY);
  const evBlockIdx = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    return isNode(t)
      ? IH.findEnclosingBlockEl(editable, t)?.__edBlockIdx
      : undefined;
  };
  const repairBlock = (i: number) => {
    const b = blockAt(i);
    if (b) options.repairBlock(i, b);
  };
  const repairAndSync = (indices: Iterable<number>) => {
    for (const i of indices) repairBlock(i);
    syncSelectionToDOM(undefined, true);
  };
  const revealKbd = () => {
    kbdWatch ??= watchKeyboard(editable, options.scrollContainer);
    kbdWatch?.reveal();
  };
  const clearPtr = () => {
    dragAnchor = null;
    triplePt = null;
    docMoveOff?.();
    docMoveOff = null;
  };
  const clearNodeIme = () => {
    if (nodeImeHost) {
      observer.ignore(() => nodeImeHost?.remove());
      nodeImeHost = null;
    }
    for (const el of hiddenEls) el.style.opacity = '';
    hiddenEls = [];
  };
  const getDomSel = () => SW.getSelectionForEditable(editable);
  const clearEdSel = () => {
    const dom = getDomSel();
    if (
      dom?.rangeCount &&
      (inEditable(dom.anchorNode) || inEditable(dom.focusNode))
    ) {
      SW.clearDOMSelection(dom, SW.getTreeForEditable(editable));
    }
  };
  const clearArmed = () => {
    armedOrigin = null;
    armedCaret = undefined;
  };
  const flushAndroidDel = (run: boolean) => {
    const p = pendingAndroidDelete;
    pendingAndroidDelete = null;
    androidUnidentified = false;
    if (!p) return;
    clearTimeout(p[2]);
    if (run && !destroyed && !readOnly && textSel() === p[0]) {
      runDelete(p[0], p[1]);
    }
  };
  const resetTransient = () => {
    composing = null;
    terminalCompData = null;
    rejectedComp = false;
    ctrlHeld = false;
    flushAndroidDel(false);
    clearArmed();
    pendingUncancelable = null;
    slotView.clearPins?.('composition');
    deferredComp.clear();
    pinnedCaret = null;
    dragFrom = null;
    ptrState = 0;
    clearNodeIme();
    SW.restoreUnlockedInlineVoids(editable);
  };

  const readSel = (pts = observer.sample()): C.TextSelection | null => {
    if (!pts || !inEditable(pts.anchor[0]) || !inEditable(pts.focus[0])) {
      return null;
    }
    const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
    const a = fromDOMPoint(editable, blockAt, aN, aO);
    const same = aN === fN && aO === fO;
    const b = same ? a : fromDOMPoint(editable, blockAt, fN, fO);
    if (!a || !b) return null;
    if (isSetRoot() && a.path[0] !== b.path[0]) {
      const m = blockAt(a.path[0]);
      return C.isElementNode(m)
        ? mkRange(
            a,
            a.path[0] < b.path[0]
              ? IH.findLastLeafPoint(m, [a.path[0]])
              : IH.firstLeafPoint(m.children, [a.path[0]])
          )
        : null;
    }
    const assoc = same
      ? SW.getRecordedSelectionAssoc(SW.getTreeForEditable(editable))
      : undefined;
    return mkRange(assoc !== undefined ? { ...a, assoc } : a, b);
  };
  const activeSel = () => textSel() ?? readSel();

  const writeDomSel = (
    aN: Node,
    aO: number,
    fN: Node,
    fO: number,
    opts?: Parameters<DOMObserver['writeSelection']>[4]
  ) => {
    if (destroyed) return false;
    writingSel = true;
    try {
      return observer.writeSelection(aN, aO, fN, fO, {
        ...opts,
        foreignSurfaces: opts?.foreignSurfaces ?? foreignSurfaces,
      });
    } finally {
      writingSel = false;
    }
  };

  const canReplaceNode = (s: Extract<C.Selection, { kind: 'node' }>) =>
    Boolean(
      s.paths.length &&
      IH.selectionRoot(s) === root &&
      !readOnly &&
      !isSetRoot() &&
      !options.nodeSelectionFocus &&
      !s.paths.some((p) => hasFlag({ offset: 0, path: p }, true))
    );

  const inNodeIme = () => {
    const dom = nodeImeHost?.isConnected ? getDomSel() : null;
    return Boolean(dom?.isCollapsed && nodeImeHost?.contains(dom.anchorNode));
  };

  const parkNodeIme = () => {
    const dom = getDomSel();
    if (
      dom?.rangeCount &&
      dom.anchorNode?.isConnected &&
      !inEditable(dom.anchorNode)
    ) {
      return;
    }
    if (nodeImeHost?.parentNode !== editable || nodeImeHost.textContent) {
      nodeImeHost?.remove();
      const h = doc.createElement('span');
      h.setAttribute('data-editor-root-chrome-ignore', 'true');
      h.setAttribute('data-editor-node-selection-ime', 'true');
      h.appendChild(doc.createElement('br'));
      observer.ignore(() => editable.appendChild(h));
      nodeImeHost = h;
    }
    nodeImeHost.style.cssText =
      'position:fixed;pointer-events:none;top:0;opacity:0';
    writeDomSel(nodeImeHost, 0, nodeImeHost, 0, { force: true });
  };

  const syncSelectionToDOM = (
    _track?: T.DOMSyncTrack,
    force?: boolean | 'repaint',
    override?: C.TextSelection | null
  ) => {
    if (destroyed || composing || isProjected()) return;
    const cur = override ?? editor.state.selection;
    if (cur?.kind === 'node' || cur?.kind === 'grid') {
      syncedSel = null;
      if (IH.selectionRoot(cur) !== root) return;
      const ft =
        cur.kind === 'node'
          ? IH.nodeFocusTarget(editable, options.nodeSelectionFocus)
          : null;
      const act = getActiveElement(doc);
      if (ft?.isConnected && ft !== act && !isPtrDown() && isIdleEl(act, doc)) {
        ft.focus({ preventScroll: true });
      }
      if (
        cur.kind === 'node' &&
        canReplaceNode(cur) &&
        isFocused() &&
        !isPtrDown()
      ) {
        parkNodeIme();
      } else {
        clearNodeIme();
        clearEdSel();
      }
      return;
    }
    clearNodeIme();
    const sel = override ?? textSel();
    if (!sel || (!force && !readOnly && !isFocused())) return;
    const a = toDomPt(sel.anchor);
    const b = IH.isCollapsedSelection(sel) ? a : toDomPt(sel.focus);
    if (!a || !b) return;
    if (
      writeDomSel(a[0], a[1], b[0], b[1], {
        assoc: sel.focus.assoc,
        backward: IH.comparePoints(sel.anchor, sel.focus) > 0,
        force,
      })
    ) {
      activeTextNode = a[0];
    }
    syncedSel = sel;
    pinCaret(sel);
  };

  const commitSel = (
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
  ) => {
    domSyncedInTx = false;
    const c = editor.tx(fn, { origin });
    if (c && (!domSyncedInTx || force)) syncSelectionToDOM(undefined, force);
    return Boolean(c);
  };

  const semTx = (
    fn: (tx: C.Transaction) => void,
    origin: string,
    merge?: boolean
  ) => {
    domSyncedInTx = false;
    const c = editor.tx(fn, { merge, origin, tags: ['semantic-command'] });
    if (!domSyncedInTx && !inNativeCommit) syncSelectionToDOM();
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

  const canImportSel = (act = getActiveElement(doc), live = getDomSel()) =>
    !isForeign(act) &&
    (isIdleEl(act, doc) ||
      isEditableActiveTarget(editable, act, foreignSurfaces) ||
      !live?.isCollapsed) &&
    !isProjected() &&
    !SW.isVirtualHideSuppressed(editable);

  const isInlinePeer = (p: C.Point, other: C.Point) => {
    const leaf = nodeAt(p.path);
    if (!C.isTextNode(leaf)) return false;
    const pBp = tbPath(p.path);
    const isInl = (pt: C.Point) => {
      const n = nodeAt(OPS.parentOf(pt.path));
      return C.isElementNode(n) && editor.state.schema.isInline(n);
    };
    const pIn = isInl(p);
    return [false, true].some((fwd) => {
      if (p.offset !== (fwd ? leaf.text.length : 0)) return false;
      const n = adjPt(p, fwd);
      return Boolean(
        n &&
        !IH.comparePoints(n, other) &&
        C.pathEquals(tbPath(n.path), pBp) &&
        (!C.pathEquals(OPS.parentOf(n.path), OPS.parentOf(p.path))
          ? pIn || isInl(n)
          : feats().affinity?.(0, editor, leaf, nodeAt(n.path)))
      );
    });
  };

  const importSelection = (force?: boolean | Event) => {
    if (writingSel || composing || destroyed || armedOrigin !== null) return;
    const act = getActiveElement(doc);
    const live = getDomSel();
    SW.restoreUnlockedInlineVoids(
      editable,
      live?.isCollapsed ? null : live?.anchorNode,
      live?.isCollapsed ? null : live?.focusNode
    );
    if (!canImportSel(act, live)) return;
    peer?.observeSelection();
    if (
      (
        editable as HTMLElement & {
          __edShouldGuardProjectedSelection?: (s: Selection | null) => boolean;
        }
      ).__edShouldGuardProjectedSelection?.(live)
    ) {
      return;
    }
    const pts = observer.sample();
    if (pts && observer.isSpuriousFocusReset(pts)) {
      syncSelectionToDOM(undefined, true);
      return;
    }
    const prev = textSel();
    const changed = observer.readSelection(pts);
    if (force !== true && prev && prev === syncedSel && pts && !changed) return;
    const next = readSel(pts);
    if (
      !readOnly &&
      isIdleEl(act, doc) &&
      editor.lastCommit()?.docChanged &&
      !isPtrDown() &&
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
      !live?.rangeCount &&
      !peer?.hasPeers()
    ) {
      commitSel(null);
    }
    const curSel = editor.state.selection;
    const isObjSel = curSel?.kind === 'node' || curSel?.kind === 'grid';
    if (
      isObjSel &&
      !isPtrDown() &&
      (typeof force !== 'object' || force.isTrusted) &&
      next &&
      IH.isCollapsedSelection(next)
    ) {
      syncSelectionToDOM();
    }
    if (
      !next ||
      isObjSel ||
      (pinnedCaret &&
        !isPtrDown() &&
        prev &&
        IH.isCollapsedSelection(prev) &&
        !IH.comparePoints(prev.focus, pinnedCaret) &&
        IH.isCollapsedSelection(next) &&
        isInlinePeer(prev.focus, next.focus))
    ) {
      return;
    }
    const apply = () => {
      if (
        !prev ||
        IH.comparePoints(prev.anchor, next.anchor) ||
        IH.comparePoints(prev.focus, next.focus)
      ) {
        commitSel(next);
      }
      syncedSel = textSel();
    };
    if (peer) peer.importSelection(next, apply);
    else apply();
  };

  const applyTextInTx = (
    tx: C.Transaction,
    sel: C.TextSelection,
    text: string,
    origin: string,
    collapsed: boolean,
    typing: boolean,
    initMarks: Record<string, unknown> | null
  ) => {
    const f = feats();
    if (f.applyModelEdit?.(editor, tx, sel, text, origin, root)) return;
    let marks = initMarks;
    let pt = collapsed
      ? sel.anchor
      : OPS.eraseRange(
          editor,
          root,
          slotView,
          clearEdSel,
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
          const bp = OPS.parentOf(pt.path);
          const blk = C.getNodeAtDoc(tx.getValue(), bp, root);
          const nl = C.getNodeAtDoc(tx.getValue(), pt.path, root);
          const pType = OPS.paraTypeOf(editor);
          if (
            !pt.offset &&
            !pt.path.at(-1) &&
            C.isElementNode(blk) &&
            blk.type === pType &&
            Object.keys(blk).every(
              (k) => k === 'type' || k === 'children' || k === 'id'
            ) &&
            C.isTextNode(nl) &&
            Object.keys(nl).length === 1
          ) {
            const [par, idx] = parentAndIndex(bp);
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
        setPt(tx, pt);
      }
      if (lines[i]) {
        pt = insertMarkedText(tx, pt, lines[i], marks, root);
        marks = null;
      }
    }
    if (!text || text === '\n') {
      setPt(tx, pt);
      const act = C.getNodeAtDoc(tx.getValue(), pt.path, root);
      const carry = OPS.leafMarksOf(nodeAt(sel.anchor.path));
      if (carry) {
        if (!text && plat.android && !C.pathEquals(sel.anchor.path, pt.path)) {
          tx.setStoredMarks(carry);
        } else if (C.isTextNode(act) && !act.text) {
          tx.setLeafMarks(
            pt.path,
            Object.fromEntries(Object.keys(carry).map((k) => [k, undefined])),
            root
          );
          tx.setStoredMarks(carry);
        }
      }
      if (initMarks && text === '\n') tx.setStoredMarks(initMarks);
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
  ) => {
    const { builtinCommands, commandOverrides } = editor.state.plugins;
    const cmd = builtinCommands?.get(name);
    if (!cmd || !CMD.hasCommandOverrides(commandOverrides, cmd)) {
      return next(input);
    }
    const committed = semTx(
      (tx) => {
        cmdDepth += 1;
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
          cmdDepth -= 1;
        }
      },
      origin,
      merge
    );
    const ls = textSel();
    if (committed && ls && name === 'insertText') {
      runRules(ls.focus, 'insert', '');
    }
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
    const name = isBreak ? 'insertBreak' : 'insertText';
    if (
      !rules.some(
        ({ target, trigger }) =>
          target === name && OPS.matchesRuleTrigger(trigger, text, force)
      )
    ) {
      return null;
    }
    const builtin = editor.state.plugins.builtinCommands?.get(name);
    const dispatchFn = (rules.find((r: any) => isFunction(r.dispatch)) as any)
      ?.dispatch;
    if (!builtin && !dispatchFn) return null;
    return Boolean(
      semTx(
        (tx) => {
          const tc = textSel();
          if (
            force ||
            !tc ||
            !IH.isCollapsedSelection(tc) ||
            IH.comparePoints(targetSel.focus, tc.focus)
          ) {
            tx.setSelection(targetSel);
          }
          if (builtin) {
            tx.run(builtin, isBreak ? { root } : { text });
            return;
          }
          const rt = CP.getSurfaceRuntime(editor);
          if (!rt) return;
          dispatchFn(rt, tx, name, text ?? '', (rep: unknown) => {
            if (isBreak) {
              setPt(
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
    merge?: boolean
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
    const initMarks = typing || text === '\n' ? storedMarksOf() : null;
    let nested = 0;
    const committed = semTx(
      (tx) => {
        const n0 = tx.steps.length;
        try {
          if (composing) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
          if (origin === 'clipboard:paste') tx.tags.add('paste');
          applyTextInTx(tx, sel, text, origin, collapsed, typing, initMarks);
        } finally {
          nested = tx.steps.length - n0;
        }
      },
      origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
      merge ?? (origin === 'input:insertText' && collapsed ? undefined : false)
    );
    if (plat.android && typing) revealKbd();
    if (cmdDepth > 0) return true;
    const ls = textSel();
    if (committed && ls && typing) runRules(ls.focus, 'insert', text);
    return Boolean(committed || nested > 0);
  };

  const runInsertText = (
    sel: C.TextSelection,
    text: string,
    origin = 'input:insertText',
    merge?: boolean
  ) => {
    const comp = origin === 'input:compositionEnd';
    const pt =
      comp &&
      C.facet(editor, C.inputRuleFacet).length &&
      IH.isCollapsedSelection(sel)
        ? feats().compositionPoint?.(editor, sel.focus, text, root)
        : null;
    const targetSel = pt ? mkRange(pt) : sel;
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
            ? mkRange(at.anchor, at.focus)
            : isPointLike(at)
              ? mkRange(at)
              : targetSel;
          const nextText = isString(rec?.text) ? rec.text : text;
          return nextText
            ? applyTextEdit(nextSel, nextText, origin, merge)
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
    const [lp, rp] = [tbPath(left.path), tbPath(right.path)];
    const [tail, after] = [nodeAt(lp), nodeAt(rp)];
    const nested = lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0];
    if (!nested && !C.pathEquals(OPS.parentOf(lp), OPS.parentOf(rp))) return;
    const cell =
      nested &&
      C.isElementNode(tail) &&
      schema.element(tail.type)?.structure?.role === 'cell';
    const rl = !nested && fwd ? nodeAt(right.path) : null;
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
        setPt(tx, left);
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
    let leaf = nodeAt(p.path);
    if (!C.isTextNode(leaf)) return;
    const { schema } = editor.state;
    const dropInl = (path: C.Path) =>
      txSync((tx) => {
        const [par, idx] = parentAndIndex(path);
        setPt(
          tx,
          removeInlineAndMergeSiblings({ root }, tx, par, idx, p, true)
        );
      }, origin);
    if (fwd ? p.offset === leaf.text.length : !p.offset) {
      const owner = OPS.parentOf(p.path);
      const ownerNode = nodeAt(owner);
      if (
        !leaf.text &&
        C.isElementNode(ownerNode) &&
        schema.isInline(ownerNode) &&
        !hasFlag(p, false)
      ) {
        dropInl(owner);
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
      const par = OPS.parentOf(other.path);
      const node = nodeAt(par);
      if (
        C.isElementNode(node) &&
        schema.isInline(node) &&
        (schema.isVoid(node) || schema.getElementBehavior(node).readOnly)
      ) {
        if (!hasFlag(p, true)) dropInl(par);
        return;
      }
      if (hasFlag(other, true)) return;
      if (hasFlag(other, false) && other.path.length === 2) {
        const blk = nodeAt([p.path[0]]);
        const empty = !leaf.text;
        txSync((tx) => {
          if (
            empty &&
            p.path.length === 2 &&
            C.isElementNode(blk) &&
            blk.children.length === 1
          ) {
            OPS.dropAt(root, tx, [p.path[0]]);
            setPt(tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              isObjectBlock(editor, node)
                ? OPS.makeObjectSelection(root, par)
                : mkRange(other)
            );
          }
        }, origin);
        return;
      }
      if (!sameTB(other.path, p.path)) {
        joinBoundary(fwd ? p : other, fwd ? other : p, leaf, fwd, origin);
        return;
      }
      p = other;
      leaf = nodeAt(p.path);
      if (!C.isTextNode(leaf)) return;
    }
    const decoDel = getDeco()?.del(
      slotView.getBlockElement,
      blockAt,
      mkRange(p),
      fwd,
      word
    );
    if (decoDel) {
      applyTextEdit(decoDel, '', origin);
      return;
    }
    let off = word
      ? wordDeleteOffset(leaf.text, p.offset, fwd)
      : p.offset + (fwd ? 1 : -1) * IH.codePointStep(leaf.text, p.offset, fwd);
    if (type.includes('Line')) {
      const [s, e] = IH.lineBounds(leaf.text, p.offset);
      if ((fwd ? e : s) !== p.offset) off = fwd ? e : s;
    }
    applyTextEdit(mkRange(p, { offset: off, path: p.path }), '', origin);
  };

  const runDelete = (sel: C.TextSelection, type: string) => {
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
    cur: C.Selection | null,
    sel: C.TextSelection | null,
    type: string,
    text = '',
    fromKey = false,
    isCompEv = false
  ) => {
    const origin = `input:${type}`;
    const back = type.endsWith('Backward');
    const canRep = cur?.kind === 'node' && canReplaceNode(cur);
    const run = (tx: C.Transaction) => {
      if (feats().applyModelEdit?.(editor, tx, cur, text, origin, root)) {
        return;
      }
      if (cur?.kind === 'node') {
        const rep =
          Boolean(text) &&
          canRep &&
          !isCompEv &&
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
              : { options: { at: cur } }
          );
        } else {
          OPS.removeNodeSelInTx(
            editor,
            root,
            tx,
            cur.paths,
            rep ? text : undefined
          );
        }
        return;
      }
      if (!fromKey || !sel) return;
      const path = OPS.parentOf(sel.focus.path);
      if (path.length > 1) {
        const [par, idx] = parentAndIndex(path);
        setPt(
          tx,
          removeInlineAndMergeSiblings({ root }, tx, par, idx, sel.focus, true)
        );
      } else {
        const pt = adjPt(sel.focus, !back) ?? adjPt(sel.focus, back);
        OPS.dropAt(root, tx, [path[0]]);
        if (pt) {
          setPt(tx, {
            ...pt,
            path: [
              pt.path[0] - Number(pt.path[0] > path[0]),
              ...pt.path.slice(1),
            ],
          });
        }
      }
    };
    if (fromKey || cur?.kind === 'node') txSync(run, origin);
    else editor.tx(run, { origin });
  };

  const commitFlushedDelta = (
    path: C.Path,
    delta: TextDelta,
    origin: string,
    merge?: boolean
  ): boolean => {
    const range = mkRange(
      { offset: delta.start, path },
      { offset: delta.start + delta.deleted, path }
    );
    if (isLocked(range) || hasFlag(range.anchor, false)) return false;
    inNativeCommit = true;
    try {
      if (!delta.deleted && delta.inserted) {
        return runInsertText(range, delta.inserted, origin, merge);
      }
      if (
        delta.deleted &&
        !delta.inserted &&
        origin.startsWith('input:delete')
      ) {
        const delType = origin.slice(6);
        const target =
          delta.deleted > 1
            ? range
            : mkRange({
                offset:
                  delType === 'deleteContentForward'
                    ? delta.start
                    : delta.start + delta.deleted,
                path,
              });
        return runDelete(target, delType);
      }
      return applyTextEdit(range, delta.inserted, origin, merge);
    } finally {
      inNativeCommit = false;
    }
  };

  const readTextSlice = (tn: Text, fullText: string, ptOffset: number) => {
    const slice = getDeco()?.slice(tn);
    const [r0, r1] = slice
      ? [slice[0], slice[1] ?? fullText.length]
      : resolveLeafTextSliceBounds(
          tn,
          fullText.length,
          ptOffset,
          editable,
          foreignSurfaces
        );
    const s0 = Math.max(0, Math.min(fullText.length, r0));
    const s1 = Math.max(s0, Math.min(fullText.length, r1));
    const expected = fullText.slice(s0, s1);
    const { hasTrailingSentinel, text: logical } = readLogicalLeafText(
      tn,
      expected
    );
    return [
      s0,
      s1,
      expected,
      logical,
      hasTrailingSentinel,
      Boolean(slice) || s0 > 0 || s1 < fullText.length,
    ] as const;
  };

  const flushMutations = (
    records: readonly MutationRecord[],
    hint?: {
      fallbackBlockIndex?: number;
      focusNode?: Node | null;
      merge?: boolean;
      origin?: string;
      userInitiated?: boolean;
    }
  ): 'committed' | 'unchanged' | 'unmapped' => {
    const userSignal = Boolean(hint?.userInitiated || armedOrigin !== null);
    const origin = hint?.origin ?? armedOrigin ?? 'input:insertText';
    const prefCaret = armedCaret;
    clearArmed();
    if (!userSignal) return 'unmapped';

    const { dirtyBlocks, dirtyText, editableChildList, structural } =
      collectDirtyDOMMutations(
        editable,
        foreignSurfaces,
        records,
        hint?.focusNode,
        hint?.fallbackBlockIndex
      );
    if (!dirtyText.size && !dirtyBlocks.size && !structural) return 'unmapped';
    if (readOnly || editor.state.readOnly) {
      if (editableChildList && options.remount) options.remount();
      else repairAndSync(dirtyBlocks.size ? dirtyBlocks : [0]);
      return 'unchanged';
    }
    const domSel = getDomSel();

    if (dirtyText.size === 1 && !structural) {
      const [tn] = dirtyText;
      const pt = tn.isConnected ? fromDOMPoint(editable, blockAt, tn, 0) : null;
      const leaf = pt ? nodeAt(pt.path) : null;
      if (pt && C.isTextNode(leaf)) {
        const [s0, s1, expected, logical, hasTrailingSentinel, partial] =
          readTextSlice(tn, leaf.text, pt.offset);
        const localCaret =
          domSel?.isCollapsed && domSel.anchorNode === tn
            ? Math.min(
                logical.length,
                Math.max(
                  0,
                  domSel.anchorOffset - Number(tn.data.startsWith('\uFEFF'))
                )
              )
            : prefCaret !== undefined
              ? Math.min(logical.length, Math.max(0, prefCaret - s0))
              : undefined;
        const localDelta = computeTextDelta(expected, logical, localCaret);
        if (!localDelta) return records.length > 0 ? 'unchanged' : 'unmapped';
        const delta: TextDelta = {
          deleted: localDelta.deleted,
          inserted: localDelta.inserted,
          start: s0 + localDelta.start,
        };
        if (!commitFlushedDelta(pt.path, delta, origin, hint?.merge)) {
          repairAndSync([pt.path[0]]);
          return 'unchanged';
        }
        const latest = C.nodeGet(editor, pt.path, root);
        const expSlice = C.isTextNode(latest)
          ? latest.text.slice(
              s0,
              partial
                ? s1 - localDelta.deleted + localDelta.inserted.length
                : latest.text.length
            )
          : null;
        const expDom =
          expSlice === null
            ? null
            : hasTrailingSentinel && expSlice.endsWith('\n')
              ? `${expSlice}\n`
              : expSlice;
        if (
          partial ||
          !tn.isConnected ||
          expDom === null ||
          tn.data !== expDom
        ) {
          repairAndSync([pt.path[0]]);
        }
        return 'committed';
      }
    }

    if (
      (editableChildList ||
        slotView.getMountedCount() !== C.blockCount(editor, root)) &&
      options.remount
    ) {
      options.remount();
      if (origin === 'input:compositionEnd') {
        syncSelectionToDOM(undefined, true);
        return 'unmapped';
      }
      if (
        origin === 'input:deleteContentBackward' ||
        origin === 'input:deleteContentForward'
      ) {
        const s = textSel();
        if (s) runDelete(s, origin.slice(6));
      }
      syncSelectionToDOM(undefined, true);
      return 'committed';
    }

    let didCommit = false;
    let allMatched = dirtyBlocks.size > 0 && records.length > 0;
    for (const bi of dirtyBlocks) {
      const blk = blockAt(bi);
      const el = slotView.getBlockElement(bi);
      if (el && blk) {
        const entries = collectLeafOwnedDomTexts(
          el,
          blk,
          bi,
          editable,
          foreignSurfaces,
          blockAt,
          editor,
          root
        );
        if (!entries.length) {
          allMatched = false;
        } else {
          let joined = '';
          for (const entry of entries) {
            // A foreign text surface owns its leaf. Its empty native container is not a deletion.
            if (options.widgetHooks?.isExternalText?.(entry.path)) continue;
            joined += entry.text;
            const delta = computeTextDelta(entry.leaf.text, entry.text);
            if (
              delta &&
              commitFlushedDelta(entry.path, delta, origin, hint?.merge)
            ) {
              didCommit = true;
            }
          }
          if (!didCommit && joined !== C.nodeText(blk)) {
            allMatched = false;
          }
        }
      } else {
        allMatched = false;
      }
      repairBlock(bi);
    }
    if (structural && !dirtyBlocks.size) {
      if (options.remount) options.remount();
      else repairBlock(0);
    }
    syncSelectionToDOM(undefined, true);
    return didCommit ? 'committed' : allMatched ? 'unchanged' : 'unmapped';
  };

  const getTransferCtx = (): TransferMount & Record<string, unknown> =>
    (transferCtx ??= {
      commitCollapsedSelection: setPt,
      compLease: {
        get active() {
          return composing !== null;
        },
      },
      deleteSelectionInTx: (
        tx: C.Transaction,
        s: C.TextSelection,
        m: 'delete' | 'replace' = 'delete'
      ) => OPS.eraseRange(editor, root, slotView, clearEdSel, tx, s, m),
      edit: (s: C.TextSelection, t: string, o: string) =>
        applyTextEdit(s, t, o),
      editable,
      editor,
      findEnclosingBlockEl: IH.findEnclosingBlockEl,
      foreignSurfaces,
      getActiveSelection: activeSel,
      getSelectionClaims: () => peer?.claims ?? null,
      getSelectionForEditable: SW.getSelectionForEditable,
      get getUploadSubmitFn() {
        return feats().getUploadSubmitFn;
      },
      inEditable,
      isCollapsedSelection: IH.isCollapsedSelection,
      isDestroyed: () => destroyed,
      isForeign,
      isInsideNestedEditorRoot: IH.isInsideNestedEditorRoot,
      isReadOnly: () => readOnly,
      isSchemaInline: (t: string) => editor.state.schema.isInline(t),
      onSelectionChange: importSelection,
      get options() {
        return options;
      },
      range: mkRange,
      readDOMSelectionRange: SW.readDOMSelectionRange,
      readNode: nodeAt,
      root,
      runInputRules: runRules,
      setCachedDomSel: (n: Node | null) => {
        activeTextNode = n;
      },
      slotView,
      syncSelectionToDOM,
      takePlainPasteShortcut: () => {
        const a = plainPaste;
        plainPaste = false;
        return a;
      },
      toDOMPoint,
    });

  const observer = createDOMObserver();
  observer.connect(editable, {
    onMutations: () => {
      if (destroyed || composing) return;
      if (armedOrigin === null) {
        observer.takeMutations();
        return;
      }
      if (flushQueued) return;
      flushQueued = true;
      queueMicrotask(() => {
        flushQueued = false;
        if (destroyed || composing || armedOrigin === null) return;
        const recs = observer.takeMutations();
        if (recs.length) flushMutations(recs);
      });
    },
  });

  let peer: ReturnType<
    NonNullable<ControllerOptions['peerViews']>['createController']
  > | null = initialOptions.peerViews
    ? initialOptions.peerViews.createController({
        editable,
        editor,
        isExternalPointerPressed: isPtrDown,
        readSelection: readSel,
        selection: textSel,
        sync: syncSelectionToDOM,
      })
    : null;

  const canBrowserOwn = (
    ev: Event,
    sel: C.TextSelection,
    kind: 'delete' | 'insert',
    data: string,
    tp?: readonly [C.Point, C.Point] | null
  ): boolean => {
    if (
      !ev.isTrusted ||
      !IH.isCollapsedSelection(sel) ||
      (kind === 'insert' && tp && IH.comparePoints(tp[0], tp[1])) ||
      isProjected() ||
      isLocked(sel) ||
      isVoid(sel) ||
      C.facet(editor, C.capabilityFacet).some(
        (c) => (c.hookMask & C.HOOK_BEFORE_COMMIT) !== 0
      )
    ) {
      return false;
    }
    const f = feats();
    if (
      f.applyModelEdit ||
      f.requireModelInput?.(editor) ||
      (kind === 'insert' &&
        (editor.state.storedMarks || f.insertTextExitingInlineLink))
    ) {
      return false;
    }
    const fp = sel.focus;
    const leaf = nodeAt(fp.path);
    const domSel = getDomSel();
    const tn = domSel?.anchorNode;
    if (
      !C.isTextNode(leaf) ||
      !domSel?.isCollapsed ||
      tn?.nodeType !== 3 ||
      !inEditable(tn) ||
      getDeco()?.slice(tn) ||
      (tn as Text).data !== leaf.text ||
      domSel.anchorOffset !== fp.offset ||
      tn.parentElement?.hasAttribute('data-editor-length') ||
      tn.parentElement?.hasAttribute('data-editor-zero-width') ||
      f.affinity?.(1, editor, fp, leaf, kind, data)
    ) {
      return false;
    }
    const domPt = fromDOMPoint(editable, blockAt, tn, domSel.anchorOffset);
    if (
      !domPt ||
      domPt.offset !== fp.offset ||
      !C.pathEquals(domPt.path, fp.path)
    ) {
      return false;
    }
    if (kind === 'insert') {
      const parent = nodeAt(OPS.parentOf(fp.path));
      const leafIdx = fp.path.at(-1) ?? 0;
      if (
        C.isElementNode(parent) &&
        parent.children.length > 1 &&
        ((fp.offset === 0 && leafIdx > 0) ||
          (fp.offset === leaf.text.length &&
            leafIdx < parent.children.length - 1))
      ) {
        return false;
      }
      return !C.facet(editor, C.inputRuleFacet).some((r) =>
        r.match
          ? (r.on ?? 'insert') === 'beforeInsert'
          : r.target === 'insertText' && OPS.matchesRuleTrigger(r.trigger, data)
      );
    }
    if (data !== 'deleteContentBackward' && data !== 'deleteContentForward') {
      return false;
    }
    const fwd = data === 'deleteContentForward';
    const step = IH.codePointStep(leaf.text, fp.offset, fwd);
    if (tp && IH.comparePoints(tp[0], tp[1])) {
      if (
        !C.pathEquals(tp[0].path, fp.path) ||
        !C.pathEquals(tp[1].path, fp.path)
      ) {
        return false;
      }
      const lo = Math.min(tp[0].offset, tp[1].offset);
      const hi = Math.max(tp[0].offset, tp[1].offset);
      if (hi - lo !== step || (fwd ? lo !== fp.offset : hi !== fp.offset)) {
        return false;
      }
    }
    return (
      (fwd ? fp.offset < leaf.text.length : fp.offset > 0) &&
      leaf.text.length > step &&
      !getDeco()?.del(slotView.getBlockElement, blockAt, sel, fwd, false)
    );
  };

  const startComp = (
    startPoint: C.Point | null,
    nodeReplace: boolean,
    merged: boolean,
    expandedSel: C.TextSelection | null = null
  ) => {
    const blockIndex = startPoint?.path[0] ?? 0;
    const basePath = startPoint ? [...startPoint.path] : null;
    const baseLeaf = basePath ? nodeAt(basePath) : null;
    composing = {
      baseLeafText: C.isTextNode(baseLeaf) ? baseLeaf.text : '',
      basePath,
      beforeInputData: null,
      blockIndex,
      data: '',
      expandedSel,
      intervening: [],
      merged,
      nodeReplace,
      parentPath:
        basePath && basePath.length > 1
          ? OPS.parentOf(basePath)
          : blockIndex >= 0
            ? [blockIndex]
            : null,
      startPoint,
    };
    slotView.clearPins?.('composition');
    if (blockIndex >= 0) slotView.pinBlock?.(blockIndex, 'composition');
    observer.takeMutations();
  };

  const repairRejected = (force: boolean) => {
    const recs = observer.takeMutations();
    const { dirtyBlocks } = collectDirtyDOMMutations(
      editable,
      foreignSurfaces,
      recs,
      getDomSel()?.focusNode ?? null,
      0
    );
    if (force || dirtyBlocks.size || recs.length) {
      repairAndSync(dirtyBlocks.size ? dirtyBlocks : [0]);
    }
  };

  const onCompositionStart = (ev: Event) => {
    if (readOnly || editor.state.readOnly || composing) return;
    rejectedComp = false;
    const cur = editor.state.selection;
    if (cur?.kind === 'node') {
      if (!canReplaceNode(cur)) {
        rejectedComp = true;
        return;
      }
      const idx = cur.paths[0]?.[0] ?? 0;
      if (plat.mobile) revealKbd();
      startComp({ offset: 0, path: [idx, 0] }, true, false);
      if (inNodeIme() && nodeImeHost) {
        const r = slotView.getBlockElement(idx)?.getBoundingClientRect();
        nodeImeHost.style.cssText = `position:fixed;pointer-events:none;left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
        for (const p of cur.paths) {
          const b = p.length === 1 ? slotView.getBlockElement(p[0]) : null;
          if (b) {
            b.style.opacity = '0';
            hiddenEls.push(b);
          }
        }
      }
      return;
    }
    const liveSel = readSel();
    const sel =
      liveSel && !IH.isCollapsedSelection(liveSel)
        ? liveSel
        : (textSel() ?? liveSel);
    if (isVoid(sel)) {
      rejectedComp = true;
      return;
    }
    const expanded = sel && !IH.isCollapsedSelection(sel) ? sel : null;
    const merged = Boolean(
      expanded &&
      ev.isTrusted &&
      !C.pathEquals(expanded.anchor.path, expanded.focus.path) &&
      applyTextEdit(expanded, '', 'input:compositionStart')
    );
    if (plat.mobile) revealKbd();
    startComp(
      activeSel()?.focus ?? { offset: 0, path: [0, 0] },
      false,
      merged,
      merged ? null : expanded
    );
  };

  const commitTransformedComp = (
    st: CompState,
    records: readonly MutationRecord[]
  ) => {
    const bp = st.basePath;
    if (!bp || st.blockIndex < 0) return false;
    const hasSplit = st.intervening.some((s) => s.kind === 'splitNode');
    const { dirtyText } = collectDirtyDOMMutations(
      editable,
      foreignSurfaces,
      records,
      getDomSel()?.focusNode ?? null,
      st.blockIndex
    );
    const compEl = slotView.getBlockElement(st.blockIndex);
    const [tn] = dirtyText.size === 1 ? dirtyText : [];
    let liveText: string | null = null;
    if (tn?.isConnected && (!compEl || compEl.contains(tn))) {
      const [s0, s1, , logical] = readTextSlice(tn, st.baseLeafText, 0);
      liveText =
        s0 > 0 || s1 < st.baseLeafText.length
          ? `${st.baseLeafText.slice(0, s0)}${logical}${st.baseLeafText.slice(s1)}`
          : logical;
    }
    if (liveText === null && !hasSplit) {
      const blk = blockAt(st.blockIndex);
      if (compEl && blk) {
        const mapped = collectLeafOwnedDomTexts(
          compEl,
          blk,
          st.blockIndex,
          editable,
          foreignSurfaces,
          blockAt,
          editor,
          root
        );
        const shiftedPath: C.Path = [st.blockIndex, ...bp.slice(1)];
        const targetPath = st.startPoint?.path;
        liveText =
          (
            (targetPath
              ? mapped.find((e) => C.pathEquals(e.path, targetPath))
              : undefined) ??
            mapped.find((e) => C.pathEquals(e.path, shiftedPath)) ??
            (mapped.length === 1 ? mapped[0] : undefined)
          )?.text ?? null;
      }
    }
    const localDelta =
      liveText !== null ? computeTextDelta(st.baseLeafText, liveText) : null;
    if (!localDelta) return !hasSplit && liveText !== null;

    let segs: Array<{ end: number; path: C.Path; start: number }> = [
      {
        end: localDelta.start + localDelta.deleted,
        path: bp,
        start: localDelta.start,
      },
    ];
    let insPt: C.Point | null = { offset: localDelta.start, path: bp };
    for (const step of st.intervening) {
      insPt = insPt ? mapPoint(insPt, step, root, 1) : null;
      segs = segs.flatMap((seg) => {
        if (
          step.kind === 'spliceText' &&
          normalizeRoot(step.root) === root &&
          C.pathEquals(step.path, seg.path)
        ) {
          return transformSpliceInterval(
            seg.start,
            seg.end - seg.start,
            0,
            step.offset,
            step.removed.length,
            step.insert.length,
            false
          )
            .filter((op) => op.removeCount > 0)
            .map((op) => ({
              end: op.offset + op.removeCount,
              path: seg.path,
              start: op.offset,
            }));
        }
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
        return pA &&
          pB &&
          C.pathEquals(pA.path, pB.path) &&
          pB.offset >= pA.offset
          ? [{ end: pB.offset, path: pA.path, start: pA.offset }]
          : [];
      });
    }
    if (!insPt || !C.isTextNode(nodeAt(insPt.path))) {
      return false;
    }
    const fin = insPt;
    semTx(
      (tx) => {
        let off = fin.offset;
        for (const s of segs
          .filter((x) => x.end > x.start && C.pathEquals(x.path, fin.path))
          .sort((a, b) => b.start - a.start)) {
          const cur = C.getNodeAtDoc(tx.getValue(), s.path, root);
          if (!C.isTextNode(cur)) continue;
          const a = clampOffset(s.start, cur.text.length);
          const b = Math.max(a, clampOffset(s.end, cur.text.length));
          if (b > a) {
            tx.deleteText(s.path, a, b - a, root);
            if (off >= b) off -= b - a;
            else if (off > a) off = a;
          }
        }
        const curLeaf = C.getNodeAtDoc(tx.getValue(), fin.path, root);
        if (!C.isTextNode(curLeaf)) return;
        off = clampOffset(off, curLeaf.text.length);
        if (localDelta.inserted) {
          tx.insertText(fin.path, off, localDelta.inserted, root);
        }
        setPt(tx, { offset: off + localDelta.inserted.length, path: fin.path });
      },
      'input:compositionEnd',
      st.merged
    );
    return true;
  };

  const finishComposition = (data: string) => {
    const st = composing;
    if (!st) return;
    composing = null;
    compEndedAt = Date.now();
    terminalCompData = data;
    slotView.clearPins?.('composition');
    const deferred = [...deferredComp];
    deferredComp.clear();
    const records = observer.takeMutations();
    const cur = editor.state.selection;
    clearNodeIme();
    if (st.blockIndex < 0 && !st.nodeReplace) {
      repairAndSync(deferred);
      return;
    }
    let done = true;
    if (st.nodeReplace && cur?.kind === 'node') {
      if (data) handleSpecialEdit(cur, null, 'compositionEnd', data);
    } else if (st.intervening.length > 0) {
      done =
        data || records.length > 0 ? commitTransformedComp(st, records) : true;
    } else {
      const status = flushMutations(records, {
        fallbackBlockIndex: st.blockIndex,
        focusNode: getDomSel()?.focusNode ?? null,
        merge: st.merged,
        origin: 'input:compositionEnd',
        userInitiated: true,
      });
      done =
        status !== 'unmapped' && !(status === 'unchanged' && st.expandedSel);
    }
    if (!done && data) {
      runInsertText(
        st.expandedSel ??
          (st.startPoint && C.isTextNode(nodeAt(st.startPoint.path))
            ? mkRange(st.startPoint)
            : null) ??
          activeSel() ??
          mkRange({ offset: 0, path: [Math.max(0, st.blockIndex), 0] }),
        data,
        'input:compositionEnd',
        st.merged
      );
    }
    if (st.expandedSel) {
      deferred.push(
        st.expandedSel.anchor.path[0],
        st.expandedSel.focus.path[0]
      );
    }
    const domCompIdx = IH.findEnclosingBlockEl(
      editable,
      getDomSel()?.focusNode ?? null
    )?.__edBlockIdx;
    for (const i of [st.blockIndex, st.basePath?.[0], domCompIdx]) {
      if (typeof i === 'number' && i >= 0) deferred.push(i);
    }
    repairAndSync(deferred);
  };

  const arm = (origin: string, caret: number) => {
    observer.takeMutations();
    armedOrigin = origin;
    armedCaret = caret;
  };
  const runUncancelable = () => {
    const run = pendingUncancelable;
    if (!run) return false;
    pendingUncancelable = null;
    observer.takeMutations();
    run();
    return true;
  };

  const commitOrDefer = (ev: InputEvent, run: () => void) => {
    clearArmed();
    if (!ev.cancelable) {
      pendingUncancelable = run;
      return;
    }
    // native-override: run structural, cross-block, or model-owned input through editor commands
    ev.preventDefault();
    run();
  };

  const onBeforeInput = (ev: InputEvent) => {
    const type = ev.inputType;
    if (isForeignEv(ev)) return;
    clearArmed();
    if (ev.defaultPrevented) return;
    const terminal = terminalCompData;
    terminalCompData = null;
    const isComp =
      ev.isComposing ||
      type === 'insertCompositionText' ||
      type === 'deleteCompositionText';
    const cur = editor.state.selection;
    if (!readOnly && !composing && cur?.kind === 'node' && isComp) {
      onCompositionStart(ev);
      if (!composing) {
        // native-override: block stray browser composition mutation when node selection cannot compose
        ev.preventDefault();
        return;
      }
    }
    if (
      readOnly ||
      editor.state.readOnly ||
      (cur?.kind === 'text' && isLocked(cur)) ||
      (!composing && rejectedComp && isComp) ||
      (!composing &&
        (type === 'insertFromComposition' ||
          (!type && terminal && ev.data === terminal))) ||
      type === 'insertFromPaste' ||
      type === 'insertFromDrop' ||
      type.startsWith('format') ||
      type === 'historyUndo' ||
      type === 'historyRedo'
    ) {
      // native-override: block read-only, duplicate terminal composition, paste, drop, format, and browser history DOM mutations
      ev.preventDefault();
      if (type === 'insertFromPaste') transfer?.onBeforePaste?.();
      else if (type === 'historyUndo' || type === 'historyRedo') {
        runHistory(type === 'historyRedo');
      }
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
    if (!composing) {
      const active = isFocused();
      const nonVoid = cur?.kind === 'text' && !hasFlag(cur.focus, false);
      if (
        !slotView.isVirtualized &&
        editable.isConnected &&
        (plat.android || active) &&
        nonVoid &&
        !getDomSel()?.rangeCount
      ) {
        return;
      }
      if (
        active &&
        !storedMarksOf(editor) &&
        !feats().requireModelInput?.(editor) &&
        (!cur || nonVoid)
      ) {
        importSelection();
      }
    }
    const sel = activeSel();
    if (
      isVoid(sel) &&
      (isComp || /^insert(?!Paragraph$|LineBreak$)/.test(type))
    ) {
      // native-override: prevent browser from injecting text directly inside void element hosts
      ev.preventDefault();
      return;
    }
    if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
      if (!composing) startComp(sel?.focus ?? null, false, false);
      if (composing) {
        if (
          type === 'insertCompositionText' &&
          !composing.data &&
          !composing.expandedSel &&
          !composing.merged &&
          composing.intervening.length === 0
        ) {
          const tp = readTargetRange(ev);
          if (tp && IH.comparePoints(tp[0], tp[1])) {
            composing.expandedSel = mkRange(tp[0], tp[1]);
          }
        }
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
        composing.beforeInputData = ev.data;
      }
      return;
    }
    if (!sel || (cur && cur.kind !== 'text')) {
      if (
        (feats().applyModelEdit || cur?.kind === 'node') &&
        /^(?:delete|insert)/.test(type)
      ) {
        // native-override: delegate node selection or custom model-edit interception to editor commands
        ev.preventDefault();
        handleSpecialEdit(
          cur,
          null,
          type,
          ev.data ?? '',
          false,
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
      const leaf = nodeAt(path);
      if (!C.isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
      const end = Math.min(
        offset + IH.codePointStep(leaf.text, offset, true),
        leaf.text.length
      );
      const mid = end - IH.codePointStep(leaf.text, end, false);
      const start = mid - IH.codePointStep(leaf.text, mid, false);
      applyTextEdit(
        mkRange({ offset: start, path }, { offset: end, path }),
        leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
        'input:insertTranspose'
      );
      return;
    }
    if (
      type === 'insertReplacementText' ||
      type === 'insertText' ||
      type === 'insertFromYank'
    ) {
      const rep = type === 'insertReplacementText';
      const data = rep
        ? (ev.data ?? ev.dataTransfer?.getData('text/plain') ?? '')
        : (ev.data ?? '');
      if (!rep && !data) return;
      const tp =
        rep || IH.isCollapsedSelection(sel) ? readTargetRange(ev) : null;
      if (
        type !== 'insertFromYank' &&
        canBrowserOwn(ev, sel, 'insert', data, tp)
      ) {
        arm(
          rep ? 'dom:autocorrect' : 'input:insertText',
          (tp ? tp[0].offset : sel.focus.offset) + data.length
        );
        return;
      }
      const target =
        tp &&
        (rep ||
          (sameTB(tp[0].path, tp[1].path) &&
            (IH.comparePoints(tp[0], tp[1]) !== 0 ||
              (C.pathEquals(tp[0].path, sel.focus.path) && !ev.isTrusted))))
          ? mkRange(tp[0], tp[1])
          : sel;
      commitOrDefer(ev, () => {
        if (rep) {
          if (!applyTextEdit(target, data, 'dom:autocorrect')) {
            repairBlock(target.focus.path[0] ?? 0);
          }
        } else {
          runInsertText(target, data, 'input:insertText');
        }
      });
      return;
    }
    if (type.startsWith('delete')) {
      const tp =
        IH.isCollapsedSelection(sel) && !androidUnidentified
          ? readTargetRange(ev)
          : null;
      const staleCross = Boolean(
        type === 'deleteContentBackward' &&
        tp &&
        IH.comparePoints(tp[0], tp[1]) < 0 &&
        !sameTB(tp[0].path, tp[1].path) &&
        (!plat.android ||
          Boolean(editor.lastCommit()?.docChanged) ||
          IH.comparePoints(tp[0], sel.anchor) !== 0)
      );
      const validTp = staleCross ? null : tp;
      if (
        androidUnidentified &&
        (type === 'deleteContentBackward' || type === 'deleteWordBackward')
      ) {
        // native-override: defer Gboard Ctrl+Unidentified delete until keyup distinguishes Ctrl+Z from Backspace
        ev.preventDefault();
        flushAndroidDel(false);
        pendingAndroidDelete = [
          sel,
          type,
          setTimeout(() => flushAndroidDel(true), 80),
        ];
        return;
      }
      if (!staleCross && canBrowserOwn(ev, sel, 'delete', type, validTp)) {
        arm(
          `input:${type}`,
          type === 'deleteContentForward'
            ? sel.focus.offset
            : Math.max(0, sel.focus.offset - 1)
        );
        return;
      }
      const target =
        validTp &&
        IH.comparePoints(validTp[0], validTp[1]) &&
        (type.startsWith('deleteContent') ||
          (/^(?:deleteWord|deleteSoftLine|deleteHardLine)/.test(type) &&
            sameTB(validTp[0].path, validTp[1].path)))
          ? mkRange(validTp[0], validTp[1])
          : sel;
      commitOrDefer(ev, () => {
        runDelete(target, type);
        if (
          !ev.cancelable &&
          slotView.getMountedCount() !== C.blockCount(editor, root)
        ) {
          options.remount?.();
        }
      });
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = ev;
    const kl = key?.toLowerCase() ?? '';
    const plain = !altKey && !metaKey && !ctrlKey;
    const charKey = isString(key) && key.length === 1;
    const compKey = isComposingKeyEvent(ev);
    const foreign = isForeign(getComposedEventTarget(ev));
    const apple = usesAppleDOMHotkeys(ev);
    plainPaste =
      !foreign &&
      shiftKey &&
      metaKey === apple &&
      ctrlKey === !apple &&
      !isAltGraphEvent(ev) &&
      (kl === 'v' || ev.code?.toLowerCase() === 'keyv');

    const isNav = /^(Arrow|Home|End)/.test(key);
    if (!foreign) {
      if (!compKey) {
        if (composing && isTrusted) finishComposition(composing.data);
        if (canImportSel() && observer.readSelection()) importSelection(true);
      }
      if (
        plat.safari &&
        key === 'Enter' &&
        plain &&
        !shiftKey &&
        Date.now() - compEndedAt < 100
      ) {
        compEndedAt = 0;
        // native-override: suppress WebKit post-composition Enter that follows IME confirmation
        ev.preventDefault();
        return;
      }
      if (!composing && !ev.defaultPrevented) peer?.claim();
      if (
        runEditableKeyDownHandler(
          editable,
          ev,
          editor,
          readOnly,
          composing !== null
        ) ||
        (plat.mobile && shiftKey && plain && charKey)
      ) {
        return;
      }
      if (isNav) {
        pinnedCaret = null;
        peer?.openKeyGesture();
      }
      if (plat.android && key === 'Control') ctrlHeld = true;
      androidUnidentified = Boolean(
        plat.android && (ctrlKey || ctrlHeld) && key === 'Unidentified'
      );
    }

    const redo = historyKey(ev);
    if (
      !readOnly &&
      redo !== undefined &&
      (!foreign || (!ev.defaultPrevented && !composing)) &&
      (plat.android || runHistory(redo))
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
      !plat.android &&
      (kl === 'a' || kl === 'e') &&
      apple;
    const setRoot = isSetRoot();
    if (!lineKey && (ctrlKey || metaKey) && !altKey && kl === 'a') {
      const blks = C.childrenGet(editor, root);
      const idx = setRoot ? activeSel()?.focus.path[0] : undefined;
      const last = idx === undefined ? blks.at(-1) : blks[idx];
      if (!last) return;
      // native-override: select-all spans the full document model including non-text and void blocks
      ev.preventDefault();
      commitSel(
        mkRange(
          idx === undefined
            ? IH.firstLeafPoint(blks)
            : IH.firstLeafPoint(last.children, [idx]),
          IH.findLastLeafPoint(last, [idx ?? blks.length - 1])
        ),
        true,
        'input:selectAll'
      );
      return;
    }

    const cur = editor.state.selection;
    const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
    const sel =
      isTrusted && cur?.kind === 'text' && horiz && !isProjected()
        ? (readSel() ?? textSel())
        : activeSel();
    const [back, del] = [key === 'Backspace', key === 'Delete'];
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
        handleSpecialEdit(cur, sel, delType, '', true);
        return;
      }
    }
    if (
      !readOnly &&
      cur?.kind === 'node' &&
      !setRoot &&
      plain &&
      !compKey &&
      charKey
    ) {
      if (!inNodeIme()) {
        // native-override: replace selected void node with typed character through model command
        ev.preventDefault();
        handleSpecialEdit(cur, sel, 'insertText', key, true);
      }
      return;
    }

    const f = feats();
    const objArrow = () =>
      f.objectArrow?.(getTransferCtx(), ev, cur, sel, (p) => tbPath(p));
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
    if (f.table?.handleTableKeyDown(getTransferCtx(), ev) || objArrow()) return;

    const navCommit = (pt: C.Point) =>
      commitSel(
        mkRange(shiftKey ? sel.anchor : pt, pt),
        true,
        'input:navigation'
      );
    const navDir = plain && horiz ? key : null;
    if (navDir !== navHist.dir) navHist = { dir: navDir, p1: null, p2: null };

    if (isNav && !setRoot && (shiftKey || collapsed)) {
      if (
        !composing &&
        !ev.isComposing &&
        isFocused() &&
        !getDomSel()?.rangeCount &&
        !isProjected()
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
        toDomPt
      );
      if (next && navDir) {
        next = resolveBounceFreeMotion(sel.focus, next, navHist.p2, () =>
          adjPt(sel.focus, navDir === 'ArrowRight')
        );
        navHist.p2 = navHist.p1;
        navHist.p1 = sel.focus;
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
      if (
        navDir &&
        collapsed &&
        !isProjected() &&
        f.affinity?.(2, getTransferCtx(), cur, sel, navDir, adjPt, navCommit)
      ) {
        // native-override: run affinity boundary navigation through MoveSelection
        ev.preventDefault();
        return;
      }
    }

    if (metaKey && !readOnly && (del || back)) {
      // native-override: run Cmd+Backspace or Cmd+Delete line deletion through model commands
      ev.preventDefault();
      const dom = getDomSel();
      if (dom && collapsed) {
        SW.modifyDOMSelection(
          dom,
          'extend',
          del ? 'forward' : 'backward',
          'lineboundary'
        );
      }
      runDelete(
        readSel() ?? sel,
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
        getDomSel(),
        sel.focus,
        slotView.getBlockElement(sel.focus.path[0]),
        key === 'End' || kl === 'e',
        adjPt,
        (p) => tbPath(p),
        root
      );
      if (edge) navCommit(edge);
      else importSelection();
      return;
    }

    if (!readOnly && plain && !composing && !compKey) {
      if (key === 'Enter' && !voidFocus) {
        // native-override: handle Enter block splitting and soft breaks in the model
        ev.preventDefault();
        runInsertBreak(sel, shiftKey);
      } else if ((back || del) && !shiftKey) {
        if (!canBrowserOwn(ev, sel, 'delete', delType)) {
          // native-override: handle cross-block, mark-boundary, or synthetic deletion in the model
          ev.preventDefault();
          runDelete(sel, delType);
        } else {
          arm(
            `input:${delType}`,
            del ? sel.focus.offset : Math.max(0, sel.focus.offset - 1)
          );
        }
      }
    }
  };

  const onTripleClickUp = (ev: MouseEvent) => {
    const pt = triplePt;
    if (pt) clearPtr();
    const dom = getDomSel();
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
    const leaf = nodeAt(pt.path);
    let sel: C.TextSelection | null = null;
    if (C.isTextNode(leaf) && leaf.text.includes('\n')) {
      const [s, e] = IH.lineBounds(
        leaf.text,
        clampOffset(pt.offset, leaf.text.length)
      );
      sel = mkRange({ offset: s, path: pt.path }, { offset: e, path: pt.path });
    } else {
      const p = tbPath(pt.path);
      const blk = nodeAt(p);
      const { schema } = editor.state;
      if (C.isElementNode(blk) && !schema.isVoid(blk)) {
        const nbp = IH.nextSiblingPath(p);
        const nb = nodeAt(nbp);
        const ns =
          C.isElementNode(nb) &&
          !schema.isVoid(nb) &&
          !schema.element(nb.type)?.isolating
            ? IH.firstLeafPoint(nb.children, nbp)
            : null;
        sel = mkRange(
          IH.firstLeafPoint(blk.children, p),
          ns && C.pathEquals(tbPath(ns.path), nbp)
            ? ns
            : IH.findLastLeafPoint(blk, p)
        );
      }
    }
    if (sel && !IH.isCollapsedSelection(sel)) commitSel(sel, true);
  };

  const onPointerDown = (ev: PointerEvent) => {
    const t = getComposedEventTarget(ev);
    if (ev.defaultPrevented || ev.button || isForeign(t)) return;
    if (!ptrState) {
      ptrState = ev.pointerType === 'touch' ? 2 : 1;
      wake();
    }
    if (feats().mountPointer || isSetRoot()) return;
    peer?.onPointerDown();
    const bi = evBlockIdx(ev);
    const tEl = elOf(t);
    if (bi != null && !tEl?.closest?.('[data-widget-content]')) {
      const n = blockAt(bi);
      if (C.isElementNode(n)) {
        if (isObjectBlock(editor, n)) {
          commitSel(OPS.makeObjectSelection(root, [bi]));
          return;
        }
        if (editor.state.schema.isVoid(n)) {
          if (!readOnly) {
            // native-override: select clicked void block in model instead of placing native caret
            ev.preventDefault();
            editable.focus({ preventScroll: true });
          }
          commitSel(
            mkRange(IH.firstLeafPoint(n.children, [bi])),
            readOnly ? undefined : true
          );
          return;
        }
      }
    }
    const chrome = tEl?.closest(
      'button,[data-editor-drag-handle],[draggable="true"]'
    );
    const skipDrag =
      (tEl &&
        (!tEl.isContentEditable ||
          (chrome && chrome !== editable && editable.contains(chrome)))) ||
      ev.shiftKey ||
      ev.detail > 1 ||
      ev.pointerType === 'touch' ||
      isProjected() ||
      editable.querySelector(
        '[data-editor-content-root-key],[data-editor-root-structure="set"]'
      );
    let anchor: C.Point | null = null;
    if (!skipDrag) {
      const pt = hitCoords(ev);
      const s = textSel();
      const [s0, s1] =
        s && !IH.isCollapsedSelection(s) ? IH.orderedSelectionPoints(s) : [];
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
    dragAnchor = anchor;
    dragOrigin = { x: ev.clientX, y: ev.clientY };
    if (!anchor) return;
    docMoveOff?.();
    docMoveOff = dispatcher.on('pointermove', (e) => {
      const pe = e as PointerEvent;
      if (!dragAnchor) return;
      if (isProjected() || !(pe.buttons & 1)) {
        clearPtr();
        return;
      }
      const pt = getComposedEventTarget(pe);
      if (
        (isNode(pt) && !inEditable(pt)) ||
        Math.max(
          Math.abs(pe.clientX - dragOrigin.x),
          Math.abs(pe.clientY - dragOrigin.y)
        ) < 3
      ) {
        return;
      }
      const f = hitCoords(pe);
      if (f) commitSel(mkRange(dragAnchor, f), true);
    });
  };

  const onClick = (ev: MouseEvent) => {
    ptrState = 0;
    const t = getComposedEventTarget(ev);
    if (isForeign(t)) return;
    if (!ev.defaultPrevented) {
      if (ev.isTrusted) {
        if (feats().requireModelInput?.(editor)) {
          importSelection();
        }
        if (
          !readOnly &&
          !composing &&
          isFocused() &&
          !getDomSel()?.rangeCount &&
          !editor.state.selection
        ) {
          const b0 = blockAt(0);
          const pt =
            hitCoords(ev) ??
            (C.isElementNode(b0) ? IH.firstLeafPoint(b0.children, [0]) : null);
          if (pt) commitSel(mkRange(pt), true);
        }
      }
      if (
        editor.state.selection?.kind === 'node' &&
        !elOf(t)?.closest?.(
          'button,[contenteditable="false"],[data-editor-void]'
        )
      ) {
        const next = readSel();
        if (next && !hasFlag(next.focus, false)) commitSel(next);
      }
    }
    if (!options.onSemanticClick) return;
    for (let el = elOf(t); el && el !== editable; el = el.parentElement) {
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
    if (ev.defaultPrevented || isForeignEv(ev) || !ev.clipboardData) return;
    const data = ev.clipboardData;
    if (plainPaste) {
      plainPaste = false;
      TF.markPlainTextPaste(data);
    }
    // native-override: sanitize and insert clipboard content through the model paste pipeline
    ev.preventDefault();
    if (readOnly) return;
    const raw = activeSel();
    const sel = OPS.expandAtomicSelection(editor, root, slotView, raw);
    const f = feats();
    if (f.writeClipboardSelection && sel && sel !== raw) {
      commitSel(sel, undefined, 'input:atomic-expand');
    }
    const upload =
      !TF.isPlainTextPaste(data) &&
      data.files?.length &&
      f.getUploadSubmitFn?.(editor);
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
            return Boolean(sel && applyTextEdit(sel, txt, 'clipboard:paste'));
          })
    );
    options.onPasteResult?.({ diagnostics: [], inserted });
    syncSelectionToDOM();
  };

  const onCopyCut = (ev: ClipboardEvent) => {
    const data = ev.clipboardData;
    const cur = editor.state.selection;
    const raw = activeSel();
    const nodeSel = cur?.kind === 'node' && cur.paths.length ? cur : null;
    if (
      !data ||
      ev.defaultPrevented ||
      isForeignEv(ev) ||
      (!nodeSel && (!raw || IH.isCollapsedSelection(raw)))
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
      ? raw
      : OPS.expandAtomicSelection(editor, root, slotView, raw);
    const writeCb = feats().writeClipboardSelection;
    if (writeCb) {
      const filtered =
        nodeSel && kept && kept.length !== nodeSel.paths.length
          ? { ...nodeSel, paths: kept }
          : null;
      const nextSel = filtered ?? (sel && sel !== raw ? sel : null);
      if (nextSel) commitSel(nextSel, undefined, 'input:clipboard-scope');
      writeCb(editor, data);
      if (filtered && nodeSel && ev.type !== 'cut') {
        commitSel(nodeSel, undefined, 'input:clipboard-scope');
      }
    } else {
      const text = kept
        ? kept.map((p) => collectNodeText(nodeAt(p))).join('\n')
        : sel
          ? OPS.plainTextForRange(
              editor,
              root,
              ...IH.orderedSelectionPoints(sel)
            )
          : '';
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

  const eventHandlers: Record<string, (ev: Event) => void> = {
    beforeinput: onBeforeInput as EventListener,
    blur: () => {
      ptrState = 0;
      clearArmed();
      ctrlHeld = false;
      flushAndroidDel(false);
      clearPtr();
      SW.restoreUnlockedInlineVoids(editable);
      if (!composing) clearNodeIme();
    },
    click: onClick as EventListener,
    compositionend: (ev) => {
      if (composing) {
        const raw = (ev as CompositionEvent).data;
        const data =
          raw === ''
            ? (composing.beforeInputData ?? '')
            : (raw ?? composing.data);
        finishComposition(data);
      } else if (rejectedComp || editor.state.selection?.kind === 'node') {
        rejectedComp = false;
        repairRejected(true);
      }
    },
    compositionstart: onCompositionStart,
    compositionupdate: (ev) => {
      if (composing) composing.data = (ev as CompositionEvent).data ?? '';
    },
    copy: onCopyCut as EventListener,
    cut: onCopyCut as EventListener,
    dragend: () => {
      dragFrom = null;
    },
    dragover: (ev) => {
      const de = ev as DragEvent;
      if (
        dragFrom !== null ||
        (!readOnly &&
          !isForeignEv(de) &&
          de.dataTransfer?.types.includes('Files') &&
          feats().getUploadSubmitFn?.(editor))
      ) {
        // native-override: accept internal block drag or uploadable file drop over the editable
        de.preventDefault();
      }
    },
    dragstart: (ev) => {
      const de = ev as DragEvent;
      if (dragAnchor && !de.defaultPrevented) {
        // native-override: suppress native text drag while pointer drag-selecting across blocks
        de.preventDefault();
      } else if (
        options.dragRuntime ||
        C.facet(editor, C.slotFacet).has('dragRuntime')
      ) {
        options.dragSession?.handleDragStart(de);
      } else if (!readOnly) dragFrom = evBlockIdx(de) ?? null;
    },
    drop: (ev) => {
      const de = ev as DragEvent;
      const from = dragFrom;
      dragFrom = null;
      if (readOnly || de.defaultPrevented || isForeignEv(de)) return;
      if (
        de.dataTransfer?.files?.length &&
        feats().handleDroppedFilesUpload?.(
          getTransferCtx(),
          de,
          de,
          de,
          de.dataTransfer.files
        )
      ) {
        return;
      }
      const to = evBlockIdx(de);
      if (from !== null && to !== undefined && from !== to) {
        // native-override: reorder dragged block in the document model instead of mutating DOM
        de.preventDefault();
        editor.tx(
          (tx) => tx.moveNode([from], [from < to ? to - 1 : to], root),
          { origin: 'input:drop' }
        );
      }
    },
    focus: () => {
      observer.noteFocus();
      const ps = ptrState;
      const extDown =
        Boolean(transfer?.isPointerPressed()) ||
        Boolean(peer?.isPointerPressed());
      ptrState = 0;
      if (ps === 3) {
        if (readSel()) importSelection();
      } else if (!extDown && ps !== 1) {
        const shown = readSel();
        if (shown && !IH.isCollapsedSelection(shown)) importSelection();
        else syncSelectionToDOM(undefined, true, peer?.parkedText() ?? null);
      }
    },
    input: (ev) => {
      const ie = ev as InputEvent;
      if (isForeignEv(ie)) return;
      if (composing) {
        if (
          !ie.isComposing &&
          (ie.inputType === 'insertText' ||
            ie.inputType === 'insertFromComposition')
        ) {
          finishComposition(ie.data ?? composing.data);
          return;
        }
        const dom =
          editor.state.selection?.kind !== 'node' ? getDomSel() : null;
        const tn = dom?.isCollapsed && composing.data ? dom.anchorNode : null;
        if (dom && tn?.nodeType === 3 && inEditable(tn)) {
          const val = tn.nodeValue ?? '';
          const i =
            Math.max(
              0,
              (composing.startPoint?.offset ?? 0) -
                (getDeco()?.slice(tn)?.[0] ?? 0)
            ) + Number(val.startsWith('\uFEFF'));
          const end = i + composing.data.length;
          if (dom.anchorOffset !== end && val.startsWith(composing.data, i)) {
            SW.writeDOMSelectionPoints(dom, tn, end, tn, end, {
              collapseWhenEqual: true,
            });
          }
        }
        return;
      }
      if (rejectedComp || editor.state.selection?.kind === 'node') {
        repairRejected(false);
        return;
      }
      if (
        ie.inputType === 'insertFromComposition' &&
        Date.now() - compEndedAt < 50
      ) {
        observer.takeMutations();
        return;
      }
      if (runUncancelable()) return;
      const it = ie.inputType || 'insertText';
      flushMutations(observer.takeMutations(), {
        focusNode: getDomSel()?.focusNode ?? null,
        origin:
          it === 'insertReplacementText'
            ? 'dom:autocorrect'
            : it.startsWith('delete')
              ? `input:${it}`
              : 'input:insertText',
        userInitiated: true,
      });
    },
    keydown: onKeyDown as EventListener,
    keyup: (ev) => {
      const ke = ev as KeyboardEvent;
      const k = editor.state.selection?.kind;
      const arr = isString(ke.key) && ke.key.startsWith('Arrow');
      if (k === 'grid' || (k === 'node' && arr)) syncSelectionToDOM();
      else if (ke.shiftKey && arr) importSelection();
      const redo =
        plat.android && !composing && !readOnly
          ? historyKey(ke, Boolean(ctrlHeld || pendingAndroidDelete))
          : undefined;
      if (ke.key === 'Control') ctrlHeld = false;
      if (redo !== undefined) {
        flushAndroidDel(false);
        runHistory(redo);
      } else if (ke.key === 'Backspace') {
        flushAndroidDel(true);
      }
    },
    mousedown: (ev) => {
      const me = ev as MouseEvent;
      if (triplePt) clearPtr();
      if (me.defaultPrevented || composing) return;
      const f = feats();
      if (!f.mountPointer) peer?.onMouseDown();
      f.handleCodeBlockPointerDown?.(getTransferCtx(), me, me);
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
          clearPtr();
          triplePt = pt;
          docMoveOff = dispatcher.on('mouseup', (e) =>
            onTripleClickUp(e as MouseEvent)
          );
        }
      }
    },
    paste: onPaste as EventListener,
    pointerdown: onPointerDown as EventListener,
  };
  const managedEvents = Object.keys(eventHandlers);

  const dispatch = (ev: Event): boolean => {
    if (destroyed) return false;
    const th = transferEvs?.get(ev.type);
    if (th) {
      for (const fn of th) fn(ev);
      return true;
    }
    const fn = eventHandlers[ev.type];
    if (!fn) return false;
    fn(ev);
    return true;
  };

  const handleEvent = (ev: Event): boolean => {
    if (destroyed) return false;
    if (ev.target !== editable) {
      if (IH.isInsideNestedEditorRoot(editable, ev.target)) return false;
      const isKey = ev.type === 'keydown';
      if (isKey || ev.type.startsWith('composition')) {
        const el = elOf(ev.target);
        const foreign = foreignSurfaces.contains(ev.target);
        const src = el === doc.activeElement ? getActiveElement(doc) : el;
        if (
          (foreign && foreign.kind !== 'foreign-widget') ||
          src?.closest('input,textarea,select') ||
          ((foreign ||
            src?.closest('button') ||
            (isKey && el && isInsideNonEditableDescendant(editable, el))) &&
            (!isKey ||
              historyKey(ev as KeyboardEvent) === undefined ||
              (src as HTMLElement | null)?.isContentEditable))
        ) {
          return false;
        }
      }
    }
    return dispatch(ev);
  };
  const evListener: EventListenerObject = { handleEvent };
  const getCapListener = () =>
    (capListener ??= {
      handleEvent: (ev) => {
        if (!destroyed) {
          for (const fn of transferEvs?.get(`+${ev.type}`) ?? []) fn(ev);
        }
      },
    });
  const bindManaged = (on: boolean) => {
    if (bound === on) return;
    for (const ev of managedEvents) listen(editable, ev, evListener, on);
    bound = on;
  };

  const syncStages = () => {
    const s1 = options.stages;
    if (s1?.length || feats().stages.length) {
      if (!stages) {
        bindManaged(false);
        const run: EventListener = (ev) => dispatch(ev);
        stages = bindEditorStages(
          editor,
          editable,
          () => managedEvents.map((ev): Listener => [editable, ev, run]),
          foreignSurfaces,
          s1 ?? []
        );
      } else stages.update(s1 ?? []);
      return;
    }
    stages?.destroy();
    stages = null;
    if (!destroyed) bindManaged(true);
  };

  const syncPtrCap = () => {
    const need = Boolean(feats().mountPointer);
    if (need === ptrCapBound) return;
    listen(editable, 'pointerdown', getCapListener(), need, true);
    ptrCapBound = need;
  };

  const unmountTransfer = () => {
    for (const off of transferOffs) off();
    transferOffs = [];
    transferEvs = null;
    transfer?.destroy();
    transfer = null;
  };

  const mountTransfer = () => {
    unmountTransfer();
    const mountCb = feats().mountClipboard;
    if (!mountCb) return;
    transfer = mountCb(getTransferCtx());
    for (const [target, event, fn, cap] of transfer.listeners) {
      if (target === editable) {
        getOrInit(
          (transferEvs ??= new Map()),
          cap ? `+${event}` : event,
          () => []
        ).push(fn);
        if (cap && event !== 'pointerdown') {
          const cl = getCapListener();
          listen(editable, event, cl, true, true);
          transferOffs.push(() => listen(editable, event, cl, false, true));
        } else if (!cap && !(event in eventHandlers)) {
          listen(editable, event, evListener, true);
          transferOffs.push(() => listen(editable, event, evListener, false));
        }
      } else if (target === doc && !cap) {
        transferOffs.push(dispatcher.on(event, fn));
      } else {
        listen(target, event, fn, true, Boolean(cap));
        transferOffs.push(() => listen(target, event, fn, false, Boolean(cap)));
      }
    }
  };

  const wake = () => {
    if (destroyed) return;
    kbdWatch ??= watchKeyboard(editable, options.scrollContainer);
    dispatcher.wp();
  };

  const handle: DispatcherTarget & InputControllerHandle = {
    _doc(ev) {
      if (ev.type === 'keydown') {
        ptrState = 0;
        if (
          readOnly &&
          (ev.target === doc || isIdleEl(ev.target, doc)) &&
          readSel()
        ) {
          onKeyDown(ev as KeyboardEvent);
        }
        return;
      }
      importSelection(ev);
    },
    _ptr(ev, hit) {
      const t = getComposedEventTarget(ev);
      const inside = hit && isNode(t) && inEditable(t);
      const touch = (ev as PointerEvent).pointerType === 'touch';
      if (ev.type === 'pointerdown') {
        clearArmed();
        ptrState = inside ? (touch ? 2 : 1) : 0;
        if (inside) {
          pinnedCaret = null;
          if (touch) revealKbd();
        }
        return;
      }
      if (ev.type === 'pointercancel') {
        ptrState = 0;
        clearPtr();
        SW.restoreUnlockedInlineVoids(editable);
        return;
      }
      const wasTouch = ptrState === 2;
      ptrState = wasTouch && inside ? 3 : 0;
      if (dragAnchor) clearPtr();
      if (
        inside &&
        ev.isTrusted &&
        !ev.defaultPrevented &&
        !isProjected() &&
        !feats().mountPointer &&
        editor.state.selection?.kind !== 'node'
      ) {
        importSelection();
        const s = textSel();
        if (
          s &&
          isVoid(s) &&
          hasFlag(s.focus, false) &&
          !elOf(t)?.closest?.('[data-editor-void]')
        ) {
          const after = adjPt(s.focus, true);
          if (after?.path[0] === s.focus.path[0]) {
            commitSel(mkRange(after), true);
          }
        }
      }
    },
    afterCommit(commit, track, structureChanged, isLocal, focusedNow) {
      if (commit.kitChanged) {
        syncStages();
        syncPtrCap();
        mountTransfer();
      }
      if (composing) {
        for (const step of commit.steps) {
          if (step.kind !== 'setSelection') composing.intervening.push(step);
          if (composing.expandedSel) {
            const a = mapPoint(composing.expandedSel.anchor, step, root);
            const f = mapPoint(composing.expandedSel.focus, step, root);
            composing.expandedSel =
              a && f && IH.comparePoints(a, f) !== 0 ? mkRange(a, f) : null;
          }
          if (composing.startPoint) {
            composing.startPoint = mapPoint(composing.startPoint, step, root);
          }
          if (composing.startPoint) {
            composing.parentPath = tbPath(composing.startPoint.path);
          } else if (composing.parentPath) {
            composing.parentPath = mapPath(composing.parentPath, step, root);
          }
        }
        const target = composing.parentPath
          ? (composing.parentPath[0] ?? -1)
          : -1;
        composing.blockIndex = target;
        deferredComp.delete(target);
        const stale = deferredComp.size ? [...deferredComp] : null;
        deferredComp.clear();
        if (target < 0) slotView.clearPins?.('composition');
        else if (!slotView.isPinned?.(target, 'composition')) {
          slotView.clearPins?.('composition');
          slotView.pinBlock?.(target, 'composition');
        }
        if (stale) for (const i of stale) repairBlock(i);
      }
      const origin = commit.meta.origin ?? '';
      if (origin !== 'dom:selection') pinCaret(textSel());
      const baseSync =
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
      if (peer) {
        domSyncedInTx = true;
        return peer.afterCommit(
          commit,
          track,
          structureChanged,
          baseSync,
          nativeNoSync,
          focusedNow
        );
      }
      if (!baseSync) return false;
      domSyncedInTx = true;
      if (!nativeNoSync) syncSelectionToDOM(undefined, false);
      return true;
    },
    beforeCommit() {
      peer?.beforeCommit();
      return { node: activeTextNode, structural: false, written: false };
    },
    deferComp(i) {
      if (composing) deferredComp.add(i);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stages?.destroy();
      stages = null;
      bindManaged(false);
      if (ptrCapBound && capListener) {
        listen(editable, 'pointerdown', capListener, false, true);
        ptrCapBound = false;
      }
      clearPtr();
      unmountTransfer();
      resetTransient();
      kbdWatch?.destroy();
      kbdWatch = null;
      if (iosWin) listen(iosWin, 'blur', onWinBlur, false);
      observer.disconnect();
      dispatcher.del(handle);
      peer?.destroy();
      peer = null;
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
      const fns = transferEvs?.get('focusin');
      if (fns) {
        const ev = new (doc.defaultView?.Event ?? Event)('focusin');
        for (const fn of fns) fn(ev);
      }
      revealKbd();
      if (!isPtrDown() && peer?.claim(false)) {
        syncSelectionToDOM(undefined, true);
      }
    },
    onSessionSwapped() {
      resetTransient();
      transfer?.onSessionSwapped();
    },
    settleInput() {
      if (destroyed || composing) return;
      if (runUncancelable()) return;
      const recs = observer.takeMutations();
      if (recs.length) {
        flushMutations(recs, {
          focusNode: getDomSel()?.focusNode ?? null,
          userInitiated: true,
        });
      }
    },
    syncSelectionToDOM,
    syncView: (f) => (peer ? peer.sync(f) : (syncSelectionToDOM(), true)),
    updateHandlers(patch) {
      options = { ...options, ...patch };
      if ('stages' in patch) syncStages();
    },
    updateReadOnly(next) {
      readOnly = next;
      if (next) resetTransient();
    },
    wake,
  };

  // iOS WebKit blurs window on keyboard dismiss while keeping activeElement on the editable.
  const iosWin = plat.mobile && !plat.android ? doc.defaultView : null;
  const onWinBlur = () => {
    if (!destroyed && isFocused()) editable.blur();
  };
  if (iosWin) listen(iosWin, 'blur', onWinBlur, true);
  dispatcher.add(handle, Boolean(peer));
  syncStages();
  syncPtrCap();
  mountTransfer();
  return handle;
}
