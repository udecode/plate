import {
  type ContentSlice,
  type Descendant,
  type ElementNode,
  isElementNode,
  type RootKey,
  sameValue,
} from '../core';
import { resolveLossPolicy } from '../interchange/conversion-laws';
import { createMarkdownModelLocator, MarkdownDiagnostics } from './diagnostics';
import { convertNodesSerialize } from './encode';
import {
  BYTE_ORDER_MARK,
  createFrontmatterMdastNode,
  hasMarkdownFrontmatterShape,
  isMarkdownFrontmatter,
  MARKDOWN_FRONTMATTER_KEY,
  opensMarkdownFrontmatterFence,
  prependFrontmatterNode,
  readMarkdownFrontmatter,
  writeMarkdownFrontmatter,
} from './frontmatter';
import type { SerializeMdContext } from './mapping-types';
import type { Parent, Root } from './mdast';
import { getMarkdownParser, getMarkdownWriter } from './parser';
import { joinTexts, readMarkdown } from './read';
import {
  allocateMarkdownFootnoteLabels,
  resolveMarkdownReferences,
} from './references';
import { finishMarkdownLists } from './rules/lists';
import {
  createConversionContext,
  getMergedOptionsSerialize,
  type MarkdownRuntime,
} from './runtime';
import {
  cleanMarkdownDestinations,
  isGfmAlertText,
  type MarkdownReader,
  readRawMarkdown,
  writeMathSafely,
} from './safety';
import type {
  EditorDocumentValue,
  MarkdownAstEncodePolicy,
  MarkdownAstEncodeResult,
  MarkdownDiagnostic,
  MarkdownSerializePolicy,
  MarkdownSerializeResult,
} from './types';

export type MarkdownFrontmatterOmitted = Extract<
  MarkdownDiagnostic,
  { code: 'markdown-frontmatter-omitted' }
>;

const FRONTMATTER_OMITTED_MESSAGES: Record<
  MarkdownFrontmatterOmitted['reason'],
  string
> = {
  format: 'its format is neither "yaml" nor "toml"',
  shape:
    'it is not an object of exactly a string "format" and a string "value"',
  unreadable: 'the written block would not read back as the same value',
};

export const writeStoredMarkdownFrontmatter = (
  document: EditorDocumentValue
):
  | Readonly<{ block: string }>
  | Readonly<{ reason: MarkdownFrontmatterOmitted['reason'] }>
  | null => {
  const stored = document.meta?.[MARKDOWN_FRONTMATTER_KEY];

  if (stored === undefined) return null;
  if (!hasMarkdownFrontmatterShape(stored)) return { reason: 'shape' };
  if (!isMarkdownFrontmatter(stored)) return { reason: 'format' };

  const block = writeMarkdownFrontmatter(stored);

  return block === null ? { reason: 'unreadable' } : { block };
};

const withoutElementIds = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.map((node) => {
    if (!isElementNode(node)) return node;

    const { id: _id, ...kept } = node;

    return { ...kept, children: withoutElementIds(node.children) };
  });

const isFittedEmptyDocument = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue
) => {
  const fitted = runtime.state.schema.fitDocument({ children: [] }).children;

  if (document.children.length !== fitted.length) return false;

  return sameValue(
    withoutElementIds(document.children),
    withoutElementIds(fitted)
  );
};

// mdast types name only `yaml`; remark-frontmatter's TOML preset emits `toml`.
const isFrontmatterKind = (kind: string | undefined) =>
  kind === 'yaml' || kind === 'toml';

/**
 * Whether the output reads as front matter once a UTF-8 file holds it, which
 * replaces each lone surrogate.
 */
export const readsAsMarkdownFrontmatter = (
  runtime: MarkdownRuntime,
  data: string
): boolean => {
  if (!opensMarkdownFrontmatterFence(data)) return false;

  const { processor, read } = getMarkdownParser(runtime);
  const file = data.toWellFormed();

  if (readMarkdownFrontmatter(file)) return true;

  return !!processor && isFrontmatterKind(read(file).children[0]?.type);
};

