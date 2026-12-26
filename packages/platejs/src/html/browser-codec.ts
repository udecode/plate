import { parseHtmlToRoot } from '#html-backend-source';
import { getHtmlDocument, htmlInputSlots } from '#html-platform-source';

import {
  AuthoredPolicyPort,
  type CompiledPlugins,
  type CompiledSchema,
  compilePlugins,
  contributionFacet,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  type ElementNode,
  formatFacet,
  getPluginStore,
  hasPlugin,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  lifecycleFacet,
  type Path,
  type Plugin,
  pluginOptions,
  pluginStoreFacet,
  provide,
  schemaFacet,
  slotFacet,
  type TextNode,
  valueGet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { withParsedIds } from '../core/element-ids';
import { isObj, isString } from '../core/plugin-utils';
import {
  defaultElementSpec,
  isUnsafeCssValue,
  SAFE_ATTR_NAME_RE,
  SAFE_HTML_TAGS,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import { editorHtmlTransfers } from '../core/transfer-formats';
import { serializeAttrs } from './core-html';
import { restoreAppleConvertedSpaces } from './html-dom.internal';
import { canvasWhite, htmlInlineMarks } from './html-inline-style';
import {
  compileHtmlToNodes,
  matchesSingleHtmlRule,
  parseStyleDeclarations as parseCss,
} from './html-parse';
import { LEAF_MARK_TAGS, words } from './html-scan';
import {
  decideHtmlAttribute,
  decideSafeUrl,
  htmlTreeLocation,
  type HtmlUnsafeRemoval,
  isResourceBearingCss,
  sanitizeHtmlDom,
  unsafeContentDiagnostic,
} from './htmlSafety';
import {
  getListMarkerReader,
  indentTargetTypes,
  listKind,
  type ListMarkerReader,
  NUMBERED_ONLY_LIST_STYLES,
  num,
  resolveIndentOptions,
  setListMarkerReader,
} from './list-shared';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';
import { decodeParagraphStyle, encodeParagraphStyle } from './paragraph-style';
import { decodeHtmlTable, encodeHtmlTableNode } from './table.internal';
import type {
  HtmlApi,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';

export { compileHtmlToNodes } from './html-parse';

/** Shared semantic block table driving DOMParser decode and HTML serialization. */
export const SEMANTIC_BLOCK_RULES: ReadonlyArray<
  Readonly<{ tag: string; type: string; void?: true }>
> = [
  { tag: 'p', type: 'paragraph' },
  { tag: 'blockquote', type: 'blockquote' },
  { tag: 'pre', type: 'codeBlock' },
  { tag: 'hr', type: 'horizontalRule', void: true },
  { tag: 'details', type: 'details' },
  { tag: 'summary', type: 'summary' },
  { tag: 'table', type: 'table' },
  { tag: 'tr', type: 'tableRow' },
  { tag: 'td', type: 'tableCell' },
  { tag: 'th', type: 'tableCell' },
  { tag: 'img', type: 'image', void: true },
];

const A = 'data-editor-html-';
const PROJ_ERR =
  'Exporting a document with suggestions requires projection "accepted" or "proposed".';
const DEF_LIM: HtmlParseLimits = {
  maxBytes: 5 * 1024 * 1024,
  maxDepth: 256,
  maxNodes: 100_000,
};
const SHARED_KEYS =
  'backgroundColor bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading horizontalRule image indent italic kbd lineHeight link list pageFlow paragraphBorder paragraphShading script strikethrough table tableCell textAlign underline';
const BUILTIN_KEYS =
  /*#__PURE__*/
  words(`${SHARED_KEYS} align blockquote paragraph summary tableRow`);
const KNOWN_DECODE_KEYS =
  /*#__PURE__*/
  words(`${SHARED_KEYS} highlight hr mediaEmbed`);
const INLINE_TAGS =
  /*#__PURE__*/
  words(
    'a abbr b bdi bdo br button cite code data datalist del dfn em font i img input ins kbd label mark noscript q rp rt ruby s samp slot small span strike strong sub sup time u var wbr'
  );
const MARK_TAG: Record<string, string> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  kbd: 'kbd',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  u: 'underline',
};
const STYLE_MARKS = [
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
] as const;
const PX_UNIT: Record<string, number> = {
  cm: 96 / 2.54,
  em: 16,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
  rem: 16,
};
const MONO_RE = /^(?:['"]?)(?:consolas|courier\s+new|monospace)\b/i;
const CONTENT_SYM = Symbol('editor.html.content');
const NOOP = () => {};
const byteLen = (s: string) => new TextEncoder().encode(s).length;

const assertOpts = (o: unknown) => {
  if (o !== undefined && (!isObj(o) || Array.isArray(o))) {
    throw new TypeError('HTML options must be an object.');
  }
};
const resPolicy = (p?: 'allow' | 'reject'): 'allow' | 'reject' => {
  if (p !== undefined && p !== 'allow' && p !== 'reject') {
    throw new TypeError('Invalid lossPolicy.');
  }
  return p ?? 'reject';
};
const resLimits = (o?: Partial<HtmlParseLimits>): HtmlParseLimits => {
  if (o === undefined) return DEF_LIM;
  if (!isObj(o) || Array.isArray(o)) {
    throw new TypeError('Invalid HTML limits.');
  }
  const r: Record<string, number> = { ...DEF_LIM };
  for (const k of ['maxBytes', 'maxDepth', 'maxNodes'] as const) {
    const v = o[k];
    if (v !== undefined) {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) {
        throw new TypeError(`Invalid limit ${k}.`);
      }
      r[k] = v;
    }
  }
  return r as unknown as HtmlParseLimits;
};
const partErrs = <
  T extends Readonly<{ severity: 'error' | 'info' | 'warning' }>,
>(
  ds: readonly T[]
) => {
  const e = ds.filter((d) => d.severity === 'error');
  return e.length
    ? ([
        ...e,
        ...ds.filter((d) => d.severity !== 'error'),
      ] as unknown as readonly [Extract<T, { severity: 'error' }>, ...T[]])
    : null;
};

const leaf = (text = ''): TextNode => ({ text });
const emptyP = (): ElementNode => ({ children: [leaf()], type: 'paragraph' });
const nonEmpty = (c: readonly Descendant[]): Descendant[] =>
  c.length ? [...c] : [leaf()];
const hasIndent = (n: Descendant) =>
  isElementNode(n) &&
  (n.indent !== undefined ||
    n.indentStart !== undefined ||
    n.indentEnd !== undefined ||
    n.firstLineIndent !== undefined ||
    n.listType !== undefined);
const plainOf = (n: Descendant): string =>
  isTextNode(n) ? n.text : n.children.map(plainOf).join('');
const ga = (e: Element, k: string) => e.getAttribute(k);
const cssOf = (e: Element) => {
  const s = ga(e, 'style');
  return s ? parseCss(s) : {};
};
const posNum = (v?: string | null) => {
  const n = v ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const safeInt = (v?: string | null) => {
  const n = v != null && v !== '' ? Number(v) : Number.NaN;
  return Number.isSafeInteger(n) ? n : undefined;
};
const tagOf = (e: Element) => (e.localName || e.tagName || '').toLowerCase();
const isEl = (n: Node): n is Element => n.nodeType === 1;
const isTxt = (n: Node): n is Text => n.nodeType === 3;
const isWs = (n: Node) => isTxt(n) && !(n.nodeValue ?? '').trim();
const asFn = <T>(v: unknown) =>
  typeof v === 'function' ? (v as T) : undefined;
const flattenCols = (ns: readonly Descendant[]): Descendant[] =>
  ns.flatMap((n) =>
    !isElementNode(n)
      ? [n]
      : n.type === 'columnGroup'
        ? n.children.flatMap((c) =>
            isElementNode(c) && c.type === 'column'
              ? flattenCols(c.children)
              : flattenCols([c])
          )
        : [{ ...n, children: flattenCols(n.children) }]
  );

const mergeLeaves = (list: readonly Descendant[]): Descendant[] => {
  const out: Descendant[] = [];
  for (const n of list) {
    const p = out.at(-1);
    if (isTextNode(n) && p && isTextNode(p)) {
      const ks = Object.keys(p);
      if (
        ks.length === Object.keys(n).length &&
        ks.every((k) => k === 'text' || p[k] === n[k])
      ) {
        out[out.length - 1] = { ...p, text: p.text + n.text };
        continue;
      }
    }
    out.push(n);
  }
  return out;
};

const readAttrs = (el: Element) =>
  Object.fromEntries(
    Array.from(el.attributes, (a) => [a.name.toLowerCase(), a.value])
  );
const wrapEl = (el: Element): Element =>
  new Proxy(el, {
    get(t, p) {
      if (p === 'children') return Array.from(t.children, wrapEl);
      if (p === 'attributes') return readAttrs(t);
      if (p === 'style') {
        const css = cssOf(t);
        const o: Record<string, unknown> = {
          getPropertyValue: (k: string) => css[k.toLowerCase()] ?? '',
        };
        for (const [k, v] of Object.entries(css)) {
          o[k] = v;
          o[k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
        }
        return o;
      }
      const v = Reflect.get(t, p, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });

interface Rule {
  readonly className?: string;
  readonly nodeNames?: readonly string[];
  readonly style?: Readonly<Record<string, string>>;
  readonly styles?: Readonly<Record<string, string>>;
  readonly tag?: string | readonly string[];
  readonly tags?: readonly string[];
}
interface Codec {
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
interface ResolvedCodecs {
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

function resolveCodecs(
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
          schema &&
          (schema.nodes.has('tableRow') || schema.nodes.has('table')) &&
          !schema.nodes.has('tr')
        ),
        useTableSchema: Boolean(schema && seen.has('tableCell')),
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

const elCodecOf = (codecs: ResolvedCodecs | null, type: string) =>
  codecs?.all.find(
    (c) => c.kind === 'e' && c.propKey === type && (c.encode || c.serialize)
  ) ?? codecs?.all.find((c) => c.kind === 'e' && c.propKey === type);

const matchesRules = (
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

class RootHtml {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }
}

const fmtAttrs = (
  tag: string,
  raw?: Readonly<Record<string, unknown>>,
  opts?: {
    className?: string;
    onUnsafe?: (r: HtmlUnsafeRemoval) => void;
    style?: unknown;
    useCore?: boolean;
  }
) => {
  const attrs: Record<string, string> = {};
  const prot: Record<string, string> = {};
  const bools: string[] = [];
  const st: Record<string, string> = {};
  const addCss = (s: string) => {
    for (const [k, v] of Object.entries(parseCss(s))) {
      if (!isUnsafeCssValue(v)) st[k] = v;
    }
  };
  if (isObj(raw) && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (
        v == null ||
        v === false ||
        !isSafeObjectKey(k) ||
        !SAFE_ATTR_NAME_RE.test(k)
      ) {
        continue;
      }
      const l = k.toLowerCase();
      const s = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
      const d = decideHtmlAttribute(tag, k, s);
      if (d && 'removal' in d) {
        opts?.onUnsafe?.(d.removal);
        if (l === 'style' && d.safeStyle) addCss(d.safeStyle);
        continue;
      }
      if (v === true) {
        bools.push(k);
        continue;
      }
      if (l === 'style') addCss(s);
      else if (
        opts?.useCore &&
        (l.startsWith(A) ||
          l === 'data-editor-keep-with-next' ||
          l === 'data-bookmark')
      ) {
        prot[k] = s;
      } else attrs[k] = s;
    }
  }
  if (isString(opts?.style) && opts.style) {
    if (isResourceBearingCss(opts.style)) {
      const d = decideHtmlAttribute(tag, 'style', opts.style);
      if (d && 'removal' in d) {
        opts?.onUnsafe?.(d.removal);
        if (d.safeStyle) addCss(d.safeStyle);
      }
    } else {
      const safe = sanitizeStyleString(opts.style);
      if (safe) addCss(safe);
    }
  } else if (isObj(opts?.style) && !Array.isArray(opts.style)) {
    for (const [k, v] of Object.entries(opts.style)) {
      if (
        (typeof v === 'string' || typeof v === 'number') &&
        v !== '' &&
        !isUnsafeCssValue(String(v))
      ) {
        st[k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)] = String(v);
      }
    }
  }
  const boolStr = bools.length
    ? bools
        .sort()
        .map((k) => ` ${k}`)
        .join('')
    : '';
  if (opts?.useCore) {
    return `${boolStr}${serializeAttrs(
      attrs,
      opts.className,
      Object.keys(st).length ? st : undefined,
      Object.keys(prot).length ? prot : undefined
    )}`;
  }
  if (opts?.className) attrs.class = opts.className;
  const css = Object.entries(st)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
  if (css) attrs.style = css;
  return `${boolStr}${Object.keys(attrs)
    .sort()
    .map((k) => ` ${k}="${escapeHtmlAttr(attrs[k])}"`)
    .join('')}`;
};

const renderDesc = (
  desc: unknown,
  kids: string,
  opts?: {
    defaultTag?: string;
    extra?: Record<string, boolean | string | undefined>;
    onUnsafe?: (r: HtmlUnsafeRemoval) => void;
  }
): string => {
  if (desc == null || desc === false) return '';
  if (desc === CONTENT_SYM) return kids;
  if (desc instanceof RootHtml) return desc.html;
  if (typeof desc === 'string') return escapeHtmlText(desc);
  const sub = opts?.extra ? { ...opts, extra: undefined } : opts;
  if (Array.isArray(desc)) {
    return desc.map((x) => renderDesc(x, kids, sub)).join('');
  }
  if (!isObj(desc)) return '';
  if (isString(desc.text) && !isString(desc.tag)) {
    return escapeHtmlText(desc.text);
  }
  const tag = (
    isString(desc.tag) && desc.tag ? desc.tag : opts?.defaultTag
  )?.toLowerCase();
  if (!tag || !SAFE_HTML_TAGS.has(tag)) {
    return desc.children === CONTENT_SYM ? kids : '';
  }
  const rawA = desc.attributes ?? desc.attrs;
  const attrs = fmtAttrs(
    tag,
    { ...opts?.extra, ...(isObj(rawA) ? rawA : {}) },
    {
      className: isString(desc.className) ? desc.className : undefined,
      onUnsafe: opts?.onUnsafe,
      style: desc.style,
      useCore: true,
    }
  );
  return VOID_TAGS.has(tag)
    ? `<${tag}${attrs}>`
    : `<${tag}${attrs}>${desc.children === undefined ? (opts?.defaultTag ? kids : '') : renderDesc(desc.children, kids, sub)}</${tag}>`;
};

const stripLiCheckbox = (listTag: string, li: Element) => {
  if (/^(?:true|false)$/.test(ga(li, `${A}checked`) ?? '')) return;
  const cb = li.querySelector('input[type="checkbox"],.checkbox');
  let state: boolean | undefined;
  if (cb && !cb.closest('ul,ol')?.isSameNode(li) && cb.closest('li') === li) {
    state =
      tagOf(cb) === 'input'
        ? cb.hasAttribute('checked')
        : (ga(cb, 'class')?.split(/\s+/).includes('checkbox-on') ?? false);
    const nx = cb.nextSibling;
    cb.remove();
    if (tagOf(cb) === 'input' && nx && isTxt(nx)) {
      nx.nodeValue = (nx.nodeValue ?? '').replace(/^\s+/, '');
    }
  } else if (listTag === 'ul') {
    const findTxt = (p: Element): Text | null => {
      for (let c = p.firstChild; c; c = c.nextSibling) {
        if (isTxt(c)) {
          if ((c.nodeValue ?? '').trim()) return c;
        } else if (isEl(c) && /^(?:p|div|span|label)$/.test(tagOf(c))) {
          const f = findTxt(c);
          if (f) return f;
        } else if (isEl(c)) return null;
      }
      return null;
    };
    const t = findTxt(li);
    const m = t ? /^\s*\[([ xX])\](?:\s+|$)/.exec(t.nodeValue ?? '') : null;
    if (t && m) {
      state = m[1].toLowerCase() === 'x';
      t.nodeValue = (t.nodeValue ?? '').slice(m[0].length);
    }
  }
  if (state !== undefined) {
    li.setAttribute(`${A}checked`, String(state));
    li.setAttribute(`${A}list-type`, 'task');
  }
};

const hasShadeBg = (css: Readonly<Record<string, string>>) => {
  const bg = (css['background-color'] ?? css.background ?? '')
    .trim()
    .toLowerCase();
  return Boolean(
    bg && !/^(?:transparent|none|initial|unset)$/.test(bg) && !canvasWhite(bg)
  );
};

const normalizeInlineVoidSpacers = (
  children: readonly Descendant[]
): Descendant[] => {
  const merged = mergeLeaves(children);
  if (!merged.length) return [leaf()];
  const out: Descendant[] = [];
  for (const child of merged) {
    const prev = out.at(-1);
    if (isElementNode(child)) {
      if (!prev || isElementNode(prev)) out.push(leaf());
      out.push(child);
    } else out.push(child);
  }
  if (isElementNode(out.at(-1))) out.push(leaf());
  return out;
};

const decodePreBlock = (
  cur: Element,
  listProps?: Record<string, unknown>
): ElementNode => {
  const codeEl = cur.querySelector('code');
  const langOf = (e: Element) =>
    ga(e, `${A}language`) ||
    ga(e, 'data-lang') ||
    ga(e, 'class')?.match(/(?:^|\s)language-([^\s]+)/)?.[1] ||
    undefined;
  const language = langOf(cur) ?? (codeEl ? langOf(codeEl) : undefined);
  const meta = ga(cur, `${A}code-meta`);
  let text = '';
  const walk = (p: Node) => {
    for (let c = p.firstChild; c; c = c.nextSibling) {
      if (isTxt(c)) text += c.nodeValue ?? '';
      else if (isEl(c)) {
        const t = tagOf(c);
        if (t === 'select' || t === 'button') continue;
        if (t === 'br') text += '\n';
        else {
          const sep = /^(?:div|h[1-6]|li|p)$/.test(t);
          if (sep && text && !text.endsWith('\n')) text += '\n';
          walk(c);
          if (sep && c.nextSibling && !text.endsWith('\n')) text += '\n';
        }
      }
    }
  };
  walk(cur);
  text = text.replace(/\r\n?/g, '\n');
  const tr = safeInt(ga(cur, `${A}code-trailing-newlines`));
  if (tr && tr > 0) {
    const ct = text.match(/\n+$/)?.[0].length ?? 0;
    if (ct < tr) text += '\n'.repeat(tr - ct);
  }
  return {
    ...listProps,
    ...(language && { language }),
    ...(meta && { meta }),
    children: [leaf(text)],
    type: 'codeBlock',
  };
};

type ParseHtmlResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      inlineOnly: boolean;
      nodes: Descendant[];
      ok: true;
      roots?: Readonly<Record<string, readonly Descendant[]>>;
      skippedPlainTextMatch?: boolean;
    }>;

export function parseHtmlInternal(
  source: string,
  kind: 'document' | 'slice',
  options?: HtmlParseOptions & {
    readonly compiledPlugins?: CompiledPlugins;
    readonly editor?: Editor;
    readonly skipMaxBytes?: boolean;
    readonly transferSnapshot?: {
      readonly files?: unknown;
      readonly getData: (t: string) => string;
      readonly types: readonly string[];
    };
  }
): ParseHtmlResult {
  assertOpts(options);
  const policy = resPolicy(options?.lossPolicy);
  const limits = resLimits(options?.limits);
  const codecs = resolveCodecs(options);
  const known = codecs && codecs.hasDecodePlugins ? codecs.known : BUILTIN_KEYS;
  const snap = options?.transferSnapshot;
  const isClip = Boolean(snap);
  const admitsMathml = codecs?.admitsMathml ?? false;
  const allowUploadBlobs = Boolean(
    codecs?.known.has('upload') &&
    options?.editor?.getPort(AuthoredPolicyPort)?.getMode() !== 'suggesting'
  );
  const bareTable =
    kind === 'document' &&
    /^\s*<(?:tr|td|th|thead|tbody|tfoot)\b/i.test(source);
  const parseSrc = bareTable ? `<table>${source}</table>` : source;
  const skipPlain =
    snap && snap.getData('text/html') === source
      ? snap.getData('text/plain') || undefined
      : undefined;
  const fullDocument =
    kind === 'slice' &&
    /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html\b/i.test(source);
  const parsed = parseHtmlToRoot(
    parseSrc,
    fullDocument ? 'document' : kind,
    () => {
      const host = getHtmlDocument();
      return host
        ? (host.implementation?.createHTMLDocument?.('') ?? host)
        : undefined;
    },
    {
      admitsMathml,
      allowUploadBlobs,
      limits,
      skipMaxBytes: options?.skipMaxBytes,
      skipWhenPlainTextEquals: skipPlain,
    }
  );
  if (!parsed.ok) {
    return { diagnostics: parsed.diagnostics, ok: false };
  }
  if (parsed.skippedPlainTextMatch) {
    return {
      diagnostics: [],
      inlineOnly: false,
      nodes: [],
      ok: true,
      skippedPlainTextMatch: true,
    };
  }
  const diagnostics: HtmlDiagnostic[] = [];
  for (const d of parsed.diagnostics) {
    if (d.code === 'html-parser-recovery') continue;
    if (
      policy === 'reject' &&
      d.code === 'html-unsafe-content' &&
      d.impact === 'lossy' &&
      d.action === 'removed'
    ) {
      diagnostics.push({ ...d, severity: 'error' });
    } else {
      diagnostics.push(d);
    }
  }
  const { root } = parsed;
  const doc = root.ownerDocument;
  const repSan = (base: Element) => (el: Element, r: HtmlUnsafeRemoval) =>
    diagnostics.push(
      unsafeContentDiagnostic(r, { source: htmlTreeLocation(base, el) }, policy)
    );
  if (kind === 'slice') restoreAppleConvertedSpaces(root, source);
  if (snap) prepareNotionClipboardHtml(root, snap);
  if (codecs && doc) {
    let prepped = false;
    const seenPrep = new Set<unknown>();
    for (const c of codecs.all) {
      const fn = c.prepareDocument;
      if (!fn) continue;
      const key = String(fn);
      if (seenPrep.has(fn) || seenPrep.has(key)) continue;
      seenPrep.add(fn);
      seenPrep.add(key);
      prepped = true;
      try {
        fn({ document: doc });
      } catch {
        /* ignore */
      }
    }
    if (prepped) {
      sanitizeHtmlDom(root, repSan(root), { admitsMathml, allowUploadBlobs });
    }
  }

  let seq = 0;
  const ed = options?.editor;
  const hasList = known.has('list');
  const hasInd = known.has('indent');
  const indOpts = ed ? (pluginOptions(ed, 'indent') ?? {}) : {};
  const listOpts = ed ? (pluginOptions(ed, 'list') ?? {}) : {};
  const contTargets = new Set(
    indentTargetTypes(indOpts.targetPlugins ? indOpts : listOpts)
  );
  const listTargets = new Set(indentTargetTypes(listOpts));
  if (!Array.isArray(listOpts.targetPlugins)) listTargets.add('image');
  const { indentMax, offset, unit } = resolveIndentOptions(indOpts);
  const resolveMarker = ed ? getListMarkerReader(ed) : undefined;
  const remapped = new Map<string, string>();
  const nextId = () => {
    seq += 1;
    return `list_${seq}`;
  };
  const resId = (raw: string | null | undefined, fb: string) => {
    if (!raw) return fb;
    let id = remapped.get(raw);
    if (!id) {
      id = nextId();
      remapped.set(raw, id);
    }
    return id;
  };
  const cssLen = (v?: string) => {
    const m = v?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    const n = m
      ? (Number(m[1]) * (PX_UNIT[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
        (PX_UNIT[unit] ?? 1)
      : 0;
    return Number.isFinite(n) ? n : 0;
  };
  const docs = /docs-internal-guid/i.test(source);
  const roots: Record<string, Descendant[]> = {};
  let droppedEl = false;
  let sawBlock = false;

  const pushLoss = (
    owner: string,
    lKind: 'attribute' | 'element' | 'style',
    message: string,
    opts?: {
      action?: 'dropped' | 'replaced' | 'unwrapped';
      attribute?: string;
      tag?: string;
    }
  ) => {
    diagnostics.push({
      action: opts?.action ?? 'dropped',
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind: lKind,
      message,
      owner,
      phase: 'parse',
      severity:
        policy === 'reject' && lKind === 'element' ? 'error' : 'warning',
      ...(opts?.tag || opts?.attribute
        ? {
            source: {
              kind: 'tree' as const,
              path: [],
              ...(opts.attribute && { attribute: opts.attribute }),
              ...(opts.tag && { tag: opts.tag }),
            },
          }
        : {}),
    });
  };
  const matchEl = (el: Element, tag: string) => {
    if (!codecs) return undefined;
    const byTag = codecs.elByTag.get(tag);
    if (!byTag && !codecs.elWild.length) return undefined;
    const list =
      byTag && codecs.elWild.length
        ? [...byTag, ...codecs.elWild].sort(
            (a, b) => b.priority - a.priority || a.order - b.order
          )
        : (byTag ?? codecs.elWild);
    return list.find((c) => matchesRules(c.match, tag, el));
  };
  const isInlineDom = (n: Node): boolean => {
    if (isTxt(n)) return true;
    if (!isEl(n)) return false;
    const t = tagOf(n);
    const m = matchEl(n, t);
    return m ? Boolean(m.isInline) : INLINE_TAGS.has(t) || t.includes('-');
  };
  const hasBlockDesc = (el: Element): boolean => {
    for (let c = el.firstChild; c; c = c.nextSibling) {
      if (!isEl(c)) continue;
      const m = matchEl(c, tagOf(c));
      if (m) {
        if (!m.isInline) return true;
        if (m.isVoid) continue;
      } else if (!isInlineDom(c)) return true;
      if (hasBlockDesc(c)) return true;
    }
    return false;
  };
  const nextWsPre = (el: Element, prev: boolean) => {
    const ws = cssOf(el)['white-space']?.trim().toLowerCase();
    return ws ? ws.startsWith('pre') : prev;
  };
  const checkUnknownHtmlAttrs = (el: Element, tag: string) => {
    const okAttr = (a: string) =>
      (hasList && /^data-editor-html-(?:list-|checked$)/.test(a)) ||
      (hasInd && /^data-editor-html-indent(?:-start)?$/.test(a)) ||
      (known.has('paragraphBorder') &&
        /^data-editor-html-paragraph-border-(?:between|stroke)$/.test(a)) ||
      (known.has('lineHeight') &&
        /^data-editor-html-space-(?:before|after)$/.test(a)) ||
      (known.has('columnGroup') &&
        /^data-editor-html-column(?:-group|-width)?$/.test(a));
    for (const a of el.getAttributeNames()) {
      if (a.startsWith(A) && !okAttr(a)) {
        pushLoss(
          'core:html',
          'attribute',
          `No HTML mapping represents attribute "${a}" on <${tag}>; it was omitted.`,
          { attribute: a, tag }
        );
      }
    }
  };

  const isOnlyBrOrWs = (ns: readonly Node[]) =>
    ns.every((n) => (isEl(n) && tagOf(n) === 'br') || isWs(n));
  const forEachCodec = (
    k: 'm' | 'p',
    el: Element,
    tag: string,
    cb: (c: Codec, value: unknown) => void
  ) => {
    if (!codecs) return;
    let attrs: Record<string, string> | undefined;
    for (const c of codecs.all) {
      if (
        c.kind !== k ||
        (!c.decode && !c.deserialize) ||
        !matchesRules(c.match, tag, el, (attrs ??= readAttrs(el)))
      ) {
        continue;
      }
      try {
        const w = wrapEl(el);
        const v = c.decode
          ? c.decode({
              element: w,
              html: source,
              pluginState: c.pluginState,
              preserve: NOOP,
              tag,
            })
          : c.deserialize?.(w, { html: source, tag });
        cb(c, v);
      } catch {
        /* ignore */
      }
    }
  };

  type DState = {
    inCode: boolean;
    inhM: Readonly<Record<string, unknown>>;
    inhW: number;
    ld: number;
    pid?: string;
    shaded: boolean;
    wsPre: boolean;
  };
  const S0: DState = {
    inCode: false,
    inhM: {},
    inhW: 400,
    ld: 1,
    shaded: false,
    wsPre:
      options?.collapseWhitespace === false ||
      (kind === 'document' && nextWsPre(root, false)),
  };

  const decodeProps = (el: Element, tag: string, incInd = true) => {
    const out: Record<string, unknown> = {};
    const rawS = ga(el, 'style');
    const css = rawS ? parseCss(rawS) : {};
    const bm = known.has('bookmark') ? ga(el, 'data-bookmark') : null;
    if (bm) out.bookmark = bm;
    const pb = ga(el, `${A}paragraph-border-between`) === 'true';
    if (tag === 'p' && (rawS || pb)) {
      Object.assign(
        out,
        decodeParagraphStyle(
          css,
          known,
          pb,
          ga(el, `${A}paragraph-border-stroke`) ?? undefined,
          isClip
        )
      );
    }
    if (known.has('lineHeight')) {
      const rawLh = css['line-height'];
      if (rawLh) {
        const m = /^([+]?(?:\d*\.\d+|\d+))(?:e([+-]?\d+))?(%|em)?$/i.exec(
          rawLh.trim()
        );
        const v = m
          ? Number(`${m[1]}e${Number(m[2] ?? 0) - (m[3] === '%' ? 2 : 0)}`)
          : 0;
        if (Number.isFinite(v) && v > 0) out.lineHeight = v;
        else {
          pushLoss(
            'lineHeight',
            'style',
            `HTML line height "${rawLh.trim()}" is not a positive number, percent or em value; it was omitted.`,
            { tag }
          );
        }
      }
      for (const [k, s, suf] of [
        ['spaceBefore', 'top', 'before'],
        ['spaceAfter', 'bottom', 'after'],
      ] as const) {
        const attrVal = ga(el, `${A}space-${suf}`);
        if (attrVal !== null) {
          const n = Number(attrVal);
          if (Number.isFinite(n) && n >= 0) out[k] = Math.min(1000, n);
          continue;
        }
        if (!docs && !hasList && rawS) {
          const m = css[`margin-${s}`]?.match(/^(\d+(?:\.\d+)?)(px|pt)$/i);
          if (m) {
            out[k] = Math.min(1000, Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1));
          }
        }
      }
    }
    if ((known.has('textAlign') || known.has('align')) && css['text-align']) {
      const rawTa = css['text-align'].trim();
      const a = rawTa.toLowerCase().replace(/^-(webkit|moz)-/, '');
      if (/^(?:left|right|center|justify|start|end)$/.test(a)) {
        if (
          !(
            isClip &&
            (css['-webkit-text-stroke-width'] ||
              css['font-variant-ligatures']) &&
            a === 'start'
          )
        ) {
          out.textAlign = a;
        }
      } else if (!/^(?:initial|inherit|unset|revert(?:-layer)?)$/.test(a)) {
        pushLoss('textAlign', 'style', `Unsupported text-align "${rawTa}".`, {
          tag,
        });
      }
    }
    if (known.has('pageFlow')) {
      const k = ga(el, 'data-editor-keep-with-next');
      if (k === 'true' || k === 'false') out.keepWithNext = k === 'true';
      else if (css['break-after'] === 'avoid') out.keepWithNext = true;
    }
    if (incInd && hasInd) {
      const rtl =
        el.closest?.('[dir]')?.getAttribute('dir')?.toLowerCase() === 'rtl';
      const margin =
        cssLen(css['margin-inline-start']) ||
        cssLen(css[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLen(css['margin-inline-end']) ||
        cssLen(css[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLen(css['text-indent']);
      const start = posNum(ga(el, `${A}indent-start`));
      const lvl =
        safeInt(ga(el, `${A}indent`) ?? ga(el, 'data-indent')) ??
        Math.round(margin / offset);
      if (start) out.indentStart = start;
      else if (Number.isSafeInteger(lvl) && lvl > 0 && indentMax > 0) {
        out.indent = Math.min(lvl, indentMax);
      }
      if (end > 0) out.indentEnd = end;
      if (line) out.firstLineIndent = line;
    }
    forEachCodec('p', el, tag, (pc, v) => {
      if (v === undefined) return;
      if (pc.match.some((r) => r.style || r.styles) && hasBlockDesc(el)) {
        pushLoss(pc.propKey, 'style', `Dropped ${pc.propKey}.`, { tag });
      } else out[pc.propKey] = v;
    });
    return out;
  };

  const extractList = (
    el: Element,
    ctx?: {
      depth: number;
      fallbackId: string;
      isFirst: boolean;
      listEl: Element;
    }
  ): Record<string, unknown> | null => {
    if (!hasList) return ctx ? decodeProps(el, 'li') : null;
    const isLi = tagOf(el) === 'li';
    const rawId =
      ga(el, `${A}list-id`) ||
      (ctx && ga(ctx.listEl, `${A}list-id`)) ||
      undefined;
    const rawType = ga(el, `${A}list-type`);
    const rawChk =
      ga(el, `${A}checked`) ?? (ctx ? ga(el, 'data-checked') : null);
    const rawSt = ga(el, `${A}list-style`);
    const cssListSt = (
      cssOf(el)['list-style-type'] ??
      (ctx ? cssOf(ctx.listEl)['list-style-type'] : undefined)
    )
      ?.trim()
      .toLowerCase();
    const validCss = cssListSt && cssListSt !== 'none' ? cssListSt : undefined;
    const rawAria = safeInt(ga(el, 'aria-level'));
    if (
      !ctx &&
      !rawType &&
      !rawId &&
      rawChk === null &&
      !el.hasAttribute(`${A}list-start`) &&
      !rawSt &&
      !(isLi && (validCss || (rawAria && rawAria > 0)))
    ) {
      return null;
    }
    const checked =
      rawChk === 'true' ? true : rawChk === 'false' ? false : undefined;
    const lt = ctx ? tagOf(ctx.listEl) : '';
    const stInf = rawSt || (isLi ? validCss : undefined);
    const listType =
      rawType === 'bulleted' || rawType === 'numbered' || rawType === 'task'
        ? rawType
        : checked !== undefined
          ? 'task'
          : lt === 'ol'
            ? 'numbered'
            : ctx
              ? 'bulleted'
              : stInf
                ? NUMBERED_ONLY_LIST_STYLES.has(stInf)
                  ? 'numbered'
                  : 'bulleted'
                : isLi && rawAria && rawAria > 0
                  ? 'bulleted'
                  : undefined;
    const hasM = Boolean(rawId || rawType || el.hasAttribute(`${A}list-start`));
    const aria = (ctx || isLi) && !hasM ? rawAria : undefined;
    const pInd =
      aria && aria > 0
        ? aria
        : (safeInt(ga(el, `${A}indent`)) ??
          (ctx ? Number(decodeProps(el, 'li').indent) : undefined));
    const olS =
      ctx && !rawId && ctx.isFirst && lt === 'ol'
        ? safeInt(ga(ctx.listEl, 'start'))
        : undefined;
    const rawLv =
      ga(el, `${A}list-levels`) ??
      (ctx && ga(ctx.listEl, `${A}list-id`) === rawId
        ? ga(ctx.listEl, `${A}list-levels`)
        : null);
    let listLevels: Record<string, unknown> | undefined;
    if (rawLv) {
      try {
        const p: unknown = JSON.parse(rawLv);
        if (isObj(p) && !Array.isArray(p)) listLevels = p;
      } catch {
        /* ignore */
      }
    }
    const cssSt = (ctx || isLi) && !hasM && !rawSt ? validCss : undefined;
    const css =
      cssSt &&
      !(listType === 'bulleted' && cssSt === 'disc') &&
      !(listType === 'numbered' && cssSt === 'decimal')
        ? cssSt
        : undefined;
    const listStyle =
      listType !== 'task'
        ? rawSt || css
        : rawSt === 'no-strikethrough'
          ? rawSt
          : undefined;
    const listStart =
      safeInt(ga(el, `${A}list-start`)) ?? (olS !== 1 ? olS : undefined);
    const listRestart = safeInt(ga(el, `${A}list-restart`));
    const indent =
      pInd && pInd > 0 ? pInd : ctx ? ctx.depth : listType ? 1 : undefined;
    const listId = ctx
      ? resId(rawId, ctx.fallbackId)
      : rawId
        ? resId(rawId, nextId())
        : undefined;
    const out: Record<string, unknown> = {
      ...(checked !== undefined && { checked }),
      ...(indent !== undefined && { indent }),
      ...(listId && { listId }),
      ...(listLevels && { listLevels }),
      ...(listRestart !== undefined && { listRestart }),
      ...(listStart !== undefined && { listStart }),
      ...(listStyle && { listStyle }),
      ...(listType && { listType }),
    };
    return ctx || Object.keys(out).length ? out : null;
  };

  const inlineStyle = (
    base: Readonly<Record<string, unknown>>,
    el: Element,
    tag: string,
    inh: number,
    hd: number,
    shaded: boolean,
    sem = true,
    inCode = false
  ) => {
    const nm: Record<string, unknown> = { ...base };
    forEachCodec('m', el, tag, (mc, v) => {
      if (v != null && v !== false) nm[mc.propKey] = v;
    });
    const raw = ga(el, 'style');
    const mt =
      sem && !(inCode && tag === 'code')
        ? (MARK_TAG[tag] ??
          (tag === 'mark' && known.has('highlight') ? 'highlight' : undefined))
        : undefined;
    if (!raw && !mt && tag !== 'sub' && tag !== 'sup') {
      const marks = { ...nm };
      if (tag === 'p' && known.has('paragraphShading')) {
        delete marks.backgroundColor;
      }
      return { computed: inh, marks, shaded };
    }
    const css = raw ? parseCss(raw) : {};
    const nextShaded =
      shaded ||
      (tag === 'p' &&
        (known.has('paragraphShading') || known.has('backgroundColor')) &&
        hasShadeBg(css));
    const res = htmlInlineMarks(nm, tag, mt, css, known, {
      clipboard: isClip,
      docs,
      heading: hd,
      inherited: inh,
      shaded: nextShaded,
      tab: ga(el, 'class')?.split(/\s+/).includes('Apple-tab-span') ?? false,
    });
    if (
      isClip &&
      !docs &&
      base.backgroundColor &&
      css['background-color']?.trim().toLowerCase() === 'transparent'
    ) {
      res.marks.backgroundColor = base.backgroundColor;
    }
    if (tag === 'sub' || tag === 'sup') res.marks.script = tag;
    if (tag === 'p' && known.has('paragraphShading')) {
      delete res.marks.backgroundColor;
    }
    if (inCode) delete res.marks.code;
    return { ...res, shaded: nextShaded };
  };

  const decodeCodec = (el: Element, tag: string, codec: Codec) => {
    const claimed = new Set<string>();
    const w = wrapEl(el);
    const dec = codec.decode
      ? codec.decode({
          decodeInline: (ch: Element) => decodeInline(ch, S0),
          element: w,
          html: source,
          pluginState: codec.pluginState,
          preserve: (...ks: string[]) => ks.forEach((k) => claimed.add(k)),
          report: (d: {
            action: 'dropped' | 'replaced' | 'unwrapped';
            kind: 'attribute' | 'element' | 'style';
            message: string;
          }) =>
            pushLoss(codec.propKey, d.kind, d.message, { action: d.action }),
          tag,
        })
      : codec.deserialize?.(w, { html: source, tag });
    if (dec === null) {
      droppedEl = true;
      return null;
    }
    if (!isObj(dec)) return undefined;
    if (!codec.continuation) {
      for (const a of el.getAttributeNames()) {
        if (
          a.startsWith(A) &&
          !claimed.has(a) &&
          !(hasInd && /^data-editor-html-indent(?:-start)?$/.test(a))
        ) {
          pushLoss(codec.propKey, 'attribute', `Dropped "${a}".`, {
            attribute: a,
            tag,
          });
        }
      }
    }
    const { contentRoots, ...props } = dec;
    if (!isObj(contentRoots)) return props;
    const childRoots: Record<string, string> = {};
    for (const [slot, c] of Object.entries(contentRoots)) {
      if (isSafeObjectKey(slot) && isObj(c)) {
        seq += 1;
        const rk = `root_${seq}`;
        childRoots[slot] = rk;
        roots[rk] = decodeBlocks(c as unknown as Element, S0);
      }
    }
    return { ...props, childRoots };
  };

  const isBlockOut = (n: Descendant): n is ElementNode =>
    isElementNode(n) &&
    n.type !== 'link' &&
    n.type !== 'a' &&
    !elCodecOf(codecs, n.type)?.isInline;
  const splitBlocks = (
    kids: Descendant[],
    type: string,
    extra?: Record<string, unknown>,
    keepEmpty = false
  ) => {
    const out: ElementNode[] = [];
    let run: Descendant[] = [];
    const fl = () => {
      const m =
        kind === 'document' && !hasList
          ? normalizeInlineVoidSpacers(run)
          : mergeLeaves(run);
      if (run.length && m.length) {
        out.push({
          ...(out.length ? undefined : extra),
          children: nonEmpty(m),
          type: out.length ? 'paragraph' : type,
        });
      }
      run = [];
    };
    for (const c of kids) {
      if (isBlockOut(c)) {
        fl();
        out.push(c);
      } else run.push(c);
    }
    fl();
    if (!out.length && keepEmpty) {
      out.push({ ...extra, children: [leaf()], type });
    }
    return out;
  };

  const decodeMedia = (
    el: Element,
    tag: string,
    inline: boolean,
    marks: Readonly<Record<string, unknown>>
  ): Descendant[] | null => {
    if (tag === 'img') {
      const rawSrc = ga(el, 'src')?.trim();
      const d = rawSrc ? decideSafeUrl('image', rawSrc) : null;
      if ((known.has('image') || codecs?.imageType) && d?.ok) {
        const alt = ga(el, 'alt');
        return [
          {
            ...(alt && { alt }),
            children: [leaf()],
            type: codecs?.imageType ?? 'image',
            url: d.url,
          },
        ];
      }
      if (!known.has('image') && !codecs?.imageType) {
        droppedEl = true;
        pushLoss('core:html', 'element', 'No mapping for <img>.', { tag });
        return [];
      }
      const alt = ga(el, 'alt');
      return alt
        ? [
            inline
              ? { ...marks, text: alt }
              : { children: [leaf(alt)], type: 'paragraph' },
          ]
        : [];
    }
    if (
      (tag === 'iframe' && !codecs?.admitsIframe) ||
      tag === 'video' ||
      tag === 'audio'
    ) {
      droppedEl = true;
      pushLoss(
        'core:html',
        'element',
        tag === 'iframe'
          ? 'Removed unsafe HTML element <iframe>.'
          : `No mapping for <${tag}>.`,
        { tag }
      );
      return [];
    }
    if (tag === 'canvas') {
      pushLoss('core:html', 'element', 'Unwrapped <canvas>.', {
        action: 'unwrapped',
        tag,
      });
      return inline
        ? decodeInline(el, { ...S0, inhM: marks })
        : decodeBlocks(el, S0);
    }
    return null;
  };

  const decodeInline = (
    parent: Node | readonly Node[],
    st: DState,
    heading = 0
  ): Descendant[] => {
    const out: Descendant[] = [];
    let trimSpace = false;
    const visit = (c: Node) => {
      if (isTxt(c)) {
        let t = c.nodeValue ?? '';
        if (!st.inCode && !st.wsPre) {
          if ((isClip || kind === 'slice') && t.includes('\u00A0')) {
            t = t.replaceAll('\u00A0', ' ');
          }
          t = t.replace(/[ \t\r\n]+/g, ' ');
        }
        if (trimSpace) {
          trimSpace = false;
          t = t.replace(/^[ \t]+/, '');
        }
        if (t) out.push({ ...st.inhM, text: t });
        return;
      }
      if (
        !isEl(c) ||
        c.hasAttribute('data-editor-prevent-deserialization') ||
        c.hasAttribute('data-editor-spacer')
      ) {
        return;
      }
      const tag = tagOf(c);
      if (tag === 'br') {
        trimSpace = false;
        if (ga(c, 'class') !== 'Apple-interchange-newline') {
          out.push({ ...st.inhM, text: '\n' });
        }
        return;
      }
      if (tag === 'input' && ga(c, 'type')?.toLowerCase() === 'checkbox') {
        return;
      }
      const cSt: DState = { ...st, wsPre: nextWsPre(c, st.wsPre) };
      const m = matchEl(c, tag);
      if (m && (m.decode || m.deserialize)) {
        const dec = decodeCodec(c, tag, m);
        if (dec === null) {
          if (
            tag === 'iframe' &&
            !ga(c, 'src') &&
            (c.textContent ?? '').trim()
          ) {
            out.push(...decodeInline(c, cSt, heading));
            return;
          }
          const alt = tag === 'img' ? ga(c, 'alt') : null;
          if (alt) out.push({ ...st.inhM, text: alt });
          else {
            const prev = out.at(-1);
            trimSpace = Boolean(
              prev && isTextNode(prev) && /[ \t]$/.test(prev.text)
            );
          }
          return;
        }
        if (dec === undefined && m.decodeOnly) {
          if (!VOID_TAGS.has(tag)) out.push(...decodeInline(c, cSt, heading));
          return;
        }
        if (isObj(dec)) {
          const elType = (isString(dec.type) && dec.type) || m.propKey;
          let children: Descendant[];
          if (m.isInline && m.isVoid && m.isMarkableVoid) {
            let voidMarks: Record<string, unknown> = { ...st.inhM };
            if (elType === 'reference' && !Object.keys(voidMarks).length) {
              const firstIn = decodeInline(c, cSt, heading)[0];
              if (firstIn && isTextNode(firstIn)) {
                const { text: _t, ...rm } = firstIn;
                voidMarks = rm;
              }
            }
            children = [{ ...voidMarks, text: '' }];
          } else if (Array.isArray(dec.children)) {
            children = dec.children as Descendant[];
          } else if (m.isVoid) {
            children = [leaf()];
          } else {
            children = nonEmpty(decodeInline(c, cSt, heading));
          }
          out.push({ ...dec, children, type: elType });
          trimSpace = !INLINE_TAGS.has(tag) && !tag.includes('-');
          return;
        }
      }
      if (tag === 'a') {
        const rawHref = ga(c, 'href')?.trim();
        const d = rawHref ? decideSafeUrl('navigation', rawHref) : null;
        const sch = d?.ok
          ? /^([a-z][a-z0-9+.-]*):/i.exec(d.url)?.[1].toLowerCase()
          : undefined;
        const okSch =
          !sch || !codecs?.linkSchemes || codecs.linkSchemes.includes(sch);
        const inner = decodeInline(c, cSt, heading);
        if (d?.ok && okSch && known.has('link')) {
          const t = ga(c, 'target');
          out.push({
            children: nonEmpty(inner),
            ...(t && /^_(?:blank|parent|self|top)$/.test(t) && { target: t }),
            type: 'link',
            url: d.url,
          });
        } else {
          if (d?.ok && !okSch) {
            pushLoss('link', 'attribute', `Disallowed scheme "${sch}".`, {
              action: 'unwrapped',
              tag: 'a',
            });
          }
          out.push(...inner);
        }
        return;
      }
      const med = decodeMedia(c, tag, true, st.inhM);
      if (med) {
        if (!med.length) {
          const prev = out.at(-1);
          trimSpace = Boolean(
            prev && isTextNode(prev) && /[ \t]$/.test(prev.text)
          );
        }
        out.push(...med);
        return;
      }
      const is = inlineStyle(
        st.inhM,
        c,
        tag,
        st.inhW,
        heading,
        st.shaded,
        true,
        st.inCode
      );
      const kids = decodeInline(
        c,
        {
          ...cSt,
          inCode: st.inCode || tag === 'code',
          inhM: is.marks,
          inhW: is.computed,
          shaded: is.shaded,
        },
        heading
      );
      if (tag === 'code' && !kids.length && !out.length) trimSpace = true;
      out.push(...kids);
    };
    if (Array.isArray(parent)) for (const n of parent) visit(n);
    else {
      for (let c = (parent as Node).firstChild; c; c = c.nextSibling) visit(c);
    }
    return out;
  };

  const decodeEl = (cur: Element, st: DState): Descendant[] => {
    const tag = tagOf(cur);
    const curSt: DState = { ...st, wsPre: nextWsPre(cur, st.wsPre) };
    if (
      docs &&
      tag === 'b' &&
      ga(cur, 'id')?.startsWith('docs-internal-guid')
    ) {
      return decodeBlocks(cur, curSt);
    }
    const m = matchEl(cur, tag);
    if (m && (m.decode || m.deserialize)) {
      sawBlock = true;
      const extra = decodeProps(cur, tag);
      const dec = decodeCodec(cur, tag, m);
      if (dec === null) {
        if (
          tag === 'iframe' &&
          !ga(cur, 'src') &&
          (cur.textContent ?? '').trim()
        ) {
          return decodeBlocks(cur, curSt);
        }
        const cap = tag === 'figure' ? cur.querySelector('figcaption') : null;
        return cap
          ? splitBlocks(
              decodeInline(cap, {
                ...curSt,
                inCode: false,
                inhM: {},
                inhW: 400,
              }),
              'paragraph'
            )
          : [];
      }
      if (dec === undefined && m.decodeOnly) {
        return VOID_TAGS.has(tag) ? [] : decodeBlocks(cur, curSt);
      }
      if (isObj(dec)) {
        if (m.createsElement) {
          const type = (isString(dec.type) && dec.type) || 'paragraph';
          if (Array.isArray(dec.children)) {
            return [
              {
                ...extra,
                ...dec,
                children: nonEmpty(dec.children as Descendant[]),
                type,
              },
            ];
          }
          const blocks = decodeBlocks(cur, curSt);
          if (!blocks.length) {
            return [{ ...extra, ...dec, children: [leaf()], type }];
          }
          const first = blocks[0];
          const adopt =
            isElementNode(first) &&
            first.type === 'paragraph' &&
            Object.keys(first).every(
              (k) => k === 'type' || k === 'children' || !(k in dec)
            );
          const out: Descendant[] = [
            adopt
              ? { ...extra, ...dec, ...first }
              : { ...extra, ...dec, children: [leaf()], type },
          ];
          for (const b of adopt ? blocks.slice(1) : blocks) {
            if (isElementNode(b) && m.continuation) {
              const cc = new Set<string>();
              const cr = m.continuation({
                block: b,
                element: wrapEl(cur),
                html: source,
                pluginState: m.pluginState,
                preserve: (...ks: string[]) => ks.forEach((k) => cc.add(k)),
                tag,
              });
              if (isObj(cr)) {
                if (contTargets.has(b.type)) {
                  for (const k of cc) cur.removeAttribute(k);
                  out.push({ ...b, ...cr });
                } else {
                  for (const k of cc) {
                    if (cur.hasAttribute(k)) {
                      pushLoss(m.propKey, 'attribute', `Dropped "${k}".`, {
                        attribute: k,
                        tag,
                      });
                    }
                  }
                  out.push(b);
                }
                continue;
              }
            }
            out.push(b);
          }
          return out;
        }
        const type = (isString(dec.type) && dec.type) || m.propKey;
        let imgDims: Record<string, number> | undefined;
        if (
          hasList &&
          tag === 'figure' &&
          (type === 'image' || type === 'img')
        ) {
          const ie = cur.querySelector('img');
          const nw =
            dec.naturalWidth === undefined
              ? safeInt(ie ? ga(ie, 'width') : null)
              : undefined;
          const nh =
            dec.naturalHeight === undefined
              ? safeInt(ie ? ga(ie, 'height') : null)
              : undefined;
          imgDims = {
            ...(nh && nh > 0 && { naturalHeight: nh }),
            ...(nw && nw > 0 && { naturalWidth: nw }),
          };
        }
        const children = Array.isArray(dec.children)
          ? (dec.children as Descendant[])
          : m.isVoid
            ? [leaf()]
            : m.isBlockOnly || hasBlockDesc(cur)
              ? decodeBlocks(cur, curSt)
              : mergeLeaves(
                  decodeInline(cur, {
                    ...curSt,
                    inCode: false,
                    inhM: {},
                    inhW: 400,
                  })
                );
        return [
          { ...extra, ...dec, ...imgDims, children: nonEmpty(children), type },
        ];
      }
    }
    sawBlock = true;
    const med = decodeMedia(cur, tag, false, st.inhM);
    if (med) return med;
    const bList = tag !== 'ul' && tag !== 'ol' ? extractList(cur) : null;
    const extra = decodeProps(
      cur,
      tag,
      tag !== 'table' && bList?.indent === undefined
    );

    const findSingleListWrapper = (el: Element): Element | null => {
      const sig = Array.from(el.childNodes).filter((c) => !isWs(c));
      if (sig.length !== 1 || !isEl(sig[0])) return null;
      const t = tagOf(sig[0]);
      return t === 'ul' || t === 'ol'
        ? sig[0]
        : t === 'code'
          ? findSingleListWrapper(sig[0])
          : null;
    };

    const decodeList = (
      listEl: Element,
      listSt: DState,
      host?: {
        extra?: Record<string, unknown>;
        inCodeBlock?: boolean;
        type: string;
      }
    ): Descendant[] => {
      const lTag = tagOf(listEl);
      if (!hasList) {
        return decodeBlocks(listEl, docs ? { ...listSt, inhM: {} } : listSt);
      }
      const out: ElementNode[] = [];
      const listId = listSt.pid ?? nextId();
      const isTog = ga(listEl, 'class')?.split(/\s+/).includes('toggle');
      let first = true;
      let hadLi = false;
      for (let li = listEl.firstChild; li; li = li.nextSibling) {
        if (!isEl(li)) continue;
        const lt = tagOf(li);
        if (lt === 'ul' || lt === 'ol') {
          out.push(
            ...(decodeList(
              li,
              {
                ...listSt,
                ld: listSt.ld + 1,
                pid: listId,
              },
              host
            ) as ElementNode[])
          );
          continue;
        }
        if (lt !== 'li') continue;
        hadLi = true;
        if (isTog && known.has('details')) {
          const kids = decodeBlocks(li, { ...listSt, ld: 1, pid: undefined });
          if (
            kids.length &&
            kids.every((k) => isElementNode(k) && k.type === 'details')
          ) {
            out.push(...(kids as ElementNode[]));
            first = false;
            continue;
          }
        }
        stripLiCheckbox(lTag, li);
        const liPre = nextWsPre(li, listSt.wsPre);
        const lp = extractList(li, {
          depth: listSt.ld,
          fallbackId: listId,
          isFirst: first,
          listEl,
        });
        const liInd = lp ? num(lp.indent, listSt.ld) : listSt.ld;
        const liSt = decodeProps(li, 'li', !lp);
        if (host?.inCodeBlock) {
          const props = { ...lp };
          if (!contTargets.has(host.type)) delete props.indent;
          out.push(
            decodePreBlock(li, {
              ...host.extra,
              ...liSt,
              ...props,
            })
          );
          first = false;
          continue;
        }
        const liIn = docs
          ? { computed: listSt.inhW, marks: {}, shaded: listSt.shaded }
          : inlineStyle(
              listSt.inhM,
              li,
              'li',
              listSt.inhW,
              0,
              listSt.shaded,
              false
            );
        const liDSt: DState = {
          inCode: false,
          inhM: liIn.marks,
          inhW: liIn.computed,
          ld: liInd + 1,
          pid: listId,
          shaded: liIn.shaded,
          wsPre: liPre,
        };
        const seqOut: Array<
          { kind: 'b'; node: ElementNode } | { kind: 'n'; nodes: ElementNode[] }
        > = [];
        let run: Node[] = [];
        let afterBlock = false;
        const fl = () => {
          if (!run.length) return;
          const runPre =
            liPre || run.some((n) => isEl(n) && nextWsPre(n, false));
          if (!runPre && isOnlyBrOrWs(run)) {
            for (const n of run) {
              if (isEl(n) && ga(n, 'class') !== 'Apple-interchange-newline') {
                seqOut.push({ kind: 'b', node: emptyP() });
              }
            }
          } else {
            const d = decodeInline(run, liDSt);
            if (!runPre && d.length && afterBlock && isTextNode(d[0])) {
              d[0] = { ...d[0], text: d[0].text.replace(/^[ \t]+/, '') };
              if (!d[0].text) d.shift();
            }
            if (
              d.some(
                (n) =>
                  isElementNode(n) ||
                  n.text.includes('\n') ||
                  (runPre ? n.text.length > 0 : n.text.trim())
              )
            ) {
              for (const b of splitBlocks(d, 'paragraph')) {
                seqOut.push({ kind: 'b', node: b });
              }
            }
          }
          run = [];
        };
        for (let ch = li.firstChild; ch; ch = ch.nextSibling) {
          if (isEl(ch) && (tagOf(ch) === 'ul' || tagOf(ch) === 'ol')) {
            if (!liPre) {
              while (run.length && isWs(run.at(-1) as Node)) run.pop();
            }
            fl();
            afterBlock = true;
            seqOut.push({
              kind: 'n',
              nodes: decodeEl(ch, {
                ...liDSt,
                pid: typeof lp?.listId === 'string' ? lp.listId : listId,
              }) as ElementNode[],
            });
          } else if (isEl(ch) && (!isInlineDom(ch) || hasBlockDesc(ch))) {
            fl();
            afterBlock = true;
            for (const b of decodeEl(ch, liDSt)) {
              if (isElementNode(b)) {
                seqOut.push({
                  kind: 'b',
                  node: elCodecOf(codecs, b.type)?.isInline
                    ? { children: [leaf(), b, leaf()], type: 'paragraph' }
                    : b,
                });
              }
            }
          } else run.push(ch);
        }
        fl();
        let headDone = false;
        if (!seqOut.some((e) => e.kind === 'b')) {
          out.push({
            ...host?.extra,
            ...liSt,
            ...lp,
            children: [leaf()],
            type: host?.type ?? 'paragraph',
          });
          headDone = true;
        }
        for (const e of seqOut) {
          if (e.kind === 'n') {
            out.push(...e.nodes);
            continue;
          }
          let b = e.node;
          if (!headDone) {
            headDone = true;
            if (host && b.type === 'paragraph') {
              b = { ...host.extra, ...b, type: host.type };
            }
            if (b.listId || (b.type === 'details' && isTog)) {
              out.push(b);
              continue;
            }
            if (!listTargets.has(b.type)) {
              if (
                (b.type === 'heading' || /^h[1-6]$/.test(b.type)) &&
                listTargets.has('paragraph')
              ) {
                pushLoss('list', 'element', 'Heading replaced in list.', {
                  action: 'replaced',
                  tag: `h${num(b.level, 1)}`,
                });
                b = { children: nonEmpty(b.children), type: 'paragraph' };
              } else {
                pushLoss('list', 'element', `List cannot hold "${b.type}".`, {
                  action: 'unwrapped',
                  tag: 'li',
                });
                out.push(b);
                continue;
              }
            }
            const props = { ...lp };
            if (!contTargets.has(b.type)) delete props.indent;
            out.push({
              ...liSt,
              ...b,
              ...props,
              children: nonEmpty(b.children),
            });
          } else if (!contTargets.has(b.type)) {
            for (const key of Object.keys(liSt)) {
              pushLoss(
                'list',
                'attribute',
                `Omitted "${key}" on "${b.type}".`,
                { attribute: key, tag: 'li' }
              );
            }
            out.push(b);
          } else if (!Number.isSafeInteger(liInd + 1)) {
            pushLoss('list', 'attribute', 'Indent overflow.', {
              attribute: 'indent',
              tag: 'li',
            });
            out.push(b);
          } else {
            out.push({
              ...liSt,
              ...b,
              indent: Math.max(liInd + 1, num(b.indent)),
            });
          }
        }
        first = false;
      }
      if (!hadLi) {
        const listBody = decodeBlocks(listEl, listSt);
        if (
          listBody.length &&
          isElementNode(listBody[0]) &&
          !listBody[0].listId
        ) {
          listBody[0] = {
            ...listBody[0],
            ...extractList(listEl, {
              depth: listSt.ld,
              fallbackId: listId,
              isFirst: true,
              listEl,
            }),
          };
        }
        return listBody;
      }
      return out;
    };

    if (tag === 'ul' || tag === 'ol') {
      return decodeList(cur, curSt);
    }

    if (tag === 'li') {
      const ps = inlineStyle(
        docs ? {} : st.inhM,
        cur,
        'li',
        st.inhW,
        0,
        st.shaded,
        false
      );
      const ns: DState = {
        ...curSt,
        inhM: ps.marks,
        inhW: ps.computed,
        shaded: ps.shaded,
      };
      return !hasList && hasBlockDesc(cur)
        ? decodeBlocks(cur, ns)
        : splitBlocks(
            decodeInline(cur, ns),
            'paragraph',
            hasList ? { ...extra, ...bList } : extra,
            true
          );
    }

    if (tag === 'details' && known.has('details')) {
      let sumEl: Element | null = null;
      const detailsBody: Descendant[] = [];
      const dSt: DState = { ...curSt, ld: 1, pid: undefined };
      for (let c = cur.firstChild; c; c = c.nextSibling) {
        if (isEl(c) && tagOf(c) === 'summary' && !sumEl) sumEl = c;
        else if (isEl(c)) {
          if (tagOf(c) === 'summary') {
            const ss = inlineStyle(
              st.inhM,
              c,
              'summary',
              st.inhW,
              0,
              st.shaded,
              false
            );
            detailsBody.push(
              ...decodeBlocks(c, {
                ...dSt,
                inhM: ss.marks,
                inhW: ss.computed,
                shaded: ss.shaded,
              })
            );
          } else detailsBody.push(...decodeEl(c, dSt));
        } else if (isTxt(c) && (c.nodeValue ?? '').trim()) {
          detailsBody.push({
            children: [leaf(c.nodeValue ?? '')],
            type: 'paragraph',
          });
        }
      }
      const sig = sumEl ? [...sumEl.childNodes].filter((c) => !isWs(c)) : [];
      const hc =
        sig.length === 1 && isEl(sig[0]) && /^h[1-6]$/.test(tagOf(sig[0]))
          ? sig[0]
          : null;
      const sumTarget = hc ?? sumEl;
      const sKids = sumTarget
        ? decodeInline(sumTarget, {
            ...curSt,
            inCode: false,
            inhM: {},
            inhW: 400,
          })
        : [leaf()];
      const summary: ElementNode = {
        ...(hc && known.has('heading') && { level: Number(tagOf(hc)[1]) }),
        children: nonEmpty(sKids),
        type: 'summary',
      };
      return [
        { ...extra, children: [summary, ...detailsBody], type: 'details' },
      ];
    }

    if (
      tag === 'div' &&
      known.has('columnGroup') &&
      (cur.hasAttribute(`${A}column-group`) || cur.hasAttribute(`${A}column`))
    ) {
      if (cur.hasAttribute(`${A}column-group`)) {
        return [
          {
            ...extra,
            children: nonEmpty(decodeBlocks(cur, curSt)),
            type: 'columnGroup',
          },
        ];
      }
      const rw = ga(cur, `${A}column-width`);
      const w = posNum(rw);
      if (rw !== null && !w) {
        pushLoss(
          'column',
          'attribute',
          'HTML column width is not a positive finite number.'
        );
      }
      const colKids = nonEmpty(flattenCols(decodeBlocks(cur, curSt)));
      return [
        {
          ...extra,
          ...(w && w !== 1 && { width: w }),
          children: colKids,
          type: 'column',
        },
      ];
    }

    if (tag === 'table' && known.has('table')) {
      const useCell = codecs?.useTableSchema ?? true;
      const decoded = decodeHtmlTable(
        cur,
        (cell) => {
          const cellShaded = st.shaded || hasShadeBg(cssOf(cell));
          const cs = inlineStyle(
            st.inhM,
            cell,
            tagOf(cell),
            st.inhW,
            0,
            cellShaded,
            false
          );
          return decodeBlocks(cell, {
            inCode: false,
            inhM: cs.marks,
            inhW: cs.computed,
            ld: 1,
            shaded: cellShaded,
            wsPre: nextWsPre(cell, curSt.wsPre),
          });
        },
        {
          cellType: useCell ? 'tableCell' : 'td',
          clipboard: isClip,
          rowType: (codecs?.useTableRow ?? true) ? 'tableRow' : 'tr',
        }
      );
      const children = useCell
        ? decoded.children
        : decoded.children.map((row) =>
            isElementNode(row)
              ? {
                  ...row,
                  children: row.children.map((c) =>
                    isElementNode(c) && c.header ? { ...c, type: 'th' } : c
                  ),
                }
              : row
          );
      return [{ ...extra, ...decoded, children }];
    }

    if (tag === 'pre') {
      const wrapped = hasList ? findSingleListWrapper(cur) : null;
      if (wrapped) {
        const codeEl = cur.querySelector('code');
        const langOf = (e: Element) =>
          ga(e, `${A}language`) ||
          ga(e, 'data-lang') ||
          ga(e, 'class')?.match(/(?:^|\s)language-([^\s]+)/)?.[1] ||
          undefined;
        const language = langOf(cur) ?? (codeEl ? langOf(codeEl) : undefined);
        const meta = ga(cur, `${A}code-meta`);
        return decodeList(wrapped, curSt, {
          extra: {
            ...(language && { language }),
            ...(meta && { meta }),
          },
          inCodeBlock: true,
          type: 'codeBlock',
        });
      }
      const lp = contTargets.has('codeBlock')
        ? (bList ?? undefined)
        : undefined;
      return [decodePreBlock(cur, lp)];
    }

    if (tag === 'hr') {
      const type =
        known.has('horizontalRule') && !known.has('hr')
          ? 'horizontalRule'
          : 'hr';
      return [{ ...extra, children: [leaf()], type }];
    }

    if (/^h[1-6]$/.test(tag)) {
      const l = Number(tag[1]);
      const hasH = known.has('heading') || known.has(tag);
      const useH = codecs?.useH ?? known.has('heading');
      const hType = hasH ? (useH ? 'heading' : tag) : 'paragraph';
      const hBase = {
        ...extra,
        ...(hasH && useH && { level: l }),
      };
      const wrapped = hasList ? findSingleListWrapper(cur) : null;
      if (wrapped) {
        return decodeList(wrapped, curSt, { extra: hBase, type: hType });
      }
      const hExtra = {
        ...hBase,
        ...(contTargets.has(hType) ? bList : undefined),
      };
      return splitBlocks(
        decodeInline(
          cur,
          { ...curSt, inCode: false, inhW: 700 },
          hasH ? l : -1
        ),
        hType,
        hExtra,
        true
      );
    }

    if (tag === 'blockquote') {
      const inner = decodeBlocks(cur, { ...curSt, ld: 1, pid: undefined });
      const bqExtra = contTargets.has('blockquote') ? bList : undefined;
      return [
        {
          ...extra,
          ...bqExtra,
          children: inner.length ? inner : [emptyP()],
          type: 'blockquote',
        },
      ];
    }

    if (tag === 'p') {
      if (
        hasList &&
        known.has('codeBlock') &&
        (/(?:^|\s)SourceCode(?:\s|$)/i.test(ga(cur, 'class') ?? '') ||
          /consolas/i.test(cssOf(cur)['font-family'] ?? ''))
      ) {
        return [
          decodePreBlock(
            cur,
            contTargets.has('codeBlock') ? (bList ?? undefined) : undefined
          ),
        ];
      }
      checkUnknownHtmlAttrs(cur, tag);
      const ff = cssOf(cur)['font-family'];
      const isMonoP = Boolean(ff && MONO_RE.test(ff.trim()));
      const ps = inlineStyle(
        st.inhM,
        cur,
        tag,
        st.inhW,
        0,
        st.shaded,
        true,
        isMonoP
      );
      const inhShade =
        known.has('paragraphShading') &&
        extra.paragraphShading === undefined &&
        isString(st.inhM.backgroundColor) &&
        !(isClip && canvasWhite(st.inhM.backgroundColor))
          ? { paragraphShading: st.inhM.backgroundColor }
          : undefined;
      return splitBlocks(
        decodeInline(cur, {
          ...curSt,
          inCode: isMonoP,
          inhM: ps.marks,
          inhW: ps.computed,
          shaded: ps.shaded,
        }),
        'paragraph',
        { ...inhShade, ...extra, ...bList },
        true
      );
    }

    if (/^(?:article|body|div|html|section)$/.test(tag)) {
      checkUnknownHtmlAttrs(cur, tag);
      const cs = inlineStyle(st.inhM, cur, tag, st.inhW, 0, st.shaded, false);
      const ns: DState = {
        ...curSt,
        inhM: cs.marks,
        inhW: cs.computed,
        shaded: cs.shaded,
      };
      if (ga(cur, 'data-editor') === 'true' || hasBlockDesc(cur)) {
        return decodeBlocks(cur, ns);
      }
      const kids = Array.from(cur.childNodes);
      return !curSt.wsPre && kids.length && isOnlyBrOrWs(kids)
        ? kids.filter(isEl).map(() => emptyP())
        : splitBlocks(
            decodeInline(cur, ns),
            'paragraph',
            { ...extra, ...bList },
            Boolean(Object.keys(extra).length || bList)
          );
    }

    return decodeBlocks(cur, curSt);
  };

  const isWsOnly = (n: Node): boolean =>
    isWs(n) ||
    (isEl(n) &&
      tagOf(n) === 'span' &&
      !matchEl(n, 'span') &&
      Array.from(n.childNodes).every(isWsOnly));

  const decodeBlocks = (parent: Element, st: DState): Descendant[] => {
    const out: Descendant[] = [];
    let pending: Node[] = [];
    let skipStrayP = false;
    const flush = () => {
      if (!pending.length) return;
      if (!st.wsPre && isOnlyBrOrWs(pending)) {
        for (const n of pending) {
          if (isEl(n) && ga(n, 'class') !== 'Apple-interchange-newline') {
            sawBlock = true;
            out.push(emptyP());
          }
        }
      } else if (
        !(
          hasList &&
          options?.collapseWhitespace !== false &&
          pending.every(isWsOnly)
        ) &&
        pending.some(
          (n) =>
            isEl(n) ||
            (st.wsPre
              ? (n.nodeValue ?? '').length > 0
              : (n.nodeValue ?? '').trim())
        )
      ) {
        out.push(...splitBlocks(decodeInline(pending, st), 'paragraph'));
      }
      pending = [];
    };
    for (let cur = parent.firstChild; cur; cur = cur.nextSibling) {
      if (isTxt(cur)) {
        if (
          (st.wsPre
            ? (cur.nodeValue ?? '').length > 0
            : (cur.nodeValue ?? '').trim()) ||
          pending.length
        ) {
          pending.push(cur);
        }
        continue;
      }
      if (
        !isEl(cur) ||
        cur.hasAttribute('data-editor-prevent-deserialization') ||
        cur.hasAttribute('data-editor-spacer')
      ) {
        continue;
      }
      const tag = tagOf(cur);
      if (
        hasList &&
        tag === 'p' &&
        !cur.firstChild &&
        (cur.hasAttribute('data-editor-node') ||
          cur.hasAttribute('data-indent'))
      ) {
        const nx = cur.nextElementSibling;
        if (
          nx &&
          (tagOf(nx) === 'ol' || tagOf(nx) === 'ul') &&
          nx.hasAttribute(`${A}list-id`)
        ) {
          flush();
          skipStrayP = true;
          continue;
        }
      }
      if (skipStrayP && tag !== 'ol' && tag !== 'ul') {
        skipStrayP = false;
        if (tag === 'p' && !cur.firstChild && !cur.attributes.length) {
          continue;
        }
      }
      const m = matchEl(cur, tag);
      if (
        (m ? m.isInline : isInlineDom(cur)) &&
        (tag !== 'img' || pending.length > 0) &&
        !hasBlockDesc(cur)
      ) {
        pending.push(cur);
        continue;
      }
      flush();
      const items = decodeEl(cur, st);
      const f = tag === 'ol' && hasList ? items[0] : undefined;
      if (
        f &&
        isElementNode(f) &&
        f.listType === 'numbered' &&
        f.listStart &&
        ga(cur, 'start') &&
        !ga(cur, `${A}list-id`)
      ) {
        const prev = out.findLast(
          (n): n is ElementNode =>
            isElementNode(n) &&
            n.listType === 'numbered' &&
            n.indent === f.indent
        );
        if (
          prev &&
          resolveMarker?.(out, prev)?.ordinal === num(f.listStart) - 1
        ) {
          const id = f.listId;
          items.forEach((it, idx) => {
            if (!isElementNode(it) || it.listId !== id) return;
            const { listStart: _drop, ...rest } = it;
            items[idx] = {
              ...(idx === 0 ? rest : it),
              children: it.children,
              listId: prev.listId,
              type: it.type,
            };
          });
        }
      }
      out.push(...items);
    }
    flush();
    return out;
  };

  const rawNodes = decodeBlocks(root, S0);
  const inlineOnly =
    !sawBlock &&
    rawNodes.length === 1 &&
    isElementNode(rawNodes[0]) &&
    rawNodes[0].type === 'paragraph';
  const part = partErrs(diagnostics);
  return part
    ? { diagnostics: part, ok: false }
    : {
        diagnostics: diagnostics.filter(
          (d): d is HtmlWarningDiagnostic => d.severity === 'warning'
        ),
        inlineOnly,
        nodes:
          rawNodes.length || droppedEl || kind === 'slice'
            ? rawNodes
            : [emptyP()],
        ok: true,
        ...(Object.keys(roots).length && { roots }),
      };
}

export type SerializeCoreOptions = HtmlSerializeOptions & {
  readonly basePath?: Path;
  readonly clipboard?: boolean;
  readonly compiledPlugins?: CompiledPlugins;
  readonly editor?: Editor;
  readonly includeEditorAttrs?: boolean;
  readonly renderFallback?: (el: ElementNode, path: Path) => string;
  readonly root?: string;
  readonly serializeTable?: (
    el: ElementNode,
    path: Path,
    renderChildren: (children: readonly Descendant[], basePath: Path) => string
  ) => string | null | undefined;
};

const listItemAttrs = (node: ElementNode, k?: string | null) => {
  const entries: Array<readonly [string, unknown]> = [
    ['indent', node.indent],
    ['indent-start', node.indentStart],
    ...(k
      ? ([
          ['list-type', k],
          ['list-id', node.listId ?? 'default'],
          ['list-start', node.listStart],
          ['list-restart', node.listRestart],
          ['checked', node.checked],
          ['list-style', node.listStyle],
          [
            'list-levels',
            node.listLevels ? JSON.stringify(node.listLevels) : undefined,
          ],
        ] as const)
      : []),
  ];
  const prot: Record<string, string | undefined> = {};
  for (const [n, v] of entries) {
    if (
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      typeof v === 'string'
    ) {
      prot[`${A}${n}`] = String(v);
    }
  }
  return prot;
};

const stripMeta = (ns: readonly Descendant[]): Descendant[] =>
  ns.map((n) => {
    const c = Object.fromEntries(
      Object.entries(n).filter(
        ([k]) => !/^(?:comment|suggestion|authored)(?:_|$)/.test(k)
      )
    );
    return isElementNode(n)
      ? { ...c, children: stripMeta(n.children), type: n.type }
      : { ...c, text: n.text };
  });
const stripHtmlAttrs = (html: string) =>
  !/data-|class="editor-/i.test(html)
    ? html
    : html.replace(
        /<([a-z][^>\s/]*(?:[^>"']|"[^"]*"|'[^']*')*)>/gi,
        (full, body: string) =>
          `<${body
            .replace(
              /\s+(?:data-(?:authored|slate|editor(?!-html-|-keep-with-next\b))[a-z0-9-]*)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?/gi,
              ''
            )
            .replace(/\s+class="editor-(?:heading|paragraph)"/g, '')}>`
      );

const collectAnchorRefs = (nodes: readonly Descendant[]): Set<string> => {
  const refs = new Set<string>();
  const scan = (list: readonly Descendant[]) => {
    for (const n of list) {
      if (!isElementNode(n)) continue;
      if (
        (n.type === 'link' || n.type === 'a') &&
        isString(n.url) &&
        n.url.startsWith('#') &&
        n.url.length > 1
      ) {
        const frag = n.url.slice(1);
        refs.add(frag);
        try {
          refs.add(decodeURIComponent(frag));
        } catch {
          /* ignore */
        }
      }
      scan(n.children);
    }
  };
  scan(nodes);
  return refs;
};

const wrapLeafMarks = (
  node: TextNode,
  inner: string,
  clip: boolean,
  codecs: ResolvedCodecs | null,
  known: ReadonlySet<string> | undefined,
  onUnsafe: (r: HtmlUnsafeRemoval) => void,
  onUnmapped?: (key: string) => void
): string => {
  let out = inner;
  const rec = node as Record<string, unknown>;
  const done = new Set<string>();
  for (const mc of codecs?.all ?? []) {
    if (
      mc.kind !== 'm' ||
      !mc.encode ||
      rec[mc.propKey] === undefined ||
      rec[mc.propKey] === false
    ) {
      continue;
    }
    try {
      const enc = mc.encode({
        content: CONTENT_SYM,
        leaf: node,
        mark: mc.propKey,
        node: rec,
        pluginState: mc.pluginState,
        preserve: NOOP,
        value: rec[mc.propKey],
      });
      if (enc) {
        out = renderDesc(enc, out, { defaultTag: 'span', onUnsafe });
        done.add(mc.propKey);
      }
    } catch {
      /* ignore */
    }
  }
  const st = STYLE_MARKS.flatMap(([k, css]) => {
    if (done.has(k)) return [];
    const v = rec[k];
    const cv =
      k === 'fontSize' && typeof v === 'number'
        ? `${v}px`
        : isString(v)
          ? v
          : '';
    if (cv && (!known || known.has(k) || clip) && !isUnsafeCssValue(cv)) {
      done.add(k);
      return out.includes(`${css}:`) ? [] : [`${css}: ${cv}`];
    }
    return [];
  });
  if (st.length) {
    out = `<span style="${escapeHtmlAttr(st.join('; '))}">${out}</span>`;
  }
  for (const [k, t] of [...LEAF_MARK_TAGS, ['kbd', 'kbd']] as const) {
    if (!done.has(k) && rec[k]) {
      done.add(k);
      out = `<${t}>${out}</${t}>`;
    }
  }
  if (!done.has('script') && (node.script === 'sub' || node.script === 'sup')) {
    done.add('script');
    out = `<${node.script}>${out}</${node.script}>`;
  }
  if (onUnmapped) {
    for (const [k, v] of Object.entries(rec)) {
      if (
        k === 'text' ||
        v == null ||
        v === false ||
        done.has(k) ||
        /^(?:comment|suggestion|authored)(?:_|$)/.test(k)
      ) {
        continue;
      }
      onUnmapped(k);
    }
  }
  return out;
};

const encodeTextLeaf = (
  node: TextNode,
  clip: boolean,
  pre: boolean,
  codecs: ResolvedCodecs | null,
  known: ReadonlySet<string> | undefined,
  onUnsafe: (r: HtmlUnsafeRemoval) => void,
  onUnmapped?: (key: string) => void
): string => {
  const txt = clip ? node.text.replaceAll('\uFEFF', '') : node.text;
  const escaped = pre
    ? escapeHtmlText(txt)
    : escapeHtmlText(txt).replaceAll(/\r\n?|\n/g, '<br>');
  return wrapLeafMarks(
    node,
    escaped,
    clip,
    codecs,
    known,
    onUnsafe,
    onUnmapped
  );
};

const encodeBlockExtra = (
  node: ElementNode,
  known: ReadonlySet<string> | undefined,
  codecs: ResolvedCodecs | null
): Record<string, boolean | string | undefined> => {
  const rec = node as Record<string, unknown>;
  const extra: Record<string, boolean | string | undefined> = {};
  const bs: string[] = [];
  if (!known || known.has('lineHeight')) {
    if (typeof node.lineHeight === 'number') {
      bs.push(`line-height: ${node.lineHeight}`);
    }
    for (const [k, s, suf] of [
      ['spaceBefore', 'top', 'before'],
      ['spaceAfter', 'bottom', 'after'],
    ] as const) {
      if (typeof node[k] === 'number') {
        bs.push(`margin-${s}: ${node[k]}px`);
        extra[`${A}space-${suf}`] = String(node[k]);
      }
    }
  }
  if (
    (!known || known.has('textAlign')) &&
    isString(node.textAlign) &&
    !isUnsafeCssValue(node.textAlign)
  ) {
    bs.push(`text-align: ${node.textAlign}`);
  }
  if (known?.has('pageFlow') && typeof node.keepWithNext === 'boolean') {
    extra['data-editor-keep-with-next'] = String(node.keepWithNext);
    if (node.keepWithNext) bs.push('break-after: avoid');
  }
  if (known?.has('bookmark') && isString(node.bookmark)) {
    extra['data-bookmark'] = node.bookmark;
    extra.id = node.bookmark;
  }
  if (known) {
    const ps = encodeParagraphStyle(node, known);
    bs.push(...ps.declarations);
    if (ps.between) {
      extra[`${A}paragraph-border-between`] = 'true';
      extra[`${A}paragraph-border-stroke`] = ps.stroke;
    }
  }
  if (bs.length) extra.style = bs.join('; ');
  for (const pc of codecs?.all ?? []) {
    if (pc.kind !== 'p' || !pc.encode || rec[pc.propKey] === undefined) {
      continue;
    }
    try {
      const attrs = (
        pc.encode({
          node: rec,
          pluginState: pc.pluginState,
          preserve: NOOP,
          value: rec[pc.propKey],
        }) as { attributes?: Record<string, unknown> } | undefined
      )?.attributes;
      for (const [k, v] of Object.entries(attrs ?? {})) {
        if (k.toLowerCase() === 'style' && isString(v)) {
          const s = sanitizeStyleString(v);
          if (s) extra.style = extra.style ? `${extra.style}; ${s}` : s;
        } else if (typeof v === 'string' || typeof v === 'boolean') {
          extra[k] = v;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return extra;
};

/** Internal core serializer shared by `HtmlPlugin`, `serialize.ts`, and `html-clipboard.ts`. */
export function serializeHtmlCore(
  source: DocumentValue | readonly Descendant[],
  options: SerializeCoreOptions | undefined,
  diagnostics: HtmlDiagnostic[],
  policy: 'allow' | 'reject'
): string {
  const incEd = options?.includeEditorAttrs === true;
  const clip = options?.clipboard === true;
  const codecs = resolveCodecs(options);
  const known = codecs?.known;
  const doc: DocumentValue = Array.isArray(source)
    ? { children: source as readonly Descendant[] }
    : (source as DocumentValue);
  const { roots } = doc;
  const active = new Set<string>();
  const visited = new Set<string>();
  const port = options?.editor?.getPort(HtmlCodecPort) ?? null;

  const renderRoot = (rk: string): string => {
    if (
      active.has(rk) ||
      (rk !== 'main' && (!roots || !Object.hasOwn(roots, rk)))
    ) {
      return '';
    }
    active.add(rk);
    visited.add(rk);
    const raw =
      rk !== 'main' && roots && Object.hasOwn(roots, rk) && roots[rk]
        ? roots[rk]
        : doc.children;
    const nodes = incEd ? raw : stripMeta(raw);
    const refs = collectAnchorRefs(nodes);

    const serNode = (
      node: Descendant,
      path: readonly number[],
      pre = false,
      listPos = 1
    ): string => {
      const onUnsafe = (r: HtmlUnsafeRemoval) =>
        diagnostics.push(
          unsafeContentDiagnostic(r, { model: { path, root: rk } }, policy)
        );
      const onUnmapped = (p: readonly number[]) =>
        !incEd && !clip
          ? (k: string) =>
              diagnostics.push({
                action: 'dropped',
                code: 'html-unsupported-content',
                impact: 'lossy',
                kind: 'attribute',
                message: `No HTML encoder for mark "${k}".`,
                model: { path: [...p], property: k, root: rk },
                owner: k,
                phase: 'serialize',
                severity: policy === 'reject' ? 'error' : 'warning',
              })
          : undefined;
      if (isTextNode(node)) {
        return encodeTextLeaf(
          node,
          clip,
          pre,
          codecs,
          known,
          onUnsafe,
          onUnmapped(path)
        );
      }
      const rec = node as Record<string, unknown>;
      const extra = encodeBlockExtra(node, known, codecs);
      const { tag } = defaultElementSpec(node);
      const serKids = (
        list: readonly Descendant[] = node.children,
        base: readonly number[] = path
      ) => {
        let lp = 0;
        let pid: unknown;
        return list
          .map((ch, idx) => {
            const cid = isElementNode(ch) ? ch.listId : undefined;
            lp = cid && cid === pid ? lp + 1 : 1;
            pid = cid;
            const disp =
              node.type === 'reference'
                ? (node.alias ?? node.label ?? node.ref)
                : undefined;
            return serNode(
              typeof disp === 'string' && isTextNode(ch)
                ? { ...ch, text: disp }
                : ch,
              [...base, idx],
              pre || tag === 'pre',
              lp
            );
          })
          .join('');
      };
      const tblCustom = options?.serializeTable?.(node, [...path], (c, p) =>
        serKids(c, p)
      );
      if (tblCustom != null) return tblCustom;
      const ec = elCodecOf(codecs, node.type);
      const mvChild =
        ec?.isInline &&
        ec?.isVoid &&
        node.type !== 'reference' &&
        node.children.length === 1 &&
        isTextNode(node.children[0])
          ? node.children[0]
          : undefined;
      const kids = mvChild ? '' : serKids();
      const wrapMv = (html: string) =>
        mvChild
          ? wrapLeafMarks(
              mvChild,
              html,
              clip,
              codecs,
              known,
              onUnsafe,
              onUnmapped([...path, 0])
            )
          : html;
      if (ec?.encode) {
        const enc = ec.encode({
          childrenHtml: kids,
          content: CONTENT_SYM,
          contentRoot: (s: string) => {
            const t =
              isObj(rec.childRoots) && Object.hasOwn(rec.childRoots, s)
                ? rec.childRoots[s]
                : undefined;
            return isString(t) ? new RootHtml(renderRoot(t)) : null;
          },
          element: node,
          node: rec,
          pluginState: ec.pluginState,
          preserve: NOOP,
          renderChildren: () => kids,
        });
        if (enc === null) return '';
        if (enc) return wrapMv(renderDesc(enc, kids, { extra, onUnsafe }));
      }
      if (ec?.serialize) {
        const s = ec.serialize(node, { childrenHtml: kids });
        if (typeof s === 'string') {
          const a = fmtAttrs('div', extra);
          const i = a ? s.indexOf('>') : -1;
          const out =
            i > 0
              ? `${s.slice(0, s[i - 1] === '/' ? i - 1 : i)}${a}${s.slice(s[i - 1] === '/' ? i - 1 : i)}`
              : s;
          return wrapMv(out);
        }
      }
      const { type } = node;
      if (
        type === 'paragraph' &&
        (node.listType === 'bulleted' || node.listType === 'numbered') &&
        isString(node.listId)
      ) {
        const ind =
          typeof node.indent === 'number' && Number.isFinite(node.indent)
            ? node.indent
            : 1;
        const li = `<li${fmtAttrs('li', listItemAttrs(node, node.listType), { style: { 'margin-left': `${ind * 24}px` } })}>${kids}</li>`;
        return node.listType === 'numbered'
          ? `<ol start="${listPos}">${li}</ol>`
          : `<ul>${li}</ul>`;
      }
      const hasTblExtra = Object.keys(node).some(
        (k) => k !== 'type' && k !== 'children'
      );
      if (
        !incEd &&
        (codecs?.useTableSchema || type !== 'table' || hasTblExtra)
      ) {
        const th = encodeHtmlTableNode(
          node,
          kids,
          Boolean(codecs?.useTableSchema || hasTblExtra)
        );
        if (th !== undefined) return th;
      }
      if (type === 'summary') {
        const l = node.level;
        return typeof l === 'number' && Number.isInteger(l) && l >= 1 && l <= 6
          ? `<summary><h${l}>${kids}</h${l}></summary>`
          : `<summary>${kids}</summary>`;
      }
      if (type === 'columnGroup' || type === 'column') {
        const w = node.width;
        return `<div ${A}${type === 'columnGroup' ? 'column-group=""' : `column=""${typeof w === 'number' && Number.isFinite(w) && w > 0 && w !== 1 ? ` ${A}column-width="${w}"` : ''}`}${fmtAttrs('div', extra)}>${kids}</div>`;
      }
      if (type === 'link' || type === 'a') {
        const href = isString(node.url)
          ? decideSafeUrl('navigation', node.url).ok
            ? node.url.trim()
            : sanitizeUrl(node.url)
          : null;
        return `<a${href ? ` href="${escapeHtmlAttr(href)}"` : ''}${serializeAttrs({ rel: isString(node.rel) ? node.rel : undefined, target: isString(node.target) && node.target ? node.target : undefined })}>${kids}</a>`;
      }
      if (
        type === 'codeBlock' ||
        type === 'code_block' ||
        type === 'code-block'
      ) {
        const rawText = plainOf(node);
        const tr = rawText.match(/\n+$/)?.[0].length ?? 0;
        return `<pre${serializeAttrs(undefined, undefined, undefined, {
          [`${A}code-meta`]: isString(node.meta) ? node.meta : undefined,
          [`${A}code-trailing-newlines`]: tr > 0 ? String(tr) : undefined,
          [`${A}language`]:
            (isString(node.language) && node.language) ||
            (isString(node.lang) && node.lang) ||
            undefined,
        })}><code>${clip ? kids : escapeHtmlText(rawText)}</code></pre>`;
      }
      if (type === 'image' || type === 'img') {
        const src = isString(node.url) ? sanitizeUrl(node.url) : null;
        if (!src) return '';
        const img = `<img${serializeAttrs({ alt: isString(node.alt) ? node.alt : undefined, height: typeof node.naturalHeight === 'number' ? String(node.naturalHeight) : undefined, src, width: typeof node.naturalWidth === 'number' ? String(node.naturalWidth) : undefined })}>`;
        const w =
          typeof node.width === 'number' && Number.isFinite(node.width)
            ? `${node.width}px`
            : isString(node.width) && !isUnsafeCssValue(node.width)
              ? node.width
              : undefined;
        return known?.has('image') || clip
          ? `<figure${serializeAttrs(undefined, 'editor-image', w ? { width: w } : undefined)}>${img}<figcaption>${kids}</figcaption></figure>`
          : img;
      }
      if (type === 'heading' || /^h[1-6]$/.test(type)) {
        const l =
          type === 'heading' &&
          typeof node.level === 'number' &&
          node.level >= 1 &&
          node.level <= 6
            ? Math.floor(node.level)
            : Number(type[1]) || 1;
        const hid =
          !extra.id && isString(node.id) && !/^fill\.\d+$/.test(node.id)
            ? refs.has(`heading-${node.id}`)
              ? `heading-${node.id}`
              : refs.has(node.id)
                ? node.id
                : undefined
            : undefined;
        return `<h${l}${fmtAttrs(`h${l}`, { ...extra, ...(hid && { id: hid }) })}>${kids}</h${l}>`;
      }
      const st =
        {
          'block-quote': 'blockquote',
          blockquote: 'blockquote',
          details: 'details',
          hr: 'hr',
          horizontalRule: 'hr',
          p: 'p',
          paragraph: 'p',
        }[type] ?? sanitizeTag(tag, 'div');
      if (st === 'div' && options?.renderFallback) {
        return options.renderFallback(node, [...path]);
      }
      if (st === 'div' && !incEd && !clip) {
        diagnostics.push({
          action: 'replaced',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'element',
          message: `No HTML encoder for "${type}".`,
          model: { path },
          owner: type,
          phase: 'serialize',
          severity: policy === 'reject' ? 'error' : 'warning',
        });
      }
      const nt =
        incEd && !/^(?:p|blockquote|hr|table|details)$/.test(st)
          ? ` data-node-type="${escapeHtmlAttr(type)}"`
          : '';
      const a = /^(?:hr|table|details)$/.test(st) ? '' : fmtAttrs(st, extra);
      return VOID_TAGS.has(st)
        ? `<${st}${nt}${a}>`
        : `<${st}${nt}${a}>${kids}</${st}>`;
    };

    const parts: string[] = [];
    for (let i = 0; i < nodes.length;) {
      const node = nodes[i];
      if (clip && port && hasIndent(node)) {
        const s = i;
        do i += 1;
        while (i < nodes.length && hasIndent(nodes[i]));
        parts.push(port.serialize(nodes.slice(s, i)));
        continue;
      }
      if (clip && isElementNode(node) && listKind(node)) {
        const lt = listKind(node) === 'numbered' ? 'ol' : 'ul';
        const items: string[] = [];
        while (i < nodes.length && isElementNode(nodes[i])) {
          const it = nodes[i] as ElementNode;
          const k = listKind(it);
          if (!k || (k === 'numbered' ? 'ol' : 'ul') !== lt) break;
          items.push(
            `<li${serializeAttrs(undefined, undefined, undefined, listItemAttrs(it, k))}>${it.children.map((c, ci) => serNode(c, [i, ci])).join('')}</li>`
          );
          i += 1;
        }
        parts.push(`<${lt}>${items.join('')}</${lt}>`);
        continue;
      }
      parts.push(serNode(node, [...(options?.basePath ?? []), i]));
      i += 1;
    }
    active.delete(rk);
    return parts.join('');
  };

  const out = renderRoot(options?.root ?? 'main');
  if (roots && !options?.root) {
    for (const r of Object.keys(roots)) {
      if (!visited.has(r)) {
        diagnostics.push({
          code: 'html-unsupported-root',
          impact: 'lossy',
          message: `Omitted root "${r}".`,
          root: r,
          severity: 'warning',
        });
      }
    }
  }
  return incEd ? out : stripHtmlAttrs(out);
}

const serEditorNodes = (
  editor: Editor,
  nodes: readonly Descendant[],
  opts?: SerializeCoreOptions
) =>
  serializeHtmlCore(
    nodes,
    {
      ...opts,
      compiledPlugins: editor.state.plugins,
      editor,
      schema: editor.state.schema,
    },
    [],
    'allow'
  );

/** Shared clipboard HTML serializer used by `html-clipboard.ts`. */
export const serializeEditorNodesToHtml = (
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path = [],
  richOptions?: Readonly<{
    readonly renderFallback: (el: ElementNode, path: Path) => string;
    readonly serializeTable?: SerializeCoreOptions['serializeTable'];
  }>
): string => {
  const port = !basePath.length ? editor.getPort(HtmlCodecPort) : null;
  if (!richOptions && port) return port.serialize(nodes);
  return serEditorNodes(editor, nodes, {
    basePath,
    clipboard: Boolean(richOptions),
    renderFallback: richOptions?.renderFallback,
    serializeTable: richOptions?.serializeTable,
  });
};

function activateListHtml(ed: Editor, resolveMarker?: ListMarkerReader) {
  if (!hasPlugin(ed, 'html')) return undefined;
  setListMarkerReader(ed, resolveMarker);
  const host = (getRawSession(ed) ?? ed.getSession()) as unknown as {
    replacePort?: (t: unknown, i: unknown) => void;
    unregisterPort?: (t: unknown, i: unknown) => void;
  };
  if (
    typeof host?.replacePort !== 'function' ||
    typeof host?.unregisterPort !== 'function'
  ) {
    return () => setListMarkerReader(ed);
  }
  const prior = ed.getPort(HtmlCodecPort);
  const priorHtml = ed.getPort(EditorHtmlApiPort);
  const listHtmlApi = Object.assign(createEditorHtmlApi(ed), {
    [Symbol.for('platejs.vnext.listAwareHtml')]: true,
  }) as unknown as EditorHtmlPortApi;
  let dead = false;
  const codec: HtmlCodecPortApi = {
    parse: (html = '') =>
      ed.getPort(EditorHtmlApiPort)?.deserialize?.(html) ?? [],
    serialize: (list) => {
      host.unregisterPort?.(HtmlCodecPort, codec);
      try {
        const { offset, unit } = resolveIndentOptions(
          pluginOptions(ed, 'indent')
        );
        const okU = /^[a-z%]+$/i.test(unit);
        return list
          .map((node) => {
            const body = prior
              ? prior.serialize([node])
              : serEditorNodes(ed, [node]);
            if (!isElementNode(node)) return body;
            const m = resolveMarker?.(list, node);
            const prot = listItemAttrs(node, m?.type);
            const css: Record<string, string | undefined> = {};
            const addL = (k: string, v: unknown) => {
              if (okU && typeof v === 'number' && Number.isFinite(v)) {
                css[k] = `${v}${unit}`;
              }
            };
            addL(
              'margin-left',
              node.indentStart ??
                (node.indent ? num(node.indent) * offset : undefined)
            );
            addL('margin-right', node.indentEnd);
            addL('text-indent', node.firstLineIndent);
            if (m) {
              if (/^[a-z0-9-]+$/i.test(m.cssStyle)) {
                css['list-style-type'] = m.cssStyle;
              }
              const tag = m.type === 'numbered' ? 'ol' : 'ul';
              return `<${tag}${m.ordinal === undefined ? '' : ` start="${m.ordinal}"`}><li${fmtAttrs('li', prot, { style: css })}>${body}</li></${tag}>`;
            }
            const a = fmtAttrs('p', prot, { style: css });
            return a
              ? body.replace(/^<([a-z0-9]+)/i, (_, t: string) => `<${t}${a}`)
              : body;
          })
          .join('');
      } finally {
        if (!dead) host.replacePort?.(HtmlCodecPort, codec);
        else if (prior && ed.getPort(HtmlCodecPort) === undefined) {
          host.replacePort?.(HtmlCodecPort, prior);
        }
      }
    },
  };
  host.replacePort(HtmlCodecPort, codec);
  host.replacePort(EditorHtmlApiPort, listHtmlApi);
  return () => {
    dead = true;
    setListMarkerReader(ed);
    if (ed.getPort(EditorHtmlApiPort) === listHtmlApi) {
      if (priorHtml) host.replacePort?.(EditorHtmlApiPort, priorHtml);
      else host.unregisterPort?.(EditorHtmlApiPort, listHtmlApi);
    }
    if (ed.getPort(HtmlCodecPort) !== codec) return;
    if (prior) host.replacePort?.(HtmlCodecPort, prior);
    else host.unregisterPort?.(HtmlCodecPort, codec);
  };
}

const hasPendingAuthored = (doc: DocumentValue): boolean => {
  const r = doc.records;
  if (
    r &&
    ((isObj(r.suggestions) && Object.keys(r.suggestions).length > 0) ||
      (isObj(r['authored-changes']) &&
        Object.keys(r['authored-changes']).length > 0))
  ) {
    return true;
  }
  const scan = (l: readonly Descendant[]): boolean =>
    l.some(
      (n) =>
        (Array.isArray((n as Record<string, unknown>).authored) &&
          ((n as Record<string, unknown>).authored as unknown[]).length > 0) ||
        Object.keys(n).some(
          (k) =>
            k.startsWith('suggestion_') &&
            Boolean((n as Record<string, unknown>)[k])
        ) ||
        (isElementNode(n) && scan(n.children))
    );
  return (
    scan(doc.children) ||
    (doc.roots ? Object.values(doc.roots).some(scan) : false)
  );
};
const toSlice = (r: {
  inlineOnly: boolean;
  nodes: Descendant[];
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}) => ({
  content:
    r.inlineOnly &&
    r.nodes.length === 1 &&
    isElementNode(r.nodes[0]) &&
    r.nodes[0].type === 'paragraph'
      ? r.nodes[0].children
      : r.nodes,
  openEnd: 0,
  openStart: 0,
  ...(r.roots && { roots: r.roots }),
});

function createEditorHtmlApi(editor: Editor): HtmlApi {
  const ctx = () => ({
    compiledPlugins: editor.state.plugins,
    editor,
    schema: editor.state.schema,
  });
  const parse = (
    s: string,
    o?: HtmlEditorParseOptions
  ): HtmlDocumentParseResult => {
    assertOpts(o);
    const r = parseHtmlInternal(s, 'document', { ...o, ...ctx() });
    return r.ok
      ? withParsedIds(editor, {
          diagnostics: r.diagnostics,
          document: { children: r.nodes, ...(r.roots && { roots: r.roots }) },
          ok: true,
        })
      : { diagnostics: r.diagnostics, ok: false };
  };
  return {
    deserialize: (html) => {
      const r = parseHtmlInternal(html, 'document', {
        ...ctx(),
        lossPolicy: 'allow',
      });
      return r.ok ? [...r.nodes] : compileHtmlToNodes(html);
    },
    parse,
    parseDocument: parse,
    parseSlice: (s, o): HtmlSliceParseResult => {
      assertOpts(o);
      const r = parseHtmlInternal(s, 'slice', { ...o, ...ctx() });
      return r.ok
        ? { diagnostics: r.diagnostics, ok: true, slice: toSlice(r) }
        : { diagnostics: r.diagnostics, ok: false };
    },
    serialize: (srcOrOpts): HtmlSerializeResult => {
      const isDir =
        srcOrOpts != null &&
        (Array.isArray(srcOrOpts) ||
          (typeof srcOrOpts === 'object' && 'children' in srcOrOpts));
      const opts = isDir
        ? undefined
        : (srcOrOpts as
            | (HtmlEditorSerializeOptions & { includeEditorAttrs?: boolean })
            | undefined);
      if (!isDir) assertOpts(opts);
      const policy = resPolicy(opts?.lossPolicy);
      const proj = opts?.projection;
      if (proj !== undefined && proj !== 'accepted' && proj !== 'proposed') {
        throw new TypeError(PROJ_ERR);
      }
      const target = isDir
        ? (srcOrOpts as DocumentValue | readonly Descendant[])
        : (opts?.document ?? valueGet(editor));
      const rawDoc: DocumentValue =
        'children' in target ? target : { children: target };
      if (!proj && hasPendingAuthored(rawDoc)) throw new TypeError(PROJ_ERR);
      const ap = proj
        ? (editor.getPort(AuthoredPolicyPort) as
            | {
                project?: (
                  d: DocumentValue,
                  m: 'accepted' | 'proposed'
                ) => DocumentValue;
              }
            | undefined)
        : undefined;
      const doc = proj && ap?.project ? ap.project(rawDoc, proj) : rawDoc;
      if (doc.children.some(hasIndent)) {
        const c = editor.getPort(HtmlCodecPort);
        if (c) {
          return { data: c.serialize(doc.children), diagnostics: [], ok: true };
        }
      }
      const ds: HtmlDiagnostic[] = [];
      const data = serializeHtmlCore(
        doc,
        { ...opts, ...ctx(), lossPolicy: policy },
        ds,
        policy
      );
      const part = partErrs(ds);
      if (part) return { diagnostics: part, ok: false };
      const w: HtmlWarningDiagnostic[] = ds.filter(
        (d): d is HtmlWarningDiagnostic => d.severity === 'warning'
      );
      if (doc.meta) {
        for (const key of Object.keys(doc.meta)) {
          w.push({
            code: 'html-unsupported-metadata',
            impact: 'lossy',
            key,
            message: 'HTML omits document metadata.',
            severity: 'warning',
          });
        }
      }
      return { data, diagnostics: w, ok: true };
    },
  };
}

/** Browser-native `DOMParser` HTML plugin with zero `parse5` imports. */
export const HtmlPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(contributionFacet, {
        id: 'html.list-activator',
        pluginKey: 'html',
        value: activateListHtml,
      }),
      provide(formatFacet, {
        codec: {
          deserialize: (i: unknown) =>
            typeof i === 'string' ? compileHtmlToNodes(i) : [],
          serialize: (n: unknown) =>
            serializeHtmlCore(
              Array.isArray(n) ? (n as Descendant[]) : [n as Descendant],
              undefined,
              [],
              'allow'
            ),
        },
        format: 'html',
        key: 'html',
      }),
      ...('inputStages' in htmlInputSlots &&
      Array.isArray(htmlInputSlots.inputStages)
        ? [
            provide(slotFacet, {
              component: htmlInputSlots.inputStages,
              name: 'inputStages',
              pluginKey: 'html',
            }),
          ]
        : []),
      provide(lifecycleFacet, {
        key: 'html',
        mount: ({ editor }) => {
          const api = createEditorHtmlApi(editor);
          const hasSliceContent = (ns: readonly Descendant[]): boolean =>
            ns.some((n) =>
              isTextNode(n)
                ? n.text.length > 0
                : n.type !== 'paragraph' || hasSliceContent(n.children)
            );
          const enc = (nodes: readonly Descendant[]) => {
            if (nodes.some(hasIndent)) {
              const c = editor.getPort(HtmlCodecPort);
              if (c) return c.serialize(nodes);
            }
            return serEditorNodes(editor, nodes);
          };
          editorHtmlTransfers.set(editor, {
            decode: (data, snapshot) => {
              const rawHtml = snapshot.getData('text/html');
              const r = parseHtmlInternal(data, 'slice', {
                compiledPlugins: editor.state.plugins,
                editor,
                lossPolicy: 'allow',
                schema: editor.state.schema,
                skipMaxBytes:
                  Boolean(rawHtml) &&
                  rawHtml !== data &&
                  byteLen(rawHtml) <= DEF_LIM.maxBytes,
                transferSnapshot: snapshot,
              });
              if (!r.ok || r.skippedPlainTextMatch) return null;
              if (
                snapshot.getData('text/plain') &&
                !hasSliceContent(r.nodes) &&
                !/<br\b/i.test(data)
              ) {
                return null;
              }
              return toSlice(r);
            },
            encode: enc,
            parse: (html) => api.deserialize(html),
            serialize: enc,
          });
          (
            getRawSession(editor) as
              | import('../core').InternalSession
              | undefined
          )?.replacePort(
            EditorHtmlApiPort,
            Object.freeze(api) as unknown as EditorHtmlPortApi
          );
          return () => {
            editorHtmlTransfers.delete(editor);
          };
        },
      }),
    ],
    key: 'html',
  });
