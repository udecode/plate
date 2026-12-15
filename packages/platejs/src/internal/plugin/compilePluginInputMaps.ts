import type { AnyBasePlugin, BasePlugin } from '../../lib';
import {
  readMarkInputRuleMeta,
  type ResolvedInputRule,
} from '../../lib/plugins/input-rules/inputRules.internal';
import type { InputRule } from '../../lib/plugins/input-rules/types';
import { mergePlugins } from '../utils/mergePlugins';
import { compilePlateShortcuts } from './compilePlateShortcuts';
import {
  isApiRecord,
  type ShortcutApiOwner,
} from './createPlateRuntimePlugins';

export type MutableResolvedInputRulesMeta = {
  insertBreak: Array<Extract<ResolvedInputRule, { target: 'insertBreak' }>>;
  insertData: Array<Extract<ResolvedInputRule, { target: 'insertData' }>>;
  insertText: {
    all: Array<Extract<ResolvedInputRule, { target: 'insertText' }>>;
    byTrigger: Record<
      string,
      Array<Extract<ResolvedInputRule, { target: 'insertText' }>>
    >;
  };
  plugins: Record<string, { rules: ResolvedInputRule[] }>;
};

export const createMutableResolvedInputRulesMeta =
  (): MutableResolvedInputRulesMeta => ({
    insertBreak: [],
    insertData: [],
    insertText: { all: [], byTrigger: Object.create(null) },
    plugins: Object.create(null),
  });

const createUpdateShortcutHandler =
  (pluginName: string, originalKey: string, namespacedKey: string) =>
  ({ editor: commandEditor }: { editor: { update: unknown } }) => {
    const updateGroup = (commandEditor.update as Record<string, unknown>)[
      pluginName
    ];
    const command =
      updateGroup &&
      (typeof updateGroup === 'object' || typeof updateGroup === 'function')
        ? (updateGroup as Record<string, unknown>)[originalKey]
        : undefined;

    if (typeof command !== 'function') {
      throw new Error(
        `Plate shortcut "${namespacedKey}" lost its compiled update command.`
      );
    }

    const result = Reflect.apply(command, updateGroup, []);

    return result === false ? false : undefined;
  };

const createApiShortcutHandler =
  (pluginName: string, originalKey: string, namespacedKey: string) =>
  ({ editor: commandEditor }: { editor: { api: object } }) => {
    const commandApi = Reflect.get(commandEditor.api, pluginName);
    const command = isApiRecord(commandApi)
      ? commandApi[originalKey]
      : undefined;

    if (typeof command !== 'function') {
      throw new Error(
        `Plate shortcut "${namespacedKey}" lost its compiled API command.`
      );
    }

    return Reflect.apply(command, commandApi, []);
  };

const assertShortcutDeclaration = (
  namespacedKey: string,
  hotkey: NonNullable<BasePlugin['shortcuts'][string]>
): void => {
  const { handler, priority, readOnly, target } = hotkey;

  for (const [field, value] of Object.entries(hotkey)) {
    if (
      value !== undefined &&
      field !== 'handler' &&
      field !== 'keys' &&
      field !== 'priority' &&
      field !== 'readOnly' &&
      field !== 'target'
    ) {
      throw new TypeError(
        `Plate shortcut "${namespacedKey}" has unknown field \`${field}\`. A shortcut takes \`keys\`, \`priority\`, \`readOnly\`, and a \`handler\` or a \`target\`.`
      );
    }
  }
  if (handler && target !== undefined) {
    throw new Error(
      `Plate shortcut "${namespacedKey}" cannot define \`target\` together with a custom handler.`
    );
  }
  if (
    !handler &&
    target !== undefined &&
    target !== 'api' &&
    target !== 'update'
  ) {
    throw new Error(
      `Plate shortcut "${namespacedKey}" target must be "update" or "api".`
    );
  }
  if (priority !== undefined && !Number.isFinite(priority)) {
    throw new TypeError(
      `Plate shortcut "${namespacedKey}" priority must be a finite number.`
    );
  }
  if (readOnly !== undefined && typeof readOnly !== 'boolean') {
    throw new TypeError(
      `Plate shortcut "${namespacedKey}" readOnly must be a boolean.`
    );
  }
  if (target === 'update' && (readOnly as unknown) === true) {
    throw new Error(
      `Plate shortcut "${namespacedKey}" cannot set \`readOnly: true\` on an update command.`
    );
  }
};

export const resolveShortcutRoute = (
  pluginName: string,
  originalKey: string,
  hotkey: NonNullable<BasePlugin['shortcuts'][string]>,
  shortcutApiByPlugin?: Readonly<Record<string, ShortcutApiOwner | undefined>>,
  updateMethods?: Readonly<Record<string, readonly string[] | undefined>>
): 'api' | 'update' | undefined => {
  const namespacedKey = `${pluginName}.${originalKey}`;

  assertShortcutDeclaration(namespacedKey, hotkey);

  if (hotkey.handler || !updateMethods) return undefined;

  const { target } = hotkey;
  const hasUpdate = updateMethods[pluginName]?.includes(originalKey) === true;

  if (target === 'update') {
    if (!hasUpdate) {
      throw new Error(
        `Plate shortcut "${namespacedKey}" targets missing update command "${pluginName}.${originalKey}".`
      );
    }

    return 'update';
  }

  const hasApi =
    typeof shortcutApiByPlugin?.[pluginName]?.api?.[originalKey] === 'function';

  if (target === 'api') {
    if (!hasApi) {
      throw new Error(
        `Plate shortcut "${namespacedKey}" targets missing API command "${pluginName}.${originalKey}".`
      );
    }

    return 'api';
  }
  if (hasUpdate && hasApi) {
    throw new Error(
      `Plate shortcut "${namespacedKey}" matches both update and API commands. Set target to "update" or "api".`
    );
  }
  if (hasUpdate) {
    if (hotkey.readOnly === true) {
      throw new Error(
        `Plate shortcut "${namespacedKey}" cannot set \`readOnly: true\` on an update command.`
      );
    }

    return 'update';
  }
  if (hasApi) return 'api';

  throw new Error(
    `Plate shortcut "${namespacedKey}" does not match a public update or API command. Add a custom handler or define the command.`
  );
};

