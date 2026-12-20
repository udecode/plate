import {
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
} from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import {
  applyKitInjectsToSpec,
  defaultElementSpec,
  escapeHtmlAttr,
  type HtmlRenderSpec,
  INLINE_CONTENT_TAGS,
  isUnsafeCssValue,
  isUnsafeStyleAttr,
  renderNodeToHtml,
  resolveSanitizedAttrs,
  SAFE_HTML_TAGS,
  sanitizeSrcset,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  URL_ATTRS,
  VOID_TAGS,
} from '../core/html';
import { RAW_SKIP_HTML_TAGS, VOID_HTML_TAGS } from '../core/html-scan';
import {
  type AnyPlugin,
  type CompiledKit,
  type CompiledPluginEntry,
  createKit,
  getPluginExtendFns,
} from '../core/plugins';
import {
  EditorSchemaValidationError,
  type SchemaIdentityConfig,
} from '../core/schema';
import { sanitizeHtmlFragment } from '../core/static-html';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type TextNode,
} from '../core/types';
import { getStaticReactMarkupRenderer } from './react-renderer-slot';

function compileStaticKit(
  plugins: readonly AnyPlugin[],
  schema?: SchemaIdentityConfig
) {
  return createKit(plugins, { schema });
}

const EMPTY_STATIC_KIT = compileStaticKit([]);

function staticRender(entry: CompiledPluginEntry) {
  return editOnly(entry, 'render')
    ? {}
    : {
        ...entry.handle.spec.render,
        ...(entry.options.render as Record<string, unknown> | undefined),
      };
}

function mergeAttributes(target: Record<string, unknown>, source: unknown) {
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

function validateStaticDocument(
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
  /invalid hook call|resolveDispatcher|dispatcher\.use[A-Z]|reading 'use[A-Z]|must be used (?:inside|within)|Rendered (?:more|fewer) hooks|ReactCurrentDispatcher/i;

const SAFE_STATIC_IMG_DATA_URL_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;

const REACT_CONTEXT_TYPE = Symbol.for('react.context');
const REACT_PROVIDER_TYPE = Symbol.for('react.provider');

function isReactHookContextError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof ReferenceError) return false;
  return REACT_HOOK_ERROR_RE.test(error.message);
}

/** Options controlling static HTML serialization, widgets, attributes, and remote media. */
export interface SerializeStaticOptions {
  readonly editor?: Editor;
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: CompiledKit;
  readonly presentation?: unknown;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly root?: string;
  readonly widgetTypes?: ReadonlySet<string>;
}

const STATIC_RAW_CHILDREN_MARKER = '__STATIC_CHILDREN_SLOT__';

