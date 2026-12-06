import type { DocumentIndex } from '../../core/change/document-index';
import type { JsonNode } from '../../core/change/tokens';
import { getDefined } from '../../internal/get-defined';
import type { BookView } from './book';
import { startOf } from './pairs';

/**
 * What a view of a mode reads at its own places of a root: the root it
 * shows, the stored ranges each of its ranges shows and whether it takes
 * away a stored token.
 *
 * @internal
 */
export type ViewPlaces = Readonly<{
  dissolves: (position: number) => boolean;
  index: DocumentIndex;
  readers: (from: number, to: number) => readonly [number, number];
  spans: (from: number, to: number) => ReadonlyArray<readonly [number, number]>;
}>;

/** @internal */
export type PreviewAnchor = Readonly<{ block: JsonNode; rank: number }>;

/**
 * Whether `spans` holds a stored site `[from, to]`, including a zero-width site
 * sitting between two adjacent spans.
 *
 * @internal
 */
export const holdsSite = (
  spans: ReadonlyArray<readonly [number, number]>,
  from: number,
  to: number
) =>
  from < to
    ? spans.some(([head, tail]) => head < to && from < tail)
    : spans.some(([head, tail]) => head < from && from < tail) ||
      (spans.some(([, tail]) => tail === from) &&
        spans.some(([head]) => head === from));

/**
 * The earliest top-level block rank of `root` showing `groupId` in the active
 * view (`places` for a preview, or `stored` when `places` is null).
 *
 * @internal
 */
export const firstShownGroupRank = (
  book: BookView,
  places: ViewPlaces | null,
  root: string,
  groupId: string,
  limitRank?: number
): number | null => {
  if (!places) return book.firstRankIn(root, groupId);

  const inCard = book.inCard(groupId);
  let best = limitRank === undefined ? Number.POSITIVE_INFINITY : limitRank + 1;

  for (const [from, to] of book.groupSpansIn(root, groupId)) {
    const [low, high] = places.readers(from, to);

    for (const entry of places.index.nodeRangesTouching(
      Math.min(low, high),
      Math.max(low, high)
    )) {
      if (entry.path.length !== 1) continue;

      const rank = getDefined(entry.path[0]);

      if (rank >= best) continue;

      const spans = places.spans(entry.from, entry.to);

      if (!holdsSite(spans, from, to)) continue;

      for (const id of book.idsShown(root, spans, places.dissolves)) {
        if (inCard(id)) {
          best = rank;
          break;
        }
      }
    }
  }

  return best <= (limitRank ?? Number.POSITIVE_INFINITY) &&
    Number.isFinite(best)
    ? best
    : null;
};

const seedPreviewAnchors = (
  book: BookView,
  places: ViewPlaces,
  root: string
) => {
  const anchors = new Map<string, PreviewAnchor>();
  const seen = new Set<string>();

  for (const id of book.idsFrom({})) {
    const group = book.groupOf(id);

    if (!group || seen.has(group.id)) continue;
    seen.add(group.id);

    const rank = firstShownGroupRank(book, places, root, group.id);

    if (rank === null) continue;

    const block = places.index.nodes.at(rank);

    if (block !== undefined) {
      anchors.set(group.id, { block, rank });
    }
  }

  return anchors;
};

/**
 * Keep per-root preview card anchors in sync for one subscriber and add to
 * `ranks` only the preview blocks whose anchored card ownership actually moved.
 *
 * @internal
 */
export const syncPreviewAnchors = ({
  anchorsByRoot,
  book,
  changedGroups,
  identity,
  places,
  ranks,
  root,
}: Readonly<{
  anchorsByRoot: Map<string, Map<string, PreviewAnchor>>;
  book: BookView;
  changedGroups: readonly string[];
  identity: (node: JsonNode) => unknown;
  places: ViewPlaces;
  ranks: Set<number>;
  root: string;
}>) => {
  let anchors = anchorsByRoot.get(root);

  if (!anchors) {
    anchors = seedPreviewAnchors(book, places, root);
    anchorsByRoot.set(root, anchors);
    return;
  }

  const candidateGroups = new Set<string>(changedGroups);

  if (ranks.size > 0) {
    for (const rank of [...ranks]) {
      const shownIds = book.idsShown(
        root,
        places.spans(
          startOf(places.index, rank),
          startOf(places.index, rank + 1)
        ),
        places.dissolves
      );

      for (const id of shownIds) {
        const groupId = book.groupOf(id)?.id;

        if (groupId !== undefined) candidateGroups.add(groupId);
      }
    }
  }
  for (const groupId of candidateGroups) {
    if (!book.has(groupId) || book.groupOf(groupId)?.id !== groupId) {
      anchors.delete(groupId);
      continue;
    }

    const nextRank = firstShownGroupRank(book, places, root, groupId);
    const nextBlock =
      nextRank === null ? undefined : places.index.nodes.at(nextRank);
    const nextIdentity =
      nextBlock === undefined ? undefined : identity(nextBlock);
    const previous = anchors.get(groupId);
    const previousIdentity =
      previous === undefined ? undefined : identity(previous.block);

    if (previous !== undefined && nextIdentity !== previousIdentity) {
      if (nextRank !== null) ranks.add(nextRank);
      if (previous.rank < places.index.size) {
        const previousBlock = places.index.nodes.at(previous.rank);

        if (
          previousBlock !== undefined &&
          identity(previousBlock) === previousIdentity
        ) {
          ranks.add(previous.rank);
        }
      }
    }
    if (nextRank === null || nextBlock === undefined) {
      anchors.delete(groupId);
    } else {
      anchors.set(groupId, { block: nextBlock, rank: nextRank });
    }
  }
};
