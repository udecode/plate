import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type PluginInputRule,
  type Point,
  type Selection as EditorSelection,
  textDeleteAt,
  textInsertAt,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
import type { Command } from '../core/command';
import { EDITOR_INTERNALS, unwrapParentEditor } from '../core/commit-pipeline';
import { FACET_RUNNER } from '../core/facet';
import type { InputRuleRunner } from '../core/input-rule-runner';
import { getFacetByName, getFacetEntryByName } from '../core/plugin-core';
import { getOrInit, isObj, isString } from '../core/plugin-utils';
import { HOOK_BEFORE_COMMIT } from '../core/ports';
import { normalizeRoot } from '../core/step-validate';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import {
  extractLeafMarks as rawLeafMarks,
  optRoot,
  parentAndIndex,
} from '../core/tx-utils';
import { isComposingKeyEvent } from './composing-key';
import {
  domBlockAt as blockAt,
  domBlockCount as blockCount,
  domChildren as childrenGet,
  domNodeAt as nodeGet,
} from './doc-read';
import {
  elOf,
  getAttr,
  hasAttr,
  isIdleEl,
  isNode,
  isTextDOM,
} from './dom-tree';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import {
  isEditableActiveTarget,
  isInsideNonEditableDescendant,
  isOwnedBlockVoidContentNode,
} from './editing-host';
import {
  type DispatcherTarget,
  getDocumentHostDispatcher,
  type HostDispatcher,
  listen,
} from './host/dispatcher';
import { isAltGraphEvent } from './hotkey-match.internal';
import {
  type CompositionLeaseState,
  createCompositionLease,
  DEFER_COMPOSITION_MERGE_TAG,
  mapCompositionCommit,
  setCompositionLease,
  syncCompositionPin,
} from './ime-runtime';
import {
  codePointStep,
  comparePoints,
  findEnclosingBlockEl,
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection as isCol,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  lineBounds,
  nextSiblingPath,
  orderedSelectionPoints,
  removeInlineAndMergeSiblings,
  selectionRoot,
  textBlockPath,
} from './input-helpers';
import { historyKey, replayHistory, type watchKeyboard } from './input/android';
import type { ExtendedHostOps, ExtendedInputHost } from './input/extended-host';
import { inputFeatures } from './input/features';
import { insertMarkedText } from './input/marks';
import { fromDOMPoint, getDeco } from './input/points';
import type { Transfer, TransferMount } from './input/transfer';
import {
  createDOMObserver,
  type DOMObserver,
  getComposedEventTarget as evTarget,
} from './observer';
import {
  getActiveElement,
  isIOSBrowser,
  usesAppleDOMHotkeys,
} from './platform';
import { posAtCoords } from './pointer';
import { toDOMPoint } from './reconciler';
import {
  clearDOMSelection,
  forgetDOMSelectionRecordWithin,
  getRecordedSelectionAssoc,
  getSelectionForEditable,
  getTreeForEditable,
  isVirtualHideSuppressed,
  readDOMSelectionRange,
  restoreUnlockedInlineVoids,
  writeDOMSelectionPoints,
} from './selection-writes';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
} from './types';

export type ControllerOptions = MountOptions &
  TransferMount['options'] & {
    readonly repairBlock: (index: number, block: Descendant) => void;
  };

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

interface Witness {
  readonly data: string;
  readonly exp: string;
  readonly sel: TextSelection;
  readonly tn: Text;
}

type EvFn = (h: InputHost, ev: Event) => void;

const COV = '[data-editor-dom-coverage-boundary]';
const SET_OR_NESTED_SEL =
  '[data-editor-content-root-key],[data-editor-root-structure="set"]';
const SEMANTIC_ATTRS = [
  'data-comment-id',
  'data-suggestion-id',
  'data-semantic-link',
] as const;
const PLAIN_RE = /^[\u0020-\u058F]+$/;
let lastUa = '';
let lastUaDoc: Document | null = null;
let lastUaFlags = 0;

const uaFlags = (doc: Document) => {
  const ua = doc.defaultView?.navigator?.userAgent ?? '';
  if (ua === lastUa && doc === lastUaDoc) return lastUaFlags;
  const and = /Android/i.test(ua);
  lastUa = ua;
  lastUaDoc = doc;
  return (lastUaFlags =
    (and ? 4 : 0) |
    (and || isIOSBrowser(doc) ? 8 : 0) |
    (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua) ? 16 : 0));
};

const prevent = (ev: Event) => {
  // native-override: model owns non-witness edits, structural deletes, and prevented gestures
  ev.preventDefault();
};
const dp = (ev: Event) => ev.defaultPrevented;
const toggleMap = (
  el: HTMLElement,
  h: InputHost,
  map: Record<string, EvFn>,
  on: boolean
) => {
  for (const key of Object.keys(map)) listen(el, key, h, on);
};

// High-frequency host accessors shared across handlers
const uSel = (h: InputHost) => h.u.state.selection;
const sc = (h: InputHost) => h.u.state.schema;
const domSel = (h: InputHost) => getSelectionForEditable(h.e);
const feats = (h: InputHost) => inputFeatures(h.u);
const bel = (h: InputHost, i: number) => h.v.getBlockElement(i);
const at = (h: InputHost, p: Path) => nodeGet(h.u, p, h.r);
const blk = (h: InputHost, i: number) => blockAt(h.u, i, h.r);
const txNode = (h: InputHost, tx: Transaction, p: Path) =>
  getNodeAtDoc(tx.getValue(), p, h.r);
const dropAt = (h: InputHost, tx: Transaction, p: Path) => {
  const [par, idx] = parentAndIndex(p);
  tx.removeNodes(par, idx, 1, h.r);
};
const isRoNode = (h: InputHost, n: ElementNode) =>
  sc(h).getElementBehavior(n).readOnly;
const isNodeSel = (
  s: EditorSelection | null | undefined
): s is Extract<EditorSelection, { kind: 'node' }> => s?.kind === 'node';
const isObjSel = (s: EditorSelection | null | undefined) =>
  s?.kind === 'node' || s?.kind === 'grid';
const fromDom = (h: InputHost, n: Node | null, o: number) =>
  fromDOMPoint(h.e, (i) => blk(h, i), n, o);
const decoDel = (h: InputHost, s: TextSelection, fwd: boolean, word: boolean) =>
  getDeco()?.del(h.v.getBlockElement, (i) => blk(h, i), s, fwd, word);
const scrollVv = (h: InputHost) => {
  if (!h.kb && h.x) h.kb = h.x.watchKeyboard(h.e, h.o.scrollContainer);
  h.kb?.reveal();
};
const parentOf = (p: Path) => p.slice(0, -1);
const paraType = (h: InputHost) =>
  sc(h).element('p') && !sc(h).element('paragraph') ? 'p' : 'paragraph';
const makePara = (h: InputHost, text = '', id?: string): Descendant => ({
  ...(id ? { id } : {}),
  children: [{ text }],
  type: paraType(h),
});
const firstBlockLeaf = (
  n: Descendant | null | undefined,
  p: Path
): Point | null => (isElementNode(n) ? firstLeaf(n.children, p) : null);
const rng = (h: InputHost, anchor: Point, focus = anchor): TextSelection => ({
  anchor,
  focus,
  kind: 'text',
  ...optRoot(h.r),
});
const setPt = (h: InputHost, tx: Transaction, p: Point, f = p) =>
  tx.setSelection(rng(h, p, f));
const bp = (h: InputHost, p: Path, tx?: Transaction): Path =>
  textBlockPath(
    p,
    (path) => (tx ? txNode(h, tx, path) : at(h, path)),
    sc(h).isInline
  );
const adj = (h: InputHost, p: Point, fwd: boolean): Point | null => {
  const path = [...p.path];
  while (path.length) {
    path[path.length - 1] += fwd ? 1 : -1;
    const n = (path.at(-1) ?? 0) < 0 ? null : at(h, path);
    if (n) {
      return fwd
        ? isTextNode(n)
          ? { offset: 0, path }
          : firstLeaf(n.children, path)
        : findLastLeafPoint(n, path);
    }
    path.pop();
  }
  return null;
};
const isSetRoot = (h: InputHost) =>
  getAttr(h.e, 'data-editor-root-structure') === 'set';
const focused = (h: InputHost) => getActiveElement(h.d) === h.e;
const selOf = (h: InputHost): TextSelection | null => {
  const s = uSel(h);
  return s?.kind === 'text' && selectionRoot(s) === h.r ? s : null;
};
const activeSel = (h: InputHost) => selOf(h) ?? readSelection(h);
const toDom = (h: InputHost, p: Point) =>
  toDOMPoint(h.v, p, null, (i) => blk(h, i));
const repair = (h: InputHost, i: number) => {
  const b = blk(h, i);
  if (b) h.o.repairBlock(i, b);
};
const leafMarks = (n: Descendant | null | undefined) => {
  const m = isTextNode(n) ? rawLeafMarks(n) : null;
  return m && Object.keys(m).length ? m : null;
};
const hasAnc = (h: InputHost, p: Point, checkRo: boolean) => {
  for (let i = 1; i <= p.path.length; i += 1) {
    const n = at(h, p.path.slice(0, i));
    if (isElementNode(n) && (checkRo ? isRoNode(h, n) : sc(h).isVoid(n))) {
      return true;
    }
  }
  return false;
};
const locked = (h: InputHost, s: TextSelection) =>
  hasAnc(h, s.anchor, true) || (!isCol(s) && hasAnc(h, s.focus, true));
const voidCaret = (h: InputHost, s: EditorSelection | null | undefined) =>
  Boolean(s?.kind === 'text' && isCol(s) && hasAnc(h, s.focus, false));
const inlineAt = (h: InputHost, p: Point) => {
  const n = at(h, parentOf(p.path));
  return isElementNode(n) && sc(h).isInline(n);
};
const projectedSel = (h: InputHost) => {
  const e = h.u as {
    __externalTextHeldSelection?: boolean;
    __projectedViewSelection?: unknown;
  };
  return Boolean(
    e.__externalTextHeldSelection ||
    e.__projectedViewSelection ||
    (unwrapParentEditor(h.u) as { __projectedViewSelection?: unknown })
      .__projectedViewSelection
  );
};
const isForeign = (h: InputHost, target: EventTarget | null) => {
  if (h.s.contains(target)) return true;
  const m =
    target !== h.e
      ? elOf(target)?.closest?.('input,textarea,select,[data-foreign-surface]')
      : null;
  return Boolean(m && m !== h.e && h.e.contains(m));
};
const foreignEv = (h: InputHost, ev: Event) => isForeign(h, evTarget(ev));
const inEditable = (h: InputHost, node: Node | null) =>
  Boolean(
    node &&
    h.e.contains(node) &&
    !isInsideNestedEditorRoot(h.e, node) &&
    (!h.s.contains(node) || isOwnedBlockVoidContentNode(h.e, node, h.s))
  );
const targetPoints = (
  h: InputHost,
  ev: InputEvent
): readonly [Point, Point] | null => {
  try {
    const t = ev.getTargetRanges?.()[0];
    if (
      !t ||
      !inEditable(h, t.startContainer) ||
      !inEditable(h, t.endContainer)
    ) {
      return null;
    }
    const a = fromDom(h, t.startContainer, t.startOffset);
    const b = fromDom(h, t.endContainer, t.endOffset);
    return a && b ? [a, b] : null;
  } catch {
    return null;
  }
};
const expandAtomic = (h: InputHost, s: TextSelection | null) =>
  s && !isCol(s) ? (decoDel(h, s, true, false) ?? s) : s;
