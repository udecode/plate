'use client';

import { cn } from 'cn';
import {
  ChevronRightIcon,
  Columns2Icon,
  Columns3Icon,
  FileCodeIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  Heading4Icon,
  Heading5Icon,
  Heading6Icon,
  LightbulbIcon,
  ListIcon,
  ListOrderedIcon,
  PilcrowIcon,
  QuoteIcon,
  SquareIcon,
  TypeIcon,
} from 'lucide-react';
import {
  type Block,
  BlockquotePlugin,
  blockquoteToggle,
  blocksIn,
  CalloutPlugin,
  calloutToggle,
  caretInto,
  CodeBlockPlugin,
  codeBlockToggle,
  ColumnGroupPlugin,
  columnGroupToggle,
  DetailsPlugin,
  DetailsSummaryPlugin,
  detailsToggle,
  findAbove,
  hasPlugin,
  isElementNode,
  ListPlugin,
  listSet,
  type ListType,
  pluginElementType,
  pluginShortcuts,
  point,
  selectionOf,
  setBlock,
  setProps,
  type Transaction,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useSelectionFragmentProp,
} from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';
import {
  FixedToolbarOverflowContext,
  useCoarsePointer,
  useIsKeyboardToolbar,
  useKeyboardToolbarMenuSide,
} from '@/registry/components/editor/toolbar-overlay';
import {
  type Shortcut,
  useFormatShortcut,
} from '@/registry/hooks/use-shortcut-props';
import {
  getConfiguredHeadingLevels,
  getHeadingLeafFormats,
  getLeafFormat,
  getLeafFormatLabel,
  getLeafFormatShortcutKeys,
  getRefusedLeafFormats,
  type LeafFormat,
  LIST_LEAF_FORMATS,
  readBlocks,
  setLeafFormat,
  toggleBlockquote,
} from '@/registry/lib/turn-into-block';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

type LeafItem = {
  icon: React.ReactNode;
  label: string;
  onSelect: () => void;
  value: LeafFormat;
  shortcut?: Shortcut;
};

const HEADING_ICONS = {
  'heading-1': <Heading1Icon key="heading-1" />,
  'heading-2': <Heading2Icon key="heading-2" />,
  'heading-3': <Heading3Icon key="heading-3" />,
  'heading-4': <Heading4Icon key="heading-4" />,
  'heading-5': <Heading5Icon key="heading-5" />,
  'heading-6': <Heading6Icon key="heading-6" />,
} as const;

const LIST_ICONS = {
  bulleted: <ListIcon key="bulleted" className="[&:dir(rtl)]:-scale-x-100" />,
  numbered: <ListOrderedIcon key="numbered" />,
  task: <SquareIcon key="task" />,
} as const;

type StructuralActionState = {
  active: boolean;
  eligible: boolean;
};

type StructuralState = {
  callout: StructuralActionState;
  code: StructuralActionState;
  /** `count` is the enclosing column group's content column count, or 0. */
  columns: StructuralActionState & { count: number };
  details: StructuralActionState;
  quote: StructuralActionState;
};

const comparePaths = (a: readonly number[], b: readonly number[]) => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
};

const samePath = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const isContiguousSiblingRun = (editor: Editor, entries: readonly Block[]) => {
  if (entries.length === 0) return false;

  const paths = entries
    .map((entry) => editor.doc.path(point(entry.at, entry.root))?.path ?? null)
    .filter((p): p is readonly number[] => p !== null && p.length > 0)
    .sort(comparePaths);
  if (paths.length !== entries.length) return false;

  const parent = paths[0].slice(0, -1);
  const firstIndex = paths[0].at(-1);

  return (
    firstIndex !== undefined &&
    paths.every(
      (path, index) =>
        samePath(path.slice(0, -1), parent) &&
        path.at(-1) === firstIndex + index
    )
  );
};

const hasWrapper = (
  editor: Editor,
  entry: Block,
  plugin: typeof BlockquotePlugin | typeof CalloutPlugin | typeof DetailsPlugin
) => {
  if (!hasPlugin(editor, plugin)) return false;
  const targetType = pluginElementType(editor, plugin);
  return (
    entry.node.type === targetType ||
    !!findAbove(
      editor,
      (node) => node.type === targetType,
      point(entry.start, entry.root)
    )
  );
};

