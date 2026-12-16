import { cloneValue, sameValue } from './clone';
import type { PluginCorrectionEntry } from './commit-pipeline';
import type { Editor, PluginInstanceAccess } from './editor-types';
import {
  type AnyPluginHandle,
  type CompiledKit,
  createStateStore,
  extractCommandBundle,
  extractReadBundle,
  getPluginActivateSteps,
  getPluginExtendFns,
  getPluginLineage,
  isDescendantHandle,
  type PluginContext,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import type { InternalSession } from './session';
import type { Transaction } from './transaction';
import type { Commit, CommitDraft, DocumentValue } from './types';

export const BUILTIN_EDITOR_COMMANDS = new Set(
  'addMark delete deleteSlice deleteText insertBreak insertNodes insertText redo removeMark removeNodes replaceSlice select setNodes splitNodes toggleMark undo unwrapNodes wrapNodes'.split(
    ' '
  )
);

const LIFECYCLE_FN_KEYS = [
  'activate',
  'afterPublish',
  'commands',
  'effects',
  'normalize',
  'readMiddleware',
  'reads',
] as const;

export function resolveCommandName(cmd: unknown): string {
  if (typeof cmd === 'string') return cmd;
  if (cmd && typeof cmd === 'object') {
    const rec = cmd as Record<string, unknown>;
    if (typeof rec.name === 'string') return rec.name;
    if (typeof rec.key === 'string') return rec.key;
  }
  return typeof cmd === 'number' || typeof cmd === 'boolean' ? String(cmd) : '';
}

type MiddlewareFn = (ctx: Record<string, unknown>) => unknown;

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
  readonly getLiveReads: () => Record<string, unknown>;
  readonly readProxy: Record<string, unknown>;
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
  readonly cmdMw: Array<{ readonly fn: MiddlewareFn; readonly key: string }>;
  readonly corrections: PluginCorrectionEntry[];
  readonly invariants: PluginInvariantEntry[];
  readonly readMw: Array<{ readonly fn: MiddlewareFn; readonly key: string }>;
  readonly staticCommits: Array<(commit: Commit) => void>;
}

interface PluginLifecycleRecord extends ActivationBucket, PluginStaticBucket {
  readonly access: PluginHandleAccess<any, any, any, any>;
  readonly handle: AnyPluginHandle;
  readonly opts: Record<string, unknown>;
  readonly readMeta: PluginReadMeta;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object');

function shallowOptionsEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }
  return true;
}

function initObjectFromSpec(raw: unknown): Record<string, unknown> {
  const v = typeof raw === 'function' ? (raw as () => unknown)() : raw;
  return isObj(v) ? v : {};
}

const makeAround =
  (brand: '__around' | '__readAround', targetKey: 'command' | 'read') =>
  (target: unknown, handler: MiddlewareFn) => ({
    [brand]: true as const,
    handler,
    [targetKey]: resolveCommandName(target),
  });

const registerAroundMiddleware = makeAround('__around', 'command');
const registerReadAroundMiddleware = makeAround('__readAround', 'read');

function collectMiddlewares(
  rawList: readonly unknown[],
  brandKey: '__around' | '__readAround',
  targetKey: 'command' | 'read',
  out: Array<{ readonly fn: MiddlewareFn; readonly key: string }>
): void {
  for (const item of rawList) {
    if (
      isObj(item) &&
      item[brandKey] === true &&
      typeof item.handler === 'function'
    ) {
      const target = item[targetKey];
      if (typeof target === 'string' && target.length > 0) {
        out.push({ fn: item.handler as MiddlewareFn, key: target });
      }
    }
  }
}

function runCleanups(cleanups: Array<() => void>): void {
  for (let i = cleanups.length - 1; i >= 0; i -= 1) {
    try {
      cleanups[i]();
    } catch {
      // isolate plugin cleanup errors
    }
  }
  cleanups.length = 0;
}

function clearRecordActivations(rec: ActivationBucket): void {
  runCleanups(rec.cleanups);
  rec.beforePub.length = 0;
  rec.actCommits.length = 0;
  rec.actKeys.clear();
}

export function makePluginViewStoreAdapter(
  store: StateStore<Record<string, unknown>>
) {
  return {
    get: store.get as (k?: string) => any,
    set: store.set as (
      updater: ((current: any) => any) | Record<string, unknown> | string,
      value?: any
    ) => void,
    snapshot: store.snapshot,
    subscribe: store.subscribe as (l: () => void) => () => void,
  };
}

const DEFAULT_PLUGIN_READS = {
  list: () => [],
  reviewOf: () => ({ marks: [] }),
};

const makePluginSchemaObj = (
  element: unknown,
  type: string
): {
  readonly element: any;
  readonly mark: Record<string, never>;
  readonly property: Record<string, never>;
  readonly type: string;
} => ({
  element: element ?? {},
  mark: {},
  property: {},
  type,
});

const pushMapList = <V>(map: Map<string, V[]>, key: string, val: V): void => {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(val);
};

