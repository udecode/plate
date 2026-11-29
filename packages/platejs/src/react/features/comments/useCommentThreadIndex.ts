import * as React from 'react';

import {
  createEditorView,
  type NamedRootKey,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  type Range,
  RangeApi,
} from '../../../core';
import {
  readAuthoredChangeBridge,
  subscribeSharedEditorViewState,
} from '../../../facade';
import type { CommentTarget } from '../../../features/comments';
import {
  type Editor,
  useEditor,
  useEditorRootAreas,
  useEditorSelector,
} from '../../core';
import { CommentsPlugin } from './CommentsPlugin';

/** Aggregated authored outcome of a change-targeted comment thread. */
export type CommentChangeTargetStatus =
  | 'accepted'
  | 'contested'
  | 'deleted'
  | 'pending'
  | 'rejected';

/** Live resolution of a change-targeted comment thread against installed authored state. */
export type ResolvedCommentChangeTarget = Readonly<{
  /** First pending authored change ID covered by this thread, or `null` when none is pending. */
  activeChangeId: string | null;
  /** Current authored card/group ID holding `activeChangeId`, or `null` when not pending. */
  groupId: string | null;
  /** Primary target change ID stored on the thread. */
  id: string;
  /** Pending `(changeId, range)` placements across tracked members (empty when not pending). */
  locations: ReadonlyArray<Readonly<{ changeId: string; range: Range }>>;
  /** Stored ranges of pending tracked members (empty when not pending or authored plugin is absent). */
  ranges: readonly Range[];
  /** Aggregated review outcome across the target's incarnation or members. */
  status: CommentChangeTargetStatus;
}>;

/**
 * Resolve an incarnation- or member-aware `{ type: 'change' }` comment target
 * against the editor's authored state without requiring a direct `platejs/authored`
 * import.
 */
export const resolveCommentChangeTarget = (
  editor: Editor,
  target: Extract<CommentTarget, { type: 'change' }>
): ResolvedCommentChangeTarget => {
  const bridge = readAuthoredChangeBridge(editor);

  if (!bridge) {
    return Object.freeze({
      activeChangeId: null,
      groupId: null,
      id: target.id,
      locations: Object.freeze([]),
      ranges: Object.freeze([]),
      status: 'deleted',
    });
  }

  const members =
    target.members && target.members.length > 0
      ? target.members
      : [
          {
            id: target.id,
            ...(target.incarnation !== undefined
              ? { incarnations: [target.incarnation] }
              : {}),
          },
        ];

  let activeChangeId: string | null = null;
  let hasAccepted = false;
  let hasContested = false;
  let hasPending = false;
  let hasRejected = false;
  const collectedRanges: Range[] = [];
  const collectedLocations: Array<
    Readonly<{ changeId: string; range: Range }>
  > = [];

  for (const member of members) {
    const incarnations =
      member.incarnations && member.incarnations.length > 0
        ? member.incarnations
        : [undefined];

    for (const incarnation of incarnations) {
      const outcome = bridge.outcome(member.id, incarnation);

      if (outcome === 'pending') {
        hasPending = true;
        activeChangeId ??= member.id;
        const memberRanges = bridge.change(member.id, incarnation)?.ranges;
        if (memberRanges) {
          for (const candidate of memberRanges) {
            if (
              !collectedRanges.some((existing) =>
                RangeApi.equals(existing, candidate)
              )
            ) {
              collectedRanges.push(candidate);
              collectedLocations.push(
                Object.freeze({ changeId: member.id, range: candidate })
              );
            }
          }
        }
      } else if (outcome === 'contested') {
        hasContested = true;
      } else if (outcome === 'accepted') {
        hasAccepted = true;
      } else if (outcome === 'rejected') {
        hasRejected = true;
      }
    }
  }

  const status: CommentChangeTargetStatus = hasPending
    ? 'pending'
    : hasContested || (hasAccepted && hasRejected)
      ? 'contested'
      : hasAccepted
        ? 'accepted'
        : hasRejected
          ? 'rejected'
          : 'deleted';
  const groupId = activeChangeId
    ? (bridge.groupOf(activeChangeId)?.id ?? null)
    : null;
  const ranges = Object.freeze(collectedRanges);
  const locations = Object.freeze(collectedLocations);

  return Object.freeze({
    activeChangeId,
    groupId,
    id: target.id,
    locations,
    ranges,
    status,
  });
};

type AreaOwner = Readonly<{ path: Path; root?: NamedRootKey | undefined }>;

type AreaPlaces = Readonly<{
  owners: ReadonlyMap<string, readonly AreaOwner[]>;
  root: NamedRootKey | undefined;
  standaloneRoots: ReadonlySet<NamedRootKey>;
}>;

const buildAreaPlaces = (
  editor: Editor,
  standaloneRoots: readonly NamedRootKey[]
): AreaPlaces => ({
  owners: new Map(
    editor.read.roots().map(({ owners, root }) => [root, owners])
  ),
  root: editor.read.view.root(),
  standaloneRoots: new Set(standaloneRoots),
});

