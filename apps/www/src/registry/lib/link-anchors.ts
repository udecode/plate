import {
  createEditorView,
  type Descendant,
  type ElementNode,
  isValidBookmarkSlug,
  type NodeKey,
  normalizeBookmarkSlug,
  type Path,
  isElementNode,
  nodeText,
  nodeTexts,
  selectionRoot,
  childrenGet,
  focusEditor,
  getEditorRootElement,
  nodesById,
  nodesGet,
  resolveWindow,
  revealEditorTarget,
  scrollEditorIntoView,
  selectionGet,
  selectionSet,
  pointsStart,
} from 'platejs';
import {
  BookmarkPlugin,
  type Editor,
  HeadingPlugin,
  NavigationFeedbackPlugin,
  bookmarkCanSet,
  bookmarkFind,
  bookmarkJump,
  bookmarkList,
  headingLevel,
  navigationFeedbackFlashTarget,
} from 'platejs/react';

const TRANSIENT_ELEMENT_ID_RE = /^(?:fill\.\d+|el_\d+)$/;
const MAX_BOOKMARK_SLUG_LENGTH = 40;

export const isDurableAnchorId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && !TRANSIENT_ELEMENT_ID_RE.test(id);

export const isInternalAnchorHref = (href: string): boolean =>
  href.startsWith('#') && href.length > 1;

export const decodeLinkUrl = (url: string): string => {
  try {
    return decodeURI(url);
  } catch (error) {
    if (error instanceof URIError) return url;
    throw error;
  }
};

export const decodeAnchorTarget = (href: string): string => {
  const raw = href.startsWith('#') ? href.slice(1) : href;

  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return decodeLinkUrl(raw).trim();
  }
};

export const encodeHeadingAnchorHref = (id: string): string =>
  `#heading-${encodeURIComponent(id)}`;

/**
 * Derives a Word `CT_Bookmark`-compliant slug from `title` that does not
 * collide case-insensitively with `existingSlugs`, clamping the base so
 * numeric suffixes stay within the 40-character limit.
 */
export const deriveUniqueBookmarkSlug = (
  title: string,
  existingSlugs: Iterable<string>
): string => {
  const taken = new Set(
    Array.from(existingSlugs, (slug) => slug.toLowerCase())
  );
  const base = normalizeBookmarkSlug(title.toLowerCase()) ?? 'heading';

  if (!taken.has(base.toLowerCase())) return base;

  for (let index = 2; ; index += 1) {
    const suffix = `_${index}`;
    const safeBase = /^bookmark$/i.test(base) ? `b_${base}` : base;
    const maxBaseLength = Math.max(1, MAX_BOOKMARK_SLUG_LENGTH - suffix.length);
    const trimmedBase = safeBase.slice(0, maxBaseLength).replace(/_+$/u, '');
    const candidate = `${trimmedBase || 'h'}${suffix}`;

    if (isValidBookmarkSlug(candidate) && !taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
};

export type PendingBookmarkAnchor = Readonly<{
  key: NodeKey;
  root?: string;
  title: string;
}>;

export type DocumentAnchorSuggestion = Readonly<{
  badge?: string;
  id: string;
  kind: 'bookmark' | 'heading';
  pendingBookmark?: PendingBookmarkAnchor;
  root?: string;
  subtitle?: string;
  title: string;
  url?: string;
}>;

export type ResolvedAnchorInfo = Readonly<{
  isBookmark: boolean;
  label: string;
  slug?: string;
}>;

export const areDocumentAnchorsEqual = (
  left: readonly DocumentAnchorSuggestion[],
  right: readonly DocumentAnchorSuggestion[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];

    if (
      a.id !== b.id ||
      a.kind !== b.kind ||
      a.title !== b.title ||
      a.url !== b.url ||
      a.badge !== b.badge ||
      a.subtitle !== b.subtitle ||
      a.root !== b.root ||
      a.pendingBookmark?.key !== b.pendingBookmark?.key
    ) {
      return false;
    }
  }

  return true;
};

export const areAnchorInfosEqual = (
  left: ResolvedAnchorInfo | null,
  right: ResolvedAnchorInfo | null
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.isBookmark === right.isBookmark &&
    left.label === right.label &&
    left.slug === right.slug);

const resolveActiveRoot = (editor: Editor, explicitRoot?: string) => {
  if (explicitRoot) return explicitRoot;

  const viewRoot = editor.state.root;

  if (viewRoot && viewRoot !== 'main') return viewRoot;

  const selection = selectionGet(editor);

  return (selection && selectionRoot(selection)) ?? viewRoot;
};

const findBlockByPersistedAnchor = (
  children: readonly Descendant[],
  idCandidate: string,
  targetLower: string,
  parentPath: Path = []
): readonly [ElementNode, Path] | undefined => {
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];

    if (!isElementNode(child)) continue;

    const path = [...parentPath, index];

    if (
      (isDurableAnchorId(child.id) && child.id === idCandidate) ||
      (isValidBookmarkSlug(child.bookmark) &&
        child.bookmark.toLowerCase() === targetLower)
    ) {
      return [child, path];
    }

    const nested = findBlockByPersistedAnchor(
      child.children,
      idCandidate,
      targetLower,
      path
    );

    if (nested) return nested;
  }

  return undefined;
};

