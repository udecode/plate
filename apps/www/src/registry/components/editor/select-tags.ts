import {
  allBlocks,
  byId,
  correctionFacet,
  definePlugin,
  Delete,
  deleteRange,
  elementOf,
  type ElementNode,
  InsertText,
  isElementNode,
  lifecycleFacet,
  linkUrlValidation,
  type NodeJSON,
  type NodeKey,
  override,
  plainTextRule,
  point,
  provide,
  rangeOf,
  type Reader,
  removeNode,
  replace,
  runsIn,
  schemaContribution,
  select,
  selectionOf,
  setProps,
  skipHistory,
  sliceOf,
  span,
  stateOf,
  type Step,
  type Transaction,
} from 'platejs';

export type SelectItem = { url?: string; value: string };

export const tagKey = (value: string) => value.toLowerCase();

let tagIdSequence = 0;

const createTagSlug = (value: string) =>
  tagKey(value)
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '') || 'item';

const createInitialTagId = (value: string, index: number) =>
  `tag-${createTagSlug(value)}-${index}`;

const createTagId = (value: string) => {
  tagIdSequence += 1;

  return `tag-${createTagSlug(value)}-${tagIdSequence}`;
};

const CLEANUP = 'select-editor-cleanup';

export type TagNode = ElementNode & {
  readonly id?: string;
  readonly url?: string;
  readonly value: string;
};

type TagEntry = Readonly<{
  at: number;
  end: number;
  key: NodeKey;
  node: TagNode;
}>;

const isTag = (node: NodeJSON, type: string): node is TagNode =>
  isElementNode(node) && node.type === type && typeof node.value === 'string';

export const tagNodesOf = (
  reader: Reader,
  type: string = TagPlugin.key
): TagEntry[] => {
  const out: TagEntry[] = [];
  const { doc } = stateOf(reader);

  for (const [key, , node] of doc.nodes(span(0, doc.size()))) {
    if (isTag(node, type)) {
      const el = elementOf(reader, key);

      if (el) out.push({ at: el.at, end: el.end, key, node });
    }
  }

  return out;
};

export const TagPlugin = definePlugin({
  key: 'tag',
  build() {
    return [
      schemaContribution(
        {
          element: {
            inline: true,
            properties: {
              id: { kind: 'string' },
              url: {
                kind: 'string',
                strictInitial: true,
                validate: linkUrlValidation.validate,
              },
              value: { kind: 'string', required: true },
            },
            type: 'tag',
            void: true,
          },
        },
        'tag'
      ),
      plainTextRule('tag', {
        encode: ({ node, state }) => {
          const value = typeof node.value === 'string' ? node.value : '';
          let prevWasTag = false;
          for (const entry of state.doc.nodes(span(0, state.doc.size()))) {
            const cur = entry[2];
            if (cur === node) {
              return prevWasTag ? `, ${value}` : value;
            }
            if (isTag(cur, 'tag')) {
              prevWasTag = true;
            } else if (!isElementNode(cur) && cur.text.length > 0) {
              prevWasTag = false;
            } else if (isElementNode(cur) && cur.type !== 'paragraph') {
              prevWasTag = false;
            }
          }
          return value;
        },
      }),
    ];
  },
});

export const toItem = (node: { url?: string; value: string }): SelectItem => ({
  ...(node.url !== undefined && linkUrlValidation.validate(node.url)
    ? { url: node.url }
    : {}),
  value: node.value,
});

const dedupeByTagKey = (items: readonly SelectItem[]) => {
  const seen = new Set<string>();

  return items.filter((item) => {
    const key = tagKey(item.value);

    if (seen.has(key)) return false;
    seen.add(key);

    return true;
  });
};

export const normalizeItems = (items: readonly SelectItem[]): SelectItem[] =>
  dedupeByTagKey(items).map(toItem);

export const sameItems = (a: readonly SelectItem[], b: readonly SelectItem[]) =>
  a.length === b.length &&
  a.every(
    (item, index) => item.value === b[index].value && item.url === b[index].url
  );

const deleteSearchRuns = (
  tx: Transaction,
  isStray: (run: { from: number; to: number }) => boolean
) => {
  const first = allBlocks(tx)[0];
  if (!first || first.end <= first.start) return;

  const runs = [...runsIn(tx.state.doc, span(first.start, first.end))].filter(
    (run) => run.text.length > 0 && isStray(run)
  );

  for (let index = runs.length - 1; index >= 0; index -= 1) {
    deleteRange(tx, span(runs[index].from, runs[index].to));
  }
};

