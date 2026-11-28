import React from 'react';

import {
  type Editor,
  type NodeKey,
  PLUGINS,
  type RootKey,
} from '../../../core';
import {
  isDocumentView,
  readShownPreview,
  reportEditorLifecycleError,
} from '../../../facade';
import { BaseListPlugin } from '../../../features/list/lib';
import {
  applyListCommit,
  readListOrdinalByKey,
  readListOrdinalChanges,
  readListRevisions,
  syncListRootIndex,
} from '../../../features/list/lib/listIndex.internal';
import { toReactPlugin } from '../../core';
import { useEditorContext } from '../../internal/plite-components';
import { useEditorSelector } from '../../stores/plate/useEditorSelector';

const LIST_RENUMBER_DEPENDENCIES = [
  'structure',
  'properties',
  'replace',
  'authored',
] as const;

// Resolving a key that is not mounted queries the DOM, so a large renumber,
// as in a virtualized view, walks the mounted lists instead.
const KEYED_WRITE_LIMIT = 1024;

const setStart = (
  list: HTMLOListElement | null | undefined,
  ordinal: number | undefined
) => {
  if (list && ordinal !== undefined && list.start !== ordinal) {
    list.start = ordinal;
  }
};

const writeHost = (editor: Editor, host: HTMLElement) =>
  setStart(
    host.querySelector('ol'),
    readListOrdinalByKey(
      editor,
      undefined,
      host.dataset.editorNodeKey as NodeKey
    )
  );

const rewriteMountedLists = (editor: Editor, content: HTMLElement) => {
  for (const list of content.querySelectorAll('ol')) {
    const host = list.closest<HTMLElement>('[data-editor-node-key]');

    if (host?.querySelector('ol') === list) writeHost(editor, host);
  }
};

// After each React commit that can move a number, set the changed numbers on
// the lists mounted in this view, content roots it renders included. Wrappers
// render their first number with `read.ordinal`; a renumber then writes
// `start` instead of rendering items.
function ListNumberWriter({ editor }: { editor: Editor }) {
  const view = useEditorContext();
  const root = view.read.view.root() ?? 'main';
  const { commit: lastCommit, preview } = useEditorSelector(
    view,
    (current) => ({
      commit: current.read.lastCommit(),
      preview: readShownPreview(current),
    }),
    {
      dependsOn: LIST_RENUMBER_DEPENDENCIES,
      equalityFn: (a, b) => a.commit === b.commit && a.preview === b.preview,
    }
  );
  const written = React.useRef<Map<RootKey, number> | undefined>(undefined);
  const writtenPreview = React.useRef(preview);
  const writtenView = React.useRef(view);

  React.useLayoutEffect(() => {
    if (writtenView.current !== view) {
      written.current = undefined;
      writtenPreview.current = preview;
      writtenView.current = view;
    }
    if (isDocumentView(view)) return;

    const previewChanged = writtenPreview.current !== preview;

    writtenPreview.current = preview;

    if (previewChanged || (!written.current && preview !== undefined)) {
      const { isContent, snapshot } = view.read((state) => ({
        isContent: state.nodes.isContent,
        snapshot: state.runtime.snapshot(),
      }));

      syncListRootIndex(view, root, snapshot, isContent);
    } else if (lastCommit) {
      // The view's commit can reach React before the plugin's commit handler.
      try {
        applyListCommit(view, lastCommit);
      } catch (error) {
        reportEditorLifecycleError(
          Object.freeze({
            cause: error,
            editor,
            phase: 'commit-listener',
            pluginName: PLUGINS.list,
          })
        );
      }
    }

    const { dom } = view.api;
    const content = dom.root();
    const previous = written.current;
    const revisions = readListRevisions(view);

    if (!content) return;

    written.current = revisions;
    if (previewChanged) {
      rewriteMountedLists(view, content);

      return;
    }
    // The first render seeded every mounted number.
    if (!previous) return;

    const own: NodeKey[] = [];
    const other: NodeKey[] = [];

    for (const [indexRoot, revision] of revisions) {
      const from = previous.get(indexRoot);

      if (from === revision) continue;

      const keys =
        from === undefined
          ? undefined
          : readListOrdinalChanges(view, indexRoot, from)?.keys;

      if (!keys) {
        rewriteMountedLists(view, content);

        return;
      }
      (indexRoot === root ? own : other).push(...keys);
    }
    if (own.length + other.length > KEYED_WRITE_LIMIT) {
      rewriteMountedLists(view, content);

      return;
    }
    for (const key of own) {
      setStart(
        dom.resolveDOMNode(key)?.querySelector('ol'),
        readListOrdinalByKey(view, root, key)
      );
    }
    if (other.length === 0) return;
    for (const host of content.querySelectorAll<HTMLElement>(
      other
        .map((key) => `[data-editor-node-key="${CSS.escape(key)}"]`)
        .join(',')
    )) {
      writeHost(view, host);
    }
  }, [editor, lastCommit, preview, root, view]);

  return null;
}

/** Enables support for indented lists with React-specific features. */
export const ListPlugin = toReactPlugin(BaseListPlugin, {
  slots: {
    wrapNodeChildren: (props) => {
      const { listStyle, listType } = props.element;

      if (!listType) return undefined;

      return (innerProps) => {
        const numbered = listType === 'numbered';
        const List = numbered ? 'ol' : 'ul';
        const ordinal = numbered
          ? innerProps.editor
              .plugin(ListPlugin)
              .read.ordinal(innerProps.element)
          : undefined;

        return (
          <List
            style={{
              listStyleType:
                numbered && ordinal === undefined
                  ? 'none'
                  : (listStyle ?? (numbered ? 'decimal' : 'disc')),
            }}
            start={ordinal}
          >
            <li>{innerProps.children}</li>
          </List>
        );
      };
    },
  },
}).extend(({ editor }) => ({
  slots: {
    afterEditable: () => <ListNumberWriter editor={editor} />,
  },
}));
