import {
  type DocumentJSON,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  valueOf,
} from '../../core';
import {
  composeLenses,
  type EditorLens,
  EditorLensError,
  lensesOf,
} from '../../lens';
import { stripAsciiControlChars } from '../blocks/text-safety';
import { normalizeRoot, selectionRootOf } from './aiTree.internal';

const AI_PLUGINS = Object.freeze({
  audio: 'audio',
  board: 'board',
  file: 'file',
  image: 'image',
  link: 'link',
  mediaEmbed: 'mediaEmbed',
  video: 'video',
});

const BOUND_EDITOR_LENSES = new WeakMap<Editor, EditorLens>();

export const getEditorEffectiveLens = (
  editor: Editor,
  explicitLens?: AIVisibilityLens
): EditorLens | null => {
  const installed = lensesOf(editor);
  const bound = BOUND_EDITOR_LENSES.get(editor);
  const extra =
    explicitLens && explicitLens !== 'allow-all' ? [explicitLens] : [];
  const all: EditorLens[] = [...installed];
  if (bound && !all.includes(bound)) all.push(bound);
  for (const item of extra) {
    if (!all.includes(item)) all.push(item);
  }
  if (all.length === 0) return null;
  if (all.length === 1) return all[0];
  return composeLenses('ai-effective', all);
};

export const isEditorLensView = (editor: Editor): boolean =>
  lensesOf(editor).length > 0 || BOUND_EDITOR_LENSES.has(editor);

/** Visibility policy option accepted by Plate AI entrypoints. */
export type AIVisibilityLens = 'allow-all' | EditorLens;

/**
 * Validate that `value` is `'allow-all'` or an `EditorLens` handle created
 * with `defineLens` or `composeLenses`.
 *
 * @internal
 */
export const isAIVisibilityLens = (value: unknown): value is AIVisibilityLens =>
  value === 'allow-all' ||
  (typeof value === 'object' &&
    value !== null &&
    (value as Readonly<{ '~lens.handle'?: unknown }>)['~lens.handle'] === true);