const removeStraySearch = (tx: Transaction) => {
  const sel = rangeOf(selectionOf(tx));
  const selFrom = sel ? Math.min(sel.anchor.pos, sel.focus.pos) : -1;
  const selTo = sel ? Math.max(sel.anchor.pos, sel.focus.pos) : -1;

  deleteSearchRuns(
    tx,
    (run) => sel === null || run.to < selFrom || run.from > selTo
  );
};

/** Returns every tag chip in `editor` in document order, with its link. */
export function getSelectTagItems(editor: Reader): SelectItem[] {
  return tagNodesOf(editor).map(({ node }) => toItem(node));
}

/** Removes the typed search text in a transaction. */
export function clearSelectTagSearch(tx: Transaction): void {
  deleteSearchRuns(tx, () => true);
}

/** Moves the chip identified by `id` before `targetIndex` (or to the end). */
export function moveSelectTag(
  tx: Transaction,
  id: string,
  targetIndex: number
): void {
  const type = TagPlugin.key;
  const entries = tagNodesOf(tx, type);
  const fromIndex = entries.findIndex(({ node }) => node.id === id);

  if (fromIndex === -1) return;

  const clampedTarget = Math.max(0, Math.min(entries.length, targetIndex));

  if (clampedTarget === fromIndex || clampedTarget === fromIndex + 1) {
    return;
  }

  const moved = entries[fromIndex];
  const item = toItem(moved.node);
  const movedId =
    typeof moved.node.id === 'string' && moved.node.id.length > 0
      ? moved.node.id
      : createTagId(item.value);

  removeNode(tx, moved.key);

  const remaining = tagNodesOf(tx, type);
  const insertSlot =
    clampedTarget > fromIndex ? clampedTarget - 1 : clampedTarget;
  const targetEntry = remaining[insertSlot];
  const firstBlock = allBlocks(tx)[0];
  const insertPos = targetEntry ? targetEntry.at : (firstBlock?.end ?? 1);

  replace(tx, insertPos, insertPos, undefined, [
    { children: [{ text: '' }], id: movedId, type, ...item },
  ]);

  select(tx, point(insertPos + 1));
}

/** Clears any search text and inserts a chip at the caret. */
export function pickSelectTag(tx: Transaction, item: SelectItem): void {
  const type = TagPlugin.key;
  clearSelectTagSearch(tx);
  const normalized = toItem(item);
  const tagId = createTagId(normalized.value);
  const firstBlock = allBlocks(tx)[0];
  const minPos = firstBlock ? firstBlock.start : 1;
  const maxPos = firstBlock ? firstBlock.end : minPos;
  const sel = rangeOf(selectionOf(tx));
  const rawPos = sel ? Math.min(sel.anchor.pos, sel.focus.pos) : maxPos;
  const insertPos = Math.max(minPos, Math.min(maxPos, rawPos));

  replace(tx, insertPos, insertPos, undefined, [
    {
      children: [{ text: '' }],
      id: tagId,
      type,
      ...normalized,
    },
  ]);
  select(tx, point(insertPos + 1));
}

/** Removes the chip identified by `id`. */
export function removeSelectTag(tx: Transaction, id: string): void {
  const key =
    byId(tx, id) ?? tagNodesOf(tx).find(({ node }) => node.id === id)?.key;
  if (key) removeNode(tx, key);
}

/** Reconciles the document chips in place to match `items`. */
export function replaceSelectTagItems(
  tx: Transaction,
  items: readonly SelectItem[]
): void {
  const type = TagPlugin.key;
  clearSelectTagSearch(tx);

  const nextItems = normalizeItems(items);
  const nextIndexByKey = new Map(
    nextItems.map((item, index) => [tagKey(item.value), index])
  );
  const current = tagNodesOf(tx, type);
  const keptIndices = new Set<number>();
  let lastNextIndex = -1;

  for (let index = 0; index < current.length; index += 1) {
    const nextIndex = nextIndexByKey.get(tagKey(current[index].node.value));
    if (nextIndex !== undefined && nextIndex > lastNextIndex) {
      keptIndices.add(index);
      lastNextIndex = nextIndex;
    }
  }

  for (let index = current.length - 1; index >= 0; index -= 1) {
    if (!keptIndices.has(index)) {
      removeNode(tx, current[index].key);
    }
  }

  let remaining = tagNodesOf(tx, type);
  let keptCursor = 0;

  for (const target of nextItems) {
    const currentEntry = remaining[keptCursor];

    if (
      currentEntry &&
      tagKey(currentEntry.node.value) === tagKey(target.value)
    ) {
      const updates: Record<string, string | null> = {};
      if (currentEntry.node.value !== target.value) {
        updates.value = target.value;
      }
      if (target.url === undefined) {
        if (currentEntry.node.url !== undefined) updates.url = null;
      } else if (currentEntry.node.url !== target.url) {
        updates.url = target.url;
      }
      if (Object.keys(updates).length > 0) {
        setProps(tx, currentEntry.key, updates);
      }
      keptCursor += 1;
      continue;
    }

    const firstBlock = allBlocks(tx)[0];
    const insertPos = currentEntry ? currentEntry.at : (firstBlock?.end ?? 1);

    replace(tx, insertPos, insertPos, undefined, [
      {
        children: [{ text: '' }],
        id: createTagId(target.value),
        type,
        ...target,
      },
    ]);
    remaining = tagNodesOf(tx, type);
    keptCursor += 1;
  }
}

