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
  const parentEditor = EDITOR_INTERNALS.get(editor)?.parentEditor;
  const { domSpec: baseDomSpec, peerViews, widgetHooks } = options;
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = adopt ? host : doc.createElement('div');
  const setEdAttr = (k: string, v: string | null) => syncAttr(editable, k, v);
  const getSel = () => editor.state.selection;
  const textSel = () => {
    const s = getSel();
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
  let revealFrame = 0;
  let destroyed = false;

  const applyVisualPatch = (
    p: Pick<
      MountOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    init: boolean
  ) => {
    if (adopt) {
      if (init) editable.classList.add('editor-editor');
    } else if (init || 'className' in p) {
      editable.className = withEditorClass(p.className);
    }
    if ('placeholder' in p && (!init || p.placeholder)) {
      setEdAttr('data-placeholder', p.placeholder || null);
    }
    const sc = p.spellCheck;
    if ('spellCheck' in p && (!init || sc !== undefined)) {
      setEdAttr(
        'spellcheck',
        sc === undefined ? null : String((editable.spellcheck = sc))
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
      const nextVal =
        v == null
          ? null
          : k.toLowerCase() === 'style'
            ? sanitizeStyleString(v) || null
            : sanitizeUrlAttrValue(k, v);
      setEdAttr(k, nextVal);
      if (nextVal === null) appliedAttrs?.delete(k);
      else (appliedAttrs ??= new Set()).add(k);
    }
  };

  const computeReadOnly = () =>
    mountReadOnly ||
    (EDITOR_INTERNALS.get(editor)?.isReadOnly?.(domHostPort) ??
      Boolean(editor.state.readOnly));
  let isReadOnlyState = computeReadOnly();
  const getRo = () => isReadOnlyState;

  const syncReadOnlyAttrs = (ro: boolean) => {
    setEdAttr(ATTR_CE, ro ? 'false' : 'true');
    setEdAttr('aria-readonly', ro ? 'true' : null);
  };
  syncReadOnlyAttrs(isReadOnlyState);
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
  if (widgetHooks) {
    (
      editable as HTMLElement & {
        __edWidgetHooks?: MountOptions['widgetHooks'];
      }
    ).__edWidgetHooks = widgetHooks;
  }
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();

  const resolveKey = (node: Descendant): NodeKey =>
    nodeKey(editor, node, root) ?? (0 as unknown as NodeKey);
  const blockAt = (idx: number) => plateBlockAt(editor, idx, root);
  const resolveDomPoint = (pt: Point, preferAfter = false) =>
    toDOMPoint(slotView, pt, null, blockAt, preferAfter);

  const sv = options.virtualize && (options.slotView ?? options.toroidal);
  const getPlugins = () => editor.state.plugins;
  const slotView = sv
    ? sv(editable, domSpec, widgetHooks, {
        ...options,
        editor,
        isReadOnly: getRo,
        plugins: getPlugins,
        schema: editor.state.schema,
      })
    : createLinearSlotView(
        editable,
        domSpec,
        widgetHooks,
        () => editor.state.schema,
        getPlugins,
        getRo,
        editor,
        options
      );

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
  const syncContentRo = (init = false) =>
    widgetHooks?.syncContentReadOnly?.(
      editable,
      isReadOnlyState,
      activeHoles(),
      init
    );
  const hasElSpec = () =>
    Boolean(domSpec?.element) || facet(editor, domElementSpecFacet).size > 0;
  const syncWidgets = () => {
    const onSync = widgetHooks?.onSyncHoles;
    const holes = onSync && activeHoles();
    if (holes) onSync(holes);
  };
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
    dirtyIndices?:
      | Iterable<number>
      | ReadonlyArray<import('../core').ChunkDiffSpan>
      | null
  ) => {
    for (const [el, dispose] of autoForeign ?? []) {
      if (!el.isConnected || !editable.contains(el)) {
        dispose();
        autoForeign?.delete(el);
      }
    }
    if (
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
    runtimeNodeDecorators?.sync(dirtyIndices);
    drawCursor?.ensureBlockSeparators();
    if (forceRo) syncContentRo(init);
    if (withDeco) syncDecorations();
  };

  const initialChunks = chunksGet(editor, root);
  const initialChildren = isVirt && initialChunks ? [] : getKids();
  if (!adopt) host.appendChild(editable);
  for (const sr of collectShadowRoots(editable)) {
    if (sr.host) registerClosedShadowRoot(sr.host, sr);
  }
  const scrollTarget =
    options.scrollContainer ?? (adopt ? editable.parentElement : host);
  const attachSlot = () =>
    slotView.attach?.(editable, options.slotScrollContainer ?? scrollTarget);
  if (isVirt) attachSlot();
  (adopt && !isVirt && slotView.adoptAll
    ? slotView.adoptAll
    : slotView.mountAll)(initialChildren, resolveKey, initialChunks);
  if (!isVirt) attachSlot();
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
      repairBlock: (i: number, block: Descendant) => {
        slotView.patchBlock(i, block, undefined, resolveKey);
        runtimeNodeDecorators?.sync([i]);
      },
      readOnly: isReadOnlyState,
      root,
    }
  );
  const { isComposing, syncSelectionToDOM } = inputController;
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
    if (p.length > 1) {
      const node = nodeGet(editor, p, v.root);
      const key = node && nodeKey(editor, node, v.root);
      return node ? (key != null && findByKey(blk, key)) || blk : null;
    }
    const wKey = !hasAttr(blk, ATTR_NODE_KEY) && getAttr(blk, ATTR_WIDGET_KEY);
    return (wKey && findByKey(blk, wKey)) || blk;
  };
  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const all = views();
    const active =
      all.findLast(isViewFocused) ??
      getLastFocusedViewForEditor(editor) ??
      viewEntry;
    if (
      target === editor ||
      (EDITOR_INTERNALS.get(target as Editor) &&
        (getRawSession(target as Editor) === getRawSession(editor) ||
          unwrapParentEditor(target as Editor) === unwrapParentEditor(editor)))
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
  const forRoot = <T>(
    raw: string | undefined,
    local: () => T,
    remote: (v: MountedViewEntry | undefined) => T
  ): T => {
    const v = findViewForRoot(raw ?? root);
    return v === viewEntry ? local() : remote(v);
  };
  const resolvePointToDOM = (
    point: unknown,
    preferAfter = false
  ): readonly [Node, number] | null =>
    isPointLike(point)
      ? forRoot(
          point.root,
          () => resolveDomPoint(point, preferAfter),
          (v) => v?.resolveDOMPoint?.(point, preferAfter) ?? null
        )
      : null;
  const resolveRangeToDOM = (range: unknown): Range | null =>
    isRange(range)
      ? forRoot(
          resolveSelectionRoot(range),
          () => {
            const { anchor, focus } = range;
            const order = comparePoints(anchor, focus);
            const s = resolveDomPoint(order > 0 ? focus : anchor, order !== 0);
            const e = order ? resolveDomPoint(order > 0 ? anchor : focus) : s;
            if (!s || !e) return null;
            try {
              const r = doc.createRange();
              r.setStart(...s);
              r.setEnd(...e);
              return r;
            } catch {
              return null;
            }
          },
          (v) => v?.resolveDOMRange?.(range) ?? null
        )
      : null;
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
  const toModelPt = (n: Node | null, o: number) =>
    fromDOMPoint(editable, blockAt, n, o);
  const resolvePoint = (domNode: unknown, offset: number) => {
    const exact = toModelPt(domNode as Node | null, offset);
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
    const x = ev?.clientX ?? Number.NaN;
    const y = ev?.clientY ?? Number.NaN;
    const pt =
      (Number.isFinite(x) && Number.isFinite(y)
        ? posAtCoords(editable, blockAt, x, y)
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
    return forRoot(
      r ? resolveSelectionRoot(r) : root,
      () => {
        const path = r?.anchor.path ?? nodePath(target, root);
        if (!path && !r && target != null) {
          for (const v of views()) {
            const other = v.root !== root && nodePath(target, v.root);
            if (other) return v.reveal?.(other, scrollOpts) ?? false;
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
      },
      (v) => v?.reveal?.(target, scrollOpts) ?? false
    );
  };

  const viewEntry: MountedViewEntry = {
    editable,
    editor,
    getBlockElement: slotView.getBlockElement,
    host,
    isReadOnly: getRo,
    resolveDOMPoint: resolvePointToDOM,
    resolveDOMRange: resolveRangeToDOM,
    reveal: reveal as MountedViewEntry['reveal'],
    root,
    scrollContainer: scrollTarget,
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
    const pred = opts?.filter;
    const rawIdx = opts?.blockIndices;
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
    const mounted =
      !idxSet && isVirt ? slotView.getMountedBlockIndices?.() : undefined;
    const mismatch =
      !isVirt && slotView.getMountedCount() !== blockCount(editor, root);
    if (!mismatch) {
      for (const i of idxSet ?? mounted ?? children?.keys() ?? []) {
        const b = idxSet ? blockAt(i) : children?.[i];
        if (
          b &&
          (!idxSet || slotView.getBlockElement(i)) &&
          (!pred || pred(i, b))
        ) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.deferComp(i);
          } else {
            slotView.patchBlock(i, b, SLOT_DIRTY_ALL, resolveKey);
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
    if (patched) {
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
    scroll: () => options.scrollContainer ?? scrollTarget ?? editable,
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
    if (isSubView) {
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
    }
    return bindSessionHostPort(
      s,
      hostPort,
      attach,
      isMainRoot,
      isReadOnlyState
    );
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
        const el = slotView.getBlockElement(i);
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
    syncReadOnlyAttrs(nextRo);
    syncContentRo();
    inputController.updateReadOnly(nextRo);
    if (notify) EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
  };
  if (bindPort(boundSession, true)) refreshReadOnly();

  const unsubViewState = subscribeEditorViewState(editor, () =>
    refreshReadOnly()
  );
  const unsubViewport = slotView.onViewportChange?.(() => syncAfterDom());

  const unsubCommit = editor.subscribe((commit) => {
    if (commit.kitChanged) syncDragRuntime();
    if (commit.sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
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
        inputController.deferComp
      );
    const structureChanged = slotView.runUpdate
      ? slotView.runUpdate(run)
      : run();
    syncedDocVersion = editor.state.docVersion;
    const reset = commit.sessionSwapped || commit.kitChanged;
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
      if (commit.docChanged) runtimeNodeDecorators?.sync(track.spans);
      drawCursor?.ensureBlockSeparators();
    }
    if (activeDecorations) syncDecorations();
    drawCursor?.update();
    const origin = commit.meta.origin ?? '';
    const isHistory = origin === 'history:undo' || origin === 'history:redo';
    const isLocal =
      isHistory || /^input:(?!selectAll$)|^clipboard:|^paste$/.test(origin);
    const sel = textSel();
    if (
      slotView.revealBlock &&
      isLocal &&
      (commit.docChanged || commit.selectionChanged) &&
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
      !revealFrame &&
      doc.defaultView &&
      focused
    ) {
      revealFrame = doc.defaultView.requestAnimationFrame(() => {
        revealFrame = 0;
        if (!destroyed && selfFocused() && !isComposing()) {
          ensureSelectionVisible(editable, options.scrollContainer);
        }
      });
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
      if (revealFrame) doc.defaultView?.cancelAnimationFrame(revealFrame);
      delete (
        editable as HTMLElement & {
          __edWidgetHooks?: MountOptions['widgetHooks'];
        }
      ).__edWidgetHooks;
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
    getBlockElement: slotView.getBlockElement,
    getMountedCount: slotView.getMountedCount,
    getSelection: getSel,
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
    pinBlock: (i, r) => slotView.pinBlock?.(i, r),
    scrollTo: (top) => {
      const s = options.scrollContainer ?? editable.parentElement;
      if (slotView.scrollTo) slotView.scrollTo(top);
      else if (s) s.scrollTop = top;
    },
    syncSelectionToDOM: (track, force, sel) =>
      syncSelectionToDOM(track, force, sel?.kind === 'text' ? sel : undefined),
    syncWidgets,
    unpinBlock: (i, r) => slotView.unpinBlock?.(i, r),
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
