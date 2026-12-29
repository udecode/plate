import { isSafeObjectKey } from '../core/clone';
import { isObj } from '../core/plugin-utils';
import * as RS from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText, words } from '../core/render-values';
import type { ElementNode, TextNode } from '../core/types';
import {
  RAW_SKIP_HTML_TAGS,
  sanitizeHtmlFragment,
  VOID_HTML_TAGS,
} from '../html/engine/write';
import type * as T from './types';

const EL = Symbol.for('react.transitional.element');
const CTX = Symbol.for('react.context');
const PROV = Symbol.for('react.provider');
const FRAG = Symbol.for('react.fragment');
const MEMO = Symbol.for('react.memo');
const DATA_IMG =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;
/*#__PURE__*/
const BLOCKED = new Set([
  ...RAW_SKIP_HTML_TAGS,
  ...words('applet base embed form frame frameset link meta param'),
]);
/*#__PURE__*/
const TRUSTED = new Set([
  ...RS.SAFE_HTML_TAGS,
  ...words(
    'address audio button canvas datalist dfn dialog fieldset footer header hgroup input label legend main menu meter nav optgroup option output picture progress rp rt ruby samp search select source track var video'
  ),
]);
/*#__PURE__*/
const UNITLESS = words(
  'animation-iteration-count aspect-ratio column-count fill-opacity flex flex-grow flex-shrink font-weight line-height opacity order orphans scale stroke-opacity stroke-width tab-size widows z-index zoom'
);
/*#__PURE__*/
const SVG = words(
  'svg g defs clippath circle ellipse rect image path line polygon polyline text tspan foreignobject lineargradient radialgradient stop marker mask pattern'
);
const R_ATTRS: Record<string, string> = {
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
/*#__PURE__*/
const SKIP = words(
  'children dangerouslySetInnerHTML key ref suppressContentEditableWarning suppressHydrationWarning'
);
const HOOK_ERR =
  /invalid hook call|resolveDispatcher|dispatcher\.use[A-Z]|reading 'use[A-Z]|must be used (?:inside|within)|Rendered (?:more|fewer) hooks|ReactCurrentDispatcher|Minified React error #(?:300|310|321)\b/i;

export const coerceStaticString = (v: unknown) =>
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
) =>
  ({
    $$typeof: EL,
    _debugStack: null,
    _debugTask: null,
    _owner: null,
    _store: { validated: 1 },
    key,
    props: children !== undefined ? { ...props, children } : props,
    type,
  }) as unknown as T.StaticReactElement;

export const invokeStaticComponent = (
  comp: unknown,
  props: Record<string, unknown>
): unknown => {
  for (let i = 0, cur: unknown = comp; i < 16 && cur != null; i += 1) {
    if (typeof cur === 'function') return cur(props);
    if (typeof cur !== 'object') {
      return typeof cur === 'symbol' ? props.children : null;
    }
    const o = cur as {
      $$typeof?: symbol;
      render?: (p: Record<string, unknown>, r: null) => unknown;
      type?: unknown;
    };
    if (typeof o.render === 'function') return o.render(props, null);
    if (
      o.$$typeof === CTX ||
      o.$$typeof === PROV ||
      o.$$typeof === FRAG ||
      (o.$$typeof !== MEMO && o.type === undefined)
    ) {
      return props.children;
    }
    cur = o.type;
  }
  return null;
};

const writeStyle = (s: Record<string, unknown>, res?: (v: string) => string) =>
  Object.entries(s)
    .flatMap(([k, v]) => {
      if (v == null || v === false || v === '') return [];
      const ck = k.startsWith('--')
        ? k
        : k.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);
      const raw =
        typeof v === 'number' && v && !ck.startsWith('--') && !UNITLESS.has(ck)
          ? `${v}px`
          : coerceStaticString(v);
      const val = res ? res(raw) : raw;
      return /^(?:--[\w-]+|-?[a-z_][\w-]*)$/i.test(ck) &&
        !RS.isUnsafeCssValue(val)
        ? [`${ck}:${val}`]
        : [];
    })
    .join(';');

