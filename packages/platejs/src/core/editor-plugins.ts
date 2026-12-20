import { cloneValue, sameValue } from './clone';
import {
  EDITOR_INTERNALS,
  commandTransactions,
  type PluginCorrectionEntry,
} from './commit-pipeline';
import type { Editor, PluginInstanceAccess } from './editor-types';
import {
  isString,
  isFunction,
  asArr,
  asObject,
  asString,
  getOrInit,
  isObj,
} from './plugin-utils';
import {
  type AnyPluginHandle,
  type CompiledKit,
  type CompiledPluginEntry,
  createStateStore,
  extractCommandBundle,
  extractReadBundle,
  extractShortcutEntries,
  getPluginActivateSteps,
  getPluginExtendFns,
  assertCoreEnabled,
  getPluginLineage,
  getPluginParent,
  isDescendantHandle,
  isTransactionOnly,
  mergeShortcutsMaps,
  type PluginHandleAccess,
  type PluginShortcutHandler,
  type StateStore,
} from './plugins';
import type { InternalSession } from './session';
import {
  compileTransferFormats,
  snapshotTransferFormats,
  type PluginDataTransferFormatDeclaration,
} from './transfer-formats';
import type { Transaction } from './tx';
import { isElementNode } from './types';
import type { Commit, CommitDraft, CommitMeta, DocumentValue } from './types';

export const updateLocators = new WeakMap<
  object,
  (editor: Editor, tx: Transaction, args: readonly unknown[]) => Transaction
>();
export const BUILTIN_EDITOR_COMMANDS =
  /*#__PURE__*/
  new Set(
    'addMark delete deleteSlice deleteText insertBreak insertNodes insertText redo removeMark removeNodes replaceSlice select setNodes splitNodes toggleMark undo unwrapNodes wrapNodes'.split(
      ' '
    )
  );

const LIFECYCLE_FN_KEYS = [
  'activate',
  'api',
  'afterPublish',
  'commands',
  'effects',
  'normalize',
  'readMiddleware',
  'reads',
] as const;

export function resolveCommandName(cmd: unknown): string {
  const descriptor = asObject(cmd);
  return (
    asString(cmd) ??
    asString(descriptor?.name) ??
    asString(descriptor?.key) ??
    (typeof cmd === 'number' || typeof cmd === 'boolean' ? String(cmd) : '')
  );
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
  readonly extensionFormats: unknown[];
  readonly formats: PluginDataTransferFormatDeclaration[];
  readonly contributions: readonly unknown[];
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
  readonly afterPublish: Array<(commit: Commit) => void>;
  readonly actSpecs: ActivateStepBinding[];
  readonly cmdMw: Array<{ readonly fn: MiddlewareFn; readonly key: string }>;
  readonly corrections: PluginCorrectionEntry[];
  readonly invariants: PluginInvariantEntry[];
  readonly readMw: Array<{ readonly fn: MiddlewareFn; readonly key: string }>;
  readonly transactionChanges: BeforePublishHandler[];
  readonly staticCommits: Array<(commit: Commit) => void>;
}

function allowsGenericToggle(schema: CompiledKit['schema'], type: string) {
  return (
    !schema.isInline(type) &&
    !schema.isVoid(type) &&
    Boolean(schema.element(type)?.content?.allowsText) &&
    schema.validateNodeProps?.({ type, children: [] }) !== false
  );
}

