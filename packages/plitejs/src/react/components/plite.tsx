import React, {
  Component,
  use,
  useContext,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type EditorCommit,
  type EditorCommitContext,
  type EditorDocumentValue,
  type EditorLens,
  type EditorViewOptions,
  type EditorSnapshot,
  isEditor,
  type NamedRootKey,
  type ReadValue,
  type RootKey,
  SelectionApi,
  type ValueOf,
} from '../..';
import {
  getAuthoredViewCommit,
  readAuthoredView,
  readAuthoredViewKey,
  requestAuthoredView,
  readShownPreview,
} from '../../core/authored-runtime';
import { isRootSelectionChanged } from '../../core/commit';
import {
  getLastDeliveredCommitVersion,
  runWithObserverDrainGuard,
} from '../../core/commit-observers';
import { subscribePublishedCommits } from '../../core/commit-publication';
import {
  didCommitChangePersistedValue,
  getCommitDocumentValue,
} from '../../core/document-revisions';
import { isDocumentView } from '../../core/document-view-read';
import { startOwnedEditor } from '../../core/editor-owner';
import { getEditorRuntimeRoot } from '../../core/editor-runtime';
import { runCleanupsLifo } from '../../core/editor-view-lifetime';
import { composeLenses } from '../../core/lens';
import { getEditorViewLens, isEditorLensView } from '../../core/lens-host';
import { runEditorObserver } from '../../core/lifecycle-error';
import { registerSlotCarryHost } from '../../core/root-target';
import { getLastCommit } from '../../core/state-live-queries';
import {
  getCarriedMount,
  withMountedPresentation,
} from '../../core/view-mount';
import {
  retainPresentation,
  type ViewPresentation,
  getViewPresentation,
} from '../../core/view-presentation';
import {
  createViewLockScope,
  flushViewLockScope,
  getViewAuthor,
  isEditorViewOwnReadOnly,
  isProposeOnlyView,
  joinViewLockScope,
  linkViewLockScope,
  setViewLockScopeLocked,
  type ViewLockScope,
} from '../../core/view-scope';
import {
  subscribeOwnViewReadOnlyChange,
  flushEditorViewState,
} from '../../core/view-state';
import type { AnyEditor } from '../../interfaces/editor';
import {
  ElementContext,
  ElementNodeKeyContext,
  PliteContentRootContext,
  PliteEditingAreaContext,
  PliteUnknownElementRendererContext,
  type RenderUnknownElementRenderer,
} from '../context';
import {
  createPliteDecorationManager,
  type DecorationSource,
} from '../decoration-source';
import { clearHistoryFocusWait } from '../editable/history-focus';
import {
  failInvariant,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getSnapshot as editorGetSnapshot,
  setEditorReadOnly,
  subscribeSharedEditorViewState,
} from '../editable/runtime-editor-api';
import { getSchemaInvalidatedNodeKeys } from '../editable/schema-runtime-invalidation';
import type {
  NestedEditorHostBinding,
  NestedEditorOptions,
} from '../foreign-surface';
import { EditableDOMRuntimeContext } from '../hooks/use-claim-editable-dom-commit';
import { useOptionalEditorContext } from '../hooks/use-editor-context';
import {
  ReadOnlyScopeContext,
  useExplicitReadOnlyOverride,
  useViewLockScope,
  type ReadOnlyScope,
} from '../hooks/use-editor-read-only';
import { useEditorSelectorContext } from '../hooks/use-editor-selector';
import { PliteHydrationContext, useHydrated } from '../hooks/use-hydrated';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { syncChangedTextToDOM } from '../hooks/use-plite-node-ref';
import {
  createReactRuntimeViewEditor,
  PliteRuntimeContext,
  type PliteRuntimeContextValue,
  type PliteRuntimeProviderValue,
  useEditorRuntimeProviderState,
  useOptionalPliteRuntimeContext,
  useSurfaceRuntimeScopeValue,
} from '../hooks/use-plite-runtime';
import type {
  EditorContextValue,
  Editor as ReactEditorType,
} from '../plugin/with-react';
import { profilePliteReactDuration } from '../render-profiler';
import { toPublicRootOption } from '../root-key';
import { createContentRootPaneKey } from '../slot-arrival';
import {
  PliteViewContext,
  useOptionalPliteViewContext,
  type PliteViewContextValue,
} from '../view-context';
import { mountPliteViewSelection } from '../view-selection';
import {
  createPliteViewSelectionDecorationSource,
  usePliteViewSelectionPresence,
} from '../view-selection-decoration';
import { EditorAnnouncementLiveRegion } from './editor-announcement-live-region';

const EMPTY_DECORATIONS: ReadonlyArray<DecorationSource<any, React.ReactNode>> =
  Object.freeze([]);