const getStructuralState = (editor: Editor): StructuralState => {
  const entries = readBlocks(editor);
  const leafEntries = entries;
  const selection = selectionOf(editor);
  const selectedKeys = selection?.kind === 'node' ? selection.keys : [];
  const hasSelection = entries.length > 0;
  const hasContainerNodeSelection = selectedKeys.some((selectedKey) =>
    leafEntries.some((block) =>
      editor.doc
        .resolve(point(block.start, block.root))
        .some((step) => step.key === selectedKey && step.key !== block.key)
    )
  );
  const quoteActive =
    hasPlugin(editor, BlockquotePlugin) &&
    hasSelection &&
    entries.every((entry) => hasWrapper(editor, entry, BlockquotePlugin));
  const calloutMembership = hasPlugin(editor, CalloutPlugin)
    ? leafEntries.map((entry) => hasWrapper(editor, entry, CalloutPlugin))
    : [];
  const calloutActive =
    leafEntries.length > 0 && calloutMembership.every(Boolean);
  const calloutMixed = calloutMembership.some(Boolean) && !calloutActive;
  const detailsMembership = hasPlugin(editor, DetailsPlugin)
    ? entries.map((entry) => hasWrapper(editor, entry, DetailsPlugin))
    : [];
  const detailsActive = hasSelection && detailsMembership.every(Boolean);
  const codeMembership = hasPlugin(editor, CodeBlockPlugin)
    ? entries.map(
        ({ node }) =>
          !node.listType &&
          node.type === pluginElementType(editor, CodeBlockPlugin)
      )
    : [];
  const codeActive = hasSelection && codeMembership.every(Boolean);
  const codeMixed = codeMembership.some(Boolean) && !codeActive;
  // codeBlock.toggle converts a Details title only on its own.
  const holdsTitleAndMore =
    hasPlugin(editor, DetailsSummaryPlugin) &&
    leafEntries.length > 1 &&
    leafEntries.some(
      ({ node }) =>
        node.type === pluginElementType(editor, DetailsSummaryPlugin)
    );
  const columnGroupType = hasPlugin(editor, ColumnGroupPlugin)
    ? pluginElementType(editor, ColumnGroupPlugin)
    : null;
  const columnGroup =
    columnGroupType && entries.length === 1
      ? entries[0].node.type === columnGroupType
        ? entries[0].node
        : findAbove(
            editor,
            (node) => node.type === columnGroupType,
            point(entries[0].start, entries[0].root)
          )?.node
      : undefined;
  const columnActive = !!columnGroup;

  return {
    callout: {
      active: calloutActive,
      eligible:
        hasPlugin(editor, CalloutPlugin) &&
        !calloutMixed &&
        (calloutActive || !hasContainerNodeSelection),
    },
    code: {
      active: codeActive,
      eligible:
        hasPlugin(editor, CodeBlockPlugin) &&
        !codeMixed &&
        !holdsTitleAndMore &&
        (selectedKeys.length > 0 || isContiguousSiblingRun(editor, entries)),
    },
    columns: {
      active: columnActive,
      count: columnGroup
        ? columnGroup.children.filter(isElementNode).length
        : 0,
      eligible:
        hasPlugin(editor, ColumnGroupPlugin) &&
        (columnActive || (!hasContainerNodeSelection && entries.length === 1)),
    },
    details: {
      active: detailsActive,
      eligible:
        hasPlugin(editor, DetailsPlugin) &&
        (detailsActive ||
          (!hasContainerNodeSelection &&
            isContiguousSiblingRun(editor, entries))),
    },
    quote: {
      active: quoteActive,
      eligible: hasPlugin(editor, BlockquotePlugin) && hasSelection,
    },
  };
};

type RefusedItem =
  | LeafFormat
  | Exclude<keyof StructuralState, 'columns'>
  | 'columns-2'
  | 'columns-3';

