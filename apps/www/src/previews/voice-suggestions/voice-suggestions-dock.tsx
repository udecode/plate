'use client';

import {
  AudioLinesIcon,
  FrameIcon,
  GitBranchIcon,
  KeyboardIcon,
  SquareIcon,
  TypeIcon,
  XIcon,
} from 'lucide-react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import {
  formatVoiceDuration,
  type VoiceDemoTake,
  type VoiceTarget,
} from './voice-suggestions-engine';
import {
  type RecorderPhase,
  type VoiceCrossDocOptions,
  targetKeyOf,
  VoiceMicIcon,
} from './voice-suggestions-shared';

export function VoiceRecorderDock({
  activeTarget,
  branchOpen,
  crossDoc,
  manualComposerOpen,
  manualTranscript,
  onCancel,
  onManualSubmit,
  onManualTranscriptChange,
  onRunCrossDocTake,
  onRunDemoTake,
  onSelectTargetKey,
  onStartRecording,
  onStopRecording,
  onToggleManualComposer,
  phase,
  selectableTargets,
  statusMessage,
  takes,
}: {
  activeTarget: VoiceTarget | null;
  branchOpen: boolean;
  crossDoc?: VoiceCrossDocOptions;
  manualComposerOpen: boolean;
  manualTranscript: string;
  onCancel: () => void;
  onManualSubmit: (event: React.FormEvent) => void;
  onManualTranscriptChange: (value: string) => void;
  onRunCrossDocTake: () => void;
  onRunDemoTake: (take: VoiceDemoTake) => void;
  onSelectTargetKey: (key: string) => void;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onToggleManualComposer: () => void;
  phase: RecorderPhase;
  selectableTargets: readonly VoiceTarget[];
  statusMessage: string | null;
  takes: readonly VoiceDemoTake[];
}) {
  return (
    <div
      className="flex flex-col gap-1.5 border-b bg-muted/30 px-2 py-1.5 text-xs sm:px-3"
      data-slot="voice-recorder-dock"
    >
      {phase.kind === 'recording' ? (
        <div
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-full border border-red-500/35 bg-red-500/5 px-2.5 py-1"
          data-slot="voice-live-bar"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-red-600 tabular-nums dark:text-red-400">
            <span className="size-2 animate-pulse rounded-full bg-red-500" />
            <span>{formatVoiceDuration(phase.elapsedMs)}</span>
          </span>

          <span className="inline-flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 text-xs font-medium text-foreground shadow-xs">
            {phase.crossDoc ? (
              <GitBranchIcon className="size-3 text-amber-600 dark:text-amber-400" />
            ) : phase.target.kind === 'board-frame' ? (
              <FrameIcon className="size-3 text-amber-600" />
            ) : (
              <TypeIcon className="size-3 text-muted-foreground" />
            )}
            {phase.crossDoc && crossDoc ? crossDoc.scope : phase.target.label}
          </span>

          <div
            aria-hidden
            className="flex h-5 items-center gap-0.5"
            data-slot="voice-live-waveform"
          >
            {phase.levels.map((level, index) => (
              <span
                className="w-0.5 rounded-full bg-red-500/80 transition-[height] duration-75"
                key={index}
                style={{ height: `${Math.round(4 + level * 14)}px` }}
              />
            ))}
          </div>

          <span
            aria-live="polite"
            className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
            data-slot="voice-live-transcript"
          >
            {phase.transcript ? (
              `"${phase.transcript}"`
            ) : (
              <span className="text-muted-foreground">
                Listening... try "cut completely manual"
              </span>
            )}
          </span>

          <div className="ms-auto flex items-center gap-1">
            {phase.crossDoc === 'hold' && (
              <span className="hidden text-xs text-muted-foreground sm:inline">
                Release Space to stage
              </span>
            )}
            {phase.mode === 'live' && (
              <Button
                className="h-6 gap-1 rounded-full px-2.5 text-xs"
                data-slot="voice-stop-button"
                onClick={onStopRecording}
                size="xs"
                type="button"
                variant="destructive"
              >
                <SquareIcon className="size-2.5 fill-current" />
                Stop & Suggest
              </Button>
            )}
            <Button
              aria-label="Cancel voice recording"
              className="size-6 rounded-full"
              onClick={onCancel}
              size="icon"
              type="button"
              variant="ghost"
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-slot="voice-action-strip"
        >
          <Button
            className="h-8 gap-1.5 rounded-full bg-red-600 ps-2.5 pe-2 text-xs font-medium text-white shadow-xs hover:bg-red-700 sm:h-7 dark:bg-red-500 dark:hover:bg-red-600"
            data-slot="voice-record-button"
            disabled={
              !activeTarget || phase.kind === 'processing' || branchOpen
            }
            onClick={onStartRecording}
            size="xs"
            type="button"
          >
            <VoiceMicIcon className="size-3.5" />
            <span>
              {phase.kind === 'processing' ? 'Applying...' : 'Record'}
            </span>
            {crossDoc && (
              <kbd className="hidden rounded-full bg-white/20 px-1.5 font-sans text-xs font-medium sm:inline">
                Hold Space
              </kbd>
            )}
          </Button>

          {selectableTargets.length > 0 && (
            <span className="hidden items-center sm:inline-flex">
              <Select
                disabled={branchOpen || phase.kind !== 'idle'}
                onValueChange={(next) => {
                  if (next != null) onSelectTargetKey(next);
                }}
                value={activeTarget ? targetKeyOf(activeTarget) : ''}
              >
                <SelectTrigger
                  aria-label="Voice note target"
                  className="h-8 max-w-36 gap-1 rounded-full bg-background ps-2.5 pe-2 text-xs font-medium text-foreground data-[size=sm]:h-8 sm:h-7 sm:data-[size=sm]:h-7 [&_svg]:size-3"
                  data-slot="voice-target-select"
                  size="sm"
                >
                  <SelectValue>{activeTarget?.label}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {selectableTargets.map((target) => (
                    <SelectItem
                      className="text-xs"
                      key={targetKeyOf(target)}
                      value={targetKeyOf(target)}
                    >
                      {target.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </span>
          )}

          <span
            aria-hidden
            className="mx-0.5 hidden h-4 w-px bg-border sm:block"
          />

          {branchOpen ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              data-slot="voice-branch-hint"
            >
              <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
              Review both files, then merge or discard the branch.
            </span>
          ) : (
            <>
              {crossDoc && (
                <button
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/10 px-3 text-xs font-semibold text-amber-900 shadow-2xs transition-colors hover:bg-amber-500/20 disabled:opacity-50 sm:h-7 dark:text-amber-200"
                  data-voice-take={crossDoc.take.id}
                  disabled={phase.kind !== 'idle'}
                  onClick={onRunCrossDocTake}
                  title={crossDoc.take.transcript}
                  type="button"
                >
                  <GitBranchIcon className="size-3.5" />
                  {crossDoc.take.label}
                </button>
              )}
              {takes.map((take) => (
                <button
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-red-500/40 hover:bg-red-500/5 disabled:opacity-50 sm:h-7"
                  data-voice-take={take.id}
                  disabled={phase.kind !== 'idle'}
                  key={take.id}
                  onClick={() => onRunDemoTake(take)}
                  title={take.transcript}
                  type="button"
                >
                  <AudioLinesIcon className="size-3.5 text-red-500" />
                  {take.label}
                </button>
              ))}
            </>
          )}

          <div className="ms-auto flex items-center gap-1">
            {statusMessage && (
              <span
                aria-live="polite"
                className="hidden max-w-64 truncate rounded-full bg-foreground/5 px-2.5 py-0.5 text-xs font-medium text-foreground lg:inline"
                data-slot="voice-status"
              >
                {statusMessage}
              </span>
            )}
            <Button
              aria-label="Type spoken command"
              className="h-8 gap-1 px-2 text-xs text-muted-foreground sm:h-7"
              data-slot="voice-type-toggle"
              onClick={onToggleManualComposer}
              size="xs"
              type="button"
              variant="ghost"
            >
              <KeyboardIcon className="size-3.5" />
              <span className="hidden xl:inline">Type</span>
            </Button>
          </div>
        </div>
      )}

      {phase.kind === 'recording' && phase.notice && (
        <p className="text-xs text-muted-foreground">{phase.notice}</p>
      )}

      {manualComposerOpen && (
        <form
          className="flex items-center gap-1.5"
          data-slot="voice-manual-form"
          onSubmit={onManualSubmit}
        >
          <Input
            aria-label="Spoken voice command"
            className="h-8 flex-1 bg-background text-base sm:h-7 sm:text-xs"
            onChange={(event) => onManualTranscriptChange(event.target.value)}
            placeholder={
              crossDoc
                ? `e.g. ${crossDoc.take.transcript}`
                : activeTarget?.kind === 'board-frame'
                  ? 'e.g. Add a note saying Record 30s iPhone clip'
                  : 'e.g. Cut completely manual and change next month to this Friday'
            }
            value={manualTranscript}
          />
          <Button
            className="h-8 px-2.5 text-xs sm:h-7"
            disabled={!manualTranscript.trim()}
            size="xs"
            type="submit"
          >
            Suggest
          </Button>
        </form>
      )}
    </div>
  );
}
