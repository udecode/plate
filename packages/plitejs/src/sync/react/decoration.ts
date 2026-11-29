import { isDocumentView } from '../../core/document-view-read';
import type { AnyEditor, NodeKey } from '../../interfaces/editor';
import type { Node, NodeEntry } from '../../interfaces/node';
import { PathApi, type Path } from '../../interfaces/path';
import { RangeApi } from '../../interfaces/range';
import { TextApi } from '../../interfaces/text';
import type {
  Decoration,
  DecorationRefresh,
} from '../../react/decoration-source';
import type { SyncRemoteCursor } from '../client/presence';
import type { SyncApi } from '../plugin';

type RemoteCursorDecorationContext = Readonly<{
  api: unknown;
  editor: AnyEditor;
}>;

const hasSyncCursorApi = (
  api: unknown
): api is Pick<SyncApi, 'remoteCursors' | 'subscribeRemoteCursors'> =>
  typeof api === 'object' &&
  api !== null &&
  'remoteCursors' in api &&
  typeof (api as SyncApi).remoteCursors === 'function' &&
  'subscribeRemoteCursors' in api &&
  typeof (api as SyncApi).subscribeRemoteCursors === 'function';

const getReaderSelection = (editor: AnyEditor, cursor: SyncRemoteCursor) => {
  const { selection } = cursor;
  const root = editor.read.view.root();

  return selection &&
    selection.anchor.root === root &&
    selection.focus.root === root
    ? selection
    : null;
};

const nodeKeysCoveredByCursor = (
  editor: AnyEditor,
  cursor: SyncRemoteCursor
): NodeKey[] => {
  const selection = getReaderSelection(editor, cursor);

  if (!selection || RangeApi.isCollapsed(selection)) return [];

  const keys: NodeKey[] = [];

  try {
    const [start, end] = RangeApi.edges(selection);

    if (PathApi.equals(start.path, end.path)) {
      const key = editor.key(start.path);

      if (key != null) keys.push(key);

      return keys;
    }

    const walk = (nodes: readonly Node[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const path = [...prefix, i];

        if (TextApi.isText(node)) {
          if (
            PathApi.compare(path, start.path) >= 0 &&
            PathApi.compare(path, end.path) <= 0
          ) {
            const key = editor.key(path);

            if (key != null) keys.push(key);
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

    walk(editor.read.children() as readonly Node[], []);
  } catch {
    return [];
  }

  return keys;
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
      if (!hasSyncCursorApi(api)) return () => {};

      let previous = new Map<
        string,
        Readonly<{ cursor: SyncRemoteCursor; keys: readonly NodeKey[] }>
      >(
        api
          .remoteCursors()
          .map((cursor) => [
            cursor.peer,
            { cursor, keys: nodeKeysCoveredByCursor(editor, cursor) },
          ])
      );

      return api.subscribeRemoteCursors(() => {
        const next = new Map<
          string,
          Readonly<{ cursor: SyncRemoteCursor; keys: readonly NodeKey[] }>
        >(
          api
            .remoteCursors()
            .map((cursor) => [
              cursor.peer,
              { cursor, keys: nodeKeysCoveredByCursor(editor, cursor) },
            ])
        );
        const dirtyKeys = new Set<NodeKey>();

        for (const peer of new Set([...previous.keys(), ...next.keys()])) {
          const before = previous.get(peer);
          const after = next.get(peer);

          if (before?.cursor === after?.cursor) continue;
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
      entry: [node, path],
    }: RemoteCursorDecorationContext & {
      entry: NodeEntry;
    }): Decoration[] => {
      if (
        !TextApi.isText(node) ||
        !hasSyncCursorApi(api) ||
        isDocumentView(editor)
      ) {
        return [];
      }

      const root = editor.read.view.root();
      const leafRange = {
        anchor:
          root === undefined ? { offset: 0, path } : { offset: 0, path, root },
        focus:
          root === undefined
            ? { offset: node.text.length, path }
            : { offset: node.text.length, path, root },
      };
      const decorations: Decoration[] = [];

      for (const cursor of api.remoteCursors()) {
        const selection = getReaderSelection(editor, cursor);

        if (!selection || RangeApi.isCollapsed(selection)) continue;

        const clipped = RangeApi.intersection(selection, leafRange);

        if (!clipped || RangeApi.isCollapsed(clipped)) continue;

        decorations.push({
          attributes: {
            'data-remote-actor': cursor.actor,
            'data-remote-peer': cursor.peer,
            'data-remote-selection': '',
          },
          key: `${cursor.peer}:${path.join('.')}`,
          range: clipped,
        });
      }

      return decorations;
    },
  },
} as const;
