import { editOnly } from './edit-only';
import type {
  ComponentFacetEntry,
  DOMElementSpecHint,
  DOMLeafSpecHint,
  PluginDOMConfig,
} from './facets';
import {
  type CompiledPlugins,
  getFacetByName,
  getPluginAliases,
  own,
} from './plugin-core';
import { isFunction, isObj, isString } from './plugin-utils';
import { sanitizeTag } from './render-spec';
import { VOID_TAGS_RE } from './render-spec-lite';
import type { ElementNode, Path, TextNode } from './types';

type ElSpec = NonNullable<PluginDOMConfig['element']>;
type LeafSpec = NonNullable<PluginDOMConfig['leaf']>;
type ElSpecEntry = { readonly renderer: ElSpec | null; readonly type: string };
type EoMap = ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>;
const facetEntry = (c: CompiledPlugins | undefined, name: string) =>
  c && [...c.facetValues].find(([t]) => t.name === `platejs:${name}`);
const findCompDom = (comp: unknown): ((ctx: any) => any) | null => {
  let cur = comp;
  for (let i = 0; i < 4 && (isFunction(cur) || isObj(cur)); i += 1) {
    if ('domSpec' in cur) return isFunction(cur.domSpec) ? cur.domSpec : null;
    cur =
      (cur as Record<string, unknown>).type ??
      (cur as Record<string, unknown>).render;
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
  if (!compiled) return;
  const comps: ComponentFacetEntry[] = [
    ...((facetEntry(compiled, 'component')?.[1] as
      | readonly ComponentFacetEntry[]
      | undefined) ?? []),
  ];
  for (const key of compiled.pluginOrder) {
    const opts = compiled.pluginOptions.get(key);
    if (opts?.component != null) {
      comps.push({
        component: opts.component,
        pluginKey: key,
        type: isString(opts.type) ? opts.type : key,
      });
    }
  }
  if (!comps.length) return;
  const types = new Set(['paragraph', 'p', ...(existing ?? [])]);
  if (!existing) {
    for (const v of (facetEntry(compiled, 'domElementSpec')?.[1] ??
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
  for (const s of (facetEntry(compiled, 'schema')?.[1] ?? []) as ReadonlyArray<
    Record<string, any>
  >) {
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
        // Ignore builders that require runtime options during static inspection.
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
  const tok = facetEntry(compiled, 'editOnly')?.[0];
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

const AUTHORED_LEAF_RE = /^data-editor-authored-/i;
const COMMENT_LEAF_RE = /^data-comment(?:-ids?|-active)?$/i;

export function applyWrapNodeChildren(
  spec: DOMElementSpecHint,
  node: ElementNode,
  path: Path,
  plugins: CompiledPlugins | undefined,
  editor: unknown,
  readOnly: boolean
): DOMElementSpecHint {
  if (editor === undefined) return spec;
  const wrapSlots = getFacetByName<
    ReadonlyMap<
      string,
      ReadonlyArray<{ readonly component: unknown; readonly pluginKey: string }>
    >
  >(plugins, 'platejs:slot')?.get('wrapNodeChildren');
  if (!wrapSlots?.length) return spec;
  const eoMap = getFacetByName<EoMap>(plugins, 'platejs:editOnly');
  let wrappers:
    | Array<NonNullable<DOMElementSpecHint['wrappers']>[number]>
    | undefined;
  for (let i = wrapSlots.length - 1; i >= 0; i -= 1) {
    const { component, pluginKey } = wrapSlots[i];
    const fn =
      !(readOnly && pluginKey && editOnly(eoMap, pluginKey, 'slots')) &&
      (component as { readonly domSpec?: unknown } | undefined)?.domSpec;
    if (!isFunction(fn)) continue;
    try {
      const res = fn({ editor, element: node, path });
      if (Array.isArray(res)) {
        for (const w of res) {
          if (isObj(w) && isString(w.tag)) {
            (wrappers ??= spec.wrappers ? [...spec.wrappers] : []).push(
              w as unknown as NonNullable<
                DOMElementSpecHint['wrappers']
              >[number]
            );
          }
        }
      }
    } catch {
      // Ignore custom wrapper errors.
    }
  }
  return wrappers ? { ...spec, wrappers } : spec;
}

export interface CustomLeafCollectorResult {
  readonly authored: Record<string, string | undefined>;
  readonly attrs: Record<string, string | undefined>;
  readonly classes: string[];
  readonly placement?: string;
  readonly style: Record<string, string | number | undefined>;
  readonly tags: Array<{
    readonly spec?: DOMLeafSpecHint;
    readonly tag: string;
  }>;
  readonly textHost?: DOMLeafSpecHint;
  readonly textKey?: string;
}

export function collectCustomLeafSpecs(
  leaf: TextNode,
  path: Path,
  readOnly: boolean,
  override: LeafSpec | undefined,
  specs: readonly LeafSpec[],
  ids: ReadonlySet<string>,
  style: Record<string, string | number | undefined>
): CustomLeafCollectorResult {
  const authored: Record<string, string | undefined> = {};
  const attrs: Record<string, string | undefined> = {};
  const classes: string[] = [];
  const tags: Array<{ readonly spec?: DOMLeafSpecHint; readonly tag: string }> =
    [];
  let textHost: DOMLeafSpecHint | undefined;
  let placement: string | undefined;
  let textKey: string | undefined;
  for (const fn of override
    ? [override, ...specs.filter((f) => f !== override)]
    : specs) {
    const spec = (
      fn as (...a: unknown[]) => DOMLeafSpecHint & {
        placement?: string;
        textHost?: DOMLeafSpecHint;
        textKey?: string;
      }
    )(leaf, leaf, path, readOnly);
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-leaf' || spec.placement === 'custom-text') {
      placement ??= spec.placement;
    }
    if (spec.textKey && !textKey) textKey = String(spec.textKey);
    const prev = tags.length;
    for (const t of spec.tags ?? []) {
      const tag = sanitizeTag(isString(t) ? t : t.tag, 'span');
      if (VOID_TAGS_RE.test(tag)) continue;
      if (tags.some((v, i) => i < prev && v.tag === tag)) continue;
      tags.push({ spec: isString(t) ? undefined : t, tag });
    }
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (v !== undefined && !(ids.size && COMMENT_LEAF_RE.test(k))) {
        (AUTHORED_LEAF_RE.test(k) ? authored : attrs)[k] = v;
      }
    }
    if (spec.className) classes.push(spec.className);
    Object.assign(style, spec.style);
  }
  return {
    attrs,
    authored,
    classes,
    placement,
    style,
    tags,
    textHost,
    textKey,
  };
}
