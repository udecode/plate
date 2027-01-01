import {
  createEditor,
  type Doc,
  type Editor,
  type Plugin,
  sessionOf,
} from '../../core';
import { compileProgram } from '../../core/program';
import { memoryStore, Replica } from '../../kernel/log';
import { type Image, labelOf, type RoomStore } from '../log';
import { writerOf } from '../writer';
import { createRoom, type Room } from './room';
import { stripSuggestions } from './strip.internal';

/** What earlier versions kept in documents, and how to take it out of one. */
export type Retired<T> = Readonly<{
  /** The names of its records. */
  collections: readonly string[];
  /** Reads it, and changes nothing. */
  extract: (editor: Editor) => T;
  marks: readonly string[];
  /** Lets a document have it. */
  plugin: Plugin;
  strip: (editor: Editor) => void;
}>;
/** What `cutOverRoom` needs. */
export type RoomCutover<T> = Readonly<{
  /** What the room opens with from now on. */
  plugins: readonly Plugin[];
  retired: Retired<T>;
  /** The name of a room that nobody has open, or an open one, which this closes for good. */
  room: Room | string;
  /** Puts it in its new place. The document loses it only after that. Another try gives the same again. */
  save: (extracted: T) => Promise<void> | void;
  store: RoomStore;
}>;

const USER = 'migration';
/** All of what people wrote, without the marks in it and without the records next to it. */
const wordsIn = (doc: Doc): string => {
  const { children, roots } = doc.toJSON();
  const words: string[] = [];
  JSON.stringify([children, roots], (key, value: unknown) => {
    if (key === 'text') words.push(String(value));
    return value;
  });
  return words.join('');
};

/** Opens another copy of a room, with no network between them. */
async function openCopy(room: Room, plugins: readonly Plugin[]) {
  const editor = createEditor({ plugins, userId: USER });
  const at = { room: room.name, writer: writerOf(USER) };
  const replica = new Replica(sessionOf(editor), at);
  let inbox: Uint8Array[] = [];
  const peer = room.connect(at, {
    close: () => {},
    send: (message) => void inbox.push(message),
    tell: () => {},
  });
  const send = (message: Uint8Array) => void peer.receive(message);
  /** Passes messages on until both copies have the same edits. The room answers once it has stored something. */
  const settle = async () => {
    await room.saved();
    while (inbox.length) {
      const messages = inbox;
      inbox = [];
      for (const message of messages) {
        for (const reply of replica.receive(message, send).reply) send(reply);
      }
      await room.saved();
    }
    if (!replica.joined || replica.pending) {
      throw new Error(`Room ${room.name} did not take what its copy says`);
    }
  };
  send(replica.hello());
  await settle();
  return { editor, settle };
}

/**
 * Moves something out of a stored room, so that its schema can go without it. The suggestions, the names of the text and the
 * epoch stay. The move works on a copy. The store takes all of the result in one step, or nothing when somebody wrote to it
 * meanwhile, and then an error says so and another try can follow. A room that is still open somewhere with the old schema
 * loses its next write, so it does not confirm that edit to anybody. Returns false when the room has the new schema already.
 */
export async function cutOverRoom<T>({
  plugins,
  retired,
  room,
  save,
  store,
}: RoomCutover<T>): Promise<boolean> {
  const name = typeof room === 'string' ? room : room.name;
  if (typeof room !== 'string') {
    room.close();
    await room.saved();
  }
  const image = await store.load();
  const fresh = createRoom({ plugins, room: name });
  const { schema } = fresh;
  fresh.close();
  if (!image || labelOf(image).schema === schema) return false;
  const old = [...plugins, retired.plugin];
  const copy = memoryStore(image);
  const limit = Number.POSITIVE_INFINITY;
  const was = createRoom({
    limit,
    plugins: old,
    room: name,
    saved: image,
    store: copy,
  });
  let now: Room | undefined;
  try {
    const { editor, settle } = await openCopy(was, old);
    const extracted = retired.extract(editor);
    retired.strip(editor);
    await settle();
    await was.saved();
    const saved = stripSuggestions(
      compileProgram(old),
      copy.image as Image,
      retired
    );
    const next = memoryStore(saved);
    // It throws when something is left that the new schema does not have.
    now = createRoom({ plugins, room: name, saved, store: next });
    await now.saved();
    if (
      now.epoch !== was.epoch ||
      wordsIn(now.doc) !== wordsIn(was.doc) ||
      wordsIn(now.proposedDoc) !== wordsIn(was.proposedDoc)
    ) {
      throw new Error('The document has other words now');
    }
    await save(extracted);
    if (!(await store.swap(image, next.image as Image, schema))) {
      throw new Error('Somebody wrote to the room meanwhile');
    }
    await store.saved();
    return true;
  } finally {
    was.close();
    now?.close();
  }
}
