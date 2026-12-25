import { isElementNode } from '../../../core';
import {
  assertErrorFirstDiagnostics,
  assertOptionsObject,
  repairLocation,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import { mdastToSlate } from '../deserializer/mdastToSlate';
import type { Nodes, Root } from '../mdast';
import type {
  DeserializeMdContext,
  MarkdownAstDecodePolicy,
  MarkdownDiagnostic,
  MarkdownDocumentParseResult,
  MarkdownFrontmatter,
  MarkdownParsePolicy,
  MarkdownSliceParseResult,
  MdRoot,
} from '../types';
import {
  ContentSlice,
  type Descendant,
  type EditorCoreStateView,
  type EditorDocumentValue,
  EditorSchemaValidationError,
  type ElementNode,
  type RootKey,
  type Value,
  createValidatedContentSlice,
} from './coreCompat';
import {
  cloneValidatedMdast,
  extractLeadingFrontmatterFromMdast,
  resolveMdastDecodeLimits,
} from './markdownAst';
import {
  checkMarkdownTreeLimits,
  MarkdownDiagnostics,
  reportMarkdownByteLimit,
  ReportedMarkdownFailureError,
  utf8ByteLength,
} from './markdownDiagnostics';
import { groupMarkdownInlineRuns } from './markdownDocument';
import {
  blankMarkdownFrontmatter,
  BYTE_ORDER_MARK,
  MARKDOWN_FRONTMATTER_KEY,
  readMarkdownFrontmatter,
} from './markdownFrontmatter';
import {
  findMarkdownFlowHtmlBlocks,
  getMarkdownParagraphLanding,
} from './markdownIntrinsics';
import type { CompiledMarkdownMappings } from './markdownMappings';
import {
  getMarkdownParagraphType,
  landsMarkdownParagraph,
  UNLANDED_MARKDOWN_PARAGRAPH_TYPE,
} from './markdownParagraph';
import {
  hasMarkdownDefinitions,
  resolveMarkdownReferences,
} from './markdownReferences';
import {
  createConversionContext,
  getMarkdownParser,
  getMergedOptionsDeserialize,
  type MarkdownRuntime,
  samePlugins,
} from './markdownRuntime';
import { cleanMarkdownDestinations } from './markdownSafety';
import { isMarkdownTagSyntax } from './markdownTags';

const DEFINITION_SYNTAX = [
  'gfmFootnoteCall',
  'gfmFootnoteDefinition',
  'gfmPotentialFootnoteCall',
];

type MarkdownPositionShift = Readonly<{
  firstLineColumn?: number;
  lines: number;
  minLine?: number;
  offset: number;
}>;

type MarkdownSegmentHooks = Pick<
  DeserializeMdContext,
  | 'onRootChildren'
  | 'onSyntaxNodes'
  | 'onTopLevelBlockSpan'
  | 'previousRootSibling'
> &
  Readonly<{
    /** The source is one paragraph, so no HTML block decodes on its own. */
    inline?: boolean;
    onHasDefinition?: (hasDefinition: boolean) => void;
    positionShift?: MarkdownPositionShift;
    suppressEndTagRepair?: boolean;
  }>;

type MicromarkConstruct = Readonly<{ name?: string }> | null | undefined;

type MicromarkConstructs = Readonly<
  Record<string, MicromarkConstruct | readonly MicromarkConstruct[]>
>;

const SCANNED_BLOCK_SYNTAX = new Set([
  ...DEFINITION_SYNTAX,
  'mathFlow',
  'table',
]);

const SCANNED_INLINE_SYNTAX = new Set([
  ...DEFINITION_SYNTAX,
  'attention',
  'emailAutolink',
  'mathText',
  'protocolAutolink',
  'strikethrough',
  'tasklistCheck',
  'wikilink',
  'wwwAutolink',
]);

const SCANNED_SYNTAX = [
  [['document', 'contentInitial', 'flowInitial', 'flow'], SCANNED_BLOCK_SYNTAX],
  [['string', 'text', 'insideSpan'], SCANNED_INLINE_SYNTAX],
] as const;

const knownPluginSyntax = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{ remarkPlugins: readonly unknown[]; scanned: boolean }>
>();

/**
 * remark-frontmatter's fences, a directive or another plugin's block can close
 * on a later line or open at a segment's start, and another plugin's inline
 * syntax can read the line it starts on or the labels defined before it, so a
 * continued parse with one reads the whole source.
 */
export const knowsPluginSyntax = (runtime: MarkdownRuntime) => {
  const { remarkPlugins } = runtime.options;
  const cached = knownPluginSyntax.get(runtime.formats);

  if (cached && samePlugins(cached, remarkPlugins)) return cached.scanned;
  const extensions = getMarkdownParser(runtime).data('micromarkExtensions') as
    | unknown[]
    | undefined;
  const scanned = [extensions ?? []].flat(Infinity).every(
    (extension) =>
      isMarkdownTagSyntax(extension) ||
      SCANNED_SYNTAX.every(([fields, names]) =>
        fields.every((field) =>
          Object.values(
            (extension as Partial<Record<string, MicromarkConstructs>>)?.[
              field
            ] ?? {}
          )
            .flat()
            .every(
              (construct) =>
                !construct || (!!construct.name && names.has(construct.name))
            )
        )
      )
  );

  knownPluginSyntax.set(runtime.formats, { remarkPlugins, scanned });

  return scanned;
};

const shiftSinglePosition = (
  position: NonNullable<Nodes['position']>,
  shift: MarkdownPositionShift
): void => {
  const minLine = shift.minLine ?? 1;
  const firstLineColumn = shift.firstLineColumn ?? 0;
  const { end, start } = position;

  if (start.line >= minLine) {
    if (firstLineColumn !== 0 && start.line === 1) {
      start.column += firstLineColumn;
    }
    start.line += shift.lines;
    if (start.offset !== undefined) start.offset += shift.offset;
    if (end.line >= minLine) {
      if (firstLineColumn !== 0 && end.line === 1) {
        end.column += firstLineColumn;
      }
      end.line += shift.lines;
      if (end.offset !== undefined) end.offset += shift.offset;
    }
  }
};

const shiftMdastPositions = (
  node: Nodes,
  shift: MarkdownPositionShift
): void => {
  if (node.position) shiftSinglePosition(node.position, shift);
  const tagData = (
    node as {
      data?: {
        markdownTag?: {
          close?: NonNullable<Nodes['position']>;
          open: NonNullable<Nodes['position']>;
        };
      };
    }
  ).data?.markdownTag;

  if (tagData) {
    shiftSinglePosition(tagData.open, shift);
    if (tagData.close) shiftSinglePosition(tagData.close, shift);
  }
  if ('children' in node) {
    for (const child of node.children) {
      shiftMdastPositions(child, shift);
    }
  }
};

export const parseMarkdownAst = (
  parser: ReturnType<typeof getMarkdownParser>,
  text: string
): Root => {
  const parsed = parser.parse(text);

  if (text.startsWith(BYTE_ORDER_MARK)) {
    shiftMdastPositions(parsed, { firstLineColumn: 1, lines: 0, offset: 1 });
  }

  return parser.runSync(parsed, text);
};

export const markdownToSlateNodesWithRuntime = (
  runtime: MarkdownRuntime,
  text: string,
  options: MarkdownParsePolicy = {},
  diagnostics = new MarkdownDiagnostics(),
  {
    inline,
    onHasDefinition,
    positionShift,
    suppressEndTagRepair,
    ...hooks
  }: MarkdownSegmentHooks = {},
  source = text
): Descendant[] => {
  const mergedOptions: DeserializeMdContext = {
    ...getMergedOptionsDeserialize(runtime, options, {
      diagnostics,
      positionsReferToSource: true,
      source,
      sourceOffset: source === text && positionShift ? positionShift.offset : 0,
      suppressEndTagRepair,
    }),
    ...hooks,
  };
  const parser = getMarkdownParser(runtime);
  const tree = parseMarkdownAst(parser, text);

  onHasDefinition?.(hasMarkdownDefinitions(tree));
  if (
    positionShift &&
    (positionShift.lines !== 0 ||
      positionShift.offset !== 0 ||
      (positionShift.firstLineColumn ?? 0) !== 0)
  ) {
    shiftMdastPositions(tree, positionShift);
  }

  return compileMarkdownTree(tree, mergedOptions, inline);
};

const compileMarkdownTree = (
  node: Root,
  options: DeserializeMdContext,
  inline?: boolean
): Descendant[] => {
  const syntaxNodes = checkMarkdownTreeLimits(
    node,
    options.limits,
    options.report
  );

  if (syntaxNodes === null) throw new ReportedMarkdownFailureError();
  options.onSyntaxNodes?.(syntaxNodes);
  cleanMarkdownDestinations(node, {
    lossPolicy: options.lossPolicy,
    phase: 'parse',
    report: options.report,
    sourceLocation: options.sourceLocation,
  });

  return mdastToSlate(
    node,
    inline
      ? options
      : {
          ...options,
          flowHtmlBlocks: findMarkdownFlowHtmlBlocks(node),
        }
  );
};

export const reportByteLimit = (
  source: string,
  options: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics
) => {
  const limits = resolveTextParseLimits('Markdown', options.limits);
  const { bytes } = utf8ByteLength(source);

  return reportMarkdownByteLimit(bytes, limits.maxBytes, diagnostics);
};

export const checkUnlandedParagraphConflict = (
  runtime: MarkdownRuntime,
  diagnostics: MarkdownDiagnostics
): boolean => {
  if (
    landsMarkdownParagraph(runtime.registry) &&
    runtime.state.schema.element(UNLANDED_MARKDOWN_PARAGRAPH_TYPE)
  ) {
    reportUnlandedParagraph(
      diagnostics,
      `The schema declares "${UNLANDED_MARKDOWN_PARAGRAPH_TYPE}", which Markdown reserves for its own paragraph.`
    );

    return true;
  }

  return false;
};

const runParsedNodes = (
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics,
  hooks?: MarkdownSegmentHooks,
  text = source
): Descendant[] | null => {
  if (reportByteLimit(source, options, diagnostics)) return null;
  if (checkUnlandedParagraphConflict(runtime, diagnostics)) return null;

  try {
    return markdownToSlateNodesWithRuntime(
      runtime,
      text,
      options,
      diagnostics,
      hooks,
      source
    );
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) return null;
    throw error;
  }
};