const mergeOwnKeys = (
  ...targets: Array<object | null | undefined>
): Array<string | symbol> => {
  const keys = new Set<string | symbol>();
  for (const t of targets) {
    if (t) {
      for (const k of Reflect.ownKeys(t)) keys.add(k);
    }
  }
  return Array.from(keys);
};

const makePluginInstance = <THandle extends { readonly key: string }>(
  key: THandle['key'],
  installed: boolean,
  access: PluginHandleAccess<any, any, any, any>,
  viewStore: StateStore<Record<string, unknown>>,
  read: unknown,
  schema: ReturnType<typeof makePluginSchemaObj>,
  updateSurface: Record<string, unknown>,
  spec?: Record<string, unknown>,
  slots?: unknown
): PluginInstanceAccess<THandle> =>
  ({
    ...access,
    commands: access.do,
    installed,
    key,
    read,
    rules: spec?.rules ?? {},
    schema,
    shortcuts: spec?.shortcuts ?? {},
    slots: slots ?? spec?.slots ?? {},
    store: access.state,
    update: Object.assign(
      (_options?: Record<string, unknown>) => updateSurface,
      updateSurface
    ),
    viewStore: makePluginViewStoreAdapter(viewStore),
  }) as unknown as PluginInstanceAccess<THandle>;

export function buildEmptyPluginInstance<
  THandle extends { readonly key: string },
>(
  key: THandle['key'],
  emptyState: StateStore<Record<string, unknown>> = createStateStore<
    Record<string, unknown>
  >({})
): PluginInstanceAccess<THandle> {
  return makePluginInstance<THandle>(
    key,
    false,
    { api: {}, do: {}, options: {}, state: emptyState },
    emptyState,
    DEFAULT_PLUGIN_READS,
    makePluginSchemaObj({}, key),
    {}
  );
}

interface PluginRuntimeHost {
  readonly clonePluginOptions?: boolean;
  readonly getActiveKit: () => CompiledKit;
  readonly getActiveUpdateTx: () => Transaction | null;
  readonly getEditor: () => Editor;
  readonly getSession: () => InternalSession;
  readonly optionOverrides: Map<string, Record<string, unknown>>;
  readonly setActiveUpdateTx: (tx: Transaction | null) => void;
  readonly skipPluginActivation?: boolean;
  readonly tx: Editor['tx'];
}

interface PluginRuntime {
  readonly activateKitLifecyclePlugins: (kit: CompiledKit) => void;
  readonly cleanupAll: () => void;
  readonly getBeforePublishHandlers: () => readonly BeforePublishHandler[];
  readonly getCommitHandlers: () => ReadonlyArray<(commit: Commit) => void>;
  readonly getCorrections: () => readonly PluginCorrectionEntry[];
  readonly getInvariants: () => readonly PluginInvariantEntry[];
  readonly getPluginInstance: <THandle extends { readonly key: string }>(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly hasCommandMiddleware: (cmdName: string) => boolean;
  readonly hasReadMiddleware: (readName: string) => boolean;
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
    onPartial?: (partial: {
      readonly access: PluginHandleAccess<any, any, any, any>;
      readonly readMeta: PluginReadMeta;
      readonly viewStore: StateStore<Record<string, unknown>>;
    }) => void
  ) => {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
    readonly viewStore: StateStore<Record<string, unknown>>;
  };
  readonly runWithCommandMiddleware: <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ) => T;
  readonly runWithReadMiddleware: <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ) => T;
}

export const EDITOR_PLUGIN_RUNTIMES = new WeakMap<Editor, PluginRuntime>();

