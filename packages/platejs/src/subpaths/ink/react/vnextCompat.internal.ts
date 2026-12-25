import { useEffect } from 'react';

import {
  subscribeEditorViewState as coreSubscribeEditorViewState,
  getEditableElement,
  getEditorRootElement,
  isEditorComposing,
  nodeKey,
  nodesById,
  nodesGet,
  resolveDOMNode,
} from '../../../core';
import { isComposingKeyEvent as domIsComposingKeyEvent } from '../../../dom';
import { clearDOMSelection } from '../../../dom/selection-writes';
import {
  captureTextQuoteAnchor,
  type EditorCommit,
  type EditorUpdatePolicy,
  getInternalEditorRuntimeOwner,
  type InkSchemaLike,
  isProposeOnlyView,
  isRelativeAnchorOffset,
  type Descendant,
  type NodeEntry,
  type NodeKey,
  type Path,
  type Point,
  type EditorRange as Range,
  readCommitNodeKeys,
  readCommitPaths,
  readShownPreview,
  type RelativeAnchorOffset,
  relocateTextQuoteAnchor,
  type RuntimeAnyEditor,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
  type TextNode,
  type TextQuoteAnchor,
  type TextQuoteSelector,
} from '../../../features/ink/headlessCompat.internal';
import { HistoryPlugin } from '../../../history';
import {
  type Editor,
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  type ViewportRect,
  type WrapContentProps,
} from '../../../react/primitives';
import {
  measureLineBoxAnchors,
  measureRangeAnchors,
  readContainerFrame,
  requestMeasure,
} from '../../anchors/react/geometry';
import type {
  AnchorGeometry,
  LineBox,
  LineBoxAnchors,
  RangeAnchorGeometry,
} from '../../anchors/react/types';
import { useViewStore } from '../../store/react/hooks';

export {
  captureTextQuoteAnchor,
  getInternalEditorRuntimeOwner,
  HistoryPlugin,
  isRelativeAnchorOffset,
  measureLineBoxAnchors,
  measureRangeAnchors,
  readCommitNodeKeys,
  readCommitPaths,
  readShownPreview,
  relocateTextQuoteAnchor,
  requestMeasure,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  useViewStore,
};

export type {
  AnchorGeometry,
  Editor,
  EditorCommit,
  EditorUpdatePolicy,
  InkSchemaLike,
  LineBox,
  LineBoxAnchors,
  Descendant,
  NodeEntry,
  NodeKey,
  Path,
  Point,
  Range,
  RangeAnchorGeometry,
  RelativeAnchorOffset,
  RuntimeAnyEditor,
  TextNode,
  TextQuoteAnchor,
  TextQuoteSelector,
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
          editorOrComposing && isEditorComposing(editorOrComposing as any)
        );

  return domIsComposingKeyEvent(native, isComposing);
};

export const subscribeEditorViewState = (
  editor: RuntimeAnyEditor,
  listener: (change: string) => void
): (() => void) => {
  let prevReadOnly = Boolean(editor?.state.readOnly);
  let prevPreview = readShownPreview(editor);
  let prevProposeOnly = isProposeOnlyView(editor);

  return coreSubscribeEditorViewState(editor, () => {
    const nextReadOnly = Boolean(editor?.state.readOnly);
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
  const frame = readContainerFrame(element);
  if (!frame) return null;
  const { scaleX, scaleY } = frame;
  return {
    height:
      element.clientHeight || element.offsetHeight || frame.height / scaleY,
    left: frame.paddingOriginLeft ?? frame.left,
    scaleX,
    scaleY,
    top: frame.paddingOriginTop,
    width: element.clientWidth || element.offsetWidth || frame.width / scaleX,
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
  const entry = nodesGet(editor, rawKey as unknown as NodeKey);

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
    getEditableElement(editor) ??
    getEditorRootElement(editor) ??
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
      ? nodesGet(editor, key as NodeKey)?.[1]
      : undefined);

  if (targetPath) {
    const resolved = resolveDOMNode(editor, targetPath);

    if (typeof HTMLElement !== 'undefined' && resolved instanceof HTMLElement) {
      return resolved;
    }
  }

  if (key !== null && key !== undefined) {
    const resolved = resolveDOMNode(editor, key);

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
    const found = nodesById(editor, target);
    const byKey = resolveByKey(found?.key, found?.path);

    if (byKey) return byKey;
    const root = editable ?? getEditableElement(editor) ?? null;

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
    const key = nodeKey(editor, target.path);

    return resolveByKey(key, target.path);
  }

  return null;
};

type TimelineLike<TSnap = Readonly<{ timeMs: number }>> = Readonly<{
  getSnapshot: () => TSnap;
  subscribe: (listener: (snapshot: TSnap) => void) => () => void;
}>;

/** Subscribes a callback to every snapshot emitted by an ink playback timeline. */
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
  const editable = getEditableElement(editor);

  if (typeof HTMLElement !== 'undefined' && editable instanceof HTMLElement) {
    applyInkFreezeToEditable(editable, active, Boolean(editor?.state.readOnly));
  }
};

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
    if (!wasFrozen) return;
    editable.removeAttribute('data-ink-frozen');
    editable.removeAttribute('data-editor-draw-active');
    editable.setAttribute(
      'contenteditable',
      readOnly || editable.getAttribute('aria-readonly') === 'true'
        ? 'false'
        : 'true'
    );
  }

  if (wasFrozen !== frozen) {
    const EventCtor = editable.ownerDocument?.defaultView?.Event ?? Event;

    editable.dispatchEvent(new EventCtor('editor-dom-freeze-change'));
  }
};
