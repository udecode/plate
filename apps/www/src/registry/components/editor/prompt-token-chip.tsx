'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  FileCodeIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  PinIcon,
  QuoteIcon,
} from 'lucide-react';
import {
  parsePromptMessage,
  parsePromptTurnMetadata,
  type PromptChipKind,
  promptChipPrefix,
  type PromptCite,
  promptCiteLabel,
  type PromptMessageAttachment,
  type PromptMessagePart,
  resolvePromptChipKind,
} from 'platejs/agent/prompt';
import * as React from 'react';

import { MiddleTruncate } from './middle-truncate';
import { PromptCiteEmbed } from './prompt-cite';
import { isPromptCodeAttachment } from './prompt-composer-attachments';

export type PromptTokenChipVariant = 'compact' | 'composer' | 'inline';

/** Shared base styling for inline prompt chips rendered inside `PromptEditor`. */
export const PROMPT_COMPOSER_CHIP_BASE_CLASS =
  'rounded-md border border-border/80 bg-muted/60 align-baseline text-[13px] leading-[18px] font-medium text-foreground shadow-2xs';

const CHIP_VARIANT_CLASS: Record<PromptTokenChipVariant, string> = {
  compact:
    'mx-0.5 inline-flex items-baseline gap-1 rounded-sm bg-background/80 px-1 font-medium text-foreground ring-1 ring-border',
  composer: `mx-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 ${PROMPT_COMPOSER_CHIP_BASE_CLASS}`,
  inline:
    'inline-flex max-w-40 items-center rounded bg-background/80 px-1 font-medium text-foreground ring-1 ring-border',
};

/** Shared inline chip shell for `PromptCiteElement` so cite and mention chips stay visually unified. */
export function PromptCiteChipShell({
  children,
  className,
  hasComment,
  ref,
  sourceKind,
}: {
  children: React.ReactNode;
  className?: string;
  hasComment: boolean;
  ref?: React.Ref<HTMLSpanElement>;
  sourceKind: PromptCite['source'];
}) {
  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex max-w-full items-baseline gap-1 py-0.5 ps-1.5 pe-0.5 select-none group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring',
        PROMPT_COMPOSER_CHIP_BASE_CLASS,
        hasComment && 'border-primary/35 bg-primary/10',
        className
      )}
      contentEditable={false}
      data-cite-has-comment={hasComment ? 'true' : undefined}
      data-cite-source-kind={sourceKind}
      data-slot="prompt-cite-chip"
    >
      {children}
    </span>
  );
}

/**
 * Single canonical renderer for `@mention`, `#ref`, and `$skill` prompt chips
 * across transcripts, queue rails, and demos.
 */
export function PromptTokenChip({
  chipRef,
  className,
  dataBlockRef,
  icon,
  kind,
  label,
  title,
  variant = 'compact',
}: {
  chipRef: string;
  className?: string;
  dataBlockRef?: string;
  icon?: React.ReactNode;
  kind?: PromptChipKind;
  label: string;
  title?: string;
  variant?: PromptTokenChipVariant;
}) {
  const resolvedKind = resolvePromptChipKind(chipRef, kind);
  const prefix = promptChipPrefix(resolvedKind);

  return (
    <span
      className={cn(CHIP_VARIANT_CLASS[variant], className)}
      data-block-ref={dataBlockRef}
      data-chip-kind={resolvedKind}
      data-mention-ref={chipRef}
      data-slot="prompt-token-chip"
      title={title}
    >
      {icon ? <span className="inline-flex shrink-0">{icon}</span> : null}
      <span className={variant === 'inline' ? 'truncate' : undefined}>
        {prefix}
        {label}
      </span>
    </span>
  );
}

const META_CHIP_CLASS =
  'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 text-xs font-medium text-foreground shadow-2xs';

