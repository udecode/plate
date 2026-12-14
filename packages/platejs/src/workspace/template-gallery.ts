import {
  type Descendant,
  isPersistedDocument,
  type PersistedDocument,
  type Value,
} from '../core';
import { deriveDocumentValue } from '../facade';

/** Origin of a template entry in a workspace template gallery. */
export type WorkspaceTemplateKind = 'builtin' | 'custom';

/** Filter value matching all templates, workspace built-ins, user templates, or a specific category. */
export type WorkspaceTemplateFilter<TCategory extends string = string> =
  | 'all'
  | 'mine'
  | 'workspace'
  | TCategory;

/** Optional author identity fields substituted into `{{author}}` template variables. */
export type WorkspaceTemplateAuthor = {
  name?: string | null;
  username?: string | null;
};

/** Dynamic context substituted into `{{date}}`, `{{iso_date}}`, `{{author}}`, and custom variables. */
export type WorkspaceTemplateVariableContext = {
  author?: WorkspaceTemplateAuthor | null;
  defaultAuthor?: string;
  locale?: string;
  now?: Date;
  variables?: Readonly<Record<string, string>>;
};

/** Normalized template catalog item rendered in a workspace template gallery. */
export type WorkspaceTemplateItem<TCategory extends string = string> = {
  category: TCategory | null;
  description: string;
  icon: string | null;
  id: string;
  key: string;
  kind: WorkspaceTemplateKind;
  label: string;
  tint: string;
  titleTemplate: string;
  value: Value;
};

/** Persisted selection identifying a workspace's default template for newly created documents. */
export type WorkspaceDefaultTemplateSelection = {
  icon?: string | null;
  id: string;
  kind: WorkspaceTemplateKind;
  title: string;
};

/** Variable-resolved title, full preview value, compact card preview slice, and detected variable tokens. */
export type WorkspaceTemplatePreview = {
  compactValue: Value;
  title: string;
  value: Value;
  variables: string[];
};

/** Options filtering and selecting items inside `filterWorkspaceTemplates`. */
export type FilterWorkspaceTemplatesOptions<TCategory extends string = string> =
  {
    filter?: WorkspaceTemplateFilter<TCategory>;
    query?: string;
    selectedKey?: string | null;
  };

/** Filtered template lists, active selection, and per-filter count helper returned by `filterWorkspaceTemplates`. */
export type WorkspaceTemplateGalleryState<
  TCategory extends string,
  TItem extends WorkspaceTemplateItem<TCategory>,
> = {
  countFor: (filter: WorkspaceTemplateFilter<TCategory>) => number;
  query: string;
  searched: TItem[];
  selected: TItem | null;
  visible: TItem[];
};

/** Preview slice options for `resolveWorkspaceTemplatePreview`. */
export type ResolveWorkspaceTemplatePreviewOptions = {
  compactBlocks?: number;
};

const BUILTIN_VARIABLE_RE = /\{\{\s*(date|iso_date|author)\s*\}\}/gi;
const ANY_VARIABLE_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

const padTwo = (value: number): string => String(value).padStart(2, '0');

const formatIsoDate = (date: Date): string =>
  `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`;

const formatReadableDate = (date: Date, locale = 'en-US'): string =>
  date.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

/** Resolves a display author name from `author.name`, `author.username`, or `fallback`. */
export const resolveWorkspaceTemplateAuthor = (
  author?: WorkspaceTemplateAuthor | null,
  fallback = 'Workspace member'
): string => author?.name?.trim() || author?.username?.trim() || fallback;

/** Substitutes `{{date}}`, `{{iso_date}}`, `{{author}}`, and optional custom variables in `text`. */
export const resolveWorkspaceTemplateText = (
  text: string,
  ctx: WorkspaceTemplateVariableContext = {}
): string => {
  if (!text.includes('{{')) return text;

  const now = ctx.now ?? new Date();
  const customMap = ctx.variables
    ? new Map(
        Object.entries(ctx.variables).map(([key, val]) => [
          key.toLowerCase(),
          val,
        ])
      )
    : null;

  return text.replace(ANY_VARIABLE_RE, (fullMatch, rawToken: string) => {
    const token = rawToken.toLowerCase();

    const customValue = customMap?.get(token);

    if (customValue !== undefined) {
      return customValue;
    }

    switch (token) {
      case 'author': {
        return resolveWorkspaceTemplateAuthor(ctx.author, ctx.defaultAuthor);
      }
      case 'date': {
        return formatReadableDate(now, ctx.locale);
      }
      case 'iso_date': {
        return formatIsoDate(now);
      }
      default: {
        return fullMatch;
      }
    }
  });
};