function coerceStaticString(value: unknown): string {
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

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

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

function renderStaticReactNodeToHtml(node: unknown): string {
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

function collectPresentationComponents(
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

function scopeStaticEditorToRoot(
  baseEditor: Editor | undefined,
  targetRoot: string | undefined,
  fallbackEditor?: Editor
): Editor | undefined {
  if (!baseEditor) return baseEditor;
  const normalizedTarget =
    targetRoot && targetRoot.length > 0 ? targetRoot : 'main';
  const currentRoot = baseEditor.read?.view?.root?.() ?? 'main';
  let scoped: Editor = baseEditor;
  if (normalizedTarget !== currentRoot) {
    const baseRead = baseEditor.read as unknown as Record<string, unknown>;
    const baseView =
      baseRead?.view && typeof baseRead.view === 'object'
        ? (baseRead.view as Record<string, unknown>)
        : {};
    const baseChildren =
      typeof baseRead?.children === 'function'
        ? (baseRead.children as (root?: string) => readonly Descendant[])
        : undefined;
    const baseNode =
      typeof baseRead?.node === 'function'
        ? (baseRead.node as (at: Path, root?: string) => Descendant | null)
        : undefined;
    const baseKey =
      typeof baseRead?.key === 'function'
        ? (baseRead.key as (target: unknown, root?: string) => NodeKey | null)
        : undefined;
    const baseNodes =
      baseRead?.nodes && typeof baseRead.nodes === 'object'
        ? (baseRead.nodes as Record<string, unknown>)
        : undefined;
    const scopedNodes = baseNodes
      ? {
          ...baseNodes,
          ...(typeof baseNodes.get === 'function'
            ? {
                get: (at: unknown, opts?: Record<string, unknown>) =>
                  (
                    baseNodes.get as (
                      a: unknown,
                      o?: Record<string, unknown>
                    ) => unknown
                  )(
                    at,
                    opts?.root !== undefined
                      ? opts
                      : { ...opts, root: normalizedTarget }
                  ),
              }
            : {}),
        }
      : undefined;
    scoped = {
      ...baseEditor,
      read: {
        ...baseRead,
        ...(baseChildren
          ? {
              children: (r?: string) =>
                baseChildren.call(baseRead, r ?? normalizedTarget),
            }
          : {}),
        ...(baseNode
          ? {
              node: (at: Path, r?: string) =>
                baseNode.call(baseRead, at, r ?? normalizedTarget),
            }
          : {}),
        ...(baseKey
          ? {
              key: (target: unknown, r?: string) =>
                baseKey.call(baseRead, target, r ?? normalizedTarget),
            }
          : {}),
        ...(scopedNodes ? { nodes: scopedNodes } : {}),
        view: {
          ...baseView,
          root: () => normalizedTarget,
        },
      },
    } as unknown as Editor;
  }
  if (
    fallbackEditor &&
    fallbackEditor !== baseEditor &&
    typeof fallbackEditor.plugin === 'function' &&
    typeof scoped.plugin === 'function'
  ) {
    const scopedForPlugin = scoped;
    return {
      ...scopedForPlugin,
      plugin: (handle: any) => {
        const live = fallbackEditor.plugin(handle);
        return live?.installed ? live : scopedForPlugin.plugin(handle);
      },
    };
  }
  return scoped;
}

type StaticRenderMemo = { deps: readonly unknown[]; result: StaticReactNode };
const staticRenderMemos = new WeakMap<
  Editor,
  WeakMap<Descendant, StaticRenderMemo>
>();
function memoFor(editor: Editor) {
  let memo = staticRenderMemos.get(editor);
  if (!memo) staticRenderMemos.set(editor, (memo = new WeakMap()));
  return memo;
}

const prefixKeys = new WeakMap<
  Descendant,
  { previous: object | undefined; token: object }
>();
function prefixKey(node: Descendant, previous: object | undefined) {
  const prior = prefixKeys.get(node);
  if (prior && prior.previous === previous) return prior.token;
  const token = {};
  prefixKeys.set(node, { previous, token });
  return token;
}

function withDocumentRead<T>(source: Editor | undefined, read: () => T) {
  if (!source) return read();
  const descriptor = Object.getOwnPropertyDescriptor(source, 'read');
  if (!descriptor?.configurable) {
    throw new Error(
      'Cannot guard source reads while a document view was reading'
    );
  }
  Object.defineProperty(source, 'read', {
    configurable: true,
    get() {
      throw new Error(
        'Source editor accessed while a document view was reading'
      );
    },
  });
  try {
    return read();
  } finally {
    Object.defineProperty(source, 'read', descriptor);
  }
}

const staticSources = new WeakMap<Editor, Editor>();
const staticViews = new WeakMap<Editor, WeakMap<Descendant, Editor>>();

function staticView(
  owner: Editor | undefined,
  doc: DocumentValue,
  kit?: CompiledKit
): Editor {
  const first = doc.children[0];
  if (!owner || !first || kit !== owner.kit) {
    return createStaticReadEditor(doc, kit);
  }
  let views = staticViews.get(owner);
  if (!views) staticViews.set(owner, (views = new WeakMap()));
  const previous = views.get(first);
  if (previous) {
    const value = previous.read.value();
    if (
      value.records === doc.records &&
      value.meta === doc.meta &&
      value.roots === doc.roots &&
      value.children.length === doc.children.length &&
      value.children.every((node, i) => node === doc.children[i])
    ) {
      return previous;
    }
  }
  const view = createStaticReadEditor(doc, kit, 'main', owner);
  views.set(first, view);
  return view;
}

function createStaticNodeKeyResolver() {
  const keys = new WeakMap<object, NodeKey>();
  let next = 0;
  const allocate = () => {
    next += 1;
    return `static_${next}`;
  };
  return (node: unknown): NodeKey => {
    if (!node || typeof node !== 'object') return allocate();
    const cached = keys.get(node);
    if (cached) return cached;
    const key =
      'id' in node && typeof node.id === 'string' && node.id
        ? node.id
        : allocate();
    keys.set(node, key);
    return key;
  };
}

function createStaticReadEditor(
  doc: DocumentValue,
  kit?: CompiledKit,
  rootName = 'main',
  owner?: Editor
): Editor {
  const effectiveKit = kit ?? EMPTY_STATIC_KIT;
  const recordsMap = doc.records ?? {};
  const resolveRecordSetName = (setOrName: unknown): string => {
    if (typeof setOrName === 'string') return setOrName;
    if (
      setOrName &&
      typeof setOrName === 'object' &&
      typeof (setOrName as { readonly name?: unknown }).name === 'string'
    ) {
      return (setOrName as { readonly name: string }).name;
    }
    return '';
  };
  const readChildrenForRoot = (root?: string): readonly Descendant[] =>
    root !== undefined && root !== 'main'
      ? root.length > 0 &&
        isSafeObjectKey(root) &&
        doc.roots &&
        Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : []
      : doc.children;
  const readNodeAt = (at: Path, root?: string): Descendant | undefined => {
    let list = readChildrenForRoot(root);
    let cur: Descendant | undefined;
    for (let i = 0; i < at.length; i += 1) {
      cur = list[at[i]];
      if (!cur) return undefined;
      if (i < at.length - 1) {
        if (!isElementNode(cur)) return undefined;
        list = cur.children;
      }
    }
    return cur;
  };
  const pluginCache = new Map<string, Record<string, unknown>>();
  const nodeKey = createStaticNodeKeyResolver();
  const resolveStaticKey = (target: unknown, root?: string) =>
    nodeKey(Array.isArray(target) ? readNodeAt(target as Path, root) : target);
  const collectEntries = (
    nodes: readonly Descendant[],
    prefix: Path,
    out: Array<readonly [Descendant, Path]>
  ): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      const path = [...prefix, i];
      out.push([child, path] as const);
      if (isElementNode(child) && child.children.length > 0) {
        collectEntries(child.children, path, out);
      }
    }
  };
  const readEditorObj: Record<string, unknown> = {
    destroy: () => {},
    getPort: () => undefined,
    getSession: () => ({
      selection: null,
      storedMarks: null,
      valueRef: doc,
    }),
    key: (target: unknown) => resolveStaticKey(target),
    kit: effectiveKit,
    subscribe: () => () => {},
    subscribeCommit: () => () => {},
    plugin: (handle: any) => {
      const key =
        typeof handle === 'string'
          ? handle
          : typeof handle?.key === 'string'
            ? handle.key
            : '';
      if (key && pluginCache.has(key)) return pluginCache.get(key);
      const entry = key ? effectiveKit.pluginsByKey.get(key) : undefined;
      const rawInit = entry?.handle.spec.initialState;
      const initStateObj: Record<string, unknown> = {
        ...(typeof rawInit === 'function'
          ? rawInit()
          : rawInit && typeof rawInit === 'object'
            ? rawInit
            : {}),
        ...(entry?.options &&
        typeof (entry.options as { readonly initialState?: unknown })
          .initialState === 'object' &&
        (entry.options as { readonly initialState?: unknown }).initialState !==
          null
          ? (
              entry.options as {
                readonly initialState: Record<string, unknown>;
              }
            ).initialState
          : {}),
      };
      if (owner && entry) {
        Object.assign(initStateObj, owner.plugin(entry.handle).store.get());
      }
      const stateObj = {
        get: (field?: string) =>
          field === undefined ? initStateObj : initStateObj[field],
        set: (patch: Record<string, unknown>) =>
          Object.assign(initStateObj, patch),
        snapshot: () => initStateObj,
        subscribe: () => () => {},
      };
      const inst: Record<string, unknown> = {
        api: {},
        installed: Boolean(entry),
        options: entry?.options ?? {},
        read: {},
        schema: {
          type:
            entry?.handle.spec.node?.type ?? handle?.spec?.node?.type ?? key,
        },
        state: stateObj,
        store: stateObj,
      };
      if (entry) {
        const ctx = {
          editor: readEditorObj as unknown as Editor,
          options: entry.options,
          state: inst.state,
        };
        let apiObj: Record<string, unknown> = {};
        let readObj: Record<string, unknown> = {};
        if (typeof entry.handle.spec.api === 'function') {
          try {
            apiObj =
              (entry.handle.spec.api(ctx as any) as Record<string, unknown>) ??
              {};
          } catch {
            // Ignore api helpers that require live runtime capabilities
          }
        }
        if (typeof entry.handle.spec.read === 'function') {
          try {
            readObj = entry.handle.spec.read(ctx) ?? {};
          } catch {
            // Ignore read helpers that require live runtime capabilities
          }
        }
        inst.api = apiObj;
        inst.read = { ...apiObj, ...readObj };
      }
      if (key) pluginCache.set(key, inst);
      return inst;
    },
    read: {
      children: readChildrenForRoot,
      revision: () => 0,
      schema: effectiveKit.schema,
      view: { root: () => rootName },
      getField: (field: {
        key: string;
        initial: () => unknown;
        persist?: { decode?: (raw: unknown) => unknown };
      }) => {
        for (const name of ['shared-state', 'v4.registers']) {
          const bucket = recordsMap[name];
          if (!bucket || !Object.hasOwn(bucket, field.key)) continue;
          const record = bucket[field.key];
          if (!record || typeof record !== 'object' || !('value' in record)) {
            continue;
          }
          const { value } = record;
          const raw =
            value && typeof value === 'object' && 'value' in value
              ? value.value
              : value;
          return field.persist?.decode ? field.persist.decode(raw) : raw;
        }
        return field.initial();
      },
      key: (at: unknown, root?: string) => resolveStaticKey(at, root),
      meta: () => doc.meta ?? {},
      node: (at: Path, root?: string) => readNodeAt(at, root) ?? null,
      nodes: {
        above: (opts?: {
          readonly at?: unknown;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
          readonly type?: unknown;
        }) => {
          const at = Array.isArray(opts?.at) ? (opts.at as Path) : null;
          if (!at || at.length === 0) return undefined;
          const want =
            typeof opts?.type === 'string'
              ? opts.type
              : opts?.type && typeof opts.type === 'object'
                ? ((
                    opts.type as {
                      readonly key?: string;
                      readonly spec?: {
                        readonly node?: { readonly type?: string };
                      };
                    }
                  ).spec?.node?.type ??
                  (opts.type as { readonly key?: string }).key)
                : undefined;
          for (let len = at.length; len >= 1; len -= 1) {
            const candPath = at.slice(0, len);
            const cand = readNodeAt(candPath, opts?.root);
            if (!cand || !isElementNode(cand)) continue;
            if (want && cand.type !== want) continue;
            if (opts?.match && !opts.match(cand, candPath)) continue;
            return [cand, candPath] as const;
          }
          return undefined;
        },
        blocks: (opts?: { readonly root?: string }) => {
          const all: Array<readonly [Descendant, Path]> = [];
          collectEntries(readChildrenForRoot(opts?.root), [], all);
          return all.filter(([n]) => isElementNode(n));
        },
        entries: (opts?: { readonly root?: string }) => {
          const all: Array<readonly [Descendant, Path]> = [];
          collectEntries(readChildrenForRoot(opts?.root), [], all);
          return all;
        },
        get: (at: any, opts?: any) => {
          if (!Array.isArray(at)) return undefined;
          const cur = readNodeAt(at, opts?.root);
          if (!cur) return undefined;
          if (opts?.type && isElementNode(cur)) {
            const want =
              typeof opts.type === 'string'
                ? opts.type
                : (opts.type?.spec?.node?.type ?? opts.type?.key);
            if (want && cur.type !== want) return undefined;
          }
          return [cur, at] as const;
        },
      },
      readOnly: () => true,
      records: {
        all: (setOrName: unknown) => {
          const name = resolveRecordSetName(setOrName);
          if (!isSafeObjectKey(name) || !Object.hasOwn(recordsMap, name)) {
            return {};
          }
          return (recordsMap[name] ?? {}) as Record<string, unknown>;
        },
        get: (setOrName: unknown, id: string) => {
          const name = resolveRecordSetName(setOrName);
          if (
            !isSafeObjectKey(name) ||
            !isSafeObjectKey(id) ||
            !Object.hasOwn(recordsMap, name)
          ) {
            return undefined;
          }
          const bucket = recordsMap[name] as
            | Record<string, unknown>
            | undefined;
          return bucket && Object.hasOwn(bucket, id) ? bucket[id] : undefined;
        },
        has: (setOrName: unknown, id: string) => {
          const name = resolveRecordSetName(setOrName);
          if (
            !isSafeObjectKey(name) ||
            !isSafeObjectKey(id) ||
            !Object.hasOwn(recordsMap, name)
          ) {
            return false;
          }
          const bucket = recordsMap[name] as
            | Record<string, unknown>
            | undefined;
          return Boolean(bucket && Object.hasOwn(bucket, id));
        },
        list: (setOrName: unknown) => {
          const name = resolveRecordSetName(setOrName);
          if (!isSafeObjectKey(name) || !Object.hasOwn(recordsMap, name)) {
            return [];
          }
          const bucket = recordsMap[name] as
            | Record<string, unknown>
            | undefined;
          return bucket
            ? Object.entries(bucket).map(([id, value]) => ({ id, value }))
            : [];
        },
      },
      root: (root: string) =>
        root.length > 0 &&
        isSafeObjectKey(root) &&
        doc.roots &&
        Object.hasOwn(doc.roots, root)
          ? doc.roots[root]
          : [],
      selection: () => null,
      value: () => doc,
    },
    use: (handle: any) => (readEditorObj.plugin as (h: any) => any)(handle),
  };
  return readEditorObj as unknown as Editor;
}
function stripEditOnlyInjects(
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

/**
 * 100% DOM-free and React-free static HTML serializer sharing the single
 * sanitized HTML renderer in Layer 0 (`core/html.ts`).
 */
export function serializeToHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  let nodes: readonly Descendant[];
  let { kit, readOnly, resolveKey } = options;
  let editorRef: Editor | undefined = options.editor;
  if (Array.isArray(source)) {
    nodes = source;
    if (!editorRef) {
      editorRef = createStaticReadEditor({ children: source }, kit);
    }
  } else if ('read' in source && 'kit' in source) {
    const ed = source;
    editorRef = ed;
    nodes = ed.read.children(options.root);
    kit ??= ed.kit;
    readOnly ??= ed.read.readOnly();
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        ed.read.key(n, options.root) ?? (0 as unknown as NodeKey);
    }
  } else {
    const doc = source as DocumentValue;
    const normRoot =
      options.root === undefined || options.root === 'main'
        ? undefined
        : options.root;
    if (!editorRef) {
      editorRef = createStaticReadEditor(doc, kit);
    }
    nodes =
      normRoot !== undefined
        ? normRoot.length > 0 &&
          isSafeObjectKey(normRoot) &&
          doc.roots &&
          Object.hasOwn(doc.roots, normRoot)
          ? doc.roots[normRoot]
          : []
        : doc.children;
  }

  editorRef = scopeStaticEditorToRoot(editorRef, options.root);

  const componentRenderers = new Map<
    string,
    (props: Record<string, unknown>) => unknown
  >();
  if (options.presentation !== undefined) {
    const presentationComponents = collectPresentationComponents(
      options.presentation
    );
    for (const [elType, comp] of presentationComponents.entries()) {
      componentRenderers.set(elType, comp);
    }
  } else if (kit?.components && kit.components.size > 0) {
    for (const [elType, comp] of kit.components.entries()) {
      if (typeof comp === 'function') {
        componentRenderers.set(
          elType,
          comp as (props: Record<string, unknown>) => unknown
        );
      }
    }
  }
  const wrapChildrenSlots = kit?.slots.get('wrapNodeChildren');
  const hasWrapSlots = Boolean(
    wrapChildrenSlots && wrapChildrenSlots.length > 0
  );
  const inertRemoteMedia = options.inertRemoteMedia === true;
  const sanitizeCustomHtml = inertRemoteMedia
    ? (raw: string) => sanitizeHtmlFragment(raw, { inertRemoteMedia: true })
    : sanitizeHtmlFragment;
  const staticDecorateTextLeaf = createStaticDecorateTextLeaf(editorRef, kit);
  const staticDomSpec: HtmlRenderSpec | undefined = staticDecorateTextLeaf
    ? { decorateTextLeaf: staticDecorateTextLeaf }
    : undefined;

  const staticKit = stripEditOnlyInjects(kit);
  const markRenderConfigs = collectStaticMarkRenderConfigs(staticKit);
  if (
    componentRenderers.size === 0 &&
    !hasWrapSlots &&
    markRenderConfigs.size === 0
  ) {
    let html = '';
    for (let i = 0; i < nodes.length; i += 1) {
      html += renderNodeToHtml(
        nodes[i],
        [i],
        {
          ...(staticDomSpec ? { domSpec: staticDomSpec } : {}),
          editor: editorRef,
          externalTextFallback: options.externalTextFallback,
          includeEditorAttrs: options.includeEditorAttrs === true,
          inertRemoteMedia,
          kit: staticKit,
          readOnly,
          renderWidgetStatic: options.renderWidgetStatic,
          resolveKey,
          sanitizeCustomHtml,
          widgetTypes: options.widgetTypes,
        },
        false,
        false
      );
    }
    return html;
  }

  const kitWithoutWrapSlots: CompiledKit | undefined = staticKit
    ? (() => {
        if (!staticKit.slots.has('wrapNodeChildren')) return staticKit;
        const filteredSlots = new Map(staticKit.slots);
        filteredSlots.delete('wrapNodeChildren');
        return { ...staticKit, slots: filteredSlots };
      })()
    : undefined;

  const applyWrapNodeChildren = (
    el: ElementNode,
    path: Path,
    childrenHtml: string
  ): string => {
    if (!wrapChildrenSlots || wrapChildrenSlots.length === 0 || !editorRef) {
      return childrenHtml;
    }
    let wrapped = childrenHtml;
    for (const slotEntry of wrapChildrenSlots) {
      const wrapperFn = slotEntry.component;
      if (typeof wrapperFn !== 'function') continue;
      try {
        const wrapperProps = {
          attributes: {},
          children: STATIC_RAW_CHILDREN_MARKER,
          editor: editorRef,
          element: el,
          path,
        };
        const innerFn = (wrapperFn as (p: Record<string, unknown>) => unknown)(
          wrapperProps
        );
        if (typeof innerFn === 'function') {
          const rendered = (innerFn as (p: Record<string, unknown>) => unknown)(
            wrapperProps
          );
          const htmlOut = renderStaticReactNodeToHtml(rendered);
          if (htmlOut.length > 0) {
            wrapped = htmlOut.replace(
              STATIC_RAW_CHILDREN_MARKER,
              () => wrapped
            );
          }
        }
      } catch (error) {
        if (!isReactHookContextError(error)) throw error;
        // Ignore wrappers that depend on live React hooks
      }
    }
    return wrapped;
  };

  const renderStaticNode = (
    node: Descendant,
    path: Path,
    insideInline: boolean,
    _isSoleChild: boolean,
    _forceLeafSpan: boolean
  ): string => {
    if (isTextNode(node)) {
      const leafEl = renderStaticTextLeafElement(
        node,
        path,
        options.root ?? 'main',
        path.join('.'),
        staticDecorateTextLeaf,
        componentRenderers,
        kit,
        editorRef,
        false,
        options.includeEditorAttrs === true
      );
      return renderStaticReactNodeToHtml(leafEl);
    }
    const el = node;
    const externalFallback = options.externalTextFallback?.(el);
    if (externalFallback !== undefined) {
      return `<pre data-external-text="true">${escapeHtmlText(externalFallback)}</pre>`;
    }

    const schema = kit?.schema;
    const kitElementFn = kit?.domElementSpecs.get(el.type);
    const baseSpec = kitElementFn
      ? kitElementFn(el, path)
      : defaultElementSpec(el, {
          includeEditorAttrs: options.includeEditorAttrs === true,
          insideInline,
          schema,
        });
    const spec =
      kitWithoutWrapSlots && kitWithoutWrapSlots.injects.length > 0
        ? applyKitInjectsToSpec(
            baseSpec,
            el,
            path,
            kitWithoutWrapSlots,
            editorRef
          )
        : baseSpec;

    const fallbackTag =
      insideInline || schema?.isInline(el.type) ? 'span' : 'div';
    const tag = sanitizeTag(spec.tag, fallbackTag);
    const childInsideInline = insideInline || INLINE_CONTENT_TAGS.has(tag);

    let rawChildrenHtml = '';
    const kids = el.children;
    const soleChild = kids.length === 1;
    for (let i = 0; i < kids.length; i += 1) {
      rawChildrenHtml += renderStaticNode(
        kids[i],
        [...path, i],
        childInsideInline,
        soleChild,
        i > 0 && isTextNode(kids[i - 1])
      );
    }
    const childrenHtml = applyWrapNodeChildren(el, path, rawChildrenHtml);

    const comp = componentRenderers.get(el.type);
    if (comp) {
      try {
        const renderStaticChildRange = (range?: {
          readonly from?: number;
          readonly to?: number;
        }) => {
          if (!range || (range.from === undefined && range.to === undefined)) {
            return STATIC_RAW_CHILDREN_MARKER;
          }
          const elChildren = Array.isArray(el.children)
            ? (el.children as readonly Descendant[])
            : [];
          const from = Math.max(0, range.from ?? 0);
          const to = Math.min(
            elChildren.length - 1,
            range.to ?? elChildren.length - 1
          );
          if (to < from) return null;
          let sliceHtml = '';
          for (let i = from; i <= to; i += 1) {
            sliceHtml += renderStaticNode(
              elChildren[i],
              [...path, i],
              childInsideInline,
              from === to,
              i > from && isTextNode(elChildren[i - 1])
            );
          }
          return createStaticElement('div', {
            dangerouslySetInnerHTML: { __html: sliceHtml },
            style: { display: 'contents' },
          });
        };
        const slots = {
          children: renderStaticChildRange,
          contentBoundary: (opts?: {
            readonly children?: unknown;
            readonly mounted?: boolean;
            readonly renderPlaceholder?: () => unknown;
            readonly scope?: {
              readonly from?: number;
              readonly to?: number;
              readonly type?: 'children' | 'self';
            };
          }) => {
            if (opts?.mounted === false) {
              return typeof opts.renderPlaceholder === 'function'
                ? opts.renderPlaceholder()
                : null;
            }
            if (opts?.children !== undefined) return opts.children;
            if (opts?.scope?.type === 'children') {
              return renderStaticChildRange({
                from: opts.scope.from,
                to: opts.scope.to,
              });
            }
            return STATIC_RAW_CHILDREN_MARKER;
          },
          contentRoot: (slotName: string) => {
            if (typeof slotName !== 'string' || slotName.length === 0) {
              return null;
            }
            const elRec = el as Record<string, unknown>;
            const childRoots =
              elRec.childRoots && typeof elRec.childRoots === 'object'
                ? (elRec.childRoots as Record<string, unknown>)
                : undefined;
            const contentRoots =
              elRec.contentRoots && typeof elRec.contentRoots === 'object'
                ? (elRec.contentRoots as Record<string, unknown>)
                : undefined;
            const rootKey =
              (childRoots &&
              Object.hasOwn(childRoots, slotName) &&
              typeof childRoots[slotName] === 'string'
                ? childRoots[slotName]
                : undefined) ??
              (contentRoots &&
              Object.hasOwn(contentRoots, slotName) &&
              typeof contentRoots[slotName] === 'string'
                ? contentRoots[slotName]
                : undefined) ??
              slotName;
            if (!rootKey || rootKey === options.root) return null;
            const rootNodes =
              editorRef?.read?.children?.(rootKey) ??
              (
                editorRef?.read as
                  | { readonly root?: (r: string) => readonly Descendant[] }
                  | undefined
              )?.root?.(rootKey) ??
              [];
            if (!Array.isArray(rootNodes) || rootNodes.length === 0) {
              return null;
            }
            const childRootHtml = serializeToHtml(source, {
              ...options,
              editor: editorRef,
              kit,
              root: rootKey,
            });
            return createStaticElement('div', {
              dangerouslySetInnerHTML: { __html: childRootHtml },
              'data-editor-content-root': rootKey,
            });
          },
        };
        const injectedAttrs: Record<string, unknown> = {
          ...spec.attrs,
          ...(spec.className ? { className: spec.className } : {}),
          ...(spec.style ? { style: spec.style } : {}),
        };
        const rendered = comp({
          attributes: injectedAttrs,
          children: STATIC_RAW_CHILDREN_MARKER,
          editor: editorRef,
          element: el,
          path,
          slots,
        });
        const htmlOut = renderStaticReactNodeToHtml(rendered);
        if (htmlOut.length > 0) {
          return htmlOut.replace(
            STATIC_RAW_CHILDREN_MARKER,
            () => childrenHtml
          );
        }
      } catch (error) {
        if (!isReactHookContextError(error)) throw error;
        const onHookError = (
          options as { readonly _onReactHookError?: () => void }
        )._onReactHookError;
        onHookError?.();
        // Fall through to default static renderer if component relies on React hooks
      }
    }

    const customStatic = kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      if (typeof rendered === 'string') {
        return sanitizeCustomHtml(rendered);
      }
    }

    let fallbackChildrenHtml = childrenHtml;
    const elRec = el as Record<string, unknown>;
    const rawChildRoots =
      (elRec.childRoots && typeof elRec.childRoots === 'object'
        ? (elRec.childRoots as Record<string, unknown>)
        : undefined) ??
      (elRec.contentRoots && typeof elRec.contentRoots === 'object'
        ? (elRec.contentRoots as Record<string, unknown>)
        : undefined);
    if (rawChildRoots) {
      for (const rootKey of Object.values(rawChildRoots)) {
        if (
          typeof rootKey !== 'string' ||
          rootKey.length === 0 ||
          rootKey === options.root
        ) {
          continue;
        }
        const rootNodes =
          editorRef?.read?.children?.(rootKey) ??
          (
            editorRef?.read as
              | { readonly root?: (r: string) => readonly Descendant[] }
              | undefined
          )?.root?.(rootKey) ??
          [];
        if (Array.isArray(rootNodes) && rootNodes.length > 0) {
          const childRootHtml = serializeToHtml(source, {
            ...options,
            editor: editorRef,
            kit,
            root: rootKey,
          });
          fallbackChildrenHtml += `<div data-editor-content-root="${escapeHtmlAttr(rootKey)}">${childRootHtml}</div>`;
        }
      }
    }

    const attrOpts = inertRemoteMedia
      ? ({ inertRemoteMedia: true } as const)
      : undefined;
    const attrs = serializeAttrs(
      spec.attrs,
      spec.className,
      spec.style,
      undefined,
      attrOpts
    );
    if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
    return `<${tag}${attrs}>${fallbackChildrenHtml}</${tag}>`;
  };

  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += renderStaticNode(nodes[i], [i], false, false, false);
  }
  return html;
}