const isLensRootAllowed = (
  lens: EditorLens | null | undefined,
  rootName: string,
  doc?: DocumentJSON
): boolean => {
  if (!lens) return true;
  const def = lens.definition;
  if (!def.roots) return true;
  try {
    const prepared =
      typeof def.prepare === 'function' && doc ? def.prepare(doc) : undefined;
    if (typeof def.roots === 'function') {
      return Boolean(def.roots(rootName));
    }
    if (typeof def.roots.allow === 'function') {
      return Boolean(def.roots.allow(rootName, { prepared }));
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Resolve and validate the effective lens for an AI entrypoint. Fails closed
 * when an unconfined editor omits `lens`; accepts `lens: undefined` when
 * `editor` already carries an installed lens.
 *
 * @internal
 */
export const resolveAILens = (
  editor: Editor,
  lens: AIVisibilityLens | undefined,
  apiName: string
): EditorLens | null => {
  if (lens === undefined) {
    if (isEditorLensView(editor)) return getEditorEffectiveLens(editor);

    throw new TypeError(
      `${apiName} requires lens to be "allow-all" or an EditorLens when given an unconfined editor.`
    );
  }
  if (!isAIVisibilityLens(lens)) {
    throw new TypeError(
      `${apiName} requires lens to be "allow-all" or an EditorLens.`
    );
  }
  return getEditorEffectiveLens(editor, lens);
};

/**
 * Validate `lens` and verify the active root is visible under it, returning
 * `editor` when visible or `null` when the active root is hidden.
 *
 * @internal
 */
export const tryResolveAILensView = (
  editor: Editor,
  lens: AIVisibilityLens | undefined,
  apiName: string,
  root?: string
): Editor | null => {
  try {
    const effective = resolveAILens(editor, lens, apiName);
    if (effective) {
      const activeRoot =
        normalizeRoot(root) ?? selectionRootOf(editor.selection) ?? 'main';
      if (!isLensRootAllowed(effective, activeRoot, valueOf(editor))) {
        return null;
      }
    }
    return editor;
  } catch (error) {
    if (error instanceof EditorLensError && error.code === 'hidden-target') {
      return null;
    }

    throw error;
  }
};

const REMOTE_URL_SCHEME_RE = /^(?:https?:|[/\\]{2})/i;
const REMOTE_URL_BASE = 'https://editor.invalid';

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

const LINK_ELEMENT_TYPES = new Set<string>([AI_PLUGINS.link, 'a']);
const MEDIA_ELEMENT_TYPES = new Set<string>([
  AI_PLUGINS.audio,
  AI_PLUGINS.board,
  AI_PLUGINS.file,
  AI_PLUGINS.image,
  AI_PLUGINS.mediaEmbed,
  AI_PLUGINS.video,
  'img',
  'media_embed',
]);

const URL_PROP_KEYS = ['url', 'src', 'poster'] as const;

/**
 * Build a Markdown serialization document for `nodes` from an already
 * lens-confined `editor` view, carrying only visible referenced `childRoots`
 * and visible records.
 *
 * @internal
 */
export const buildSerializeDocument = (
  editor: Editor,
  nodes: readonly ElementNode[],
  options?: Readonly<{
    includeRecords?: boolean;
    lens?: AIVisibilityLens;
    root?: string;
  }>
) => {
  const includeRecords = options?.includeRecords !== false;
  const references = new Set<string>();
  const collect = (items: readonly NodeJSON[]) => {
    for (const item of items) {
      if (!isElementNode(item)) continue;
      const { childRoots } = item;
      if (childRoots && typeof childRoots === 'object') {
        for (const key of Object.values(childRoots)) {
          if (typeof key === 'string' && key) references.add(key);
        }
      }
      collect(item.children);
    }
  };
  collect(nodes);

  if (!includeRecords && references.size === 0) return { children: [...nodes] };

  const effectiveLens = getEditorEffectiveLens(editor, options?.lens);
  const rawValue = valueOf(editor);
  const value = effectiveLens ? effectiveLens.projectValue(rawValue) : rawValue;
  const root = normalizeRoot(
    options?.root ?? selectionRootOf(editor.selection)
  );
  let roots: Record<string, ElementNode[]> | undefined;
  if (value.roots) {
    // Set iteration visits newly referenced roots once, including cycles.
    for (const key of references) {
      if (!Object.hasOwn(value.roots, key)) continue;
      const children = value.roots[key]?.filter(isElementNode);
      if (!children) continue;
      roots ??= {};
      roots[key] = children;
      collect(children);
    }
  }

  return {
    children: [...nodes],
    ...(includeRecords && value.records && root === undefined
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
  const cleaned = stripAsciiControlChars(url).trim();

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

const isMediaLikeElement = (node: ElementNode): boolean =>
  MEDIA_ELEMENT_TYPES.has(node.type);

const NESTED_MEDIA_URL_KEYS = new Set(['href', 'poster', 'src', 'url']);
const STRUCTURED_MEDIA_URL_KEYS = new Set([
  'action',
  'formAction',
  'poster',
  'src',
  'url',
]);
const MAX_STRUCTURED_MEDIA_SCAN_DEPTH = 24;

const collectDisallowedObjectUrls = (
  value: unknown,
  urlKeys: ReadonlySet<string>,
  allowRemoteMediaUrl: ((url: string) => boolean) | undefined,
  found: string[],
  seen: Set<object>,
  maxDepth: number,
  depth = 0
): void => {
  if (!value || typeof value !== 'object') return;
  if (depth > maxDepth || seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectDisallowedObjectUrls(
        item,
        urlKeys,
        allowRemoteMediaUrl,
        found,
        seen,
        maxDepth,
        depth + 1
      );
    }

    return;
  }

  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' && urlKeys.has(key)) {
      if (isDisallowedRemoteUrl(entry, allowRemoteMediaUrl)) {
        found.push(entry);
      }
    } else if (entry && typeof entry === 'object') {
      collectDisallowedObjectUrls(
        entry,
        urlKeys,
        allowRemoteMediaUrl,
        found,
        seen,
        maxDepth,
        depth + 1
      );
    }
  }
};

const getElementDisallowedMediaUrls = (
  node: ElementNode,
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
        collectDisallowedObjectUrls(
          value,
          NESTED_MEDIA_URL_KEYS,
          allowRemoteMediaUrl,
          found,
          seen,
          Number.POSITIVE_INFINITY
        );
      }
    }
  }

  return found;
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

  collectDisallowedObjectUrls(
    props,
    STRUCTURED_MEDIA_URL_KEYS,
    allowRemoteMediaUrl,
    found,
    new Set<object>(),
    MAX_STRUCTURED_MEDIA_SCAN_DEPTH
  );

  return found;
};

/**
 * Collect all unapproved remote media URLs present in `nodes`.
 *
 * @internal
 */
export const findDisallowedRemoteMediaUrls = (
  nodes: readonly NodeJSON[],
  allowRemoteMediaUrl?: (url: string) => boolean
): string[] => {
  const found: string[] = [];

  const walk = (items: readonly NodeJSON[]) => {
    for (const item of items) {
      if (!isElementNode(item)) continue;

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
  nodes: readonly NodeJSON[],
  allowRemoteMediaUrl?: (url: string) => boolean
): Readonly<{ nodes: NodeJSON[]; removedUrls: readonly string[] }> => {
  const removedUrls: string[] = [];

  const sanitizeList = (
    items: readonly NodeJSON[]
  ): Readonly<{ changed: boolean; nodes: NodeJSON[] }> => {
    let changed = false;
    const output: NodeJSON[] = [];

    for (const item of items) {
      if (!isElementNode(item)) {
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
          item.children.every((child) => isTextNode(child) && !child.text)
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

        if (item.children.every((child) => isElementNode(child))) {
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
