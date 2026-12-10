import React from 'react';

import {
  type Editor,
  type NodeKey,
  PLUGINS,
  type RootKey,
} from '../../../core';
import {
  type EditorCommit,
  isDocumentView,
  readShownPreview,
  reportEditorLifecycleError,
  subscribeSharedEditorViewState,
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
import { getPlateRuntime } from '../../../internal/plugin/compilePlateModel';
import {
  getPlateRuntimeOwner,
  PLATE_SHELL_CAPABILITY,
  withBuiltInShellAttacher,
} from '../../../internal/plugin/plateRuntime';
import { toReactPlugin } from '../../core';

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

const attachListNumberWriter = (
  view: Editor,
  requestPostCommitFlush: (flush: () => void) => void
): (() => void) => {
  if (isDocumentView(view)) return () => {};
  const list = view.plugin(BaseListPlugin);

  if (!list.installed) return () => {};

  const editor = getPlateRuntimeOwner(view);
  const root = view.read.view.root() ?? 'main';
  const hasAuthored =
    (getPlateRuntime(view).pluginCache.shellCapabilityMask &
      PLATE_SHELL_CAPABILITY.AUTHORED) !==
    0;
  let written: Map<RootKey, number> | undefined;
  let writtenPreview = hasAuthored ? readShownPreview(view) : undefined;
  let writtenScheme = list.store.get().defaultLevelStyles;
  let pendingCommit: EditorCommit | undefined;

  if (writtenPreview !== undefined) {
    const { isContent, snapshot } = view.read((state) => ({
      isContent: state.nodes.isContent,
      snapshot: state.runtime.snapshot(),
    }));

    syncListRootIndex(view, root, snapshot, isContent);
  }
  written = readListRevisions(view);

  const flush = () => {
    const commit = pendingCommit;
    pendingCommit = undefined;

    const preview = hasAuthored ? readShownPreview(view) : undefined;
    const scheme = list.store.get().defaultLevelStyles;
    const previewChanged = writtenPreview !== preview;
    const schemeChanged = writtenScheme !== scheme;

    writtenPreview = preview;
    writtenScheme = scheme;

    if (previewChanged) {
      const { isContent, snapshot } = view.read((state) => ({
        isContent: state.nodes.isContent,
        snapshot: state.runtime.snapshot(),
      }));

      syncListRootIndex(view, root, snapshot, isContent);
    } else if (commit) {
      try {
        applyListCommit(view, commit);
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
    const previous = written;
    const revisions = readListRevisions(view);

    if (!content) return;

    written = revisions;
    if (previewChanged || schemeChanged) {
      rewriteMountedLists(view, content, scheme);

      return;
    }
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
  };

  const stops: Array<() => void> = [
    editor.subscribeCommit((commit) => {
      if (
        commit.changed.hasAny('structure') ||
        commit.changed.hasAny('properties') ||
        commit.changed.has('replace') ||
        (hasAuthored &&
          (commit.changed.has('records') ||
            readShownPreview(view) !== undefined))
      ) {
        pendingCommit = view.read.lastCommit() ?? commit;
        requestPostCommitFlush(flush);
      }
    }),
    list.store.subscribe(() => {
      if (list.store.get().defaultLevelStyles !== writtenScheme) {
        requestPostCommitFlush(flush);
      }
    }),
  ];

  if (hasAuthored) {
    stops.push(
      subscribeSharedEditorViewState(view, 'authored', () => {
        if (readShownPreview(view) !== writtenPreview) {
          requestPostCommitFlush(flush);
        }
      })
    );
  }

  return () => {
    for (const stop of stops) stop();
  };
};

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
export const ListPlugin =
  /* @__PURE__ */
  withBuiltInShellAttacher(
    toReactPlugin(BaseListPlugin, {
      slots: {
        wrapNodeChildren: wrapListNodeChildren,
      },
    }),
    PLATE_SHELL_CAPABILITY.LIST,
    ({ editor, requestPostCommitFlush }) =>
      attachListNumberWriter(editor, requestPostCommitFlush)
  );
