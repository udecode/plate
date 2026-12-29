import {
  ContentSlice,
  type Descendant,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
} from '../core';
import {
  assertErrorFirstDiagnostics,
  assertOptionsObject,
  repairLocation,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { cloneValidatedMdast, resolveMdastDecodeLimits } from './ast';
import { decodeRoots, type MarkdownPart } from './decode';
import {
  checkMarkdownTreeLimits,
  MarkdownDiagnostics,
  ReportedMarkdownFailureError,
  reportMarkdownByteLimit,
  reportMarkdownDepthLimit,
  utf8ByteLength,
} from './diagnostics';
import {
  blankMarkdownFrontmatter,
  BYTE_ORDER_MARK,
  extractLeadingFrontmatterFromMdast,
  MARKDOWN_FRONTMATTER_KEY,
  readMarkdownFrontmatter,
} from './frontmatter';
import { type Block, NestingError } from './grammar/blocks';
import { type OpenLinks, references, type References } from './grammar/text';
import type { DeserializeMdContext } from './mapping-types';
import type { Nodes, Point, Position, RootContent } from './mdast';
import {
  getMarkdownParagraphLanding,
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
  landsMarkdownParagraph,
  readSurroundings,
  UNLANDED_MARKDOWN_PARAGRAPH_TYPE,
} from './paragraphs';
import { getMarkdownParser, type MarkdownTree } from './parser';
import { sourcePoints } from './read';
import { resolveMarkdownReferences } from './references';
import {
  createConversionContext,
  getMergedOptionsDeserialize,
  type MarkdownRuntime,
} from './runtime';
import { cleanMarkdownDestinations } from './safety';
import type {
  EditorDocumentValue,
  MarkdownAstDecodePolicy,
  MarkdownDocumentParseResult,
  MarkdownFrontmatter,
  MarkdownParsePolicy,
  MarkdownSliceParseResult,
  MdRoot,
  Value,
} from './types';

/** Where a text stands in the source that it is a part of. */
export type TextPlace = Readonly<{
  /** The columns before its first line. */
  columns?: number;
  /** Source that the text leaves out behind its line number `behind`. */
  gap?: Readonly<{ behind: number; lines: number; offset: number }>;
  lines: number;
  offset: number;
}>;

type TreeOptions = Readonly<{
  /** The syntax nodes before this text, for the limit. */
  before?: number;
  /** The source goes on below this text. */
  goesOn?: boolean;
  place?: TextPlace;
  refs?: References;
  /** One more block tag. */
  tag?: string;
  /** More text may follow. */
  unfinished?: OpenLinks;
}>;

const movePoint = (
  { column, line, offset }: Point,
  { columns = 0, gap, lines, offset: before }: TextPlace
): Point => {
  const { lines: moreLines, offset: more } =
    gap && line > gap.behind ? gap : { lines: 0, offset: 0 };

  return {
    column: column + (line === 1 ? columns : 0),
    line: line + lines + moreLines,
    ...(offset === undefined ? {} : { offset: offset + before + more }),
  };
};

const moveNodes = (node: Nodes, place: TextPlace): void => {
  const move = ({ end, start }: Position): Position => ({
    end: movePoint(end, place),
    start: movePoint(start, place),
  });
  const { markdownTag: tag } = (node.data ?? {}) as {
    markdownTag?: { close?: Position; open: Position };
  };

  if (node.position) node.position = move(node.position);
  if (tag) {
    tag.open = move(tag.open);
    if (tag.close) tag.close = move(tag.close);
  }
  if ('children' in node) {
    for (const child of node.children) moveNodes(child, place);
  }
};

/**
 * Reads the tree of a text, with its limits checked and its addresses cleaned.
 * Throws after a report when the text goes over a limit.
 */
export const readTree = (
  runtime: MarkdownRuntime,
  text: string,
  { limits, lossPolicy, report, sourceLocation }: DeserializeMdContext,
  { before, place, ...options }: TreeOptions = {}
): MarkdownTree => {
  const { maxDepth } = limits;
  let read: MarkdownTree;

  try {
    read = getMarkdownParser(runtime).parse(text, {
      from: place?.offset ? 0 : undefined,
      maxDepth,
      ...options,
    });
  } catch (error) {
    if (!(error instanceof NestingError)) throw error;
    reportMarkdownDepthLimit(maxDepth + 1, maxDepth, report);
    throw new ReportedMarkdownFailureError();
  }
  const { tree } = read;

  if (place) moveNodes(tree, place);
  if (!checkMarkdownTreeLimits(tree, limits, report, before)) {
    throw new ReportedMarkdownFailureError();
  }
  cleanMarkdownDestinations(tree, {
    lossPolicy,
    phase: 'parse',
    report,
    sourceLocation,
  });

  return read;
};

export type ConvertOptions = Omit<TreeOptions, 'tag'> &
  Readonly<{
    /** The text is one paragraph, so no HTML block decodes on its own. */
    inline?: boolean;
    /** The block before the text. */
    previous?: RootContent | null;
    /** The source that `text` is a part of. */
    source?: string;
  }>;

type ConvertedText = MarkdownTree &
  Readonly<{ parts: readonly MarkdownPart[] }>;

/** Turns a text into nodes, or returns null after it reported a failure. */
export const convertText = (
  runtime: MarkdownRuntime,
  text: string,
  policy: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics,
  { inline, previous, source = text, ...options }: ConvertOptions = {}
): ConvertedText | null => {
  const context: DeserializeMdContext = {
    ...getMergedOptionsDeserialize(runtime, policy, diagnostics, source),
    isUnfinished: !!options.unfinished,
  };

  try {
    const read = readTree(runtime, text, context, options);
    const { children } = read.tree;

    return {
      ...read,
      parts: decodeRoots(
        children,
        inline
          ? context
          : {
              ...context,
              ...readSurroundings(read.tree, context),
            },
        previous
      ),
    };
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) return null;
    throw error;
  }
};

