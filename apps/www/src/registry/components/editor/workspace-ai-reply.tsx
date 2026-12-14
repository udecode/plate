'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  FilePlus2Icon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  LayersIcon,
  Loader2Icon,
  RotateCcwIcon,
  SquareIcon,
} from 'lucide-react';
import {
  BaseCodeBlockPlugin,
  BaseLinkPlugin,
  ElementApi,
  NodeApi,
  TextApi,
  type Value,
} from 'platejs';
import type { AgentMemoryEntry } from 'platejs/ai/memory';
import { projectDeck } from 'platejs/deck';
import { renderMermaidFlowchartSvg, svgToSafeDataUrl } from 'platejs/explainer';
import { type MarkdownStream, MarkdownPlugin } from 'platejs/markdown';
import { type Editor, createEditor, type useCreateEditor } from 'platejs/react';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/bidi';
import remarkCjkFriendly from 'remark-cjk-friendly/bidi';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { mermaidRenderer } from '@/registry/components/editor/code-block-diagram-mermaid';
import { CodeBlockElementStatic } from '@/registry/components/editor/code-block-static';
import {
  type DeckLayoutPlan,
  compileSlidePlanToPlateBlocks,
} from '@/registry/components/editor/deck';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import { InertRemoteMediaPlugin } from '@/registry/components/editor/inert-remote-media';
import { LinkElementStatic } from '@/registry/components/editor/link-static';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import {
  type PromptInlineCitation,
  linkifyInlineCitations,
  parseInlineCitationHref,
  PromptInlineCitationChip,
} from '@/registry/components/editor/prompt-cite';
import { splitStreamingMarkdownBlocks } from '@/registry/components/editor/prompt-message';
import {
  AppliedEditSummary,
  EditProposalCard,
  MemoryProposalCard,
  ReadToolCard,
  ToolPill,
  ToolProposalCard,
} from '@/registry/components/editor/workspace-ai-controls';
import {
  type AiMessage,
  MAX_SHOWN_CITATIONS,
  MERMAID_FENCE_RE,
  type Outcome,
  type ReplyCitations,
  type WorkspaceAiToolProposal,
  hostnameOf,
  replyDeckPlan,
  toInlineCitations,
} from '@/registry/components/editor/workspace-ai-drawer-model';

export const ReplyCitationsContext = React.createContext<ReplyCitations | null>(
  null
);

const ReplyStreamingContext = React.createContext(false);

const MAX_REPLY_MERMAID_CACHE = 64;
const replyMermaidCache = new Map<string, string>();

const cacheReplyMermaidUrl = (source: string, url: string) => {
  if (replyMermaidCache.size >= MAX_REPLY_MERMAID_CACHE) {
    const oldest = replyMermaidCache.keys().next().value;

    if (oldest !== undefined) replyMermaidCache.delete(oldest);
  }
  replyMermaidCache.set(source, url);
};

const toSafeReplyMermaidUrl = (svg: string): string | null => {
  if (!/<svg[\s>]/i.test(svg)) return null;

  const safe = svgToSafeDataUrl(svg, {
    maxBytes: 512 * 1024,
    maxNodes: 8000,
  });

  return safe.ok ? safe.url : null;
};

