import {
  type CompiledPlugins,
  compilePlugins,
  componentFacet,
  createEditor,
  type DocumentJSON,
  domElementSpecFacet,
  domLeafSpecFacet,
  type DOMSpec,
  type Editor,
  type EditorSchema,
  type ElementNode,
  facet,
  injectFacet,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  nodeWrapperFacet,
  type Plugin,
  schemaFacet,
  slotFacet,
  valueOf,
} from '../core';
import { words } from '../core/render-values';
import {
  defaultElementSpec,
  isSafeObjectKey,
  isUnsafeCssValue,
  isUnsafeStyleAttr,
  SAFE_ATTR_NAME_RE,
  sanitizeUrlAttrValue,
} from '../html/engine/spec';
import type { StaticPath, StaticReactNode, StaticSchemaConfig } from './types';

export class EditorSchemaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditorSchemaValidationError';
  }
}

export interface StaticKit {
  readonly explicitSchemaConfig?: StaticSchemaConfig;
  readonly plugins: CompiledPlugins;
  readonly schema: EditorSchema;
}

const RESERVED_EDITOR_HOST_ATTRS: ReadonlySet<string> = words(
  'contenteditable data-editor data-editor-leaf data-editor-node data-editor-node-key data-editor-path data-editor-root data-editor-static data-editor-string data-editor-void data-editor-widget data-node-type data-widget-key'
);

function isUnsafeReactAttr(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.startsWith('on') ||
    lower === 'dangerouslysetinnerhtml' ||
    lower === 'srcdoc' ||
    lower === 'formaction' ||
    lower === 'is'
  );
}

function sanitizeReactStyle(
  style: Readonly<Record<string, unknown>>
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(style)) {
    if (!isSafeObjectKey(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    } else if (typeof v === 'string' && v.trim() && !isUnsafeCssValue(v)) {
      out[k] = v;
    }
  }
  return out;
}

const REACT_MEMO = Symbol.for('react.memo');
const REACT_FORWARD_REF = Symbol.for('react.forward_ref');

function isReactComponentLike(value: unknown): boolean {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as { $$typeof?: symbol; render?: unknown; type?: unknown };
  return (
    rec.$$typeof === REACT_MEMO ||
    rec.$$typeof === REACT_FORWARD_REF ||
    typeof rec.render === 'function'
  );
}

function extractComponentDomSpec(value: unknown): DOMSpec | null {
  if (typeof value !== 'object' || value === null) return null;
  const rec = value as { tag?: unknown; domSpec?: unknown };
  if (typeof rec.tag === 'string') return rec as unknown as DOMSpec;
  if (
    rec.domSpec &&
    typeof rec.domSpec === 'object' &&
    typeof (rec.domSpec as { tag?: unknown }).tag === 'string'
  ) {
    return rec.domSpec as DOMSpec;
  }
  return null;
}

export const isLiveEditor = (s: unknown): s is Editor =>
  Boolean(
    s &&
    typeof s === 'object' &&
    !Array.isArray(s) &&
    'state' in s &&
    'doc' in s &&
    'plugins' in s &&
    typeof (s as { update?: unknown }).update === 'function'
  );

const ROOT_SCOPE = new WeakMap<Editor, string>();

/** Returns the active document root name scoped to a static read editor. */
export const staticRootOf = (ed: Editor | undefined): string =>
  (ed ? ROOT_SCOPE.get(ed) : undefined) ?? 'main';

export const readEditorDoc = (ed: Editor): DocumentJSON => {
  try {
    return valueOf(ed);
  } catch {
    return { children: [] };
  }
};

export const readDocRootNodes = (
  doc: DocumentJSON,
  root?: string
): readonly NodeJSON[] =>
  root !== undefined && root !== 'main'
    ? root &&
      isSafeObjectKey(root) &&
      doc.roots &&
      Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : []
    : doc.children;

export const readEditorRootNodes = (
  ed: Editor,
  root?: string
): readonly NodeJSON[] => {
  const effective = root ?? ROOT_SCOPE.get(ed);
  const norm = effective === 'main' ? undefined : effective;
  return readDocRootNodes(readEditorDoc(ed), norm);
};