export function createPluginRuntime(host: PluginRuntimeHost): PluginRuntime {
  const lifecycleByLineage = new Map<symbol, PluginLifecycleRecord>();
  const resolving = new Map<
    AnyPluginHandle,
    {
      readonly access: PluginHandleAccess<any, any, any, any>;
      readonly readMeta: PluginReadMeta;
    }
  >();
  const resolvingPluginKeys = new Set<string>();

  let derivedDirty = true;
  let flatBeforePublish: BeforePublishHandler[] = [];
  let flatCommitHandlers: Array<(commit: Commit) => void> = [];
  let flatInvariants: PluginInvariantEntry[] = [];
  let flatCorrections: PluginCorrectionEntry[] = [];
  const flatCmdMiddlewares = new Map<string, MiddlewareFn[]>();
  const flatReadMiddlewares = new Map<string, MiddlewareFn[]>();

  const rebuildDerived = (): void => {
    if (!derivedDirty) return;
    derivedDirty = false;
    flatBeforePublish = [];
    flatCommitHandlers = [];
    flatInvariants = [];
    flatCorrections = [];
    flatCmdMiddlewares.clear();
    flatReadMiddlewares.clear();
    for (const rec of lifecycleByLineage.values()) {
      flatBeforePublish.push(...rec.beforePub);
      flatCommitHandlers.push(...rec.staticCommits, ...rec.actCommits);
      flatInvariants.push(...rec.invariants);
      flatCorrections.push(...rec.corrections);
      for (const m of rec.cmdMw) pushMapList(flatCmdMiddlewares, m.key, m.fn);
      for (const m of rec.readMw) pushMapList(flatReadMiddlewares, m.key, m.fn);
    }
  };

  const getSessionStore = (
    activeHandle: AnyPluginHandle,
    entryOptions: Record<string, unknown> | undefined,
    isView: boolean
  ): StateStore<any> => {
    const session = host.getSession();
    const map = isView ? session.pluginViewStores : session.pluginStates;
    const lineage = getPluginLineage(activeHandle);
    let store = map.get(lineage);
    if (!store) {
      const baseInit = isView
        ? initObjectFromSpec(
            activeHandle.spec.initialViewState ?? activeHandle.spec.viewState
          )
        : activeHandle.spec.stateFields
          ? activeHandle.spec.stateFields()
          : initObjectFromSpec(activeHandle.spec.initialState);
      store = createStateStore({
        ...baseInit,
        ...initObjectFromSpec(
          isView ? entryOptions?.initialViewState : entryOptions?.initialState
        ),
      });
      map.set(lineage, store);
    }
    return store;
  };

  const makeLiveStore = (
    h: AnyPluginHandle,
    opts: Record<string, unknown> | undefined,
    isView: boolean
  ): StateStore<any> => {
    const get = () => getSessionStore(h, opts, isView);
    return {
      get: ((k?: any) => get().get(k)) as any,
      set: ((...a: [any, any?]) => (get().set as any)(...a)) as any,
      snapshot: () => get().snapshot(),
      subscribe: (l) => get().subscribe(l),
    };
  };

  const hasMw = (isRead: boolean, name: string): boolean => {
    rebuildDerived();
    const map = isRead ? flatReadMiddlewares : flatCmdMiddlewares;
    return (map.get(name)?.length ?? 0) > 0;
  };
  const hasReadMiddleware = (name: string) => hasMw(true, name);
  const hasCommandMiddleware = (name: string) => hasMw(false, name);

  const runMiddlewareChain = <T>(
    isRead: boolean,
    name: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    buildCtx: (
      editor: Editor,
      curInput: unknown,
      next: (...nextArgs: unknown[]) => unknown
    ) => Record<string, unknown>,
    invokingEditor?: Editor
  ): T => {
    rebuildDerived();
    const list = (isRead ? flatReadMiddlewares : flatCmdMiddlewares).get(name);
    if (!list || list.length === 0) return baseFn(initialInput);
    const editor = invokingEditor ?? host.getEditor();
    const dispatch = (stepIdx: number, curInput: unknown): unknown => {
      if (stepIdx < list.length) {
        const next = (...nextArgs: unknown[]) =>
          dispatch(stepIdx + 1, nextArgs.length > 0 ? nextArgs[0] : curInput);
        return list[stepIdx](buildCtx(editor, curInput, next));
      }
      return baseFn(curInput);
    };
    return dispatch(0, initialInput) as T;
  };

  const runWithReadMiddleware = <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ): T =>
    runMiddlewareChain(
      true,
      readName,
      initialInput,
      baseFn,
      (editor, input, next) => ({ editor, input, next, state: editor.read }),
      invokingEditor
    );

  const runWithCommandMiddleware = <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ): T => {
    const execTx = invokingEditor ? invokingEditor.tx : host.tx;
    return runMiddlewareChain(
      false,
      cmdName,
      initialInput,
      baseFn,
      (editor, input, next) => {
        const r = editor.read;
        return {
          editor,
          input,
          next: Object.assign(next, {
            after: (cb?: (res: unknown) => unknown) => {
              const res = next();
              return cb ? cb(res) : res;
            },
          }),
          state: {
            marks: r.marks,
            nodes: r.nodes,
            roots: r.roots,
            selection: r.selection,
            text: r.text,
            transaction: Object.assign(
              (fn: (t: Transaction) => void) => execTx(fn),
              {
                extend: (_base: unknown, fn: (t: Transaction) => void) =>
                  execTx(fn),
              }
            ),
          },
          tx: host.getActiveUpdateTx(),
        };
      },
      invokingEditor
    );
  };

  const dispatchWrappedMiddleware = (
    key: string,
    prop: string,
    fn: (...args: unknown[]) => unknown,
    args: unknown[],
    targetEditor: Editor,
    isRead: boolean
  ): unknown => {
    const qualified = `${key}.${prop}`;
    const mwKey = hasMw(isRead, qualified)
      ? qualified
      : hasMw(isRead, prop)
        ? prop
        : null;
    if (!mwKey) return fn(...args);
    const runner = isRead ? runWithReadMiddleware : runWithCommandMiddleware;
    return runner(
      mwKey,
      args[0],
      (resolved) =>
        args.length === 0 && resolved === undefined
          ? fn()
          : fn(resolved, ...args.slice(1)),
      targetEditor
    );
  };

  const buildReadProxyAndMeta = (
    targetEditor: Editor,
    key: string,
    state: StateStore<any>,
    resolvedOptions: Record<string, unknown>,
    mergedApi: Record<string, unknown>,
    mergedCommands: Record<string, unknown>,
    mergedUpdates: Record<string, unknown>,
    pluginSlots: Record<string, unknown>,
    readFactories: Array<(c: Record<string, unknown>) => unknown>
  ): PluginReadMeta => {
    let cachedReadVer = -1;
    let cachedReadEp = -1;
    let cachedReadState: unknown = null;
    let cachedReadSess: InternalSession | null = null;
    let cachedReadObj: Record<string, unknown> = {};

    const getLiveReads = (): Record<string, unknown> => {
      if (readFactories.length === 0) return cachedReadObj;
      const session = host.getSession();
      const stSnap = state.snapshot();
      if (
        cachedReadSess === session &&
        cachedReadVer === session.version &&
        cachedReadEp === session.readEpoch &&
        cachedReadState === stSnap
      ) {
        return cachedReadObj;
      }
      const nextReads: Record<string, unknown> = {};
      const readCtx = {
        document: targetEditor.read.value(),
        editor: targetEditor,
        options: resolvedOptions,
        selection: targetEditor.read.selection(),
        state: stSnap,
        store: state,
      };
      for (const factory of readFactories) {
        const out = factory(readCtx);
        if (isObj(out)) Object.assign(nextReads, out);
      }
      cachedReadSess = session;
      cachedReadVer = session.version;
      cachedReadEp = session.readEpoch;
      cachedReadState = stSnap;
      cachedReadObj = nextReads;
      return nextReads;
    };

    const invokeReadMw = (
      prop: string,
      fn: (...args: unknown[]) => unknown,
      args: unknown[]
    ): unknown =>
      dispatchWrappedMiddleware(key, prop, fn, args, targetEditor, true);

    const liveReads = () => (readFactories.length > 0 ? getLiveReads() : null);
    const liveOwn = (prop: PropertyKey) => {
      if (typeof prop !== 'string') return null;
      const live = liveReads();
      return live && Object.hasOwn(live, prop) ? live : null;
    };
    const readProxy: Record<string, unknown> = new Proxy(mergedApi, {
      get(target, prop) {
        if (typeof prop !== 'string') return Reflect.get(target, prop);
        const live = liveOwn(prop);
        if (live) {
          const val = live[prop];
          return typeof val === 'function'
            ? (...args: unknown[]) => {
                const fresh = getLiveReads()[prop];
                return invokeReadMw(
                  prop,
                  (...a: unknown[]) =>
                    typeof fresh === 'function'
                      ? (fresh as (...x: unknown[]) => unknown)(...a)
                      : fresh,
                  args
                );
              }
            : invokeReadMw(prop, () => val, []);
        }
        const baseVal = Reflect.has(target, prop)
          ? Reflect.get(target, prop)
          : Reflect.get(DEFAULT_PLUGIN_READS, prop);
        return typeof baseVal === 'function' &&
          (hasMw(true, `${key}.${prop}`) || hasMw(true, prop))
          ? (...args: unknown[]) =>
              invokeReadMw(prop, baseVal as (...a: unknown[]) => unknown, args)
          : baseVal;
      },
      getOwnPropertyDescriptor(target, prop) {
        const live = liveOwn(prop);
        if (live) {
          return {
            configurable: true,
            enumerable: true,
            value: live[prop as string],
            writable: true,
          };
        }
        return (
          Reflect.getOwnPropertyDescriptor(target, prop) ??
          Reflect.getOwnPropertyDescriptor(DEFAULT_PLUGIN_READS, prop)
        );
      },
      has: (target, prop) =>
        Boolean(
          liveOwn(prop) ||
          Reflect.has(target, prop) ||
          Reflect.has(DEFAULT_PLUGIN_READS, prop)
        ),
      ownKeys: (target) =>
        mergeOwnKeys(DEFAULT_PLUGIN_READS, target, liveReads()),
    });

    const updateMethods = new Proxy(mergedUpdates, {
      get: (target, prop) =>
        prop in target
          ? Reflect.get(target, prop)
          : Reflect.get(mergedCommands, prop),
      has: (target, prop) =>
        Reflect.has(target, prop) || Reflect.has(mergedCommands, prop),
      ownKeys: (target) => mergeOwnKeys(mergedCommands, target),
    });

    return { getLiveReads, readProxy, slots: pluginSlots, updateMethods };
  };

  const runActivateStep = (
    binding: ActivateStepBinding,
    bucket: ActivationBucket
  ): void => {
    const editor = host.getEditor();
    const cleanup = binding.fn({
      ...binding.ctx,
      acquire: (fn?: (...args: unknown[]) => unknown) => {
        if (typeof fn !== 'function') return () => {};
        const release = fn();
        if (typeof release === 'function') {
          bucket.cleanups.push(release as () => void);
        }
        return release;
      },
      afterPublish: (fn: (c: Record<string, unknown>) => void) => {
        if (typeof fn === 'function') {
          bucket.actCommits.push((commit) =>
            fn({ ...binding.ctx, commit, editor })
          );
        }
      },
      beforePublish: (fn: (c: Record<string, unknown>) => unknown) => {
        if (typeof fn === 'function') {
          bucket.beforePub.push((payload) =>
            fn({ ...binding.ctx, ...payload })
          );
        }
      },
      onCleanup: (fn: () => void) => {
        if (typeof fn === 'function') bucket.cleanups.push(fn);
      },
    });
    if (typeof cleanup === 'function') {
      bucket.cleanups.push(cleanup as () => void);
    }
  };

  const runActivateBindings = (
    bindings: readonly ActivateStepBinding[],
    bucket: ActivationBucket,
    bestEffort = false,
    skipExisting = false
  ): void => {
    for (const binding of bindings) {
      if (skipExisting && bucket.actKeys.has(binding.key)) continue;
      if (bestEffort) {
        try {
          runActivateStep(binding, bucket);
          bucket.actKeys.add(binding.key);
        } catch {
          // best-effort rollback restore
        }
      } else {
        runActivateStep(binding, bucket);
        bucket.actKeys.add(binding.key);
      }
    }
  };

  const collectStaticLifecycle = (
    pluginKey: string,
    obj: Record<string, unknown>,
    ctx: Record<string, unknown>,
    staged: PluginStaticBucket
  ): void => {
    const editor = host.getEditor();
    const onObj = isObj(obj.on) ? obj.on : null;
    for (const cb of [onObj?.commit, obj.afterPublish]) {
      if (typeof cb === 'function') {
        staged.staticCommits.push((commit) =>
          (cb as (c: Record<string, unknown>) => void)({
            ...ctx,
            commit,
            editor,
          })
        );
      }
    }
    if (typeof obj.effects === 'function') {
      const fn = obj.effects as (c: Record<string, unknown>) => unknown;
      staged.staticCommits.push((commit) =>
        fn({
          ...ctx,
          afterPublish: (cb: (c: Record<string, unknown>) => void) => {
            if (typeof cb === 'function') cb({ ...ctx, commit, editor });
          },
          commit,
          editor,
        })
      );
    }
    if (Array.isArray(obj.invariants)) {
      for (const inv of obj.invariants) {
        const checkFn =
          typeof inv === 'function'
            ? inv
            : isObj(inv)
              ? [inv.check, inv.validate, inv.invariant].find(
                  (f) => typeof f === 'function'
                )
              : null;
        if (checkFn) {
          staged.invariants.push({
            check: checkFn as PluginInvariantEntry['check'],
            pluginKey,
          });
        }
        if (isObj(inv) && typeof inv.correct === 'function') {
          staged.corrections.push({
            correct: inv.correct as PluginCorrectionEntry['correct'],
            pluginKey,
          });
        }
      }
    }
    if (typeof obj.readMiddleware === 'function') {
      const rawRm = (
        obj.readMiddleware as (c: Record<string, unknown>) => unknown
      )({ ...ctx, around: registerReadAroundMiddleware, editor });
      if (Array.isArray(rawRm)) {
        collectMiddlewares(rawRm, '__readAround', 'read', staged.readMw);
      }
    }
    if (Array.isArray(obj.corrections)) {
      for (const corr of obj.corrections) {
        if (isObj(corr) && typeof corr.correct === 'function') {
          staged.corrections.push({
            correct: corr.correct as PluginCorrectionEntry['correct'],
            pluginKey,
          });
        }
      }
    }
    if (typeof obj.normalize === 'function') {
      staged.corrections.push({
        normalize: obj.normalize as PluginCorrectionEntry['normalize'],
        pluginKey,
      });
    }
  };

  const evaluatePluginSpec = (
    activeHandle: AnyPluginHandle,
    key: string,
    resolvedOptions: Record<string, unknown>,
    state: StateStore<any>,
    viewStore: StateStore<Record<string, unknown>>,
    targetEditor: Editor,
    collectLifecycle: boolean,
    onPartial?: (partial: {
      readonly access: PluginHandleAccess<any, any, any, any>;
      readonly readMeta: PluginReadMeta;
      readonly viewStore: StateStore<Record<string, unknown>>;
    }) => void
  ): PluginStaticBucket & {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
  } => {
    const activeKit = host.getActiveKit();
    const mergedApi: Record<string, unknown> = {};
    const mergedCommands: Record<string, unknown> = {};
    const mergedUpdates: Record<string, unknown> = {};
    const readFactories: Array<(c: Record<string, unknown>) => unknown> = [];
    if (typeof activeHandle.spec.read === 'function') {
      readFactories.push(activeHandle.spec.read);
    }
    const pluginSlots: Record<string, unknown> = {
      ...(isObj(activeHandle.spec.slots) ? activeHandle.spec.slots : {}),
      ...(isObj(resolvedOptions.slots) ? resolvedOptions.slots : {}),
    };

    const readMeta = buildReadProxyAndMeta(
      targetEditor,
      key,
      state,
      resolvedOptions,
      mergedApi,
      mergedCommands,
      mergedUpdates,
      pluginSlots,
      readFactories
    );
    const access: PluginHandleAccess<any, any, any, any> = {
      api: mergedApi,
      do: mergedCommands,
      options: resolvedOptions,
      state,
    };
    onPartial?.({ access, readMeta, viewStore });

    const staged: PluginStaticBucket = {
      actSpecs: [],
      cmdMw: [],
      corrections: [],
      invariants: [],
      readMw: [],
      staticCommits: [],
    };

    const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
    const pluginSchemaObj = makePluginSchemaObj(
      activeKit.schema.element(nodeType),
      nodeType
    );
    const ctx: PluginContext<any, any> = {
      editor: targetEditor,
      options: resolvedOptions,
      state,
    };

    const txForwarder = new Proxy({} as Transaction, {
      get(_target, prop) {
        const curTx = host.getActiveUpdateTx();
        if (!curTx) {
          throw new Error(
            `Plugin "${key}" update method accessed tx.${String(prop)} outside a transaction`
          );
        }
        const val = (curTx as unknown as Record<PropertyKey, unknown>)[prop];
        return typeof val === 'function' ? val.bind(curTx) : val;
      },
    });
    const attachUpdateResult = (raw: unknown) => {
      if (!isObj(raw)) return;
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'function') {
          const wrapped = (...args: unknown[]) => {
            if (host.getActiveUpdateTx()) {
              return (v as (...a: unknown[]) => unknown)(...args);
            }
            let result: unknown;
            targetEditor.tx((t) => {
              const prev = host.getActiveUpdateTx();
              host.setActiveUpdateTx(t);
              try {
                result = (v as (...a: unknown[]) => unknown)(...args);
              } finally {
                host.setActiveUpdateTx(prev);
              }
            });
            return result;
          };
          mergedUpdates[k] = wrapped;
          if (!(k in mergedCommands)) mergedCommands[k] = wrapped;
        } else {
          mergedUpdates[k] = v;
        }
      }
    };

    const fullCtx: Record<string, unknown> = {
      api: mergedApi,
      editor: targetEditor,
      options: resolvedOptions,
      plugin: activeHandle,
      schema: pluginSchemaObj,
      slots: pluginSlots,
      state,
      store: state,
      update: mergedUpdates,
      viewStore,
    };

    const applyLayer = (
      layer: Record<string, unknown>,
      isBase: boolean,
      sourceKey?: unknown
    ): void => {
      if (typeof layer.api === 'function') {
        const res = (layer.api as (c: Record<string, unknown>) => unknown)(
          isBase ? (ctx as unknown as Record<string, unknown>) : fullCtx
        );
        if (isObj(res)) Object.assign(mergedApi, res);
      }
      if (typeof layer.commands === 'function') {
        const bundle = extractCommandBundle(
          (layer.commands as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            around: registerAroundMiddleware,
          })
        );
        Object.assign(mergedCommands, bundle.map);
        if (collectLifecycle) {
          collectMiddlewares(
            bundle.middlewares,
            '__around',
            'command',
            staged.cmdMw
          );
        }
      }
      if (!isBase && typeof layer.read === 'function') {
        readFactories.push(
          layer.read as (c: Record<string, unknown>) => unknown
        );
      }
      if (typeof layer.reads === 'function') {
        const bundle = extractReadBundle(
          (layer.reads as (c: Record<string, unknown>) => unknown)({
            ...(isBase ? ctx : fullCtx),
            around: registerReadAroundMiddleware,
          })
        );
        if (collectLifecycle) {
          collectMiddlewares(
            bundle.middlewares,
            '__readAround',
            'read',
            staged.readMw
          );
        }
        if (Object.keys(bundle.map).length > 0) {
          readFactories.push(() => bundle.map);
        }
      }
      if (typeof layer.update === 'function') {
        attachUpdateResult(
          (layer.update as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            tx: txForwarder,
            ...(isBase ? {} : { view: viewStore }),
          })
        );
      }
      if (!isBase && isObj(layer.slots)) {
        Object.assign(pluginSlots, layer.slots);
      }
      if (collectLifecycle) {
        collectStaticLifecycle(key, layer, fullCtx, staged);
        if (isBase) {
          for (const actFn of getPluginActivateSteps(activeHandle)) {
            staged.actSpecs.push({ ctx: fullCtx, fn: actFn, key: actFn });
          }
        } else if (typeof layer.activate === 'function') {
          staged.actSpecs.push({
            ctx: fullCtx,
            fn: layer.activate as (c: Record<string, unknown>) => unknown,
            key: sourceKey,
          });
        }
      }
    };

    applyLayer(activeHandle.spec as unknown as Record<string, unknown>, true);
    for (const extFn of getPluginExtendFns(activeHandle)) {
      const res = extFn(fullCtx);
      if (isObj(res)) applyLayer(res, false, extFn);
    }

    const wrappedByKey = new Map<string, readonly [unknown, unknown]>();
    const wrapMap = (target: Record<string, unknown>) => {
      for (const cmdKey of Object.keys(target)) {
        const val = target[cmdKey];
        if (typeof val !== 'function') continue;
        const cached = wrappedByKey.get(cmdKey);
        if (cached && cached[0] === val) {
          target[cmdKey] = cached[1];
          continue;
        }
        const rawFn = val as (...args: unknown[]) => unknown;
        const wrapped = (...args: unknown[]) =>
          dispatchWrappedMiddleware(
            key,
            cmdKey,
            rawFn,
            args,
            targetEditor,
            false
          );
        wrappedByKey.set(cmdKey, [val, wrapped]);
        target[cmdKey] = wrapped;
      }
    };
    wrapMap(mergedCommands);
    wrapMap(mergedUpdates);

    if (readFactories.length > 0) {
      for (const rk of Object.keys(readMeta.getLiveReads())) {
        if (!Object.hasOwn(mergedApi, rk)) {
          Object.defineProperty(mergedApi, rk, {
            configurable: true,
            enumerable: true,
            get: () => readMeta.readProxy[rk],
          });
        }
      }
    }

    return { ...staged, access, readMeta };
  };

  const resolveOptions = (
    activeHandle: AnyPluginHandle,
    entryOptions: Record<string, unknown> | undefined,
    key: string
  ) => {
    const merged: Record<string, unknown> = {
      ...(activeHandle.defaultOptions as Record<string, unknown>),
      ...entryOptions,
      ...host.optionOverrides.get(key),
    };
    return host.clonePluginOptions ? cloneValue(merged) : merged;
  };

  interface ActivationBatch {
    readonly deactivated: PluginLifecycleRecord[];
    readonly newCleanups: Array<() => void>;
    readonly prevRecs: Map<symbol, PluginLifecycleRecord | undefined>;
  }

  let activeBatch: ActivationBatch | null = null;

  const recordBatchPrev = (
    lineage: symbol,
    prev: PluginLifecycleRecord | undefined
  ) => {
    if (activeBatch && !activeBatch.prevRecs.has(lineage)) {
      activeBatch.prevRecs.set(lineage, prev);
    }
  };

  const reactivateRecordBestEffort = (rec: PluginLifecycleRecord): void => {
    if (host.skipPluginActivation || rec.actSpecs.length === 0) return;
    clearRecordActivations(rec);
    runActivateBindings(rec.actSpecs, rec, true);
  };

  const preparePluginEntry = (key: string, handle: AnyPluginHandle) => {
    const entry = host.getActiveKit().pluginsByKey.get(key);
    if (entry && getPluginLineage(entry.handle) !== getPluginLineage(handle)) {
      throw new Error(
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage`
      );
    }
    const activeHandle = entry ? entry.handle : handle;
    return {
      activeHandle,
      entry,
      resolvedOptions: resolveOptions(activeHandle, entry?.options, key),
    };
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
    const optionsUnchanged = existingRec
      ? shallowOptionsEqual(existingRec.opts, resolvedOptions)
      : false;
    if (
      existingRec &&
      existingRec.handle === activeHandle &&
      optionsUnchanged
    ) {
      return existingRec.access;
    }
    const inFlight = resolving.get(activeHandle);
    if (inFlight) return inFlight.access;

    const state = makeLiveStore(activeHandle, resolvedOptions, false);
    const viewStore = makeLiveStore(activeHandle, resolvedOptions, true);
    const bucket: ActivationBucket = {
      actCommits: [],
      actKeys: new Set(),
      beforePub: [],
      cleanups: [],
    };
    let deactivatedExisting = false;

    try {
      const evaluated = evaluatePluginSpec(
        activeHandle,
        key,
        resolvedOptions,
        state,
        viewStore,
        host.getEditor(),
        Boolean(entry),
        (partial) => {
          resolving.set(activeHandle, partial);
          resolvingPluginKeys.add(key);
        }
      );
      const reuseExistingActivations = Boolean(
        existingRec &&
        optionsUnchanged &&
        isDescendantHandle(activeHandle, existingRec.handle)
      );
      if (existingRec && !reuseExistingActivations) {
        recordBatchPrev(lineage, existingRec);
        runCleanups(existingRec.cleanups);
        deactivatedExisting = true;
        activeBatch?.deactivated.push(existingRec);
      }
      if (entry && !host.skipPluginActivation) {
        if (reuseExistingActivations && existingRec) {
          for (const prevKey of existingRec.actKeys) {
            bucket.actKeys.add(prevKey);
          }
        }
        runActivateBindings(
          evaluated.actSpecs,
          bucket,
          false,
          reuseExistingActivations
        );
      }

      const mergeReuse = <T>(prev: readonly T[], next: T[]) =>
        existingRec && reuseExistingActivations ? [...prev, ...next] : next;

      recordBatchPrev(lineage, existingRec);
      activeBatch?.newCleanups.push(...bucket.cleanups);

      lifecycleByLineage.set(lineage, {
        ...evaluated,
        actCommits: mergeReuse(
          existingRec?.actCommits ?? [],
          bucket.actCommits
        ),
        actKeys: bucket.actKeys,
        beforePub: mergeReuse(existingRec?.beforePub ?? [], bucket.beforePub),
        cleanups: mergeReuse(existingRec?.cleanups ?? [], bucket.cleanups),
        handle: activeHandle,
        opts: { ...resolvedOptions },
      });
      derivedDirty = true;
      return evaluated.access;
    } catch (error) {
      runCleanups(bucket.cleanups);
      if (!activeBatch && deactivatedExisting && existingRec) {
        reactivateRecordBestEffort(existingRec);
      }
      throw error;
    } finally {
      resolving.delete(activeHandle);
      resolvingPluginKeys.delete(key);
    }
  };

  const resolvePluginForView = (
    viewEditor: Editor,
    key: string,
    handle: AnyPluginHandle,
    wrapState: <T extends object>(store: StateStore<T>) => StateStore<T>,
    onPartial?: (partial: {
      readonly access: PluginHandleAccess<any, any, any, any>;
      readonly readMeta: PluginReadMeta;
      readonly viewStore: StateStore<Record<string, unknown>>;
    }) => void
  ) => {
    const { activeHandle, resolvedOptions } = preparePluginEntry(key, handle);
    const state = wrapState(
      makeLiveStore(activeHandle, resolvedOptions, false)
    );
    const viewStore = wrapState(
      makeLiveStore(activeHandle, resolvedOptions, true)
    );
    const { access, readMeta } = evaluatePluginSpec(
      activeHandle,
      key,
      resolvedOptions,
      state,
      viewStore,
      viewEditor,
      false,
      onPartial
    );
    return { access, readMeta, viewStore };
  };

  const getPluginInstance = <THandle extends { readonly key: string }>(
    handle: THandle
  ): PluginInstanceAccess<THandle> => {
    const activeKit = host.getActiveKit();
    const entry = activeKit.pluginsByKey.get(handle.key);
    if (!entry) return buildEmptyPluginInstance<THandle>(handle.key);
    const rawHandle = handle as unknown as AnyPluginHandle;
    const activeHandle = entry.handle;
    const access =
      typeof rawHandle.of === 'function'
        ? rawHandle.of(host.getEditor())
        : resolvePlugin(handle.key, rawHandle);
    const meta =
      lifecycleByLineage.get(getPluginLineage(activeHandle))?.readMeta ??
      resolving.get(activeHandle)?.readMeta;
    const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
    return makePluginInstance<THandle>(
      handle.key,
      true,
      access,
      makeLiveStore(
        activeHandle,
        access.options as Record<string, unknown>,
        true
      ),
      meta?.readProxy ?? { ...DEFAULT_PLUGIN_READS, ...access.api },
      makePluginSchemaObj(activeKit.schema.element(nodeType), nodeType),
      meta?.updateMethods ?? (access.do as Record<string, unknown>),
      activeHandle.spec as unknown as Record<string, unknown>,
      meta?.slots
    );
  };

  return {
    activateKitLifecyclePlugins: (kitToScan) => {
      const prevBatch = activeBatch;
      const batch: ActivationBatch = {
        deactivated: [],
        newCleanups: [],
        prevRecs: new Map(),
      };
      activeBatch = batch;
      try {
        for (const entry of kitToScan.pluginsOrdered) {
          const spec = entry.handle.spec as unknown as Record<string, unknown>;
          if (
            LIFECYCLE_FN_KEYS.some((k) => typeof spec[k] === 'function') ||
            isObj(spec.on) ||
            (Array.isArray(spec.corrections) && spec.corrections.length > 0) ||
            (Array.isArray(spec.invariants) && spec.invariants.length > 0) ||
            getPluginExtendFns(entry.handle).length > 0
          ) {
            resolvePlugin(entry.key, entry.handle);
          }
        }
      } catch (error) {
        runCleanups(batch.newCleanups);
        for (const [lineage, prevRec] of batch.prevRecs) {
          if (prevRec) lifecycleByLineage.set(lineage, prevRec);
          else lifecycleByLineage.delete(lineage);
        }
        for (const prevRec of batch.deactivated) {
          reactivateRecordBestEffort(prevRec);
        }
        throw error;
      } finally {
        activeBatch = prevBatch;
        derivedDirty = true;
      }
    },
    cleanupAll: () => {
      for (const rec of lifecycleByLineage.values()) runCleanups(rec.cleanups);
      lifecycleByLineage.clear();
      derivedDirty = true;
      rebuildDerived();
    },
    getBeforePublishHandlers: () => {
      rebuildDerived();
      return flatBeforePublish;
    },
    getCommitHandlers: () => {
      rebuildDerived();
      return flatCommitHandlers;
    },
    getCorrections: () => {
      rebuildDerived();
      return flatCorrections;
    },
    getInvariants: () => {
      rebuildDerived();
      return flatInvariants;
    },
    getPluginInstance,
    hasCommandMiddleware,
    hasReadMiddleware,
    onSessionSwapped: (switchToNext, revertToPrev) => {
      const targets = [...lifecycleByLineage.values()].filter(
        (rec) => rec.cleanups.length > 0 || rec.actSpecs.length > 0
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
        for (let i = activated.length - 1; i >= 0; i -= 1) {
          clearRecordActivations(activated[i]);
        }
        revertToPrev();
        for (const rec of targets) reactivateRecordBestEffort(rec);
        throw error;
      } finally {
        derivedDirty = true;
      }
    },
    resolveInstalledPluginApi: (keys) => {
      const activeKit = host.getActiveKit();
      for (const key of keys) {
        const entry = activeKit.pluginsByKey.get(key);
        if (entry) {
          if (resolving.has(entry.handle) || resolvingPluginKeys.has(key)) {
            return undefined;
          }
          return resolvePlugin(key, entry.handle).api as Record<
            string,
            unknown
          >;
        }
      }
      return undefined;
    },
    resolvePlugin,
    resolvePluginForView,
    runWithCommandMiddleware,
    runWithReadMiddleware,
  };
}
