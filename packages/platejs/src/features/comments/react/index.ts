import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  allBlocks,
  definePlugin,
  type Editor,
  ends,
  getPluginStore,
  hasPlugin,
  isElementNode,
  keymap,
  type NodeKey,
  type Point,
  provide,
  span,
  widthOf,
} from '../../../core';
import { domEvents, type MountedHost, viewFacet } from '../../../core/mounted';
import {
  CommentsPlugin as CoreCommentsPlugin,
  commentsActiveIds,
  commentsAttachment,
  commentsBegin,
  commentsGetSnapshot,
  commentsGetThread,
  commentsGetThreads,
  commentsSetActive,
  commentsSubscribeActive,
  commentsSubscribeAnchors,
  commentsSubscribeAttachments,
  commentsSubscribeSnapshot,
  commentsSubscribeThread,
  commentsSubscribeThreads,
  type CommentsPluginOptions,
  type CommentThread,
  type PendingComment,
} from '../../../features/comments';
import { useOptionalEditor } from '../../../react';

const mountListenersByEditor = new WeakMap<object, Set<() => void>>();
const mountsByEditor = new WeakMap<object, Set<MountedHost>>();

const mountKeyOf = (editor: Editor): object => {
  try {
    return getPluginStore(editor, CoreCommentsPlugin.key);
  } catch {
    return editor;
  }
};

const registerMount = (mounted: MountedHost) => {
  const key = mountKeyOf(mounted.editor);
  let set = mountsByEditor.get(key);
  if (!set) {
    set = new Set();
    mountsByEditor.set(key, set);
  }
  set.add(mounted);
  notifyMountListeners(mounted.editor);
  return () => {
    set.delete(mounted);
    if (set.size === 0) mountsByEditor.delete(key);
    notifyMountListeners(mounted.editor);
  };
};

const notifyMountListeners = (editor: Editor) => {
  const listeners = mountListenersByEditor.get(mountKeyOf(editor));
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
};

const subscribeMountListeners = (editor: Editor, listener: () => void) => {
  const key = mountKeyOf(editor);
  let listeners = mountListenersByEditor.get(key);
  if (!listeners) {
    listeners = new Set();
    mountListenersByEditor.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) mountListenersByEditor.delete(key);
  };
};

/** React plugin for anchored inline comment threads, press activation, and keyboard shortcut. */
export const CommentsPlugin =
  /*#__PURE__*/
  definePlugin<CommentsPluginOptions>({
    key: CoreCommentsPlugin.key,
    requires: [CoreCommentsPlugin],
    build: () => [
      provide(viewFacet, (mounted) => registerMount(mounted)),
      domEvents({
        pointerdown({ editor, event }) {
          const { target } = event;
          const el =
            target instanceof Element
              ? target
              : target instanceof Node
                ? target.parentElement
                : null;
          const commentEl =
            el?.closest('[data-comment-id]') ??
            (el?.tagName === 'A'
              ? el.querySelector('[data-comment-id]')
              : null);
          if (commentEl) {
            const rawIds =
              commentEl.getAttribute('data-comment-ids') ??
              commentEl.getAttribute('data-comment-id');
            const ids = rawIds ? rawIds.split(/\s+/).filter(Boolean) : [];
            if (ids.length > 0) {
              commentsSetActive(editor, ids);
              return;
            }
          }
          if (commentsActiveIds(editor).length > 0) {
            commentsSetActive(editor, []);
          }
        },
        click({ editor, event }) {
          const { target } = event;
          const el =
            target instanceof Element
              ? target
              : target instanceof Node
                ? target.parentElement
                : null;
          const commentEl =
            el?.closest('[data-comment-id]') ??
            (el?.tagName === 'A'
              ? el.querySelector('[data-comment-id]')
              : null);
          if (commentEl) {
            const rawIds =
              commentEl.getAttribute('data-comment-ids') ??
              commentEl.getAttribute('data-comment-id');
            const ids = rawIds ? rawIds.split(/\s+/).filter(Boolean) : [];
            if (ids.length > 0) {
              commentsSetActive(editor, ids);
            }
          }
        },
      }),
      keymap(CoreCommentsPlugin.key, {
        comment: {
          handler: ({ editor }) => commentsBegin(editor),
          keys: 'mod+shift+m',
          readOnly: true,
        },
      }),
    ],
  });

/** Indexed mapping between document block keys, comment groups, and thread IDs. */
export type CommentThreadIndex = Readonly<{
  areaBlockIndexOf: (point: Point) => number | undefined;
  blockThreads: ReadonlyMap<NodeKey | string, readonly string[]>;
  groupThreads: ReadonlyMap<string, readonly string[]>;
  threadBlocks: ReadonlyMap<string, readonly NodeKey[]>;
}>;

