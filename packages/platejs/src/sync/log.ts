import { bytesOf, type Image, In } from '../kernel/log';

/** What a client and a room share of the kernel's log. */
export {
  Authority,
  BadBytesError,
  bytesOf,
  frames,
  Held,
  type Image,
  In,
  isClientName,
  memoryStore,
  type Out,
  type Store,
  StoreError,
} from '../kernel/log';
export type { RoomStore } from '../kernel/log/store';

/** What the head of a stored copy says about it. */
interface Label {
  readonly version: number;
  /** The writer that the copy belongs to. Empty for a room. */
  readonly owner: string;
  readonly room: string;
  readonly schema: string;
}
const readLabel = (input: In): Label => ({
  version: input.u(),
  owner: input.s(),
  room: input.s(),
  schema: input.s(),
});
export const labelOf = ({ head }: Pick<Image, 'head'>): Label =>
  readLabel(new In(head));
/** The same copy under the name of another schema, which has to allow all that is in it. */
export function relabel(image: Image, schema: string): Image {
  const input = new In(image.head);
  const { version, owner, room } = readLabel(input);
  const rest = input.rest();
  const head = bytesOf((out) =>
    out.u(version).s(owner).s(room).s(schema).raw(rest)
  );
  return { ...image, head };
}
