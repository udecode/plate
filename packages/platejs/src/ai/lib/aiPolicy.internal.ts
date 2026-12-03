import {
  createEditorView,
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type Path,
  PLUGINS,
  type Range,
  type RootKey,
  SelectionApi,
  TextApi,
} from '../../core';
import type {
  EditorVisibilityFilter,
  EditorVisibilityPredicate,
} from './editorAgent';

/** Resolved per-block visibility filter for the active document revision. */
export type ResolvedVisibilityFilter = 'allow-all' | EditorVisibilityPredicate;

type CachedVisibilityPredicate = Readonly<{
  predicate: EditorVisibilityPredicate;
  revision: string;
}>;

const visibilityFilterCache = new WeakMap<
  object,
  WeakMap<object, CachedVisibilityPredicate>
>();

/**
 * Validate that `value` is a supported `EditorVisibilityFilter` (`'allow-all'`,
 * a per-block predicate, or `{ forDocument }`).
 *
 * @internal
 */
export const isEditorVisibilityFilter = (
  value: unknown
): value is EditorVisibilityFilter =>
  value === 'allow-all' ||
  typeof value === 'function' ||
  (typeof value === 'object' &&
    value !== null &&
    typeof (value as Readonly<{ forDocument?: unknown }>).forDocument ===
      'function');

/**
 * Compile a document-scoped `{ forDocument }` visibility filter once per stored
 * document revision and cache the resulting predicate per `(filter, editor)`.
 *
 * @internal
 */
export const resolveVisibilityFilter = (
  editor: Editor,
  filter: EditorVisibilityFilter
): ResolvedVisibilityFilter => {
  if (filter === 'allow-all' || typeof filter === 'function') {
    return filter;
  }

  const revision = editor.read.revision();
  let perEditor = visibilityFilterCache.get(filter);
  const cached = perEditor?.get(editor);

  if (cached && cached.revision === revision) {
    return cached.predicate;
  }

  const predicate = filter.forDocument(editor.read.value());

  if (typeof predicate !== 'function') {
    throw new TypeError(
      'EditorVisibilityFilter.forDocument must return a predicate function.'
    );
  }

  if (!perEditor) {
    perEditor = new WeakMap();
    visibilityFilterCache.set(filter, perEditor);
  }
  perEditor.set(editor, { predicate, revision });

  return predicate;
};

const REMOTE_URL_SCHEME_RE = /^(?:https?:|[/\\]{2})/i;
const REMOTE_URL_BASE = 'https://editor.invalid';

const stripControlChars = (input: string): string => {
  let result = '';

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);

    if (code > 0x1f && code !== 0x7f) {
      result += input[index];
    }
  }

  return result;
};
const MARKDOWN_ALT_TEXT_SOURCE =
  '(?:\\\\.|[^\\\\\\[\\]]|\\[(?:\\\\.|[^\\\\\\[\\]])*\\])*';
const MARKDOWN_IMAGE_URL_RE = new RegExp(
  `!\\[${MARKDOWN_ALT_TEXT_SOURCE}\\]\\(\\s*(?:<([^>]+)>|([^)\\r\\n]+?))(?:\\s+(?:"[^"]*"|'[^']*'))?\\s*\\)`,
  'g'
);
const MARKDOWN_REF_IMAGE_RE = new RegExp(
  `!\\[(${MARKDOWN_ALT_TEXT_SOURCE})\\](?:\\[([^\\]]*)\\])?(?!\\()`,
  'g'
);
const MARKDOWN_REF_DEF_RE = /^\s*\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/gm;
const normalizeMarkdownRefLabel = (label: string): string =>
  label.trim().replaceAll(/\s+/g, ' ').toLowerCase();
