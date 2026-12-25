import {
  type ReactNode,
  createElement,
  useSyncExternalStore,
  useRef,
} from 'react';

import {
  type ElementNode,
  type Editor as CoreEditor,
  type DocumentValue,
  type Descendant,
  getPluginStore,
  isElementNode,
  childrenGet,
  lastCommitGet,
  nodeKey,
  provide,
  slotFacet,
  toDOMNode,
  valueGet,
} from '../../../core';
import {
  type ListActiveOptions,
  type ListClearOptions,
  type ListContinueOptions,
  type ListInsertOptions,
  type ListInsertProps,
  type ListRestartOptions,
  type ListSetProps,
  type ListToggleOptions,
  type ListUpsertProps,
  listClear,
  listContinue,
  listInsert,
  listIsActive,
  listMarker,
  listOrdinal,
  listRestart,
  listSet,
  listToggle,
  listUpsert,
} from '../../../features/list/api';
import { changedListMarkers } from '../../../features/list/lib/listNumbering.internal';
import { useIsomorphicLayoutEffect } from '../../../react/dom-state';
import type { EditableSiblingProps } from '../../../react/element';
import { nodeViews } from '../../../react/node-views-feature';
import { withReactExtensions } from '../../../react/react-facets';
import { provideViewFeature } from '../../../react/view-features';
import { ListPlugin as CoreListPlugin } from '../../root/base';

const getListMarkerOverflowPx = (
  label: string | undefined,
  indent: unknown
): number => {
  if (!label) return 0;
  const depth = typeof indent === 'number' && indent > 0 ? indent : 1;
  return label.length <= depth * 3
    ? 0
    : Math.ceil((label.length - depth * 3) * 8);
};

const wrapListChildren =
  /*#__PURE__*/
  Object.assign(
    ({ element }: { element: ElementNode }) =>
      element.listType || element.listStyleType ? ListItemWrapper : undefined,
    {
      domSpec: ({
        editor,
        element,
      }: {
        editor: CoreEditor;
        element: ElementNode;
      }) => {
        if (!element.listType && !element.listStyleType) return [];
        const marker = listMarker(editor, element);
        const ordered = element.listType === 'numbered';
        const overflowPx = ordered
          ? getListMarkerOverflowPx(marker?.label, element.indent)
          : 0;
        return [
          {
            tag: ordered ? 'ol' : 'ul',
            attrs: {
              start: marker?.ordinal,
              'data-list-marker': marker?.label,
            },
            style: {
              listStyleType: marker?.cssStyle ?? (ordered ? 'decimal' : 'disc'),
              ...(overflowPx > 0
                ? { paddingInlineStart: `${overflowPx}px` }
                : {}),
            },
          },
          { tag: 'li' },
        ];
      },
    }
  );

function ListItemWrapper({
  children,
  editor,
  element,
}: {
  children: ReactNode;
  editor: CoreEditor;
  element: ElementNode;
}) {
  const [list] = wrapListChildren.domSpec({ editor, element });
  if (!list) return children;
  return createElement(
    list.tag,
    { ...list.attrs, style: list.style },
    createElement('li', null, children)
  );
}

const noopListStoreSubscribe = () => () => undefined;

const findOwnListMarkerTarget = (
  host: HTMLElement,
  isNumbered: boolean
): HTMLElement | null => {
  if (host.style.display === 'list-item') return host;
  const candidate = host.querySelector<HTMLElement>(isNumbered ? 'ol' : 'ul');
  if (!candidate) return null;
  return candidate.closest('[data-editor-node-key]') === host
    ? candidate
    : null;
};

