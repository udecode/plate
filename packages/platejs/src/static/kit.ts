import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import type { Facet, Plugin } from '../core/facet';
import {
  componentFacet,
  domElementSpecFacet,
  domLeafSpecFacet,
  editOnlyFacet,
  injectFacet,
  MARK_VIEW_FACET_NAME,
  NODE_VIEW_FACET_NAME,
  REACT_RENDER_FACET_NAME,
  schemaFacet,
  slotFacet,
} from '../core/facets';
import { type CompiledPlugins, compilePlugins, isPlugin } from '../core/plugin';
import { isPluginNode } from '../core/plugin-core';
import {
  isUnsafeReactAttr,
  RESERVED_EDITOR_HOST_ATTRS,
  SAFE_ATTR_NAME_RE,
  sanitizeReactStyle,
  sanitizeUrlAttrValue,
} from '../core/render-spec';
import {
  type CompiledSchema,
  compileSchema,
  EditorSchemaValidationError,
  type SchemaIdentityConfig,
} from '../core/schema';
import {
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Path,
  type TextNode,
} from '../core/types';
import { collectSchemaContributions } from '../core/validate';
import { isUnsafeStyleAttr, VOID_TAGS } from '../html/core-html';
import type {
  EditorLeafProps,
  StaticReactChildInput,
  StaticReactElement,
  StaticStyleProperties,
} from './types';

export interface StaticKit {
  readonly explicitSchemaConfig?: SchemaIdentityConfig;
  readonly plugins: CompiledPlugins;
  readonly schema: CompiledSchema;
}

export const isLiveEditor = (source: unknown): source is Editor =>
  Boolean(
    source &&
    typeof source === 'object' &&
    !Array.isArray(source) &&
    '~state' in source &&
    'state' in source
  );

const STATIC_KIT_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, StaticKit>();

export const staticKitFromEditor = (editor: Editor): StaticKit => {
  const { plugins, schema } = editor.state;
  let kit = STATIC_KIT_CACHE.get(plugins);
  if (!kit || kit.schema !== schema) {
    kit = { plugins, schema };
    STATIC_KIT_CACHE.set(plugins, kit);
  }
  return kit;
};

export function withOverriddenFacet<Out>(
  plugins: CompiledPlugins,
  targetFacet: Facet<any, Out>,
  overrideValue: Out
): CompiledPlugins {
  return {
    ...plugins,
    getFacet: <T>(token: {
      readonly combine: (values: readonly any[]) => T;
    }): T =>
      (token as unknown) === (targetFacet as unknown)
        ? (overrideValue as unknown as T)
        : plugins.getFacet(token),
  };
}

export function compileStaticKit(
  plugins: readonly Plugin[],
  schema?: SchemaIdentityConfig
): StaticKit {
  const compiled = compilePlugins(plugins);
  const inputs = collectSchemaContributions(
    compiled.getFacet(schemaFacet),
    schema,
    compiled.pluginKeys,
    compiled.pluginOptions
  );
  const compiledSchema = compileSchema(inputs.defs, inputs.schemaConfig);
  return {
    ...(schema ? { explicitSchemaConfig: schema } : {}),
    plugins: compiled,
    schema: compiledSchema,
  };
}

export const EMPTY_STATIC_KIT = compileStaticKit([]);

const STATIC_COMPONENTS_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, ReadonlyMap<string, unknown>>();

