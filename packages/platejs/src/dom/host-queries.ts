import type {
  Descendant,
  DOMHostPortApi,
  Editor,
  NodeKey,
  Path,
  Point,
  TextSelection,
} from '../core';
import {
  EDITOR_INTERNALS,
  getRawSession,
  KIT_DIFF_HOOK,
  unwrapParentEditor,
} from '../core/commit-pipeline';
import { isString } from '../core/plugin-utils';
import { resolveSelectionRoot } from '../core/selection-root';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import { docsWithForeignAttr } from './create-dom';
import {
  domLocatePath as nodesPath,
  domNodeAt as nodeGet,
  domNodeKey as nodeKey,
} from './doc-read';
import {
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_KEY,
  elOf,
  getAttr,
  hasAttr,
} from './dom-tree';
import {
  getLastFocusedViewForEditor,
  type MountedViewEntry,
} from './drag-registry';
import { isOwnEditableActive } from './editing-host';
import {
  collectShadowRoots,
  SHADOW_SEL_HOOK,
  type ShadowAwareSelectionPoints,
} from './foreign-surface';
import { comparePoints, findEnclosingBlockEl } from './input-helpers';
import {
  type MountScrollIntoViewOptions,
  scrollTargetIntoView,
} from './mount-scroll';
import { posAtCoords } from './pointer';
import type {
  DOMSpec,
  ForeignSurfaceRegistry,
  MountOptions,
  WidgetHoleInfo,
} from './types';

const NOOP = () => {};
const isRange = (v: unknown): v is TextSelection =>
  isRangeLike(v) && isPointLike(v.anchor) && isPointLike(v.focus);

