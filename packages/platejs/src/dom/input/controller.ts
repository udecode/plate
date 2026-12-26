import {
  blockAt,
  type Commit,
  type Editor,
  isTextNode,
  nodeGet,
  pathEquals,
  type Point,
  type TextSelection,
  type Transaction,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import { isIdleEl } from '../dom-tree';
import { isEditableActiveTarget } from '../editing-host';
import { createCompositionLease, mapCompositionCommit } from '../ime-runtime';
import {
  comparePoints,
  findEnclosingBlockEl,
  isCollapsedSelection,
  isInsideNestedEditorRoot,
  nodeFocusTarget,
} from '../input-helpers';
import { createDOMObserver, type DOMObserver } from '../observer';
import { getActiveElement, isIOSBrowser } from '../platform';
import { toDOMPoint } from '../reconciler';
import {
  forgetDOMSelectionRecordWithin,
  getSelectionForEditable,
  getTreeForEditable,
  isVirtualHideSuppressed,
  readDOMSelectionRange,
  restoreUnlockedInlineVoids,
} from '../selection-writes';
import { bindEditorStages, type Listener } from '../stages';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
} from '../types';
import { watchKeyboard } from './android';
import { handleBeforeInput, handleInput } from './beforeinput';
import { handleCopy, handlePaste } from './clipboard-fallback';
import {
  afterCommitComp,
  finishComp,
  finishRejected,
  onCompUpdate,
  parkNodeIme,
  resetAll,
  startComposition,
} from './composition';
import * as C from './core.internal';
import type { ControllerOptions, InputCore } from './core.internal';
import { runEdit } from './edit-ops';
import { handleDocKeyDown, handleKeyDown, handleKeyUp } from './keydown';
import {
  eraseModelRange,
  findAdjacentPoint,
  parentOf,
  resolveTextBlockPath,
} from './model-edit';
import { createPointerListeners } from './pointer-handlers';
import { fromDOMPoint } from './points';
import type { TransferMount } from './transfer';

export { fromDOMPoint };

/** Lifecycle and selection-sync handle returned by attachInputController. */
export interface InputControllerHandle {
  readonly afterCommit: (
    commit: Commit,
    track: DOMSyncTrack,
    structureChanged: boolean,
    isLocal: boolean,
    focused: boolean
  ) => boolean;
  readonly beforeCommit: () => DOMSyncTrack;
  readonly deferComp: (blockIndex: number) => void;
  readonly destroy: () => void;
  readonly isComposing: () => boolean;
  readonly observer: DOMObserver;
  readonly onFocusIn: () => void;
  readonly onSessionSwapped: () => void;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean | 'repaint',
    overrideSel?: TextSelection | null
  ) => void;
  readonly syncView: (focused: boolean) => boolean;
  readonly updateHandlers: (patch: Partial<MountOptions>) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
}

