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
import { normalizeRoot } from '../core/step-validate';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';
import {
  type DOMDragPortApi,
  type DragRuntimeHandle,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  registerMountedView,
  setLastFocusedMountedView,
} from './drag-registry';
import {
  collectShadowRoots,
  createForeignSurfaceRegistry,
} from './foreign-surface';
import { comparePoints, findEnclosingBlockEl } from './input-helpers';
import { attachInputController, fromDOMPoint } from './input/controller';
import { forwardParentPort } from './input/parent-port';
import {
  registerMountedRootEditable,
  unwrapModelEditorForRootFocus,
} from './input/root-state';
import {
  ensureSelectionVisible,
  type MountScrollIntoViewOptions,
  scrollTargetIntoView,
} from './mount-scroll';
import { getActiveElement, registerClosedShadowRoot } from './platform';
import { posAtCoords } from './pointer';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import {
  type DecorationDriver,
  type DOMSyncTrack,
  type MountedEditorHandle,
  type MountOptions,
  SLOT_DIRTY_ALL,
} from './types';

const ceAttr = (ro: boolean) => (ro ? 'false' : 'true');
const isPoint = (v: unknown): v is Point =>
  !!v &&
  typeof v === 'object' &&
  Array.isArray((v as Point).path) &&
  'offset' in v;
const isRange = (v: unknown): v is TextSelection =>
  !!v &&
  typeof v === 'object' &&
  isPoint((v as TextSelection).anchor) &&
  isPoint((v as TextSelection).focus);
const rangeRoot = ({ root, anchor, focus }: TextSelection) =>
  root ?? anchor.root ?? focus.root;

