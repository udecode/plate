import {
  type ElementNode,
  type Path,
  type Descendant,
  isElementNode,
  getPlainText,
  isTextNode,
  type Editor,
  definePlugin as _defineCorePlugin,
  type Commit,
  type Transaction,
  pathCompare,
  childrenGet,
  focusEditor,
  resolveDOMNode,
  isEditorViewing,
  nodeGet,
  nodesBlocks,
  nodesGet,
  scrollEditorIntoView,
  selectionGet,
  valueGet,
  nodesSet,
} from '../../core';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
  runBlockUpdate,
} from './block-utils';

/** Resolved document bookmark target with its slug, href, node, path, and text. */
export interface BookmarkEntry {
  readonly href: string;
  readonly node: ElementNode;
  readonly path: Path;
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
  nodes: readonly Descendant[],
  root?: string,
  basePath: Path = [],
  out: BookmarkEntry[] = []
): BookmarkEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    const slug = isValidBookmarkSlug(node.bookmark)
      ? node.bookmark
      : node.type === 'bookmark' && typeof (node.slug ?? node.id) === 'string'
        ? normalizeBookmarkSlug((node.slug ?? node.id) as string)
        : undefined;
    if (slug) {
      out.push({
        href: `#${slug}`,
        node,
        path,
        ...(root ? { root } : {}),
        slug,
        text: getPlainText([node]),
      });
    }
    collectBookmarkEntries(node.children, root, path, out);
  }
  return out;
}

function collectMatchingHashLinkPaths(
  nodes: readonly Descendant[],
  targetLower: string,
  basePath: Path = [],
  out: Path[] = []
): Path[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    if (
      typeof node.url === 'string' &&
      node.url.startsWith('#') &&
      node.url.slice(1).trim().toLowerCase() === targetLower
    ) {
      out.push(path);
    }
    collectMatchingHashLinkPaths(node.children, targetLower, path, out);
  }
  return out;
}

function findFirstTextPointInNode(
  node: Descendant,
  basePath: Path,
  root?: string
): {
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
} | null {
  if (isTextNode(node)) {
    return { offset: 0, path: basePath, ...(root ? { root } : {}) };
  }
  if (!isElementNode(node)) return null;
  for (let i = 0; i < node.children.length; i += 1) {
    const found = findFirstTextPointInNode(
      node.children[i],
      [...basePath, i],
      root
    );
    if (found) return found;
  }
  return null;
}

function extractBookmarkLocation(
  at: unknown
): { readonly path: Path; readonly root?: string } | null {
  if (!at) return null;
  if (Array.isArray(at) && at.every((n) => typeof n === 'number')) {
    return { path: at };
  }
  if (typeof at === 'object') {
    const rec = at as Record<string, unknown>;
    const root =
      typeof rec.root === 'string' && rec.root !== 'main'
        ? rec.root
        : undefined;
    if (
      Array.isArray(rec.path) &&
      rec.path.every((n) => typeof n === 'number')
    ) {
      return { path: rec.path, ...(root ? { root } : {}) };
    }
    if (rec.anchor && typeof rec.anchor === 'object') {
      const anchor = rec.anchor as Record<string, unknown>;
      if (
        Array.isArray(anchor.path) &&
        anchor.path.every((n) => typeof n === 'number')
      ) {
        const anchorRoot =
          typeof anchor.root === 'string' && anchor.root !== 'main'
            ? anchor.root
            : root;
        return {
          path: anchor.path,
          ...(anchorRoot ? { root: anchorRoot } : {}),
        };
      }
    }
    if (Array.isArray(rec.paths) && rec.paths.length > 0) {
      const first = rec.paths[0];
      if (Array.isArray(first) && first.every((n) => typeof n === 'number')) {
        return { path: first, ...(root ? { root } : {}) };
      }
    }
  }
  return null;
}

