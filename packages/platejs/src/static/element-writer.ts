import { isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import {
  isUnsafeCssValue,
  isUnsafeStyleAttr,
  SAFE_HTML_TAGS,
  sanitizeSrcset,
  sanitizeUrl,
  URL_ATTRS,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText, words } from '../core/render-values';
import type { ElementNode, Path, TextNode } from '../core/types';
import { resolveSanitizedAttrs } from '../html/core-html';
import { RAW_SKIP_HTML_TAGS, VOID_HTML_TAGS } from '../html/html-scan';
import { sanitizeHtmlFragment } from '../html/static-html';
import { isReactHookContextError } from './kit';
import type {
  EditorLeafProps,
  StaticReactChildInput,
  StaticReactElement,
  StaticStyleProperties,
} from './types';

const REACT_EL = Symbol.for('react.transitional.element');
/** What React's development server needs on an element, or it throws. */
const REACT_DEBUG = {
  _debugStack: null,
  _debugTask: null,
  _owner: null,
  _store: { validated: 1 },
};
const REACT_CTX = Symbol.for('react.context');
const REACT_PROV = Symbol.for('react.provider');
const REACT_FRAG = Symbol.for('react.fragment');
const REACT_MEMO = Symbol.for('react.memo');
const SAFE_DATA_IMG =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;
const BLOCKED_STATIC_TAGS = new Set<string>([
  ...RAW_SKIP_HTML_TAGS,
  'applet',
  'base',
  'embed',
  'form',
  'frame',
  'frameset',
  'link',
  'meta',
  'param',
]);
const TRUSTED_STATIC_HTML_TAGS = new Set<string>([
  ...SAFE_HTML_TAGS,
  'address',
  'audio',
  'button',
  'canvas',
  'datalist',
  'dfn',
  'dialog',
  'fieldset',
  'footer',
  'header',
  'hgroup',
  'input',
  'label',
  'legend',
  'main',
  'menu',
  'meter',
  'nav',
  'optgroup',
  'option',
  'output',
  'picture',
  'progress',
  'rp',
  'rt',
  'ruby',
  'samp',
  'search',
  'select',
  'source',
  'track',
  'var',
  'video',
]);
const SAFE_TAG_NAME_RE = /^[a-z][a-z0-9-]*$/i;
const UNITLESS_CSS =
  /*#__PURE__*/
  words(
    'animation-iteration-count aspect-ratio column-count fill-opacity flex flex-grow flex-shrink font-weight line-height opacity order orphans scale stroke-opacity stroke-width tab-size widows z-index zoom'
  );
const REACT_ATTRS: Readonly<Record<string, string>> = {
  acceptCharset: 'accept-charset',
  className: 'class',
  colSpan: 'colspan',
  contentEditable: 'contenteditable',
  crossOrigin: 'crossorigin',
  dateTime: 'datetime',
  htmlFor: 'for',
  httpEquiv: 'http-equiv',
  readOnly: 'readonly',
  referrerPolicy: 'referrerpolicy',
  rowSpan: 'rowspan',
  spellCheck: 'spellcheck',
  srcDoc: 'srcdoc',
  srcSet: 'srcset',
  tabIndex: 'tabindex',
  useMap: 'usemap',
};

export const coerceStaticString = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint'
      ? String(v)
      : '';

export const createStaticElement = (
  type: unknown,
  props: Record<string, unknown>,
  children?: unknown,
  key: string | null = null
): StaticReactElement =>
  ({
    $$typeof: REACT_EL,
    ...REACT_DEBUG,
    key,
    props: children !== undefined ? { ...props, children } : props,
    type,
  }) as unknown as StaticReactElement;

/** Invokes a pure function, forwardRef, or arbitrarily nested memo component. */
export function invokeStaticComponent(
  comp: unknown,
  props: Record<string, unknown>
): unknown {
  let cur: unknown = comp;
  for (let i = 0; i < 16 && cur != null; i += 1) {
    if (typeof cur === 'function') {
      return (cur as (p: Record<string, unknown>) => unknown)(props);
    }
    if (typeof cur === 'symbol') return props.children;
    if (typeof cur !== 'object') return null;
    const o = cur as {
      $$typeof?: symbol;
      render?: (p: Record<string, unknown>, ref: null) => unknown;
      type?: unknown;
    };
    if (o.$$typeof === REACT_MEMO && o.type !== undefined) {
      cur = o.type;
      continue;
    }
    if (typeof o.render === 'function') return o.render(props, null);
    if (
      o.$$typeof === REACT_CTX ||
      o.$$typeof === REACT_PROV ||
      o.$$typeof === REACT_FRAG
    ) {
      return props.children;
    }
    if (o.type !== undefined) {
      cur = o.type;
      continue;
    }
    return props.children;
  }
  return null;
}

function serializeStyleObj(
  style: Record<string, unknown>,
  resolveStyleValue: ElementWriterOptions['resolveStyleValue']
): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(style)) {
    if (v == null || v === false || v === '') continue;
    const cssKey = k.startsWith('--')
      ? k
      : k.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);
    const raw =
      typeof v === 'number' &&
      v !== 0 &&
      !cssKey.startsWith('--') &&
      !UNITLESS_CSS.has(cssKey)
        ? `${v}px`
        : coerceStaticString(v);
    const val = resolveStyleValue ? resolveStyleValue(raw) : raw;
    if (
      /^(?:--[\w-]+|-?[a-z_][\w-]*)$/i.test(cssKey) &&
      !isUnsafeCssValue(val)
    ) {
      parts.push(`${cssKey}:${val}`);
    }
  }
  return parts.join(';');
}