export const SelectTagPlugin = definePlugin({
  key: 'selectTag',
  requires: [TagPlugin],
  build() {
    return [
      provide(correctionFacet, {
        id: 'select-tag',
        type: '*',
        scope: 'document',
        check(_old, next, _change) {
          const steps: Step[] = [];
          const seen = new Set<string>();
          const ops: Array<
            | { at: number; end: number; kind: 'delete' }
            | { at: number; end: number; kind: 'assign'; node: TagNode }
          > = [];

          for (const [, pos, node] of next.nodes(span(0, next.size()))) {
            if (!isTag(node, TagPlugin.key)) continue;
            const key = tagKey(node.value);
            if (seen.has(key)) {
              ops.push({ at: pos.pos, end: pos.pos + 1, kind: 'delete' });
            } else {
              seen.add(key);
              if (typeof node.id !== 'string' || node.id.length === 0) {
                ops.push({
                  at: pos.pos,
                  end: pos.pos + 1,
                  kind: 'assign',
                  node,
                });
              }
            }
          }

          // Trim leading whitespace on search text runs.
          const totalSize = next.size();
          if (totalSize > 2) {
            for (const run of runsIn(next, span(1, totalSize - 1))) {
              const leading = run.text.length - run.text.trimStart().length;
              if (leading > 0) {
                ops.push({
                  at: run.from,
                  end: run.from + leading,
                  kind: 'delete',
                });
              }
            }
          }

          ops.sort((a, b) => b.at - a.at);

          for (const op of ops) {
            if (op.kind === 'delete') {
              steps.push({
                kind: 'replace',
                range: span(op.at, op.end),
                insert: sliceOf([]),
                fit: 'fit',
              });
            } else {
              steps.push({
                kind: 'replace',
                range: span(op.at, op.end),
                insert: sliceOf([
                  {
                    ...op.node,
                    id: createTagId(op.node.value),
                  },
                ]),
                fit: 'fit',
              });
            }
          }

          return steps;
        },
      }),
      override(InsertText, ({ next, tx }) => {
        skipHistory(tx);
        return next();
      }),
      override(Delete, ({ next, tx }) => {
        const beforeCount = tagNodesOf(tx, TagPlugin.key).length;
        const result = next();
        if (beforeCount === tagNodesOf(tx, TagPlugin.key).length) {
          skipHistory(tx);
        }
        return result;
      }),
      provide(lifecycleFacet, {
        mount({ editor }) {
          const entries = tagNodesOf(editor, TagPlugin.key);
          const seen = new Set<string>();
          const dupes: NodeKey[] = [];
          for (const entry of entries) {
            const k = tagKey(entry.node.value);
            if (seen.has(k)) {
              dupes.push(entry.key);
            } else {
              seen.add(k);
            }
          }
          if (dupes.length === 0) return;
          editor.update(
            (tx) => {
              for (const k of dupes) removeNode(tx, k);
            },
            { save: false, tags: [CLEANUP] }
          );
        },
        // A caret move or a commit that moved the caret and typed leaves old search behind.
        onCommit({ editor, receipt }) {
          if (receipt.change.tags.includes(CLEANUP)) {
            return;
          }

          editor.update(removeStraySearch, { save: false, tags: [CLEANUP] });
        },
      }),
    ];
  },
});

export const createValue = (type: string, items: readonly SelectItem[]) => [
  {
    children: [
      { text: '' },
      ...items.flatMap((item, index) => [
        {
          children: [{ text: '' }],
          id: createInitialTagId(item.value, index),
          type,
          ...toItem(item),
        },
        { text: '' },
      ]),
    ],
    type: 'paragraph',
  },
];

export const projectItems = (
  children: readonly NodeJSON[],
  type: string
): SelectItem[] => {
  const items: SelectItem[] = [];
  const visit = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      if (isTag(node, type)) items.push(toItem(node));
      else if (isElementNode(node)) visit(node.children);
    }
  };

  visit(children);

  return items;
};
