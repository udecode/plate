'use client';

import { cn } from 'cn';
import { Fzf } from 'fzf';
import { ArrowUpRightIcon, PlusIcon, XIcon } from 'lucide-react';
import {
  allBlocks,
  byId,
  correctionFacet,
  definePlugin,
  Delete,
  deleteRange,
  elementOf,
  type ElementNode,
  getLinkHref,
  hasPlugin,
  InsertText,
  isElementNode,
  lifecycleFacet,
  LinkPlugin,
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
  textOf,
  type Transaction,
} from 'platejs';
import { blurEditor, focusEditor, isHotkey } from 'platejs/dom';
import { HistoryPlugin } from 'platejs/history';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  nodeView,
  useCreateEditor,
  useEditor,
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

type TagNode = ElementNode & {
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

const tagNodesOf = (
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
  const rawAllowedSchemes = usePluginStore(LinkPlugin, 'allowedSchemes');
  const allowedSchemes = Array.isArray(rawAllowedSchemes)
    ? (rawAllowedSchemes as readonly string[])
    : undefined;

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

const clearSearchText = (tx: Transaction) => {
  const first = allBlocks(tx)[0];
  if (!first || first.end <= first.start) return;

  const runs = [...runsIn(tx.state.doc, span(first.start, first.end))].filter(
    (run) => run.text.length > 0
  );

  for (let index = runs.length - 1; index >= 0; index -= 1) {
    deleteRange(tx, span(runs[index].from, runs[index].to));
  }
};

const removeStraySearch = (tx: Transaction) => {
  const first = allBlocks(tx)[0];
  if (!first || first.end <= first.start) return;

  const sel = rangeOf(selectionOf(tx));
  const selFrom = sel ? Math.min(sel.anchor.pos, sel.focus.pos) : -1;
  const selTo = sel ? Math.max(sel.anchor.pos, sel.focus.pos) : -1;
  const runs = [...runsIn(tx.state.doc, span(first.start, first.end))].filter(
    (run) =>
      run.text.length > 0 &&
      (sel === null || run.to < selFrom || run.from > selTo)
  );

  for (let index = runs.length - 1; index >= 0; index -= 1) {
    deleteRange(tx, span(runs[index].from, runs[index].to));
  }
};

/** Returns every tag chip in `editor` in document order, with its link. */
export function getSelectTagItems(editor: Reader): SelectItem[] {
  return tagNodesOf(editor).map(({ node }) => toItem(node));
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
  clearSearchText(tx);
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
  clearSearchText(tx);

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
    const type = TagPlugin.key;

    return [
      provide(correctionFacet, {
        id: 'select-tag',
        type: '*',
        check(_old, next, _change) {
          const steps: Step[] = [];
          const seen = new Set<string>();
          const ops: Array<
            | { at: number; end: number; kind: 'delete' }
            | { at: number; end: number; kind: 'assign'; node: TagNode }
          > = [];

          for (const [, pos, node] of next.nodes(span(0, next.size()))) {
            if (!isTag(node, type)) continue;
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
        const beforeCount = tagNodesOf(tx, type).length;
        const result = next();
        const afterCount = tagNodesOf(tx, type).length;
        if (beforeCount === afterCount) {
          skipHistory(tx);
        }
        return result;
      }),
      provide(lifecycleFacet, {
        mount({ editor }) {
          const entries = tagNodesOf(editor, type);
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

export function TagElement(props: EditorElementProps<TagNode>) {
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

            editor.update((tx) => {
              removeSelectTag(tx, id);
            });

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
      data-tag-id={element.id}
      draggable={!readOnly}
    >
      <span className="flex min-w-0" contentEditable={false}>
        {!readOnly ? (
          editableTag
        ) : element.url && hasPlugin(editor, LinkPlugin) ? (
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
  ref?: React.Ref<HTMLDivElement>;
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
  ref,
  value,
  onValueChange,
  ...props
}: SelectEditorProps) {
  const editor = useCreateEditor(
    {
      plugins: [
        HistoryPlugin,
        TagPlugin,
        nodeView({
          component: TagElement,
          type: TagPlugin.key,
        }),
        SelectTagPlugin,
      ],
      initialValue: createValue(
        TagPlugin.key,
        normalizeItems(value ?? defaultValue ?? EMPTY_ITEMS)
      ),
    },
    []
  );

  const onValueChangeEvent = React.useEffectEvent((nextItems: SelectItem[]) => {
    onValueChange?.(nextItems);
  });

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (receipt.change.tags.includes(RECEIVE)) return;

        const items = projectItems(
          receipt.after.doc.toJSON().children,
          TagPlugin.key
        );

        if (
          !sameItems(
            projectItems(receipt.before.doc.toJSON().children, TagPlugin.key),
            items
          )
        ) {
          onValueChangeEvent(items);
        }
      }),
    [editor]
  );

  return (
    <EditorRoot editor={editor}>
      <SelectEditorField ref={ref} value={value} {...props} />
    </EditorRoot>
  );
}

function SelectEditorField({
  className,
  creatable = false,
  items: catalog = EMPTY_ITEMS,
  limit = DEFAULT_LIMIT,
  readOnly,
  ref,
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
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [anchor, setAnchor] = React.useState<HTMLDivElement | null>(null);
  const draggedTagIdRef = React.useRef<string | null>(null);
  const lastDropIndexRef = React.useRef<number | null>(null);
  const listId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(FIRST_OPTION);
  const chips = useEditorSelector((current) => getSelectTagItems(current), {
    equalityFn: sameItems,
  });
  const search = useEditorSelector((current) =>
    textOf(current, span(0, current.doc.size()))
  );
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
      const endPos = Math.max(0, editor.doc.size() - 1);
      editor.update((tx) => {
        select(tx, point(endPos));
      });
      focusEditor(editor);
    }
    prevReadOnlyRef.current = appliedReadOnly;
  }, [appliedReadOnly, editor]);

  React.useLayoutEffect(() => {
    if (value === undefined) return;

    const items = normalizeItems(value);

    if (sameItems(getSelectTagItems(editor), items)) return;

    editor.update(
      (tx) => {
        replaceSelectTagItems(tx, items);
      },
      { save: false, tags: [RECEIVE] }
    );
  }, [chips, editor, value]);

  const pick = (option: Option) => {
    editor.update(
      (tx) => {
        clearSelectTagSearch(tx);
      },
      { save: false }
    );
    editor.update((tx) => {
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
      ref={(el) => {
        containerRef.current = el;
        setAnchor(el);
      }}
      variant="select"
      onDragOverCapture={(event) => {
        if (readOnly || !draggedTagIdRef.current) {
          if (readOnly || !hasTagDragMime(event.dataTransfer)) return;
          const candidateId = readTagDragId(event.dataTransfer);
          const ownsCandidate =
            candidateId !== null &&
            tagNodesOf(editor).some(({ node }) => node.id === candidateId);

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
          tagNodesOf(editor).some(({ node }) => node.id === candidateId);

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
          editor.update((tx) => {
            moveSelectTag(tx, candidateId, targetIndex);
          });
          focusEditor(editor);
        }
      }}
      onKeyDown={(event) => {
        if (
          menuOpen &&
          options.length > 0 &&
          (isHotkey('down', event) || isHotkey('up', event))
        ) {
          event.preventDefault();
          moveActive(isHotkey('down', event) ? 1 : -1);
          return;
        }
        if (isHotkey('enter', event)) {
          event.preventDefault();
          if (menuOpen && options.length > 0) pick(options[activeIndex]);
          return;
        }
        if (isHotkey('escape', event) || isHotkey('mod+enter', event)) {
          event.preventDefault();
          setOpen(false);
          editor.update(
            (tx) => {
              clearSelectTagSearch(tx);
            },
            { save: false }
          );
          blurEditor(editor);
          return;
        }

        onKeyDown?.(event);
      }}
    >
      <Editor
        ref={ref}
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
        onBlur={(event) => {
          setOpen(false);
          editor.update(
            (tx) => {
              clearSelectTagSearch(tx);
            },
            { save: false }
          );
          onBlur?.(event);
        }}
        onDragEnd={(event) => {
          draggedTagIdRef.current = null;
          lastDropIndexRef.current = null;
          onDragEnd?.(event);
        }}
        onDragStart={(event) => {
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
              const entry = tagNodesOf(editor).find(
                ({ node }) => node.id === id
              );

              if (entry) {
                draggedTagIdRef.current = id;
                lastDropIndexRef.current = null;
                event.dataTransfer.effectAllowed = 'copyMove';

                const plainText = entry.node.value;

                try {
                  event.dataTransfer.setData('text/plain', plainText);
                  event.dataTransfer.setData(TAG_DRAG_MIME, id);
                } catch {
                  // Ignore synthetic DataTransfer restrictions.
                }

                return;
              }
            }
          }

          onDragStart?.(event);
        }}
        onFocus={(event) => {
          setOpen(true);
          setActive(FIRST_OPTION);
          onFocus?.(event);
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
