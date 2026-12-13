import type {
  AnyEditor as Editor,
  EditorCommandPlace,
  NodeTarget,
} from '../interfaces/editor';
import type { Span } from '../interfaces/location';
import { NodeApi } from '../interfaces/node';
import { PointApi } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import {
  callAtElementIds,
  placeElementIdIn,
  runInEditorCommandFrame,
  runSelectionOnlyInEditorUpdate,
} from './command-frame';
import {
  assertRootPlaced,
  getBaseCallRoot,
  getCurrentSelection,
  getCurrentSelectionRoot,
  withEditorUpdateRootScope,
} from './draft-selection';
import {
  getEditorRuntimeOwner,
  getRuntimeUpdateView as getUpdateView,
} from './editor-runtime';
import {
  getTransactionSnapshot,
  getTransactionSpecContext,
  isInCommandFrame,
} from './owner-store';
import { MAIN_ROOT_KEY } from './public-root';
import { EditorRefusalError } from './refusal';
import { hasLazyReadGroups } from './state-read-groups';
import { elementIdOf, getNodeTargetRoot } from './state-target-routing';
import { getTxMethodLocate, isTxOnlyMethod } from './tx-only';
import { hasLazyUpdateGroups } from './tx-plugin-groups';
import { lookupElementId } from './unique-directory';
import { currentPlacement, withViewPlacement } from './view-carets';
import { buildPluginRootTransaction } from './view-mount';
import {
  getProposeOnlyCapability,
  isProposeOnlyPresentation,
  refuseWritePolicy,
} from './view-presentation';
import { countCoreWork } from './work';

const placingPresentation = (editor: Editor) => {
  const placement = currentPlacement(editor);

  return placement === 'base' || placement === null ? undefined : placement;
};

export const getRootTransaction = (
  editor: Editor,
  root: string,
  presentation = placingPresentation(editor)
) => {
  const context = getTransactionSpecContext(editor);
  if (!context) {
    throw new Error('A plugin root transaction requires an active draft.');
  }
  context.pluginRootTransactions ??= new Map();
  let cache = context.pluginRootTransactions.get(presentation);
  if (!cache) {
    cache = new Map();
    context.pluginRootTransactions.set(presentation, cache);
  }
  const cached = cache.get(root);
  if (cached) return cached;
  const tx = buildPluginRootTransaction(editor, root, presentation);
  cache.set(root, tx);
  return tx;
};

const callMember = (
  tx: object,
  group: string,
  path: readonly PropertyKey[],
  args: unknown[]
) => {
  const { owner, value: member } = resolvePluginMethod(tx, [group, ...path]);
  if (typeof member !== 'function') {
    throw new Error('Missing plugin update method.');
  }
  const authored = Reflect.get(member, PLUGIN_UPDATE_METHOD);
  return Reflect.apply(
    typeof authored === 'function' ? authored : member,
    owner,
    args
  );
};

/** @internal */
export const dispatchOneShot = (
  caller: Editor,
  transaction: object & { view: { root: () => string | undefined } },
  group: string,
  key: string,
  args: readonly unknown[]
): unknown =>
  callAtElementIds(caller, args, (placed, framed) => {
    const owner = getEditorRuntimeOwner(caller);
    const target = framed
      ? caller === owner
        ? getUpdateView(owner)
        : getRootTransaction(owner, transaction.view.root() ?? MAIN_ROOT_KEY)
      : transaction;
    const methods = Reflect.get(target, group) as Record<
      string,
      (...args: readonly unknown[]) => unknown
    >;

    return Reflect.apply(getDefined(methods[key]), methods, placed);
  });

