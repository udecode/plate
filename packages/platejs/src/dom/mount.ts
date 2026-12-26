import {
  type DecorationFacetEntry,
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  type InjectFacetEntry,
  type NodeKey,
  type Point,
  type Selection,
  setEditorViewState,
  subscribeEditorViewState,
} from '../core';
import {
  EDITOR_INTERNALS,
  getRawSession,
  unwrapParentEditor,
  unwrapProjectionOrigin,
} from '../core/commit-pipeline';
import { FACET_RUNNER } from '../core/facet';
import { getFacetByName, getFacetEntryByName } from '../core/plugin-core';
import { isFunction, isObj } from '../core/plugin-utils';
import type { InjectRunner } from '../core/render-injects';
import {
  getRenderSpecRunner,
  isUnsafeReactAttr,
  SAFE_ATTR_NAME_RE,
  sanitizeLiteStyle,
  sanitizeLiteUrlAttr,
} from '../core/render-spec-lite';
import { normalizeRoot } from '../core/step-validate';
import { isPointLike } from '../core/tx-delete';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';
import {
  domBlockAt as plateBlockAt,
  domBlockCount as blockCount,
  domChildren as childrenGet,
  domChunks as chunksGet,
  domNodeAt as nodeGet,
  domNodeKey as nodeKey,
} from './doc-read';
import {
  ATTR_CE,
  ATTR_WIDGET_KEY,
  elOf,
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
} from './editing-host';
import {
  collectShadowRoots,
  createForeignSurfaceRegistry,
} from './foreign-surface';
import type { DomHostQueryHandle } from './host-queries';
import { comparePoints, findEnclosingBlockEl } from './input-helpers';
import { attachInputController, fromDOMPoint } from './input/controller';
import { bindSessionHostPort, forwardParentPort } from './input/parent-port';
import { ensureSelectionVisible } from './mount-scroll';
import { registerClosedShadowRoot } from './platform';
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
  let mountReadOnly =
    options.readOnly !== undefined ? Boolean(options.readOnly) : undefined;
  let domHostPort: DOMHostPortApi | undefined;
  let decorationDriver: DecorationDriver | null | undefined;
  let hostQueries: DomHostQueryHandle | undefined;
  let dragHandle: DragRuntimeHandle | undefined;
  let dragDriver: unknown;
  let repairTextHosts: (() => void) | null | undefined;
  let appliedAttrs: Set<string> | undefined;
  let stopForwarding: (() => void) | undefined;
  let destroyed = false;
  const applyAttributes = (
    attrs?: Readonly<Record<string, string | undefined>>
  ) => {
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
    const rs = getRenderSpecRunner(editor.state.plugins);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (!SAFE_ATTR_NAME_RE.test(k) || isUnsafeReactAttr(k)) continue;
      const val =
        v == null
          ? null
          : k.toLowerCase() === 'style'
            ? (rs?.sanitizeStyleString ?? sanitizeLiteStyle)(v) || null
            : (rs?.sanitizeDomUrlAttrValue ?? sanitizeLiteUrlAttr)(k, v);
      setEdAttr(k, val);
      if (val === null) appliedAttrs?.delete(k);
      else (appliedAttrs ??= new Set()).add(k);
    }
  };
  let revealRaf = 0;
  const cancelReveal = () => {
    if (!revealRaf) return;
    const w = doc.defaultView;
    if (w?.cancelAnimationFrame) w.cancelAnimationFrame(revealRaf);
    else clearTimeout(revealRaf);
    revealRaf = 0;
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
    applyAttributes(p.attributes);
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
    getFacetByName<
      ReadonlyMap<string, ReadonlyArray<{ readonly component: unknown }>>
    >(editor.state.plugins, 'platejs:slot')?.get(k)?.[0]?.component;
  const runtimeDecorators =
    getFacetByName<readonly DecorationFacetEntry[]>(
      editor.state.plugins,
      'platejs:decoration'
    ) ?? [];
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
    Boolean(domSpec?.element) ||
    Boolean(
      getFacetByName<ReadonlyMap<string, unknown>>(
        editor.state.plugins,
        'platejs:domElementSpec'
      )?.size
    );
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
    hostQueries?.syncAutoForeign(init);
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
  const toModelPt = (n: unknown, o: number) =>
    fromDOMPoint(editable, blockAt, n as Node | null, o);
  const resolvePoint = (domNode: unknown, offset: number) => {
    const exact = toModelPt(domNode, offset);
    if (exact) return exact;
    const el = elOf(domNode as EventTarget | null);
    const idx = el
      ? findEnclosingBlockEl(editable, el)?.__edBlockIdx
      : undefined;
    return typeof idx === 'number' ? { offset, path: [idx, 0] } : null;
  };
  const revealSlot = (index: number) =>
    slotView.revealBlock?.(index) ? (repairTextHosts?.(), true) : false;

  const viewEntry: MountedViewEntry = {
    editable,
    editor,
    getBlockElement,
    host,
    isReadOnly: getRo,
    resolveDOMPoint: resolvePointToDOM,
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

  const resolveDOMNodeBasic = (target: unknown) => {
    if (target instanceof HTMLElement) return target;
    const t = target as Editor;
    if (
      t === editor ||
      (EDITOR_INTERNALS.get(t) &&
        (getRawSession(t) === getRawSession(editor) ||
          unwrapParentEditor(t) === unwrapParentEditor(editor)))
    ) {
      return activeView().editable;
    }
    if (Array.isArray(target)) {
      return typeof target[0] === 'number' ? getBlockElement(target[0]) : null;
    }
    const kids = getKids();
    const k =
      typeof target === 'string' || typeof target === 'number'
        ? String(target)
        : target && typeof target === 'object'
          ? nodeKey(editor, target as Descendant, root)
          : null;
    const idx = kids.findIndex(
      (n) =>
        n === target ||
        unwrapProjectionOrigin(n) === target ||
        (k != null && (nodeKey(editor, n, root) === k || (n as any).id === k))
    );
    return idx !== -1 ? getBlockElement(idx) : null;
  };
  const hostPort = {
    blur: () => activeView().editable.blur(),
    get drag() {
      return dragHandle?.dragApi;
    },
    editable: (r?: string) =>
      r ? (findViewForRoot(r)?.editable ?? null) : editable,
    focus: (o) => {
      editable.focus({ preventScroll: o?.preventScroll !== false });
      const f = isFocused();
      if (f || isReadOnlyState) syncSelectionToDOM(undefined, true);
      return f;
    },
    isComposing,
    isFocused,
    isReadOnly: () => !options.localReadOnly && mountReadOnly,
    redrawBlocks: () => refresh(),
    resolveDOMNode: resolveDOMNodeBasic,
    resolveDOMPoint: resolvePointToDOM,
    resolvePoint,
    resolveWindow: () => doc.defaultView,
    root: () => host,
    scroll: () => getScrollTarget() ?? editable,
    select: (t) => {
      if (t === null || (isObj(t) && 'kind' in t)) {
        editor.tx((tx) => tx.setSelection(t as Selection | null));
      }
    },
    toDOMNode: resolveDOMNodeBasic,
  } as DOMHostPortApi & {
    readonly drag: DOMDragPortApi;
    readonly redrawBlocks: (keys?: ReadonlyArray<string | number>) => void;
  };
  hostQueries = options.extendHostPort?.({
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
    getLiveViewport: () => liveViewport,
    getRo,
    hasElSpec,
    hostPort: hostPort as unknown as Record<string, unknown>,
    isMainRoot,
    isViewFocused,
    parentEditor,
    refresh,
    resolveDomPoint,
    revealSlot,
    root,
    toModelPt,
    viewEntry,
    views,
  });
  hostQueries?.syncAutoForeign(true);
  domHostPort = hostPort;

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
    if (destroyed) return;
    const tok = getFacetEntryByName(editor.state.plugins, 'platejs:inject');
    const runner = (
      tok as unknown as Record<symbol, InjectRunner | undefined> | undefined
    )?.[FACET_RUNNER];
    if (
      runner &&
      tok &&
      editor.state.plugins.getFacet<readonly InjectFacetEntry[]>(tok).length
    ) {
      runner.refreshFocusPlaceholders(
        editor,
        root,
        textSel,
        comparePoints,
        getBlockElement,
        nodeGet,
        hasAttr,
        ATTR_WIDGET_KEY,
        refresh
      );
    }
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

  const scheduleReveal = () => {
    if (revealRaf) return;
    const run = () => {
      revealRaf = 0;
      if (!destroyed && selfFocused() && !isComposing()) {
        ensureSelectionVisible(editable, options.scrollContainer);
      }
    };
    const w = doc.defaultView;
    revealRaf = w?.requestAnimationFrame
      ? w.requestAnimationFrame(run)
      : (setTimeout(run, 0) as unknown as number);
  };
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
          hostQueries?.hasAutoForeign()))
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
      cancelReveal();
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
        hostQueries?.destroy,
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
      hostQueries = undefined;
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
