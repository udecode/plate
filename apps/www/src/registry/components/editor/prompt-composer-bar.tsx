'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  FileTextIcon,
  MicIcon,
  PencilIcon,
  PinIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  applyPromptSlotValues,
  classifyPromptPaste,
  correctSpeechTranscript,
  extractPromptSlots,
  popPromptStash,
  type PromptDraftSnapshot,
  type PromptQueueItem,
  type PromptQueueState,
  type PromptSlotSpec,
  type PromptStashAttachment,
  type PromptStashEntry,
  pushPromptStash,
  type SpeechCorrection,
  validatePromptSlots,
} from './prompt-composer-engine';
import type { PromptSkill } from './prompt-editor';
import { stripPromptTokens } from './prompt-message';

const EMPTY_NAMES: readonly string[] = [];
// Radio items need a non-empty value, so the unset choice maps to this.
const EMPTY_OPTION = '__empty__';
const EMPTY_VALUES: Readonly<Record<string, string>> = {};

/**
 * Owns a composer's draft, pinned skills, slot values, folded pastes, stash
 * and history, and returns the matching `PromptEditor` props to spread.
 */
export function usePromptComposer({
  foldLines,
  initialMessage = '',
  initialPinned = EMPTY_NAMES,
  slots,
}: {
  foldLines?: number;
  initialMessage?: string;
  initialPinned?: readonly string[];
  slots: readonly PromptSlotSpec[];
}) {
  const [draft, setDraft] = React.useState(initialMessage);
  const [pinned, setPinned] = React.useState(initialPinned);
  const [slotValues, setSlotValues] = React.useState(EMPTY_VALUES);
  const [activeSlot, setActiveSlot] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState(EMPTY_NAMES);
  const [attachments, setAttachments] = React.useState<
    readonly PromptStashAttachment[]
  >([]);
  const [stash, setStash] = React.useState<readonly PromptStashEntry[]>([]);
  const [history, setHistory] = React.useState<readonly PromptDraftSnapshot[]>(
    []
  );
  const seqRef = React.useRef(0);

  const nextId = (prefix: string) => {
    seqRef.current += 1;

    return `${prefix}-${Date.now()}-${seqRef.current}`;
  };

  const restore = (snapshot: PromptQueueItem | PromptStashEntry) => {
    setDraft(snapshot.message);
    setPinned(snapshot.pinnedSkillIds);
    setSlotValues(snapshot.slotValues ?? EMPTY_VALUES);
    setAttachments(snapshot.attachments ?? []);
    setMissing(EMPTY_NAMES);
  };

  const clearExtras = () => {
    setAttachments([]);
    setSlotValues(EMPTY_VALUES);
    setActiveSlot(null);
    setMissing(EMPTY_NAMES);
  };

  const updateSlot = (name: string, value: string) => {
    setActiveSlot(name);
    setMissing((prev) => prev.filter((slot) => slot !== name));
    setSlotValues((prev) => ({ ...prev, [name]: value }));
  };

  /** Folds a large paste into an attachment chip; returns whether it folded. */
  const addPaste = (text: string, raw = false) => {
    const { byteLength, disposition, lineCount } = classifyPromptPaste(text, {
      bypassAutoFold: raw,
      currentLength: draft.length,
      maxLines: foldLines,
    });

    if (disposition !== 'fold') return false;
    setAttachments((prev) => [
      ...prev,
      {
        id: nextId('paste'),
        mimeType: 'text/plain',
        name: `Pasted text +${lineCount} lines`,
        sizeBytes: byteLength,
        textContent: text,
      },
    ]);

    return true;
  };

  /** Validates required slots and returns the item to send, or `null`. */
  const submit = (): PromptQueueItem | null => {
    const check = validatePromptSlots(draft, slotValues, slots);

    setMissing(check.missing);
    if (!check.ok) return null;

    const message = applyPromptSlotValues(draft, slotValues, slots).trim();

    if (!message && attachments.length === 0) return null;

    return {
      attachments,
      createdAt: Date.now(),
      id: nextId('msg'),
      message,
      pinnedSkillIds: pinned,
      slotValues,
    };
  };

  /** Records a sent message in history and clears the composer. */
  const commit = (message: string) => {
    setHistory((prev) =>
      [
        ...prev,
        { attachments: [], message, pinnedSkillIds: pinned, slotValues: {} },
      ].slice(-50)
    );
    setDraft('');
    clearExtras();
  };

  return {
    activeSlot,
    addPaste,
    appendText: (text: string) =>
      setDraft((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text)),
    attachments,
    commit,
    draft,
    editorProps: {
      history,
      pinnedSkills: pinned,
      rawPasteShortcut: true,
      slots,
      slotValues,
      value: draft,
      onChange: setDraft,
      onPaste: (event: React.ClipboardEvent<HTMLDivElement>) => {
        const raw = event.currentTarget.dataset.rawPaste === 'true';

        if (addPaste(event.clipboardData.getData('text/plain'), raw)) {
          event.preventDefault();
        }
      },
      onPinSkill: (skill: PromptSkill) =>
        setPinned((prev) =>
          prev.includes(skill.name) ? prev : [...prev, skill.name]
        ),
      onSlotChange: updateSlot,
      onStash: (snapshot: PromptDraftSnapshot) => {
        const result = pushPromptStash(stash, {
          ...snapshot,
          attachments,
          createdAt: Date.now(),
          id: nextId('stash'),
        });

        if (!result.ok) return false;
        setStash(result.entries);
        setPinned(EMPTY_NAMES);
        clearExtras();

        return true;
      },
    },
    missing,
    pinned,
    removeAttachment: (id: string) =>
      setAttachments((prev) => prev.filter((file) => file.id !== id)),
    restore,
    restoreStash: (id: string) => {
      const { entries, restored } = popPromptStash(stash, id);

      setStash(entries);
      if (restored) restore(restored);
    },
    slotValues,
    stash,
    submit,
    unpin: (name: string) =>
      setPinned((prev) => prev.filter((skill) => skill !== name)),
    updateSlot,
  };
}