type PliteChangeCallbacks<E extends ReactEditorType<any, any>> = {
  onCommit?: (context: CommitContext<E>) => void;
  onSelectionChange?: (context: SelectionChangeContext<E>) => void;
  onValueChange?: (context: ValueChangeContext<E>) => void;
};

const NOOP_UNSUB = () => {};
const subscribeNoop = () => NOOP_UNSUB;

/** Canonical commit payload observed by a Plite React provider. */
export type CommitContext<
  E extends ReactEditorType<any, any> = ReactEditorType<any, any>,
> = EditorCommitContext<E>;

/** Value-change payload derived independently from a canonical commit. */
export type ValueChangeContext<
  E extends ReactEditorType<any, any> = ReactEditorType<any, any>,
> = CommitContext<E> & {
  value: EditorDocumentValue<ReadValue<ValueOf<E>>>;
};

/** Selection-change payload derived independently from a canonical commit. */
export type SelectionChangeContext<
  E extends ReactEditorType<any, any> = ReactEditorType<any, any>,
> = CommitContext<E> & {
  selection: EditorCommitContext<E>['snapshot']['selection'];
};

/** Props for the Plite React provider around editable roots and callbacks. */
export type EditorRootProps<
  E extends ReactEditorType<any, any> = ReactEditorType<any, any>,
  TRoot extends RootKey = RootKey,
> = Pick<EditorViewOptions<TRoot>, 'authored' | 'lens' | 'readOnly' | 'root'> &
  (NoInfer<E> extends { read: { authored: unknown } }
    ? unknown
    : { authored?: never }) & {
    /** Document and initial view policy for this mounted lifetime. */
    editor: E;
    children: React.ReactNode;
    decorations?: ReadonlyArray<
      DecorationSource<NoInfer<E>, React.ReactNode>
    > | null;
    /** Policy when this independent `<EditorRoot>` is physically mounted inside a parent `<EditorContent>`. */
    nested?: NestedEditorOptions;
    onCommit?: (context: CommitContext<NoInfer<E>>) => void;
    onSelectionChange?: (context: SelectionChangeContext<NoInfer<E>>) => void;
    onValueChange?: (context: ValueChangeContext<NoInfer<E>>) => void;
    /** Optional renderer for unknown elements preserved under skew policies. */
    renderUnknownElement?: RenderUnknownElementRenderer<any>;
  };

type EditorRuntimeViewProps<E extends ReactEditorType<any, any>> = {
  authored?: EditorViewOptions['authored'];
  authoredSource?: AnyEditor;
  authorId?: string;
  children: React.ReactNode;
  decorations?: ReadonlyArray<DecorationSource<E, React.ReactNode>> | null;
  lens?: EditorLens;
  lifetime?: object;
  lockLink?: ViewLockScope;
  nested?: NestedEditorOptions;
  onCommit?: (context: CommitContext<E>) => void;
  onSelectionChange?: (context: SelectionChangeContext<E>) => void;
  onValueChange?: (context: ValueChangeContext<E>) => void;
  mountedIn?: AnyEditor;
  presentation?: ViewPresentation;
  preserveReadOnlyOverride?: boolean;
  readOnly?: boolean;
  root?: NamedRootKey;
};

const RUNTIME_KEYS = new WeakMap<object, string>();
let nextRuntimeKey = 0;

const getRuntimeKey = (editor: unknown) => {
  if (!isEditor(editor)) return undefined;

  const owner = getEditorRuntimeOwner(editor);
  let key = RUNTIME_KEYS.get(owner);

  if (key === undefined) {
    key = `runtime-${(nextRuntimeKey += 1)}`;
    RUNTIME_KEYS.set(owner, key);
  }

  return key;
};

const renderRootContent = <
  E extends ReactEditorType<any, any>,
  const TRoot extends RootKey = RootKey,
>(
  props: EditorRootProps<E, TRoot>,
  runtimeContext: PliteRuntimeContextValue | null,
  inheritedUnknownRenderer: EditorRootProps['renderUnknownElement'],
  preserveReadOnlyOverride = false
) => {
  const key = getRuntimeKey(props.editor);
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 typecheck-boundary] Widening before the guard avoids recursively comparing the plugin graph.
  const owner = isEditor(props.editor as unknown)
    ? getEditorRuntimeOwner(props.editor)
    : null;
  const hasMatchingRuntime =
    owner !== null &&
    runtimeContext !== null &&
    getEditorRuntimeOwner(runtimeContext.runtime) === owner;

  const content = hasMatchingRuntime ? (
    <NestedEditorRootContent
      key={key}
      {...props}
      preserveReadOnlyOverride={preserveReadOnlyOverride}
      runtimeContext={runtimeContext}
    />
  ) : (
    <OwnedEditorRootContent
      key={key}
      {...props}
      preserveReadOnlyOverride={preserveReadOnlyOverride}
    />
  );

  if (props.renderUnknownElement !== undefined) {
    return (
      <PliteUnknownElementRendererContext value={props.renderUnknownElement}>
        {content}
      </PliteUnknownElementRendererContext>
    );
  }

  return !hasMatchingRuntime && inheritedUnknownRenderer !== undefined ? (
    <PliteUnknownElementRendererContext value={undefined}>
      {content}
    </PliteUnknownElementRendererContext>
  ) : (
    content
  );
};