const resolveNodes = (
  nodes: readonly Descendant[],
  ctx: WorkspaceTemplateVariableContext
): Descendant[] =>
  nodes.map((node) => {
    if ('text' in node && typeof node.text === 'string') {
      const nextText = resolveWorkspaceTemplateText(node.text, ctx);

      return nextText === node.text ? node : { ...node, text: nextText };
    }
    if ('children' in node && Array.isArray(node.children)) {
      return { ...node, children: resolveNodes(node.children, ctx) };
    }

    return node;
  });

/** Resolves template variable tokens across a Plate `Value` without mutating input nodes. */
export function resolveWorkspaceTemplateValue(
  value: Value,
  ctx?: WorkspaceTemplateVariableContext
): Value;
/** Resolves template variable tokens across a `PersistedDocument` without mutating input nodes. */
export function resolveWorkspaceTemplateValue(
  value: PersistedDocument,
  ctx?: WorkspaceTemplateVariableContext
): PersistedDocument;
/** Resolves template variable tokens across either a `Value` or `PersistedDocument` union without mutating input nodes. */
export function resolveWorkspaceTemplateValue(
  value: PersistedDocument | Value,
  ctx?: WorkspaceTemplateVariableContext
): PersistedDocument | Value;
export function resolveWorkspaceTemplateValue(
  value: PersistedDocument | Value,
  ctx: WorkspaceTemplateVariableContext = {}
): PersistedDocument | Value {
  const resolved: WorkspaceTemplateVariableContext = {
    ...ctx,
    now: ctx.now ?? new Date(),
  };

  if (isPersistedDocument(value)) {
    return {
      ...value,
      document: deriveDocumentValue(value.document, {
        children: resolveNodes(value.document.children, resolved) as Value,
      }),
    };
  }

  return resolveNodes(value, resolved) as Value;
}

const collectVariableTokens = (
  text: string,
  found: Set<string>,
  allowedCustom: ReadonlySet<string> | null
): void => {
  if (!text.includes('{{')) return;

  if (!allowedCustom || allowedCustom.size === 0) {
    for (const match of text.matchAll(BUILTIN_VARIABLE_RE)) {
      const token = match[1]?.toLowerCase();

      if (token) found.add(`{{${token}}}`);
    }

    return;
  }

  for (const match of text.matchAll(ANY_VARIABLE_RE)) {
    const token = match[1]?.toLowerCase();

    if (
      token &&
      (token === 'date' ||
        token === 'iso_date' ||
        token === 'author' ||
        allowedCustom.has(token))
    ) {
      found.add(`{{${token}}}`);
    }
  }
};

const walkTemplateNodesForVariables = (
  nodes: readonly Descendant[],
  found: Set<string>,
  allowedCustom: ReadonlySet<string> | null
): void => {
  for (const node of nodes) {
    if ('text' in node && typeof node.text === 'string') {
      collectVariableTokens(node.text, found, allowedCustom);
    } else if ('children' in node && Array.isArray(node.children)) {
      walkTemplateNodesForVariables(node.children, found, allowedCustom);
    }
  }
};

/** Extracts sorted unique recognized `{{variable}}` tokens from a template title and `Value` or `PersistedDocument`. */
export const extractWorkspaceTemplateVariables = (
  title: string | null | undefined,
  value: PersistedDocument | Value | null | undefined,
  extraNames?: readonly string[]
): string[] => {
  const found = new Set<string>();
  const allowedCustom =
    extraNames && extraNames.length > 0
      ? new Set(extraNames.map((name) => name.trim().toLowerCase()))
      : null;

  if (title) {
    collectVariableTokens(title, found, allowedCustom);
  }
  if (value) {
    const children = isPersistedDocument(value)
      ? value.document.children
      : value;

    walkTemplateNodesForVariables(children, found, allowedCustom);
  }

  return [...found].sort();
};

