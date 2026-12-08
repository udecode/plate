import { NodeApi, type Path, type Point, SelectionApi } from '../..';
import { isObjectSelectionTarget } from '../../core/selection-protocol';
import { resolveLiveCaret } from '../../core/view-carets';
import { isDOMElement, isDOMNode } from '../../dom';
import { watchFocusSuperseded } from '../../dom/plugin/dom-editor';
import {
  clearEditableDOMSelection,
  findDOMRootRuntime,
  focusedElementOnPage,
  isInactivePageFocus,
} from '../../dom/plugin/dom-root-runtime';
import { closestShadowAware } from '../../dom/utils/dom';
import { isNonEditableAttribute } from '../../internal/shadow-dom';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { writePliteViewSelection } from '../view-selection';
import {
  findMountedEditableDOMRuntime,
  focusPressedView,
} from './editable-dom-runtime';
import type { EditableInputController } from './input-controller';
import { setEditableSelectionOrigin } from './input-state';
import {
  classifyEditableTarget,
  classifyEditorEditableTarget,
  type EditableTarget,
} from './interaction-owner';
import { eventTargetToElement } from './root-interaction-resolver';
import {
  dispatchCommand,
  editorCommands,
  hasPath as editorHasPath,
  isVoid as editorIsVoid,
  point as editorPoint,
  range as editorRange,
} from './runtime-editor-api';
import { readRuntimeNode } from './runtime-live-state';
import { setEditableModelSelectionPreference } from './selection-controller';

export const resolveEditableClickTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget
) => {
  if (!isDOMNode(target)) {
    return null;
  }

  const targetElement = eventTargetToElement(target);
  const pliteHost = closestShadowAware(targetElement, '[data-editor-node]');
  const hostRuntime = isDOMElement(pliteHost)
    ? findMountedEditableDOMRuntime(pliteHost)
    : null;
  const hostOwned =
    isDOMElement(pliteHost) &&
    (hostRuntime
      ? hostRuntime.editor === editor
      : closestShadowAware(pliteHost, '[data-editor]') === null);
  const path = hostOwned ? getPliteNodePathFromDOMElement(pliteHost) : null;

  if (path != null) {
    const liveNode = readRuntimeNode(editor, path);

    if (liveNode) {
      return { node: liveNode, path };
    }

    const entry = editor.read((state) => state.nodes.get(path));

    if (entry) {
      const [node] = entry;
      return { node, path };
    }
  }

  try {
    const node = ReactEditor.resolveNode(editor, target);
    const fallbackPath = node ? ReactEditor.resolvePath(editor, node) : null;

    // Click handlers can mutate the document before selection reconciliation.
    if (
      !node ||
      !fallbackPath ||
      !editorHasPath(editor, fallbackPath) ||
      NodeApi.get(editor, fallbackPath) !== node
    ) {
      return null;
    }

    return { node, path: fallbackPath };
  } catch {
    return null;
  }
};

const isNonSelectableClassifiedTarget = (classified: EditableTarget): boolean =>
  classified.kind === 'outside' ||
  classified.kind === 'external-text' ||
  classified.kind === 'nested-editor' ||
  classified.kind === 'control' ||
  classified.kind === 'chrome-ignore' ||
  ((classified.kind === 'chrome' || classified.kind === 'editor') &&
    classified.selectable === false);

export const isNonSelectableControlOrChrome = (
  target: EventTarget | null,
  editorElement?: HTMLElement | null
): boolean => {
  const element = eventTargetToElement(target);

  if (!element) return false;

  const root =
    editorElement ?? findMountedEditableDOMRuntime(element)?.rootRef.current;

  if (!root) return false;

  return isNonSelectableClassifiedTarget(classifyEditableTarget(root, target));
};

const isNonSelectableForEditor = (
  editor: ReactRuntimeEditor,
  target: EventTarget | null
): boolean => {
  const element = eventTargetToElement(target);

  if (!element || !findDOMRootRuntime(element)) {
    return false;
  }

  return isNonSelectableClassifiedTarget(
    classifyEditorEditableTarget(editor, target)
  );
};

export const resolveEditableVoidClickTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget
) => {
  if (isNonSelectableForEditor(editor, target)) {
    return null;
  }

  const resolvedTarget = resolveEditableClickTarget(editor, target);

  if (
    resolvedTarget &&
    NodeApi.isElement(resolvedTarget.node) &&
    editorIsVoid(editor, resolvedTarget.node)
  ) {
    return resolvedTarget;
  }

  return null;
};

export const getSelectableOwnerNodeSelection = (
  editor: ReactRuntimeEditor,
  path: Path
) =>
  editor.read((state) => {
    const node = state.nodes.get(path)?.[0];

    if (!isObjectSelectionTarget(state.schema, node)) return null;

    const start = state.points.start(path);

    return start
      ? SelectionApi.nodes([path], {
          mode: 'object',
          ...(start.root ? { root: start.root } : {}),
        })
      : null;
  });

export const getSelectableOwnerAncestorNodeSelection = (
  editor: ReactRuntimeEditor,
  point: Point
) =>
  editor.read((state) => {
    const entry = state.nodes.above({
      at: point,
      match: (node) =>
        isObjectSelectionTarget(state.schema, node) &&
        state.schema.isObject(node),
      mode: 'lowest',
      voids: true,
    });

    if (!entry) return null;

    const [, path] = entry;
    const start = state.points.start(path);

    return start
      ? {
          path,
          selection: SelectionApi.nodes([path], {
            mode: 'object',
            ...(start.root ? { root: start.root } : {}),
          }),
          start,
        }
      : null;
  });

export const resolveEditableSelectableOwnerClickTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget
) => {
  if (!isDOMNode(target) || isNonSelectableForEditor(editor, target)) {
    return null;
  }

  const targetElement = eventTargetToElement(target);
  const contentEditableOwner = closestShadowAware(
    targetElement,
    '[contenteditable]'
  );

  if (!isNonEditableAttribute(contentEditableOwner)) {
    return null;
  }

  const resolvedTarget = resolveEditableClickTarget(editor, target);

  return resolvedTarget &&
    NodeApi.isElement(resolvedTarget.node) &&
    getSelectableOwnerNodeSelection(editor, resolvedTarget.path)
    ? resolvedTarget
    : null;
};

export const isOwnEditableContentTarget = (
  editor: ReactRuntimeEditor,
  editorElement: HTMLElement,
  target: EventTarget | null
): boolean => {
  const { kind } = classifyEditableTarget(editorElement, target);

  if (!target || (kind !== 'editor' && kind !== 'chrome')) return false;
  if (isNonSelectableControlOrChrome(target, editorElement)) return false;
  if (kind === 'editor') return true;

  return (
    resolveEditableVoidClickTarget(editor, target) !== null ||
    resolveEditableSelectableOwnerClickTarget(editor, target) !== null
  );
};

export const preferModelSelectionForVoidTarget = ({
  editor,
  inputController,
  target,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  target: EventTarget | null;
}) => {
  if (!isDOMNode(target) || isNonSelectableForEditor(editor, target)) {
    return false;
  }

  try {
    if (!ReactEditor.isTargetInsideNonReadonlyVoid(editor, target)) {
      return false;
    }
  } catch {
    return false;
  }

  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: true,
    reason: 'programmatic-export',
    selectionSource: 'model-owned',
  });
  setEditableSelectionOrigin(inputController.state, 'programmatic-export');
  return true;
};

export const preferModelSelectionForSelectableOwnerTarget = ({
  editor,
  inputController,
  target,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  target: EventTarget | null;
}) => {
  if (
    !isDOMNode(target) ||
    !resolveEditableSelectableOwnerClickTarget(editor, target)
  ) {
    return false;
  }

  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: true,
    reason: 'programmatic-export',
    selectionSource: 'model-owned',
  });
  setEditableSelectionOrigin(inputController.state, 'programmatic-export');
  return true;
};

const selectEditableVoidPath = ({
  editor,
  inputController,
  path,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  path: Path;
}) => {
  if (!editorHasPath(editor, path)) {
    return null;
  }

  const entry = editor.read((state) => state.nodes.get(path));

  if (!entry) return null;

  const [node] = entry;

  if (!NodeApi.isElement(node) || !editorIsVoid(editor, node)) {
    return null;
  }

  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: true,
    reason: 'programmatic-export',
    selectionSource: 'model-owned',
  });
  setEditableSelectionOrigin(inputController.state, 'programmatic-export');

  const start = editorPoint(editor, path, { edge: 'start' });
  const range = editorRange(editor, start);

  selectThenFocusUnlessMoved(editor, () =>
    dispatchCommand(editor, editorCommands.select, { target: range })
  );

  return path;
};

export const selectThenFocusUnlessMoved = (
  editor: ReactRuntimeEditor,
  select: () => void
) => {
  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
  const before = root && focusedElementOnPage(root);
  const superseded = watchFocusSuperseded(editor, root);

  writePliteViewSelection(editor, null, { place: select });

  const after = root && focusedElementOnPage(root);

  if (
    !superseded() &&
    (!after || after === before || isInactivePageFocus(root, after))
  ) {
    ReactEditor.focus(editor);
  }
};

const selectEditableSelectableOwnerPath = ({
  editable,
  editor,
  inputController,
  path,
}: {
  editable: HTMLElement | null;
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  path: Path;
}) => {
  const selection = getSelectableOwnerNodeSelection(editor, path);

  if (!selection) return null;

  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: true,
    reason: 'programmatic-export',
    selectionSource: 'model-owned',
  });
  setEditableSelectionOrigin(inputController.state, 'programmatic-export');

  selectThenFocusUnlessMoved(editor, () =>
    dispatchCommand(editor, editorCommands.select, { target: selection })
  );

  if (editable && SelectionApi.equals(resolveLiveCaret(editor), selection)) {
    clearEditableDOMSelection(editable, { editor, policy: 'focused' });
  }

  return path;
};

export const selectEditableSelectableOwnerTarget = ({
  editor,
  inputController,
  target,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  target: EventTarget | null;
}) => {
  const selectableTarget = isDOMNode(target)
    ? resolveEditableSelectableOwnerClickTarget(editor, target)
    : null;

  if (!selectableTarget) return null;

  return selectEditableSelectableOwnerPath({
    editable: focusPressedView(target),
    editor,
    inputController,
    path: selectableTarget.path,
  });
};

export const selectEditableVoidTarget = ({
  editor,
  inputController,
  target,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  target: EventTarget | null;
}) => {
  const voidTarget = isDOMNode(target)
    ? resolveEditableVoidClickTarget(editor, target)
    : null;

  if (voidTarget) {
    focusPressedView(target);

    return selectEditableVoidPath({
      editor,
      inputController,
      path: voidTarget.path,
    });
  }

  return null;
};