function resolveBookmarkTargetTypes(
  editor: Editor,
  options?: Record<string, unknown>
): ReadonlySet<string> {
  const entry = editor.kit.pluginsByKey.get('bookmark');
  const specRec = entry?.handle.spec as
    | {
        readonly inject?: { readonly targetPlugins?: readonly unknown[] };
        readonly targetPlugins?: readonly unknown[];
      }
    | undefined;
  const rawTargets =
    (options?.targetPlugins as readonly unknown[] | undefined) ??
    (entry?.options?.targetPlugins as readonly unknown[] | undefined) ??
    specRec?.targetPlugins ??
    specRec?.inject?.targetPlugins;
  const out = new Set<string>();
  if (Array.isArray(rawTargets) && rawTargets.length > 0) {
    for (const t of rawTargets) {
      if (typeof t === 'string') {
        out.add(t);
      } else if (t && typeof t === 'object') {
        const rec = t as Record<string, unknown>;
        const handleRec =
          rec.handle && typeof rec.handle === 'object'
            ? (rec.handle as Record<string, unknown>)
            : rec;
        const spec = handleRec.spec as Record<string, unknown> | undefined;
        const node = spec?.node as { readonly type?: string } | undefined;
        const typeName =
          typeof node?.type === 'string'
            ? node.type
            : typeof handleRec.key === 'string'
              ? handleRec.key
              : typeof rec.key === 'string'
                ? rec.key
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

const lastBookmarkSelections =
  /*#__PURE__*/
  new WeakMap<object, unknown>();

function getBookmarkSelectionKey(editor: Editor): object {
  let cur: { readonly editor?: unknown; readonly getSession?: () => object } =
    editor as { readonly editor?: unknown; readonly getSession?: () => object };
  while (cur.editor && typeof cur.editor === 'object' && cur.editor !== cur) {
    cur = cur.editor;
  }
  return (
    (typeof cur.getSession === 'function' ? cur.getSession() : null) ?? cur
  );
}

function getEffectiveBookmarkSelection(
  editor: Editor,
  liveSel?: unknown
): unknown {
  const key = getBookmarkSelectionKey(editor);
  const current = liveSel !== undefined ? liveSel : selectionGet(editor);
  if (current) {
    lastBookmarkSelections.set(key, current);
    return current;
  }
  const cached = lastBookmarkSelections.get(key);
  if (cached) return cached;
  const last = editor.lastCommit?.();
  const recovered = last?.selectionAfter ?? last?.selectionBefore ?? null;
  if (recovered) {
    lastBookmarkSelections.set(key, recovered);
    return recovered;
  }
  return null;
}

function resolveBookmarkBlock(
  editor: Editor,
  at: unknown,
  allowedTypes: ReadonlySet<string>
): {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
} | null {
  const target = at ?? getEffectiveBookmarkSelection(editor);
  const loc = extractBookmarkLocation(target);
  if (loc && loc.path.length > 0) {
    for (let len = loc.path.length; len >= 1; len -= 1) {
      const candidatePath = loc.path.slice(0, len);
      const node = nodeGet(editor, candidatePath, loc.root);
      if (
        node &&
        isElementNode(node) &&
        (allowedTypes.has(node.type) || isValidBookmarkSlug(node.bookmark))
      ) {
        return {
          node,
          path: candidatePath,
          ...(loc.root ? { root: loc.root } : {}),
        };
      }
    }
  }
  if (target) {
    const root = loc?.root;
    const blocks = nodesBlocks(editor, {
      at: target,
      mode: 'lowest',
      ...(root ? { root } : {}),
    });
    for (const [node, path] of blocks) {
      if (
        isElementNode(node) &&
        (allowedTypes.has(node.type) || isValidBookmarkSlug(node.bookmark))
      ) {
        return { node, path, ...(root ? { root } : {}) };
      }
    }
  }
  return null;
}

function resolveBookmarkRoot(
  editor: Editor,
  opts?: { readonly root?: string },
  liveSel?: unknown
): string | undefined {
  if (opts?.root) return opts.root;
  const sel = getEffectiveBookmarkSelection(editor, liveSel) as
    | { readonly root?: unknown }
    | null
    | undefined;
  return sel && typeof sel.root === 'string' ? sel.root : undefined;
}

function resolveBookmarkTxBlock(
  tx: Transaction,
  editor: Editor,
  at: unknown,
  options?: Record<string, unknown>
): {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
} | null {
  const allowed = resolveBookmarkTargetTypes(editor, options);
  const loc = extractBookmarkLocation(
    at ?? getEffectiveBookmarkSelection(editor, tx.selection())
  );
  if (!loc || loc.path.length === 0) return null;
  for (let len = loc.path.length; len >= 1; len -= 1) {
    const candidatePath = loc.path.slice(0, len);
    const node = nodesGet(tx, candidatePath, loc.root)?.[0];
    if (
      node &&
      isElementNode(node) &&
      (allowed.has(node.type) || isValidBookmarkSlug(node.bookmark))
    ) {
      return {
        node,
        path: candidatePath,
        ...(loc.root ? { root: loc.root } : {}),
      };
    }
  }
  return null;
}

/** Lists all bookmark entries in `editor` (or the specified root). */
export function bookmarkList(
  editor: Editor,
  opts?: { readonly root?: string }
): readonly BookmarkEntry[] {
  const root = resolveBookmarkRoot(editor, opts);
  return collectBookmarkEntries(
    root ? childrenGet(editor, root) : valueGet(editor).children,
    root
  );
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
  opts?: { readonly at?: unknown }
): BookmarkEntry | undefined {
  const allowed = resolveBookmarkTargetTypes(editor);
  const target = resolveBookmarkBlock(editor, opts?.at, allowed);
  if (!target || !isValidBookmarkSlug(target.node.bookmark)) {
    return undefined;
  }
  return {
    href: `#${target.node.bookmark}`,
    node: target.node,
    path: target.path,
    ...(target.root ? { root: target.root } : {}),
    slug: target.node.bookmark,
    text: getPlainText([target.node]),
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
  opts?: { readonly at?: unknown }
): boolean {
  if (editor.state.readOnly || isEditorViewing(editor)) {
    return false;
  }
  const allowed = resolveBookmarkTargetTypes(editor);
  const block = resolveBookmarkBlock(editor, opts?.at, allowed);
  return !!block && !block.node.locked;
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
    const root = resolveBookmarkRoot(editor, opts, target.selection());
    const children = root ? target.children(root) : target.children();
    const entry = collectBookmarkEntries(children, root).find(
      (item) => item.slug.toLowerCase() === lookup
    );
    if (!entry) return false;
    const startPt = findFirstTextPointInNode(entry.node, entry.path, root);
    if (!startPt) return false;
    target.setSelection({
      anchor: startPt,
      focus: startPt,
      kind: 'text',
      ...(root ? { root } : {}),
    });
    return true;
  }
  const editor = target;
  const entry = bookmarkFind(editor, targetSlug, opts);
  if (!entry) return false;
  if (!editor.state.readOnly && !isEditorViewing(editor)) {
    const startPt = findFirstTextPointInNode(
      entry.node,
      entry.path,
      entry.root
    );
    if (startPt) {
      editor.tx((tx) => {
        tx.setSelection({
          anchor: startPt,
          focus: startPt,
          kind: 'text',
          ...(entry.root ? { root: entry.root } : {}),
        });
      });
    }
  }
  const point = findFirstTextPointInNode(entry.node, entry.path, entry.root);
  if (point) {
    focusEditor(editor);
    scrollEditorIntoView(editor, point, {
      block: 'start',
      scrollMode: 'always',
    });
    return true;
  }
  const domNode = resolveDOMNode(editor, entry.node) as
    | { readonly scrollIntoView?: (o?: unknown) => void }
    | null
    | undefined;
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
  targetArg?: string | { readonly at?: unknown }
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    if (typeof targetArg === 'string') {
      const lookup = stripBookmarkHash(targetArg).toLowerCase();
      if (!lookup) return false;
      const root = resolveBookmarkRoot(editor, undefined, tx.selection());
      const children = root ? tx.children(root) : tx.children();
      const entry = collectBookmarkEntries(children, root).find(
        (item) => item.slug.toLowerCase() === lookup
      );
      if (!entry) return false;
      nodesSet(tx, { bookmark: undefined }, { at: entry.path, root });
      return true;
    }
    const resolved = resolveBookmarkTxBlock(tx, editor, targetArg?.at);
    if (!resolved || !isValidBookmarkSlug(resolved.node.bookmark)) {
      return false;
    }
    nodesSet(
      tx,
      { bookmark: undefined },
      { at: resolved.path, root: resolved.root }
    );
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
    const root = resolveBookmarkRoot(editor, opts, tx.selection());
    const children = root ? tx.children(root) : tx.children();
    const all = collectBookmarkEntries(children, root);
    const cur = all.find((item) => item.slug.toLowerCase() === fromLower);
    if (!cur) return false;
    const nextLower = nextSlug.toLowerCase();
    const collision = all.find(
      (item) =>
        item.slug.toLowerCase() === nextLower &&
        pathCompare(item.path, cur.path) !== 0
    );
    if (collision) return false;
    if (cur.slug === nextSlug) return true;
    nodesSet(tx, { bookmark: nextSlug }, { at: cur.path, root });
    const linkPaths = collectMatchingHashLinkPaths(children, fromLower);
    for (const linkPath of linkPaths) {
      nodesSet(tx, { url: `#${nextSlug}` }, { at: linkPath, root });
    }
    return true;
  });
}

/** Assigns a unique bookmark slug to the current or targeted block on `target`. */
export function bookmarkSet(
  target: Editor | Transaction,
  slug: string,
  opts?: { readonly at?: unknown }
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const clean = stripBookmarkHash(slug);
    if (!isValidBookmarkSlug(clean)) return false;
    const resolved = resolveBookmarkTxBlock(tx, editor, opts?.at);
    if (!resolved || resolved.node.locked) return false;
    const cleanLower = clean.toLowerCase();
    const children = resolved.root ? tx.children(resolved.root) : tx.children();
    const existing = collectBookmarkEntries(children, resolved.root).find(
      (item) => item.slug.toLowerCase() === cleanLower
    );
    if (existing && pathCompare(existing.path, resolved.path) !== 0) {
      return false;
    }
    if (resolved.node.bookmark === clean) return true;
    nodesSet(
      tx,
      { bookmark: clean },
      { at: resolved.path, root: resolved.root }
    );
    return true;
  });
}