export const collectDocumentAnchors = (
  editor: Editor,
  options?: Readonly<{ root?: string }>
): readonly DocumentAnchorSuggestion[] => {
  const out: DocumentAnchorSuggestion[] = [];
  const bookmarkedKeys = new Set<string>();
  const seenBookmarkSlugs = new Set<string>();
  const activeRoot = resolveActiveRoot(editor, options?.root);
  const view = activeRoot
    ? createEditorView(editor, { root: activeRoot })
    : editor;
  const bookmarks = editor.plugin(BookmarkPlugin);

  if (bookmarks.installed) {
    for (const entry of bookmarkList(
      editor,
      activeRoot ? { root: activeRoot } : undefined
    )) {
      const nodeKey = view.key(entry.node);

      if (nodeKey) bookmarkedKeys.add(nodeKey);
      seenBookmarkSlugs.add(entry.slug.toLowerCase());

      out.push({
        id: `bookmark:${entry.slug}`,
        kind: 'bookmark',
        ...(activeRoot ? { root: activeRoot } : {}),
        subtitle: entry.href,
        title: entry.text.trim() || entry.href,
        url: entry.href,
      });
    }
  }

  const headingPortal = editor.plugin(HeadingPlugin);

  if (headingPortal.installed) {
    const headingType = headingPortal.schema.type;
    const visit = (children: readonly Descendant[], parentPath: Path = []) => {
      for (let index = 0; index < children.length; index += 1) {
        const child = children[index];

        if (!isElementNode(child)) continue;

        const path = [...parentPath, index];

        if (child.type === headingType) {
          const title = nodeText(child).trim();
          const key = view.key(child);

          if (title && (!key || !bookmarkedKeys.has(key))) {
            const level = headingLevel(editor, child) ?? 1;

            if (isDurableAnchorId(child.id)) {
              const headingHref = encodeHeadingAnchorHref(child.id);

              out.push({
                badge: `H${level}`,
                id: `heading:${child.id}`,
                kind: 'heading',
                ...(activeRoot ? { root: activeRoot } : {}),
                subtitle: headingHref,
                title,
                url: headingHref,
              });
            } else if (key && bookmarks.installed) {
              const firstText = activeRoot
                ? nodeTexts(child).next().value
                : undefined;
              const targetAt = activeRoot
                ? firstText
                  ? {
                      offset: 0,
                      path: [...path, ...firstText[1]],
                      root: activeRoot,
                    }
                  : undefined
                : path;

              if (targetAt && bookmarkCanSet(editor, { at: targetAt })) {
                const derivedSlug = deriveUniqueBookmarkSlug(
                  title,
                  seenBookmarkSlugs
                );
                seenBookmarkSlugs.add(derivedSlug.toLowerCase());

                out.push({
                  badge: `H${level}`,
                  id: `heading-bookmark:${key}`,
                  kind: 'heading',
                  pendingBookmark: {
                    key,
                    ...(activeRoot ? { root: activeRoot } : {}),
                    title,
                  },
                  ...(activeRoot ? { root: activeRoot } : {}),
                  subtitle: `#${derivedSlug}`,
                  title,
                });
              }
            }
          }
        }

        visit(child.children, path);
      }
    };

    visit(childrenGet(view));
  }

  return out;
};

export const resolveAnchorInfo = (
  editor: Editor,
  href: string,
  fallbackLabel: string,
  options?: Readonly<{ root?: string }>
): ResolvedAnchorInfo | null => {
  if (!isInternalAnchorHref(href)) return null;

  const target = decodeAnchorTarget(href);

  if (!target) return null;

  const activeRoot = resolveActiveRoot(editor, options?.root);
  const bookmarks = editor.plugin(BookmarkPlugin);
  const bookmarkEntry = bookmarks.installed
    ? bookmarkFind(
        editor,
        target,
        activeRoot ? { root: activeRoot } : undefined
      )
    : undefined;

  if (bookmarkEntry) {
    const title = bookmarkEntry.text.trim();

    return {
      isBookmark: true,
      label: title || bookmarkEntry.href,
      slug: title ? bookmarkEntry.href : undefined,
    };
  }

  const idCandidate = target.startsWith('heading-')
    ? target.slice('heading-'.length)
    : target;

  if (idCandidate) {
    const byId = nodesById(editor, idCandidate);

    if (byId && isElementNode(byId.node)) {
      const headingText = nodeText(byId.node).trim();

      if (headingText) {
        return {
          isBookmark: false,
          label: headingText,
        };
      }
    }
  }

  return { isBookmark: false, label: fallbackLabel };
};

