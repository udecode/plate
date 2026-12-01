import type { RootContent as MdRootContent } from 'mdast';

import {
  type ContentSlice,
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  PLUGINS,
  TextApi,
  type Value,
} from '../../../core';
import { sameUpToListIds } from '../../../features/list/lib/listIdentity.internal';
import {
  assertOptionsObject,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import {
  getMarkdownParagraphType,
  landsMarkdownParagraph,
} from '../../../internal/plugin/markdownParagraph';
import { createValidatedContentSlice } from '../../../internal/utils/trustedContentSlice';
import type {
  MarkdownDiagnostic,
  MarkdownParseLimits,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownStreamSnapshot,
  MarkdownWarningDiagnostic,
} from '../types';
import {
  MarkdownDiagnostics,
  reportMarkdownByteLimit,
  ReportedMarkdownFailureError,
} from './markdownDiagnostics';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import {
  findMarkdownParagraph,
  knowsPluginSyntax,
  markdownToSlateNodesWithRuntime,
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
  reportSchemaInvalid,
  reportUnlandedParagraph,
  snapshotBlocks,
} from './markdownParse';
import {
  hasOnlyKnownLocalRemarkPlugins,
  type MarkdownRuntime,
  type MarkdownRuntimeState,
  samePlugins,
  withMarkdownRuntime,
} from './markdownRuntime';
import { type MarkdownTagRegistry, markdownTextEnd } from './markdownTags';
import {
  BLANK_RE,
  type HealedMarkdownTail,
  healMarkdownTail,
  healTableRowTail,
  INDENTED_CODE_RE,
  isFenceClose,
  type MarkdownTailGrammar,
  matchFenceOpen,
  probeMarkdownTailGrammar,
  RAW_HTML_BLOCKS,
  scanMarkdownTailBlocks,
  trimIncompleteRegisteredTag,
} from './markdownTailHeal';

export type MarkdownStreamMetrics = Readonly<{
  appendCodeFastPaths: number;
  appendTextFastPaths: number;
  fullTailParses: number;
  parsedChars: number;
  parserCalls: number;
  tableRowFastPaths: number;
}>;

type MutableMetrics = {
  -readonly [K in keyof MarkdownStreamMetrics]: MarkdownStreamMetrics[K];
};

const streamMetrics = new WeakMap<object, MutableMetrics>();

export const getMarkdownStreamMetrics = (
  stream: object
): MarkdownStreamMetrics =>
  streamMetrics.get(stream) ?? {
    appendCodeFastPaths: 0,
    appendTextFastPaths: 0,
    fullTailParses: 0,
    parsedChars: 0,
    parserCalls: 0,
    tableRowFastPaths: 0,
  };

const LIST_RE = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
const LIST_START_RE = /^\d{1,9}$/;
const LEADING_WS_RE = /^[ \t]/;
const MATH_OR_FENCE_RE = /^ {0,3}(`{3,}|~{3,}|\${2,})/;
const COMPLETE_DEFINITION_LINE_RE =
  /^(?:[ \t>]|[*+-][ \t]|\d{1,9}[.)][ \t])*\[(?:[^[\]\\]|\\[\s\S])+\]:[ \t]*\S/;
const TABLE_SEPARATOR_LINE_RE =
  /^[ \t]*\|?(?:[ \t]*:?-{1,}:?[ \t]*\|)+[ \t]*:?-{1,}:?[ \t]*\|?[ \t]*$|^[ \t]*\|[ \t]*:?-{1,}:?[ \t]*\|?[ \t]*$/;
const NON_TABLE_LINE_START_RE =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|\$\$|<(?:pre|script|style|textarea|!--)|(?:[*+-]|\d{1,9}[.)])[ \t])/i;

// Characters or sequences that can trigger inline or block Markdown syntax or
// source preprocessing when appended to a plain unmarked paragraph.
const PROSE_TRIGGER_RE = /[\0*_~[\]()\\`<>:&|#$!@;\n\r]| {2}|www\.|http/i;
const PROSE_START_GUARD_RE = /^ {0,3}(?:[-+=]|\d{1,9}(?:[.)]|$))/;

type CommittedSegment = Readonly<{
  diagnostics: readonly MarkdownWarningDiagnostic[];
  lastRoot: MdRootContent | null;
}>;

type IncrementalTableState = {
  colCount: number;
  committedRows: Element[];
  committedRowSyntaxNodes: number;
  diagnostics: MarkdownWarningDiagnostic[];
  headerLines: string;
  headerSyntaxNodes: number;
  nextRowLine: number;
  nextRowOffset: number;
  tableBase: Element;
  tableStart: number;
  tableType: string;
};

type IncrementalFenceState = {
  char: '`' | '~';
  codeBlock: Element;
  indent: number;
  length: number;
  pendingNewline: boolean;
  processedEnd: number;
};

const getBlockTagNames = (
  tags: MarkdownTagRegistry
): ReadonlySet<string> | null => {
  const names = new Set<string>();

  for (const [name, kind] of tags) {
    if (kind === 'block') names.add(name);
  }

  return names.size === 0 ? null : names;
};

// Single linear scan for registered block tags on a line so an adversarial line
// with thousands of unclosed `<column ` openers never rescans to EOL.
const updateBlockTagDepth = (
  line: string,
  blockTags: ReadonlySet<string>,
  depth: number
): number => {
  let tagDepth = depth;
  let pos = 0;

  while (pos < line.length) {
    const lt = line.indexOf('<', pos);

    if (lt === -1) break;
    let i = lt + 1;
    const closing = line[i] === '/';

    if (closing) i += 1;
    const nameStart = i;

    if (i >= line.length || !/[A-Za-z]/.test(line[i])) {
      pos = lt + 1;
      continue;
    }
    i += 1;
    while (i < line.length && /[\w-]/.test(line[i])) i += 1;
    const name = line.slice(nameStart, i);

    if (!blockTags.has(name)) {
      pos = i;
      continue;
    }
    if (closing) {
      while (i < line.length && /\s/.test(line[i])) i += 1;
      if (line[i] === '>') {
        tagDepth = Math.max(0, tagDepth - 1);
        pos = i + 1;
        continue;
      }
      pos = i;
      continue;
    }
    if (i >= line.length || !/[\s>/]/.test(line[i])) {
      pos = i;
      continue;
    }
    const gt = line.indexOf('>', i);

    if (gt === -1) break;
    if (line[gt - 1] !== '/') {
      tagDepth += 1;
    }
    pos = gt + 1;
  }

  return tagDepth;
};

const isDefaultDecoder = (
  runtime: MarkdownRuntime,
  kind: string,
  expectedOwner: string
): boolean => {
  const decoders = runtime.formats.decodeByNode.get(kind);

  return decoders?.length === 1 && decoders[0].owner === expectedOwner;
};

const hasDefinitionMatching = (source: string, pattern: RegExp): boolean => {
  let offset = 0;
  let fence: Readonly<{ char: string; length: number }> | null = null;
  let afterBlank = true;

  while (offset < source.length) {
    const nl = source.indexOf('\n', offset);
    const lineEnd = nl === -1 ? source.length : nl;
    const line = source.slice(offset, lineEnd);

    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
        afterBlank = true;
      }
    } else if (BLANK_RE.test(line)) {
      afterBlank = true;
    } else {
      const openFence = matchFenceOpen(line);

      if (openFence) {
        fence = openFence;
      } else {
        const isIndentedCode = afterBlank && INDENTED_CODE_RE.test(line);

        if (!isIndentedCode && pattern.test(line)) {
          return true;
        }
      }
      afterBlank = false;
    }
    offset = nl === -1 ? source.length : nl + 1;
  }

  return false;
};

