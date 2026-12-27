'use client';

import { cn } from 'cn';
import {
  FileCodeIcon,
  FileTextIcon,
  PanelRightIcon,
  QuoteIcon,
  XIcon,
} from 'lucide-react';
import {
  parsePromptMessage,
  promptChipPrefix,
  type PromptEditorItem,
} from 'platejs/ai/prompt';
import * as React from 'react';

import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import type { PromptContextSource } from '@/registry/components/editor/prompt-editor';

import type { PromptContextItem } from './prompt-composer-defaults';

function renderContextIcon(icon: PromptContextItem['icon']) {
  if (icon === 'code') {
    return <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (icon === 'quote') {
    return <QuoteIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }

  return <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

function formatAttachmentSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function resolveActiveContextItems({
  contextItems,
  draftFiles,
  draftText,
  initialFiles,
  initialValue,
  items,
  sources,
}: {
  contextItems: readonly PromptContextItem[];
  draftFiles: readonly File[];
  draftText: string;
  initialFiles: readonly File[];
  initialValue: string;
  items?: readonly PromptEditorItem[];
  sources?: readonly PromptContextSource[];
}): readonly PromptContextItem[] {
  if (contextItems.length === 0) return [];

  const initialParts = parsePromptMessage(initialValue);
  const initialMentionTitles = new Set(
    initialParts
      .filter((part) => part.type === 'mention' && part.kind !== 'skill')
      .map((part) =>
        part.type === 'mention'
          ? `${promptChipPrefix(part.kind)}${part.label || part.ref}`
          : ''
      )
  );
  const initialHasCite = initialParts.some((part) => part.type === 'cite');
  const initialFileNames = new Set(initialFiles.map((file) => file.name));

  const activeMentionMap = new Map<
    string,
    { label: string; ref: string; title: string }
  >();
  const activeCites: string[] = [];

  for (const part of parsePromptMessage(draftText)) {
    if (part.type === 'cite') {
      activeCites.push(part.cite.text);
    } else if (part.type === 'mention' && part.kind !== 'skill') {
      const label = part.label || part.ref;
      const title = `${promptChipPrefix(part.kind)}${label}`;
      if (!activeMentionMap.has(title)) {
        activeMentionMap.set(title, { label, ref: part.ref, title });
      }
    }
  }

  const activeHasCite = activeCites.length > 0;

  const activeFilesMap = new Map<string, { name: string; size?: number }>();
  for (const file of draftFiles) {
    if (!activeFilesMap.has(file.name)) {
      activeFilesMap.set(file.name, { name: file.name, size: file.size });
    }
  }

  const keptItems = contextItems.filter((item) => {
    if (item.icon === 'quote' && initialHasCite) return activeHasCite;
    if (initialMentionTitles.has(item.title)) {
      return activeMentionMap.has(item.title);
    }
    if (initialFileNames.has(item.title)) {
      return activeFilesMap.has(item.title);
    }

    return true;
  });

  const coveredTitles = new Set(keptItems.map((item) => item.title));
  const dynamicItems: PromptContextItem[] = [];

  if (activeHasCite && !keptItems.some((item) => item.icon === 'quote')) {
    dynamicItems.push({
      content: activeCites[0],
      icon: 'quote',
      id: 'cite:draft',
      title: 'Cited reply',
    });
  }

  for (const mention of activeMentionMap.values()) {
    if (coveredTitles.has(mention.title)) continue;
    let matchedGroup: string | undefined;
    let matchedDescription: string | undefined;

    for (const entry of items ?? []) {
      if (entry.ref === mention.ref || entry.label === mention.label) {
        matchedGroup = entry.group;
        matchedDescription = entry.description;
        break;
      }
    }

    if (!matchedDescription && sources) {
      for (const source of sources) {
        const entry = source.items?.find(
          (candidate) =>
            candidate.ref === mention.ref || candidate.label === mention.label
        );
        if (entry) {
          matchedGroup = source.label;
          matchedDescription = entry.description;
          break;
        }
      }
    }

    dynamicItems.push({
      badge: matchedGroup,
      content: matchedDescription ?? mention.ref,
      icon: 'file',
      id: `mention:${mention.ref}`,
      title: mention.title,
    });
    coveredTitles.add(mention.title);
  }

  for (const file of activeFilesMap.values()) {
    if (coveredTitles.has(file.name)) continue;
    dynamicItems.push({
      badge:
        file.size !== undefined ? formatAttachmentSize(file.size) : undefined,
      content: 'Attached to this prompt.',
      icon: 'file',
      id: `file:${file.name}`,
      title: file.name,
    });
    coveredTitles.add(file.name);
  }

  return [...keptItems, ...dynamicItems];
}

/** Shows draft context while composing, falling back to the last sent prompt's context so the rail stays consistent with the chat. */
export function resolveDisplayedPromptContext({
  contextItems,
  contextTitle,
  draftFiles,
  draftText,
  initialFiles,
  initialValue,
  items,
  lastSent,
  sources,
}: {
  contextItems: readonly PromptContextItem[];
  contextTitle: string;
  draftFiles: readonly File[];
  draftText: string;
  initialFiles: readonly File[];
  initialValue: string;
  items?: readonly PromptEditorItem[];
  lastSent: { files: readonly File[]; text: string } | null;
  sources?: readonly PromptContextSource[];
}) {
  const draftContextItems = resolveActiveContextItems({
    contextItems,
    draftFiles,
    draftText,
    initialFiles,
    initialValue,
    items,
    sources,
  });
  const lastSentContextItems = lastSent
    ? resolveActiveContextItems({
        contextItems,
        draftFiles: lastSent.files,
        draftText: lastSent.text,
        initialFiles,
        initialValue,
        items,
        sources,
      })
    : [];
  const showingLastSent =
    draftContextItems.length === 0 && lastSentContextItems.length > 0;
  const activeContextItems = showingLastSent
    ? lastSentContextItems
    : draftContextItems;
  const sourceText = showingLastSent ? (lastSent?.text ?? '') : draftText;
  const hasActiveSkill = parsePromptMessage(sourceText).some(
    (part) => part.type === 'mention' && part.kind === 'skill'
  );

  return {
    description: showingLastSent
      ? 'Files, citations, and attachments used in the last prompt.'
      : 'Files, citations, and attachments the prompt will send.',
    hasActiveSkill,
    items: activeContextItems,
    showingLastSent,
    title: showingLastSent ? 'Used in last prompt' : contextTitle,
  };
}

export function ContextCard({ item }: { item: PromptContextItem }) {
  return (
    <section
      className="flex min-w-0 shrink-0 flex-col overflow-hidden rounded-lg border bg-background"
      data-slot="prompt-context-item"
    >
      <header className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 text-xs font-medium">
        {renderContextIcon(item.icon)}
        <span className={cn('flex min-w-0', item.mono && 'font-mono')}>
          <MiddleTruncate>{item.title}</MiddleTruncate>
        </span>
        {item.badge ? (
          <span className="ms-auto shrink-0 font-normal text-muted-foreground tabular-nums">
            {item.badge}
          </span>
        ) : null}
      </header>
      {item.icon === 'code' ? (
        <pre className="overflow-x-auto bg-muted/40 px-3 py-2 font-mono text-xs leading-[1.55] text-foreground/90">
          {item.content}
        </pre>
      ) : item.icon === 'quote' ? (
        <blockquote className="mx-3 my-2 border-s-2 border-foreground/30 ps-2.5 text-[13px] leading-5 text-muted-foreground">
          {item.content}
        </blockquote>
      ) : (
        <div className="px-3 py-2 text-[13px] leading-6">{item.content}</div>
      )}
    </section>
  );
}

/** Toolbar trigger for opening the desktop context rail or mobile context sheet. */
export function PromptContextTrigger({
  contextOpen,
  itemCount,
  onOpenDesktop,
  onOpenSheet,
  showingLastSent,
}: {
  contextOpen: boolean;
  itemCount: number;
  onOpenDesktop: () => void;
  onOpenSheet: () => void;
  showingLastSent: boolean;
}) {
  return (
    <button
      aria-label={
        itemCount > 0
          ? showingLastSent
            ? `Show context used in last prompt (${itemCount})`
            : `Show context (${itemCount})`
          : 'Show context'
      }
      className={cn(
        'extend-touch-target inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border bg-background px-2 text-xs font-medium transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none max-sm:h-9 max-sm:px-3 pointer-coarse:h-9 pointer-coarse:px-3',
        showingLastSent || itemCount === 0
          ? 'text-muted-foreground hover:text-foreground'
          : 'text-foreground',
        contextOpen && 'lg:hidden'
      )}
      data-slot="prompt-context-trigger"
      title={showingLastSent ? 'Used in last prompt' : undefined}
      type="button"
      onClick={() => {
        if (window.matchMedia('(min-width: 64rem)').matches) {
          onOpenDesktop();
        } else {
          onOpenSheet();
        }
      }}
    >
      <FileTextIcon className="size-3.5 text-muted-foreground" />
      {showingLastSent ? 'Last context' : 'Context'}
      {itemCount > 0 ? (
        <span className="text-muted-foreground tabular-nums">{itemCount}</span>
      ) : null}
    </button>
  );
}

/** Desktop context rail and mobile context sheet paired with `PromptComposer`. */
export function PromptContextPanels({
  contextDescription = 'Files, citations, and attachments the prompt will send.',
  contextFooter,
  contextOpen,
  contextSheetOpen,
  contextTitle,
  hasActiveSkill = true,
  items,
  onCloseDesktop,
  onSheetOpenChange,
}: {
  contextDescription?: string;
  contextFooter?: React.ReactNode;
  contextOpen: boolean;
  contextSheetOpen: boolean;
  contextTitle: string;
  hasActiveSkill?: boolean;
  items: readonly PromptContextItem[];
  onCloseDesktop: () => void;
  onSheetOpenChange: (open: boolean) => void;
}) {
  const footer = hasActiveSkill ? (
    contextFooter
  ) : (
    <p className="text-xs leading-5 text-pretty text-muted-foreground">
      Type <span className="font-mono text-foreground">@</span> for files,{' '}
      <span className="font-mono text-foreground">/</span> for commands,{' '}
      <span className="font-mono text-foreground">$</span> for skills, or paste
      a long log to attach it.
    </p>
  );

  const cards = (
    <>
      {items.length > 0 ? (
        <>
          {items.map((item) => (
            <ContextCard key={item.id} item={item} />
          ))}
          {footer}
        </>
      ) : (
        <p className="rounded-lg border border-dashed px-3 py-2.5 text-xs leading-5 text-pretty text-muted-foreground">
          No files or quotes in context. Type{' '}
          <span className="font-mono text-foreground">@</span> for files,{' '}
          <span className="font-mono text-foreground">/</span> for commands,{' '}
          <span className="font-mono text-foreground">$</span> for skills, or
          attach a file.
        </p>
      )}
    </>
  );

  return (
    <>
      {contextOpen ? (
        <aside
          aria-label="Prompt context"
          className="hidden min-h-0 w-[21rem] shrink-0 flex-col gap-2.5 overflow-y-auto overscroll-contain border-l bg-muted/25 p-3.5 lg:flex dark:bg-muted/15"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {contextTitle}
            </p>
            <button
              aria-label="Hide context"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
              title="Hide context"
              type="button"
              onClick={onCloseDesktop}
            >
              <PanelRightIcon className="size-4" />
            </button>
          </div>
          {cards}
        </aside>
      ) : null}

      <Sheet open={contextSheetOpen} onOpenChange={onSheetOpenChange}>
        <SheetContent
          className="max-h-[78dvh] gap-0 rounded-t-2xl p-0 pb-[max(1rem,env(safe-area-inset-bottom))]"
          showCloseButton={false}
          side="bottom"
        >
          <SheetHeader className="flex-row items-center justify-between border-b px-3.5 py-2.5">
            <SheetTitle className="text-sm">{contextTitle}</SheetTitle>
            <SheetDescription className="sr-only">
              {contextDescription}
            </SheetDescription>
            <SheetClose
              aria-label="Close context"
              className="extend-touch-target inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
            >
              <XIcon className="size-4" />
            </SheetClose>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-3.5">
            {cards}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