const ptrPressed = (h: InputHost) =>
  h.pf === 1 ||
  Boolean(h.tr?.isPointerPressed()) ||
  Boolean(h.p?.isPointerPressed());
const pinEdge = (h: InputHost, s: TextSelection | null) => {
  h.pn = s && !ptrPressed(h) && isCol(s) ? s.focus : null;
};
const clearKey = (h: InputHost) => {
  clearTimeout(h.tm);
  h.un = false;
  h.pd = undefined;
};
const clearNodeIme = (h: InputHost) => h.x?.clearNodeIme(h);
const clearEditableSel = (h: InputHost) => {
  clearNodeIme(h);
  const dom = domSel(h);
  if (dom?.anchorNode && inEditable(h, dom.anchorNode)) clearDOMSelection(dom);
};
const remInline = (h: InputHost, tx: Transaction, p: Path, fb: Point) => {
  const [par, idx] = parentAndIndex(p);
  setPt(
    h,
    tx,
    removeInlineAndMergeSiblings({ root: h.r }, tx, par, idx, fb, true)
  );
};

// Model editing helpers (internal to InputHost)
const isJoinable = (h: InputHost, p: Path, tx: Transaction): boolean => {
  const schema = sc(h);
  const n = txNode(h, tx, p);
  if (!isElementNode(n) || schema.isVoid(n) || schema.isObject(n)) return false;
  const spec = schema.element(n.type);
  return (
    !spec?.isolating &&
    !spec?.behavior?.isolating &&
    !isRoNode(h, n) &&
    n.children.every(
      (c) =>
        isTextNode(c) ||
        (isElementNode(c) && isInlineTypeName(c.type, schema.isInline))
    )
  );
};
const canJoin = (h: InputHost, a: Path, b: Path, tx: Transaction) =>
  a.length === b.length &&
  pathEquals(parentOf(a), parentOf(b)) &&
  isJoinable(h, a, tx) &&
  isJoinable(h, b, tx);

const joinBoundary = (
  h: InputHost,
  left: Point,
  right: Point,
  leaf: TextNode,
  fwd: boolean,
  origin: string
) => {
  const schema = sc(h);
  const lp = bp(h, left.path);
  const rp = bp(h, right.path);
  const tail = at(h, lp);
  const after = at(h, rp);
  const nested = lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0];
  if (!nested && !pathEquals(parentOf(lp), parentOf(rp))) return;
  const cell =
    nested &&
    isElementNode(tail) &&
    schema.element(tail.type)?.structure?.role === 'cell';
  const rl = !nested && fwd ? at(h, right.path) : null;
  const nl =
    isTextNode(rl) &&
    !right.offset &&
    isElementNode(tail) &&
    isElementNode(after) &&
    !schema.element(tail.type)?.isolating &&
    !schema.element(after.type)?.isolating
      ? rl.text.indexOf('\n')
      : -1;
  txSync(
    h,
    (tx) => {
      if (cell) {
        if (
          !fwd &&
          isElementNode(after) &&
          after.children.length === 1 &&
          !leaf.text
        ) {
          dropAt(h, tx, [rp[0]]);
        }
      } else if (nl >= 0 && isTextNode(rl)) {
        if (nl) textInsertAt(tx, left, rl.text.slice(0, nl), h.r);
        textDeleteAt(tx, { offset: 0, path: right.path }, nl + 1, h.r);
      } else if (nested) {
        if (!isJoinable(h, lp, tx) || !isJoinable(h, rp, tx)) return;
        const dest = nextSiblingPath(lp);
        tx.moveNode(rp, dest, h.r);
        tx.joinNodes(dest, h.r);
      } else if (canJoin(h, lp, rp, tx)) {
        tx.joinNodes(rp, h.r);
      } else return;
      setPt(h, tx, left);
    },
    origin,
    cell
  );
};

const getInputRules = (h: InputHost) => {
  const pl = h.u.state.plugins;
  const tok = getFacetEntryByName(pl, 'platejs:inputRule');
  const rules = tok ? (pl.getFacet(tok) as readonly PluginInputRule[]) : null;
  const runner = (
    tok as unknown as Record<symbol, InputRuleRunner | undefined>
  )?.[FACET_RUNNER];
  return rules?.length && runner ? ([rules, runner] as const) : null;
};

const applyInputRules = (
  h: InputHost,
  point: Point,
  trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
  text = ''
): boolean => {
  const ir = getInputRules(h);
  return ir ? ir[1].apply(h.u, ir[0], point, h.r, trigger, text) : false;
};

const splitBlockAt = (
  h: InputHost,
  tx: Transaction,
  pt: Point,
  resetSplit = true
): Point => {
  const target = bp(h, pt.path, tx);
  const before = resetSplit ? txNode(h, tx, target) : null;
  tx.splitNode(pt.path, pt.offset, undefined, h.r);
  for (let d = pt.path.length - 1; d > target.length; d -= 1) {
    tx.splitNode(pt.path.slice(0, d - 1), pt.path[d - 1] + 1, undefined, h.r);
  }
  const nextPath = nextSiblingPath(target);
  const nextBlock = txNode(h, tx, nextPath);
  const sr =
    isElementNode(before) && isElementNode(nextBlock)
      ? sc(h).element(before.type)?.splitReset
      : undefined;
  if (sr && isElementNode(nextBlock)) {
    const nextType = isString(sr) ? sr : paraType(h);
    if (nextBlock.type !== nextType) {
      const clear: Record<string, unknown> = { type: nextType };
      for (const k in nextBlock) {
        if (k !== 'type' && k !== 'children' && k !== 'id') {
          clear[k] = undefined;
        }
      }
      tx.setNodeProps(nextPath, clear, h.r);
    }
  }
  return (
    firstBlockLeaf(txNode(h, tx, nextPath), nextPath) ?? {
      offset: 0,
      path: [...nextPath, 0],
    }
  );
};

const insertParaAt = (h: InputHost, tx: Transaction, path: Path, text = '') => {
  const [par, idx] = parentAndIndex(path);
  tx.insertNodes(par, idx, [makePara(h, text)], h.r);
  setPt(h, tx, { offset: text.length, path: [...path, 0] });
};

const eraseRange = (
  h: InputHost,
  tx: Transaction,
  sel: TextSelection,
  mode: 'delete' | 'replace'
): Point => {
  if (h.x) return h.x.eraseRange(h, tx, sel, mode, EXT_OPS);
  const [a, b] = orderedSelectionPoints(sel);
  const read = (p: Path) => txNode(h, tx, p);
  const rem = (p: Path, i: number, n: number) => tx.removeNodes(p, i, n, h.r);
  const del = (p: Point, n: number) => textDeleteAt(tx, p, n, h.r);
  if (pathEquals(a.path, b.path)) {
    if (b.offset > a.offset) del(a, b.offset - a.offset);
    return a;
  }
  const start = read(a.path);
  if (!isTextNode(start)) return a;
  if (b.offset) del({ offset: 0, path: b.path }, b.offset);
  if (start.text.length > a.offset) del(a, start.text.length - a.offset);
  let common = 0;
  while (
    common < a.path.length &&
    common < b.path.length &&
    a.path[common] === b.path[common]
  ) {
    common += 1;
  }
  for (let i = b.path.length - 1; i > common; i -= 1) {
    if (b.path[i]) rem(b.path.slice(0, i), 0, b.path[i]);
  }
  for (let i = a.path.length - 1; i > common; i -= 1) {
    const p = a.path.slice(0, i);
    const n = read(p);
    const cnt = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
    if (cnt > 0) rem(p, a.path[i] + 1, cnt);
  }
  const gap = b.path[common] - a.path[common] - 1;
  if (gap > 0) rem(a.path.slice(0, common), a.path[common] + 1, gap);
  const left = bp(h, a.path, tx);
  const nextRight = nextSiblingPath(left);
  if (left.length === common + 1 && canJoin(h, left, nextRight, tx)) {
    tx.joinNodes(nextRight, h.r);
  }
  return a;
};

// Lazy DOM selection observer backed by createDOMObserver (zero mount allocation)
const getObs = (h: InputHost): DOMObserver => {
  if (!h.ob) {
    const ob = createDOMObserver();
    if (!(h.z & 1)) ob.connect(h.e);
    h.ob = ob;
  }
  return h.ob;
};
const writeDomSel = (
  h: InputHost,
  aN: Node,
  aO: number,
  fN: Node,
  fO: number,
  opts?: Parameters<DOMObserver['writeSelection']>[4]
) => {
  if (h.z & 1) return false;
  h.ws = true;
  try {
    return getObs(h).writeSelection(aN, aO, fN, fO, {
      ...opts,
      foreignSurfaces: opts?.foreignSurfaces ?? h.s,
    });
  } finally {
    h.ws = false;
  }
};
const readSelection = (
  h: InputHost,
  pts = getObs(h).sample()
): TextSelection | null => {
  if (!pts || !inEditable(h, pts.anchor[0]) || !inEditable(h, pts.focus[0])) {
    return null;
  }
  const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
  const a = fromDom(h, aN, aO);
  const same = aN === fN && aO === fO;
  const b = same ? a : fromDom(h, fN, fO);
  if (!a || !b) return null;
  if (isSetRoot(h) && a.path[0] !== b.path[0]) {
    const i = a.path[0];
    const m = blk(h, i);
    return isElementNode(m)
      ? rng(
          h,
          a,
          i < b.path[0] ? findLastLeafPoint(m, [i]) : firstLeaf(m.children, [i])
        )
      : null;
  }
  if (same) {
    const assoc = getRecordedSelectionAssoc(getTreeForEditable(h.e));
    if (assoc !== undefined) return rng(h, { ...a, assoc });
  }
  return rng(h, a, b);
};
const commitSel = (
  h: InputHost,
  next: EditorSelection | null,
  syncForce?: boolean,
  origin = 'dom:selection'
) => {
  h.u.tx((tx) => tx.setSelection(next), { origin, save: false });
  if (syncForce !== undefined) syncSel(h, syncForce);
};
const txSync = (
  h: InputHost,
  fn: (tx: Transaction) => void,
  origin: string,
  force?: boolean
) => {
  h.ds = false;
  const c = h.u.tx(fn, { origin });
  if (c && (!h.ds || force)) syncSel(h, force);
  return !!c;
};
const semTx = (
  h: InputHost,
  fn: (tx: Transaction) => void,
  origin: string,
  merge?: boolean
) => {
  h.ds = false;
  const c = h.u.tx(fn, { merge, origin, tags: ['semantic-command'] });
  if (!h.ds && !h.cm) syncSel(h);
  return c;
};