/** Renders a neutral icon for an image, code/structured-text, or generic file attachment. */
export function PromptAttachmentChipIcon({
  attachment,
}: {
  attachment: Pick<PromptMessageAttachment, 'mimeType' | 'name'>;
}) {
  const iconClass = 'size-3 shrink-0 text-muted-foreground';

  if (attachment.mimeType?.startsWith('image/')) {
    return <ImageIcon aria-hidden className={iconClass} />;
  }
  if (isPromptCodeAttachment(attachment.name, attachment.mimeType)) {
    return <FileCodeIcon aria-hidden className={iconClass} />;
  }

  return <FileTextIcon aria-hidden className={iconClass} />;
}

export type PromptMessageContentProps = {
  citeClassName?: string;
  citeVariant?: 'embed' | 'inline';
  className?: string;
  inline?: boolean;
  mentionClassName?: string;
  mentionVariant?: PromptTokenChipVariant;
  renderMention?: (
    part: Extract<PromptMessagePart, { type: 'mention' }>,
    index: number
  ) => React.ReactNode;
  renderText?: (text: string, index: number) => React.ReactNode;
  showMetadata?: boolean;
  text: string;
  onJumpToCite?: (cite: PromptCite) => void;
};

/**
 * Single canonical renderer for serialized prompt messages across transcripts,
 * chat sidebars, queue previews, and demos. Preserves `@`, `#`, and `$` chip
 * kinds, optional turn metadata chips, and `<cite>` embeds.
 */
