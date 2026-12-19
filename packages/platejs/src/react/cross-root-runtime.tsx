import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type Commit,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
} from '../core';
import {
  createCoreEditorView,
  getEditorViewAuthored,
  reviveEditorView,
  setEditorViewComposing,
} from '../core/editor-view';
import { mapSelection } from '../core/step-mapping';
import {
  fromDOMPoint,
  isComposingKeyEvent,
  type MountedEditorHandle,
} from '../dom';
import { writeDataTransferFragment } from '../dom/input';
import {
  readDOMSelectionRange,
  writeDOMSelectionRange,
} from '../dom/selection-writes';
import { EditorContext } from './context';
import {
  acquireVirtualHideSuppress,
  clampSelectionToRoot,
  commitTouchesRoot,
  comparePoints,
  compareProjectedEndpoints,
  type ContentRootSlotOptions,
  findChildRootOwnerInEditor,
  findFirstLeafPath,
  findLastLeafPoint,
  type FocusedContentRootCopyRecord,
  getBlockFirstPoint as sharedGetBlockFirstPoint,
  getBlockLastPoint as sharedGetBlockLastPoint,
  getDocumentSelection,
  getFirstChildRootOfElement,
  getFocusedContentRootCopy,
  getLastFocusedRootEditable,
  getModelOwnedSelectAllRoot,
  getMountedRootEditable,
  getMountedRootView,
  getPreferredMountedRootEditable,
  getRootBoundaryPoint,
  getRootFirstPoint as sharedGetRootFirstPoint,
  getRootLastPoint as sharedGetRootLastPoint,
  getSavedRootSelection,
  getViewSelectionBus,
  isEventOwnedByEditable,
  isOwnFocusedEditable,
  LAST_FOCUSED_EDITABLE_BY_ROOT,
  MOUNTED_ROOT_EDITABLES,
  NESTED_ROOT_VIEW_REFS,
  NESTED_ROOT_VIEWS_CACHE,
  NODE_SELECTION_FOCUS_BY_EDITABLE,
  notifyRootFocusListeners,
  PENDING_HISTORY_FOCUS_RESTORE,
  RESOLVE_EVENT_RANGE_BY_EDITABLE,
  type PlateViewProps,
  type PlateViewRenderersContextValue,
  type ProjectedViewSelection,
  type ProjectedViewSelectionEndpoint,
  type ProjectedViewSelectionOwner,
  readEditableOwnerIdentity,
  readLegacyCaretRangeFromPoint,
  readProjectedViewSelection,
  recordFocusedContentRootCopy,
  recordFocusedRootEditable,
  registerFocusedContentRootCopyHook,
  resolveEditorForRoot,
  resolveLineEdgePointInEditable,
  resolveMultiRootEditor,
  RESTORED_HISTORY_VIEW_SEL_VERSION,
  saveRootSelection,
  setModelOwnedSelectAllRoot,
  setProjectedViewSelectionMarker,
  subscribeProjectedViewSelection,
  unwrapModelEditorForRootFocus,
  writeProjectedViewSelection,
  writeSelectionToMountedEditable,
} from './plate-view-lazy-shared';

registerFocusedContentRootCopyHook(recordFocusedContentRootCopy);

export {
  createCoreEditorView,
  findChildRootOwnerInEditor,
  getEditorViewAuthored,
  reviveEditorView,
  setEditorViewComposing,
};

function getOrCreateNestedRootView(editor: Editor, rootKey: string): Editor {
  let cache = NESTED_ROOT_VIEWS_CACHE.get(editor);
  if (!cache) {
    cache = new Map();
    NESTED_ROOT_VIEWS_CACHE.set(editor, cache);
  }
  let view = cache.get(rootKey);
  if (!view) {
    view = createCoreEditorView(editor, { root: rootKey });
    cache.set(rootKey, view);
  } else {
    reviveEditorView(view);
  }
  return view;
}

function retainNestedRootView(editor: Editor, rootKey: string): () => void {
  let counts = NESTED_ROOT_VIEW_REFS.get(editor);
  if (!counts) {
    counts = new Map();
    NESTED_ROOT_VIEW_REFS.set(editor, counts);
  }
  counts.set(rootKey, (counts.get(rootKey) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const curCounts = NESTED_ROOT_VIEW_REFS.get(editor);
    if (!curCounts) return;
    const next = (curCounts.get(rootKey) ?? 1) - 1;
    if (next > 0) {
      curCounts.set(rootKey, next);
      return;
    }
    curCounts.delete(rootKey);
    const cache = NESTED_ROOT_VIEWS_CACHE.get(editor);
    const view = cache?.get(rootKey);
    cache?.delete(rootKey);
    if (view) {
      try {
        view.destroy();
      } catch {
        // ignore already-destroyed view
      }
    }
  };
}

function collectBlockTextClientRects(blockEl: HTMLElement): DOMRect[] {
  const doc = blockEl.ownerDocument;
  const rects: DOMRect[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const textNode = node as globalThis.Text;
      if (textNode.data.length === 0) return;
      const range = doc.createRange();
      range.selectNodeContents(textNode);
      for (const r of Array.from(range.getClientRects())) {
        if (r.height > 0 || r.width > 0) rects.push(r);
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (
        el.getAttribute('data-editor') === 'true' ||
        el.hasAttribute('data-foreign-surface')
      ) {
        return;
      }
      for (const ch of Array.from(el.childNodes)) walk(ch);
    }
  };
  walk(blockEl);
  return rects;
}

function getCollapsedCaretClientRect(doc: Document): DOMRect | null {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  if (sel.focusNode) {
    try {
      let focusNode: Node = sel.focusNode;
      let { focusOffset } = sel;
      if (focusNode.nodeType === 1) {
        const elNode = focusNode as Element;
        const childCount = elNode.childNodes.length;
        const childIdx =
          focusOffset < childCount ? focusOffset : Math.max(0, childCount - 1);
        const child = elNode.childNodes[childIdx] ?? null;
        if (child) {
          const walker = doc.createTreeWalker(child, NodeFilter.SHOW_TEXT);
          let resolved: globalThis.Text | null =
            child.nodeType === 3
              ? (child as globalThis.Text)
              : (walker.nextNode() as globalThis.Text | null);
          if (focusOffset >= childCount && child.nodeType !== 3) {
            let lastText = resolved;
            let next = walker.nextNode();
            while (next) {
              lastText = next as globalThis.Text;
              next = walker.nextNode();
            }
            resolved = lastText;
          }
          if (resolved) {
            focusNode = resolved;
            focusOffset = focusOffset >= childCount ? resolved.data.length : 0;
          }
        }
      }
      const focusRange = doc.createRange();
      focusRange.setStart(focusNode, focusOffset);
      focusRange.collapse(true);
      const focusRects = focusRange.getClientRects();
      if (
        focusRects.length > 0 &&
        (focusRects[0].height > 0 || focusRects[0].width > 0)
      ) {
        return focusRects[0];
      }
      const focusRect = focusRange.getBoundingClientRect();
      if (focusRect.height > 0 || focusRect.width > 0) {
        return focusRect;
      }
    } catch {
      // fall back to active range
    }
  }
  const range = readDOMSelectionRange(sel);
  if (!range) return null;
  const rects = range.getClientRects();
  if (rects.length > 0) {
    const isForward =
      !sel.isCollapsed &&
      sel.anchorNode === range.startContainer &&
      sel.anchorOffset === range.startOffset;
    const picked = isForward ? rects.item(rects.length - 1) : rects.item(0);
    if (picked && (picked.height > 0 || picked.width > 0)) {
      return picked;
    }
  }
  const rect = range.getBoundingClientRect();
  return rect.height > 0 || rect.width > 0 ? rect : null;
}

function isCaretOnBlockVerticalBoundary(
  blockEl: HTMLElement | null,
  caretRect: DOMRect | null,
  isBottom: boolean
): boolean {
  if (!blockEl || !caretRect) return true;
  const rects = collectBlockTextClientRects(blockEl);
  if (rects.length === 0) return true;
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const r of rects) {
    if (r.top < minTop) minTop = r.top;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
  }
  if (!Number.isFinite(minTop) || !Number.isFinite(maxBottom)) return true;
  return isBottom
    ? caretRect.bottom >= maxBottom - 4
    : caretRect.top <= minTop + 4;
}

function resolvePointAtVisualColumn(
  targetEditable: HTMLElement,
  editor: Editor,
  targetRoot: string | undefined,
  blockIdx: number,
  targetX: number,
  fromBottom: boolean
): Point | null {
  const doc = targetEditable.ownerDocument;
  const blockEl = targetEditable.children[blockIdx] as HTMLElement | undefined;
  const normRoot = targetRoot === 'main' ? undefined : targetRoot;
  const targetEditor = resolveEditorForRoot(editor, normRoot);
  const fallback = (): Point | null => {
    const block = targetEditor.read.blockAt(blockIdx, normRoot);
    if (!block) return null;
    if (fromBottom) {
      return isElementNode(block)
        ? findLastLeafPoint(block.children, [blockIdx])
        : { offset: block.text.length, path: [blockIdx] };
    }
    const p = findFirstLeafPath(
      isElementNode(block) ? block.children : [block],
      [blockIdx]
    );
    return p ? { offset: 0, path: p } : null;
  };
  if (!blockEl) return fallback();
  const rects = collectBlockTextClientRects(blockEl);
  if (rects.length === 0) return fallback();
  let boundaryVal = fromBottom ? -Infinity : Infinity;
  for (const r of rects) {
    boundaryVal = fromBottom
      ? Math.max(boundaryVal, r.bottom)
      : Math.min(boundaryVal, r.top);
  }
  const lineRects = rects.filter((r) =>
    fromBottom
      ? Math.abs(r.bottom - boundaryVal) <= 6
      : Math.abs(r.top - boundaryVal) <= 6
  );
  if (lineRects.length === 0) return fallback();
  let lineLeft = Infinity;
  let lineRight = -Infinity;
  let lineTop = Infinity;
  let lineBottom = -Infinity;
  for (const r of lineRects) {
    if (r.left < lineLeft) lineLeft = r.left;
    if (r.right > lineRight) lineRight = r.right;
    if (r.top < lineTop) lineTop = r.top;
    if (r.bottom > lineBottom) lineBottom = r.bottom;
  }
  const clampedX = Math.max(lineLeft + 1, Math.min(targetX, lineRight - 1));
  const targetY = (lineTop + lineBottom) / 2;
  let domNode: Node | null = null;
  let domOffset = 0;
  const docAny = doc as Document & {
    readonly caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { readonly offset: number; readonly offsetNode: Node } | null;
  };
  const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
  if (caretRangeFromPointFn) {
    const r = caretRangeFromPointFn.call(doc, clampedX, targetY);
    if (r) {
      domNode = r.startContainer;
      domOffset = r.startOffset;
    }
  } else if (typeof docAny.caretPositionFromPoint === 'function') {
    const pos = docAny.caretPositionFromPoint(clampedX, targetY);
    if (pos) {
      domNode = pos.offsetNode;
      domOffset = pos.offset;
    }
  }
  if (domNode && targetEditable.contains(domNode)) {
    const pt = fromDOMPoint(
      targetEditable,
      (idx) => targetEditor.read.blockAt(idx, normRoot),
      domNode,
      domOffset,
      blockIdx
    );
    if (pt && pt.path[0] === blockIdx) {
      return pt;
    }
  }
  return fallback();
}

function dispatchNestedPluginEvent(
  editor: Editor,
  handlerName: string,
  ev: Event
): boolean {
  const plugins = editor.kit?.pluginsOrdered;
  if (!plugins || plugins.length === 0) return false;
  let propagationStopped = false;
  const capturedCurrentTarget = ev.currentTarget;
  const synth = new Proxy(ev, {
    get(target, prop) {
      switch (prop) {
        case 'currentTarget': {
          return target.currentTarget ?? capturedCurrentTarget;
        }
        case 'isDefaultPrevented': {
          return () => target.defaultPrevented;
        }
        case 'isPropagationStopped': {
          return () => propagationStopped;
        }
        case 'nativeEvent': {
          return target;
        }
        case 'persist': {
          return () => {};
        }
        case 'preventDefault': {
          return () => {
            // native-override: forward synthetic event preventDefault call from plugin handler to native event
            target.preventDefault();
          };
        }
        case 'stopPropagation': {
          return () => {
            propagationStopped = true;
            target.stopPropagation();
          };
        }
        default: {
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      }
    },
  });
  const wasDefaultPrevented = ev.defaultPrevented;
  const collectHandlers = (
    map: Readonly<Record<string, unknown>> | undefined,
    out: Array<
      (ctx: {
        readonly api: unknown;
        readonly editor: Editor;
        readonly event: Event;
      }) => unknown
    >,
    seen: Set<unknown>
  ) => {
    const raw = map?.[handlerName];
    if (typeof raw === 'function') {
      if (!seen.has(raw)) {
        seen.add(raw);
        out.push(
          raw as (ctx: {
            readonly api: unknown;
            readonly editor: Editor;
            readonly event: Event;
          }) => unknown
        );
      }
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'function' && !seen.has(item)) {
          seen.add(item);
          out.push(
            item as (ctx: {
              readonly api: unknown;
              readonly editor: Editor;
              readonly event: Event;
            }) => unknown
          );
        }
      }
    }
  };
  for (const entry of plugins) {
    const handlers: Array<
      (ctx: {
        readonly api: unknown;
        readonly editor: Editor;
        readonly event: Event;
      }) => unknown
    > = [];
    const seen = new Set<unknown>();
    collectHandlers(
      (
        entry.options as Readonly<{
          on?: Readonly<Record<string, unknown>>;
        }>
      )?.on,
      handlers,
      seen
    );
    let handleCursor:
      | {
          readonly base?: unknown;
          readonly spec?: {
            readonly on?: Readonly<Record<string, unknown>>;
          };
        }
      | undefined = entry.handle as {
      readonly base?: unknown;
      readonly spec?: { readonly on?: Readonly<Record<string, unknown>> };
    };
    const visitedHandles = new Set<unknown>();
    while (handleCursor && !visitedHandles.has(handleCursor)) {
      visitedHandles.add(handleCursor);
      collectHandlers(handleCursor.spec?.on, handlers, seen);
      handleCursor =
        handleCursor.base && typeof handleCursor.base === 'object'
          ? handleCursor.base
          : undefined;
    }
    if (handlers.length === 0) continue;
    const pluginApi = editor.plugin(entry.handle).api;
    for (const fn of handlers) {
      const res = fn({
        api: pluginApi,
        editor,
        event: synth,
      });
      if (res === true) {
        // native-override: plugin handler returned true to claim event and cancel default browser behavior
        ev.preventDefault();
        if (
          handlerName === 'keyDown' &&
          (ev as KeyboardEvent).key === 'Escape'
        ) {
          ev.stopPropagation();
        }
        return true;
      }
      if (propagationStopped) return true;
      if (!wasDefaultPrevented && ev.defaultPrevented) return true;
    }
  }
  return false;
}

export function NestedContentRootSlot({
  attrs,
  editor,
  inheritedRenderers,
  ownerPath,
  ownerRoot,
  rootKey,
  PlateViewComponent,
  rootOpts,
  slotName,
}: {
  readonly attrs: Record<string, string | undefined>;
  readonly editor: Editor;
  readonly inheritedRenderers: PlateViewRenderersContextValue;
  readonly ownerPath?: Path;
  readonly ownerRoot?: string;
  readonly rootKey: string;
  readonly PlateViewComponent: React.ComponentType<PlateViewProps>;
  readonly rootOpts?: ContentRootSlotOptions;
  readonly slotName: string;
}): React.ReactElement {
  const rootView = useMemo(
    () => getOrCreateNestedRootView(editor, rootKey),
    [editor, rootKey]
  );
  useEffect(() => retainNestedRootView(editor, rootKey), [editor, rootKey]);
  const editableRef = useRef<HTMLDivElement | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const handleMounted = useCallback((h: MountedEditorHandle | null) => {
    if (h) setMountSeq((n) => n + 1);
  }, []);

  useEffect(() => {
    const el = editableRef.current;
    if (!el) return undefined;
    const isOwnedTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return true;
      let cur: HTMLElement | null =
        target instanceof HTMLElement ? target : target.parentElement;
      while (cur && cur !== el) {
        if (
          cur.getAttribute('data-editor') === 'true' ||
          cur.hasAttribute('data-foreign-surface') ||
          cur.tagName === 'INPUT' ||
          cur.tagName === 'TEXTAREA' ||
          cur.tagName === 'SELECT'
        ) {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    };
    const onKeyDownCapture: EventListener = (ev) => {
      if (ev.defaultPrevented || !isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'keyDown', ev);
    };
    const onMouseDownCapture: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'mouseDownCapture', ev);
    };
    const onClick: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'click', ev);
    };
    const onMouseMove: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'mouseMove', ev);
    };
    const onMouseLeave: EventListener = (ev) => {
      if (!isOwnedTarget(ev.target)) return;
      dispatchNestedPluginEvent(rootView, 'mouseLeave', ev);
    };
    el.addEventListener('keydown', onKeyDownCapture, true);
    el.addEventListener('mousedown', onMouseDownCapture, true);
    el.addEventListener('click', onClick);
    el.addEventListener('mousemove', onMouseMove);
    el.addEventListener('mouseleave', onMouseLeave);
    return () => {
      el.removeEventListener('keydown', onKeyDownCapture, true);
      el.removeEventListener('mousedown', onMouseDownCapture, true);
      el.removeEventListener('click', onClick);
      el.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mouseleave', onMouseLeave);
    };
  }, [mountSeq, rootView]);

  const viewEl = React.createElement(
    EditorContext.Provider,
    { value: rootView },
    React.createElement(PlateViewComponent, {
      attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
      autoFocus: rootOpts?.autoFocus,
      className: rootOpts?.className,
      editableRef,
      isNestedContentRoot: true,
      key: `root-${slotName}`,
      nodeSelectionFocus: rootOpts?.nodeSelectionFocus,
      onMounted: handleMounted,
      placeholder: rootOpts?.placeholder,
      readOnly: rootOpts?.readOnly,
      renderElement: inheritedRenderers.renderElement,
      renderLeaf: inheritedRenderers.renderLeaf,
      renderPlaceholder: inheritedRenderers.renderPlaceholder,
      renderText: inheritedRenderers.renderText,
      renderUnknownElement: inheritedRenderers.renderUnknownElement,
      renderVoid: inheritedRenderers.renderVoid,
      root: rootKey,
      tabIndex: rootOpts?.tabIndex,
      viewport: rootOpts?.viewport,
      widgets: inheritedRenderers.widgets,
    })
  );
  return React.createElement(
    'div',
    {
      contentEditable: false,
      'data-editor-content-root-key': rootKey,
      ...(ownerPath
        ? { 'data-editor-content-root-owner-path': ownerPath.join(',') }
        : {}),
      'data-editor-content-root-owner-root': ownerRoot ?? 'main',
      'data-editor-content-root-slot': slotName,
      key: `slot-${slotName}`,
      suppressContentEditableWarning: true,
    },
    viewEl
  );
}

export interface CrossRootControllerContext {
  readonly clearNativeSelectionInEditable: () => void;
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly getSuppressProjectedSelChange: () => boolean;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly normViewRoot: string | undefined;
  readonly root: string | undefined;
  readonly setSuppressProjectedSelChange: (next: boolean) => void;
  readonly viewRootKey: string;
}

export interface CrossRootController {
  readonly cleanup: () => void;
  readonly clearViewSelectionOverlay: () => void;
  readonly handleCrossRootCommit: (
    commit: Commit,
    selNow: ReturnType<Editor['read']['selection']>,
    getSavedEditableSelection: () => Selection | null,
    setSavedEditableSelection: (next: Selection | null) => void
  ) => void;
  readonly syncViewSelectionOverlay: () => void;
}