const areaIndicesOf = (
  { owners, root: areaRoot, standaloneRoots }: AreaPlaces,
  point: Point
): readonly number[] => {
  if (point.root === areaRoot) return [point.path[0] ?? 0];
  if (point.root === undefined || standaloneRoots.has(point.root)) return [];

  const indices = new Set<number>();
  const visited = new Set<string>([point.root]);
  const stack: NamedRootKey[] = [point.root];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    for (const owner of owners.get(current) ?? []) {
      if (owner.root === areaRoot) {
        const blockIndex = owner.path[0];
        if (blockIndex !== undefined) indices.add(blockIndex);
      } else if (
        owner.root !== undefined &&
        !standaloneRoots.has(owner.root) &&
        !visited.has(owner.root)
      ) {
        visited.add(owner.root);
        stack.push(owner.root);
      }
    }
  }

  return [...indices].sort((left, right) => left - right);
};

const areaBlockKeys = (
  editor: Editor,
  places: AreaPlaces,
  range: Range
): readonly NodeKey[] => {
  const [start, end] = RangeApi.edges(range);

  if (start.root === places.root && end.root === places.root) {
    const first = start.path[0] ?? 0;
    const last = end.path[0] ?? 0;

    return Array.from({ length: last - first + 1 }).flatMap(
      (_, offset) => editor.key([first + offset]) ?? []
    );
  }

  return areaIndicesOf(places, start).flatMap(
    (index) => editor.key([index]) ?? []
  );
};

/** Presentation- and area-scoped index of unresolved comment threads for one mounted editor area. */
export type CommentThreadIndex = Readonly<{
  /** Top-level block index in this area that contains `point`, or `undefined` when outside or owned by a standalone root. */
  areaBlockIndexOf: (point: Point) => number | undefined;
  /** Unresolved range-attached thread IDs grouped by top-level block key in this area. */
  blockThreads: ReadonlyMap<NodeKey, readonly string[]>;
  /** Unresolved change-attached thread IDs grouped by authored change or card ID. */
  changeThreads: ReadonlyMap<string, readonly string[]>;
  /** Top-level block keys in this area where each unresolved range thread appears. */
  threadBlocks: ReadonlyMap<string, readonly NodeKey[]>;
}>;

const sameStringList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

const sameStringMap = <K extends string>(
  left: ReadonlyMap<K, readonly string[]>,
  right: ReadonlyMap<K, readonly string[]>
) => {
  if (left.size !== right.size) return false;
  for (const [key, values] of left) {
    const other = right.get(key);
    if (!other || !sameStringList(values, other)) return false;
  }
  return true;
};

const sameOwners = (
  left: ReadonlyMap<string, readonly AreaOwner[]>,
  right: ReadonlyMap<string, readonly AreaOwner[]>
) => {
  if (left.size !== right.size) return false;
  for (const [root, owners] of left) {
    const other = right.get(root);
    if (
      !other ||
      owners.length !== other.length ||
      !owners.every(
        (owner, index) =>
          owner.root === other[index]?.root &&
          PathApi.equals(owner.path, other[index].path)
      )
    ) {
      return false;
    }
  }
  return true;
};

const sameStandaloneRoots = (
  left: ReadonlySet<NamedRootKey>,
  right: ReadonlySet<NamedRootKey>
) => {
  if (left.size !== right.size) return false;
  for (const root of left) {
    if (!right.has(root)) return false;
  }
  return true;
};

const EMPTY_PLACES: AreaPlaces = Object.freeze({
  owners: new Map<string, readonly AreaOwner[]>(),
  root: undefined,
  standaloneRoots: new Set<NamedRootKey>(),
});

const sameThreadIndex = (
  left: Readonly<{ index: CommentThreadIndex; places: AreaPlaces }>,
  right: Readonly<{ index: CommentThreadIndex; places: AreaPlaces }>
) =>
  left.places.root === right.places.root &&
  sameStandaloneRoots(
    left.places.standaloneRoots,
    right.places.standaloneRoots
  ) &&
  sameOwners(left.places.owners, right.places.owners) &&
  sameStringMap(left.index.blockThreads, right.index.blockThreads) &&
  sameStringMap(left.index.threadBlocks, right.index.threadBlocks) &&
  sameStringMap(left.index.changeThreads, right.index.changeThreads);

const EMPTY_INDEX: CommentThreadIndex = Object.freeze({
  areaBlockIndexOf: () => undefined,
  blockThreads: new Map<NodeKey, readonly string[]>(),
  changeThreads: new Map<string, readonly string[]>(),
  threadBlocks: new Map<string, readonly NodeKey[]>(),
});

