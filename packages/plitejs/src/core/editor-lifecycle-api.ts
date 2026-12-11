import type {
  AnyEditor as Editor,
  EditorCan,
  EditorCanTransaction,
  EditorCommand,
  EditorCoreStateView,
  EditorCoreUpdateMethods,
  EditorRead,
  EditorStateView,
  EditorStateViewApi,
  EditorUpdate,
  EditorUpdateContext,
  EditorUpdateMethods,
  EditorUpdatePolicy,
  EditorUpdateResult,
  EditorUpdateTransaction,
  RecordSetHandle,
  Value,
} from '../interfaces';
import { getCommandRuntime } from './command-definition';
import {
  createPluginUpdatePathProxy,
  dispatchOneShot,
  resolvePluginMethod,
} from './plugin-dispatch';
import { getSemanticUpdateLowering } from './semantic-update-method';
import {
  compileEditorUpdatePolicy,
  type CompiledEditorUpdatePolicy,
  EMPTY_EDITOR_UPDATE_POLICY,
  type UpdateOutcome,
} from './update-policy';

type RunEditorRead<V extends Value, TPlugins extends readonly unknown[]> = <T>(
  fn: (state: EditorStateView<V, TPlugins>) => T
) => T;

const ROOTS_DIRECT_METHODS = new Set(['create', 'delete', 'fork', 'replace']);

type UpdateAuthor<V extends Value, TPlugins extends readonly unknown[], R> = (
  transaction: EditorUpdateTransaction<V, TPlugins>,
  context: EditorUpdateContext<Editor<V, TPlugins>>
) => R;

type RunEditorUpdate<V extends Value, TPlugins extends readonly unknown[]> = <
  R,
>(
  fn: UpdateAuthor<V, TPlugins, R>,
  policy: CompiledEditorUpdatePolicy,
  outcome?: UpdateOutcome
) => R | undefined;

type EditorUpdateApiOptions = {
  caller: () => Editor;
  hasTxGroup?: (groupName: string) => boolean;
  repairValue: () => void;
};

const assertHistoryCapability = (options: {
  hasTxGroup?: (groupName: string) => boolean;
}) => {
  if (!options.hasTxGroup?.('history')) {
    throw new Error(
      'Editor update history policy requires the history plugin.'
    );
  }
};

const assertUpdatePolicy = (
  policy: EditorUpdatePolicy,
  options: { hasTxGroup?: (groupName: string) => boolean }
) => {
  if (policy.history) {
    assertHistoryCapability(options);
  }
};

const createReadPluginPath = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  read: RunEditorRead<V, TPlugins>,
  groupName: string,
  pathCache: Map<string, unknown>,
  path: readonly string[] = []
): unknown => {
  const cacheKey = JSON.stringify([groupName, ...path]);
  const existing = pathCache.get(cacheKey);

  if (existing) return existing;

  const pluginPath = new Proxy(() => {}, {
    apply(_target, _thisArg, args) {
      return read((state) => {
        const group = (state as Record<string, unknown>)[groupName];
        const { owner, value: method } = resolvePluginMethod(group, path);

        if (typeof method !== 'function') {
          throw new Error(
            `Editor read group "${groupName}" method "${path.join(
              '.'
            )}" is not installed.`
          );
        }

        return Reflect.apply(method, owner, args);
      });
    },
    get(_target, key) {
      if (typeof key !== 'string') return undefined;
      if (key === 'then' || key === 'toJSON') return undefined;
      return createReadPluginPath(read, groupName, pathCache, [...path, key]);
    },
  });

  pathCache.set(cacheKey, pluginPath);

  return pluginPath;
};

const formatUpdateGroupLabel = (
  groupName: string,
  path: readonly PropertyKey[]
) =>
  path.length === 0
    ? `Editor update group "${groupName}"`
    : `Editor update group "${groupName}" method "${path.map(String).join('.')}"`;

const READ_LAZY_GROUPS = new Set<string>([
  'nodes',
  'points',
  'ranges',
  'records',
  'runtime',
  'slice',
  'text',
  'unique',
]);