function ReplyMermaidDiagram({
  props,
  source,
}: {
  props: EditorElementProps<typeof BaseCodeBlockPlugin>;
  source: string;
}) {
  const cachedUrl = replyMermaidCache.get(source) ?? null;
  const [result, setResult] = React.useState<Readonly<{
    failed: boolean;
    source: string;
    url: string | null;
  }> | null>(null);
  const current = result?.source === source ? result : null;
  const url = cachedUrl ?? current?.url ?? null;
  const failed = !url && current?.failed === true;

  React.useEffect(() => {
    if (cachedUrl) return undefined;

    const controller = new AbortController();

    void Promise.resolve()
      .then(() => mermaidRenderer.render(source, { signal: controller.signal }))
      .then(toSafeReplyMermaidUrl)
      .catch(() => null)
      .then((renderedUrl) => {
        if (renderedUrl) return renderedUrl;

        const fallback = renderMermaidFlowchartSvg(source);

        return fallback.ok ? fallback.url : null;
      })
      .then((resolvedUrl) => {
        if (controller.signal.aborted) return;

        if (resolvedUrl) {
          cacheReplyMermaidUrl(source, resolvedUrl);
          setResult({ failed: false, source, url: resolvedUrl });
        } else {
          setResult({ failed: true, source, url: null });
        }
      });

    return () => controller.abort();
  }, [cachedUrl, source]);

  if (failed) return <CodeBlockElementStatic {...props} />;

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, dir: 'ltr' }}
      className="my-2"
    >
      {url ? (
        <figure
          className="mx-auto flex w-fit max-w-full justify-center rounded-sm bg-white p-3 ring-1 ring-border/60 dark:bg-zinc-100"
          contentEditable={false}
          data-slot="code-block-diagram"
          data-state="ready"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Sanitized SVG travels only as a data: URL in <img>, never inline markup. */}
          <img
            alt="Mermaid diagram"
            className="max-h-96 max-w-full"
            draggable={false}
            src={url}
          />
        </figure>
      ) : (
        <div
          className="rounded-md border border-border/60 bg-muted/30 px-4 py-6 text-center text-xs text-muted-foreground"
          contentEditable={false}
          data-slot="code-block-diagram"
          data-state="loading"
        >
          Drawing…
        </div>
      )}
    </EditorElement>
  );
}

/** Draws Mermaid code blocks as sanitized diagrams once finished streaming. */
export function ReplyCodeBlockStatic(
  props: EditorElementProps<typeof BaseCodeBlockPlugin>
) {
  const streaming = React.useContext(ReplyStreamingContext);
  const language = (props.element.language ?? '').trim().toLowerCase();

  if (streaming || (language !== 'mermaid' && language !== 'mmd')) {
    return <CodeBlockElementStatic {...props} />;
  }

  const source = NodeApi.string(props.element);

  if (!source.trim()) return <CodeBlockElementStatic {...props} />;

  return <ReplyMermaidDiagram props={props} source={source} />;
}

/** Draws `prompt-cite-ref://<n>` links as citation chips, other links as usual. */
export function ReplyLinkStatic(
  props: EditorElementProps<typeof BaseLinkPlugin>
) {
  const replyCitations = React.useContext(ReplyCitationsContext);
  const index = parseInlineCitationHref(String(props.element.url ?? ''));
  const citation = index ? replyCitations?.citations[index - 1] : undefined;

  if (!citation) return <LinkElementStatic {...props} />;

  return (
    <EditorElement {...props} as="span">
      <PromptInlineCitationChip
        citation={citation}
        onJump={replyCitations?.onJump}
      />
    </EditorElement>
  );
}

export const REPLY_LINK_SCHEMES = [
  'http',
  'https',
  'mailto',
  'tel',
  'prompt-cite-ref',
];

/** The static kit for replies, with inline citation chips and Mermaid diagrams. */
export const REPLY_MARKDOWN_PLUGINS = [
  ...BaseEditorKit.map((plugin) => {
    if (plugin.name === BaseLinkPlugin.name) {
      return BaseLinkPlugin.configure({
        component: ReplyLinkStatic,
        initialState: { allowedSchemes: REPLY_LINK_SCHEMES },
      });
    }
    if (plugin.name === BaseCodeBlockPlugin.name) {
      return BaseCodeBlockPlugin.configure({
        component: ReplyCodeBlockStatic,
      });
    }

    return plugin;
  }),
  // Disable single-dollar inline math so currency values ($18, $432) never parse as LaTeX.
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

const WORKSPACE_AI_MARKDOWN_CLASSNAME =
  'text-sm leading-relaxed break-words [&_[data-slot=editor-content]]:p-0 [&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4):first-child]:mt-0 [&_:is(h3,h4)]:text-sm [&_h1]:text-base [&_h2]:text-[0.9375rem] [&_:is(ul,ol)]:my-1 [&_blockquote]:my-1.5 [&_blockquote]:py-0 [&_code]:mx-0 [&_code]:box-decoration-clone [&_code]:px-[0.3em] [&_code]:py-[0.05em] [&_code]:text-[0.85em] [&_p]:my-0 [&_pre]:my-1.5 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-xs';

function WorkspaceAiMarkdownStaticBlock({
  block,
  editor,
}: {
  block: string;
  editor: ReturnType<typeof useCreateEditor>;
}) {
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
      className={WORKSPACE_AI_MARKDOWN_CLASSNAME}
      editor={editor}
      fragment={fragment}
      variant="none"
    />
  ) : (
    <p className="leading-relaxed break-words whitespace-pre-wrap">{block}</p>
  );
}