// IME / composition state machine
const inNodeIme = (h: InputHost) => Boolean(h.x?.inNodeIme(h));
const setLease = (
  h: InputHost,
  active: boolean,
  point: Point | null = null,
  mode: 'node' | 'text' = 'text'
) => {
  if (!active && !h.ls) return;
  h.cb = '';
  h.cd = '';
  if (active) {
    h.cj = null;
    h.cv = false;
  }
  setCompositionLease(
    (h.ls ??= createCompositionLease()),
    h.v,
    active,
    point,
    mode
  );
};
const resetAll = (h: InputHost) => {
  clearKey(h);
  h.wn = null;
  h.cj = null;
  h.cp = null;
  h.ni = null;
  h.pn = null;
  h.nd = undefined;
  h.dr = undefined;
  h.cb = '';
  h.cd = '';
  h.cv = false;
  h.pf = 0;
  h.cf?.clear();
  clearNodeIme(h);
  restoreUnlockedInlineVoids(h.e);
  setLease(h, false);
};
const noteRejected = (h: InputHost, event?: InputEvent) => {
  if (h.ls?.active) return;
  if (!h.cj) h.cj = new Set();
  const rej = h.cj;
  const cur = selOf(h);
  if (cur && voidCaret(h, cur)) {
    h.cv = true;
    rej.add(cur.focus.path[0]);
  }
  rej.add(readSelection(h)?.anchor.path[0] ?? 0);
  const tp = event && targetPoints(h, event);
  if (tp) rej.add(tp[0].path[0]).add(tp[1].path[0]);
};
const finishRejected = (h: InputHost, force = false, restore = true) => {
  const blocks = h.cj;
  const vc = h.cv;
  if (!blocks && !force) return;
  h.cj = null;
  h.cv = false;
  const cur = selOf(h);
  const pt = readSelection(h)?.anchor;
  const targets = blocks ?? new Set<number>();
  if (pt) targets.add(pt.path[0]);
  if (vc && cur && voidCaret(h, cur)) targets.add(cur.focus.path[0]);
  targets.forEach((i) => repair(h, i));
  if (isNodeSel(uSel(h))) clearEditableSel(h);
  else if (restore && vc && cur && voidCaret(h, cur)) syncSel(h, true, cur);
};
const startComp = (h: InputHost, event: Event) => {
  h.wn = null;
  if (h.ro || h.ls?.active) return;
  const curSel = uSel(h);
  if (curSel?.kind === 'node') {
    h.x?.startNodeComp(h, event, curSel, EXT_OPS);
    return;
  }
  const current = selOf(h);
  if (voidCaret(h, current)) {
    noteRejected(h, event as InputEvent);
    return;
  }
  h.cp = current && !isCol(current) ? current : null;
  h.cr = Boolean(
    h.cp &&
    event.isTrusted &&
    !pathEquals(h.cp.anchor.path, h.cp.focus.path) &&
    runEdit(h, h.cp, '', 'input:compositionStart')
  );
  if (h.cr) h.cp = null;
  const p = activeSel(h)?.focus ?? firstBlockLeaf(blk(h, 0), [0]);
  if (!p) return;
  if (h.z & 8) scrollVv(h);
  setLease(h, true, p, 'text');
};
const endComp = (h: InputHost, extra: number[], commit?: () => void) => {
  const stale = new Set([...(h.cf ?? []), ...extra]);
  resetAll(h);
  h.ce = Date.now();
  commit?.();
  stale.forEach((i) => repair(h, i));
  syncSel(h, true);
};
const finishComp = (h: InputHost, event: Event) => {
  if (!h.ls?.active) {
    if (h.cj || uSel(h)?.kind === 'node') finishRejected(h, true);
    return;
  }
  const raw = (event as CompositionEvent).data;
  const data = raw === '' ? (h.cd ?? '') : (raw ?? h.cb ?? '');
  const current = uSel(h);
  const sp = h.ls.startPoint;
  const sel = h.cp ?? (sp ? rng(h, sp) : selOf(h));
  h.cp = null;
  h.ct = data;
  const bi = h.ls.blockIndex;
  endComp(
    h,
    [
      bi >= 0 ? bi : (sel?.focus.path[0] ?? -1),
      readSelection(h)?.anchor.path[0] ?? -1,
    ],
    data
      ? current?.kind === 'node'
        ? () =>
            handleSpecialEdit(h, event, current, null, 'compositionEnd', data)
        : sel
          ? () => runInsert(h, sel, data, 'input:compositionEnd')
          : undefined
      : undefined
  );
};

// Selection sync & import
const isInlinePeer = (h: InputHost, p: Point, other: Point) => {
  const leaf = at(h, p.path);
  if (!isTextNode(leaf)) return false;
  const pBp = bp(h, p.path);
  const pIn = inlineAt(h, p);
  for (const fwd of [false, true]) {
    if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
    const n = adj(h, p, fwd);
    if (
      n &&
      !comparePoints(n, other) &&
      pathEquals(bp(h, n.path), pBp) &&
      !pathEquals(parentOf(n.path), parentOf(p.path)) &&
      (pIn || inlineAt(h, n))
    ) {
      return true;
    }
  }
  return false;
};
const syncSel = (
  h: InputHost,
  force?: boolean | 'repaint',
  override?: TextSelection | null
) => {
  if (h.z & 1 || h.ls?.active || projectedSel(h)) return;
  const current = override ?? uSel(h);
  if (h.cj) {
    if (current?.kind === 'node' || (h.cv && voidCaret(h, current))) return;
    finishRejected(h);
  }
  if (isObjSel(current)) {
    h.x?.syncObjSel(h, current, EXT_OPS);
    return;
  }
  clearNodeIme(h);
  const sel = override ?? selOf(h);
  if (!sel || (!force && !h.ro && !focused(h))) return;
  const a = toDom(h, sel.anchor);
  const b = isCol(sel) ? a : toDom(h, sel.focus);
  if (!a || !b) return;
  if (
    writeDomSel(h, a[0], a[1], b[0], b[1], {
      assoc: sel.focus.assoc,
      backward: comparePoints(sel.anchor, sel.focus) > 0,
      force,
    })
  ) {
    h.an = a[0];
  }
  h.ss = sel;
  pinEdge(h, sel);
};
const canImport = (
  h: InputHost,
  active = getActiveElement(h.d),
  liveDom = domSel(h)
) =>
  !isForeign(h, active) &&
  (isIdleEl(active, h.d) ||
    isEditableActiveTarget(h.e, active, h.s) ||
    !liveDom?.isCollapsed) &&
  !projectedSel(h) &&
  !isVirtualHideSuppressed(h.e);
const importSel = (h: InputHost, force?: boolean | Event) => {
  if (h.ws || h.ls?.active || h.cj || h.z & 1) return;
  const active = getActiveElement(h.d);
  const liveDom = domSel(h);
  restoreUnlockedInlineVoids(
    h.e,
    liveDom?.isCollapsed ? null : liveDom?.anchorNode,
    liveDom?.isCollapsed ? null : liveDom?.focusNode
  );
  if (!canImport(h, active, liveDom)) return;
  h.p?.observeSelection();
  if (
    (
      h.e as HTMLElement & {
        __edShouldGuardProjectedSelection?: (s: Selection | null) => boolean;
      }
    ).__edShouldGuardProjectedSelection?.(liveDom)
  ) {
    return;
  }
  const obs = getObs(h);
  const pts = obs.sample();
  if (pts && obs.isSpuriousFocusReset(pts)) {
    syncSel(h, true);
    return;
  }
  const prev = selOf(h);
  const changed = obs.readSelection(pts);
  if (force !== true && prev && prev === h.ss && pts && !changed) return;
  const next = readSelection(h, pts);
  if (next && !(h.z & 2)) h.wake();
  if (
    !h.ro &&
    isIdleEl(active, h.d) &&
    h.u.lastCommit()?.docChanged &&
    !ptrPressed(h) &&
    prev &&
    !isCol(prev) &&
    next &&
    isCol(next)
  ) {
    return;
  }
  if (
    !next &&
    h.ro &&
    prev &&
    !isCol(prev) &&
    !liveDom?.rangeCount &&
    !h.p?.hasPeers()
  ) {
    commitSel(h, null);
  }
  const obj = isObjSel(uSel(h));
  if (
    obj &&
    !ptrPressed(h) &&
    (typeof force !== 'object' || force.isTrusted) &&
    next &&
    isCol(next)
  ) {
    syncSel(h);
  }
  if (!next || obj) return;
  if (
    h.pn &&
    !ptrPressed(h) &&
    prev &&
    isCol(prev) &&
    !comparePoints(prev.focus, h.pn) &&
    isCol(next) &&
    isInlinePeer(h, prev.focus, next.focus)
  ) {
    return;
  }
  const apply = () => {
    if (
      !prev ||
      comparePoints(prev.anchor, next.anchor) ||
      comparePoints(prev.focus, next.focus)
    ) {
      commitSel(h, next);
    }
    h.ss = selOf(h);
  };
  if (h.p) h.p.importSelection(next, apply);
  else apply();
};

