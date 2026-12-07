import React, {
  Component,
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
  readAuthoredView,
  readAuthoredViewKey,
  requestAuthoredView,
  readShownPreview,
} from '../../core/authored-runtime';
import { isRootSelectionChanged } from '../../core/commit';
import { isDocumentView } from '../../core/document-view-read';
import { startOwnedEditor } from '../../core/editor-owner';
import { composeLenses } from '../../core/lens';
import { getEditorViewLens } from '../../core/lens-host';
import { runEditorObserver } from '../../core/lifecycle-error';
import {
  didCommitChangePersistedValue,
  flushEditorViewState,
  getCommitDocumentValue,
  getLastDeliveredCommitVersion,
  runWithObserverDrainGuard,
} from '../../core/public-state';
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
  ElementContext,
  PliteContentRootInstanceContext,
  PliteContentRootOwnerContext,
  PliteEditingAreaContext,
} from '../context';
import {
  DecorationContext,
  DecorationSourcesContext,
} from '../decoration-context';
import {
  createPliteDecorationManager,
  type DecorationSource,
} from '../decoration-source';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getSnapshot as editorGetSnapshot,
  setEditorReadOnly,
  subscribeSharedEditorViewState,
  toInternalRoot,
} from '../editable/runtime-editor-api';
import { getSchemaInvalidatedNodeKeys } from '../editable/schema-runtime-invalidation';
import {
  EditorContext,
  useOptionalEditorContext,
} from '../hooks/use-editor-context';
import { FocusedContext } from '../hooks/use-editor-focused';
import {
  ReadOnlyContext,
  ReadOnlyScopeContext,
  useExplicitReadOnlyOverride,
  useViewLockScope,
  type ReadOnlyScope,
} from '../hooks/use-editor-read-only';
import {
  EditorSelectorContext,
  useEditorSelectorContext,
} from '../hooks/use-editor-selector';
import { HydratedContext, useHydrated } from '../hooks/use-hydrated';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  syncChangedTextToDOM,
  syncPliteNodePathBindingsToDOM,
} from '../hooks/use-plite-node-ref';
import {
  createReactRuntimeViewEditor,
  PliteRuntimeContext,
  type PliteRuntimeContextValue,
  type PliteRuntimeProviderValue,
  ProviderContext,
  RuntimeModelCommitSubscriber,
  useEditorRuntimeProviderState,
  useOptionalPliteRuntimeContext,
  useRequiredPliteRuntimeContext,
  useSurfaceRuntimeScopeValue,
} from '../hooks/use-plite-runtime';
import { useRuntimeFocusState } from '../hooks/use-runtime-focus-state';
import type {
  EditorContextValue,
  Editor as ReactEditorType,
} from '../plugin/with-react';
import { profilePliteReactDuration } from '../render-profiler';
import { toPublicRootOption } from '../root-key';
import { createContentRootPaneKey } from '../slot-arrival';
import { mountPliteViewSelection } from '../view-selection';
import {
  createPliteViewSelectionDecorationSource,
  usePliteViewSelectionPresence,
} from '../view-selection-decoration';
import { ImperativeTextFlowContext } from './editable-text-flow';
import { EditorAnnouncementLiveRegion } from './editor-announcement-live-region';

type PliteChangeCallbacks<E extends ReactEditorType<any, any>> = {
  onCommit?: (context: CommitContext<E>) => void;
  onSelectionChange?: (context: SelectionChangeContext<E>) => void;
  onValueChange?: (context: ValueChangeContext<E>) => void;
};

const useCommittedChangeCallbackCell = <E extends ReactEditorType<any, any>>(
  callbacks: PliteChangeCallbacks<E>
) => {
  const cell = useRef(callbacks);

  useInsertionEffect(() => {
    cell.current = callbacks;
  }, [callbacks, cell]);

  return cell;
};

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
    onCommit?: (context: CommitContext<NoInfer<E>>) => void;
    onSelectionChange?: (context: SelectionChangeContext<NoInfer<E>>) => void;
    onValueChange?: (context: ValueChangeContext<NoInfer<E>>) => void;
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
export const EditorRoot = <
  E extends ReactEditorType<any, any>,
  const TRoot extends RootKey = RootKey,