const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const EMPTY_INDEX: CommentThreadIndex = Object.freeze({
  areaBlockIndexOf: () => undefined,
  blockThreads: new Map(),
  groupThreads: new Map(),
  threadBlocks: new Map(),
});
const emptySubscribe = (_listener: () => void) => () => {};

function sameReadonlyArray<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameArrayMap<K, V>(
  a: ReadonlyMap<K, readonly V[]>,
  b: ReadonlyMap<K, readonly V[]>
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, aVal] of a) {
    const bVal = b.get(k);
    if (!bVal || !sameReadonlyArray(aVal, bVal)) return false;
  }
  return true;
}

/** Options scoping comment thread indexing to a named root or view scope. */
export type CommentThreadIndexOptions = Readonly<{
  areaRoot?: string | null;
  scope?: unknown;
}>;

interface TopLevelBlockInfo {
  readonly at: number;
  readonly end: number;
  readonly id?: string;
  readonly index: number;
  readonly key: NodeKey;
}

interface ChildRootOwner {
  readonly hostRoot: string;
  readonly topBlockId?: string;
  readonly topBlockIndex: number;
  readonly topBlockKey: NodeKey;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function readTopLevelBlocks(
  editor: Editor,
  root: string | undefined
): readonly TopLevelBlockInfo[] {
  const size = editor.state.doc.size(root);
  if (size <= 0) return [];
  const out: TopLevelBlockInfo[] = [];
  for (const [key, at, node] of editor.state.doc.nodes(span(0, size, root))) {
    if (!isElementNode(node)) continue;
    const loc = editor.state.doc.path(at);
    if (!loc || loc.path.length !== 1) continue;
    const width = widthOf(editor.state, node);
    out.push({
      at: at.pos,
      end: at.pos + Math.max(1, width) - 1,
      id:
        typeof node.id === 'string' && node.id.length > 0 ? node.id : undefined,
      index: loc.path[0] ?? out.length,
      key,
    });
  }
  return out;
}

function collectMountedAreaRoots(
  editor: Editor,
  scope: unknown
): ReadonlySet<string> | null {
  const mounts = mountsByEditor.get(mountKeyOf(editor));
  if (!mounts || mounts.size === 0) return null;
  const roots = new Set<string>();
  for (const m of mounts) {
    if (scope !== undefined && m.scope !== scope) continue;
    if (
      typeof Element !== 'undefined' &&
      m.host instanceof Element &&
      m.host.parentElement?.closest('[data-editor="true"]')
    ) {
      continue;
    }
    roots.add(m.root ?? 'main');
  }
  return roots.size > 0 ? roots : null;
}

function buildChildRootOwners(
  editor: Editor
): ReadonlyMap<string, ChildRootOwner> {
  const owners = new Map<string, ChildRootOwner>();
  const allRoots: Array<string | undefined> = [
    undefined,
    ...editor.state.doc.roots(),
  ];

  for (const root of allRoots) {
    const size = editor.state.doc.size(root);
    if (size <= 0) continue;
    const hostRoot = root ?? 'main';
    let currentTop: TopLevelBlockInfo | null = null;
    for (const [key, at, node] of editor.state.doc.nodes(span(0, size, root))) {
      if (!isElementNode(node)) continue;
      const loc = editor.state.doc.path(at);
      if (loc && loc.path.length === 1) {
        const width = widthOf(editor.state, node);
        currentTop = {
          at: at.pos,
          end: at.pos + Math.max(1, width) - 1,
          id:
            typeof node.id === 'string' && node.id.length > 0
              ? node.id
              : undefined,
          index: loc.path[0] ?? 0,
          key,
        };
      }
      if (!currentTop) continue;
      const childRoots = isRecord(node.childRoots) ? node.childRoots : null;
      if (!childRoots) continue;
      for (const value of Object.values(childRoots)) {
        if (typeof value === 'string' && value.length > 0) {
          owners.set(value, {
            hostRoot,
            topBlockId: currentTop.id,
            topBlockIndex: currentTop.index,
            topBlockKey: currentTop.key,
          });
        }
      }
    }
  }
  return owners;
}

function buildCommentThreadIndex(
  editor: Editor,
  options?: CommentThreadIndexOptions
): CommentThreadIndex & { readonly __stamp?: string } {
  const blockThreads = new Map<NodeKey | string, string[]>();
  const groupThreads = new Map<string, string[]>();
  const threadBlocks = new Map<string, NodeKey[]>();

  const areaRoot = options?.areaRoot ?? undefined;
  const mountedRoots = collectMountedAreaRoots(editor, options?.scope);
  const childRootOwners = buildChildRootOwners(editor);

  const topBlocksByRoot = new Map<string, readonly TopLevelBlockInfo[]>();
  const topBlocksFor = (root?: string) => {
    const key = root ?? 'main';
    let list = topBlocksByRoot.get(key);
    if (!list) {
      list = readTopLevelBlocks(editor, key === 'main' ? undefined : key);
      topBlocksByRoot.set(key, list);
    }
    return list;
  };

  const resolveRootArea = (
    rawRoot: string | undefined
  ):
    | Readonly<{ kind: 'direct'; area: string }>
    | Readonly<{ kind: 'host'; area: string; owner: ChildRootOwner }>
    | null => {
    const startArea = rawRoot ?? 'main';
    const isAreaMounted = (area: string) =>
      mountedRoots ? mountedRoots.has(area) : !childRootOwners.has(area);

    if (isAreaMounted(startArea)) {
      return { area: startArea, kind: 'direct' };
    }

    let cur = startArea;
    const visited = new Set<string>([cur]);
    while (true) {
      const owner = childRootOwners.get(cur);
      if (!owner) return null;
      if (isAreaMounted(owner.hostRoot)) {
        return { area: owner.hostRoot, kind: 'host', owner };
      }
      if (visited.has(owner.hostRoot)) return null;
      visited.add(owner.hostRoot);
      cur = owner.hostRoot;
    }
  };

  const addBlockThread = (blockKey: NodeKey | string, id: string) => {
    let list = blockThreads.get(blockKey);
    if (!list) {
      list = [];
      blockThreads.set(blockKey, list);
    }
    if (!list.includes(id)) list.push(id);
  };

  const addThreadBlock = (id: string, blockKey: NodeKey) => {
    let list = threadBlocks.get(id);
    if (!list) {
      list = [];
      threadBlocks.set(id, list);
    }
    if (!list.includes(blockKey)) list.push(blockKey);
  };

  for (const thread of commentsGetThreads(editor)) {
    if (thread.resolution !== null) continue;
    const att = commentsAttachment(editor, thread.id);
    if (!att) continue;
    const ranges =
      att.type === 'range'
        ? att.status === 'attached'
          ? [att.range]
          : []
        : att.ranges;
    if (att.type === 'change' && att.groupId) {
      const list = groupThreads.get(att.groupId) ?? [];
      if (!list.includes(thread.id)) list.push(thread.id);
      groupThreads.set(att.groupId, list);
    }
    let anchoredFirst = false;
    for (const range of ranges) {
      const { from, to, root } = ends(range);
      const resolved = resolveRootArea(root);
      if (!resolved) continue;
      if (areaRoot && resolved.area !== areaRoot) continue;

      if (resolved.kind === 'host') {
        const { owner } = resolved;
        if (!anchoredFirst) {
          if (att.type === 'range') {
            addBlockThread(owner.topBlockKey, thread.id);
            if (owner.topBlockId) addBlockThread(owner.topBlockId, thread.id);
          }
          anchoredFirst = true;
        }
        addThreadBlock(thread.id, owner.topBlockKey);
        continue;
      }

      const blocks = topBlocksFor(
        resolved.area === 'main' ? undefined : resolved.area
      );
      for (const block of blocks) {
        if (block.end < from || block.at > to) continue;
        if (!anchoredFirst) {
          if (att.type === 'range') {
            addBlockThread(block.key, thread.id);
            if (block.id) addBlockThread(block.id, thread.id);
          }
          anchoredFirst = true;
        }
        addThreadBlock(thread.id, block.key);
      }
    }
  }

  const stamp = [
    areaRoot ?? '*',
    mountedRoots ? [...mountedRoots].sort().join(',') : 'none',
    [...childRootOwners.entries()]
      .map(
        ([r, o]) => `${r}->${o.hostRoot}:${o.topBlockKey}:${o.topBlockIndex}`
      )
      .sort()
      .join('|'),
  ].join('#');

  return {
    __stamp: stamp,
    areaBlockIndexOf: (pt: Point): number | undefined => {
      const resolved = resolveRootArea(pt.root);
      if (!resolved) return undefined;
      if (areaRoot && resolved.area !== areaRoot) return undefined;
      if (resolved.kind === 'host') return resolved.owner.topBlockIndex;
      const blocks = topBlocksFor(
        resolved.area === 'main' ? undefined : resolved.area
      );
      for (const block of blocks) {
        if (pt.pos >= block.at && pt.pos <= block.end) return block.index;
      }
      const fallback = allBlocks(editor.state, pt.root);
      for (let i = 0; i < fallback.length; i += 1) {
        if (pt.pos >= fallback[i].at && pt.pos <= fallback[i].end) return i;
      }
      return undefined;
    },
    blockThreads,
    groupThreads,
    threadBlocks,
  };
}

/** Subscribes to a live index mapping blocks and groups to attached comment thread IDs. */
export function useCommentThreadIndex(
  options?: CommentThreadIndexOptions
): CommentThreadIndex {
  const editor = useOptionalEditor();
  const enabled = Boolean(editor && hasPlugin(editor, CoreCommentsPlugin));
  const areaRoot = options?.areaRoot ?? null;
  const scope = options?.scope;
  const cacheRef = useRef<CommentThreadIndex & { readonly __stamp?: string }>(
    EMPTY_INDEX
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !enabled) return emptySubscribe(onStoreChange);
      const u1 = commentsSubscribeThreads(editor, onStoreChange);
      const u2 = commentsSubscribeAnchors(editor, onStoreChange);
      const u3 = commentsSubscribeAttachments(editor, onStoreChange);
      const u4 = commentsSubscribeSnapshot(editor, onStoreChange);
      const u5 = editor.subscribe((receipt) => {
        if (receipt.before.doc !== receipt.after.doc) onStoreChange();
      });
      const u6 = subscribeMountListeners(editor, onStoreChange);
      return () => {
        u1();
        u2();
        u3();
        u4();
        u5();
        u6();
      };
    },
    [editor, enabled]
  );

  const getSnapshot = useCallback((): CommentThreadIndex => {
    if (!editor || !enabled) return EMPTY_INDEX;
    const next = buildCommentThreadIndex(editor, {
      areaRoot,
      scope,
    });
    const prev = cacheRef.current;
    if (
      prev !== EMPTY_INDEX &&
      prev.__stamp === next.__stamp &&
      sameArrayMap(prev.blockThreads, next.blockThreads) &&
      sameArrayMap(prev.groupThreads, next.groupThreads) &&
      sameArrayMap(prev.threadBlocks, next.threadBlocks)
    ) {
      return prev;
    }
    cacheRef.current = next;
    return next;
  }, [areaRoot, editor, enabled, scope]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to a single comment thread by `id`. */
export function useCommentThread(id: string | null): CommentThread | undefined {
  const editor = useOptionalEditor();
  const enabled = Boolean(
    editor && id && hasPlugin(editor, CoreCommentsPlugin)
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !id || !enabled) return emptySubscribe(onStoreChange);
      return commentsSubscribeThread(editor, id, onStoreChange);
    },
    [editor, id, enabled]
  );

  const getSnapshot = useCallback((): CommentThread | undefined => {
    if (!editor || !id || !enabled) return undefined;
    return commentsGetThread(editor, id);
  }, [editor, id, enabled]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to IDs of all unresolved (open) comment threads in the editor. */
export function useOpenCommentThreadIds(): readonly string[] {
  const editor = useOptionalEditor();
  const enabled = Boolean(editor && hasPlugin(editor, CoreCommentsPlugin));
  const cacheRef = useRef<readonly string[]>(EMPTY_STRING_IDS);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !enabled) return emptySubscribe(onStoreChange);
      const u1 = commentsSubscribeThreads(editor, onStoreChange);
      const u2 = commentsSubscribeSnapshot(editor, onStoreChange);
      return () => {
        u1();
        u2();
      };
    },
    [editor, enabled]
  );

  const getSnapshot = useCallback((): readonly string[] => {
    if (!editor || !enabled) return EMPTY_STRING_IDS;
    const next = commentsGetThreads(editor)
      .filter((t) => t.resolution === null)
      .map((t) => t.id);
    if (sameReadonlyArray(cacheRef.current, next)) return cacheRef.current;
    cacheRef.current = next;
    return next;
  }, [editor, enabled]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the currently active comment thread IDs. */
export function useActiveCommentIds(): readonly string[] {
  const editor = useOptionalEditor();
  const enabled = Boolean(editor && hasPlugin(editor, CoreCommentsPlugin));
  const cacheRef = useRef<readonly string[]>(EMPTY_STRING_IDS);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !enabled) return emptySubscribe(onStoreChange);
      return commentsSubscribeActive(editor, onStoreChange);
    },
    [editor, enabled]
  );

  const getSnapshot = useCallback((): readonly string[] => {
    if (!editor || !enabled) return EMPTY_STRING_IDS;
    const next = commentsActiveIds(editor);
    if (sameReadonlyArray(cacheRef.current, next)) return cacheRef.current;
    cacheRef.current = next;
    return next;
  }, [editor, enabled]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the current pending comment draft, or `null` if none. */
export function usePendingComment(): PendingComment | null {
  const editor = useOptionalEditor();
  const enabled = Boolean(editor && hasPlugin(editor, CoreCommentsPlugin));

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !enabled) return emptySubscribe(onStoreChange);
      return commentsSubscribeSnapshot(editor, onStoreChange);
    },
    [editor, enabled]
  );

  const getSnapshot = useCallback((): PendingComment | null => {
    if (!editor || !enabled) return null;
    return commentsGetSnapshot(editor).pending;
  }, [editor, enabled]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
