import { getNodeAt, isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import type { Plugin } from '../core/facet';
import {
  componentFacet,
  type DOMElementSpecHint,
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
import {
  persistedFieldKey,
  readPersistedStateField,
} from '../core/persistence';
import { type CompiledPlugins, compilePlugins, isPlugin } from '../core/plugin';
import { isPluginNode } from '../core/plugin-core';
import { registerStaticStoreOwner } from '../core/plugin-stores';
import type { EditorState, ReadState } from '../core/read-state';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  extractComponentDomSpec,
  isReactComponentLike,
  isUnsafeReactAttr,
  isUnsafeStyleAttr,
  RESERVED_EDITOR_HOST_ATTRS,
  SAFE_ATTR_NAME_RE,
  sanitizeReactStyle,
  sanitizeUrlAttrValue,
} from '../core/render-spec';
import { words } from '../core/render-values';
import {
  type CompiledSchema,
  compileSchema,
  EditorSchemaValidationError,
  type SchemaIdentityConfig,
} from '../core/schema';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
} from '../core/types';
import { collectSchemaContributions } from '../core/validate';
import type { StaticReactNode } from './types';

export interface StaticKit {
  readonly explicitSchemaConfig?: SchemaIdentityConfig;
  readonly plugins: CompiledPlugins;
  readonly schema: CompiledSchema;
}

export const isLiveEditor = (s: unknown): s is Editor =>
  Boolean(
    s &&
    typeof s === 'object' &&
    !Array.isArray(s) &&
    '~state' in s &&
    'state' in s
  );

export const readEditorDoc = (ed: Editor): DocumentValue =>
  ed['~state'].destroyed ? { children: [] } : ed['~state'].doc;

export const readDocRootNodes = (
  doc: DocumentValue,
  root?: string
): readonly Descendant[] =>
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
): readonly Descendant[] => {
  const s = ed['~state'];
  if (s.destroyed) return [];
  const norm =
    root === undefined
      ? s.root === 'main'
        ? undefined
        : s.root
      : root === 'main'
        ? undefined
        : root;
  return readDocRootNodes(s.doc, norm);
};

export const readEditorNodeAt = (
  ed: Editor,
  path: Path,
  root?: string
): Descendant | null => getNodeAt(readEditorRootNodes(ed, root), path);

export const readEditorNodeKey = (
  ed: Editor,
  node: Descendant
): NodeKey | undefined =>
  !ed['~state'].destroyed ? ed['~state'].getNodeKey?.(node) : undefined;

const KIT_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, StaticKit>();

export const staticKitFromEditor = (editor: Editor): StaticKit => {
  const { plugins, schema } = editor.state;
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
  getFacet: <T>(token: {
    readonly combine: (values: readonly any[]) => T;
  }): T =>
    overrides.has(token)
      ? (overrides.get(token) as T)
      : plugins.getFacet(token),
});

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
  return {
    ...(schema ? { explicitSchemaConfig: schema } : {}),
    plugins: compiled,
    schema: compileSchema(inputs.defs, inputs.schemaConfig),
  };
}

let emptyStaticCompilationCache: StaticKit | undefined;
export const emptyStaticCompilation = (): StaticKit =>
  (emptyStaticCompilationCache ??= compileStaticKit([]));

const COMP_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, ReadonlyMap<string, unknown>>();

export function staticComponents(
  plugins: CompiledPlugins
): ReadonlyMap<string, unknown> {
  const cached = COMP_CACHE.get(plugins);
  if (cached) return cached;
  const base = plugins.getFacet(componentFacet);
  let merged: Map<string, unknown> | undefined;
  for (const [token, vals] of plugins.facetValues) {
    const k =
      token.name === NODE_VIEW_FACET_NAME
        ? 'type'
        : token.name === MARK_VIEW_FACET_NAME
          ? 'mark'
          : null;
    if (!k) continue;
    for (const e of vals as ReadonlyArray<Record<string, unknown>>) {
      if (typeof e?.[k] === 'string' && e.component !== undefined) {
        (merged ??= new Map()).set(e[k], e.component);
      }
    }
  }
  const result: ReadonlyMap<string, unknown> = merged
    ? new Map([...merged, ...base])
    : base;
  COMP_CACHE.set(plugins, result);
  return result;
}

