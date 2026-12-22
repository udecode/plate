import type {
  Command,
  CommandExtensionNode,
  CommandOverrideHandler,
} from './command';
import type { Editor } from './editor-types';
import {
  BUILTIN_CMD,
  type CompiledExtensions,
  EMPTY_COMPILED_EXTENSIONS,
  EXTENSION_COMPILER,
  EXTENSION_NODE,
  isExtension,
  isExtensionNode,
  PRECEDENCE_RANK,
  SET_EXTENSIONS_SYMBOL,
} from './extension-core';
import type {
  Extension,
  ExtensionNode,
  Facet,
  FacetExtensionNode,
  Precedence,
} from './facet';

export { type CompiledExtensions, isExtension };

/** Handle returned by `defineExtension`, exposing its key and `.configure(partial)`. */
export interface ExtensionHandle<O> {
  readonly configure: (options: Partial<O>) => ExtensionNode;
  readonly key: string;
}

/** Specification passed to `defineExtension`. */
export interface ExtensionSpec<O extends object = Record<string, never>> {
  readonly build: (ctx: { readonly options: O }) => readonly Extension[];
  readonly conflicts?: ReadonlyArray<ExtensionHandle<any>>;
  readonly key: string;
  readonly options?: O;
  readonly requires?: readonly Extension[];
}

interface ExtensionDefinitionNode<O extends object = Record<string, never>>
  extends ExtensionNode, ExtensionHandle<O> {
  readonly [EXTENSION_COMPILER]: typeof compileExtensions;
  readonly [EXTENSION_NODE]: 'definition';
  readonly spec: ExtensionSpec<O>;
}

interface ConfiguredExtensionNode<
  O extends object = Record<string, never>,
> extends ExtensionNode {
  readonly [EXTENSION_COMPILER]: typeof compileExtensions;
  readonly [EXTENSION_NODE]: 'configured';
  readonly definition: ExtensionDefinitionNode<O>;
  readonly options: Partial<O>;
}

/** Defines a configurable, composable extension with optional `requires` and `conflicts`. */
export function defineExtension<O extends object = Record<string, never>>(
  spec: ExtensionSpec<O>
): ExtensionNode & ExtensionHandle<O> {
  if (!spec.key) throw new Error('Extension key cannot be empty.');
  const def: ExtensionDefinitionNode<O> = Object.freeze({
    [EXTENSION_COMPILER]: compileExtensions,
    [EXTENSION_NODE]: 'definition' as const,
    configure: (options: Partial<O>): ExtensionNode =>
      Object.freeze({
        [EXTENSION_COMPILER]: compileExtensions,
        [EXTENSION_NODE]: 'configured' as const,
        definition: def,
        options: { ...options },
      } satisfies ConfiguredExtensionNode<O>),
    key: spec.key,
    spec,
  });
  return def;
}

type Ranked<T> = readonly [number, number, T];

const rankTable = <K, T>(src: Map<K, Array<Ranked<T>>>) => {
  const out = new Map<K, readonly T[]>();
  for (const [k, list] of src) {
    list.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    out.set(k, Object.freeze(list.map((e) => e[2])));
  }
  return out;
};

const isPlainObj = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(v).length === 0
  );
};

const samePlainData = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length && a.every((item, i) => samePlainData(item, b[i]))
    );
  }
  if (isPlainObj(a) && isPlainObj(b)) {
    const ka = Object.keys(a);
    return (
      ka.length === Object.keys(b).length &&
      ka.every((k) => Object.hasOwn(b, k) && samePlainData(a[k], b[k]))
    );
  }
  return false;
};

const sameOpts = (
  a: Record<PropertyKey, unknown>,
  b: Record<PropertyKey, unknown>,
  eq: (x: unknown, y: unknown) => boolean = Object.is
): boolean => {
  const ka = Reflect.ownKeys(a);
  return (
    ka.length === Reflect.ownKeys(b).length &&
    ka.every((k) => Object.hasOwn(b, k) && eq(a[k], b[k]))
  );
};

