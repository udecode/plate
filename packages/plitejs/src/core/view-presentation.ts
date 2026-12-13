import type {
  AnyEditor as Editor,
  EditorUpdateTag,
  RootKey,
} from '../interfaces/editor';
import { getEditorRuntime, getEditorRuntimeOwner } from './editor-runtime';
import { runCleanupsLifo } from './editor-view-lifetime';
import { EditorRefusalError } from './refusal';

declare const viewPresentationBrand: unique symbol;

export type ViewPresentation = { readonly [viewPresentationBrand]: true };

export type ProposeOnlyCapability = Readonly<{
  authorId: string;
  root: RootKey;
  writePolicy: 'propose-only';
}>;

const PROPOSE_ONLY = new WeakMap<ViewPresentation, ProposeOnlyCapability>();
const PROPOSE_ONLY_EDITORS = new WeakSet<object>();

export type ModeReadOnlyReason = 'document' | 'joined';

const MODE_READ_ONLY_RUNTIMES = new WeakMap<object, ModeReadOnlyReason>();

export const registerModeReadOnlyRuntime = (
  runtime: object,
  reason: ModeReadOnlyReason
): void => {
  MODE_READ_ONLY_RUNTIMES.set(runtime, reason);
};

export const assertWritablePresentationMode = (
  runtime: object,
  mode: 'authored' | 'viewing'
): void => {
  const reason = MODE_READ_ONLY_RUNTIMES.get(runtime);

  if (reason === 'document') {
    throw new Error(
      mode === 'viewing'
        ? 'Cannot change Viewing mode on a document view.'
        : 'Cannot change authored mode on a document view.'
    );
  }
  if (reason === 'joined') {
    throw new Error(
      mode === 'viewing'
        ? 'Cannot change Viewing mode on a view derived from another view.'
        : 'Cannot change authored mode on a view derived from another view.'
    );
  }
};

export const registerProposeOnlyEditor = (editor: object): void => {
  PROPOSE_ONLY_EDITORS.add(editor);
};

export const isProposeOnlyEditor = (editor: object): boolean =>
  PROPOSE_ONLY_EDITORS.has(editor);

export const PRIVILEGED_PROPOSE_ONLY_TAGS: ReadonlySet<EditorUpdateTag> =
  new Set(['collaboration', 'historic', 'history-restore', 'skip-collab']);

export const HISTORY_PROPOSE_ONLY_TAGS: ReadonlySet<EditorUpdateTag> = new Set([
  'history-isolate',
  'history-merge',
  'history-push',
]);

export const createProposeOnlyPresentation = (
  capability: ProposeOnlyCapability
): ViewPresentation => {
  const presentation = createViewPresentation();

  PROPOSE_ONLY.set(presentation, Object.freeze({ ...capability }));

  return presentation;
};

export const getProposeOnlyCapability = (
  presentation: ViewPresentation | undefined
): ProposeOnlyCapability | undefined =>
  presentation ? PROPOSE_ONLY.get(presentation) : undefined;

export const isProposeOnlyPresentation = (
  presentation: ViewPresentation | undefined
): boolean => getProposeOnlyCapability(presentation) !== undefined;

export const refuseWritePolicy = (
  operation: string,
  message = `A propose-only view does not allow ${operation}.`
): never => {
  throw new EditorRefusalError(
    Object.freeze({ operation, reason: 'write-policy' as const }),
    message
  );
};

type PresentationLife = {
  listeners: Set<() => void>;
  retainers: number;
};

export type OwnerCompositionScope = Readonly<{
  blockIds: ReadonlySet<string>;
  root: string;
}>;

const LIVES = new WeakMap<ViewPresentation, PresentationLife>();
const BASE_PRESENTATIONS = new WeakMap<object, ViewPresentation>();
const STATE_PRESENTATIONS = new WeakMap<object, ViewPresentation>();
const VIEWING = new WeakSet<ViewPresentation>();
const COMPOSING = new WeakMap<ViewPresentation, Set<object>>();
const OWNER_COMPOSING = new WeakMap<object, Set<object>>();
const OWNER_COMPOSITION_SCOPES = new WeakMap<
  object,
  Map<object, OwnerCompositionScope>
>();
const OWNER_COMPOSING_LISTENERS = new WeakMap<object, Set<() => void>>();

export const isOwnerComposingState = (owner: object) =>
  OWNER_COMPOSING.has(owner);

export const getOwnerCompositionScopeState = (
  owner: object
): OwnerCompositionScope | null => {
  const scopes = OWNER_COMPOSITION_SCOPES.get(owner);

  if (!scopes || scopes.size === 0) return null;

  const composingViews = OWNER_COMPOSING.get(owner);

  if (composingViews && composingViews.size > 0) {
    for (const view of composingViews) {
      if (!scopes.has(view)) return null;
    }
  }

  let mergedRoot: string | null = null;
  let singleScope: OwnerCompositionScope | null = null;
  let hasEmptyScope = false;
  const mergedIds = new Set<string>();

  for (const [view, scope] of scopes) {
    if (
      composingViews &&
      composingViews.size > 0 &&
      !composingViews.has(view)
    ) {
      continue;
    }
    if (mergedRoot === null) {
      mergedRoot = scope.root;
      singleScope = scope;
    } else if (mergedRoot !== scope.root) {
      return null;
    } else {
      singleScope = null;
    }
    if (scope.blockIds.size === 0) {
      hasEmptyScope = true;
    } else {
      for (const id of scope.blockIds) {
        mergedIds.add(id);
      }
    }
  }

  if (mergedRoot === null) return null;
  if (hasEmptyScope) {
    return Object.freeze({
      blockIds: new Set<string>(),
      root: mergedRoot,
    });
  }
  if (singleScope) return singleScope;

  return Object.freeze({
    blockIds: mergedIds,
    root: mergedRoot,
  });
};