const findByKey = (scope: HTMLElement, value: string | number) => {
  const k = String(value).replace(/["\\]/g, '\\$&');
  return (
    scope.querySelector<HTMLElement>(
      `[${ATTR_NODE_KEY}="${k}"],[data-node-key="${k}"]`
    ) ?? scope.querySelector<HTMLElement>(`[${ATTR_WIDGET_KEY}="${k}"]`)
  );
};

export interface DomHostQueryContext {
  readonly activeHoles: () => ReadonlyMap<NodeKey, WidgetHoleInfo> | undefined;
  readonly activeView: () => MountedViewEntry;
  readonly adopt: boolean;
  readonly blockAt: (index: number) => Descendant | null;
  readonly doc: Document;
  readonly domSpec: DOMSpec | undefined;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly findViewForRoot: (raw?: string) => MountedViewEntry | undefined;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly getLiveViewport: () => MountOptions['viewport'];
  readonly getRo: () => boolean;
  readonly hasElSpec: () => boolean;
  readonly hostPort: Record<string, unknown>;
  readonly isMainRoot: boolean;
  readonly isViewFocused: (v: MountedViewEntry) => boolean;
  readonly parentEditor: Editor | undefined;
  readonly refresh: (opts?: {
    readonly blockIndices?: readonly number[];
  }) => void;
  readonly resolveDomPoint: (
    point: Point,
    preferAfter?: boolean
  ) => readonly [Node, number] | null;
  readonly revealSlot: (index: number) => boolean;
  readonly root: string | undefined;
  readonly toModelPt: (node: unknown, offset: number) => Point | null;
  readonly viewEntry: MountedViewEntry & {
    resolveDOMRange?: (range: unknown) => Range | null;
    reveal?: MountedViewEntry['reveal'];
  };
  readonly views: () => readonly MountedViewEntry[];
}

export interface DomHostQueryHandle {
  readonly destroy: () => void;
  readonly hasAutoForeign: () => boolean;
  readonly syncAutoForeign: (init: boolean) => void;
}

export function extendDomHostPort(
  ctx: DomHostQueryContext
): DomHostQueryHandle {
  SHADOW_SEL_HOOK.read ??= (
    rootNode,
    selection,
    extraShadowRoots,
    prevAnchor
  ): ShadowAwareSelectionPoints | null => {
    if (!selection) return null;
    const shadowRoots = extraShadowRoots?.length
      ? extraShadowRoots
      : collectShadowRoots(rootNode);
    const sel = selection as globalThis.Selection & {
      readonly direction?: string;
      readonly getComposedRanges?: (
        options?: { readonly shadowRoots?: readonly ShadowRoot[] } | ShadowRoot
      ) => ReadonlyArray<{
        readonly endContainer: Node;
        readonly endOffset: number;
        readonly startContainer: Node;
        readonly startOffset: number;
      }>;
    };
    if (shadowRoots.length && typeof sel.getComposedRanges === 'function') {
      try {
        const r = sel.getComposedRanges({ shadowRoots })[0];
        if (r) {
          const s = [r.startContainer, r.startOffset] as const;
          const e = [r.endContainer, r.endOffset] as const;
          const back =
            (s[0] !== e[0] || s[1] !== e[1]) &&
            (sel.direction === 'backward' ||
              (sel.direction !== 'forward' &&
                prevAnchor?.[0] === e[0] &&
                prevAnchor[1] === e[1]));
          return back ? { anchor: e, focus: s } : { anchor: s, focus: e };
        }
      } catch {
        // Fallback to standard selection endpoints below.
      }
    }
    const {
      anchorNode: aN,
      anchorOffset: aO,
      focusNode: fN,
      focusOffset: fO,
    } = selection;
    return selection.rangeCount &&
      aN &&
      fN &&
      [rootNode, ...shadowRoots].some((r) => r.contains(aN) || r.contains(fN))
      ? { anchor: [aN, aO], focus: [fN, fO] }
      : null;
  };
  KIT_DIFF_HOOK.diff ??= (pp, np, sc, aff) => {
    let newLeaf = false;
    for (const tok of new Set([
      ...pp.facetValues.keys(),
      ...np.facetValues.keys(),
    ])) {
      const k = tok.name.startsWith('platejs:') ? tok.name.slice(8) : '';
      if (k === 'domElementSpec' || k === 'renderStatic' || k === 'component') {
        const pm = pp.getFacet(tok) as ReadonlyMap<string, any>;
        for (const [t, v] of np.getFacet(tok) as ReadonlyMap<string, any>) {
          const pv = pm.get(t);
          if (
            (k === 'renderStatic' ? pv?.render : pv) !==
            (k === 'renderStatic' ? v?.render : v)
          ) {
            aff.add(t);
            if (k === 'component' && !sc.element(t)) newLeaf = true;
          }
        }
      } else if (k === 'domLeafSpec' || k === 'inject') {
        const [a, b] = [np.getFacet(tok), pp.getFacet(tok)] as [
          readonly unknown[],
          readonly unknown[],
        ];
        if (a.length !== b.length || a.some((v, i) => b[i] !== v)) {
          newLeaf = true;
        }
      }
    }
    return newLeaf;
  };

  const {
    activeHoles,
    activeView,
    adopt,
    blockAt,
    doc,
    domSpec,
    editable,
    editor,
    findViewForRoot,
    foreignSurfaces,
    getLiveViewport,
    hasElSpec,
    hostPort,
    isMainRoot,
    isViewFocused,
    refresh,
    resolveDomPoint,
    revealSlot,
    root,
    toModelPt,
    viewEntry,
    views,
  } = ctx;

  let autoForeign: Map<HTMLElement, () => void> | undefined;

  const nodePath = (target: unknown, r?: string) =>
    Array.isArray(target)
      ? (target as Path)
      : nodesPath(editor, target as Descendant | NodeKey, r ?? 'main');

  const findDOMNodeInView = (v: MountedViewEntry, target: unknown) => {
    if (isString(target) || typeof target === 'number') {
      const el = findByKey(v.editable, target);
      if (el) return el;
    }
    const p = nodePath(target, v.root);
    const blk = p?.length ? v.getBlockElement(p[0]) : null;
    if (!blk || !p) return null;
    let key: NodeKey | string | null | false | undefined;
    if (p.length > 1) {
      const node = nodeGet(editor, p, v.root);
      if (!node) return null;
      key = nodeKey(editor, node, v.root);
    } else key = !hasAttr(blk, ATTR_NODE_KEY) && getAttr(blk, ATTR_WIDGET_KEY);
    return (key != null && key !== false && findByKey(blk, key)) || blk;
  };

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const all = views();
    const active =
      all.findLast(isViewFocused) ??
      getLastFocusedViewForEditor(editor) ??
      viewEntry;
    const t = target as Editor;
    if (
      t === editor ||
      (EDITOR_INTERNALS.get(t) &&
        (getRawSession(t) === getRawSession(editor) ||
          unwrapParentEditor(t) === unwrapParentEditor(editor)))
    ) {
      return active.editable;
    }
    for (const v of [active, ...all]) {
      const n = findDOMNodeInView(v, target);
      if (n) return n;
    }
    return null;
  };

  const findPathForDOMNode = (domNode: unknown): Path | null => {
    const el = elOf(domNode as EventTarget | null);
    if (!el || !isOwnEditableActive(editable, el)) return null;
    const keyed = el.closest<HTMLElement>(
      `[${ATTR_NODE}="element"][${ATTR_NODE_KEY}],[${ATTR_WIDGET_KEY}]`
    );
    const rawKey =
      keyed && editable.contains(keyed)
        ? (getAttr(keyed, ATTR_NODE_KEY) ?? getAttr(keyed, ATTR_WIDGET_KEY))
        : null;
    const resolved = rawKey && nodesPath(editor, rawKey, root);
    if (resolved) return resolved;
    const idx = findEnclosingBlockEl(editable, el)?.__edBlockIdx;
    return typeof idx === 'number' ? [idx] : null;
  };

  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (!isRange(range)) return null;
    const v = findViewForRoot(resolveSelectionRoot(range) ?? root);
    if (v !== viewEntry) return v?.resolveDOMRange?.(range) ?? null;
    const order = comparePoints(range.anchor, range.focus);
    const s = resolveDomPoint(
      order > 0 ? range.focus : range.anchor,
      order !== 0
    );
    const e = order
      ? resolveDomPoint(order > 0 ? range.anchor : range.focus)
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

  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? nodeGet(editor, p, root) : null;
  };

  const resolvePoint = (domNode: unknown, offset: number) => {
    const exact = toModelPt(domNode, offset);
    if (exact) return exact;
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };

  const makeTextRange = (anchor: Point, focus = anchor) =>
    isMainRoot
      ? { anchor, focus, kind: 'text' as const }
      : {
          anchor: { ...anchor, root },
          focus: { ...focus, root },
          kind: 'text' as const,
          root,
        };

  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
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

  const reveal = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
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
      (getLiveViewport()?.reveal?.(path, 'auto') === true ||
        revealSlot(path[0]))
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
    return loc ? (scrollTargetIntoView(loc, scrollOpts), true) : revealed;
  };

  const revealActive = (t?: unknown, o?: MountScrollIntoViewOptions) => {
    const v = activeView();
    return v !== viewEntry && v.root === root && v.reveal
      ? v.reveal(t, o)
      : reveal(t, o);
  };

  viewEntry.resolveDOMRange = resolveRangeToDOM;
  viewEntry.reveal = reveal as MountedViewEntry['reveal'];

  Object.assign(hostPort, {
    findEventRange,
    redrawBlocks: (keys?: ReadonlyArray<string | number>) =>
      refresh(
        keys?.length
          ? {
              blockIndices: keys.flatMap(
                (k) => nodePath(k, root)?.slice(0, 1) ?? []
              ),
            }
          : undefined
      ),
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMRange: resolveRangeToDOM,
    resolveEventRange: findEventRange,
    resolveNode,
    resolvePoint,
    resolveRange,
    resolveRangeRect: (r: unknown) => {
      const b = resolveRangeToDOM(r)?.getBoundingClientRect?.();
      return b && (b.width > 0 || b.height > 0) ? b : null;
    },
    reveal: revealActive,
    scrollIntoView: (t?: unknown, o?: Record<string, unknown>) => {
      revealActive(t, o ?? {});
      return NOOP;
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: resolveRange,
    toNode: resolveNode,
    toPath: findPathForDOMNode,
  });

  return {
    destroy: () => {
      if (!autoForeign) return;
      for (const dispose of autoForeign.values()) dispose();
      autoForeign = undefined;
    },
    hasAutoForeign: () => Boolean(autoForeign?.size),
    syncAutoForeign: (init: boolean) => {
      if (autoForeign) {
        for (const [el, dispose] of autoForeign) {
          if (!el.isConnected || !editable.contains(el)) {
            dispose();
            autoForeign.delete(el);
          }
        }
      }
      if (
        (docsWithForeignAttr.has(doc) ||
          (init && adopt) ||
          autoForeign?.size) &&
        hasElSpec() &&
        (init || domSpec?.element || activeHoles()?.size || autoForeign?.size)
      ) {
        for (const el of editable.querySelectorAll<HTMLElement>(
          `[${ATTR_FOREIGN}]`
        )) {
          if (foreignSurfaces.contains(el)?.element === el) continue;
          const k = getAttr(el, ATTR_FOREIGN);
          (autoForeign ??= new Map()).set(
            el,
            foreignSurfaces.register({
              element: el,
              kind:
                k === 'external-text' || k === 'nested-editor'
                  ? k
                  : 'foreign-widget',
            })
          );
        }
      }
    },
  };
}
