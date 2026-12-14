import type {
  DOMElementSpec,
  DOMLeafSpec,
  DOMLeafTagSpec,
  DOMSpecAttributeValue,
  DOMWrapperSpec,
} from '../../facade';
import { RESERVED_EDITOR_HOST_ATTRIBUTES } from '../mergePlateRenderedAttributes';
import { isHtmlVoidElementTag } from './defaultElementTag';
import {
  finalizeNodeAttributes,
  mergeNodeAttributes,
} from './mergeNodeAttributes.internal';

const EVENT_PROP_PATTERN = /^on/i;
const VALID_NATIVE_TAG_PATTERN = /^[a-z][a-z0-9-]*$/i;

const UNSAFE_DOM_SPEC_TAGS = new Set([
  'applet',
  'base',
  'embed',
  'iframe',
  'link',
  'math',
  'meta',
  'noscript',
  'object',
  'script',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
]);

const RESERVED_DOM_SPEC_ATTRS = new Set([
  ...RESERVED_EDITOR_HOST_ATTRIBUTES,
  'children',
  'class',
  'classname',
  'dangerouslysetinnerhtml',
  'key',
  'ref',
  'style',
]);

const REACT_BOOLEAN_ATTRS = new Set([
  'checked',
  'controls',
  'disabled',
  'hidden',
  'inert',
  'loop',
  'multiple',
  'muted',
  'noValidate',
  'open',
  'playsInline',
  'readOnly',
  'required',
  'reversed',
  'selected',
]);

const BLOCK_RELATIVE_STYLE: Readonly<Record<string, string>> = Object.freeze({
  position: 'relative',
});

const COMPOSED_ELEMENT_SPEC_CACHE = new WeakMap<
  DOMElementSpec,
  Map<string, DOMElementSpec | null>
>();

const isDeeplyFrozenElementSpec = (spec: DOMElementSpec): boolean => {
  if (!Object.isFrozen(spec)) return false;
  if (spec.attrs && !Object.isFrozen(spec.attrs)) return false;
  if (spec.style && !Object.isFrozen(spec.style)) return false;
  if (spec.wrappers) {
    if (!Object.isFrozen(spec.wrappers)) return false;
    for (const wrapper of spec.wrappers) {
      if (!wrapper || !Object.isFrozen(wrapper)) return false;
      if (wrapper.attrs && !Object.isFrozen(wrapper.attrs)) return false;
      if (wrapper.style && !Object.isFrozen(wrapper.style)) return false;
    }
  }

  return true;
};

export const isDeeplyFrozenLeafSpec = (spec: DOMLeafSpec): boolean => {
  if (!Object.isFrozen(spec) || !Object.isFrozen(spec.tags)) return false;
  if (spec.attrs && !Object.isFrozen(spec.attrs)) return false;
  if (spec.style && !Object.isFrozen(spec.style)) return false;
  for (const entry of spec.tags) {
    if (typeof entry === 'string') continue;
    if (!entry || !Object.isFrozen(entry)) return false;
    if (entry.attrs && !Object.isFrozen(entry.attrs)) return false;
    if (entry.style && !Object.isFrozen(entry.style)) return false;
  }

  return true;
};

const DOM_ATTR_TO_REACT_PROP: Readonly<Record<string, string>> = {
  colspan: 'colSpan',
  contenteditable: 'contentEditable',
  rowspan: 'rowSpan',
  spellcheck: 'spellCheck',
  tabindex: 'tabIndex',
};

const REACT_PROP_TO_DOM_ATTR: Readonly<Record<string, string>> = {
  colSpan: 'colspan',
  contentEditable: 'contenteditable',
  rowSpan: 'rowspan',
  spellCheck: 'spellcheck',
  tabIndex: 'tabindex',
};

export type AnyDOMSpecResolver = (
  context: any
) => DOMElementSpec | DOMLeafSpec | null;

export type AnyWrapNodeChildrenDOMSpecResolver = (
  context: any
) => readonly DOMWrapperSpec[] | null;

/**
 * Resolve an attached `.domSpec` callback on a function component or React
 * exotic wrapper (`React.memo`, `React.forwardRef`).
 */