/** Pure-element HTML serializer unwrapping memo, forwardRef, fragment, and iterable nesting. */
export function renderStaticElementToHtml(
  node: unknown,
  opts: {
    readonly fallbackOnHookError?: boolean;
    readonly inertRemoteMedia?: boolean;
    readonly resolveStyleValue?: (v: string) => string;
    readonly svg?: boolean;
  } = {},
  depth = 0
): string {
  if (depth > 256 || node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string') {
    return escapeHtmlText(node).replace(/"/gu, '&quot;');
  }
  if (typeof node === 'number' || typeof node === 'bigint') return String(node);
  const sub = (x: unknown) => renderStaticElementToHtml(x, opts, depth + 1);
  if (Array.isArray(node)) return node.map(sub).join('');
  if (typeof node !== 'object') return '';
  const rec = node as {
    $$typeof?: symbol;
    props?: Record<string, unknown>;
    type?: unknown;
    [Symbol.iterator]?: () => Iterator<unknown>;
  };
  if (typeof rec.$$typeof !== 'symbol' && rec.type === undefined) {
    return typeof rec[Symbol.iterator] === 'function'
      ? Array.from(node as Iterable<unknown>, sub).join('')
      : '';
  }
  const [type, props] = [rec.type, rec.props ?? {}];
  if (type === FRAG || typeof type === 'symbol') return sub(props.children);
  if (typeof type !== 'string') {
    try {
      return sub(invokeStaticComponent(type, props));
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          !(error instanceof ReferenceError) &&
          HOOK_ERR.test(error.message)
        ) ||
        (depth === 0 && !opts.fallbackOnHookError)
      ) {
        throw error;
      }
      return sub(
        props.attributes || props.element
          ? createStaticElement(EditorElement, {
              attributes: props.attributes,
              children: props.children,
            })
          : props.children
      );
    }
  }
  const lo = type.toLowerCase();
  const isSvg = Boolean(opts.svg && SVG.has(lo));
  if (!/^[a-z][a-z0-9-]*$/i.test(type) || (!isSvg && BLOCKED.has(lo))) {
    return '';
  }
  if (!isSvg && !TRUSTED.has(lo)) return sub(props.children);
  let attrs = '';
  for (const [k, v] of Object.entries(props)) {
    if (
      v == null ||
      typeof v === 'function' ||
      SKIP.has(k) ||
      !isSafeObjectKey(k) ||
      !/^[a-z_][a-z0-9_:-]*$/i.test(k)
    ) {
      continue;
    }
    const name =
      R_ATTRS[k] ??
      (isSvg
        ? k.replace(
            /^(stroke|clip|fill|stop|text|font|marker)([A-Z])/u,
            (_, b, l) => `${b}-${l.toLowerCase()}`
          )
        : /^(?:data-|aria-)/.test(k)
          ? k
          : k.toLowerCase());
    const lc = name.toLowerCase();
    if (lc.startsWith('on') || lc === 'srcdoc') continue;
    if (lc === 'style') {
      const css =
        typeof v === 'object'
          ? writeStyle(v as Record<string, unknown>, opts.resolveStyleValue)
          : typeof v === 'string' && !RS.isUnsafeStyleAttr(v)
            ? v
            : '';
      if (css) attrs += ` style="${escapeHtmlAttr(css)}"`;
    } else if (!isSvg && typeof v === 'boolean') {
      if (/^(?:aria-|data-|contenteditable$|draggable$|spellcheck$)/.test(lc)) {
        attrs += ` ${name}="${String(v)}"`;
      } else if (v) attrs += ` ${name}=""`;
    } else if (RS.URL_ATTRS.has(lc)) {
      const val = coerceStaticString(v);
      const t = val.trim();
      if (
        opts.inertRemoteMedia &&
        /^(?:src|poster|srcset)$/i.test(lc) &&
        /^(?:https?:|\/\/)/iu.test(t)
      ) {
        attrs += ` data-inert-${lc}="${escapeHtmlAttr(t)}"`;
        continue;
      }
      const dataOk =
        (lo === 'img' &&
          lc === 'src' &&
          DATA_IMG.test(t) &&
          !opts.inertRemoteMedia) ||
        (isSvg &&
          lo === 'image' &&
          lc === 'href' &&
          (val.startsWith('blob:') || DATA_IMG.test(val)));
      const safe =
        lc === 'srcset'
          ? RS.sanitizeSrcset(val)
          : dataOk
            ? t
            : RS.sanitizeUrl(val);
      if (safe !== null) attrs += ` ${name}="${escapeHtmlAttr(safe)}"`;
    } else attrs += ` ${name}="${escapeHtmlAttr(coerceStaticString(v))}"`;
  }
  if (VOID_HTML_TAGS.has(lo)) return `<${type}${attrs}/>`;
  const raw = (
    props.dangerouslySetInnerHTML as { __html?: unknown } | undefined
  )?.__html;
  return `<${type}${attrs}>${typeof raw === 'string' ? sanitizeHtmlFragment(raw, { inertRemoteMedia: opts.inertRemoteMedia }) : sub(props.children)}</${type}>`;
}

