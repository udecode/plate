import type { EncryptedEnvelope, KeyEpochRecord } from '../local';
import {
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  type SqliteRoomStorage,
  sqliteStorage,
} from './index';

export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

export { type SyncRoomHandle as SyncRoomHost } from './index';

export interface BlindRelayAuthorizedSession {
  readonly deviceId: string;
  readonly roomId: string;
  readonly role: 'admin' | 'member' | 'viewer';
}

export interface BlindRelaySocketAttachment {
  readonly deviceId: string;
  readonly roomId: string;
}

export interface BlindRelayRoomHostOptions {
  readonly roomId?: string;
  readonly state: RoomState;
}

export interface BlindRelayRoomHost {
  readonly accept: (
    socket: RoomSocket,
    session: BlindRelayAuthorizedSession
  ) => void;
  readonly appendEnvelope: (envelope: EncryptedEnvelope) => Promise<number>;
  readonly appendEpoch: (epoch: KeyEpochRecord) => Promise<void>;
  readonly fetchEnvelopes: (
    sinceSeq?: number
  ) => Promise<readonly EncryptedEnvelope[]>;
  readonly getEpochs: () => Promise<readonly KeyEpochRecord[]>;
}

export function appendOnlySqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage {
  return sqliteStorage(roomName, storage, options);
}

export function createBlindRelayRoomHost(
  options: BlindRelayRoomHostOptions
): BlindRelayRoomHost {
  const envelopes: EncryptedEnvelope[] = [];
  const epochs: KeyEpochRecord[] = [];
  const sockets = new Set<RoomSocket>();

  return {
    accept: (socket, session) => {
      options.state.acceptWebSocket(socket);
      const attachment: BlindRelaySocketAttachment = {
        deviceId: session.deviceId,
        roomId: session.roomId,
      };
      socket.serializeAttachment(attachment);
      sockets.add(socket);
    },
    appendEnvelope: (envelope) => {
      envelopes.push(envelope);
      const seq =
        'seq' in envelope && typeof envelope.seq === 'number'
          ? envelope.seq
          : envelopes.length;
      const msg = JSON.stringify({ envelope, type: 'envelope' });
      for (const s of sockets) {
        try {
          s.send(msg);
        } catch {
          sockets.delete(s);
        }
      }
      return Promise.resolve(seq);
    },
    appendEpoch: (epoch) => {
      epochs.push(epoch);
      const msg = JSON.stringify({ epoch, type: 'epoch' });
      for (const s of sockets) {
        try {
          s.send(msg);
        } catch {
          sockets.delete(s);
        }
      }
      return Promise.resolve();
    },
    fetchEnvelopes: (sinceSeq = 0) =>
      Promise.resolve(
        envelopes.filter((e, idx) => {
          const seq = 'seq' in e && typeof e.seq === 'number' ? e.seq : idx + 1;
          return seq > sinceSeq;
        })
      ),
    getEpochs: () => Promise.resolve(epochs.slice()),
  };
}
