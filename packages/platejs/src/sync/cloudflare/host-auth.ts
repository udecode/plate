import {
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { isPlainRecord } from '../../core/step-validate';
import { trustSyncRoomGrant } from '../server/room-guards';
import type {
  parseSyncUpgradeProtocol,
  SyncAccess,
  SyncGrant,
} from '../server/runtime';
import {
  isActiveGrant,
  isExpiredTimestamp,
  isValidAccess,
  tryIgnore,
} from '../server/server-types';
import type { RoomSocket, RoomState } from './sqlite-schema';

const PEER_GRANTS_TABLE = '_sync_host_peer_grants';
const ATTACHMENT_PERSISTED_GRANT_KEYS = new Set(
  'access actor decide expiresAt room'.split(' ')
);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

interface SyncSocketAttachment {
  readonly actorId?: string;
  readonly decide?: boolean;
  readonly expiresAt?: number;
  readonly grantStored?: true;
  readonly peer: string;
  readonly role?: SyncAccess;
  readonly room: string;
  readonly version: 3;
}

export interface SocketAuthState {
  readonly actorId?: string;
  readonly grant?: SyncGrant;
  readonly peerId: string;
  readonly role?: SyncAccess;
  readonly room: string;
}

function assertStrictJsonSerializable(
  value: unknown,
  path: string,
  seen = new Set<object>()
): void {
  function fail(detail: string): never {
    throw new TypeError(`SyncRoomHost grant field "${path}" ${detail}.`);
  }
  if (value === null || typeof value === 'boolean' || isString(value)) return;
  if (isNumber(value)) {
    if (!Number.isFinite(value)) fail('contains non-finite number');
    return;
  }
  if (typeof value !== 'object') {
    fail(`contains non-JSON value (${typeof value})`);
  }
  if (seen.has(value)) fail('contains a circular reference');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === undefined) {
          throw new TypeError(
            `SyncRoomHost grant field "${path}[${i}]" contains undefined array element.`
          );
        }
        assertStrictJsonSerializable(value[i], `${path}[${i}]`, seen);
      }
      return;
    }
    if (!isPlainRecord(value)) fail('contains non-plain object');
    if (Object.getOwnPropertySymbols(value).length > 0) {
      fail('contains symbol keys');
    }
    if (isFunction(value.toJSON)) fail('defines a custom toJSON serializer');
    for (const [key, propVal] of Object.entries(value)) {
      if (propVal !== undefined) {
        assertStrictJsonSerializable(propVal, `${path}.${key}`, seen);
      }
    }
  } finally {
    seen.delete(value);
  }
}

