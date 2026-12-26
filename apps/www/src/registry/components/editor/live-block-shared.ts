/**
 * Shared layout, formatting, safety, and diff-tone constants for both the
 * interactive `live-block.tsx` renderer and the zero-JS `live-block-static.tsx`
 * RSC/HTML renderer. Must stay free of `@json-render/react` and client hooks.
 */

/**
 * Remote image hosts this app trusts. Relative URLs and raster `data:` images
 * always render; any other remote image is dropped until its host is listed.
 */
const TRUSTED_MEDIA_HOSTS: ReadonlySet<string> = new Set<string>();

export const allowRemoteMediaUrl = (url: string) =>
  URL.canParse(url) && TRUSTED_MEDIA_HOSTS.has(new URL(url).hostname);

export const GAP_CLASSES: Readonly<Record<string, string>> = {
  lg: 'gap-4',
  md: 'gap-3',
  sm: 'gap-2',
  xs: 'gap-1.5',
};

export const ALIGN_CLASSES: Readonly<Record<string, string>> = {
  baseline: 'items-baseline',
  center: 'items-center',
  end: 'items-end',
  start: 'items-start',
  stretch: 'items-stretch',
};

export const JUSTIFY_CLASSES: Readonly<Record<string, string>> = {
  between: 'justify-between',
  center: 'justify-center',
  end: 'justify-end',
  start: 'justify-start',
};

export const GRID_COL_CLASSES: Readonly<Record<number, string>> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 @[420px]/live-block:grid-cols-2',
  3: 'grid-cols-1 @[480px]/live-block:grid-cols-3',
  4: 'grid-cols-1 @[420px]/live-block:grid-cols-2 @[640px]/live-block:grid-cols-4',
};

export const STATUS_PILL_CLASSES: Readonly<Record<string, string>> = {
  Blocked:
    'border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
  Done: 'border border-transparent bg-muted text-muted-foreground hover:bg-muted/80',
  'In progress':
    'border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
  'To do': 'border border-border bg-background text-foreground hover:bg-accent',
};

export const STATUS_BADGE_READONLY_CLASSES: Readonly<Record<string, string>> = {
  Blocked:
    'border border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
  Done: 'border border-border/70 bg-muted text-foreground/80 dark:text-foreground/85',
  'In progress':
    'border border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
  'To do': 'border border-border bg-background text-foreground',
};

export const BUTTON_SIZES = {
  default: 'sm',
  icon: 'icon-sm',
  lg: 'default',
  sm: 'xs',
} as const;

export const KATEX_OPTIONS = {
  maxExpand: 100,
  maxSize: 10,
  throwOnError: false,
  trust: false,
} as const;

export const SVG_SOURCE_RE = /^\s*(?:<svg|<\?xml|<!doctype)/i;

export const LIVE_BLOCK_DIFF_TONES = {
  delete: {
    badge:
      'border-rose-600/35 bg-rose-50/95 text-rose-900 dark:border-rose-500/35 dark:bg-rose-950/75 dark:text-rose-200',
    bar: 'bg-rose-600',
    card: 'border-rose-600/45 bg-rose-500/[0.03] group-data-[diff-active-hunk=true]/selected:border-rose-600/75 group-data-[diff-active-hunk=true]/selected:ring-1 group-data-[diff-active-hunk=true]/selected:ring-rose-600/35 group-data-[diff-active-hunk=true]/selected:ring-inset',
    dot: 'bg-rose-600',
    header: 'border-rose-600/25 bg-rose-500/[0.08]',
  },
  edit: {
    badge:
      'border-amber-600/35 bg-amber-50/95 text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/75 dark:text-amber-200',
    bar: 'bg-amber-500',
    card: 'border-amber-500/45 bg-amber-500/[0.025] group-data-[diff-active-hunk=true]/selected:border-amber-500/75 group-data-[diff-active-hunk=true]/selected:ring-1 group-data-[diff-active-hunk=true]/selected:ring-amber-500/35 group-data-[diff-active-hunk=true]/selected:ring-inset',
    dot: 'bg-amber-500',
    header: 'border-amber-500/25 bg-amber-500/[0.08]',
  },
  insert: {
    badge:
      'border-emerald-600/35 bg-emerald-50/95 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-950/75 dark:text-emerald-200',
    bar: 'bg-emerald-600',
    card: 'border-emerald-600/45 bg-emerald-500/[0.03] group-data-[diff-active-hunk=true]/selected:border-emerald-600/75 group-data-[diff-active-hunk=true]/selected:ring-1 group-data-[diff-active-hunk=true]/selected:ring-emerald-600/35 group-data-[diff-active-hunk=true]/selected:ring-inset',
    dot: 'bg-emerald-600',
    header: 'border-emerald-600/25 bg-emerald-500/[0.08]',
  },
} as const;

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isSameJson = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        isSameJson(leftRecord[key], rightRecord[key])
    )
  );
};

export const asText = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : fallback;

export const formatCell = (value: unknown) => asText(value);

export const clampToRange = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
