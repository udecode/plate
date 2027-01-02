import type { Change, Doc, DocumentJSON, Program } from '../../core/types';
import { readParts } from '../../kernel/log/journal';
import { pastOf as openPast } from '../../kernel/log/past';
import {
  Authority,
  BadBytesError,
  bytesOf,
  frames as F,
  Held,
  type Image,
  In,
  labelOf,
  memoryStore,
  relabel,
  type Store,
  type StoreError,
} from '../log';
import { describeSchema, programFor } from './stored-schema';

export const EMPTY: DocumentJSON = {
  children: [{ type: 'paragraph', children: [{ text: '' }] }],
};

export const hasProposalEffect = (change: Change): boolean =>
  change.effects.some(
    ({ key }) => key === 'propose' || key === 'decide' || key === 'switch'
  );

/** What a copy that loads the room now gets to know of its past. */
export function pastOf(program: Program, authority: Authority) {
  const { base, after } = authority.snapshot();
  const [bytes] = Held.open([base]);
  if (!bytes) throw new BadBytesError('Missing snapshot base');
  const input = new In(bytes);
  input.u();
  const image = readParts(input);
  const past = openPast(program, {
    ...image,
    log: Held.open([authority.names(), after]),
  });
  return {
    documents: past.documents,
    base: () =>
      new Held([
        bytesOf((out) => {
          const pages = past.pages();
          out.u(F.BASE).u(image.head.length).raw(image.head).u(pages.size);
          for (const [id, page] of pages) out.u(id).u(page.length).raw(page);
        }),
      ]),
  };
}

export type RoomOpening = Readonly<{
  authorize: (
    writer: string,
    change: Change,
    next: Doc,
    proposed: () => Doc
  ) => boolean;
  epoch?: string | undefined;
  migrate?: ((value: DocumentJSON) => DocumentJSON) | undefined;
  onLost: (error: StoreError) => void;
  onError?: ((error: unknown, writer: string) => void) | undefined;
  program: Program;
  room: string;
  store?: Store | undefined;
  value?: DocumentJSON | undefined;
}>;

/** Opens what is stored, or starts anew. A document of another schema keeps its log when the present one allows it. */
export function openAuthority(
  {
    program,
    room,
    store,
    value = EMPTY,
    epoch,
    migrate,
    authorize,
    onError,
    onLost,
  }: RoomOpening,
  saved: Image | null
): Authority {
  const shared = { program, room, authorize, onError, onLost };
  const start = (
    first: DocumentJSON,
    into?: Store,
    name: string = crypto.randomUUID()
  ) => new Authority({ ...shared, value: first, store: into, epoch: name });
  // A room has no undo history, so that place in its store is free for what its schema can hold.
  const history = describeSchema(program);
  const startOver = (first: DocumentJSON, name?: string) => {
    const authority = start(first, store, name);
    store?.write({ history });
    return authority;
  };
  if (!saved) return startOver(value, epoch);
  const label = labelOf(saved);
  if (label.room !== room) {
    throw new Error(`The store belongs to the room "${label.room}"`);
  }
  const open = (image: Image) =>
    new Authority({ ...shared, value, saved: image, store, epoch: '' });
  // On a copy, so that a document which does not fit leaves the store as it is.
  const read = (image: Image, by = program): DocumentJSON =>
    new Authority({
      ...shared,
      program: by,
      value,
      saved: image,
      store: memoryStore(image),
      epoch: '',
    }).doc.toJSON();
  const schemaOf = (): string => {
    try {
      return start(EMPTY).identity.schema;
    } catch {
      return start(value).identity.schema;
    }
  };
  const schema = schemaOf();
  if (label.schema === schema) {
    const authority = open(saved);
    if (saved.history !== history) store?.write({ history });
    return authority;
  }
  const image = relabel(saved, schema);
  let old = saved.history ? read(saved, programFor(saved.history)) : null;
  let cause: unknown;
  try {
    const now = read(image);
    old ??= now;
    const [is, ...others] = [old, now, start(old).doc.toJSON()].map((each) =>
      JSON.stringify(each)
    );
    if (others.every((each) => each === is)) {
      store?.write({ head: image.head, history });
      return open(image);
    }
  } catch (error) {
    cause = error;
  }
  if (!migrate || !old) {
    throw new Error(
      'The document does not fit the schema any more. Give the room a migrate function.',
      { cause }
    );
  }
  // The host can have named an earlier document like this one, and places in that would then be looked up here.
  return startOver(migrate(old));
}