export const snapshotBlocks = (
  runtime: MarkdownRuntime,
  parsed: readonly Descendant[]
): readonly Descendant[] =>
  ContentSlice.closed([...normalizeDocumentChildren(runtime, parsed)]).content;

const normalizeDocumentChildren = (
  runtime: MarkdownRuntime,
  children: readonly Descendant[]
): ElementNode[] =>
  groupMarkdownInlineRuns(children, {
    isBlock: (node) => !runtime.state.schema.isInline(node),
    paragraphType: getMarkdownParagraphType(runtime.registry),
  });

export const reportUnlandedParagraph = (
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

export const findMarkdownParagraph = (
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

export const reportSchemaInvalid = (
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

type MarkdownSchemaRepair = Extract<
  MarkdownDiagnostic,
  { code: 'markdown-schema-repair' }
>;

const fitMarkdownDocument = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  options: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics
) => {
  const schema = runtime.state.schema as EditorCoreStateView['schema'] &
    Readonly<{
      fitDocumentWithReport: (input: EditorDocumentValue) => Readonly<{
        document: EditorDocumentValue;
        repairs: ReadonlyArray<
          Readonly<{
            code: MarkdownSchemaRepair['repair'];
            impact: MarkdownSchemaRepair['impact'];
            inputs: ReadonlyArray<
              Readonly<{
                path: readonly number[];
                property?: string;
                root: RootKey;
              }>
            >;
            outputs: ReadonlyArray<
              Readonly<{
                path: readonly number[];
                property?: string;
                root: RootKey;
              }>
            >;
            owner: MarkdownSchemaRepair['owner'];
          }>
        >;
      }>;
    }>;
  const report = schema.fitDocumentWithReport(document);

  report.repairs.forEach((repair) => {
    diagnostics.report({
      code: 'markdown-schema-repair',
      impact: repair.impact,
      inputs: Object.freeze(repair.inputs.map(repairLocation)),
      message: `Markdown schema fitting applied "${repair.code}".`,
      outputs: Object.freeze(repair.outputs.map(repairLocation)),
      owner: repair.owner,
      repair: repair.code,
      severity:
        repair.impact === 'lossy' && options.lossPolicy !== 'allow'
          ? 'error'
          : 'warning',
    });
  });

  return report.document;
};

export const failedMarkdownParse = (diagnostics: MarkdownDiagnostics) =>
  Object.freeze({
    diagnostics: assertErrorFirstDiagnostics('Markdown', diagnostics.all()),
    ok: false as const,
  });

const deliverMarkdownDocument = (
  runtime: MarkdownRuntime,
  options: MarkdownParsePolicy,
  frontmatter: MarkdownFrontmatter | null,
  parsed: readonly Descendant[],
  diagnostics: MarkdownDiagnostics,
  onNormalizedTopLevelBlocks?: (blocks: readonly ElementNode[]) => void
): EditorDocumentValue | null => {
  // Normalized top-level blocks are elements. Fitting copies them, so a
  // document parse needs no frozen snapshot.
  const children = normalizeDocumentChildren(runtime, parsed);
  onNormalizedTopLevelBlocks?.(children);
  const input = Object.freeze({
    children: landsMarkdownParagraph(runtime.registry)
      ? landMarkdownParagraphs(runtime, children, diagnostics)
      : children,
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

  if (diagnostics.failure()) return null;
  let document: EditorDocumentValue;

  try {
    document = fitMarkdownDocument(runtime, input, options, diagnostics);
    if (diagnostics.failure()) return null;
  } catch (error) {
    reportSchemaInvalid(error, diagnostics);

    return null;
  }
  try {
    runtime.state.schema.assertDocument(document);
  } catch (error) {
    reportSchemaInvalid(error, diagnostics);

    return null;
  }

  return document;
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

  if (
    landsMarkdownParagraph(runtime.registry) &&
    runtime.state.schema.element(UNLANDED_MARKDOWN_PARAGRAPH_TYPE)
  ) {
    reportUnlandedParagraph(
      diagnostics,
      `The schema declares "${UNLANDED_MARKDOWN_PARAGRAPH_TYPE}", which Markdown reserves for its own paragraph.`
    );

    return failedMarkdownParse(diagnostics);
  }

  const cloned = cloneValidatedMdast(ast, limits, diagnostics.report);

  if (!cloned || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  const frontmatter = extractLeadingFrontmatterFromMdast(
    cloned.root,
    lossPolicy,
    diagnostics.report
  );

  if (diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  resolveMarkdownReferences(cloned.root, {
    initialCharacters: cloned.characters,
    lossPolicy,
    maxCharacters: limits.maxCharacters,
    normalize: true,
    report: diagnostics.report,
    unwrapUnresolved: true,
  });

  if (diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  const mergedOptions: DeserializeMdContext = {
    ...createConversionContext(runtime),
    limits: {
      maxBytes: limits.maxCharacters,
      maxDepth: limits.maxDepth,
      maxNodes: limits.maxNodes,
    },
    lossPolicy,
    mappings: runtime.formats,
    remarkPlugins: [],
    report: diagnostics.report,
    sourceLocation: () => undefined,
    state: runtime.state,
    textWire: false,
  };

  cleanMarkdownDestinations(cloned.root, {
    lossPolicy,
    phase: 'parse',
    report: mergedOptions.report,
  });

  if (diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  let parsed: Descendant[];

  try {
    parsed = mdastToSlate(cloned.root, {
      ...mergedOptions,
      flowHtmlBlocks: findMarkdownFlowHtmlBlocks(cloned.root),
    });
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) {
      return failedMarkdownParse(diagnostics);
    }
    throw error;
  }

  const document = !diagnostics.failure()
    ? deliverMarkdownDocument(
        runtime,
        { lossPolicy },
        frontmatter,
        parsed,
        diagnostics
      )
    : null;

  if (!document || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    document: document as EditorDocumentValue<V>,
    ok: true,
  });
};

export const parseMarkdownDocumentWithRuntime = <V extends Value = Value>(
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownParsePolicy = {},
  hooks: Pick<DeserializeMdContext, 'onTopLevelBlockSpan'> &
    Readonly<{
      onNormalizedTopLevelBlocks?: (blocks: readonly ElementNode[]) => void;
    }> = {}
): MarkdownDocumentParseResult<V> => {
  assertOptionsObject('Markdown parse', options, true);
  resolveLossPolicy(options.lossPolicy);
  resolveTextParseLimits('Markdown', options.limits);
  const diagnostics = new MarkdownDiagnostics();
  const frontmatter = readMarkdownFrontmatter(source);
  const text = frontmatter
    ? blankMarkdownFrontmatter(source, frontmatter.end)
    : source;
  const parsed = runParsedNodes(
    runtime,
    source,
    options,
    diagnostics,
    hooks,
    text
  );
  const document =
    parsed && !diagnostics.failure()
      ? deliverMarkdownDocument(
          runtime,
          options,
          frontmatter,
          parsed,
          diagnostics,
          hooks.onNormalizedTopLevelBlocks
        )
      : null;

  if (!document || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    document: document as EditorDocumentValue<V>,
    ok: true,
  });
};

export const validateMarkdownFragmentBlocks = (
  runtime: MarkdownRuntime,
  parsed: readonly Descendant[],
  diagnostics: MarkdownDiagnostics
): readonly Descendant[] | null => {
  const nodes = snapshotBlocks(runtime, parsed);
  const unlanded =
    landsMarkdownParagraph(runtime.registry) &&
    findMarkdownParagraph(nodes, []);

  if (unlanded) {
    reportUnlandedParagraph(
      diagnostics,
      'No paragraph plugin is installed, and only a document parse lands a Markdown paragraph.',
      unlanded
    );

    return null;
  }
  try {
    runtime.state.schema.assertFragment(nodes);
  } catch (error) {
    reportSchemaInvalid(error, diagnostics);

    return null;
  }

  return nodes;
};

export const parseMarkdownSliceWithRuntime = (
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownParsePolicy = {},
  hooks?: Pick<MarkdownSegmentHooks, 'onRootChildren'>
): MarkdownSliceParseResult => {
  assertOptionsObject('Markdown slice parse', options, true);
  resolveLossPolicy(options.lossPolicy);
  resolveTextParseLimits('Markdown', options.limits);
  const diagnostics = new MarkdownDiagnostics();
  const parsed = runParsedNodes(runtime, source, options, diagnostics, hooks);

  if (!parsed || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  const nodes = validateMarkdownFragmentBlocks(runtime, parsed, diagnostics);

  if (!nodes) return failedMarkdownParse(diagnostics);

  const slice = createValidatedContentSlice(nodes, runtime.state.schema);

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    ok: true,
    slice,
  });
};

const LEADING_WHITESPACE = /^\s*/;
const TRAILING_WHITESPACE = /\s*$/;

const whitespace = (value: string): Descendant[] =>
  value ? [{ text: value }] : [];

const deliverMarkdownInline = (
  runtime: MarkdownRuntime,
  source: string,
  parsed: readonly Descendant[],
  diagnostics: MarkdownDiagnostics
): readonly Descendant[] | null => {
  const blocks = normalizeDocumentChildren(runtime, parsed);
  const [block] = blocks;

  if (
    blocks.length !== 1 ||
    block?.type !== getMarkdownParagraphType(runtime.registry)
  ) {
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
  }
  return [
    ...whitespace(LEADING_WHITESPACE.exec(source)?.[0] ?? ''),
    ...block.children,
    ...whitespace(TRAILING_WHITESPACE.exec(source)?.[0] ?? ''),
  ];
};

export const parseMarkdownInlineWithRuntime = (
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownParsePolicy = {}
): MarkdownSliceParseResult => {
  assertOptionsObject('Markdown inline parse', options, true);
  resolveLossPolicy(options.lossPolicy);
  resolveTextParseLimits('Markdown', options.limits);
  const diagnostics = new MarkdownDiagnostics();

  if (reportByteLimit(source, options, diagnostics)) {
    return failedMarkdownParse(diagnostics);
  }
  const bomLength = source.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
  const body = bomLength > 0 ? source.slice(1) : source;
  const trimmed = body.trim();

  if (!trimmed) {
    return Object.freeze({
      diagnostics: diagnostics.warnings(),
      ok: true,
      slice: ContentSlice.closed(whitespace(body)),
    });
  }
  const leadingWs = LEADING_WHITESPACE.exec(body)?.[0] ?? '';
  const lineBreaks = leadingWs.match(/\r\n|\r|\n/g)?.length ?? 0;
  const lastBreak = Math.max(
    leadingWs.lastIndexOf('\n'),
    leadingWs.lastIndexOf('\r')
  );
  const firstLineColumn =
    lineBreaks === 0
      ? bomLength + leadingWs.length
      : leadingWs.length - lastBreak - 1;
  const offset = bomLength + leadingWs.length;
  const parsed = runParsedNodes(
    runtime,
    source,
    options,
    diagnostics,
    {
      inline: true,
      ...(offset > 0 || lineBreaks > 0
        ? { positionShift: { firstLineColumn, lines: lineBreaks, offset } }
        : {}),
    },
    trimmed
  );
  const children =
    parsed && !diagnostics.failure()
      ? deliverMarkdownInline(runtime, body, parsed, diagnostics)
      : null;

  if (!children || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  try {
    runtime.state.schema.assertFragment(children);
  } catch (error) {
    reportSchemaInvalid(error, diagnostics);

    return failedMarkdownParse(diagnostics);
  }

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    ok: true,
    slice: ContentSlice.closed(children),
  });
};
