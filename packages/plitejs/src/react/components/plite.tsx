import React, {
  Component,
  use,
  useCallback,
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
import { isDocumentView } from '../../core/document-view-read';
import { startOwnedEditor } from '../../core/editor-owner';
import { getEditorRuntimeRoot } from '../../core/editor-runtime';
import { composeLenses } from '../../core/lens';
import { getEditorViewLens, isEditorLensView } from '../../core/lens-host';
import { runEditorObserver } from '../../core/lifecycle-error';
import {
  didCommitChangePersistedValue,
  flushEditorViewState,
  getCommitDocumentValue,
  getLastCommit,
  getLastDeliveredCommitVersion,
  runWithObserverDrainGuard,
} from '../../core/public-state';
import {
  activateStagedRootViewHandoff,
  clearRootViewHandoff,
  stageRootViewHandoff,
} from '../../core/root-target';
import {
  retainPresentation,
  type ViewPresentation,
} from '../../core/view-presentation';
import { subscribeOwnViewReadOnlyChange } from '../../core/view-state';
import {
  createViewLockScope,
  flushViewLockScope,
  getCarriedMount,
  getViewAuthor,
  getViewPresentation,
  isEditorViewOwnReadOnly,
  isProposeOnlyView,
  joinViewLockScope,
  linkViewLockScope,
  setViewLockScopeLocked,
  type ViewLockScope,
  withMountedPresentation,
} from '../../editor-runtime-view';
import type { AnyEditor } from '../../interfaces/editor';
import {
  DEFAULT_CONTENT_ROOT_CONTEXT,
  ElementContext,
  ElementNodeKeyContext,
  PliteContentRootContext,
  type PliteContentRootContextValue,
  PliteUnknownElementRendererContext,
  type RenderUnknownElementRenderer,
} from '../context';
import {
  createPliteDecorationManager,
  type DecorationSource,
} from '../decoration-source';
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
import {
  ReadOnlyScopeContext,
  useViewLockScope,
} from '../hooks/use-editor-read-only';
import { useEditorSelectorContext } from '../hooks/use-editor-selector';
import { PliteHydrationContext, useHydrated } from '../hooks/use-hydrated';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { syncChangedTextToDOM } from '../hooks/use-plite-node-ref';
import {
  createReactRuntimeViewEditor,
  getSurfaceRuntimeScope,
  type PliteRuntimeContextValue,
  type PliteRuntimeProviderValue,
  useEditorRuntimeProviderState,
  useOptionalPliteRuntimeContext,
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
const NOOP_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;
const RETURN_TRUE = () => true;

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

/**
 * Provide one mounted editor runtime to React descendants. Passing an editor
 * with another runtime remounts everything below. Named root views may change
 * within the same runtime.
 */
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
  const subscribeUncontrolledReadOnly = useCallback(
    (onStoreChange: () => void) => {
      if (!uncontrolledReadOnlySource) return () => {};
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
    },
    [uncontrolledReadOnlySource]
  );
  const readUncontrolledReadOnly = useCallback(
    () =>
      uncontrolledReadOnlySource
        ? isEditorViewOwnReadOnly(uncontrolledReadOnlySource)
        : defaults.readOnly,
    [defaults.readOnly, uncontrolledReadOnlySource]
  );
  const readLiveDefaultReadOnly = uncontrolledReadOnlySource
    ? readUncontrolledReadOnly
    : defaults.readOnly
      ? RETURN_TRUE
      : RETURN_FALSE;
  const liveDefaultReadOnly = useSyncExternalStore(
    uncontrolledReadOnlySource ? subscribeUncontrolledReadOnly : NOOP_SUBSCRIBE,
    readLiveDefaultReadOnly,
    readLiveDefaultReadOnly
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
  const { viewInput } = usePreparedEditorRootViewProps<E, TRoot>(
    props as EditorRootProps<E, TRoot> & { preserveReadOnlyOverride?: boolean }
  );

  return useEditorRuntimeViewRender(viewInput, runtimeContext);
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
  const { defaultScope, provider } = useEditorRuntimeProviderState(owner);
  const viewTree = useEditorRuntimeViewRender(
    viewInput,
    defaultScope,
    provider,
    true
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
  isOwnedRoot = false
) => {
  const {
    getView,
    registerHistoryStepView,
    registerViewEditor,
    updateViewInstance,
  } = runtimeContext;
  const parentViewContext = useOptionalPliteViewContext();
  const parentEditor = parentViewContext?.editor ?? null;
  const inheritedEditableRuntime = useContext(EditableDOMRuntimeContext);
  const inheritedElementContext = use(ElementContext);
  const inheritedElementNodeKey =
    useContext(ElementNodeKeyContext) ??
    inheritedElementContext?.nodeKey ??
    null;
  const inheritedElement = inheritedElementNodeKey ?? inheritedElementContext;
  const inheritedReadOnlyOverride = useContext(ReadOnlyScopeContext);
  const inheritedContentRootOverride = useContext(PliteContentRootContext);
  const inheritedHydrationOverride = useContext(PliteHydrationContext);
  const inheritedExplicitReadOnly = (
    inheritedReadOnlyOverride ?? parentViewContext?.readOnlyScope
  )?.explicitOverride;
  const hasClientDOM = useHydrated();
  const [viewInit] = useState(() => ({
    lastAuthoredProp: null as { editor: E; key: unknown } | null,
    lockScope: createViewLockScope(readOnly),
    paneKey: createContentRootPaneKey(),
    resetsEditableRuntime: isOwnedRoot && inheritedEditableRuntime !== null,
    resetsElementContext: inheritedElement !== null,
    viewInstance: null as PliteContentRootContextValue['instance'],
  }));
  const { lockScope, paneKey, resetsEditableRuntime, resetsElementContext } =
    viewInit;
  const inheritedContentRoot =
    inheritedContentRootOverride ??
    parentViewContext?.contentRoot ??
    DEFAULT_CONTENT_ROOT_CONTEXT;
  const contentRootOwner = isOwnedRoot ? null : inheritedContentRoot.owner;
  const contentRootInstance = isOwnedRoot
    ? null
    : inheritedContentRoot.instance;
  const { selectorContext, onChange } = useEditorSelectorContext();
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
  viewInit.viewInstance ??= descendantInstanceContext;

  // Insertion effects survive StrictMode replays and Activity hides, so a
  // surface keeps its resting carets until it really unmounts.
  useInsertionEffect(() => {
    const releasePresentation = retainPresentation(viewPresentation);
    const leaveLockScope = joinViewLockScope(lockScope, reactEditor);

    registerHistoryStepView(reactEditor, viewRoot);

    return () => {
      leaveLockScope();
      linkViewLockScope(lockScope, undefined);
      setEditorReadOnly(reactEditor, true);
      releasePresentation();
    };
  }, [
    lockScope,
    reactEditor,
    registerHistoryStepView,
    viewPresentation,
    viewRoot,
  ]);
  if (
    !isOwnedRoot &&
    !readOnly &&
    parentViewContext?.editor &&
    viewRoot === getEditorRuntimeRoot(parentViewContext.editor)
  ) {
    stageRootViewHandoff(parentViewContext.editor, reactEditor);
  }

  useInsertionEffect(() => {
    setViewLockScopeLocked(lockScope, readOnly);
    setEditorReadOnly(reactEditor, readOnly);
    linkViewLockScope(lockScope, lockLink);
    viewInit.viewInstance = descendantInstanceContext;
  }, [
    descendantInstanceContext,
    lockLink,
    lockScope,
    reactEditor,
    readOnly,
    viewInit,
  ]);
  const authoredPropKey =
    authored &&
    (authored.intent !== undefined ? authored.intent : authored.preview);
  useIsomorphicLayoutEffect(() => {
    const stopSelection = mountPliteViewSelection(reactEditor);
    const stopRegister = registerViewEditor(
      reactEditor,
      viewRoot,
      viewInit.viewInstance
    );
    if (parentViewContext?.editor) {
      clearRootViewHandoff(parentViewContext.editor, reactEditor);
    }
    let stopAuthoredSource: (() => void) | undefined;

    if (authoredSource) {
      let lastKey = readAuthoredViewKey(authoredSource);
      const initial = readAuthoredView(authoredSource);

      if (initial && readAuthoredViewKey(reactEditor) !== lastKey) {
        requestAuthoredView(reactEditor, initial);
      }

      stopAuthoredSource = subscribeSharedEditorViewState(
        authoredSource,
        'authored',
        () => {
          const next = readAuthoredView(authoredSource);
          const nextKey = readAuthoredViewKey(authoredSource);

          if (!next || nextKey === lastKey) return;
          lastKey = nextKey;
          requestAuthoredView(reactEditor, next);
        }
      );
    }

    return () => {
      stopAuthoredSource?.();
      stopRegister();
      stopSelection();
    };
  }, [authoredSource, reactEditor, registerViewEditor, viewInit, viewRoot]);
  // An insertion effect may not schedule updates, so the lock's notice goes
  // out here, before the commit that wrote it ends.
  useIsomorphicLayoutEffect(() => {
    if (
      authored &&
      (viewInit.lastAuthoredProp?.editor !== reactEditor ||
        viewInit.lastAuthoredProp.key !== authoredPropKey)
    ) {
      viewInit.lastAuthoredProp = { editor: reactEditor, key: authoredPropKey };
      requestAuthoredView(reactEditor, authored);
    }
    updateViewInstance(reactEditor, descendantInstanceContext);
    flushEditorViewState(reactEditor);
    flushViewLockScope(lockScope);
  }, [
    authoredPropKey,
    descendantInstanceContext,
    lockLink,
    lockScope,
    reactEditor,
    readOnly,
    updateViewInstance,
    viewInit,
  ]);
  const ownContentRootOwner =
    contentRootOwner &&
    ownSlotInstance &&
    contentRootOwner.childRoot === viewRoot
      ? contentRootOwner
      : null;
  const hasViewSelection = usePliteViewSelectionPresence(reactEditor);
  const allDecorations = useMemo(
    () =>
      hasViewSelection
        ? [
            ...(decorations ?? []),
            createPliteViewSelectionDecorationSource(
              reactEditor,
              ownContentRootOwner
            ) as unknown as DecorationSource<E, React.ReactNode>,
          ]
        : (decorations ?? EMPTY_DECORATIONS),
    [decorations, hasViewSelection, ownContentRootOwner, reactEditor]
  );
  const decorationManager = usePliteDecorationManager(
    reactEditor,
    allDecorations,
    decorations
  );
  const activeProvider =
    providerOverride ??
    parentViewContext?.provider ??
    failInvariant('A mounted surface requires an editor runtime provider.');
  const surfaceRuntimeScope = getSurfaceRuntimeScope(
    reactEditor,
    viewPresentation,
    activeProvider
  );
  const nextExplicitReadOnly = preserveReadOnlyOverride
    ? inheritedExplicitReadOnly
    : undefined;
  const effectiveImperativeTextFlow =
    hasClientDOM &&
    (Boolean(parentEditor) ||
      (inheritedHydrationOverride?.imperativeTextFlow ??
        parentViewContext?.hydration?.imperativeTextFlow ??
        true));
  const viewContextValue = useMemo<PliteViewContextValue>(() => {
    const nestedHost: NestedEditorHostBinding | null =
      isOwnedRoot && inheritedEditableRuntime
        ? {
            hostNodeKey: inheritedElementNodeKey,
            options: nested,
            parentRuntime: inheritedEditableRuntime,
          }
        : null;

    return {
      contentRoot: {
        instance: descendantInstanceContext,
        owner: ownContentRootOwner,
      },
      decorationManager,
      editor: reactEditor as unknown as EditorContextValue,
      hasViewSelection,
      hydration: {
        hydrated: hasClientDOM,
        imperativeTextFlow: effectiveImperativeTextFlow,
      },
      ...(nestedHost ? { nestedHost } : {}),
      provider: activeProvider,
      readOnlyScope: {
        explicitOverride: nextExplicitReadOnly,
        readOnly,
        viewLockScope: lockScope,
      },
      runtimeScope: surfaceRuntimeScope,
      selectorContext,
    };
  }, [
    activeProvider,
    decorationManager,
    descendantInstanceContext,
    effectiveImperativeTextFlow,
    hasClientDOM,
    hasViewSelection,
    inheritedEditableRuntime,
    inheritedElementNodeKey,
    isOwnedRoot,
    lockScope,
    nested,
    nextExplicitReadOnly,
    ownContentRootOwner,
    reactEditor,
    readOnly,
    selectorContext,
    surfaceRuntimeScope,
  ]);

  let scopedChildren: React.ReactNode = children;
  if (resetsEditableRuntime) {
    scopedChildren = (
      <EditableDOMRuntimeContext value={null}>
        {scopedChildren}
      </EditableDOMRuntimeContext>
    );
  }
  if (resetsElementContext) {
    scopedChildren = (
      <ElementNodeKeyContext value={null}>
        <ElementContext value={null}>{scopedChildren}</ElementContext>
      </ElementNodeKeyContext>
    );
  }
  if (inheritedHydrationOverride !== null && viewContextValue.hydration) {
    scopedChildren = (
      <PliteHydrationContext value={viewContextValue.hydration}>
        {scopedChildren}
      </PliteHydrationContext>
    );
  }
  if (inheritedReadOnlyOverride !== null && viewContextValue.readOnlyScope) {
    scopedChildren = (
      <ReadOnlyScopeContext value={viewContextValue.readOnlyScope}>
        {scopedChildren}
      </ReadOnlyScopeContext>
    );
  }
  if (inheritedContentRootOverride !== null && viewContextValue.contentRoot) {
    scopedChildren = (
      <PliteContentRootContext value={viewContextValue.contentRoot}>
        {scopedChildren}
      </PliteContentRootContext>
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
        editor={reactEditor}
        onChange={onChange}
        onCommit={onCommit}
        onSelectionChange={onSelectionChange}
        onValueChange={onValueChange}
        root={viewRoot}
      />
      {scopedChildren}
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

    activateStagedRootViewHandoff(editor);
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
  editor,
  onChange,
  onCommit,
  onSelectionChange,
  onValueChange,
  root,
}: {
  editor: E;
  onChange: ReturnType<typeof useEditorSelectorContext>['onChange'];
  onCommit?: (context: CommitContext<E>) => void;
  onSelectionChange?: (context: SelectionChangeContext<E>) => void;
  onValueChange?: (context: ValueChangeContext<E>) => void;
  root: RootKey;
}) => {
  const callbacksRef = useRef({ onCommit, onSelectionChange, onValueChange });

  useInsertionEffect(() => {
    callbacksRef.current = { onCommit, onSelectionChange, onValueChange };
  }, [onCommit, onSelectionChange, onValueChange]);

  const editorBaseline = useMemo(
    () => ({
      commitVersion: readFastLastCommit(editor)?.version ?? 0,
      snapshot: editorGetSnapshot(editor),
    }),
    [editor]
  );
  const deliveryRef = useRef<{
    baseline: typeof editorBaseline | null;
    lastSnapshot: EditorSnapshot<ValueOf<E>>;
    lastVersion: number;
  }>({
    baseline: null,
    lastSnapshot: editorBaseline.snapshot,
    lastVersion: editorBaseline.commitVersion,
  });

  useIsomorphicLayoutEffect(() => {
    startOwnedEditor(editor);
    // Strict Mode and Activity reconnect this effect; a commit it already
    // delivered must not be delivered again.
    if (deliveryRef.current.baseline !== editorBaseline) {
      deliveryRef.current.baseline = editorBaseline;
      deliveryRef.current.lastSnapshot = editorBaseline.snapshot;
      deliveryRef.current.lastVersion = editorBaseline.commitVersion;
    }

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
      const previousSnapshot = deliveryRef.current.lastSnapshot;
      const valueChanged = didCommitChangePersistedValue(editor, commit);
      const selectionChanged =
        isRootSelectionChanged(root, commit) &&
        !SelectionApi.equals(previousSnapshot.selection, snapshot.selection);
      deliveryRef.current.lastSnapshot = snapshot;

      const context = { commit, editor, snapshot } as CommitContext<E>;
      const {
        onCommit: innerOnCommit,
        onSelectionChange: innerOnSelectionChange,
        onValueChange: innerOnValueChange,
      } = callbacksRef.current;

      const runCommit = (fn: () => void) =>
        runEditorObserver(editor, 'commit-listener', fn, 'EditorRoot');
      if (innerOnCommit) runCommit(() => innerOnCommit(context));
      if (valueChanged && innerOnValueChange) {
        const value = (getCommitDocumentValue(commit) ??
          editor.read.value()) as EditorDocumentValue<ReadValue<ValueOf<E>>>;
        runCommit(() => innerOnValueChange({ ...context, value }));
      }
      if (selectionChanged && innerOnSelectionChange) {
        runCommit(() =>
          innerOnSelectionChange({ ...context, selection: snapshot.selection })
        );
      }
    };
    const deliverOnce = (
      commit: EditorCommit,
      snapshot: EditorSnapshot<ValueOf<E>>
    ) => {
      if (commit.version <= deliveryRef.current.lastVersion) return;
      deliveryRef.current.lastVersion = commit.version;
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
          snapshot.children !== deliveryRef.current.lastSnapshot.children;

        if (nextPreview === lastShownPreview && !childrenChanged) return;
        lastShownPreview = nextPreview;
        if (childrenChanged) syncChangedTextToDOM(editor, []);
        deliveryRef.current.lastSnapshot = snapshot;
        onChange(undefined, [], editor.read.view.root());
      }
    );
    const latestCommit = readFastLastCommit(editor);

    if (
      latestCommit &&
      latestCommit.version > deliveryRef.current.lastVersion &&
      latestCommit.version <= getLastDeliveredCommitVersion(editor)
    ) {
      runWithObserverDrainGuard(editor, () => {
        deliverOnce(latestCommit, editorGetSnapshot(editor));
      });
    }

    return () => {
      unsubscribe();
      unsubscribeView();
    };
  }, [onChange, editor, editorBaseline, root]);

  return null;
};

const usePliteDecorationManager = <E,>(
  editor: E,
  sources: ReadonlyArray<DecorationSource<E, React.ReactNode>> | null,
  ownerSources: ReadonlyArray<DecorationSource<E, React.ReactNode>> | null
) => {
  const manager = useMemo(
    () => createPliteDecorationManager(editor, sources ?? []),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Sources reconcile through setSources; manager lifetime follows only the editor runtime.
    [editor]
  );
  // Keep ownerSources readable synchronously during render for nested content roots.
  manager.setOwnerSources(ownerSources);
  const stateRef = useRef({
    currentManager: manager,
    lastOwnerSources: ownerSources,
    lastSources: sources,
    lifecycleVersion: 0,
  });

  useIsomorphicLayoutEffect(() => {
    if (stateRef.current.lastSources !== sources) {
      stateRef.current.lastSources = sources;
      manager.setSources(sources ?? []);
    }
    if (stateRef.current.lastOwnerSources !== ownerSources) {
      stateRef.current.lastOwnerSources = ownerSources;
      manager.notifyOwnerSources();
    }
  }, [manager, ownerSources, sources]);
  useInsertionEffect(() => {
    stateRef.current.currentManager = manager;
    stateRef.current.lifecycleVersion += 1;
    const { lifecycleVersion } = stateRef.current;
    const unmount = manager.mount();

    return () => {
      unmount();
      queueMicrotask(() => {
        if (
          stateRef.current.currentManager !== manager ||
          stateRef.current.lifecycleVersion === lifecycleVersion
        ) {
          manager.destroy();
        }
      });
    };
  }, [manager]);

  return manager;
};
