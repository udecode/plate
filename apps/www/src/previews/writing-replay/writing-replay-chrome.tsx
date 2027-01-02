'use client';

import { cn } from 'cn';
import {
  ChevronDown,
  Copy,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  PenLine,
  TriangleAlert,
} from 'lucide-react';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  ControlButton,
  ORIGIN_META,
  ORIGINS,
  type PatchReplayState,
  type ReplayState,
} from './writing-replay-kit';
import {
  computeAuthorshipBreakdown,
  type ReplayVerification,
} from './writing-replay-model';
import {
  AUTHOR_NAMES,
  LIVE_SAMPLES,
  SIGNING_KEY_ID,
} from './writing-replay-seed';

const MODES = [
  ['replay', 'Timeline'],
  ['compose', 'Write live'],
] as const;

const shortHash = (hash: string) => `${hash.slice(0, 8)}…${hash.slice(-6)}`;

const formatClock = (ms: number) => new Date(ms).toISOString().slice(14, 19);

export function WritingReplayHeader({
  onMode,
  onToggleRelabel,
  patch,
  state,
  verification,
}: {
  readonly onMode: (mode: ReplayState['mode']) => void;
  readonly onToggleRelabel: () => void;
  readonly patch: PatchReplayState;
  readonly state: ReplayState;
  readonly verification: ReplayVerification;
}) {
  const { currentIndex, events, highlightEnabled } = state;
  const active = events[currentIndex];
  const { percents } = computeAuthorshipBreakdown(active.provenance);
  const HighlightIcon = highlightEnabled ? EyeIcon : EyeOffIcon;

  return (
    <header className="relative flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-3 py-1.5 md:grid md:h-11 md:grid-cols-[1fr_auto_1fr] md:py-0">
      <div
        aria-label="Workspace mode"
        className="flex h-9 justify-self-start rounded-md border bg-muted/50 p-0.5 md:h-7"
        role="group"
      >
        {MODES.map(([mode, label]) => (
          <button
            aria-pressed={state.mode === mode}
            className="relative rounded-sm px-2.5 text-xs font-medium text-muted-foreground transition-colors after:absolute after:-inset-[3px] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
            data-slot={`writing-replay-mode-${mode}`}
            key={mode}
            onClick={() => onMode(mode)}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>

      <div
        aria-label="Authorship breakdown"
        className="order-1 flex w-full gap-1.5 md:order-none md:w-auto"
        data-slot="writing-replay-breakdown"
        role="group"
      >
        {ORIGINS.map((origin) => (
          <ControlButton
            aria-pressed={state.filter === origin}
            className="gap-1 max-md:flex-1"
            data-origin={origin}
            data-slot="writing-replay-filter-chip"
            key={origin}
            onClick={() => {
              const filter = state.filter === origin ? 'all' : origin;
              const shown = filter === 'all' || filter === active.origin;

              patch({
                currentIndex: shown ? currentIndex : events.length - 1,
                filter,
                highlightEnabled: true,
                isPlaying: false,
              });
            }}
          >
            <span className={ORIGIN_META[origin].text}>
              {ORIGIN_META[origin].label}
            </span>
            <strong className="w-9 text-right font-semibold">
              {percents[origin]}%
            </strong>
          </ControlButton>
        ))}
      </div>

      <div className="ml-auto flex gap-1.5 justify-self-end">
        <ControlButton
          aria-label="Authorship highlights"
          aria-pressed={highlightEnabled}
          className="max-md:w-9"
          data-slot="writing-replay-highlight-toggle"
          onClick={() => patch({ highlightEnabled: !highlightEnabled })}
        >
          <HighlightIcon className="size-3.5" />
          <span className="max-md:hidden">Highlights</span>
        </ControlButton>
        <ReceiptPopover
          onToggleRelabel={onToggleRelabel}
          verification={verification}
        />
      </div>

      <div
        aria-hidden="true"
        className="absolute inset-x-0 -bottom-px flex h-0.5 bg-muted"
      >
        {ORIGINS.map((origin) => (
          <div
            className={cn('transition-[width]', ORIGIN_META[origin].bar)}
            key={origin}
            style={{ width: `${percents[origin]}%` }}
          />
        ))}
      </div>
    </header>
  );
}

function ReceiptPopover({
  onToggleRelabel,
  verification,
}: {
  readonly onToggleRelabel: () => void;
  readonly verification: ReplayVerification;
}) {
  const verified = verification.status === 'verified';
  const StatusIcon = verified ? LockIcon : TriangleAlert;
  const facts = [
    ['Key', SIGNING_KEY_ID],
    ['Signed hash', shortHash(verification.signedHash)],
    ['Hash now', shortHash(verification.computedHash)],
  ];

  return (
    <Popover>
      <PopoverTrigger asChild data-state={verification.status}>
        <ControlButton
          className={cn(
            'group w-28',
            verified
              ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-700 dark:border-emerald-700 dark:bg-emerald-500/12 dark:text-emerald-300 dark:hover:bg-emerald-500/20 dark:hover:text-emerald-300'
              : 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-700 dark:border-red-800 dark:bg-red-500/12 dark:text-red-300 dark:hover:bg-red-500/20 dark:hover:text-red-300'
          )}
          data-slot="writing-replay-receipt-trigger"
        >
          <StatusIcon className="size-3.5" />
          {verified ? 'Verified' : 'Tampered'}
          <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" />
        </ControlButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Signed authorship receipt"
        className="space-y-3 p-3 text-xs"
        collisionPadding={12}
        data-slot="writing-replay-receipt-panel"
      >
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {verified
              ? 'Signed chain verified'
              : `Commit #${verification.brokenAtIndex + 1} fails verification`}
          </p>
          <p className="text-muted-foreground">
            {verified
              ? `All ${verification.checkedCount} commits match their HMAC-SHA256 signatures.`
              : 'It now says typed, but it was signed as a paste.'}
          </p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {facts.map(([term, value]) => (
            <React.Fragment key={term}>
              <dt className="text-muted-foreground">{term}</dt>
              <dd className="truncate text-right font-mono">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
        <ControlButton
          className="w-full"
          data-slot="writing-replay-tamper-toggle"
          onClick={onToggleRelabel}
        >
          {verified ? 'Relabel the paste as typed' : 'Restore signed chain'}
        </ControlButton>
      </PopoverContent>
    </Popover>
  );
}

export function WritingReplayStatus({
  broken,
  patch,
  state,
}: {
  readonly broken: boolean;
  readonly patch: PatchReplayState;
  readonly state: ReplayState;
}) {
  const { chainRestored, currentIndex, events, mode, stream } = state;
  const { authorId, origin, summary, timestampMs } = events[currentIndex];
  const { Icon, label, span, text } = ORIGIN_META[origin];
  const BadgeIcon = broken ? TriangleAlert : Icon;
  const streamingAi = stream?.tag === 'ai';
  const insert = (tag: keyof typeof LIVE_SAMPLES) => {
    const blockId = `replay-live-${events.length}`;

    patch({ stream: { blockId, chunks: LIVE_SAMPLES[tag], tag } });
  };

  return (
    <div className="flex h-11 shrink-0 items-center gap-1.5 border-b bg-muted/30 px-3 text-xs md:h-10">
      {mode === 'compose' ? (
        <>
          <PenLine className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate text-muted-foreground">
            {chainRestored ? 'Chain restored' : 'Type or paste'}
            <span className="max-sm:hidden">
              . Every commit is signed into the timeline.
            </span>
          </span>
          <ControlButton
            data-slot="writing-replay-insert-paste"
            disabled={stream !== null}
            onClick={() => insert('paste')}
          >
            <Copy className={cn('size-3', ORIGIN_META.pasted.text)} />
            Paste quote
          </ControlButton>
          <ControlButton
            data-slot="writing-replay-stream-ai"
            disabled={stream !== null}
            onClick={() => insert('ai')}
          >
            <PlateAiIcon
              className={cn('size-4', ORIGIN_META.ai.text)}
              state={streamingAi ? 'writing' : 'idle'}
            />
            {streamingAi ? 'Streaming…' : 'Stream AI'}
          </ControlButton>
        </>
      ) : (
        <>
          <span
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-2 font-medium [&>svg]:size-3.5',
              broken
                ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                : [span, text]
            )}
            data-slot="writing-replay-active-origin"
          >
            <BadgeIcon />
            {broken ? 'Mismatch' : label}
          </span>
          <span className="flex-1 truncate font-medium">
            {broken ? 'Says typed, was pasted' : summary}
          </span>
          <span className="font-mono text-muted-foreground tabular-nums">
            <span className="max-sm:hidden">{AUTHOR_NAMES[authorId]}</span>
            <span className="sm:hidden">
              {currentIndex + 1}/{events.length}
            </span>
            {` · ${formatClock(timestampMs)}`}
          </span>
        </>
      )}
    </div>
  );
}