>(
  props: EditorRootProps<E, TRoot>
) => {
  const runtimeContext = useOptionalPliteRuntimeContext();
  const key = getRuntimeKey(props.editor);
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 typecheck-boundary] Widening before the guard avoids recursively comparing the plugin graph.
  const owner = isEditor(props.editor as unknown)
    ? getEditorRuntimeOwner(props.editor)
    : null;
  const hasMatchingRuntime =
    owner !== null &&
    runtimeContext !== null &&
    getEditorRuntimeOwner(runtimeContext.runtime) === owner;

  return hasMatchingRuntime ? (
    <NestedEditorRootContent
      key={key}
      {...props}
      runtimeContext={runtimeContext}
    />
  ) : (
    <OwnedEditorRootContent key={key} {...props} />
  );
};

export const SurfaceRoot = ({
  editor,
  nested = false,
  ...props
}: EditorRootProps & {
  nested?: boolean;
}) => {
  const runtimeContext = useOptionalPliteRuntimeContext();
  const surfaceEditor = useMemo(
    () => withMountedPresentation(editor, editor, nested),
    [editor, nested]
  );
  const key = getRuntimeKey(surfaceEditor);
  const owner = isEditor(surfaceEditor)
    ? getEditorRuntimeOwner(surfaceEditor)
    : null;
  const hasMatchingRuntime =
    owner !== null &&
    runtimeContext !== null &&
    getEditorRuntimeOwner(runtimeContext.runtime) === owner;

  return hasMatchingRuntime ? (
    <NestedEditorRootContent
      key={key}
      {...props}
      editor={surfaceEditor}
      preserveReadOnlyOverride
      runtimeContext={runtimeContext}
    />
  ) : (
    <OwnedEditorRootContent
      key={key}
      {...props}
      editor={surfaceEditor}
      preserveReadOnlyOverride
    />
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
    const initialRoot = editor.read((state) => state.view.root());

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
    !isDocumentView(editor) &&
    editor !== owner &&
    defaults.readOnly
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
  const { defaultScope, handleSelectorChange, provider } =
    useEditorRuntimeProviderState(owner);
  const viewTree = useEditorRuntimeViewRender(
    viewInput,
    defaultScope,
    provider,
    true
  );

  return (
    <ProviderContext value={provider}>
      <PliteContentRootInstanceContext value={null}>
        <PliteRuntimeContext value={defaultScope}>
          <RuntimeModelCommitSubscriber
            editor={owner}
            onChange={handleSelectorChange}
          />
          <EditorAnnouncementLiveRegion editor={owner} />
        </PliteRuntimeContext>
      </PliteContentRootInstanceContext>
      {viewTree}
    </ProviderContext>
  );
};

export const EditorRuntimeView = <
  E extends ReactEditorType<any, any> = ReactEditorType<any, any>,
>(
  props: EditorRuntimeViewProps<E>
) => {
  const runtimeContext = useRequiredPliteRuntimeContext();

  return useEditorRuntimeViewRender(props, runtimeContext);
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
  const parentEditor = useOptionalEditorContext();
  const inheritedElement = useContext(ElementContext);
  const inheritedEditingArea = useContext(PliteEditingAreaContext);
  const inheritedExplicitReadOnly = useExplicitReadOnlyOverride();
  const inheritedTextFlow = useContext(ImperativeTextFlowContext);
  const hasClientDOM = useHydrated();
  const [resetsElementContext] = useState(() => inheritedElement !== null);
  const [resetsEditingArea] = useState(() => inheritedEditingArea);
  const [forcesImperativeTextFlow] = useState(() => Boolean(parentEditor));
  const contentRootOwner = useContext(PliteContentRootOwnerContext);
  const inheritedContentRootInstance = useContext(
    PliteContentRootInstanceContext
  );
  const contentRootInstance = isOwnedRoot ? null : inheritedContentRootInstance;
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
  // Insertion effects survive StrictMode replays and Activity hides, so a
  // surface keeps its resting carets until it really unmounts.
  useInsertionEffect(
    () => retainPresentation(viewPresentation),
    [viewPresentation]
  );
  useIsomorphicLayoutEffect(
    () => mountPliteViewSelection(reactEditor),
    [reactEditor]
  );
  useIsomorphicLayoutEffect(() => {
    if (authored) requestAuthoredView(reactEditor, authored);
    // Equivalent inline props must preserve a mode changed by view commands.
  }, [
    authored &&
      (authored.intent !== undefined ? authored.intent : authored.preview),
    reactEditor,
  ]);
  useIsomorphicLayoutEffect(() => {
    if (!authoredSource) return undefined;

    let lastKey = readAuthoredViewKey(authoredSource);
    const initial = readAuthoredView(authoredSource);

    if (initial && readAuthoredViewKey(reactEditor) !== lastKey) {
      requestAuthoredView(reactEditor, initial);
    }

    return subscribeSharedEditorViewState(authoredSource, 'authored', () => {
      const next = readAuthoredView(authoredSource);
      const nextKey = readAuthoredViewKey(authoredSource);

      if (!next || nextKey === lastKey) return;
      lastKey = nextKey;
      requestAuthoredView(reactEditor, next);
    });
  }, [authoredSource, reactEditor]);
  useInsertionEffect(
    () => () => setEditorReadOnly(reactEditor, true),
    [reactEditor]
  );
  useInsertionEffect(() => {
    setViewLockScopeLocked(lockScope, readOnly);
    setEditorReadOnly(reactEditor, readOnly);
  }, [lockScope, reactEditor, readOnly]);
  useInsertionEffect(
    () => joinViewLockScope(lockScope, reactEditor),
    [lockScope, reactEditor]
  );
  useInsertionEffect(() => {
    linkViewLockScope(lockScope, lockLink);
  }, [lockLink, lockScope]);
  useInsertionEffect(
    () => () => linkViewLockScope(lockScope, undefined),
    [lockScope]
  );
  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));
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
  const viewInstanceRef = useRef(descendantInstanceContext);
  useInsertionEffect(() => {
    viewInstanceRef.current = descendantInstanceContext;
  }, [descendantInstanceContext]);
  const { focused: isFocused } = useRuntimeFocusState(reactEditor);
  useInsertionEffect(
    () => registerHistoryStepView(reactEditor, viewRoot),
    [reactEditor, registerHistoryStepView, viewRoot]
  );
  useIsomorphicLayoutEffect(
    () => registerViewEditor(reactEditor, viewRoot, viewInstanceRef.current),
    [reactEditor, registerViewEditor, viewRoot]
  );
  useIsomorphicLayoutEffect(() => {
    updateViewInstance(reactEditor, descendantInstanceContext);
  }, [descendantInstanceContext, reactEditor, updateViewInstance]);
  // An insertion effect may not schedule updates, so the lock's notice goes
  // out here, before the commit that wrote it ends.
  useIsomorphicLayoutEffect(() => {
    flushEditorViewState(reactEditor);
    flushViewLockScope(lockScope);
  }, [lockLink, lockScope, reactEditor, readOnly]);
  const ownContentRootOwner =
    contentRootOwner &&
    ownSlotInstance &&
    contentRootOwner.childRoot === viewRoot
      ? contentRootOwner
      : null;
  const hasViewSelection = usePliteViewSelectionPresence(reactEditor);
  const viewSelectionDecoration = useMemo(
    () =>
      createPliteViewSelectionDecorationSource(
        reactEditor,
        ownContentRootOwner
      ),
    [ownContentRootOwner, reactEditor]
  );
  const allDecorations = useMemo(
    () =>
      hasViewSelection
        ? [
            ...(decorations ?? []),
            viewSelectionDecoration as unknown as DecorationSource<
              E,
              React.ReactNode
            >,
          ]
        : (decorations ?? []),
    [decorations, hasViewSelection, viewSelectionDecoration]
  );
  const decorationManager = usePliteDecorationManager(
    reactEditor,
    allDecorations
  );
  const surfaceRuntimeScope = useSurfaceRuntimeScopeValue(
    reactEditor,
    viewPresentation,
    providerOverride
  );
  const [providesContentRootOwner] = useState(
    () => ownContentRootOwner !== null || contentRootOwner !== null
  );
  const nextExplicitReadOnly = preserveReadOnlyOverride
    ? inheritedExplicitReadOnly
    : undefined;
  const readOnlyScope = useMemo<ReadOnlyScope>(
    () => ({
      explicitOverride: nextExplicitReadOnly,
      viewLockScope: lockScope,
    }),
    [lockScope, nextExplicitReadOnly]
  );

  let scopedChildren: React.ReactNode = (
    <PliteContentRootInstanceContext value={descendantInstanceContext}>
      <ReadOnlyScopeContext value={readOnlyScope}>
        {children}
      </ReadOnlyScopeContext>
    </PliteContentRootInstanceContext>
  );

  if (providesContentRootOwner) {
    scopedChildren = (
      <PliteContentRootOwnerContext value={ownContentRootOwner}>
        {scopedChildren}
      </PliteContentRootOwnerContext>
    );
  }

  scopedChildren = (
    <PliteRuntimeContext value={surfaceRuntimeScope}>
      {scopedChildren}
    </PliteRuntimeContext>
  );

  const effectiveImperativeTextFlow =
    hasClientDOM &&
    (forcesImperativeTextFlow
      ? Boolean(parentEditor) || inheritedTextFlow
      : inheritedTextFlow);

  scopedChildren = (
    <HydratedContext value={hasClientDOM}>
      <ImperativeTextFlowContext value={effectiveImperativeTextFlow}>
        {scopedChildren}
      </ImperativeTextFlowContext>
    </HydratedContext>
  );

  scopedChildren = (
    <ReadOnlyContext value={readOnly}>
      <FocusedContext value={isFocused}>{scopedChildren}</FocusedContext>
    </ReadOnlyContext>
  );

  if (resetsEditingArea) {
    scopedChildren = (
      <PliteEditingAreaContext value={false}>
        {scopedChildren}
      </PliteEditingAreaContext>
    );
  }

  if (resetsElementContext) {
    scopedChildren = (
      <ElementContext value={null}>{scopedChildren}</ElementContext>
    );
  }

  return (
    <EditorSelectorContext value={selectorContext}>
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
      <DecorationContext value={decorationManager}>
        <DecorationSourcesContext
          value={
            decorations as ReadonlyArray<
              DecorationSource<unknown, React.ReactNode>
            > | null
          }
        >
          <EditorContext value={reactEditor as unknown as EditorContextValue}>
            {scopedChildren}
          </EditorContext>
        </DecorationSourcesContext>
      </DecorationContext>
    </EditorSelectorContext>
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

type ChangeCallbacksInput<E extends ReactEditorType<any, any>> = {
  editor: E;
  onChange: ReturnType<typeof useEditorSelectorContext>['onChange'];
  onCommit?: (context: CommitContext<E>) => void;
  onSelectionChange?: (context: SelectionChangeContext<E>) => void;
  onValueChange?: (context: ValueChangeContext<E>) => void;
  root: RootKey;
};

const FirstChildViewStart = <E extends ReactEditorType<any, any>>(
  props: ChangeCallbacksInput<E>
) => {
  usePliteChangeCallbacks(props);
  useIsomorphicLayoutEffect(() => {
    startOwnedEditor(props.editor);
  }, [props.editor]);

  return null;
};

const usePliteChangeCallbacks = <E extends ReactEditorType<any, any>>({
  editor,
  onChange,
  onCommit,
  onSelectionChange,
  onValueChange,
  root,
}: ChangeCallbacksInput<E>) => {
  const changeCallbacks = useMemo(
    () => ({ onCommit, onSelectionChange, onValueChange }),
    [onCommit, onSelectionChange, onValueChange]
  );
  const changeCallbacksCell = useCommittedChangeCallbackCell(changeCallbacks);
  const editorBaseline = useMemo(
    () => ({
      commitVersion: editor.read.lastCommit()?.version ?? 0,
      snapshot: editorGetSnapshot(editor),
    }),
    [editor]
  );
  const [lastSnapshotRef] = useState(() => ({
    current: editorGetSnapshot(editor),
  }));
  const [lastVersionRef] = useState(() => ({
    current: editorBaseline.commitVersion,
  }));
  const [queueBaselineRef] = useState<{
    current: typeof editorBaseline | null;
  }>(() => ({ current: null }));

  useIsomorphicLayoutEffect(() => {
    // Strict Mode and Activity reconnect this effect; a commit it already
    // delivered must not be delivered again.
    if (queueBaselineRef.current !== editorBaseline) {
      queueBaselineRef.current = editorBaseline;
      lastSnapshotRef.current = editorBaseline.snapshot;
      lastVersionRef.current = editorBaseline.commitVersion;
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
      if (commit.changed.has('structure', publicRoot)) {
        syncPliteNodePathBindingsToDOM(editor, commit.changed, publicRoot);
      }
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

      const context = {
        commit,
        editor,
        snapshot,
      } as CommitContext<E>;
      const {
        onCommit: innerOnCommit,
        onSelectionChange: innerOnSelectionChange,
        onValueChange: innerOnValueChange,
      } = changeCallbacksCell.current;

      if (innerOnCommit) {
        runEditorObserver(
          editor,
          'commit-listener',
          () => {
            innerOnCommit(context);
          },
          'EditorRoot'
        );
      }

      if (valueChanged && innerOnValueChange) {
        const value = (getCommitDocumentValue(commit) ??
          editor.read.value()) as EditorDocumentValue<ReadValue<ValueOf<E>>>;

        runEditorObserver(
          editor,
          'commit-listener',
          () => {
            innerOnValueChange({
              ...context,
              value,
            });
          },
          'EditorRoot'
        );
      }

      if (selectionChanged && innerOnSelectionChange) {
        runEditorObserver(
          editor,
          'commit-listener',
          () => {
            innerOnSelectionChange({
              ...context,
              selection: snapshot.selection,
            });
          },
          'EditorRoot'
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
    const latestCommit = editor.read.lastCommit();

    if (
      latestCommit &&
      latestCommit.version > lastVersionRef.current &&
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
  }, [
    changeCallbacksCell,
    lastVersionRef,
    onChange,
    editor,
    editorBaseline,
    root,
  ]);
};

const usePliteDecorationManager = <E,>(
  editor: E,
  sources: ReadonlyArray<DecorationSource<E, React.ReactNode>> | null
) => {
  const manager = useMemo(
    () => createPliteDecorationManager(editor, sources ?? []),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Sources reconcile through setSources; manager lifetime follows only the editor runtime.
    [editor]
  );
  const lifecycleVersionRef = useRef(0);
  const currentManagerRef = useRef(manager);

  useIsomorphicLayoutEffect(() => {
    manager.setSources(sources ?? []);
  }, [manager, sources]);
  useInsertionEffect(() => {
    currentManagerRef.current = manager;
    lifecycleVersionRef.current += 1;
    const lifecycleVersion = lifecycleVersionRef.current;
    const unmount = manager.mount();

    return () => {
      unmount();
      queueMicrotask(() => {
        if (
          currentManagerRef.current !== manager ||
          lifecycleVersionRef.current === lifecycleVersion
        ) {
          manager.destroy();
        }
      });
    };
  }, [manager]);

  return manager;
};
