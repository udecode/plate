import { isAuthoredPreview } from '../../core/authored-runtime';
import { isDocumentView } from '../../core/document-view-read';
import type {
  DecorationRefresh,
  MarkDecoration,
} from '../../interfaces/decoration';
import type { AnyEditor, NodeKey } from '../../interfaces/editor';
import type { Node, NodeEntry } from '../../interfaces/node';
import { PathApi, type Path } from '../../interfaces/path';
import type { Point } from '../../interfaces/point';
import { RangeApi, type Range } from '../../interfaces/range';
import { TextApi, type Text } from '../../interfaces/text';
import type { SyncRemoteCursor } from '../client/presence';
import type { SyncApi } from '../plugin';
import { createRemoteRangeProjector } from './lens-presence';

type RemoteCursorDecorationContext = Readonly<{
  api: unknown;
  editor: AnyEditor;
}>;

type PaintCursor = Readonly<{
  actor: string;
  peer: string;
  selection: Range;
}>;

type CursorPaintIndex = {
  byTextNode: ReadonlyMap<Text, readonly MarkDecoration[]>;
  children: readonly Node[];
  cursors: readonly SyncRemoteCursor[];
  keysByPeer: ReadonlyMap<string, readonly NodeKey[]>;
  paintCursors: readonly PaintCursor[];
};

const EMPTY_DECORATIONS: MarkDecoration[] = [];
const VIEW_INDEX_CACHE = new WeakMap<
  AnyEditor,
  Map<string | undefined, CursorPaintIndex>
>();

const hasSyncCursorApi = (
  api: unknown
): api is Pick<SyncApi, 'remoteCursors' | 'subscribeRemoteCursors'> =>
  typeof api === 'object' &&
  api !== null &&
  'remoteCursors' in api &&
  typeof (api as SyncApi).remoteCursors === 'function' &&
  'subscribeRemoteCursors' in api &&
  typeof (api as SyncApi).subscribeRemoteCursors === 'function';

const isSuppressedView = (editor: AnyEditor): boolean =>
  isDocumentView(editor) || isAuthoredPreview(editor);

const getReaderSelection = (
  root: string | undefined,
  cursor: SyncRemoteCursor,
  project: (range: Range) => Range | null
): Range | null => {
  const { selection } = cursor;

  if (
    !selection ||
    selection.anchor.root !== root ||
    selection.focus.root !== root ||
    RangeApi.isCollapsed(selection)
  ) {
    return null;
  }

  const projected = project(selection);

  return projected && !RangeApi.isCollapsed(projected) ? projected : null;
};

const samePoint = (left: Point, right: Point): boolean =>
  left.offset === right.offset &&
  left.root === right.root &&
  left.path.length === right.path.length &&
  left.path.every((segment, index) => segment === right.path[index]);

const samePaintCursor = (left: PaintCursor, right: PaintCursor): boolean =>
  left.peer === right.peer &&
  left.actor === right.actor &&
  samePoint(left.selection.anchor, right.selection.anchor) &&
  samePoint(left.selection.focus, right.selection.focus);

const samePaintList = (
  left: readonly PaintCursor[],
  right: readonly PaintCursor[]
): boolean =>
  left.length === right.length &&
  left.every((item, index) => {
    const other = right[index];

    return other !== undefined && samePaintCursor(item, other);
  });

const collectPaintCursors = (
  editor: AnyEditor,
  root: string | undefined,
  cursors: readonly SyncRemoteCursor[]
): PaintCursor[] => {
  const result: PaintCursor[] = [];

  if (cursors.length === 0) return result;

  const project = createRemoteRangeProjector(editor);

  for (const cursor of cursors) {
    const selection = getReaderSelection(root, cursor, project);

    if (selection) {
      result.push({ actor: cursor.actor, peer: cursor.peer, selection });
    }
  }

  return result;
};

const resolveTextAtPath = (
  children: readonly Node[],
  path: Path
): Text | null => {
  let list: readonly Node[] = children;
  let current: Node | undefined;

  for (let i = 0; i < path.length; i += 1) {
    const index = path[i];

    current = index === undefined ? undefined : list[index];
    if (!current) return null;
    if (i < path.length - 1) {
      if (!('children' in current) || !Array.isArray(current.children)) {
        return null;
      }
      list = current.children as readonly Node[];
    }
  }

  return current && TextApi.isText(current) ? current : null;
};

