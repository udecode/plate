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
} from '../../core';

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

const lastBookmarkSelections = new WeakMap<object, unknown>();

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
  const current = liveSel !== undefined ? liveSel : editor.read.selection();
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
      const node = editor.read.node(candidatePath, loc.root);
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
    const blocks = editor.read.nodes.blocks({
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

/** Core plugin managing named document bookmarks and anchor navigation. */
export const BaseBookmarkPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    activate: ({ editor }) => {
      const sel = (editor as Editor).read.selection();
      if (sel) {
        lastBookmarkSelections.set(
          getBookmarkSelectionKey(editor as Editor),
          sel
        );
      }
    },
    api: ({ editor, options }) => {
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const list = (opts?: {
        readonly root?: string;
      }): readonly BookmarkEntry[] => {
        const root = resolveRoot(opts);
        return collectBookmarkEntries(
          root ? editor.read.children(root) : editor.read.value().children,
          root
        );
      };
      const find = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => {
        const normalized = stripBookmarkHash(targetSlug).toLowerCase();
        if (!normalized) return undefined;
        return list(opts).find((e) => e.slug.toLowerCase() === normalized);
      };
      const current = (opts?: {
        readonly at?: unknown;
      }): BookmarkEntry | undefined => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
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
      };
      const canSet = (opts?: { readonly at?: unknown }): boolean => {
        if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
          return false;
        }
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const block = resolveBookmarkBlock(editor, opts?.at, allowed);
        return !!block && !block.node.locked;
      };
      const jump = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): boolean => {
        const entry = find(targetSlug, opts);
        if (!entry) return false;
        if (!editor.read.view.isReadOnly() && !editor.read.view.isViewing()) {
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
        const point = findFirstTextPointInNode(
          entry.node,
          entry.path,
          entry.root
        );
        if (point && editor.api.dom?.scrollIntoView) {
          editor.api.dom.focus?.();
          editor.api.dom.scrollIntoView(point, {
            block: 'start',
            scrollMode: 'always',
          });
          return true;
        }
        const domApi = (
          editor.api as {
            readonly dom?: {
              readonly resolveDOMNode?: (n: unknown) => unknown;
            };
          }
        )?.dom;
        const domNode = domApi?.resolveDOMNode?.(entry.node) as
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
      };
      return {
        atSelection: (): BookmarkEntry | null => current() ?? null,
        canSet,
        current,
        find,
        jump,
        list,
        resolve: (slug: string): BookmarkEntry | null => find(slug) ?? null,
      };
    },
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
          editor.read.selection() ??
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
            editor.read.children(root),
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
                tx.setNodeProps(item.path, { bookmark: undefined }, item.root);
              }
            },
            { origin: 'bookmark:dedupe-split', save: false }
          );
        }
      },
    },
    read: ({ editor, options }) => {
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const list = (opts?: {
        readonly root?: string;
      }): readonly BookmarkEntry[] => {
        const root = resolveRoot(opts);
        return collectBookmarkEntries(
          root ? editor.read.children(root) : editor.read.value().children,
          root
        );
      };
      const find = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => {
        const normalized = stripBookmarkHash(targetSlug).toLowerCase();
        if (!normalized) return undefined;
        return list(opts).find((e) => e.slug.toLowerCase() === normalized);
      };
      const current = (opts?: {
        readonly at?: unknown;
      }): BookmarkEntry | undefined => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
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
      };
      const canSet = (opts?: { readonly at?: unknown }): boolean => {
        if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
          return false;
        }
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const block = resolveBookmarkBlock(editor, opts?.at, allowed);
        return !!block && !block.node.locked;
      };
      return {
        atSelection: (): BookmarkEntry | null => current() ?? null,
        canSet,
        current,
        find,
        list,
        resolve: (slug: string): BookmarkEntry | null => find(slug) ?? null,
      };
    },
    targetPlugins: ['paragraph', 'heading'],
    update: (ctx) => {
      const editor = ctx.editor as Editor;
      const options = ctx.options as Record<string, unknown> | undefined;
      const tx = ctx.tx as Transaction;
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor, tx.selection()) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const rootChildren = (root?: string): readonly Descendant[] =>
        root ? tx.children(root) : tx.children();
      const resolveTxBlock = (at: unknown) => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const loc = extractBookmarkLocation(
          at ?? getEffectiveBookmarkSelection(editor, tx.selection())
        );
        if (!loc || loc.path.length === 0) return null;
        for (let len = loc.path.length; len >= 1; len -= 1) {
          const candidatePath = loc.path.slice(0, len);
          const node = tx.nodes.get(candidatePath, loc.root)?.[0];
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
      };

      return {
        jump: (
          targetSlug: string,
          opts?: { readonly root?: string }
        ): boolean => {
          const lookup = stripBookmarkHash(targetSlug).toLowerCase();
          if (!lookup) return false;
          const root = resolveRoot(opts);
          const entry = collectBookmarkEntries(rootChildren(root), root).find(
            (item) => item.slug.toLowerCase() === lookup
          );
          if (!entry) return false;
          const startPt = findFirstTextPointInNode(
            entry.node,
            entry.path,
            root
          );
          if (!startPt) return false;
          tx.setSelection({
            anchor: startPt,
            focus: startPt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
          return true;
        },
        remove: (targetArg?: string | { readonly at?: unknown }): boolean => {
          if (typeof targetArg === 'string') {
            const lookup = stripBookmarkHash(targetArg).toLowerCase();
            if (!lookup) return false;
            const root = resolveRoot();
            const entry = collectBookmarkEntries(rootChildren(root), root).find(
              (item) => item.slug.toLowerCase() === lookup
            );
            if (!entry) return false;
            tx.setNodeProps(entry.path, { bookmark: undefined }, root);
            return true;
          }
          const resolved = resolveTxBlock(targetArg?.at);
          if (!resolved || !isValidBookmarkSlug(resolved.node.bookmark)) {
            return false;
          }
          tx.setNodeProps(
            resolved.path,
            { bookmark: undefined },
            resolved.root
          );
          return true;
        },
        rename: (
          from: string,
          to: string,
          opts?: { readonly root?: string }
        ): boolean => {
          const fromLower = stripBookmarkHash(from).toLowerCase();
          const nextSlug = stripBookmarkHash(to);
          if (!fromLower || !isValidBookmarkSlug(nextSlug)) return false;
          const root = resolveRoot(opts);
          const children = rootChildren(root);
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
          tx.setNodeProps(cur.path, { bookmark: nextSlug }, root);
          const linkPaths = collectMatchingHashLinkPaths(children, fromLower);
          for (const linkPath of linkPaths) {
            tx.setNodeProps(linkPath, { url: `#${nextSlug}` }, root);
          }
          return true;
        },
        set: (slug: string, opts?: { readonly at?: unknown }): boolean => {
          const clean = stripBookmarkHash(slug);
          if (!isValidBookmarkSlug(clean)) return false;
          const resolved = resolveTxBlock(opts?.at);
          if (!resolved || resolved.node.locked) return false;
          const cleanLower = clean.toLowerCase();
          const existing = collectBookmarkEntries(
            rootChildren(resolved.root),
            resolved.root
          ).find((item) => item.slug.toLowerCase() === cleanLower);
          if (existing && pathCompare(existing.path, resolved.path) !== 0) {
            return false;
          }
          if (resolved.node.bookmark === clean) return true;
          tx.setNodeProps(resolved.path, { bookmark: clean }, resolved.root);
          return true;
        },
      };
    },
  });