/**
 * Resolves an in-document `#bookmark`, `#heading-<id>`, or `#<id>` anchor href
 * by moving selection (when editable), scrolling into view (Pageless and Paged
 * modes), and flashing the target block. Never resolves ephemeral `NodeKey`s.
 */
export const jumpToInternalAnchor = (
  editor: Editor,
  href: string,
  options?: Readonly<{ root?: string }>
): boolean => {
  if (!isInternalAnchorHref(href)) return false;

  const rawTarget = decodeAnchorTarget(href);

  if (!rawTarget) return false;

  const activeRoot = resolveActiveRoot(editor, options?.root);
  const bookmarks = editor.plugin(BookmarkPlugin);

  if (
    bookmarks.installed &&
    bookmarkJump(
      editor,
      rawTarget,
      activeRoot ? { root: activeRoot } : undefined
    )
  ) {
    if (!editor.state.readOnly) focusEditor(editor);

    return true;
  }

  const idCandidate = rawTarget.startsWith('heading-')
    ? rawTarget.slice('heading-'.length)
    : rawTarget;
  const byId = idCandidate ? nodesById(editor, idCandidate) : null;
  const activeView = activeRoot
    ? createEditorView(editor, { root: activeRoot })
    : editor;
  const fallbackEntry =
    byId === null
      ? findBlockByPersistedAnchor(
          childrenGet(activeView),
          idCandidate,
          rawTarget.toLowerCase()
        )
      : undefined;

  const resolved = byId
    ? {
        key: byId.key,
        node: byId.node,
        path: byId.path,
        root: byId.root,
      }
    : fallbackEntry
      ? {
          key:
            activeView.key(fallbackEntry[0]) ??
            activeView.key(fallbackEntry[1]),
          node: fallbackEntry[0],
          path: fallbackEntry[1],
          root: activeRoot,
        }
      : undefined;

  if (resolved) {
    const { key, node, path: targetPath, root: targetRoot } = resolved;
    const { readOnly } = editor.state;
    const scrollAndFlash = () => {
      const targetView = targetRoot
        ? createEditorView(editor, { root: targetRoot })
        : editor;
      const liveEntry = key ? nodesGet(targetView, key) : undefined;
      const liveNode = liveEntry?.[0] ?? node;
      const livePath = liveEntry ? liveEntry[1] : targetPath;
      const startPoint = targetRoot
        ? (() => {
            const firstText = isElementNode(liveNode)
              ? nodeTexts(liveNode).next().value
              : undefined;

            return firstText
              ? {
                  offset: 0,
                  path: [...livePath, ...firstText[1]],
                  root: targetRoot,
                }
              : undefined;
          })()
        : editor.read((state) => pointsStart(state, livePath));

      if (!readOnly && startPoint) {
        editor.update((tx) => {
          selectionSet(tx, { anchor: startPoint, focus: startPoint });
        });
        focusEditor(editor);
      }

      scrollEditorIntoView(editor, startPoint ?? livePath, {
        block: 'start',
        scrollMode: 'always',
      });

      const navigation = editor.plugin(NavigationFeedbackPlugin);

      if (key && navigation.installed) {
        navigationFeedbackFlashTarget(editor, { key });
      }
    };

    const view = resolveWindow(editor) ?? globalThis;

    if (
      key &&
      revealEditorTarget(editor, key) &&
      typeof view?.requestAnimationFrame === 'function'
    ) {
      view.requestAnimationFrame(scrollAndFlash);
    } else {
      scrollAndFlash();
    }

    return true;
  }

  const domRoot = getEditorRootElement(editor);

  if (domRoot) {
    const lowerTarget = rawTarget.toLowerCase();
    const headingDomId = rawTarget.startsWith('heading-')
      ? rawTarget
      : `heading-${rawTarget}`;
    const domTarget = Array.from(
      domRoot.querySelectorAll<HTMLElement>('[id],[data-bookmark]')
    ).find(
      (element) =>
        element.id === rawTarget ||
        element.id === headingDomId ||
        element.getAttribute('data-bookmark')?.toLowerCase() === lowerTarget
    );

    if (domTarget) {
      domTarget.scrollIntoView?.({ block: 'start' });

      return true;
    }
  }

  return false;
};