export const nodesOf = (parts: readonly MarkdownPart[]): Descendant[] =>
  parts.flatMap(({ nodes }) => nodes);

const reportUnlandedParagraph = (
  diagnostics: MarkdownDiagnostics,
  message: string,
  path?: readonly number[]
) =>
  diagnostics.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message,
    ...(path ? { model: Object.freeze({ path }) } : {}),
    nodeType: 'paragraph',
    owner: 'markdown',
    phase: 'parse',
    severity: 'error',
  });

/** Whether the schema uses the type that Markdown reserves for its paragraphs. */
export const checkUnlandedParagraphConflict = (
  { registry, state }: MarkdownRuntime,
  diagnostics: MarkdownDiagnostics
): boolean => {
  if (
    !landsMarkdownParagraph(registry) ||
    !state.schema.element(UNLANDED_MARKDOWN_PARAGRAPH_TYPE)
  ) {
    return false;
  }
  reportUnlandedParagraph(
    diagnostics,
    `The schema declares "${UNLANDED_MARKDOWN_PARAGRAPH_TYPE}", which Markdown reserves for its own paragraph.`
  );

  return true;
};

/**
 * Checks the size of a source, and replaces each lone surrogate, which no file
 * can hold. Returns null after it reported a failure.
 */
export const admitSource = (
  source: string,
  { limits, lossPolicy }: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics
): string | null => {
  const { maxBytes } = resolveTextParseLimits('Markdown', limits);

  if (
    reportMarkdownByteLimit(utf8ByteLength(source).bytes, maxBytes, diagnostics)
  ) {
    return null;
  }
  if (source.isWellFormed()) return source;
  const isAllowed = resolveLossPolicy(lossPolicy) === 'allow';

  reportMalformedText(source, isAllowed, diagnostics);

  return isAllowed ? source.toWellFormed() : null;
};

