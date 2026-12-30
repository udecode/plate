import {
  type DocumentJSON as DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeJSON as Descendant,
  valueOf as valueGet,
} from '../core';
import {
  hasLivePendingAuthored,
  projectLiveAuthoredDocument,
} from '../interchange/authored-projection.internal';
import {
  assertDetachedPlugins,
  assertOptionsObject,
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  isLiveEditor,
  resolveFormatProjection,
  resolveLossPolicy,
} from '../interchange/conversion-laws';
import { sameValue } from '../interchange/json-helpers';
import { createMarkdownModelLocator, MarkdownDiagnostics } from './diagnostics';
import {
  BYTE_ORDER_MARK,
  hasMarkdownFrontmatterShape,
  isMarkdownFrontmatter,
  MARKDOWN_FRONTMATTER_KEY,
  opensMarkdownFrontmatterFence,
  readMarkdownFrontmatter,
  writeMarkdownFrontmatter,
} from './frontmatter';
import { MarkdownPlugin } from './plugin';
import { readMarkdown } from './read';
import {
  compileDetachedCodec,
  compileEditorCodec,
  type EncodeSession,
  encodePlateNodes,
  type MarkdownCodec,
  projectDocumentForMarkdown,
} from './rules/codec';
import { finishMarkdownLists } from './rules/lists';
import {
  allocateMarkdownFootnoteLabels,
  cleanMarkdownDestinations,
  isGfmAlertText,
  readRawMarkdown,
  writeMathSafely,
} from './safety';
import type {
  EditorDocumentValue,
  IrNode,
  IrRoot,
  MarkdownDiagnostic,
  MarkdownPluginReference,
  MarkdownSerializeOptions,
  MarkdownSerializeResult,
  Value,
} from './types';
import { createMarkdownWriter, type WriterStyleOptions } from './write';

