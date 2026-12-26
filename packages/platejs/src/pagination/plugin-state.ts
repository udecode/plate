import { type Editor, hasPlugin } from '../core';
import { NOOP, type PaginationState } from './flow-types';
import { DEFAULT_PAGE_GAP, DEFAULT_PAGE_SETTINGS } from './page-settings';
import {
  getPaginationStore,
  paginationGetEnabled,
  paginationGetPage,
  paginationGetPageGap,
} from './plugin-base';

export function readPaginationPluginState(
  editor: Editor | null
): PaginationState {
  if (!editor || !hasPlugin(editor, 'pagination')) {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
  return {
    enabled: paginationGetEnabled(editor),
    page: paginationGetPage(editor),
    pageGap: paginationGetPageGap(editor),
  };
}

export function subscribePaginationPluginStore(
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  const unsubStore = hasPlugin(editor, 'pagination')
    ? getPaginationStore(editor).subscribe(() => listener())
    : null;
  const unsubCommit = editor.subscribe((commit) => {
    if (commit.changed.hasAny('state', 'records', 'configuration')) {
      listener();
    }
  });
  return () => {
    unsubStore?.();
    unsubCommit();
  };
}
