import { applyAddMark } from '../editor/add-mark';
import { applyDelete } from '../editor/delete-backward';
import { applyDeleteSlice } from '../editor/delete-slice';
import { exitBreak } from '../editor/exit-break';
import { applyInsertBreak } from '../editor/insert-break';
import { applyInsertSoftBreak } from '../editor/insert-soft-break';
import { applyInsertTextCommand } from '../editor/insert-text';
import { applyRemoveMark } from '../editor/remove-mark';
import { applyToggleMark } from '../editor/toggle-mark';
import type {
  AnyEditor as Editor,
  EditorCommand,
  EditorCommitHandler,
  EditorCoreUpdateTransaction,
  EditorCorrectionTransaction,
  EditorDocumentValue,
  EditorEffectType,
  EditorMarks,
  EditorReplaceChildrenOptions,
  EditorSelectionBlockOptions,
  EditorStateField,
  EditorStateMarksApi,
  EditorTransaction,
  EditorTransactionBlocksApi,
  EditorTransactionBreakApi,
  EditorTransactionMarksApi,
  EditorTransactionNodesApi,
  EditorTransactionRecordsApi,
  EditorTransactionSelectionApi,
  EditorTransactionSliceApi,
  EditorTransactionTextApi,
  EditorUpdateAnnotation,
  EditorUpdateContext,
  EditorUpdateTag,
  EditorUpdateTransaction,
  NamedRootKey,
  NodeKey,
  NodeTarget,
  PluginReference,
  RootKey,
  Selection,
  SnapshotInput,
  StateFieldHistoryPolicy,
  StateFieldValueInput,
  Value,
  ValueReplaceOptions,
} from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ElementIn,
  type ElementOrTextIn,
} from '../interfaces/element';
import { type Location, LocationApi } from '../interfaces/location';
import {
  type Descendant,
  NodeApi,
  type NodeEntry,
  type NodeIn,
  type NodeMatch,
  type NodeProps,
  type NodeTypeSelector,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import type {
  RecordSetHandle,
  SchemaPropertyHandle,
} from '../interfaces/schema';
import {
  type GridCellSelection,
  type NodeSelection,
  SelectionApi,
} from '../interfaces/selection';
import type {
  BlockDuplicateOptions,
  NodeDuplicateOptions,
  NodeInsertNodesOptions,
  NodeMoveNodesOptions,
  NodeUnsetNodesOptions,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import {
  insertNodes,
  liftNodes,
  mergeNodes,
  moveNodes,
  NON_SETTABLE_NODE_PROPERTIES,
  removeNodes,
  replaceChildren,
  setNodes,
  splitNodes,
  unsetNodes,
  unwrapNodes,
  wrapNodes,
} from '../transforms-node';
import { replaceChildSplices } from '../transforms-node/replace-children';
import {
  applyMove,
  collapse as collapseSelection,
  deselect,
  select,
  setPoint,
} from '../transforms-selection';
import { deleteText } from '../transforms-text';
import { copyExplicitReplacementMarks } from '../transforms-text/insert-text';
import type { MaximizeMode } from '../types/types';
import { createAnchor } from './anchor';
import {
  bindV4DocumentChange,
  createInternalDocumentChange,
  createRegisterDocumentChange,
  type DocumentChange,
  getInternalDocumentChangeRecords,
  hasV4RecordSteps,
  isUnboundV4DocumentChange,
} from './change/document-change';
import { cloneJson } from './change/json';
import {
  applyRecordPropDelta,
  isEmptyRecordPropDelta,
  touchedRecordDeltaKeys,
} from './change/v4/record-delta';
import { isInternalRecordSet, type V4RecordPropDelta } from './change/v4/types';
import { cloneValue, freezeInDev } from './clone';
import { ContentSlice } from './content-slice';
import { namesContentRoot } from './content-slice-roots';
import {
  readStoredDocumentRevision,
  readStoredElementRevision,
} from './document-revisions';
import {
  editorCommands,
  type RemoveNodesCommand,
  type SetNodesCommand,
} from './editor-commands';
import { projectEditorExportSlice } from './editor-read-execution';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
} from './editor-runtime';
import { getCompiledEditorSchemaFromApi } from './editor-schema';
import {
  getInsertRemainingLength,
  limitNodeInsert,
  limitSliceToLength,
} from './insert-limit';
import { renewCopy, restoreDroppedNames, withRenewalOff } from './landed-names';
import { readLanding } from './landing';
import { normalizeNodeUnsetInput } from './node-property-mutation';
import { hasReadOnlyAncestorOrOwner } from './non-writable';
import {
  assertSynchronousTransactionAuthorResult,
  bumpMutationVersion,
  getActiveDocumentChangeBuilder,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getNodeSelectionRoot,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isInTransaction,
  lowerEditorElementType,
  markTransactionChanged,
  type NodeTargetOptions,
  type NormalizedNodeMatchOptions,
  peekOwnerStore,
  type ResolvedNodeTargetOptions,
  type TransactionSnapshot,
  type TransactionToken,
} from './owner-store';
import { isPluginCompartment } from './plugin-compartment';
import {
  dispatchPluginUpdate,
  PLUGIN_UPDATE_METHOD,
  PLUGIN_UPDATE_ORIGIN,
} from './plugin-dispatch';
import {
  getPluginRegistry,
  type PluginRegistry,
  resolvePluginByDescriptor,
} from './plugin-registry';
import {
  assertPublicLocationRoot,
  assertPublicRootKey,
  MAIN_ROOT_KEY,
  requireMutableRoot,
  toInternalRoot,
  toPublicRoot,
} from './public-root';
import { diffRecordJsonFieldKeys, readRecordOwner } from './record-policy';
import {
  assertNoOverlappingPropDeltaKeys,
  isRecordFieldSuggestWritable,
  materializeRecordForPut,
  resolveRecordSetName,
  validateRecordAgainstSet,
  validateRecordPatchDelta,
} from './record-schema';
import {
  applyRecordOps,
  canonicalRecordJson,
  copyPlainRecordObject,
  getRecordSetVersion,
  getRecordText,
  hasRecord,
  readRecord,
  recordDrop,
  recordPut,
} from './record-store';
import { readRootEntries } from './root-entries';
import { hasSlotCarryHosts, querySlotCarryHosts } from './root-target';
import { normalizeSelectionRoot } from './selection-helpers';
import { assertSelectionSupported } from './selection-protocol';
import { defineSemanticUpdateMethod } from './semantic-update-method';
import { isBoundToSharedRoom } from './shared-room';
import {
  createCheckedSliceSpec,
  createSliceFitTransactionSpec,
  discardReplacedNodeKeys,
  materializeContentSliceRoots,
  prepareCopiedRootContent,
  takenRootNames,
} from './slice-fit';
import { renewContentSlice } from './slice-identities';
import { readSliceLanding } from './slice-landing';
import { emitAnyEditorEffect, setStateFieldValue } from './state-field-runtime';
import {
  getEffectTypeRuntime,
  getUpdateAnnotationRuntime,
} from './state-handles';
import { getTransactionViewRuntimeHost } from './state-hosts';
import {
  buildEditorViewReadGroup,
  createEditorRecordsReadApi,
  getActiveMutationRoot,
  getChildren,
  getEditorDocumentRoots,
  getLocationMutationRoot,
  getMutationRoot,
  getNodeKey,
  getSelectionMarks,
  getSelectionNodeTargetRoot,
  getStateView,
  hasLocationPath,
  inCallerScope,
  normalizeCallerMatch,
  normalizeNodeMatchOption,
  resolveNodeTargetLocation,
  runAtOptionsTarget,
  runInTargetRoot,
  runWithMutationRoot,
} from './state-view';
import {
  activeProposeOnly,
  applyDocumentChange,
  applyDocumentChangeStep,
  applyRecordChange,
  askImplicitTargetOnce,
  asSelectionMotion,
  assertChangeDoesNotMutateElementId,
  assertProposeOnlyStepRoot,
  createRootFitTransactionSpec,
  getCurrentMarks,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getSelectionRoot,
  replaceSnapshot,
  setCurrentMarks,
  setCurrentSelection,
  setTypedMarks,
  stagePluginCandidate,
  syncImplicitTargetToCurrentSelection,
  withEditorRootChildren,
} from './transaction-runner';
import {
  applyTransactionSpec,
  getPendingOrphanedRoots,
  placeSelection,
} from './transaction-spec';
import { copyTxMethodMarkers, isTxOnlyMethod } from './tx-only';
import { applyEditorUpdateTag } from './update-policy';
import { assertEditorJsonValue } from './value-codec';
import {
  HISTORY_PROPOSE_ONLY_TAGS,
  PRIVILEGED_PROPOSE_ONLY_TAGS,
  refuseWritePolicy,
  setStatePresentation,
  type ViewPresentation,
} from './view-presentation';

const assertUpdateMethodTreeProtocolKeys = (
  groupName: string,
  value: unknown,
  path: readonly string[] = [],
  visited = new WeakSet<object>()
) => {
  if (
    (typeof value !== 'object' || value === null) &&
    typeof value !== 'function'
  ) {
    return;
  }
  if (visited.has(value)) return;

  visited.add(value);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') continue;
    if (key === 'then' || key === 'toJSON') {
      throw new TypeError(
        `Editor update group "${groupName}" method "${[...path, key].join(
          '.'
        )}" uses a reserved protocol name.`
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor && 'value' in descriptor) {
      assertUpdateMethodTreeProtocolKeys(
        groupName,
        descriptor.value,
        [...path, key],
        visited
      );
    }
  }
};

const createTransactionPluginSelector = (
  editor: Editor,
  registry: PluginRegistry,
  groups: Record<string, unknown>,
  directPluginGroup: unknown
) => {
  const pluginPortal = (plugin: PluginReference | string) => {
    const name = typeof plugin === 'string' ? plugin : plugin.name;
    const installed =
      typeof plugin === 'string'
        ? registry.plugins.get(plugin)
        : resolvePluginByDescriptor(editor, registry, plugin);

    if (!installed) {
      throw new Error(
        `Editor plugin "${name}" is not installed on this editor.`
      );
    }
    const group =
      installed.name === 'plugin' ? directPluginGroup : groups[installed.name];

    if (group === undefined) {
      throw new Error(
        `Editor plugin "${installed.name}" does not expose transaction methods.`
      );
    }

    return group;
  };

  const pluginSelector =
    (typeof directPluginGroup === 'object' && directPluginGroup !== null) ||
    typeof directPluginGroup === 'function'
      ? new Proxy(pluginPortal, {
          get(target, property, receiver) {
            if (
              property === PLUGIN_UPDATE_METHOD ||
              Reflect.has(directPluginGroup, property)
            ) {
              return Reflect.get(
                directPluginGroup,
                property,
                directPluginGroup
              );
            }

            return Reflect.get(target, property, receiver);
          },
          getOwnPropertyDescriptor(target, property) {
            const descriptor = Reflect.getOwnPropertyDescriptor(
              directPluginGroup,
              property
            );

            return descriptor
              ? { ...descriptor, configurable: true }
              : Reflect.getOwnPropertyDescriptor(target, property);
          },
        })
      : pluginPortal;

  copyTxMethodMarkers(directPluginGroup, pluginSelector);
  return pluginSelector;
};

const shouldStripTxOnly = (
  scope:
    | Readonly<{ allowTxOnly?: boolean; kind: 'spec' | 'update' }>
    | null
    | undefined
): boolean => scope?.kind === 'spec' && !scope.allowTxOnly;

export const createEditorViewTransactionState = <T extends object>(
  editor: Editor,
  core: T,
  presentation: ViewPresentation,
  projectContext: (
    context: EditorUpdateContext<Editor>
  ) => EditorUpdateContext<Editor>
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = getTransactionSpecContext(owner);
  if (!scope) {
    throw new Error('An editor view transaction requires an active draft.');
  }
  const state = { ...core } as Record<string, unknown>;
  setStatePresentation(state, presentation);
  const registry = getPluginRegistry(editor);
  if (!registry.stateGroups.has('plugin') && !registry.txGroups.has('plugin')) {
    delete state.plugin;
  }
  const assertActive = () =>
    assertActiveTransaction(owner, scope.snapshot.token);
  let cachedContext: EditorUpdateContext<Editor> | undefined;
  const resolveContext = () =>
    (cachedContext ??= projectContext(getUpdateContext(owner)));
  const txState = state as EditorUpdateTransaction;

  const buildReadOnlyGroup = (name: string) => {
    const registration = registry.stateGroups.get(name);
    if (!registration) return undefined;

    return guardTransactionValue(
      buildEditorViewReadGroup(
        state,
        editor,
        presentation,
        name,
        registration.factory
      ),
      assertActive,
      new WeakMap()
    );
  };

  for (const [name] of registry.stateGroups) {
    if (registry.txGroups.has(name)) continue;

    if (name === 'plugin') {
      state.plugin = buildReadOnlyGroup(name);
    } else {
      defineLazyUpdateGroup(state, name, () => buildReadOnlyGroup(name));
    }
  }

  for (const [name, registration] of registry.txGroups) {
    const build = () => {
      assertActive();
      const readRegistration = registry.stateGroups.get(name);
      const read = readRegistration
        ? buildEditorViewReadGroup(
            state,
            editor,
            presentation,
            name,
            readRegistration.factory
          )
        : undefined;
      const update = registration.factory(txState, editor, resolveContext());
      assertUpdateMethodTreeProtocolKeys(name, update);
      const { group, origin } = mergeTransactionGroup(read, update);

      return guardTransactionValue(
        group,
        assertActive,
        new WeakMap(),
        origin,
        {
          editor,
          transaction: txState,
          group: name,
          path: [],
        },
        shouldStripTxOnly(scope)
      );
    };

    if (name === 'plugin') {
      state.plugin = build();
    } else {
      defineLazyUpdateGroup(state, name, build);
    }
  }

  state.plugin = createTransactionPluginSelector(
    editor,
    registry,
    state,
    state.plugin
  );
  const frozen = Object.freeze(state) as T;
  LAZY_UPDATE_GROUP_VIEWS.add(frozen);
  UPDATE_VIEW_BINDINGS.set(frozen, {
    editor,
    snapshot: scope.snapshot,
    token: scope.snapshot.token,
  });
  return frozen;
};

export const getUpdateContext = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateContext<Editor<V, TPlugins>> => {
  const transactionSnapshot = getTransactionSnapshot(editor);
  const transactionRoot = getCurrentChildrenRoot(editor);

  return Object.freeze({
    afterCommit(handler) {
      const snapshot = getTransactionSnapshot(editor);

      if (!snapshot || snapshot !== transactionSnapshot) {
        throw new Error(
          'afterCommit can only be registered during editor.update'
        );
      }

      snapshot.afterCommitHandlers.push({
        handler: handler as EditorCommitHandler<Editor>,
        kind: 'commit',
        root: transactionRoot,
      });
    },
  });
};

const assertActiveTransaction = (editor: Editor, token: TransactionToken) => {
  if (peekOwnerStore(editor)?.draft.preparingCommit) {
    throw new Error('Cannot write through a finalized editor transaction.');
  }
  if (
    !token.active ||
    getTransactionSnapshot(editor)?.token !== token ||
    !isInTransaction(editor)
  ) {
    throw new Error('editor transaction is no longer active');
  }
};

const copyOwnDescriptors = (
  source: object,
  target: Record<PropertyKey, unknown>
) => {
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);

    if (descriptor) {
      Object.defineProperty(target, key, descriptor);
    }
  }

  return target;
};

