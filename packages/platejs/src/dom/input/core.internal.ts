import {
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
  type Point,
  type Selection as EditorSelection,
  type TextSelection,
  type Transaction,
} from '../../core';
import { unwrapParentEditor } from '../../core/commit-pipeline';
import { explicitRootOf } from '../../core/selection-root';
import { normalizeRoot } from '../../core/step-validate';
import { elOf, getAttr } from '../dom-tree';
import { isOwnedBlockVoidContentNode } from '../editing-host';
import type { CompositionLeaseState } from '../ime-runtime';
import {
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection,
  isInsideNestedEditorRoot,
} from '../input-helpers';
import { removeInlineAndMergeSiblings } from '../motion';
import { type DOMObserver, getComposedEventTarget } from '../observer';
import { getActiveElement } from '../platform';
import type { createDesktopDragTracker } from '../pointer';
import { toDOMPoint } from '../reconciler';
import {
  clearDOMSelection,
  getRecordedSelectionAssoc,
  getSelectionForEditable,
  getTreeForEditable,
} from '../selection-writes';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
} from '../types';
import { inputFeatures } from './features';
import { applyInputRulesAt, insertParagraphAt, parentOf } from './model-edit';
import { fromDOMPoint, getDeco } from './points';
import type { Transfer, TransferMount } from './transfer';

export type ControllerOptions = MountOptions &
  TransferMount['options'] & {
    readonly repairBlock: (index: number, block: Descendant) => void;
  };

/** Shared mutable runtime state for one mounted input controller. */
export interface InputCore {
  readonly adj: (p: Point, forward: boolean) => Point | null;
  anc?: Node | null;
  readonly android: boolean;
  readonly at: (p: Path) => Descendant | null;
  readonly blk: (i: number) => Descendant | null;
  readonly bp: (path: Path, tx?: Transaction) => Path;
  cancelRep?: () => void;
  cBuf: string;
  cData: string;
  readonly cDef: Set<number>;
  cEnd: number;
  commNat?: boolean;
  cPend?: TextSelection | null;
  cRej?: Set<number> | null;
  cRejVoid?: boolean;
  cRep?: boolean;
  cTerm?: string | null;
  ctrl?: boolean;
  ctx: TransferMount & Record<string, unknown>;
  dead?: boolean;
  readonly doc: Document;
  drag: ReturnType<typeof createDesktopDragTracker>;
  dragSrc?: number;
  readonly ed: Editor;
  readonly el: HTMLElement;
  readonly fs: ForeignSurfaceRegistry;
  imeHid: HTMLElement[];
  imeHost?: HTMLSpanElement | null;
  imp: (force?: boolean | Event) => void;
  inCmd?: boolean;
  readonly kb?: {
    readonly destroy: () => void;
    readonly reveal: () => void;
  } | null;
  readonly lease: CompositionLeaseState;
  readonly mobile: boolean;
  navDir?: 'ArrowLeft' | 'ArrowRight' | null;
  navP1?: Point | null;
  navP2?: Point | null;
  nDel?: () => void;
  nIns?: TextSelection | null;
  readonly obs: DOMObserver;
  readonly opt: ControllerOptions;
  pDel?: () => void;
  peers?: ReturnType<
    NonNullable<MountOptions['peerViews']>['createController']
  >;
  pFoc: 0 | 1 | 2;
  pin?: Point | null;
  pPaste?: boolean;
  readonly r: string | undefined;
  readonly rng: (anchor: Point, focus?: Point) => TextSelection;
  ro: boolean;
  readonly safari: boolean;
  sSel?: TextSelection | null;
  readonly sv: MountedBlockSlotView;
  sync: (
    track?: DOMSyncTrack,
    force?: boolean | 'repaint',
    override?: TextSelection | null
  ) => void;
  tClick?: Point | null;
  tmr?: ReturnType<typeof setTimeout>;
  tr?: Transfer;
  unid?: boolean;
  readonly win: (Window & typeof globalThis) | null;
  wSel?: boolean;
}

export const prevent = (ev: Event) => {
  // native-override: editor model handles or blocks this native input event
  ev.preventDefault();
};

export const domSel = (c: InputCore) => getSelectionForEditable(c.el);
export const feats = (c: InputCore) => inputFeatures(c.ed);
export const inRoot = (c: InputCore, s: unknown) =>
  normalizeRoot(explicitRootOf(s)) === c.r;
export const builtinCmd = (c: InputCore, name: string) =>
  c.ed.state.plugins.builtinCommands?.get(name);
