import {
  blocksIn,
  span,
  bookmarkCanSet,
  bookmarkFind,
  bookmarkJump,
  bookmarkList,
  BookmarkPlugin,
  byId,
  elementOf,
  ends,
  hasPlugin,
  headingLevel,
  HeadingPlugin,
  isValidBookmarkSlug,
  type NodeKey,
  normalizeBookmarkSlug,
  pluginElementType,
  point,
  rangeOf,
  select,
  selectionOf,
  textOf,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  scrollEditorIntoView,
} from 'platejs/dom';
import {
  type Editor,
  navigationFeedbackFlashTarget,
  NavigationFeedbackPlugin,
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
  const range = rangeOf(selectionOf(editor));
  return range ? ends(range).root : undefined;
};

export const collectDocumentAnchors = (
  editor: Editor,
  options?: Readonly<{ root?: string }>
): readonly DocumentAnchorSuggestion[] => {
  const out: DocumentAnchorSuggestion[] = [];
  const bookmarkedKeys = new Set<string>();
  const seenBookmarkSlugs = new Set<string>();
  const activeRoot = resolveActiveRoot(editor, options?.root);

  if (hasPlugin(editor, BookmarkPlugin)) {
    for (const entry of bookmarkList(
      editor,
      activeRoot ? { root: activeRoot } : undefined
    )) {
      bookmarkedKeys.add(entry.key);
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

  if (hasPlugin(editor, HeadingPlugin)) {
    const headingType = pluginElementType(editor, HeadingPlugin);
    for (const block of blocksIn(
      editor,
      span(0, editor.doc.size(activeRoot), activeRoot)
    )) {
      const { key, node } = block;
      if (node.type !== headingType) continue;
      const title = textOf(editor, key).trim();
      if (!title || bookmarkedKeys.has(key)) continue;

      const level = headingLevel(editor, node) ?? 1;
      if (isDurableAnchorId(node.id)) {
        const headingHref = encodeHeadingAnchorHref(node.id);
        out.push({
          badge: `H${level}`,
          id: `heading:${node.id}`,
          kind: 'heading',
          ...(activeRoot ? { root: activeRoot } : {}),
          subtitle: headingHref,
          title,
          url: headingHref,
        });
      } else if (
        hasPlugin(editor, BookmarkPlugin) &&
        bookmarkCanSet(editor, { at: key })
      ) {
        const derivedSlug = deriveUniqueBookmarkSlug(title, seenBookmarkSlugs);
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
  const bookmarkEntry = hasPlugin(editor, BookmarkPlugin)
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
    const key = byId(editor, idCandidate, activeRoot);
    if (key) {
      const headingText = textOf(editor, key).trim();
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
 * by moving selection (when editable) and scrolling into view.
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
  if (
    hasPlugin(editor, BookmarkPlugin) &&
    bookmarkJump(
      editor,
      rawTarget,
      activeRoot ? { root: activeRoot } : undefined
    )
  ) {
    if (!editor.readOnly) focusEditor(editor);

    return true;
  }

  const idCandidate = rawTarget.startsWith('heading-')
    ? rawTarget.slice('heading-'.length)
    : rawTarget;
  const key = idCandidate ? byId(editor, idCandidate, activeRoot) : null;
  const targetLower = rawTarget.toLowerCase();
  const block =
    (key ? elementOf(editor, key) : null) ??
    blocksIn(editor, span(0, editor.doc.size(activeRoot), activeRoot)).find(
      ({ node }) =>
        (isDurableAnchorId(node.id) && node.id === idCandidate) ||
        (isValidBookmarkSlug(node.bookmark) &&
          node.bookmark.toLowerCase() === targetLower)
    ) ??
    null;

  if (block) {
    const startPoint = point(block.start, block.root);
    if (!editor.readOnly) {
      editor.update((tx) => {
        select(tx, startPoint);
      });
      focusEditor(editor, block.root ? { root: block.root } : undefined);
    }
    void scrollEditorIntoView(editor, startPoint);
    if (hasPlugin(editor, NavigationFeedbackPlugin)) {
      navigationFeedbackFlashTarget(editor, { key: block.key });
    }
    return true;
  }

  const domRoot = getEditableElement(
    editor,
    activeRoot ? { root: activeRoot } : undefined
  );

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
