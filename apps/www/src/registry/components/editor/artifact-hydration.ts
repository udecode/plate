import type { DocumentJSON } from 'platejs';
import {
  type AgentPermissionTier,
  type ArtifactCheckpoint,
  canonicalizeWorkspaceJson,
  resolvePermissionTier,
} from 'platejs/agent/artifacts';

import type {
  AgentWorkspaceArtifact,
  AgentWorkspaceMessage,
  CheckpointHistory,
  EditorApplicationSchema,
} from './agent-workspace-types';
import {
  createBrowserLruCache,
  formatSchemaCacheKey,
  isBlankArtifactDocument,
  parseArtifactDocumentJson,
} from './artifact-storage-cache';

export type CachedWorkspaceVersion = Readonly<{
  checkpoints?: readonly ArtifactCheckpoint[];
  version: number;
}>;

export type ArtifactHydrationSaved = Readonly<{
  checkpoints?: readonly ArtifactCheckpoint[];
  document?: DocumentJSON;
  version: number;
}>;

/**
 * Explicit hydration lifecycle per artifact. A `cached-preview` entry renders
 * cached metadata immediately without claiming server confirmation.
 */
export type ArtifactHydrationState =
  | Readonly<{ dirty: boolean; kind: 'idle'; revision: number }>
  | Readonly<{
      cachedVersion?: number;
      dirty: boolean;
      kind: 'cached-preview';
      revision: number;
    }>
  | Readonly<{
      cachedVersion?: number;
      dirty: boolean;
      kind: 'syncing';
      revision: number;
    }>
  | Readonly<{
      dirty: boolean;
      kind: 'confirmed';
      revision: number;
      version?: number;
    }>
  | Readonly<{
      dirty: boolean;
      kind: 'stale-write';
      rejectedVersion: number;
      revision: number;
      version: number;
    }>;

export type ArtifactHydrationMap = Readonly<
  Record<string, ArtifactHydrationState>
>;

export type ArtifactHydrationEvent =
  | Readonly<{
      artifacts: ReadonlyArray<Readonly<{ id: string }>>;
      cacheScope?: string;
      hasLoader: boolean;
      type: 'scope-reset';
    }>
  | Readonly<{ artifactId: string; type: 'start-sync' }>
  | Readonly<{ artifactId: string; type: 'mark-dirty' }>
  | Readonly<{ artifactId: string; type: 'load-failed' }>
  | Readonly<{
      artifactId: string;
      hydratedDocument: boolean;
      saved: ArtifactHydrationSaved | null;
      type: 'load-settled';
    }>
  | Readonly<{
      allowDowngrade?: boolean;
      artifactId: string;
      saved: ArtifactHydrationSaved;
      type: 'persist-saved';
    }>;

const MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES = 20;
const MAX_WORKSPACE_SNAPSHOT_CACHE_BYTES = 524_288;
const MAX_WORKSPACE_VERSION_CACHE_BYTES = 131_072;
const MAX_WORKSPACE_VERSION_INLINE_DOC_BYTES = 65_536;

export const cloneDocumentJson = (value: DocumentJSON): DocumentJSON => {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as DocumentJSON;
  }
};

const cloneWorkspaceSnapshot = (value: DocumentJSON): DocumentJSON | null => {
  if (isBlankArtifactDocument(value)) return null;
  const raw: DocumentJSON = {
    children: value.children,
    ...(value.records && Object.keys(value.records).length > 0
      ? { records: value.records }
      : {}),
    ...(value.roots && Object.keys(value.roots).length > 0
      ? { roots: value.roots }
      : {}),
  };
  try {
    return JSON.parse(JSON.stringify(raw)) as DocumentJSON;
  } catch {
    return null;
  }
};

const workspaceSnapshotCache = createBrowserLruCache<DocumentJSON>({
  clone: (value) => cloneWorkspaceSnapshot(value) ?? value,
  indexKey: 'artifact-workspace-snapshot:v1:index',
  maxBytes: MAX_WORKSPACE_SNAPSHOT_CACHE_BYTES,
  maxEntries: MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES,
  parse: (raw) => {
    const parsed = parseArtifactDocumentJson(raw);
    return parsed ? cloneWorkspaceSnapshot(parsed) : null;
  },
  prefix: 'artifact-workspace-snapshot:v1:',
});

