'use client';

import { cn } from 'cn';
import { Fzf } from 'fzf';
import { ArrowUpRightIcon, PlusIcon, XIcon } from 'lucide-react';
import {
  BaseLinkPlugin,
  type Descendant,
  editorCommands,
  getLinkHref,
  linkUrlValidation,
  type Path,
  type PluginTransaction,
  property,
  type Reader,
  type TextNode,
  type Transaction,
  isElementNode,
  isElementType,
  isTextNode,
  pathEquals,
  pathIsBefore,
  pathNext,
  blurEditor,
  focusEditor,
  nodesEntries,
  nodesGet,
  nodesInsert,
  nodesRemove,
  nodesSet,
  nodesSome,
  nodesUnset,
  pointsEnd,
  selectionSet,
  textDelete,
  textString,
} from 'platejs';
import { isHotkey } from 'platejs/dom';
import { CollabHistoryPlugin } from 'platejs/history';
import {
  definePlugin,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorContainerRef,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';

import { Editor, EditorContainer } from './editor';

export type SelectItem = { url?: string; value: string };

type Option = SelectItem & { create?: true };

const tagKey = (value: string) => value.toLowerCase();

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

const CREATE_MIN_LENGTH = 2;
const DEFAULT_LIMIT = 100;

const RECEIVE = 'select-editor-receive';
const CLEANUP = 'select-editor-cleanup';
const TAG_DRAG_MIME = 'application/x-select-editor-tag';

const readTagDragId = (dataTransfer: DataTransfer | null) => {
  if (!dataTransfer) return null;

  try {
    return dataTransfer.getData(TAG_DRAG_MIME) || null;
  } catch {
    return null;
  }
};

const hasTagDragMime = (dataTransfer: DataTransfer | null) =>
  Boolean(
    dataTransfer && Array.from(dataTransfer.types).includes(TAG_DRAG_MIME)
  );

// Resolves chip insertion slot from DOM chip rects instead of caretRangeFromPoint,
// which returns a bogus paragraph offset past inline-flex void chips in WebKit.
const resolveTagDropIndex = (
  container: HTMLElement,
  clientX: number,
  clientY: number
): number => {
  const chips = Array.from(
    container.querySelectorAll<HTMLElement>('[data-tag-id]')
  );

  if (chips.length === 0) return 0;

  const isRtl =
    container.ownerDocument.defaultView?.getComputedStyle(container)
      .direction === 'rtl';

  const rows: Array<{
    bottom: number;
    items: Array<{ index: number; rect: DOMRect }>;
    top: number;
  }> = [];

  for (let index = 0; index < chips.length; index += 1) {
    const rect = chips[index].getBoundingClientRect();

    if (rect.width === 0 && rect.height === 0) continue;

    const currentRow = rows.at(-1);

    if (
      currentRow &&
      rect.top < currentRow.bottom - 2 &&
      rect.bottom > currentRow.top + 2
    ) {
      currentRow.items.push({ index, rect });
      currentRow.top = Math.min(currentRow.top, rect.top);
      currentRow.bottom = Math.max(currentRow.bottom, rect.bottom);
    } else {
      rows.push({
        bottom: rect.bottom,
        items: [{ index, rect }],
        top: rect.top,
      });
    }
  }

  const lastRow = rows.at(-1);

  if (!lastRow) return 0;
  if (clientY < rows[0].top) return 0;
  if (clientY > lastRow.bottom) return chips.length;

  let row = rows[0];
  let minDistance = Number.POSITIVE_INFINITY;

  for (const candidate of rows) {
    const distance =
      clientY < candidate.top
        ? candidate.top - clientY
        : clientY > candidate.bottom
          ? clientY - candidate.bottom
          : 0;

    if (distance < minDistance) {
      minDistance = distance;
      row = candidate;
    }
  }

  for (const item of row.items) {
    const midX = item.rect.left + item.rect.width / 2;

    if (isRtl ? clientX > midX : clientX < midX) {
      return item.index;
    }
  }

  const lastItem = row.items.at(-1);

  return lastItem ? lastItem.index + 1 : chips.length;
};

const EMPTY_ITEMS: readonly SelectItem[] = [];

const FIRST_OPTION = { key: '', search: '' };

const HANDLED_NO_REFOCUS = { kind: 'none' } as const;

const isTag = (
  node: Descendant,
  type: string
): node is Descendant & { url?: string; value: string } =>
  isElementType(node, type) && typeof node.value === 'string';

const hasPrecedingTag = (
  siblings: readonly Descendant[] | undefined,
  path: Path,
  type: string
) => {
  if (!siblings) return false;

  for (let index = (path.at(-1) ?? 0) - 1; index >= 0; index -= 1) {
    const sibling = siblings[index];

    if (isTextNode(sibling)) {
      if (sibling.text.length === 0) continue;

      return false;
    }

    return isTag(sibling, type);
  }

  return false;
};

export const TagPlugin = definePlugin('tag', {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      plainText: {
        encode: ({ document, node, parent, path, root }) => {
          const siblings =
            parent?.children ??
            (root === 'main' ? document.children : undefined);

          return hasPrecedingTag(siblings, path, type)
            ? `, ${node.value}`
            : node.value;
        },
      },
    }),
  schema: {
    element: {
      properties: {
        id: property.string(),
        url: property.string(linkUrlValidation),
        value: property.string({ required: true }),
      },
      void: 'inline',
    },
  },
});

