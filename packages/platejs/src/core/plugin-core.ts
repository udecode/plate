import type { Command, CommandOverrideMap } from './command';
import type { Facet, Plugin, PluginNode, Precedence } from './facet';
import { isObj } from './plugin-utils';

export const PLUGIN_NODE =
  /*#__PURE__*/
  Symbol('platejs.plugin');

export const BUILTIN_PLUGIN =
  /*#__PURE__*/
  Symbol('platejs.builtinPlugin');

export const SET_PLUGINS_SYMBOL =
  /*#__PURE__*/
  Symbol('platejs.setPlugins');

export const BUILTIN_CMD =
  /*#__PURE__*/
  Symbol('platejs.builtinCmd');

export const BUILTIN_CMD_RUNNER =
  /*#__PURE__*/
  Symbol('platejs.builtinCmdRunner');

export const PRECEDENCE_RANK: Readonly<Record<Precedence, number>> =
  /*#__PURE__*/
  Object.freeze({
    default: 2,
    high: 3,
    highest: 4,
    low: 1,
    lowest: 0,
  });

/** Compiled immutable tables of active plugin keys, options, facet contributions, and command overrides. */
export interface CompiledPlugins {
  readonly builtinCommands?: ReadonlyMap<string, Command<any, any>>;
  readonly commandOverrides: CommandOverrideMap;
  readonly disabledPluginKeys?: readonly string[];
  readonly facetValues: ReadonlyMap<Facet<any, any>, readonly unknown[]>;
  readonly getFacet: <Out>(token: {
    readonly combine: (
      values: readonly any[],
      compiled?: CompiledPlugins
    ) => Out;
  }) => Out;
  readonly pluginDefs?: ReadonlyMap<string, unknown>;
  readonly pluginKeys: ReadonlySet<string>;
  readonly pluginOptions: ReadonlyMap<
    string,
    Readonly<Record<string, unknown>>
  >;
  readonly pluginOrder: readonly string[];
  readonly rawPlugins: readonly Plugin[];
}

const EMPTY_MAP =
  /*#__PURE__*/
  new Map<any, any>();
const EMPTY_SET =
  /*#__PURE__*/
  new Set<string>();
const EMPTY_ARR: readonly never[] =
  /*#__PURE__*/
  Object.freeze([]);

/** Reusable empty compiled plugins table. */
export const EMPTY_COMPILED_PLUGINS: CompiledPlugins =
  /*#__PURE__*/
  Object.freeze({
    commandOverrides: EMPTY_MAP,
    facetValues: EMPTY_MAP,
    getFacet: <Out>(token: {
      readonly combine: (
        values: readonly any[],
        compiled?: CompiledPlugins
      ) => Out;
    }) => token.combine([], EMPTY_COMPILED_PLUGINS),
    pluginKeys: EMPTY_SET,
    pluginOptions: EMPTY_MAP,
    pluginOrder: EMPTY_ARR,
    rawPlugins: EMPTY_ARR,
  });

export const isPluginNode = (value: unknown): value is PluginNode =>
  isObj(value) && PLUGIN_NODE in value;

/** Returns true when `value` is a `Plugin` node or (possibly empty) nested array of plugins. */
export const isPlugin = (value: unknown): value is Plugin =>
  isPluginNode(value) || (Array.isArray(value) && value.every(isPlugin));

export const own = <T extends object>(v: T, value: string): T =>
  Object.defineProperty(v, '__ownerKey', { value });

const PLUGIN_ALIASES =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, ReadonlyMap<string, string>>();

export const setPluginAliases = (
  compiled: CompiledPlugins,
  aliases: ReadonlyMap<string, string>
) => {
  PLUGIN_ALIASES.set(compiled, aliases);
};

export const getPluginAliases = (compiled: CompiledPlugins) =>
  PLUGIN_ALIASES.get(compiled);
