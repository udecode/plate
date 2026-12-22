import { cloneValue, sameValue } from './clone';
import {
  commandBuilder,
  commandCancelled,
  runCommandBuild,
} from './command-middleware';
import {
  commandTransactions,
  EDITOR_INTERNALS,
  type PluginCorrectionEntry,
} from './commit-pipeline';
import type { Editor, PluginInstanceAccess } from './editor-types';
import {
  asArr,
  asObject,
  asString,
  flattenPlugins,
  getOrInit,
  isFunction as isFn,
  isObj,
  isString,
} from './plugin-utils';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  assertCoreEnabled,
  type CompiledKit,
  type CompiledPluginEntry,
  createKit,
  createStateStore,
  extractDualBundle,
  getPluginActivateSteps,
  getPluginExtendFns,
  getPluginLineage,
  getPluginParent,
  isDescendantHandle,
  isTransactionOnly,
  type PluginHandleAccess,
  type PluginShortcutHandler,
  type StateStore,
} from './plugins';
import { SyncPolicyPort } from './ports';
import type {
  CompiledSchema,
  NodeSchema,
  SchemaIdentityConfig,
} from './schema';
import {
  getRichPluginExtension,
  getTransferFormatsService,
  registerRichPluginExtension,
} from './service-registry';
import type { InternalSession } from './session';
import {
  compilerOf,
  pluginShortcutsFor,
  shortcutEntries,
} from './shortcut-compiler';
import { isPlainRecord } from './step-validate';
import type {
  compileTransferFormats,
  PluginDataTransferFormatDeclaration,
} from './transfer-formats';
import { getTxDraft, type Transaction } from './tx';
import { assertOpen } from './tx-operations';
import {
  type Commit,
  type CommitDraft,
  type CommitMeta,
  type Descendant,
  type DocumentValue,
  isElementNode,
  type Path,
  type Point,
  type Selection,
} from './types';

type AnyFn = (...args: any[]) => any;
type HandleLike = {
  readonly handle?: { readonly key: string };
  readonly key?: string;
};
type MiddlewareFn = (ctx: Record<string, unknown>) => unknown;
type MwEntry = { readonly fn: MiddlewareFn; readonly key: string };
type BeforePublishHandler = (ctx: {
  readonly commit: CommitDraft;
  readonly draft: CommitDraft;
  readonly editor: Editor;
  readonly tx: Transaction | null;
}) => unknown;
interface PluginInvariantEntry {
  readonly check: (
    ctx: CommitDraft & {
      readonly document: DocumentValue;
      readonly draft: CommitDraft;
      readonly editor: Editor;
    }
  ) => unknown;
  readonly pluginKey: string;
}

export interface PluginReadMeta {
  readonly contributions: readonly unknown[];
  readonly extensionFormats: unknown[];
  readonly formats: PluginDataTransferFormatDeclaration[];
  readonly getLiveReads: () => Record<string, unknown>;
  readonly on: Record<string, unknown>;
  readonly readProxy: Record<string, unknown>;
  readonly shortcuts: Record<string, unknown>;
  readonly slots: Record<string, unknown>;
  readonly updateMethods: Record<string, unknown>;
}

interface ActivateStepBinding {
  readonly ctx: Record<string, unknown>;
  readonly fn: (ctx: Record<string, unknown>) => unknown;
  readonly key: unknown;
}
interface ActivationBucket {
  readonly actCommits: Array<(commit: Commit) => void>;
  readonly actKeys: Set<unknown>;
  readonly beforePub: BeforePublishHandler[];
  readonly cleanups: Array<() => void>;
}
interface PluginStaticBucket {
  readonly actSpecs: ActivateStepBinding[];
  readonly afterPublish: Array<(commit: Commit) => void>;
  readonly cmdMw: MwEntry[];
  readonly corrections: PluginCorrectionEntry[];
  readonly hasExtendLifecycle?: boolean;
  readonly invariants: PluginInvariantEntry[];
  readonly readMw: MwEntry[];
  readonly staticCommits: Array<(commit: Commit) => void>;
  readonly transactionChanges: BeforePublishHandler[];
}
interface PluginLifecycleRecord extends ActivationBucket, PluginStaticBucket {
  readonly access: PluginHandleAccess<any, any, any, any>;
  readonly allowsToggle: boolean;
  readonly handle: AnyPluginHandle;
  readonly opts: Record<string, unknown>;
  readonly readMeta?: PluginReadMeta;
}

const EMPTY_MAP =
  /*#__PURE__*/
  new Map();
const EMPTY_ARR: readonly never[] =
  /*#__PURE__*/
  Object.freeze([]);
const NOOP = () => {};

export const updateLocators =
  /*#__PURE__*/
  new WeakMap<
    object,
    (editor: Editor, tx: Transaction, args: readonly unknown[]) => Transaction
  >();
const BUILTIN_EDITOR_COMMANDS =
  /*#__PURE__*/
  (() =>
    new Set(
      'addMark delete deleteSlice deleteText insertBreak insertNodes insertText redo removeMark removeNodes replaceSlice select setNodes splitNodes toggleMark undo unwrapNodes wrapNodes'.split(
        ' '
      )
    ))();

export const resolveCommandName = (cmd: unknown): string => {
  const d = asObject(cmd);
  return (
    asString(cmd) ??
    asString(d?.name) ??
    asString(d?.key) ??
    (typeof cmd === 'number' || typeof cmd === 'boolean' ? String(cmd) : '')
  );
};

const initObj = (raw: unknown): Record<string, unknown> => {
  const v = isFn(raw) ? raw() : raw;
  return isObj(v) ? v : {};
};
const pushUnique = <T>(list: T[], item: T, same: (x: T) => boolean): void => {
  if (!list.some(same)) list.push(item);
};
const runCleanups = (cleanups: Array<() => void>): void => {
  for (let i = cleanups.length - 1; i >= 0; i--) {
    try {
      cleanups[i]();
    } catch {
      // isolate plugin cleanup errors
    }
  }
  cleanups.length = 0;
};
const clearRecordActivations = (rec: ActivationBucket): void => {
  runCleanups(rec.cleanups);
  rec.beforePub.length = 0;
  rec.actCommits.length = 0;
  rec.actKeys.clear();
};

const DEFAULT_PLUGIN_READS = {
  list: () => [],
  reviewOf: () => ({ marks: [] }),
};
const makeSchemaObj = (element: unknown, type: string, key = type) => ({
  element: element ?? {},
  key,
  mark: {} as Record<string, never>,
  property: {} as Record<string, never>,
  type,
});
const mergeOwnKeys = (...targets: Array<object | null | undefined>) => [
  ...new Set(targets.flatMap((t) => (t ? Reflect.ownKeys(t) : []))),
];
const unwrapHandleArg = (handle: unknown) => {
  const raw = asObject(handle) as
    | {
        readonly __configured?: boolean;
        readonly base?: unknown;
        readonly handle?: AnyPluginHandle;
        readonly key?: string;
        readonly name?: unknown;
      }
    | undefined;
  const nested = raw?.handle;
  const unwrapped =
    nested && (raw?.__configured || isString(nested.key))
      ? nested
      : (raw as unknown as AnyPluginHandle | undefined);
  return {
    key: isString(handle) ? handle : (unwrapped?.key ?? raw?.key ?? ''),
    raw,
    unwrapped,
  };
};
const collectCorrections = (
  layer: Record<string, unknown>,
  key: string,
  out: PluginCorrectionEntry[]
) => {
  for (const c of asArr(layer.corrections)) {
    if (isObj(c) && isFn(c.correct)) {
      out.push({ correct: c.correct, pluginKey: key });
    }
  }
  if (isFn(layer.normalize)) {
    out.push({ normalize: layer.normalize, pluginKey: key });
  }
};

const makePluginInstance = <THandle extends HandleLike>(opts: {
  readonly access: PluginHandleAccess<any, any, any, any>;
  readonly installed: boolean;
  readonly key: string;
  readonly meta?: PluginReadMeta;
  readonly read: unknown;
  readonly schema: ReturnType<typeof makeSchemaObj>;
  readonly shortcuts?: unknown;
  readonly spec?: Record<string, unknown>;
  readonly update: unknown;
  readonly viewStore: StateStore<Record<string, unknown>>;
}): PluginInstanceAccess<THandle> => {
  const { access, installed, key, meta, read, schema, spec, update } = opts;
  return {
    ...access,
    commands: access.do,
    component: access.options?.component ?? spec?.component,
    contributions: meta?.contributions ?? asArr(spec?.contributions),
    dataTransferFormats: meta?.formats ?? [],
    get initialState() {
      return {
        ...initObj(spec?.initialState),
        ...initObj(access.options?.initialState),
      };
    },
    inject: access.options?.inject ?? spec?.inject ?? {},
    installed,
    key,
    name: key,
    on: meta?.on ?? asObject(spec?.on) ?? {},
    read,
    rules: access.options?.rules ?? spec?.rules ?? {},
    get schema() {
      if (!installed) throw new Error(`Plugin "${key}" is not installed`);
      return schema;
    },
    shortcuts: opts.shortcuts ?? meta?.shortcuts ?? spec?.shortcuts ?? {},
    slots: meta?.slots ?? spec?.slots ?? {},
    store: access.state,
    targetPlugins: (
      access.options?.targetPlugins ??
      spec?.targetPlugins ??
      []
    ).map((t: unknown) => (isString(t) ? { name: t } : t)),
    update,
    viewStore: opts.viewStore,
  } as unknown as PluginInstanceAccess<THandle>;
};

export const buildEmptyPluginInstance = <THandle extends HandleLike>(
  key: string,
  emptyState: StateStore<Record<string, unknown>> = createStateStore<
    Record<string, unknown>
  >({})
): PluginInstanceAccess<THandle> => {
  const emptySurface = {};
  return makePluginInstance<THandle>({
    access: { api: {}, do: {}, options: {}, state: emptyState },
    installed: false,
    key,
    read: DEFAULT_PLUGIN_READS,
    schema: makeSchemaObj({}, key),
    update: Object.assign(() => emptySurface, emptySurface),
    viewStore: emptyState,
  });
};

export interface PluginRuntimeHost {
  readonly clonePluginOptions?: boolean;
  readonly getActiveKit: () => CompiledKit;
  readonly getActiveUpdateTx: () => Transaction | null;
  readonly getEditor: () => Editor;
  readonly getSession: () => InternalSession;
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly optionOverrides: Map<string, Record<string, unknown>>;
  readonly setActiveUpdateTx: (tx: Transaction | null) => void;
  readonly skipPluginActivation?: boolean;
  readonly tx: Editor['tx'];
}

export const getTransferFormats = (editor: Editor) => {
  const raw = getEditorPluginRuntime(editor)?.transferFormats;
  return raw?.length
    ? (getTransferFormatsService()?.snapshot(editor, raw) ?? [])
    : [];
};

type PluginViewResolution = {
  readonly access: PluginHandleAccess<any, any, any, any>;
  readonly readMeta: PluginReadMeta;
  readonly viewStore: StateStore<Record<string, unknown>>;
};

