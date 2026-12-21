import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  type Descendant,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type NodeKey,
  type Point,
  type Range,
  RangeApi,
  SelectionApi,
  subscribeEditorViewState,
} from '../../../core';
import {
  BaseCommentsPlugin,
  type CommentThread,
  isValidCommentThread,
  type PendingComment,
} from '../../../features/comments';
import {
  buildCommentRootStream,
  resolveCommentAnchor,
} from '../../../interchange/comment-anchor.internal';
import {
  type Editor,
  useEditorRootAreas,
  useOptionalEditor,
} from '../../react';
import { wrapReactHandle } from '../../react/plugin';
import { runtimeDecoratorOps } from '../../react/runtime-decorators.internal';

type AnnotationPointerEvent = {
  readonly button: number;
  readonly buttons: number;
  readonly currentTarget: Element;
  readonly nativeEvent?: Event;
  readonly target: EventTarget | null;
};

type AnnotationPointerContext = Readonly<{
  editor: Editor;
  event: AnnotationPointerEvent;
}>;

const TAP_ORDER_SYMBOL = Symbol.for('platejs.vnext.tapOrder');

interface TapOrderSharedState {
  readonly latePresses: WeakSet<Event>;
  readonly strayClicks: WeakSet<Event>;
  readonly unreleasedPresses: WeakMap<Event, { dragOrMenu: Event | null }>;
}

const getTapOrderState = (): TapOrderSharedState | undefined =>
  (globalThis as Record<symbol, TapOrderSharedState | undefined>)[
    TAP_ORDER_SYMBOL
  ];

const isHeldPress = (press: Event, buttons: number): boolean => {
  const shared = getTapOrderState();
  if (!shared) return (buttons & 1) !== 0;
  const state = shared.unreleasedPresses.get(press);
  return !!state && (!state.dragOrMenu || state.dragOrMenu.defaultPrevented);
};

const isLatePress = (event: Event): boolean =>
  Boolean(getTapOrderState()?.latePresses.has(event));

const isStrayClick = (event: Event): boolean =>
  Boolean(getTapOrderState()?.strayClicks.has(event));

