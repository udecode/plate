import {
  createEditorViewRuntime,
  type LayeredEditorView,
  projectEditorView,
} from '../editor-runtime-view';
import type {
  AnyEditor as Editor,
  EditorStateViewProvider,
  EditorView,
  NamedRootKey,
  Value,
} from '../interfaces/editor';
import { EditorLensError } from '../interfaces/lens';
import { isDocumentView } from './document-view-read';
import { getBaseCallRoot } from './draft-selection';
import {
  type EditorRuntimeCarrier,
  type EditorRuntimeOwnerOf,
  getEditorRuntimeOwner,
} from './editor-runtime';
import {
  canBindEditorHistoryCoordinator,
  markPrimaryCoordinatorPresentation,
} from './history-coordinator';
import {
  getEditorViewLens,
  getViewLensSession,
  isEditorLensView,
} from './lens-host';
import { notifyObservers, runEditorObserver } from './lifecycle-error';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import { getUpdateView } from './transaction-view';
import {
  getBaseViewPresentation,
  getViewPresentation,
  retainPresentation,
  type ViewPresentation,
} from './view-presentation';
import { isProposeOnlyView } from './view-scope';

type WithMountedPresentation = {
  <const TEditor extends EditorStateViewProvider<() => unknown>>(
    editor: TEditor,
    view: Editor,
    nested?: boolean
  ): LayeredEditorView<TEditor>;
  <V extends Value, TPlugins extends readonly unknown[] = readonly []>(
    editor: Editor<V, TPlugins>,
    view: Editor,
    nested?: boolean
  ): EditorView<V, TPlugins>;
};

const MOUNTED_PRESENTATIONS = new WeakMap<
  object,
  { mountedIn: Editor | undefined; presentation: ViewPresentation }
>();

export const retainViewPresentation = (editor: Editor) =>
  retainPresentation(getViewPresentation(editor));

type MountedViews = {
  counts: Map<ViewPresentation, number>;
  listeners: Set<(hasPeers: boolean) => void>;
};

const MOUNTED_VIEWS = new WeakMap<object, MountedViews>();

export const mountViewPeer = (
  view: Editor,
  onPeers: (hasPeers: boolean) => void
) => {
  const owner = getEditorRuntimeOwner(view);
  const presentation = getViewPresentation(view);
  const mounted = MOUNTED_VIEWS.get(owner) ?? {
    counts: new Map(),
    listeners: new Set(),
  };
  const { counts, listeners } = mounted;
  const change = (step: () => void) => {
    const before = counts.size > 1;

    step();
    if (counts.size > 1 !== before) {
      const hasPeers = counts.size > 1;

      notifyObservers(owner, listeners, 'commit-listener', (listener) => {
        listener(hasPeers);
      });
    }
  };

  MOUNTED_VIEWS.set(owner, mounted);
  change(() => {
    counts.set(presentation, (counts.get(presentation) ?? 0) + 1);
  });
  listeners.add(onPeers);
  if (counts.size > 1) {
    runEditorObserver(owner, 'commit-listener', () => {
      onPeers(true);
    });
  }

  let released = false;

  return () => {
    if (released) return;

    released = true;
    listeners.delete(onPeers);
    change(() => {
      const count = (counts.get(presentation) ?? 1) - 1;

      if (count > 0) counts.set(presentation, count);
      else counts.delete(presentation);
    });
    if (counts.size === 0) MOUNTED_VIEWS.delete(owner);
  };
};

const MOUNTED_PRESENTATION_WRAPPERS = new WeakSet<object>();

export const withMountedPresentation: WithMountedPresentation = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  view: Editor,
  nested = false
): EditorView<V, TPlugins> => {
  if (getEditorRuntimeOwner(view) !== getEditorRuntimeOwner(editor)) {
    throw new TypeError(
      'A mounted presentation must come from a view of the same editor.'
    );
  }
  if (isProposeOnlyView(editor) || isProposeOnlyView(view)) {
    throw new Error(
      'A propose-only view cannot be mounted in a DOM or React surface.'
    );
  }

  const presentation = getViewPresentation(view);
  if (canBindEditorHistoryCoordinator(view)) {
    markPrimaryCoordinatorPresentation(presentation);
  }
  const mountedIn = nested ? view : undefined;
  const carriedLens = getEditorViewLens(editor)
    ? undefined
    : getEditorViewLens(view);
  const mounted = createEditorViewRuntime(
    editor,
    {
      ...(carriedLens ? { lens: carriedLens } : {}),
      root: editor.read.view.root(),
    },
    presentation,
    undefined,
    mountedIn
  );

  MOUNTED_PRESENTATIONS.set(mounted, { mountedIn, presentation });
  if (!nested) {
    MOUNTED_PRESENTATION_WRAPPERS.add(view);
  }

  return mounted;
};