export function createUniquePeerId(): string {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? `peer_${globalThis.crypto.randomUUID()}`
    : `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function isOriginAllowed(
  origin: string,
  request: Request,
  allowedOrigins:
    | readonly string[]
    | ((origin: string, request: Request) => boolean)
    | undefined
): boolean {
  if (allowedOrigins) {
    return isFunction(allowedOrigins)
      ? Boolean(allowedOrigins(origin, request))
      : allowedOrigins.includes(origin);
  }
  try {
    const reqUrl = new URL(request.url);
    if (origin === reqUrl.origin) return true;
    const originUrl = new URL(origin);
    return (
      (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') &&
      LOOPBACK_HOSTS.has(originUrl.hostname.toLowerCase()) &&
      LOOPBACK_HOSTS.has(reqUrl.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function extractUpgradeToken(
  request: Request,
  parsed: ReturnType<typeof parseSyncUpgradeProtocol>
): string | null {
  if (parsed?.token) return parsed.token;
  const rawWsProto = request.headers.get('sec-websocket-protocol');
  const bearerPart = rawWsProto
    ?.split(',')
    .map((p) => p.trim())
    .find((p) => p.toLowerCase().startsWith('bearer.'));
  if (bearerPart) {
    const t = bearerPart.slice('bearer.'.length).trim();
    if (t) return t;
  }
  const authHeader = request.headers.get('authorization');
  return authHeader && /^bearer\s+/i.test(authHeader)
    ? authHeader.replace(/^bearer\s+/i, '').trim() || null
    : null;
}

export function createPeerGrantStore(state: RoomState) {
  let tableReady = false;

  const hasSqlStorage = (): boolean =>
    typeof state?.storage?.sql?.exec === 'function';

  const ensureTable = (): void => {
    if (tableReady || !hasSqlStorage()) return;
    state.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${PEER_GRANTS_TABLE}" (room_name TEXT NOT NULL, peer_id TEXT NOT NULL, grant_json TEXT NOT NULL, PRIMARY KEY (room_name, peer_id))`
    );
    tableReady = true;
  };

  const savePeerGrant = (
    room: string,
    peerId: string,
    grant: SyncGrant
  ): void => {
    ensureTable();
    state.storage.sql.exec(
      `INSERT OR REPLACE INTO "${PEER_GRANTS_TABLE}" (room_name, peer_id, grant_json) VALUES (?, ?, ?)`,
      room,
      peerId,
      JSON.stringify(grant)
    );
  };

  const loadPeerGrant = (room: string, peerId: string): SyncGrant | null => {
    if (!hasSqlStorage()) return null;
    try {
      ensureTable();
      const row = state.storage.sql
        .exec(
          `SELECT grant_json FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ? LIMIT 1`,
          room,
          peerId
        )
        .toArray()[0];
      if (!row || !isString(row.grant_json)) return null;
      const parsed: unknown = JSON.parse(row.grant_json);
      if (
        !isPlainObj(parsed) ||
        !isActiveGrant(parsed, room) ||
        (parsed.decide !== undefined && typeof parsed.decide !== 'boolean')
      ) {
        return null;
      }
      return trustSyncRoomGrant({ ...parsed, room });
    } catch {
      return null;
    }
  };

  const deletePeerGrant = (
    room: string | undefined,
    peerId: string | undefined
  ): void => {
    if (!room || !peerId || !hasSqlStorage()) return;
    tryIgnore(() => {
      ensureTable();
      state.storage.sql.exec(
        `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ?`,
        room,
        peerId
      );
    });
  };

  const pruneOrphanedPeerGrants = (
    room: string,
    activePeerIds: ReadonlySet<string>
  ): void => {
    if (!room || !hasSqlStorage()) return;
    tryIgnore(() => {
      const { sql } = state.storage;
      if (
        !sql
          .exec(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            PEER_GRANTS_TABLE
          )
          .toArray().length
      ) {
        return;
      }
      tableReady = true;
      if (!activePeerIds.size) {
        sql.exec(
          `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ?`,
          room
        );
        return;
      }
      for (const row of sql
        .exec(
          `SELECT peer_id FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ?`,
          room
        )
        .toArray()) {
        if (isString(row.peer_id) && !activePeerIds.has(row.peer_id)) {
          sql.exec(
            `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ?`,
            room,
            row.peer_id
          );
        }
      }
    });
  };

  const persistAttachment = (
    socket: RoomSocket,
    auth: SocketAuthState
  ): void => {
    let grantStored = false;
    if (auth.grant) {
      assertStrictJsonSerializable(auth.grant, 'grant');
      if (hasSqlStorage()) {
        savePeerGrant(auth.room, auth.peerId, auth.grant);
        grantStored = true;
      } else {
        for (const [key, val] of Object.entries(auth.grant)) {
          if (val !== undefined && !ATTACHMENT_PERSISTED_GRANT_KEYS.has(key)) {
            throw new Error(
              `SyncRoomHost requires Durable Object SQLite storage to persist grant.${key} without stripping.`
            );
          }
        }
      }
    }
    const payload: SyncSocketAttachment = {
      ...(auth.actorId !== undefined && { actorId: auth.actorId }),
      ...(auth.grant?.decide !== undefined && { decide: auth.grant.decide }),
      ...(auth.grant?.expiresAt !== undefined && {
        expiresAt: auth.grant.expiresAt,
      }),
      ...(grantStored && { grantStored: true as const }),
      peer: auth.peerId,
      ...(auth.role !== undefined && { role: auth.role }),
      room: auth.room,
      version: 3,
    };
    try {
      socket.serializeAttachment(payload);
    } catch (error) {
      if (grantStored) deletePeerGrant(auth.room, auth.peerId);
      throw error;
    }
  };

  const readAttachmentAuth = (
    socket: RoomSocket,
    expectedRoom: string
  ): SocketAuthState | null => {
    const raw = socket.deserializeAttachment?.();
    const peer = isObj(raw) ? nonEmptyString(raw.peer) : undefined;
    if (
      !isObj(raw) ||
      raw.version !== 3 ||
      raw.room !== expectedRoom ||
      !peer ||
      isExpiredTimestamp(raw.expiresAt) ||
      (raw.decide !== undefined && typeof raw.decide !== 'boolean')
    ) {
      return null;
    }
    const expiresAt = isNumber(raw.expiresAt) ? raw.expiresAt : undefined;
    const actorId = nonEmptyString(raw.actorId);
    const role = isValidAccess(raw.role) ? raw.role : undefined;

    let grant: SyncGrant | undefined;
    if (raw.grantStored === true) {
      const loaded = loadPeerGrant(expectedRoom, peer);
      if (
        !loaded ||
        (actorId !== undefined && loaded.actor !== actorId) ||
        (role !== undefined && loaded.access !== role)
      ) {
        return null;
      }
      grant = loaded;
    } else if (actorId !== undefined && role !== undefined) {
      grant = trustSyncRoomGrant({
        access: role,
        actor: actorId,
        ...(typeof raw.decide === 'boolean' && { decide: raw.decide }),
        ...(expiresAt !== undefined && { expiresAt }),
        room: expectedRoom,
      });
    }

    return {
      ...(grant
        ? { actorId: grant.actor, grant, role: grant.access }
        : {
            ...(actorId !== undefined && { actorId }),
            ...(role !== undefined && { role }),
          }),
      peerId: peer,
      room: expectedRoom,
    };
  };

  return {
    deletePeerGrant,
    persistAttachment,
    pruneOrphanedPeerGrants,
    readAttachmentAuth,
  };
}

