import type { Change, Doc, DocumentJSON, Program } from '../../core/types';
import { THREADS } from '../access';
import {
  Authority,
  BadBytesError,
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

export function readSnapshotImage(authority: Authority): Image {
  const { base, after } = authority.snapshot();
  const [baseFrame] = Held.open([base]);
  if (!baseFrame) throw new BadBytesError('Missing snapshot base');
  const input = new In(baseFrame);
  input.u();
  const head = input.raw(input.u()).slice();
  const parts = new Map<number, Uint8Array>();
  for (let count = input.u(); count; count -= 1) {
    const id = input.u();
    parts.set(id, input.raw(input.u()));
  }
  return {
    head,
    parts,
    log: [...Held.open([authority.names()]), ...Held.open([after])],
  };
}

/** A new room gives all text new names, so a place from another room is wrong here. The quote of a thread finds its text. */
function withoutPlaces(value: DocumentJSON): DocumentJSON {
  const { [THREADS]: threads, ...records } = value.records ?? {};
  if (!threads) return value;
  const kept = Object.entries(threads).map(
    ([id, { anchor: _, visit: __, ...record }]) => [id, record] as const
  );
  return {
    ...value,
    records: { ...records, [THREADS]: Object.fromEntries(kept) },
  };
}

export type RoomOpening = Readonly<{
  authorize: (writer: string, change: Change, next: Doc) => boolean;
  epoch?: string | undefined;
  migrate?: ((value: DocumentJSON) => DocumentJSON) | undefined;
  onLost: (error: StoreError) => void;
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
    onLost,
  }: RoomOpening,
  saved: Image | null
): Authority {
  const shared = { program, room, authorize, onLost };
  const start = (first: DocumentJSON, into?: Store) =>
    new Authority({
      ...shared,
      value: first,
      store: into,
      epoch: epoch ?? crypto.randomUUID(),
    });
  // A room has no undo history, so that place in its store is free for what its schema can hold.
  const history = describeSchema(program);
  const startOver = (first: DocumentJSON) => {
    const authority = start(withoutPlaces(first), store);
    store?.write({ history });
    return authority;
  };
  if (!saved) return startOver(value);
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
  return startOver(migrate(old));
}
