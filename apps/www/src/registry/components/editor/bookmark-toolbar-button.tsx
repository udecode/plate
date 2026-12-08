'use client';

import {
  BookmarkIcon,
  Check,
  Copy,
  CornerDownRightIcon,
  HashIcon,
  Trash2Icon,
} from 'lucide-react';
import { isValidBookmarkSlug, NodeApi, normalizeBookmarkSlug } from 'platejs';
import {
  BookmarkPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

const stripLeadingHash = (value: string) => {
  const trimmed = value.trim();

  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
};

export function BookmarkToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton tooltip="Bookmark" {...props} disabled isDropdown>
        <BookmarkIcon />
      </ToolbarButton>
    );
  }

  return <MountedBookmarkToolbarButton {...props} />;
}

function MountedBookmarkToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const bookmarkPlugin = editor.plugin(BookmarkPlugin);
  const inputId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [draftSlug, setDraftSlug] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [copiedSlug, setCopiedSlug] = React.useState<string | null>(null);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const snapshot = useEditorSelector(
    (current) => {
      const portal = current.plugin(BookmarkPlugin);

      if (!portal.installed) {
        return {
          bookmarks: [] as ReadonlyArray<{
            href: string;
            slug: string;
            text: string;
          }>,
          canSet: false,
          currentSlug: null as string | null,
          suggestedSlug: '',
        };
      }

      const currentEntry = portal.read.current();
      const firstBlock = current.read.selection()
        ? current.read.nodes.blocks({ mode: 'lowest' })[0]?.[0]
        : undefined;
      const suggestedSlug =
        currentEntry?.slug ??
        (firstBlock
          ? (normalizeBookmarkSlug(NodeApi.string(firstBlock)) ?? '')
          : '');

      return {
        bookmarks: portal.read.list().map(({ href, slug, text }) => ({
          href,
          slug,
          text,
        })),
        canSet: portal.read.canSet(),
        currentSlug: currentEntry?.slug ?? null,
        suggestedSlug,
      };
    },
    { dependsOn: ['document', 'selection'] }
  );

  React.useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    []
  );

  if (!bookmarkPlugin.installed) return null;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setError(null);
    if (nextOpen) {
      setDraftSlug(snapshot.currentSlug ?? snapshot.suggestedSlug);
    }
  };

  const handleCopy = async (slug: string) => {
    const href = `#${slug}`;

    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setError('Clipboard access is unavailable in this browser.');

      return;
    }

    try {
      await navigator.clipboard.writeText(href);
      setError(null);
      setCopiedSlug(slug);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedSlug(null);
      }, 1600);
    } catch {
      setError(`Could not copy ${href} to the clipboard.`);
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();

    if (editor.read.view.isReadOnly()) return;

    const clean = stripLeadingHash(draftSlug);

    if (!isValidBookmarkSlug(clean)) {
      setError(
        'Use 1-40 letters, digits, or underscores starting with a letter (not bookmark_N).'
      );

      return;
    }

    const portal = editor.plugin(BookmarkPlugin);
    const collision = portal.read.find(clean);

    if (
      collision &&
      (!snapshot.currentSlug ||
        collision.slug.toLowerCase() !== snapshot.currentSlug.toLowerCase())
    ) {
      setError(`Bookmark #${collision.slug} already exists in this document.`);

      return;
    }

    const ok = snapshot.currentSlug
      ? portal.update.rename(snapshot.currentSlug, clean)
      : portal.update.set(clean);

    if (!ok) {
      setError('Place the cursor in a paragraph or heading to add a bookmark.');

      return;
    }

    setError(null);
    setOpen(false);
    editor.api.dom.focus();
  };

  const handleRemove = (slug: string) => {
    if (editor.read.view.isReadOnly()) return;

    editor.plugin(BookmarkPlugin).update.remove(slug);
    setError(null);
    if (snapshot.currentSlug?.toLowerCase() === slug.toLowerCase()) {
      setDraftSlug('');
    }
  };

  const handleJump = (slug: string) => {
    editor.plugin(BookmarkPlugin).api.jump(slug);
    setOpen(false);
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger disabled={props.disabled}>
        <ToolbarButton
          tooltip={
            snapshot.currentSlug
              ? `Bookmark (#${snapshot.currentSlug})`
              : 'Bookmark'
          }
          {...props}
          data-bookmark-active={snapshot.currentSlug ? '' : undefined}
          data-slot="bookmark-toolbar-button"
          pressed={open || Boolean(snapshot.currentSlug)}
          isDropdown
        >
          <BookmarkIcon
            className={
              snapshot.currentSlug ? 'fill-current text-foreground' : undefined
            }
          />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="w-80 p-3"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        {!readOnly && (
          <>
            <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={inputId}
              >
                {snapshot.currentSlug
                  ? `Rename #${snapshot.currentSlug}`
                  : 'Bookmark current block'}
              </label>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <HashIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id={inputId}
                    aria-invalid={error ? true : undefined}
                    className="h-8 pl-7 font-mono text-xs"
                    disabled={!snapshot.canSet}
                    placeholder="section_intro"
                    type="text"
                    value={draftSlug}
                    onChange={(event) => {
                      setDraftSlug(event.target.value);
                      if (error) setError(null);
                    }}
                    // Keep dropdown typeahead from swallowing typed slug characters.
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') event.stopPropagation();
                    }}
                  />
                </div>
                <Button
                  disabled={!snapshot.canSet || !draftSlug.trim()}
                  size="sm"
                  type="submit"
                  variant="secondary"
                >
                  {snapshot.currentSlug ? 'Rename' : 'Add'}
                </Button>
              </div>
              {snapshot.currentSlug &&
                (() => {
                  const activeSlug = snapshot.currentSlug;

                  return (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <Button
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          void handleCopy(activeSlug);
                        }}
                      >
                        {copiedSlug === activeSlug ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                        <span>
                          {copiedSlug === activeSlug ? 'Copied' : 'Copy link'}
                        </span>
                      </Button>
                      <Button
                        className="text-destructive hover:text-destructive"
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          handleRemove(activeSlug);
                        }}
                      >
                        <Trash2Icon className="size-3.5" />
                        <span>Remove</span>
                      </Button>
                    </div>
                  );
                })()}
              {error && (
                <p
                  className="text-xs text-destructive"
                  data-slot="bookmark-error"
                  role="alert"
                >
                  {error}
                </p>
              )}
            </form>
            <DropdownMenuSeparator className="my-2.5" />
          </>
        )}

        <div className="flex flex-col gap-1" data-slot="bookmark-list">
          <div className="px-1 text-xs font-medium text-muted-foreground">
            Bookmarks ({snapshot.bookmarks.length})
          </div>
          {snapshot.bookmarks.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground">
              No bookmarks in this document.
            </p>
          ) : (
            <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              {snapshot.bookmarks.map((item) => {
                const isCurrent =
                  snapshot.currentSlug?.toLowerCase() ===
                  item.slug.toLowerCase();

                return (
                  <div
                    key={item.slug}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-accent"
                    data-current={isCurrent ? '' : undefined}
                  >
                    <button
                      aria-label={`Jump to #${item.slug}`}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs focus-visible:outline-none"
                      type="button"
                      onClick={() => {
                        handleJump(item.slug);
                      }}
                    >
                      <CornerDownRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-mono font-medium text-foreground">
                        {item.href}
                      </span>
                      {item.text && (
                        <span className="truncate text-muted-foreground">
                          {item.text}
                        </span>
                      )}
                    </button>
                    <Button
                      aria-label={`Copy link #${item.slug}`}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        void handleCopy(item.slug);
                      }}
                    >
                      {copiedSlug === item.slug ? (
                        <Check className="size-3.5" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </Button>
                    {!readOnly && (
                      <Button
                        aria-label={`Remove bookmark #${item.slug}`}
                        className="text-muted-foreground hover:text-destructive"
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          handleRemove(item.slug);
                        }}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