/**
 * Provide one mounted editor runtime to React descendants. Passing an editor
 * with another runtime remounts everything below. Named root views may change
 * within the same runtime.
 */
export const EditorRoot = <
  E extends ReactEditorType<any, any>,
  const TRoot extends RootKey = RootKey,
>(
  props: EditorRootProps<E, TRoot>
) =>
  renderRootContent(
    props,
    useOptionalPliteRuntimeContext(),
    useContext(PliteUnknownElementRendererContext)
  );

export const SurfaceRoot = ({
  editor,
  nested = false,
  ...props
}: Omit<EditorRootProps, 'nested'> & {
  nested?: boolean;
}) => {
  const runtimeContext = useOptionalPliteRuntimeContext();
  const inheritedUnknownRenderer = useContext(
    PliteUnknownElementRendererContext
  );
  const surfaceEditor = useMemo(
    () => withMountedPresentation(editor, editor, nested),
    [editor, nested]
  );

  return renderRootContent(
    { ...props, editor: surfaceEditor },
    runtimeContext,
    inheritedUnknownRenderer,
    true
  );
};

const usePreparedEditorRootViewProps = <
  E extends ReactEditorType<any, any>,
  const TRoot extends RootKey = RootKey,
>(
  props: EditorRootProps<E, TRoot> & {
    preserveReadOnlyOverride?: boolean;
  }
) => {
  const { editor, preserveReadOnlyOverride = false, ...viewProps } = props;

  if (props.root === 'main') {
    throw new Error('Omit root to render the primary document.');
  }

  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 typecheck-boundary] Widening before the guard avoids recursively comparing the plugin graph.
  if (!isEditor(editor as unknown)) {
    throw new Error('editor is invalid!');
  }

  if (isProposeOnlyView(editor)) {
    throw new Error(
      'A propose-only view cannot be mounted in a DOM or React surface.'
    );
  }

  const owner = getEditorRuntimeOwner(editor);
  const defaults = useMemo(() => {
    const initialRoot = getEditorRuntimeRoot(editor);

    return {
      authored: isDocumentView(editor) ? undefined : readAuthoredView(editor),
      authorId: getViewAuthor(editor),
      lens: getEditorViewLens(editor),
      readOnly: isEditorViewOwnReadOnly(editor),
      root: initialRoot === 'main' ? undefined : initialRoot,
    };
  }, [editor]);
  const effectiveLens = useMemo(
    () =>
      defaults.lens && props.lens
        ? composeLenses(defaults.lens, props.lens)
        : (props.lens ?? defaults.lens),
    [defaults.lens, props.lens]
  );
  const enclosingLock = useViewLockScope();
  const carried = getCarriedMount(editor);
  const followsEnclosingLock = carried !== undefined && !carried.mountedIn;
  const authoredSource =
    !carried &&
    props.authored === undefined &&
    !isDocumentView(editor) &&
    editor !== owner
      ? editor
      : undefined;
  const uncontrolledReadOnlySource =
    !carried &&
    props.readOnly === undefined &&
    defaults.readOnly &&
    !isDocumentView(editor) &&
    editor !== owner
      ? editor
      : undefined;
  const subscribeUncontrolledReadOnly = useMemo(
    () =>
      uncontrolledReadOnlySource
        ? (onStoreChange: () => void) => {
            const stopShared = subscribeSharedEditorViewState(
              uncontrolledReadOnlySource,
              'readOnly',
              onStoreChange
            );
            const stopOwn = subscribeOwnViewReadOnlyChange(
              uncontrolledReadOnlySource,
              onStoreChange
            );

            return () => {
              stopOwn();
              stopShared();
            };
          }
        : subscribeNoop,
    [uncontrolledReadOnlySource]
  );
  const readUncontrolledReadOnly = () =>
    uncontrolledReadOnlySource
      ? isEditorViewOwnReadOnly(uncontrolledReadOnlySource)
      : defaults.readOnly;
  const liveDefaultReadOnly = useSyncExternalStore(
    subscribeUncontrolledReadOnly,
    readUncontrolledReadOnly,
    readUncontrolledReadOnly
  );
  const viewInput: EditorRuntimeViewProps<E> = {
    ...viewProps,
    // A carried presentation already holds its editor root's mode and lock.
    authored: carried ? undefined : (props.authored ?? defaults.authored),
    authoredSource,
    authorId: defaults.authorId,
    lens: effectiveLens,
    lifetime: editor,
    lockLink: followsEnclosingLock ? enclosingLock : undefined,
    mountedIn: carried?.mountedIn,
    presentation: carried?.presentation,
    preserveReadOnlyOverride,
    readOnly: props.readOnly ?? (carried ? false : liveDefaultReadOnly),
    root: props.root ?? defaults.root,
  };

  return { owner: owner as E, viewInput };
};

