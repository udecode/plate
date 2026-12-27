import {
  type Descendant,
  getEditableElement,
  getEditorRootElement,
  nodeKey,
  type NodeKey,
  nodesById,
  nodesGet,
  type Path,
  resolveDOMNode,
  subscribeEditorViewState as coreSubscribeEditorViewState,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import {
  getInternalEditorRuntimeOwner,
  isProposeOnlyView,
  readShownPreview,
} from '../../../features/ink/lib/inkCodec.internal';
import type { Editor, ViewportRect } from '../../../react/primitives';
import {
  domRectToViewportRect,
  readContainerFrame,
} from '../../anchors/react/geometry';
import type { AnchorGeometry } from '../../anchors/react/types';

export const subscribeInkViewState = (
  editor: Editor,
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

export const readContainerFrameWithScale = (element: HTMLElement | null) => {
  const frame = element ? readContainerFrame(element) : null;
  if (!frame || !element) return null;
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

export const measureElementAnchorGeometry = (
  element: HTMLElement,
  containerOrOptions?:
    | HTMLElement
    | Readonly<{ container?: HTMLElement | null }>
    | null
): AnchorGeometry => {
  const container =
    containerOrOptions && 'container' in containerOrOptions
      ? (containerOrOptions.container ?? null)
      : ((containerOrOptions as HTMLElement | null | undefined) ?? null);
  const rect = element.getBoundingClientRect();
  const vp = domRectToViewportRect(rect);
  const frame = readContainerFrameWithScale(container);
  const scaleX = frame?.scaleX ?? 1;
  const scaleY = frame?.scaleY ?? 1;
  const x = frame ? (rect.left - frame.left) / scaleX : rect.left;
  const y = frame ? (rect.top - frame.top) / scaleY : rect.top;
  const width = rect.width / scaleX;
  const height = rect.height / scaleY;
  const relativeRect: ViewportRect = {
    bottom: y + height,
    height,
    left: x,
    right: x + width,
    top: y,
    width,
    x,
    y,
  };

  return {
    ...vp,
    boundingRect: vp,
    paddingOriginTop: y,
    rects: [vp],
    relativeRect,
    relativeRects: [relativeRect],
    scaleX,
    scaleY,
    viewportRect: vp,
    visible: rect.width > 0 || rect.height > 0,
  };
};

type AnchorElementTarget =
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

const normalizeInkNodeKey = (
  editor: Editor,
  rawKey: NodeKey | string | null | undefined
): NodeKey | null => {
  if (rawKey === null || rawKey === undefined || rawKey === '') return null;
  if (typeof rawKey === 'number') return rawKey;
  const entry = nodesGet(editor, rawKey as unknown as NodeKey);
  const canonical = entry ? editor.key(entry[0]) : null;
  if (canonical !== null && canonical !== undefined) return canonical;
  return /^\d+$/.test(rawKey) ? (Number(rawKey) as unknown as NodeKey) : rawKey;
};

export const readInkDomNodeKey = (
  editor: Editor,
  element: Element | null | undefined
): NodeKey | null => {
  if (!element) return null;
  const attr =
    element.getAttribute('data-editor-node-key') ??
    element.getAttribute('data-editor-virtualized-item-key');
  if (attr) return normalizeInkNodeKey(editor, attr);
  const edEl = element as HTMLElement & {
    __edKey?: NodeKey;
    __edNode?: Descendant;
  };
  if (edEl.__edKey !== undefined) return edEl.__edKey;
  return edEl.__edNode ? nodeKey(editor, edEl.__edNode) : null;
};

const cssEscape = (value: string) =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value;

export const resolveInkDOMNode = (
  editor: Editor,
  key: NodeKey | string | null | undefined,
  path?: Path,
  editable?: HTMLElement | null
): HTMLElement | null => {
  const root =
    editable ?? getEditableElement(editor) ?? getEditorRootElement(editor);

  if (key != null && root instanceof HTMLElement) {
    const keyStr = String(key);
    const escaped = cssEscape(keyStr);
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
    path ?? (key != null ? nodesGet(editor, key as NodeKey)?.[1] : undefined);
  for (const candidate of [targetPath, key]) {
    if (candidate == null) continue;
    const resolved = resolveDOMNode(editor, candidate);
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
  if (typeof target === 'string') {
    const found = nodesById(editor, target);
    const byKey = resolveInkDOMNode(editor, found?.key, found?.path, editable);
    if (byKey) return byKey;
    const root = editable ?? getEditableElement(editor);
    const escaped = cssEscape(target);
    return (
      root?.querySelector<HTMLElement>(
        `[data-block-id="${escaped}"], [data-node-id="${escaped}"]`
      ) ?? null
    );
  }
  if (target.key) {
    const el = resolveInkDOMNode(editor, target.key, target.path, editable);
    if (el) return el;
  }
  const blockId = target.blockId ?? target.id;
  if (blockId) return resolveAnchorElement(editor, blockId, editable);
  return target.path
    ? resolveInkDOMNode(
        editor,
        nodeKey(editor, target.path),
        target.path,
        editable
      )
    : null;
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

export const setInkDrawOverlayActive = (
  editor: Editor,
  active: boolean
): void => {
  const editable = getEditableElement(editor);

  if (typeof HTMLElement !== 'undefined' && editable instanceof HTMLElement) {
    applyInkFreezeToEditable(editable, active, Boolean(editor?.state.readOnly));
  }
};

export type InkLayerHost = Readonly<{
  editable: HTMLElement | null;
  layer: HTMLElement | null;
  view?: Editor | null;
}>;

const INK_LAYER_HOSTS = new WeakMap<object, InkLayerHost[]>();

const ownerKeyOf = (editor: Editor): object =>
  getInternalEditorRuntimeOwner(editor) ?? editor;

const isEditableHost = (
  host: InkLayerHost,
  fallbackEditor: Editor
): boolean => {
  const target = host.view ?? fallbackEditor;

  return !target.state.readOnly && readShownPreview(target) === undefined;
};

const pickConnectedHost = (
  key: object,
  editor: Editor,
  preferExactView: boolean
): InkLayerHost | null => {
  const stack = INK_LAYER_HOSTS.get(key);

  if (!stack || stack.length === 0) return null;

  let writeIndex = 0;

  for (const entry of stack) {
    if (entry.layer?.isConnected) {
      stack[writeIndex] = entry;
      writeIndex += 1;
    }
  }
  stack.length = writeIndex;

  if (stack.length === 0) {
    INK_LAYER_HOSTS.delete(key);

    return null;
  }

  if (preferExactView) {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].view === editor) return stack[index];
    }
  }

  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (isEditableHost(stack[index], editor)) return stack[index];
  }

  return stack.at(-1) ?? null;
};

/**
 * Synchronously register or clear the mounted ink layer and editable host for
 * `view` (and its model owner fallback) so `measureAnchor` and `addAnchoredMark`
 * work immediately on mount without waiting for an effect commit.
 */
export const registerInkLayerHost = (
  view: Editor,
  modelEditor: Editor,
  host: InkLayerHost | null,
  expectedLayer?: HTMLElement | null
): void => {
  const keys = new Set<object>([
    view,
    modelEditor,
    ownerKeyOf(view),
    ownerKeyOf(modelEditor),
    ...(EDITOR_INTERNALS.get(view)?.getViewScopeChain?.() ?? []),
  ]);

  if (host) {
    for (const key of keys) {
      const stack = INK_LAYER_HOSTS.get(key) ?? [];
      const existingIndex = stack.findIndex(
        (entry) => entry.layer === host.layer
      );

      if (existingIndex !== -1) {
        stack[existingIndex] = host;
      } else {
        stack.push(host);
      }
      INK_LAYER_HOSTS.set(key, stack);
    }

    return;
  }

  for (const key of keys) {
    const stack = INK_LAYER_HOSTS.get(key);

    if (!stack) continue;

    const kept = stack.filter(
      (entry) => expectedLayer !== undefined && entry.layer !== expectedLayer
    );

    if (kept.length === 0) {
      INK_LAYER_HOSTS.delete(key);
    } else if (kept.length !== stack.length) {
      INK_LAYER_HOSTS.set(key, kept);
    }
  }
};

export const resolveInkHost = (editor: Editor): InkLayerHost => {
  const ownerKey = ownerKeyOf(editor);
  const registered =
    pickConnectedHost(
      EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.().at(-1) ?? editor,
      editor,
      true
    ) ??
    (editor === ownerKey ? pickConnectedHost(ownerKey, editor, false) : null);

  if (registered?.layer?.isConnected) {
    return {
      editable: registered.editable?.isConnected
        ? registered.editable
        : getEditableElement(registered.view ?? editor),
      layer: registered.layer,
      view: registered.view ?? editor,
    };
  }

  const editable = getEditableElement(editor);

  return {
    editable: editable?.isConnected ? editable : null,
    layer: null,
    view: editor,
  };
};
