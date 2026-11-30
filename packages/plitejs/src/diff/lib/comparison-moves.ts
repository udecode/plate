import type { ComparisonDocumentIndex } from './comparison-index';
import { COMPARISON_WORD, disjointSets } from './comparison-internal';
import type { PlanWindow } from './comparison-plan';
import type { ComparedChange, ComparisonEffect } from './comparison-types';

type Side = 'after' | 'before';

type TieWindow = Pick<PlanWindow, 'after' | 'before' | 'owners' | 'root'>;

type SideWords = ReturnType<typeof sideWords>;

const LETTER = /\p{L}/u;
const NO_WINDOW = -1;
const MIN_RUN_LENGTH = 3;

const changesCovered = ({ kind }: ComparisonEffect, side: Side) => {
  switch (kind) {
    case 'delete':
    case 'root-delete': {
      return side === 'before';
    }
    case 'insert':
    case 'root-create': {
      return side === 'after';
    }
    case 'text': {
      return true;
    }
    default: {
      return false;
    }
  }
};

const clearCopiedText = (
  changed: ReadonlyMap<string | null, Uint8Array>,
  groups: readonly ComparedChange[]
) => {
  for (const { correspondence } of groups) {
    for (const { after, kind } of correspondence) {
      if (kind !== 'copy') continue;
      for (const { from, root, to } of after) {
        changed.get(root)?.fill(0, from, to);
      }
    }
  }
};

const changedText = (
  groups: readonly ComparedChange[],
  index: ComparisonDocumentIndex,
  side: Side
) => {
  const changed = new Map<string | null, Uint8Array>();

  for (const [root, { length }] of index.roots) {
    changed.set(root, new Uint8Array(length));
  }
  for (const { effects } of groups) {
    for (const effect of effects) {
      if (!changesCovered(effect, side)) continue;
      for (const { from, root, to } of effect[side]) {
        changed.get(root)?.fill(1, from, to);
      }
    }
  }
  if (side === 'after') clearCopiedText(changed, groups);

  return changed;
};

const sideWords = (
  windows: readonly TieWindow[],
  groups: readonly ComparedChange[],
  index: ComparisonDocumentIndex,
  side: Side
) => {
  const within = new Map<string | null, Int32Array>();

  for (const [root, { length }] of index.roots) {
    within.set(root, new Int32Array(length).fill(NO_WINDOW));
  }
  windows.forEach((window, at) => {
    within.get(window.root)?.fill(at, window[side].from, window[side].to);
  });
  const changed = changedText(groups, index, side);
  const blocks = new Map<
    number,
    { held: number[]; text: string; writers: number[] }
  >();

  for (const node of index.nodes) {
    if (node.kind !== 'text') continue;
    const holds = within.get(node.root);
    const changes = changed.get(node.root);

    if (!holds || !changes) continue;
    let block = node.parentIndex;

    while (block !== null && index.nodes[block].inline) {
      block = index.nodes[block].parentIndex;
    }
    const key = block ?? -1 - node.index;
    const entry = blocks.get(key) ?? { held: [], text: '', writers: [] };

    for (const segment of node.textSegments) {
      entry.text += segment.text;
      for (let at = segment.from; at < segment.to; at++) {
        entry.held.push(holds[at]);
        entry.writers.push(changes[at] ? holds[at] : NO_WINDOW);
      }
    }
    blocks.set(key, entry);
  }

  const runWriters = new Map<string, Set<number>>();
  const wholeWords = new Set<string>();
  const counts = new Map<string, number>();
  const holders = new Map<string, ReadonlySet<number>>();
  const addRun = (run: string, writer: number) => {
    if (!LETTER.test(run)) return;
    const set = runWriters.get(run) ?? new Set<number>();

    set.add(writer);
    runWriters.set(run, set);
  };

  for (const { held, text, writers } of blocks.values()) {
    for (const match of text.matchAll(COMPARISON_WORD)) {
      const word = match[0];

      if (!LETTER.test(word)) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
      const end = match.index + word.length;
      const own = writers.slice(match.index, end);

      for (let at = 0, next = 1; at < own.length; at = next, next += 1) {
        while (next < own.length && own[next] === own[at]) next += 1;
        if (own[at] === NO_WINDOW) continue;
        addRun(word.slice(at, next), own[at]);
        if (at === 0 && next === own.length) wholeWords.add(word);
      }
      holders.set(
        word,
        new Set(held.slice(match.index, end).filter((at) => at !== NO_WINDOW))
      );
    }
  }

  const uniqueHolders = new Map<string, ReadonlySet<number>>();

  for (const [word, count] of counts) {
    const held = holders.get(word);

    if (count === 1 && held) uniqueHolders.set(word, held);
  }

  return { runWriters, uniqueHolders, wholeWords };
};

