import type {
  AnyEditor as Editor,
  EditorUpdateContext,
  EditorUpdateTransaction,
  PluginReference,
  Value,
} from '../interfaces/editor';
import {
  assertSynchronousTransactionAuthorResult,
  getTransactionSnapshot,
  isInTransaction,
  peekOwnerStore,
  type TransactionDraft,
  type TransactionSnapshot,
  type TransactionToken,
} from './owner-store';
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
import { buildEditorViewReadGroup } from './state-read-groups';
import { getUpdateContext } from './transaction-handle';
import { copyTxMethodMarkers, isTxOnlyMethod } from './tx-only';
import { withViewUpdateContext } from './view-commit';
import { setStatePresentation } from './view-presentation';
import type { ViewScope } from './view-scope';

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

export const assertActiveTransaction = (
  editor: Editor,
  token: TransactionToken
) => {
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

export const LAZY_UPDATE_GROUP_VIEWS = new WeakSet<object>();

/** @internal */
export const hasLazyUpdateGroups = (view: object) =>
  LAZY_UPDATE_GROUP_VIEWS.has(view);

const defineLazyUpdateGroup = (
  record: Record<string, unknown>,
  name: string,
  build: (read: unknown) => unknown
) => {
  const read = record[name];
  let group: unknown;
  let state: 'building' | 'built' | 'unbuilt' = 'unbuilt';

  Object.defineProperty(record, name, {
    enumerable: true,
    get: () => {
      if (state === 'built') return group;
      if (state === 'building') return read;
      state = 'building';
      try {
        group = build(read);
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

/**
 * Attach plugin read/update groups, plugin selector, presentation, and active
 * binding metadata to a core transaction surface (owner, view, or lens).
 */
export const attachTransactionPluginGroups = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  owner: Editor<V, TPlugins>,
  scope: ViewScope | undefined,
  specContext: TransactionDraft,
  coreTx: object
): EditorUpdateTransaction<V, TPlugins> => {
  const { token } = specContext.snapshot;
  const assertActive = () => {
    assertActiveTransaction(owner, token);
  };
  const registry = getPluginRegistry(editor as Editor);
  const record = (
    Object.isFrozen(coreTx)
      ? Object.defineProperties({}, Object.getOwnPropertyDescriptors(coreTx))
      : coreTx
  ) as Record<PropertyKey, unknown>;

  if (scope) {
    setStatePresentation(record, scope.presentation);
    if (
      !registry.stateGroups.has('plugin') &&
      !registry.txGroups.has('plugin')
    ) {
      delete record.plugin;
    }
  }

  const txState = record as unknown as EditorUpdateTransaction<V, TPlugins>;
  let cachedContext: EditorUpdateContext<Editor> | undefined;
  const resolveContext = () =>
    (cachedContext ??= scope
      ? withViewUpdateContext(
          owner as Editor,
          getUpdateContext(owner as Editor),
          scope,
          () => editor as Editor
        )
      : getUpdateContext(owner as Editor));

  const buildScopedReadGroup = (name: string) => {
    const registration = registry.stateGroups.get(name);

    if (!registration) return undefined;
    if (!scope) return record[name];

    return buildEditorViewReadGroup(
      record,
      editor as Editor,
      scope.presentation,
      name,
      registration.factory
    );
  };

  for (const [name] of registry.stateGroups) {
    if (registry.txGroups.has(name)) continue;

    if (scope) {
      const buildReadOnly = () => {
        const readGroup = buildScopedReadGroup(name);

        return readGroup === undefined
          ? undefined
          : guardTransactionValue(readGroup, assertActive, new WeakMap());
      };

      if (name === 'plugin') {
        record.plugin = buildReadOnly();
      } else {
        defineLazyUpdateGroup(record, name, buildReadOnly);
      }
    } else {
      record[name] = guardTransactionValue(
        record[name],
        assertActive,
        new WeakMap()
      );
    }
  }

  for (const [name, registration] of registry.txGroups) {
    const build = (existingRead: unknown) => {
      assertActive();

      const read = scope ? buildScopedReadGroup(name) : existingRead;
      const authored = registration.factory(
        txState as unknown as EditorUpdateTransaction,
        editor as Editor,
        resolveContext()
      );

      assertUpdateMethodTreeProtocolKeys(name, authored);
      const { group, origin } = mergeTransactionGroup(read, authored);

      return guardTransactionValue(
        group,
        assertActive,
        new WeakMap(),
        origin,
        {
          editor: editor as Editor,
          transaction: txState as unknown as EditorUpdateTransaction,
          group: name,
          path: [],
        },
        shouldStripTxOnly(specContext)
      );
    };

    if (name === 'plugin') {
      record.plugin = build(record.plugin);
    } else {
      defineLazyUpdateGroup(record, name, build);
    }
  }

  record.plugin = createTransactionPluginSelector(
    editor as Editor,
    registry,
    record,
    record.plugin
  );

  const frozen = Object.freeze(record) as EditorUpdateTransaction<V, TPlugins>;

  LAZY_UPDATE_GROUP_VIEWS.add(frozen);
  UPDATE_VIEW_BINDINGS.set(frozen, {
    editor: editor as Editor,
    snapshot: specContext.snapshot,
    token,
  });

  return frozen;
};