export const reportMalformedText = (
  source: string,
  isAllowed: boolean,
  diagnostics: MarkdownDiagnostics
): void => {
  const text = source.toWellFormed();
  let at = 0;

  while (source[at] === text[at]) at += 1;
  const point = sourcePoints(source);

  diagnostics.report({
    code: 'markdown-malformed-text',
    impact: 'lossy',
    message: 'Markdown has a lone UTF-16 surrogate, which U+FFFD replaces.',
    severity: isAllowed ? 'warning' : 'error',
    source: { end: point(at + 1), excerpt: '\uFFFD', start: point(at) },
  });
};

const convertSource = (
  runtime: MarkdownRuntime,
  source: string,
  policy: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics,
  options?: ConvertOptions & Readonly<{ text?: string }>
): ConvertedText | null => {
  if (checkUnlandedParagraphConflict(runtime, diagnostics)) return null;
  const { text = source, ...rest } = options ?? {};
  const read = convertText(runtime, text, policy, diagnostics, {
    source,
    ...rest,
  });

  return read && !diagnostics.failure() ? read : null;
};

/** The blocks of converted nodes, with a paragraph around each inline run. */
export const normalizeDocumentChildren = (
  { registry, state }: MarkdownRuntime,
  children: readonly Descendant[]
): ElementNode[] =>
  groupMarkdownInlineRuns(children, {
    isBlock: (node) => !state.schema.isInline(node),
    paragraphType: getMarkdownParagraphType(registry),
  });

const findMarkdownParagraph = (
  nodes: readonly Descendant[],
  path: readonly number[]
): readonly number[] | undefined => {
  for (const [index, node] of nodes.entries()) {
    if (!isElementNode(node)) continue;
    if (node.type === UNLANDED_MARKDOWN_PARAGRAPH_TYPE) return [...path, index];

    const found = findMarkdownParagraph(node.children, [...path, index]);

    if (found) return found;
  }

  return undefined;
};

const reportSchemaInvalid = (
  error: unknown,
  diagnostics: MarkdownDiagnostics
) => {
  if (!(error instanceof EditorSchemaValidationError)) throw error;
  const rawDiags = (
    error as unknown as {
      readonly diagnostics?: ReadonlyArray<{
        readonly message: string;
        readonly path: readonly number[];
        readonly property?: { readonly key: string };
        readonly root: string | null;
      }>;
    }
  ).diagnostics;
  const schema = rawDiags?.[0] ?? {
    message: error.message,
    path: [] as readonly number[],
    root: null,
  };

  diagnostics.report({
    code: 'markdown-schema-invalid',
    message: schema.message,
    model: Object.freeze({
      path: schema.path,
      ...(schema.property ? { property: schema.property.key } : {}),
      ...(schema.root === null ? {} : { root: schema.root }),
    }),
    schema,
    severity: 'error',
  });
};

export const failedMarkdownParse = (diagnostics: MarkdownDiagnostics) =>
  Object.freeze({
    diagnostics: assertErrorFirstDiagnostics('Markdown', diagnostics.all()),
    ok: false as const,
  });

/** Whether no Markdown paragraph is left without a block to land in. */
export const checkParagraphsLand = (
  { registry }: MarkdownRuntime,
  nodes: readonly Descendant[],
  diagnostics: MarkdownDiagnostics
): boolean => {
  const unlanded =
    landsMarkdownParagraph(registry) && findMarkdownParagraph(nodes, []);

  if (!unlanded) return true;
  reportUnlandedParagraph(
    diagnostics,
    'No paragraph plugin is installed, and only a document parse lands a Markdown paragraph.',
    unlanded
  );

  return false;
};

export const checkFragment = (
  { state }: MarkdownRuntime,
  nodes: readonly Descendant[],
  diagnostics: MarkdownDiagnostics
): boolean => {
  try {
    state.schema.assertFragment(nodes);
  } catch (error) {
    reportSchemaInvalid(error, diagnostics);

    return false;
  }

  return true;
};

/** The frozen blocks of converted nodes, or null when the schema refuses them. */
export const deliverBlocks = (
  runtime: MarkdownRuntime,
  parsed: readonly Descendant[],
  diagnostics: MarkdownDiagnostics
): readonly Descendant[] | null => {
  const { content } = ContentSlice.closed(
    normalizeDocumentChildren(runtime, parsed)
  );

  return checkParagraphsLand(runtime, content, diagnostics) &&
    checkFragment(runtime, content, diagnostics)
    ? content
    : null;
};

