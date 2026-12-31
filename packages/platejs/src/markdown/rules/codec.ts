import {
  type Editor,
  type ElementNode,
  formatFacet,
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
  type TextNode,
} from '../../core';
import {
  createMarkdownSourceLocation,
  type MarkdownDiagnostics,
  MarkdownPluginConfigurationError,
  omittedPropDiag,
  unsafeDiag,
  unsupportedDiag,
} from '../diagnostics';
import type { Syntax } from '../grammar/text';
import {
  copyEscapes,
  isEscapedIn,
  MARKDOWN_TAG_NAME,
  type MarkdownTagKind,
} from '../read';
import type {
  EditorDocumentValue,
  IrNode,
  IrRoot,
  IrTagAttr,
  MarkdownDiagnostic,
  MarkdownFormatOptions,
  MarkdownMarks,
  MarkdownModelLocation,
  MarkdownParseLimits,
  MarkdownPluginReference,
  MarkdownSourceLocation,
  MarkdownSyntaxOptions,
} from '../types';
import { addBlockRules } from './blocks';
import {
  augmentPlugins,
  buildRegistry,
  createSchemaView,
  getClipboardUnwrapTypes,
  getDetachedCompilation,
  getEditorCompilation,
  type MarkdownKit,
  type PluginFormatRegistry,
  projectDocumentForMarkdown,
  type PropertySpec,
  readPluginRuntimeState,
  resolveTargetKey,
  type SchemaConfig as SchemaIdentityConfig,
  type SchemaFacetView,
  UNLANDED_PARAGRAPH_TYPE,
} from './schema';
import { addTableRules } from './table';

type RootKey = string;

export { decodeIrNodes, decodeIrRoots, type MarkdownPart } from './decode';
export {
  type EncodedElement,
  encodeMarkdownParagraph,
  encodePlateNodes,
  reportOmittedProperties,
} from './encode';
export {
  projectDocumentForMarkdown,
  readPluginRuntimeState,
  type SchemaFacetView,
  UNLANDED_PARAGRAPH_TYPE,
};

export type MarkdownPluginState = {
  format: MarkdownFormatOptions | null;
  plainMarks: readonly string[] | null;
  syntax: MarkdownSyntaxOptions | null;
};
type MarkdownRefusal = Readonly<{ kind: 'markdown-refusal'; reason: string }>;
export const isMarkdownRefusal = (v: unknown): v is MarkdownRefusal =>
  typeof v === 'object' &&
  v !== null &&
  (v as { kind?: unknown }).kind === 'markdown-refusal';
export const refuseMarkdown = (reason: string): MarkdownRefusal => ({
  kind: 'markdown-refusal',
  reason,
});

export type RuleDeclaration = Readonly<{
  attributes?: Readonly<Record<string, string>>;
  decode?: (
    ctx: DecodeRuleCtx
  ) => Descendant | Descendant[] | MarkdownRefusal | undefined;
  encode?: (
    ctx: EncodeRuleCtx
  ) => IrNode | IrNode[] | MarkdownRefusal | undefined;
  nestedTags?: readonly string[];
  node?: string;
  priority?: number;
  style?: string;
  tag?: string;
  value?: unknown;
  wrap?: (ctx: {
    node: TextNode;
    pluginState: unknown;
    refuse: (reason: string) => MarkdownRefusal;
    report: (input: RuleDiagnosticInput) => void;
    value: unknown;
  }) => IrNode | MarkdownRefusal | undefined;
}>;
export type CompiledRule = Readonly<{
  declaration: RuleDeclaration;
  ownedKeys: readonly string[];
  owner: string;
  priority: number;
  targetKey: string | null;
  targetKind: 'element' | 'mark';
  targetType: string | null;
}>;
export type RuleDiagnosticInput =
  | Readonly<{
      action: 'dropped' | 'replaced' | 'unwrapped';
      kind: 'element' | 'property' | 'unsafe';
      message: string;
      nodeType?: string;
    }>
  | Readonly<{
      key: string;
      message: string;
      reason?: 'invalid' | 'unsupported';
    }>;
