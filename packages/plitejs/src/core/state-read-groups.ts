import type {
  AnyEditor as Editor,
  EditorStateRecordsApi,
  EditorStateView,
} from '../interfaces/editor';
import type { RecordSetHandle, SchemaRecordScope } from '../interfaces/schema';
import { getDefined } from '../internal/get-defined';
import { isInternalRecordSet } from './change/v4/types';
import { compareFractionalKeys } from './fractional-index';
import {
  getRecordConstraintViolations,
  getRecordReferences,
} from './record-constraints';
import { resolveRecordSetName } from './record-schema';
import {
  getRecordCount,
  getRecordIds,
  getRecordSetVersion,
  hasRecord,
  readRecord,
  type RecordStore,
} from './record-store';
import type { CompiledEditorSchema } from './schema-compiler';
import {
  setStatePresentation,
  type ViewPresentation,
} from './view-presentation';

const isReadMethodRecord = (value: object) => {
  const prototype = Object.getPrototypeOf(value);

  if (prototype === null) return true;
  const objectConstructor = Object.getOwnPropertyDescriptor(
    prototype,
    'constructor'
  )?.value;

  return (
    Object.getPrototypeOf(prototype) === null &&
    typeof objectConstructor === 'function' &&
    objectConstructor.name === 'Object'
  );
};

const READ_METHOD_FUNCTION_INTRINSIC_KEYS = new Set([
  'arguments',
  'caller',
  'length',
  'name',
  'prototype',
]);

const isValidFunctionIntrinsicDescriptor = (
  key: string,
  descriptor: PropertyDescriptor
) => {
  if (!('value' in descriptor) || descriptor.enumerable) return false;

  switch (key) {
    case 'length': {
      return (
        typeof descriptor.value === 'number' && descriptor.writable === false
      );
    }
    case 'name': {
      return (
        typeof descriptor.value === 'string' && descriptor.writable === false
      );
    }
    case 'arguments':
    case 'caller': {
      return (
        descriptor.value === null &&
        descriptor.writable === false &&
        descriptor.configurable === false
      );
    }
    case 'prototype': {
      return (
        typeof descriptor.value === 'object' &&
        descriptor.value !== null &&
        descriptor.configurable === false
      );
    }
    default: {
      return false;
    }
  }
};

export const freezeReadMethodTree = (
  groupName: string,
  value: unknown,
  path: readonly string[] = [],
  visited = new WeakSet<object>()
): unknown => {
  if (typeof value !== 'function' && (typeof value !== 'object' || !value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; "${[
        groupName,
        ...path,
      ].join('.')}" is a data value.`
    );
  }
  if (Array.isArray(value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; arrays are not supported.`
    );
  }
  if (visited.has(value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; cycles are not supported.`
    );
  }
  if (typeof value !== 'function' && !isReadMethodRecord(value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; only plain records and methods are supported.`
    );
  }

  visited.add(value);

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = getDefined(Object.getOwnPropertyDescriptor(value, key));

    if (
      typeof value === 'function' &&
      typeof key === 'string' &&
      READ_METHOD_FUNCTION_INTRINSIC_KEYS.has(key)
    ) {
      if (!isValidFunctionIntrinsicDescriptor(key, descriptor)) {
        throw new TypeError(
          `Editor read group "${groupName}" must return a callable method tree; function intrinsic property "${key}" was redefined.`
        );
      }
      continue;
    }
    if (typeof key === 'symbol') {
      throw new TypeError(
        `Editor read group "${groupName}" must return a callable method tree; symbol properties are not supported.`
      );
    }
    if (key === 'then' || key === 'toJSON') {
      throw new TypeError(
        `Editor read group "${groupName}" method "${[...path, key].join(
          '.'
        )}" uses a reserved protocol name.`
      );
    }
    if ('get' in descriptor || 'set' in descriptor) {
      throw new TypeError(
        `Editor read group "${groupName}" must return a callable method tree; accessors are not supported.`
      );
    }
    if (!descriptor.enumerable) {
      throw new TypeError(
        `Editor read group "${groupName}" must return a callable method tree; non-enumerable properties are not supported.`
      );
    }
    freezeReadMethodTree(groupName, descriptor.value, [...path, key], visited);
  }

  visited.delete(value);

  return Object.freeze(value);
};

