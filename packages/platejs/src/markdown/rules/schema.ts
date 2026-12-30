import {
  type CompiledPlugins,
  compilePlugins,
  type Editor,
  type EditorSchema,
  type ElementNode,
  facet,
  getPluginStore,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeSchema,
  type Plugin,
  pluginElementType,
  schemaFacet,
  type TextNode,
} from '../../core';
import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../../interchange/authored-projection.internal';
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

export class MarkdownSchemaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MarkdownSchemaValidationError';
  }
}

export interface PluginFormatRegistry {
  readonly has: (key: string) => boolean;
  readonly type: (key: string) => string | undefined;
}

export type SchemaConfig = Readonly<Record<string, unknown>>;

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
  schema: EditorSchema;
  schemaConfig?: SchemaConfig;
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
const textsIn = (n: NodeJSON): NodeJSON[] =>
  isTextNode(n) ? (n.text ? [n] : []) : n.children.flatMap(textsIn);

const isNodeInline = (schema: EditorSchema, type: string): boolean =>
  schema.nodes.get(type)?.inline === true;

const isNodeVoid = (schema: EditorSchema, type: string): boolean =>
  schema.nodes.get(type)?.void === true;

const isNodeBlock = (schema: EditorSchema, type: string): boolean => {
  const spec = schema.nodes.get(type);
  if (!spec) return !BLOCK_CONTAINERS.has(type) ? type === 'paragraph' : true;
  return !spec.inline;
};

const allowsChildType = (
  schema: EditorSchema,
  parentType: string,
  childType: string
): boolean => {
  const parent: NodeSchema | undefined = schema.nodes.get(parentType);
  if (!parent) return true;
  if (parent.void) return false;
  const expr = parent.content ?? '(text|inline)*';
  const child = schema.nodes.get(childType);
  const tokens: readonly string[] =
    expr.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? [];
  if (tokens.includes(childType)) return true;
  const childGroups = (child?.group ?? (child?.inline ? 'inline' : 'block'))
    .split(/\s+/)
    .filter(Boolean);
  return childGroups.some((g) => tokens.includes(g));
};

function normalizeInlineChildren(
  children: readonly NodeJSON[],
  schema: EditorSchema
): NodeJSON[] {
  const flat: NodeJSON[] = [];
  for (const child of children) {
    const prev = flat.at(-1);
    if (isTextNode(prev) && isTextNode(child) && sameMarks(prev, child)) {
      flat[flat.length - 1] = { ...prev, text: prev.text + child.text };
    } else {
      flat.push(child);
    }
  }
  const out: NodeJSON[] = [];
  for (const child of flat) {
    const isInlineEl = isElementNode(child) && isNodeInline(schema, child.type);
    if (isInlineEl && !isTextNode(out.at(-1))) {
      out.push({ text: '' });
    }
    out.push(child);
  }
  if (
    out.length === 0 ||
    (isElementNode(out.at(-1)) &&
      isNodeInline(schema, (out.at(-1) as ElementNode).type))
  ) {
    out.push({ text: '' });
  }
  return out;
}

