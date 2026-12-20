import { projectAuthoredDocument } from '../authored/projection';
import {
  type Editor,
  type EditorLensPort,
  SyncPolicyPort,
  AuthoredPolicyPort,
  withEditorReadOnlyGuard,
  type Transaction,
} from '../core';
import {
  EditorLensError as _EditorLensError,
  defineLens as _defineLens,
} from '../lens';
import { createCoreEditorView } from '../view/editor-view';
import { dispatchTransactionCommand } from './editor-commands';
import { getEditorRuntimeOwner as _getEditorRuntimeOwnerBase } from './editor-create';
import type { EditorViewOptions } from './editor-types';

const LENSED_EDITOR_VIEWS = new WeakSet<object>();

/** Returns the underlying runtime editor, throwing if called on a lensed view. */
export function getEditorRuntimeOwner(editor: Editor): Editor {
  if (LENSED_EDITOR_VIEWS.has(editor)) {
    throw new _EditorLensError(
      'Cannot access underlying runtime owner of a lensed EditorView',
      'LENS_OWNER_ESCAPE'
    );
  }
  return _getEditorRuntimeOwnerBase(editor);
}

const PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS = new Set([
  'accept',
  'acceptAll',
  'acceptGroup',
  'acceptSuggestion',
  'decide',
  'reject',
  'rejectAll',
  'rejectGroup',
  'rejectSuggestion',
  'setAuthor',
  'setMode',
]);

function normalizeEditorViewLens(rawLens: unknown):
  | (EditorLensPort & {
      readonly plugin?: import('../core').AnyPluginHandle;
    })
  | undefined {
  if (!rawLens || rawLens === 'allow-all' || typeof rawLens !== 'object') {
    return undefined;
  }
  const rec = rawLens as Record<string, unknown>;
  if (typeof rec.projectValue === 'function') {
    const readOnly = rec.readOnly === true;
    const customCheck =
      typeof rec.checkWrite === 'function'
        ? (rec.checkWrite as EditorLensPort['checkWrite'])
        : typeof rec.allowWrite === 'function'
          ? (rec.allowWrite as EditorLensPort['checkWrite'])
          : readOnly
            ? () => ({ allow: false as const, reason: 'Lens is read-only' })
            : () => ({ allow: true as const });
    return {
      checkWrite: customCheck,
      createLensError: (msg, code) => new _EditorLensError(msg, code),
      name: typeof rec.name === 'string' ? rec.name : 'custom-lens',
      plugin: rec.plugin as import('../core').AnyPluginHandle | undefined,
      projectValue: rec.projectValue as EditorLensPort['projectValue'],
      readOnly,
    };
  }
  const built = _defineLens(rawLens);
  return {
    ...built,
    createLensError: (msg, code) => new _EditorLensError(msg, code),
  };
}

