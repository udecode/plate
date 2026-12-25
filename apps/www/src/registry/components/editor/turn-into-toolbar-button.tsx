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
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseListPlugin,
  type ListType,
  type PluginTransaction,
  isElementNode,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathParent,
  focusEditor,
  nodesAbove,
  nodesBlocks,
  nodesIsContent,
  pointsStart,
  selectionGet,
  selectionNodeEntries,
  selectionSet,
  blockquoteToggle,
  codeBlockToggle,
  listSet,
  nodesSet,
  hasPlugin,
  pluginShortcuts,
  pluginElementType,
} from 'platejs';
import { BaseCalloutPlugin, calloutToggle } from 'platejs/callout';
import { BaseColumnGroupPlugin, columnGroupToggle } from 'platejs/column';
import {
  BaseDetailsPlugin,
  BaseDetailsSummaryPlugin,
  detailsToggle,
} from 'platejs/details';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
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

const isContiguousSiblingRun = (entries: ReturnType<typeof nodesBlocks>) => {
  if (entries.length === 0) return false;

  const paths = entries.map(([, path]) => path).sort(pathCompare);
  const parent = pathParent(paths[0]);
  const firstIndex = paths[0].at(-1);

  return (
    firstIndex !== undefined &&
    paths.every(
      (path, index) =>
        pathEquals(pathParent(path), parent) &&
        path.at(-1) === firstIndex + index
    )
  );
};

const hasWrapper = (
  editor: Editor,
  entry: ReturnType<typeof nodesBlocks>[number],
  plugin:
    | typeof BaseBlockquotePlugin
    | typeof BaseCalloutPlugin
    | typeof BaseDetailsPlugin
) =>
  hasPlugin(editor, plugin) &&
  (entry[0].type === pluginElementType(editor, plugin) ||
    !!nodesAbove(editor, {
      at: entry[1],
      type: plugin,
    }));