const landMarkdownParagraphs = (
  runtime: MarkdownRuntime,
  children: readonly ElementNode[],
  diagnostics: MarkdownDiagnostics
): ElementNode[] => {
  const { schema } = runtime.state;

  return children.map((node, index) => {
    if (node.type !== UNLANDED_MARKDOWN_PARAGRAPH_TYPE) {
      const nested = findMarkdownParagraph(node.children, [index]);

      if (nested) {
        reportUnlandedParagraph(
          diagnostics,
          `No paragraph plugin is installed, so a Markdown paragraph inside "${node.type}" has no block to land in.`,
          nested
        );
      }

      return node;
    }

    const fallback = getMarkdownParagraphLanding(schema, index);

    if (
      !fallback ||
      node.children.some(
        (child) =>
          isElementNode(child) &&
          !schema.allowsElementType(fallback.type, child.type)
      )
    ) {
      reportUnlandedParagraph(
        diagnostics,
        `No paragraph plugin is installed, and the root's default block at position ${index} cannot hold a Markdown paragraph's text.`,
        [index]
      );

      return node;
    }

    const { children: inline, type: _type, ...properties } = node;
    const kept: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(properties)) {
      if (schema.property({ key, placement: 'element', type: fallback.type })) {
        kept[key] = value;
        continue;
      }
      diagnostics.report({
        code: 'markdown-property-omitted',
        impact: 'lossy',
        key,
        message: `Markdown paragraph property "${key}" is not declared on "${fallback.type}" and was omitted.`,
        model: Object.freeze({ path: [index], property: key }),
        owner: 'markdown',
        phase: 'parse',
        reason: 'unsupported',
        severity: 'warning',
      });
    }

    return { ...fallback, ...kept, children: inline };
  });
};

const fitMarkdownDocument = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  { lossPolicy }: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics
) => {
  const report = runtime.state.schema.fitDocumentWithReport(document);

  for (const repair of report.repairs) {
    diagnostics.report({
      code: 'markdown-schema-repair',
      impact: repair.impact,
      inputs: Object.freeze(repair.inputs.map(repairLocation)),
      message:
        repair.impact === 'lossy'
          ? repair.message
          : `Markdown schema fitting applied "${repair.code}".`,
      outputs: Object.freeze(repair.outputs.map(repairLocation)),
      owner: repair.owner,
      repair: repair.code,
      severity:
        repair.impact === 'lossy' && lossPolicy !== 'allow'
          ? 'error'
          : 'warning',
    });
  }

  return report.document;
};

const deliverDocument = <V extends Value>(
  runtime: MarkdownRuntime,
  policy: MarkdownParsePolicy,
  frontmatter: MarkdownFrontmatter | null,
  blocks: readonly ElementNode[],
  diagnostics: MarkdownDiagnostics
): MarkdownDocumentParseResult<V> => {
  // Fitting copies the blocks, so a document parse needs no frozen snapshot.
  const input = Object.freeze({
    children: landsMarkdownParagraph(runtime.registry)
      ? landMarkdownParagraphs(runtime, blocks, diagnostics)
      : blocks,
    ...(frontmatter
      ? {
          meta: {
            [MARKDOWN_FRONTMATTER_KEY]: {
              format: frontmatter.format,
              value: frontmatter.value,
            },
          },
        }
      : {}),
  });
  let document: EditorDocumentValue | undefined;

  if (!diagnostics.failure()) {
    try {
      document = fitMarkdownDocument(runtime, input, policy, diagnostics);
      if (!diagnostics.failure()) {
        runtime.state.schema.assertDocument(document);
      }
    } catch (error) {
      reportSchemaInvalid(error, diagnostics);
    }
  }
  if (!document || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    document: document as EditorDocumentValue<V>,
    ok: true,
  });
};