const sameStructuralState = (a: StructuralState, b: StructuralState) =>
  a.callout.active === b.callout.active &&
  a.callout.eligible === b.callout.eligible &&
  a.code.active === b.code.active &&
  a.code.eligible === b.code.eligible &&
  a.columns.active === b.columns.active &&
  a.columns.count === b.columns.count &&
  a.columns.eligible === b.columns.eligible &&
  a.details.active === b.details.active &&
  a.details.eligible === b.details.eligible &&
  a.quote.active === b.quote.active &&
  a.quote.eligible === b.quote.eligible;

const sameRefusedItems = (
  a: readonly RefusedItem[],
  b: readonly RefusedItem[]
) => a.length === b.length && a.every((item, index) => item === b[index]);

const TURN_INTO_SELECTOR_DEPS = [
  'selection',
  'document',
  'configuration',
] as const;

const noRefusedItems: RefusedItem[] = [];

const getNoRefusedItems = () => noRefusedItems;

const LEAF_FORMATS: readonly LeafFormat[] = [
  'text',
  'heading-1',
  'heading-2',
  'heading-3',
  'heading-4',
  'heading-5',
  'heading-6',
  'bulleted',
  'numbered',
  'task',
];

const LIST_LEAF_FORMAT_SET = new Set<LeafFormat>([
  'bulleted',
  'numbered',
  'task',
]);

const isListLeafFormat = (format: LeafFormat): format is ListType =>
  LIST_LEAF_FORMAT_SET.has(format);

const applyGridListFormat = (tx: Transaction, format: ListType): boolean => {
  const selection = selectionOf(tx);

  if (!selection || selection.kind !== 'grid') return false;

  const blocks = blocksIn(tx);

  if (blocks.length === 0) return false;

  for (const block of blocks) {
    if (block.node.type !== 'paragraph') {
      setBlock(
        tx,
        { type: 'paragraph' },
        {
          anchor: { assoc: 1, pos: block.start, root: block.root },
          focus: { assoc: -1, pos: block.end, root: block.root },
        }
      );
    }
    if (block.node.level !== undefined) {
      setProps(tx, block.key, { level: null });
    }
  }

  return listSet(tx, { type: format });
};

// Each check is a dry run of the item's own update, so this runs only while
// the menu is open.
const getRefusedItems = (editor: Editor) => {
  const isGridSelection = selectionOf(editor)?.kind === 'grid';
  const refused: RefusedItem[] = isGridSelection
    ? [
        ...getRefusedLeafFormats(
          editor,
          LEAF_FORMATS.filter((format) => !isListLeafFormat(format))
        ),
        ...LEAF_FORMATS.filter(isListLeafFormat).filter(
          (format) =>
            !hasPlugin(editor, ListPlugin) ||
            !editor.can((tx) => applyGridListFormat(tx, format))
        ),
      ]
    : [...getRefusedLeafFormats(editor, LEAF_FORMATS)];
  const state = getStructuralState(editor);

  if (
    hasPlugin(editor, BlockquotePlugin) &&
    !editor.can((tx) => {
      if (!blockquoteToggle(tx)) tx.refuse('turn-into-refused');
    })
  ) {
    refused.push('quote');
  }
  if (
    hasPlugin(editor, CalloutPlugin) &&
    !editor.can((tx) => {
      if (!calloutToggle(tx)) tx.refuse('turn-into-refused');
    })
  ) {
    refused.push('callout');
  }
  if (
    hasPlugin(editor, DetailsPlugin) &&
    !editor.can((tx) => {
      if (!detailsToggle(tx)) tx.refuse('turn-into-refused');
    })
  ) {
    refused.push('details');
  }
  if (
    hasPlugin(editor, CodeBlockPlugin) &&
    !editor.can((tx) => {
      if (!codeBlockToggle(tx)) tx.refuse('turn-into-refused');
    })
  ) {
    refused.push('code');
  }
  if (hasPlugin(editor, ColumnGroupPlugin)) {
    for (const count of [2, 3] as const) {
      if (state.columns.active && state.columns.count === count) continue;

      if (
        !editor.can((tx) => {
          if (!columnGroupToggle(tx, { columns: count })) {
            tx.refuse('turn-into-refused');
          }
        })
      ) {
        refused.push(count === 2 ? 'columns-2' : 'columns-3');
      }
    }
  }

  return refused;
};