const emptyDerived = () => ({
  afterPublish: [] as Array<(commit: Commit) => void>,
  beforePublish: [] as BeforePublishHandler[],
  cmdMw: new Map<string, MiddlewareFn[]>(),
  commit: [] as Array<(commit: Commit) => void>,
  corrections: [] as PluginCorrectionEntry[],
  invariants: [] as PluginInvariantEntry[],
  nodeChange: [] as Array<(commit: Commit) => void>,
  readMw: new Map<string, MiddlewareFn[]>(),
  textChange: [] as Array<(commit: Commit) => void>,
});

type DerivedPluginHooks = ReturnType<typeof emptyDerived>;

export interface PluginRuntime {
  readonly activateKitLifecyclePlugins: (kit: CompiledKit) => void;
  readonly bindUpdateSurface: (
    surface: Record<string, unknown>,
    options?: Record<string, unknown>,
    targetEditor?: Editor
  ) => Record<string, unknown>;
  readonly cleanupAll: () => void;
  readonly deactivate: (handle: AnyPluginHandle) => void;
  readonly extensionFormats: (handle: AnyPluginHandle) => readonly unknown[];
  readonly getDerived: () => DerivedPluginHooks;
  readonly getPluginInstance: <THandle extends HandleLike>(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly getRuntimeSlots: (
    key: string,
    handle: AnyPluginHandle
  ) => Readonly<Record<string, unknown>> | undefined;
  readonly hasCommandMiddleware: (cmdName: string) => boolean;
  readonly hasReadMiddleware: (readName: string) => boolean;
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly onSessionSwapped: (
    switchToNext: () => void,
    revertToPrev: () => void
  ) => void;
  readonly resolveInstalledPluginApi: (
    keys: readonly string[]
  ) => Record<string, unknown> | undefined;
  readonly resolvePlugin: (
    key: string,
    handle: AnyPluginHandle
  ) => PluginHandleAccess<any, any, any, any>;
  readonly resolvePluginForView: (
    viewEditor: Editor,
    key: string,
    handle: AnyPluginHandle,
    wrapState: <T extends object>(store: StateStore<T>) => StateStore<T>,
    onPartial?: (partial: PluginViewResolution) => void
  ) => PluginViewResolution;
  readonly resolveTxPlugin: (
    txEditor: Editor,
    handle: AnyPluginHandle,
    tx: Transaction
  ) => Record<string, unknown>;
  readonly runWithCommandMiddleware: <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor,
    probe?: (fn: (tx: Transaction) => void) => boolean
  ) => T;
  readonly runWithReadMiddleware: <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ) => T;
  readonly runtimeContentAttributes: ReadonlyArray<{
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly pluginKey: string;
  }>;
  readonly runtimeDecorators: ReadonlyArray<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }>;
  readonly runtimeShortcuts: CompiledKit['shortcuts'];
  readonly transferFormats: ReturnType<typeof compileTransferFormats>;
}

const viewStateOwners =
  /*#__PURE__*/
  new WeakMap<Editor, object>();
export const bindPluginViewState = (view: Editor, owner: object): void => {
  viewStateOwners.set(view, owner);
};

export const EDITOR_PLUGIN_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, PluginRuntime>();

export function getEditorPluginRuntime(
  editor: Editor
): PluginRuntime | undefined {
  for (
    let cur: Editor | undefined = editor;
    cur;
    cur = EDITOR_INTERNALS.get(cur)?.parentEditor
  ) {
    const rt = EDITOR_PLUGIN_RUNTIMES.get(cur);
    if (rt) return rt;
  }
  return undefined;
}

export const getEditorRuntimePluginSlots = (
  editor: Editor,
  entry: CompiledPluginEntry
): Readonly<Record<string, unknown>> | undefined => {
  const rt = getEditorPluginRuntime(editor);
  return rt
    ? rt.getRuntimeSlots(entry.key, entry.handle)
    : (editor.plugin(entry.handle).slots as
        | Readonly<Record<string, unknown>>
        | undefined);
};

interface KernelShared {
  readonly getDerived: () => DerivedPluginHooks;
  readonly lifecycleByLineage: Map<symbol, PluginLifecycleRecord>;
  readonly makeLiveStore: (
    h: AnyPluginHandle,
    opts: Record<string, unknown> | undefined,
    isView: boolean,
    ownerEditor?: Editor
  ) => StateStore<any>;
  readonly preparePluginEntry: (
    key: string,
    handle: AnyPluginHandle
  ) => {
    readonly activeHandle: AnyPluginHandle;
    readonly entry: CompiledPluginEntry | undefined;
    readonly resolvedOptions: Record<string, unknown>;
  };
  readonly resolvePlugin: PluginRuntime['resolvePlugin'];
  readonly resolving: Map<
    AnyPluginHandle,
    {
      readonly access: PluginHandleAccess<any, any, any, any>;
      readonly readMeta?: PluginReadMeta;
    }
  >;
  readonly resolvingPluginKeys: Set<string>;
}

type RichPluginExtension = ReturnType<typeof createRichPluginExtension>;