/** Creates a scoped or lensed view wrapper over an existing editor instance. */
export function createEditorView(
  editor: Editor,
  options?: EditorViewOptions
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
} {
  const opts: EditorViewOptions = options ?? {};
  const rawProjection =
    (typeof opts.projection === 'string' ? opts.projection : undefined) ??
    (typeof opts.authored?.preview === 'string'
      ? opts.authored.preview
      : undefined);
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedLens = normalizeEditorViewLens(opts.lens);
  const scopedUserId =
    typeof opts.authorId === 'string'
      ? opts.authorId
      : opts.author &&
          typeof opts.author === 'object' &&
          typeof (opts.author as { id?: unknown }).id === 'string'
        ? (opts.author as { id: string }).id
        : typeof opts.author === 'string'
          ? opts.author
          : undefined;
  const view = createCoreEditorView(editor, {
    ...(scopedLens ? { lens: scopedLens } : {}),
    ...(projectionMode
      ? {
          projectAuthored: (doc, mode) =>
            projectAuthoredDocument(doc, { projection: mode }).document,
          projectionMode,
        }
      : {}),
    rawOptions: opts,
    ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
    ...(typeof opts.root === 'string' ? { root: opts.root } : {}),
    ...(scopedUserId !== undefined ? { userId: scopedUserId } : {}),
  }) as Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: EditorViewOptions;
  };
  if (scopedLens) {
    LENSED_EDITOR_VIEWS.add(view);
  }

  const strictProposeOnly = Boolean(
    opts.writePolicy === 'propose-only' ||
    opts.proposeOnly === true ||
    opts.authored?.proposeOnly === true ||
    opts.authored?.mode === 'propose-only'
  );
  const proposeOnly = Boolean(
    strictProposeOnly ||
    opts.authored?.intent === 'propose' ||
    (opts.authored?.intent as string | undefined) === 'suggest'
  );
  const scopedRootName =
    typeof opts.root === 'string' && opts.root !== 'main'
      ? opts.root
      : undefined;
  const needsPolicyWrapper = Boolean(
    proposeOnly ||
    strictProposeOnly ||
    scopedRootName !== undefined ||
    (typeof scopedUserId === 'string' &&
      scopedUserId.length > 0 &&
      scopedUserId !== editor.userId) ||
    editor.getPort(SyncPolicyPort)
  );
  if (!needsPolicyWrapper) {
    return view;
  }

  const runWithProposeMode = <T>(fn: () => T): T => {
    const syncPort = editor.getPort(SyncPolicyPort);
    const shouldPropose =
      proposeOnly ||
      (typeof scopedUserId === 'string' &&
        scopedUserId.length > 0 &&
        syncPort?.getActorAccess?.(scopedUserId) === 'suggest');
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode?: () => 'editing' | 'suggesting';
          readonly setAuthor?: (authorId?: string) => void;
          readonly setMode?: (mode: 'editing' | 'suggesting') => void;
          readonly withAuthor?: <R>(authorId: string, run: () => R) => R;
          readonly withViewAuthored?: <R>(
            viewState: { readonly intent?: 'edit' | 'propose' },
            run: () => R
          ) => R;
        }
      | undefined;
    const runWithScopedAuthor = <R>(run: () => R): R => {
      if (
        typeof scopedUserId === 'string' &&
        scopedUserId.length > 0 &&
        authoredPort
      ) {
        if (typeof authoredPort.withAuthor === 'function') {
          return authoredPort.withAuthor(scopedUserId, run);
        }
        if (typeof authoredPort.setAuthor === 'function') {
          authoredPort.setAuthor(scopedUserId);
          try {
            return run();
          } finally {
            authoredPort.setAuthor(undefined);
          }
        }
      }
      return run();
    };
    if (!shouldPropose) {
      return scopedUserId !== editor.userId ? runWithScopedAuthor(fn) : fn();
    }
    const withViewAuthored = authoredPort?.withViewAuthored;
    if (authoredPort && typeof withViewAuthored === 'function') {
      return runWithScopedAuthor(
        () =>
          withViewAuthored.call(authoredPort, { intent: 'propose' }, fn) as T
      );
    }
    if (authoredPort && typeof authoredPort.setMode === 'function') {
      const prevMode = authoredPort.getMode?.() ?? 'editing';
      if (prevMode !== 'suggesting') authoredPort.setMode('suggesting');
      try {
        return runWithScopedAuthor(fn);
      } finally {
        if (prevMode !== 'suggesting') authoredPort.setMode(prevMode);
      }
    }
    return withEditorReadOnlyGuard(editor, fn);
  };

  const wrapScopedTxPlugins = (rawTx: Transaction): Transaction => {
    if (!scopedRootName) return rawTx;
    const pluginCache = new Map<string, Record<string, unknown>>();
    const resolveScopedPluginBag = (
      key: string,
      handleArg?: unknown
    ): Record<string, unknown> | undefined => {
      const cached = pluginCache.get(key);
      if (cached) return cached;
      const entry = editor.kit?.pluginsByKey?.get(key);
      if (!entry) return undefined;
      const rawHandle = entry.handle;
      const spec = rawHandle?.spec as unknown as
        | Readonly<Record<string, unknown>>
        | undefined;
      if (typeof spec?.update !== 'function') return undefined;
      const baseBag = (
        handleArg !== undefined
          ? (
              rawTx as unknown as {
                readonly plugin: (h: unknown) => Record<string, unknown>;
              }
            ).plugin(handleArg)
          : Reflect.get(rawTx, key, rawTx)
      ) as Record<string, unknown> | undefined;
      const inst = view.plugin(rawHandle);
      const specNode = spec.node as { readonly type?: unknown } | undefined;
      const nodeType =
        (typeof specNode?.type === 'string' ? specNode.type : undefined) ??
        inst.schema?.type ??
        rawHandle.key;
      const updateMethods =
        (
          spec.update as (
            ctx: Record<string, unknown>
          ) => Record<string, unknown>
        )({
          editor,
          options: inst.options,
          schema: { type: nodeType ?? '' },
          store: inst.store,
          tx: scopedTxProxy,
        }) ?? {};
      const merged: Record<string, unknown> = {
        ...baseBag,
        ...updateMethods,
      };
      pluginCache.set(key, merged);
      return merged;
    };

    const scopedViewObj = {
      ...(rawTx.view as Record<string, unknown> | undefined),
      root: () => scopedRootName,
    };

    const scopedTxProxy: Transaction = new Proxy(rawTx, {
      get(target, prop, receiver) {
        if (prop === 'view') return scopedViewObj;
        if (prop === 'command') {
          return (cmd: unknown, input?: unknown) =>
            dispatchTransactionCommand(view, scopedTxProxy, cmd, input);
        }
        if (prop === 'plugin') {
          return (handle: unknown) => {
            const key =
              typeof handle === 'string'
                ? handle
                : handle && typeof handle === 'object'
                  ? typeof (handle as { readonly key?: unknown }).key ===
                    'string'
                    ? (handle as { readonly key: string }).key
                    : typeof (
                          handle as {
                            readonly handle?: { readonly key?: unknown };
                          }
                        ).handle?.key === 'string'
                      ? (
                          handle as {
                            readonly handle: { readonly key: string };
                          }
                        ).handle.key
                      : ''
                  : '';
            if (key) {
              const scoped = resolveScopedPluginBag(key, handle);
              if (scoped) return scoped;
            }
            return (
              target as unknown as {
                readonly plugin: (h: unknown) => unknown;
              }
            ).plugin(handle);
          };
        }
        if (typeof prop === 'string' && editor.kit?.pluginsByKey?.has(prop)) {
          const scoped = resolveScopedPluginBag(prop);
          if (scoped) return scoped;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return scopedTxProxy;
  };

  const wrapTxCallback = <T>(
    fn: (tx: Transaction) => T
  ): ((tx: Transaction) => T) =>
    scopedRootName ? (rawTx) => fn(wrapScopedTxPlugins(rawTx)) : fn;

  const wrapPolicyObject = <T extends object>(
    target: T,
    optsGuard?: {
      readonly isAuthoredPlugin?: boolean;
      readonly recursive?: boolean;
      readonly wrapTxCallbacks?: boolean;
    }
  ): T =>
    new Proxy(target, {
      apply(fn, thisArg, args) {
        const nextArgs =
          optsGuard?.wrapTxCallbacks && scopedRootName
            ? args.map((arg) =>
                typeof arg === 'function'
                  ? wrapTxCallback(arg as (tx: Transaction) => unknown)
                  : arg
              )
            : args;
        return runWithProposeMode(() =>
          Reflect.apply(fn as (...a: unknown[]) => unknown, thisArg, nextArgs)
        );
      },
      get(obj, prop, receiver) {
        const val = Reflect.get(obj, prop, receiver);
        if (typeof val === 'function') {
          return (...args: unknown[]) => {
            if (
              strictProposeOnly &&
              optsGuard?.isAuthoredPlugin &&
              typeof prop === 'string' &&
              PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS.has(prop)
            ) {
              return false;
            }
            const nextArgs =
              optsGuard?.wrapTxCallbacks && scopedRootName && prop === 'result'
                ? args.map((arg) =>
                    typeof arg === 'function'
                      ? wrapTxCallback(arg as (tx: Transaction) => unknown)
                      : arg
                  )
                : args;
            return runWithProposeMode(() =>
              (val as (...a: unknown[]) => unknown).apply(obj, nextArgs)
            );
          };
        }
        if (
          optsGuard?.recursive &&
          val &&
          typeof val === 'object' &&
          !Array.isArray(val)
        ) {
          return wrapPolicyObject(val as object, {
            isAuthoredPlugin:
              optsGuard.isAuthoredPlugin ||
              prop === 'authored' ||
              prop === 'suggestion',
            recursive: true,
          });
        }
        return val;
      },
    });

  const mutableView = view as unknown as Record<string, unknown>;
  const baseTx = view.tx;
  const baseApplySteps = view.applySteps;
  const baseUpdate = view.update;
  const baseApi = view.api;
  const basePlugin = view.plugin;
  const baseResolvePlugin = view._resolvePlugin;
  const baseRoot = view.root;
  const baseGetPort = view.getPort;

  const wrappedTx: Editor['tx'] = (fn, meta) =>
    runWithProposeMode(() =>
      baseTx((rawTx) => {
        if (proposeOnly) {
          (
            rawTx as unknown as {
              readonly authored?: {
                readonly propose?: (opts?: unknown) => unknown;
              };
            }
          ).authored?.propose?.();
        }
        fn(wrapScopedTxPlugins(rawTx));
      }, meta)
    );
  const wrappedApplySteps: Editor['applySteps'] = (steps, meta) =>
    runWithProposeMode(() => baseApplySteps(steps, meta));
  mutableView.tx = wrappedTx;
  mutableView.applySteps = wrappedApplySteps;
  mutableView.update = wrapPolicyObject(baseUpdate as unknown as object, {
    recursive: true,
    wrapTxCallbacks: true,
  });
  mutableView.api = wrapPolicyObject(baseApi as unknown as object, {
    recursive: true,
  });
  mutableView.root = (name?: string) => {
    const scope = baseRoot(name);
    const wrappedRootTx: ReturnType<Editor['root']>['tx'] = (fn, meta) =>
      runWithProposeMode(() => scope.tx(fn, meta));
    return {
      ...scope,
      tx: wrappedRootTx,
    };
  };
  mutableView.plugin = ((handle: any) => {
    const inst = basePlugin(handle);
    if (!inst.installed) return inst;
    const resolvedKey =
      typeof handle === 'string'
        ? handle
        : typeof handle?.key === 'string'
          ? handle.key
          : typeof handle?.handle?.key === 'string'
            ? handle.handle.key
            : undefined;
    const isAuthoredPlugin =
      resolvedKey === 'authored' || resolvedKey === 'suggestion';
    return {
      ...inst,
      api:
        inst.api && typeof inst.api === 'object'
          ? wrapPolicyObject(inst.api as object, { isAuthoredPlugin })
          : inst.api,
      commands:
        inst.commands && typeof inst.commands === 'object'
          ? wrapPolicyObject(inst.commands as object, { isAuthoredPlugin })
          : inst.commands,
      do:
        inst.do && typeof inst.do === 'object'
          ? wrapPolicyObject(inst.do as object, { isAuthoredPlugin })
          : inst.do,
      update:
        inst.update &&
        (typeof inst.update === 'object' || typeof inst.update === 'function')
          ? wrapPolicyObject(inst.update as unknown as object, {
              isAuthoredPlugin,
            })
          : inst.update,
    };
  }) as Editor['plugin'];
  mutableView._resolvePlugin = ((key, handle) => {
    const access = baseResolvePlugin(key, handle);
    const isAuthoredPlugin = key === 'authored' || key === 'suggestion';
    return {
      ...access,
      api:
        access.api && typeof access.api === 'object'
          ? wrapPolicyObject(access.api as object, { isAuthoredPlugin })
          : access.api,
      do:
        access.do && typeof access.do === 'object'
          ? wrapPolicyObject(access.do as object, { isAuthoredPlugin })
          : access.do,
    };
  }) as Editor['_resolvePlugin'];
  if (strictProposeOnly) {
    mutableView.getPort = ((token: any) => {
      const port = baseGetPort(token);
      if (
        port &&
        typeof port === 'object' &&
        token === (AuthoredPolicyPort as unknown)
      ) {
        return wrapPolicyObject(port, { isAuthoredPlugin: true });
      }
      return port;
    }) as Editor['getPort'];
  }

  return view;
}