export type DecodeRuleCtx = Readonly<{
  caption: (nodes: readonly Descendant[]) => readonly Descendant[] | null;
  decode: (nodes: readonly IrNode[], marks?: MarkdownMarks) => Descendant[];
  decodeLine: (nodes: readonly IrNode[], marks?: MarkdownMarks) => Descendant[];
  isBlock: (node: Descendant) => boolean;
  isInline: (node: Descendant) => boolean;
  marks: MarkdownMarks;
  node: IrNode;
  pluginState: unknown;
  readTagAttributes: (override?: IrNode) => Readonly<{
    attributes: Readonly<Record<string, string | true>>;
    properties: Readonly<Record<string, unknown>>;
  }>;
  refuse: (reason: string) => MarkdownRefusal;
  registry: PluginFormatRegistry;
  report: (input: RuleDiagnosticInput) => void;
  schema: SchemaFacetView;
}>;
export type EncodeRuleCtx = Readonly<{
  contentRoot: (slot: string) => readonly Descendant[] | undefined;
  document: EditorDocumentValue;
  encode: (nodes: readonly Descendant[]) => IrNode[];
  encodeAttributes: (props: Readonly<Record<string, unknown>>) => IrTagAttr[];
  encodeFlow: (nodes: readonly Descendant[]) => IrNode[];
  encodeLine: (nodes: readonly Descendant[]) => IrNode[];
  encodeNodeAttributes: () => IrTagAttr[];
  encodePhrasing: (nodes: readonly Descendant[]) => IrNode[];
  isBlock: (node: Descendant) => boolean;
  isInline: (node: Descendant) => boolean;
  node: ElementNode;
  path: readonly number[];
  pluginState: unknown;
  preserve: (...keys: string[]) => void;
  readPlainInline: (nodes: readonly Descendant[]) => string | null;
  readRoot: (root: RootKey) => readonly Descendant[] | undefined;
  refuse: (reason: string) => MarkdownRefusal;
  registry: PluginFormatRegistry;
  report: (input: RuleDiagnosticInput) => void;
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined;
  schema: SchemaFacetView;
}>;
export type DecodeSession = Readonly<{
  codec: MarkdownCodec;
  flowHtmlBlocks?: ReadonlySet<IrNode>;
  isUnfinished?: boolean;
  limits: MarkdownParseLimits;
  lossPolicy: 'allow' | 'reject';
  mdx: boolean;
  misplacedTags?: ReadonlySet<IrNode>;
  report: (d: MarkdownDiagnostic) => void;
  sourceLocation: (node: IrNode) => MarkdownSourceLocation | undefined;
}>;
export type EncodeSession = Readonly<{
  clipboardUnwrapTypes?: ReadonlySet<string>;
  codec: MarkdownCodec;
  document: EditorDocumentValue;
  emptyPlaceholder?: TextNode;
  enclosedMarks: WeakMap<TextNode, Set<string>>;
  listAudit: {
    countsAs: Map<IrNode, IrNode>;
    firstItems: Map<IrNode, ElementNode>;
    items: Array<{ id: string; list: IrNode; node: ElementNode }>;
  };
  lossPolicy: 'allow' | 'reject';
  markCache?: WeakMap<TextNode, Map<string, unknown>>;
  mdx: boolean;
  modelLocation: (node: Descendant) => MarkdownModelLocation | undefined;
  plainMarks: ReadonlySet<string>;
  preserveEmptyParagraphs: boolean;
  readRoots: Set<RootKey>;
  report: (d: MarkdownDiagnostic) => void;
  splitCrLeaves?: WeakSet<TextNode>;
  spread: boolean;
  structureKeys: WeakMap<ElementNode, ReadonlySet<string>>;
}>;
export type RuleCollector = Readonly<{
  fallbackMath: boolean;
  has: (key: string) => boolean;
  pushElement: (
    pluginKey: string,
    targetType: string,
    ownedKeys: readonly string[],
    rule: RuleDeclaration | readonly RuleDeclaration[]
  ) => void;
  pushMark: (
    pluginKey: string,
    markKey: string,
    rule: RuleDeclaration | readonly RuleDeclaration[]
  ) => void;
  typeOf: (key: string) => string | undefined;
}>;

