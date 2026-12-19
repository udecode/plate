/** Layout mode for displaying documents in a workspace home hub. */
export type WorkspaceHomeViewMode = 'grid' | 'list';

/** Minimal ancestor metadata used to format workspace document breadcrumb paths. */
export type WorkspaceHomeAncestor = {
  isDatabase?: boolean;
  title?: string | null;
};

/** Formatting options customizing fallback titles and breadcrumb truncation for home hub cards. */
export type WorkspaceHomeFormatOptions = {
  databaseFallback?: string;
  ellipsis?: string;
  fallback?: string;
  maxBreadcrumbSegments?: number;
  separator?: string;
};

/** Time-of-day greeting phrases used by `resolveWorkspaceHomeGreeting`. */
export type WorkspaceHomeGreetingOptions = {
  afternoon?: string;
  evening?: string;
  morning?: string;
};

/** Raw search hit or document summary projected into a normalized `WorkspaceHomeCard`. */
export type WorkspaceHomeCardInput = {
  ancestors?: readonly WorkspaceHomeAncestor[];
  coverImage?: string | null;
  icon?: string | null;
  id: string;
  isDatabase?: boolean;
  isFavorite?: boolean;
  isShared?: boolean;
  ownerName?: string | null;
  preview?: string | null;
  title?: string | null;
  updatedAt: Date | number | string;
};

/** Shared document record merged with recent search hits to recover covers and excerpts. */
export type WorkspaceHomeSharedInput = {
  coverImage?: string | null;
  database?: unknown;
  icon?: string | null;
  id: string;
  isDatabase?: boolean;
  isFavorite?: boolean;
  ownerName?: string | null;
  preview?: string | null;
  title?: string | null;
  updatedAt: Date | number | string;
};

/** Normalized workspace home card model shared across grid cards, list rows, and pinned tiles. */
export type WorkspaceHomeCard = {
  ancestors: readonly WorkspaceHomeAncestor[];
  breadcrumb: string;
  coverImage: string | null;
  icon: string | null;
  id: string;
  isDatabase: boolean;
  isFavorite: boolean;
  isShared: boolean;
  ownerName: string | null;
  preview: string | null;
  title: string;
  updatedAt: Date;
};

/** Raw source lists combined into projected recent, favorite, and shared home hub tabs. */
export type WorkspaceHomeListsInput = {
  favoriteHits?: readonly WorkspaceHomeCardInput[];
  recentHits?: readonly WorkspaceHomeCardInput[];
  sharedDocuments?: readonly WorkspaceHomeSharedInput[];
};

/** Projected recent, favorite, and shared home hub card lists ready for rendering or filtering. */
export type WorkspaceHomeLists = {
  favorites: WorkspaceHomeCard[];
  recent: WorkspaceHomeCard[];
  shared: WorkspaceHomeCard[];
};

const WHITESPACE_RUN = /\s+/g;
const LINE_BREAK_RUN = /[\n\r\f\u2028\u2029]+/;
const MEANINGFUL_GLYPH = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;
const LEADING_PUNCTUATION = /^[.,;:·•–—-]+\s+/u;
const BLOCK_END_PUNCTUATION = /[.!?:;…—–·]$/u;

const toDate = (value: Date | number | string): Date =>
  value instanceof Date ? value : new Date(value);

/** Returns a trimmed document title, falling back to `New database` or `Untitled` when blank. */
export const formatWorkspaceDocumentTitle = (
  entry: { isDatabase?: boolean; title?: string | null },
  options: Pick<
    WorkspaceHomeFormatOptions,
    'databaseFallback' | 'fallback'
  > = {}
): string =>
  entry.title?.trim() ||
  (entry.isDatabase
    ? (options.databaseFallback ?? 'New database')
    : (options.fallback ?? 'Untitled'));

/** Joins ancestor titles with `separator`, collapsing paths longer than `maxBreadcrumbSegments` to `first / … / last`. */
export const formatWorkspaceBreadcrumb = (
  ancestors: readonly WorkspaceHomeAncestor[],
  options: WorkspaceHomeFormatOptions = {}
): string => {
  if (ancestors.length === 0) return '';

  const separator = options.separator ?? ' / ';
  const ellipsis = options.ellipsis ?? '…';
  const maxSegments = options.maxBreadcrumbSegments ?? 2;
  const titles = ancestors.map((ancestor) =>
    formatWorkspaceDocumentTitle(ancestor, options)
  );

  if (maxSegments >= 2 && titles.length > maxSegments) {
    return `${titles[0]}${separator}${ellipsis}${separator}${titles.at(-1)}`;
  }

  return titles.join(separator);
};

/** Flattens newline-separated document preview blocks into a single scannable excerpt separated by ` · ` after heading-like lines. */
export const formatWorkspaceHomeExcerpt = (
  preview: string | null | undefined
): string | null => {
  const blocks = (preview ?? '')
    .split(LINE_BREAK_RUN)
    .map((line) =>
      line.replace(WHITESPACE_RUN, ' ').trim().replace(LEADING_PUNCTUATION, '')
    )
    .filter((line) => MEANINGFUL_GLYPH.test(line));

  if (blocks.length === 0) return null;

  return blocks.reduce(
    (excerpt, block) =>
      `${excerpt}${BLOCK_END_PUNCTUATION.test(excerpt) ? ' ' : ' · '}${block}`
  );
};

/** Parses a stored or raw home view mode value into `'grid'` or `'list'`, falling back safely on unknown input. */
export const parseWorkspaceHomeViewMode = (
  raw: unknown,
  fallback: WorkspaceHomeViewMode = 'grid'
): WorkspaceHomeViewMode => {
  if (raw === 'grid' || raw === '"grid"') return 'grid';
  if (raw === 'list' || raw === '"list"') return 'list';

  return fallback;
};

