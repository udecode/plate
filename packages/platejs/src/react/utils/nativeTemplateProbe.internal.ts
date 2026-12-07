const HOOK_CALL_PATTERN = /\buse[A-Z_]\w*\s*\(|React\s*\.\s*use/;
const SIDE_EFFECT_SOURCE_PATTERN =
  /\+\+|--|\+=|-=|\*=|\/=|\]\s*=|\.push\s*\(|\.set\s*\(|\.add\s*\(|\.delete\s*\(|\bdata-testid\b|\[native code\]|\bmock\b|\bref\s*:/;
const WRAP_EXTRA_PATTERN = /\brenderPath\b|\battributes\b/;
const EVENT_PROP_PATTERN = /^on[A-Z]/;
const PROBE_CHILDREN = Symbol('native-template-children');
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
  const ok =
    !proto?.isReactComponent &&
    !HOOK_CALL_PATTERN.test(source) &&
    !SIDE_EFFECT_SOURCE_PATTERN.test(source);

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
    vdom = (component as (props: Record<string, unknown>) => unknown)({
      attributes: probeAttributes,
      children: PROBE_CHILDREN,
      element,
    });
  } catch {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  if (!isReactHostElement(vdom)) {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  const outerProps = extractPlainHostProps(
    vdom.props,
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

  const child = vdom.props.children;

  if (child === PROBE_CHILDREN) {
    return {
      attrs: outerProps.attrs,
      className,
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

    if (!wrapperProps) return null;
    if (child.props.children === PROBE_CHILDREN) {
      return {
        attrs: outerProps.attrs,
        className,
        style: outerProps.style,
        tag: vdom.type,
        wrapperAttrs: wrapperProps.attrs ? [wrapperProps.attrs] : undefined,
        wrapperClassNames: wrapperProps.className
          ? [wrapperProps.className]
          : undefined,
        wrapperStyles: wrapperProps.style ? [wrapperProps.style] : undefined,
        wrapperTags: [child.type],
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
    vdom = (wrapFn as (props: Record<string, unknown>) => unknown)({
      ...wrapProps,
      children: PROBE_CHILDREN,
    });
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
    vdom = (component as (props: Record<string, unknown>) => unknown)({
      attributes: pluginClassName
        ? { ...PROBE_LEAF_ATTRS, className: pluginClassName }
        : PROBE_LEAF_ATTRS,
      children: PROBE_CHILDREN,
      leaf: marks,
      text: marks,
    });
  } catch {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  if (!isReactHostElement(vdom)) {
    UNSUPPORTED_COMPONENTS.add(component);

    return null;
  }

  const extracted = extractPlainHostProps(
    vdom.props,
    RESERVED_LEAF_ATTRS,
    false
  );

  if (
    !extracted ||
    extracted.attrs ||
    extracted.style ||
    vdom.props.children !== PROBE_CHILDREN
  ) {
    return null;
  }

  return {
    className: extracted.className ?? pluginClassName,
    tag: vdom.type,
  };
};