// Editing commands & transactions
const applyTextInTx = (
  h: InputHost,
  tx: Transaction,
  sel: TextSelection,
  text: string,
  origin: string,
  collapsed: boolean,
  typing: boolean,
  initialMarks: Record<string, unknown> | null
) => {
  const f = feats(h);
  if (f.applyModelEdit?.(h.u, tx, sel, text, origin, h.r)) return;
  let marks = initialMarks;
  let pt = collapsed
    ? sel.anchor
    : eraseRange(h, tx, sel, text ? 'replace' : 'delete');
  if (
    collapsed &&
    typing &&
    f.insertTextExitingInlineLink?.(tx, pt, text, getCtx(h))
  ) {
    return;
  }
  if (typing && !collapsed && !marks) marks = leafMarks(txNode(h, tx, pt.path));
  const lines =
    origin === 'input:insertLineBreak' || typing
      ? [text]
      : text.replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (i) {
      const leaf = txNode(h, tx, pt.path);
      if (
        origin === 'input:insertParagraph' &&
        isTextNode(leaf) &&
        leaf.text[pt.offset] === '\n'
      ) {
        textDeleteAt(tx, pt, 1, h.r);
      }
      pt = splitBlockAt(h, tx, pt);
      if (
        i === 1 &&
        lines.length > 2 &&
        origin !== 'input:insertParagraph' &&
        h.x
      ) {
        const bulk = h.x.insertMidLines(h, tx, pt, lines, EXT_OPS);
        if (bulk) {
          pt = bulk;
          i = lines.length - 1;
        }
      }
      setPt(h, tx, pt);
    }
    if (lines[i]) {
      pt = insertMarkedText(tx, pt, lines[i], marks, h.r);
      marks = null;
    }
  }
  if (!text || text === '\n') {
    if (h.x) h.x.postApplyTextInTx(h, tx, sel, pt, text, initialMarks, EXT_OPS);
    else setPt(h, tx, pt);
  }
};
const runEdit = (
  h: InputHost,
  rawSel: TextSelection,
  text: string,
  origin: string,
  provisional = false
): boolean => {
  const collapsed = isCol(rawSel);
  const sel = expandAtomic(h, rawSel) ?? rawSel;
  if (h.ro || h.z & 1 || locked(h, sel) || (text && voidCaret(h, sel))) {
    return false;
  }
  const typing =
    origin === 'input:insertText' || origin === 'input:compositionEnd';
  if (
    typing &&
    collapsed &&
    applyInputRules(h, sel.focus, 'beforeInsert', text)
  ) {
    syncSel(h);
    return true;
  }
  const initialMarks =
    typing || text === '\n'
      ? (EDITOR_INTERNALS.get(unwrapParentEditor(h.u))?.getStoredMarks?.() ??
        null)
      : null;
  let nested = 0;
  const committed = semTx(
    h,
    (tx) => {
      const n0 = tx.steps.length;
      try {
        if (h.ls?.active) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
        if (origin === 'clipboard:paste') tx.tags.add('paste');
        applyTextInTx(
          h,
          tx,
          sel,
          text,
          origin,
          collapsed,
          typing,
          initialMarks
        );
      } finally {
        nested = tx.steps.length - n0;
      }
    },
    origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
    origin === 'input:compositionEnd'
      ? h.cr
      : origin === 'input:insertText' && collapsed
        ? undefined
        : false
  );
  if (h.z & 4 && typing) scrollVv(h);
  if (h.ic) return true;
  if (provisional && committed) h.x?.armProvisionalCancel(h, committed);
  const caret = selOf(h)?.focus;
  if (committed && caret && typing) applyInputRules(h, caret, 'insert', text);
  return Boolean(committed || nested > 0);
};
const runCommand = (
  h: InputHost,
  name: string,
  input: unknown,
  origin: string,
  next: (value: unknown, tx?: Transaction, cmd?: Command<any, any>) => unknown
) => {
  const { builtinCommands, commandOverrides, runCommandOverride } =
    h.u.state.plugins;
  const cmd = builtinCommands?.get(name);
  if (!cmd || !runCommandOverride || !commandOverrides.get(cmd)?.length) {
    return next(input);
  }
  const committed = semTx(
    h,
    (tx) => {
      h.ic = true;
      try {
        runCommandOverride(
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
        h.ic = false;
      }
    },
    origin,
    origin === 'input:compositionEnd' ? h.cr : undefined
  );
  const pt = selOf(h)?.focus;
  if (committed && pt && name === 'insertText' && !h.cm) {
    applyInputRules(h, pt, 'insert', '');
  }
  return !!committed;
};
const runInputSurface = (
  h: InputHost,
  targetSel: TextSelection,
  origin: string,
  merge: boolean | undefined,
  text: string | null,
  force = false
): boolean | null => {
  if (!isCol(targetSel)) return null;
  const ir = getInputRules(h);
  if (!ir) return null;
  return ir[1].runSurface(
    h.u,
    ir[0],
    targetSel,
    selOf(h),
    h.r,
    text,
    force,
    (fn) => !!semTx(h, fn, origin, merge),
    (tx) => setPt(h, tx, splitBlockAt(h, tx, targetSel.focus, false)),
    (tx, val) => {
      const s = tx.selection();
      const t = s?.kind === 'text' ? s : targetSel;
      applyTextInTx(h, tx, t, val, origin, isCol(t), false, null);
    }
  );
};
const runInsert = (
  h: InputHost,
  sel: TextSelection,
  text: string,
  origin = 'input:insertText',
  witnessFast = false
) => {
  const comp = origin === 'input:compositionEnd';
  let targetSel = sel;
  if (!witnessFast) {
    const pt =
      comp && getInputRules(h) && isCol(sel)
        ? feats(h).compositionPoint?.(h.u, sel.focus, text, h.r)
        : null;
    if (pt) targetSel = rng(h, pt);
    const handled = runInputSurface(
      h,
      targetSel,
      origin,
      comp ? h.cr : undefined,
      text,
      comp
    );
    if (handled !== null) return handled;
  }
  return runCommand(h, 'insertText', { text }, origin, (value) => {
    const rec = isObj(value)
      ? (value as { at?: unknown; text?: string })
      : undefined;
    const ra = rec?.at;
    const nextText = isString(value) ? value : (rec?.text ?? text);
    if (witnessFast && ra === undefined && nextText === text) {
      return Boolean(
        semTx(
          h,
          (tx) => {
            tx.insertText(sel.focus.path, sel.focus.offset, text, h.r);
            setPt(h, tx, {
              offset: sel.focus.offset + text.length,
              path: sel.focus.path,
            });
          },
          origin
        )
      );
    }
    return runEdit(
      h,
      isRangeLike(ra) ? ra : isPointLike(ra) ? rng(h, ra) : targetSel,
      nextText,
      origin
    );
  });
};
const removeDefault = (
  h: InputHost,
  sel: TextSelection,
  type: string
): void => {
  const fwd = type.endsWith('Forward');
  const word = type.startsWith('deleteWord');
  const origin = `input:${type}`;
  if (!isCol(sel)) {
    runEdit(h, sel, '', origin);
    return;
  }
  if (type === 'deleteByCut' || type === 'deleteByDrag') return;
  let p = sel.focus;
  let leaf = at(h, p.path);
  if (!isTextNode(leaf)) return;
  const schema = sc(h);
  const dropInline = (path: Path) =>
    txSync(h, (tx) => remInline(h, tx, path, p), origin);
  if (fwd ? p.offset === leaf.text.length : !p.offset) {
    const owner = parentOf(p.path);
    const ownerNode = at(h, owner);
    if (
      !leaf.text &&
      isElementNode(ownerNode) &&
      schema.isInline(ownerNode) &&
      !hasAnc(h, p, false)
    ) {
      dropInline(owner);
      return;
    }
    const other = adj(h, p, fwd);
    const otherBlk = other ? bel(h, other.path[0]) : null;
    if (
      !other ||
      (p.path[0] !== other.path[0] &&
        otherBlk &&
        (otherBlk.matches(COV) || otherBlk.querySelector(COV)))
    ) {
      return;
    }
    const parent = parentOf(other.path);
    const node = at(h, parent);
    if (
      isElementNode(node) &&
      schema.isInline(node) &&
      (schema.isVoid(node) || isRoNode(h, node))
    ) {
      if (!hasAnc(h, p, true)) dropInline(parent);
      return;
    }
    if (hasAnc(h, other, true)) return;
    if (hasAnc(h, other, false) && other.path.length === 2) {
      const block = at(h, [p.path[0]]);
      const empty = !leaf.text;
      txSync(
        h,
        (tx) => {
          if (
            empty &&
            p.path.length === 2 &&
            isElementNode(block) &&
            block.children.length === 1
          ) {
            dropAt(h, tx, [p.path[0]]);
            setPt(h, tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              h.x?.isObjectBlock(h.u, node)
                ? h.x.objSel(h, parent)
                : rng(h, other)
            );
          }
        },
        origin
      );
      return;
    }
    if (!pathEquals(bp(h, other.path), bp(h, p.path))) {
      const [l, r] = fwd ? [p, other] : [other, p];
      joinBoundary(h, l, r, leaf, fwd, origin);
      return;
    }
    p = other;
    leaf = at(h, p.path);
    if (!isTextNode(leaf)) return;
  }
  const target = decoDel(h, rng(h, p), fwd, word);
  if (target) {
    runEdit(h, target, '', origin);
    return;
  }
  let off = word
    ? h.x
      ? h.x.wordDeleteOffset(leaf.text, p.offset, fwd)
      : (() => {
          const s = leaf.text;
          let i = p.offset;
          const ws = (c: string) => /\s/.test(c);
          if (fwd) {
            while (i < s.length && ws(s[i])) i += 1;
            while (i < s.length && !ws(s[i])) i += 1;
          } else {
            while (i > 0 && ws(s[i - 1])) i -= 1;
            while (i > 0 && !ws(s[i - 1])) i -= 1;
          }
          return i;
        })()
    : p.offset + (fwd ? 1 : -1) * codePointStep(leaf.text, p.offset, fwd);
  if (type.includes('Line')) {
    const [s, e] = lineBounds(leaf.text, p.offset);
    if ((fwd ? e : s) !== p.offset) off = fwd ? e : s;
  }
  runEdit(h, rng(h, p, { offset: off, path: p.path }), '', origin);
};
const runRemove = (h: InputHost, sel: TextSelection, type: string) => {
  const fwd = type.endsWith('Forward');
  const init = {
    at: isCol(sel) ? undefined : sel,
    direction: fwd ? ('forward' as const) : ('backward' as const),
    unit: type.includes('Word')
      ? ('word' as const)
      : type.includes('Line')
        ? ('line' as const)
        : ('character' as const),
  };
  return runCommand(h, 'delete', init, `input:${type}`, (val, tx, cmd) => {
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
        (r.root ?? h.r) === h.r)
    ) {
      removeDefault(h, sel, type);
      return;
    }
    if (!tx.selection() && r.at === undefined) tx.setSelection(sel);
    cmd?.run(tx, r);
  });
};
const runInsertBreak = (
  h: InputHost,
  sel: TextSelection,
  soft: boolean,
  ev: Event
) => {
  prevent(ev);
  if (soft && !h.r && h.u.state.plugins.pluginKeys.has('singleLine')) return;
  const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
  if (!soft) {
    if (
      !locked(h, sel) &&
      runInputSurface(h, sel, origin, false, null) !== null
    ) {
      return;
    }
    if (applyInputRules(h, sel.focus, 'break', '\n')) return;
  }
  runCommand(
    h,
    soft ? 'insertSoftBreak' : 'insertBreak',
    optRoot(h.r),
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
          (rec.root !== undefined && rec.root !== h.r))
      ) {
        cmd?.run(tx, rec);
        return;
      }
      runEdit(h, sel, '\n', origin);
    }
  );
};
const handleSpecialEdit = (
  h: InputHost,
  ev: Event,
  current: EditorSelection | null,
  sel: TextSelection | null,
  type: string,
  text = '',
  fromKey = false
) => {
  prevent(ev);
  const origin = `input:${type}`;
  const back = type.endsWith('Backward');
  const run = (tx: Transaction) => {
    if (feats(h).applyModelEdit?.(h.u, tx, current, text, origin, h.r)) return;
    if (current?.kind === 'node') {
      h.x?.handleNodeSpecialEdit(
        h,
        tx,
        ev,
        current,
        type,
        text,
        fromKey,
        EXT_OPS
      );
      return;
    }
    if (!fromKey || !sel) return;
    const path = parentOf(sel.focus.path);
    if (path.length > 1) remInline(h, tx, path, sel.focus);
    else {
      const pt = adj(h, sel.focus, !back) ?? adj(h, sel.focus, back);
      dropAt(h, tx, [path[0]]);
      if (pt) {
        setPt(h, tx, {
          ...pt,
          path: [
            pt.path[0] - Number(pt.path[0] > path[0]),
            ...pt.path.slice(1),
          ],
        });
      }
    }
  };
  if (fromKey || current?.kind === 'node') txSync(h, run, origin);
  else h.u.tx(run, { origin });
};
const runHistory = (h: InputHost, redo: boolean) =>
  Boolean(replayHistory(h.u, redo) && (syncSel(h), true));

// Quill-style plain-text character-data witness
const tryArmWitness = (h: InputHost, ev: InputEvent, data: string): boolean => {
  const sel = selOf(h);
  if (
    !ev.isTrusted ||
    !ev.cancelable ||
    h.ro ||
    h.u.state.readOnly ||
    h.ls?.active ||
    h.cj ||
    !PLAIN_RE.test(data) ||
    !sel ||
    !isCol(sel) ||
    projectedSel(h) ||
    unwrapParentEditor(h.u) !== h.u
  ) {
    return false;
  }
  const { offset: off, path } = sel.focus;
  if (path.length !== 2 || path[1]) return false;
  const intl = EDITOR_INTERNALS.get(h.u);
  const f = feats(h);
  const ir = getInputRules(h);
  if (
    f.applyModelEdit ||
    f.requireModelInput?.(h.u) ||
    intl?.admissionChecks.size ||
    ((intl?.getHookMask?.() ?? 0) & HOOK_BEFORE_COMMIT) !== 0 ||
    intl?.getStoredMarks?.() ||
    (ir && ir[1].blocksWitness(ir[0], data))
  ) {
    return false;
  }
  const bi = path[0];
  const block = blk(h, bi);
  const leaf =
    isElementNode(block) &&
    block.children.length === 1 &&
    !sc(h).isVoid(block) &&
    !isRoNode(h, block)
      ? block.children[0]
      : null;
  const el = bel(h, bi);
  const dom = domSel(h);
  const tn = dom?.anchorNode;
  const par = tn?.parentElement;
  const tr = ev.getTargetRanges?.()[0];
  if (
    !isTextNode(leaf) ||
    !leaf.text ||
    leafMarks(leaf) ||
    !el ||
    !dom?.isCollapsed ||
    dom.anchorOffset !== off ||
    !isTextDOM(tn) ||
    !par ||
    par.childNodes.length !== 1 ||
    !el.contains(par) ||
    tn.data !== leaf.text ||
    getDeco()?.slice(tn) ||
    (tn !== el.__edTextNode &&
      (getAttr(par, 'data-editor-string') !== 'true' ||
        hasAttr(par, 'data-editor-length'))) ||
    (tr &&
      (!tr.collapsed || tr.startContainer !== tn || tr.startOffset !== off))
  ) {
    return false;
  }
  h.wn = {
    data,
    exp: leaf.text.slice(0, off) + data + leaf.text.slice(off),
    sel,
    tn,
  };
  return true;
};

