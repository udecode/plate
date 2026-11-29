import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  Selection,
} from '../interfaces/editor';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from './editor-runtime';

export type ActiveProjectionLane =
  | 'accepted'
  | 'document'
  | 'proposed'
  | 'stored';

export type ActiveReadProjection = Readonly<{
  lane: ActiveProjectionLane;
  value: EditorDocumentValue;
}>;

export type ActiveReadSelection = Readonly<{
  root: string;
  selection: () => Selection;
}>;

export type ActiveRootScope = Readonly<{
  activeChildrenRoot?: string;
  activeUpdateRoot?: string;
  currentChildrenRoot: string;
}>;

export type ActiveScopeFrame = Readonly<{
  activeChildrenRoot: string | undefined;
  activeReadViewWrapper: (<T>(fn: () => T) => T) | undefined;
  activeUpdateRoot: string | undefined;
  authoredUpdateView: Editor | undefined;
  documentViewReadDepth: number;
  readProjection: ActiveReadProjection | undefined;
  readProjectionRoot: string | undefined;
  readSelection: ActiveReadSelection | undefined;
  routedCallerScope: ActiveRootScope | undefined;
  viewReadRoot: string | undefined;
}>;

const EMPTY_ACTIVE_SCOPE_FRAME: ActiveScopeFrame = Object.freeze({
  activeChildrenRoot: undefined,
  activeReadViewWrapper: undefined,
  activeUpdateRoot: undefined,
  authoredUpdateView: undefined,
  documentViewReadDepth: 0,
  readProjection: undefined,
  readProjectionRoot: undefined,
  readSelection: undefined,
  routedCallerScope: undefined,
  viewReadRoot: undefined,
});

type ActiveScopeStackEntry = {
  frame: ActiveScopeFrame;
  patch: Partial<ActiveScopeFrame>;
};

const ACTIVE_SCOPE_STACK = new WeakMap<Editor, ActiveScopeStackEntry[]>();

/** Read the innermost dynamic scope frame active on `editor`'s runtime owner. */
export const getActiveScopeFrame = (
  editor: EditorRuntimeCarrier
): ActiveScopeFrame =>
  ACTIVE_SCOPE_STACK.get(getEditorRuntimeOwner(editor))?.at(-1)?.frame ??
  EMPTY_ACTIVE_SCOPE_FRAME;

/** Push a derived dynamic scope frame and return a LIFO restore callback. */
export const pushActiveScopeFrame = (
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  let stack = ACTIVE_SCOPE_STACK.get(owner);
  const previous = stack?.at(-1)?.frame ?? EMPTY_ACTIVE_SCOPE_FRAME;
  const entry: ActiveScopeStackEntry = {
    frame: {
      ...previous,
      ...patch,
    },
    patch,
  };

  if (stack) {
    stack.push(entry);
  } else {
    stack = [entry];
    ACTIVE_SCOPE_STACK.set(owner, stack);
  }

  let restored = false;

  return () => {
    if (restored) return;
    restored = true;
    const currentStack = ACTIVE_SCOPE_STACK.get(owner);

    if (!currentStack) return;
    if (currentStack.at(-1) === entry) {
      currentStack.pop();
    } else {
      const index = currentStack.lastIndexOf(entry);

      if (index !== -1) {
        currentStack.splice(index, 1);
        for (let i = index; i < currentStack.length; i += 1) {
          const base = currentStack[i - 1]?.frame ?? EMPTY_ACTIVE_SCOPE_FRAME;
          const current = currentStack[i];

          if (!current) continue;
          current.frame = {
            ...base,
            ...current.patch,
          };
        }
      }
    }
    if (currentStack.length === 0) {
      ACTIVE_SCOPE_STACK.delete(owner);
    }
  };
};

/** Run `fn` inside a derived dynamic scope frame on `editor`'s runtime owner. */
export const withActiveScopeFrame = <T>(
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>,
  fn: () => T
): T => {
  const restore = pushActiveScopeFrame(editor, patch);

  try {
    return fn();
  } finally {
    restore();
  }
};
