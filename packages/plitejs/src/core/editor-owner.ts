import type { Editor } from '../interfaces/editor';
import { getEditorKernel } from '../kernel/editor-kernel';
import { hydrateCoreCapabilitiesOntoEditor } from './create-core-editor';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from './editor-runtime';
import { destroyEditor, releaseEditor, startEditor } from './plugin';

/**
 * React behavior this owner relies on: insertion effects are never
 * rehearsed, so only a real unmount or replacement reaches `retire`; every
 * mutation-phase cleanup runs before any layout setup; a hidden Activity
 * disconnects layout and passive effects, while a Suspense boundary hiding
 * shown content keeps passive effects connected.
 */
export type EditorOwner<E extends EditorRuntimeCarrier = EditorRuntimeCarrier> =
  Readonly<{
    editor: E;
    layoutConnected: () => void;
    layoutDisconnected: () => void;
    passiveConnected: () => void;
    passiveDisconnected: () => void;
    retire: () => void;
    startUnlessViewStarted: () => void;
  }>;

type OwnerState = {
  destroyed: boolean;
  editor: Editor;
  layout: boolean;
  passive: boolean;
  released: boolean;
  retired: boolean;
  startedByView: boolean;
};

const OWNERS = new WeakMap<object, OwnerState>();
const UNRELEASED_RETIREES = new Set<OwnerState>();
const IN_PROGRESS_RELEASES = new WeakSet<OwnerState>();

const release = (state: OwnerState) => {
  if (state.released) {
    UNRELEASED_RETIREES.delete(state);
    return;
  }
  if (IN_PROGRESS_RELEASES.has(state)) return;

  IN_PROGRESS_RELEASES.add(state);
  try {
    releaseEditor(state.editor);
    state.released = true;
    UNRELEASED_RETIREES.delete(state);
  } finally {
    IN_PROGRESS_RELEASES.delete(state);
  }
};

const destroy = (state: OwnerState) => {
  release(state);
  if (state.destroyed) return;
  state.destroyed = true;
  destroyEditor(state.editor);
};

const releaseRetirees = () => {
  const retirees = [...UNRELEASED_RETIREES].reverse();
  const errors: unknown[] = [];

  for (const retiree of retirees) {
    try {
      release(retiree);
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Retired editor release failed.');
  }
};

const start = (state: OwnerState) => {
  if (state.retired) return;

  const errors: unknown[] = [];

  try {
    releaseRetirees();
  } catch (error) {
    errors.push(error);
  }
  try {
    startEditor(state.editor);
  } catch (error) {
    errors.push(error);
  }

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Editor lifecycle transition failed.');
  }
};

/** @internal */
export const createEditorOwner = <E extends EditorRuntimeCarrier>(
  createDormant: () => E
): EditorOwner<E> => {
  const editor = createDormant();
  const ownerEditor = getEditorRuntimeOwner(editor);
  const kernel = getEditorKernel(ownerEditor);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(ownerEditor, kernel);
  }
  const state: OwnerState = {
    destroyed: false,
    editor: ownerEditor,
    layout: false,
    passive: false,
    released: false,
    retired: false,
    startedByView: false,
  };

  OWNERS.set(state.editor, state);

  return Object.freeze({
    editor,
    layoutConnected: () => {
      state.layout = true;
    },
    layoutDisconnected: () => {
      state.layout = false;
      if (state.retired) release(state);
    },
    passiveConnected: () => {
      state.passive = true;
    },
    passiveDisconnected: () => {
      state.passive = false;
      if (state.retired) queueMicrotask(() => destroy(state));
    },
    retire: () => {
      if (state.retired) return;
      state.retired = true;
      UNRELEASED_RETIREES.add(state);
      // A hidden subtree's layout effects are already disconnected, so
      // deleting it never reaches `layoutDisconnected`.
      queueMicrotask(() => {
        if (state.layout) return;
        release(state);
        if (!state.passive) destroy(state);
      });
    },
    startUnlessViewStarted: () => {
      if (!state.startedByView) start(state);
    },
  });
};

/** @internal */
export const startOwnedEditor = (editor: EditorRuntimeCarrier) => {
  const ownerEditor = getEditorRuntimeOwner(editor);
  const kernel = getEditorKernel(ownerEditor);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(ownerEditor, kernel);
  }
  const state = OWNERS.get(ownerEditor);

  if (!state) return;
  state.startedByView = true;
  start(state);
};
