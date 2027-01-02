'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  EraserIcon,
  MousePointer2Icon,
  PenToolIcon,
} from 'lucide-react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { PRESS_CLASS } from './magic-ink-data';

export type DockMode = 'edit' | 'erase' | 'ink' | 'magic';

const MODES = [
  ['edit', 'Edit', MousePointer2Icon, 'max-[360px]:hidden'],
  ['ink', 'Pen', PenToolIcon, ''],
  ['magic', 'Magic', PlateAiIcon, ''],
  ['erase', 'Erase', EraserIcon, 'max-sm:hidden'],
] as const;

const DOCK_BUTTON = cn(
  PRESS_CLASS,
  'relative inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5'
);

export function MagicInkDock({
  done,
  mode,
  onModeChange,
  onRun,
  ready,
  running,
  status,
}: {
  done: boolean;
  mode: DockMode;
  onModeChange: (mode: DockMode) => void;
  onRun: () => void;
  ready: number;
  running: boolean;
  status: string | null;
}) {
  const applyLabel = running
    ? 'Applying…'
    : ready > 0
      ? `Apply ${ready} ${ready === 1 ? 'edit' : 'edits'}`
      : done
        ? 'Applied'
        : 'Apply edits';

  return (
    <div
      className="pointer-events-none relative z-40 flex shrink-0 flex-col items-center gap-2 px-3 pt-2 pb-1"
      data-ink-ui=""
    >
      {status ? (
        <div
          aria-live="polite"
          className="flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none starting:translate-y-1"
          data-slot="magic-status-pill"
        >
          <PlateAiIcon className="size-3 shrink-0 text-violet-600 dark:text-violet-400" />
          <span className="truncate">{status}</span>
        </div>
      ) : (
        <p
          className="rounded-full bg-[#FAF9F6]/95 px-2.5 py-0.5 text-center text-xs text-balance text-stone-600 select-none dark:bg-zinc-950/95 dark:text-zinc-400"
          data-slot="magic-whisper"
        >
          {done && ready === 0
            ? 'Edits applied. Strike any word, draw #, or circle a line to try your own, or press Undo to rewind.'
            : 'Strike a word to rewrite · # for table · circle for bullets · slice to split · scribble to delete'}
        </p>
      )}

      <div
        aria-label="Magic Ink tools"
        className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-border bg-background p-1.5 shadow-lg"
        data-slot="magic-ink-dock"
        role="toolbar"
      >
        {MODES.map(([id, label, Icon, labelClass]) => (
          <button
            aria-label={label}
            aria-pressed={mode === id}
            className={cn(
              DOCK_BUTTON,
              id === 'magic'
                ? 'text-violet-700 hover:bg-violet-50 aria-pressed:bg-violet-100 dark:text-violet-300 dark:hover:bg-violet-950/50 dark:aria-pressed:bg-violet-950'
                : 'text-foreground/80 hover:bg-muted aria-pressed:bg-zinc-900 aria-pressed:text-white dark:aria-pressed:bg-zinc-100 dark:aria-pressed:text-zinc-950'
            )}
            data-slot={`magic-mode-${id}`}
            key={id}
            type="button"
            onClick={() =>
              onModeChange(id === 'erase' && mode === id ? 'magic' : id)
            }
          >
            <Icon className="size-3.5" />
            <span className={labelClass}>{label}</span>
          </button>
        ))}
        <span className="mx-0.5 h-5 w-px bg-border" />
        <button
          aria-label={ready > 0 ? applyLabel : 'Apply Magic Ink edits'}
          className={cn(
            DOCK_BUTTON,
            'bg-violet-600 px-3 font-semibold whitespace-nowrap text-white tabular-nums hover:bg-violet-700',
            ready === 0 &&
              'cursor-default bg-muted text-muted-foreground hover:bg-muted',
            ready === 0 &&
              done &&
              'bg-emerald-500/15 text-emerald-800 hover:bg-emerald-500/15 dark:text-emerald-300',
            running && 'bg-violet-500'
          )}
          data-slot="magic-play-button"
          disabled={running || ready === 0}
          type="button"
          onClick={onRun}
        >
          {ready === 0 && done ? (
            <CheckIcon className="size-3.5 shrink-0 stroke-[2.5]" />
          ) : (
            <PlateAiIcon className="size-3.5 shrink-0" />
          )}
          <span>{applyLabel}</span>
        </button>
      </div>
    </div>
  );
}