export function staticRender(
  plugins: CompiledPlugins,
  key: string
): Record<string, unknown> {
  if (editOnly(plugins.getFacet(editOnlyFacet), key, 'render')) return {};
  const optRender = plugins.pluginOptions.get(key)?.render;
  const base =
    optRender && typeof optRender === 'object'
      ? (optRender as Record<string, unknown>)
      : undefined;
  let ext: Record<string, unknown> | undefined;
  for (const [token, vals] of plugins.facetValues) {
    if (token.name !== REACT_RENDER_FACET_NAME) continue;
    for (const e of vals as ReadonlyArray<{
      pluginKey?: string;
      render?: Record<string, unknown>;
    }>) {
      if (e?.pluginKey === key && e.render && typeof e.render === 'object') {
        Object.assign((ext ??= {}), e.render);
      }
    }
  }
  return base || ext ? { ...base, ...ext } : {};
}

interface PresTrieNode {
  kit?: StaticKit;
  next?: WeakMap<object, PresTrieNode>;
}

const PRES_TRIE_ROOT: PresTrieNode = {};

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
    else if (item && (isPlugin(item) || isPluginNode(item))) flat.push(item);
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
  const presInjects = presKit.plugins.getFacet(injectFacet);
  const presKeys = new Set(presInjects.map((e) => e.pluginKey));
  const slots = new Map(baseKit.plugins.getFacet(slotFacet));
  for (const [name, list] of presKit.plugins.getFacet(slotFacet)) {
    const ks = new Set(list.map((e) => e.pluginKey));
    slots.set(name, [
      ...(slots.get(name) ?? []).filter((e) => !ks.has(e.pluginKey)),
      ...list,
    ]);
  }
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
          [
            ...baseKit.plugins.getFacet(domLeafSpecFacet),
            ...presKit.plugins.getFacet(domLeafSpecFacet),
          ],
        ],
        [
          injectFacet,
          [
            ...baseKit.plugins
              .getFacet(injectFacet)
              .filter((e) => !presKeys.has(e.pluginKey)),
            ...presInjects,
          ],
        ],
        [slotFacet, slots],
      ])
    ),
  };
}

export function stripEditOnlyInjects(
  kit: StaticKit | undefined
): StaticKit | undefined {
  if (!kit) return kit;
  const injects = kit.plugins.getFacet(injectFacet);
  if (!injects.length) return kit;
  const eo = kit.plugins.getFacet(editOnlyFacet);
  const filtered = injects.filter((e) => !editOnly(eo, e.pluginKey, 'inject'));
  return filtered.length === injects.length
    ? kit
    : {
        ...kit,
        plugins: overrideFacets(
          kit.plugins,
          new Map([[injectFacet, filtered]])
        ),
      };
}

export function stripWrapNodeChildrenSlot(
  kit: StaticKit | undefined
): StaticKit | undefined {
  if (!kit) return undefined;
  const slots = kit.plugins.getFacet(slotFacet);
  if (!slots.has('wrapNodeChildren')) return kit;
  const next = new Map(slots);
  next.delete('wrapNodeChildren');
  return {
    ...kit,
    plugins: overrideFacets(kit.plugins, new Map([[slotFacet, next]])),
  };
}

