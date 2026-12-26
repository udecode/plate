import {
  facet,
  isElementNode,
  isTextNode,
  pathEquals,
  slotFacet,
  type TextSelection,
} from '../../core';
import { clampOffset, elOf, getAttr, isNode } from '../dom-tree';
import {
  comparePoints,
  findEnclosingBlockEl,
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection,
  lineBounds,
  nextSiblingPath,
  orderedSelectionPoints,
} from '../input-helpers';
import { getComposedEventTarget } from '../observer';
import { createDesktopDragTracker, posAtCoords } from '../pointer';
import { restoreUnlockedInlineVoids } from '../selection-writes';
import type { Listener } from '../stages';
import { finishRejected } from './composition';
import * as C from './core.internal';
import type { InputCore } from './core.internal';
import { firstBlockLeaf } from './model-edit';
import { isObjectBlock } from './object-selection';

const SEMANTIC_CLICK_ATTRS = [
  'data-comment-id',
  'data-suggestion-id',
  'data-semantic-link',
] as const;

export function createPointerListeners(c: InputCore): readonly Listener[] {
  const index = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    return isNode(t) ? findEnclosingBlockEl(c.el, t)?.__edBlockIdx : undefined;
  };
  const hitEvent = (e: MouseEvent) =>
    posAtCoords(c.el, c.blk, e.clientX, e.clientY);

  c.drag = createDesktopDragTracker(
    (e, down) => {
      const pt =
        C.projectedSel(c) ||
        c.el.querySelector(
          '[data-editor-content-root-key],[data-editor-root-structure="set"]'
        )
          ? null
          : hitEvent(e);
      if (!pt || !down) return pt;
      const sel = C.selection(c);
      const [a, b] =
        sel && !isCollapsedSelection(sel) ? orderedSelectionPoints(sel) : [];
      return C.voidAt(c, pt) ||
        (a && b && comparePoints(pt, a) >= 0 && comparePoints(pt, b) <= 0)
        ? null
        : pt;
    },
    (a, b) => C.commitSel(c, c.rng(a, b), true)
  );

  const onWinPointer = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    const hit = isNode(t) && C.inEditable(c, t);
    const touch = (ev as PointerEvent).pointerType === 'touch';
    if (ev.type === 'pointerdown') {
      if (hit) {
        c.pin = null;
        finishRejected(c, false, false);
      }
      c.pFoc = hit ? (touch ? 2 : 1) : 0;
      return;
    }
    c.drag.clear();
    const activeHit = ev.type !== 'pointercancel' && hit;
    c.pFoc = activeHit && touch && c.pFoc === 2 ? 1 : 0;
    if (
      activeHit &&
      ev.isTrusted &&
      !ev.defaultPrevented &&
      !C.projectedSel(c) &&
      !C.feats(c).mountPointer &&
      c.ed.state.selection?.kind !== 'node'
    ) {
      c.imp();
      const s = C.selection(c);
      if (
        s &&
        C.isVoidCaret(c, s) &&
        C.inlineAt(c, s.focus) &&
        !elOf(t)?.closest?.('[data-editor-void]')
      ) {
        const after = c.adj(s.focus, true);
        if (after?.path[0] === s.focus.path[0]) {
          C.commitSel(c, c.rng(after), true);
        }
      }
    }
  };

  const onEd = (ev: string, fn: EventListener): Listener => [c.el, ev, fn];
  const onDoc = (ev: string, fn: EventListener): Listener => [c.doc, ev, fn];

  return [
    onEd('blur', () => {
      c.pFoc = 0;
      c.tClick = null;
      restoreUnlockedInlineVoids(c.el);
      finishRejected(c, false, false);
      if (!c.lease.active) C.clearNodeIme(c);
    }),
    onEd('click', (ev) => {
      c.pFoc = 0;
      const target = getComposedEventTarget(ev);
      if (C.isForeign(c, target)) return;
      if (ev.isTrusted && !ev.defaultPrevented) {
        if (C.feats(c).requireModelInput?.(c.ed)) c.imp();
        if (
          !c.ro &&
          !c.lease.active &&
          C.isFocused(c) &&
          !C.domSel(c)?.rangeCount &&
          !c.ed.state.selection
        ) {
          const pt =
            hitEvent(ev as MouseEvent) ?? firstBlockLeaf(c.blk(0), [0]);
          if (pt) C.commitSel(c, c.rng(pt), true);
        }
      }
      if (
        c.ed.state.selection?.kind === 'node' &&
        !ev.defaultPrevented &&
        !elOf(target)?.closest?.(
          'button,[contenteditable="false"],[data-editor-void]'
        )
      ) {
        const next = C.readSelection(c);
        if (next && !C.voidAt(c, next.focus)) C.commitSel(c, next);
      }
      if (!c.opt.onSemanticClick) return;
      for (let el = elOf(target); el && el !== c.el; el = el.parentElement) {
        for (const attrName of SEMANTIC_CLICK_ATTRS) {
          const attrValue = getAttr(el, attrName);
          if (attrValue != null) {
            c.opt.onSemanticClick({
              attrName,
              attrValue,
              element: el,
              event: ev as MouseEvent,
            });
            return;
          }
        }
      }
    }),
    onEd('dragend', () => {
      c.dragSrc = undefined;
    }),
    onEd('dragover', (ev) => {
      if (
        c.dragSrc !== undefined ||
        (!c.ro &&
          !C.isForeignEv(c, ev) &&
          (ev as DragEvent).dataTransfer?.types.includes('Files') &&
          C.feats(c).getUploadSubmitFn?.(c.ed))
      ) {
        C.prevent(ev);
      }
    }),
    onEd('dragstart', (ev) => {
      if (c.drag.active() && !ev.defaultPrevented) {
        // native-override: cancel browser text drag triggered after pointermove writes selection past macOS drag delay
        C.prevent(ev);
        return;
      }
      if (c.opt.dragRuntime || facet(c.ed, slotFacet).has('dragRuntime')) {
        c.opt.dragSession?.handleDragStart(ev as DragEvent);
      } else if (!c.ro) c.dragSrc = index(ev);
    }),
    onEd('drop', (ev) => {
      const from = c.dragSrc;
      c.dragSrc = undefined;
      if (c.ro || ev.defaultPrevented || C.isForeignEv(c, ev)) return;
      const drag = ev as DragEvent;
      if (
        drag.dataTransfer?.files?.length &&
        C.feats(c).handleDroppedFilesUpload?.(
          c.ctx,
          ev,
          drag,
          drag,
          drag.dataTransfer.files
        )
      ) {
        return;
      }
      const to = index(ev);
      if (from === undefined || to === undefined || from === to) return;
      C.prevent(ev);
      c.ed.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], c.r), {
        origin: 'input:drop',
      });
    }),
    onEd('focus', () => {
      c.obs.noteFocus();
      const pressed = C.isPtrPressed(c);
      c.pFoc = 0;
      if (pressed) return;
      const shown = C.readSelection(c);
      if (shown && !isCollapsedSelection(shown)) c.imp();
      else c.sync(undefined, true, c.peers?.parkedText() ?? null);
    }),
    onEd('mousedown', (ev) => {
      c.tClick = null;
      finishRejected(c, false, false);
      if (ev.defaultPrevented || c.lease.active) return;
      if (!C.feats(c).mountPointer) c.peers?.onMouseDown();
      C.feats(c).handleCodeBlockPointerDown?.(c.ctx, ev, ev as MouseEvent);
      const me = ev as MouseEvent;
      const targetEl = elOf(getComposedEventTarget(ev));
      if (
        !ev.defaultPrevented &&
        me.button === 0 &&
        me.detail >= 3 &&
        !(me.shiftKey || me.ctrlKey || me.metaKey || me.altKey) &&
        targetEl?.isContentEditable &&
        C.inEditable(c, targetEl)
      ) {
        c.tClick = hitEvent(me);
      }
    }),
    onDoc('mouseup', (ev) => {
      const pt = c.tClick;
      c.tClick = null;
      const me = ev as MouseEvent;
      const dom = C.domSel(c);
      if (
        !pt ||
        ev.defaultPrevented ||
        c.lease.active ||
        me.button !== 0 ||
        me.detail < 3 ||
        (!c.ro && !C.isFocused(c)) ||
        (dom && !dom.isCollapsed)
      ) {
        return;
      }
      const leaf = c.at(pt.path);
      let sel: TextSelection | null = null;
      if (isTextNode(leaf) && leaf.text.includes('\n')) {
        const [start, end] = lineBounds(
          leaf.text,
          clampOffset(pt.offset, leaf.text.length)
        );
        sel = c.rng(
          { offset: start, path: pt.path },
          { offset: end, path: pt.path }
        );
      } else {
        const bp = c.bp(pt.path);
        const block = c.at(bp);
        if (isElementNode(block) && !C.isVoid(c, block)) {
          const nextBp = nextSiblingPath(bp);
          const nextBlock = c.at(nextBp);
          const nextStart =
            isElementNode(nextBlock) &&
            !C.isVoid(c, nextBlock) &&
            !c.ed.state.schema.element(nextBlock.type)?.isolating
              ? firstLeaf(nextBlock.children, nextBp)
              : null;
          sel = c.rng(
            firstLeaf(block.children, bp),
            nextStart && pathEquals(c.bp(nextStart.path), nextBp)
              ? nextStart
              : findLastLeafPoint(block, bp)
          );
        }
      }
      if (sel && !isCollapsedSelection(sel)) C.commitSel(c, sel, true);
    }),
    onEd('pointerdown', (ev) => {
      const target = getComposedEventTarget(ev);
      if (C.isForeign(c, target) || C.feats(c).mountPointer || C.isSetRoot(c)) {
        return;
      }
      c.peers?.onPointerDown();
      const i = index(ev);
      if (
        i != null &&
        !(ev as MouseEvent).button &&
        !ev.defaultPrevented &&
        !(target as Element | null)?.closest?.('[data-widget-content]')
      ) {
        const node = c.blk(i);
        if (isElementNode(node)) {
          if (isObjectBlock(c.ed, node)) {
            C.commitSel(c, C.objectSel(c, [i]));
            return;
          }
          if (C.isVoid(c, node)) {
            if (!c.ro) {
              C.prevent(ev);
              c.el.focus({ preventScroll: true });
            }
            C.commitSel(
              c,
              c.rng(firstLeaf(node.children, [i])),
              c.ro ? undefined : true
            );
            return;
          }
        }
      }
      c.drag.onDown(ev as PointerEvent);
    }),
    ...(['pointerdown', 'pointerup', 'pointercancel'] as const).map(
      (e) => [c.win ?? c.doc, e, onWinPointer, true] as const
    ),
    onDoc('pointermove', (ev) => {
      if (C.feats(c).mountPointer) return;
      if (C.projectedSel(c)) {
        c.drag.clear();
        return;
      }
      const t = getComposedEventTarget(ev);
      if (isNode(t) && !C.inEditable(c, t)) return;
      c.drag.onMove(ev as PointerEvent);
    }),
  ];
}