const HTML_MEDIA_TAG_URL_RE =
  /<(?:audio|embed|iframe|img|source|video)\b[^>]*?\b(?:href|poster|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

const LINK_ELEMENT_TYPES = new Set<string>([PLUGINS.link, 'a']);
const MEDIA_ELEMENT_TYPES = new Set<string>([
  PLUGINS.audio,
  PLUGINS.board,
  PLUGINS.file,
  PLUGINS.image,
  PLUGINS.mediaEmbed,
  PLUGINS.video,
  'img',
  'media_embed',
]);

const URL_PROP_KEYS = ['url', 'src', 'poster'] as const;

/**
 * Return `true` when `filter` permits reading `block` at `path`.
 *
 * @internal
 */
export const isElementAllowed = (
  filter: ResolvedVisibilityFilter,
  block: Element,
  path: Path,
  root?: RootKey
): boolean => {
  if (filter === 'allow-all') return true;

  return Boolean(
    filter(root !== undefined ? { block, path, root } : { block, path })
  );
};

/**
 * Return `true` when `path` and every element ancestor above it pass `filter`.
 *
 * @internal
 */
export const isPathVisible = (
  editor: Editor,
  filter: EditorVisibilityFilter,
  path: Path,
  root?: RootKey
): boolean => {
  if (filter === 'allow-all') return true;

  const resolved = resolveVisibilityFilter(editor, filter);

  if (resolved === 'allow-all') return true;

  for (let depth = 1; depth <= path.length; depth += 1) {
    const ancestorPath = path.slice(0, depth);
    const entry = editor.read.nodes.get(ancestorPath, {
      match: ElementApi.isElement,
    });

    if (entry && !isElementAllowed(resolved, entry[0], entry[1], root)) {
      return false;
    }
  }

  return true;
};

/**
 * Recursively prune hidden element descendants from `node` using `path` as the
 * node's document path. Returns `null` when `node` itself is hidden or when all
 * element children of a block container are hidden.
 *
 * @internal
 */
export const pruneHiddenDescendants = (
  filter: ResolvedVisibilityFilter,
  node: Element,
  path: Path,
  root?: RootKey
): Element | null => {
  if (filter === 'allow-all') return node;
  if (!isElementAllowed(filter, node, path, root)) return null;

  let changed = false;
  let hadElementChildren = false;
  let hadTextChildren = false;
  const nextChildren: Descendant[] = [];

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];

    if (!child) continue;
    if (TextApi.isText(child)) {
      hadTextChildren = true;
      nextChildren.push(child);
      continue;
    }

    hadElementChildren = true;
    const pruned = pruneHiddenDescendants(
      filter,
      child,
      [...path, index],
      root
    );

    if (pruned === null) {
      changed = true;
      continue;
    }

    if (pruned !== child) changed = true;
    nextChildren.push(pruned);
  }

  if (nextChildren.length === 0 && node.children.length > 0) {
    if (hadElementChildren && !hadTextChildren) return null;

    return {
      ...node,
      children: [{ text: '' }],
    };
  }

  if (!changed) return node;

  return {
    ...node,
    children: nextChildren,
  };
};

/**
 * Return `true` when `node`, any element descendant, or any element inside an
 * owned named `childRoots` entry fails `filter`.
 *
 * @internal
 */
export const hasHiddenDescendant = (
  filter: ResolvedVisibilityFilter,
  node: Element,
  path: Path,
  root?: RootKey,
  roots?: Readonly<Record<string, readonly Element[]>>,
  visitedRoots?: Set<string>
): boolean => {
  if (filter === 'allow-all') return false;
  if (!isElementAllowed(filter, node, path, root)) return true;

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];

    if (
      child &&
      ElementApi.isElement(child) &&
      hasHiddenDescendant(
        filter,
        child,
        [...path, index],
        root,
        roots,
        visitedRoots
      )
    ) {
      return true;
    }
  }

  if (roots) {
    const { childRoots } = node as { childRoots?: Record<string, unknown> };

    if (childRoots && typeof childRoots === 'object') {
      const seen = visitedRoots ?? new Set<string>();

      for (const childRootKey of Object.values(childRoots)) {
        if (
          typeof childRootKey !== 'string' ||
          seen.has(childRootKey) ||
          !Object.hasOwn(roots, childRootKey)
        ) {
          continue;
        }

        seen.add(childRootKey);
        const rootNodes = roots[childRootKey];

        if (!rootNodes) continue;

        for (let index = 0; index < rootNodes.length; index += 1) {
          const rootNode = rootNodes[index];

          if (
            rootNode &&
            ElementApi.isElement(rootNode) &&
            hasHiddenDescendant(
              filter,
              rootNode,
              [index],
              childRootKey,
              roots,
              seen
            )
          ) {
            return true;
          }
        }
      }
    }
  }

  return false;
};

/**
 * Return `true` when `range` endpoints and every intersecting element (block or
 * inline) pass `filter` within the range's actual root.
 *
 * @internal
 */
