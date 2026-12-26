import {
  blockAt as plateBlockAt,
  blockCount,
  childrenGet,
  chunksGet,
  decorationFacet,
  type Descendant,
  domElementSpecFacet,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  facet,
  injectFacet,
  nodeGet,
  type NodeKey,
  nodeKey,
  nodesPath,
  type Path,
  type Point,
  type Selection,
  setEditorViewState,
  slotFacet,
  subscribeEditorViewState,
  type TextSelection,
} from '../core';
import {
  EDITOR_INTERNALS,
  getRawSession,
  unwrapParentEditor,
} from '../core/commit-pipeline';
import { isFunction, isObj, isString } from '../core/plugin-utils';
import {
  isUnsafeReactAttr,
  SAFE_ATTR_NAME_RE,
  sanitizeStyleString,
  sanitizeUrlAttrValue,
} from '../core/render-spec';
import { resolveSelectionRoot } from '../core/selection-root';
import { normalizeRoot } from '../core/step-validate';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';
import { docsWithForeignAttr } from './create-dom';
import {
  ATTR_CE,
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_KEY,
  elOf,
  getAttr,
  hasAttr,
  syncAttr,
  withEditorClass,
} from './dom-tree';
import {
  type DOMDragPortApi,
  type DragRuntimeHandle,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  registerMountedView,
  setLastFocusedMountedView,
} from './drag-registry';
import type { DrawCursorHandle } from './drawcursor';
import {
  classifyEditableTarget,
  isEditableFocusedElement,
  isOwnEditableActive,
} from './editing-host';
import {
  collectShadowRoots,
  createForeignSurfaceRegistry,
} from './foreign-surface';
import { comparePoints, findEnclosingBlockEl } from './input-helpers';
import { attachInputController, fromDOMPoint } from './input/controller';
import { bindSessionHostPort, forwardParentPort } from './input/parent-port';
import {
  ensureSelectionVisible,
  type MountScrollIntoViewOptions,
  scrollTargetIntoView,
} from './mount-scroll';
import { registerClosedShadowRoot } from './platform';
import { posAtCoords } from './pointer';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import {
  type DecorationDriver,
  type MountedEditorHandle,
  type MountOptions,
  SLOT_DIRTY_ALL,
} from './types';

const NOOP = () => {};
const LAST_MODEL_CLEAR =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.lastModel');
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

