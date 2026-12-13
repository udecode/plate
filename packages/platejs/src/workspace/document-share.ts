import type {
  DocMemberRecord,
  DocShareClient,
  DocShareGrantRole,
  DocShareLinkRecord,
  DocSharePolicy,
  DocShareRole,
  DocShareStoredRole,
} from '../doc-share';

const DEFAULT_MAX_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Workspace-level general web access mode derived from publish state. */
export type WorkspaceShareGeneralAccess = 'private' | 'public';

/** Standard tabs presented in a workspace document share panel. */
export type WorkspaceShareTab = 'agent' | 'publish' | 'share';

/** Input describing a document's access, publishing, and routing attributes. */
export type WorkspaceShareStateInput = Readonly<{
  documentId: string;
  isArchived?: boolean;
  isDatabase?: boolean;
  isOwner: boolean;
  isPublished: boolean;
  isUpdating?: boolean;
  origin: string;
  pagePathPrefix?: string;
  previewPathPrefix?: string;
  role?: string | null;
}>;

/** Derived transport-agnostic share capabilities, URLs, and default tab state. */
export type WorkspaceShareState = Readonly<{
  actorRole: DocShareRole;
  canEditPublishOptions: boolean;
  canManageCollaborators: boolean;
  defaultTab: WorkspaceShareTab;
  generalAccess: WorkspaceShareGeneralAccess;
  isPublicRead: boolean;
  pageUrl: string;
  previewUrl: string;
  showShareTab: boolean;
}>;

/** Resolved policy, collaborator list, and active guest links for a document. */
export type WorkspaceDocShareBundle = Readonly<{
  links: readonly DocShareLinkRecord[];
  members: readonly DocMemberRecord[];
  policy: DocSharePolicy | null;
}>;

/** Semantic mutation kind emitted after a successful `doc-share` dialog write. */
export type WorkspaceDocShareMutationKind =
  | 'create-link'
  | 'invite-member'
  | 'remove-member'
  | 'revoke-link'
  | 'update-member'
  | 'update-policy';

/** Options constructing a fallback `DocSharePolicy` before server policy hydration. */
export type WorkspaceDefaultSharePolicyInput = Readonly<{
  docId: string;
  maxGuestRole?: DocShareGrantRole;
  maxLinkTtlMs?: number;
  nowMs: number;
  ownerId: string;
  spacePrefix?: string;
}>;

/** Minimal browser window surface required for hash token extraction. */
export type WorkspaceShareHashWindowLike = Readonly<{
  history: Pick<History, 'replaceState'>;
  location: Pick<Location, 'hash' | 'pathname' | 'search'>;
}>;

/** Minimal browser storage/crypto surface required for guest link redemption IDs. */
export type WorkspaceShareStorageWindowLike = Readonly<{
  crypto?: Pick<Crypto, 'randomUUID'>;
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem'>;
}>;

/** Structural subset of `DocShareClient` used by workspace share controllers. */
export type WorkspaceDocShareClientLike = Pick<
  DocShareClient,
  | 'createShareLink'
  | 'getPolicy'
  | 'listMembers'
  | 'listShareLinks'
  | 'redeemShareLink'
  | 'removeMember'
  | 'updatePolicy'
  | 'upsertMember'
>;

/** Options configuring `createWorkspaceDocShareDialogHandlers`. */
export type CreateWorkspaceDocShareDialogHandlersOptions = Readonly<{
  client: Pick<
    DocShareClient,
    | 'createShareLink'
    | 'removeMember'
    | 'revokeShareLink'
    | 'updatePolicy'
    | 'upsertMember'
  >;
  describeRefusal?: (code: string) => string;
  docId: string;
  onAfterMutation?: (
    kind: WorkspaceDocShareMutationKind
  ) => Promise<void> | void;
  onSuccess?: (kind: WorkspaceDocShareMutationKind) => void;
}>;

/** Bound async handlers compatible with `DocumentShareDialog` mutation props. */
export type WorkspaceDocShareDialogHandlers = Readonly<{
  onCreateLink: (input: {
    disableExport?: boolean;
    expiresAtMs: number;
    label?: string;
    maxUses?: number;
    role: DocShareGrantRole;
  }) => Promise<
    { error: string } | { link: DocShareLinkRecord; rawToken: string }
  >;
  onMutateMember: (input: {
    action: 'invite' | 'remove' | 'update';
    targetActorId: string;
    targetEmail?: string;
    targetRole?: DocShareStoredRole;
  }) => Promise<{ error: string } | undefined>;
  onRevokeLink: (linkId: string) => Promise<{ error: string } | undefined>;
  onUpdatePolicy: (input: {
    expectedRevision: number;
    patch: Record<string, unknown>;
  }) => Promise<{ error: string } | undefined>;
}>;