export const getMarkdownParagraphType = (
  r: Pick<PluginFormatRegistry, 'type'>
) => r.type('paragraph') ?? UNLANDED_PARAGRAPH_TYPE;
export const landsMarkdownParagraph = (r: Pick<PluginFormatRegistry, 'type'>) =>
  r.type('paragraph') === undefined;
export const getMarkdownParagraphLanding = (
  schema: SchemaFacetView,
  index: number
): ElementNode | null => {
  const block = schema.createDefaultChild({ at: [index] });
  if (!block || !isElementNode(block)) return null;
  const f = schema.element(block.type);
  return f?.content.allowsText && !f.behavior.void ? block : null;
};

const PARTS = {
  gfm: ['autolinks', 'footnotes', 'strikethrough', 'tables', 'tasks'],
  math: ['singleDollarTextMath'],
  syntax: ['cjk', 'emoji', 'gfm', 'math', 'mdx'],
};
const checkParts = (name: keyof typeof PARTS, v: unknown) => {
  const bad =
    v && typeof v === 'object'
      ? Object.keys(v).find((k) => !PARTS[name].includes(k))
      : undefined;
  if (bad) {
    throw new MarkdownPluginConfigurationError(
      `Markdown ${name === 'syntax' ? 'syntax' : `syntax "${name}"`} has unknown option "${bad}". Use one of: ${PARTS[name].join(', ')}.`
    );
  }
};
const buildSyntax = (
  opts: MarkdownSyntaxOptions | null,
  tags: ReadonlyMap<string, MarkdownTagKind>,
  wikilinks: boolean
): Syntax => {
  const { cjk, emoji, gfm, math, mdx } = opts ?? {};
  const p = typeof gfm === 'object' ? gfm : {};
  const on = (v?: boolean) => !!gfm && v !== false;
  checkParts('syntax', opts);
  checkParts('gfm', gfm);
  checkParts('math', math);
  return {
    autolinks: on(p.autolinks),
    cjk,
    emoji,
    footnotes: on(p.footnotes),
    math: !!math,
    mdx,
    singleDollar:
      !!math &&
      (typeof math !== 'object' || math.singleDollarTextMath !== false),
    strike: on(p.strikethrough),
    tables: on(p.tables),
    tags,
    tasks: on(p.tasks),
    wikilinks,
  };
};