interface PluginLifecycleRecord extends ActivationBucket, PluginStaticBucket {
  readonly allowsToggle: boolean;
  readonly access: PluginHandleAccess<any, any, any, any>;
  readonly handle: AnyPluginHandle;
  readonly opts: Record<string, unknown>;
  readonly readMeta: PluginReadMeta;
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
  const v = isFunction(raw) ? raw() : raw;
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
const registerHandleMiddleware = (
  cmd: unknown,
  fn: (ctx: Record<string, unknown>) => unknown
) => {
  const command = resolveCommandName(cmd);
  return {
    __around: true as const,
    command,
    handler: (ctx: Record<string, unknown>) => {
      const { state } = ctx;
      const { tx } = ctx;
      if (!isObj(state) || !tx) return fn(ctx);
      type Author = (tx: Transaction) => void;
      const specs = new Map<object, readonly Author[]>();
      const build = (authors: readonly Author[]) => {
        const spec = {};
        specs.set(spec, authors);
        return spec;
      };
      const transaction = Object.assign((author: Author) => build([author]), {
        extend: (base: object, author: Author) =>
          build([...(specs.get(base) ?? []), author]),
      });
      const res = fn({ ...ctx, state: { ...state, transaction } });
      const authors = isObj(res) ? specs.get(res) : undefined;
      if (authors) {
        for (const author of authors) author(tx as Transaction);
        return true;
      }
      if (res === false || res === undefined) {
        const nextFn = ctx.next as (() => unknown) | undefined;
        return nextFn ? nextFn() : res;
      }
      return res;
    },
  };
};
const registerReadAroundMiddleware = makeAround('__readAround', 'read');

function collectMiddlewares(
  rawList: readonly unknown[],
  brandKey: '__around' | '__readAround',
  targetKey: 'command' | 'read',
  out: Array<{ readonly fn: MiddlewareFn; readonly key: string }>
): void {
  for (const item of rawList) {
    if (isObj(item) && item[brandKey] === true && isFunction(item.handler)) {
      const target = item[targetKey];
      if (isString(target) && target.length > 0) {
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

const resolvePluginSchemaKey = (
  spec: Record<string, unknown>,
  fallbackKey: string
): string => {
  const rawSchema = spec.schema as
    | { readonly mark?: { readonly key?: unknown } }
    | undefined;
  const markKey = rawSchema?.mark?.key;
  return isString(markKey) && markKey.length > 0 ? markKey : fallbackKey;
};

const makePluginSchemaObj = (
  element: unknown,
  type: string,
  key = type
): {
  readonly element: any;
  readonly key: string;
  readonly mark: Record<string, never>;
  readonly property: Record<string, never>;
  readonly type: string;
} => ({
  element: element ?? {},
  key,
  mark: {},
  property: {},
  type,
});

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

const normalizeMetaTags = (tags: unknown): readonly string[] | undefined => {
  if (isString(tags)) return [tags];
  if (Array.isArray(tags)) {
    return tags.filter((t): t is string => isString(t));
  }
  return undefined;
};

const mergeCommitMeta = (
  base: CommitMeta | undefined,
  extra: CommitMeta | undefined
): CommitMeta | undefined => {
  if (!base) return extra;
  if (!extra) return base;
  const baseTags = normalizeMetaTags(base.tags);
  const extraTags = normalizeMetaTags(extra.tags);
  const mergedTags =
    baseTags || extraTags
      ? [...(baseTags ?? []), ...(extraTags ?? [])]
      : undefined;
  return {
    ...base,
    ...extra,
    ...(mergedTags ? { tags: mergedTags } : {}),
  };
};

const makePluginInstance = <
  THandle extends {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  },
>(
  key: string,
  installed: boolean,
  access: PluginHandleAccess<any, any, any, any>,
  viewStore: StateStore<Record<string, unknown>>,
  read: unknown,
  schema: ReturnType<typeof makePluginSchemaObj>,
  updateSurface: Record<string, unknown>,
  spec?: Record<string, unknown>,
  slots?: unknown,
  shortcuts?: unknown,
  bindUpdate?: (options?: Record<string, unknown>) => Record<string, unknown>,
  on?: Record<string, unknown>,
  contributions?: readonly unknown[],
  dataTransferFormats: readonly PluginDataTransferFormatDeclaration[] = []
): PluginInstanceAccess<THandle> =>
  ({
    ...access,
    commands: access.do,
    dataTransferFormats,
    contributions:
      contributions ??
      (Array.isArray(spec?.contributions) ? spec.contributions : []),
    installed,
    inject: access.options?.inject ?? spec?.inject ?? {},
    targetPlugins: (
      access.options?.targetPlugins ??
      spec?.targetPlugins ??
      []
    ).map((target: unknown) => (isString(target) ? { name: target } : target)),
    component: access.options?.component ?? spec?.component,
    get initialState() {
      return {
        ...initObjectFromSpec(spec?.initialState),
        ...initObjectFromSpec(access.options?.initialState),
      };
    },
    name: key,
    key,
    on: on ?? (isObj(spec?.on) ? spec.on : {}),
    read,
    rules: access.options?.rules ?? spec?.rules ?? {},
    get schema() {
      if (!installed) throw new Error(`Plugin "${key}" is not installed`);
      return schema;
    },
    shortcuts: shortcuts ?? spec?.shortcuts ?? {},
    slots: slots ?? spec?.slots ?? {},
    store: access.state,
    update: new Proxy(
      Object.assign(
        (options?: Record<string, unknown>) =>
          bindUpdate ? bindUpdate(options) : updateSurface,
        access.do,
        updateSurface
      ),
      {
        get: (target, prop) =>
          Reflect.has(target, prop)
            ? Reflect.get(target, prop)
            : Reflect.get(updateSurface, prop),
      }
    ),
    viewStore: makePluginViewStoreAdapter(viewStore),
  }) as unknown as PluginInstanceAccess<THandle>;

export function buildEmptyPluginInstance<
  THandle extends {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  },
>(
  key: string,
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
  readonly lifecycleErrorSink?: (error: unknown) => void;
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

export function getTransferFormats(editor: Editor) {
  return snapshotTransferFormats(
    editor,
    getEditorPluginRuntime(editor)?.transferFormats ?? []
  );
}

interface PluginRuntime {
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly extensionFormats: (handle: AnyPluginHandle) => readonly unknown[];
  readonly transferFormats: ReturnType<typeof compileTransferFormats>;
  readonly activateKitLifecyclePlugins: (kit: CompiledKit) => void;
  readonly deactivate: (handle: AnyPluginHandle) => void;
  readonly cleanupAll: () => void;
  readonly getBeforePublishHandlers: () => readonly BeforePublishHandler[];
  readonly getAfterPublishHandlers: () => ReadonlyArray<
    (commit: Commit) => void
  >;
  readonly getCommitHandlers: () => ReadonlyArray<(commit: Commit) => void>;
  readonly getChangeHandlers: (
    event: 'nodeChange' | 'textChange'
  ) => ReadonlyArray<(commit: Commit) => void>;
  readonly getCorrections: () => readonly PluginCorrectionEntry[];
  readonly getInvariants: () => readonly PluginInvariantEntry[];
  readonly getPluginInstance: <
    THandle extends {
      readonly handle?: { readonly key: string };
      readonly key?: string;
    },
  >(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly getRuntimeSlots: (
    key: string,
    handle: AnyPluginHandle
  ) => Readonly<Record<string, unknown>> | undefined;
  readonly hasCommandMiddleware: (cmdName: string) => boolean;
  readonly hasReadMiddleware: (readName: string) => boolean;
  readonly runtimeContentAttributes: ReadonlyArray<{
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly pluginKey: string;
  }>;
  readonly runtimeDecorators: ReadonlyArray<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }>;
  readonly runtimeShortcuts: CompiledKit['shortcuts'];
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
  readonly bindUpdateSurface: (
    surface: Record<string, unknown>,
    options?: Record<string, unknown>,
    targetEditor?: Editor
  ) => Record<string, unknown>;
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
    invokingEditor?: Editor,
    probe?: (fn: (tx: Transaction) => void) => boolean
  ) => T;
  readonly runWithReadMiddleware: <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ) => T;
}

const viewStateOwners = new WeakMap<Editor, object>();

/** Retain per-root plugin state when a standalone content view remounts. */
export function bindPluginViewState(view: Editor, owner: object): void {
  viewStateOwners.set(view, owner);
}

export const EDITOR_PLUGIN_RUNTIMES = new WeakMap<Editor, PluginRuntime>();

export function getEditorPluginRuntime(
  editor: Editor
): PluginRuntime | undefined {
  let cur: Editor | undefined = editor;
  while (cur) {
    const rt = EDITOR_PLUGIN_RUNTIMES.get(cur);
    if (rt) return rt;
    cur = EDITOR_INTERNALS.get(cur)?.parentEditor;
  }
  return undefined;
}

export function getEditorRuntimePluginSlots(
  editor: Editor,
  entry: CompiledPluginEntry
): Readonly<Record<string, unknown>> | undefined {
  const rt = getEditorPluginRuntime(editor);
  if (!rt) {
    return editor.plugin(entry.handle).slots as
      | Readonly<Record<string, unknown>>
      | undefined;
  }
  return rt.getRuntimeSlots(entry.key, entry.handle);
}

export function createPluginRuntime(host: PluginRuntimeHost): PluginRuntime {
  const attachedUpdateFns = new WeakSet<(...args: any[]) => unknown>();
  let pendingUpdateMeta: CommitMeta | undefined;
  let transferFormats: ReturnType<typeof compileTransferFormats> = [];
  const lifecycleByLineage = new Map<symbol, PluginLifecycleRecord>();
  let cachedInstanceKit: CompiledKit | null = null;
  const pluginInstanceCache = new Map<string, PluginInstanceAccess<any>>();
  const resolving = new Map<
    AnyPluginHandle,
    Pick<PluginLifecycleRecord, 'access' | 'readMeta'>
  >();
  const resolvingPluginKeys = new Set<string>();
  const runtimeContentAttributes: Array<{
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly pluginKey: string;
  }> = [];
  const registerRuntimeContentAttributes = (
    pluginKey: string,
    attrs: unknown
  ): void => {
    if (!isObj(attrs)) return;
    if (
      !runtimeContentAttributes.some(
        (item) => item.pluginKey === pluginKey && item.attributes === attrs
      )
    ) {
      runtimeContentAttributes.push({ attributes: attrs, pluginKey });
    }
  };
  const runtimeDecorators: Array<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }> = [];
  const registerRuntimeDecorator = (pluginKey: string, dec: unknown): void => {
    if (!dec || (!isFunction(dec) && typeof dec !== 'object')) return;
    if (
      !runtimeDecorators.some(
        (d) => d.pluginKey === pluginKey && d.decorate === dec
      )
    ) {
      runtimeDecorators.push({ decorate: dec, pluginKey });
    }
  };
  const runtimeShortcuts = new Map<
    string,
    Array<{
      readonly handler: PluginShortcutHandler;
      readonly pluginKey: string;
      readonly readOnly: boolean;
    }>
  >();
  const registerRuntimeShortcuts = (
    pluginKey: string,
    rawShortcuts: Readonly<Record<string, unknown>>
  ): void => {
    for (const item of extractShortcutEntries(rawShortcuts, pluginKey)) {
      const bucket = getOrInit(runtimeShortcuts, item.combo, () => []);
      if (
        !bucket.some(
          (existing) =>
            existing.pluginKey === pluginKey &&
            existing.handler === item.handler
        )
      ) {
        bucket.push({
          handler: item.handler,
          pluginKey,
          readOnly: item.readOnly,
        });
      }
    }
  };

  let derivedDirty = true;
  let flatBeforePublish: BeforePublishHandler[] = [];
  let flatAfterPublish: Array<(commit: Commit) => void> = [];
  let flatCommitHandlers: Array<(commit: Commit) => void> = [];
  const changeHandlers = {
    nodeChange: new Array<(commit: Commit) => void>(),
    textChange: new Array<(commit: Commit) => void>(),
  };
  let flatInvariants: PluginInvariantEntry[] = [];
  let flatCorrections: PluginCorrectionEntry[] = [];
  const flatCmdMiddlewares = new Map<string, MiddlewareFn[]>();
  const flatReadMiddlewares = new Map<string, MiddlewareFn[]>();

  const rebuildDerived = (): void => {
    if (!derivedDirty) return;
    derivedDirty = false;
    flatBeforePublish = [];
    flatAfterPublish = [];
    flatCommitHandlers = [];
    changeHandlers.nodeChange.length = 0;
    changeHandlers.textChange.length = 0;
    flatInvariants = [];
    flatCorrections = [];
    flatCmdMiddlewares.clear();
    flatReadMiddlewares.clear();
    for (const rec of lifecycleByLineage.values()) {
      flatBeforePublish.push(...rec.transactionChanges, ...rec.beforePub);
      flatCommitHandlers.push(...rec.staticCommits);
      for (const event of ['nodeChange', 'textChange'] as const) {
        const configured = asObject(rec.opts.on)?.[event];
        const declared = asObject(rec.handle.spec.on)?.[event];
        const resolved = rec.readMeta.on[event];
        if (!configured && !declared && !resolved) continue;
        const handlers = new Set([configured, declared, resolved].flat());
        for (const fn of handlers) {
          if (typeof fn !== 'function') continue;
          changeHandlers[event].push((commit) => {
            const editor = host.getEditor();
            try {
              fn({
                ...editor.plugin(rec.handle),
                editor,
                commit,
                plugin: rec.handle,
              });
            } catch (error) {
              host
                .getSession()
                .getActiveHost()
                ?.reportError?.({
                  cause: error,
                  phase:
                    event === 'nodeChange'
                      ? 'node-change-listener'
                      : 'text-change-listener',
                  pluginName: rec.handle.key,
                });
            }
          });
        }
      }
      flatAfterPublish.push(...rec.afterPublish, ...rec.actCommits);
      flatInvariants.push(...rec.invariants);
      flatCorrections.push(...rec.corrections);
      for (const m of rec.cmdMw) {
        getOrInit(flatCmdMiddlewares, m.key, () => []).push(m.fn);
      }
      for (const m of rec.readMw) {
        getOrInit(flatReadMiddlewares, m.key, () => []).push(m.fn);
      }
    }
  };

  const viewStoresBySession = new WeakMap<
    InternalSession,
    WeakMap<object, Map<symbol, StateStore<Record<string, unknown>>>>
  >();

  const getViewStoreMap = (
    session: InternalSession,
    ownerEditor?: Editor
  ): Map<symbol, StateStore<Record<string, unknown>>> => {
    const rootEditor = host.getEditor();
    const target = ownerEditor ?? rootEditor;
    const isDistinctView =
      Boolean(target) &&
      (target !== rootEditor ||
        Boolean(EDITOR_INTERNALS.get(target)?.parentEditor));
    if (!isDistinctView) return session.pluginViewStores;
    const byEditor = getOrInit(
      viewStoresBySession,
      session,
      () => new WeakMap()
    );
    return getOrInit(
      byEditor,
      viewStateOwners.get(target) ?? target,
      () => byEditor.get(target) ?? new Map()
    );
  };

  const resolveViewStateSpec = (
    handle: AnyPluginHandle
  ):
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>>)
    | undefined => {
    const stack: AnyPluginHandle[] = [handle];
    const visited = new Set<AnyPluginHandle>();
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || visited.has(cur)) continue;
      visited.add(cur);
      const spec = cur.spec as
        | {
            readonly initialViewState?:
              | Readonly<Record<string, unknown>>
              | (() => Readonly<Record<string, unknown>>);
            readonly viewState?:
              | Readonly<Record<string, unknown>>
              | (() => Readonly<Record<string, unknown>>);
          }
        | undefined;
      const found = spec?.initialViewState ?? spec?.viewState;
      if (found !== undefined) return found;
      const parent = getPluginParent(cur);
      if (parent && !visited.has(parent)) stack.push(parent);
      const { base } = cur as { readonly base?: AnyPluginHandle };
      if (base && !visited.has(base)) stack.push(base);
    }
    return undefined;
  };

