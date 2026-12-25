'use client';

/* oxlint-disable react-doctor/no-tiny-text -- The glimpse tiles are aria-hidden miniatures of the full editors. Each opens the readable, full-size view. */

import {
  ArrowUpIcon,
  BoldIcon,
  FileTextIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  PaperclipIcon,
  QuoteIcon,
  Redo2Icon,
  UnderlineIcon,
  Undo2Icon,
} from 'lucide-react';
import * as React from 'react';

import { cn } from '@/lib/utils';

import {
  HOME_BASIC_VALUE,
  HOME_COMMENT_THREAD,
  HOME_MSA,
  HOME_PROMPT,
  type HomeReaction,
} from './home-content';
import { LEGAL_SERIF } from './home-starter-shared';

const RULER_INCHES = [1, 2, 3, 4, 5, 6];

function PageRulerGlimpse() {
  return (
    <div className="relative h-5 shrink-0 border-b bg-background">
      <div className="absolute inset-y-0 right-5 left-5">
        <div
          aria-hidden
          className="absolute inset-y-0 right-[10%] left-[10%] bg-[repeating-linear-gradient(90deg,var(--border)_0_1px,transparent_1px_15.375%)] bg-[length:100%_5px] bg-bottom bg-no-repeat"
        />
        <div className="absolute inset-y-0 left-0 w-[10%] bg-muted" />
        <div className="absolute inset-y-0 right-0 w-[10%] bg-muted" />
        {RULER_INCHES.map((inch) => (
          <span
            key={inch}
            className="absolute top-0.5 -translate-x-1/2 text-[8px] leading-none text-muted-foreground tabular-nums"
            style={{ left: `${10 + inch * 12.3}%` }}
          >
            {inch}
          </span>
        ))}
        <span className="absolute top-0 left-[10%] h-2 w-1.5 -translate-x-1/2 bg-sky-600 [clip-path:polygon(0_0,100%_0,50%_100%)]" />
        <span className="absolute top-0 right-[10%] h-2 w-1.5 translate-x-1/2 bg-sky-600 [clip-path:polygon(0_0,100%_0,50%_100%)]" />
      </div>
    </div>
  );
}

export function PagedGlimpse() {
  return (
    <div className="flex h-full flex-col bg-muted/60 dark:bg-muted/20">
      <PageRulerGlimpse />
      <div className="relative min-h-0 flex-1 overflow-hidden px-5 pt-3">
        <div
          className={cn(
            'relative h-full overflow-hidden rounded-t-[3px] border border-b-0 bg-background px-[10%] pt-4 shadow-sm ring-1 ring-border/70 [mask-image:linear-gradient(to_bottom,black_82%,transparent_100%)]',
            LEGAL_SERIF
          )}
        >
          <p className="mb-3 border-b pb-1.5 text-[7.5px] font-semibold tracking-[0.14em] text-muted-foreground">
            MSA-2027-0142 · CONFIDENTIAL
          </p>
          <h4 className="text-center text-[15px] leading-5 font-semibold tracking-tight text-balance xl:text-[17px] xl:leading-6">
            {HOME_MSA.title}
          </h4>
          <p className="mt-1 text-center text-[10px] leading-4 text-muted-foreground italic">
            {HOME_MSA.parties}
          </p>
          <p className="mt-4 text-[10px] font-semibold tracking-[0.12em] uppercase">
            8. Limitation of Liability
          </p>
          <p className="relative mt-1.5 text-[11.5px] leading-[1.6] text-pretty">
            <span className="absolute top-1 bottom-1 -left-3 w-0.5 rounded-full bg-red-600/70" />
            <strong className="font-semibold">8.2 Liability cap.</strong> Each
            party&apos;s aggregate liability will not exceed{' '}
            <span className="text-red-700 line-through decoration-red-600/70 dark:text-red-400">
              {HOME_MSA.cap.before}
            </span>{' '}
            <span className="text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400">
              the Fees paid in the twelve (12) months preceding the claim
            </span>
            .
          </p>
          <p className="mt-2 text-[11.5px] leading-[1.6] text-pretty">
            <strong className="font-semibold">8.3 Excluded claims.</strong> The
            cap does not apply to breach of Section 9, which is subject to a
            super-cap of two times (2x) that amount.
          </p>
          <p className="mt-4 text-[10px] font-semibold tracking-[0.12em] uppercase">
            9. Data Protection
          </p>
          <p className="mt-1.5 text-[11.5px] leading-[1.6] text-pretty">
            <strong className="font-semibold">9.4 Breach notice.</strong>{' '}
            Provider will notify Customer within seventy-two (72) hours.
          </p>
        </div>
      </div>
      <div className="flex h-6 shrink-0 items-center justify-between gap-2 border-t bg-background px-3 text-[10.5px] text-muted-foreground tabular-nums">
        <span className="truncate">Page 1 of 2 · Letter</span>
        <span className="font-medium text-foreground">Export DOCX</span>
      </div>
    </div>
  );
}