export function attachCrossRootController(
  ctx: CrossRootControllerContext
): CrossRootController {
  const {
    clearNativeSelectionInEditable,
    editor,
    effectiveReadOnlyRef,
    el,
    getContractDisposed,
    isComposingRef,
    normViewRoot,
    setSuppressProjectedSelChange,
    viewRootKey,
  } = ctx;

  const isEventOwnedByThisEditable = (target: EventTarget | null): boolean =>
    isEventOwnedByEditable(el, target);

  const getRootFirstPoint = (r: string | undefined): Point | null =>
    sharedGetRootFirstPoint(editor, r);
  const getRootLastPoint = (r: string | undefined): Point | null =>
    sharedGetRootLastPoint(editor, r);
  const getBlockFirstPoint = (
    blockIdx: number,
    r: string | undefined
  ): Point | null => sharedGetBlockFirstPoint(editor, blockIdx, r);
  const getBlockLastPoint = (
    blockIdx: number,
    r: string | undefined
  ): Point | null => sharedGetBlockLastPoint(editor, blockIdx, r);

  const trackedViewSelWrappers: HTMLElement[] = [];
  const trackedViewSelStamped: Array<{
    readonly bg: string;
    readonly color: string;
    readonly el: HTMLElement;
  }> = [];
  let savedCaretColor: string | null = null;
  const hideCaretForViewSelection = () => {
    if (savedCaretColor === null) {
      savedCaretColor = el.style.caretColor;
    }
    el.style.caretColor = 'transparent';
  };
  const clearViewSelectionOverlay = () => {
    if (savedCaretColor !== null) {
      el.style.caretColor = savedCaretColor;
      savedCaretColor = null;
    }
    for (const item of trackedViewSelStamped) {
      item.el.removeAttribute('data-editor-view-selection');
      item.el.style.backgroundColor = item.bg;
      item.el.style.color = item.color;
    }
    trackedViewSelStamped.length = 0;
    const parentsToNormalize = new Set<Node>();
    for (const wrap of trackedViewSelWrappers) {
      const parent = wrap.parentNode;
      if (!parent) continue;
      while (wrap.firstChild) {
        wrap.before(wrap.firstChild);
      }
      wrap.remove();
      parentsToNormalize.add(parent);
    }
    trackedViewSelWrappers.length = 0;
    const domSelForNormalize = getDocumentSelection(el.ownerDocument);
    for (const parent of parentsToNormalize) {
      if (!parent.isConnected) continue;
      const selInParent = Boolean(
        domSelForNormalize &&
        ((domSelForNormalize.anchorNode &&
          parent.contains(domSelForNormalize.anchorNode)) ||
          (domSelForNormalize.focusNode &&
            parent.contains(domSelForNormalize.focusNode)))
      );
      if (!selInParent) parent.normalize();
    }
  };

  const paintViewSelectionRange = (startPt: Point, endPt: Point) => {
    if (comparePoints(startPt, endPt) >= 0) return;
    const startBlock = startPt.path[0] ?? 0;
    const endBlock = endPt.path[0] ?? startBlock;
    const doc = el.ownerDocument;
    let linearIdx = 0;
    for (const rawChild of Array.from(el.children)) {
      const child = rawChild as HTMLElement & { __edBlockIdx?: number };
      if (
        child.hasAttribute('data-virtual-spacer') ||
        child.hasAttribute('data-editor-viewport-boundary') ||
        child.style.display === 'none'
      ) {
        continue;
      }
      let blockIdx: number;
      if (typeof child.__edBlockIdx === 'number') {
        blockIdx = child.__edBlockIdx;
      } else if (child.hasAttribute('data-index')) {
        const parsed = Number.parseInt(
          child.getAttribute('data-index') ?? '',
          10
        );
        blockIdx = Number.isInteger(parsed) ? parsed : linearIdx;
      } else {
        const bk =
          child.getAttribute('data-editor-node-key') ??
          child.getAttribute('data-widget-key') ??
          child.getAttribute('data-node-key');
        const bp = bk ? editor.read.nodes.path(bk, normViewRoot) : undefined;
        blockIdx = bp && bp.length > 0 ? bp[0] : linearIdx;
      }
      linearIdx += 1;
      if (blockIdx < startBlock || blockIdx > endBlock) continue;

      const textHosts = Array.from(
        child.querySelectorAll<HTMLElement>('[data-editor-node="text"]')
      ).filter((th) => {
        if (
          th.closest('[data-editor="true"]') !== el ||
          th.closest('[data-foreign-surface]') ||
          th.closest('[data-editor-hidden-slot="true"]')
        ) {
          return false;
        }
        const ceFalse = th.closest('[contenteditable="false"]');
        return !ceFalse || ceFalse === el || !el.contains(ceFalse);
      });
      for (const textHost of textHosts) {
        const directPath = textHost.getAttribute('data-editor-path');
        let leafPath: Path | null = null;
        if (directPath) {
          const parsed = directPath
            .split(',')
            .map((p) => Number.parseInt(p, 10));
          if (parsed.every(Number.isInteger)) leafPath = parsed;
        } else {
          const nk = textHost.getAttribute('data-editor-node-key');
          if (nk) {
            leafPath = editor.read.nodes.path(nk, normViewRoot) ?? null;
          } else if (textHosts.length === 1) {
            leafPath = [blockIdx, 0];
          }
        }
        if (!leafPath) continue;
        const cmpStart = pathCompare(leafPath, startPt.path);
        const cmpEnd = pathCompare(leafPath, endPt.path);
        if (cmpStart < 0 || cmpEnd > 0) continue;
        const leafNode = editor.read.node(leafPath, normViewRoot);
        if (!leafNode || !isTextNode(leafNode) || leafNode.text.length === 0) {
          continue;
        }
        const selStart =
          cmpStart === 0
            ? Math.max(0, Math.min(startPt.offset, leafNode.text.length))
            : 0;
        const selEnd =
          cmpEnd === 0
            ? Math.max(0, Math.min(endPt.offset, leafNode.text.length))
            : leafNode.text.length;
        if (selEnd <= selStart) continue;

        const slices: Array<{
          readonly hi: number;
          readonly lo: number;
          readonly tn: globalThis.Text;
        }> = [];
        const walker = doc.createTreeWalker(textHost, NodeFilter.SHOW_TEXT);
        let pos = 0;
        let cur = walker.nextNode();
        while (cur) {
          const tn = cur as globalThis.Text;
          const parentEl = tn.parentElement;
          if (
            parentEl &&
            !parentEl.closest('[data-editor-zero-width]') &&
            tn.data.length > 0
          ) {
            const len = tn.data.length;
            const nodeStart = pos;
            const nodeEnd = pos + len;
            pos = nodeEnd;
            const lo = Math.max(selStart, nodeStart) - nodeStart;
            const hi = Math.min(selEnd, nodeEnd) - nodeStart;
            if (hi > lo) {
              slices.push({ hi, lo, tn });
            }
          }
          cur = walker.nextNode();
        }

        for (const { hi, lo, tn } of slices) {
          const parentEl = tn.parentElement;
          if (
            lo === 0 &&
            hi === tn.data.length &&
            parentEl &&
            parentEl.tagName === 'SPAN' &&
            parentEl.childNodes.length === 1 &&
            parentEl !== textHost &&
            !parentEl.hasAttribute('data-editor-view-selection')
          ) {
            trackedViewSelStamped.push({
              bg: parentEl.style.backgroundColor,
              color: parentEl.style.color,
              el: parentEl,
            });
            parentEl.setAttribute('data-editor-view-selection', 'true');
            parentEl.style.backgroundColor = 'Highlight';
            parentEl.style.color = 'HighlightText';
            continue;
          }
          if (hi < tn.data.length) {
            tn.splitText(hi);
          }
          const targetTextNode = lo > 0 ? tn.splitText(lo) : tn;
          const wrap = doc.createElement('span');
          wrap.setAttribute('data-editor-view-selection', 'true');
          wrap.setAttribute('data-editor-string', 'true');
          wrap.setAttribute('data-editor-view-sel-wrap', 'true');
          wrap.style.backgroundColor = 'Highlight';
          wrap.style.color = 'HighlightText';
          targetTextNode.parentNode?.insertBefore(wrap, targetTextNode);
          wrap.appendChild(targetTextNode);
          trackedViewSelWrappers.push(wrap);
        }
      }
    }
  };

  const sameViewSelectionOwner = (
    a: ProjectedViewSelectionOwner | undefined,
    b: ProjectedViewSelectionOwner | null | undefined
  ): boolean =>
    Boolean(
      a &&
      b &&
      a.childRoot === b.childRoot &&
      a.ownerRoot === b.ownerRoot &&
      pathEquals(a.ownerPath, b.ownerPath) &&
      (!a.slot || !b.slot || a.slot === b.slot)
    );

  const syncViewSelectionOverlay = () => {
    clearViewSelectionOverlay();
    const vs = readProjectedViewSelection(editor);
    if (vs) {
      setProjectedViewSelectionMarker(editor, vs);
      setModelOwnedSelectAllRoot(editor, null);
    } else if (!getModelOwnedSelectAllRoot(editor)) {
      setProjectedViewSelectionMarker(editor, null);
    }
    if (!vs) {
      const selectAllRoot = getModelOwnedSelectAllRoot(editor);
      if (!selectAllRoot) return;
      if (viewRootKey === selectAllRoot) {
        hideCaretForViewSelection();
        const rStart = getRootFirstPoint(normViewRoot);
        const rEnd = getRootLastPoint(normViewRoot);
        if (rStart && rEnd && comparePoints(rStart, rEnd) < 0) {
          paintViewSelectionRange(rStart, rEnd);
        }
        return;
      }
      if (normViewRoot !== undefined) {
        const myIdentity = findChildRootOwnerInEditor(editor, normViewRoot, el);
        if (myIdentity && myIdentity.ownerRoot === selectAllRoot) {
          hideCaretForViewSelection();
          const rStart = getRootFirstPoint(normViewRoot);
          const rEnd = getRootLastPoint(normViewRoot);
          if (rStart && rEnd && comparePoints(rStart, rEnd) < 0) {
            paintViewSelectionRange(rStart, rEnd);
          }
        }
      }
      return;
    }

    if (vs.viewportBacked) {
      const vsRoot =
        vs.anchor.point.root === 'main' ? undefined : vs.anchor.point.root;
      if (vsRoot !== normViewRoot) return;
      hideCaretForViewSelection();
      const cmp = comparePoints(vs.anchor.point, vs.focus.point);
      if (cmp === 0) return;
      const [startPt, endPt] =
        cmp <= 0
          ? [vs.anchor.point, vs.focus.point]
          : [vs.focus.point, vs.anchor.point];
      paintViewSelectionRange(startPt, endPt);
      return;
    }

    if (compareProjectedEndpoints(vs.anchor, vs.focus) === 0) return;
    hideCaretForViewSelection();

    const outerRootKey =
      vs.anchor.owner?.ownerRoot ??
      vs.focus.owner?.ownerRoot ??
      vs.anchor.point.root ??
      vs.focus.point.root ??
      'main';
    const outerRootNorm = outerRootKey === 'main' ? undefined : outerRootKey;
    const [startEp, endEp] = vs.segments.backward
      ? [vs.focus, vs.anchor]
      : [vs.anchor, vs.focus];

    if (viewRootKey === outerRootKey) {
      const startOwner =
        startEp.owner && startEp.owner.ownerRoot === viewRootKey
          ? startEp.owner
          : null;
      const endOwner =
        endEp.owner && endEp.owner.ownerRoot === viewRootKey
          ? endEp.owner
          : null;
      const startBlockIdx = startOwner
        ? (startOwner.ownerPath[0] ?? 0) + 1
        : (startEp.point.path[0] ?? 0);
      const endBlockIdx = endOwner
        ? (endOwner.ownerPath[0] ?? 0) - 1
        : (endEp.point.path[0] ?? 0);
      const outerStart = startOwner
        ? getBlockFirstPoint(startBlockIdx, outerRootNorm)
        : startEp.point;
      const outerEnd = endOwner
        ? getBlockLastPoint(endBlockIdx, outerRootNorm)
        : endEp.point;
      if (outerStart && outerEnd && comparePoints(outerStart, outerEnd) < 0) {
        paintViewSelectionRange(outerStart, outerEnd);
      }
      return;
    }

    if (normViewRoot === undefined) return;
    const myIdentity = findChildRootOwnerInEditor(editor, normViewRoot, el);
    if (!myIdentity) return;

    const isStartCopy = sameViewSelectionOwner(startEp.owner, myIdentity);
    const isEndCopy = sameViewSelectionOwner(endEp.owner, myIdentity);
    const myBlockIdx = myIdentity.ownerPath[0] ?? -1;
    const startBlockIdx = startEp.owner
      ? (startEp.owner.ownerPath[0] ?? -1)
      : (startEp.point.path[0] ?? -1);
    const endBlockIdx = endEp.owner
      ? (endEp.owner.ownerPath[0] ?? -1)
      : (endEp.point.path[0] ?? -1);

    let childStart: Point | null = null;
    let childEnd: Point | null = null;
    if (isStartCopy && isEndCopy) {
      childStart = startEp.point;
      childEnd = endEp.point;
    } else if (isStartCopy) {
      childStart = startEp.point;
      childEnd = getRootLastPoint(normViewRoot);
    } else if (isEndCopy) {
      childStart = getRootFirstPoint(normViewRoot);
      childEnd = endEp.point;
    } else if (
      myIdentity.ownerRoot === outerRootKey &&
      myBlockIdx > startBlockIdx &&
      myBlockIdx < endBlockIdx
    ) {
      childStart = getRootFirstPoint(normViewRoot);
      childEnd = getRootLastPoint(normViewRoot);
    }
    if (childStart && childEnd && comparePoints(childStart, childEnd) < 0) {
      paintViewSelectionRange(childStart, childEnd);
    }
  };
  const unsubViewSelection = subscribeProjectedViewSelection(
    editor,
    syncViewSelectionOverlay
  );

  const focusAndSelectRoot = (
    targetRootKey: string,
    pt: Point,
    targetOwner?: {
      readonly ownerPath?: Path;
      readonly ownerRoot?: string;
      readonly slot?: string;
    } | null,
    explicitTargetEl?: HTMLElement | null
  ) => {
    const normTargetRoot = targetRootKey === 'main' ? undefined : targetRootKey;
    const targetEl =
      explicitTargetEl ??
      getPreferredMountedRootEditable(editor, targetRootKey, targetOwner);
    const pointWithRoot: Point =
      normTargetRoot !== undefined ? { ...pt, root: normTargetRoot } : pt;
    const nextSel: Selection = {
      anchor: pointWithRoot,
      focus: pointWithRoot,
      kind: 'text',
      ...(normTargetRoot !== undefined ? { root: normTargetRoot } : {}),
    };
    const targetEditor = resolveEditorForRoot(editor, normTargetRoot);
    targetEditor.tx(
      (tx) => {
        tx.setSelection(nextSel);
      },
      { origin: 'input:crossRootMove', save: false }
    );
    if (targetEl) {
      recordFocusedRootEditable(editor, targetRootKey, targetEl);
      targetEl.focus({ preventScroll: true });
      writeSelectionToMountedEditable(
        targetEditor,
        targetRootKey,
        targetEl,
        nextSel
      );
    }
  };

  const isSetStructuredRoot = (
    block: Descendant | null,
    childRootKey: string,
    owner?: {
      readonly ownerPath?: Path;
      readonly ownerRoot?: string;
      readonly slot?: string;
    } | null
  ): boolean => {
    if (!block || !isElementNode(block)) return false;
    const elementsMap = editor.kit?.schema?.elements as
      | Readonly<
          Record<
            string,
            {
              readonly contentRoots?: Readonly<
                Record<
                  string,
                  { readonly structure?: { readonly kind?: string } }
                >
              >;
            }
          >
        >
      | undefined;
    const elDef = elementsMap?.[block.type];
    if (elDef?.contentRoots) {
      const childRootsMap = (
        block as { readonly childRoots?: Readonly<Record<string, unknown>> }
      ).childRoots;
      for (const [slotName, slotSpec] of Object.entries(elDef.contentRoots)) {
        if (
          slotSpec?.structure?.kind === 'set' &&
          (!childRootsMap || childRootsMap[slotName] === childRootKey)
        ) {
          return true;
        }
      }
    }
    const childEl = getMountedRootEditable(editor, childRootKey, owner);
    return childEl?.getAttribute('data-editor-root-structure') === 'set';
  };

  const rootHasFlowContentRoots = (r: string | undefined): boolean => {
    const blocks = resolveEditorForRoot(editor, r).read.children(r);
    for (const blk of blocks) {
      const ck = getFirstChildRootOfElement(blk);
      if (ck && !isSetStructuredRoot(blk, ck)) return true;
    }
    return false;
  };

  const hasFlowContentRootBetween = (
    r: string | undefined,
    blockA: number,
    blockB: number
  ): boolean => {
    const targetEditor = resolveEditorForRoot(editor, r);
    const lo = Math.min(blockA, blockB);
    const hi = Math.max(blockA, blockB);
    for (let bi = lo + 1; bi < hi; bi += 1) {
      const blk = targetEditor.read.blockAt(bi, r);
      const ck = blk ? getFirstChildRootOfElement(blk) : null;
      if (ck && !isSetStructuredRoot(blk, ck)) return true;
    }
    return false;
  };

  const collectRootLeaves = (
    r: string | undefined
  ): Array<{ readonly path: Path; readonly text: string }> => {
    const out: Array<{ readonly path: Path; readonly text: string }> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (isTextNode(n)) {
          out.push({ path: p, text: n.text });
        } else if (isElementNode(n)) {
          walk(n.children, p);
        }
      }
    };
    walk(resolveEditorForRoot(editor, r).read.children(r), []);
    return out;
  };

  const extractRangeTextInRoot = (
    r: string | undefined,
    startPt: Point,
    endPt: Point
  ): string => {
    if (comparePoints(startPt, endPt) >= 0) return '';
    const leaves = collectRootLeaves(r);
    let text = '';
    let lastBlockIdx: number | null = null;
    for (const leaf of leaves) {
      const cmpS = pathCompare(leaf.path, startPt.path);
      const cmpE = pathCompare(leaf.path, endPt.path);
      if (cmpS < 0 || cmpE > 0) continue;
      const bIdx = leaf.path[0] ?? 0;
      if (lastBlockIdx !== null && bIdx !== lastBlockIdx) {
        text += '\n';
      }
      lastBlockIdx = bIdx;
      const s = cmpS === 0 ? startPt.offset : 0;
      const e = cmpE === 0 ? endPt.offset : leaf.text.length;
      text += leaf.text.slice(s, e);
    }
    return text;
  };

  const extractCrossRootViewSelectionText = (
    vs: ProjectedViewSelection
  ): string => {
    const outerRootKey =
      vs.anchor.owner?.ownerRoot ??
      vs.focus.owner?.ownerRoot ??
      vs.anchor.point.root ??
      vs.focus.point.root ??
      'main';
    const outerRootNorm = outerRootKey === 'main' ? undefined : outerRootKey;
    const [startEp, endEp] = vs.segments.backward
      ? [vs.focus, vs.anchor]
      : [vs.anchor, vs.focus];
    const parts: string[] = [];
    const startOuterIdx = startEp.owner
      ? (startEp.owner.ownerPath[0] ?? 0)
      : (startEp.point.path[0] ?? 0);
    const endOuterIdx = endEp.owner
      ? (endEp.owner.ownerPath[0] ?? 0)
      : (endEp.point.path[0] ?? 0);
    const outerEditor = resolveEditorForRoot(editor, outerRootNorm);
    for (let bIdx = startOuterIdx; bIdx <= endOuterIdx; bIdx += 1) {
      const blk = outerEditor.read.blockAt(bIdx, outerRootNorm);
      if (!blk) continue;
      const childRootKey = getFirstChildRootOfElement(blk);
      if (childRootKey && !isSetStructuredRoot(blk, childRootKey)) {
        const cStart =
          startEp.owner && (startEp.owner.ownerPath[0] ?? -1) === bIdx
            ? startEp.point
            : getRootFirstPoint(childRootKey);
        const cEnd =
          endEp.owner && (endEp.owner.ownerPath[0] ?? -1) === bIdx
            ? endEp.point
            : getRootLastPoint(childRootKey);
        if (cStart && cEnd && comparePoints(cStart, cEnd) < 0) {
          const t = extractRangeTextInRoot(childRootKey, cStart, cEnd);
          if (t.length > 0) parts.push(t);
        }
      } else {
        const bStart =
          !startEp.owner && bIdx === startOuterIdx
            ? startEp.point
            : getBlockFirstPoint(bIdx, outerRootNorm);
        const bEnd =
          !endEp.owner && bIdx === endOuterIdx
            ? endEp.point
            : getBlockLastPoint(bIdx, outerRootNorm);
        if (bStart && bEnd && comparePoints(bStart, bEnd) < 0) {
          const t = extractRangeTextInRoot(outerRootNorm, bStart, bEnd);
          if (t.length > 0) parts.push(t);
        }
      }
    }
    return parts.join('\n');
  };

  const replaceCrossRootViewSelection = (
    curVs: ProjectedViewSelection,
    insertStr: string,
    txMeta?: Parameters<Editor['tx']>[1]
  ): boolean => {
    if (curVs.viewportBacked) return false;
    const outerRootKey =
      curVs.anchor.owner?.ownerRoot ??
      curVs.focus.owner?.ownerRoot ??
      curVs.anchor.point.root ??
      curVs.focus.point.root ??
      'main';
    const outerRootNorm = outerRootKey === 'main' ? undefined : outerRootKey;
    const [startEp, endEp] = curVs.segments.backward
      ? [curVs.focus, curVs.anchor]
      : [curVs.anchor, curVs.focus];

    let targetFocusRootKey = outerRootKey;
    let targetFocusOwner: ProjectedViewSelectionOwner | null = null;
    const txEditor = resolveMultiRootEditor(editor);
    const historyModel = unwrapModelEditorForRootFocus(editor);
    const historyPort = historyModel.getPort(HistoryReplayPort);
    if (typeof historyPort?.recordEffect === 'function') {
      const savedVs = curVs;
      historyPort.recordEffect(
        'crossRootViewSelection',
        () => {
          RESTORED_HISTORY_VIEW_SEL_VERSION.set(
            historyModel,
            historyModel.read.version()
          );
          writeProjectedViewSelection(editor, savedVs);
          clearNativeSelectionInEditable();
          syncViewSelectionOverlay();
        },
        () => {
          writeProjectedViewSelection(editor, null);
          syncViewSelectionOverlay();
        }
      );
    }

    txEditor.tx(
      (tx) => {
        if (!startEp.owner && endEp.owner) {
          const ownerBlockIdx = endEp.owner.ownerPath[0] ?? 0;
          const prevEnd = tx.points.end(
            [Math.max(0, ownerBlockIdx - 1)],
            outerRootNorm
          );
          if (prevEnd && comparePoints(startEp.point, prevEnd) < 0) {
            tx.text.delete({
              at: { anchor: startEp.point, focus: prevEnd },
              root: outerRootNorm,
            });
          }
          const childRootKey = endEp.owner.childRoot;
          const childStart = tx.points.start([], childRootKey);
          if (childStart && comparePoints(childStart, endEp.point) < 0) {
            tx.text.delete({
              at: { anchor: childStart, focus: endEp.point },
              root: childRootKey,
            });
          }
          if (insertStr.length > 0) {
            tx.insertText(
              startEp.point.path,
              startEp.point.offset,
              insertStr,
              outerRootNorm
            );
          }
          const caretAfter: Point = {
            offset: startEp.point.offset + insertStr.length,
            path: startEp.point.path,
          };
          tx.setSelection({
            anchor: caretAfter,
            focus: caretAfter,
            kind: 'text',
            ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
          });
          targetFocusRootKey = outerRootKey;
          targetFocusOwner = null;
          return;
        }

        if (startEp.owner && !endEp.owner) {
          const ownerBlockIdx = startEp.owner.ownerPath[0] ?? 0;
          const childRootKey = startEp.owner.childRoot;
          const childEnd = tx.points.end([], childRootKey);
          if (childEnd && comparePoints(startEp.point, childEnd) < 0) {
            tx.text.delete({
              at: { anchor: startEp.point, focus: childEnd },
              root: childRootKey,
            });
          }
          const nextStart = tx.points.start([ownerBlockIdx + 1], outerRootNorm);
          if (nextStart && comparePoints(nextStart, endEp.point) < 0) {
            tx.text.delete({
              at: { anchor: nextStart, focus: endEp.point },
              root: outerRootNorm,
            });
          }
          if (insertStr.length > 0) {
            tx.insertText(
              startEp.point.path,
              startEp.point.offset,
              insertStr,
              childRootKey
            );
          }
          const caretAfter: Point = {
            offset: startEp.point.offset + insertStr.length,
            path: startEp.point.path,
            root: childRootKey,
          };
          tx.setSelection({
            anchor: caretAfter,
            focus: caretAfter,
            kind: 'text',
            root: childRootKey,
          });
          targetFocusRootKey = childRootKey;
          targetFocusOwner = startEp.owner;
          return;
        }

        if (!startEp.owner && !endEp.owner) {
          const sIdx = startEp.point.path[0] ?? 0;
          const eIdx = endEp.point.path[0] ?? 0;
          if (
            comparePoints(startEp.point, endEp.point) < 0 &&
            hasFlowContentRootBetween(outerRootNorm, sIdx, eIdx)
          ) {
            const rangesToDelete: Array<{
              readonly anchor: Point;
              readonly focus: Point;
            }> = [];
            let segStart: Point | null = null;
            for (let bi = sIdx; bi <= eIdx; bi += 1) {
              const blk = tx.children(outerRootNorm)[bi] ?? null;
              const ck = blk ? getFirstChildRootOfElement(blk) : null;
              const isSynced = Boolean(ck && !isSetStructuredRoot(blk, ck));
              if (isSynced) {
                if (segStart) {
                  const prevEnd = tx.points.end([bi - 1], outerRootNorm);
                  if (prevEnd && comparePoints(segStart, prevEnd) < 0) {
                    rangesToDelete.push({
                      anchor: segStart,
                      focus: prevEnd,
                    });
                  }
                  segStart = null;
                }
              } else if (!segStart) {
                segStart =
                  bi === sIdx
                    ? startEp.point
                    : (tx.points.start([bi], outerRootNorm) ?? null);
              }
            }
            if (segStart && comparePoints(segStart, endEp.point) < 0) {
              rangesToDelete.push({
                anchor: segStart,
                focus: endEp.point,
              });
            }
            for (let i = rangesToDelete.length - 1; i >= 0; i -= 1) {
              tx.text.delete({
                at: rangesToDelete[i],
                root: outerRootNorm,
              });
            }
          } else if (comparePoints(startEp.point, endEp.point) < 0) {
            tx.text.delete({
              at: { anchor: startEp.point, focus: endEp.point },
              root: outerRootNorm,
            });
          }
          if (insertStr.length > 0) {
            tx.insertText(
              startEp.point.path,
              startEp.point.offset,
              insertStr,
              outerRootNorm
            );
          }
          const caretAfter: Point = {
            offset: startEp.point.offset + insertStr.length,
            path: startEp.point.path,
          };
          tx.setSelection({
            anchor: caretAfter,
            focus: caretAfter,
            kind: 'text',
            ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
          });
          targetFocusRootKey = outerRootKey;
          targetFocusOwner = null;
          return;
        }

        if (startEp.owner && endEp.owner) {
          if (sameViewSelectionOwner(startEp.owner, endEp.owner)) {
            const cRoot = startEp.owner.childRoot;
            if (comparePoints(startEp.point, endEp.point) < 0) {
              tx.text.delete({
                at: { anchor: startEp.point, focus: endEp.point },
                root: cRoot,
              });
            }
            if (insertStr.length > 0) {
              tx.insertText(
                startEp.point.path,
                startEp.point.offset,
                insertStr,
                cRoot
              );
            }
            const caretAfter: Point = {
              offset: startEp.point.offset + insertStr.length,
              path: startEp.point.path,
              root: cRoot,
            };
            tx.setSelection({
              anchor: caretAfter,
              focus: caretAfter,
              kind: 'text',
              root: cRoot,
            });
            targetFocusRootKey = cRoot;
            targetFocusOwner = startEp.owner;
            return;
          }
          const startChildRoot = startEp.owner.childRoot;
          const endChildRoot = endEp.owner.childRoot;
          const startChildEnd = tx.points.end([], startChildRoot);
          if (
            startChildEnd &&
            comparePoints(startEp.point, startChildEnd) < 0
          ) {
            tx.text.delete({
              at: { anchor: startEp.point, focus: startChildEnd },
              root: startChildRoot,
            });
          }
          const endChildStart = tx.points.start([], endChildRoot);
          if (endChildStart && comparePoints(endChildStart, endEp.point) < 0) {
            tx.text.delete({
              at: { anchor: endChildStart, focus: endEp.point },
              root: endChildRoot,
            });
          }
          if (insertStr.length > 0) {
            tx.insertText(
              startEp.point.path,
              startEp.point.offset,
              insertStr,
              startChildRoot
            );
          }
          const caretAfter: Point = {
            offset: startEp.point.offset + insertStr.length,
            path: startEp.point.path,
            root: startChildRoot,
          };
          tx.setSelection({
            anchor: caretAfter,
            focus: caretAfter,
            kind: 'text',
            root: startChildRoot,
          });
          targetFocusRootKey = startChildRoot;
          targetFocusOwner = startEp.owner;
        }
      },
      txMeta ?? { origin: 'input:crossRootReplace' }
    );
    writeProjectedViewSelection(editor, null);
    const focusEl = getMountedRootEditable(
      editor,
      targetFocusRootKey,
      targetFocusOwner
    );
    if (focusEl) {
      if (focusEl.ownerDocument.activeElement !== focusEl) {
        focusEl.focus({ preventScroll: true });
      }
      const latestSel = txEditor.read.selection();
      if (latestSel) {
        writeSelectionToMountedEditable(
          txEditor,
          targetFocusRootKey,
          focusEl,
          latestSel
        );
      }
    }
    return true;
  };

  const stepProjectedEndpoint = (
    curEp: ProjectedViewSelectionEndpoint,
    outerRootKey: string,
    key: 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp',
    preferredX?: number
  ): ProjectedViewSelectionEndpoint | null => {
    const outerRootNorm = outerRootKey === 'main' ? undefined : outerRootKey;
    const outerEditor = resolveEditorForRoot(editor, outerRootNorm);
    const enterBlockFromTop = (
      bIdx: number,
      preferredOffset: number
    ): ProjectedViewSelectionEndpoint | null => {
      const blk = outerEditor.read.blockAt(bIdx, outerRootNorm);
      if (!blk) return null;
      const childRootKey = getFirstChildRootOfElement(blk);
      if (childRootKey && !isSetStructuredRoot(blk, childRootKey)) {
        const childEditor = resolveEditorForRoot(editor, childRootKey);
        const owner: ProjectedViewSelectionOwner = {
          childRoot: childRootKey,
          ownerPath: [bIdx],
          ownerRoot: outerRootKey,
        };
        if (preferredX !== undefined && key === 'ArrowDown') {
          const childEl = getMountedRootEditable(editor, childRootKey, owner);
          const visualPt = childEl
            ? resolvePointAtVisualColumn(
                childEl,
                childEditor,
                childRootKey,
                0,
                preferredX,
                false
              )
            : null;
          if (visualPt) {
            return {
              owner,
              point: { ...visualPt, root: childRootKey },
            };
          }
        }
        const firstPt = getBlockFirstPoint(0, childRootKey);
        if (!firstPt) return null;
        const leaf = childEditor.read.node(firstPt.path, childRootKey);
        const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
        const off = Math.max(0, Math.min(preferredOffset, maxOff));
        return {
          owner,
          point: { offset: off, path: firstPt.path, root: childRootKey },
        };
      }
      if (preferredX !== undefined && key === 'ArrowDown') {
        const outerEl = getMountedRootEditable(editor, outerRootKey);
        const visualPt = outerEl
          ? resolvePointAtVisualColumn(
              outerEl,
              outerEditor,
              outerRootKey,
              bIdx,
              preferredX,
              false
            )
          : null;
        if (visualPt) {
          return {
            point:
              outerRootNorm !== undefined
                ? { ...visualPt, root: outerRootNorm }
                : visualPt,
          };
        }
      }
      const firstPt = getBlockFirstPoint(bIdx, outerRootNorm);
      if (!firstPt) return null;
      const leaf = outerEditor.read.node(firstPt.path, outerRootNorm);
      const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
      const off = Math.max(0, Math.min(preferredOffset, maxOff));
      return {
        point: {
          offset: off,
          path: firstPt.path,
          ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
        },
      };
    };

    const enterBlockFromBottom = (
      bIdx: number,
      preferredOffset: number | null
    ): ProjectedViewSelectionEndpoint | null => {
      const blk = outerEditor.read.blockAt(bIdx, outerRootNorm);
      if (!blk) return null;
      const childRootKey = getFirstChildRootOfElement(blk);
      if (childRootKey && !isSetStructuredRoot(blk, childRootKey)) {
        const childEditor = resolveEditorForRoot(editor, childRootKey);
        const childBlocks = childEditor.read.children(childRootKey);
        const lastIdx = childBlocks.length - 1;
        const owner: ProjectedViewSelectionOwner = {
          childRoot: childRootKey,
          ownerPath: [bIdx],
          ownerRoot: outerRootKey,
        };
        if (preferredX !== undefined && key === 'ArrowUp') {
          const childEl = getMountedRootEditable(editor, childRootKey, owner);
          const visualPt = childEl
            ? resolvePointAtVisualColumn(
                childEl,
                childEditor,
                childRootKey,
                lastIdx,
                preferredX,
                true
              )
            : null;
          if (visualPt) {
            return {
              owner,
              point: { ...visualPt, root: childRootKey },
            };
          }
        }
        const lastPt =
          preferredOffset === null
            ? getBlockLastPoint(lastIdx, childRootKey)
            : getBlockFirstPoint(lastIdx, childRootKey);
        if (!lastPt) return null;
        const leaf = childEditor.read.node(lastPt.path, childRootKey);
        const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
        const off =
          preferredOffset === null
            ? maxOff
            : Math.max(0, Math.min(preferredOffset, maxOff));
        return {
          owner,
          point: { offset: off, path: lastPt.path, root: childRootKey },
        };
      }
      if (preferredX !== undefined && key === 'ArrowUp') {
        const outerEl = getMountedRootEditable(editor, outerRootKey);
        const visualPt = outerEl
          ? resolvePointAtVisualColumn(
              outerEl,
              outerEditor,
              outerRootKey,
              bIdx,
              preferredX,
              true
            )
          : null;
        if (visualPt) {
          return {
            point:
              outerRootNorm !== undefined
                ? { ...visualPt, root: outerRootNorm }
                : visualPt,
          };
        }
      }
      const pt =
        preferredOffset === null
          ? getBlockLastPoint(bIdx, outerRootNorm)
          : getBlockFirstPoint(bIdx, outerRootNorm);
      if (!pt) return null;
      const leaf = outerEditor.read.node(pt.path, outerRootNorm);
      const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
      const off =
        preferredOffset === null
          ? maxOff
          : Math.max(0, Math.min(preferredOffset, maxOff));
      return {
        point: {
          offset: off,
          path: pt.path,
          ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
        },
      };
    };

    if (curEp.owner) {
      const childRootKey = curEp.owner.childRoot;
      const childEditor = resolveEditorForRoot(editor, childRootKey);
      const childChildren = childEditor.read.children(childRootKey);
      const curBlockIdx = curEp.point.path[0] ?? 0;
      if (key === 'ArrowDown') {
        if (curBlockIdx + 1 < childChildren.length) {
          if (preferredX !== undefined) {
            const childEl = getMountedRootEditable(
              editor,
              childRootKey,
              curEp.owner
            );
            const visualPt = childEl
              ? resolvePointAtVisualColumn(
                  childEl,
                  childEditor,
                  childRootKey,
                  curBlockIdx + 1,
                  preferredX,
                  false
                )
              : null;
            if (visualPt) {
              return {
                owner: curEp.owner,
                point: { ...visualPt, root: childRootKey },
              };
            }
          }
          const nextFirst = getBlockFirstPoint(curBlockIdx + 1, childRootKey);
          if (!nextFirst) return null;
          const leaf = childEditor.read.node(nextFirst.path, childRootKey);
          const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
          return {
            owner: curEp.owner,
            point: {
              offset: Math.min(curEp.point.offset, maxOff),
              path: nextFirst.path,
              root: childRootKey,
            },
          };
        }
        return enterBlockFromTop(
          (curEp.owner.ownerPath[0] ?? 0) + 1,
          curEp.point.offset
        );
      }
      if (key === 'ArrowUp') {
        if (curBlockIdx - 1 >= 0) {
          if (preferredX !== undefined) {
            const childEl = getMountedRootEditable(
              editor,
              childRootKey,
              curEp.owner
            );
            const visualPt = childEl
              ? resolvePointAtVisualColumn(
                  childEl,
                  childEditor,
                  childRootKey,
                  curBlockIdx - 1,
                  preferredX,
                  true
                )
              : null;
            if (visualPt) {
              return {
                owner: curEp.owner,
                point: { ...visualPt, root: childRootKey },
              };
            }
          }
          const prevFirst = getBlockFirstPoint(curBlockIdx - 1, childRootKey);
          if (!prevFirst) return null;
          const leaf = childEditor.read.node(prevFirst.path, childRootKey);
          const maxOff = leaf && isTextNode(leaf) ? leaf.text.length : 0;
          return {
            owner: curEp.owner,
            point: {
              offset: Math.min(curEp.point.offset, maxOff),
              path: prevFirst.path,
              root: childRootKey,
            },
          };
        }
        return enterBlockFromBottom(
          (curEp.owner.ownerPath[0] ?? 0) - 1,
          curEp.point.offset
        );
      }
      const leaves = collectRootLeaves(childRootKey);
      const leafIdx = leaves.findIndex((l) =>
        pathEquals(l.path, curEp.point.path)
      );
      if (leafIdx === -1) return null;
      if (key === 'ArrowRight') {
        if (curEp.point.offset < leaves[leafIdx].text.length) {
          return {
            owner: curEp.owner,
            point: {
              offset: curEp.point.offset + 1,
              path: curEp.point.path,
              root: childRootKey,
            },
          };
        }
        if (leafIdx + 1 < leaves.length) {
          return {
            owner: curEp.owner,
            point: {
              offset: 0,
              path: leaves[leafIdx + 1].path,
              root: childRootKey,
            },
          };
        }
        return enterBlockFromTop((curEp.owner.ownerPath[0] ?? 0) + 1, 0);
      }
      if (key === 'ArrowLeft') {
        if (curEp.point.offset > 0) {
          return {
            owner: curEp.owner,
            point: {
              offset: curEp.point.offset - 1,
              path: curEp.point.path,
              root: childRootKey,
            },
          };
        }
        if (leafIdx - 1 >= 0) {
          return {
            owner: curEp.owner,
            point: {
              offset: leaves[leafIdx - 1].text.length,
              path: leaves[leafIdx - 1].path,
              root: childRootKey,
            },
          };
        }
        return enterBlockFromBottom((curEp.owner.ownerPath[0] ?? 0) - 1, null);
      }
      return null;
    }

    const curBlockIdx = curEp.point.path[0] ?? 0;
    if (key === 'ArrowDown') {
      return enterBlockFromTop(curBlockIdx + 1, curEp.point.offset);
    }
    if (key === 'ArrowUp') {
      return enterBlockFromBottom(curBlockIdx - 1, curEp.point.offset);
    }
    const curLeafNode = outerEditor.read.node(curEp.point.path, outerRootNorm);
    const curLeafLen =
      curLeafNode && isTextNode(curLeafNode) ? curLeafNode.text.length : 0;
    if (key === 'ArrowRight') {
      if (curEp.point.offset < curLeafLen) {
        return {
          point: {
            offset: curEp.point.offset + 1,
            path: curEp.point.path,
            ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
          },
        };
      }
      return enterBlockFromTop(curBlockIdx + 1, 0);
    }
    if (key === 'ArrowLeft') {
      if (curEp.point.offset > 0) {
        return {
          point: {
            offset: curEp.point.offset - 1,
            path: curEp.point.path,
            ...(outerRootNorm !== undefined ? { root: outerRootNorm } : {}),
          },
        };
      }
      return enterBlockFromBottom(curBlockIdx - 1, null);
    }
    return null;
  };

  const computeWordOffsetInText = (
    text: string,
    offset: number,
    dir: 'backward' | 'forward'
  ): number => {
    if (dir === 'forward') {
      const rest = text.slice(offset);
      const m = /^\s*\w+/u.exec(rest) ?? /^\s*\S+/u.exec(rest);
      return m ? offset + m[0].length : text.length;
    }
    const before = text.slice(0, offset);
    const m = /\w+\s*$/u.exec(before) ?? /\S+\s*$/u.exec(before);
    return m ? Math.max(0, offset - m[0].length) : 0;
  };

  const stepProjectedEndpointWord = (
    curEp: ProjectedViewSelectionEndpoint,
    outerRootKey: string,
    key: 'ArrowLeft' | 'ArrowRight'
  ): ProjectedViewSelectionEndpoint | null => {
    const outerRootNorm = outerRootKey === 'main' ? undefined : outerRootKey;
    const curRoot = curEp.owner ? curEp.owner.childRoot : outerRootNorm;
    const leafNode = resolveEditorForRoot(editor, curRoot).read.node(
      curEp.point.path,
      curRoot
    );
    const leafText = leafNode && isTextNode(leafNode) ? leafNode.text : '';
    if (key === 'ArrowRight') {
      if (curEp.point.offset < leafText.length) {
        const nextOff = computeWordOffsetInText(
          leafText,
          curEp.point.offset,
          'forward'
        );
        return {
          ...(curEp.owner ? { owner: curEp.owner } : {}),
          point: {
            offset: nextOff,
            path: curEp.point.path,
            ...(curEp.owner
              ? { root: curEp.owner.childRoot }
              : outerRootNorm !== undefined
                ? { root: outerRootNorm }
                : {}),
          },
        };
      }
      const entered = stepProjectedEndpoint(curEp, outerRootKey, 'ArrowRight');
      if (!entered) return null;
      const nextRoot = entered.owner ? entered.owner.childRoot : outerRootNorm;
      const nextLeaf = resolveEditorForRoot(editor, nextRoot).read.node(
        entered.point.path,
        nextRoot
      );
      const nextText = nextLeaf && isTextNode(nextLeaf) ? nextLeaf.text : '';
      const wordEnd = computeWordOffsetInText(nextText, 0, 'forward');
      return {
        ...(entered.owner ? { owner: entered.owner } : {}),
        point: {
          ...entered.point,
          offset: wordEnd,
        },
      };
    }
    if (curEp.point.offset > 0) {
      const prevOff = computeWordOffsetInText(
        leafText,
        curEp.point.offset,
        'backward'
      );
      return {
        ...(curEp.owner ? { owner: curEp.owner } : {}),
        point: {
          offset: prevOff,
          path: curEp.point.path,
          ...(curEp.owner
            ? { root: curEp.owner.childRoot }
            : outerRootNorm !== undefined
              ? { root: outerRootNorm }
              : {}),
        },
      };
    }
    const entered = stepProjectedEndpoint(curEp, outerRootKey, 'ArrowLeft');
    if (!entered) return null;
    const prevRoot = entered.owner ? entered.owner.childRoot : outerRootNorm;
    const prevLeaf = resolveEditorForRoot(editor, prevRoot).read.node(
      entered.point.path,
      prevRoot
    );
    const prevText = prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text : '';
    const wordStart = computeWordOffsetInText(
      prevText,
      prevText.length,
      'backward'
    );
    return {
      ...(entered.owner ? { owner: entered.owner } : {}),
      point: {
        ...entered.point,
        offset: wordStart,
      },
    };
  };

  const getModelOwnedSelectAllViewSelection =
    (): ProjectedViewSelection | null => {
      const selectAllRoot = getModelOwnedSelectAllRoot(editor);
      if (!selectAllRoot || selectAllRoot !== viewRootKey) return null;
      const firstPt = getRootFirstPoint(normViewRoot);
      const lastPt = getRootLastPoint(normViewRoot);
      if (!firstPt || !lastPt) return null;
      return {
        anchor: {
          point:
            normViewRoot !== undefined
              ? { ...firstPt, root: normViewRoot }
              : firstPt,
        },
        focus: {
          point:
            normViewRoot !== undefined
              ? { ...lastPt, root: normViewRoot }
              : lastPt,
        },
        segments: { backward: false },
      };
    };

  const onCrossRootCopy = (rawEv: Event) => {
    if (rawEv.defaultPrevented || !isEventOwnedByThisEditable(rawEv.target)) {
      return;
    }
    const curVs = readProjectedViewSelection(editor);
    const selectAllVs =
      !curVs || curVs.viewportBacked
        ? getModelOwnedSelectAllViewSelection()
        : null;
    const activeVs = curVs && !curVs.viewportBacked ? curVs : selectAllVs;
    if (!activeVs) return;
    const ev = rawEv as ClipboardEvent;
    // native-override: cross-root projected view selection spans separate roots with no native range
    ev.preventDefault();
    const dt = ev.clipboardData;
    if (dt) {
      if (selectAllVs) {
        const domClip = (
          editor as unknown as {
            readonly api?: {
              readonly dom?: {
                readonly clipboard?: {
                  readonly writeSelection?: (
                    dataTransfer?: Pick<DataTransfer, 'setData'>
                  ) => unknown;
                };
              };
            };
          }
        ).api?.dom?.clipboard;
        if (typeof domClip?.writeSelection === 'function') {
          domClip.writeSelection(dt);
        } else {
          dt.setData('text/plain', extractCrossRootViewSelectionText(activeVs));
        }
      } else {
        const text = extractCrossRootViewSelectionText(activeVs);
        const lines = text.split('\n');
        const content: ElementNode[] = lines.map((line) => ({
          children: [{ text: line }],
          type: 'paragraph',
        }));
        writeDataTransferFragment(editor, dt, {
          content,
          toJSON: () => ({
            content,
            openEnd: 1,
            openStart: 1,
          }),
        });
        dt.setData('text/plain', text);
      }
    }
    queueMicrotask(() => {
      if (getContractDisposed()) return;
      if (
        readProjectedViewSelection(editor) ||
        getModelOwnedSelectAllRoot(editor)
      ) {
        clearNativeSelectionInEditable();
      }
    });
  };

  const onCrossRootCut = (rawEv: Event) => {
    if (
      rawEv.defaultPrevented ||
      effectiveReadOnlyRef.current ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    const curVs = readProjectedViewSelection(editor);
    const selectAllVs =
      !curVs || curVs.viewportBacked
        ? getModelOwnedSelectAllViewSelection()
        : null;
    const activeVs = curVs && !curVs.viewportBacked ? curVs : selectAllVs;
    if (!activeVs) return;
    const ev = rawEv as ClipboardEvent;
    // native-override: cross-root projected view selection spans separate roots with no native range
    ev.preventDefault();
    const dt = ev.clipboardData;
    if (selectAllVs) {
      if (dt) {
        const domClip = (
          editor as unknown as {
            readonly api?: {
              readonly dom?: {
                readonly clipboard?: {
                  readonly writeSelection?: (
                    dataTransfer?: Pick<DataTransfer, 'setData'>
                  ) => unknown;
                };
              };
            };
          }
        ).api?.dom?.clipboard;
        if (typeof domClip?.writeSelection === 'function') {
          domClip.writeSelection(dt);
        } else {
          dt.setData('text/plain', extractCrossRootViewSelectionText(activeVs));
        }
      }
      setModelOwnedSelectAllRoot(editor, null);
      writeProjectedViewSelection(editor, null);
      editor.tx(
        (tx) => {
          tx.text.delete({
            at: {
              anchor: selectAllVs.anchor.point,
              focus: selectAllVs.focus.point,
            },
            root: normViewRoot,
          });
        },
        { origin: 'input:cut' }
      );
      syncViewSelectionOverlay();
      if (el.ownerDocument.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
      const latestSel = editor.read.selection();
      if (latestSel) {
        writeSelectionToMountedEditable(editor, viewRootKey, el, latestSel);
      }
      return;
    }
    if (dt) {
      const text = extractCrossRootViewSelectionText(activeVs);
      const lines = text.split('\n');
      const content: ElementNode[] = lines.map((line) => ({
        children: [{ text: line }],
        type: 'paragraph',
      }));
      writeDataTransferFragment(editor, dt, {
        content,
        toJSON: () => ({
          content,
          openEnd: 1,
          openStart: 1,
        }),
      });
      dt.setData('text/plain', text);
    }
    replaceCrossRootViewSelection(activeVs, '', { origin: 'input:cut' });
  };

  const onCrossRootPaste = (rawEv: Event) => {
    if (
      rawEv.defaultPrevented ||
      effectiveReadOnlyRef.current ||
      !isEventOwnedByThisEditable(rawEv.target)
    ) {
      return;
    }
    const curVs = readProjectedViewSelection(editor);
    if (!curVs || curVs.viewportBacked) return;
    const ev = rawEv as ClipboardEvent;
    const plain = ev.clipboardData?.getData('text/plain') ?? '';
    // native-override: cross-root projected view selection spans separate roots so model owns paste replacement
    ev.preventDefault();
    replaceCrossRootViewSelection(curVs, plain, {
      origin: 'input:paste',
      tags: ['paste'],
    });
  };

  const onCrossRootKeyDown = (rawEv: Event) => {
    if (rawEv.defaultPrevented || isComposingRef.current) return;
    if (
      rawEv.target instanceof Element &&
      rawEv.target.closest('[data-foreign-surface="external-text"]')
    ) {
      return;
    }
    if (!isEventOwnedByThisEditable(rawEv.target)) return;
    const ev = rawEv as KeyboardEvent;
    if (isComposingKeyEvent(ev)) return;
    const { key } = ev;

    const curVs = readProjectedViewSelection(editor);
    const selectAllVs =
      !curVs || curVs.viewportBacked
        ? getModelOwnedSelectAllViewSelection()
        : null;
    if ((curVs || selectAllVs) && (ev.metaKey || ev.ctrlKey) && !ev.altKey) {
      const lower = key.toLowerCase();
      if (lower === 'c' || lower === 'x' || lower === 'v') {
        const wasViewportBacked = Boolean(curVs?.viewportBacked);
        const domSel = getDocumentSelection(el.ownerDocument);
        if (domSel && (domSel.rangeCount === 0 || domSel.isCollapsed)) {
          setSuppressProjectedSelChange(true);
          try {
            const range = el.ownerDocument.createRange();
            const walker = el.ownerDocument.createTreeWalker(
              el,
              NodeFilter.SHOW_TEXT
            );
            let firstText: globalThis.Text | null = null;
            let cur = walker.nextNode();
            while (cur) {
              const tn = cur as globalThis.Text;
              if (tn.data.length > 0 && isEventOwnedByThisEditable(tn)) {
                firstText = tn;
                break;
              }
              cur = walker.nextNode();
            }
            if (firstText) {
              range.setStart(firstText, 0);
              range.setEnd(firstText, 1);
            } else {
              range.selectNodeContents(el);
            }
            writeDOMSelectionRange(domSel, range);
          } catch {
            // ignore detached editable
          } finally {
            setSuppressProjectedSelChange(false);
          }
        }
        if (lower === 'c' && wasViewportBacked) {
          queueMicrotask(() => {
            if (getContractDisposed()) return;
            if (readProjectedViewSelection(editor)?.viewportBacked) {
              clearNativeSelectionInEditable();
            }
          });
        }
        return;
      }
    }

    if (curVs && !curVs.viewportBacked) {
      const outerRootKey =
        curVs.anchor.owner?.ownerRoot ??
        curVs.focus.owner?.ownerRoot ??
        curVs.anchor.point.root ??
        curVs.focus.point.root ??
        'main';
      const outerRootNorm = outerRootKey === 'main' ? undefined : outerRootKey;
      const isWordMod =
        (ev.altKey && !ev.metaKey && !ev.ctrlKey) ||
        (ev.ctrlKey && !ev.metaKey && !ev.altKey);

      if (
        ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        (key === 'ArrowUp' || key === 'ArrowDown')
      ) {
        // native-override: jump or extend cross-root projected selection to document boundary on Meta+Arrow
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const docEdgePt =
          key === 'ArrowUp'
            ? getRootFirstPoint(undefined)
            : getRootLastPoint(undefined);
        if (!docEdgePt) return;
        if (!ev.shiftKey) {
          writeProjectedViewSelection(editor, null);
          focusAndSelectRoot('main', docEdgePt);
          return;
        }
        const nextFocus: ProjectedViewSelectionEndpoint = {
          point: docEdgePt,
        };
        const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
        writeProjectedViewSelection(editor, {
          anchor: curVs.anchor,
          focus: nextFocus,
          segments: { backward: cmp > 0 },
        });
        clearNativeSelectionInEditable();
        return;
      }

      if (
        (ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          ev.shiftKey &&
          (key === 'ArrowRight' || key === 'ArrowLeft')) ||
        (!ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          ev.shiftKey &&
          (key === 'End' || key === 'Home'))
      ) {
        const toEnd = key === 'ArrowRight' || key === 'End';
        const focusRoot = curVs.focus.owner
          ? curVs.focus.owner.childRoot
          : outerRootNorm;
        const focusBlkIdx = curVs.focus.point.path[0] ?? 0;
        const edgePt = toEnd
          ? getBlockLastPoint(focusBlkIdx, focusRoot)
          : getBlockFirstPoint(focusBlkIdx, focusRoot);
        if (!edgePt) return;
        // native-override: extend cross-root projected selection to line boundary via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const nextFocus: ProjectedViewSelectionEndpoint = {
          ...(curVs.focus.owner ? { owner: curVs.focus.owner } : {}),
          point: curVs.focus.owner
            ? { ...edgePt, root: curVs.focus.owner.childRoot }
            : edgePt,
        };
        const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
        writeProjectedViewSelection(editor, {
          anchor: curVs.anchor,
          focus: nextFocus,
          segments: { backward: cmp > 0 },
        });
        clearNativeSelectionInEditable();
        return;
      }

      if (isWordMod && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        // native-override: collapse or step cross-root projected selection by word boundary via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (!ev.shiftKey) {
          const [startEp, endEp] = curVs.segments.backward
            ? [curVs.focus, curVs.anchor]
            : [curVs.anchor, curVs.focus];
          const edgeEp = key === 'ArrowLeft' ? startEp : endEp;
          writeProjectedViewSelection(editor, null);
          if (edgeEp.owner) {
            focusAndSelectRoot(
              edgeEp.owner.childRoot,
              edgeEp.point,
              edgeEp.owner
            );
          } else {
            focusAndSelectRoot(outerRootKey, edgeEp.point);
          }
          return;
        }
        const nextFocus = stepProjectedEndpointWord(
          curVs.focus,
          outerRootKey,
          key
        );
        if (!nextFocus) return;
        const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
        writeProjectedViewSelection(editor, {
          anchor: curVs.anchor,
          focus: nextFocus,
          segments: { backward: cmp > 0 },
        });
        clearNativeSelectionInEditable();
        return;
      }

      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

      if (
        !effectiveReadOnlyRef.current &&
        (key === 'Backspace' || key === 'Delete')
      ) {
        // native-override: cross-root projected view selection spans multiple roots so model owns delete
        ev.preventDefault();
        ev.stopImmediatePropagation();
        replaceCrossRootViewSelection(curVs, '');
        return;
      }

      if (!effectiveReadOnlyRef.current && key === 'Enter') {
        // native-override: split block after replacing cross-root projected selection on Enter via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const [startEp] = curVs.segments.backward
          ? [curVs.focus, curVs.anchor]
          : [curVs.anchor, curVs.focus];
        const splitRoot = startEp.owner
          ? startEp.owner.childRoot
          : outerRootNorm;
        const splitRootKey = splitRoot ?? 'main';
        replaceCrossRootViewSelection(curVs, '', {
          origin: 'input:crossRootEnter',
        });
        const splitEditor = resolveEditorForRoot(editor, splitRoot);
        splitEditor.tx(
          (tx) => {
            const curSel = tx.selection();
            const curPath =
              curSel?.kind === 'text' ? curSel.anchor.path : startEp.point.path;
            const blockPath = curPath.length >= 2 ? curPath.slice(0, -1) : [0];
            const nextBlockPath: Path = [
              ...blockPath.slice(0, -1),
              (blockPath.at(-1) ?? 0) + 1,
            ];
            tx.break.insert({ root: splitRoot });
            const nextBlockStart = tx.points.start(
              nextBlockPath,
              splitRoot
            ) ?? {
              offset: 0,
              path: [...nextBlockPath, 0],
            };
            const nextPt: Point =
              splitRoot !== undefined
                ? { ...nextBlockStart, root: splitRoot }
                : nextBlockStart;
            tx.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(splitRoot !== undefined ? { root: splitRoot } : {}),
            });
          },
          { merge: true, origin: 'input:crossRootEnter' }
        );
        const focusEl = getMountedRootEditable(
          editor,
          splitRootKey,
          startEp.owner ?? null
        );
        if (focusEl) {
          if (focusEl.ownerDocument.activeElement !== focusEl) {
            focusEl.focus({ preventScroll: true });
          }
          const latestSel = splitEditor.read.selection();
          if (latestSel) {
            writeSelectionToMountedEditable(
              splitEditor,
              splitRootKey,
              focusEl,
              latestSel
            );
          }
        }
        return;
      }

      if (!effectiveReadOnlyRef.current && key.length === 1) {
        // native-override: cross-root projected view selection spans multiple roots so model owns text replace
        ev.preventDefault();
        ev.stopImmediatePropagation();
        replaceCrossRootViewSelection(curVs, key);
        return;
      }

      if (
        key === 'ArrowLeft' ||
        key === 'ArrowRight' ||
        key === 'ArrowUp' ||
        key === 'ArrowDown'
      ) {
        // native-override: cross-root projected view selection navigates across nested content roots via model
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (!ev.shiftKey) {
          const [startEp, endEp] = curVs.segments.backward
            ? [curVs.focus, curVs.anchor]
            : [curVs.anchor, curVs.focus];
          const edgeEp =
            key === 'ArrowLeft' || key === 'ArrowUp' ? startEp : endEp;
          writeProjectedViewSelection(editor, null);
          if (edgeEp.owner) {
            focusAndSelectRoot(
              edgeEp.owner.childRoot,
              edgeEp.point,
              edgeEp.owner
            );
          } else {
            focusAndSelectRoot(outerRootKey, edgeEp.point);
          }
          return;
        }
        const stepPreferredX =
          key === 'ArrowUp' || key === 'ArrowDown'
            ? curVs.preferredX
            : undefined;
        const nextFocus = stepProjectedEndpoint(
          curVs.focus,
          outerRootKey,
          key,
          stepPreferredX
        );
        if (!nextFocus) return;
        const cmp = compareProjectedEndpoints(curVs.anchor, nextFocus);
        const candidateVs: ProjectedViewSelection = {
          anchor: curVs.anchor,
          focus: nextFocus,
          ...(stepPreferredX !== undefined
            ? { preferredX: stepPreferredX }
            : {}),
          segments: { backward: cmp > 0 },
        };
        const isCrossRootCandidate =
          Boolean(curVs.anchor.owner) !== Boolean(nextFocus.owner) ||
          curVs.anchor.owner?.childRoot !== nextFocus.owner?.childRoot ||
          Boolean(
            curVs.anchor.owner &&
            nextFocus.owner &&
            !pathEquals(curVs.anchor.owner.ownerPath, nextFocus.owner.ownerPath)
          );
        if (
          cmp === 0 ||
          (isCrossRootCandidate &&
            extractCrossRootViewSelectionText(candidateVs).length === 0)
        ) {
          writeProjectedViewSelection(editor, {
            anchor: curVs.anchor,
            focus: curVs.anchor,
            ...(stepPreferredX !== undefined
              ? { preferredX: stepPreferredX }
              : {}),
            segments: { backward: false },
          });
          if (curVs.anchor.owner) {
            focusAndSelectRoot(
              curVs.anchor.owner.childRoot,
              curVs.anchor.point,
              curVs.anchor.owner
            );
          } else {
            focusAndSelectRoot(outerRootKey, curVs.anchor.point);
          }
          return;
        }
        if (!curVs.anchor.owner && !nextFocus.owner) {
          const lo = Math.min(
            curVs.anchor.point.path[0] ?? 0,
            nextFocus.point.path[0] ?? 0
          );
          const hi = Math.max(
            curVs.anchor.point.path[0] ?? 0,
            nextFocus.point.path[0] ?? 0
          );
          let spansSynced = false;
          const outerEditor = resolveEditorForRoot(editor, outerRootNorm);
          for (let bi = lo; bi <= hi; bi += 1) {
            const blk = outerEditor.read.blockAt(bi, outerRootNorm);
            const ck = blk ? getFirstChildRootOfElement(blk) : null;
            if (ck && !isSetStructuredRoot(blk, ck)) {
              spansSynced = true;
              break;
            }
          }
          if (!spansSynced) {
            writeProjectedViewSelection(editor, null);
            outerEditor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: curVs.anchor.point,
                  focus: nextFocus.point,
                  kind: 'text',
                  ...(outerRootNorm !== undefined
                    ? { root: outerRootNorm }
                    : {}),
                });
              },
              { origin: 'input:crossRootMove', save: false }
            );
            return;
          }
        }
        writeProjectedViewSelection(editor, {
          anchor: curVs.anchor,
          focus: nextFocus,
          ...(stepPreferredX !== undefined
            ? { preferredX: stepPreferredX }
            : {}),
          segments: { backward: cmp > 0 },
        });
        clearNativeSelectionInEditable();
        return;
      }
      return;
    }

    // ControlOrMeta+A in a root containing flow content roots: model-owned select-all
    if (
      (ev.metaKey || ev.ctrlKey) &&
      !ev.altKey &&
      !ev.shiftKey &&
      key.toLowerCase() === 'a' &&
      normViewRoot === undefined &&
      rootHasFlowContentRoots(normViewRoot)
    ) {
      const curSel = editor.read.selection();
      const curSelRoot =
        curSel && 'root' in curSel
          ? curSel.root === 'main'
            ? undefined
            : curSel.root
          : undefined;
      if (!curSel || curSelRoot === normViewRoot) {
        const firstPt = getRootFirstPoint(normViewRoot);
        const lastPt = getRootLastPoint(normViewRoot);
        if (firstPt && lastPt) {
          // native-override: apply model-owned select-all across main root and nested flow content roots
          ev.preventDefault();
          ev.stopImmediatePropagation();
          setModelOwnedSelectAllRoot(editor, viewRootKey);
          setProjectedViewSelectionMarker(editor, {
            anchor: { point: firstPt },
            focus: { point: lastPt },
            modelOwned: true,
          });
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: firstPt,
                focus: lastPt,
                kind: 'text',
              });
            },
            { origin: 'input:selectAll', save: false }
          );
          clearNativeSelectionInEditable();
          const busEntry = getViewSelectionBus().get(
            unwrapModelEditorForRootFocus(editor)
          );
          if (busEntry) {
            for (const listener of busEntry.listeners) {
              try {
                listener();
              } catch {
                // isolate listener errors
              }
            }
          }
          queueMicrotask(() => {
            if (!getContractDisposed() && getModelOwnedSelectAllRoot(editor)) {
              clearNativeSelectionInEditable();
            }
          });
          return;
        }
      }
    }

    if (
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'ArrowUp' &&
      key !== 'ArrowDown'
    ) {
      return;
    }

    const isMetaJump =
      ev.metaKey &&
      !ev.ctrlKey &&
      !ev.altKey &&
      (key === 'ArrowUp' || key === 'ArrowDown');
    const isWordNav =
      ((ev.altKey && !ev.metaKey && !ev.ctrlKey) ||
        (ev.ctrlKey && !ev.metaKey && !ev.altKey)) &&
      (key === 'ArrowLeft' || key === 'ArrowRight');

    if ((ev.metaKey || ev.ctrlKey || ev.altKey) && !isMetaJump && !isWordNav) {
      return;
    }

    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return;
    const selRoot = sel.root === 'main' ? undefined : sel.root;

    // When outer editable receives a key while selection is in a mounted child root,
    // delegate to that child root's boundary logic using its active focused copy.
    let activeRoot: string | undefined = normViewRoot;
    let activeEl: HTMLElement = el;
    if (selRoot !== normViewRoot) {
      if (normViewRoot === undefined && selRoot !== undefined) {
        const focusedCopy = getFocusedContentRootCopy(editor);
        const childEl = getPreferredMountedRootEditable(
          editor,
          selRoot,
          focusedCopy && focusedCopy.childRoot === selRoot ? focusedCopy : null
        );
        if (!childEl || !el.contains(childEl)) return;
        activeRoot = selRoot;
        activeEl = childEl;
      } else {
        return;
      }
    }

    // Meta+ArrowUp/Down & Meta+Shift+ArrowUp/Down across content roots
    if (isMetaJump) {
      if (ev.shiftKey) {
        const hasBoundShortcut = (
          [`Mod+Shift+${key}`, `Meta+Shift+${key}`] as const
        ).some(
          (combo) =>
            (editor.kit.shortcuts.get(combo)?.length ?? 0) > 0 ||
            (editor._runtimeShortcuts?.get(combo)?.length ?? 0) > 0
        );
        if (hasBoundShortcut) return;
      }
      const activeOwnerForJump =
        activeRoot !== undefined
          ? findChildRootOwnerInEditor(editor, activeRoot, activeEl)
          : null;
      const jumpOwnerRootNorm =
        activeOwnerForJump?.ownerRoot === 'main'
          ? undefined
          : activeOwnerForJump?.ownerRoot;
      const ownerBlockForJump = activeOwnerForJump
        ? resolveEditorForRoot(editor, jumpOwnerRootNorm).read.node(
            activeOwnerForJump.ownerPath,
            jumpOwnerRootNorm
          )
        : null;
      const inContentRoot = Boolean(
        activeOwnerForJump &&
        activeRoot !== undefined &&
        activeEl.getAttribute('data-editor-root-structure') !== 'set' &&
        !isSetStructuredRoot(ownerBlockForJump, activeRoot, activeOwnerForJump)
      );
      const mainHasFlow =
        activeRoot === undefined && rootHasFlowContentRoots(undefined);
      if (!inContentRoot && !mainHasFlow) return;
      const docEdgePt =
        key === 'ArrowUp'
          ? getRootFirstPoint(undefined)
          : getRootLastPoint(undefined);
      if (!docEdgePt) return;
      // native-override: jump or extend selection across flow content roots on Meta+Arrow via model
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!ev.shiftKey) {
        writeProjectedViewSelection(editor, null);
        focusAndSelectRoot('main', docEdgePt);
        return;
      }
      const activeOwner =
        activeRoot !== undefined
          ? findChildRootOwnerInEditor(editor, activeRoot, activeEl)
          : null;
      const anchorEp: ProjectedViewSelectionEndpoint = activeOwner
        ? {
            owner: activeOwner,
            point: { ...sel.anchor, root: activeRoot },
          }
        : { point: sel.anchor };
      const focusEp: ProjectedViewSelectionEndpoint = { point: docEdgePt };
      const cmp = compareProjectedEndpoints(anchorEp, focusEp);
      writeProjectedViewSelection(editor, {
        anchor: anchorEp,
        focus: focusEp,
        segments: { backward: cmp > 0 },
      });
      clearNativeSelectionInEditable();
      return;
    }

    const activeRootKey = activeRoot ?? 'main';
    const caretRect = getCollapsedCaretClientRect(el.ownerDocument);

    if (activeRoot !== undefined) {
      const owner = findChildRootOwnerInEditor(editor, activeRoot, activeEl);
      if (owner) {
        const ownerRootNorm =
          owner.ownerRoot === 'main' ? undefined : owner.ownerRoot;
        const childChildren = resolveEditorForRoot(
          editor,
          activeRoot
        ).read.children(activeRoot);
        const firstLeafPath = findFirstLeafPath(childChildren, []);
        const lastLeafPt = findLastLeafPoint(childChildren, []);
        const isAtStart = Boolean(
          firstLeafPath &&
          pathEquals(sel.focus.path, firstLeafPath) &&
          sel.focus.offset === 0
        );
        const isAtEnd = Boolean(
          lastLeafPt &&
          pathEquals(sel.focus.path, lastLeafPt.path) &&
          sel.focus.offset === lastLeafPt.offset
        );
        const focusBlockIdx = sel.focus.path[0] ?? 0;
        const totalBlocks = childChildren.length;
        const onFirstLine =
          focusBlockIdx === 0 &&
          isCaretOnBlockVerticalBoundary(
            activeEl.children[0] as HTMLElement | null,
            caretRect,
            false
          );
        const onLastLine =
          focusBlockIdx === totalBlocks - 1 &&
          isCaretOnBlockVerticalBoundary(
            activeEl.children[totalBlocks - 1] as HTMLElement | null,
            caretRect,
            true
          );
        const parentEditable =
          activeEl.parentElement?.closest<HTMLElement>(
            '[data-editor="true"]'
          ) ?? null;
        const outerEl =
          parentEditable &&
          parentEditable.getAttribute('data-editor-root') === owner.ownerRoot
            ? parentEditable
            : getMountedRootEditable(editor, owner.ownerRoot);

        if (
          (key === 'ArrowLeft' && isAtStart) ||
          (key === 'ArrowUp' && !isWordNav && onFirstLine)
        ) {
          let exitOwner: ProjectedViewSelectionOwner | null = owner;
          let exitOuterEl: HTMLElement | null = outerEl;
          let prevOuterIdx = -1;
          let prevOuterRootNorm: string | undefined = ownerRootNorm;
          let prevOuterBlock: Descendant | null = null;
          while (exitOwner) {
            const candidateNorm =
              exitOwner.ownerRoot === 'main' ? undefined : exitOwner.ownerRoot;
            const candidateIdx = (exitOwner.ownerPath[0] ?? 0) - 1;
            if (candidateIdx >= 0) {
              const candidateBlk = resolveEditorForRoot(
                editor,
                candidateNorm
              ).read.blockAt(candidateIdx, candidateNorm);
              if (candidateBlk) {
                prevOuterIdx = candidateIdx;
                prevOuterRootNorm = candidateNorm;
                prevOuterBlock = candidateBlk;
                break;
              }
            }
            if (exitOwner.ownerRoot === 'main') {
              exitOwner = null;
              break;
            }
            const ancestorOwner = findChildRootOwnerInEditor(
              editor,
              exitOwner.ownerRoot,
              exitOuterEl
            );
            if (!ancestorOwner) {
              exitOwner = null;
              break;
            }
            const ancestorParentEl =
              exitOuterEl?.parentElement?.closest<HTMLElement>(
                '[data-editor="true"]'
              ) ?? null;
            exitOuterEl =
              ancestorParentEl &&
              ancestorParentEl.getAttribute('data-editor-root') ===
                ancestorOwner.ownerRoot
                ? ancestorParentEl
                : getMountedRootEditable(editor, ancestorOwner.ownerRoot);
            exitOwner = ancestorOwner;
          }
          if (exitOwner && prevOuterBlock && prevOuterIdx >= 0) {
            const exitParentIdentity =
              exitOwner.ownerRoot !== 'main'
                ? findChildRootOwnerInEditor(
                    editor,
                    exitOwner.ownerRoot,
                    exitOuterEl
                  )
                : null;
            const prevOuterLastPt = isElementNode(prevOuterBlock)
              ? findLastLeafPoint(prevOuterBlock.children, [prevOuterIdx])
              : {
                  offset: prevOuterBlock.text.length,
                  path: [prevOuterIdx],
                };
            if (prevOuterLastPt) {
              // native-override: exit nested content root backward into preceding outer block via model
              ev.preventDefault();
              ev.stopImmediatePropagation();
              const prevLeaf = resolveEditorForRoot(
                editor,
                prevOuterRootNorm
              ).read.node(prevOuterLastPt.path, prevOuterRootNorm);
              const prevText =
                prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text : '';
              if (!ev.shiftKey) {
                const targetPt = isWordNav
                  ? {
                      offset: computeWordOffsetInText(
                        prevText,
                        prevText.length,
                        'backward'
                      ),
                      path: prevOuterLastPt.path,
                    }
                  : key === 'ArrowUp' && exitOuterEl && caretRect
                    ? (resolvePointAtVisualColumn(
                        exitOuterEl,
                        editor,
                        exitOwner.ownerRoot,
                        prevOuterIdx,
                        caretRect.left,
                        true
                      ) ?? prevOuterLastPt)
                    : prevOuterLastPt;
                focusAndSelectRoot(
                  exitOwner.ownerRoot,
                  targetPt,
                  exitParentIdentity,
                  exitOuterEl
                );
                return;
              }
              let outerFocusPt = isWordNav
                ? {
                    offset: computeWordOffsetInText(
                      prevText,
                      prevText.length,
                      'backward'
                    ),
                    path: prevOuterLastPt.path,
                  }
                : key === 'ArrowUp' && exitOuterEl && caretRect
                  ? (resolvePointAtVisualColumn(
                      exitOuterEl,
                      editor,
                      exitOwner.ownerRoot,
                      prevOuterIdx,
                      caretRect.left,
                      true
                    ) ?? prevOuterLastPt)
                  : {
                      offset: Math.max(0, prevOuterLastPt.offset - 1),
                      path: prevOuterLastPt.path,
                    };
              if (
                key === 'ArrowUp' &&
                pathEquals(outerFocusPt.path, prevOuterLastPt.path) &&
                outerFocusPt.offset >= prevOuterLastPt.offset &&
                prevOuterLastPt.offset > 0
              ) {
                const prevOuterFirstPath = isElementNode(prevOuterBlock)
                  ? findFirstLeafPath(prevOuterBlock.children, [prevOuterIdx])
                  : [prevOuterIdx];
                outerFocusPt = {
                  offset: 0,
                  path: prevOuterFirstPath ?? outerFocusPt.path,
                };
              }
              const anchorEp: ProjectedViewSelectionEndpoint = {
                owner,
                point: {
                  offset: sel.anchor.offset,
                  path: sel.anchor.path,
                  root: activeRoot,
                },
              };
              const focusEp: ProjectedViewSelectionEndpoint = {
                ...(exitParentIdentity ? { owner: exitParentIdentity } : {}),
                point:
                  prevOuterRootNorm !== undefined
                    ? { ...outerFocusPt, root: prevOuterRootNorm }
                    : outerFocusPt,
              };
              writeProjectedViewSelection(editor, {
                anchor: anchorEp,
                focus: focusEp,
                ...(key === 'ArrowUp' && caretRect
                  ? { preferredX: caretRect.left }
                  : {}),
                segments: {
                  backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
                },
              });
              clearNativeSelectionInEditable();
              return;
            }
          }
        }

        if (
          (key === 'ArrowRight' && isAtEnd) ||
          (key === 'ArrowDown' && !isWordNav && onLastLine)
        ) {
          let exitOwner: ProjectedViewSelectionOwner | null = owner;
          let exitOuterEl: HTMLElement | null = outerEl;
          let nextOuterIdx = -1;
          let nextOuterRootNorm: string | undefined = ownerRootNorm;
          let nextOuterBlock: Descendant | null = null;
          while (exitOwner) {
            const candidateNorm =
              exitOwner.ownerRoot === 'main' ? undefined : exitOwner.ownerRoot;
            const candidateIdx = (exitOwner.ownerPath[0] ?? 0) + 1;
            const candidateBlk = resolveEditorForRoot(
              editor,
              candidateNorm
            ).read.blockAt(candidateIdx, candidateNorm);
            if (candidateBlk) {
              nextOuterIdx = candidateIdx;
              nextOuterRootNorm = candidateNorm;
              nextOuterBlock = candidateBlk;
              break;
            }
            if (exitOwner.ownerRoot === 'main') {
              exitOwner = null;
              break;
            }
            const ancestorOwner = findChildRootOwnerInEditor(
              editor,
              exitOwner.ownerRoot,
              exitOuterEl
            );
            if (!ancestorOwner) {
              exitOwner = null;
              break;
            }
            const ancestorParentEl =
              exitOuterEl?.parentElement?.closest<HTMLElement>(
                '[data-editor="true"]'
              ) ?? null;
            exitOuterEl =
              ancestorParentEl &&
              ancestorParentEl.getAttribute('data-editor-root') ===
                ancestorOwner.ownerRoot
                ? ancestorParentEl
                : getMountedRootEditable(editor, ancestorOwner.ownerRoot);
            exitOwner = ancestorOwner;
          }
          if (exitOwner && nextOuterBlock && nextOuterIdx >= 0) {
            const exitParentIdentity =
              exitOwner.ownerRoot !== 'main'
                ? findChildRootOwnerInEditor(
                    editor,
                    exitOwner.ownerRoot,
                    exitOuterEl
                  )
                : null;
            const nextOuterFirstPath = isElementNode(nextOuterBlock)
              ? findFirstLeafPath(nextOuterBlock.children, [nextOuterIdx])
              : [nextOuterIdx];
            if (nextOuterFirstPath) {
              const nextOuterFirstLeaf = resolveEditorForRoot(
                editor,
                nextOuterRootNorm
              ).read.node(nextOuterFirstPath, nextOuterRootNorm);
              const nextOuterFirstText =
                nextOuterFirstLeaf && isTextNode(nextOuterFirstLeaf)
                  ? nextOuterFirstLeaf.text
                  : '';
              const nextOuterFirstLen = nextOuterFirstText.length;
              const nextOuterFirstPt: Point = {
                offset: 0,
                path: nextOuterFirstPath,
              };
              // native-override: exit nested content root forward into following outer block via model
              ev.preventDefault();
              ev.stopImmediatePropagation();
              if (!ev.shiftKey) {
                const targetPt = isWordNav
                  ? {
                      offset: computeWordOffsetInText(
                        nextOuterFirstText,
                        0,
                        'forward'
                      ),
                      path: nextOuterFirstPath,
                    }
                  : key === 'ArrowDown' && exitOuterEl && caretRect
                    ? (resolvePointAtVisualColumn(
                        exitOuterEl,
                        editor,
                        exitOwner.ownerRoot,
                        nextOuterIdx,
                        caretRect.left,
                        false
                      ) ?? nextOuterFirstPt)
                    : nextOuterFirstPt;
                focusAndSelectRoot(
                  exitOwner.ownerRoot,
                  targetPt,
                  exitParentIdentity,
                  exitOuterEl
                );
                return;
              }
              let outerFocusPt = isWordNav
                ? {
                    offset: computeWordOffsetInText(
                      nextOuterFirstText,
                      0,
                      'forward'
                    ),
                    path: nextOuterFirstPath,
                  }
                : key === 'ArrowDown' && exitOuterEl && caretRect
                  ? (resolvePointAtVisualColumn(
                      exitOuterEl,
                      editor,
                      exitOwner.ownerRoot,
                      nextOuterIdx,
                      caretRect.left,
                      false
                    ) ?? nextOuterFirstPt)
                  : {
                      offset: Math.min(nextOuterFirstLen, 1),
                      path: nextOuterFirstPath,
                    };
              if (
                key === 'ArrowDown' &&
                pathEquals(outerFocusPt.path, nextOuterFirstPath) &&
                outerFocusPt.offset === 0 &&
                nextOuterFirstLen > 0
              ) {
                outerFocusPt = {
                  offset: 1,
                  path: nextOuterFirstPath,
                };
              }
              const anchorEp: ProjectedViewSelectionEndpoint = {
                owner,
                point: {
                  offset: sel.anchor.offset,
                  path: sel.anchor.path,
                  root: activeRoot,
                },
              };
              const focusEp: ProjectedViewSelectionEndpoint = {
                ...(exitParentIdentity ? { owner: exitParentIdentity } : {}),
                point:
                  nextOuterRootNorm !== undefined
                    ? { ...outerFocusPt, root: nextOuterRootNorm }
                    : outerFocusPt,
              };
              writeProjectedViewSelection(editor, {
                anchor: anchorEp,
                focus: focusEp,
                ...(key === 'ArrowDown' && caretRect
                  ? { preferredX: caretRect.left }
                  : {}),
                segments: {
                  backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
                },
              });
              clearNativeSelectionInEditable();
              return;
            }
          }
        }
      }
    }

    const focusBlockIdx = sel.focus.path[0] ?? 0;
    const activeRootEditor = resolveEditorForRoot(editor, activeRoot);
    const focusBlock = activeRootEditor.read.blockAt(focusBlockIdx, activeRoot);
    if (!focusBlock || !isElementNode(focusBlock)) return;
    const blockFirstPath = findFirstLeafPath(focusBlock.children, [
      focusBlockIdx,
    ]);
    const blockLastPt = findLastLeafPoint(focusBlock.children, [focusBlockIdx]);
    const isAtBlockStart = Boolean(
      blockFirstPath &&
      pathEquals(sel.focus.path, blockFirstPath) &&
      sel.focus.offset === 0
    );
    const isAtBlockEnd = Boolean(
      blockLastPt &&
      pathEquals(sel.focus.path, blockLastPt.path) &&
      sel.focus.offset === blockLastPt.offset
    );
    const focusBlockEl = activeEl.children[focusBlockIdx] as HTMLElement | null;
    const onBottomLine = isCaretOnBlockVerticalBoundary(
      focusBlockEl,
      caretRect,
      true
    );
    const onTopLine = isCaretOnBlockVerticalBoundary(
      focusBlockEl,
      caretRect,
      false
    );
    const selfOwner =
      activeRoot !== undefined
        ? findChildRootOwnerInEditor(editor, activeRoot, activeEl)
        : null;

    if (
      (key === 'ArrowRight' && isAtBlockEnd) ||
      (key === 'ArrowDown' && !isWordNav && onBottomLine)
    ) {
      const nextIdx = focusBlockIdx + 1;
      const nextBlock = activeRootEditor.read.blockAt(nextIdx, activeRoot);
      const childRootKey = nextBlock
        ? getFirstChildRootOfElement(nextBlock)
        : null;
      const owner: ProjectedViewSelectionOwner | null = childRootKey
        ? {
            childRoot: childRootKey,
            ownerPath: [nextIdx],
            ownerRoot: activeRootKey,
          }
        : null;
      if (
        !childRootKey ||
        !owner ||
        isSetStructuredRoot(nextBlock, childRootKey, owner)
      ) {
        return;
      }
      const childEditor = resolveEditorForRoot(editor, childRootKey);
      const childChildren = childEditor.read.children(childRootKey);
      const childFirstPath = findFirstLeafPath(childChildren, []);
      if (!childFirstPath) return;
      const childFirstLeaf = childEditor.read.node(
        childFirstPath,
        childRootKey
      );
      const childFirstText =
        childFirstLeaf && isTextNode(childFirstLeaf) ? childFirstLeaf.text : '';
      const childFirstLen = childFirstText.length;
      const childFirstPt: Point = { offset: 0, path: childFirstPath };
      const childEl = getMountedRootEditable(editor, childRootKey, owner);
      // native-override: enter following flow content root from outer block boundary via model
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!ev.shiftKey) {
        const targetPt = isWordNav
          ? {
              offset: computeWordOffsetInText(childFirstText, 0, 'forward'),
              path: childFirstPath,
            }
          : key === 'ArrowDown' && childEl && caretRect
            ? (resolvePointAtVisualColumn(
                childEl,
                editor,
                childRootKey,
                0,
                caretRect.left,
                false
              ) ?? childFirstPt)
            : childFirstPt;
        focusAndSelectRoot(childRootKey, targetPt, owner, childEl);
        return;
      }
      const childFocusBase = isWordNav
        ? {
            offset: computeWordOffsetInText(childFirstText, 0, 'forward'),
            path: childFirstPath,
          }
        : key === 'ArrowDown' && childEl && caretRect
          ? (resolvePointAtVisualColumn(
              childEl,
              editor,
              childRootKey,
              0,
              caretRect.left,
              false
            ) ?? childFirstPt)
          : {
              offset: Math.min(childFirstLen, 1),
              path: childFirstPath,
            };
      const anchorEp: ProjectedViewSelectionEndpoint = selfOwner
        ? { owner: selfOwner, point: { ...sel.anchor, root: activeRoot } }
        : { point: sel.anchor };
      const focusEp: ProjectedViewSelectionEndpoint = {
        owner,
        point: { ...childFocusBase, root: childRootKey },
      };
      writeProjectedViewSelection(editor, {
        anchor: anchorEp,
        focus: focusEp,
        ...(key === 'ArrowDown' && caretRect
          ? { preferredX: caretRect.left }
          : {}),
        segments: {
          backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
        },
      });
      clearNativeSelectionInEditable();
      return;
    }

    if (
      (key === 'ArrowLeft' && isAtBlockStart) ||
      (key === 'ArrowUp' && !isWordNav && onTopLine)
    ) {
      const prevIdx = focusBlockIdx - 1;
      if (prevIdx < 0) return;
      const prevBlock = activeRootEditor.read.blockAt(prevIdx, activeRoot);
      const childRootKey = prevBlock
        ? getFirstChildRootOfElement(prevBlock)
        : null;
      const owner: ProjectedViewSelectionOwner | null = childRootKey
        ? {
            childRoot: childRootKey,
            ownerPath: [prevIdx],
            ownerRoot: activeRootKey,
          }
        : null;
      if (
        !childRootKey ||
        !owner ||
        isSetStructuredRoot(prevBlock, childRootKey, owner)
      ) {
        return;
      }
      const childEditor = resolveEditorForRoot(editor, childRootKey);
      const childChildren = childEditor.read.children(childRootKey);
      const childLastPt = findLastLeafPoint(childChildren, []);
      if (!childLastPt) return;
      const childLastLeaf = childEditor.read.node(
        childLastPt.path,
        childRootKey
      );
      const childLastText =
        childLastLeaf && isTextNode(childLastLeaf) ? childLastLeaf.text : '';
      const childEl = getMountedRootEditable(editor, childRootKey, owner);
      // native-override: enter preceding flow content root from outer block boundary via model
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!ev.shiftKey) {
        const targetPt = isWordNav
          ? {
              offset: computeWordOffsetInText(
                childLastText,
                childLastText.length,
                'backward'
              ),
              path: childLastPt.path,
            }
          : key === 'ArrowUp' && childEl && caretRect
            ? (resolvePointAtVisualColumn(
                childEl,
                editor,
                childRootKey,
                childChildren.length - 1,
                caretRect.left,
                true
              ) ?? childLastPt)
            : childLastPt;
        focusAndSelectRoot(childRootKey, targetPt, owner, childEl);
        return;
      }
      const childFocusBase = isWordNav
        ? {
            offset: computeWordOffsetInText(
              childLastText,
              childLastText.length,
              'backward'
            ),
            path: childLastPt.path,
          }
        : key === 'ArrowUp' && childEl && caretRect
          ? (resolvePointAtVisualColumn(
              childEl,
              editor,
              childRootKey,
              childChildren.length - 1,
              caretRect.left,
              true
            ) ?? childLastPt)
          : {
              offset: Math.max(0, childLastPt.offset - 1),
              path: childLastPt.path,
            };
      const anchorEp: ProjectedViewSelectionEndpoint = selfOwner
        ? { owner: selfOwner, point: { ...sel.anchor, root: activeRoot } }
        : { point: sel.anchor };
      const focusEp: ProjectedViewSelectionEndpoint = {
        owner,
        point: { ...childFocusBase, root: childRootKey },
      };
      writeProjectedViewSelection(editor, {
        anchor: anchorEp,
        focus: focusEp,
        ...(key === 'ArrowUp' && caretRect
          ? { preferredX: caretRect.left }
          : {}),
        segments: {
          backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
        },
      });
      clearNativeSelectionInEditable();
    }
  };

  type CrossRootResolvedHit = {
    readonly editable: HTMLElement;
    readonly endpoint: ProjectedViewSelectionEndpoint;
    readonly fromChrome?: boolean;
    readonly isRightOfLine?: boolean;
  };
  type CrossRootDragSession = {
    readonly anchorHit: CrossRootResolvedHit;
    readonly pendingCollapseOnClick: CrossRootResolvedHit | null;
    startedProjected: boolean;
    readonly startX: number;
    readonly startY: number;
  };
  let activeCrossRootDrag: CrossRootDragSession | null = null;

  const isCoordsRightOfTextLine = (
    targetEditable: HTMLElement,
    clientX: number,
    clientY: number
  ): boolean => {
    for (const ch of Array.from(targetEditable.children)) {
      if (!(ch instanceof HTMLElement)) continue;
      const rect = ch.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
        const textRects = collectBlockTextClientRects(ch);
        if (textRects.length === 0) return false;
        let bestY = textRects[0].top + textRects[0].height / 2;
        let bestD = Math.abs(clientY - bestY);
        for (const r of textRects) {
          const cy = r.top + r.height / 2;
          const d = Math.abs(clientY - cy);
          if (d < bestD) {
            bestD = d;
            bestY = cy;
          }
        }
        let maxRight = -Infinity;
        for (const r of textRects) {
          const cy = r.top + r.height / 2;
          if (Math.abs(cy - bestY) <= 8 && r.right > maxRight) {
            maxRight = r.right;
          }
        }
        return Number.isFinite(maxRight) && clientX > maxRight + 4;
      }
    }
    return false;
  };

  const resolveCrossRootHitFromCoords = (
    clientX: number,
    clientY: number
  ): CrossRootResolvedHit | null => {
    const doc = el.ownerDocument as Document & {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
    };
    const hitEl = doc.elementFromPoint?.(clientX, clientY) ?? null;
    let domNode: Node | null = null;
    let domOff = 0;
    const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
    if (caretRangeFromPointFn) {
      const r = caretRangeFromPointFn.call(doc, clientX, clientY);
      if (r) {
        domNode = r.startContainer;
        domOff = r.startOffset;
      }
    } else if (typeof doc.caretPositionFromPoint === 'function') {
      const pos = doc.caretPositionFromPoint(clientX, clientY);
      if (pos) {
        domNode = pos.offsetNode;
        domOff = pos.offset;
      }
    }
    const hitEditor =
      (hitEl instanceof Element
        ? hitEl.closest<HTMLElement>('[data-editor="true"]')
        : null) ??
      (domNode
        ? ((domNode instanceof HTMLElement
            ? domNode
            : domNode.parentElement
          )?.closest<HTMLElement>('[data-editor="true"]') ?? null)
        : null);

    if (hitEditor && hitEditor !== el && el.contains(hitEditor)) {
      const childRootKey = hitEditor.getAttribute('data-editor-root');
      if (
        childRootKey &&
        childRootKey !== 'main' &&
        hitEditor.getAttribute('data-editor-root-structure') !== 'set'
      ) {
        const owner = findChildRootOwnerInEditor(
          editor,
          childRootKey,
          hitEditor
        );
        if (owner) {
          let pt: Point | null = null;
          if (domNode && hitEditor.contains(domNode)) {
            pt = fromDOMPoint(
              hitEditor,
              (idx) => editor.read.blockAt(idx, childRootKey),
              domNode,
              domOff
            );
          }
          if (!pt) {
            pt = resolveLineEdgePointInEditable(
              editor,
              childRootKey,
              hitEditor,
              clientX,
              clientY
            );
          }
          if (pt) {
            return {
              editable: hitEditor,
              endpoint: {
                owner,
                point: { ...pt, root: childRootKey },
              },
              isRightOfLine: isCoordsRightOfTextLine(
                hitEditor,
                clientX,
                clientY
              ),
            };
          }
        }
      }
    }

    // Check if coords hit synced-block chrome (outside the child editable)
    const hitOwnerWrapper =
      hitEl instanceof Element
        ? hitEl.closest<HTMLElement>(
            '[data-editor-node="element"], [data-widget-key]'
          )
        : null;
    if (hitOwnerWrapper && el.contains(hitOwnerWrapper)) {
      const slotWrap = hitOwnerWrapper.querySelector<HTMLElement>(
        '[data-editor-content-root-key]'
      );
      const slotEditable = slotWrap?.querySelector<HTMLElement>(
        '[data-editor="true"]'
      );
      const slotRootKey = slotWrap?.getAttribute(
        'data-editor-content-root-key'
      );
      if (
        slotWrap &&
        slotEditable &&
        slotRootKey &&
        slotEditable.getAttribute('data-editor-root-structure') !== 'set' &&
        !slotEditable.contains(hitEl)
      ) {
        const owner = findChildRootOwnerInEditor(
          editor,
          slotRootKey,
          slotEditable
        );
        const slotRect = slotEditable.getBoundingClientRect();
        if (owner && clientY < slotRect.top) {
          const ownerBlockIdx = owner.ownerPath[0] ?? 0;
          for (let bi = ownerBlockIdx - 1; bi >= 0; bi -= 1) {
            const blk = editor.read.blockAt(bi, normViewRoot);
            const ck = blk ? getFirstChildRootOfElement(blk) : null;
            if (!ck) {
              const prevEnd = getBlockLastPoint(bi, normViewRoot);
              if (prevEnd) {
                return {
                  editable: el,
                  endpoint: { point: prevEnd },
                  fromChrome: true,
                };
              }
            }
          }
        }
        if (owner) {
          const pt =
            clientY > slotRect.bottom
              ? getRootLastPoint(slotRootKey)
              : clientY >= slotRect.top
                ? resolveLineEdgePointInEditable(
                    editor,
                    slotRootKey,
                    slotEditable,
                    clientX,
                    clientY
                  )
                : getRootFirstPoint(slotRootKey);
          if (pt) {
            return {
              editable: slotEditable,
              endpoint: {
                owner,
                point: { ...pt, root: slotRootKey },
              },
              fromChrome: true,
            };
          }
        }
      }
    }

    // Direct hit in outer editable `el`
    if (
      domNode &&
      el.contains(domNode) &&
      isEventOwnedByThisEditable(domNode)
    ) {
      const pt = fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, normViewRoot),
        domNode,
        domOff
      );
      if (pt) {
        const blk = editor.read.blockAt(pt.path[0] ?? 0, normViewRoot);
        if (!blk || !getFirstChildRootOfElement(blk)) {
          return {
            editable: el,
            endpoint: { point: pt },
            isRightOfLine: isCoordsRightOfTextLine(el, clientX, clientY),
          };
        }
      }
    }

    // Fallback: find nearest non-content-root block or child editable by Y
    let bestChildEl: HTMLElement | null = null;
    let bestChildDist = Infinity;
    for (const candidate of Array.from(
      el.querySelectorAll<HTMLElement>('[data-editor="true"]')
    )) {
      if (candidate.getAttribute('data-editor-root-structure') === 'set') {
        continue;
      }
      const r = candidate.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) continue;
      const d =
        clientY < r.top
          ? r.top - clientY
          : clientY > r.bottom
            ? clientY - r.bottom
            : 0;
      if (d < bestChildDist) {
        bestChildDist = d;
        bestChildEl = candidate;
      }
    }
    let bestOuterIdx = -1;
    let bestOuterEl: HTMLElement | null = null;
    let bestOuterDist = Infinity;
    let idx = 0;
    for (const ch of Array.from(el.children)) {
      const child = ch as HTMLElement & { __edBlockIdx?: number };
      if (
        child.hasAttribute('data-virtual-spacer') ||
        child.hasAttribute('data-editor-viewport-boundary') ||
        child.style.display === 'none'
      ) {
        continue;
      }
      const bIdx =
        typeof child.__edBlockIdx === 'number' ? child.__edBlockIdx : idx;
      idx += 1;
      const blk = editor.read.blockAt(bIdx, normViewRoot);
      if (blk && getFirstChildRootOfElement(blk)) continue;
      const r = child.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) continue;
      const d =
        clientY < r.top
          ? r.top - clientY
          : clientY > r.bottom
            ? clientY - r.bottom
            : 0;
      if (d < bestOuterDist) {
        bestOuterDist = d;
        bestOuterIdx = bIdx;
        bestOuterEl = child;
      }
    }
    if (bestChildEl && bestChildDist < bestOuterDist) {
      const childRootKey = bestChildEl.getAttribute('data-editor-root');
      const owner = childRootKey
        ? findChildRootOwnerInEditor(editor, childRootKey, bestChildEl)
        : null;
      if (childRootKey && owner) {
        const pt = resolveLineEdgePointInEditable(
          editor,
          childRootKey,
          bestChildEl,
          clientX,
          clientY
        );
        if (pt) {
          return {
            editable: bestChildEl,
            endpoint: { owner, point: { ...pt, root: childRootKey } },
            isRightOfLine: isCoordsRightOfTextLine(
              bestChildEl,
              clientX,
              clientY
            ),
          };
        }
      }
    }
    if (bestOuterIdx >= 0) {
      const blockEl = bestOuterEl ?? undefined;
      const rect = blockEl?.getBoundingClientRect();
      const pt =
        rect && clientX <= rect.left + 2
          ? getBlockFirstPoint(bestOuterIdx, normViewRoot)
          : resolvePointAtVisualColumn(
              el,
              editor,
              viewRootKey,
              bestOuterIdx,
              clientX,
              clientY > (rect ? rect.top + rect.height / 2 : clientY)
            );
      if (pt) {
        return {
          editable: el,
          endpoint: { point: pt },
          isRightOfLine: isCoordsRightOfTextLine(el, clientX, clientY),
        };
      }
    }
    return null;
  };

  const onCrossRootPointerDown = (rawEv: Event) => {
    if (normViewRoot !== undefined) return;
    const ev = rawEv as MouseEvent;
    if (ev.defaultPrevented || ev.button !== 0) return;
    if (!rootHasFlowContentRoots(normViewRoot)) return;
    const targetEl =
      ev.target instanceof Element
        ? ev.target
        : ev.target instanceof Node
          ? ev.target.parentElement
          : null;
    if (
      targetEl?.closest(
        'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
      )
    ) {
      return;
    }
    const hit = resolveCrossRootHitFromCoords(ev.clientX, ev.clientY);
    if (!hit) return;

    if (ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      const isDirectTextTarget = Boolean(
        targetEl?.closest(
          '[data-editor-node="text"], [data-editor-string], [data-editor-leaf]'
        )
      );
      const isRightOfLine = !isDirectTextTarget && Boolean(hit.isRightOfLine);
      const activeElEd =
        el.ownerDocument.activeElement instanceof Element
          ? (el.ownerDocument.activeElement.closest(
              '[data-editor="true"]'
            ) as HTMLElement | null)
          : null;
      const activeEd =
        activeElEd ?? getLastFocusedRootEditable(editor)?.editable ?? null;
      const prevSel = editor.read.selection();

      // R10 & R88: Shift+click right of a line in another root or another copy collapses there
      if (isRightOfLine && activeEd && activeEd !== hit.editable) {
        // native-override: collapse selection on Shift+click past line end in another root via model
        ev.preventDefault();
        writeProjectedViewSelection(editor, null);
        const targetRoot = hit.endpoint.owner?.childRoot ?? viewRootKey;
        focusAndSelectRoot(
          targetRoot,
          hit.endpoint.point,
          hit.endpoint.owner ?? null,
          hit.editable
        );
        activeCrossRootDrag = null;
        return;
      }

      // R30: Shift+press right of a line in main across a synced block holder:
      // collapse on click, or drag-project from the held anchor in main if moved
      if (
        isRightOfLine &&
        hit.editable === el &&
        prevSel?.kind === 'text' &&
        (prevSel.root ?? 'main') === 'main' &&
        hasFlowContentRootBetween(
          normViewRoot,
          prevSel.anchor.path[0] ?? 0,
          hit.endpoint.point.path[0] ?? 0
        )
      ) {
        // native-override: defer Shift+click across synced block holder to click-collapse or drag-project
        ev.preventDefault();
        activeCrossRootDrag = {
          anchorHit: {
            editable: el,
            endpoint: { point: prevSel.anchor },
          },
          pendingCollapseOnClick: hit,
          startedProjected: false,
          startX: ev.clientX,
          startY: ev.clientY,
        };
        return;
      }

      // L3029: Shift+click on text across a synced block holder in main
      if (
        isDirectTextTarget &&
        hit.editable === el &&
        prevSel?.kind === 'text' &&
        (prevSel.root ?? 'main') === 'main' &&
        hasFlowContentRootBetween(
          normViewRoot,
          prevSel.anchor.path[0] ?? 0,
          hit.endpoint.point.path[0] ?? 0
        )
      ) {
        // native-override: project cross-root Shift+click selection across synced block holder via model
        ev.preventDefault();
        const anchorPt = prevSel.anchor;
        const focusPt = hit.endpoint.point;
        const backward = comparePoints(anchorPt, focusPt) > 0;
        writeProjectedViewSelection(editor, {
          anchor: { point: anchorPt },
          focus: { point: focusPt },
          segments: { backward },
        });
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: anchorPt,
              focus: focusPt,
              kind: 'text',
            });
          },
          { origin: 'input:shiftClick', save: false }
        );
        clearNativeSelectionInEditable();
        activeCrossRootDrag = {
          anchorHit: {
            editable: el,
            endpoint: { point: anchorPt },
          },
          pendingCollapseOnClick: null,
          startedProjected: true,
          startX: ev.clientX,
          startY: ev.clientY,
        };
        return;
      }
      return;
    }

    // Plain pointerdown: clear stale projected view selection & start tracking cross-root drag
    if (readProjectedViewSelection(editor)) {
      writeProjectedViewSelection(editor, null);
    }
    activeCrossRootDrag = {
      anchorHit: hit,
      pendingCollapseOnClick: null,
      startedProjected: false,
      startX: ev.clientX,
      startY: ev.clientY,
    };
  };

  const onCrossRootPointerMove = (rawEv: Event) => {
    if (!activeCrossRootDrag) return;
    const ev = rawEv as PointerEvent;
    if (ev.buttons === 0) {
      activeCrossRootDrag = null;
      return;
    }
    if (
      !activeCrossRootDrag.startedProjected &&
      Math.hypot(
        ev.clientX - activeCrossRootDrag.startX,
        ev.clientY - activeCrossRootDrag.startY
      ) < 4
    ) {
      return;
    }
    const curHit = resolveCrossRootHitFromCoords(ev.clientX, ev.clientY);
    if (!curHit) return;
    const { anchorHit } = activeCrossRootDrag;
    const crossesRoot = anchorHit.editable !== curHit.editable;
    const spansSyncedInOuter =
      anchorHit.editable === el &&
      curHit.editable === el &&
      hasFlowContentRootBetween(
        normViewRoot,
        anchorHit.endpoint.point.path[0] ?? 0,
        curHit.endpoint.point.path[0] ?? 0
      );
    if (
      !activeCrossRootDrag.startedProjected &&
      !crossesRoot &&
      !spansSyncedInOuter
    ) {
      return;
    }
    activeCrossRootDrag.startedProjected = true;
    // native-override: replace native drag selection with projected cross-root selection during pointer drag
    ev.preventDefault();
    const cmp = compareProjectedEndpoints(anchorHit.endpoint, curHit.endpoint);
    writeProjectedViewSelection(editor, {
      anchor: anchorHit.endpoint,
      focus: curHit.endpoint,
      segments: { backward: cmp > 0 },
    });
    clearNativeSelectionInEditable();
  };

  const finishCrossRootDrag = () => {
    const drag = activeCrossRootDrag;
    if (!drag) return;
    activeCrossRootDrag = null;
    if (drag.pendingCollapseOnClick && !drag.startedProjected) {
      const hit = drag.pendingCollapseOnClick;
      writeProjectedViewSelection(editor, null);
      const targetRoot = hit.endpoint.owner?.childRoot ?? viewRootKey;
      focusAndSelectRoot(
        targetRoot,
        hit.endpoint.point,
        hit.endpoint.owner ?? null,
        hit.editable
      );
      return;
    }
    if (drag.startedProjected) {
      clearNativeSelectionInEditable();
      queueMicrotask(() => {
        if (!getContractDisposed() && readProjectedViewSelection(editor)) {
          clearNativeSelectionInEditable();
        }
      });
    }
  };

  const onCrossRootSelectionChange = (rawEv: Event) => {
    if (normViewRoot !== undefined) return;
    if (activeCrossRootDrag?.startedProjected) {
      clearNativeSelectionInEditable();
      rawEv.stopImmediatePropagation();
      return;
    }
    const domSel = el.ownerDocument.getSelection();
    if (
      !domSel?.anchorNode ||
      !domSel.focusNode ||
      !el.contains(domSel.anchorNode) ||
      !el.contains(domSel.focusNode)
    ) {
      return;
    }
    const findNearestEditorEl = (node: Node): HTMLElement | null =>
      (node instanceof HTMLElement ? node : node.parentElement)?.closest?.(
        '[data-editor="true"]'
      ) ?? null;
    const anchorEditorEl = findNearestEditorEl(domSel.anchorNode);
    const focusEditorEl = findNearestEditorEl(domSel.focusNode);
    if (!anchorEditorEl || !focusEditorEl || anchorEditorEl === focusEditorEl) {
      return;
    }
    if (anchorEditorEl === el) {
      const childRootKey = focusEditorEl.getAttribute('data-editor-root');
      if (!childRootKey || childRootKey === 'main') return;
      const outerPt = fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, normViewRoot),
        domSel.anchorNode,
        domSel.anchorOffset
      );
      const childPt = fromDOMPoint(
        focusEditorEl,
        (idx) => editor.read.blockAt(idx, childRootKey),
        domSel.focusNode,
        domSel.focusOffset
      );
      const owner = findChildRootOwnerInEditor(
        editor,
        childRootKey,
        focusEditorEl
      );
      if (!outerPt || !childPt || !owner) return;
      const anchorEp: ProjectedViewSelectionEndpoint = { point: outerPt };
      const focusEp: ProjectedViewSelectionEndpoint = {
        owner,
        point: { ...childPt, root: childRootKey },
      };
      writeProjectedViewSelection(editor, {
        anchor: anchorEp,
        focus: focusEp,
        segments: {
          backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
        },
      });
      clearNativeSelectionInEditable();
      rawEv.stopImmediatePropagation();
      return;
    }
    if (focusEditorEl === el) {
      const childRootKey = anchorEditorEl.getAttribute('data-editor-root');
      if (!childRootKey || childRootKey === 'main') return;
      const childPt = fromDOMPoint(
        anchorEditorEl,
        (idx) => editor.read.blockAt(idx, childRootKey),
        domSel.anchorNode,
        domSel.anchorOffset
      );
      const outerPt = fromDOMPoint(
        el,
        (idx) => editor.read.blockAt(idx, normViewRoot),
        domSel.focusNode,
        domSel.focusOffset
      );
      const owner = findChildRootOwnerInEditor(
        editor,
        childRootKey,
        anchorEditorEl
      );
      if (!outerPt || !childPt || !owner) return;
      const anchorEp: ProjectedViewSelectionEndpoint = {
        owner,
        point: { ...childPt, root: childRootKey },
      };
      const focusEp: ProjectedViewSelectionEndpoint = { point: outerPt };
      writeProjectedViewSelection(editor, {
        anchor: anchorEp,
        focus: focusEp,
        segments: {
          backward: compareProjectedEndpoints(anchorEp, focusEp) > 0,
        },
      });
      clearNativeSelectionInEditable();
      rawEv.stopImmediatePropagation();
    }
  };

  const onCrossRootBeforeInput = (rawEv: Event) => {
    if (rawEv.defaultPrevented || effectiveReadOnlyRef.current) return;
    if (!isEventOwnedByThisEditable(rawEv.target)) return;
    const curVs = readProjectedViewSelection(editor);
    if (!curVs || curVs.viewportBacked) return;
    const ev = rawEv as InputEvent;
    if (ev.inputType !== 'insertText' && !ev.inputType.startsWith('delete')) {
      return;
    }
    const insertStr =
      ev.inputType === 'insertText' && typeof ev.data === 'string'
        ? ev.data
        : '';
    // native-override: replace cross-root projected view selection on beforeinput through model transaction
    ev.preventDefault();
    ev.stopImmediatePropagation();
    replaceCrossRootViewSelection(curVs, insertStr);
  };

  const onContentRootOwnerChromeMouseDown = (rawEv: Event) => {
    const ev = rawEv as MouseEvent;
    if (
      ev.defaultPrevented ||
      ev.button !== 0 ||
      effectiveReadOnlyRef.current
    ) {
      return;
    }
    const rawTarget = ev.target;
    const target =
      rawTarget instanceof Element
        ? rawTarget
        : rawTarget instanceof Node
          ? rawTarget.parentElement
          : null;
    if (!target || !el.contains(target)) return;
    if (
      target.closest(
        'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
      )
    ) {
      return;
    }
    const nearestEditor = target.closest('[data-editor="true"]');
    if (nearestEditor !== el) return;
    if (
      target.closest(
        '[data-editor-node="text"], [data-editor-string], [data-editor-leaf]'
      )
    ) {
      return;
    }
    let ownerEl: HTMLElement | null = target.closest<HTMLElement>(
      '[data-editor-node="element"], [data-widget-key]'
    );
    let slotWrapper: HTMLElement | null = null;
    while (ownerEl && ownerEl !== el && el.contains(ownerEl)) {
      const candidate = ownerEl.querySelector<HTMLElement>(
        '[data-editor-content-root-key]'
      );
      if (candidate) {
        const candidateOwner = candidate.parentElement?.closest<HTMLElement>(
          '[data-editor-node="element"], [data-widget-key]'
        );
        if (
          candidateOwner === ownerEl ||
          (candidateOwner && ownerEl.contains(candidateOwner))
        ) {
          slotWrapper = candidate;
          break;
        }
      }
      ownerEl =
        ownerEl.parentElement?.closest<HTMLElement>(
          '[data-editor-node="element"], [data-widget-key]'
        ) ?? null;
    }
    if (!slotWrapper) return;
    const slotRootKey = slotWrapper.getAttribute(
      'data-editor-content-root-key'
    );
    const slotEditable = slotWrapper.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    if (
      !slotRootKey ||
      !slotEditable ||
      !slotEditable.isContentEditable ||
      slotEditable.getAttribute('data-editor-root-structure') === 'set' ||
      slotEditable.closest('[data-board]')
    ) {
      return;
    }
    // native-override: focus nested flow content root editable when clicking its outer owner chrome
    ev.preventDefault();
    slotEditable.focus({ preventScroll: true });
    const slotRect = slotEditable.getBoundingClientRect();
    const pt =
      ev.clientY > slotRect.bottom
        ? getRootBoundaryPoint(editor, slotRootKey, 'end')
        : ev.clientY >= slotRect.top && ev.clientY <= slotRect.bottom
          ? resolveLineEdgePointInEditable(
              editor,
              slotRootKey,
              slotEditable,
              ev.clientX,
              ev.clientY
            )
          : getRootBoundaryPoint(editor, slotRootKey, 'start');
    recordFocusedRootEditable(editor, slotRootKey, slotEditable);
    if (pt) {
      const nextSel: Selection = {
        anchor: pt,
        focus: pt,
        kind: 'text',
        ...(slotRootKey !== 'main' ? { root: slotRootKey } : {}),
      };
      const slotEditor = resolveEditorForRoot(
        editor,
        slotRootKey === 'main' ? undefined : slotRootKey
      );
      slotEditor.tx(
        (tx) => {
          tx.setSelection(nextSel);
        },
        { origin: 'input:content-root-chrome', save: false }
      );
      saveRootSelection(editor, slotRootKey, nextSel);
      writeSelectionToMountedEditable(
        slotEditor,
        slotRootKey,
        slotEditable,
        nextSel
      );
    }
  };

  el.addEventListener('copy', onCrossRootCopy, true);
  el.addEventListener('cut', onCrossRootCut, true);
  el.addEventListener('paste', onCrossRootPaste, true);
  el.addEventListener('keydown', onCrossRootKeyDown, true);
  el.addEventListener('beforeinput', onCrossRootBeforeInput, true);
  el.addEventListener('mousedown', onCrossRootPointerDown, true);
  el.addEventListener('mousedown', onContentRootOwnerChromeMouseDown, true);
  const winForCrossRoot = el.ownerDocument.defaultView;
  winForCrossRoot?.addEventListener(
    'pointermove',
    onCrossRootPointerMove,
    true
  );
  winForCrossRoot?.addEventListener('pointerup', finishCrossRootDrag, true);
  winForCrossRoot?.addEventListener('pointercancel', finishCrossRootDrag, true);
  winForCrossRoot?.addEventListener('blur', finishCrossRootDrag);
  el.ownerDocument.addEventListener(
    'selectionchange',
    onCrossRootSelectionChange,
    true
  );

  if (
    readProjectedViewSelection(editor) ||
    getModelOwnedSelectAllRoot(editor)
  ) {
    syncViewSelectionOverlay();
  }

  const handleCrossRootCommit = (
    commit: Commit,
    selNow: ReturnType<Editor['read']['selection']>,
    getSavedEditableSelection: () => Selection | null,
    setSavedEditableSelection: (next: Selection | null) => void
  ) => {
    const commitOrigin = commit.meta?.origin ?? '';
    const isHistoryCommit =
      commitOrigin === 'history:undo' || commitOrigin === 'history:redo';
    const historyModel = unwrapModelEditorForRootFocus(editor);
    let savedEditableSelection = getSavedEditableSelection();
    // Clear model-owned select-all marker once selection changes away from full-root select-all
    if (commit.selectionChanged || commit.docChanged) {
      const isRestoredHistoryViewSelCommit =
        commitOrigin === 'history:undo' &&
        RESTORED_HISTORY_VIEW_SEL_VERSION.get(historyModel) === commit.version;
      if (
        getModelOwnedSelectAllRoot(editor) &&
        commitOrigin !== 'input:selectAll'
      ) {
        setModelOwnedSelectAllRoot(editor, null);
        if (!isRestoredHistoryViewSelCommit) {
          writeProjectedViewSelection(editor, null);
        }
        syncViewSelectionOverlay();
      }
      if (
        commit.selectionChanged &&
        commitOrigin !== 'input:shiftClick' &&
        commitOrigin !== 'input:selectAll' &&
        !commitOrigin.startsWith('input:crossRoot') &&
        !isRestoredHistoryViewSelCommit
      ) {
        const curVs = readProjectedViewSelection(editor);
        if (curVs && !curVs.viewportBacked) {
          writeProjectedViewSelection(editor, null);
        }
      }
    }

    const selRootKey = selNow ? (selNow.root ?? 'main') : null;
    const isContentRootHistoryJump = Boolean(
      selRootKey &&
      (selRootKey !== 'main'
        ? findChildRootOwnerInEditor(editor, selRootKey) !== null
        : viewRootKey !== 'main' &&
          (el.hasAttribute('data-editor-owner-root') ||
            findChildRootOwnerInEditor(editor, viewRootKey, el) !== null))
    );
    const createdRoots = new Set<string>();
    const deletedRoots = new Set<string>();
    const forkRootMap = new Map<string, string>();
    for (const step of commit.steps) {
      if (step.kind === 'rootOp') {
        if (step.op === 'create') createdRoots.add(step.root);
        else if (step.op === 'delete') deletedRoots.add(step.root);
      } else if (step.kind === 'setProps') {
        const prevRoots = step.prev?.childRoots;
        const nextRoots = step.next?.childRoots;
        if (
          prevRoots &&
          typeof prevRoots === 'object' &&
          !Array.isArray(prevRoots) &&
          nextRoots &&
          typeof nextRoots === 'object' &&
          !Array.isArray(nextRoots)
        ) {
          for (const [slotName, nextVal] of Object.entries(
            nextRoots as Record<string, unknown>
          )) {
            const prevVal = Object.hasOwn(prevRoots, slotName)
              ? (prevRoots as Record<string, unknown>)[slotName]
              : undefined;
            if (
              typeof prevVal === 'string' &&
              typeof nextVal === 'string' &&
              prevVal !== nextVal
            ) {
              forkRootMap.set(prevVal, nextVal);
            }
          }
        }
      }
    }
    if (createdRoots.size === 1 && deletedRoots.size === 1) {
      const [onlyCreated] = createdRoots;
      const [onlyDeleted] = deletedRoots;
      if (!forkRootMap.has(onlyDeleted)) {
        forkRootMap.set(onlyDeleted, onlyCreated);
      }
    }
    const hasRootForkStep = createdRoots.size > 0 || deletedRoots.size > 0;

    const restoreFocusToSelectionRoot = (targetRootKey: string) => {
      if (!selNow) return;
      const preferredByRoot =
        LAST_FOCUSED_EDITABLE_BY_ROOT.get(historyModel)?.get(targetRootKey) ??
        null;
      const focusedCopy = getFocusedContentRootCopy(editor);
      let preferredOwner: FocusedContentRootCopyRecord | null = null;
      if (focusedCopy) {
        const remappedOwnerRoot =
          focusedCopy.ownerRoot !== undefined
            ? (forkRootMap.get(focusedCopy.ownerRoot) ?? focusedCopy.ownerRoot)
            : undefined;
        const remappedChildRoot =
          focusedCopy.childRoot !== undefined
            ? (forkRootMap.get(focusedCopy.childRoot) ?? focusedCopy.childRoot)
            : undefined;
        if (focusedCopy.childRoot === targetRootKey) {
          preferredOwner =
            remappedOwnerRoot !== focusedCopy.ownerRoot
              ? { ...focusedCopy, ownerRoot: remappedOwnerRoot }
              : focusedCopy;
        } else if (
          remappedChildRoot === targetRootKey &&
          (!preferredByRoot || !preferredByRoot.isConnected)
        ) {
          preferredOwner = {
            ...focusedCopy,
            childRoot: targetRootKey,
            ownerRoot: remappedOwnerRoot,
          };
        }
      }

      if (
        preferredByRoot &&
        preferredByRoot.isConnected &&
        (preferredByRoot.getAttribute('data-editor-root') ?? 'main') !==
          targetRootKey
      ) {
        // The target editable is about to update its `root` prop in-place on the next React commit.
        PENDING_HISTORY_FOCUS_RESTORE.set(historyModel, {
          ...(preferredOwner?.ownerPath
            ? { ownerPath: preferredOwner.ownerPath }
            : {}),
          ...(preferredOwner?.ownerRoot
            ? { ownerRoot: preferredOwner.ownerRoot }
            : {}),
          ...(preferredOwner?.slot ? { slot: preferredOwner.slot } : {}),
          rootKey: targetRootKey,
          targetEl: preferredByRoot,
        });
        return;
      }

      let targetEl = getPreferredMountedRootEditable(
        editor,
        targetRootKey,
        preferredOwner
      );
      if (
        targetEl &&
        preferredOwner?.ownerPath &&
        preferredOwner.ownerPath.length > 0
      ) {
        const targetIdent = readEditableOwnerIdentity(
          editor,
          targetEl,
          targetRootKey
        );
        const ownerRootMatch =
          !preferredOwner.ownerRoot ||
          targetIdent?.ownerRoot === preferredOwner.ownerRoot;
        const ownerPathMatch = Boolean(
          targetIdent &&
          pathEquals(targetIdent.ownerPath, preferredOwner.ownerPath)
        );
        if (
          !ownerRootMatch ||
          !ownerPathMatch ||
          (targetEl.getAttribute('data-editor-root') ?? 'main') !==
            targetRootKey
        ) {
          targetEl = null;
        }
      }
      if (targetEl && targetEl.isConnected) {
        PENDING_HISTORY_FOCUS_RESTORE.delete(historyModel);
        const targetEditor = resolveEditorForRoot(
          editor,
          targetRootKey === 'main' ? undefined : targetRootKey
        );
        const applyFocus = () => {
          if (getContractDisposed() || !targetEl.isConnected) return;
          const latestSel = targetEditor.read.selection();
          if (!latestSel || (latestSel.root ?? 'main') !== targetRootKey) {
            return;
          }
          recordFocusedRootEditable(editor, targetRootKey, targetEl);
          targetEl.focus({ preventScroll: true });
          writeSelectionToMountedEditable(
            targetEditor,
            targetRootKey,
            targetEl,
            latestSel
          );
        };
        applyFocus();
        queueMicrotask(applyFocus);
      } else {
        PENDING_HISTORY_FOCUS_RESTORE.set(historyModel, {
          ...(preferredOwner?.ownerPath
            ? { ownerPath: preferredOwner.ownerPath }
            : {}),
          ...(preferredOwner?.ownerRoot
            ? { ownerRoot: preferredOwner.ownerRoot }
            : {}),
          ...(preferredOwner?.slot ? { slot: preferredOwner.slot } : {}),
          rootKey: targetRootKey,
          targetEl: null,
        });
      }
    };

    if (
      isHistoryCommit &&
      isOwnFocusedEditable(el) &&
      selNow &&
      selRootKey &&
      selRootKey !== viewRootKey
    ) {
      if (isContentRootHistoryJump) {
        restoreFocusToSelectionRoot(selRootKey);
      } else if (!commitTouchesRoot(commit, viewRootKey)) {
        const savedForFocused = getSavedRootSelection(editor, viewRootKey);
        const clamped = clampSelectionToRoot(
          editor,
          viewRootKey,
          savedForFocused
        );
        if (clamped) {
          editor.tx(
            (tx) => {
              tx.setSelection(clamped);
            },
            { origin: 'history:preserve-root-selection', save: false }
          );
          writeSelectionToMountedEditable(editor, viewRootKey, el, clamped);
        }
      }
    } else if (
      hasRootForkStep &&
      normViewRoot === undefined &&
      selNow &&
      selRootKey &&
      selRootKey !== 'main'
    ) {
      const activeEl = el.ownerDocument.activeElement;
      const activeIsInteractiveControl = Boolean(
        activeEl instanceof Element &&
        activeEl.closest('button, input, textarea, select, a, [role="button"]')
      );
      const selIsNewlyCreatedRoot = createdRoots.has(selRootKey);
      if (!activeIsInteractiveControl || selIsNewlyCreatedRoot) {
        queueMicrotask(() => {
          if (getContractDisposed()) return;
          const latestSel = editor.read.selection();
          if (!latestSel || (latestSel.root ?? 'main') !== selRootKey) {
            return;
          }
          const curActive = el.ownerDocument.activeElement;
          const alreadyFocusedInTarget = Boolean(
            curActive instanceof HTMLElement &&
            curActive.getAttribute('data-editor') === 'true' &&
            (curActive.getAttribute('data-editor-root') ?? 'main') ===
              selRootKey
          );
          if (!alreadyFocusedInTarget) {
            restoreFocusToSelectionRoot(selRootKey);
          }
        });
      }
    } else if (
      (commit.selectionChanged || commit.docChanged) &&
      selNow &&
      (selNow.root ?? 'main') === viewRootKey
    ) {
      saveRootSelection(editor, viewRootKey, selNow);
    }
    if (isOwnFocusedEditable(el)) {
      if (selNow && (selNow.root ?? 'main') === viewRootKey) {
        savedEditableSelection = selNow;
      }
    } else if (
      commit.docChanged &&
      commit.steps.length > 0 &&
      savedEditableSelection &&
      savedEditableSelection.kind === 'text'
    ) {
      let rebased: Selection | null = savedEditableSelection;
      for (const step of commit.steps) {
        if (!rebased) break;
        rebased = mapSelection(rebased, step);
      }
      if (rebased && rebased.kind === 'text') {
        savedEditableSelection = rebased;
      }
    }
    setSavedEditableSelection(savedEditableSelection);
  };

  return {
    cleanup: () => {
      el.removeEventListener('copy', onCrossRootCopy, true);
      el.removeEventListener('cut', onCrossRootCut, true);
      el.removeEventListener('paste', onCrossRootPaste, true);
      el.removeEventListener('keydown', onCrossRootKeyDown, true);
      el.removeEventListener('beforeinput', onCrossRootBeforeInput, true);
      el.removeEventListener('mousedown', onCrossRootPointerDown, true);
      el.removeEventListener(
        'mousedown',
        onContentRootOwnerChromeMouseDown,
        true
      );
      winForCrossRoot?.removeEventListener(
        'pointermove',
        onCrossRootPointerMove,
        true
      );
      winForCrossRoot?.removeEventListener(
        'pointerup',
        finishCrossRootDrag,
        true
      );
      winForCrossRoot?.removeEventListener(
        'pointercancel',
        finishCrossRootDrag,
        true
      );
      winForCrossRoot?.removeEventListener('blur', finishCrossRootDrag);
      el.ownerDocument.removeEventListener(
        'selectionchange',
        onCrossRootSelectionChange,
        true
      );
      clearViewSelectionOverlay();
      unsubViewSelection();
    },
    clearViewSelectionOverlay,
    handleCrossRootCommit,
    syncViewSelectionOverlay,
  };
}

