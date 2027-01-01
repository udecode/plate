import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  definePlugin,
  type Editor,
  type ElementNode,
  ends,
  hasPlugin,
  isElementNode,
  keymap,
  type NodeKey,
  type Point,
  provide,
  rangeOf,
  span,
  visitBlocks,
  widthOf,
} from '../../../core';
import { domEvents, type MountedHost, viewFacet } from '../../../core/mounted';
import { recall } from '../../../core/recall';
import { createSignal, type Signal } from '../../../core/signal';
import {
  CommentsPlugin as CoreCommentsPlugin,
  commentsActiveIds,
  commentsAttachment,
  commentsBegin,
  commentsGetSnapshot,
  commentsGetThread,
  commentsGetThreads,
  commentsHoveredIds,
  commentsSetActive,
  commentsSubscribeActive,
  commentsSubscribeAnchors,
  commentsSubscribeAttachments,
  commentsSubscribeHovered,
  commentsSubscribeSnapshot,
  commentsSubscribeThread,
  commentsSubscribeThreads,
  type CommentsPluginOptions,
  type CommentThread,
  type PendingComment,
} from '../../../features/comments';
import { useOptionalEditor } from '../../../react';
import {
  annotationsAt,
  hitTest,
  type Mounted,
} from '../../../react/annotations';
import { runtimeKeyOf } from '../runtime';

const mounts =
  /*#__PURE__*/
  new WeakMap<
    object,
    Readonly<{ changed: Signal<[]>; views: Set<MountedHost> }>
  >();
/** The views of an editor, and who hears when one comes or goes. */
const mountsIn = (editor: Editor) =>
  recall(mounts, runtimeKeyOf(editor), () => ({
    changed: createSignal(),
    views: new Set<MountedHost>(),
  }));
const registerMount = (mounted: MountedHost) => {
  const { changed, views } = mountsIn(mounted.editor);
  views.add(mounted);
  changed.tell();
  return () => {
    views.delete(mounted);
    changed.tell();
  };
};

const COMMENT_CHANNELS = ['comment', 'comment-active'] as const;
/** A hand moves this many pixels while it only means to press. */
const STILL = 6;
type Picked = readonly [Node | null, number, Node | null, number];
/** Where the last press began, on which threads, and any text already picked before it. */
const presses =
  /*#__PURE__*/
  new WeakMap<
    Mounted,
    Readonly<{
      ids: readonly string[];
      sel: Picked | null;
      x: number;
      y: number;
    }>
  >();
const pickedIn = (doc: Document): Picked | null => {
  const sel = doc.getSelection();
  return sel && !sel.isCollapsed
    ? [sel.anchorNode, sel.anchorOffset, sel.focusNode, sel.focusOffset]
    : null;
};
/**
 * A press on commented text makes its threads the active ones, and not before it is over: what an app opens for them can lie
 * over the text and would get the rest of the press, and a press can turn out to pick text. Beside all comments it leaves
 * them at once. Only a finger has to go up first, since it can start a scroll.
 */
const press = ({
  editor,
  event,
  mounted,
}: Readonly<{ editor: Editor; event: PointerEvent; mounted: Mounted }>) => {
  const { button, clientX: x, clientY: y, pointerType, type } = event;
  const target = event.target as Element;
  const { host } = mounted;
  // Another editor in this one has comments of its own.
  if (target.closest('[data-editor="true"]') !== host) return;
  const was = presses.get(mounted);
  const { height, width } = host.getBoundingClientRect();
  // A key or a script presses at no place, and a page without a layout has none.
  const isPlaced = !!(x || y) && !!(height || width);
  const caret = rangeOf(editor.selection)?.focus;
  const hits = isPlaced
    ? hitTest(mounted, x, y, COMMENT_CHANNELS)?.annotations
    : caret && annotationsAt(mounted, caret, COMMENT_CHANNELS);
  const named =
    !isPlaced &&
    target
      .closest('[data-highlight^="comment"][data-highlight-key]')
      ?.getAttribute('data-highlight-key');
  // What was pressed can stand for the highlight, and otherwise the caret is there.
  const ids = named
    ? named.split(' ').map(decodeURIComponent)
    : (hits ?? []).map(({ key }) => key);
  const sel = pickedIn(host.ownerDocument);
  if (type === 'pointerdown') presses.set(mounted, { ids, sel, x, y });
  else if (was && isPlaced && Math.hypot(x - was.x, y - was.y) > STILL) return;
  if (event.defaultPrevented) return;
  if (type === 'click') {
    presses.delete(mounted);
    // Chromium collapses a prior selection only after a plain click finishes.
    const isOld =
      !!sel &&
      !!was?.sel &&
      event.detail <= 1 &&
      !event.shiftKey &&
      sel.every((part, i) => part === was.sel?.[i]);
    const isPick = !!sel && !isOld;
    const own =
      isPlaced && was ? ids.filter((id) => was.ids.includes(id)) : ids;
    if (own.length && !(isPlaced && isPick)) commentsSetActive(editor, own);
  } else if (
    !ids.length &&
    !button &&
    (pointerType === 'touch') === (type === 'pointerup') &&
    commentsActiveIds(editor).length
  ) {
    commentsSetActive(editor, ids);
  }
};