export const createPluginShortcuts = (
  pluginList: readonly AnyBasePlugin[],
  shortcutApiByPlugin?: Readonly<Record<string, ShortcutApiOwner | undefined>>,
  updateMethods?: Readonly<Record<string, readonly string[] | undefined>>
) => {
  const shortcuts = Object.create(null) as Record<
    string,
    BasePlugin['shortcuts'][string]
  >;
  const compilerInputs: Array<{
    declarationIndex: number;
    id: string;
    pluginIndex: number;
    shortcut: NonNullable<BasePlugin['shortcuts'][string]>;
  }> = [];

  pluginList.forEach((plugin, pluginIndex) => {
    Object.entries(plugin.shortcuts).forEach(
      ([originalKey, hotkey], declarationIndex) => {
        const namespacedKey = `${plugin.name}.${originalKey}`;

        if (hotkey === null) {
          delete shortcuts[namespacedKey];
        } else if (hotkey && typeof hotkey === 'object') {
          const route = resolveShortcutRoute(
            plugin.name,
            originalKey,
            hotkey,
            shortcutApiByPlugin,
            updateMethods
          );
          const {
            handler: declaredHandler,
            target: _target,
            ...options
          } = hotkey;
          let handler = declaredHandler;

          if (route === 'update') {
            handler = createUpdateShortcutHandler(
              plugin.name,
              originalKey,
              namespacedKey
            );
          } else if (route === 'api') {
            handler = createApiShortcutHandler(
              plugin.name,
              originalKey,
              namespacedKey
            );
          }

          const priority = options.priority ?? 0;
          const resolvedHotkey = handler
            ? { ...options, handler, priority }
            : { ...options, priority };

          shortcuts[namespacedKey] = resolvedHotkey;
          compilerInputs.push({
            declarationIndex,
            id: namespacedKey,
            pluginIndex,
            shortcut: resolvedHotkey,
          });
        }
      }
    );
  });

  return {
    shortcutTable: compilePlateShortcuts(compilerInputs),
    shortcuts,
  };
};

export const createPluginInputRules = (
  pluginList: readonly AnyBasePlugin[]
) => {
  const resolvedMeta = createMutableResolvedInputRulesMeta();

  pluginList.forEach((plugin, pluginIndex) => {
    const definitionRules = plugin.inputRules ?? [];
    const ruleDefinitions = definitionRules as InputRule[];

    resolvedMeta.plugins[plugin.name] = {
      rules: [],
    };

    ruleDefinitions.forEach((definition, ruleIndex) => {
      if (!definition) return;

      const markMeta = readMarkInputRuleMeta(definition);
      const mergedRule = mergePlugins(
        {},
        definition
      ) as unknown as ResolvedInputRule;
      const resolvedRule = {
        ...mergedRule,
        ...(markMeta ? { markMeta } : {}),
        id: `${plugin.name}.${ruleIndex}`,
        pluginIndex,
        plugin,
        priority: mergedRule.priority ?? 0,
        ruleIndex,
      };

      resolvedMeta.plugins[plugin.name].rules.push(resolvedRule);

      if (resolvedRule.target === 'insertText') {
        const triggers = Array.isArray(resolvedRule.trigger)
          ? [...resolvedRule.trigger]
          : [resolvedRule.trigger];

        resolvedMeta.insertText.all.push(resolvedRule);
        triggers.forEach((trigger) => {
          if (!resolvedMeta.insertText.byTrigger[trigger]) {
            resolvedMeta.insertText.byTrigger[trigger] = [];
          }

          resolvedMeta.insertText.byTrigger[trigger].push(resolvedRule);
        });
      } else if (resolvedRule.target === 'insertBreak') {
        resolvedMeta.insertBreak.push(resolvedRule);
      } else if (resolvedRule.target === 'insertData') {
        resolvedMeta.insertData.push(resolvedRule);
      }
    });
  });

  const sortRules = (a: ResolvedInputRule, b: ResolvedInputRule) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (a.pluginIndex !== b.pluginIndex) return a.pluginIndex - b.pluginIndex;

    return a.ruleIndex - b.ruleIndex;
  };

  resolvedMeta.insertBreak.sort(sortRules);
  resolvedMeta.insertData.sort(sortRules);
  resolvedMeta.insertText.all.sort(sortRules);
  Object.values(resolvedMeta.insertText.byTrigger).forEach((rules) => {
    rules.sort(sortRules);
  });

  return resolvedMeta;
};