const hasCompleteDefinitionOutsideCode = (source: string): boolean =>
  hasDefinitionMatching(source, COMPLETE_DEFINITION_LINE_RE);

const utf8ByteLength = (
  text: string,
  prevHighSurrogate = false
): Readonly<{ bytes: number; endsHighSurrogate: boolean }> => {
  if (!text) return { bytes: 0, endsHighSurrogate: prevHighSurrogate };
  let bytes = 0;
  let start = 0;

  if (prevHighSurrogate) {
    const first = text.charCodeAt(0);

    if (first >= 0xdc_00 && first <= 0xdf_ff) {
      // Combine with the prior chunk's lone high surrogate (counted as 3) into a 4-byte pair.
      bytes += 1;
      start = 1;
    }
  }

  let endsHighSurrogate = false;

  for (let i = start; i < text.length; i++) {
    const code = text.charCodeAt(i);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (
        i + 1 < text.length &&
        text.charCodeAt(i + 1) >= 0xdc_00 &&
        text.charCodeAt(i + 1) <= 0xdf_ff
      ) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
        if (i === text.length - 1) endsHighSurrogate = true;
      }
    } else {
      bytes += 3;
    }
  }

  return { bytes, endsHighSurrogate };
};

const deepFreezeNode = <T>(value: T): T => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) deepFreezeNode(item);
  } else {
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreezeNode(prop);
    }
  }

  return Object.freeze(value);
};

const proposeSegmentBoundaries = (
  source: string,
  from: number,
  tags: MarkdownTagRegistry
): number[] => {
  const blockTags = getBlockTagNames(tags);
  const boundaries: number[] = [];
  const textEnd = markdownTextEnd(source);
  let fence: Readonly<{ char: string; length: number }> | null = null;
  let rawEnd: RegExp | null = null;
  let openList = false;
  let previousNonBlank: string | null = null;
  let tagDepth = 0;
  let pendingBlank = false;
  let offset = from;

  while (offset < source.length) {
    const nl = source.indexOf('\n', offset);
    const lineEnd = nl === -1 ? source.length : nl;
    const line = source.slice(offset, lineEnd);
    const blank = BLANK_RE.test(line);

    if (
      !blank &&
      pendingBlank &&
      !LEADING_WS_RE.test(line) &&
      !LIST_RE.test(line) &&
      !(nl === -1 && LIST_START_RE.test(line)) &&
      previousNonBlank !== null &&
      !fence &&
      !rawEnd &&
      tagDepth === 0
    ) {
      if (
        !openList &&
        !INDENTED_CODE_RE.test(previousNonBlank) &&
        !line.startsWith(BYTE_ORDER_MARK) &&
        offset < textEnd
      ) {
        boundaries.push(offset);
      }
      openList = false;
    }
    pendingBlank = blank;

    if (!blank) {
      previousNonBlank = line;
      if (fence) {
        if (isFenceClose(line, fence, MATH_OR_FENCE_RE)) {
          fence = null;
        }
      } else if (rawEnd) {
        if (rawEnd.test(line)) rawEnd = null;
      } else {
        if (LIST_RE.test(line)) openList = true;
        const openFence = matchFenceOpen(line, MATH_OR_FENCE_RE);

        if (openFence) {
          fence = openFence;
        } else {
          const raw = RAW_HTML_BLOCKS.find(([start]) => start.test(line));

          if (raw) {
            if (!raw[1].test(line)) rawEnd = raw[1];
          } else if (blockTags) {
            tagDepth = updateBlockTagDepth(line, blockTags, tagDepth);
          }
        }
      }
    }

    offset = nl === -1 ? source.length : nl + 1;
  }

  return boundaries;
};

const holdsSegmentOpen = (
  segment: string,
  last: MdRootContent | null,
  lineShift = 0
): boolean => {
  if (!last?.position) return true;
  const lines = segment.split('\n');
  let textLines = lines.length;

  while (textLines > 0 && BLANK_RE.test(lines[textLines - 1])) textLines -= 1;

  return last.position.end.line - lineShift > textLines;
};

const hasNonEmptyText = (node: Descendant): boolean => {
  if (TextApi.isText(node)) return node.text.length > 0;

  return node.children.some(hasNonEmptyText);
};

const stripHeldSuffixFromNode = (
  node: Descendant,
  suffix: string,
  runtime: MarkdownRuntime
): Descendant => {
  if (TextApi.isText(node)) {
    if (node[PLUGINS.code] === true || !node.text.endsWith(suffix)) {
      return node;
    }

    return { ...node, text: node.text.slice(0, -suffix.length) };
  }
  if (
    node.type === PLUGINS.codeBlock ||
    runtime.state.schema.isVoid(node) ||
    node.children.length === 0
  ) {
    return node;
  }
  // Walk backward past trailing empty children (such as padded GFM table cells)
  // so held markers in an earlier active cell are stripped too.
  let targetIndex = node.children.length - 1;

  while (targetIndex > 0 && !hasNonEmptyText(node.children[targetIndex])) {
    targetIndex -= 1;
  }
  const targetChild = node.children[targetIndex];
  const updatedChild = stripHeldSuffixFromNode(targetChild, suffix, runtime);

  if (updatedChild === targetChild) return node;
  const nextChildren = node.children.slice();

  nextChildren[targetIndex] = updatedChild;

  return { ...node, children: nextChildren };
};

const stripHeldSuffix = (
  nodes: readonly Descendant[],
  suffix: string,
  runtime: MarkdownRuntime
): readonly Descendant[] => {
  if (!suffix || nodes.length === 0) return nodes;
  const lastIndex = nodes.length - 1;
  const lastNode = nodes[lastIndex];
  const updated = stripHeldSuffixFromNode(lastNode, suffix, runtime);

  if (updated === lastNode) return nodes;
  const next = nodes.slice();

  next[lastIndex] = updated;

  return next;
};

const hasUnclosedTagDiagnostic = (
  diagnostics: readonly MarkdownDiagnostic[]
): boolean =>
  diagnostics.some(
    (d) => d.code === 'markdown-tag-repair' && d.reason === 'unclosed'
  );

const healDefinitionTail = (
  text: string,
  tags: MarkdownTagRegistry,
  allowMath: boolean
): HealedMarkdownTail => {
  const blocks = scanMarkdownTailBlocks(text, allowMath, tags);
  const trimmed =
    blocks.inFence ||
    blocks.inIndentedCode ||
    blocks.inRawHtml ||
    blocks.inMathBlock
      ? text
      : trimIncompleteRegisteredTag(text, tags, blocks.activeBlockStart);
  let bs = 0;

  for (let i = trimmed.length - 1; i >= 0 && trimmed[i] === '\\'; i--) {
    bs += 1;
  }
  const heldSuffix = bs % 2 === 1 ? '\\' : '';

  return {
    healed: trimmed,
    heldSuffix,
    modified: trimmed !== text || heldSuffix.length > 0,
    rawHtmlTail: blocks.inRawHtmlBeforeTrailingNewlines,
  };
};

const countLinesBefore = (source: string, offset: number): number => {
  let count = 0;

  for (let i = 0; i < offset; i++) {
    if (source[i] === '\n') count += 1;
  }

  return count;
};

const diagnosticOffset = (diagnostic: MarkdownDiagnostic) =>
  ('source' in diagnostic ? diagnostic.source?.start?.offset : undefined) ??
  Number.NaN;