const isInsideNestedEditableHost = (event: {
  readonly currentTarget?: Element | null;
  readonly target: EventTarget | null;
}): boolean => {
  const { currentTarget, target } = event;
  if (!currentTarget) return false;
  const el =
    target instanceof globalThis.Element
      ? target
      : target instanceof globalThis.Node
        ? target.parentElement
        : null;
  if (!el || !currentTarget.contains(el)) return false;
  let cur: Element | null = el;
  while (cur && cur !== currentTarget) {
    if (
      cur.hasAttribute('data-editor-content-root-key') ||
      cur.hasAttribute('data-editor-root') ||
      cur.getAttribute('data-editor') === 'true' ||
      cur.matches('button,input,textarea,select')
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
};

function createCommentPointerHandlers({
  clear,
  keyAt,
  select,
}: Readonly<{
  clear: (editor: Editor) => void;
  keyAt: (event: AnnotationPointerEvent) => string | null;
  select: (context: AnnotationPointerContext) => void;
}>) {
  const dragStarts = new WeakMap<
    Element,
    { key: string | null; press: Event }
  >();
  const heldDragStart = (event: AnnotationPointerEvent) => {
    const start = dragStarts.get(event.currentTarget);
    return start && isHeldPress(start.press, event.buttons) ? start : null;
  };
  const leave = ({ editor, event }: AnnotationPointerContext) => {
    if (isInsideNestedEditableHost(event)) return;
    if (!heldDragStart(event)) return;
    dragStarts.delete(event.currentTarget);
    clear(editor);
  };

  return {
    click: (context: AnnotationPointerContext) => {
      if (isInsideNestedEditableHost(context.event)) return;
      const native =
        context.event.nativeEvent ?? (context.event as unknown as Event);
      if (isStrayClick(native)) return;
      dragStarts.delete(context.event.currentTarget);
      select(context);
    },
    mouseDownCapture: (context: AnnotationPointerContext) => {
      const { event } = context;
      if (isInsideNestedEditableHost(event)) return;
      if (
        event.button !== 0 ||
        !(event.target instanceof globalThis.Node) ||
        !event.currentTarget.contains(event.target)
      ) {
        return;
      }
      const native = event.nativeEvent ?? (event as unknown as Event);
      if (isLatePress(native)) {
        if (
          event.target instanceof Element &&
          !event.target.textContent &&
          !keyAt(event)
        ) {
          return;
        }
        select(context);
      }
      dragStarts.set(event.currentTarget, {
        key: keyAt(event),
        press: native,
      });
    },
    mouseLeave: leave,
    mouseMove: (context: AnnotationPointerContext) => {
      if (isInsideNestedEditableHost(context.event)) return;
      const start = heldDragStart(context.event);
      if (start && keyAt(context.event) !== start.key) {
        leave(context);
      }
    },
  };
}

const commentElementAt = (event: {
  readonly currentTarget?: Element | null;
  readonly target: EventTarget | null;
}): Element | null => {
  const { target } = event;
  const el =
    target instanceof globalThis.Element
      ? target
      : target instanceof globalThis.Node
        ? target.parentElement
        : null;
  const commentElement =
    el?.closest('[data-comment-id]') ??
    (el && el.tagName === 'A' ? el.querySelector('[data-comment-id]') : null) ??
    null;
  if (!commentElement) return null;
  return !event.currentTarget || event.currentTarget.contains(commentElement)
    ? commentElement
    : null;
};

const collectCommentIdsFromElement = (
  commentElement: Element,
  boundary?: Element | null
): readonly string[] => {
  const ids: string[] = [];
  let cur: Element | null = commentElement;
  while (cur) {
    if (boundary && !boundary.contains(cur)) break;
    const id = cur.getAttribute('data-comment-id');
    if (id && !ids.includes(id)) ids.push(id);
    cur = cur.parentElement?.closest('[data-comment-id]') ?? null;
  }
  return ids;
};

const commentIdsAt = (
  editor: Editor,
  event: {
    readonly currentTarget?: Element | null;
    readonly nativeEvent?: Event;
    readonly target: EventTarget | null;
  }
): readonly string[] => {
  const commentElement = commentElementAt(event);
  if (!commentElement) return [];
  const rawEvent = event.nativeEvent ?? event;
  const range = (editor.api?.dom?.resolveEventRange?.(rawEvent) ??
    editor.api?.dom?.resolveEventRange?.(event)) as Range | null | undefined;
  const activeIds = range
    ? editor.plugin(BaseCommentsPlugin).api.idsAt(RangeApi.start(range))
    : [];
  if (activeIds.length > 0) return activeIds;
  return collectCommentIdsFromElement(commentElement, event.currentTarget);
};

type AreaOwner = Readonly<{
  path: readonly number[];
  root?: string | undefined;
}>;

type AreaPlaces = Readonly<{
  owners: ReadonlyMap<string, readonly AreaOwner[]>;
  root: string | undefined;
  standaloneRoots: ReadonlySet<string>;
}>;

const normalizeAreaRoot = (root: string | undefined): string | undefined =>
  root === undefined || root === '' || root === 'main' ? undefined : root;

const rangeRootOf = (range: Range, point?: Point): string | undefined =>
  normalizeAreaRoot(point?.root ?? SelectionApi.root(range));

const collectOwnersInNodes = (
  nodes: readonly Descendant[],
  ownerRoot: string | undefined,
  prefix: readonly number[],
  ownersByRoot: Map<string, AreaOwner[]>
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path = [...prefix, i];
    const rec = node as Record<string, unknown>;
    const addOwner = (childRoot: unknown) => {
      if (typeof childRoot !== 'string' || !childRoot || childRoot === 'main') {
        return;
      }
      let list = ownersByRoot.get(childRoot);
      if (!list) {
        list = [];
        ownersByRoot.set(childRoot, list);
      }
      if (
        !list.some(
          (o) =>
            o.root === ownerRoot &&
            o.path.length === path.length &&
            o.path.every((seg, idx) => seg === path[idx])
        )
      ) {
        list.push({ path, root: ownerRoot });
      }
    };
    addOwner(rec.childRoot);
    addOwner(rec.contentRoot);
    for (const field of ['childRoots', 'contentRoots'] as const) {
      const map = rec[field];
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        for (const val of Object.values(map as Record<string, unknown>)) {
          addOwner(val);
        }
      }
    }
    if (node.children.length > 0) {
      collectOwnersInNodes(node.children, ownerRoot, path, ownersByRoot);
    }
  }
};

const buildAreaPlaces = (
  editor: Editor,
  standaloneRootList: readonly string[]
): AreaPlaces => {
  const areaRoot = normalizeAreaRoot(editor.read.view.root());
  const ownersByRoot = new Map<string, AreaOwner[]>();
  const rawRoots = editor.read.roots();
  for (const entry of rawRoots) {
    if (!entry?.root) continue;
    if (Array.isArray(entry.owners) && entry.owners.length > 0) {
      ownersByRoot.set(
        entry.root,
        entry.owners.map(
          (o: {
            readonly path?: readonly number[];
            readonly root?: string;
          }) => ({
            path: o.path ?? [],
            root: normalizeAreaRoot(o.root),
          })
        )
      );
    }
  }
  if (rawRoots.length > 0) {
    const needsScan = rawRoots.some(
      (entry) =>
        entry?.root && (ownersByRoot.get(entry.root)?.length ?? 0) === 0
    );
    if (needsScan) {
      const docVal = editor.read.value();
      collectOwnersInNodes(docVal.children, undefined, [], ownersByRoot);
      if (docVal.roots) {
        for (const [rKey, rNodes] of Object.entries(docVal.roots)) {
          if (Array.isArray(rNodes)) {
            collectOwnersInNodes(
              rNodes,
              normalizeAreaRoot(rKey),
              [],
              ownersByRoot
            );
          }
        }
      }
    }
  }
  const standaloneRoots = new Set<string>();
  for (const rootName of standaloneRootList) {
    const norm = normalizeAreaRoot(rootName);
    if (norm) standaloneRoots.add(norm);
  }
  return {
    owners: ownersByRoot,
    root: areaRoot,
    standaloneRoots,
  };
};

