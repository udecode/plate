'use client';

import { cn } from 'cn';
import {
  type Editor,
  ElementApi,
  NodeApi,
  type PluginReference,
  TextApi,
  type Value,
} from 'platejs';
import { MarkdownPlugin } from 'platejs/markdown';
import * as React from 'react';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/bidi';
import remarkCjkFriendly from 'remark-cjk-friendly/bidi';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import { EditorStatic } from './editor-static';
import { InertRemoteMediaPlugin } from './inert-remote-media';
import { BaseEditorKit } from './plugins-static';
import { splitStreamingMarkdownBlocks } from './prompt-message';

/**
 * Builds static Markdown rendering plugins with single-dollar inline math
 * disabled (so currency values like `$18` and `$432` stay plain text) and
 * `InertRemoteMediaPlugin` installed (so untrusted reply URLs never fetch).
 */
export function createStreamingMarkdownPlugins(
  basePlugins: readonly PluginReference[] = BaseEditorKit
): readonly PluginReference[] {
  return [
    ...basePlugins,
    MarkdownPlugin.configure({
      initialState: {
        remarkPlugins: [
          [remarkMath, { singleDollarTextMath: false }],
          remarkGfm,
          remarkCjkFriendly,
          remarkCjkFriendlyGfmStrikethrough,
        ],
      },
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
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const fragment = React.useMemo<Value | undefined>(() => {
    const parsed = markdownApi.parseSlice(block, { lossPolicy: 'allow' });

    return parsed.ok && ElementApi.isElementList(parsed.slice.content)
      ? parsed.slice.content
      : undefined;
  }, [block, markdownApi]);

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
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const stream = React.useMemo(
    () => (streaming ? markdownApi.stream({ lossPolicy: 'allow' }) : null),
    [markdownApi, streaming]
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

  const fragment = React.useMemo<Value | undefined>(() => {
    if (stream) {
      const preview = stream.set(tailSource);

      return preview.ok && ElementApi.isElementList(preview.nodes)
        ? preview.nodes
        : undefined;
    }

    const parsed = markdownApi.parseSlice(tailSource, { lossPolicy: 'allow' });

    return parsed.ok && ElementApi.isElementList(parsed.slice.content)
      ? parsed.slice.content
      : undefined;
  }, [markdownApi, stream, tailSource]);

  const resolvedTailSlot = tailSlot ?? `${dataSlot}-tail`;
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const showDot = streaming && streamingDot !== 'none';
  const lastEntry =
    showDot && fragment
      ? NodeApi.last({ children: fragment, type: '' }, [])
      : null;
  const lastNode = lastEntry?.[0] ?? null;
  const lastPathKey =
    lastEntry && TextApi.isText(lastNode) && lastNode.text.length > 0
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