/**
 * Renders reply Markdown through the static Plate editor. While `streaming`,
 * the parser keeps partial syntax and a dot marks the end of the live text.
 * Completed prefix blocks stay memoized so streaming chunks only re-parse the tail.
 * Bare `[1]` markers within `citations.length` render as citation chips.
 */
export function WorkspaceAiMarkdown({
  citations,
  editor,
  markdown: rawMarkdown,
  onCitationJump,
  streaming = false,
}: {
  citations?: readonly PromptInlineCitation[];
  editor: ReturnType<typeof useCreateEditor>;
  markdown: string;
  onCitationJump?: (citation: PromptInlineCitation) => void;
  streaming?: boolean;
}) {
  const markdown = React.useMemo(
    () =>
      citations && citations.length > 0
        ? linkifyInlineCitations(rawMarkdown, citations)
        : rawMarkdown,
    [citations, rawMarkdown]
  );
  const replyCitations = React.useMemo<ReplyCitations | null>(
    () =>
      citations && citations.length > 0
        ? { citations, onJump: onCitationJump }
        : null,
    [citations, onCitationJump]
  );
  const deferred = React.useDeferredValue(markdown);
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const [stream, setStream] = React.useState<MarkdownStream | null>(() =>
    streaming ? markdownApi.stream({ lossPolicy: 'allow' }) : null
  );

  if (streaming && !stream) {
    setStream(markdownApi.stream({ lossPolicy: 'allow' }));
  }

  React.useEffect(() => () => stream?.reset(), [stream]);

  const source = streaming ? deferred : markdown;
  const blocks = React.useMemo(
    () => splitStreamingMarkdownBlocks(source),
    [source]
  );
  const prefixBlocks = blocks && blocks.length > 1 ? blocks.slice(0, -1) : null;
  const tailSource =
    blocks && blocks.length > 1 ? (blocks.at(-1) ?? '') : source;
  const fragment = React.useMemo<Value | undefined>(() => {
    if (!stream) {
      if (streaming) return undefined;

      const parsed = markdownApi.parseSlice(tailSource, {
        lossPolicy: 'allow',
      });

      return parsed.ok && ElementApi.isElementList(parsed.slice.content)
        ? parsed.slice.content
        : undefined;
    }

    const preview = stream.set(tailSource);

    if (streaming) {
      return preview.ok && ElementApi.isElementList(preview.nodes)
        ? preview.nodes
        : undefined;
    }

    const final = stream.finish();

    return final.ok && ElementApi.isElementList(final.slice.content)
      ? final.slice.content
      : undefined;
  }, [markdownApi, stream, streaming, tailSource]);
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const lastEntry =
    streaming && fragment
      ? NodeApi.last({ children: fragment, type: '' }, [])
      : null;
  const lastNode = lastEntry?.[0] ?? null;
  const lastPathKey =
    lastEntry && TextApi.isText(lastNode) && lastNode.text.length > 0
      ? lastEntry[1].join(',')
      : null;

  // Marks the last live text node so the streaming dot needs no extra DOM.
  React.useLayoutEffect(() => {
    if (!lastPathKey) return undefined;

    const candidate = wrapperRef.current?.querySelector<HTMLElement>(
      `[data-slot="workspace-ai-markdown-tail"] [data-editor-node="text"][data-editor-path="${lastPathKey}"]`
    );
    const target =
      candidate && !candidate.closest('[data-editor-spacer]')
        ? candidate
        : null;

    target?.setAttribute('data-editor-streaming-end', '');

    return () => target?.removeAttribute('data-editor-streaming-end');
  }, [fragment, lastPathKey]);

  const endWithoutText = streaming && lastPathKey === null;

  return (
    <ReplyStreamingContext value={streaming}>
      <ReplyCitationsContext value={replyCitations}>
        <div
          className="min-w-0 text-foreground"
          data-slot="workspace-ai-markdown"
          data-state={streaming ? 'streaming' : 'done'}
          ref={wrapperRef}
        >
          <div className={prefixBlocks ? 'space-y-2' : undefined}>
            {prefixBlocks?.map((block, index) => (
              <WorkspaceAiMarkdownStaticBlock
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Completed prefix blocks stay in append-only order.
                key={index}
                block={block}
                editor={editor}
              />
            ))}
            <div data-slot="workspace-ai-markdown-tail">
              {fragment ? (
                <EditorStatic
                  className={cn(
                    WORKSPACE_AI_MARKDOWN_CLASSNAME,
                    streaming &&
                      '[&_[data-editor-streaming-end]]:after:ms-1 [&_[data-editor-streaming-end]]:after:inline-block [&_[data-editor-streaming-end]]:after:size-1.5 [&_[data-editor-streaming-end]]:after:animate-pulse [&_[data-editor-streaming-end]]:after:rounded-full [&_[data-editor-streaming-end]]:after:bg-foreground/60 [&_[data-editor-streaming-end]]:after:align-middle [&_[data-editor-streaming-end]]:after:content-[""]'
                  )}
                  editor={editor}
                  fragment={fragment}
                  variant="none"
                />
              ) : (
                <p className="leading-relaxed break-words whitespace-pre-wrap">
                  {tailSource}
                </p>
              )}
            </div>
          </div>
          {/* Stays mounted so the preview's `:last-child` styles never shift. */}
          <span
            className={cn(
              'size-1.5 animate-pulse rounded-full bg-foreground/60 align-middle',
              endWithoutText ? 'inline-block' : 'hidden'
            )}
            data-editor-streaming-end={endWithoutText ? '' : undefined}
          />
        </div>
      </ReplyCitationsContext>
    </ReplyStreamingContext>
  );
}

