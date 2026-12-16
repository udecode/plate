import { type Descendant, isElementNode, isTextNode } from '../core';

export interface WorkspaceHomeAncestor {
  readonly isDatabase?: boolean;
  readonly title?: string | null;
}

export interface WorkspaceHomeFormatOptions {
  readonly databaseFallback?: string;
  readonly ellipsis?: string;
  readonly fallback?: string;
  readonly maxBreadcrumbSegments?: number;
  readonly separator?: string;
}

export function formatWorkspaceDocumentTitle(
  entry: { readonly isDatabase?: boolean; readonly title?: string | null },
  options: Pick<
    WorkspaceHomeFormatOptions,
    'databaseFallback' | 'fallback'
  > = {}
): string {
  return (
    entry.title?.trim() ||
    (entry.isDatabase
      ? (options.databaseFallback ?? 'New database')
      : (options.fallback ?? 'Untitled'))
  );
}

export function formatWorkspaceBreadcrumb(
  ancestors: readonly WorkspaceHomeAncestor[],
  options: WorkspaceHomeFormatOptions = {}
): string {
  if (ancestors.length === 0) return '';
  const separator = options.separator ?? ' / ';
  const ellipsis = options.ellipsis ?? '…';
  const maxSegments = options.maxBreadcrumbSegments ?? 2;
  const titles = ancestors.map((a) => formatWorkspaceDocumentTitle(a, options));
  if (titles.length <= maxSegments) return titles.join(separator);
  if (maxSegments <= 1) return titles.at(-1) ?? '';
  return [titles[0], ellipsis, titles.at(-1)].join(separator);
}

export function formatWorkspaceHomeExcerpt(
  preview: string | null | undefined,
  maxLength = 160
): string | null {
  if (!preview) return null;
  const collapsed = preview.replace(/\s+/gu, ' ').trim();
  if (!collapsed) return null;
  return collapsed.length <= maxLength
    ? collapsed
    : `${collapsed.slice(0, maxLength).trimEnd()}…`;
}

export interface GroupableWorkspaceVersionEntry {
  readonly createdAt: Date | number | string;
  readonly id: string;
}

export function groupWorkspaceVersionEntries<
  T extends GroupableWorkspaceVersionEntry,
>(
  entries: readonly T[],
  now: Date = new Date()
): Array<{ readonly label: string; readonly items: T[] }> {
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const dayMs = 86_400_000;
  const buckets = new Map<string, T[]>();
  const order = ['Today', 'Yesterday', 'Past 7 days', 'Older'];
  for (const item of entries) {
    const ts =
      item.createdAt instanceof Date
        ? item.createdAt.getTime()
        : typeof item.createdAt === 'number'
          ? item.createdAt
          : Date.parse(item.createdAt);
    const label =
      ts >= startToday
        ? 'Today'
        : ts >= startToday - dayMs
          ? 'Yesterday'
          : ts >= startToday - 7 * dayMs
            ? 'Past 7 days'
            : 'Older';
    const list = buckets.get(label);
    if (list) list.push(item);
    else buckets.set(label, [item]);
  }
  return order.flatMap((label) => {
    const items = buckets.get(label);
    return items && items.length > 0 ? [{ items, label }] : [];
  });
}

export interface WorkspaceTemplateAuthor {
  readonly name?: string | null;
  readonly username?: string | null;
}

export interface WorkspaceTemplateVariableContext {
  readonly author?: WorkspaceTemplateAuthor | null;
  readonly defaultAuthor?: string;
  readonly locale?: string;
  readonly now?: Date;
  readonly variables?: Readonly<Record<string, string>>;
}

const ANY_VAR_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/giu;

export function isWorkspaceDefaultTemplate(entry: {
  readonly isDefault?: boolean;
  readonly kind?: string;
}): boolean {
  return entry.isDefault === true || entry.kind === 'default';
}

export function resolveWorkspaceTemplateAuthor(
  author?: WorkspaceTemplateAuthor | null,
  fallback = 'Workspace member'
): string {
  return author?.name?.trim() || author?.username?.trim() || fallback;
}

export function resolveWorkspaceTemplateText(
  text: string,
  ctx: WorkspaceTemplateVariableContext = {}
): string {
  if (!text.includes('{{')) return text;
  const now = ctx.now ?? new Date();
  const custom = new Map<string, string>();
  for (const [k, v] of Object.entries(ctx.variables ?? {})) {
    custom.set(k.toLowerCase(), v);
  }
  return text.replace(ANY_VAR_RE, (full, raw: string) => {
    const token = raw.toLowerCase();
    const customVal = custom.get(token);
    if (customVal !== undefined) return customVal;
    if (token === 'iso_date') {
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      return `${now.getFullYear()}-${m}-${d}`;
    }
    if (token === 'date') {
      return now.toLocaleDateString(ctx.locale ?? 'en-US', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
    if (token === 'author') {
      return resolveWorkspaceTemplateAuthor(ctx.author, ctx.defaultAuthor);
    }
    return full;
  });
}

export function extractWorkspaceTemplateVariables(
  input: string | readonly Descendant[]
): string[] {
  const found = new Set<string>();
  const scanText = (text: string) => {
    for (const m of text.matchAll(ANY_VAR_RE)) {
      if (m[1]) found.add(m[1].toLowerCase());
    }
  };
  if (typeof input === 'string') {
    scanText(input);
  } else {
    const walk = (nodes: readonly Descendant[]) => {
      for (const n of nodes) {
        if (isTextNode(n)) scanText(n.text);
        else if (isElementNode(n)) walk(n.children);
      }
    };
    walk(input);
  }
  return [...found];
}

export function resolveWorkspaceTemplateValue<T extends readonly Descendant[]>(
  nodes: T,
  ctx: WorkspaceTemplateVariableContext = {}
): Descendant[] {
  const walk = (list: readonly Descendant[]): Descendant[] =>
    list.map((n) => {
      if (isTextNode(n)) {
        return { ...n, text: resolveWorkspaceTemplateText(n.text, ctx) };
      }
      return { ...n, children: walk(n.children) };
    });
  return walk(nodes);
}

export function sanitizeExportStem(
  title?: string | null,
  options: { readonly fallback?: string } = {}
): string {
  const fallback = options.fallback ?? 'untitled';
  const raw = title ?? '';
  let stripped = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const ch = raw[i];
    stripped += code <= 0x1f || '<>:"/\\|?*'.includes(ch) ? ' ' : ch;
  }
  const cleaned = stripped
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+|\.+$/gu, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

export function sanitizeExportFilename(
  title: string | null | undefined,
  extension: string,
  options: { readonly fallback?: string } = {}
): string {
  const stem = sanitizeExportStem(title, options);
  const ext = extension.replace(/^\.+/u, '').toLowerCase();
  return ext ? `${stem}.${ext}` : stem;
}

export function buildExportContentDisposition(filename: string): string {
  const ascii = filename
    .replace(/[^\u0020-\u007E]/gu, '_')
    .replace(/["\\]/gu, '_');
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function parseExportContentDispositionFilename(
  header: string | null | undefined
): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/iu.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // fall through to plain filename
    }
  }
  const plain = /filename\s*=\s*"?([^";\r\n]+)"?/iu.exec(header);
  return plain?.[1]?.trim() || null;
}