export function staticComponents(
  plugins: CompiledPlugins
): ReadonlyMap<string, unknown> {
  const cached = STATIC_COMPONENTS_CACHE.get(plugins);
  if (cached) return cached;
  const base = plugins.getFacet(componentFacet);
  let merged: Map<string, unknown> | undefined;
  for (const [token, vals] of plugins.facetValues) {
    if (token.name === NODE_VIEW_FACET_NAME) {
      for (const entry of vals as ReadonlyArray<{
        readonly component?: unknown;
        readonly type?: string;
      }>) {
        if (entry?.type && entry.component !== undefined) {
          merged ??= new Map();
          merged.set(entry.type, entry.component);
        }
      }
    } else if (token.name === MARK_VIEW_FACET_NAME) {
      for (const entry of vals as ReadonlyArray<{
        readonly component?: unknown;
        readonly mark?: string;
      }>) {
        if (entry?.mark && entry.component !== undefined) {
          merged ??= new Map();
          merged.set(entry.mark, entry.component);
        }
      }
    }
  }
  let result: ReadonlyMap<string, unknown> = base;
  if (merged) {
    for (const [k, v] of base) {
      merged.set(k, v);
    }
    result = merged;
  }
  STATIC_COMPONENTS_CACHE.set(plugins, result);
  return result;
}

export function staticRender(
  plugins: CompiledPlugins,
  key: string
): Record<string, unknown> {
  if (editOnly(plugins.getFacet(editOnlyFacet), key, 'render')) return {};
  const opts = plugins.pluginOptions.get(key);
  const optRender =
    opts?.render && typeof opts.render === 'object'
      ? (opts.render as Record<string, unknown>)
      : undefined;
  let facetRender: Record<string, unknown> | undefined;
  for (const [token, vals] of plugins.facetValues) {
    if (token.name !== REACT_RENDER_FACET_NAME) continue;
    for (const entry of vals as ReadonlyArray<{
      readonly pluginKey?: string;
      readonly render?: Record<string, unknown>;
    }>) {
      if (
        entry?.pluginKey === key &&
        entry.render &&
        typeof entry.render === 'object'
      ) {
        Object.assign((facetRender ??= {}), entry.render);
      }
    }
  }
  return optRender || facetRender ? { ...optRender, ...facetRender } : {};
}

export function mergeAttributes(
  target: Record<string, unknown>,
  source: unknown,
  skipReserved = false
) {
  if (!source || typeof source !== 'object') return;
  for (const [k, v] of Object.entries(source)) {
    if (
      isUnsafeReactAttr(k) ||
      !SAFE_ATTR_NAME_RE.test(k) ||
      v === undefined ||
      (skipReserved && RESERVED_EDITOR_HOST_ATTRS.has(k.toLowerCase()))
    ) {
      continue;
    }
    if (
      k === 'className' &&
      typeof target.className === 'string' &&
      typeof v === 'string'
    ) {
      target.className += ` ${v}`;
    } else if (k === 'style') {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const safe = sanitizeReactStyle(v as Record<string, unknown>);
        if (Object.keys(safe).length > 0) {
          target.style = { ...(target.style as object), ...safe };
        }
      }
    } else if (typeof v === 'string') {
      const safe = sanitizeUrlAttrValue(k, v);
      if (safe !== null) target[k] = safe;
    } else target[k] = v;
  }
}

export function validateStaticDocument(
  kit: StaticKit,
  doc: DocumentValue,
  fragment = false
) {
  if (!doc) throw new EditorSchemaValidationError('Expected a document');
  const { schema } = kit;
  schema.assertDocument(doc);
  if (!fragment) {
    for (const [i, slot] of (schema.rootConstraint?.prefix ?? []).entries()) {
      const node = doc.children[i];
      if (
        !node ||
        !isElementNode(node) ||
        node.type !== slot.type ||
        Object.entries(slot.properties).some(([k, v]) => node[k] !== v)
      ) {
        throw new EditorSchemaValidationError(
          `primary root cannot contain "${node && isElementNode(node) ? node.type : ''}" at ${i}`
        );
      }
    }
    for (const node of doc.children) {
      if (
        isElementNode(node) &&
        kit.explicitSchemaConfig?.root &&
        !schema.allowsElementType('root', node.type)
      ) {
        throw new EditorSchemaValidationError(
          `primary root cannot contain "${node.type}"`
        );
      }
    }
  }
}