const getNodeAt = (
  nodes: readonly NodeJSON[],
  path: StaticPath
): NodeJSON | null => {
  let cur: readonly NodeJSON[] = nodes;
  let found: NodeJSON | null = null;
  for (const idx of path) {
    const next = cur[idx];
    if (!next) return null;
    found = next;
    cur = isElementNode(next) ? next.children : [];
  }
  return found;
};

export const readEditorNodeAt = (
  ed: Editor,
  path: StaticPath,
  root?: string
): NodeJSON | null => getNodeAt(readEditorRootNodes(ed, root), path);

export const readEditorNodeKey = (
  _ed: Editor,
  _node: NodeJSON
): NodeKey | undefined => undefined;

const KIT_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, StaticKit>();

export const staticKitFromEditor = (editor: Editor): StaticKit => {
  const { plugins } = editor;
  const schema = facet(editor, schemaFacet);
  let kit = KIT_CACHE.get(plugins);
  if (!kit || kit.schema !== schema) {
    kit = { plugins, schema };
    KIT_CACHE.set(plugins, kit);
  }
  return kit;
};

const overrideFacets = (
  plugins: CompiledPlugins,
  overrides: ReadonlyMap<unknown, unknown>
): CompiledPlugins => ({
  ...plugins,
  getFacet: <In, Out>(token: import('../core').Facet<In, Out>): Out =>
    overrides.has(token)
      ? (overrides.get(token) as Out)
      : plugins.getFacet(token),
});

export function compileStaticKit(
  plugins: readonly Plugin[],
  schema?: StaticSchemaConfig
): StaticKit {
  const compiled = compilePlugins(plugins);
  return {
    ...(schema ? { explicitSchemaConfig: schema } : {}),
    plugins: compiled,
    schema: compiled.getFacet(schemaFacet),
  };
}

let emptyStaticCompilationCache: StaticKit | undefined;
export const emptyStaticCompilation = (): StaticKit =>
  (emptyStaticCompilationCache ??= compileStaticKit([]));

export function staticComponents(
  plugins: CompiledPlugins
): ReadonlyMap<string, unknown> {
  return plugins.getFacet(componentFacet);
}

export function staticRender(
  plugins: CompiledPlugins,
  key: string
): Record<string, unknown> {
  const optRender = plugins.options.get(key)?.render;
  return optRender && typeof optRender === 'object'
    ? (optRender as Record<string, unknown>)
    : {};
}

interface PresTrieNode {
  kit?: StaticKit;
  next?: WeakMap<object, PresTrieNode>;
}

const PRES_TRIE_ROOT: PresTrieNode = {};

function isPluginLike(item: unknown): item is Plugin {
  if (Array.isArray(item)) return item.every(isPluginLike);
  if (!item || typeof item !== 'object') return false;
  const k = (item as { kind?: unknown }).kind;
  return k === 'plugin' || k === 'configured' || k === 'facet';
}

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
  const walk = (item: unknown) => {
    if (Array.isArray(item)) for (const c of item) walk(c);
    else if (isPluginLike(item)) flat.push(item);
  };
  walk(presentation);
  if (!flat.length) return undefined;
  let node = PRES_TRIE_ROOT;
  for (const plugin of flat) {
    const key = plugin as unknown as object;
    node.next ??= new WeakMap();
    let child = node.next.get(key);
    if (!child) {
      child = {};
      node.next.set(key, child);
    }
    node = child;
  }
  if (node.kit) return node.kit;
  try {
    return (node.kit = compileStaticKit(flat));
  } catch {
    return undefined;
  }
}

export function collectComponentRenderers(
  presentation: unknown,
  activeKit: StaticKit | undefined,
  presentationKit?: StaticKit
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const add = (
    m: ReadonlyMap<string, unknown> | undefined,
    skipDomSpecObjects = false
  ) => {
    if (!m) return;
    for (const [t, c] of m) {
      if (!isReactComponentLike(c)) continue;
      if (
        skipDomSpecObjects &&
        typeof c !== 'function' &&
        extractComponentDomSpec(c) !== null
      ) {
        continue;
      }
      out.set(t, c);
    }
  };
  if (presentation !== undefined) {
    const compiled = presentationKit ?? compilePresentationKit(presentation);
    if (compiled) add(staticComponents(compiled.plugins));
    else if (typeof presentation === 'object' && !Array.isArray(presentation)) {
      const r = presentation as Record<string, unknown>;
      if (typeof r.key === 'string' && isReactComponentLike(r.component)) {
        out.set(r.key, r.component);
      }
    }
  } else if (activeKit) {
    add(staticComponents(activeKit.plugins), true);
  }
  return out;
}