function TurnIntoLeafItem({
  children,
  disabled,
  icon,
  shortcut,
  value,
}: React.PropsWithChildren<{
  disabled: boolean;
  icon: React.ReactNode;
  shortcut?: Shortcut;
  value: LeafFormat;
}>) {
  return (
    <DropdownMenuRadioItem
      aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
      className="min-w-[180px] whitespace-nowrap"
      disabled={disabled}
      value={value}
    >
      {icon}
      {children}
      {shortcut && (
        <DropdownMenuShortcut
          aria-hidden="true"
          className="ps-3 whitespace-nowrap"
        >
          {shortcut.label}
        </DropdownMenuShortcut>
      )}
    </DropdownMenuRadioItem>
  );
}

const getTurnIntoIcon = (value: LeafFormat | undefined, code: boolean) => {
  if (code) return <FileCodeIcon />;
  if (value && value in HEADING_ICONS) {
    return HEADING_ICONS[value as keyof typeof HEADING_ICONS];
  }
  if (value && value in LIST_ICONS) {
    return LIST_ICONS[value as keyof typeof LIST_ICONS];
  }

  return <TypeIcon />;
};

const COMPACT_LEAF_LABELS: Record<LeafFormat, string> = {
  bulleted: 'Bullet',
  'heading-1': 'H1',
  'heading-2': 'H2',
  'heading-3': 'H3',
  'heading-4': 'H4',
  'heading-5': 'H5',
  'heading-6': 'H6',
  numbered: '1. List',
  task: 'To-do',
  text: 'Text',
};

/**
 * `card` renders a full-width row with the current block's icon, label, and a
 * trailing chevron, and opens the menu to the side without animation.
 */