export const isRangeVisible = (
  editor: Editor,
  filter: EditorVisibilityFilter,
  range: Range,
  root?: RootKey
): boolean => {
  if (filter === 'allow-all') return true;

  const rangeRoot = SelectionApi.root(range) ?? root;
  const view =
    rangeRoot !== undefined && rangeRoot !== editor.read.view.root()
      ? createEditorView(editor, { root: rangeRoot })
      : editor;
  const localRange: Range = {
    anchor: { offset: range.anchor.offset, path: range.anchor.path },
    focus: { offset: range.focus.offset, path: range.focus.path },
  };

  const resolved = resolveVisibilityFilter(editor, filter);

  if (resolved === 'allow-all') return true;

  if (!isPathVisible(view, resolved, localRange.anchor.path, rangeRoot)) {
    return false;
  }
  if (!isPathVisible(view, resolved, localRange.focus.path, rangeRoot)) {
    return false;
  }

  for (const [node, path] of view.read.nodes.entries({
    at: localRange,
    match: ElementApi.isElement,
  })) {
    if (!isElementAllowed(resolved, node, path, rangeRoot)) {
      return false;
    }
  }

  return true;
};

const hasChildRootRefs = (items: readonly Descendant[]): boolean => {
  for (const item of items) {
    if (!ElementApi.isElement(item)) continue;

    const { childRoots } = item as {
      childRoots?: Record<string, unknown>;
    };

    if (
      childRoots &&
      typeof childRoots === 'object' &&
      Object.keys(childRoots).length > 0
    ) {
      return true;
    }

    if (hasChildRootRefs(item.children)) return true;
  }

  return false;
};

/**
 * Build a Markdown serialization document for `nodes` whose referenced named
 * `childRoots` are recursively pruned with `filter` under their own root keys
 * and paths.
 *
 * @internal
 */
export const buildFilteredSerializeDocument = (
  editor: Editor,
  nodes: readonly Element[],
  filter: EditorVisibilityFilter,
  options?: Readonly<{ includeRecords?: boolean }>
) => {
  const includeRecords = options?.includeRecords !== false;
  const needsRoots = hasChildRootRefs(nodes);

  if (!includeRecords && !needsRoots) {
    return { children: [...nodes] };
  }

  const value = editor.read.value();
  const resolved = resolveVisibilityFilter(editor, filter);
  const root = editor.read.view.root();
  let roots: Record<string, Element[]> | undefined;

  if (needsRoots && value.roots) {
    const queue: string[] = [];
    const visited = new Set<string>();
    const collectChildRoots = (items: readonly Descendant[]) => {
      for (const item of items) {
        if (!ElementApi.isElement(item)) continue;

        const { childRoots } = item as {
          childRoots?: Record<string, unknown>;
        };

        if (childRoots && typeof childRoots === 'object') {
          for (const key of Object.values(childRoots)) {
            if (typeof key === 'string' && !visited.has(key)) {
              visited.add(key);
              queue.push(key);
            }
          }
        }

        collectChildRoots(item.children);
      }
    };

    collectChildRoots(nodes);

    while (queue.length > 0) {
      const key = queue.shift();

      if (!key || !Object.hasOwn(value.roots, key)) continue;

      const rootNodes = value.roots[key];

      if (!rootNodes) continue;

      const filteredRootNodes: Element[] = [];

      for (let index = 0; index < rootNodes.length; index += 1) {
        const child = rootNodes[index];

        if (!child || !ElementApi.isElement(child)) continue;

        const pruned = pruneHiddenDescendants(resolved, child, [index], key);

        if (pruned) filteredRootNodes.push(pruned);
      }

      roots ??= {};
      roots[key] = filteredRootNodes;
      collectChildRoots(filteredRootNodes);
    }
  }

  return {
    children: [...nodes],
    ...(includeRecords &&
    value.records &&
    (root === undefined || root === 'main')
      ? { records: value.records }
      : {}),
    ...(roots ? { roots } : {}),
  };
};

/**
 * Return `true` when `url` resolves to a remote network origin (`http:`,
 * `https:`, protocol-relative `//`, or WHATWG backslash forms like `/\` or `\\`).
 *
 * @internal
 */
export const isRemoteMediaUrl = (url: string): boolean => {
  const cleaned = stripControlChars(url).trim();

  if (!cleaned) return false;
  if (REMOTE_URL_SCHEME_RE.test(cleaned)) return true;

  try {
    const parsed = new URL(cleaned, REMOTE_URL_BASE);

    return (
      parsed.origin !== REMOTE_URL_BASE &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    );
  } catch {
    return false;
  }
};

const isDisallowedRemoteUrl = (
  url: string,
  allowRemoteMediaUrl?: (url: string) => boolean
): boolean => {
  if (!isRemoteMediaUrl(url)) return false;

  return allowRemoteMediaUrl?.(url) !== true;
};

