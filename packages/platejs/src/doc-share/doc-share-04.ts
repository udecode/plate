import type {
  DocServerExportFormat,
  DocShareGrantRole,
  DocShareStoredRole,
  DocVersionFilter,
} from './doc-share-01';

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