export function CitationList({
  citations,
  onJump,
}: {
  citations: readonly PromptInlineCitation[];
  onJump?: (citation: PromptInlineCitation) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const shown = expanded ? citations : citations.slice(0, MAX_SHOWN_CITATIONS);
  const hidden = citations.length - shown.length;

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      data-slot="workspace-ai-citations"
    >
      {shown.map((citation) => {
        const web = citation.kind === 'web';
        const host = web && citation.url ? hostnameOf(citation.url) : null;

        return (
          <button
            className="flex w-full min-w-0 flex-col gap-0.5 rounded-lg border border-border/80 bg-muted/30 px-2.5 py-1.5 text-start hover:bg-muted/60"
            data-kind={web ? 'web' : 'page'}
            data-workspace-ai-citation={
              web ? citation.url : (citation.pageId ?? '')
            }
            data-workspace-ai-citation-index={citation.index}
            key={citation.index}
            onClick={() => onJump?.(citation)}
            type="button"
          >
            <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-foreground">
              <span
                aria-hidden
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-sm bg-muted px-1 text-xs leading-none font-medium text-muted-foreground tabular-nums"
              >
                {citation.index}
              </span>
              {web ? (
                <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">
                {citation.title}
              </span>
              {host && (
                <span
                  className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1 text-xs text-muted-foreground"
                  data-workspace-ai-citation-host=""
                >
                  {host}
                </span>
              )}
            </span>
            {citation.snippet && (
              <span
                className="line-clamp-2 text-xs text-muted-foreground"
                data-workspace-ai-citation-snippet=""
              >
                {citation.snippet}
              </span>
            )}
          </button>
        );
      })}
      {(hidden > 0 || expanded) && citations.length > MAX_SHOWN_CITATIONS && (
        <button
          aria-expanded={expanded}
          className="w-fit rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          data-workspace-ai-citations-toggle=""
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          {expanded ? 'Show fewer' : `+${hidden} more`}
        </button>
      )}
    </div>
  );
}

export const DeckPresenter = React.lazy(() =>
  import('@/registry/components/editor/deck-presenter').then((module) => ({
    default: module.DeckPresenter,
  }))
);

export function DeckPreviewCard({
  citations,
  creatingPage,
  markdownEditor,
  onCitationJump,
  onCreatePage,
  onInsert,
  plan,
}: {
  citations?: readonly PromptInlineCitation[];
  creatingPage: boolean;
  markdownEditor: ReturnType<typeof useCreateEditor>;
  onCitationJump?: (citation: PromptInlineCitation) => void;
  onCreatePage?: () => void;
  onInsert?: (blocks: Value) => boolean;
  plan: DeckLayoutPlan;
}) {
  const [slideIndex, setSlideIndex] = React.useState(0);
  const [insertFailed, setInsertFailed] = React.useState(false);
  const [presenting, setPresenting] = React.useState<Editor | null>(null);
  const replyCitations = React.useMemo<ReplyCitations | null>(
    () =>
      citations && citations.length > 0
        ? { citations, onJump: onCitationJump }
        : null,
    [citations, onCitationJump]
  );
  const previewBlocks = React.useMemo(
    () =>
      compileSlidePlanToPlateBlocks(plan, {
        allowLiveBlock: false,
        transformInline:
          citations && citations.length > 0
            ? (text) => linkifyInlineCitations(text, citations)
            : undefined,
      }) as Value,
    [citations, plan]
  );
  const projected = React.useMemo(
    () => projectDeck({ children: previewBlocks }),
    [previewBlocks]
  );
  const count = projected.slides.length;
  const index = Math.min(slideIndex, Math.max(0, count - 1));
  const activeSlide = projected.slides[index];
  const insertBlocks = () =>
    compileSlidePlanToPlateBlocks(plan, { allowLiveBlock: false }) as Value;

  if (!activeSlide) return null;

  return (
    <section
      aria-label={`Slide deck: ${plan.title}`}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/80 bg-muted/30 p-2"
      data-workspace-ai-deck-preview={count}
    >
      <ReplyCitationsContext value={replyCitations}>
        <div
          className="flex aspect-video w-full min-w-0 flex-col overflow-y-auto rounded-lg border border-border/80 bg-background px-4 py-3 text-start shadow-xs"
          data-slot="workspace-ai-deck-stage"
        >
          <EditorStatic
            className={cn(
              'text-xs leading-snug text-foreground/90 break-words [&_[data-slot=editor-content]]:p-0',
              '[&_:is(h1,h2)]:mt-0 [&_:is(h1,h2)]:mb-1.5 [&_:is(h1,h2)]:text-sm [&_:is(h1,h2)]:leading-snug [&_:is(h1,h2)]:font-semibold [&_:is(h1,h2)]:text-foreground',
              '[&_h3]:mt-1 [&_h3]:mb-0.5 [&_h3]:text-xs [&_h3]:font-semibold',
              '[&_p]:my-0.5 [&_p]:text-xs [&_p]:leading-snug',
              '[&_strong]:font-semibold [&_strong]:text-foreground',
              '[&_table]:my-1.5 [&_table]:w-full [&_table]:text-[11px] [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1',
              '[&_pre]:my-1 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:p-2 [&_pre]:text-[11px]',
              '[&_[data-slot=code-block-diagram]]:my-1 [&_[data-slot=code-block-diagram]]:p-2 [&_[data-slot=code-block-diagram]_img]:max-h-28',
              '[&_[data-editor-node=element][role=listitem]]:my-0.5'
            )}
            editor={markdownEditor}
            fragment={activeSlide.document.children as Value}
            variant="none"
          />
        </div>
      </ReplyCitationsContext>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Button
          aria-label="Previous slide"
          className="extend-touch-target size-7 text-muted-foreground"
          data-workspace-ai-deck-prev=""
          disabled={index === 0}
          onClick={() => setSlideIndex(index - 1)}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronLeftIcon />
        </Button>
        <span
          className="min-w-10 text-center text-xs text-muted-foreground tabular-nums"
          data-workspace-ai-deck-position=""
        >
          {index + 1} / {count}
        </span>
        <Button
          aria-label="Next slide"
          className="extend-touch-target size-7 text-muted-foreground"
          data-workspace-ai-deck-next=""
          disabled={index >= count - 1}
          onClick={() => setSlideIndex(index + 1)}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronRightIcon />
        </Button>
        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
          <Button
            data-workspace-ai-deck-present=""
            onClick={() =>
              setPresenting(
                createEditor({
                  initialValue: { children: previewBlocks },
                  plugins: REPLY_MARKDOWN_PLUGINS,
                })
              )
            }
            size="xs"
            variant="secondary"
          >
            <LayersIcon />
            Present
          </Button>
          {onInsert && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-deck-insert=""
              onClick={() => setInsertFailed(!onInsert(insertBlocks()))}
              size="xs"
              variant="ghost"
            >
              <ArrowDownToLineIcon />
              Insert slides
            </Button>
          )}
          {onCreatePage && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-deck-create=""
              disabled={creatingPage}
              onClick={onCreatePage}
              size="xs"
              variant="ghost"
            >
              <FilePlus2Icon />
              Create deck page
            </Button>
          )}
        </div>
      </div>
      {insertFailed && (
        <p className="px-1 text-xs text-destructive" role="alert">
          This page can't hold these slides. Create a deck page instead.
        </p>
      )}
      {presenting && (
        <ReplyCitationsContext value={replyCitations}>
          <React.Suspense fallback={null}>
            <DeckPresenter
              editable={false}
              editor={presenting}
              mode="static"
              onOpenChange={(next) => {
                if (!next) setPresenting(null);
              }}
              open
              presentation={REPLY_MARKDOWN_PLUGINS}
            />
          </React.Suspense>
        </ReplyCitationsContext>
      )}
    </section>
  );
}