const normalizePathPrefix = (prefix: string): string => {
  if (!prefix) return '';
  const withLead = prefix.startsWith('/') ? prefix : `/${prefix}`;
  return withLead.endsWith('/') ? withLead.slice(0, -1) : withLead;
};

/**
 * Normalizes app-specific document role tokens (such as Space's `OWNER`/`EDIT`/`SUGGEST`/`READ`/`PUBLIC_READ`
 * or Paper's `owner`/`editor`/`commenter`/`viewer`/`public`) into a canonical `DocShareRole`.
 */
export const toWorkspaceShareRole = (
  role: string | null | undefined,
  isOwner: boolean
): DocShareRole => {
  if (isOwner) return 'owner';

  switch (role?.trim().toLowerCase()) {
    case 'owner': {
      return 'owner';
    }
    case 'edit':
    case 'editor': {
      return 'editor';
    }
    case 'suggest':
    case 'commenter': {
      return 'commenter';
    }
    case 'read':
    case 'viewer':
    case 'public':
    case 'public_read': {
      return 'viewer';
    }
    default: {
      return 'none';
    }
  }
};

/** Derives canonical share/publish capabilities, URLs, and default tab state for a document. */
export const deriveWorkspaceShareState = ({
  documentId,
  isArchived = false,
  isDatabase = false,
  isOwner,
  isPublished,
  isUpdating = false,
  origin,
  pagePathPrefix = '',
  previewPathPrefix = '/preview',
  role,
}: WorkspaceShareStateInput): WorkspaceShareState => {
  const normalizedRole = role?.trim().toLowerCase();
  const isPublicRead =
    normalizedRole === 'public_read' || normalizedRole === 'public';
  const showShareTab = !isDatabase && !isPublicRead;
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanPagePrefix = normalizePathPrefix(pagePathPrefix);
  const cleanPreviewPrefix = normalizePathPrefix(previewPathPrefix);

  return {
    actorRole: toWorkspaceShareRole(role, isOwner),
    canEditPublishOptions: isOwner && !isUpdating,
    canManageCollaborators: isOwner && !isArchived,
    defaultTab: showShareTab ? 'share' : 'publish',
    generalAccess: isPublished ? 'public' : 'private',
    isPublicRead,
    pageUrl: `${cleanOrigin}${cleanPagePrefix}/${documentId}`,
    previewUrl: `${cleanOrigin}${cleanPreviewPrefix}/${documentId}`,
    showShareTab,
  };
};

/** Computes 1-to-2 character uppercase avatar initials from a display name, falling back to `'?'`. */
export const getWorkspaceActorInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();

  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
};

/** Builds a safe fallback `DocSharePolicy` for initial render before the live server policy loads. */
export const createDefaultWorkspaceSharePolicy = ({
  docId,
  maxGuestRole = 'commenter',
  maxLinkTtlMs = DEFAULT_MAX_LINK_TTL_MS,
  nowMs,
  ownerId,
  spacePrefix = 'workspace',
}: WorkspaceDefaultSharePolicyInput): DocSharePolicy => ({
  allowGuestLinks: true,
  allowTwoDocCompare: true,
  allowVersionHistoryForRoles: ['owner', 'editor', 'commenter', 'viewer'],
  defaultLinkRole: 'viewer',
  disableExportForViewerCommenter: false,
  docId,
  lockDisableExport: false,
  maxGuestRole,
  maxLinkTtlMs,
  revision: 1,
  spaceId: `${spacePrefix}:${ownerId}`,
  tenantId: ownerId,
  updatedAtMs: nowMs,
  updatedBy: ownerId,
});

/**
 * Extracts a `#token=...` guest-share secret from the URL fragment and scrubs only the
 * `token` parameter via `history.replaceState` without disturbing query or sibling hash params.
 */
export const consumeWorkspaceShareTokenFromHash = (
  win: WorkspaceShareHashWindowLike | null | undefined = typeof window ===
  'undefined'
    ? null
    : window
): string | null => {
  if (!win) return null;

  const { hash } = win.location;
  if (!hash) return null;

  const params = new URLSearchParams(
    hash.startsWith('#') ? hash.slice(1) : hash
  );
  const token = params.get('token')?.trim() ?? '';
  if (!token) return null;

  params.delete('token');
  const nextHash = params.toString();
  const nextUrl = `${win.location.pathname}${win.location.search}${nextHash ? `#${nextHash}` : ''}`;
  win.history.replaceState(null, '', nextUrl);

  return token;
};

