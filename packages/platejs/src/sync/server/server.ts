import type { DocumentJSON } from '../../core/types';
import type { SyncGrant } from '../access';
import type { Store } from '../log';
import { CLOSE, type Joinable, type SyncRequest } from '../transport';
import {
  openRoom,
  type Room,
  type RoomOptions,
  SyncRefusalError,
} from './room';

/** Configuration options for creating a multi-room SyncServer instance. */
export interface SyncServerOptions<
  G extends SyncGrant = SyncGrant,
> extends Omit<RoomOptions<G>, 'room' | 'value' | 'store' | 'saved' | 'epoch'> {
  /** The document of a room that is new. */
  readonly value?:
    | DocumentJSON
    | ((room: string) => DocumentJSON | Promise<DocumentJSON>);
  /** Where the rooms are kept. Without it they are gone with the server. */
  readonly store?: (room: string) => Store | Promise<Store>;
  /** Says what somebody may do in a room. Null, or an error, keeps them out. Without it everybody can edit. */
  readonly authorize?: (request: SyncRequest) => G | null | Promise<G | null>;
}
/** Multi-room synchronization server managing room lifecycles and peer joins. */
export interface SyncServer<
  G extends SyncGrant = SyncGrant,
> extends Joinable<G> {
  /** Opens a room, or gives the one that is open. */
  open(room: string): Promise<Room<G>>;
  /** Ends the connections of a room and lets go of its store. */
  close(room: string): Promise<void>;
}
/** Checks a request. It throws a `SyncRefusalError` for somebody who has no business in the room. */
export async function grantFor<G extends SyncGrant>(
  request: SyncRequest,
  authorize: SyncServerOptions<G>['authorize'],
  onError: SyncServerOptions<G>['onError']
): Promise<G | undefined> {
  if (!authorize) return undefined;
  let grant: G | null = null;
  try {
    grant = await authorize(request);
  } catch (error) {
    onError?.(error, request.writer);
  }
  if (!grant) throw new SyncRefusalError(CLOSE.unauthorized, 'unauthorized');
  return grant;
}

/** Rooms in one process, for a server that keeps its connections, for tests, and for a page without a server. */
export function createSyncServer<G extends SyncGrant = SyncGrant>({
  value,
  store: storeOf,
  authorize,
  ...options
}: SyncServerOptions<G> = {}): SyncServer<G> {
  const rooms = new Map<
    string,
    Promise<readonly [Room<G>, Store | undefined]>
  >();
  async function load(name: string) {
    const store = await storeOf?.(name);
    const room = await openRoom<G>({
      ...options,
      room: name,
      store,
      value: typeof value === 'function' ? await value(name) : value,
      onLost(error) {
        rooms.delete(name);
        options.onLost?.(error);
      },
    });
    return [room, store] as const;
  }
  const open = (name: string) => {
    const known = rooms.get(name) ?? load(name);
    rooms.set(name, known);
    // One that could not be opened is tried again by the next one who comes.
    known.catch(() => rooms.delete(name));
    return known;
  };
  return {
    async open(name) {
      const [room] = await open(name);
      return room;
    },
    async connect(request, channel) {
      const grant =
        request.grant ?? (await grantFor(request, authorize, options.onError));
      const [room] = await open(request.room);
      return room.connect({ ...request, grant }, channel);
    },
    async close(name) {
      const known = rooms.get(name);
      if (!known) return;
      rooms.delete(name);
      const [room, store] = await known;
      room.close();
      await store?.close();
    },
  };
}