export function PromptMessageContent({
  citeClassName,
  citeVariant = 'embed',
  className,
  inline = false,
  mentionClassName,
  mentionVariant = 'compact',
  renderMention,
  renderText,
  showMetadata = true,
  text,
  onJumpToCite,
}: PromptMessageContentProps) {
  const [expandedAttachment, setExpandedAttachment] = React.useState<
    number | null
  >(null);
  const meta = showMetadata
    ? parsePromptTurnMetadata(text)
    : {
        attachments: [],
        body: text,
        reviewComment: false,
        skills: [],
        webSearch: false,
      };
  const parts = parsePromptMessage(meta.body);
  const hasMeta =
    meta.webSearch ||
    meta.reviewComment ||
    meta.skills.length > 0 ||
    meta.attachments.length > 0;

  if (!hasMeta && parts.length === 0) return null;

  const activeAttachment =
    expandedAttachment !== null
      ? meta.attachments[expandedAttachment]
      : undefined;

  const keyCounts = new Map<string, number>();
  const nextPartKey = (base: string) => {
    const count = (keyCounts.get(base) ?? 0) + 1;
    keyCounts.set(base, count);

    return `${base}:${count}`;
  };

  const renderedParts = parts.map((part, index) => {
    if (part.type === 'text') {
      let segment = part.text;
      if (citeVariant === 'embed') {
        if (parts[index - 1]?.type === 'cite') {
          segment = segment.replace(/^[ \t]+/, '');
        }
        if (parts[index + 1]?.type === 'cite') {
          segment = segment.replace(/[ \t]+$/, '');
        }
      }
      if (!segment) return null;

      return (
        <React.Fragment key={nextPartKey(`text:${segment}`)}>
          {renderText ? renderText(segment, index) : segment}
        </React.Fragment>
      );
    }
    if (part.type === 'mention') {
      const key = nextPartKey(`mention:${part.ref}:${part.kind}`);

      if (renderMention) {
        return (
          <React.Fragment key={key}>
            {renderMention(part, index)}
          </React.Fragment>
        );
      }

      return (
        <PromptTokenChip
          key={key}
          chipRef={part.ref}
          className={mentionClassName}
          kind={part.kind}
          label={part.label}
          variant={mentionVariant}
        />
      );
    }

    const citeKey = nextPartKey(
      `cite:${part.cite.source}:${part.cite.sourceId}:${part.cite.start}:${part.cite.end}`
    );

    if (citeVariant === 'inline') {
      return (
        <span
          key={citeKey}
          className={cn(
            'inline-flex max-w-44 items-center gap-1 rounded bg-background/80 px-1 font-medium text-foreground ring-1 ring-border',
            citeClassName
          )}
          data-cite-source-kind={part.cite.source}
          data-slot="prompt-cite-inline"
        >
          <QuoteIcon
            aria-hidden
            className="size-2.5 shrink-0 text-muted-foreground"
          />
          <span className="truncate">{promptCiteLabel(part.cite, 32)}</span>
        </span>
      );
    }

    return (
      <PromptCiteEmbed
        key={citeKey}
        cite={part.cite}
        className={citeClassName}
        onJump={onJumpToCite}
      />
    );
  });

  if (inline) {
    return <span className={cn('min-w-0', className)}>{renderedParts}</span>;
  }

  return (
    <div
      className={cn(
        'min-w-0',
        hasMeta && parts.length > 0 && 'flex flex-col gap-1.5',
        className
      )}
    >
      {hasMeta ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            data-slot="prompt-message-meta"
          >
            {meta.webSearch ? (
              <span
                className={META_CHIP_CLASS}
                data-kind="web-search"
                data-slot="prompt-meta-chip"
              >
                <GlobeIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span>Web search</span>
              </span>
            ) : null}
            {meta.reviewComment ? (
              <span
                className={META_CHIP_CLASS}
                data-kind="review-comment"
                data-slot="prompt-meta-chip"
              >
                <QuoteIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span>Review note</span>
              </span>
            ) : null}
            {meta.skills.map((skill) => (
              <span
                key={skill}
                className={META_CHIP_CLASS}
                data-kind="skill"
                data-slot="prompt-meta-chip"
              >
                <PinIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span className="truncate">${skill}</span>
              </span>
            ))}
            {meta.attachments.map((attachment, index) => {
              const expandable = Boolean(attachment.body);
              const expanded = expandedAttachment === index;
              const content = (
                <>
                  <PromptAttachmentChipIcon attachment={attachment} />
                  <span className="max-w-44 min-w-0">
                    <MiddleTruncate title="">{attachment.name}</MiddleTruncate>
                  </span>
                  {attachment.sizeLabel ? (
                    <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                      {attachment.sizeLabel}
                    </span>
                  ) : null}
                  {expandable ? (
                    <ChevronDownIcon
                      aria-hidden
                      className={cn(
                        'size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
                        expanded && 'rotate-180'
                      )}
                    />
                  ) : null}
                </>
              );

              return expandable ? (
                <button
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's attachments never reorder.
                  key={`att-${attachment.name}-${index}`}
                  aria-expanded={expanded}
                  className={cn(
                    META_CHIP_CLASS,
                    'cursor-pointer transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
                  )}
                  data-kind="attachment"
                  data-slot="prompt-meta-chip"
                  data-state={expanded ? 'open' : 'closed'}
                  title={attachment.name}
                  type="button"
                  onClick={() =>
                    setExpandedAttachment((prev) =>
                      prev === index ? null : index
                    )
                  }
                >
                  {content}
                </button>
              ) : (
                <span
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's attachments never reorder.
                  key={`att-${attachment.name}-${index}`}
                  className={META_CHIP_CLASS}
                  data-kind="attachment"
                  data-slot="prompt-meta-chip"
                  title={attachment.name}
                >
                  {content}
                </span>
              );
            })}
          </div>
          {activeAttachment?.body ? (
            <pre
              className="max-h-40 overflow-auto rounded-lg border border-border/80 bg-background px-2.5 py-2 text-start font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap text-muted-foreground"
              data-slot="prompt-attachment-preview"
            >
              {activeAttachment.body}
              {activeAttachment.truncated ? '\n…(truncated)' : ''}
            </pre>
          ) : null}
        </div>
      ) : null}
      {parts.length > 0 ? (
        <div className="min-w-0 whitespace-pre-wrap">{renderedParts}</div>
      ) : null}
    </div>
  );
}