const FUNCTION_INTRINSIC_KEYS = new Set<PropertyKey>([
  'arguments',
  'caller',
  'length',
  'name',
  'prototype',
]);

const mergeTransactionGroup = (read: unknown, update: unknown) => {
  if (
    (typeof read !== 'object' && typeof read !== 'function') ||
    read === null ||
    typeof update !== 'object' ||
    update === null
  ) {
    return { group: update, origin: update };
  }

  const origin = copyOwnDescriptors(update, Object.create(null));
  const readIsCallable = typeof read === 'function';
  const group = readIsCallable
    ? (((...args: unknown[]) =>
        Reflect.apply(
          read as (...args: unknown[]) => unknown,
          undefined,
          args
        )) as unknown as Record<PropertyKey, unknown>)
    : (Object.create(null) as Record<PropertyKey, unknown>);

  for (const key of Reflect.ownKeys(read)) {
    if (readIsCallable && FUNCTION_INTRINSIC_KEYS.has(key)) continue;
    if (Object.hasOwn(origin, key)) continue;

    const descriptor = Object.getOwnPropertyDescriptor(read, key);

    if (descriptor) {
      Object.defineProperty(group, key, descriptor);
    }
  }
  copyOwnDescriptors(origin, group);

  return { group, origin };
};

const LAZY_UPDATE_GROUP_VIEWS = new WeakSet<object>();

/** @internal */
export const hasLazyUpdateGroups = (view: object) =>
  LAZY_UPDATE_GROUP_VIEWS.has(view);

const defineLazyUpdateGroup = (
  record: Record<string, unknown>,
  name: string,
  build: (read: unknown) => unknown,
  getCurrentToken?: () => TransactionToken | null
) => {
  const read = record[name];
  let group: unknown;
  let builtToken: TransactionToken | null | undefined;
  let state: 'building' | 'built' | 'unbuilt' = 'unbuilt';

  Object.defineProperty(record, name, {
    enumerable: true,
    get: () => {
      const currentToken = getCurrentToken?.();

      if (
        state === 'built' &&
        (getCurrentToken === undefined || builtToken === currentToken)
      ) {
        return group;
      }
      if (state === 'building') return read;
      state = 'building';
      try {
        group = build(read);
        builtToken = currentToken;
        state = 'built';
      } catch (error) {
        state = 'unbuilt';
        throw error;
      }

      return group;
    },
  });
};

const readOwnDescriptorValue = (
  target: object,
  property: PropertyKey
): Readonly<{ descriptor: PropertyDescriptor; value: unknown }> | null => {
  const descriptor = Object.getOwnPropertyDescriptor(target, property);

  if (!descriptor) return null;
  if ('value' in descriptor) return { descriptor, value: descriptor.value };
  if (descriptor.get) {
    return {
      descriptor,
      value: Reflect.get(target, property, target),
    };
  }

  return null;
};

const isPlainObject = (
  value: unknown
): value is Record<PropertyKey, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const guardTransactionValue = (
  value: unknown,
  assertActive: () => void,
  cache: WeakMap<object, Map<unknown, object>>,
  updateValue?: unknown,
  dispatch?: {
    editor: Editor;
    transaction: object & { view: { root: () => string | undefined } };
    group: string;
    path: readonly PropertyKey[];
    transactionOnly?: boolean;
  },
  specSafe = false
): unknown => {
  if (
    (typeof value !== 'object' || value === null) &&
    typeof value !== 'function'
  ) {
    return value;
  }

  if (specSafe && isTxOnlyMethod(value)) {
    return Object.freeze({});
  }

  const objectValue = value;
  const filterTxOnly =
    specSafe &&
    (typeof objectValue === 'function' || isPlainObject(objectValue));
  const pathBound = dispatch !== undefined && updateValue !== undefined;
  const existing = pathBound
    ? undefined
    : cache.get(objectValue)?.get(updateValue);

  if (existing) {
    return existing;
  }

  const members = new Map<PropertyKey, readonly [unknown, unknown]>();
  const guardMember = (property: PropertyKey, member: unknown) => {
    const known = members.get(property);
    if (known && known[0] === member) return known[1];
    let updateMember: unknown;

    if (updateValue === objectValue) {
      updateMember = member;
    } else if (
      updateValue !== null &&
      (typeof updateValue === 'object' || typeof updateValue === 'function')
    ) {
      const objectDescriptor = Object.getOwnPropertyDescriptor(
        objectValue,
        property
      );
      const updateDescriptor = Object.getOwnPropertyDescriptor(
        updateValue,
        property
      );

      if (
        objectDescriptor?.get !== undefined &&
        updateDescriptor?.get === objectDescriptor.get
      ) {
        updateMember = member;
      } else {
        updateMember = readOwnDescriptorValue(updateValue, property)?.value;
      }
    }

    const guardedMember = guardTransactionValue(
      member,
      assertActive,
      cache,
      updateMember,
      dispatch && {
        ...dispatch,
        path: [...dispatch.path, property],
        transactionOnly:
          dispatch.transactionOnly || isTxOnlyMethod(objectValue),
      },
      specSafe
    );
    members.set(property, [member, guardedMember]);
    return guardedMember;
  };
  const proxyTarget =
    typeof objectValue === 'function' ? () => {} : Object.create(null);
  const guarded = new Proxy(proxyTarget, {
    apply(_target, thisArg, args) {
      assertActive();

      const method = objectValue as (...args: unknown[]) => unknown;
      const result =
        typeof updateValue === 'function' && dispatch
          ? dispatchPluginUpdate(
              dispatch.editor,
              dispatch.transaction,
              dispatch.group,
              dispatch.path,
              method,
              thisArg,
              args,
              dispatch.transactionOnly
            )
          : Reflect.apply(method, thisArg, args);

      if (typeof updateValue === 'function') {
        assertSynchronousTransactionAuthorResult(result);
      }

      return result;
    },
    get(_target, property) {
      if (
        property === PLUGIN_UPDATE_METHOD &&
        typeof updateValue === 'function'
      ) {
        return objectValue;
      }
      if (property === PLUGIN_UPDATE_ORIGIN) {
        return typeof updateValue === 'function';
      }

      const own = readOwnDescriptorValue(objectValue, property);

      if (!own) return undefined;
      if (filterTxOnly && isTxOnlyMethod(own.value)) return undefined;

      return guardMember(property, own.value);
    },
    getOwnPropertyDescriptor(target, property) {
      const targetDescriptor = Object.getOwnPropertyDescriptor(
        target,
        property
      );

      if (targetDescriptor && !targetDescriptor.configurable) {
        return targetDescriptor;
      }
      const own = readOwnDescriptorValue(objectValue, property);

      if (!own) return undefined;
      if (filterTxOnly && isTxOnlyMethod(own.value)) return undefined;

      return {
        configurable: true,
        enumerable: own.descriptor.enumerable,
        value: guardMember(property, own.value),
        writable: false,
      };
    },
    has(_target, property) {
      if (!Object.hasOwn(objectValue, property)) return false;
      if (!filterTxOnly) return true;
      const own = readOwnDescriptorValue(objectValue, property);

      return own !== null && !isTxOnlyMethod(own.value);
    },
  });

  if (!pathBound) {
    let variants = cache.get(objectValue);

    if (!variants) {
      variants = new Map();
      cache.set(objectValue, variants);
    }
    variants.set(updateValue, guarded);
  }
  copyTxMethodMarkers(objectValue, guarded);

  return guarded;
};

const assertReusableTransactionActive = (editor: Editor) => {
  const store = peekOwnerStore(editor);

  if (store?.draft.preparingCommit) {
    throw new Error('Cannot write through a finalized editor transaction.');
  }
  const currentContext = store?.draft.specContexts.at(-1);

  if (
    !currentContext ||
    !currentContext.snapshot.token.active ||
    currentContext.depth <= 0
  ) {
    throw new Error('editor transaction is no longer active');
  }
};

const resolveImplicitTransactionTarget = (editor: Editor): Selection => {
  const snapshot = getTransactionSnapshot(editor);

  if (snapshot?.implicitTargetResolved) {
    return cloneValue(snapshot.implicitTarget);
  }

  const moved = askImplicitTargetOnce(editor);

  if (moved) setCurrentSelection(editor, cloneValue(moved.target));

  const target = getCurrentSelection(editor);

  if (snapshot) {
    snapshot.implicitTarget = cloneValue(target);
    snapshot.implicitTargetResolved = true;
  }

  return target;
};

type CachedUpdateViewEntry = {
  binding: {
    editor: Editor;
    snapshot: TransactionSnapshot;
    token: TransactionToken;
  };
  registry: ReturnType<typeof getPluginRegistry>;
  state: unknown;
  view: object;
};

const CACHED_UPDATE_VIEWS = new WeakMap<Editor, CachedUpdateViewEntry>();
const CACHED_TRANSACTION_VIEWS = new WeakMap<Editor, EditorTransaction>();