const areaIndicesOf = (
  { owners, root: areaRoot, standaloneRoots }: AreaPlaces,
  point: Point
): readonly number[] => {
  const pointRoot = normalizeAreaRoot(point.root);
  if (pointRoot === areaRoot) return [point.path[0] ?? 0];
  if (pointRoot === undefined || standaloneRoots.has(pointRoot)) return [];

  const indices = new Set<number>();
  const visited = new Set<string>([pointRoot]);
  const stack: string[] = [pointRoot];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    for (const owner of owners.get(current) ?? []) {
      const ownerRoot = normalizeAreaRoot(owner.root);
      if (ownerRoot === areaRoot) {
        const blockIndex = owner.path[0];
        if (blockIndex !== undefined) indices.add(blockIndex);
      } else if (
        ownerRoot !== undefined &&
        !standaloneRoots.has(ownerRoot) &&
        !visited.has(ownerRoot)
      ) {
        visited.add(ownerRoot);
        stack.push(ownerRoot);
      }
    }
  }

  return [...indices].sort((left, right) => left - right);
};

const sameAreaPlaces = (a: AreaPlaces, b: AreaPlaces): boolean => {
  if (a === b) return true;
  if (
    a.root !== b.root ||
    a.standaloneRoots.size !== b.standaloneRoots.size ||
    a.owners.size !== b.owners.size
  ) {
    return false;
  }
  for (const r of a.standaloneRoots) {
    if (!b.standaloneRoots.has(r)) return false;
  }
  for (const [k, aOwners] of a.owners) {
    const bOwners = b.owners.get(k);
    if (!bOwners || aOwners.length !== bOwners.length) return false;
    for (let i = 0; i < aOwners.length; i += 1) {
      const ao = aOwners[i];
      const bo = bOwners[i];
      if (
        ao.root !== bo.root ||
        ao.path.length !== bo.path.length ||
        !ao.path.every((seg, idx) => seg === bo.path[idx])
      ) {
        return false;
      }
    }
  }
  return true;
};

const clearActiveForViewRoot = (editor: Editor): void => {
  const { api } = editor.plugin(BaseCommentsPlugin);
  const viewRoot = normalizeAreaRoot(editor.read.view.root());
  if (viewRoot === undefined) {
    api.setActive([]);
    return;
  }
  const currentActive = api.activeIds();
  if (currentActive.length === 0) return;
  const remaining = currentActive.filter((id) => {
    const att = api.attachment(id);
    if (!att) return true;
    if (att.type === 'range') {
      if (att.status === 'attached') {
        const attRoot = rangeRootOf(att.range);
        return attRoot !== viewRoot;
      }
      const anchor = editor.read.record('commentAnchors', id) as
        | { readonly root?: string }
        | undefined;
      return normalizeAreaRoot(anchor?.root) !== viewRoot;
    }
    const belongsToViewRoot =
      att.ranges.some((r) => rangeRootOf(r) === viewRoot) ||
      att.locations.some((loc) => rangeRootOf(loc.range) === viewRoot);
    return !belongsToViewRoot;
  });
  api.setActive(remaining);
};

export { BaseCommentsPlugin };
/** React plugin for anchored inline comment threads and active selection state. */
export const CommentsPlugin = wrapReactHandle(BaseCommentsPlugin).extend({
  slots: { runtimeDecorators: runtimeDecoratorOps },
  on: createCommentPointerHandlers({
    clear: (editor) => {
      clearActiveForViewRoot(editor);
    },
    keyAt: (event) =>
      commentElementAt(event)?.getAttribute('data-comment-id') ?? null,
    select: ({ editor, event }) => {
      const ids = commentIdsAt(editor, event);
      if (ids.length === 0) {
        clearActiveForViewRoot(editor);
        return;
      }
      editor.plugin(BaseCommentsPlugin).api.setActive(ids);
    },
  }),
  shortcuts: {
    comment: {
      handler: ({ editor }: { readonly editor: Editor }) =>
        editor.plugin(BaseCommentsPlugin).api.begin(),
      keys: 'mod+shift+m',
      readOnly: true,
    },
  },
});