const mutuallyRequired = (
  groups: readonly ComparedChange[],
  indexOf: ReadonlyMap<string, number>
) => {
  const together = disjointSets(groups.length);

  groups.forEach(({ id, requiredChangeIds }, index) => {
    for (const required of requiredChangeIds) {
      const other = indexOf.get(required);

      if (other !== undefined && groups[other].requiredChangeIds.includes(id)) {
        together.join(index, other);
      }
    }
  });

  return together;
};

export const movedWordTies = (
  windows: readonly TieWindow[],
  groups: readonly ComparedChange[],
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex
): ReadonlyArray<readonly string[]> => {
  if (windows.length < 2) return [];

  const indexOf = new Map(groups.map(({ id }, index) => [id, index]));
  const together = mutuallyRequired(groups, indexOf);
  const { find, join } = disjointSets(windows.length);
  const firstTogether = new Map<number, number>();

  windows.forEach(({ owners }, at) => {
    for (const owner of owners) {
      const group = indexOf.get(owner);

      if (group === undefined) continue;
      const root = together.find(group);
      const first = firstTogether.get(root);

      if (first === undefined) firstTogether.set(root, at);
      else join(first, at);
    }
  });

  const initialRoots = new Set<number>();

  for (let at = 0; at < windows.length; at += 1) {
    if (windows[at].owners.length > 0) initialRoots.add(find(at));
  }
  if (initialRoots.size < 2) return [];
  const ties: number[][] = [];
  const tie = (members: readonly number[]) => {
    const roots = new Set(members.map(find));

    if (roots.size < 2) return;
    ties.push([...members]);
    for (const member of members) join(members[0], member);
  };
  const baseRemoved = sideWords(windows, groups, before, 'before');
  const baseAdded = sideWords(windows, groups, after, 'after');
  const oneGroup = (writers: ReadonlySet<number>) =>
    new Set([...writers].map(find)).size === 1;
  const cloneWriters = (source: ReadonlyMap<string, ReadonlySet<number>>) => {
    const copy = new Map<string, Set<number>>();

    for (const [run, writers] of source) {
      copy.set(run, new Set(writers));
    }

    return copy;
  };
  const runsGluedOntoKeptWords = (glued: SideWords, other: SideWords) => {
    const runs: Array<readonly [string, number]> = [];

    for (const [word, writers] of glued.runWriters) {
      if (!glued.wholeWords.has(word) || !oneGroup(writers)) continue;
      const [writer] = writers;

      for (let at = 1; at < word.length; at += 1) {
        for (const [part, rest] of [
          [word.slice(0, at), word.slice(at)],
          [word.slice(at), word.slice(0, at)],
        ]) {
          if (
            part.length >= MIN_RUN_LENGTH &&
            other.wholeWords.has(part) &&
            other.wholeWords.has(rest) &&
            [...(other.runWriters.get(rest) ?? [])].some(
              (keeper) => find(keeper) === find(writer)
            )
          ) {
            runs.push([part, writer]);
          }
        }
      }
    }

    return runs;
  };
  const addRuns = (
    side: SideWords,
    runs: ReadonlyArray<readonly [string, number]>
  ) => {
    for (const [run, writer] of runs) {
      const writers = side.runWriters.get(run) ?? new Set<number>();

      writers.add(writer);
      side.runWriters.set(run, writers);
    }
  };
  const MAX_INDEXED_WORD_LENGTH = 64;
  const wordsKeptInLongerWords = (side: SideWords, other: SideWords) => {
    const affixesByRoot = new Map<number, Set<string>>();
    const longByRoot = new Map<number, string[]>();

    for (const [word, writers] of other.runWriters) {
      if (!other.wholeWords.has(word) || word.length <= MIN_RUN_LENGTH) {
        continue;
      }
      for (const writer of writers) {
        const root = find(writer);

        if (word.length <= MAX_INDEXED_WORD_LENGTH) {
          let affixes = affixesByRoot.get(root);

          if (!affixes) {
            affixes = new Set<string>();
            affixesByRoot.set(root, affixes);
          }
          for (let len = MIN_RUN_LENGTH; len < word.length; len += 1) {
            affixes.add(word.slice(0, len));
            affixes.add(word.slice(word.length - len));
          }
        } else {
          const list = longByRoot.get(root);

          if (list) list.push(word);
          else longByRoot.set(root, [word]);
        }
      }
    }
    const kept: Array<readonly [string, number]> = [];

    for (const [word, writers] of side.runWriters) {
      if (!side.wholeWords.has(word) || word.length < MIN_RUN_LENGTH) continue;
      for (const writer of writers) {
        const root = find(writer);

        if (
          affixesByRoot.get(root)?.has(word) ||
          longByRoot
            .get(root)
            ?.some(
              (grown) =>
                grown.length > word.length &&
                (grown.startsWith(word) || grown.endsWith(word))
            )
        ) {
          kept.push([word, writer]);
        }
      }
    }

    return kept;
  };
  const dropRuns = (
    side: SideWords,
    runs: ReadonlyArray<readonly [string, number]>
  ) => {
    for (const [run, writer] of runs) {
      const writers = side.runWriters.get(run);

      writers?.delete(writer);
      if (writers?.size === 0) side.runWriters.delete(run);
    }
  };

  for (const [word, holders] of baseRemoved.uniqueHolders) {
    const adders = baseAdded.uniqueHolders.get(word);

    if (adders) tie([...holders, ...adders]);
  }

  // Recompute glue and kept-word filters from immutable base word sets while
  // propagating transitive ties to a fixpoint in memory.
  for (;;) {
    const tiesBeforePass = ties.length;
    const removed: SideWords = {
      ...baseRemoved,
      runWriters: cloneWriters(baseRemoved.runWriters),
    };
    const added: SideWords = {
      ...baseAdded,
      runWriters: cloneWriters(baseAdded.runWriters),
    };
    const addedGlue = runsGluedOntoKeptWords(added, removed);
    const removedGlue = runsGluedOntoKeptWords(removed, added);
    const addedKept = wordsKeptInLongerWords(added, removed);
    const removedKept = wordsKeptInLongerWords(removed, added);

    addRuns(added, addedGlue);
    addRuns(removed, removedGlue);
    dropRuns(added, addedKept);
    dropRuns(removed, removedKept);

    let pending: Array<readonly [ReadonlySet<number>, ReadonlySet<number>]> =
      [];

    for (const [run, removers] of removed.runWriters) {
      const adders = added.runWriters.get(run);

      if (
        adders &&
        run.length >= MIN_RUN_LENGTH &&
        (baseRemoved.wholeWords.has(run) || baseAdded.wholeWords.has(run))
      ) {
        pending.push([removers, adders]);
      }
    }

    let reverse = false;

    while (pending.length > 0) {
      const tiesBeforeScan = ties.length;
      const remaining: Array<
        readonly [ReadonlySet<number>, ReadonlySet<number>]
      > = [];
      const count = pending.length;

      for (let index = 0; index < count; index += 1) {
        const entry = pending[reverse ? count - 1 - index : index];
        const [removers, adders] = entry;

        if (oneGroup(removers) && oneGroup(adders)) {
          tie([...removers, ...adders]);
        } else {
          remaining.push(entry);
        }
      }
      if (ties.length === tiesBeforeScan) break;
      pending = remaining;
      reverse = !reverse;
    }

    if (ties.length === tiesBeforePass) break;
  }

  return ties
    .map((members) => {
      const lowest = new Map<number, number>();

      for (const owner of members.flatMap((at) => windows[at].owners)) {
        const group = indexOf.get(owner);

        if (group === undefined) continue;
        const root = together.find(group);

        lowest.set(root, Math.min(lowest.get(root) ?? group, group));
      }

      return [...lowest.values()].map((group) => groups[group].id);
    })
    .filter((owners) => owners.length > 1);
};