export const dispatchPluginUpdate = (
  caller: Editor,
  transaction: object & { view: { root: () => string | undefined } },
  group: string,
  path: readonly PropertyKey[],
  method: (...args: unknown[]) => unknown,
  thisArg: unknown,
  args: unknown[],
  transactionOnly = false
): unknown => {
  countCoreWork('pluginDispatches');
  const editor = getEditorRuntimeOwner(caller);
  const context = getTransactionSpecContext(editor);
  if (!context) throw new Error('A plugin update requires an active draft.');
  const name = [group, ...path.map(String)].join('.');
  const locate = getTxMethodLocate(method);
  const ownRoot = transaction.view.root() ?? MAIN_ROOT_KEY;
  const isView = caller !== editor;
  const run = () => Reflect.apply(method, thisArg, args);
  if (transactionOnly || isTxOnlyMethod(method) || locate === 'stored') {
    return run();
  }
  if (locate === 'selection') {
    return runSelectionOnlyInEditorUpdate(
      editor,
      `Plugin method "${name}" declares txSelection`,
      run
    );
  }
  const callback = args.some((arg) => typeof arg === 'function');
  if (locate === undefined && args.some((arg) => arg !== undefined)) {
    throw new Error(
      `Plugin method "${name}" takes arguments, so it must declare txLocate.`
    );
  }

  let decidedRoot = ownRoot;
  let located: readonly unknown[] | null = args;
  const inheritedRoot = context.pluginRoot;
  const locateCall = (framePlace?: EditorCommandPlace) => {
    let targetRoot: string | undefined;
    if (typeof locate === 'function') {
      located = locate(args, {
        location: ((at: NodeSelection | NodeTarget | Span) => {
          const id = elementIdOf(at);
          const holder =
            id === undefined
              ? undefined
              : framePlace
                ? placeElementIdIn(framePlace, id)
                : lookupElementId(editor, id);
          if (holder === null) return null;
          const keyRoot = holder ? holder.root : getNodeTargetRoot(editor, at);
          const resolvesNowhere =
            !framePlace &&
            keyRoot === undefined &&
            (typeof at === 'string' || NodeApi.isDescendant(at));
          if (resolvesNowhere) return null;
          const root =
            keyRoot ??
            (SelectionApi.isNode(at) || RangeApi.isRange(at)
              ? SelectionApi.root(at)
              : PointApi.isPoint(at)
                ? at.root
                : undefined) ??
            ownRoot;
          const confined = getProposeOnlyCapability(
            placingPresentation(editor)
          );
          if (
            confined &&
            confined.root !== MAIN_ROOT_KEY &&
            root !== confined.root
          ) {
            refuseWritePolicy(`cross-root plugin method "${name}"`);
          }
          if (!callback) {
            if (targetRoot !== undefined && targetRoot !== root) {
              throw new Error(`Plugin method "${name}" targets two roots.`);
            }
            targetRoot = root;
          }
          if (holder) return holder.key;
          return framePlace
            ? withEditorUpdateRootScope(editor, root, () =>
                framePlace.location(at)
              )
            : at;
        }) as EditorCommandPlace['location'],
      });
    }
    decidedRoot = callback
      ? ownRoot
      : (targetRoot ??
        inheritedRoot ??
        (isView ? ownRoot : getBaseCallRoot(editor)));
    const confined = getProposeOnlyCapability(placingPresentation(editor));
    if (
      confined &&
      confined.root !== MAIN_ROOT_KEY &&
      decidedRoot !== confined.root
    ) {
      refuseWritePolicy(`cross-root plugin method "${name}"`);
    }
  };
  const invoke = (framed: boolean) => {
    if (located === null) return undefined;
    const active = getTransactionSpecContext(editor);
    if (!active) throw new Error('A plugin update requires an active draft.');
    const previous = active.pluginRoot;
    active.pluginRoot = callback ? inheritedRoot : decidedRoot;
    try {
      if (callback) {
        return framed
          ? callMember(
              isProposeOnlyPresentation(placingPresentation(editor))
                ? getRootTransaction(editor, ownRoot)
                : getUpdateView(editor),
              group,
              path,
              [...located]
            )
          : Reflect.apply(method, thisArg, located);
      }
      const base =
        !isView &&
        decidedRoot === MAIN_ROOT_KEY &&
        (!getCurrentSelection(editor) ||
          getCurrentSelectionRoot(editor) === MAIN_ROOT_KEY);
      if (!framed && (isView ? decidedRoot === ownRoot : base)) {
        return Reflect.apply(method, thisArg, located);
      }
      return callMember(getRootTransaction(editor, decidedRoot), group, path, [
        ...located,
      ]);
    } catch (error) {
      const snapshot = getTransactionSnapshot(editor);

      if (snapshot && !callback && !(error instanceof EditorRefusalError)) {
        assertRootPlaced(editor, snapshot, decidedRoot);
      }
      throw error;
    } finally {
      active.pluginRoot = previous;
    }
  };
  const locatesElementId = () => {
    let named = false;

    if (typeof locate === 'function') {
      locate(args, {
        location: ((at: unknown) => {
          named ||= elementIdOf(at) !== undefined;
          return at;
        }) as EditorCommandPlace['location'],
      });
    }
    return named;
  };
  const opensFrame =
    !isInCommandFrame(editor) && (!isView || locatesElementId());

  if (opensFrame) {
    let result: unknown;
    const framed = withViewPlacement(caller, () =>
      withEditorUpdateRootScope(editor, ownRoot, () =>
        runInEditorCommandFrame(
          editor,
          (place) => {
            locateCall(place);
            return () => {
              result = invoke(true);
              return located !== null;
            };
          },
          { targetRoot: () => decidedRoot }
        )
      )
    );
    if (framed !== null) return result;
  }
  locateCall();
  return invoke(false);
};

/**
 * The transaction guard answers this with whether a plugin member came from
 * the plugin's update group. Members the guard never built, such as core
 * update groups, answer nothing.
 *
 * @internal
 */
export const PLUGIN_UPDATE_ORIGIN = Symbol('plugin update origin');

export type PluginMethodPath = Readonly<{
  /** The last value reached before a `call` or `apply` adapter. */
  authoredMethod: unknown;
  owner: unknown;
  txOnly: boolean;
  value: unknown;
}>;

const MISSING: PluginMethodPath = Object.freeze({
  authoredMethod: undefined,
  owner: undefined,
  txOnly: false,
  value: undefined,
});

/**
 * `call` and `apply` on a function become adapters that keep the method's
 * receiver.
 *
 * @internal
 */
