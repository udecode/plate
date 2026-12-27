import {
  DEFAULT_MAX_SHARE_LINK_TTL_MS,
  type DocShareStoredRole,
  type DocShareGrantRole,
  type DocServerExportFormat,
  type DocSharePolicy,
  type DocMemberRecord,
  type DocShareLinkRecord,
} from './access';
import type { DocVersionFilter } from './version-history';

/** Configuration for the edge-safe HTTP client targeting `/v1/doc-share/*` routes. */
export interface DocShareClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => Promise<Response>;
  readonly getHeaders?: () =>
    | Record<string, string>
    | Promise<Record<string, string>>;
}

/** Typed HTTP client for document-share policy, collaborator, guest-link, comment-task, version, and compare endpoints. */
export interface DocShareClient {
  compareDocs(input: {
    readonly mode?: 'preview' | 'propose-suggestions';
    readonly sourceDocId: string;
    readonly sourceShareLinkId?: string;
    readonly targetDocId: string;
    readonly targetShareLinkId?: string;
  }): Promise<Record<string, unknown>>;
  createShareLink(
    docId: string,
    input: {
      readonly disableExport?: boolean;
      readonly expiresAtMs: number;
      readonly label?: string;
      readonly maxUses?: number;
      readonly role: DocShareGrantRole;
    }
  ): Promise<Record<string, unknown>>;
  getPolicy(docId: string): Promise<Record<string, unknown>>;
  listMembers(docId: string): Promise<Record<string, unknown>>;
  listShareLinks(docId: string): Promise<Record<string, unknown>>;
  listVersions(
    docId: string,
    filter?: DocVersionFilter
  ): Promise<Record<string, unknown>>;
  mintRoomToken(docId: string): Promise<Record<string, unknown>>;
  mutateCommentTask(
    docId: string,
    input: Record<string, unknown>,
    idempotencyKey?: string
  ): Promise<Record<string, unknown>>;
  nameVersion(
    docId: string,
    versionId: string,
    name: string
  ): Promise<Record<string, unknown>>;
  redeemShareLink(
    docId: string,
    input: {
      readonly redemptionId: string;
      readonly spaceId: string;
      readonly tenantId: string;
      readonly token: string;
    }
  ): Promise<Record<string, unknown>>;
  removeMember(
    docId: string,
    targetActorId: string,
    idempotencyKey?: string
  ): Promise<Record<string, unknown>>;
  requestExport(
    docId: string,
    format: DocServerExportFormat
  ): Promise<Record<string, unknown>>;
  restoreVersion(
    docId: string,
    versionId: string
  ): Promise<Record<string, unknown>>;
  revokeShareLink(
    docId: string,
    linkId: string
  ): Promise<Record<string, unknown>>;
  saveVersion(
    docId: string,
    input: {
      readonly authorName?: string;
      readonly blockCount?: number;
      readonly charCount?: number;
      readonly name?: string;
      readonly snapshot?: unknown;
      readonly summary?: string;
    }
  ): Promise<Record<string, unknown>>;
  updatePolicy(
    docId: string,
    expectedRevision: number,
    patch: Record<string, unknown>,
    idempotencyKey?: string
  ): Promise<Record<string, unknown>>;
  upsertMember(
    docId: string,
    input: {
      readonly action?: 'invite' | 'update';
      readonly email?: string;
      readonly name?: string;
      readonly role: DocShareStoredRole;
      readonly targetActorId: string;
    },
    idempotencyKey?: string
  ): Promise<Record<string, unknown>>;
}

