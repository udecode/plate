import type { Node, Path, NodeKey, Value } from '../..';
import { getEditorRuntime } from '../../core/editor-runtime';
import type { AnyEditor } from '../../interfaces/editor';
import { isDOMElement } from '../utils/dom';
import {
  EDITOR_TO_ELEMENT,
  EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS,
  EDITOR_TO_RUNTIME_ID_TO_ELEMENTS,
} from '../utils/weak-maps';
import type { DOMEditor } from './dom-editor';
import { getPliteTextHostBounds } from './dom-geometry';
import { resolveMountedEditorDOMRoot } from './dom-root-runtime';

const escapeDOMAttrValue = (value: string) => value.replace(/["\\]/g, '\\$&');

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
