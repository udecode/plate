import { isSafeObjectKey } from '../core/clone';
import {
  escapeHtmlAttr,
  isUnsafeCssValue,
  isUnsafeStyleAttr,
  SAFE_HTML_TAGS,
  sanitizeSrcset,
  sanitizeUrl,
  URL_ATTRS,
} from '../html/core-html';
import { RAW_SKIP_HTML_TAGS, VOID_HTML_TAGS } from '../html/html-scan';
import { sanitizeHtmlFragment } from '../html/static-html';
import {
  coerceStaticString,
  escapeHtmlText,
  STATIC_RAW_CHILDREN_MARKER,
} from './kit';

const SAFE_STATIC_IMG_DATA_URL_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;

const REACT_CONTEXT_TYPE = Symbol.for('react.context');
const REACT_PROVIDER_TYPE = Symbol.for('react.provider');
const REACT_FRAGMENT_TYPE = Symbol.for('react.fragment');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const REACT_MEMO_TYPE = Symbol.for('react.memo');

const UNITLESS_CSS_PROPS = new Set([
  'animation-iteration-count',
  'aspect-ratio',
  'column-count',
  'fill-opacity',
  'flex',
  'flex-grow',
  'flex-shrink',
  'font-weight',
  'line-height',
  'opacity',
  'order',
  'orphans',
  'scale',
  'stroke-opacity',
  'stroke-width',
  'tab-size',
  'widows',
  'z-index',
  'zoom',
]);

const BLOCKED_STATIC_REACT_TAGS = new Set([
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

const REACT_ATTR_NAME_MAP: Readonly<Record<string, string>> = {
  acceptCharset: 'accept-charset',
  autoComplete: 'autocomplete',
  autoFocus: 'autofocus',
  autoPlay: 'autoplay',
  className: 'class',
  clipPath: 'clip-path',
  clipRule: 'clip-rule',
  colSpan: 'colspan',
  contentEditable: 'contenteditable',
  crossOrigin: 'crossorigin',
  dateTime: 'datetime',
  dominantBaseline: 'dominant-baseline',
  encType: 'enctype',
  fillOpacity: 'fill-opacity',
  fillRule: 'fill-rule',
  fontFamily: 'font-family',
  fontSize: 'font-size',
  fontWeight: 'font-weight',
  formAction: 'formaction',
  formMethod: 'formmethod',
  formNoValidate: 'formnovalidate',
  formTarget: 'formtarget',
  frameBorder: 'frameborder',
  htmlFor: 'for',
  httpEquiv: 'http-equiv',
  inputMode: 'inputmode',
  maxLength: 'maxlength',
  minLength: 'minlength',
  noValidate: 'novalidate',
  playsInline: 'playsinline',
  readOnly: 'readonly',
  referrerPolicy: 'referrerpolicy',
  rowSpan: 'rowspan',
  spellCheck: 'spellcheck',
  srcDoc: 'srcdoc',
  srcSet: 'srcset',
  strokeDasharray: 'stroke-dasharray',
  strokeDashoffset: 'stroke-dashoffset',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeMiterlimit: 'stroke-miterlimit',
  strokeOpacity: 'stroke-opacity',
  strokeWidth: 'stroke-width',
  tabIndex: 'tabindex',
  useMap: 'usemap',
};

function serializeStyleObject(style: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined || v === null || v === false || v === '') continue;
    const cssKey = k.startsWith('--')
      ? k
      : k.replace(/[A-Z]/gu, (ch) => `-${ch.toLowerCase()}`);
    const strVal =
      typeof v === 'number' &&
      v !== 0 &&
      !cssKey.startsWith('--') &&
      !UNITLESS_CSS_PROPS.has(cssKey)
        ? `${v}px`
        : coerceStaticString(v);
    if (
      !/^(?:--[\w-]+|-?[a-z_][\w-]*)$/i.test(cssKey) ||
      isUnsafeCssValue(strVal)
    ) {
      continue;
    }
    parts.push(`${cssKey}:${strVal}`);
  }
  return parts.join(';');
}

export function renderStaticReactNodeToHtml(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string') {
    return node === STATIC_RAW_CHILDREN_MARKER ? node : escapeHtmlText(node);
  }
  if (typeof node === 'number' || typeof node === 'bigint') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(renderStaticReactNodeToHtml).join('');
  }
  if (typeof node !== 'object') return '';
  const el = node as {
    readonly props?: Record<string, unknown>;
    readonly type?: unknown;
  };
  if (typeof el.type === 'function') {
    return renderStaticReactNodeToHtml(
      (el.type as (p: Record<string, unknown>) => unknown)(el.props ?? {})
    );
  }
  if (typeof el.type === 'object' && el.type !== null) {
    const objType = el.type as {
      readonly $$typeof?: symbol;
      readonly render?: (p: Record<string, unknown>, ref: null) => unknown;
      readonly type?: unknown;
    };
    if (typeof objType.render === 'function') {
      return renderStaticReactNodeToHtml(objType.render(el.props ?? {}, null));
    }
    if (typeof objType.type === 'function') {
      return renderStaticReactNodeToHtml(
        (objType.type as (p: Record<string, unknown>) => unknown)(
          el.props ?? {}
        )
      );
    }
    if (
      objType.$$typeof === REACT_CONTEXT_TYPE ||
      objType.$$typeof === REACT_PROVIDER_TYPE
    ) {
      return renderStaticReactNodeToHtml(el.props?.children);
    }
  }
  if (typeof el.type === 'symbol') {
    return renderStaticReactNodeToHtml(el.props?.children);
  }
  if (typeof el.type !== 'string') return '';
  return renderStaticTag(el.type, el.props ?? {}, 'presentation');
}

