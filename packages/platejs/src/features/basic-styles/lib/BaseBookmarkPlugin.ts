import {
  BaseParagraphPlugin,
  definePlugin,
  type Descendant,
  type Element,
  ElementApi,
  getInjectMatch,
  locateAt,
  type Location,
  NodeApi,
  type Path,
  PathApi,
  PLUGINS,
  property,
  schema,
  SelectionApi,
  target,
  txLocate,
} from '../../../core';
import {
  hasNonWritableAt,
  MAIN_ROOT_KEY,
  resolveLocationRoot,
  type RootKey,
} from '../../../facade';

const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const INTERNAL_BOOKMARK_NAME_RE = /^bookmark_\d+$/i;

/**
 * Validate a user-authored Word `CT_Bookmark` slug (`/^[A-Za-z][A-Za-z0-9_]{0,39}$/`),
 * excluding `_`-prefixed Word internal bookmarks and synthetic `bookmark_<id>` names.
 */
export const isValidBookmarkSlug = (value: unknown): value is string =>
  typeof value === 'string' &&
  BOOKMARK_SLUG_RE.test(value) &&
  !INTERNAL_BOOKMARK_NAME_RE.test(value);

const stripLeadingHash = (raw: string): string => {
  const trimmed = raw.trim();

  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
};

/**
 * Normalize free-form text or a `#slug` input into a valid Word `CT_Bookmark`
 * slug (`/^[A-Za-z][A-Za-z0-9_]{0,39}$/`, excluding `bookmark_<id>`), or return
 * `undefined` when no valid slug can be derived.
 */
export const normalizeBookmarkSlug = (raw: string): string | undefined => {
  const cleaned = stripLeadingHash(raw)
    .replaceAll(/[\s-]+/g, '_')
    .replaceAll(/[^A-Za-z0-9_]/g, '')
    .replaceAll(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (cleaned.length === 0) return undefined;

  const prefixed = /^[A-Za-z]/.test(cleaned) ? cleaned : `b_${cleaned}`;
  const candidate = INTERNAL_BOOKMARK_NAME_RE.test(prefixed)
    ? `b_${prefixed}`
    : prefixed;
  const truncated = candidate.slice(0, 40);

  return isValidBookmarkSlug(truncated) ? truncated : undefined;
};

/** A user-authored document bookmark anchored to a block element. */
export type BookmarkEntry = Readonly<{
  href: `#${string}`;
  node: Element;
  path: Path;
  slug: string;
  text: string;
}>;

/** Options targeting a block location for bookmark reads or writes. */
export type BookmarkTargetOptions = Readonly<{
  at?: Location;
}>;

/** Options scoping a document-level bookmark read or jump to a root. */
export type BookmarkRootOptions = Readonly<{
  root?: RootKey;
}>;

const collectBookmarks = (
  children: readonly Descendant[],
  parentPath: Path = [],
  out: BookmarkEntry[] = []
): BookmarkEntry[] => {
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];

    if (!NodeApi.isElement(child)) continue;

    const path = [...parentPath, index];

    if (isValidBookmarkSlug(child.bookmark)) {
      out.push({
        href: `#${child.bookmark}`,
        node: child,
        path,
        slug: child.bookmark,
        text: NodeApi.string(child),
      });
    }

    collectBookmarks(child.children, path, out);
  }

  return out;
};

const hasOtherBookmarkWithSlug = (
  children: readonly Descendant[],
  slugLower: string,
  selfPath: Path,
  parentPath: Path = []
): boolean => {
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];

    if (!NodeApi.isElement(child)) continue;

    const path = [...parentPath, index];

    if (
      isValidBookmarkSlug(child.bookmark) &&
      child.bookmark.toLowerCase() === slugLower &&
      !PathApi.equals(path, selfPath)
    ) {
      return true;
    }

    if (hasOtherBookmarkWithSlug(child.children, slugLower, selfPath, path)) {
      return true;
    }
  }

  return false;
};