const compileCodecFromKit = (
  kit: MarkdownKit,
  options: MarkdownPluginState,
  editor?: Editor
) => {
  const pluginsByKey = augmentPlugins(kit);
  const registry = buildRegistry(kit, pluginsByKey);
  const fallbackMath =
    Boolean(options.syntax?.math) &&
    (!pluginsByKey.has('equation') || !pluginsByKey.has('inlineEquation'));
  const schema = createSchemaView(kit, pluginsByKey, registry, fallbackMath);
  const rules: CompiledRule[] = [];
  const pushRule = (
    owner: string,
    targetKind: 'element' | 'mark',
    targetKey: string | null,
    targetType: string | null,
    ownedKeys: readonly string[],
    mapping: RuleDeclaration | readonly RuleDeclaration[]
  ) => {
    for (const d of Array.isArray(mapping) ? mapping : [mapping]) {
      rules.push({
        declaration: d,
        ownedKeys,
        owner,
        priority: d.priority ?? 0,
        targetKey,
        targetKind,
        targetType,
      });
    }
  };
  const collector: RuleCollector = {
    fallbackMath,
    has: (k) => pluginsByKey.has(k),
    pushElement: (o, t, keys, m) => pushRule(o, 'element', null, t, keys, m),
    pushMark: (o, k, m) => pushRule(o, 'mark', k, null, [k], m),
    typeOf: (k) => registry.type(k),
  };
  addBlockRules(collector);
  addTableRules(collector);
  const builtinOwners = new Set(rules.map((r) => r.owner));
  for (const [key, entryList] of kit.plugins
    .getFacet(formatFacet)
    .get('markdown') ?? []) {
    if (key === 'markdown' || builtinOwners.has(key)) {
      continue;
    }
    for (const entry of entryList) {
      const rec = entry.rule as Record<string, unknown>;
      const targetPlugin =
        (typeof rec.__targetPluginKey === 'string'
          ? rec.__targetPluginKey
          : resolveTargetKey(rec.__targetPlugin ?? rec.target)) ?? key;
      const resolvedType =
        registry.type(targetPlugin) ??
        (kit.schema.nodes.has(targetPlugin) ? targetPlugin : null);
      const isMark = Boolean(entry.isMark ?? rec.__isMark);
      const targetKind: 'element' | 'mark' =
        isMark || !resolvedType ? 'mark' : 'element';
      const ownedKeys = Object.keys(
        (resolvedType
          ? kit.schema.nodes.get(resolvedType)?.properties
          : undefined) ?? {}
      );
      if (
        resolvedType &&
        (ownedKeys.includes('type') || ownedKeys.includes(resolvedType))
      ) {
        throw new MarkdownPluginConfigurationError(
          `Markdown element "${resolvedType}" cannot declare property "type". Give the property another name and map it through attributes.`
        );
      }
      rules.push({
        declaration: rec,
        ownedKeys,
        owner: key,
        priority: typeof rec.priority === 'number' ? rec.priority : 0,
        targetKey: targetKind === 'mark' ? targetPlugin : null,
        targetKind,
        targetType: resolvedType,
      });
    }
  }
  const decodeByNode = new Map<string, CompiledRule[]>();
  const decodeByTag = new Map<string, CompiledRule[]>();
  const encodeByType = new Map<string, CompiledRule[]>();
  const markWriters = new Map<string, CompiledRule[]>();
  const tags = new Map<string, MarkdownTagKind>([['block', 'block']]);
  const pushMap = (
    m: Map<string, CompiledRule[]>,
    k: string,
    r: CompiledRule
  ) => {
    const a = m.get(k);
    if (a) a.push(r);
    else m.set(k, [r]);
  };
  for (const rule of rules) {
    const { nestedTags, node, tag } = rule.declaration;
    if (node) pushMap(decodeByNode, node, rule);
    if (tag) {
      if (!MARKDOWN_TAG_NAME.test(tag)) {
        throw new MarkdownPluginConfigurationError(
          `Markdown tag "${tag}" must match ${MARKDOWN_TAG_NAME}.`
        );
      }
      const kind: MarkdownTagKind =
        rule.targetKind === 'mark' ||
        Boolean(
          rule.targetType && schema.element(rule.targetType)?.behavior.inline
        )
          ? 'inline'
          : 'block';
      if (!tags.has(tag) || kind === 'block') tags.set(tag, kind);
      pushMap(decodeByTag, tag, rule);
    }
    for (const nt of nestedTags ?? []) if (!tags.has(nt)) tags.set(nt, 'block');
    if (
      rule.targetKind === 'element' &&
      rule.targetType &&
      (rule.declaration.encode || rule.declaration.tag)
    ) {
      pushMap(encodeByType, rule.targetType, rule);
    } else if (rule.targetKind === 'mark' && rule.targetKey) {
      pushMap(markWriters, rule.targetKey, rule);
    }
  }
  for (const m of [decodeByNode, decodeByTag, encodeByType, markWriters]) {
    for (const l of m.values()) l.sort((a, b) => b.priority - a.priority);
  }
  for (const [m, label] of [
    [encodeByType, 'element has equal-priority encode claims'],
    [markWriters, 'has equal-priority mark writers'],
  ] as const) {
    for (const [k, list] of m) {
      for (let i = 1; i < list.length; i += 1) {
        if (
          list[i].priority === list[i - 1].priority &&
          list[i].owner !== list[i - 1].owner
        ) {
          throw new MarkdownPluginConfigurationError(
            `Markdown ${label} for "${k}" from "${list[i - 1].owner}" and "${list[i].owner}".`
          );
        }
      }
    }
  }
  return {
    clipboardUnwrapTypes: getClipboardUnwrapTypes(editor, kit),
    decodeByNode,
    decodeByTag,
    editor,
    encodeByType,
    kit,
    markWriters,
    options,
    pluginsByKey,
    registry,
    schema,
    syntax: buildSyntax(options.syntax, tags, decodeByNode.has('wikilink')),
    tags,
  };
};
export type MarkdownCodec = ReturnType<typeof compileCodecFromKit>;