/** Reads a previously synced workspace artifact snapshot from the bounded local LRU cache. */
export const readCachedWorkspaceArtifact = (
  cacheScope: string | undefined,
  artifactId: string,
  schema?: EditorApplicationSchema
): DocumentJSON | undefined => {
  if (!cacheScope) return undefined;
  return workspaceSnapshotCache.get(
    formatSchemaCacheKey(`${cacheScope}:${artifactId}`, schema)
  );
};

/** Persists a synced workspace artifact snapshot (blocks, authored records, design tokens) in a bounded LRU cache. */
export const writeCachedWorkspaceArtifact = (
  cacheScope: string | undefined,
  artifactId: string,
  schema: EditorApplicationSchema | undefined,
  value: DocumentJSON
) => {
  if (!cacheScope) return;
  const snapshot = cloneWorkspaceSnapshot(value);
  if (!snapshot) return;
  workspaceSnapshotCache.set(
    formatSchemaCacheKey(`${cacheScope}:${artifactId}`, schema),
    snapshot
  );
};

const isValidCachedCheckpoint = (
  value: unknown
): value is ArtifactCheckpoint => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.artifactId === 'string' &&
    typeof item.id === 'string' &&
    typeof item.label === 'string' &&
    typeof item.version === 'number' &&
    Number.isInteger(item.version) &&
    item.version > 0
  );
};

const parseCachedWorkspaceVersion = (
  raw: string
): CachedWorkspaceVersion | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.version !== 'number' ||
      !Number.isInteger(obj.version) ||
      obj.version <= 0
    ) {
      return null;
    }
    const checkpoints = Array.isArray(obj.checkpoints)
      ? obj.checkpoints.filter(isValidCachedCheckpoint)
      : undefined;
    return {
      ...(checkpoints && checkpoints.length > 0 ? { checkpoints } : {}),
      version: obj.version,
    };
  } catch {
    return null;
  }
};

const workspaceVersionCache = createBrowserLruCache<CachedWorkspaceVersion>({
  clone: (value) => value,
  indexKey: 'artifact-workspace-version:v1:index',
  maxBytes: MAX_WORKSPACE_VERSION_CACHE_BYTES,
  maxEntries: MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES,
  parse: parseCachedWorkspaceVersion,
  prefix: 'artifact-workspace-version:v1:',
  serialize: (value) => {
    const serialized = JSON.stringify(value);
    if (
      serialized.length > MAX_WORKSPACE_VERSION_INLINE_DOC_BYTES &&
      value.checkpoints?.length
    ) {
      return JSON.stringify({
        checkpoints: value.checkpoints.map((cp) => ({
          ...cp,
          documentJson: '',
        })),
        version: value.version,
      });
    }
    return serialized;
  },
});

/** Reads the last cached version/checkpoints for an artifact from the bounded local LRU cache. */
export const readCachedWorkspaceVersion = (
  cacheScope: string | undefined,
  artifactId: string
): CachedWorkspaceVersion | undefined => {
  if (!cacheScope) return undefined;
  return workspaceVersionCache.get(`${cacheScope}:${artifactId}`);
};

/** Persists the last server-confirmed version/checkpoints in a bounded LRU cache. */
export const writeCachedWorkspaceVersion = (
  cacheScope: string | undefined,
  artifactId: string,
  value: CachedWorkspaceVersion
) => {
  if (!cacheScope || !Number.isInteger(value.version) || value.version <= 0) {
    return;
  }
  workspaceVersionCache.set(`${cacheScope}:${artifactId}`, {
    ...(value.checkpoints?.length ? { checkpoints: value.checkpoints } : {}),
    version: value.version,
  });
};

const DEFAULT_IDLE: ArtifactHydrationState = {
  dirty: false,
  kind: 'idle',
  revision: 0,
};