const READ_CALLABLE_GROUPS = new Set<string>([
  'fragment',
  'marks',
  'selection',
]);

export const createEditorReadApi = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  runRead: RunEditorRead<V, TPlugins>,
  options?: Readonly<{
    readNodeRevision?: (id: string) => string | null;
    readRevision?: () => string;
    schemaRead?: RunEditorRead<V, TPlugins>;
    view?: EditorStateViewApi;
  }>
): EditorRead<V, TPlugins> => {
  type RuntimeReadMethods = Omit<EditorCoreStateView<V>, 'key'>;
  const pluginPathCache = new Map<string, unknown>();
  const groupCache = new Map<string, unknown>();
  const read = (<T>(fn: (state: EditorStateView<V, TPlugins>) => T): T =>
    runRead(fn)) as EditorRead<V, TPlugins>;

  const createGroup = <TGroup extends keyof RuntimeReadMethods>(
    groupName: TGroup,
    runner: RunEditorRead<V, TPlugins> = read
  ): RuntimeReadMethods[TGroup] =>
    new Proxy(
      {},
      {
        get(target, key, receiver) {
          if (typeof key !== 'string') return undefined;
          if (key === 'toJSON') return undefined;
          if (key in target) {
            return Reflect.get(target, key, receiver);
          }
          if (
            groupName === 'nodes' &&
            key === 'revision' &&
            options?.readNodeRevision
          ) {
            return options.readNodeRevision;
          }

          return (...args: unknown[]) =>
            runner((state) => {
              const method = (
                state[groupName] as Record<string, unknown> | undefined
              )?.[key];

              if (typeof method !== 'function') {
                throw new Error(
                  `Editor read group "${groupName}" has no method "${key}".`
                );
              }

              return method(...args);
            });
        },
      }
    ) as RuntimeReadMethods[TGroup];

  const createCallableGroup = <TGroup extends keyof RuntimeReadMethods>(
    groupName: TGroup
  ): RuntimeReadMethods[TGroup] =>
    new Proxy(() => {}, {
      apply(_target, _thisArg, args) {
        return read((state) => {
          const group = state[groupName];

          if (typeof group !== 'function') {
            throw new Error(
              `Editor read group "${String(groupName)}" is not callable.`
            );
          }

          return (group as (...args: unknown[]) => unknown)(...args);
        });
      },
      get(target, key, receiver) {
        if (typeof key !== 'string') return undefined;
        if (key === 'toJSON') return undefined;
        if (key in target) {
          return Reflect.get(target, key, receiver);
        }

        return (...args: unknown[]) =>
          read((state) => {
            const method = (
              state[groupName] as Record<string, unknown> | undefined
            )?.[key];

            if (typeof method !== 'function') {
              throw new Error(
                `Editor read group "${groupName}" has no method "${key}".`
              );
            }

            return method(...args);
          });
      },
    }) as RuntimeReadMethods[TGroup];

  const methods: Pick<
    RuntimeReadMethods,
    | 'children'
    | 'getField'
    | 'index'
    | 'lastCommit'
    | 'persisted'
    | 'revision'
    | 'root'
    | 'roots'
    | 'schema'
    | 'value'
    | 'view'
  > = {
    children: (...args) => read((state) => state.children(...args)),
    getField: (...args) => read((state) => state.getField(...args)),
    index: ((...args: unknown[]) =>
      read((state) =>
        (state.index as (...inner: unknown[]) => unknown)(...args)
      )) as RuntimeReadMethods['index'],
    lastCommit: (...args) => read((state) => state.lastCommit(...args)),
    persisted: (...args) => read((state) => state.persisted(...args)),
    revision: (...args) =>
      options?.readRevision
        ? options.readRevision()
        : read((state) => state.revision(...args)),
    root: (...args) => read((state) => state.root(...args)),
    roots: (...args) => read((state) => state.roots(...args)),
    schema: createGroup('schema', options?.schemaRead ?? read),
    value: (...args) => read((state) => state.value(...args)),
    view: options?.view ?? createGroup('view'),
  };

  const readApi = Object.assign(read, methods);

  return new Proxy(readApi, {
    get(target, groupName, receiver) {
      if (typeof groupName !== 'string') {
        return Reflect.get(target, groupName, receiver);
      }
      if (
        groupName in target ||
        groupName === 'then' ||
        groupName === 'toJSON'
      ) {
        return Reflect.get(target, groupName, receiver);
      }
      if (READ_LAZY_GROUPS.has(groupName)) {
        let group = groupCache.get(groupName);

        if (!group) {
          group = createGroup(groupName as keyof RuntimeReadMethods);
          groupCache.set(groupName, group);
        }

        return group;
      }
      if (READ_CALLABLE_GROUPS.has(groupName)) {
        let group = groupCache.get(groupName);

        if (!group) {
          group = createCallableGroup(groupName as keyof RuntimeReadMethods);
          groupCache.set(groupName, group);
        }

        return group;
      }

      return createReadPluginPath(read, groupName, pluginPathCache);
    },
  });
};

