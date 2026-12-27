import * as C from '../../core';
import { collectNodeText } from '../../core/node-query';
import { isString } from '../../core/plugin-utils';
import * as TF from '../../core/transfer-formats';
import { clampOffset, elOf, getAttr, isNode } from '../dom-tree';
import * as IH from '../input-helpers';
import { getComposedEventTarget as evTarget } from '../observer';
import { posAtCoords } from '../pointer';
import { restoreUnlockedInlineVoids } from '../selection-writes';
import * as H from './host-accessors';
import { getCtx, runCommand, runEdit } from './host-edit-ops';
import * as ME from './host-model-edit';
import * as HS from './host-selection';
import { isObjectBlock } from './object-selection';
import { isExcludedCopyBlock } from './points';

export const clearPtrOp = (h: H.Host) => {
  h.da = null;
  h.tc = null;
  h.mo?.();
  h.mo = undefined;
};

const evIdx = (h: H.Host, ev: Event) => {
  const t = evTarget(ev);
  return isNode(t) ? IH.findEnclosingBlockEl(h.e, t)?.__edBlockIdx : undefined;
};

const hitCoords = (h: H.Host, e: MouseEvent) =>
  posAtCoords(h.e, (i) => H.blk(h, i), e.clientX, e.clientY);

export const onWinPtr = (h: H.Host, ev: Event, hit: boolean) => {
  const t = evTarget(ev);
  const inside = hit && isNode(t) && H.inEditable(h, t);
  const touch = (ev as PointerEvent).pointerType === 'touch';
  if (ev.type === 'pointerdown') {
    if (inside) {
      h.pn = null;
      h.wn = null;
      HS.finishRejected(h, false, false);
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
    !H.dp(ev) &&
    !H.projectedSel(h) &&
    !H.feats(h).mountPointer &&
    H.uSel(h)?.kind !== 'node'
  ) {
    HS.importSel(h);
    const s = H.selOf(h);
    if (
      s &&
      H.voidCaret(h, s) &&
      H.inlineAt(h, s.focus) &&
      !elOf(t)?.closest?.('[data-editor-void]')
    ) {
      const after = H.adj(h, s.focus, true);
      if (after?.path[0] === s.focus.path[0]) {
        HS.commitSel(h, H.rng(h, after), true);
      }
    }
  }
};

const onDocMouseUp = (h: H.Host, ev: Event) => {
  const pt = h.tc;
  if (pt) clearPtrOp(h);
  const me = ev as MouseEvent;
  const dom = H.domSel(h);
  if (
    !pt ||
    H.dp(ev) ||
    h.ls?.active ||
    me.button ||
    me.detail < 3 ||
    (!h.ro && !H.focused(h)) ||
    (dom && !dom.isCollapsed)
  ) {
    return;
  }
  const leaf = H.at(h, pt.path);
  let sel: C.TextSelection | null = null;
  if (C.isTextNode(leaf) && leaf.text.includes('\n')) {
    const [s, e] = IH.lineBounds(
      leaf.text,
      clampOffset(pt.offset, leaf.text.length)
    );
    sel = H.rng(h, { offset: s, path: pt.path }, { offset: e, path: pt.path });
  } else {
    const p = H.bp(h, pt.path);
    const block = H.at(h, p);
    const schema = H.sc(h);
    if (C.isElementNode(block) && !schema.isVoid(block)) {
      const nbp = IH.nextSiblingPath(p);
      const nb = H.at(h, nbp);
      const ns =
        C.isElementNode(nb) &&
        !schema.isVoid(nb) &&
        !schema.element(nb.type)?.isolating
          ? IH.firstLeafPoint(nb.children, nbp)
          : null;
      sel = H.rng(
        h,
        IH.firstLeafPoint(block.children, p),
        ns && C.pathEquals(H.bp(h, ns.path), nbp)
          ? ns
          : IH.findLastLeafPoint(block, p)
      );
    }
  }
  if (sel && !IH.isCollapsedSelection(sel)) HS.commitSel(h, sel, true);
};

const onDocPtrMove = (h: H.Host, ev: Event) => {
  if (!h.da) return;
  const pe = ev as PointerEvent;
  if (H.projectedSel(h) || !(pe.buttons & 1)) {
    clearPtrOp(h);
    return;
  }
  const t = evTarget(ev);
  if (
    (isNode(t) && !H.inEditable(h, t)) ||
    Math.max(
      Math.abs(pe.clientX - (h.dx ?? 0)),
      Math.abs(pe.clientY - (h.dy ?? 0))
    ) < 3
  ) {
    return;
  }
  const f = hitCoords(h, pe);
  if (f) HS.commitSel(h, H.rng(h, h.da, f), true);
};

export const onFocus: H.EvFn = (h) => {
  H.getObs(h).noteFocus();
  const pressed = H.ptrPressed(h);
  h.pf = 0;
  if (pressed) return;
  const shown = H.readSelection(h);
  if (shown && !IH.isCollapsedSelection(shown)) HS.importSel(h);
  else HS.syncSel(h, true, h.p?.parkedText() ?? null);
};

export const onBlur: H.EvFn = (h) => {
  h.wn = null;
  h.pf = 0;
  clearPtrOp(h);
  restoreUnlockedInlineVoids(h.e);
  HS.finishRejected(h, false, false);
  if (!h.ls?.active) H.clearNodeIme(h);
};

export const onClick: H.EvFn = (h, ev) => {
  h.pf = 0;
  const target = evTarget(ev);
  if (H.isForeign(h, target)) return;
  if (!H.dp(ev)) {
    if (ev.isTrusted) {
      if (H.feats(h).requireModelInput?.(h.u)) HS.importSel(h);
      if (
        !h.ro &&
        !h.ls?.active &&
        H.focused(h) &&
        !H.domSel(h)?.rangeCount &&
        !H.uSel(h)
      ) {
        const pt =
          hitCoords(h, ev as MouseEvent) ?? H.firstBlockLeaf(H.blk(h, 0), [0]);
        if (pt) HS.commitSel(h, H.rng(h, pt), true);
      }
    }
    if (
      H.isNodeSel(H.uSel(h)) &&
      !elOf(target)?.closest?.(
        'button,[contenteditable="false"],[data-editor-void]'
      )
    ) {
      const next = H.readSelection(h);
      if (next && !H.hasAnc(h, next.focus, false)) HS.commitSel(h, next);
    }
  }
  if (!h.o.onSemanticClick) return;
  for (let el = elOf(target); el && el !== h.e; el = el.parentElement) {
    for (const attrName of [
      'data-comment-id',
      'data-suggestion-id',
      'data-semantic-link',
    ]) {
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

export const onMouseDown: H.EvFn = (h, ev) => {
  if (h.tc) clearPtrOp(h);
  HS.finishRejected(h, false, false);
  if (H.dp(ev) || h.ls?.active) return;
  const f = H.feats(h);
  if (!f.mountPointer) h.p?.onMouseDown();
  f.handleCodeBlockPointerDown?.(getCtx(h), ev, ev as MouseEvent);
  const me = ev as MouseEvent;
  const tEl = elOf(evTarget(ev));
  if (
    !H.dp(ev) &&
    !me.button &&
    me.detail >= 3 &&
    !(me.shiftKey || me.ctrlKey || me.metaKey || me.altKey) &&
    tEl?.isContentEditable &&
    H.inEditable(h, tEl)
  ) {
    const pt = hitCoords(h, me);
    if (pt) {
      clearPtrOp(h);
      h.tc = pt;
      h.mo = h.w.on('mouseup', (e) => onDocMouseUp(h, e));
    }
  }
};

export const onPointerDown: H.EvFn = (h, ev) => {
  const target = evTarget(ev);
  const pe = ev as PointerEvent;
  if (
    H.dp(ev) ||
    pe.button ||
    H.isForeign(h, target) ||
    H.feats(h).mountPointer ||
    H.isSetRoot(h)
  ) {
    return;
  }
  h.p?.onPointerDown();
  const i = evIdx(h, ev);
  const tEl = elOf(target);
  if (i != null && !tEl?.closest?.('[data-widget-content]')) {
    const node = H.blk(h, i);
    if (C.isElementNode(node)) {
      if (isObjectBlock(h.u, node)) {
        HS.commitSel(h, H.objSel(h, [i]));
        return;
      }
      if (H.sc(h).isVoid(node)) {
        if (!h.ro) {
          H.prevent(ev);
          h.e.focus({ preventScroll: true });
        }
        HS.commitSel(
          h,
          H.rng(h, IH.firstLeafPoint(node.children, [i])),
          h.ro ? undefined : true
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
          (chrome && chrome !== h.e && h.e.contains(chrome)))) ||
      pe.shiftKey ||
      pe.detail > 1 ||
      pe.pointerType === 'touch' ||
      H.projectedSel(h) ||
      h.e.querySelector(
        '[data-editor-content-root-key],[data-editor-root-structure="set"]'
      )
    )
  ) {
    const pt = hitCoords(h, pe);
    const sel = H.selOf(h);
    const [s0, s1] =
      sel && !IH.isCollapsedSelection(sel)
        ? IH.orderedSelectionPoints(sel)
        : [];
    if (
      pt &&
      !H.hasAnc(h, pt, false) &&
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
  h.da = anchor;
  h.dx = pe.clientX;
  h.dy = pe.clientY;
  if (anchor) {
    h.mo?.();
    h.mo = h.w.on('pointermove', (e) => onDocPtrMove(h, e));
  }
};

export const onDragStart: H.EvFn = (h, ev) => {
  if (h.da && !H.dp(ev)) H.prevent(ev);
  else if (h.o.dragRuntime || C.facet(h.u, C.slotFacet).has('dragRuntime')) {
    h.o.dragSession?.handleDragStart(ev as DragEvent);
  } else if (!h.ro) h.dr = evIdx(h, ev);
};

export const onDragOver: H.EvFn = (h, ev) => {
  if (
    h.dr !== undefined ||
    (!h.ro &&
      !H.foreignEv(h, ev) &&
      (ev as DragEvent).dataTransfer?.types.includes('Files') &&
      H.feats(h).getUploadSubmitFn?.(h.u))
  ) {
    H.prevent(ev);
  }
};

export const onDrop: H.EvFn = (h, ev) => {
  const from = h.dr;
  h.dr = undefined;
  if (h.ro || H.dp(ev) || H.foreignEv(h, ev)) return;
  const drag = ev as DragEvent;
  if (
    drag.dataTransfer?.files?.length &&
    H.feats(h).handleDroppedFilesUpload?.(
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
    H.prevent(ev);
    h.u.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], h.r), {
      origin: 'input:drop',
    });
  }
};

export const onPaste: H.EvFn = (h, ev) => {
  if (H.dp(ev) || H.foreignEv(h, ev)) return;
  const data = (ev as ClipboardEvent).clipboardData;
  if (!data) return;
  if (h.pp) {
    h.pp = false;
    TF.markPlainTextPaste(data);
  }
  H.prevent(ev);
  if (h.ro) return;
  const rawSel = H.activeSel(h);
  const sel = H.expandAtomic(h, rawSel);
  const f = H.feats(h);
  if (f.writeClipboardSelection && sel && sel !== rawSel) {
    HS.commitSel(h, sel, undefined, 'input:atomic-expand');
  }
  const upload =
    !TF.isPlainTextPaste(data) &&
    data.files?.length &&
    f.getUploadSubmitFn?.(h.u);
  const inserted = !!(upload
    ? upload(data.files, { replaceEmpty: true })
    : runCommand(h, 'insertData', data, 'clipboard:paste', (dt: any) => {
        const txt = dt?.getData
          ? String(dt.getData('text/plain') ?? '')
          : isString(dt?.text)
            ? dt.text
            : '';
        if (!txt) return false;
        if (!sel && !C.blockCount(h.u, h.r)) {
          return h.u.tx(
            (tx) => {
              tx.tags.add('paste');
              ME.insertParaAt(h, tx, [0], txt);
            },
            { merge: false, origin: 'clipboard:paste' }
          );
        }
        if (
          sel &&
          !TF.isPlainTextPaste(dt) &&
          ME.applyInputRules(h, sel.focus, 'paste', txt)
        ) {
          return true;
        }
        return (
          sel &&
          runEdit(
            h,
            sel,
            txt,
            'clipboard:paste',
            !IH.isCollapsedSelection(sel) &&
              !dt?.types &&
              !!dt?.getData?.('text/html')
          )
        );
      }));
  h.o.onPasteResult?.({ diagnostics: [], inserted });
  HS.syncSel(h);
};

export const onCopyCut: H.EvFn = (h, ev) => {
  const data = (ev as ClipboardEvent).clipboardData;
  const current = H.uSel(h);
  const rawSel = H.activeSel(h);
  const nodeSel =
    current?.kind === 'node' && current.paths.length ? current : null;
  if (
    !data ||
    H.dp(ev) ||
    H.foreignEv(h, ev) ||
    (!nodeSel && (!rawSel || IH.isCollapsedSelection(rawSel)))
  ) {
    return;
  }
  H.prevent(ev);
  const kept = nodeSel
    ? nodeSel.paths.filter(
        (p) => !(p.length === 1 && isExcludedCopyBlock(h.u, h.r, p[0]))
      )
    : null;
  if (kept && !kept.length) return;
  const sel = nodeSel ? rawSel : H.expandAtomic(h, rawSel);
  const writeCb = H.feats(h).writeClipboardSelection;
  if (writeCb) {
    const filtered =
      nodeSel && kept && kept.length !== nodeSel.paths.length
        ? { ...nodeSel, paths: kept }
        : null;
    const nextSel = filtered ?? (sel && sel !== rawSel ? sel : null);
    if (nextSel) HS.commitSel(h, nextSel, undefined, 'input:clipboard-scope');
    writeCb(h.u, data);
    if (filtered && nodeSel && ev.type !== 'cut') {
      HS.commitSel(h, nodeSel, undefined, 'input:clipboard-scope');
    }
  } else {
    let text = '';
    if (kept) text = kept.map((p) => collectNodeText(H.at(h, p))).join('\n');
    else if (sel) {
      const [a, b] = IH.orderedSelectionPoints(sel);
      for (
        let cur: C.Point | null = a, prev = a.path[0];
        cur;
        cur = H.adj(h, cur, true)
      ) {
        if (cur.path[0] > prev) {
          text += '\n'.repeat(cur.path[0] - prev);
          prev = cur.path[0];
        }
        const leaf = H.at(h, cur.path);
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
  if (ev.type === 'cut' && !h.ro) {
    if (kept) {
      HS.txSync(h, (tx) => ME.removeNodeSelInTx(h, tx, kept), 'clipboard:cut');
    } else if (sel) runEdit(h, sel, '', 'clipboard:cut');
  }
};
