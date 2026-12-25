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
  type PromptCite,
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

import type {
  PromptChatMessage,
  PromptContextItem,
} from './prompt-composer-defaults';

function renderContextIcon(icon: PromptContextItem['icon']) {
  if (icon === 'code') {
    return <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (icon === 'quote') {
    return <QuoteIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }

  return <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function formatReplyCite(cite: PromptCite, maxLength = 64) {
  const raw = (cite.comment?.trim() || cite.text).replace(/\s+/g, ' ').trim();
  if (raw.length <= maxLength) return raw;

  const slice = raw.slice(0, maxLength);
  const lastSpace = slice.lastIndexOf(' ');
  const cut =
    lastSpace >= Math.floor(maxLength * 0.5)
      ? slice.slice(0, lastSpace)
      : slice;

  return `${cut.replace(/[,.;:\s]+$/, '')}…`;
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
  sentMessages,
  sources,
}: {
  contextItems: readonly PromptContextItem[];
  draftFiles: readonly File[];
  draftText: string;
  initialFiles: readonly File[];
  initialValue: string;
  items?: readonly PromptEditorItem[];
  sentMessages: readonly PromptChatMessage[];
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

  const activeTexts = [draftText, ...sentMessages.map((msg) => msg.text)];
  const activeMentionMap = new Map<
    string,
    { label: string; ref: string; title: string }
  >();
  let activeHasCite = false;

  for (const currentText of activeTexts) {
    for (const part of parsePromptMessage(currentText)) {
      if (part.type === 'cite') {
        activeHasCite = true;
      } else if (part.type === 'mention' && part.kind !== 'skill') {
        const label = part.label || part.ref;
        const title = `${promptChipPrefix(part.kind)}${label}`;
        if (!activeMentionMap.has(title)) {
          activeMentionMap.set(title, { label, ref: part.ref, title });
        }
      }
    }
  }

  const activeFilesMap = new Map<string, { name: string; size?: number }>();
  for (const file of draftFiles) {
    if (!activeFilesMap.has(file.name)) {
      activeFilesMap.set(file.name, { name: file.name, size: file.size });
    }
  }
  for (const msg of sentMessages) {
    for (const filename of msg.attachments ?? []) {
      if (!activeFilesMap.has(filename)) {
        activeFilesMap.set(filename, { name: filename });
      }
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

/** Desktop context rail and mobile context sheet paired with `PromptComposer`. */
export function PromptContextPanels({
  contextFooter,
  contextOpen,
  contextSheetOpen,
  contextTitle,
  items,
  onCloseDesktop,
  onSheetOpenChange,
}: {
  contextFooter?: React.ReactNode;
  contextOpen: boolean;
  contextSheetOpen: boolean;
  contextTitle: string;
  items: readonly PromptContextItem[];
  onCloseDesktop: () => void;
  onSheetOpenChange: (open: boolean) => void;
}) {
  const cards = (
    <>
      {items.length > 0 ? (
        items.map((item) => <ContextCard key={item.id} item={item} />)
      ) : (
        <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
          No files or quotes in context yet.
        </p>
      )}
      {contextFooter}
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
          <SheetHeader className="flex-row items-center justify-between border-b px-4 py-2.5">
            <SheetTitle className="text-sm">{contextTitle}</SheetTitle>
            <SheetDescription className="sr-only">
              Files, citations, and attachments the prompt will send.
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