/** Builds initial per-artifact hydration states; cached entries start in `'cached-preview'`, never `'confirmed'`. */
export const createInitialHydrationMap = (
  artifacts: ReadonlyArray<Readonly<{ id: string }>>,
  options: Readonly<{ cacheScope?: string; hasLoader: boolean }>
): ArtifactHydrationMap => {
  const map: Record<string, ArtifactHydrationState> = {};
  for (const item of artifacts) {
    if (!options.hasLoader) {
      map[item.id] = { dirty: false, kind: 'confirmed', revision: 0 };
      continue;
    }
    const cached = readCachedWorkspaceVersion(options.cacheScope, item.id);
    map[item.id] = cached
      ? {
          cachedVersion: cached.version,
          dirty: false,
          kind: 'cached-preview',
          revision: 0,
        }
      : DEFAULT_IDLE;
  }
  return map;
};

/** True only once the server (or a local non-loaded workspace) has confirmed the artifact version. */
export const isArtifactVersionConfirmed = (
  state: ArtifactHydrationState | undefined
): boolean => state?.kind === 'confirmed' || state?.kind === 'stale-write';

/** Returns the server-confirmed version when settled, or `undefined` while unconfirmed. */
export const getConfirmedArtifactVersion = (
  state: ArtifactHydrationState | undefined
): number | undefined =>
  state?.kind === 'confirmed' || state?.kind === 'stale-write'
    ? state.version
    : undefined;

/** Returns the best known version for optimistic writes and display. */
export const getHydrationDisplayVersion = (
  state: ArtifactHydrationState | undefined
): number | undefined => {
  if (!state) return undefined;
  if (state.kind === 'confirmed' || state.kind === 'stale-write') {
    return state.version;
  }
  if (state.kind === 'cached-preview' || state.kind === 'syncing') {
    return state.cachedVersion;
  }
  return undefined;
};

export const getArtifactHydratedRevision = (
  state: ArtifactHydrationState | undefined
): number => state?.revision ?? 0;

export const isArtifactHydrationDirty = (
  state: ArtifactHydrationState | undefined
): boolean => state?.dirty ?? false;

/** Pure reducer driving artifact hydration transitions. */
export const reduceArtifactHydration = (
  map: ArtifactHydrationMap,
  event: ArtifactHydrationEvent
): ArtifactHydrationMap => {
  if (event.type === 'scope-reset') {
    return createInitialHydrationMap(event.artifacts, {
      cacheScope: event.cacheScope,
      hasLoader: event.hasLoader,
    });
  }

  const current = map[event.artifactId] ?? DEFAULT_IDLE;

  switch (event.type) {
    case 'start-sync': {
      if (current.kind === 'confirmed' || current.kind === 'stale-write') {
        return map;
      }
      if (current.kind === 'syncing') return map;
      return {
        ...map,
        [event.artifactId]: {
          ...(current.kind === 'cached-preview' &&
          current.cachedVersion !== undefined
            ? { cachedVersion: current.cachedVersion }
            : {}),
          dirty: current.dirty,
          kind: 'syncing',
          revision: current.revision,
        },
      };
    }

    case 'mark-dirty': {
      if (current.dirty) return map;
      return {
        ...map,
        [event.artifactId]: { ...current, dirty: true },
      };
    }

    case 'load-failed': {
      if (current.kind === 'confirmed' || current.kind === 'stale-write') {
        return map;
      }
      const fallbackVersion =
        current.kind === 'cached-preview' || current.kind === 'syncing'
          ? current.cachedVersion
          : undefined;
      return {
        ...map,
        [event.artifactId]: {
          dirty: current.dirty,
          kind: 'confirmed',
          revision: current.revision,
          ...(fallbackVersion !== undefined
            ? { version: fallbackVersion }
            : {}),
        },
      };
    }

    case 'load-settled': {
      const confirmedVersion = getConfirmedArtifactVersion(current);
      if (!event.saved) {
        return {
          ...map,
          [event.artifactId]: {
            dirty: current.dirty,
            kind: 'confirmed',
            revision: current.revision,
            ...(confirmedVersion !== undefined
              ? { version: confirmedVersion }
              : {}),
          },
        };
      }
      if (
        confirmedVersion !== undefined &&
        event.saved.version < confirmedVersion
      ) {
        return {
          ...map,
          [event.artifactId]: {
            dirty: current.dirty,
            kind: 'stale-write',
            rejectedVersion: event.saved.version,
            revision: current.revision,
            version: confirmedVersion,
          },
        };
      }
      return {
        ...map,
        [event.artifactId]: {
          dirty: current.dirty,
          kind: 'confirmed',
          revision: event.hydratedDocument
            ? current.revision + 1
            : current.revision,
          version: event.saved.version,
        },
      };
    }

    case 'persist-saved': {
      const confirmedVersion = getConfirmedArtifactVersion(current);
      if (
        !event.allowDowngrade &&
        confirmedVersion !== undefined &&
        event.saved.version < confirmedVersion
      ) {
        return {
          ...map,
          [event.artifactId]: {
            dirty: current.dirty,
            kind: 'stale-write',
            rejectedVersion: event.saved.version,
            revision: current.revision,
            version: confirmedVersion,
          },
        };
      }
      return {
        ...map,
        [event.artifactId]: {
          dirty: current.dirty,
          kind: 'confirmed',
          revision: current.revision,
          version: event.saved.version,
        },
      };
    }
    default: {
      return map;
    }
  }
};

