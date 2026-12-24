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
  blockAt as plateBlockAt,
  blockCount,
  childrenGet,
  chunksGet,
  nodeGet,
  nodeKey,
  nodesPath,
  selectionGet,
} from '../core';
import { EDITOR_INTERNALS, unwrapParentEditor } from '../core/commit-pipeline';
import { normalizeRoot } from '../core/step-validate';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';
import { elOf, getAttr, hasAttr, syncAttr, withEditorClass } from './dom-tree';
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
  collectShadowRoots,
  createForeignSurfaceRegistry,
} from './foreign-surface';
import { comparePoints, findEnclosingBlockEl } from './input-helpers';
import { attachInputController, fromDOMPoint } from './input/controller';
import { forwardParentPort } from './input/parent-port';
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
  type MountedEditorHandle,
  type MountOptions,
  SLOT_DIRTY_ALL,
} from './types';

const isRange = (v: unknown): v is TextSelection =>
  isRangeLike(v) && isPointLike(v.anchor) && isPointLike(v.focus);

const rangeRoot = ({ anchor, focus, root }: TextSelection) =>
  root ?? anchor.root ?? focus.root;

const findByKey = (scope: HTMLElement, value: string | number) => {
  const k = String(value).replace(/["\\]/g, '\\$&');
  return (
    scope.querySelector<HTMLElement>(
      `[data-editor-node-key="${k}"],[data-node-key="${k}"]`
    ) ?? scope.querySelector<HTMLElement>(`[data-widget-key="${k}"]`)
  );
};

const isElFocused = (el: HTMLElement) => {
  const active = getActiveElement(el.ownerDocument);
  return active === el || Boolean(active && el.contains(active));
};

const isSameRootEditor = (target: unknown, ed: Editor) => {
  if (target === ed) return true;
  const ti =
    target && typeof target === 'object'
      ? EDITOR_INTERNALS.get(target as Editor)
      : undefined;
  return Boolean(
    ti &&
    (ti.getRawSession() === EDITOR_INTERNALS.get(ed)?.getRawSession() ||
      unwrapParentEditor(target as Editor) === unwrapParentEditor(ed))
  );
};

/** Mounts a headless Plate editor instance into a DOM host element. */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountOptions = {}
): MountedEditorHandle {
  const parentEditor = EDITOR_INTERNALS.get(editor)?.parentEditor;
  const { domSpec: baseDomSpec, peerViews } = options;
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = adopt ? host : doc.createElement('div');
  const root = normalizeRoot(options.root ?? editor?.state.root);
  const isSubView = Boolean(parentEditor);
  const isMainRoot = root === undefined;
  let activeDecorations = options.decorations;
  let liveViewport = options.viewport;
  let appliedAttrs: Set<string> | null = null;
  let mountReadOnly =
    options.readOnly !== undefined ? Boolean(options.readOnly) : undefined;
  let domHostPort: DOMHostPortApi | undefined;
  let decorationDriver: DecorationDriver | null = null;
  let autoForeign: Map<HTMLElement, () => void> | null = null;
  let dragHandle: DragRuntimeHandle | null = null;
  let dragDriver: unknown;
  let repairTextHosts: (() => void) | null = null;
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
      syncAttr(editable, 'data-placeholder', p.placeholder || null);
    }
    if ('spellCheck' in p && (!init || p.spellCheck !== undefined)) {
      const sc = p.spellCheck;
      if (sc !== undefined) editable.spellcheck = sc;
      syncAttr(editable, 'spellcheck', sc !== undefined ? String(sc) : null);
    }
    if (!init && !('attributes' in p)) return;
    const attrs = p.attributes;
    for (const k of appliedAttrs ?? []) {
      if (attrs?.[k] !== undefined) continue;
      syncAttr(
        editable,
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
      if (/^on/i.test(k)) continue;
      syncAttr(editable, k, v ?? null);
      if (v === undefined) appliedAttrs?.delete(k);
      else (appliedAttrs ??= new Set()).add(k);
    }
  };

  const computeReadOnly = () => {
    if (mountReadOnly === true) return true;
    const ctrl = EDITOR_INTERNALS.get(editor);
    return ctrl?.isReadOnly
      ? ctrl.isReadOnly(domHostPort)
      : Boolean(editor.state.readOnly);
  };
  let isReadOnlyState = computeReadOnly();
  const getRo = () => isReadOnlyState;

  const syncReadOnlyAttrs = (ro: boolean) => {
    syncAttr(editable, 'contenteditable', ro ? 'false' : 'true');
    syncAttr(editable, 'aria-readonly', ro ? 'true' : null);
  };
  syncReadOnlyAttrs(isReadOnlyState);
  for (const [k, v] of [
    ['role', 'textbox'],
    ['data-editor', 'true'],
    ['data-editor-root', root ?? 'main'],
    ['aria-multiline', 'true'],
  ] as const) {
    editable.setAttribute(k, v);
  }
  applyVisualPatch(options, true);

  const slotComp = (k: string) => editor.kit.slots.get(k)?.[0]?.component;
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  const drawCursor: DrawCursorHandle | null = options.drawCursor
    ? options.drawCursor(editable, options.drawCursorOptions)
    : null;
  const decoOps = (options.runtimeDecoratorOps ??
    slotComp('runtimeDecorators')) as MountOptions['runtimeDecoratorOps'];
  const hasDeco = Boolean(decoOps && runtimeDecorators.length > 0);
  const decorateTextLeaf = hasDeco
    ? decoOps?.createTextLeaf(editor)
    : undefined;
  const domSpec =
    (baseDomSpec && 'decorateTextLeaf' in baseDomSpec) || !decorateTextLeaf
      ? baseDomSpec
      : {
          ...baseDomSpec,
          decorateTextLeaf,
          renderDecoratedLeaf:
            baseDomSpec?.renderDecoratedLeaf ?? decoOps?.renderLeaf,
        };
  if (options.widgetHooks) {
    (
      editable as HTMLElement & {
        __edWidgetHooks?: MountOptions['widgetHooks'];
      }
    ).__edWidgetHooks = options.widgetHooks;
  }
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();

  const resolveKey = (node: Descendant): NodeKey =>
    nodeKey(editor, node, root) ?? (0 as unknown as NodeKey);
  const blockAt = (idx: number) => plateBlockAt(editor, idx, root);
  const resolveDomPoint = (pt: Point, preferAfter = false) =>
    toDOMPoint(slotView, pt, null, blockAt, preferAfter);

  const slotViewFactory = options.slotView ?? options.toroidal;
  const slotView =
    options.virtualize && slotViewFactory
      ? slotViewFactory(editable, domSpec, options.widgetHooks, {
          editor,
          estimatedBlockSize: options.estimatedBlockSize,
          isReadOnly: getRo,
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
          getRo,
          editor,
          options
        );

  const isVirt = Boolean(slotView.isVirtualized);
  if (isVirt) {
    editable.setAttribute('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(blockAt, () => blockCount(editor, root));
  }
  slotView.setChildrenProvider?.(() => childrenGet(editor, root));
  const runtimeNodeDecorators =
    hasDeco && decoOps
      ? decoOps.createNodeSync({
          editable,
          editor,
          root,
          runtimeDecorators,
          slotView,
        })
      : null;

  const activeHoles = () => slotView.getActiveHoles?.();
  const syncWidgets = () => {
    const holes = options.widgetHooks?.onSyncHoles && activeHoles();
    if (holes) options.widgetHooks?.onSyncHoles?.(holes);
  };
  const syncDecorations = () =>
    activeDecorations
      ? (decorationDriver ??= options.highlights?.() ?? null)?.sync(
          editable,
          activeDecorations(editor),
          resolveDomPoint
        )
      : decorationDriver?.sync(editable, [], () => null);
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
      (domSpec?.element || editor.kit.domElementSpecs.size > 0) &&
      (init || domSpec?.element || activeHoles()?.size || autoForeign?.size)
    ) {
      for (const el of editable.querySelectorAll<HTMLElement>(
        '[data-foreign-surface]'
      )) {
        if (foreignSurfaces.contains(el)?.element === el) continue;
        const k = getAttr(el, 'data-foreign-surface');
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
    if (forceRo) {
      options.widgetHooks?.syncContentReadOnly?.(
        editable,
        isReadOnlyState,
        activeHoles(),
        init
      );
    }
    if (withDeco && (activeDecorations || decorationDriver)) syncDecorations();
  };

  const initialChunks = chunksGet(editor, root);
  const initialChildren =
    isVirt && initialChunks ? [] : childrenGet(editor, root);
  if (!adopt) host.appendChild(editable);
  for (const sr of collectShadowRoots(editable)) {
    if (sr.host) registerClosedShadowRoot(sr.host, sr);
  }
  const scrollTarget =
    options.scrollContainer ?? (adopt ? editable.parentElement : host);
  const attachSlot = () =>
    slotView.attach?.(editable, options.slotScrollContainer ?? scrollTarget);
  if (isVirt) attachSlot();
  if (adopt && !isVirt && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else slotView.mountAll(initialChildren, resolveKey, initialChunks);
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
      readOnly: isReadOnlyState,
      root,
    }
  );
  const { isComposing, syncSelectionToDOM } = inputController;
  const selfFocused = () => isElFocused(editable);

  const views = () => getMountedViewsForEditor(editor);
  const isViewFocused = (v: MountedViewEntry) => isElFocused(v.editable);
  const nodePath = (target: unknown, r?: string) =>
    Array.isArray(target)
      ? (target as Path)
      : nodesPath(editor, target as Descendant | NodeKey, r ?? 'main');
  const ownedEl = (target: unknown): HTMLElement | null => {
    const el = elOf(target as EventTarget | null);
    return el &&
      editable.contains(el) &&
      (el.closest('[data-editor="true"]') ?? editable) === editable
      ? el
      : null;
  };
  const findDOMNodeInView = (v: MountedViewEntry, target: unknown) => {
    if (typeof target === 'string' || typeof target === 'number') {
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
    const wKey =
      !hasAttr(blk, 'data-editor-node-key') && getAttr(blk, 'data-widget-key');
    return (wKey && findByKey(blk, wKey)) || blk;
  };
  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const all = views();
    const active =
      all.findLast(isViewFocused) ??
      getLastFocusedViewForEditor(editor) ??
      viewEntry;
    if (isSameRootEditor(target, editor)) return active.editable;
    for (const v of [active, ...all]) {
      const n = findDOMNodeInView(v, target);
      if (n) return n;
    }
    return null;
  };
  const findPathForDOMNode = (domNode: unknown): Path | null => {
    const el = ownedEl(domNode);
    if (!el) return null;
    const keyed = el.closest<HTMLElement>(
      '[data-editor-node="element"][data-editor-node-key],[data-widget-key]'
    );
    const rawKey =
      keyed && editable.contains(keyed)
        ? (getAttr(keyed, 'data-editor-node-key') ??
          getAttr(keyed, 'data-widget-key'))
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
          rangeRoot(range),
          () => {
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
  const resolvePoint = (domNode: unknown, offset: number) => {
    const exact = fromDOMPoint(
      editable,
      blockAt,
      domNode as Node | null,
      offset
    );
    if (exact) return exact;
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const makeTextRange = (anchor: Point, focus = anchor) => ({
    anchor: isMainRoot ? anchor : { ...anchor, root },
    focus: isMainRoot ? focus : { ...focus, root },
    kind: 'text' as const,
    ...(isMainRoot ? {} : { root }),
  });
  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
    const ev = event as {
      readonly clientX?: number;
      readonly clientY?: number;
      readonly target?: unknown;
    } | null;
    const x = ev?.clientX;
    const y = ev?.clientY;
    const pt =
      (typeof x === 'number' &&
      typeof y === 'number' &&
      Number.isFinite(x) &&
      Number.isFinite(y)
        ? posAtCoords(editable, blockAt, x, y)
        : null) ?? resolvePoint(ev?.target, 0);
    return pt ? makeTextRange(pt) : null;
  };
  const resolveRange = (
    domRange: Range | globalThis.Selection | null,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    if (!domRange || typeof domRange !== 'object') return null;
    const ep = (n: Node | null, o: number) =>
      fromDOMPoint(editable, blockAt, n, o) ??
      (opts?.exactMatch ? null : resolvePoint(n, o));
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
      r ? rangeRoot(r) : root,
      () => {
        const path = r?.anchor.path ?? nodePath(target, root);
        if (!path && !r && target != null) {
          for (const v of views()) {
            const other = v.root !== root && nodePath(target, v.root);
            if (other) return v.reveal?.(other, scrollOpts) ?? false;
          }
        }
        const revealed =
          Boolean(path?.length) &&
          path !== null &&
          (liveViewport?.reveal?.(path, 'auto') === true ||
            revealSlot(path[0]));
        if (
          !scrollOpts ||
          (scrollOpts !== true && scrollOpts.scroll === false)
        ) {
          return revealed;
        }
        const loc =
          resolveRangeToDOM(r) ??
          (path
            ? findDOMNodeInView(viewEntry, path)
            : findDOMNodeForTarget(target));
        if (!loc) return revealed;
        scrollTargetIntoView(loc, scrollOpts);
        return true;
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
    reveal: (t, o) => reveal(t, o as MountScrollIntoViewOptions | undefined),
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
    dragHandle =
      typeof attachDrag === 'function'
        ? (attachDrag as NonNullable<MountOptions['dragRuntime']>)(
            editable,
            editor,
            {
              isReadOnly: getRo,
              root,
              scrollContainer: scrollTarget,
              syncSelectionToDOM,
              view: viewEntry,
            }
          )
        : null;
  };
  syncDragRuntime();

  const refresh = (opts?: {
    readonly blockIndices?: readonly number[];
    readonly filter?: (index: number, block: Descendant) => boolean;
    readonly remount?: boolean;
  }) => {
    if (destroyed) return;
    const remount = () => {
      slotView.mountAll(
        childrenGet(editor, root),
        resolveKey,
        chunksGet(editor, root)
      );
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
    if (!pred && syncedDocVersion !== editor.state.docVersion) {
      if (!rawIdx) pendingRefresh = true;
      else if (rawIdx.length && pendingRefresh !== true) {
        pendingRefresh ??= [];
        pendingRefresh.push(...rawIdx);
      }
      return;
    }
    const idxSet = rawIdx ? new Set(rawIdx) : null;
    if (idxSet && !idxSet.size) return;
    let patched = false;
    const children = idxSet ? null : childrenGet(editor, root);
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
        const curSel = selectionGet(editor);
        if (curSel?.kind === 'text') {
          inputController.deferComp(curSel.anchor.path[0] ?? 0);
        }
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
        syncSelectionToDOM();
      }
    }
  };
  const revealActive = (t?: unknown, o?: MountScrollIntoViewOptions) => {
    const v = getLastFocusedViewForEditor(editor);
    return !isSubView && v && v.root === root && v !== viewEntry && v.reveal
      ? v.reveal(t, o)
      : reveal(t, o);
  };

  domHostPort = {
    blur: () =>
      (isSubView
        ? viewEntry
        : (getLastFocusedViewForEditor(editor) ?? viewEntry)
      ).editable.blur(),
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
    isReadOnly: () => !options.localReadOnly && mountReadOnly === true,
    redrawBlocks: (keys?: ReadonlyArray<string | number>) =>
      refresh(
        keys?.length
          ? {
              blockIndices: keys.flatMap(
                (k) => nodePath(k, root ?? 'main')?.slice(0, 1) ?? []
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
    resolveWindow: () => doc.defaultView ?? null,
    reveal: revealActive,
    root: () => host,
    scroll: () => options.scrollContainer ?? scrollTarget ?? editable,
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
  } as DOMHostPortApi & {
    readonly drag: DOMDragPortApi;
    readonly redrawBlocks: (keys?: ReadonlyArray<string | number>) => void;
  };

  let stopForwarding: (() => void) | undefined;
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!domHostPort) return false;
    if (isSubView) {
      if (attach) {
        setViewLocalPort(editor, DOMHostPort, domHostPort);
        if (parentEditor && isMainRoot) {
          stopForwarding = forwardParentPort(parentEditor, domHostPort, getRo);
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

  const isEditableFocusTarget = (target: EventTarget | null) => {
    if (target === editable) return true;
    let cur = ownedEl(target);
    if (!cur) return false;
    let interactive = false;
    for (; cur && cur !== editable; cur = cur.parentElement) {
      if (cur.matches('button,input,textarea,select,[role="button"]')) {
        interactive = true;
      }
      if (hasAttr(cur, 'data-foreign-surface')) return false;
      const ce = getAttr(cur, 'contenteditable');
      if (ce === 'false') return false;
      if (ce === 'true' || ce === '') return !interactive;
    }
    return !interactive;
  };

  const setFocusState = (focused: boolean) => {
    setEditorViewState(editor, { focused });
    if (destroyed || !editor.kit.injects.length) return;
    const s = selectionGet(editor);
    const p =
      s?.kind === 'text' && !comparePoints(s.anchor, s.focus)
        ? s.anchor.path
        : null;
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
          !hasAttr(el, 'data-widget-key') &&
          (hasAttr(el, 'placeholder') ||
            el.querySelector('[placeholder]') ||
            (n?.children?.length === 1 && n.children[0].text === ''))
        );
      },
    });
  };
  const onFocus = (ev: Event) => {
    if (!isEditableFocusTarget(ev.target)) return;
    if (!isSubView) setLastFocusedMountedView(viewEntry);
    setFocusState(true);
    inputController.onFocusIn();
  };
  const onFocusOut = (ev: Event) => {
    if (!isEditableFocusTarget((ev as FocusEvent).relatedTarget)) {
      setFocusState(false);
    }
  };
  editable.addEventListener('focusin', onFocus);
  editable.addEventListener('focusout', onFocusOut);

  const refreshReadOnly = (notify = false) => {
    const nextRo = computeReadOnly();
    if (nextRo === isReadOnlyState) return;
    isReadOnlyState = nextRo;
    syncReadOnlyAttrs(nextRo);
    options.widgetHooks?.syncContentReadOnly?.(
      editable,
      nextRo,
      activeHoles(),
      false
    );
    inputController.updateReadOnly(nextRo);
    if (notify) EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
  };
  if (portBoundOnInit) refreshReadOnly();

  const unsubViewState = subscribeEditorViewState(editor, () => {
    if (!destroyed) refreshReadOnly();
  });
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
      inputController.observer.ignore(() =>
        reconcileCommitToDOM(
          slotView,
          editor,
          commit,
          root,
          resolveKey,
          track,
          inputController.deferComp
        )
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
          domSpec?.element ||
          editor.kit.domElementSpecs.size > 0 ||
          autoForeign?.size))
    ) {
      syncAfterDom(isReadOnlyState, false, false, reset ? null : track.spans);
    } else if (hasDeco && commit.docChanged) {
      runtimeNodeDecorators?.sync(track.spans);
    }
    if (activeDecorations) syncDecorations();
    drawCursor?.ensureBlockSeparators();
    drawCursor?.update();
    const origin = commit.meta.origin ?? '';
    const isHistory = origin === 'history:undo' || origin === 'history:redo';
    const isLocal =
      isHistory ||
      (origin.startsWith('input:') && origin !== 'input:selectAll') ||
      origin.startsWith('clipboard:') ||
      origin === 'paste';
    if (
      slotView.revealBlock &&
      isLocal &&
      (commit.docChanged || commit.selectionChanged)
    ) {
      const sel = selectionGet(editor);
      if (sel?.kind === 'text') {
        revealSlot(
          isHistory
            ? Math.min(sel.anchor.path[0] ?? 0, sel.focus.path[0] ?? 0)
            : (sel.focus.path[0] ?? 0)
        );
      }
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
    clearNonTextFocusGuard: () => {},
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

  if (hasDeco && adopt) refresh();
  const stopDecorators =
    hasDeco && decoOps
      ? decoOps.observe(
          editor,
          runtimeDecorators,
          (o) => refresh(o && typeof o === 'object' ? o : undefined),
          root
        )
      : undefined;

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
      editable.removeEventListener('focusin', onFocus);
      editable.removeEventListener('focusout', onFocusOut);
      bindPort(boundSession, false);
      for (const fn of [
        detachRoots,
        stopDecorators,
        unregisterCoreMountedView,
        unregisterMountedView,
        detachInspector,
        unsubViewState,
        unsubCommit,
        unsubViewport,
        () => runtimeNodeDecorators?.clear(),
      ]) {
        fn?.();
      }
      for (const h of [
        dragHandle,
        drawCursor,
        inputController,
        decorationDriver,
        slotView,
      ]) {
        h?.destroy?.();
      }
      dragHandle = null;
      decorationDriver = null;
      for (const d of autoForeign?.values() ?? []) d();
      autoForeign?.clear();
      if (!adopt) {
        editable.replaceChildren();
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
    getSelection: () => selectionGet(editor),
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
    pinBlock: (i, r) => slotView.pinBlock?.(i, r),
    scrollTo: (top) => {
      if (slotView.scrollTo) slotView.scrollTo(top);
      else {
        const scroller = options.scrollContainer ?? editable.parentElement;
        if (scroller) scroller.scrollTop = top;
      }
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

  const attachRoots = (options.nestedRoots ??
    slotComp('nestedRoots')) as MountOptions['nestedRoots'];
  const detachRoots = attachRoots?.({
    editor,
    handle,
    isReadOnly: getRo,
    isTargetWithinThisEditable: isEditableFocusTarget,
    port: domHostPort,
    root,
  });
  if (options.autoFocus) editable.focus();
  return handle;
}
