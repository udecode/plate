import {
  claimViewCaret,
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  hasPeerViews,
  holdsViewCaret,
  isDocumentSession,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  type Point,
  registerMountedView as registerCoreMountedView,
  resolveParkedViewCaret,
  type Selection,
  setEditorViewState,
  subscribeEditorViewState,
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
import { registerClosedShadowRoot } from './hotkeys';
import { attachInputController, fromDOMPoint } from './input';
import type { MountScrollIntoViewOptions } from './mount-scroll';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import { clearDOMSelection, readDOMSelectionRange } from './selection-writes';
import { createToroidalSlotView } from './toroidal';
import {
  type DecorationDriver,
  type DOMSpec,
  type DOMSyncTrack,
  type MountedEditorHandle,
  type MountEditorOptions,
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
let mountScrollMod: typeof import('./mount-scroll') | null = null;
const DRAG_PREWARM_PLUGINS = [
  'dnd',
  'blockSelection',
  'upload',
  'media',
  'image',
  'img',
  'file',
  'video',
  'audio',
  'table',
  'column',
] as const;
const WAKE_EDITABLE_EVENTS = [
  'focus',
  'focusin',
  'keydown',
  'keyup',
  'beforeinput',
  'input',
  'pointerdown',
  'pointerenter',
  'mousedown',
  'click',
  'paste',
  'copy',
  'cut',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'dragstart',
  'dragover',
  'drop',
] as const;
type RealInputController = ReturnType<typeof attachInputController> & {
  readonly ensureCodeBlockSelectionVisible?: () => void;
  readonly isCommittingNativeInsert?: () => boolean;
  readonly updateNodeSelectionFocus?: (next: unknown) => void;
};
const hasKeys = (
  v: unknown,
  a: string,
  b: string
): v is Readonly<Record<string, unknown>> =>
  Boolean(v && typeof v === 'object' && a in v && b in v);

/**
 * Zero-React DOM mount entrypoint for `platejs/dom`.
 * Supports direct SSR adoption (`adopt: true`), single O(changed-path) NodeKey tree-diff
 * reconciliation, 4-lane DOM-first rendering, and opt-in toroidal virtualization.
 */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountEditorOptions = {}
): MountedEditorHandle {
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
    if (appliedAttrKeys && appliedAttrKeys.size > 0) {
      for (const prevKey of appliedAttrKeys) {
        if (attrs?.[prevKey] === undefined) {
          if (prevKey === 'role') {
            editable.setAttribute('role', 'textbox');
          } else if (prevKey === 'aria-multiline') {
            if (!attrs || !('aria-multiline' in attrs)) {
              editable.setAttribute('aria-multiline', 'true');
            } else {
              editable.removeAttribute('aria-multiline');
            }
          } else {
            editable.removeAttribute(prevKey);
          }
          appliedAttrKeys.delete(prevKey);
        }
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
      MountEditorOptions,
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
      if (patch.spellCheck !== undefined) {
        editable.spellcheck = patch.spellCheck;
      }
      setOrRemoveAttr(
        'spellcheck',
        patch.spellCheck !== undefined ? String(patch.spellCheck) : undefined
      );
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

  const initAttrs = options.attributes;
  editable.setAttribute('contenteditable', ceAttr(isReadOnlyState));
  editable.setAttribute('role', initAttrs?.role ?? 'textbox');
  editable.setAttribute('data-editor', 'true');
  editable.setAttribute('data-editor-root', root ?? 'main');
  if (!initAttrs || !('aria-multiline' in initAttrs)) {
    editable.setAttribute('aria-multiline', 'true');
  } else if (initAttrs['aria-multiline'] === undefined) {
    editable.removeAttribute('aria-multiline');
  } else {
    editable.setAttribute('aria-multiline', initAttrs['aria-multiline']);
  }
  applyVisualPatch(options, true);

  const isOwnedWidgetContent = (el: Element): boolean => {
    let cur = el.parentElement;
    while (cur && cur !== editable) {
      if (
        cur.hasAttribute('data-foreign-surface') ||
        cur.hasAttribute('data-editor-root')
      ) {
        return false;
      }
      cur = cur.parentElement;
    }
    return cur === editable;
  };
  const hasNonEditableAncestor = (el: Element): boolean => {
    let cur = el.parentElement;
    while (cur && cur !== editable) {
      const ce = cur.getAttribute('contenteditable');
      if (ce === 'false') return true;
      if (ce === 'true' || ce === '') return false;
      cur = cur.parentElement;
    }
    return false;
  };
  const syncWidgetContentReadOnly = (ro: boolean) => {
    for (const el of editable.querySelectorAll(
      '[data-widget-content="true"]'
    )) {
      if (!isOwnedWidgetContent(el)) continue;
      const parentVoidHost = el.parentElement;
      if (
        parentVoidHost &&
        parentVoidHost.getAttribute('data-editor-void') === 'true' &&
        (parentVoidHost.hasAttribute('data-editor-inline') ||
          el.tagName === 'SPAN')
      ) {
        if (el.getAttribute('contenteditable') !== 'false') {
          el.setAttribute('contenteditable', 'false');
        }
        continue;
      }
      if (ro) {
        if (el.getAttribute('contenteditable') !== 'false') {
          el.setAttribute('contenteditable', 'false');
        }
      } else if (el.getAttribute('data-editor-spacer') === 'true') {
        if (el.hasAttribute('contenteditable')) {
          el.removeAttribute('contenteditable');
        }
      } else if (hasNonEditableAncestor(el)) {
        if (el.getAttribute('contenteditable') !== 'true') {
          el.setAttribute('contenteditable', 'true');
        }
      } else if (el.hasAttribute('contenteditable')) {
        el.removeAttribute('contenteditable');
      }
    }
  };

  const runtimeDecorators = editor._runtimeDecorators ?? [];
  const hasRuntimeDecorators = runtimeDecorators.length > 0;
  let runtimeDecorateTextLeaf:
    | NonNullable<DOMSpec['decorateTextLeaf']>
    | undefined;
  let runtimeNodeDecorators: {
    readonly clear: () => void;
    readonly sync: () => void;
  } | null = null;
  const decorateTextLeaf: DOMSpec['decorateTextLeaf'] = hasRuntimeDecorators
    ? (leaf, path) => runtimeDecorateTextLeaf?.(leaf, path) ?? []
    : undefined;
  const domSpec =
    baseDomSpec?.decorateTextLeaf || !decorateTextLeaf
      ? baseDomSpec
      : { ...baseDomSpec, decorateTextLeaf };
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  let decorationDriver: DecorationDriver | null = null;
  let decorationDriverLoading = false;
  let destroyed = false;

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as unknown as NodeKey);
  const blockAt = (idx: number) => editor.read.blockAt(idx, root);
  const resolveDomPoint = (pt: Point, preferAfterBoundary = false) =>
    toDOMPoint(slotView, pt, null, blockAt, preferAfterBoundary);
  let liveViewport = options.viewport;
  const isSubView = Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor);

  const slotView = options.virtualize
    ? createToroidalSlotView(editable, domSpec, options.widgetHooks, {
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
        editor
      );

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(blockAt, () => editor.read.blockCount(root));
  }
  slotView.setChildrenProvider?.(() => editor.read.children(root));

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
    if (!decorationDriver) {
      if (!decorationDriverLoading) {
        decorationDriverLoading = true;
        void import('./highlights').then((mod) => {
          decorationDriverLoading = false;
          if (destroyed) return;
          decorationDriver = mod.createHighlightDecorationDriver();
          syncDecorations();
        });
      }
      return;
    }
    decorationDriver.sync(editable, activeDecorations(editor), resolveDomPoint);
  };

  let autoForeignDisposers: Map<HTMLElement, () => void> | null = null;
  const syncForeignSurfaces = () => {
    const hasCustom = Boolean(
      domSpec?.element || editor.kit.domElementSpecs.size > 0
    );
    if (
      !hasCustom &&
      (!autoForeignDisposers || autoForeignDisposers.size === 0) &&
      foreignSurfaces.entries().length === 0
    ) {
      return;
    }
    if (autoForeignDisposers && autoForeignDisposers.size > 0) {
      for (const [el, dispose] of autoForeignDisposers) {
        if (!el.isConnected || !editable.contains(el)) {
          dispose();
          autoForeignDisposers.delete(el);
        }
      }
    }
    if (!hasCustom) return;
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

  const syncRuntimeNodeDecorations = () => {
    runtimeNodeDecorators?.sync();
  };
  const syncAfterDom = (forceRo = isReadOnlyState, withDeco = true) => {
    syncForeignSurfaces();
    if (runtimeNodeDecorators) syncRuntimeNodeDecorations();
    if (forceRo) syncWidgetContentReadOnly(isReadOnlyState);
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
  const attachSlotView = () => slotView.attach?.(editable, scrollTarget);
  if (slotView.isVirtualized) attachSlotView();
  if (adopt && !slotView.isVirtualized && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else {
    slotView.mountAll(initialChildren, resolveKey, initialChunks);
  }
  if (!slotView.isVirtualized) attachSlotView();
  syncAfterDom(isReadOnlyState || adopt);

  let dragRuntimeHandle: DragRuntimeHandle | null = null;
  let dragRuntimePromise: Promise<DragRuntimeHandle | null> | null = null;
  let ensureDragRuntimeRef: () => Promise<DragRuntimeHandle | null> = () =>
    Promise.resolve(null);

  const dragRuntimeBridge = {
    handleDragStart: (event: DragEvent) => {
      if (dragRuntimeHandle) {
        dragRuntimeHandle.handleDragStart(event);
        return;
      }
      void ensureDragRuntimeRef().then((handle) => {
        if (!destroyed && handle) {
          handle.handleDragStart(event);
        }
      });
    },
    resetDrag: () => {
      dragRuntimeHandle?.resetDrag();
    },
  };

  let liveNodeSelectionFocus = options.nodeSelectionFocus;
  let liveOnPasteResult = options.onPasteResult;
  let liveOnSemanticClick = options.onSemanticClick;
  let realInputController: RealInputController | null = null;
  let wakeParent: ParentNode | null = null;
  let docReadOnlyWakeTarget: EventTarget | null = null;
  let docSelectionWakeAttached = false;

  const onWakeParentEvent = (ev: Event) => {
    const t = ev.target;
    if (t === editable || (t instanceof Node && editable.contains(t))) {
      if (
        (ev.type === 'pointerdown' ||
          ev.type === 'mousedown' ||
          ev.type === 'click') &&
        t instanceof Element &&
        t.closest('[data-widget-portal="true"]') !== null &&
        t.closest('[data-widget-content="true"]') === null &&
        t.closest('[contenteditable="false"]') !== null
      ) {
        return;
      }
      ensureInputController();
    }
  };
  const onDocReadOnlyKeyDownWake = () => {
    ensureInputController();
  };
  const onDocSelectionWake = () => {
    const domSel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
    if (
      domSel &&
      ((domSel.anchorNode && editable.contains(domSel.anchorNode)) ||
        (domSel.focusNode && editable.contains(domSel.focusNode)))
    ) {
      ensureInputController();
    }
  };

  const removeWakeListeners = () => {
    if (wakeParent) {
      for (const type of WAKE_EDITABLE_EVENTS) {
        wakeParent.removeEventListener(type, onWakeParentEvent, true);
      }
      wakeParent = null;
    }
    if (docReadOnlyWakeTarget) {
      docReadOnlyWakeTarget.removeEventListener(
        'keydown',
        onDocReadOnlyKeyDownWake,
        true
      );
      docReadOnlyWakeTarget = null;
    }
    if (docSelectionWakeAttached) {
      doc.removeEventListener('selectionchange', onDocSelectionWake, true);
      docSelectionWakeAttached = false;
    }
  };

  const syncDocReadOnlyWakeListener = () => {
    if (destroyed || realInputController) return;
    if (isReadOnlyState && !docReadOnlyWakeTarget) {
      const target: EventTarget = doc.defaultView ?? doc;
      target.addEventListener('keydown', onDocReadOnlyKeyDownWake, true);
      docReadOnlyWakeTarget = target;
    } else if (!isReadOnlyState && docReadOnlyWakeTarget) {
      docReadOnlyWakeTarget.removeEventListener(
        'keydown',
        onDocReadOnlyKeyDownWake,
        true
      );
      docReadOnlyWakeTarget = null;
    }
  };

  const ensureInputController = (): RealInputController => {
    if (realInputController) return realInputController;
    removeWakeListeners();
    realInputController = attachInputController(
      editable,
      editor,
      slotView,
      foreignSurfaces,
      {
        ...options,
        dragRuntime: dragRuntimeBridge,
        nodeSelectionFocus: liveNodeSelectionFocus,
        onPasteResult: liveOnPasteResult,
        onSemanticClick: liveOnSemanticClick,
        readOnly: isReadOnlyState,
        root,
      }
    );
    return realInputController;
  };

  const editableRootForFocus = editable.getRootNode();
  const initialActiveEl =
    editableRootForFocus.nodeType === 11
      ? (editableRootForFocus as ShadowRoot).activeElement
      : doc.activeElement;
  const initiallyFocused =
    initialActiveEl === editable ||
    Boolean(initialActiveEl && editable.contains(initialActiveEl));
  const shouldAttachInputEagerly =
    initiallyFocused ||
    (options as { readonly eagerInput?: boolean }).eagerInput === true ||
    options.autoFocus === true ||
    Boolean(liveNodeSelectionFocus) ||
    !editable.parentNode;

  if (shouldAttachInputEagerly) {
    ensureInputController();
  } else {
    wakeParent = editable.parentNode;
    if (wakeParent) {
      for (const type of WAKE_EDITABLE_EVENTS) {
        wakeParent.addEventListener(type, onWakeParentEvent, true);
      }
    }
    doc.addEventListener('selectionchange', onDocSelectionWake, true);
    docSelectionWakeAttached = true;
    syncDocReadOnlyWakeListener();
  }

  const inputController: RealInputController = {
    captureUnclaimedPress: () =>
      realInputController?.captureUnclaimedPress?.() ?? false,
    clearNonTextFocusGuard: () => {
      realInputController?.clearNonTextFocusGuard?.();
    },
    destroy: () => {
      removeWakeListeners();
      realInputController?.destroy();
      realInputController = null;
    },
    ensureCodeBlockSelectionVisible: () => {
      realInputController?.ensureCodeBlockSelectionVisible?.();
    },
    ensurePeerTracking: () => {
      if (realInputController) {
        realInputController.ensurePeerTracking?.();
      } else if (hasPeerViews(editor)) {
        ensureInputController().ensurePeerTracking?.();
      }
    },
    getCachedSelectionAnchor: () =>
      realInputController
        ? realInputController.getCachedSelectionAnchor()
        : null,
    hasPendingDOMSelectionImport: () =>
      realInputController
        ? realInputController.hasPendingDOMSelectionImport?.() === true
        : false,
    invalidatePendingNativeInsert: () => {
      realInputController?.invalidatePendingNativeInsert();
    },
    isCommittingNativeInsert: () =>
      realInputController?.isCommittingNativeInsert?.() === true,
    isComposing: () =>
      realInputController ? realInputController.isComposing() : false,
    isPointerPressed: () => realInputController?.isPointerPressed?.() ?? false,
    markDeferredCompositionBlock: (blockIndex: number) => {
      realInputController?.markDeferredCompositionBlock(blockIndex);
    },
    onOwnCaretPreserved: () => {
      realInputController?.onOwnCaretPreserved?.();
    },
    onSessionSwapped: () => {
      realInputController?.onSessionSwapped();
    },
    syncSelectionToDOM: (track, forceResetRanges, overrideSelection) => {
      if (destroyed) return;
      ensureInputController().syncSelectionToDOM(
        track,
        forceResetRanges,
        overrideSelection
      );
    },
    updateNodeSelectionFocus: (next) => {
      liveNodeSelectionFocus = next;
      if (realInputController) {
        realInputController.updateNodeSelectionFocus?.(next);
      } else if (next) {
        ensureInputController();
      }
    },
    updatePasteResult: (handler) => {
      liveOnPasteResult = handler;
      realInputController?.updatePasteResult?.(handler);
    },
    updateReadOnly: (next) => {
      if (realInputController) {
        realInputController.updateReadOnly(next);
      } else {
        syncDocReadOnlyWakeListener();
      }
    },
    updateSemanticClick: (handler) => {
      liveOnSemanticClick = handler;
      realInputController?.updateSemanticClick(handler);
    },
  };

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
    syncSelectionToDOM: (track, forceResetRanges) =>
      inputController.syncSelectionToDOM(track, forceResetRanges),
  };
  const unregisterMountedView = registerMountedView(mountedViewEntry);
  const unregisterCoreMountedView = registerCoreMountedView(editor, root);

  const removeDragBootstrapListeners = () => {
    editable.removeEventListener('dragenter', onBootstrapDragEnter);
    editable.removeEventListener(
      'pointerdown',
      onBootstrapDragPointerDown,
      true
    );
  };

  const ensureDragRuntime = (): Promise<DragRuntimeHandle | null> => {
    if (destroyed) return Promise.resolve(null);
    if (dragRuntimeHandle) return Promise.resolve(dragRuntimeHandle);
    if (!dragRuntimePromise) {
      dragRuntimePromise = import('./drag-runtime')
        .then((mod) => {
          if (destroyed) return null;
          if (!dragRuntimeHandle) {
            removeDragBootstrapListeners();
            dragRuntimeHandle = mod.attachDragRuntime(editable, editor, {
              isReadOnly: () => isReadOnlyState,
              root,
              scrollContainer: scrollTarget,
              syncSelectionToDOM: (track, forceResetRanges) =>
                inputController.syncSelectionToDOM(track, forceResetRanges),
              view: mountedViewEntry,
            });
          }
          return dragRuntimeHandle;
        })
        .catch(() => {
          dragRuntimePromise = null;
          return null;
        });
    }
    return dragRuntimePromise;
  };
  ensureDragRuntimeRef = ensureDragRuntime;

  const onBootstrapDragEnter = () => {
    void ensureDragRuntime();
  };
  const onBootstrapDragPointerDown = (ev: Event) => {
    const { target } = ev;
    if (
      target instanceof Element &&
      Boolean(target.closest('[draggable="true"], [data-drag-handle]'))
    ) {
      void ensureDragRuntime();
    }
  };
  editable.addEventListener('dragenter', onBootstrapDragEnter);
  editable.addEventListener('pointerdown', onBootstrapDragPointerDown, {
    capture: true,
    passive: true,
  });

  if (DRAG_PREWARM_PLUGINS.some((key) => editor.kit.pluginsByKey.has(key))) {
    void ensureDragRuntime();
  }

  const lazyDragApi: DOMDragPortApi = {
    indicate: (target) => {
      if (dragRuntimeHandle) {
        dragRuntimeHandle.dragApi.indicate(target);
        return;
      }
      if (!target) {
        publishDropIndicator(editable, null);
        publishDropIndicator(editor, null);
        return;
      }
      void ensureDragRuntime().then((handle) => {
        if (!destroyed && handle) handle.dragApi.indicate(target);
      });
    },
    readDropIndicator: () =>
      dragRuntimeHandle
        ? dragRuntimeHandle.dragApi.readDropIndicator()
        : (readDropIndicator(editable) ?? readDropIndicator(editor)),
    resolveTarget: (input, opts) => {
      if (dragRuntimeHandle) {
        return dragRuntimeHandle.dragApi.resolveTarget(input, opts);
      }
      void ensureDragRuntime();
      return null;
    },
    start: (event, opts) => {
      if (dragRuntimeHandle) {
        return dragRuntimeHandle.dragApi.start(event, opts);
      }
      void ensureDragRuntime();
      return null;
    },
    subscribeDropIndicator: (listener) => {
      const u1 = subscribeDropIndicator(editable, listener);
      const u2 = subscribeDropIndicator(editor, listener);
      return () => {
        u1();
        u2();
      };
    },
  };

  const getDeepestActiveElement = (startDoc: Document): Element | null => {
    let active: Element | null = startDoc.activeElement;
    const seen = new Set<Element>();
    while (active && !seen.has(active)) {
      seen.add(active);
      if (active.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
        continue;
      }
      if (active.tagName === 'IFRAME') {
        try {
          const frameActive = (active as HTMLIFrameElement).contentDocument
            ?.activeElement;
          if (frameActive) {
            active = frameActive;
            continue;
          }
        } catch {
          // Ignore cross-origin iframes.
        }
      }
      break;
    }
    return active;
  };

  const isViewContainedIn = (
    inner: MountedViewEntry,
    outer: MountedViewEntry
  ): boolean => {
    if (inner === outer) return false;
    if (outer.editable.contains(inner.editable)) return true;
    // Check if `inner` lives inside a same-origin iframe contained in `outer.editable`.
    try {
      const frameEl = inner.editable.ownerDocument.defaultView?.frameElement;
      if (frameEl && outer.editable.contains(frameEl)) return true;
    } catch {
      // Ignore cross-origin frame access.
    }
    return false;
  };

  const isViewFocused = (v: MountedViewEntry): boolean => {
    const rn = v.editable.getRootNode();
    const active =
      rn.nodeType === 11
        ? (rn as ShadowRoot).activeElement
        : v.editable.ownerDocument.activeElement;
    return (
      active === v.editable || Boolean(active && v.editable.contains(active))
    );
  };

  const findDOMNodeInView = (
    view: MountedViewEntry,
    target: unknown
  ): HTMLElement | null => {
    const viewRoot = view.root;
    const keyStr =
      typeof target === 'string' || typeof target === 'number'
        ? String(target)
        : null;
    if (keyStr !== null) {
      const directEl =
        view.editable.querySelector<HTMLElement>(
          `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"]`
        ) ??
        view.editable.querySelector<HTMLElement>(
          `[data-widget-key="${keyStr}"]`
        );
      if (directEl) return directEl;
    }
    const resolvedEntry =
      keyStr !== null
        ? editor.read.nodes.get(
            target as any,
            viewRoot !== undefined ? { root: viewRoot } : undefined
          )
        : null;
    const p = Array.isArray(target)
      ? (target as Path)
      : resolvedEntry
        ? resolvedEntry[1]
        : target && typeof target === 'object'
          ? editor.read.nodes.path(target as Descendant, viewRoot)
          : null;
    if (!p?.length) return null;
    const node = editor.read.node(p, viewRoot);
    if (!node) return null;
    if (resolvedEntry && node !== resolvedEntry[0]) {
      return null;
    }
    if (
      target &&
      typeof target === 'object' &&
      !Array.isArray(target) &&
      node !== target
    ) {
      return null;
    }
    const blockEl = view.getBlockElement(p[0]);
    if (!blockEl) return null;
    if (p.length === 1) {
      const wKey = blockEl.getAttribute('data-widget-key');
      if (wKey && !blockEl.hasAttribute('data-editor-node-key')) {
        const safeKey =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(wKey)
            : wKey.replace(/["\\]/g, '\\$&');
        const inner = blockEl.querySelector<HTMLElement>(
          `[data-editor-node="element"][data-editor-node-key="${safeKey}"],[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
        );
        if (inner) return inner;
      }
      return blockEl;
    }
    const key = editor.read.key(node, viewRoot);
    if (key !== null) {
      const nodeKeyStr = String(key);
      const safeKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(nodeKeyStr)
          : nodeKeyStr.replace(/["\\]/g, '\\$&');
      const direct = blockEl.querySelector<HTMLElement>(
        `[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
      );
      if (direct) return direct;
      const widgetEl = blockEl.querySelector<HTMLElement>(
        `[data-widget-key="${safeKey}"]`
      );
      if (widgetEl) {
        return (
          widgetEl.querySelector<HTMLElement>('[data-editor-node="element"]') ??
          widgetEl
        );
      }
    }
    return blockEl;
  };

  const getRootEditor = (ed: Editor): Editor => {
    let cur = ed;
    for (let depth = 0; depth < 16; depth += 1) {
      const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
      if (!parent || parent === cur) break;
      cur = parent;
    }
    return cur;
  };
  const isSameRootEditor = (target: unknown, ed: Editor): boolean => {
    if (target === ed) return true;
    if (!target || typeof target !== 'object') return false;
    const targetInternals = EDITOR_INTERNALS.get(target as Editor);
    if (!targetInternals) return false;
    const edInternals = EDITOR_INTERNALS.get(ed);
    if (
      edInternals &&
      targetInternals.getRawSession() === edInternals.getRawSession()
    ) {
      return true;
    }
    return getRootEditor(target as Editor) === getRootEditor(ed);
  };

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    if (target === editor || isSameRootEditor(target, editor)) {
      const views = getMountedViewsForEditor(editor);
      const deepestActive = getDeepestActiveElement(doc);
      const focusedViews: MountedViewEntry[] = [];
      for (const v of views) {
        if (
          (deepestActive &&
            (v.editable === deepestActive ||
              v.editable.contains(deepestActive))) ||
          isViewFocused(v)
        ) {
          focusedViews.push(v);
        }
      }
      if (focusedViews.length > 0) {
        let deepest = focusedViews[0];
        for (let i = 1; i < focusedViews.length; i += 1) {
          const cand = focusedViews[i];
          if (isViewContainedIn(cand, deepest)) {
            deepest = cand;
          } else if (
            deepestActive &&
            (cand.editable === deepestActive ||
              cand.editable.contains(deepestActive)) &&
            !(
              deepest.editable === deepestActive ||
              deepest.editable.contains(deepestActive)
            )
          ) {
            deepest = cand;
          }
        }
        return deepest.editable;
      }
      if (isSubView) return editable;
      return getLastFocusedViewForEditor(editor)?.editable ?? editable;
    }
    const localHit = findDOMNodeInView(mountedViewEntry, target);
    if (localHit) return localHit;
    for (const v of getMountedViewsForEditor(editor)) {
      if (v === mountedViewEntry) continue;
      const hit = findDOMNodeInView(v, target);
      if (hit) return hit;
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
      const keyedEditable = keyedEl.closest('[data-editor="true"]');
      if (!keyedEditable || keyedEditable === editable) {
        const rawKey =
          keyedEl.getAttribute('data-editor-node-key') ??
          keyedEl.getAttribute('data-widget-key');
        if (rawKey !== null && rawKey !== '') {
          const resolvedPath = editor.read.nodes.path(rawKey, root);
          if (resolvedPath) return resolvedPath;
        }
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

  const findViewForRoot = (
    targetRoot: string | undefined
  ): MountedViewEntry | undefined => {
    const views = getMountedViewsForEditor(editor);
    const matching = views.filter((v) => v.root === targetRoot);
    if (matching.length === 0) return undefined;
    return matching.find((v) => isViewFocused(v)) ?? matching[0];
  };

  const resolvePointToDOM = (
    point: unknown,
    preferAfterBoundary = false
  ): { readonly node: Node; readonly offset: number } | null => {
    if (!hasKeys(point, 'path', 'offset')) return null;
    const targetRoot = normalizeTargetRoot(
      (point as { readonly root?: unknown }).root
    );
    if (targetRoot !== root) {
      const targetView = findViewForRoot(targetRoot);
      if (targetView && targetView !== mountedViewEntry) {
        return targetView.resolveDOMPoint?.(point, preferAfterBoundary) ?? null;
      }
      return null;
    }
    const domPt = resolveDomPoint(
      point as unknown as Point,
      preferAfterBoundary
    );
    return domPt ? { node: domPt[0], offset: domPt[1] } : null;
  };
  const compareModelPoints = (a: Point, b: Point): number => {
    const len = Math.min(a.path.length, b.path.length);
    for (let i = 0; i < len; i += 1) {
      if (a.path[i] !== b.path[i]) return a.path[i] - b.path[i];
    }
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.offset - b.offset;
  };
  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (!hasKeys(range, 'anchor', 'focus')) return null;
    if (
      !hasKeys(range.anchor, 'path', 'offset') ||
      !hasKeys(range.focus, 'path', 'offset')
    ) {
      return null;
    }
    const aPt = range.anchor as unknown as Point;
    const fPt = range.focus as unknown as Point;
    const targetRoot = normalizeTargetRoot(
      (range as { readonly root?: unknown }).root ?? aPt.root ?? fPt.root
    );
    if (targetRoot !== root) {
      const targetView = findViewForRoot(targetRoot);
      if (targetView && targetView !== mountedViewEntry) {
        return targetView.resolveDOMRange?.(range) ?? null;
      }
      return null;
    }
    const cmp = compareModelPoints(aPt, fPt);
    const collapsed = cmp === 0;
    const [startPt, endPt] = cmp <= 0 ? [aPt, fPt] : [fPt, aPt];
    const start = resolvePointToDOM(
      targetRoot !== undefined && startPt.root === undefined
        ? { ...startPt, root: targetRoot }
        : startPt,
      !collapsed
    );
    const end = resolvePointToDOM(
      targetRoot !== undefined && endPt.root === undefined
        ? { ...endPt, root: targetRoot }
        : endPt,
      false
    );
    if (!start || !end) return null;
    try {
      const domRange = doc.createRange();
      domRange.setStart(start.node, start.offset);
      domRange.setEnd(end.node, end.offset);
      return domRange;
    } catch {
      return null;
    }
  };
  const isFocused = () => {
    if (isViewFocused(mountedViewEntry)) return true;
    if (isSubView) {
      for (const v of getMountedViewsForEditor(editor)) {
        if (
          v !== mountedViewEntry &&
          isViewContainedIn(v, mountedViewEntry) &&
          isViewFocused(v)
        ) {
          return true;
        }
      }
      return false;
    }
    for (const v of getMountedViewsForEditor(editor)) {
      if (v !== mountedViewEntry && isViewFocused(v)) return true;
    }
    return false;
  };
  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? editor.read.node(p, root) : null;
  };
  const resolvePoint: DOMHostPortApi['resolvePoint'] = (domNode, offset) => {
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const findFirstLeafPointInNode = (node: Descendant, path: Path): Point => {
    if (isTextNode(node)) return { offset: 0, path };
    if (isElementNode(node) && node.children.length > 0) {
      return findFirstLeafPointInNode(node.children[0], [...path, 0]);
    }
    return { offset: 0, path };
  };
  const findLastLeafPointInNode = (node: Descendant, path: Path): Point => {
    if (isTextNode(node)) return { offset: node.text.length, path };
    if (isElementNode(node) && node.children.length > 0) {
      const lastIdx = node.children.length - 1;
      return findLastLeafPointInNode(node.children[lastIdx], [
        ...path,
        lastIdx,
      ]);
    }
    return { offset: 0, path };
  };
  const toEventTextRange = (pt: Point) => {
    const rooted: Point = root !== undefined ? { ...pt, root } : pt;
    return {
      anchor: rooted,
      focus: rooted,
      kind: 'text' as const,
      ...(root !== undefined ? { root } : {}),
    };
  };
  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
    const ev = event as {
      readonly clientX?: unknown;
      readonly clientY?: unknown;
      readonly target?: unknown;
    } | null;
    const hasCoords =
      typeof ev?.clientX === 'number' &&
      typeof ev?.clientY === 'number' &&
      Number.isFinite(ev.clientX) &&
      Number.isFinite(ev.clientY);

    if (hasCoords) {
      const x = ev.clientX;
      const y = ev.clientY;
      const blockCount = editor.read.blockCount(root);
      let blockAtYIdx = -1;
      let blockAtYEl: HTMLElement | null = null;
      let firstMountedIdx = -1;
      let firstMountedEl: HTMLElement | null = null;
      let firstMountedTop = Number.POSITIVE_INFINITY;
      let lastMountedIdx = -1;
      let lastMountedEl: HTMLElement | null = null;
      let lastMountedBottom = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < blockCount; i += 1) {
        const bEl = slotView.getBlockElement(i);
        if (!bEl || !bEl.isConnected) continue;
        const bRect = bEl.getBoundingClientRect();
        if (bRect.height <= 0 && bRect.width <= 0) continue;
        if (firstMountedIdx === -1) {
          firstMountedIdx = i;
          firstMountedEl = bEl;
          firstMountedTop = bRect.top;
        }
        lastMountedIdx = i;
        lastMountedEl = bEl;
        lastMountedBottom = bRect.bottom;
        if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
          blockAtYIdx = i;
          blockAtYEl = bEl;
          break;
        }
      }
      if (blockAtYIdx === -1) {
        if (firstMountedEl && y < firstMountedTop) {
          blockAtYIdx = firstMountedIdx;
          blockAtYEl = firstMountedEl;
        } else if (lastMountedEl && y > lastMountedBottom) {
          blockAtYIdx = lastMountedIdx;
          blockAtYEl = lastMountedEl;
        }
      }

      let probeX = x;
      let lineMinLeft: number | null = null;
      const blockNode = blockAtYIdx >= 0 ? blockAt(blockAtYIdx) : null;
      const isNonVoidBlock = Boolean(
        blockNode &&
        isElementNode(blockNode) &&
        !editor.kit.schema.isVoid(blockNode.type)
      );
      if (blockAtYEl && blockNode && isNonVoidBlock) {
        const lastPt = findLastLeafPointInNode(blockNode, [blockAtYIdx]);
        let lineMaxRight: number | null = null;
        let hasLineBelow = false;
        const considerRect = (r: DOMRect | null | undefined) => {
          if (!r || (r.width <= 0 && r.height <= 0)) return;
          if (y >= r.top - 4 && y <= r.bottom + 4) {
            if (lineMaxRight === null || r.right > lineMaxRight) {
              lineMaxRight = r.right;
            }
            if (lineMinLeft === null || r.left < lineMinLeft) {
              lineMinLeft = r.left;
            }
          } else if (r.top > y + 4) {
            hasLineBelow = true;
          }
        };
        const lastDom = resolveDomPoint(lastPt);
        if (lastDom) {
          try {
            const endRange = doc.createRange();
            endRange.setStart(lastDom[0], lastDom[1]);
            endRange.collapse(true);
            considerRect(
              endRange.getClientRects()[0] ?? endRange.getBoundingClientRect()
            );
          } catch {
            // ignore transient range measurement errors
          }
        }
        try {
          const contentRange = doc.createRange();
          contentRange.selectNodeContents(blockAtYEl);
          for (const r of Array.from(contentRange.getClientRects())) {
            considerRect(r);
          }
        } catch {
          // ignore range measurement errors
        }
        for (const inlineEl of blockAtYEl.querySelectorAll<HTMLElement>(
          '[data-editor-inline="true"], [data-editor-void="true"]'
        )) {
          considerRect(inlineEl.getBoundingClientRect());
        }
        if (lineMaxRight !== null && x >= lineMaxRight - 1) {
          if (!hasLineBelow) {
            return toEventTextRange(lastPt);
          }
          const bRect = blockAtYEl.getBoundingClientRect();
          probeX = Math.max(bRect.left + 1, lineMaxRight - 1);
        }
      }

      const docAny = doc as unknown as {
        caretPositionFromPoint?: (
          cx: number,
          cy: number
        ) => { readonly offset: number; readonly offsetNode: Node } | null;
        caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
      };
      let domNode: Node | null = null;
      let domOff = 0;
      if (typeof docAny.caretPositionFromPoint === 'function') {
        const pos = docAny.caretPositionFromPoint(probeX, y);
        if (pos?.offsetNode && editable.contains(pos.offsetNode)) {
          domNode = pos.offsetNode;
          domOff = pos.offset;
        }
      }
      if (!domNode && typeof docAny.caretRangeFromPoint === 'function') {
        const r = docAny.caretRangeFromPoint(probeX, y);
        if (r?.startContainer && editable.contains(r.startContainer)) {
          domNode = r.startContainer;
          domOff = r.startOffset;
        }
      }
      if (domNode) {
        const domEl =
          domNode instanceof Element ? domNode : domNode.parentElement;
        const inlineVoidEl = domEl?.closest<HTMLElement>(
          '[data-editor-inline="true"][data-editor-void="true"]'
        );
        if (
          inlineVoidEl &&
          blockAtYEl &&
          blockNode &&
          isNonVoidBlock &&
          blockAtYEl.contains(inlineVoidEl)
        ) {
          const vRect = inlineVoidEl.getBoundingClientRect();
          if (x >= vRect.left + vRect.width / 2) {
            const nextSib = inlineVoidEl.nextSibling;
            const nextPt = nextSib
              ? fromDOMPoint(
                  editable,
                  blockAt,
                  nextSib,
                  0,
                  blockAtYIdx >= 0 ? blockAtYIdx : undefined
                )
              : null;
            return toEventTextRange(
              nextPt ?? findLastLeafPointInNode(blockNode, [blockAtYIdx])
            );
          }
        }
        const resolved = fromDOMPoint(
          editable,
          blockAt,
          domNode,
          domOff,
          blockAtYIdx >= 0 ? blockAtYIdx : undefined
        );
        if (resolved) return toEventTextRange(resolved);
      }

      if (blockNode && blockAtYIdx >= 0) {
        return toEventTextRange(
          lineMinLeft !== null && x <= lineMinLeft
            ? findFirstLeafPointInNode(blockNode, [blockAtYIdx])
            : findLastLeafPointInNode(blockNode, [blockAtYIdx])
        );
      }
    }

    const pt = resolvePoint(ev?.target, 0) as Point | null;
    return pt ? toEventTextRange(pt) : null;
  };
  const resolveDomEndpoint = (
    domNode: Node | null,
    offset: number,
    exactMatch?: boolean
  ): Point | null => {
    if (!domNode) return null;
    const exact = fromDOMPoint(
      editable,
      (idx) => editor.read.blockAt(idx, root),
      domNode,
      offset
    );
    if (exact) return root !== undefined ? { ...exact, root } : exact;
    if (exactMatch === true) return null;
    const fallback = resolvePoint(domNode, offset) as Point | null;
    return fallback && root !== undefined ? { ...fallback, root } : fallback;
  };
  const resolveRange = (
    domRange: unknown,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    if (!domRange || typeof domRange !== 'object') return null;
    const exactMatch = opts?.exactMatch;
    const buildRange = (a: Point | null, f: Point | null) =>
      a && f
        ? {
            anchor: a,
            focus: f,
            kind: 'text' as const,
            ...(root !== undefined ? { root } : {}),
          }
        : null;
    if ('anchorNode' in domRange && 'focusNode' in domRange) {
      const sel = domRange as globalThis.Selection;
      if (sel.anchorNode && sel.focusNode) {
        const resolved = buildRange(
          resolveDomEndpoint(sel.anchorNode, sel.anchorOffset, exactMatch),
          resolveDomEndpoint(sel.focusNode, sel.focusOffset, exactMatch)
        );
        if (resolved) return resolved;
      }
      if (sel.rangeCount > 0) {
        try {
          const r = readDOMSelectionRange(sel);
          if (!r) return null;
          return buildRange(
            resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
            resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
          );
        } catch {
          return null;
        }
      }
      return null;
    }
    const r = domRange as Range;
    return buildRange(
      resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
      resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
    );
  };
  let repairTextHosts: (() => void) | null = null;

  const revealVirtualBlockIfOffscreen = (blockIdx: number): boolean => {
    if (!slotView.isVirtualized || !slotView.scrollTo) return false;
    if (blockIdx < 0 || blockIdx >= editor.read.blockCount(root)) return false;
    const vSlot = slotView as typeof slotView & {
      readonly getBlockOffset?: (index: number) => {
        readonly height: number;
        readonly offset: number;
      };
      readonly getViewportMetrics?: () => {
        readonly scrollTop: number;
        readonly viewportHeight: number;
      };
    };
    const metrics = vSlot.getBlockOffset?.(blockIdx);
    const vp = vSlot.getViewportMetrics?.();
    if (!metrics || !vp) return false;
    const mountedEl = slotView.getBlockElement(blockIdx);
    const offscreen =
      !mountedEl ||
      metrics.offset < vp.scrollTop ||
      metrics.offset + metrics.height > vp.scrollTop + vp.viewportHeight;
    if (!offscreen) return false;
    const targetTop = Math.max(
      0,
      Math.round(
        metrics.offset - Math.max(0, (vp.viewportHeight - metrics.height) / 3)
      )
    );
    slotView.scrollTo(targetTop);
    repairTextHosts?.();
    return true;
  };

  const resolvePrimaryScrollContainer = (): HTMLElement | null => {
    if (options.scrollContainer) return options.scrollContainer;
    const win = doc.defaultView;
    if (win && typeof win.getComputedStyle === 'function') {
      let cur: HTMLElement | null = adopt ? editable : host;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        const ov = win.getComputedStyle(cur).overflowY;
        if (
          (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
          cur.scrollHeight > cur.clientHeight
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return scrollTarget ?? null;
  };

  const getMountedViewsForReveal = (): readonly MountedViewEntry[] => {
    const views = getMountedViewsForEditor(editor);
    const contained: MountedViewEntry[] = [];
    const rest: MountedViewEntry[] = [];
    for (const v of views) {
      if (isViewContainedIn(v, mountedViewEntry)) contained.push(v);
      else rest.push(v);
    }
    if (isSubView) {
      const ownParent = (editor as { readonly editor?: Editor }).editor;
      const related = rest.filter((v) => {
        if (!v.editable.isConnected) return false;
        const vParent = (v.editor as { readonly editor?: Editor }).editor;
        return (
          v.editor === editor ||
          vParent === editor ||
          (ownParent !== undefined && vParent === ownParent)
        );
      });
      return [...contained, ...related];
    }
    return [...contained, ...rest];
  };

  const findMountedNestedView = (
    targetRoot: string
  ): MountedViewEntry | undefined =>
    getMountedViewsForReveal().find((v) => v.root === targetRoot);

  const resolveActiveViewForSameRoot = (): MountedViewEntry => {
    const sameRootViews = getMountedViewsForEditor(editor).filter(
      (v) => v.editor === editor && v.root === root && v.editable.isConnected
    );
    if (sameRootViews.length <= 1) return mountedViewEntry;
    const active = getDeepestActiveElement(doc);
    if (active) {
      const directHit = sameRootViews.find(
        (v) => v.editable === active || v.editable.contains(active)
      );
      if (directHit) return directHit;
      let cur: Element | null = active;
      while (cur) {
        let match: MountedViewEntry | null = null;
        let count = 0;
        for (const v of sameRootViews) {
          if (cur.contains(v.editable)) {
            match = v;
            count += 1;
            if (count > 1) break;
          }
        }
        if (count === 1 && match) return match;
        if (count > 1) break;
        cur = cur.parentElement;
      }
    }
    const lastFocused = getLastFocusedViewForEditor(editor);
    if (lastFocused && sameRootViews.includes(lastFocused)) {
      return lastFocused;
    }
    return mountedViewEntry;
  };

  const reveal = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
  ): boolean => {
    const rawTargetRoot =
      target && typeof target === 'object'
        ? ((target as { readonly root?: unknown }).root ??
          (hasKeys(target, 'anchor', 'focus') &&
          target.anchor &&
          typeof target.anchor === 'object'
            ? (target.anchor as { readonly root?: unknown }).root
            : undefined))
        : undefined;
    const normTargetRoot =
      typeof rawTargetRoot === 'string' &&
      rawTargetRoot.length > 0 &&
      rawTargetRoot !== 'main'
        ? rawTargetRoot
        : undefined;

    if (normTargetRoot !== undefined && normTargetRoot !== root) {
      const mountedNested = findMountedNestedView(normTargetRoot);
      if (mountedNested && mountedNested !== mountedViewEntry) {
        return Boolean(mountedNested.reveal?.(target, scrollOpts));
      }
    }

    const args = {
      doc,
      editable,
      findDOMNodeForTarget,
      foreignSurfaces,
      getBlockElement: slotView.getBlockElement,
      getMountedViews: getMountedViewsForReveal,
      getRootChildren: () => editor.read.children(root),
      isDestroyed: () => destroyed,
      isVirtualized: Boolean(slotView?.isVirtualized),
      liveViewport,
      mountedViewEntry,
      resolvePointToDOM,
      resolvePrimaryScrollContainer,
      resolveRangeToDOM,
      revealVirtualBlockIfOffscreen,
      root,
      scrollOpts,
      target,
    };

    const isSameRoot = normTargetRoot === undefined || normTargetRoot === root;
    const targetPath: Path | null = Array.isArray(target)
      ? (target as Path)
      : hasKeys(target, 'anchor', 'focus') &&
          hasKeys(target.anchor, 'path', 'offset') &&
          Array.isArray(target.anchor.path)
        ? (target.anchor.path as Path)
        : hasKeys(target, 'path', 'offset') && Array.isArray(target.path)
          ? (target.path as Path)
          : null;

    if (isSameRoot && scrollOpts === undefined) {
      let didReveal = false;
      if (
        targetPath &&
        targetPath.length > 0 &&
        typeof liveViewport?.reveal === 'function' &&
        liveViewport.reveal(targetPath, 'auto') === true
      ) {
        didReveal = true;
      }
      if (
        slotView?.isVirtualized &&
        targetPath &&
        typeof targetPath[0] === 'number' &&
        revealVirtualBlockIfOffscreen(targetPath[0])
      ) {
        didReveal = true;
      }
      const domEl =
        findDOMNodeForTarget(targetPath ?? target) ??
        (targetPath && typeof targetPath[0] === 'number'
          ? slotView.getBlockElement(targetPath[0])
          : null);
      const foreignEl = domEl
        ? domEl.getAttribute('data-foreign-surface') === 'external-text'
          ? domEl
          : (domEl.querySelector<HTMLElement>(
              '[data-foreign-surface="external-text"]'
            ) ??
            domEl.closest<HTMLElement>('[data-foreign-surface]') ??
            null)
        : null;
      if (!foreignEl) {
        return didReveal;
      }
    }

    if (mountScrollMod) {
      return mountScrollMod.revealInMount(args);
    }
    let didReveal = false;
    if (
      targetPath &&
      targetPath.length > 0 &&
      typeof liveViewport?.reveal === 'function' &&
      liveViewport.reveal(targetPath, 'auto') === true
    ) {
      didReveal = true;
    }
    if (
      slotView?.isVirtualized &&
      targetPath &&
      typeof targetPath[0] === 'number' &&
      revealVirtualBlockIfOffscreen(targetPath[0])
    ) {
      didReveal = true;
    }
    void import('./mount-scroll').then((mod) => {
      mountScrollMod = mod;
      if (!destroyed) mod.revealInMount(args);
    });
    const shouldScroll = !(
      scrollOpts &&
      typeof scrollOpts === 'object' &&
      scrollOpts.scroll === false
    );
    return shouldScroll || didReveal;
  };

  const subtreeMatchesAnyKey = (
    node: Descendant,
    keySet: ReadonlySet<string>
  ): boolean => {
    const k = editor.read.key(node, root);
    if (k !== null && keySet.has(String(k))) return true;
    if (isElementNode(node)) {
      for (const ch of node.children) {
        if (subtreeMatchesAnyKey(ch, keySet)) return true;
      }
    }
    return false;
  };

  const subtreeHasAuthored = (node: Descendant): boolean => {
    if ((node as { readonly authored?: unknown }).authored !== undefined) {
      return true;
    }
    if (isElementNode(node)) {
      for (const ch of node.children) {
        if (subtreeHasAuthored(ch)) return true;
      }
    }
    return false;
  };

  const redrawBlocks = (keys?: ReadonlyArray<string | number>) => {
    if (destroyed) return;
    const children = editor.read.children(root);
    const keySet =
      Array.isArray(keys) && keys.length > 0 ? new Set(keys.map(String)) : null;
    const shouldRedraw = (i: number, block: Descendant): boolean => {
      if (keySet) return subtreeMatchesAnyKey(block, keySet);
      if (subtreeHasAuthored(block)) return true;
      const domEl = slotView.getBlockElement(i);
      return Boolean(
        domEl &&
        (domEl.hasAttribute('data-editor-authored-kind') ||
          domEl.hasAttribute('data-editor-authored-change') ||
          domEl.querySelector(
            '[data-editor-authored-kind], [data-editor-authored-change]'
          ) !== null)
      );
    };
    let patched = false;
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = children[i];
        if (block && shouldRedraw(i, block)) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
          patched = true;
        }
      }
    } else if (slotView.getMountedCount() === children.length) {
      for (let i = 0; i < children.length; i += 1) {
        if (shouldRedraw(i, children[i])) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, children[i], SLOT_DIRTY_ALL, resolveKey);
          patched = true;
        }
      }
    }
    if (patched) {
      syncWidgets();
      syncAfterDom();
      repairTextHosts?.();
    }
  };

  domHostPort = {
    blur: () => {
      const targetView = isSubView
        ? mountedViewEntry
        : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
      targetView.editable.blur();
    },
    drag: lazyDragApi,
    editable: (rootName?: string) => {
      if (typeof rootName === 'string' && rootName.length > 0) {
        const norm = rootName === 'main' ? undefined : rootName;
        if (norm === root) return editable;
        for (const v of getMountedViewsForEditor(editor)) {
          if (v.root === norm) return v.editable;
        }
        return null;
      }
      return editable;
    },
    findEventRange,
    focus: (focusOpts) => {
      const preFocusSel = editor.read.selection();
      const requestedRoot =
        focusOpts && typeof focusOpts.root === 'string'
          ? focusOpts.root === 'main'
            ? undefined
            : focusOpts.root
          : undefined;
      let targetView: MountedViewEntry | null = null;
      if (focusOpts && typeof focusOpts.root === 'string') {
        targetView =
          getMountedViewsForEditor(editor).find(
            (v) => v.root === requestedRoot
          ) ?? mountedViewEntry;
      } else {
        if (preFocusSel) {
          const readPointRoot = (point: Point): string | undefined =>
            point.root;
          const rawSelRoot =
            'root' in preFocusSel && preFocusSel.root !== undefined
              ? preFocusSel.root
              : preFocusSel.kind === 'text'
                ? (readPointRoot(preFocusSel.anchor) ??
                  readPointRoot(preFocusSel.focus))
                : undefined;
          const selRoot = normalizeTargetRoot(rawSelRoot);
          if (selRoot !== root) {
            targetView =
              getMountedViewsForEditor(editor).find(
                (v) =>
                  v.root === selRoot &&
                  (isSubView
                    ? isViewContainedIn(v, mountedViewEntry)
                    : v.editable.isConnected)
              ) ?? null;
          }
        }
        if (!targetView) {
          targetView = isSubView
            ? mountedViewEntry
            : mountedViewEntry.editable.isConnected
              ? mountedViewEntry
              : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
        }
      }
      const stopTransientSelectionChange = (ev: Event) => {
        ev.stopImmediatePropagation();
      };
      const targetDoc = targetView.editable.ownerDocument;
      const targetRootNode = targetView.editable.getRootNode();
      targetDoc.addEventListener(
        'selectionchange',
        stopTransientSelectionChange,
        true
      );
      if (targetRootNode.nodeType === 11) {
        targetRootNode.addEventListener(
          'selectionchange',
          stopTransientSelectionChange,
          true
        );
      }
      let focused = false;
      try {
        targetView.editable.focus(focusOpts);
        focused = isViewFocused(targetView) || isFocused();
        if (focused) {
          const isPreFocusTextInTarget = Boolean(
            preFocusSel &&
            preFocusSel.kind === 'text' &&
            (preFocusSel.root === 'main' ? undefined : preFocusSel.root) ===
              targetView.root
          );
          if (isPreFocusTextInTarget && preFocusSel?.kind === 'text') {
            const curSel = editor.read.selection();
            if (
              !curSel ||
              curSel.kind !== 'text' ||
              !pathEquals(curSel.anchor.path, preFocusSel.anchor.path) ||
              curSel.anchor.offset !== preFocusSel.anchor.offset ||
              !pathEquals(curSel.focus.path, preFocusSel.focus.path) ||
              curSel.focus.offset !== preFocusSel.focus.offset
            ) {
              editor.tx((t) => t.selection.set(preFocusSel), {
                origin: 'focus:restore',
              });
            }
          }
          targetView.syncSelectionToDOM(undefined, true);
          if (
            isPreFocusTextInTarget &&
            preFocusSel?.kind === 'text' &&
            targetView === mountedViewEntry &&
            !resolveDomPoint(preFocusSel.anchor)
          ) {
            const domSel =
              targetDoc.defaultView?.getSelection?.() ??
              targetDoc.getSelection?.() ??
              null;
            if (
              domSel &&
              domSel.rangeCount > 0 &&
              domSel.anchorNode &&
              targetView.editable.contains(domSel.anchorNode)
            ) {
              try {
                clearDOMSelection(domSel);
              } catch {
                // ignore transient DOM selection clearing errors
              }
            }
          }
        }
      } finally {
        targetDoc.removeEventListener(
          'selectionchange',
          stopTransientSelectionChange,
          true
        );
        if (targetRootNode.nodeType === 11) {
          targetRootNode.removeEventListener(
            'selectionchange',
            stopTransientSelectionChange,
            true
          );
        }
      }
      return focused;
    },
    isComposing: () => inputController.isComposing(),
    isFocused,
    isReadOnly: () => mountReadOnly === true,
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
      const domRange =
        range && typeof (range as Range).getBoundingClientRect === 'function'
          ? (range as Range)
          : resolveRangeToDOM(range);
      if (!domRange) return null;
      const isUsableRect = (
        rect: DOMRect | null | undefined
      ): rect is DOMRect =>
        Boolean(
          rect &&
          Number.isFinite(rect.left) &&
          Number.isFinite(rect.top) &&
          Number.isFinite(rect.right) &&
          Number.isFinite(rect.bottom) &&
          (rect.width > 0 || rect.height > 0)
        );
      if (typeof domRange.getClientRects === 'function') {
        const rects = Array.from(domRange.getClientRects());
        for (const rect of rects) {
          if (isUsableRect(rect)) return rect;
        }
      }
      const boundingRect = domRange.getBoundingClientRect?.();
      return isUsableRect(boundingRect) ? boundingRect : null;
    },
    resolveWindow: () => doc.defaultView ?? null,
    reveal: (target?: unknown, scrollOpts?: MountScrollIntoViewOptions) => {
      const activeView = resolveActiveViewForSameRoot();
      if (activeView !== mountedViewEntry && activeView.reveal) {
        return activeView.reveal(target, scrollOpts);
      }
      return reveal(target, scrollOpts);
    },
    root: () => host,
    scroll: () => resolvePrimaryScrollContainer() ?? editable,
    scrollIntoView: (
      target?: unknown,
      scrollOpts?: Record<string, unknown>
    ) => {
      const effectiveOpts = scrollOpts ?? {};
      const activeView = resolveActiveViewForSameRoot();
      if (activeView !== mountedViewEntry && activeView.reveal) {
        activeView.reveal(target, effectiveOpts);
      } else {
        reveal(target, effectiveOpts);
      }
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
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!domHostPort) return false;
    if (isSubView) {
      if (attach) {
        setViewLocalPort(editor, DOMHostPort, domHostPort);
        return true;
      }
      clearViewLocalPort(editor, DOMHostPort, domHostPort);
      return false;
    }
    if (!isDocumentSession(s)) return false;
    if (attach) {
      const existing = s.getPort(DOMHostPort);
      const shouldBind = isMainRoot
        ? !existing || !isReadOnlyState || existing.isReadOnly()
        : !existing || (existing.isReadOnly() && !isReadOnlyState);
      if (shouldBind) {
        s.replacePort(DOMHostPort, domHostPort);
        return true;
      }
      return false;
    }
    s.unregisterPort(DOMHostPort, domHostPort);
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
    const children = editor.read.children(root);
    const shouldRefreshBlock = (i: number, block: Descendant): boolean => {
      const domEl = slotView.getBlockElement(i);
      if (!domEl) return false;
      if (
        subtreeHasAuthored(block) ||
        domEl.hasAttribute('data-editor-authored-kind') ||
        domEl.hasAttribute('data-editor-authored-change') ||
        domEl.querySelector(
          '[data-editor-authored-kind], [data-editor-authored-change]'
        ) !== null
      ) {
        return true;
      }
      if (domEl.hasAttribute('data-widget-key')) return false;
      if (domEl.hasAttribute('placeholder')) return true;
      return (
        isElementNode(block) &&
        block.children.length === 1 &&
        isTextNode(block.children[0]) &&
        block.children[0].text.length === 0
      );
    };
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = children[i];
        if (block && shouldRefreshBlock(i, block)) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
        }
      }
    } else if (slotView.getMountedCount() === children.length) {
      for (let i = 0; i < children.length; i += 1) {
        if (shouldRefreshBlock(i, children[i])) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, children[i], SLOT_DIRTY_ALL, resolveKey);
        }
      }
    }
  };
  const isEditableFocusTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) return false;
    if (target === editable) return true;
    if (!editable.contains(target)) return false;
    const el = target instanceof HTMLElement ? target : target.parentElement;
    if (!el) return false;
    const nearest = el.closest('[data-editor="true"]');
    if (nearest && nearest !== editable) return false;
    let cur: HTMLElement | null = el;
    let sawInteractiveControl = false;
    while (cur && cur !== editable) {
      if (cur.matches('button, input, textarea, select, [role="button"]')) {
        sawInteractiveControl = true;
      }
      if (cur.hasAttribute('data-foreign-surface')) return false;
      const ce = cur.getAttribute('contenteditable');
      if (ce === 'false') return false;
      if (ce === 'true' || ce === '') {
        return !sawInteractiveControl;
      }
      cur = cur.parentElement;
    }
    return !sawInteractiveControl;
  };
  const onFocus = (ev: Event) => {
    if (!isEditableFocusTarget(ev.target)) return;
    if (!isSubView) {
      setLastFocusedMountedView(mountedViewEntry);
    }
    setEditorViewState(editor, { focused: true });
    refreshInjectedSpecs();
    if (
      hasPeerViews(editor) &&
      !holdsViewCaret(editor) &&
      !inputController.isPointerPressed?.()
    ) {
      const parked = resolveParkedViewCaret(editor);
      if (parked) {
        claimViewCaret(editor, parked, { origin: 'dom:selection' });
        inputController.syncSelectionToDOM(undefined, true);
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

  let heldViewCaret = holdsViewCaret(editor);
  const unsubCommit = editor.subscribe((commit) => {
    const wasViewCaretHolder = heldViewCaret;
    if (commit.sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
      bindPort(boundSession, true);
      inputController.onSessionSwapped();
    }
    inputController.invalidatePendingNativeInsert();
    const isNativeInsert =
      inputController.isCommittingNativeInsert?.() &&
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
    let skippedReconcile = false;
    if (
      isNativeInsert &&
      !slotView.isVirtualized &&
      !hasRuntimeDecorators &&
      !activeDecorations &&
      editor.kit.injects.length === 0
    ) {
      let targetBlockIdx = -1;
      let targetChildIdx = -1;
      let targetDepth = 0;
      let singleSimpleTarget = true;
      for (const step of commit.steps) {
        if (step.kind !== 'spliceText') continue;
        const stepRoot =
          step.root === 'main' || !step.root ? undefined : step.root;
        if (
          stepRoot !== root ||
          (step.path.length !== 2 && step.path.length !== 3)
        ) {
          singleSimpleTarget = false;
          break;
        }
        const idx = step.path[0];
        const cIdx = step.path.length === 3 ? step.path[1] : -1;
        if (targetBlockIdx === -1) {
          targetBlockIdx = idx;
          targetChildIdx = cIdx;
          targetDepth = step.path.length;
        } else if (
          targetBlockIdx !== idx ||
          targetChildIdx !== cIdx ||
          targetDepth !== step.path.length
        ) {
          singleSimpleTarget = false;
          break;
        }
      }
      if (singleSimpleTarget && targetBlockIdx >= 0) {
        const blockEl = slotView.getBlockElement(targetBlockIdx);
        const nextBlock = editor.read.blockAt(targetBlockIdx, root);
        const prevBlock = blockEl?.__edNode;
        if (
          blockEl &&
          nextBlock &&
          isElementNode(nextBlock) &&
          prevBlock &&
          isElementNode(prevBlock) &&
          !blockEl.hasAttribute('data-editor-decorated-block')
        ) {
          if (targetDepth === 2) {
            const nextLeaf =
              nextBlock.children.length === 1 &&
              isTextNode(nextBlock.children[0])
                ? nextBlock.children[0]
                : null;
            const prevLeaf =
              prevBlock.children.length === 1 &&
              isTextNode(prevBlock.children[0])
                ? prevBlock.children[0]
                : null;
            if (
              nextLeaf &&
              prevLeaf &&
              nextLeaf.text.length > 0 &&
              prevLeaf.text.length > 0
            ) {
              const contentEl = (
                blockEl as {
                  readonly __edWidgetContent?: HTMLElement | null;
                }
              ).__edWidgetContent;
              let tn = blockEl.__edTextNode;
              let textSpanEl:
                | (HTMLElement & {
                    __edNode?: Descendant;
                    __edTextNode?: globalThis.Text;
                  })
                | null = null;
              if (!tn && contentEl && contentEl.childNodes.length === 1) {
                const first = contentEl.firstChild;
                if (first?.nodeType === 3) {
                  tn = first as globalThis.Text;
                } else if (
                  first?.nodeType === 1 &&
                  (first as HTMLElement).childNodes.length === 1 &&
                  (first as HTMLElement).getAttribute('data-editor-node') ===
                    'text'
                ) {
                  textSpanEl = first as HTMLElement & {
                    __edNode?: Descendant;
                    __edTextNode?: globalThis.Text;
                  };
                  const inner = textSpanEl.firstChild;
                  if (inner?.nodeType === 3) {
                    tn = inner as globalThis.Text;
                  } else if (
                    inner?.nodeType === 1 &&
                    (inner as HTMLElement).childNodes.length === 1 &&
                    inner.firstChild?.nodeType === 3 &&
                    (inner as HTMLElement).getAttribute(
                      'data-editor-string'
                    ) === 'true'
                  ) {
                    tn = inner.firstChild as globalThis.Text;
                  }
                }
              }
              if (tn && tn.data === nextLeaf.text) {
                const holeOk =
                  !contentEl ||
                  !slotView.fastUpdateHole ||
                  slotView.fastUpdateHole(blockEl, nextBlock, resolveKey);
                if (holeOk) {
                  if (textSpanEl) {
                    textSpanEl.__edNode = nextLeaf;
                    textSpanEl.__edTextNode = tn;
                  } else if (contentEl) {
                    const p = tn.parentElement;
                    const hostSpan =
                      p && p.parentElement === contentEl
                        ? p
                        : p?.parentElement &&
                            p.parentElement.parentElement === contentEl
                          ? p.parentElement
                          : null;
                    if (hostSpan) {
                      (
                        hostSpan as HTMLElement & {
                          __edNode?: Descendant;
                          __edTextNode?: globalThis.Text;
                        }
                      ).__edNode = nextLeaf;
                    }
                  }
                  blockEl.__edTextNode = tn;
                  blockEl.__edNode = nextBlock;
                  const nextChunks = editor.read.chunks(root);
                  slotView.setPrevSnapshot?.(
                    nextChunks ? null : editor.read.children(root),
                    nextChunks
                  );
                  skippedReconcile = true;
                }
              }
            }
          } else if (targetDepth === 3 && targetChildIdx >= 0) {
            const nextChild = nextBlock.children[targetChildIdx];
            const prevChild = prevBlock.children[targetChildIdx];
            if (
              nextChild &&
              isElementNode(nextChild) &&
              nextChild.children.length === 1 &&
              isTextNode(nextChild.children[0]) &&
              nextChild.children[0].text.length > 0 &&
              prevChild &&
              isElementNode(prevChild) &&
              prevChild.children.length === 1 &&
              isTextNode(prevChild.children[0]) &&
              prevChild.children[0].text.length > 0
            ) {
              const widgetContentEl = (
                blockEl as {
                  readonly __edWidgetContent?: HTMLElement | null;
                }
              ).__edWidgetContent;
              const contentEl = widgetContentEl ?? blockEl;
              const childEl = contentEl.children[targetChildIdx] as
                | (HTMLElement & {
                    __edNode?: Descendant;
                    __edTextNode?: globalThis.Text;
                  })
                | undefined;
              let tn = childEl?.__edTextNode;
              let childTextSpanEl:
                | (HTMLElement & {
                    __edNode?: Descendant;
                    __edTextNode?: globalThis.Text;
                  })
                | null = null;
              if (!tn && childEl && childEl.childNodes.length === 1) {
                const first = childEl.firstChild;
                if (first?.nodeType === 3) {
                  tn = first as globalThis.Text;
                } else if (
                  first?.nodeType === 1 &&
                  (first as HTMLElement).childNodes.length === 1 &&
                  (first as HTMLElement).getAttribute('data-editor-node') ===
                    'text'
                ) {
                  childTextSpanEl = first as HTMLElement & {
                    __edNode?: Descendant;
                    __edTextNode?: globalThis.Text;
                  };
                  const inner = childTextSpanEl.firstChild;
                  if (inner?.nodeType === 3) {
                    tn = inner as globalThis.Text;
                  } else if (
                    inner?.nodeType === 1 &&
                    (inner as HTMLElement).childNodes.length === 1 &&
                    inner.firstChild?.nodeType === 3 &&
                    (inner as HTMLElement).getAttribute(
                      'data-editor-string'
                    ) === 'true'
                  ) {
                    tn = inner.firstChild as globalThis.Text;
                  }
                }
              }
              if (
                childEl &&
                tn &&
                tn.data === nextChild.children[0].text &&
                childEl.getAttribute('data-editor-node') === 'element'
              ) {
                const holeOk =
                  !widgetContentEl ||
                  !slotView.fastUpdateHole ||
                  slotView.fastUpdateHole(blockEl, nextBlock, resolveKey);
                if (holeOk) {
                  if (childTextSpanEl) {
                    childTextSpanEl.__edNode = nextChild.children[0];
                    childTextSpanEl.__edTextNode = tn;
                  }
                  childEl.__edNode = nextChild;
                  childEl.__edTextNode = tn;
                  blockEl.__edNode = nextBlock;
                  const nextChunks = editor.read.chunks(root);
                  slotView.setPrevSnapshot?.(
                    nextChunks ? null : editor.read.children(root),
                    nextChunks
                  );
                  skippedReconcile = true;
                }
              }
            }
          }
        }
      }
    }
    const structureChanged = skippedReconcile
      ? false
      : reconcileCommitToDOM(
          slotView,
          editor,
          commit,
          root,
          resolveKey,
          track,
          (blockIdx) => inputController.markDeferredCompositionBlock(blockIdx)
        );
    if (commit.sessionSwapped || commit.kitChanged || track.structural) {
      syncAfterDom(isReadOnlyState, false);
    } else if (hasRuntimeDecorators && commit.docChanged) {
      syncRuntimeNodeDecorations();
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
      hasPeerViews(editor) &&
      wasViewCaretHolder &&
      commit.docChanged &&
      commit.selectionChanged &&
      !hasExplicitSetSelection &&
      !holdsViewCaret(editor)
    ) {
      const liveSel = editor.read.selection();
      const liveSelRoot =
        liveSel && 'root' in liveSel && typeof liveSel.root === 'string'
          ? liveSel.root === 'main'
            ? undefined
            : liveSel.root
          : undefined;
      if (liveSel && liveSel.kind === 'text' && liveSelRoot === root) {
        claimViewCaret(editor, liveSel, { origin: 'dom:selection' });
        inputController.onOwnCaretPreserved?.();
        preservedTransformedCaret = true;
      }
    }
    const skipNativeSelectionSync =
      isNativeInsert &&
      (skippedReconcile ||
        (!track.written && !track.structural && !preservedTransformedCaret));
    if (
      !skipNativeSelectionSync &&
      (commit.selectionChanged || structureChanged) &&
      commit.meta.origin !== 'dom:selection' &&
      commit.meta.origin !== 'footnote:focus-definition' &&
      !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    ) {
      if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
        inputController.syncSelectionToDOM(track, preservedTransformedCaret);
        if (isLocalUserCommit) {
          inputController.ensureCodeBlockSelectionVisible?.();
        }
      } else if (
        (track.written || structureChanged) &&
        isViewFocused(mountedViewEntry)
      ) {
        const parked = resolveParkedViewCaret(editor);
        if (
          parked &&
          parked.kind === 'text' &&
          (!inputController.isPointerPressed?.() ||
            (track.written &&
              !track.structural &&
              inputController.captureUnclaimedPress?.() === true))
        ) {
          inputController.syncSelectionToDOM(track, false, parked);
        }
      }
    }
    heldViewCaret = holdsViewCaret(editor);
  });

  // Subscribe browser handle AFTER the DOM reconciler so text-host repairs see fresh DOM.
  let detachBrowserHandle: (() => void) | null = null;
  if (
    typeof globalThis !== 'undefined' &&
    (globalThis as Record<string, unknown>).__plateBrowserHandleInstalled ===
      true
  ) {
    const browserHandleOpts = {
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
        if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
          inputController.syncSelectionToDOM();
        } else if (
          isViewFocused(mountedViewEntry) &&
          !inputController.isPointerPressed?.()
        ) {
          const parked = resolveParkedViewCaret(editor);
          if (parked && parked.kind === 'text') {
            inputController.syncSelectionToDOM(undefined, false, parked);
          }
        }
      },
      foreignSurfaces,
      hasPendingDOMSelectionImport: () =>
        inputController.hasPendingDOMSelectionImport?.() === true,
      registerTextHostRepair: (fn: (() => void) | null) => {
        repairTextHosts = fn;
      },
      root,
      slotView,
      syncSelectionToDOM: () => {
        if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
          inputController.syncSelectionToDOM();
        } else if (
          isViewFocused(mountedViewEntry) &&
          !inputController.isPointerPressed?.()
        ) {
          const parked = resolveParkedViewCaret(editor);
          if (parked && parked.kind === 'text') {
            inputController.syncSelectionToDOM(undefined, false, parked);
          }
        }
      },
    };
    const globalAttach = (globalThis as Record<string, unknown>)
      .__plateAttachBrowserHandle;
    if (typeof globalAttach === 'function') {
      detachBrowserHandle = (
        globalAttach as (opts: typeof browserHandleOpts) => () => void
      )(browserHandleOpts);
    } else {
      void import('./browser-handle').then((mod) => {
        if (!destroyed) {
          detachBrowserHandle = mod.attachBrowserHandle(browserHandleOpts);
        }
      });
    }
  }

  if (options.autoFocus) {
    editable.focus();
  }

  const refreshInPlace = () => {
    if (destroyed) return;
    const children = editor.read.children(root);
    const chunks = editor.read.chunks(root);
    let patched = false;
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = children[i];
        if (!block) continue;
        if (slotView.isPinned?.(i, 'composition')) {
          inputController.markDeferredCompositionBlock(i);
          continue;
        }
        slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
        patched = true;
      }
    } else if (slotView.getMountedCount() === children.length) {
      for (let i = 0; i < children.length; i += 1) {
        if (slotView.isPinned?.(i, 'composition')) {
          inputController.markDeferredCompositionBlock(i);
          continue;
        }
        slotView.patchBlock(i, children[i], SLOT_DIRTY_ALL, resolveKey);
        patched = true;
      }
    } else {
      if (inputController.isComposing()) {
        const curSel = editor.read.selection();
        if (curSel?.kind === 'text') {
          inputController.markDeferredCompositionBlock(
            curSel.anchor.path[0] ?? 0
          );
        }
        return;
      }
      slotView.mountAll(children, resolveKey, chunks);
      patched = true;
    }
    if (patched) {
      syncWidgets();
      syncAfterDom();
      if (!inputController.isComposing()) {
        repairTextHosts?.();
      }
      inputController.syncSelectionToDOM();
    }
  };

  const decoratorCleanups: Array<() => void> = [];
  if (hasRuntimeDecorators) {
    void import('./mount-decorators').then((mod) => {
      if (destroyed) return;
      runtimeDecorateTextLeaf = mod.createRuntimeDecorateTextLeaf(editor);
      runtimeNodeDecorators = mod.createRuntimeNodeDecoratorSync({
        editor,
        root,
        runtimeDecorators,
        slotView,
      });
      refreshInPlace();
    });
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
            refresh: refreshInPlace,
          });
          if (typeof unsub === 'function') decoratorCleanups.push(unsub);
        } catch {
          // isolate decorator observer setup errors
        }
      }
    }
  }

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const cleanup of decoratorCleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // Ignore decorator cleanup failures during unmount.
        }
      }
      editable.removeEventListener('focusin', onFocus);
      editable.removeEventListener('focusout', onFocusOut);
      removeDragBootstrapListeners();
      bindPort(boundSession, false);
      dragRuntimeHandle?.destroy();
      dragRuntimeHandle = null;
      unregisterCoreMountedView();
      unregisterMountedView();
      detachBrowserHandle?.();
      inputController.destroy();
      unsubViewState();
      unsubCommit();
      unsubViewport?.();
      decorationDriver?.destroy();
      decorationDriver = null;
      runtimeNodeDecorators?.clear();
      runtimeNodeDecorators = null;
      if (autoForeignDisposers) {
        for (const dispose of autoForeignDisposers.values()) dispose();
        autoForeignDisposers.clear();
      }
      slotView.destroy?.();
      if (!adopt) {
        editable.replaceChildren();
        editable.remove();
      }
    },
    dom: editable,
    flush: refreshInPlace,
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
        mountReadOnly =
          patch.readOnly !== undefined ? Boolean(patch.readOnly) : undefined;
        refreshReadOnly(true);
      }
      if ('nodeSelectionFocus' in patch) {
        inputController.updateNodeSelectionFocus?.(
          (patch as { readonly nodeSelectionFocus?: unknown })
            .nodeSelectionFocus
        );
      }
      applyVisualPatch(patch, false);
      if ('onPasteResult' in patch) {
        inputController.updatePasteResult?.(patch.onPasteResult);
      }
      if ('onSemanticClick' in patch) {
        inputController.updateSemanticClick(patch.onSemanticClick);
      }
      if ('decorations' in patch) {
        activeDecorations = patch.decorations;
        syncDecorations();
      }
      if ('viewport' in patch) {
        liveViewport = patch.viewport;
      }
    },
  };
}