/** Warning or error diagnostic emitted during static HTML rendering. */
export interface StaticHtmlDiagnostic {
  readonly code: string;
  readonly plugin?: string;
  readonly impact?: 'lossless' | 'lossy' | (string & {});
  readonly message: string;
  readonly severity: 'error' | 'warning';
}

/** Options for rendering a document or editor into static HTML with projections. */
interface StaticRenderOptions extends SerializeStaticOptions {
  readonly includeInk?: boolean;
  readonly pretty?: boolean;
  readonly props?: Readonly<Record<string, unknown>> & {
    readonly document?: never;
    readonly editor?: never;
    readonly fragment?: never;
    readonly presentation?: never;
    readonly inertRemoteMedia?: never;
  };
  readonly projectDocument?: (
    doc: DocumentValue,
    projection: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projection?: 'accepted' | 'proposed' | (string & {});
  readonly [key: string]: unknown;
}

/** Live editors supply their own plugins and schema. */
export interface RenderStaticHtmlOptions extends StaticRenderOptions {
  readonly document?: DocumentValue | readonly Descendant[];
  readonly plugins?: never;
  readonly schema?: never;
}

/** Detached renders take the document as their first argument. */
export interface RenderStaticHtmlDocumentOptions extends StaticRenderOptions {
  readonly document?: never;
  readonly plugins?: readonly unknown[];
  readonly schema?: SchemaIdentityConfig;
  readonly title?: string;
}

/** Rendered static HTML string paired with any rendering diagnostics. */
export interface StaticHtmlResult {
  readonly data: string;
  readonly diagnostics: readonly StaticHtmlDiagnostic[];
}

interface StaticSuggestionRecord {
  readonly kind?: 'delete' | 'insert';
  readonly offset?: number;
  readonly path?: Path;
  readonly root?: string;
  readonly text?: string;
}

function hasInlinePendingAuthoredNodes(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    if (rec.suggestion === true || rec.authored !== undefined) return true;
    if (isTextNode(node)) {
      for (const k of Object.keys(rec)) {
        if (k.startsWith('suggestion_') && rec[k] !== undefined) return true;
      }
    } else if (
      isElementNode(node) &&
      hasInlinePendingAuthoredNodes(node.children)
    ) {
      return true;
    }
  }
  return false;
}

function hasPendingAuthoredSuggestions(doc: DocumentValue): boolean {
  const sugCol = doc.records?.suggestions;
  if (sugCol && typeof sugCol === 'object' && Object.keys(sugCol).length > 0) {
    return true;
  }
  const authoredCol = doc.records?.['authored-changes'];
  if (
    authoredCol &&
    typeof authoredCol === 'object' &&
    Object.keys(authoredCol).length > 0
  ) {
    return true;
  }
  if (hasInlinePendingAuthoredNodes(doc.children)) return true;
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (
        Array.isArray(rootNodes) &&
        hasInlinePendingAuthoredNodes(rootNodes)
      ) {
        return true;
      }
    }
  }
  return false;
}

interface InlineAuthoredEntryLike {
  readonly author?: unknown;
  readonly authorId?: unknown;
  readonly before?: unknown;
  readonly key?: unknown;
  readonly kind?: unknown;
  readonly prev?: unknown;
  readonly type?: unknown;
  readonly userId?: unknown;
}

function readInlineAuthoredEntries(
  rec: Record<string, unknown>
): InlineAuthoredEntryLike[] {
  const entries: InlineAuthoredEntryLike[] = [];
  const rawAuthored = rec.authored;
  if (Array.isArray(rawAuthored)) {
    for (const item of rawAuthored) {
      if (item && typeof item === 'object') {
        entries.push(item as InlineAuthoredEntryLike);
      }
    }
  } else if (rawAuthored && typeof rawAuthored === 'object') {
    entries.push(rawAuthored);
  }
  for (const k of Object.keys(rec)) {
    if (k.startsWith('suggestion_') && rec[k] && typeof rec[k] === 'object') {
      entries.push(rec[k]);
    }
  }
  return entries;
}

function applyAcceptedAuthoredReverts(
  target: Record<string, unknown>,
  revertEntries: readonly InlineAuthoredEntryLike[]
): void {
  for (let i = revertEntries.length - 1; i >= 0; i -= 1) {
    const entry = revertEntries[i];
    const prevObj =
      entry.prev && typeof entry.prev === 'object' && !Array.isArray(entry.prev)
        ? (entry.prev as Record<string, unknown>)
        : null;
    if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
      if (entry.key === 'children' || entry.key === 'text') continue;
      const prevVal = Object.hasOwn(entry, 'before')
        ? entry.before
        : prevObj && Object.hasOwn(prevObj, entry.key)
          ? prevObj[entry.key]
          : undefined;
      if (prevVal === undefined) {
        delete target[entry.key];
      } else {
        target[entry.key] = cloneValue(prevVal);
      }
    } else if (prevObj) {
      for (const k of Object.keys(prevObj)) {
        if (
          !isSafeObjectKey(k) ||
          !Object.hasOwn(prevObj, k) ||
          k === 'children' ||
          k === 'text'
        ) {
          continue;
        }
        const prevVal = prevObj[k];
        if (prevVal === undefined) {
          delete target[k];
        } else {
          target[k] = cloneValue(prevVal);
        }
      }
    }
  }
}

function stripInlineAuthoredMarks(
  nodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    const entries = readInlineAuthoredEntries(rec);
    const kindOf = (entry: InlineAuthoredEntryLike): unknown =>
      entry.kind ?? entry.type;
    const hasInsert = entries.some((entry) => kindOf(entry) === 'insert');
    const hasDelete = entries.some((entry) => {
      const kind = kindOf(entry);
      return kind === 'delete' || kind === 'remove';
    });
    const hasWrap = entries.some((entry) => kindOf(entry) === 'wrap');
    const hasUnwrap = entries.some((entry) => kindOf(entry) === 'unwrap');

    if (
      (projection === 'accepted' && hasInsert) ||
      (projection === 'proposed' && hasDelete)
    ) {
      continue;
    }

    const revertEntries =
      projection === 'accepted'
        ? entries.filter((entry) => {
            const kind = kindOf(entry);
            return kind === 'format' || kind === 'update';
          })
        : [];

    if (isTextNode(node)) {
      const nextLeaf: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (
          k === 'authored' ||
          k === 'suggestion' ||
          k === 'suggestionId' ||
          k.startsWith('suggestion_')
        ) {
          continue;
        }
        nextLeaf[k] = v;
      }
      if (revertEntries.length > 0) {
        applyAcceptedAuthoredReverts(nextLeaf, revertEntries);
      }
      out.push(nextLeaf as unknown as TextNode);
    } else if (isElementNode(node)) {
      const hadInlineChild = node.children.some((c) => isTextNode(c));
      const nextChildren = stripInlineAuthoredMarks(node.children, projection);
      if (
        (projection === 'accepted' && hasWrap) ||
        (projection === 'proposed' && hasUnwrap)
      ) {
        out.push(...nextChildren);
        continue;
      }
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (!hadInlineChild) {
          continue;
        }
        nextChildren.push({ text: '' });
      }
      const nextEl: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (
          k === 'authored' ||
          k === 'suggestion' ||
          k === 'suggestionId' ||
          k.startsWith('suggestion_')
        ) {
          continue;
        }
        nextEl[k] = v;
      }
      if (revertEntries.length > 0) {
        applyAcceptedAuthoredReverts(nextEl, revertEntries);
      }
      nextEl.children = nextChildren.length > 0 ? nextChildren : [{ text: '' }];
      out.push(nextEl as unknown as ElementNode);
    }
  }
  return out;
}

function applyRecordSuggestionsToDoc(
  doc: DocumentValue,
  projection: 'accepted' | 'proposed'
): DocumentValue {
  const next = cloneValue(doc) as {
    children: Descendant[];
    meta?: DocumentValue['meta'];
    records?: Record<string, Record<string, Readonly<Record<string, unknown>>>>;
    roots?: Record<string, Descendant[]>;
  };

  if (projection === 'proposed') {
    const sugCol = next.records?.suggestions;
    if (sugCol && typeof sugCol === 'object') {
      const grouped = new Map<string, StaticSuggestionRecord[]>();
      for (const raw of Object.values(sugCol)) {
        if (!raw || typeof raw !== 'object') continue;
        const sug = raw as StaticSuggestionRecord;
        if (!Array.isArray(sug.path) || typeof sug.offset !== 'number') {
          continue;
        }
        const rootKey = sug.root ?? 'main';
        const bucketKey = `${rootKey}:${sug.path.join(',')}`;
        const list = grouped.get(bucketKey) ?? [];
        list.push(sug);
        grouped.set(bucketKey, list);
      }
      for (const list of grouped.values()) {
        const sorted = list
          .slice()
          .sort((a, b) => (b.offset ?? 0) - (a.offset ?? 0));
        for (const sug of sorted) {
          const targetRoot = sug.root;
          const rootNodes =
            targetRoot && targetRoot !== 'main'
              ? next.roots && Object.hasOwn(next.roots, targetRoot)
                ? next.roots[targetRoot]
                : undefined
              : next.children;
          if (!rootNodes || !sug.path || sug.path.length === 0) continue;
          let cur: Descendant | undefined = rootNodes[sug.path[0]];
          for (let i = 1; i < sug.path.length; i += 1) {
            if (!cur || !isElementNode(cur)) {
              cur = undefined;
              break;
            }
            cur = cur.children[sug.path[i]];
          }
          if (!cur || !isTextNode(cur)) continue;
          const offset = Math.max(
            0,
            Math.min(sug.offset ?? 0, cur.text.length)
          );
          const txt = typeof sug.text === 'string' ? sug.text : '';
          if (sug.kind === 'insert') {
            (cur as { text: string }).text =
              cur.text.slice(0, offset) + txt + cur.text.slice(offset);
          } else if (sug.kind === 'delete') {
            (cur as { text: string }).text =
              cur.text.slice(0, offset) + cur.text.slice(offset + txt.length);
          }
        }
      }
    }
  }

  next.children = stripInlineAuthoredMarks(next.children, projection);
  if (next.roots) {
    for (const [k, v] of Object.entries(next.roots)) {
      if (Array.isArray(v)) {
        next.roots[k] = stripInlineAuthoredMarks(v, projection);
      }
    }
  }
  if (next.records) {
    delete next.records.suggestions;
    delete next.records['authored-changes'];
  }
  return next;
}

const REACT_FRAGMENT_TYPE = Symbol.for('react.fragment');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const REACT_MEMO_TYPE = Symbol.for('react.memo');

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

