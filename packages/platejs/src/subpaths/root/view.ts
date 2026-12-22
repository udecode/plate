import { projectAuthoredDocument } from '../../authored/projection';
import {
  type Editor,
  type EditorLensPort,
  SyncPolicyPort,
  AuthoredPolicyPort,
  withEditorReadOnlyGuard,
  type Transaction,
} from '../../core';
import { dispatchTransactionCommand } from '../../core/editor-commands';
import { getEditorRuntimeOwner as _getEditorRuntimeOwnerBase } from '../../core/editor-create';
import { asObject, asString, isObj } from '../../core/plugin-utils';
import type { EditorViewOptions } from '../../core/public-types';
import { createCoreEditorView, rootEditor } from '../../core/scope';
import { attachTxScope, getTxScope } from '../../core/scope-coords';
import { wrapProjectedTransaction } from '../../core/scope-projection';
import {
  EditorLensError as _EditorLensError,
  defineLens as _defineLens,
} from '../../lens';

function pluginKey(handle: unknown) {
  const ref = asObject(handle);
  return (
    asString(handle) ??
    asString(ref?.key) ??
    asString(asObject(ref?.handle)?.key)
  );
}

const LENSED_EDITOR_VIEWS = new WeakSet<object>();

/** Returns the underlying runtime editor, throwing if called on a lensed view. */
export function getEditorRuntimeOwner(editor: Editor): Editor {
  if (LENSED_EDITOR_VIEWS.has(editor)) {
    throw new _EditorLensError(
      'Cannot access underlying runtime owner of a lensed EditorView',
      'LENS_OWNER_ESCAPE'
    );
  }
  return _getEditorRuntimeOwnerBase(rootEditor(editor));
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
      readonly plugin?: import('../../core').AnyPluginHandle;
    })
  | undefined {
  if (!isObj(rawLens)) return undefined;
  const rec = rawLens;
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
      ...(typeof rec.blockParent === 'function'
        ? { blockParent: rec.blockParent as EditorLensPort['blockParent'] }
        : {}),
      checkWrite: customCheck,
      createLensError: (msg, code) => new _EditorLensError(msg, code),
      name: typeof rec.name === 'string' ? rec.name : 'custom-lens',
      plugin: rec.plugin as import('../../core').AnyPluginHandle | undefined,
      ...(typeof rec.prepareInsert === 'function'
        ? {
            prepareInsert: rec.prepareInsert as EditorLensPort['prepareInsert'],
          }
        : {}),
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
  const rawProjection = asString(opts.projection) ?? opts.authored?.preview;
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedLens = normalizeEditorViewLens(opts.lens);
  const scopedUserId =
    asString(opts.authorId) ??
    asString(asObject(opts.author)?.id) ??
    asString(opts.author);
  const view = createCoreEditorView(editor, {
    ...(scopedLens ? { lens: scopedLens } : {}),
    ...(projectionMode
      ? {
          projectAuthored: (doc, mode) =>
            projectAuthoredDocument(doc, { projection: mode }).document,
          projectionMode,
        }
      : {}),
    ...(scopedLens || projectionMode
      ? { projectTransaction: wrapProjectedTransaction }
      : {}),
    rawOptions: opts,
    ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
    ...(typeof opts.root === 'string' ? { root: opts.root } : {}),
    ...(scopedUserId !== undefined ? { userId: scopedUserId } : {}),
  });
  if (scopedLens) {
    LENSED_EDITOR_VIEWS.add(view);
  }

  const strictProposeOnly =
    opts.writePolicy === 'propose-only' ||
    opts.proposeOnly === true ||
    opts.authored?.proposeOnly === true ||
    opts.authored?.mode === 'propose-only';
  const proposeOnly =
    strictProposeOnly ||
    opts.authored?.intent === 'propose' ||
    opts.authored?.intent === 'suggest';
  const scopedRootName = opts.root !== 'main' ? asString(opts.root) : undefined;
  if (
    !proposeOnly &&
    scopedRootName === undefined &&
    (!scopedUserId || scopedUserId === editor.userId) &&
    !editor.getPort(SyncPolicyPort)
  ) {
    return view;
  }

  const runWithProposeMode = <T>(fn: () => T): T => {
    const syncPort = editor.getPort(SyncPolicyPort);
    const shouldPropose =
      proposeOnly ||
      (scopedUserId && syncPort?.getActorAccess?.(scopedUserId) === 'suggest');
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
      if (scopedUserId && authoredPort) {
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
      handleArg?: Parameters<Transaction['plugin']>[0]
    ): Record<string, unknown> | undefined => {
      const cached = pluginCache.get(key);
      if (cached) return cached;
      const entry = editor.kit?.pluginsByKey?.get(key);
      if (!entry) return undefined;
      const { handle } = entry;
      const spec = asObject(handle.spec);
      if (typeof spec?.update !== 'function') return undefined;
      const baseBag =
        handleArg !== undefined
          ? rawTx.plugin(handleArg)
          : Reflect.get(rawTx, key);
      const inst = view.plugin(handle);
      const nodeType =
        asString(asObject(spec.node)?.type) ?? inst.schema?.type ?? handle.key;
      const updateMethods = spec.update({
        editor,
        options: inst.options,
        schema: { type: nodeType ?? '' },
        store: inst.store,
        tx: scopedTxProxy,
      });
      const merged = { ...baseBag, ...updateMethods };
      pluginCache.set(key, merged);
      return merged;
    };

    const scopedViewObj = {
      ...rawTx.view,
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
          return (handle: Parameters<Transaction['plugin']>[0]) => {
            const key = pluginKey(handle);
            if (key) {
              const scoped = resolveScopedPluginBag(key, handle);
              if (scoped) return scoped;
            }
            return target.plugin(handle);
          };
        }
        if (typeof prop === 'string' && editor.kit?.pluginsByKey?.has(prop)) {
          const scoped = resolveScopedPluginBag(prop);
          if (scoped) return scoped;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const inheritedScope = getTxScope(rawTx);
    if (inheritedScope) attachTxScope(scopedTxProxy, inheritedScope);
    return scopedTxProxy;
  };

  const scopedArgs = (args: unknown[]) =>
    scopedRootName
      ? args.map((arg) =>
          typeof arg === 'function'
            ? (tx: Transaction) => arg(wrapScopedTxPlugins(tx))
            : arg
        )
      : args;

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
        const nextArgs = optsGuard?.wrapTxCallbacks ? scopedArgs(args) : args;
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
              optsGuard?.wrapTxCallbacks && prop === 'result'
                ? scopedArgs(args)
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

  const mutableView: { -readonly [K in keyof Editor]: Editor[K] } = view;
  const {
    tx: baseTx,
    applySteps,
    update,
    api,
    plugin,
    _resolvePlugin,
    root,
    getPort,
  } = view;

  mutableView.tx = (fn, meta) =>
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
  mutableView.applySteps = (steps, meta) =>
    runWithProposeMode(() => applySteps(steps, meta));
  mutableView.update = wrapPolicyObject(update, {
    recursive: true,
    wrapTxCallbacks: true,
  });
  mutableView.api = wrapPolicyObject(api, {
    recursive: true,
  });
  mutableView.root = (name?: string) => {
    const scope = root(name);
    const wrappedRootTx: ReturnType<Editor['root']>['tx'] = (fn, meta) =>
      runWithProposeMode(() => scope.tx(fn, meta));
    return {
      ...scope,
      tx: wrappedRootTx,
    };
  };
  const guard = <T>(key: string | undefined, value: T, callable = false): T =>
    (value && typeof value === 'object') ||
    (callable && typeof value === 'function')
      ? wrapPolicyObject(value, {
          isAuthoredPlugin: key === 'authored' || key === 'suggestion',
        })
      : value;
  mutableView.plugin = ((handle: any) => {
    const inst = plugin(handle);
    if (!inst.installed) return inst;
    const key = pluginKey(handle);
    return {
      ...inst,
      api: guard(key, inst.api),
      commands: guard(key, inst.commands),
      do: guard(key, inst.do),
      update: guard(key, inst.update, true),
    };
  }) as Editor['plugin'];
  mutableView._resolvePlugin = (key, handle) => {
    const access = _resolvePlugin(key, handle);
    return {
      ...access,
      api: guard(key, access.api),
      do: guard(key, access.do),
    };
  };
  if (strictProposeOnly) {
    mutableView.getPort = ((token: any) => {
      const port = getPort(token);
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