const NestedEditorRootContent = <
  E extends ReactEditorType<any, any>,
  const TRoot extends RootKey = RootKey,
>({
  runtimeContext,
  ...props
}: EditorRootProps<E, TRoot> & {
  preserveReadOnlyOverride?: boolean;
  runtimeContext: PliteRuntimeContextValue;
}) => {
  const { owner, viewInput } = usePreparedEditorRootViewProps<E, TRoot>(
    props as EditorRootProps<E, TRoot> & { preserveReadOnlyOverride?: boolean }
  );
  const viewTree = useEditorRuntimeViewRender(viewInput, runtimeContext);

  return (
    <>
      <EditorAnnouncementLiveRegion editor={owner} />
      {viewTree}
    </>
  );
};

const OwnedEditorRootContent = <
  E extends ReactEditorType<any, any>,
  const TRoot extends RootKey = RootKey,
>(
  props: EditorRootProps<E, TRoot> & {
    preserveReadOnlyOverride?: boolean;
  }
) => {
  const { owner, viewInput } = usePreparedEditorRootViewProps(props);
  const { defaultScope, handleSelectorChange, provider, providerHost } =
    useEditorRuntimeProviderState(owner);
  const viewTree = useEditorRuntimeViewRender(
    viewInput,
    defaultScope,
    provider,
    true,
    owner,
    handleSelectorChange,
    providerHost
  );

  return (
    <>
      <EditorAnnouncementLiveRegion editor={owner} />
      {viewTree}
    </>
  );
};

const useEditorRuntimeViewRender = <
  E extends ReactEditorType<any, any> = ReactEditorType<any, any>,
