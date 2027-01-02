import * as React from 'react';

import { cn } from '@/lib/utils';

import { HOME_MAYA_COLOR } from './home-apps';

/**
 * Compact Docs tile typography and padding shared between the live
 * `HomeDocsEditor` and static `HomeDocsFallback` so block wrapping stays
 * identical across SSR and client hydration.
 */
export const HOME_DOCS_COMPACT_EDITOR_CLASS =
  'ps-5 pe-4 pt-4 pb-12 text-base sm:ps-8 sm:pe-3 sm:text-sm [&_h1]:text-[1.25rem] [&_h1]:leading-7 [&_h2]:mt-4 [&_h2]:text-base';

export const HOME_DOCS_MARGIN_ANCHOR_NAME = '--home-docs-redline';

/**
 * Resting suggestion mark classes matching `buildRestingSuggestionCss` in
 * `apps/www/src/registry/components/editor/suggestion.tsx`.
 */
export const HOME_DOCS_RESTING_DELETE_CLASS =
  'ms-[0.1875rem] rounded-xs bg-[color-mix(in_oklab,var(--destructive)_8%,transparent)] text-[color-mix(in_oklab,var(--destructive)_72%,var(--foreground))] line-through decoration-[color-mix(in_oklab,var(--destructive)_65%,transparent)]';

export const HOME_DOCS_RESTING_INSERT_CLASS =
  'rounded-xs bg-[color-mix(in_oklab,var(--editor-suggestion-8)_14%,transparent)] text-[var(--editor-suggestion-8)] underline decoration-2 underline-offset-2';

/**
 * Highlight classes matching `packages/platejs/src/core/looks.ts`.
 */
export const HOME_DOCS_COMMENT_HIGHLIGHT_CLASS =
  'bg-[#ffd4003d] underline decoration-solid decoration-2 decoration-[#e6b400]';

export const HOME_DOCS_LINT_CLASS = {
  error: 'underline decoration-wavy decoration-2 decoration-[#dc2828]',
  info: 'underline decoration-wavy decoration-2 decoration-[#3c82f0]',
  warning: 'underline decoration-wavy decoration-2 decoration-[#e69600]',
} as const;

/**
 * Inline narrow-viewport discussion trigger classes matching
 * `DiscussionBlockTrigger` in `apps/www/src/registry/components/editor/discussion.tsx`.
 */
export const HOME_DOCS_NARROW_BADGE_CLASS =
  'ms-1.5 inline-flex h-5 min-h-5 items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0 align-middle text-xs leading-none font-medium text-foreground/75 tabular-nums @min-[560px]:hidden';

export type MayaCaretPlacement = 'above' | 'below' | 'beside';

/**
 * Shared remote presence caret bar and name pill rendered by both
 * `HomeDocsFallback` (initial stop 0) and live `MayaPresence`.
 */
export function MayaPresenceCaret({
  className,
  flip = false,
  placement = 'above',
  style,
}: {
  className?: string;
  flip?: boolean;
  placement?: MayaCaretPlacement;
  style?: React.CSSProperties;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute z-10 w-0.5 rounded-full',
        className
      )}
      contentEditable={false}
      data-slot="home-presence-caret"
      style={{
        backgroundColor: HOME_MAYA_COLOR,
        ...style,
      }}
    >
      <span
        className={cn(
          'absolute rounded-sm px-1 font-sans text-xs leading-4 font-semibold tracking-normal whitespace-nowrap text-white',
          placement === 'beside' && 'top-0 left-full rounded-tl-none',
          placement === 'above' &&
            (flip
              ? 'right-0 bottom-full rounded-br-none'
              : 'bottom-full left-0 rounded-bl-none'),
          placement === 'below' &&
            (flip
              ? 'top-full right-0 rounded-tr-none'
              : 'top-full left-0 rounded-tl-none')
        )}
        style={{ backgroundColor: HOME_MAYA_COLOR }}
      >
        Maya
      </span>
    </span>
  );
}