const isSameBlockOrAndroid = (
  h: InputHost,
  sel: TextSelection,
  tp: readonly [Point, Point],
  matchAnchor = false
) =>
  pathEquals(bp(h, tp[0].path), bp(h, tp[1].path)) ||
  (Boolean(h.z & 4) &&
    !h.u.lastCommit()?.docChanged &&
    (!matchAnchor || !comparePoints(tp[0], sel.anchor)));

// Native DOM event handlers
const onBeforeInput: EvFn = (h, raw) => {
  const ev = raw as InputEvent;
  const type = ev.inputType;
  h.wn = null;
  if (dp(ev) || foreignEv(h, ev)) return;
  if (
    type === 'insertText' &&
    isString(ev.data) &&
    !ev.isComposing &&
    !h.ct &&
    !h.p &&
    tryArmWitness(h, ev, ev.data)
  ) {
    return;
  }
  const isComp = type.includes('Composition');
  if (!ev.isComposing && type && !isComp) {
    if (h.ls?.active) endComp(h, [h.ls.blockIndex]);
    if (h.cj) finishRejected(h);
  }
  if (type === 'insertFromPaste' && h.tr) {
    prevent(ev);
    if (ev.isTrusted) h.tr.onBeforePaste?.();
    return;
  }
  const current = uSel(h);
  const terminal = h.ct;
  h.ct = null;
  if (!h.ls?.active && !isNodeSel(current)) h.p?.claim();
  if (!h.ro && !h.ls?.active && isNodeSel(current) && isComp) {
    startComp(h, ev);
    if (!h.ls?.active) {
      prevent(ev);
      return;
    }
  }
  if (
    h.ro ||
    (current?.kind === 'text' && locked(h, current)) ||
    (!h.ls?.active &&
      (type === 'insertFromComposition' ||
        (!type && terminal && ev.data === terminal)))
  ) {
    prevent(ev);
    return;
  }
  if (type === 'historyUndo' || type === 'historyRedo') {
    prevent(ev);
    runHistory(h, type === 'historyRedo');
    return;
  }
  if (!h.ls?.active) {
    const active = focused(h);
    const nonVoid =
      current?.kind === 'text' && !hasAnc(h, current.focus, false);
    if (
      !h.v.isVirtualized &&
      h.e.isConnected &&
      (h.an || active) &&
      nonVoid &&
      !domSel(h)?.rangeCount
    ) {
      return;
    }
    if (
      active &&
      !EDITOR_INTERNALS.get(h.u)?.getStoredMarks?.() &&
      !feats(h).requireModelInput?.(h.u) &&
      (!current || nonVoid)
    ) {
      importSel(h);
    }
  }
  const sel = activeSel(h);
  if (
    voidCaret(h, sel) &&
    (isComp || /^insert(?!Paragraph$|LineBreak$)/.test(type))
  ) {
    prevent(ev);
    if (isComp) noteRejected(h, ev);
    return;
  }
  if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
    if (!h.ls?.active) setLease(h, true, sel?.focus ?? null);
    h.cb = type.startsWith('d') ? '' : (ev.data ?? '');
    return;
  }
  if (h.ls?.active) {
    if (
      (type === 'insertFromComposition' || type === 'insertText') &&
      ev.data != null
    ) {
      h.cb = ev.data;
      h.cd = ev.data;
    }
    return;
  }
  if (!sel || (current && current.kind !== 'text')) {
    if (
      (feats(h).applyModelEdit || current?.kind === 'node') &&
      /^(?:delete|insert)/.test(type)
    ) {
      handleSpecialEdit(h, ev, current, null, type, ev.data ?? '');
    }
    return;
  }
  if (type === 'insertText' && !ev.cancelable) {
    h.ni = sel;
    return;
  }
  const collapsed = isCol(sel);
  if (type.startsWith('delete')) {
    const tp =
      collapsed && !h.un && /^delete(?:Content|Word)|Line/.test(type)
        ? targetPoints(h, ev)
        : null;
    const r =
      tp &&
      comparePoints(tp[0], tp[1]) &&
      !(
        tp[0].path.length !== tp[1].path.length &&
        type.startsWith('deleteContent')
      ) &&
      isSameBlockOrAndroid(h, sel, tp, true)
        ? rng(h, tp[0], tp[1])
        : null;
    const target =
      r && !locked(h, r)
        ? h.x
          ? h.x.deletionTarget(r, type, (p) => at(h, p))
          : isCol(r)
            ? null
            : r
        : null;
    prevent(ev);
    if (target) {
      if (ev.cancelable) runRemove(h, target, type);
      else h.nd = () => runRemove(h, target, type);
    } else if (
      h.un &&
      (type === 'deleteContentBackward' || type === 'deleteWordBackward')
    ) {
      clearKey(h);
      h.pd = () => {
        clearKey(h);
        if (!(h.z & 1) && !h.ro && selOf(h) === sel) runRemove(h, sel, type);
      };
      h.tm = setTimeout(h.pd, 80);
    } else runRemove(h, sel, type);
  } else if (type.startsWith('insert')) {
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      runInsertBreak(h, sel, type === 'insertLineBreak', ev);
      return;
    }
    prevent(ev);
    if (type === 'insertTranspose' && collapsed) {
      h.x?.onInsertTranspose(h, sel, EXT_OPS);
      return;
    }
    const rep = type === 'insertReplacementText';
    const data = rep
      ? (ev.data ?? ev.dataTransfer?.getData('text/plain') ?? '')
      : ev.data;
    if (!rep && !data) return;
    const tp = targetPoints(h, ev);
    const replace =
      tp &&
      (rep ||
        (isSameBlockOrAndroid(h, sel, tp) &&
          collapsed &&
          (comparePoints(tp[0], tp[1]) ||
            (pathEquals(tp[0].path, sel.focus.path) && !ev.isTrusted))))
        ? rng(h, tp[0], tp[1])
        : sel;
    if (rep) {
      if (!runEdit(h, replace, data as string, 'dom:autocorrect')) {
        repair(h, replace.focus.path[0] ?? 0);
      }
    } else runInsert(h, replace, data as string);
  }
};

const onInput: EvFn = (h, ev) => {
  if (foreignEv(h, ev)) return;
  const w = h.wn;
  if (w) {
    h.wn = null;
    const { offset: off, path } = w.sel.focus;
    const bi = path[0];
    const dom = domSel(h);
    const nextOff = off + w.data.length;
    const sameDom = () => w.tn.isConnected && w.tn.data === w.exp;
    const matched =
      sameDom() &&
      bel(h, bi)?.contains(w.tn) &&
      dom?.isCollapsed &&
      dom.anchorNode === w.tn &&
      dom.anchorOffset === nextOff;
    if (matched) {
      h.cm = true;
      let ok = false;
      try {
        ok = Boolean(runInsert(h, w.sel, w.data, 'input:insertText', true));
      } finally {
        h.cm = false;
      }
      const curLeaf = at(h, path);
      const curSel = selOf(h);
      if (ok && isTextNode(curLeaf) && curLeaf.text === w.exp && sameDom()) {
        if (
          curSel &&
          isCol(curSel) &&
          pathEquals(curSel.focus.path, path) &&
          curSel.focus.offset === nextOff
        ) {
          h.ss = curSel;
          h.an = w.tn;
          pinEdge(h, curSel);
          getObs(h).readSelection({
            anchor: [w.tn, nextOff],
            focus: [w.tn, nextOff],
          });
          if (h.z & 4) scrollVv(h);
        } else syncSel(h, true);
        return;
      }
      if (ok && !sameDom()) return;
    }
    repair(h, bi);
    if (!matched) {
      const fb = (ev as InputEvent).data || w.data;
      if (fb) runInsert(h, w.sel, fb);
    }
    syncSel(h, true);
    return;
  }
  if (h.cj) {
    noteRejected(h);
    const cur = h.cv ? selOf(h) : null;
    if (cur && voidCaret(h, cur)) {
      h.cj.forEach((i) => repair(h, i));
      const p = toDom(h, cur.anchor);
      if (p) writeDomSel(h, p[0], p[1], p[0], p[1], { force: true });
    }
    return;
  }
  if (h.ls?.active) {
    if (uSel(h)?.kind === 'node') return;
    const dom = domSel(h);
    const tn = dom?.anchorNode;
    if (isTextDOM(tn) && dom?.isCollapsed && h.cb && inEditable(h, tn)) {
      const val = tn.nodeValue ?? '';
      const sb = getDeco()?.slice(tn);
      const i =
        Math.max(0, (h.ls.startPoint?.offset ?? 0) - (sb?.[0] ?? 0)) +
        Number(val.startsWith('\uFEFF'));
      const end = i + h.cb.length;
      if (dom.anchorOffset !== end && val.startsWith(h.cb, i)) {
        writeDOMSelectionPoints(dom, tn, end, tn, end, {
          collapseWhenEqual: true,
        });
      }
    }
    return;
  }
  if (h.nd) {
    const fn = h.nd;
    h.nd = undefined;
    fn();
    return;
  }
  const pending = h.ni;
  h.ni = null;
  const { data, inputType, isComposing, isTrusted } = ev as InputEvent;
  if (pending) {
    h.cm = true;
    try {
      if (
        !data ||
        !runInsert(h, pending, data) ||
        feats(h).requireModelInput?.(h.u)
      ) {
        repair(h, pending.focus.path[0]);
      }
    } finally {
      h.cm = false;
    }
    return;
  }
  const sel = selOf(h);
  if (sel && voidCaret(h, sel)) {
    if (isComposing) noteRejected(h, ev as InputEvent);
    else {
      repair(h, sel.focus.path[0]);
      syncSel(h, true);
    }
    return;
  }
  if (h.x?.recoverDetachedInput(h, ev as InputEvent, sel, EXT_OPS)) return;
  if (!sel || isComposing || inputType !== 'insertText' || !data) return;
  const dom = domSel(h);
  const leaf = at(h, sel.focus.path);
  const li = (dom?.focusOffset ?? 0) - data.length;
  const sb = getDeco()?.slice(dom?.focusNode);
  const raw = isTextNode(leaf) ? leaf.text.slice(sb?.[0] ?? 0, sb?.[1]) : null;
  if (
    isTrusted ||
    (raw !== null &&
      li >= 0 &&
      dom?.focusNode?.nodeValue === raw.slice(0, li) + data + raw.slice(li))
  ) {
    const ok = runEdit(
      h,
      isTrusted ? sel : rng(h, { ...sel.focus, offset: (sb?.[0] ?? 0) + li }),
      data,
      'input:insertText'
    );
    if (!ok || !isTrusted) {
      repair(h, sel.focus.path[0]);
      syncSel(h);
    }
  }
};