/** Connect browser input to the currently mounted model and selection. */
export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: ControllerOptions
): InputControllerHandle {
  const root = normalizeRoot(options.root ?? editor?.state.root);
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const ua = win?.navigator.userAgent ?? '';
  const android = /Android/i.test(ua);
  const observer = createDOMObserver();
  observer.connect(editable);

  const c: InputCore = {
    adj: (p, fwd) => findAdjacentPoint(editor, root, p, fwd),
    android,
    at: (p) => nodeGet(editor, p, root),
    blk: (i) => blockAt(editor, i, root),
    bp: (p, tx) => resolveTextBlockPath(editor, root, p, tx),
    cBuf: '',
    cData: '',
    cDef: new Set(),
    cEnd: 0,
    ctx: undefined as unknown as InputCore['ctx'],
    doc,
    drag: undefined as unknown as InputCore['drag'],
    ed: editor,
    el: editable,
    fs: foreignSurfaces,
    imeHid: [],
    imp: undefined as unknown as InputCore['imp'],
    kb: watchKeyboard(editable, options.scrollContainer),
    lease: createCompositionLease(),
    mobile: android || isIOSBrowser(doc),
    obs: observer,
    opt: { ...options },
    pFoc: 0,
    r: root,
    rng: (anchor, focus = anchor) => ({
      anchor,
      focus,
      kind: 'text',
      ...(root ? { root } : {}),
    }),
    ro: options.readOnly === true,
    safari: /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua),
    sv: slotView,
    sync: undefined as unknown as InputCore['sync'],
    win,
  };

  const pinEdge = (sel: TextSelection | null) => {
    c.pin =
      sel && !C.isPtrPressed(c) && isCollapsedSelection(sel) ? sel.focus : null;
  };
  const isInlinePeer = (p: Point, other: Point): boolean => {
    const leaf = c.at(p.path);
    if (!isTextNode(leaf)) return false;
    const bp = c.bp(p.path);
    const pIn = C.inlineAt(c, p);
    for (const fwd of [false, true]) {
      if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
      const adj = c.adj(p, fwd);
      if (
        adj &&
        !comparePoints(adj, other) &&
        pathEquals(c.bp(adj.path), bp) &&
        !pathEquals(parentOf(adj.path), parentOf(p.path)) &&
        (pIn || C.inlineAt(c, adj))
      ) {
        return true;
      }
    }
    return false;
  };

  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (c.dead || c.lease.active || C.projectedSel(c)) return;
    const current = override ?? editor.state.selection;
    if (c.cRej) {
      if (
        current?.kind === 'node' ||
        (c.cRejVoid && C.isVoidCaret(c, current))
      ) {
        return;
      }
      finishRejected(c);
    }
    if (current?.kind === 'node' || current?.kind === 'grid') {
      c.sSel = null;
      if (!C.inRoot(c, current)) return;
      const focus =
        current.kind === 'node'
          ? nodeFocusTarget(editable, c.opt.nodeSelectionFocus)
          : null;
      const active = getActiveElement(doc);
      if (
        focus?.isConnected &&
        focus !== active &&
        !C.isPtrPressed(c) &&
        isIdleEl(active, doc)
      ) {
        focus.focus({ preventScroll: true });
      }
      if (
        current.kind === 'node' &&
        C.canReplaceNode(c, current) &&
        C.isFocused(c) &&
        !C.isPtrPressed(c)
      ) {
        parkNodeIme(c);
      } else C.clearEditableSel(c);
      return;
    }
    C.clearNodeIme(c);
    const sel = override ?? C.selection(c);
    if (!sel || (!force && !c.ro && !C.isFocused(c))) return;
    const a = C.toDom(c, sel.anchor);
    const b = isCollapsedSelection(sel) ? a : C.toDom(c, sel.focus);
    if (!a || !b) return;
    if (
      C.writeDomSel(c, a[0], a[1], b[0], b[1], {
        assoc: sel.focus.assoc,
        backward: comparePoints(sel.anchor, sel.focus) > 0,
        force,
      })
    ) {
      c.anc = a[0];
    }
    c.sSel = sel;
    pinEdge(sel);
  };
  c.sync = sync;

  c.peers = options.peerViews?.createController({
    editable,
    editor,
    isExternalPointerPressed: () =>
      c.pFoc === 1 || Boolean(c.tr?.isPointerPressed()),
    readSelection: () => C.readSelection(c),
    selection: () => C.selection(c),
    sync,
  });

  const canImport = (active = getActiveElement(doc), liveDom = C.domSel(c)) =>
    !C.isForeign(c, active) &&
    (isIdleEl(active, doc) ||
      isEditableActiveTarget(editable, active, foreignSurfaces) ||
      !liveDom?.isCollapsed) &&
    !C.projectedSel(c) &&
    !isVirtualHideSuppressed(editable);

  const importSelection = (force?: boolean | Event) => {
    if (c.wSel || c.lease.active || c.cRej || c.dead) return;
    const active = getActiveElement(doc);
    const liveDom = C.domSel(c);
    restoreUnlockedInlineVoids(
      editable,
      liveDom?.isCollapsed ? null : liveDom?.anchorNode,
      liveDom?.isCollapsed ? null : liveDom?.focusNode
    );
    if (!canImport(active, liveDom)) return;
    c.peers?.observeSelection();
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
      sync(undefined, true);
      return;
    }
    const prev = C.selection(c);
    const selChanged = observer.readSelection(pts);
    if (force !== true && prev && prev === c.sSel && pts && !selChanged) return;
    const next = C.readSelection(c, pts);
    if (
      !c.ro &&
      isIdleEl(active, doc) &&
      editor.lastCommit()?.docChanged &&
      !C.isPtrPressed(c) &&
      prev &&
      !isCollapsedSelection(prev) &&
      next &&
      isCollapsedSelection(next)
    ) {
      return;
    }
    if (
      !next &&
      c.ro &&
      prev &&
      !isCollapsedSelection(prev) &&
      !liveDom?.rangeCount &&
      !c.peers?.hasPeers()
    ) {
      C.commitSel(c, null);
    }
    const kind = editor.state.selection?.kind;
    if (
      (kind === 'grid' || kind === 'node') &&
      !C.isPtrPressed(c) &&
      (typeof force !== 'object' || force.isTrusted) &&
      next &&
      isCollapsedSelection(next)
    ) {
      sync();
    }
    if (!next || kind === 'node' || kind === 'grid') return;
    if (
      c.pin &&
      !C.isPtrPressed(c) &&
      prev &&
      isCollapsedSelection(prev) &&
      !comparePoints(prev.focus, c.pin) &&
      isCollapsedSelection(next) &&
      isInlinePeer(prev.focus, next.focus)
    ) {
      return;
    }
    const applyNext = () => {
      if (
        !prev ||
        comparePoints(prev.anchor, next.anchor) ||
        comparePoints(prev.focus, next.focus)
      ) {
        C.commitSel(c, next);
      }
      c.sSel = C.selection(c);
    };
    if (c.peers) c.peers.importSelection(next, applyNext);
    else applyNext();
  };
  c.imp = importSelection;

  const untrack = editor.subscribe((commit) => {
    c.cPend = mapCompositionCommit(
      c.lease,
      c.cPend ?? null,
      commit,
      root,
      c.rng
    );
  });

  c.ctx = {
    commitCollapsedSelection: (tx: Transaction, pt) => C.setCaret(c, tx, pt),
    compLease: c.lease,
    deleteSelectionInTx: (
      tx: Transaction,
      sel: TextSelection,
      mode: 'delete' | 'replace' = 'delete'
    ) => eraseModelRange(editor, root, tx, sel, mode, C.eraseEnvOf(c)),
    edit: (s: TextSelection, t: string, o: string, p?: boolean) =>
      runEdit(c, s, t, o, p),
    editable,
    editor,
    findEnclosingBlockEl,
    foreignSurfaces,
    getActiveSelection: () => C.activeSel(c),
    getSelectionClaims: () => c.peers?.claims ?? null,
    getSelectionForEditable,
    get getUploadSubmitFn() {
      return C.feats(c).getUploadSubmitFn;
    },
    inEditable: (n) => C.inEditable(c, n),
    isCollapsedSelection,
    isDestroyed: () => Boolean(c.dead),
    isForeign: (t) => C.isForeign(c, t),
    isInsideNestedEditorRoot,
    isReadOnly: () => c.ro,
    isSchemaInline: (type: string) => editor.state.schema.isInline(type),
    onSelectionChange: importSelection,
    options: c.opt,
    range: c.rng,
    readDOMSelectionRange,
    readNode: c.at,
    root,
    runInputRules: (pt, tr, tx) => C.applyRules(c, pt, tr, tx),
    setCachedDomSel: (node: Node | null) => {
      c.anc = node;
    },
    slotView,
    syncSelectionToDOM: sync,
    takePlainPasteShortcut: () => {
      const active = Boolean(c.pPaste);
      c.pPaste = false;
      return active;
    },
    toDOMPoint,
  } satisfies TransferMount & Record<string, unknown>;

  const edOn: ReadonlyArray<
    readonly [string, (core: InputCore, e: Event) => void]
  > = [
    ['beforeinput', handleBeforeInput],
    ['compositionend', finishComp],
    ['compositionstart', startComposition],
    ['compositionupdate', onCompUpdate],
    ['copy', handleCopy],
    ['cut', handleCopy],
    ['input', handleInput],
    ['keyup', handleKeyUp],
    ['paste', handlePaste],
  ];
  const native: Listener[] = [
    ...edOn.map(([ev, fn]): Listener => [editable, ev, (e) => fn(c, e)]),
    [editable, 'keydown', (ev) => handleKeyDown(c, ev, canImport)],
    [doc, 'selectionchange', importSelection],
    [doc, 'keydown', (ev) => handleDocKeyDown(c, ev, canImport)],
    ...createPointerListeners(c),
  ];

  const stages = bindEditorStages(
    editor,
    editable,
    () => {
      c.tr?.destroy();
      c.tr = C.feats(c).mountClipboard?.(c.ctx);
      if (!c.tr) return native;
      const { listeners } = c.tr;
      return [
        ...listeners,
        ...native.filter(
          ([t, e]) =>
            !listeners.some(([lt, le, , cap]) => !cap && lt === t && le === e)
        ),
      ];
    },
    foreignSurfaces,
    options.stages
  );

  return {
    afterCommit(commit, track, structureChanged, isLocal, focused) {
      afterCommitComp(c);
      const origin = commit.meta.origin ?? '';
      if (origin !== 'dom:selection') pinEdge(C.selection(c));
      const baseShouldSync =
        (commit.selectionChanged || structureChanged) &&
        origin !== 'dom:selection' &&
        origin !== 'footnote:focus-definition' &&
        (isLocal || structureChanged || !isVirtualHideSuppressed(editable));
      const nativeNoSync =
        Boolean(c.commNat) &&
        !commit.sessionSwapped &&
        !commit.kitChanged &&
        commit.docChanged &&
        commit.steps.length > 0 &&
        commit.steps.every(
          (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
        ) &&
        !track.written &&
        !track.structural;
      if (c.peers) {
        return c.peers.afterCommit(
          commit,
          track,
          structureChanged,
          baseShouldSync,
          nativeNoSync,
          focused
        );
      }
      if (!baseShouldSync) return false;
      if (!nativeNoSync) sync(track, false);
      return true;
    },
    beforeCommit() {
      c.nIns = null;
      c.nDel = undefined;
      c.peers?.beforeCommit();
      return { node: c.anc ?? null, structural: false, written: false };
    },
    deferComp: (i) => {
      if (c.lease.active) c.cDef.add(i);
    },
    destroy() {
      c.dead = true;
      c.drag.clear();
      observer.disconnect();
      c.kb?.destroy();
      stages.destroy();
      untrack();
      c.tr?.destroy();
      c.peers?.destroy();
      resetAll(c);
      forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
    },
    isComposing: () => c.lease.active,
    observer,
    onFocusIn() {
      if (!C.isPtrPressed(c) && c.peers?.claim(false)) sync(undefined, true);
    },
    onSessionSwapped() {
      resetAll(c);
      c.tr?.onSessionSwapped();
    },
    syncSelectionToDOM: sync,
    syncView: (focused) => (c.peers ? c.peers.sync(focused) : (sync(), true)),
    updateHandlers(patch) {
      Object.assign(c.opt, patch);
      if ('stages' in patch) stages.update(patch.stages);
    },
    updateReadOnly(next) {
      c.ro = next;
      if (next) {
        c.cancelRep?.();
        c.cancelRep = undefined;
        resetAll(c);
      }
    },
  };
}