export function renderStaticNodeToHtml(node: unknown, depth = 0): string {
  if (
    depth > 256 ||
    node === null ||
    node === undefined ||
    typeof node === 'boolean'
  ) {
    return '';
  }
  if (typeof node === 'string') return escapeHtmlText(node);
  if (typeof node === 'number' || typeof node === 'bigint') {
    return escapeHtmlText(String(node));
  }
  if (Array.isArray(node)) {
    let out = '';
    for (const item of node) {
      out += renderStaticNodeToHtml(item, depth + 1);
    }
    return out;
  }
  if (typeof node !== 'object') return '';

  const rec = node as {
    readonly $$typeof?: symbol;
    readonly props?: Record<string, unknown>;
    readonly type?: unknown;
    readonly [Symbol.iterator]?: () => Iterator<unknown>;
  };

  if (typeof rec.$$typeof !== 'symbol') {
    if (typeof rec[Symbol.iterator] === 'function') {
      let out = '';
      for (const item of node as Iterable<unknown>) {
        out += renderStaticNodeToHtml(item, depth + 1);
      }
      return out;
    }
    return '';
  }

  const elType = rec.type;
  const props = rec.props ?? {};

  if (elType === REACT_FRAGMENT_TYPE) {
    return renderStaticNodeToHtml(props.children, depth + 1);
  }
  if (typeof elType === 'function') {
    return renderStaticNodeToHtml(
      (elType as (p: Record<string, unknown>) => unknown)(props),
      depth + 1
    );
  }
  if (elType && typeof elType === 'object') {
    const objType = elType as {
      readonly $$typeof?: symbol;
      readonly render?: (p: Record<string, unknown>, ref: null) => unknown;
      readonly type?: unknown;
    };
    if (
      objType.$$typeof === REACT_FORWARD_REF_TYPE &&
      typeof objType.render === 'function'
    ) {
      return renderStaticNodeToHtml(objType.render(props, null), depth + 1);
    }
    if (objType.$$typeof === REACT_MEMO_TYPE && objType.type !== undefined) {
      return renderStaticNodeToHtml(
        { $$typeof: rec.$$typeof, props, type: objType.type },
        depth + 1
      );
    }
    return renderStaticNodeToHtml(props.children, depth + 1);
  }
  if (typeof elType !== 'string') return '';

  return renderStaticTag(elType, props, 'component', depth);
}

function renderStaticTag(
  tag: string,
  props: Record<string, unknown>,
  mode: 'component' | 'presentation',
  depth = 0
): string {
  const lowerTag = tag.toLowerCase();
  if (
    mode === 'component'
      ? !SAFE_HTML_TAGS.has(lowerTag)
      : !/^[a-z][a-z0-9-]*$/i.test(tag) ||
        BLOCKED_STATIC_REACT_TAGS.has(lowerTag)
  ) {
    return '';
  }

  let attrs = '';
  for (const [key, val] of Object.entries(props)) {
    if (
      key === 'children' ||
      key === 'key' ||
      key === 'ref' ||
      key === 'dangerouslySetInnerHTML' ||
      key === 'suppressContentEditableWarning' ||
      key === 'suppressHydrationWarning' ||
      val === undefined ||
      val === null ||
      typeof val === 'function' ||
      !isSafeObjectKey(key) ||
      !/^[a-z_][a-z0-9_:-]*$/i.test(key)
    ) {
      continue;
    }
    const attrName = Object.hasOwn(REACT_ATTR_NAME_MAP, key)
      ? REACT_ATTR_NAME_MAP[key]
      : mode === 'presentation' ||
          key.startsWith('data-') ||
          key.startsWith('aria-')
        ? key
        : key.toLowerCase();
    const lower = attrName.toLowerCase();
    if (lower.startsWith('on') || lower === 'srcdoc') continue;
    if (lower === 'style') {
      const css =
        typeof val === 'object'
          ? serializeStyleObject(val as Record<string, unknown>)
          : typeof val === 'string' && !isUnsafeStyleAttr(val)
            ? val
            : '';
      if (css) attrs += ` style="${escapeHtmlAttr(css)}"`;
      continue;
    }
    if (typeof val === 'boolean') {
      if (
        lower.startsWith('aria-') ||
        (lower.startsWith('data-') && (val || mode === 'component')) ||
        (mode === 'component' &&
          (lower === 'contenteditable' ||
            lower === 'draggable' ||
            lower === 'spellcheck'))
      ) {
        attrs += ` ${attrName}="${val}"`;
      } else if (val) {
        attrs += mode === 'component' ? ` ${attrName}=""` : ` ${attrName}`;
      }
      continue;
    }
    const value = coerceStaticString(val);
    if (URL_ATTRS.has(lower)) {
      const safe =
        lower === 'srcset'
          ? sanitizeSrcset(value)
          : lowerTag === 'img' &&
              lower === 'src' &&
              SAFE_STATIC_IMG_DATA_URL_RE.test(value.trim())
            ? value.trim()
            : sanitizeUrl(value);
      if (safe === null) continue;
      attrs += ` ${attrName}="${escapeHtmlAttr(safe)}"`;
    } else {
      attrs += ` ${attrName}="${escapeHtmlAttr(value)}"`;
    }
  }
  if (VOID_HTML_TAGS.has(lowerTag)) {
    return mode === 'component' ? `<${tag}${attrs}/>` : `<${tag}${attrs} />`;
  }
  const raw = (
    props.dangerouslySetInnerHTML as { __html?: unknown } | undefined
  )?.__html;
  const inner =
    typeof raw === 'string'
      ? sanitizeHtmlFragment(raw)
      : mode === 'component'
        ? renderStaticNodeToHtml(props.children, depth + 1)
        : renderStaticReactNodeToHtml(props.children);
  return `<${tag}${attrs}>${inner}</${tag}>`;
}