const readMarkdownStateFromKit = (
  kit: MarkdownKit,
  editor?: Editor
): MarkdownPluginState => {
  const raw = readPluginRuntimeState(editor, kit, 'markdown') as
    | Partial<MarkdownPluginState>
    | undefined;
  return {
    format: raw?.format ?? null,
    plainMarks: raw?.plainMarks ?? null,
    syntax: raw?.syntax ?? null,
  };
};
export const compileEditorCodec = (
  editor: Editor,
  overrideState?: MarkdownPluginState
): MarkdownCodec => {
  const kit = getEditorCompilation(editor);
  return compileCodecFromKit(
    kit,
    overrideState ?? readMarkdownStateFromKit(kit, editor),
    editor
  );
};
export const compileDetachedCodec = (
  plugins: readonly MarkdownPluginReference[],
  schemaConfig?: SchemaIdentityConfig
): MarkdownCodec => {
  const kit = getDetachedCompilation(plugins, schemaConfig);
  return compileCodecFromKit(kit, readMarkdownStateFromKit(kit));
};

const readJson = (s: string): unknown =>
  JSON.parse(s, (_, v: unknown) => {
    if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0))) {
      throw new RangeError(s);
    }
    return v;
  });
const literalIn = (s: string): { value: unknown } | null => {
  const t = s.trim();
  const q = /^'([^'\\\n]*)'$|^`((?:[^`\\$]|\$(?!\{))*)`$/.exec(t);
  if (q) return { value: q[1] ?? q[2] };
  try {
    return { value: readJson(t) };
  } catch {
    return null;
  }
};
const NUM_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export const INVALID =
  /*#__PURE__*/
  Symbol('invalid');
export const isValidVal = (spec: PropertySpec, v: unknown): boolean => {
  const ok =
    spec.kind === 'boolean'
      ? typeof v === 'boolean'
      : spec.kind === 'enum'
        ? typeof v === 'string' && spec.values?.includes(v) === true
        : spec.kind === 'number'
          ? typeof v === 'number' && Number.isFinite(v)
          : spec.kind === 'object'
            ? typeof v === 'object' && v !== null && !Array.isArray(v)
            : spec.kind === 'set'
              ? Array.isArray(v) &&
                !!spec.item &&
                v.every((e) => isValidVal(spec.item as PropertySpec, e))
              : spec.kind === 'string'
                ? typeof v === 'string'
                : true;
  return ok && (!spec.validate || spec.validate(v));
};
export const decodeAttr = (spec: PropertySpec, raw: string | true): unknown => {
  let v: unknown;
  if (spec.kind === 'boolean') {
    v =
      raw === true || raw === 'true' ? true : raw === 'false' ? false : INVALID;
  } else if (spec.kind === 'enum') {
    v = raw !== true && spec.values?.includes(raw) ? raw : INVALID;
  } else if (spec.kind === 'number') {
    const n = raw === true || !NUM_RE.test(raw) ? Number.NaN : Number(raw);
    v = Number.isFinite(n) ? n : INVALID;
  } else if (spec.kind === 'json') {
    try {
      v = raw === true ? true : readJson(raw);
    } catch {
      v = raw;
    }
  } else if (spec.kind === 'object') {
    try {
      const p = raw === true ? null : readJson(raw);
      v =
        p !== null && typeof p === 'object' && !Array.isArray(p) ? p : INVALID;
    } catch {
      v = INVALID;
    }
  } else if (spec.kind === 'set') {
    try {
      const p = raw === true ? null : readJson(raw);
      v = Array.isArray(p) ? p : INVALID;
    } catch {
      v = INVALID;
    }
  } else v = raw === true ? '' : raw;
  return v === INVALID || !isValidVal(spec, v) ? INVALID : v;
};
export const encodeAttr = (
  spec: PropertySpec | undefined,
  v: unknown
): string | null | undefined => {
  if (spec?.kind === 'json') {
    if (v === undefined) return undefined;
    if (typeof v !== 'string') return JSON.stringify(v);
    try {
      JSON.parse(v);
      return JSON.stringify(v);
    } catch {
      return v;
    }
  }
  if (spec?.kind === 'set' || spec?.kind === 'object') {
    return v === undefined ? undefined : JSON.stringify(v);
  }
  if (v === undefined || v === null) return undefined;
  if (v === true) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(
    Array.isArray(v)
      ? [...v].sort((a, b) =>
          String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
        )
      : v
  );
};
export const toJsxVal = (enc: string | null, v: unknown, mdx: boolean) =>
  mdx && enc !== null && enc !== v
    ? { type: 'mdxJsxAttributeValueExpression' as const, value: enc }
    : enc;

