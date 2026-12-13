import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import {
  findDOMRootRuntime,
  resolveDOMReach,
  resolveDOMTargetView,
} from '../../dom/internal';
import type { Value } from '../../interfaces/editor';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import type { EditableInputController } from './input-controller';

export const EDITABLE_RUNTIMES_BY_EDITOR_OWNER = new WeakMap<
  object,
  Set<EditableDOMRuntime>
>();

const EDITABLE_DOM_RUNTIME_INSTANCES = new WeakSet<object>();

export const markEditableDOMRuntimeInstance = (
  runtime: EditableDOMRuntime
): void => {
  EDITABLE_DOM_RUNTIME_INSTANCES.add(runtime);
};

const isEditableDOMRuntimeInstance = (
  value: unknown
): value is EditableDOMRuntime =>
  typeof value === 'object' &&
  value !== null &&
  EDITABLE_DOM_RUNTIME_INSTANCES.has(value);

/** Resolve the mounted root runtime that owns a DOM interaction target. */
export const findMountedEditableDOMRuntime = (
  node: Node
): EditableDOMRuntime | null => {
  const adapter = findDOMRootRuntime(node)?.adapter;

  return isEditableDOMRuntimeInstance(adapter) ? adapter : null;
};

/** Resolve the connected runtime for a mounted React editor view. */
export const getMountedEditableDOMRuntimes = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: ReactRuntimeEditor<V, TPlugins>
): readonly EditableDOMRuntime[] =>
  [
    ...(EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(getEditorRuntimeOwner(editor)) ??
      []),
  ].filter((runtime) => runtime.connected && runtime.rootRef.current !== null);

export const getMountedEditableDOMRuntime = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  root?: Node
): EditableDOMRuntime | null => {
  if (root) {
    const owner = findDOMRootRuntime(root);

    if (
      isEditableDOMRuntimeInstance(owner?.adapter) &&
      Object.is(owner.editor, editor)
    ) {
      return owner.adapter;
    }
  }

  const mounted = getMountedEditableDOMRuntimes(editor);

  if (!root) {
    const direct = mounted.filter((runtime) =>
      Object.is(runtime.editor, editor)
    );

    if (direct.length === 1) return direct[0] ?? null;
    if (direct.length > 1) {
      const active = direct.find((runtime) => runtime.lastActive);

      if (active) return active;
    }
  }

  const view = root
    ? resolveDOMTargetView(editor, root)
    : resolveDOMReach(editor);
  const reached = mounted.filter((runtime) => Object.is(runtime.editor, view));

  if (reached.length <= 1) return reached[0] ?? null;

  return reached.find((runtime) => runtime.lastActive) ?? null;
};

export const hasMountedEditableCompositionOwner = (
  editor: ReactRuntimeEditor,
  excludedInputController: EditableInputController
) =>
  [
    ...(EDITABLE_RUNTIMES_BY_EDITOR_OWNER.get(getEditorRuntimeOwner(editor)) ??
      []),
  ].some(
    (runtime) =>
      runtime.connected &&
      runtime.editor === editor &&
      runtime.inputController !== excludedInputController &&
      runtime.inputController.state.isComposing
  );
