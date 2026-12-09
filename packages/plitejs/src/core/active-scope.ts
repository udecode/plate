import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  Selection,
} from '../interfaces/editor';
import type { IndexSchemaView } from '../interfaces/index-engine';
import {
  type EditorRuntimeCarrier,
  type EditorRuntimeSlot,
  getEditorRuntimeOwner,
  getEditorRuntimeSlot,
} from './editor-runtime';

export type LensIndexHost = Readonly<{
  createSchemaView: (owner: Editor) => IndexSchemaView;
  readIndex: (
    editor: Editor,
    handle: unknown,
    key?: string | number
  ) => unknown;
}>;

let lensIndexHost: LensIndexHost | null = null;

/** Register index-engine callbacks for lens stage reads (avoids circular imports). */
export const registerLensIndexHost = (host: LensIndexHost): void => {
  lensIndexHost = host;
};

/** Return the registered index-engine host, if initialized. */
export const getLensIndexHost = (): LensIndexHost | null => lensIndexHost;

export type ActiveProjectionLane =
  | 'accepted'
  | 'document'
  | 'proposed'
  | 'stored';

type ActiveReadProjection = Readonly<{
  lane: ActiveProjectionLane;
  value: EditorDocumentValue;
}>;

type ActiveReadSelection = Readonly<{
  root: string;
  selection: () => Selection;
}>;

type ActiveRootScope = Readonly<{
  activeChildrenRoot?: string;
  activeUpdateRoot?: string;
  currentChildrenRoot: string;
}>;

export type ActiveLensProjection = Readonly<{
  document: EditorDocumentValue;
  indexRevision: number;
  readRecords: unknown;
  session: object;
  sessionRecords: unknown;
  snapshot?: unknown;
  subscribeDirty?: (listener: () => void) => () => void;
}>;

export type ActiveScopeFrame = Readonly<{
  activeChildrenRoot: string | undefined;
  activeReadViewWrapper: (<T>(fn: () => T) => T) | undefined;
  activeUpdateRoot: string | undefined;
  authoredPreLiftedProposal: boolean;
  authoredUpdateView: Editor | undefined;
  documentViewReadDepth: number;
  lensProjection: ActiveLensProjection | undefined;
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
  authoredPreLiftedProposal: false,
  authoredUpdateView: undefined,
  documentViewReadDepth: 0,
  lensProjection: undefined,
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

const resolveOwnerSlot = (
  editor: EditorRuntimeCarrier
): EditorRuntimeSlot | undefined =>
  getEditorRuntimeSlot(editor)?.ownerSlot ??
  getEditorRuntimeSlot(getEditorRuntimeOwner(editor));

const readActiveScopeStack = (
  editor: EditorRuntimeCarrier
): ActiveScopeStackEntry[] | undefined => {
  const ownerSlot = resolveOwnerSlot(editor);

  if (ownerSlot) {
    return ownerSlot.activeScopeStack as ActiveScopeStackEntry[] | undefined;
  }

  return ACTIVE_SCOPE_STACK.get(getEditorRuntimeOwner(editor));
};

const getOrCreateActiveScopeStack = (
  editor: EditorRuntimeCarrier
): ActiveScopeStackEntry[] => {
  const ownerSlot = resolveOwnerSlot(editor);

  if (ownerSlot) {
    let stack = ownerSlot.activeScopeStack as
      | ActiveScopeStackEntry[]
      | undefined;

    if (!stack) {
      stack = [];
      ownerSlot.activeScopeStack = stack;
    }

    return stack;
  }

  const owner = getEditorRuntimeOwner(editor);
  let stack = ACTIVE_SCOPE_STACK.get(owner);

  if (!stack) {
    stack = [];
    ACTIVE_SCOPE_STACK.set(owner, stack);
  }

  return stack;
};

/** Read the innermost dynamic scope frame active on `editor`'s runtime owner. */
export const getActiveScopeFrame = (
  editor: EditorRuntimeCarrier
): ActiveScopeFrame =>
  readActiveScopeStack(editor)?.at(-1)?.frame ?? EMPTY_ACTIVE_SCOPE_FRAME;

/** Push a derived dynamic scope frame and return a LIFO restore callback. */
export const pushActiveScopeFrame = (
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>
): (() => void) => {
  const stack = getOrCreateActiveScopeStack(editor);
  const previous = stack.at(-1)?.frame ?? EMPTY_ACTIVE_SCOPE_FRAME;
  const entry: ActiveScopeStackEntry = {
    frame: {
      ...previous,
      ...patch,
    },
    patch,
  };

  stack.push(entry);

  let restored = false;

  return () => {
    if (restored) return;
    restored = true;

    if (stack.at(-1) === entry) {
      stack.pop();
    } else {
      const index = stack.lastIndexOf(entry);

      if (index !== -1) {
        stack.splice(index, 1);
        for (let i = index; i < stack.length; i += 1) {
          const base = stack[i - 1]?.frame ?? EMPTY_ACTIVE_SCOPE_FRAME;
          const current = stack[i];

          if (!current) continue;
          current.frame = {
            ...base,
            ...current.patch,
          };
        }
      }
    }
  };
};

/** Run `fn` inside a derived dynamic scope frame on `editor`'s runtime owner. */
export const withActiveScopeFrame = <T>(
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>,
  fn: () => T
): T => {
  const stack = readActiveScopeStack(editor);
  const previous = stack?.at(-1)?.frame ?? EMPTY_ACTIVE_SCOPE_FRAME;
  let changed = false;

  for (const key in patch) {
    if (
      !Object.is(
        previous[key as keyof ActiveScopeFrame],
        patch[key as keyof ActiveScopeFrame]
      )
    ) {
      changed = true;
      break;
    }
  }
  if (!changed) {
    return fn();
  }

  const restore = pushActiveScopeFrame(editor, patch);

  try {
    return fn();
  } finally {
    restore();
  }
};
