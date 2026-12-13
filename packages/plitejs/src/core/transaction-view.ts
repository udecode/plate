import type {
  AnyEditor as Editor,
  EditorCommand,
  EditorCoreUpdateTransaction,
  EditorCorrectionTransaction,
  EditorEffectType,
  EditorStateField,
  EditorUpdateAnnotation,
  EditorUpdateTag,
  EditorUpdateTransaction,
  PluginReference,
  SnapshotInput,
  StateFieldHistoryPolicy,
  StateFieldValueInput,
  Value,
  ValueReplaceOptions,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import { SelectionApi } from '../interfaces/selection';
import { createAnchor } from './anchor';
import {
  bindV4DocumentChange,
  type DocumentChange,
  getInternalDocumentChangeRecords,
  hasV4RecordSteps,
  isUnboundV4DocumentChange,
} from './change/document-change';
import { cloneValue } from './clone';
import {
  getCurrentSelection,
  withEditorUpdateRootChildren,
} from './draft-selection';
import { getEditorRuntime, getEditorRuntimeOwner } from './editor-runtime';
import {
  getNodeSelectionRoot,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isEditorDryRun,
  isInTransaction,
  markTransactionChanged,
  type NodeTargetOptions,
  type ResolvedNodeTargetOptions,
  withEditorUpdateRoot,
} from './owner-store';
import { isPluginCompartment } from './plugin-compartment';
import {
  getPluginRegistry,
  resolvePluginByDescriptor,
} from './plugin-registry';
import { assertPublicLocationRoot, assertPublicRootKey } from './public-root';
import { emitAnyEditorEffect, setStateFieldValue } from './state-field-runtime';
import {
  getEffectTypeRuntime,
  getUpdateAnnotationRuntime,
} from './state-handles';
import {
  getLocationMutationRoot,
  getMutationRoot,
  normalizeNodeMatchOption,
  runAtOptionsTarget,
  runWithMutationRoot,
} from './state-target-routing';
import { getTransactionCoreState } from './state-view';
import { stagePluginCandidate } from './transaction-commit-phases';
import {
  activeProposeOnly,
  assertProposeOnlyStepRoot,
} from './transaction-draft';
import { placeSelection } from './transaction-spec';
import {
  applyDocumentChange,
  assertChangeDoesNotMutateElementId,
} from './transaction-step';
import type {
  NodeMutationTargetOptions,
  ResolvedNodeMutationTargetOptions,
  TxExecContext,
} from './tx-context';
import { createTxEditingApi } from './tx-editing';
import { createTxNodesAndBlocksApi } from './tx-nodes';
import {
  assertActiveTransaction,
  attachTransactionPluginGroups,
  LAZY_UPDATE_GROUP_VIEWS,
} from './tx-plugin-groups';
import {
  createTxRecordsApi,
  createTxRootsApi,
  replaceTransactionValue,
} from './tx-records-roots';
import { applyEditorUpdateTag } from './update-policy';
import { hasActiveLensDraftSession, withLensDraftScope } from './view-commit';
import {
  HISTORY_PROPOSE_ONLY_TAGS,
  PRIVILEGED_PROPOSE_ONLY_TAGS,
  refuseWritePolicy,
} from './view-presentation';
import {
  getViewScope,
  hasViewSelection,
  runRootTransform,
  runWithViewSelection,
} from './view-scope';

export const getUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> => {
  const scope = getViewScope(editor);
  const owner = (scope ? scope.owner : getEditorRuntimeOwner(editor)) as Editor<
    V,
    TPlugins
  >;
  const transactionSnapshot = getTransactionSnapshot(owner);

  if (!transactionSnapshot) {
    throw new Error('editor transaction is no longer active');
  }

  const { token } = transactionSnapshot;
  const specContext = getTransactionSpecContext(owner);

  if (!specContext) {
    throw new Error('Missing editor transaction draft.');
  }

  if (scope) {
    const cached = specContext.viewUpdateViews?.get(editor);

    if (cached?.token === token) {
      return cached.view as unknown as EditorUpdateTransaction<V, TPlugins>;
    }
  } else {
    const existing = specContext.updateView;

    if (existing?.token === token) {
      return existing.view as unknown as EditorUpdateTransaction<V, TPlugins>;
    }
  }

  const state = getTransactionCoreState(editor);
  const assertActive = () => {
    assertActiveTransaction(owner, token);
  };
  const runActive = <T>(fn: () => T): T => {
    assertActive();

    return fn();
  };
  const runRootScoped = <T>(fn: () => T): T => {
    assertActive();

    return scope ? runRootTransform(owner, scope, fn) : fn();
  };
  const runSelectionMutation = <T>(fn: () => T): T | undefined => {
    assertActive();
    if (!scope) {
      return runWithMutationRoot(owner, getMutationRoot(owner), fn);
    }

    return runWithViewSelection(owner, scope, () =>
      runRootTransform(owner, scope, () =>
        runWithMutationRoot(owner, getMutationRoot(owner), fn)
      )
    );
  };
  const runSelectionWrite = <T>(fn: () => T): T | undefined =>
    runSelectionMutation(() => placeSelection(owner, fn));
  const runImplicitSelectionMutation = <T>(
    options: { at?: unknown } | undefined,
    fn: () => T
  ): T | undefined => {
    assertActive();
    if (!scope) return fn();
    if (options?.at !== undefined) {
      return runRootTransform(owner, scope, fn);
    }

    return runWithViewSelection(owner, scope, () =>
      runRootTransform(owner, scope, fn)
    );
  };
  const runTargetMutation = <TOptions extends NodeTargetOptions, TResult>(
    options: TOptions | undefined,
    fn: (options: ResolvedNodeTargetOptions<TOptions> | undefined) => TResult
  ): TResult | undefined => {
    assertActive();
    if (!scope) {
      return runAtOptionsTarget(owner, options, undefined, fn, undefined);
    }
    if (options?.at === undefined && !hasViewSelection(owner, scope)) {
      return undefined;
    }

    return runRootTransform(owner, scope, () =>
      runAtOptionsTarget(owner, options, undefined, fn, undefined)
    );
  };
  const runNodeTargetMutation = <
    TOptions extends NodeMutationTargetOptions,
    TResult,
  >(
    options: TOptions | undefined,
    fn: (
      options: ResolvedNodeMutationTargetOptions<TOptions> | undefined
    ) => TResult
  ): TResult | undefined => {
    if (options?.at === undefined && scope && !hasViewSelection(owner, scope)) {
      assertActive();

      return undefined;
    }

    const currentSelection =
      options?.at === undefined ? getCurrentSelection(owner) : null;
    const nodeSelection = SelectionApi.isNode(options?.at)
      ? options.at
      : SelectionApi.isNode(currentSelection)
        ? currentSelection
        : null;

    if (!nodeSelection) {
      return runTargetMutation(
        options as (TOptions & NodeTargetOptions) | undefined,
        (resolvedOptions) =>
          fn(
            resolvedOptions as
              | ResolvedNodeMutationTargetOptions<TOptions>
              | undefined
          )
      );
    }

    assertActive();
    const exec = () =>
      runWithMutationRoot(
        owner,
        getNodeSelectionRoot(
          owner,
          nodeSelection,
          options?.at === undefined ? 'stored' : 'target'
        ),
        () =>
          fn(
            normalizeNodeMatchOption(owner, {
              ...options,
              at: nodeSelection,
            } as TOptions) as ResolvedNodeMutationTargetOptions<TOptions>
          )
      );

    return scope ? runRootTransform(owner, scope, exec) : exec();
  };
  const runLocationMutation = <T>(location: Location, fn: () => T): T => {
    assertActive();
    const exec = () =>
      runWithMutationRoot(owner, getLocationMutationRoot(owner, location), fn);

    return scope ? runRootTransform(owner, scope, exec) : exec();
  };

  let txRecord!: EditorUpdateTransaction<V, TPlugins>;

  const lens = scope?.lensSession
    ? scope.lensSession.createWriteAdapter<V>(
        scope.root,
        () => {
          assertActive();

          return getUpdateView(owner);
        },
        assertActive,
        <T>(fn: () => T): T => {
          assertActive();
          const runInRoot = () =>
            withEditorUpdateRoot(owner, scope.root, () =>
              withEditorUpdateRootChildren(owner, scope.root, fn)
            );

          if (hasActiveLensDraftSession(owner, scope.lensSession)) {
            return runInRoot();
          }

          return withLensDraftScope(
            owner,
            scope,
            isEditorDryRun(owner),
            runInRoot
          );
        }
      )
    : undefined;

  const ctx: TxExecContext<V> = {
    assertActive,
    editor,
    getTxRecord: () => txRecord,
    lens,
    owner,
    ownerState: scope ? getTransactionCoreState(owner) : state,
    runActive,
    runImplicitSelectionMutation,
    runLocationMutation,
    runNodeTargetMutation,
    runRootScoped,
    runSelectionMutation,
    runSelectionWrite,
    runTargetMutation,
    scope,
    state,
    token,
    transactionSnapshot,
  };

  const { blocks, nodes } = createTxNodesAndBlocksApi(ctx);
  const {
    break: breakApi,
    marks,
    selection,
    slice,
    text,
  } = createTxEditingApi(ctx);

  const { persisted: _persisted, ...transactionState } = state;
  const tx: EditorCoreUpdateTransaction<V> = {
    ...transactionState,
    anchor: (value, options) =>
      runRootScoped(() => {
        assertPublicLocationRoot(value);
        assertPublicRootKey(options?.root);
        const anchor = createAnchor(owner, value, options);

        transactionSnapshot.scopedAnchors.add(anchor);

        return Object.freeze({
          resolve: () => {
            assertActive();

            return anchor.resolve();
          },
        });
      }),
    annotations: Object.freeze({
      get: <TValue>(annotation: EditorUpdateAnnotation<TValue>) =>
        runActive(() => {
          getUpdateAnnotationRuntime(annotation);

          return getTransactionSnapshot(owner)?.annotations.get(annotation.key)
            ?.value as TValue | undefined;
        }),
      set: <TValue>(
        annotation: EditorUpdateAnnotation<TValue>,
        value: TValue
      ) => {
        runActive(() => {
          if (activeProposeOnly(owner)) {
            refuseWritePolicy('annotations.set');
          }

          const snapshot = getTransactionSnapshot(owner);

          if (!snapshot) {
            throw new Error(
              'tx.annotations.set can only run during editor.update'
            );
          }

          const runtime = getUpdateAnnotationRuntime(annotation);
          const previous = snapshot.annotations.get(annotation.key)?.value as
            | TValue
            | undefined;
          snapshot.annotations.set(annotation.key, {
            type: annotation as EditorUpdateAnnotation,
            value:
              previous === undefined
                ? cloneValue(value)
                : cloneValue(runtime.combine(previous, value)),
          });
          markTransactionChanged(owner);
        });
      },
    }),
    blocks,
    break: breakApi,
    changes: Object.freeze({
      apply: (change: DocumentChange) => {
        runActive(() => {
          if (lens) {
            lens.applyChange(change);
            return;
          }
          const snapshot = getTransactionSnapshot(owner);
          const bound =
            snapshot && isUnboundV4DocumentChange(change)
              ? bindV4DocumentChange(change, snapshot.builder.value)
              : change;

          if (activeProposeOnly(owner)) {
            if (
              getInternalDocumentChangeRecords(bound).size > 0 ||
              hasV4RecordSteps(bound) ||
              bound.createRoots.size > 0 ||
              bound.deleteRoots.size > 0
            ) {
              refuseWritePolicy('changes.apply');
            }
            assertProposeOnlyStepRoot(owner, bound);
          }

          assertChangeDoesNotMutateElementId(owner, bound);
          applyDocumentChange(owner, bound, { checkedProposeOnlyRoot: true });
        });
      },
    }),
    effects: Object.freeze({
      all: () => runActive(() => getTransactionSnapshot(owner)?.effects ?? []),
      emit: <TValue>(
        type: EditorEffectType<TValue, StateFieldHistoryPolicy>,
        value: TValue
      ) => {
        if (getEffectTypeRuntime(type).history === 'session') {
          throw new Error(
            `Session effect "${type.key}" records through editor.api.history.record, not in an update.`
          );
        }
        runActive(() => {
          if (activeProposeOnly(owner)) {
            refuseWritePolicy('effects.emit');
          }
          emitAnyEditorEffect(owner, type, value);
        });
      },
    }),
    fragment: state.fragment,
    marks,
    nodes,
    plugins: Object.freeze({
      has: (plugin: PluginReference | string) =>
        runActive(() => {
          const registry = getPluginRegistry(owner);

          return typeof plugin === 'string'
            ? registry.plugins.has(plugin)
            : resolvePluginByDescriptor(owner, registry, plugin) !== undefined;
        }),
      reconfigure: (compartment, input, options) => {
        runActive(() => {
          if (lens) {
            lens.denyPluginsReconfigure();
          }
          if (activeProposeOnly(owner)) {
            refuseWritePolicy('plugins.reconfigure');
          }
          if (!isPluginCompartment(compartment)) {
            throw new Error(
              'Editor plugin reconfiguration requires a compartment created by definePluginCompartment.'
            );
          }
          stagePluginCandidate(
            owner,
            compartment.key,
            compartment.of(input),
            undefined,
            undefined,
            options,
            compartment
          );
        });
      },
    }),
    records: createTxRecordsApi(ctx),
    revision: () => runActive(() => state.revision()),
    roots: createTxRootsApi(ctx),
    selection,
    setField: <TValue>(
      field: EditorStateField<TValue>,
      value: StateFieldValueInput<TValue>
    ) => {
      runActive(() => {
        if (lens) {
          lens.assertSetFieldAllowed();
        }
        if (activeProposeOnly(owner)) {
          refuseWritePolicy('setField');
        }
        setStateFieldValue(owner, field, value);
      });
    },
    slice,
    tags: Object.freeze({
      add: (tag: EditorUpdateTag) => {
        runActive(() => {
          const snapshot = getTransactionSnapshot(owner);

          if (!snapshot) {
            throw new Error('tx.tags.add can only run during editor.update');
          }

          if (activeProposeOnly(owner)) {
            if (PRIVILEGED_PROPOSE_ONLY_TAGS.has(tag)) {
              refuseWritePolicy(`tag "${tag}"`);
            }
            if (HISTORY_PROPOSE_ONLY_TAGS.has(tag)) {
              return;
            }
          }

          applyEditorUpdateTag(snapshot.tags, tag);
        });
      },
      has: (tag: EditorUpdateTag) =>
        runActive(() => getTransactionSnapshot(owner)?.tags.has(tag) ?? false),
    }),
    text,
    unique: Object.freeze({
      holder: (property: string, value: unknown) =>
        runActive(() => state.unique.holder(property, value)),
    }),
    value: Object.freeze(
      Object.assign(() => state.value(), {
        replace: (input: SnapshotInput<V>, options?: ValueReplaceOptions) => {
          replaceTransactionValue(ctx, input, options);
        },
      })
    ),
  };

  txRecord = tx as unknown as EditorUpdateTransaction<V, TPlugins>;
  const txPluginRecord = txRecord as unknown as Record<string, unknown>;

  if (
    specContext.kind === 'update' ||
    specContext.allowTxOnly ||
    specContext.isCommandFrame
  ) {
    txPluginRecord.command = (
      command: EditorCommand<unknown>,
      input?: unknown
    ) =>
      runActive(() =>
        Reflect.apply(
          getEditorRuntime(editor).runCommand,
          getEditorRuntime(editor),
          [command, input]
        )
      );
  }

  const view = attachTransactionPluginGroups(
    editor,
    owner,
    scope,
    specContext,
    txRecord
  );

  if (scope) {
    (specContext.viewUpdateViews ??= new WeakMap()).set(editor, {
      token,
      view,
    });
  } else {
    specContext.updateView = { token, view };
  }

  return view;
};

export const getActiveUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> => {
  const owner = getEditorRuntimeOwner(editor);

  if (!isInTransaction(owner)) {
    throw new Error(
      'The active transaction is only available during editor.update'
    );
  }

  return getUpdateView(editor);
};

export const getActiveEditorTransaction = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> | null => {
  const owner = getEditorRuntimeOwner(editor);

  return isInTransaction(owner) ? getUpdateView(editor) : null;
};

const CORRECTION_VIEW_OF_UPDATE_VIEW = new WeakMap<object, object>();

export const getCorrectionUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorCorrectionTransaction<V, TPlugins> => {
  const tx = getUpdateView(editor);
  const kept = CORRECTION_VIEW_OF_UPDATE_VIEW.get(tx);

  if (kept) return kept as EditorCorrectionTransaction<V, TPlugins>;

  const txRecord = tx as unknown as Record<string, unknown>;
  const view: Record<string, unknown> = {
    anchor: tx.anchor,
    blocks: tx.blocks,
    break: tx.break,
    fragment: tx.fragment,
    marks: tx.marks,
    nodes: tx.nodes,
    schema: tx.schema,
    selection: tx.selection,
    slice: tx.slice,
    tags: tx.tags,
    text: tx.text,
    value: Object.freeze(() => tx.value()),
  };

  const registry = getPluginRegistry(editor);

  for (const groupName of new Set([
    ...registry.stateGroups.keys(),
    ...registry.txGroups.keys(),
  ])) {
    if (groupName in view) continue;
    Object.defineProperty(view, groupName, {
      enumerable: true,
      get: () => txRecord[groupName],
    });
  }
  CORRECTION_VIEW_OF_UPDATE_VIEW.set(tx, Object.freeze(view));
  LAZY_UPDATE_GROUP_VIEWS.add(view);

  return view as EditorCorrectionTransaction<V, TPlugins>;
};
