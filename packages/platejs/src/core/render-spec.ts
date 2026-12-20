import { isSafeObjectKey } from './clone';
import { editOnly } from './edit-only';
import { injectedAnchors } from './injected-anchor';
import { isNumber, isString } from './plugin-utils';
import type {
  CompiledKit,
  DOMElementSpecHint,
  DOMLeafSpecHint,
} from './plugins';
import {
  decodeHtmlEntities,
  decodeUrlEntities,
  urlHead,
  stripCssComments,
  splitSrcsetCandidates,
  hasAsciiControl,
  tagMap,
  words,
} from './render-values';
import type { CompiledSchema } from './schema';
import type { Descendant, ElementNode, Path } from './types';

export const joinCls = (a: string, b?: string): string =>
  b ? (a ? `${a} ${b}` : b) : a;

const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
export const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i;
const ALLOWED_URL_SCHEMES = words('http https mailto tel');
const URL_INVISIBLE_RE = /[\p{Cf}\u180E\u2028\u2029]/u;
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|\/\*|\*\/|!\s*important\b|(?:^|[^a-zA-Z0-9_-])(?:url|-webkit-image-set|image-set|image|src|cross-fade|attr|var|expression)\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding)/i;

const SAFE_CSS_PROPERTIES = words(
  [
    'background background-color color direction display height letter-spacing line-height list-style-type max-height max-width min-height min-width opacity orphans vertical-align white-space widows width word-break',
    'break-after break-before break-inside page-break-after page-break-before page-break-inside',
    'border border-bottom border-collapse border-color border-left border-radius border-right border-style border-top border-width',
    'font-family font-size font-style font-weight text-align text-decoration text-indent text-transform',
    'margin margin-bottom margin-inline-end margin-inline-start margin-left margin-right margin-top',
    'padding padding-bottom padding-inline-end padding-inline-start padding-left padding-right padding-top',
  ].join(' ')
);

/** Safe allowlisted HTML element tag names. */
export const SAFE_HTML_TAGS =
  /*#__PURE__*/
  words(
    'a abbr article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr'
  );

/** Void HTML element tags that never emit a closing tag. */
export const VOID_TAGS =
  /*#__PURE__*/
  words('br col hr img wbr');
/** HTML element tags whose direct children render in inline content flow. */
export const INLINE_CONTENT_TAGS =
  /*#__PURE__*/
  words(
    'a abbr b bdi bdo cite code del em i ins kbd mark q s small span strong sub sup time u'
  );

/** Attributes whose values are URLs and must pass URL sanitization. */
export const URL_ATTRS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'action cite formaction href longdesc ping poster src srcdoc srcset usemap xlink:href xml:base'
  );

const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;

const BLOCKED_UNTRUSTED_ATTRS = words(
  [
    'background contenteditable data data-authored data-dom-content data-dom-wrappers data-editor data-foreign-surface data-node-key data-node-type dynsrc id is lowsrc name slot srcdoc xml:base',
    'data-comment data-comment-id data-comment-ids data-suggestion data-suggestion-id data-suggestion-ids',
  ].join(' ')
);

const BLOCKED_EXTRA_ATTRS = words(
  'download formaction ping popover popovertarget popovertargetaction xlink:href'
);

export const INERT_ATTR_OPTS = { inertRemoteMedia: true } as const;

const isReservedInternalAttr = (lower: string): boolean =>
  BLOCKED_UNTRUSTED_ATTRS.has(lower) ||
  lower.startsWith('data-authored-') ||
  lower.startsWith('data-editor-') ||
  lower.startsWith('data-slate-') ||
  lower.startsWith('data-widget-');

const isSafeRasterDataImageUrl = (raw: string): string | null => {
  if (hasAsciiControl(raw, true)) return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return null;
  return trimmed;
};

