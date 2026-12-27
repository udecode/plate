import { childrenGet, isTextNode, pathEquals, type Point } from '../../core';
import { isString } from '../../core/plugin-utils';
import { isComposingKeyEvent } from '../composing-key';
import { runEditableKeyDownHandler } from '../editable-keydown.internal';
import { isAltGraphEvent } from '../hotkey-match.internal';
import * as IH from '../input-helpers';
import { lineEdge, navigationPoint, resolveBounceFreeMotion } from '../motion';
import { getComposedEventTarget as evTarget } from '../observer';
import { usesAppleDOMHotkeys } from '../platform';
import { posAtCoords } from '../pointer';
import { modifyDOMSelection } from '../selection-writes';
import type { WidgetHoleHooks } from '../types';
import { historyKey } from './android';
import * as H from './host-accessors';
import * as DC from './host-delete-comp';
import { getCtx, runEdit, runHistory } from './host-edit-ops';
import { insertParaAt } from './host-model-edit';
import * as HS from './host-selection';

export const onKeyDown: H.EvFn = (h, raw) => {
  const ev = raw as KeyboardEvent;
  const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = ev;
  const keyLower = key?.toLowerCase() ?? '';
  h.wn = null;
  const plain = !altKey && !metaKey && !ctrlKey;
  const charKey = isString(key) && key.length === 1;
  const composingKey = isComposingKeyEvent(ev);
  const foreign = H.isForeign(h, evTarget(ev));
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
      if (h.ls?.active && isTrusted) DC.endComp(h, [h.ls.blockIndex]);
      HS.finishRejected(h);
      if (HS.canImport(h) && H.getObs(h).readSelection()) HS.importSel(h, true);
    }
    if (
      h.z & 16 &&
      key === 'Enter' &&
      plain &&
      !shiftKey &&
      Date.now() - (h.ce ?? 0) < 100
    ) {
      h.ce = 0;
      H.prevent(ev);
      return;
    }
    if (!h.ls?.active && !H.dp(ev)) h.p?.claim();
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
    (!foreign || (!H.dp(ev) && !h.ls?.active)) &&
    (h.z & 4 || runHistory(h, redo))
  ) {
    H.prevent(ev);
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
  const setRoot = H.isSetRoot(h);
  if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
    const blocks = childrenGet(h.u, h.r);
    const idx = setRoot ? H.activeSel(h)?.focus.path[0] : undefined;
    const last = idx === undefined ? blocks.at(-1) : blocks[idx];
    if (!last) return;
    H.prevent(ev);
    HS.commitSel(
      h,
      H.rng(
        h,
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
  const cur = H.uSel(h);
  const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
  const sel =
    isTrusted && cur?.kind === 'text' && horiz && !H.projectedSel(h)
      ? (H.readSelection(h) ?? H.selOf(h))
      : H.activeSel(h);
  const back = key === 'Backspace';
  const del = key === 'Delete';
  const delType = del ? 'deleteContentForward' : 'deleteContentBackward';
  const voidFocus = !!(sel && H.hasAnc(h, sel.focus, false));
  const collapsed = !!(sel && IH.isCollapsedSelection(sel));
  if (back || del) {
    if (h.ro || (sel && H.locked(h, sel))) {
      H.prevent(ev);
      return;
    }
    if (cur?.kind === 'node' || (collapsed && voidFocus)) {
      DC.handleSpecialEdit(h, ev, cur, sel, delType, '', true);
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
    if (!HS.inNodeIme(h)) {
      DC.handleSpecialEdit(h, ev, cur, sel, 'insertText', key, true);
    }
    return;
  }
  const f = H.feats(h);
  const objArrow = () =>
    f.objectArrow?.(getCtx(h), ev, cur, sel, (p) => H.bp(h, p));
  if (!sel) {
    objArrow();
    return;
  }
  if (!h.ro && !metaKey && !altKey) {
    if (
      key === 'Enter' &&
      !ctrlKey &&
      sel.focus.path.length === 2 &&
      voidFocus
    ) {
      H.prevent(ev);
      HS.txSync(
        h,
        (tx) => insertParaAt(h, tx, [sel.focus.path[0] + 1]),
        'input:insertParagraph',
        true
      );
      return;
    }
    if (ctrlKey && key === 'o') {
      H.prevent(ev);
      h.u.tx(
        (tx) => {
          runEdit(h, sel, '\n', 'input:insertParagraph');
          tx.setSelection(sel);
        },
        { origin: 'input:insertParagraph' }
      );
      return;
    }
  }
  if (f.table?.handleTableKeyDown(getCtx(h), ev) || objArrow()) return;
  const navCommit = (pt: Point) =>
    HS.commitSel(
      h,
      H.rng(h, shiftKey ? sel.anchor : pt, pt),
      true,
      'input:navigation'
    );
  const navDir = plain && horiz ? key : null;
  if (navDir !== h.nv) {
    h.nv = navDir;
    h.n1 = null;
    h.n2 = null;
  }
  if (isNavKey && !setRoot && (shiftKey || collapsed)) {
    if (
      !h.ls?.active &&
      !ev.isComposing &&
      H.focused(h) &&
      !H.domSel(h)?.rangeCount &&
      !H.projectedSel(h)
    ) {
      HS.syncSel(h, true);
    }
    let next = navigationPoint(
      h.u,
      ev,
      sel.focus,
      (p, fwd) => H.adj(h, p, fwd),
      h.r,
      h.v.navigateVertical,
      (x, y) => posAtCoords(h.e, (i) => H.blk(h, i), x, y),
      h.v.getBlockElement,
      (p) => H.toDom(h, p)
    );
    if (next && navDir) {
      next = resolveBounceFreeMotion(sel.focus, next, h.n2 ?? null, () =>
        H.adj(h, sel.focus, navDir === 'ArrowRight')
      );
      h.n2 = h.n1;
      h.n1 = sel.focus;
    }
    if (next) {
      H.prevent(ev);
      const win = h.d.defaultView;
      if (
        shiftKey &&
        collapsed &&
        win &&
        !h.e.dispatchEvent(
          new win.Event('selectstart', { bubbles: true, cancelable: true })
        )
      ) {
        return;
      }
      navCommit(next);
      return;
    }
  } else if (!setRoot && plain && (key === 'ArrowDown' || key === 'ArrowUp')) {
    const [s0, s1] = IH.orderedSelectionPoints(sel);
    const down = key === 'ArrowDown';
    (
      h.e as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
    ).__edWidgetHooks?.syncStaticWidgetNav?.(
      h.e,
      h.v.getBlockElement,
      (down ? s1 : s0).path[0],
      down ? 1 : -1
    );
  }
  if (metaKey && !h.ro && (del || back)) {
    H.prevent(ev);
    const dom = H.domSel(h);
    if (dom && collapsed) {
      modifyDOMSelection(
        dom,
        'extend',
        del ? 'forward' : 'backward',
        'lineboundary'
      );
    }
    DC.runRemove(
      h,
      H.readSelection(h) ?? sel,
      del ? 'deleteSoftLineForward' : 'deleteSoftLineBackward'
    );
    return;
  }
  if (lineKey || key === 'Home' || key === 'End') {
    h.pn = null;
    H.prevent(ev);
    const edge = lineEdge(
      h.u,
      H.domSel(h),
      sel.focus,
      H.bel(h, sel.focus.path[0]),
      key === 'End' || keyLower === 'e',
      (p, fwd) => H.adj(h, p, fwd),
      (p) => H.bp(h, p),
      h.r
    );
    if (edge) navCommit(edge);
    else HS.importSel(h);
    return;
  }
  if (!h.ro && plain) {
    const desktop = !(h.z & 8) && !h.ls?.active && !composingKey;
    if (
      key === 'Enter' &&
      (desktop ? shiftKey || !voidFocus : !isTrusted && !voidFocus)
    ) {
      DC.runInsertBreak(h, sel, shiftKey, ev);
    } else if (back || del) {
      let struct = false;
      if (desktop && !shiftKey) {
        if (!collapsed) struct = true;
        else {
          const p = sel.focus;
          const leaf = H.at(h, p.path);
          if (!isTextNode(leaf)) struct = true;
          else if (p.offset === (del ? leaf.text.length : 0)) {
            const other = H.adj(h, p, del);
            struct =
              !other ||
              !pathEquals(H.bp(h, other.path), H.bp(h, p.path)) ||
              voidFocus ||
              H.hasAnc(h, other, false) ||
              H.inlineAt(h, p) ||
              H.inlineAt(h, other);
          }
        }
      }
      if (struct || (!isTrusted && !voidFocus)) {
        H.prevent(ev);
        DC.runRemove(h, sel, delType);
      }
    }
  }
};

export const onKeyUp: H.EvFn = (h, ev) => {
  const ke = ev as KeyboardEvent;
  const k = H.uSel(h)?.kind;
  const isArrow = isString(ke.key) && ke.key.startsWith('Arrow');
  if (k === 'grid' || (k === 'node' && isArrow)) HS.syncSel(h);
  else if (ke.shiftKey && isArrow) HS.importSel(h);
  const redo =
    h.z & 4 && !h.ls?.active && !h.ro
      ? historyKey(ke, Boolean(h.cu || h.pd))
      : undefined;
  if (ke.key === 'Control') h.cu = false;
  if (redo !== undefined) {
    H.clearKey(h);
    runHistory(h, redo);
  } else if (h.pd && ke.key === 'Backspace') h.pd();
};
