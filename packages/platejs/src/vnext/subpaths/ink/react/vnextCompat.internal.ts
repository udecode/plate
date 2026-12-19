import { useEffect } from 'react';

import { subscribeEditorViewState as coreSubscribeEditorViewState } from '../../../core';
import {
  clearDOMSelection,
  isComposingKeyEvent as domIsComposingKeyEvent,
} from '../../../dom';
import {
  captureTextQuoteAnchor,
  type EditorCommit,
  type EditorCoreStateView,
  type EditorDocumentValue,
  type EditorUpdatePolicy,
  type Element,
  ElementApi,
  getActiveEditorUpdateId,
  getEditorCommitValue,
  getInternalEditorRuntimeOwner,
  getRecordSetVersion,
  getSnapshotVersion,
  getValueRecords,
  type InkSchemaLike,
  isEditorDraftView,
  isElementNode,
  isProposeOnlyView,
  isRelativeAnchorOffset,
  isTextNode,
  type Node,
  NodeApi,
  type NodeEntry,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  type EditorRange as Range,
  RangeApi,
  readAuthoredChangeBridge,
  readCommitNodeKeys,
  readCommitPaths,
  readEditorAuthor,
  readEditorSyncAccess,
  readRecord,
  readShownDocument,
  readShownElementById,
  readShownPreview,
  readShownRecords,
  type RecordSetVersion,
  recordSetChanges,
  type RelativeAnchorOffset,
  relocateTextQuoteAnchor,
  type RuntimeAnyEditor,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
  SelectionApi,
  type Step,
  type Text,
  TextApi,
  type TextQuoteAnchor,
  type TextQuoteSelector,
  type Transaction,
  withStoredAuthoredRead,
} from '../../../features/ink/headlessCompat.internal';
import {
  type AnchorGeometry,
  type Editor,
  HistoryPlugin,
  type LineBox,
  type LineBoxAnchors,
  measureLineBoxAnchors,
  measureRangeAnchors,
  type RangeAnchorGeometry,
  requestMeasure,
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  useViewStore,
  type ViewportRect,
  type WrapContentProps,
} from '../../react';

export {
  captureTextQuoteAnchor,
  ElementApi,
  getActiveEditorUpdateId,
  getEditorCommitValue,
  getInternalEditorRuntimeOwner,
  getRecordSetVersion,
  getSnapshotVersion,
  getValueRecords,
  HistoryPlugin,
  isEditorDraftView,
  isElementNode,
  isProposeOnlyView,
  isRelativeAnchorOffset,
  isTextNode,
  measureLineBoxAnchors,
  measureRangeAnchors,
  NodeApi,
  PathApi,
  RangeApi,
  readAuthoredChangeBridge,
  readCommitNodeKeys,
  readCommitPaths,
  readEditorAuthor,
  readEditorSyncAccess,
  readRecord,
  readShownDocument,
  readShownElementById,
  readShownPreview,
  readShownRecords,
  recordSetChanges,
  relocateTextQuoteAnchor,
  requestMeasure,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
  SelectionApi,
  TextApi,
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  useViewStore,
  withStoredAuthoredRead,
};

export type {
  AnchorGeometry,
  Editor,
  EditorCommit,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorUpdatePolicy,
  Element,
  InkSchemaLike,
  LineBox,
  LineBoxAnchors,
  Node,
  NodeEntry,
  NodeKey,
  Path,
  Point,
  Range,
  RangeAnchorGeometry,
  RecordSetVersion,
  RelativeAnchorOffset,
  RuntimeAnyEditor,
  Step,
  Text,
  TextQuoteAnchor,
  TextQuoteSelector,
  Transaction,
  ViewportRect,
  WrapContentProps,
};

export type InlineReplaceDecoration<TContent = unknown> = Readonly<{
  anchor?: Point;
  attributes?: Readonly<Record<string, unknown>>;
  content?: TContent;
  focus?: Point;
  key?: string;
  kind?: string;
  range?: Range;
  render?: () => TContent;
  value?: unknown;
  [key: string]: unknown;
}>;