export const createReadFactoryState = <T extends object>(
  state: Record<string, unknown>
) => {
  let constructing = true;
  const cache = new WeakMap<object, object>();
  const guard = (value: unknown): unknown => {
    if (
      (typeof value !== 'object' || value === null) &&
      typeof value !== 'function'
    ) {
      return value;
    }

    const existing = cache.get(value);
    if (existing) return existing;

    const target =
      typeof value === 'function'
        ? () => {}
        : Object.create(Reflect.getPrototypeOf(value));
    const synchronizedKeys = new Set<PropertyKey>();
    const synchronizeOwnProperty = (key: PropertyKey) => {
      if (synchronizedKeys.has(key)) return;

      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

      if (!descriptor) {
        synchronizedKeys.add(key);
        return;
      }
      const targetDescriptor = Reflect.getOwnPropertyDescriptor(target, key);

      if (targetDescriptor && !targetDescriptor.configurable) {
        synchronizedKeys.add(key);
        return;
      }

      Object.defineProperty(
        target,
        key,
        'value' in descriptor
          ? {
              configurable: true,
              enumerable: descriptor.enumerable,
              value: guard(descriptor.value),
              writable: descriptor.writable,
            }
          : {
              configurable: true,
              enumerable: descriptor.enumerable,
              get: descriptor.get
                ? (guard(descriptor.get) as () => unknown)
                : undefined,
              set: descriptor.set
                ? (guard(descriptor.set) as (value: unknown) => void)
                : undefined,
            }
      );
      synchronizedKeys.add(key);
    };
    const synchronizeOwnProperties = () => {
      for (const key of Reflect.ownKeys(value)) synchronizeOwnProperty(key);
    };
    const proxy = new Proxy(target, {
      apply(_target, thisArg, args) {
        if (constructing) {
          throw new Error(
            'Editor read factories cannot read document state while constructing read groups. Return methods that read state when invoked.'
          );
        }

        return Reflect.apply(
          value as (...args: unknown[]) => unknown,
          thisArg,
          args
        );
      },
      get(_target, key) {
        return guard(Reflect.get(value, key, value));
      },
      getOwnPropertyDescriptor(_target, key) {
        synchronizeOwnProperty(key);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      has(_target, key) {
        return Reflect.has(value, key);
      },
      ownKeys() {
        synchronizeOwnProperties();
        return Reflect.ownKeys(target);
      },
      preventExtensions() {
        synchronizeOwnProperties();
        return Reflect.preventExtensions(target);
      },
    });

    cache.set(value, proxy);

    return proxy;
  };

  return {
    finish: () => {
      constructing = false;
    },
    state: guard(state) as T,
  };
};

export const createEditorRecordsReadApi = (
  getStore: (scope: SchemaRecordScope) => RecordStore,
  getSchema: () => CompiledEditorSchema | null | undefined
): EditorStateRecordsApi => {
  const resolveReadable = (set: string | RecordSetHandle) => {
    const setName = resolveRecordSetName(set);

    if (isInternalRecordSet(setName)) {
      throw new Error(
        `Record set "${setName}" is reserved for internal engine state.`
      );
    }

    const spec = getSchema()?.recordSets.get(setName);
    const store = getStore(spec?.scope === 'session' ? 'session' : 'document');

    return { setName, spec, store };
  };

  const readEntries = (set: string | RecordSetHandle) => {
    const { setName, store } = resolveReadable(set);
    const version = getRecordSetVersion(store, setName);
    const result: Array<readonly [string, Readonly<Record<string, unknown>>]> =
      [];

    for (const id of getRecordIds(store, setName)) {
      const record = readRecord(version, id);

      if (record !== undefined) {
        result.push(Object.freeze([id, record] as const));
      }
    }

    return Object.freeze(result);
  };

  const api: EditorStateRecordsApi = {
    count: (set) => {
      const { setName, store } = resolveReadable(set);

      return getRecordCount(store, setName);
    },
    entries: readEntries,
    get: (set: string | RecordSetHandle, id: string) => {
      const { setName, store } = resolveReadable(set);

      return readRecord(getRecordSetVersion(store, setName), id);
    },
    has: (set, id) => {
      const { setName, store } = resolveReadable(set);

      return hasRecord(store, setName, id);
    },
    ids: (set) => {
      const { setName, store } = resolveReadable(set);

      return Object.freeze([...getRecordIds(store, setName)]);
    },
    ordered: (set: string | RecordSetHandle) => {
      const { setName, spec } = resolveReadable(set);
      const orderField = spec?.orderField;

      if (!orderField) {
        throw new Error(
          `Record set "${setName}" does not declare an orderField.`
        );
      }

      const entries = [...readEntries(set)];

      entries.sort(([aId, aRec], [bId, bRec]) => {
        const aKey =
          typeof aRec[orderField] === 'string' ? aRec[orderField] : undefined;
        const bKey =
          typeof bRec[orderField] === 'string' ? bRec[orderField] : undefined;

        if (aKey === undefined && bKey === undefined) {
          return aId < bId ? -1 : aId > bId ? 1 : 0;
        }
        if (aKey === undefined) return 1;
        if (bKey === undefined) return -1;

        const cmp = compareFractionalKeys(aKey, bKey);

        return cmp !== 0 ? cmp : aId < bId ? -1 : aId > bId ? 1 : 0;
      });

      return Object.freeze(entries);
    },
    referencing: (targetSet, targetId, options) =>
      getRecordReferences(
        getSchema(),
        getStore('document'),
        getStore('session'),
        targetSet,
        targetId,
        options
      ),
    violations: (filter) =>
      getRecordConstraintViolations(
        getSchema(),
        getStore('document'),
        getStore('session'),
        filter
      ),
  };

  return Object.freeze(api);
};

export const LAZY_READ_GROUP_VIEWS = new WeakSet<object>();

/** @internal */
export const hasLazyReadGroups = (view: object) =>
  LAZY_READ_GROUP_VIEWS.has(view);

/** @internal */
export const buildEditorViewReadGroup = (
  state: Record<string, unknown>,
  editor: Editor,
  presentation: ViewPresentation,
  name: string,
  factory: (state: EditorStateView, editor: Editor) => unknown
): unknown => {
  const factoryState = createReadFactoryState<EditorStateView>(state);
  setStatePresentation(factoryState.state, presentation);
  try {
    return freezeReadMethodTree(name, factory(factoryState.state, editor));
  } finally {
    factoryState.finish();
  }
};