export const isMountedPresentationWrapper = (editor: object) =>
  MOUNTED_PRESENTATION_WRAPPERS.has(editor);

export const getCarriedMount = (editor: object) =>
  MOUNTED_PRESENTATIONS.get(editor);

type RootEditorOf = (
  root: NamedRootKey | undefined,
  readOnly?: boolean
) => Editor;

const ROOT_EDITORS = new WeakMap<object, RootEditorOf>();

export const carryRootEditors = (view: object, rootEditor: RootEditorOf) => {
  ROOT_EDITORS.set(view, rootEditor);
};

export const getCarriedCaretEditor = <TView extends Editor>(view: TView) => {
  const lensSession = getViewLensSession(view);

  if (lensSession) {
    const caretRoot = getBaseCallRoot(getEditorRuntimeOwner(view));
    const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;

    if (caretRoot === viewRoot || !lensSession.isRootAllowed(caretRoot)) {
      return view;
    }

    return getCarriedRootEditor(view, toPublicRoot(caretRoot));
  }

  return ROOT_EDITORS.get(view)?.(
    toPublicRoot(getBaseCallRoot(getEditorRuntimeOwner(view)))
  ) as TView | undefined;
};

const CARRIED_LENS_ROOT_EDITORS = new WeakMap<object, Map<string, Editor>>();

export const getCarriedRootEditor = <TView extends Editor>(
  view: TView,
  root?: NamedRootKey,
  readOnly?: boolean
) => {
  const lensSession = getViewLensSession(view);

  if (lensSession) {
    const viewRoot = view.read.view.root();

    if ((root ?? 'main') === (viewRoot ?? 'main') && readOnly === undefined) {
      return view;
    }

    const cacheKey = `${root ?? ''}\u0000${readOnly === undefined ? '' : String(readOnly)}`;
    let cache = CARRIED_LENS_ROOT_EDITORS.get(view);

    if (!cache) {
      cache = new Map();
      CARRIED_LENS_ROOT_EDITORS.set(view, cache);
    }
    const existing = cache.get(cacheKey);

    if (existing) return existing as TView;

    const created = projectEditorView(view, {
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(root !== undefined ? { root } : {}),
    });

    cache.set(cacheKey, created);

    return created as unknown as TView;
  }

  return ROOT_EDITORS.get(view)?.(root, readOnly) as TView | undefined;
};

type OptionalRuntimeRootEditorLookup = () => RootEditorOf | null;

let optionalRuntimeRootEditorLookup: OptionalRuntimeRootEditorLookup | null =
  null;

export const registerOptionalRuntimeRootEditorLookup = (
  lookup: OptionalRuntimeRootEditorLookup
) => {
  optionalRuntimeRootEditorLookup = lookup;
};

export const readOptionalRuntimeRootEditorLookup = (): RootEditorOf | null =>
  optionalRuntimeRootEditorLookup?.() ?? null;

export const getPublicEditorRuntimeOwner = <
  TEditor extends EditorRuntimeCarrier,
>(
  editor: TEditor
): EditorRuntimeOwnerOf<TEditor> => {
  if (isProposeOnlyView(editor)) {
    throw new Error('Cannot access the runtime owner of a propose-only view.');
  }
  if (isDocumentView(editor)) {
    throw new Error('Cannot access the runtime owner of a document view.');
  }
  if (isEditorLensView(editor)) {
    throw new EditorLensError(
      'confinement-violation',
      'Cannot access the runtime owner of a lens view.'
    );
  }

  return getEditorRuntimeOwner(
    editor
  ) as unknown as EditorRuntimeOwnerOf<TEditor>;
};

export const buildPluginRootTransaction = (
  editor: Editor,
  root: string,
  presentation: ViewPresentation | undefined
) => {
  const view = createEditorViewRuntime(
    editor,
    { root: toPublicRoot(root) },
    presentation ?? getBaseViewPresentation(getEditorRuntimeOwner(editor))
  );

  return getUpdateView(view);
};