export const augmentPlugins = (kit: MarkdownKit): Set<string> => {
  const keys = new Set<string>(kit.plugins.keys);
  const pOpts = kit.plugins.options.get('paragraph');
  if (
    pOpts?.enabled !== false &&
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
    if (!active.has(key) || kit.plugins.options.get(key)?.enabled === false) {
      return undefined;
    }
    const optsType = kit.plugins.options.get(key)?.type;
    if (kit.aliases.get(key)) return kit.aliases.get(key);
    if (typeof optsType === 'string' && optsType) return optsType;
    if (!kit.plugins.keys.has(key)) {
      if (key === 'paragraph') return 'paragraph';
      const imp = IMPLICIT[key];
      return imp && kit.plugins.keys.has(imp[0]) ? imp[1] : undefined;
    }
    if (kit.schema.nodes.has(key)) return key;
    if (key === 'detailsSummary' && kit.schema.nodes.has('summary')) {
      return 'summary';
    }
    if (key === 'footnote' && kit.schema.nodes.has('footnoteReference')) {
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
  const listOpts = kit.plugins.options.get('list')?.targetPlugins;
  const listTargets = kit.plugins.keys.has('list')
    ? new Set([
        ...(Array.isArray(listOpts)
          ? (listOpts as unknown[]).flatMap((p) => {
              const n = resolveTargetKey(p);
              return n ? [registry.type(n) ?? n] : [];
            })
          : [registry.type('paragraph') ?? 'paragraph']),
        ...(kit.plugins.keys.has('image')
          ? [registry.type('image') ?? 'image']
          : []),
      ])
    : null;
  const summaryType = active.has('detailsSummary')
    ? (registry.type('detailsSummary') ?? 'summary')
    : undefined;

  const element = (type: string) => {
    const raw = s.nodes.get(type);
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
      return type === 'paragraph' || (imp && s.nodes.has(imp[0]))
        ? {
            behavior: { inline: false, object: false, void: false },
            content: { allowsText: type === 'paragraph' ? true : imp[2] },
          }
        : undefined;
    }
    const expr = raw.content;
    return {
      behavior: {
        inline: Boolean(raw.inline),
        object: Boolean(
          raw.void || (raw.isolating && !BLOCK_CONTAINERS.has(type))
        ),
        void: Boolean(raw.void),
      },
      content: {
        allowsText:
          !raw.void &&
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
    if (q.placement === 'text') {
      const mark = s.marks.get(q.key);
      if (!mark) return undefined;
      return {
        id: `schema:text:${q.key}`,
        owner: q.key,
        role: 'mark',
        value: {
          kind: mark.kind ?? 'boolean',
          ...(mark.required ? { required: true } : {}),
          ...(mark.validate ? { validate: mark.validate } : {}),
          ...(mark.values ? { values: mark.values } : {}),
        } as PropertySpec,
      };
    }

    const nodeProp = q.type
      ? s.nodes.get(q.type)?.properties?.[q.key]
      : undefined;
    const globalProps = s.properties.get(q.key);
    const matchedGlobal = globalProps?.find(
      (p) => !p.targets || !q.type || p.targets.includes(q.type)
    );
    const direct = nodeProp ?? matchedGlobal;
    const fb =
      listTargets && (!q.type || listTargets.has(q.type)) && LIST_PROPS[q.key]
        ? { owner: 'list', value: LIST_PROPS[q.key] }
        : q.key === 'level' && summaryType && q.type === summaryType
          ? { owner: 'detailsSummary', value: { kind: 'number' } }
          : undefined;
    if (!direct) {
      return fb
        ? {
            id: `${fb.owner}:element:${q.key}`,
            owner: fb.owner,
            role: 'property',
            value: fb.value,
          }
        : undefined;
    }
    const own = fb?.owner ?? q.type ?? 'schema';
    return {
      id: `${own}:element:${q.key}`,
      owner: own,
      role: 'property',
      value: {
        ...fb?.value,
        kind: direct.kind ?? fb?.value.kind ?? 'string',
        ...(direct.required ? { required: true } : {}),
        ...(direct.validate ? { validate: direct.validate } : {}),
        ...(direct.values ? { values: direct.values } : {}),
      } as PropertySpec,
    };
  };

  const isInline = (n: NodeJSON) =>
    isElementNode(n) &&
    (isNodeInline(s, n.type) || (fallbackMath && n.type === 'inlineEquation'));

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
    const slot = rootCfg?.prefix?.[opts?.at?.[0] ?? 0];
    const rem = rootCfg?.remainder?.default ?? rootCfg?.default;
    const slotType =
      slot?.type ?? slot?.element?.spec?.node?.type ?? slot?.element?.key;
    if (slotType) {
      return {
        ...(slot?.properties as Record<string, never>),
        children: [{ text: '' }],
        type: slotType,
      };
    }
    if (rem?.type) {
      return {
        ...(rem.properties as Record<string, never>),
        children: [{ text: '' }],
        type: rem.type,
      };
    }
    if (rootCfg?.defaultType) {
      return { children: [{ text: '' }], type: rootCfg.defaultType };
    }
    return { children: [{ text: '' }], type: 'paragraph' };
  };

  const defaultChildFor = (type: string): NodeJSON => {
    if (type === 'columnGroup') {
      return {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
        type: 'column',
      };
    }
    if (type === 'table') {
      return {
        children: [
          {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      };
    }
    if (type === 'tableRow') {
      return {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
        type: 'tableCell',
      };
    }
    return { children: [{ text: '' }], type: 'paragraph' };
  };

  const fitNode = (
    node: NodeJSON,
    path: readonly number[],
    repairs: SchemaRepair[]
  ): NodeJSON => {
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
            !allowsChildType(s, node.type, c.type)
        );
        if (bad && isElementNode(bad)) {
          children = children.flatMap((c) =>
            isElementNode(c) &&
            s.nodes.has(node.type) &&
            s.nodes.has(c.type) &&
            !allowsChildType(s, node.type, c.type)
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
        return { ...node, children: normalizeInlineChildren(children, s) };
      }
      const merged: NodeJSON[] = [];
      for (const c of children.length ? children : [{ text: '' }]) {
        const p = merged.at(-1);
        if (isTextNode(p) && isTextNode(c) && sameMarks(p, c)) {
          merged[merged.length - 1] = { ...p, text: p.text + c.text };
        } else merged.push(c);
      }
      return { ...node, children: merged };
    }
    const ok = (c: NodeJSON) =>
      isElementNode(c) && allowsChildType(s, node.type, c.type);
    if (!children.every(ok)) {
      const def = defaultChildFor(node.type);
      const wType = isElementNode(def) ? def.type : 'paragraph';
      const wText = element(wType)?.content.allowsText !== false;
      const out: NodeJSON[] = [];
      let pend: NodeJSON[] = [];
      let wrappedAny = false;
      const flush = () => {
        if (!pend.length) return;
        let wrapped: NodeJSON[] = [...pend];
        if (wText && pend.every((x) => isTextNode(x) || isInline(x))) {
          wrapped = [
            { children: normalizeInlineChildren(pend, s), type: wType },
          ];
        } else if (!wText) {
          const blks: NodeJSON[] = [];
          let run: NodeJSON[] = [];
          for (const x of [...pend, null]) {
            if (x && (isTextNode(x) || isInline(x))) run.push(x);
            else {
              if (run.length) {
                blks.push({
                  children: normalizeInlineChildren(run, s),
                  type: 'paragraph',
                });
                run = [];
              }
              if (x) blks.push(x);
            }
          }
          if (
            blks.every(
              (b) => isElementNode(b) && allowsChildType(s, wType, b.type)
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
    const rawEl = s.nodes.get(node.type);
    const min =
      node.type === 'columnGroup'
        ? 2
        : rawEl?.content?.trimEnd().endsWith('+')
          ? 1
          : 0;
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
      children.every((c) => c.type === wrap || allowsChildType(s, wrap, c.type))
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

  const checkNodes = (nodes: readonly NodeJSON[], checkProps: boolean) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      if (!element(n.type)) {
        throw new MarkdownSchemaValidationError(
          `Unknown element type "${n.type}".`
        );
      }
      if (checkProps && s.nodes.has(n.type)) {
        const bad = s.invalid(s, n);
        if (bad.length > 0) {
          throw new MarkdownSchemaValidationError(
            `Invalid node properties on "${n.type}": ${bad.join(', ')}.`
          );
        }
      }
      if (!checkProps && n.type === 'columnGroup' && n.children.length < 2) {
        throw new MarkdownSchemaValidationError(
          'Element "columnGroup" requires at least 2 "column" children.'
        );
      }
      checkNodes(n.children, checkProps);
    }
  };

  return {
    allowsElementType: (p: string, c: string) => allowsChildType(s, p, c),
    assertDocument: (doc: EditorDocumentValue) => {
      if (!doc || !Array.isArray(doc.children)) {
        throw new MarkdownSchemaValidationError(
          'Document must have a children array.'
        );
      }
      if (s.nodes.size > 0) {
        checkNodes(doc.children, true);
      }
    },
    assertFragment: (nodes: readonly NodeJSON[]) => {
      if (!Array.isArray(nodes)) {
        throw new MarkdownSchemaValidationError('Fragment must be an array.');
      }
      if (s.nodes.size > 0) {
        checkNodes(nodes, false);
      }
    },
    createDefaultChild,
    element,
    fitBlock: (b: NodeJSON) => deepFreeze(fitNode(b, [0], []) as ElementNode),
    fitDocument: (d: { children: readonly NodeJSON[] }) =>
      fitDocumentWithReport(d).document,
    fitDocumentWithReport,
    isBlock: (n: NodeJSON) =>
      isElementNode(n) &&
      ((fallbackMath && n.type === 'equation') ||
        (!(fallbackMath && n.type === 'inlineEquation') &&
          isNodeBlock(s, n.type))),
    isInline,
    isVoid: (n: NodeJSON) =>
      isElementNode(n) &&
      (isNodeVoid(s, n.type) ||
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
  const targets = (
    kit.plugins.options.get('board') as
      | { targetPlugins?: readonly unknown[] }
      | undefined
  )?.targetPlugins;
  if (editor && Array.isArray(targets)) {
    for (const target of targets) {
      const name = resolveTargetKey(target);
      const t =
        name && kit.plugins.keys.has(name)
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
  !kit.plugins.keys.has(key)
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
  schema: EditorSchema | null,
  schemaConfig?: SchemaConfig
): MarkdownKit => {
  const effectiveSchema = schema ?? plugins.getFacet(schemaFacet);
  const aliases = new Map<string, string>();
  for (const [type, spec] of effectiveSchema.nodes) {
    if (spec.pluginKey) aliases.set(spec.pluginKey, type);
  }
  for (const [key, opts] of plugins.options) {
    if (typeof opts.type === 'string' && opts.type) aliases.set(key, opts.type);
  }
  return {
    aliases,
    plugins,
    schema: effectiveSchema,
    ...(schemaConfig ? { schemaConfig } : {}),
  };
};

export const getEditorKit = (editor: Editor): MarkdownKit => {
  const { plugins } = editor;
  const schema = facet(editor, schemaFacet);
  let kit = EDITOR_KIT_CACHE.get(plugins);
  if (!kit || kit.schema !== schema) {
    kit = buildKit(plugins, schema);
    EDITOR_KIT_CACHE.set(plugins, kit);
  }
  return kit;
};

export const getDetachedKit = (
  plugins: readonly MarkdownPluginReference[],
  schemaConfig?: SchemaConfig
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
  const docJson = document as unknown as import('../../core').DocumentJSON;
  if (!hasPendingAuthoredDocument(docJson)) {
    return { diagnostics: [] as readonly MarkdownDiagnostic[], document };
  }
  if (!projection) throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  const { document: projected } = projectAuthoredDocument(docJson, {
    projection,
  });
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
      ...(projected as unknown as EditorDocumentValue),
      ...(document.meta ? { meta: document.meta } : {}),
      ...(document.roots ? { roots: document.roots } : {}),
    },
  };
};
