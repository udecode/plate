import {
  type Descendant,
  definePluginPoint,
  type Editor,
  getPluginContributions,
} from '../../facade';

export type EndMatterPartitioner = (
  input: Readonly<{
    endMatter: readonly Descendant[];
    groups: ReadonlyArray<readonly Descendant[]>;
  }>
) => ReadonlyArray<readonly Descendant[]> | undefined;

export const endMatterPartition = definePluginPoint<EndMatterPartitioner>(
  'end-matter-partition'
);

export const partitionEndMatter = (
  editor: Editor,
  endMatter: readonly Descendant[],
  groups: ReadonlyArray<readonly Descendant[]>
): ReadonlyArray<readonly Descendant[]> => {
  if (endMatter.length === 0 || groups.length === 0) {
    return groups.map(() => []);
  }

  let current: ReadonlyArray<readonly Descendant[]> | undefined;

  for (const partition of getPluginContributions(editor, endMatterPartition)) {
    const next = partition({ endMatter, groups });

    if (!next) continue;
    current = current
      ? groups.map((_, index) => {
          const items = current?.[index] ?? [];
          const added = next[index] ?? [];

          if (added.length === 0) return items;
          const seen = new Set(items);

          return [...items, ...added.filter((item) => !seen.has(item))];
        })
      : groups.map((_, index) => next[index] ?? []);
  }

  if (!current) {
    return groups.map((_, index) => (index === 0 ? endMatter : []));
  }

  const assigned = new Set(current.flat());
  const unclaimed = endMatter.filter((node) => !assigned.has(node));

  if (unclaimed.length === 0) return current;

  return current.map((items, index) =>
    index === 0 ? [...items, ...unclaimed] : items
  );
};
