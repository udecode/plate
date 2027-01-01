import {
  type Block,
  blockOf,
  chainAt,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  elementOf,
  hasEdits,
  inject,
  isElementNode,
  lifecycleFacet,
  type NodeKey,
  nodeSchema,
  pluginElementType,
  pluginOptions,
  point,
  provide,
  rangeOf,
  select,
  type Selection,
  selectionOf,
  setProps,
  span,
  textOf,
  type Transaction,
  visitBlocks,
} from '../../core';
import {
  focusEditorHost as focusEditor,
  resolveMountedDOMNode as resolveDOMNode,
  scrollEditorHostIntoView as scrollEditorIntoView,
} from '../../core/mounted';
import { selectionRoot } from '../../core/tree-selection';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
  runBlockUpdate,
} from './block-utils';

/** Resolved document bookmark target with its slug, href, node, key, and text. */
export interface BookmarkEntry {
  readonly href: string;
  readonly key: NodeKey;
  readonly node: ElementNode;
  readonly root?: string;
  readonly slug: string;
  readonly text: string;
}

const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const INTERNAL_BOOKMARK_NAME_RE = /^bookmark_\d+$/i;

const stripBookmarkHash = (raw: string): string => {
  const trimmed = raw.trim();
  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
};

/** Returns whether a value is a valid user-facing bookmark slug. */
export const isValidBookmarkSlug = (value: unknown): value is string =>
  typeof value === 'string' &&
  BOOKMARK_SLUG_RE.test(value) &&
  !INTERNAL_BOOKMARK_NAME_RE.test(value);

/** Sanitizes a raw string into a valid bookmark slug or undefined if empty. */
export const normalizeBookmarkSlug = (raw: string): string | undefined => {
  const cleaned = stripBookmarkHash(raw)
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

function collectBookmarkEntries(
  reader: Editor | Transaction,
  root?: string
): BookmarkEntry[] {
  const state = 'state' in reader ? reader.state : reader;
  const out: BookmarkEntry[] = [];
  const size = state.doc.size(root);
  if (size <= 0) return out;
  const seen = new Set<NodeKey>();
  for (const [key, , node] of state.doc.nodes(span(0, size, root))) {
    if (seen.has(key) || !isElementNode(node)) continue;
    seen.add(key);
    const slug = isValidBookmarkSlug(node.bookmark)
      ? node.bookmark
      : node.type === 'bookmark' && typeof (node.slug ?? node.id) === 'string'
        ? normalizeBookmarkSlug((node.slug ?? node.id) as string)
        : undefined;
    if (!slug) continue;
    out.push({
      href: `#${slug}`,
      key,
      node,
      ...(root ? { root } : {}),
      slug,
      text: textOf(state, key),
    });
  }
  return out;
}

function collectMatchingHashLinkKeys(
  reader: Editor | Transaction,
  targetLower: string,
  root?: string
): NodeKey[] {
  const state = 'state' in reader ? reader.state : reader;
  const size = state.doc.size(root);
  if (size <= 0) return [];
  const keys: NodeKey[] = [];
  const seen = new Set<NodeKey>();
  for (const [key, , node] of state.doc.nodes(span(0, size, root))) {
    if (seen.has(key) || !isElementNode(node)) continue;
    seen.add(key);
    if (
      typeof node.url === 'string' &&
      node.url.startsWith('#') &&
      node.url.slice(1).trim().toLowerCase() === targetLower
    ) {
      keys.push(key);
    }
  }
  return keys;
}

function resolveBookmarkTargetTypes(editor: Editor): ReadonlySet<string> {
  const installedOpts = pluginOptions<{
    readonly targetPlugins?: readonly unknown[];
  }>(editor, 'bookmark');
  const rawTargets = installedOpts?.targetPlugins;
  const out = new Set<string>();
  if (Array.isArray(rawTargets) && rawTargets.length > 0) {
    for (const t of rawTargets) {
      if (typeof t === 'string') {
        out.add(t);
      } else if (t && typeof t === 'object') {
        const rec = t as { readonly key?: string; readonly type?: string };
        const typeName =
          typeof rec.type === 'string'
            ? rec.type
            : typeof rec.key === 'string'
              ? pluginElementType(editor, rec.key) || rec.key
              : undefined;
        if (typeName) out.add(typeName);
      }
    }
  }
  if (out.size === 0) {
    out.add('paragraph');
    out.add('heading');
  }
  if (out.has('paragraph')) out.add('p');
  else if (out.has('p')) out.add('paragraph');
  if (out.has('heading')) {
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
      out.add(tag);
    }
  }
  return out;
}