/** Serializes async persistence calls per artifact id so expected versions stay monotonic. */
export function createSerializedPersistQueue() {
  const queues = new Map<string, Promise<unknown>>();
  return {
    enqueue: <T>(artifactId: string, run: () => Promise<T>): Promise<T> => {
      const previous = queues.get(artifactId) ?? Promise.resolve();
      const next = previous.catch(() => null).then(run);
      queues.set(artifactId, next);
      return next;
    },
    reset: () => {
      queues.clear();
    },
  };
}

export const buildInitialWorkspaceDocs = (
  artifacts: readonly AgentWorkspaceArtifact[],
  cacheScope: string | undefined,
  schema: EditorApplicationSchema | undefined
): Readonly<Record<string, DocumentJSON>> =>
  Object.fromEntries(
    artifacts.map((item) => [
      item.id,
      readCachedWorkspaceArtifact(cacheScope, item.id, schema) ?? item.document,
    ])
  );

export const buildInitialWorkspaceHistory = (
  artifacts: readonly AgentWorkspaceArtifact[],
  docs: Readonly<Record<string, DocumentJSON>>,
  options: Readonly<{
    cacheScope?: string;
    cap: AgentPermissionTier;
    defaultTier: AgentPermissionTier;
    hasLoader: boolean;
    userId: string;
  }>
): CheckpointHistory => {
  const permissionTier = resolvePermissionTier(
    options.defaultTier,
    options.cap
  ).effective;
  const seeded = artifacts.flatMap((item) => {
    const cachedVersion = options.hasLoader
      ? readCachedWorkspaceVersion(options.cacheScope, item.id)
      : undefined;
    const itemDoc = docs[item.id] ?? item.document;
    if (cachedVersion?.checkpoints?.length) {
      const lastIdx = cachedVersion.checkpoints.length - 1;
      return cachedVersion.checkpoints.map((cp, idx) => ({
        checkpoint: cp,
        document:
          parseArtifactDocumentJson(cp.documentJson) ??
          (idx === lastIdx ? itemDoc : item.document),
      }));
    }
    if (cachedVersion) {
      return [
        {
          checkpoint: {
            artifactId: item.id,
            authorId: options.userId,
            createdAt: item.updatedAt,
            documentJson: canonicalizeWorkspaceJson(itemDoc),
            id: `${item.id}:turn-0`,
            label: 'Turn 0',
            permissionTier,
            turnIndex: 0,
            version: cachedVersion.version,
          },
          document: itemDoc,
        },
      ];
    }
    return item.initialCheckpoints?.length
      ? item.initialCheckpoints.map((seed, index) => ({
          checkpoint: {
            artifactId: item.id,
            authorId: options.userId,
            bookmarked: seed.bookmarked,
            createdAt: seed.createdAt ?? item.updatedAt,
            documentJson: canonicalizeWorkspaceJson(seed.document),
            id: `${item.id}:turn-${index}`,
            label: seed.label,
            parentCheckpointId:
              index > 0 ? `${item.id}:turn-${index - 1}` : undefined,
            permissionTier,
            turnIndex: Math.max(index, seed.version - 1),
            version: seed.version,
          },
          document: seed.document,
        }))
      : [
          {
            checkpoint: {
              artifactId: item.id,
              authorId: options.userId,
              createdAt: item.updatedAt,
              documentJson: canonicalizeWorkspaceJson(item.document),
              id: `${item.id}:turn-0`,
              label: 'Turn 0',
              permissionTier,
              turnIndex: 0,
              version: item.version,
            },
            document: item.document,
          },
        ];
  });

  return {
    checkpoints: seeded.map((entry) => entry.checkpoint),
    snapshots: Object.fromEntries(
      seeded.map((entry) => [entry.checkpoint.id, entry.document])
    ),
  };
};

