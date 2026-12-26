import * as C from '../../core';
import { unwrapParentEditor } from '../../core/commit-pipeline';
import { isString } from '../../core/plugin-utils';
import * as TX from '../../core/tx-utils';
import { elOf, getAttr } from '../dom-tree';
import { isOwnedBlockVoidContentNode } from '../editing-host';
import type { HostDispatcher } from '../host/dispatcher';
import type { CompositionLeaseState } from '../ime-runtime';
import * as IH from '../input-helpers';
import { removeInlineAndMergeSiblings, textBlockPath } from '../motion';
import * as OB from '../observer';
import { getActiveElement, isIOSBrowser } from '../platform';
import { toDOMPoint } from '../reconciler';
import * as SW from '../selection-writes';
import type { bindEditorStages } from '../stages';
import type * as T from '../types';
import { watchKeyboard } from './android';
import { inputFeatures } from './features';
import { fromDOMPoint, getDeco } from './points';
import type { Transfer, TransferMount } from './transfer';

export type ControllerOptions = T.MountOptions &
  TransferMount['options'] & {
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
  readonly observer: OB.DOMObserver;
  readonly onFocusIn: () => void;
  readonly onSessionSwapped: () => void;
  readonly syncSelectionToDOM: (
    track?: T.DOMSyncTrack,
    forceResetRanges?: boolean | 'repaint',
    overrideSel?: C.TextSelection | null
  ) => void;
  readonly syncView: (focused: boolean) => boolean;
  readonly updateHandlers: (patch: Partial<T.MountOptions>) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
}

export interface Witness {
  readonly data: string;
  readonly exp: string;
  readonly sel: C.TextSelection;
  readonly tn: Text;
}

export type EvFn = (h: Host, ev: Event) => void;

export abstract class Host {
  declare d: Document;
  declare deferComp: (i: number) => void;
  declare e: HTMLElement;
  declare isComposing: () => boolean;
  declare o: ControllerOptions;
  declare p?: ReturnType<
    NonNullable<T.MountOptions['peerViews']>['createController']
  >;
  declare r: string | undefined;
  declare ro: boolean;
  declare s: T.ForeignSurfaceRegistry;
  declare syncSelectionToDOM: InputControllerHandle['syncSelectionToDOM'];
  declare u: C.Editor;
  declare v: T.MountedBlockSlotView;
  declare w: HostDispatcher;
  declare z: number;
  declare an?: Node | null;
  declare cap?: EventListenerObject;
  declare cb?: string;
  declare cd?: string;
  declare ce?: number;
  declare cf?: Set<number>;
  declare cj?: Set<number> | null;
  declare cm?: boolean;
  declare cp?: C.TextSelection | null;
  declare cr?: boolean;
  declare ct?: string | null;
  declare cu?: boolean;
  declare cv?: boolean;
  declare cx?: TransferMount & Record<string, unknown>;
  declare da?: C.Point | null;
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
  declare n1?: C.Point | null;
  declare n2?: C.Point | null;
  declare nd?: () => void;
  declare ni?: C.TextSelection | null;
  declare nv?: 'ArrowLeft' | 'ArrowRight' | null;
  declare ob?: OB.DOMObserver;
  declare pd?: () => void;
  declare pf?: 0 | 1 | 2;
  declare pn?: C.Point | null;
  declare pp?: boolean;
  declare rc?: () => void;
  declare sb?: ReturnType<typeof bindEditorStages>;
  declare ss?: C.TextSelection | null;
  declare tc?: C.Point | null;
  declare te?: Map<string, EventListener[]>;
  declare tm?: ReturnType<typeof setTimeout>;
  declare to?: Array<() => void>;
  declare tr?: Transfer;
  declare un?: boolean;
  declare wn?: Witness | null;
  declare ws?: boolean;
  abstract dispatch(ev: Event): boolean;
  abstract wake(asPtr?: boolean): boolean;
}

export const IME_STYLE = 'position:fixed;pointer-events:none;';

const UA_CACHE =
  /*#__PURE__*/
  new WeakMap<Document, { flags: number; ua: string }>();

export const uaFlags = (doc: Document) => {
  const ua = doc.defaultView?.navigator?.userAgent ?? '';
  const hit = UA_CACHE.get(doc);
  if (hit && hit.ua === ua) return hit.flags;
  const and = /Android/i.test(ua);
  const flags =
    (and ? 4 : 0) |
    (and || isIOSBrowser(doc) ? 8 : 0) |
    (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua) ? 16 : 0);
  UA_CACHE.set(doc, { flags, ua });
  return flags;
};

export const prevent = (ev: Event) => {
  // native-override: model owns non-witness edits, structural deletes, and prevented gestures
  ev.preventDefault();
};
export const dp = (ev: Event) => ev.defaultPrevented;