const setRef = (r: unknown, n: unknown) =>
  typeof r === 'function'
    ? (r as (v: unknown) => unknown)(n)
    : r && typeof r === 'object' && 'current' in r
      ? ((r.current = n), undefined)
      : undefined;

/** Default static element wrapper rendering an HTML tag with merged attributes and styles. */
export function EditorElement<TElement = ElementNode, TPlugin = unknown>({
  as = 'div',
  attributes,
  children,
  className,
  ref,
  style,
  ...rest
}: Partial<
  Omit<T.EditorElementProps<TElement, TPlugin>, 'children' | 'slots'>
> & {
  readonly children?: T.StaticReactChildInput;
  readonly ref?: unknown;
  readonly slots?: Record<string, unknown>;
  readonly [key: string]: unknown;
}): T.StaticReactElement {
  const a = isObj(attributes) ? attributes : {};
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(rest)) {
    if (v !== undefined && /^(?:data-|aria-|id$|role$|title$)/.test(k)) {
      out[k] = v;
    }
  }
  const cls = [typeof a.className === 'string' ? a.className : '', className]
    .filter(Boolean)
    .join(' ');
  if (cls) out.className = cls;
  const [aSt, oSt] = [
    isObj(a.style) ? a.style : undefined,
    isObj(style) ? style : undefined,
  ];
  if ((!a['data-editor-inline'] && as === 'div') || aSt || oSt) {
    out.style = {
      ...(!a['data-editor-inline'] && as === 'div' && { position: 'relative' }),
      ...aSt,
      ...oSt,
    };
  }
  if (a.ref && ref) {
    out.ref = (n: unknown) => {
      const [c1, c2] = [setRef(a.ref, n), setRef(ref, n)];
      if (typeof c1 === 'function' || typeof c2 === 'function') {
        return () => {
          if (typeof c1 === 'function') c1();
          else setRef(a.ref, null);
          if (typeof c2 === 'function') c2();
          else setRef(ref, null);
        };
      }
      return undefined;
    };
  } else if (ref !== undefined) out.ref = ref;
  return createStaticElement(
    as,
    out,
    RS.VOID_TAGS.has(as.toLowerCase()) ? undefined : children
  );
}

/** Default static leaf wrapper rendering a span or custom tag with merged attributes. */
export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: T.EditorLeafProps<TText, TPlugin>): T.StaticReactElement {
  return createStaticElement(
    as,
    {
      ...attributes,
      ...(className !== undefined && { className }),
      ...(style !== undefined && { style }),
    },
    children
  );
}
