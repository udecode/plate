'use client';

import { userColorOf } from 'platejs/sync';
import * as React from 'react';

export type UserProfile = Readonly<{
  id: string;
  name: string;
  avatarUrl?: string;
}>;

export const aiUser: UserProfile = {
  id: 'ai',
  name: 'AI',
};

export type UserDirectory = Readonly<{
  getUser: (id: string | null | undefined) => UserProfile | undefined;
  getUsers: () => Readonly<Record<string, UserProfile>>;
  mergeUsers: (next: Readonly<Record<string, UserProfile>>) => void;
  writable: boolean;
}>;

const EMPTY_USERS: Readonly<Record<string, UserProfile>> = Object.freeze({});

const FALLBACK_DIRECTORY: UserDirectory = Object.freeze({
  getUser: () => undefined,
  getUsers: () => EMPTY_USERS,
  mergeUsers: () => {},
  writable: false,
});

const UserDirectoryContext =
  React.createContext<UserDirectory>(FALLBACK_DIRECTORY);

export function UserDirectoryProvider({
  children,
  initialUsers,
}: {
  children: React.ReactNode;
  initialUsers?: Readonly<Record<string, UserProfile>>;
}) {
  const [users, setUsers] = React.useState<
    Readonly<Record<string, UserProfile>>
  >(() => (initialUsers ? Object.freeze({ ...initialUsers }) : EMPTY_USERS));

  const mergeUsers = React.useCallback(
    (next: Readonly<Record<string, UserProfile>>) => {
      if (Object.keys(next).length === 0) return;

      setUsers((previous) => Object.freeze({ ...previous, ...next }));
    },
    []
  );

  const directory = React.useMemo<UserDirectory>(
    () =>
      Object.freeze({
        getUser: (id) =>
          id && Object.hasOwn(users, id) ? users[id] : undefined,
        getUsers: () => users,
        mergeUsers,
        writable: true,
      }),
    [mergeUsers, users]
  );

  return (
    <UserDirectoryContext value={directory}>{children}</UserDirectoryContext>
  );
}

export const useUserDirectory = (): UserDirectory =>
  React.useContext(UserDirectoryContext);

// Readable names for the AI authors Plate's own features write as, so an app
// that does not list them still shows a name instead of a raw id.
const AI_AUTHORS: Readonly<Record<string, UserProfile>> = Object.freeze({
  ai: { id: 'ai', name: 'AI' },
  'agent:ai-block': { id: 'agent:ai-block', name: 'AI block' },
  'ai:workspace': { id: 'ai:workspace', name: 'Workspace AI' },
});

/** Whether an author id names an AI agent rather than a person. */
export const isAIAuthorId = (id: string | null | undefined) =>
  !!id && (id === 'ai' || id.startsWith('ai:') || id.startsWith('agent:'));

/** Up to two uppercase initials for a display name, or `?` when empty. */
export function getUserInitials(name: string | null | undefined): string {
  const trimmed = name?.trim();
  if (!trimmed) return '?';
  const initials = trimmed
    .split(/[\s@._-]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return initials || '?';
}

export const useUser = (
  id: string | null | undefined
): UserProfile | undefined =>
  useUserDirectory().getUser(id) ??
  (id && Object.hasOwn(AI_AUTHORS, id) ? AI_AUTHORS[id] : undefined);

/** Per-author avatar tint and ink from the shared `--editor-suggestion-*` palette. */
export function getAuthorAvatarStyle(
  authorId: string | null | undefined,
  currentUserId?: string
): React.CSSProperties | undefined {
  if (!authorId) return undefined;
  const slot =
    authorId === 'ai'
      ? 6
      : authorId.startsWith('agent:')
        ? 0
        : userColorOf(authorId, { self: currentUserId });
  const token = `var(--editor-suggestion-${slot + 1}, var(--foreground))`;

  return {
    backgroundColor: `color-mix(in oklab, ${token} 18%, transparent)`,
    color: token,
  };
}