const SVG_TAGS =
  /*#__PURE__*/
  words(
    'svg g defs clippath circle ellipse rect image path line polygon polyline text tspan foreignobject lineargradient radialgradient stop marker mask pattern'
  );

interface ElementWriterOptions {
  readonly resolveStyleValue?: (value: string) => string;
  readonly svg?: boolean;
  readonly fallbackOnHookError?: boolean;
  readonly inertRemoteMedia?: boolean;
}

/** Single pure-element HTML writer unwrapping arbitrary memo/forwardRef/fragment/iterable nesting. */
export function renderStaticElementToHtml(
  node: unknown,
  opts: ElementWriterOptions = {},
  depth = 0
): string {
  if (depth > 256 || node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string') {
    return escapeHtmlText(node).replace(/"/gu, '&quot;');
  }
  if (typeof node === 'number' || typeof node === 'bigint') return String(node);
  if (Array.isArray(node)) {
    let out = '';
    for (const item of node) {
      out += renderStaticElementToHtml(item, opts, depth + 1);
    }
    return out;
  }
  if (typeof node !== 'object') return '';
  const rec = node as {
    $$typeof?: symbol;
    props?: Record<string, unknown>;
    type?: unknown;
    [Symbol.iterator]?: () => Iterator<unknown>;
  };
  if (typeof rec.$$typeof !== 'symbol' && rec.type === undefined) {
    if (typeof rec[Symbol.iterator] !== 'function') return '';
    let out = '';
    for (const item of node as Iterable<unknown>) {
      out += renderStaticElementToHtml(item, opts, depth + 1);
    }
    return out;
  }
  const elType = rec.type;
  const props = rec.props ?? {};
  if (elType === REACT_FRAG || typeof elType === 'symbol') {
    return renderStaticElementToHtml(props.children, opts, depth + 1);
  }
  if (typeof elType !== 'string') {
    let rendered: unknown;
    try {
      rendered = invokeStaticComponent(elType, props);
    } catch (error) {
      if (
        !isReactHookContextError(error) ||
        (depth === 0 && !opts.fallbackOnHookError)
      ) {
        throw error;
      }
      rendered =
        props.attributes || props.element
          ? createStaticElement(EditorElement, {
              attributes: props.attributes,
              children: props.children,
            })
          : props.children;
    }
    return renderStaticElementToHtml(rendered, opts, depth + 1);
  }
  const lowerTag = elType.toLowerCase();
  const svg = opts.svg && SVG_TAGS.has(lowerTag);
  if (
    !SAFE_TAG_NAME_RE.test(elType) ||
    (!svg && BLOCKED_STATIC_TAGS.has(lowerTag))
  ) {
    return '';
  }
  if (!svg && !TRUSTED_STATIC_HTML_TAGS.has(lowerTag)) {
    return renderStaticElementToHtml(props.children, opts, depth + 1);
  }

  let attrs = '';
  for (const [key, val] of Object.entries(props)) {
    if (
      val == null ||
      typeof val === 'function' ||
      key === 'children' ||
      key === 'key' ||
      key === 'ref' ||
      key === 'dangerouslySetInnerHTML' ||
      key === 'suppressContentEditableWarning' ||
      key === 'suppressHydrationWarning' ||
      !isSafeObjectKey(key) ||
      !/^[a-z_][a-z0-9_:-]*$/i.test(key)
    ) {
      continue;
    }
    const attrName = Object.hasOwn(REACT_ATTRS, key)
      ? REACT_ATTRS[key]
      : svg
        ? key.replace(
            /^(stroke|clip|fill|stop|text|font|marker)([A-Z])/u,
            (_, base, letter) => `${base}-${letter.toLowerCase()}`
          )
        : key.startsWith('data-') || key.startsWith('aria-')
          ? key
          : key.toLowerCase();
    const lower = attrName.toLowerCase();
    if (lower.startsWith('on') || lower === 'srcdoc') continue;
    if (lower === 'style') {
      const css =
        typeof val === 'object'
          ? serializeStyleObj(
              val as Record<string, unknown>,
              opts.resolveStyleValue
            )
          : typeof val === 'string' && !isUnsafeStyleAttr(val)
            ? val
            : '';
      if (css) attrs += ` style="${escapeHtmlAttr(css)}"`;
      continue;
    }
    if (typeof val === 'boolean') {
      if (
        lower.startsWith('aria-') ||
        lower.startsWith('data-') ||
        lower === 'contenteditable' ||
        lower === 'draggable' ||
        lower === 'spellcheck'
      ) {
        attrs += ` ${attrName}="${val}"`;
      } else if (val) {
        attrs += ` ${attrName}=""`;
      }
      continue;
    }
    const value = coerceStaticString(val);
    if (URL_ATTRS.has(lower)) {
      if (opts.inertRemoteMedia) {
        const res = resolveSanitizedAttrs(
          { [lower]: value },
          undefined,
          undefined,
          undefined,
          { inertRemoteMedia: true }
        );
        for (const e of res.attrs.values()) {
          attrs += ` ${e.name}="${escapeHtmlAttr(e.value)}"`;
        }
        continue;
      }
      const safe =
        lower === 'srcset'
          ? sanitizeSrcset(value)
          : svg &&
              lowerTag === 'image' &&
              lower === 'href' &&
              (value.startsWith('blob:') || SAFE_DATA_IMG.test(value))
            ? value
            : lowerTag === 'img' &&
                lower === 'src' &&
                SAFE_DATA_IMG.test(value.trim())
              ? value.trim()
              : sanitizeUrl(value);
      if (safe !== null) attrs += ` ${attrName}="${escapeHtmlAttr(safe)}"`;
    } else {
      attrs += ` ${attrName}="${escapeHtmlAttr(value)}"`;
    }
  }
  if (VOID_HTML_TAGS.has(lowerTag)) return `<${elType}${attrs}/>`;
  const raw = (
    props.dangerouslySetInnerHTML as { __html?: unknown } | undefined
  )?.__html;
  const inner =
    typeof raw === 'string'
      ? sanitizeHtmlFragment(raw, { inertRemoteMedia: opts.inertRemoteMedia })
      : renderStaticElementToHtml(props.children, opts, depth + 1);
  return `<${elType}${attrs}>${inner}</${elType}>`;
}

/** Default static element wrapper rendering an HTML tag with merged attributes and styles. */
export function EditorElement<TElement = ElementNode, TPlugin = unknown>({
  as = 'div',
  attributes,
  children,
  className,
  editor: _editor,
  element: _element,
  path: _path,
  plugin: _plugin,
  slots: _slots,
  style,
  ...rest
}: {
  readonly as?: string;
  readonly attributes?: any;
  readonly children?: StaticReactChildInput;
  readonly className?: string;
  readonly editor?: Editor;
  readonly element?: TElement extends { readonly __nodeType?: infer N }
    ? N extends ElementNode
      ? ElementNode extends N
        ? any
        : N
      : any
    : TElement extends ElementNode
      ? ElementNode extends TElement
        ? any
        : TElement
      : any;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly slots?: any;
  readonly style?: StaticStyleProperties;
  readonly [key: string]: unknown;
}): StaticReactElement {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (
      v !== undefined &&
      (k.startsWith('data-') ||
        k.startsWith('aria-') ||
        k === 'id' ||
        k === 'role' ||
        k === 'title')
    ) {
      extra[k] = v;
    }
  }
  const attrObj = (
    attributes && typeof attributes === 'object' ? attributes : {}
  ) as Record<string, unknown>;
  if (rest.ref !== undefined) {
    const refs = [attrObj.ref, rest.ref];
    extra.ref = (node: unknown) => {
      const cleanups = refs.map((r) => {
        if (typeof r === 'function') {
          const c = r(node);
          return typeof c === 'function' ? c : () => r(null);
        }
        if (r && typeof r === 'object' && 'current' in r) {
          r.current = node;
          return () => {
            r.current = null;
          };
        }
        return undefined;
      });
      return () => {
        for (const c of cleanups) c?.();
      };
    };
  }
  const attrCls =
    typeof attrObj.className === 'string' ? attrObj.className : undefined;
  const mergedCls =
    attrCls && className ? `${attrCls} ${className}` : (className ?? attrCls);
  const attrStyle =
    attrObj.style &&
    typeof attrObj.style === 'object' &&
    !Array.isArray(attrObj.style)
      ? (attrObj.style as Record<string, unknown>)
      : undefined;
  const ownStyle =
    style && typeof style === 'object' && !Array.isArray(style)
      ? (style as Record<string, unknown>)
      : undefined;
  const baseStyle =
    !attrObj['data-editor-inline'] && as === 'div'
      ? { position: 'relative' }
      : undefined;
  const mergedStyle =
    baseStyle || attrStyle || ownStyle
      ? { ...baseStyle, ...attrStyle, ...ownStyle }
      : undefined;
  return createStaticElement(
    as,
    {
      ...attrObj,
      ...extra,
      ...(mergedCls !== undefined ? { className: mergedCls } : {}),
      ...(mergedStyle !== undefined ? { style: mergedStyle } : {}),
    },
    VOID_TAGS.has(as.toLowerCase()) ? undefined : children
  );
}

/** Default static leaf wrapper rendering a span or custom tag with merged attributes. */
export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): StaticReactElement {
  return createStaticElement(
    as,
    {
      ...attributes,
      ...(className !== undefined ? { className } : {}),
      ...(style !== undefined ? { style } : {}),
    },
    children
  );
}