const buildCursorPaintIndex = (
  editor: AnyEditor,
  root: string | undefined,
  children: readonly Node[],
  cursors: readonly SyncRemoteCursor[],
  paintCursors: readonly PaintCursor[]
): CursorPaintIndex => {
  const byTextNode = new Map<Text, MarkDecoration[]>();
  const keysByPeer = new Map<string, NodeKey[]>();

  const addLeafDecoration = (
    cursor: PaintCursor,
    leaf: Text,
    path: Path,
    peerKeys: NodeKey[]
  ) => {
    const leafRange: Range = {
      anchor:
        root === undefined ? { offset: 0, path } : { offset: 0, path, root },
      focus:
        root === undefined
          ? { offset: leaf.text.length, path }
          : { offset: leaf.text.length, path, root },
    };
    const clipped = RangeApi.intersection(cursor.selection, leafRange);

    if (!clipped || RangeApi.isCollapsed(clipped)) return;

    let list = byTextNode.get(leaf);

    if (!list) {
      list = [];
      byTextNode.set(leaf, list);
    }
    list.push({
      attributes: {
        'data-remote-actor': cursor.actor,
        'data-remote-peer': cursor.peer,
        'data-remote-selection': '',
      },
      key: `${cursor.peer}:${path.join('.')}`,
      range: clipped,
    });

    const key = editor.key(path);

    if (key != null) peerKeys.push(key);
  };

  for (const cursor of paintCursors) {
    const peerKeys: NodeKey[] = [];

    try {
      const [start, end] = RangeApi.edges(cursor.selection);

      if (PathApi.equals(start.path, end.path)) {
        const leaf = resolveTextAtPath(children, start.path);

        if (leaf) {
          addLeafDecoration(cursor, leaf, start.path, peerKeys);
        }
      } else {
        const walk = (nodes: readonly Node[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i];
            const path = [...prefix, i];

            if (TextApi.isText(node)) {
              if (
                PathApi.compare(path, start.path) >= 0 &&
                PathApi.compare(path, end.path) <= 0
              ) {
                addLeafDecoration(cursor, node, path, peerKeys);
              }
            } else if ('children' in node && Array.isArray(node.children)) {
              if (
                PathApi.compare(path, start.path) < 0 &&
                !PathApi.isAncestor(path, start.path)
              ) {
                continue;
              }
              if (PathApi.compare(path, end.path) > 0) break;
              walk(node.children as readonly Node[], path);
            }
          }
        };

        walk(children, []);
      }
    } catch {
      // Ignore transient cursor ranges that no longer resolve against children.
    }

    keysByPeer.set(cursor.peer, peerKeys);
  }

  return {
    byTextNode,
    children,
    cursors,
    keysByPeer,
    paintCursors,
  };
};

const getCursorPaintIndex = (
  editor: AnyEditor,
  api: Pick<SyncApi, 'remoteCursors'>
): CursorPaintIndex => {
  const root = editor.read.view.root();
  const children = editor.read.children() as readonly Node[];
  const cursors = api.remoteCursors();

  let byRoot = VIEW_INDEX_CACHE.get(editor);

  if (!byRoot) {
    byRoot = new Map();
    VIEW_INDEX_CACHE.set(editor, byRoot);
  }

  const cached = byRoot.get(root);

  if (cached && cached.children === children) {
    if (cached.cursors === cursors) return cached;

    const nextPaint = collectPaintCursors(editor, root, cursors);

    if (samePaintList(cached.paintCursors, nextPaint)) {
      // Metadata-only cursor update: reuse existing node index with zero rebuild.
      cached.cursors = cursors;

      return cached;
    }

    const rebuilt = buildCursorPaintIndex(
      editor,
      root,
      children,
      cursors,
      nextPaint
    );

    byRoot.set(root, rebuilt);

    return rebuilt;
  }

  const nextPaint = collectPaintCursors(editor, root, cursors);
  const built = buildCursorPaintIndex(
    editor,
    root,
    children,
    cursors,
    nextPaint
  );

  byRoot.set(root, built);

  return built;
};

/**
 * React decoration source highlighting active remote collaborator selections
 * across single-leaf, multi-leaf, and multi-block ranges.
 */
export const remoteCursorDecoration = {
  decorate: {
    observe: ({
      api,
      editor,
      refresh,
    }: RemoteCursorDecorationContext & {
      refresh: (input: DecorationRefresh) => void;
    }) => {
      if (!hasSyncCursorApi(api) || isSuppressedView(editor)) return () => {};

      const snapshotMap = (index: CursorPaintIndex) =>
        new Map<
          string,
          Readonly<{ keys: readonly NodeKey[]; paint: PaintCursor }>
        >(
          index.paintCursors.map((paint) => [
            paint.peer,
            {
              keys: index.keysByPeer.get(paint.peer) ?? [],
              paint,
            },
          ])
        );

      let previous = snapshotMap(getCursorPaintIndex(editor, api));

      return api.subscribeRemoteCursors(() => {
        if (isSuppressedView(editor)) return;

        const next = snapshotMap(getCursorPaintIndex(editor, api));
        const dirtyKeys = new Set<NodeKey>();

        for (const peer of new Set([...previous.keys(), ...next.keys()])) {
          const before = previous.get(peer);
          const after = next.get(peer);

          if (
            before !== undefined &&
            after !== undefined &&
            samePaintCursor(before.paint, after.paint)
          ) {
            continue;
          }
          if (before) {
            for (const key of before.keys) dirtyKeys.add(key);
          }
          if (after) {
            for (const key of after.keys) dirtyKeys.add(key);
          }
        }

        previous = next;
        if (dirtyKeys.size > 0) refresh({ nodeKeys: [...dirtyKeys] });
      });
    },
    read: ({
      api,
      editor,
      entry: [node],
    }: RemoteCursorDecorationContext & {
      entry: NodeEntry;
    }): MarkDecoration[] => {
      if (
        !TextApi.isText(node) ||
        !hasSyncCursorApi(api) ||
        isSuppressedView(editor)
      ) {
        return EMPTY_DECORATIONS;
      }

      const index = getCursorPaintIndex(editor, api);
      const decorations = index.byTextNode.get(node);

      return decorations ? [...decorations] : EMPTY_DECORATIONS;
    },
  },
} as const;
