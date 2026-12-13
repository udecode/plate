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

type ScopeEntry = {
  keys: string[];
  prevs: unknown[];
  restored: boolean;
};

type ScopeSlot = {
  count: number;
  entries: ScopeEntry[] | undefined;
  frame: MutableActiveScopeFrame;
  pushedCount: number;
};

const FALLBACK_ACTIVE_SCOPES = new WeakMap<Editor, ScopeSlot>();

const createScopeSlot = (): ScopeSlot => ({
  count: 0,
  entries: undefined,
  frame: { ...EMPTY_ACTIVE_SCOPE_FRAME },
  pushedCount: 0,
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

const restoreKeyUnderEntries = (
  scope: ScopeSlot,
  key: string,
  prev: unknown,
  startIndex: number
) => {
  const { entries } = scope;

  if (entries) {
    for (let j = startIndex; j < entries.length; j += 1) {
      const kIdx = entries[j].keys.indexOf(key);

      if (kIdx !== -1) {
        entries[j].prevs[kIdx] = prev;

        return;
      }
    }
  }
  (scope.frame as Record<string, unknown>)[key] = prev;
};

const releaseTrackedEntry = (
  scope: ScopeSlot,
  entry: ScopeEntry,
  isPushed: boolean
) => {
  if (entry.restored) return;
  entry.restored = true;
  if (isPushed) scope.pushedCount -= 1;
  scope.count -= 1;

  const { entries } = scope;
  const frame = scope.frame as Record<string, unknown>;

  if (!entries) {
    for (let i = 0; i < entry.keys.length; i += 1) {
      frame[entry.keys[i]] = entry.prevs[i];
    }

    return;
  }

  const lastIndex = entries.length - 1;

  if (lastIndex >= 0 && entries[lastIndex] === entry) {
    entries.pop();
    for (let i = 0; i < entry.keys.length; i += 1) {
      frame[entry.keys[i]] = entry.prevs[i];
    }

    return;
  }

  const idx = entries.lastIndexOf(entry);

  if (idx === -1) return;
  entries.splice(idx, 1);
  for (let i = 0; i < entry.keys.length; i += 1) {
    restoreKeyUnderEntries(scope, entry.keys[i], entry.prevs[i], idx);
  }
};

const withTrackedScopeEntry = <T>(
  scope: ScopeSlot,
  keys: string[],
  prevs: unknown[],
  fn: () => T
): T => {
  const entry: ScopeEntry = { keys, prevs, restored: false };

  (scope.entries ??= []).push(entry);
  scope.count += 1;
  try {
    return fn();
  } finally {
    releaseTrackedEntry(scope, entry, false);
  }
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
  const previous =
    existing && existing.count > 0
      ? existing.frame[key]
      : EMPTY_ACTIVE_SCOPE_FRAME[key];

  if (Object.is(previous, value)) return fn();

  const scope = existing ?? getOrCreateScopeSlot(editor);

  scope.frame[key] = value;
  if (scope.pushedCount > 0) {
    return withTrackedScopeEntry(scope, [key], [previous], fn);
  }

  scope.count += 1;
  try {
    return fn();
  } finally {
    if (scope.pushedCount === 0) {
      scope.frame[key] = previous;
    } else {
      restoreKeyUnderEntries(scope, key, previous, 0);
    }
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
  const base = scope.count > 0 ? scope.frame : EMPTY_ACTIVE_SCOPE_FRAME;
  const frame = scope.frame as Record<string, unknown>;
  const keys: string[] = [];
  const prevs: unknown[] = [];

  for (const key in patch) {
    if (!Object.hasOwn(patch, key)) continue;
    const next = patch[key as keyof ActiveScopeFrame];
    const prev = base[key as keyof ActiveScopeFrame];

    if (!Object.is(prev, next)) {
      keys.push(key);
      prevs.push(prev);
      frame[key] = next;
    }
  }
  if (keys.length === 0) return NOOP_RESTORE;

  const entry: ScopeEntry = { keys, prevs, restored: false };

  (scope.entries ??= []).push(entry);
  scope.count += 1;
  scope.pushedCount += 1;

  return () => {
    releaseTrackedEntry(scope, entry, true);
  };
};

/** Run `fn` inside a derived dynamic scope frame on `editor`'s runtime owner. */
export const withActiveScopeFrame = <T>(
  editor: EditorRuntimeCarrier,
  patch: Partial<ActiveScopeFrame>,
  fn: () => T
): T => {
  const existing = readScopeSlot(editor);
  const base =
    existing && existing.count > 0 ? existing.frame : EMPTY_ACTIVE_SCOPE_FRAME;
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
  if (scope.pushedCount > 0) {
    const keys = extraKeys ? [firstKey, ...extraKeys] : [firstKey];
    const prevs = extraPrevs ? [firstPrev, ...extraPrevs] : [firstPrev];

    return withTrackedScopeEntry(scope, keys, prevs, fn);
  }

  scope.count += 1;
  try {
    return fn();
  } finally {
    if (scope.pushedCount === 0) {
      frame[firstKey] = firstPrev;
      if (extraKeys && extraPrevs) {
        for (let i = 0; i < extraKeys.length; i += 1) {
          frame[extraKeys[i]] = extraPrevs[i];
        }
      }
    } else {
      restoreKeyUnderEntries(scope, firstKey, firstPrev, 0);
      if (extraKeys && extraPrevs) {
        for (let i = 0; i < extraKeys.length; i += 1) {
          restoreKeyUnderEntries(scope, extraKeys[i], extraPrevs[i], 0);
        }
      }
    }
    scope.count -= 1;
  }
};

export const withActiveReadViewScope = <T>(
  editor: EditorRuntimeCarrier,
  wrap: (<R>(fn: () => R) => R) | undefined,
  read: () => T
): T => withActiveScopeField(editor, 'activeReadViewWrapper', wrap, read);

export const withEditorViewSelectionRead = <T>(
  editor: EditorRuntimeCarrier,
  root: string | undefined,
  read: () => T
): T => withActiveScopeField(editor, 'viewReadRoot', root, read);