export const isComposingKeyEvent = (
  event:
    | KeyboardEvent
    | {
        readonly isComposing?: boolean;
        readonly key?: string;
        readonly keyCode?: number;
        readonly nativeEvent?: KeyboardEvent;
      },
  editorOrComposing?: RuntimeAnyEditor | boolean
): boolean => {
  const native =
    'nativeEvent' in event && event.nativeEvent ? event.nativeEvent : event;
  const isComposing =
    typeof editorOrComposing === 'boolean'
      ? editorOrComposing
      : Boolean(
          (
            editorOrComposing?.api?.dom as
              | { readonly isComposing?: () => boolean }
              | undefined
          )?.isComposing?.()
        );

  return domIsComposingKeyEvent(native, isComposing);
};

export const subscribeEditorViewState = (
  editor: RuntimeAnyEditor,
  listener: (change: string) => void
): (() => void) => {
  let prevReadOnly = Boolean(editor.read.view?.isReadOnly?.());
  let prevPreview = readShownPreview(editor);
  let prevProposeOnly = isProposeOnlyView(editor);

  return coreSubscribeEditorViewState(editor, () => {
    const nextReadOnly = Boolean(editor.read.view?.isReadOnly?.());
    const nextPreview = readShownPreview(editor);
    const nextProposeOnly = isProposeOnlyView(editor);

    if (nextReadOnly !== prevReadOnly) {
      prevReadOnly = nextReadOnly;
      listener('readOnly');
    }
    if (nextPreview !== prevPreview || nextProposeOnly !== prevProposeOnly) {
      prevPreview = nextPreview;
      prevProposeOnly = nextProposeOnly;
      listener('authored');
    }
  });
};

export const subscribeSharedEditorViewState = (
  editor: RuntimeAnyEditor,
  kindOrListener: string | ((change: string) => void),
  maybeListener?: (change: string) => void
): (() => void) => {
  const listener =
    typeof kindOrListener === 'function' ? kindOrListener : maybeListener;

  if (!listener) return () => {};

  return subscribeEditorViewState(editor, listener);
};

export const scheduleAfterCommitNotification = (
  editorOrFn: RuntimeAnyEditor | (() => void),
  maybeFn?: () => void
): void => {
  const fn = typeof editorOrFn === 'function' ? editorOrFn : maybeFn;

  if (fn) queueMicrotask(fn);
};

export const clearEditableDOMSelection = (
  editable: HTMLElement | null,
  _options?: Readonly<{ policy?: string }>
): void => {
  if (!editable) return;
  const win = editable.ownerDocument?.defaultView;
  const selection = win?.getSelection?.();

  if (!selection || selection.rangeCount === 0) return;
  const { anchorNode } = selection;

  if (anchorNode && editable.contains(anchorNode)) {
    clearDOMSelection(selection);
  }
};

export const getViewPresentation = (
  _editor: RuntimeAnyEditor
): Readonly<{ reducedMotion: boolean }> => ({
  reducedMotion:
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches,
});

export const readContainerFrameWithScale = (
  element: HTMLElement | null
): Readonly<{
  height: number;
  left: number;
  scaleX: number;
  scaleY: number;
  top: number;
  width: number;
}> | null => {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  const style =
    element.ownerDocument?.defaultView?.getComputedStyle?.(element) ?? null;
  const borderLeft = style ? Number.parseFloat(style.borderLeftWidth) || 0 : 0;
  const borderTop = style ? Number.parseFloat(style.borderTopWidth) || 0 : 0;
  const offsetW = element.offsetWidth;
  const offsetH = element.offsetHeight;
  const scaleX = offsetW > 0 ? rect.width / offsetW : 1;
  const scaleY = offsetH > 0 ? rect.height / offsetH : 1;

  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 1e-4 ||
    scaleY <= 1e-4
  ) {
    return null;
  }

  return {
    height: element.clientHeight || offsetH || rect.height / scaleY,
    left: rect.left + borderLeft * scaleX,
    scaleX,
    scaleY,
    top: rect.top + borderTop * scaleY,
    width: element.clientWidth || offsetW || rect.width / scaleX,
  };
};