export const uSel = (h: Host) => h.u.state.selection;
export const sc = (h: Host) => h.u.state.schema;
export const domSel = (h: Host) => SW.getSelectionForEditable(h.e);
export const feats = (h: Host) => inputFeatures(h.u);
export const bel = (h: Host, i: number) => h.v.getBlockElement(i);
export const at = (h: Host, p: C.Path) => C.nodeGet(h.u, p, h.r);
export const blk = (h: Host, i: number) => C.blockAt(h.u, i, h.r);
export const txNode = (h: Host, tx: C.Transaction, p: C.Path) =>
  C.getNodeAtDoc(tx.getValue(), p, h.r);
export const dropAt = (h: Host, tx: C.Transaction, p: C.Path) => {
  const [par, idx] = TX.parentAndIndex(p);
  tx.removeNodes(par, idx, 1, h.r);
};
export const isVoid = (h: Host, n: unknown) =>
  C.isElementNode(n) && sc(h).isVoid(n);
export const isRoNode = (h: Host, n: C.ElementNode) =>
  sc(h).getElementBehavior(n).readOnly;
export const isNodeSel = (
  s: C.Selection | null | undefined
): s is Extract<C.Selection, { kind: 'node' }> => s?.kind === 'node';
const fromDom = (h: Host, n: Node | null, o: number) =>
  fromDOMPoint(h.e, (i) => blk(h, i), n, o);
export const decoDel = (
  h: Host,
  s: C.TextSelection,
  fwd: boolean,
  word: boolean
) => getDeco()?.del(h.v.getBlockElement, (i) => blk(h, i), s, fwd, word);
export const scrollVv = (h: Host) => {
  if (!h.kb) h.kb = watchKeyboard(h.e, h.o.scrollContainer);
  h.kb?.reveal();
};
export const parentOf = (p: C.Path) => p.slice(0, -1);
export const paraType = (h: Host) =>
  sc(h).element('p') && !sc(h).element('paragraph') ? 'p' : 'paragraph';
export const makePara = (h: Host, text = '', id?: string): C.Descendant => ({
  ...(id ? { id } : {}),
  children: [{ text }],
  type: paraType(h),
});
export const firstBlockLeaf = (
  n: C.Descendant | null | undefined,
  p: C.Path
): C.Point | null =>
  C.isElementNode(n) ? IH.firstLeafPoint(n.children, p) : null;
export const rng = (
  h: Host,
  anchor: C.Point,
  focus = anchor
): C.TextSelection => ({
  anchor,
  focus,
  kind: 'text',
  ...TX.optRoot(h.r),
});
export const setPt = (h: Host, tx: C.Transaction, p: C.Point, f = p) =>
  tx.setSelection(rng(h, p, f));
export const objSel = (h: Host, path: C.Path) => ({
  anchorPath: path,
  focusPath: path,
  kind: 'node' as const,
  mode: 'object' as const,
  paths: [path],
  ...TX.optRoot(h.r),
});
export const bp = (h: Host, p: C.Path, tx?: C.Transaction): C.Path =>
  textBlockPath(
    p,
    (path) => (tx ? txNode(h, tx, path) : at(h, path)),
    sc(h).isInline
  );
export const adj = (h: Host, p: C.Point, fwd: boolean): C.Point | null => {
  const path = [...p.path];
  while (path.length) {
    path[path.length - 1] += fwd ? 1 : -1;
    const n = (path.at(-1) ?? 0) < 0 ? null : at(h, path);
    if (n) {
      return fwd
        ? C.isTextNode(n)
          ? { offset: 0, path }
          : IH.firstLeafPoint(n.children, path)
        : IH.findLastLeafPoint(n, path);
    }
    path.pop();
  }
  return null;
};
export const isSetRoot = (h: Host) =>
  getAttr(h.e, 'data-editor-root-structure') === 'set';
export const focused = (h: Host) => getActiveElement(h.d) === h.e;
export const selOf = (h: Host): C.TextSelection | null => {
  const s = uSel(h);
  return s?.kind === 'text' && IH.selectionRoot(s) === h.r ? s : null;
};
export const toDom = (h: Host, p: C.Point) =>
  toDOMPoint(h.v, p, null, (i) => blk(h, i));
export const repair = (h: Host, i: number) => {
  const b = blk(h, i);
  if (b) h.o.repairBlock(i, b);
};
export const leafMarks = (n: C.Descendant | null | undefined) => {
  const m = C.isTextNode(n) ? TX.extractLeafMarks(n) : null;
  return m && Object.keys(m).length ? m : null;
};
export const hasAnc = (h: Host, p: C.Point, checkRo: boolean) => {
  for (let i = 1; i <= p.path.length; i += 1) {
    const n = at(h, p.path.slice(0, i));
    if (C.isElementNode(n) && (checkRo ? isRoNode(h, n) : sc(h).isVoid(n))) {
      return true;
    }
  }
  return false;
};
export const locked = (h: Host, s: C.TextSelection) =>
  hasAnc(h, s.anchor, true) ||
  (!IH.isCollapsedSelection(s) && hasAnc(h, s.focus, true));
