import { childrenGet, type Point } from '../../core';
import { isString } from '../../core/plugin-utils';
import { isComposingKeyEvent } from '../composing-key';
import { isIdleEl } from '../dom-tree';
import { runEditableKeyDownHandler } from '../editable-keydown.internal';
import { isAltGraphEvent } from '../hotkey-match.internal';
import {
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../input-helpers';
import { lineEdge, navigationPoint, resolveBounceFreeMotion } from '../motion';
import { usesAppleDOMHotkeys } from '../platform';
import { posAtCoords } from '../pointer';
import { modifyDOMSelection } from '../selection-writes';
import type { WidgetHoleHooks } from '../types';
import { historyKey } from './android';
import { endComp, finishRejected, inNodeIme } from './composition';
import * as C from './core.internal';
import type { InputCore } from './core.internal';
import {
  handleSpecialEdit,
  isStructuralDeleteBoundary,
  runEdit,
  runHistory,
  runInsertBreak,
  runRemove,
} from './edit-ops';

export function handleKeyDown(
  c: InputCore,
  raw: Event,
  canImport: () => boolean
) {
  const event = raw as KeyboardEvent;
  const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = event;
  const keyLower = key?.toLowerCase() ?? '';
  const foreign = C.isForeignEv(c, event);
  const apple = usesAppleDOMHotkeys(event);
  c.pPaste =
    !foreign &&
    shiftKey &&
    metaKey === apple &&
    ctrlKey === !apple &&
    !isAltGraphEvent(event) &&
    (keyLower === 'v' || event.code?.toLowerCase() === 'keyv');
  const isNavKey = /^(Arrow|Home|End)/.test(key);
  const plain = !altKey && !metaKey && !ctrlKey;
  const charKey = isString(key) && key.length === 1;
  const composingKey = isComposingKeyEvent(event);
  if (!foreign) {
    if (!composingKey) {
      if (c.lease.active && isTrusted) endComp(c, [c.lease.blockIndex]);
      finishRejected(c);
      if (canImport() && c.obs.readSelection()) c.imp(true);
    }
    if (
      c.safari &&
      key === 'Enter' &&
      plain &&
      !shiftKey &&
      Date.now() - c.cEnd < 100
    ) {
      c.cEnd = 0;
      C.prevent(event);
      return;
    }
    if (!c.lease.active && !event.defaultPrevented) c.peers?.claim();
    if (
      runEditableKeyDownHandler(c.el, event, c.ed, c.ro, c.lease.active) ||
      (c.mobile && shiftKey && plain && charKey)
    ) {
      return;
    }
    if (isNavKey) {
      c.pin = null;
      c.peers?.openKeyGesture();
    }
    if (c.android && key === 'Control') c.ctrl = true;
    c.unid = c.android && (ctrlKey || c.ctrl) && key === 'Unidentified';
  }
  const redo = historyKey(event);
  if (
    !c.ro &&
    redo !== undefined &&
    (!foreign || (!event.defaultPrevented && !c.lease.active)) &&
    (c.android || runHistory(c, redo))
  ) {
    C.prevent(event);
    return;
  }
  if (foreign) return;
  const lineKey =
    ctrlKey &&
    !metaKey &&
    !altKey &&
    !c.android &&
    (keyLower === 'a' || keyLower === 'e') &&
    apple;
  const setRoot = C.isSetRoot(c);
  if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
    const blocks = childrenGet(c.ed, c.r);
    const idx = setRoot ? C.activeSel(c)?.focus.path[0] : undefined;
    const last = idx === undefined ? blocks.at(-1) : blocks[idx];
    if (!last) return;
    C.prevent(event);
    C.txSync(
      c,
      (tx) =>
        tx.setSelection(
          c.rng(
            idx === undefined
              ? firstLeaf(blocks)
              : firstLeaf(last.children, [idx]),
            findLastLeafPoint(last, [idx ?? blocks.length - 1])
          )
        ),
      'input:selectAll',
      { force: true, save: false }
    );
    return;
  }
  const current = c.ed.state.selection;
  const horizArrow = key === 'ArrowRight' || key === 'ArrowLeft';
  const sel =
    isTrusted && current?.kind === 'text' && horizArrow && !C.projectedSel(c)
      ? (C.readSelection(c) ?? C.selection(c))
      : C.activeSel(c);
  const back = key === 'Backspace';
  const del = key === 'Delete';
  const delType = (fwd: boolean) =>
    fwd ? 'deleteContentForward' : 'deleteContentBackward';
  const voidFocus = !!(sel && C.voidAt(c, sel.focus));
  const collapsed = !!(sel && isCollapsedSelection(sel));
  if (back || del) {
    if (c.ro || (sel && C.locked(c, sel))) {
      C.prevent(event);
      return;
    }
    if (current?.kind === 'node' || (collapsed && voidFocus)) {
      handleSpecialEdit(c, event, current, sel, delType(del), '', true);
      return;
    }
  }
  if (
    !c.ro &&
    current?.kind === 'node' &&
    !setRoot &&
    plain &&
    !composingKey &&
    charKey
  ) {
    if (!inNodeIme(c)) {
      handleSpecialEdit(c, event, current, sel, 'insertText', key, true);
    }
    return;
  }
  const objArrow = () =>
    C.feats(c).objectArrow?.(c.ctx, event, current, sel, c.bp);
  if (!sel) {
    objArrow();
    return;
  }
  if (!c.ro && !metaKey && !altKey) {
    if (
      key === 'Enter' &&
      !ctrlKey &&
      sel.focus.path.length === 2 &&
      voidFocus
    ) {
      C.prevent(event);
      C.txSync(
        c,
        (tx) => C.insertPara(c, tx, sel.focus.path[0] + 1),
        'input:insertParagraph',
        { force: true }
      );
      return;
    }
    if (ctrlKey && key === 'o') {
      C.prevent(event);
      c.ed.tx(
        (tx) => {
          runEdit(c, sel, '\n', 'input:insertParagraph');
          tx.setSelection(sel);
        },
        { origin: 'input:insertParagraph' }
      );
      return;
    }
  }
  if (C.feats(c).table?.handleTableKeyDown(c.ctx, event) || objArrow()) return;
  const navCommit = (pt: Point) =>
    C.commitSel(
      c,
      c.rng(shiftKey ? sel.anchor : pt, pt),
      true,
      'input:navigation'
    );
  const navDir = plain && horizArrow ? key : null;
  if (navDir !== c.navDir) {
    c.navDir = navDir;
    c.navP1 = null;
    c.navP2 = null;
  }
  if (isNavKey && !setRoot && (shiftKey || collapsed)) {
    if (
      !c.lease.active &&
      !event.isComposing &&
      C.isFocused(c) &&
      !C.domSel(c)?.rangeCount &&
      !C.projectedSel(c)
    ) {
      c.sync(undefined, true);
    }
    let next = navigationPoint(
      c.ed,
      event,
      sel.focus,
      c.adj,
      c.r,
      c.sv.navigateVertical,
      (x, y) => posAtCoords(c.el, c.blk, x, y),
      c.sv.getBlockElement,
      (p) => C.toDom(c, p)
    );
    if (next && navDir) {
      next = resolveBounceFreeMotion(sel.focus, next, c.navP2 ?? null, () =>
        c.adj(sel.focus, navDir === 'ArrowRight')
      );
      c.navP2 = c.navP1;
      c.navP1 = sel.focus;
    }
    if (next) {
      C.prevent(event);
      if (
        shiftKey &&
        collapsed &&
        c.win &&
        !c.el.dispatchEvent(
          new c.win.Event('selectstart', { bubbles: true, cancelable: true })
        )
      ) {
        return;
      }
      navCommit(next);
      return;
    }
  } else if (!setRoot && plain && (key === 'ArrowDown' || key === 'ArrowUp')) {
    const [start, end] = orderedSelectionPoints(sel);
    const down = key === 'ArrowDown';
    (
      c.el as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
    ).__edWidgetHooks?.syncStaticWidgetNav?.(
      c.el,
      c.sv.getBlockElement,
      (down ? end : start).path[0],
      down ? 1 : -1
    );
  }
  if (metaKey && !c.ro && (del || back)) {
    C.prevent(event);
    const dom = C.domSel(c);
    if (dom && collapsed) {
      modifyDOMSelection(
        dom,
        'extend',
        del ? 'forward' : 'backward',
        'lineboundary'
      );
    }
    runRemove(
      c,
      C.readSelection(c) ?? sel,
      del ? 'deleteSoftLineForward' : 'deleteSoftLineBackward'
    );
    return;
  }
  if (lineKey || key === 'Home' || key === 'End') {
    c.pin = null;
    C.prevent(event);
    const edge = lineEdge(
      c.ed,
      C.domSel(c),
      sel.focus,
      c.sv.getBlockElement(sel.focus.path[0]),
      key === 'End' || keyLower === 'e',
      c.adj,
      c.bp,
      c.r
    );
    if (edge) navCommit(edge);
    else c.imp();
    return;
  }
  if (!c.ro && plain) {
    const desktop = !c.mobile && !c.lease.active && !composingKey;
    if (
      key === 'Enter' &&
      (desktop ? shiftKey || !voidFocus : !isTrusted && !voidFocus)
    ) {
      runInsertBreak(c, sel, shiftKey, event);
    } else if (
      (back || del) &&
      ((desktop && !shiftKey && isStructuralDeleteBoundary(c, sel, del)) ||
        (!isTrusted && !voidFocus))
    ) {
      C.prevent(event);
      runRemove(c, sel, delType(del));
    }
  }
}

export function handleKeyUp(c: InputCore, ev: Event) {
  const ke = ev as KeyboardEvent;
  const k = c.ed.state.selection?.kind;
  const isArrow = isString(ke.key) && ke.key.startsWith('Arrow');
  if (k === 'grid' || (k === 'node' && isArrow)) c.sync();
  else if (ke.shiftKey && isArrow) c.imp();
  const redo =
    c.android && !c.lease.active && !c.ro
      ? historyKey(ke, Boolean(c.ctrl || c.pDel))
      : undefined;
  if (ke.key === 'Control') c.ctrl = false;
  if (redo !== undefined) {
    C.clearKey(c);
    runHistory(c, redo);
  } else if (c.pDel && ke.key === 'Backspace') c.pDel();
}

export function handleDocKeyDown(
  c: InputCore,
  ev: Event,
  canImport: () => boolean
) {
  c.pFoc = 0;
  if (
    c.ro &&
    (ev.target === c.doc || isIdleEl(ev.target, c.doc)) &&
    C.readSelection(c)
  ) {
    handleKeyDown(c, ev, canImport);
  }
}
