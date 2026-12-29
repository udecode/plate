import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../../authored/projection';
import {
  type CompiledPlugins,
  type CompiledSchema,
  compilePlugins,
  compileSchema,
  type Descendant,
  type Editor,
  EditorSchemaValidationError,
  type ElementNode,
  getPluginStore,
  isElementNode,
  isTextNode,
  type Plugin,
  pluginElementType,
  type PluginFormatRegistry,
  schemaFacet,
  type SchemaIdentityConfig,
  type TextNode,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { normalizeElementChildren } from '../../core/schema';
import { collectSchemaContributions } from '../../core/validate';
import {
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  type FormatProjection,
} from '../../interchange/conversion-laws';
import { startingPluginState } from '../../interchange/plugin-state';
import { deepFreeze } from '../diagnostics';
import type {
  EditorDocumentValue,
  MarkdownDiagnostic,
  MarkdownPluginReference,
} from '../types';

export const UNLANDED_PARAGRAPH_TYPE = '__markdown_unlanded_paragraph__';

export type PropertySpec = Readonly<{
  default?: unknown;
  item?: PropertySpec;
  kind: string;
  omitDefault?: boolean;
  required?: boolean;
  role?: string;
  validate?: (value: unknown) => boolean;
  values?: readonly string[];
}>;

type SchemaRepair = Readonly<{
  code: string;
  impact: 'lossless' | 'lossy';
  inputs: readonly unknown[];
  message: string;
  outputs: readonly unknown[];
  owner: 'document' | 'grammar' | 'property' | 'representation';
}>;

export type MarkdownKit = Readonly<{
  aliases: ReadonlyMap<string, string>;
  plugins: CompiledPlugins;
  schema: CompiledSchema;
  schemaConfig?: SchemaIdentityConfig;
}>;

const BLOCK_CONTAINERS = new Set(
  'blockquote callout column columnGroup details footnoteDefinition table tableCell tableRow'.split(
    ' '
  )
);
const IMPLICIT: Readonly<Record<string, readonly [string, string, boolean]>> = {
  column: ['columnGroup', 'column', false],
  detailsSummary: ['details', 'summary', true],
  summary: ['details', 'summary', true],
  tableCell: ['table', 'tableCell', false],
  tableRow: ['table', 'tableRow', false],
};
const LIST_PROPS: Readonly<Record<string, PropertySpec>> = {
  checked: { kind: 'boolean' },
  indent: { kind: 'number' },
  listId: { kind: 'string' },
  listRestart: { kind: 'number' },
  listStart: { kind: 'number' },
  listStyle: { kind: 'string' },
  listType: { kind: 'enum', values: ['bulleted', 'numbered', 'task'] },
};

export const resolveTargetKey = (t: unknown): string | undefined => {
  if (typeof t === 'string') return t;
  if (!t || typeof t !== 'object') return undefined;
  const r = t as {
    handle?: { key?: string; name?: string };
    key?: string;
    name?: string;
  };
  return r.key || r.name || r.handle?.key || r.handle?.name;
};

const sameMarks = (a: TextNode, b: TextNode) => {
  const ak = Object.keys(a);
  return (
    ak.length === Object.keys(b).length &&
    ak.every((k) => k === 'text' || Object.is(a[k], b[k]))
  );
};
const textsIn = (n: Descendant): Descendant[] =>
  isTextNode(n) ? (n.text ? [n] : []) : n.children.flatMap(textsIn);

export const augmentPlugins = (kit: MarkdownKit): Set<string> => {
  const keys = new Set<string>(kit.plugins.pluginKeys);
  if (
    !kit.plugins.disabledPluginKeys?.includes('paragraph') &&
    ![...keys].some(
      (k) => k !== 'paragraph' && kit.aliases.get(k) === 'paragraph'
    )
  ) {
    keys.add('paragraph');
  }
  if (keys.has('table')) keys.add('tableRow').add('tableCell');
  if (keys.has('details')) keys.add('detailsSummary');
  if (keys.has('columnGroup')) keys.add('column');
  return keys;
};

export const buildRegistry = (
  kit: MarkdownKit,
  active: ReadonlySet<string>
): PluginFormatRegistry => ({
  has: (k: string) => active.has(k),
  type: (key: string): string | undefined => {
    if (!active.has(key) || kit.plugins.disabledPluginKeys?.includes(key)) {
      return undefined;
    }
    const optsType = kit.plugins.pluginOptions.get(key)?.type;
    if (kit.aliases.get(key)) return kit.aliases.get(key);
    if (typeof optsType === 'string' && optsType) return optsType;
    if (!kit.plugins.pluginKeys.has(key)) {
      if (key === 'paragraph') return 'paragraph';
      const imp = IMPLICIT[key];
      return imp && kit.plugins.pluginKeys.has(imp[0]) ? imp[1] : undefined;
    }
    if (kit.schema.element(key)) return key;
    if (key === 'detailsSummary' && kit.schema.element('summary')) {
      return 'summary';
    }
    if (key === 'footnote' && kit.schema.element('footnoteReference')) {
      return 'footnoteReference';
    }
    return undefined;
  },
});

export const createSchemaView = (
  kit: MarkdownKit,
  active: ReadonlySet<string>,
  registry: PluginFormatRegistry,
  fallbackMath = false
) => {
  const { schema: s, schemaConfig } = kit;
  const listOpts = kit.plugins.pluginOptions.get('list')?.targetPlugins;
  const listTargets = kit.plugins.pluginKeys.has('list')
    ? new Set([
        ...(Array.isArray(listOpts)
          ? (listOpts as unknown[]).flatMap((p) => {
              const n = resolveTargetKey(p);
              return n ? [registry.type(n) ?? n] : [];
            })
          : [registry.type('paragraph') ?? 'paragraph']),
        ...(kit.plugins.pluginKeys.has('image')
          ? [registry.type('image') ?? 'image']
          : []),
      ])
    : null;
  const summaryType = active.has('detailsSummary')
    ? (registry.type('detailsSummary') ?? 'summary')
    : undefined;

  const element = (type: string) => {
    const raw = s.element(type) as
      | {
          behavior?: { inline?: boolean; void?: boolean };
          content?: { expression?: unknown; min?: number };
        }
      | undefined;
    if (!raw) {
      if (fallbackMath && (type === 'equation' || type === 'inlineEquation')) {
        return {
          behavior: {
            inline: type === 'inlineEquation',
            object: false,
            void: true,
          },
          content: { allowsText: false },
        };
      }
      const imp = IMPLICIT[type];
      return type === 'paragraph' || (imp && s.element(imp[0]))
        ? {
            behavior: { inline: false, object: false, void: false },
            content: { allowsText: type === 'paragraph' ? true : imp[2] },
          }
        : undefined;
    }
    const expr =
      typeof raw.content?.expression === 'string'
        ? raw.content.expression
        : undefined;
    return {
      behavior: {
        inline: Boolean(raw.behavior?.inline),
        object: Boolean(s.isObject(type)),
        void: Boolean(raw.behavior?.void),
      },
      content: {
        allowsText:
          !(raw.content?.expression !== undefined && s.isBlockContent(type)) &&
          !BLOCK_CONTAINERS.has(type) &&
          !(expr && /(?:block|column|tableRow|tableCell)/.test(expr)),
      },
    };
  };

  const property = (q: {
    key: string;
    placement: 'element' | 'text';
    type?: string;
  }) => {
    const direct = s.property(q) as
      | (Record<string, unknown> & {
          id?: string;
          owner?: string;
          role?: string;
          value?: Record<string, unknown>;
        })
      | null
      | undefined;
    const fb =
      q.placement !== 'element'
        ? undefined
        : listTargets &&
            (!q.type || listTargets.has(q.type)) &&
            LIST_PROPS[q.key]
          ? { owner: 'list', value: LIST_PROPS[q.key] }
          : q.key === 'level' && summaryType && q.type === summaryType
            ? { owner: 'detailsSummary', value: { kind: 'number' } }
            : undefined;
    if (!direct || typeof direct !== 'object') {
      return fb
        ? {
            id: `${fb.owner}:element:${q.key}`,
            owner: fb.owner,
            role: 'property',
            value: fb.value,
          }
        : undefined;
    }
    const own =
      direct.owner && direct.owner !== 'schema'
        ? direct.owner
        : (fb?.owner ?? 'schema');
    const dv = direct.value ?? {};
    return {
      id:
        direct.id && direct.owner && direct.owner !== 'schema'
          ? direct.id
          : `${own}:${q.placement}:${q.key}`,
      owner: own,
      role:
        typeof direct.role === 'string'
          ? direct.role
          : q.placement === 'text'
            ? 'mark'
            : 'property',
      value: {
        ...fb?.value,
        ...direct,
        ...dv,
        kind:
          typeof dv.kind === 'string'
            ? dv.kind
            : typeof direct.kind === 'string'
              ? direct.kind
              : (fb?.value.kind ?? 'string'),
      } as PropertySpec,
    };
  };

  const isInline = (n: Descendant) =>
    isElementNode(n) &&
    (s.isInline(n) || (fallbackMath && n.type === 'inlineEquation'));
  const hasImplicit = (nodes: readonly Descendant[]): boolean =>
    nodes.some(
      (n) =>
        isElementNode(n) &&
        ((n.type !== 'paragraph' && !s.nodes.has(n.type)) ||
          hasImplicit(n.children))
    );

  const createDefaultChild = (opts?: {
    at?: readonly number[];
  }): ElementNode | null => {
    type Slot = {
      element?: { key?: string; spec?: { node?: { type?: string } } };
      properties?: Record<string, unknown>;
      type?: string;
    };
    const rootCfg = (
      schemaConfig as
        | {
            root?: {
              default?: Slot;
              defaultType?: string;
              prefix?: readonly Slot[];
              remainder?: { default?: Slot };
            };
          }
        | undefined
    )?.root;
    const rc = s.rootConstraint as
      | { prefix?: readonly Slot[]; remainderDefault?: Slot }
      | undefined;
    const slot = (rc?.prefix ?? rootCfg?.prefix)?.[opts?.at?.[0] ?? 0];
    const rem =
      rc?.remainderDefault ?? rootCfg?.remainder?.default ?? rootCfg?.default;
    const slotType =
      slot?.type ?? slot?.element?.spec?.node?.type ?? slot?.element?.key;
    if (slotType) {
      return { ...slot?.properties, children: [{ text: '' }], type: slotType };
    }
    if (rem?.type) {
      return { ...rem.properties, children: [{ text: '' }], type: rem.type };
    }
    if (rootCfg?.defaultType) {
      return { children: [{ text: '' }], type: rootCfg.defaultType };
    }
    const ch = s.createDefaultChild('root');
    return isElementNode(ch) ? ch : null;
  };

  const defaultChildFor = (type: string): Descendant => {
    const raw = s.createDefaultChild(type);
    const col = {
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
      type: 'column',
    };
    if (isElementNode(raw)) {
      return raw.type === 'column' && !raw.children.some(isElementNode)
        ? col
        : raw;
    }
    return type === 'columnGroup'
      ? col
      : { children: [{ text: '' }], type: 'paragraph' };
  };

  const fitNode = (
    node: Descendant,
    path: readonly number[],
    repairs: SchemaRepair[]
  ): Descendant => {
    if (!isElementNode(node)) return node;
    const el = element(node.type);
    const pushR = (
      code: string,
      message: string,
      impact: 'lossless' | 'lossy' = 'lossless'
    ) =>
      repairs.push({
        code,
        impact,
        inputs: [{ path, root: 'main' }],
        message,
        outputs: [{ path, root: 'main' }],
        owner: 'grammar',
      });
    let children = node.children.map((c, i) =>
      fitNode(c, [...path, i], repairs)
    );
    if (el?.behavior.void) {
      return { ...node, children: children.length ? children : [{ text: '' }] };
    }
    const expectsBlocks = !!el && !el.behavior.inline && !el.content.allowsText;
    if (!expectsBlocks) {
      if (el) {
        const bad = children.find(
          (c) =>
            isElementNode(c) &&
            s.nodes.has(node.type) &&
            s.nodes.has(c.type) &&
            !s.allowsElementType(node.type, c.type)
        );
        if (bad && isElementNode(bad)) {
          children = children.flatMap((c) =>
            isElementNode(c) &&
            s.nodes.has(node.type) &&
            s.nodes.has(c.type) &&
            !s.allowsElementType(node.type, c.type)
              ? textsIn(c)
              : [c]
          );
          pushR(
            'unwrap-child',
            `"${node.type}" cannot contain "${bad.type}", so only its text was kept.`,
            'lossy'
          );
        }
        if (
          children.some(
            (c, i) =>
              isTextNode(children[i - 1]) &&
              isTextNode(c) &&
              sameMarks(children[i - 1] as TextNode, c)
          )
        ) {
          pushR('merge-text', 'Merged adjacent text nodes.');
        }
      }
      if (!el?.behavior.inline) {
        return { ...node, children: normalizeElementChildren(children, s) };
      }
      const merged: Descendant[] = [];
      for (const c of children.length ? children : [{ text: '' }]) {
        const p = merged.at(-1);
        if (isTextNode(p) && isTextNode(c) && sameMarks(p, c)) {
          merged[merged.length - 1] = { ...p, text: p.text + c.text };
        } else merged.push(c);
      }
      return { ...node, children: merged };
    }
    const ok = (c: Descendant) =>
      isElementNode(c) && s.allowsElementType(node.type, c.type);
    if (!children.every(ok)) {
      const def = defaultChildFor(node.type);
      const wType = isElementNode(def) ? def.type : 'paragraph';
      const wText = element(wType)?.content.allowsText !== false;
      const out: Descendant[] = [];
      let pend: Descendant[] = [];
      let wrappedAny = false;
      const flush = () => {
        if (!pend.length) return;
        let wrapped: Descendant[] = [...pend];
        if (wText && pend.every((x) => isTextNode(x) || isInline(x))) {
          wrapped = [
            { children: normalizeElementChildren(pend, s), type: wType },
          ];
        } else if (!wText) {
          const blks: Descendant[] = [];
          let run: Descendant[] = [];
          for (const x of [...pend, null]) {
            if (x && (isTextNode(x) || isInline(x))) run.push(x);
            else {
              if (run.length) {
                blks.push({
                  children: normalizeElementChildren(run, s),
                  type: 'paragraph',
                });
                run = [];
              }
              if (x) blks.push(x);
            }
          }
          if (
            blks.every(
              (b) => isElementNode(b) && s.allowsElementType(wType, b.type)
            )
          ) {
            wrapped = [{ children: blks, type: wType }];
          }
        }
        wrappedAny ||=
          wrapped.length !== pend.length ||
          wrapped.some((x, i) => x !== pend[i]);
        out.push(...wrapped);
        pend = [];
      };
      for (const c of children) {
        if (ok(c)) {
          flush();
          out.push(c);
        } else pend.push(c);
      }
      flush();
      if (wrappedAny) {
        pushR(
          'wrap-child',
          `Wrapped disallowed children inside ${node.type} into ${wType}.`
        );
      }
      children = out;
    }
    const rawEl = s.element(node.type) as
      | { content?: { expression?: string; min?: number } }
      | undefined;
    const min =
      rawEl?.content?.min ??
      (node.type === 'columnGroup'
        ? 2
        : rawEl?.content?.expression?.endsWith('+')
          ? 1
          : 0);
    if (children.length < min) {
      children = [
        ...children,
        ...Array.from({ length: min - children.length }, () =>
          defaultChildFor(node.type)
        ),
      ];
      pushR('content-min', `Padded ${node.type} to minimum ${min} children.`);
    }
    return { ...node, children };
  };

  const fitDocumentWithReport = (doc: EditorDocumentValue) => {
    const repairs: SchemaRepair[] = [];
    let children = doc.children
      .filter(isElementNode)
      .map((c, i) => fitNode(c, [i], repairs)) as ElementNode[];
    const r = (
      schemaConfig as
        | {
            root?: {
              allowed?: { kind?: string; type?: string };
              element?: unknown;
              kind?: string;
              type?: string;
            };
          }
        | undefined
    )?.root;
    const wrap =
      r && (r.kind === 'element' || r.kind === 'type')
        ? (r.type ?? resolveTargetKey(r.element)) || null
        : r?.allowed &&
            (r.allowed.kind === 'element' || r.allowed.kind === 'type') &&
            typeof r.allowed.type === 'string'
          ? r.allowed.type
          : null;
    if (
      wrap &&
      children.some((c) => c.type !== wrap) &&
      children.every(
        (c) => c.type === wrap || s.allowsElementType(wrap, c.type)
      )
    ) {
      const wrapped: ElementNode[] = [];
      let pend: ElementNode[] = [];
      for (const c of [...children, null]) {
        if (c && c.type !== wrap) pend.push(c);
        else {
          if (pend.length) {
            wrapped.push({ children: pend, type: wrap });
            pend = [];
          }
          if (c) wrapped.push(c);
        }
      }
      children = wrapped;
    }
    if (!children.length) {
      const def = createDefaultChild({ at: [0] });
      if (def) children = [def];
    }
    return { document: deepFreeze({ ...doc, children }), repairs };
  };

  const checkNodes = (nodes: readonly Descendant[], checkProps: boolean) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      if (!element(n.type)) {
        throw new EditorSchemaValidationError(
          `Unknown element type "${n.type}".`
        );
      }
      if (checkProps && s.validateNodeProps && !s.validateNodeProps(n)) {
        throw new EditorSchemaValidationError(
          `Invalid node properties on "${n.type}".`
        );
      }
      if (!checkProps && n.type === 'columnGroup' && n.children.length < 2) {
        throw new EditorSchemaValidationError(
          'Element "columnGroup" requires at least 2 "column" children.'
        );
      }
      checkNodes(n.children, checkProps);
    }
  };

  return {
    allowsElementType: (p: string, c: string) => s.allowsElementType(p, c),
    assertDocument: (doc: EditorDocumentValue) => {
      if (!doc || !Array.isArray(doc.children)) {
        throw new EditorSchemaValidationError(
          'Document must have a children array.'
        );
      }
      if (s.nodes.size > 0) {
        checkNodes(doc.children, true);
        s.assertDocument(
          doc,
          hasImplicit(doc.children) ? { unknown: 'preserve' } : undefined
        );
      }
    },
    assertFragment: (nodes: readonly Descendant[]) => {
      if (!Array.isArray(nodes)) {
        throw new EditorSchemaValidationError('Fragment must be an array.');
      }
      if (s.nodes.size > 0) {
        checkNodes(nodes, false);
        if (!hasImplicit(nodes)) s.assertFragment(nodes);
      }
    },
    createDefaultChild,
    element,
    fitBlock: (b: Descendant) => deepFreeze(fitNode(b, [0], []) as ElementNode),
    fitDocument: (d: { children: readonly Descendant[] }) =>
      fitDocumentWithReport(d).document,
    fitDocumentWithReport,
    isBlock: (n: Descendant) =>
      isElementNode(n) &&
      ((fallbackMath && n.type === 'equation') ||
        (!(fallbackMath && n.type === 'inlineEquation') && s.isBlock(n.type))),
    isInline,
    isVoid: (n: Descendant) =>
      isElementNode(n) &&
      (s.isVoid(n) ||
        (fallbackMath &&
          (n.type === 'equation' || n.type === 'inlineEquation'))),
    property,
  };
};

