import { ContentSlice, type Descendant, type ElementNode } from '../../../core';
import {
  assertOptionsObject,
  repairLocation,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import { mdastToSlate } from '../deserializer/mdastToSlate';
import type {
  EditorDocumentValue,
  MarkdownAstDecodePolicy,
  MarkdownDocumentParseResult,
  MarkdownFrontmatter,
  MarkdownParsePolicy,
  MarkdownSliceParseResult,
  MdRoot,
  Value,
} from '../types';
import type { DeserializeMdContext } from './conversionTypes';
import {
  cloneValidatedMdast,
  extractLeadingFrontmatterFromMdast,
  resolveMdastDecodeLimits,
} from './markdownAst';
import {
  MarkdownDiagnostics,
  ReportedMarkdownFailureError,
} from './markdownDiagnostics';
import {
  blankMarkdownFrontmatter,
  BYTE_ORDER_MARK,
  MARKDOWN_FRONTMATTER_KEY,
  readMarkdownFrontmatter,
} from './markdownFrontmatter';
import { findMarkdownFlowHtmlBlocks } from './markdownIntrinsics';
import {
  getMarkdownParagraphType,
  landsMarkdownParagraph,
} from './markdownParagraph';
import {
  checkUnlandedParagraphConflict,
  failedMarkdownParse,
  landMarkdownParagraphs,
  LEADING_WHITESPACE,
  type MarkdownSegmentHooks,
  normalizeDocumentChildren,
  reportByteLimit,
  reportSchemaInvalid,
  runParsedNodes,
  TRAILING_WHITESPACE,
  validateMarkdownFragmentBlocks,
  whitespace,
} from './markdownParseCore';
import { resolveMarkdownReferences } from './markdownReferences';
import {
  createConversionContext,
  type MarkdownRuntime,
} from './markdownRuntime';
import { cleanMarkdownDestinations } from './markdownSafety';

export {
  checkUnlandedParagraphConflict,
  failedMarkdownParse,
  parseMarkdownAst,
  reportByteLimit,
  validateMarkdownFragmentBlocks,
} from './markdownParseCore';

const validateParsePolicy = (
  label: string,
  options: MarkdownParsePolicy
): void => {
  assertOptionsObject(label, options, true);
  resolveLossPolicy(options.lossPolicy);
  resolveTextParseLimits('Markdown', options.limits);
};

const fitMarkdownDocument = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  options: MarkdownParsePolicy,
  diagnostics: MarkdownDiagnostics
) => {
  const report = runtime.state.schema.fitDocumentWithReport(document);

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

  if (checkUnlandedParagraphConflict(runtime, diagnostics)) {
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
  validateParsePolicy('Markdown parse', options);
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

export const parseMarkdownSliceWithRuntime = (
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownParsePolicy = {},
  hooks?: Pick<MarkdownSegmentHooks, 'onRootChildren'>
): MarkdownSliceParseResult => {
  validateParsePolicy('Markdown slice parse', options);
  const diagnostics = new MarkdownDiagnostics();
  const parsed = runParsedNodes(runtime, source, options, diagnostics, hooks);

  if (!parsed || diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  const nodes = validateMarkdownFragmentBlocks(runtime, parsed, diagnostics);

  if (!nodes) return failedMarkdownParse(diagnostics);

  const slice = Object.freeze({ content: nodes, openEnd: 0, openStart: 0 });

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    ok: true,
    slice,
  });
};

export const deliverMarkdownInline = (
  runtime: MarkdownRuntime,
  source: string,
  parsed: readonly Descendant[],
  diagnostics: MarkdownDiagnostics,
  includeTrailingWhitespace = true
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
    ...(includeTrailingWhitespace
      ? whitespace(TRAILING_WHITESPACE.exec(source)?.[0] ?? '')
      : []),
  ];
};

export const parseMarkdownInlineWithRuntime = (
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownParsePolicy = {}
): MarkdownSliceParseResult => {
  validateParsePolicy('Markdown inline parse', options);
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
