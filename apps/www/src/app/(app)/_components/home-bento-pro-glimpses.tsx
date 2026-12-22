'use client';

/* oxlint-disable react-doctor/no-tiny-text -- The glimpse tiles are aria-hidden miniatures of the full editors. Each opens the readable, full-size view. */

import {
  ArrowLeftRightIcon,
  FileTextIcon,
  ListChecksIcon,
  RocketIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { HomeAppIcon } from './home-apps';
import { LEGAL_SERIF } from './home-starter-shared';

const SPACE_PAGES = [
  { Icon: RocketIcon, label: 'Q4 Launch' },
  { Icon: FileTextIcon, label: 'Specs' },
  { Icon: ListChecksIcon, label: 'Tasks' },
] as const;

const SPACE_TASKS = [
  { done: true, label: 'DPA signed' },
  { done: false, label: 'Pen test' },
] as const;

export function SpaceGlimpse() {
  return (
    <div className="grid h-full grid-cols-[5.5rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-0.5 border-r bg-muted/40 px-1 py-1.5 text-[10.5px] leading-none whitespace-nowrap text-muted-foreground dark:bg-muted/15">
        <span className="flex h-5 items-center gap-1 px-1 font-semibold text-foreground">
          <span className="flex size-3 shrink-0 items-center justify-center rounded-[3px] bg-foreground text-[8px] text-background">
            H
          </span>
          Halcyon
        </span>
        {SPACE_PAGES.map(({ Icon, label }, index) => (
          <span
            key={label}
            className={cn(
              'flex h-5 items-center gap-1 rounded-[5px] px-1',
              index === 0 &&
                'bg-background font-medium text-foreground shadow-xs ring-1 ring-border'
            )}
          >
            <Icon className="size-3 shrink-0" />
            {label}
          </span>
        ))}
      </div>
      <div className="min-w-0 p-2">
        <p className="text-sm leading-5 font-semibold tracking-tight">
          Q4 Launch
        </p>
        <div className="mt-1 flex items-center gap-1.5 text-[10px] leading-none font-medium whitespace-nowrap">
          <span className="inline-flex h-4 items-center rounded-[5px] bg-amber-500/15 px-1.5 text-amber-800 dark:text-amber-300">
            In review
          </span>
          <span className="inline-flex items-center gap-1 text-muted-foreground sm:max-md:hidden lg:max-xl:hidden">
            <span className="size-1.5 rounded-full bg-emerald-500" />3 synced
          </span>
        </div>
        <p className="mt-1.5 rounded-md border bg-muted/40 px-2 py-1 text-[10.5px] leading-[1.45] text-muted-foreground dark:bg-muted/20">
          <PlateAiIcon className="mr-1 inline size-2.5 align-[-1px] text-foreground" />
          <span className="font-medium text-foreground">
            7 of 9 tasks done.
          </span>{' '}
          <span className="lg:max-xl:hidden">Pen test is next.</span>
        </p>
        <ul className="mt-2 space-y-1.5 text-[10.5px] leading-none sm:max-lg:hidden lg:[@container(max-height:140px)]:hidden">
          {SPACE_TASKS.map(({ done, label }) => (
            <li key={label} className="flex items-center gap-1.5">
              <span
                className={cn(
                  'flex size-3 shrink-0 items-center justify-center rounded-[3px] border text-[8px]',
                  done && 'border-foreground bg-foreground text-background'
                )}
              >
                {done && '✓'}
              </span>
              <span
                className={cn(done && 'text-muted-foreground line-through')}
              >
                {label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function PaperGlimpse() {
  return (
    <div className="flex h-full flex-col bg-muted/50 dark:bg-muted/20">
      <div className="min-h-0 flex-1 overflow-hidden px-3.5 pt-2.5">
        <div
          className={cn(
            'h-full overflow-hidden rounded-t-[3px] border border-b-0 bg-background px-4 pt-2 text-[11.5px] leading-[1.5] shadow-sm',
            LEGAL_SERIF
          )}
        >
          <p className="text-[9.5px] leading-4 font-semibold tracking-[0.12em] uppercase lg:max-xl:hidden">
            8. Liability
          </p>
          <p className="relative text-pretty">
            <span className="absolute inset-y-0.5 -left-2.5 w-0.5 rounded-full bg-red-600/70" />
            <strong className="font-semibold">8.2 Cap.</strong> Total liability
            will not exceed{' '}
            <span className="text-red-700 line-through decoration-red-600/70 dark:text-red-400">
              $250k
            </span>{' '}
            <span className="whitespace-nowrap text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400">
              12 mo fees
            </span>
            .
          </p>
          <p className="mt-1.5 text-pretty sm:max-lg:hidden lg:[@container(max-height:140px)]:hidden">
            <strong className="font-semibold">8.3 Carve-out.</strong> Section 9
            breach is uncapped.
          </p>
        </div>
      </div>
      <div className="flex h-6 shrink-0 items-center justify-between gap-2 border-t bg-background px-3 text-[10.5px] text-muted-foreground tabular-nums">
        <span className="truncate">§8.2 · 1 redline</span>
        <span className="flex shrink-0 items-center gap-1 font-medium text-foreground">
          <ArrowLeftRightIcon className="size-2.5" />
          DOCX
        </span>
      </div>
    </div>
  );
}

const AGENT_TIERS = [
  { price: '$1,200', seats: 100 },
  { price: '$6,000', seats: 500 },
] as const;

export function AgentGlimpse() {
  return (
    <div className="flex h-full flex-col gap-1.5 bg-muted/40 p-2 dark:bg-muted/15">
      <div className="flex h-5 shrink-0 items-center gap-1.5">
        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
          <HomeAppIcon className="size-3" id="agent" strokeWidth={2.25} />
        </span>
        <span className="min-w-0 truncate text-[11px] font-medium">
          Model 200 seats
        </span>
        <span className="ml-auto inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border bg-background px-1.5 text-[10px] leading-none font-medium text-muted-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span>
            MCP
            <span className="sm:max-md:hidden lg:max-xl:hidden">
              {' '}
              · pricing
            </span>
          </span>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-between rounded-lg border bg-background px-2.5 py-2 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] leading-4 font-semibold">
            Seat calculator
          </span>
          <span className="shrink-0 rounded-[5px] bg-muted px-1.5 text-[10px] leading-4 font-medium tabular-nums lg:max-xl:hidden">
            200 seats
          </span>
        </div>
        <div className="relative h-1 rounded-full bg-muted">
          <span className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-foreground" />
          <span className="absolute top-1/2 left-2/5 size-2.5 -translate-1/2 rounded-full border-2 border-foreground bg-background" />
        </div>
        <div className="hidden space-y-1 border-y py-1.5 text-[10px] leading-4 text-muted-foreground tabular-nums lg:[@container(min-height:170px)]:block">
          {AGENT_TIERS.map(({ price, seats }) => (
            <div key={seats} className="flex justify-between">
              <span>{seats} seats</span>
              <span>{price}/mo</span>
            </div>
          ))}
        </div>
        <div className="flex items-baseline justify-between gap-2 text-[10px] leading-4 text-muted-foreground tabular-nums">
          <span className="truncate">$12 per seat</span>
          <span className="shrink-0">
            <span className="text-[15px] font-semibold tracking-tight text-foreground">
              $2,400
            </span>
            /mo
          </span>
        </div>
      </div>
    </div>
  );
}