const isRemoteMediaUrl = (raw: string): boolean => {
  const trimmed = raw.trim();
  return (
    Boolean(trimmed) &&
    (REMOTE_MEDIA_URL_RE.test(trimmed) ||
      (trimmed.includes('&') &&
        REMOTE_MEDIA_URL_RE.test(decodeHtmlEntities(trimmed).trim())))
  );
};

const checkUrlTrimmed = (raw: string, rejectAmpHead = false): string | null => {
  if (hasAsciiControl(raw, true)) return null;
  const url = raw.trim();
  const head = urlHead(url);
  if (
    !url ||
    /^\\|^\/[/\\]/.test(url) ||
    URL_INVISIBLE_RE.test(head) ||
    (rejectAmpHead && head.includes('&'))
  ) {
    return null;
  }
  const scheme = URL_SCHEME_RE.exec(url)?.[1].toLowerCase();
  if (!scheme) return /[:\s]/.test(head) ? null : url;
  if (!ALLOWED_URL_SCHEMES.has(scheme)) return null;
  if (scheme === 'http' || scheme === 'https') {
    const rest = url.slice(scheme.length + 1);
    if (!rest.startsWith('//') || rest.length <= 2) return null;
  }
  return url;
};

// Explicit URL scheme allowlist: http, https, mailto, tel, or safe relative URLs.
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (!isString(raw)) return null;
  const trimmed = checkUrlTrimmed(raw);
  if (!trimmed) return null;
  if (
    trimmed.includes('&') &&
    !checkUrlTrimmed(decodeUrlEntities(trimmed, 4), true)
  ) {
    return null;
  }
  return trimmed;
}

/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  if (!isString(raw) || hasAsciiControl(raw)) return null;
  const candidates = splitSrcsetCandidates(raw);
  return candidates.length === 0 ||
    candidates.some((item) => sanitizeUrl(item.url) === null)
    ? null
    : raw.trim();
}

const VALID_CSS_PROP_RE = /^(?:--[a-z0-9_-]+|-?[a-z_][a-z0-9_-]*)$/i;
const UNDECODED_STYLE_ENTITY_RE =
  /&(?:#[xX]?[0-9a-fA-F]+;?|[a-zA-Z][a-zA-Z0-9]{1,31};)/;

/** Returns true when a CSS value contains script, URL, or injection tokens. */
export function isUnsafeCssValue(raw: string): boolean {
  return (
    !isString(raw) || hasAsciiControl(raw) || UNSAFE_CSS_VALUE_RE.test(raw)
  );
}

/** Returns true when a raw inline HTML `style` attribute contains unsafe syntax or declaration values. */
export function isUnsafeStyleAttr(raw: string): boolean {
  if (
    !isString(raw) ||
    hasAsciiControl(raw) ||
    UNDECODED_STYLE_ENTITY_RE.test(raw)
  ) {
    return true;
  }
  for (const decl of raw.split(';')) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    if (/^font-family\s*:\s*(?:"[^"\\;{}]*"|'[^'\\;{}]*')$/i.test(trimmed)) {
      continue;
    }
    if (isUnsafeCssValue(trimmed)) return true;
    const colon = trimmed.indexOf(':');
    if (
      colon !== -1 &&
      !VALID_CSS_PROP_RE.test(trimmed.slice(0, colon).trim())
    ) {
      return true;
    }
  }
  return false;
}

const safeLowerTag = (tag: unknown): string | null => {
  if (!isString(tag) || !SAFE_TAG_RE.test(tag)) return null;
  const lower = tag.toLowerCase();
  return SAFE_HTML_TAGS.has(lower) ? lower : null;
};

/** Restricts an HTML tag name to the safe element allowlist. */
export function sanitizeTag(tag: string, fallback = 'div'): string {
  return safeLowerTag(tag) ?? safeLowerTag(fallback) ?? 'div';
}

const toKebab = (prop: string): string =>
  prop.startsWith('--')
    ? prop
    : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

const SAFE_CSS_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;

