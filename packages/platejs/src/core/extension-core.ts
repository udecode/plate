import type { Command, CommandOverrideMap } from './command';
import type { Extension, ExtensionNode, Facet, Precedence } from './facet';
import { isObj } from './plugin-utils';

export const EXTENSION_NODE =
  /*#__PURE__*/
  Symbol('platejs.extension');

export const EXTENSION_COMPILER =
  /*#__PURE__*/
  Symbol('platejs.extensionCompiler');

export const SET_EXTENSIONS_SYMBOL =
  /*#__PURE__*/
  Symbol('platejs.setExtensions');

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

/** Compiled immutable tables of facet contributions and command overrides. */
export interface CompiledExtensions {
  readonly builtinCommands?: ReadonlyMap<string, Command<any, any>>;
  readonly commandOverrides: CommandOverrideMap;
  readonly extensionKeys: ReadonlySet<string>;
  readonly facetValues: ReadonlyMap<Facet<any, any>, readonly unknown[]>;
  readonly getFacet: <Out>(token: {
    readonly combine: (values: readonly any[]) => Out;
  }) => Out;
  readonly rawExtensions: readonly Extension[];
}

export type ExtensionCompiler = (
  extensions: readonly Extension[]
) => CompiledExtensions;

const EMPTY_MAP =
  /*#__PURE__*/
  new Map<any, any>();
const EMPTY_SET =
  /*#__PURE__*/
  new Set<string>();
const EMPTY_ARR: readonly Extension[] =
  /*#__PURE__*/
  Object.freeze([]);

/** Reusable empty compiled extensions table. */
export const EMPTY_COMPILED_EXTENSIONS: CompiledExtensions =
  /*#__PURE__*/
  Object.freeze({
    commandOverrides: EMPTY_MAP,
    extensionKeys: EMPTY_SET,
    facetValues: EMPTY_MAP,
    getFacet: <Out>(token: {
      readonly combine: (values: readonly any[]) => Out;
    }) => token.combine([]),
    rawExtensions: EMPTY_ARR,
  });

export const isExtensionNode = (value: unknown): value is ExtensionNode =>
  isObj(value) && EXTENSION_NODE in value;

/** Returns true when `value` is an `Extension` node or (possibly empty) nested array of extensions. */
export const isExtension = (value: unknown): value is Extension =>
  isExtensionNode(value) || (Array.isArray(value) && value.every(isExtension));

/** Finds the pure compiler capability attached to any `ExtensionNode` in `extensions`. */
export function findExtensionCompiler(
  extensions: readonly Extension[]
): ExtensionCompiler | undefined {
  for (const item of extensions) {
    if (Array.isArray(item)) {
      const hit = findExtensionCompiler(item);
      if (hit) return hit;
    } else if (isExtensionNode(item)) {
      const fn = (
        item as unknown as Record<symbol, ExtensionCompiler | undefined>
      )[EXTENSION_COMPILER];
      if (typeof fn === 'function') return fn;
    }
  }
  return undefined;
}