/** The first Markdown heading, or else the prompt, as a short page title. */

export function UserPromptEditor({
  defaultValue,
  onCancel,
  onSubmit,
}: {
  defaultValue: string;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [value, setValue] = React.useState(defaultValue);
  const submit = () => {
    if (value.trim()) onSubmit(value);
  };

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1.5"
      data-workspace-ai-edit-prompt-form=""
    >
      <Textarea
        aria-label="Edit prompt"
        autoFocus
        className="max-h-60 min-h-16 resize-none text-base md:text-sm"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        value={value}
      />
      <div className="flex justify-end gap-1.5">
        <Button onClick={onCancel} size="xs" variant="ghost">
          Cancel
        </Button>
        <Button
          data-workspace-ai-edit-prompt-submit=""
          disabled={!value.trim()}
          onClick={submit}
          size="xs"
        >
          Save & run
        </Button>
      </div>
    </div>
  );
}

export function AssistantMessage({
  activePageId,
  agentId,
  busy,
  copy,
  creatingPage,
  editor,
  isLatestAppliedForPage,
  markdownEditor,
  memories,
  message,
  onCitationJump,
  onCopy,
  onCreatePage,
  onInsert,
  onInsertBlocks,
  onManageMemory,
  onMemoryAction,
  onOpenPage,
  onResolve,
  onResolveTool,
  onRetry,
  toolDenied,
}: {
  activePageId: string;
  agentId: string;
  busy: boolean;
  copy: Readonly<{ id: string; ok: boolean }> | null;
  creatingPage: boolean;
  editor: Editor | null;
  isLatestAppliedForPage: boolean;
  markdownEditor: ReturnType<typeof useCreateEditor>;
  memories: readonly AgentMemoryEntry[];
  message: AiMessage;
  onCitationJump: (citation: PromptInlineCitation) => void;
  onCopy: () => void;
  /** Creates a page from the reply, titled `title` when given. */
  onCreatePage?: (title?: string) => void;
  onInsert?: () => void;
  /** Inserts blocks, such as a reply's slides or diagram, into the page. */
  onInsertBlocks?: (blocks: Value) => boolean;
  onManageMemory: () => void;
  onMemoryAction: (memoryId: string, type: 'confirm' | 'reject') => void;
  onOpenPage?: (pageId: string) => void;
  onResolve: (
    pending: Extract<Outcome, { kind: 'pending' }>,
    approve: boolean
  ) => void;
  onResolveTool?: (
    proposal: WorkspaceAiToolProposal,
    decision: 'approve' | 'skip'
  ) => void;
  onRetry?: () => void;
  toolDenied: (toolName: string) => boolean;
}) {
  const { outcome } = message;
  const copyState = copy?.id === message.id ? copy : null;
  const streaming = message.status === 'streaming';
  const stopped = message.status === 'stopped';
  const readTool = message.tools.find((tool) => tool.name === 'editor_read');
  const otherTools = message.tools.filter(
    (tool) =>
      tool.name !== 'editor_read' &&
      !(tool.name === 'editor_edit' && outcome.kind !== 'answer')
  );
  const inlineCitations = React.useMemo(
    () => toInlineCitations(message.citations),
    [message.citations]
  );
  const deckPlan = React.useMemo(
    () => (streaming ? null : replyDeckPlan(message.text, message.mode)),
    [message.mode, message.text, streaming]
  );
  const mermaidFence = streaming
    ? undefined
    : MERMAID_FENCE_RE.exec(message.text)?.[0];
  const [diagramFailed, setDiagramFailed] = React.useState(false);

  return (
    <div
      className="flex min-w-0 flex-col gap-2 text-sm"
      data-state={message.status}
      data-workspace-ai-message="ai"
      data-workspace-ai-outcome={outcome.kind}
    >
      {readTool ? (
        <ReadToolCard stopped={stopped} tool={readTool} trace={message.trace} />
      ) : (
        message.context && (
          <span
            className="text-xs text-muted-foreground"
            data-slot="workspace-ai-trace"
          >
            {message.context}
          </span>
        )
      )}
      {otherTools.map((tool) => (
        <ToolPill key={tool.id} stopped={stopped} tool={tool} />
      ))}
      {message.text ? (
        <div
          className="min-w-0"
          data-cite-source={message.id}
          data-cite-source-kind="assistant"
        >
          <WorkspaceAiMarkdown
            citations={inlineCitations}
            editor={markdownEditor}
            markdown={message.text}
            onCitationJump={onCitationJump}
            streaming={streaming}
          />
        </div>
      ) : (
        streaming && (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            data-slot="workspace-ai-thinking"
          >
            <PlateAiIcon className="size-4" state="thinking" />
            Thinking…
          </div>
        )
      )}
      {stopped && (
        <span
          className="inline-flex w-fit items-center gap-1.5 text-xs text-muted-foreground"
          data-workspace-ai-stopped=""
        >
          <SquareIcon className="size-2.5 fill-current" />
          Stopped
        </span>
      )}
      {inlineCitations.length > 0 && (
        <CitationList citations={inlineCitations} onJump={onCitationJump} />
      )}
      {deckPlan && (
        <DeckPreviewCard
          citations={inlineCitations}
          creatingPage={creatingPage}
          markdownEditor={markdownEditor}
          onCitationJump={onCitationJump}
          onCreatePage={
            onCreatePage ? () => onCreatePage(deckPlan.title) : undefined
          }
          onInsert={onInsertBlocks}
          plan={deckPlan}
        />
      )}
      {mermaidFence && onInsertBlocks && (
        <div
          className="flex min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground"
          data-workspace-ai-diagram=""
        >
          <GitBranchIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Mermaid diagram</span>
          <Button
            data-workspace-ai-insert-diagram=""
            onClick={() => {
              const parsed = markdownEditor
                .plugin(MarkdownPlugin)
                .api.parseSlice(mermaidFence, { lossPolicy: 'allow' });

              if (parsed.ok && ElementApi.isElementList(parsed.slice.content)) {
                setDiagramFailed(!onInsertBlocks(parsed.slice.content));
              }
            }}
            size="xs"
            variant="secondary"
          >
            <ArrowDownToLineIcon />
            Insert diagram
          </Button>
        </div>
      )}
      {diagramFailed && (
        <p className="text-xs text-destructive" role="alert">
          This page can't hold a diagram block.
        </p>
      )}
      {message.pendingTools?.map((proposal) => (
        <ToolProposalCard
          denied={toolDenied(proposal.toolName)}
          key={proposal.id}
          onOpenPage={onOpenPage}
          onResolve={
            onResolveTool
              ? (decision) => onResolveTool(proposal, decision)
              : undefined
          }
          proposal={proposal}
          state={message.toolResults?.[proposal.id]}
        />
      ))}
      {message.proposedMemories?.map((entry) => (
        <MemoryProposalCard
          entry={entry}
          key={entry.id}
          live={memories.find((memory) => memory.id === entry.id)}
          onAction={(type) => onMemoryAction(entry.id, type)}
          onManage={onManageMemory}
        />
      ))}
      {outcome.kind === 'applied' && (
        <AppliedEditSummary
          activePageId={activePageId}
          agentId={agentId}
          blocks={message.blocks}
          editor={editor}
          isLatestForPage={isLatestAppliedForPage}
          outcome={outcome}
        />
      )}
      {outcome.kind === 'blocked' && (
        <span className="text-xs text-muted-foreground">{outcome.reason}</span>
      )}
      {outcome.kind === 'pending' && (
        <EditProposalCard
          activePageId={activePageId}
          blocks={message.blocks}
          editorReady={editor !== null}
          onOpenPage={onOpenPage}
          onResolve={(approve) => onResolve(outcome, approve)}
          pending={outcome}
        />
      )}
      {!streaming && (message.text || onRetry) && (
        <div className="-ms-1.5 flex min-w-0 flex-wrap items-center gap-0.5 text-muted-foreground">
          {message.text && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-copy=""
              onClick={onCopy}
              size="xs"
              variant="ghost"
            >
              {copyState?.ok ? <CheckIcon /> : <CopyIcon />}
              {copyState ? (copyState.ok ? 'Copied' : 'Copy failed') : 'Copy'}
            </Button>
          )}
          {message.text && onInsert && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-insert=""
              onClick={onInsert}
              size="xs"
              variant="ghost"
            >
              <ArrowDownToLineIcon />
              Insert into page
            </Button>
          )}
          {message.text &&
            (message.createdPage
              ? onOpenPage && (
                  <Button
                    className="text-muted-foreground"
                    data-workspace-ai-open-created-page={
                      message.createdPage.pageId
                    }
                    onClick={() =>
                      message.createdPage &&
                      onOpenPage(message.createdPage.pageId)
                    }
                    size="xs"
                    title={message.createdPage.title}
                    variant="ghost"
                  >
                    <ArrowUpRightIcon />
                    Open page
                  </Button>
                )
              : onCreatePage && (
                  <Button
                    className="text-muted-foreground"
                    data-workspace-ai-create-page=""
                    disabled={creatingPage}
                    onClick={() => onCreatePage()}
                    size="xs"
                    variant="ghost"
                  >
                    {creatingPage ? (
                      <Loader2Icon className="animate-spin" />
                    ) : (
                      <FilePlus2Icon />
                    )}
                    {creatingPage ? 'Creating…' : 'Create page'}
                  </Button>
                ))}
          {onRetry && (
            <Button
              className="text-muted-foreground"
              data-workspace-ai-retry=""
              disabled={busy}
              onClick={onRetry}
              size="xs"
              variant="ghost"
            >
              <RotateCcwIcon />
              Retry
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Unified Search-or-Ask modal. Opens on `mod+shift+k` by default so the
 * editor's `mod+k` link shortcut keeps working.
 */
