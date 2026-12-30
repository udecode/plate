'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FilePlus2Icon,
  LayersIcon,
} from 'lucide-react';
import {
  CodeBlockPlugin,
  isElementNode,
  LinkPlugin,
  type NodeJSON,
} from 'platejs';
import { projectDeck } from 'platejs/labs/deck';
import {
  renderMermaidFlowchartSvg,
  svgToSafeDataUrl,
} from 'platejs/labs/explainer';
import { type Editor, createEditor } from 'platejs/react';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  linkifyInlineCitations,
  parseInlineCitationHref,
  type PromptInlineCitation,
  PromptInlineCitationChip,
} from '@/registry/components/editor/chat-inline-citations';
import { mermaidRenderer } from '@/registry/components/editor/code-block-diagram-mermaid';
import { CodeBlockElementStatic } from '@/registry/components/editor/code-block-shell';
import {
  type DeckLayoutPlan,
  compileSlidePlanToPlateBlocks,
} from '@/registry/components/editor/deck';
import { EditorStatic } from '@/registry/components/editor/editor-shell';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import {
  createStreamingMarkdownPlugins,
  StreamingMarkdown,
} from '@/registry/components/editor/streaming-markdown';
import type { WorkspaceEntityLabel } from '@/registry/components/editor/workspace-ai-drawer-model';
import type { ReplyCitations } from '@/registry/components/editor/workspace-ai-formatting';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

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
  props: EditorElementProps;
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
    <EditorElement {...props} dir="ltr" className="my-2">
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
export function ReplyCodeBlockStatic(props: EditorElementProps) {
  'use no memo';

  const streaming = React.useContext(ReplyStreamingContext);
  const language =
    typeof props.element.language === 'string'
      ? props.element.language.trim().toLowerCase()
      : '';

  if (streaming || (language !== 'mermaid' && language !== 'mmd')) {
    return <CodeBlockElementStatic {...props} />;
  }

  const source = nodeText(props.element);

  if (!source.trim()) return <CodeBlockElementStatic {...props} />;

  return <ReplyMermaidDiagram props={props} source={source} />;
}

/** Draws `prompt-cite-ref://<n>` links as citation chips, other links as usual. */
export function ReplyLinkStatic(props: EditorElementProps) {
  'use no memo';

  const replyCitations = React.useContext(ReplyCitationsContext);
  const url = typeof props.element.url === 'string' ? props.element.url : '';
  const index = parseInlineCitationHref(url);
  const citation = index ? replyCitations?.citations[index - 1] : undefined;

  if (!citation) {
    return (
      <EditorElement
        {...props}
        as="a"
        attributes={{
          ...props.attributes,
          ...(url ? { href: url } : {}),
        }}
        className="font-medium text-primary underline decoration-primary underline-offset-4"
      >
        {props.children}
      </EditorElement>
    );
  }

  return (
    <EditorElement {...props} as="span">
      <PromptInlineCitationChip
        citation={citation}
        entityLabel={replyCitations?.entityLabel}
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
export const REPLY_MARKDOWN_PLUGINS = createStreamingMarkdownPlugins(
  BaseEditorKit.map((plugin) => {
    const key = 'key' in plugin ? plugin.key : undefined;
    if (key === LinkPlugin.key) {
      return LinkPlugin.configure({
        component: ReplyLinkStatic,
        initialState: { allowedSchemes: REPLY_LINK_SCHEMES },
      });
    }
    if (key === CodeBlockPlugin.key) {
      return CodeBlockPlugin.configure({
        component: ReplyCodeBlockStatic,
      });
    }

    return plugin;
  })
);

const WORKSPACE_AI_MARKDOWN_CLASSNAME =
  'text-sm leading-relaxed break-words [&_[data-slot=editor-content]]:p-0 [&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4):first-child]:mt-0 [&_:is(h3,h4)]:text-sm [&_h1]:text-base [&_h2]:text-[0.9375rem] [&_:is(ul,ol)]:my-1 [&_blockquote]:my-1.5 [&_blockquote]:py-0 [&_code]:mx-0 [&_code]:box-decoration-clone [&_code]:px-[0.3em] [&_code]:py-[0.05em] [&_code]:text-[0.85em] [&_p]:my-0 [&_pre]:my-1.5 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-xs';

/**
 * Renders reply Markdown through the shared `StreamingMarkdown` renderer.
 * Bare `[1]` markers within `citations.length` render as citation chips.
 */
export function WorkspaceAiMarkdown({
  citations,
  editor,
  entityLabel = 'page',
  markdown: rawMarkdown,
  onCitationJump,
  streaming = false,
}: {
  citations?: readonly PromptInlineCitation[];
  editor: Editor;
  entityLabel?: WorkspaceEntityLabel;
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
        ? { citations, entityLabel, onJump: onCitationJump }
        : null,
    [citations, entityLabel, onCitationJump]
  );

  return (
    <ReplyStreamingContext value={streaming}>
      <ReplyCitationsContext value={replyCitations}>
        <StreamingMarkdown
          className="min-w-0 text-foreground"
          contentClassName="space-y-2"
          dataSlot="workspace-ai-markdown"
          dataState={streaming ? 'streaming' : 'done'}
          editor={editor}
          editorClassName={WORKSPACE_AI_MARKDOWN_CLASSNAME}
          fallbackClassName="leading-relaxed break-words whitespace-pre-wrap"
          markdown={markdown}
          streaming={streaming}
          streamingDot="muted"
          tailSlot="workspace-ai-markdown-tail"
        />
      </ReplyCitationsContext>
    </ReplyStreamingContext>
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
  entityLabel = 'page',
  markdownEditor,
  onCitationJump,
  onCreatePage,
  onInsert,
  plan,
}: {
  citations?: readonly PromptInlineCitation[];
  creatingPage: boolean;
  entityLabel?: WorkspaceEntityLabel;
  markdownEditor: Editor;
  onCitationJump?: (citation: PromptInlineCitation) => void;
  onCreatePage?: () => void;
  onInsert?: (blocks: readonly NodeJSON[]) => boolean;
  plan: DeckLayoutPlan;
}) {
  const [slideIndex, setSlideIndex] = React.useState(0);
  const [insertFailed, setInsertFailed] = React.useState(false);
  const [presenting, setPresenting] = React.useState<Editor | null>(null);
  const replyCitations = React.useMemo<ReplyCitations | null>(
    () =>
      citations && citations.length > 0
        ? { citations, entityLabel, onJump: onCitationJump }
        : null,
    [citations, entityLabel, onCitationJump]
  );
  const previewBlocks = React.useMemo(
    () =>
      compileSlidePlanToPlateBlocks(plan, {
        allowLiveBlock: false,
        transformInline:
          citations && citations.length > 0
            ? (text) => linkifyInlineCitations(text, citations)
            : undefined,
      }) as readonly NodeJSON[],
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
    compileSlidePlanToPlateBlocks(plan, {
      allowLiveBlock: false,
    }) as readonly NodeJSON[];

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
            fragment={activeSlide.document.children as readonly NodeJSON[]}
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
              Create deck {entityLabel}
            </Button>
          )}
        </div>
      </div>
      {insertFailed && (
        <p className="px-1 text-xs text-destructive" role="alert">
          This {entityLabel} can't hold these slides. Create a deck{' '}
          {entityLabel} instead.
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
