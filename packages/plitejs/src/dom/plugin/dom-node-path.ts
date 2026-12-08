import type { Node, Path, NodeKey, Value } from '../..';
import { getEditorRuntime } from '../../core/editor-runtime';
import type { AnyEditor } from '../../interfaces/editor';
import { closestShadowAware } from '../../internal/shadow-dom';
import { containsShadowAware, isDOMElement } from '../utils/dom';
import {
  EDITOR_TO_ELEMENT,
  EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS,
  EDITOR_TO_RUNTIME_ID_TO_ELEMENTS,
  ELEMENT_TO_EDITOR,
} from '../utils/weak-maps';
import type { DOMEditor } from './dom-editor';
import { getPliteTextHostBounds } from './dom-geometry';
import { resolveMountedEditorDOMRoot } from './dom-root-runtime';

const escapeDOMAttrValue = (value: string) => value.replace(/["\\]/g, '\\$&');

type RuntimeNodeElementRegisterListener = (
  nodeKey: NodeKey,
  element: HTMLElement
) => void;

const RUNTIME_NODE_ELEMENT_REGISTER_LISTENERS = new WeakMap<
  object,
  Set<RuntimeNodeElementRegisterListener>
>();

export const subscribeRuntimeNodeElementRegistered = (
  editor: AnyEditor,
  listener: RuntimeNodeElementRegisterListener
) => {
  const owner = getEditorRuntime(editor);
  let listeners = RUNTIME_NODE_ELEMENT_REGISTER_LISTENERS.get(owner);

  if (!listeners) {
    listeners = new Set();
    RUNTIME_NODE_ELEMENT_REGISTER_LISTENERS.set(owner, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      RUNTIME_NODE_ELEMENT_REGISTER_LISTENERS.delete(owner);
    }
  };
};

export const notifyRuntimeNodeElementRegistered = (
  editor: AnyEditor,
  nodeKey: NodeKey,
  element: HTMLElement
) => {
  const listeners = RUNTIME_NODE_ELEMENT_REGISTER_LISTENERS.get(
    getEditorRuntime(editor)
  );

  if (!listeners) return;
  for (const listener of listeners) {
    listener(nodeKey, element);
  }
};

export const registerRuntimeNodeElement = (
  editor: AnyEditor,
  nodeKey: NodeKey,
  element: HTMLElement
) => {
  const owner = getEditorRuntime(editor);
  let runtimeMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner);

  if (!runtimeMap) {
    runtimeMap = new Map<NodeKey, Set<HTMLElement>>();
    EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.set(owner, runtimeMap);
  }

  let elements = runtimeMap.get(nodeKey);

  if (!elements) {
    elements = new Set<HTMLElement>();
    runtimeMap.set(nodeKey, elements);
  }
  elements.add(element);
  notifyRuntimeNodeElementRegistered(editor, nodeKey, element);

  return () => {
    elements.delete(element);

    if (elements.size === 0) {
      runtimeMap.delete(nodeKey);
    }
  };
};

export const unregisterRuntimeNodeElement = (
  editor: AnyEditor,
  nodeKey: NodeKey,
  element?: HTMLElement
) => {
  const runtimeMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(
    getEditorRuntime(editor)
  );

  if (!runtimeMap) return;
  if (!element) {
    runtimeMap.delete(nodeKey);
    return;
  }

  const elements = runtimeMap.get(nodeKey);

  if (!elements) return;
  elements.delete(element);
  if (elements.size === 0) {
    runtimeMap.delete(nodeKey);
  }
};

const isOwnedRegisteredElement = (
  editor: AnyEditor,
  editorElement: HTMLElement,
  element: HTMLElement
) => {
  if (!element.isConnected || !containsShadowAware(editorElement, element)) {
    return false;
  }

  const ownerEditor = ELEMENT_TO_EDITOR.get(element);

  if (ownerEditor !== undefined && ownerEditor !== editor) {
    return false;
  }

  const closestEditable = closestShadowAware(element, '[data-editor="true"]');

  return (
    closestEditable === null ||
    closestEditable === editorElement ||
    !containsShadowAware(editorElement, closestEditable)
  );
};

export const findRegisteredDOMNode = (
  editor: AnyEditor,
  nodeKey: NodeKey,
  editorElement: HTMLElement
): HTMLElement | null => {
  const owner = getEditorRuntime(editor);
  const runtimeElements =
    EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner)?.get(nodeKey);

  if (runtimeElements) {
    for (const element of runtimeElements) {
      if (isOwnedRegisteredElement(editor, editorElement, element)) {
        return element;
      }
    }
  }

  const flowElements =
    EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner)?.get(nodeKey);

  if (flowElements) {
    for (const element of flowElements) {
      if (isOwnedRegisteredElement(editor, editorElement, element)) {
        return element;
      }
    }
  }

  return null;
};

