import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import {
  type AnyPlugin,
  type CompiledKit,
  type CompiledPluginEntry,
  createKit,
} from '../core/plugins';
import {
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
import { isUnsafeStyleAttr, VOID_TAGS } from '../html/core-html';
import type {
  EditorLeafProps,
  StaticReactChildInput,
  StaticReactElement,
  StaticStyleProperties,
} from './types';

export function compileStaticKit(
  plugins: readonly AnyPlugin[],
  schema?: SchemaIdentityConfig
) {
  return createKit(plugins, { schema });
}

export const EMPTY_STATIC_KIT = compileStaticKit([]);

export function staticRender(entry: CompiledPluginEntry) {
  return editOnly(entry, 'render')
    ? {}
    : {
        ...entry.handle.spec.render,
        ...(entry.options.render as Record<string, unknown> | undefined),
      };
}

export function mergeAttributes(
  target: Record<string, unknown>,
  source: unknown
) {
  if (!source || typeof source !== 'object') return;
  for (const [k, v] of Object.entries(source)) {
    if (!isSafeObjectKey(k) || v === undefined) continue;
    if (
      k === 'className' &&
      typeof target.className === 'string' &&
      typeof v === 'string'
    ) {
      target.className += ` ${v}`;
    } else if (k === 'style' && v && typeof v === 'object') {
      target.style = { ...(target.style as object), ...v };
    } else target[k] = v;
  }
}

export function validateStaticDocument(
  kit: CompiledKit,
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
  kit: CompiledKit | undefined
): CompiledKit | undefined {
  if (!kit || kit.injects.length === 0) return kit;
  const filtered = kit.injects.filter((entry) => {
    const pluginEntry = kit.pluginsByKey.get(entry.pluginKey);
    if (!pluginEntry) return true;
    return !editOnly(pluginEntry, 'inject');
  });
  return filtered.length === kit.injects.length
    ? kit
    : { ...kit, injects: filtered };
}

export function collectPresentationComponents(
  presentation: unknown
): Map<string, (props: Record<string, unknown>) => unknown> {
  const map = new Map<string, (props: Record<string, unknown>) => unknown>();
  if (!presentation) return map;
  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const handle =
      rec.handle && typeof rec.handle === 'object'
        ? (rec.handle as Record<string, unknown>)
        : rec;
    const spec =
      handle.spec && typeof handle.spec === 'object'
        ? (handle.spec as Record<string, unknown>)
        : handle;
    const opts =
      rec.options && typeof rec.options === 'object'
        ? (rec.options as Record<string, unknown>)
        : null;
    const comp =
      typeof opts?.component === 'function'
        ? (opts.component as (props: Record<string, unknown>) => unknown)
        : typeof spec.component === 'function'
          ? (spec.component as (props: Record<string, unknown>) => unknown)
          : null;
    if (!comp) return;
    const rawNode =
      spec.node && typeof spec.node === 'object'
        ? (spec.node as Record<string, unknown>)
        : null;
    const elType =
      typeof rawNode?.type === 'string' && rawNode.type.length > 0
        ? rawNode.type
        : typeof spec.key === 'string' && spec.key.length > 0
          ? spec.key
          : null;
    if (elType) {
      map.set(elType, comp);
    }
  };
  visit(presentation);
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
): CompiledKit | undefined {
  if (!presentation) return undefined;
  if (
    typeof presentation === 'object' &&
    !Array.isArray(presentation) &&
    'domElementSpecs' in presentation &&
    'injects' in presentation &&
    'slots' in presentation
  ) {
    return presentation as CompiledKit;
  }
  if (!Array.isArray(presentation)) return undefined;
  const flat: AnyPlugin[] = [];
  const collect = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) collect(child);
      return;
    }
    if (typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (
        ('spec' in rec && typeof rec.spec === 'object') ||
        ('handle' in rec && typeof rec.handle === 'object') ||
        typeof rec.key === 'string'
      ) {
        flat.push(item as AnyPlugin);
      }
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
  baseKit: CompiledKit | undefined,
  presentationKit: CompiledKit | undefined
): CompiledKit | undefined {
  if (!baseKit) return presentationKit;
  if (!presentationKit) return baseKit;

  const domElementSpecs = new Map(baseKit.domElementSpecs);
  for (const [k, v] of presentationKit.domElementSpecs) {
    domElementSpecs.set(k, v);
  }

  const overriddenInjectKeys = new Set(
    presentationKit.injects.map((entry) => entry.pluginKey)
  );
  const injects = [
    ...baseKit.injects.filter(
      (entry) => !overriddenInjectKeys.has(entry.pluginKey)
    ),
    ...presentationKit.injects,
  ];

  const slots = new Map(baseKit.slots);
  for (const [slotName, presEntries] of presentationKit.slots) {
    const baseEntries = slots.get(slotName) ?? [];
    const presKeys = new Set(presEntries.map((e) => e.pluginKey));
    slots.set(slotName, [
      ...baseEntries.filter((e) => !presKeys.has(e.pluginKey)),
      ...presEntries,
    ]);
  }

  return {
    ...baseKit,
    domElementSpecs,
    injects,
    slots,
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
      if (val === undefined) continue;
      const mappedKey = STATIC_REACT_ATTR_MAP[rawKey.toLowerCase()] ?? rawKey;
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
        out[mappedKey] = val;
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
    const cleanStyle: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(style)) {
      if (v !== undefined) cleanStyle[k] = v;
    }
    if (Object.keys(cleanStyle).length > 0) {
      out.style = cleanStyle;
    }
  }
  return out;
}