type TagRead = { converted: Set<string>; names: Set<string> };
const tagReads =
  /*#__PURE__*/
  new WeakMap<IrNode, TagRead>();
export const attrLiterals =
  /*#__PURE__*/
  new WeakMap<object, { data: Map<string, unknown>; read: TagRead }>();

export const readTagRawAttributes = (
  tag: IrNode
): Readonly<Record<string, string | true>> => {
  const attrs: Record<string, string | true> = {};
  const data = new Map<string, unknown>();
  const read = tagReads.get(tag) ?? { converted: new Set(), names: new Set() };
  tagReads.set(tag, read);
  for (const attr of tag.attributes ?? []) {
    if (attr.type !== 'mdxJsxAttribute') continue;
    const isCode = typeof attr.value === 'object' && attr.value !== null;
    const lit = isCode
      ? literalIn((attr.value as { value: string }).value)
      : null;
    const text = isCode
      ? typeof lit?.value === 'string'
        ? lit.value
        : (attr.value as { value: string }).value
      : (attr.value ?? true);
    data.delete(attr.name);
    if (lit || text === true) data.set(attr.name, lit ? lit.value : text);
    Object.defineProperty(attrs, attr.name, {
      configurable: true,
      enumerable: true,
      get: () => {
        read.names.add(attr.name);
        return text;
      },
    });
  }
  attrLiterals.set(attrs, { data, read });
  return attrs;
};

export const reportLostTagAttrs = (tag: IrNode, session: DecodeSession) => {
  const read = tagReads.get(tag);
  if (!read) return;
  for (const attr of tag.attributes ?? []) {
    const isSpread = attr.type === 'mdxJsxExpressionAttribute';
    const isRead = !isSpread && read.names.has(attr.name);
    const isProg =
      isSpread ||
      (typeof attr.value === 'object' &&
        attr.value !== null &&
        !literalIn(attr.value.value));
    if (
      !isProg &&
      ((isRead && !read.converted.has(attr.name)) || !session.mdx)
    ) {
      continue;
    }
    const name = isSpread ? `{${attr.value}}` : attr.name;
    session.report(
      unsupportedDiag(
        isRead ? 'replaced' : 'dropped',
        'lossy',
        `Markdown attribute "${name}" on <${tag.name}> ${isRead ? (isProg ? 'is a program and was kept as text.' : 'has another type in the document and was converted.') : 'has no place in the document and was dropped.'}`,
        isProg && !isSpread ? 'mdxJsxAttributeValueExpression' : attr.type,
        'parse',
        session.lossPolicy === 'allow' ? 'warning' : 'error',
        'markdown',
        { source: session.sourceLocation(tag) }
      )
    );
  }
};

const preservedStack: Array<ReadonlyMap<object, ReadonlySet<string>>> = [];
export const withPreservedProperties = <T>(
  nodes: readonly object[],
  key: string,
  run: () => T
): T => {
  if (!nodes.length) return run();
  const keys = new Set([key]);
  preservedStack.push(new Map(nodes.map((n) => [n, keys])));
  try {
    return run();
  } finally {
    preservedStack.pop();
  }
};
export const isPreserved = (n: object, k: string) =>
  preservedStack.some((m) => m.get(n)?.has(k));