const onKeyDown: EvFn = (h, raw) => {
  const ev = raw as KeyboardEvent;
  const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = ev;
  const keyLower = key?.toLowerCase() ?? '';
  h.wn = null;
  const plain = !altKey && !metaKey && !ctrlKey;
  const charKey = isString(key) && key.length === 1;
  const composingKey = isComposingKeyEvent(ev);
  const foreign = isForeign(h, evTarget(ev));
  const apple = usesAppleDOMHotkeys(ev);
  h.pp =
    !foreign &&
    shiftKey &&
    metaKey === apple &&
    ctrlKey === !apple &&
    !isAltGraphEvent(ev) &&
    (keyLower === 'v' || ev.code?.toLowerCase() === 'keyv');
  const isNavKey = /^(Arrow|Home|End)/.test(key);
  if (!foreign) {
    if (!composingKey) {
      if (h.ls?.active && isTrusted) endComp(h, [h.ls.blockIndex]);
      finishRejected(h);
      if (canImport(h) && getObs(h).readSelection()) importSel(h, true);
    }
    if (
      h.z & 16 &&
      key === 'Enter' &&
      plain &&
      !shiftKey &&
      Date.now() - (h.ce ?? 0) < 100
    ) {
      h.ce = 0;
      prevent(ev);
      return;
    }
    if (!h.ls?.active && !dp(ev)) h.p?.claim();
    if (
      runEditableKeyDownHandler(h.e, ev, h.u, h.ro, Boolean(h.ls?.active)) ||
      (h.z & 8 && shiftKey && plain && charKey)
    ) {
      return;
    }
    if (isNavKey) {
      h.pn = null;
      h.p?.openKeyGesture();
    }
    if (h.z & 4 && key === 'Control') h.cu = true;
    h.un = Boolean(h.z & 4 && (ctrlKey || h.cu) && key === 'Unidentified');
  }
  const redo = historyKey(ev);
  if (
    !h.ro &&
    redo !== undefined &&
    (!foreign || (!dp(ev) && !h.ls?.active)) &&
    (h.z & 4 || runHistory(h, redo))
  ) {
    prevent(ev);
    return;
  }
  if (foreign) return;
  const lineKey =
    ctrlKey &&
    !metaKey &&
    !altKey &&
    !(h.z & 4) &&
    (keyLower === 'a' || keyLower === 'e') &&
    apple;
  const setRoot = isSetRoot(h);
  if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
    const blocks = childrenGet(h.u, h.r);
    const idx = setRoot ? activeSel(h)?.focus.path[0] : undefined;
    const last = idx === undefined ? blocks.at(-1) : blocks[idx];
    if (!last) return;
    prevent(ev);
    commitSel(
      h,
      rng(
        h,
        idx === undefined
          ? firstLeaf(blocks)
          : firstLeaf(isElementNode(last) ? last.children : [last], [idx]),
        findLastLeafPoint(last, [idx ?? blocks.length - 1])
      ),
      true,
      'input:selectAll'
    );
    return;
  }
  const cur = uSel(h);
  const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
  const sel =
    isTrusted && cur?.kind === 'text' && horiz && !projectedSel(h)
      ? (readSelection(h) ?? selOf(h))
      : activeSel(h);
  const back = key === 'Backspace';
  const del = key === 'Delete';
  const delType = del ? 'deleteContentForward' : 'deleteContentBackward';
  const voidFocus = !!(sel && hasAnc(h, sel.focus, false));
  const collapsed = !!(sel && isCol(sel));
  if (back || del) {
    if (h.ro || (sel && locked(h, sel))) {
      prevent(ev);
      return;
    }
    if (cur?.kind === 'node' || (collapsed && voidFocus)) {
      handleSpecialEdit(h, ev, cur, sel, delType, '', true);
      return;
    }
  }
  if (
    !h.ro &&
    cur?.kind === 'node' &&
    !setRoot &&
    plain &&
    !composingKey &&
    charKey
  ) {
    if (!inNodeIme(h)) {
      handleSpecialEdit(h, ev, cur, sel, 'insertText', key, true);
    }
    return;
  }
  const f = feats(h);
  const objArrow = () =>
    f.objectArrow?.(getCtx(h), ev, cur, sel, (p) => bp(h, p));
  if (!sel) {
    objArrow();
    return;
  }
  if (
    !h.ro &&
    !metaKey &&
    !altKey &&
    key === 'Enter' &&
    !ctrlKey &&
    sel.focus.path.length === 2 &&
    voidFocus
  ) {
    prevent(ev);
    txSync(
      h,
      (tx) => insertParaAt(h, tx, [sel.focus.path[0] + 1]),
      'input:insertParagraph',
      true
    );
    return;
  }
  if (f.table?.handleTableKeyDown(getCtx(h), ev) || objArrow()) return;
  if (
    h.x?.onKeyDownMotion(
      h,
      ev,
      sel,
      lineKey,
      isNavKey,
      horiz,
      collapsed,
      del,
      back,
      EXT_OPS
    )
  ) {
    return;
  }
  if (!h.ro && plain) {
    const desktop = !(h.z & 8) && !h.ls?.active && !composingKey;
    if (
      key === 'Enter' &&
      (desktop ? shiftKey || !voidFocus : !isTrusted && !voidFocus)
    ) {
      runInsertBreak(h, sel, shiftKey, ev);
    } else if (back || del) {
      let struct = false;
      if (desktop && !shiftKey) {
        if (!collapsed) struct = true;
        else {
          const p = sel.focus;
          const leaf = at(h, p.path);
          if (!isTextNode(leaf)) struct = true;
          else if (p.offset === (del ? leaf.text.length : 0)) {
            const other = adj(h, p, del);
            struct =
              !other ||
              !pathEquals(bp(h, other.path), bp(h, p.path)) ||
              voidFocus ||
              hasAnc(h, other, false) ||
              inlineAt(h, p) ||
              inlineAt(h, other);
          }
        }
      }
      if (struct || (!isTrusted && !voidFocus)) {
        prevent(ev);
        runRemove(h, sel, delType);
      }
    }
  }
};
const onKeyUp: EvFn = (h, ev) => {
  const ke = ev as KeyboardEvent;
  const k = uSel(h)?.kind;
  const isArrow = isString(ke.key) && ke.key.startsWith('Arrow');
  if (k === 'grid' || (k === 'node' && isArrow)) syncSel(h);
  else if (ke.shiftKey && isArrow) importSel(h);
  const redo =
    h.z & 4 && !h.ls?.active && !h.ro
      ? historyKey(ke, Boolean(h.cu || h.pd))
      : undefined;
  if (ke.key === 'Control') h.cu = false;
  if (redo !== undefined) {
    clearKey(h);
    runHistory(h, redo);
  } else if (h.pd && ke.key === 'Backspace') h.pd();
};

const getCtx = (h: InputHost): TransferMount & Record<string, unknown> =>
  (h.cx ??= {
    commitCollapsedSelection: (tx: Transaction, pt: Point) => setPt(h, tx, pt),
    compLease: {
      get active() {
        return Boolean(h.ls?.active);
      },
    },
    deleteSelectionInTx: (
      tx: Transaction,
      sel: TextSelection,
      mode: 'delete' | 'replace' = 'delete'
    ) => eraseRange(h, tx, sel, mode),
    edit: (s: TextSelection, t: string, o: string, p?: boolean) =>
      runEdit(h, s, t, o, p),
    editable: h.e,
    editor: h.u,
    findEnclosingBlockEl,
    foreignSurfaces: h.s,
    getActiveSelection: () => activeSel(h),
    getSelectionClaims: () => h.p?.claims ?? null,
    getSelectionForEditable,
    get getUploadSubmitFn() {
      return inputFeatures(h.u).getUploadSubmitFn;
    },
    inEditable: (n: Node) => inEditable(h, n),
    isCollapsedSelection: isCol,
    isDestroyed: () => Boolean(h.z & 1),
    isForeign: (t: EventTarget | null) => isForeign(h, t),
    isInsideNestedEditorRoot,
    isReadOnly: () => h.ro,
    isSchemaInline: (t: string) => h.u.state.schema.isInline(t),
    onSelectionChange: (ev?: Event) => importSel(h, ev),
    options: h.o,
    range: (a: Point, b?: Point) => rng(h, a, b),
    readDOMSelectionRange,
    readNode: (p: Path) => at(h, p),
    root: h.r,
    runInputRules: (pt, tr, tx) => applyInputRules(h, pt, tr, tx),
    setCachedDomSel: (n: Node | null) => {
      h.an = n;
    },
    slotView: h.v,
    syncSelectionToDOM: h.syncSelectionToDOM,
    takePlainPasteShortcut: () => {
      const a = Boolean(h.pp);
      h.pp = false;
      return a;
    },
    toDOMPoint,
  });

const clearPtrOp = (h: InputHost) => {
  h.da = null;
  h.tc = null;
  h.mo?.();
  h.mo = undefined;
};
const evIdx = (h: InputHost, ev: Event) => {
  const t = evTarget(ev);
  return isNode(t) ? findEnclosingBlockEl(h.e, t)?.__edBlockIdx : undefined;
};
const hitCoords = (h: InputHost, e: MouseEvent) =>
  posAtCoords(h.e, (i) => blk(h, i), e.clientX, e.clientY);

