'use client';

import { cn } from 'cn';
import { CheckIcon, XIcon } from 'lucide-react';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  applyToneMorphPosition,
  clampMorphPosition,
  countWords,
  decideToneMorphProposal,
  isChromeRewriterAvailable,
  listToneMorphChanges,
  nearestMorphStop,
  readAcceptedParagraphs,
  rewriteParagraphWithChromeAi,
  TONE_MORPH_BASELINE_POSITION,
  TONE_MORPH_STOPS,
  type ToneMorphMetrics,
  type ToneMorphStopId,
} from '@/registry/components/editor/tone-morph-engine';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

/** Red strike / green insert word diffs for the live tone morph proposal. */
export const ToneMorphKit = [
  AuthoredReactPlugin.configure(() => ({
    render: {
      contentAttributes: {
        // Tailwind only sees literal class strings, so each selector is spelled out.
        className: [
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/12',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/70',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-400/16',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/14',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-2px_0_var(--color-emerald-500)]',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-400/16',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-200',
          'dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-2px_0_var(--color-emerald-400)]',
        ].join(' '),
      },
    },
  })),
];

type StopOverrides = Record<string, Partial<Record<ToneMorphStopId, string>>>;

function useToneMorphController() {
  const editor = useEditor();
  const [state, setState] = React.useState<{
    applied: boolean;
    metrics: ToneMorphMetrics | null;
    position: number;
  }>({
    applied: false,
    metrics: null,
    position: TONE_MORPH_BASELINE_POSITION,
  });
  const positionRef = React.useRef(TONE_MORPH_BASELINE_POSITION);
  const overridesRef = React.useRef<StopOverrides>({});
  const timerRef = React.useRef<number | null>(null);
  const lastCommitAtRef = React.useRef(0);
  const pendingPositionRef = React.useRef<number | null>(null);
  // What our own last action left behind; a mismatch means undo/redo moved it.
  const expectedPending = React.useRef(false);

  const pending = useEditorSelector(
    (current) => listToneMorphChanges(current).length > 0
  );
  const acceptedWords = useEditorSelector((current) =>
    readAcceptedParagraphs(current).reduce(
      (sum, paragraph) => sum + countWords(paragraph.text),
      0
    )
  );

  const cancelScheduledScrub = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingPositionRef.current = null;
  }, []);

  const commitPosition = React.useCallback(
    (target: number) => {
      lastCommitAtRef.current = performance.now();
      const result = applyToneMorphPosition(editor, target, {
        overridesByBlock: overridesRef.current,
      });

      expectedPending.current = result.hunkCount > 0;
      positionRef.current = result.position;
      setState({ applied: false, metrics: result, position: result.position });
    },
    [editor]
  );

  const scrub = React.useCallback(
    (next: number) => {
      cancelScheduledScrub();
      commitPosition(next);
    },
    [cancelScheduledScrub, commitPosition]
  );

  const flushScrub = React.useCallback(() => {
    const target = pendingPositionRef.current;

    if (target === null) return;

    cancelScheduledScrub();
    commitPosition(target);
  }, [cancelScheduledScrub, commitPosition]);

  // Keep the thumb locked to pointer/touch input at 60+ fps while throttling
  // full editor diff commits to a crisp ~190 ms cadence during continuous drags.
  const scrubSmooth = React.useCallback(
    (next: number) => {
      const clamped = clampMorphPosition(next);

      if (
        clamped === positionRef.current &&
        pendingPositionRef.current === null
      ) {
        return;
      }

      positionRef.current = clamped;
      pendingPositionRef.current = clamped;
      setState((prev) =>
        prev.position === clamped && !prev.applied
          ? prev
          : { ...prev, applied: false, position: clamped }
      );

      const elapsed = performance.now() - lastCommitAtRef.current;

      if (elapsed >= 190 && timerRef.current === null) {
        pendingPositionRef.current = null;
        commitPosition(clamped);

        return;
      }

      if (timerRef.current !== null) return;

      timerRef.current = window.setTimeout(
        () => {
          timerRef.current = null;
          const target = pendingPositionRef.current;

          pendingPositionRef.current = null;

          if (target !== null) commitPosition(target);
        },
        Math.max(16, 190 - elapsed)
      );
    },
    [commitPosition]
  );

  const decide = React.useCallback(
    (action: 'accept' | 'reject') => {
      cancelScheduledScrub();
      if (!decideToneMorphProposal(editor, action)) return;

      expectedPending.current = false;
      positionRef.current = TONE_MORPH_BASELINE_POSITION;
      setState((prev) => ({
        ...prev,
        applied: action === 'accept',
        position: TONE_MORPH_BASELINE_POSITION,
      }));
    },
    [cancelScheduledScrub, editor]
  );

  React.useEffect(() => cancelScheduledScrub, [cancelScheduledScrub]);

  const setStopOverrides = (
    stop: ToneMorphStopId | null,
    texts: Record<string, string>
  ) => {
    const next: StopOverrides = {};

    if (stop) {
      for (const [blockId, text] of Object.entries(texts)) {
        next[blockId] = { ...overridesRef.current[blockId], [stop]: text };
      }
    }

    overridesRef.current = stop ? { ...overridesRef.current, ...next } : {};
    scrub(positionRef.current);
  };

  // Undo after Accept brings the proposal back, so put the thumb back on it.
  React.useEffect(() => {
    if (pending === expectedPending.current) return;

    expectedPending.current = pending;
    setState((prev) => {
      const position =
        pending && prev.metrics
          ? prev.metrics.position
          : TONE_MORPH_BASELINE_POSITION;
      positionRef.current = position;

      return { ...prev, applied: false, position };
    });
  }, [pending]);

  React.useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get('pos');

    if (raw === null) return;

    const next = clampMorphPosition(Number(raw));

    if (next !== TONE_MORPH_BASELINE_POSITION) scrub(next);
  }, [scrub]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pending) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        decide('accept');
      } else if (
        event.key === 'Escape' &&
        !(
          event.target instanceof Element &&
          event.target.closest('[role=dialog]')
        )
      ) {
        decide('reject');
      }
    };

    window.addEventListener('keydown', onKeyDown, true);

    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [decide, pending]);

  return {
    ...state,
    acceptedWords,
    decide,
    flushScrub,
    hasScrubbed: state.metrics !== null,
    pending,
    scrub,
    scrubSmooth,
    setStopOverrides,
  };
}

