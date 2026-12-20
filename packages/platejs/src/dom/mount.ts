import {
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  isDocumentSession,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
  setEditorViewState,
  subscribeEditorViewState,
  type TextSelection,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';
import {
  clearDropIndicators,
  type DOMDragPortApi,
  type DragRuntimeHandle,
  type DropIndicator,
  getAllMountedViews,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  registerMountedView,
  setLastFocusedMountedView,
  subscribeDropIndicator,
} from './drag-registry';
import { createForeignSurfaceRegistry } from './foreign-surface';
import { attachInputController, fromDOMPoint } from './input';
import { comparePoints } from './input-helpers';
import { forwardParentPort } from './input/parent-port';
import { registerMountedRootEditable } from './input/root-state';
import {
  createRuntimeDecorateTextLeaf,
  createRuntimeNodeDecoratorSync,
  invalidateRuntimeItems,
} from './mount-decorators';
import {
  ensureSelectionVisible,
  type MountScrollIntoViewOptions,
  scrollTargetIntoView,
} from './mount-scroll';
import { registerClosedShadowRoot } from './platform';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import {
  type DecorationDriver,
  type DOMSpec,
  type DOMSyncTrack,
  type MountedEditorHandle,
  type MountOptions,
  SLOT_DIRTY_ALL,
} from './types';

export {
  clearDropIndicators,
  type DOMDragPortApi,
  type DropIndicator,
  getAllMountedViews,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  subscribeDropIndicator,
};

const ceAttr = (ro: boolean) => (ro ? 'false' : 'true');
const isPoint = (value: unknown): value is Point =>
  !!value &&
  typeof value === 'object' &&
  'path' in value &&
  Array.isArray(value.path) &&
  'offset' in value;

const isRange = (value: unknown): value is TextSelection =>
  !!value &&
  typeof value === 'object' &&
  'anchor' in value &&
  'focus' in value &&
  isPoint(value.anchor) &&
  isPoint(value.focus);

const rangeRoot = ({ root, anchor, focus }: TextSelection) =>
  root ?? anchor.root ?? focus.root;

/** Mounts a headless Plate editor instance into a DOM host element. */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountOptions = {}
): MountedEditorHandle {
  // A projected view cannot attach plugins, but its transactions use the owner's kit.
  const parentEditor = EDITOR_INTERNALS.get(editor)?.parentEditor;
  const { peerViews } = options;
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = adopt ? host : doc.createElement('div');
  const { domSpec: baseDomSpec } = options;
  const rawRoot = options.root ?? editor.read.view?.root?.();
  const root = rawRoot === 'main' ? undefined : rawRoot;
  let activeDecorations = options.decorations;
  let appliedAttrKeys: Set<string> | null = null;

  const setOrRemoveAttr = (name: string, val: string | undefined) => {
    if (val) editable.setAttribute(name, val);
    else editable.removeAttribute(name);
  };

  const applyEditableAttrs = (
    attrs: Readonly<Record<string, string | undefined>> | undefined
  ) => {
    if (appliedAttrKeys?.size) {
      for (const prevKey of appliedAttrKeys) {
        if (attrs?.[prevKey] !== undefined) continue;
        if (prevKey === 'role') {
          editable.setAttribute('role', 'textbox');
        } else if (
          prevKey === 'aria-multiline' &&
          (!attrs || !('aria-multiline' in attrs))
        ) {
          editable.setAttribute('aria-multiline', 'true');
        } else {
          editable.removeAttribute(prevKey);
        }
        appliedAttrKeys.delete(prevKey);
      }
    }
    if (!attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
      if (k.toLowerCase().startsWith('on')) continue;
      if (v === undefined) {
        editable.removeAttribute(k);
        appliedAttrKeys?.delete(k);
      } else {
        editable.setAttribute(k, v);
        (appliedAttrKeys ??= new Set<string>()).add(k);
      }
    }
  };

  const withEditorClass = (className: string | undefined): string =>
    className
      ? className.split(/\s+/).includes('editor-editor')
        ? className
        : `editor-editor ${className}`
      : 'editor-editor';

  const applyVisualPatch = (
    patch: Pick<
      MountOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    isInit: boolean
  ) => {
    if (!adopt && (isInit || 'className' in patch)) {
      editable.className = withEditorClass(patch.className);
    } else if (
      adopt &&
      isInit &&
      !editable.classList.contains('editor-editor')
    ) {
      editable.classList.add('editor-editor');
    }
    if ('placeholder' in patch && (!isInit || patch.placeholder)) {
      setOrRemoveAttr('data-placeholder', patch.placeholder);
    }
    if ('spellCheck' in patch && (!isInit || patch.spellCheck !== undefined)) {
      const sc = patch.spellCheck;
      if (sc !== undefined) editable.spellcheck = sc;
      setOrRemoveAttr('spellcheck', sc !== undefined ? String(sc) : undefined);
    }
    if (isInit || 'attributes' in patch) applyEditableAttrs(patch.attributes);
  };

  let mountReadOnly: boolean | undefined =
    options.readOnly !== undefined ? Boolean(options.readOnly) : undefined;
  let domHostPort: DOMHostPortApi | undefined;
  const computeReadOnly = (): boolean => {
    if (mountReadOnly === true) return true;
    const controls = EDITOR_INTERNALS.get(editor);
    return controls?.isReadOnly
      ? controls.isReadOnly(domHostPort)
      : Boolean(editor.read.readOnly());
  };
  let isReadOnlyState = computeReadOnly();

  editable.setAttribute('contenteditable', ceAttr(isReadOnlyState));
  editable.setAttribute('role', 'textbox');
  editable.setAttribute('data-editor', 'true');
  editable.setAttribute('data-editor-root', root ?? 'main');
  editable.setAttribute('aria-multiline', 'true');
  applyVisualPatch(options, true);

  const syncWidgetContentReadOnly = (ro: boolean, initialMount = false) => {
    const activeHoles = slotView.getActiveHoles?.();
    if (activeHoles) {
      if (activeHoles.size === 0) return;
      if (
        initialMount &&
        ![...activeHoles.values()].some((h) => h.contentDOM)
      ) {
        return;
      }
    }
    for (const el of editable.querySelectorAll(
      '[data-widget-content="true"]'
    )) {
      let cur = el.parentElement;
      let nonEditableAnc: boolean | undefined;
      while (cur && cur !== editable) {
        if (
          cur.hasAttribute('data-foreign-surface') ||
          cur.hasAttribute('data-editor-root')
        ) {
          cur = null;
          break;
        }
        if (nonEditableAnc === undefined) {
          const ce = cur.getAttribute('contenteditable');
          if (ce === 'false') nonEditableAnc = true;
          else if (ce === 'true' || ce === '') nonEditableAnc = false;
        }
        cur = cur.parentElement;
      }
      if (cur !== editable) continue;
      const p = el.parentElement;
      const isInlineVoid = Boolean(
        p?.getAttribute('data-editor-void') === 'true' &&
        (p.hasAttribute('data-editor-inline') || el.tagName === 'SPAN')
      );
      const nextCe =
        isInlineVoid || ro
          ? 'false'
          : el.getAttribute('data-editor-spacer') === 'true'
            ? null
            : nonEditableAnc
              ? 'true'
              : null;
      if (nextCe === null) {
        if (el.hasAttribute('contenteditable')) {
          el.removeAttribute('contenteditable');
        }
      } else if (el.getAttribute('contenteditable') !== nextCe) {
        el.setAttribute('contenteditable', nextCe);
      }
    }
  };

  const runtimeDecorators = editor._runtimeDecorators ?? [];
  const hasRuntimeDecorators = runtimeDecorators.length > 0;
  const runtimeDecorateTextLeaf = hasRuntimeDecorators
    ? createRuntimeDecorateTextLeaf(editor)
    : undefined;
  let runtimeNodeDecorators: {
    readonly clear: () => void;
    readonly sync: () => void;
  } | null = null;
  const decorateTextLeaf: DOMSpec['decorateTextLeaf'] = runtimeDecorateTextLeaf;
  const domSpec =
    baseDomSpec?.decorateTextLeaf || !decorateTextLeaf
      ? baseDomSpec
      : { ...baseDomSpec, decorateTextLeaf };
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  let decorationDriver: DecorationDriver | null = null;
  let destroyed = false;

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as unknown as NodeKey);
  const blockAt = (idx: number) => editor.read.blockAt(idx, root);
  const resolveDomPoint = (pt: Point, preferAfterBoundary = false) =>
    toDOMPoint(slotView, pt, null, blockAt, preferAfterBoundary);
  let liveViewport = options.viewport;
  const isSubView = Boolean(parentEditor);

  const slotView =
    options.virtualize && options.toroidal
      ? options.toroidal(editable, domSpec, options.widgetHooks, {
          editor,
          estimatedBlockSize: options.estimatedBlockSize,
          isReadOnly: () => isReadOnlyState,
          kit: () => editor.kit,
          overscan: options.overscan,
          schema: editor.kit.schema,
          viewportHeightPx: options.viewportHeightPx,
        })
      : createLinearSlotView(
          editable,
          domSpec,
          options.widgetHooks,
          () => editor.kit.schema,
          () => editor.kit,
          () => isReadOnlyState,
          editor,
          options
        );

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(blockAt, () => editor.read.blockCount(root));
  }
  slotView.setChildrenProvider?.(() => editor.read.children(root));
  if (hasRuntimeDecorators) {
    runtimeNodeDecorators = createRuntimeNodeDecoratorSync({
      editor,
      root,
      runtimeDecorators,
      slotView,
    });
  }

  const syncWidgets = () => {
    const onSync = options.widgetHooks?.onSyncHoles;
    const holes = onSync ? slotView.getActiveHoles?.() : undefined;
    if (holes && onSync) onSync(holes);
  };

  const syncDecorations = () => {
    if (!activeDecorations) {
      decorationDriver?.sync(editable, [], () => null);
      return;
    }
    decorationDriver ??= options.highlights?.() ?? null;
    if (!decorationDriver) return;
    decorationDriver.sync(editable, activeDecorations(editor), resolveDomPoint);
  };

  let autoForeignDisposers: Map<HTMLElement, () => void> | null = null;
  const syncForeignSurfaces = (initialMount = false) => {
    if (autoForeignDisposers?.size) {
      for (const [el, dispose] of autoForeignDisposers) {
        if (!el.isConnected || !editable.contains(el)) {
          dispose();
          autoForeignDisposers.delete(el);
        }
      }
    }
    if (
      (!domSpec?.element && editor.kit.domElementSpecs.size === 0) ||
      (!initialMount &&
        !domSpec?.element &&
        !slotView.getActiveHoles?.().size &&
        !autoForeignDisposers?.size)
    ) {
      return;
    }
    const found = editable.querySelectorAll<HTMLElement>(
      '[data-foreign-surface]'
    );
    if (found.length === 0) return;
    const existing = new Set(foreignSurfaces.entries().map((e) => e.element));
    for (const el of found) {
      if (existing.has(el)) continue;
      const k = el.getAttribute('data-foreign-surface');
      (autoForeignDisposers ??= new Map<HTMLElement, () => void>()).set(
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
  };

  const syncAfterDom = (
    forceRo = isReadOnlyState,
    withDeco = true,
    initialMount = false
  ) => {
    syncForeignSurfaces(initialMount);
    runtimeNodeDecorators?.sync();
    if (forceRo) syncWidgetContentReadOnly(isReadOnlyState, initialMount);
    if (withDeco && (activeDecorations || decorationDriver)) syncDecorations();
  };

  const initialChunks = editor.read.chunks(root);
  const initialChildren =
    slotView.isVirtualized && initialChunks ? [] : editor.read.children(root);
  if (!adopt) host.appendChild(editable);
  for (
    let rn: Node = editable.getRootNode();
    rn.nodeType === 11;
    rn = (rn as ShadowRoot).host.getRootNode()
  ) {
    const sr = rn as ShadowRoot;
    if (!sr.host) break;
    registerClosedShadowRoot(sr.host, sr);
  }
  const scrollTarget =
    options.scrollContainer ?? (adopt ? editable.parentElement : host);
  const attachSlotView = () =>
    slotView.attach?.(editable, options.slotScrollContainer ?? scrollTarget);
  if (slotView.isVirtualized) attachSlotView();
  if (adopt && !slotView.isVirtualized && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else {
    slotView.mountAll(initialChildren, resolveKey, initialChunks);
  }
  if (!slotView.isVirtualized) attachSlotView();
  syncAfterDom(isReadOnlyState || adopt, true, true);

  let dragRuntimeHandle: DragRuntimeHandle | null = null;
  const dragRuntimeBridge = {
    handleDragStart: (event: DragEvent) => {
      if (dragRuntimeHandle) {
        dragRuntimeHandle.handleDragStart(event);
      }
    },
    resetDrag: () => {
      dragRuntimeHandle?.resetDrag();
    },
  };

  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    {
      ...options,
      dragSession: dragRuntimeBridge,
      readOnly: isReadOnlyState,
      root,
    }
  );
  const isElFocused = (el: HTMLElement): boolean => {
    const rn = el.getRootNode();
    const active =
      rn.nodeType === 11
        ? (rn as ShadowRoot).activeElement
        : el.ownerDocument.activeElement;
    return active === el || Boolean(active && el.contains(active));
  };

  const { syncSelectionToDOM } = inputController;
  const mountedViewEntry: MountedViewEntry = {
    editable,
    editor,
    getBlockElement: slotView.getBlockElement,
    host,
    isReadOnly: () => isReadOnlyState,
    resolveDOMPoint: (point, preferAfterBoundary) =>
      resolvePointToDOM(point, preferAfterBoundary),
    resolveDOMRange: (range) => resolveRangeToDOM(range),
    reveal: (target, scrollOpts) =>
      reveal(target, scrollOpts as MountScrollIntoViewOptions | undefined),
    root,
    scrollContainer: scrollTarget,
    syncSelectionToDOM,
  };
  const unregisterMountedView = registerMountedView(mountedViewEntry);
  const unregisterCoreMountedView = peerViews?.registerMountedView(
    editor,
    root
  );

  let dragDriver: unknown;
  const syncDragRuntime = () => {
    const attachDrag =
      options.dragRuntime ??
      editor.kit.slots.get('dragRuntime')?.[0]?.component;
    if (dragDriver === attachDrag) return;
    dragDriver = attachDrag;
    dragRuntimeHandle?.destroy();
    dragRuntimeHandle = null;
    if (typeof attachDrag === 'function') {
      dragRuntimeHandle = (
        attachDrag as NonNullable<MountOptions['dragRuntime']>
      )(editable, editor, {
        isReadOnly: () => isReadOnlyState,
        root,
        scrollContainer: scrollTarget,
        syncSelectionToDOM,
        view: mountedViewEntry,
      });
    }
  };
  syncDragRuntime();

  const isNested = ({ editable: inner }: MountedViewEntry): boolean => {
    if (editable.contains(inner)) return true;
    try {
      return editable.contains(
        inner.ownerDocument.defaultView?.frameElement ?? null
      );
    } catch {
      return false;
    }
  };

  const isViewFocused = (v: MountedViewEntry): boolean =>
    isElFocused(v.editable);

  const nodePath = (target: unknown, viewRoot?: string) =>
    Array.isArray(target)
      ? (target as Path)
      : editor.read.nodes?.path(
          target as Descendant | NodeKey,
          viewRoot ?? 'main'
        );

  const findDOMNodeInView = (
    view: MountedViewEntry,
    target: unknown
  ): HTMLElement | null => {
    const findByKey = (scope: HTMLElement, value: string | number) => {
      const key = String(value).replace(/["\\]/g, '\\$&');
      return (
        scope.querySelector<HTMLElement>(
          `[data-editor-node-key="${key}"],[data-node-key="${key}"]`
        ) ?? scope.querySelector<HTMLElement>(`[data-widget-key="${key}"]`)
      );
    };
    if (typeof target === 'string' || typeof target === 'number') {
      const el = findByKey(view.editable, target);
      if (el) return el;
    }
    const p = nodePath(target, view.root);
    if (!p?.length) return null;
    const blockEl = view.getBlockElement(p[0]);
    if (!blockEl) return null;
    if (p.length > 1) {
      const node = editor.read.node(p, view.root);
      if (!node) return null;
      const key = editor.read.key(node, view.root);
      return (key != null && findByKey(blockEl, key)) || blockEl;
    }
    const wKey = blockEl.getAttribute('data-widget-key');
    if (wKey && !blockEl.hasAttribute('data-editor-node-key')) {
      return findByKey(blockEl, wKey) ?? blockEl;
    }
    return blockEl;
  };

  const isSameRootEditor = (target: unknown, ed: Editor): boolean => {
    if (target === ed) return true;
    if (!target || typeof target !== 'object') return false;
    const ti = EDITOR_INTERNALS.get(target as Editor);
    const ei = EDITOR_INTERNALS.get(ed);
    if (!ti) return false;
    if (ei && ti.getRawSession() === ei.getRawSession()) return true;
    const rootOf = (start: Editor) => {
      let c = start;
      for (
        let d = 0, p;
        d < 16 && (p = EDITOR_INTERNALS.get(c)?.parentEditor) && p !== c;
        d += 1
      ) {
        c = p;
      }
      return c;
    };
    return rootOf(target as Editor) === rootOf(ed);
  };

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const views = getMountedViewsForEditor(editor);
    const active =
      views.findLast(isViewFocused) ??
      getLastFocusedViewForEditor(editor) ??
      mountedViewEntry;
    if (isSameRootEditor(target, editor)) return active.editable;
    for (const view of [active, ...views.filter((v) => v !== active)]) {
      const node = findDOMNodeInView(view, target);
      if (node) return node;
    }
    return null;
  };
  const findPathForDOMNode = (domNode: unknown): Path | null => {
    if (!domNode || typeof domNode !== 'object') return null;
    const el =
      domNode instanceof HTMLElement
        ? domNode
        : (domNode as Node).parentElement;
    if (!el || !editable.contains(el)) return null;
    const nearestEditable = el.closest('[data-editor="true"]');
    if (nearestEditable && nearestEditable !== editable) return null;
    const keyedEl = el.closest<HTMLElement>(
      '[data-editor-node="element"][data-editor-node-key], [data-widget-key]'
    );
    if (keyedEl && editable.contains(keyedEl)) {
      const rawKey =
        keyedEl.getAttribute('data-editor-node-key') ??
        keyedEl.getAttribute('data-widget-key');
      if (rawKey) {
        const resolvedPath = editor.read.nodes?.path(rawKey, root);
        if (resolvedPath) return resolvedPath;
      }
    }
    for (let i = 0, n = editor.read.blockCount(root); i < n; i += 1) {
      const b = slotView.getBlockElement(i);
      if (b && (b === el || b.contains(el))) return [i];
    }
    return null;
  };
  const normalizeTargetRoot = (raw: unknown): string | undefined =>
    typeof raw === 'string' && raw.length > 0 && raw !== 'main'
      ? raw
      : undefined;

  const findViewForRoot = (raw?: string) => {
    const targetRoot = normalizeTargetRoot(raw);
    if (targetRoot === root) return mountedViewEntry;
    const views = getMountedViewsForEditor(editor).filter(
      (v) => v.root === targetRoot
    );
    return views.find(isViewFocused) ?? views[0];
  };

  const resolvePointToDOM = (
    point: unknown,
    preferAfterBoundary = false
  ): { readonly node: Node; readonly offset: number } | null => {
    if (!isPoint(point)) return null;
    const view = findViewForRoot(point.root ?? root);
    if (view !== mountedViewEntry) {
      return view?.resolveDOMPoint?.(point, preferAfterBoundary) ?? null;
    }
    const domPt = resolveDomPoint(point, preferAfterBoundary);
    return domPt ? { node: domPt[0], offset: domPt[1] } : null;
  };
  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (!isRange(range)) return null;
    const view = findViewForRoot(rangeRoot(range) ?? root);
    if (view !== mountedViewEntry) {
      return view?.resolveDOMRange?.(range) ?? null;
    }
    const { anchor, focus } = range;
    const order = comparePoints(anchor, focus);
    const s = resolveDomPoint(order > 0 ? focus : anchor, order !== 0);
    const e = order === 0 ? s : resolveDomPoint(order > 0 ? anchor : focus);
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
    isViewFocused(mountedViewEntry) ||
    getMountedViewsForEditor(editor).some(
      (v) =>
        v !== mountedViewEntry &&
        (!isSubView || isNested(v)) &&
        isViewFocused(v)
    );
  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? editor.read.node(p, root) : null;
  };
  const resolvePoint = (domNode: unknown, offset: number) => {
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const makeTextRange = (anchor: Point, focus = anchor) => ({
    anchor: root === undefined ? anchor : { ...anchor, root },
    focus: root === undefined ? focus : { ...focus, root },
    kind: 'text' as const,
    ...(root !== undefined ? { root } : {}),
  });
  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
    const ev = event as {
      readonly clientX?: number;
      readonly clientY?: number;
      readonly target?: unknown;
    } | null;
    const cx = ev?.clientX;
    const cy = ev?.clientY;
    if (
      typeof cx === 'number' &&
      typeof cy === 'number' &&
      Number.isFinite(cx) &&
      Number.isFinite(cy)
    ) {
      const d = doc as Document & {
        caretPositionFromPoint?: (
          x: number,
          y: number
        ) => { readonly offset: number; readonly offsetNode: Node } | null;
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
      };
      const pos = d.caretPositionFromPoint?.(cx, cy);
      // oxlint-disable-next-line typescript/no-deprecated -- Safari/older Chromium fallback when caretPositionFromPoint is unavailable
      const r = pos ? null : d.caretRangeFromPoint?.(cx, cy);
      const node = pos?.offsetNode ?? r?.startContainer ?? null;
      if (node && editable.contains(node)) {
        const resolved = fromDOMPoint(
          editable,
          blockAt,
          node,
          pos?.offset ?? r?.startOffset ?? 0
        );
        if (resolved) return makeTextRange(resolved);
      }
    }
    const pt = resolvePoint(ev?.target, 0);
    return pt ? makeTextRange(pt) : null;
  };
  const resolveRange = (
    domRange: Range | globalThis.Selection | null,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    if (!domRange || typeof domRange !== 'object') return null;
    const endpoint = (node: Node | null, offset: number) =>
      fromDOMPoint(editable, blockAt, node, offset) ??
      (opts?.exactMatch ? null : resolvePoint(node, offset));
    const selection = 'anchorNode' in domRange;
    const a = selection
      ? endpoint(domRange.anchorNode, domRange.anchorOffset)
      : endpoint(domRange.startContainer, domRange.startOffset);
    const f = selection
      ? endpoint(domRange.focusNode, domRange.focusOffset)
      : endpoint(domRange.endContainer, domRange.endOffset);
    return a && f ? makeTextRange(a, f) : null;
  };
  let repairTextHosts: (() => void) | null = null;

  const revealVirtualBlockIfOffscreen = (index: number) => {
    if (index < 0 || index >= editor.read.blockCount(root)) return false;
    const metrics = slotView.getBlockOffset?.(index);
    const vp = slotView.getViewportMetrics?.();
    if (!metrics || !vp || !slotView.scrollTo) return false;
    if (
      metrics.offset >= vp.scrollTop &&
      metrics.offset + metrics.height <= vp.scrollTop + vp.viewportHeight &&
      slotView.getBlockElement(index)
    ) {
      return false;
    }
    slotView.scrollTo(
      Math.max(
        0,
        Math.round(
          metrics.offset - Math.max(0, (vp.viewportHeight - metrics.height) / 3)
        )
      )
    );
    repairTextHosts?.();
    return true;
  };
  const resolvePrimaryScrollContainer = () =>
    options.scrollContainer ?? scrollTarget ?? null;
  const reveal = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
  ): boolean => {
    const range = isRange(target)
      ? target
      : isPoint(target)
        ? { anchor: target, focus: target }
        : null;
    if (range) {
      const view = findViewForRoot(rangeRoot(range) ?? root);
      if (view !== mountedViewEntry) {
        return view?.reveal?.(target, scrollOpts) ?? false;
      }
    }
    const path = range?.anchor.path ?? nodePath(target, root);
    if (!path && !range && target != null) {
      for (const view of getMountedViewsForEditor(editor)) {
        if (view.root === root) continue;
        const other = nodePath(target, view.root);
        if (other) return view.reveal?.(other, scrollOpts) ?? false;
      }
    }
    let revealed = false;
    if (path?.length) {
      revealed = liveViewport?.reveal?.(path, 'auto') === true;
      if (slotView.isVirtualized && revealVirtualBlockIfOffscreen(path[0])) {
        revealed = true;
      }
    }
    if (!scrollOpts || (scrollOpts !== true && scrollOpts.scroll === false)) {
      return revealed;
    }
    const location =
      resolveRangeToDOM(range) ??
      (path
        ? findDOMNodeInView(mountedViewEntry, path)
        : findDOMNodeForTarget(target));
    if (!location) return revealed;
    scrollTargetIntoView(location, resolvePrimaryScrollContainer(), scrollOpts);
    return true;
  };

  const patchBlockAt = (
    i: number,
    block: Descendant | null | undefined
  ): boolean => {
    if (!block) return false;
    if (slotView.isPinned?.(i, 'composition')) {
      inputController.markDeferredCompositionBlock(i);
      return false;
    }
    slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
    return true;
  };

  const patchMountedBlocks = (
    children: readonly Descendant[],
    keys?: ReadonlySet<string | number>
  ): boolean | undefined => {
    let patched = false;
    const mounted = slotView.isVirtualized
      ? slotView.getMountedBlockIndices?.()
      : undefined;
    if (!mounted && slotView.getMountedCount() !== children.length) {
      return undefined;
    }
    for (const i of mounted ?? children.keys()) {
      const block = children[i];
      if (!block || (keys && !keys.has(resolveKey(block)))) continue;
      if (patchBlockAt(i, block)) patched = true;
    }
    return patched;
  };

  const redrawBlocks = (keys?: ReadonlyArray<string | number>) => {
    if (destroyed) return;
    if (!keys?.length) refreshInPlace();
    else {
      patchMountedBlocks(editor.read.children(root), new Set(keys));
      syncAfterDom();
    }
  };

  const revealActive = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
  ): boolean => {
    const v = getLastFocusedViewForEditor(editor);
    return !isSubView &&
      v &&
      v.root === root &&
      v !== mountedViewEntry &&
      v.reveal
      ? v.reveal(target, scrollOpts)
      : reveal(target, scrollOpts);
  };

  domHostPort = {
    blur: () => {
      const targetView = isSubView
        ? mountedViewEntry
        : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
      targetView.editable.blur();
    },
    get drag() {
      return dragRuntimeHandle?.dragApi;
    },
    editable: (rootName?: string) => {
      if (typeof rootName !== 'string' || !rootName) return editable;
      return findViewForRoot(rootName)?.editable ?? null;
    },
    findEventRange,
    focus: (focusOpts) => {
      const effectiveFocusOpts =
        focusOpts === undefined &&
        editable.getAttribute('data-editor-virtualized') === 'true'
          ? { preventScroll: true }
          : focusOpts;
      editable.focus(effectiveFocusOpts);
      const focused = isFocused();
      if (focused) mountedViewEntry.syncSelectionToDOM(undefined, true);
      return focused;
    },
    isComposing: () => inputController.isComposing(),
    isFocused,
    isReadOnly: () => !options.localReadOnly && mountReadOnly === true,
    redrawBlocks,
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMPoint: (point: unknown, preferAfterBoundary?: boolean) => {
      const resolved = resolvePointToDOM(point, preferAfterBoundary);
      return resolved ? ([resolved.node, resolved.offset] as const) : null;
    },
    resolveDOMRange: resolveRangeToDOM,
    resolveEventRange: findEventRange,
    resolveNode,
    resolvePoint,
    resolveRange,
    resolveRangeRect: (range) => {
      const rect = resolveRangeToDOM(range)?.getBoundingClientRect?.();
      return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
    },
    resolveWindow: () => doc.defaultView ?? null,
    visibleRect: (element) => {
      const win = doc.defaultView;
      if (!win || !(element instanceof win.Element)) return null;
      const rect = element.getBoundingClientRect();
      let top = Math.max(0, rect.top);
      let left = Math.max(0, rect.left);
      let right = Math.min(win.innerWidth, rect.right);
      let bottom = Math.min(win.innerHeight, rect.bottom);
      for (
        let parent = element.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const { overflowX, overflowY } = win.getComputedStyle(parent);
        const box = parent.getBoundingClientRect();
        if (overflowX && overflowX !== 'visible') {
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        if (overflowY && overflowY !== 'visible') {
          top = Math.max(top, box.top);
          bottom = Math.min(bottom, box.bottom);
        }
      }
      return right > left && bottom > top
        ? new win.DOMRect(left, top, right - left, bottom - top)
        : null;
    },
    reveal: revealActive,
    root: () => host,
    scroll: () => resolvePrimaryScrollContainer() ?? editable,
    scrollIntoView: (
      target?: unknown,
      scrollOpts?: Record<string, unknown>
    ) => {
      revealActive(target, scrollOpts ?? {});
      return () => {};
    },
    select: (target) => {
      if (target === null || (typeof target === 'object' && 'kind' in target)) {
        editor.tx((t) => t.setSelection(target as Selection | null));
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

  const isMainRoot = root === undefined;
  let stopForwarding: (() => void) | undefined;
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!domHostPort) return false;
    if (isSubView) {
      if (attach) {
        setViewLocalPort(editor, DOMHostPort, domHostPort);
        if (
          parentEditor &&
          isMainRoot &&
          !(
            typeof editor.read.view.isProjected === 'function' &&
            editor.read.view.isProjected()
          )
        ) {
          stopForwarding = forwardParentPort(
            parentEditor,
            domHostPort,
            () => isReadOnlyState
          );
        }
      } else {
        stopForwarding?.();
        clearViewLocalPort(editor, DOMHostPort, domHostPort);
      }
      return attach;
    }
    if (!isDocumentSession(s)) return false;
    if (!attach) {
      s.unregisterPort(DOMHostPort, domHostPort);
      return false;
    }
    const existing = s.getPort(DOMHostPort);
    if (
      !existing ||
      (isMainRoot
        ? !isReadOnlyState || existing.isReadOnly()
        : existing.isReadOnly() && !isReadOnlyState)
    ) {
      s.replacePort(DOMHostPort, domHostPort);
      return true;
    }
    return false;
  };
  let boundSession = editor.getSession();
  const portBoundOnInit = bindPort(boundSession, true);

  const refreshInjectedSpecs = (keys?: ReadonlyArray<string | number>) => {
    if (destroyed || editor.kit.injects.length === 0) return;
    if (Array.isArray(keys) && keys.length > 0) {
      redrawBlocks(keys);
      return;
    }
    patchMountedBlocks(editor.read.children(root));
  };
  const isEditableFocusTarget = (target: EventTarget | null): boolean => {
    if (target === editable) return true;
    if (!(target instanceof Node) || !editable.contains(target)) return false;
    let cur = target instanceof HTMLElement ? target : target.parentElement;
    if (!cur) return false;
    const nearest = cur.closest('[data-editor="true"]');
    if (nearest && nearest !== editable) return false;
    let sawInteractive = false;
    while (cur && cur !== editable) {
      if (cur.matches('button,input,textarea,select,[role="button"]')) {
        sawInteractive = true;
      }
      if (cur.hasAttribute('data-foreign-surface')) return false;
      const ce = cur.getAttribute('contenteditable');
      if (ce === 'false') return false;
      if (ce === 'true' || ce === '') return !sawInteractive;
      cur = cur.parentElement;
    }
    return !sawInteractive;
  };
  const onFocus = (ev: Event) => {
    if (!isEditableFocusTarget(ev.target)) return;
    if (!isSubView) {
      setLastFocusedMountedView(mountedViewEntry);
    }
    setEditorViewState(editor, { focused: true });
    refreshInjectedSpecs();
    if (
      peerViews?.hasPeerViews(editor) &&
      !peerViews?.holdsViewCaret(editor) &&
      !inputController.isPointerPressed?.()
    ) {
      const parked = peerViews?.resolveParkedViewCaret(editor);
      if (parked) {
        peerViews?.claimViewCaret(editor, parked, { origin: 'dom:selection' });
        syncSelectionToDOM(undefined, true);
      }
    }
  };
  const onFocusOut = (ev: Event) => {
    if (isEditableFocusTarget((ev as FocusEvent).relatedTarget)) return;
    setEditorViewState(editor, { focused: false });
    refreshInjectedSpecs();
  };
  editable.addEventListener('focusin', onFocus);
  editable.addEventListener('focusout', onFocusOut);

  const refreshReadOnly = (notify = false) => {
    const nextRo = computeReadOnly();
    if (nextRo === isReadOnlyState) return;
    isReadOnlyState = nextRo;
    editable.setAttribute('contenteditable', ceAttr(nextRo));
    syncWidgetContentReadOnly(nextRo);
    inputController.updateReadOnly(nextRo);
    if (notify) EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
  };
  if (portBoundOnInit) refreshReadOnly();

  const unsubViewState = subscribeEditorViewState(editor, () => {
    if (!destroyed) refreshReadOnly();
  });

  const unsubViewport = slotView.onViewportChange?.(() => syncAfterDom());

  let revealFrame = 0;
  let heldViewCaret = peerViews?.holdsViewCaret(editor);
  const unsubCommit = editor.subscribe((commit) => {
    if (commit.kitChanged) {
      syncDragRuntime();
    }
    const wasViewCaretHolder = heldViewCaret;
    if (commit.sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
      bindPort(boundSession, true);
      inputController.onSessionSwapped();
    }
    inputController.invalidatePendingNativeInsert();
    const isNativeInsert =
      inputController.isCommittingNativeInsert() &&
      !commit.sessionSwapped &&
      !commit.kitChanged &&
      commit.docChanged &&
      commit.steps.length > 0 &&
      commit.steps.every(
        (step) => step.kind === 'spliceText' || step.kind === 'setSelection'
      );
    const track: DOMSyncTrack = {
      node: inputController.getCachedSelectionAnchor(),
      structural: false,
      written: false,
    };
    inputController.ensurePeerTracking?.();
    const structureChanged = reconcileCommitToDOM(
      slotView,
      editor,
      commit,
      root,
      resolveKey,
      track,
      (blockIdx) => inputController.markDeferredCompositionBlock(blockIdx)
    );
    if (
      commit.sessionSwapped ||
      commit.kitChanged ||
      (track.structural &&
        (isReadOnlyState ||
          Boolean(runtimeNodeDecorators) ||
          Boolean(domSpec?.element) ||
          editor.kit.domElementSpecs.size > 0 ||
          Boolean(autoForeignDisposers?.size)))
    ) {
      syncAfterDom(isReadOnlyState, false);
    } else if (hasRuntimeDecorators && commit.docChanged) {
      runtimeNodeDecorators?.sync();
    }
    if (activeDecorations) syncDecorations();
    const origin = commit.meta.origin ?? '';
    const isHistoryReplay =
      origin === 'history:undo' || origin === 'history:redo';
    const isLocalUserCommit =
      isHistoryReplay ||
      (origin.startsWith('input:') && origin !== 'input:selectAll') ||
      origin.startsWith('clipboard:') ||
      origin === 'paste';
    if (
      slotView.isVirtualized &&
      isLocalUserCommit &&
      (commit.docChanged || commit.selectionChanged)
    ) {
      const sel = editor.read.selection();
      if (sel && sel.kind === 'text') {
        const anchorIdx = sel.anchor.path[0] ?? 0;
        const focusIdx = sel.focus.path[0] ?? 0;
        const targetIdx = isHistoryReplay
          ? Math.min(anchorIdx, focusIdx)
          : focusIdx;
        revealVirtualBlockIfOffscreen(targetIdx);
      }
    }
    const hasExplicitSetSelection = commit.steps.some(
      (step) => step.kind === 'setSelection'
    );
    let preservedTransformedCaret = false;
    if (
      peerViews?.hasPeerViews(editor) &&
      wasViewCaretHolder &&
      commit.docChanged &&
      commit.selectionChanged &&
      !hasExplicitSetSelection &&
      !peerViews?.holdsViewCaret(editor)
    ) {
      const liveSel = editor.read.selection();
      if (
        liveSel &&
        liveSel.kind === 'text' &&
        normalizeTargetRoot('root' in liveSel ? liveSel.root : undefined) ===
          root
      ) {
        peerViews?.claimViewCaret(editor, liveSel, { origin: 'dom:selection' });
        inputController.onOwnCaretPreserved?.();
        preservedTransformedCaret = true;
      }
    }
    const skipNativeSelectionSync =
      isNativeInsert &&
      !track.written &&
      !track.structural &&
      !preservedTransformedCaret;
    if (
      !skipNativeSelectionSync &&
      (commit.selectionChanged || structureChanged) &&
      commit.meta.origin !== 'dom:selection' &&
      commit.meta.origin !== 'footnote:focus-definition' &&
      !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress &&
      (!peerViews?.hasPeerViews(editor) ||
        peerViews?.holdsViewCaret(editor) ||
        track.written ||
        structureChanged) &&
      syncLiveOrParkedSel(track, preservedTransformedCaret, true) &&
      isLocalUserCommit &&
      !revealFrame &&
      doc.defaultView &&
      isElFocused(editable)
    ) {
      revealFrame = doc.defaultView.requestAnimationFrame(() => {
        revealFrame = 0;
        if (
          !destroyed &&
          isElFocused(editable) &&
          !inputController.isComposing()
        ) {
          ensureSelectionVisible(editable, options.scrollContainer);
        }
      });
    }
    heldViewCaret = peerViews?.holdsViewCaret(editor);
  });

  const syncLiveOrParkedSel = (
    track?: DOMSyncTrack,
    forceReset = false,
    allowUnclaimed = false
  ) => {
    if (!peerViews?.hasPeerViews(editor) || peerViews?.holdsViewCaret(editor)) {
      syncSelectionToDOM(track, forceReset);
      return true;
    }
    if (isViewFocused(mountedViewEntry)) {
      const parked = peerViews?.resolveParkedViewCaret(editor);
      if (
        parked?.kind === 'text' &&
        (!inputController.isPointerPressed?.() ||
          (allowUnclaimed &&
            track?.written &&
            !track.structural &&
            inputController.captureUnclaimedPress?.() === true))
      ) {
        syncSelectionToDOM(track, false, parked);
      }
    }
    return false;
  };
  const detachInspector = options.inspect?.({
    clearNonTextFocusGuard: () => inputController.clearNonTextFocusGuard?.(),
    domSpec,
    editable,
    editor,
    flush: () => {
      if (destroyed) return;
      slotView.mountAll(
        editor.read.children(root),
        resolveKey,
        editor.read.chunks(root)
      );
      syncAfterDom();
      repairTextHosts?.();
      syncLiveOrParkedSel();
    },
    foreignSurfaces,
    hasPendingDOMSelectionImport: () =>
      inputController.hasPendingDOMSelectionImport?.() === true,
    registerTextHostRepair: (fn) => {
      repairTextHosts = fn;
    },
    root,
    slotView,
    syncSelectionToDOM: () => syncLiveOrParkedSel(),
  });

  const refreshInPlace = (opts?: unknown) => {
    if (destroyed) return;
    const indices =
      opts && typeof opts === 'object'
        ? (opts as { readonly blockIndices?: readonly number[] }).blockIndices
        : undefined;
    let patched = false;
    if (Array.isArray(indices)) {
      for (const i of new Set(indices)) {
        if (slotView.getBlockElement(i) && patchBlockAt(i, blockAt(i))) {
          patched = true;
        }
      }
    } else {
      const children = editor.read.children(root);
      const res = patchMountedBlocks(children);
      if (res === undefined) {
        if (inputController.isComposing()) {
          const curSel = editor.read.selection();
          if (curSel?.kind === 'text') {
            inputController.markDeferredCompositionBlock(
              curSel.anchor.path[0] ?? 0
            );
          }
          return;
        }
        slotView.mountAll(children, resolveKey, editor.read.chunks(root));
        patched = true;
      } else patched = res;
    }
    if (patched) {
      syncWidgets();
      syncAfterDom();
      if (!inputController.isComposing()) repairTextHosts?.();
      syncSelectionToDOM();
    }
  };

  const decoratorCleanups: Array<() => void> = [];
  if (hasRuntimeDecorators) {
    if (adopt) {
      refreshInPlace();
    }
    for (const entry of runtimeDecorators) {
      const dec = entry.decorate as
        | {
            readonly observe?: (ctx: {
              readonly editor: Editor;
              readonly refresh: (opts?: unknown) => void;
            }) => (() => void) | void;
          }
        | undefined;
      if (dec && typeof dec.observe === 'function') {
        try {
          const unsub = dec.observe({
            editor,
            refresh: (opts?: unknown) => {
              if (entry.decorate && typeof entry.decorate === 'object') {
                invalidateRuntimeItems(editor, entry.decorate);
              }
              refreshInPlace(opts);
            },
          });
          if (typeof unsub === 'function') decoratorCleanups.push(unsub);
        } catch {
          // isolate decorator observer setup errors
        }
      }
    }
  }

  const handle: MountedEditorHandle = {
    syncSelectionToDOM: (track, force, sel) =>
      syncSelectionToDOM(track, force, sel?.kind === 'text' ? sel : undefined),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (revealFrame) doc.defaultView?.cancelAnimationFrame(revealFrame);
      detachRoots?.();
      unregisterRoot();
      for (const cleanup of decoratorCleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // Ignore decorator cleanup failures during unmount.
        }
      }
      editable.removeEventListener('focusin', onFocus);
      editable.removeEventListener('focusout', onFocusOut);
      bindPort(boundSession, false);
      dragRuntimeHandle?.destroy();
      dragRuntimeHandle = null;
      unregisterCoreMountedView?.();
      unregisterMountedView();
      detachInspector?.();
      inputController.destroy();
      unsubViewState();
      unsubCommit();
      unsubViewport?.();
      decorationDriver?.destroy();
      decorationDriver = null;
      runtimeNodeDecorators?.clear();
      runtimeNodeDecorators = null;
      autoForeignDisposers?.forEach((d) => d());
      autoForeignDisposers?.clear();
      slotView.destroy?.();
      if (!adopt) {
        editable.replaceChildren();
        editable.remove();
      }
    },
    dom: editable,
    flush: () => refreshInPlace(),
    focus: (focusOpts) => {
      if (!destroyed) editable.focus(focusOpts);
    },
    foreignSurfaces,
    getActiveHoles: () => slotView.getActiveHoles?.() ?? new Map(),
    getBlockElement: slotView.getBlockElement,
    getMountedCount: slotView.getMountedCount,
    getSelection: editor.read.selection,
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
    pinBlock: (index, reason) => slotView.pinBlock?.(index, reason),
    scrollTo: (scrollTop) => {
      if (slotView.scrollTo) slotView.scrollTo(scrollTop);
      else {
        const scroller = options.scrollContainer ?? editable.parentElement;
        if (scroller) scroller.scrollTop = scrollTop;
      }
    },
    syncWidgets,
    unpinBlock: (index, reason) => slotView.unpinBlock?.(index, reason),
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
      if ('viewport' in patch) {
        liveViewport = patch.viewport;
      }
    },
  };

  const unregisterRoot = registerMountedRootEditable(
    editor,
    root ?? 'main',
    handle
  );
  const attachRoots =
    options.nestedRoots ??
    (editor.kit.slots.get('nestedRoots')?.[0]
      ?.component as MountOptions['nestedRoots']);
  const detachRoots = attachRoots?.({
    editor,
    handle,
    isReadOnly: () => isReadOnlyState,
    isTargetWithinThisEditable: isEditableFocusTarget,
    port: domHostPort,
    root,
  });
  if (options.autoFocus) editable.focus();
  return handle;
}