  const getSessionStore = (
    activeHandle: AnyPluginHandle,
    entryOptions: Record<string, unknown> | undefined,
    isView: boolean,
    ownerEditor?: Editor
  ): StateStore<any> => {
    const session = host.getSession();
    const map = isView
      ? getViewStoreMap(session, ownerEditor)
      : session.pluginStates;
    const lineage = getPluginLineage(activeHandle);
    let store = map.get(lineage);
    if (!store) {
      const baseInit = isView
        ? initObjectFromSpec(resolveViewStateSpec(activeHandle))
        : isFunction(activeHandle.spec.stateFields)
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
    isView: boolean,
    ownerEditor?: Editor
  ): StateStore<any> => {
    const get = () => getSessionStore(h, opts, isView, ownerEditor);
    return {
      get: ((k?: any) => get().get(k)) as any,
      set: ((...a: [any, any?]) => (get().set as any)(...a)) as any,
      snapshot: () => get().snapshot(),
      subscribe: (l) => get().subscribe(l),
    };
  };

  const middlewareFor = (isRead: boolean, name: string) => {
    rebuildDerived();
    return (isRead ? flatReadMiddlewares : flatCmdMiddlewares).get(name);
  };
  const hasMw = (isRead: boolean, name: string) =>
    Boolean(middlewareFor(isRead, name)?.length);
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
    const list = middlewareFor(isRead, name);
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
    invokingEditor?: Editor,
    probe?: (fn: (tx: Transaction) => void) => boolean
  ): T => {
    const execTx = probe ?? (invokingEditor ? invokingEditor.tx : host.tx);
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
            after: (prefixOrCb?: unknown, nextInput?: unknown) =>
              isFunction(prefixOrCb)
                ? (prefixOrCb as (res: unknown) => unknown)(next())
                : nextInput !== undefined
                  ? next(nextInput)
                  : next(),
          }),
          state: {
            key: r.key,
            marks: r.marks,
            nodes: r.nodes,
            points: r.points,
            ranges: r.ranges,
            root: (name: string) => r.root(name),
            roots: r.roots,
            schema: r.schema,
            selection: r.selection,
            text: r.text,
            transaction: Object.assign(
              (fn: (t: Transaction) => void, meta?: CommitMeta) =>
                execTx((tx) => {
                  const previous = commandTransactions.get(tx.effects);
                  commandTransactions.set(tx.effects, fn);
                  try {
                    fn(tx);
                  } finally {
                    if (previous) commandTransactions.set(tx.effects, previous);
                    else commandTransactions.delete(tx.effects);
                  }
                }, meta),
              {
                extend: (
                  base: unknown,
                  fn: (t: Transaction) => void,
                  meta?: CommitMeta
                ) => {
                  const baseMeta =
                    isObj(base) &&
                    'meta' in base &&
                    isObj((base as { readonly meta?: unknown }).meta)
                      ? (base as { readonly meta: CommitMeta }).meta
                      : editor.lastCommit()?.meta;
                  return execTx(fn, {
                    ...(baseMeta?.origin !== undefined
                      ? { origin: baseMeta.origin }
                      : {}),
                    ...(baseMeta?.userId !== undefined
                      ? { userId: baseMeta.userId }
                      : {}),
                    ...meta,
                    merge: true,
                  });
                },
              }
            ),
            value: r.value,
            view: r.view,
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
    pluginShortcuts: Record<string, unknown>,
    viewStore: StateStore<Record<string, unknown>>,
    readFactories: Array<(c: any) => unknown>,
    pluginOn: Record<string, unknown>,
    pluginContributions: readonly unknown[]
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
      let nextReads: Record<string, unknown> = {};
      const stateView =
        isObj(stSnap) && Object.keys(stSnap).length > 0
          ? Object.assign(Object.create(targetEditor.read), stSnap)
          : targetEditor.read;
      const readCtx = {
        document: targetEditor.read.value(),
        editor: targetEditor,
        options: resolvedOptions,
        selection: targetEditor.read.selection(),
        state: stateView,
        store: state,
        viewStore,
      };
      for (const factory of readFactories) {
        const out = factory(readCtx);
        if (isFunction(out)) {
          nextReads = Object.assign(out, nextReads);
        } else if (isObj(out)) Object.assign(nextReads, out);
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
      if (!isString(prop)) return null;
      const live = liveReads();
      return live && Object.hasOwn(live, prop) ? live : null;
    };
    // Live reads can expose extra keys, which a proxy over the frozen API cannot do.
    const readProxy: Record<string, unknown> = new Proxy(
      {},
      {
        get(_target, prop) {
          if (!isString(prop)) return Reflect.get(mergedApi, prop);
          const live = liveOwn(prop);
          if (live) {
            const val = live[prop];
            return isFunction(val)
              ? (...args: unknown[]) => {
                  const fresh = getLiveReads()[prop];
                  return invokeReadMw(
                    prop,
                    (...a: unknown[]) =>
                      isFunction(fresh)
                        ? (fresh as (...x: unknown[]) => unknown)(...a)
                        : fresh,
                    args
                  );
                }
              : invokeReadMw(prop, () => val, []);
          }
          const baseVal = Reflect.has(mergedApi, prop)
            ? Reflect.get(mergedApi, prop)
            : Reflect.get(DEFAULT_PLUGIN_READS, prop);
          return isFunction(baseVal) &&
            (hasMw(true, `${key}.${prop}`) || hasMw(true, prop))
            ? (...args: unknown[]) =>
                invokeReadMw(
                  prop,
                  baseVal as (...a: unknown[]) => unknown,
                  args
                )
            : baseVal;
        },
        getOwnPropertyDescriptor(_target, prop) {
          const live = liveOwn(prop);
          if (live) {
            return {
              configurable: true,
              enumerable: true,
              value: live[prop as string],
              writable: true,
            };
          }
          const descriptor =
            Reflect.getOwnPropertyDescriptor(mergedApi, prop) ??
            Reflect.getOwnPropertyDescriptor(DEFAULT_PLUGIN_READS, prop);
          return descriptor && { ...descriptor, configurable: true };
        },
        has: (_target, prop) =>
          Boolean(
            liveOwn(prop) ||
            Reflect.has(mergedApi, prop) ||
            Reflect.has(DEFAULT_PLUGIN_READS, prop)
          ),
        ownKeys: () =>
          mergeOwnKeys(DEFAULT_PLUGIN_READS, mergedApi, liveReads()),
      }
    );

    const updateMethods = new Proxy(mergedUpdates, {
      get: (target, prop) => {
        if (prop in target) return Reflect.get(target, prop);
        if (prop in mergedCommands) return Reflect.get(mergedCommands, prop);
        if (liveOwn(prop)) throw new TypeError(`${String(prop)} is read-only.`);
        if (prop === 'text' || prop === 'nodes' || prop === 'selection') {
          throw new TypeError(`${String(prop)} is not callable.`);
        }
        return undefined;
      },
      has: (target, prop) =>
        Reflect.has(target, prop) || Reflect.has(mergedCommands, prop),
      ownKeys: (target) => mergeOwnKeys(mergedCommands, target),
    });

    return {
      contributions: pluginContributions,
      extensionFormats: [],
      formats: [],
      getLiveReads,
      on: pluginOn,
      get readProxy() {
        const live = liveReads();
        if (!isFunction(live)) return readProxy;
        return new Proxy(
          Object.assign((...args: unknown[]) => {
            const current = getLiveReads();
            return isFunction(current)
              ? Reflect.apply(current, current, args)
              : undefined;
          }, live),
          { get: (_, p) => Reflect.get(readProxy, p) }
        );
      },
      shortcuts: pluginShortcuts,
      slots: pluginSlots,
      updateMethods,
    };
  };

  const beforePublish = (
    queue: BeforePublishHandler[],
    ctx: Record<string, unknown>,
    fn: unknown
  ) => {
    if (typeof fn === 'function') {
      queue.push((payload) => fn({ ...ctx, ...payload }));
    }
  };
  const afterPublish = (
    queue: Array<(commit: Commit) => void>,
    ctx: Record<string, unknown>,
    editor: Editor,
    fn: unknown
  ) => {
    if (typeof fn === 'function') {
      queue.push((commit) => fn({ ...ctx, commit, editor }));
    }
  };

  const runActivateStep = (
    binding: ActivateStepBinding,
    bucket: ActivationBucket
  ): void => {
    const editor = host.getEditor();
    const onCleanup = (fn: unknown) => {
      if (typeof fn === 'function') bucket.cleanups.push(fn as () => void);
    };
    const cleanup = binding.fn({
      ...binding.ctx,
      acquire: (fn?: (...args: unknown[]) => unknown) => {
        if (typeof fn !== 'function') return () => {};
        const release = fn();
        onCleanup(release);
        return release;
      },
      afterPublish: (fn: unknown) =>
        afterPublish(bucket.actCommits, binding.ctx, editor, fn),
      beforePublish: (fn: unknown) =>
        beforePublish(bucket.beforePub, binding.ctx, fn),
      onCleanup,
    });
    onCleanup(cleanup);
  };

  const runActivateBindings = (
    bindings: readonly ActivateStepBinding[],
    bucket: ActivationBucket,
    bestEffort = false,
    skipExisting = false
  ): void => {
    for (const binding of bindings) {
      if (skipExisting && bucket.actKeys.has(binding.key)) continue;
      try {
        runActivateStep(binding, bucket);
        bucket.actKeys.add(binding.key);
      } catch (error) {
        if (!bestEffort) throw error;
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
    const onObj = asObject(obj.on);
    beforePublish(staged.transactionChanges, ctx, onObj?.transactionChange);
    afterPublish(staged.staticCommits, ctx, editor, onObj?.commit);
    afterPublish(staged.afterPublish, ctx, editor, obj.afterPublish);
    if (isFunction(obj.effects)) {
      const fn = obj.effects as (c: Record<string, unknown>) => unknown;
      staged.staticCommits.push((commit) =>
        fn({
          ...ctx,
          afterPublish: (cb: (c: Record<string, unknown>) => void) => {
            if (isFunction(cb)) cb({ ...ctx, commit, editor });
          },
          commit,
          editor,
        })
      );
    }
    const addCorrection = (item: unknown) => {
      if (isObj(item) && isFunction(item.correct)) {
        staged.corrections.push({
          correct: item.correct as PluginCorrectionEntry['correct'],
          pluginKey,
        });
      }
    };
    for (const inv of asArr(obj.invariants)) {
      const check = isFunction(inv)
        ? inv
        : isObj(inv)
          ? [inv.check, inv.validate, inv.invariant].find((f) => isFunction(f))
          : undefined;
      if (check) {
        staged.invariants.push({
          check: check as PluginInvariantEntry['check'],
          pluginKey,
        });
      }
      addCorrection(inv);
    }
    if (isFunction(obj.readMiddleware)) {
      const rawRm = (
        obj.readMiddleware as (c: Record<string, unknown>) => unknown
      )({ ...ctx, around: registerReadAroundMiddleware, editor });
      if (Array.isArray(rawRm)) {
        collectMiddlewares(rawRm, '__readAround', 'read', staged.readMw);
      }
    }
    for (const correction of asArr(obj.corrections)) addCorrection(correction);
    if (isFunction(obj.normalize)) {
      staged.corrections.push({
        normalize: obj.normalize as PluginCorrectionEntry['normalize'],
        pluginKey,
      });
    }
  };

  const invokeUpdate = (
    editor: Editor,
    fn: (...args: unknown[]) => unknown,
    args: unknown[],
    attached: boolean
  ) => {
    let result: unknown;
    const commit = editor.tx((tx) => {
      const previous = host.getActiveUpdateTx();
      host.setActiveUpdateTx(
        attached ? (updateLocators.get(fn)?.(editor, tx, args) ?? tx) : tx
      );
      try {
        result = fn(...args);
      } finally {
        host.setActiveUpdateTx(previous);
      }
    }, pendingUpdateMeta);
    if (
      attached &&
      commit === null &&
      EDITOR_INTERNALS.get(editor)?.getLastRefusal?.() !== undefined
    ) {
      return undefined;
    }
    return result;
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
  ): PluginStaticBucket &
    Pick<PluginLifecycleRecord, 'access' | 'readMeta'> => {
    const activeKit = host.getActiveKit();
    const mergedApi: Record<string, unknown> = {};
    const mergedCommands: Record<string, unknown> = {};
    const mergedUpdates: Record<string, unknown> = {};
    const readFactories: Array<(c: any) => unknown> = [];
    if (isFunction(activeHandle.spec.read)) {
      readFactories.push(activeHandle.spec.read);
    }
    const { spec } = activeHandle;
    const pluginSlots = {
      ...asObject(spec.slots),
      ...asObject(resolvedOptions.slots),
    };
    const pluginOn = { ...asObject(spec.on), ...asObject(resolvedOptions.on) };
    const pluginContributions = [...asArr(spec.contributions)];
    const pluginShortcuts: Record<string, unknown> =
      mergeShortcutsMaps(
        spec.shortcuts,
        asObject(resolvedOptions.shortcuts),
        key
      ) ?? {};

    const readMeta = buildReadProxyAndMeta(
      targetEditor,
      key,
      state,
      resolvedOptions,
      mergedApi,
      mergedCommands,
      mergedUpdates,
      pluginSlots,
      pluginShortcuts,
      viewStore,
      readFactories,
      pluginOn,
      pluginContributions
    );
    const access: PluginHandleAccess<any, any, any, any> = {
      api: mergedApi,
      do: mergedCommands,
      options: resolvedOptions,
      state,
    };
    onPartial?.({
      access,
      readMeta,
      viewStore,
    });

    const staged: PluginStaticBucket = {
      actSpecs: [],
      cmdMw: [],
      corrections: [],
      invariants: [],
      readMw: [],
      transactionChanges: [],
      afterPublish: [],
      staticCommits: [],
    };

    const nodeType =
      activeKit.pluginsByKey.get(activeHandle.key)?.elementType ??
      activeHandle.key;
    const pluginSchemaObj = makePluginSchemaObj(
      activeKit.schema.element(nodeType),
      nodeType,
      resolvePluginSchemaKey(
        activeHandle.spec as unknown as Record<string, unknown>,
        activeHandle.key
      )
    );
    const txForwarder = new Proxy({} as Transaction, {
      get(_target, prop) {
        const curTx = host.getActiveUpdateTx();
        if (!curTx) {
          throw new Error(
            `Plugin "${key}" update method accessed tx.${String(prop)} outside a transaction`
          );
        }
        const val = (curTx as unknown as Record<PropertyKey, unknown>)[prop];
        if (!isFunction(val)) return val;
        return Object.keys(val).length > 0
          ? Object.assign(val.bind(curTx), val)
          : val.bind(curTx);
      },
    });
    const attachUpdateResult = (raw: unknown) => {
      if (!isObj(raw) && !isFunction(raw)) return;
      for (const [k, v] of Object.entries(raw)) {
        if (isTransactionOnly(raw) || isTransactionOnly(v)) {
          Object.defineProperty(mergedUpdates, k, {
            value: () => {
              throw new TypeError(`${key}.${k} is transaction-only.`);
            },
          });
          continue;
        }
        if (isFunction(v)) {
          const wrapped = (...args: unknown[]) => {
            if (host.getActiveUpdateTx()) {
              return (v as (...a: unknown[]) => unknown)(...args);
            }
            return invokeUpdate(
              targetEditor,
              v as (...args: unknown[]) => unknown,
              args,
              true
            );
          };
          attachedUpdateFns.add(wrapped);
          mergedUpdates[k] = wrapped;
          if (!(k in mergedCommands)) mergedCommands[k] = wrapped;
        } else {
          mergedUpdates[k] = v;
        }
      }
    };

    const defineFormatsHelper = (first: unknown, second?: unknown): unknown => {
      if (isObj(second)) {
        const target = asObject(first);
        const targetPluginKey =
          asString(first) ??
          asString(target?.key) ??
          asString(target?.name) ??
          asString(asObject(target?.handle)?.key);
        return {
          __targetPluginKey: targetPluginKey,
          target: first,
          formats: second,
        };
      }
      return first;
    };

    const fullCtx: Record<string, unknown> = {
      api: mergedApi,
      defineFormats: defineFormatsHelper,
      editor: targetEditor,
      options: resolvedOptions,
      plugin: activeHandle,
      schema: pluginSchemaObj,
      slots: pluginSlots,
      state,
      store: state,
      get read() {
        return readMeta.readProxy;
      },
      update: readMeta.updateMethods,
      view: viewStore,
      viewStore,
    };

    const applyLayer = (
      layer: Record<string, unknown>,
      isBase: boolean,
      sourceKey?: unknown
    ): void => {
      if (!isBase && isObj(layer.formats)) {
        const { html } = layer.formats;
        if (
          isObj(html) &&
          html.priority !== undefined &&
          !Number.isFinite(html.priority)
        ) {
          throw new TypeError(`Invalid HTML priority for ${key}`);
        }
        resolvedOptions.formats = layer.formats;
      }
      if (!isBase && layer.initialState) {
        const defaults = initObjectFromSpec(layer.initialState);
        resolvedOptions.initialState = {
          ...defaults,
          ...initObjectFromSpec(resolvedOptions.initialState),
        };
        for (const [field, value] of Object.entries(defaults)) {
          if (!Object.hasOwn(state.get(), field)) state.set(field, value);
        }
      }
      if (!isBase && layer.formats) {
        readMeta.extensionFormats.push(layer.formats);
      }
      if (Array.isArray(layer.dataTransferFormats)) {
        readMeta.formats.push(...layer.dataTransferFormats);
      }
      if (isFunction(layer.api)) {
        const res = (layer.api as (c: Record<string, unknown>) => unknown)(
          fullCtx
        );
        if (
          res &&
          (typeof res === 'object' || isFunction(res)) &&
          'then' in res &&
          isFunction(res.then)
        ) {
          throw new TypeError('Plugin API factories must be synchronous.');
        }
        if (
          !isObj(res) ||
          (Object.getPrototypeOf(res) !== Object.prototype &&
            Object.getPrototypeOf(res) !== null)
        ) {
          throw new TypeError(
            'Plugin API factories must return a plain object.'
          );
        }
        Object.assign(mergedApi, res);
      }
      if (isFunction(layer.commands)) {
        const bundle = extractCommandBundle(
          (layer.commands as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            around: registerAroundMiddleware,
            handle: registerHandleMiddleware,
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
      if (!isBase && isFunction(layer.read)) {
        readFactories.push(
          layer.read as (c: Record<string, unknown>) => unknown
        );
      }
      if (isFunction(layer.reads)) {
        const bundle = extractReadBundle(
          (layer.reads as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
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
      if (isFunction(layer.update)) {
        attachUpdateResult(
          (layer.update as (c: Record<string, unknown>) => unknown)({
            ...fullCtx,
            tx: txForwarder,
            ...(isBase ? {} : { view: viewStore, viewStore }),
          })
        );
      }
      if (!isBase && isObj(layer.slots)) {
        Object.assign(pluginSlots, layer.slots);
      }
      if (!isBase && isObj(layer.on)) {
        for (const [evKey, handler] of Object.entries(layer.on)) {
          if (handler === undefined) continue;
          const prev = pluginOn[evKey];
          pluginOn[evKey] =
            prev === undefined
              ? handler
              : [
                  ...(Array.isArray(prev) ? prev : [prev]),
                  ...(Array.isArray(handler) ? handler : [handler]),
                ];
        }
      }
      if (!isBase && Array.isArray(layer.contributions)) {
        pluginContributions.push(...layer.contributions);
      }
      if (!isBase && isObj(layer.shortcuts)) {
        const nextShortcuts =
          mergeShortcutsMaps(
            pluginShortcuts,
            layer.shortcuts as Readonly<Record<string, unknown>>,
            key
          ) ?? {};
        for (const k of Object.keys(pluginShortcuts)) {
          delete pluginShortcuts[k];
        }
        Object.assign(pluginShortcuts, nextShortcuts);
      }
      if (collectLifecycle) {
        registerRuntimeDecorator(key, layer.decorate);
        if (isBase) registerRuntimeDecorator(key, resolvedOptions.decorate);
        registerRuntimeContentAttributes(
          key,
          isBase
            ? spec.render?.contentAttributes
            : asObject(layer.render)?.contentAttributes
        );
        if (isBase) {
          registerRuntimeContentAttributes(
            key,
            asObject(resolvedOptions.render)?.contentAttributes
          );
        } else if (isObj(layer.shortcuts)) {
          registerRuntimeShortcuts(key, layer.shortcuts);
        }
        collectStaticLifecycle(key, layer, fullCtx, staged);
        if (isBase) {
          for (const actFn of getPluginActivateSteps(activeHandle)) {
            staged.actSpecs.push({ ctx: fullCtx, fn: actFn, key: actFn });
          }
        } else if (isFunction(layer.activate)) {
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

    for (const [command, binding] of Object.entries(pluginShortcuts)) {
      if (!isObj(binding) || !binding.keys || binding.handler) continue;
      const hasUpdate =
        Object.prototype.propertyIsEnumerable.call(mergedUpdates, command) ||
        isFunction(mergedCommands[command]);
      const hasApi = isFunction(mergedApi[command]);
      if (binding.readOnly === true && hasUpdate && binding.target !== 'api') {
        throw new TypeError(
          `${key}.${command} cannot set \`readOnly: true\` on an update command`
        );
      }
      if (binding.target === 'api' && !hasApi) {
        throw new TypeError(`${key} targets missing API command ${command}`);
      }
      if (!hasUpdate && (binding.target === 'update' || !hasApi)) {
        throw new TypeError(`${key} targets missing update command ${command}`);
      }
      if (!binding.target && hasUpdate && hasApi) {
        throw new TypeError(`${command} matches both update and API commands`);
      }
    }
    if (activeHandle.spec.node || activeKit.schema.element(nodeType)) {
      const defaults: Record<string, unknown> = {};
      const inline = activeKit.schema.isInline(nodeType);
      type Landing = NonNullable<
        Parameters<Transaction['blocks']['insert']>[1]
      > & { at?: unknown };
      const resolveTarget = (at: unknown) => {
        if (isObj(at) && isString(at.id)) {
          return targetEditor.read.nodes.byId(at.id);
        }
        if (Array.isArray(at)) return { path: at, root: undefined };
        return null;
      };
      if (
        !mergedUpdates.toggle &&
        !mergedCommands.toggle &&
        allowsGenericToggle(activeKit.schema, nodeType)
      ) {
        defaults.toggle = () => {
          const sel = txForwarder.selection();
          if (sel?.kind !== 'text') return false;
          const path = sel.anchor.path.slice(0, -1);
          const block = txForwarder.nodes.get(path, sel.root)?.[0];
          if (!isElementNode(block)) return false;
          const type = block.type === nodeType ? 'paragraph' : nodeType;
          const patch: Record<string, unknown> = { type };
          for (const propertyKey of Object.keys(block)) {
            const property = activeKit.schema.property({
              key: propertyKey,
              placement: 'element',
              type: block.type,
            });
            if (!property) continue;
            const policy =
              property.lifecycle?.typeChange ?? property.typeChange;
            if (
              policy === 'drop' ||
              !activeKit.schema.property({
                key: propertyKey,
                placement: 'element',
                type,
              })
            ) {
              patch[propertyKey] = undefined;
            }
          }
          txForwarder.setNodeProps(path, patch, sel.root);
          for (const [i, child] of block.children.entries()) {
            if (!('text' in child)) continue;
            for (const mark of Object.keys(child)) {
              if (
                mark !== 'text' &&
                activeKit.schema.property({ key: mark, placement: 'text' })
                  ?.lifecycle?.typeChange === 'drop'
              ) {
                txForwarder.setLeafMarks(
                  [...path, i],
                  { [mark]: undefined },
                  sel.root
                );
              }
            }
          }
          return true;
        };
      }
      if (!mergedUpdates.insert && !mergedCommands.insert) {
        defaults.insert = (
          props: Record<string, unknown> = {},
          opts: Landing = {}
        ) => {
          if (opts.before !== undefined && opts.replaceEmpty !== undefined) {
            throw new TypeError(
              'replaceEmpty applies only to an after landing'
            );
          }
          if (!inline && typeof mergedUpdates.upsert === 'function') {
            return mergedUpdates.upsert(props, { ...opts, reuse: false });
          }
          const node = activeKit.schema.create(nodeType, props);
          if (!inline) {
            return (
              txForwarder.blocks.insert(node, {
                replaceEmpty: true,
                ...opts,
              }) !== false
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
      const matchingTarget = (target: unknown) => {
        const at = resolveTarget(target);
        return at &&
          txForwarder.nodes.get(at.path, at.root)?.[0]?.type === nodeType
          ? at
          : null;
      };
      if (!mergedUpdates.set && !mergedCommands.set) {
        defaults.set = (
          props: Record<string, unknown>,
          opts?: { at?: unknown }
        ) => {
          const at = matchingTarget(opts?.at);
          if (!at) return false;
          txForwarder.setNodeProps(at.path, props, at.root);
          return true;
        };
      }
      if (!mergedUpdates.remove && !mergedCommands.remove) {
        defaults.remove = (opts?: { at?: unknown }) => {
          const at = matchingTarget(opts?.at);
          if (!at) return false;
          txForwarder.removeNodes(
            at.path.slice(0, -1),
            at.path.at(-1) ?? 0,
            1,
            at.root
          );
          return true;
        };
      }
      attachUpdateResult(defaults);
    }
    const wrappedByKey = new Map<string, readonly [unknown, unknown]>();
    const wrapMap = (target: Record<string, unknown>) => {
      for (const cmdKey of Object.keys(target)) {
        const val = target[cmdKey];
        if (!isFunction(val)) continue;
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
        if (attachedUpdateFns.has(rawFn)) {
          attachedUpdateFns.add(wrapped);
        }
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

    // Scoped views wrap methods. Proxy invariants allow this on frozen accessors
    // but require frozen data properties to return the original function.
    for (const name of Reflect.ownKeys(mergedApi)) {
      const field = Object.getOwnPropertyDescriptor(mergedApi, name);
      if (field && 'value' in field) {
        Object.defineProperty(mergedApi, name, { get: () => field.value });
      }
    }
    Object.freeze(mergedApi);
    return { ...staged, access, readMeta };
  };

  const configurations = new WeakMap<object, Record<string, unknown>>();
  const resolveOptions = (
    activeHandle: AnyPluginHandle,
    inputOptions: Record<string, unknown> | undefined,
    key: string
  ) => {
    let entryOptions = inputOptions;
    if (typeof entryOptions?.__configure === 'function') {
      let resolved = configurations.get(entryOptions);
      if (!resolved) {
        resolved = entryOptions.__configure(host.getEditor()) as Record<
          string,
          unknown
        >;
        configurations.set(entryOptions, resolved);
      }
      entryOptions = resolved;
      assertCoreEnabled(key, resolved);
    }
    const defaultOpts = activeHandle.defaultOptions as Record<string, unknown>;
    const overrideOpts = host.optionOverrides.get(key);
    const merged: Record<string, unknown> = {
      ...defaultOpts,
      ...entryOptions,
      ...overrideOpts,
    };
    const shortcuts = mergeShortcutsMaps(
      mergeShortcutsMaps(
        asObject(defaultOpts?.shortcuts),
        asObject(entryOptions?.shortcuts),
        key
      ),
      asObject(overrideOpts?.shortcuts),
      key
    );
    if (shortcuts) merged.shortcuts = shortcuts;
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
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage (different descriptor family)`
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
    const allowsToggle = allowsGenericToggle(
      host.getActiveKit().schema,
      entry?.elementType ?? activeHandle.spec.node?.type ?? key
    );
    const optionsUnchanged = existingRec
      ? shallowOptionsEqual(existingRec.opts, resolvedOptions)
      : false;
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

      recordBatchPrev(lineage, existingRec);
      activeBatch?.newCleanups.push(...bucket.cleanups);

      const activations =
        existingRec && reuseExistingActivations
          ? {
              actKeys: bucket.actKeys,
              actCommits: [...existingRec.actCommits, ...bucket.actCommits],
              beforePub: [...existingRec.beforePub, ...bucket.beforePub],
              cleanups: [...existingRec.cleanups, ...bucket.cleanups],
            }
          : bucket;
      lifecycleByLineage.set(lineage, {
        ...evaluated,
        allowsToggle,
        ...activations,
        handle: activeHandle,
        opts: { ...resolvedOptions },
      });
      pluginInstanceCache.delete(key);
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
    const viewStore = wrapState(
      makeLiveStore(activeHandle, resolvedOptions, true, viewEditor)
    );
    const state = wrapState(
      makeLiveStore(activeHandle, resolvedOptions, false)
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

  const bindUpdateSurface = (
    surface: Record<string, unknown>,
    options?: Record<string, unknown>,
    targetEditor: Editor = host.getEditor()
  ): Record<string, unknown> => {
    if (!isObj(options)) return surface;
    const meta = options as CommitMeta;
    const invokeWithMeta = (
      fn: (...args: unknown[]) => unknown,
      args: unknown[]
    ): unknown => {
      const prevMeta = pendingUpdateMeta;
      pendingUpdateMeta = mergeCommitMeta(prevMeta, meta);
      try {
        return attachedUpdateFns.has(fn) || host.getActiveUpdateTx()
          ? fn(...args)
          : invokeUpdate(targetEditor, fn, args, false);
      } finally {
        pendingUpdateMeta = prevMeta;
      }
    };
    return new Proxy(surface, {
      get(target, prop, receiver) {
        const val = Reflect.get(target, prop, receiver);
        if (!isFunction(val)) return val;
        return (...args: unknown[]) =>
          invokeWithMeta(val as (...a: unknown[]) => unknown, args);
      },
    });
  };

  const getPluginInstance = <
    THandle extends {
      readonly handle?: { readonly key: string };
      readonly key?: string;
    },
  >(
    handle: THandle
  ): PluginInstanceAccess<THandle> => {
    const rawObj = asObject(handle) as
      | {
          readonly __configured?: boolean;
          readonly handle?: AnyPluginHandle;
          readonly key?: string;
        }
      | undefined;
    const nested = rawObj?.handle;
    const unwrapped =
      nested && (rawObj?.__configured || isString(nested.key))
        ? nested
        : (rawObj as unknown as AnyPluginHandle | undefined);
    const pluginKey = isString(handle)
      ? handle
      : (unwrapped?.key ?? rawObj?.key ?? '');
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
    const isHandleInstalled = rawObj?.__configured
      ? entry.source === handle
      : rawObj && 'base' in rawObj
        ? activeHandle === unwrapped ||
          Boolean(
            entry.source &&
            'base' in entry.source &&
            (entry.source.base === rawObj.base || related())
          )
        : !unwrapped ||
          (!isFunction(unwrapped.of) && !('spec' in unwrapped)) ||
          activeHandle === unwrapped ||
          related();
    const access = isFunction(unwrapped?.of)
      ? unwrapped.of(host.getEditor())
      : resolvePlugin(pluginKey, activeHandle);
    const canCache =
      isHandleInstalled &&
      !resolving.has(activeHandle) &&
      !resolvingPluginKeys.has(pluginKey);
    if (canCache) {
      const cached = pluginInstanceCache.get(pluginKey);
      if (
        cached &&
        cached.api === access.api &&
        cached.options === access.options
      ) {
        return cached as PluginInstanceAccess<THandle>;
      }
    }
    const meta =
      lifecycleByLineage.get(getPluginLineage(activeHandle))?.readMeta ??
      resolving.get(activeHandle)?.readMeta;
    const nodeType = entry.elementType ?? activeHandle.key;
    const updateSurface = meta?.updateMethods ?? access.do;
    const instance = makePluginInstance<THandle>(
      pluginKey,
      isHandleInstalled,
      access,
      makeLiveStore(
        activeHandle,
        access.options as Record<string, unknown>,
        true
      ),
      meta?.readProxy ?? { ...DEFAULT_PLUGIN_READS, ...access.api },
      makePluginSchemaObj(
        activeKit.schema.element(nodeType),
        nodeType,
        resolvePluginSchemaKey(
          activeHandle.spec as unknown as Record<string, unknown>,
          pluginKey
        )
      ),
      updateSurface,
      activeHandle.spec as unknown as Record<string, unknown>,
      meta?.slots,
      meta?.shortcuts ??
        mergeShortcutsMaps(
          activeHandle.spec.shortcuts as
            | Readonly<Record<string, unknown>>
            | undefined,
          asObject(entry.options.shortcuts),
          pluginKey
        ),
      (options) => bindUpdateSurface(updateSurface, options),
      meta?.on,
      meta?.contributions,
      meta?.formats
    );
    if (canCache) {
      pluginInstanceCache.set(pluginKey, instance);
    }
    return instance;
  };

  return {
    lifecycleErrorSink: host.lifecycleErrorSink,
    extensionFormats: (handle) =>
      lifecycleByLineage.get(getPluginLineage(handle))?.readMeta
        .extensionFormats ?? [],
    get transferFormats() {
      return transferFormats;
    },
    activateKitLifecyclePlugins: (kitToScan) => {
      const prevBatch = activeBatch;
      const batch: ActivationBatch = {
        deactivated: [],
        newCleanups: [],
        prevRecs: new Map(),
      };
      activeBatch = batch;
      try {
        const rows = [];
        for (const entry of kitToScan.pluginsOrdered) {
          const spec = entry.handle.spec as unknown as Record<string, unknown>;
          if (Array.isArray(spec.stateFields)) {
            const fields = host.getSession().stateFields;
            for (const field of spec.stateFields) {
              if (!fields.has(field)) fields.set(field, field.initial());
            }
          }
          if (
            isFunction(entry.options.__configure) ||
            Boolean(spec.shortcuts) ||
            Array.isArray(spec.dataTransferFormats) ||
            LIFECYCLE_FN_KEYS.some((k) => isFunction(spec[k])) ||
            isObj(spec.on) ||
            isObj(entry.options.on) ||
            Boolean(spec.decorate) ||
            Boolean(entry.options.decorate) ||
            Boolean(
              (spec.render as Record<string, unknown> | undefined)
                ?.contentAttributes
            ) ||
            Boolean(
              (entry.options.render as Record<string, unknown> | undefined)
                ?.contentAttributes
            ) ||
            (Array.isArray(spec.corrections) && spec.corrections.length > 0) ||
            (Array.isArray(spec.invariants) && spec.invariants.length > 0) ||
            getPluginExtendFns(entry.handle).length > 0
          ) {
            resolvePlugin(entry.key, entry.handle);
            const formats = lifecycleByLineage.get(
              getPluginLineage(entry.handle)
            )?.readMeta.formats;
            if (formats?.length) rows.push({ owner: entry, formats });
          }
        }
        transferFormats = compileTransferFormats(rows);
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
    deactivate: (handle) => {
      const lineage = getPluginLineage(handle);
      const record = lifecycleByLineage.get(lineage);
      if (!record) return;
      runCleanups(record.cleanups);
      lifecycleByLineage.delete(lineage);
      pluginInstanceCache.delete(handle.key);
      derivedDirty = true;
    },
    cleanupAll: () => {
      for (const rec of lifecycleByLineage.values()) runCleanups(rec.cleanups);
      lifecycleByLineage.clear();
      pluginInstanceCache.clear();
      cachedInstanceKit = null;
      runtimeContentAttributes.length = 0;
      runtimeDecorators.length = 0;
      runtimeShortcuts.clear();
      derivedDirty = true;
      rebuildDerived();
    },
    getBeforePublishHandlers: () => {
      rebuildDerived();
      return flatBeforePublish;
    },
    getAfterPublishHandlers: () => {
      rebuildDerived();
      return flatAfterPublish;
    },
    getCommitHandlers: () => {
      rebuildDerived();
      return flatCommitHandlers;
    },
    getChangeHandlers: (event) => {
      rebuildDerived();
      return changeHandlers[event];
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
    getRuntimeSlots: (key, handle) => {
      const rec = lifecycleByLineage.get(getPluginLineage(handle));
      if (rec) return rec.readMeta.slots;
      const overrideSlots = host.optionOverrides.get(key)?.slots;
      if (isObj(overrideSlots)) {
        return overrideSlots;
      }
      if (getPluginExtendFns(handle).length > 0) {
        return getPluginInstance(handle).slots as
          | Readonly<Record<string, unknown>>
          | undefined;
      }
      return undefined;
    },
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
        pluginInstanceCache.clear();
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
    bindUpdateSurface,
    resolvePlugin,
    resolvePluginForView,
    runWithCommandMiddleware,
    runWithReadMiddleware,
    runtimeContentAttributes,
    runtimeDecorators,
    runtimeShortcuts,
  };
}