const ToneMorphContext = React.createContext<ReturnType<
  typeof useToneMorphController
> | null>(null);

const useToneMorph = () => {
  const context = React.useContext(ToneMorphContext);

  if (!context) throw new Error('Wrap tone morph UI in <ToneMorphProvider>.');

  return context;
};

/** Shares slider position, live metrics and decisions between dock and toolbar. */
export function ToneMorphProvider({ children }: { children: React.ReactNode }) {
  const value = useToneMorphController();

  return <ToneMorphContext value={value}>{children}</ToneMorphContext>;
}

const THUMB_LEFT = (position: number) =>
  `calc(14px + (100% - 28px) * ${position / 100})`;

/** Floating slider dock: scrub tone and length, then accept or reject. */
export function ToneMorphDock({ className }: { className?: string }) {
  const morph = useToneMorph();
  const stop = nearestMorphStop(morph.position);
  const side =
    morph.position < TONE_MORPH_BASELINE_POSITION
      ? 'shorter'
      : morph.position > TONE_MORPH_BASELINE_POSITION
        ? 'formal'
        : 'original';
  const showDiff = morph.pending && morph.metrics;

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col items-center px-3 pb-3 sm:px-6 sm:pb-6',
        className
      )}
      data-slot="tone-morph-dock"
      data-state={morph.pending ? 'pending' : 'idle'}
    >
      {morph.position === TONE_MORPH_BASELINE_POSITION &&
        !morph.hasScrubbed && (
          <span
            className="mb-2 rounded-full bg-foreground/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-background shadow-sm"
            data-slot="tone-morph-cue"
          >
            Slide to morph tone & length
          </span>
        )}

      <div className="pointer-events-auto w-full max-w-2xl rounded-2xl border bg-background/95 px-4 pt-3 pb-2 shadow-lg backdrop-blur-md sm:px-5">
        <div className="flex h-8 items-center gap-2">
          <span
            className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-semibold"
            data-slot="tone-morph-stop"
            data-state={stop.id}
          >
            {stop.label}
            <span className="hidden font-normal text-muted-foreground sm:inline">
              {stop.hint}
            </span>
          </span>

          <span
            aria-live="polite"
            className="min-w-0 truncate text-xs text-muted-foreground tabular-nums"
            data-slot="tone-morph-readout"
          >
            {showDiff ? (
              <>
                <span className="font-medium text-rose-600 dark:text-rose-400">
                  -{showDiff.removedWords}
                </span>
                {' / '}
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  +{showDiff.addedWords}
                </span>{' '}
                words
              </>
            ) : morph.applied ? (
              <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                <CheckIcon className="size-3.5" />
                Applied · {morph.acceptedWords} words
              </span>
            ) : (
              `${morph.acceptedWords} words`
            )}
          </span>

          <div
            className={cn(
              'ms-auto flex shrink-0 items-center gap-1.5 transition-opacity duration-150',
              !morph.pending && 'pointer-events-none opacity-0'
            )}
          >
            <Button
              aria-keyshortcuts="Escape"
              aria-label="Reject morph"
              className="h-8 rounded-full px-2.5"
              disabled={!morph.pending}
              onClick={() => morph.decide('reject')}
              size="sm"
              variant="outline"
            >
              <XIcon className="size-4" />
              <span className="hidden sm:inline">Reject</span>
            </Button>
            <Button
              aria-keyshortcuts="Meta+Enter Control+Enter"
              aria-label="Accept morph"
              className="h-8 rounded-full bg-emerald-600 px-3 text-white hover:bg-emerald-600/90 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-500/90"
              disabled={!morph.pending}
              onClick={() => morph.decide('accept')}
              size="sm"
            >
              <CheckIcon className="size-4" />
              <span className="hidden sm:inline">Accept</span>
            </Button>
          </div>
        </div>

        <div
          className="relative mt-1 h-11 touch-none"
          data-slot="tone-morph-track"
        >
          <input
            aria-label="Tone and length morph"
            aria-valuetext={`${stop.label}, ${morph.position}`}
            className="peer absolute inset-0 z-10 size-full cursor-grab appearance-none bg-transparent opacity-0 active:cursor-grabbing [&::-moz-range-thumb]:size-7 [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:size-7 [&::-webkit-slider-thumb]:appearance-none"
            data-slot="tone-morph-slider"
            max={100}
            min={0}
            onChange={(event) => morph.scrubSmooth(Number(event.target.value))}
            onPointerUp={morph.flushScrub}
            onTouchEnd={morph.flushScrub}
            step={1}
            type="range"
            value={morph.position}
          />
          <div className="pointer-events-none absolute inset-x-[14px] top-1/2 h-2 -translate-y-1/2 rounded-full bg-muted shadow-[inset_0_1px_2px_rgb(0_0_0/0.12)]">
            <div
              className={cn(
                'absolute inset-y-0 rounded-full',
                side === 'shorter'
                  ? 'bg-amber-500/80 dark:bg-amber-400/80'
                  : 'bg-violet-500/80 dark:bg-violet-400/80'
              )}
              style={{
                left: `${Math.min(morph.position, TONE_MORPH_BASELINE_POSITION)}%`,
                width: `${Math.abs(morph.position - TONE_MORPH_BASELINE_POSITION)}%`,
              }}
            />
            {TONE_MORPH_STOPS.map((detent) => (
              <span
                className={cn(
                  'absolute top-1/2 size-1.5 -translate-1/2 rounded-full bg-muted-foreground/40',
                  detent.value === TONE_MORPH_BASELINE_POSITION &&
                    'h-3 w-0.5 bg-muted-foreground/60'
                )}
                key={detent.id}
                style={{ left: `${detent.value}%` }}
              />
            ))}
          </div>
          <span
            className={cn(
              'pointer-events-none absolute top-1/2 flex size-7 -translate-1/2 items-center justify-center gap-0.5 rounded-full border bg-background shadow-md ring-1 ring-black/5 transition-transform duration-100 peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 peer-active:scale-115 dark:ring-white/10',
              side === 'shorter' && 'border-amber-500/60',
              side === 'formal' && 'border-violet-500/60'
            )}
            data-slot="tone-morph-thumb"
            data-state={side}
            style={{ left: THUMB_LEFT(morph.position) }}
          >
            <span className="h-2.5 w-px rounded-full bg-muted-foreground/50" />
            <span className="h-2.5 w-px rounded-full bg-muted-foreground/50" />
            <span className="h-2.5 w-px rounded-full bg-muted-foreground/50" />
          </span>
        </div>

        <div className="relative mx-[14px] h-7" data-slot="tone-morph-stops">
          {TONE_MORPH_STOPS.map((detent) => (
            <button
              className={cn(
                'absolute top-0 rounded-md px-1 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground',
                detent.value === 0
                  ? 'translate-x-0'
                  : detent.value === 100
                    ? '-translate-x-full'
                    : '-translate-x-1/2',
                stop.id === detent.id && 'text-foreground'
              )}
              data-state={stop.id === detent.id ? 'active' : 'inactive'}
              key={detent.id}
              onClick={() => morph.scrub(detent.value)}
              style={{ left: `${detent.value}%` }}
              type="button"
            >
              {detent.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Toolbar popover naming the engine, with Chrome's on-device rewriter when present. */
export function ToneMorphEnginePopover() {
  const editor = useEditor();
  const morph = useToneMorph();
  const [chromeReady, setChromeReady] = React.useState(false);
  const [chromeOn, setChromeOn] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const switchId = React.useId();
  const stop = nearestMorphStop(morph.position);

  React.useEffect(() => {
    let live = true;

    void isChromeRewriterAvailable().then((ready) => {
      if (live) setChromeReady(ready);
    });

    return () => {
      live = false;
    };
  }, []);

  const rewrite = async () => {
    const stopId = stop.id;

    if (stopId === 'original') return;

    setBusy(true);
    const paragraphs = readAcceptedParagraphs(editor);
    const texts: Record<string, string> = {};
    const rewritten = await Promise.all(
      paragraphs.map((paragraph) =>
        rewriteParagraphWithChromeAi(paragraph.text, stopId)
      )
    );

    paragraphs.forEach((paragraph, index) => {
      const text = rewritten[index];

      if (text) texts[paragraph.blockId] = text;
    });
    setBusy(false);
    morph.setStopOverrides(stopId, texts);
  };

  const toggleChrome = (on: boolean) => {
    setChromeOn(on);

    if (on) void rewrite();
    else morph.setStopOverrides(null, {});
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolbarButton
          aria-label="Rewrite engine"
          className="gap-1.5 px-2 text-xs font-medium"
        >
          <PlateAiIcon className="size-3.5" />
          <span className="hidden sm:inline">
            {chromeOn ? 'Chrome AI' : 'Local'}
          </span>
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-72 flex-col gap-3 p-3 text-xs"
        data-slot="tone-morph-engine"
      >
        <div className="flex items-start gap-2">
          <span className="mt-1 size-2 shrink-0 rounded-full bg-emerald-500" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Local engine</span>
            <span className="text-muted-foreground">
              Rewrites run in this tab. No server, no API key.
            </span>
          </div>
        </div>

        {chromeReady ? (
          <div className="flex flex-col gap-2 border-t pt-3">
            <div className="flex items-center justify-between gap-2">
              <label className="font-medium" htmlFor={switchId}>
                Chrome Rewriter API
              </label>
              <Switch
                checked={chromeOn}
                id={switchId}
                onCheckedChange={toggleChrome}
              />
            </div>
            {chromeOn && (
              <Button
                disabled={busy || stop.id === 'original'}
                onClick={() => void rewrite()}
                size="sm"
                variant="outline"
              >
                {busy ? 'Rewriting…' : `Rewrite as ${stop.label} on-device`}
              </Button>
            )}
          </div>
        ) : (
          <span className="border-t pt-3 text-muted-foreground">
            Chrome's on-device Rewriter API is not available in this browser.
          </span>
        )}
      </PopoverContent>
    </Popover>
  );
}