const onWinPtr = (h: InputHost, ev: Event, hit: boolean) => {
  const t = evTarget(ev);
  const inside = hit && isNode(t) && inEditable(h, t);
  const touch = (ev as PointerEvent).pointerType === 'touch';
  if (ev.type === 'pointerdown') {
    if (inside) {
      h.pn = null;
      h.wn = null;
      finishRejected(h, false, false);
    }
    h.pf = inside ? (touch ? 2 : 1) : 0;
    return;
  }
  if (h.da) clearPtrOp(h);
  const activeHit = ev.type !== 'pointercancel' && inside;
  h.pf = activeHit && touch && h.pf === 2 ? 1 : 0;
  if (
    activeHit &&
    ev.isTrusted &&
    !dp(ev) &&
    !projectedSel(h) &&
    !feats(h).mountPointer &&
    uSel(h)?.kind !== 'node'
  ) {
    importSel(h);
    const s = selOf(h);
    if (
      s &&
      voidCaret(h, s) &&
      inlineAt(h, s.focus) &&
      !elOf(t)?.closest?.('[data-editor-void]')
    ) {
      const after = adj(h, s.focus, true);
      if (after?.path[0] === s.focus.path[0]) commitSel(h, rng(h, after), true);
    }
  }
};
const onFocus: EvFn = (h) => {
  getObs(h).noteFocus();
  const pressed = ptrPressed(h);
  h.pf = 0;
  if (pressed) return;
  const shown = readSelection(h);
  if (shown && !isCol(shown)) importSel(h);
  else syncSel(h, true, h.p?.parkedText() ?? null);
};
const onBlur: EvFn = (h) => {
  h.wn = null;
  h.pf = 0;
  clearPtrOp(h);
  restoreUnlockedInlineVoids(h.e);
  finishRejected(h, false, false);
  if (!h.ls?.active) clearNodeIme(h);
};
const onClick: EvFn = (h, ev) => {
  h.pf = 0;
  const target = evTarget(ev);
  if (isForeign(h, target)) return;
  if (!dp(ev)) {
    if (ev.isTrusted) {
      if (feats(h).requireModelInput?.(h.u)) importSel(h);
      if (
        !h.ro &&
        !h.ls?.active &&
        focused(h) &&
        !domSel(h)?.rangeCount &&
        !uSel(h)
      ) {
        const pt =
          hitCoords(h, ev as MouseEvent) ?? firstBlockLeaf(blk(h, 0), [0]);
        if (pt) commitSel(h, rng(h, pt), true);
      }
    }
    if (
      isNodeSel(uSel(h)) &&
      !elOf(target)?.closest?.(
        'button,[contenteditable="false"],[data-editor-void]'
      )
    ) {
      const next = readSelection(h);
      if (next && !hasAnc(h, next.focus, false)) commitSel(h, next);
    }
  }
  if (!h.o.onSemanticClick) return;
  for (let el = elOf(target); el && el !== h.e; el = el.parentElement) {
    for (const attrName of SEMANTIC_ATTRS) {
      const attrValue = getAttr(el, attrName);
      if (attrValue != null) {
        h.o.onSemanticClick({
          attrName,
          attrValue,
          element: el,
          event: ev as MouseEvent,
        });
        return;
      }
    }
  }
};
const onMouseDown: EvFn = (h, ev) => {
  if (h.tc) clearPtrOp(h);
  finishRejected(h, false, false);
  if (dp(ev) || h.ls?.active) return;
  if (h.x) h.x.onMouseDown(h, ev, EXT_OPS);
  else h.p?.onMouseDown();
};
const onPointerDown: EvFn = (h, ev) => {
  const target = evTarget(ev);
  const pe = ev as PointerEvent;
  if (
    dp(ev) ||
    pe.button ||
    isForeign(h, target) ||
    feats(h).mountPointer ||
    isSetRoot(h)
  ) {
    return;
  }
  h.p?.onPointerDown();
  const i = evIdx(h, ev);
  const tEl = elOf(target);
  if (i != null && !tEl?.closest?.('[data-widget-content]')) {
    const node = blk(h, i);
    if (isElementNode(node)) {
      if (h.x?.isObjectBlock(h.u, node)) {
        commitSel(h, h.x.objSel(h, [i]));
        return;
      }
      if (sc(h).isVoid(node)) {
        if (!h.ro) {
          prevent(ev);
          h.e.focus({ preventScroll: true });
        }
        commitSel(
          h,
          rng(h, firstLeaf(node.children, [i])),
          h.ro ? undefined : true
        );
        return;
      }
    }
  }
  const chrome = tEl?.closest(
    'button,[data-editor-drag-handle],[draggable="true"]'
  );
  let anchor: Point | null = null;
  if (
    !(
      (tEl &&
        (!tEl.isContentEditable ||
          (chrome && chrome !== h.e && h.e.contains(chrome)))) ||
      pe.shiftKey ||
      pe.detail > 1 ||
      pe.pointerType === 'touch' ||
      projectedSel(h) ||
      h.e.querySelector(SET_OR_NESTED_SEL)
    )
  ) {
    const pt = hitCoords(h, pe);
    const sel = selOf(h);
    const [s0, s1] = sel && !isCol(sel) ? orderedSelectionPoints(sel) : [];
    if (
      pt &&
      !hasAnc(h, pt, false) &&
      !(s0 && s1 && comparePoints(pt, s0) >= 0 && comparePoints(pt, s1) <= 0)
    ) {
      anchor = pt;
    }
  }
  h.da = anchor;
  h.dx = pe.clientX;
  h.dy = pe.clientY;
  if (anchor && h.x) {
    h.mo?.();
    const ext = h.x;
    h.mo = h.w.on('pointermove', (e) => ext.onPointerMove(h, e, EXT_OPS));
  }
};
const onDragStart: EvFn = (h, ev) => {
  if (h.da && !dp(ev)) prevent(ev);
  else if (
    h.o.dragRuntime ||
    getFacetByName<ReadonlyMap<string, unknown>>(
      h.u.state.plugins,
      'platejs:slot'
    )?.has('dragRuntime')
  ) {
    h.o.dragSession?.handleDragStart(ev as DragEvent);
  } else if (!h.ro) h.dr = evIdx(h, ev);
};
const onDragOver: EvFn = (h, ev) => {
  if (
    h.dr !== undefined ||
    (!h.ro &&
      !foreignEv(h, ev) &&
      (ev as DragEvent).dataTransfer?.types.includes('Files') &&
      feats(h).getUploadSubmitFn?.(h.u))
  ) {
    prevent(ev);
  }
};
const onDrop: EvFn = (h, ev) => {
  const from = h.dr;
  h.dr = undefined;
  if (h.ro || dp(ev) || foreignEv(h, ev)) return;
  const drag = ev as DragEvent;
  if (
    drag.dataTransfer?.files?.length &&
    feats(h).handleDroppedFilesUpload?.(
      getCtx(h),
      ev,
      drag,
      drag,
      drag.dataTransfer.files
    )
  ) {
    return;
  }
  const to = evIdx(h, ev);
  if (from !== undefined && to !== undefined && from !== to) {
    prevent(ev);
    h.u.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], h.r), {
      origin: 'input:drop',
    });
  }
};
const onPaste: EvFn = (h, ev) => {
  if (dp(ev) || foreignEv(h, ev)) return;
  const data = (ev as ClipboardEvent).clipboardData;
  if (!data) return;
  const rawSel = activeSel(h);
  if (h.x?.onRichPaste(h, ev, data, rawSel, EXT_OPS)) return;
  prevent(ev);
  if (h.ro) return;
  const sel = expandAtomic(h, rawSel);
  const inserted = Boolean(
    runCommand(h, 'insertData', data, 'clipboard:paste', (dt: any) => {
      const txt = dt?.getData
        ? String(dt.getData('text/plain') ?? '')
        : isString(dt?.text)
          ? dt.text
          : '';
      if (!txt) return false;
      if (!sel && !blockCount(h.u, h.r)) {
        return h.u.tx(
          (tx) => {
            tx.tags.add('paste');
            insertParaAt(h, tx, [0], txt);
          },
          { merge: false, origin: 'clipboard:paste' }
        );
      }
      return (
        sel &&
        (applyInputRules(h, sel.focus, 'paste', txt) ||
          runEdit(h, sel, txt, 'clipboard:paste'))
      );
    })
  );
  h.o.onPasteResult?.({ diagnostics: [], inserted });
  syncSel(h);
};
const onCopyCut: EvFn = (h, ev) => {
  const data = (ev as ClipboardEvent).clipboardData;
  const current = uSel(h);
  const rawSel = activeSel(h);
  const nodeSel =
    current?.kind === 'node' && current.paths.length ? current : null;
  if (
    !data ||
    dp(ev) ||
    foreignEv(h, ev) ||
    (!nodeSel && (!rawSel || isCol(rawSel)))
  ) {
    return;
  }
  if (h.x?.onRichCopyCut(h, ev, data, current, rawSel, EXT_OPS)) return;
  prevent(ev);
  const sel = expandAtomic(h, rawSel);
  let text = '';
  if (sel) {
    const [a, b] = orderedSelectionPoints(sel);
    for (
      let cur: Point | null = a, prev = a.path[0];
      cur;
      cur = adj(h, cur, true)
    ) {
      if (cur.path[0] > prev) {
        text += '\n'.repeat(cur.path[0] - prev);
        prev = cur.path[0];
      }
      const leaf = at(h, cur.path);
      const end = pathEquals(cur.path, b.path);
      if (isTextNode(leaf)) {
        text += leaf.text.slice(
          cur === a ? a.offset : 0,
          end ? b.offset : undefined
        );
      }
      if (end) break;
    }
  }
  data.setData('text/plain', text);
  if (ev.type === 'cut' && !h.ro && sel) runEdit(h, sel, '', 'clipboard:cut');
};

const WAKE_MAP: Record<string, EvFn> = {
  beforeinput: onBeforeInput,
  click: onClick,
  compositionend: finishComp,
  compositionstart: startComp,
  copy: onCopyCut,
  cut: onCopyCut,
  dragover: onDragOver,
  dragstart: onDragStart,
  drop: onDrop,
  focus: onFocus,
  input: onInput,
  keydown: onKeyDown,
  mousedown: onMouseDown,
  paste: onPaste,
  pointerdown: onPointerDown,
};
const ACTIVE_MAP: Record<string, EvFn> = {
  blur: onBlur,
  compositionupdate: (h, ev) => {
    if (h.cj) noteRejected(h);
    else h.cb = (ev as CompositionEvent).data;
  },
  dragend: (h) => {
    h.dr = undefined;
  },
  keyup: onKeyUp,
};

const syncStages = (h: InputHost): void => {
  if (!(h.z & 64) && !(h.z & 1)) {
    toggleMap(h.e, h, WAKE_MAP, true);
    if (h.z & 2) toggleMap(h.e, h, ACTIVE_MAP, true);
    h.z |= 64;
  }
};
const unmountTransfer = (h: InputHost) => {
  if (h.to) {
    for (const off of h.to) off();
    h.to = undefined;
  }
  h.te = undefined;
  h.tr?.destroy();
  h.tr = undefined;
};
const wakeFor = (h: InputHost, ev: Event) => {
  if (!(h.z & 2)) {
    const isDown = ev.type === 'pointerdown';
    if (h.wake(isDown) && isDown) onWinPtr(h, ev, true);
  }
};
const isKnownEv = (ev: string) => ev in WAKE_MAP || ev in ACTIVE_MAP;
const runCap = (h: InputHost, ev: Event) => {
  if (h.z & 1) return;
  wakeFor(h, ev);
  const fns = h.te?.get(`+${ev.type}`);
  if (fns) for (const fn of fns) fn(ev);
};
const mountTransfer = (h: InputHost) => {
  unmountTransfer(h);
  const cb = inputFeatures(h.u).mountClipboard;
  if (!cb) return;
  const tr = cb(getCtx(h));
  h.tr = tr;
  const offs: Array<() => void> = [];
  for (const [target, event, fn, cap] of tr.listeners) {
    if (target === h.e) {
      getOrInit((h.te ??= new Map()), cap ? `+${event}` : event, () => []).push(
        fn
      );
      if (cap) {
        if (event !== 'pointerdown') {
          if (!h.cap) h.cap = { handleEvent: (ev) => runCap(h, ev) };
          const capL = h.cap;
          listen(h.e, event, capL, true, true);
          offs.push(() => listen(h.e, event, capL, false, true));
        }
      } else if (!isKnownEv(event)) {
        listen(h.e, event, h, true);
        offs.push(() => listen(h.e, event, h, false));
      }
    } else if (target === h.d && !cap) {
      offs.push(h.w.on(event, fn));
    } else {
      listen(target, event, fn, true, Boolean(cap));
      offs.push(() => listen(target, event, fn, false, Boolean(cap)));
    }
  }
  if (offs.length) h.to = offs;
};
const syncPtrCap = (h: InputHost) => {
  const need = Boolean(inputFeatures(h.u).mountPointer);
  if (need === Boolean(h.z & 32)) return;
  if (need) {
    listen(
      h.e,
      'pointerdown',
      (h.cap ??= { handleEvent: (ev) => runCap(h, ev) }),
      true,
      true
    );
    h.z |= 32;
  } else if (h.cap) {
    listen(h.e, 'pointerdown', h.cap, false, true);
    h.z &= ~32;
  }
};

