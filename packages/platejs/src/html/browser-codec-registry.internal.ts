import {
  type CompiledPlugins,
  type CompiledSchema,
  compilePlugins,
  type Editor,
  formatFacet,
  getPluginStore,
  type Plugin,
  pluginOptions,
  pluginStoreFacet,
  schemaFacet,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import {
  asFn,
  ga,
  KNOWN_DECODE_KEYS,
  readAttrs,
} from './browser-codec-shared.internal';
import {
  matchesSingleHtmlRule,
  parseStyleDeclarations as parseCss,
} from './html-parse';
import type { HtmlParseOptions } from './types';

export interface Rule {
  readonly className?: string;
  readonly nodeNames?: readonly string[];
  readonly style?: Readonly<Record<string, string>>;
  readonly styles?: Readonly<Record<string, string>>;
  readonly tag?: string | readonly string[];
  readonly tags?: readonly string[];
}

export interface Codec {
  readonly continuation?: (c: Record<string, unknown>) => unknown;
  readonly createsElement?: boolean;
  readonly decode?: (c: Record<string, unknown>) => unknown;
  readonly decodeOnly?: boolean;
  readonly deserialize?: (e: unknown, c: Record<string, unknown>) => unknown;
  readonly encode?: (c: Record<string, unknown>) => unknown;
  readonly isBlockOnly?: boolean;
  readonly isInline?: boolean;
  readonly isMarkableVoid?: boolean;
  readonly isVoid?: boolean;
  readonly kind: 'e' | 'm' | 'p';
  readonly match: readonly Rule[];
  readonly order: number;
  readonly pluginKey: string;
  readonly pluginState?: unknown;
  readonly prepareDocument?: (c: { readonly document: unknown }) => void;
  readonly priority: number;
  readonly propKey: string;
  readonly serialize?: (
    n: unknown,
    ctx?: Readonly<{ childrenHtml?: string }>
  ) => string;
}

export interface ResolvedCodecs {
  readonly admitsIframe: boolean;
  readonly admitsMathml: boolean;
  readonly all: readonly Codec[];
  readonly elByTag: ReadonlyMap<string, readonly Codec[]>;
  readonly elWild: readonly Codec[];
  readonly hasDecodePlugins: boolean;
  readonly hasStores: boolean;
  readonly imageType?: 'image' | 'img';
  readonly known: ReadonlySet<string>;
  readonly linkSchemes?: readonly string[];
  readonly useH: boolean;
  readonly useTableRow: boolean;
  readonly useTableSchema: boolean;
}

const RAW_PLUGINS_CACHE =
  /*#__PURE__*/
  new WeakMap<readonly Plugin[], CompiledPlugins>();

export const resolveCompiledPlugins = (
  rp: unknown
): CompiledPlugins | undefined => {
  if (
    isObj(rp) &&
    typeof rp.getFacet === 'function' &&
    rp.pluginKeys instanceof Set
  ) {
    return rp as unknown as CompiledPlugins;
  }
  if (!Array.isArray(rp) || !rp.length) return undefined;
  let cp = RAW_PLUGINS_CACHE.get(rp as readonly Plugin[]);
  if (!cp) {
    cp = compilePlugins(rp as readonly Plugin[]);
    RAW_PLUGINS_CACHE.set(rp as readonly Plugin[], cp);
  }
  return cp;
};

const CODEC_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, Map<object | null, ResolvedCodecs | null>>();

const tagsOfRule = (r: Rule): readonly string[] | null => {
  const x = r.tag ?? r.tags ?? r.nodeNames;
  if (typeof x === 'string') return [x.toLowerCase()];
  if (Array.isArray(x) && x.length) return x.map((y) => y.toLowerCase());
  return null;
};

const hasTag = (rs: readonly Rule[], t: string) =>
  rs.some((r) => tagsOfRule(r)?.includes(t) ?? false);

const indexElCodecs = (all: readonly Codec[]) => {
  const elByTag = new Map<string, Codec[]>();
  const elWild: Codec[] = [];
  for (const c of all) {
    if (c.kind !== 'e' || !c.match.length) continue;
    const tags = new Set<string>();
    let wild = false;
    for (const r of c.match) {
      const ts = tagsOfRule(r);
      if (ts) for (const t of ts) tags.add(t);
      else wild = true;
    }
    if (wild) elWild.push(c);
    else {
      for (const t of tags) {
        let b = elByTag.get(t);
        if (!b) elByTag.set(t, (b = []));
        b.push(c);
      }
    }
  }
  return { elByTag, elWild };
};

export function resolveCodecs(
  opts?: Pick<HtmlParseOptions, 'schema'> & {
    readonly compiledPlugins?: CompiledPlugins;
    readonly editor?: Editor;
  }
): ResolvedCodecs | null {
  const cp = opts?.compiledPlugins ?? opts?.editor?.state.plugins ?? null;
  if (!cp) return null;
  const schema =
    (isObj(opts?.schema) &&
    (opts.schema as { nodes?: unknown }).nodes instanceof Map
      ? (opts.schema as CompiledSchema)
      : opts?.editor?.state.schema) ?? null;
  let byS = CODEC_CACHE.get(cp);
  let base = byS?.get(schema);
  if (base === undefined) {
    const seen = new Set<string>(cp.pluginKeys);
    const aliases = new Map<string, string>();
    const nodeSpecs = new Map<string, Record<string, unknown>>();
    const pKeys = new Map<string, string[]>();
    const mKeys = new Set<string>();
    for (const c of cp.getFacet(schemaFacet)) {
      if (c.kind === 'mark') mKeys.add(c.key);
      else if (c.kind === 'property') {
        const pk = c.pluginKey ?? c.key;
        pKeys.set(pk, [...(pKeys.get(pk) ?? []), c.key]);
      } else if (c.kind === 'node') {
        const nc = c as unknown as {
          def?: Record<string, unknown>;
          node?: Record<string, unknown>;
          type?: string;
        };
        const nd = nc.node ?? nc.def;
        const nt = (isString(nd?.type) ? nd.type : undefined) ?? nc.type;
        if (c.pluginKey && nt) aliases.set(c.pluginKey, nt);
        if (nt) {
          seen.add(nt);
          if (nd) nodeSpecs.set(nt, nd);
        }
      } else if (c.kind === 'raw' && isObj(c.schema)) {
        const k = c.pluginKey ?? '';
        const sc = c.schema;
        if ('mark' in sc && k) mKeys.add(k);
        if (k && isObj(sc.properties)) pKeys.set(k, Object.keys(sc.properties));
        if (isObj(sc.element)) {
          const nt = isString(sc.element.type) ? sc.element.type : k;
          if (nt) {
            if (k) aliases.set(k, nt);
            seen.add(nt);
            nodeSpecs.set(nt, sc.element);
          }
        }
        if (isObj(sc.elements)) {
          for (const [ek, ev] of Object.entries(sc.elements)) {
            seen.add(ek);
            if (isObj(ev)) nodeSpecs.set(ek, ev);
          }
        }
      }
    }
    if (schema) for (const nt of schema.nodes.keys()) seen.add(nt);
    const stores = cp.getFacet(pluginStoreFacet);
    const initOf = (k: string) => {
      const i = stores.get(k)?.initialState;
      return typeof i === 'function' ? i() : i;
    };
    const ls = initOf('link');
    const linkOpt = cp.pluginOptions.get('link') as
      | { allowedSchemes?: readonly string[] }
      | undefined;
    const linkSchemes =
      (Array.isArray(linkOpt?.allowedSchemes) && linkOpt.allowedSchemes) ||
      (isObj(ls) && Array.isArray(ls.allowedSchemes)
        ? (ls.allowedSchemes as readonly string[])
        : undefined);
    const list: Codec[] = [];
    let order = 0;
    const rawFmt = cp.facetValues.get(formatFacet) as
      | ReadonlyArray<{
          readonly codec: unknown;
          readonly format: string;
          readonly isMark?: boolean;
          readonly key: string;
        }>
      | undefined;
    const htmlEntries: Array<readonly [string, unknown, boolean?]> = rawFmt
      ? rawFmt
          .filter((e) => e.format === 'html' && e.key !== 'html')
          .map((e) => [e.key, e.codec, e.isMark] as const)
      : [...(cp.getFacet(formatFacet).get('html') ?? [])]
          .filter(([k]) => k !== 'html')
          .map(([k, v]) => [k, v, undefined] as const);
    for (const [key, re, isMarkHint] of htmlEntries) {
      for (const raw of Array.isArray(re) ? re : [re]) {
        if (!isObj(raw)) continue;
        const nt = aliases.get(key) ?? key;
        const ns = (schema?.nodes.get(nt) ?? nodeSpecs.get(nt)) as
          | {
              blockContent?: boolean;
              content?: string;
              inline?: boolean;
              markableVoid?: boolean;
              void?: boolean | string;
            }
          | undefined;
        const match = Array.isArray(raw.match)
          ? (raw.match.filter(isObj) as Rule[])
          : isObj(raw.match)
            ? [raw.match as Rule]
            : [];
        const pk =
          !ns && raw.createsElement !== true ? pKeys.get(key) : undefined;
        const kind: Codec['kind'] =
          !ns && raw.createsElement !== true
            ? isMarkHint || raw.__isMark || mKeys.has(key)
              ? 'm'
              : pk
                ? 'p'
                : 'e'
            : 'e';
        const propKey =
          kind === 'm'
            ? (isString(raw.__key) && raw.__key) || key
            : kind === 'p'
              ? pk && pk.length === 1
                ? pk[0]
                : key
              : nt;
        order += 1;
        list.push({
          continuation: asFn<Codec['continuation']>(raw.continuation),
          createsElement:
            kind === 'e' &&
            raw.createsElement === true &&
            (Boolean(pKeys.get(key)) || !ns),
          decode: asFn<Codec['decode']>(raw.decode),
          decodeOnly: raw.decodeOnly === true,
          deserialize: asFn<Codec['deserialize']>(raw.deserialize),
          encode: asFn<Codec['encode']>(raw.encode),
          isBlockOnly: Boolean(
            ns &&
            !ns.inline &&
            ns.void !== 'inline' &&
            !ns.void &&
            (ns.blockContent ||
              (ns.content && !/(?:inline|text)/.test(ns.content)))
          ),
          isInline: Boolean(
            ns?.inline ||
            ns?.void === 'inline' ||
            ns?.void === 'markable-inline'
          ),
          isMarkableVoid: Boolean(
            ns?.void === 'markable-inline' || ns?.markableVoid
          ),
          isVoid: Boolean(ns?.void),
          kind,
          match,
          order,
          pluginKey: key,
          pluginState: initOf(key),
          prepareDocument: asFn<Codec['prepareDocument']>(raw.prepareDocument),
          priority:
            typeof raw.priority === 'number' && Number.isFinite(raw.priority)
              ? raw.priority
              : 0,
          propKey,
          serialize: asFn<Codec['serialize']>(raw.serialize),
        });
      }
    }
    if (!list.length && ![...seen].some((k) => KNOWN_DECODE_KEYS.has(k))) {
      base = null;
    } else {
      const all = list.sort(
        (a, b) => b.priority - a.priority || a.order - b.order
      );
      base = {
        admitsIframe:
          seen.has('mediaEmbed') ||
          all.some((c) => c.kind === 'e' && hasTag(c.match, 'iframe')),
        admitsMathml: all.some(
          (c) => c.kind === 'e' && hasTag(c.match, 'math')
        ),
        all,
        ...indexElCodecs(all),
        hasDecodePlugins:
          all.some((c) => c.decode || c.deserialize || c.prepareDocument) ||
          [...seen].some((k) => KNOWN_DECODE_KEYS.has(k)),
        hasStores: stores.size > 0,
        imageType: schema?.nodes.has('img')
          ? 'img'
          : schema?.nodes.has('image') || seen.has('image')
            ? 'image'
            : undefined,
        known: seen,
        linkSchemes,
        useH: seen.has('heading') && !seen.has('h1'),
        useTableRow: Boolean(
          (seen.has('tableRow') || seen.has('table')) &&
          !seen.has('tr') &&
          !schema?.nodes.has('tr')
        ),
        useTableSchema: Boolean(
          (seen.has('tableCell') || seen.has('table')) &&
          !seen.has('td') &&
          !schema?.nodes.has('td')
        ),
      };
    }
    if (!byS) {
      byS = new Map();
      CODEC_CACHE.set(cp, byS);
    }
    byS.set(schema, base);
  }
  if (!base || !opts?.editor) return base;
  const ed = opts.editor;
  let { linkSchemes } = base;
  const lo = pluginOptions<{ allowedSchemes?: readonly string[] }>(ed, 'link');
  if (Array.isArray(lo?.allowedSchemes)) linkSchemes = lo.allowedSchemes;
  try {
    const s = getPluginStore(ed, 'link').get() as
      | { allowedSchemes?: readonly string[] }
      | undefined;
    if (Array.isArray(s?.allowedSchemes)) linkSchemes = s.allowedSchemes;
  } catch {
    /* ignore */
  }
  if (!base.hasStores) {
    return linkSchemes === base.linkSchemes ? base : { ...base, linkSchemes };
  }
  const stateByKey = new Map<string, unknown>();
  for (const c of base.all) {
    if (!stateByKey.has(c.pluginKey)) {
      try {
        stateByKey.set(c.pluginKey, getPluginStore(ed, c.pluginKey).get());
      } catch {
        /* ignore */
      }
    }
  }
  let changed = false;
  const all = base.all.map((c) => {
    const s = stateByKey.get(c.pluginKey);
    if (s === undefined || s === c.pluginState) return c;
    changed = true;
    return { ...c, pluginState: s };
  });
  return changed
    ? { ...base, all, ...indexElCodecs(all), linkSchemes }
    : linkSchemes === base.linkSchemes
      ? base
      : { ...base, linkSchemes };
}

export const elCodecOf = (codecs: ResolvedCodecs | null, type: string) =>
  codecs?.all.find(
    (c) => c.kind === 'e' && c.propKey === type && (c.encode || c.serialize)
  ) ?? codecs?.all.find((c) => c.kind === 'e' && c.propKey === type);

export const matchesRules = (
  rs: readonly Rule[],
  tag: string,
  el: Element,
  attrs?: Record<string, string>
) => {
  let a = attrs;
  let css: Record<string, string> | undefined;
  return rs.some(
    (r) =>
      (!r.className ||
        (ga(el, 'class')?.split(/\s+/) ?? []).includes(r.className)) &&
      matchesSingleHtmlRule(
        r as Record<string, unknown>,
        tag,
        (a ??= readAttrs(el)),
        (css ??= a.style ? parseCss(a.style) : {})
      )
  );
};
