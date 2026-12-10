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
  target: HTMLElement | null | undefined,
  marker: ListMarker | undefined
) => {
  if (!target || !marker) return;
  if (
    target.tagName === 'OL' &&
    marker.ordinal !== undefined &&
    (target as HTMLOListElement).start !== marker.ordinal
  ) {
    (target as HTMLOListElement).start = marker.ordinal;
  }
  if (marker.label !== undefined) {
    if (target.dataset.listMarker !== marker.label) {
      target.dataset.listMarker = marker.label;
    }
  } else if (target.dataset.listMarker !== undefined) {
    delete target.dataset.listMarker;
  }
  if (target.style.listStyleType !== marker.cssStyle) {
    target.style.listStyleType = marker.cssStyle;
  }
};

const findOwnListMarkerTarget = (
  host: HTMLElement | null | undefined,
  listType?: ListMarker['type']
): HTMLElement | null => {
  if (!host) return null;
  if (listType !== 'numbered' && host.style.display === 'list-item') {
    return host;
  }

  const selector =
    listType === 'numbered' ? 'ol' : listType === 'bulleted' ? 'ul' : 'ol, ul';
  const first = host.querySelector<HTMLElement>(selector);

  if (!first) return null;
  if (first.closest('[data-editor-node-key]') === host) return first;

  for (const candidate of host.querySelectorAll<HTMLElement>(selector)) {
    if (candidate.closest('[data-editor-node-key]') === host) return candidate;
  }

  return null;
};

const useDefaultLevelStyles = (editor: Editor): ListStyleScheme | undefined => {
  const list = editor.plugin(BaseListPlugin);
  const subscribe = React.useCallback(
    (listener: () => void) =>
      list.installed ? list.store.subscribe(listener) : () => {},
    [list]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => (list.installed ? list.store.get().defaultLevelStyles : undefined),
    () => (list.installed ? list.store.get().defaultLevelStyles : undefined)
  );
};

const writeHost = (
  editor: Editor,
  host: HTMLElement,
  scheme: ListStyleScheme | undefined
) => {
  const marker = readListMarkerByKey(
    editor,
    undefined,
    host.dataset.editorNodeKey as NodeKey,
    scheme
  );

  if (!marker) return;
  applyMarker(findOwnListMarkerTarget(host, marker.type), marker);
};

const rewriteMountedLists = (
  editor: Editor,
  content: HTMLElement,
  scheme: ListStyleScheme | undefined
) => {
  const seen = new Set<HTMLElement>();

  for (const list of content.querySelectorAll<HTMLElement>('ol, ul')) {
    const host = list.closest<HTMLElement>('[data-editor-node-key]');

    if (!host || seen.has(host) || findOwnListMarkerTarget(host) !== list) {
      continue;
    }
    seen.add(host);
    writeHost(editor, host, scheme);
  }
  for (const host of content.querySelectorAll<HTMLElement>(
    '[data-editor-node-key][style*="list-item"]'
  )) {
    if (seen.has(host) || host.style.display !== 'list-item') continue;
    seen.add(host);
    writeHost(editor, host, scheme);
  }
};

// After each React commit that can move a number, set the changed numbers on
// the lists mounted in this view, content roots it renders included. Wrappers
// render their first marker with `read.marker`; a renumber then writes
// `start`, `listStyleType`, and `data-list-marker` instead of re-rendering items.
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
  const scheme = useDefaultLevelStyles(view);
  const written = React.useRef<Map<RootKey, number> | undefined>(undefined);
  const writtenPreview = React.useRef(preview);
  const writtenScheme = React.useRef(scheme);
  const writtenView = React.useRef(view);

  React.useLayoutEffect(() => {
    if (writtenView.current !== view) {
      written.current = undefined;
      writtenPreview.current = preview;
      writtenScheme.current = scheme;
      writtenView.current = view;
    }
    if (isDocumentView(view)) return;

    const previewChanged = writtenPreview.current !== preview;
    const schemeChanged = writtenScheme.current !== scheme;

    writtenPreview.current = preview;
    writtenScheme.current = scheme;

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
    if (previewChanged || schemeChanged) {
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
      const marker = readListMarkerByKey(view, root, key, scheme);

      if (!marker) continue;
      applyMarker(
        findOwnListMarkerTarget(dom.resolveDOMNode(key), marker.type),
        marker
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
  }, [editor, lastCommit, preview, root, scheme, view]);

  return null;
}

const wrapListNodeChildren: import('../../plugin/PlatePlugin').RenderNodeWrapper<
  typeof BaseListPlugin
> = (props) => {
  const { listStyle, listType } = props.element;

  if (!listType) return undefined;

  return function ListNodeChildrenWrapper(innerProps) {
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
};

wrapListNodeChildren.domSpec = ({ editor, element }) => {
  const { listStyle, listType } = element;

  if (!listType) return [];

  const numbered = listType === 'numbered';
  const marker = editor.plugin(ListPlugin).read.marker(element);
  const ordinal = numbered ? marker?.ordinal : undefined;

  return [
    {
      attrs: {
        'data-list-marker': marker?.label,
        start: ordinal,
      },
      style: {
        listStyleType:
          marker?.cssStyle ??
          (numbered && ordinal === undefined
            ? 'none'
            : (listStyle ?? (numbered ? 'decimal' : 'disc'))),
      },
      tag: numbered ? 'ol' : 'ul',
    },
    { tag: 'li' },
  ];
};

/** Enables support for indented lists with React-specific features. */
export const ListPlugin = toReactPlugin(BaseListPlugin, {
  slots: {
    afterEditable: ListNumberWriter,
    wrapNodeChildren: wrapListNodeChildren,
  },
});