const domRectToViewport = (rect: DOMRect | DOMRectReadOnly): ViewportRect => ({
  bottom: rect.bottom,
  height: rect.height,
  left: rect.left,
  right: rect.right,
  top: rect.top,
  width: rect.width,
  x: rect.left,
  y: rect.top,
});

export const measureElementAnchorGeometry = (
  element: HTMLElement,
  containerOrOptions?:
    | HTMLElement
    | Readonly<{ container?: HTMLElement | null }>
    | null
): AnchorGeometry => {
  const container: HTMLElement | null =
    containerOrOptions &&
    typeof containerOrOptions === 'object' &&
    'container' in containerOrOptions
      ? (containerOrOptions.container ?? null)
      : ((containerOrOptions as HTMLElement | null | undefined) ?? null);
  const rect = element.getBoundingClientRect();
  const vp = domRectToViewport(rect);
  const frame = container ? readContainerFrameWithScale(container) : null;
  const scaleX = frame?.scaleX ?? 1;
  const scaleY = frame?.scaleY ?? 1;
  const relLeft = frame ? (rect.left - frame.left) / scaleX : rect.left;
  const relTop = frame ? (rect.top - frame.top) / scaleY : rect.top;
  const relWidth = rect.width / scaleX;
  const relHeight = rect.height / scaleY;
  const relativeRect: ViewportRect = {
    bottom: relTop + relHeight,
    height: relHeight,
    left: relLeft,
    right: relLeft + relWidth,
    top: relTop,
    width: relWidth,
    x: relLeft,
    y: relTop,
  };

  return {
    ...vp,
    boundingRect: vp,
    paddingOriginTop: relTop,
    rects: [vp],
    relativeRect,
    relativeRects: [relativeRect],
    scaleX,
    scaleY,
    viewportRect: vp,
    visible: rect.width > 0 || rect.height > 0,
  };
};

export type AnchorElementTarget =
  | Readonly<{
      blockId?: string;
      id?: string;
      key?: NodeKey;
      kind?: string;
      path?: Path;
    }>
  | string
  | null
  | undefined;

export const normalizeInkNodeKey = (
  editor: Editor,
  rawKey: NodeKey | string | null | undefined
): NodeKey | null => {
  if (rawKey === null || rawKey === undefined || rawKey === '') return null;
  if (typeof rawKey === 'number') return rawKey;
  const entry = editor.read.nodes.get(rawKey as unknown as NodeKey);

  if (entry) {
    const canonical = editor.key(entry[0]);

    if (canonical !== null && canonical !== undefined) return canonical;
  }

  return /^\d+$/.test(rawKey) ? (Number(rawKey) as unknown as NodeKey) : rawKey;
};

export const resolveInkDOMNode = (
  editor: Editor,
  key: NodeKey | string | null | undefined,
  path?: Path,
  editable?: HTMLElement | null
): HTMLElement | null => {
  const root =
    editable ??
    editor.api?.dom?.editable?.() ??
    editor.api?.dom?.root?.() ??
    null;

  if (key !== null && key !== undefined && root instanceof HTMLElement) {
    const keyStr = String(key);
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(keyStr)
        : keyStr;
    const direct =
      root.getAttribute('data-editor-node-key') === keyStr
        ? root
        : (root.querySelector<HTMLElement>(
            `[data-editor-node-key="${escaped}"]`
          ) ??
          root.querySelector<HTMLElement>(`[data-node-key="${escaped}"]`) ??
          root.querySelector<HTMLElement>(`[data-widget-key="${escaped}"]`));

    if (
      direct &&
      (direct === root || direct.closest('[data-editor="true"]') === root)
    ) {
      if (
        direct !== root &&
        (direct.hasAttribute('data-widget-key') ||
          direct.getAttribute('data-editor-widget') === 'element')
      ) {
        const inner = direct.querySelector<HTMLElement>(
          `[data-widget-portal="true"] [data-editor-node="element"][data-editor-node-key="${escaped}"]`
        );

        if (inner && inner.closest('[data-editor="true"]') === root) {
          return inner;
        }
      }

      return direct;
    }
  }

  const targetPath =
    path ??
    (key !== null && key !== undefined
      ? editor.read.nodes.get(key as NodeKey)?.[1]
      : undefined);

  if (targetPath) {
    const resolved = editor.api?.dom?.resolveDOMNode?.(targetPath);

    if (typeof HTMLElement !== 'undefined' && resolved instanceof HTMLElement) {
      return resolved;
    }
  }

  if (key !== null && key !== undefined) {
    const resolved = editor.api?.dom?.resolveDOMNode?.(key);

    if (typeof HTMLElement !== 'undefined' && resolved instanceof HTMLElement) {
      return resolved;
    }
  }

  return null;
};

