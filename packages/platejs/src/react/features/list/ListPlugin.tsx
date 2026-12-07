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
  type ListMarker,
  type ListStyleScheme,
  readListMarkerByKey,
  readListOrdinalChanges,
  readListRevisions,
  syncListRootIndex,
} from '../../../features/list/lib/listIndex.internal';
import { getPlateRuntimeOwner } from '../../../internal/plugin/plateRuntime';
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

const applyMarker = (
  list: HTMLOListElement | null | undefined,
  marker: ListMarker | undefined
) => {
  if (!list || !marker) return;
  if (marker.ordinal !== undefined && list.start !== marker.ordinal) {
    list.start = marker.ordinal;
  }
  if (marker.label !== undefined) {
    if (list.dataset.listMarker !== marker.label) {
      list.dataset.listMarker = marker.label;
    }
    if (list.style.listStyleType !== marker.cssStyle) {
      list.style.listStyleType = marker.cssStyle;
    }
  } else if (list.dataset.listMarker !== undefined) {
    delete list.dataset.listMarker;
    if (list.style.listStyleType !== marker.cssStyle) {
      list.style.listStyleType = marker.cssStyle;
    }
  }
};

const getDefaultLevelStyles = (editor: Editor): ListStyleScheme | undefined => {
  const list = editor.plugin(BaseListPlugin);

  return list.installed ? list.store.get().defaultLevelStyles : undefined;
};

const writeHost = (
  editor: Editor,
  host: HTMLElement,
  scheme: ListStyleScheme | undefined
) =>
  applyMarker(
    host.querySelector('ol'),
    readListMarkerByKey(
      editor,
      undefined,
      host.dataset.editorNodeKey as NodeKey,
      scheme
    )
  );

const rewriteMountedLists = (
  editor: Editor,
  content: HTMLElement,
  scheme: ListStyleScheme | undefined
) => {
  for (const list of content.querySelectorAll('ol')) {
    const host = list.closest<HTMLElement>('[data-editor-node-key]');

    if (host?.querySelector('ol') === list) writeHost(editor, host, scheme);
  }
};

// After each React commit that can move a number, set the changed numbers on
// the lists mounted in this view, content roots it renders included. Wrappers
// render their first number with `read.ordinal`; a renumber then writes
// `start` instead of rendering items.
function ListNumberWriter() {
  const view = useEditorContext();
  const editor = getPlateRuntimeOwner(view) as Editor;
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
    const scheme = getDefaultLevelStyles(view);

    if (!content) return;

    written.current = revisions;
    if (previewChanged) {
      rewriteMountedLists(view, content, scheme);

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
        rewriteMountedLists(view, content, scheme);

        return;
      }
      (indexRoot === root ? own : other).push(...keys);
    }
    if (own.length + other.length > KEYED_WRITE_LIMIT) {
      rewriteMountedLists(view, content, scheme);

      return;
    }
    for (const key of own) {
      applyMarker(
        dom.resolveDOMNode(key)?.querySelector('ol'),
        readListMarkerByKey(view, root, key, scheme)
      );
    }
    if (other.length === 0) return;
    for (const host of content.querySelectorAll<HTMLElement>(
      other
        .map((key) => `[data-editor-node-key="${CSS.escape(key)}"]`)
        .join(',')
    )) {
      writeHost(view, host, scheme);
    }
  }, [editor, lastCommit, preview, root, view]);

  return null;
}

/** Enables support for indented lists with React-specific features. */
export const ListPlugin = toReactPlugin(BaseListPlugin, {
  slots: {
    afterEditable: ListNumberWriter,
    wrapNodeChildren: (props) => {
      const { listStyle, listType } = props.element;

      if (!listType) return undefined;

      return (innerProps) => {
        const numbered = listType === 'numbered';
        const List = numbered ? 'ol' : 'ul';
        const marker = innerProps.editor
          .plugin(ListPlugin)
          .read.marker(innerProps.element);
        const ordinal = numbered ? marker?.ordinal : undefined;

        return (
          <List
            data-list-marker={marker?.label}
            style={{
              listStyleType:
                marker?.cssStyle ??
                (numbered && ordinal === undefined
                  ? 'none'
                  : (listStyle ?? (numbered ? 'decimal' : 'disc'))),
            }}
            start={ordinal}
          >
            <li>{innerProps.children}</li>
          </List>
        );
      };
    },
  },
});
