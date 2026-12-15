import { createEditorAnchorApi } from './core/anchor';
import { isAuthorId } from './core/authored-document-capability';
import {
  configureAuthoredView,
  hasAuthoredRuntime,
  resolveAuthoredAuthor,
} from './core/authored-runtime';
import {
  admitEditorDocument,
  editorDocumentAdmission,
} from './core/document-admission';
import {
  readStoredDocumentRevision,
  readStoredElementRevision,
} from './core/document-revisions';
import {
  assertNoDocumentViewRead,
  registerDocumentView,
  withDocumentViewRead,
} from './core/document-view-read';
import {
  createEditorCanApi,
  createEditorReadApi,
  createEditorUpdateApi,
} from './core/editor-lifecycle-api';
import {
  EDITOR_RUNTIME_SLOT,
  getEditorRuntime,
  getEditorRuntimeOwner,
  type InternalEditorRuntime,
  setEditorRuntime,
  type ViewPolicyTarget,
} from './core/editor-runtime';
import { loadElementIds } from './core/element-id';
import { markPrimaryCoordinatorPresentation } from './core/history-coordinator';
import { composeLenses, getInternalEditorLens } from './core/lens';
import { getLensRuntimeHost, registerViewLensSession } from './core/lens-host';
import { withEditorUpdateRoot } from './core/owner-store';
import {
  createEditorViewPluginApis,
  extendEditor,
  isEditorClosingOrDestroyed,
} from './core/plugin';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
  inheritPluginRegistry,
} from './core/plugin-registry';
import { registerDeferredProjectionDocument } from './core/projection-index';
import {
  MAIN_ROOT_KEY,
  toInternalRoot,
  toPublicRoot,
} from './core/public-root';
import { setViewChildrenSource } from './core/state-live-queries';
import { readEditorStored } from './core/transaction-runner';
import {
  assertViewDocument,
  assertViewFragment,
  projectViewDocumentRecords,
  readViewDocument,
  readViewFragment,
} from './core/view-document';
import {
  createProposeOnlyPresentation,
  createViewPresentation,
  getProposeOnlyCapability,
  getViewPresentation,
  isProposeOnlyPresentation,
  refuseWritePolicy,
  registerModeReadOnlyRuntime,
  registerProposeOnlyEditor,
  type ViewPresentation,
} from './core/view-presentation';
import { createViewRuntime } from './core/view-runtime';
import {
  assertViewWritable,
  followOf,
  getViewScopeByRuntime,
  isViewBlocksReadOnly,
  isViewReadOnly,
  isViewViewing,
  ownsFocus,
  projectViewLensSnapshot,
  registerViewScope,
  VIEW_SCHEMA_READ_METHODS,
  viewFocus,
  viewRuntimeOf,
  type ViewScope,
  withRootRead,
} from './core/view-scope';
import type {
  AnyEditor as Editor,
  EditorAnchorApi,
  EditorCanTransaction,
  EditorKeyApi,
  EditorStateView,
  EditorStateViewProvider,
  EditorUpdateContext,
  EditorUpdateTransaction,
  EditorView,
  EditorViewOptions,
  RootKey,
  Value,
} from './interfaces/editor';
import { EditorLensError } from './interfaces/lens';
import { getDefined } from './internal/get-defined';
import { hydrateKernelIfRegistered } from './kernel/editor-kernel';

export type LayeredEditorView<TEditor> = Omit<TEditor, 'root'> &
  Pick<EditorView, 'root'>;

type ProjectEditorViewOptions<TRoot extends RootKey = RootKey> =
  EditorViewOptions<TRoot> &
    Readonly<{
      fragment?: Value;
    }>;

type ProjectEditorView = {
  <
    const TEditor extends EditorStateViewProvider<() => unknown>,
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: TEditor,
    options?: ProjectEditorViewOptions<TRoot> &
      (TEditor extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): LayeredEditorView<TEditor>;
  <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: Editor<V, TPlugins>,
    options?: ProjectEditorViewOptions<TRoot> &
      (Editor<V, TPlugins> extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): EditorView<V, TPlugins>;
};

type CreateEditorView = {
  <
    const TEditor extends EditorStateViewProvider<() => unknown>,
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: TEditor,
    options?: EditorViewOptions<TRoot> &
      (TEditor extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): LayeredEditorView<TEditor>;
  <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: Editor<V, TPlugins>,
    options?: EditorViewOptions<TRoot> &
      (Editor<V, TPlugins> extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): EditorView<V, TPlugins>;
};