const hasUnplacedDiagnostic = (diagnostics: readonly MarkdownDiagnostic[]) =>
  diagnostics.some((diagnostic) => Number.isNaN(diagnosticOffset(diagnostic)));

const inSourceOrder = (roots: readonly MdRootContent[]): boolean => {
  let end = 0;

  for (const root of roots) {
    const start = root.position?.start.offset;
    const stop = root.position?.end.offset;

    if (
      start === undefined ||
      stop === undefined ||
      start < end ||
      stop < start
    ) {
      return false;
    }
    end = stop;
  }

  return true;
};

const stripLeadingIndent = (line: string, maxIndent: number): string => {
  let stripped = 0;

  while (
    stripped < maxIndent &&
    stripped < line.length &&
    line[stripped] === ' '
  ) {
    stripped += 1;
  }

  return line.slice(stripped);
};

const couldBeClosingFenceLine = (
  line: string,
  char: '`' | '~',
  minLength: number,
  isPartialEof: boolean
): boolean => {
  if (!line) return false;
  let i = 0;

  while (i < 3 && i < line.length && line[i] === ' ') i += 1;
  if (i >= line.length) {
    // A partial EOF line of 1..3 spaces could still be followed by fence chars.
    return isPartialEof && i > 0;
  }
  if (line[i] !== char) return false;
  let run = 0;

  while (i < line.length && line[i] === char) {
    run += 1;
    i += 1;
  }
  if (isPartialEof && i === line.length) {
    // A partial line of 1..minLength fence chars at EOF could still become a closer.
    return true;
  }

  return run >= minLength && BLANK_RE.test(line.slice(i));
};

const parseInlineWhitespace = (source: string): Descendant[] =>
  source ? [{ text: source }] : [];