export function TurnIntoToolbarButton({
  label,
  side,
  variant = 'default',
}: {
  label?: string;
  side?: 'bottom' | 'left' | 'right' | 'top';
  variant?: 'card' | 'default';
}) {
  const editor = useEditor();
  const inFixedToolbar = Boolean(React.useContext(FixedToolbarOverflowContext));
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const isCoarsePointer = useCoarsePointer();
  const keyboardMenuSide = useKeyboardToolbarMenuSide();
  const showShortcuts = !isKeyboardToolbar && !isCoarsePointer;
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const mouseOpenedRef = React.useRef(false);
  const leafValue = useSelectionFragmentProp<LeafFormat>({
    defaultValue: 'text',
    getProp: (node) =>
      isElementNode(node) ? getLeafFormat(editor, node) : undefined,
  });
  const structural = useEditorSelector(getStructuralState, {
    dependsOn: TURN_INTO_SELECTOR_DEPS,
    equalityFn: sameStructuralState,
  });
  const refused = useEditorSelector(
    open ? getRefusedItems : getNoRefusedItems,
    {
      dependsOn: TURN_INTO_SELECTOR_DEPS,
      equalityFn: sameRefusedItems,
    }
  );

  useIsomorphicLayoutEffect(() => {
    if (!open || !mouseOpenedRef.current) return;

    mouseOpenedRef.current = false;

    const content = contentRef.current;

    if (!content?.isConnected) return;

    const doc = content.ownerDocument;

    if (!content.contains(doc.activeElement)) {
      content.focus({ preventScroll: true });
    }
  }, [open]);
  const hasSelection = useEditorSelector(
    (current) => readBlocks(current).length > 0,
    { dependsOn: 'selection' }
  );
  const formatShortcut = useFormatShortcut();
  const headingLevels = useEditorSelector(getConfiguredHeadingLevels);
  const codeActive =
    hasPlugin(editor, CodeBlockPlugin) && structural.code.active;
  const triggerLabel = codeActive ? 'Code' : getLeafFormatLabel(leafValue);
  const compactTriggerLabel = codeActive
    ? 'Code'
    : leafValue
      ? (COMPACT_LEAF_LABELS[leafValue] ?? 'Mixed')
      : 'Mixed';
  const card = variant === 'card';
  const resolvedSide = card
    ? 'right'
    : (side ?? (isKeyboardToolbar ? keyboardMenuSide : undefined));
  const leafItems: LeafItem[] = [
    {
      icon: <PilcrowIcon />,
      label: 'Text',
      shortcut: formatShortcut(getLeafFormatShortcutKeys(editor, 'text')),
      value: 'text',
      onSelect: () => setLeafFormat(editor, 'text', { skipIfActive: true }),
    },
  ];

  getHeadingLeafFormats(headingLevels, { activeFormat: leafValue }).forEach(
    ([value, itemLabel]) => {
      leafItems.push({
        icon: HEADING_ICONS[value],
        label: itemLabel,
        shortcut: formatShortcut(getLeafFormatShortcutKeys(editor, value)),
        value,
        onSelect: () => setLeafFormat(editor, value, { skipIfActive: true }),
      });
    }
  );

  if (hasPlugin(editor, ListPlugin)) {
    LIST_LEAF_FORMATS.forEach(([type, itemLabel]) => {
      leafItems.push({
        icon: LIST_ICONS[type],
        label: itemLabel,
        value: type,
        onSelect: () => {
          if (selectionOf(editor)?.kind === 'grid') {
            if (editor.readOnly) return;
            editor.update((tx) => {
              applyGridListFormat(tx, type);
            });

            return;
          }
          setLeafFormat(editor, type);
        },
      });
    });
  }

  const structuralItems = [
    ...(hasPlugin(editor, BlockquotePlugin)
      ? [
          {
            ...structural.quote,
            refused: refused.includes('quote'),
            icon: <QuoteIcon />,
            label: 'Quote',
            shortcut: formatShortcut(
              pluginShortcuts(editor, BlockquotePlugin).find(
                (shortcut) => shortcut.name === 'toggle'
              )?.keys
            ),
            onSelect: () => {
              const current = getStructuralState(editor).quote;

              if (!current.eligible || editor.readOnly) return;

              toggleBlockquote(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, CalloutPlugin)
      ? [
          {
            ...structural.callout,
            refused: refused.includes('callout'),
            icon: <LightbulbIcon />,
            label: 'Callout',
            shortcut: undefined,
            onSelect: () => {
              const current = getStructuralState(editor).callout;
              if (
                !hasPlugin(editor, CalloutPlugin) ||
                !current.eligible ||
                editor.readOnly
              ) {
                return;
              }

              calloutToggle(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, DetailsPlugin)
      ? [
          {
            ...structural.details,
            refused: refused.includes('details'),
            icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
            label: 'Details',
            shortcut: undefined,
            onSelect: () => {
              const current = getStructuralState(editor).details;

              if (!current.eligible || editor.readOnly) return;
              if (!hasPlugin(editor, DetailsPlugin)) return;

              detailsToggle(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, CodeBlockPlugin)
      ? [
          {
            ...structural.code,
            refused: refused.includes('code'),
            icon: <FileCodeIcon />,
            label: 'Code',
            shortcut: formatShortcut(
              pluginShortcuts(editor, CodeBlockPlugin).find(
                (shortcut) => shortcut.name === 'toggle'
              )?.keys
            ),
            onSelect: () => {
              const current = getStructuralState(editor).code;
              if (
                !hasPlugin(editor, CodeBlockPlugin) ||
                !current.eligible ||
                editor.readOnly
              ) {
                return;
              }

              codeBlockToggle(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, ColumnGroupPlugin)
      ? ([2, 3] as const).map((count) => ({
          // Inside a group, the other count re-splits it into that many columns.
          active:
            structural.columns.active && structural.columns.count === count,
          eligible: structural.columns.eligible,
          refused: refused.includes(count === 2 ? 'columns-2' : 'columns-3'),
          icon: count === 2 ? <Columns2Icon /> : <Columns3Icon />,
          label: `${count} columns`,
          shortcut: undefined,
          onSelect: () => {
            const current = getStructuralState(editor).columns;
            if (
              !hasPlugin(editor, ColumnGroupPlugin) ||
              !current.eligible ||
              editor.readOnly
            ) {
              return;
            }

            columnGroupToggle(editor, { columns: count });
          },
        }))
      : []),
  ];

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next && !readOnly && !selectionOf(editor)) {
          editor.update(
            (tx) => {
              caretInto(tx, 0, undefined, 1);
            },
            { save: false }
          );

          focusEditor(editor);
        }
        setOpen(next);
      }}
      modal={false}
    >
      <DropdownMenuTrigger
        onKeyDown={() => {
          mouseOpenedRef.current = false;
        }}
        onPointerDown={(event) => {
          mouseOpenedRef.current = event.pointerType === 'mouse';
        }}
      >
        {card ? (
          <ToolbarButton
            aria-label={`Turn into: ${triggerLabel}`}
            className="h-7 w-full min-w-0 justify-start gap-2 rounded-md px-2 text-[13px] font-normal [&_svg:not([class*=size-])]:size-3.5"
            data-slot="turn-into-card-trigger"
            disabled={readOnly || !hasSelection}
            pressed={open}
          >
            <span className="flex shrink-0 text-foreground/80">
              {getTurnIntoIcon(leafValue, codeActive)}
            </span>
            <span className="truncate">{triggerLabel}</span>
            <ChevronRightIcon className="ms-auto text-muted-foreground [&:dir(rtl)]:rotate-180" />
          </ToolbarButton>
        ) : (
          <ToolbarButton
            aria-label={`Turn into: ${triggerLabel}`}
            className={cn(
              'min-w-0 gap-1 px-2 text-foreground [&_[data-icon]]:text-foreground/70',
              inFixedToolbar && !label
                ? 'w-16 sm:w-[7.25rem] [&>div]:min-w-0'
                : 'w-auto'
            )}
            disabled={readOnly}
            pressed={open}
            tooltip="Turn into"
            isDropdown
          >
            {inFixedToolbar && !label ? (
              <>
                <span className="truncate sm:hidden">
                  {compactTriggerLabel}
                </span>
                <span className="hidden truncate sm:inline">
                  {triggerLabel}
                </span>
              </>
            ) : (
              <span className="truncate">{label ?? triggerLabel}</span>
            )}
          </ToolbarButton>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        ref={contentRef}
        side={resolvedSide}
        sideOffset={card ? 10 : undefined}
        className={cn(
          card && 'animate-none! transition-none!',
          (isKeyboardToolbar || resolvedSide === 'top') &&
            'max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))]',
          'ignore-click-outside/toolbar w-max min-w-[204px] max-w-[calc(100vw-16px)] rounded-xl border border-border/80 p-1 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)] [&_[role=menuitemcheckbox]]:py-1.5 [&_[role=menuitemradio]]:py-1.5 [&_svg:not([class*=size-])]:size-4'
        )}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
        align="start"
      >
        <ToolbarMenuGroup label="Turn into">
          <DropdownMenuRadioGroup
            value={leafValue ?? ''}
            onValueChange={(value) => {
              const item = leafItems.find(
                (candidate) => candidate.value === value
              );

              item?.onSelect();
            }}
          >
            {leafItems.map((item) => (
              <TurnIntoLeafItem
                key={item.value}
                disabled={refused.includes(item.value)}
                icon={item.icon}
                shortcut={showShortcuts ? item.shortcut : undefined}
                value={item.value}
              >
                {item.label}
              </TurnIntoLeafItem>
            ))}
          </DropdownMenuRadioGroup>
        </ToolbarMenuGroup>

        {structuralItems.length > 0 && (
          <ToolbarMenuGroup label="Structure">
            {structuralItems.map((item) => (
              <DropdownMenuCheckboxItem
                key={item.label}
                aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
                checked={item.active}
                className="min-w-[180px] whitespace-nowrap"
                disabled={!item.eligible || item.refused}
                onSelect={item.onSelect}
              >
                {item.icon}
                {item.label}
                {showShortcuts && item.shortcut && (
                  <DropdownMenuShortcut
                    aria-hidden="true"
                    className="ps-3 whitespace-nowrap"
                  >
                    {item.shortcut.label}
                  </DropdownMenuShortcut>
                )}
              </DropdownMenuCheckboxItem>
            ))}
          </ToolbarMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