/** Single element-spec resolver delegating directly to Layer 0 `core/render-spec.ts`. */
export function resolveStaticElementSpec(opts: {
  readonly editor?: Editor;
  readonly el: ElementNode;
  readonly includeEditorAttrs?: boolean;
  readonly insideInline?: boolean;
  readonly kit?: StaticKit;
  readonly kitWithoutWrapSlots?: StaticKit;
  readonly nodeDeco?: { attrs: Record<string, string>; className?: string };
  readonly path: Path;
  readonly presentationKit?: StaticKit;
  readonly skipEditOnlyRender?: boolean;
}): {
  readonly kitElementFn:
    | ((el: ElementNode, path: Path) => DOMElementSpecHint | null | undefined)
    | undefined;
  readonly spec: DOMElementSpecHint;
} {
  const {
    editor,
    el,
    includeEditorAttrs,
    insideInline = false,
    kit,
    kitWithoutWrapSlots,
    nodeDeco,
    path,
    presentationKit,
    skipEditOnlyRender = false,
  } = opts;
  const comp = kit ? staticComponents(kit.plugins).get(el.type) : undefined;
  const kitElementFn =
    skipEditOnlyRender &&
    kit &&
    editOnly(kit.plugins.getFacet(editOnlyFacet), el.type, 'render')
      ? undefined
      : kit?.plugins.getFacet(domElementSpecFacet).get(el.type);
  const baseSpec =
    skipEditOnlyRender &&
    isReactComponentLike(comp) &&
    !extractComponentDomSpec(comp) &&
    !presentationKit?.plugins.getFacet(domElementSpecFacet).has(el.type)
      ? { tag: 'div' }
      : (kitElementFn?.(el, path) ??
        defaultElementSpec(el, {
          includeEditorAttrs: includeEditorAttrs === true,
          insideInline,
          schema: kit?.schema,
        }));
  const injected =
    kitWithoutWrapSlots &&
    kitWithoutWrapSlots.plugins.getFacet(injectFacet).length > 0
      ? applyInjectsToSpec(
          baseSpec,
          el,
          path,
          kitWithoutWrapSlots.plugins,
          kitWithoutWrapSlots.schema,
          editor
        )
      : baseSpec;
  const spec = nodeDeco
    ? {
        ...injected,
        attrs: { ...injected.attrs, ...nodeDeco.attrs },
        ...(nodeDeco.className
          ? {
              className: injected.className
                ? `${injected.className} ${nodeDeco.className}`
                : nodeDeco.className,
            }
          : {}),
      }
    : injected;
  return { kitElementFn, spec };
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
  doc: DocumentValue,
  fragment = false
) {
  if (!doc) throw new EditorSchemaValidationError('Expected a document');
  const { schema } = kit;
  if (fragment) {
    schema.assertFragment(doc.children);
    return;
  }
  schema.assertDocument(doc);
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
  if (kit.explicitSchemaConfig?.root) {
    for (const node of doc.children) {
      if (isElementNode(node) && !schema.allowsElementType('root', node.type)) {
        throw new EditorSchemaValidationError(
          `primary root cannot contain "${node.type}"`
        );
      }
    }
  }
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

const frozenState = (state: ReadState): EditorState => {
  const { editor: _ed, ...clean } = state;
  const frozen: ReadState = Object.freeze(clean);
  return Object.freeze({ ...frozen, '~state': frozen });
};

export function scopeStaticEditorToRoot(
  ed: Editor | undefined,
  targetRoot: string | undefined
): Editor | undefined {
  if (!ed) return ed;
  const norm = targetRoot && targetRoot.length > 0 ? targetRoot : 'main';
  if (norm === (ed?.state?.root ?? 'main')) return ed;
  const root = norm === 'main' ? undefined : norm;
  const target: Record<string, unknown> = { ...ed };
  const build = (): ReadState =>
    root !== undefined ? { ...ed['~state'], root } : ed['~state'];
  Object.defineProperties(target, {
    state: {
      configurable: true,
      enumerable: false,
      get: () => frozenState(build()),
    },
    '~state': { configurable: true, enumerable: false, get: build },
  });
  return target as unknown as Editor;
}

const renderMemos = new WeakMap<
  Editor,
  WeakMap<Descendant, { deps: readonly unknown[]; result: StaticReactNode }>
>();
export const memoFor = (ed: Editor) => {
  let m = renderMemos.get(ed);
  if (!m) renderMemos.set(ed, (m = new WeakMap()));
  return m;
};

const prefixKeys = new WeakMap<
  Descendant,
  { previous: object | undefined; token: object }
>();
export const prefixKey = (node: Descendant, previous: object | undefined) => {
  const prior = prefixKeys.get(node);
  if (prior && prior.previous === previous) return prior.token;
  const token = {};
  prefixKeys.set(node, { previous, token });
  return token;
};

export function withDocumentRead<T>(source: Editor | undefined, read: () => T) {
  if (!source) return read();
  const saved: Array<readonly [string, PropertyDescriptor]> = [];
  for (const k of ['state', '~state'] as const) {
    const d = Object.getOwnPropertyDescriptor(source, k);
    if (!d) {
      if (k === 'state') {
        throw new Error(
          'Cannot guard source reads while a document view was reading'
        );
      }
      continue;
    }
    if (!d.configurable) {
      throw new Error(
        'Cannot guard source reads while a document view was reading'
      );
    }
    saved.push([k, d]);
  }
  const trap = () => {
    throw new Error('Source editor accessed while a document view was reading');
  };
  for (const [k] of saved) {
    Object.defineProperty(source, k, { configurable: true, get: trap });
  }
  try {
    return read();
  } finally {
    for (const [k, d] of saved) Object.defineProperty(source, k, d);
  }
}

export const staticSources = new WeakMap<Editor, Editor>();
const staticViews = new WeakMap<Editor, WeakMap<Descendant, Editor>>();

export function staticView(
  owner: Editor | undefined,
  doc: DocumentValue,
  kit?: StaticKit
): Editor {
  const first = doc.children[0];
  if (!owner || !first || kit?.plugins !== owner.state.plugins) {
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
  const view = createStaticReadEditor(doc, kit, 'main', owner);
  views.set(first, view);
  return view;
}

export function createStaticNodeKeyResolver() {
  const keys = new WeakMap<object, NodeKey>();
  let next = 0;
  const alloc = () => `static_${(next += 1)}`;
  return (node: unknown): NodeKey => {
    if (!node || typeof node !== 'object') return alloc();
    const cached = keys.get(node);
    if (cached) return cached;
    const key =
      'id' in node && typeof node.id === 'string' && node.id
        ? node.id
        : alloc();
    keys.set(node, key);
    return key;
  };
}

export function createStaticReadEditor(
  doc: DocumentValue,
  kit?: StaticKit,
  rootName = 'main',
  owner?: Editor
): Editor {
  const effectiveKit = kit ?? emptyStaticCompilation();
  const nodeKey = createStaticNodeKeyResolver();
  const obj: Record<string, unknown> = {
    destroy: () => {},
    getPort: (token: Parameters<Editor['getPort']>[0]) =>
      owner?.getPort?.(token),
    getSession: () => ({ selection: null, storedMarks: null, valueRef: doc }),
    key: (target: unknown) =>
      nodeKey(
        Array.isArray(target)
          ? getNodeAt(readDocRootNodes(doc, rootName), target as Path)
          : target
      ),
    subscribe: () => () => {},
    subscribeCommit: () => () => {},
  };
  const readState: ReadState = {
    destroyed: false,
    doc,
    docVersion: 0,
    getFacet: effectiveKit.plugins.getFacet,
    getField: (field) => {
      const k = persistedFieldKey(field);
      return k ? readPersistedStateField(doc, k, field) : field.initial();
    },
    getNodeKey: nodeKey,
    isProjected: false,
    plugins: effectiveKit.plugins,
    readOnly: true,
    root: rootName === 'main' ? undefined : rootName,
    schema: effectiveKit.schema,
    selection: null,
    selectionVersion: 0,
    storedMarks: null,
    version: 0,
  };
  Object.defineProperties(obj, {
    state: {
      configurable: true,
      enumerable: false,
      value: frozenState(readState),
    },
    '~state': { configurable: true, enumerable: false, value: readState },
  });
  if (owner) registerStaticStoreOwner(obj, owner);
  return obj as unknown as Editor;
}