export function mergeStaticKits(
  baseKit: StaticKit | undefined,
  presKit: StaticKit | undefined
): StaticKit | undefined {
  if (!baseKit) return presKit;
  if (!presKit) return baseKit;
  return {
    ...baseKit,
    plugins: overrideFacets(
      baseKit.plugins,
      new Map<unknown, unknown>([
        [
          domElementSpecFacet,
          new Map([
            ...baseKit.plugins.getFacet(domElementSpecFacet),
            ...presKit.plugins.getFacet(domElementSpecFacet),
          ]),
        ],
        [
          domLeafSpecFacet,
          new Map([
            ...baseKit.plugins.getFacet(domLeafSpecFacet),
            ...presKit.plugins.getFacet(domLeafSpecFacet),
          ]),
        ],
        [
          injectFacet,
          [
            ...baseKit.plugins.getFacet(injectFacet),
            ...presKit.plugins.getFacet(injectFacet),
          ],
        ],
        [
          nodeWrapperFacet,
          (() => {
            const seen = new Set<string>();
            const out = [];
            for (const entry of [
              ...presKit.plugins.getFacet(nodeWrapperFacet),
              ...baseKit.plugins.getFacet(nodeWrapperFacet),
            ]) {
              if (entry.key !== undefined) {
                if (seen.has(entry.key)) continue;
                seen.add(entry.key);
              }
              out.push(entry);
            }
            return out;
          })(),
        ],
        [
          slotFacet,
          [
            ...baseKit.plugins.getFacet(slotFacet),
            ...presKit.plugins.getFacet(slotFacet),
          ],
        ],
      ])
    ),
  };
}

export function stripEditOnlyInjects(
  kit: StaticKit | undefined
): StaticKit | undefined {
  return kit;
}

export function stripWrapNodeChildrenSlot(
  kit: StaticKit | undefined
): StaticKit | undefined {
  return kit;
}

export function resolveStaticElementSpec(opts: {
  readonly editor?: Editor;
  readonly el: ElementNode;
  readonly includeEditorAttrs?: boolean;
  readonly insideInline?: boolean;
  readonly kit?: StaticKit;
  readonly kitWithoutWrapSlots?: StaticKit;
  readonly nodeDeco?: { attrs: Record<string, string>; className?: string };
  readonly path: StaticPath;
  readonly presentationKit?: StaticKit;
  readonly skipEditOnlyRender?: boolean;
}): {
  readonly hasElementRenderer: boolean;
  readonly spec: DOMSpec;
} {
  const {
    el,
    includeEditorAttrs,
    insideInline = false,
    kit,
    kitWithoutWrapSlots,
    nodeDeco,
    presentationKit,
    skipEditOnlyRender = false,
  } = opts;
  const comp = kit ? staticComponents(kit.plugins).get(el.type) : undefined;
  const ownDraw = kit?.plugins.getFacet(domElementSpecFacet).get(el.type);
  const baseSpec: DOMSpec =
    skipEditOnlyRender &&
    isReactComponentLike(comp) &&
    !extractComponentDomSpec(comp) &&
    !presentationKit?.plugins.getFacet(domElementSpecFacet).has(el.type)
      ? { tag: 'div' }
      : (ownDraw?.renderer(el) ??
        defaultElementSpec(el, {
          includeEditorAttrs: includeEditorAttrs === true,
          insideInline,
          schema: kit?.schema,
        }));
  const injects = kitWithoutWrapSlots?.plugins.getFacet(injectFacet) ?? [];
  const injected = injects.reduce<DOMSpec>(
    (acc, change) => change(el, acc),
    baseSpec
  );
  const spec: DOMSpec = nodeDeco
    ? {
        ...injected,
        attrs: {
          ...injected.attrs,
          ...nodeDeco.attrs,
          ...(nodeDeco.className
            ? {
                class: injected.attrs?.class
                  ? `${injected.attrs.class} ${nodeDeco.className}`
                  : nodeDeco.className,
              }
            : {}),
        },
      }
    : injected;
  return { hasElementRenderer: Boolean(ownDraw), spec };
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
        if (Object.keys(safe).length) {
          target.style = { ...(target.style as object), ...safe };
        }
      }
    } else if (typeof v === 'string') {
      const safe = sanitizeUrlAttrValue(k, v);
      if (safe !== null) target[k] = safe;
    } else target[k] = v;
  }
}

