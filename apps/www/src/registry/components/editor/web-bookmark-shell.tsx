'use no memo';

import { cn } from 'cn';
import { BookmarkIcon, GlobeIcon } from 'lucide-react';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import {
  BaseWebBookmarkPlugin,
  sanitizeBookmarkUrl,
  type WebBookmarkProps,
} from './web-bookmark-plugin';

const displayUrl = (url: string) =>
  url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** Preview card body shared by the live and static bookmark. */
export function WebBookmarkCard({
  bookmark,
  className,
  hideFavicon,
  hideImage,
  onFaviconError,
  onImageError,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & {
  bookmark: WebBookmarkProps & { url: string };
  hideFavicon?: boolean;
  hideImage?: boolean;
  onFaviconError?: () => void;
  onImageError?: () => void;
}) {
  const image = hideImage ? undefined : sanitizeBookmarkUrl(bookmark.image);
  const favicon = hideFavicon
    ? undefined
    : sanitizeBookmarkUrl(bookmark.favicon);
  const title =
    bookmark.title || bookmark.siteName || new URL(bookmark.url).hostname;

  return (
    <div
      className={cn(
        'flex min-h-[108px] flex-col overflow-hidden rounded-[10px] border border-border bg-card text-start transition-colors hover:bg-accent/35 sm:flex-row',
        className
      )}
      data-slot="web-bookmark-card"
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-1.5 p-3.5">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="truncate text-sm font-medium text-foreground">
            {title}
          </div>
          {bookmark.description ? (
            <div className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {bookmark.description}
            </div>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          {favicon ? (
            // oxlint-disable-next-line nextjs/no-img-element -- Copied registry UI shows third-party site icons without the Next image loader.
            <img
              alt=""
              className="size-4 shrink-0 rounded-sm"
              height={16}
              referrerPolicy="no-referrer"
              src={favicon}
              width={16}
              onError={onFaviconError}
            />
          ) : (
            <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-xs text-muted-foreground">
            {displayUrl(bookmark.url)}
          </span>
        </div>
      </div>
      {image ? (
        <div className="border-t border-border/60 bg-muted/30 sm:w-[220px] sm:shrink-0 sm:border-t-0 sm:border-l">
          {/* oxlint-disable-next-line nextjs/no-img-element -- Copied registry UI shows third-party preview images without the Next image loader. */}
          <img
            alt=""
            className="h-36 w-full object-cover sm:h-full"
            loading="lazy"
            referrerPolicy="no-referrer"
            src={image}
            onError={onImageError}
          />
        </div>
      ) : null}
    </div>
  );
}

export function WebBookmarkEmptyState({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex items-center gap-2.5 rounded-lg border border-border/80 bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted/65',
        className
      )}
      data-slot="web-bookmark-empty"
      {...props}
    >
      <BookmarkIcon className="size-4 shrink-0" />
      Add a web bookmark
    </div>
  );
}

export function WebBookmarkElementStatic(
  props: EditorElementProps<typeof BaseWebBookmarkPlugin>
) {
  const url = sanitizeBookmarkUrl(props.element.url);

  return (
    <EditorElement {...props} className="py-1" data-slot="web-bookmark">
      <div contentEditable={false}>
        {url ? (
          <a
            className="block no-underline"
            href={url}
            rel="noopener noreferrer nofollow"
            target="_blank"
          >
            <WebBookmarkCard bookmark={{ ...props.element, url }} />
          </a>
        ) : (
          <WebBookmarkEmptyState />
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const WebBookmarkStaticKit = [
  BaseWebBookmarkPlugin.configure({ component: WebBookmarkElementStatic }),
] as const;
