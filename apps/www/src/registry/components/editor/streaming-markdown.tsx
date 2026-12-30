'use client';

import { cn } from 'cn';
import {
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Plugin,
} from 'platejs';
import {
  MarkdownPlugin,
  parseMarkdown,
  markdownStream,
} from 'platejs/markdown';
import * as React from 'react';

import { EditorStatic } from './editor-shell';
import { InertRemoteMediaPlugin } from './inert-remote-media';
import { BaseEditorKit } from './plugins-static';

const isElementList = (value: unknown): value is readonly ElementNode[] =>
  Array.isArray(value) && value.every(isElementNode);

const findLastNode = (
  nodes: readonly NodeJSON[],
  prefix: readonly number[] = []
): readonly [NodeJSON, readonly number[]] | null => {
  if (nodes.length === 0) return null;
  const idx = nodes.length - 1;
  const last = nodes[idx];
  const path = [...prefix, idx];
  if (isElementNode(last) && last.children.length > 0) {
    return findLastNode(last.children, path) ?? [last, path];
  }
  return [last, path];
};

const STREAM_DOC_WIDE_SYNTAX_RE = /^ {0,3}(?:<[A-Za-z!?/]|:::|\$\$|\\\[)|\[\^/m;
const STREAM_REFERENCE_DEF_RE =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m;
const STREAM_FENCE_RE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
const STREAM_BLANK_LINE_RE = /^[ \t]*$/;
const STREAM_CONTINUATION_RE = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
const STREAM_ATX_HEADING_RE =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const STREAM_SETEXT_UNDERLINE_RE =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?:=+|-+)[ \t]*$/;
const STREAM_SIMPLE_HEADING_INLINE_RE = /`[\w.-]+`|\*\*[a-zA-Z0-9.-]+\*\*/g;
const STREAM_COMPLEX_HEADING_SYNTAX_RE = /[`*_~[\]<&\\!$]|:(?!\s|$)/;
const STREAM_UNCLOSED_HTML_RE =
  /<(?!\/)(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|tfoot|textarea|th|thead|title|tr|track|ul)(?=[\s/>]|$)/i;

const isAsciiPunctuation = (code: number) =>
  (code >= 0x21 && code <= 0x2f) ||
  (code >= 0x3a && code <= 0x40) ||
  (code >= 0x5b && code <= 0x60) ||
  (code >= 0x7b && code <= 0x7e);

function stripInlineCodeSpans(text: string): string {
  let out = '';
  let index = 0;

  while (index < text.length) {
    const ch = text[index];

    if (
      ch === '\\' &&
      index + 1 < text.length &&
      isAsciiPunctuation(text.charCodeAt(index + 1))
    ) {
      out += text.slice(index, index + 2);
      index += 2;
      continue;
    }

    if (ch === '`') {
      let runEnd = index + 1;
      while (runEnd < text.length && text[runEnd] === '`') runEnd += 1;
      const ticks = runEnd - index;
      let scan = runEnd;
      let closedAt = -1;

      while (scan < text.length) {
        if (text[scan] === '`') {
          let closeEnd = scan + 1;
          while (closeEnd < text.length && text[closeEnd] === '`') {
            closeEnd += 1;
          }
          if (closeEnd - scan === ticks) {
            closedAt = closeEnd;
            break;
          }
          scan = closeEnd;
          continue;
        }
        scan += 1;
      }

      if (closedAt !== -1) {
        out += ' ';
        index = closedAt;
        continue;
      }

      out += text.slice(index, runEnd);
      index = runEnd;
      continue;
    }

    out += ch;
    index += 1;
  }

  return out;
}

