'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  FileCodeIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  MicIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react';
import { IS_APPLE } from 'platejs';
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
} from 'platejs/ai/prompt';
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

import type { PromptSkill } from './prompt-editor';
import { stripPromptTokens } from './prompt-message';

const EMPTY_NAMES: readonly string[] = [];
// Radio items need a non-empty value, so the unset choice maps to this.
const EMPTY_OPTION = '__empty__';
const EMPTY_VALUES: Readonly<Record<string, string>> = {};
const MAX_TEXT_FILE_BYTES = 256 * 1024;
const MAX_IMAGE_INLINE_BYTES = 512 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const IMAGE_MIME = /^image\/(?:png|jpeg|jpg|webp|gif)$/i;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const TEXT_MIME =
  /^(?:text\/|application\/(?:json|xml|yaml|x-yaml|javascript|typescript|x-sh|sql))/;
const CODE_FILE =
  /\.(?:md|mdx|json|jsonc|csv|tsv|ya?ml|toml|xml|html?|css|scss|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|sql|graphql)$/i;
const CODE_MIME =
  /(?:json|csv|markdown|xml|yaml|javascript|typescript|x-sh|sql|html|css)/;

/** Default `accept` for composer file pickers: images, PDFs, text and code. */
export const PROMPT_FILE_ACCEPT =
  'image/*,application/pdf,text/*,.md,.mdx,.json,.csv,.tsv,.yaml,.yml,.toml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.cpp,.h,.sh,.sql';

const isTextFile = (file: File) =>
  TEXT_MIME.test(file.type) || CODE_FILE.test(file.name);

const inferImageMime = (file: File): string | null => {
  if (IMAGE_MIME.test(file.type)) {
    return file.type.toLowerCase() === 'image/jpg'
      ? 'image/jpeg'
      : file.type.toLowerCase();
  }
  const ext = file.name.match(IMAGE_EXT)?.[0]?.toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return null;
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const chunkSize = 0x80_00;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const downscaleImageDataUrl = async (
  file: File
): Promise<Readonly<{
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
}> | null> => {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined'
  ) {
    return null;
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const maxDim = 1600;
      const scale = Math.min(
        1,
        maxDim / Math.max(bitmap.width, bitmap.height, 1)
      );
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      for (const quality of [0.85, 0.7, 0.55]) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const comma = dataUrl.indexOf(',');
        if (comma === -1) continue;
        const sizeBytes = Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
        if (sizeBytes > 0 && sizeBytes <= MAX_IMAGE_INLINE_BYTES) {
          return { dataUrl, mimeType: 'image/jpeg', sizeBytes };
        }
      }
      return null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
};

const readFileAttachment = async (
  file: File,
  id: string
): Promise<PromptStashAttachment | null> => {
  if (file.size === 0 || file.size > MAX_FILE_BYTES) return null;

  const imageMime = inferImageMime(file);
  const base = {
    id,
    mimeType:
      imageMime ??
      (file.type ||
        (CODE_FILE.test(file.name)
          ? 'text/plain'
          : 'application/octet-stream')),
    name: file.name || 'Untitled file',
    sizeBytes: file.size,
  };

  if (imageMime) {
    try {
      if (file.size <= MAX_IMAGE_INLINE_BYTES) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return {
          ...base,
          dataUrl: `data:${imageMime};base64,${bytesToBase64(bytes)}`,
        };
      }
      const scaled = await downscaleImageDataUrl(file);
      return scaled ? { ...base, ...scaled } : base;
    } catch {
      return base;
    }
  }

  if (!isTextFile(file) || file.size > MAX_TEXT_FILE_BYTES) return base;

  try {
    return { ...base, textContent: await file.text() };
  } catch {
    return base;
  }
};
/**
 * Owns a composer's draft, pinned skills, slot values, folded pastes, stash
 * and history, and returns the matching `PromptEditor` props to spread.
 */
