import { editOnly } from './edit-only';
import type {
  ComponentFacetEntry,
  DOMElementSpecHint,
  PluginDOMConfig,
} from './facets';
import { type CompiledPlugins, getPluginAliases, own } from './plugin-core';
import { isFunction, isObj, isString } from './plugin-utils';

type ElSpec = NonNullable<PluginDOMConfig['element']>;
type LeafSpec = NonNullable<PluginDOMConfig['leaf']>;
type ElSpecEntry = { readonly renderer: ElSpec | null; readonly type: string };
type EoMap = ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>;
const facetEntry = (c: CompiledPlugins | undefined, name: string) =>
  c && [...c.facetValues].find(([t]) => t.name === name);
const findCompDom = (comp: unknown): ((ctx: any) => any) | null => {
  for (
    let cur: any = comp, i = 0;
    i < 4 && (isFunction(cur) || isObj(cur));
    i += 1
  ) {
    if ('domSpec' in cur) return isFunction(cur.domSpec) ? cur.domSpec : null;
    const rec = cur as Record<string, unknown>;
    cur = rec.type ?? rec.render;
  }
  return null;
};
const forEachSynth = (
  compiled: CompiledPlugins | undefined,
  wantEl: boolean,
  existing: Iterable<string> | undefined,
  visit: (
    e: ComponentFacetEntry,
    tag: string | undefined,
    dom: ((ctx: any) => any) | null
  ) => void
) => {
  const comps = facetEntry(compiled, 'platejs:component')?.[1] as
    | readonly ComponentFacetEntry[]
    | undefined;
  if (!compiled || !comps?.length) return;
  const types = new Set(['paragraph', 'p', ...(existing ?? [])]);
  if (!existing) {
    for (const v of (facetEntry(compiled, 'platejs:domElementSpec')?.[1] ??
      []) as readonly ElSpecEntry[]) {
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
  for (const s of (facetEntry(compiled, 'platejs:schema')?.[1] ??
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
  const last = new Map<string, ComponentFacetEntry>();
  for (const c of comps) {
    const type =
      c.type === c.pluginKey ? (keyToEl.get(c.pluginKey) ?? c.type) : c.type;
    last.set(type, type === c.type ? c : { ...c, type });
  }
  for (const e of last.values()) {
    const tag = isString(e.component) ? e.component : undefined;
    const dom = findCompDom(e.component);
    if (
      (tag || dom) &&
      (types.has(e.type) || types.has(e.pluginKey)) === wantEl
    ) {
      visit(e, tag, dom);
    }
  }
};
export function combineDomElementSpecs(
  values: readonly ElSpecEntry[],
  compiled?: CompiledPlugins
): ReadonlyMap<string, ElSpec> {
  const map = new Map<string, ElSpec>();
  for (const v of values) {
    if (v.renderer === null) map.delete(v.type);
    else map.set(v.type, v.renderer);
  }
  forEachSynth(compiled, true, map.keys(), ({ type }, tag, dom) => {
    const fb = map.get(type);
    map.set(
      type,
      dom
        ? (el, path) => {
            const r = dom({ element: el, path });
            return isObj(r) && isString(r.tag)
              ? (r as unknown as DOMElementSpecHint)
              : (fb?.(el, path) ?? { tag: tag ?? 'div' });
          }
        : () => ({ tag: tag ?? 'div' })
    );
  });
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
  const tok = facetEntry(compiled, 'platejs:editOnly')?.[0];
  const eoMap = compiled && tok ? (compiled.getFacet(tok) as EoMap) : undefined;
  const out: LeafSpec[] = values.map((fn) => {
    const k = (fn as { readonly __ownerKey?: string }).__ownerKey;
    if (!k || !isFunction(fn)) return fn;
    return own((m, t, p, ro) => {
      if (ro && editOnly(eoMap, k, 'render')) return {};
      const r = fn(m, t, p, ro);
      return r?.tags?.length === 0 && (m[k] ?? false) !== false
        ? { ...r, className: `editor-${k} ${r.className ?? ''}`.trim() }
        : r;
    }, k);
  });
  forEachSynth(compiled, false, undefined, ({ pluginKey: pk }, tag, dom) => {
    out.push(
      own((m, leaf, path, ro) => {
        if (
          (m[pk] ?? false) === false ||
          (ro && editOnly(eoMap, pk, 'render'))
        ) {
          return {};
        }
        const r = dom?.({ leaf, marks: m, path, text: leaf });
        return isObj(r) ? r : tag ? { tags: [tag] } : {};
      }, pk)
    );
  });
  return Object.freeze(out);
}