export type SchemaFacetView = ReturnType<typeof createSchemaView>;

export const getClipboardUnwrapTypes = (
  editor: Editor | undefined,
  kit: MarkdownKit
): ReadonlySet<string> => {
  const types = new Set<string>();
  const boardType = editor ? pluginElementType(editor, 'board') : 'board';
  const allowed = (
    boardType
      ? (kit.schema.element(boardType) as {
          contentRoots?: {
            shapes?: {
              content?: {
                allowed?: { kind?: string; types?: readonly string[] };
              };
            };
          };
        })
      : undefined
  )?.contentRoots?.shapes?.content?.allowed;
  if (allowed?.kind === 'types' && Array.isArray(allowed.types)) {
    for (const t of allowed.types) types.add(t);
  }
  const targets = (
    kit.plugins.pluginOptions.get('board') as
      | { targetPlugins?: readonly unknown[] }
      | undefined
  )?.targetPlugins;
  if (editor && Array.isArray(targets)) {
    for (const target of targets) {
      const name = resolveTargetKey(target);
      const t =
        name && kit.plugins.pluginKeys.has(name)
          ? pluginElementType(editor, name)
          : undefined;
      if (t) types.add(t);
    }
  }
  return types;
};

const EMPTY_PLUGIN_STATE: Readonly<Record<string, unknown>> = Object.freeze({});

