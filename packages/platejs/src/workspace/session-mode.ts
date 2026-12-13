/** Active workspace persistence mode for a client runtime. */
export type WorkspaceSessionMode = 'cloud' | 'guest';

/** Structural query-client surface accepted by `createWorkspaceSessionModeController`. */
export type WorkspaceSessionQueryClientLike = Readonly<{
  getQueryData?: <TData = unknown>(
    queryKey: readonly unknown[]
  ) => TData | undefined;
  setQueryData?: <TData = unknown>(
    queryKey: readonly unknown[],
    data: TData
  ) => unknown;
  setQueryDefaults?: (
    queryKey: readonly unknown[],
    options: Readonly<{ gcTime?: number; staleTime?: number }>
  ) => void;
}>;

/** Options configuring `createWorkspaceSessionModeController`. */
export type WorkspaceSessionModeControllerOptions = Readonly<{
  defaultMode?: WorkspaceSessionMode;
  modeQueryKey?: readonly unknown[];
  readFallbackMode?: (
    client: WorkspaceSessionQueryClientLike
  ) => WorkspaceSessionMode | undefined;
}>;

/** Non-evictable WeakMap-backed controller tracking cloud vs guest session mode and embed state. */
export type WorkspaceSessionModeController = Readonly<{
  clear: (client: object) => void;
  getMode: (client: WorkspaceSessionQueryClientLike) => WorkspaceSessionMode;
  isEmbeddedWindow: () => boolean;
  isGuest: (client: WorkspaceSessionQueryClientLike) => boolean;
  resetEmbeddedWindow: () => void;
  setGuest: (client: WorkspaceSessionQueryClientLike, isGuest: boolean) => void;
  setMode: (
    client: WorkspaceSessionQueryClientLike,
    mode: WorkspaceSessionMode
  ) => void;
}>;

const isEmbedScalar = (value: unknown): boolean =>
  value === true || value === 1 || value === '1' || value === 'true';

/**
 * Returns `true` when a query string (`?embed=1` / `?iframe=true`),
 * `URLSearchParams`, or parsed search record requests embedded mode.
 */
export const isWorkspaceEmbed = (
  value:
    | Readonly<Record<string, unknown>>
    | URLSearchParams
    | string
    | null
    | undefined
): boolean => {
  if (!value) return false;

  if (typeof value === 'string') {
    const params = new URLSearchParams(
      value.startsWith('?') ? value.slice(1) : value
    );

    return (
      isEmbedScalar(params.get('embed')) || isEmbedScalar(params.get('iframe'))
    );
  }

  if (value instanceof URLSearchParams) {
    return (
      isEmbedScalar(value.get('embed')) || isEmbedScalar(value.get('iframe'))
    );
  }

  return isEmbedScalar(value.embed) || isEmbedScalar(value.iframe);
};

const parseCachedSessionMode = (
  value: unknown
): WorkspaceSessionMode | undefined => {
  if (typeof value === 'boolean') {
    return value ? 'guest' : 'cloud';
  }
  if (value === 'cloud' || value === 'guest') {
    return value;
  }

  return undefined;
};

/**
 * Tracks workspace `'cloud' | 'guest'` session mode in a per-client `WeakMap`
 * so query-cache `gcTime` eviction on unsubscribed cache keys can never flip an
 * active signed-in session into guest mode, while mirroring to an optional
 * query key for SSR dehydration and latching embedded-iframe detection.
 */
export const createWorkspaceSessionModeController = ({
  defaultMode = 'guest',
  modeQueryKey,
  readFallbackMode,
}: WorkspaceSessionModeControllerOptions = {}): WorkspaceSessionModeController => {
  const modes = new WeakMap<object, WorkspaceSessionMode>();
  let latchedEmbeddedWindow = false;

  const setMode = (
    client: WorkspaceSessionQueryClientLike,
    mode: WorkspaceSessionMode
  ): void => {
    modes.set(client, mode);

    if (modeQueryKey) {
      client.setQueryDefaults?.(modeQueryKey, {
        gcTime: Number.POSITIVE_INFINITY,
        staleTime: Number.POSITIVE_INFINITY,
      });
      client.setQueryData?.(modeQueryKey, mode === 'guest');
    }
  };

  const getMode = (
    client: WorkspaceSessionQueryClientLike
  ): WorkspaceSessionMode => {
    const tracked = modes.get(client);
    if (tracked !== undefined) return tracked;

    if (modeQueryKey && client.getQueryData) {
      const cached = parseCachedSessionMode(client.getQueryData(modeQueryKey));
      if (cached !== undefined) {
        modes.set(client, cached);
        return cached;
      }
    }

    if (readFallbackMode) {
      const fallback = readFallbackMode(client);
      if (fallback !== undefined) {
        modes.set(client, fallback);
        return fallback;
      }
    }

    return defaultMode;
  };

  const isEmbeddedWindow = (): boolean => {
    if (typeof window === 'undefined') return false;
    if (latchedEmbeddedWindow) return true;

    const inFrame = (() => {
      try {
        return window.parent !== window;
      } catch {
        return true;
      }
    })();

    if (inFrame || isWorkspaceEmbed(window.location.search)) {
      latchedEmbeddedWindow = true;
      return true;
    }

    return false;
  };

  return {
    clear: (client) => {
      modes.delete(client);
    },
    getMode,
    isEmbeddedWindow,
    isGuest: (client) => getMode(client) === 'guest',
    resetEmbeddedWindow: () => {
      latchedEmbeddedWindow = false;
    },
    setGuest: (client, isGuest) => {
      setMode(client, isGuest ? 'guest' : 'cloud');
    },
    setMode,
  };
};