const REACT_PROP_NAMES: Readonly<Record<string, string>> = {
  class: 'className',
  colspan: 'colSpan',
  contenteditable: 'contentEditable',
  for: 'htmlFor',
  readonly: 'readOnly',
  rowspan: 'rowSpan',
  tabindex: 'tabIndex',
};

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
      const key = REACT_PROP_NAMES[rawKey.toLowerCase()] ?? rawKey;
      if (isUnsafeReactAttr(key)) continue;
      if (key === 'style') {
        if (isUnsafeStyleAttr(val)) continue;
        const styles: Record<string, string> = {};
        for (const decl of val.split(';')) {
          const i = decl.indexOf(':');
          if (i <= 0) continue;
          const n = decl.slice(0, i).trim();
          if (isSafeObjectKey(n)) {
            styles[
              n.startsWith('--')
                ? n
                : n.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
            ] = decl.slice(i + 1).trim();
          }
        }
        out.style = styles;
      } else if (key === 'className') {
        out.className =
          typeof out.className === 'string' && out.className
            ? `${out.className} ${val}`
            : val;
      } else {
        const safe = sanitizeUrlAttrValue(rawKey, val);
        if (safe !== null) out[key] = safe;
      }
    }
  }
  if (className) {
    out.className =
      typeof out.className === 'string' && out.className
        ? `${out.className} ${className}`
        : className;
  }
  if (style && Object.keys(style).length) {
    const clean = sanitizeReactStyle(style);
    if (Object.keys(clean).length) {
      out.style = { ...(out.style as object), ...clean };
    }
  }
  return out;
}

export function validateStaticDocument(
  kit: StaticKit,
  doc: DocumentJSON,
  _fragment = false
) {
  if (!doc || !Array.isArray(doc.children)) {
    throw new EditorSchemaValidationError('Expected a document');
  }
  const { schema } = kit;
  const checkNode = (node: NodeJSON) => {
    const bad = schema.invalid(schema, node);
    if (bad.length > 0 && isElementNode(node)) {
      const missing = bad.filter((k) => !(k in node));
      if (missing.length > 0) {
        throw new EditorSchemaValidationError(
          `Element "${node.type}" missing required properties: ${missing.join(', ')}`
        );
      }
    }
    if (isElementNode(node)) {
      for (const child of node.children) checkNode(child);
    }
  };
  for (const child of doc.children) checkNode(child);
}

const HOOK_ERR_RE =
  /invalid hook call|resolveDispatcher|dispatcher\.use[A-Z]|reading 'use[A-Z]|must be used (?:inside|within)|Rendered (?:more|fewer) hooks|ReactCurrentDispatcher|Minified React error #(?:300|310|321)\b|react\.dev\/errors\/(?:300|310|321)\b/i;