type RootKey = string;
type ContentSlice = Readonly<{
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;
export type FrontmatterReason = 'format' | 'shape' | 'unreadable';
const FM_MSGS: Record<FrontmatterReason, string> = {
  format: 'its format is neither "yaml" nor "toml"',
  shape:
    'it is not an object of exactly a string "format" and a string "value"',
  unreadable: 'the written block would not read back as the same value',
};

export const writeStoredFrontmatter = (
  doc: EditorDocumentValue
): { block: string } | { reason: FrontmatterReason } | null => {
  const stored = doc.meta?.[MARKDOWN_FRONTMATTER_KEY];
  if (stored === undefined) return null;
  if (!hasMarkdownFrontmatterShape(stored)) return { reason: 'shape' };
  if (!isMarkdownFrontmatter(stored)) return { reason: 'format' };
  const block = writeMarkdownFrontmatter(stored);
  return block === null ? { reason: 'unreadable' } : { block };
};

const withoutIds = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.map((n) => {
    if (!isElementNode(n)) return n;
    const { id: _id, ...kept } = n;
    return { ...kept, children: withoutIds(n.children) };
  });

const isFittedEmpty = (codec: MarkdownCodec, doc: EditorDocumentValue) => {
  const fitted = codec.schema.fitDocument({ children: [] }).children;
  return (
    doc.children.length === fitted.length &&
    sameValue(withoutIds(doc.children), withoutIds(fitted))
  );
};

export const readsAsFrontmatter = (data: string) =>
  opensMarkdownFrontmatterFence(data) &&
  Boolean(readMarkdownFrontmatter(data.toWellFormed()));
const endLastLine = (t: string) => (t && !/[\n\r]$/.test(t) ? `${t}\n` : t);

export const reportMissingNote = (
  label: string,
  report: MarkdownDiagnostics['report']
) =>
  report({
    action: 'replaced',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message: `Footnote reference "${label}" has no definition in the output and reads back as text.`,
    nodeType: 'footnoteReference',
    owner: 'markdown',
    phase: 'serialize',
    severity: 'warning',
  });

const lowerAlerts = (parent: { children?: IrNode[] }) => {
  const kids = parent.children;
  if (!kids) return;
  for (let i = 0; i < kids.length; i += 1) {
    const c = kids[i];
    if (c.type === 'inlineCode' && c.value === '') {
      kids.splice(i, 1);
      i -= 1;
      continue;
    }
    if (c.type === 'text' && isGfmAlertText(c)) {
      kids[i] = { type: 'html', value: c.value ?? '' };
      continue;
    }
    if (c.children) lowerAlerts(c);
  }
};

const readCommonMark = (src: string) => readMarkdown(src).tree;

const buildBody = (
  codec: MarkdownCodec,
  session: EncodeSession,
  value: readonly Descendant[],
  styleOptions: WriterStyleOptions | null | undefined,
  onMissingNote: (label: string) => void = (label) =>
    reportMissingNote(label, session.report)
): string => {
  const tree: IrRoot = {
    children: encodePlateNodes(value, session),
    type: 'root',
  };
  if (session.mdx) {
    readRawMarkdown(
      tree,
      (src) =>
        readMarkdown(src, { ...codec.syntax, mdx: false, tags: undefined })
          .tree,
      () =>
        session.report({
          action: 'replaced',
          code: 'markdown-unsupported-node',
          impact: 'lossy',
          message:
            'MDX has no raw HTML, so the HTML that a plugin wrote became text.',
          nodeType: 'html',
          owner: 'markdown',
          phase: 'serialize',
          severity: 'warning',
        })
    );
  }
  finishMarkdownLists(tree, session);
  cleanMarkdownDestinations(tree, {
    lossPolicy: session.lossPolicy,
    phase: 'serialize',
    report: session.report,
  });
  allocateMarkdownFootnoteLabels(tree, onMissingNote);
  lowerAlerts(tree);
  writeMathSafely(tree, readCommonMark);
  const merged = styleOptions ?? codec.options.format ?? undefined;
  const write = createMarkdownWriter({
    bareLinks: Boolean(codec.syntax.autolinks) && merged?.resourceLink !== true,
    options: merged,
    syntax: codec.syntax,
  });
  return write(tree, {
    misread: ({ type }) =>
      session.report({
        action: 'replaced',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: `Markdown reads a "${type}" of this document back as something else.`,
        nodeType: type,
        owner: 'markdown',
        phase: 'serialize',
        severity: 'warning',
      }),
    unwritable: ({ type }) =>
      session.report({
        action: 'dropped',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: `Markdown cannot write "${type}": its syntax option is not enabled.`,
        nodeType: type,
        owner: 'markdown',
        phase: 'serialize',
        severity: session.lossPolicy === 'allow' ? 'warning' : 'error',
      }),
  });
};

const makeSession = (
  codec: MarkdownCodec,
  document: EditorDocumentValue,
  options: MarkdownSerializeOptions,
  diagnostics: MarkdownDiagnostics,
  readRoots: Set<RootKey>,
  from = 0,
  clipboardUnwrapTypes?: ReadonlySet<string>
): EncodeSession => {
  let locate: ReturnType<typeof createMarkdownModelLocator> | undefined;
  return {
    clipboardUnwrapTypes,
    codec,
    document,
    enclosedMarks: new WeakMap(),
    listAudit: { countsAs: new Map(), firstItems: new Map(), items: [] },
    lossPolicy: resolveLossPolicy(options.lossPolicy),
    markCache: new WeakMap(),
    mdx: Boolean(codec.syntax.mdx),
    modelLocation: (n) =>
      (locate ??= createMarkdownModelLocator(document, { from }))(n),
    plainMarks: new Set(options.plainMarks ?? codec.options.plainMarks),
    preserveEmptyParagraphs: options.preserveEmptyParagraphs !== false,
    readRoots,
    report: diagnostics.report,
    spread: Boolean(options.spread),
    structureKeys: new WeakMap(),
  };
};

export const reportMetadataDiagnostics = (
  document: EditorDocumentValue,
  readRoots: ReadonlySet<RootKey>,
  fmReason: FrontmatterReason | null,
  lossPolicy: 'allow' | 'reject' | undefined,
  serialized: MarkdownDiagnostics,
  initial: readonly MarkdownDiagnostic[]
): MarkdownDiagnostics => {
  const diags = new MarkdownDiagnostics(initial);
  for (const root of Object.keys(document.roots ?? {})
    .filter((r) => !readRoots.has(r))
    .sort()) {
    diags.report({
      code: 'markdown-unsupported-root',
      impact: 'lossy',
      message: `Semantic Markdown omits document root "${root}".`,
      root,
      severity: 'warning',
    });
  }
  if (fmReason !== null) {
    diags.report({
      code: 'markdown-frontmatter-omitted',
      impact: 'lossy',
      message: `Markdown omits the front matter block at document metadata "${MARKDOWN_FRONTMATTER_KEY}": ${FM_MSGS[fmReason]}.`,
      reason: fmReason,
      severity: lossPolicy === 'allow' ? 'warning' : 'error',
    });
  }
  for (const key of Object.keys(document.meta ?? {})
    .filter((k) => k !== 'authored' && k !== MARKDOWN_FRONTMATTER_KEY)
    .sort()) {
    diags.report({
      code: 'markdown-unsupported-metadata',
      impact: 'lossy',
      key,
      message: `Semantic Markdown omits document metadata "${key}".`,
      severity: 'warning',
    });
  }
  serialized.all().forEach(diags.report);
  return diags;
};

export type WrittenBlocks = Readonly<{
  diagnostics: MarkdownDiagnostics;
  missingNotes: ReadonlySet<string>;
  readRoots: ReadonlySet<RootKey>;
  text: string;
}>;

export const writeMarkdownBlocks = (
  codec: MarkdownCodec,
  document: EditorDocumentValue,
  blocks: readonly Descendant[],
  from: number,
  options: MarkdownSerializeOptions &
    Readonly<{ format?: WriterStyleOptions | null }>
): WrittenBlocks => {
  const diagnostics = new MarkdownDiagnostics();
  const missingNotes = new Set<string>();
  const readRoots = new Set<RootKey>();
  const session = makeSession(
    codec,
    { ...document, children: blocks },
    options,
    diagnostics,
    readRoots,
    from
  );
  return {
    diagnostics,
    missingNotes,
    readRoots,
    text: buildBody(codec, session, blocks, options.format, (l) =>
      missingNotes.add(l)
    ),
  };
};

export const serializeMarkdownWithCodec = (
  codec: MarkdownCodec,
  document: EditorDocumentValue,
  options: MarkdownSerializeOptions &
    Readonly<{ format?: WriterStyleOptions | null }> = {},
  initialDiagnostics: readonly MarkdownDiagnostic[] = [],
  skipAssert = false
): MarkdownSerializeResult => {
  if (!skipAssert) codec.schema.assertDocument(document);
  const readRoots = new Set<RootKey>();
  const serialized = new MarkdownDiagnostics();
  const fm = writeStoredFrontmatter(document);
  const fmBlock = fm && 'block' in fm ? fm.block : null;
  const fmReason = fm && 'reason' in fm ? fm.reason : null;
  const session = makeSession(codec, document, options, serialized, readRoots);
  let data: string;
  if (fmBlock !== null && isFittedEmpty(codec, document)) data = fmBlock;
  else {
    const body = buildBody(codec, session, document.children, options.format);
    const ended = endLastLine(body);
    if (fmBlock !== null) data = fmBlock + ended;
    else {
      const hasMark = ended.startsWith(BYTE_ORDER_MARK);
      data =
        hasMark ||
        readsAsFrontmatter(ended) ||
        (hasMark && readsAsFrontmatter(ended.slice(1)))
          ? `\n${body}`
          : ended;
    }
  }
  const diags = reportMetadataDiagnostics(
    document,
    readRoots,
    fmReason,
    options.lossPolicy,
    serialized,
    initialDiagnostics
  );
  const failure = diags.failure();
  return failure
    ? Object.freeze({ diagnostics: failure, ok: false })
    : Object.freeze({ data, diagnostics: diags.warnings(), ok: true });
};

export const serializeMarkdownSliceWithCodec = (
  codec: MarkdownCodec,
  children: ElementNode[],
  roots?: ContentSlice['roots'],
  clipboardUnwrapTypes?: ReadonlySet<string>
): MarkdownSerializeResult => {
  const diags = new MarkdownDiagnostics();
  const session = makeSession(
    codec,
    { children, ...(roots ? { roots } : {}) },
    {},
    diags,
    new Set(),
    0,
    clipboardUnwrapTypes
  );
  const data = endLastLine(
    buildBody(codec, session, children, codec.options.format)
  );
  const failure = diags.failure();
  return failure
    ? Object.freeze({ diagnostics: failure, ok: false })
    : Object.freeze({ data, diagnostics: diags.warnings(), ok: true });
};

const toDoc = (
  src: EditorDocumentValue | DocumentValue | readonly Descendant[]
): EditorDocumentValue =>
  Array.isArray(src)
    ? { children: src as readonly ElementNode[] }
    : (src as EditorDocumentValue);

/** Serializes a live `Editor` to Markdown with structured diagnostics. */
export function serializeMarkdown<V extends Value = Value>(
  source: Editor,
  options?: Omit<MarkdownSerializeOptions<V>, 'plugins' | 'schema'>
): MarkdownSerializeResult;
/** Serializes a detached document value or block list to Markdown with structured diagnostics. */
export function serializeMarkdown(
  source: EditorDocumentValue | DocumentValue | readonly Descendant[],
  options: MarkdownSerializeOptions & {
    readonly plugins: readonly MarkdownPluginReference[];
  }
): MarkdownSerializeResult;
export function serializeMarkdown(
  source: Editor | EditorDocumentValue | DocumentValue | readonly Descendant[],
  options?: MarkdownSerializeOptions
): MarkdownSerializeResult {
  const isEd = isLiveEditor(source);
  if (isEd) assertOptionsObject('Markdown serialize', options, true);
  else assertDetachedPlugins('Markdown serialize', options);
  const opts = options ?? {};
  const lossPolicy = resolveLossPolicy(opts.lossPolicy);
  const projection = resolveFormatProjection(opts.projection);
  const livePending =
    isEd && opts.document === undefined && hasLivePendingAuthored(source);
  if (livePending && !projection) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const baseDoc =
    isEd && livePending && projection
      ? (projectLiveAuthoredDocument(
          source,
          projection
        ) as unknown as EditorDocumentValue)
      : isEd
        ? (opts.document ?? valueGet(source))
        : toDoc(source);
  const projected = projectDocumentForMarkdown(baseDoc, projection);
  const liveDiags: readonly MarkdownDiagnostic[] =
    livePending && projection && projected.diagnostics.length === 0
      ? [
          Object.freeze({
            code: 'authored-lossy-projection',
            impact: 'lossy',
            message: `Exported the "${projection}" projection of an authored document; suggestion metadata was omitted.`,
            projection,
            severity: 'warning',
          }),
        ]
      : [];
  const codec = isEd
    ? compileEditorCodec(source)
    : compileDetachedCodec(
        [MarkdownPlugin, ...(opts.plugins ?? [])],
        opts.schema
      );
  return serializeMarkdownWithCodec(
    codec,
    projected.document,
    { ...opts, lossPolicy },
    [...liveDiags, ...projected.diagnostics]
  );
}