/** Shared kernel plugin lifecycle runtime; extended by StandardSurfacesPlugin when installed. */
export function createKernelPluginRuntime(
  host: PluginRuntimeHost,
  createRich?: (
    host: PluginRuntimeHost,
    shared: KernelShared
  ) => RichPluginExtension
): PluginRuntime {
  const lifecycleByLineage = new Map<symbol, PluginLifecycleRecord>();
  const resolving = new Map<
    AnyPluginHandle,
    {
      readonly access: PluginHandleAccess<any, any, any, any>;
      readonly readMeta?: PluginReadMeta;
    }
  >();
  const resolvingPluginKeys = new Set<string>();

  let derivedDirty = true;
  let derived = emptyDerived();
  const getDerived = () => {
    if (!derivedDirty) return derived;
    derivedDirty = false;
    derived = emptyDerived();
    for (const rec of lifecycleByLineage.values()) {
      derived.beforePublish.push(...rec.transactionChanges, ...rec.beforePub);
      derived.commit.push(...rec.staticCommits);
      derived.afterPublish.push(...rec.afterPublish, ...rec.actCommits);
      derived.invariants.push(...rec.invariants);
      derived.corrections.push(...rec.corrections);
      rich?.decorateDerived(rec, derived);
    }
    return derived;
  };

  const makeLiveStore = (
    h: AnyPluginHandle,
    opts: Record<string, unknown> | undefined,
    isView: boolean,
    ownerEditor?: Editor
  ): StateStore<any> => {
    const get = () => {
      const session = host.getSession();
      const map =
        isView && rich
          ? rich.getViewStoreMap(session, ownerEditor)
          : session.pluginStates;
      return getOrInit(map, getPluginLineage(h), () =>
        createStateStore({
          ...(isView && rich
            ? initObj(rich.resolveViewStateSpec(h))
            : isFn(h.spec.stateFields)
              ? h.spec.stateFields()
              : initObj(h.spec.initialState)),
          ...initObj(isView ? opts?.initialViewState : opts?.initialState),
        })
      );
    };
    return {
      get: ((k?: any) => get().get(k)) as any,
      set: ((...a: [any, any?]) => get().set(...a)) as any,
      snapshot: () => get().snapshot(),
      subscribe: (l) => get().subscribe(l),
    };
  };

  const runActivateBindings = (
    bindings: readonly ActivateStepBinding[],
    bucket: ActivationBucket,
    bestEffort = false,
    skipExisting = false
  ): void => {
    const editor = host.getEditor();
    const onCleanup = (fn: unknown) => {
      if (isFn(fn)) bucket.cleanups.push(fn as () => void);
    };
    for (const b of bindings) {
      if (skipExisting && bucket.actKeys.has(b.key)) continue;
      try {
        onCleanup(
          b.fn({
            ...b.ctx,
            acquire: (fn?: AnyFn) => {
              if (!isFn(fn)) return NOOP;
              const rel = fn();
              onCleanup(rel);
              return rel;
            },
            afterPublish: (fn: unknown) => {
              if (isFn(fn)) {
                bucket.actCommits.push((commit) =>
                  fn({ ...b.ctx, commit, editor })
                );
              }
            },
            beforePublish: (fn: unknown) => {
              if (isFn(fn)) {
                bucket.beforePub.push((payload) =>
                  fn({ ...b.ctx, ...payload })
                );
              }
            },
            onCleanup,
          })
        );
        bucket.actKeys.add(b.key);
      } catch (error) {
        if (!bestEffort) throw error;
      }
    }
  };

  const preparePluginEntry = (key: string, handle: AnyPluginHandle) => {
    const entry = host.getActiveKit().pluginsByKey.get(key);
    if (entry && getPluginLineage(entry.handle) !== getPluginLineage(handle)) {
      throw new Error(
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage (different descriptor family)`
      );
    }
    const activeHandle = entry?.handle ?? handle;
    const defaultOpts = activeHandle.defaultOptions as Record<string, unknown>;
    const overrideOpts = host.optionOverrides.get(key);
    const merged: Record<string, unknown> = rich
      ? rich.resolveOptions(
          activeHandle,
          entry?.options,
          key,
          defaultOpts,
          overrideOpts
        )
      : { ...defaultOpts, ...entry?.options, ...overrideOpts };
    return {
      activeHandle,
      entry,
      resolvedOptions: host.clonePluginOptions ? cloneValue(merged) : merged,
    };
  };

  const evaluateKernel = (
    activeHandle: AnyPluginHandle,
    key: string,
    opts: Record<string, unknown>,
    state: StateStore<any>
  ): PluginStaticBucket & {
    readonly access: PluginHandleAccess<any, any, any, any>;
  } => {
    const editor = host.getEditor();
    const spec = activeHandle.spec as unknown as Record<string, unknown>;
    const ctx = { editor, options: opts, state, store: state };
    const api = isFn(spec.api)
      ? (spec.api(ctx) as Record<string, unknown>)
      : {};
    const access: PluginHandleAccess<any, any, any, any> = {
      api: Object.freeze({ ...api }),
      do: isFn(spec.commands) ? extractDualBundle(spec.commands(ctx)).map : {},
      options: opts,
      state,
    };
    const actCtx = { ...ctx, api: access.api };
    const corrections: PluginCorrectionEntry[] = [];
    collectCorrections(spec, key, corrections);
    const onCommit = asObject(spec.on)?.commit;
    return {
      access,
      actSpecs: getPluginActivateSteps(activeHandle).map((fn) => ({
        ctx: actCtx,
        fn,
        key: fn,
      })),
      afterPublish: isFn(spec.afterPublish)
        ? [
            (commit) =>
              (spec.afterPublish as AnyFn)({ ...actCtx, commit, editor }),
          ]
        : [],
      cmdMw: [],
      corrections,
      invariants: [],
      readMw: [],
      staticCommits: isFn(onCommit)
        ? [(commit) => onCommit({ ...actCtx, commit, editor })]
        : [],
      transactionChanges: [],
    };
  };

  let batchHooks: {
    readonly onDeactivate: (
      lineage: symbol,
      rec: PluginLifecycleRecord
    ) => void;
    readonly onNewCleanups: (cleanups: ReadonlyArray<() => void>) => void;
    readonly onPrevRec: (
      lineage: symbol,
      prev: PluginLifecycleRecord | undefined
    ) => void;
  } | null = null;
  const reactivateRecordBestEffort = (rec: PluginLifecycleRecord): void => {
    if (host.skipPluginActivation || !rec.actSpecs.length) return;
    clearRecordActivations(rec);
    runActivateBindings(rec.actSpecs, rec, true);
  };

  const resolvePlugin = (
    key: string,
    handle: AnyPluginHandle
  ): PluginHandleAccess<any, any, any, any> => {
    const { activeHandle, entry, resolvedOptions } = preparePluginEntry(
      key,
      handle
    );
    const lineage = getPluginLineage(activeHandle);
    const existingRec = lifecycleByLineage.get(lineage);
    const allowsToggle = rich
      ? rich.allowsToggle(
          host.getActiveKit(),
          entry?.elementType ?? activeHandle.spec.node?.type ?? key
        )
      : false;
    const optionsUnchanged = Boolean(
      existingRec && sameValue(existingRec.opts, resolvedOptions)
    );
    if (
      existingRec &&
      existingRec.handle === activeHandle &&
      existingRec.allowsToggle === allowsToggle &&
      optionsUnchanged
    ) {
      return existingRec.access;
    }
    const inFlight = resolving.get(activeHandle);
    if (inFlight) return inFlight.access;

    const bucket: ActivationBucket = {
      actCommits: [],
      actKeys: new Set(),
      beforePub: [],
      cleanups: [],
    };
    let deactivatedExisting = false;
    try {
      const state = makeLiveStore(activeHandle, resolvedOptions, false);
      const evaluated = rich
        ? rich.evaluate(
            activeHandle,
            key,
            resolvedOptions,
            state,
            makeLiveStore(activeHandle, resolvedOptions, true),
            host.getEditor(),
            Boolean(entry),
            (partial) => {
              resolving.set(activeHandle, partial);
              resolvingPluginKeys.add(key);
            }
          )
        : evaluateKernel(activeHandle, key, resolvedOptions, state);
      const reuse = Boolean(
        rich &&
        existingRec &&
        optionsUnchanged &&
        isDescendantHandle(activeHandle, existingRec.handle)
      );
      if (existingRec && !reuse) {
        batchHooks?.onPrevRec(lineage, existingRec);
        runCleanups(existingRec.cleanups);
        deactivatedExisting = true;
        batchHooks?.onDeactivate(lineage, existingRec);
      }
      if (entry && !host.skipPluginActivation) {
        if (reuse && existingRec) {
          for (const prevKey of existingRec.actKeys) {
            bucket.actKeys.add(prevKey);
          }
        }
        runActivateBindings(evaluated.actSpecs, bucket, false, reuse);
      }
      batchHooks?.onPrevRec(lineage, existingRec);
      batchHooks?.onNewCleanups(bucket.cleanups);
      lifecycleByLineage.set(lineage, {
        ...evaluated,
        ...(existingRec && reuse
          ? {
              actCommits: [...existingRec.actCommits, ...bucket.actCommits],
              actKeys: bucket.actKeys,
              beforePub: [...existingRec.beforePub, ...bucket.beforePub],
              cleanups: [...existingRec.cleanups, ...bucket.cleanups],
            }
          : bucket),
        allowsToggle,
        handle: activeHandle,
        opts: { ...resolvedOptions },
      });
      rich?.onCacheInvalidate(key);
      derivedDirty = true;
      return evaluated.access;
    } catch (error) {
      runCleanups(bucket.cleanups);
      if (!batchHooks && deactivatedExisting && existingRec) {
        reactivateRecordBestEffort(existingRec);
      }
      throw error;
    } finally {
      resolving.delete(activeHandle);
      resolvingPluginKeys.delete(key);
    }
  };

  const shared: KernelShared = {
    getDerived,
    lifecycleByLineage,
    makeLiveStore,
    preparePluginEntry,
    resolvePlugin,
    resolving,
    resolvingPluginKeys,
  };
  let rich = (createRich ?? getRichPluginExtension())?.(host, shared) as
    | RichPluginExtension
    | undefined;

  return {
    activateKitLifecyclePlugins: (kitToScan) => {
      const scan = () => {
        const activated: CompiledPluginEntry[] = [];
        for (const entry of kitToScan.pluginsOrdered) {
          const spec = entry.handle.spec as unknown as Record<string, unknown>;
          if (Array.isArray(spec.stateFields)) {
            const fields = host.getSession().stateFields;
            for (const f of spec.stateFields) {
              if (!fields.has(f)) fields.set(f, f.initial());
            }
          }
          const isCandidate = rich
            ? rich.isLifecycleCandidate(entry, spec)
            : Boolean(
                isFn(spec.activate) ||
                isFn(spec.afterPublish) ||
                isFn(spec.normalize) ||
                isObj(spec.on) ||
                asArr(spec.corrections).length
              );
          if (isCandidate) {
            resolvePlugin(entry.key, entry.handle);
            activated.push(entry);
          }
        }
        rich?.compileFormats(kitToScan, activated);
      };
      try {
        if (rich?.onActivateBatch) {
          const prevHooks = batchHooks;
          try {
            rich.onActivateBatch((hooks) => {
              batchHooks = hooks;
              scan();
            }, reactivateRecordBestEffort);
          } finally {
            batchHooks = prevHooks;
          }
        } else scan();
      } finally {
        derivedDirty = true;
      }
    },
    bindUpdateSurface: (surface, options, targetEditor) =>
      rich ? rich.bindUpdateSurface(surface, options, targetEditor) : surface,
    cleanupAll: () => {
      for (const rec of lifecycleByLineage.values()) runCleanups(rec.cleanups);
      lifecycleByLineage.clear();
      rich?.cleanup();
      derivedDirty = true;
      getDerived();
    },
    deactivate: (handle) => {
      const lineage = getPluginLineage(handle);
      const record = lifecycleByLineage.get(lineage);
      if (!record) return;
      runCleanups(record.cleanups);
      lifecycleByLineage.delete(lineage);
      rich?.onCacheInvalidate(handle.key);
      derivedDirty = true;
    },
    extensionFormats: (handle) =>
      lifecycleByLineage.get(getPluginLineage(handle))?.readMeta
        ?.extensionFormats ?? EMPTY_ARR,
    getDerived,
    getPluginInstance: <THandle extends HandleLike>(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      if (rich) return rich.getPluginInstance(handle);
      const { key, unwrapped } = unwrapHandleArg(handle);
      const entry = host.getActiveKit().pluginsByKey.get(key);
      if (!entry) return buildEmptyPluginInstance<THandle>(key);
      const ed = host.getEditor();
      const access = isFn(unwrapped?.of)
        ? unwrapped.of(ed)
        : resolvePlugin(key, entry.handle);
      const { spec } = entry.handle;
      const schemaObj = makeSchemaObj(
        host.getActiveKit().schema.element(entry.elementType ?? key),
        entry.elementType ?? key,
        key
      );
      const extraRead = isFn(spec.read)
        ? asObject(
            spec.read({
              document: ed.read.value(),
              editor: ed,
              options: access.options,
              selection: ed.read.selection(),
              state: ed.read,
              store: access.state,
              viewStore: access.state,
            })
          )
        : undefined;
      const specUpdate = spec.update;
      const update: Record<string, unknown> = isFn(specUpdate)
        ? new Proxy(access.do as Record<string, unknown>, {
            get: (t, p) =>
              p in t || !isString(p)
                ? Reflect.get(t, p)
                : (...args: unknown[]) => {
                    const run = (tx: Transaction) =>
                      (
                        asObject(
                          specUpdate({
                            editor: ed,
                            options: access.options,
                            schema: schemaObj,
                            store: access.state,
                            tx,
                          })
                        )?.[p] as AnyFn | undefined
                      )?.(...args);
                    const activeTx = host.getActiveUpdateTx();
                    if (activeTx) return run(activeTx);
                    let res: unknown;
                    ed.tx((tx) => {
                      res = run(tx);
                    });
                    return res;
                  },
          })
        : access.do;
      return makePluginInstance<THandle>({
        access,
        installed: true,
        key,
        read: extraRead ? { ...access.api, ...extraRead } : access.api,
        schema: schemaObj,
        spec: spec as unknown as Record<string, unknown>,
        update,
        viewStore: access.state,
      });
    },
    getRuntimeSlots: (key, handle) => rich?.getRuntimeSlots(key, handle),
    hasCommandMiddleware: (n) => rich?.hasCommandMiddleware(n) ?? false,
    hasReadMiddleware: (n) => rich?.hasReadMiddleware(n) ?? false,
    lifecycleErrorSink: host.lifecycleErrorSink,
    onSessionSwapped: (switchToNext, revertToPrev) => {
      const targets = [...lifecycleByLineage.values()].filter(
        (rec) => rec.cleanups.length || rec.actSpecs.length
      );
      for (const rec of targets) clearRecordActivations(rec);
      switchToNext();
      const activated: PluginLifecycleRecord[] = [];
      try {
        if (!host.skipPluginActivation) {
          for (const rec of targets) {
            activated.push(rec);
            runActivateBindings(rec.actSpecs, rec);
          }
        }
      } catch (error) {
        for (let i = activated.length - 1; i >= 0; i--) {
          clearRecordActivations(activated[i]);
        }
        revertToPrev();
        for (const rec of targets) reactivateRecordBestEffort(rec);
        throw error;
      } finally {
        rich?.onCacheInvalidate();
        derivedDirty = true;
      }
    },
    resolveInstalledPluginApi: (keys) => {
      const activeKit = host.getActiveKit();
      for (const key of keys) {
        const entry = activeKit.pluginsByKey.get(key);
        if (entry) {
          return resolving.has(entry.handle) || resolvingPluginKeys.has(key)
            ? undefined
            : (resolvePlugin(key, entry.handle).api as Record<string, unknown>);
        }
      }
      return undefined;
    },
    resolvePlugin,
    resolvePluginForView: (v, k, h, w, p) => {
      rich ??= getRichPluginExtension()?.(host, shared) as
        | RichPluginExtension
        | undefined;
      if (!rich) throw new Error('StandardSurfacesPlugin required');
      return rich.resolvePluginForView(v, k, h, w, p);
    },
    resolveTxPlugin: (txEditor, handle, tx) => {
      const inst = txEditor.plugin(handle);
      const { key, unwrapped } = unwrapHandleArg(handle);
      const activeKit = host.getActiveKit();
      const rawHandle = unwrapped ?? handle;
      const spec = (activeKit.pluginsByKey.get(key)?.handle.spec ??
        rawHandle?.spec) as unknown as Record<string, unknown> | undefined;
      const nodeType = inst.schema?.type ?? rawHandle?.key ?? key;
      const updateMethods: Record<string, unknown> = isFn(spec?.update)
        ? (spec.update({
            editor: txEditor,
            options: inst.options,
            schema: { type: nodeType },
            store: inst.store,
            tx: host.getActiveUpdateTx() ?? tx,
          }) ?? {})
        : {};
      if (rich) rich.wrapTxUpdates(rawHandle.key, updateMethods, txEditor);
      const merged: Record<string, unknown> = {
        ...inst.api,
        ...inst.commands,
        ...updateMethods,
        api: inst.api,
        commands: inst.commands,
        do: inst.do,
        ...(rich && !('update' in updateMethods)
          ? { update: inst.update }
          : {}),
      };
      if (rich) {
        rich.addNodeCommands(merged, nodeType, tx, activeKit.schema);
      }
      return merged;
    },
    runWithCommandMiddleware: (n, i, fn, e, p) =>
      rich ? rich.runWithCommandMiddleware(n, i, fn, e, p) : fn(i),
    runWithReadMiddleware: (n, i, fn, e) =>
      rich ? rich.runWithReadMiddleware(n, i, fn, e) : fn(i),
    runtimeContentAttributes: rich?.runtimeContentAttributes ?? EMPTY_ARR,
    runtimeDecorators: rich?.runtimeDecorators ?? EMPTY_ARR,
    runtimeShortcuts: rich?.runtimeShortcuts ?? EMPTY_MAP,
    get transferFormats() {
      return rich ? rich.transferFormats() : [];
    },
  };
}

const makeAround =
  (brand: '__around' | '__readAround', targetKey: 'command' | 'read') =>
  (target: unknown, handler: MiddlewareFn) => ({
    [brand]: true as const,
    handler,
    [targetKey]: resolveCommandName(target),
  });
const registerAroundMiddleware =
  /*#__PURE__*/
  makeAround('__around', 'command');
const registerReadAroundMiddleware =
  /*#__PURE__*/
  makeAround('__readAround', 'read');
const registerHandleMiddleware = (
  cmd: unknown,
  fn: (ctx: Record<string, unknown>) => unknown
) =>
  registerAroundMiddleware(cmd, (ctx) => {
    const { state, tx } = ctx;
    const next = (r: unknown) =>
      (r === false || r === undefined) && isFn(ctx.next) ? ctx.next() : r;
    if (!isObj(state) || !tx) return next(fn(ctx));
    type Author = (tx: Transaction) => void;
    const specs = new Map<object, readonly Author[]>();
    const build = (list: readonly Author[]) => {
      const s = {};
      specs.set(s, list);
      return s;
    };
    const transaction = Object.assign((a: Author) => build([a]), {
      extend: (base: object, a: Author) =>
        build([...(specs.get(base) ?? []), a]),
    });
    const res = fn({
      ...ctx,
      state: Object.assign(Object.create(state), { transaction }),
    });
    const authors = isObj(res) ? specs.get(res) : undefined;
    if (!authors) return next(res);
    for (const a of authors) a(tx as Transaction);
    return true;
  });

const collectMiddlewares = (
  rawList: readonly unknown[],
  brandKey: '__around' | '__readAround',
  targetKey: 'command' | 'read',
  out: MwEntry[]
): void => {
  for (const item of rawList) {
    if (isObj(item) && item[brandKey] === true && isFn(item.handler)) {
      const target = item[targetKey];
      if (isString(target) && target.length) {
        out.push({ fn: item.handler as MiddlewareFn, key: target });
      }
    }
  }
};

export const mergeCommitMeta = (
  base: CommitMeta | undefined,
  extra: CommitMeta | undefined
): CommitMeta | undefined => {
  if (!base || !extra) return base ?? extra;
  const tags = (t: unknown) =>
    isString(t) ? [t] : Array.isArray(t) ? t.filter(isString) : [];
  const merged = [...tags(base.tags), ...tags(extra.tags)];
  return { ...base, ...extra, ...(merged.length ? { tags: merged } : {}) };
};

function createRichPluginExtension(
  host: PluginRuntimeHost,
  shared: KernelShared
) {
  const {
    getDerived,
    lifecycleByLineage,
    makeLiveStore,
    preparePluginEntry,
    resolvePlugin,
    resolving,
    resolvingPluginKeys,
  } = shared;
  const attachedUpdateFns = new WeakSet<AnyFn>();
  let pendingUpdateMeta: CommitMeta | undefined;
  let transferFormats: ReturnType<typeof compileTransferFormats> = [];
  let cachedInstanceKit: CompiledKit | null = null;
  const pluginInstanceCache = new Map<string, PluginInstanceAccess<any>>();
  const configurations = new WeakMap<object, Record<string, unknown>>();
  const viewStoresBySession = new WeakMap<
    InternalSession,
    WeakMap<object, Map<symbol, StateStore<Record<string, unknown>>>>
  >();
  const getViewStoreMap = (
    session: InternalSession,
    target = host.getEditor()
  ) => {
    if (
      target === host.getEditor() &&
      !EDITOR_INTERNALS.get(target)?.parentEditor
    ) {
      return session.pluginViewStores;
    }
    const byEd = getOrInit(viewStoresBySession, session, () => new WeakMap());
    return getOrInit(
      byEd,
      viewStateOwners.get(target) ?? target,
      () => byEd.get(target) ?? new Map()
    );
  };
  const resolveViewStateSpec = (handle: AnyPluginHandle): unknown => {
    const seen = new Set<AnyPluginHandle>();
    let cur: AnyPluginHandle | undefined = handle;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const v = cur.spec?.initialViewState ?? cur.spec?.viewState;
      if (v !== undefined) return v;
      cur =
        (cur as AnyPluginHandle & { readonly base?: AnyPluginHandle }).base ??
        getPluginParent(cur);
    }
    return undefined;
  };
  const runtimeContentAttributes: Array<{
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly pluginKey: string;
  }> = [];
  const runtimeDecorators: Array<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }> = [];
  const runtimeShortcuts = new Map<
    string,
    Array<{
      readonly handler: PluginShortcutHandler;
      readonly pluginKey: string;
      readonly readOnly: boolean;
    }>
  >();

  const mwFor = (isRead: boolean, name: string) =>
    (isRead ? getDerived().readMw : getDerived().cmdMw).get(name);
  const findMwKey = (isRead: boolean, key: string, prop: string) =>
    mwFor(isRead, `${key}.${prop}`)?.length
      ? `${key}.${prop}`
      : mwFor(isRead, prop)?.length
        ? prop
        : null;

  const runMw = <T>(
    isRead: boolean,
    name: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor,
    probe?: (fn: (tx: Transaction) => void) => boolean
  ): T => {
    const list = mwFor(isRead, name);
    if (!list?.length) return baseFn(initialInput);
    const editor = invokingEditor ?? host.getEditor();
    const execTx = probe ?? (invokingEditor ? invokingEditor.tx : host.tx);
    const state = isRead
      ? editor.read
      : Object.assign(Object.create(editor.read), {
          transaction: Object.assign(
            (fn: (t: Transaction) => void, meta?: CommitMeta) =>
              execTx((tx) => {
                const prev = commandTransactions.get(tx.effects);
                commandTransactions.set(tx.effects, fn);
                try {
                  fn(tx);
                } finally {
                  if (prev) commandTransactions.set(tx.effects, prev);
                  else commandTransactions.delete(tx.effects);
                }
              }, meta),
            {
              extend: (
                base: unknown,
                fn: (t: Transaction) => void,
                meta?: CommitMeta
              ) => {
                const bm: CommitMeta | undefined =
                  asObject(asObject(base)?.meta) ?? editor.lastCommit()?.meta;
                return execTx(fn, {
                  ...(bm?.origin !== undefined && { origin: bm.origin }),
                  ...(bm?.userId !== undefined && { userId: bm.userId }),
                  ...meta,
                  merge: true,
                });
              },
            }
          ),
        });
    const dispatch = (i: number, input: unknown): unknown => {
      if (i >= list.length) return baseFn(input);
      const next = (...a: unknown[]) =>
        dispatch(i + 1, a.length ? a[0] : input);
      return list[i](
        isRead
          ? { editor, input, next, state }
          : {
              editor,
              input,
              next: Object.assign(next, {
                after: (cb?: unknown, v?: unknown) =>
                  isFn(cb) ? cb(next()) : v !== undefined ? next(v) : next(),
              }),
              state,
              tx: host.getActiveUpdateTx(),
            }
      );
    };
    return dispatch(0, initialInput) as T;
  };

  const dispatchWrapped = (
    key: string,
    prop: string,
    fn: AnyFn,
    args: unknown[],
    targetEditor: Editor,
    isRead: boolean
  ): unknown => {
    const mwKey = findMwKey(isRead, key, prop);
    return mwKey
      ? runMw(
          isRead,
          mwKey,
          args[0],
          (resolved) =>
            !args.length && resolved === undefined
              ? fn()
              : fn(resolved, ...args.slice(1)),
          targetEditor
        )
      : fn(...args);
  };

  const invokeUpdate = (
    editor: Editor,
    fn: AnyFn,
    args: unknown[],
    attached: boolean
  ) => {
    let result: unknown;
    const commit = editor.tx((tx) => {
      const prev = host.getActiveUpdateTx();
      host.setActiveUpdateTx(
        attached ? (updateLocators.get(fn)?.(editor, tx, args) ?? tx) : tx
      );
      try {
        result = fn(...args);
      } finally {
        host.setActiveUpdateTx(prev);
      }
    }, pendingUpdateMeta);
    return attached &&
      commit === null &&
      EDITOR_INTERNALS.get(editor)?.getLastRefusal?.() !== undefined
      ? undefined
      : result;
  };

  const wrapCmd = (
    pluginKey: string,
    cmd: string,
    fn: AnyFn,
    targetEditor: Editor,
    mode: 'attached' | 'command' | 'tx',
    thisArg?: unknown
  ): AnyFn => {
    const base: AnyFn =
      mode === 'attached'
        ? (...args: unknown[]) =>
            host.getActiveUpdateTx()
              ? fn(...args)
              : invokeUpdate(targetEditor, fn, args, true)
        : mode === 'tx'
          ? (...args: unknown[]) => Reflect.apply(fn, thisArg, args)
          : fn;
    const wrapped: AnyFn = (...args: unknown[]) => {
      const res = dispatchWrapped(
        pluginKey,
        cmd,
        base,
        args,
        targetEditor,
        false
      );
      if (
        mode === 'tx' &&
        res &&
        isFn((res as { readonly then?: unknown }).then)
      ) {
        throw new TypeError('Transaction authors must be synchronous');
      }
      return res;
    };
    if (mode === 'attached') attachedUpdateFns.add(wrapped);
    return wrapped;
  };

  const makeDynamicProxy = (
    target: Record<string, unknown>,
    get: (prop: PropertyKey) => unknown,
    sources: () => Array<object | null | undefined>
  ): Record<string, unknown> =>
    new Proxy(target, {
      get: (_, prop) => get(prop),
      getOwnPropertyDescriptor: (t, prop) => {
        const own = Reflect.getOwnPropertyDescriptor(t, prop);
        if (own && !own.configurable) return own;
        for (const src of sources()) {
          const d = src && Reflect.getOwnPropertyDescriptor(src, prop);
          if (d) return { ...d, configurable: true };
        }
        return undefined;
      },
      has: (_, prop) =>
        sources().some((src) =>
          Boolean(
            src &&
            (isFn(src) ? Object.hasOwn(src, prop) : Reflect.has(src, prop))
          )
        ),
      ownKeys: () => mergeOwnKeys(...sources()),
    });

  const bindUpdateSurface: PluginRuntime['bindUpdateSurface'] = (
    surface,
    options,
    targetEditor = host.getEditor()
  ) =>
    !isObj(options)
      ? surface
      : new Proxy(surface, {
          get(target, prop, receiver) {
            const val = Reflect.get(target, prop, receiver);
            if (!isFn(val)) return val;
            return (...args: unknown[]) => {
              const prevMeta = pendingUpdateMeta;
              pendingUpdateMeta = mergeCommitMeta(prevMeta, options);
              try {
                return attachedUpdateFns.has(val) || host.getActiveUpdateTx()
                  ? val(...args)
                  : invokeUpdate(targetEditor, val, args, false);
              } finally {
                pendingUpdateMeta = prevMeta;
              }
            };
          },
        });

  const buildSchemaObj = (
    activeKit: CompiledKit,
    activeHandle: AnyPluginHandle,
    nodeType: string,
    fallbackKey: string
  ) => {
    const markKey = asObject(asObject(activeHandle.spec.schema)?.mark)?.key;
    return makeSchemaObj(
      activeKit.schema.element(nodeType),
      nodeType,
      isString(markKey) && markKey.length ? markKey : fallbackKey
    );
  };

  const allowsToggle = (kit: CompiledKit, type: string) =>
    !kit.schema.isInline(type) &&
    !kit.schema.isVoid(type) &&
    Boolean(kit.schema.element(type)?.content?.allowsText) &&
    kit.schema.validateNodeProps?.({ children: [], type }) !== false;

  const evaluate = (
    activeHandle: AnyPluginHandle,
    key: string,
    resolvedOptions: Record<string, unknown>,
    state: StateStore<any>,
    viewStore: StateStore<Record<string, unknown>>,
    targetEditor: Editor,
    collectLifecycle: boolean,
    onPartial?: (partial: PluginViewResolution) => void
  ): PluginStaticBucket & {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
  } => {
    const activeKit = host.getActiveKit();
    const mergedApi: Record<string, unknown> = {};
    const mergedCommands: Record<string, unknown> = {};
    const mergedUpdates: Record<string, unknown> = {};
    const readFactories: Array<(c: any) => unknown> = [];
    const { spec } = activeHandle;
    if (isFn(spec.read)) readFactories.push(spec.read);
    const pluginSlots = {
      ...asObject(spec.slots),
      ...asObject(resolvedOptions.slots),
    };
    const pluginOn = { ...asObject(spec.on), ...asObject(resolvedOptions.on) };
    const pluginContributions = [...asArr(spec.contributions)];
    const pluginShortcuts: Record<string, unknown> =
      pluginShortcutsFor(
        activeHandle,
        spec.shortcuts,
        asObject(resolvedOptions.shortcuts)
      ) ?? {};

    let readCache:
      | readonly [
          InternalSession,
          number,
          number,
          unknown,
          Record<string, unknown>,
        ]
      | null = null;
    const getLiveReads = (): Record<string, unknown> => {
      if (!readFactories.length) return {};
      const sess = host.getSession();
      const st = state.snapshot();
      if (
        readCache &&
        readCache[0] === sess &&
        readCache[1] === sess.version &&
        readCache[2] === sess.readEpoch &&
        readCache[3] === st
      ) {
        return readCache[4];
      }
      let obj: Record<string, unknown> = {};
      const readCtx = {
        document: targetEditor.read.value(),
        editor: targetEditor,
        options: resolvedOptions,
        selection: targetEditor.read.selection(),
        state:
          isObj(st) && Object.keys(st).length
            ? Object.assign(Object.create(targetEditor.read), st)
            : targetEditor.read,
        store: state,
        viewStore,
      };
      for (const factory of readFactories) {
        const out = factory(readCtx);
        if (isFn(out)) obj = Object.assign(out, obj);
        else if (isObj(out)) Object.assign(obj, out);
      }
      readCache = [sess, sess.version, sess.readEpoch, st, obj];
      return obj;
    };

    const liveOwn = (prop: PropertyKey) => {
      if (!isString(prop) || !readFactories.length) return null;
      const live = getLiveReads();
      return Object.hasOwn(live, prop) ? live : null;
    };

    // Callable Proxy folding live read factories, mergedApi and default reads.
    const readProxy = makeDynamicProxy(
      ((...args: unknown[]) => {
        const cur = getLiveReads();
        return isFn(cur) ? Reflect.apply(cur, cur, args) : undefined;
      }) as unknown as Record<string, unknown>,
      (prop) => {
        if (!isString(prop)) return Reflect.get(mergedApi, prop);
        const live = liveOwn(prop);
        if (live) {
          const val = live[prop];
          return isFn(val)
            ? (...args: unknown[]) => {
                const fresh = getLiveReads()[prop];
                return dispatchWrapped(
                  key,
                  prop,
                  (...a: unknown[]) => (isFn(fresh) ? fresh(...a) : fresh),
                  args,
                  targetEditor,
                  true
                );
              }
            : dispatchWrapped(key, prop, () => val, [], targetEditor, true);
        }
        const base = Reflect.has(mergedApi, prop)
          ? Reflect.get(mergedApi, prop)
          : Reflect.get(DEFAULT_PLUGIN_READS, prop);
        return isFn(base) && findMwKey(true, key, prop)
          ? (...args: unknown[]) =>
              dispatchWrapped(key, prop, base, args, targetEditor, true)
          : base;
      },
      () => [
        readFactories.length ? getLiveReads() : null,
        mergedApi,
        DEFAULT_PLUGIN_READS,
      ]
    );

    // Single callable Proxy serving both `plugin.update(meta)` and `plugin.update.<cmd>`.
    const updateMethods = makeDynamicProxy(
      ((options?: Record<string, unknown>) =>
        bindUpdateSurface(
          updateMethods,
          options,
          targetEditor
        )) as unknown as Record<string, unknown>,
      (prop) => {
        if (prop in mergedUpdates) return Reflect.get(mergedUpdates, prop);
        if (prop in mergedCommands) return Reflect.get(mergedCommands, prop);
        if (liveOwn(prop)) {
          throw new TypeError(`${String(prop)} is read-only.`);
        }
        if (prop === 'text' || prop === 'nodes' || prop === 'selection') {
          throw new TypeError(`${String(prop)} is not callable.`);
        }
        return undefined;
      },
      () => [mergedUpdates, mergedCommands]
    );

    const readMeta: PluginReadMeta = {
      contributions: pluginContributions,
      extensionFormats: [],
      formats: [],
      getLiveReads,
      on: pluginOn,
      readProxy,
      shortcuts: pluginShortcuts,
      slots: pluginSlots,
      updateMethods,
    };
    const access: PluginHandleAccess<any, any, any, any> = {
      api: mergedApi,
      do: mergedCommands,
      options: resolvedOptions,
      state,
    };
    onPartial?.({ access, readMeta, viewStore });

    let hasExtendLifecycle = false;
    const staged: PluginStaticBucket = {
      actSpecs: [],
      afterPublish: [],
      cmdMw: [],
      corrections: [],
      invariants: [],
      readMw: [],
      staticCommits: [],
      transactionChanges: [],
    };
    const nodeType =
      activeKit.pluginsByKey.get(activeHandle.key)?.elementType ??
      activeHandle.key;
    const txForwarder = new Proxy({} as Transaction, {
      get(_, prop) {
        const curTx = host.getActiveUpdateTx();
        if (!curTx) {
          throw new Error(
            `Plugin "${key}" accessed tx.${String(prop)} outside a transaction`
          );
        }
        const val = (curTx as unknown as Record<PropertyKey, unknown>)[prop];
        return !isFn(val)
          ? val
          : Object.keys(val).length
            ? Object.assign(val.bind(curTx), val)
            : val.bind(curTx);
      },
    });
    const attachUpdateResult = (raw: unknown) => {
      if (!isObj(raw) && !isFn(raw)) return;
      for (const [k, v] of Object.entries(raw)) {
        if (isTransactionOnly(raw) || isTransactionOnly(v)) {
          Object.defineProperty(mergedUpdates, k, {
            value: () => {
              throw new TypeError(`${key}.${k} is transaction-only.`);
            },
          });
        } else if (isFn(v)) {
          const wrapped = wrapCmd(key, k, v, targetEditor, 'attached');
          mergedUpdates[k] = wrapped;
          if (!(k in mergedCommands)) mergedCommands[k] = wrapped;
        } else mergedUpdates[k] = v;
      }
    };

    const fullCtx: Record<string, unknown> = {
      api: mergedApi,
      defineFormats: (first: unknown, second?: unknown) => {
        if (!isObj(second)) return first;
        const { key: k, raw } = unwrapHandleArg(first);
        return {
          __targetPluginKey: k || asString(raw?.name),
          formats: second,
          target: first,
        };
      },
      editor: targetEditor,
      options: resolvedOptions,
      plugin: activeHandle,
      read: readProxy,
      schema: buildSchemaObj(
        activeKit,
        activeHandle,
        nodeType,
        activeHandle.key
      ),
      slots: pluginSlots,
      state,
      store: state,
      update: updateMethods,
      view: viewStore,
      viewStore,
    };

    const applyLayer = (
      layer: Record<string, unknown>,
      isBase: boolean,
      sourceKey?: unknown
    ) => {
      if (!isBase) {
        if (layer.formats) {
          if (isObj(layer.formats)) {
            const p = asObject(layer.formats.html)?.priority;
            if (p !== undefined && !Number.isFinite(p)) {
              throw new TypeError(`Invalid HTML priority for ${key}`);
            }
            resolvedOptions.formats = layer.formats;
          }
          readMeta.extensionFormats.push(layer.formats);
        }
        if (layer.initialState) {
          const defaults = initObj(layer.initialState);
          resolvedOptions.initialState = {
            ...defaults,
            ...initObj(resolvedOptions.initialState),
          };
          for (const [f, v] of Object.entries(defaults)) {
            if (!Object.hasOwn(state.get(), f)) state.set(f, v);
          }
        }
        if (isFn(layer.read)) readFactories.push(layer.read);
        if (isObj(layer.slots)) Object.assign(pluginSlots, layer.slots);
        if (isObj(layer.on)) {
          for (const [ek, h] of Object.entries(layer.on)) {
            if (h !== undefined) {
              pluginOn[ek] =
                pluginOn[ek] === undefined
                  ? h
                  : [...asArr(pluginOn[ek]), ...asArr(h)];
            }
          }
        }
        if (Array.isArray(layer.contributions)) {
          pluginContributions.push(...layer.contributions);
        }
        if (isObj(layer.shortcuts)) {
          const next =
            pluginShortcutsFor(
              activeHandle,
              pluginShortcuts,
              layer.shortcuts
            ) ?? {};
          for (const k of Object.keys(pluginShortcuts)) {
            delete pluginShortcuts[k];
          }
          Object.assign(pluginShortcuts, next);
        }
      }
      if (Array.isArray(layer.dataTransferFormats)) {
        readMeta.formats.push(...layer.dataTransferFormats);
      }
      if (isFn(layer.api)) {
        const res = layer.api(fullCtx);
        if ((isObj(res) || isFn(res)) && 'then' in res && isFn(res.then)) {
          throw new TypeError('Plugin API factories must be synchronous.');
        }
        if (!isPlainRecord(res)) {
          throw new TypeError('Plugin API must return a plain object.');
        }
        Object.assign(mergedApi, res);
      }
      if (isFn(layer.commands)) {
        const b = extractDualBundle(
          layer.commands({
            ...fullCtx,
            around: registerAroundMiddleware,
            handle: registerHandleMiddleware,
          })
        );
        if (collectLifecycle) {
          collectMiddlewares(
            b.middlewares,
            '__around',
            'command',
            staged.cmdMw
          );
        }
        Object.assign(mergedCommands, b.map);
      }
      if (isFn(layer.reads)) {
        const b = extractDualBundle(
          layer.reads({ ...fullCtx, around: registerReadAroundMiddleware })
        );
        if (collectLifecycle) {
          collectMiddlewares(
            b.middlewares,
            '__readAround',
            'read',
            staged.readMw
          );
        }
        if (Object.keys(b.map).length) readFactories.push(() => b.map);
      }
      if (isFn(layer.update)) {
        attachUpdateResult(layer.update({ ...fullCtx, tx: txForwarder }));
      }
      if (!collectLifecycle) return;

      for (const src of isBase ? [layer, resolvedOptions] : [layer]) {
        if (isFn(src.decorate) || isObj(src.decorate)) {
          if (!isBase) hasExtendLifecycle = true;
          pushUnique(
            runtimeDecorators,
            { decorate: src.decorate, pluginKey: key },
            (d) => d.pluginKey === key && d.decorate === src.decorate
          );
        }
        const attrs = asObject(src.render)?.contentAttributes;
        if (isObj(attrs)) {
          pushUnique(
            runtimeContentAttributes,
            { attributes: attrs, pluginKey: key },
            (a) => a.pluginKey === key && a.attributes === attrs
          );
        }
      }
      if (!isBase && isObj(layer.shortcuts)) {
        for (const item of shortcutEntries(
          compilerOf(activeHandle)?.visit,
          layer.shortcuts,
          activeHandle.key
        )) {
          pushUnique(
            getOrInit(runtimeShortcuts, item.combo, () => []),
            {
              handler: item.handler,
              pluginKey: activeHandle.key,
              readOnly: item.readOnly,
            },
            (e) =>
              e.pluginKey === activeHandle.key && e.handler === item.handler
          );
        }
      }
      const editor = host.getEditor();
      const onObj = asObject(layer.on);
      const wrapCommit = (fn: AnyFn) => (commit: Commit) =>
        fn({ ...fullCtx, commit, editor });
      if (isFn(onObj?.transactionChange)) {
        if (!isBase) hasExtendLifecycle = true;
        const fn = onObj.transactionChange;
        staged.transactionChanges.push((p) => fn({ ...fullCtx, ...p }));
      }
      if (isFn(onObj?.commit)) {
        if (!isBase) hasExtendLifecycle = true;
        staged.staticCommits.push(wrapCommit(onObj.commit));
      }
      if (!isBase && (isFn(onObj?.nodeChange) || isFn(onObj?.textChange))) {
        hasExtendLifecycle = true;
      }
      if (isFn(layer.afterPublish)) {
        if (!isBase) hasExtendLifecycle = true;
        staged.afterPublish.push(wrapCommit(layer.afterPublish));
      }
      if (isFn(layer.effects)) {
        if (!isBase) hasExtendLifecycle = true;
        const fn = layer.effects;
        staged.staticCommits.push((commit) =>
          fn({
            ...fullCtx,
            afterPublish: (cb: unknown) => {
              if (isFn(cb)) cb({ ...fullCtx, commit, editor });
            },
            commit,
            editor,
          })
        );
      }
      for (const inv of asArr(layer.invariants)) {
        const check = isFn(inv)
          ? inv
          : isObj(inv)
            ? [inv.check, inv.validate, inv.invariant].find(isFn)
            : undefined;
        if (check) staged.invariants.push({ check, pluginKey: key });
        if (isObj(inv) && isFn(inv.correct)) {
          staged.corrections.push({ correct: inv.correct, pluginKey: key });
        }
      }
      if (isFn(layer.readMiddleware)) {
        const rawRm = layer.readMiddleware({
          ...fullCtx,
          around: registerReadAroundMiddleware,
          editor,
        });
        if (Array.isArray(rawRm)) {
          collectMiddlewares(rawRm, '__readAround', 'read', staged.readMw);
        }
      }
      collectCorrections(layer, key, staged.corrections);
      if (isBase) {
        for (const fn of getPluginActivateSteps(activeHandle)) {
          staged.actSpecs.push({ ctx: fullCtx, fn, key: fn });
        }
      } else if (isFn(layer.activate)) {
        hasExtendLifecycle = true;
        staged.actSpecs.push({
          ctx: fullCtx,
          fn: layer.activate,
          key: sourceKey,
        });
      }
    };

    applyLayer(spec as unknown as Record<string, unknown>, true);
    for (const extFn of getPluginExtendFns(activeHandle)) {
      const res = extFn(fullCtx);
      if (isObj(res)) applyLayer(res, false, extFn);
    }

    for (const [command, binding] of Object.entries(pluginShortcuts)) {
      if (!isObj(binding) || !binding.keys || binding.handler) continue;
      const hasUpdate =
        Object.prototype.propertyIsEnumerable.call(mergedUpdates, command) ||
        isFn(mergedCommands[command]);
      const hasApi = isFn(mergedApi[command]);
      const err =
        binding.readOnly === true && hasUpdate && binding.target !== 'api'
          ? `${key}.${command} cannot set \`readOnly: true\` on an update command`
          : binding.target === 'api' && !hasApi
            ? `${key} targets missing API command ${command}`
            : !hasUpdate && (binding.target === 'update' || !hasApi)
              ? `${key} targets missing update command ${command}`
              : !binding.target && hasUpdate && hasApi
                ? `${command} matches both update and API commands`
                : null;
      if (err) throw new TypeError(err);
    }
    if (spec.node || activeKit.schema.element(nodeType)) {
      attachUpdateResult(
        (
          activeKit.surfaces.editor?.createDefaultNodeUpdates ??
          createDefaultNodeUpdates
        )(
          activeKit.schema,
          nodeType,
          txForwarder,
          targetEditor,
          mergedUpdates,
          mergedCommands,
          allowsToggle(activeKit, nodeType)
        )
      );
    }
    for (const [cmdKey, val] of Object.entries(mergedCommands)) {
      if (isFn(val) && !attachedUpdateFns.has(val)) {
        mergedCommands[cmdKey] = wrapCmd(
          key,
          cmdKey,
          val,
          targetEditor,
          'command'
        );
      }
    }
    if (readFactories.length) {
      for (const rk of Object.keys(readMeta.getLiveReads())) {
        if (!Object.hasOwn(mergedApi, rk)) {
          Object.defineProperty(mergedApi, rk, {
            configurable: true,
            enumerable: true,
            get: () => readProxy[rk],
          });
        }
      }
    }
    for (const name of Reflect.ownKeys(mergedApi)) {
      const field = Object.getOwnPropertyDescriptor(mergedApi, name);
      if (field && 'value' in field) {
        Object.defineProperty(mergedApi, name, { get: () => field.value });
      }
    }
    Object.freeze(mergedApi);
    return { ...staged, access, hasExtendLifecycle, readMeta };
  };

  const getPluginInstance: PluginRuntime['getPluginInstance'] = <
    THandle extends HandleLike,
  >(
    handle: THandle
  ): PluginInstanceAccess<THandle> => {
    const { key: pluginKey, raw: rawObj, unwrapped } = unwrapHandleArg(handle);
    const activeKit = host.getActiveKit();
    if (cachedInstanceKit !== activeKit) {
      pluginInstanceCache.clear();
      cachedInstanceKit = activeKit;
    }
    const entry = activeKit.pluginsByKey.get(pluginKey);
    if (!entry) return buildEmptyPluginInstance<THandle>(pluginKey);
    const activeHandle = entry.handle;
    const related = () =>
      Boolean(unwrapped && isDescendantHandle(activeHandle, unwrapped));
    const installed = rawObj?.__configured
      ? entry.source === handle
      : rawObj && 'base' in rawObj
        ? activeHandle === unwrapped ||
          Boolean(
            entry.source &&
            'base' in entry.source &&
            (entry.source.base === rawObj.base || related())
          )
        : !unwrapped ||
          (!isFn(unwrapped.of) && !('spec' in unwrapped)) ||
          activeHandle === unwrapped ||
          related();
    const access = isFn(unwrapped?.of)
      ? unwrapped.of(host.getEditor())
      : resolvePlugin(pluginKey, activeHandle);
    const canCache =
      installed &&
      !resolving.has(activeHandle) &&
      !resolvingPluginKeys.has(pluginKey);
    const cached = canCache ? pluginInstanceCache.get(pluginKey) : undefined;
    if (
      cached &&
      cached.api === access.api &&
      cached.options === access.options
    ) {
      return cached as PluginInstanceAccess<THandle>;
    }
    const meta =
      lifecycleByLineage.get(getPluginLineage(activeHandle))?.readMeta ??
      resolving.get(activeHandle)?.readMeta;
    const instance = makePluginInstance<THandle>({
      access,
      installed,
      key: pluginKey,
      meta,
      read: meta?.readProxy ?? { ...DEFAULT_PLUGIN_READS, ...access.api },
      schema: buildSchemaObj(
        activeKit,
        activeHandle,
        entry.elementType ?? activeHandle.key,
        pluginKey
      ),
      shortcuts:
        meta?.shortcuts ??
        pluginShortcutsFor(
          activeHandle,
          activeHandle.spec.shortcuts as
            | Readonly<Record<string, unknown>>
            | undefined,
          asObject(entry.options.shortcuts)
        ),
      spec: activeHandle.spec as unknown as Record<string, unknown>,
      update:
        meta?.updateMethods ??
        Object.assign(
          (options?: Record<string, unknown>) =>
            bindUpdateSurface(access.do, options),
          access.do
        ),
      viewStore: makeLiveStore(
        activeHandle,
        access.options as Record<string, unknown>,
        true
      ),
    });
    if (canCache) pluginInstanceCache.set(pluginKey, instance);
    return instance;
  };

  const LIFECYCLE_FN_KEYS =
    'activate api afterPublish commands effects normalize readMiddleware reads'.split(
      ' '
    );

  return {
    allowsToggle,
    bindUpdateSurface,
    cleanup: () => {
      pluginInstanceCache.clear();
      cachedInstanceKit = null;
      runtimeContentAttributes.length = 0;
      runtimeDecorators.length = 0;
      runtimeShortcuts.clear();
    },
    compileFormats: (
      kitToScan: CompiledKit,
      activated: CompiledPluginEntry[]
    ) => {
      const rows = [];
      for (const entry of activated) {
        const formats = lifecycleByLineage.get(getPluginLineage(entry.handle))
          ?.readMeta?.formats;
        if (formats?.length) rows.push({ formats, owner: entry });
      }
      const compile =
        kitToScan.surfaces.editor?.compileTransferFormats ??
        getTransferFormatsService()?.compile;
      transferFormats = rows.length && compile ? compile(rows) : [];
    },
    decorateDerived: (rec: PluginLifecycleRecord, out: DerivedPluginHooks) => {
      for (const k of ['cmdMw', 'readMw'] as const) {
        for (const m of rec[k]) getOrInit(out[k], m.key, () => []).push(m.fn);
      }
      for (const ev of ['nodeChange', 'textChange'] as const) {
        const phase =
          ev === 'nodeChange' ? 'node-change-listener' : 'text-change-listener';
        for (const fn of new Set(
          [
            asObject(rec.opts.on)?.[ev],
            asObject(rec.handle.spec.on)?.[ev],
            rec.readMeta?.on[ev],
          ].flat()
        )) {
          if (!isFn(fn)) continue;
          out[ev].push((commit) => {
            const editor = host.getEditor();
            try {
              fn({
                ...editor.plugin(rec.handle),
                commit,
                editor,
                plugin: rec.handle,
              });
            } catch (error) {
              host
                .getSession()
                .getActiveHost()
                ?.reportError?.({ error, phase, pluginName: rec.handle.key });
            }
          });
        }
      }
    },
    evaluate,
    getPluginInstance,
    getRuntimeSlots: (key: string, handle: AnyPluginHandle) => {
      const rec = lifecycleByLineage.get(getPluginLineage(handle));
      if (rec?.readMeta) return rec.readMeta.slots;
      const overrideSlots = host.optionOverrides.get(key)?.slots;
      if (isObj(overrideSlots)) return overrideSlots;
      return getPluginExtendFns(handle).length
        ? (getPluginInstance(handle).slots as
            | Readonly<Record<string, unknown>>
            | undefined)
        : undefined;
    },
    getViewStoreMap,
    hasCommandMiddleware: (n: string) => Boolean(mwFor(false, n)?.length),
    hasReadMiddleware: (n: string) => Boolean(mwFor(true, n)?.length),
    isLifecycleCandidate: (
      entry: CompiledPluginEntry,
      spec: Record<string, unknown>
    ) =>
      Boolean(
        isFn(entry.options.__configure) ||
        spec.shortcuts ||
        Array.isArray(spec.dataTransferFormats) ||
        LIFECYCLE_FN_KEYS.some((k) => isFn(spec[k])) ||
        isObj(spec.on) ||
        isObj(entry.options.on) ||
        spec.decorate ||
        entry.options.decorate ||
        asObject(spec.render)?.contentAttributes ||
        asObject(entry.options.render)?.contentAttributes ||
        asArr(spec.corrections).length ||
        asArr(spec.invariants).length ||
        getPluginExtendFns(entry.handle).length
      ),
    onActivateBatch: (
      run: (onStep: {
        readonly onDeactivate: (
          lineage: symbol,
          rec: PluginLifecycleRecord
        ) => void;
        readonly onNewCleanups: (cleanups: ReadonlyArray<() => void>) => void;
        readonly onPrevRec: (
          lineage: symbol,
          prev: PluginLifecycleRecord | undefined
        ) => void;
      }) => void,
      reactivate: (rec: PluginLifecycleRecord) => void
    ) => {
      const deactivated: PluginLifecycleRecord[] = [];
      const newCleanups: Array<() => void> = [];
      const prevRecs = new Map<symbol, PluginLifecycleRecord | undefined>();
      try {
        run({
          onDeactivate: (_, rec) => deactivated.push(rec),
          onNewCleanups: (list) => newCleanups.push(...list),
          onPrevRec: (lineage, prev) => {
            if (!prevRecs.has(lineage)) prevRecs.set(lineage, prev);
          },
        });
      } catch (error) {
        runCleanups(newCleanups);
        for (const [lineage, prevRec] of prevRecs) {
          if (prevRec) lifecycleByLineage.set(lineage, prevRec);
          else lifecycleByLineage.delete(lineage);
        }
        deactivated.forEach(reactivate);
        throw error;
      }
    },
    onCacheInvalidate: (key?: string) => {
      if (key) pluginInstanceCache.delete(key);
      else pluginInstanceCache.clear();
    },
    resolveOptions: (
      activeHandle: AnyPluginHandle,
      inputOptions: Record<string, unknown> | undefined,
      key: string,
      defaultOpts: Record<string, unknown>,
      overrideOpts: Record<string, unknown> | undefined
    ) => {
      let entryOpts = inputOptions;
      if (isFn(inputOptions?.__configure)) {
        entryOpts = getOrInit(
          configurations,
          inputOptions,
          () =>
            (inputOptions.__configure as AnyFn)(host.getEditor()) as Record<
              string,
              unknown
            >
        );
        assertCoreEnabled(key, entryOpts);
      }
      const merged: Record<string, unknown> = {
        ...defaultOpts,
        ...entryOpts,
        ...overrideOpts,
      };
      const shortcuts = pluginShortcutsFor(
        activeHandle,
        pluginShortcutsFor(
          activeHandle,
          asObject(defaultOpts?.shortcuts),
          asObject(entryOpts?.shortcuts)
        ),
        asObject(overrideOpts?.shortcuts)
      );
      if (shortcuts) merged.shortcuts = shortcuts;
      return merged;
    },
    resolvePluginForView: (
      viewEditor: Editor,
      key: string,
      handle: AnyPluginHandle,
      wrapState: <T extends object>(store: StateStore<T>) => StateStore<T>,
      onPartial?: (partial: PluginViewResolution) => void
    ): PluginViewResolution => {
      const { activeHandle, resolvedOptions } = preparePluginEntry(key, handle);
      const viewStore = wrapState(
        makeLiveStore(activeHandle, resolvedOptions, true, viewEditor)
      );
      const rootEditor = host.getEditor();
      const viewOpts = (
        viewEditor as { readonly options?: Readonly<Record<string, unknown>> }
      ).options;
      if (
        viewEditor.read.view.root() === rootEditor.read.view.root() &&
        !viewOpts?.document &&
        resolveViewStateSpec(activeHandle) === undefined &&
        getPluginExtendFns(activeHandle).length > 0
      ) {
        resolvePlugin(key, activeHandle);
        const rootRec = lifecycleByLineage.get(getPluginLineage(activeHandle));
        if (rootRec?.hasExtendLifecycle && rootRec.readMeta) {
          return {
            access: {
              ...rootRec.access,
              state: wrapState(rootRec.access.state),
            },
            readMeta: rootRec.readMeta,
            viewStore,
          };
        }
      }
      const { access, readMeta } = evaluate(
        activeHandle,
        key,
        resolvedOptions,
        wrapState(makeLiveStore(activeHandle, resolvedOptions, false)),
        viewStore,
        viewEditor,
        false,
        onPartial
      );
      return { access, readMeta, viewStore };
    },
    resolveViewStateSpec,
    addNodeCommands,
    wrapTxUpdates: (
      pluginKey: string,
      updateMethods: Record<string, unknown>,
      txEditor: Editor
    ) => {
      for (const [cmd, fn] of Object.entries(updateMethods)) {
        if (isFn(fn)) {
          updateMethods[cmd] = wrapCmd(
            pluginKey,
            cmd,
            fn,
            txEditor,
            'tx',
            updateMethods
          );
        }
      }
    },
    runWithCommandMiddleware: <T>(
      n: string,
      i: unknown,
      fn: (resolvedInput: unknown) => T,
      e?: Editor,
      p?: (fn: (tx: Transaction) => void) => boolean
    ) => runMw(false, n, i, fn, e, p),
    runWithReadMiddleware: <T>(
      n: string,
      i: unknown,
      fn: (resolvedInput: unknown) => T,
      e?: Editor
    ) => runMw(true, n, i, fn, e),
    runtimeContentAttributes,
    runtimeDecorators,
    runtimeShortcuts,
    transferFormats: (): PluginRuntime['transferFormats'] => transferFormats,
  };
}

/** Registers the full plugin lifecycle extension for rich plugins and EditorView. */
export const ensureRichPluginRuntime = (): void => {
  registerRichPluginExtension(createRichPluginExtension);
};

/** Full plugin runtime wired by StandardSurfacesPlugin. */
export const createPluginRuntime = (host: PluginRuntimeHost): PluginRuntime =>
  createKernelPluginRuntime(host, createRichPluginExtension);

export function pluginsSurface(tx: Transaction) {
  const draft = getTxDraft(tx);
  return {
    has: (handle: string | { readonly key: string }) => {
      const owner = draft.params.editor as Editor | undefined;
      return isString(handle)
        ? Boolean(owner?.kit.pluginsByKey.has(handle))
        : Boolean(owner?.plugin(handle).installed);
    },
    reconfigure: (
      slot: unknown,
      next: unknown,
      options?: {
        migrate?: (input: { document: DocumentValue }) => DocumentValue;
      }
    ) => {
      assertOpen(draft);
      if (draft.reconfiguration) {
        throw new Error(
          'Cannot reconfigure two plugin compartments in one transaction.'
        );
      }
      if (
        options?.migrate &&
        options.migrate({ document: draft.curValue }) !== draft.curValue
      ) {
        throw new Error(
          'Use value.replace to migrate a document before reconfiguration.'
        );
      }
      draft.reconfiguration = [slot, next];
    },
  };
}

type NodeCommandOpts = {
  readonly at?: Path | Point | Selection;
  readonly root?: string;
  readonly select?: boolean;
  readonly [key: string]: unknown;
};

function addNodeCommands(
  merged: Record<string, unknown>,
  nodeType: string | undefined,
  tx: Transaction,
  schema: CompiledSchema
) {
  if (
    !isFn(merged.insert) &&
    isString(nodeType) &&
    schema.element(nodeType) &&
    !schema.isInline(nodeType)
  ) {
    merged.insert = (
      props?: Record<string, unknown>,
      opts?: NodeCommandOpts
    ) => {
      const nodeProps = asObject(props) ?? {};
      const node = Array.isArray(nodeProps.children)
        ? {
            ...nodeProps,
            children: nodeProps.children as readonly Descendant[],
            type: nodeType,
          }
        : schema.create(nodeType, nodeProps);
      return tx.blocks.insert(node, opts);
    };
  }
  if (!isFn(merged.upsert) && isFn(merged.insert)) {
    const insertFn = merged.insert as (
      props?: Record<string, unknown>,
      opts?: NodeCommandOpts
    ) => unknown;
    merged.upsert = (
      props?: Record<string, unknown>,
      opts?: NodeCommandOpts
    ) => {
      const sel = tx.selection();
      const root =
        opts?.root ??
        (sel && 'root' in sel && isString(sel.root) ? sel.root : undefined);
      if (
        !opts?.at &&
        nodeType &&
        sel?.kind === 'text' &&
        sel.anchor.path.length &&
        isObj(props)
      ) {
        const blockPath =
          sel.anchor.path.length > 1
            ? sel.anchor.path.slice(0, -1)
            : [sel.anchor.path[0]];
        const curBlock = tx.nodes.get(blockPath, root)?.[0];
        if (isElementNode(curBlock) && curBlock.type === nodeType) {
          const { children: _c, type: _t, ...patch } = props;
          if (Object.keys(patch).length) {
            tx.setNodeProps(blockPath, patch, root);
            return blockPath;
          }
        }
      }
      return insertFn(props, opts);
    };
  }
}

export function createDefaultNodeUpdates(
  schema: CompiledSchema,
  nodeType: string,
  txForwarder: Transaction,
  targetEditor: Editor,
  mergedUpdates: Record<string, unknown>,
  mergedCommands: Record<string, unknown>,
  canToggle: boolean
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  const inline = schema.isInline(nodeType);
  const missing = (k: string) => !mergedUpdates[k] && !mergedCommands[k];
  const resolveTarget = (at: unknown) =>
    isObj(at) && isString(at.id)
      ? targetEditor.read.nodes.byId(at.id)
      : Array.isArray(at)
        ? { path: at, root: undefined }
        : null;
  const matchingTarget = (target: unknown) => {
    const at = resolveTarget(target);
    return at && txForwarder.nodes.get(at.path, at.root)?.[0]?.type === nodeType
      ? at
      : null;
  };
  if (missing('toggle') && canToggle) {
    defaults.toggle = () => {
      const sel = txForwarder.selection();
      if (sel?.kind !== 'text') return false;
      const path = sel.anchor.path.slice(0, -1);
      const block = txForwarder.nodes.get(path, sel.root)?.[0];
      if (!isElementNode(block)) return false;
      const type = block.type === nodeType ? 'paragraph' : nodeType;
      const patch: Record<string, unknown> = { type };
      for (const k of Object.keys(block)) {
        const prop = schema.property({
          key: k,
          placement: 'element',
          type: block.type,
        });
        if (
          prop &&
          ((prop.lifecycle?.typeChange ?? prop.typeChange) === 'drop' ||
            !schema.property({ key: k, placement: 'element', type }))
        ) {
          patch[k] = undefined;
        }
      }
      txForwarder.setNodeProps(path, patch, sel.root);
      block.children.forEach((child, i) => {
        if (!('text' in child)) return;
        for (const mark of Object.keys(child)) {
          if (
            mark !== 'text' &&
            schema.property({ key: mark, placement: 'text' })?.lifecycle
              ?.typeChange === 'drop'
          ) {
            txForwarder.setLeafMarks(
              [...path, i],
              { [mark]: undefined },
              sel.root
            );
          }
        }
      });
      return true;
    };
  }
  if (missing('insert')) {
    defaults.insert = (
      props: Record<string, unknown> = {},
      opts: NonNullable<Parameters<Transaction['blocks']['insert']>[1]> & {
        at?: unknown;
      } = {}
    ) => {
      if (opts.before !== undefined && opts.replaceEmpty !== undefined) {
        throw new TypeError('replaceEmpty applies only to an after landing');
      }
      if (!inline && isFn(mergedUpdates.upsert)) {
        return (mergedUpdates.upsert as any)(props, { ...opts, reuse: false });
      }
      const node = schema.create(nodeType, props);
      if (!inline) {
        return (
          txForwarder.blocks.insert(node, { replaceEmpty: true, ...opts }) !==
          false
        );
      }
      const at = resolveTarget(opts.at);
      if (opts.at !== undefined && !at) return false;
      txForwarder.nodes.insert(node, {
        ...opts,
        at: at?.path,
        root: at?.root ?? opts.root,
      });
      return true;
    };
  }
  const onMatch = (
    target: unknown,
    fn: (at: { readonly path: Path; readonly root?: string }) => void
  ) => {
    const at = matchingTarget(target);
    if (!at) return false;
    fn(at);
    return true;
  };
  if (missing('set')) {
    defaults.set = (props: Record<string, unknown>, opts?: { at?: unknown }) =>
      onMatch(opts?.at, (at) =>
        txForwarder.setNodeProps(at.path, props, at.root)
      );
  }
  if (missing('remove')) {
    defaults.remove = (opts?: { at?: unknown }) =>
      onMatch(opts?.at, (at) =>
        txForwarder.removeNodes(
          at.path.slice(0, -1),
          at.path.at(-1) ?? 0,
          1,
          at.root
        )
      );
  }
  return defaults;
}

export function canCommand(
  ctx: {
    readonly activeKit: CompiledKit;
    readonly editor: Editor;
    readonly pluginRuntime: {
      readonly getPluginInstance: (handle: any) => any;
      readonly hasCommandMiddleware: (name: string) => boolean;
      readonly runWithCommandMiddleware: (
        name: string,
        input: unknown,
        next: () => unknown,
        editor: any
      ) => unknown;
    };
    readonly read: import('./editor-types').EditorRead;
  },
  name: unknown,
  input?: unknown
): boolean {
  const { activeKit, editor, pluginRuntime, read } = ctx;
  const build = commandBuilder(name);
  if (build) {
    let cancelled = false;
    const admitted = editor.can((dryTx) => {
      if (!runCommandBuild(build, editor, read, dryTx, input)) {
        cancelled = true;
        throw commandCancelled;
      }
    });
    return !cancelled && admitted;
  }
  const cmdName = resolveCommandName(name);
  if (
    cmdName === 'insertBreak' &&
    pluginRuntime.hasCommandMiddleware(cmdName)
  ) {
    return editor.can((dryTx) =>
      pluginRuntime.runWithCommandMiddleware(
        cmdName,
        input,
        () => dryTx.break.insert(),
        editor
      )
    );
  }
  if (
    BUILTIN_EDITOR_COMMANDS.has(cmdName) ||
    pluginRuntime.hasCommandMiddleware(cmdName)
  ) {
    return true;
  }
  for (const entry of activeKit.pluginsOrdered) {
    const { spec } = entry.handle;
    if (
      !isFn(spec.commands) &&
      !isFn(spec.update) &&
      !getPluginExtendFns(entry.handle).length
    ) {
      continue;
    }
    const inst = pluginRuntime.getPluginInstance(entry.handle);
    const sub = cmdName.startsWith(`${entry.key}.`)
      ? cmdName.slice(entry.key.length + 1)
      : cmdName;
    if (
      [inst.do, inst.update].some(
        (bag: Record<string, unknown>) => isFn(bag[cmdName]) || isFn(bag[sub])
      )
    ) {
      return true;
    }
  }
  return false;
}

export function reconfigurePlugins(
  ctx: {
    readonly activeKit: CompiledKit;
    readonly createCompartment: (
      key: string,
      input: readonly AnyPlugin[]
    ) => AnyPlugin;
    readonly editor: Editor;
    readonly explicitSchemaConfig?: SchemaIdentityConfig;
    readonly pluginInput: (
      entry: CompiledKit['pluginsOrdered'][number]
    ) => AnyPlugin;
    readonly prepareKitChange: () => (
      nextKit: CompiledKit,
      plugins: readonly AnyPlugin[],
      removedKeys?: ReadonlySet<string>,
      extraAffected?: Iterable<string>
    ) => Commit;
    readonly session: InternalSession;
  },
  slotOrPlugin: unknown,
  next: unknown
): Commit | undefined {
  const {
    activeKit,
    createCompartment,
    editor,
    explicitSchemaConfig,
    pluginInput,
    prepareKitChange,
    session,
  } = ctx;
  const validNext = flattenPlugins(next);
  const slot = asObject(slotOrPlugin);
  const key = asString(slotOrPlugin) ?? asString(slot?.key);
  if (!key) {
    if (validNext.length) editor.attach(validNext);
    return undefined;
  }
  const named = `compartment:${key}`;
  const prefixed = key.startsWith('compartment:');
  const compartment =
    prefixed ||
    (slot
      ? isFn(slot.of) && !('spec' in slot)
      : activeKit.pluginsByKey.has(named) || !activeKit.pluginsByKey.has(key));
  const anchorKey = compartment && !prefixed ? named : key;

  const applyKit = prepareKitChange();
  const removedKeys = new Set([
    anchorKey,
    ...(compartment
      ? (activeKit.compartmentPlugins?.get(anchorKey) ?? [])
      : []),
  ]);
  const replacement: AnyPlugin[] = compartment
    ? [createCompartment(anchorKey, validNext)]
    : validNext;
  const nextInputs = activeKit.pluginsOrdered.flatMap((entry) =>
    entry.key === anchorKey
      ? replacement
      : removedKeys.has(entry.key)
        ? []
        : [pluginInput(entry)]
  );
  if (!activeKit.pluginsByKey.has(anchorKey)) nextInputs.push(...replacement);

  const nextKit = createKit(nextInputs, {
    schema: explicitSchemaConfig,
    surfaces: activeKit.surfaces.defaults,
  });
  if (session.getPort(SyncPolicyPort)) {
    const prevId = activeKit.schema.identity();
    if (
      prevId.kind === 'named' &&
      !sameValue(prevId, nextKit.schema.identity())
    ) {
      throw new Error(
        `Cannot reconfigure synced schema "${prevId.id}@${prevId.version}" while sync is active.`
      );
    }
  }

  const extraAffected = new Set<string>();
  for (const [type] of activeKit.domElementSpecs) {
    if (!nextKit.domElementSpecs.has(type)) extraAffected.add(type);
  }
  const sig = (a: NodeSchema | undefined) =>
    a && [
      Boolean(a.void),
      Boolean(a.inline),
      Boolean(a.readOnly),
      a.selectable !== false,
      a.content,
      a.contentRoots,
    ];
  for (const type of new Set([
    ...activeKit.schema.nodes.keys(),
    ...nextKit.schema.nodes.keys(),
  ])) {
    if (
      !sameValue(
        sig(activeKit.schema.nodes.get(type)),
        sig(nextKit.schema.nodes.get(type))
      )
    ) {
      extraAffected.add(type);
    }
  }
  return applyKit(nextKit, validNext, removedKeys, extraAffected);
}