export const createMarkdownStream = <V extends Value = Value>(
  editor: Editor,
  getPluginState: () => MarkdownRuntimeState,
  getOwnerStates: () => readonly unknown[],
  options: MarkdownStreamOptions = {}
): MarkdownStream<V> => {
  assertOptionsObject('Markdown stream', options, true);
  const mode = options.mode ?? 'blocks';

  if (mode !== 'blocks' && mode !== 'inline') {
    throw new TypeError('Markdown stream mode must be "blocks" or "inline".');
  }
  const incompleteLinks = options.incompleteLinks ?? 'placeholder';

  if (incompleteLinks !== 'placeholder' && incompleteLinks !== 'text') {
    throw new TypeError(
      'Markdown stream incompleteLinks must be "placeholder" or "text".'
    );
  }
  const finishLossPolicy = resolveLossPolicy(options.lossPolicy);
  const policyLimits = resolveTextParseLimits('Markdown', options.limits);

  let rawSource = '';
  let rawByteLength = 0;
  let pendingHighSurrogate = false;
  let normalizedSource = '';
  let pendingCr = false;
  let lastPreviewSnapshot: MarkdownStreamSnapshot | null = null;
  let lastFinalResult: MarkdownSliceParseResult<V> | null = null;

  let boundFormats: object | null = null;
  let boundRemarkPlugins: readonly unknown[] = [];
  let boundOwnerStates: readonly unknown[] = [];

  let committedSegments: CommittedSegment[] = [];
  let committedBlocks: Descendant[] = [];
  let committedEnd = 0;
  let committedLines = 0;
  let committedSyntaxNodes = 0;
  let rejectedBoundaries = new Set<number>();
  let tableBailedAt = -1;
  let hasDefinition = false;
  let tailHealedLast = false;
  let tableState: IncrementalTableState | null = null;
  let fenceState: IncrementalFenceState | null = null;

  const metrics: MutableMetrics = {
    appendCodeFastPaths: 0,
    appendTextFastPaths: 0,
    fullTailParses: 0,
    parsedChars: 0,
    parserCalls: 0,
    tableRowFastPaths: 0,
  };

  const resetInternalState = () => {
    committedSegments = [];
    committedBlocks = [];
    committedEnd = 0;
    committedLines = 0;
    committedSyntaxNodes = 0;
    rejectedBoundaries = new Set();
    tableBailedAt = -1;
    hasDefinition = false;
    tailHealedLast = false;
    tableState = null;
    fenceState = null;
    lastPreviewSnapshot = null;
    lastFinalResult = null;
  };

  const exceedsByteLimit = (diagnostics: MarkdownDiagnostics): boolean =>
    reportMarkdownByteLimit(rawByteLength, policyLimits.maxBytes, diagnostics);

  const appendNormalized = (chunk: string): string => {
    if (!chunk) return '';
    let input = chunk;

    if (pendingCr) {
      pendingCr = false;
      if (input.startsWith('\n')) {
        input = input.slice(1);
      }
    }
    if (!input) return '';
    if (input.endsWith('\r')) {
      pendingCr = true;
    }

    return input.replaceAll(/\r\n?/g, '\n');
  };

  const ensureRuntimeBound = (runtime: MarkdownRuntime): boolean => {
    const ownerStates = getOwnerStates();
    const hadBinding = boundFormats !== null;
    const same =
      boundFormats === runtime.formats &&
      samePlugins(
        { remarkPlugins: boundRemarkPlugins },
        runtime.options.remarkPlugins
      ) &&
      boundOwnerStates.length === ownerStates.length &&
      boundOwnerStates.every((state, index) => state === ownerStates[index]);

    if (!same) {
      boundFormats = runtime.formats;
      boundRemarkPlugins = runtime.options.remarkPlugins;
      boundOwnerStates = ownerStates;
      if (hadBinding) {
        resetInternalState();

        return true;
      }
    }

    return false;
  };

  const parseFragment = (
    runtime: MarkdownRuntime,
    text: string,
    parseOpts: Readonly<{
      inline?: boolean;
      limits?: Partial<MarkdownParseLimits>;
      lossPolicy: 'allow' | 'reject';
      positionShift?: Readonly<{
        lines: number;
        minLine?: number;
        offset: number;
      }>;
      previousRootSibling?: MdRootContent | null;
      suppressEndTagRepair?: boolean;
    }>,
    diagnostics: MarkdownDiagnostics
  ): {
    hasDefinition: boolean;
    nodes: readonly Descendant[] | null;
    roots: readonly MdRootContent[];
    syntaxNodes: number;
  } => {
    metrics.parserCalls += 1;
    metrics.parsedChars += text.length;
    let hasDef = false;
    let roots: readonly MdRootContent[] = [];
    let syntaxNodes = 0;

    try {
      const parsed = markdownToSlateNodesWithRuntime(
        runtime,
        text,
        {
          limits: parseOpts.limits ?? policyLimits,
          lossPolicy: parseOpts.lossPolicy,
        },
        diagnostics,
        {
          inline: parseOpts.inline,
          onHasDefinition: (found) => {
            hasDef = found;
          },
          onRootChildren: (children) => {
            roots = children;
          },
          onSyntaxNodes: (count) => {
            syntaxNodes = count;
          },
          positionShift: parseOpts.positionShift,
          previousRootSibling: parseOpts.previousRootSibling,
          suppressEndTagRepair: parseOpts.suppressEndTagRepair,
        },
        text
      );

      return { hasDefinition: hasDef, nodes: parsed, roots, syntaxNodes };
    } catch (error) {
      if (error instanceof ReportedMarkdownFailureError) {
        return {
          hasDefinition: hasDef,
          nodes: null,
          roots: [],
          syntaxNodes: 0,
        };
      }
      throw error;
    }
  };

  const validatePreviewBlocks = (
    runtime: MarkdownRuntime,
    blocks: readonly Descendant[],
    diagnostics: MarkdownDiagnostics
  ): Readonly<{ nodes: readonly Descendant[]; repaired: boolean }> | null => {
    const unlanded =
      landsMarkdownParagraph(runtime.registry) &&
      findMarkdownParagraph(blocks, []);

    if (unlanded) {
      reportUnlandedParagraph(
        diagnostics,
        'No paragraph plugin is installed, and only a document parse lands a Markdown paragraph.',
        unlanded
      );

      return null;
    }
    try {
      runtime.state.schema.assertFragment(blocks);

      return { nodes: blocks, repaired: false };
    } catch {
      // Schema-constrained incomplete containers (such as <columnGroup> with 1
      // <column>) repair for live preview only; repaired blocks are never committed.
      try {
        const fitted = runtime.state.schema.fitDocument({
          children: blocks.filter((node): node is Element =>
            ElementApi.isElement(node)
          ),
        }).children;

        runtime.state.schema.assertFragment(fitted);

        return { nodes: fitted, repaired: true };
      } catch (error) {
        reportSchemaInvalid(error, diagnostics);

        return null;
      }
    }
  };

  const publishPreviewOk = (
    nextNodes: readonly Descendant[],
    warnings: readonly MarkdownWarningDiagnostic[]
  ): MarkdownStreamSnapshot => {
    const snap: MarkdownStreamSnapshot = Object.freeze({
      diagnostics: Object.freeze([...warnings]),
      nodes: deepFreezeNode([...nextNodes]),
      ok: true,
    });

    lastPreviewSnapshot = snap;

    return snap;
  };

  const publishPreviewError = (
    diagnostics: readonly MarkdownDiagnostic[]
  ): MarkdownStreamSnapshot => {
    const orderedDiagnostics = partitionErrorFirstDiagnostics(diagnostics);

    if (!orderedDiagnostics) {
      throw new Error(
        'Failed Markdown stream preview must contain at least one error diagnostic.'
      );
    }

    const snap: MarkdownStreamSnapshot = Object.freeze({
      diagnostics: orderedDiagnostics,
      ok: false,
    });

    lastPreviewSnapshot = snap;

    return snap;
  };

  const tryParagraphFastPath = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot | null => {
    if (
      !lastPreviewSnapshot?.ok ||
      !normChunk ||
      tailHealedLast ||
      tableState ||
      fenceState ||
      hasDefinition ||
      rawSource.includes('\r') ||
      rawSource.startsWith(BYTE_ORDER_MARK) ||
      !knowsPluginSyntax(runtime) ||
      !hasOnlyKnownLocalRemarkPlugins(runtime) ||
      !isDefaultDecoder(runtime, 'paragraph', 'markdown') ||
      PROSE_TRIGGER_RE.test(normChunk)
    ) {
      return null;
    }
    const prevNodes = lastPreviewSnapshot.nodes;

    if (prevNodes.length !== committedBlocks.length + 1) return null;
    const tailBlock = prevNodes.at(-1);
    const paragraphType = getMarkdownParagraphType(runtime.registry);

    if (
      !tailBlock ||
      !ElementApi.isElement(tailBlock) ||
      tailBlock.type !== paragraphType ||
      tailBlock.children.length !== 1
    ) {
      return null;
    }
    const leaf = tailBlock.children[0];

    if (!TextApi.isText(leaf) || Object.keys(leaf).length !== 1) return null;
    const tailSource = normalizedSource.slice(committedEnd);

    if (
      PROSE_TRIGGER_RE.test(tailSource) ||
      PROSE_START_GUARD_RE.test(tailSource)
    ) {
      return null;
    }
    const prevTailSource = tailSource.slice(
      0,
      tailSource.length - normChunk.length
    );
    const prevDisplay = prevTailSource.replace(/[ \t]+$/, '');
    const nextDisplay = tailSource.replace(/[ \t]+$/, '');

    if (!prevDisplay || !nextDisplay || leaf.text !== prevDisplay) {
      return null;
    }

    metrics.appendTextFastPaths += 1;

    if (nextDisplay === leaf.text) {
      return lastPreviewSnapshot;
    }

    const updatedParagraph: Element = deepFreezeNode({
      ...tailBlock,
      children: [{ text: nextDisplay }],
    });
    const nextNodes = [...committedBlocks, updatedParagraph];

    return publishPreviewOk(nextNodes, lastPreviewSnapshot.diagnostics);
  };

  const tryOpenFenceFastPath = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot | null => {
    if (
      !fenceState ||
      !lastPreviewSnapshot?.ok ||
      !normChunk ||
      normChunk.includes('\0') ||
      hasDefinition ||
      rawSource.includes('\r') ||
      rawSource.startsWith(BYTE_ORDER_MARK) ||
      !knowsPluginSyntax(runtime) ||
      !hasOnlyKnownLocalRemarkPlugins(runtime) ||
      !isDefaultDecoder(runtime, 'code', PLUGINS.codeBlock)
    ) {
      return null;
    }

    const tailSlice = normalizedSource.slice(fenceState.processedEnd);

    if (fenceState.indent > 0 && tailSlice.includes('\t')) {
      fenceState = null;

      return null;
    }
    const firstLineStart = normalizedSource.lastIndexOf(
      '\n',
      fenceState.processedEnd - 1
    );
    const currentLinePrefix = normalizedSource.slice(
      firstLineStart + 1,
      fenceState.processedEnd
    );
    const combined = currentLinePrefix + tailSlice;
    const lines = combined.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const isLast = i === lines.length - 1;

      if (
        couldBeClosingFenceLine(
          lines[i],
          fenceState.char,
          fenceState.length,
          isLast
        )
      ) {
        fenceState = null;

        return null;
      }
    }

    let appended = '';
    let { pendingNewline } = fenceState;
    let pos = 0;

    while (pos < tailSlice.length) {
      const nl = tailSlice.indexOf('\n', pos);
      const isAtLineStart = pos === 0 ? currentLinePrefix.length === 0 : true;

      if (nl === -1) {
        const part = tailSlice.slice(pos);

        if (part.length > 0) {
          if (pendingNewline) {
            appended += '\n';
            pendingNewline = false;
          }
          appended += isAtLineStart
            ? stripLeadingIndent(part, fenceState.indent)
            : part;
        }
        break;
      }

      const linePart = tailSlice.slice(pos, nl);

      if (pendingNewline) {
        appended += '\n';
        pendingNewline = false;
      }
      appended += isAtLineStart
        ? stripLeadingIndent(linePart, fenceState.indent)
        : linePart;
      pendingNewline = true;
      pos = nl + 1;
    }

    fenceState.pendingNewline = pendingNewline;
    fenceState.processedEnd = normalizedSource.length;

    if (!appended) {
      return lastPreviewSnapshot;
    }

    const prevLeaf = fenceState.codeBlock.children[0];
    const prevText = TextApi.isText(prevLeaf) ? prevLeaf.text : '';
    const updatedBlock: Element = deepFreezeNode({
      ...fenceState.codeBlock,
      children: [{ text: prevText + appended }],
    });

    fenceState.codeBlock = updatedBlock;
    const nextNodes = [...committedBlocks, updatedBlock];

    metrics.appendCodeFastPaths += 1;

    return publishPreviewOk(nextNodes, lastPreviewSnapshot.diagnostics);
  };

  const filterTableRowWarnings = (
    diags: readonly MarkdownWarningDiagnostic[]
  ): MarkdownWarningDiagnostic[] =>
    diags.filter((diagnostic) => {
      const source = 'source' in diagnostic ? diagnostic.source : undefined;

      return !(source?.start && source.start.line < 3);
    });

  const rebaseLimitDiagnostics = (
    diags: readonly MarkdownDiagnostic[],
    maxNodes: number
  ): MarkdownDiagnostic[] =>
    committedSyntaxNodes === 0
      ? [...diags]
      : diags.map((diagnostic) => {
          if (
            diagnostic.code === 'markdown-limit-exceeded' &&
            diagnostic.limit === 'maxNodes'
          ) {
            return Object.freeze({
              ...diagnostic,
              actual: diagnostic.actual + committedSyntaxNodes,
              maximum: maxNodes,
              message: `Markdown contains more than ${maxNodes} syntax nodes.`,
            });
          }

          return diagnostic;
        });

  const bailTable = () => {
    tableState = null;
    tableBailedAt = committedEnd;

    return null;
  };

  const tryIncrementalTable = (
    runtime: MarkdownRuntime,
    grammar: MarkdownTailGrammar
  ): MarkdownStreamSnapshot | null => {
    if (
      !grammar.table ||
      (lastPreviewSnapshot !== null && !lastPreviewSnapshot.ok) ||
      hasDefinition ||
      tableBailedAt === committedEnd ||
      rawSource.startsWith(BYTE_ORDER_MARK) ||
      !knowsPluginSyntax(runtime) ||
      !hasOnlyKnownLocalRemarkPlugins(runtime) ||
      !isDefaultDecoder(runtime, 'table', PLUGINS.table)
    ) {
      tableState = null;

      return null;
    }

    const hasCr = rawSource.includes('\r');
    const tableType = runtime.registry.type(PLUGINS.table);
    const tail = normalizedSource.slice(committedEnd);

    if (!tableState) {
      const nl1 = tail.indexOf('\n');

      if (nl1 === -1) return null;
      const nl2 = tail.indexOf('\n', nl1 + 1);

      if (nl2 === -1) return null;
      const headerLine = tail.slice(0, nl1);
      const sepLine = tail.slice(nl1 + 1, nl2);

      if (!headerLine.includes('|') || !TABLE_SEPARATOR_LINE_RE.test(sepLine)) {
        return null;
      }
      const headerLines = `${headerLine}\n${sepLine}`;
      const headerDiag = new MarkdownDiagnostics();
      const remainingNodes = Math.max(
        1,
        policyLimits.maxNodes - committedSyntaxNodes
      );
      const parsedHeader = parseFragment(
        runtime,
        headerLines,
        {
          limits: { ...policyLimits, maxNodes: remainingNodes },
          lossPolicy: 'allow',
          positionShift: { lines: committedLines, offset: committedEnd },
        },
        headerDiag
      );

      if (
        !parsedHeader.nodes ||
        headerDiag.failure() ||
        parsedHeader.nodes.length !== 1 ||
        parsedHeader.hasDefinition ||
        (hasCr && headerDiag.all().length > 0)
      ) {
        return bailTable();
      }
      const tableNode = parsedHeader.nodes[0];

      if (
        !ElementApi.isElement(tableNode) ||
        tableNode.type !== tableType ||
        tableNode.children.length !== 1 ||
        !ElementApi.isElement(tableNode.children[0])
      ) {
        return bailTable();
      }

      const headerRow = deepFreezeNode(tableNode.children[0]);

      tableState = {
        colCount: headerRow.children.length,
        committedRows: [headerRow],
        committedRowSyntaxNodes: 0,
        diagnostics: [...headerDiag.warnings()],
        headerLines,
        headerSyntaxNodes: parsedHeader.syntaxNodes,
        nextRowLine: committedLines + 2,
        nextRowOffset: committedEnd + nl2 + 1,
        tableBase: tableNode,
        tableStart: committedEnd,
        tableType,
      };
    }

    const newlyValidatedRows: Element[] = [];

    while (tableState.nextRowOffset < normalizedSource.length) {
      const rowOffset = tableState.nextRowOffset;
      const nl = normalizedSource.indexOf('\n', rowOffset);

      if (nl === -1) break;
      const line = normalizedSource.slice(rowOffset, nl);

      if (BLANK_RE.test(line) || NON_TABLE_LINE_START_RE.test(line)) {
        return bailTable();
      }
      const rowDiag = new MarkdownDiagnostics();
      const parsedRow = parseFragment(
        runtime,
        `${tableState.headerLines}\n${line}`,
        {
          lossPolicy: 'allow',
          positionShift: {
            lines: tableState.nextRowLine - 2,
            minLine: 3,
            offset: rowOffset - (tableState.headerLines.length + 1),
          },
        },
        rowDiag
      );

      if (
        !parsedRow.nodes ||
        rowDiag.failure() ||
        parsedRow.nodes.length !== 1 ||
        parsedRow.hasDefinition
      ) {
        return bailTable();
      }
      const rowDiagnostics = filterTableRowWarnings(rowDiag.warnings());

      if (hasCr && rowDiagnostics.length > 0) {
        return bailTable();
      }
      const rowSyntaxDelta = Math.max(
        0,
        parsedRow.syntaxNodes - tableState.headerSyntaxNodes
      );

      if (
        committedSyntaxNodes +
          tableState.headerSyntaxNodes +
          tableState.committedRowSyntaxNodes +
          rowSyntaxDelta >
        policyLimits.maxNodes
      ) {
        return bailTable();
      }
      const tableNode = parsedRow.nodes[0];

      if (
        !ElementApi.isElement(tableNode) ||
        tableNode.type !== tableState.tableType ||
        tableNode.children.length !== 2 ||
        !ElementApi.isElement(tableNode.children[0]) ||
        !ElementApi.isElement(tableNode.children[1])
      ) {
        return bailTable();
      }
      const parsedHeader = tableNode.children[0];
      const bodyRow = deepFreezeNode(tableNode.children[1]);

      // Widening row pads earlier rows in BaseTablePlugin -> fall back to full splice.
      if (
        parsedHeader.children.length > tableState.colCount ||
        bodyRow.children.length > tableState.colCount
      ) {
        return bailTable();
      }

      tableState.committedRows.push(bodyRow);
      newlyValidatedRows.push(bodyRow);
      tableState.committedRowSyntaxNodes += rowSyntaxDelta;
      if (rowDiagnostics.length > 0) {
        tableState.diagnostics.push(...rowDiagnostics);
      }
      tableState.nextRowOffset = nl + 1;
      tableState.nextRowLine += 1;
      metrics.tableRowFastPaths += 1;
    }

    let nextInProgress: Element | null = null;
    let partialDiags: MarkdownWarningDiagnostic[] = [];
    const partialOffset = tableState.nextRowOffset;
    const partialLine = normalizedSource.slice(partialOffset);

    if (partialLine.length > 0 && !/^ {1,3}$/.test(partialLine)) {
      if (
        BLANK_RE.test(partialLine) ||
        NON_TABLE_LINE_START_RE.test(partialLine)
      ) {
        return bailTable();
      }
      const healedPartial = healTableRowTail(partialLine, {
        grammar,
        incompleteLinks,
        mode: 'inline',
        tags: runtime.formats.tags,
      });
      const rowDiag = new MarkdownDiagnostics();
      const parsedPartial = parseFragment(
        runtime,
        `${tableState.headerLines}\n${healedPartial.healed}`,
        {
          lossPolicy: 'allow',
          positionShift: {
            lines: tableState.nextRowLine - 2,
            minLine: 3,
            offset: partialOffset - (tableState.headerLines.length + 1),
          },
          suppressEndTagRepair: true,
        },
        rowDiag
      );

      if (
        !parsedPartial.nodes ||
        rowDiag.failure() ||
        parsedPartial.nodes.length !== 1 ||
        parsedPartial.hasDefinition
      ) {
        return bailTable();
      }
      partialDiags = filterTableRowWarnings(rowDiag.warnings());
      if (hasCr && partialDiags.length > 0) {
        return bailTable();
      }
      const partialSyntaxDelta = Math.max(
        0,
        parsedPartial.syntaxNodes - tableState.headerSyntaxNodes
      );

      if (
        committedSyntaxNodes +
          tableState.headerSyntaxNodes +
          tableState.committedRowSyntaxNodes +
          partialSyntaxDelta >
        policyLimits.maxNodes
      ) {
        return bailTable();
      }
      const tableNode = parsedPartial.nodes[0];

      if (
        !ElementApi.isElement(tableNode) ||
        tableNode.type !== tableState.tableType ||
        tableNode.children.length !== 2 ||
        !ElementApi.isElement(tableNode.children[0]) ||
        !ElementApi.isElement(tableNode.children[1])
      ) {
        return bailTable();
      }
      if (
        tableNode.children[0].children.length > tableState.colCount ||
        tableNode.children[1].children.length > tableState.colCount
      ) {
        return bailTable();
      }
      nextInProgress = deepFreezeNode(
        stripHeldSuffix(
          [tableNode.children[1]],
          healedPartial.heldSuffix,
          runtime
        )[0] as Element
      );
      newlyValidatedRows.push(nextInProgress);
      metrics.tableRowFastPaths += 1;
    }

    const validationTarget: Element = {
      ...tableState.tableBase,
      children:
        newlyValidatedRows.length > 0
          ? [tableState.committedRows[0], ...newlyValidatedRows]
          : [tableState.committedRows[0]],
    };
    const tableCheckDiag = new MarkdownDiagnostics();
    const validatedTable = validatePreviewBlocks(
      runtime,
      [validationTarget],
      tableCheckDiag
    );

    if (!validatedTable || validatedTable.repaired) {
      return bailTable();
    }

    const rows = nextInProgress
      ? [...tableState.committedRows, nextInProgress]
      : [...tableState.committedRows];
    const tableElement: Element = deepFreezeNode({
      ...tableState.tableBase,
      children: rows,
    });
    const nextNodes = [...committedBlocks, tableElement];

    return publishPreviewOk(nextNodes, [
      ...committedSegments.flatMap((s) => s.diagnostics),
      ...tableState.diagnostics,
      ...partialDiags,
    ]);
  };

  const maybeTrackOpenFence = (
    runtime: MarkdownRuntime,
    tail: string,
    tailBlocks: readonly Descendant[]
  ) => {
    fenceState = null;
    if (
      tailBlocks.length !== 1 ||
      !knowsPluginSyntax(runtime) ||
      !hasOnlyKnownLocalRemarkPlugins(runtime) ||
      !isDefaultDecoder(runtime, 'code', PLUGINS.codeBlock)
    ) {
      return;
    }
    const block = tailBlocks[0];

    if (!ElementApi.isElement(block) || block.type !== PLUGINS.codeBlock) {
      return;
    }
    const firstNl = tail.indexOf('\n');

    if (firstNl === -1) return;
    const openLine = tail.slice(0, firstNl);
    const fence = matchFenceOpen(openLine);

    if (!fence) return;
    const fenceChar = fence.char as '`' | '~';
    const fenceLen = fence.length;
    let indent = 0;

    while (indent < openLine.length && openLine[indent] === ' ') indent += 1;
    const body = tail.slice(firstNl + 1);
    const bodyLines = body.split('\n');

    for (let i = 0; i < bodyLines.length; i++) {
      if (
        couldBeClosingFenceLine(
          bodyLines[i],
          fenceChar,
          fenceLen,
          i === bodyLines.length - 1
        )
      ) {
        return;
      }
    }

    fenceState = {
      char: fenceChar,
      codeBlock: deepFreezeNode(block),
      indent,
      length: fenceLen,
      pendingNewline: body.endsWith('\n'),
      processedEnd: normalizedSource.length,
    };
  };

  const updateInlinePreview = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot => {
    const diagnostics = new MarkdownDiagnostics();

    if (exceedsByteLimit(diagnostics)) {
      return publishPreviewError(diagnostics.all());
    }

    const inlineBody = normalizedSource.startsWith(BYTE_ORDER_MARK)
      ? normalizedSource.slice(1)
      : normalizedSource;
    const trimmed = inlineBody.trim();

    if (!trimmed) {
      return publishPreviewOk(
        parseInlineWhitespace(inlineBody),
        diagnostics.warnings()
      );
    }

    if (
      lastPreviewSnapshot?.ok &&
      normChunk &&
      !rawSource.startsWith(BYTE_ORDER_MARK) &&
      !/\s$/.test(normChunk) &&
      !tailHealedLast &&
      !PROSE_TRIGGER_RE.test(normChunk) &&
      !PROSE_TRIGGER_RE.test(normalizedSource) &&
      !PROSE_START_GUARD_RE.test(normalizedSource) &&
      knowsPluginSyntax(runtime) &&
      hasOnlyKnownLocalRemarkPlugins(runtime) &&
      isDefaultDecoder(runtime, 'paragraph', 'markdown') &&
      lastPreviewSnapshot.nodes.length === 1 &&
      TextApi.isText(lastPreviewSnapshot.nodes[0]) &&
      Object.keys(lastPreviewSnapshot.nodes[0]).length === 1 &&
      !/\s$/.test(lastPreviewSnapshot.nodes[0].text) &&
      lastPreviewSnapshot.nodes[0].text ===
        normalizedSource.slice(0, normalizedSource.length - normChunk.length)
    ) {
      const updated: Descendant = deepFreezeNode({
        text: lastPreviewSnapshot.nodes[0].text + normChunk,
      });

      metrics.appendTextFastPaths += 1;

      return publishPreviewOk([updated], lastPreviewSnapshot.diagnostics);
    }

    const grammar = probeMarkdownTailGrammar(runtime);
    const leadingWs = /^\s*/.exec(inlineBody)?.[0] ?? '';
    const contentSource = inlineBody.slice(leadingWs.length);
    const inlineHasDef = hasCompleteDefinitionOutsideCode(inlineBody);
    const healed = inlineHasDef
      ? healDefinitionTail(contentSource, runtime.formats.tags, grammar.math)
      : healMarkdownTail(contentSource, {
          grammar,
          incompleteLinks,
          mode: 'inline',
          tags: runtime.formats.tags,
        });

    tailHealedLast = healed.modified;
    const trimmedHealed = healed.rawHtmlTail
      ? healed.healed.replace(/^[ \t\n\r]+|[\n\r]+$/g, '')
      : healed.healed.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');

    if (!trimmedHealed) {
      return publishPreviewOk(
        parseInlineWhitespace(leadingWs),
        diagnostics.warnings()
      );
    }

    metrics.fullTailParses += 1;
    const parsed = parseFragment(
      runtime,
      trimmedHealed,
      { inline: true, lossPolicy: 'allow', suppressEndTagRepair: true },
      diagnostics
    );

    if (!parsed.nodes) {
      return publishPreviewError(diagnostics.all());
    }

    const blocks = snapshotBlocks(runtime, parsed.nodes);
    const first = blocks[0];
    const paragraphType = getMarkdownParagraphType(runtime.registry);

    if (
      blocks.length !== 1 ||
      !ElementApi.isElement(first) ||
      first.type !== paragraphType
    ) {
      diagnostics.report({
        actual: blocks.length,
        code: 'markdown-inline-blocks',
        message:
          blocks.length > 1
            ? `Inline Markdown produced ${blocks.length} blocks. Use parseSlice for block content.`
            : `Inline Markdown produced a "${ElementApi.isElement(first) ? first.type : 'text'}" block. Use parseSlice for block content.`,
        severity: 'error',
      });

      return publishPreviewError(diagnostics.all());
    }

    const rawInlineNodes: Descendant[] = [
      ...parseInlineWhitespace(leadingWs),
      ...first.children,
    ];
    const inlineNodes = stripHeldSuffix(
      rawInlineNodes,
      healed.heldSuffix,
      runtime
    );

    try {
      runtime.state.schema.assertFragment(inlineNodes);
    } catch (error) {
      reportSchemaInvalid(error, diagnostics);

      return publishPreviewError(diagnostics.all());
    }

    return publishPreviewOk(inlineNodes, diagnostics.warnings());
  };

  const updateBlocksPreview = (
    runtime: MarkdownRuntime,
    normChunk: string
  ): MarkdownStreamSnapshot => {
    const diagnostics = new MarkdownDiagnostics();

    if (exceedsByteLimit(diagnostics)) {
      return publishPreviewError(diagnostics.all());
    }

    const prevCommittedCount = committedBlocks.length;

    const invalidateForDefinition = () => {
      hasDefinition = true;
      if (committedSegments.length > 0 || tableState || fenceState) {
        committedSegments = [];
        committedBlocks = [];
        committedEnd = 0;
        committedLines = 0;
        committedSyntaxNodes = 0;
        rejectedBoundaries = new Set();
        tableBailedAt = -1;
        tableState = null;
        fenceState = null;
      }
    };

    const textHit = tryParagraphFastPath(runtime, normChunk);

    if (textHit) return textHit;

    const fenceHit = tryOpenFenceFastPath(runtime, normChunk);

    if (fenceHit) return fenceHit;

    const grammar = probeMarkdownTailGrammar(runtime);

    if (!fenceState) {
      const tableHit = tryIncrementalTable(runtime, grammar);

      if (tableHit) return tableHit;
    }

    const canSegment =
      !hasDefinition &&
      !rawSource.includes('\r') &&
      !rawSource.startsWith(BYTE_ORDER_MARK) &&
      knowsPluginSyntax(runtime) &&
      hasOnlyKnownLocalRemarkPlugins(runtime);

    if (canSegment) {
      const candidates = proposeSegmentBoundaries(
        normalizedSource,
        committedEnd,
        runtime.formats.tags
      );

      for (const boundary of candidates) {
        if (rejectedBoundaries.has(boundary)) continue;
        const segmentText = normalizedSource.slice(committedEnd, boundary);
        const segDiag = new MarkdownDiagnostics();
        const remainingNodes = Math.max(
          1,
          policyLimits.maxNodes - committedSyntaxNodes
        );
        const parsedSeg = parseFragment(
          runtime,
          segmentText,
          {
            limits: { ...policyLimits, maxNodes: remainingNodes },
            lossPolicy: 'allow',
            positionShift: { lines: committedLines, offset: committedEnd },
            previousRootSibling: committedSegments.at(-1)?.lastRoot ?? null,
          },
          segDiag
        );

        if (!parsedSeg.nodes || segDiag.failure()) break;
        if (parsedSeg.hasDefinition) {
          invalidateForDefinition();
          break;
        }
        const lastRoot = parsedSeg.roots.at(-1) ?? null;
        const segWarnings = segDiag.warnings();

        if (
          holdsSegmentOpen(segmentText, lastRoot, committedLines) ||
          !inSourceOrder(parsedSeg.roots) ||
          hasUnplacedDiagnostic(segWarnings) ||
          hasUnclosedTagDiagnostic(segWarnings)
        ) {
          rejectedBoundaries.add(boundary);
          continue;
        }
        const blocks = snapshotBlocks(runtime, parsedSeg.nodes);
        const validated = validatePreviewBlocks(runtime, blocks, segDiag);

        // Never commit schema-repaired segments: finish() must validate them strictly.
        if (!validated || validated.repaired) {
          rejectedBoundaries.add(boundary);
          break;
        }

        committedSegments.push({
          diagnostics: segWarnings,
          lastRoot,
        });
        committedBlocks.push(...validated.nodes);
        committedLines += countLinesBefore(segmentText, segmentText.length);
        committedEnd = boundary;
        committedSyntaxNodes += Math.max(0, parsedSeg.syntaxNodes - 1);
        rejectedBoundaries = new Set();
        tableBailedAt = -1;
        tableState = null;
        fenceState = null;
      }

      if (
        !hasDefinition &&
        !fenceState &&
        committedBlocks.length > prevCommittedCount
      ) {
        const tableHit = tryIncrementalTable(runtime, grammar);

        if (tableHit) return tableHit;
      }
    }

    const parseTailPass = (): MarkdownStreamSnapshot => {
      const tail = normalizedSource.slice(committedEnd);
      const healed = hasCompleteDefinitionOutsideCode(tail)
        ? healDefinitionTail(tail, runtime.formats.tags, grammar.math)
        : healMarkdownTail(tail, {
            grammar,
            incompleteLinks,
            mode: 'blocks',
            tags: runtime.formats.tags,
          });

      tailHealedLast = healed.modified;

      let tailBlocks: readonly Descendant[] = [];
      const tailDiag = new MarkdownDiagnostics();

      if (healed.healed.length > 0) {
        metrics.fullTailParses += 1;
        const remainingNodes = Math.max(
          1,
          policyLimits.maxNodes - committedSyntaxNodes
        );
        const parsedTail = parseFragment(
          runtime,
          healed.healed,
          {
            limits: { ...policyLimits, maxNodes: remainingNodes },
            lossPolicy: 'allow',
            positionShift: { lines: committedLines, offset: committedEnd },
            previousRootSibling: committedSegments.at(-1)?.lastRoot ?? null,
            suppressEndTagRepair: true,
          },
          tailDiag
        );

        if (!parsedTail.nodes || tailDiag.failure()) {
          return publishPreviewError([
            ...committedSegments.flatMap((s) => s.diagnostics),
            ...rebaseLimitDiagnostics(tailDiag.all(), policyLimits.maxNodes),
          ]);
        }
        if (!hasDefinition && parsedTail.hasDefinition) {
          const hadCommitted =
            committedSegments.length > 0 ||
            tableState !== null ||
            fenceState !== null;

          invalidateForDefinition();
          if (hadCommitted) return parseTailPass();
        }
        const blocks = snapshotBlocks(runtime, parsedTail.nodes);
        const validated = validatePreviewBlocks(runtime, blocks, tailDiag);

        if (!validated) {
          return publishPreviewError([
            ...committedSegments.flatMap((s) => s.diagnostics),
            ...rebaseLimitDiagnostics(tailDiag.all(), policyLimits.maxNodes),
          ]);
        }
        tailBlocks = stripHeldSuffix(
          validated.nodes,
          healed.heldSuffix,
          runtime
        );
      }

      maybeTrackOpenFence(runtime, tail, tailBlocks);

      return publishPreviewOk(
        [...committedBlocks, ...tailBlocks],
        [
          ...committedSegments.flatMap((s) => s.diagnostics),
          ...tailDiag.warnings(),
        ]
      );
    };

    return parseTailPass();
  };

  const appendWithRuntime = (
    runtime: MarkdownRuntime,
    chunk: string,
    runtimeReset: boolean
  ): MarkdownStreamSnapshot => {
    if (!chunk) {
      if (!runtimeReset && lastPreviewSnapshot !== null) {
        return lastPreviewSnapshot;
      }

      return mode === 'inline'
        ? updateInlinePreview(runtime, '')
        : updateBlocksPreview(runtime, '');
    }

    if (lastFinalResult !== null) {
      resetInternalState();
    }
    const normChunk = appendNormalized(chunk);
    const byteUpdate = utf8ByteLength(chunk, pendingHighSurrogate);

    rawSource += chunk;
    rawByteLength += byteUpdate.bytes;
    pendingHighSurrogate = byteUpdate.endsHighSurrogate;
    normalizedSource += normChunk;

    return mode === 'inline'
      ? updateInlinePreview(runtime, normChunk)
      : updateBlocksPreview(runtime, normChunk);
  };

  const runAppend = (chunk: string): MarkdownStreamSnapshot =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) =>
      appendWithRuntime(runtime, chunk, ensureRuntimeBound(runtime))
    );

  const publishFinalResult = (
    result: MarkdownSliceParseResult<V>
  ): MarkdownSliceParseResult<V> => {
    lastFinalResult = result;

    return result;
  };

  const runFinish = (): MarkdownSliceParseResult<V> =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const runtimeReset = ensureRuntimeBound(runtime);

      tableState = null;
      fenceState = null;

      if (!runtimeReset && lastFinalResult !== null) {
        return lastFinalResult;
      }

      if (mode === 'inline') {
        const result = parseMarkdownInlineWithRuntime(runtime, rawSource, {
          limits: policyLimits,
          lossPolicy: finishLossPolicy,
        }) as MarkdownSliceParseResult<V>;

        return publishFinalResult(result);
      }

      const diagnostics = new MarkdownDiagnostics();

      if (exceedsByteLimit(diagnostics)) {
        const ordered = partitionErrorFirstDiagnostics(diagnostics.all());

        if (!ordered) {
          throw new Error(
            'Failed Markdown stream finish must contain at least one error diagnostic.'
          );
        }

        return publishFinalResult(
          Object.freeze({ diagnostics: ordered, ok: false })
        );
      }

      const canReuseCommitted =
        lastPreviewSnapshot?.ok === true &&
        committedSegments.length > 0 &&
        !hasDefinition &&
        !rawSource.includes('\r') &&
        !rawSource.startsWith(BYTE_ORDER_MARK) &&
        hasOnlyKnownLocalRemarkPlugins(runtime) &&
        knowsPluginSyntax(runtime) &&
        (finishLossPolicy === 'allow' ||
          committedSegments.every((seg) => seg.diagnostics.length === 0));

      if (canReuseCommitted) {
        const tail = normalizedSource.slice(committedEnd);
        const remainingNodes = Math.max(
          1,
          policyLimits.maxNodes - committedSyntaxNodes
        );
        const tailDiag = new MarkdownDiagnostics();
        const parsedTail = tail
          ? parseFragment(
              runtime,
              tail,
              {
                limits: { ...policyLimits, maxNodes: remainingNodes },
                lossPolicy: finishLossPolicy,
                positionShift: { lines: committedLines, offset: committedEnd },
                previousRootSibling: committedSegments.at(-1)?.lastRoot ?? null,
              },
              tailDiag
            )
          : {
              hasDefinition: false,
              nodes: [] as readonly Descendant[],
              roots: [],
              syntaxNodes: 0,
            };

        if (
          parsedTail.nodes &&
          !tailDiag.failure() &&
          !parsedTail.hasDefinition
        ) {
          const tailBlocks = snapshotBlocks(runtime, parsedTail.nodes);
          const unlanded =
            landsMarkdownParagraph(runtime.registry) &&
            findMarkdownParagraph(tailBlocks, []);

          if (!unlanded) {
            try {
              const schema: MarkdownRuntime['state']['schema'] =
                runtime.state.schema;

              schema.assertFragment(tailBlocks);
              const allNodes = deepFreezeNode([
                ...committedBlocks,
                ...tailBlocks,
              ]);
              const slice = createValidatedContentSlice(
                allNodes,
                runtime.state.schema
              ) as ContentSlice<V>;
              const allWarnings = Object.freeze([
                ...committedSegments.flatMap((s) => s.diagnostics),
                ...tailDiag.warnings(),
              ]);

              return publishFinalResult(
                Object.freeze({
                  diagnostics: allWarnings,
                  ok: true,
                  slice,
                })
              );
            } catch {
              // Fall through to whole-source validation for accurate full-slice diagnostics.
            }
          }
        }
      }

      const fresh = parseMarkdownSliceWithRuntime(runtime, rawSource, {
        limits: policyLimits,
        lossPolicy: finishLossPolicy,
      });

      if (!fresh.ok) {
        return publishFinalResult(fresh);
      }

      const freshNodes = fresh.slice.content;
      const keepPrefix =
        lastPreviewSnapshot?.ok === true &&
        committedBlocks.length > 0 &&
        freshNodes.length >= committedBlocks.length &&
        sameUpToListIds(
          committedBlocks,
          freshNodes.slice(0, committedBlocks.length)
        );

      if (keepPrefix) {
        const tailNodes = freshNodes.slice(committedBlocks.length);
        const mergedNodes = deepFreezeNode([...committedBlocks, ...tailNodes]);
        const slice = createValidatedContentSlice(
          mergedNodes,
          runtime.state.schema
        ) as ContentSlice<V>;

        return publishFinalResult(
          Object.freeze({
            diagnostics: fresh.diagnostics,
            ok: true,
            slice,
          })
        );
      }

      return publishFinalResult(fresh as MarkdownSliceParseResult<V>);
    });

  const runReset = () => {
    rawSource = '';
    rawByteLength = 0;
    pendingHighSurrogate = false;
    normalizedSource = '';
    pendingCr = false;
    resetInternalState();
  };

  const runSet = (source: string): MarkdownStreamSnapshot =>
    withMarkdownRuntime(editor, getPluginState(), (runtime) => {
      const runtimeReset = ensureRuntimeBound(runtime);

      if (source === rawSource) {
        if (!runtimeReset && lastPreviewSnapshot !== null) {
          return lastPreviewSnapshot;
        }

        return mode === 'inline'
          ? updateInlinePreview(runtime, '')
          : updateBlocksPreview(runtime, '');
      }
      if (source.startsWith(rawSource) && lastFinalResult === null) {
        return appendWithRuntime(
          runtime,
          source.slice(rawSource.length),
          runtimeReset
        );
      }
      rawSource = '';
      rawByteLength = 0;
      pendingHighSurrogate = false;
      normalizedSource = '';
      pendingCr = false;
      resetInternalState();

      const normChunk = appendNormalized(source);
      const byteUpdate = utf8ByteLength(source);

      rawSource = source;
      rawByteLength = byteUpdate.bytes;
      pendingHighSurrogate = byteUpdate.endsHighSurrogate;
      normalizedSource = normChunk;

      return mode === 'inline'
        ? updateInlinePreview(runtime, normChunk)
        : updateBlocksPreview(runtime, normChunk);
    });

  const stream: MarkdownStream<V> = Object.freeze({
    append: runAppend,
    finish: runFinish,
    reset: runReset,
    set: runSet,
    get source() {
      return rawSource;
    },
  });

  streamMetrics.set(stream, metrics);

  return stream;
};
