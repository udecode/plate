import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../../../core';
import type { MarkdownStreamSnapshot } from '../types';
import { getMarkdownParagraphType } from './markdownParagraph';
import { hasOnlyKnownLocalRemarkPlugins } from './markdownParser';
import type { MarkdownRuntime } from './markdownRuntime';
import {
  PROSE_START_GUARD_RE,
  PROSE_TRIGGER_RE,
} from './markdownStreamBoundaries';
import {
  canUseLocalFastPath,
  deepFreezeNode,
  isDefaultDecoder,
  knowsPluginSyntax,
  publishPreviewOk,
  type StreamState,
} from './markdownStreamState';
import { BLANK_RE, matchFenceOpen } from './markdownTailHeal';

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

export const tryParagraphFastPath = (
  state: StreamState,
  runtime: MarkdownRuntime,
  normChunk: string
): MarkdownStreamSnapshot | null => {
  const { lastPreviewSnapshot } = state;

  if (
    !lastPreviewSnapshot?.ok ||
    !normChunk ||
    state.tailHealedLast ||
    state.tableState ||
    state.fenceState ||
    !canUseLocalFastPath(state, runtime) ||
    !isDefaultDecoder(runtime, 'paragraph', 'markdown') ||
    PROSE_TRIGGER_RE.test(normChunk)
  ) {
    return null;
  }
  const prevNodes = lastPreviewSnapshot.nodes;

  if (prevNodes.length !== state.committedBlocks.length + 1) return null;
  const tailBlock = prevNodes.at(-1);
  const paragraphType = getMarkdownParagraphType(runtime.registry);

  if (
    !tailBlock ||
    !isElementNode(tailBlock) ||
    tailBlock.type !== paragraphType ||
    tailBlock.children.length !== 1
  ) {
    return null;
  }
  const leaf = tailBlock.children[0];

  if (!isTextNode(leaf) || Object.keys(leaf).length !== 1) return null;
  const tailSource = state.normalizedSource.slice(state.committedEnd);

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

  state.metrics.appendTextFastPaths += 1;

  if (nextDisplay === leaf.text) {
    return lastPreviewSnapshot;
  }

  const updatedParagraph: ElementNode = deepFreezeNode({
    ...tailBlock,
    children: [{ text: nextDisplay }],
  });

  return publishPreviewOk(
    state,
    [...state.committedBlocks, updatedParagraph],
    lastPreviewSnapshot.diagnostics
  );
};

export const tryOpenFenceFastPath = (
  state: StreamState,
  runtime: MarkdownRuntime,
  normChunk: string
): MarkdownStreamSnapshot | null => {
  const { fenceState, lastPreviewSnapshot } = state;

  if (
    !fenceState ||
    !lastPreviewSnapshot?.ok ||
    !normChunk ||
    normChunk.includes('\0') ||
    !canUseLocalFastPath(state, runtime) ||
    !isDefaultDecoder(runtime, 'code', 'codeBlock')
  ) {
    return null;
  }

  const { normalizedSource } = state;
  const tailSlice = normalizedSource.slice(fenceState.processedEnd);

  if (fenceState.indent > 0 && tailSlice.includes('\t')) {
    state.fenceState = null;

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

  for (let i = 0; i < lines.length; i += 1) {
    const isLast = i === lines.length - 1;

    if (
      couldBeClosingFenceLine(
        lines[i],
        fenceState.char,
        fenceState.length,
        isLast
      )
    ) {
      state.fenceState = null;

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
  const prevText = isTextNode(prevLeaf) ? prevLeaf.text : '';
  const updatedBlock: ElementNode = deepFreezeNode({
    ...fenceState.codeBlock,
    children: [{ text: prevText + appended }],
  });

  fenceState.codeBlock = updatedBlock;
  state.metrics.appendCodeFastPaths += 1;

  return publishPreviewOk(
    state,
    [...state.committedBlocks, updatedBlock],
    lastPreviewSnapshot.diagnostics
  );
};

export const maybeTrackOpenFence = (
  state: StreamState,
  runtime: MarkdownRuntime,
  tail: string,
  tailBlocks: readonly Descendant[]
) => {
  state.fenceState = null;
  if (
    tailBlocks.length !== 1 ||
    !knowsPluginSyntax(runtime) ||
    !hasOnlyKnownLocalRemarkPlugins(runtime) ||
    !isDefaultDecoder(runtime, 'code', 'codeBlock')
  ) {
    return;
  }
  const block = tailBlocks[0];

  if (!isElementNode(block) || block.type !== 'codeBlock') {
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

  for (let i = 0; i < bodyLines.length; i += 1) {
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

  state.fenceState = {
    char: fenceChar,
    codeBlock: deepFreezeNode(block),
    indent,
    length: fenceLen,
    pendingNewline: body.endsWith('\n'),
    processedEnd: state.normalizedSource.length,
  };
};
