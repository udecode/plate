import {
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from '../core/plugin-utils';
import type { SyncAccess, SyncTokenResult } from './contracts';
import { isWireEnvelopeV4, type WireEnvelopeV4 } from './wire';

/** Minimal WebSocket client interface accepted by `webSocketTransport`. */
export interface WebSocketLike {
  addEventListener: (
    type: 'close' | 'error' | 'message' | 'open',
    listener: (event: unknown) => void
  ) => void;
  close: (code?: number, reason?: string) => void;
  readonly readyState: number;
  removeEventListener?: (
    type: 'close' | 'error' | 'message' | 'open',
    listener: (event: unknown) => void
  ) => void;
  send: (data: string) => void;
}

/** Constructor signature for creating `WebSocketLike` client connections. */
export type WebSocketConstructorLike = new (
  url: string,
  protocols?: string | string[]
) => WebSocketLike;

/** Configuration options for creating a reconnecting WebSocket sync transport. */
export interface WebSocketTransportOptions {
  readonly getToken?: () => Promise<SyncTokenResult | string> | string;
  readonly maxReconnectDelayMs?: number;
  readonly protocols?: string | readonly string[];
  readonly reconnectDelayMs?: number;
  readonly token?:
    | string
    | (() => Promise<SyncTokenResult | string> | SyncTokenResult | string);
  readonly url: string;
  readonly visibility?: Readonly<{
    readonly isHidden: () => boolean;
    readonly subscribe: (listener: () => void) => () => void;
  }>;
  readonly WebSocket?: WebSocketConstructorLike;
}

const VALID_ACCESS =
  /*#__PURE__*/
  new Set('edit none read suggest write'.split(' '));
export const AUTH_STOP_CLOSE_CODES =
  /*#__PURE__*/
  new Set([4001, 4003, 4401, 4403]);
export const PROACTIVE_REFRESH_LEAD_MS = 15_000;
export const MAX_TIMEOUT_MS = 0x7f_ff_ff_ff;
export const VALID_WS_PROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export const posSafeInt = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0;

export const tryOr = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

export const parseJson = (text: string) =>
  tryOr(() => JSON.parse(text) as unknown);

export const emitSet = <T>(set: Set<(value: T) => void>, value?: T): void => {
  for (const listener of [...set]) listener(value as T);
};

export const sendJson = (ws: WebSocketLike, body: unknown, prefix = '') =>
  ws.send(prefix + JSON.stringify(body));

export const parseRev = (msg: Record<string, unknown>) =>
  isNumber(msg.revision)
    ? msg.revision
    : isNumber(msg.version)
      ? msg.version
      : null;

export const errMsg = (error: unknown, fallback?: string) =>
  error instanceof Error ? error.message : (fallback ?? String(error));

export const resolveValidExpiresAt = (v: unknown): number | undefined =>
  isNumber(v) && Number.isFinite(v) && v > 0 ? v : undefined;

export const wireKey = (actor: string, seq: number) => `${actor}:${seq}`;

export const buildSubmitPayload = (
  env: WireEnvelopeV4,
  wireActor: string,
  wireSeq: number,
  welcomeProjectionToken: string | undefined
): Readonly<{ isEncrypted: boolean; payload: unknown }> => {
  const isEncrypted = 'ciphertext' in env || env.encryptedPayload !== undefined;
  return {
    isEncrypted,
    payload: isEncrypted
      ? { ...env, actorId: wireActor, clientSeq: wireSeq }
      : {
          actor: wireActor,
          base: env.baseRevision,
          change: { steps: env.steps, version: 4 },
          ...(welcomeProjectionToken !== undefined && {
            projectionToken: welcomeProjectionToken,
          }),
          seq: wireSeq,
          txId: wireKey(wireActor, wireSeq),
          type: 'submit',
          writer: wireActor,
        },
  };
};

export const parseWelcomeOrGrantMeta = (msg: Record<string, unknown>) => {
  const isWelcome = msg.type === 'welcome';
  const grant = isObj(msg.grant) ? msg.grant : null;
  const grantExp = resolveValidExpiresAt(grant?.expiresAt);
  const projToken = isString(msg.projectionToken)
    ? msg.projectionToken
    : undefined;
  if (!isWelcome && !grant) {
    return { grantExp, hasStatus: false as const, isWelcome, projToken };
  }
  const pick = <T>(k: string, ok: (v: unknown) => v is T) =>
    isWelcome && ok(msg[k])
      ? msg[k]
      : grant && ok(grant[k])
        ? grant[k]
        : undefined;
  const actor =
    nonEmptyString(grant?.actor) ??
    (isWelcome ? nonEmptyString(msg.actor) : undefined);
  const delegatedActors = Array.isArray(grant?.delegatedActors)
    ? (grant.delegatedActors as readonly unknown[])
    : undefined;
  const access = pick(
    'access',
    (v): v is SyncAccess => isString(v) && VALID_ACCESS.has(v)
  );
  const decide = pick('decide', (v): v is boolean => typeof v === 'boolean');
  const statusActor = isWelcome
    ? actor
    : isString(grant?.actor)
      ? grant.actor
      : undefined;
  const patch: Record<string, unknown> = {
    ...(access !== undefined && { access }),
    ...(statusActor !== undefined && { actor: statusActor }),
    ...(decide !== undefined && { decide }),
    ...((!isWelcome || delegatedActors !== undefined) && { delegatedActors }),
  };
  return {
    actor,
    delegatedActors,
    grantExp,
    hasStatus: true as const,
    isWelcome,
    patch,
    peer: isWelcome ? nonEmptyString(msg.peer) : undefined,
    projToken,
  };
};

export const parseReceiptOrAck = (
  msg: Record<string, unknown>,
  isReceipt: boolean,
  pendingEnv: WireEnvelopeV4
) => {
  const rawResult = isObj(msg.result)
    ? msg.result
    : isReceipt
      ? null
      : { accepted: true };
  const accepted = rawResult
    ? rawResult.accepted === true
    : msg.ok === true || msg.status === 'accepted';
  const rev = isNumber(rawResult?.revision)
    ? rawResult.revision
    : isReceipt && isNumber(msg.version)
      ? msg.version
      : null;
  const resolved =
    accepted && rawResult && isWireEnvelopeV4(rawResult.committed)
      ? {
          ...rawResult,
          committed: {
            ...rawResult.committed,
            actorId: pendingEnv.actorId,
            clientSeq: pendingEnv.clientSeq,
          },
        }
      : (rawResult ?? {
          accepted,
          ...(isString(msg.code) && { code: msg.code }),
          ...(isString(msg.reason) && { reason: msg.reason }),
          revision: rev ?? 0,
          status: accepted ? 'accepted' : 'refused',
        });
  return { accepted, resolved, rev };
};