function githubHeadingSlug(headingText: string): string {
  return headingText
    .replaceAll('`', '')
    .replaceAll('**', '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/**
 * Splits streamed Markdown at blank lines that cleanly close every open block
 * so completed prefix blocks can stay memoized while new tokens stream into
 * the final block.
 */
export function splitStreamingMarkdownBlocks(text: string): string[] | null {
  if (
    text.startsWith('\uFEFF') ||
    text.includes('\r') ||
    STREAM_DOC_WIDE_SYNTAX_RE.test(text) ||
    STREAM_REFERENCE_DEF_RE.test(text)
  ) {
    return null;
  }

  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlankLine = false;
  let afterContentLine = false;
  let paragraphStart = 0;
  let paragraphHasHtml = false;
  const headingKeys = new Set<string>();
  const mayHaveHtml = text.includes('<');

  const needsWholeHeading = (headingText: string | undefined): boolean => {
    if (headingText === undefined) return false;
    const remainingSyntax = headingText.replace(
      STREAM_SIMPLE_HEADING_INLINE_RE,
      'x'
    );
    if (mayHaveHtml && remainingSyntax !== headingText) return true;
    if (STREAM_COMPLEX_HEADING_SYNTAX_RE.test(remainingSyntax)) return true;
    const key = githubHeadingSlug(headingText);
    if (!key) return false;
    if (headingKeys.has(key)) return true;
    headingKeys.add(key);

    return false;
  };

  const headingNeedsWholeDocument = (
    line: string,
    mayUnderline = true
  ): boolean =>
    (mayUnderline && STREAM_SETEXT_UNDERLINE_RE.test(line)) ||
    needsWholeHeading(STREAM_ATX_HEADING_RE.exec(line)?.[1]);

  for (const line of text.split('\n')) {
    const opener = STREAM_FENCE_RE.exec(line)?.[1];
    const mayUnderline = afterContentLine;
    afterContentLine = false;

    if (fence !== null) {
      if (/\S/.test(line.slice(0, fenceIndent))) {
        for (const restLine of text.slice(lineStart).split('\n')) {
          if (headingNeedsWholeDocument(restLine)) return null;
        }
        break;
      }
      if (
        opener &&
        opener.startsWith(fence[0]) &&
        opener.length >= fence.length &&
        STREAM_BLANK_LINE_RE.test(
          line.slice(line.indexOf(opener) + opener.length)
        )
      ) {
        fence = null;
      }
    } else if (STREAM_BLANK_LINE_RE.test(line)) {
      afterBlankLine = true;
    } else {
      if (headingNeedsWholeDocument(line, mayUnderline)) return null;
      if (STREAM_UNCLOSED_HTML_RE.test(line)) {
        if (STREAM_UNCLOSED_HTML_RE.test(stripInlineCodeSpans(line))) {
          return null;
        }
        paragraphHasHtml = true;
      }
      afterContentLine = opener === undefined;
      if (
        afterBlankLine &&
        lineStart > blockStart &&
        !STREAM_CONTINUATION_RE.test(line) &&
        !line.startsWith('\uFEFF')
      ) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlankLine = false;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }

    if (!afterContentLine) {
      if (
        paragraphHasHtml &&
        STREAM_UNCLOSED_HTML_RE.test(
          stripInlineCodeSpans(text.slice(paragraphStart, lineStart))
        )
      ) {
        return null;
      }
      paragraphHasHtml = false;
      paragraphStart = lineStart + line.length + 1;
    }

    lineStart += line.length + 1;
  }

  if (
    paragraphHasHtml &&
    STREAM_UNCLOSED_HTML_RE.test(
      stripInlineCodeSpans(text.slice(paragraphStart))
    )
  ) {
    return null;
  }

  blocks.push(text.slice(blockStart));

  return blocks;
}

/**
 * Builds static Markdown rendering plugins with single-dollar inline math
 * disabled (so currency values like `$18` and `$432` stay plain text) and
 * `InertRemoteMediaPlugin` installed (so untrusted reply URLs never fetch).
 */
export function createStreamingMarkdownPlugins(
  basePlugins: readonly Plugin[] = BaseEditorKit
): readonly Plugin[] {
  return [
    ...basePlugins,
    MarkdownPlugin.configure({
      syntax: { cjk: true, gfm: true, math: { singleDollarTextMath: false } },
    }),
    InertRemoteMediaPlugin,
  ];
}

export const STREAMING_MARKDOWN_PLUGINS = createStreamingMarkdownPlugins();

export type StreamingMarkdownDotVariant = 'muted' | 'none' | 'primary';

export type StreamingMarkdownProps = Readonly<{
  citeKind?: string;
  citeSource?: string;
  className?: string;
  contentClassName?: string;
  dataSlot?: string;
  dataState?: string;
  editor: Editor;
  editorClassName?: string;
  fallbackClassName?: string;
  markdown: string;
  streaming?: boolean;
  streamingDot?: StreamingMarkdownDotVariant;
  tailSlot?: string;
}>;

const STREAMING_DOT_EDITOR_CLASS: Record<
  Exclude<StreamingMarkdownDotVariant, 'none'>,
  string
> = {
  muted:
    '[&_[data-editor-streaming-end]]:after:ms-1 [&_[data-editor-streaming-end]]:after:inline-block [&_[data-editor-streaming-end]]:after:size-1.5 [&_[data-editor-streaming-end]]:after:animate-pulse [&_[data-editor-streaming-end]]:after:rounded-full [&_[data-editor-streaming-end]]:after:bg-foreground/60 [&_[data-editor-streaming-end]]:after:align-middle [&_[data-editor-streaming-end]]:after:content-[""]',
  primary:
    '[&_[data-editor-streaming-end]]:after:ms-1 [&_[data-editor-streaming-end]]:after:inline-block [&_[data-editor-streaming-end]]:after:size-2 [&_[data-editor-streaming-end]]:after:animate-pulse [&_[data-editor-streaming-end]]:after:rounded-full [&_[data-editor-streaming-end]]:after:bg-primary [&_[data-editor-streaming-end]]:after:align-middle [&_[data-editor-streaming-end]]:after:content-[""]',
};

const STREAMING_DOT_FALLBACK_CLASS: Record<
  Exclude<StreamingMarkdownDotVariant, 'none'>,
  string
> = {
  muted: 'size-1.5 animate-pulse rounded-full bg-foreground/60 align-middle',
  primary: 'size-2 animate-pulse rounded-full bg-primary align-middle',
};

function StreamingMarkdownStaticBlock({
  block,
  editor,
  editorClassName,
  fallbackClassName,
}: Readonly<{
  block: string;
  editor: Editor;
  editorClassName?: string;
  fallbackClassName: string;
}>) {
  const fragment = React.useMemo<readonly NodeJSON[] | undefined>(() => {
    const parsed = parseMarkdown(block, editor, {
      lossPolicy: 'allow',
      mode: 'slice',
    });

    return parsed.ok && isElementList(parsed.slice.content)
      ? parsed.slice.content
      : undefined;
  }, [block, editor]);

  return fragment ? (
    <EditorStatic
      className={editorClassName}
      editor={editor}
      fragment={fragment}
      variant="none"
    />
  ) : (
    <p className={fallbackClassName}>{block}</p>
  );
}

/**
 * Shared streaming Markdown renderer: completed prefix blocks stay memoized
 * while only the trailing block streams incrementally through `markdown.stream()`,
 * with optional live `data-editor-streaming-end` pulse dot anchoring.
 */
export function StreamingMarkdown({
  citeKind,
  citeSource,
  className,
  contentClassName,
  dataSlot = 'streaming-markdown',
  dataState,
  editor,
  editorClassName = 'text-sm [&_[data-slot=editor-content]]:p-0',
  fallbackClassName = 'whitespace-pre-wrap',
  markdown,
  streaming = false,
  streamingDot = 'none',
  tailSlot,
}: StreamingMarkdownProps) {
  const deferred = React.useDeferredValue(markdown);
  const stream = React.useMemo(
    () => (streaming ? markdownStream(editor, { lossPolicy: 'allow' }) : null),
    [editor, streaming]
  );

  React.useEffect(() => () => stream?.reset(), [stream]);

  const source = streaming ? deferred : markdown;
  const blocks = React.useMemo(
    () => splitStreamingMarkdownBlocks(source),
    [source]
  );
  const keyedPrefixBlocks = React.useMemo(() => {
    if (!blocks || blocks.length <= 1) return null;

    let offset = 0;

    return blocks.slice(0, -1).map((block) => {
      const key = `${offset}:${block.length}`;

      offset += block.length;

      return { block, key };
    });
  }, [blocks]);
  const tailSource =
    blocks && blocks.length > 1 ? (blocks.at(-1) ?? '') : source;

  const fragment = React.useMemo<readonly NodeJSON[] | undefined>(() => {
    if (stream) {
      const preview = stream.set(tailSource);

      return preview.ok && isElementList(preview.nodes)
        ? preview.nodes
        : undefined;
    }

    const parsed = parseMarkdown(tailSource, editor, {
      lossPolicy: 'allow',
      mode: 'slice',
    });

    return parsed.ok && isElementList(parsed.slice.content)
      ? parsed.slice.content
      : undefined;
  }, [editor, stream, tailSource]);

  const resolvedTailSlot = tailSlot ?? `${dataSlot}-tail`;
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const showDot = streaming && streamingDot !== 'none';
  const lastEntry = showDot && fragment ? findLastNode(fragment) : null;
  const lastNode = lastEntry?.[0] ?? null;
  const lastPathKey =
    lastEntry && isTextNode(lastNode) && lastNode.text.length > 0
      ? lastEntry[1].join(',')
      : null;

  React.useLayoutEffect(() => {
    if (!showDot || !lastPathKey) return undefined;

    const candidate = wrapperRef.current?.querySelector<HTMLElement>(
      `[data-slot="${resolvedTailSlot}"] [data-editor-node="text"][data-editor-path="${lastPathKey}"]`
    );
    const target =
      candidate && !candidate.closest('[data-editor-spacer]')
        ? candidate
        : null;

    target?.setAttribute('data-editor-streaming-end', '');

    return () => target?.removeAttribute('data-editor-streaming-end');
  }, [fragment, lastPathKey, resolvedTailSlot, showDot]);

  const endWithoutText = showDot && lastPathKey === null;

  const tailContent = (
    <div data-slot={resolvedTailSlot}>
      {fragment ? (
        <EditorStatic
          className={cn(
            editorClassName,
            showDot && STREAMING_DOT_EDITOR_CLASS[streamingDot]
          )}
          editor={editor}
          fragment={fragment}
          variant="none"
        />
      ) : (
        <p className={fallbackClassName}>{tailSource}</p>
      )}
    </div>
  );

  const innerContent = (
    <>
      {keyedPrefixBlocks?.map(({ block, key }) => (
        <StreamingMarkdownStaticBlock
          key={key}
          block={block}
          editor={editor}
          editorClassName={editorClassName}
          fallbackClassName={fallbackClassName}
        />
      ))}
      {tailContent}
    </>
  );

  return (
    <div
      ref={wrapperRef}
      className={className}
      data-cite-kind={citeKind}
      data-cite-source={citeSource}
      data-slot={dataSlot}
      data-state={dataState}
    >
      {contentClassName ? (
        <div className={keyedPrefixBlocks ? contentClassName : undefined}>
          {innerContent}
        </div>
      ) : (
        innerContent
      )}
      {streamingDot !== 'none' ? (
        <span
          className={cn(
            STREAMING_DOT_FALLBACK_CLASS[streamingDot],
            endWithoutText ? 'inline-block' : 'hidden'
          )}
          data-editor-streaming-end={endWithoutText ? '' : undefined}
        />
      ) : null}
    </div>
  );
}