const lastBookmarkSelections = new WeakMap<Editor, Selection>();

function getEffectiveSelection(
  editor: Editor,
  liveSel?: Selection | null
): Selection | null {
  const current = liveSel !== undefined ? liveSel : selectionOf(editor);
  if (current) {
    lastBookmarkSelections.set(editor, current);
    return current;
  }
  return lastBookmarkSelections.get(editor) ?? null;
}

function resolveBookmarkBlock(
  reader: Editor | Transaction,
  editor: Editor,
  at?: NodeKey | Selection | null
): Block | null {
  const allowed = resolveBookmarkTargetTypes(editor);
  if (typeof at === 'string') {
    const el = elementOf(reader, at);
    if (
      el &&
      (allowed.has(el.node.type) || isValidBookmarkSlug(el.node.bookmark))
    ) {
      return el;
    }
    return null;
  }
  const sel = at ?? getEffectiveSelection(editor, selectionOf(reader));
  const range = rangeOf(sel);
  if (range) {
    const chain = chainAt(reader, range.anchor);
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const b = chain[i];
      if (
        b &&
        (allowed.has(b.node.type) || isValidBookmarkSlug(b.node.bookmark))
      ) {
        return b;
      }
    }
  }
  const current = blockOf(reader);
  if (
    current &&
    (allowed.has(current.node.type) ||
      isValidBookmarkSlug(current.node.bookmark))
  ) {
    return current;
  }
  return null;
}

function resolveBookmarkRoot(
  editor: Editor,
  opts?: { readonly root?: string },
  liveSel?: Selection | null
): string | undefined {
  if (opts?.root) return opts.root;
  const sel = getEffectiveSelection(editor, liveSel);
  const range = rangeOf(sel);
  return range ? selectionRoot(range) : undefined;
}

/** Lists all bookmark entries in `editor` (or the specified root). */
export function bookmarkList(
  editor: Editor,
  opts?: { readonly root?: string }
): readonly BookmarkEntry[] {
  const root = resolveBookmarkRoot(editor, opts);
  return collectBookmarkEntries(editor, root);
}

/** Finds a bookmark entry by slug on `editor`. */
export function bookmarkFind(
  editor: Editor,
  targetSlug: string,
  opts?: { readonly root?: string }
): BookmarkEntry | undefined {
  const normalized = stripBookmarkHash(targetSlug).toLowerCase();
  if (!normalized) return undefined;
  return bookmarkList(editor, opts).find(
    (e) => e.slug.toLowerCase() === normalized
  );
}

/** Returns the bookmark entry on the current selection or target block in `editor`. */
export function bookmarkCurrent(
  editor: Editor,
  opts?: { readonly at?: NodeKey }
): BookmarkEntry | undefined {
  const target = resolveBookmarkBlock(editor, editor, opts?.at);
  if (!target || !isValidBookmarkSlug(target.node.bookmark)) {
    return undefined;
  }
  return {
    href: `#${target.node.bookmark}`,
    key: target.key,
    node: target.node,
    ...(target.root ? { root: target.root } : {}),
    slug: target.node.bookmark,
    text: textOf(editor, target.key),
  };
}

/** Returns the bookmark entry at the current selection on `editor`, or `null`. */
export function bookmarkAtSelection(editor: Editor): BookmarkEntry | null {
  return bookmarkCurrent(editor) ?? null;
}

/** Resolves a bookmark entry by slug on `editor`, or `null`. */
export function bookmarkResolve(
  editor: Editor,
  slug: string
): BookmarkEntry | null {
  return bookmarkFind(editor, slug) ?? null;
}