function ListNumberWriter({ editor, editableRef }: EditableSiblingProps) {
  const snapshot = () => editor?.state.version;
  const version = useSyncExternalStore(
    editor?.subscribe ?? noopListStoreSubscribe,
    snapshot,
    snapshot
  );
  const listStore = editor
    ? getPluginStore<{ defaultLevelStyles?: unknown }>(editor, CoreListPlugin)
    : undefined;
  const defaultLevelStyles = useSyncExternalStore(
    listStore?.subscribe ?? noopListStoreSubscribe,
    () => listStore?.get?.()?.defaultLevelStyles,
    () => listStore?.get?.()?.defaultLevelStyles
  );
  const previous = useRef<DocumentValue | undefined>(undefined);
  const previousStyles = useRef<unknown>(defaultLevelStyles);
  const projectedChildren = editor ? childrenGet(editor) : undefined;
  useIsomorphicLayoutEffect(() => {
    const content = editableRef.current;
    const commit = editor ? lastCommitGet(editor) : undefined;
    if (!editor || !content) return;
    const value = valueGet(editor);
    const before = previous.current;
    const stylesChanged = defaultLevelStyles !== previousStyles.current;
    previous.current = value;
    previousStyles.current = defaultLevelStyles;
    if (!before && !stylesChanged) return;
    const dirty =
      !stylesChanged && before?.children === commit?.before.children
        ? changedListMarkers.get(value.children)
        : undefined;
    const write = (node: ElementNode, root?: string) => {
      if (node.listType === 'task') return;
      const key = nodeKey(editor, node, root);
      if (!key) return;
      const host = root ? null : toDOMNode(editor, node);
      const local =
        host && content.contains(host)
          ? host
          : content.querySelector<HTMLElement>(
              `[data-editor-node-key="${key}"][data-editor-node]`
            );
      if (!local) return;
      const target = findOwnListMarkerTarget(
        local,
        node.listType === 'numbered'
      );
      if (!target) return;
      const marker = listMarker(editor, node, root);
      if (!marker) return;
      if (target.tagName === 'OL') {
        if (marker.ordinal === undefined) target.removeAttribute('start');
        else if (target.getAttribute('start') !== String(marker.ordinal)) {
          target.setAttribute('start', String(marker.ordinal));
        }
        const overflowPx = getListMarkerOverflowPx(marker.label, node.indent);
        target.style.paddingInlineStart =
          overflowPx > 0 ? `${overflowPx}px` : '';
      }
      if (marker.label) target.setAttribute('data-list-marker', marker.label);
      else target.removeAttribute('data-list-marker');
      target.style.listStyleType = marker.cssStyle;
    };
    const visit = (nodes: readonly Descendant[], root?: string) => {
      for (const node of nodes) {
        if (isElementNode(node)) {
          if (node.listType) write(node, root);
          visit(node.children, root);
        }
      }
    };
    if (stylesChanged || value.children !== before?.children) {
      if (dirty) dirty.forEach((node) => write(node));
      else visit(value.children);
    }
    for (const [root, nodes] of Object.entries(value.roots ?? {})) {
      if (
        stylesChanged ||
        !before?.roots ||
        !Object.hasOwn(before.roots, root) ||
        nodes !== before.roots[root]
      ) {
        visit(nodes, root);
      }
    }
  }, [version, defaultLevelStyles, editor, editableRef, projectedChildren]);
  return null;
}

/** React plugin for bulleted, numbered, and checklist blocks. */
export const ListPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreListPlugin, () => [
    provideViewFeature(nodeViews()),
    provide(slotFacet, {
      component: ListNumberWriter,
      name: 'afterEditable',
      pluginKey: CoreListPlugin.key,
    }),
    provide(slotFacet, {
      component: wrapListChildren,
      name: 'wrapNodeChildren',
      pluginKey: CoreListPlugin.key,
    }),
  ]);

export {
  type ListActiveOptions,
  type ListClearOptions,
  type ListContinueOptions,
  type ListInsertOptions,
  type ListInsertProps,
  type ListRestartOptions,
  type ListSetProps,
  type ListToggleOptions,
  type ListUpsertProps,
  listClear,
  listContinue,
  listInsert,
  listIsActive,
  listMarker,
  listOrdinal,
  listRestart,
  listSet,
  listToggle,
  listUpsert,
};
