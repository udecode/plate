import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  definePlugin,
  type Doc,
  type Editor,
  ends,
  hasPlugin,
  keymap,
  type NodeKey,
  type Point,
  point,
  provide,
  rangeOf,
  span,
} from '../../../core';
import { domEvents, type MountedHost, viewFacet } from '../../../core/mounted';
import { hostOf, type PluginHost } from '../../../core/reader';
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

const mounts =
  /*#__PURE__*/
  new WeakMap<
    PluginHost['stores'],
    Readonly<{ changed: Signal<[]>; views: Set<MountedHost> }>
  >();
/** The views of an editor, and who hears when one comes or goes. */
const mountsIn = (editor: Editor) =>
  recall(mounts, hostOf(editor).stores, () => ({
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

/** Options scoping comment thread indexing to a named root or view scope. */
export type CommentThreadIndexOptions = Readonly<{
  areaRoot?: string | null;
  scope?: unknown;
}>;

const NO_IDS: readonly string[] = [];
const NO_INDEX: CommentThreadIndex & { readonly areas?: string } = {
  areaBlockIndexOf: () => undefined,
  blockThreads: new Map(),
  groupThreads: new Map(),
  threadBlocks: new Map(),
};

const isSameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((each, i) => each === b[i]);
const isSameMap = <K, V>(
  a: ReadonlyMap<K, readonly V[]>,
  b: ReadonlyMap<K, readonly V[]>
): boolean =>
  a.size === b.size &&
  [...a].every(([key, list]) => isSameList(list, b.get(key) ?? []));
const isSameIndex = (a: typeof NO_INDEX, b: typeof NO_INDEX): boolean =>
  a.areas === b.areas &&
  isSameMap(a.blockThreads, b.blockThreads) &&
  isSameMap(a.groupThreads, b.groupThreads) &&
  isSameMap(a.threadBlocks, b.threadBlocks);
const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void =>
  void recall(map, key, () => []).push(value);

type TopBlock = ReturnType<Doc['blocks']>[number];
/** The top block that each root hangs on, as the one of a caption does, and the root of that block. */
function hostsIn({ state: { doc } }: Editor) {
  const hosts = new Map<string, Readonly<{ block: TopBlock; root: string }>>();
  const roots = doc.roots();
  if (!roots.length) return hosts;
  for (const root of [undefined, ...roots]) {
    for (const block of doc.blocks(span(0, doc.size(root), root))) {
      const inside = span(block.pos, block.pos + block.size, root);
      for (const found of doc.nodes(inside)) {
        for (const child of Object.values(found[2].childRoots ?? {})) {
          hosts.set(child, { block, root: root ?? 'main' });
        }
      }
    }
  }
  return hosts;
}
/** The roots that the page shows on their own. Null before it shows any. */
function shownRoots(editor: Editor, scope: unknown) {
  const roots = [...mountsIn(editor).views].flatMap((view) => {
    const { parentElement } = view.host as HTMLElement;
    const isOther = scope !== undefined && view.scope !== scope;
    return isOther || parentElement?.closest('[data-editor="true"]')
      ? []
      : (view.root ?? 'main');
  });
  return roots.length ? new Set(roots) : null;
}

function indexThreads(
  editor: Editor,
  areaRoot: string | null,
  scope: unknown
): typeof NO_INDEX {
  const blockThreads = new Map<NodeKey | string, string[]>();
  const groupThreads = new Map<string, string[]>();
  const threadBlocks = new Map<string, readonly NodeKey[]>();
  const shown = shownRoots(editor, scope);
  const hosts = hostsIn(editor);
  const isShown = (root: string) =>
    shown ? shown.has(root) : !hosts.has(root);
  /** The root of the area that shows `root`, with the block that stands for it there. Null when no root of the area does. */
  const placeOf = (root = 'main') => {
    const passed = new Set<string>();
    let place: Readonly<{ block?: TopBlock; root: string }> = { root };
    while (!isShown(place.root)) {
      const host = hosts.get(place.root);
      if (!host || passed.has(place.root)) return null;
      passed.add(place.root);
      place = host;
    }
    return !areaRoot || place.root === areaRoot ? place : null;
  };

  for (const { id, resolution } of commentsGetThreads(editor)) {
    const at = resolution ? null : commentsAttachment(editor, id);
    if (!at) continue;
    if (at.type === 'change' && at.groupId) push(groupThreads, at.groupId, id);
    const { doc } = editor.state;
    const ranges = 'ranges' in at ? at.ranges : [];
    const blocks = ranges.flatMap((range) => {
      const { from, root, to } = ends(range);
      const place = placeOf(root);
      if (!place || place.block) return place?.block ?? [];
      const end = Math.max(to, Math.min(from + 1, doc.size(root)));
      return doc.blocks(span(from, end, root));
    });
    const [first] = blocks;
    if (!first) continue;
    threadBlocks.set(id, [...new Set(blocks.map(({ key }) => key))]);
    if (at.type === 'change') continue;
    push(blockThreads, first.key, id);
    const name = first.node.id;
    if (typeof name === 'string' && name) push(blockThreads, name, id);
  }

  return {
    areaBlockIndexOf: (at) => {
      const place = placeOf(at.root);
      if (!place) return undefined;
      const { block, root } = place;
      const own = block
        ? point(block.pos, root === 'main' ? undefined : root)
        : at;
      return editor.state.doc.path(own)?.path[0];
    },
    areas: JSON.stringify([
      areaRoot,
      shown && [...shown].sort(),
      [...hosts].map(([root, { block, root: on }]) => [root, on, block.key]),
    ]),
    blockThreads,
    groupThreads,
    threadBlocks,
  };
}

type Hear = (editor: Editor, listener: () => void) => () => void;
/** Reads something of the comments of the editor around, again after each call of `hear`. Without comments it is `none`. */
function useComments<T>(
  read: (editor: Editor) => T,
  hear: Hear,
  none: T,
  isSame: (a: T, b: T) => boolean = Object.is
): T {
  const around = useOptionalEditor();
  const editor =
    around && hasPlugin(around, CoreCommentsPlugin) ? around : null;
  const last = useRef(none);
  const subscribe = useCallback(
    (listener: () => void) => (editor ? hear(editor, listener) : () => {}),
    [editor, hear]
  );
  const getSnapshot = () => {
    const next = editor ? read(editor) : none;
    if (!isSame(last.current, next)) last.current = next;
    return last.current;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const hearPlaces: Hear = (editor, listener) => {
  const stops = [
    commentsSubscribeAttachments(editor, listener),
    editor.subscribe(({ after, before }) => {
      if (before.doc !== after.doc) listener();
    }),
    mountsIn(editor).changed.subscribe(listener),
  ];
  return () => {
    for (const stop of stops) stop();
  };
};
/** Subscribes to a live index mapping blocks and groups to attached comment thread IDs. */
export const useCommentThreadIndex = ({
  areaRoot = null,
  scope,
}: CommentThreadIndexOptions = {}): CommentThreadIndex =>
  useComments(
    (editor) => indexThreads(editor, areaRoot, scope),
    hearPlaces,
    NO_INDEX,
    isSameIndex
  );

/** Subscribes to a single comment thread by `id`. */
export const useCommentThread = (
  id: string | null
): CommentThread | undefined =>
  useComments(
    (editor) => (id ? commentsGetThread(editor, id) : undefined),
    useCallback(
      (editor, listener) =>
        id ? commentsSubscribeThread(editor, id, listener) : () => {},
      [id]
    ),
    undefined
  );

const openIds = (editor: Editor): readonly string[] =>
  commentsGetThreads(editor).flatMap(({ id, resolution }) =>
    resolution ? [] : id
  );
/** Subscribes to IDs of all unresolved (open) comment threads in the editor. */
export const useOpenCommentThreadIds = (): readonly string[] =>
  useComments(openIds, commentsSubscribeThreads, NO_IDS, isSameList);
/** Subscribes to the currently active comment thread IDs. */
export const useActiveCommentIds = (): readonly string[] =>
  useComments(commentsActiveIds, commentsSubscribeActive, NO_IDS, isSameList);
/** Subscribes to the comment thread IDs under the pointer, in the text or on a card. */
export const useHoveredCommentIds = (): readonly string[] =>
  useComments(commentsHoveredIds, commentsSubscribeHovered, NO_IDS, isSameList);

const pendingOf = (editor: Editor): PendingComment | null =>
  commentsGetSnapshot(editor).pending;
/** Subscribes to the current pending comment draft, or `null` if none. */
export const usePendingComment = (): PendingComment | null =>
  useComments(pendingOf, commentsSubscribeSnapshot, null);