function findByKey(
  scope: HTMLElement,
  value: string | number
): HTMLElement | null {
  const key = String(value).replace(/["\\]/g, '\\$&');
  return (
    scope.querySelector<HTMLElement>(
      `[data-editor-node-key="${key}"],[data-node-key="${key}"]`
    ) ?? scope.querySelector<HTMLElement>(`[data-widget-key="${key}"]`)
  );
}

const isElFocused = (el: HTMLElement): boolean => {
  const active = getActiveElement(el.ownerDocument);
  return active === el || Boolean(active && el.contains(active));
};

function isSameRootEditor(target: unknown, ed: Editor): boolean {
  if (target === ed) return true;
  const ti =
    target && typeof target === 'object'
      ? EDITOR_INTERNALS.get(target as Editor)
      : undefined;
  return (
    !!ti &&
    (ti.getRawSession() === EDITOR_INTERNALS.get(ed)?.getRawSession() ||
      unwrapModelEditorForRootFocus(target as Editor) ===
        unwrapModelEditorForRootFocus(ed))
  );
}

/** Mounts a headless Plate editor instance into a DOM host element. */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountOptions = {}
): MountedEditorHandle {
  const parentEditor = EDITOR_INTERNALS.get(editor)?.parentEditor;
  const { peerViews, domSpec: baseDomSpec } = options;
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = adopt ? host : doc.createElement('div');
  const root = normalizeRoot(options.root ?? editor.read.view?.root?.());
  let activeDecorations = options.decorations;
  let appliedAttrKeys: Set<string> | null = null;

  const setAttr = (name: string, val: string | undefined) => {
    if (val) editable.setAttribute(name, val);
    else editable.removeAttribute(name);
  };

  const applyVisualPatch = (
    p: Pick<
      MountOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    init: boolean
  ) => {
    if (!adopt && (init || 'className' in p)) {
      const c = p.className;
      editable.className = c
        ? c.split(/\s+/).includes('editor-editor')
          ? c
          : `editor-editor ${c}`
        : 'editor-editor';
    } else if (adopt && init) editable.classList.add('editor-editor');
    if ('placeholder' in p && (!init || p.placeholder)) {
      setAttr('data-placeholder', p.placeholder);
    }
    const sc = p.spellCheck;
    if ('spellCheck' in p && (!init || sc !== undefined)) {
      if (sc !== undefined) editable.spellcheck = sc;
      setAttr('spellcheck', sc !== undefined ? String(sc) : undefined);
    }
    if (!init && !('attributes' in p)) return;
    const attrs = p.attributes;
    for (const k of appliedAttrKeys ?? []) {
      if (attrs?.[k] !== undefined) continue;
      setAttr(
        k,
        k === 'role'
          ? 'textbox'
          : k === 'aria-multiline' && !(attrs && k in attrs)
            ? 'true'
            : undefined
      );
      appliedAttrKeys?.delete(k);
    }
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (k.toLowerCase().startsWith('on')) continue;
      setAttr(k, v);
      if (v === undefined) appliedAttrKeys?.delete(k);
      else (appliedAttrKeys ??= new Set()).add(k);
    }
  };

  let mountReadOnly: boolean | undefined =
    options.readOnly !== undefined ? Boolean(options.readOnly) : undefined;
  let domHostPort: DOMHostPortApi | undefined;
  const computeReadOnly = () => {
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
    options.widgetHooks?.syncContentReadOnly?.(
      editable,
      ro,
      slotView.getActiveHoles?.(),
      initialMount
    );
  };

  const slotComp = (k: string) => editor.kit.slots.get(k)?.[0]?.component;
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  const decoOps = (options.runtimeDecoratorOps ??
    slotComp('runtimeDecorators')) as MountOptions['runtimeDecoratorOps'];
  const hasRuntimeDecorators = Boolean(decoOps && runtimeDecorators.length > 0);
  const decorateTextLeaf =
    hasRuntimeDecorators && decoOps
      ? decoOps.createTextLeaf(editor)
      : undefined;
  let runtimeNodeDecorators: {
    readonly clear: () => void;
    readonly sync: () => void;
  } | null = null;
  const domSpec =
    (baseDomSpec && 'decorateTextLeaf' in baseDomSpec) || !decorateTextLeaf
      ? baseDomSpec
      : {
          ...baseDomSpec,
          decorateTextLeaf,
          renderDecoratedLeaf:
            baseDomSpec?.renderDecoratedLeaf ?? decoOps?.renderLeaf,
        };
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
  if (hasRuntimeDecorators && decoOps) {
    runtimeNodeDecorators = decoOps.createNodeSync({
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
    decorationDriver?.sync(
      editable,
      activeDecorations(editor),
      resolveDomPoint
    );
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
      (!domSpec?.element && !editor.kit.domElementSpecs.size) ||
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
    for (const el of found) {
      if (foreignSurfaces.contains(el)?.element === el) continue;
      const k = el.getAttribute('data-foreign-surface');
      (autoForeignDisposers ??= new Map()).set(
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
  for (const sr of collectShadowRoots(editable)) {
    if (sr.host) registerClosedShadowRoot(sr.host, sr);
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
  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    {
      ...options,
      dragSession: {
        handleDragStart: (e: DragEvent) =>
          dragRuntimeHandle?.handleDragStart(e),
        resetDrag: () => dragRuntimeHandle?.resetDrag(),
      },
      readOnly: isReadOnlyState,
      root,
    }
  );
  const { syncSelectionToDOM } = inputController;

  const isViewFocused = (v: MountedViewEntry) => isElFocused(v.editable);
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
    if (typeof target === 'string' || typeof target === 'number') {
      const el = findByKey(view.editable, target);
      if (el) return el;
    }
    const p = nodePath(target, view.root);
    const blockEl = p?.length ? view.getBlockElement(p[0]) : null;
    if (!blockEl || !p) return null;
    if (p.length > 1) {
      const node = editor.read.node(p, view.root);
      const key = node ? editor.read.key(node, view.root) : null;
      return node ? (key != null && findByKey(blockEl, key)) || blockEl : null;
    }
    const wKey = blockEl.getAttribute('data-widget-key');
    return wKey && !blockEl.hasAttribute('data-editor-node-key')
      ? (findByKey(blockEl, wKey) ?? blockEl)
      : blockEl;
  };

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const views = getMountedViewsForEditor(editor);
    const active =
      views.findLast(isViewFocused) ??
      getLastFocusedViewForEditor(editor) ??
      mountedViewEntry;
    if (isSameRootEditor(target, editor)) return active.editable;
    for (const view of [active, ...views]) {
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
    const nearest = el.closest('[data-editor="true"]');
    if (nearest && nearest !== editable) return null;
    const keyed = el.closest<HTMLElement>(
      '[data-editor-node="element"][data-editor-node-key],[data-widget-key]'
    );
    const rawKey =
      keyed && editable.contains(keyed)
        ? (keyed.getAttribute('data-editor-node-key') ??
          keyed.getAttribute('data-widget-key'))
        : null;
    const resolved = rawKey ? editor.read.nodes?.path(rawKey, root) : null;
    if (resolved) return resolved;
    const blk = findEnclosingBlockEl(editable, el);
    return typeof blk?.__edBlockIdx === 'number' ? [blk.__edBlockIdx] : null;
  };

  const findViewForRoot = (raw?: string) => {
    const targetRoot = normalizeRoot(raw);
    if (targetRoot === root) return mountedViewEntry;
    const views = getMountedViewsForEditor(editor).filter(
      (v) => v.root === targetRoot
    );
    return views.find(isViewFocused) ?? views[0];
  };

  const resolvePointToDOM = (point: unknown, preferAfterBoundary = false) => {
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

  const isFocused = () =>
    getMountedViewsForEditor(editor).some(
      (v) =>
        (v === mountedViewEntry || !isSubView || isNested(v)) &&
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
      const resolved = posAtCoords(editable, blockAt, cx, cy);
      if (resolved) return makeTextRange(resolved);
    }
    const pt = resolvePoint(ev?.target, 0);
    return pt ? makeTextRange(pt) : null;
  };

  const resolveRange = (
    domRange: Range | globalThis.Selection | null,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    if (!domRange || typeof domRange !== 'object') return null;
    const ep = (node: Node | null, offset: number) =>
      fromDOMPoint(editable, blockAt, node, offset) ??
      (opts?.exactMatch ? null : resolvePoint(node, offset));
    const sel = 'anchorNode' in domRange;
    const a = sel
      ? ep(domRange.anchorNode, domRange.anchorOffset)
      : ep(domRange.startContainer, domRange.startOffset);
    const f = sel
      ? ep(domRange.focusNode, domRange.focusOffset)
      : ep(domRange.endContainer, domRange.endOffset);
    return a && f ? makeTextRange(a, f) : null;
  };

  let repairTextHosts: (() => void) | null = null;
  const revealVirtualBlockIfOffscreen = (index: number) => {
    if (index < 0 || index >= editor.read.blockCount(root)) return false;
    const m = slotView.getBlockOffset?.(index);
    const vp = slotView.getViewportMetrics?.();
    if (!m || !vp || !slotView.scrollTo) return false;
    if (
      m.offset >= vp.scrollTop &&
      m.offset + m.height <= vp.scrollTop + vp.viewportHeight &&
      slotView.getBlockElement(index)
    ) {
      return false;
    }
    slotView.scrollTo(
      Math.max(
        0,
        Math.round(m.offset - Math.max(0, (vp.viewportHeight - m.height) / 3))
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
    const r = isRange(target)
      ? target
      : isPoint(target)
        ? { anchor: target, focus: target }
        : null;
    if (r) {
      const view = findViewForRoot(rangeRoot(r) ?? root);
      if (view !== mountedViewEntry) {
        return view?.reveal?.(target, scrollOpts) ?? false;
      }
    }
    const path = r?.anchor.path ?? nodePath(target, root);
    if (!path && !r && target != null) {
      for (const view of getMountedViewsForEditor(editor)) {
        if (view.root !== root) {
          const other = nodePath(target, view.root);
          if (other) return view.reveal?.(other, scrollOpts) ?? false;
        }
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
    const loc =
      resolveRangeToDOM(r) ??
      (path
        ? findDOMNodeInView(mountedViewEntry, path)
        : findDOMNodeForTarget(target));
    if (!loc) return revealed;
    scrollTargetIntoView(loc, resolvePrimaryScrollContainer(), scrollOpts);
    return true;
  };

  const mountedViewEntry: MountedViewEntry = {
    editable,
    editor,
    getBlockElement: slotView.getBlockElement,
    host,
    isReadOnly: () => isReadOnlyState,
    resolveDOMPoint: resolvePointToDOM,
    resolveDOMRange: resolveRangeToDOM,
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
    const attachDrag = options.dragRuntime ?? slotComp('dragRuntime');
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
      if (
        block &&
        (!keys || keys.has(resolveKey(block))) &&
        patchBlockAt(i, block)
      ) {
        patched = true;
      }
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
  const refreshInjectedSpecs = () => {
    if (!destroyed && editor.kit.injects.length) {
      patchMountedBlocks(editor.read.children(root));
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

  const visibleRect = (el: unknown) => {
    const win = doc.defaultView;
    if (!win || !(el instanceof win.Element)) return null;
    const box = el.getBoundingClientRect();
    let t = Math.max(0, box.top);
    let l = Math.max(0, box.left);
    let r = Math.min(win.innerWidth, box.right);
    let b = Math.min(win.innerHeight, box.bottom);
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = win.getComputedStyle(p);
      const pb = p.getBoundingClientRect();
      if (s.overflowX && s.overflowX !== 'visible') {
        l = Math.max(l, pb.left);
        r = Math.min(r, pb.right);
      }
      if (s.overflowY && s.overflowY !== 'visible') {
        t = Math.max(t, pb.top);
        b = Math.min(b, pb.bottom);
      }
    }
    return r > l && b > t ? new win.DOMRect(l, t, r - l, b - t) : null;
  };
  domHostPort = {
    blur: () =>
      (isSubView
        ? mountedViewEntry
        : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry)
      ).editable.blur(),
    get drag() {
      return dragRuntimeHandle?.dragApi;
    },
    editable: (r?: string) =>
      typeof r === 'string' && r
        ? (findViewForRoot(r)?.editable ?? null)
        : editable,
    findEventRange,
    focus: (o) => {
      editable.focus(
        o === undefined && slotView.isVirtualized ? { preventScroll: true } : o
      );
      const f = isFocused();
      if (f) syncSelectionToDOM(undefined, true);
      return f;
    },
    isComposing: () => inputController.isComposing(),
    isFocused,
    isReadOnly: () => !options.localReadOnly && mountReadOnly === true,
    redrawBlocks,
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMPoint: (p: unknown, a?: boolean) => {
      const r = resolvePointToDOM(p, a);
      return r ? ([r.node, r.offset] as const) : null;
    },
    resolveDOMRange: resolveRangeToDOM,
    resolveEventRange: findEventRange,
    resolveNode,
    resolvePoint,
    resolveRange,
    resolveRangeRect: (r) => {
      const b = resolveRangeToDOM(r)?.getBoundingClientRect?.();
      return b && (b.width > 0 || b.height > 0) ? b : null;
    },
    resolveWindow: () => doc.defaultView ?? null,
    reveal: revealActive,
    root: () => host,
    scroll: () => resolvePrimaryScrollContainer() ?? editable,
    scrollIntoView: (t?: unknown, o?: Record<string, unknown>) => {
      revealActive(t, o ?? {});
      return () => {};
    },
    select: (t) => {
      if (t === null || (typeof t === 'object' && 'kind' in t)) {
        editor.tx((tx) => tx.setSelection(t as Selection | null));
      }
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: resolveRange,
    toNode: resolveNode,
    toPath: findPathForDOMNode,
    visibleRect,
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

  const isEditableFocusTarget = (target: EventTarget | null): boolean => {
    if (target === editable) return true;
    let cur =
      target instanceof HTMLElement
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (
      !cur ||
      !editable.contains(cur) ||
      (cur.closest('[data-editor="true"]') ?? editable) !== editable
    ) {
      return false;
    }
    let interactive = false;
    for (; cur && cur !== editable; cur = cur.parentElement) {
      if (cur.matches('button,input,textarea,select,[role="button"]')) {
        interactive = true;
      }
      if (cur.hasAttribute('data-foreign-surface')) return false;
      const ce = cur.getAttribute('contenteditable');
      if (ce === 'false') return false;
      if (ce === 'true' || ce === '') return !interactive;
    }
    return !interactive;
  };

  const onFocus = (ev: Event) => {
    if (!isEditableFocusTarget(ev.target)) return;
    if (!isSubView) setLastFocusedMountedView(mountedViewEntry);
    setEditorViewState(editor, { focused: true });
    refreshInjectedSpecs();
    if (
      peerViews?.hasPeerViews(editor) &&
      !peerViews.holdsViewCaret(editor) &&
      !inputController.isPointerPressed?.()
    ) {
      const parked = peerViews.resolveParkedViewCaret(editor);
      if (parked) {
        peerViews.claimViewCaret(editor, parked, { origin: 'dom:selection' });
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

  const syncLiveOrParkedSel = (
    track?: DOMSyncTrack,
    forceReset = false,
    allowUnclaimed = false
  ) => {
    if (!peerViews?.hasPeerViews(editor) || peerViews.holdsViewCaret(editor)) {
      syncSelectionToDOM(track, forceReset);
      return true;
    }
    if (isViewFocused(mountedViewEntry)) {
      const parked = peerViews.resolveParkedViewCaret(editor);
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

  let revealFrame = 0;
  let heldViewCaret = peerViews?.holdsViewCaret(editor);
  const unsubCommit = editor.subscribe((commit) => {
    if (commit.kitChanged) syncDragRuntime();
    const wasViewCaretHolder = heldViewCaret;
    if (commit.sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
      bindPort(boundSession, true);
      inputController.onSessionSwapped();
    }
    const leasedIdx = inputController.matchActiveLease?.(commit) ?? -1;
    const leased = leasedIdx >= 0;
    if (!leased) inputController.invalidatePendingNativeInsert();
    const isNativeInsert =
      leased ||
      (inputController.isCommittingNativeInsert() &&
        !commit.sessionSwapped &&
        !commit.kitChanged &&
        commit.docChanged &&
        commit.steps.length > 0 &&
        commit.steps.every(
          (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
        ));
    const track: DOMSyncTrack = {
      node: inputController.getCachedSelectionAnchor(),
      structural: false,
      written: false,
    };
    inputController.ensurePeerTracking?.();
    let structureChanged = false;
    if (leased) {
      slotView.setPrevSnapshot?.(
        editor.read.children(root),
        editor.read.chunks(root)
      );
      const blkEl = slotView.getBlockElement(leasedIdx);
      const nextBlock = blockAt(leasedIdx);
      if (blkEl && nextBlock) {
        (blkEl as { __edNode?: Descendant; __edKey?: NodeKey }).__edNode =
          nextBlock;
        (blkEl as { __edNode?: Descendant; __edKey?: NodeKey }).__edKey =
          resolveKey(nextBlock);
      }
    } else {
      const run = () =>
        inputController.observer.ignore(() =>
          reconcileCommitToDOM(
            slotView,
            editor,
            commit,
            root,
            resolveKey,
            track,
            (i) => inputController.markDeferredCompositionBlock(i)
          )
        );
      structureChanged = slotView.runUpdate ? slotView.runUpdate(run) : run();
    }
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
      if (sel?.kind === 'text') {
        const a = sel.anchor.path[0] ?? 0;
        const f = sel.focus.path[0] ?? 0;
        revealVirtualBlockIfOffscreen(isHistoryReplay ? Math.min(a, f) : f);
      }
    }
    const hasPeers = Boolean(peerViews?.hasPeerViews(editor));
    let preservedTransformedCaret = false;
    if (
      hasPeers &&
      wasViewCaretHolder &&
      commit.docChanged &&
      commit.selectionChanged &&
      !commit.steps.some((s) => s.kind === 'setSelection') &&
      !peerViews?.holdsViewCaret(editor)
    ) {
      const liveSel = editor.read.selection();
      if (
        liveSel?.kind === 'text' &&
        normalizeRoot('root' in liveSel ? liveSel.root : undefined) === root
      ) {
        peerViews?.claimViewCaret(editor, liveSel, { origin: 'dom:selection' });
        inputController.onOwnCaretPreserved?.();
        preservedTransformedCaret = true;
      }
    }
    const shouldSyncSel =
      (commit.selectionChanged || structureChanged) &&
      origin !== 'dom:selection' &&
      origin !== 'footnote:focus-definition' &&
      (isLocalUserCommit ||
        !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
          .__edVirtualHideSuppress) &&
      (!hasPeers ||
        peerViews?.holdsViewCaret(editor) ||
        track.written ||
        structureChanged);
    const nativeNoSync =
      isNativeInsert &&
      !track.written &&
      !track.structural &&
      !preservedTransformedCaret;
    if (
      shouldSyncSel &&
      (nativeNoSync ||
        syncLiveOrParkedSel(track, preservedTransformedCaret, true)) &&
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

  const detachInspector = options.inspect?.({
    clearNonTextFocusGuard: () => {},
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
    hasPendingDOMSelectionImport: () => false,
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

  if (hasRuntimeDecorators && adopt) refreshInPlace();
  const stopDecorators =
    hasRuntimeDecorators && decoOps
      ? decoOps.observe(editor, runtimeDecorators, refreshInPlace)
      : undefined;

  const handle: MountedEditorHandle = {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (revealFrame) doc.defaultView?.cancelAnimationFrame(revealFrame);
      detachRoots?.();
      unregisterRoot();
      stopDecorators?.();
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
    syncSelectionToDOM: (track, force, sel) =>
      syncSelectionToDOM(track, force, sel?.kind === 'text' ? sel : undefined),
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
      if ('viewport' in patch) liveViewport = patch.viewport;
    },
  };

  const unregisterRoot = registerMountedRootEditable(
    editor,
    root ?? 'main',
    handle
  );
  const attachRoots = (options.nestedRoots ??
    slotComp('nestedRoots')) as MountOptions['nestedRoots'];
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
