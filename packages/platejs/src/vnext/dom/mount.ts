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

const ceAttr = (ro: boolean) => (ro ? 'false' : 'true');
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
  const { domSpec, root } = options;
  let activeDecorations = options.decorations;
  const appliedAttrKeys = new Set<string>();

  const setOrRemoveAttr = (name: string, val: string | undefined) => {
    if (val) editable.setAttribute(name, val);
    else editable.removeAttribute(name);
  };

  const applyEditableAttrs = (
    attrs: Readonly<Record<string, string | undefined>> | undefined
  ) => {
    for (const prevKey of appliedAttrKeys) {
      if (!attrs || attrs[prevKey] === undefined) {
        editable.removeAttribute(prevKey);
        appliedAttrKeys.delete(prevKey);
      }
    }
    if (!attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && !k.toLowerCase().startsWith('on')) {
        editable.setAttribute(k, v);
        appliedAttrKeys.add(k);
      }
    }
  };

  const applyVisualPatch = (
    patch: Pick<
      MountEditorOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    isInit: boolean
  ) => {
    if ('className' in patch && !adopt && (!isInit || patch.className)) {
      editable.className = patch.className ?? '';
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
  let isReadOnlyState = Boolean(mountReadOnly || editor.read.readOnly());

  for (const [k, v] of [
    ['contenteditable', ceAttr(isReadOnlyState)],
    ['role', 'textbox'],
    ['aria-multiline', 'true'],
    ['data-editor-root', root ?? 'main'],
  ] as const) {
    editable.setAttribute(k, v);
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
  const syncWidgetContentReadOnly = (ro: boolean) => {
    const nextVal = ceAttr(ro);
    for (const el of editable.querySelectorAll(
      '[data-widget-content="true"]'
    )) {
      if (
        isOwnedWidgetContent(el) &&
        el.getAttribute('contenteditable') !== nextVal
      ) {
        el.setAttribute('contenteditable', nextVal);
      }
    }
  };
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  let decorationDriver: DecorationDriver | null = null;
  let decorationDriverLoading = false;
  let destroyed = false;

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as unknown as NodeKey);
  const blockAt = (idx: number) => editor.read.blockAt(idx, root);
  const resolveDomPoint = (pt: Point) =>
    toDOMPoint(slotView, pt, null, blockAt);

  const slotView = options.virtualize
    ? createToroidalSlotView(editable, domSpec, options.widgetHooks, {
        isReadOnly: () => mountReadOnly === true,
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
    const existingEls = new Set(
      foreignSurfaces.entries().map((e) => e.element)
    );
    for (const el of editable.querySelectorAll('[data-foreign-surface]')) {
      const htmlEl = el as HTMLElement;
      if (existingEls.has(htmlEl)) continue;
      const kind = htmlEl.getAttribute('data-foreign-surface');
      autoForeignDisposers.set(
        htmlEl,
        foreignSurfaces.register({
          element: htmlEl,
          kind:
            kind === 'external-text' || kind === 'nested-editor'
              ? kind
              : 'foreign-widget',
        })
      );
    }
  };

  const syncAfterDom = (forceRo = isReadOnlyState, withDeco = true) => {
    syncForeignSurfaces();
    if (forceRo) syncWidgetContentReadOnly(isReadOnlyState);
    if (withDeco) syncDecorations();
  };

  const initialChunks = editor.read.chunks(root);
  const initialChildren =
    slotView.isVirtualized && initialChunks ? [] : editor.read.children(root);
  if (!adopt) host.appendChild(editable);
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

  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    isReadOnlyState === Boolean(options.readOnly)
      ? options
      : { ...options, readOnly: isReadOnlyState }
  );

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    const resolvedPath = Array.isArray(target)
      ? (target as Path)
      : target && typeof target === 'object'
        ? editor.read.nodes.path(target as Descendant, root)
        : null;
    if (!resolvedPath || resolvedPath.length === 0) return null;
    const blockEl = slotView.getBlockElement(resolvedPath[0]);
    if (!blockEl || resolvedPath.length === 1) return blockEl ?? null;
    const targetNode = editor.read.node(resolvedPath, root);
    const key = targetNode ? editor.read.key(targetNode, root) : null;
    return (
      (key !== null
        ? blockEl.querySelector<HTMLElement>(`[data-node-key="${String(key)}"]`)
        : null) ?? blockEl
    );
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
      if (blockEl && (blockEl === el || blockEl.contains(el))) return [i];
    }
    return null;
  };
  const resolvePointToDOM = (
    point: unknown
  ): { readonly node: Node; readonly offset: number } | null => {
    if (!hasKeys(point, 'path', 'offset')) return null;
    const domPt = resolveDomPoint(point as unknown as Point);
    return domPt ? { node: domPt[0], offset: domPt[1] } : null;
  };
  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (!hasKeys(range, 'anchor', 'focus')) return null;
    const start = resolvePointToDOM(range.anchor);
    const end = resolvePointToDOM(range.focus);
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
  const isFocused = () =>
    doc.activeElement === editable ||
    Boolean(doc.activeElement && editable.contains(doc.activeElement));
  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? editor.read.node(p, root) : null;
  };
  const resolvePoint: DOMHostPortApi['resolvePoint'] = (domNode, offset) => {
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
    const pt = resolvePoint(
      (event as { readonly target?: unknown } | null)?.target,
      0
    );
    return pt ? { anchor: pt, focus: pt, kind: 'text' as const } : null;
  };
  const resolveRange: DOMHostPortApi['resolveRange'] = (domRange) => {
    const r = domRange as Range | null;
    if (!r) return null;
    const a = resolvePoint(r.startContainer, r.startOffset);
    const f = resolvePoint(r.endContainer, r.endOffset);
    return a && f ? { anchor: a, focus: f, kind: 'text' as const } : null;
  };
  const reveal: DOMHostPortApi['reveal'] = (target) => {
    (findDOMNodeForTarget(target) ?? editable).scrollIntoView?.({
      block: 'nearest',
    });
    return true;
  };

  const domHostPort: DOMHostPortApi = {
    blur: () => {
      editable.blur();
    },
    editable: () => editable,
    findEventRange,
    focus: (focusOpts) => {
      editable.focus(focusOpts);
      return isFocused();
    },
    isComposing: () => false,
    isFocused,
    isReadOnly: () => mountReadOnly === true,
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMPoint: resolvePointToDOM,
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
      return domRange?.getBoundingClientRect?.() ?? null;
    },
    resolveWindow: () => doc.defaultView ?? null,
    reveal,
    root: () => host,
    scroll: () => scrollTarget ?? editable,
    scrollIntoView: (target) => {
      reveal(target);
      return () => {};
    },
    select: (target) => {
      if (target === null || (typeof target === 'object' && 'kind' in target)) {
        editor.tx((t) => {
          t.setSelection(target as Selection | null);
        });
      }
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: resolveRange,
    toNode: resolveNode,
    toPath: findPathForDOMNode,
  };

  const bindPort = (s: unknown, attach: boolean) => {
    if (!isDocumentSession(s)) return;
    if (attach) s.replacePort(DOMHostPort, domHostPort);
    else s.unregisterPort(DOMHostPort, domHostPort);
  };
  let boundSession = editor.getSession();
  bindPort(boundSession, true);

  const onFocus = () => setEditorViewState(editor, { focused: true });
  const onBlur = () => setEditorViewState(editor, { focused: false });
  editable.addEventListener('focus', onFocus);
  editable.addEventListener('blur', onBlur);

  const refreshReadOnly = () => {
    const nextRo = Boolean(mountReadOnly || getEditorReadOnlyState(editor));
    if (nextRo === isReadOnlyState) return;
    isReadOnlyState = nextRo;
    editable.setAttribute('contenteditable', ceAttr(nextRo));
    syncWidgetContentReadOnly(nextRo);
    inputController.updateReadOnly(nextRo);
  };

  const unsubViewState = subscribeEditorViewState(editor, () => {
    if (!destroyed) refreshReadOnly();
  });

  const unsubViewport = slotView.onViewportChange?.(() => syncAfterDom());

  const unsubCommit = editor.subscribe((commit) => {
    if (commit.sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
      bindPort(boundSession, true);
      inputController.onSessionSwapped();
    }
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
    if (commit.sessionSwapped || commit.kitChanged || track.structural) {
      syncAfterDom(isReadOnlyState, false);
    }
    if (activeDecorations) syncDecorations();
    if (
      (commit.selectionChanged || structureChanged) &&
      commit.meta.origin !== 'dom:selection'
    ) {
      inputController.syncSelectionToDOM(track);
    }
  });

  if (options.autoFocus) editable.focus();

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      editable.removeEventListener('focus', onFocus);
      editable.removeEventListener('blur', onBlur);
      bindPort(boundSession, false);
      inputController.destroy();
      unsubViewState();
      unsubCommit();
      unsubViewport?.();
      decorationDriver?.destroy();
      decorationDriver = null;
      for (const dispose of autoForeignDisposers.values()) dispose();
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
      syncAfterDom();
      inputController.syncSelectionToDOM();
    },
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
    scrollTo: (scrollTop) => {
      if (slotView.scrollTo) slotView.scrollTo(scrollTop);
      else {
        const scroller = options.scrollContainer ?? editable.parentElement;
        if (scroller) scroller.scrollTop = scrollTop;
      }
    },
    syncWidgets,
    updateOptions: (patch) => {
      if (destroyed) return;
      if (patch.readOnly !== undefined) {
        mountReadOnly = Boolean(patch.readOnly);
        refreshReadOnly();
      }
      applyVisualPatch(patch, false);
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
