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

type MutableActiveScopeFrame = {
  -readonly [K in keyof ActiveScopeFrame]: ActiveScopeFrame[K];
};

type ScopeSlot = {
  count: number;
  frame: MutableActiveScopeFrame;
};

const FALLBACK_ACTIVE_SCOPES = new WeakMap<Editor, ScopeSlot>();

const createScopeSlot = (): ScopeSlot => ({
  count: 0,
  frame: { ...EMPTY_ACTIVE_SCOPE_FRAME },
});

const resolveOwnerSlot = (
  editor: EditorRuntimeCarrier
): EditorRuntimeSlot | undefined => {
  const slot = getEditorRuntimeSlot(editor);

  return slot
    ? (slot.ownerSlot ?? getEditorRuntimeSlot(slot.owner))
    : getEditorRuntimeSlot(getEditorRuntimeOwner(editor));
};

const readScopeSlot = (editor: EditorRuntimeCarrier): ScopeSlot | undefined => {
  const ownerSlot = resolveOwnerSlot(editor);

  return ownerSlot
    ? (ownerSlot.activeScope as ScopeSlot | undefined)
    : FALLBACK_ACTIVE_SCOPES.get(getEditorRuntimeOwner(editor));
};

const getOrCreateScopeSlot = (editor: EditorRuntimeCarrier): ScopeSlot => {
  const ownerSlot = resolveOwnerSlot(editor);

  if (ownerSlot) {
    return (ownerSlot.activeScope ??= createScopeSlot()) as ScopeSlot;
  }

  const owner = getEditorRuntimeOwner(editor);
  let scope = FALLBACK_ACTIVE_SCOPES.get(owner);

  if (!scope) {
    scope = createScopeSlot();
    FALLBACK_ACTIVE_SCOPES.set(owner, scope);
  }

  return scope;
};

/** Read the innermost dynamic scope frame active on `editor`'s runtime owner. */
export const getActiveScopeFrame = (
  editor: EditorRuntimeCarrier
): ActiveScopeFrame => {
  const scope = readScopeSlot(editor);

  return scope && scope.count > 0 ? scope.frame : EMPTY_ACTIVE_SCOPE_FRAME;
};

/** Run `fn` with a single dynamic scope field overridden on `editor`'s runtime owner. */
export const withActiveScopeField = <K extends keyof ActiveScopeFrame, T>(
  editor: EditorRuntimeCarrier,
  key: K,
  value: ActiveScopeFrame[K],
  fn: () => T
): T => {
  const existing = readScopeSlot(editor);
  const previous = existing
    ? existing.frame[key]
    : EMPTY_ACTIVE_SCOPE_FRAME[key];

  if (Object.is(previous, value)) return fn();

  const scope = existing ?? getOrCreateScopeSlot(editor);

  scope.frame[key] = value;
  scope.count += 1;

  try {
    return fn();
  } finally {
    scope.frame[key] = previous;
    scope.count -= 1;
  }
};

const NOOP_RESTORE = () => {};

/** Push a derived dynamic scope frame and return a LIFO restore callback. */
export const pushActiveScopeFrame = (
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>
): (() => void) => {
  const scope = getOrCreateScopeSlot(editor);
  const frame = scope.frame as Record<string, unknown>;
  const keys: string[] = [];
  const prevs: unknown[] = [];

  for (const key in patch) {
    if (!Object.hasOwn(patch, key)) continue;
    const next = patch[key as keyof ActiveScopeFrame];

    if (!Object.is(frame[key], next)) {
      keys.push(key);
      prevs.push(frame[key]);
      frame[key] = next;
    }
  }
  if (keys.length === 0) return NOOP_RESTORE;

  scope.count += 1;
  let restored = false;

  return () => {
    if (restored) return;
    restored = true;
    for (let i = 0; i < keys.length; i += 1) frame[keys[i]] = prevs[i];
    scope.count -= 1;
  };
};

/** Run `fn` inside a derived dynamic scope frame on `editor`'s runtime owner. */
export const withActiveScopeFrame = <T>(
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>,
  fn: () => T
): T => {
  const existing = readScopeSlot(editor);
  const base = existing ? existing.frame : EMPTY_ACTIVE_SCOPE_FRAME;
  let firstKey: string | undefined;
  let firstPrev: unknown;
  let extraKeys: string[] | undefined;
  let extraPrevs: unknown[] | undefined;

  for (const key in patch) {
    if (!Object.hasOwn(patch, key)) continue;
    const prev = base[key as keyof ActiveScopeFrame];

    if (Object.is(prev, patch[key as keyof ActiveScopeFrame])) continue;
    if (firstKey === undefined) {
      firstKey = key;
      firstPrev = prev;
    } else {
      (extraKeys ??= []).push(key);
      (extraPrevs ??= []).push(prev);
    }
  }
  if (firstKey === undefined) return fn();

  const scope = existing ?? getOrCreateScopeSlot(editor);
  const frame = scope.frame as Record<string, unknown>;

  frame[firstKey] = patch[firstKey as keyof ActiveScopeFrame];
  if (extraKeys) {
    for (const key of extraKeys) {
      frame[key] = patch[key as keyof ActiveScopeFrame];
    }
  }
  scope.count += 1;
  try {
    return fn();
  } finally {
    frame[firstKey] = firstPrev;
    if (extraKeys && extraPrevs) {
      for (let i = 0; i < extraKeys.length; i += 1) {
        frame[extraKeys[i]] = extraPrevs[i];
      }
    }
    scope.count -= 1;
  }
};