/** Create a root-scoped editor view from an existing editor. */
export const createEditorViewRuntime = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options: ProjectEditorViewOptions<TRoot> = {},
  presentation?: ViewPresentation,
  policyTarget?: ViewPolicyTarget,
  mountedIn?: Editor
): EditorView<V, TPlugins> => {
  const runtimeEditor = getEditorRuntimeOwner(sourceEditor) as Editor<
    V,
    TPlugins
  >;

  hydrateKernelIfRegistered(runtimeEditor);
  const sourceRuntime = viewRuntimeOf(sourceEditor);
  const sourceView = sourceRuntime && getViewScopeByRuntime(sourceRuntime);

  if (options.document !== undefined && options.fragment !== undefined) {
    throw new TypeError(
      'projectEditorView cannot receive both document and fragment.'
    );
  }
  if (options.unknownRecords !== undefined) {
    if (
      options.unknownRecords !== 'omit' &&
      options.unknownRecords !== 'preserve' &&
      options.unknownRecords !== 'reject'
    ) {
      throw new TypeError(
        `Unsupported unknownRecords "${String(options.unknownRecords)}".`
      );
    }
    if (options.document === undefined) {
      throw new Error(
        'createEditorView({ unknownRecords }) requires { document }.'
      );
    }
  }
  const isFragmentInput = options.fragment !== undefined;
  const viewInput =
    options.fragment !== undefined
      ? readViewFragment(sourceEditor, options.fragment)
      : options.document &&
        readViewDocument(
          sourceEditor,
          options.document,
          options.unknownRecords
        );
  let document = viewInput
    ? admitEditorDocument(
        getEditorRuntimeOwner(sourceEditor),
        viewInput,
        loadElementIds(
          getCompiledEditorSchema(sourceEditor),
          viewInput,
          editorDocumentAdmission(getEditorRuntimeOwner(sourceEditor))
        )
      ).document
    : sourceView?.document;

  if (
    options.writePolicy !== undefined &&
    options.writePolicy !== 'propose-only'
  ) {
    throw new TypeError(
      `Unsupported writePolicy "${String(options.writePolicy)}".`
    );
  }
  const inheritedConfinement =
    getProposeOnlyCapability(presentation) ??
    (sourceView
      ? getProposeOnlyCapability(sourceView.presentation)
      : undefined);
  const requestedProposeOnly = options.writePolicy === 'propose-only';

  if (document) {
    if (requestedProposeOnly) {
      throw new Error('A document view cannot use writePolicy "propose-only".');
    }
    if (options.authored) {
      throw new Error('A document view cannot take an authored projection.');
    }

    if (viewInput) {
      if (isFragmentInput) {
        assertViewFragment(sourceEditor, document);
      } else {
        assertViewDocument(sourceEditor, document, options.unknownRecords);
        if (options.unknownRecords === 'omit') {
          document = projectViewDocumentRecords(sourceEditor, document);
        }
      }
      registerDeferredProjectionDocument(runtimeEditor, document, 'document');
    }
  }
  if (presentation && options.authored) {
    throw new Error('A view that joins a presentation cannot set its Mode.');
  }
  if (options.authorId !== undefined && !isAuthorId(options.authorId)) {
    throw new TypeError(
      'createEditorView({ authorId }) must be a non-empty string without a NUL character, because authored changes store it as the author ID.'
    );
  }

  if (options.lens !== undefined) {
    getInternalEditorLens(options.lens);
  }
  const effectiveLens =
    sourceView?.lens && options.lens
      ? composeLenses(sourceView.lens, options.lens)
      : (options.lens ?? sourceView?.lens);
  const lensSession = effectiveLens
    ? getLensRuntimeHost().lensSessionOf(runtimeEditor, effectiveLens)
    : undefined;

  const confine = !document && (requestedProposeOnly || !!inheritedConfinement);
  const root =
    inheritedConfinement &&
    inheritedConfinement.root !== MAIN_ROOT_KEY &&
    options.root === undefined
      ? inheritedConfinement.root
      : toInternalRoot(options.root);

  if (lensSession && !lensSession.isRootAllowed(root)) {
    throw new EditorLensError(
      'hidden-target',
      `Root "${root}" is hidden by this lens.`
    );
  }

  let effectiveAuthorId = options.authorId ?? sourceView?.authorId;
  let resolvedPresentation: ViewPresentation;

  if (inheritedConfinement) {
    if (
      options.authorId !== undefined &&
      options.authorId !== inheritedConfinement.authorId
    ) {
      throw new Error(
        'Cannot change authorId on a view derived from a propose-only view.'
      );
    }
    if (
      inheritedConfinement.root !== MAIN_ROOT_KEY &&
      root !== inheritedConfinement.root
    ) {
      throw new Error(
        `A propose-only view scoped to root "${inheritedConfinement.root}" cannot escape to root "${root}".`
      );
    }
    effectiveAuthorId = inheritedConfinement.authorId;
  }

  if (confine) {
    if (!hasAuthoredRuntime(runtimeEditor)) {
      throw new Error(
        'writePolicy "propose-only" requires the authored plugin to be installed.'
      );
    }
    if (
      options.authored !== undefined &&
      options.authored.intent !== 'propose'
    ) {
      throw new Error(
        'A propose-only view only allows authored intent "propose".'
      );
    }
    if (!inheritedConfinement) {
      const resolvedAuthor =
        effectiveAuthorId ?? resolveAuthoredAuthor(sourceEditor) ?? undefined;

      if (!resolvedAuthor || !isAuthorId(resolvedAuthor)) {
        throw new Error(
          'writePolicy "propose-only" requires a valid authorId.'
        );
      }
      effectiveAuthorId = resolvedAuthor;
    }
    resolvedPresentation =
      presentation && isProposeOnlyPresentation(presentation)
        ? presentation
        : createProposeOnlyPresentation({
            authorId: getDefined(effectiveAuthorId),
            root,
            writePolicy: 'propose-only',
          });
  } else if (inheritedConfinement) {
    resolvedPresentation = createProposeOnlyPresentation(inheritedConfinement);
  } else {
    resolvedPresentation =
      presentation ??
      (options.authored || options.lens || viewInput
        ? undefined
        : sourceView?.presentation) ??
      createViewPresentation();
  }

  const seedsFocus = !sourceView || ownsFocus(sourceView);
  const viewScope: ViewScope = {
    authorId: effectiveAuthorId,
    document,
    documentSchema: document
      ? viewInput
        ? sourceEditor.read.schema.identity()
        : sourceView?.documentSchema
      : undefined,
    editor: null,
    lens: effectiveLens,
    lensSession,
    lockScope: undefined,
    mountedIn: mountedIn && getEditorRuntime(mountedIn),
    owner: runtimeEditor,
    ...(policyTarget && !document
      ? { policySource: followOf(policyTarget, root) }
      : !document &&
          !options.authored &&
          sourceRuntime &&
          sourceView &&
          !ownsFocus(sourceView) &&
          sourceView.root === root
        ? {
            policySource: {
              current: () => sourceRuntime,
              focus: sourceView.policySource.focus,
              follows: sourceView.policySource.follows,
            },
          }
        : {
            composing: false,
            focused:
              !document && seedsFocus && sourceEditor.read.view.isFocused(),
            policySource:
              sourceRuntime && !document
                ? { current: () => sourceRuntime }
                : undefined,
          }),
    presentation: resolvedPresentation,
    readOnly: Boolean(
      document || options.readOnly || lensSession?.isReadOnly()
    ),
    root,
    surfaces: { readOnly: 0, writable: 0 },
  };
  const baseRuntime = getEditorRuntime(runtimeEditor);
  let viewEditor: Editor<V> | null = null;
  const viewRuntime = createViewRuntime(
    runtimeEditor,
    baseRuntime,
    viewScope,
    () => viewEditor
  );

  registerViewScope(viewRuntime as unknown as InternalEditorRuntime, viewScope);
  if (
    viewScope.root === MAIN_ROOT_KEY &&
    viewScope.lens === undefined &&
    viewScope.lensSession === undefined &&
    viewScope.document === undefined &&
    getProposeOnlyCapability(viewScope.presentation) === undefined
  ) {
    markPrimaryCoordinatorPresentation(viewScope.presentation);
  }

  const viewRead = createEditorReadApi<V, TPlugins>(
    (fn) =>
      viewRuntime.read((state) => fn(state as EditorStateView<V, TPlugins>)),
    {
      readNodeRevision: (id) => {
        if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);
        if (viewScope.lensSession) {
          const snap = projectViewLensSnapshot(viewScope);

          return readStoredElementRevision(
            runtimeEditor,
            id,
            viewScope.root,
            snap.document
          );
        }

        return readEditorStored(runtimeEditor, () =>
          readStoredElementRevision(
            runtimeEditor,
            id,
            viewScope.root,
            viewScope.document
          )
        );
      },
      readRevision: () => {
        if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);
        if (viewScope.lensSession) {
          const snap = projectViewLensSnapshot(viewScope);

          return readStoredDocumentRevision(runtimeEditor, snap.document);
        }

        return readEditorStored(runtimeEditor, () =>
          readStoredDocumentRevision(runtimeEditor, viewScope.document)
        );
      },
      view: {
        isBlocksReadOnly: () => {
          if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);

          return isViewBlocksReadOnly(viewScope);
        },
        isComposing: () => {
          if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);

          return viewFocus(viewScope)?.composing ?? false;
        },
        isFocused: () => {
          if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);

          return viewFocus(viewScope)?.focused ?? false;
        },
        isReadOnly: () => {
          if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);

          return isViewReadOnly(viewScope);
        },
        isViewing: () => {
          if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);

          return isViewViewing(viewScope);
        },
        root: () => {
          if (!viewScope.document) assertNoDocumentViewRead(runtimeEditor);

          return toPublicRoot(viewScope.root);
        },
      },
    }
  );

  const viewSchemaMethods = new Map<string, (...args: unknown[]) => unknown>();

  viewRead.schema = new Proxy(sourceEditor.read.schema, {
    get(target, key, receiver) {
      if (typeof key === 'string' && VIEW_SCHEMA_READ_METHODS.has(key)) {
        let method = viewSchemaMethods.get(key);

        if (!method) {
          method = (...args: unknown[]) =>
            viewRuntime.read((state) =>
              Reflect.apply(
                Reflect.get(state.schema, key, state.schema) as (
                  ...innerArgs: unknown[]
                ) => unknown,
                state.schema,
                args
              )
            );
          viewSchemaMethods.set(key, method);
        }

        return method;
      }

      return Reflect.get(target, key, receiver);
    },
  });

  const viewCan = createEditorCanApi<V, TPlugins>((fn) =>
    viewRuntime.can((transaction) =>
      fn(transaction as EditorCanTransaction<V, TPlugins>)
    )
  );
  const viewUpdate = createEditorUpdateApi<V, TPlugins>(
    (fn, policy, outcome) => {
      assertViewWritable(viewScope);

      return viewRuntime.update(
        fn as (
          transaction: EditorUpdateTransaction<V, any>,
          context: EditorUpdateContext<Editor<V>>
        ) => ReturnType<typeof fn>,
        {
          author: policy.author,
          origin: policy.origin,
          outcome,
          tags: policy.tags,
        }
      );
    },
    {
      caller: () => getDefined(viewEditor),
      hasTxGroup: (groupName) =>
        getPluginRegistry(sourceEditor).txGroups.has(groupName),
      repairValue: () => {
        assertViewWritable(viewScope);
        if (confine) {
          refuseWritePolicy('value.repair');
        }
        if (viewScope.lensSession) {
          throw new EditorLensError(
            'write-denied',
            'A lens view cannot repair the canonical editor document directly.'
          );
        }

        sourceEditor.update.value.repair();
      },
    }
  );
  const anchorApi = createEditorAnchorApi(() => getDefined(viewEditor));
  const createViewAnchor: EditorAnchorApi = (value, anchorOptions) =>
    withDocumentViewRead(getDefined(viewEditor), () =>
      withEditorUpdateRoot(runtimeEditor, viewScope.root, () =>
        withRootRead(runtimeEditor, viewScope, () =>
          anchorApi(value, anchorOptions)
        )
      )
    );
  const createViewKey: EditorKeyApi = (target) =>
    viewRead((state) => state.key(target as never));
  const hasConfinement = isProposeOnlyPresentation(resolvedPresentation);
  const installView: EditorView<V, TPlugins>['install'] = hasConfinement
    ? () => {
        throw new Error('A propose-only view cannot install plugins.');
      }
    : document
      ? () => {
          throw new Error('A document view cannot install plugins.');
        }
      : lensSession
        ? () => {
            throw new EditorLensError(
              'confinement-violation',
              'A lens view cannot install plugins.'
            );
          }
        : (plugin, innerOptions) => {
            assertViewWritable(viewScope);
            const remove = extendEditor(
              getDefined(viewEditor),
              plugin,
              innerOptions
            );

            return (uninstallOptions) => {
              if (isEditorClosingOrDestroyed(runtimeEditor)) return;
              assertViewWritable(viewScope);
              remove(uninstallOptions);
            };
          };
  const destroyView: EditorView<V, TPlugins>['destroy'] = hasConfinement
    ? () => {
        throw new Error('A propose-only view cannot destroy the editor.');
      }
    : document
      ? () => {
          throw new Error('A document view cannot destroy the editor.');
        }
      : lensSession
        ? () => {
            throw new EditorLensError(
              'confinement-violation',
              'A lens view cannot destroy the editor.'
            );
          }
        : sourceEditor.destroy;
  let pluginApis: Pick<Editor<V, TPlugins>, 'api' | 'plugin'> | null = null;

  const view = {
    get api() {
      return pluginApis?.api ?? sourceEditor.api;
    },
    anchor: createViewAnchor,
    can: viewCan,
    get children() {
      return viewRead.children();
    },
    destroy: destroyView,
    id: sourceEditor.id,
    install: installView,
    key: createViewKey,
    plugin: ((descriptor: import('./interfaces/editor').PluginReference) =>
      (
        (pluginApis?.plugin ?? sourceEditor.plugin) as unknown as (
          plugin: import('./interfaces/editor').PluginReference
        ) => Readonly<{ api: unknown }>
      )(descriptor)) as unknown as Editor<V, TPlugins>['plugin'],
    read: viewRead,
    root: toPublicRoot(viewScope.root),
    subscribeCommit: viewRuntime.subscribeCommit,
    update: viewUpdate,
  };

  for (const key of Reflect.ownKeys(sourceEditor)) {
    if (key === EDITOR_RUNTIME_SLOT || Object.hasOwn(view, key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(sourceEditor, key);
    if (descriptor) {
      Object.defineProperty(view, key, descriptor);
    }
  }
  viewEditor = view;
  viewScope.editor = viewEditor;
  if (hasConfinement) registerProposeOnlyEditor(viewEditor);
  if (effectiveLens && lensSession) {
    registerViewLensSession(
      viewEditor,
      viewRuntime,
      effectiveLens,
      lensSession
    );
  }
  setEditorRuntime(
    viewEditor,
    viewRuntime,
    runtimeEditor,
    viewScope.root,
    undefined,
    viewScope
  );
  setViewChildrenSource(viewEditor, runtimeEditor, (fn) =>
    viewRuntime.read(() => withRootRead(runtimeEditor, viewScope, fn))
  );
  inheritPluginRegistry(viewEditor, sourceEditor);
  if (document) {
    registerDocumentView(viewEditor, document);
    registerModeReadOnlyRuntime(viewRuntime, 'document');
  } else if (confine) {
    if (!presentation || !isProposeOnlyPresentation(presentation)) {
      configureAuthoredView(viewEditor, { intent: 'propose' });
    }
  } else {
    if (!presentation && !options.authored && sourceView !== undefined) {
      registerModeReadOnlyRuntime(viewRuntime, 'joined');
    }
    configureAuthoredView(viewEditor, options.authored);
  }
  pluginApis = createEditorViewPluginApis(viewEditor, sourceEditor);
  view.plugin = pluginApis.plugin;
  return Object.freeze(view);
};

/** Create a root-scoped editor view while preserving layered capabilities. */
export const createEditorView: CreateEditorView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options?: EditorViewOptions<TRoot>
): EditorView<V, TPlugins> => createEditorViewRuntime(sourceEditor, options);

/**
 * `createEditorView` that takes `authored` on any editor type. A view made
 * from a view without `authored` or `document` shares that view's mode.
 * @internal
 */
export const createAuthoredEditorView: {
  <const TEditor extends EditorStateViewProvider<() => unknown>>(
    sourceEditor: TEditor,
    options: EditorViewOptions
  ): LayeredEditorView<TEditor>;
  <V extends Value, TPlugins extends readonly unknown[] = readonly []>(
    sourceEditor: Editor<V, TPlugins>,
    options: EditorViewOptions
  ): EditorView<V, TPlugins>;
} = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options: EditorViewOptions<TRoot>
): EditorView<V, TPlugins> => createEditorViewRuntime(sourceEditor, options);

export const projectEditorView: ProjectEditorView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options?: ProjectEditorViewOptions<TRoot>
): EditorView<V, TPlugins> =>
  createEditorViewRuntime(
    sourceEditor,
    options,
    getViewPresentation(sourceEditor)
  );