export const resolvePluginMethod = (
  source: unknown,
  path: readonly PropertyKey[]
): PluginMethodPath => {
  let owner: unknown = source;
  let value: unknown = source;
  let authoredMethod: unknown = source;
  let adapted = false;
  let txOnly = isTxOnlyMethod(source);

  for (const key of path) {
    const receiver = owner;

    owner = value;
    if (
      (typeof value !== 'object' || value === null) &&
      typeof value !== 'function'
    ) {
      return MISSING;
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const lazyGroup =
      descriptor?.get !== undefined &&
      (hasLazyUpdateGroups(value) || hasLazyReadGroups(value));

    if (!descriptor || !('value' in descriptor || lazyGroup)) {
      if (typeof value === 'function' && (key === 'call' || key === 'apply')) {
        const target = value;

        owner = (...args: unknown[]) => Reflect.apply(target, receiver, args);
        value = Function.prototype[key];
        adapted = true;
        continue;
      }

      return MISSING;
    }

    value = lazyGroup ? descriptor.get?.() : descriptor.value;
    if (!adapted) authoredMethod = value;
    if (isTxOnlyMethod(value)) txOnly = true;
  }

  return { authoredMethod, owner, txOnly, value };
};

const callPluginUpdateMethod = (
  label: string,
  method: PluginMethodPath,
  args: readonly unknown[]
): unknown => {
  const { authoredMethod, owner, txOnly, value } = method;

  if (typeof value !== 'function') {
    throw new TypeError(`${label} is not callable.`);
  }
  if (txOnly) {
    throw new Error(`${label} is transaction-only.`);
  }
  if (
    typeof authoredMethod === 'function' &&
    Reflect.get(authoredMethod, PLUGIN_UPDATE_ORIGIN) === false
  ) {
    throw new Error(`${label} is read-only.`);
  }

  return Reflect.apply(value, owner, args);
};

export type PluginUpdatePathProxyOptions = Readonly<{
  cache?: Map<string, unknown>;
  formatLabel: (ownerName: string, path: readonly PropertyKey[]) => string;
  invoke: (
    run: (transaction: Record<PropertyKey, unknown>) => unknown
  ) => unknown;
  resolveOwner: () => string;
}>;

export const createPluginUpdatePathProxy = (
  options: PluginUpdatePathProxyOptions,
  path: readonly PropertyKey[] = []
): unknown => {
  const { cache, formatLabel, invoke, resolveOwner } = options;
  const cacheKey = cache ? JSON.stringify(path.map(String)) : undefined;

  if (cache && cacheKey !== undefined) {
    const existing = cache.get(cacheKey);

    if (existing) {
      return existing;
    }
  }

  const proxy = new Proxy(
    (...args: unknown[]) => {
      const ownerName = resolveOwner();
      const label = formatLabel(ownerName, path);

      return invoke((tx) =>
        callPluginUpdateMethod(
          label,
          resolvePluginMethod(tx[ownerName], path),
          args
        )
      );
    },
    {
      get(target, key) {
        if (key === 'toString' || key === 'valueOf') {
          return Reflect.get(target, key);
        }
        if (typeof key !== 'string' || key === 'then' || key === 'toJSON') {
          return undefined;
        }

        return createPluginUpdatePathProxy(options, [...path, key]);
      },
    }
  );

  if (cache && cacheKey !== undefined) {
    cache.set(cacheKey, proxy);
  }

  return proxy;
};

export type PluginUpdatePortalProxyOptions = Readonly<{
  editor: object;
  formatLabel?: (ownerName: string, path: readonly PropertyKey[]) => string;
  resolveOwner: () => string;
}>;

const defaultFormatPortalLabel = (
  ownerName: string,
  path: readonly PropertyKey[]
) =>
  `Editor plugin "${ownerName}" update method "${path.map(String).join('.')}"`;

/** @internal */
export const createPluginUpdateProxy = (
  options: PluginUpdatePortalProxyOptions
): unknown => {
  const {
    editor,
    formatLabel = defaultFormatPortalLabel,
    resolveOwner,
  } = options;

  const createScoped = (policy?: unknown): unknown => {
    const pathOptions: PluginUpdatePathProxyOptions = {
      formatLabel,
      invoke: (run) => {
        const update = Reflect.get(editor, 'update');

        if (typeof update !== 'function') {
          throw new TypeError('Editor update API is not callable.');
        }

        return Reflect.apply(
          update,
          editor,
          policy === undefined ? [run] : [policy, run]
        );
      },
      resolveOwner,
    };

    const proxyTarget =
      policy === undefined
        ? (nextPolicy: unknown) => createScoped(nextPolicy)
        : {};

    return new Proxy(proxyTarget, {
      get(target, key) {
        if (key === 'toString' || key === 'valueOf') {
          return Reflect.get(target, key);
        }
        if (typeof key !== 'string' || key === 'then' || key === 'toJSON') {
          return undefined;
        }

        return createPluginUpdatePathProxy(pathOptions, [key]);
      },
    });
  };

  return createScoped();
};

export const PLUGIN_UPDATE_METHOD = Symbol('plugin update method');