export const resolveAnchorElement = (
  editor: Editor,
  target: AnchorElementTarget,
  editable?: HTMLElement | null
): HTMLElement | null => {
  if (!target) return null;
  const resolveByKey = (
    key: NodeKey | null | undefined,
    path?: Path
  ): HTMLElement | null => resolveInkDOMNode(editor, key, path, editable);

  if (typeof target === 'string') {
    const found = editor.read.nodes.byId(target);
    const byKey = resolveByKey(found?.key, found?.path);

    if (byKey) return byKey;
    const root = editable ?? editor.api?.dom?.editable?.() ?? null;

    if (!root) return null;
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(target)
        : target;

    return root.querySelector<HTMLElement>(
      `[data-block-id="${escaped}"], [data-node-id="${escaped}"]`
    );
  }

  if (target.key) {
    const el = resolveByKey(target.key, target.path);

    if (el) return el;
  }
  const blockId = target.blockId ?? target.id;

  if (blockId) {
    return resolveAnchorElement(editor, blockId, editable);
  }
  if (target.path) {
    const key = editor.read.key(target.path);

    return resolveByKey(key, target.path);
  }

  return null;
};

type TimelineLike<TSnap = Readonly<{ timeMs: number }>> = Readonly<{
  getSnapshot: () => TSnap;
  subscribe: (listener: (snapshot: TSnap) => void) => () => void;
}>;

export function useTimelineFrame<TSnap = Readonly<{ timeMs: number }>>(
  timeline: TimelineLike<TSnap> | null | undefined,
  onFrame: (snapshot: TSnap) => void
): void {
  useEffect(() => {
    if (!timeline) return undefined;
    onFrame(timeline.getSnapshot());

    return timeline.subscribe((snapshot) => {
      onFrame(snapshot ?? timeline.getSnapshot());
    });
  }, [onFrame, timeline]);
}

const drawOverlayActiveEditors = new WeakMap<object, boolean>();

export const setInkDrawOverlayActive = (
  editor: RuntimeAnyEditor,
  active: boolean
): void => {
  drawOverlayActiveEditors.set(editor, active);
  const editable = editor.api?.dom?.editable?.();

  if (typeof HTMLElement !== 'undefined' && editable instanceof HTMLElement) {
    applyInkFreezeToEditable(
      editable,
      active,
      Boolean(editor.read.view?.isReadOnly?.())
    );
  }
};

export const isInkDrawOverlayActive = (editor: RuntimeAnyEditor): boolean =>
  Boolean(drawOverlayActiveEditors.get(editor));

export const applyInkFreezeToEditable = (
  editable: HTMLElement | null,
  frozen: boolean,
  readOnly: boolean
): void => {
  if (!editable) return;
  const wasFrozen = editable.getAttribute('data-ink-frozen') === 'true';

  if (frozen) {
    editable.setAttribute('data-ink-frozen', 'true');
    editable.setAttribute('data-editor-draw-active', 'true');
    editable.setAttribute('contenteditable', 'false');
  } else {
    editable.removeAttribute('data-ink-frozen');
    editable.removeAttribute('data-editor-draw-active');
    editable.setAttribute('contenteditable', readOnly ? 'false' : 'true');
  }

  if (wasFrozen !== frozen) {
    const EventCtor = editable.ownerDocument?.defaultView?.Event ?? Event;

    editable.dispatchEvent(new EventCtor('editor-dom-freeze-change'));
  }
};
