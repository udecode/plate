import {
  ContentSlice,
  type Descendant,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
} from '../../../core';
import {
  assertErrorFirstDiagnostics,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import { mdastToSlate } from '../deserializer/mdastToSlate';
import type { Nodes, Root } from '../mdast';
import type { MarkdownParsePolicy } from '../types';
import type { DeserializeMdContext } from './conversionTypes';
import {
  checkMarkdownTreeLimits,
  MarkdownDiagnostics,
  reportMarkdownByteLimit,
  ReportedMarkdownFailureError,
  utf8ByteLength,
} from './markdownDiagnostics';
import { groupMarkdownInlineRuns } from './markdownDocument';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import {
  findMarkdownFlowHtmlBlocks,
  getMarkdownParagraphLanding,
} from './markdownIntrinsics';
import {
  getMarkdownParagraphType,
  landsMarkdownParagraph,
  UNLANDED_MARKDOWN_PARAGRAPH_TYPE,
} from './markdownParagraph';
import { getMarkdownParser } from './markdownParser';
import { hasMarkdownDefinitions } from './markdownReferences';
import {
  getMergedOptionsDeserialize,
  type MarkdownRuntime,
} from './markdownRuntime';
import { cleanMarkdownDestinations } from './markdownSafety';

type MarkdownPositionShift = Readonly<{
  firstLineColumn?: number;
  lines: number;
  minLine?: number;
  offset: number;
}>;

export type MarkdownSegmentHooks = Pick<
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

export const LEADING_WHITESPACE = /^\s*/;
export const TRAILING_WHITESPACE = /\s*$/;

export const whitespace = (value: string): Descendant[] =>
  value ? [{ text: value }] : [];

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

export const reportByteLimit = (
  source: string,
  options: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics
) => {
  const limits = resolveTextParseLimits('Markdown', options.limits);
  const { bytes } = utf8ByteLength(source);

  return reportMarkdownByteLimit(bytes, limits.maxBytes, diagnostics);
};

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

export const runParsedNodes = (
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

export const normalizeDocumentChildren = (
  runtime: MarkdownRuntime,
  children: readonly Descendant[]
): ElementNode[] =>
  groupMarkdownInlineRuns(children, {
    isBlock: (node) => !runtime.state.schema.isInline(node),
    paragraphType: getMarkdownParagraphType(runtime.registry),
  });

export const snapshotBlocks = (
  runtime: MarkdownRuntime,
  parsed: readonly Descendant[]
): readonly Descendant[] =>
  ContentSlice.closed([...normalizeDocumentChildren(runtime, parsed)]).content;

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

export const failedMarkdownParse = (diagnostics: MarkdownDiagnostics) =>
  Object.freeze({
    diagnostics: assertErrorFirstDiagnostics('Markdown', diagnostics.all()),
    ok: false as const,
  });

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

export const landMarkdownParagraphs = (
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
