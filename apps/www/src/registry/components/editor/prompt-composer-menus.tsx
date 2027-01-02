'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  GlobeIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  ZapIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

import { PROMPT_FILE_ACCEPT } from './prompt-composer-bar';

/** Extra host tool shown in `PromptToolsPalette`. */
export type PromptToolsPaletteItem = {
  badge?: React.ReactNode;
  description?: string;
  icon?: React.ReactNode;
  id: string;
  label: string;
  onSelect: () => void;
};

const modelItemClass =
  'group/item flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent focus-visible:bg-accent aria-checked:text-foreground';

const paletteIconClass =
  'flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4';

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
  const inputRef = React.useRef<HTMLInputElement>(null);
  const pendingActionRef = React.useRef<(() => void) | null>(null);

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
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger>
          <Button
            aria-label="Add files and tools"
            className={cn(
              'extend-touch-target size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground',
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
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label="Add files and tools"
          className="w-64 p-1.5"
          data-slot="prompt-tools-palette"
          side="top"
          sideOffset={8}
          onFinalFocus={(event) => {
            const action = pendingActionRef.current;

            if (!action) return;

            event.preventDefault();
            pendingActionRef.current = null;
            action();
          }}
        >
          <DropdownMenuItem onSelect={() => inputRef.current?.click()}>
            <PaperclipIcon />
            Attach files, images & PDFs
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem
            checked={webSearch}
            onSelect={() => onWebSearchChange(!webSearch)}
          >
            <GlobeIcon />
            Web search
          </DropdownMenuCheckboxItem>
          {onInsertSkill ? (
            <DropdownMenuItem
              onSelect={() => {
                pendingActionRef.current = onInsertSkill;
              }}
            >
              <ZapIcon />
              Insert skill
              <DropdownMenuShortcut>$</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
          {extraItems && extraItems.length > 0 ? (
            <DropdownMenuSeparator />
          ) : null}
          {extraItems?.map((item) => (
            <DropdownMenuItem
              key={item.id}
              className={cn(item.description && 'items-start')}
              onSelect={() => {
                pendingActionRef.current = item.onSelect;
              }}
            >
              {item.icon ? (
                <span
                  className={cn(paletteIconClass, item.description && 'mt-0.5')}
                >
                  {item.icon}
                </span>
              ) : null}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{item.label}</span>
                {item.description ? (
                  <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                    {item.description}
                  </span>
                ) : null}
              </span>
              {item.badge}
            </DropdownMenuItem>
          ))}
          {onVoiceClick ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={voiceListening}
                onSelect={() => onVoiceClick()}
              >
                <MicIcon />
                {voiceListening ? 'Stop dictation' : 'Voice dictation'}
              </DropdownMenuCheckboxItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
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
      <PopoverTrigger
        render={
          <Button
            aria-label={`Model: ${model?.label ?? modelId}${
              effortOption ? `, ${effortOption.label} effort` : ''
            }`}
            className={cn(
              'group extend-touch-target h-7 max-w-[132px] min-w-0 gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground',
              className
            )}
            data-slot="prompt-model-effort-trigger"
            size="sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <span className="truncate">{modelLabel}</span>
        {effortOption ? (
          <span className="shrink-0 text-muted-foreground group-hover:text-foreground">
            {effortShortLabel(effortOption)}
          </span>
        ) : null}
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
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
                className={cn(modelItemClass, checked && 'bg-muted')}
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
                  className="extend-touch-target h-6 truncate rounded-sm px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-checked:bg-muted aria-checked:text-foreground"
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
