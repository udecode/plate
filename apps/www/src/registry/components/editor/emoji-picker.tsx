'use client';

import { cn } from 'cn';
import {
  type EmojiData,
  type EmojiDataResolver,
  type EmojiPickerListCategoryHeaderProps,
  type EmojiPickerListEmojiProps,
  type EmojiPickerListRowProps,
  EmojiPicker as EmojiPickerPrimitive,
  type SkinTone,
} from 'frimousse';
import {
  AppleIcon,
  FlagIcon,
  HandIcon,
  HashIcon,
  LeafIcon,
  LightbulbIcon,
  LoaderIcon,
  PlaneIcon,
  SearchIcon,
  SmileIcon,
  TrophyIcon,
} from 'lucide-react';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import {
  type EmojiPick,
  getEmojiShortcode,
  loadEmojiData,
  recordFrequentEmoji,
  resolveEmojiData,
  useEmojiSearch,
  useEmojiSkinTone,
  useFrequentEmojis,
} from '@/registry/lib/emoji-data';

const COLUMNS = 9;

// Keyed by Emojibase group number, which every locale shares; group 2 holds
// skin tone components, which frimousse never lists.
const CATEGORY_ICONS: Partial<Record<number, React.ReactNode>> = {
  0: <SmileIcon className="size-4" />,
  1: <HandIcon className="size-4" />,
  3: <LeafIcon className="size-4" />,
  4: <AppleIcon className="size-4" />,
  5: <PlaneIcon className="size-4" />,
  6: <TrophyIcon className="size-4" />,
  7: <LightbulbIcon className="size-4" />,
  8: <HashIcon className="size-4" />,
  9: <FlagIcon className="size-4" />,
};

const SKIN_TONES: ReadonlyArray<{
  emoji: string;
  label: string;
  tone: SkinTone;
}> = [
  { emoji: '✋', label: 'Default', tone: 'none' },
  { emoji: '✋🏻', label: 'Light', tone: 'light' },
  { emoji: '✋🏼', label: 'Medium-light', tone: 'medium-light' },
  { emoji: '✋🏽', label: 'Medium', tone: 'medium' },
  { emoji: '✋🏾', label: 'Medium-dark', tone: 'medium-dark' },
  { emoji: '✋🏿', label: 'Dark', tone: 'dark' },
];

type BrowseCategory = EmojiData['categories'][number];

const isImeKey = (event: KeyboardEvent) =>
  event.isComposing ||
  // oxlint-disable-next-line typescript/no-deprecated -- Safari sends the Enter that confirms an IME candidate after compositionend, with only key code 229 to tell it apart.
  event.keyCode === 229;

// Buttons around the search field keep focus in it, so typing still filters.
const keepSearchFocus = (event: React.MouseEvent) => event.preventDefault();

/**
 * Opens an emoji picker from its child trigger and hands the picked emoji to
 * `onEmojiSelect`, then closes. After a pick, focus returns to the editor's
 * caret, or to the trigger when there is no editor caret.
 */