const stripMentions = (message: string) => stripPromptTokens(message).trim();

const pillClass =
  'inline-flex h-6 max-w-full items-center gap-1 rounded-md border bg-background ps-2 pe-1 text-xs font-medium text-foreground shadow-xs';

const dismissClass =
  'inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground';

/** Pinned `$` Custom Mode pills that apply to every message until unpinned. */
export function PinnedSkillBar({
  className,
  pinned,
  skills,
  onUnpin,
}: {
  className?: string;
  pinned: readonly string[];
  skills: readonly PromptSkill[];
  onUnpin: (name: string) => void;
}) {
  if (pinned.length === 0) return null;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-1', className)}
      data-slot="pinned-skill-bar"
    >
      {pinned.map((name) => {
        const label =
          skills.find((skill) => skill.name === name)?.label ?? name;

        return (
          <span
            key={name}
            className={cn(
              pillClass,
              'border-primary/30 bg-primary/15 text-foreground'
            )}
          >
            <PinIcon className="size-3" />${label}
            <button
              aria-label={`Unpin ${label}`}
              className={cn(
                dismissClass,
                'text-muted-foreground hover:bg-primary/20 hover:text-foreground'
              )}
              type="button"
              onClick={() => onUnpin(name)}
            >
              <XIcon className="size-3" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** Fill fields for the declared `{{slot}}` placeholders found in the draft. */
export function PromptSlotStrip({
  activeSlot,
  className,
  message,
  missing = EMPTY_NAMES,
  slots,
  values,
  onChange,
}: {
  activeSlot?: string | null;
  className?: string;
  message: string;
  missing?: readonly string[];
  slots: readonly PromptSlotSpec[];
  values: Readonly<Record<string, string>>;
  onChange: (name: string, value: string) => void;
}) {
  const stripId = React.useId();
  const names = new Set(
    extractPromptSlots(message, slots).map((slot) => slot.name)
  );
  const active = slots.filter((spec) => names.has(spec.name));

  if (active.length === 0) return null;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-1.5', className)}
      data-slot="prompt-slot-strip"
    >
      {active.map((spec) => {
        const label = spec.label ?? spec.name;
        const invalid = missing.includes(spec.name);
        const value = values[spec.name] ?? '';
        const fieldId = `${stripId}-${spec.name}`;
        const fieldClass =
          'h-7 rounded-md border bg-background px-2 text-xs font-normal text-foreground shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 aria-invalid:border-destructive';

        return (
          <label
            key={spec.name}
            className="inline-flex items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground data-[active=true]:text-foreground"
            data-active={activeSlot === spec.name}
            htmlFor={fieldId}
          >
            <span>
              {label}
              {spec.required ? (
                <span aria-hidden className="text-destructive">
                  *
                </span>
              ) : null}
            </span>
            {spec.options ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger>
                  <button
                    aria-label={label}
                    className={cn(
                      fieldClass,
                      'inline-flex items-center gap-1 hover:bg-muted/50 data-invalid:border-destructive'
                    )}
                    data-invalid={invalid || undefined}
                    data-required={spec.required || undefined}
                    data-value={value}
                    id={fieldId}
                    type="button"
                  >
                    <span
                      className={cn(
                        'truncate',
                        !value && 'text-muted-foreground'
                      )}
                    >
                      {value || 'Choose…'}
                    </span>
                    <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-32">
                  <DropdownMenuRadioGroup
                    value={value || EMPTY_OPTION}
                    onValueChange={(next) =>
                      onChange(spec.name, next === EMPTY_OPTION ? '' : next)
                    }
                  >
                    <DropdownMenuRadioItem value={EMPTY_OPTION}>
                      Choose…
                    </DropdownMenuRadioItem>
                    {spec.options.map((option) => (
                      <DropdownMenuRadioItem key={option} value={option}>
                        {option}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <input
                aria-invalid={invalid || undefined}
                aria-required={spec.required}
                className={cn(
                  fieldClass,
                  'w-32 [@media(pointer:coarse)]:text-base'
                )}
                id={fieldId}
                placeholder={spec.placeholder}
                value={value}
                onChange={(event) => onChange(spec.name, event.target.value)}
              />
            )}
          </label>
        );
      })}
    </div>
  );
}

/** `Cmd+S` stashed drafts: a count chip that opens a restore list. */
export function PromptStashDrawer({
  entries,
  onRestore,
}: {
  entries: readonly PromptStashEntry[];
  onRestore: (id: string) => void;
}) {
  const [open, setOpen] = React.useState(false);

  if (entries.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          className="h-7 gap-1 px-2 text-xs text-muted-foreground"
          size="sm"
          type="button"
          variant="ghost"
        >
          <ArchiveIcon className="size-3.5" />
          <span className="sr-only sm:not-sr-only">Stashed</span>
          <span className="rounded bg-muted px-1 text-xs text-foreground tabular-nums">
            {entries.length}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1">
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          Stashed drafts
        </div>
        {entries.map((entry) => (
          <button
            key={entry.id}
            className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start hover:bg-accent"
            type="button"
            onClick={() => {
              onRestore(entry.id);
              setOpen(false);
            }}
          >
            <span className="line-clamp-2 text-sm">
              {stripMentions(entry.message) || 'Empty draft'}
            </span>
            <span className="text-xs text-muted-foreground">
              {[
                entry.pinnedSkillIds.map((name) => `$${name}`).join(' '),
                entry.attachments.length > 0
                  ? `${entry.attachments.length} attached`
                  : '',
              ]
                .filter(Boolean)
                .join(' · ') || 'Restore draft'}
            </span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** Folded large pastes and files that travel with the message. */
export function PromptAttachmentStrip({
  attachments,
  className,
  onRemove,
}: {
  attachments: readonly PromptStashAttachment[];
  className?: string;
  onRemove: (id: string) => void;
}) {
  if (attachments.length === 0) return null;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-1', className)}
      data-slot="prompt-attachment-strip"
    >
      {attachments.map((attachment) => (
        <span key={attachment.id} className={pillClass} title={attachment.name}>
          <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
          <MiddleTruncate title="">{attachment.name}</MiddleTruncate>
          <button
            aria-label={`Remove ${attachment.name}`}
            className={dismissClass}
            type="button"
            onClick={() => onRemove(attachment.id)}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/**
 * Dictation with local dictionary cleanup. Each press plays the next spoken
 * sample, so the cleanup works without a microphone.
 */
export function PromptVoiceControl({
  aliases,
  correctionCue,
  samples,
  terms,
  onTranscript,
}: {
  aliases?: Readonly<Record<string, string>>;
  correctionCue?: string;
  samples: readonly string[];
  terms: readonly string[];
  onTranscript: (text: string) => void;
}) {
  const indexRef = React.useRef(0);
  const [result, setResult] = React.useState<{
    corrections: readonly SpeechCorrection[];
    cue: boolean;
  } | null>(null);

  const dictate = () => {
    const transcript = samples[indexRef.current % samples.length];

    if (!transcript) return;

    const cleaned = correctSpeechTranscript(transcript, {
      aliases,
      correctionCue,
      projectTerms: terms,
    });
    const cue = Boolean(
      correctionCue && transcript.toLowerCase().includes(correctionCue)
    );

    indexRef.current += 1;
    setResult({ corrections: cleaned.corrections, cue });
    onTranscript(cleaned.text);
  };

  const first = result?.corrections[0];
  const extra = (result?.corrections.length ?? 0) - 1;

  return (
    <div className="flex min-w-0 items-center gap-1.5" data-slot="prompt-voice">
      <Button
        className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
        size="sm"
        title="Dictate a spoken sample"
        type="button"
        variant="ghost"
        onClick={dictate}
      >
        <MicIcon className="size-3.5" />
        <span className="sr-only sm:not-sr-only">Voice cleanup</span>
      </Button>
      {first || result?.cue ? (
        <span
          aria-live="polite"
          className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          <PlateAiIcon className="size-3 shrink-0" />
          <span className="truncate">
            {first
              ? `Fixed: "${first.from}" → "${first.to}"`
              : `Dropped text before "${correctionCue}"`}
            {extra > 0 ? ` +${extra}` : ''}
          </span>
        </span>
      ) : null}
    </div>
  );
}

/** Queue & Steer rail for follow-ups sent while an agent run is active. */
export function PromptQueueRail({
  className,
  state,
  onBehaviorChange,
  onEditLatest,
  onRemove,
  onSteerNow,
}: {
  className?: string;
  state: PromptQueueState;
  onBehaviorChange: (behavior: 'queue' | 'steer') => void;
  onEditLatest: () => void;
  onRemove: (id: string) => void;
  onSteerNow: () => void;
}) {
  const running = Boolean(state.activeRunId);

  if (!running && state.items.length === 0 && !state.inFlightSteer) return null;

  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border bg-background/80 p-2 shadow-xs',
        className
      )}
      data-slot="prompt-queue-rail"
      data-state={running ? 'running' : 'idle'}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <span
            className="size-1.5 rounded-full bg-muted-foreground/40 data-[running=true]:animate-pulse data-[running=true]:bg-emerald-500"
            data-running={running}
          />
          {running ? 'Agent working' : 'Waiting to send'}
        </span>
        <div className="inline-flex rounded-md border p-0.5" role="group">
          {(['queue', 'steer'] as const).map((behavior) => (
            <button
              key={behavior}
              aria-pressed={state.followUpBehavior === behavior}
              className="h-5 rounded-sm px-2 text-xs font-medium text-muted-foreground capitalize aria-pressed:bg-muted aria-pressed:text-foreground"
              type="button"
              onClick={() => onBehaviorChange(behavior)}
            >
              {behavior}
            </button>
          ))}
        </div>
        <div className="ms-auto flex items-center gap-1">
          <Button
            className="h-6 px-2 text-xs"
            disabled={state.items.length === 0}
            size="xs"
            type="button"
            variant="ghost"
            onClick={onEditLatest}
          >
            <PencilIcon />
            Edit
          </Button>
          <Button
            className="h-6 px-2 text-xs"
            disabled={state.items.length === 0 || state.stopReachedRun}
            size="xs"
            type="button"
            variant="outline"
            onClick={onSteerNow}
          >
            <CornerDownRightIcon />
            {running ? 'Steer now' : 'Send now'}
          </Button>
        </div>
      </div>
      {state.inFlightSteer ? (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CornerDownRightIcon className="size-3 shrink-0" />
          <span className="truncate">
            Steering: {stripMentions(state.inFlightSteer.message)}
          </span>
        </div>
      ) : null}
      {state.items.length > 0 ? (
        <ol className="flex flex-col gap-1">
          {state.items.map((item, position) => (
            <li
              key={item.id}
              className="flex min-w-0 items-center gap-2 rounded-md bg-muted/50 py-1 ps-2 pe-1 text-sm"
            >
              <span className="text-xs text-muted-foreground tabular-nums">
                {position + 1}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {stripMentions(item.message)}
              </span>
              {item.recovered ? (
                <span className="shrink-0 rounded-md bg-amber-500/10 px-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                  Unread steer
                </span>
              ) : null}
              <button
                aria-label={`Remove queued message ${position + 1}`}
                className={dismissClass}
                type="button"
                onClick={() => onRemove(item.id)}
              >
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