const collectMatchingHashLinkPaths = (
  children: readonly Descendant[],
  targetLower: string,
  parentPath: Path = [],
  out: Path[] = []
): Path[] => {
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];

    if (!NodeApi.isElement(child)) continue;

    const path = [...parentPath, index];

    if (
      typeof child.url === 'string' &&
      child.url.startsWith('#') &&
      child.url.slice(1).trim().toLowerCase() === targetLower
    ) {
      out.push(path);
    }

    collectMatchingHashLinkPaths(child.children, targetLower, path, out);
  }

  return out;
};

const isBookmarkedElement = (node: unknown) =>
  ElementApi.isElement(node) && isValidBookmarkSlug(node.bookmark);

const deduplicateBookmark = ({
  editor,
  entry: [node, path],
  tx,
}: {
  editor: { read: { view: { root: () => RootKey | undefined } } };
  entry: readonly [unknown, Path];
  tx: {
    nodes: { unset: (key: 'bookmark', options: { at: Path }) => void };
    value: () => {
      children: readonly Descendant[];
      roots?: Readonly<Record<string, readonly Descendant[]>>;
    };
  };
}) => {
  if (!ElementApi.isElement(node) || !isValidBookmarkSlug(node.bookmark)) {
    return;
  }

  const activeRoot = editor.read.view.root();
  const doc = tx.value();
  const children =
    activeRoot &&
    activeRoot !== MAIN_ROOT_KEY &&
    doc.roots &&
    Object.hasOwn(doc.roots, activeRoot)
      ? doc.roots[activeRoot]
      : doc.children;

  if (hasOtherBookmarkWithSlug(children, node.bookmark.toLowerCase(), path)) {
    tx.nodes.unset('bookmark', { at: path });
  }
};

/**
 * User-authored document bookmarks stored on block elements' `bookmark` field.
 * Enforces Word `CT_Bookmark` slugs and case-insensitive uniqueness, supports
 * set/rename/remove/jump commands, and round-trips through HTML and DOCX.
 */
