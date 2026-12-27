import * as C from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { isFunction } from '../core/plugin-utils';
import { normalizeRoot } from '../core/step-validate';
import { ATTR_CE, syncAttr } from './dom-tree';
import * as DG from './drag-registry';
import { isEditableFocusedElement } from './editing-host';
import * as FS from './foreign-surface';
import { attachInputController } from './input/controller';
import { createMountHostPort } from './mount-port';
import { hasScrollY } from './mount-scroll';
import * as MV from './mount-visual';
import { registerClosedShadowRoot } from './platform';
import * as RC from './reconciler';
import type * as T from './types';

const NOOP = () => {};
const LAST_MODEL_CLEAR =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.lastModel');

/** Mounts a headless Plate editor instance into a DOM host element. */
export function mountEditor(
  host: HTMLElement,
  editor: C.Editor,
  options: T.MountOptions = {}
): T.MountedEditorHandle {
  const internals = EDITOR_INTERNALS.get(editor);
  const parentEditor = internals?.parentEditor;
  const { domSpec: baseDomSpec, peerViews, widgetHooks } = options;
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = (adopt ? host : doc.createElement('div')) as HTMLElement & {
    __edWidgetHooks?: T.MountOptions['widgetHooks'];
  };
  const setEdAttr = (k: string, v: string | null) => syncAttr(editable, k, v);
  const textSel = () => {
    const s = editor.state.selection;
    return s?.kind === 'text' ? s : null;
  };
  const root = normalizeRoot(options.root ?? editor?.state.root);
  let activeDecorations = options.decorations;
  let domHostPort: C.DOMHostPortApi | undefined;
  let decorationDriver: T.DecorationDriver | null | undefined;
  let dragDriver: unknown;

  const applyVisualPatch = MV.createMountVisualPatcher(editable, adopt);
  const computeReadOnly = () =>
    m.mountReadOnly ||
    (internals?.isReadOnly?.(domHostPort) ?? Boolean(editor.state.readOnly));
  const syncRoAttrs = (ro: boolean) => {
    setEdAttr(ATTR_CE, ro ? 'false' : 'true');
    setEdAttr('aria-readonly', ro ? 'true' : null);
  };

  const slotComp = (k: string) =>
    C.facet(editor, C.slotFacet).get(k)?.[0]?.component;
  const runtimeDecorators = C.facet(editor, C.decorationFacet);
  const decoOps = runtimeDecorators.length
    ? ((options.runtimeDecoratorOps ??
        slotComp('runtimeDecorators')) as T.MountOptions['runtimeDecoratorOps'])
    : undefined;
  const useHighlights = Boolean(options.highlights);
  const decorateTextLeaf = decoOps?.createTextLeaf(editor, root, useHighlights);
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
    options.foreignSurfaces ?? FS.createForeignSurfaceRegistry();

  let boundState = editor['~state'];
  const resolveKey = (node: C.Descendant): C.NodeKey =>
    boundState?.getNodeKey
      ? boundState.getNodeKey(node)
      : (C.nodeKey(editor, node, root) ?? (0 as unknown as C.NodeKey));
  const blockAt = (idx: number) => C.blockAt(editor, idx, root);
  const resolveDomPoint = (pt: C.Point, preferAfter = false) =>
    RC.toDOMPoint(slotView, pt, null, blockAt, preferAfter);
  const getKids = () => C.childrenGet(editor, root);
  const getScrollTarget = () => {
    if (options.scrollContainer !== undefined) return options.scrollContainer;
    const candidate = adopt ? editable.parentElement : host;
    if (!candidate) return null;
    if (candidate.hasAttribute('data-editor-pagination-shell')) {
      for (
        let cur = candidate.parentElement;
        cur && cur !== editable.ownerDocument.documentElement;
        cur = cur.parentElement
      ) {
        if (hasScrollY(cur)) return cur;
      }
      return null;
    }
    return candidate;
  };
  const selfFocused = () => isEditableFocusedElement(editable, foreignSurfaces);

  const m: MV.MountCtx = {
    blockAt,
    destroyed: false,
    editable,
    editor,
    foreignSurfaces,
    getKids,
    getScrollTarget,
    host,
    inputController: undefined as unknown as MV.MountCtx['inputController'],
    liveViewport: options.viewport,
    mountReadOnly:
      options.readOnly !== undefined ? Boolean(options.readOnly) : undefined,
    options,
    parentEditor,
    pendingRefresh: null,
    refresh: NOOP,
    resolveDomPoint,
    resolveKey,
    ro: false,
    root,
    selfFocused,
    slotView: undefined as unknown as MV.MountCtx['slotView'],
    syncAfterDom: NOOP,
    syncedDocVersion: editor.state.docVersion,
    syncWidgets: NOOP,
    textSel,
  };
  m.ro = computeReadOnly();
  const getRo = () => m.ro;
  syncRoAttrs(m.ro);
  setEdAttr('role', 'textbox');
  setEdAttr('data-editor', 'true');
  setEdAttr('data-editor-root', root ?? 'main');
  setEdAttr('aria-multiline', 'true');
  applyVisualPatch(options, true);
  const drawCursor =
    options.drawCursor?.(editable, options.drawCursorOptions) ?? null;

  const sv = options.virtualize && options.slotView;
  const slotView = sv
    ? sv(editable, domSpec, widgetHooks, {
        ...options,
        editor,
        isReadOnly: getRo,
        plugins: () => editor.state.plugins,
        schema: editor.state.schema,
      })
    : RC.createLinearSlotView(
        editable,
        domSpec,
        widgetHooks,
        getRo,
        editor,
        options,
        host
      );
  m.slotView = slotView;
  const isVirt = Boolean(slotView.isVirtualized);

  const { getBlockElement, getMountedCount, patchBlock } = slotView;
  if (isVirt) {
    setEdAttr('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(blockAt, () => C.blockCount(editor, root));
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
    C.facet(editor, C.domElementSpecFacet).size > 0;
  const hasRuntimeHighlights = () =>
    Boolean(decoOps?.readHighlights && runtimeDecorators.length);
  const syncDecorations = () => {
    const explicit = activeDecorations ? activeDecorations(editor) : [];
    const readHighlights = decoOps?.readHighlights;
    const runtime =
      useHighlights && readHighlights && runtimeDecorators.length
        ? readHighlights(editor, root, runtimeDecorators)
        : [];
    if (explicit.length || runtime.length || decorationDriver) {
      decorationDriver ??= options.highlights?.() ?? null;
      decorationDriver?.sync(
        editable,
        runtime.length
          ? explicit.length
            ? [...explicit, ...runtime]
            : runtime
          : explicit,
        resolveDomPoint
      );
    }
  };
  const syncAfterDom = (
    forceRo = m.ro,
    withDeco = true,
    init = false,
    dirty?: Iterable<number> | readonly C.ChunkDiffSpan[] | null
  ) => {
    MV.syncAutoForeignSurfaces(
      m,
      hasElSpec() &&
        Boolean(
          init || domSpec?.element || activeHoles()?.size || m.autoForeign?.size
        ),
      init
    );
    runtimeNodeDecorators?.sync(dirty);
    drawCursor?.ensureBlockSeparators();
    if (forceRo) {
      widgetHooks?.syncContentReadOnly?.(editable, m.ro, activeHoles(), init);
    }
    if (withDeco) syncDecorations();
  };
  m.syncWidgets = syncWidgets;
  m.syncAfterDom = syncAfterDom;

  const revealScheduler = MV.createMountRevealScheduler(m);
  const initialChunks = C.chunksGet(editor, root);
  const finishHost = () => {
    if (!adopt) host.appendChild(editable);
    slotView.attach?.(editable, getScrollTarget());
  };
  const { adoptAll } = slotView;
  const didAdopt = Boolean(adopt && !isVirt && adoptAll && editable.firstChild);
  if (isVirt) finishHost();
  (didAdopt && adoptAll ? adoptAll : slotView.mountAll)(
    isVirt && initialChunks ? [] : getKids(),
    resolveKey,
    initialChunks
  );
  if (!isVirt) finishHost();
  for (const sr of FS.collectShadowRoots(editable)) {
    if (sr.host) registerClosedShadowRoot(sr.host, sr);
  }
  m.syncedDocVersion = editor.state.docVersion;
  syncAfterDom(m.ro || didAdopt, true, true);

  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    {
      ...options,
      dragSession: {
        handleDragStart: (e: DragEvent) => m.dragHandle?.handleDragStart(e),
        resetDrag: () => m.dragHandle?.resetDrag(),
      },
      readOnly: m.ro,
      remount: () => {
        m.refresh?.({ remount: true });
      },
      repairBlock: (i: number, block: C.Descendant) => {
        inputController.observer.ignore(() => {
          patchBlock(i, block, undefined, resolveKey);
          runtimeNodeDecorators?.sync([i]);
        });
      },
      root,
    }
  );
  m.inputController = inputController;
  const refresh = MV.createMountRefresh(m);
  m.refresh = refresh;

  const { bindPort, hostPort, revealSlot, viewEntry, views } =
    createMountHostPort(m);
  domHostPort = hostPort;

  const unregisterMountedView = DG.registerMountedView(viewEntry);
  const unregisterCoreMountedView = peerViews?.registerMountedView(
    editor,
    root
  );

  const syncDragRuntime = () => {
    const attachDrag = options.dragRuntime ?? slotComp('dragRuntime');
    if (dragDriver === attachDrag) return;
    dragDriver = attachDrag;
    m.dragHandle?.destroy();
    m.dragHandle = isFunction(attachDrag)
      ? (attachDrag as NonNullable<T.MountOptions['dragRuntime']>)(
          editable,
          editor,
          { ...viewEntry, view: viewEntry }
        )
      : undefined;
  };
  syncDragRuntime();

  let boundSession = editor.getSession();
  const { detach: offFocusListeners, isTargetWithinEditable } =
    MV.attachMountFocusListeners(
      m,
      () => {
        if (!parentEditor) DG.setLastFocusedMountedView(viewEntry);
      },
      () => inputController.onFocusIn()
    );

  const refreshReadOnly = (notify = false) => {
    const nextRo = computeReadOnly();
    if (nextRo === m.ro) return;
    m.ro = nextRo;
    syncRoAttrs(nextRo);
    widgetHooks?.syncContentReadOnly?.(editable, nextRo, activeHoles(), false);
    inputController.updateReadOnly(nextRo);
    if (notify) internals?.notifyViewState?.();
  };
  if (bindPort(boundSession, true)) refreshReadOnly();

  const unsubViewState = C.subscribeEditorViewState(editor, () =>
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
      RC.reconcileCommitToDOM(
        slotView,
        editor,
        commit,
        root,
        resolveKey,
        track,
        (i) => inputController.deferComp(i)
      );
    const structureChanged = inputController.observer.ignore(() => {
      const changed = slotView.runUpdate ? slotView.runUpdate(run) : run();
      m.syncedDocVersion = editor.state.docVersion;
      const reset = sessionSwapped || kitChanged;
      if (
        reset ||
        (track.structural &&
          (m.ro || runtimeNodeDecorators || hasElSpec() || m.autoForeign?.size))
      ) {
        syncAfterDom(m.ro, false, false, reset ? null : track.spans);
      } else {
        if (docChanged) runtimeNodeDecorators?.sync(track.spans);
        drawCursor?.ensureBlockSeparators();
      }
      return changed;
    });
    if (activeDecorations || (useHighlights && hasRuntimeHighlights())) {
      syncDecorations();
    }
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
      revealScheduler.schedule();
    }
    const p = m.pendingRefresh;
    m.pendingRefresh = null;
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
      m.repairTextHosts = fn;
    },
    root,
    slotView,
    syncSelectionToDOM: () => inputController.syncView(selfFocused()),
  });

  if (decoOps && didAdopt) refresh();
  const stopDecorators = decoOps?.observe(
    editor,
    runtimeDecorators,
    refresh,
    root,
    useHighlights ? syncDecorations : undefined
  );

  const handle: T.MountedEditorHandle = {
    destroy: () => {
      if (m.destroyed) return;
      m.destroyed = true;
      revealScheduler.destroy();
      delete editable.__edWidgetHooks;
      bindPort(boundSession, false);
      for (const fn of [
        offFocusListeners,
        detachRoots,
        stopDecorators,
        unregisterCoreMountedView,
        unregisterMountedView,
        detachInspector,
        unsubViewState,
        unsubCommit,
        unsubViewport,
        ...(m.autoForeign?.values() ?? []),
      ]) {
        fn?.();
      }
      if (!views().length) {
        (
          globalThis as Record<
            symbol,
            ((e: C.Editor, d: Document) => void) | undefined
          >
        )[LAST_MODEL_CLEAR]?.(editor, doc);
      }
      runtimeNodeDecorators?.clear();
      for (const h of [
        m.dragHandle,
        drawCursor,
        inputController,
        decorationDriver,
        slotView,
      ]) {
        h?.destroy?.();
      }
      m.dragHandle = undefined;
      decorationDriver = undefined;
      m.autoForeign = undefined;
      if (!adopt) {
        editable.textContent = '';
        editable.remove();
      }
    },
    dom: editable,
    flush: refresh,
    focus: (o) => {
      if (!m.destroyed) editable.focus(o);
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
      inputController.syncSelectionToDOM(
        track,
        force,
        sel?.kind === 'text' ? sel : undefined
      ),
    syncWidgets,
    unpinBlock: slotView.unpinBlock ?? NOOP,
    updateOptions: (patch) => {
      if (m.destroyed) return;
      if ('readOnly' in patch) {
        if (patch.readOnly && !m.ro) inputController.updateReadOnly(true);
        m.mountReadOnly =
          patch.readOnly !== undefined ? Boolean(patch.readOnly) : undefined;
        refreshReadOnly(true);
      }
      inputController.updateHandlers(patch);
      applyVisualPatch(patch, false);
      if ('decorations' in patch) {
        activeDecorations = patch.decorations;
        syncDecorations();
      }
      if ('viewport' in patch) m.liveViewport = patch.viewport;
      slotView.updateViewportOptions?.(patch);
    },
  };

  const detachRoots = (
    (options.nestedRoots ??
      slotComp('nestedRoots')) as T.MountOptions['nestedRoots']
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
