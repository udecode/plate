import { useCallback, useMemo, useState } from 'react';

import {
  type AuthoredChangeGroup,
  type AuthoredGroupQuery,
  AuthoredPlugin,
  type SuggestionRecord,
} from '../../../authored';
import { toReactPlugin, useEditorSelector } from '../../react';

export const AuthoredReactPlugin = toReactPlugin(AuthoredPlugin);

export function useActiveAuthored(): Readonly<{
  activeId: string | null;
  setActiveId: (next: string | null) => void;
}> {
  const [activeId, setActiveIdState] = useState<string | null>(null);
  const setActiveId = useCallback((next: string | null) => {
    setActiveIdState(next);
  }, []);
  return useMemo(() => ({ activeId, setActiveId }), [activeId, setActiveId]);
}

export function useAuthoredGroups(
  query?: AuthoredGroupQuery
): readonly AuthoredChangeGroup[] {
  const authorFilter = query?.authorId;
  return useEditorSelector((ed) => {
    const recs = ed.read.records().suggestions;
    if (!recs) return [];
    const list = Object.values(recs) as SuggestionRecord[];
    const filtered = authorFilter
      ? list.filter((s) => s.authorId === authorFilter)
      : list;
    return filtered.map((s): AuthoredChangeGroup => ({
      authorId: s.authorId,
      changeCount: 1,
      createdAt: s.createdAt,
      id: s.id,
      revision: 1,
    }));
  });
}