export const MDX_COMMENT_RE = /^\s*\/\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/;
export const TAG_NAME_RE = /^<\/?([A-Za-z][\w-]*)/;
export const ONLY_BR_RE = /^(?:\s*<br\s*\/?>)+\s*$/i;
export const EMPTY_PARA_TEXT = '\u200B';
export const WRITER_SEP = '<!---->';
export const MDX_SEP = '/**/';
export const WRITTEN_BR = '<br />';
export const LONE_BR = `${WRITTEN_BR}${WRITER_SEP}`;
export const TRAILING_BR = '\n<br />';
export const STD_WRAPPERS = new Set(['figcaption', 'figure', 'span']);
export const STD_MEDIA = new Set(['audio', 'video']);

export const isWrittenBreak = (v: string) =>
  v === LONE_BR || v === TRAILING_BR || v === WRITTEN_BR;
export const isSingleBrHtml = (n: IrNode) =>
  n.type === 'html' && /^<br\s*\/?>$/i.test(n.value ?? '');
export const isMdxTag = (n: IrNode) =>
  n.type === 'mdxJsxFlowElement' || n.type === 'mdxJsxTextElement';

export const leavesOf = (n: Descendant): TextNode[] => {
  if (isTextNode(n)) return n.text ? [n] : [];
  if (
    n.children.length === 1 &&
    isTextNode(n.children[0]) &&
    !n.children[0].text
  ) {
    return [n.children[0]];
  }
  return n.children.flatMap(leavesOf);
};

export const groupInlineRuns = (
  nodes: readonly Descendant[],
  opts: {
    defaultEmpty?: boolean;
    isBlock: (n: Descendant) => boolean;
    paragraphType: string;
  }
): ElementNode[] => {
  const out: ElementNode[] = [];
  let run: Descendant[] = [];
  const flush = () => {
    if (run.length) {
      out.push({ children: run, type: opts.paragraphType });
      run = [];
    }
  };
  for (const n of nodes) {
    if (isElementNode(n) && opts.isBlock(n)) {
      flush();
      out.push(n);
    } else run.push(n);
  }
  flush();
  return out.length === 0 && opts.defaultEmpty !== false
    ? [{ children: [{ text: '' }], type: opts.paragraphType }]
    : out;
};

export const stripEmptyParagraphMarkers = (
  children: readonly IrNode[]
): IrNode[] =>
  children.map((n) => {
    if (n.type === 'text') {
      const v = n.value ?? '';
      return v === EMPTY_PARA_TEXT && !isEscapedIn(n, 0, v.length)
        ? { ...n, value: '' }
        : n;
    }
    if (
      /^(?:delete|emphasis|mdxJsxTextElement|strong)$/.test(n.type) &&
      n.children
    ) {
      const next = stripEmptyParagraphMarkers(n.children);
      return next.some((c, i) => c !== n.children?.[i])
        ? { ...n, children: next }
        : n;
    }
    return n;
  });

export const withoutTrailingBr = (children: readonly IrNode[]): IrNode[] => {
  const [last, prev] = [children.at(-1), children.at(-2)];
  if (last?.type !== 'html' || !ONLY_BR_RE.test(last.value ?? '') || !prev) {
    return [...children];
  }
  if (prev.type === 'image') return children.slice(0, -1);
  if (
    prev.type === 'text' &&
    prev.value === '\n' &&
    children.at(-3)?.type === 'image'
  ) {
    return children.slice(0, -2);
  }
  if (prev.type === 'text' && prev.value?.endsWith('\n')) {
    const t: IrNode = { ...prev, value: prev.value.slice(0, -1) };
    copyEscapes(prev, t);
    return [...children.slice(0, -2), t, last];
  }
  return prev.type === 'break'
    ? [...children.slice(0, -2), last]
    : [...children];
};
export const endsWithBr = (n: IrNode | null | undefined): boolean =>
  n?.children?.length
    ? endsWithBr(n.children.at(-1))
    : n?.type === 'html' && ONLY_BR_RE.test(n.value ?? '');