export const decodeMdastWithRuntime = <V extends Value = Value>(
  runtime: MarkdownRuntime,
  ast: MdRoot,
  options: MarkdownAstDecodePolicy = {}
): MarkdownDocumentParseResult<V> => {
  assertOptionsObject('Markdown AST decode', options, true);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const limits = resolveMdastDecodeLimits(options.limits);
  const diagnostics = new MarkdownDiagnostics();
  const { report } = diagnostics;
  const failed = () => failedMarkdownParse(diagnostics);

  if (checkUnlandedParagraphConflict(runtime, diagnostics)) return failed();
  const cloned = cloneValidatedMdast(ast, limits, lossPolicy, report);

  if (!cloned || diagnostics.failure()) return failed();
  const { characters, root } = cloned;
  const frontmatter = extractLeadingFrontmatterFromMdast(
    root,
    lossPolicy,
    report
  );

  if (diagnostics.failure()) return failed();
  resolveMarkdownReferences(root, {
    initialCharacters: characters,
    lossPolicy,
    maxCharacters: limits.maxCharacters,
    normalize: true,
    report,
    unwrapUnresolved: true,
  });
  if (diagnostics.failure()) return failed();
  cleanMarkdownDestinations(root, { lossPolicy, phase: 'parse', report });
  if (diagnostics.failure()) return failed();
  let parts: readonly MarkdownPart[];

  try {
    const context = createConversionContext(runtime);

    parts = decodeRoots(root.children, {
      ...context,
      ...readSurroundings(root, { ...context, mappings: runtime.formats }),
      limits: {
        maxBytes: limits.maxCharacters,
        maxDepth: limits.maxDepth,
        maxNodes: limits.maxNodes,
      },
      lossPolicy,
      mappings: runtime.formats,
      report,
      sourceLocation: () => undefined,
      state: runtime.state,
      textWire: false,
    });
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) return failed();
    throw error;
  }
  if (diagnostics.failure()) return failed();

  return deliverDocument<V>(
    runtime,
    { lossPolicy },
    frontmatter,
    normalizeDocumentChildren(runtime, nodesOf(parts)),
    diagnostics
  );
};

const checkPolicy = (label: string, policy: MarkdownParsePolicy): void => {
  assertOptionsObject(label, policy, true);
  resolveLossPolicy(policy.lossPolicy);
  resolveTextParseLimits('Markdown', policy.limits);
};

/** Parses a document, and also returns its blocks and what the reader found. */
export const readMarkdownDocument = <V extends Value = Value>(
  runtime: MarkdownRuntime,
  input: string,
  policy: MarkdownParsePolicy = {}
): Readonly<{
  blocks: readonly ElementNode[];
  growing: Block | null;
  parts: readonly MarkdownPart[];
  refs: References;
  result: MarkdownDocumentParseResult<V>;
  /** Where the first line starts that text below the source could still change. */
  unsure: number;
}> => {
  checkPolicy('Markdown parse', policy);
  const diagnostics = new MarkdownDiagnostics();
  const source = admitSource(input, policy, diagnostics);
  const frontmatter = source === null ? null : readMarkdownFrontmatter(source);
  const refs = references();
  const read =
    source === null
      ? null
      : convertSource(runtime, source, policy, diagnostics, {
          refs,
          text: frontmatter
            ? blankMarkdownFrontmatter(source, frontmatter.end)
            : source,
        });

  if (!read) {
    return {
      blocks: [],
      growing: null,
      parts: [],
      refs,
      result: failedMarkdownParse(diagnostics),
      unsure: 0,
    };
  }
  const { growing, parts, unsure } = read;
  const blocks = normalizeDocumentChildren(runtime, nodesOf(parts));

  return {
    blocks,
    growing,
    parts,
    refs,
    unsure,
    result: deliverDocument<V>(
      runtime,
      policy,
      frontmatter,
      blocks,
      diagnostics
    ),
  };
};

export const parseMarkdownDocumentWithRuntime = <V extends Value = Value>(
  runtime: MarkdownRuntime,
  source: string,
  policy?: MarkdownParsePolicy
): MarkdownDocumentParseResult<V> =>
  readMarkdownDocument<V>(runtime, source, policy).result;