/** Indexed mapping between document block keys, comment groups, and thread IDs. */
export type CommentThreadIndex = Readonly<{
  areaBlockIndexOf: (point: Point) => number | undefined;
  blockThreads: ReadonlyMap<NodeKey | string, readonly string[]>;
  groupThreads: ReadonlyMap<string, readonly string[]>;
  threadBlocks: ReadonlyMap<string, readonly NodeKey[]>;
}>;

const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const emptySubscribe = (_listener: () => void) => () => {};
const areaBlockIndexOf = (point: Point): number | undefined => point.path[0];

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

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

function sameCommentThreadIndex(
  a: CommentThreadIndex,
  b: CommentThreadIndex
): boolean {
  if (a === b) return true;
  return (
    sameArrayMap(a.blockThreads, b.blockThreads) &&
    sameArrayMap(a.groupThreads, b.groupThreads) &&
    sameArrayMap(a.threadBlocks, b.threadBlocks)
  );
}

function collectAuthoredIdsFromValue(value: unknown, out: Set<string>): void {
  if (!value) return;
  const list = Array.isArray(value) ? value : [value];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    for (const field of ['groupId', 'id', 'change'] as const) {
      const val = rec[field];
      if (typeof val === 'string' && val.length > 0) {
        out.add(val);
      }
    }
  }
}

function collectAuthoredIdsFromSubtree(
  node: Descendant,
  out: Set<string>
): void {
  if ('authored' in node) {
    collectAuthoredIdsFromValue(
      (node as { readonly authored?: unknown }).authored,
      out
    );
  }
  if (isElementNode(node)) {
    for (const child of node.children) {
      collectAuthoredIdsFromSubtree(child, out);
    }
  }
}

function hasNonEmptyText(node: Descendant): boolean {
  if (isTextNode(node)) return node.text.length > 0;
  if (isElementNode(node)) {
    for (const child of node.children) {
      if (hasNonEmptyText(child)) return true;
    }
  }
  return false;
}

function collectCommentIdsFromSubtree(
  node: Descendant,
  out: Set<string>
): void {
  if (isTextNode(node)) {
    if (node.text.length === 0) return;
    for (const key of Object.keys(node)) {
      if (key.startsWith('comment_') && node[key]) {
        out.add(key.slice('comment_'.length));
      }
    }
    return;
  }
  if (isElementNode(node)) {
    for (const child of node.children) {
      collectCommentIdsFromSubtree(child, out);
    }
  }
}

interface OptionalAuthoredChangesDelta {
  readonly blocks: readonly unknown[];
  readonly changed: readonly unknown[];
  readonly groups: readonly unknown[];
  readonly removed: readonly unknown[];
}

interface OptionalAuthoredApi {
  readonly changes?: (query?: { readonly group?: string }) => {
    readonly items?: ReadonlyArray<{
      readonly path?: readonly number[];
      readonly ranges?: readonly Range[];
    }>;
  };
  readonly groupOf?: (changeId: string) => { readonly id: string } | null;
  readonly subscribeChanges?: (
    listener: (delta?: OptionalAuthoredChangesDelta) => void
  ) => () => void;
}

function getOptionalAuthoredApi(editor: Editor): OptionalAuthoredApi | null {
  try {
    const plugin = editor.plugin({ key: 'authored' }) as {
      readonly api?: OptionalAuthoredApi;
      readonly installed?: boolean;
    };
    return plugin?.installed && plugin.api ? plugin.api : null;
  } catch {
    return null;
  }
}

const EMPTY_COMMENT_THREAD_INDEX: CommentThreadIndex = Object.freeze({
  areaBlockIndexOf,
  blockThreads: new Map(),
  groupThreads: new Map(),
  threadBlocks: new Map(),
});

const EMPTY_AREA_PLACES: AreaPlaces = Object.freeze({
  owners: new Map<string, readonly AreaOwner[]>(),
  root: undefined,
  standaloneRoots: new Set<string>(),
});

const EMPTY_MULTI_BLOCK_KEYS: ReadonlySet<NodeKey> = new Set<NodeKey>();

type CommentThreadIndexEntry = Readonly<{
  readonly index: CommentThreadIndex;
  readonly multiBlockKeys: ReadonlySet<NodeKey>;
  readonly places: AreaPlaces;
}>;