/** Returns whether a template item matches the active gallery source or category filter. */
export const matchesWorkspaceTemplateFilter = <
  TCategory extends string = string,
>(
  item: Pick<WorkspaceTemplateItem<TCategory>, 'category' | 'kind'>,
  filter: WorkspaceTemplateFilter<TCategory>
): boolean =>
  filter === 'all' ||
  (filter === 'workspace' && item.kind === 'builtin') ||
  (filter === 'mine' && item.kind === 'custom') ||
  item.category === filter;

/** Filters workspace templates by search query and active category/source, returning counts and active selection. */
export const filterWorkspaceTemplates = <
  TCategory extends string,
  TItem extends WorkspaceTemplateItem<TCategory>,
>(
  items: readonly TItem[],
  options: FilterWorkspaceTemplatesOptions<TCategory> = {}
): WorkspaceTemplateGalleryState<TCategory, TItem> => {
  const filter: WorkspaceTemplateFilter<TCategory> = options.filter ?? 'all';
  const query = (options.query ?? '').trim().toLowerCase();
  const searched = query
    ? items.filter((item) =>
        [item.label, item.description, item.category ?? '']
          .join(' ')
          .toLowerCase()
          .includes(query)
      )
    : [...items];
  const visible = searched.filter((item) =>
    matchesWorkspaceTemplateFilter(item, filter)
  );
  const selected =
    visible.find((item) => item.key === options.selectedKey) ??
    visible[0] ??
    null;

  return {
    countFor: (nextFilter) =>
      searched.filter((item) =>
        matchesWorkspaceTemplateFilter(item, nextFilter)
      ).length,
    query,
    searched,
    selected,
    visible,
  };
};

/** Resolves full and compact variable-substituted preview payloads plus variable chips for one template item. */
export const resolveWorkspaceTemplatePreview = (
  item: Pick<WorkspaceTemplateItem, 'titleTemplate' | 'value'>,
  ctx: WorkspaceTemplateVariableContext = {},
  options: ResolveWorkspaceTemplatePreviewOptions = {}
): WorkspaceTemplatePreview => {
  const compactBlocks = options.compactBlocks ?? 5;
  const resolvedCtx: WorkspaceTemplateVariableContext = {
    ...ctx,
    now: ctx.now ?? new Date(),
  };
  const extraNames = resolvedCtx.variables
    ? Object.keys(resolvedCtx.variables)
    : undefined;

  return {
    compactValue: resolveWorkspaceTemplateValue(
      item.value.slice(0, compactBlocks),
      resolvedCtx
    ),
    title: resolveWorkspaceTemplateText(item.titleTemplate, resolvedCtx),
    value: resolveWorkspaceTemplateValue(item.value, resolvedCtx),
    variables: extractWorkspaceTemplateVariables(
      item.titleTemplate,
      item.value,
      extraNames
    ),
  };
};

/** Returns `true` when `selection` matches the given template `kind` and `id`. */
export const isWorkspaceDefaultTemplate = (
  selection: WorkspaceDefaultTemplateSelection | null | undefined,
  kind: WorkspaceTemplateKind,
  id: string
): boolean => selection?.kind === kind && selection.id === id;

/** Safely parses a JSON-serialized `WorkspaceDefaultTemplateSelection`, returning `null` on invalid input. */
export const parseWorkspaceDefaultTemplate = (
  raw: string | null | undefined
): WorkspaceDefaultTemplateSelection | null => {
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== 'object' || parsed === null) return null;

    const record = parsed as Record<string, unknown>;

    if (
      typeof record.id !== 'string' ||
      record.id.length === 0 ||
      (record.kind !== 'builtin' && record.kind !== 'custom') ||
      typeof record.title !== 'string'
    ) {
      return null;
    }

    const icon =
      record.icon === undefined || record.icon === null
        ? (record.icon ?? null)
        : typeof record.icon === 'string'
          ? record.icon
          : null;

    return {
      icon,
      id: record.id,
      kind: record.kind,
      title: record.title,
    };
  } catch {
    return null;
  }
};
