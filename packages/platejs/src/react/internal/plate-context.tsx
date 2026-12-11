import React from 'react';

import { subscribeEditorDOMScope } from '../../dom/plite-dom.internal';
import {
  getCarriedCaretEditor,
  getInternalEditorRuntimeOwner,
  getViewPresentation,
  markRootViewInteraction,
  readCaretViewIn,
  readRootViewUse,
  readShownViewUse,
  type RuntimeAnyEditor,
  subscribeCaretTarget,
  subscribeSharedEditorViewState,
  subscribeShownViewUse,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import type { NodeComponent } from '../../lib/plugin/PluginDefinition';
import type { Editor } from '../editor/Editor';
import { trackEditableFocus } from '../stores/plate-controller/document-focus.internal';
import { useEditorContext, useOptionalEditorContext } from './plite-components';

export type PlateTarget = {
  editor: Editor;
  containerRef: React.RefObject<HTMLDivElement | null>;
  editableRef: React.RefObject<HTMLElement | null>;
};

export type ViewFact = 'composing' | 'focused' | 'readOnly';

type ServerFacts = Readonly<Record<ViewFact, boolean>>;

export type PlateModel = Readonly<{
  editor: Editor;
  containerRef: React.RefObject<HTMLDivElement | null>;
}>;

export const NO_PLATE_MODEL_REVISION = Symbol('noEditorModelRevision');

export type PlateRootStore = Readonly<{
  model: PlateModel;
  commit: (readOnly: boolean, modelRevision: unknown) => void;
  commitMainPane: (token: object) => () => void;
  commitOuterRootClaim: (token: object, reused: boolean) => () => void;
  consumeDeferredOuterLock: () => Editor | null;
  getModelRevision: () => unknown;
  getOuterRootView: () => Editor | null;
  getReadOnly: () => boolean;
  isMultiMainPane: () => boolean;
  markDeferredOuterLock: () => void;
  noteMainPaneInRender: (token: object) => boolean;
  peekDeferredOuterLock: () => Editor | null;
  prepare: (readOnly: boolean, modelRevision: unknown) => void;
  releaseOuterRootRenderClaim: (token: object) => void;
  retireOuterRoot: () => void;
  setOuterRootView: (view: Editor) => void;
  subscribeModelRevision: (listener: () => void) => () => void;
  subscribeMultiMainPane: (listener: () => void) => () => void;
  subscribeReadOnly: (listener: () => void) => () => void;
  tryClaimOuterRootInRender: (token: object) => boolean;
}>;

export type PlateContentStore = {
  readonly getDomFrozen: () => boolean;
  readonly getEditorPlaceholder: () => boolean;
  readonly prepareDomFrozen: (frozen: boolean) => void;
  readonly commitDomFrozen: (frozen: boolean) => void;
  readonly prepareEditorPlaceholder: (hasPlaceholder: boolean) => void;
  readonly commitEditorPlaceholder: (hasPlaceholder: boolean) => void;
  readonly subscribeDomFrozen: (listener: () => void) => () => void;
  readonly subscribeEditorPlaceholder: (listener: () => void) => () => void;
};

export const createPlateRootStore = (
  model: PlateModel,
  initialReadOnly: boolean,
  initialModelRevision: unknown,
  retireOuterRoot: () => void
): PlateRootStore => {
  let currentReadOnly = initialReadOnly;
  let notifiedReadOnly = initialReadOnly;
  let currentModelRevision = initialModelRevision;
  let notifiedModelRevision = initialModelRevision;
  let multiMainPane = false;
  let outerRootView: Editor | null = null;
  let committedClaimer: object | null = null;
  let renderClaimer: object | null = null;
  let deferredOuterLock = false;
  let retiringOuterForMultiPane = false;
  const committedMainPanes = new Set<object>();
  const renderMainPanes = new Set<object>();
  const readOnlyListeners = new Set<() => void>();
  const modelRevisionListeners = new Set<() => void>();
  const multiMainPaneListeners = new Set<() => void>();

  return {
    model,
    getModelRevision: () => currentModelRevision,
    getOuterRootView: () => outerRootView,
    getReadOnly: () => currentReadOnly,
    isMultiMainPane: () => multiMainPane,
    markDeferredOuterLock() {
      deferredOuterLock = true;
    },
    peekDeferredOuterLock: () => (deferredOuterLock ? outerRootView : null),
    consumeDeferredOuterLock() {
      if (!deferredOuterLock) return null;
      deferredOuterLock = false;
      return outerRootView;
    },
    setOuterRootView(view) {
      if (outerRootView !== view) {
        retiringOuterForMultiPane = false;
      }
      outerRootView = view;
    },
    tryClaimOuterRootInRender(token) {
      if (renderClaimer !== null && renderClaimer !== token) {
        return false;
      }
      if (renderClaimer !== token) {
        renderClaimer = token;
        queueMicrotask(() => {
          if (committedClaimer !== token && renderClaimer === token) {
            renderClaimer = committedClaimer;
          }
        });
      }
      return true;
    },
    releaseOuterRootRenderClaim(token) {
      if (renderClaimer === token) {
        renderClaimer = committedClaimer;
      }
    },
    commitOuterRootClaim(token, reused) {
      if (reused) {
        committedClaimer = token;
        renderClaimer = token;
      } else if (committedClaimer === token) {
        committedClaimer = null;
        if (renderClaimer === token) renderClaimer = null;
      }

      return () => {
        if (committedClaimer === token) committedClaimer = null;
        if (renderClaimer === token) renderClaimer = committedClaimer;
      };
    },
    noteMainPaneInRender(token) {
      if (!renderMainPanes.has(token)) {
        renderMainPanes.add(token);
        queueMicrotask(() => {
          if (!committedMainPanes.has(token)) {
            renderMainPanes.delete(token);
          }
        });
      }
      if (!multiMainPane && renderMainPanes.size > 1) {
        multiMainPane = true;
      }
      return multiMainPane;
    },
    commitMainPane(token) {
      committedMainPanes.add(token);
      renderMainPanes.add(token);
      if (committedMainPanes.size > 1 || multiMainPane) {
        multiMainPane = true;
        if (committedClaimer !== null) {
          if (!retiringOuterForMultiPane) {
            retiringOuterForMultiPane = true;
            retireOuterRoot();
          }
        } else {
          multiMainPaneListeners.forEach((listener) => listener());
        }
      }
      return () => {
        committedMainPanes.delete(token);
        renderMainPanes.delete(token);
      };
    },
    prepare(readOnly, modelRevision) {
      currentReadOnly = readOnly;
      currentModelRevision = modelRevision;
      renderClaimer = committedClaimer;
      deferredOuterLock = false;
      if (readOnlyListeners.size === 0) notifiedReadOnly = readOnly;
      if (modelRevisionListeners.size === 0) {
        notifiedModelRevision = modelRevision;
      }
      renderMainPanes.clear();
      committedMainPanes.forEach((token) => renderMainPanes.add(token));
    },
    commit(readOnly, modelRevision) {
      currentReadOnly = readOnly;
      currentModelRevision = modelRevision;
      if (notifiedReadOnly !== readOnly) {
        notifiedReadOnly = readOnly;
        readOnlyListeners.forEach((listener) => listener());
      }
      if (!Object.is(notifiedModelRevision, modelRevision)) {
        notifiedModelRevision = modelRevision;
        modelRevisionListeners.forEach((listener) => listener());
      }
    },
    retireOuterRoot,
    subscribeModelRevision(listener) {
      modelRevisionListeners.add(listener);
      return () => {
        modelRevisionListeners.delete(listener);
      };
    },
    subscribeMultiMainPane(listener) {
      multiMainPaneListeners.add(listener);
      return () => {
        multiMainPaneListeners.delete(listener);
      };
    },
    subscribeReadOnly(listener) {
      readOnlyListeners.add(listener);
      return () => {
        readOnlyListeners.delete(listener);
      };
    },
  };
};

const createPlateContentStore = (): PlateContentStore => {
  let currentDomFrozen = false;
  let notifiedDomFrozen = false;
  let currentEditorPlaceholder = false;
  let notifiedEditorPlaceholder = false;
  const domFrozenListeners = new Set<() => void>();
  const editorPlaceholderListeners = new Set<() => void>();

  return {
    getDomFrozen: () => currentDomFrozen,
    getEditorPlaceholder: () => currentEditorPlaceholder,
    prepareDomFrozen(frozen) {
      currentDomFrozen = frozen;
      if (domFrozenListeners.size === 0) notifiedDomFrozen = frozen;
    },
    commitDomFrozen(frozen) {
      currentDomFrozen = frozen;
      if (notifiedDomFrozen !== frozen) {
        notifiedDomFrozen = frozen;
        domFrozenListeners.forEach((listener) => listener());
      }
    },
    prepareEditorPlaceholder(hasPlaceholder) {
      currentEditorPlaceholder = hasPlaceholder;
      if (editorPlaceholderListeners.size === 0) {
        notifiedEditorPlaceholder = hasPlaceholder;
      }
    },
    commitEditorPlaceholder(hasPlaceholder) {
      currentEditorPlaceholder = hasPlaceholder;
      if (notifiedEditorPlaceholder !== hasPlaceholder) {
        notifiedEditorPlaceholder = hasPlaceholder;
        editorPlaceholderListeners.forEach((listener) => listener());
      }
    },
    subscribeDomFrozen(listener) {
      domFrozenListeners.add(listener);
      return () => {
        domFrozenListeners.delete(listener);
      };
    },
    subscribeEditorPlaceholder(listener) {
      editorPlaceholderListeners.add(listener);
      return () => {
        editorPlaceholderListeners.delete(listener);
      };
    },
  };
};

export type PlateScope = Readonly<{
  getServerSnapshot: () => PlateTarget | null;
  getSnapshot: () => PlateTarget | null;
  server: ServerFacts | null;
  subscribe: (listener: () => void) => () => void;
  contentStore?: PlateContentStore | null;
  fixed?: PlateTarget | null;
  fromProvider?: true;
  mountedView?: Editor | null;
  rootStore?: PlateRootStore | null;
  views?: AreaViews;
}>;

const stopNothing = () => {};
const subscribeNothing = () => stopNothing;

const readNothing = () => null;
const readTrue = () => true;
const readFalse = () => false;
const readBoolean = (value: boolean) => (value ? readTrue : readFalse);

const readViewFact: Record<ViewFact, (editor: Editor) => boolean> = {
  composing: (editor) => editor.read.view.isComposing(),
  focused: (editor) => editor.read.view.isFocused(),
  readOnly: (editor) => editor.read.view.isReadOnly(),
};

const readServerFacts = ({ editor }: PlateTarget): ServerFacts => ({
  composing: readViewFact.composing(editor),
  focused: readViewFact.focused(editor),
  readOnly: readViewFact.readOnly(editor),
});

const noTarget: PlateScope = {
  fixed: null,
  getServerSnapshot: readNothing,
  getSnapshot: readNothing,
  server: null,
  subscribe: subscribeNothing,
};

const noProviderTarget: PlateScope = {
  ...noTarget,
  fromProvider: true,
};

export const useFixedScope = (
  target: PlateTarget | null,
  options?: {
    contentStore?: PlateContentStore | null;
    fromProvider?: true;
    mountedView?: Editor | null;
    rootStore?: PlateRootStore | null;
  }
): PlateScope => {
  const inherited = React.use(PlateScopeContext);
  const [server] = React.useState(() => target && readServerFacts(target));
  const fromProvider = options?.fromProvider;
  const rootStore =
    options && 'rootStore' in options ? options.rootStore : inherited.rootStore;
  const mountedView =
    options && 'mountedView' in options
      ? options.mountedView
      : inherited.mountedView;
  const contentStore =
    options && 'contentStore' in options
      ? options.contentStore
      : inherited.contentStore;
  return React.useMemo(() => {
    if (!target) {
      const base = fromProvider ? noProviderTarget : noTarget;
      return rootStore || mountedView || contentStore
        ? { ...base, contentStore, mountedView, rootStore }
        : base;
    }
    const read = () => target;
    return {
      contentStore,
      fixed: target,
      ...(fromProvider ? { fromProvider: true as const } : {}),
      getServerSnapshot: read,
      getSnapshot: read,
      mountedView,
      rootStore,
      server,
      subscribe: subscribeNothing,
    };
  }, [contentStore, fromProvider, mountedView, rootStore, server, target]);
};

const createAreaViews = () => {
  const views = new Set<PlateTarget>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  return {
    hold(view: PlateTarget) {
      views.add(view);
      changed();
      return () => {
        views.delete(view);
        changed();
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    usedLast() {
      let latest: PlateTarget | null = null;

      for (const view of views) {
        if (
          !latest ||
          readRootViewUse(view.editor) > readRootViewUse(latest.editor)
        ) {
          latest = view;
        }
      }

      return latest;
    },
  };
};

type AreaViews = ReturnType<typeof createAreaViews>;

export const useAreaScope = (around: PlateScope): PlateScope => {
  const [views] = React.useState(createAreaViews);
  const model = around.rootStore?.model ?? null;
  return React.useMemo(
    () => ({
      contentStore: around.contentStore,
      fromProvider: around.fromProvider,
      getServerSnapshot: around.getServerSnapshot,
      getSnapshot: () => views.usedLast() ?? around.getSnapshot(),
      mountedView: around.mountedView,
      rootStore: around.rootStore,
      server: around.server,
      subscribe: (listener) => {
        const stops = [
          views.subscribe(listener),
          around.subscribe(listener),
          model
            ? subscribeShownViewUse(
                getInternalEditorRuntimeOwner(model.editor),
                listener
              )
            : stopNothing,
        ];
        return () => stops.forEach((stop) => stop());
      },
      views,
    }),
    [around, model, views]
  );
};

export const outsideEveryProvider: PlateScope = {
  fixed: null,
  getServerSnapshot: readNothing,
  getSnapshot: readNothing,
  server: null,
  subscribe: subscribeNothing,
};

const targets = new WeakMap<object, PlateTarget>();
const fallbackTargets = new WeakMap<object, PlateTarget>();
export const getPlateTarget = (editor: Editor) =>
  targets.get(editor) ?? fallbackTargets.get(editor);

const targetOf = (
  editor: Editor,
  containerRef: PlateTarget['containerRef']
): PlateTarget => {
  const mounted = targets.get(editor);
  if (mounted) return mounted;

  let target = fallbackTargets.get(editor);
  if (!target) {
    target = {
      editor,
      containerRef,
      editableRef: {
        get current() {
          return editor.api.dom.editable();
        },
      },
    };
    fallbackTargets.set(editor, target);
  }
  return target;
};

const createCaretScope = (
  view: Editor,
  rootStore: PlateRootStore
): PlateScope => {
  const { containerRef } = rootStore.model;
  const getSnapshot = () =>
    targetOf(
      getCarriedCaretEditor(view) ??
        failInvariant('Expected a mounted editor root'),
      containerRef
    );
  const first = getSnapshot();
  return {
    contentStore: null,
    getServerSnapshot: () => first,
    getSnapshot,
    mountedView: null,
    rootStore,
    server: readServerFacts(first),
    subscribe: (listener) =>
      subscribeCaretTarget(getInternalEditorRuntimeOwner(view), listener),
  };
};

const createCaretSlotScope = (own: PlateTarget, around: PlateScope) => {
  const owner = getInternalEditorRuntimeOwner(own.editor);
  return {
    contentStore: around.contentStore,
    getServerSnapshot: () => own,
    getSnapshot: () => {
      const view = readCaretViewIn(own.editor);
      return view && view !== own.editor
        ? targetOf(view, own.containerRef)
        : own;
    },
    mountedView: around.mountedView,
    rootStore: around.rootStore,
    server: readServerFacts(own),
    subscribe: (listener: () => void) => {
      const stops = [
        subscribeCaretTarget(owner, listener),
        subscribeShownViewUse(owner, listener),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
};

export const PlateScopeContext = React.createContext(outsideEveryProvider);

const readNoModelRevision = () => NO_PLATE_MODEL_REVISION;

const usePlateRootStore = () => React.use(PlateScopeContext).rootStore ?? null;

export const usePlateContentStore = () =>
  React.use(PlateScopeContext).contentStore ?? null;

export const usePlateRootMultiMainPane = (
  providedStore?: PlateRootStore | null
): boolean => {
  const contextStore = usePlateRootStore();
  const store = providedStore !== undefined ? providedStore : contextStore;

  return React.useSyncExternalStore(
    store ? store.subscribeMultiMainPane : subscribeNothing,
    store ? store.isMultiMainPane : readFalse,
    store ? store.isMultiMainPane : readFalse
  );
};

export const usePlateRootReadOnly = (
  providedStore?: PlateRootStore | null
): boolean => {
  const contextStore = usePlateRootStore();
  const store = providedStore !== undefined ? providedStore : contextStore;

  return React.useSyncExternalStore(
    store ? store.subscribeReadOnly : subscribeNothing,
    store ? store.getReadOnly : readFalse,
    store ? store.getReadOnly : readFalse
  );
};

export const usePlateRootModelRevision = (
  providedStore?: PlateRootStore | null
): unknown => {
  const contextStore = usePlateRootStore();
  const store = providedStore !== undefined ? providedStore : contextStore;

  return React.useSyncExternalStore(
    store ? store.subscribeModelRevision : subscribeNothing,
    store ? store.getModelRevision : readNoModelRevision,
    store ? store.getModelRevision : readNoModelRevision
  );
};

export const usePlateEditorPlaceholder = (): boolean => {
  const store = usePlateContentStore();

  return React.useSyncExternalStore(
    store ? store.subscribeEditorPlaceholder : subscribeNothing,
    store ? store.getEditorPlaceholder : readFalse,
    store ? store.getEditorPlaceholder : readFalse
  );
};

export const usePlateDOMEditabilityFreeze = (): boolean => {
  const store = usePlateContentStore();

  return React.useSyncExternalStore(
    store ? store.subscribeDomFrozen : subscribeNothing,
    store ? store.getDomFrozen : readFalse,
    store ? store.getDomFrozen : readFalse
  );
};

export type PlateRootOutside = Readonly<{
  model: PlateModel;
  scope: PlateScope;
  rootView: Editor;
}>;

export const createPlateController = () => {
  const primaryOf = new Map<PlateRootOutside, boolean>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const pickLastUsedRoot = () => {
    let picked: PlateRootOutside | null = null;
    let pickedAt = 0;

    for (const [entry, isPrimary] of primaryOf) {
      const usedAt = readShownViewUse(
        getInternalEditorRuntimeOwner(entry.rootView),
        getViewPresentation(entry.rootView)
      );
      if (usedAt === null) continue;

      if (usedAt > pickedAt) {
        picked = entry;
        pickedAt = usedAt;
      } else if (!picked && isPrimary) picked = entry;
    }

    return picked;
  };

  return {
    getSnapshot: pickLastUsedRoot,
    join(entry: PlateRootOutside, isPrimary: boolean) {
      primaryOf.set(entry, isPrimary);
      const stop = subscribeShownViewUse(
        getInternalEditorRuntimeOwner(entry.rootView),
        notify
      );
      notify();
      return () => {
        stop();
        primaryOf.delete(entry);
        notify();
      };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export const PlateControllerContext = React.createContext<ReturnType<
  typeof createPlateController
> | null>(null);
export const PlatePickedContext = React.createContext<PlateRootOutside | null>(
  null
);
export const underController: PlateScope = { ...noTarget, rootStore: null };

export const usePickedRoot = () =>
  React.use(PlateScopeContext) === underController
    ? React.use(PlatePickedContext)
    : null;

export const usePlateScope = (skip = false): PlateScope => {
  const rawScope = skip ? outsideEveryProvider : React.use(PlateScopeContext);
  const picked =
    !skip && rawScope === underController
      ? React.use(PlatePickedContext)
      : null;

  return picked?.scope ?? rawScope;
};

export function usePlateModel() {
  const model = React.use(PlateScopeContext).rootStore?.model ?? null;
  if (!model) throw new Error('EditorContent requires an EditorRoot.');
  return model;
}

export const useScopeTarget = (scope: PlateScope) =>
  React.useSyncExternalStore(
    scope.subscribe,
    scope.getSnapshot,
    scope.getServerSnapshot
  );

export const usePlateTarget = () => useScopeTarget(usePlateScope());

export const useResolvedPlateEditor = (
  explicitEditor?: RuntimeAnyEditor
): RuntimeAnyEditor => {
  const scope = usePlateScope(Boolean(explicitEditor));
  const target = React.useSyncExternalStore(
    explicitEditor ? subscribeNothing : scope.subscribe,
    explicitEditor ? readNothing : scope.getSnapshot,
    explicitEditor ? readNothing : scope.getServerSnapshot
  );
  const editor = explicitEditor ?? target?.editor;

  if (!editor) {
    throw new Error('useEditor() requires an active Plate editor.');
  }

  return editor;
};

/**
 * Give an `EditorRoot`'s children outside every editing area the editor of the
 * caret's root, and join the controller around the `EditorRoot` with it.
 */
export function PlateCaretScope({
  children,
  primary,
  rootStore,
}: {
  children: React.ReactNode;
  primary: boolean;
  rootStore: PlateRootStore;
}) {
  const view = useEditorContext();
  rootStore.setOuterRootView(view);
  const outside = React.useMemo(
    () => ({
      model: rootStore.model,
      scope: createCaretScope(view, rootStore),
      rootView: view,
    }),
    [rootStore, view]
  );
  const controller = React.use(PlateControllerContext);

  React.useLayoutEffect(
    () => controller?.join(outside, primary),
    [controller, outside, primary]
  );

  return (
    <PlateScopeContext value={outside.scope}>{children}</PlateScopeContext>
  );
}

export function PlateCaretSlots({
  slots,
}: {
  slots: ReadonlyArray<{ Caret: NodeComponent; name: string }>;
}) {
  const around = React.use(PlateScopeContext);
  const own = around.fixed ?? failInvariant('Expected a mounted editing area');
  const scope = React.useMemo(
    () => createCaretSlotScope(own, around),
    [around, own]
  );
  const target = React.useSyncExternalStore(
    scope.subscribe,
    scope.getSnapshot,
    scope.getServerSnapshot
  );

  return (
    <PlateScopeContext value={scope}>
      {slots.map(({ Caret, name }) => (
        <Caret editableRef={target.editableRef} key={name} />
      ))}
    </PlateScopeContext>
  );
}

export const useTargetViewState = (
  target: PlateTarget | null,
  fact: ViewFact,
  withoutEditor: boolean
) => {
  const { server } = usePlateScope();
  const editor = target?.editor;
  const readFact = React.useCallback(
    () => (editor ? readViewFact[fact](editor) : withoutEditor),
    [editor, fact, withoutEditor]
  );
  return React.useSyncExternalStore(
    React.useCallback(
      (listener: () => void) =>
        editor
          ? subscribeSharedEditorViewState(editor, fact, listener)
          : stopNothing,
      [editor, fact]
    ),
    readFact,
    readBoolean(server?.[fact] ?? withoutEditor)
  );
};

/** Bind node renderers to the native view that owns their snapshot. */
export function usePlateRenderContext(fallbackEditor: Editor) {
  const nativeEditor = useOptionalEditorContext();
  const editor = nativeEditor ?? fallbackEditor;
  const inherited = React.useContext(PlateScopeContext).fixed ?? null;
  const emptyRef = React.useRef<HTMLDivElement | null>(null);
  const target = React.useMemo(
    () =>
      inherited?.editor === editor
        ? null
        : {
            editor,
            containerRef: inherited?.containerRef ?? emptyRef,
            editableRef: emptyRef,
          },
    [editor, inherited]
  );
  const scope = useFixedScope(target);

  return {
    editor,
    wrap: (children: React.ReactNode) =>
      !nativeEditor || !target ? (
        children
      ) : (
        <PlateScopeContext value={scope}>{children}</PlateScopeContext>
      ),
  };
}

export function PlateMountedView({
  children,
  editableRef,
}: {
  children: React.ReactNode;
  editableRef: React.RefObject<HTMLDivElement | null>;
}) {
  const inherited = React.use(PlateScopeContext);
  const model = usePlateModel();
  const editor = useEditorContext();
  const area = inherited.views;
  const [contentStore] = React.useState(createPlateContentStore);
  const target = React.useMemo(
    () => ({ editor, containerRef: model.containerRef, editableRef }),
    [editableRef, editor, model.containerRef]
  );
  const scope = useFixedScope(target, {
    contentStore,
    mountedView: editor,
    rootStore: inherited.rootStore,
  });

  React.useInsertionEffect(() => {
    targets.set(editor, target);
    return () => {
      if (targets.get(editor) === target) {
        targets.delete(editor);
      }
    };
  }, [editor, target]);

  React.useLayoutEffect(() => {
    let boundRoot: HTMLElement | null = null;
    let cleanup: (() => void) | undefined;

    const sync = () => {
      const root = editor.api.dom.root();

      if (root === boundRoot) return;
      cleanup?.();
      cleanup = undefined;
      boundRoot = root;
      if (!root) return;

      const release = area?.hold(target);
      // A focus inside a portal from outside the Editable reaches only this
      // native listener.
      const removeFocus = trackEditableFocus(root, () =>
        markRootViewInteraction(editor)
      );

      cleanup = () => {
        removeFocus();
        release?.();
      };
    };

    sync();
    const stopScope = subscribeEditorDOMScope(editor, sync);

    return () => {
      stopScope();
      cleanup?.();
      cleanup = undefined;
      boundRoot = null;
    };
  }, [area, editor, target]);

  return <PlateScopeContext value={scope}>{children}</PlateScopeContext>;
}