const getStructuralState = (editor: Editor): StructuralState => {
  const entries = readBlocks(editor, 'highest');
  const leafEntries = readBlocks(editor, 'lowest');
  const selectedEntries = selectionNodeEntries(editor);
  const hasSelection = entries.length > 0;
  const hasContainerNodeSelection = selectedEntries.some(([, selectedPath]) =>
    leafEntries.some(([, path]) => pathIsAncestor(selectedPath, path))
  );
  const quoteActive =
    hasPlugin(editor, BaseBlockquotePlugin) &&
    hasSelection &&
    entries.every((entry) => hasWrapper(editor, entry, BaseBlockquotePlugin));
  const calloutMembership = hasPlugin(editor, BaseCalloutPlugin)
    ? leafEntries.map((entry) => hasWrapper(editor, entry, BaseCalloutPlugin))
    : [];
  const calloutActive =
    leafEntries.length > 0 && calloutMembership.every(Boolean);
  const calloutMixed = calloutMembership.some(Boolean) && !calloutActive;
  const detailsMembership = hasPlugin(editor, BaseDetailsPlugin)
    ? entries.map((entry) => hasWrapper(editor, entry, BaseDetailsPlugin))
    : [];
  const detailsActive = hasSelection && detailsMembership.every(Boolean);
  const codeMembership = hasPlugin(editor, BaseCodeBlockPlugin)
    ? entries.map(
        ([node]) =>
          !node.listType &&
          node.type === pluginElementType(editor, BaseCodeBlockPlugin)
      )
    : [];
  const codeActive = hasSelection && codeMembership.every(Boolean);
  const codeMixed = codeMembership.some(Boolean) && !codeActive;
  // codeBlock.toggle converts a Details title only on its own.
  const holdsTitleAndMore =
    hasPlugin(editor, BaseDetailsSummaryPlugin) &&
    leafEntries.length > 1 &&
    leafEntries.some(
      ([node]) =>
        node.type === pluginElementType(editor, BaseDetailsSummaryPlugin)
    );
  const columnGroup =
    hasPlugin(editor, BaseColumnGroupPlugin) && entries.length === 1
      ? entries[0][0].type === pluginElementType(editor, BaseColumnGroupPlugin)
        ? entries[0][0]
        : nodesAbove(editor, {
            at: entries[0][1],
            type: BaseColumnGroupPlugin,
          })?.[0]
      : undefined;
  const columnActive = !!columnGroup;

  return {
    callout: {
      active: calloutActive,
      eligible:
        hasPlugin(editor, BaseCalloutPlugin) &&
        !calloutMixed &&
        (calloutActive || !hasContainerNodeSelection),
    },
    code: {
      active: codeActive,
      eligible:
        hasPlugin(editor, BaseCodeBlockPlugin) &&
        !codeMixed &&
        !holdsTitleAndMore &&
        (selectedEntries.length > 0 || isContiguousSiblingRun(entries)),
    },
    columns: {
      active: columnActive,
      count: columnGroup
        ? columnGroup.children.filter((child) => nodesIsContent(editor, child))
            .length
        : 0,
      eligible:
        hasPlugin(editor, BaseColumnGroupPlugin) &&
        (columnActive || (!hasContainerNodeSelection && entries.length === 1)),
    },
    details: {
      active: detailsActive,
      eligible:
        hasPlugin(editor, BaseDetailsPlugin) &&
        (detailsActive ||
          (!hasContainerNodeSelection && isContiguousSiblingRun(entries))),
    },
    quote: {
      active: quoteActive,
      eligible: hasPlugin(editor, BaseBlockquotePlugin) && hasSelection,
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
  'readOnly',
  'authored',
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

const applyGridListFormat = (
  tx: PluginTransaction,
  format: ListType
): boolean => {
  const selection = tx.selection();

  if (!selection || selection.kind !== 'grid') return false;

  const root =
    'root' in selection && typeof selection.root === 'string'
      ? selection.root
      : undefined;
  const blocks = nodesBlocks(tx, { mode: 'lowest' });

  if (blocks.length === 0) return false;

  for (const [node, path] of blocks) {
    const patch: Record<string, unknown> = {};

    if (node.type !== 'paragraph') {
      patch.type = 'paragraph';
    }
    if (node.level !== undefined) {
      patch.level = undefined;
    }
    if (Object.keys(patch).length > 0) {
      nodesSet(tx, patch, { at: path, root });
    }
  }

  return listSet(tx, { type: format });
};

// Each check is a dry run of the item's own update, so this runs only while
// the menu is open.
const getRefusedItems = (editor: Editor) => {
  const isGridSelection = selectionGet(editor)?.kind === 'grid';
  const refused: RefusedItem[] = isGridSelection
    ? [
        ...getRefusedLeafFormats(
          editor,
          LEAF_FORMATS.filter((format) => !isListLeafFormat(format))
        ),
        ...LEAF_FORMATS.filter(isListLeafFormat).filter(
          (format) =>
            !hasPlugin(editor, BaseListPlugin) ||
            !editor.can((tx) => applyGridListFormat(tx, format))
        ),
      ]
    : [...getRefusedLeafFormats(editor, LEAF_FORMATS)];
  const state = getStructuralState(editor);

  if (
    hasPlugin(editor, BaseBlockquotePlugin) &&
    !editor.can((tx) => blockquoteToggle(tx))
  ) {
    refused.push('quote');
  }
  if (
    hasPlugin(editor, BaseCalloutPlugin) &&
    !editor.can((tx) => calloutToggle(tx))
  ) {
    refused.push('callout');
  }
  if (
    hasPlugin(editor, BaseDetailsPlugin) &&
    !editor.can((tx) => detailsToggle(tx))
  ) {
    refused.push('details');
  }
  if (
    hasPlugin(editor, BaseCodeBlockPlugin) &&
    !editor.can((tx) => {
      codeBlockToggle(tx);
    })
  ) {
    refused.push('code');
  }
  if (hasPlugin(editor, BaseColumnGroupPlugin)) {
    for (const count of [2, 3] as const) {
      if (state.columns.active && state.columns.count === count) continue;

      if (
        !editor.can((tx) => {
          columnGroupToggle(tx, { columns: count });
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
    (current) => readBlocks(current, 'highest').length > 0,
    { dependsOn: 'selection' }
  );
  const formatShortcut = useFormatShortcut();
  const headingLevels = useEditorSelector(getConfiguredHeadingLevels);
  const codeActive =
    hasPlugin(editor, BaseCodeBlockPlugin) && structural.code.active;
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

  if (hasPlugin(editor, BaseListPlugin)) {
    LIST_LEAF_FORMATS.forEach(([type, itemLabel]) => {
      leafItems.push({
        icon: LIST_ICONS[type],
        label: itemLabel,
        value: type,
        onSelect: () => {
          if (selectionGet(editor)?.kind === 'grid') {
            if (editor.state.readOnly) return;
            editor.tx((tx) => {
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
    ...(hasPlugin(editor, BaseBlockquotePlugin)
      ? [
          {
            ...structural.quote,
            refused: refused.includes('quote'),
            icon: <QuoteIcon />,
            label: 'Quote',
            shortcut: formatShortcut(
              pluginShortcuts(editor, BaseBlockquotePlugin).toggle?.keys
            ),
            onSelect: () => {
              const current = getStructuralState(editor).quote;

              if (!current.eligible || editor.state.readOnly) return;

              toggleBlockquote(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, BaseCalloutPlugin)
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
                !hasPlugin(editor, BaseCalloutPlugin) ||
                !current.eligible ||
                editor.state.readOnly
              ) {
                return;
              }

              calloutToggle(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, BaseDetailsPlugin)
      ? [
          {
            ...structural.details,
            refused: refused.includes('details'),
            icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
            label: 'Details',
            shortcut: undefined,
            onSelect: () => {
              const current = getStructuralState(editor).details;

              if (!current.eligible || editor.state.readOnly) return;
              if (!hasPlugin(editor, BaseDetailsPlugin)) return;

              detailsToggle(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, BaseCodeBlockPlugin)
      ? [
          {
            ...structural.code,
            refused: refused.includes('code'),
            icon: <FileCodeIcon />,
            label: 'Code',
            shortcut: formatShortcut(
              pluginShortcuts(editor, BaseCodeBlockPlugin).toggle?.keys
            ),
            onSelect: () => {
              const current = getStructuralState(editor).code;
              if (
                !hasPlugin(editor, BaseCodeBlockPlugin) ||
                !current.eligible ||
                editor.state.readOnly
              ) {
                return;
              }

              codeBlockToggle(editor);
            },
          },
        ]
      : []),
    ...(hasPlugin(editor, BaseColumnGroupPlugin)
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
              !hasPlugin(editor, BaseColumnGroupPlugin) ||
              !current.eligible ||
              editor.state.readOnly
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
        if (next && !readOnly && !selectionGet(editor)) {
          const start = pointsStart(editor, []);

          if (start) {
            editor.update({ history: 'skip' }, (tx) => {
              selectionSet(tx, start);
            });
          }

          focusEditor(editor, { preventScroll: true });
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