export const setOwnerCompositionScopeState = (
  owner: object,
  scope: OwnerCompositionScope | null,
  view: object = owner
) => {
  if (!scope) {
    const scopes = OWNER_COMPOSITION_SCOPES.get(owner);

    if (!scopes) return;
    if (view === owner) {
      OWNER_COMPOSITION_SCOPES.delete(owner);
    } else {
      scopes.delete(view);
      if (scopes.size === 0) OWNER_COMPOSITION_SCOPES.delete(owner);
    }

    return;
  }

  const scopes =
    OWNER_COMPOSITION_SCOPES.get(owner) ??
    new Map<object, OwnerCompositionScope>();

  scopes.set(view, scope);
  OWNER_COMPOSITION_SCOPES.set(owner, scopes);
};

export const setOwnerComposing = (
  owner: object,
  view: object,
  composing: boolean
) => {
  const views = OWNER_COMPOSING.get(owner) ?? new Set<object>();
  const was = views.size > 0;

  if (composing) views.add(view);
  else {
    views.delete(view);
    const scopes = OWNER_COMPOSITION_SCOPES.get(owner);

    if (scopes) {
      scopes.delete(view);
      if (scopes.size === 0) OWNER_COMPOSITION_SCOPES.delete(owner);
    }
  }
  if (views.size > 0) OWNER_COMPOSING.set(owner, views);
  else {
    OWNER_COMPOSING.delete(owner);
    OWNER_COMPOSITION_SCOPES.delete(owner);
  }

  const now = views.size > 0;

  if (was !== now) {
    const listeners = OWNER_COMPOSING_LISTENERS.get(owner);

    if (listeners) {
      for (const listener of [...listeners]) listener();
    }
  }

  return was !== now;
};

export const subscribeOwnerComposingState = (
  owner: object,
  listener: () => void
) => {
  let listeners = OWNER_COMPOSING_LISTENERS.get(owner);

  if (!listeners) {
    listeners = new Set();
    OWNER_COMPOSING_LISTENERS.set(owner, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) OWNER_COMPOSING_LISTENERS.delete(owner);
  };
};

export const isPresentationViewing = (presentation: ViewPresentation) =>
  VIEWING.has(presentation);

export const isPresentationComposing = (presentation: ViewPresentation) =>
  COMPOSING.has(presentation);

export const setPresentationComposing = (
  presentation: ViewPresentation,
  view: object,
  composing: boolean
) => {
  const views = COMPOSING.get(presentation) ?? new Set<object>();
  const was = views.size > 0;

  if (composing) views.add(view);
  else views.delete(view);
  if (views.size > 0) COMPOSING.set(presentation, views);
  else COMPOSING.delete(presentation);

  return was !== views.size > 0;
};

export const setPresentationViewing = (
  presentation: ViewPresentation,
  viewing: boolean
) => {
  if (VIEWING.has(presentation) === viewing) return false;
  if (viewing) VIEWING.add(presentation);
  else VIEWING.delete(presentation);

  return true;
};

export const setStatePresentation = (
  state: object,
  presentation: ViewPresentation
) => {
  STATE_PRESENTATIONS.set(state, presentation);
};

export const getStateViewPresentation = (
  state: object
): ViewPresentation | undefined => STATE_PRESENTATIONS.get(state);

export const createViewPresentation = () =>
  Object.freeze({}) as ViewPresentation;

export const getBaseViewPresentation = (owner: object) => {
  let presentation = BASE_PRESENTATIONS.get(owner);

  if (!presentation) {
    presentation = createViewPresentation();
    BASE_PRESENTATIONS.set(owner, presentation);
  }

  return presentation;
};

const lifeOf = (presentation: ViewPresentation) => {
  let life = LIVES.get(presentation);

  if (!life) {
    life = { listeners: new Set(), retainers: 0 };
    LIVES.set(presentation, life);
  }

  return life;
};

export const isViewPresentationRetained = (presentation: ViewPresentation) =>
  (LIVES.get(presentation)?.retainers ?? 0) > 0;

export const retainPresentation = (
  presentation: ViewPresentation
): (() => void) => {
  const life = lifeOf(presentation);
  let retained = true;

  life.retainers += 1;

  return () => {
    if (!retained) return;

    retained = false;
    life.retainers -= 1;
    if (life.retainers > 0) return;

    LIVES.delete(presentation);
    runCleanupsLifo(life.listeners, 'View presentation release failed.');
  };
};

export const onPresentationRelease = (
  presentation: ViewPresentation,
  listener: () => void
): (() => void) => {
  const { listeners } = lifeOf(presentation);

  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const getOwnViewPresentation = (editor: Editor) =>
  getEditorRuntime(editor).presentation;

export const getViewPresentation = (editor: Editor) =>
  getOwnViewPresentation(editor) ??
  getBaseViewPresentation(getEditorRuntimeOwner(editor));
