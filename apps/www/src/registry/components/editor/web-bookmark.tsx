'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  Loader2Icon,
  PencilIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  componentFacet,
  focusEditor,
  nodesPath,
  provide,
  selectionIntersects,
  RemoveNodes,
  SetNodes,
} from 'platejs';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

import {
  BaseWebBookmarkPlugin,
  sanitizeBookmarkUrl,
  sanitizeWebBookmarkProps,
  WEB_BOOKMARK_TYPE,
  type WebBookmarkProps,
} from './web-bookmark-plugin';
import { WebBookmarkCard, WebBookmarkEmptyState } from './web-bookmark-static';

export const WebBookmarkPlugin = BaseWebBookmarkPlugin;

export type WebBookmarkMetadata = Omit<WebBookmarkProps, 'url'> & {
  /** Final URL after redirects, when it differs from the requested one. */
  url?: string;
};

type FetchBookmarkMetadata = (
  url: string,
  options: { signal: AbortSignal }
) => Promise<WebBookmarkMetadata | null | undefined>;

const WebBookmarkContext = React.createContext<{
  fetchMetadata?: FetchBookmarkMetadata;
}>({});

/** Supplies the metadata loader that fills a bookmark's title, image and icon. */
export function WebBookmarkProvider({
  children,
  fetchMetadata,
}: {
  children: React.ReactNode;
  fetchMetadata?: FetchBookmarkMetadata;
}) {
  const value = React.useMemo(() => ({ fetchMetadata }), [fetchMetadata]);

  return (
    <WebBookmarkContext.Provider value={value}>
      {children}
    </WebBookmarkContext.Provider>
  );
}

const CLEARED_METADATA = {
  description: undefined,
  favicon: undefined,
  image: undefined,
  siteName: undefined,
  title: undefined,
};

/** Loads preview metadata for `url`, falling back to the bare link. */
function useLoadBookmark() {
  const { fetchMetadata } = React.useContext(WebBookmarkContext);
  const controllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => controllerRef.current?.abort(), []);

  return React.useCallback(
    async (url: string): Promise<WebBookmarkProps | null> => {
      controllerRef.current?.abort();

      if (!fetchMetadata) return { url };

      const controller = new AbortController();

      controllerRef.current = controller;

      const metadata = await fetchMetadata(url, {
        signal: controller.signal,
      }).catch(() => null);

      if (controller.signal.aborted) return null;

      return sanitizeWebBookmarkProps({
        ...metadata,
        url: sanitizeBookmarkUrl(metadata?.url) ?? url,
      });
    },
    [fetchMetadata]
  );
}

function BookmarkUrlForm({
  defaultValue = '',
  onSubmit,
}: {
  defaultValue?: string;
  onSubmit: (url: string) => Promise<void>;
}) {
  const [value, setValue] = React.useState(defaultValue);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const errorId = React.useId();

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();

        const url = sanitizeBookmarkUrl(value);

        if (!url) {
          setError('Enter a web link that starts with http:// or https://.');

          return;
        }

        setError(null);
        setPending(true);
        void onSubmit(url).finally(() => setPending(false));
      }}
    >
      <Input
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        aria-label="Link"
        autoFocus
        className="h-8 text-base sm:text-sm"
        placeholder="Paste link (https://...)"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
      />
      <Button disabled={pending || !value.trim()} size="sm" type="submit">
        {pending ? <Loader2Icon className="animate-spin" /> : null}
        Create bookmark
      </Button>
      {error ? (
        <p className="text-xs text-destructive" id={errorId} role="alert">
          {error}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Paste any web link to embed a preview card.
        </p>
      )}
    </form>
  );
}