function Chip({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] items-center rounded-[5px] border bg-muted/60 px-1 align-baseline text-[11px] leading-none font-medium lg:max-xl:h-4 lg:max-xl:text-[10.5px]',
        className
      )}
    >
      {children}
    </span>
  );
}

export function PromptGlimpse() {
  return (
    <div className="flex h-full flex-col justify-end gap-1.5 bg-muted/40 p-2 lg:[container-type:size] lg:max-xl:gap-1 lg:max-xl:p-1.5 dark:bg-muted/15">
      <div className="hidden min-h-0 flex-1 flex-col justify-end overflow-hidden [@media(min-height:980px)]:flex">
        <div className="rounded-lg border bg-background/85 px-2.5 py-2 text-[11px] leading-[1.5] text-muted-foreground">
          <span className="font-medium text-foreground">
            3 deviations found.
          </span>{' '}
          Section 8.2 caps liability at $250,000; playbook requires 12 months of
          fees. Section 9.4 omits the 72-hour breach notice.
        </div>
      </div>
      {/* One row tall, so a chip that does not fit wraps out of view whole. */}
      <div className="flex h-5 shrink-0 flex-wrap gap-1 overflow-hidden">
        {HOME_PROMPT.suggestions.slice(0, 3).map((item) => (
          <span
            key={item.label}
            className="inline-flex h-5 shrink-0 items-center rounded-full border bg-background px-2 text-[10.5px] font-medium lg:[@container(max-height:142px)]:h-[18px]"
          >
            {item.label}
          </span>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 rounded-xl border bg-background px-2 py-1.5 shadow-xs [@media(min-height:980px)]:flex-none">
        <div className="flex min-h-0 flex-col gap-1">
          <div className="flex min-w-0 shrink-0 items-center gap-1">
            <span className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-[5px] border bg-muted/40 px-1.5 text-[10px] leading-none text-muted-foreground">
              <FileTextIcon className="size-2.5 shrink-0" />
              <span>{HOME_PROMPT.attachment}</span>
            </span>
            <span className="inline-flex h-[18px] min-w-0 items-center gap-1 rounded-[5px] border bg-muted px-1.5 text-[10px] leading-none text-muted-foreground">
              <QuoteIcon className="size-2.5 shrink-0" />
              <span className="truncate">{HOME_PROMPT.citeLabel}</span>
            </span>
          </div>
          <p className="text-xs leading-[1.4] text-pretty lg:max-xl:text-[11px] lg:max-xl:leading-[1.35]">
            Draft the notice clause for <Chip>@{HOME_PROMPT.file.label}</Chip>,
            run <Chip>${HOME_PROMPT.skill}</Chip>
            {HOME_PROMPT.tail}
            <span className="ml-px inline-block h-3 w-px animate-pulse bg-foreground align-middle motion-reduce:animate-none" />
          </p>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground lg:[@container(max-height:142px)]:hidden">
            <PaperclipIcon className="size-3 shrink-0" />
            <span className="truncate">@ context · / commands · $ skills</span>
          </span>
          <span className="ml-auto flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
            <ArrowUpIcon className="size-3" />
          </span>
        </div>
      </div>
    </div>
  );
}

const MD_SOURCE: ReadonlyArray<readonly [string, string, string]> = [
  ['h2', 'text-sky-700 dark:text-sky-400', '## Positions'],
  ['blank', '', ''],
  ['head', '', '| Clause | Cap |'],
  ['sep', 'text-muted-foreground', '| --- | --- |'],
  ['row', '', '| 8.2 | **12 mo** |'],
  ['todo', '', '- [x] Fee cap'],
];

export function MarkdownGlimpse() {
  return (
    <div className="grid h-full grid-cols-2 divide-x">
      <div className="min-w-0 overflow-hidden bg-muted/40 [mask-image:linear-gradient(to_bottom,black_86%,transparent)] dark:bg-muted/15">
        <div className="h-full overflow-hidden [mask-image:linear-gradient(to_right,black_88%,transparent)] px-2.5 py-1.5 font-mono text-[10px] leading-[1.45]">
          {MD_SOURCE.map(([id, tone, line], index) => (
            <div key={id} className={cn('whitespace-pre', tone)}>
              <span className="mr-2 text-muted-foreground/50 select-none">
                {index + 1}
              </span>
              {line || ' '}
            </div>
          ))}
        </div>
      </div>
      <div className="min-w-0 overflow-hidden px-3 py-1.5">
        <p className="text-xs leading-4 font-semibold tracking-tight">
          Positions
        </p>
        <div className="mt-1 overflow-hidden rounded-md border text-[10px] leading-none">
          <div className="grid grid-cols-[1fr_auto] gap-3 border-b bg-muted/50 px-2 py-1 font-medium text-muted-foreground">
            <span>Clause</span>
            <span>Cap</span>
          </div>
          <div className="grid grid-cols-[1fr_auto] gap-3 px-2 py-1">
            <span>8.2</span>
            <strong className="font-semibold">12 mo</strong>
          </div>
        </div>
        <p className="mt-1.5 flex items-center gap-1.5 text-[10.5px] leading-none">
          <span className="flex size-3 shrink-0 items-center justify-center rounded-[3px] bg-foreground text-[8px] text-background">
            ✓
          </span>
          <span className="text-muted-foreground line-through">Fee cap</span>
        </p>
      </div>
    </div>
  );
}

function GlimpseReactions({
  reactions,
}: {
  reactions: readonly HomeReaction[];
}) {
  return (
    <span className="flex shrink-0 gap-1">
      {reactions.map((reaction) => (
        <span
          key={reaction.emoji}
          className={cn(
            'inline-flex h-4 items-center gap-0.5 rounded-full border px-1.5 text-[10px] leading-none',
            reaction.mine
              ? 'border-sky-500/50 bg-sky-500/10 text-sky-800 dark:border-sky-400/50 dark:bg-sky-400/15 dark:text-sky-200'
              : 'border-transparent bg-muted text-muted-foreground'
          )}
        >
          <span className="text-[9px]">{reaction.emoji}</span>
          <span className="font-medium tabular-nums">{reaction.count}</span>
        </span>
      ))}
    </span>
  );
}

export function CommentGlimpse() {
  const [, first, second] = HOME_COMMENT_THREAD;

  return (
    <div className="flex h-full flex-col gap-1.5 bg-muted/40 p-2.5 dark:bg-muted/15 lg:[@container(max-height:128px)]:gap-1 lg:[@container(max-height:128px)]:p-2">
      <div className="flex items-start gap-2 rounded-lg border bg-background p-2 lg:[@container(max-height:128px)]:flex-1 lg:[@container(max-height:128px)]:py-1.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-violet-600 text-[9px] font-semibold text-white">
          {first.initials}
        </span>
        <div className="min-w-0 flex-1 text-[11px] leading-[1.45]">
          <p className="flex min-w-0 items-baseline gap-1">
            <span className="shrink-0 font-semibold">{first.author}</span>
            <span className="hidden min-w-0 truncate text-[10px] text-muted-foreground 2xl:inline">
              {first.role}
            </span>
            <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
              · {first.timestamp}
            </span>
          </p>
          <p className="truncate">
            <span className="rounded-sm bg-sky-500/15 px-0.5 font-medium text-sky-700 lg:max-xl:hidden dark:text-sky-300">
              @Devon
            </span>{' '}
            2x cap needs CFO.
          </p>
          <span className="mt-1 flex lg:[@container(max-height:128px)]:hidden">
            <GlimpseReactions reactions={first.reactions} />
          </span>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 items-start gap-2 overflow-hidden rounded-lg border bg-background p-2 lg:[@container(max-height:128px)]:py-1.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-sky-600 text-[9px] font-semibold text-white">
          {second.initials}
        </span>
        <div className="min-w-0 flex-1 text-[11px] leading-[1.45]">
          <p className="flex min-w-0 items-baseline gap-1">
            <span className="shrink-0 font-semibold">{second.author}</span>
            <span className="hidden min-w-0 truncate text-[10px] text-muted-foreground 2xl:inline">
              {second.role}
            </span>
            <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
              · {second.timestamp}
            </span>
          </p>
          <p className="truncate">
            <span className="lg:max-xl:hidden">Model attached, </span>1.4x max.
          </p>
        </div>
      </div>
    </div>
  );
}

const BASIC_TOOLS = [
  { Icon: Undo2Icon, id: 'undo' },
  { Icon: Redo2Icon, id: 'redo' },
  { Icon: null, id: 'sep-1' },
  { Icon: BoldIcon, id: 'bold' },
  { Icon: ItalicIcon, id: 'italic' },
  { Icon: UnderlineIcon, id: 'underline' },
  { Icon: null, id: 'sep-2' },
  { Icon: ListIcon, id: 'list' },
  { Icon: LinkIcon, id: 'link' },
  { Icon: QuoteIcon, id: 'quote' },
] as const;

const BASIC_BULLETS = [
  'Cap tied to 12 months of fees',
  'Breach notice in 72 hours',
];

export function BasicGlimpse() {
  const [heading] = HOME_BASIC_VALUE;
  const firstChild =
    heading && 'children' in heading && Array.isArray(heading.children)
      ? heading.children[0]
      : undefined;
  const title =
    firstChild && typeof firstChild === 'object' && 'text' in firstChild
      ? String(firstChild.text)
      : '';

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-7 shrink-0 items-center gap-0.5 border-b bg-muted/40 px-2 text-muted-foreground dark:bg-muted/15">
        {BASIC_TOOLS.map(({ Icon, id }) =>
          Icon ? (
            <span
              key={id}
              className={cn(
                'flex size-5 items-center justify-center rounded',
                Icon === BoldIcon && 'bg-background text-foreground shadow-xs'
              )}
            >
              <Icon className="size-3" />
            </span>
          ) : (
            <span key={id} className="mx-1 h-3.5 w-px bg-border" />
          )
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden [mask-image:linear-gradient(to_bottom,black_80%,transparent)] px-3 py-2">
        <p className="text-[13px] leading-5 font-semibold tracking-tight">
          {title}
        </p>
        <p className="mt-0.5 text-[11.5px] leading-[1.5] text-pretty text-muted-foreground">
          <strong className="font-semibold text-foreground">36-month</strong>{' '}
          renewal, new <em>data terms</em>, and a{' '}
          <span className="whitespace-nowrap text-foreground underline underline-offset-2">
            liability cap
          </span>{' '}
          redline.
        </p>
        <ul className="mt-1 space-y-px text-[11.5px] leading-[1.5]">
          {BASIC_BULLETS.map((item) => (
            <li key={item} className="flex items-start gap-2 ps-1">
              <span className="mt-[7px] size-1 shrink-0 rounded-full bg-foreground/70" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