export const mergeHydratedWorkspaceHistory = (
  history: CheckpointHistory,
  artifactId: string,
  saved: ArtifactHydrationSaved
): CheckpointHistory => {
  if (saved.checkpoints?.length) {
    const nextSnapshots: Record<string, DocumentJSON> = {};
    let maxSavedVersion = 0;
    for (const entry of saved.checkpoints) {
      if (entry.version > maxSavedVersion) maxSavedVersion = entry.version;
      const parsed = parseArtifactDocumentJson(entry.documentJson);
      if (parsed) nextSnapshots[entry.id] = parsed;
    }
    const pendingLocal = history.checkpoints.filter(
      (item) => item.artifactId === artifactId && item.version > maxSavedVersion
    );
    return {
      checkpoints: [
        ...history.checkpoints.filter((item) => item.artifactId !== artifactId),
        ...saved.checkpoints,
        ...pendingLocal,
      ],
      snapshots: { ...history.snapshots, ...nextSnapshots },
    };
  }
  if (saved.version > 0) {
    const latest = [...history.checkpoints]
      .reverse()
      .find((item) => item.artifactId === artifactId);
    if (latest && latest.version !== saved.version) {
      return {
        ...history,
        checkpoints: history.checkpoints.map((item) =>
          item.id === latest.id ? { ...item, version: saved.version } : item
        ),
      };
    }
  }
  return history;
};

/**
 * Links hydrated or persisted edit-turn messages to their matching checkpoints
 * and remaps local checkpoint ids to server-confirmed checkpoint ids.
 */
export const reconcileMessageCheckpoints = (
  messages: readonly AgentWorkspaceMessage[],
  checkpoints: readonly ArtifactCheckpoint[],
  previousCheckpoints?: readonly ArtifactCheckpoint[]
): readonly AgentWorkspaceMessage[] => {
  if (messages.length === 0 || checkpoints.length === 0) return messages;
  const byId = new Map(checkpoints.map((cp) => [cp.id, cp]));
  const prevById = previousCheckpoints
    ? new Map(previousCheckpoints.map((cp) => [cp.id, cp]))
    : null;
  const turnCheckpointsByArtifact = new Map<string, ArtifactCheckpoint[]>();
  for (const cp of checkpoints) {
    if (cp.version > 1 && !cp.targetCheckpointId && cp.label !== 'Turn 0') {
      const list = turnCheckpointsByArtifact.get(cp.artifactId) ?? [];
      list.push(cp);
      turnCheckpointsByArtifact.set(cp.artifactId, list);
    }
  }
  const usedByArtifact = new Map<string, number>();
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== 'agent') return message;
    const artifactId = message.turn?.artifactId;
    const currentId = message.checkpointId;
    if (currentId && byId.has(currentId)) {
      if (artifactId) {
        usedByArtifact.set(
          artifactId,
          (usedByArtifact.get(artifactId) ?? 0) + 1
        );
      }
      return message;
    }
    if (currentId && prevById) {
      const prevCp = prevById.get(currentId);
      if (prevCp) {
        const remapped = checkpoints.find(
          (cp) =>
            cp.artifactId === prevCp.artifactId && cp.version === prevCp.version
        );
        if (remapped) {
          if (artifactId) {
            usedByArtifact.set(
              artifactId,
              (usedByArtifact.get(artifactId) ?? 0) + 1
            );
          }
          changed = true;
          return { ...message, checkpointId: remapped.id };
        }
      }
    }
    if (!artifactId) return message;
    const targetVersion = message.turn?.checkpointVersion;
    if (targetVersion !== undefined) {
      const byVersion = checkpoints.find(
        (cp) => cp.artifactId === artifactId && cp.version === targetVersion
      );
      if (byVersion) {
        usedByArtifact.set(
          artifactId,
          (usedByArtifact.get(artifactId) ?? 0) + 1
        );
        if (byVersion.id === currentId) return message;
        changed = true;
        return { ...message, checkpointId: byVersion.id };
      }
      return message;
    }
    const ordinal = usedByArtifact.get(artifactId) ?? 0;
    usedByArtifact.set(artifactId, ordinal + 1);
    const matched = turnCheckpointsByArtifact.get(artifactId)?.[ordinal];
    if (!matched || matched.id === currentId) return message;
    changed = true;
    return { ...message, checkpointId: matched.id };
  });
  return changed ? next : messages;
};