export function EmojiPicker({
  children,
  defaultOpen = false,
  onEmojiSelect,
}: {
  children: React.ReactElement;
  defaultOpen?: boolean;
  onEmojiSelect: (emoji: string) => void;
}) {
  const editor = useOptionalEditor();
  const [open, setOpen] = React.useState(defaultOpen);
  const picked = React.useRef(false);

  const select = (pick: EmojiPick) => {
    recordFrequentEmoji(pick);
    picked.current = true;
    onEmojiSelect(pick.emoji);
    setOpen(false);
  };

  return (
    <FloatingPopover
      open={open}
      onOpenChange={(next) => {
        if (next) picked.current = false;
        setOpen(next);
      }}
    >
      <FloatingPopoverTrigger>{children}</FloatingPopoverTrigger>

      <FloatingPopoverContent
        align="start"
        className="w-fit p-0"
        onEscapeKeyDown={(event) => {
          if (isImeKey(event)) event.preventDefault();
        }}
        onFinalFocus={(event) => {
          if (!picked.current || !editor?.read.selection()) return;

          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <EmojiPickerPanel onSelect={select} />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

/**
 * frimousse's Root loads its data once, on mount, and logs a rejected load.
 * Root mounts with the search field, before the shared list is ready, and the
 * panel reports a failed load itself, so Root gets a promise that settles only
 * with the first load that succeeds.
 */
function useBrowseEmojiData(ready: boolean) {
  const [source] = React.useState(() => {
    let settle: (data: EmojiData) => void = () => {};
    const data = new Promise<EmojiData>((resolve) => {
      settle = resolve;
    });
    const resolve: EmojiDataResolver = () => data;

    return { resolve, settle };
  });
  const [categories, setCategories] = React.useState<readonly BrowseCategory[]>(
    []
  );

  React.useEffect(() => {
    if (!ready) return;

    void Promise.resolve(resolveEmojiData('en', {})).then((data) => {
      source.settle(data);
      // frimousse lists only the categories that have emoji, in data order.
      const used = new Set(data.emojis.map((emoji) => emoji.category));

      setCategories(data.categories.filter(({ index }) => used.has(index)));
    });
  }, [ready, source]);

  return { categories, resolveEmojiData: source.resolve };
}

function getCategoryTops(viewport: HTMLElement) {
  const sizer = viewport.querySelector<HTMLElement>('[frimousse-list-sizer]');

  if (!sizer) return [];

  return Array.from(
    sizer.querySelectorAll<HTMLElement>(':scope > [frimousse-category]'),
    (category) => sizer.offsetTop + category.offsetTop
  );
}

function EmojiPickerPanel({
  onSelect,
}: {
  onSelect: (pick: EmojiPick) => void;
}) {
  const id = React.useId();
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const [search, setSearch] = React.useState('');
  const [active, setActive] = React.useState(0);
  const [activeCategory, setActiveCategory] = React.useState(0);
  const [hovered, setHovered] = React.useState<EmojiPick | null>(null);
  const [skinTone] = useEmojiSkinTone();
  const frequent = useFrequentEmojis(COLUMNS);
  const { results, status } = useEmojiSearch(search);
  const ready = status === 'ready';
  const browse = useBrowseEmojiData(ready);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const navigation = event.key === 'Enter' || event.key.startsWith('Arrow');

    if (isImeKey(event.nativeEvent)) {
      // frimousse reads Enter and arrows from a document listener that cannot
      // tell a composition key apart, so it never sees them.
      if (navigation) event.stopPropagation();
      return;
    }
    // With an empty search, frimousse browses its grid while focus stays here.
    if (!search || !navigation) return;

    // The browse grid stays mounted behind the results; a prevented key keeps
    // frimousse from moving or picking in it.
    event.preventDefault();

    if (event.key === 'Enter') {
      if (results[active]) onSelect(results[active]);
      return;
    }

    const forward =
      getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
    const step =
      {
        ArrowDown: COLUMNS,
        ArrowLeft: -forward,
        ArrowRight: forward,
        ArrowUp: -COLUMNS,
      }[event.key] ?? 0;

    setActive(Math.max(0, Math.min(results.length - 1, active + step)));
  };

  const jumpToCategory = (index: number) => {
    const viewport = viewportRef.current;

    if (!viewport) return;

    viewport.scrollTo({ top: getCategoryTops(viewport)[index] ?? 0 });
    setActiveCategory(index);
  };

  const onViewportScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const { clientHeight, scrollHeight, scrollTop } = event.currentTarget;
    const tops = getCategoryTops(event.currentTarget);
    let index = 0;

    tops.forEach((top, categoryIndex) => {
      if (top <= scrollTop + 1) index = categoryIndex;
    });

    // The last categories can be too short to reach the top, so at the bottom
    // a category jumped to below the top stays active.
    const atBottom = scrollTop + clientHeight >= scrollHeight - 1;

    setActiveCategory((current) =>
      atBottom && current > index && current < tops.length ? current : index
    );
  };

  const overlay =
    status === 'failed' ? (
      <EmojiPickerStatus>
        <div className="flex flex-col items-center gap-2" role="alert">
          Emoji failed to load.
          <button
            className="h-7 rounded-md border px-2.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            data-slot="emoji-picker-retry"
            type="button"
            onClick={loadEmojiData}
          >
            Retry
          </button>
        </div>
      </EmojiPickerStatus>
    ) : search ? (
      <EmojiSearchResults
        active={active}
        id={id}
        loading={status === 'loading'}
        results={results}
        onActiveChange={setActive}
        onSelect={onSelect}
      />
    ) : ready ? null : (
      <EmojiPickerLoading />
    );

  return (
    <EmojiPickerPrimitive.Root
      className="isolate flex h-[23rem] w-[19.5rem] flex-col overflow-hidden rounded-md bg-popover text-popover-foreground"
      columns={COLUMNS}
      data-slot="emoji-picker"
      resolveEmojiData={browse.resolveEmojiData}
      skinTone={skinTone}
      onEmojiSelect={onSelect}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <SearchIcon className="size-4 shrink-0 opacity-50" />
        <input
          aria-activedescendant={
            search && results[active] ? `${id}-${active}` : undefined
          }
          aria-controls={search ? `${id}-results` : undefined}
          aria-expanded={!!search}
          aria-label="Search emoji"
          autoComplete="off"
          autoFocus
          className="flex h-9 w-full bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
          data-slot="emoji-picker-search"
          // Focus here turns on frimousse's grid keys; the results grid
          // handles its own keys above.
          frimousse-search=""
          placeholder="Search…"
          role="combobox"
          spellCheck={false}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>

      {!search && ready && browse.categories.length > 0 && (
        <div
          aria-label="Emoji categories"
          className="flex shrink-0 items-center justify-between border-b px-1.5 py-1"
          data-slot="emoji-picker-categories"
          role="group"
        >
          {browse.categories.map((category, index) => {
            const icon = CATEGORY_ICONS[category.index];

            if (!icon) return null;

            return (
              <button
                key={category.index}
                aria-label={category.label}
                aria-pressed={index === activeCategory}
                className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                data-slot="emoji-picker-category-tab"
                title={category.label}
                type="button"
                onClick={() => jumpToCategory(index)}
                onMouseDown={keepSearchFocus}
              >
                {icon}
              </button>
            );
          })}
        </div>
      )}

      {!search && frequent.length > 0 && (
        <div
          aria-label="Frequently used"
          className="shrink-0 border-b px-1 pt-2 pb-1"
          data-slot="emoji-picker-frequent"
          role="group"
        >
          <div className="px-2 pb-1 text-xs text-muted-foreground">
            Frequently used
          </div>
          <div className="flex" onMouseLeave={() => setHovered(null)}>
            {frequent.map((item) => (
              <button
                key={item.emoji}
                aria-label={item.label}
                className="flex size-8 items-center justify-center rounded-sm text-lg hover:bg-accent focus-visible:bg-accent focus-visible:outline-hidden"
                type="button"
                onBlur={() => setHovered(null)}
                onClick={() => onSelect(item)}
                onFocus={() => setHovered(item)}
                onMouseDown={keepSearchFocus}
                onMouseEnter={() => setHovered(item)}
              >
                {item.emoji}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {ready && (
          // Stays mounted under search results so frimousse's virtual rows
          // and the scroll position survive a search.
          <EmojiPickerPrimitive.Viewport
            ref={viewportRef}
            className="relative flex-1 outline-hidden"
            data-slot="emoji-picker-viewport"
            inert={!!search}
            tabIndex={0}
            onScroll={onViewportScroll}
          >
            <EmojiPickerPrimitive.Loading className="absolute inset-0 flex items-center justify-center text-muted-foreground">
              <LoaderIcon className="size-4 animate-spin" />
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
        )}
        {overlay && (
          <div className="absolute inset-0 flex flex-col bg-popover">
            {overlay}
          </div>
        )}
      </div>

      <EmojiPickerPrimitive.ActiveEmoji>
        {({ emoji }) => (
          <EmojiPickerFooter
            pick={search ? results[active] : (hovered ?? emoji)}
          />
        )}
      </EmojiPickerPrimitive.ActiveEmoji>
    </EmojiPickerPrimitive.Root>
  );
}

function EmojiSearchResults({
  active,
  id,
  loading,
  results,
  onActiveChange,
  onSelect,
}: {
  active: number;
  id: string;
  loading: boolean;
  results: readonly EmojiPick[];
  onActiveChange: (index: number) => void;
  onSelect: (pick: EmojiPick) => void;
}) {
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (loading) return <EmojiPickerLoading />;
  if (results.length === 0) {
    return <EmojiPickerStatus>No emoji found.</EmojiPickerStatus>;
  }

  return (
    <div
      ref={listRef}
      aria-label="Emoji results"
      className="grid min-h-0 flex-1 auto-rows-min overflow-y-auto p-1"
      id={`${id}-results`}
      role="listbox"
      style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}
    >
      {results.map((result, index) => (
        <button
          key={result.emoji}
          aria-label={result.label}
          aria-selected={index === active}
          className="flex size-8 items-center justify-center rounded-sm text-lg data-active:bg-accent"
          data-active={index === active ? '' : undefined}
          data-index={index}
          id={`${id}-${index}`}
          role="option"
          tabIndex={-1}
          type="button"
          onClick={() => onSelect(result)}
          onMouseDown={keepSearchFocus}
          onMouseEnter={() => onActiveChange(index)}
        >
          {result.emoji}
        </button>
      ))}
    </div>
  );
}

function EmojiPickerFooter({ pick }: { pick?: EmojiPick }) {
  const [skinTone, setSkinTone] = useEmojiSkinTone();
  const [choosing, setChoosing] = React.useState(false);
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  const swatchRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const focusSwatchRef = React.useRef(false);
  const current =
    SKIN_TONES.find(({ tone }) => tone === skinTone) ?? SKIN_TONES[0];
  const shortcode = pick && (pick.shortcode ?? getEmojiShortcode(pick.emoji));

  React.useEffect(() => {
    if (!choosing || !focusSwatchRef.current) return;

    focusSwatchRef.current = false;
    const activeIndex = Math.max(
      0,
      SKIN_TONES.findIndex(({ tone }) => tone === skinTone)
    );

    swatchRefs.current[activeIndex]?.focus();
  }, [choosing, skinTone]);

  const closeChooser = (restoreToggleFocus: boolean) => {
    setChoosing(false);
    if (restoreToggleFocus) toggleRef.current?.focus();
  };

  const onSwatchKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      closeChooser(true);
      return;
    }

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

    event.preventDefault();
    const forward =
      getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
    const delta = event.key === 'ArrowRight' ? forward : -forward;
    const next = (index + delta + SKIN_TONES.length) % SKIN_TONES.length;

    swatchRefs.current[next]?.focus();
  };

  return (
    <div
      className="flex h-11 w-full shrink-0 items-center gap-1 border-t p-2"
      data-slot="emoji-picker-footer"
    >
      {choosing ? (
        <div
          aria-label="Skin tone"
          className="flex min-w-0 flex-1 items-center gap-0.5"
          role="group"
        >
          {SKIN_TONES.map(({ emoji, label, tone }, index) => (
            <button
              key={tone}
              ref={(node) => {
                swatchRefs.current[index] = node;
              }}
              aria-label={label}
              aria-pressed={tone === skinTone}
              className="flex size-7 items-center justify-center rounded-sm text-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden aria-pressed:bg-accent"
              type="button"
              onClick={(event) => {
                setSkinTone(tone);
                closeChooser(event.detail === 0);
              }}
              onKeyDown={(event) => onSwatchKeyDown(event, index)}
              onMouseDown={keepSearchFocus}
            >
              {emoji}
            </button>
          ))}
        </div>
      ) : pick ? (
        <>
          <div className="flex size-7 flex-none items-center justify-center text-lg">
            {pick.emoji}
          </div>
          <div className="flex min-w-0 flex-1 flex-col text-xs leading-3.5">
            <span className="truncate text-secondary-foreground">
              {pick.label}
            </span>
            {shortcode && (
              <span className="truncate text-muted-foreground">
                :{shortcode}:
              </span>
            )}
          </div>
        </>
      ) : (
        <span className="ms-1.5 min-w-0 flex-1 truncate text-xs text-muted-foreground">
          Select an emoji…
        </span>
      )}

      <button
        ref={toggleRef}
        aria-expanded={choosing}
        aria-label={`Skin tone: ${current.label}`}
        className="ms-auto flex size-7 flex-none items-center justify-center rounded-sm text-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden aria-expanded:bg-accent"
        data-slot="emoji-picker-skin-tone"
        title="Change skin tone"
        type="button"
        onClick={(event) => {
          focusSwatchRef.current = !choosing && event.detail === 0;
          setChoosing(!choosing);
        }}
        onKeyDown={(event) => {
          if (choosing && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopImmediatePropagation();
            setChoosing(false);
          }
        }}
        onMouseDown={keepSearchFocus}
      >
        {current.emoji}
      </button>
    </div>
  );
}

function EmojiPickerStatus(props: React.ComponentProps<'div'>) {
  return (
    <div
      className="flex flex-1 items-center justify-center text-sm text-muted-foreground"
      {...props}
    />
  );
}

function EmojiPickerLoading() {
  return (
    <EmojiPickerStatus aria-label="Loading emoji" role="status">
      <LoaderIcon className="size-4 animate-spin" />
    </EmojiPickerStatus>
  );
}

function EmojiPickerRow({ children, ...props }: EmojiPickerListRowProps) {
  return (
    <div {...props} className="scroll-my-1 px-1" data-slot="emoji-picker-row">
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
      className="bg-popover px-3 pt-3.5 pb-2 text-xs leading-none text-muted-foreground"
      data-slot="emoji-picker-category-header"
    >
      {category.label}
    </div>
  );
}