export function usePromptComposer({
  foldLines,
  initialMessage = '',
  initialPinned = EMPTY_NAMES,
  initialWebSearch = false,
  slots,
}: {
  foldLines?: number;
  initialMessage?: string;
  initialPinned?: readonly string[];
  initialWebSearch?: boolean;
  slots: readonly PromptSlotSpec[];
}) {
  const [draft, setDraft] = React.useState(initialMessage);
  const [webSearch, setWebSearch] = React.useState(initialWebSearch);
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

  /**
   * Attaches images, PDFs and other files up to 25MB, inlining text and code
   * files up to 256KB. Skips empty and oversized files; resolves the count kept.
   */
  const addFiles = async (files: FileList | readonly File[]) => {
    const read = await Promise.all(
      Array.from(files).map((file) => readFileAttachment(file, nextId('file')))
    );
    const kept = read.filter((item): item is PromptStashAttachment =>
      Boolean(item)
    );

    if (kept.length > 0) setAttachments((prev) => [...prev, ...kept]);

    return kept.length;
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
    addFiles,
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
        if (event.clipboardData.files.length > 0) {
          event.preventDefault();
          void addFiles(event.clipboardData.files);

          return;
        }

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
    setWebSearch,
    slotValues,
    stash,
    submit,
    toggleWebSearch: () => setWebSearch((prev) => !prev),
    unpin: (name: string) =>
      setPinned((prev) => prev.filter((skill) => skill !== name)),
    updateSlot,
    webSearch,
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
            className="group/item flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start hover:bg-accent"
            type="button"
            onClick={() => {
              onRestore(entry.id);
              setOpen(false);
            }}
          >
            <span className="line-clamp-2 text-sm">
              {stripMentions(entry.message) || 'Empty draft'}
            </span>
            <span className="text-xs text-muted-foreground group-hover/item:text-foreground/75 group-focus-visible/item:text-foreground/75">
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

const formatFileSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function AttachmentIcon({ attachment }: { attachment: PromptStashAttachment }) {
  const className = 'size-3 shrink-0 text-muted-foreground';

  if (attachment.mimeType.startsWith('image/')) {
    return <ImageIcon className={className} />;
  }
  if (CODE_MIME.test(attachment.mimeType) || CODE_FILE.test(attachment.name)) {
    return <FileCodeIcon className={className} />;
  }

  return <FileTextIcon className={className} />;
}

/** Folded large pastes, attached files, and the active web search mode. */
export function PromptAttachmentStrip({
  attachments,
  className,
  webSearch = false,
  onRemove,
  onRemoveWebSearch,
}: {
  attachments: readonly PromptStashAttachment[];
  className?: string;
  webSearch?: boolean;
  onRemove: (id: string) => void;
  onRemoveWebSearch?: () => void;
}) {
  if (attachments.length === 0 && !webSearch) return null;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-1', className)}
      data-slot="prompt-attachment-strip"
    >
      {webSearch ? (
        <span className={pillClass} data-slot="prompt-web-search-pill">
          <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
          Web search
          {onRemoveWebSearch ? (
            <button
              aria-label="Turn off web search"
              className={dismissClass}
              type="button"
              onClick={onRemoveWebSearch}
            >
              <XIcon className="size-3" />
            </button>
          ) : null}
        </span>
      ) : null}
      {attachments.map((attachment) => (
        <span
          key={attachment.id}
          className={cn(pillClass, 'max-w-56')}
          title={attachment.name}
        >
          <AttachmentIcon attachment={attachment} />
          <MiddleTruncate title="">{attachment.name}</MiddleTruncate>
          {attachment.id.startsWith('paste-') ? null : (
            <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
              {formatFileSize(attachment.sizeBytes)}
            </span>
          )}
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
  shortcutHint = false,
  state,
  onBehaviorChange,
  onEditLatest,
  onRemove,
  onSteerNow,
}: {
  className?: string;
  /** Shows the Enter / Cmd+Enter / Alt+Up hint while running; only for hosts that bind them. */
  shortcutHint?: boolean;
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
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <span
            className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40 data-[running=true]:animate-pulse data-[running=true]:bg-emerald-500"
            data-running={running}
          />
          <span className="truncate">{running ? 'Working' : 'Waiting'}</span>
        </span>
        <div
          aria-label="Follow-up behavior"
          className="inline-flex shrink-0 rounded-md border p-0.5"
          role="group"
        >
          {(['queue', 'steer'] as const).map((behavior) => (
            <button
              key={behavior}
              aria-pressed={state.followUpBehavior === behavior}
              className="h-5 rounded-sm px-1.5 text-xs font-medium text-muted-foreground capitalize aria-pressed:bg-muted aria-pressed:text-foreground"
              type="button"
              onClick={() => onBehaviorChange(behavior)}
            >
              {behavior}
            </button>
          ))}
        </div>
        {state.items.length > 0 ? (
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            <Button
              aria-label="Edit latest queued message"
              className="size-6"
              size="icon-xs"
              title="Edit latest queued message"
              type="button"
              variant="ghost"
              onClick={onEditLatest}
            >
              <PencilIcon />
            </Button>
            <Button
              className="h-6 px-2 text-xs"
              disabled={state.stopReachedRun}
              size="xs"
              type="button"
              variant="outline"
              onClick={onSteerNow}
            >
              <CornerDownRightIcon />
              {running ? 'Steer now' : 'Send now'}
            </Button>
          </div>
        ) : null}
      </div>
      {running && shortcutHint ? (
        <p
          className="truncate text-xs text-muted-foreground"
          data-slot="prompt-queue-hint"
        >
          Enter queue · {IS_APPLE ? '⌘↵' : 'Ctrl+↵'} steer ·{' '}
          {IS_APPLE ? '⌥↑' : 'Alt+↑'} edit
        </p>
      ) : null}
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
              <span className="text-xs text-foreground/75 tabular-nums">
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

type SpeechRecognitionResultLike = ArrayLike<{ transcript: string }> & {
  isFinal: boolean;
};

type ListenerOptions = { signal: AbortSignal };

type SpeechRecognitionResultEvent = {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  abort: () => void;
  addEventListener: {
    (type: 'end', listener: () => void, options: ListenerOptions): void;
    (
      type: 'error',
      listener: (event: { error?: string }) => void,
      options: ListenerOptions
    ): void;
    (
      type: 'result',
      listener: (event: SpeechRecognitionResultEvent) => void,
      options: ListenerOptions
    ): void;
  };
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const getSpeechRecognition = (): SpeechRecognitionConstructor | null => {
  if (typeof window === 'undefined') return null;

  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };

  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
};

/** Options for browser dictation with local dictionary cleanup. */
export type PromptDictationOptions = {
  aliases?: Readonly<Record<string, string>>;
  correctionCue?: string;
  lang?: string;
  terms?: readonly string[];
  onError?: (error: string) => void;
  onTranscript: (text: string) => void;
  /** Called when the browser has no `SpeechRecognition`. */
  onUnsupported?: () => void;
};

/** Dictation controller shared by `PromptVoiceButton` and `PromptToolsPalette`. */
export type PromptDictation = Readonly<{
  listening: boolean;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}>;

/**
 * Browser `SpeechRecognition` dictation. Each final phrase runs through
 * `correctSpeechTranscript` before `onTranscript`.
 */
export function usePromptDictation(
  options: PromptDictationOptions
): PromptDictation {
  const [listening, setListening] = React.useState(false);
  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  const listenersRef = React.useRef<AbortController | null>(null);
  const optionsRef = React.useRef(options);

  React.useLayoutEffect(() => {
    optionsRef.current = options;
  });

  React.useEffect(
    () => () => {
      listenersRef.current?.abort();
      recognitionRef.current?.abort();
    },
    []
  );

  const stop = React.useCallback(() => recognitionRef.current?.stop(), []);

  const start = React.useCallback(() => {
    if (recognitionRef.current) return;

    const Recognition = getSpeechRecognition();

    if (!Recognition) {
      optionsRef.current.onUnsupported?.();

      return;
    }

    const recognition = new Recognition();
    const listeners = new AbortController();
    const { signal } = listeners;

    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang =
      optionsRef.current.lang ??
      (typeof navigator === 'undefined' ? 'en-US' : navigator.language);
    recognition.addEventListener(
      'result',
      (event) => {
        let transcript = '';

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];

          if (result?.isFinal) transcript += result[0]?.transcript ?? '';
        }

        const { aliases, correctionCue, terms, onTranscript } =
          optionsRef.current;
        const text = correctSpeechTranscript(transcript.trim(), {
          aliases,
          correctionCue,
          projectTerms: terms,
        }).text.trim();

        if (text) onTranscript(text);
      },
      { signal }
    );
    recognition.addEventListener(
      'error',
      (event) => {
        if (event.error && event.error !== 'aborted') {
          optionsRef.current.onError?.(event.error);
        }
      },
      { signal }
    );
    recognition.addEventListener(
      'end',
      () => {
        listeners.abort();
        recognitionRef.current = null;
        listenersRef.current = null;
        setListening(false);
      },
      { signal }
    );

    try {
      recognition.start();
      recognitionRef.current = recognition;
      listenersRef.current = listeners;
      setListening(true);
    } catch {
      listeners.abort();
      optionsRef.current.onUnsupported?.();
    }
  }, []);

  return {
    listening,
    start,
    stop,
    toggle: listening ? stop : start,
  };
}

const IDLE_DICTATION_OPTIONS: PromptDictationOptions = {
  onTranscript: () => {},
};

/**
 * Compact mic button for browser dictation. Pass `dictation` to share one
 * controller with `PromptToolsPalette`; otherwise it owns its own.
 */
export function PromptVoiceButton({
  className,
  dictation,
  ...options
}: Partial<PromptDictationOptions> & {
  className?: string;
  dictation?: PromptDictation;
}) {
  const own = usePromptDictation(
    dictation || !options.onTranscript
      ? IDLE_DICTATION_OPTIONS
      : (options as PromptDictationOptions)
  );
  const { listening, toggle } = dictation ?? own;
  const label = listening ? 'Stop dictation' : 'Dictate';

  return (
    <Button
      aria-label={label}
      aria-pressed={listening}
      className={cn(
        'relative size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground',
        listening &&
          'bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive',
        className
      )}
      data-slot="prompt-voice-button"
      data-state={listening ? 'listening' : 'idle'}
      size="icon-sm"
      title={label}
      type="button"
      variant="ghost"
      onClick={toggle}
    >
      <MicIcon className="size-3.5" />
      {listening ? (
        <span
          aria-hidden
          className="absolute end-1 top-1 size-1.5 animate-pulse rounded-full bg-destructive"
        />
      ) : null}
    </Button>
  );
}

/** Extra host tool shown in `PromptToolsPalette`. */
export type PromptToolsPaletteItem = {
  badge?: React.ReactNode;
  description?: string;
  icon?: React.ReactNode;
  id: string;
  label: string;
  onSelect: () => void;
};

const paletteItemClass =
  'group/item flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent focus-visible:bg-accent aria-checked:text-foreground';

const paletteIconClass =
  'flex size-4 shrink-0 items-center justify-center text-muted-foreground group-hover/item:text-foreground/75 group-focus-visible/item:text-foreground/75 [&_svg]:size-4';

const kbdClass =
  'ms-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border bg-muted px-1 font-mono text-xs text-foreground/75';

const moveMenuFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')
  );
  const index = items.indexOf(document.activeElement as HTMLElement);
  const step = event.key === 'ArrowDown' ? 1 : -1;

  event.preventDefault();
  items.at((index + step) % items.length)?.focus();
};

/** The composer `+` menu: attach files, web search, skills, host tools, voice. */
export function PromptToolsPalette({
  accept = PROMPT_FILE_ACCEPT,
  className,
  disabled,
  extraItems,
  voiceListening = false,
  webSearch,
  onAddFiles,
  onInsertSkill,
  onVoiceClick,
  onWebSearchChange,
}: {
  accept?: string;
  className?: string;
  disabled?: boolean;
  extraItems?: readonly PromptToolsPaletteItem[];
  voiceListening?: boolean;
  webSearch: boolean;
  onAddFiles: (files: readonly File[]) => void;
  onInsertSkill?: () => void;
  onVoiceClick?: () => void;
  onWebSearchChange: (next: boolean) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  // Focus-moving actions wait a frame so the popover's focus restore runs first.
  const run = (action: () => void, deferred = true) => {
    setOpen(false);
    if (deferred) requestAnimationFrame(action);
    else action();
  };

  return (
    <>
      <input
        ref={inputRef}
        accept={accept}
        aria-hidden
        className="hidden"
        data-slot="prompt-tools-file-input"
        multiple
        tabIndex={-1}
        type="file"
        onChange={(event) => {
          const { files } = event.currentTarget;

          if (files && files.length > 0) onAddFiles(Array.from(files));
          event.currentTarget.value = '';
        }}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            aria-label="Add files and tools"
            className={cn(
              'size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground',
              className
            )}
            data-slot="prompt-tools-trigger"
            disabled={disabled}
            size="icon-sm"
            title="Add files and tools"
            type="button"
            variant="ghost"
          >
            <PlusIcon className="size-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 gap-0 p-1.5" side="top">
          <div
            aria-label="Add files and tools"
            className="flex flex-col gap-0.5"
            data-slot="prompt-tools-palette"
            role="menu"
            tabIndex={-1}
            onKeyDown={moveMenuFocus}
          >
            <button
              className={paletteItemClass}
              role="menuitem"
              type="button"
              onClick={() => run(() => inputRef.current?.click(), false)}
            >
              <span className={paletteIconClass}>
                <PaperclipIcon />
              </span>
              Attach files, images & PDFs
            </button>
            <button
              aria-checked={webSearch}
              className={paletteItemClass}
              role="menuitemcheckbox"
              type="button"
              onClick={() => run(() => onWebSearchChange(!webSearch), false)}
            >
              <span className={paletteIconClass}>
                <GlobeIcon />
              </span>
              Web search
              {webSearch ? (
                <CheckIcon className="ms-auto size-3.5 shrink-0" />
              ) : null}
            </button>
            {onInsertSkill ? (
              <button
                className={paletteItemClass}
                role="menuitem"
                type="button"
                onClick={() => run(onInsertSkill)}
              >
                <span className={paletteIconClass}>
                  <ZapIcon />
                </span>
                Insert skill
                <kbd className={kbdClass}>$</kbd>
              </button>
            ) : null}
            {extraItems && extraItems.length > 0 ? (
              <div aria-hidden className="my-1 h-px bg-border" />
            ) : null}
            {extraItems?.map((item) => (
              <button
                key={item.id}
                className={cn(
                  paletteItemClass,
                  item.description && 'items-start'
                )}
                role="menuitem"
                type="button"
                onClick={() => run(item.onSelect)}
              >
                <span
                  className={cn(paletteIconClass, item.description && 'mt-0.5')}
                >
                  {item.icon}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{item.label}</span>
                  {item.description ? (
                    <span className="line-clamp-2 text-xs leading-snug text-muted-foreground group-hover/item:text-foreground/75 group-focus-visible/item:text-foreground/75">
                      {item.description}
                    </span>
                  ) : null}
                </span>
                {item.badge}
              </button>
            ))}
            {onVoiceClick ? (
              <>
                <div aria-hidden className="my-1 h-px bg-border" />
                <button
                  aria-checked={voiceListening}
                  className={paletteItemClass}
                  role="menuitemcheckbox"
                  type="button"
                  onClick={() => run(onVoiceClick, false)}
                >
                  <span className={paletteIconClass}>
                    <MicIcon />
                  </span>
                  {voiceListening ? 'Stop dictation' : 'Voice dictation'}
                  {voiceListening ? (
                    <span
                      aria-hidden
                      className="ms-auto size-1.5 shrink-0 animate-pulse rounded-full bg-destructive"
                    />
                  ) : null}
                </button>
              </>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </>
  );
}

/** A model offered by `PromptModelEffortPicker`. */
export type PromptModelOption = {
  id: string;
  label: string;
  provider?: string;
  /** Trigger label; defaults to `label`. */
  shortLabel?: string;
};

/** A reasoning effort offered by `PromptModelEffortPicker`. */
export type PromptEffortOption = {
  description?: string;
  id: string;
  label: string;
  /** Trigger label; defaults to `label`, with `Medium` shown as `Med`. */
  shortLabel?: string;
};

const effortShortLabel = (option: PromptEffortOption) =>
  option.shortLabel ?? (option.label === 'Medium' ? 'Med' : option.label);

/** One compact button for model plus reasoning effort, opening a popover. */
export function PromptModelEffortPicker({
  className,
  effort,
  efforts,
  modelId,
  models,
  onEffortChange,
  onModelChange,
}: {
  className?: string;
  effort?: string;
  efforts?: readonly PromptEffortOption[];
  modelId: string;
  models: readonly PromptModelOption[];
  onEffortChange?: (effort: string) => void;
  onModelChange: (modelId: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const model = models.find((item) => item.id === modelId);
  const effortOption = efforts?.find((item) => item.id === effort);
  const modelLabel = model?.shortLabel ?? model?.label ?? modelId;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label={`Model: ${model?.label ?? modelId}${
            effortOption ? `, ${effortOption.label} effort` : ''
          }`}
          className={cn(
            'group h-7 max-w-[132px] min-w-0 gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground',
            className
          )}
          data-slot="prompt-model-effort-trigger"
          size="sm"
          type="button"
          variant="ghost"
        >
          <span className="truncate">{modelLabel}</span>
          {effortOption ? (
            <span className="shrink-0 text-muted-foreground group-hover:text-foreground">
              {effortShortLabel(effortOption)}
            </span>
          ) : null}
          <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 gap-0 p-1.5" side="top">
        <div
          aria-label="Model"
          className="flex flex-col gap-0.5"
          data-slot="prompt-model-list"
          role="radiogroup"
        >
          {models.map((option) => {
            const checked = option.id === modelId;

            return (
              <button
                key={option.id}
                aria-checked={checked}
                className={cn(paletteItemClass, checked && 'bg-muted')}
                role="radio"
                type="button"
                onClick={() => {
                  onModelChange(option.id);
                  if (!efforts) setOpen(false);
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{option.label}</span>
                  {option.provider && option.provider !== option.label ? (
                    <span className="truncate text-xs text-muted-foreground group-hover/item:text-foreground/75 group-focus-visible/item:text-foreground/75 group-aria-checked/item:text-foreground/75">
                      {option.provider}
                    </span>
                  ) : null}
                </span>
                {checked ? <CheckIcon className="size-3.5 shrink-0" /> : null}
              </button>
            );
          })}
        </div>
        {efforts && efforts.length > 0 ? (
          <div
            className="mt-1.5 flex flex-col gap-1.5 border-t px-1 pt-2 pb-0.5"
            data-slot="prompt-effort-picker"
          >
            <span className="text-xs font-medium text-muted-foreground">
              Reasoning effort
            </span>
            <div
              aria-label="Reasoning effort"
              className="grid rounded-md border p-0.5"
              role="radiogroup"
              style={{
                gridTemplateColumns: `repeat(${efforts.length}, minmax(0, 1fr))`,
              }}
            >
              {efforts.map((option) => (
                <button
                  key={option.id}
                  aria-checked={option.id === effort}
                  className="h-6 truncate rounded-sm px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-checked:bg-muted aria-checked:text-foreground"
                  role="radio"
                  type="button"
                  onClick={() => onEffortChange?.(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {effortOption?.description ? (
              <span className="text-xs text-muted-foreground">
                {effortOption.description}
              </span>
            ) : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