function TagBadge({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'inline-flex h-6 min-w-0 items-center gap-1 rounded-full border border-border/60 bg-secondary/80 pr-1.5 pl-2.5 text-[13px]/4 font-medium text-secondary-foreground transition-colors',
        'in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-offset-0',
        className
      )}
      {...props}
    />
  );
}

function ReadOnlyTag({
  href,
  value,
}: {
  href: string | undefined;
  value: string;
}) {
  // Without a trailing icon, wider padding keeps the chip as wide as it is while editing.
  if (href === undefined) {
    return (
      <TagBadge className="px-4.5">
        <span className="truncate">{value}</span>
      </TagBadge>
    );
  }

  return (
    <a
      className="group/link flex min-w-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      href={href}
    >
      <TagBadge className="group-hover/link:border-border group-hover/link:bg-secondary">
        <span className="truncate">{value}</span>
        <ArrowUpRightIcon className="m-0.5 size-3 shrink-0 text-muted-foreground transition-colors group-hover/link:text-foreground" />
      </TagBadge>
    </a>
  );
}

function ConfiguredReadOnlyTag({ url, value }: { url: string; value: string }) {
  const allowedSchemes = usePluginStore(BaseLinkPlugin, 'allowedSchemes');

  return (
    <ReadOnlyTag href={getLinkHref(url, { allowedSchemes })} value={value} />
  );
}