function renderStaticNodeToHtml(node: unknown, depth = 0): string {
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

function renderStaticHtmlSync(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): StaticHtmlResult | Promise<StaticHtmlResult> {
  if (
    options !== undefined &&
    (!options || typeof options !== 'object' || Array.isArray(options))
  ) {
    throw new TypeError('options must be an object');
  }
  if (options?.props !== undefined) {
    if (
      !options.props ||
      typeof options.props !== 'object' ||
      Array.isArray(options.props)
    ) {
      throw new TypeError('props must be an object');
    }
    for (const key of [
      'document',
      'editor',
      'fragment',
      'presentation',
      'inertRemoteMedia',
    ]) {
      if (options.props[key] !== undefined) {
        throw new TypeError(`Cannot pass "${key}" through props`);
      }
    }
  }
  if (
    options?.presentation !== undefined &&
    !Array.isArray(options.presentation)
  ) {
    throw new TypeError('presentation must be a plugin array');
  }
  if (!source || typeof source !== 'object') {
    throw new EditorSchemaValidationError('Expected a document');
  }
  const live = 'kit' in source && 'read' in source;
  if (
    live &&
    (options?.plugins !== undefined || options?.schema !== undefined)
  ) {
    throw new TypeError('plugins and schema require a detached document');
  }
  if (!live && options?.document !== undefined) {
    throw new TypeError('document requires a live editor');
  }
  if (options?.document === null) {
    throw new EditorSchemaValidationError('Expected a document');
  }
  const overrideDoc = options?.document;
  let effectiveSource: Editor | DocumentValue | readonly Descendant[] =
    overrideDoc ?? source;
  const effectiveKit =
    options?.kit ??
    (!Array.isArray(source) && 'kit' in source ? source.kit : undefined) ??
    (Array.isArray(options?.plugins)
      ? compileStaticKit(
          options.plugins as readonly AnyPlugin[],
          options.schema
        )
      : undefined);

  const resolvedDoc: DocumentValue = Array.isArray(effectiveSource)
    ? { children: effectiveSource }
    : 'read' in effectiveSource &&
        typeof effectiveSource.read?.value === 'function'
      ? effectiveSource.read.value()
      : (effectiveSource as DocumentValue);

  if (effectiveKit && !live) validateStaticDocument(effectiveKit, resolvedDoc);
  const hasPending = hasPendingAuthoredSuggestions(resolvedDoc);
  const proj: 'accepted' | 'proposed' | undefined =
    options?.projection === 'accepted'
      ? 'accepted'
      : options?.projection === 'proposed'
        ? 'proposed'
        : undefined;
  if (hasPending && !proj) {
    throw new TypeError(
      'renderStaticHtml requires an explicit projection ("accepted" or "proposed") when the document has pending authored suggestions.'
    );
  }
  if (proj) {
    effectiveSource =
      typeof options?.projectDocument === 'function'
        ? options.projectDocument(resolvedDoc, proj)
        : applyRecordSuggestionsToDoc(resolvedDoc, proj);
  }

  const sourceEditor =
    !Array.isArray(source) && 'read' in source && 'kit' in source
      ? source
      : undefined;

  const pendingMediaMap =
    options?.projection === 'proposed'
      ? collectStaticPendingMedia(sourceEditor, resolvedDoc, effectiveKit)
      : null;

  const diagnostics: StaticHtmlDiagnostic[] = [];
  if (hasPending && proj) {
    diagnostics.push({
      code: 'authored-lossy-projection',
      severity: 'warning',
      impact: 'lossy',
      message: 'Export projects authored changes into plain content.',
    });
  }
  const peers = compilePresentationKit(options?.presentation);
  if (options?.presentation && effectiveKit) {
    const used = new Set<string>();
    const scan = (items: readonly Descendant[]) => {
      for (const node of items) {
        if (isElementNode(node)) {
          used.add(node.type);
          scan(node.children);
        } else {
          for (const key of Object.keys(node)) {
            if (key !== 'text') used.add(key);
          }
        }
      }
    };
    scan(resolvedDoc.children);
    for (const children of Object.values(resolvedDoc.roots ?? {})) {
      scan(children);
    }
    for (const entry of effectiveKit.pluginsOrdered) {
      const peer = peers?.pluginsByKey.get(entry.key);
      const missingComponent =
        !editOnly(entry, 'component') &&
        (used.has(entry.key) ||
          used.has(entry.handle.spec.node?.type ?? entry.key)) &&
        (entry.options.component ?? entry.handle.spec.component) &&
        !peers?.components.has(entry.key);
      const missingSlot =
        !editOnly(entry, 'slots') &&
        ['afterNodeChildren', 'wrapNodeChildren'].some(
          (name) =>
            effectiveKit.slots
              .get(name)
              ?.some((slot) => slot.pluginKey === entry.key) &&
            !peers?.slots
              .get(name)
              ?.some(
                (slot) =>
                  slot.pluginKey === peer?.key &&
                  typeof slot.component === 'function'
              )
        );
      if (missingComponent || missingSlot) {
        diagnostics.push({
          code: 'missing-static-presentation',
          plugin: entry.key,
          severity: 'warning',
          message: `Missing static presentation for ${entry.key}`,
        });
      }
    }
  }
  const rich =
    effectiveKit?.pluginsOrdered.some(
      (entry) => entry.key === 'paragraphBorder'
    ) ||
    options?.presentation !== undefined ||
    options?.props !== undefined ||
    effectiveKit?.pluginsOrdered.some(
      (entry) =>
        getPluginExtendFns(entry.handle).length > 0 ||
        Boolean(
          entry.options.component ??
          entry.handle.spec.component ??
          entry.handle.spec.decorate ??
          entry.handle.spec.render ??
          entry.options.render ??
          entry.handle.spec.slots ??
          entry.options.slots
        )
    ) ||
    effectiveKit?.slots.has('afterNodeChildren');
  const component =
    options?.component ??
    (rich &&
    !options?.renderWidgetStatic &&
    (!effectiveKit?.renderStaticByType.size ||
      (peers &&
        [...effectiveKit.renderStaticByType.keys()].every((type) =>
          peers.components.has(type)
        )))
      ? EditorStatic
      : undefined);
  if (
    typeof component === 'function' ||
    (component && typeof component === 'object')
  ) {
    const canReuseSourceEditor =
      Boolean(sourceEditor) && effectiveSource === source;
    let detachedEditor: Editor | undefined;
    let staticEditor: Editor;
    if (canReuseSourceEditor && sourceEditor) {
      staticEditor = sourceEditor;
    } else {
      const initialValue = Array.isArray(effectiveSource)
        ? effectiveSource
        : 'read' in effectiveSource &&
            typeof effectiveSource.read?.value === 'function'
          ? effectiveSource.read.value()
          : (effectiveSource as DocumentValue);
      const docValue: DocumentValue = Array.isArray(initialValue)
        ? { children: initialValue }
        : initialValue;
      const staticKit =
        effectiveKit ??
        (options?.schema
          ? compileStaticKit([], options.schema)
          : EMPTY_STATIC_KIT);
      detachedEditor = createStaticReadEditor(docValue, staticKit);
      staticEditor = detachedEditor;
      if (sourceEditor && overrideDoc) {
        staticSources.set(staticEditor, sourceEditor);
      }
    }
    if (pendingMediaMap) {
      staticPendingMediaByEditor.set(staticEditor, pendingMediaMap);
    }
    let cleanupDeferred = false;
    const cleanupStaticEditor = () => {
      if (pendingMediaMap) {
        staticPendingMediaByEditor.delete(staticEditor);
      }
      if (detachedEditor) staticSources.delete(detachedEditor);
      detachedEditor?.destroy?.();
    };
    const extraProps =
      options?.props && typeof options.props === 'object'
        ? (options.props as Record<string, unknown>)
        : {};
    const rootElement = createStaticElement(component as (props: any) => any, {
      ...extraProps,
      root: options?.root,
      includeEditorAttrs: options?.includeEditorAttrs ?? false,
      inertRemoteMedia: options?.inertRemoteMedia,
      externalTextFallback: options?.externalTextFallback,
      ...(options?.presentation !== undefined
        ? { presentation: options.presentation }
        : {}),
      ...(effectiveKit && !detachedEditor && !canReuseSourceEditor
        ? { kit: effectiveKit }
        : {}),
      editor: staticEditor,
    });
    try {
      const data = withDocumentRead(
        overrideDoc ? sourceEditor : undefined,
        () => renderStaticNodeToHtml(rootElement)
      );
      return { data, diagnostics };
    } catch (error) {
      if (!isReactHookContextError(error)) throw error;
      const reactMarkupRenderer = getStaticReactMarkupRenderer();
      if (reactMarkupRenderer) {
        cleanupDeferred = true;
        return Promise.resolve(reactMarkupRenderer(rootElement))
          .then((data) => ({
            data: sanitizeHtmlFragment(data, {
              inertRemoteMedia: options?.inertRemoteMedia,
            }),
            diagnostics,
          }))
          .finally(cleanupStaticEditor);
      }
      // Fall back to pure serializeToHtml if component requires live React hooks.
    } finally {
      if (!cleanupDeferred) cleanupStaticEditor();
    }
  }

  let hitReactHookError = false;
  const serialization = {
    ...options,
    ...(sourceEditor ? { editor: sourceEditor } : {}),
    ...(effectiveKit ? { kit: effectiveKit } : {}),
    includeEditorAttrs: options?.includeEditorAttrs ?? Boolean(rich),
    resolveKey: options?.resolveKey ?? createStaticNodeKeyResolver(),
    _onReactHookError: () => {
      hitReactHookError = true;
    },
  };
  const serializedInner = serializeToHtml(effectiveSource, serialization);
  if (hitReactHookError) {
    const reactMarkupRenderer = getStaticReactMarkupRenderer();
    if (reactMarkupRenderer) {
      const rootElement = createStaticElement(EditorStatic, {
        ...(options?.externalTextFallback
          ? { externalTextFallback: options.externalTextFallback }
          : {}),
        includeEditorAttrs: options?.includeEditorAttrs ?? false,
        ...(options?.inertRemoteMedia !== undefined
          ? { inertRemoteMedia: options.inertRemoteMedia }
          : {}),
        ...(effectiveKit ? { kit: effectiveKit } : {}),
        ...(options?.presentation !== undefined
          ? { presentation: options.presentation }
          : {}),
        ...(options?.root !== undefined ? { root: options.root } : {}),
        ...(sourceEditor && effectiveSource === source
          ? { editor: sourceEditor }
          : { value: effectiveSource }),
      });
      return Promise.resolve(reactMarkupRenderer(rootElement)).then((data) => ({
        data: sanitizeHtmlFragment(data, {
          inertRemoteMedia: options?.inertRemoteMedia,
        }),
        diagnostics,
      }));
    }
  }
  return {
    data: `<div data-editor="true" data-editor-node="value">${serializedInner}</div>`,
    diagnostics,
  };
}

/** Asynchronously renders an editor, document, or node list into static HTML. */
export function renderStaticHtml(
  source: Editor,
  options?: RenderStaticHtmlOptions
): Promise<StaticHtmlResult>;
export function renderStaticHtml(
  source: DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlDocumentOptions
): Promise<StaticHtmlResult>;
export function renderStaticHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions | RenderStaticHtmlDocumentOptions
): Promise<StaticHtmlResult> {
  try {
    const rendered = Promise.resolve(renderStaticHtmlSync(source, options));
    if (
      !options?.includeInk ||
      !('kit' in source) ||
      options.document ||
      options.projection ||
      options.root
    ) {
      return rendered;
    }
    const plugin = source.kit.pluginsByKey.get('ink');
    if (!plugin) return rendered;
    const ink = source.plugin(plugin.handle).read;
    if (typeof ink.overlayStaticHtml !== 'function') return rendered;
    return rendered.then((result) => ({
      ...result,
      data: ink.overlayStaticHtml(result.data),
    }));
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error))
    );
  }
}

// Pure React 19 element descriptor constructed with zero runtime or type React imports
// so Layer 2 `vnext/static` stays strictly React-free and DOM-free in neutral bundles.
const REACT_ELEMENT_TYPE = Symbol.for('react.transitional.element');

/** Inline style record accepted by static React element primitives. */
export type StaticStyleProperties =
  | Readonly<Record<string, string | number | undefined>>
  | object;

/** Minimal React-compatible element object produced by static renderers. */
export interface StaticReactElement<
  TProps = Record<string, unknown>,
  TType extends string = string,
> {
  readonly key: string | null;
  readonly props: TProps;
  readonly type: TType;
}

/** Renderable node type accepted as children in static React trees. */
export type StaticReactNode =
  | bigint
  | boolean
  | Iterable<StaticReactNode>
  | number
  | StaticReactElement<any, any>
  | string
  | null
  | undefined;

type StaticReactChildInput =
  | Iterable<StaticReactChildInput>
  | PromiseLike<any>
  | StaticReactNode;

function createStaticElement(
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

type UnwrapTextType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends TextNode
    ? TextNode extends N
      ? any
      : N
    : any
  : T extends TextNode
    ? TextNode extends T
      ? any
      : T
    : any;

/** Props passed to static element components rendered by `EditorStatic`. */
export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: string;
  readonly attributes: any;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly plugin?: TPlugin;
  readonly slots: any;
  readonly style?: StaticStyleProperties;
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

/** Props passed to static text leaf components rendered by `EditorStatic`. */
export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: UnwrapTextType<TText>;
  readonly plugin?: TPlugin;
  readonly style?: StaticStyleProperties;
  readonly text?: UnwrapTextType<TText>;
  readonly [key: string]: unknown;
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

/** Props passed to custom static leaf render callbacks. */
export interface StaticRenderLeafProps<
  TText extends TextNode = TextNode,
  TLeaf extends TextNode = TText,
> {
  readonly attributes: Readonly<{
    className?: string;
    'data-editor-leaf'?: true;
    style?: StaticStyleProperties;
    [key: string]: unknown;
  }>;
  readonly children?: StaticReactNode;
  readonly leaf: TLeaf;
  readonly leafPosition?: Readonly<{
    end: number;
    isFirst?: boolean;
    isLast?: boolean;
    start: number;
  }>;
  readonly path?: Path;
  readonly text: TText;
}

/** Props passed to custom static node wrapper callbacks around rendered elements. */
export interface RenderStaticNodeWrapperProps<TElement = ElementNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly [key: string]: unknown;
}