export const voidCaret = (h: Host, s: C.Selection | null | undefined) =>
  Boolean(
    s?.kind === 'text' &&
    IH.isCollapsedSelection(s) &&
    hasAnc(h, s.focus, false)
  );
export const inlineAt = (h: Host, p: C.Point) => {
  const n = at(h, parentOf(p.path));
  return C.isElementNode(n) && sc(h).isInline(n);
};
export const projectedSel = (h: Host) => {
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
export const isForeign = (h: Host, target: EventTarget | null) => {
  if (h.s.contains(target)) return true;
  const m =
    target !== h.e
      ? elOf(target)?.closest?.('input,textarea,select,[data-foreign-surface]')
      : null;
  return Boolean(m && m !== h.e && h.e.contains(m));
};
export const foreignEv = (h: Host, ev: Event) =>
  isForeign(h, OB.getComposedEventTarget(ev));
export const inEditable = (h: Host, node: Node | null) =>
  Boolean(
    node &&
    h.e.contains(node) &&
    !IH.isInsideNestedEditorRoot(h.e, node) &&
    (!h.s.contains(node) || isOwnedBlockVoidContentNode(h.e, node, h.s))
  );
export const targetPoints = (
  h: Host,
  ev: InputEvent
): readonly [C.Point, C.Point] | null => {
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
export const expandAtomic = (h: Host, s: C.TextSelection | null) =>
  s && !IH.isCollapsedSelection(s) ? (decoDel(h, s, true, false) ?? s) : s;
export const ptrPressed = (h: Host) =>
  h.pf === 1 ||
  Boolean(h.tr?.isPointerPressed()) ||
  Boolean(h.p?.isPointerPressed());
export const pinEdge = (h: Host, s: C.TextSelection | null) => {
  h.pn = s && !ptrPressed(h) && IH.isCollapsedSelection(s) ? s.focus : null;
};
export const clearKey = (h: Host) => {
  clearTimeout(h.tm);
  h.un = false;
  h.pd = undefined;
};
export const clearNodeIme = (h: Host) => {
  const host = h.ih;
  if (!host) return;
  if (h.hd) {
    for (const el of h.hd) el.style.opacity = '';
    h.hd = undefined;
  }
  h.ih = null;
  host.remove();
};
export const clearEditableSel = (h: Host) => {
  clearNodeIme(h);
  const dom = domSel(h);
  if (dom?.anchorNode && inEditable(h, dom.anchorNode)) {
    SW.clearDOMSelection(dom);
  }
};
export const canReplaceNode = (
  h: Host,
  sel: Extract<C.Selection, { kind: 'node' }>
) =>
  Boolean(
    sel.paths.length &&
    IH.selectionRoot(sel) === h.r &&
    !h.ro &&
    !isSetRoot(h) &&
    !h.o.nodeSelectionFocus &&
    !sel.paths.some((p) => hasAnc(h, { offset: 0, path: p }, true))
  );
export const remInline = (
  h: Host,
  tx: C.Transaction,
  p: C.Path,
  fb: C.Point
) => {
  const [par, idx] = TX.parentAndIndex(p);
  setPt(
    h,
    tx,
    removeInlineAndMergeSiblings({ root: h.r }, tx, par, idx, fb, true)
  );
};
export const matchesRuleTrigger = (
  trigger: unknown,
  data: string | null,
  force = false
) =>
  data === null ||
  force ||
  trigger === undefined ||
  trigger instanceof RegExp ||
  (isString(trigger)
    ? trigger === data
    : Array.isArray(trigger) && trigger.includes(data));

export const getObs = (h: Host): OB.DOMObserver => {
  if (!h.ob) {
    const ob = OB.createDOMObserver();
    if (!(h.z & 1)) ob.connect(h.e);
    h.ob = ob;
  }
  return h.ob;
};
export const writeDomSel = (
  h: Host,
  aN: Node,
  aO: number,
  fN: Node,
  fO: number,
  opts?: Parameters<OB.DOMObserver['writeSelection']>[4]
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
export const readSelection = (
  h: Host,
  pts = getObs(h).sample()
): C.TextSelection | null => {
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
    return C.isElementNode(m)
      ? rng(
          h,
          a,
          i < b.path[0]
            ? IH.findLastLeafPoint(m, [i])
            : IH.firstLeafPoint(m.children, [i])
        )
      : null;
  }
  if (same) {
    const assoc = SW.getRecordedSelectionAssoc(SW.getTreeForEditable(h.e));
    if (assoc !== undefined) return rng(h, { ...a, assoc });
  }
  return rng(h, a, b);
};
export const activeSel = (h: Host) => selOf(h) ?? readSelection(h);