/** Resolves a time-of-day greeting for `hour` (0-23), optionally addressing the first token of `userName`. */
export const resolveWorkspaceHomeGreeting = (
  hour: number,
  userName?: string | null,
  options: WorkspaceHomeGreetingOptions = {}
): string => {
  const base =
    hour < 12
      ? (options.morning ?? 'Good morning')
      : hour < 18
        ? (options.afternoon ?? 'Good afternoon')
        : (options.evening ?? 'Good evening');
  const firstName = userName?.trim().split(WHITESPACE_RUN)[0];

  return firstName ? `${base}, ${firstName}` : base;
};

/** Projects a raw document search hit into a normalized `WorkspaceHomeCard` with formatted title, excerpt, and breadcrumb. */
export const projectWorkspaceHomeCard = (
  input: WorkspaceHomeCardInput,
  options: WorkspaceHomeFormatOptions = {}
): WorkspaceHomeCard => {
  const ancestors = input.ancestors ?? [];
  const isDatabase = Boolean(input.isDatabase);

  return {
    ancestors,
    breadcrumb: formatWorkspaceBreadcrumb(ancestors, options),
    coverImage: input.coverImage ?? null,
    icon: input.icon ?? null,
    id: input.id,
    isDatabase,
    isFavorite: Boolean(input.isFavorite),
    isShared: Boolean(input.isShared),
    ownerName: input.ownerName ?? null,
    preview: formatWorkspaceHomeExcerpt(input.preview),
    title: formatWorkspaceDocumentTitle(
      { isDatabase, title: input.title },
      options
    ),
    updatedAt: toDate(input.updatedAt),
  };
};

/**
 * Projects `recent`, `favorites`, and deduplicated `shared` home hub lists.
 * Enriches shared documents with covers, excerpts, and ancestors from recent search hits when available.
 */
export const projectWorkspaceHomeLists = (
  {
    favoriteHits = [],
    recentHits = [],
    sharedDocuments = [],
  }: WorkspaceHomeListsInput,
  options: WorkspaceHomeFormatOptions = {}
): WorkspaceHomeLists => {
  const ownerNames = new Map<string, string | null>(
    sharedDocuments.map((doc) => [doc.id, doc.ownerName ?? null])
  );
  const recent = recentHits.map((hit) =>
    projectWorkspaceHomeCard(
      {
        ...hit,
        ownerName: hit.ownerName ?? ownerNames.get(hit.id) ?? null,
      },
      options
    )
  );
  const favorites = favoriteHits.map((hit) =>
    projectWorkspaceHomeCard(
      {
        ...hit,
        ownerName: hit.ownerName ?? ownerNames.get(hit.id) ?? null,
      },
      options
    )
  );

  const sharedHits = new Map(
    recentHits.filter((hit) => hit.isShared).map((hit) => [hit.id, hit])
  );
  const shared: WorkspaceHomeCard[] = [
    ...sharedDocuments.map((doc) => {
      const hit = sharedHits.get(doc.id);

      return projectWorkspaceHomeCard(
        {
          ancestors: hit?.ancestors ?? [],
          coverImage: doc.coverImage ?? hit?.coverImage ?? null,
          icon: doc.icon ?? hit?.icon ?? null,
          id: doc.id,
          isDatabase: Boolean(
            doc.isDatabase ?? doc.database ?? hit?.isDatabase
          ),
          isFavorite: Boolean(doc.isFavorite ?? hit?.isFavorite),
          isShared: true,
          ownerName: doc.ownerName ?? hit?.ownerName ?? null,
          preview: doc.preview ?? hit?.preview ?? null,
          title: doc.title ?? hit?.title ?? null,
          updatedAt: doc.updatedAt,
        },
        options
      );
    }),
    ...[...sharedHits.values()]
      .filter((hit) => !ownerNames.has(hit.id))
      .map((hit) =>
        projectWorkspaceHomeCard(
          {
            ...hit,
            isShared: true,
          },
          options
        )
      ),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  return { favorites, recent, shared };
};

/** Filters home hub cards or document rows case-insensitively across `title`, `preview`, and `breadcrumb`. */
export const filterWorkspaceHomeItems = <
  T extends {
    breadcrumb?: string | null;
    preview?: string | null;
    title?: string | null;
  },
>(
  items: readonly T[],
  query: string
): T[] => {
  const normalized = query.trim().toLowerCase();

  if (!normalized) return [...items];

  return items.filter(
    (item) =>
      (item.title ?? '').toLowerCase().includes(normalized) ||
      (item.preview ?? '').toLowerCase().includes(normalized) ||
      (item.breadcrumb ?? '').toLowerCase().includes(normalized)
  );
};

/** Resolves WAI-ARIA roving tablist keyboard navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`) to the next tab ID. */
export const resolveWorkspaceHomeTabKeyAction = <TTab extends string>(
  tabs: readonly TTab[],
  activeTab: TTab,
  key: string
): TTab | null => {
  if (tabs.length === 0) return null;

  const index = tabs.indexOf(activeTab);
  const current = index === -1 ? 0 : index;
  const last = tabs.length - 1;

  switch (key) {
    case 'ArrowLeft': {
      return tabs[current === 0 ? last : current - 1] ?? null;
    }
    case 'ArrowRight': {
      return tabs[current === last ? 0 : current + 1] ?? null;
    }
    case 'End': {
      return tabs[last] ?? null;
    }
    case 'Home': {
      return tabs[0] ?? null;
    }
    default: {
      return null;
    }
  }
};