export const BaseBookmarkPlugin = definePlugin('bookmark', {
  schema: ({ targetElementTypes }) => ({
    properties: {
      bookmark: schema.elementProperty(
        property.string({
          validate: isValidBookmarkSlug,
          validationVersion: 1,
        }),
        {
          split: 'drop',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
    },
  }),
  corrections: [
    {
      correct: deduplicateBookmark,
      event: 'properties',
      query: { match: isBookmarkedElement },
    },
    {
      correct: deduplicateBookmark,
      event: 'children',
      query: { match: isBookmarkedElement },
    },
  ],
  targetPlugins: [BaseParagraphPlugin, PLUGINS.heading],
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ props }) =>
          isValidBookmarkSlug(props.bookmark) ? props.bookmark : undefined,
        encode: ({ value }) =>
          isValidBookmarkSlug(value) ? { bookmark: value } : null,
        property: 'bookmark',
      },
      html: {
        decode: ({ element, preserve }) => {
          const raw = element.getAttribute('data-bookmark');

          if (!isValidBookmarkSlug(raw)) return undefined;

          preserve('data-bookmark');

          return raw;
        },
        encode: ({ value }) =>
          isValidBookmarkSlug(value)
            ? { attributes: { 'data-bookmark': value, id: value } }
            : null,
        match: [{ attributes: { 'data-bookmark': true } }],
      },
    }),
  inject: {
    isBlock: true,
    nodeProps: {
      nodeKey: 'bookmark',
      transformProps: ({ nodeValue, props }) =>
        isValidBookmarkSlug(nodeValue)
          ? { ...props, 'data-bookmark': nodeValue }
          : props,
    },
  },
  read: ({ editor, plugin, state }) => {
    const resolveRoot = (options?: BookmarkRootOptions): RootKey => {
      if (options?.root) return options.root;

      const selection = state.selection();

      return selection ? resolveLocationRoot(editor, selection) : MAIN_ROOT_KEY;
    };
    const rootChildren = (root: RootKey): readonly Descendant[] =>
      (root === MAIN_ROOT_KEY ? state.children() : state.root(root)) ?? [];
    const list = (options?: BookmarkRootOptions): readonly BookmarkEntry[] =>
      collectBookmarks(rootChildren(resolveRoot(options)));
    const targetBlock = (options?: BookmarkTargetOptions) => {
      const at = options?.at ?? state.selection();

      if (!at) return undefined;

      const injectMatch = getInjectMatch(editor, plugin);
      const blocks = state.nodes.blocks({ at, mode: 'lowest' });

      return blocks.find(
        ([node]) => ElementApi.isElement(node) && injectMatch(node)
      );
    };

    return {
      /** Whether a bookmark can be placed on the targeted (or selected) block. */
      canSet: (options?: BookmarkTargetOptions): boolean => {
        const block = targetBlock(options);

        if (!block) return false;

        const at = options?.at ?? state.selection();
        const root = at ? resolveLocationRoot(editor, at) : MAIN_ROOT_KEY;

        return !hasNonWritableAt(
          editor,
          SelectionApi.nodes([block[1]], {
            mode: 'block',
            ...(root !== MAIN_ROOT_KEY ? { root } : {}),
          })
        );
      },
      /** Read the bookmark on the targeted (or currently selected) block. */
      current: (options?: BookmarkTargetOptions): BookmarkEntry | undefined => {
        const block = targetBlock(options);
        const slug = block?.[0].bookmark;

        if (!block || !isValidBookmarkSlug(slug)) {
          return undefined;
        }

        const [node, path] = block;

        return {
          href: `#${slug}`,
          node,
          path,
          slug,
          text: NodeApi.string(node),
        };
      },
      /** Find a bookmark by slug or `#slug` (ASCII case-insensitive). */
      find: (
        targetSlug: string,
        options?: BookmarkRootOptions
      ): BookmarkEntry | undefined => {
        const normalized = stripLeadingHash(targetSlug).toLowerCase();

        if (!normalized) return undefined;

        return list(options).find(
          (entry) => entry.slug.toLowerCase() === normalized
        );
      },
      /** List all user-authored bookmarks in document order. */
      list,
    };
  },
  update: ({ editor, plugin, tx }) => {
    const resolveRoot = (options?: BookmarkRootOptions): RootKey => {
      if (options?.root) return options.root;

      const selection = tx.selection();

      return selection
        ? resolveLocationRoot(editor, selection)
        : (tx.view.root() ?? MAIN_ROOT_KEY);
    };
    const rootChildren = (root: RootKey): readonly Descendant[] =>
      (root === MAIN_ROOT_KEY ? tx.children() : tx.root(root)) ?? [];
    const rootOption = (root: RootKey) =>
      root === MAIN_ROOT_KEY ? {} : { root };
    const isWritableBlock = (path: Path, root: RootKey) =>
      !hasNonWritableAt(
        editor,
        SelectionApi.nodes([path], {
          mode: 'block',
          ...rootOption(root),
        })
      );
    const resolveTargetBlock = (options?: BookmarkTargetOptions) => {
      const at = options?.at ?? tx.selection();

      if (!at) return undefined;

      const root = resolveLocationRoot(editor, at);
      const injectMatch = getInjectMatch(editor, plugin);
      const entry = tx.nodes
        .blocks({ at, mode: 'lowest' })
        .find(([node]) => ElementApi.isElement(node) && injectMatch(node));

      if (!entry) return undefined;

      return { node: entry[0], path: entry[1], root };
    };

    const nodeTarget = (path: Path, root: RootKey) =>
      root === MAIN_ROOT_KEY
        ? path
        : SelectionApi.nodes([path], { mode: 'block', root });

    return {
      /** Move the editor selection to the start of the `#bookmark` target block. */
      jump: txLocate(
        false,
        (targetSlug: string, options?: BookmarkRootOptions): boolean => {
          const lookup = stripLeadingHash(targetSlug).toLowerCase();

          if (!lookup) return false;

          const root = resolveRoot(options);
          const entry = collectBookmarks(rootChildren(root)).find(
            (item) => item.slug.toLowerCase() === lookup
          );

          if (!entry) return false;

          const startPoint =
            root === MAIN_ROOT_KEY
              ? tx.points.start(entry.path)
              : (() => {
                  const firstText = NodeApi.texts(entry.node).next().value;

                  return firstText
                    ? {
                        offset: 0,
                        path: [...entry.path, ...firstText[1]],
                        root,
                      }
                    : undefined;
                })();

          if (!startPoint) return false;

          tx.selection.set({ anchor: startPoint, focus: startPoint });

          return true;
        }
      ),
      /**
       * Remove a bookmark by slug/`#slug`, or from the targeted (or currently
       * selected) block when omitted.
       */
      remove: txLocate(
        (args, place) => {
          const [first] = args;

          if (typeof first === 'string' || !first?.at) return args;

          return locateAt(0)([first], place);
        },
        (targetArg?: BookmarkTargetOptions | string): boolean => {
          if (typeof targetArg === 'string') {
            const lookup = stripLeadingHash(targetArg).toLowerCase();

            if (!lookup) return false;

            const root = resolveRoot();
            const entry = collectBookmarks(rootChildren(root)).find(
              (item) => item.slug.toLowerCase() === lookup
            );

            if (!entry || !isWritableBlock(entry.path, root)) return false;

            tx.nodes.unset('bookmark', {
              at: nodeTarget(entry.path, root),
            });

            return true;
          }

          const resolved = resolveTargetBlock(targetArg);

          if (
            !resolved ||
            !isValidBookmarkSlug(resolved.node.bookmark) ||
            !isWritableBlock(resolved.path, resolved.root)
          ) {
            return false;
          }

          tx.nodes.unset('bookmark', {
            at: nodeTarget(resolved.path, resolved.root),
          });

          return true;
        }
      ),
      /**
       * Rename an existing bookmark (`from` -> `to`) and rewrite matching
       * internal `#from` link URLs in one atomic undo batch.
       */
      rename: txLocate(
        false,
        (from: string, to: string, options?: BookmarkRootOptions): boolean => {
          const fromLower = stripLeadingHash(from).toLowerCase();
          const nextSlug = stripLeadingHash(to);

          if (!fromLower || !isValidBookmarkSlug(nextSlug)) return false;

          const root = resolveRoot(options);
          const children = rootChildren(root);
          const all = collectBookmarks(children);
          const current = all.find(
            (item) => item.slug.toLowerCase() === fromLower
          );

          if (!current || !isWritableBlock(current.path, root)) return false;

          const nextLower = nextSlug.toLowerCase();
          const collision = all.find(
            (item) =>
              item.slug.toLowerCase() === nextLower &&
              !PathApi.equals(item.path, current.path)
          );

          if (collision) return false;
          if (current.slug === nextSlug) return true;

          tx.history.newBatch();
          tx.nodes.set(
            { bookmark: nextSlug },
            {
              at: nodeTarget(current.path, root),
            }
          );

          const linkPaths = collectMatchingHashLinkPaths(children, fromLower);

          for (const linkPath of linkPaths) {
            if (hasNonWritableAt(editor, linkPath, { root })) continue;

            tx.nodes.set(
              { url: `#${nextSlug}` },
              {
                at: nodeTarget(linkPath, root),
              }
            );
          }

          return true;
        }
      ),
      /**
       * Set a validated, case-insensitively unique bookmark slug on the
       * targeted (or currently selected) block.
       */
      set: txLocate(
        locateAt(1),
        (slug: string, options?: BookmarkTargetOptions): boolean => {
          const clean = stripLeadingHash(slug);

          if (!isValidBookmarkSlug(clean)) return false;

          const resolved = resolveTargetBlock(options);

          if (!resolved || !isWritableBlock(resolved.path, resolved.root)) {
            return false;
          }

          const cleanLower = clean.toLowerCase();
          const existing = collectBookmarks(rootChildren(resolved.root)).find(
            (item) => item.slug.toLowerCase() === cleanLower
          );

          if (existing && !PathApi.equals(existing.path, resolved.path)) {
            return false;
          }
          if (resolved.node.bookmark === clean) return true;

          tx.nodes.set(
            { bookmark: clean },
            {
              at: nodeTarget(resolved.path, resolved.root),
            }
          );

          return true;
        }
      ),
    };
  },
});
