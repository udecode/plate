import type {
  Descendant,
  Element as ElementNode,
  Text as TextNode,
} from '../..';
import {
  getNativeRendererTemplateResolver,
  type NativeDOMElementSpec,
  type NativeDOMLeafSpec,
} from '../../internal/dom-text-sync';
import { canSkipRendererForRetainedTextFlow } from '../dom-text-sync';
import {
  isInline as editorIsInline,
  isVoid as editorIsVoid,
} from '../editable/runtime-editor-api';
import type { useEditorContext } from '../hooks/use-editor-context';

const HOOK_CALL_PATTERN = /\buse[A-Z_]\w*\s*\(|React\s*\.\s*use/;
const EVENT_PROP_PATTERN = /^on[A-Z]/;
const EVENT_SOURCE_PATTERN = /\bon[A-Z]\w*\s*[:=]/;
const SIDE_EFFECT_SOURCE_PATTERN =
  /\+\+|--|\+=|-=|\*=|\/=|\]\s*=|\.push\s*\(|\.set\s*\(|\.add\s*\(|\.delete\s*\(|\bdata-testid\b|\[native code\]|\bmock\b|\bref\s*:/;
const LOCAL_DECL_PATTERN = /\b(?:const|let|var)\s+([A-Za-z_$]\w*)/g;
const ASSIGN_IDENT_PATTERN = /(?:^|[^\w$.])([A-Za-z_$]\w*)\s*=(?!=|>)/g;
const STRING_OR_COMMENT_PATTERN =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\$])*`/g;
const IDENT_TOKEN_PATTERN = /[A-Za-z_$]\w*/g;
const ALLOWED_FREE_IDENTS = new Set([
  'Array',
  'Boolean',
  'Map',
  'Math',
  'Number',
  'Object',
  'React',
  'Set',
  'String',
  'break',
  'case',
  'catch',
  'const',
  'continue',
  'default',
  'do',
  'else',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'in',
  'instanceof',
  'jsx',
  'jsxDEV',
  'jsxs',
  'let',
  'new',
  'null',
  'of',
  'return',
  'switch',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
]);
const ALLOWED_FACTORY_IDENT_PATTERN =
  /^(?:React\d*|import_react\d*|_?jsxs?(?:DEV)?\d*|__vite_ssr_import_\d+__)$/;
const PROBE_CHILDREN = Symbol('native-block-flow-children');
const PROBE_REF = () => {};
const PROBE_ELEMENT_ATTRS = Object.freeze({
  'data-editor-node': 'element',
  ref: PROBE_REF,
});
const PROBE_LEAF_ATTRS = Object.freeze({
  'data-editor-leaf': true,
});
const RESERVED_ELEMENT_ATTRS = new Set([
  'children',
  'className',
  'data-editor-inline',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-path',
  'key',
  'ref',
  'style',
]);
const RESERVED_LEAF_ATTRS = new Set([
  'children',
  'className',
  'data-editor-leaf',
  'key',
  'ref',
  'style',
]);
const EMPTY_LEAF_SPEC: NativeDOMLeafSpec = Object.freeze({ tags: [] });
const UNSUPPORTED_RENDERERS = new WeakSet<object>();
const CANDIDATE_PURE_RENDERER_CACHE = new WeakMap<object, boolean>();

const isReactHostElement = (
  value: unknown
): value is Readonly<{ props: Record<string, unknown>; type: string }> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { type?: unknown }).type === 'string' &&
  typeof (value as { props?: unknown }).props === 'object' &&
  (value as { props?: unknown }).props !== null;

const hasOuterAssignment = (source: string): boolean => {
  const locals = new Set<string>();
  const bodyStart = source.indexOf('{');

  if (bodyStart === -1) return false;

  const body = source.slice(bodyStart);

  LOCAL_DECL_PATTERN.lastIndex = 0;
  let match = LOCAL_DECL_PATTERN.exec(body);

  while (match !== null) {
    locals.add(match[1]);
    match = LOCAL_DECL_PATTERN.exec(body);
  }

  ASSIGN_IDENT_PATTERN.lastIndex = 0;
  match = ASSIGN_IDENT_PATTERN.exec(body);
  while (match !== null) {
    const ident = match[1];

    if (
      ident !== 'const' &&
      ident !== 'let' &&
      ident !== 'var' &&
      !locals.has(ident)
    ) {
      return true;
    }
    match = ASSIGN_IDENT_PATTERN.exec(body);
  }

  return false;
};

const hasDisallowedFreeIdentifiers = (source: string): boolean => {
  const stripped = source.replace(STRING_OR_COMMENT_PATTERN, ' ');
  const paramEnd = stripped.indexOf(')');

  if (paramEnd === -1) return true;

  const header = stripped.slice(0, paramEnd + 1);
  const body = stripped.slice(paramEnd + 1);
  const bound = new Set<string>();

  IDENT_TOKEN_PATTERN.lastIndex = 0;
  let match = IDENT_TOKEN_PATTERN.exec(header);

  while (match !== null) {
    bound.add(match[0]);
    match = IDENT_TOKEN_PATTERN.exec(header);
  }

  LOCAL_DECL_PATTERN.lastIndex = 0;
  match = LOCAL_DECL_PATTERN.exec(body);
  while (match !== null) {
    bound.add(match[1]);
    match = LOCAL_DECL_PATTERN.exec(body);
  }

  IDENT_TOKEN_PATTERN.lastIndex = 0;
  match = IDENT_TOKEN_PATTERN.exec(body);
  while (match !== null) {
    const ident = match[0];
    const start = match.index;
    const end = start + ident.length;

    let prevIdx = start - 1;

    while (prevIdx >= 0 && /\s/.test(body[prevIdx])) prevIdx -= 1;
    if (prevIdx >= 0 && body[prevIdx] === '.') {
      match = IDENT_TOKEN_PATTERN.exec(body);
      continue;
    }

    let nextIdx = end;

    while (nextIdx < body.length && /\s/.test(body[nextIdx])) nextIdx += 1;
    if (
      nextIdx < body.length &&
      body[nextIdx] === ':' &&
      prevIdx >= 0 &&
      (body[prevIdx] === '{' || body[prevIdx] === ',')
    ) {
      match = IDENT_TOKEN_PATTERN.exec(body);
      continue;
    }

    if (
      !bound.has(ident) &&
      !ALLOWED_FREE_IDENTS.has(ident) &&
      !ALLOWED_FACTORY_IDENT_PATTERN.test(ident) &&
      !/^\.(?:default\.)?createElement\(/.test(body.slice(nextIdx))
    ) {
      return true;
    }
    match = IDENT_TOKEN_PATTERN.exec(body);
  }

  return false;
};

const isCandidatePureFunction = (
  fn: unknown
): fn is (...args: never[]) => unknown => {
  if (typeof fn !== 'function') return false;
  if (UNSUPPORTED_RENDERERS.has(fn)) return false;

  const cached = CANDIDATE_PURE_RENDERER_CACHE.get(fn);

  if (cached !== undefined) return cached;
  const proto = (fn as { prototype?: { isReactComponent?: unknown } })
    .prototype;

  if (proto?.isReactComponent) {
    CANDIDATE_PURE_RENDERER_CACHE.set(fn, false);

    return false;
  }

  const source = Function.prototype.toString.call(fn);
  const ok =
    !HOOK_CALL_PATTERN.test(source) &&
    !EVENT_SOURCE_PATTERN.test(source) &&
    !SIDE_EFFECT_SOURCE_PATTERN.test(source) &&
    !hasOuterAssignment(source) &&
    !hasDisallowedFreeIdentifiers(source);

  CANDIDATE_PURE_RENDERER_CACHE.set(fn, ok);

  return ok;
};

const extractPlainHostProps = (
  props: Record<string, unknown>,
  reserved: ReadonlySet<string>,
  allowProbeRef: boolean
): Readonly<{
  attrs?: Record<string, string>;
  className?: string;
  style?: Record<string, string | number | undefined>;
}> | null => {
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string> | undefined;

  for (const key of Object.keys(props)) {
    const val = props[key];

    if (val === undefined || val === null) continue;
    if (key === 'contentEditable' || key === 'spellCheck') {
      if (typeof val === 'boolean' || typeof val === 'string') {
        attrs ??= {};
        attrs[key === 'contentEditable' ? 'contenteditable' : 'spellcheck'] =
          String(val);
        continue;
      }

      return null;
    }
    if (val === false) continue;
    if (key === 'ref') {
      if (!allowProbeRef || val !== PROBE_REF) return null;
      continue;
    }
    if (key === 'dangerouslySetInnerHTML' || EVENT_PROP_PATTERN.test(key)) {
      return null;
    }
    if (key === 'className') {
      if (typeof val !== 'string') return null;
      if (val.length > 0) className = val;
      continue;
    }
    if (key === 'style') {
      if (typeof val !== 'object' || Array.isArray(val)) return null;
      style = val as Record<string, string | number | undefined>;
      continue;
    }
    if (reserved.has(key)) continue;
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      const attrName =
        key === 'colSpan'
          ? 'colspan'
          : key === 'rowSpan'
            ? 'rowspan'
            : key === 'tabIndex'
              ? 'tabindex'
              : key;

      attrs ??= {};
      attrs[attrName] = val === true ? '' : String(val);
      continue;
    }

    return null;
  }

  return { attrs, className, style };
};

const extractNativeElementSpecFromVDOM = (
  vdom: unknown
): NativeDOMElementSpec | null => {
  if (!isReactHostElement(vdom)) return null;

  const outerProps = extractPlainHostProps(
    vdom.props,
    RESERVED_ELEMENT_ATTRS,
    true
  );

  if (!outerProps) return null;

  const child = vdom.props.children;

  if (child === PROBE_CHILDREN) {
    return {
      attrs: outerProps.attrs,
      className: outerProps.className,
      style: outerProps.style,
      tag: vdom.type,
    };
  }

  if (isReactHostElement(child)) {
    const wrapperProps = extractPlainHostProps(
      child.props,
      RESERVED_ELEMENT_ATTRS,
      false
    );

    if (!wrapperProps || wrapperProps.style) return null;
    if (child.props.children === PROBE_CHILDREN) {
      return {
        attrs: outerProps.attrs,
        className: outerProps.className,
        style: outerProps.style,
        tag: vdom.type,
        wrapperAttrs: wrapperProps.attrs ? [wrapperProps.attrs] : undefined,
        wrapperClassNames: wrapperProps.className
          ? [wrapperProps.className]
          : undefined,
        wrapperTags: [child.type],
      };
    }
  }

  return null;
};

const extractNativeLeafSpecFromVDOM = (
  vdom: unknown
): NativeDOMLeafSpec | null => {
  const tags: string[] = [];
  let current: unknown = vdom;
  let outerClassName: string | undefined;
  let outerStyle: Record<string, string | number | undefined> | undefined;
  let outerAttrs: Record<string, string> | undefined;
  let depth = 0;

  while (current !== PROBE_CHILDREN) {
    if (!isReactHostElement(current) || depth > 8) return null;

    const extracted = extractPlainHostProps(
      current.props,
      RESERVED_LEAF_ATTRS,
      false
    );

    if (!extracted) return null;

    if (
      depth === 0 &&
      current.type === 'span' &&
      current.props['data-editor-leaf']
    ) {
      outerClassName = extracted.className;
      outerStyle = extracted.style;
      outerAttrs = extracted.attrs;
    } else {
      if (extracted.attrs || extracted.style) {
        return null;
      }
      if (extracted.className) {
        if (tags.length > 0 || outerClassName || outerStyle || outerAttrs) {
          return null;
        }
        outerClassName = extracted.className;
      }
      tags.push(current.type);
    }

    current = current.props.children;
    depth += 1;
  }

  return {
    attrs: outerAttrs,
    className: outerClassName,
    style: outerStyle,
    tags,
  };
};

export const canAttemptNativeBlockFlow = ({
  placeholder,
  renderElement,
  renderLeaf,
  renderPlaceholder,
  renderText,
  renderVoid,
}: Readonly<{
  placeholder?: unknown;
  renderElement?: unknown;
  renderLeaf?: unknown;
  renderPlaceholder?: unknown;
  renderText?: unknown;
  renderVoid?: unknown;
}>): boolean => {
  if (placeholder != null || renderPlaceholder != null || renderVoid != null) {
    return false;
  }
  if (
    renderText != null &&
    !canSkipRendererForRetainedTextFlow(renderText, { marks: {} })
  ) {
    return false;
  }
  if (renderElement != null) {
    const resolver = getNativeRendererTemplateResolver(renderElement);

    if (resolver) {
      if (resolver.canAttempt && !resolver.canAttempt()) return false;
    } else if (!isCandidatePureFunction(renderElement)) {
      return false;
    }
  }
  if (renderLeaf != null) {
    const resolver = getNativeRendererTemplateResolver(renderLeaf);

    if (resolver) {
      if (resolver.canAttempt && !resolver.canAttempt()) return false;
    } else if (!isCandidatePureFunction(renderLeaf)) {
      return false;
    }
  }

  return true;
};

export const isTextDescendant = (node: Descendant): node is TextNode =>
  typeof (node as TextNode).text === 'string';

const hasTextMarks = (node: TextNode): boolean => {
  for (const key in node) {
    if (key !== 'text' && Object.hasOwn(node, key) && node[key] !== undefined) {
      return true;
    }
  }

  return false;
};

export const extractTextMarks = (node: TextNode): Omit<TextNode, 'text'> => {
  const { text: _text, ...marks } = node;

  return marks;
};

const getMarksSignature = (node: TextNode): string => {
  const parts: string[] = [];

  for (const key in node) {
    if (key === 'text' || !Object.hasOwn(node, key)) continue;
    const val = node[key];

    if (val === undefined || val === false) continue;
    const serialized =
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
        ? String(val)
        : JSON.stringify(val);

    parts.push(`${key}=${serialized}`);
  }
  if (parts.length > 1) parts.sort();

  return parts.join('&');
};

const getElementCacheKey = (
  element: ElementNode,
  isInline: boolean
): string | null => {
  const type = typeof element.type === 'string' ? element.type : '';
  let levelStr = '';
  let headerStr = '';

  for (const key in element) {
    if (
      key === 'type' ||
      key === 'children' ||
      key === 'id' ||
      !Object.hasOwn(element, key)
    ) {
      continue;
    }
    const val = element[key];

    if (val === undefined) continue;
    if (
      key === 'level' &&
      (typeof val === 'number' || typeof val === 'string')
    ) {
      levelStr = String(val);
      continue;
    }
    if (key === 'header' && typeof val === 'boolean') {
      headerStr = val ? '1' : '0';
      continue;
    }

    return null;
  }

  return `${type}|${levelStr}|${headerStr}|${isInline ? '1' : '0'}`;
};

export const createBlockFlowSpecResolver = ({
  editor,
  elementSpecCache,
  getRenderers,
  leafSpecCache,
}: Readonly<{
  editor: ReturnType<typeof useEditorContext>;
  elementSpecCache: Map<string, NativeDOMElementSpec | null>;
  getRenderers: () => Readonly<{
    renderElement?: unknown;
    renderLeaf?: unknown;
    renderText?: unknown;
  }>;
  leafSpecCache: Map<string, NativeDOMLeafSpec | null>;
}>) => {
  const canElementUseRetainedTextFlow = (
    children: readonly Descendant[]
  ): boolean => {
    if (children.length === 0) return false;
    const { renderLeaf: curRenderLeaf, renderText: curRenderText } =
      getRenderers();

    for (const child of children) {
      if (!isTextDescendant(child) || child.text.length === 0) return false;
      const marks = extractTextMarks(child);

      if (
        !canSkipRendererForRetainedTextFlow(curRenderLeaf, { marks }) ||
        !canSkipRendererForRetainedTextFlow(curRenderText, { marks })
      ) {
        return false;
      }
    }

    return true;
  };

  const resolveElementSpec = (
    element: ElementNode
  ): { isInline: boolean; spec: NativeDOMElementSpec } | null => {
    if (
      'childRoots' in element &&
      element.childRoots !== undefined &&
      element.childRoots !== null
    ) {
      return null;
    }

    const isVoid = editorIsVoid(editor, element);

    if (isVoid) return null;

    const isInline = editorIsInline(editor, element);
    const curRenderElement = getRenderers().renderElement;

    if (!curRenderElement) {
      return {
        isInline,
        spec: isInline
          ? { tag: 'span' }
          : { style: { position: 'relative' }, tag: 'div' },
      };
    }

    const cacheKey = getElementCacheKey(element, isInline);

    if (cacheKey !== null) {
      const cached = elementSpecCache.get(cacheKey);

      if (cached !== undefined) {
        return cached ? { isInline, spec: cached } : null;
      }
    }

    let spec: NativeDOMElementSpec | null = null;
    const curElementResolver =
      getNativeRendererTemplateResolver(curRenderElement)?.resolveElement ??
      null;

    if (curElementResolver) {
      spec = curElementResolver(element, {
        editor,
        isInline,
        isVoid: false,
      });
    } else if (isCandidatePureFunction(curRenderElement)) {
      try {
        const vdom = (
          curRenderElement as (props: Record<string, unknown>) => unknown
        )({
          attributes: PROBE_ELEMENT_ATTRS,
          children: PROBE_CHILDREN,
          element,
        });

        spec = extractNativeElementSpecFromVDOM(vdom);
      } catch {
        UNSUPPORTED_RENDERERS.add(curRenderElement);
        spec = null;
      }
    }

    if (cacheKey !== null) {
      elementSpecCache.set(cacheKey, spec);
    }

    return spec ? { isInline, spec } : null;
  };

  const resolveLeafSpec = (textNode: TextNode): NativeDOMLeafSpec | null => {
    const curRenderLeaf = getRenderers().renderLeaf;

    if (!curRenderLeaf) {
      return EMPTY_LEAF_SPEC;
    }

    const curLeafResolver =
      getNativeRendererTemplateResolver(curRenderLeaf)?.resolveLeaf ?? null;

    if (curLeafResolver && !hasTextMarks(textNode)) {
      return EMPTY_LEAF_SPEC;
    }

    const sig = getMarksSignature(textNode);
    const cached = leafSpecCache.get(sig);

    if (cached !== undefined) return cached;

    let spec: NativeDOMLeafSpec | null = null;

    if (curLeafResolver) {
      spec = curLeafResolver(extractTextMarks(textNode));
    } else if (isCandidatePureFunction(curRenderLeaf)) {
      try {
        const vdom = (
          curRenderLeaf as (props: Record<string, unknown>) => unknown
        )({
          attributes: PROBE_LEAF_ATTRS,
          children: PROBE_CHILDREN,
          leaf: textNode,
          text: textNode,
        });

        spec = extractNativeLeafSpecFromVDOM(vdom);
      } catch {
        UNSUPPORTED_RENDERERS.add(curRenderLeaf);
        spec = null;
      }
    }

    leafSpecCache.set(sig, spec);

    return spec;
  };

  return {
    canElementUseRetainedTextFlow,
    resolveElementSpec,
    resolveLeafSpec,
  };
};