/** Factory returning an optional wrapper component for a statically rendered element. */
export type RenderStaticNodeWrapper<TElement = ElementNode> = (
  props: RenderStaticNodeWrapperProps<TElement>
) =>
  | ((props: RenderStaticNodeWrapperProps<TElement>) => StaticReactNode)
  | undefined;

/** Props configuring the read-only `EditorStatic` React renderer. */
export interface EditorStaticProps {
  readonly includeStringSpan?: boolean;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly dir?: string;
  readonly document?: DocumentValue | readonly Descendant[];
  readonly editor?: Editor;
  readonly externalTextFallback?: SerializeStaticOptions['externalTextFallback'];
  readonly fragment?: readonly Descendant[];
  readonly id?: string;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: CompiledKit;
  readonly lang?: string;
  readonly presentation?: unknown;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: SerializeStaticOptions['renderWidgetStatic'];
  readonly resolveKey?: SerializeStaticOptions['resolveKey'];
  readonly role?: string;
  readonly root?: string;
  readonly style?: StaticStyleProperties;
  readonly title?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly widgetTypes?: ReadonlySet<string>;
  readonly [key: string]: unknown;
}

const REMOTE_MEDIA_ELEMENT_TYPES = new Set([
  'audio',
  'embed',
  'img',
  'image',
  'media_embed',
  'video',
]);

const isRemoteMediaElement = (el: ElementNode): string | null => {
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

const defaultStaticTag = (el: ElementNode): string => {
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

type StaticDecoration = {
  at?: Path | Point;
  block?: boolean;
  from?: Path;
  key?: string;
  kind: 'widget' | 'replace';
  range?: { anchor: Point; focus: Point };
  render?: () => StaticReactNode;
  side?: number;
  to?: Path;
};
type StaticInterval = { item: StaticDecoration; start: Point; end: Point };
function compareStaticPoints(a: Point, b: Point) {
  return pathCompare(a.path, b.path) || a.offset - b.offset;
}
function decorationHost(item: StaticDecoration) {
  return createStaticElement(
    item.block ? 'div' : 'span',
    {
      'data-editor-decoration-key': item.key,
      'data-editor-decoration-side': item.side ?? 1,
      [`data-editor-decoration-${item.kind}`]: true,
    },
    item.render ? createStaticElement(item.render, {}) : null,
    item.key
  );
}
function addStaticDecoration(items: StaticInterval[], item: StaticDecoration) {
  let a: Point | undefined;
  let b: Point | undefined;
  if (item.block) {
    const from =
      item.from ?? (Array.isArray(item.at) ? item.at : item.range?.anchor.path);
    if (!from) return;
    const to = item.to ?? item.range?.focus.path ?? from;
    a = { path: from, offset: 0 };
    b = { path: to, offset: 0 };
  } else if (item.kind === 'widget' && item.at && 'path' in item.at) {
    a = item.at;
    b = item.at;
  } else {
    a = item.range?.anchor;
    b = item.range?.focus;
  }
  if (!a || !b) return;
  const [start, end] = compareStaticPoints(a, b) <= 0 ? [a, b] : [b, a];
  if (
    item.kind === 'replace' &&
    items.some(
      (other) =>
        other.item.kind === 'replace' &&
        !!other.item.block === !!item.block &&
        (item.block
          ? start.path[0] <= other.end.path[0] &&
            other.start.path[0] <= end.path[0]
          : compareStaticPoints(start, other.end) < 0 &&
            compareStaticPoints(other.start, end) < 0)
    )
  ) {
    return;
  }
  items.push({ start, end, item });
}

function createStaticDecorateTextLeaf(
  editor: Editor | undefined,
  kit: CompiledKit | undefined,
  presentation?: CompiledKit,
  decorations?: StaticInterval[]
) {
  const collected: Array<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }> = [];
  const seen = new Set<unknown>();
  const addDecorator = (pluginKey: string, dec: unknown): void => {
    if (!dec || (typeof dec !== 'function' && typeof dec !== 'object')) return;
    if (
      typeof dec === 'object' &&
      (dec as { readonly static?: unknown }).static === false
    ) {
      return;
    }
    if (
      typeof dec !== 'function' &&
      typeof (dec as { readonly read?: unknown }).read !== 'function'
    ) {
      return;
    }
    if (seen.has(dec)) return;
    seen.add(dec);
    collected.push({ decorate: dec, pluginKey });
  };
  const activeKit = kit ?? editor?.kit;
  for (const entry of activeKit?.pluginsOrdered ?? []) {
    if (editOnly(entry, 'decorate')) continue;
    const peer = presentation?.pluginsByKey.get(entry.key);
    if (presentation && !peer) continue;
    const base = entry.handle.spec.decorate;
    const opts = entry.options.decorate;
    const peerDec = peer?.options.decorate ?? peer?.handle.spec.decorate;
    if (
      peerDec &&
      typeof peerDec === 'object' &&
      'static' in peerDec &&
      peerDec.static === false
    ) {
      continue;
    }
    addDecorator(
      entry.key,
      base && typeof base === 'object' && opts && typeof opts === 'object'
        ? { ...base, ...opts }
        : (opts ?? base)
    );
  }
  if (collected.length === 0) return undefined;

  return (leaf: Descendant, path: Path) => {
    const spans: Array<{
      readonly anchorOffset: number;
      readonly attrs?: Readonly<Record<string, string | undefined>>;
      readonly className?: string;
      readonly focusOffset: number;
    }> = [];
    for (const entry of collected) {
      const dec = entry.decorate as
        | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
        | {
            readonly attributes?: Record<string, unknown>;
            readonly read?: (ctx: {
              readonly store?: unknown;
              readonly editor: Editor | undefined;
              readonly entry: readonly [Descendant, Path];
            }) => readonly unknown[];
          };
      let rawRanges: readonly unknown[] | undefined;
      try {
        if (typeof dec === 'function') {
          rawRanges = dec(leaf, path, { editor });
        } else if (dec && typeof dec.read === 'function') {
          const plugin = activeKit?.pluginsByKey.get(entry.pluginKey);
          rawRanges = dec.read({
            editor,
            entry: [leaf, path],
            store: plugin ? editor?.plugin(plugin.handle).store : undefined,
          });
        }
      } catch {
        continue;
      }
      if (!Array.isArray(rawRanges)) continue;
      for (const item of rawRanges) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (rec.kind === 'widget' || rec.kind === 'replace') {
          if (decorations) {
            addStaticDecoration(decorations, rec as StaticDecoration);
          }
          continue;
        }
        const range = (rec.range ?? rec) as {
          readonly anchor?: { readonly offset?: number; readonly path?: Path };
          readonly focus?: { readonly offset?: number; readonly path?: Path };
        };
        if (
          !range.anchor ||
          !range.focus ||
          typeof range.anchor.offset !== 'number' ||
          typeof range.focus.offset !== 'number'
        ) {
          continue;
        }
        const aPath = range.anchor.path;
        const fPath = range.focus.path;
        if (
          Array.isArray(aPath) &&
          Array.isArray(fPath) &&
          (aPath.length !== path.length ||
            fPath.length !== path.length ||
            !aPath.every((v, idx) => v === path[idx]) ||
            !fPath.every((v, idx) => v === path[idx]))
        ) {
          continue;
        }
        const attrs: Record<string, unknown> = {};
        mergeAttributes(attrs, rec.attributes ?? rec.attrs);
        if (typeof dec === 'object') {
          const { attributes } = dec;
          mergeAttributes(
            attrs,
            typeof attributes === 'function'
              ? (attributes as (context: unknown) => unknown)({
                  decoration: item,
                  editor,
                  entry: [leaf, path],
                })
              : attributes
          );
        }
        const className =
          typeof rec.className === 'string'
            ? rec.className
            : typeof attrs?.className === 'string'
              ? attrs.className
              : undefined;
        let cleanAttrs: Record<string, string | undefined> | undefined;
        if (attrs) {
          cleanAttrs = {};
          for (const [k, v] of Object.entries(attrs)) {
            if (
              k === 'className' ||
              v === undefined ||
              /^data-editor(?:-|$)/i.test(k)
            ) {
              continue;
            }
            if (k === 'style' && v !== null && typeof v === 'object') {
              const css = Object.entries(v as Record<string, unknown>)
                .filter(
                  ([, sv]) => sv !== undefined && sv !== null && sv !== ''
                )
                .map(([sk, sv]) => {
                  const prop = sk.startsWith('--')
                    ? sk
                    : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
                  return `${prop}:${String(sv)}`;
                })
                .join(';');
              if (css) cleanAttrs[k] = css;
            } else {
              cleanAttrs[k] = coerceStaticString(v);
            }
          }
        }
        spans.push({
          anchorOffset: range.anchor.offset,
          ...(cleanAttrs ? { attrs: cleanAttrs } : {}),
          ...(className ? { className } : {}),
          focusOffset: range.focus.offset,
        });
      }
    }
    return spans;
  };
}

function renderStaticDecoratedText(
  rawText: string,
  spans: ReadonlyArray<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
  }>,
  keyPrefix: string,
  includeStringSpan?: boolean,
  inline: readonly StaticInterval[] = [],
  path: Path = []
): StaticReactNode {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const valid: Array<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
  }> = [];
  for (const s of spans) {
    const start = Math.max(0, Math.min(s.anchorOffset, s.focusOffset));
    const end = Math.min(len, Math.max(s.anchorOffset, s.focusOffset));
    if (end <= start) continue;
    cuts.add(start);
    cuts.add(end);
    valid.push({ ...s, anchorOffset: start, focusOffset: end });
  }
  const overlays = inline.map(({ item, start, end }) => ({
    item,
    from: pathEquals(start.path, path) ? start.offset : 0,
    to: pathEquals(end.path, path) ? end.offset : len,
    first: pathEquals(start.path, path),
  }));
  for (const { from, to } of overlays) {
    if (from >= 0 && from <= len) cuts.add(from);
    if (to >= 0 && to <= len) cuts.add(to);
  }
  if (!overlays.length && valid.length === 0) {
    return includeStringSpan
      ? createStaticElement(
          'span',
          {
            'data-editor-string': 'true',
            'data-editor-start': 0,
            'data-editor-end': rawText.length,
          },
          rawText.length > 0 ? rawText : '\uFEFF',
          `${keyPrefix}.s`
        )
      : rawText;
  }
  const points = Array.from(cuts).sort((a, b) => a - b);
  const parts: StaticReactNode[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    let hidden = false;
    for (const { item, from, to, first } of overlays) {
      if (item.kind === 'replace' && start >= from && start < to) hidden = true;
      if (first && start === from) parts.push(decorationHost(item));
    }
    if (hidden || end === undefined) continue;
    if (end <= start) continue;
    const chunk = rawText.slice(start, end);
    let mergedAttrs: Record<string, string | undefined> | undefined;
    let mergedClass = '';
    const commentLayers: Array<{
      active: boolean;
      attrs?: Record<string, string | undefined>;
      className: string;
      readonly id: string;
    }> = [];
    for (const s of valid) {
      if (s.anchorOffset <= start && s.focusOffset >= end) {
        const rawCommentId = s.attrs?.['data-comment-id'];
        if (typeof rawCommentId === 'string' && rawCommentId.length > 0) {
          const commentIds = rawCommentId.split(/\s+/).filter(Boolean);
          const active = s.attrs?.['data-comment-active'];
          const isActive = active === 'true' || active === '';
          let extraAttrs: Record<string, string | undefined> | undefined;
          if (s.attrs) {
            for (const [k, v] of Object.entries(s.attrs)) {
              if (
                v === undefined ||
                k === 'data-comment' ||
                k === 'data-comment-id' ||
                k === 'data-comment-ids' ||
                k === 'data-comment-active'
              ) {
                continue;
              }
              extraAttrs ??= {};
              extraAttrs[k] = v;
            }
          }
          for (const cid of commentIds) {
            const existing = commentLayers.find((layer) => layer.id === cid);
            if (existing) {
              if (isActive) existing.active = true;
              if (s.className) {
                existing.className = existing.className
                  ? `${existing.className} ${s.className}`
                  : s.className;
              }
              if (extraAttrs) {
                existing.attrs = Object.assign(
                  existing.attrs ?? {},
                  extraAttrs
                );
              }
            } else {
              commentLayers.push({
                active: isActive,
                ...(extraAttrs ? { attrs: { ...extraAttrs } } : {}),
                className: s.className ?? '',
                id: cid,
              });
            }
          }
          continue;
        }
        if (s.attrs) {
          mergedAttrs = Object.assign(mergedAttrs ?? {}, s.attrs);
        }
        if (s.className) {
          mergedClass = mergedClass
            ? `${mergedClass} ${s.className}`
            : s.className;
        }
      }
    }
    let rendered: StaticReactNode = includeStringSpan
      ? createStaticElement(
          'span',
          {
            'data-editor-string': 'true',
            'data-editor-start': start,
            'data-editor-end': end,
          },
          chunk,
          `${keyPrefix}.s.${i}`
        )
      : chunk;
    if (mergedAttrs || mergedClass) {
      rendered = createStaticElement(
        'span',
        {
          'data-editor-decoration': 'true',
          ...toStaticReactProps(
            mergedAttrs,
            mergedClass || undefined,
            undefined
          ),
        },
        rendered,
        `${keyPrefix}.d.${i}`
      );
    }
    for (let ci = commentLayers.length - 1; ci >= 0; ci -= 1) {
      const layer = commentLayers[ci];
      rendered = createStaticElement(
        'span',
        {
          'data-comment': 'true',
          'data-comment-id': layer.id,
          ...(layer.active ? { 'data-comment-active': 'true' } : {}),
          'data-editor-decoration': 'true',
          ...toStaticReactProps(
            layer.attrs,
            layer.className || undefined,
            undefined
          ),
        },
        rendered,
        `${keyPrefix}.c.${i}.${ci}`
      );
    }
    parts.push(rendered);
  }
  return parts;
}

interface StaticPendingMediaEntry {
  readonly author: string;
  readonly kind?: 'insert';
  readonly urlAfter?: string;
}

interface StaticPendingMediaMap {
  readonly byChildKey: ReadonlyMap<string, StaticPendingMediaEntry>;
  readonly byId: ReadonlyMap<string, StaticPendingMediaEntry>;
  readonly byTypeUrl: ReadonlyMap<string, StaticPendingMediaEntry>;
}

