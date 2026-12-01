import {
  type Descendant,
  NodeApi,
  PathApi,
  type Point,
  RangeApi,
  type RootKey,
  TextApi,
} from '../..';
import { containsShadowAware, isDOMElement, isDOMText } from '../../dom';
import {
  ELEMENT_TO_NODE,
  readEditableDOMSelectionEndpoints,
} from '../../dom/internal';
import { resolveDOMPointInRoot } from '../../dom/plugin/dom-editor';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { MAIN_ROOT_KEY, readRootChildren } from '../root-key';
import type { PliteViewBoundaryPoint } from '../view-boundary-graph';
import {
  createPliteViewSelection,
  isPliteViewSelectionCollapsed,
  type PliteViewSelection,
} from '../view-selection';
import { getContentRootOwnerFromTarget } from './content-root-owner-target';
import {
  type PliteViewBoundaryOwner,
  createContentRootViewBoundaryGraph,
  findCrossingContentRootOwners,
  isKnownContentRootOwner,
  isSameContentRootOwner,
} from './content-root-owners';
import { getMountedEditableDOMRuntime } from './editable-dom-runtime';
import { toInternalRoot } from './runtime-editor-api';
import { settleViewFocus } from './set-root-endpoints';

type ProjectedDOMSelectionEndpoint = {
  affinity?: 'backward' | 'forward';
  owner?: PliteViewBoundaryOwner;
  point: Point;
  root: RootKey;
};

export const resolveViewBoundaryDOMPoint = (
  editor: ReactRuntimeEditor<any>,
  boundary: PliteViewBoundaryPoint,
  editorElement?: HTMLElement
) => {
  if (
    (boundary.point.root ?? MAIN_ROOT_KEY) !==
    (editor.read.view.root() ?? MAIN_ROOT_KEY)
  ) {
    return null;
  }
  return resolveDOMPointInRoot(
    editor,
    boundary.point,
    editorElement,
    boundary.affinity
  );
};

export const canUseNativeViewSelection = (
  editor: ReactRuntimeEditor<any>,
  selection: PliteViewSelection,
  editorElement?: HTMLElement | null
) => {
  const runtime = getMountedEditableDOMRuntime(
    editor,
    editorElement ?? undefined
  );
  const root = editor.read.view.root() ?? MAIN_ROOT_KEY;

  return (
    !!runtime &&
    !runtime.viewportRuntime &&
    !isPliteViewSelectionCollapsed(selection) &&
    selection.segments.parts.every(
      (part) =>
        part.root === root &&
        !part.owner &&
        part.nodes.every((node) => !!node.text)
    )
  );
};

export const resolveNativeViewSelectionDOMRange = (
  editor: ReactRuntimeEditor<any>,
  selection: PliteViewSelection,
  editorElement: HTMLElement
) => {
  if (!canUseNativeViewSelection(editor, selection, editorElement)) return null;

  const anchor = resolveViewBoundaryDOMPoint(
    editor,
    selection.anchor,
    editorElement
  );
  const focus = resolveViewBoundaryDOMPoint(
    editor,
    selection.focus,
    editorElement
  );
  if (!anchor || !focus) return null;
  if (
    ![anchor[0], focus[0]].every(
      (node) =>
        editorElement.contains(node) &&
        getDOMEditorElementForNode(node) === editorElement
    )
  ) {
    return null;
  }

  const range = editorElement.ownerDocument.createRange();
  const [start, end] = selection.segments.backward
    ? [focus, anchor]
    : [anchor, focus];
  range.setStart(start[0], start[1]);
  range.setEnd(end[0], end[1]);
  return range;
};

const getDOMElementForNode = (node: globalThis.Node | null) =>
  isDOMElement(node) ? node : isDOMText(node) ? node.parentElement : null;

const getDOMEditorElementForNode = (
  node: globalThis.Node | null
): HTMLElement | null => {
  const element = getDOMElementForNode(node);
  const editorElement = element?.closest('[data-editor="true"]');

  return isDOMHTMLElement(editorElement) ? editorElement : null;
};

const getEditorFromDOMEditorElement = (
  editorElement: HTMLElement
): ReactRuntimeEditor | null => {
  const editor = ELEMENT_TO_NODE.get(editorElement);

  return editor &&
    typeof editor === 'object' &&
    'read' in editor &&
    'update' in editor
    ? (editor as ReactRuntimeEditor)
    : null;
};

const getDescendantEdgePoint = (
  nodes: readonly Descendant[],
  {
    edge,
    path = [],
  }: {
    edge: 'end' | 'start';
    path?: number[];
  }
): Point | null => {
  for (
    let index = edge === 'start' ? 0 : nodes.length - 1;
    index >= 0 && index < nodes.length;
    index += edge === 'start' ? 1 : -1
  ) {
    const node = nodes[index];
    const currentPath = path.concat(index);

    if (TextApi.isText(node)) {
      return {
        offset: edge === 'start' ? 0 : node.text.length,
        path: currentPath,
      };
    }

    if (NodeApi.isElement(node)) {
      const point = getDescendantEdgePoint(node.children, {
        edge,
        path: currentPath,
      });

      if (point) {
        return point;
      }
    }
  }

  return null;
};