const generateRedemptionId = (
  cryptoLike: Pick<Crypto, 'randomUUID'> | undefined
): string => {
  if (cryptoLike?.randomUUID) {
    return `rdm_${cryptoLike.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  }

  return `rdm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};

/** Returns a stable per-session guest-link redemption ID backed by `sessionStorage` when available. */
export const getOrCreateWorkspaceShareRedemptionId = (
  storageKey: string,
  win: WorkspaceShareStorageWindowLike | null | undefined = typeof window ===
  'undefined'
    ? null
    : window
): string => {
  const cryptoLike = win?.crypto ?? globalThis.crypto;
  if (!win?.sessionStorage) return generateRedemptionId(cryptoLike);

  try {
    const existing = win.sessionStorage.getItem(storageKey);
    if (existing) return existing;

    const created = generateRedemptionId(cryptoLike);
    win.sessionStorage.setItem(storageKey, created);
    return created;
  } catch {
    return generateRedemptionId(cryptoLike);
  }
};

/** Fetches a document's sharing policy, collaborator list, and guest share links in parallel. */
export const fetchWorkspaceDocShareBundle = async (
  client: Pick<DocShareClient, 'getPolicy' | 'listMembers' | 'listShareLinks'>,
  docId: string
): Promise<WorkspaceDocShareBundle> => {
  const [policyRes, membersRes, linksRes] = await Promise.all([
    client.getPolicy(docId),
    client.listMembers(docId),
    client.listShareLinks(docId).catch(() => ({ links: [], status: 0 })),
  ]);

  return {
    links:
      linksRes.status === 200 && Array.isArray(linksRes.links)
        ? (linksRes.links as DocShareLinkRecord[])
        : [],
    members:
      membersRes.status === 200 && Array.isArray(membersRes.members)
        ? (membersRes.members as DocMemberRecord[])
        : [],
    policy:
      policyRes.status === 200 &&
      typeof policyRes.policy === 'object' &&
      policyRes.policy !== null
        ? (policyRes.policy as DocSharePolicy)
        : null,
  };
};

/** Redeems a guest share token against `client.redeemShareLink` using a stable session redemption ID. */
export const redeemWorkspaceShareToken = (
  client: Pick<DocShareClient, 'redeemShareLink'>,
  docId: string,
  token: string,
  storageKey: string,
  win?: WorkspaceShareStorageWindowLike | null
): Promise<Record<string, unknown>> =>
  client.redeemShareLink(docId, {
    redemptionId: getOrCreateWorkspaceShareRedemptionId(storageKey, win),
    spaceId: '',
    tenantId: '',
    token,
  });

const resolveErrorText = (
  res: Record<string, unknown>,
  fallbackCode: string,
  describeRefusal?: (code: string) => string
): string => {
  if (typeof res.error === 'string' && res.error.length > 0) {
    return res.error;
  }

  const code =
    typeof res.code === 'string' && res.code ? res.code : fallbackCode;
  return describeRefusal ? describeRefusal(code) : code;
};

/**
 * Builds transport-agnostic `DocumentShareDialog` mutation handlers with refusal normalization,
 * post-mutation refresh hooks, and semantic mutation notifications.
 */
export const createWorkspaceDocShareDialogHandlers = ({
  client,
  describeRefusal,
  docId,
  onAfterMutation,
  onSuccess,
}: CreateWorkspaceDocShareDialogHandlersOptions): WorkspaceDocShareDialogHandlers => ({
  onCreateLink: async (input) => {
    const res = await client.createShareLink(docId, input);

    if (!res.ok || !res.link || typeof res.rawToken !== 'string') {
      return {
        error: resolveErrorText(res, 'link-create-denied', describeRefusal),
      };
    }

    await onAfterMutation?.('create-link');
    onSuccess?.('create-link');

    return {
      link: res.link as DocShareLinkRecord,
      rawToken: res.rawToken,
    };
  },
  onMutateMember: async (input) => {
    const res =
      input.action === 'remove'
        ? await client.removeMember(docId, input.targetActorId)
        : await client.upsertMember(docId, {
            action: input.action,
            ...(input.targetEmail ? { email: input.targetEmail } : {}),
            role: input.targetRole ?? 'viewer',
            targetActorId: input.targetActorId,
          });

    if (!res.ok) {
      return {
        error: resolveErrorText(res, 'member-mutation-denied', describeRefusal),
      };
    }

    const kind: WorkspaceDocShareMutationKind =
      input.action === 'remove'
        ? 'remove-member'
        : input.action === 'invite'
          ? 'invite-member'
          : 'update-member';

    await onAfterMutation?.(kind);
    onSuccess?.(kind);
    return undefined;
  },
  onRevokeLink: async (linkId) => {
    const res = await client.revokeShareLink(docId, linkId);

    if (!res.ok) {
      return {
        error: resolveErrorText(res, 'link-revoke-denied', describeRefusal),
      };
    }

    await onAfterMutation?.('revoke-link');
    onSuccess?.('revoke-link');
    return undefined;
  },
  onUpdatePolicy: async ({ expectedRevision, patch }) => {
    const res = await client.updatePolicy(docId, expectedRevision, patch);

    if (!res.ok) {
      return {
        error: resolveErrorText(res, 'policy-update-denied', describeRefusal),
      };
    }

    await onAfterMutation?.('update-policy');
    onSuccess?.('update-policy');
    return undefined;
  },
});
