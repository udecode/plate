'use client';

import {
  ArrowLeftRightIcon,
  FileTextIcon,
  HomeIcon,
  NotebookPenIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { HomeAppIcon } from './home-apps';
import { LEGAL_SERIF } from './home-starter-shared';

const SPACE_PAGES = [
  { Icon: HomeIcon, label: 'Welcome' },
  { Icon: NotebookPenIcon, label: 'Meeting notes' },
  { Icon: FileTextIcon, label: 'Project brief' },
] as const;

const SPACE_TASKS = [
  { label: 'Type / for blocks' },
  { label: 'Toggle Suggest edits' },
] as const;

export function SpaceGlimpse({
  comfortable = false,
}: {
  comfortable?: boolean;
}) {
  return (
    <div
      className={cn(
        'grid h-full',
        comfortable
          ? 'grid-cols-[8.25rem_minmax(0,1fr)]'
          : 'grid-cols-[5.75rem_minmax(0,1fr)] sm:max-xl:grid-cols-1'
      )}
    >
      <div
        className={cn(
          'flex flex-col gap-0.5 border-r bg-muted/40 whitespace-nowrap text-muted-foreground dark:bg-muted/15',
          comfortable
            ? 'px-2 py-2.5 text-xs leading-none'
            : 'px-1 py-1.5 text-[10.5px] leading-none sm:max-xl:hidden'
        )}
      >
        <span className="flex h-5 items-center gap-1 px-1 font-semibold text-foreground">
          <span className="flex size-3 shrink-0 items-center justify-center rounded-[3px] bg-foreground text-[8px] text-background">
            S
          </span>
          Workspace
        </span>
        {SPACE_PAGES.map(({ Icon, label }, index) => (
          <span
            key={label}
            className={cn(
              'flex h-5 items-center gap-1 truncate rounded-[5px] px-1',
              index === 0 &&
                'bg-background font-medium text-foreground shadow-xs ring-1 ring-border'
            )}
          >
            {comfortable && <Icon className="size-3 shrink-0" />}
            <span className="truncate">{label}</span>
          </span>
        ))}
      </div>
      <div className={cn('min-w-0', comfortable ? 'p-3' : 'px-1.5 py-2')}>
        <p
          className={cn(
            'truncate font-semibold tracking-tight',
            comfortable ? 'text-base leading-5' : 'text-sm leading-5'
          )}
        >
          Welcome to Space
        </p>
        <div
          className={cn(
            'mt-1 flex items-center gap-1.5 leading-none font-medium whitespace-nowrap text-muted-foreground',
            comfortable ? 'text-xs' : 'text-[10px]'
          )}
        >
          <span className="inline-flex h-4 items-center rounded-[5px] bg-muted px-1.5 text-foreground">
            Local
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            Live sync
          </span>
        </div>
        <div
          className={cn(
            'mt-1.5 flex items-start gap-1.5 rounded-md border bg-sky-500/8 text-muted-foreground dark:bg-sky-500/12',
            comfortable
              ? 'px-2.5 py-1.5 text-xs leading-[1.45]'
              : 'px-2 py-1 text-[10.5px] leading-[1.4]'
          )}
        >
          <PlateAiIcon
            className={cn(
              'shrink-0 text-foreground',
              comfortable ? 'mt-[3px] size-3' : 'mt-[2.5px] size-2.5'
            )}
          />
          <p className="min-w-0">
            <span className="font-medium text-foreground">
              Local-first workspace
            </span>
            {comfortable && ' built on Plate.'}
          </p>
        </div>
        <ul
          className={cn(
            'leading-none',
            comfortable
              ? 'mt-2.5 space-y-2 text-xs'
              : 'mt-1.5 space-y-1.5 text-[10.5px] lg:[@container(max-height:140px)]:hidden'
          )}
        >
          {SPACE_TASKS.map(({ label }) => (
            <li key={label} className="flex items-center gap-1.5">
              <span className="flex size-3 shrink-0 items-center justify-center rounded-[3px] border border-border bg-background" />
              <span className="truncate">{label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function PaperGlimpse({
  comfortable = false,
}: {
  comfortable?: boolean;
}) {
  return (
    <div className="flex h-full flex-col bg-muted/50 dark:bg-muted/20">
      <div
        className={cn(
          'min-h-0 flex-1 overflow-hidden',
          comfortable ? 'px-4 pt-3' : 'px-3.5 pt-2.5'
        )}
      >
        <div
          className={cn(
            'h-full overflow-hidden rounded-t-[3px] border border-b-0 bg-background shadow-sm',
            comfortable
              ? 'px-4 pt-3 text-xs leading-[1.55]'
              : 'px-4 pt-2 text-[11.5px] leading-[1.5]',
            LEGAL_SERIF
          )}
        >
          <p
            className={cn(
              'font-semibold tracking-[0.1em] uppercase',
              comfortable
                ? 'text-[10px] leading-4 text-muted-foreground'
                : 'text-[9.5px] leading-4 text-muted-foreground lg:max-xl:hidden'
            )}
          >
            Project Proposal
          </p>
          <p className="relative text-pretty">
            <span className="absolute inset-y-0.5 -left-2.5 w-0.5 rounded-full bg-red-600/70" />
            <strong className="font-semibold">Executive Summary.</strong> Keep
            p95 sync latency under{' '}
            <span className="text-red-700 line-through decoration-red-600/70 dark:text-red-400">
              50ms
            </span>{' '}
            <span className="whitespace-nowrap text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400">
              40ms
            </span>
            .
          </p>
          <p
            className={cn(
              'mt-1.5 text-pretty text-muted-foreground',
              !comfortable &&
                'sm:max-lg:hidden lg:[@container(max-height:140px)]:hidden'
            )}
          >
            Local-first persistence with inline tracked changes.
          </p>
        </div>
      </div>
      <div
        className={cn(
          'flex shrink-0 items-center justify-between gap-2 border-t bg-background px-3 text-muted-foreground tabular-nums',
          comfortable ? 'h-7 text-xs' : 'h-6 text-[10.5px]'
        )}
      >
        <span className="truncate">Page 1 of 3 · 1 redline</span>
        <span className="flex shrink-0 items-center gap-1 font-medium text-foreground">
          <ArrowLeftRightIcon className="size-2.5" />
          DOCX
        </span>
      </div>
    </div>
  );
}

const AGENT_CHECKLIST = [
  {
    badge: 'Done',
    badgeClass:
      'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300',
    done: true,
    owner: 'Maya',
    title: 'Wave 1 internal dogfood',
  },
  {
    badge: 'Active',
    badgeClass:
      'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
    done: false,
    owner: 'Priya',
    title: '50k-row hydration < 4s',
  },
  {
    badge: 'Todo',
    badgeClass: 'bg-muted text-muted-foreground',
    done: false,
    owner: 'Elena',
    title: 'Cut over 42 pilot accounts',
  },
] as const;

export function AgentGlimpse({
  comfortable = false,
}: {
  comfortable?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex h-full flex-col bg-muted/40 dark:bg-muted/15',
        comfortable ? 'gap-2 p-3' : 'gap-1.5 p-2'
      )}
    >
      <div className="flex h-5 shrink-0 items-center gap-1.5">
        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
          <HomeAppIcon className="size-3" id="agent" strokeWidth={2.25} />
        </span>
        <span
          className={cn(
            'min-w-0 truncate font-medium',
            comfortable ? 'text-xs' : 'text-[11px]'
          )}
        >
          Northwind Q4 Spec
        </span>
        <span className="ml-auto inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border bg-background px-1.5 text-[10px] leading-none font-medium text-muted-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span>Live Block</span>
        </span>
      </div>
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col justify-between rounded-lg border bg-background shadow-xs',
          comfortable ? 'px-3 py-2.5' : 'px-2.5 py-2'
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className={cn(
              'truncate font-semibold',
              comfortable ? 'text-xs leading-4' : 'text-[11px] leading-4'
            )}
          >
            Launch checklist
          </span>
          <span
            className={cn(
              'shrink-0 rounded-[5px] bg-muted px-1.5 leading-4 font-medium text-muted-foreground tabular-nums',
              comfortable ? 'text-xs' : 'text-[10px]'
            )}
          >
            1/4 done
          </span>
        </div>
        <div className="relative h-1 rounded-full bg-muted">
          <span className="absolute inset-y-0 left-0 w-1/4 rounded-full bg-foreground" />
        </div>
        <ul
          className={cn(
            'space-y-1 leading-4',
            comfortable ? 'text-xs' : 'text-[10.5px]'
          )}
        >
          {AGENT_CHECKLIST.map((item, index) => (
            <li
              key={item.title}
              className={cn(
                'flex items-center gap-1.5',
                index === 2 &&
                  !comfortable &&
                  'hidden lg:[@container(min-height:170px)]:flex'
              )}
            >
              <span
                className={cn(
                  'flex size-3 shrink-0 items-center justify-center rounded-[3px] text-[8px]',
                  item.done
                    ? 'bg-foreground text-background'
                    : 'border border-border bg-background'
                )}
              >
                {item.done ? '✓' : ''}
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  item.done && 'text-muted-foreground line-through'
                )}
              >
                {item.title}
              </span>
              <span
                className={cn(
                  'shrink-0 rounded-[4px] px-1 py-px text-[9.5px] leading-3.5 font-medium',
                  item.badgeClass
                )}
              >
                {item.badge}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
