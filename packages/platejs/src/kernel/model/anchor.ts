import type { Anchor, Origin } from './types';

export type { Origin };

/** Some characters in a row that one writer typed: the number of the first one, and how many. */
export type NameRun = readonly [writer: string, at: number, size: number];

/** What an anchor names. Without runs it is a place between two characters. */
export function readAnchor({ encoded, epoch }: Anchor) {
  const data = JSON.parse(encoded) as Origin & { runs?: readonly NameRun[] };
  return {
    // Both have to say the same, so an anchor that contradicts itself is from nowhere.
    origin: { room: data.room, epoch: data.epoch === epoch ? epoch : '' },
    runs: data.runs ?? [],
  };
}