export const readSurroundings = (tree: IrRoot, codec: MarkdownCodec) => {
  const flowHtmlBlocks = new Set<IrNode>();
  const visitFlow = (p: IrNode, split: boolean) => {
    for (const c of p.children ?? []) {
      if (c.type === 'html') {
        if (split) flowHtmlBlocks.add(c);
      } else if (c.type === 'mdxJsxFlowElement' && c.name === 'block') {
        visitFlow(c, split);
      } else if (c.children) {
        visitFlow(c, split && /^(?:blockquote|list|listItem)$/.test(c.type));
      }
    }
  };
  visitFlow(tree, true);
  if (!codec.syntax.mdx) return { flowHtmlBlocks };
  const misplacedTags = new Set<IrNode>();
  const isLayout = (n: IrNode) =>
    n.type === 'break' ||
    n.type === 'mdxTextExpression' ||
    (n.type === 'text' && !/[^ \t\r\n]/.test(n.value ?? ''));
  const visitMis = (p: IrNode) => {
    const blocks: IrNode[] = [];
    let mixed = p.type === 'heading';
    const scan = (list: readonly IrNode[], wrapped: boolean) => {
      for (const n of list) {
        if (/^(?:delete|emphasis|link|strong)$/.test(n.type)) {
          scan(n.children ?? [], true);
          continue;
        }
        if (!isMdxTag(n)) mixed ||= !isLayout(n);
        else if (
          n.type === 'mdxJsxTextElement' &&
          codec.tags.get(n.name ?? '') === 'block'
        ) {
          if (wrapped) misplacedTags.add(n);
          else blocks.push(n);
        }
        visitMis(n);
      }
    };
    if (p.children) scan(p.children, false);
    if (mixed) for (const t of blocks) misplacedTags.add(t);
  };
  visitMis(tree);
  return { flowHtmlBlocks, misplacedTags };
};

export const extractCaption = (
  nodes: readonly Descendant[],
  codec: MarkdownCodec
): readonly Descendant[] | null => {
  const nonBlank = nodes.filter((n) => !isTextNode(n) || n.text.trim() !== '');
  if (!nonBlank.length) return [{ text: '' }];
  if (nonBlank.every((n) => isTextNode(n) || codec.schema.isInline(n))) {
    return nodes;
  }
  return nonBlank.length === 1 &&
    !nodes.some((n) => isTextNode(n) && n.text.includes('\n')) &&
    isElementNode(nonBlank[0]) &&
    nonBlank[0].type === getMarkdownParagraphType(codec.registry) &&
    Object.keys(nonBlank[0]).every((k) => k === 'children' || k === 'type')
    ? nonBlank[0].children
    : null;
};

export const toRuleDiag = (
  input: RuleDiagnosticInput,
  owner: string,
  phase: 'parse' | 'serialize',
  lossPolicy: 'allow' | 'reject',
  fallbackType: string,
  loc: { model?: MarkdownModelLocation; source?: MarkdownSourceLocation }
): MarkdownDiagnostic =>
  'key' in input
    ? omittedPropDiag(
        input.key,
        input.message,
        owner,
        phase,
        input.reason ?? 'unsupported',
        loc
      )
    : input.kind === 'unsafe'
      ? unsafeDiag(
          'lossless',
          input.message,
          input.nodeType ?? fallbackType,
          phase,
          'warning',
          loc
        )
      : unsupportedDiag(
          input.action,
          'lossy',
          input.message,
          input.nodeType ?? fallbackType,
          phase,
          input.kind === 'property' || lossPolicy === 'allow'
            ? 'warning'
            : 'error',
          owner,
          loc
        );

export const createDecodeSession = (
  codec: MarkdownCodec,
  source: string,
  limits: MarkdownParseLimits,
  lossPolicy: 'allow' | 'reject',
  diagnostics: MarkdownDiagnostics,
  extra?: Partial<
    Pick<DecodeSession, 'flowHtmlBlocks' | 'isUnfinished' | 'misplacedTags'>
  >
): DecodeSession => ({
  codec,
  limits,
  lossPolicy,
  mdx: Boolean(codec.syntax.mdx),
  report: diagnostics.report,
  sourceLocation: (n) => createMarkdownSourceLocation(n, source),
  ...extra,
});