/** Returns whether a bookmark can be set at the current selection or target block on `editor`. */
export function bookmarkCanSet(
  editor: Editor,
  opts?: { readonly at?: NodeKey }
): boolean {
  if (editor.readOnly) return false;
  const block = resolveBookmarkBlock(editor, editor, opts?.at);
  return Boolean(block && !block.node.locked);
}

/** Jumps selection and viewport scroll to the named bookmark on `target`. */
export function bookmarkJump(
  target: Editor | Transaction,
  targetSlug: string,
  opts?: { readonly root?: string }
): boolean {
  if (isTransactionTarget(target)) {
    const editor = resolveEditorFromTarget(target);
    const lookup = stripBookmarkHash(targetSlug).toLowerCase();
    if (!lookup) return false;
    const root = resolveBookmarkRoot(editor, opts, target.state.selection);
    const entry = collectBookmarkEntries(target, root).find(
      (item) => item.slug.toLowerCase() === lookup
    );
    if (!entry) return false;
    const block = elementOf(target, entry.key);
    if (!block) return false;
    select(target, point(block.start, block.root));
    return true;
  }
  const editor = target;
  const entry = bookmarkFind(editor, targetSlug, opts);
  if (!entry) return false;
  const block = elementOf(editor, entry.key);
  if (!block) return false;
  const dest = point(block.start, block.root);
  if (!editor.readOnly) {
    editor.update(
      (tx) => {
        select(tx, dest);
      },
      { save: false }
    );
  }
  focusEditor(editor, block.root ? { root: block.root } : undefined);
  void scrollEditorIntoView(editor, dest);
  const domNode = resolveDOMNode(editor, entry.key);
  if (domNode && typeof domNode.scrollIntoView === 'function') {
    try {
      domNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      domNode.scrollIntoView();
    }
  }
  return true;
}

/** Removes a bookmark by slug or at the current/specified block location on `target`. */
export function bookmarkRemove(
  target: Editor | Transaction,
  targetArg?: string | { readonly at?: NodeKey }
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    if (typeof targetArg === 'string') {
      const lookup = stripBookmarkHash(targetArg).toLowerCase();
      if (!lookup) return false;
      const root = resolveBookmarkRoot(editor, undefined, tx.state.selection);
      const entry = collectBookmarkEntries(tx, root).find(
        (item) => item.slug.toLowerCase() === lookup
      );
      if (!entry) return false;
      setProps(tx, entry.key, { bookmark: null });
      return true;
    }
    const resolved = resolveBookmarkBlock(tx, editor, targetArg?.at);
    if (!resolved || !isValidBookmarkSlug(resolved.node.bookmark)) return false;
    setProps(tx, resolved.key, { bookmark: null });
    return true;
  });
}

/** Renames a bookmark slug and updates matching `#slug` links on `target`. */
export function bookmarkRename(
  target: Editor | Transaction,
  from: string,
  to: string,
  opts?: { readonly root?: string }
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const fromLower = stripBookmarkHash(from).toLowerCase();
    const nextSlug = stripBookmarkHash(to);
    if (!fromLower || !isValidBookmarkSlug(nextSlug)) return false;
    const root = resolveBookmarkRoot(editor, opts, tx.state.selection);
    const all = collectBookmarkEntries(tx, root);
    const cur = all.find((item) => item.slug.toLowerCase() === fromLower);
    if (!cur) return false;
    const nextLower = nextSlug.toLowerCase();
    const collision = all.find(
      (item) => item.slug.toLowerCase() === nextLower && item.key !== cur.key
    );
    if (collision) return false;
    if (cur.slug === nextSlug) return true;
    setProps(tx, cur.key, { bookmark: nextSlug });
    for (const linkKey of collectMatchingHashLinkKeys(tx, fromLower, root)) {
      setProps(tx, linkKey, { url: `#${nextSlug}` });
    }
    return true;
  });
}