const isSafeCssProperty = (prop: string): boolean =>
  SAFE_CSS_PROPERTIES.has(prop) ||
  (prop.startsWith('--') && SAFE_CSS_CUSTOM_PROP_RE.test(prop));

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (!isString(raw)) return '';
  let out = '';
  for (const decl of stripCssComments(raw).split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const rawProp = decl.slice(0, colon).trim();
    const prop = rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val && isSafeCssProperty(prop) && !isUnsafeCssValue(val)) {
      out += `${prop}:${val};`;
    }
  }
  return out;
}

/** Serializes a structured CSS style map into a sanitized inline style string. */
export function serializeStyle(
  style: Readonly<Record<string, string | number | undefined>> | undefined
): string {
  if (!style) return '';
  let out = '';
  for (const [key, val] of Object.entries(style)) {
    if (val === undefined || val === '') continue;
    const prop = key.startsWith('--') ? key : toKebab(key).toLowerCase();
    const strVal = String(val).trim();
    if (isSafeCssProperty(prop) && !isUnsafeCssValue(strVal)) {
      out += `${prop}:${strVal};`;
    }
  }
  return out;
}

/** Resolved sanitized attribute map, className, and inline style produced by resolveSanitizedAttrs. */
export interface ResolvedSanitizedAttrs {
  readonly attrs: ReadonlyMap<
    string,
    { readonly name: string; readonly value: string }
  >;
  readonly className: string;
  readonly style: string;
}

/** Resolves sanitized attributes, merged className, and merged style for both HTML serialization and live DOM patching. */
export function resolveSanitizedAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  options?: { readonly inertRemoteMedia?: boolean }
): ResolvedSanitizedAttrs {
  const emitted = new Map<string, { readonly name: string; value: string }>();
  let mergedClass = className ?? '';
  let mergedStyle = serializeStyle(style);
  const inertRemoteMedia = options?.inertRemoteMedia === true;

  const setAttr = (name: string, value: string, key = name) =>
    emitted.set(key, { name, value });

  const applyEntry = (k: string, v: string, isProtected: boolean): void => {
    const lower = k.toLowerCase();
    if (
      !isSafeObjectKey(k) ||
      !isSafeObjectKey(lower) ||
      lower.startsWith('on') ||
      !SAFE_ATTR_NAME_RE.test(k)
    ) {
      return;
    }
    if (lower === 'class') {
      mergedClass = joinCls(mergedClass, v);
      return;
    }
    if (lower === 'style') {
      mergedStyle += sanitizeStyleString(v);
      return;
    }
    if (isProtected) {
      setAttr(k, v, lower);
      return;
    }
    if (isReservedInternalAttr(lower) || BLOCKED_EXTRA_ATTRS.has(lower)) return;
    if (lower === 'srcset') {
      if (inertRemoteMedia) {
        if (hasAsciiControl(v)) return;
        const safeParts: string[] = [];
        const inertParts: string[] = [];
        for (const { url, descriptor } of splitSrcsetCandidates(v)) {
          const candidate = descriptor ? `${url} ${descriptor}` : url;
          if (isRemoteMediaUrl(url)) inertParts.push(candidate);
          else if (sanitizeUrl(url) !== null) safeParts.push(candidate);
        }
        if (safeParts.length > 0) setAttr('srcset', safeParts.join(', '));
        if (inertParts.length > 0) {
          setAttr('data-inert-srcset', inertParts.join(', '));
        }
      } else {
        const safeSrcset = sanitizeSrcset(v);
        if (safeSrcset !== null) setAttr(lower, safeSrcset);
      }
      return;
    }
    if (
      inertRemoteMedia &&
      (lower === 'src' || lower === 'poster') &&
      isRemoteMediaUrl(v)
    ) {
      if (!hasAsciiControl(v)) setAttr(`data-inert-${lower}`, v.trim());
    } else if (URL_ATTRS.has(lower)) {
      const safeUrl =
        sanitizeUrl(v) ??
        (lower === 'src' ? isSafeRasterDataImageUrl(v) : null);
      if (safeUrl !== null) setAttr(lower, safeUrl);
    } else {
      setAttr(k, v, lower);
    }
  };

  for (const [src, isProtected] of [
    [attrs, false],
    [protectedAttrs, true],
  ] as const) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v !== undefined) applyEntry(k, v, isProtected);
    }
  }

  return { attrs: emitted, className: mergedClass, style: mergedStyle };
}