export const createEditorUpdateApi = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  runUpdate: RunEditorUpdate<V, TPlugins>,
  apiOptions: EditorUpdateApiOptions
): EditorUpdate<V, TPlugins> => {
  type UpdateCallback = UpdateAuthor<V, TPlugins, unknown>;

  const historyFacades = new Map<
    NonNullable<EditorUpdatePolicy['history']>,
    EditorUpdateMethods<V, TPlugins>
  >();
  const taggedFacades = new WeakMap<object, EditorUpdateMethods<V, TPlugins>>();
  let emptyPolicyFacade: EditorUpdateMethods<V, TPlugins> | undefined;

  const getConfiguredFacade = (
    policy: EditorUpdatePolicy
  ): EditorUpdateMethods<V, TPlugins> => {
    assertUpdatePolicy(policy, apiOptions);

    if (
      !policy.history &&
      policy.tags === undefined &&
      policy.author === undefined &&
      policy.origin === undefined
    ) {
      emptyPolicyFacade ??= createFacade(EMPTY_EDITOR_UPDATE_POLICY, false);

      return emptyPolicyFacade;
    }

    if (
      policy.history &&
      policy.tags === undefined &&
      policy.author === undefined &&
      policy.origin === undefined
    ) {
      const existing = historyFacades.get(policy.history);

      if (existing) {
        return existing;
      }

      const facade = createFacade(compileEditorUpdatePolicy(policy), true);
      historyFacades.set(policy.history, facade);

      return facade;
    }

    const existing = taggedFacades.get(policy);

    if (existing) {
      return existing;
    }

    const facade = createFacade(
      compileEditorUpdatePolicy(policy),
      policy.history !== undefined
    );
    taggedFacades.set(policy, facade);

    return facade;
  };

  const createFacade = (
    compiledPolicy?: CompiledEditorUpdatePolicy,
    requiresHistory = false
  ): EditorUpdateMethods<V, TPlugins> => {
    const propertyCache = new Map<string, unknown>();
    const pluginPathCaches = new Map<string, Map<string, unknown>>();
    const invoke = <R>(fn: UpdateAuthor<V, TPlugins, R>) => {
      if (requiresHistory) {
        assertHistoryCapability(apiOptions);
      }

      return runUpdate(fn, compiledPolicy ?? EMPTY_EDITOR_UPDATE_POLICY);
    };
    const update =
      compiledPolicy === undefined
        ? (((
            policyOrFn: EditorUpdatePolicy | UpdateCallback,
            fn?: UpdateCallback
          ): unknown => {
            if (typeof policyOrFn === 'function') {
              if (fn !== undefined) {
                throw new Error(
                  'editor.update callback options were removed; pass policy first'
                );
              }

              return invoke(policyOrFn);
            }

            assertUpdatePolicy(policyOrFn, apiOptions);

            if (fn) {
              return runUpdate(fn, compileEditorUpdatePolicy(policyOrFn));
            }

            return getConfiguredFacade(policyOrFn);
          }) as EditorUpdate<V, TPlugins>)
        : ({} as EditorUpdateMethods<V, TPlugins>);

    const createGroup = <
      TGroup extends
        | 'blocks'
        | 'break'
        | 'marks'
        | 'nodes'
        | 'roots'
        | 'selection'
        | 'slice'
        | 'text',
    >(
      groupName: TGroup
    ): EditorCoreUpdateMethods<V, TPlugins>[TGroup] => {
      const methodCache = new Map<string, (...args: unknown[]) => unknown>();

      return new Proxy(
        {},
        {
          get(_target, key) {
            if (typeof key !== 'string') return undefined;
            if (key === 'toJSON' || key === 'then') return undefined;
            if (groupName === 'roots' && !ROOTS_DIRECT_METHODS.has(key)) {
              return undefined;
            }

            const existing = methodCache.get(key);

            if (existing) {
              return existing;
            }

            const method = (...args: unknown[]) =>
              invoke((tx) => {
                const transactionMethod = (
                  tx[groupName] as Record<
                    string,
                    (...args: unknown[]) => unknown
                  >
                )[key];
                const lower = getSemanticUpdateLowering(transactionMethod);

                return lower
                  ? lower(tx.command, args, transactionMethod)
                  : dispatchOneShot(apiOptions.caller(), tx, groupName, key, [
                      ...args,
                    ]);
              });

            methodCache.set(key, method);

            return method;
          },
        }
      ) as EditorCoreUpdateMethods<V, TPlugins>[TGroup];
    };

    const getUpdateProperty = (property: string): unknown => {
      const existing = propertyCache.get(property);

      if (existing) {
        return existing;
      }

      let value: unknown;

      switch (property) {
        case 'anchor':
        case 'annotations':
        case 'children':
        case 'fragment':
        case 'getField':
        case 'key':
        case 'lastCommit':
        case 'points':
        case 'ranges':
        case 'revision':
        case 'root':
        case 'runtime':
        case 'schema':
        case 'tags':
        case 'transaction':
        case 'unique':
        case 'view': {
          return undefined;
        }

        case 'changes': {
          const changes: EditorCoreUpdateMethods<V, TPlugins>['changes'] = {
            apply: (change) => {
              invoke((tx) => {
                tx.changes.apply(change);
              });
            },
          };

          value = Object.freeze(changes);
          break;
        }

        case 'command': {
          value = (command: EditorCommand<unknown>, input?: unknown) =>
            invoke((tx) => Reflect.apply(tx.command, tx, [command, input]));
          break;
        }

        case 'effects': {
          const effects: EditorCoreUpdateMethods<V, TPlugins>['effects'] = {
            emit: (effect, valueArg) => {
              invoke((tx) => {
                tx.effects.emit(effect, valueArg);
              });
            },
          };

          value = Object.freeze(effects);
          break;
        }

        case 'plugins': {
          const plugins: EditorCoreUpdateMethods<V, TPlugins>['plugins'] = {
            reconfigure: (compartment, plugin, options) =>
              invoke((tx) =>
                tx.plugins.reconfigure(compartment, plugin, options)
              ),
          };

          value = Object.freeze(plugins);
          break;
        }

        case 'records': {
          const records: EditorCoreUpdateMethods<V, TPlugins>['records'] = {
            drop: (namespace, key) => {
              invoke((tx) => {
                tx.records.drop(namespace, key);
              });
            },
            patch: (
              namespace: string | RecordSetHandle,
              key: string,
              delta: Readonly<Record<string, unknown>>
            ) => {
              invoke((tx) => {
                tx.records.patch(namespace as string, key, delta);
              });
            },
            put: (
              namespace: string | RecordSetHandle,
              key: string,
              recordValue: Readonly<Record<string, unknown>>
            ) => {
              invoke((tx) => {
                tx.records.put(namespace as string, key, recordValue);
              });
            },
          };

          value = Object.freeze(records);
          break;
        }

        case 'result': {
          if (compiledPolicy !== undefined) {
            return undefined;
          }

          value = <R>(
            policyOrFn: EditorUpdatePolicy | UpdateAuthor<V, TPlugins, R>,
            fn?: UpdateAuthor<V, TPlugins, R>
          ): EditorUpdateResult<R> => {
            let callback: UpdateAuthor<V, TPlugins, R>;
            let policy: CompiledEditorUpdatePolicy;

            if (typeof policyOrFn === 'function') {
              if (fn !== undefined) {
                throw new Error(
                  'editor.update.result callback options are not supported; pass policy first'
                );
              }
              callback = policyOrFn;
              policy = EMPTY_EDITOR_UPDATE_POLICY;
            } else {
              assertUpdatePolicy(policyOrFn, apiOptions);
              if (typeof fn !== 'function') {
                throw new TypeError(
                  'editor.update.result requires an update callback.'
                );
              }
              callback = fn;
              policy = compileEditorUpdatePolicy(policyOrFn);
            }

            const outcome: UpdateOutcome = { committed: false };
            const answer = runUpdate(callback, policy, outcome);

            if (outcome.refused) {
              return Object.freeze({
                refusal: outcome.refusal,
                status: 'refused',
              });
            }

            return Object.freeze({
              status: outcome.committed ? 'committed' : 'unchanged',
              value: answer as R,
            });
          };
          break;
        }

        case 'blocks':
        case 'break':
        case 'marks':
        case 'nodes':
        case 'roots':
        case 'selection':
        case 'slice':
        case 'text': {
          value = createGroup(property);
          break;
        }

        case 'setField': {
          const setField: EditorCoreUpdateMethods<V, TPlugins>['setField'] = (
            field,
            fieldValue
          ) => {
            invoke((tx) => {
              tx.setField(field, fieldValue);
            });
          };

          value = setField;
          break;
        }

        case 'value': {
          value = Object.freeze({
            repair: () => {
              apiOptions.repairValue();
            },
            replace: (
              input: Parameters<
                EditorCoreUpdateMethods<V, TPlugins>['value']['replace']
              >[0],
              options?: Parameters<
                EditorCoreUpdateMethods<V, TPlugins>['value']['replace']
              >[1]
            ) => {
              invoke((tx) => {
                tx.value.replace(input, options);
              });
            },
          });
          break;
        }

        default: {
          let cache = pluginPathCaches.get(property);

          if (!cache) {
            cache = new Map<string, unknown>();
            pluginPathCaches.set(property, cache);
          }

          value = createPluginUpdatePathProxy({
            cache,
            formatLabel: formatUpdateGroupLabel,
            invoke: (run) =>
              invoke((tx) => run(tx as Record<PropertyKey, unknown>)),
            resolveOwner: () => property,
          });
        }
      }

      propertyCache.set(property, value);

      return value;
    };

    return new Proxy(update, {
      get(target, property, receiver) {
        if (typeof property !== 'string' || property in target) {
          return Reflect.get(target, property, receiver);
        }
        if (property === 'then' || property === 'toJSON') return undefined;

        return getUpdateProperty(property);
      },
    });
  };

  const defaultFacade = createFacade() as EditorUpdate<V, TPlugins>;

  return defaultFacade;
};

type RunEditorCan<V extends Value, TPlugins extends readonly unknown[]> = (
  fn: (transaction: EditorCanTransaction<V, TPlugins>) => boolean | void
) => boolean;

export const createEditorCanApi = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  runCan: RunEditorCan<V, TPlugins>
): EditorCan<V, TPlugins> => {
  const can = ((
    fn: (transaction: EditorCanTransaction<V, TPlugins>) => boolean | void
  ): boolean => runCan(fn)) as EditorCan<V, TPlugins>;

  can.command = (command: EditorCommand<unknown>, input?: unknown) => {
    const isSelectionCommand = getCommandRuntime(command).selection;

    return runCan((tx) => {
      const applied = Reflect.apply(tx.command, tx, [command, input]);

      if (!applied) return false;

      return isSelectionCommand ? true : undefined;
    });
  };

  return Object.freeze(can);
};
