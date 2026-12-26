import * as C from '../core';
import * as CP from '../core/commit-pipeline';
import { isObj, isString } from '../core/plugin-utils';
import { resolveSelectionRoot } from '../core/selection-root';
import { normalizeRoot } from '../core/step-validate';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';
import * as DT from './dom-tree';
import * as DG from './drag-registry';
import { isEditableFocusedElement, isOwnEditableActive } from './editing-host';
import { comparePoints, findEnclosingBlockEl } from './input-helpers';
import { fromDOMPoint } from './input/controller';
import { bindSessionHostPort, forwardParentPort } from './input/parent-port';
import * as MS from './mount-scroll';
import type { MountCtx } from './mount-visual';
import { posAtCoords } from './pointer';

const NOOP = () => {};
const isRange = (v: unknown): v is C.TextSelection =>
  isRangeLike(v) && isPointLike(v.anchor) && isPointLike(v.focus);
const findByKey = (scope: HTMLElement, value: string | number) => {
  const k = String(value).replace(/["\\]/g, '\\$&');
  return (
    scope.querySelector<HTMLElement>(
      `[${DT.ATTR_NODE_KEY}="${k}"],[data-node-key="${k}"]`
    ) ?? scope.querySelector<HTMLElement>(`[${DT.ATTR_WIDGET_KEY}="${k}"]`)
  );
};

type MountHostPort = C.DOMHostPortApi & {
  readonly drag: DG.DOMDragPortApi;
  readonly redrawBlocks: (keys?: ReadonlyArray<string | number>) => void;
};

export function createMountHostPort(m: MountCtx) {
  const { blockAt, editable, editor, root, slotView } = m;
  const doc = editable.ownerDocument;
  const isMainRoot = root === undefined;
  const isSubView = Boolean(m.parentEditor);
  const getRo = () => m.ro;
  const syncSel: DG.MountedViewEntry['syncSelectionToDOM'] = (t, f) =>
    m.inputController.syncSelectionToDOM(t, f);
  const views = () => DG.getMountedViewsForEditor(editor);
  const isViewFocused = (v: DG.MountedViewEntry) =>
    isEditableFocusedElement(v.editable);
  const nodePath = (target: unknown, r?: string) =>
    Array.isArray(target)
      ? (target as C.Path)
      : C.nodesPath(editor, target as C.Descendant | C.NodeKey, r ?? 'main');

  const findDOMNodeInView = (v: DG.MountedViewEntry, target: unknown) => {
    if (isString(target) || typeof target === 'number') {
      const el = findByKey(v.editable, target);
      if (el) return el;
    }
    const p = nodePath(target, v.root);
    const blk = p?.length ? v.getBlockElement(p[0]) : null;
    if (!blk || !p) return null;
    let key: C.NodeKey | string | null | false | undefined;
    if (p.length > 1) {
      const node = C.nodeGet(editor, p, v.root);
      if (!node) return null;
      key = C.nodeKey(editor, node, v.root);
    } else {
      key =
        !DT.hasAttr(blk, DT.ATTR_NODE_KEY) &&
        DT.getAttr(blk, DT.ATTR_WIDGET_KEY);
    }
    return (key != null && key !== false && findByKey(blk, key)) || blk;
  };

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const all = views();
    const active =
      all.findLast(isViewFocused) ??
      DG.getLastFocusedViewForEditor(editor) ??
      viewEntry;
    const t = target as C.Editor;
    if (
      t === editor ||
      (CP.EDITOR_INTERNALS.get(t) &&
        (CP.getRawSession(t) === CP.getRawSession(editor) ||
          CP.unwrapParentEditor(t) === CP.unwrapParentEditor(editor)))
    ) {
      return active.editable;
    }
    for (const v of [active, ...all]) {
      const n = findDOMNodeInView(v, target);
      if (n) return n;
    }
    return null;
  };

  const findPathForDOMNode = (domNode: unknown): C.Path | null => {
    const el = DT.elOf(domNode as EventTarget | null);
    if (!el || !isOwnEditableActive(editable, el)) return null;
    const keyed = el.closest<HTMLElement>(
      `[${DT.ATTR_NODE}="element"][${DT.ATTR_NODE_KEY}],[${DT.ATTR_WIDGET_KEY}]`
    );
    const rawKey =
      keyed && editable.contains(keyed)
        ? (DT.getAttr(keyed, DT.ATTR_NODE_KEY) ??
          DT.getAttr(keyed, DT.ATTR_WIDGET_KEY))
        : null;
    const resolved = rawKey && C.nodesPath(editor, rawKey, root);
    if (resolved) return resolved;
    const idx = findEnclosingBlockEl(editable, el)?.__edBlockIdx;
    return typeof idx === 'number' ? [idx] : null;
  };

  const findViewForRoot = (raw?: string) => {
    const targetRoot = normalizeRoot(raw);
    if (targetRoot === root) return viewEntry;
    const matched = views().filter((v) => v.root === targetRoot);
    return matched.find(isViewFocused) ?? matched[0];
  };

  const resolvePointToDOM = (
    point: unknown,
    preferAfter = false
  ): readonly [Node, number] | null => {
    if (!isPointLike(point)) return null;
    const v = findViewForRoot(point.root ?? root);
    return v === viewEntry
      ? m.resolveDomPoint(point, preferAfter)
      : (v?.resolveDOMPoint?.(point, preferAfter) ?? null);
  };

  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (!isRange(range)) return null;
    const v = findViewForRoot(resolveSelectionRoot(range) ?? root);
    if (v !== viewEntry) return v?.resolveDOMRange?.(range) ?? null;
    const order = comparePoints(range.anchor, range.focus);
    const s = m.resolveDomPoint(
      order > 0 ? range.focus : range.anchor,
      order !== 0
    );
    const e = order
      ? m.resolveDomPoint(order > 0 ? range.anchor : range.focus)
      : s;
    if (!s || !e) return null;
    try {
      const r = doc.createRange();
      r.setStart(...s);
      r.setEnd(...e);
      return r;
    } catch {
      return null;
    }
  };

  const isFocused = () =>
    views().some((v) => {
      if (!isViewFocused(v)) return false;
      if (v === viewEntry || !isSubView || editable.contains(v.editable)) {
        return true;
      }
      try {
        return editable.contains(
          v.editable.ownerDocument.defaultView?.frameElement ?? null
        );
      } catch {
        return false;
      }
    });

  const resolveNode: C.DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? C.nodeGet(editor, p, root) : null;
  };
  const toModelPt = (n: unknown, o: number) =>
    fromDOMPoint(editable, blockAt, n as Node | null, o);
  const resolvePoint = (domNode: unknown, offset: number) => {
    const exact = toModelPt(domNode, offset);
    if (exact) return exact;
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const makeTextRange = (anchor: C.Point, focus = anchor) =>
    isMainRoot
      ? { anchor, focus, kind: 'text' as const }
      : {
          anchor: { ...anchor, root },
          focus: { ...focus, root },
          kind: 'text' as const,
          root,
        };

  const findEventRange: C.DOMHostPortApi['findEventRange'] = (event) => {
    const ev = event as {
      readonly clientX?: number;
      readonly clientY?: number;
      readonly target?: unknown;
    } | null;
    const cx = ev?.clientX;
    const cy = ev?.clientY;
    const pt =
      (typeof cx === 'number' &&
      Number.isFinite(cx) &&
      typeof cy === 'number' &&
      Number.isFinite(cy)
        ? posAtCoords(editable, blockAt, cx, cy)
        : null) ?? resolvePoint(ev?.target, 0);
    return pt ? makeTextRange(pt) : null;
  };

  const resolveRange = (
    domRange: Range | globalThis.Selection | null,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    if (!domRange || typeof domRange !== 'object') return null;
    const ep = opts?.exactMatch ? toModelPt : resolvePoint;
    const isSel = 'anchorNode' in domRange;
    const a = ep(
      isSel ? domRange.anchorNode : domRange.startContainer,
      isSel ? domRange.anchorOffset : domRange.startOffset
    );
    const f = ep(
      isSel ? domRange.focusNode : domRange.endContainer,
      isSel ? domRange.focusOffset : domRange.endOffset
    );
    return a && f ? makeTextRange(a, f) : null;
  };

  const revealSlot = (index: number) =>
    slotView.revealBlock?.(index) ? (m.repairTextHosts?.(), true) : false;

  const reveal = (
    target?: unknown,
    scrollOpts?: MS.MountScrollIntoViewOptions
  ): boolean => {
    const r = isRange(target)
      ? target
      : isPointLike(target)
        ? { anchor: target, focus: target, kind: 'text' as const }
        : null;
    const v = findViewForRoot(r ? resolveSelectionRoot(r) : root);
    if (v !== viewEntry) return v?.reveal?.(target, scrollOpts) ?? false;
    const path = r?.anchor.path ?? nodePath(target, root);
    if (!path && !r && target != null) {
      for (const otherView of views()) {
        const other =
          otherView.root !== root && nodePath(target, otherView.root);
        if (other) return otherView.reveal?.(other, scrollOpts) ?? false;
      }
    }
    const revealed = Boolean(
      path?.length &&
      (m.liveViewport?.reveal?.(path, 'auto') === true || revealSlot(path[0]))
    );
    if (
      !scrollOpts ||
      (scrollOpts as { readonly scroll?: boolean }).scroll === false
    ) {
      return revealed;
    }
    const loc =
      resolveRangeToDOM(r) ??
      (path
        ? findDOMNodeInView(viewEntry, path)
        : findDOMNodeForTarget(target));
    return loc ? (MS.scrollTargetIntoView(loc, scrollOpts), true) : revealed;
  };

  const viewEntry: DG.MountedViewEntry = {
    editable,
    editor,
    getBlockElement: slotView.getBlockElement,
    host: m.host,
    isReadOnly: getRo,
    resolveDOMPoint: resolvePointToDOM,
    resolveDOMRange: resolveRangeToDOM,
    reveal: reveal as DG.MountedViewEntry['reveal'],
    root,
    get scrollContainer() {
      return m.getScrollTarget();
    },
    syncSelectionToDOM: syncSel,
  };

  const activeView = () =>
    isSubView
      ? viewEntry
      : (DG.getLastFocusedViewForEditor(editor) ?? viewEntry);
  const revealActive = (t?: unknown, o?: MS.MountScrollIntoViewOptions) => {
    const v = activeView();
    return v !== viewEntry && v.root === root && v.reveal
      ? v.reveal(t, o)
      : reveal(t, o);
  };

  const hostPort = {
    blur: () => activeView().editable.blur(),
    get drag() {
      return m.dragHandle?.dragApi;
    },
    editable: (r?: string) =>
      r ? (findViewForRoot(r)?.editable ?? null) : editable,
    findEventRange,
    focus: (o) => {
      editable.focus({ preventScroll: o?.preventScroll !== false });
      const f = isFocused();
      if (f || m.ro) syncSel(undefined, true);
      return f;
    },
    isComposing: () => m.inputController.isComposing(),
    isFocused,
    isReadOnly: () => !m.options.localReadOnly && m.mountReadOnly,
    redrawBlocks: (keys?: ReadonlyArray<string | number>) =>
      m.refresh(
        keys?.length
          ? {
              blockIndices: keys.flatMap(
                (k) => nodePath(k, root)?.slice(0, 1) ?? []
              ),
            }
          : undefined
      ),
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMPoint: resolvePointToDOM,
    resolveDOMRange: resolveRangeToDOM,
    resolveEventRange: findEventRange,
    resolveNode,
    resolvePoint,
    resolveRange,
    resolveRangeRect: (r) => {
      const b = resolveRangeToDOM(r)?.getBoundingClientRect?.();
      return b && (b.width > 0 || b.height > 0) ? b : null;
    },
    resolveWindow: () => doc.defaultView,
    reveal: revealActive,
    root: () => m.host,
    scroll: () => m.getScrollTarget() ?? editable,
    scrollIntoView: (t?: unknown, o?: Record<string, unknown>) => {
      revealActive(t, o ?? {});
      return NOOP;
    },
    select: (t) => {
      if (t === null || (isObj(t) && 'kind' in t)) {
        editor.tx((tx) => tx.setSelection(t as C.Selection | null));
      }
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: resolveRange,
    toNode: resolveNode,
    toPath: findPathForDOMNode,
  } as MountHostPort;

  let stopForwarding: (() => void) | undefined;
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!isSubView) {
      return bindSessionHostPort(s, hostPort, attach, isMainRoot, m.ro);
    }
    if (attach) {
      setViewLocalPort(editor, C.DOMHostPort, hostPort);
      if (m.parentEditor && isMainRoot) {
        stopForwarding = forwardParentPort(m.parentEditor, hostPort, getRo);
      }
    } else {
      stopForwarding?.();
      clearViewLocalPort(editor, C.DOMHostPort, hostPort);
    }
    return attach;
  };

  return { bindPort, hostPort, revealSlot, viewEntry, views };
}