const getPliteDOMRuntimePath = <V extends Value>(
  editor: DOMEditor<V>,
  element: HTMLElement
): Path | null => {
  const nodeKey = element.getAttribute(
    'data-editor-node-key'
  ) as NodeKey | null;

  return nodeKey
    ? editor.read((state) => state.runtime.snapshot().index.pathOf(nodeKey))
    : null;
};

export const resolveMountedDOMPath = <V extends Value>(
  editor: DOMEditor<V>,
  element: HTMLElement
): Path | null => {
  const runtimePath = getPliteDOMRuntimePath(editor, element);

  if (
    runtimePath &&
    editor.read((state) => state.nodes.get(runtimePath) !== undefined)
  ) {
    return runtimePath;
  }

  return null;
};

export const findMountedDOMNodeByPath = (
  editor: AnyEditor,
  path: Path,
  root?: HTMLElement | null,
  point?: Readonly<{ affinity?: 'backward' | 'forward'; offset: number }>
): HTMLElement | null => {
  const mountedRoot =
    root === undefined ? resolveMountedEditorDOMRoot(editor) : root;
  const editorEl =
    mountedRoot === undefined ? EDITOR_TO_ELEMENT.get(editor) : mountedRoot;

  if (!editorEl) {
    return null;
  }

  const nodeKey = editor.read((state) => state.key(path));
  const runtime = getEditorRuntime(editor);
  const runtimeMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(runtime);
  const flowMap = EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(runtime);
  const bound = nodeKey ? runtimeMap?.get(nodeKey) : undefined;
  const flowBound = !bound?.size && nodeKey ? flowMap?.get(nodeKey) : undefined;

  if (
    !bound?.size &&
    !flowBound?.size &&
    nodeKey &&
    ((runtimeMap?.size ?? 0) > 0 || (flowMap?.size ?? 0) > 0)
  ) {
    return null;
  }

  const elements = bound?.size
    ? [...bound]
    : flowBound?.size
      ? [...flowBound]
      : nodeKey
        ? Array.from(
            editorEl.querySelectorAll(
              `[data-editor-node-key="${escapeDOMAttrValue(nodeKey)}"]`
            )
          )
        : [];

  const matches = elements
    .filter(isDOMElement)
    .filter(
      (element) =>
        element.closest('[data-editor="true"]') === editorEl &&
        element.getAttribute('data-editor-node') &&
        (!nodeKey || element.getAttribute('data-editor-node-key') === nodeKey)
    );
  const candidates = point
    ? matches.filter((element) => {
        const { start, end } = getPliteTextHostBounds(element);
        return start <= point.offset && point.offset <= end;
      })
    : matches;
  const domEl = point
    ? (candidates.find((element) =>
        point.affinity === 'forward'
          ? getPliteTextHostBounds(element).end > point.offset
          : getPliteTextHostBounds(element).start < point.offset
      ) ?? candidates[0])
    : candidates[0];

  return domEl ? (domEl as HTMLElement) : null;
};

export const toMountedDOMNodeByPath = <V extends Value>(
  editor: DOMEditor<V>,
  node: Node
): HTMLElement | null => {
  if (node === editor) {
    return null;
  }

  const path = resolvePliteNodePath(editor, node);

  return path ? findMountedDOMNodeByPath(editor, path) : null;
};

export const resolvePliteNodePath = <V extends Value>(
  editor: DOMEditor<V>,
  node: Node
): Path | null => {
  if (node === editor) {
    return null;
  }

  return editor.read((state) => state.nodes.path(node)) ?? null;
};
