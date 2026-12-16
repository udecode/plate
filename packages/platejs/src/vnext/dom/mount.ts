import {
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  getEditorReadOnlyState,
  isDocumentSession,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
  setEditorViewState,
  subscribeEditorViewState,
} from '../core';
import { createForeignSurfaceRegistry } from './foreign-surface';
import { attachInputController } from './input';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import { createToroidalSlotView } from './toroidal';
import type {
  DecorationDriver,
  DOMSyncTrack,
  MountedEditorHandle,
  MountEditorOptions,
} from './types';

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
  const { root } = options;
  let activeDecorations = options.decorations;
  const appliedAttrKeys = new Set<string>();

  const applyEditableAttrs = (
    attrs: Readonly<Record<string, string | undefined>> | undefined
  ) => {
    for (const prevKey of appliedAttrKeys) {
      if (!attrs || attrs[prevKey] === undefined) {
        editable.removeAttribute(prevKey);
        appliedAttrKeys.delete(prevKey);
      }
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && !k.toLowerCase().startsWith('on')) {
          editable.setAttribute(k, v);
          appliedAttrKeys.add(k);
        }
      }
    }
  };

  const prevEditorReadOnly = getEditorReadOnlyState(editor);
  let isReadOnlyState =
    options.readOnly !== undefined
      ? Boolean(options.readOnly)
      : Boolean(prevEditorReadOnly ?? editor.read.readOnly());

  editable.setAttribute('contenteditable', isReadOnlyState ? 'false' : 'true');
  editable.setAttribute('role', 'textbox');
  editable.setAttribute('aria-multiline', 'true');
  editable.setAttribute('data-editor-root', root ?? 'main');
  if (options.spellCheck !== undefined) {
    editable.spellcheck = options.spellCheck;
    editable.setAttribute('spellcheck', String(options.spellCheck));
  }
  if (!adopt && options.className) editable.className = options.className;
  if (options.placeholder) {
    editable.setAttribute('data-placeholder', options.placeholder);
  }
  applyEditableAttrs(options.attributes);

  const { domSpec } = options;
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
  const syncWidgetContentReadOnly = (ro: boolean) => {
    const nextVal = ro ? 'false' : 'true';
    for (const el of editable.querySelectorAll(
      '[data-widget-content="true"]'
    )) {
      if (!isOwnedWidgetContent(el)) continue;
      if (el.getAttribute('contenteditable') !== nextVal) {
        el.setAttribute('contenteditable', nextVal);
      }
    }
  };
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  let decorationDriver: DecorationDriver | null = null;
  let decorationDriverLoading = false;

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as unknown as NodeKey);

  const slotView = options.virtualize
    ? createToroidalSlotView(editable, domSpec, options.widgetHooks, {
        isReadOnly: () => isReadOnlyState,
        kit: () => editor.kit,
        schema: editor.kit.schema,
        viewportHeightPx: options.viewportHeightPx,
      })
    : createLinearSlotView(
        editable,
        domSpec,
        options.widgetHooks,
        () => editor.kit.schema,
        () => editor.kit,
        () => isReadOnlyState
      );

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(
      (idx) => editor.read.blockAt(idx, root),
      () => editor.read.blockCount(root)
    );
  }
  slotView.setChildrenProvider?.(() => editor.read.children(root));

  const syncWidgets = () => {
    if (!options.widgetHooks?.onSyncHoles) return;
    const holes = slotView.getActiveHoles?.();
    if (holes) {
      options.widgetHooks.onSyncHoles(holes);
    }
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
    const ranges = activeDecorations(editor);
    decorationDriver.sync(editable, ranges, (pt) =>
      toDOMPoint(slotView, pt, null, (idx) => editor.read.blockAt(idx, root))
    );
  };

  const autoForeignDisposers = new Map<HTMLElement, () => void>();
  const syncForeignSurfaces = () => {
    const hasCustomElements = Boolean(
      domSpec?.element || editor.kit.domElementSpecs.size > 0
    );
    if (
      !hasCustomElements &&
      autoForeignDisposers.size === 0 &&
      foreignSurfaces.entries().length === 0
    ) {
      return;
    }
    for (const [el, dispose] of autoForeignDisposers) {
      if (!el.isConnected || !editable.contains(el)) {
        dispose();
        autoForeignDisposers.delete(el);
      }
    }
    if (!hasCustomElements) return;
    const existingEls = new Set<HTMLElement>(
      foreignSurfaces.entries().map((e) => e.element)
    );
    for (const el of editable.querySelectorAll('[data-foreign-surface]')) {
      const htmlEl = el as HTMLElement;
      if (existingEls.has(htmlEl)) continue;
      const kind = htmlEl.getAttribute('data-foreign-surface');
      const dispose = foreignSurfaces.register({
        element: htmlEl,
        kind:
          kind === 'external-text' ||
          kind === 'nested-editor' ||
          kind === 'foreign-widget'
            ? kind
            : 'foreign-widget',
      });
      autoForeignDisposers.set(htmlEl, dispose);
    }
  };

  const initialChunks = editor.read.chunks(root);
  const initialChildren =
    slotView.isVirtualized && initialChunks ? [] : editor.read.children(root);
  if (!adopt) host.appendChild(editable);
  if (slotView.isVirtualized) {
    slotView.attach?.(
      editable,
      options.scrollContainer ?? (adopt ? editable.parentElement : host)
    );
  }
  if (adopt && !slotView.isVirtualized && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else {
    slotView.mountAll(initialChildren, resolveKey, initialChunks);
  }
  if (!slotView.isVirtualized) {
    slotView.attach?.(
      editable,
      options.scrollContainer ?? (adopt ? editable.parentElement : host)
    );
  }
  syncForeignSurfaces();
  if (isReadOnlyState || adopt) syncWidgetContentReadOnly(isReadOnlyState);
  syncDecorations();

  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    isReadOnlyState === Boolean(options.readOnly)
      ? options
      : { ...options, readOnly: isReadOnlyState }
  );

  const scrollTarget =
    options.scrollContainer ?? (adopt ? editable.parentElement : host);
  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    let resolvedPath: Path | null = null;
    if (Array.isArray(target)) {
      resolvedPath = target as Path;
    } else if (target && typeof target === 'object') {
      resolvedPath = editor.read.nodes.path(target as Descendant, root);
    }
    if (!resolvedPath || resolvedPath.length === 0) return null;
    const blockEl = slotView.getBlockElement(resolvedPath[0]);
    if (!blockEl) return null;
    if (resolvedPath.length === 1) return blockEl;
    const targetNode = editor.read.node(resolvedPath, root);
    const key = targetNode ? editor.read.key(targetNode, root) : null;
    if (key !== null) {
      const keyed = blockEl.querySelector<HTMLElement>(
        `[data-node-key="${String(key)}"]`
      );
      if (keyed) return keyed;
    }
    return blockEl;
  };
  const findPathForDOMNode = (domNode: unknown): Path | null => {
    if (!domNode || typeof domNode !== 'object') return null;
    const el =
      domNode instanceof HTMLElement
        ? domNode
        : (domNode as Node).parentElement;
    if (!el || !editable.contains(el)) return null;
    const count = editor.read.blockCount(root);
    for (let i = 0; i < count; i += 1) {
      const blockEl = slotView.getBlockElement(i);
      if (blockEl && (blockEl === el || blockEl.contains(el))) {
        return [i];
      }
    }
    return null;
  };
  const resolvePointToDOM = (
    point: unknown
  ): { readonly node: Node; readonly offset: number } | null => {
    if (
      !point ||
      typeof point !== 'object' ||
      !('path' in point) ||
      !('offset' in point)
    ) {
      return null;
    }
    const domPt = toDOMPoint(slotView, point as Point, null, (idx) =>
      editor.read.blockAt(idx, root)
    );
    return domPt ? { node: domPt[0], offset: domPt[1] } : null;
  };
  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (
      !range ||
      typeof range !== 'object' ||
      !('anchor' in range) ||
      !('focus' in range)
    ) {
      return null;
    }
    const r = range as { readonly anchor: Point; readonly focus: Point };
    const start = resolvePointToDOM(r.anchor);
    const end = resolvePointToDOM(r.focus);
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
  const domHostPort: DOMHostPortApi = {
    blur: () => {
      editable.blur();
    },
    editable: () => editable,
    findEventRange: (event) => {
      const ev = event as { readonly target?: unknown } | null;
      const p = findPathForDOMNode(ev?.target);
      if (!p) return null;
      const pt: Point = { offset: 0, path: [...p, 0] };
      return { anchor: pt, focus: pt, kind: 'text' as const };
    },
    focus: (focusOpts) => {
      editable.focus(focusOpts);
      return (
        doc.activeElement === editable || editable.contains(doc.activeElement)
      );
    },
    isComposing: () => false,
    isFocused: () =>
      doc.activeElement === editable ||
      Boolean(doc.activeElement && editable.contains(doc.activeElement)),
    isReadOnly: () => isReadOnlyState,
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMPoint: resolvePointToDOM,
    resolveDOMRange: resolveRangeToDOM,
    resolveEventRange: (event) => domHostPort.findEventRange(event),
    resolveNode: (domNode) => {
      const p = findPathForDOMNode(domNode);
      return p ? editor.read.node(p, root) : null;
    },
    resolvePoint: (domNode, offset) => {
      const p = findPathForDOMNode(domNode);
      return p ? { offset, path: [...p, 0] } : null;
    },
    resolveRange: (domRange) => {
      const r = domRange as Range | null;
      if (!r) return null;
      const a = domHostPort.resolvePoint(r.startContainer, r.startOffset);
      const f = domHostPort.resolvePoint(r.endContainer, r.endOffset);
      return a && f ? { anchor: a, focus: f, kind: 'text' as const } : null;
    },
    resolveRangeRect: (range) => {
      const domRange =
        range && typeof (range as Range).getBoundingClientRect === 'function'
          ? (range as Range)
          : resolveRangeToDOM(range);
      return domRange?.getBoundingClientRect?.() ?? null;
    },
    resolveWindow: () => doc.defaultView ?? null,
    reveal: (target) => {
      const el = findDOMNodeForTarget(target) ?? editable;
      el.scrollIntoView?.({ block: 'nearest' });
      return true;
    },
    root: () => host,
    scroll: () => scrollTarget ?? editable,
    scrollIntoView: (target) => {
      domHostPort.reveal(target);
      return () => {};
    },
    select: (target) => {
      if (
        target === null ||
        (typeof target === 'object' && target !== null && 'kind' in target)
      ) {
        editor.tx((t) => {
          t.setSelection(target as Selection | null);
        });
      }
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: (domRange) => domHostPort.resolveRange(domRange),
    toNode: (domNode) => domHostPort.resolveNode(domNode),
    toPath: findPathForDOMNode,
  };
  const session = editor.getSession();
  if (isDocumentSession(session)) {
    session.replacePort(DOMHostPort, domHostPort);
  }
  const onFocus = () => setEditorViewState(editor, { focused: true });
  const onBlur = () => setEditorViewState(editor, { focused: false });
  editable.addEventListener('focus', onFocus);
  editable.addEventListener('blur', onBlur);
  let didSetViewReadOnly = false;
  let syncingViewReadOnly = false;
  if (
    options.readOnly !== undefined &&
    Boolean(options.readOnly) !== Boolean(prevEditorReadOnly)
  ) {
    didSetViewReadOnly = true;
    syncingViewReadOnly = true;
    try {
      setEditorViewState(editor, { readOnly: isReadOnlyState });
    } finally {
      syncingViewReadOnly = false;
    }
  }

  const unsubViewState = subscribeEditorViewState(editor, () => {
    if (destroyed || syncingViewReadOnly) return;
    const nextRo = getEditorReadOnlyState(editor);
    if (nextRo === undefined || nextRo === isReadOnlyState) return;
    isReadOnlyState = nextRo;
    editable.setAttribute('contenteditable', nextRo ? 'false' : 'true');
    syncWidgetContentReadOnly(nextRo);
    inputController.updateReadOnly(nextRo);
  });

  const unsubViewport = slotView.onViewportChange?.(() => {
    syncForeignSurfaces();
    if (isReadOnlyState) syncWidgetContentReadOnly(true);
    syncDecorations();
  });

  const unsubCommit = editor.subscribe((commit) => {
    if (commit.sessionSwapped) {
      inputController.onSessionSwapped();
    }
    // Invalidate any armed native insert on concurrent remote/programmatic commits
    inputController.invalidatePendingNativeInsert();
    const track: DOMSyncTrack = {
      node: inputController.getCachedSelectionAnchor(),
      structural: false,
      written: false,
    };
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
      track.structural === true
    ) {
      syncForeignSurfaces();
      if (isReadOnlyState) syncWidgetContentReadOnly(true);
    }
    if (activeDecorations) {
      syncDecorations();
    }
    if (
      (commit.selectionChanged || structureChanged) &&
      commit.meta.origin !== 'dom:selection'
    ) {
      inputController.syncSelectionToDOM(track);
    }
  });

  if (options.autoFocus) {
    editable.focus();
  }

  let destroyed = false;

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      editable.removeEventListener('focus', onFocus);
      editable.removeEventListener('blur', onBlur);
      const isCurrentMount =
        !isDocumentSession(session) ||
        session.getPort(DOMHostPort) === domHostPort;
      if (isDocumentSession(session)) {
        session.unregisterPort(DOMHostPort, domHostPort);
      }
      if (didSetViewReadOnly && isCurrentMount) {
        setEditorViewState(editor, { readOnly: prevEditorReadOnly });
      }
      inputController.destroy();
      unsubViewState();
      unsubCommit();
      unsubViewport?.();
      decorationDriver?.destroy();
      decorationDriver = null;
      for (const dispose of autoForeignDisposers.values()) {
        dispose();
      }
      autoForeignDisposers.clear();
      slotView.destroy?.();
      if (!adopt) {
        editable.replaceChildren();
        editable.remove();
      }
    },
    dom: editable,
    flush: () => {
      if (destroyed) return;
      slotView.mountAll(
        editor.read.children(root),
        resolveKey,
        editor.read.chunks(root)
      );
      syncForeignSurfaces();
      if (isReadOnlyState) syncWidgetContentReadOnly(true);
      syncDecorations();
      inputController.syncSelectionToDOM();
    },
    focus: (focusOpts) => {
      if (!destroyed) editable.focus(focusOpts);
    },
    foreignSurfaces,
    getActiveHoles: () => slotView.getActiveHoles?.() ?? new Map(),
    getBlockElement: (index) => slotView.getBlockElement(index),
    getMountedCount: () => slotView.getMountedCount(),
    getSelection: () => editor.read.selection(),
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
    scrollTo: (scrollTop) => {
      if (slotView.scrollTo) {
        slotView.scrollTo(scrollTop);
      } else if (options.scrollContainer) {
        options.scrollContainer.scrollTop = scrollTop;
      } else if (editable.parentElement) {
        editable.parentElement.scrollTop = scrollTop;
      }
    },
    syncWidgets,
    updateOptions: (patch) => {
      if (destroyed) return;
      if ('readOnly' in patch) {
        const ro = Boolean(patch.readOnly);
        isReadOnlyState = ro;
        editable.setAttribute('contenteditable', ro ? 'false' : 'true');
        syncWidgetContentReadOnly(ro);
        inputController.updateReadOnly(ro);
        didSetViewReadOnly = true;
        syncingViewReadOnly = true;
        try {
          setEditorViewState(editor, { readOnly: ro });
        } finally {
          syncingViewReadOnly = false;
        }
      }
      if ('className' in patch && !adopt) {
        editable.className = patch.className ?? '';
      }
      if ('placeholder' in patch) {
        if (patch.placeholder) {
          editable.setAttribute('data-placeholder', patch.placeholder);
        } else {
          editable.removeAttribute('data-placeholder');
        }
      }
      if ('spellCheck' in patch) {
        if (patch.spellCheck !== undefined) {
          editable.spellcheck = patch.spellCheck;
          editable.setAttribute('spellcheck', String(patch.spellCheck));
        } else {
          editable.removeAttribute('spellcheck');
        }
      }
      if ('attributes' in patch) {
        applyEditableAttrs(patch.attributes);
      }
      if ('onSemanticClick' in patch) {
        inputController.updateSemanticClick(patch.onSemanticClick);
      }
      if ('decorations' in patch) {
        activeDecorations = patch.decorations;
        syncDecorations();
      }
    },
  };
}