/**
 * Index unresolved comment threads for the mounted editor area, scoped to the
 * view's `(presentation, areaRoot, standaloneRoots)`. Nested content roots
 * without standalone editing areas roll up onto their owning block in this
 * area; standalone roots stay isolated to their own area.
 */
export const useCommentThreadIndex = (): CommentThreadIndex => {
  const editor = useEditor();
  const { standaloneRoots } = useEditorRootAreas(editor);
  const viewRoot = useEditorSelector((current) => current.read.view.root(), {
    dependsOn: 'readOnly',
  });
  const presentationView = React.useMemo(
    () =>
      viewRoot === undefined
        ? editor
        : createEditorView(editor, { readOnly: true }),
    [editor, viewRoot]
  );
  const portal = presentationView.plugin(CommentsPlugin);
  const comments = portal.installed ? portal.api : null;

  const compute = React.useCallback((): Readonly<{
    index: CommentThreadIndex;
    places: AreaPlaces;
  }> => {
    if (!comments) return { index: EMPTY_INDEX, places: EMPTY_PLACES };

    const places = buildAreaPlaces(editor, standaloneRoots);
    const visible = new Set(comments.getSnapshot().visibleThreadIds);
    const blockThreads = new Map<NodeKey, string[]>();
    const threadBlocks = new Map<string, readonly NodeKey[]>();
    const changeThreads = new Map<string, string[]>();

    const addChangeThread = (key: string, threadId: string) => {
      const list = changeThreads.get(key);
      if (list) {
        if (!list.includes(threadId)) list.push(threadId);
      } else {
        changeThreads.set(key, [threadId]);
      }
    };

    const bridge = readAuthoredChangeBridge(editor);

    for (const thread of comments.getThreads()) {
      if (thread.resolution) continue;

      if (thread.target.type === 'change') {
        if (!bridge) {
          addChangeThread(thread.target.id, thread.id);
          continue;
        }
        const resolved = resolveCommentChangeTarget(editor, thread.target);
        if (resolved.activeChangeId !== null) {
          addChangeThread(resolved.activeChangeId, thread.id);
        }
        continue;
      }

      if (!visible.has(thread.id)) continue;

      const attachment = comments.attachment(thread.id);

      if (attachment?.type !== 'range' || attachment.status !== 'attached') {
        continue;
      }

      const keys = areaBlockKeys(editor, places, attachment.range);

      if (keys.length === 0) continue;

      threadBlocks.set(thread.id, keys);
      for (const blockKey of keys) {
        const list = blockThreads.get(blockKey);

        if (list) list.push(thread.id);
        else blockThreads.set(blockKey, [thread.id]);
      }
    }

    return {
      index: Object.freeze({
        areaBlockIndexOf: (point: Point) => areaIndicesOf(places, point)[0],
        blockThreads,
        changeThreads,
        threadBlocks,
      }),
      places,
    };
  }, [comments, editor, standaloneRoots]);

  const cacheRef = React.useRef<{
    compute: () => Readonly<{ index: CommentThreadIndex; places: AreaPlaces }>;
    entry: Readonly<{ index: CommentThreadIndex; places: AreaPlaces }>;
    version: number;
  } | null>(null);
  const versionRef = React.useRef(0);

  const subscribe = React.useCallback(
    (wake: () => void) => {
      if (!comments) return () => {};

      const refresh = () => {
        versionRef.current += 1;
        wake();
      };
      const unsubscribeAttachments = comments.subscribeAttachments(refresh);
      const unsubscribeThreads = comments.subscribeThreads(refresh);
      const unsubscribeSnapshot = comments.subscribeSnapshot(refresh);
      const unsubscribeAuthored = subscribeSharedEditorViewState(
        editor,
        'authored',
        refresh
      );
      const bridge = readAuthoredChangeBridge(editor);
      const unsubscribeAuthoredChanges = bridge
        ? bridge.subscribeChanges(refresh)
        : () => {};
      const unsubscribeCommits = editor.subscribeCommit((commit) => {
        if (
          !commit ||
          commit.changed.hasAny('structure') ||
          commit.changed.hasAny('properties') ||
          commit.changed.hasAny('replace')
        ) {
          refresh();
        }
      });

      // Revalidate once on subscription attach so writes occurring between
      // initial render and passive effect attachment are observed.
      versionRef.current += 1;

      return () => {
        unsubscribeAttachments();
        unsubscribeThreads();
        unsubscribeSnapshot();
        unsubscribeAuthored();
        unsubscribeAuthoredChanges();
        unsubscribeCommits();
      };
    },
    [comments, editor]
  );

  const getSnapshot = () => {
    const cached = cacheRef.current;

    if (
      cached &&
      cached.compute === compute &&
      cached.version === versionRef.current
    ) {
      return cached.entry.index;
    }

    const next = compute();
    const entry =
      cached && sameThreadIndex(cached.entry, next) ? cached.entry : next;

    cacheRef.current = { compute, entry, version: versionRef.current };

    return entry.index;
  };

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