/** Returns true for internal editor/widget/reserved attribute names that DOM patching must never strip. */
export function isProtectedEditorAttr(attrName: string): boolean {
  return isReservedInternalAttr(attrName.toLowerCase());
}

/** Reserved internal DOM attributes managed by the core HTML renderer. */
export const CORE_INTERNAL_EDITOR_ATTRS =
  /*#__PURE__*/
  words(
    'data-editor data-editor-align data-editor-external-text data-editor-external-text-path data-editor-inline data-editor-length data-editor-node data-editor-node-key data-editor-root data-editor-string data-editor-type data-editor-virtualized data-editor-void data-editor-zero-width'
  );

const DEFAULT_TAG_MAP = tagMap('blockquote li ol table tr ul', {
  'bulleted-list': 'ul',
  'code-block': 'pre',
  'code-line': 'code',
  codeBlock: 'pre',
  codeLine: 'code',
  code_block: 'pre',
  code_line: 'code',
  'list-item': 'li',
  'numbered-list': 'ol',
  'table-row': 'tr',
  tableRow: 'tr',
});

const clampTableSpan = (v: unknown): number =>
  isNumber(v) && Number.isFinite(v) ? Math.min(1000, Math.floor(v)) : 1;

/** Resolves the default safe HTML tag and attributes for a document element. */
export function defaultElementSpec(
  el: ElementNode,
  options?: {
    readonly includeEditorAttrs?: boolean;
    readonly insideInline?: boolean;
    readonly schema?: CompiledSchema;
  }
): DOMElementSpecHint {
  const mapped = DEFAULT_TAG_MAP[el.type];
  if (mapped) return { tag: mapped };
  switch (el.type) {
    case 'paragraph':
    case 'p': {
      return options?.includeEditorAttrs
        ? { className: 'editor-paragraph', tag: el.type === 'p' ? 'p' : 'div' }
        : { tag: 'p' };
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
    case 'heading': {
      let tag: string = el.type;
      if (tag === 'heading') {
        const level = Number(el.level);
        tag = `h${
          Number.isFinite(level)
            ? Math.min(6, Math.max(1, Math.floor(level)))
            : 1
        }`;
      }
      return options?.includeEditorAttrs
        ? { className: 'editor-heading', tag }
        : { tag };
    }
    case 'tableCell':
    case 'tableHeader':
    case 'table-cell':
    case 'table-header':
    case 'td':
    case 'th': {
      const cs = clampTableSpan(el.colSpan);
      const rs = clampTableSpan(el.rowSpan);
      return {
        attrs: {
          ...(cs > 1 ? { colspan: String(cs) } : {}),
          ...(rs > 1 ? { rowspan: String(rs) } : {}),
        },
        tag: /h/i.test(el.type) ? 'th' : 'td',
      };
    }
    case 'a':
    case 'link': {
      const href = isString(el.url) ? sanitizeUrl(el.url) : null;
      return {
        attrs: { 'data-semantic-link': 'true', ...(href ? { href } : {}) },
        tag: 'a',
      };
    }
    case 'img':
    case 'image': {
      const rawSrc = isString(el.url) ? el.url : isString(el.src) ? el.src : '';
      const src = rawSrc
        ? (sanitizeUrl(rawSrc) ?? isSafeRasterDataImageUrl(rawSrc))
        : null;
      return {
        attrs: {
          ...(src ? { src } : {}),
          ...(isString(el.alt) ? { alt: el.alt } : {}),
        },
        tag: 'img',
        void: true,
      };
    }
    case 'horizontalRule':
    case 'hr': {
      return { tag: 'hr', void: true };
    }
    default: {
      return {
        tag:
          options?.insideInline || options?.schema?.isInline(el.type)
            ? 'span'
            : 'div',
        ...(options?.schema?.isVoid(el.type) ? { void: true } : {}),
      };
    }
  }
}

/** Visit the props that installed plugins contribute to a rendered element or text leaf. */
export function forEachInjectProp(
  kit: CompiledKit,
  node: Descendant,
  path: Path,
  isEl: boolean,
  readOnly: boolean | undefined,
  editor: unknown,
  getBaseProps: () => Record<string, unknown>,
  onEntry: (k: string, v: unknown) => void
): void {
  for (const entry of kit.injects) {
    if (readOnly && editOnly(kit.pluginsByKey.get(entry.pluginKey), 'inject')) {
      continue;
    }
    if (isEl ? entry.inject.isLeaf === true : entry.inject.isElement === true) {
      continue;
    }
    const targetPlugins =
      entry.targetPlugins ??
      (entry.inject.targetPlugins as readonly string[] | undefined);
    if (
      Array.isArray(targetPlugins) &&
      targetPlugins.length > 0 &&
      (!isEl || !targetPlugins.includes((node as ElementNode).type))
    ) {
      continue;
    }
    const cfg = entry.inject.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly styleKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!cfg) continue;
    const isObj = typeof cfg === 'object';
    const nodeKey = isObj && isString(cfg.nodeKey) ? cfg.nodeKey : undefined;
    const nodeValue =
      nodeKey !== undefined
        ? (node as Record<string, unknown>)[nodeKey]
        : undefined;
    if (nodeKey !== undefined && nodeValue === undefined) continue;
    const baseProps = getBaseProps();
    const injectCtx: Record<string, unknown> = {
      ...(editor !== undefined ? { editor } : {}),
      ...(isEl ? { element: node } : { leaf: node, text: node }),
      node,
      nodeProps: {
        ...baseProps,
        ...(isEl ? { element: node } : { leaf: node, text: node }),
        node,
        path,
      },
      nodeValue,
      ...(entry.options ? { options: entry.options } : {}),
      path,
      props: baseProps,
    };
    if (
      isObj &&
      typeof cfg.query === 'function' &&
      !runSafe(() => cfg.query?.(injectCtx))
    ) {
      continue;
    }
    if (isObj && cfg.styleKey && nodeValue != null && !cfg.transformProps) {
      onEntry('style', { [cfg.styleKey]: nodeValue });
    }
    const fn = typeof cfg === 'function' ? cfg : cfg.transformProps;
    const extra =
      typeof fn === 'function' ? runSafe(() => fn(injectCtx)) : null;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;
    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
      if (
        v == null ||
        (v === false && k !== 'contentEditable' && k !== 'spellCheck') ||
        !isSafeObjectKey(k) ||
        !isSafeObjectKey(k.toLowerCase())
      ) {
        continue;
      }
      if (/^data-editor-(selected|selection-mode)$/i.test(k)) {
        throw new Error(`${k} is reserved by the editor`);
      }
      onEntry(k, v === false ? 'false' : v);
    }
  }
}

