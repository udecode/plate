import { cloneValue, sameValue } from './clone';
import type { PluginCorrectionEntry } from './commit-pipeline';
import type {
  Editor,
  ExtractPluginApi,
  ExtractPluginCommands,
  ExtractPluginOptions,
  ExtractPluginState,
  PluginInstanceAccess,
} from './editor-types';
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

export const BUILTIN_EDITOR_COMMANDS = new Set([
  'addMark',
  'delete',
  'deleteSlice',
  'deleteText',
  'insertBreak',
  'insertNodes',
  'insertText',
  'redo',
  'removeMark',
  'removeNodes',
  'replaceSlice',
  'select',
  'setNodes',
  'splitNodes',
  'toggleMark',
  'undo',
  'unwrapNodes',
  'wrapNodes',
]);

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
  readonly sourceKey: unknown;
}

interface PluginLifecycleRecord {
  readonly access: PluginHandleAccess<any, any, any, any>;
  readonly activateCommitHandlers: Array<(commit: Commit) => void>;
  readonly activateSpecs: ActivateStepBinding[];
  readonly activatedKeys: Set<unknown>;
  readonly beforePublish: BeforePublishHandler[];
  readonly cleanups: Array<() => void>;
  readonly commandMiddlewares: Array<{
    readonly cmd: string;
    readonly handler: MiddlewareFn;
  }>;
  readonly corrections: PluginCorrectionEntry[];
  readonly handle: AnyPluginHandle;
  readonly invariants: PluginInvariantEntry[];
  readonly optionsSnapshot: Record<string, unknown>;
  readonly readMeta: PluginReadMeta;
  readonly readMiddlewares: Array<{
    readonly handler: MiddlewareFn;
    readonly readKey: string;
  }>;
  readonly staticCommitHandlers: Array<(commit: Commit) => void>;
}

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
  if (typeof raw === 'function') {
    const res = (raw as () => unknown)();
    return res && typeof res === 'object'
      ? (res as Record<string, unknown>)
      : {};
  }
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

const registerAroundMiddleware = (cmd: unknown, fn: MiddlewareFn) => ({
  __around: true as const,
  command: resolveCommandName(cmd),
  handler: fn,
});

const registerReadAroundMiddleware = (
  readTarget: unknown,
  fn: MiddlewareFn
) => ({
  __readAround: true as const,
  handler: fn,
  read: resolveCommandName(readTarget),
});