/** Creates an edge-safe HTTP client for `/v1/doc-share/*` routes without importing server worker code into browser bundles. */
export function createDocShareClient(
  options: DocShareClientOptions
): DocShareClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  const requestJson = async (
    path: string,
    method: string,
    body?: unknown,
    idempotencyKey?: string
  ): Promise<Record<string, unknown>> => {
    const extraHeaders = options.getHeaders ? await options.getHeaders() : {};
    const headers: Record<string, string> = {
      ...extraHeaders,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    };
    const response = await fetchFn(`${baseUrl}${path}`, {
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers,
      method,
    });
    const parsed = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    return { ...parsed, status: response.status };
  };

  return {
    compareDocs: (input) => requestJson('/v1/doc-share/compare', 'POST', input),
    createShareLink: (docId, input) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/links`,
        'POST',
        input
      ),
    getPolicy: (docId) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/policy`,
        'GET'
      ),
    listMembers: (docId) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/members`,
        'GET'
      ),
    listShareLinks: (docId) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/links`,
        'GET'
      ),
    listVersions: (docId, filter = 'all') =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/versions?filter=${encodeURIComponent(filter)}`,
        'GET'
      ),
    mintRoomToken: (docId) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/room-token`,
        'POST',
        {}
      ),
    mutateCommentTask: (docId, input, idempotencyKey) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/comment-tasks`,
        'POST',
        input,
        idempotencyKey
      ),
    nameVersion: (docId, versionId, name) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}/name`,
        'POST',
        { name }
      ),
    redeemShareLink: (docId, input) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/links/redeem`,
        'POST',
        input
      ),
    removeMember: (docId, targetActorId, idempotencyKey) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/members`,
        'DELETE',
        { targetActorId },
        idempotencyKey
      ),
    requestExport: (docId, format) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/export`,
        'POST',
        { format }
      ),
    restoreVersion: (docId, versionId) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}/restore`,
        'POST',
        {}
      ),
    revokeShareLink: (docId, linkId) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/links/${encodeURIComponent(linkId)}/revoke`,
        'POST',
        {}
      ),
    saveVersion: (docId, input) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/versions`,
        'POST',
        input
      ),
    updatePolicy: (docId, expectedRevision, patch, idempotencyKey) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/policy`,
        'PUT',
        { expectedRevision, patch },
        idempotencyKey
      ),
    upsertMember: (docId, input, idempotencyKey) =>
      requestJson(
        `/v1/doc-share/docs/${encodeURIComponent(docId)}/members`,
        'POST',
        input,
        idempotencyKey
      ),
  };
}

/** Resolved policy, collaborator list, and active guest links fetched for a document. */
export type DocShareBundle = Readonly<{
  links: readonly DocShareLinkRecord[];
  members: readonly DocMemberRecord[];
  policy: DocSharePolicy | null;
}>;

/** Semantic mutation kind emitted after a successful `doc-share` dialog write. */
export type DocShareMutationKind =
  | 'create-link'
  | 'invite-member'
  | 'remove-member'
  | 'revoke-link'
  | 'update-member'
  | 'update-policy';

/** Minimal browser window surface required for `#token` hash consumption. */
export type DocShareHashWindowLike = Readonly<{
  history: Pick<History, 'replaceState'>;
  location: Pick<Location, 'hash' | 'pathname' | 'search'>;
}>;

/** Minimal browser storage/crypto surface required for guest-link redemption IDs. */
export type DocShareStorageWindowLike = Readonly<{
  crypto?: Pick<Crypto, 'randomUUID'>;
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem'>;
}>;

/** Options constructing a fallback `DocSharePolicy` before server policy hydration. */
export type DefaultDocSharePolicyInput = Readonly<{
  docId: string;
  maxGuestRole?: DocShareGrantRole;
  maxLinkTtlMs?: number;
  nowMs: number;
  ownerId: string;
  spacePrefix?: string;
}>;

/** Options configuring `createDocShareDialogHandlers`. */
export type CreateDocShareDialogHandlersOptions = Readonly<{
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
  onAfterMutation?: (kind: DocShareMutationKind) => Promise<void> | void;
  onSuccess?: (kind: DocShareMutationKind) => void;
}>;

