import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

import { definePlugin, getPluginStore, span, visitBlocks } from '../../../core';
import { slotView } from '../../../react/elements';
import type { SlotProps } from '../../../react/plate-view';
import { ListPlugin as CoreListPlugin } from '../../../subpaths/root/base';
import { listMarker } from '../api';
import type { ListPluginOptions } from '../base-list-plugin';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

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

const noopSubscribe = () => () => undefined;

const findOwnListMarkerTarget = (
  host: HTMLElement,
  isNumbered: boolean
): HTMLElement | null => {
  if (host.style.display === 'list-item') return host;
  const candidate = host.querySelector<HTMLElement>(isNumbered ? 'ol' : 'ul');
  return candidate?.closest('[data-editor-node="element"]') === host
    ? candidate
    : null;
};

function ListNumberWriter({ editor, mounted }: SlotProps) {
  const version = useSyncExternalStore(
    (cb) => editor.subscribe(cb),
    () => editor.doc,
    () => editor.doc
  );
  const listStore = getPluginStore(editor, CoreListPlugin);
  const readStyles = () =>
    (listStore.get() as Readonly<{ defaultLevelStyles?: unknown }>)
      .defaultLevelStyles;
  const defaultLevelStyles = useSyncExternalStore(
    listStore.subscribe ?? noopSubscribe,
    readStyles,
    readStyles
  );

  useIsomorphicLayoutEffect(() => {
    void version;
    if (!mounted) return;
    const { root } = mounted;
    visitBlocks(
      editor,
      span(0, editor.doc.size(root), root),
      ({ key, node }) => {
        const { indent, listType } = node as Readonly<{
          indent?: unknown;
          listType?: unknown;
        }>;
        if (typeof listType !== 'string' || listType === 'task') return;
        const local = mounted.view.elementOf(key);
        const target =
          local && findOwnListMarkerTarget(local, listType === 'numbered');
        const marker = target && listMarker(editor, key, root);
        if (!target || !marker) return;
        if (target.tagName === 'OL') {
          if (marker.ordinal === undefined) target.removeAttribute('start');
          else if (target.getAttribute('start') !== String(marker.ordinal)) {
            target.setAttribute('start', String(marker.ordinal));
          }
          const overflow = getListMarkerOverflowPx(marker.label, indent);
          target.style.paddingInlineStart = overflow > 0 ? `${overflow}px` : '';
        }
        if (marker.label) target.setAttribute('data-list-marker', marker.label);
        else target.removeAttribute('data-list-marker');
        target.style.listStyleType = marker.cssStyle;
      }
    );
  }, [defaultLevelStyles, editor, mounted, version]);

  return null;
}

/** React plugin for bulleted, numbered, and checklist blocks. */
export const ListPlugin = definePlugin<ListPluginOptions>({
  build: () => [slotView('afterEditable', ListNumberWriter)],
  key: CoreListPlugin.key,
  requires: [CoreListPlugin],
});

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
} from '../api';