>(
  {
    authored,
    authoredSource,
    authorId,
    children,
    decorations = null,
    lens,
    onCommit,
    onSelectionChange,
    onValueChange,
    readOnly = false,
    root,
    lifetime,
    lockLink,
    mountedIn,
    nested,
    presentation,
    preserveReadOnlyOverride = false,
  }: EditorRuntimeViewProps<E>,
  runtimeContext: PliteRuntimeContextValue,
  providerOverride?: PliteRuntimeProviderValue,
  isOwnedRoot = false,
  providerOwner?: E,
  onProviderChange?: ReturnType<typeof useEditorSelectorContext>['onChange'],
  providerHost?: ReturnType<
    typeof useEditorRuntimeProviderState
  >['providerHost']
) => {
  const {
    getView,
    registerHistoryStepView,
    registerViewEditor,
    updateViewInstance,
  } = runtimeContext;
  const parentViewContext = useOptionalPliteViewContext();
  const parentEditor = useOptionalEditorContext();
  const inheritedEditableRuntime = useContext(EditableDOMRuntimeContext);
  const inheritedElementContext = use(ElementContext);
  const inheritedElementNodeKey =
    useContext(ElementNodeKeyContext) ??
    inheritedElementContext?.nodeKey ??
    null;
  const inheritedElement = inheritedElementNodeKey ?? inheritedElementContext;
  const inheritedEditingArea = useContext(PliteEditingAreaContext);
  const inheritedExplicitReadOnly = useExplicitReadOnlyOverride();
  const inheritedHydration = useContext(PliteHydrationContext);
  const hasClientDOM = useHydrated();
  const [resetsElementContext] = useState(() => inheritedElement !== null);
  const [resetsEditingArea] = useState(() => inheritedEditingArea);
  const [resetsEditableRuntime] = useState(
    () => isOwnedRoot && inheritedEditableRuntime !== null
  );
  const inheritedContentRoot = useContext(PliteContentRootContext);
  const contentRootOwner = isOwnedRoot ? null : inheritedContentRoot.owner;
  const contentRootInstance = isOwnedRoot
    ? null
    : inheritedContentRoot.instance;
  const [paneKey] = useState(createContentRootPaneKey);
  const { selectorContext, onChange } = useEditorSelectorContext();
  const [lockScope] = useState(() => createViewLockScope(readOnly));
  const editor = useMemo(() => {
    const sourceDocumentView =
      lifetime && isEditor(lifetime) && isDocumentView(lifetime)
        ? lifetime
        : undefined;
    const sourceAlreadyHasLens =
      sourceDocumentView && getEditorViewLens(sourceDocumentView) !== undefined;
    const forwardedLens =
      sourceAlreadyHasLens && lens === getEditorViewLens(sourceDocumentView)
        ? undefined
        : lens;

    return createReactRuntimeViewEditor(
      getView(
        { authored, authorId, lens: forwardedLens, readOnly, root },
        presentation,
        undefined,
        mountedIn,
        sourceDocumentView
      )
    ) as unknown as E;
    // Authored and read-only policy updates reconcile below without replacing
    // the view. Their current values seed only a new input/root/lens lifetime.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [getView, lens, lifetime, mountedIn, presentation, root]);
  const reactEditor = editor;
  const viewPresentation = getViewPresentation(reactEditor);
  const viewRoot = getEditorRuntimeRoot(reactEditor);
  const runtimeOwner = getEditorRuntimeOwner(reactEditor);
  const ownSlotInstance =
    contentRootInstance &&
    contentRootInstance.runtimeOwner === runtimeOwner &&
    contentRootInstance.childRoot === viewRoot &&
    mountedIn !== undefined
      ? contentRootInstance
      : null;
  const descendantInstanceContext = useMemo(
    () =>
      ownSlotInstance ?? {
        childRoot: viewRoot,
        hops: [],
        instanceKey: `${paneKey}:${viewRoot}`,
        paneKey,
        runtimeOwner,
      },
    [ownSlotInstance, paneKey, runtimeOwner, viewRoot]
  );
  const ownContentRootOwner =
    contentRootOwner &&
    ownSlotInstance &&
    contentRootOwner.childRoot === viewRoot
      ? contentRootOwner
      : null;
  const hasViewSelection = usePliteViewSelectionPresence(reactEditor);
  const viewSelectionDecoration = useMemo(
    () =>
      hasViewSelection
        ? createPliteViewSelectionDecorationSource(
            reactEditor,
            ownContentRootOwner
          )
        : null,
    [hasViewSelection, ownContentRootOwner, reactEditor]
  );
  const allDecorations = useMemo(
    () =>
      hasViewSelection && viewSelectionDecoration
        ? [
            ...(decorations ?? []),
            viewSelectionDecoration as unknown as DecorationSource<
              E,
              React.ReactNode
            >,
          ]
        : (decorations ?? EMPTY_DECORATIONS),
    [decorations, hasViewSelection, viewSelectionDecoration]
  );
  const decorationManager = useMemo(
    () => createPliteDecorationManager(reactEditor, allDecorations),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Sources reconcile through setSources; manager lifetime follows only the editor runtime.
    [reactEditor]
  );
  // Keep ownerSources readable synchronously during render for nested content roots.
  decorationManager.setOwnerSources(decorations);

  const viewInstanceRef = useRef(descendantInstanceContext);
  const changeCallbacksRef = useRef<PliteChangeCallbacks<E>>({
    onCommit,
    onSelectionChange,
    onValueChange,
  });
  const insertionHostRef = useRef({
    lifecycleVersion: 0,
    manager: decorationManager,
  });
  const [layoutSync] = useState(() => {
    let prevAuthoredEditor: E | undefined;
    let prevAuthoredKey: unknown;
    let prevAuthoredSource: AnyEditor | undefined;
    let prevAuthoredSourceEditor: E | undefined;
    let stopAuthoredSource: (() => void) | null = null;

    return {
      reset() {
        stopAuthoredSource?.();
        stopAuthoredSource = null;
        prevAuthoredSource = undefined;
        prevAuthoredSourceEditor = undefined;
      },
      syncAuthored(
        nextEditor: E,
        nextAuthored: typeof authored,
        nextAuthoredKey: unknown,
        nextAuthoredSource: AnyEditor | undefined
      ) {
        if (
          prevAuthoredKey !== nextAuthoredKey ||
          prevAuthoredEditor !== nextEditor
        ) {
          prevAuthoredKey = nextAuthoredKey;
          prevAuthoredEditor = nextEditor;
          if (nextAuthored) requestAuthoredView(nextEditor, nextAuthored);
        }

        if (
          prevAuthoredSource !== nextAuthoredSource ||
          prevAuthoredSourceEditor !== nextEditor
        ) {
          stopAuthoredSource?.();
          stopAuthoredSource = null;
          prevAuthoredSource = nextAuthoredSource;
          prevAuthoredSourceEditor = nextEditor;
          if (nextAuthoredSource) {
            let lastKey = readAuthoredViewKey(nextAuthoredSource);
            const initial = readAuthoredView(nextAuthoredSource);

            if (initial && readAuthoredViewKey(nextEditor) !== lastKey) {
              requestAuthoredView(nextEditor, initial);
            }
            stopAuthoredSource = subscribeSharedEditorViewState(
              nextAuthoredSource,
              'authored',
              () => {
                const next = readAuthoredView(nextAuthoredSource);
                const nextKey = readAuthoredViewKey(nextAuthoredSource);

                if (!next || nextKey === lastKey) return;
                lastKey = nextKey;
                requestAuthoredView(nextEditor, next);
              }
            );
          }
        }
      },
    };
  });

  // Phase 1 (insertion): registrations that survive StrictMode replays and
  // Activity hides, torn down in one LIFO chain on real unmount.
  useInsertionEffect(() => {
    insertionHostRef.current.manager = decorationManager;
    insertionHostRef.current.lifecycleVersion += 1;
    const { lifecycleVersion } = insertionHostRef.current;
    const stopHistory = providerHost?.historyStepViews.subscribe();
    const stopCarryHost = providerHost
      ? registerSlotCarryHost(
          providerHost.runtime,
          providerHost.slotArrivalHost
        )
      : undefined;
    const stopCommit = providerHost
      ? providerHost.runtime.subscribeCommit(
          providerHost.slotArrivalHost.onCommit
        )
      : undefined;
    const releasePresentation = retainPresentation(viewPresentation);
    const leaveLockScope = joinViewLockScope(lockScope, reactEditor);
    registerHistoryStepView(reactEditor, viewRoot);
    const unmountDecorations = decorationManager.mount();

    return () => {
      runCleanupsLifo(
        [
          releasePresentation,
          () => {
            setEditorReadOnly(reactEditor, true);
            linkViewLockScope(lockScope, undefined);
            leaveLockScope();
          },
          () => {
            unmountDecorations();
            queueMicrotask(() => {
              if (
                insertionHostRef.current.manager !== decorationManager ||
                insertionHostRef.current.lifecycleVersion === lifecycleVersion
              ) {
                decorationManager.destroy();
              }
            });
          },
        ],
        'EditorRootInsertion'
      );
      if (providerHost) {
        stopCommit?.();
        stopCarryHost?.();
        providerHost.slotArrivalHost.clear();
        clearHistoryFocusWait(providerHost.historyStepViews);
        stopHistory?.();
      }
    };
  }, [
    decorationManager,
    lockScope,
    providerHost,
    reactEditor,
    registerHistoryStepView,
    viewPresentation,
    viewRoot,
  ]);
  useInsertionEffect(() => {
    setViewLockScopeLocked(lockScope, readOnly);
    setEditorReadOnly(reactEditor, readOnly);
    linkViewLockScope(lockScope, lockLink);
    viewInstanceRef.current = descendantInstanceContext;
    changeCallbacksRef.current = {
      onCommit,
      onSelectionChange,
      onValueChange,
    };
  }, [
    descendantInstanceContext,
    lockLink,
    lockScope,
    onCommit,
    onSelectionChange,
    onValueChange,
    reactEditor,
    readOnly,
  ]);

  // Phase 2 (layout): view registrations and reactive sync that clean up on
  // Activity hide and reconnect on reveal.
  useIsomorphicLayoutEffect(() => {
    const stopSelection = mountPliteViewSelection(reactEditor);
    const stopRegister = registerViewEditor(
      reactEditor,
      viewRoot,
      viewInstanceRef.current
    );

    return () => {
      layoutSync.reset();
      stopRegister();
      stopSelection();
    };
  }, [layoutSync, reactEditor, registerViewEditor, viewRoot]);

  const authoredKey =
    authored &&
    (authored.intent !== undefined ? authored.intent : authored.preview);

  useIsomorphicLayoutEffect(() => {
    layoutSync.syncAuthored(reactEditor, authored, authoredKey, authoredSource);
    decorationManager.setSources(allDecorations);
    decorationManager.notifyOwnerSources();
    updateViewInstance(reactEditor, descendantInstanceContext);
    flushEditorViewState(reactEditor);
    flushViewLockScope(lockScope);
  });
  const activeProvider =
    providerOverride ??
    parentViewContext?.provider ??
    failInvariant('A mounted surface requires an editor runtime provider.');
  const surfaceRuntimeScope = useSurfaceRuntimeScopeValue(
    reactEditor,
    viewPresentation,
    activeProvider
  );
  const nextExplicitReadOnly = preserveReadOnlyOverride
    ? inheritedExplicitReadOnly
    : undefined;
  const readOnlyScope = useMemo<ReadOnlyScope>(
    () => ({
      explicitOverride: nextExplicitReadOnly,
      hasViewSelection,
      readOnly,
      viewLockScope: lockScope,
    }),
    [hasViewSelection, lockScope, nextExplicitReadOnly, readOnly]
  );
  const contentRootContextValue = useMemo(
    () => ({
      instance: descendantInstanceContext,
      owner: ownContentRootOwner,
    }),
    [descendantInstanceContext, ownContentRootOwner]
  );
  const effectiveImperativeTextFlow =
    hasClientDOM &&
    (Boolean(parentEditor) || inheritedHydration.imperativeTextFlow);
  const hydrationContextValue = useMemo(
    () => ({
      hydrated: hasClientDOM,
      imperativeTextFlow: effectiveImperativeTextFlow,
    }),
    [effectiveImperativeTextFlow, hasClientDOM]
  );
  const nestedHost = useMemo<NestedEditorHostBinding | null>(
    () =>
      isOwnedRoot && inheritedEditableRuntime
        ? {
            hostNodeKey: inheritedElementNodeKey,
            options: nested,
            parentRuntime: inheritedEditableRuntime,
          }
        : null,
    [inheritedEditableRuntime, inheritedElementNodeKey, isOwnedRoot, nested]
  );
  const viewContextValue = useMemo<PliteViewContextValue>(
    () => ({
      decorationManager,
      editor: reactEditor as unknown as EditorContextValue,
      ...(nestedHost ? { nestedHost } : {}),
      provider: activeProvider,
      selectorContext,
    }),
    [
      activeProvider,
      decorationManager,
      nestedHost,
      reactEditor,
      selectorContext,
    ]
  );

  let scopedChildren: React.ReactNode = children;

  if (resetsEditableRuntime) {
    scopedChildren = (
      <EditableDOMRuntimeContext value={null}>
        {scopedChildren}
      </EditableDOMRuntimeContext>
    );
  }

  if (resetsEditingArea) {
    scopedChildren = (
      <PliteEditingAreaContext value={false}>
        {scopedChildren}
      </PliteEditingAreaContext>
    );
  }

  if (resetsElementContext) {
    scopedChildren = (
      <ElementNodeKeyContext value={null}>
        <ElementContext value={null}>{scopedChildren}</ElementContext>
      </ElementNodeKeyContext>
    );
  }

  return (
    <PliteViewContext value={viewContextValue}>
      <ViewReadOnlyLock
        editor={reactEditor}
        link={lockLink}
        readOnly={readOnly}
        scope={lockScope}
      />
      <FirstChildViewStart
        changeCallbacksRef={changeCallbacksRef}
        editor={reactEditor}
        onChange={onChange}
        onProviderChange={onProviderChange}
        providerOwner={providerOwner}
        root={viewRoot}
      />
      <PliteRuntimeContext value={surfaceRuntimeScope}>
        <PliteContentRootContext value={contentRootContextValue}>
          <ReadOnlyScopeContext value={readOnlyScope}>
            <PliteHydrationContext value={hydrationContextValue}>
              {scopedChildren}
            </PliteHydrationContext>
          </ReadOnlyScopeContext>
        </PliteContentRootContext>
      </PliteRuntimeContext>
    </PliteViewContext>
  );
};

// React runs every snapshot in tree order before it removes, hides or inserts
// any node, so a lock applied here, first in the view root, binds every
// control's snapshot, a removed control's cleanup and a new custom element's
// connect in the render that sets it. An unlock stays in the insertion effect,
// so the lock it lifts still holds while the render removes and inserts nodes.
// oxlint-disable-next-line react/prefer-function-component -- [P0 React lifecycle] getSnapshotBeforeUpdate has no function-component equivalent.
class ViewReadOnlyLock extends Component<{
  editor: AnyEditor;
  link: ViewLockScope | undefined;
  readOnly: boolean;
  scope: ViewLockScope;
}> {
  getSnapshotBeforeUpdate(prev: this['props']) {
    const { editor, link, readOnly, scope } = this.props;

    if (prev.link !== link) linkViewLockScope(scope, link);
    if (!readOnly) return null;
    if (prev.editor !== editor) {
      setEditorReadOnly(prev.editor, true);
    }
    if (prev.editor === editor && prev.readOnly) return null;

    setViewLockScopeLocked(scope, true);
    setEditorReadOnly(editor, true);

    return null;
  }

  // React warns about a snapshot without componentDidUpdate.
  componentDidUpdate() {}

  render() {
    return null;
  }
}

const readFastLastCommit = (target: AnyEditor): EditorCommit | null => {
  if (isDocumentView(target)) return null;
  if (isEditorLensView(target)) return target.read.lastCommit();
  const commit = getLastCommit(target);

  return commit ? getAuthoredViewCommit(target, commit) : null;
};

const FirstChildViewStart = <E extends ReactEditorType<any, any>>({
  changeCallbacksRef,
  editor,
  onChange,
  onProviderChange,
  providerOwner,
  root,
}: {
  changeCallbacksRef: React.RefObject<PliteChangeCallbacks<E>>;
  editor: E;
  onChange: ReturnType<typeof useEditorSelectorContext>['onChange'];
  onProviderChange?: ReturnType<typeof useEditorSelectorContext>['onChange'];
  providerOwner?: E;
  root: RootKey;
}) => {
  const editorBaseline = useMemo(
    () => ({
      commitVersion: readFastLastCommit(editor)?.version ?? 0,
      providerVersion: providerOwner
        ? (getLastCommit(providerOwner)?.version ?? 0)
        : 0,
      snapshot: editorGetSnapshot(editor),
    }),
    [editor, providerOwner]
  );
  const lastSnapshotRef = useRef(editorBaseline.snapshot);
  const lastVersionRef = useRef(editorBaseline.commitVersion);
  const lastProviderVersionRef = useRef(editorBaseline.providerVersion);
  const queueBaselineRef = useRef<typeof editorBaseline | null>(null);
  const startedEditorRef = useRef<E | null>(null);

  useIsomorphicLayoutEffect(() => {
    // Strict Mode and Activity reconnect this effect; a commit it already
    // delivered must not be delivered again.
    if (queueBaselineRef.current !== editorBaseline) {
      queueBaselineRef.current = editorBaseline;
      lastSnapshotRef.current = editorBaseline.snapshot;
      lastVersionRef.current = editorBaseline.commitVersion;
      lastProviderVersionRef.current = editorBaseline.providerVersion;
    }

    const unsubscribeProvider =
      providerOwner && onProviderChange
        ? subscribePublishedCommits(
            providerOwner,
            (commit) => {
              if (commit.version <= lastProviderVersionRef.current) return;
              lastProviderVersionRef.current = commit.version;
              onProviderChange(
                commit,
                getSchemaInvalidatedNodeKeys(providerOwner, commit)
              );
            },
            { catchUpFromVersion: lastProviderVersionRef.current }
          )
        : null;

    const publishContextChange = (
      commit: EditorCommit,
      snapshot: EditorSnapshot<ValueOf<E>>
    ) => {
      const publicRoot = toPublicRootOption(root);
      const textSync = profilePliteReactDuration('dom-text-sync', () =>
        syncChangedTextToDOM(
          editor,
          commit.changed.nodeKeys('text', publicRoot)
        )
      );
      onChange(
        textSync.requiresGlobalRender ? undefined : commit,
        [
          ...getSchemaInvalidatedNodeKeys(editor, commit),
          ...textSync.invalidatedNodeKeys,
        ],
        publicRoot
      );
      const previousSnapshot = lastSnapshotRef.current;
      const valueChanged = didCommitChangePersistedValue(editor, commit);
      const selectionChanged =
        isRootSelectionChanged(root, commit) &&
        !SelectionApi.equals(previousSnapshot.selection, snapshot.selection);
      lastSnapshotRef.current = snapshot;

      const notify = (fn: (() => void) | undefined) => {
        if (fn) runEditorObserver(editor, 'commit-listener', fn, 'EditorRoot');
      };
      const context = { commit, editor, snapshot } as CommitContext<E>;
      const {
        onCommit: innerOnCommit,
        onSelectionChange: innerOnSelectionChange,
        onValueChange: innerOnValueChange,
      } = changeCallbacksRef.current;

      notify(innerOnCommit ? () => innerOnCommit(context) : undefined);
      if (valueChanged && innerOnValueChange) {
        const value = (getCommitDocumentValue(commit) ??
          editor.read.value()) as EditorDocumentValue<ReadValue<ValueOf<E>>>;

        notify(() => innerOnValueChange({ ...context, value }));
      }
      if (selectionChanged && innerOnSelectionChange) {
        notify(() =>
          innerOnSelectionChange({ ...context, selection: snapshot.selection })
        );
      }
    };
    const deliverOnce = (
      commit: EditorCommit,
      snapshot: EditorSnapshot<ValueOf<E>>
    ) => {
      if (commit.version <= lastVersionRef.current) return;
      lastVersionRef.current = commit.version;
      publishContextChange(commit, snapshot);
    };
    const unsubscribe = getEditorRuntime(editor).subscribe(deliverOnce);
    let lastShownPreview = readShownPreview(editor);
    const unsubscribeView = subscribeSharedEditorViewState(
      editor,
      'authored',
      () => {
        const nextPreview = readShownPreview(editor);
        const snapshot = editorGetSnapshot(editor);
        const childrenChanged =
          snapshot.children !== lastSnapshotRef.current.children;

        if (nextPreview === lastShownPreview && !childrenChanged) return;
        lastShownPreview = nextPreview;
        if (childrenChanged) {
          syncChangedTextToDOM(editor, []);
        }
        lastSnapshotRef.current = snapshot;
        onChange(undefined, [], editor.read.view.root());
      }
    );
    const latestCommit = readFastLastCommit(editor);

    if (
      latestCommit &&
      latestCommit.version > lastVersionRef.current &&
      latestCommit.version <= getLastDeliveredCommitVersion(editor)
    ) {
      runWithObserverDrainGuard(editor, () => {
        deliverOnce(latestCommit, editorGetSnapshot(editor));
      });
    }

    if (startedEditorRef.current !== editor) {
      startedEditorRef.current = editor;
      startOwnedEditor(editor);
    }

    return () => {
      unsubscribeView();
      unsubscribe();
      unsubscribeProvider?.();
    };
  }, [
    changeCallbacksRef,
    editor,
    editorBaseline,
    onChange,
    onProviderChange,
    providerOwner,
    root,
  ]);

  return null;
};