const endLastLine = (text: string): string =>
  text && !/[\n\r]$/.test(text) ? `${text}\n` : text;

const writeMarkdownDocument = (
  runtime: MarkdownRuntime,
  context: SerializeMdContext,
  frontmatter: string | null,
  writeBody: () => string
): string => {
  /** A writer for the root may put a byte-order mark before everything. */
  const rootMark = () => {
    const { write } = getMarkdownWriter(
      getMarkdownParser(runtime),
      context.remarkStringifyOptions
    );
    const empty = write({ children: [], type: 'root' });

    return empty.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : '';
  };
  const putFirst = (text: string, body: string) => {
    const mark = body.startsWith(BYTE_ORDER_MARK) ? rootMark() : '';

    return mark + text + body.slice(mark.length);
  };

  if (
    frontmatter !== null &&
    isFittedEmptyDocument(runtime, context.document)
  ) {
    return rootMark() + frontmatter;
  }
  const body = writeBody();
  const data = endLastLine(body);

  if (frontmatter !== null) return putFirst(frontmatter, data);
  const hasMark = data.startsWith(BYTE_ORDER_MARK);
  /** Whether text at the start would read as a byte-order mark. */
  const isMark = hasMark && !rootMark();

  return isMark ||
    readsAsMarkdownFrontmatter(runtime, data) ||
    // A file read may drop the mark.
    (hasMark && readsAsMarkdownFrontmatter(runtime, data.slice(1)))
    ? putFirst('\n', body)
    : data;
};

const readCommonMark: MarkdownReader = (source) => readMarkdown(source).tree;

export const reportMissingNote = (
  label: string,
  report: MarkdownDiagnostics['report']
): void =>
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

const lowerGfmAlertTextToHtml = (parent: { children: Parent['children'] }) => {
  for (let index = 0; index < parent.children.length; index++) {
    const child = parent.children[index];

    if (child.type === 'inlineCode' && child.value === '') {
      parent.children.splice(index, 1);
      index -= 1;
      continue;
    }
    if (child.type === 'text' && isGfmAlertText(child)) {
      parent.children[index] = { type: 'html', value: child.value };
      continue;
    }
    if ('children' in child) {
      lowerGfmAlertTextToHtml(child);
    }
  }
};

/** Hears each footnote that a tree refers to but does not define. */
type MissingNote = (label: string) => void;

