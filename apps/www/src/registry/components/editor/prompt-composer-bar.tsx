'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  ChevronDownIcon,
  FileCodeIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  PinIcon,
  XIcon,
} from 'lucide-react';
import {
  extractPromptSlots,
  type PromptSlotSpec,
  type PromptStashAttachment,
  type PromptStashEntry,
  stripPromptTokens,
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

import type { PromptSkill } from './prompt-editor';

const EMPTY_NAMES: readonly string[] = [];
// Radio items need a non-empty value, so the unset choice maps to this.
const EMPTY_OPTION = '__empty__';
const CODE_FILE =
  /\.(?:md|mdx|json|jsonc|csv|tsv|ya?ml|toml|xml|html?|css|scss|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|sql|graphql)$/i;
const CODE_MIME =
  /(?:json|csv|markdown|xml|yaml|javascript|typescript|x-sh|sql|html|css)/;

/** Default `accept` for composer file pickers: images, PDFs, text and code. */
export const PROMPT_FILE_ACCEPT =
  'image/*,application/pdf,text/*,.md,.mdx,.json,.csv,.tsv,.yaml,.yml,.toml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.cpp,.h,.sh,.sql';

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
          data-filename={attachment.name}
          data-slot="attachment"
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