const REACT_HOOK_ERROR_RE =
  /invalid hook call|resolveDispatcher|dispatcher\.use[A-Z]|reading 'use[A-Z]|must be used (?:inside|within)|Rendered (?:more|fewer) hooks|ReactCurrentDispatcher|Minified React error #(?:300|310|321)\b|react\.dev\/errors\/(?:300|310|321)\b/i;

// Production React reads the hook directly from a null dispatcher. Engines
// report either the property name or the expression that tried to read it.
const NULL_HOOK_ACCESS_RE =
  /(?:reading ['"]|property ['"]|evaluating ['"][^'"]*\.)use(?:[A-Z]\w*)?['"]/;

export function isReactHookContextError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof ReferenceError) return false;
  return (
    REACT_HOOK_ERROR_RE.test(error.message) ||
    (error instanceof TypeError &&
      error.message.includes('null') &&
      NULL_HOOK_ACCESS_RE.test(error.message))
  );
}

export const STATIC_RAW_CHILDREN_MARKER = '__STATIC_CHILDREN_SLOT__';

export function coerceStaticString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return '';
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

export function stripEditOnlyInjects(
  kit: StaticKit | undefined
): StaticKit | undefined {
  if (!kit) return kit;
  const injects = kit.plugins.getFacet(injectFacet);
  if (injects.length === 0) return kit;
  const editOnlyMap = kit.plugins.getFacet(editOnlyFacet);
  const filtered = injects.filter(
    (entry) => !editOnly(editOnlyMap, entry.pluginKey, 'inject')
  );
  return filtered.length === injects.length
    ? kit
    : {
        ...kit,
        plugins: withOverriddenFacet(kit.plugins, injectFacet, filtered),
      };
}

export function collectPresentationComponents(
  presentation: unknown
): Map<string, (props: Record<string, unknown>) => unknown> {
  const map = new Map<string, (props: Record<string, unknown>) => unknown>();
  if (!presentation) return map;
  const compiled = compilePresentationKit(presentation);
  if (compiled) {
    for (const [key, comp] of staticComponents(compiled.plugins)) {
      if (typeof comp === 'function') {
        map.set(key, comp as (props: Record<string, unknown>) => unknown);
      }
    }
  } else if (typeof presentation === 'object' && !Array.isArray(presentation)) {
    const rec = presentation as Record<string, unknown>;
    if (typeof rec.key === 'string' && typeof rec.component === 'function') {
      map.set(
        rec.key,
        rec.component as (props: Record<string, unknown>) => unknown
      );
    }
  }
  return map;
}

// Pure React 19 element descriptor constructed with zero runtime or type React imports
// so Layer 2 `vnext/static` stays strictly React-free and DOM-free in neutral bundles.
const REACT_ELEMENT_TYPE = Symbol.for('react.transitional.element');

export function createStaticElement(
  type: string | ((props: any) => any),
  props: Record<string, unknown>,
  children?: unknown,
  key: string | null = null
): StaticReactElement {
  return {
    $$typeof: REACT_ELEMENT_TYPE,
    key,
    props: children !== undefined ? { ...props, children } : props,
    type,
  } as unknown as StaticReactElement;
}

