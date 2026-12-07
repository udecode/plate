'use client';

import {
  type EmojiPickerListCategoryHeaderProps,
  type EmojiPickerListEmojiProps,
  type EmojiPickerListRowProps,
  EmojiPicker as EmojiPickerPrimitive,
} from 'frimousse';
import * as React from 'react';

import { cn } from '@/lib/utils';

import type {
  CreateSinkKit,
  SinkEmojiDataModule,
  SinkEmojiPick,
} from './create-sink-types';
import { IconPlaceholder } from './icon-placeholder';

const EMOJI_COLUMNS = 10;

function EmojiPickerRow({ children, ...props }: EmojiPickerListRowProps) {
  return (
    <div
      {...props}
      className="flex w-full scroll-my-1 justify-between px-2"
      data-slot="emoji-picker-row"
    >
      {children}
    </div>
  );
}

function EmojiPickerEmoji({
  className,
  emoji,
  ...props
}: EmojiPickerListEmojiProps) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'flex size-8 items-center justify-center rounded-sm text-lg data-active:bg-accent',
        className
      )}
      data-slot="emoji-picker-emoji"
    >
      {emoji.emoji}
    </button>
  );
}

function EmojiPickerCategoryHeader({
  category,
  ...props
}: EmojiPickerListCategoryHeaderProps) {
  return (
    <div
      {...props}
      className="bg-popover px-3 pt-3 pb-1.5 text-xs leading-none text-muted-foreground"
      data-slot="emoji-picker-category-header"
    >
      {category.label}
    </div>
  );
}

export default function EmojiPickerCard({
  kit,
  onPickEmoji,
}: {
  kit: CreateSinkKit;
  onPickEmoji: (pick: SinkEmojiPick) => void;
}) {
  const [emojiData, setEmojiData] = React.useState<SinkEmojiDataModule | null>(
    null
  );

  React.useEffect(() => {
    let active = true;

    void kit.loadEmojiData().then((loaded) => {
      if (active) setEmojiData(loaded);
    });

    return () => {
      active = false;
    };
  }, [kit]);

  if (!emojiData) {
    return (
      <div
        className="cn-popover-content cn-menu-target flex h-80 w-full items-center justify-center rounded-xl border bg-popover text-muted-foreground shadow-sm"
        data-menu-translucent=""
        data-slot="sink-emoji-picker"
      />
    );
  }

  return (
    <EmojiPickerCardLoaded emojiData={emojiData} onPickEmoji={onPickEmoji} />
  );
}

function EmojiPickerCardLoaded({
  emojiData,
  onPickEmoji,
}: {
  emojiData: SinkEmojiDataModule;
  onPickEmoji: (pick: SinkEmojiPick) => void;
}) {
  const { resolveEmojiData, useEmojiSearch } = emojiData;
  const [search, setSearch] = React.useState('');
  const [active, setActive] = React.useState(0);
  const [lastPicked, setLastPicked] = React.useState<SinkEmojiPick | null>(
    null
  );
  const { results, status } = useEmojiSearch(search);

  const select = (pick: SinkEmojiPick) => {
    setLastPicked(pick);
    onPickEmoji(pick);
  };

  return (
    <div
      className="cn-popover-content cn-menu-target flex h-80 w-full flex-col overflow-hidden rounded-xl border bg-popover p-0 text-popover-foreground shadow-sm"
      data-menu-translucent=""
      data-slot="sink-emoji-picker"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <IconPlaceholder
          className="size-4 shrink-0 opacity-50"
          hugeicons="SearchIcon"
          lucide="SearchIcon"
          phosphor="MagnifyingGlassIcon"
          remixicon="RiSearchLine"
          tabler="IconSearch"
        />
        <input
          aria-label="Search emoji"
          className="flex h-9 w-full bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
          onChange={(event) => {
            setSearch(event.target.value);
            setActive(0);
          }}
          placeholder="Search emoji..."
          value={search}
        />
        {lastPicked && (
          <span className="cn-badge cn-badge-variant-secondary shrink-0">
            {lastPicked.emoji}
          </span>
        )}
      </div>

      {status === 'failed' ? (
        <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
          Emoji catalog unavailable
        </div>
      ) : search ? (
        results.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            No emoji found.
          </div>
        ) : (
          <div
            aria-label="Emoji results"
            className="grid min-h-0 flex-1 auto-rows-min overflow-y-auto p-1"
            role="listbox"
            style={{
              gridTemplateColumns: `repeat(${EMOJI_COLUMNS}, minmax(0, 1fr))`,
            }}
          >
            {results.slice(0, 54).map((result, index) => (
              <button
                key={result.emoji}
                aria-label={result.label}
                aria-selected={index === active}
                className="flex size-8 items-center justify-center rounded-sm text-lg data-active:bg-accent"
                data-active={index === active ? '' : undefined}
                onClick={() => select(result)}
                onMouseEnter={() => setActive(index)}
                role="option"
                type="button"
              >
                {result.emoji}
              </button>
            ))}
          </div>
        )
      ) : status === 'ready' ? (
        <EmojiPickerPrimitive.Root
          className="isolate flex min-h-0 flex-1 flex-col"
          columns={EMOJI_COLUMNS}
          onEmojiSelect={select}
          resolveEmojiData={resolveEmojiData}
        >
          <EmojiPickerPrimitive.Viewport
            className="relative flex-1 outline-hidden"
            data-slot="emoji-picker-viewport"
          >
            <EmojiPickerPrimitive.Loading className="absolute inset-0 flex items-center justify-center text-muted-foreground">
              <IconPlaceholder
                className="size-4 animate-spin"
                hugeicons="Loading03Icon"
                lucide="LoaderIcon"
                phosphor="SpinnerIcon"
                remixicon="RiLoader4Line"
                tabler="IconLoader"
              />
            </EmojiPickerPrimitive.Loading>
            <EmojiPickerPrimitive.List
              className="pb-1 select-none"
              components={{
                CategoryHeader: EmojiPickerCategoryHeader,
                Emoji: EmojiPickerEmoji,
                Row: EmojiPickerRow,
              }}
            />
          </EmojiPickerPrimitive.Viewport>
          <EmojiPickerPrimitive.ActiveEmoji>
            {({ emoji }) => (
              <div className="flex h-10 w-full shrink-0 items-center gap-1.5 border-t px-2.5 text-xs">
                {emoji ? (
                  <>
                    <span className="text-base">{emoji.emoji}</span>
                    <span className="truncate text-secondary-foreground">
                      {emoji.label}
                    </span>
                  </>
                ) : (
                  <span className="truncate text-muted-foreground">
                    Click an emoji to insert into document...
                  </span>
                )}
              </div>
            )}
          </EmojiPickerPrimitive.ActiveEmoji>
        </EmojiPickerPrimitive.Root>
      ) : (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          <IconPlaceholder
            className="size-4 animate-spin"
            hugeicons="Loading03Icon"
            lucide="LoaderIcon"
            phosphor="SpinnerIcon"
            remixicon="RiLoader4Line"
            tabler="IconLoader"
          />
        </div>
      )}
    </div>
  );
}