const runSafe = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

export function injectProps(
  spec: DOMLeafSpecHint,
  node: Descendant,
  path: Path,
  kit: CompiledKit,
  editor: unknown,
  readOnly: boolean | undefined,
  leafAttr?: (key: string, value: unknown) => boolean
) {
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let modified = false;

  const mergeClass = (prev: string | undefined, next: string): string => {
    if (leafAttr) return joinCls(prev ?? '', next);
    if (!prev) return next;
    if (next === prev || next.startsWith(`${prev} `)) return next;
    if (prev.includes(next)) return prev;
    return `${prev} ${next}`;
  };

  forEachInjectProp(
    kit,
    node,
    path,
    !leafAttr,
    readOnly,
    editor,
    () => ({
      ...spec.attrs,
      ...attrs,
      ...(className ? { className } : {}),
      ...(spec.style || style ? { style: { ...spec.style, ...style } } : {}),
    }),
    (k, v) => {
      if (leafAttr && typeof v === 'function') {
        leafAttr(k, v);
        return;
      }
      if (k === 'className' || k === 'class') {
        if (isString(v) && v) {
          className = mergeClass(className, v);
          modified = true;
        }
      } else if (k === 'style') {
        if (isString(v)) {
          attrs ??= { ...spec.attrs };
          attrs.style = attrs.style ? `${attrs.style};${v}` : v;
          modified = true;
        } else if (typeof v === 'object' && !Array.isArray(v)) {
          style ??= { ...spec.style };
          for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
            if (isSafeObjectKey(sk) && (isString(sv) || isNumber(sv))) {
              style[sk] = sv;
              modified = true;
            }
          }
        }
      } else if (v === true || isString(v) || isNumber(v)) {
        if (leafAttr?.(k, v)) return;
        attrs ??= { ...spec.attrs };
        attrs[k] = String(v);
        if (!leafAttr && k === 'id') {
          if (isString(v) && /^[a-zA-Z]\w{0,31}-[\w-]{1,80}$/.test(v)) {
            injectedAnchors.set(attrs, v);
          } else {
            injectedAnchors.delete(attrs);
          }
        }
        modified = true;
      }
    }
  );

  return { attrs, className, style, modified };
}