export const isSetRoot = (c: InputCore) =>
  getAttr(c.el, 'data-editor-root-structure') === 'set';
export const projectedSel = (c: InputCore) => {
  const e = c.ed as {
    __externalTextHeldSelection?: boolean;
    __projectedViewSelection?: unknown;
  };
  return Boolean(
    e.__externalTextHeldSelection ||
    e.__projectedViewSelection ||
    (unwrapParentEditor(c.ed) as { __projectedViewSelection?: unknown })
      .__projectedViewSelection
  );
};
export const isFocused = (c: InputCore) => getActiveElement(c.doc) === c.el;
export const isForeign = (c: InputCore, target: EventTarget | null) => {
  if (c.fs.contains(target)) return true;
  const match =
    target !== c.el
      ? elOf(target)?.closest?.('input,textarea,select,[data-foreign-surface]')
      : null;
  return Boolean(match && match !== c.el && c.el.contains(match));
};
export const isForeignEv = (c: InputCore, ev: Event) =>
  isForeign(c, getComposedEventTarget(ev));
export const isReadOnlyEl = (c: InputCore, n: unknown) =>
  isElementNode(n) && c.ed.state.schema.getElementBehavior(n).readOnly;
const hasAnc = (c: InputCore, p: Point, fn: (n: unknown) => boolean) =>
  p.path.some((_, i) => fn(c.at(p.path.slice(0, i + 1))));
export const isLocked = (c: InputCore, p: Point) =>
  hasAnc(c, p, (n) => isReadOnlyEl(c, n));
export const locked = (c: InputCore, s: TextSelection) =>
  isLocked(c, s.anchor) || isLocked(c, s.focus);
export const inEditable = (c: InputCore, node: Node | null) =>
  Boolean(
    node &&
    c.el.contains(node) &&
    !isInsideNestedEditorRoot(c.el, node) &&
    (!c.fs.contains(node) || isOwnedBlockVoidContentNode(c.el, node, c.fs))
  );
export const targetPoints = (
  c: InputCore,
  event: InputEvent
): readonly [Point, Point] | null => {
  try {
    const t = event.getTargetRanges?.()[0];
    if (
      !t ||
      !inEditable(c, t.startContainer) ||
      !inEditable(c, t.endContainer)
    ) {
      return null;
    }
    const a = fromDOMPoint(c.el, c.blk, t.startContainer, t.startOffset);
    const b = fromDOMPoint(c.el, c.blk, t.endContainer, t.endOffset);
    return a && b ? [a, b] : null;
  } catch {
    return null;
  }
};
export const selection = (c: InputCore): TextSelection | null => {
  const sel = c.ed.state.selection;
  return sel?.kind === 'text' && inRoot(c, sel) ? sel : null;
};
export const insertPara = (
  c: InputCore,
  tx: Transaction,
  p: number | Path,
  text = ''
) =>
  insertParagraphAt(
    c.ed,
    c.r,
    tx,
    typeof p === 'number' ? [p] : p,
    c.rng,
    text
  );
export const isInline = (c: InputCore, n: unknown): n is ElementNode =>
  isElementNode(n) && c.ed.state.schema.isInline(n);
export const isVoid = (c: InputCore, n: unknown) =>
  isElementNode(n) && c.ed.state.schema.isVoid(n);
export const voidAt = (c: InputCore, p: Point) =>
  hasAnc(c, p, (n) => isVoid(c, n));
export const isVoidCaret = (
  c: InputCore,
  s: EditorSelection | null | undefined
): boolean =>
  Boolean(s?.kind === 'text' && isCollapsedSelection(s) && voidAt(c, s.focus));
export const inlineAt = (c: InputCore, p: Point) =>
  isInline(c, c.at(parentOf(p.path)));
export const objectSel = (c: InputCore, path: Path) => ({
  anchorPath: path,
  focusPath: path,
  kind: 'node' as const,
  mode: 'object' as const,
  paths: [path],
  ...(c.r ? { root: c.r } : {}),
});
export const toDom = (c: InputCore, p: Point) =>
  toDOMPoint(c.sv, p, null, c.blk);
export const repair = (c: InputCore, i: number) => {
  const block = c.blk(i);
  if (block) c.opt.repairBlock(i, block);
};
export const setCaret = (c: InputCore, tx: Transaction, pt: Point) =>
  tx.setSelection(c.rng(pt));