type UnwrapElementType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? ElementNode extends N
      ? any
      : N
    : any
  : T extends ElementNode
    ? ElementNode extends T
      ? any
      : T
    : any;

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
  readonly element?: UnwrapElementType<TElement>;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly slots?: any;
  readonly style?: StaticStyleProperties;
  readonly [key: string]: unknown;
}): StaticReactElement {
  const extraAttrs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (
      (k.startsWith('data-') ||
        k.startsWith('aria-') ||
        k === 'id' ||
        k === 'role' ||
        k === 'title') &&
      v !== undefined
    ) {
      extraAttrs[k] = v;
    }
  }
  const attrObj = (
    attributes && typeof attributes === 'object' ? attributes : {}
  ) as Record<string, unknown>;
  if (rest.ref !== undefined) {
    const refs = [attrObj.ref, rest.ref];
    extraAttrs.ref = (node: unknown) => {
      const cleanups = refs.map((ref) => {
        if (typeof ref === 'function') {
          const cleanup = ref(node);
          return typeof cleanup === 'function' ? cleanup : () => ref(null);
        }
        if (ref && typeof ref === 'object' && 'current' in ref) {
          ref.current = node;
          return () => {
            ref.current = null;
          };
        }
        return undefined;
      });
      return () => {
        for (const cleanup of cleanups) cleanup?.();
      };
    };
  }
  const attrClass =
    typeof attrObj.className === 'string' ? attrObj.className : undefined;
  const mergedClassName =
    attrClass && className
      ? `${attrClass} ${className}`
      : (className ?? attrClass);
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
      ? {
          ...baseStyle,
          ...attrStyle,
          ...ownStyle,
        }
      : undefined;
  return createStaticElement(
    as,
    {
      ...attrObj,
      ...extraAttrs,
      ...(mergedClassName !== undefined ? { className: mergedClassName } : {}),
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

const REMOTE_MEDIA_ELEMENT_TYPES = new Set([
  'audio',
  'embed',
  'img',
  'image',
  'media_embed',
  'video',
]);

export const isRemoteMediaElement = (el: ElementNode): string | null => {
  if (!REMOTE_MEDIA_ELEMENT_TYPES.has(el.type)) return null;
  const raw =
    typeof el.url === 'string'
      ? el.url
      : typeof el.src === 'string'
        ? el.src
        : '';
  const trimmed = raw.trim();
  if (/^(?:https?:|\/\/)/iu.test(trimmed)) return trimmed;
  return null;
};

export const defaultStaticTag = (el: ElementNode): string => {
  switch (el.type) {
    case 'blockquote': {
      return 'blockquote';
    }
    case 'code_block': {
      return 'pre';
    }
    case 'code_line': {
      return 'div';
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      return el.type;
    }
    case 'heading': {
      const lvl =
        typeof el.level === 'number' && el.level >= 1 && el.level <= 6
          ? Math.floor(el.level)
          : 2;
      return `h${lvl}`;
    }
    case 'hr': {
      return 'hr';
    }
    case 'li': {
      return 'li';
    }
    case 'a':
    case 'link': {
      return 'a';
    }
    case 'ol': {
      return 'ol';
    }
    case 'p':
    case 'paragraph': {
      return 'p';
    }
    case 'table': {
      return 'table';
    }
    case 'td': {
      return 'td';
    }
    case 'th': {
      return 'th';
    }
    case 'tr': {
      return 'tr';
    }
    case 'ul': {
      return 'ul';
    }
    default: {
      return 'div';
    }
  }
};

const STATIC_REACT_ATTR_MAP: Readonly<Record<string, string>> = {
  class: 'className',
  colspan: 'colSpan',
  contenteditable: 'contentEditable',
  for: 'htmlFor',
  readonly: 'readOnly',
  rowspan: 'rowSpan',
  tabindex: 'tabIndex',
};

export function compilePresentationKit(
  presentation: unknown
): StaticKit | undefined {
  if (!presentation) return undefined;
  if (
    typeof presentation === 'object' &&
    !Array.isArray(presentation) &&
    'plugins' in presentation &&
    'schema' in presentation
  ) {
    return presentation as StaticKit;
  }
  if (!Array.isArray(presentation)) return undefined;
  const flat: Plugin[] = [];
  const collect = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) collect(child);
      return;
    }
    if (isPlugin(item) || isPluginNode(item)) {
      flat.push(item);
    }
  };
  collect(presentation);
  if (flat.length === 0) return undefined;
  try {
    return compileStaticKit(flat);
  } catch {
    return undefined;
  }
}