const toItem = (node: { url?: string; value: string }): SelectItem => ({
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

const normalizeItems = (items: readonly SelectItem[]): SelectItem[] =>
  dedupeByTagKey(items).map(toItem);

const sameItems = (a: readonly SelectItem[], b: readonly SelectItem[]) =>
  a.length === b.length &&
  a.every(
    (item, index) => item.value === b[index].value && item.url === b[index].url
  );

const isSearchText = (node: Descendant): node is TextNode =>
  isTextNode(node) && node.text.length > 0;

const deleteTextEntries = (
  tx: PluginTransaction,
  entries: ReadonlyArray<readonly [TextNode, Path]>
) => {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const [node, path] = entries[index];

    textDelete(tx, {
      at: {
        anchor: { offset: 0, path },
        focus: { offset: node.text.length, path },
      },
    });
  }
};

const clearSearchText = (tx: PluginTransaction) => {
  const entries = Array.from(nodesEntries(tx, { at: [], match: isSearchText }));

  if (entries.length > 0) deleteTextEntries(tx, entries);
};

const removeStraySearch = (tx: PluginTransaction) => {
  const selection = tx.selection();
  const selected = selection
    ? Array.from(nodesEntries(tx, { at: selection, match: isTextNode })).map(
        ([, path]) => path
      )
    : [];
  const entries = Array.from(
    nodesEntries(tx, {
      at: [],
      match: (node, path): node is TextNode =>
        isSearchText(node) &&
        !selected.some((selectedPath) => pathEquals(selectedPath, path)),
    })
  );

  if (entries.length > 0) deleteTextEntries(tx, entries);
};

/** Returns every tag chip in `editor` in document order, with its link. */
export function getSelectTagItems(editor: Reader): SelectItem[] {
  return Array.from(
    nodesEntries(editor, { at: [], type: SelectTagPlugin })
  ).map(([node]) =>
    toItem(node as { readonly url?: string; readonly value: string })
  );
}

/** Removes the typed search text in a transaction. */
export function clearSelectTagSearch(tx: Transaction): void {
  clearSearchText(tx);
}

/** Moves the chip identified by `id` before `targetIndex` (or to the end). */
export function moveSelectTag(
  tx: Transaction,
  id: string,
  targetIndex: number
): void {
  const type = SelectTagPlugin.name;
  const entries = Array.from(
    nodesEntries(tx, { at: [], type: SelectTagPlugin })
  );
  const fromIndex = entries.findIndex(([node]) => node.id === id);

  if (fromIndex === -1) return;

  const clampedTarget = Math.max(0, Math.min(entries.length, targetIndex));

  if (clampedTarget === fromIndex || clampedTarget === fromIndex + 1) {
    return;
  }

  const [movedNode, fromPath] = entries[fromIndex];
  const item = toItem(movedNode);
  const movedId =
    typeof movedNode.id === 'string' && movedNode.id.length > 0
      ? movedNode.id
      : createTagId(item.value);

  nodesRemove(tx, { at: fromPath });

  const remaining = Array.from(
    nodesEntries(tx, { at: [], type: SelectTagPlugin })
  );
  const insertSlot =
    clampedTarget > fromIndex ? clampedTarget - 1 : clampedTarget;
  const targetEntry = remaining[insertSlot];
  const root = nodesGet(tx, [0])?.[0];
  const childCount = isElementNode(root) ? root.children.length : 0;
  const insertAt = targetEntry ? targetEntry[1] : [0, childCount];

  nodesInsert(
    tx,
    [{ children: [{ text: '' }], id: movedId, type, ...item }, { text: '' }],
    { at: insertAt }
  );

  const after = Array.from(nodesEntries(tx, { at: [], type: SelectTagPlugin }));
  const placed = after[insertSlot];

  if (placed) {
    const nextPath = pathNext(placed[1]);

    if (nodesGet(tx, nextPath)) {
      selectionSet(tx, {
        anchor: { offset: 0, path: nextPath },
        focus: { offset: 0, path: nextPath },
      });
    }
  }
}

/** Clears any search text and inserts a chip at the caret. */
export function pickSelectTag(tx: Transaction, item: SelectItem): void {
  const type = SelectTagPlugin.name;
  clearSearchText(tx);
  const normalized = toItem(item);
  const tagId = createTagId(normalized.value);
  nodesInsert(tx, {
    children: [{ text: '' }],
    id: tagId,
    type,
    ...normalized,
  });
  const placed = Array.from(
    nodesEntries(tx, { at: [], type: SelectTagPlugin })
  ).find(([node]) => node.id === tagId);
  if (placed) {
    const nextPath = pathNext(placed[1]);
    if (nodesGet(tx, nextPath)) {
      selectionSet(tx, {
        anchor: { offset: 0, path: nextPath },
        focus: { offset: 0, path: nextPath },
      });
    }
  }
}

/** Removes the chip identified by `id`. */
export function removeSelectTag(tx: Transaction, id: string): void {
  const match = Array.from(
    nodesEntries(tx, { at: [], type: SelectTagPlugin })
  ).find(([node]) => node.id === id);

  if (match) {
    nodesRemove(tx, { at: match[1] });
  } else {
    nodesRemove(tx, { at: { id } });
  }
}

/** Reconciles the document chips in place to match `items`. */
export function replaceSelectTagItems(
  tx: Transaction,
  items: readonly SelectItem[]
): void {
  const type = SelectTagPlugin.name;
  clearSearchText(tx);

  const nextItems = normalizeItems(items);
  const nextIndexByKey = new Map(
    nextItems.map((item, index) => [tagKey(item.value), index])
  );
  const current = Array.from(
    nodesEntries(tx, { at: [], type: SelectTagPlugin })
  );
  const keptIndices = new Set<number>();
  let lastNextIndex = -1;

  for (let index = 0; index < current.length; index += 1) {
    const nextIndex = nextIndexByKey.get(tagKey(current[index][0].value));

    if (nextIndex !== undefined && nextIndex > lastNextIndex) {
      keptIndices.add(index);
      lastNextIndex = nextIndex;
    }
  }

  for (let index = current.length - 1; index >= 0; index -= 1) {
    if (!keptIndices.has(index)) {
      nodesRemove(tx, { at: current[index][1] });
    }
  }

  let remaining = Array.from(
    nodesEntries(tx, { at: [], type: SelectTagPlugin })
  );
  let keptCursor = 0;

  for (const target of nextItems) {
    const currentEntry = remaining[keptCursor];

    if (
      currentEntry &&
      tagKey(currentEntry[0].value) === tagKey(target.value)
    ) {
      const [node, path] = currentEntry;

      if (node.value !== target.value) {
        nodesSet(tx, { value: target.value }, { at: path });
      }
      if (target.url === undefined) {
        if (node.url !== undefined) nodesUnset(tx, 'url', { at: path });
      } else if (node.url !== target.url) {
        nodesSet(tx, { url: target.url }, { at: path });
      }

      keptCursor += 1;
      continue;
    }

    const root = nodesGet(tx, [0])?.[0];
    const childCount = isElementNode(root) ? root.children.length : 0;
    const insertAt = currentEntry ? currentEntry[1] : [0, childCount];

    nodesInsert(
      tx,
      [
        {
          children: [{ text: '' }],
          id: createTagId(target.value),
          type,
          ...target,
        },
        { text: '' },
      ],
      { at: insertAt }
    );
    remaining = Array.from(nodesEntries(tx, { at: [], type: SelectTagPlugin }));
    keptCursor += 1;
  }
}

export const SelectTagPlugin = TagPlugin.extend(
  ({ editor, plugin, schema: { type } }) => ({
    commands: ({ around }) => {
      const readTagItems = (reader: Reader): SelectItem[] =>
        Array.from(
          nodesEntries(reader, { at: [], type: plugin }) as Iterable<
            readonly [{ url?: string; value: string }, Path]
          >
        ).map(([node]) => toItem(node));

      return [
        around(editorCommands.insertText, ({ next, state }) => {
          const before = readTagItems(state);
          const result = next();

          return result === false
            ? false
            : state.transaction.extend(result, (tx) => {
                if (sameItems(before, readTagItems(tx))) {
                  tx.tags.add('history-skip');
                }
              });
        }),
        around(editorCommands.delete, ({ next, state }) => {
          const before = readTagItems(state);
          const result = next();

          return result === false
            ? false
            : state.transaction.extend(result, (tx) => {
                if (sameItems(before, readTagItems(tx))) {
                  tx.tags.add('history-skip');
                }
              });
        }),
        around(editorCommands.deleteSlice, ({ next, state }) => {
          const before = readTagItems(state);
          const result = next();

          return result === false
            ? false
            : state.transaction.extend(result, (tx) => {
                if (sameItems(before, readTagItems(tx))) {
                  tx.tags.add('history-skip');
                }
              });
        }),
        around(editorCommands.replaceSlice, ({ next, state }) => {
          const before = readTagItems(state);
          const result = next();

          return result === false
            ? false
            : state.transaction.extend(result, (tx) => {
                if (sameItems(before, readTagItems(tx))) {
                  tx.tags.add('history-skip');
                }
              });
        }),
        around(editorCommands.transposeCharacter, ({ next, state }) => {
          const before = readTagItems(state);
          const result = next();

          return result === false
            ? false
            : state.transaction.extend(result, (tx) => {
                if (sameItems(before, readTagItems(tx))) {
                  tx.tags.add('history-skip');
                }
              });
        }),
      ];
    },
    corrections: [
      {
        event: 'content',
        correct({ entry: [node, path], tx }) {
          if (isTag(node, type)) {
            const key = tagKey(node.value);
            const isDuplicate = (candidate: Descendant, candidatePath: Path) =>
              isTag(candidate, type) &&
              tagKey(candidate.value) === key &&
              !pathEquals(candidatePath, path);
            const hasEarlierDuplicate = nodesSome(tx, {
              at: [],
              match: (candidate, candidatePath) =>
                isDuplicate(candidate, candidatePath) &&
                pathIsBefore(candidatePath, path),
            });

            if (hasEarlierDuplicate) {
              nodesRemove(tx, { at: path });
            } else {
              nodesRemove(tx, { at: [], match: isDuplicate });

              if (typeof node.id !== 'string' || node.id.length === 0) {
                nodesSet(tx, { id: createTagId(node.value) }, { at: path });
              }
            }

            return;
          }
          if (!isSearchText(node)) return;

          const leadingWhitespace =
            node.text.length - node.text.trimStart().length;
          const selection = tx.selection();

          if (leadingWhitespace > 0) {
            const selectionAnchor = selection
              ? tx.anchor(selection, {
                  association: 'inward',
                  deletion: 'nearest',
                })
              : null;

            textDelete(tx, {
              at: {
                anchor: { offset: 0, path },
                focus: { offset: leadingWhitespace, path },
              },
            });

            const nextSelection = selectionAnchor?.resolve();

            if (nextSelection) selectionSet(tx, nextSelection);
          }
          // A commit that moves the caret and types leaves the old search in
          // a leaf this correction never visits.
          if (selection) removeStraySearch(tx);
        },
      },
    ],
    on: {
      // A caret move commits no content, so no correction runs.
      commit({ commit }) {
        const caretOnly = !commit.changed.hasAny('document');

        if (!caretOnly || commit.tags.includes(CLEANUP)) return;

        editor.update({ history: 'skip', tags: CLEANUP }, removeStraySearch);
      },
    },
  })
);

export function TagElement(props: EditorElementProps<typeof TagPlugin>) {
  const { editor, element } = props;
  const readOnly = useEditorReadOnly();

  const editableTag = (
    <TagBadge className={cn(!element.id && 'px-4.5')}>
      <span className="truncate">{element.value}</span>
      {element.id ? (
        <button
          aria-label={`Remove ${element.value}`}
          className="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors after:absolute after:-inset-1 hover:bg-foreground/10 hover:text-foreground focus:outline-none"
          tabIndex={-1}
          type="button"
          onClick={(event) => {
            event.stopPropagation();

            const { id } = element;

            if (!id) return;

            if (editor.plugin(SelectTagPlugin).installed) {
              editor.update({ history: 'new-batch' }, (tx) => {
                removeSelectTag(tx, id);
              });
            } else {
              editor.update({ history: 'new-batch' }, (tx) => {
                nodesRemove(tx, { at: { id } });
              });
            }

            focusEditor(editor);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </TagBadge>
  );

  return (
    <EditorElement
      {...props}
      className={cn(
        'group/selected mx-0.5 inline-flex max-w-[calc(100%-4px)] select-none',
        readOnly ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      )}
      attributes={{
        ...props.attributes,
        'data-tag-id': element.id,
        draggable: !readOnly,
      }}
    >
      <span className="flex min-w-0" contentEditable={false}>
        {!readOnly ? (
          editableTag
        ) : element.url && editor.plugin(BaseLinkPlugin).installed ? (
          <ConfiguredReadOnlyTag url={element.url} value={element.value} />
        ) : (
          <ReadOnlyTag
            href={element.url ? getLinkHref(element.url) : undefined}
            value={element.value}
          />
        )}
      </span>
      {props.children}
    </EditorElement>
  );
}

const createValue = (type: string, items: readonly SelectItem[]) => [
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

const projectItems = (
  children: readonly Descendant[],
  type: string
): SelectItem[] => {
  const items: SelectItem[] = [];
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (isTag(node, type)) items.push(toItem(node));
      else if (isElementNode(node)) visit(node.children);
    }
  };

  visit(children);

  return items;
};

const normalizeLimit = (limit: number) => {
  if (limit === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (!Number.isFinite(limit)) return DEFAULT_LIMIT;

  return Math.max(1, Math.floor(limit));
};

const getOptionState = (
  catalog: readonly SelectItem[],
  chips: readonly SelectItem[],
  search: string,
  { creatable, limit }: { creatable: boolean; limit: number }
): {
  hiddenCount: number;
  options: Option[];
  totalMatches: number;
  visibleCatalogCount: number;
} => {
  const maxItems = normalizeLimit(limit);
  const query = search.trim().replaceAll(/\s+/g, ' ');
  const selected = new Set(chips.map((chip) => tagKey(chip.value)));
  const known = new Set<string>();
  const available: SelectItem[] = [];

  for (const item of catalog) {
    const key = tagKey(item.value);

    if (known.has(key)) continue;
    known.add(key);
    if (!selected.has(key)) available.push(item);
  }

  const createOption: Option | null =
    creatable &&
    query.length >= CREATE_MIN_LENGTH &&
    !known.has(tagKey(query)) &&
    !selected.has(tagKey(query))
      ? { create: true, value: query }
      : null;

  if (!query) {
    const totalMatches = available.length;
    const visibleCatalog = available.slice(0, maxItems);

    return {
      hiddenCount: Math.max(0, totalMatches - visibleCatalog.length),
      options: visibleCatalog,
      totalMatches,
      visibleCatalogCount: visibleCatalog.length,
    };
  }

  const matches = new Fzf(available, {
    casing: 'case-insensitive',
    selector: (option) => option.value,
    sort: false,
  }).find(query);
  const totalMatches = matches.length;
  const visibleCatalog =
    totalMatches > maxItems
      ? [...matches]
          .sort(
            (a, b) =>
              b.score - a.score ||
              a.item.value.length - b.item.value.length ||
              a.start - b.start
          )
          .slice(0, maxItems)
          .map((result) => result.item)
      : matches.map((result) => result.item);

  return {
    hiddenCount: Math.max(0, totalMatches - visibleCatalog.length),
    options: createOption ? [...visibleCatalog, createOption] : visibleCatalog,
    totalMatches,
    visibleCatalogCount: visibleCatalog.length,
  };
};

type SelectEditorProps = Omit<
  React.ComponentProps<typeof Editor>,
  | 'aria-activedescendant'
  | 'aria-autocomplete'
  | 'aria-controls'
  | 'aria-expanded'
  | 'aria-haspopup'
  | 'aria-multiline'
  | 'defaultValue'
  | 'role'
  | 'value'
  | 'variant'
> & {
  /** Allow creating new labels from typed search in the menu. Defaults to false. */
  creatable?: boolean;
  /** The labels the menu offers. */
  items?: readonly SelectItem[];
  /** Maximum catalog options rendered in the menu. Defaults to 100. */
  limit?: number;
  /**
   * Called with the chips after each change made in the field. A controlled
   * parent must update `value` synchronously: the field writes `value` back
   * whenever it differs from the chips, so a value set in a transition first
   * reverts the change.
   */
  onValueChange?: (items: SelectItem[]) => void;
} & (
    | { defaultValue?: never; value: readonly SelectItem[] }
    | { defaultValue?: readonly SelectItem[]; value?: never }
  );

/**
 * A one-line editor whose value is a list of chips, with a menu that filters
 * `items` by the typed search.
 */
export function SelectEditor({
  defaultValue,
  value,
  onValueChange,
  ...props
}: SelectEditorProps) {
  const editor = useCreateEditor(
    {
      plugins: [
        CollabHistoryPlugin,
        SelectTagPlugin.configure({ component: TagElement }),
      ],
      initialValue: createValue(
        TagPlugin.name,
        normalizeItems(value ?? defaultValue ?? EMPTY_ITEMS)
      ),
    },
    []
  );

  return (
    <EditorRoot
      onValueChange={({ commit }) => {
        if (commit.tags.includes(RECEIVE)) return;

        const items = projectItems(commit.after.children, TagPlugin.name);

        if (
          !sameItems(
            projectItems(commit.before.children, TagPlugin.name),
            items
          )
        ) {
          onValueChange?.(items);
        }
      }}
      editor={editor}
    >
      <SelectEditorField value={value} {...props} />
    </EditorRoot>
  );
}

function SelectEditorField({
  className,
  creatable = false,
  items: catalog = EMPTY_ITEMS,
  limit = DEFAULT_LIMIT,
  readOnly,
  value,
  onBlur,
  onDragEnd,
  onDragStart,
  onFocus,
  onKeyDown,
  ...props
}: Omit<SelectEditorProps, 'defaultValue' | 'onValueChange' | 'value'> & {
  value?: readonly SelectItem[];
}) {
  const editor = useEditor();
  const containerRef = useEditorContainerRef();
  const [anchor, setAnchor] = React.useState<HTMLDivElement | null>(null);
  const draggedTagIdRef = React.useRef<string | null>(null);
  const lastDropIndexRef = React.useRef<number | null>(null);
  const listId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(FIRST_OPTION);
  const chips = useEditorSelector((current) => getSelectTagItems(current), {
    equalityFn: sameItems,
  });
  const search = useEditorSelector((current) => textString(current, []));
  const { hiddenCount, options, totalMatches, visibleCatalogCount } =
    React.useMemo(
      () => getOptionState(catalog, chips, search, { creatable, limit }),
      [catalog, chips, creatable, limit, search]
    );
  const hasSearch = search.trim().length > 0;
  const menuOpen = open && !readOnly && (options.length > 0 || hasSearch);
  const activeFound =
    active.search === search
      ? options.findIndex((option) => tagKey(option.value) === active.key)
      : -1;
  const activeIndex = Math.max(0, activeFound);
  const activeIsDefault = activeFound < 0;
  const optionId = (index: number) => `${listId}-${index}`;

  // The editable accepts focus only once the editor applies the readOnly prop, one commit later.
  const appliedReadOnly = useEditorReadOnly();
  const prevReadOnlyRef = React.useRef(appliedReadOnly);
  React.useEffect(() => {
    if (prevReadOnlyRef.current && !appliedReadOnly) {
      const end = pointsEnd(editor, []);
      if (end) {
        editor.update((tx) => {
          selectionSet(tx, end);
        });
      }
      focusEditor(editor);
    }
    prevReadOnlyRef.current = appliedReadOnly;
  }, [appliedReadOnly, editor]);

  React.useLayoutEffect(() => {
    if (value === undefined) return;

    const items = normalizeItems(value);

    if (sameItems(getSelectTagItems(editor), items)) return;

    editor.update({ history: 'skip', tags: RECEIVE }, (tx) => {
      replaceSelectTagItems(tx, items);
    });
  }, [chips, editor, value]);

  const pick = (option: Option) => {
    editor.update({ history: 'skip' }, (tx) => {
      clearSelectTagSearch(tx);
    });
    editor.update({ history: 'new-batch' }, (tx) => {
      pickSelectTag(tx, toItem(option));
    });
  };

  const moveActive = (step: number) => {
    if (options.length === 0) return;

    const index = (activeIndex + step + options.length) % options.length;

    setActive({ key: tagKey(options[index].value), search });
    document
      .getElementById(optionId(index))
      ?.scrollIntoView({ block: 'nearest' });
  };

  React.useEffect(() => {
    if (!menuOpen || options.length === 0 || !activeIsDefault) return;

    document
      .getElementById(`${listId}-0`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIsDefault, listId, menuOpen, options]);

  return (
    <EditorContainer
      ref={setAnchor}
      variant="select"
      onDragOverCapture={(event) => {
        if (readOnly || !draggedTagIdRef.current) {
          if (readOnly || !hasTagDragMime(event.dataTransfer)) return;
          const candidateId = readTagDragId(event.dataTransfer);
          const ownsCandidate =
            candidateId !== null &&
            Array.from(
              nodesEntries(editor, { at: [], type: SelectTagPlugin })
            ).some(([node]) => node.id === candidateId);

          if (!ownsCandidate) return;
        }

        // native-override: HTML5 dragover requires preventDefault so Safari/iPad accepts drops past the last chip.
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';

        if (
          containerRef.current &&
          (event.clientX !== 0 || event.clientY !== 0)
        ) {
          lastDropIndexRef.current = resolveTagDropIndex(
            containerRef.current,
            event.clientX,
            event.clientY
          );
        }
      }}
      onDropCapture={(event) => {
        const candidateId =
          draggedTagIdRef.current ?? readTagDragId(event.dataTransfer);

        if (readOnly || !candidateId) return;

        const ownsDraggedTag =
          draggedTagIdRef.current === candidateId ||
          Array.from(
            nodesEntries(editor, { at: [], type: SelectTagPlugin })
          ).some(([node]) => node.id === candidateId);

        if (!ownsDraggedTag) return;

        // native-override: SelectEditor owns internal chip reorder on drop so WebKit does not insert plain text.
        event.preventDefault();
        event.stopPropagation();
        draggedTagIdRef.current = null;

        const targetIndex =
          containerRef.current && (event.clientX !== 0 || event.clientY !== 0)
            ? resolveTagDropIndex(
                containerRef.current,
                event.clientX,
                event.clientY
              )
            : lastDropIndexRef.current;

        lastDropIndexRef.current = null;

        if (targetIndex !== null) {
          editor.update({ history: 'new-batch' }, (tx) => {
            moveSelectTag(tx, candidateId, targetIndex);
          });
          focusEditor(editor);
        }
      }}
    >
      <Editor
        className={className}
        variant="select"
        readOnly={readOnly}
        {...props}
        {...(readOnly
          ? {}
          : {
              'aria-activedescendant':
                menuOpen && options.length > 0
                  ? optionId(activeIndex)
                  : undefined,
              'aria-autocomplete': 'list' as const,
              'aria-controls': menuOpen ? listId : undefined,
              'aria-expanded': menuOpen,
              'aria-haspopup': 'listbox' as const,
              role: 'combobox',
            })}
        aria-multiline={undefined}
        onBlur={(event, context) => {
          setOpen(false);
          editor.update({ history: 'skip' }, (tx) => {
            clearSelectTagSearch(tx);
          });
          onBlur?.(event, context);
        }}
        onDragEnd={(event, context) => {
          draggedTagIdRef.current = null;
          lastDropIndexRef.current = null;
          return onDragEnd?.(event, context);
        }}
        onDragStart={(event, context) => {
          if (!readOnly) {
            const target =
              event.target instanceof Element
                ? event.target
                : event.target instanceof Node
                  ? event.target.parentElement
                  : null;
            const chip = target?.closest<HTMLElement>('[data-tag-id]');
            const id = chip?.getAttribute('data-tag-id');

            if (id && chip && containerRef.current?.contains(chip)) {
              const entry = Array.from(
                nodesEntries(editor, { at: [], type: SelectTagPlugin })
              ).find(([node]) => node.id === id);

              if (entry) {
                draggedTagIdRef.current = id;
                lastDropIndexRef.current = null;
                event.dataTransfer.effectAllowed = 'copyMove';

                try {
                  event.dataTransfer.setData('text/plain', entry[0].value);
                  event.dataTransfer.setData(TAG_DRAG_MIME, id);
                } catch {
                  // Ignore synthetic DataTransfer restrictions.
                }

                return true;
              }
            }
          }

          return onDragStart?.(event, context);
        }}
        onFocus={(event, context) => {
          setOpen(true);
          setActive(FIRST_OPTION);
          onFocus?.(event, context);
        }}
        onKeyDown={(event, context) => {
          if (
            menuOpen &&
            options.length > 0 &&
            (isHotkey('down', event) || isHotkey('up', event))
          ) {
            event.preventDefault();
            moveActive(isHotkey('down', event) ? 1 : -1);
            return true;
          }
          if (isHotkey('enter', event)) {
            event.preventDefault();
            if (menuOpen && options.length > 0) pick(options[activeIndex]);
            return true;
          }
          if (isHotkey('escape', event) || isHotkey('mod+enter', event)) {
            event.preventDefault();
            setOpen(false);
            editor.update({ history: 'skip' }, (tx) => {
              clearSelectTagSearch(tx);
            });
            blurEditor(editor);
            return HANDLED_NO_REFOCUS;
          }

          return onKeyDown?.(event, context);
        }}
      />
      {menuOpen && (
        <FloatingPopover open>
          <FloatingPopoverAnchor element={anchor} />
          <FloatingPopoverContent
            className="p-0 data-[state=open]:animate-none! data-open:animate-none!"
            style={{
              width: 'calc(var(--floating-popover-anchor-width) + 8px)',
            }}
            onFinalFocus={(event) => {
              event.preventDefault();
            }}
            onInitialFocus={(event) => {
              event.preventDefault();
            }}
            align="start"
            alignOffset={-4}
            sideOffset={8}
          >
            {options.length > 0 ? (
              <div
                id={listId}
                className="max-h-[200px] scroll-py-1 overflow-x-hidden overflow-y-auto p-1 text-foreground"
                role="listbox"
              >
                {options.map((option, index) => (
                  <button
                    id={optionId(index)}
                    key={option.create ? '' : tagKey(option.value)}
                    className="relative flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0"
                    aria-selected={index === activeIndex}
                    data-selected={index === activeIndex}
                    role="option"
                    tabIndex={-1}
                    type="button"
                    onClick={() => pick(option)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onPointerMove={() => {
                      const key = tagKey(option.value);

                      setActive((prev) =>
                        prev.key === key && prev.search === search
                          ? prev
                          : { key, search }
                      );
                    }}
                  >
                    {option.create ? (
                      <span className="flex items-center gap-1">
                        <PlusIcon className="text-foreground" />
                        Create new label:
                        <span className="text-muted-foreground">
                          "{option.value}"
                        </span>
                      </span>
                    ) : (
                      option.value
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <div
                id={listId}
                className="px-3 py-2 text-sm text-muted-foreground"
                role="status"
              >
                No results found.
              </div>
            )}
            {hiddenCount > 0 ? (
              <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">
                Showing {visibleCatalogCount} of {totalMatches} matches. Type to
                filter.
              </div>
            ) : null}
          </FloatingPopoverContent>
        </FloatingPopover>
      )}
    </EditorContainer>
  );
}