function collectMiddlewares<K extends 'command' | 'read'>(
  rawList: readonly unknown[],
  brandKey: '__around' | '__readAround',
  targetKey: K,
  onEntry: (target: string, handler: MiddlewareFn) => void
): void {
  for (const item of rawList) {
    if (
      item &&
      typeof item === 'object' &&
      (item as Record<string, unknown>)[brandKey] === true &&
      typeof (item as { handler?: unknown }).handler === 'function'
    ) {
      const rawTarget = (item as Record<string, unknown>)[targetKey];
      if (typeof rawTarget === 'string' && rawTarget.length > 0) {
        onEntry(rawTarget, (item as { handler: MiddlewareFn }).handler);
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

export function makePluginViewStoreAdapter(
  store: StateStore<Record<string, unknown>>
) {
  return {
    get: (k?: string) => (k === undefined ? store.snapshot() : store.get(k)),
    set: (
      updater: ((current: any) => any) | Record<string, unknown> | string,
      value?: any
    ) => {
      if (typeof updater === 'string') store.set(updater, value);
      else if (typeof updater === 'function') store.set(updater);
      else store.set(updater);
    },
    snapshot: () => store.snapshot(),
    subscribe: (l: () => void) => store.subscribe(l),
  };
}

export function buildEmptyPluginInstance<
  THandle extends { readonly key: string },
>(
  key: THandle['key'],
  emptyState: StateStore<Record<string, unknown>> = createStateStore<
    Record<string, unknown>
  >({})
): PluginInstanceAccess<THandle> {
  return {
    api: {} as ExtractPluginApi<THandle>,
    commands: {} as ExtractPluginCommands<THandle>,
    do: {} as ExtractPluginCommands<THandle>,
    installed: false,
    key,
    options: {} as ExtractPluginOptions<THandle>,
    read: {
      list: () => [],
      reviewOf: () => ({ marks: [] }),
    } as unknown as PluginInstanceAccess<THandle>['read'],
    rules: {},
    schema: { element: {}, mark: {}, property: {}, type: key },
    shortcuts: {},
    slots: {},
    state: emptyState as unknown as StateStore<ExtractPluginState<THandle>>,
    store: emptyState as unknown as PluginInstanceAccess<THandle>['store'],
    update: Object.assign(
      (_options?: Record<string, unknown>) => ({}),
      {}
    ) as PluginInstanceAccess<THandle>['update'],
    viewStore: makePluginViewStoreAdapter(
      emptyState
    ) as unknown as PluginInstanceAccess<THandle>['viewStore'],
  };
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
  readonly onSessionSwapped: () => void;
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
  const resolvingPlugins = new Set<AnyPluginHandle>();
  const resolvingPluginKeys = new Set<string>();
  const resolvingAccess = new Map<
    AnyPluginHandle,
    PluginHandleAccess<any, any, any, any>
  >();
  const resolvingReadMeta = new Map<AnyPluginHandle, PluginReadMeta>();

  let derivedDirty = true;
  let flatBeforePublish: BeforePublishHandler[] = [];
  let flatCommitHandlers: Array<(commit: Commit) => void> = [];
  let flatInvariants: PluginInvariantEntry[] = [];
  let flatCorrections: PluginCorrectionEntry[] = [];
  let flatCmdMiddlewares = new Map<string, MiddlewareFn[]>();
  let flatReadMiddlewares = new Map<string, MiddlewareFn[]>();

  const rebuildDerived = (): void => {
    if (!derivedDirty) return;
    derivedDirty = false;
    flatBeforePublish = [];
    flatCommitHandlers = [];
    flatInvariants = [];
    flatCorrections = [];
    flatCmdMiddlewares = new Map();
    flatReadMiddlewares = new Map();
    for (const rec of lifecycleByLineage.values()) {
      flatBeforePublish.push(...rec.beforePublish);
      flatCommitHandlers.push(
        ...rec.staticCommitHandlers,
        ...rec.activateCommitHandlers
      );
      flatInvariants.push(...rec.invariants);
      flatCorrections.push(...rec.corrections);
      for (const m of rec.commandMiddlewares) {
        const list = flatCmdMiddlewares.get(m.cmd) ?? [];
        list.push(m.handler);
        flatCmdMiddlewares.set(m.cmd, list);
      }
      for (const m of rec.readMiddlewares) {
        const list = flatReadMiddlewares.get(m.readKey) ?? [];
        list.push(m.handler);
        flatReadMiddlewares.set(m.readKey, list);
      }
    }
  };

  const getSessionPluginState = (
    activeHandle: AnyPluginHandle,
    entryOptions?: Record<string, unknown>
  ): StateStore<any> => {
    const session = host.getSession();
    const lineage = getPluginLineage(activeHandle);
    let store = session.pluginStates.get(lineage);
    if (!store) {
      const baseInit = activeHandle.spec.stateFields
        ? activeHandle.spec.stateFields()
        : initObjectFromSpec(activeHandle.spec.initialState);
      store = createStateStore({
        ...baseInit,
        ...initObjectFromSpec(entryOptions?.initialState),
      });
      session.pluginStates.set(lineage, store);
    }
    return store;
  };

  const getSessionPluginViewStore = (
    activeHandle: AnyPluginHandle,
    entryOptions?: Record<string, unknown>
  ): StateStore<Record<string, unknown>> => {
    const session = host.getSession();
    const lineage = getPluginLineage(activeHandle);
    let store = session.pluginViewStores.get(lineage);
    if (!store) {
      const baseInit = initObjectFromSpec(
        activeHandle.spec.initialViewState ?? activeHandle.spec.viewState
      );
      store = createStateStore<Record<string, unknown>>({
        ...baseInit,
        ...initObjectFromSpec(entryOptions?.initialViewState),
      });
      session.pluginViewStores.set(lineage, store);
    }
    return store;
  };

  const makeLiveDelegatingStore = <T extends object>(
    getter: () => StateStore<T>
  ): StateStore<T> => ({
    get: ((k?: any) =>
      k === undefined
        ? getter().get()
        : getter().get(k)) as StateStore<T>['get'],
    set: ((...args: [any, any?]) => {
      const target = getter().set as (...a: [any, any?]) => void;
      target(...args);
    }) as StateStore<T>['set'],
    snapshot: () => getter().snapshot(),
    subscribe: (listener) => getter().subscribe(listener),
  });

  const hasReadMiddleware = (readName: string): boolean => {
    rebuildDerived();
    return (flatReadMiddlewares.get(readName)?.length ?? 0) > 0;
  };

  const hasCommandMiddleware = (cmdName: string): boolean => {
    rebuildDerived();
    return (flatCmdMiddlewares.get(cmdName)?.length ?? 0) > 0;
  };

  const runWithReadMiddleware = <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ): T => {
    rebuildDerived();
    const list = flatReadMiddlewares.get(readName);
    if (!list || list.length === 0) return baseFn(initialInput);
    const editor = invokingEditor ?? host.getEditor();
    const dispatch = (stepIdx: number, curInput: unknown): unknown => {
      if (stepIdx < list.length) {
        const mw = list[stepIdx];
        return mw({
          editor,
          input: curInput,
          next: (...nextArgs: unknown[]) =>
            dispatch(stepIdx + 1, nextArgs.length > 0 ? nextArgs[0] : curInput),
          state: editor.read,
        });
      }
      return baseFn(curInput);
    };
    return dispatch(0, initialInput) as T;
  };

  const runWithCommandMiddleware = <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ): T => {
    rebuildDerived();
    const list = flatCmdMiddlewares.get(cmdName);
    if (!list || list.length === 0) return baseFn(initialInput);
    const editor = invokingEditor ?? host.getEditor();
    const execTx = invokingEditor ? invokingEditor.tx : host.tx;
    const dispatch = (stepIdx: number, curInput: unknown): unknown => {
      if (stepIdx < list.length) {
        const mw = list[stepIdx];
        const next = Object.assign(
          (...nextArgs: unknown[]) =>
            dispatch(stepIdx + 1, nextArgs.length > 0 ? nextArgs[0] : curInput),
          {
            after: (cb?: (res: unknown) => unknown) => {
              const res = dispatch(stepIdx + 1, curInput);
              return cb ? cb(res) : res;
            },
          }
        );
        return mw({
          editor,
          input: curInput,
          next,
          state: {
            marks: () => editor.read.marks(),
            nodes: editor.read.nodes,
            roots: () => editor.read.roots(),
            selection: editor.read.selection,
            text: editor.read.text,
            transaction: Object.assign(
              (fn: (t: Transaction) => void) => execTx(fn),
              {
                extend: (_base: unknown, fn: (t: Transaction) => void) =>
                  execTx(fn),
              }
            ),
          },
          tx: host.getActiveUpdateTx(),
        });
      }
      return baseFn(curInput);
    };
    return dispatch(0, initialInput) as T;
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
        if (out && typeof out === 'object') Object.assign(nextReads, out);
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
    ): unknown => {
      const qualified = `${key}.${prop}`;
      const mwKey = hasReadMiddleware(qualified)
        ? qualified
        : hasReadMiddleware(prop)
          ? prop
          : null;
      if (!mwKey) return fn(...args);
      return runWithReadMiddleware(
        mwKey,
        args[0],
        (resolved) =>
          args.length === 0 && resolved === undefined
            ? fn()
            : fn(resolved, ...args.slice(1)),
        targetEditor
      );
    };

    const defaultReads: Record<string, unknown> = {
      list: () => [],
      reviewOf: () => ({ marks: [] }),
    };
    const readProxy: Record<string, unknown> = new Proxy(mergedApi, {
      get(target, prop) {
        if (typeof prop === 'string') {
          if (readFactories.length > 0) {
            const live = getLiveReads();
            if (Object.hasOwn(live, prop)) {
              const val = live[prop];
              if (typeof val === 'function') {
                return (...args: unknown[]) => {
                  const fresh = getLiveReads()[prop];
                  return invokeReadMw(
                    prop,
                    (...a: unknown[]) =>
                      typeof fresh === 'function'
                        ? (fresh as (...x: unknown[]) => unknown)(...a)
                        : fresh,
                    args
                  );
                };
              }
              return invokeReadMw(prop, () => val, []);
            }
          }
          const baseVal = Reflect.has(target, prop)
            ? Reflect.get(target, prop)
            : Reflect.get(defaultReads, prop);
          if (
            typeof baseVal === 'function' &&
            (hasReadMiddleware(`${key}.${prop}`) || hasReadMiddleware(prop))
          ) {
            return (...args: unknown[]) =>
              invokeReadMw(prop, baseVal as (...a: unknown[]) => unknown, args);
          }
          return baseVal;
        }
        return Reflect.get(target, prop);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop === 'string' && readFactories.length > 0) {
          const live = getLiveReads();
          if (Object.hasOwn(live, prop)) {
            return {
              configurable: true,
              enumerable: true,
              value: live[prop],
              writable: true,
            };
          }
        }
        return (
          Reflect.getOwnPropertyDescriptor(target, prop) ??
          Reflect.getOwnPropertyDescriptor(defaultReads, prop)
        );
      },
      has(target, prop) {
        if (
          typeof prop === 'string' &&
          readFactories.length > 0 &&
          Object.hasOwn(getLiveReads(), prop)
        ) {
          return true;
        }
        return Reflect.has(target, prop) || Reflect.has(defaultReads, prop);
      },
      ownKeys(target) {
        const base = [
          ...Reflect.ownKeys(defaultReads),
          ...Reflect.ownKeys(target),
        ];
        return Array.from(
          new Set(
            readFactories.length > 0
              ? [...base, ...Object.keys(getLiveReads())]
              : base
          )
        );
      },
    });

    const updateMethods = new Proxy(mergedUpdates, {
      get: (target, prop) =>
        prop in target
          ? Reflect.get(target, prop)
          : Reflect.get(mergedCommands, prop),
      has: (target, prop) =>
        Reflect.has(target, prop) || Reflect.has(mergedCommands, prop),
      ownKeys: (target) =>
        Array.from(
          new Set([
            ...Reflect.ownKeys(mergedCommands),
            ...Reflect.ownKeys(target),
          ])
        ),
    });

    return { getLiveReads, readProxy, slots: pluginSlots, updateMethods };
  };

  const runActivateStep = (
    binding: ActivateStepBinding,
    cleanups: Array<() => void>,
    beforePublish: BeforePublishHandler[],
    activateCommitHandlers: Array<(commit: Commit) => void>
  ): void => {
    const editor = host.getEditor();
    const cleanup = binding.fn({
      ...binding.ctx,
      acquire: (fn?: (...args: unknown[]) => unknown) => {
        if (typeof fn !== 'function') return () => {};
        const release = fn();
        if (typeof release === 'function') cleanups.push(release as () => void);
        return release;
      },
      afterPublish: (fn: (c: Record<string, unknown>) => void) => {
        if (typeof fn === 'function') {
          activateCommitHandlers.push((commit) =>
            fn({ ...binding.ctx, commit, editor })
          );
        }
      },
      beforePublish: (fn: (c: Record<string, unknown>) => unknown) => {
        if (typeof fn === 'function') {
          beforePublish.push((payload) => fn({ ...binding.ctx, ...payload }));
        }
      },
      onCleanup: (fn: () => void) => {
        if (typeof fn === 'function') cleanups.push(fn);
      },
    });
    if (typeof cleanup === 'function') cleanups.push(cleanup as () => void);
  };

  const collectStaticLifecycle = (
    pluginKey: string,
    obj: Record<string, unknown>,
    ctx: Record<string, unknown>,
    staticCommitHandlers: Array<(commit: Commit) => void>,
    invariants: PluginInvariantEntry[],
    corrections: PluginCorrectionEntry[],
    readMiddlewares: Array<{
      readonly handler: MiddlewareFn;
      readonly readKey: string;
    }>
  ): void => {
    const editor = host.getEditor();
    const onObj =
      obj.on && typeof obj.on === 'object'
        ? (obj.on as Record<string, unknown>)
        : null;
    if (onObj && typeof onObj.commit === 'function') {
      const fn = onObj.commit as (c: Record<string, unknown>) => void;
      staticCommitHandlers.push((commit) => fn({ ...ctx, commit, editor }));
    }
    if (typeof obj.afterPublish === 'function') {
      const fn = obj.afterPublish as (c: Record<string, unknown>) => void;
      staticCommitHandlers.push((commit) => fn({ ...ctx, commit, editor }));
    }
    if (typeof obj.effects === 'function') {
      const fn = obj.effects as (c: Record<string, unknown>) => unknown;
      staticCommitHandlers.push((commit) =>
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
        if (typeof inv === 'function') {
          invariants.push({
            check: inv as PluginInvariantEntry['check'],
            pluginKey,
          });
        } else if (inv && typeof inv === 'object') {
          const rec = inv as Record<string, unknown>;
          const checkFn =
            typeof rec.check === 'function'
              ? rec.check
              : typeof rec.validate === 'function'
                ? rec.validate
                : rec.invariant;
          if (typeof checkFn === 'function') {
            invariants.push({
              check: checkFn as PluginInvariantEntry['check'],
              pluginKey,
            });
          }
          if (typeof rec.correct === 'function') {
            corrections.push({
              correct: rec.correct as PluginCorrectionEntry['correct'],
              pluginKey,
            });
          }
        }
      }
    }
    if (typeof obj.readMiddleware === 'function') {
      const rawRm = (
        obj.readMiddleware as (c: Record<string, unknown>) => unknown
      )({ ...ctx, around: registerReadAroundMiddleware, editor });
      if (Array.isArray(rawRm)) {
        collectMiddlewares(rawRm, '__readAround', 'read', (readKey, handler) =>
          readMiddlewares.push({ handler, readKey })
        );
      }
    }
    if (Array.isArray(obj.corrections)) {
      for (const corr of obj.corrections) {
        if (
          corr &&
          typeof corr === 'object' &&
          typeof (corr as { correct?: unknown }).correct === 'function'
        ) {
          corrections.push({
            correct: (corr as { correct: PluginCorrectionEntry['correct'] })
              .correct,
            pluginKey,
          });
        }
      }
    }
    if (typeof obj.normalize === 'function') {
      corrections.push({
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
  ) => {
    const activeKit = host.getActiveKit();
    const mergedApi: Record<string, unknown> = {};
    const mergedCommands: Record<string, unknown> = {};
    const mergedUpdates: Record<string, unknown> = {};
    const readFactories: Array<(c: Record<string, unknown>) => unknown> = [];
    if (typeof activeHandle.spec.read === 'function') {
      readFactories.push(activeHandle.spec.read);
    }
    const pluginSlots: Record<string, unknown> = {
      ...(activeHandle.spec.slots && typeof activeHandle.spec.slots === 'object'
        ? activeHandle.spec.slots
        : {}),
      ...(resolvedOptions.slots && typeof resolvedOptions.slots === 'object'
        ? (resolvedOptions.slots as Record<string, unknown>)
        : {}),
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

    const stagedStaticCommitHandlers: Array<(commit: Commit) => void> = [];
    const stagedInvariants: PluginInvariantEntry[] = [];
    const stagedCorrections: PluginCorrectionEntry[] = [];
    const stagedCmdMiddlewares: Array<{
      readonly cmd: string;
      readonly handler: MiddlewareFn;
    }> = [];
    const stagedReadMiddlewares: Array<{
      readonly handler: MiddlewareFn;
      readonly readKey: string;
    }> = [];
    const stagedActivateSpecs: ActivateStepBinding[] = [];

    const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
    const pluginSchemaObj = {
      element: activeKit.schema.element(nodeType) ?? {},
      mark: {},
      property: {},
      type: nodeType,
    };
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
      if (!raw || typeof raw !== 'object') return;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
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

    if (activeHandle.spec.api) {
      const apiRes = activeHandle.spec.api(ctx);
      if (apiRes && typeof apiRes === 'object') {
        Object.assign(mergedApi, apiRes);
      }
    }
    if (typeof activeHandle.spec.commands === 'function') {
      const bundle = extractCommandBundle(
        (
          activeHandle.spec.commands as unknown as (
            c: Record<string, unknown>
          ) => unknown
        )({ ...fullCtx, around: registerAroundMiddleware })
      );
      Object.assign(mergedCommands, bundle.map);
      if (collectLifecycle) {
        collectMiddlewares(
          bundle.middlewares,
          '__around',
          'command',
          (cmd, handler) => stagedCmdMiddlewares.push({ cmd, handler })
        );
      }
    }
    if (typeof activeHandle.spec.reads === 'function') {
      const bundle = extractReadBundle(
        (
          activeHandle.spec.reads as unknown as (
            c: Record<string, unknown>
          ) => unknown
        )({
          ...ctx,
          around: registerReadAroundMiddleware,
          editor: targetEditor,
        })
      );
      if (collectLifecycle) {
        collectMiddlewares(
          bundle.middlewares,
          '__readAround',
          'read',
          (readKey, handler) => stagedReadMiddlewares.push({ handler, readKey })
        );
      }
      if (Object.keys(bundle.map).length > 0) {
        readFactories.push(() => bundle.map);
      }
    }
    if (typeof activeHandle.spec.update === 'function') {
      attachUpdateResult(
        activeHandle.spec.update({ ...fullCtx, tx: txForwarder })
      );
    }
    if (collectLifecycle) {
      collectStaticLifecycle(
        key,
        activeHandle.spec as unknown as Record<string, unknown>,
        fullCtx,
        stagedStaticCommitHandlers,
        stagedInvariants,
        stagedCorrections,
        stagedReadMiddlewares
      );
      for (const actFn of getPluginActivateSteps(activeHandle)) {
        stagedActivateSpecs.push({
          ctx: fullCtx,
          fn: actFn,
          sourceKey: actFn,
        });
      }
    }

    for (const extFn of getPluginExtendFns(activeHandle)) {
      const res = extFn(fullCtx);
      if (!res || typeof res !== 'object') continue;
      if (typeof res.api === 'function') {
        const extraApi = (res.api as (c: Record<string, unknown>) => unknown)(
          fullCtx
        );
        if (extraApi && typeof extraApi === 'object') {
          Object.assign(mergedApi, extraApi);
        }
      }
      if (typeof res.commands === 'function') {
        const bundle = extractCommandBundle(
          (res.commands as unknown as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            around: registerAroundMiddleware,
            editor: targetEditor,
          })
        );
        Object.assign(mergedCommands, bundle.map);
        if (collectLifecycle) {
          collectMiddlewares(
            bundle.middlewares,
            '__around',
            'command',
            (cmd, handler) => stagedCmdMiddlewares.push({ cmd, handler })
          );
        }
      }
      if (typeof res.read === 'function') {
        readFactories.push(
          res.read as unknown as (c: Record<string, unknown>) => unknown
        );
      }
      if (typeof res.reads === 'function') {
        const bundle = extractReadBundle(
          (res.reads as unknown as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            around: registerReadAroundMiddleware,
            editor: targetEditor,
          })
        );
        if (collectLifecycle) {
          collectMiddlewares(
            bundle.middlewares,
            '__readAround',
            'read',
            (readKey, handler) =>
              stagedReadMiddlewares.push({ handler, readKey })
          );
        }
        if (Object.keys(bundle.map).length > 0) {
          readFactories.push(() => bundle.map);
        }
      }
      if (typeof res.update === 'function') {
        attachUpdateResult(
          (res.update as unknown as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            tx: txForwarder,
            view: viewStore,
          })
        );
      }
      if (res.slots && typeof res.slots === 'object') {
        Object.assign(pluginSlots, res.slots);
      }
      if (collectLifecycle) {
        collectStaticLifecycle(
          key,
          res,
          fullCtx,
          stagedStaticCommitHandlers,
          stagedInvariants,
          stagedCorrections,
          stagedReadMiddlewares
        );
        if (typeof res.activate === 'function') {
          stagedActivateSpecs.push({
            ctx: fullCtx,
            fn: res.activate as (c: Record<string, unknown>) => unknown,
            sourceKey: extFn,
          });
        }
      }
    }

    const wrappedByRaw = new WeakMap<
      (...args: unknown[]) => unknown,
      (...args: unknown[]) => unknown
    >();
    const wrapCmdEntry = (cmdKey: string, val: unknown): unknown => {
      if (typeof val !== 'function') return val;
      const rawFn = val as (...args: unknown[]) => unknown;
      let wrapped = wrappedByRaw.get(rawFn);
      if (!wrapped) {
        wrapped = (...args: unknown[]) => {
          const qualified = `${key}.${cmdKey}`;
          const mwKey = hasCommandMiddleware(qualified)
            ? qualified
            : hasCommandMiddleware(cmdKey)
              ? cmdKey
              : null;
          if (!mwKey) return rawFn(...args);
          return runWithCommandMiddleware(
            mwKey,
            args[0],
            (resolved) =>
              args.length === 0 && resolved === undefined
                ? rawFn()
                : rawFn(resolved, ...args.slice(1)),
            targetEditor
          );
        };
        wrappedByRaw.set(rawFn, wrapped);
      }
      return wrapped;
    };
    for (const cmdKey of Object.keys(mergedCommands)) {
      mergedCommands[cmdKey] = wrapCmdEntry(cmdKey, mergedCommands[cmdKey]);
    }
    for (const updKey of Object.keys(mergedUpdates)) {
      mergedUpdates[updKey] = wrapCmdEntry(updKey, mergedUpdates[updKey]);
    }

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

    return {
      access,
      readMeta,
      stagedActivateSpecs,
      stagedCmdMiddlewares,
      stagedCorrections,
      stagedInvariants,
      stagedReadMiddlewares,
      stagedStaticCommitHandlers,
    };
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
    readonly deferredOldCleanups: Array<Array<() => void>>;
    readonly newCleanups: Array<() => void>;
    readonly prevRecords: Map<symbol, PluginLifecycleRecord | undefined>;
  }

  let activeBatch: ActivationBatch | null = null;

  const resolvePlugin = (
    key: string,
    handle: AnyPluginHandle
  ): PluginHandleAccess<any, any, any, any> => {
    const activeKit = host.getActiveKit();
    const entry = activeKit.pluginsByKey.get(key);
    if (entry && getPluginLineage(entry.handle) !== getPluginLineage(handle)) {
      throw new Error(
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage`
      );
    }
    const activeHandle = entry ? entry.handle : handle;
    const lineage = getPluginLineage(activeHandle);
    const resolvedOptions = resolveOptions(activeHandle, entry?.options, key);
    const existingRec = lifecycleByLineage.get(lineage);
    const optionsUnchanged = existingRec
      ? shallowOptionsEqual(existingRec.optionsSnapshot, resolvedOptions)
      : false;
    if (
      existingRec &&
      existingRec.handle === activeHandle &&
      optionsUnchanged
    ) {
      return existingRec.access;
    }
    if (resolvingPlugins.has(activeHandle)) {
      const partial = resolvingAccess.get(activeHandle);
      if (partial) return partial;
    }

    const state = makeLiveDelegatingStore(() =>
      getSessionPluginState(activeHandle, resolvedOptions)
    );
    const viewStore = makeLiveDelegatingStore(() =>
      getSessionPluginViewStore(activeHandle, resolvedOptions)
    );
    const stagedCleanups: Array<() => void> = [];
    const stagedBeforePublish: BeforePublishHandler[] = [];
    const stagedActivateCommitHandlers: Array<(commit: Commit) => void> = [];
    const stagedActivatedKeys = new Set<unknown>();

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
          resolvingPlugins.add(activeHandle);
          resolvingPluginKeys.add(key);
          resolvingAccess.set(activeHandle, partial.access);
          resolvingReadMeta.set(activeHandle, partial.readMeta);
        }
      );
      const reuseExistingActivations = Boolean(
        existingRec &&
        optionsUnchanged &&
        isDescendantHandle(activeHandle, existingRec.handle)
      );
      if (entry && !host.skipPluginActivation) {
        if (reuseExistingActivations && existingRec) {
          for (const prevKey of existingRec.activatedKeys) {
            stagedActivatedKeys.add(prevKey);
          }
        }
        for (const binding of evaluated.stagedActivateSpecs) {
          if (
            reuseExistingActivations &&
            stagedActivatedKeys.has(binding.sourceKey)
          ) {
            continue;
          }
          runActivateStep(
            binding,
            stagedCleanups,
            stagedBeforePublish,
            stagedActivateCommitHandlers
          );
          stagedActivatedKeys.add(binding.sourceKey);
        }
      }

      let finalCleanups = stagedCleanups;
      let finalBeforePublish = stagedBeforePublish;
      let finalActivateCommitHandlers = stagedActivateCommitHandlers;
      if (existingRec) {
        if (reuseExistingActivations) {
          finalCleanups = [...existingRec.cleanups, ...stagedCleanups];
          finalBeforePublish = [
            ...existingRec.beforePublish,
            ...stagedBeforePublish,
          ];
          finalActivateCommitHandlers = [
            ...existingRec.activateCommitHandlers,
            ...stagedActivateCommitHandlers,
          ];
        } else if (activeBatch) {
          activeBatch.deferredOldCleanups.push(existingRec.cleanups);
        } else {
          runCleanups(existingRec.cleanups);
        }
      }

      if (activeBatch) {
        if (!activeBatch.prevRecords.has(lineage)) {
          activeBatch.prevRecords.set(lineage, existingRec);
        }
        activeBatch.newCleanups.push(...stagedCleanups);
      }

      lifecycleByLineage.set(lineage, {
        access: evaluated.access,
        activateCommitHandlers: finalActivateCommitHandlers,
        activateSpecs: evaluated.stagedActivateSpecs,
        activatedKeys: stagedActivatedKeys,
        beforePublish: finalBeforePublish,
        cleanups: finalCleanups,
        commandMiddlewares: evaluated.stagedCmdMiddlewares,
        corrections: evaluated.stagedCorrections,
        handle: activeHandle,
        invariants: evaluated.stagedInvariants,
        optionsSnapshot: { ...resolvedOptions },
        readMeta: evaluated.readMeta,
        readMiddlewares: evaluated.stagedReadMiddlewares,
        staticCommitHandlers: evaluated.stagedStaticCommitHandlers,
      });
      derivedDirty = true;
      return evaluated.access;
    } catch (error) {
      runCleanups(stagedCleanups);
      throw error;
    } finally {
      resolvingPlugins.delete(activeHandle);
      resolvingPluginKeys.delete(key);
      resolvingAccess.delete(activeHandle);
      resolvingReadMeta.delete(activeHandle);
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
    const activeKit = host.getActiveKit();
    const entry = activeKit.pluginsByKey.get(key);
    if (entry && getPluginLineage(entry.handle) !== getPluginLineage(handle)) {
      throw new Error(
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage`
      );
    }
    const activeHandle = entry ? entry.handle : handle;
    const resolvedOptions = resolveOptions(activeHandle, entry?.options, key);
    const state = wrapState(
      makeLiveDelegatingStore(() =>
        getSessionPluginState(activeHandle, resolvedOptions)
      )
    );
    const viewStore = wrapState(
      makeLiveDelegatingStore(() =>
        getSessionPluginViewStore(activeHandle, resolvedOptions)
      )
    );
    const evaluated = evaluatePluginSpec(
      activeHandle,
      key,
      resolvedOptions,
      state,
      viewStore,
      viewEditor,
      false,
      onPartial
    );
    return {
      access: evaluated.access,
      readMeta: evaluated.readMeta,
      viewStore,
    };
  };

  const getPluginInstance = <THandle extends { readonly key: string }>(
    handle: THandle
  ): PluginInstanceAccess<THandle> => {
    const activeKit = host.getActiveKit();
    if (!activeKit.pluginsByKey.has(handle.key)) {
      return buildEmptyPluginInstance<THandle>(handle.key);
    }
    const rawHandle = handle as unknown as AnyPluginHandle;
    const entry = activeKit.pluginsByKey.get(handle.key);
    const activeHandle = entry ? entry.handle : rawHandle;
    const access =
      typeof rawHandle.of === 'function'
        ? rawHandle.of(host.getEditor())
        : resolvePlugin(handle.key, rawHandle);
    const meta =
      lifecycleByLineage.get(getPluginLineage(activeHandle))?.readMeta ??
      resolvingReadMeta.get(activeHandle);
    const liveViewStore = makeLiveDelegatingStore(() =>
      getSessionPluginViewStore(
        activeHandle,
        access.options as Record<string, unknown>
      )
    );
    const updateSurface =
      meta?.updateMethods ?? (access.do as Record<string, unknown>);
    const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
    return {
      ...access,
      api: access.api as ExtractPluginApi<THandle>,
      commands: access.do as ExtractPluginCommands<THandle>,
      do: access.do as ExtractPluginCommands<THandle>,
      installed: true,
      key: handle.key,
      options: access.options as ExtractPluginOptions<THandle>,
      read: (meta?.readProxy ?? {
        list: () => [],
        reviewOf: () => ({ marks: [] }),
        ...access.api,
      }) as PluginInstanceAccess<THandle>['read'],
      rules: activeHandle.spec.rules ?? {},
      schema: {
        element: activeKit.schema.element(nodeType) ?? {},
        mark: {},
        property: {},
        type: nodeType,
      },
      shortcuts: activeHandle.spec.shortcuts ?? {},
      slots: meta?.slots ?? activeHandle.spec.slots ?? {},
      state: access.state as StateStore<ExtractPluginState<THandle>>,
      store: access.state as PluginInstanceAccess<THandle>['store'],
      update: Object.assign(
        (_options?: Record<string, unknown>) => updateSurface,
        updateSurface
      ) as PluginInstanceAccess<THandle>['update'],
      viewStore: makePluginViewStoreAdapter(
        liveViewStore
      ) as unknown as PluginInstanceAccess<THandle>['viewStore'],
    };
  };

  return {
    activateKitLifecyclePlugins: (kitToScan) => {
      const prevBatch = activeBatch;
      const batch: ActivationBatch = {
        deferredOldCleanups: [],
        newCleanups: [],
        prevRecords: new Map(),
      };
      activeBatch = batch;
      try {
        for (const entry of kitToScan.pluginsOrdered) {
          const { spec } = entry.handle;
          if (
            typeof spec.activate === 'function' ||
            typeof spec.afterPublish === 'function' ||
            typeof spec.commands === 'function' ||
            typeof spec.effects === 'function' ||
            typeof spec.normalize === 'function' ||
            typeof spec.readMiddleware === 'function' ||
            typeof spec.reads === 'function' ||
            (spec.on !== undefined && typeof spec.on === 'object') ||
            (Array.isArray(spec.corrections) && spec.corrections.length > 0) ||
            (Array.isArray(spec.invariants) && spec.invariants.length > 0) ||
            getPluginExtendFns(entry.handle).length > 0
          ) {
            resolvePlugin(entry.key, entry.handle);
          }
        }
        for (const oldCleanups of batch.deferredOldCleanups) {
          runCleanups(oldCleanups);
        }
      } catch (error) {
        runCleanups(batch.newCleanups);
        for (const [lineage, prevRec] of batch.prevRecords) {
          if (prevRec) lifecycleByLineage.set(lineage, prevRec);
          else lifecycleByLineage.delete(lineage);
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
    onSessionSwapped: () => {
      const staged: Array<{
        readonly activateCommitHandlers: Array<(commit: Commit) => void>;
        readonly activatedKeys: Set<unknown>;
        readonly beforePublish: BeforePublishHandler[];
        readonly cleanups: Array<() => void>;
        readonly rec: PluginLifecycleRecord;
      }> = [];
      try {
        for (const rec of lifecycleByLineage.values()) {
          if (rec.cleanups.length === 0 && rec.activateSpecs.length === 0) {
            continue;
          }
          const nextCleanups: Array<() => void> = [];
          const nextBeforePublish: BeforePublishHandler[] = [];
          const nextActivateCommitHandlers: Array<(commit: Commit) => void> =
            [];
          const nextActivatedKeys = new Set<unknown>();
          const entry = {
            activateCommitHandlers: nextActivateCommitHandlers,
            activatedKeys: nextActivatedKeys,
            beforePublish: nextBeforePublish,
            cleanups: nextCleanups,
            rec,
          };
          staged.push(entry);
          if (!host.skipPluginActivation) {
            for (const binding of rec.activateSpecs) {
              runActivateStep(
                binding,
                nextCleanups,
                nextBeforePublish,
                nextActivateCommitHandlers
              );
              nextActivatedKeys.add(binding.sourceKey);
            }
          }
        }
        for (const item of staged) {
          const { rec } = item;
          runCleanups(rec.cleanups);
          rec.cleanups.push(...item.cleanups);
          rec.beforePublish.length = 0;
          rec.beforePublish.push(...item.beforePublish);
          rec.activateCommitHandlers.length = 0;
          rec.activateCommitHandlers.push(...item.activateCommitHandlers);
          rec.activatedKeys.clear();
          for (const k of item.activatedKeys) rec.activatedKeys.add(k);
        }
      } catch (error) {
        for (let i = staged.length - 1; i >= 0; i -= 1) {
          runCleanups(staged[i].cleanups);
        }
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
          if (
            resolvingPlugins.has(entry.handle) ||
            resolvingPluginKeys.has(key)
          ) {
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