export const getComponentDomSpec = (
  component: unknown
): AnyDOMSpecResolver | null => {
  if (!component) return null;

  if (typeof component === 'function') {
    const fn = (component as { domSpec?: unknown }).domSpec;

    return typeof fn === 'function' ? (fn as AnyDOMSpecResolver) : null;
  }

  if (typeof component === 'object') {
    const direct = (component as { domSpec?: unknown }).domSpec;

    if (typeof direct === 'function') return direct as AnyDOMSpecResolver;

    const inner =
      (component as { render?: unknown; type?: unknown }).type ??
      (component as { render?: unknown }).render;

    if (
      typeof inner === 'function' ||
      (typeof inner === 'object' && inner !== null)
    ) {
      return getComponentDomSpec(inner);
    }
  }

  return null;
};

/**
 * Resolve an attached `.domSpec` callback on a `slots.wrapNodeChildren`
 * wrapper function.
 */
export const getWrapNodeChildrenDomSpec = (
  wrapper: unknown
): AnyWrapNodeChildrenDOMSpecResolver | null => {
  if (typeof wrapper !== 'function') return null;

  const fn = (wrapper as { domSpec?: unknown }).domSpec;

  return typeof fn === 'function'
    ? (fn as AnyWrapNodeChildrenDOMSpecResolver)
    : null;
};

export const isValidNativeDOMTag = (tag: unknown): tag is string => {
  if (typeof tag !== 'string' || !VALID_NATIVE_TAG_PATTERN.test(tag)) {
    return false;
  }

  const lower = tag.toLowerCase();

  return (
    !UNSAFE_DOM_SPEC_TAGS.has(lower) &&
    !isHtmlVoidElementTag(lower as keyof HTMLElementTagNameMap)
  );
};

const sanitizeDOMSpecAttrs = (
  attrs: Readonly<Record<string, DOMSpecAttributeValue>> | undefined
): Readonly<Record<string, DOMSpecAttributeValue>> | null | undefined => {
  if (!attrs) return undefined;

  let changed = false;
  let result: Record<string, DOMSpecAttributeValue> | undefined;

  for (const key of Object.keys(attrs)) {
    const val = attrs[key];

    if (val === undefined || val === null) {
      changed = true;
      continue;
    }

    const lowerKey = key.toLowerCase();

    if (
      lowerKey === 'ref' ||
      lowerKey === 'dangerouslysetinnerhtml' ||
      EVENT_PROP_PATTERN.test(key)
    ) {
      return null;
    }

    if (RESERVED_DOM_SPEC_ATTRS.has(lowerKey)) {
      changed = true;
      continue;
    }

    if (
      typeof val !== 'string' &&
      typeof val !== 'number' &&
      typeof val !== 'boolean'
    ) {
      return null;
    }

    const attrName = REACT_PROP_TO_DOM_ATTR[key] ?? key;

    if (attrName !== key) {
      changed = true;
    }

    result ??= {};
    result[attrName] = val;
  }

  if (!changed) return attrs;

  return result;
};

const sanitizeDOMWrapperSpec = (
  wrapper: DOMWrapperSpec
): DOMWrapperSpec | null => {
  if (!wrapper || !isValidNativeDOMTag(wrapper.tag)) return null;
  if (!wrapper.attrs) return wrapper;

  const cleanAttrs = sanitizeDOMSpecAttrs(wrapper.attrs);

  if (cleanAttrs === null) return null;
  if (cleanAttrs === wrapper.attrs) return wrapper;

  return {
    ...wrapper,
    attrs: cleanAttrs,
  };
};

const sanitizeDOMWrappers = (
  wrappers: readonly DOMWrapperSpec[] | undefined
): readonly DOMWrapperSpec[] | null | undefined => {
  if (!wrappers || wrappers.length === 0) return wrappers;

  let changed = false;
  const sanitized: DOMWrapperSpec[] = [];

  for (const wrapper of wrappers) {
    const clean = sanitizeDOMWrapperSpec(wrapper);

    if (!clean) return null;
    if (clean !== wrapper) changed = true;
    sanitized.push(clean);
  }

  return changed ? sanitized : wrappers;
};

export const sanitizeDOMLeafSpec = (
  spec: DOMLeafSpec | null | undefined
): DOMLeafSpec | null => {
  if (!isValidDOMLeafSpec(spec)) return null;

  const cleanAttrs = sanitizeDOMSpecAttrs(spec.attrs);

  if (cleanAttrs === null) return null;

  let tagsChanged = false;
  const cleanTags: DOMLeafTagSpec[] = [];

  for (const entry of spec.tags) {
    if (typeof entry === 'string') {
      cleanTags.push(entry);
      continue;
    }
    if (!entry.attrs) {
      cleanTags.push(entry);
      continue;
    }
    const cleanEntryAttrs = sanitizeDOMSpecAttrs(entry.attrs);

    if (cleanEntryAttrs === null) return null;
    if (cleanEntryAttrs === entry.attrs) {
      cleanTags.push(entry);
    } else {
      tagsChanged = true;
      cleanTags.push({
        ...entry,
        attrs: cleanEntryAttrs,
      });
    }
  }

  if (cleanAttrs === spec.attrs && !tagsChanged) return spec;

  return {
    ...spec,
    attrs: cleanAttrs,
    tags: cleanTags,
  };
};