/** Parses a slice, and also returns the blocks of its source. */
export const readMarkdownSlice = (
  runtime: MarkdownRuntime,
  input: string,
  policy: MarkdownParsePolicy = {}
): Readonly<{
  parts: readonly MarkdownPart[];
  result: MarkdownSliceParseResult;
}> => {
  checkPolicy('Markdown slice parse', policy);
  const diagnostics = new MarkdownDiagnostics();
  const source = admitSource(input, policy, diagnostics);
  const parts =
    (source !== null &&
      convertSource(runtime, source, policy, diagnostics)?.parts) ||
    null;
  const content = parts && deliverBlocks(runtime, nodesOf(parts), diagnostics);

  if (!content) {
    return { parts: [], result: failedMarkdownParse(diagnostics) };
  }

  return {
    parts,
    result: Object.freeze({
      diagnostics: diagnostics.warnings(),
      ok: true,
      slice: Object.freeze({ content, openEnd: 0, openStart: 0 }),
    }),
  };
};

export const parseMarkdownSliceWithRuntime = (
  runtime: MarkdownRuntime,
  source: string,
  policy?: MarkdownParsePolicy
): MarkdownSliceParseResult =>
  readMarkdownSlice(runtime, source, policy).result;

const whitespace = (text: string): Descendant[] => (text ? [{ text }] : []);

/** Splits inline source into its content and the space around it. */
export const splitInline = (
  source: string
): Readonly<{
  end: Descendant[];
  place: TextPlace;
  start: Descendant[];
  text: string;
}> => {
  const from = source.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
  const body = source.slice(from);
  const text = body.trimStart();
  const space = body.slice(0, body.length - text.length);
  const lines = space.split(/\r\n?|\n/);
  const last = lines.pop() ?? '';

  return {
    end: whitespace(text.slice(text.trimEnd().length)),
    place: {
      columns: last.length + (lines.length > 0 ? 0 : from),
      lines: lines.length,
      offset: from + space.length,
    },
    start: whitespace(space),
    text,
  };
};

/** The content of the one paragraph that inline source may have. */
export const deliverInline = (
  runtime: MarkdownRuntime,
  parts: readonly MarkdownPart[],
  diagnostics: MarkdownDiagnostics
): readonly Descendant[] | null => {
  const blocks = normalizeDocumentChildren(runtime, nodesOf(parts));
  const [block] = blocks;

  if (
    blocks.length === 1 &&
    block.type === getMarkdownParagraphType(runtime.registry)
  ) {
    return block.children;
  }
  diagnostics.report({
    actual: blocks.length,
    code: 'markdown-inline-blocks',
    message:
      blocks.length > 1
        ? `Inline Markdown produced ${blocks.length} blocks. Use parseSlice for block content.`
        : `Inline Markdown produced a "${block?.type}" block. Use parseSlice for block content.`,
    severity: 'error',
  });

  return null;
};

export const parseMarkdownInlineWithRuntime = (
  runtime: MarkdownRuntime,
  input: string,
  policy: MarkdownParsePolicy = {}
): MarkdownSliceParseResult => {
  checkPolicy('Markdown inline parse', policy);
  const diagnostics = new MarkdownDiagnostics();
  const source = admitSource(input, policy, diagnostics);

  if (source === null) return failedMarkdownParse(diagnostics);
  const { end, place, start, text } = splitInline(source);
  let children: readonly Descendant[] = start;

  if (text) {
    const read = convertSource(runtime, source, policy, diagnostics, {
      inline: true,
      place,
      text: text.trimEnd(),
    });
    const content = read && deliverInline(runtime, read.parts, diagnostics);

    if (!content) return failedMarkdownParse(diagnostics);
    children = [...start, ...content, ...end];
    if (!checkFragment(runtime, children, diagnostics)) {
      return failedMarkdownParse(diagnostics);
    }
  }

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    ok: true,
    slice: ContentSlice.closed(children),
  });
};