const staticPendingMediaByEditor = new WeakMap<Editor, StaticPendingMediaMap>();
const PENDING_MEDIA_LINK_TYPES = new Set<string>(['a', 'link']);
const PENDING_MEDIA_URL_KEYS = ['url', 'src', 'poster'] as const;
const PENDING_MEDIA_URL_KEY_SET = new Set<string>(PENDING_MEDIA_URL_KEYS);

function extractPendingMediaUrls(element: ElementNode): string[] {
  if (PENDING_MEDIA_LINK_TYPES.has(element.type)) return [];
  const rec = element as Readonly<Record<string, unknown>>;
  const urls: string[] = [];
  for (const key of PENDING_MEDIA_URL_KEYS) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim().length > 0) urls.push(val);
  }
  return urls;
}

function mergePendingMediaEntry(
  existing: StaticPendingMediaEntry | undefined,
  next: StaticPendingMediaEntry
): StaticPendingMediaEntry {
  if (!existing) return next;
  const authors = [
    ...new Set(
      [...existing.author.split(' '), ...next.author.split(' ')].filter(Boolean)
    ),
  ].join(' ');
  const kind =
    existing.kind === 'insert' || next.kind === 'insert' ? 'insert' : undefined;
  const urlAfter = existing.urlAfter ?? next.urlAfter;
  return {
    author: authors,
    ...(kind ? { kind } : {}),
    ...(urlAfter ? { urlAfter } : {}),
  };
}

function getPendingMediaEntryForNode(
  authoredRead:
    | {
        readonly reviewOf?: (node: unknown) => {
          readonly marks?: ReadonlyArray<Record<string, unknown>>;
        };
      }
    | undefined,
  element: ElementNode
): StaticPendingMediaEntry | null {
  const marks: InlineAuthoredEntryLike[] = [];
  if (typeof authoredRead?.reviewOf === 'function') {
    try {
      const review = authoredRead.reviewOf(element);
      if (Array.isArray(review?.marks)) {
        for (const m of review.marks) marks.push(m);
      }
    } catch {
      // Fall through to inline authored check
    }
  }
  if (marks.length === 0) {
    for (const entry of readInlineAuthoredEntries(element)) {
      marks.push(entry);
    }
  }
  if (marks.length === 0) return null;
  const authors: string[] = [];
  let hasInsert = false;
  let hasUrlFormat = false;
  for (const mark of marks) {
    const author =
      typeof mark.author === 'string'
        ? mark.author
        : typeof mark.authorId === 'string'
          ? mark.authorId
          : typeof mark.userId === 'string'
            ? mark.userId
            : '';
    if (!author) continue;
    if (mark.kind === 'insert' || mark.type === 'insert') {
      hasInsert = true;
      authors.push(author);
    } else if (
      (mark.kind === 'format' || mark.type === 'update') &&
      typeof mark.key === 'string' &&
      PENDING_MEDIA_URL_KEY_SET.has(mark.key)
    ) {
      hasUrlFormat = true;
      authors.push(author);
    }
  }
  if (authors.length === 0) return null;
  const rec = element as Readonly<Record<string, unknown>>;
  return {
    author: [...new Set(authors)].join(' '),
    ...(hasInsert ? { kind: 'insert' } : {}),
    ...(hasUrlFormat && typeof rec.url === 'string'
      ? { urlAfter: rec.url }
      : {}),
  };
}

function collectStaticPendingMedia(
  sourceEditor: Editor | undefined,
  sourceDoc: DocumentValue,
  kit: CompiledKit | undefined
): StaticPendingMediaMap | null {
  let tempEditor: Editor | undefined;
  let authoredRead:
    | {
        readonly reviewOf?: (node: unknown) => {
          readonly marks?: ReadonlyArray<Record<string, unknown>>;
        };
      }
    | undefined;
  const canUseSource =
    sourceEditor &&
    sourceEditor.read.value() === sourceDoc &&
    typeof sourceEditor.plugin === 'function';
  if (canUseSource) {
    const portal = sourceEditor.plugin('authored' as any) as
      | {
          readonly api?: typeof authoredRead;
          readonly installed?: boolean;
          readonly read?: typeof authoredRead;
        }
      | undefined;
    if (portal?.installed) {
      authoredRead = portal.read?.reviewOf ? portal.read : portal.api;
    }
  } else if (kit) {
    try {
      tempEditor = createStaticReadEditor(sourceDoc, kit);
      const portal = tempEditor.plugin('authored' as any) as
        | {
            readonly api?: typeof authoredRead;
            readonly installed?: boolean;
            readonly read?: typeof authoredRead;
          }
        | undefined;
      if (portal?.installed) {
        authoredRead = portal.read?.reviewOf ? portal.read : portal.api;
      }
    } catch {
      tempEditor = undefined;
    }
  }

  const byId = new Map<string, StaticPendingMediaEntry>();
  const byTypeUrl = new Map<string, StaticPendingMediaEntry>();
  const byChildKey = new Map<string, StaticPendingMediaEntry>();

  const registerElement = (
    element: ElementNode,
    entry: StaticPendingMediaEntry
  ) => {
    const urls = extractPendingMediaUrls(element);
    if (urls.length === 0) return;
    if (typeof element.id === 'string' && element.id.length > 0) {
      byId.set(element.id, mergePendingMediaEntry(byId.get(element.id), entry));
      return;
    }
    for (const url of urls) {
      const key = `${element.type}\0${url}`;
      byTypeUrl.set(key, mergePendingMediaEntry(byTypeUrl.get(key), entry));
    }
  };

  const walk = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const ownEntry = getPendingMediaEntryForNode(authoredRead, node);
      if (ownEntry) registerElement(node, ownEntry);
      for (const child of node.children) {
        if (!isElementNode(child)) continue;
        const childUrls = extractPendingMediaUrls(child);
        if (childUrls.length > 0) {
          const effective =
            getPendingMediaEntryForNode(authoredRead, child) ?? ownEntry;
          if (effective) {
            if (typeof node.id === 'string' && node.id.length > 0) {
              byId.set(
                node.id,
                mergePendingMediaEntry(byId.get(node.id), effective)
              );
            } else {
              for (const url of childUrls) {
                const key = `${node.type}\0${child.type}\0${url}`;
                byChildKey.set(
                  key,
                  mergePendingMediaEntry(byChildKey.get(key), effective)
                );
              }
            }
          }
        }
      }
      walk(node.children);
    }
  };

  try {
    walk(sourceDoc.children);
    if (sourceDoc.roots) {
      for (const rootNodes of Object.values(sourceDoc.roots)) {
        if (rootNodes) walk(rootNodes);
      }
    }
  } finally {
    tempEditor?.destroy?.();
  }

  if (byId.size === 0 && byTypeUrl.size === 0 && byChildKey.size === 0) {
    return null;
  }
  return { byChildKey, byId, byTypeUrl };
}

function readStaticPendingMediaAttributes(
  editor: Editor | undefined,
  element: ElementNode
): Record<string, string> | null {
  if (!editor) return null;
  const map = staticPendingMediaByEditor.get(editor);
  if (!map) return null;
  let entry: StaticPendingMediaEntry | undefined;
  if (typeof element.id === 'string' && element.id.length > 0) {
    entry = map.byId.get(element.id);
  } else {
    for (const url of extractPendingMediaUrls(element)) {
      entry = map.byTypeUrl.get(`${element.type}\0${url}`);
      if (entry) break;
    }
    if (!entry) {
      for (const child of element.children) {
        if (!isElementNode(child)) continue;
        for (const url of extractPendingMediaUrls(child)) {
          entry = map.byChildKey.get(`${element.type}\0${child.type}\0${url}`);
          if (entry) break;
        }
        if (entry) break;
      }
    }
  }
  if (!entry) return null;
  return {
    'data-editor-authored-author': entry.author,
    ...(entry.kind ? { 'data-editor-authored-kind': entry.kind } : {}),
    ...(entry.urlAfter
      ? { 'data-editor-authored-url-after': entry.urlAfter }
      : {}),
  };
}

interface StaticMarkRenderConfig {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly leafAttributes?: unknown;
  readonly leafComponent?: (props: Record<string, unknown>) => unknown;
  readonly placement: 'leaf' | 'text';
  readonly textAttributes?: unknown;
}

function collectStaticMarkRenderConfigs(
  kit: CompiledKit | undefined
): Map<string, StaticMarkRenderConfig> {
  const configs = new Map<string, StaticMarkRenderConfig>();
  if (!kit) return configs;
  for (const entry of kit.pluginsOrdered) {
    const renderObj = staticRender(entry);
    const markCfg =
      renderObj.mark && typeof renderObj.mark === 'object'
        ? (renderObj.mark as Record<string, unknown>)
        : undefined;
    const attributes =
      renderObj.attributes && typeof renderObj.attributes === 'object'
        ? (renderObj.attributes as Readonly<Record<string, unknown>>)
        : undefined;
    const leafAttributes = markCfg?.leafAttributes;
    const textAttributes = markCfg?.textAttributes;
    const leafComponent =
      typeof markCfg?.leafComponent === 'function'
        ? (markCfg.leafComponent as (props: Record<string, unknown>) => unknown)
        : undefined;
    const placement = markCfg?.placement === 'text' ? 'text' : 'leaf';
    if (
      attributes ||
      leafAttributes ||
      textAttributes ||
      leafComponent ||
      markCfg?.placement !== undefined
    ) {
      configs.set(entry.key, {
        ...(attributes ? { attributes } : {}),
        ...(leafAttributes ? { leafAttributes } : {}),
        ...(leafComponent ? { leafComponent } : {}),
        placement,
        ...(textAttributes ? { textAttributes } : {}),
      });
    }
  }
  return configs;
}

const STATIC_LEAF_MARK_ORDER: ReadonlyArray<
  readonly [markKey: string, fallbackTag: string | null]
> = [
  ['code', 'code'],
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['highlight', 'mark'],
  ['kbd', 'kbd'],
  ['subscript', 'sub'],
  ['superscript', 'sup'],
  ['script', null],
];

const BUILTIN_STATIC_LEAF_KEYS = new Set(
  STATIC_LEAF_MARK_ORDER.map(([markKey]) => markKey)
);