export const isValidDOMElementSpec = (
  spec: DOMElementSpec | null | undefined
): spec is DOMElementSpec => {
  if (!spec || typeof spec !== 'object' || !isValidNativeDOMTag(spec.tag)) {
    return false;
  }

  if (spec.wrappers) {
    for (const wrapper of spec.wrappers) {
      if (!wrapper || !isValidNativeDOMTag(wrapper.tag)) return false;
    }
  }

  return true;
};

export const isValidDOMLeafSpec = (
  spec: DOMLeafSpec | null | undefined
): spec is DOMLeafSpec => {
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.tags)) {
    return false;
  }

  for (const tagEntry of spec.tags) {
    const tag = typeof tagEntry === 'string' ? tagEntry : tagEntry?.tag;

    if (!isValidNativeDOMTag(tag)) return false;
  }

  return true;
};

/**
 * Validate and extract plain host attributes (no event handlers, refs, or
 * non-primitive values) from Plate `inject.nodeProps` or `render.attributes`.
 */
export const extractPlainElementAttributes = (
  props: Record<string, unknown>
): Readonly<{
  attrs?: Record<string, DOMSpecAttributeValue>;
  className?: string;
  style?: Record<string, string | number | undefined>;
}> | null => {
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, DOMSpecAttributeValue> | undefined;

  for (const key of Object.keys(props)) {
    const val = props[key];

    if (val === undefined || val === null) continue;
    if (
      val === false &&
      key !== 'contentEditable' &&
      key !== 'contenteditable' &&
      key !== 'spellCheck' &&
      key !== 'spellcheck'
    ) {
      continue;
    }
    const lowerKey = key.toLowerCase();

    if (
      lowerKey === 'ref' ||
      lowerKey === 'dangerouslysetinnerhtml' ||
      EVENT_PROP_PATTERN.test(key)
    ) {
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
    if (RESERVED_DOM_SPEC_ATTRS.has(lowerKey)) continue;
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      const attrName = REACT_PROP_TO_DOM_ATTR[key] ?? key;

      attrs ??= {};
      attrs[attrName] = val;
      continue;
    }

    return null;
  }

  return { attrs, className, style };
};

/**
 * Convert declarative `DOMElementSpec['attrs']` into React JSX host props for
 * fallback React and `EditorStatic` rendering.
 */
export const domSpecAttrsToReactProps = (
  attrs: Readonly<Record<string, DOMSpecAttributeValue>> | undefined
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  if (!attrs) return result;

  for (const key of Object.keys(attrs)) {
    const val = attrs[key];
    const lowerKey = key.toLowerCase();

    if (
      RESERVED_DOM_SPEC_ATTRS.has(lowerKey) ||
      EVENT_PROP_PATTERN.test(key) ||
      val === undefined ||
      val === null ||
      (typeof val !== 'string' &&
        typeof val !== 'number' &&
        typeof val !== 'boolean')
    ) {
      continue;
    }

    const reactKey = DOM_ATTR_TO_REACT_PROP[lowerKey] ?? key;

    if (reactKey === 'contentEditable' || reactKey === 'spellCheck') {
      result[reactKey] = val;
      continue;
    }

    if (val === false) continue;
    if (val === true) {
      result[reactKey] = REACT_BOOLEAN_ATTRS.has(reactKey) ? true : '';
      continue;
    }
    result[reactKey] = val;
  }

  return result;
};

/**
 * Compose Plate plugin class, injected/render attributes, declarative spec
 * props, and non-inline `position: relative` in the exact precedence order
 * used by `EditorElement`.
 */