/** React plugin for anchored inline comment threads, press activation, and keyboard shortcut. */
export const CommentsPlugin =
  /*#__PURE__*/
  definePlugin<CommentsPluginOptions>({
    key: CoreCommentsPlugin.key,
    requires: [CoreCommentsPlugin],
    build: () => [
      provide(viewFacet, registerMount),
      domEvents<Mounted>({
        pointerdown: press,
        pointerup: press,
        click: press,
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

const EMPTY_STRING_IDS: readonly string[] =
  /*#__PURE__*/
  Object.freeze([]);
const EMPTY_INDEX: CommentThreadIndex =
  /*#__PURE__*/
  Object.freeze({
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

function pushUnique<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = recall(map, key, () => []);
  if (!list.includes(value)) list.push(value);
}

function topBlockInfo(
  editor: Editor,
  key: NodeKey,
  at: Point,
  node: ElementNode,
  index: number
): TopLevelBlockInfo {
  const width = widthOf(editor.state, node);
  return {
    at: at.pos,
    end: at.pos + Math.max(1, width) - 1,
    id: typeof node.id === 'string' && node.id.length > 0 ? node.id : undefined,
    index,
    key,
  };
}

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
    out.push(topBlockInfo(editor, key, at, node, loc.path[0] ?? out.length));
  }
  return out;
}

function collectMountedAreaRoots(
  editor: Editor,
  scope: unknown
): ReadonlySet<string> | null {
  const roots = new Set<string>();
  for (const m of mountsIn(editor).views) {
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
        currentTop = topBlockInfo(editor, key, at, node, loc.path[0] ?? 0);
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

  for (const thread of commentsGetThreads(editor)) {
    if (thread.resolution !== null) continue;
    const att = commentsAttachment(editor, thread.id);
    if (!att) continue;
    const ranges =
      att.type === 'range'
        ? att.status === 'attached'
          ? att.ranges
          : []
        : att.ranges;
    if (att.type === 'change' && att.groupId) {
      pushUnique(groupThreads, att.groupId, thread.id);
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
            pushUnique(blockThreads, owner.topBlockKey, thread.id);
            if (owner.topBlockId) {
              pushUnique(blockThreads, owner.topBlockId, thread.id);
            }
          }
          anchoredFirst = true;
        }
        pushUnique(threadBlocks, thread.id, owner.topBlockKey);
        continue;
      }

      const blocks = topBlocksFor(
        resolved.area === 'main' ? undefined : resolved.area
      );
      for (const block of blocks) {
        if (block.end < from || block.at > to) continue;
        if (!anchoredFirst) {
          if (att.type === 'range') {
            pushUnique(blockThreads, block.key, thread.id);
            if (block.id) pushUnique(blockThreads, block.id, thread.id);
          }
          anchoredFirst = true;
        }
        pushUnique(threadBlocks, thread.id, block.key);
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
      let found: number | undefined;
      visitBlocks(
        editor,
        span(0, editor.doc.size(pt.root), pt.root),
        ({ at, end }, index) => {
          if (pt.pos >= at && pt.pos <= end) found = index;
          return pt.pos > end;
        }
      );
      return found;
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
      const u6 = mountsIn(editor).changed.subscribe(onStoreChange);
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

const readOpenThreadIds = (editor: Editor): readonly string[] =>
  commentsGetThreads(editor)
    .filter((t) => t.resolution === null)
    .map((t) => t.id);

const subscribeOpenThreadIds = (editor: Editor, listener: () => void) => {
  const u1 = commentsSubscribeThreads(editor, listener);
  const u2 = commentsSubscribeSnapshot(editor, listener);
  return () => {
    u1();
    u2();
  };
};

/** Subscribes to IDs of all unresolved (open) comment threads in the editor. */
export const useOpenCommentThreadIds = (): readonly string[] =>
  useCommentIds(readOpenThreadIds, subscribeOpenThreadIds);

function useCommentIds(
  read: (editor: Editor) => readonly string[],
  hear: (editor: Editor, listener: () => void) => () => void
): readonly string[] {
  const editor = useOptionalEditor();
  const enabled = Boolean(editor && hasPlugin(editor, CoreCommentsPlugin));
  const cacheRef = useRef<readonly string[]>(EMPTY_STRING_IDS);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !enabled) return emptySubscribe(onStoreChange);
      return hear(editor, onStoreChange);
    },
    [editor, enabled, hear]
  );

  const getSnapshot = useCallback((): readonly string[] => {
    if (!editor || !enabled) return EMPTY_STRING_IDS;
    const next = read(editor);
    if (sameReadonlyArray(cacheRef.current, next)) return cacheRef.current;
    cacheRef.current = next;
    return next;
  }, [editor, enabled, read]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
/** Subscribes to the currently active comment thread IDs. */
export const useActiveCommentIds = (): readonly string[] =>
  useCommentIds(commentsActiveIds, commentsSubscribeActive);
/** Subscribes to the comment thread IDs under the pointer, in the text or on a card. */
export const useHoveredCommentIds = (): readonly string[] =>
  useCommentIds(commentsHoveredIds, commentsSubscribeHovered);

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