const isMediaLikeElement = (node: Element): boolean =>
  MEDIA_ELEMENT_TYPES.has(node.type);

const collectNestedRecordUrls = (
  value: unknown,
  allowRemoteMediaUrl: ((url: string) => boolean) | undefined,
  found: string[],
  seen: Set<object>
): void => {
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectNestedRecordUrls(item, allowRemoteMediaUrl, found, seen);
    }

    return;
  }

  for (const [key, entry] of Object.entries(value)) {
    if (
      typeof entry === 'string' &&
      (key === 'url' || key === 'src' || key === 'poster' || key === 'href')
    ) {
      if (isDisallowedRemoteUrl(entry, allowRemoteMediaUrl)) {
        found.push(entry);
      }
    } else if (entry && typeof entry === 'object') {
      collectNestedRecordUrls(entry, allowRemoteMediaUrl, found, seen);
    }
  }
};

const getElementDisallowedMediaUrls = (
  node: Element,
  allowRemoteMediaUrl?: (url: string) => boolean
): string[] => {
  if (LINK_ELEMENT_TYPES.has(node.type)) return [];

  const found: string[] = [];
  const record = node as Readonly<Record<string, unknown>>;
  const mediaElement = isMediaLikeElement(node);

  for (const key of URL_PROP_KEYS) {
    const value = record[key];

    if (
      typeof value === 'string' &&
      isDisallowedRemoteUrl(value, allowRemoteMediaUrl)
    ) {
      found.push(value);
    }
  }

  if (mediaElement) {
    const { href } = record;

    if (
      typeof href === 'string' &&
      isDisallowedRemoteUrl(href, allowRemoteMediaUrl)
    ) {
      found.push(href);
    }

    const seen = new Set<object>();

    for (const [key, value] of Object.entries(record)) {
      if (key === 'children' || key === 'type') continue;
      if (value && typeof value === 'object') {
        collectNestedRecordUrls(value, allowRemoteMediaUrl, found, seen);
      }
    }
  }

  return found;
};

const STRUCTURED_MEDIA_URL_KEYS = new Set([
  'action',
  'formAction',
  'poster',
  'src',
  'url',
]);
const MAX_STRUCTURED_MEDIA_SCAN_DEPTH = 24;

const collectStructuredBlockMediaUrls = (
  value: unknown,
  allowRemoteMediaUrl: ((url: string) => boolean) | undefined,
  found: string[],
  seen: Set<object>,
  depth: number
): void => {
  if (!value || typeof value !== 'object') return;
  if (depth > MAX_STRUCTURED_MEDIA_SCAN_DEPTH || seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectStructuredBlockMediaUrls(
        item,
        allowRemoteMediaUrl,
        found,
        seen,
        depth + 1
      );
    }

    return;
  }

  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' && STRUCTURED_MEDIA_URL_KEYS.has(key)) {
      if (isDisallowedRemoteUrl(entry, allowRemoteMediaUrl)) {
        found.push(entry);
      }
    } else if (entry && typeof entry === 'object') {
      collectStructuredBlockMediaUrls(
        entry,
        allowRemoteMediaUrl,
        found,
        seen,
        depth + 1
      );
    }
  }
};

/**
 * Recursively collect unapproved remote media/action URLs (`src`, `poster`,
 * `url`, `action`, `formAction`) inside structured-block properties at bounded
 * depth while leaving navigation `href` to scheme and adapter policy.
 *
 * @internal
 */
export const findDisallowedRemoteMediaUrlsInStructuredBlock = (
  props: Readonly<Record<string, unknown>>,
  allowRemoteMediaUrl?: (url: string) => boolean
): readonly string[] => {
  const found: string[] = [];

  collectStructuredBlockMediaUrls(
    props,
    allowRemoteMediaUrl,
    found,
    new Set<object>(),
    0
  );

  return found;
};

/**
 * Collect all unapproved remote media URLs present in `nodes`.
 *
 * @internal
 */
export const findDisallowedRemoteMediaUrls = (
  nodes: readonly Descendant[],
  allowRemoteMediaUrl?: (url: string) => boolean
): string[] => {
  const found: string[] = [];

  const walk = (items: readonly Descendant[]) => {
    for (const item of items) {
      if (!ElementApi.isElement(item)) continue;

      found.push(...getElementDisallowedMediaUrls(item, allowRemoteMediaUrl));
      walk(item.children);
    }
  };

  walk(nodes);

  return [...new Set(found)];
};

