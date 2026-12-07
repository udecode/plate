import * as React from 'react';

import { isHtmlVoidElementTag } from '../../internal/plugin/defaultElementTag';
import { mergeNodeAttributes } from '../../internal/plugin/mergeNodeAttributes.internal';
import { EditorElement, EditorLeaf } from '../components/plate-nodes';

const HOOK_CALL_PATTERN =
  /\buse(?!MemoCache\b)[A-Z_]\w*\s*\(|React\s*\.\s*use(?!MemoCache\b)/;
const COMPILER_CACHE_DECL_PATTERN =
  /(?:^|[;,{(\s])([$\w]+)\s*=\s*(?:\(\s*0\s*,\s*[\w$.]+\s*\)|[\w$.]+)\s*\(\s*\d+\s*\)/g;
const SIDE_EFFECT_SOURCE_PATTERN =
  /\+\+|(?<!['"`(])--|\+=|-=|\*=|\/=|\]\s*=|\.push\s*\(|\.set\s*\(|\.add\s*\(|\.delete\s*\(|\bdata-testid\b|\[native code\]|\bmock\b|\bref\s*:/;
const WRAP_EXTRA_PATTERN = /\brenderPath\b|\battributes\b/;
const EVENT_PROP_PATTERN = /^on[A-Z]/;
const PROBE_CHILDREN = Symbol('native-template-children');
const REACT_MEMO_CACHE_SENTINEL = Symbol.for('react.memo_cache_sentinel');
const PROBE_MEMO_CACHE_DISPATCHER = {
  useMemoCache(size: number) {
    const data = new Array<unknown>(size);

    for (let i = 0; i < size; i += 1) {
      data[i] = REACT_MEMO_CACHE_SENTINEL;
    }

    return data;
  },
};

type ReactInternalsWithDispatcher = {
  H?: unknown;
};

const invokePureProbe = (
  fn: (props: Record<string, unknown>) => unknown,
  props: Record<string, unknown>
): unknown => {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: ReactInternalsWithDispatcher;
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

  if (!internals || !('H' in internals)) {
    return fn(props);
  }

  const previousDispatcher = internals.H;

  internals.H = PROBE_MEMO_CACHE_DISPATCHER;
  try {
    return fn(props);
  } finally {
    internals.H = previousDispatcher;
  }
};

const stripCompilerMemoCacheWrites = (source: string): string => {
  const cacheVars: string[] = [];

  COMPILER_CACHE_DECL_PATTERN.lastIndex = 0;
  for (
    let match = COMPILER_CACHE_DECL_PATTERN.exec(source);
    match !== null;
    match = COMPILER_CACHE_DECL_PATTERN.exec(source)
  ) {
    if (match[1]) cacheVars.push(match[1]);
  }

  if (cacheVars.length === 0) return source;

  const escaped = cacheVars
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const writePattern = new RegExp(
    `(?<![$\\w])(?:${escaped})\\[\\d+\\]\\s*=`,
    'g'
  );

  return source.replace(writePattern, '');
};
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

const PURE_COMPONENT_CACHE = new WeakMap<object, boolean>();
const UNSUPPORTED_COMPONENTS = new WeakSet<object>();

export type ProbedElementTemplate = Readonly<{
  attrs?: Readonly<Record<string, string>>;
  className?: string;
  style?: Readonly<Record<string, string | number | undefined>>;
  tag: string;
  wrapperAttrs?: ReadonlyArray<Readonly<Record<string, string>> | undefined>;
  wrapperClassNames?: ReadonlyArray<string | undefined>;
  wrapperStyles?: ReadonlyArray<
    Readonly<Record<string, string | number | undefined>> | undefined
  >;
  wrapperTags?: readonly string[];
}>;

export type ProbedWrapperChain = Readonly<{
  wrapperAttrs: Array<Readonly<Record<string, string>> | undefined>;
  wrapperClassNames: Array<string | undefined>;
  wrapperStyles: Array<
    Readonly<Record<string, string | number | undefined>> | undefined
  >;
  wrapperTags: string[];
}>;

export type ProbedLeafTag = Readonly<{
  className?: string;
  tag: string;
}>;

const isReactHostElement = (
  value: unknown
): value is Readonly<{ props: Record<string, unknown>; type: string }> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { type?: unknown }).type === 'string' &&
  typeof (value as { props?: unknown }).props === 'object' &&
  (value as { props?: unknown }).props !== null;

const isReactElementOf = (
  value: unknown,
  component: unknown
): value is Readonly<{ props: Record<string, unknown>; type: unknown }> =>
  typeof value === 'object' &&
  value !== null &&
  (value as { type?: unknown }).type === component &&
  typeof (value as { props?: unknown }).props === 'object' &&
  (value as { props?: unknown }).props !== null;

const unwrapEditorElementVdom = (
  vdom: unknown
): Readonly<{ props: Record<string, unknown>; type: string }> | null => {
  if (isReactHostElement(vdom)) return vdom;
  if (!isReactElementOf(vdom, EditorElement)) return null;

  const {
    as: rawTag,
    attributes,
    children,
    className,
    inset: insetProp,
    plugin,
    ref,
    style,
  } = vdom.props;

  if (ref !== undefined && ref !== null && ref !== PROBE_REF) return null;

  const pluginAffinity = (
    plugin as { rules?: { selection?: { affinity?: string } } } | undefined
  )?.rules?.selection?.affinity;
  const inset = insetProp ?? pluginAffinity === 'directional';

  if (inset) return null;

  const tag = typeof rawTag === 'string' ? rawTag : 'div';

  if (isHtmlVoidElementTag(tag as keyof HTMLElementTagNameMap)) return null;

  if (
    typeof attributes !== 'object' ||
    attributes === null ||
    Array.isArray(attributes)
  ) {
    return null;
  }

  const merged = mergeNodeAttributes(attributes as Record<string, unknown>, {
    className: typeof className === 'string' ? className : undefined,
    style:
      style && typeof style === 'object' && !Array.isArray(style)
        ? (style as Record<string, unknown>)
        : undefined,
  });

  if (className !== undefined && typeof className !== 'string') return null;
  if (
    style !== undefined &&
    (typeof style !== 'object' || Array.isArray(style))
  ) {
    return null;
  }

  const inlineAttr = (merged as { 'data-editor-inline'?: unknown })[
    'data-editor-inline'
  ];

  if (!inlineAttr) {
    merged.style = {
      position: 'relative',
      ...(merged.style as Record<string, unknown> | undefined),
    };
  }
  merged.children = children;

  return { props: merged, type: tag };
};

const unwrapEditorLeafVdom = (
  vdom: unknown
): Readonly<{ props: Record<string, unknown>; type: string }> | null => {
  if (isReactHostElement(vdom)) return vdom;
  if (!isReactElementOf(vdom, EditorLeaf)) return null;

  const {
    as: rawTag,
    attributes,
    children,
    className,
    inset: insetProp,
    plugin,
    ref,
    style,
  } = vdom.props;

  if (ref !== undefined && ref !== null) return null;

  const pluginAffinity = (
    plugin as { rules?: { selection?: { affinity?: string } } } | undefined
  )?.rules?.selection?.affinity;
  const inset = insetProp ?? pluginAffinity === 'hard';

  if (inset) return null;

  const tag = typeof rawTag === 'string' ? rawTag : 'span';

  if (
    typeof attributes !== 'object' ||
    attributes === null ||
    Array.isArray(attributes)
  ) {
    return null;
  }
  if (className !== undefined && typeof className !== 'string') return null;
  if (
    style !== undefined &&
    (typeof style !== 'object' || Array.isArray(style))
  ) {
    return null;
  }

  const merged = mergeNodeAttributes(attributes as Record<string, unknown>, {
    className: typeof className === 'string' ? className : undefined,
    style:
      style && typeof style === 'object' && !Array.isArray(style)
        ? (style as Record<string, unknown>)
        : undefined,
  });

  merged.children = children;

  return { props: merged, type: tag };
};

export const isCandidatePurePlateComponent = (
  fn: unknown
): fn is (...args: never[]) => unknown => {
  if (typeof fn !== 'function') return false;
  if (UNSUPPORTED_COMPONENTS.has(fn)) return false;

  const cached = PURE_COMPONENT_CACHE.get(fn);

  if (cached !== undefined) return cached;
  const proto = (fn as { prototype?: { isReactComponent?: unknown } })
    .prototype;
  const source = Function.prototype.toString.call(fn);
  const sanitizedSource = stripCompilerMemoCacheWrites(source);
  const ok =
    !proto?.isReactComponent &&
    !HOOK_CALL_PATTERN.test(sanitizedSource) &&
    !SIDE_EFFECT_SOURCE_PATTERN.test(sanitizedSource);

  PURE_COMPONENT_CACHE.set(fn, ok);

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

    if (val === undefined || val === null || val === false) continue;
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
              : key === 'contentEditable'
                ? 'contenteditable'
                : key === 'spellCheck'
                  ? 'spellcheck'
                  : key;

      attrs ??= {};
      attrs[attrName] = val === true ? '' : String(val);
      continue;
    }

    return null;
  }

  return { attrs, className, style };
};

export const extractPlainElementAttributes = (props: Record<string, unknown>) =>
  extractPlainHostProps(props, RESERVED_ELEMENT_ATTRS, false);

export const probePlateElementComponent = (
  component: unknown,
  element: unknown,
  pluginClassName?: string,
  extraAttributes?: Record<string, unknown>
): ProbedElementTemplate | null => {
  if (!isCandidatePurePlateComponent(component)) return null;

  const probeAttributes: Record<string, unknown> = extraAttributes
    ? { ...extraAttributes, ...PROBE_ELEMENT_ATTRS }
    : pluginClassName
      ? { ...PROBE_ELEMENT_ATTRS, className: pluginClassName }
      : PROBE_ELEMENT_ATTRS;

  if (extraAttributes && pluginClassName) {
    const extraCls =
      typeof extraAttributes.className === 'string'
        ? extraAttributes.className
        : '';

    probeAttributes.className = extraCls
      ? `${pluginClassName} ${extraCls}`
      : pluginClassName;
  }

  let vdom: unknown;

  try {
    vdom = invokePureProbe(
      component as (props: Record<string, unknown>) => unknown,
      {
        attributes: probeAttributes,
        children: PROBE_CHILDREN,
        element,
      }
    );
  } catch {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  const hostVdom = unwrapEditorElementVdom(vdom);

  if (!hostVdom) {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  const outerProps = extractPlainHostProps(
    hostVdom.props,
    RESERVED_ELEMENT_ATTRS,
    true
  );

  if (!outerProps) return null;

  const className =
    outerProps.className || pluginClassName
      ? outerProps.className &&
        pluginClassName &&
        !outerProps.className.includes(pluginClassName)
        ? `${pluginClassName} ${outerProps.className}`
        : (outerProps.className ?? pluginClassName)
      : undefined;

  const child = hostVdom.props.children;

  if (child === PROBE_CHILDREN) {
    return {
      attrs: outerProps.attrs,
      className,
      style: outerProps.style,
      tag: hostVdom.type,
    };
  }

  if (isReactHostElement(child)) {
    const wrapperTags: string[] = [];
    const wrapperClassNames: Array<string | undefined> = [];
    const wrapperAttrs: Array<Readonly<Record<string, string>> | undefined> =
      [];
    const wrapperStyles: Array<
      Readonly<Record<string, string | number | undefined>> | undefined
    > = [];
    let current: unknown = child;
    let depth = 0;

    while (isReactHostElement(current) && depth < 6) {
      const wrapperProps = extractPlainHostProps(
        current.props,
        RESERVED_ELEMENT_ATTRS,
        false
      );

      if (!wrapperProps) return null;
      wrapperTags.push(current.type);
      wrapperClassNames.push(wrapperProps.className);
      wrapperAttrs.push(wrapperProps.attrs);
      wrapperStyles.push(wrapperProps.style);
      current = current.props.children;
      depth += 1;
    }

    if (current === PROBE_CHILDREN) {
      return {
        attrs: outerProps.attrs,
        className,
        style: outerProps.style,
        tag: hostVdom.type,
        wrapperAttrs: wrapperAttrs.some(Boolean) ? wrapperAttrs : undefined,
        wrapperClassNames: wrapperClassNames.some(Boolean)
          ? wrapperClassNames
          : undefined,
        wrapperStyles: wrapperStyles.some(Boolean) ? wrapperStyles : undefined,
        wrapperTags,
      };
    }
  }

  return null;
};

export const isCandidatePureWrapFactory = (
  fn: unknown
): fn is (...args: never[]) => unknown => {
  if (!isCandidatePurePlateComponent(fn)) return false;

  return !WRAP_EXTRA_PATTERN.test(Function.prototype.toString.call(fn));
};

export const probePlateWrapNodeChildren = (
  wrapFn: unknown,
  wrapProps: Record<string, unknown>
): ProbedWrapperChain | null => {
  if (!isCandidatePurePlateComponent(wrapFn)) return null;

  let vdom: unknown;

  try {
    vdom = invokePureProbe(
      wrapFn as (props: Record<string, unknown>) => unknown,
      {
        ...wrapProps,
        children: PROBE_CHILDREN,
      }
    );
  } catch {
    return null;
  }

  const wrapperTags: string[] = [];
  const wrapperClassNames: Array<string | undefined> = [];
  const wrapperAttrs: Array<Readonly<Record<string, string>> | undefined> = [];
  const wrapperStyles: Array<
    Readonly<Record<string, string | number | undefined>> | undefined
  > = [];

  let cursor: unknown = vdom;
  let depth = 0;

  while (cursor !== PROBE_CHILDREN) {
    if (depth >= 3 || !isReactHostElement(cursor)) return null;

    const extracted = extractPlainHostProps(
      cursor.props,
      RESERVED_ELEMENT_ATTRS,
      false
    );

    if (!extracted) return null;
    wrapperTags.push(cursor.type);
    wrapperClassNames.push(extracted.className);
    wrapperAttrs.push(extracted.attrs);
    wrapperStyles.push(extracted.style);
    cursor = cursor.props.children;
    depth += 1;
  }

  return wrapperTags.length > 0
    ? { wrapperAttrs, wrapperClassNames, wrapperStyles, wrapperTags }
    : null;
};

export const probePlateLeafComponent = (
  component: unknown,
  marks: Record<string, unknown>,
  pluginClassName?: string
): ProbedLeafTag | null => {
  if (!isCandidatePurePlateComponent(component)) return null;

  let vdom: unknown;

  try {
    vdom = invokePureProbe(
      component as (props: Record<string, unknown>) => unknown,
      {
        attributes: pluginClassName
          ? { ...PROBE_LEAF_ATTRS, className: pluginClassName }
          : PROBE_LEAF_ATTRS,
        children: PROBE_CHILDREN,
        leaf: marks,
        text: marks,
      }
    );
  } catch {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  const hostVdom = unwrapEditorLeafVdom(vdom);

  if (!hostVdom) {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  const extracted = extractPlainHostProps(
    hostVdom.props,
    RESERVED_LEAF_ATTRS,
    false
  );

  if (
    !extracted ||
    extracted.attrs ||
    extracted.style ||
    hostVdom.props.children !== PROBE_CHILDREN
  ) {
    return null;
  }

  return {
    className: extracted.className ?? pluginClassName,
    tag: hostVdom.type,
  };
};
