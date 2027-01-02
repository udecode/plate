'use client';

import { cn } from 'cn';
import { FileTextIcon, GlobeIcon } from 'lucide-react';
import * as React from 'react';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from './floating-popover';

const INLINE_CITE_CLOSE_GRACE_MS = 150;

/** A numbered source an assistant reply cites inline as `[1]`, `[2]`. */
export type PromptInlineCitation = Readonly<{
  blockId?: string;
  index: number;
  kind?: 'page' | 'web';
  pageId?: string;
  quote?: string;
  snippet?: string;
  title: string;
  url?: string;
}>;

/** Link scheme `linkifyInlineCitations` gives each inline `[n]` marker. */
export const PROMPT_INLINE_CITE_HREF_PREFIX = 'prompt-cite-ref://';

const INLINE_CITE_HREF_RE = /^prompt-cite-ref:\/\/([1-9]\d{0,3})$/;

/** The 1-based citation index of a `prompt-cite-ref://<n>` href, or `null`. */
export function parseInlineCitationHref(href: string): number | null {
  const match = INLINE_CITE_HREF_RE.exec(href);

  return match ? Number(match[1]) : null;
}

const CODE_FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const LINK_DEFINITION_RE = /^\s{0,3}\[(\d+)\]:/;
const INLINE_CODE_RE = /(`+)[\s\S]*?(?<!`)\1(?!`)/g;
const INLINE_CITE_MARKER_RE = /([ \t]*)(?<!\\)\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g;
const NO_BREAK_SPACE = '\u00A0';

/**
 * Turns bare `[1]` and `[1, 2]` markers into `prompt-cite-ref://` links so a
 * Markdown renderer can draw them as citation chips. Leaves fenced code,
 * inline code, existing links, link definitions and indexes outside
 * `1..citations.length` alone.
 */
export function linkifyInlineCitations(
  markdown: string,
  citations: readonly PromptInlineCitation[]
): string {
  const count = citations.length;

  if (count === 0 || !markdown.includes('[')) return markdown;

  const lines = markdown.split('\n');
  const defined = new Set(
    lines.flatMap((line) => LINK_DEFINITION_RE.exec(line)?.[1] ?? [])
  );
  const citable = (value: string) => {
    const index = Number(value);

    return index >= 1 && index <= count && !defined.has(value);
  };
  const linkText = (text: string) =>
    text.replace(
      INLINE_CITE_MARKER_RE,
      (match, space: string, list: string, offset: number) => {
        const values = list.split(',').map((part) => part.trim());

        if (!values.some(citable)) return match;

        const lead = space && offset > 0 ? NO_BREAK_SPACE : space;

        return (
          lead +
          values
            .map((value) =>
              citable(value)
                ? `[${Number(value)}](${PROMPT_INLINE_CITE_HREF_PREFIX}${Number(value)})`
                : `[${value}]`
            )
            .join(NO_BREAK_SPACE)
        );
      }
    );
  let fence: string | null = null;

  return lines
    .map((line) => {
      const marker = CODE_FENCE_RE.exec(line)?.[1];

      if (fence) {
        if (
          marker?.[0] === fence[0] &&
          marker.length >= fence.length &&
          line.trim() === marker
        ) {
          fence = null;
        }

        return line;
      }
      if (marker) {
        fence = marker;

        return line;
      }
      if (LINK_DEFINITION_RE.test(line) || !line.includes('[')) return line;

      let result = '';
      let last = 0;

      for (const code of line.matchAll(INLINE_CODE_RE)) {
        result += linkText(line.slice(last, code.index)) + code[0];
        last = code.index + code[0].length;
      }

      return result + linkText(line.slice(last));
    })
    .join('\n');
}

const citationHost = (url: string | undefined) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/**
 * Inline `[n]` badge for a reply citation. Hover or focus shows the source
 * (no open or close animation, 150ms close grace); clicking calls `onJump`.
 */
export function PromptInlineCitationChip({
  citation,
  className,
  entityLabel = 'page',
  onJump,
}: {
  citation: PromptInlineCitation;
  className?: string;
  entityLabel?: 'document' | 'page';
  onJump?: (citation: PromptInlineCitation) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const closeTimerRef = React.useRef<number | null>(null);
  const previewId = React.useId();
  const web = citation.kind === 'web' || (!citation.kind && !!citation.url);
  const host = web ? citationHost(citation.url) : null;
  const excerpt = citation.quote ?? citation.snippet;
  const hint = web
    ? 'Open source'
    : citation.blockId || excerpt
      ? 'Jump to block'
      : `Open ${entityLabel}`;

  const cancelClose = () => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };
  const show = () => {
    cancelClose();
    setOpen(true);
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, INLINE_CITE_CLOSE_GRACE_MS);
  };

  React.useEffect(() => cancelClose, []);

  return (
    <FloatingPopover onOpenChange={setOpen} open={open}>
      <FloatingPopoverAnchor
        element={
          <button
            aria-describedby={open ? previewId : undefined}
            aria-label={`Source ${citation.index}: ${citation.title}`}
            className={cn(
              'extend-touch-target relative -top-px mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-muted px-1 align-baseline text-xs leading-none font-medium text-muted-foreground tabular-nums outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
              open && 'bg-accent text-foreground',
              className
            )}
            data-cite-ignore=""
            data-kind={web ? 'web' : 'page'}
            data-prompt-inline-cite={citation.index}
            onBlur={scheduleClose}
            onClick={() => {
              cancelClose();
              setOpen(false);
              onJump?.(citation);
            }}
            onFocus={show}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'touch') show();
            }}
            onPointerLeave={scheduleClose}
            type="button"
          >
            {citation.index}
          </button>
        }
      />
      {open && (
        <FloatingPopoverContent
          align="start"
          className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-1.5 p-2.5 text-xs"
          data-slot="prompt-inline-cite-preview"
          id={previewId}
          onFinalFocus={(event) => event.preventDefault()}
          onInitialFocus={(event) => event.preventDefault()}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
          role="tooltip"
          side="top"
          sideOffset={6}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">
            {web ? (
              <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">
              {citation.title}
            </span>
            <span
              className="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1 text-muted-foreground"
              data-slot="prompt-inline-cite-source"
            >
              {host ?? (web ? 'Web' : `Workspace ${entityLabel}`)}
            </span>
          </span>
          {excerpt && (
            <span className="line-clamp-2 [overflow-wrap:anywhere] text-muted-foreground">
              {excerpt}
            </span>
          )}
          <span className="text-muted-foreground/80">{hint}</span>
        </FloatingPopoverContent>
      )}
    </FloatingPopover>
  );
}
