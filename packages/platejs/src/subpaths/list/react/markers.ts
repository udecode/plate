import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

import { allBlocks, definePlugin, getPluginStore } from '../../../core';
import { resolveDOMNode } from '../../../dom';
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
import type { ListPluginOptions } from '../../../features/list/base-list-plugin';
import { slotView } from '../../../react/elements';
import type { SlotProps } from '../../../react/plate-view';
import { ListPlugin as CoreListPlugin } from '../../root/base';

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
  if (!candidate) return null;
  return candidate.closest('[data-editor-node-key]') === host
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
  const defaultLevelStyles = useSyncExternalStore(
    listStore.subscribe ?? noopSubscribe,
    () =>
      (listStore.get() as Readonly<{ defaultLevelStyles?: unknown }>)
        .defaultLevelStyles,
    () =>
      (listStore.get() as Readonly<{ defaultLevelStyles?: unknown }>)
        .defaultLevelStyles
  );

  useIsomorphicLayoutEffect(() => {
    void version;
    const content = mounted?.host ?? null;
    if (!content) return;
    const root = mounted?.root;
    const blocks = allBlocks(editor, root);
    for (const block of blocks) {
      const { node } = block;
      const { listType } = node as Readonly<{ listType?: unknown }>;
      if (typeof listType !== 'string' || listType === 'task') continue;
      const local =
        content.querySelector<HTMLElement>(
          `[data-editor-node-key="${block.key.replaceAll('"', '\\"')}"]`
        ) ?? resolveDOMNode(editor, block.key);
      if (!local || !content.contains(local)) continue;
      const target = findOwnListMarkerTarget(local, listType === 'numbered');
      if (!target) continue;
      const marker = listMarker(editor, block.key, root);
      if (!marker) continue;
      if (target.tagName === 'OL') {
        if (marker.ordinal === undefined) target.removeAttribute('start');
        else if (target.getAttribute('start') !== String(marker.ordinal)) {
          target.setAttribute('start', String(marker.ordinal));
        }
        const overflowPx = getListMarkerOverflowPx(
          marker.label,
          (node as Readonly<{ indent?: unknown }>).indent
        );
        target.style.paddingInlineStart =
          overflowPx > 0 ? `${overflowPx}px` : '';
      }
      if (marker.label) target.setAttribute('data-list-marker', marker.label);
      else target.removeAttribute('data-list-marker');
      target.style.listStyleType = marker.cssStyle;
    }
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
};