const NULL_HOOK_RE =
  /(?:reading ['"]|property ['"]|evaluating ['"][^'"]*\.)use(?:[A-Z]\w*)?['"]/;

export const isReactHookContextError = (e: unknown): boolean =>
  e instanceof Error &&
  !(e instanceof ReferenceError) &&
  (HOOK_ERR_RE.test(e.message) ||
    (e instanceof TypeError &&
      e.message.includes('null') &&
      NULL_HOOK_RE.test(e.message)));

const REMOTE_MEDIA_TYPES =
  /*#__PURE__*/
  words('audio embed img image media_embed video');

export const isRemoteMediaElement = (el: ElementNode): string | null => {
  if (!REMOTE_MEDIA_TYPES.has(el.type)) return null;
  const raw =
    typeof el.url === 'string'
      ? el.url
      : typeof el.src === 'string'
        ? el.src
        : '';
  const trimmed = raw.trim();
  return /^(?:https?:|\/\/)/iu.test(trimmed) ? trimmed : null;
};

export function scopeStaticEditorToRoot(
  ed: Editor | undefined,
  targetRoot: string | undefined
): Editor | undefined {
  if (!ed) return ed;
  const norm = targetRoot && targetRoot.length > 0 ? targetRoot : 'main';
  if (norm === staticRootOf(ed)) return ed;
  const scoped = Object.create(ed) as Editor;
  ROOT_SCOPE.set(scoped, norm);
  return scoped;
}

const renderMemos = new WeakMap<
  Editor,
  WeakMap<NodeJSON, { deps: readonly unknown[]; result: StaticReactNode }>
>();
export const memoFor = (ed: Editor) => {
  let m = renderMemos.get(ed);
  if (!m) renderMemos.set(ed, (m = new WeakMap()));
  return m;
};

const prefixKeys = new WeakMap<
  NodeJSON,
  { previous: object | undefined; token: object }
>();
export const prefixKey = (node: NodeJSON, previous: object | undefined) => {
  const prior = prefixKeys.get(node);
  if (prior && prior.previous === previous) return prior.token;
  const token = {};
  prefixKeys.set(node, { previous, token });
  return token;
};

export function withDocumentRead<T>(
  source: Editor | undefined,
  read: () => T
): T {
  if (!source) return read();
  const desc = Object.getOwnPropertyDescriptor(source, 'state');
  if (!desc || !desc.configurable) {
    return read();
  }
  const trap = () => {
    throw new Error('Source editor accessed while a document view was reading');
  };
  Object.defineProperty(source, 'state', { configurable: true, get: trap });
  try {
    return read();
  } finally {
    Object.defineProperty(source, 'state', desc);
  }
}

export const staticSources = new WeakMap<Editor, Editor>();
const staticViews = new WeakMap<Editor, WeakMap<NodeJSON, Editor>>();

export function staticView(
  owner: Editor | undefined,
  doc: DocumentJSON,
  kit?: StaticKit
): Editor {
  const first = doc.children[0];
  if (!owner || !first || kit?.plugins !== owner.plugins) {
    return createStaticReadEditor(doc, kit);
  }
  let views = staticViews.get(owner);
  if (!views) staticViews.set(owner, (views = new WeakMap()));
  const prev = views.get(first);
  if (prev) {
    const v = readEditorDoc(prev);
    if (
      v.records === doc.records &&
      v.meta === doc.meta &&
      v.roots === doc.roots &&
      v.children.length === doc.children.length &&
      v.children.every((n, i) => n === doc.children[i])
    ) {
      return prev;
    }
  }
  const view = createStaticReadEditor(doc, kit, 'main');
  views.set(first, view);
  return view;
}

export function createStaticNodeKeyResolver() {
  const keys = new WeakMap<object, NodeKey>();
  let next = 0;
  const alloc = () => `static_${(next += 1)}` as NodeKey;
  return (node: unknown): NodeKey => {
    if (!node || typeof node !== 'object') return alloc();
    const cached = keys.get(node);
    if (cached) return cached;
    const key = (
      'id' in node && typeof node.id === 'string' && node.id ? node.id : alloc()
    ) as NodeKey;
    keys.set(node, key);
    return key;
  };
}

export function createStaticReadEditor(
  doc: DocumentJSON,
  kit?: StaticKit,
  rootName = 'main'
): Editor {
  const effectiveKit = kit ?? emptyStaticCompilation();
  const initialValue: DocumentJSON =
    doc.children.length > 0
      ? doc
      : { ...doc, children: [{ children: [{ text: '' }], type: 'paragraph' }] };
  const editor = createEditor({
    history: false,
    initialValue,
    plugins: effectiveKit.plugins.input,
    readOnly: true,
  });
  if (rootName !== 'main') ROOT_SCOPE.set(editor, rootName);
  return editor;
}