/** Mounts a headless Plate editor instance into a DOM host element. */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountOptions = {}
): MountedEditorHandle {
  const internals = EDITOR_INTERNALS.get(editor);
  const parentEditor = internals?.parentEditor;
  const { domSpec: baseDomSpec, peerViews, widgetHooks } = options;
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = (adopt ? host : doc.createElement('div')) as HTMLElement & {
    __edWidgetHooks?: MountOptions['widgetHooks'];
  };
  const setEdAttr = (k: string, v: string | null) => syncAttr(editable, k, v);
  const textSel = () => {
    const s = editor.state.selection;
    return s?.kind === 'text' ? s : null;
  };
  const root = normalizeRoot(options.root ?? editor?.state.root);
  const isSubView = Boolean(parentEditor);
  const isMainRoot = root === undefined;
  let activeDecorations = options.decorations;
  let liveViewport = options.viewport;
  let appliedAttrs: Set<string> | undefined;
  let mountReadOnly =
    options.readOnly !== undefined ? Boolean(options.readOnly) : undefined;
  let domHostPort: DOMHostPortApi | undefined;
  let decorationDriver: DecorationDriver | null | undefined;
  let autoForeign: Map<HTMLElement, () => void> | undefined;
  let dragHandle: DragRuntimeHandle | undefined;
  let dragDriver: unknown;
  let repairTextHosts: (() => void) | null | undefined;
  let destroyed = false;
  let revealRaf: number | null = null;
  let revealMicroQueued = false;
  const destroyPhases = () => {
    revealMicroQueued = false;
    if (revealRaf !== null) {
      doc.defaultView?.cancelAnimationFrame?.(revealRaf);
      revealRaf = null;
    }
  };
  const scheduleReveal = () => {
    if (destroyed || revealRaf !== null || revealMicroQueued) return;
    const run = () => {
      revealRaf = null;
      revealMicroQueued = false;
      if (!destroyed && selfFocused() && !isComposing()) {
        ensureSelectionVisible(editable, options.scrollContainer);
      }
    };
    const raf = doc.defaultView?.requestAnimationFrame;
    if (typeof raf === 'function') {
      revealRaf = raf.call(doc.defaultView, run);
    } else {
      revealMicroQueued = true;
      queueMicrotask(run);
    }
  };

  const applyVisualPatch = (
    p: Pick<
      MountOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    init: boolean
  ) => {
    if (adopt) {
      if (init) editable.className = withEditorClass(editable.className);
    } else if (init || 'className' in p) {
      editable.className = withEditorClass(p.className);
    }
    if ('placeholder' in p && (!init || p.placeholder)) {
      setEdAttr('data-placeholder', p.placeholder || null);
    }
    if ('spellCheck' in p && (!init || p.spellCheck !== undefined)) {
      setEdAttr(
        'spellcheck',
        p.spellCheck === undefined
          ? null
          : String((editable.spellcheck = p.spellCheck))
      );
    }
    if (!init && !('attributes' in p)) return;
    const attrs = p.attributes;
    for (const k of appliedAttrs ?? []) {
      if (attrs?.[k] !== undefined) continue;
      setEdAttr(
        k,
        k === 'role'
          ? 'textbox'
          : k === 'aria-multiline' && !(attrs && k in attrs)
            ? 'true'
            : null
      );
      appliedAttrs?.delete(k);
    }
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (!SAFE_ATTR_NAME_RE.test(k) || isUnsafeReactAttr(k)) continue;
      const val =
        v == null
          ? null
          : k.toLowerCase() === 'style'
            ? sanitizeStyleString(v) || null
            : sanitizeUrlAttrValue(k, v);
      setEdAttr(k, val);
      if (val === null) appliedAttrs?.delete(k);
      else (appliedAttrs ??= new Set()).add(k);
    }
  };

  const computeReadOnly = () =>
    mountReadOnly ||
    (internals?.isReadOnly?.(domHostPort) ?? Boolean(editor.state.readOnly));
  let isReadOnlyState = computeReadOnly();
  const getRo = () => isReadOnlyState;
  const syncRoAttrs = (ro: boolean) => {
    setEdAttr(ATTR_CE, ro ? 'false' : 'true');
    setEdAttr('aria-readonly', ro ? 'true' : null);
  };
  syncRoAttrs(isReadOnlyState);
  setEdAttr('role', 'textbox');
  setEdAttr('data-editor', 'true');
  setEdAttr('data-editor-root', root ?? 'main');
  setEdAttr('aria-multiline', 'true');
  applyVisualPatch(options, true);

  const slotComp = (k: string) =>
    facet(editor, slotFacet).get(k)?.[0]?.component;
  const runtimeDecorators = facet(editor, decorationFacet);
  const drawCursor: DrawCursorHandle | null =
    options.drawCursor?.(editable, options.drawCursorOptions) ?? null;
  const decoOps = runtimeDecorators.length
    ? ((options.runtimeDecoratorOps ??
        slotComp('runtimeDecorators')) as MountOptions['runtimeDecoratorOps'])
    : undefined;
  const decorateTextLeaf = decoOps?.createTextLeaf(editor, root);
  const domSpec =
    (baseDomSpec && 'decorateTextLeaf' in baseDomSpec) || !decorateTextLeaf
      ? baseDomSpec
      : {
          ...baseDomSpec,
          decorateTextLeaf,
          renderDecoratedLeaf:
            baseDomSpec?.renderDecoratedLeaf ?? decoOps?.renderLeaf,
        };
  if (widgetHooks) editable.__edWidgetHooks = widgetHooks;
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();

  let boundState = editor['~state'];
  const resolveKey = (node: Descendant): NodeKey =>
    boundState?.getNodeKey
      ? boundState.getNodeKey(node)
      : (nodeKey(editor, node, root) ?? (0 as unknown as NodeKey));
  const blockAt = (idx: number) => plateBlockAt(editor, idx, root);
  const resolveDomPoint = (pt: Point, preferAfter = false) =>
    toDOMPoint(slotView, pt, null, blockAt, preferAfter);

  const sv = options.virtualize && (options.slotView ?? options.toroidal);
  const slotView = sv
    ? sv(editable, domSpec, widgetHooks, {
        ...options,
        editor,
        isReadOnly: getRo,
        plugins: () => editor.state.plugins,
        schema: editor.state.schema,
      })
    : createLinearSlotView(
        editable,
        domSpec,
        widgetHooks,
        getRo,
        editor,
        options,
        host
      );

  const { getBlockElement, getMountedCount, patchBlock } = slotView;
  const getKids = () => childrenGet(editor, root);
  const isVirt = Boolean(slotView.isVirtualized);
  if (isVirt) {
    setEdAttr('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(blockAt, () => blockCount(editor, root));
  }
  slotView.setChildrenProvider?.(getKids);
  const runtimeNodeDecorators = decoOps?.createNodeSync({
    editable,
    editor,
    root,
    runtimeDecorators,
    slotView,
  });

  const activeHoles = () => slotView.getActiveHoles?.();
  const syncWidgets = () => {
    const holes = widgetHooks?.onSyncHoles && activeHoles();
    if (holes) widgetHooks.onSyncHoles(holes);
  };
  const hasElSpec = () =>
    Boolean(domSpec?.element) || facet(editor, domElementSpecFacet).size > 0;
  const syncDecorations = () => {
    if (activeDecorations) decorationDriver ??= options.highlights?.() ?? null;
    decorationDriver?.sync(
      editable,
      activeDecorations ? activeDecorations(editor) : [],
      resolveDomPoint
    );
  };
  const syncAfterDom = (
    forceRo = isReadOnlyState,
    withDeco = true,
    init = false,
    dirty?:
      | Iterable<number>
      | ReadonlyArray<import('../core').ChunkDiffSpan>
      | null
  ) => {
    if (autoForeign) {
      for (const [el, dispose] of autoForeign) {
        if (!el.isConnected || !editable.contains(el)) {
          dispose();
          autoForeign.delete(el);
        }
      }
    }
    if (
      (docsWithForeignAttr.has(doc) || (init && adopt) || autoForeign?.size) &&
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
    runtimeNodeDecorators?.sync(dirty);
    drawCursor?.ensureBlockSeparators();
    if (forceRo) {
      widgetHooks?.syncContentReadOnly?.(
        editable,
        isReadOnlyState,
        activeHoles(),
        init
      );
    }
    if (withDeco) syncDecorations();
  };

  const initialChunks = chunksGet(editor, root);
  const getScrollTarget = () =>
    options.scrollContainer ?? (adopt ? editable.parentElement : host);
  const finishHost = () => {
    if (!adopt) host.appendChild(editable);
    slotView.attach?.(
      editable,
      options.slotScrollContainer ?? getScrollTarget()
    );
  };
  if (isVirt) finishHost();
  (adopt && !isVirt && slotView.adoptAll
    ? slotView.adoptAll
    : slotView.mountAll)(
    isVirt && initialChunks ? [] : getKids(),
    resolveKey,
    initialChunks
  );
  if (!isVirt) finishHost();
  for (const sr of collectShadowRoots(editable)) {
    if (sr.host) registerClosedShadowRoot(sr.host, sr);
  }
  let syncedDocVersion = editor.state.docVersion;
  let pendingRefresh: number[] | true | null = null;
  syncAfterDom(isReadOnlyState || adopt, true, true);

  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    {
      ...options,
      dragSession: {
        handleDragStart: (e: DragEvent) => dragHandle?.handleDragStart(e),
        resetDrag: () => dragHandle?.resetDrag(),
      },
      readOnly: isReadOnlyState,
      repairBlock: (i: number, block: Descendant) => {
        patchBlock(i, block, undefined, resolveKey);
        runtimeNodeDecorators?.sync([i]);
      },
      root,
    }
  );
  const isComposing = () => inputController.isComposing();
  const syncSelectionToDOM: typeof inputController.syncSelectionToDOM = (
    track,
    force,
    sel
  ) => inputController.syncSelectionToDOM(track, force, sel);
  const selfFocused = () => isEditableFocusedElement(editable, foreignSurfaces);
  const views = () => getMountedViewsForEditor(editor);
  const isViewFocused = (v: MountedViewEntry) =>
    isEditableFocusedElement(v.editable);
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
      ? resolveDomPoint(point, preferAfter)
      : (v?.resolveDOMPoint?.(point, preferAfter) ?? null);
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
  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? nodeGet(editor, p, root) : null;
  };
  const toModelPt = (n: unknown, o: number) =>
    fromDOMPoint(editable, blockAt, n as Node | null, o);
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

  const revealSlot = (index: number) =>
    slotView.revealBlock?.(index) ? (repairTextHosts?.(), true) : false;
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
      (liveViewport?.reveal?.(path, 'auto') === true || revealSlot(path[0]))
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

  const viewEntry: MountedViewEntry = {
    editable,
    editor,
    getBlockElement,
    host,
    isReadOnly: getRo,
    resolveDOMPoint: resolvePointToDOM,
    resolveDOMRange: resolveRangeToDOM,
    reveal: reveal as MountedViewEntry['reveal'],
    root,
    get scrollContainer() {
      return getScrollTarget();
    },
    syncSelectionToDOM,
  };
  const unregisterMountedView = registerMountedView(viewEntry);
  const unregisterCoreMountedView = peerViews?.registerMountedView(
    editor,
    root
  );

  const syncDragRuntime = () => {
    const attachDrag = options.dragRuntime ?? slotComp('dragRuntime');
    if (dragDriver === attachDrag) return;
    dragDriver = attachDrag;
    dragHandle?.destroy();
    dragHandle = isFunction(attachDrag)
      ? (attachDrag as NonNullable<MountOptions['dragRuntime']>)(
          editable,
          editor,
          { ...viewEntry, view: viewEntry }
        )
      : undefined;
  };
  syncDragRuntime();

  const refresh = (opts?: {
    readonly blockIndices?: readonly number[];
    readonly filter?: (index: number, block: Descendant) => boolean;
    readonly remount?: boolean;
  }) => {
    if (destroyed) return;
    const remount = () => {
      slotView.mountAll(getKids(), resolveKey, chunksGet(editor, root));
      syncedDocVersion = editor.state.docVersion;
      pendingRefresh = null;
    };
    if (opts?.remount) {
      remount();
      syncAfterDom();
      repairTextHosts?.();
      inputController.syncView(selfFocused());
      return;
    }
    const { blockIndices: rawIdx, filter: pred } = opts ?? {};
    if (rawIdx && !rawIdx.length) return;
    if (!pred && syncedDocVersion !== editor.state.docVersion) {
      pendingRefresh =
        !rawIdx || pendingRefresh === true
          ? true
          : [...(pendingRefresh ?? []), ...rawIdx];
      return;
    }
    const idxSet = rawIdx ? new Set(rawIdx) : null;
    let patched = false;
    const children = idxSet ? null : getKids();
    const mismatch = !isVirt && getMountedCount() !== blockCount(editor, root);
    if (!mismatch) {
      for (const i of idxSet ??
        (isVirt ? slotView.getMountedBlockIndices?.() : undefined) ??
        children?.keys() ??
        []) {
        const b = idxSet ? blockAt(i) : children?.[i];
        if (b && (!idxSet || getBlockElement(i)) && (!pred || pred(i, b))) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.deferComp(i);
          } else {
            patchBlock(i, b, SLOT_DIRTY_ALL, resolveKey);
            patched = true;
          }
        }
      }
    }
    if (pred) return;
    if (mismatch) {
      if (isComposing()) {
        const s = textSel();
        if (s) inputController.deferComp(s.anchor.path[0] ?? 0);
        return;
      }
      remount();
      patched = true;
    }
    if (!patched) return;
    syncWidgets();
    syncAfterDom(isReadOnlyState, true, false, idxSet);
    if (!isComposing()) {
      repairTextHosts?.();
      const s = textSel();
      syncSelectionToDOM(
        undefined,
        selfFocused() && s && comparePoints(s.anchor, s.focus) !== 0
          ? 'repaint'
          : false
      );
    }
  };
  const activeView = () =>
    isSubView ? viewEntry : (getLastFocusedViewForEditor(editor) ?? viewEntry);
  const revealActive = (t?: unknown, o?: MountScrollIntoViewOptions) => {
    const v = activeView();
    return v !== viewEntry && v.root === root && v.reveal
      ? v.reveal(t, o)
      : reveal(t, o);
  };

  const hostPort = {
    blur: () => activeView().editable.blur(),
    get drag() {
      return dragHandle?.dragApi;
    },
    editable: (r?: string) =>
      r ? (findViewForRoot(r)?.editable ?? null) : editable,
    findEventRange,
    focus: (o) => {
      editable.focus({ preventScroll: o?.preventScroll !== false });
      const f = isFocused();
      if (f || isReadOnlyState) syncSelectionToDOM(undefined, true);
      return f;
    },
    isComposing,
    isFocused,
    isReadOnly: () => !options.localReadOnly && mountReadOnly,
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
    root: () => host,
    scroll: () => getScrollTarget() ?? editable,
    scrollIntoView: (t?: unknown, o?: Record<string, unknown>) => {
      revealActive(t, o ?? {});
      return NOOP;
    },
    select: (t) => {
      if (t === null || (isObj(t) && 'kind' in t)) {
        editor.tx((tx) => tx.setSelection(t as Selection | null));
      }
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: resolveRange,
    toNode: resolveNode,
    toPath: findPathForDOMNode,
  } as DOMHostPortApi & {
    readonly drag: DOMDragPortApi;
    readonly redrawBlocks: (keys?: ReadonlyArray<string | number>) => void;
  };
  domHostPort = hostPort;

  let stopForwarding: (() => void) | undefined;
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!isSubView) {
      return bindSessionHostPort(
        s,
        hostPort,
        attach,
        isMainRoot,
        isReadOnlyState
      );
    }
    if (attach) {
      setViewLocalPort(editor, DOMHostPort, hostPort);
      if (parentEditor && isMainRoot) {
        stopForwarding = forwardParentPort(parentEditor, hostPort, getRo);
      }
    } else {
      stopForwarding?.();
      clearViewLocalPort(editor, DOMHostPort, hostPort);
    }
    return attach;
  };
  let boundSession = editor.getSession();

  const isTargetWithinEditable = (target: EventTarget | null) =>
    classifyEditableTarget(editable, target, foreignSurfaces) === 'editable';

  const setFocusState = (focused: boolean) => {
    setEditorViewState(editor, { focused });
    if (destroyed || !facet(editor, injectFacet).length) return;
    const s = textSel();
    const p = s && !comparePoints(s.anchor, s.focus) ? s.anchor.path : null;
    refresh({
      filter: (i, b) => {
        const el = getBlockElement(i);
        const n = (
          p?.[0] === i ? nodeGet(editor, p.slice(0, -1), root) : b
        ) as {
          readonly children?: ReadonlyArray<{ readonly text?: string }>;
        } | null;
        return Boolean(
          el &&
          !hasAttr(el, ATTR_WIDGET_KEY) &&
          (hasAttr(el, 'placeholder') ||
            el.querySelector('[placeholder]') ||
            (n?.children?.length === 1 && n.children[0].text === ''))
        );
      },
    });
  };
  const on = (t: string, fn: EventListener) => {
    editable.addEventListener(t, fn);
    return () => editable.removeEventListener(t, fn);
  };
  const offFocus = on('focusin', (ev) => {
    if (!isTargetWithinEditable(ev.target)) return;
    if (!isSubView) setLastFocusedMountedView(viewEntry);
    setFocusState(true);
    inputController.onFocusIn();
  });
  const offBlur = on('focusout', (ev) => {
    if (!isTargetWithinEditable((ev as FocusEvent).relatedTarget)) {
      setFocusState(false);
    }
  });

  const refreshReadOnly = (notify = false) => {
    const nextRo = computeReadOnly();
    if (nextRo === isReadOnlyState) return;
    isReadOnlyState = nextRo;
    syncRoAttrs(nextRo);
    widgetHooks?.syncContentReadOnly?.(editable, nextRo, activeHoles(), false);
    inputController.updateReadOnly(nextRo);
    if (notify) internals?.notifyViewState?.();
  };
  if (bindPort(boundSession, true)) refreshReadOnly();

  const unsubViewState = subscribeEditorViewState(editor, () =>
    refreshReadOnly()
  );
  const unsubViewport = slotView.onViewportChange?.(() => syncAfterDom());
  const unsubCommit = editor.subscribe((commit) => {
    const { docChanged, kitChanged, meta, selectionChanged, sessionSwapped } =
      commit;
    if (kitChanged) syncDragRuntime();
    if (sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
      boundState = editor['~state'];
      bindPort(boundSession, true);
      inputController.onSessionSwapped();
    }
    const track = inputController.beforeCommit();
    const run = () =>
      reconcileCommitToDOM(
        slotView,
        editor,
        commit,
        root,
        resolveKey,
        track,
        (i) => inputController.deferComp(i)
      );
    const structureChanged = slotView.runUpdate
      ? slotView.runUpdate(run)
      : run();
    syncedDocVersion = editor.state.docVersion;
    const reset = sessionSwapped || kitChanged;
    if (
      reset ||
      (track.structural &&
        (isReadOnlyState ||
          runtimeNodeDecorators ||
          hasElSpec() ||
          autoForeign?.size))
    ) {
      syncAfterDom(isReadOnlyState, false, false, reset ? null : track.spans);
    } else {
      if (docChanged) runtimeNodeDecorators?.sync(track.spans);
      drawCursor?.ensureBlockSeparators();
    }
    if (activeDecorations) syncDecorations();
    drawCursor?.update();
    const origin = meta.origin ?? '';
    const isHistory = origin === 'history:undo' || origin === 'history:redo';
    const isLocal =
      isHistory || /^input:(?!selectAll$)|^clipboard:|^paste$/.test(origin);
    const sel = textSel();
    if (
      slotView.revealBlock &&
      isLocal &&
      (docChanged || selectionChanged) &&
      sel
    ) {
      const f = sel.focus.path[0] ?? 0;
      revealSlot(isHistory ? Math.min(sel.anchor.path[0] ?? 0, f) : f);
    }
    const focused = selfFocused();
    if (
      inputController.afterCommit(
        commit,
        track,
        structureChanged,
        isLocal,
        focused
      ) &&
      isLocal &&
      doc.defaultView &&
      focused
    ) {
      scheduleReveal();
    }
    const p = pendingRefresh;
    pendingRefresh = null;
    if (p) refresh(p === true ? undefined : { blockIndices: p });
  });

  const detachInspector = options.inspect?.({
    clearNonTextFocusGuard: NOOP,
    domSpec,
    editable,
    editor,
    flush: () => refresh({ remount: true }),
    foreignSurfaces,
    hasPendingDOMSelectionImport: () => false,
    registerTextHostRepair: (fn) => {
      repairTextHosts = fn;
    },
    root,
    slotView,
    syncSelectionToDOM: () => inputController.syncView(selfFocused()),
  });

  if (decoOps && adopt) refresh();
  const stopDecorators = decoOps?.observe(
    editor,
    runtimeDecorators,
    refresh,
    root
  );

  const handle: MountedEditorHandle = {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      destroyPhases();
      delete editable.__edWidgetHooks;
      bindPort(boundSession, false);
      for (const fn of [
        offFocus,
        offBlur,
        detachRoots,
        stopDecorators,
        unregisterCoreMountedView,
        unregisterMountedView,
        detachInspector,
        unsubViewState,
        unsubCommit,
        unsubViewport,
        ...(autoForeign?.values() ?? []),
      ]) {
        fn?.();
      }
      if (!views().length) {
        (
          globalThis as Record<
            symbol,
            ((e: Editor, d: Document) => void) | undefined
          >
        )[LAST_MODEL_CLEAR]?.(editor, doc);
      }
      runtimeNodeDecorators?.clear();
      for (const h of [
        dragHandle,
        drawCursor,
        inputController,
        decorationDriver,
        slotView,
      ]) {
        h?.destroy?.();
      }
      dragHandle = undefined;
      decorationDriver = undefined;
      autoForeign = undefined;
      if (!adopt) {
        editable.textContent = '';
        editable.remove();
      }
    },
    dom: editable,
    flush: refresh,
    focus: (o) => {
      if (!destroyed) editable.focus(o);
    },
    foreignSurfaces,
    getActiveHoles: () => activeHoles() ?? new Map(),
    getBlockElement,
    getMountedCount,
    getSelection: () => editor.state.selection,
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
    pinBlock: slotView.pinBlock ?? NOOP,
    scrollTo: (top) => {
      if (slotView.scrollTo) slotView.scrollTo(top);
      else {
        const s = getScrollTarget();
        if (s) s.scrollTop = top;
      }
    },
    syncSelectionToDOM: (track, force, sel) =>
      syncSelectionToDOM(track, force, sel?.kind === 'text' ? sel : undefined),
    syncWidgets,
    unpinBlock: slotView.unpinBlock ?? NOOP,
    updateOptions: (patch) => {
      if (destroyed) return;
      if ('readOnly' in patch) {
        if (patch.readOnly && !isReadOnlyState) {
          inputController.updateReadOnly(true);
        }
        mountReadOnly =
          patch.readOnly !== undefined ? Boolean(patch.readOnly) : undefined;
        refreshReadOnly(true);
      }
      inputController.updateHandlers(patch);
      applyVisualPatch(patch, false);
      if ('decorations' in patch) {
        activeDecorations = patch.decorations;
        syncDecorations();
      }
      if ('viewport' in patch) liveViewport = patch.viewport;
      slotView.updateViewportOptions?.(patch);
    },
  };

  const detachRoots = (
    (options.nestedRoots ??
      slotComp('nestedRoots')) as MountOptions['nestedRoots']
  )?.({
    editor,
    handle,
    isReadOnly: getRo,
    isTargetWithinThisEditable: isTargetWithinEditable,
    port: domHostPort,
    root,
  });
  if (options.autoFocus) editable.focus();
  return handle;
}
