import {
  type Descendant,
  type Editor,
  type ElementNode,
  ElementApi,
  LockPolicyPort,
  type Path,
  TextApi,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { type EditorLens, EditorLensError } from '../../lens';
import { createCoreEditorView } from '../../view/editor-view';

const AI_PLUGINS = Object.freeze({
  audio: 'audio',
  board: 'board',
  file: 'file',
  image: 'image',
  link: 'link',
  mediaEmbed: 'mediaEmbed',
  video: 'video',
});

export const isEditorLensView = (editor: Editor): boolean =>
  Boolean(
    EDITOR_INTERNALS.get(editor)
      ?.getViewScopeChain?.()
      ?.some((s) => Boolean(s.lens))
  );

const hasLockedFlagInNode = (node: Descendant | null | undefined): boolean => {
  if (!node || !ElementApi.isElement(node)) return false;
  if ((node as { readonly locked?: unknown }).locked === true) return true;
  return node.children.some((child) => hasLockedFlagInNode(child));
};

export const isAIPathNonWritable = (editor: Editor, path: Path): boolean => {
  const root = editor.read.view.root();
  const normalizedRoot = root && root !== 'main' ? root : undefined;
  const node = editor.read.node(path, normalizedRoot);
  if (hasLockedFlagInNode(node)) return true;
  if (isEditorLensView(editor)) return false;
  const lockPort = editor.getPort(LockPolicyPort);
  return Boolean(
    lockPort?.isPathLocked(path, normalizedRoot, { includeDescendants: true })
  );
};

const memoizeLensForEditor = (editor: Editor, lens: EditorLens): EditorLens => {
  const lensAny = lens as unknown as {
    readonly capability?: {
      readonly create?: (...args: unknown[]) => Record<string, unknown>;
      readonly [key: string]: unknown;
    };
    readonly definition?: {
      readonly prepare?: unknown;
    };
    readonly project?: (...args: unknown[]) => unknown;
    readonly projectValue?: (value: unknown, ...rest: unknown[]) => unknown;
    readonly [key: string]: unknown;
  };
  if (typeof lensAny.definition?.prepare !== 'function') {
    return {
      ...lensAny,
      createLensError: (msg: string, code: string) =>
        new EditorLensError(msg, code),
    } as unknown as EditorLens;
  }
  const origProjectValue = lensAny.projectValue;
  let cachedPVRev: number | string | null = null;
  let cachedPVResult: unknown;
  let hasPVCache = false;

  const origCapability = lensAny.capability;
  let cachedReadRev: number | string | null = null;
  let cachedReadResult: unknown;
  let hasReadCache = false;

  const origCreate = origCapability?.create;
  const memoizedCapability =
    origCapability && typeof origCreate === 'function'
      ? {
          ...origCapability,
          create: (...args: unknown[]) => {
            const inst = origCreate.apply(origCapability, args);
            const origProjectRead = inst.projectRead as
              | ((view: unknown, ...rest: unknown[]) => unknown)
              | undefined;
            if (typeof origProjectRead !== 'function') return inst;
            return {
              ...inst,
              projectRead: (view: unknown, ...rest: unknown[]) => {
                const rev = editor.read.revision();
                if (hasReadCache && cachedReadRev === rev) {
                  return cachedReadResult;
                }
                const res = origProjectRead(view, ...rest);
                cachedReadRev = rev;
                cachedReadResult = res;
                hasReadCache = true;
                return res;
              },
            };
          },
        }
      : origCapability;

  return {
    ...lensAny,
    ...(memoizedCapability ? { capability: memoizedCapability } : {}),
    createLensError: (msg: string, code: string) =>
      new EditorLensError(msg, code),
    ...(typeof origProjectValue === 'function'
      ? {
          projectValue: (value: unknown, ...rest: unknown[]) => {
            const rev = editor.read.revision();
            if (rest.length === 0 && hasPVCache && cachedPVRev === rev) {
              return cachedPVResult;
            }
            const res = origProjectValue(value, ...rest);
            if (rest.length === 0) {
              cachedPVRev = rev;
              cachedPVResult = res;
              hasPVCache = true;
            }
            return res;
          },
        }
      : {}),
  } as unknown as EditorLens;
};

const createEditorView = (
  editor: Editor,
  options: Readonly<{ lens?: EditorLens; readOnly?: boolean; root?: string }>
): Editor =>
  createCoreEditorView(editor, {
    ...options,
    ...(options.lens
      ? {
          lens: memoizeLensForEditor(editor, options.lens),
        }
      : {}),
  });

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

/**
 * Resolve a lens-confined view for an AI entrypoint. Fails closed when an
 * unconfined editor omits `lens`; accepts `lens: undefined` when `editor` is
 * already a lens-confined `EditorView`.
 *
 * @internal
 */
export const resolveAILensView = (
  editor: Editor,
  lens: AIVisibilityLens | undefined,
  apiName: string
): Editor => {
  if (lens === undefined) {
    if (isEditorLensView(editor)) return editor;

    throw new TypeError(
      `${apiName} requires lens to be "allow-all" or an EditorLens when given an unconfined editor.`
    );
  }
  if (!isAIVisibilityLens(lens)) {
    throw new TypeError(
      `${apiName} requires lens to be "allow-all" or an EditorLens.`
    );
  }
  if (lens === 'allow-all') return editor;

  const currentRoot = editor.read.view.root();

  return createEditorView(editor, {
    lens,
    ...(currentRoot && currentRoot !== 'main' ? { root: currentRoot } : {}),
  });
};

/**
 * Same as `resolveAILensView`, except returns `null` when the active root is
 * hidden by `lens` (still throwing `TypeError` on invalid or missing `lens`).
 *
 * @internal
 */
const isLensRootAllowedForEditor = (
  lens: EditorLens,
  rootName: string
): boolean => {
  const def = (
    lens as unknown as {
      readonly definition?: {
        readonly prepare?: (value: unknown) => unknown;
        readonly roots?:
          | ((root: string) => boolean)
          | {
              readonly allow?: (
                root: string,
                ctx: { readonly prepared?: unknown }
              ) => boolean;
            };
      };
    }
  ).definition;
  if (!def?.roots) return true;
  // When a lens uses `prepare` / `forDocument`, root visibility is computed
  // lazily inside the memoized lens projection (avoiding extra `prepare()` calls).
  if (typeof def.prepare === 'function') return true;
  try {
    if (typeof def.roots === 'function') {
      return Boolean(def.roots(rootName));
    }
    if (typeof def.roots.allow === 'function') {
      return Boolean(def.roots.allow(rootName, {}));
    }
    return true;
  } catch {
    return false;
  }
};

export const tryResolveAILensView = (
  editor: Editor,
  lens: AIVisibilityLens | undefined,
  apiName: string
): Editor | null => {
  try {
    const view = resolveAILensView(editor, lens, apiName);
    if (lens && lens !== 'allow-all') {
      const activeRoot = editor.read.view.root() ?? 'main';
      if (!isLensRootAllowedForEditor(lens, activeRoot)) {
        return null;
      }
    }
    return view;
  } catch (error) {
    if (error instanceof EditorLensError && error.code === 'hidden-target') {
      return null;
    }

    throw error;
  }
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
 * Build a Markdown serialization document for `nodes` from an already
 * lens-confined `editor` view, carrying only visible referenced `childRoots`
 * and visible records.
 *
 * @internal
 */
export const buildSerializeDocument = (
  editor: Editor,
  nodes: readonly ElementNode[],
  options?: Readonly<{ includeRecords?: boolean }>
) => {
  const includeRecords = options?.includeRecords !== false;
  const needsRoots = hasChildRootRefs(nodes);

  if (!includeRecords && !needsRoots) {
    return { children: [...nodes] };
  }

  const value = editor.read.value();
  const root = editor.read.view.root();
  let roots: Record<string, ElementNode[]> | undefined;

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

      const elementNodes: ElementNode[] = [];

      for (const child of rootNodes) {
        if (ElementApi.isElement(child)) {
          elementNodes.push(child);
        }
      }

      roots ??= {};
      roots[key] = elementNodes;
      collectChildRoots(elementNodes);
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
