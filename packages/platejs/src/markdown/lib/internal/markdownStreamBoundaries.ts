import { isElementNode, isTextNode } from '../../../core';
import type { RootContent as MdRootContent } from '../mdast';
import type { MarkdownDiagnostic, MarkdownWarningDiagnostic } from '../types';
import { type Descendant, type ElementNode, PLUGINS } from './coreCompat';
import type { MarkdownDiagnostics } from './markdownDiagnostics';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import { landsMarkdownParagraph } from './markdownParagraph';
import {
  findMarkdownParagraph,
  reportSchemaInvalid,
  reportUnlandedParagraph,
} from './markdownParse';
import type { MarkdownRuntime } from './markdownRuntime';
import { type MarkdownTagRegistry, markdownTextEnd } from './markdownTags';
import {
  BLANK_RE,
  type HealedMarkdownTail,
  INDENTED_CODE_RE,
  isFenceClose,
  matchFenceOpen,
  RAW_HTML_BLOCKS,
  scanMarkdownTailBlocks,
  trimIncompleteRegisteredTag,
} from './markdownTailHeal';

type MarkdownStreamMetrics = Readonly<{
  appendCodeFastPaths: number;
  appendTextFastPaths: number;
  fullTailParses: number;
  parsedChars: number;
  parserCalls: number;
  tableRowFastPaths: number;
}>;

export type MutableMetrics = {
  -readonly [K in keyof MarkdownStreamMetrics]: MarkdownStreamMetrics[K];
};

export const streamMetrics = new WeakMap<object, MutableMetrics>();

const LIST_RE = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
const LIST_START_RE = /^\d{1,9}$/;
const LEADING_WS_RE = /^[ \t]/;
const MATH_OR_FENCE_RE = /^ {0,3}(`{3,}|~{3,}|\${2,})/;
const COMPLETE_DEFINITION_LINE_RE =
  /^(?:[ \t>]|[*+-][ \t]|\d{1,9}[.)][ \t])*\[(?:[^[\]\\]|\\[\s\S])+\]:[ \t]*\S/;
export const TABLE_SEPARATOR_LINE_RE =
  /^[ \t]*\|?(?:[ \t]*:?-{1,}:?[ \t]*\|)+[ \t]*:?-{1,}:?[ \t]*\|?[ \t]*$|^[ \t]*\|[ \t]*:?-{1,}:?[ \t]*\|?[ \t]*$/;
export const NON_TABLE_LINE_START_RE =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|\$\$|<(?:pre|script|style|textarea|!--)|(?:[*+-]|\d{1,9}[.)])[ \t])/i;

// Characters or sequences that can trigger inline or block Markdown syntax or
// source preprocessing when appended to a plain unmarked paragraph.
export const PROSE_TRIGGER_RE =
  /[\0*_~[\]()\\`<>:&|#$!@;\n\r]| {2}|www\.|http/i;
export const PROSE_START_GUARD_RE = /^ {0,3}(?:[-+=]|\d{1,9}(?:[.)]|$))/;

export type CommittedSegment = Readonly<{
  diagnostics: readonly MarkdownWarningDiagnostic[];
  lastRoot: MdRootContent | null;
}>;

export type IncrementalTableState = {
  colCount: number;
  committedRows: ElementNode[];
  committedRowSyntaxNodes: number;
  diagnostics: MarkdownWarningDiagnostic[];
  headerLines: string;
  headerSyntaxNodes: number;
  nextRowLine: number;
  nextRowOffset: number;
  tableBase: ElementNode;
  tableStart: number;
  tableType: string;
};

export type IncrementalFenceState = {
  char: '`' | '~';
  codeBlock: ElementNode;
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

export const isDefaultDecoder = (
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

export const hasCompleteDefinitionOutsideCode = (source: string): boolean =>
  hasDefinitionMatching(source, COMPLETE_DEFINITION_LINE_RE);

export const deepFreezeNode = <T>(value: T): T => {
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

export const proposeSegmentBoundaries = (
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

export const holdsSegmentOpen = (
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
  if (isTextNode(node)) return node.text.length > 0;

  return node.children.some(hasNonEmptyText);
};

const stripHeldSuffixFromNode = (
  node: Descendant,
  suffix: string,
  runtime: MarkdownRuntime
): Descendant => {
  if (isTextNode(node)) {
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

export const stripHeldSuffix = (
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

export const hasUnclosedTagDiagnostic = (
  diagnostics: readonly MarkdownDiagnostic[]
): boolean =>
  diagnostics.some(
    (d) => d.code === 'markdown-tag-repair' && d.reason === 'unclosed'
  );

export const healDefinitionTail = (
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

export const countLinesBefore = (source: string, offset: number): number => {
  let count = 0;

  for (let i = 0; i < offset; i++) {
    if (source[i] === '\n') count += 1;
  }

  return count;
};

const diagnosticOffset = (diagnostic: MarkdownDiagnostic) =>
  ('source' in diagnostic ? diagnostic.source?.start?.offset : undefined) ??
  Number.NaN;

export const hasUnplacedDiagnostic = (
  diagnostics: readonly MarkdownDiagnostic[]
) =>
  diagnostics.some((diagnostic) => Number.isNaN(diagnosticOffset(diagnostic)));

export const inSourceOrder = (roots: readonly MdRootContent[]): boolean => {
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

export const stripLeadingIndent = (line: string, maxIndent: number): string => {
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

export const couldBeClosingFenceLine = (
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

export const parseInlineWhitespace = (source: string): Descendant[] =>
  source ? [{ text: source }] : [];

export const validateStreamPreviewBlocks = (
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
    try {
      const fitted = runtime.state.schema.fitDocument({
        children: blocks.filter((node): node is ElementNode =>
          isElementNode(node)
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

export const rebaseStreamLimitDiagnostics = (
  diags: readonly MarkdownDiagnostic[],
  committedSyntaxNodes: number,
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