export const readPluginRuntimeState = (
  editor: Editor | undefined,
  kit: MarkdownKit,
  key: string
): unknown =>
  !kit.plugins.pluginKeys.has(key)
    ? EMPTY_PLUGIN_STATE
    : editor
      ? getPluginStore(editor, key).get()
      : startingPluginState(kit.plugins, key);

const EDITOR_KIT_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, MarkdownKit>();
const DETACHED_CACHE =
  /*#__PURE__*/
  new WeakMap<readonly MarkdownPluginReference[], MarkdownKit>();

const buildKit = (
  plugins: CompiledPlugins,
  schema: CompiledSchema | null,
  schemaConfig?: SchemaIdentityConfig
): MarkdownKit => {
  const inputs = collectSchemaContributions(
    plugins.getFacet(schemaFacet),
    schemaConfig,
    plugins.pluginKeys,
    plugins.pluginOptions
  );
  return {
    aliases: inputs.aliases,
    plugins,
    schema: schema ?? compileSchema(inputs.defs, inputs.schemaConfig),
    ...(inputs.schemaConfig ? { schemaConfig: inputs.schemaConfig } : {}),
  };
};

export const getEditorKit = (editor: Editor): MarkdownKit => {
  const { plugins, schema } = editor.state;
  const schemaCfg = EDITOR_INTERNALS.get(editor)?.getSchemaConfig?.();
  let kit = EDITOR_KIT_CACHE.get(plugins);
  if (!kit || kit.schema !== schema || kit.schemaConfig !== schemaCfg) {
    kit = buildKit(plugins, schema, schemaCfg);
    EDITOR_KIT_CACHE.set(plugins, kit);
  }
  return kit;
};