export const composeDOMElementSpec = ({
  extraAttributes,
  extraWrappers,
  isInline,
  pluginClass,
  spec,
}: Readonly<{
  extraAttributes?: Record<string, unknown>;
  extraWrappers?: readonly DOMWrapperSpec[];
  isInline: boolean;
  pluginClass?: string;
  spec: DOMElementSpec;
}>): DOMElementSpec | null => {
  const canCacheFrozen =
    !extraAttributes &&
    (!extraWrappers || extraWrappers.length === 0) &&
    isDeeplyFrozenElementSpec(spec);
  let cacheKey = '';
  let byVariant: Map<string, DOMElementSpec | null> | undefined;

  if (canCacheFrozen) {
    byVariant = COMPOSED_ELEMENT_SPEC_CACHE.get(spec);
    cacheKey = `${pluginClass ?? ''}|${isInline ? '1' : '0'}`;
    const cached = byVariant?.get(cacheKey);

    if (cached !== undefined) return cached;
  }

  if (!isValidDOMElementSpec(spec)) {
    if (canCacheFrozen) {
      byVariant ??= new Map();
      byVariant.set(cacheKey, null);
      COMPOSED_ELEMENT_SPEC_CACHE.set(spec, byVariant);
    }

    return null;
  }

  if (
    !extraAttributes &&
    !spec.attrs &&
    !spec.style &&
    (!extraWrappers || extraWrappers.length === 0)
  ) {
    const cleanWrappers = sanitizeDOMWrappers(spec.wrappers);

    if (cleanWrappers === null) {
      if (canCacheFrozen) {
        byVariant ??= new Map();
        byVariant.set(cacheKey, null);
        COMPOSED_ELEMENT_SPEC_CACHE.set(spec, byVariant);
      }

      return null;
    }

    const className =
      pluginClass && spec.className
        ? `${pluginClass} ${spec.className}`
        : spec.className || pluginClass || undefined;
    const fastResult: DOMElementSpec = {
      attrs: undefined,
      className,
      style: isInline ? undefined : BLOCK_RELATIVE_STYLE,
      tag: spec.tag,
      wrappers: cleanWrappers,
    };

    if (canCacheFrozen) {
      Object.freeze(fastResult);
      byVariant ??= new Map();
      byVariant.set(cacheKey, fastResult);
      COMPOSED_ELEMENT_SPEC_CACHE.set(spec, byVariant);
    }

    return fastResult;
  }

  let merged: Record<string, unknown> = pluginClass
    ? { className: pluginClass }
    : {};

  if (extraAttributes) {
    merged = mergeNodeAttributes(merged, extraAttributes);
  }

  const specMergedProps: Record<string, unknown> = {
    ...spec.attrs,
    className: spec.className,
    style: spec.style,
  };

  merged = mergeNodeAttributes(merged, specMergedProps);

  if (!isInline) {
    merged.style = {
      position: 'relative',
      ...(merged.style as Record<string, unknown> | undefined),
    };
  }

  const plain = extractPlainElementAttributes(finalizeNodeAttributes(merged));

  if (!plain) {
    if (canCacheFrozen) {
      byVariant ??= new Map();
      byVariant.set(cacheKey, null);
      COMPOSED_ELEMENT_SPEC_CACHE.set(spec, byVariant);
    }

    return null;
  }

  const baseWrappers = spec.wrappers;
  const rawWrappers =
    extraWrappers && extraWrappers.length > 0
      ? baseWrappers && baseWrappers.length > 0
        ? [...baseWrappers, ...extraWrappers]
        : extraWrappers
      : baseWrappers;
  const combinedWrappers = sanitizeDOMWrappers(rawWrappers);

  if (combinedWrappers === null) {
    if (canCacheFrozen) {
      byVariant ??= new Map();
      byVariant.set(cacheKey, null);
      COMPOSED_ELEMENT_SPEC_CACHE.set(spec, byVariant);
    }

    return null;
  }

  const result: DOMElementSpec = {
    attrs: plain.attrs,
    className: plain.className,
    style: plain.style,
    tag: spec.tag,
    wrappers: combinedWrappers,
  };

  if (canCacheFrozen) {
    Object.freeze(result);
    byVariant ??= new Map();
    byVariant.set(cacheKey, result);
    COMPOSED_ELEMENT_SPEC_CACHE.set(spec, byVariant);
  }

  return result;
};

export const attachPluginClassToLeafTags = (
  tags: readonly DOMLeafTagSpec[],
  pluginClass: string | undefined
): DOMLeafTagSpec[] => {
  if (!pluginClass || tags.length === 0) return [...tags];

  const [first, ...rest] = tags;
  const firstTag: DOMLeafTagSpec =
    typeof first === 'string'
      ? { className: pluginClass, tag: first }
      : {
          ...first,
          className: first.className
            ? `${pluginClass} ${first.className}`
            : pluginClass,
        };

  return [firstTag, ...rest];
};