/** Compiles a tree of extensions into precedence-ordered facet and command override tables. */
export function compileExtensions(
  extensions: readonly Extension[]
): CompiledExtensions {
  if (!extensions.length) return EMPTY_COMPILED_EXTENSIONS;
  const initDefs = new Map<string, ExtensionDefinitionNode<any>>();
  let activeOpts = new Map<string, Record<PropertyKey, unknown>>();
  const buildCache = new Map<
    string,
    {
      readonly def: ExtensionDefinitionNode<any>;
      readonly items: readonly Extension[];
      readonly opts: Record<PropertyKey, unknown>;
    }
  >();
  const visiting: string[] = [];
  const facets = new Map<Facet<any, any>, Array<Ranked<unknown>>>();
  const cmds = new Map<
    Command<any, any>,
    Array<Ranked<CommandOverrideHandler<any, any>>>
  >();
  const builtinCmds = new Map<string, Command<any, any>>();
  let order = 0;

  const walk = (ext: Extension, fn: (n: ExtensionNode) => void) => {
    if (Array.isArray(ext)) for (const x of ext) walk(x, fn);
    else if (isExtensionNode(ext)) fn(ext);
  };
  const mergeOpts = (
    dst: Record<PropertyKey, unknown>,
    src?: Record<PropertyKey, unknown>
  ) => {
    if (!src) return;
    for (const k of Reflect.ownKeys(src)) {
      const v = src[k];
      if (v !== undefined) dst[k] = v;
    }
  };
  const registerInto = (
    node: ExtensionNode,
    optsMap: Map<string, Record<PropertyKey, unknown>>,
    defsMap: Map<string, ExtensionDefinitionNode<any>>,
    onCollision?: (key: string) => void
  ): ExtensionDefinitionNode<any> | null => {
    const kind = node[EXTENSION_NODE];
    if (kind !== 'definition' && kind !== 'configured') return null;
    const isCfg = kind === 'configured';
    const def = isCfg
      ? (node as ConfiguredExtensionNode<any>).definition
      : (node as ExtensionDefinitionNode<any>);
    const patch = isCfg
      ? (node as ConfiguredExtensionNode<any>).options
      : undefined;
    const prevDef = defsMap.get(def.key);
    if (prevDef && prevDef !== def) {
      onCollision?.(def.key);
      return prevDef;
    }
    const existingOpts = optsMap.get(def.key);
    if (existingOpts) {
      defsMap.set(def.key, def);
      mergeOpts(existingOpts, patch);
      return def;
    }
    const ci = visiting.indexOf(def.key);
    if (ci !== -1) {
      throw new Error(
        `Circular extension dependency: ${[...visiting.slice(ci), def.key].join(' -> ')}`
      );
    }
    visiting.push(def.key);
    try {
      for (const req of def.spec.requires ?? []) {
        walk(req, (n) => registerInto(n, optsMap, defsMap, onCollision));
      }
      const options: Record<PropertyKey, unknown> = { ...def.spec.options };
      mergeOpts(options, patch);
      defsMap.set(def.key, def);
      optsMap.set(def.key, options);
    } finally {
      visiting.pop();
    }
    return def;
  };
  const push = <K, V>(
    map: Map<K, Array<Ranked<V>>>,
    k: K,
    v: V,
    p: Precedence
  ) => {
    const list = map.get(k) ?? [];
    if (!map.has(k)) map.set(k, list);
    list.push([PRECEDENCE_RANK[p] ?? 2, order, v]);
    order += 1;
  };

  for (const ext of extensions) {
    walk(ext, (n) => registerInto(n, activeOpts, initDefs));
  }

  let finalDefs = initDefs;
  let finalCollision: string | null = null;
  let structStableStreak = 0;
  for (let pass = 0; ; pass += 1) {
    facets.clear();
    cmds.clear();
    builtinCmds.clear();
    order = 0;
    const passDefs = new Map<string, ExtensionDefinitionNode<any>>();
    const passOpts = new Map<string, Record<PropertyKey, unknown>>();
    const built = new Set<string>();
    const passCollision: { key: string | null } = { key: null };
    const noteCollision = (key: string) => {
      passCollision.key ??= key;
    };
    const emit = (node: ExtensionNode) => {
      const kind = node[EXTENSION_NODE];
      if (kind === 'facet') {
        const f = node as FacetExtensionNode;
        push(facets, f.facet, f.value, f.precedence);
      } else if (kind === 'command') {
        const c = node as CommandExtensionNode;
        push(cmds, c.command, c.handler, c.precedence);
        const builtinName = (
          c.command as unknown as Record<symbol, string | undefined>
        )[BUILTIN_CMD];
        if (builtinName) builtinCmds.set(builtinName, c.command);
      } else {
        const def = registerInto(node, passOpts, passDefs, noteCollision);
        if (!def || built.has(def.key)) return;
        built.add(def.key);
        for (const req of def.spec.requires ?? []) walk(req, emit);
        const optsForBuild =
          activeOpts.get(def.key) ??
          passOpts.get(def.key) ??
          ({ ...def.spec.options } as Record<PropertyKey, unknown>);
        let cached = buildCache.get(def.key);
        if (
          !cached ||
          cached.def !== def ||
          !sameOpts(cached.opts, optsForBuild)
        ) {
          const frozen = Object.freeze({ ...optsForBuild });
          cached = {
            def,
            items: def.spec.build({ options: frozen }),
            opts: frozen,
          };
          buildCache.set(def.key, cached);
        }
        for (const item of cached.items) walk(item, emit);
      }
    };
    for (const ext of extensions) walk(ext, emit);
    let exactConverged = true;
    let dataConverged = true;
    for (const key of built) {
      const target = passOpts.get(key);
      const cached = buildCache.get(key);
      if (target && cached && !sameOpts(cached.opts, target)) {
        exactConverged = false;
        if (!sameOpts(cached.opts, target, samePlainData)) {
          dataConverged = false;
          break;
        }
      }
    }
    finalDefs = passDefs;
    finalCollision = passCollision.key;
    if (exactConverged) break;
    structStableStreak = dataConverged ? structStableStreak + 1 : 0;
    if (pass >= Math.max(initDefs.size, passDefs.size, 1) + 2) {
      if (dataConverged && structStableStreak >= 2) break;
      throw new Error(
        'Circular late extension configuration did not converge.'
      );
    }
    activeOpts = passOpts;
  }
  if (finalCollision) {
    throw new Error(`Extension key collision "${finalCollision}".`);
  }
  for (const [key, def] of finalDefs) {
    for (const c of def.spec.conflicts ?? []) {
      if (finalDefs.has(c.key)) {
        throw new Error(`Extension "${key}" conflicts with "${c.key}".`);
      }
    }
  }

  const facetValues = rankTable(facets);
  const cache = new Map<object, unknown>();
  return Object.freeze({
    ...(builtinCmds.size ? { builtinCommands: builtinCmds } : {}),
    commandOverrides: rankTable(cmds),
    extensionKeys: new Set(finalDefs.keys()),
    facetValues,
    getFacet: <Out>(token: {
      readonly combine: (values: readonly any[]) => Out;
    }) => {
      if (cache.has(token)) return cache.get(token) as Out;
      const out = token.combine(
        facetValues.get(token as Facet<any, any>) ?? []
      );
      cache.set(token, out);
      return out;
    },
    rawExtensions: Object.freeze(extensions.slice()),
  });
}

/** Replaces the active extensions on `editor`, recompiling all facets and command overrides. */
export function setExtensions(
  editor: Editor,
  extensions: readonly Extension[]
): void {
  const compiled = compileExtensions(extensions);
  (
    editor as unknown as Record<
      symbol,
      ((next: CompiledExtensions) => void) | undefined
    >
  )[SET_EXTENSIONS_SYMBOL]?.(compiled);
}