/** Core plugin managing named document bookmarks and anchor navigation. */
export const BaseBookmarkPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    activate: ({ editor }) => {
      const sel = selectionGet(editor as Editor);
      if (sel) {
        lastBookmarkSelections.set(
          getBookmarkSelectionKey(editor as Editor),
          sel
        );
      }
    },
    api: ({ editor }) => ({
      atSelection: (): BookmarkEntry | null => bookmarkAtSelection(editor),
      canSet: (opts?: { readonly at?: unknown }): boolean =>
        bookmarkCanSet(editor, opts),
      current: (opts?: { readonly at?: unknown }): BookmarkEntry | undefined =>
        bookmarkCurrent(editor, opts),
      find: (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => bookmarkFind(editor, targetSlug, opts),
      jump: (targetSlug: string, opts?: { readonly root?: string }): boolean =>
        bookmarkJump(editor, targetSlug, opts),
      list: (opts?: { readonly root?: string }): readonly BookmarkEntry[] =>
        bookmarkList(editor, opts),
      resolve: (slug: string): BookmarkEntry | null =>
        bookmarkResolve(editor, slug),
    }),
    dom: {
      element: (el) => {
        const slug = isValidBookmarkSlug(el.bookmark)
          ? el.bookmark
          : typeof el.slug === 'string'
            ? (normalizeBookmarkSlug(el.slug) ?? '')
            : '';
        return {
          attrs: { 'data-bookmark': slug, ...(slug ? { id: slug } : {}) },
          tag: 'span',
          void: true,
        };
      },
    },
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'bookmark',
        transformProps: ({
          nodeValue,
          props,
        }: {
          readonly nodeValue?: unknown;
          readonly props?: Record<string, unknown>;
        }) =>
          isValidBookmarkSlug(nodeValue)
            ? { ...props, 'data-bookmark': nodeValue }
            : (props ?? {}),
      },
    },
    key: 'bookmark',
    node: { inline: true, type: 'bookmark', void: true },
    on: {
      commit: ({
        commit,
        editor,
      }: {
        readonly commit: Commit;
        readonly editor: Editor;
      }) => {
        const key = getBookmarkSelectionKey(editor);
        const liveSel =
          commit.selectionAfter ??
          selectionGet(editor) ??
          commit.selectionBefore;
        if (liveSel) {
          lastBookmarkSelections.set(key, liveSel);
        }
        if (
          !commit.docChanged ||
          commit.meta.origin === 'bookmark:dedupe-split' ||
          commit.meta.origin === 'history:undo' ||
          commit.meta.origin === 'history:redo' ||
          commit.tags.includes('historic') ||
          commit.tags.includes('collaboration')
        ) {
          return;
        }
        const canCreateDuplicate = commit.steps.some(
          (step) =>
            step.kind !== 'spliceText' &&
            step.kind !== 'setLeafMarks' &&
            step.kind !== 'setSelection'
        );
        if (!canCreateDuplicate) return;

        const roots = new Set<string | undefined>();
        for (const step of commit.steps) {
          if (step.kind === 'moveNode') {
            roots.add(step.toRoot);
          } else if ('root' in step) {
            roots.add(step.root);
          } else {
            roots.add(undefined);
          }
        }
        const dupPaths: Array<{ readonly path: Path; readonly root?: string }> =
          [];
        for (const root of roots) {
          const seen = new Set<string>();
          for (const entry of collectBookmarkEntries(
            childrenGet(editor, root),
            root
          )) {
            const slug = entry.slug.toLowerCase();
            if (seen.has(slug)) dupPaths.push({ path: entry.path, root });
            seen.add(slug);
          }
        }
        if (dupPaths.length > 0) {
          editor.tx(
            (tx: Transaction) => {
              for (const item of dupPaths) {
                nodesSet(
                  tx,
                  { bookmark: undefined },
                  { at: item.path, root: item.root }
                );
              }
            },
            { origin: 'bookmark:dedupe-split', save: false }
          );
        }
      },
    },
    read: ({ editor }) => ({
      atSelection: (): BookmarkEntry | null => bookmarkAtSelection(editor),
      canSet: (opts?: { readonly at?: unknown }): boolean =>
        bookmarkCanSet(editor, opts),
      current: (opts?: { readonly at?: unknown }): BookmarkEntry | undefined =>
        bookmarkCurrent(editor, opts),
      find: (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => bookmarkFind(editor, targetSlug, opts),
      list: (opts?: { readonly root?: string }): readonly BookmarkEntry[] =>
        bookmarkList(editor, opts),
      resolve: (slug: string): BookmarkEntry | null =>
        bookmarkResolve(editor, slug),
    }),
    targetPlugins: ['paragraph', 'heading'],
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        jump: (
          targetSlug: string,
          opts?: { readonly root?: string }
        ): boolean => bookmarkJump(tx, targetSlug, opts),
        remove: (targetArg?: string | { readonly at?: unknown }): boolean =>
          bookmarkRemove(tx, targetArg),
        rename: (
          from: string,
          to: string,
          opts?: { readonly root?: string }
        ): boolean => bookmarkRename(tx, from, to, opts),
        set: (slug: string, opts?: { readonly at?: unknown }): boolean =>
          bookmarkSet(tx, slug, opts),
      };
    },
  });