export const removeInlineAt = (
  c: InputCore,
  tx: Transaction,
  p: Path,
  fb: Point
) =>
  setCaret(
    c,
    tx,
    removeInlineAndMergeSiblings(
      { root: c.r },
      tx,
      parentOf(p),
      p.at(-1) ?? 0,
      fb,
      true
    )
  );
export const applyRules = (
  c: InputCore,
  point: Point,
  trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
  text = ''
) => applyInputRulesAt(c.ed, c.r, point, trigger, text);
export const expandAtomicSel = (c: InputCore, rawSel: TextSelection | null) =>
  rawSel && !isCollapsedSelection(rawSel)
    ? (getDeco()?.del(c.sv.getBlockElement, c.blk, rawSel, true, false) ??
      rawSel)
    : rawSel;
export const readSelection = (
  c: InputCore,
  pts = c.obs.sample()
): TextSelection | null => {
  if (!pts || !inEditable(c, pts.anchor[0]) || !inEditable(c, pts.focus[0])) {
    return null;
  }
  const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
  const a = fromDOMPoint(c.el, c.blk, aN, aO);
  const sameDom = aN === fN && aO === fO;
  const b = sameDom ? a : fromDOMPoint(c.el, c.blk, fN, fO);
  if (!a || !b) return null;
  if (isSetRoot(c) && a.path[0] !== b.path[0]) {
    const i = a.path[0];
    const m = c.blk(i);
    return isElementNode(m)
      ? c.rng(
          a,
          i < b.path[0] ? findLastLeafPoint(m, [i]) : firstLeaf(m.children, [i])
        )
      : null;
  }
  if (sameDom) {
    const assoc = getRecordedSelectionAssoc(getTreeForEditable(c.el));
    if (assoc !== undefined) return c.rng({ ...a, assoc });
  }
  return c.rng(a, b);
};
export const activeSel = (c: InputCore) => selection(c) ?? readSelection(c);
export const clearNodeIme = (c: InputCore) => {
  const host = c.imeHost;
  if (!host) return;
  const els = c.imeHid;
  c.imeHid = [];
  c.imeHost = null;
  for (const el of els) el.style.opacity = '';
  host.remove();
};
export const clearEditableSel = (c: InputCore) => {
  clearNodeIme(c);
  const dom = domSel(c);
  if (dom?.anchorNode && inEditable(c, dom.anchorNode)) clearDOMSelection(dom);
};
export const eraseEnvOf = (c: InputCore) =>
  [
    c.sv.getBlockElement,
    () => clearEditableSel(c),
    () => selection(c),
    c.rng,
  ] as const;
export const canReplaceNode = (
  c: InputCore,
  sel: Extract<EditorSelection, { kind: 'node' }>
) =>
  Boolean(
    sel.paths.length &&
    inRoot(c, sel) &&
    !c.ro &&
    !isSetRoot(c) &&
    !c.opt.nodeSelectionFocus &&
    !sel.paths.some((p) => isLocked(c, { offset: 0, path: p }))
  );
export const writeDomSel = (
  c: InputCore,
  aNode: Node,
  aOff: number,
  bNode: Node,
  bOff: number,
  opts?: { assoc?: -1 | 1; backward?: boolean; force?: boolean | 'repaint' }
) => {
  c.wSel = true;
  try {
    return c.obs.writeSelection(aNode, aOff, bNode, bOff, {
      ...opts,
      foreignSurfaces: c.fs,
    });
  } finally {
    c.wSel = false;
  }
};
export const isPtrPressed = (c: InputCore) =>
  c.pFoc === 1 ||
  Boolean(c.tr?.isPointerPressed()) ||
  Boolean(c.peers?.isPointerPressed());
export const commitSel = (
  c: InputCore,
  next: EditorSelection | null,
  syncForce?: boolean,
  origin = 'dom:selection'
) => {
  c.ed.tx((tx) => tx.setSelection(next), { origin, save: false });
  if (syncForce !== undefined) c.sync(undefined, syncForce);
};
export const txSync = (
  c: InputCore,
  fn: (tx: Transaction) => void,
  origin: string,
  opts?: { readonly force?: boolean; readonly save?: boolean }
) => {
  const committed = c.ed.tx(fn, {
    origin,
    ...(opts?.save === false ? { save: false } : {}),
  });
  if (committed) c.sync(undefined, opts?.force);
  return !!committed;
};
export const clearKey = (c: InputCore) => {
  clearTimeout(c.tmr);
  c.unid = false;
  c.pDel = undefined;
};