export function mergeStaticKits(
  baseKit: StaticKit | undefined,
  presentationKit: StaticKit | undefined
): StaticKit | undefined {
  if (!baseKit) return presentationKit;
  if (!presentationKit) return baseKit;

  const domElementSpecs = new Map(
    baseKit.plugins.getFacet(domElementSpecFacet)
  );
  for (const [k, v] of presentationKit.plugins.getFacet(domElementSpecFacet)) {
    domElementSpecs.set(k, v);
  }
  const domLeafSpecs = [
    ...baseKit.plugins.getFacet(domLeafSpecFacet),
    ...presentationKit.plugins.getFacet(domLeafSpecFacet),
  ];

  const presInjects = presentationKit.plugins.getFacet(injectFacet);
  const overriddenInjectKeys = new Set(
    presInjects.map((entry) => entry.pluginKey)
  );
  const injects = [
    ...baseKit.plugins
      .getFacet(injectFacet)
      .filter((entry) => !overriddenInjectKeys.has(entry.pluginKey)),
    ...presInjects,
  ];

  const slots = new Map(baseKit.plugins.getFacet(slotFacet));
  for (const [slotName, presEntries] of presentationKit.plugins.getFacet(
    slotFacet
  )) {
    const baseEntries = slots.get(slotName) ?? [];
    const presKeys = new Set(presEntries.map((e) => e.pluginKey));
    slots.set(slotName, [
      ...baseEntries.filter((e) => !presKeys.has(e.pluginKey)),
      ...presEntries,
    ]);
  }

  const mergedPlugins: CompiledPlugins = {
    ...baseKit.plugins,
    getFacet: <T>(token: {
      readonly combine: (values: readonly any[]) => T;
    }): T => {
      if ((token as unknown) === (domElementSpecFacet as unknown)) {
        return domElementSpecs as unknown as T;
      }
      if ((token as unknown) === (domLeafSpecFacet as unknown)) {
        return domLeafSpecs as unknown as T;
      }
      if ((token as unknown) === (injectFacet as unknown)) {
        return injects as unknown as T;
      }
      if ((token as unknown) === (slotFacet as unknown)) {
        return slots as unknown as T;
      }
      return baseKit.plugins.getFacet(token);
    },
  };

  return {
    ...baseKit,
    plugins: mergedPlugins,
  };
}

export function toStaticReactProps(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className: string | undefined,
  style: Readonly<Record<string, string | number | undefined>> | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (attrs) {
    for (const [rawKey, val] of Object.entries(attrs)) {
      if (
        val === undefined ||
        isUnsafeReactAttr(rawKey) ||
        !SAFE_ATTR_NAME_RE.test(rawKey)
      ) {
        continue;
      }
      const mappedKey = STATIC_REACT_ATTR_MAP[rawKey.toLowerCase()] ?? rawKey;
      if (isUnsafeReactAttr(mappedKey)) continue;
      if (mappedKey === 'style') {
        if (isUnsafeStyleAttr(val)) continue;
        const styles: Record<string, string> = {};
        for (const declaration of val.split(';')) {
          const index = declaration.indexOf(':');
          if (index <= 0) continue;
          const name = declaration.slice(0, index).trim();
          if (!isSafeObjectKey(name)) continue;
          styles[
            name.startsWith('--')
              ? name
              : name.replace(/-([a-z])/g, (_, letter: string) =>
                  letter.toUpperCase()
                )
          ] = declaration.slice(index + 1).trim();
        }
        out.style = styles;
      } else if (mappedKey === 'className') {
        out.className =
          typeof out.className === 'string' && out.className
            ? `${out.className} ${val}`
            : val;
      } else {
        const safe = sanitizeUrlAttrValue(rawKey, val);
        if (safe !== null) out[mappedKey] = safe;
      }
    }
  }
  if (className) {
    out.className =
      typeof out.className === 'string' && out.className
        ? `${out.className} ${className}`
        : className;
  }
  if (style && Object.keys(style).length > 0) {
    const cleanStyle = sanitizeReactStyle(style);
    if (Object.keys(cleanStyle).length > 0) {
      out.style = { ...(out.style as object), ...cleanStyle };
    }
  }
  return out;
}