export const getDetachedKit = (
  plugins: readonly MarkdownPluginReference[],
  schemaConfig?: SchemaIdentityConfig
): MarkdownKit => {
  let kit = schemaConfig ? undefined : DETACHED_CACHE.get(plugins);
  if (!kit) {
    const flat: Plugin[] = [];
    const visit = (item: unknown) => {
      if (Array.isArray(item)) for (const sub of item) visit(sub);
      else if (item) flat.push(item as Plugin);
    };
    visit(plugins);
    kit = buildKit(compilePlugins(flat), null, schemaConfig);
    if (!schemaConfig) DETACHED_CACHE.set(plugins, kit);
  }
  return kit;
};

export const projectDocumentForMarkdown = (
  document: EditorDocumentValue,
  projection: FormatProjection | undefined
) => {
  if (!hasPendingAuthoredDocument(document)) {
    return { diagnostics: [] as readonly MarkdownDiagnostic[], document };
  }
  if (!projection) throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  const res = projectAuthoredDocument(document, { projection });
  if (!res.ok) throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  const projected = res.document as EditorDocumentValue;
  return {
    diagnostics: [
      Object.freeze({
        code: 'authored-lossy-projection',
        impact: 'lossy',
        message: `Exported the "${projection}" projection of an authored document; suggestion metadata was omitted.`,
        projection,
        severity: 'warning',
      }),
    ] as readonly MarkdownDiagnostic[],
    document: {
      ...projected,
      ...(document.meta ? { meta: document.meta } : {}),
      ...(document.roots ? { roots: document.roots } : {}),
    },
  };
};