/** WebSocket subprotocol identifier for the Cloudflare blind relay. */
export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

/** Session returned by `authorize` or passed to `BlindRelayRoomHost.accept`. */
export interface BlindRelayAuthorizedSession {
  readonly access?: 'edit' | 'read' | 'suggest';
  readonly actor?: string;
  readonly actorId?: string;
  readonly deviceId?: string;
  readonly exp?: number;
  readonly jti?: string;
  readonly role?: 'admin' | 'edit' | 'member' | 'read' | 'viewer';
  readonly roomId?: string;
}

/** Serialized session metadata attached to a hibernatable blind-relay socket. */
export interface BlindRelaySocketAttachment {
  readonly access?: 'edit' | 'read' | 'suggest';
  readonly actor?: string;
  readonly deviceId: string;
  readonly exp?: number;
  readonly jti?: string;
  readonly role: 'admin' | 'member' | 'viewer';
  readonly roomId: string;
}

/** Minimal socket accepted by `BlindRelayRoomHost.accept`. */
export interface BlindRelaySocketLike {
  close(code?: number, reason?: string): void;
  deserializeAttachment?(): unknown;
  send(message: string): void;
  serializeAttachment?(value: unknown): void;
}

export interface NormalizedBlindRelaySession {
  readonly actor: string;
  readonly canWrite: boolean;
  readonly deviceId: string;
  readonly exp?: number;
  readonly jti?: string;
  readonly role: 'admin' | 'member' | 'viewer';
  readonly roomId: string;
}

class BlindRelaySessionError extends Error {
  readonly closeCode: 4001 | 4003;
  readonly httpStatus: 401 | 403;

  constructor(msg: string, forbidden = false) {
    super(msg);
    this.name = 'BlindRelaySessionError';
    this.httpStatus = forbidden ? 403 : 401;
    this.closeCode = forbidden ? 4003 : 4001;
  }
}

export const isBlindRelaySessionError = (e: unknown) =>
  e instanceof BlindRelaySessionError;

export const isRoomState = (v: unknown): v is RoomState =>
  typeof v === 'object' &&
  v !== null &&
  'storage' in v &&
  'id' in v &&
  typeof (v as { acceptWebSocket?: unknown }).acceptWebSocket === 'function';

export const canWriteBlindRelaySession = (
  s: BlindRelayAuthorizedSession
): boolean =>
  (s.role !== undefined || s.access !== undefined) &&
  (s.role === undefined ||
    s.role === 'admin' ||
    s.role === 'member' ||
    s.role === 'edit') &&
  (s.access === undefined || s.access === 'edit' || s.access === 'suggest');