const EXT_OPS: ExtendedHostOps = {
  activeSel,
  adj,
  applyInputRules,
  at,
  bel,
  blk,
  bp,
  canJoin,
  clearEditableSel,
  clearPtrOp,
  commitSel,
  domSel,
  dropAt,
  eraseRange,
  expandAtomic,
  firstBlockLeaf,
  focused,
  getCtx,
  hasAnc,
  hitCoords,
  importSel,
  inEditable,
  insertParaAt,
  isForeign,
  isSetRoot,
  leafMarks,
  makePara,
  noteRejected,
  paraType,
  prevent,
  projectedSel,
  ptrPressed,
  readSelection,
  rng,
  runCommand,
  runEdit,
  runRemove,
  scrollVv,
  selOf,
  setLease,
  setPt,
  splitBlockAt,
  syncSel,
  toDom,
  txSync,
  wakeFor,
  writeDomSel,
};

/** Compact class-based input host with shared prototype methods and lazy first-event wake. */
export class InputHost
  implements DispatcherTarget, InputControllerHandle, EventListenerObject
{
  declare readonly e: HTMLElement;
  declare readonly u: Editor;
  declare readonly v: MountedBlockSlotView;
  declare readonly s: ForeignSurfaceRegistry;
  declare readonly d: Document;
  declare readonly r: string | undefined;
  declare readonly w: HostDispatcher;
  declare readonly x: ExtendedInputHost | undefined;
  declare o: ControllerOptions;
  declare ro: boolean;
  declare z: number;
  declare p?: ReturnType<
    NonNullable<MountOptions['peerViews']>['createController']
  >;
  declare readonly isComposing: () => boolean;
  declare readonly deferComp: (i: number) => void;
  declare readonly syncSelectionToDOM: InputControllerHandle['syncSelectionToDOM'];
  // Lazy optional runtime state (allocated on wake/interaction, zero constructor cost)
  declare an?: Node | null;
  declare cap?: EventListenerObject;
  declare cb?: string;
  declare cd?: string;
  declare ce?: number;
  declare cf?: Set<number>;
  declare cj?: Set<number> | null;
  declare cm?: boolean;
  declare cp?: TextSelection | null;
  declare cr?: boolean;
  declare ct?: string | null;
  declare cu?: boolean;
  declare cv?: boolean;
  declare cx?: TransferMount & Record<string, unknown>;
  declare da?: Point | null;
  declare dr?: number;
  declare ds?: boolean;
  declare dx?: number;
  declare dy?: number;
  declare hd?: HTMLElement[];
  declare ic?: boolean;
  declare ih?: HTMLSpanElement | null;
  declare kb?: ReturnType<typeof watchKeyboard>;
  declare ls?: CompositionLeaseState;
  declare mo?: () => void;
  declare n1?: Point | null;
  declare n2?: Point | null;
  declare nd?: () => void;
  declare ni?: TextSelection | null;
  declare nv?: 'ArrowLeft' | 'ArrowRight' | null;
  declare ob?: DOMObserver;
  declare pd?: () => void;
  declare pf?: 0 | 1 | 2;
  declare pn?: Point | null;
  declare pp?: boolean;
  declare rc?: () => void;
  declare ss?: TextSelection | null;
  declare tc?: Point | null;
  declare te?: Map<string, EventListener[]>;
  declare tm?: ReturnType<typeof setTimeout>;
  declare to?: Array<() => void>;
  declare tr?: Transfer;
  declare un?: boolean;
  declare wn?: Witness | null;
  declare ws?: boolean;

  constructor(
    editable: HTMLElement,
    editor: Editor,
    slotView: MountedBlockSlotView,
    foreignSurfaces: ForeignSurfaceRegistry,
    options: ControllerOptions
  ) {
    const doc = editable.ownerDocument;
    this.e = editable;
    this.u = editor;
    this.v = slotView;
    this.s = foreignSurfaces;
    this.d = doc;
    this.r = normalizeRoot(options.root ?? editor?.state.root);
    this.o = options;
    this.x = options.extendedInput;
    this.ro = options.readOnly === true;
    this.z = uaFlags(doc);
    this.isComposing = () => Boolean(this.ls?.active);
    this.deferComp = (i) => {
      if (this.ls?.active) (this.cf ??= new Set()).add(i);
    };
    this.syncSelectionToDOM = (_t, f, o) => syncSel(this, f, o);
    if (options.peerViews) {
      this.p = options.peerViews.createController({
        editable,
        editor,
        isExternalPointerPressed: () => ptrPressed(this),
        readSelection: () => readSelection(this),
        selection: () => selOf(this),
        sync: this.syncSelectionToDOM,
      });
    }
    this.w = getDocumentHostDispatcher(doc);
    this.w.add(this, Boolean(this.p));
    syncStages(this);
    syncPtrCap(this);
    const sel = editor.state.selection;
    if (sel?.kind === 'node' || sel?.kind === 'grid') this.wake();
  }

  get editable(): HTMLElement {
    return this.e;
  }
  _ptr(ev: Event, hit: boolean): void {
    onWinPtr(this, ev, hit);
  }
  isReadOnly(): boolean {
    return this.ro;
  }
  focus(): void {
    this.e.focus();
  }

  wake(asPtr?: boolean): boolean {
    if (this.z & 3) return false;
    this.z |= 2;
    if (this.z & 64) toggleMap(this.e, this, ACTIVE_MAP, true);
    if (!this.kb && this.x) {
      this.kb = this.x.watchKeyboard(this.e, this.o.scrollContainer);
    }
    const firstWin = this.w.wp(asPtr ? this : undefined);
    mountTransfer(this);
    return firstWin;
  }

  dispatch(ev: Event): boolean {
    if (this.z & 1) return false;
    wakeFor(this, ev);
    const { type } = ev;
    const trFns = this.te?.get(type);
    if (trFns) {
      for (const fn of trFns) fn(ev);
      return true;
    }
    const fn = WAKE_MAP[type] ?? ACTIVE_MAP[type];
    if (!fn) return false;
    fn(this, ev);
    return true;
  }

  handleEvent(ev: Event): boolean {
    if (this.z & 1) return false;
    const { type } = ev;
    if (ev.target !== this.e) {
      if (isInsideNestedEditorRoot(this.e, ev.target)) return false;
      const isKey = type === 'keydown';
      if (isKey || type.startsWith('composition')) {
        const el = elOf(ev.target);
        const foreign = this.s.contains(ev.target);
        const source =
          el === this.d.activeElement ? getActiveElement(this.d) : el;
        if (
          (foreign && foreign.kind !== 'foreign-widget') ||
          source?.closest('input,textarea,select') ||
          ((foreign ||
            source?.closest('button') ||
            (isKey && el && isInsideNonEditableDescendant(this.e, el))) &&
            (!isKey ||
              historyKey(ev as KeyboardEvent) === undefined ||
              (source as HTMLElement | null)?.isContentEditable))
        ) {
          return false;
        }
      }
    }
    const extra = this.o.stages;
    const fStages = feats(this).stages;
    if (extra?.length || fStages.length) {
      const all = extra?.length ? [...extra, ...fStages] : fStages;
      for (const s of all) {
        if (!('intent' in s) && s.event === type && 'observe' in s) {
          s.observe(ev);
        }
      }
      for (const s of all) {
        if (
          !('intent' in s) &&
          s.event === type &&
          'handle' in s &&
          s.handle(ev)
        ) {
          // native-override: plugin input feature explicitly claimed this DOM event
          if (ev.cancelable) ev.preventDefault();
          return true;
        }
      }
    }
    return this.dispatch(ev);
  }

  destroy(): void {
    if (this.z & 1) return;
    this.z |= 1;
    if (this.z & 64) {
      toggleMap(this.e, this, WAKE_MAP, false);
      if (this.z & 2) toggleMap(this.e, this, ACTIVE_MAP, false);
      this.z &= ~64;
    }
    if (this.z & 2) {
      clearPtrOp(this);
      unmountTransfer(this);
      resetAll(this);
    }
    this.kb?.destroy();
    this.kb = undefined;
    this.ob?.disconnect();
    if (this.z & 32 && this.cap) {
      listen(this.e, 'pointerdown', this.cap, false, true);
      this.z &= ~32;
    }
    this.w.del(this);
    this.p?.destroy();
    forgetDOMSelectionRecordWithin(getTreeForEditable(this.e), this.e);
  }

  _doc(ev: Event): void {
    if (ev.type === 'keydown') {
      this.pf = 0;
      if (
        this.ro &&
        (ev.target === this.d || isIdleEl(ev.target, this.d)) &&
        readSelection(this)
      ) {
        this.wake();
        onKeyDown(this, ev);
      }
    } else importSel(this, ev);
  }

  get observer(): DOMObserver {
    return getObs(this);
  }

  beforeCommit(): DOMSyncTrack {
    this.ni = null;
    this.nd = undefined;
    if (!this.cm) this.wn = null;
    this.p?.beforeCommit();
    return { node: this.an ?? null, structural: false, written: false };
  }

  afterCommit(
    commit: Commit,
    track: DOMSyncTrack,
    structureChanged: boolean,
    isLocal: boolean,
    focusedNow: boolean
  ): boolean {
    if (commit.kitChanged) {
      syncStages(this);
      syncPtrCap(this);
      if (this.z & 2) mountTransfer(this);
    }
    if (this.ls?.active) {
      this.cp = mapCompositionCommit(
        this.ls,
        this.cp ?? null,
        commit,
        this.r,
        (a, f) => rng(this, a, f)
      );
      const target = this.ls.blockIndex;
      this.cf?.delete(target);
      const stale = this.cf?.size ? [...this.cf] : null;
      this.cf?.clear();
      if (target < 0 || !this.v.isPinned?.(target, 'composition') || stale) {
        syncCompositionPin(this.v, target);
      }
      if (stale) for (const i of stale) repair(this, i);
    }
    const origin = commit.meta.origin ?? '';
    if (origin !== 'dom:selection' && this.z & 2) pinEdge(this, selOf(this));
    const baseShouldSync =
      (commit.selectionChanged || structureChanged) &&
      origin !== 'dom:selection' &&
      origin !== 'footnote:focus-definition' &&
      (isLocal || structureChanged || !isVirtualHideSuppressed(this.e));
    const nativeNoSync =
      Boolean(this.cm) &&
      !commit.sessionSwapped &&
      !commit.kitChanged &&
      commit.docChanged &&
      commit.steps.length > 0 &&
      commit.steps.every(
        (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
      ) &&
      !track.written &&
      !track.structural;
    if (this.p) {
      this.ds = true;
      return this.p.afterCommit(
        commit,
        track,
        structureChanged,
        baseShouldSync,
        nativeNoSync,
        focusedNow
      );
    }
    if (!baseShouldSync) return false;
    this.ds = true;
    if (!nativeNoSync) syncSel(this, false);
    return true;
  }

  onFocusIn(): void {
    const woke = !(this.z & 2);
    this.wake();
    if (woke) {
      const fns = this.te?.get('focusin');
      if (fns) {
        const ev = new (this.d.defaultView?.Event ?? Event)('focusin');
        for (const fn of fns) fn(ev);
      }
    }
    scrollVv(this);
    if (!ptrPressed(this) && this.p?.claim(false)) syncSel(this, true);
  }

  onSessionSwapped(): void {
    resetAll(this);
    this.tr?.onSessionSwapped();
  }

  syncView(focusedNow: boolean): boolean {
    return this.p ? this.p.sync(focusedNow) : (syncSel(this), true);
  }

  updateHandlers(patch: Partial<MountOptions>): void {
    this.o = { ...this.o, ...patch };
    if ('stages' in patch) syncStages(this);
  }

  updateReadOnly(next: boolean): void {
    this.ro = next;
    if (next) {
      this.rc?.();
      this.rc = undefined;
      resetAll(this);
    }
  }
}
