import { editOnly } from './edit-only';
import type {
  ComponentFacetEntry,
  DOMElementSpecHint,
  PluginDOMConfig,
} from './facets';
import { type CompiledPlugins, getPluginAliases, own } from './plugin-core';
import { isFunction, isObj, isString } from './plugin-utils';

type ElementSpec = NonNullable<PluginDOMConfig['element']>;
type LeafSpec = NonNullable<PluginDOMConfig['leaf']>;
type ElementSpecEntry = {
  readonly renderer: ElementSpec | null;
  readonly type: string;
};
type EditOnlyMap = ReadonlyMap<
  string,
  boolean | Readonly<Record<string, unknown>>
>;

const findFacetEntry = (compiled: CompiledPlugins | undefined, name: string) =>
  compiled && [...compiled.facetValues].find(([token]) => token.name === name);

const findCompDom = (component: unknown): ((ctx: any) => any) | null => {
  for (
    let cur: any = component, i = 0;
    i < 4 && (isFunction(cur) || isObj(cur));
    i++
  ) {
    if ('domSpec' in cur) return isFunction(cur.domSpec) ? cur.domSpec : null;
    cur =
      (cur as Record<string, unknown>).type ??
      (cur as Record<string, unknown>).render;
  }
  return null;
};

const getSpecTypes = (
  compiled: CompiledPlugins,
  existing: Iterable<string> | undefined
) => {
  const types = new Set<string>(['paragraph', 'p']);
  if (existing) for (const k of existing) types.add(k);
  else {
    for (const v of (findFacetEntry(compiled, 'platejs:domElementSpec')?.[1] ??
      []) as readonly ElementSpecEntry[]) {
      if (v.renderer === null) types.delete(v.type);
      else types.add(v.type);
    }
  }
  const keyToEl = new Map<string, string>();
  const add = (pk: unknown, nt: unknown) => {
    if (isString(pk)) types.add(pk);
    if (isString(nt)) {
      types.add(nt);
      if (isString(pk) && pk !== nt) keyToEl.set(pk, nt);
    }
  };
  const empty = () => ({});
  for (const s of (findFacetEntry(compiled, 'platejs:schema')?.[1] ??
    []) as ReadonlyArray<Record<string, any>>) {
    if (s.kind === 'node') add(s.pluginKey, s.node?.type);
    else if (s.kind === 'raw') {
      let raw: Record<string, unknown> | undefined;
      try {
        raw = isFunction(s.schema)
          ? s.schema({
              plugins: { blockContent: empty, inlineContent: empty },
              targetElementTypes: [],
            })
          : s.schema;
      } catch {
        // Schema builders may require runtime options unavailable during static inspection.
      }
      if (isObj(raw?.element)) add(s.pluginKey, raw.element.type);
      if (isObj(raw?.nodes)) {
        for (const k of Object.keys(raw.nodes)) types.add(k);
      }
    }
  }
  return { keyToEl, types };
};

const forEachSynthesizedComponent = (
  compiled: CompiledPlugins | undefined,
  wantElement: boolean,
  existing: Iterable<string> | undefined,
  visit: (
    entry: ComponentFacetEntry,
    tag: string | undefined,
    compDom: ((ctx: any) => any) | null
  ) => void
) => {
  const compEntries = findFacetEntry(compiled, 'platejs:component')?.[1] as
    | readonly ComponentFacetEntry[]
    | undefined;
  if (!compiled || !compEntries?.length) return;
  const { keyToEl, types } = getSpecTypes(compiled, existing);
  const last = new Map<string, ComponentFacetEntry>();
  for (const c of compEntries) {
    const type =
      c.type === c.pluginKey ? (keyToEl.get(c.pluginKey) ?? c.type) : c.type;
    last.set(type, type === c.type ? c : { ...c, type });
  }
  for (const entry of last.values()) {
    const tag = isString(entry.component) ? entry.component : undefined;
    const compDom = findCompDom(entry.component);
    if (
      (tag || compDom) &&
      (types.has(entry.type) || types.has(entry.pluginKey)) === wantElement
    ) {
      visit(entry, tag, compDom);
    }
  }
};

export function combineDomElementSpecs(
  values: readonly ElementSpecEntry[],
  compiled?: CompiledPlugins
): ReadonlyMap<string, ElementSpec> {
  const map = new Map<string, ElementSpec>();
  for (const v of values) {
    if (v.renderer === null) map.delete(v.type);
    else map.set(v.type, v.renderer);
  }
  forEachSynthesizedComponent(
    compiled,
    true,
    map.keys(),
    ({ type }, tag, compDom) => {
      const fb = map.get(type);
      map.set(
        type,
        compDom
          ? (el, path) => {
              const r = compDom({ element: el, path });
              return isObj(r) && isString(r.tag)
                ? (r as unknown as DOMElementSpecHint)
                : (fb?.(el, path) ?? { tag: tag ?? 'div' });
            }
          : () => ({ tag: tag ?? 'div' })
      );
    }
  );
  for (const [k, t] of (compiled && getPluginAliases(compiled)) ?? []) {
    const spec = map.get(k);
    if (!map.has(t) && spec) map.set(t, spec);
  }
  return map;
}

export function combineDomLeafSpecs(
  values: readonly LeafSpec[],
  compiled?: CompiledPlugins
): readonly LeafSpec[] {
  const editOnlyToken = findFacetEntry(compiled, 'platejs:editOnly')?.[0];
  const editOnlyMap =
    compiled && editOnlyToken
      ? (compiled.getFacet(editOnlyToken) as EditOnlyMap)
      : undefined;
  const out: LeafSpec[] = values.map((rawFn) => {
    const ownerKey = (rawFn as { readonly __ownerKey?: string }).__ownerKey;
    if (!ownerKey || !isFunction(rawFn)) return rawFn;
    return own((m, t, p, ro) => {
      if (ro && editOnly(editOnlyMap, ownerKey, 'render')) return {};
      const r = rawFn(m, t, p, ro);
      return r?.tags?.length === 0 && (m[ownerKey] ?? false) !== false
        ? { ...r, className: `editor-${ownerKey} ${r.className ?? ''}`.trim() }
        : r;
    }, ownerKey);
  });
  forEachSynthesizedComponent(
    compiled,
    false,
    undefined,
    ({ pluginKey }, tag, compDom) => {
      out.push(
        own((m, leaf, path, ro) => {
          if (
            (m[pluginKey] ?? false) === false ||
            (ro && editOnly(editOnlyMap, pluginKey, 'render'))
          ) {
            return {};
          }
          const r = compDom?.({ leaf, marks: m, path, text: leaf });
          return isObj(r) ? r : tag ? { tags: [tag] } : {};
        }, pluginKey)
      );
    }
  );
  return Object.freeze(out);
}