const normRelayRole = (
  s: BlindRelayAuthorizedSession
): 'admin' | 'member' | 'viewer' =>
  !canWriteBlindRelaySession(s)
    ? 'viewer'
    : s.role === 'admin'
      ? 'admin'
      : 'member';

export const isExpiredEpochSec = (exp: unknown, now = Date.now()): boolean =>
  exp !== undefined &&
  (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= now);

export function normalizeHoldTrustRoots(
  roots?: readonly string[]
): readonly string[] {
  if (roots === undefined) return [];
  if (!Array.isArray(roots)) throw new TypeError('Invalid holdTrustRoots');
  const seen = new Set<string>();
  for (const r of roots) {
    if (typeof r !== 'string' || !r.trim()) {
      throw new TypeError('Invalid holdTrustRoots entry');
    }
    seen.add(r);
  }
  return [...seen];
}

export function parseBlindRelayAuthHeader(
  request: Request,
  isUpgrade: boolean
):
  | { readonly ok: true; readonly token: string | null }
  | { readonly ok: false } {
  const authHdr = request.headers.get('authorization');
  let token =
    authHdr && /^bearer\s+/i.test(authHdr)
      ? authHdr.replace(/^bearer\s+/i, '').trim() || null
      : null;
  if (isUpgrade) {
    const wsProto = request.headers.get('sec-websocket-protocol');
    if (wsProto) {
      const parts = wsProto
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (!parts.includes(BLIND_RELAY_PROTOCOL)) return { ok: false };
      if (!token) {
        const match = parts
          .map((p) => /^(?:relay-auth\.|bearer\.)(.+)$/i.exec(p)?.[1]?.trim())
          .find(Boolean);
        if (match) token = match;
      }
    }
  }
  return { ok: true, token };
}

export async function validateBlindRelaySession(
  session: BlindRelayAuthorizedSession,
  roomId: string,
  requireWrite: boolean,
  isRevoked?: (jti: string) => boolean | Promise<boolean>
): Promise<NormalizedBlindRelaySession> {
  if (!session || typeof session !== 'object') {
    throw new BlindRelaySessionError('Authorized session required');
  }
  if (session.roomId !== undefined && session.roomId !== roomId) {
    throw new BlindRelaySessionError('Room mismatch', true);
  }
  if (isExpiredEpochSec(session.exp)) {
    throw new BlindRelaySessionError('Session expired');
  }
  if (isRevoked) {
    if (typeof session.jti !== 'string' || !session.jti) {
      throw new BlindRelaySessionError('Missing jti');
    }
    let rev = false;
    try {
      rev = Boolean(await isRevoked(session.jti));
    } catch {
      throw new BlindRelaySessionError('Revocation check failed');
    }
    if (rev) throw new BlindRelaySessionError('Token revoked');
  }
  const canWrite = canWriteBlindRelaySession(session);
  if (requireWrite && !canWrite) {
    throw new BlindRelaySessionError('Write denied', true);
  }
  return {
    actor: session.actor ?? session.actorId ?? session.deviceId ?? '',
    canWrite,
    deviceId: session.deviceId ?? session.actorId ?? session.actor ?? '',
    ...(session.exp !== undefined && { exp: session.exp }),
    ...(session.jti !== undefined && { jti: session.jti }),
    role: normRelayRole(session),
    roomId,
  };
}

export function deserializeBlindRelaySession(
  socket: BlindRelaySocketLike,
  roomId: string
): NormalizedBlindRelaySession | null {
  const raw = socket.deserializeAttachment?.() as
    | Partial<BlindRelaySocketAttachment>
    | null
    | undefined;
  if (!raw || typeof raw !== 'object' || raw.roomId !== roomId) return null;
  const access =
    raw.access === 'edit' || raw.access === 'read' || raw.access === 'suggest'
      ? raw.access
      : undefined;
  const role = normRelayRole({
    ...(access && { access }),
    role: raw.role === 'admin' || raw.role === 'member' ? raw.role : 'viewer',
  });
  return {
    actor: typeof raw.actor === 'string' ? raw.actor : (raw.deviceId ?? ''),
    canWrite: role !== 'viewer',
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
    ...(typeof raw.exp === 'number' && { exp: raw.exp }),
    ...(typeof raw.jti === 'string' && { jti: raw.jti }),
    role,
    roomId,
  };
}
