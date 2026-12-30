import type { Plugin } from '../../core/facet';
import type { DocumentJSON } from '../../core/types';
import {
  bytesOf,
  frames as F,
  type Image,
  In,
  memoryStore,
  type Out,
} from '../log';
import { type Channel, grantText, type Peer } from '../transport';
import { userOf } from '../writer';
import { createRoom, type Room } from './room';

/** Configuration options for opening a local deterministic RoomCopy instance. */
export interface RoomCopyOptions {
  readonly room: string;
  /** The same plugins as in the editors, as far as they change what a document can hold. */
  readonly plugins?: readonly Plugin[] | undefined;
  /** The document of a room that is new. */
  readonly value?: DocumentJSON | undefined;
  /** What `save` of a copy returned. */
  readonly saved?: Uint8Array | null | undefined;
  /** Hears of a checkpoint, with the writer of the last edit in it. */
  readonly onCheckpoint?: ((writer: string) => void) | undefined;
}
/**
 * A room that each device runs for itself. It needs no server that can read the document, only something that brings
 * the same messages to all copies in the same order.
 */
export interface RoomCopy {
  readonly room: Room;
  /** Names what the document can hold. Copies with another schema can disagree about an edit. */
  readonly schema: string;
  /** Connects an editor on this device. */
  connect(writer: string, access: 'read' | 'edit', channel: Channel): Peer;
  /** Where a message of an editor goes: into the `order` of all copies, to others as a `signal`, or `here`. */
  reach(message: Uint8Array): 'order' | 'signal' | 'here';
  /** Takes the next message of the order. The result says why this copy refused something in it, or null. */
  take(writer: string, message: Uint8Array): string | null;
  /** Takes a signal of another device. Null when that editor is gone. */
  signal(writer: string, message: Uint8Array | null): void;
  /** All that another copy needs to go on from here. */
  save(): Uint8Array;
}

const VERSION = 1;
const put = (out: Out, bytes: Uint8Array) => out.u(bytes.length).raw(bytes);
const pack = ({ head, parts, log }: Image): Uint8Array =>
  bytesOf((out) => {
    put(out.u(VERSION), head).u(parts.size);
    for (const [id, bytes] of parts) put(out.u(id), bytes);
    out.u(log.length);
    for (const record of log) put(out, record);
  });
function unpack(bytes: Uint8Array): Image {
  const input = new In(bytes);
  if (input.u() !== VERSION) throw new Error('Unknown version of a room');
  const take = () => input.raw(input.u());
  const head = take();
  const parts = new Map(input.list(() => [input.u(), take()] as const));
  return { head, parts, log: input.list(take) };
}

/** Opens a local deterministic room copy for end-to-end encrypted or peer-ordered sync. */
export function openRoomCopy({
  room: name,
  plugins,
  value,
  saved,
  onCheckpoint,
}: RoomCopyOptions): RoomCopy {
  const image = saved ? unpack(saved) : null;
  const store = memoryStore(image);
  const room = createRoom({
    room: name,
    plugins,
    value,
    saved: image,
    store,
    isCopy: true,
    onCheckpoint,
  });
  return {
    room,
    schema: room.schema,
    connect(writer, access, channel) {
      const grant = { actor: userOf(writer), access };
      if (access === 'read') {
        return room.connect({ room: name, writer, grant }, channel);
      }
      // All copies have to come to the same answer, so none of them goes by a grant that only it knows.
      const peer = room.connect({ room: name, writer }, channel);
      channel.tell(grantText(grant));
      return peer;
    },
    reach(message) {
      const kind = new In(message).u();
      if (kind === F.EDIT || kind === F.RESUME) return 'order';
      return kind === F.PRESENCE ? 'signal' : 'here';
    },
    take: (writer, message) => room.replay(writer, message),
    signal: (writer, message) => room.hear(writer, message),
    save() {
      while (room.rest());
      if (!store.image) throw new Error('The room has no document');
      return pack(store.image);
    },
  };
}