/** Assigns a unique bookmark slug to the current or targeted block on `target`. */
export function bookmarkSet(
  target: Editor | Transaction,
  slug: string,
  opts?: { readonly at?: NodeKey }
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const clean = stripBookmarkHash(slug);
    if (!isValidBookmarkSlug(clean)) return false;
    const resolved = resolveBookmarkBlock(tx, editor, opts?.at);
    if (!resolved || resolved.node.locked) return false;
    const cleanLower = clean.toLowerCase();
    const existing = collectBookmarkEntries(tx, resolved.root).find(
      (item) => item.slug.toLowerCase() === cleanLower
    );
    if (existing && existing.key !== resolved.key) return false;
    if (resolved.node.bookmark === clean) return true;
    setProps(tx, resolved.key, { bookmark: clean });
    return true;
  });
}

const dedupeDuplicateBookmarks = (editor: Editor): void => {
  const seen = new Set<string>();
  const dupKeys: NodeKey[] = [];
  visitBlocks(editor, span(0, editor.doc.size()), (block) => {
    if (!isValidBookmarkSlug(block.node.bookmark)) return;
    const lower = block.node.bookmark.toLowerCase();
    if (seen.has(lower)) dupKeys.push(block.key);
    else seen.add(lower);
  });
  if (dupKeys.length > 0) {
    editor.update(
      (tx) => {
        for (const key of dupKeys) {
          setProps(tx, key, { bookmark: null });
        }
      },
      { save: false, tags: ['bookmark:dedupe'] }
    );
  }
};

/** Core plugin managing named document bookmarks and anchor navigation. */
export const BookmarkPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => {
      const targetTypes = Array.isArray(options.targetPlugins)
        ? options.targetPlugins
            .map((t) =>
              typeof t === 'string'
                ? t
                : t &&
                    typeof t === 'object' &&
                    typeof (t as { readonly key?: unknown }).key === 'string'
                  ? (t as { readonly key: string }).key
                  : ''
            )
            .filter(Boolean)
        : ['paragraph', 'heading'];
      return [
        nodeSchema(
          {
            inline: true,
            properties: { slug: { kind: 'string' } },
            type: 'bookmark',
            void: true,
          },
          'bookmark'
        ),
        provide(domElementSpecFacet, {
          reads: ['bookmark', 'slug'],
          renderer: (el) => {
            const slug = isValidBookmarkSlug(el.bookmark)
              ? el.bookmark
              : typeof el.slug === 'string'
                ? (normalizeBookmarkSlug(el.slug) ?? '')
                : '';
            return draw({
              attrs: { 'data-bookmark': slug, ...(slug ? { id: slug } : {}) },
              children: [],
              tag: 'span',
            });
          },
          type: 'bookmark',
        }),
        inject(
          (node) =>
            isValidBookmarkSlug(node.bookmark)
              ? { attrs: { 'data-bookmark': node.bookmark } }
              : null,
          targetTypes,
          ['bookmark']
        ),
        provide(lifecycleFacet, {
          key: 'bookmark',
          mount: ({ editor }) => {
            const sel = selectionOf(editor);
            if (sel) lastBookmarkSelections.set(editor, sel);
          },
          onCommit: ({ editor, receipt }) => {
            const liveSel = receipt.after.selection ?? selectionOf(editor);
            if (liveSel) lastBookmarkSelections.set(editor, liveSel);
            if (!hasEdits(receipt)) return;
            if (
              receipt.change.origin === 'undo' ||
              receipt.change.origin === 'redo' ||
              receipt.change.origin === 'remote' ||
              receipt.change.tags.includes('bookmark:dedupe')
            ) {
              return;
            }
            const hasChangedBookmark = receipt.dirty.some((key) => {
              const afterNode = receipt.after.doc.node(key);
              if (
                !afterNode ||
                !isValidBookmarkSlug(afterNode.value.bookmark)
              ) {
                return false;
              }
              const beforeNode = receipt.before.doc.node(key);
              return beforeNode?.value.bookmark !== afterNode.value.bookmark;
            });
            if (hasChangedBookmark) {
              dedupeDuplicateBookmarks(editor);
            }
          },
        }),
      ];
    },
    key: 'bookmark',
    options: {
      targetPlugins: ['paragraph', 'heading'] as readonly unknown[],
    },
  });
