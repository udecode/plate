import type { Editor } from '../../../core';
import { DEFAULT_PAGE_GAP, DEFAULT_PAGE_SETTINGS } from '../../../pagination';
import { ReactPaginationBase } from './plugin-base';
import { NOOP, type PaginationState } from './types';

export function readPaginationPluginState(
  editor: Editor | null
): PaginationState {
  if (!editor) {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
  try {
    const { api } = editor.use(ReactPaginationBase);
    return {
      enabled: api.getEnabled(),
      page: api.getPage(),
      pageGap: api.getPageGap(),
    };
  } catch {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
}

export function subscribePaginationPluginStore(
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  let unsubStore: (() => void) | null = null;
  try {
    const access = editor.plugin(ReactPaginationBase);
    if (typeof access?.store?.subscribe === 'function') {
      unsubStore = access.store.subscribe(() => listener());
    }
  } catch {
    // Plugin not installed on editor; fall back to commit listener on records/state.
  }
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