/** Bound async handlers compatible with `DocumentShareDialog` mutation props. */
export type DocShareDialogHandlers = Readonly<{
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

/** Builds a fallback `DocSharePolicy` for initial render before live server policy hydration. */
export function createDefaultDocSharePolicy({
  docId,
  maxGuestRole = 'commenter',
  maxLinkTtlMs = DEFAULT_MAX_SHARE_LINK_TTL_MS,
  nowMs,
  ownerId,
  spacePrefix = 'workspace',
}: DefaultDocSharePolicyInput): DocSharePolicy {
  return {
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
  };
}

/** Fetches a document's sharing policy, collaborator list, and guest share links in parallel. */
export async function fetchDocShareBundle(
  client: Pick<DocShareClient, 'getPolicy' | 'listMembers' | 'listShareLinks'>,
  docId: string
): Promise<DocShareBundle> {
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
}

/**
 * Extracts a `#token=...` guest-share secret from the URL fragment and scrubs only the
 * `token` parameter via `history.replaceState` without disturbing query or sibling hash params.
 */
export function consumeShareTokenFromHash(
  win: DocShareHashWindowLike | null | undefined = typeof window === 'undefined'
    ? null
    : window
): string | null {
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

  try {
    win.history.replaceState(null, '', nextUrl);
  } catch {
    // Some sandboxed iframes/history environments disallow replaceState.
  }

  return token;
}

function generateRedemptionId(
  cryptoLike: Pick<Crypto, 'randomUUID'> | undefined
): string {
  if (cryptoLike?.randomUUID) {
    return `rdm_${cryptoLike.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  }

  return `rdm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Returns a stable per-session guest-link redemption ID backed by `sessionStorage` when available. */
export function getOrCreateShareRedemptionId(
  storageKey: string,
  win: DocShareStorageWindowLike | null | undefined = typeof window ===
  'undefined'
    ? null
    : window
): string {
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
}

/** Redeems a guest share token against `client.redeemShareLink` with a stable session redemption ID. */
export function redeemShareToken(
  client: Pick<DocShareClient, 'redeemShareLink'>,
  docId: string,
  token: string,
  storageKey: string,
  options?: Readonly<{
    spaceId?: string;
    tenantId?: string;
    win?: DocShareStorageWindowLike | null;
  }>
): Promise<Record<string, unknown>> {
  return client.redeemShareLink(docId, {
    redemptionId: getOrCreateShareRedemptionId(storageKey, options?.win),
    spaceId: options?.spaceId ?? '',
    tenantId: options?.tenantId ?? '',
    token,
  });
}

function resolveDocShareErrorText(
  res: Record<string, unknown>,
  fallbackCode: string,
  describeRefusal?: (code: string) => string
): string {
  if (typeof res.error === 'string' && res.error.length > 0) {
    return res.error;
  }

  const code =
    typeof res.code === 'string' && res.code ? res.code : fallbackCode;
  return describeRefusal ? describeRefusal(code) : code;
}

/**
 * Builds transport-agnostic `DocumentShareDialog` mutation handlers with refusal normalization,
 * post-mutation refresh hooks, and semantic mutation notifications.
 */
export function createDocShareDialogHandlers({
  client,
  describeRefusal,
  docId,
  onAfterMutation,
  onSuccess,
}: CreateDocShareDialogHandlersOptions): DocShareDialogHandlers {
  return {
    onCreateLink: async (input) => {
      const res = await client.createShareLink(docId, input);

      if (!res.ok || !res.link || typeof res.rawToken !== 'string') {
        return {
          error: resolveDocShareErrorText(
            res,
            'link-create-denied',
            describeRefusal
          ),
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
          error: resolveDocShareErrorText(
            res,
            'member-mutation-denied',
            describeRefusal
          ),
        };
      }

      const kind: DocShareMutationKind =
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
          error: resolveDocShareErrorText(
            res,
            'link-revoke-denied',
            describeRefusal
          ),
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
          error: resolveDocShareErrorText(
            res,
            'policy-update-denied',
            describeRefusal
          ),
        };
      }

      await onAfterMutation?.('update-policy');
      onSuccess?.('update-policy');
      return undefined;
    },
  };
}