/** Applies kit.injects `nodeProps.transformProps` to a DOMElementSpecHint safely. */
export function applyKitInjectsToSpec(
  spec: DOMElementSpecHint,
  el: ElementNode,
  path: Path,
  kit?: CompiledKit,
  editor?: unknown,
  readOnly?: boolean
): DOMElementSpecHint {
  const wrapChildrenSlots = kit?.slots.get('wrapNodeChildren');
  if (!kit || (kit.injects.length === 0 && !wrapChildrenSlots?.length)) {
    return spec;
  }
  const injected = injectProps(spec, el, path, kit, editor, readOnly);
  const { attrs, className, style } = injected;
  let { modified } = injected;
  let wrappers = spec.wrappers ? [...spec.wrappers] : undefined;

  if (
    wrapChildrenSlots &&
    wrapChildrenSlots.length > 0 &&
    editor !== undefined
  ) {
    for (const slotEntry of [...wrapChildrenSlots].reverse()) {
      if (
        readOnly &&
        editOnly(kit.pluginsByKey.get(slotEntry.pluginKey), 'slots')
      ) {
        continue;
      }
      const comp = slotEntry.component as
        | {
            readonly domSpec?: (ctx: {
              readonly editor: unknown;
              readonly element: ElementNode;
              readonly path: Path;
            }) => unknown;
          }
        | undefined;
      if (typeof comp?.domSpec !== 'function') continue;
      const res = runSafe(() => comp.domSpec?.({ editor, element: el, path }));
      if (Array.isArray(res) && res.length > 0) {
        wrappers ??= [];
        for (const w of res) {
          if (
            w &&
            typeof w === 'object' &&
            typeof (w as { tag?: unknown }).tag === 'string'
          ) {
            wrappers.push(
              w as NonNullable<DOMElementSpecHint['wrappers']>[number]
            );
            modified = true;
          }
        }
      }
    }
  }

  return modified
    ? {
        ...spec,
        ...(attrs !== undefined ? { attrs } : {}),
        ...(className !== undefined ? { className } : {}),
        ...(style !== undefined ? { style } : {}),
        ...(wrappers !== undefined ? { wrappers } : {}),
      }
    : spec;
}

/** Allowed block text-alignment attribute values. */
export const VALID_ALIGNS =
  /*#__PURE__*/
  words('left center right justify');