const FORWARDED_DOM_PORT_READONLY_GETTER = new WeakMap<object, () => boolean>();

export function setupCrossRootDomPortBridges(ctx: {
  readonly editor: Editor;
  readonly effectiveReadOnlyRef: React.RefObject<boolean>;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly handle: MountedEditorHandle;
  readonly normViewRoot: string | undefined;
  readonly root: string | undefined;
  readonly viewRootKey: string;
}): () => void {
  const {
    editor,
    effectiveReadOnlyRef,
    el,
    getContractDisposed,
    handle,
    normViewRoot,
    root,
    viewRootKey,
  } = ctx;

  const resolveLocalEventRange = (rawEvent: unknown): Selection | null => {
    const ev = rawEvent as {
      readonly clientX?: unknown;
      readonly clientY?: unknown;
      readonly target?: unknown;
    } | null;
    const toRootedRange = (pt: Point): Selection => {
      const rooted: Point =
        normViewRoot !== undefined ? { ...pt, root: normViewRoot } : pt;
      return {
        anchor: rooted,
        focus: rooted,
        kind: 'text',
        ...(normViewRoot !== undefined ? { root: normViewRoot } : {}),
      };
    };
    const getLocalBlock = (idx: number) =>
      editor.read.blockAt(idx, normViewRoot);
    const hasCoords =
      typeof ev?.clientX === 'number' &&
      typeof ev?.clientY === 'number' &&
      Number.isFinite(ev.clientX) &&
      Number.isFinite(ev.clientY);
    if (hasCoords) {
      const x = ev.clientX;
      const y = ev.clientY;
      const doc = el.ownerDocument;
      const blockCount = editor.read.blockCount(normViewRoot);
      let blockAtYIdx = -1;
      let blockAtYEl: HTMLElement | null = null;
      let firstIdx = -1;
      let firstEl: HTMLElement | null = null;
      let firstTop = Number.POSITIVE_INFINITY;
      let lastIdx = -1;
      let lastEl: HTMLElement | null = null;
      let lastBottom = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < blockCount; i += 1) {
        const bEl = handle.getBlockElement(i);
        if (!bEl || !bEl.isConnected) continue;
        const bRect = bEl.getBoundingClientRect();
        if (bRect.height <= 0 && bRect.width <= 0) continue;
        if (firstIdx === -1) {
          firstIdx = i;
          firstEl = bEl;
          firstTop = bRect.top;
        }
        lastIdx = i;
        lastEl = bEl;
        lastBottom = bRect.bottom;
        if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
          blockAtYIdx = i;
          blockAtYEl = bEl;
          break;
        }
      }
      if (blockAtYIdx === -1) {
        if (firstEl && y < firstTop) {
          blockAtYIdx = firstIdx;
          blockAtYEl = firstEl;
        } else if (lastEl && y > lastBottom) {
          blockAtYIdx = lastIdx;
          blockAtYEl = lastEl;
        }
      }
      let probeX = x;
      let lineMinLeft: number | null = null;
      const blockNode = blockAtYIdx >= 0 ? getLocalBlock(blockAtYIdx) : null;
      const isNonVoidBlock = Boolean(
        blockNode &&
        isElementNode(blockNode) &&
        !editor.kit.schema.isVoid(blockNode.type)
      );
      if (blockAtYEl && blockNode && isNonVoidBlock) {
        const lastPt = findLastLeafPoint(
          isElementNode(blockNode) ? blockNode.children : [blockNode],
          [blockAtYIdx]
        ) ?? { offset: 0, path: [blockAtYIdx, 0] };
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
            return toRootedRange(lastPt);
          }
          const bRect = blockAtYEl.getBoundingClientRect();
          probeX = Math.max(bRect.left + 1, lineMaxRight - 1);
        }
      }
      const docAny = doc as Document & {
        caretPositionFromPoint?: (
          cx: number,
          cy: number
        ) => { readonly offset: number; readonly offsetNode: Node } | null;
      };
      let domNode: Node | null = null;
      let domOff = 0;
      if (typeof docAny.caretPositionFromPoint === 'function') {
        const pos = docAny.caretPositionFromPoint(probeX, y);
        if (pos?.offsetNode && el.contains(pos.offsetNode)) {
          domNode = pos.offsetNode;
          domOff = pos.offset;
        }
      }
      if (!domNode) {
        const caretRangeFromPointFn = readLegacyCaretRangeFromPoint(doc);
        const r = caretRangeFromPointFn?.call(doc, probeX, y) ?? null;
        if (r?.startContainer && el.contains(r.startContainer)) {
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
                  el,
                  getLocalBlock,
                  nextSib,
                  0,
                  blockAtYIdx >= 0 ? blockAtYIdx : undefined
                )
              : null;
            const fallbackLast = findLastLeafPoint(
              isElementNode(blockNode) ? blockNode.children : [blockNode],
              [blockAtYIdx]
            ) ?? { offset: 0, path: [blockAtYIdx, 0] };
            return toRootedRange(nextPt ?? fallbackLast);
          }
        }
        const resolved = fromDOMPoint(
          el,
          getLocalBlock,
          domNode,
          domOff,
          blockAtYIdx >= 0 ? blockAtYIdx : undefined
        );
        if (resolved) return toRootedRange(resolved);
      }
      if (blockNode && blockAtYIdx >= 0) {
        const childrenOfBlock = isElementNode(blockNode)
          ? blockNode.children
          : [blockNode];
        const edgePt =
          lineMinLeft !== null && x <= lineMinLeft
            ? {
                offset: 0,
                path: findFirstLeafPath(childrenOfBlock, [blockAtYIdx]) ?? [
                  blockAtYIdx,
                  0,
                ],
              }
            : (findLastLeafPoint(childrenOfBlock, [blockAtYIdx]) ?? {
                offset: 0,
                path: [blockAtYIdx, 0],
              });
        return toRootedRange(edgePt);
      }
    }
    const targetNode = ev?.target instanceof Node ? ev.target : null;
    if (targetNode && el.contains(targetNode)) {
      const resolved = fromDOMPoint(el, getLocalBlock, targetNode, 0);
      if (resolved) return toRootedRange(resolved);
    }
    return null;
  };
  RESOLVE_EVENT_RANGE_BY_EDITABLE.set(el, resolveLocalEventRange);

  const domPortObj = editor.getPort(DOMHostPort) as
    | Record<string, unknown>
    | undefined;
  const origFindEventRange = domPortObj?.findEventRange as
    | ((event: unknown) => unknown)
    | undefined;
  const origResolveEventRange = domPortObj?.resolveEventRange as
    | ((event: unknown) => unknown)
    | undefined;
  const delegateEventRange = (
    origFn: (event: unknown) => unknown,
    rawEvent: unknown
  ) => {
    const target = (rawEvent as { readonly target?: unknown } | null)?.target;
    if (target instanceof Node) {
      const targetEl =
        target instanceof Element ? target : target.parentElement;
      const targetEditable =
        targetEl?.closest<HTMLElement>('[data-editor="true"]') ?? null;
      if (targetEditable && targetEditable !== el) {
        const resolver = RESOLVE_EVENT_RANGE_BY_EDITABLE.get(targetEditable);
        if (resolver) return resolver(rawEvent);
      }
    }
    return origFn(rawEvent);
  };
  if (domPortObj && origFindEventRange) {
    domPortObj.findEventRange = (rawEvent: unknown) =>
      delegateEventRange(origFindEventRange, rawEvent);
  }
  if (domPortObj && origResolveEventRange) {
    domPortObj.resolveEventRange = (rawEvent: unknown) =>
      delegateEventRange(origResolveEventRange, rawEvent);
  }
  const parentEditorOfView = (editor as { readonly editor?: Editor }).editor;
  const isProjectedView =
    typeof editor.read.view.isProjected === 'function'
      ? Boolean(editor.read.view.isProjected())
      : false;
  const parentSessionForDomPort =
    parentEditorOfView &&
    parentEditorOfView !== editor &&
    (root === undefined || root === 'main') &&
    !isProjectedView
      ? (parentEditorOfView.getSession() as {
          readonly getPort?: (
            token: typeof DOMHostPort
          ) => { readonly isReadOnly?: () => boolean } | undefined;
          readonly replacePort?: (
            token: typeof DOMHostPort,
            impl: unknown
          ) => void;
          readonly unregisterPort?: (
            token: typeof DOMHostPort,
            impl: unknown
          ) => void;
        })
      : null;
  let forwardedParentDomPort: object | null = null;
  if (
    parentSessionForDomPort &&
    domPortObj &&
    typeof parentSessionForDomPort.getPort === 'function' &&
    typeof parentSessionForDomPort.replacePort === 'function'
  ) {
    const existingParentPort = parentSessionForDomPort.getPort(DOMHostPort);
    const existingParentReadOnly = Boolean(
      existingParentPort?.isReadOnly?.() ||
      (existingParentPort &&
        typeof existingParentPort === 'object' &&
        FORWARDED_DOM_PORT_READONLY_GETTER.get(existingParentPort)?.())
    );
    if (
      !existingParentPort ||
      (existingParentReadOnly && !effectiveReadOnlyRef.current)
    ) {
      forwardedParentDomPort = new Proxy(domPortObj, {
        get(target, prop) {
          if (prop === 'isReadOnly') return () => false;
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      FORWARDED_DOM_PORT_READONLY_GETTER.set(
        forwardedParentDomPort,
        () => effectiveReadOnlyRef.current
      );
      parentSessionForDomPort.replacePort(DOMHostPort, forwardedParentDomPort);
    }
  }

  // Consume pending history/fork focus restore if this PlateView just switched to the target root
  // Consume pending history/fork focus restore if this PlateView just switched to the target root
  const pendingRestoreModel = unwrapModelEditorForRootFocus(editor);
  const pendingRestore = PENDING_HISTORY_FOCUS_RESTORE.get(pendingRestoreModel);
  if (pendingRestore && pendingRestore.rootKey === viewRootKey) {
    const matchesEl =
      pendingRestore.targetEl === el ||
      (!pendingRestore.targetEl &&
        (!pendingRestore.ownerPath ||
          (() => {
            const ident = readEditableOwnerIdentity(editor, el, viewRootKey);
            return Boolean(
              ident && pathEquals(ident.ownerPath, pendingRestore.ownerPath)
            );
          })()));
    if (matchesEl) {
      PENDING_HISTORY_FOCUS_RESTORE.delete(pendingRestoreModel);
      queueMicrotask(() => {
        if (getContractDisposed() || !el.isConnected) return;
        const latestSel = editor.read.selection();
        if (latestSel && (latestSel.root ?? 'main') === viewRootKey) {
          recordFocusedRootEditable(editor, viewRootKey, el);
          el.focus({ preventScroll: true });
          writeSelectionToMountedEditable(editor, viewRootKey, el, latestSel);
        }
      });
    }
  }

  return () => {
    if (domPortObj) {
      if (origFindEventRange) domPortObj.findEventRange = origFindEventRange;
      if (origResolveEventRange) {
        domPortObj.resolveEventRange = origResolveEventRange;
      }
    }
    if (forwardedParentDomPort && parentSessionForDomPort) {
      parentSessionForDomPort.unregisterPort?.(
        DOMHostPort,
        forwardedParentDomPort
      );
    }
    if (RESOLVE_EVENT_RANGE_BY_EDITABLE.get(el) === resolveLocalEventRange) {
      RESOLVE_EVENT_RANGE_BY_EDITABLE.delete(el);
    }
  };
}

export function handleMultiViewRootFocus(ctx: {
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly getContractDisposed: () => boolean;
  readonly getSavedEditableSelection: () => Selection | null;
  readonly pointerDownInEditable: boolean;
  readonly setSavedEditableSelection: (next: Selection | null) => void;
  readonly viewRootKey: string;
}): void {
  const {
    editor,
    el,
    getContractDisposed,
    getSavedEditableSelection,
    pointerDownInEditable,
    setSavedEditableSelection,
    viewRootKey,
  } = ctx;
  const pointerDownInEditableRef = { current: pointerDownInEditable };
  let savedEditableSelection = getSavedEditableSelection();
  const isSharedRootMultiView = (): boolean => {
    const model = unwrapModelEditorForRootFocus(editor);
    return (MOUNTED_ROOT_EDITABLES.get(model)?.get(viewRootKey)?.size ?? 0) > 1;
  };
  if (
    !pointerDownInEditableRef.current &&
    savedEditableSelection &&
    savedEditableSelection.kind === 'text' &&
    isSharedRootMultiView()
  ) {
    const clamped = clampSelectionToRoot(
      editor,
      viewRootKey,
      savedEditableSelection
    );
    if (clamped && clamped.kind === 'text') {
      const curSel = editor.read.selection();
      const differs =
        !curSel ||
        curSel.kind !== 'text' ||
        (curSel.root ?? 'main') !== viewRootKey ||
        !pathEquals(curSel.anchor.path, clamped.anchor.path) ||
        curSel.anchor.offset !== clamped.anchor.offset ||
        !pathEquals(curSel.focus.path, clamped.focus.path) ||
        curSel.focus.offset !== clamped.focus.offset;
      if (differs) {
        editor.tx(
          (tx) => {
            tx.setSelection(clamped);
          },
          { origin: 'dom:view-focus-restore', save: false }
        );
      }
      writeSelectionToMountedEditable(editor, viewRootKey, el, clamped);
      savedEditableSelection = clamped;
    }
  } else if (!pointerDownInEditableRef.current) {
    const curSel = editor.read.selection();
    if (
      curSel &&
      curSel.kind === 'text' &&
      (curSel.root ?? 'main') === viewRootKey
    ) {
      const isExpanded =
        !pathEquals(curSel.anchor.path, curSel.focus.path) ||
        curSel.anchor.offset !== curSel.focus.offset;
      const domSel = el.ownerDocument.getSelection();
      const domInThisEditable = Boolean(
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode &&
        el.contains(domSel.anchorNode) &&
        el.contains(domSel.focusNode)
      );
      if (
        (isExpanded && (!domInThisEditable || domSel?.isCollapsed)) ||
        !domInThisEditable
      ) {
        writeSelectionToMountedEditable(editor, viewRootKey, el, curSel);
        if (isExpanded) {
          queueMicrotask(() => {
            if (getContractDisposed() || !isOwnFocusedEditable(el)) return;
            const latestSel = editor.read.selection();
            if (
              latestSel &&
              latestSel.kind === 'text' &&
              (latestSel.root ?? 'main') === viewRootKey &&
              (!pathEquals(latestSel.anchor.path, latestSel.focus.path) ||
                latestSel.anchor.offset !== latestSel.focus.offset)
            ) {
              const liveDomSel = el.ownerDocument.getSelection();
              if (
                !liveDomSel ||
                liveDomSel.rangeCount === 0 ||
                liveDomSel.isCollapsed ||
                !liveDomSel.anchorNode ||
                !el.contains(liveDomSel.anchorNode)
              ) {
                writeSelectionToMountedEditable(
                  editor,
                  viewRootKey,
                  el,
                  latestSel
                );
              }
            }
          });
        }
      }
    }
  }
  setSavedEditableSelection(savedEditableSelection);
}

export function focusMultiRootOrNode(ctx: {
  readonly activateLazyWidgetsAtSelection: () => void;
  readonly domPortObj: Record<string, unknown>;
  readonly editor: Editor;
  readonly el: HTMLDivElement;
  readonly focusOpts?: {
    readonly preventScroll?: boolean;
    readonly root?: string;
  };
  readonly isSubView: boolean;
  readonly nodeSelectionFocus: PlateViewProps['nodeSelectionFocus'];
  readonly origPortFocus: (opts?: {
    readonly preventScroll?: boolean;
    readonly root?: string;
  }) => boolean;
  readonly viewRootKey: string;
}): boolean {
  const {
    activateLazyWidgetsAtSelection,
    domPortObj,
    editor,
    el,
    focusOpts,
    isSubView,
    origPortFocus,
    viewRootKey,
  } = ctx;
  let capturedFocusFn:
    | ((opts?: {
        readonly preventScroll?: boolean;
        readonly root?: string;
      }) => boolean)
    | null = null;
  const targetPort: {
    focus?: (opts?: {
      readonly preventScroll?: boolean;
      readonly root?: string;
    }) => boolean;
  } = {};
  const focusEditableWithSuppress = (
    targetEl: HTMLElement | null,
    selRoot: string,
    selToRestore: Selection | null,
    focusAction: () => boolean
  ): boolean => {
    const suppressEls =
      targetEl && targetEl !== el
        ? [targetEl, el]
        : targetEl
          ? [targetEl]
          : [el];
    const releaseSuppress = acquireVirtualHideSuppress(suppressEls);
    let focused = false;
    try {
      focused = focusAction();
      if (targetEl && targetEl.isConnected) {
        recordFocusedRootEditable(editor, selRoot, targetEl);
        notifyRootFocusListeners(editor);
        if (selToRestore && selToRestore.kind === 'text') {
          writeSelectionToMountedEditable(
            editor,
            selRoot,
            targetEl,
            selToRestore
          );
        }
      }
    } finally {
      releaseSuppress();
    }
    return focused;
  };
  capturedFocusFn = (callFocusOpts) => {
    if (isSubView) {
      return origPortFocus(callFocusOpts);
    }
    const reqRoot =
      callFocusOpts && typeof callFocusOpts.root === 'string'
        ? callFocusOpts.root
        : undefined;
    const curSel = editor.read.selection();
    const selRootKey = curSel ? (curSel.root ?? 'main') : null;
    const targetRootKey = reqRoot ?? selRootKey ?? viewRootKey;
    const targetEditable =
      targetRootKey === viewRootKey
        ? el
        : getMountedRootEditable(editor, targetRootKey);
    const targetSel =
      curSel && selRootKey === targetRootKey
        ? curSel
        : getSavedRootSelection(editor, targetRootKey);
    const nsf = targetEditable
      ? NODE_SELECTION_FOCUS_BY_EDITABLE.get(targetEditable)?.()
      : null;
    const useNodeFocus =
      Boolean(nsf && nsf.isConnected) &&
      ((curSel?.kind === 'node' && selRootKey === targetRootKey) ||
        (targetEditable?.getAttribute('data-editor-root-structure') === 'set' &&
          (!curSel || curSel.kind !== 'text' || selRootKey !== targetRootKey)));
    if (useNodeFocus && nsf) {
      nsf.focus({ preventScroll: callFocusOpts?.preventScroll ?? true });
      if (targetEditable) {
        recordFocusedRootEditable(editor, targetRootKey, targetEditable);
      }
      notifyRootFocusListeners(editor);
      const active = el.ownerDocument.activeElement;
      return active === nsf || nsf.contains(active);
    }
    activateLazyWidgetsAtSelection();
    if (targetRootKey !== viewRootKey) {
      const targetView = getMountedRootView(editor, targetRootKey);
      const targetDomPort = targetView?.getPort(DOMHostPort) as
        | {
            readonly focus?: (opts?: {
              readonly preventScroll?: boolean;
              readonly root?: string;
            }) => boolean;
          }
        | undefined;
      const targetFocus = targetDomPort?.focus;
      if (
        targetDomPort &&
        targetDomPort !== domPortObj &&
        typeof targetFocus === 'function'
      ) {
        return focusEditableWithSuppress(
          targetEditable,
          targetRootKey,
          targetSel,
          () =>
            targetFocus.call(targetDomPort, {
              ...callFocusOpts,
              root: targetRootKey,
            })
        );
      }
      if (targetEditable && targetEditable.isConnected) {
        return focusEditableWithSuppress(
          targetEditable,
          targetRootKey,
          targetSel,
          () => {
            targetEditable.focus({
              preventScroll: callFocusOpts?.preventScroll ?? false,
            });
            const active = targetEditable.ownerDocument.activeElement;
            return Boolean(
              active &&
              (active === targetEditable || targetEditable.contains(active))
            );
          }
        );
      }
      return focusEditableWithSuppress(
        targetEditable,
        targetRootKey,
        targetSel,
        () =>
          origPortFocus({
            ...callFocusOpts,
            root: targetRootKey,
          })
      );
    }
    return focusEditableWithSuppress(el, viewRootKey, targetSel, () =>
      origPortFocus(callFocusOpts)
    );
  };
  void targetPort;
  return capturedFocusFn
    ? capturedFocusFn(focusOpts)
    : origPortFocus(focusOpts);
}