/**
 * Collect unapproved remote media URLs from raw Markdown image or HTML media
 * tags so exfiltration attempts are refused even when no image plugin is
 * installed.
 *
 * @internal
 */
export const findDisallowedRemoteMediaUrlsInMarkdown = (
  markdown: string,
  allowRemoteMediaUrl?: (url: string) => boolean
): string[] => {
  const found: string[] = [];

  for (const match of markdown.matchAll(MARKDOWN_IMAGE_URL_RE)) {
    const url = (match[1] ?? match[2])?.trim();

    if (url && isDisallowedRemoteUrl(url, allowRemoteMediaUrl)) {
      found.push(url);
    }
  }

  const referencedLabels = new Set<string>();

  for (const match of markdown.matchAll(MARKDOWN_REF_IMAGE_RE)) {
    const rawLabel =
      match[2] && match[2].trim().length > 0 ? match[2] : match[1];
    const label = rawLabel ? normalizeMarkdownRefLabel(rawLabel) : '';

    if (label) referencedLabels.add(label);
  }

  if (referencedLabels.size > 0) {
    for (const match of markdown.matchAll(MARKDOWN_REF_DEF_RE)) {
      const label = match[1] ? normalizeMarkdownRefLabel(match[1]) : '';
      const url = (match[2] ?? match[3])?.trim();

      if (
        label &&
        url &&
        referencedLabels.has(label) &&
        isDisallowedRemoteUrl(url, allowRemoteMediaUrl)
      ) {
        found.push(url);
      }
    }
  }

  for (const match of markdown.matchAll(HTML_MEDIA_TAG_URL_RE)) {
    const url = match[1] ?? match[2] ?? match[3];

    if (url && isDisallowedRemoteUrl(url, allowRemoteMediaUrl)) {
      found.push(url);
    }
  }

  return [...new Set(found)];
};

const stripDisallowedUrlsDeep = (
  value: unknown,
  allowRemoteMediaUrl?: (url: string) => boolean
): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) =>
      stripDisallowedUrlsDeep(item, allowRemoteMediaUrl)
    );
  }

  const next: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (
      typeof entry === 'string' &&
      (key === 'url' || key === 'src' || key === 'poster' || key === 'href') &&
      isDisallowedRemoteUrl(entry, allowRemoteMediaUrl)
    ) {
      continue;
    }

    next[key] = stripDisallowedUrlsDeep(entry, allowRemoteMediaUrl);
  }

  return next;
};

/**
 * Sanitize `nodes` by stripping unapproved remote media elements or URL
 * attributes. Returns the sanitized node list and every removed URL.
 *
 * @internal
 */
export const sanitizeRemoteMediaNodes = (
  nodes: readonly Descendant[],
  allowRemoteMediaUrl?: (url: string) => boolean
): Readonly<{ nodes: Descendant[]; removedUrls: readonly string[] }> => {
  const removedUrls: string[] = [];

  const sanitizeList = (
    items: readonly Descendant[]
  ): Readonly<{ changed: boolean; nodes: Descendant[] }> => {
    let changed = false;
    const output: Descendant[] = [];

    for (const item of items) {
      if (!ElementApi.isElement(item)) {
        output.push(item);
        continue;
      }

      const disallowed = getElementDisallowedMediaUrls(
        item,
        allowRemoteMediaUrl
      );

      if (disallowed.length > 0) {
        changed = true;
        removedUrls.push(...disallowed);

        if (
          isMediaLikeElement(item) ||
          item.children.every((child) => TextApi.isText(child) && !child.text)
        ) {
          continue;
        }

        const sanitizedRecord = stripDisallowedUrlsDeep(
          item,
          allowRemoteMediaUrl
        ) as Record<string, unknown>;
        const nextChildren = sanitizeList(item.children).nodes;

        output.push({
          ...sanitizedRecord,
          children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
          type: item.type,
        });
        continue;
      }

      const childrenResult = sanitizeList(item.children);

      if (childrenResult.nodes.length === 0 && item.children.length > 0) {
        changed = true;

        if (item.children.every((child) => ElementApi.isElement(child))) {
          continue;
        }

        output.push({ ...item, children: [{ text: '' }] });
        continue;
      }

      if (childrenResult.changed) {
        changed = true;
        output.push({
          ...item,
          children: childrenResult.nodes,
        });
      } else {
        output.push(item);
      }
    }

    return { changed, nodes: output };
  };

  return {
    nodes: sanitizeList(nodes).nodes,
    removedUrls: [...new Set(removedUrls)],
  };
};