export const resolveHydratedWorkspaceDocument = (
  saved: ArtifactHydrationSaved,
  currentDoc: DocumentJSON | undefined,
  initialDoc: DocumentJSON | undefined,
  hydration: ArtifactHydrationState | undefined
): DocumentJSON | null => {
  if (
    !saved.document ||
    isBlankArtifactDocument(saved.document) ||
    isArtifactHydrationDirty(hydration)
  ) {
    return null;
  }
  const currentCanon = currentDoc ? canonicalizeWorkspaceJson(currentDoc) : '';
  const initialCanon = initialDoc ? canonicalizeWorkspaceJson(initialDoc) : '';
  const savedCanon = canonicalizeWorkspaceJson(saved.document);
  if (
    (isBlankArtifactDocument(currentDoc) || currentCanon === initialCanon) &&
    savedCanon !== currentCanon
  ) {
    return structuredClone(saved.document);
  }
  return null;
};

export type DocDiffBaseOption = Readonly<{
  description?: string;
  document: DocumentJSON;
  id: string;
  label: string;
}>;

const canonicalDocContent = (doc: DocumentJSON): string =>
  canonicalizeWorkspaceJson({
    children: doc.children,
    ...(doc.roots && Object.keys(doc.roots).length > 0
      ? { roots: doc.roots }
      : {}),
  });

export const buildDocDiffBaseOptions = ({
  acceptedBaseline,
  activeCheckpoints,
  liveCheckpoint,
  proposedCheckpointIds,
  proposedLive,
  snapshots,
}: Readonly<{
  acceptedBaseline: DocumentJSON | undefined;
  activeCheckpoints: readonly ArtifactCheckpoint[];
  liveCheckpoint: ArtifactCheckpoint | undefined;
  proposedCheckpointIds: ReadonlySet<string>;
  proposedLive: DocumentJSON | undefined;
  snapshots: Readonly<Record<string, DocumentJSON>>;
}>): readonly DocDiffBaseOption[] => {
  const liveCheckpointSnapshot = liveCheckpoint
    ? snapshots[liveCheckpoint.id]
    : undefined;
  const hasPendingProposal = proposedCheckpointIds.size > 0;
  const referenceDoc = liveCheckpointSnapshot ?? acceptedBaseline;
  const hasCurrentChanges = Boolean(
    acceptedBaseline &&
    proposedLive &&
    (hasPendingProposal ||
      (referenceDoc &&
        canonicalDocContent(proposedLive) !==
          canonicalDocContent(referenceDoc)))
  );
  const earlierBaseOptions: DocDiffBaseOption[] = [...activeCheckpoints]
    .reverse()
    .flatMap((cp) => {
      if (cp.id === liveCheckpoint?.id || proposedCheckpointIds.has(cp.id)) {
        return [];
      }
      const snapshot = snapshots[cp.id];
      if (!snapshot) return [];
      return [
        {
          description: cp.label,
          document: snapshot,
          id: cp.id,
          label: `v${cp.version}`,
        },
      ];
    });
  const baseDocument = hasPendingProposal
    ? acceptedBaseline
    : (liveCheckpointSnapshot ?? acceptedBaseline);
  return hasCurrentChanges && baseDocument
    ? [
        {
          description:
            liveCheckpoint && hasPendingProposal
              ? liveCheckpoint.label
              : 'Before edits',
          document: baseDocument,
          id: 'baseline',
          label:
            liveCheckpoint && hasPendingProposal
              ? `v${liveCheckpoint.version}`
              : 'Before edits',
        },
        ...earlierBaseOptions,
      ]
    : earlierBaseOptions;
};
