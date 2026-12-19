import {
  claimViewCaret,
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  type ElementNode,
  hasPeerViews,
  holdsViewCaret,
  isDocumentSession,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  registerMountedView as registerCoreMountedView,
  resolveParkedViewCaret,
  type Selection,
  setEditorViewState,
  subscribeEditorViewState,
} from '../core';
import { diffChunkedLists } from '../core/chunk-list';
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
import { registerLazyDomClipboardViews } from './input-clipboard';
import { ensureDomRichModule, getDomRichModule } from './input-rich-registry';
import type { MountScrollIntoViewOptions } from './mount-scroll';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import { createToroidalSlotView } from './toroidal';
import {
  type DecorationDriver,
  type DOMSpec,
  type DOMSyncTrack,
  type EditorDomElement,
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
const DRAG_PREWARM_PLUGINS =
  'dnd blockSelection upload media image img file video audio table column'.split(
    ' '
  );
const DOC_CLIP_EVENTS = 'paste copy cut'.split(' ');
const WAKE_EDITABLE_EVENTS =
  'focus focusin keydown keyup beforeinput input pointerdown mousedown click paste copy cut compositionstart compositionupdate compositionend dragstart dragover drop'.split(
    ' '
  );
type RealInputController = ReturnType<typeof attachInputController> & {
  readonly ensureCodeBlockSelectionVisible?: () => void;
  readonly isCommittingNativeInsert?: () => boolean;
  readonly onDocClip?: (ev: Event) => void;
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
const isPlainParaNode = (n: Descendant | null | undefined): string | null => {
  if (
    !n ||
    !isElementNode(n) ||
    (n.type !== 'paragraph' && n.type !== 'p') ||
    n.children.length !== 1 ||
    Object.keys(n).length !== 2
  ) {
    return null;
  }
  const ch = n.children[0];
  return isTextNode(ch) &&
    !ch.text.endsWith('\n') &&
    Object.keys(ch).length === 1
    ? ch.text
    : null;
};

const setPlainParaText = (
  doc: Document,
  el: EditorDomElement,
  txt: string
): void => {
  if (txt.length > 0) {
    const fc = el.firstChild;
    if (fc?.nodeType === 3) {
      if ((fc as globalThis.Text).data !== txt) {
        (fc as globalThis.Text).data = txt;
      }
      el.__edTextNode = fc as globalThis.Text;
    } else {
      const tn = doc.createTextNode(txt);
      el.replaceChildren(tn);
      el.__edTextNode = tn;
    }
  } else {
    el.replaceChildren(doc.createElement('br'));
    el.__edTextNode = undefined;
  }
};

/** Mounts a headless Plate editor instance into a DOM host element. */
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
  const hasBrowserHandle = Boolean(
    (
      globalThis as {
        readonly __plateBrowserHandleInstalled?: boolean;
      }
    ).__plateBrowserHandleInstalled
  );
  if (
    options.virtualize ||
    options.viewport ||
    options.domSpec?.decorateTextLeaf ||
    editor.kit.injects.length > 0 ||
    editor.kit.codecs.has('html') ||
    hasBrowserHandle ||
    options.decorations
  ) {
    void ensureDomRichModule();
  }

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
  const attachSlotView = () => slotView.attach?.(editable, scrollTarget);
  if (slotView.isVirtualized) attachSlotView();
  if (adopt && !slotView.isVirtualized && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else {
    slotView.mountAll(initialChildren, resolveKey, initialChunks);
  }
  if (!slotView.isVirtualized) attachSlotView();
  syncAfterDom(isReadOnlyState || adopt, true, true);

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
          ev.type === 'click' ||
          ev.type.startsWith('focus')) &&
        t instanceof Element &&
        t.closest('[data-widget-portal="true"]') !== null &&
        t.closest('[data-widget-content="true"]') === null &&
        t.closest('[contenteditable="false"],button,input,select,textarea') !==
          null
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

  const onDocClipboardWake = (ev: Event) => {
    const sel = editor.read.selection();
    const domSel =
      sel && sel.kind !== 'text'
        ? null
        : (doc.defaultView?.getSelection?.() ?? doc.getSelection?.());
    if (
      (sel && sel.kind !== 'text') ||
      (domSel &&
        ((domSel.anchorNode && editable.contains(domSel.anchorNode)) ||
          (domSel.focusNode && editable.contains(domSel.focusNode))))
    ) {
      const ctrl = ensureInputController();
      if (ev.target === doc) ctrl.onDocClip?.(ev);
    }
  };

  const toggleWakeListeners = (on: boolean) => {
    const fn = on ? 'addEventListener' : 'removeEventListener';
    if (on) {
      wakeParent = editable.parentNode;
      docSelectionWakeAttached = true;
    }
    if (wakeParent) {
      for (const type of WAKE_EDITABLE_EVENTS) {
        wakeParent[fn](type, onWakeParentEvent, true);
      }
      if (!on) wakeParent = null;
    }
    if (!on && docReadOnlyWakeTarget) {
      docReadOnlyWakeTarget.removeEventListener(
        'keydown',
        onDocReadOnlyKeyDownWake,
        true
      );
      docReadOnlyWakeTarget = null;
    }
    if (on || docSelectionWakeAttached) {
      doc[fn]('selectionchange', onDocSelectionWake, true);
      for (const t of DOC_CLIP_EVENTS) doc[fn](t, onDocClipboardWake, true);
      if (!on) docSelectionWakeAttached = false;
    }
  };

  const syncDocReadOnlyWakeListener = () => {
    if (destroyed || realInputController) return;
    if (isReadOnlyState && !docReadOnlyWakeTarget) {
      docReadOnlyWakeTarget = doc.defaultView ?? doc;
      docReadOnlyWakeTarget.addEventListener(
        'keydown',
        onDocReadOnlyKeyDownWake,
        true
      );
    } else if (!isReadOnlyState && docReadOnlyWakeTarget) {
      docReadOnlyWakeTarget.removeEventListener(
        'keydown',
        onDocReadOnlyKeyDownWake,
        true
      );
      docReadOnlyWakeTarget = null;
    }
  };

  let unregisterLazyClipboard: (() => void) | null = null;
  const clearLazyClipboard = () => {
    unregisterLazyClipboard?.();
    unregisterLazyClipboard = null;
  };

  const ensureInputController = (): RealInputController => {
    if (realInputController) return realInputController;
    toggleWakeListeners(false);
    clearLazyClipboard();
    return (realInputController = attachInputController(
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
    ));
  };

  const isElFocused = (el: HTMLElement): boolean => {
    const rn = el.getRootNode();
    const active =
      rn.nodeType === 11
        ? (rn as ShadowRoot).activeElement
        : el.ownerDocument.activeElement;
    return active === el || Boolean(active && el.contains(active));
  };

  if (
    isElFocused(editable) ||
    hasBrowserHandle ||
    (options as { readonly eagerInput?: boolean }).eagerInput === true ||
    options.autoFocus === true ||
    Boolean(liveNodeSelectionFocus) ||
    !editable.parentNode
  ) {
    ensureInputController();
  } else {
    toggleWakeListeners(true);
    syncDocReadOnlyWakeListener();
    unregisterLazyClipboard = registerLazyDomClipboardViews(
      editor,
      root,
      editable,
      () => destroyed,
      ensureInputController
    );
  }

  const inputController: RealInputController = {
    captureUnclaimedPress: () =>
      realInputController?.captureUnclaimedPress?.() ?? false,
    clearNonTextFocusGuard: () =>
      realInputController?.clearNonTextFocusGuard?.(),
    destroy: () => {
      toggleWakeListeners(false);
      clearLazyClipboard();
      realInputController?.destroy();
      realInputController = null;
    },
    ensureCodeBlockSelectionVisible: () =>
      realInputController?.ensureCodeBlockSelectionVisible?.(),
    ensurePeerTracking: () => {
      if (realInputController || hasPeerViews(editor)) {
        ensureInputController().ensurePeerTracking?.();
      }
    },
    getCachedSelectionAnchor: () =>
      realInputController?.getCachedSelectionAnchor() ?? null,
    hasPendingDOMSelectionImport: () =>
      realInputController?.hasPendingDOMSelectionImport?.() === true,
    invalidatePendingNativeInsert: () =>
      realInputController?.invalidatePendingNativeInsert(),
    isCommittingNativeInsert: () =>
      realInputController?.isCommittingNativeInsert?.() === true,
    isComposing: () => realInputController?.isComposing() ?? false,
    isPointerPressed: () => realInputController?.isPointerPressed?.() ?? false,
    markDeferredCompositionBlock: (i) =>
      realInputController?.markDeferredCompositionBlock(i),
    onOwnCaretPreserved: () => realInputController?.onOwnCaretPreserved?.(),
    onSessionSwapped: () => realInputController?.onSessionSwapped(),
    syncSelectionToDOM: (track, forceResetRanges, overrideSelection) => {
      if (!destroyed) {
        ensureInputController().syncSelectionToDOM(
          track,
          forceResetRanges,
          overrideSelection
        );
      }
    },
    updateNodeSelectionFocus: (next) => {
      liveNodeSelectionFocus = next;
      if (realInputController) {
        realInputController.updateNodeSelectionFocus?.(next);
      } else if (next) {
        ensureInputController();
      }
    },
    updatePasteResult: (h) => {
      liveOnPasteResult = h;
      realInputController?.updatePasteResult?.(h);
    },
    updateReadOnly: (next) =>
      realInputController
        ? realInputController.updateReadOnly(next)
        : syncDocReadOnlyWakeListener(),
    updateSemanticClick: (h) => {
      liveOnSemanticClick = h;
      realInputController?.updateSemanticClick(h);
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
    let cur = ev.target instanceof Element ? ev.target : null;
    while (cur && cur !== editable) {
      if (
        cur.getAttribute('draggable') === 'true' ||
        cur.hasAttribute('data-drag-handle')
      ) {
        void ensureDragRuntime();
        return;
      }
      cur = cur.parentElement;
    }
  };
  editable.addEventListener('dragenter', onBootstrapDragEnter);
  editable.addEventListener('pointerdown', onBootstrapDragPointerDown, {
    capture: true,
    passive: true,
  });

  const initRoots = editor.read.value().roots;
  if (
    DRAG_PREWARM_PLUGINS.some((key) => editor.kit.pluginsByKey.has(key)) ||
    Boolean(editor.kit.slots.get('wrapNode')?.length) ||
    root !== undefined ||
    (initRoots !== undefined && Object.keys(initRoots).length > 0)
  ) {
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
    resolveTarget: (input, opts) =>
      dragRuntimeHandle
        ? dragRuntimeHandle.dragApi.resolveTarget(input, opts)
        : (void ensureDragRuntime(), null),
    start: (event, opts) =>
      dragRuntimeHandle
        ? dragRuntimeHandle.dragApi.start(event, opts)
        : (void ensureDragRuntime(), null),
    subscribeDropIndicator: (listener) => {
      void ensureDragRuntime();
      const u1 = subscribeDropIndicator(editable, listener);
      const u2 = subscribeDropIndicator(editor, listener);
      return () => {
        u1();
        u2();
      };
    },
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

  const isViewFocused = (v: MountedViewEntry): boolean =>
    isElFocused(v.editable);

  const findDOMNodeInView = (
    view: MountedViewEntry,
    target: unknown
  ): HTMLElement | null => {
    const rich = getDomRichModule();
    if (rich) return rich.findDOMNodeInViewRich(editor, view, target);
    const p = Array.isArray(target)
      ? (target as Path)
      : target && typeof target === 'object'
        ? editor.read.nodes.path(target as Descendant, view.root)
        : null;
    if (!p?.length) return null;
    const blockEl = view.getBlockElement(p[0]);
    if (!blockEl) return null;
    const wKey = blockEl.getAttribute('data-widget-key');
    if (
      p.length === 1 &&
      wKey &&
      !blockEl.hasAttribute('data-editor-node-key')
    ) {
      const safeKey = wKey.replace(/["\\]/g, '\\$&');
      const inner = blockEl.querySelector<HTMLElement>(
        `[data-editor-node="element"][data-editor-node-key="${safeKey}"],[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
      );
      if (inner) return inner;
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
    const rich = getDomRichModule();
    if (rich) return rich.findDOMNodeForTargetRich(richCtx, target);
    if (target instanceof HTMLElement) return target;
    if (target === editor || isSameRootEditor(target, editor)) return editable;
    return findDOMNodeInView(mountedViewEntry, target);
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
        const resolvedPath = editor.read.nodes.path(rawKey, root);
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

  const findViewForRoot = (
    targetRoot: string | undefined
  ): MountedViewEntry | undefined => {
    const views = getMountedViewsForEditor(editor).filter(
      (v) => v.root === targetRoot
    );
    return views.find(isViewFocused) ?? views[0];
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
  const resolveRangeToDOM = (range: unknown): Range | null => {
    const rich = getDomRichModule();
    if (rich) return rich.resolveRangeToDOMRich(richCtx, range);
    if (!hasKeys(range, 'anchor', 'focus')) return null;
    const s = resolvePointToDOM(range.anchor);
    const e = resolvePointToDOM(range.focus);
    if (!s || !e) return null;
    try {
      const r = doc.createRange();
      r.setStart(s.node, s.offset);
      r.setEnd(e.node, e.offset);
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
        (!isSubView || isViewContainedIn(v, mountedViewEntry)) &&
        isViewFocused(v)
    );
  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? editor.read.node(p, root) : null;
  };
  const resolvePoint: DOMHostPortApi['resolvePoint'] = (domNode, offset) => {
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const makeTextRange = (anchor: Point, focus: Point) => ({
    anchor,
    focus,
    kind: 'text' as const,
    ...(root !== undefined ? { root } : {}),
  });
  const toEventTextRange = (pt: Point) => {
    const rooted: Point = root !== undefined ? { ...pt, root } : pt;
    return makeTextRange(rooted, rooted);
  };
  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
    const rich = getDomRichModule();
    if (rich) return rich.findEventRange(richCtx, event);
    void ensureDomRichModule();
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
        if (resolved) return toEventTextRange(resolved);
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
    const exact = fromDOMPoint(editable, blockAt, domNode, offset);
    if (exact) return root !== undefined ? { ...exact, root } : exact;
    if (exactMatch === true) return null;
    const fallback = resolvePoint(domNode, offset) as Point | null;
    return fallback && root !== undefined ? { ...fallback, root } : fallback;
  };
  const resolveRange = (
    domRange: unknown,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    const rich = getDomRichModule();
    if (rich) return rich.resolveRangeRich(richCtx, domRange, opts);
    if (!domRange || typeof domRange !== 'object') return null;
    const r = domRange as Range;
    const a = resolveDomEndpoint(
      r.startContainer,
      r.startOffset,
      opts?.exactMatch
    );
    const f = resolveDomEndpoint(r.endContainer, r.endOffset, opts?.exactMatch);
    return a && f ? makeTextRange(a, f) : null;
  };
  let repairTextHosts: (() => void) | null = null;

  const revealVirtualBlockIfOffscreen = (blockIdx: number): boolean =>
    getDomRichModule()?.revealVirtualBlockIfOffscreenRich(richCtx, blockIdx) ??
    false;

  const resolvePrimaryScrollContainer = (): HTMLElement | null =>
    getDomRichModule()?.resolvePrimaryScrollContainerRich(richCtx) ??
    options.scrollContainer ??
    scrollTarget ??
    null;

  const resolveActiveViewForSameRoot = (): MountedViewEntry =>
    getDomRichModule()?.resolveActiveViewForSameRootRich(richCtx) ??
    mountedViewEntry;

  const reveal = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
  ): boolean => {
    const rich = getDomRichModule();
    if (rich) return rich.revealMountRich(richCtx, target, scrollOpts);
    void ensureDomRichModule();
    return !(
      scrollOpts &&
      typeof scrollOpts === 'object' &&
      scrollOpts.scroll === false
    );
  };

  const patchMountedBlocks = (
    children: readonly Descendant[],
    shouldPatch?: (i: number, block: Descendant) => boolean
  ): { readonly matched: boolean; readonly patched: boolean } => {
    let patched = false;
    const isVirt = Boolean(
      slotView.isVirtualized && slotView.getMountedBlockIndices
    );
    if (!isVirt && slotView.getMountedCount() !== children.length) {
      return { matched: false, patched: false };
    }
    const patchOne = (i: number) => {
      const block = children[i];
      if (!block || (shouldPatch && !shouldPatch(i, block))) return;
      if (slotView.isPinned?.(i, 'composition')) {
        inputController.markDeferredCompositionBlock(i);
        return;
      }
      slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
      patched = true;
    };
    if (isVirt && slotView.getMountedBlockIndices) {
      for (const i of slotView.getMountedBlockIndices()) patchOne(i);
    } else {
      for (let i = 0; i < children.length; i += 1) patchOne(i);
    }
    return { matched: true, patched };
  };

  const richCtx = {
    adopt,
    blockAt,
    doc,
    editable,
    editor,
    findDOMNodeForTarget,
    findDOMNodeInView,
    findViewForRoot,
    foreignSurfaces,
    fromDOMPoint,
    getLastFocusedViewForEditor,
    getMountScrollMod: () => mountScrollMod,
    getMountedViewsForEditor,
    hasKeys,
    host,
    isDestroyed: () => destroyed,
    isFocused,
    isSameRootEditor,
    isSubView,
    isViewContainedIn,
    isViewFocused,
    get liveViewport() {
      return liveViewport;
    },
    mountedViewEntry,
    normalizeTargetRoot,
    options,
    patchMountedBlocks,
    get repairTextHosts() {
      return repairTextHosts;
    },
    resolveDomEndpoint,
    resolveDomPoint,
    resolvePoint,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    revealVirtualBlockIfOffscreen,
    root,
    scrollTarget,
    setMountScrollMod: (mod: typeof mountScrollMod) => {
      mountScrollMod = mod;
    },
    slotView,
    syncAfterDom,
    syncWidgets,
    toEventTextRange,
  };
  const redrawBlocks = (keys?: ReadonlyArray<string | number>) => {
    if (destroyed) return;
    getDomRichModule()?.redrawBlocksRich(richCtx, keys);
  };

  const revealActive = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
  ): boolean => {
    const v = resolveActiveViewForSameRoot();
    return v !== mountedViewEntry && v.reveal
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
    drag: lazyDragApi,
    editable: (rootName?: string) => {
      if (typeof rootName !== 'string' || !rootName) return editable;
      const norm = normalizeTargetRoot(rootName);
      return norm === root
        ? editable
        : (getMountedViewsForEditor(editor).find((v) => v.root === norm)
            ?.editable ?? null);
    },
    findEventRange,
    focus: (focusOpts) => {
      const rich = getDomRichModule();
      if (rich) return rich.focusDomHostRich(richCtx, focusOpts);
      editable.focus(focusOpts);
      const focused = isViewFocused(mountedViewEntry) || isFocused();
      if (focused) mountedViewEntry.syncSelectionToDOM(undefined, true);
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
    resolveRangeRect: (range) =>
      getDomRichModule()?.resolveRangeRectRich(richCtx, range) ??
      resolveRangeToDOM(range)?.getBoundingClientRect?.() ??
      null,
    resolveWindow: () => doc.defaultView ?? null,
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
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!domHostPort) return false;
    if (isSubView) {
      if (attach) setViewLocalPort(editor, DOMHostPort, domHostPort);
      else clearViewLocalPort(editor, DOMHostPort, domHostPort);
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
    const rich = getDomRichModule();
    if (rich) {
      rich.redrawBlocksRich(richCtx, undefined, true);
    } else {
      void ensureDomRichModule().then((m) => {
        if (!destroyed) m?.redrawBlocksRich(richCtx, undefined, true);
      });
    }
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
      !slotView.isVirtualized &&
      !commit.sessionSwapped &&
      !commit.kitChanged &&
      !hasRuntimeDecorators &&
      !activeDecorations &&
      editor.kit.injects.length === 0
    ) {
      const syncSnap = (chunks: ReturnType<typeof editor.read.chunks>) => {
        slotView.setPrevSnapshot?.(
          chunks ? null : editor.read.children(root),
          chunks
        );
      };
      if (isNativeInsert) {
        let p0 = -1;
        let p1 = -1;
        let leafIdx = -1;
        let len = 0;
        for (const step of commit.steps) {
          if (step.kind !== 'spliceText') continue;
          const sl = step.path.length;
          const li = step.path[sl - 1];
          if (
            normalizeTargetRoot(step.root) !== root ||
            (sl !== 2 && sl !== 3) ||
            (p0 !== -1 &&
              (p0 !== step.path[0] ||
                len !== sl ||
                leafIdx !== li ||
                (sl === 3 && p1 !== step.path[1])))
          ) {
            p0 = -2;
            break;
          }
          p0 = step.path[0];
          len = sl;
          leafIdx = li;
          if (sl === 3) p1 = step.path[1];
        }
        if (p0 >= 0) {
          const blockEl = slotView.getBlockElement(p0);
          const nextBlock = editor.read.blockAt(p0, root);
          const prevBlock = blockEl?.__edNode;
          const wc = (
            blockEl as {
              readonly __edWidgetContent?: HTMLElement | null;
            } | null
          )?.__edWidgetContent;
          if (
            blockEl &&
            nextBlock &&
            isElementNode(nextBlock) &&
            prevBlock &&
            isElementNode(prevBlock) &&
            (!wc ||
              (prevBlock.type === nextBlock.type &&
                options.widgetHooks?.isCleanTextOnlyWidget?.(nextBlock) ===
                  true))
          ) {
            const is2 = len === 2;
            const el = is2
              ? blockEl
              : ((wc ?? blockEl).children[p1] as
                  | (EditorDomElement & {
                      readonly __edWidgetContent?: HTMLElement | null;
                    })
                  | undefined);
            const prevOwner = is2 ? prevBlock : prevBlock.children[p1];
            const nextOwner = is2 ? nextBlock : nextBlock.children[p1];
            const nextLeaf =
              nextOwner && isElementNode(nextOwner)
                ? nextOwner.children[leafIdx]
                : null;
            if (
              el &&
              (!el.__edNode || el.__edNode === prevOwner) &&
              (is2 || !el.__edWidgetContent) &&
              !el.hasAttribute('data-editor-decorated-block') &&
              prevOwner &&
              isElementNode(prevOwner) &&
              nextOwner &&
              isElementNode(nextOwner) &&
              prevOwner.children.length === nextOwner.children.length &&
              nextLeaf &&
              isTextNode(nextLeaf) &&
              nextLeaf.text.length > 0
            ) {
              const singleLeaf = nextOwner.children.length === 1;
              let tn: globalThis.Text | null =
                track.node?.nodeType === 3 && el.contains(track.node)
                  ? (track.node as globalThis.Text)
                  : singleLeaf &&
                      el.__edTextNode &&
                      el.contains(el.__edTextNode)
                    ? el.__edTextNode
                    : null;
              if (!tn) {
                const hostEl = is2 && wc ? wc : el;
                let c: Node | null = singleLeaf
                  ? hostEl
                  : hostEl.childNodes.length === nextOwner.children.length
                    ? hostEl.childNodes[leafIdx]
                    : null;
                while (c?.nodeType === 1 && c.childNodes.length === 1) {
                  c = c.firstChild;
                }
                if (c?.nodeType === 3) tn = c as globalThis.Text;
              }
              if (tn?.data === nextLeaf.text) {
                el.__edNode = nextOwner;
                if (singleLeaf) el.__edTextNode = tn;
                blockEl.__edNode = nextBlock;
                syncSnap(editor.read.chunks(root));
                skippedReconcile = true;
              }
            }
          }
        }
      }
      if (
        !skippedReconcile &&
        !options.domSpec?.element &&
        !options.domSpec?.leaf &&
        !options.domSpec?.decorateTextLeaf &&
        !editor.kit.domLeafSpecs.length &&
        !editor.kit.slots.get('wrapNodeChildren')?.length
      ) {
        const prevChunks = slotView.getPrevChunks?.() ?? null;
        const nextChunks = editor.read.chunks(root);
        if (prevChunks && nextChunks) {
          const diff = diffChunkedLists(prevChunks, nextChunks);
          if (!diff) {
            skippedReconcile = true;
          } else {
            const oldSpan = diff.prevEnd - diff.start;
            const newSpan = diff.nextEnd - diff.start;
            const p0 = diff.start;
            const isWidgetEl = (n: ElementNode, idx: number): boolean =>
              Boolean(
                options.widgetHooks?.isWidgetElement?.(n, [idx]) ||
                options.widgetHooks?.widgetTypes?.()?.has(n.type)
              );
            if (
              ((oldSpan === 1 && (newSpan === 1 || newSpan === 2)) ||
                (oldSpan === 2 && newSpan === 1)) &&
              !slotView.isPinned?.(p0, 'composition') &&
              editable.children.length === slotView.getMountedCount()
            ) {
              const b0 = slotView.getBlockElement(p0);
              const n0 = editor.read.blockAt(p0, root);
              const t0 = isPlainParaNode(n0);
              const k0 =
                b0?.__edKey ??
                (b0?.__edNode !== undefined
                  ? resolveKey(b0.__edNode)
                  : undefined);
              if (
                b0 &&
                n0 &&
                t0 !== null &&
                isElementNode(n0) &&
                !editor.kit.domElementSpecs.has(n0.type) &&
                k0 !== undefined &&
                k0 === resolveKey(n0) &&
                !b0.hasAttribute('data-editor-decorated-block') &&
                !(b0 as { readonly __edWidgetContent?: HTMLElement | null })
                  .__edWidgetContent &&
                !isWidgetEl(n0, p0) &&
                isPlainParaNode(b0.__edNode) !== null &&
                (b0.childNodes.length === 0 ||
                  (b0.childNodes.length === 1 &&
                    (b0.firstChild?.nodeType === 3 ||
                      (b0.firstChild as Element | null)?.tagName === 'BR')))
              ) {
                const finishPlain = (
                  focusEl: EditorDomElement,
                  structural: boolean
                ) => {
                  setPlainParaText(doc, b0, t0);
                  b0.__edNode = n0;
                  b0.__edBlockIdx = p0;
                  syncSnap(nextChunks);
                  track.node = focusEl.__edTextNode ?? focusEl;
                  track.written = true;
                  if (structural) track.structural = true;
                  skippedReconcile = true;
                };
                if (oldSpan === 1 && newSpan === 1) {
                  finishPlain(b0, false);
                } else if (oldSpan === 1) {
                  const n1 = editor.read.blockAt(p0 + 1, root);
                  const t1 = isPlainParaNode(n1);
                  if (
                    n1 &&
                    t1 !== null &&
                    isElementNode(n1) &&
                    n1.type === n0.type &&
                    !isWidgetEl(n1, p0 + 1)
                  ) {
                    const pEl = b0.cloneNode(false) as EditorDomElement;
                    const k1 = resolveKey(n1);
                    pEl.setAttribute('data-editor-node-key', String(k1));
                    setPlainParaText(doc, pEl, t1);
                    pEl.__edNode = n1;
                    pEl.__edBlockIdx = p0 + 1;
                    pEl.__edKey = k1;
                    b0.after(pEl);
                    finishPlain(pEl, true);
                  }
                } else {
                  const b1 = slotView.getBlockElement(p0 + 1);
                  if (
                    b1 &&
                    b0.nextElementSibling === b1 &&
                    !(b1 as { readonly __edWidgetContent?: HTMLElement | null })
                      .__edWidgetContent &&
                    (slotView.getActiveHoles?.().size ?? 0) === 0
                  ) {
                    b1.remove();
                    finishPlain(b0, true);
                  }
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
      hasPeerViews(editor) &&
      wasViewCaretHolder &&
      commit.docChanged &&
      commit.selectionChanged &&
      !hasExplicitSetSelection &&
      !holdsViewCaret(editor)
    ) {
      const liveSel = editor.read.selection();
      if (
        liveSel &&
        liveSel.kind === 'text' &&
        normalizeTargetRoot('root' in liveSel ? liveSel.root : undefined) ===
          root
      ) {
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
        .__edVirtualHideSuppress &&
      (!hasPeerViews(editor) ||
        holdsViewCaret(editor) ||
        track.written ||
        structureChanged) &&
      syncLiveOrParkedSel(track, preservedTransformedCaret, true) &&
      isLocalUserCommit
    ) {
      inputController.ensureCodeBlockSelectionVisible?.();
    }
    heldViewCaret = holdsViewCaret(editor);
  });

  const syncLiveOrParkedSel = (
    track?: DOMSyncTrack,
    forceReset = false,
    allowUnclaimed = false
  ) => {
    if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
      inputController.syncSelectionToDOM(track, forceReset);
      return true;
    }
    if (isViewFocused(mountedViewEntry)) {
      const parked = resolveParkedViewCaret(editor);
      if (
        parked?.kind === 'text' &&
        (!inputController.isPointerPressed?.() ||
          (allowUnclaimed &&
            track?.written &&
            !track.structural &&
            inputController.captureUnclaimedPress?.() === true))
      ) {
        inputController.syncSelectionToDOM(track, false, parked);
      }
    }
    return false;
  };
  let detachBrowserHandle: (() => void) | null = null;
  const gbh =
    typeof globalThis === 'undefined'
      ? null
      : (globalThis as Record<string, unknown>);
  if (gbh?.__plateBrowserHandleInstalled === true) {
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
        syncLiveOrParkedSel();
      },
      foreignSurfaces,
      hasPendingDOMSelectionImport: () =>
        inputController.hasPendingDOMSelectionImport?.() === true,
      registerTextHostRepair: (fn: (() => void) | null) => {
        repairTextHosts = fn;
      },
      root,
      slotView,
      syncSelectionToDOM: () => syncLiveOrParkedSel(),
    };
    const globalAttach = gbh.__plateAttachBrowserHandle;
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
    const res = patchMountedBlocks(children);
    let { patched } = res;
    if (!res.matched) {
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
      autoForeignDisposers?.forEach((d) => d());
      autoForeignDisposers?.clear();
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