function renderStaticTextLeafElement(
  leaf: TextNode,
  path: Path,
  rootName: string,
  key: string,
  decorateTextLeaf?: HtmlRenderSpec['decorateTextLeaf'],
  componentRenderers?: ReadonlyMap<
    string,
    (props: Record<string, unknown>) => unknown
  >,
  effectiveKit?: CompiledKit,
  readEditor?: Editor,
  includeStringSpan?: boolean,
  includeEditorAttrs = true,
  inline?: readonly StaticInterval[]
): StaticReactElement {
  const decoratedSpans =
    leaf.text.length > 0 && decorateTextLeaf
      ? decorateTextLeaf(leaf, path)
      : undefined;
  const rawTextNode: StaticReactNode =
    decoratedSpans?.length || inline?.length
      ? renderStaticDecoratedText(
          leaf.text,
          decoratedSpans ?? [],
          key,
          includeStringSpan,
          inline,
          path
        )
      : includeStringSpan
        ? createStaticElement(
            'span',
            {
              'data-editor-string': 'true',
              'data-editor-start': 0,
              'data-editor-end': leaf.text.length,
            },
            leaf.text.length > 0 ? leaf.text : '\uFEFF',
            `${key}.s`
          )
        : leaf.text;
  let leafInner: StaticReactNode =
    !includeEditorAttrs || includeStringSpan
      ? rawTextNode
      : createStaticElement(
          'span',
          { 'data-editor-string': 'true' },
          rawTextNode,
          `${key}.str`
        );
  const leafRec = leaf as Readonly<Record<string, unknown>>;
  const markConfigs = collectStaticMarkRenderConfigs(effectiveKit);
  const textAttrs: Record<string, unknown> = {};
  const leafAttrs: Record<string, unknown> = {};
  for (const resolve of effectiveKit?.domLeafSpecs ?? []) {
    const hint = resolve(leaf, leaf, path);
    if (hint.tags?.length !== 0) continue;
    const safe = resolveSanitizedAttrs(hint.attrs, hint.className, hint.style);
    const attrs: Record<string, string> = {};
    for (const { name, value } of safe.attrs.values()) attrs[name] = value;
    if (safe.style) attrs.style = safe.style;
    mergeAttributes(
      leafAttrs,
      toStaticReactProps(attrs, safe.className, undefined)
    );
  }

  const activeMarkKeys: Array<{
    readonly comp?: (props: Record<string, unknown>) => unknown;
    readonly cfg?: StaticMarkRenderConfig;
    readonly fallbackTag: string | null;
    readonly markKey: string;
  }> = [];

  for (const [markKey, fallbackTag] of STATIC_LEAF_MARK_ORDER) {
    const val = leafRec[markKey];
    if (!val) continue;
    const resolvedKey =
      markKey === 'script'
        ? val === 'sub'
          ? 'subscript'
          : val === 'sup'
            ? 'superscript'
            : markKey
        : markKey;
    const comp =
      componentRenderers?.get(markKey) ??
      (resolvedKey !== markKey
        ? componentRenderers?.get(resolvedKey)
        : undefined);
    const cfg =
      markConfigs.get(markKey) ??
      (resolvedKey !== markKey ? markConfigs.get(resolvedKey) : undefined);
    const tag =
      markKey === 'script'
        ? val === 'sub' || val === 'sup'
          ? val
          : null
        : fallbackTag;
    activeMarkKeys.push({ cfg, comp, fallbackTag: tag, markKey });
  }
  for (const [leafKey, leafVal] of Object.entries(leafRec)) {
    if (
      leafVal == null ||
      leafVal === false ||
      leafKey === 'text' ||
      BUILTIN_STATIC_LEAF_KEYS.has(leafKey)
    ) {
      continue;
    }
    const comp = componentRenderers?.get(leafKey);
    const cfg = markConfigs.get(leafKey);
    if (!comp && !cfg) continue;
    if (effectiveKit?.schema?.element?.(leafKey)) continue;
    activeMarkKeys.push({ cfg, comp, fallbackTag: null, markKey: leafKey });
  }

  for (const item of activeMarkKeys) {
    for (const [attrs, config, defaults] of [
      [leafAttrs, item.cfg?.leafAttributes, { 'data-editor-leaf': true }],
      [textAttrs, item.cfg?.textAttributes, { 'data-editor-node': 'text' }],
    ] as const) {
      mergeAttributes(
        attrs,
        typeof config === 'function'
          ? config({
              attributes: { ...defaults, ...attrs },
              editor: readEditor,
              leaf,
              text: leaf,
              path,
            })
          : config
      );
    }
  }

  const wrapMark = (
    current: StaticReactNode,
    markKey: string,
    comp: ((props: Record<string, unknown>) => unknown) | undefined,
    fallbackTag: string | null,
    extraAttrs: Readonly<Record<string, unknown>> | undefined,
    suffix: string
  ): StaticReactNode => {
    if (comp) {
      return createStaticElement(
        comp,
        {
          attributes: extraAttrs ? { ...extraAttrs } : {},
          editor: readEditor,
          leaf,
          text: leaf,
        },
        current,
        `${key}.${suffix}.${markKey}`
      );
    }
    if (fallbackTag) {
      return createStaticElement(
        fallbackTag,
        extraAttrs ? { ...extraAttrs } : {},
        current,
        `${key}.${suffix}.${markKey}`
      );
    }
    return current;
  };

  for (const item of activeMarkKeys) {
    if (item.cfg?.leafComponent) {
      leafInner = wrapMark(
        leafInner,
        item.markKey,
        item.cfg.leafComponent,
        null,
        undefined,
        'lc'
      );
    }
    if (item.cfg?.placement !== 'text') {
      leafInner = wrapMark(
        leafInner,
        item.markKey,
        item.comp,
        item.fallbackTag,
        item.cfg?.attributes,
        'm'
      );
    }
  }

  const style: Record<string, string> = {};
  if (typeof leaf.color === 'string') style.color = leaf.color;
  if (typeof leaf.backgroundColor === 'string') {
    style.backgroundColor = leaf.backgroundColor;
  }

  for (const { inject } of effectiveKit?.injects ?? []) {
    const prop = inject.nodeProps;
    if (!prop || typeof prop !== 'object' || inject.isElement === true) {
      continue;
    }
    const { styleKey, nodeKey, transformProps, query } = prop as Record<
      string,
      unknown
    >;
    if (
      typeof nodeKey === 'string' &&
      leaf[nodeKey] !== undefined &&
      typeof transformProps === 'function'
    ) {
      const ctx = {
        editor: readEditor,
        leaf,
        text: leaf,
        node: leaf,
        nodeValue: leaf[nodeKey],
        path,
        props: textAttrs,
      };
      if (typeof query !== 'function' || query(ctx)) {
        mergeAttributes(textAttrs, transformProps(ctx));
      }
    }
    if (
      typeof styleKey === 'string' &&
      typeof nodeKey === 'string' &&
      typeof leaf[nodeKey] === 'string' &&
      isSafeObjectKey(styleKey)
    ) {
      style[styleKey] = leaf[nodeKey];
    }
  }

  let textInner: StaticReactNode = createStaticElement(
    'span',
    {
      ...(includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
      ...leafAttrs,
    },
    leafInner,
    `${key}.leaf`
  );

  for (const item of activeMarkKeys) {
    if (item.cfg?.placement === 'text') {
      textInner = wrapMark(
        textInner,
        item.markKey,
        item.comp,
        item.fallbackTag,
        item.cfg.attributes,
        'tm'
      );
    }
  }

  return createStaticElement(
    'span',
    {
      ...(includeEditorAttrs
        ? {
            'data-editor-node': 'text',
            'data-editor-path': path.join(','),
            'data-editor-root': rootName,
          }
        : {}),
      ...textAttrs,
      ...(Object.keys(style).length > 0
        ? { style: { ...(textAttrs.style as object), ...style } }
        : {}),
    },
    textInner,
    key
  );
}

const STATIC_REACT_ATTR_MAP: Readonly<Record<string, string>> = {
  class: 'className',
  colspan: 'colSpan',
  contenteditable: 'contentEditable',
  for: 'htmlFor',
  readonly: 'readOnly',
  rowspan: 'rowSpan',
  tabindex: 'tabIndex',
};

function compilePresentationKit(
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

function mergeStaticKits(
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

function toStaticReactProps(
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

/** Server-safe React component that statically renders a Plate document without DOM state. */
export function EditorStatic({
  children: _children,
  className,
  document: docProp,
  editor,
  externalTextFallback,
  fragment,
  includeEditorAttrs: _includeEditorAttrs,
  includeStringSpan,
  inertRemoteMedia,
  kit: kitProp,
  presentation,
  readOnly: _readOnly,
  renderWidgetStatic: _renderWidgetStatic,
  resolveKey: _resolveKey,
  root,
  value,
  widgetTypes: _widgetTypes,
  ...props
}: EditorStaticProps): StaticReactElement {
  const source = fragment ?? value ?? docProp ?? editor;
  if (fragment && docProp) {
    throw new TypeError('Pass either fragment or document');
  }
  const rootName = root ?? editor?.read.view?.root?.() ?? 'main';
  let nodes: readonly Descendant[] = [];
  let activeKit = kitProp ?? editor?.kit;
  let docForRead: DocumentValue = { children: [] };

  if (Array.isArray(source)) {
    nodes = source;
    docForRead = { children: source };
  } else if (
    source &&
    typeof source === 'object' &&
    'read' in source &&
    'kit' in source
  ) {
    const ed = source;
    nodes = ed.read.children(root);
    activeKit ??= ed.kit;
    docForRead = ed.read.value();
  } else if (source && typeof source === 'object' && 'children' in source) {
    const doc = source;
    docForRead = doc;
    nodes =
      root !== undefined && root !== 'main'
        ? doc.roots && Object.hasOwn(doc.roots, root)
          ? doc.roots[root]
          : []
        : doc.children;
  }

  if (activeKit && (fragment || docProp)) {
    validateStaticDocument(activeKit, docForRead, Boolean(fragment));
  }
  const presentationKit = compilePresentationKit(presentation);
  const effectiveKit = stripEditOnlyInjects(
    mergeStaticKits(activeKit, presentationKit)
  );
  const drawingKit = presentation === undefined ? activeKit : presentationKit;
  const slotsFor = (name: string) =>
    drawingKit?.slots.get(name)?.filter((slot) => {
      const entry = drawingKit.pluginsByKey.get(slot.pluginKey);
      return (
        entry &&
        !editOnly(entry, 'slots') &&
        (presentation === undefined || typeof slot.component === 'function')
      );
    });
  const wrapChildrenSlots = slotsFor('wrapNodeChildren');
  const afterSlots = [...(slotsFor('afterNodeChildren') ?? [])];
  for (const entry of drawingKit?.pluginsOrdered ?? []) {
    if (
      editOnly(entry, 'slots') ||
      !getPluginExtendFns(entry.handle).length ||
      afterSlots.some((slot) => slot.pluginKey === entry.key)
    ) {
      continue;
    }
    if (presentation === undefined && editor) {
      const owner = staticSources.get(editor) ?? editor;
      const component = owner.plugin(entry.handle).slots?.afterNodeChildren;
      if (component) afterSlots.push({ component, pluginKey: entry.key });
      continue;
    }
    if (
      !activeKit?.slots
        .get('afterNodeChildren')
        ?.some((slot) => slot.pluginKey === entry.key)
    ) {
      continue;
    }
    for (const extend of getPluginExtendFns(entry.handle)) {
      const extension = extend(
        new Proxy(
          {},
          {
            get() {
              throw new Error('Plate runtime is not installed.');
            },
          }
        )
      );
      const component = extension?.slots?.afterNodeChildren;
      if (component) afterSlots.push({ component, pluginKey: entry.key });
    }
  }
  const kitWithoutWrapSlots: CompiledKit | undefined = effectiveKit
    ? (() => {
        if (!effectiveKit.slots.has('wrapNodeChildren')) return effectiveKit;
        const filteredSlots = new Map(effectiveKit.slots);
        filteredSlots.delete('wrapNodeChildren');
        return { ...effectiveKit, slots: filteredSlots };
      })()
    : undefined;

  const componentRenderers = new Map<
    string,
    (props: Record<string, unknown>) => unknown
  >();
  if (presentation !== undefined) {
    if (presentationKit?.components && presentationKit.components.size > 0) {
      for (const [elType, comp] of presentationKit.components.entries()) {
        if (typeof comp === 'function') {
          componentRenderers.set(
            elType,
            comp as (props: Record<string, unknown>) => unknown
          );
        }
      }
    }
    for (const [elType, comp] of collectPresentationComponents(
      presentation
    ).entries()) {
      componentRenderers.set(elType, comp);
    }
  } else if (activeKit?.components && activeKit.components.size > 0) {
    for (const [elType, comp] of activeKit.components.entries()) {
      if (typeof comp === 'function') {
        componentRenderers.set(
          elType,
          comp as (props: Record<string, unknown>) => unknown
        );
      }
    }
  }

  for (const entry of drawingKit?.pluginsOrdered ?? []) {
    if (editOnly(entry, 'component')) {
      for (const [key, comp] of componentRenderers) {
        if (comp === drawingKit?.components.get(entry.key)) {
          componentRenderers.delete(key);
        }
      }
    }
  }

  const rootEditorSource: Editor =
    editor && !fragment && !value && !docProp
      ? editor
      : staticView(editor, docForRead, activeKit);
  const scopedEditorsByRoot = new Map<string, Editor>();
  const getReadEditorForRoot = (targetRoot: string): Editor => {
    const cached = scopedEditorsByRoot.get(targetRoot);
    if (cached) return cached;
    const resolved =
      targetRoot === rootName
        ? rootEditorSource
        : createStaticReadEditor(
            {
              ...docForRead,
              children:
                docForRead.roots && Object.hasOwn(docForRead.roots, targetRoot)
                  ? docForRead.roots[targetRoot]
                  : [],
            },
            effectiveKit,
            targetRoot
          );
    scopedEditorsByRoot.set(targetRoot, resolved);
    return resolved;
  };
  const readEditor = getReadEditorForRoot(rootName);

  const inert = inertRemoteMedia === true;
  const decorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateTextLeaf>
  >();
  const intervals = new Map<string, StaticInterval[]>();
  const decorateRoot = (name: string, reader: Editor) => {
    if (!decorators.has(name)) {
      const items: StaticInterval[] = [];
      intervals.set(name, items);
      decorators.set(
        name,
        createStaticDecorateTextLeaf(
          reader,
          effectiveKit,
          presentation === undefined
            ? undefined
            : (presentationKit ?? EMPTY_STATIC_KIT),
          items
        )
      );
    }
    return decorators.get(name);
  };

  const memo = editor ? memoFor(editor) : undefined;
  const peers = Array.isArray(presentation) ? presentation : [presentation];
  const dependencies = [
    activeKit,
    ...peers,
    inert,
    includeStringSpan,
    externalTextFallback,
    docForRead.records,
    docForRead.meta,
  ];
  const documentKey = staticView(editor, docForRead, activeKit);
  const noteTargets = new Set<string>();
  const collectTargets = (items: readonly Descendant[], name = rootName) => {
    for (const node of items) {
      if (!isElementNode(node)) continue;
      if (typeof node.ref === 'string') {
        noteTargets.add(`${name}:${node.type}:${node.ref}`);
      }
      collectTargets(node.children, name);
    }
  };
  if (
    activeKit?.pluginsByKey.has('footnote') ||
    activeKit?.pluginsByKey.has('footnoteReference')
  ) {
    collectTargets(nodes);
    for (const [name, rootNodes] of Object.entries(docForRead.roots ?? {})) {
      collectTargets(rootNodes, name);
    }
  }

  const renderDescendant = (
    node: Descendant,
    path: Path,
    pathKey: string,
    currentRoot = rootName,
    visitedRoots: ReadonlySet<string> = new Set([rootName]),
    prefix?: object,
    tableWidths?: unknown
  ): StaticReactNode => {
    let key = pathKey;
    const reuse = (deps: unknown[], draw: () => StaticReactNode) => {
      if (!memo) return draw();
      const last = memo.get(node);
      if (
        last &&
        last.deps.length === deps.length &&
        deps.every((v, i) => Object.is(last.deps[i], v))
      ) {
        return last.result;
      }
      const result = draw();
      memo.set(node, { deps, result });
      return result;
    };
    const activeReadEditor = getReadEditorForRoot(currentRoot);
    const decorate = decorateRoot(currentRoot, activeReadEditor);
    const spans = decorate?.(node, path);
    if (isTextNode(node)) {
      const inline = intervals
        .get(currentRoot)
        ?.filter(
          ({ item, start, end }) =>
            !item.block &&
            pathCompare(start.path, path) <= 0 &&
            pathCompare(path, end.path) <= 0
        );
      const parent =
        !node.text.endsWith('\n') || path.length === 1
          ? undefined
          : activeReadEditor.read.node(path.slice(0, -1));
      const extraBreak =
        node.text.endsWith('\n') &&
        (decorate || _includeEditorAttrs !== false) &&
        parent &&
        isElementNode(parent) &&
        path.at(-1) === parent.children.length - 1;
      return reuse(
        [
          ...dependencies,
          key,
          currentRoot,
          extraBreak,
          inline?.length ? inline : null,
          spans?.length ? JSON.stringify(spans) : null,
          node.authored ? documentKey : undefined,
        ],
        () => {
          const rendered = withDocumentRead(
            rootEditorSource === editor ? undefined : editor,
            () =>
              renderStaticTextLeafElement(
                node,
                path,
                currentRoot,
                key,
                spans ? () => spans : undefined,
                componentRenderers,
                drawingKit,
                activeReadEditor,
                includeStringSpan,
                true,
                inline
              )
          );
          if (!extraBreak) return rendered;
          return [
            rendered,
            createStaticElement(
              'span',
              { 'data-editor-prevent-deserialization': true },
              '\n',
              `${key}.break`
            ),
          ];
        }
      );
    }
    const el = node;
    key += `:${el.type}`;
    const externalFallback = externalTextFallback?.(el);
    if (externalFallback !== undefined) {
      return createStaticElement(
        'span',
        { 'data-editor-external-text': 'true' },
        externalFallback,
        key
      );
    }
    const comp = componentRenderers.get(el.type);
    if (
      !comp &&
      el.type === 'upload' &&
      effectiveKit?.renderStaticByType.has(el.type)
    ) {
      return null;
    }
    const remoteUrl = inert ? isRemoteMediaElement(el) : null;
    if (inert && !comp && remoteUrl !== null) {
      const label =
        typeof el.alt === 'string' && el.alt.length > 0 ? el.alt : remoteUrl;
      return createStaticElement(
        'span',
        {
          'data-inert-remote-media': 'true',
          'data-inert-src': remoteUrl,
          'data-node-type': el.type,
        },
        label,
        key
      );
    }

    const renderChildrenList = (
      childrenList: readonly Descendant[],
      fromIdx = 0
    ): StaticReactNode[] => {
      let prior = prefix;
      return childrenList.map((child, idx) => {
        const output = renderDescendant(
          child,
          [...path, fromIdx + idx],
          `${key}.${fromIdx + idx}`,
          currentRoot,
          visitedRoots,
          prior,
          el.type === 'table' ? el.columnWidths : tableWidths
        );
        prior = prefixKey(child, prior);
        return output;
      });
    };

    const renderedChildren = renderChildrenList(el.children);
    const schema = effectiveKit?.schema;
    const component = effectiveKit?.components.get(el.type);
    const kitElementFn = effectiveKit?.domElementSpecs.get(el.type);
    const baseSpec =
      typeof component === 'function' &&
      !('domSpec' in component) &&
      !presentationKit?.domElementSpecs.has(el.type)
        ? { tag: 'div' }
        : kitElementFn
          ? kitElementFn(el, path)
          : defaultElementSpec(el, {
              includeEditorAttrs: _includeEditorAttrs === true,
              insideInline: false,
              schema,
            });
    const injectedSpec =
      kitWithoutWrapSlots && kitWithoutWrapSlots.injects.length > 0
        ? applyKitInjectsToSpec(
            baseSpec,
            el,
            path,
            kitWithoutWrapSlots,
            activeReadEditor
          )
        : baseSpec;
    const spec =
      (el.type === 'paragraph' || el.type === 'p') && (comp || kitElementFn)
        ? injectedSpec.className?.split(/\s+/).includes('editor-paragraph')
          ? injectedSpec
          : {
              ...injectedSpec,
              className: injectedSpec.className
                ? `editor-paragraph ${injectedSpec.className}`
                : 'editor-paragraph',
            }
        : injectedSpec;
    const {
      className: specClassName,
      style: specStyle,
      ...dynamicAttrs
    } = toStaticReactProps(spec.attrs, spec.className, spec.style);
    delete dynamicAttrs['data-editor-node'];
    delete dynamicAttrs['data-editor-path'];
    delete dynamicAttrs['data-editor-root'];
    delete dynamicAttrs['data-node-type'];
    const isVoidEl = Boolean(schema?.isVoid(el.type));
    if (isVoidEl) delete dynamicAttrs['data-editor-void'];
    const isInertMedia = inert;
    if (isInertMedia) delete dynamicAttrs['data-editor-inert-media'];
    const pendingMediaAttrs = readStaticPendingMediaAttributes(readEditor, el);
    if (pendingMediaAttrs || isInertMedia) {
      delete dynamicAttrs.src;
      delete dynamicAttrs.poster;
    }
    const elementAttrs: Record<string, unknown> = {
      'data-editor-node': 'element',
      'data-editor-path': path.join(','),
      'data-editor-root': currentRoot,
      ...(isVoidEl ? { 'data-editor-void': 'true' } : {}),
      'data-node-type': el.type,
      ...(specClassName !== undefined ? { className: specClassName } : {}),
      ...(isInertMedia ? { 'data-editor-inert-media': '' } : {}),
      ...pendingMediaAttrs,
      ...dynamicAttrs,
      ...(specStyle !== undefined ? { style: specStyle } : {}),
    };

    const plugin =
      drawingKit?.pluginsByKey.get(el.type) ??
      drawingKit?.pluginsOrdered.find(
        (entry) =>
          entry.handle.spec.node?.type === el.type ||
          (comp && drawingKit.components.get(entry.key) === comp)
      );
    if (plugin) {
      const attrs = staticRender(plugin).attributes;
      mergeAttributes(
        elementAttrs,
        typeof attrs === 'function'
          ? attrs({
              attributes: elementAttrs,
              editor: activeReadEditor,
              element: el,
              path,
            })
          : attrs
      );
    }
    key += `:${Object.keys(elementAttrs).join(',')}`;
    const readsDocument =
      (plugin && staticRender(plugin).readsDocument) ?? el.type === 'toc';
    const target =
      el.type === 'footnoteReference'
        ? 'footnoteDefinition'
        : 'footnoteReference';
    return reuse(
      [
        ...dependencies,
        currentRoot,
        key,
        prefix,
        tableWidths,
        comp,
        ...renderedChildren,
        readsDocument || el.childRoots ? documentKey : undefined,
        typeof el.ref === 'string' &&
          noteTargets.has(`${currentRoot}:${target}:${el.ref}`),
        elementAttrs['data-editor-authored-groups'],
      ],
      () => {
        const wrapChildrenForElement = (
          baseChildren: StaticReactNode
        ): StaticReactNode => {
          let wrapped: StaticReactNode = baseChildren;
          if (wrapChildrenSlots && wrapChildrenSlots.length > 0) {
            for (const slotEntry of wrapChildrenSlots) {
              const wrapperFn = slotEntry.component as
                | (((p: Record<string, unknown>) => unknown) & {
                    readonly domSpec?: (ctx: {
                      readonly editor: unknown;
                      readonly element: ElementNode;
                      readonly path: Path;
                    }) => unknown;
                  })
                | undefined;
              if (typeof wrapperFn !== 'function') continue;
              let handled = false;
              try {
                const wrapperProps = {
                  attributes: elementAttrs,
                  children: wrapped,
                  editor: activeReadEditor,
                  element: el,
                  path,
                };
                const innerFn = wrapperFn(wrapperProps);
                if (typeof innerFn === 'function') {
                  const rendered = (
                    innerFn as (p: Record<string, unknown>) => unknown
                  )(wrapperProps);
                  if (rendered !== undefined && rendered !== null) {
                    wrapped = rendered as StaticReactNode;
                    handled = true;
                  }
                }
              } catch {
                // Fall back to static domSpec below if React hooks threw
              }
              if (!handled && typeof wrapperFn.domSpec === 'function') {
                try {
                  const domWrappers = wrapperFn.domSpec({
                    editor: activeReadEditor,
                    element: el,
                    path,
                  });
                  if (Array.isArray(domWrappers) && domWrappers.length > 0) {
                    for (let i = domWrappers.length - 1; i >= 0; i -= 1) {
                      const w = domWrappers[i] as {
                        readonly attrs?: Readonly<
                          Record<string, string | undefined>
                        >;
                        readonly className?: string;
                        readonly style?: Readonly<
                          Record<string, string | number | undefined>
                        >;
                        readonly tag?: string;
                      };
                      if (!w || typeof w.tag !== 'string') continue;
                      const wTag = sanitizeTag(w.tag, 'div');
                      if (VOID_TAGS.has(wTag)) continue;
                      wrapped = createStaticElement(
                        wTag,
                        toStaticReactProps(w.attrs, w.className, w.style),
                        wrapped
                      );
                    }
                  }
                } catch {
                  // Ignore
                }
              }
            }
          }
          if (Array.isArray(spec.wrappers) && spec.wrappers.length > 0) {
            for (let i = spec.wrappers.length - 1; i >= 0; i -= 1) {
              const w = spec.wrappers[i];
              const wTag = sanitizeTag(w.tag, 'div');
              if (VOID_TAGS.has(wTag)) continue;
              wrapped = createStaticElement(
                wTag,
                toStaticReactProps(w.attrs, w.className, w.style),
                wrapped
              );
            }
          }
          return wrapped;
        };

        const children = wrapChildrenForElement(renderedChildren);
        const wrappedChildren = afterSlots?.length
          ? [
              children,
              ...afterSlots.map((slot) =>
                createStaticElement(
                  slot.component as (props: Record<string, unknown>) => unknown,
                  { editor: activeReadEditor, element: el, path },
                  undefined,
                  `${key}.after.${slot.pluginKey}`
                )
              ),
            ]
          : children;
        if (comp || el.childRoots) {
          const renderChildRange = (range?: {
            readonly from?: number;
            readonly to?: number;
          }) => {
            if (
              !range ||
              (range.from === undefined && range.to === undefined)
            ) {
              return wrappedChildren;
            }
            const from = Math.max(0, range.from ?? 0);
            const to = Math.min(
              el.children.length - 1,
              range.to ?? el.children.length - 1
            );
            if (to < from) return null;
            return renderChildrenList(el.children.slice(from, to + 1), from);
          };
          const slots = {
            children: renderChildRange,
            externalText: ({
              fallback,
            }: {
              fallback?: (children: StaticReactNode) => StaticReactNode;
            }) => (fallback ? fallback(wrappedChildren) : wrappedChildren),
            contentBoundary: (opts?: {
              readonly children?: unknown;
              readonly mounted?: boolean;
              readonly renderPlaceholder?: () => unknown;
              readonly scope?: {
                readonly from?: number;
                readonly to?: number;
                readonly type?: 'children' | 'self';
              };
            }) => {
              if (opts?.mounted === false) {
                return typeof opts.renderPlaceholder === 'function'
                  ? opts.renderPlaceholder()
                  : null;
              }
              if (opts?.children !== undefined) return opts.children;
              if (opts?.scope?.type === 'children') {
                return renderChildRange({
                  from: opts.scope.from,
                  to: opts.scope.to,
                });
              }
              return wrappedChildren;
            },
            contentRoot: (slotName: string) => {
              if (typeof slotName !== 'string' || slotName.length === 0) {
                return null;
              }
              const elRec = el as Record<string, unknown>;
              const childRoots =
                elRec.childRoots && typeof elRec.childRoots === 'object'
                  ? (elRec.childRoots as Record<string, unknown>)
                  : undefined;
              const contentRoots =
                elRec.contentRoots && typeof elRec.contentRoots === 'object'
                  ? (elRec.contentRoots as Record<string, unknown>)
                  : undefined;
              const rootKey =
                (childRoots &&
                Object.hasOwn(childRoots, slotName) &&
                typeof childRoots[slotName] === 'string'
                  ? childRoots[slotName]
                  : undefined) ??
                (contentRoots &&
                Object.hasOwn(contentRoots, slotName) &&
                typeof contentRoots[slotName] === 'string'
                  ? contentRoots[slotName]
                  : undefined) ??
                slotName;
              if (!rootKey || visitedRoots.has(rootKey)) return null;
              const rootNodes =
                (docForRead.roots && Object.hasOwn(docForRead.roots, rootKey)
                  ? docForRead.roots[rootKey]
                  : undefined) ??
                readEditor.read?.children?.(rootKey) ??
                [];
              if (!Array.isArray(rootNodes) || rootNodes.length === 0) {
                return null;
              }
              const nextVisited = new Set(visitedRoots);
              nextVisited.add(rootKey);
              return createStaticElement(
                'div',
                { 'data-editor-content-root': rootKey },
                rootNodes.map((child, idx) =>
                  renderDescendant(
                    child,
                    [idx],
                    `${key}.r.${rootKey}.${idx}`,
                    rootKey,
                    nextVisited
                  )
                ),
                `${key}.r.${rootKey}`
              );
            },
          };
          if (comp) {
            return createStaticElement(
              comp,
              {
                attributes: elementAttrs,
                editor: activeReadEditor,
                element: el,
                path,
                slots,
              },
              wrappedChildren,
              key
            );
          }
          if (el.childRoots && typeof el.childRoots === 'object') {
            renderedChildren.push(
              ...Object.keys(el.childRoots).map(slots.contentRoot)
            );
          }
        }

        const tag =
          _includeEditorAttrs !== false &&
          !kitElementFn &&
          (el.type === 'paragraph' || el.type === 'p')
            ? 'div'
            : sanitizeTag(spec.tag, defaultStaticTag(el));
        if (tag === 'a' && typeof el.url === 'string' && !elementAttrs.href) {
          elementAttrs.href = el.url;
        }
        if (VOID_TAGS.has(tag)) {
          return createStaticElement(tag, elementAttrs, undefined, key);
        }
        return createStaticElement(tag, elementAttrs, wrappedChildren, key);
      }
    );
  };

  const contentAttrs: Record<string, unknown> = {
    className: drawingKit ? 'editor-editor' : undefined,
  };
  for (const entry of drawingKit?.pluginsOrdered ?? []) {
    if (entry.options.enabled !== false) {
      mergeAttributes(contentAttrs, staticRender(entry).contentAttributes);
    }
  }
  mergeAttributes(contentAttrs, { ...props, className });
  let prefix: object | undefined;
  const tree = nodes.map((node, i) => {
    const rendered = renderDescendant(
      node,
      [i],
      String(i),
      rootName,
      undefined,
      prefix
    );
    prefix = prefixKey(node, prefix);
    const blocks = intervals
      .get(rootName)
      ?.filter(
        ({ item, start, end }) =>
          item.block && start.path[0] <= i && end.path[0] >= i
      );
    if (!blocks?.length) return rendered;
    const fold = blocks.find(({ item }) => item.kind === 'replace');
    const widgets = blocks.filter(({ item }) => item.kind === 'widget');
    return [
      ...widgets
        .filter(({ item }) => (item.side ?? 1) < 0)
        .map(({ item }) => decorationHost(item)),
      fold
        ? fold.start.path[0] === i
          ? decorationHost(fold.item)
          : null
        : rendered,
      ...widgets
        .filter(({ item }) => (item.side ?? 1) >= 0)
        .map(({ item }) => decorationHost(item)),
    ];
  });

  return createStaticElement(
    'div',
    {
      ...contentAttrs,
      'data-editor': 'true',
      'data-editor-node': 'value',
      'data-editor-static': 'true',
    },
    tree
  );
}