function BookmarkEditForm({
  bookmark,
  onRefresh,
  onSave,
}: {
  bookmark: WebBookmarkProps & { url: string };
  onRefresh: (url: string) => Promise<void>;
  onSave: (props: WebBookmarkProps) => void;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const errorId = React.useId();

  const readUrl = (form: HTMLFormElement | null) => {
    const url = form
      ? sanitizeBookmarkUrl(new FormData(form).get('url'))
      : undefined;

    setError(
      url ? null : 'Enter a web link that starts with http:// or https://.'
    );

    return url;
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();

        const url = readUrl(event.currentTarget);

        if (!url) return;

        const data = new FormData(event.currentTarget);

        onSave(
          sanitizeWebBookmarkProps({
            ...bookmark,
            description: data.get('description'),
            title: data.get('title'),
            url,
          })
        );
      }}
    >
      <Input
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        aria-label="Link"
        className="h-8 text-base sm:text-sm"
        defaultValue={bookmark.url}
        name="url"
        placeholder="Paste link (https://...)"
      />
      <Input
        aria-label="Title"
        className="h-8 text-base sm:text-sm"
        defaultValue={bookmark.title}
        name="title"
        placeholder="Title"
      />
      <Input
        aria-label="Description"
        className="h-8 text-base sm:text-sm"
        defaultValue={bookmark.description}
        name="description"
        placeholder="Description"
      />
      {error ? (
        <p className="text-xs text-destructive" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-1.5">
        <Button
          disabled={pending}
          size="sm"
          type="button"
          variant="ghost"
          onClick={(event) => {
            const url = readUrl(event.currentTarget.closest('form'));

            if (!url) return;

            setPending(true);
            void onRefresh(url).finally(() => setPending(false));
          }}
        >
          {pending ? <Loader2Icon className="animate-spin" /> : null}
          Refresh preview
        </Button>
        <Button size="sm" type="submit">
          Save
        </Button>
      </div>
    </form>
  );
}

const actionClassName = cn(
  buttonVariants({ size: 'icon-xs', variant: 'ghost' }),
  'extend-touch-target text-muted-foreground hover:text-foreground'
);

export function WebBookmarkElement(
  props: EditorElementProps<typeof WebBookmarkPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const loadBookmark = useLoadBookmark();
  const url = sanitizeBookmarkUrl(element.url);
  // A bookmark inserted from the slash menu is selected on its first render.
  const [createOpen, setCreateOpen] = React.useState(() => {
    if (url || readOnly) return false;
    const path = nodesPath(editor, element);
    return path ? selectionIntersects(editor, path) : false;
  });
  const [editOpen, setEditOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [failed, setFailed] = React.useState<{
    favicon?: string;
    image?: string;
  }>({});

  React.useEffect(() => {
    if (!copied) return undefined;

    const timeout = window.setTimeout(() => setCopied(false), 1500);

    return () => window.clearTimeout(timeout);
  }, [copied]);

  // The element may move while metadata loads, so writes resolve its path
  // again from its key.
  const writeBookmark = (bookmark: WebBookmarkProps) => {
    const key = editor.key(element);
    const path = key == null ? undefined : nodesPath(editor, key);

    if (!path) return;

    editor.update((tx) => {
      tx.run(SetNodes, {
        options: { at: path },
        props: { ...CLEARED_METADATA, ...sanitizeWebBookmarkProps(bookmark) },
      });
    });
  };

  if (!url) {
    return (
      <EditorElement {...props} className="py-1" data-slot="web-bookmark">
        <div contentEditable={false}>
          {readOnly ? (
            <WebBookmarkEmptyState />
          ) : (
            <Popover open={createOpen} onOpenChange={setCreateOpen}>
              <PopoverTrigger className="block w-full cursor-pointer text-start">
                <WebBookmarkEmptyState />
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 p-3">
                <BookmarkUrlForm
                  onSubmit={async (nextUrl) => {
                    const bookmark = await loadBookmark(nextUrl);

                    if (!bookmark) return;

                    writeBookmark(bookmark);
                    setCreateOpen(false);
                    focusEditor(editor);
                  }}
                />
              </PopoverContent>
            </Popover>
          )}
        </div>
        {props.children}
      </EditorElement>
    );
  }

  const bookmark = { ...element, url };
  const card = (
    <WebBookmarkCard
      bookmark={bookmark}
      hideFavicon={failed.favicon === element.favicon}
      hideImage={failed.image === element.image}
      onFaviconError={() =>
        setFailed((state) => ({ ...state, favicon: element.favicon }))
      }
      onImageError={() =>
        setFailed((state) => ({ ...state, image: element.image }))
      }
    />
  );

  return (
    <EditorElement
      {...props}
      className="group/selected py-1"
      data-slot="web-bookmark"
    >
      <div
        className={cn(
          'group/bookmark relative rounded-[10px]',
          !readOnly &&
            'group-data-[editor-selection-mode~=object]/selected:ring-2 group-data-[editor-selection-mode~=object]/selected:ring-ring group-data-[editor-selection-mode~=object]/selected:ring-offset-2'
        )}
        contentEditable={false}
      >
        {readOnly ? (
          <a
            className="block no-underline"
            href={url}
            rel="noopener noreferrer nofollow"
            target="_blank"
          >
            {card}
          </a>
        ) : (
          card
        )}
        <div
          className="absolute top-2 right-2 flex items-center gap-0.5 rounded-md border bg-popover p-0.5 opacity-0 shadow-sm transition-opacity group-focus-within/bookmark:opacity-100 group-hover/bookmark:opacity-100 group-data-[editor-selection-mode~=object]/selected:opacity-100 data-[visible=true]:opacity-100 [@media(pointer:coarse)]:opacity-100"
          data-visible={editOpen || undefined}
        >
          <button
            aria-label="Open link"
            className={actionClassName}
            title="Open link"
            type="button"
            onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
          >
            <ExternalLinkIcon />
          </button>
          <button
            aria-label={copied ? 'Link copied' : 'Copy link'}
            className={actionClassName}
            title="Copy link"
            type="button"
            onClick={() => {
              void navigator.clipboard
                .writeText(url)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </button>
          {readOnly ? null : (
            <>
              <Popover open={editOpen} onOpenChange={setEditOpen}>
                <PopoverTrigger
                  aria-label="Edit bookmark"
                  className={actionClassName}
                  title="Edit bookmark"
                >
                  <PencilIcon />
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 p-3">
                  <BookmarkEditForm
                    bookmark={bookmark}
                    onRefresh={async (nextUrl) => {
                      const loaded = await loadBookmark(nextUrl);

                      if (!loaded) return;

                      writeBookmark(loaded);
                      setFailed({});
                      setEditOpen(false);
                    }}
                    onSave={(next) => {
                      writeBookmark(next);
                      setEditOpen(false);
                    }}
                  />
                </PopoverContent>
              </Popover>
              <button
                aria-label="Delete"
                className={actionClassName}
                title="Delete"
                type="button"
                onClick={() => {
                  const key = editor.key(element);
                  const path = key == null ? undefined : nodesPath(editor, key);

                  if (path) {
                    editor.update((tx) => {
                      tx.run(RemoveNodes, { options: { at: path } });
                    });
                  }
                }}
              >
                <Trash2Icon />
              </button>
            </>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

export const WebBookmarkKit = [
  WebBookmarkPlugin,
  nodeView({
    component: WebBookmarkElement,
    hydrate: 'eager',
    type: WebBookmarkPlugin.key,
  }),
  provide(componentFacet, {
    component: WebBookmarkElement,
    pluginKey: BaseWebBookmarkPlugin.key,
    type: WEB_BOOKMARK_TYPE,
  }),
];