const buildMarkdownAstBody = (
  runtime: MarkdownRuntime,
  context: SerializeMdContext,
  onMissingNote: MissingNote = (label) =>
    reportMissingNote(label, context.report)
): Root => {
  const tree: Root = {
    children: convertNodesSerialize(context.value, context),
    type: 'root',
  };

  if (context.mdx) {
    const { syntax } = getMarkdownParser(runtime);

    readRawMarkdown(
      tree,
      (source) => {
        const { tree: read } = readMarkdown(source, {
          ...syntax,
          mdx: false,
          tags: undefined,
        });

        resolveMarkdownReferences(read);
        joinTexts(read);

        return read;
      },
      () =>
        context.report({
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
  finishMarkdownLists(tree, context);
  cleanMarkdownDestinations(tree, {
    lossPolicy: context.lossPolicy,
    phase: 'serialize',
    report: context.report,
  });
  allocateMarkdownFootnoteLabels(tree, onMissingNote);

  return tree;
};

const writeMarkdownBody = (
  runtime: MarkdownRuntime,
  context: SerializeMdContext,
  onMissingNote?: MissingNote
): string => {
  const { transform, write } = getMarkdownWriter(
    getMarkdownParser(runtime),
    context.remarkStringifyOptions
  );
  const tree = buildMarkdownAstBody(runtime, context, onMissingNote);

  lowerGfmAlertTextToHtml(tree);
  const transformed = transform(tree);

  writeMathSafely(transformed, readCommonMark);

  return write(transformed, {
    misread: ({ type }) =>
      context.report({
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
      context.report({
        action: 'dropped',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: `Markdown cannot write "${type}": neither the "syntax" option nor a remark plugin has a writer for it.`,
        nodeType: type,
        owner: 'markdown',
        phase: 'serialize',
        severity: context.lossPolicy === 'allow' ? 'warning' : 'error',
      }),
  });
};

/** Blocks of a document, written as a part of a longer text. */
export type WrittenBlocks = Readonly<{
  diagnostics: MarkdownDiagnostics;
  /** Footnotes that the blocks refer to but do not define. */
  missingNotes: ReadonlySet<string>;
  /** The roots of the document that the blocks show. */
  readRoots: ReadonlySet<RootKey>;
  text: string;
}>;

/** Writes the `blocks` that start at the index `from` of a document. */
export const writeMarkdownBlocks = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  blocks: readonly Descendant[],
  from: number,
  options: MarkdownSerializePolicy
): WrittenBlocks => {
  const diagnostics = new MarkdownDiagnostics();
  const missingNotes = new Set<string>();
  const readRoots = new Set<RootKey>();
  let locate: ReturnType<typeof createMarkdownModelLocator> | undefined;
  const text = writeMarkdownBody(
    runtime,
    {
      ...getMergedOptionsSerialize(
        runtime,
        options,
        document,
        diagnostics,
        readRoots
      ),
      modelLocation: (node) =>
        (locate ??= createMarkdownModelLocator(
          { ...document, children: blocks },
          { from }
        ))(node),
      value: [...blocks],
    },
    (label) => missingNotes.add(label)
  );

  return { diagnostics, missingNotes, readRoots, text };
};

/** Puts what a document as a whole loses before what its blocks lose. */
export const reportDocumentMetadataDiagnostics = (
  document: EditorDocumentValue,
  readRoots: ReadonlySet<RootKey>,
  frontmatterReason: MarkdownFrontmatterOmitted['reason'] | null,
  lossPolicy: 'allow' | 'reject' | undefined,
  serialized: MarkdownDiagnostics,
  initialDiagnostics: readonly MarkdownDiagnostic[]
): MarkdownDiagnostics => {
  const diagnostics = new MarkdownDiagnostics(initialDiagnostics);

  Object.keys(document.roots ?? {})
    .filter((root) => !readRoots.has(root))
    .sort()
    .forEach((root) => {
      diagnostics.report({
        code: 'markdown-unsupported-root',
        impact: 'lossy',
        message: `Semantic Markdown omits document root "${root}".`,
        root,
        severity: 'warning',
      });
    });
  if (frontmatterReason !== null) {
    diagnostics.report({
      code: 'markdown-frontmatter-omitted',
      impact: 'lossy',
      message: `Markdown omits the front matter block at document metadata "${MARKDOWN_FRONTMATTER_KEY}": ${FRONTMATTER_OMITTED_MESSAGES[frontmatterReason]}.`,
      reason: frontmatterReason,
      severity: lossPolicy === 'allow' ? 'warning' : 'error',
    });
  }
  Object.keys(document.meta ?? {})
    .filter((key) => key !== 'authored' && key !== MARKDOWN_FRONTMATTER_KEY)
    .sort()
    .forEach((key) => {
      diagnostics.report({
        code: 'markdown-unsupported-metadata',
        impact: 'lossy',
        key,
        message: `Semantic Markdown omits document metadata "${key}".`,
        severity: 'warning',
      });
    });
  serialized.all().forEach(diagnostics.report);

  return diagnostics;
};

const runDocumentSerialize = <TValue>(
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  lossPolicy: 'allow' | 'reject' | undefined,
  initialDiagnostics: readonly MarkdownDiagnostic[],
  internalOptions: Readonly<{ skipAssertDocument?: boolean }> | undefined,
  build: (
    readRoots: Set<RootKey>,
    serialized: MarkdownDiagnostics
  ) => Readonly<{
    frontmatterReason: MarkdownFrontmatterOmitted['reason'] | null;
    value: TValue;
  }>
): Readonly<{ diagnostics: MarkdownDiagnostics; value: TValue }> => {
  if (!internalOptions?.skipAssertDocument) {
    runtime.state.schema.assertDocument(document);
  }
  const readRoots = new Set<RootKey>();
  const serialized = new MarkdownDiagnostics();
  const { frontmatterReason, value } = build(readRoots, serialized);
  const diagnostics = reportDocumentMetadataDiagnostics(
    document,
    readRoots,
    frontmatterReason,
    lossPolicy,
    serialized,
    initialDiagnostics
  );

  return { diagnostics, value };
};

const finishMarkdownSerialize = (
  data: string,
  diagnostics: MarkdownDiagnostics
): MarkdownSerializeResult => {
  const failure = diagnostics.failure();

  if (failure) return Object.freeze({ diagnostics: failure, ok: false });

  return Object.freeze({
    data,
    diagnostics: diagnostics.warnings(),
    ok: true,
  });
};

export const serializeMarkdownWithRuntime = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  options: MarkdownSerializePolicy = {},
  initialDiagnostics: readonly MarkdownDiagnostic[] = [],
  internalOptions?: Readonly<{ skipAssertDocument?: boolean }>
): MarkdownSerializeResult => {
  const { diagnostics, value } = runDocumentSerialize(
    runtime,
    document,
    options.lossPolicy,
    initialDiagnostics,
    internalOptions,
    (readRoots, serialized) => {
      const frontmatter = writeStoredMarkdownFrontmatter(document);
      const context = getMergedOptionsSerialize(
        runtime,
        options,
        document,
        serialized,
        readRoots
      );

      return {
        frontmatterReason:
          frontmatter && 'reason' in frontmatter ? frontmatter.reason : null,
        value: writeMarkdownDocument(
          runtime,
          context,
          frontmatter && 'block' in frontmatter ? frontmatter.block : null,
          () => writeMarkdownBody(runtime, context)
        ),
      };
    }
  );

  return finishMarkdownSerialize(value, diagnostics);
};

export const encodeMdastWithRuntime = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  options: MarkdownAstEncodePolicy = {},
  initialDiagnostics: readonly MarkdownDiagnostic[] = [],
  internalOptions?: Readonly<{ skipAssertDocument?: boolean }>
): MarkdownAstEncodeResult => {
  const { diagnostics, value: ast } = runDocumentSerialize(
    runtime,
    document,
    options.lossPolicy,
    initialDiagnostics,
    internalOptions,
    (readRoots, serialized) => {
      const frontmatter = createFrontmatterMdastNode(document);
      let locate: ReturnType<typeof createMarkdownModelLocator> | undefined;
      const body = buildMarkdownAstBody(runtime, {
        ...createConversionContext(runtime),
        document,
        lossPolicy: resolveLossPolicy(options.lossPolicy),
        mappings: runtime.formats,
        modelLocation: (node) =>
          (locate ??= createMarkdownModelLocator(document))(node),
        plainMarks: null,
        readRoots,
        remarkStringifyOptions: null,
        report: serialized.report,
        state: runtime.state,
        textWire: false,
        value: [...document.children],
      });

      return {
        frontmatterReason:
          frontmatter && 'reason' in frontmatter ? frontmatter.reason : null,
        value:
          frontmatter && 'node' in frontmatter
            ? prependFrontmatterNode(body, frontmatter.node)
            : body,
      };
    }
  );
  const failure = diagnostics.failure();

  if (failure) return Object.freeze({ diagnostics: failure, ok: false });

  return Object.freeze({
    ast,
    diagnostics: diagnostics.warnings(),
    ok: true,
  });
};

export const serializeMarkdownSliceWithRuntime = (
  runtime: MarkdownRuntime,
  children: ElementNode[],
  roots?: ContentSlice['roots'],
  clipboardUnwrapTypes?: ReadonlySet<string>
) => {
  const diagnostics = new MarkdownDiagnostics();
  const body = writeMarkdownBody(
    runtime,
    getMergedOptionsSerialize(
      runtime,
      {},
      { children, ...(roots ? { roots } : {}) },
      diagnostics,
      undefined,
      clipboardUnwrapTypes
    )
  );

  return finishMarkdownSerialize(endLastLine(body), diagnostics);
};