export const getUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> => {
  const transactionSnapshot = getTransactionSnapshot(editor);

  if (!transactionSnapshot) {
    throw new Error('editor transaction is no longer active');
  }

  const { token } = transactionSnapshot;
  const specContext = getTransactionSpecContext(editor);
  const existing = specContext?.updateView;

  if (existing?.token === token) {
    return existing.view as unknown as EditorUpdateTransaction<V, TPlugins>;
  }

  const state = getStateView(editor);
  const pluginRegistry = getPluginRegistry(editor as Editor);
  const ownerStore = peekOwnerStore(editor);
  const isOwnerEditor = ownerStore?.owner === (editor as Editor);
  const reusable =
    specContext?.kind === 'update' &&
    (ownerStore?.dryRunDepth ?? 0) === 0 &&
    !shouldStripTxOnly(specContext) &&
    !pluginRegistry.txGroups.has('plugin');

  if (reusable) {
    const cached = isOwnerEditor
      ? (ownerStore?.cachedUpdateView as CachedUpdateViewEntry | undefined)
      : CACHED_UPDATE_VIEWS.get(editor as Editor);

    if (
      cached &&
      cached.registry === pluginRegistry &&
      cached.state === state
    ) {
      cached.binding.snapshot = transactionSnapshot;
      cached.binding.token = token;
      specContext.updateView = { token, view: cached.view };

      return cached.view as unknown as EditorUpdateTransaction<V, TPlugins>;
    }
  }

  const assertActive = reusable
    ? () => assertReusableTransactionActive(editor as Editor)
    : () => assertActiveTransaction(editor, token);
  const runActive = <T>(fn: () => T): T => {
    assertActive();

    return fn();
  };
  const runMutation = <T>(
    options: { at?: Location } | undefined,
    fn: () => T
  ) => {
    assertActive();

    return runWithMutationRoot(editor, getMutationRoot(editor, options), fn);
  };
  const runTargetMutation = <TOptions extends NodeTargetOptions, TResult>(
    options: TOptions | undefined,
    fn: (options: ResolvedNodeTargetOptions<TOptions> | undefined) => TResult
  ): TResult | undefined => {
    assertActive();

    return runAtOptionsTarget(editor, options, undefined, fn, undefined);
  };
  type NodeMutationTargetOptions = {
    at?: NodeSelection | NodeTarget;
  };
  type ResolvedNodeMutationTargetOptions<
    TOptions extends NodeMutationTargetOptions,
  > = Omit<NormalizedNodeMatchOptions<TOptions>, 'at'> & {
    at?: Location | NodeSelection;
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
    const currentSelection =
      options?.at === undefined ? getCurrentSelection(editor) : null;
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

    return runWithMutationRoot(
      editor,
      getNodeSelectionRoot(
        editor,
        nodeSelection,
        options?.at === undefined ? 'stored' : 'target'
      ),
      () =>
        fn(
          normalizeNodeMatchOption(editor, {
            ...options,
            at: nodeSelection,
          } as TOptions) as ResolvedNodeMutationTargetOptions<TOptions>
        )
    );
  };
  const runSelectionMutation = <T>(fn: () => T) => {
    assertActive();

    return runWithMutationRoot(editor, getMutationRoot(editor), fn);
  };
  const runSelectionWrite = <T>(fn: () => T) =>
    runSelectionMutation(() => placeSelection(editor, fn));
  const runLocationMutation = <T>(location: Location, fn: () => T) => {
    assertActive();

    return runWithMutationRoot(
      editor,
      getLocationMutationRoot(editor, location),
      fn
    );
  };
  const writeBlockProps = (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    unset: readonly string[],
    voids?: boolean
  ) => {
    if (unset.length > 0) unsetNodes(editor, unset, { at: path, voids });
    setNodes(editor, props as Partial<NodeProps<NodeIn<V>>>, {
      at: path,
      voids,
    });
  };
  const canApplyBlockProps = (
    path: Path,
    root: string,
    props: Readonly<Record<string, unknown>>,
    unset: readonly string[] = []
  ) => {
    const entry = state.nodes.get(path);

    if (!entry || !ElementApi.isElement(entry[0])) return false;

    const candidate: Record<string, unknown> = { ...entry[0] };

    for (const key of unset) {
      if (!NON_SETTABLE_NODE_PROPERTIES.has(key)) delete candidate[key];
    }
    for (const [key, value] of Object.entries(props)) {
      if (NON_SETTABLE_NODE_PROPERTIES.has(key)) continue;
      if (value == null) delete candidate[key];
      else candidate[key] = value;
    }

    const parent = state.nodes.parent(path)?.[0];

    return getEditorSchema(editor).canContainAt(
      ElementApi.isElement(parent) ? parent : null,
      candidate as Element,
      path.at(-1) ?? 0,
      root
    );
  };
  const applyBlockPatches = (
    patches: ReadonlyArray<{
      path: Path;
      props: Readonly<Record<string, unknown>>;
      unset: readonly string[];
    }>,
    root: string,
    voids?: boolean
  ) => {
    if (
      !patches.every(({ path, props, unset }) =>
        canApplyBlockProps(path, root, props, unset)
      )
    ) {
      return false;
    }
    for (const { path, props, unset } of patches) {
      writeBlockProps(path, props, unset, voids);
    }
    return true;
  };
  /**
   * Each block's patch that converts it to its slot's default, or `null` when
   * any block has no default it can become. `keys` other than `type` and
   * `children` are dropped before the type change keeps properties, so the
   * default supplies them, and unset when the default does not.
   */
  const prepareBlockResets = (
    paths: readonly Path[],
    root: string,
    keys: readonly string[]
  ) => {
    const schema = getEditorSchema(editor);
    const patches = paths.map((path) => {
      const entry = state.nodes.get(path);

      if (!entry || !ElementApi.isElement(entry[0])) return null;
      const element = {
        ...Object.fromEntries(
          Object.entries(entry[0]).filter(([key]) => !keys.includes(key))
        ),
        children: entry[0].children,
        type: entry[0].type,
      };
      const props = schema.elementPropertiesForResetAt(element, path, root);

      return (
        props && {
          path,
          props,
          unset: keys.filter(
            (key) => key !== 'type' && !Object.hasOwn(props, key)
          ),
        }
      );
    });

    return patches.every(
      (patch): patch is NonNullable<typeof patch> => patch !== null
    )
      ? patches
      : null;
  };
  const exitBlock: EditorTransactionBreakApi['exit'] = (options) =>
    runSelectionMutation(() => exitBreak(editor, options));
  const resetBlocks: EditorTransactionBlocksApi<V>['reset'] = (options) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
      const keys =
        options?.unset === undefined
          ? []
          : [
              normalizeNodeUnsetInput(
                options.unset,
                (property) => state.schema.property(property)?.key
              ),
            ].flat();
      const blockPaths = state.nodes
        .blocks(resolvedOptions)
        .map(([, path]) => path);

      if (
        blockPaths.length === 0 ||
        blockPaths.some((path) =>
          hasReadOnlyAncestorOrOwner(editor, path, root)
        )
      ) {
        return false;
      }

      const patches = prepareBlockResets(blockPaths, root, keys);

      return !!patches && applyBlockPatches(patches, root);
    }) ?? false;
  const toggleBlock = defineSemanticUpdateMethod<
    EditorTransactionBlocksApi<V>['toggle']
  >(
    (props, { at: explicitAt, voids, wrap } = {}) => {
      assertActive();
      const rawAt = explicitAt ?? getCurrentSelection(editor) ?? undefined;
      if (!rawAt) return false;
      const at = SelectionApi.isRecord(rawAt)
        ? undefined
        : SelectionApi.isMultiRange(rawAt)
          ? rawAt.ranges[rawAt.primaryIndex]
          : SelectionApi.isGrid(rawAt)
            ? (() => {
                const grid = state.selection.grid(rawAt);

                return grid
                  ? SelectionApi.nodes(grid.cellPaths, {
                      anchorPath: grid.anchorCellPath,
                      focusPath: grid.focusCellPath,
                      mode: 'block',
                      ...(grid.root === undefined ? {} : { root: grid.root }),
                    })
                  : undefined;
              })()
            : rawAt;
      if (!at) return false;
      return runInTargetRoot(
        editor,
        at,
        (selection) =>
          getNodeSelectionRoot(
            editor,
            selection,
            explicitAt === undefined ? 'stored' : 'target'
          ),
        (routedTarget, targetRoot) => {
          const root = targetRoot ?? MAIN_ROOT_KEY;
          const selectedBlockPaths = state.nodes
            .blocks({ at: routedTarget, voids })
            .map(([, path]) => path);

          if (
            selectedBlockPaths.length === 0 ||
            selectedBlockPaths.some((path) =>
              hasReadOnlyAncestorOrOwner(editor, path, root)
            )
          ) {
            return false;
          }

          const propsMatch = (node: PliteNode) =>
            NodeApi.isElement(node) && ElementApi.matches(node, props);
          const isActive = wrap
            ? selectedBlockPaths.some((path) =>
                state.nodes.some({ at: path, match: propsMatch, voids })
              )
            : selectedBlockPaths.some((path) => {
                const entry = state.nodes.get(path);

                return !!entry && propsMatch(entry[0]);
              });

          if (!wrap) {
            const before =
              getActiveDocumentChangeBuilder(editor).changeRevision;
            const patches = isActive
              ? prepareBlockResets(selectedBlockPaths, root, Object.keys(props))
              : selectedBlockPaths.map((path) => ({
                  path,
                  props,
                  unset: [],
                }));
            const applied =
              !!patches && applyBlockPatches(patches, root, voids);

            return (
              applied &&
              getActiveDocumentChangeBuilder(editor).changeRevision !== before
            );
          }

          const before = getActiveDocumentChangeBuilder(editor).changeRevision;

          if (isActive) {
            for (const path of selectedBlockPaths.toReversed()) {
              if (state.nodes.some({ at: path, match: propsMatch, voids })) {
                unwrapNodes(editor, { at: path, match: propsMatch, voids });
              }
            }

            return (
              getActiveDocumentChangeBuilder(editor).changeRevision !== before
            );
          }

          const runs: Array<[Path, ...Path[]]> = [];

          for (const path of selectedBlockPaths.toSorted(PathApi.compare)) {
            const run = runs.at(-1);
            const last = run?.at(-1);

            if (run && last && PathApi.equals(PathApi.next(last), path)) {
              run.push(path);
            } else {
              runs.push([path]);
            }
          }

          const schema = getEditorSchema(editor);
          const allowed = runs.every((run) => {
            const children = run.map((path) => state.nodes.get(path)?.[0]);

            if (!children.every((node) => ElementApi.isElement(node))) {
              return false;
            }

            const [first] = run;
            const parent = state.nodes.parent(first)?.[0];

            return schema.canWrapChildren(
              ElementApi.isElement(parent) ? parent : null,
              { ...props, children },
              first.at(-1) ?? 0,
              root
            );
          });

          if (!allowed) return false;

          for (const run of runs.toReversed()) {
            wrapNodes(editor, { ...props, children: [] } as ElementIn<V>, {
              at: PathApi.parent(run[0]),
              match: (_node, path) =>
                run.some((member) => PathApi.equals(member, path)),
              voids,
            });
          }

          return (
            getActiveDocumentChangeBuilder(editor).changeRevision !== before
          );
        },
        false
      );
    },
    (command, [props, options]) =>
      command(editorCommands.toggleBlock, { options, props })
  );
  let txRecord!: EditorUpdateTransaction<V, TPlugins>;
  const duplicateNodes = (
    entries: ReadonlyArray<NodeEntry<ElementOrTextIn<V>>>,
    options: NodeDuplicateOptions = {},
    redirectLanding = false
  ) => {
    if (entries.length === 0) return;

    const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
    const lastEntry = getDefined(entries.at(-1));
    let insertPath = PathApi.next(lastEntry[1]);
    const lastKey =
      redirectLanding && NodeApi.isElement(lastEntry[0])
        ? state.key(lastEntry[1])
        : null;

    if (lastKey) {
      const defaultEdge = { edge: 'after' as const, key: lastKey };
      const placement = getTransactionSpecContext(editor)?.placement;
      const landingRoot = root === MAIN_ROOT_KEY ? undefined : root;
      const editorPresentation =
        getTransactionViewRuntimeHost().getViewPresentation(editor);
      const activePresentation =
        placement && placement !== 'base' ? placement : editorPresentation;
      const resolvedEdge = readLanding(
        editor,
        {
          edge: 'after',
          from: editor,
          intent: 'copy',
          payload: {
            kind: 'nodes',
            nodes: entries.map(([node]) => node),
            parentKeys: entries.map(([, path]) =>
              path.length > 1 ? state.key(PathApi.parent(path)) : null
            ),
          },
          relation: 'document',
          target: lastEntry as NodeEntry<Element>,
        },
        defaultEdge,
        landingRoot === editor.read.view.root() &&
          activePresentation === editorPresentation
          ? editor
          : () =>
              getTransactionViewRuntimeHost().createEditorViewRuntime(
                editor,
                landingRoot === undefined ? {} : { root: landingRoot },
                activePresentation
              )
      );
      const landedTarget =
        resolvedEdge.key !== lastKey || resolvedEdge.edge !== 'after'
          ? state.nodes.get(resolvedEdge.key)
          : undefined;

      if (landedTarget) {
        insertPath =
          resolvedEdge.edge === 'before'
            ? landedTarget[1]
            : PathApi.next(landedTarget[1]);
      }
    }
    if (hasReadOnlyAncestorOrOwner(editor, PathApi.parent(insertPath), root)) {
      return;
    }

    const roots: Record<string, readonly Descendant[]> = {};
    const visited = new Set<string>();
    const document = getActiveDocumentChangeBuilder(editor)
      .value as EditorDocumentValue;
    const collect = (nodes: readonly Descendant[]) => {
      for (const node of nodes) {
        if (!NodeApi.isElement(node)) continue;

        for (const { root: ownedRoot } of getEditorSchema(
          editor
        ).getElementOwnedRoots(node)) {
          if (visited.has(ownedRoot)) continue;
          const children = readNamedRootChildren(document.roots, ownedRoot);

          if (!children) continue;
          visited.add(ownedRoot);
          roots[ownedRoot] = children;
          collect(children);
        }
        collect(node.children);
      }
    };
    const schema = getEditorSchema(editor);
    const source = entries.map(([node, path]) =>
      schema.carryNodeAt(node, path, root)
    );

    collect(source);
    for (const [name, children] of Object.entries(roots)) {
      roots[name] = schema.carryChildren(children, name);
    }
    const scope = root === MAIN_ROOT_KEY ? {} : { root };
    const exported = projectEditorExportSlice(
      editor,
      ContentSlice.fromJSON({
        content: source,
        openEnd: 0,
        openStart: 0,
        ...(Object.keys(roots).length > 0 ? { roots } : {}),
      }),
      {
        at: SelectionApi.nodes(
          entries.map(([, path]) => path) as [Path, ...Path[]],
          { mode: 'block', ...scope }
        ),
      }
    );
    const renewed = renewCopy(editor, exported);
    const copy = renewed?.slice ?? exported;
    const limited = limitSliceToLength(
      copy,
      getInsertRemainingLength(getStateView(editor), { at: insertPath })
    );

    if (limited.content.length === 0) return;
    const landed = readSliceLanding(editor, {
      intent: 'copy',
      slice: limited,
      source: copy,
      target: { kind: 'beside', ...scope },
    });
    const { slice } = renewContentSlice(
      editor,
      ContentSlice.fromJSON<V>(landed.slice),
      root
    );

    const parentPath = PathApi.parent(insertPath);
    const insertIndex = getDefined(insertPath.at(-1));
    const content = slice.content.map((node, offset) => {
      const at = parentPath.concat(insertIndex + offset);

      return NodeApi.isElement(node)
        ? schema.placeElementAt(node, { at, root })
        : node;
    });

    if (!content.every((node) => node !== null)) return;

    const insertOptions = { ...options, at: insertPath };

    if (!renewed && !slice.roots && !namesContentRoot(editor, slice.content)) {
      txRecord.nodes.insert(
        content as Array<ElementOrTextIn<V>>,
        insertOptions
      );
      return;
    }
    const spec = createCheckedSliceSpec(
      editor,
      (transaction) => {
        transaction.nodes.insert(
          content as Array<ElementOrTextIn<V>>,
          insertOptions
        );
        materializeContentSliceRoots(editor, slice);

        return true;
      },
      () => {
        if (renewed) restoreDroppedNames(editor, renewed);
      }
    );

    if (spec) applyTransactionSpec(editor, spec);
  };
  const duplicateBlocks = ((
    inputOptions: BlockDuplicateOptions & {
      at?: NodeSelection | NodeTarget;
    } = {}
  ) => {
    const {
      at: explicitAt,
      hanging,
      match,
      mode,
      select: innerSelect,
      type,
      voids,
    } = inputOptions;
    assertActive();
    const rawAt = explicitAt ?? getCurrentSelection(editor) ?? undefined;

    if (!rawAt) return;
    const at = SelectionApi.isRecord(rawAt)
      ? undefined
      : SelectionApi.isMultiRange(rawAt)
        ? rawAt.ranges[rawAt.primaryIndex]
        : SelectionApi.isGrid(rawAt)
          ? (() => {
              const grid = state.selection.grid(rawAt);

              return grid
                ? SelectionApi.nodes(grid.cellPaths, {
                    anchorPath: grid.anchorCellPath,
                    focusPath: grid.focusCellPath,
                    mode: 'block',
                    ...(grid.root === undefined ? {} : { root: grid.root }),
                  })
                : undefined;
            })()
          : rawAt;

    if (!at) return;
    runInTargetRoot(
      editor,
      at,
      (selection) =>
        getNodeSelectionRoot(
          editor,
          selection,
          explicitAt === undefined ? 'stored' : 'target'
        ),
      (routedTarget) => {
        const nodeSelection = SelectionApi.isNode(routedTarget)
          ? routedTarget
          : null;
        const targetAt = nodeSelection ? null : (routedTarget as Location);
        const blockMatch = normalizeCallerMatch(editor, type, match);

        const matchesBlock = (node: PliteNode, path: Path) =>
          NodeApi.isElement(node) &&
          state.schema.isBlock(node) &&
          (!blockMatch || blockMatch(node, path));
        const entries = nodeSelection
          ? nodeSelection.paths.reduce<Array<NodeEntry<Element>>>(
              (all, path) => {
                const exact = state.nodes.get(path);
                const block =
                  exact &&
                  NodeApi.isElement(exact[0]) &&
                  state.schema.isBlock(exact[0])
                    ? (exact as NodeEntry<Element>)
                    : state.nodes.block({ at: path });

                if (
                  block &&
                  matchesBlock(block[0], block[1]) &&
                  !all.some(([, candidate]) =>
                    PathApi.equals(candidate, block[1])
                  )
                ) {
                  all.push(block);
                }

                return all;
              },
              []
            )
          : targetAt
            ? LocationApi.isRange(targetAt)
              ? state.nodes.blocks({ at: targetAt, match, mode, type, voids })
              : (() => {
                  const entry = state.nodes.block({ at: targetAt });

                  return entry && matchesBlock(entry[0], entry[1])
                    ? [entry]
                    : [];
                })()
            : [];

        duplicateNodes(
          entries as ReadonlyArray<NodeEntry<ElementOrTextIn<V>>>,
          {
            hanging,
            select: innerSelect,
            voids,
          },
          explicitAt === undefined
        );
      },
      undefined
    );
  }) as EditorTransactionBlocksApi<V>['duplicate'];
  const insertBlocks: EditorTransactionBlocksApi<V>['insert'] = (
    nodes,
    { after, at, before, replaceEmpty, ...options } = {}
  ) => {
    if (
      [after, at, before].filter((target) => target !== undefined).length > 1
    ) {
      throw new TypeError(
        'tx.blocks.insert takes one of after, before and at.'
      );
    }
    if (
      replaceEmpty !== undefined &&
      (at !== undefined || before !== undefined)
    ) {
      throw new TypeError(
        'tx.blocks.insert: replaceEmpty applies only to an after landing.'
      );
    }
    if (Array.isArray(nodes) && nodes.length === 0) return undefined;

    const landAt = (slot: Path, replacedEmpty?: NodeEntry<Element>) => {
      const index = slot.at(-1);
      const parentPath = PathApi.parent(slot);
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;

      if (hasReadOnlyAncestorOrOwner(editor, parentPath, root)) {
        return undefined;
      }
      const childCount = () => {
        if (parentPath.length === 0) return getChildren(editor).length;
        const parent = state.nodes.get(parentPath)?.[0];
        return NodeApi.isElement(parent) ? parent.children.length : -1;
      };
      const count = childCount();

      if (index === undefined || index > count) {
        throw new Error(
          `Cannot insert blocks at [${slot.join(
            ', '
          )}]: its parent has no such slot.`
        );
      }

      const limited = limitNodeInsert(getStateView(editor), nodes, {
        at: slot,
      });
      const fit = Array.isArray(limited) ? limited : limited ? [limited] : [];

      if (
        fit.length === 0 ||
        !getEditorSchema(editor).canPlaceAtPath(slot, fit, {
          removing: replacedEmpty ? [getDefined(replacedEmpty[1].at(-1))] : [],
          root: getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY,
        })
      ) {
        return undefined;
      }
      txRecord.nodes.insert(fit, { ...options, at: slot });

      const landed = childCount() - count;

      if (landed <= 0) return undefined;

      const keys = Array.from({ length: landed }, (_, offset) =>
        getDefined(getNodeKey(editor, [...parentPath, index + offset]))
      ) as [NodeKey, ...NodeKey[]];

      if (replacedEmpty) removeNodes(editor, { at: replacedEmpty[1] });

      return keys;
    };
    const blockAt = (target: Location, edge: 'end' | 'start') =>
      hasLocationPath(editor, target)
        ? state.nodes.block({
            at: LocationApi.isRange(target)
              ? state.points[edge](target)
              : target,
          })
        : undefined;
    const landAfter = (block: NodeEntry<Element>) =>
      landAt(
        PathApi.next(block[1]),
        replaceEmpty &&
          NodeApi.isText(block[0].children[0]) &&
          !state.schema.isReadOnly(block[0]) &&
          state.nodes.isEmpty(block[0])
          ? block
          : undefined
      );

    if (at !== undefined) {
      if (!LocationApi.isPath(at)) {
        throw new TypeError('tx.blocks.insert takes a path for at.');
      }

      return runTargetMutation({ at }, (resolvedOptions) =>
        resolvedOptions?.at && LocationApi.isPath(resolvedOptions.at)
          ? landAt(resolvedOptions.at)
          : undefined
      );
    }

    if (before !== undefined) {
      return runTargetMutation({ at: before }, (resolvedOptions) => {
        const targetAt = resolvedOptions?.at;
        const block = targetAt && blockAt(targetAt, 'start');

        return block ? landAt(block[1]) : undefined;
      });
    }

    const target = after ?? getCurrentSelection(editor) ?? undefined;

    if (!target) return landAt([getChildren(editor).length]);

    if (SelectionApi.isNode(target)) {
      const last = target.paths.at(-1);

      if (!last) return undefined;
      return runWithMutationRoot(
        editor,
        getNodeSelectionRoot(
          editor,
          target,
          after === undefined ? 'stored' : 'target'
        ),
        () => {
          const block = blockAt(last, 'end');

          return block ? landAfter(block) : undefined;
        }
      );
    }

    if (SelectionApi.isRecord(target)) return undefined;

    const resolvedTarget = SelectionApi.isMultiRange(target)
      ? target.ranges[target.primaryIndex]
      : SelectionApi.isGrid(target)
        ? target.focusCellPath
        : target;

    return runTargetMutation({ at: resolvedTarget }, (resolvedOptions) => {
      const targetAt = resolvedOptions?.at;
      const block = targetAt && blockAt(targetAt, 'end');

      return block ? landAfter(block) : undefined;
    });
  };
  const applyTransactionNodeSet = (
    props: Partial<NodeProps<NodeIn<V>>>,
    options?: { at?: NodeSelection | NodeTarget }
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      setNodes(editor, props, resolvedOptions);
    });
  const lowerCommandNodeOptions = <
    TOptions extends
      | {
          split?: boolean | { type?: NodeTypeSelector };
          type?: NodeTypeSelector;
        }
      | undefined,
  >(
    options: TOptions
  ): TOptions => {
    if (!options) return options;

    const { split, type } = options;
    const loweredType =
      type === undefined || typeof type === 'string'
        ? type
        : (lowerEditorElementType(editor, type) as NodeTypeSelector);
    const splitObject =
      typeof split === 'object' && split !== null ? split : undefined;
    const splitType = splitObject?.type;
    const loweredSplitType =
      splitType === undefined || typeof splitType === 'string'
        ? splitType
        : (lowerEditorElementType(editor, splitType) as NodeTypeSelector);

    if (loweredType === type && loweredSplitType === splitType) {
      return options;
    }

    return {
      ...options,
      ...(loweredType !== type && { type: loweredType }),
      ...(loweredSplitType !== splitType &&
        splitObject && { split: { ...splitObject, type: loweredSplitType } }),
    };
  };
  const setTransactionNodes = defineSemanticUpdateMethod<
    EditorTransactionNodesApi<V>['set']
  >(applyTransactionNodeSet, (command, [props, options]) =>
    command(editorCommands.setNodes, {
      options: lowerCommandNodeOptions(options) as SetNodesCommand['options'],
      props,
    })
  );
  const setTransactionBlocks = ((
    inputProps:
      | Partial<Element>
      | ((node: Readonly<Element>) => Partial<Element>),
    options?: {
      at?: NodeSelection | NodeTarget;
      match?: NodeMatch<Element>;
      mode?: MaximizeMode;
      type?: NodeTypeSelector;
      voids?: boolean;
    }
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      const readProps =
        typeof inputProps === 'function'
          ? inCallerScope(editor, inputProps)
          : () => inputProps;
      const entries = state.nodes
        .blocks(resolvedOptions)
        .map(([node, path]) => ({ node, path, props: readProps(node) }));
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;

      if (
        entries.length === 0 ||
        entries.some(({ path }) =>
          hasReadOnlyAncestorOrOwner(editor, path, root)
        ) ||
        !entries.every(({ path, props }) =>
          canApplyBlockProps(path, root, props)
        )
      ) {
        return false;
      }

      if (entries.every(({ node, props }) => ElementApi.matches(node, props))) {
        return false;
      }

      const before = getActiveDocumentChangeBuilder(editor).changeRevision;

      for (const { path, props } of entries) {
        applyTransactionNodeSet(props as Partial<NodeProps<NodeIn<V>>>, {
          ...resolvedOptions,
          at: path,
        });
      }
      return getActiveDocumentChangeBuilder(editor).changeRevision !== before;
    }) ?? false) as EditorTransactionBlocksApi<V>['set'];
  const unsetTransactionNodes = ((
    props: string | readonly string[] | SchemaPropertyHandle,
    options?: NodeUnsetNodesOptions<NodeIn<V>>
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      unsetNodes(
        editor,
        normalizeNodeUnsetInput(
          props,
          (property) => state.schema.property(property)?.key
        ),
        resolvedOptions
      );
    })) as EditorTransactionNodesApi<V>['unset'];
  const replaceNode: EditorTransactionNodesApi<V>['replace'] = (
    nodes,
    options
  ) =>
    runTargetMutation(options, (resolved) => {
      const at = resolved?.at;

      if (!at || !LocationApi.isPath(at)) return false;

      return runMutation({ at }, () => {
        if (at.length === 0) {
          throw new Error('Cannot replace the editor root.');
        }

        const replacedNode = NodeApi.get(editor, at);
        const replacements = Array.isArray(nodes) ? nodes : [nodes];
        const parentPath = PathApi.parent(at);
        const index = getDefined(at.at(-1));
        const parent = state.nodes.get(parentPath)?.[0];

        if (
          replacements.length === 1 &&
          !getEditorSchema(editor).canContainAt(
            ElementApi.isElement(parent) ? parent : null,
            replacements[0],
            index,
            getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
          )
        ) {
          return false;
        }

        discardReplacedNodeKeys(editor, [[replacedNode, at]]);

        const newSelection =
          options.select && replacements.length > 0
            ? (() => {
                const lastNode = getDefined(replacements.at(-1));
                const [lastText, relativePath] = NodeApi.last(lastNode, []);

                if (!NodeApi.isText(lastText)) {
                  throw new Error('Cannot select a replacement with no text.');
                }

                const point = {
                  offset: lastText.text.length,
                  path: [
                    ...parentPath,
                    index + replacements.length - 1,
                    ...relativePath,
                  ],
                };

                return SelectionApi.text({ anchor: point, focus: point });
              })()
            : undefined;

        const before = getActiveDocumentChangeBuilder(editor).changeRevision;

        replaceChildren(editor, replacements, {
          at: parentPath,
          count: 1,
          index,
          newSelection,
        });

        return getActiveDocumentChangeBuilder(editor).changeRevision !== before;
      });
    }) ?? false;
  const replaceChildrenNodes = ((
    arg: readonly unknown[],
    options?: Record<string, unknown>
  ) => {
    if (!options || !('at' in options)) {
      const batch = options as
        | { newSelection?: Selection | null; root?: NamedRootKey }
        | undefined;
      const splices = arg as ReadonlyArray<
        Readonly<{
          at: Path;
          children: ReadonlyArray<ElementOrTextIn<V>>;
          count?: number;
          index?: number;
        }>
      >;
      const run = () =>
        replaceChildSplices(editor, splices, {
          newSelection: batch?.newSelection,
        });

      if (batch?.root !== undefined) {
        assertActive();
        runWithMutationRoot(editor, toInternalRoot(batch.root), run);
      } else {
        runActive(run);
      }
      return;
    }

    const single = options as EditorReplaceChildrenOptions;
    const children = arg as ReadonlyArray<ElementOrTextIn<V>>;

    if (single.root !== undefined) {
      const { root, ...pathOptions } = single;

      assertActive();
      runWithMutationRoot(editor, toInternalRoot(root), () => {
        replaceChildren(editor, children, pathOptions);
      });
      return;
    }

    runTargetMutation(single, (resolvedOptions) => {
      const at = resolvedOptions?.at;

      if (!at || !LocationApi.isPath(at)) return;
      replaceChildren(editor, children, { ...single, at });
    });
  }) as EditorTransactionNodesApi<V>['replaceChildren'];

  const { persisted: _persisted, ...transactionState } = state;
  const tx: EditorCoreUpdateTransaction<V> = {
    ...transactionState,
    anchor: (value, options) =>
      runActive(() => {
        assertPublicLocationRoot(value);
        assertPublicRootKey(options?.root);
        const anchor = createAnchor(editor, value, options);

        getTransactionSnapshot(editor)?.scopedAnchors.add(anchor);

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

          return getTransactionSnapshot(editor)?.annotations.get(annotation.key)
            ?.value as TValue | undefined;
        }),
      set: <TValue>(
        annotation: EditorUpdateAnnotation<TValue>,
        value: TValue
      ) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('annotations.set');
          }

          const snapshot = getTransactionSnapshot(editor);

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
          markTransactionChanged(editor);
        });
      },
    }),
    blocks: Object.freeze({
      duplicate: duplicateBlocks,
      insert: insertBlocks,
      reset: resetBlocks,
      set: setTransactionBlocks,
      toggle: toggleBlock,
    }),
    break: Object.freeze({
      exit: exitBlock,
      insert: defineSemanticUpdateMethod<EditorTransactionBreakApi['insert']>(
        () => {
          runSelectionMutation(() => applyInsertBreak(editor));
        },
        (command) => {
          command(editorCommands.insertBreak);
        }
      ),
      insertSoft: defineSemanticUpdateMethod<
        EditorTransactionBreakApi['insertSoft']
      >(
        () => {
          runSelectionMutation(() => applyInsertSoftBreak(editor));
        },
        (command) => {
          command(editorCommands.insertSoftBreak);
        }
      ),
    }),
    changes: Object.freeze({
      apply: (change: DocumentChange) => {
        runActive(() => {
          const snapshot = getTransactionSnapshot(editor);
          const bound =
            snapshot && isUnboundV4DocumentChange(change)
              ? bindV4DocumentChange(change, snapshot.builder.value)
              : change;

          if (activeProposeOnly(editor)) {
            if (
              getInternalDocumentChangeRecords(bound).size > 0 ||
              hasV4RecordSteps(bound) ||
              bound.createRoots.size > 0 ||
              bound.deleteRoots.size > 0
            ) {
              refuseWritePolicy('changes.apply');
            }
            assertProposeOnlyStepRoot(editor, bound);
          }

          assertChangeDoesNotMutateElementId(editor, bound);
          applyDocumentChange(editor, bound, { checkedProposeOnlyRoot: true });
        });
      },
    }),
    effects: Object.freeze({
      all: () => runActive(() => getTransactionSnapshot(editor)?.effects ?? []),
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
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('effects.emit');
          }
          emitAnyEditorEffect(editor, type, value);
        });
      },
    }),
    plugins: Object.freeze({
      has: (plugin: PluginReference | string) =>
        runActive(() => {
          const registry = getPluginRegistry(editor);

          return typeof plugin === 'string'
            ? registry.plugins.has(plugin)
            : resolvePluginByDescriptor(editor, registry, plugin) !== undefined;
        }),
      reconfigure: (compartment, input, options) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('plugins.reconfigure');
          }
          if (!isPluginCompartment(compartment)) {
            throw new Error(
              'Editor plugin reconfiguration requires a compartment created by definePluginCompartment.'
            );
          }
          stagePluginCandidate(
            editor,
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
    fragment: state.fragment,
    marks: Object.freeze(
      Object.assign((() => state.marks()) satisfies EditorStateMarksApi<V>, {
        add: defineSemanticUpdateMethod<EditorTransactionMarksApi<V>['add']>(
          (key, value) => {
            runSelectionMutation(() => applyAddMark(editor, key, value));
          },
          (command, [key, value]) => {
            command(editorCommands.addMark, { key, value });
          }
        ),
        remove: defineSemanticUpdateMethod<
          EditorTransactionMarksApi<V>['remove']
        >(
          (key) => {
            runSelectionMutation(() => applyRemoveMark(editor, key));
          },
          (command, [key]) => {
            command(editorCommands.removeMark, { key });
          }
        ),
        set: (marks: EditorMarks<V> | null) => {
          runSelectionMutation(() => {
            if (marks !== null) {
              const selection = getCurrentSelection(editor);

              if (
                selection &&
                RangeApi.isRange(selection) &&
                RangeApi.isCollapsed(selection) &&
                hasReadOnlyAncestorOrOwner(
                  editor,
                  selection.anchor.path,
                  getSelectionRoot(editor, selection)
                )
              ) {
                return;
              }
            }
            setCurrentMarks(editor, marks);
            if (marks === null) setTypedMarks(editor, null);
          });
        },
        toggle: defineSemanticUpdateMethod<
          EditorTransactionMarksApi<V>['toggle']
        >(
          (key, value) => {
            const nextValue = value === undefined ? true : value;

            runSelectionMutation(() => {
              applyToggleMark(editor, key, nextValue);
            });
          },
          (command, [key, value = true]) => {
            command(editorCommands.toggleMark, { key, value });
          }
        ),
      })
    ),
    nodes: Object.freeze({
      ...state.nodes,
      byId: (id: string) => runActive(() => state.nodes.byId(id)),
      revision: (id: string) =>
        runActive(() =>
          readStoredElementRevision(editor, id, getCurrentChildrenRoot(editor))
        ),
      insert: defineSemanticUpdateMethod<
        EditorTransactionNodesApi<V>['insert']
      >(
        (nodes, options) =>
          runTargetMutation(options, (resolvedOptions) => {
            const runtimeOptions = resolvedOptions as
              | NodeInsertNodesOptions<PliteNode, NodeTypeSelector | undefined>
              | undefined;
            const limited = limitNodeInsert(
              getStateView(editor),
              nodes,
              runtimeOptions
            );

            if (!limited || (Array.isArray(limited) && limited.length === 0)) {
              return;
            }

            (
              insertNodes as (
                editor: Editor,
                nodes: Descendant | readonly Descendant[],
                options?: NodeInsertNodesOptions<
                  PliteNode,
                  NodeTypeSelector | undefined
                >
              ) => void
            )(editor, limited, runtimeOptions);
          }),
        (command, [nodes, options]) => {
          command(editorCommands.insertNodes, {
            nodes,
            options: lowerCommandNodeOptions(options) as
              | NodeInsertNodesOptions<PliteNode, NodeTypeSelector | undefined>
              | undefined,
          });
        }
      ),
      lift: (options?: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          liftNodes(editor, resolvedOptions);
        }),
      merge: (options?: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          mergeNodes(editor, resolvedOptions);
        }),
      move: (options: { at?: NodeSelection | NodeTarget; to: Path }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          moveNodes(editor, resolvedOptions as NodeMoveNodesOptions);
        }),
      remove: defineSemanticUpdateMethod<
        EditorTransactionNodesApi<V>['remove']
      >(
        (options: { at?: NodeSelection | NodeTarget } | undefined) =>
          runNodeTargetMutation(options, (resolvedOptions) => {
            removeNodes(editor, resolvedOptions);
          }),
        (command, [options]) => {
          command(editorCommands.removeNodes, {
            options: lowerCommandNodeOptions(
              options
            ) as RemoveNodesCommand['options'],
          });
        }
      ),
      replace: replaceNode,
      replaceChildren: replaceChildrenNodes,
      set: setTransactionNodes,
      split: (options?: { at?: NodeTarget }) =>
        runTargetMutation(options, (resolvedOptions) => {
          splitNodes(editor, resolvedOptions);
        }),
      unset: unsetTransactionNodes,
      unwrap: (options?: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          const before = getActiveDocumentChangeBuilder(editor).changeRevision;

          unwrapNodes(editor, resolvedOptions);

          return (
            getActiveDocumentChangeBuilder(editor).changeRevision !== before
          );
        }) ?? false,
      wrap: (
        element: ElementIn<V>,
        options?: { at?: NodeSelection | NodeTarget }
      ) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          const at = resolvedOptions?.at;

          if (at && PathApi.isPath(at) && resolvedOptions?.match == null) {
            const entry = state.nodes.get(at);

            if (!entry || !ElementApi.isElement(entry[0])) return false;

            const parent = state.nodes.parent(at)?.[0];
            const wrapper = { ...element, children: [entry[0]] };
            const schema = getEditorSchema(editor);

            if (
              !schema.canWrapChildren(
                ElementApi.isElement(parent) ? parent : null,
                wrapper,
                at.at(-1) ?? 0,
                getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
              )
            ) {
              return false;
            }
          }

          const before = getActiveDocumentChangeBuilder(editor).changeRevision;

          wrapNodes(editor, element, resolvedOptions);

          return (
            getActiveDocumentChangeBuilder(editor).changeRevision !== before
          );
        }) ?? false,
    }),
    records: (() => {
      const readApi = createEditorRecordsReadApi(
        (scope) =>
          scope === 'session'
            ? getEditorSessionRecords(editor)
            : getEditorDocumentRecords(editor),
        () => getCompiledEditorSchemaFromApi(getEditorSchema(editor))
      );

      const recordsApi: EditorTransactionRecordsApi = {
        count: (set) => runActive(() => readApi.count(set)),
        drop: (set: string | RecordSetHandle, id: string) => {
          runActive(() => {
            const setName = resolveRecordSetName(set);

            if (isInternalRecordSet(setName)) {
              throw new Error(
                `Record set "${setName}" is reserved for internal engine state.`
              );
            }

            const compiled = getCompiledEditorSchemaFromApi(
              getEditorSchema(editor)
            );
            const spec = compiled?.recordSets.get(setName);

            if (spec?.scope === 'session') {
              const snapshot = getTransactionSnapshot(editor);

              if (!snapshot) {
                throw new Error(
                  'Session record writes require an active draft.'
                );
              }
              const nextSession = applyRecordOps(
                snapshot.sessionRecords,
                recordDrop(setName, id)
              );

              if (nextSession !== snapshot.sessionRecords) {
                snapshot.sessionRecords = nextSession;
                snapshot.sessionRecordsChanged = true;
                bumpMutationVersion(editor);
                markTransactionChanged(editor);
              }
              return;
            }

            const confined = activeProposeOnly(editor);

            if (confined) {
              if (!spec || spec.suggestWritable !== true) {
                refuseWritePolicy('records.drop');
                return;
              }
              const before =
                getRecordText(getEditorDocumentRecords(editor), setName, id) ??
                null;

              if (
                spec.ownerField !== undefined &&
                readRecordOwner(before, spec.ownerField) !== confined.authorId
              ) {
                refuseWritePolicy('records.drop');
              }
              if (before !== null) {
                for (const key of diffRecordJsonFieldKeys(before, '{}')) {
                  if (key === spec.ownerField) continue;
                  if (!isRecordFieldSuggestWritable(spec, key)) {
                    refuseWritePolicy('records.drop');
                  }
                }
              }
            }

            if (
              spec?.history === 'retain' &&
              spec.namedBy !== undefined &&
              (isBoundToSharedRoom(editor) ||
                peekOwnerStore(editor)?.historyRuntime?.referencesNamedRecord?.(
                  spec.namedBy.set,
                  spec.namedBy.names,
                  id
                ))
            ) {
              return;
            }

            if (spec?.mutable && compiled) {
              if (!hasRecord(getEditorDocumentRecords(editor), setName, id)) {
                return;
              }
              const writeId = compiled.elementIdMint.next();

              applyRecordChange(
                editor,
                createRegisterDocumentChange([
                  {
                    action: 'drop',
                    id,
                    op: 'patch_record',
                    recordSet: setName,
                    writeId,
                  },
                ])
              );
              return;
            }

            applyRecordChange(
              editor,
              createInternalDocumentChange(new Map(), {
                records: recordDrop(setName, id),
              })
            );
          });
        },
        entries: (set: string | RecordSetHandle) =>
          runActive(() => readApi.entries(set as string)),
        get: (set: string | RecordSetHandle, id: string) =>
          runActive(() => readApi.get(set as string, id)),
        has: (set, id) => runActive(() => readApi.has(set, id)),
        ids: (set) => runActive(() => readApi.ids(set)),
        ordered: (set: string | RecordSetHandle) =>
          runActive(() => readApi.ordered(set as string)),
        referencing: (targetSet, targetId, options) =>
          runActive(() => readApi.referencing(targetSet, targetId, options)),
        violations: (filter) => runActive(() => readApi.violations(filter)),
        patch: (
          set: string | RecordSetHandle,
          id: string,
          delta: Readonly<Record<string, unknown>>
        ) => {
          runActive(() => {
            const setName = resolveRecordSetName(set);

            if (isInternalRecordSet(setName)) {
              throw new Error(
                `Record set "${setName}" is reserved for internal engine state.`
              );
            }

            const compiled = getCompiledEditorSchemaFromApi(
              getEditorSchema(editor)
            );
            const spec = compiled?.recordSets.get(setName);

            if (!compiled || !spec || !spec.mutable) {
              throw new TypeError(
                `Record set "${setName}" is not mutable; declare mutable: true to use records.patch.`
              );
            }

            const rawDelta = delta as V4RecordPropDelta;
            const normalizedIncrement: Record<string, number> = {};

            if (rawDelta.increment) {
              for (const [key, amount] of Object.entries(rawDelta.increment)) {
                if (amount !== 0) normalizedIncrement[key] = amount;
              }
            }
            const v4Delta: V4RecordPropDelta = {
              ...(rawDelta.add ? { add: rawDelta.add } : {}),
              ...(Object.keys(normalizedIncrement).length > 0
                ? { increment: normalizedIncrement }
                : {}),
              ...(rawDelta.remove ? { remove: rawDelta.remove } : {}),
              ...(rawDelta.set ? { set: rawDelta.set } : {}),
              ...(rawDelta.unset ? { unset: rawDelta.unset } : {}),
            };

            assertNoOverlappingPropDeltaKeys(rawDelta);
            validateRecordPatchDelta(spec, setName, id, rawDelta);

            const isSession = spec.scope === 'session';
            const store = isSession
              ? getEditorSessionRecords(editor)
              : getEditorDocumentRecords(editor);
            const current = readRecord(getRecordSetVersion(store, setName), id);

            if (!current) {
              throw new Error(
                `Record "${id}" does not exist in record set "${setName}".`
              );
            }

            const nextRecord = applyRecordPropDelta(current, v4Delta);

            validateRecordAgainstSet(spec, setName, id, nextRecord);

            const beforeText = getRecordText(store, setName, id) ?? null;
            const afterText = canonicalRecordJson(nextRecord);

            if (isSession) {
              if (beforeText === afterText) return;
              const snapshot = getTransactionSnapshot(editor);

              if (!snapshot) {
                throw new Error(
                  'Session record writes require an active draft.'
                );
              }
              snapshot.sessionRecords = applyRecordOps(
                snapshot.sessionRecords,
                new Map([[setName, new Map([[id, afterText]])]])
              );
              snapshot.sessionRecordsChanged = true;
              bumpMutationVersion(editor);
              markTransactionChanged(editor);
              return;
            }

            const confined = activeProposeOnly(editor);

            if (confined) {
              if (spec.suggestWritable !== true) {
                refuseWritePolicy('records.patch');
                return;
              }
              if (
                spec.ownerField !== undefined &&
                (readRecordOwner(beforeText, spec.ownerField) !==
                  confined.authorId ||
                  readRecordOwner(afterText, spec.ownerField) !==
                    confined.authorId)
              ) {
                refuseWritePolicy('records.patch');
              }
              for (const key of touchedRecordDeltaKeys(v4Delta)) {
                if (!isRecordFieldSuggestWritable(spec, key)) {
                  refuseWritePolicy('records.patch');
                }
              }
            }

            if (isEmptyRecordPropDelta(v4Delta) || beforeText === afterText) {
              return;
            }

            const writeId = compiled.elementIdMint.next();

            applyRecordChange(
              editor,
              createRegisterDocumentChange([
                {
                  action: 'patch',
                  delta: cloneJson(v4Delta),
                  id,
                  op: 'patch_record',
                  recordSet: setName,
                  writeId,
                },
              ])
            );
          });
        },
        put: (
          set: string | RecordSetHandle,
          id: string,
          record: Readonly<Record<string, unknown>>
        ) => {
          runActive(() => {
            const setName = resolveRecordSetName(set);

            if (isInternalRecordSet(setName)) {
              throw new Error(
                `Record set "${setName}" is reserved for internal engine state.`
              );
            }

            const compiled = getCompiledEditorSchemaFromApi(
              getEditorSchema(editor)
            );
            const spec = compiled?.recordSets.get(setName);
            const label = `Record ${id} in record set ${setName}`;
            const plainRecord = copyPlainRecordObject(record, label);
            const hasRecordContract =
              spec !== undefined &&
              (spec.mutable ||
                spec.fields !== undefined ||
                spec.mixins !== undefined ||
                spec.orderField !== undefined);
            const materialized = hasRecordContract
              ? materializeRecordForPut(spec, setName, id, plainRecord)
              : plainRecord;

            if (hasRecordContract) {
              assertEditorJsonValue(materialized, label);
            }

            if (spec?.scope === 'session') {
              const snapshot = getTransactionSnapshot(editor);

              if (!snapshot) {
                throw new Error(
                  'Session record writes require an active draft.'
                );
              }
              const ops = spec.mutable
                ? new Map([
                    [
                      setName,
                      new Map([[id, canonicalRecordJson(materialized)]]),
                    ],
                  ])
                : recordPut(snapshot.sessionRecords, setName, id, materialized);
              const nextSession = applyRecordOps(snapshot.sessionRecords, ops);

              if (nextSession !== snapshot.sessionRecords) {
                snapshot.sessionRecords = nextSession;
                snapshot.sessionRecordsChanged = true;
                bumpMutationVersion(editor);
                markTransactionChanged(editor);
              }
              return;
            }

            const confined = activeProposeOnly(editor);
            const recordsStore = getEditorDocumentRecords(editor);

            if (spec?.mutable && compiled) {
              const before = getRecordText(recordsStore, setName, id) ?? null;
              const after = canonicalRecordJson(materialized);

              if (confined) {
                if (spec.suggestWritable !== true) {
                  refuseWritePolicy('records.put');
                  return;
                }
                if (
                  spec.ownerField !== undefined &&
                  (readRecordOwner(after, spec.ownerField) !==
                    confined.authorId ||
                    (before !== null &&
                      readRecordOwner(before, spec.ownerField) !==
                        confined.authorId))
                ) {
                  refuseWritePolicy('records.put');
                }
                const changedKeys =
                  before !== null
                    ? diffRecordJsonFieldKeys(before, after)
                    : Object.keys(materialized);

                for (const key of changedKeys) {
                  if (before === null && key === spec.ownerField) continue;
                  if (!isRecordFieldSuggestWritable(spec, key)) {
                    refuseWritePolicy('records.put');
                  }
                }
                if (
                  spec.namedBy !== undefined &&
                  before !== null &&
                  before !== after
                ) {
                  refuseWritePolicy('records.put');
                }
              }

              if (before === after) return;

              const writeId = compiled.elementIdMint.next();

              applyRecordChange(
                editor,
                createRegisterDocumentChange([
                  {
                    action: 'put',
                    id,
                    op: 'patch_record',
                    record: cloneJson(materialized),
                    recordSet: setName,
                    writeId,
                  },
                ])
              );
              return;
            }

            const ops = recordPut(recordsStore, setName, id, materialized);

            if (confined) {
              if (!spec || spec.suggestWritable !== true) {
                refuseWritePolicy('records.put');
                return;
              }

              const before = getRecordText(recordsStore, setName, id) ?? null;
              const after = ops.get(setName)?.get(id) ?? null;

              if (
                spec.ownerField !== undefined &&
                (readRecordOwner(after, spec.ownerField) !==
                  confined.authorId ||
                  (before !== null &&
                    readRecordOwner(before, spec.ownerField) !==
                      confined.authorId))
              ) {
                refuseWritePolicy('records.put');
              }
              const changedKeys =
                before !== null && after !== null
                  ? diffRecordJsonFieldKeys(before, after)
                  : Object.keys(materialized);

              for (const key of changedKeys) {
                if (before === null && key === spec.ownerField) continue;
                if (!isRecordFieldSuggestWritable(spec, key)) {
                  refuseWritePolicy('records.put');
                }
              }
              if (
                spec.namedBy !== undefined &&
                before !== null &&
                before !== after
              ) {
                refuseWritePolicy('records.put');
              }
            }

            applyRecordChange(
              editor,
              createInternalDocumentChange(new Map(), {
                records: ops,
              })
            );
          });
        },
      };

      return Object.freeze(recordsApi);
    })(),
    roots: Object.freeze(
      Object.assign(() => runActive(() => readRootEntries(editor)), {
        create: <TRoot extends RootKey>(
          root: NamedRootKey<TRoot>,
          children: V
        ) => {
          runActive(() => {
            if (activeProposeOnly(editor)) {
              refuseWritePolicy('roots.create');
            }
            requireMutableRoot(root);
            if (
              Object.hasOwn(getEditorDocumentRoots(editor), root) ||
              takenRootNames(editor).has(root)
            ) {
              throw new Error(`Cannot create existing editor root "${root}".`);
            }

            applyTransactionSpec(
              editor,
              createRootFitTransactionSpec(editor, root, children)
            );
          });
        },
        delete: <TRoot extends RootKey>(root: NamedRootKey<TRoot>) => {
          runActive(() => {
            if (activeProposeOnly(editor)) {
              refuseWritePolicy('roots.delete');
            }
            requireMutableRoot(root);
            const roots = getEditorDocumentRoots(editor);
            const children = readNamedRootChildren(roots, root);

            if (children === undefined) {
              throw new Error(`Cannot delete missing editor root "${root}".`);
            }

            applyDocumentChangeStep(
              editor,
              getActiveDocumentChangeBuilder(editor).deleteRoot(root)
            );
          });
        },
        fork: <TRoot extends RootKey>(
          root: NamedRootKey<TRoot>,
          options: Readonly<{ at: NodeTarget; slot: string }>
        ) => {
          runActive(() => {
            if (activeProposeOnly(editor)) {
              refuseWritePolicy('roots.fork');
            }
            requireMutableRoot(root);
            const documentRoots = getEditorDocumentRoots(editor);

            if (
              Object.hasOwn(documentRoots, root) ||
              takenRootNames(editor).has(root)
            ) {
              throw new Error(
                `Cannot fork into existing editor root "${root}".`
              );
            }

            let resolvedHit = false;

            runTargetMutation({ at: options.at }, (resolved) => {
              const resolvedAt = resolved?.at;
              const entry = resolvedAt
                ? state.nodes.get(resolvedAt)
                : undefined;

              if (!entry || !NodeApi.isElement(entry[0])) {
                throw new Error(
                  `Cannot fork content root slot "${options.slot}" without a valid element target.`
                );
              }

              resolvedHit = true;

              const [node, path] = entry;
              const activeRoot = getCurrentChildrenRoot(editor);
              const schema = getEditorSchema(editor);
              const owned = schema
                .getElementOwnedRoots(node)
                .find((item) => item.slot === options.slot);

              if (!owned) {
                throw new Error(
                  `Element at [${path.join(', ')}] holds no declared content root in slot "${options.slot}".`
                );
              }

              const sourceChildren = Object.hasOwn(documentRoots, owned.root)
                ? documentRoots[owned.root]
                : undefined;

              if (sourceChildren === undefined) {
                throw new Error(
                  `Cannot fork missing content root "${owned.root}".`
                );
              }

              const elementKey = getNodeKey(editor, path);
              const currentSelection = getCurrentSelection(editor);
              const currentSelectionRoot = getCurrentSelectionRoot(editor);
              const rootEntries = readRootEntries(editor);
              const pendingOrphaned = new Set(getPendingOrphanedRoots(editor));
              const ownedEntry = rootEntries.find(
                (item) => item.root === owned.root
              );
              const hasOtherHolder =
                ownedEntry?.owners.some(
                  (owner) =>
                    !pendingOrphaned.has(owner.root ?? MAIN_ROOT_KEY) &&
                    ((owner.root ?? MAIN_ROOT_KEY) !== activeRoot ||
                      !PathApi.equals(owner.path, path) ||
                      owner.slot !== options.slot)
                ) ?? false;
              const rootRemap = new Map<string, string>([[owned.root, root]]);
              let renewedContent: readonly Descendant[] = sourceChildren;
              let copiedExclusiveRoots: Readonly<
                Record<string, readonly Descendant[]>
              > = {};

              if (hasOtherHolder) {
                const usedRoots = takenRootNames(editor);
                const exclusiveRoots = new Map<string, string>();
                const ownRoots = new Map<string, readonly Descendant[]>();

                usedRoots.add(root);

                const preparedContent = prepareCopiedRootContent(
                  editor,
                  sourceChildren,
                  owned.root,
                  {
                    exclusiveRoots,
                    ownership: new Map(),
                    ownRoots,
                    readRoot: (name) =>
                      Object.hasOwn(documentRoots, name)
                        ? documentRoots[name]
                        : undefined,
                    sharedRoots: 'keep',
                    usedRoots,
                  }
                );

                if (!preparedContent) {
                  throw new Error(`Cannot fork content root "${owned.root}".`);
                }

                const whole = ContentSlice.fromJSON<V>({
                  content: preparedContent,
                  openEnd: 0,
                  openStart: 0,
                  roots: Object.fromEntries(ownRoots),
                });
                const renewed = renewCopy(editor, whole)?.slice ?? whole;

                renewedContent = renewed.content;
                copiedExclusiveRoots = renewed.roots ?? {};
                for (const [from, to] of exclusiveRoots) {
                  rootRemap.set(from, to);
                }
              }

              let selectionRoot: string | null = null;

              if (currentSelection) {
                switch (currentSelection.kind) {
                  case 'node':
                  case 'grid': {
                    const candidate =
                      currentSelection.root ?? currentSelectionRoot;

                    if (rootRemap.has(candidate)) selectionRoot = candidate;
                    break;
                  }

                  case 'multi-range': {
                    const firstRange = currentSelection.ranges[0];
                    const candidate =
                      firstRange.anchor.root ?? currentSelectionRoot;
                    const allSameRoot = currentSelection.ranges.every(
                      (range) =>
                        (range.anchor.root ?? currentSelectionRoot) ===
                          candidate &&
                        (range.focus.root ?? currentSelectionRoot) === candidate
                    );

                    if (allSameRoot && rootRemap.has(candidate)) {
                      selectionRoot = candidate;
                    }
                    break;
                  }

                  case 'record': {
                    break;
                  }

                  case 'text': {
                    const anchorRoot =
                      currentSelection.anchor.root ?? currentSelectionRoot;
                    const focusRoot =
                      currentSelection.focus.root ?? currentSelectionRoot;

                    if (anchorRoot === focusRoot && rootRemap.has(anchorRoot)) {
                      selectionRoot = anchorRoot;
                    }
                    break;
                  }

                  default: {
                    const _exhaustive: never = currentSelection;

                    void _exhaustive;
                  }
                }
              }

              const hostDecision =
                hasOtherHolder && selectionRoot && elementKey
                  ? querySlotCarryHosts(editor, {
                      elementKey,
                      oldRoot: owned.root,
                      selectionRoot,
                      slot: options.slot,
                    })
                  : 'unshown';

              withRenewalOff(editor, () => {
                const snapshot = getTransactionSnapshot(editor);
                const createCopiedRoot = (
                  name: string,
                  children: readonly Descendant[]
                ) => {
                  applyDocumentChangeStep(
                    editor,
                    getActiveDocumentChangeBuilder(editor).createRoot(
                      name,
                      children
                    )
                  );
                  snapshot?.contentSliceRoots.add(name);
                };

                for (const [copyName, copyChildren] of Object.entries(
                  copiedExclusiveRoots
                )) {
                  createCopiedRoot(copyName, copyChildren);
                }
                createCopiedRoot(root, renewedContent);

                const rawChildRoots =
                  'childRoots' in node ? node.childRoots : undefined;
                const existingChildRoots =
                  typeof rawChildRoots === 'object' && rawChildRoots !== null
                    ? (rawChildRoots as Readonly<Record<string, string>>)
                    : {};

                applyDocumentChangeStep(
                  editor,
                  getActiveDocumentChangeBuilder(editor).setNodes(activeRoot, [
                    {
                      newProperties: {
                        childRoots: {
                          ...existingChildRoots,
                          [options.slot]: root,
                        },
                      },
                      path,
                      properties:
                        rawChildRoots === undefined
                          ? {}
                          : { childRoots: existingChildRoots },
                    },
                  ])
                );

                if (snapshot && elementKey && hasSlotCarryHosts(editor)) {
                  const keyRemap = new Map<string, string>();
                  const collectForkElementKeys = (
                    fromRoot: string,
                    toRoot: string,
                    nodes: readonly Descendant[],
                    prefix: readonly number[] = []
                  ) => {
                    nodes.forEach((child, index) => {
                      if (!NodeApi.isElement(child)) return;

                      const childPath = [...prefix, index];

                      if (schema.getElementOwnedRoots(child).length > 0) {
                        const fromKey = withEditorRootChildren(
                          editor,
                          fromRoot,
                          () => getNodeKey(editor, childPath)
                        );
                        const toKey = withEditorRootChildren(
                          editor,
                          toRoot,
                          () => getNodeKey(editor, childPath)
                        );

                        if (fromKey && toKey) {
                          keyRemap.set(fromKey, toKey);
                        }
                      }

                      collectForkElementKeys(
                        fromRoot,
                        toRoot,
                        child.children,
                        childPath
                      );
                    });
                  };

                  for (const [fromRoot, toRoot] of rootRemap) {
                    const fromNodes = Object.hasOwn(documentRoots, fromRoot)
                      ? documentRoots[fromRoot]
                      : undefined;

                    if (fromNodes) {
                      collectForkElementKeys(fromRoot, toRoot, fromNodes);
                    }
                  }

                  snapshot.slotForks.push({
                    elementKey,
                    keyRemap,
                    newRoot: root,
                    oldRoot: owned.root,
                    slot: options.slot,
                  });
                }

                if (!hasOtherHolder) {
                  applyDocumentChangeStep(
                    editor,
                    getActiveDocumentChangeBuilder(editor).deleteRoot(
                      owned.root
                    )
                  );
                }

                if (renewedContent.length === 0) {
                  applyTransactionSpec(
                    editor,
                    createRootFitTransactionSpec(editor, root, [])
                  );
                }
              });

              if (currentSelection && selectionRoot) {
                const nextRoot = rootRemap.get(selectionRoot);

                if (nextRoot && (hostDecision === 'carry' || !hasOtherHolder)) {
                  const isRangeValidInNextRoot = (range: {
                    anchor: { offset: number; path: Path };
                    focus: { offset: number; path: Path };
                  }) => {
                    const anchorEntry = state.nodes.get(range.anchor.path);
                    const focusEntry = state.nodes.get(range.focus.path);

                    return (
                      !!anchorEntry &&
                      !!focusEntry &&
                      NodeApi.isText(anchorEntry[0]) &&
                      NodeApi.isText(focusEntry[0]) &&
                      range.anchor.offset >= 0 &&
                      range.anchor.offset <= anchorEntry[0].text.length &&
                      range.focus.offset >= 0 &&
                      range.focus.offset <= focusEntry[0].text.length
                    );
                  };

                  switch (currentSelection.kind) {
                    case 'node': {
                      const pathsValid = withEditorRootChildren(
                        editor,
                        nextRoot,
                        () =>
                          currentSelection.paths.every((targetPath) =>
                            Boolean(state.nodes.get(targetPath))
                          )
                      );

                      if (pathsValid) {
                        tx.selection.set(
                          normalizeSelectionRoot(currentSelection, nextRoot)
                        );
                      }
                      break;
                    }

                    case 'grid': {
                      const gridValid = withEditorRootChildren(
                        editor,
                        nextRoot,
                        () =>
                          Boolean(
                            state.nodes.get(currentSelection.anchorCellPath)
                          ) &&
                          Boolean(
                            state.nodes.get(currentSelection.focusCellPath)
                          )
                      );

                      if (gridValid) {
                        tx.selection.set(
                          normalizeSelectionRoot(currentSelection, nextRoot)
                        );
                      }
                      break;
                    }

                    case 'multi-range': {
                      const allValid = withEditorRootChildren(
                        editor,
                        nextRoot,
                        () =>
                          currentSelection.ranges.every((range) =>
                            isRangeValidInNextRoot(range)
                          )
                      );

                      if (allValid) {
                        tx.selection.set(
                          normalizeSelectionRoot(currentSelection, nextRoot)
                        );
                      } else {
                        const fallbackStart = withEditorRootChildren(
                          editor,
                          nextRoot,
                          () => state.points.start([])
                        );

                        if (fallbackStart) {
                          tx.selection.set({
                            anchor: { ...fallbackStart, root: nextRoot },
                            focus: { ...fallbackStart, root: nextRoot },
                          });
                        }
                      }
                      break;
                    }

                    case 'record': {
                      break;
                    }

                    case 'text': {
                      const rangeValid = withEditorRootChildren(
                        editor,
                        nextRoot,
                        () => isRangeValidInNextRoot(currentSelection)
                      );

                      if (rangeValid) {
                        const { marks } = currentSelection;

                        tx.selection.set(
                          normalizeSelectionRoot(currentSelection, nextRoot)
                        );
                        if (marks) {
                          setCurrentMarks(editor, marks);
                        }
                      } else {
                        const fallbackStart = withEditorRootChildren(
                          editor,
                          nextRoot,
                          () => state.points.start([])
                        );

                        if (fallbackStart) {
                          tx.selection.set({
                            anchor: { ...fallbackStart, root: nextRoot },
                            focus: { ...fallbackStart, root: nextRoot },
                          });
                        }
                      }
                      break;
                    }

                    default: {
                      const _exhaustive: never = currentSelection;

                      void _exhaustive;
                    }
                  }
                }
              }
            });

            if (!resolvedHit) {
              throw new Error(
                `Cannot fork content root slot "${options.slot}" at missing element.`
              );
            }
          });
        },
        replace: <TRoot extends RootKey>(
          root: NamedRootKey<TRoot>,
          children: V
        ) => {
          runActive(() => {
            if (activeProposeOnly(editor)) {
              refuseWritePolicy('roots.replace');
            }
            requireMutableRoot(root);
            const roots = getEditorDocumentRoots(editor);
            const previousChildren = readNamedRootChildren(roots, root);

            if (previousChildren === undefined) {
              throw new Error(`Cannot replace missing editor root "${root}".`);
            }

            applyTransactionSpec(
              editor,
              createRootFitTransactionSpec(editor, root, children)
            );
          });
        },
      })
    ),
    slice: Object.freeze({
      delete: defineSemanticUpdateMethod<
        EditorTransactionSliceApi<V>['delete']
      >(
        (options) =>
          runNodeTargetMutation(options, (resolvedOptions) => {
            applyDeleteSlice(editor, resolvedOptions);
          }),
        (command, [options = {}]) => {
          command(editorCommands.deleteSlice, {
            at: options.at,
            direction: options.direction ?? 'forward',
          });
        }
      ),
      get: (options) => state.slice.get(options),
      replace: defineSemanticUpdateMethod<
        EditorTransactionSliceApi<V>['replace']
      >(
        (slice, options) =>
          runActive(() => {
            const spec = createSliceFitTransactionSpec(editor, slice, options);

            if (!spec) return false;

            applyTransactionSpec(editor, spec);

            return true;
          }),
        (command, [slice, options]) =>
          command(editorCommands.replaceSlice, { options, slice })
      ),
    }),
    tags: Object.freeze({
      add: (tag: EditorUpdateTag) => {
        runActive(() => {
          const snapshot = getTransactionSnapshot(editor);

          if (!snapshot) {
            throw new Error('tx.tags.add can only run during editor.update');
          }

          if (activeProposeOnly(editor)) {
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
        runActive(() => getTransactionSnapshot(editor)?.tags.has(tag) ?? false),
    }),
    selection: Object.freeze(
      Object.assign(() => state.selection(), {
        contains: (target: NodeTarget) => state.selection.contains(target),
        grid: (selection?: GridCellSelection) =>
          state.selection.grid(selection),
        intersects: (target: NodeTarget) => state.selection.intersects(target),
        isAcrossBlocks: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAcrossBlocks(options),
        isAtBlockEnd: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAtBlockEnd(options),
        isAtBlockStart: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAtBlockStart(options),
        isCollapsed: () => state.selection.isCollapsed(),
        isExpanded: () => state.selection.isExpanded(),
        isValid: (value: unknown) => state.selection.isValid(value),
        isWithinBlock: (options?: EditorSelectionBlockOptions) =>
          state.selection.isWithinBlock(options),
        nodeMode: () => state.selection.nodeMode(),
        nodes: state.selection.nodes,
        ranges: () => state.selection.ranges(),
        value: () => state.selection.value(),
        collapse: defineSemanticUpdateMethod<
          EditorTransactionSelectionApi['collapse']
        >(
          (options = {}) => {
            runSelectionWrite(() => collapseSelection(editor, options));
          },
          (command, [options]) => {
            command(editorCommands.collapse, { options });
          }
        ),
        move: defineSemanticUpdateMethod<EditorTransactionSelectionApi['move']>(
          (options = {}) => {
            runSelectionWrite(() =>
              asSelectionMotion(editor, () => applyMove(editor, options))
            );
          },
          (command, [options]) => {
            command(editorCommands.move, { options });
          }
        ),
        set: defineSemanticUpdateMethod<EditorTransactionSelectionApi['set']>(
          (target) => {
            if (target == null) {
              runSelectionWrite(() => {
                deselect(editor);
              });
              return;
            }

            if (SelectionApi.isSelection(target)) {
              placeSelection(editor, () => {
                runWithMutationRoot(
                  editor,
                  SelectionApi.root(target) ??
                    getActiveMutationRoot(editor) ??
                    getActiveUpdateRoot(editor) ??
                    MAIN_ROOT_KEY,
                  () => select(editor, target)
                );
              });
              return;
            }

            if (
              typeof target === 'object' &&
              target !== null &&
              Object.hasOwn(target, 'kind')
            ) {
              assertSelectionSupported(editor, target);
            }

            if (RangeApi.isRange(target)) {
              placeSelection(editor, () => {
                runLocationMutation(target, () => select(editor, target));
              });
              return;
            }

            placeSelection(editor, () => {
              runLocationMutation(target, () => select(editor, target));
            });
          },
          (command, [target], primitive) => {
            if (target == null) {
              primitive(target);
              return;
            }

            command(editorCommands.select, { target });
          }
        ),
        setNodes: (
          ...[targets, options]: Parameters<
            EditorTransactionSelectionApi['setNodes']
          >
        ) => {
          assertActive();

          if (targets.length === 0) {
            runSelectionWrite(() => {
              deselect(editor);
            });
            return;
          }

          const fallbackRoot =
            getActiveMutationRoot(editor) ??
            (getCurrentSelection(editor)
              ? getCurrentSelectionRoot(editor)
              : undefined) ??
            MAIN_ROOT_KEY;
          const directionalTargets = options?.anchor
            ? [options.anchor, options.focus]
            : [];
          const targetRoots = [...targets, ...directionalTargets].map(
            (target) =>
              PathApi.isPath(target)
                ? fallbackRoot
                : getSelectionNodeTargetRoot(editor, target)
          );
          const root = targetRoots[0];

          if (!root || targetRoots.some((candidate) => candidate !== root)) {
            throw new Error(
              'Node selection targets must be live nodes in one editor root.'
            );
          }

          placeSelection(editor, () => {
            runWithMutationRoot(editor, root, () => {
              const resolveSelectedPath = (
                target: (typeof targets)[number]
              ) => {
                const location = resolveNodeTargetLocation(editor, target);

                if (!location || !PathApi.isPath(location)) {
                  throw new Error(
                    'Node selection targets must resolve to live node paths.'
                  );
                }
                if (!state.nodes.get(location)) {
                  throw new Error(
                    `Cannot select a missing node at path ${JSON.stringify(
                      location
                    )}.`
                  );
                }

                return location;
              };
              const paths = targets.map(resolveSelectedPath);
              const firstPath = paths[0];

              if (!firstPath) return;
              const endpoints = options?.anchor
                ? {
                    anchorPath: resolveSelectedPath(options.anchor),
                    focusPath: resolveSelectedPath(options.focus),
                  }
                : null;

              if (
                endpoints &&
                !paths.some((path) =>
                  PathApi.equals(path, endpoints.anchorPath)
                )
              ) {
                throw new Error(
                  'Node selection anchor must be one of the selected targets.'
                );
              }
              if (
                endpoints &&
                !paths.some((path) => PathApi.equals(path, endpoints.focusPath))
              ) {
                throw new Error(
                  'Node selection focus must be one of the selected targets.'
                );
              }

              const publicRoot = toPublicRoot(root);
              const selectionOptions = {
                mode: options?.mode ?? 'block',
                ...(publicRoot ? { root: publicRoot } : {}),
              };
              select(
                editor,
                SelectionApi.nodes(
                  [firstPath, ...paths.slice(1)],
                  endpoints
                    ? { ...endpoints, ...selectionOptions }
                    : selectionOptions
                )
              );
            });
          });
        },
        setPoint: (
          ...args: Parameters<EditorTransactionSelectionApi['setPoint']>
        ) => {
          runSelectionWrite(() => setPoint(editor, ...args));
        },
      }) satisfies EditorTransactionSelectionApi
    ),
    setField: <TValue>(
      field: EditorStateField<TValue>,
      value: StateFieldValueInput<TValue>
    ) => {
      runActive(() => {
        if (activeProposeOnly(editor)) {
          refuseWritePolicy('setField');
        }
        setStateFieldValue(editor, field, value);
      });
    },
    text: Object.freeze({
      ...state.text,
      delete: (options = {}) =>
        runTargetMutation(options, (resolvedOptions) => {
          deleteText(editor, resolvedOptions);
        }),
      deleteBackward: defineSemanticUpdateMethod<
        EditorTransactionTextApi['deleteBackward']
      >(
        (options = {}) => {
          runSelectionMutation(() =>
            applyDelete(editor, {
              direction: 'backward',
              unit: options.unit ?? 'character',
            })
          );
        },
        (command, [options = {}]) => {
          command(editorCommands.delete, {
            direction: 'backward',
            unit: options.unit ?? 'character',
          });
        }
      ),
      deleteForward: defineSemanticUpdateMethod<
        EditorTransactionTextApi['deleteForward']
      >(
        (options = {}) => {
          runSelectionMutation(() =>
            applyDelete(editor, {
              direction: 'forward',
              unit: options.unit ?? 'character',
            })
          );
        },
        (command, [options = {}]) => {
          command(editorCommands.delete, {
            direction: 'forward',
            unit: options.unit ?? 'character',
          });
        }
      ),
      insert: defineSemanticUpdateMethod<EditorTransactionTextApi['insert']>(
        (text, options = {}) =>
          runTargetMutation(options, (resolvedOptions) => {
            copyExplicitReplacementMarks(options, resolvedOptions);
            applyInsertTextCommand(editor, text, resolvedOptions);
          }),
        (command, [text, options]) => {
          command(editorCommands.insertText, { options, text });
        }
      ),
    }),
    unique: Object.freeze({
      holder: (property: string, value: unknown) =>
        runActive(() => state.unique.holder(property, value)),
    }),
    revision: () => runActive(() => readStoredDocumentRevision(editor)),
    value: Object.freeze(
      Object.assign(() => state.value(), {
        replace: (input: SnapshotInput<V>, options?: ValueReplaceOptions) => {
          runActive(() => {
            if (activeProposeOnly(editor)) {
              refuseWritePolicy('value.replace');
            }
            replaceSnapshot(editor, input, options);
          });
        },
      })
    ),
  };

  txRecord = tx as unknown as EditorUpdateTransaction<V, TPlugins>;
  const txPluginRecord = txRecord as unknown as Record<string, unknown>;

  if (specContext?.kind === 'update') {
    txPluginRecord.command = (
      command: EditorCommand<unknown>,
      input?: unknown
    ) =>
      runActive(() =>
        Reflect.apply(getEditorRuntime(editor).runCommand, undefined, [
          command,
          input,
        ])
      );
  }

  const getCurrentToken = reusable
    ? () => getTransactionSnapshot(editor)?.token ?? null
    : undefined;

  for (const [groupName] of pluginRegistry.stateGroups) {
    if (pluginRegistry.txGroups.has(groupName)) continue;

    txPluginRecord[groupName] = guardTransactionValue(
      txPluginRecord[groupName],
      assertActive,
      new WeakMap()
    );
  }

  for (const [groupName, registration] of pluginRegistry.txGroups) {
    const build = (read: unknown) => {
      assertActive();

      const authored = registration.factory(
        txRecord as unknown as EditorUpdateTransaction,
        editor as Editor,
        getUpdateContext(editor as Editor)
      );

      assertUpdateMethodTreeProtocolKeys(groupName, authored);
      const { group, origin } = mergeTransactionGroup(read, authored);

      return guardTransactionValue(
        group,
        assertActive,
        new WeakMap(),
        origin,
        { editor, transaction: txRecord, group: groupName, path: [] },
        shouldStripTxOnly(getTransactionSpecContext(editor))
      );
    };

    if (groupName === 'plugin') {
      txPluginRecord.plugin = build(txPluginRecord.plugin);
    } else {
      defineLazyUpdateGroup(txPluginRecord, groupName, build, getCurrentToken);
    }
  }

  txPluginRecord.plugin = createTransactionPluginSelector(
    editor,
    pluginRegistry,
    txPluginRecord,
    txPluginRecord.plugin
  );

  const view = freezeInDev(txRecord);
  LAZY_UPDATE_GROUP_VIEWS.add(view);
  if (!specContext) {
    throw new Error('Missing editor transaction draft.');
  }
  const binding = {
    editor: editor as Editor,
    snapshot: specContext.snapshot,
    token,
  };

  UPDATE_VIEW_BINDINGS.set(view, binding);
  specContext.updateView = { token, view };
  if (reusable) {
    const entry: CachedUpdateViewEntry = {
      binding,
      registry: pluginRegistry,
      state,
      view,
    };

    if (isOwnerEditor && ownerStore) {
      ownerStore.cachedUpdateView = entry;
    } else {
      CACHED_UPDATE_VIEWS.set(editor as Editor, entry);
    }
  }
  return view;
};

export type UpdateViewBinding = Readonly<{
  editor: Editor;
  snapshot: TransactionSnapshot;
  token: TransactionToken;
}>;

const UPDATE_VIEW_BINDINGS = new WeakMap<object, UpdateViewBinding>();

/** @internal */
export const getUpdateViewBinding = (
  tx: object
): UpdateViewBinding | undefined => UPDATE_VIEW_BINDINGS.get(tx);

export const getActiveUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> => {
  const owner = getEditorRuntimeOwner(editor) as Editor<V, TPlugins>;

  if (!isInTransaction(owner)) {
    throw new Error(
      'The active transaction is only available during editor.update'
    );
  }

  return getUpdateView(owner);
};

export const getActiveEditorTransaction = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> | null => {
  const owner = getEditorRuntimeOwner(editor) as Editor<V, TPlugins>;

  return isInTransaction(owner) ? getUpdateView(owner) : null;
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

export const getTransactionView = (editor: Editor): EditorTransaction => {
  const context = getTransactionSpecContext(editor);
  const existing = context?.transactionView;

  if (existing) {
    return existing;
  }
  if (!context) {
    throw new Error('Missing editor transaction draft.');
  }

  const ownerStore = peekOwnerStore(editor);
  const isOwnerEditor = ownerStore?.owner === editor;
  let transaction = isOwnerEditor
    ? ownerStore?.cachedTransactionView
    : CACHED_TRANSACTION_VIEWS.get(editor);

  if (!transaction) {
    transaction = freezeInDev({
      get children() {
        return getChildren(editor);
      },
      getModelSelection() {
        return getCurrentSelection(editor);
      },
      getSelectionMarks() {
        return getSelectionMarks(editor);
      },
      get marks() {
        return getCurrentMarks(editor);
      },
      resolveTarget(options: { at?: Location | NodeSelection } = {}) {
        return options.at !== undefined
          ? options.at
          : resolveImplicitTransactionTarget(editor);
      },
      get selection() {
        return getCurrentSelection(editor);
      },
      setMarks(marks: EditorMarks | null) {
        setCurrentMarks(editor, marks);
      },
      setSelection(selection: Selection) {
        placeSelection(editor, () => {
          if (!SelectionApi.equals(getCurrentSelection(editor), selection)) {
            setCurrentSelection(editor, selection);
          }
          syncImplicitTargetToCurrentSelection(editor);
        });
      },
    }) as unknown as EditorTransaction;

    if (isOwnerEditor && ownerStore) {
      ownerStore.cachedTransactionView = transaction;
    } else {
      CACHED_TRANSACTION_VIEWS.set(editor, transaction);
    }
  }
  context.transactionView = transaction;

  return transaction;
};