const getRootEdgePoint = (
  editor: ReactRuntimeEditor,
  root: RootKey,
  { edge }: { edge: 'end' | 'start' }
): Point | null =>
  editor.read((state) => {
    const children = readRootChildren(state, root);
    const point = getDescendantEdgePoint(children, { edge });

    return point ? { ...point, root } : null;
  });

export const resolveProjectedDOMSelectionEndpoint = ({
  node,
  offset,
  owners,
}: {
  node: globalThis.Node | null;
  offset: number;
  owners: readonly PliteViewBoundaryOwner[];
}): ProjectedDOMSelectionEndpoint | null => {
  const editorElement = getDOMEditorElementForNode(node);
  const editor = editorElement
    ? getEditorFromDOMEditorElement(editorElement)
    : null;

  if (!editorElement || !editor || !node) {
    return null;
  }

  const range = editorElement.ownerDocument.createRange();

  try {
    range.setStart(node, offset);
    range.collapse(true);
  } catch {
    return null;
  }

  const pliteRange = editor.api.dom.resolveRange(range, {
    exactMatch: false,
  });

  if (!pliteRange || !RangeApi.isCollapsed(pliteRange)) {
    return null;
  }

  const root = toInternalRoot(editor.read((state) => state.view.root()));

  const owner = getContentRootOwnerFromTarget({
    childRoot: root,
    target: node,
  });
  const shellOwner =
    root === MAIN_ROOT_KEY
      ? owners.find(
          (candidate) =>
            candidate.ownerRoot === root &&
            (PathApi.equals(candidate.ownerPath, pliteRange.anchor.path) ||
              PathApi.isAncestor(candidate.ownerPath, pliteRange.anchor.path))
        )
      : null;

  if (shellOwner) {
    const point = getRootEdgePoint(editor, shellOwner.childRoot, {
      edge: pliteRange.anchor.offset === 0 ? 'start' : 'end',
    });

    if (point) {
      return {
        owner: shellOwner,
        point,
        root: shellOwner.childRoot,
      };
    }
  }

  const leaf = getDOMElementForNode(node)?.closest('[data-editor-leaf]');
  const start = leaf?.getAttribute('data-editor-leaf-start');
  const end = leaf?.getAttribute('data-editor-leaf-end');
  const affinity =
    end !== null &&
    end !== undefined &&
    Number(end) === pliteRange.anchor.offset &&
    start !== end
      ? ('backward' as const)
      : ('forward' as const);
  return {
    affinity,
    ...(owner ? { owner } : {}),
    point: {
      ...pliteRange.anchor,
      ...(root === MAIN_ROOT_KEY ? {} : { root }),
    },
    root,
  };
};

/**
 * The view selection a DOM selection across views shows, or `{ range }` when
 * the set law kept its focus in the anchor's member, which one root holds.
 */
export const resolveProjectedDOMSelection = ({
  domSelection,
  editor,
  editorElement,
}: {
  domSelection: globalThis.Selection;
  editor: ReactRuntimeEditor<any>;
  editorElement: HTMLElement;
}) => {
  const { anchorNode, anchorOffset, focusNode, focusOffset, isCollapsed } =
    readEditableDOMSelectionEndpoints(editorElement, domSelection);

  if (isCollapsed) return null;

  const anchorEditorElement = getDOMEditorElementForNode(anchorNode);
  const focusEditorElement = getDOMEditorElementForNode(focusNode);

  if (
    !anchorEditorElement ||
    !focusEditorElement ||
    !containsShadowAware(editorElement, anchorEditorElement) ||
    !containsShadowAware(editorElement, focusEditorElement)
  ) {
    return null;
  }

  const owners = findCrossingContentRootOwners(editor);
  const anchor = resolveProjectedDOMSelectionEndpoint({
    node: anchorNode,
    offset: anchorOffset,
    owners,
  });
  const resolvedFocus = resolveProjectedDOMSelectionEndpoint({
    node: focusNode,
    offset: focusOffset,
    owners,
  });

  if (!anchor || !resolvedFocus) {
    return null;
  }
  const focus = settleViewFocus(editor, anchor, resolvedFocus);
  const sameOwner =
    anchor.root === focus.root &&
    isSameContentRootOwner(anchor.owner, focus.owner);
  if (sameOwner) {
    return focus === resolvedFocus
      ? null
      : { range: { anchor: anchor.point, focus: focus.point } };
  }

  const anchorOwner = isKnownContentRootOwner(owners, anchor.owner)
    ? anchor.owner
    : null;
  const focusOwner = isKnownContentRootOwner(owners, focus.owner)
    ? focus.owner
    : null;

  if (
    (anchor.root !== (editor.read.view.root() ?? MAIN_ROOT_KEY) &&
      !anchorOwner) ||
    (focus.root !== (editor.read.view.root() ?? MAIN_ROOT_KEY) && !focusOwner)
  ) {
    return null;
  }

  const graph = createContentRootViewBoundaryGraph(editor, owners);
  const selection = createPliteViewSelection(graph, {
    anchor: {
      affinity: anchor.affinity,
      ...(anchorOwner ? { owner: anchorOwner } : {}),
      point: anchor.point,
    },
    focus: {
      affinity: focus.affinity,
      ...(focusOwner ? { owner: focusOwner } : {}),
      point: focus.point,
    },
  });
  return selection;
};