/** Subscribes to the indexed map of comment threads and anchored blocks. */
export function useCommentThreadIndex(): CommentThreadIndex {
  const editor = useOptionalEditor();
  const { standaloneRoots } = useEditorRootAreas(editor);
  const cacheRef = useRef<{
    compute: () => CommentThreadIndexEntry;
    entry: CommentThreadIndexEntry;
    version: number;
  } | null>(null);
  const versionRef = useRef(0);

  const compute = useCallback((): CommentThreadIndexEntry => {
    if (!editor) {
      return {
        index: EMPTY_COMMENT_THREAD_INDEX,
        multiBlockKeys: EMPTY_MULTI_BLOCK_KEYS,
        places: EMPTY_AREA_PLACES,
      };
    }

    const places = buildAreaPlaces(editor, standaloneRoots);
    const boundAreaBlockIndexOf = (point: Point): number | undefined =>
      areaIndicesOf(places, point)[0];
    const children = editor.read.children();
    const blockThreadsSet = new Map<NodeKey | string, Set<string>>();
    const anchoredInBlockThreads = new Set<string>();
    const threadBlocks = new Map<string, NodeKey[]>();
    const groupThreads = new Map<string, string[]>();
    const multiBlockKeys = new Set<NodeKey>();

    const attachThreadToBlock = (blockIndex: number, threadId: string) => {
      const block = children[blockIndex];
      if (!block) return;
      const rawKey = editor.read.key([blockIndex]);
      const blockKey = (
        rawKey !== null ? String(rawKey) : `block-${blockIndex}`
      ) as NodeKey;
      if (!anchoredInBlockThreads.has(threadId)) {
        anchoredInBlockThreads.add(threadId);
        let set = blockThreadsSet.get(blockKey);
        if (!set) {
          set = new Set();
          blockThreadsSet.set(blockKey, set);
        }
        set.add(threadId);
        if (isElementNode(block) && typeof block.id === 'string' && block.id) {
          let idSet = blockThreadsSet.get(block.id);
          if (!idSet) {
            idSet = new Set();
            blockThreadsSet.set(block.id, idSet);
          }
          idSet.add(threadId);
        }
      }
      if (rawKey !== null) {
        let blocksForThread = threadBlocks.get(threadId);
        if (!blocksForThread) {
          blocksForThread = [];
          threadBlocks.set(threadId, blocksForThread);
        }
        if (!blocksForThread.includes(blockKey)) {
          blocksForThread.push(blockKey);
        }
      }
    };

    const attachThreadToRange = (range: Range, threadId: string) => {
      const [start, end] = RangeApi.edges(range);
      const startRoot = rangeRootOf(range, start);
      const endRoot = rangeRootOf(range, end);
      if (startRoot === places.root && endRoot === places.root) {
        let lo = start.path[0] ?? 0;
        let hi = end.path[0] ?? lo;
        if (lo > hi) {
          const tmp = lo;
          lo = hi;
          hi = tmp;
        }
        if (lo !== hi) {
          for (let b = lo; b <= hi; b += 1) {
            const rawKey = editor.read.key([b]);
            if (rawKey !== null) multiBlockKeys.add(String(rawKey));
          }
        }
        if (lo < hi) {
          const startEnd = editor.read.points.end([lo]);
          if (
            startEnd &&
            startEnd.offset === start.offset &&
            startEnd.path.length === start.path.length &&
            startEnd.path.every(
              (seg: number, idx: number) => seg === start.path[idx]
            )
          ) {
            lo += 1;
          }
          while (lo < hi && children[lo] && !hasNonEmptyText(children[lo])) {
            lo += 1;
          }
        }
        if (hi > lo) {
          const endStart = editor.read.points.start([hi]);
          if (
            endStart &&
            end.offset === 0 &&
            endStart.path.length === end.path.length &&
            endStart.path.every(
              (seg: number, idx: number) => seg === end.path[idx]
            )
          ) {
            hi -= 1;
          }
          while (hi > lo && children[hi] && !hasNonEmptyText(children[hi])) {
            hi -= 1;
          }
        }
        for (let b = lo; b <= hi; b += 1) {
          attachThreadToBlock(b, threadId);
        }
        return;
      }
      for (const blockIndex of areaIndicesOf(places, {
        ...start,
        root: startRoot,
      })) {
        attachThreadToBlock(blockIndex, threadId);
      }
    };

    const addGroupThread = (groupId: string, threadId: string) => {
      let list = groupThreads.get(groupId);
      if (!list) {
        list = [];
        groupThreads.set(groupId, list);
      }
      if (!list.includes(threadId)) {
        list.push(threadId);
      }
    };

    let threads: readonly CommentThread[] = [];
    let commentsApi:
      | ReturnType<typeof editor.use<typeof BaseCommentsPlugin>>['api']
      | null = null;
    try {
      commentsApi = editor.use(BaseCommentsPlugin).api;
      threads = commentsApi.getThreads();
    } catch {
      const col = editor.read.records().comments ?? {};
      threads = Object.values(col) as CommentThread[];
    }

    const resolvedIds = new Set<string>();
    const changeThreadIds = new Set<string>();
    for (const thread of threads) {
      if (!isValidCommentThread(thread)) continue;
      if (thread.resolution !== null || thread.resolved) {
        resolvedIds.add(thread.id);
      }
      if (thread.target.type === 'change') {
        changeThreadIds.add(thread.id);
      }
    }

    const authoredBlocksById = new Map<string, number[]>();
    for (let i = 0; i < children.length; i += 1) {
      const block = children[i];
      const ids = new Set<string>();
      collectCommentIdsFromSubtree(block, ids);
      for (const threadId of ids) {
        if (!resolvedIds.has(threadId) && !changeThreadIds.has(threadId)) {
          attachThreadToBlock(i, threadId);
        }
      }
      const authoredIds = new Set<string>();
      collectAuthoredIdsFromSubtree(block, authoredIds);
      for (const aid of authoredIds) {
        let blockList = authoredBlocksById.get(aid);
        if (!blockList) {
          blockList = [];
          authoredBlocksById.set(aid, blockList);
        }
        blockList.push(i);
      }
    }

    const authoredApi = getOptionalAuthoredApi(editor);
    const anchors = commentsApi?.anchors();
    const streams = new Map<
      string,
      ReturnType<typeof buildCommentRootStream>
    >();

    for (const thread of threads) {
      if (!isValidCommentThread(thread)) continue;
      if (thread.resolution !== null || thread.resolved) continue;

      if (thread.target.type === 'change') {
        const candidateIds = new Set<string>([thread.target.id]);
        for (const member of thread.target.members ?? []) {
          candidateIds.add(member.id);
        }

        let hasLiveGroup = false;
        const att = commentsApi?.attachment(thread.id);
        if (att && att.type === 'change') {
          if (att.status === 'accepted' || att.status === 'rejected') continue;
          if (att.status === 'pending') {
            hasLiveGroup = true;
          }
          if (att.groupId) {
            hasLiveGroup = true;
            candidateIds.add(att.groupId);
            addGroupThread(att.groupId, thread.id);
          }
          for (const loc of att.locations) {
            candidateIds.add(loc.changeId);
          }
        }

        if (authoredApi) {
          for (const id of [...candidateIds]) {
            const resolvedGroupId = authoredApi.groupOf?.(id)?.id;
            if (resolvedGroupId) {
              hasLiveGroup = true;
              candidateIds.add(resolvedGroupId);
              addGroupThread(resolvedGroupId, thread.id);
            }
          }
        }

        if (hasLiveGroup) {
          continue;
        }

        // Fall back to blockThreads only when no live suggestion group owns this thread.
        if (att && att.type === 'change') {
          for (const range of att.ranges) {
            attachThreadToRange(range, thread.id);
          }
          for (const loc of att.locations) {
            attachThreadToRange(loc.range, thread.id);
          }
        }
        if (authoredApi) {
          for (const id of candidateIds) {
            const items = authoredApi.changes?.({ group: id })?.items ?? [];
            for (const item of items) {
              if (item.ranges && item.ranges.length > 0) {
                for (const range of item.ranges) {
                  attachThreadToRange(range, thread.id);
                }
              } else if (item.path && item.path.length > 0) {
                attachThreadToBlock(item.path[0], thread.id);
              }
            }
          }
        }
        for (const id of candidateIds) {
          const blocks = authoredBlocksById.get(id);
          if (!blocks) continue;
          for (const b of blocks) {
            attachThreadToBlock(b, thread.id);
          }
        }
        continue;
      }

      const anchor = anchors?.[thread.id];
      if (anchor) {
        if (
          anchor.start.elementId === anchor.end.elementId &&
          anchor.start.offset === anchor.end.offset
        ) {
          continue;
        }
        const root = anchor.root ?? 'main';
        let stream = streams.get(root);
        if (!stream) {
          stream = buildCommentRootStream(
            editor.read.children(root),
            editor.read.schema
          );
          streams.set(root, stream);
        }
        const match = resolveCommentAnchor(stream, anchor, {
          root: anchor.root,
          allowTier3: false,
        });
        if (match) {
          attachThreadToRange(match.range, thread.id);
          continue;
        }
      }
      if (commentsApi) {
        const att = commentsApi.attachment(thread.id);
        if (att && att.status === 'attached' && att.type === 'range') {
          attachThreadToRange(att.range, thread.id);
        }
      }
    }

    const blockThreads = new Map<NodeKey | string, readonly string[]>();
    for (const [k, set] of blockThreadsSet) {
      blockThreads.set(k, Object.freeze([...set]));
    }
    const frozenThreadBlocks = new Map<string, readonly NodeKey[]>();
    for (const [k, v] of threadBlocks) {
      frozenThreadBlocks.set(k, Object.freeze(v));
    }
    const frozenGroupThreads = new Map<string, readonly string[]>();
    for (const [k, v] of groupThreads) {
      frozenGroupThreads.set(k, Object.freeze(v));
    }

    return {
      index: Object.freeze({
        areaBlockIndexOf: boundAreaBlockIndexOf,
        blockThreads,
        groupThreads: frozenGroupThreads,
        threadBlocks: frozenThreadBlocks,
      }),
      multiBlockKeys,
      places,
    };
  }, [editor, standaloneRoots]);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      const refresh = () => {
        versionRef.current += 1;
        onChange();
      };
      let unsubAttachments: (() => void) | null = null;
      let unsubThreads: (() => void) | null = null;
      let unsubSnap: (() => void) | null = null;
      let unsubAnchors: (() => void) | null = null;
      let unsubAuthored: (() => void) | null = null;
      try {
        const { api } = editor.use(BaseCommentsPlugin);
        unsubAttachments = api.subscribeAttachments(refresh);
        unsubThreads = api.subscribeThreads(refresh);
        unsubSnap = api.subscribeSnapshot(refresh);
        unsubAnchors = api.subscribeAnchors(refresh);
      } catch {
        // Comments hooks degrade gracefully when BaseCommentsPlugin is not installed.
      }
      const unsubViewState = subscribeEditorViewState(editor, refresh);
      try {
        const authoredApi = getOptionalAuthoredApi(editor);
        unsubAuthored =
          authoredApi?.subscribeChanges?.((delta) => {
            if (
              delta &&
              delta.blocks.length === 0 &&
              delta.changed.length === 0 &&
              delta.groups.length === 0 &&
              delta.removed.length === 0
            ) {
              return;
            }
            refresh();
          }) ?? null;
      } catch {
        // Authored plugin subscription is optional.
      }
      const unsubCommits = editor.subscribeCommit((commit) => {
        if (
          !commit ||
          commit.changed.hasAny('structure', 'properties', 'replace')
        ) {
          refresh();
          return;
        }
        const watched = cacheRef.current?.entry.multiBlockKeys;
        if (!watched || watched.size === 0 || !commit.changed.hasAny('text')) {
          return;
        }
        const viewRoot = normalizeAreaRoot(editor.read.view.root());
        for (const step of commit.steps) {
          if (
            'path' in step &&
            Array.isArray(step.path) &&
            step.path.length > 0 &&
            normalizeAreaRoot(step.root) === viewRoot
          ) {
            const rawKey = editor.read.key([step.path[0]]);
            if (rawKey !== null && watched.has(String(rawKey))) {
              refresh();
              return;
            }
          }
        }
        for (const key of commit.changed.nodeKeys()) {
          if (watched.has(String(key))) {
            refresh();
            return;
          }
        }
      });

      // Revalidate once on subscription attach so writes occurring between
      // initial render and effect attachment are observed.
      versionRef.current += 1;

      return () => {
        unsubCommits();
        unsubAuthored?.();
        unsubViewState();
        unsubAnchors?.();
        unsubSnap?.();
        unsubThreads?.();
        unsubAttachments?.();
      };
    },
    [editor]
  );

  const getSnapshot = (): CommentThreadIndex => {
    const cached = cacheRef.current;
    if (
      cached &&
      cached.compute === compute &&
      cached.version === versionRef.current
    ) {
      return cached.entry.index;
    }

    const next = compute();
    const entry: CommentThreadIndexEntry = cached
      ? sameAreaPlaces(cached.entry.places, next.places) &&
        sameCommentThreadIndex(cached.entry.index, next.index)
        ? cached.entry.multiBlockKeys.size === next.multiBlockKeys.size &&
          [...cached.entry.multiBlockKeys].every((k) =>
            next.multiBlockKeys.has(k)
          )
          ? cached.entry
          : {
              ...cached.entry,
              multiBlockKeys: next.multiBlockKeys,
            }
        : {
            index: Object.freeze({
              areaBlockIndexOf: next.index.areaBlockIndexOf,
              blockThreads: sameArrayMap(
                cached.entry.index.blockThreads,
                next.index.blockThreads
              )
                ? cached.entry.index.blockThreads
                : next.index.blockThreads,
              groupThreads: sameArrayMap(
                cached.entry.index.groupThreads,
                next.index.groupThreads
              )
                ? cached.entry.index.groupThreads
                : next.index.groupThreads,
              threadBlocks: sameArrayMap(
                cached.entry.index.threadBlocks,
                next.index.threadBlocks
              )
                ? cached.entry.index.threadBlocks
                : next.index.threadBlocks,
            }),
            multiBlockKeys: next.multiBlockKeys,
            places: next.places,
          }
      : next;

    cacheRef.current = { compute, entry, version: versionRef.current };
    return entry.index;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to a single comment thread by ID. */
export function useCommentThread(
  id: string | null | undefined
): CommentThread | undefined {
  const editor = useOptionalEditor();
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      let unsubThreads: (() => void) | null = null;
      let unsubSnap: (() => void) | null = null;
      try {
        const { api } = editor.use(BaseCommentsPlugin);
        unsubThreads = api.subscribeThreads(onChange);
        unsubSnap = api.subscribeSnapshot(onChange);
      } catch {
        // BaseCommentsPlugin is optional for read-only comment hooks.
      }
      const unsubEd =
        unsubThreads !== null
          ? null
          : editor.subscribeCommit((commit) => {
              if (!commit || commit.changed.hasAny('records', 'replace')) {
                onChange();
              }
            });
      return () => {
        unsubThreads?.();
        unsubSnap?.();
        unsubEd?.();
      };
    },
    [editor]
  );
  const getSnapshot = useCallback(() => {
    if (!editor || !id || !isSafeObjectKey(id)) return undefined;
    try {
      const val = editor.use(BaseCommentsPlugin).api.getThread(id);
      return isValidCommentThread(val) ? val : undefined;
    } catch {
      const col = editor.read.records().comments;
      if (!col || !Object.hasOwn(col, id)) return undefined;
      const val = col[id];
      return isValidCommentThread(val) ? val : undefined;
    }
  }, [editor, id]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the list of currently open comment thread IDs. */
export function useOpenCommentThreadIds(): readonly string[] {
  const editor = useOptionalEditor();
  const cacheRef = useRef<{
    editor: Editor | null;
    ids: readonly string[];
    version: number;
  }>({ editor: null, ids: EMPTY_STRING_IDS, version: -1 });
  const versionRef = useRef(0);
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      const refresh = () => {
        versionRef.current += 1;
        onChange();
      };
      let unsubThreads: (() => void) | null = null;
      let unsubSnap: (() => void) | null = null;
      try {
        const { api } = editor.use(BaseCommentsPlugin);
        unsubThreads = api.subscribeThreads(refresh);
        unsubSnap = api.subscribeSnapshot(refresh);
      } catch {
        // BaseCommentsPlugin is optional for read-only comment hooks.
      }
      const unsubEd =
        unsubThreads !== null
          ? null
          : editor.subscribeCommit((commit) => {
              if (!commit || commit.changed.hasAny('records', 'replace')) {
                refresh();
              }
            });
      versionRef.current += 1;
      return () => {
        unsubThreads?.();
        unsubSnap?.();
        unsubEd?.();
      };
    },
    [editor]
  );
  const getSnapshot = useCallback(() => {
    if (!editor) return EMPTY_STRING_IDS;
    const cached = cacheRef.current;
    if (cached.editor === editor && cached.version === versionRef.current) {
      return cached.ids;
    }
    let threads: readonly CommentThread[] = [];
    try {
      threads = editor.use(BaseCommentsPlugin).api.getThreads();
    } catch {
      const col = editor.read.records().comments ?? {};
      threads = Object.values(col) as CommentThread[];
    }
    const next = threads
      .filter(
        (t): t is CommentThread =>
          isValidCommentThread(t) && t.resolution === null && !t.resolved
      )
      .map((t) => t.id);
    const ids = sameStringArray(cached.ids, next)
      ? cached.ids
      : Object.freeze(next);
    cacheRef.current = { editor, ids, version: versionRef.current };
    return ids;
  }, [editor]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the currently focused or hovered comment thread IDs. */
export function useActiveCommentIds(): readonly string[] {
  const editor = useOptionalEditor();
  const cacheRef = useRef<readonly string[]>(EMPTY_STRING_IDS);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      try {
        return editor.use(BaseCommentsPlugin).api.subscribeActive(onChange);
      } catch {
        return emptySubscribe(onChange);
      }
    },
    [editor]
  );

  const getSnapshot = useCallback(() => {
    if (!editor) return EMPTY_STRING_IDS;
    try {
      const next = editor.use(BaseCommentsPlugin).api.activeIds();
      if (sameStringArray(cacheRef.current, next)) return cacheRef.current;
      const frozen = Object.freeze([...next]);
      cacheRef.current = frozen;
      return frozen;
    } catch {
      return EMPTY_STRING_IDS;
    }
  }, [editor]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to the in-progress pending comment draft, if any. */
export function usePendingComment(): PendingComment | null {
  const editor = useOptionalEditor();
  const cacheRef = useRef<PendingComment | null>(null);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      const unsubEd = editor.subscribe(onChange);
      let unsubComments: (() => void) | null = null;
      try {
        unsubComments = editor
          .use(BaseCommentsPlugin)
          .api.subscribeSnapshot(onChange);
      } catch {
        // BaseCommentsPlugin is optional for read-only comment hooks.
      }
      return () => {
        unsubComments?.();
        unsubEd();
      };
    },
    [editor]
  );

  const getSnapshot = useCallback((): PendingComment | null => {
    if (!editor) return null;
    try {
      const next = editor.use(BaseCommentsPlugin).api.getSnapshot().pending;
      if (
        cacheRef.current?.id === next?.id &&
        cacheRef.current?.excerpt === next?.excerpt
      ) {
        return cacheRef.current;
      }
      cacheRef.current = next;
      return next;
    } catch {
      return null;
    }
  }, [editor]);

  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
