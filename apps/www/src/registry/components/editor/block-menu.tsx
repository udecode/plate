'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  IndentIcon,
  Link2Icon,
  ListOrderedIcon,
  LockIcon,
  LockOpenIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  OutdentIcon,
  PaletteIcon,
  PencilLineIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScissorsIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  BaseBlockquotePlugin,
  BaseIndentPlugin,
  BaseListPlugin,
  BaseTextAlignPlugin,
  isElementNode,
  isNodeSelection,
  isTextSelection,
  selectionRoot as plateSelectionRoot,
  blocksDuplicate,
  cutClipboard,
  focusEditor,
  isEditorFocused,
  isEditorViewing,
  nodesPath,
  nodesRemove,
  nodesSet,
  nodesUnset,
  resolveNode,
  resolveWindow,
  selectionContains,
  selectionGet,
  selectionIntersects,
  selectionIsExpanded,
  selectionNodeMode,
  selectionSetNodes,
  transferCheck,
  transferMove,
  transferNodes,
  RemoveNodes,
  blockquoteToggle,
  indentDecrease,
  indentIncrease,
  listContinue,
  listRestart,
  listIsActive,
  textAlignClear,
  textAlignSet,
  hasPlugin,
  pluginShortcuts,
  provide,
  slotFacet,
} from 'platejs';
import { AIPlugin, aiShow } from 'platejs/ai/react';
import { authoredSetView, authoredView } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { commentsBegin } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { InkPlugin } from 'platejs/ink/react';
import {
  BaseLockPlugin,
  lockNodes,
  unlockNodes,
  containsLocked,
  isLocked,
  isOwnLocked,
} from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
import {
  definePlugin,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  type WrapContentProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useModelEditor,
  useSelectionFragmentProp,
  useViewStore,
  fontBackgroundColorClear,
  fontBackgroundColorSet,
  fontColorClear,
  fontColorSet,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
// oxlint-disable-next-line react-doctor/no-flush-sync -- ContextMenu disabled state must flush synchronously before contextmenu bubbles to React's delegated listener
import { flushSync } from 'react-dom';

import {
  serializeAIVisibleMarkdown,
  useWorkspaceAiHandoff,
} from '@/registry/components/editor/ai-config';
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/registry/components/editor/context-menu';
import {
  BLOCK_LINK_KEYS,
  type BlockHandleMenuExtension,
  BlockHandleMenuContext,
  BlockMenuFooter,
  BlockMenuHeader,
  BlockMenuLayout,
  type BlockMenuParts,
  BlockMenuQuickAction,
  BlockMenuQuickActions,
  BlockMenuSearch,
  BlockMenuSeparator,
  copyBlockLink,
  DndPlugin,
  DUPLICATE_BLOCK_KEYS,
  useBlockMenuMatch,
  useBlockMenuQuery,
} from '@/registry/components/editor/dnd';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { useEditorActionGuard } from '@/registry/components/editor/editor';
import {
  BACKGROUND_COLORS,
  ScrollableMenuArea,
  TEXT_COLORS,
} from '@/registry/components/editor/font-color-toolbar-button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useCoarsePointer } from '@/registry/components/editor/toolbar-overlay';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';
import { recordRecentEditorColor } from '@/registry/lib/editor-colors';
import {
  getConfiguredHeadingLevels,
  getHeadingLeafFormats,
  getLeafFormat,
  getLeafFormatShortcutKeys,
  getRefusedLeafFormats,
  isWrappedInBlockquote,
  type LeafFormat,
  LIST_LEAF_FORMATS,
  readBlocks,
  setLeafFormat,
  toggleBlockquote,
} from '@/registry/lib/turn-into-block';

const subContentClassName =
  'rounded-xl border border-border/80 p-1 shadow-md animate-none! transition-none! data-closed:animate-none! data-open:animate-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4';

const alignItems = [
  { label: 'Default', value: 'default' },
  { label: 'Left', value: 'left' },
  { label: 'Center', value: 'center' },
  { label: 'Right', value: 'right' },
  { label: 'Justify', value: 'justify' },
] as const;

/**
 * The selection's block state both block menus render from. Its action checks
 * are dry runs, so it runs only inside open menu content.
 */
function useBlockMenuState() {
  const editor = useEditor();
  const hasSelection = useEditorSelector(
    (current) => readBlocks(current).length > 0
  );
  const leafValue = useSelectionFragmentProp({
    defaultValue: 'text',
    getProp: (node) =>
      isElementNode(node) ? getLeafFormat(editor, node) : undefined,
  });
  const alignValue = useSelectionFragmentProp({
    getProp: (node) =>
      isElementNode(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const quoteActive = useEditorSelector((current) =>
    isWrappedInBlockquote(current, readBlocks(current))
  );
  const numberedActive = useEditorSelector(
    (current) =>
      hasPlugin(current, BaseListPlugin) &&
      readBlocks(current).length > 0 &&
      listIsActive(current, { type: 'numbered' })
  );
  // A lock on the blocks, an ancestor or a descendant blocks editing them.
  const locked = useEditorSelector(
    (current) =>
      hasPlugin(current, BaseLockPlugin) &&
      readBlocks(current).length > 0 &&
      containsLocked(current)
  );
  const can = useEditorSelector(
    (current) => {
      const blocks = readBlocks(current).length > 0;
      const indent = hasPlugin(current, BaseIndentPlugin);
      return {
        duplicate:
          blocks &&
          current.can((tx) => {
            blocksDuplicate(tx);
          }),
        indent:
          blocks &&
          indent &&
          current.can((tx) => {
            indentIncrease(tx);
          }),
        continueNumbering:
          blocks &&
          hasPlugin(current, BaseListPlugin) &&
          listIsActive(current, { type: 'numbered' }) &&
          current.can((tx) => {
            listContinue(tx);
          }),
        restartNumbering:
          blocks &&
          hasPlugin(current, BaseListPlugin) &&
          listIsActive(current, { type: 'numbered' }) &&
          current.can((tx) => {
            listRestart(tx);
          }),
        outdent:
          blocks &&
          indent &&
          current.can((tx) => {
            indentDecrease(tx);
          }),
        remove:
          blocks &&
          current.can((tx) => {
            nodesRemove(tx);
          }),
      };
    },
    {
      dependsOn: [
        'selection',
        'structure',
        'properties',
        'readOnly',
        'authored',
      ],
      equalityFn: (a, b) =>
        a.continueNumbering === b.continueNumbering &&
        a.duplicate === b.duplicate &&
        a.indent === b.indent &&
        a.restartNumbering === b.restartNumbering &&
        a.outdent === b.outdent &&
        a.remove === b.remove,
    }
  );
  const headingLevels = useEditorSelector(getConfiguredHeadingLevels);
  const leafItems = [
    {
      label: 'Text',
      value: 'text' as const,
      onSelect: () => setLeafFormat(editor, 'text'),
    },
    ...getHeadingLeafFormats(headingLevels, { maxCount: 3 }).map(
      ([value, label]) => ({
        label,
        value,
        onSelect: () => setLeafFormat(editor, value),
      })
    ),
    ...(hasPlugin(editor, BaseListPlugin)
      ? LIST_LEAF_FORMATS.map(([value, label]) => ({
          label,
          value,
          onSelect: () => setLeafFormat(editor, value),
        }))
      : []),
  ];

  return {
    alignInstalled: hasPlugin(editor, BaseTextAlignPlugin),
    alignValue,
    can,
    editable: hasSelection && !locked,
    hasSelection,
    indentInstalled: hasPlugin(editor, BaseIndentPlugin),
    leafItems,
    leafValue,
    numberedActive,
    quoteActive,
    quoteInstalled: hasPlugin(editor, BaseBlockquotePlugin),
  };
}

type BlockMenuState = ReturnType<typeof useBlockMenuState>;

/** The menu primitives a block menu renders with: context menu or dropdown. */
type MenuParts = BlockMenuParts & {
  CheckboxItem: React.ComponentType<{
    'aria-keyshortcuts'?: string;
    checked: boolean;
    children: React.ReactNode;
    disabled?: boolean;
    onSelect: () => void;
  }>;
  RadioGroup: React.ComponentType<{
    children: React.ReactNode;
    value: string;
    onValueChange: (value: string) => void;
  }>;
  RadioItem: React.ComponentType<{
    'aria-keyshortcuts'?: string;
    children: React.ReactNode;
    disabled?: boolean;
    value: string;
  }>;
  Separator: React.ComponentType;
};

function ContextMenuBlockSeparator() {
  return useBlockMenuQuery() ? null : <ContextMenuSeparator />;
}

const contextMenuParts: MenuParts = {
  CheckboxItem: ContextMenuCheckboxItem,
  Item: ContextMenuItem,
  RadioGroup: ContextMenuRadioGroup,
  RadioItem: ContextMenuRadioItem,
  Separator: ContextMenuBlockSeparator,
  Shortcut: ContextMenuShortcut,
  Sub: ContextMenuSub,
  SubContent: ContextMenuSubContent,
  SubTrigger: ContextMenuSubTrigger,
};

const dropdownMenuParts: MenuParts = {
  CheckboxItem: DropdownMenuCheckboxItem,
  Item: DropdownMenuItem,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
  Separator: BlockMenuSeparator,
  Shortcut: DropdownMenuShortcut,
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
};

// Rendered only while the Turn into submenu is open, so its dry runs cost
// nothing on each edit.
function TurnIntoSubContent({
  parts: { CheckboxItem, RadioGroup, RadioItem, Shortcut },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const formatShortcut = useFormatShortcut();
  const refused = useEditorSelector(
    (current) =>
      getRefusedLeafFormats(
        current,
        state.leafItems.map((item) => item.value)
      ),
    {
      dependsOn: [
        'selection',
        'structure',
        'properties',
        'readOnly',
        'authored',
      ],
      equalityFn: (a, b) =>
        a.length === b.length && a.every((value, index) => value === b[index]),
    }
  );
  const quoteRefused = useEditorSelector(
    (current) =>
      state.quoteInstalled && !current.can((tx) => blockquoteToggle(tx)),
    {
      dependsOn: [
        'selection',
        'structure',
        'properties',
        'readOnly',
        'authored',
      ],
    }
  );
  const quoteShortcut = formatShortcut(
    hasPlugin(editor, BaseBlockquotePlugin)
      ? pluginShortcuts(editor, BaseBlockquotePlugin).toggle?.keys
      : undefined
  );

  return (
    <>
      <RadioGroup
        value={state.leafValue ?? ''}
        onValueChange={(value) => {
          state.leafItems
            .find((candidate) => candidate.value === value)
            ?.onSelect();
        }}
      >
        {state.leafItems.map((item) => {
          const shortcut = formatShortcut(
            getLeafFormatShortcutKeys(editor, item.value)
          );

          return (
            <RadioItem
              key={item.value}
              aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
              disabled={refused.includes(item.value)}
              value={item.value}
            >
              <span>{item.label}</span>
              {shortcut && (
                <Shortcut aria-hidden="true">{shortcut.label}</Shortcut>
              )}
            </RadioItem>
          );
        })}
      </RadioGroup>

      {state.quoteInstalled && (
        <CheckboxItem
          aria-keyshortcuts={quoteShortcut?.ariaKeyShortcuts}
          checked={state.quoteActive}
          disabled={quoteRefused}
          onSelect={() => {
            if (
              !hasPlugin(editor, BaseBlockquotePlugin) ||
              !readBlocks(editor).length ||
              editor.state.readOnly
            ) {
              return;
            }

            toggleBlockquote(editor);
          }}
        >
          <span>Blockquote</span>
          {quoteShortcut && (
            <Shortcut aria-hidden="true">{quoteShortcut.label}</Shortcut>
          )}
        </CheckboxItem>
      )}
    </>
  );
}

const LEAF_FORMAT_SEARCH_TERMS: Record<LeafFormat, readonly string[]> = {
  bulleted: ['Bullet', 'Bulleted list', 'ul'],
  'heading-1': ['Heading 1', 'h1'],
  'heading-2': ['Heading 2', 'h2'],
  'heading-3': ['Heading 3', 'h3'],
  'heading-4': ['Heading 4', 'h4'],
  'heading-5': ['Heading 5', 'h5'],
  'heading-6': ['Heading 6', 'h6'],
  numbered: ['Numbered list', 'Ordered list', 'ol'],
  task: ['To-do list', 'Todo', 'Checklist', 'Task'],
  text: ['Text', 'Paragraph', 'p'],
};

function TurnIntoSearchItems({
  parts: { Item, Shortcut },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const formatShortcut = useFormatShortcut();
  const refused = useEditorSelector(
    (current) =>
      getRefusedLeafFormats(
        current,
        state.leafItems.map((item) => item.value)
      ),
    {
      dependsOn: [
        'selection',
        'structure',
        'properties',
        'readOnly',
        'authored',
      ],
      equalityFn: (a, b) =>
        a.length === b.length && a.every((value, index) => value === b[index]),
    }
  );
  const quoteRefused = useEditorSelector(
    (current) =>
      state.quoteInstalled && !current.can((tx) => blockquoteToggle(tx)),
    {
      dependsOn: [
        'selection',
        'structure',
        'properties',
        'readOnly',
        'authored',
      ],
    }
  );
  const quoteShortcut = formatShortcut(
    hasPlugin(editor, BaseBlockquotePlugin)
      ? pluginShortcuts(editor, BaseBlockquotePlugin).toggle?.keys
      : undefined
  );

  return (
    <>
      {state.leafItems.map((item) => {
        const shortcut = formatShortcut(
          getLeafFormatShortcutKeys(editor, item.value)
        );
        const aliases = LEAF_FORMAT_SEARCH_TERMS[item.value] ?? [];

        return (
          <MenuMatch
            key={item.value}
            terms={['Turn into', item.label, ...aliases]}
          >
            <Item
              aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
              disabled={!state.editable || refused.includes(item.value)}
              onSelect={item.onSelect}
            >
              <RefreshCwIcon />
              <span>Turn into: {item.label}</span>
              {shortcut && (
                <Shortcut aria-hidden="true">{shortcut.label}</Shortcut>
              )}
            </Item>
          </MenuMatch>
        );
      })}

      {state.quoteInstalled && (
        <MenuMatch terms={['Turn into', 'Blockquote', 'Quote']}>
          <Item
            aria-keyshortcuts={quoteShortcut?.ariaKeyShortcuts}
            disabled={!state.editable || quoteRefused}
            onSelect={() => {
              if (
                !hasPlugin(editor, BaseBlockquotePlugin) ||
                !readBlocks(editor).length ||
                editor.state.readOnly
              ) {
                return;
              }

              toggleBlockquote(editor);
            }}
          >
            <RefreshCwIcon />
            <span>Turn into: Blockquote</span>
            {quoteShortcut && (
              <Shortcut aria-hidden="true">{quoteShortcut.label}</Shortcut>
            )}
          </Item>
        </MenuMatch>
      )}
    </>
  );
}

function matchesBlockMenuQuery(
  query: string,
  terms: readonly string[]
): boolean {
  return !query || terms.some((term) => term.toLowerCase().includes(query));
}

function TurnIntoItems({
  parts,
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const { Sub, SubContent, SubTrigger } = parts;
  const query = useBlockMenuQuery();
  const visible = matchesBlockMenuQuery(query, [
    'Turn into',
    'Blockquote',
    'Quote',
    ...state.leafItems.flatMap((item) => [
      item.label,
      ...(LEAF_FORMAT_SEARCH_TERMS[item.value] ?? []),
    ]),
  ]);

  if (!visible) return null;

  if (query) {
    return <TurnIntoSearchItems parts={parts} state={state} />;
  }

  return (
    <Sub>
      <SubTrigger disabled={!state.editable}>
        <RefreshCwIcon />
        Turn into
      </SubTrigger>
      <SubContent className={cn('w-48', subContentClassName)}>
        <TurnIntoSubContent parts={parts} state={state} />
      </SubContent>
    </Sub>
  );
}

function MenuMatch({
  children,
  terms,
}: {
  children: React.ReactNode;
  terms: readonly string[];
}) {
  return useBlockMenuMatch(...terms) ? children : null;
}

function ColorSwatch({
  background,
  color,
  label,
}: {
  background?: string;
  color?: string;
  label?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className="me-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-md border border-border/80 text-[13px] leading-none font-medium"
      style={{ backgroundColor: background, color }}
    >
      {label}
    </span>
  );
}

// Rendered only while its menu is open. Colors apply as marks across every
// selected block.
function ColorItems({
  parts: { Item, Sub, SubContent, SubTrigger },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const query = useBlockMenuQuery();
  const textInstalled = hasPlugin(editor, FontColorPlugin);
  const backgroundInstalled = hasPlugin(editor, FontBackgroundColorPlugin);

  if (!textInstalled && !backgroundInstalled) return null;

  const writable = () =>
    readBlocks(editor).length > 0 && !editor.state.readOnly;
  const setText = (value?: string, name?: string) => {
    if (!hasPlugin(editor, FontColorPlugin) || !writable()) return;
    if (value) {
      fontColorSet(editor, value);
      recordRecentEditorColor(modelEditor, {
        kind: 'text',
        label: name ? `${name} text` : value,
        value,
      });
    } else {
      fontColorClear(editor);
    }
  };
  const setBackground = (value?: string, name?: string) => {
    if (!hasPlugin(editor, FontBackgroundColorPlugin) || !writable()) return;
    if (value) {
      fontBackgroundColorSet(editor, value);
      recordRecentEditorColor(modelEditor, {
        kind: 'background',
        label: name ? `${name} background` : value,
        value,
      });
    } else {
      fontBackgroundColorClear(editor);
    }
  };

  if (query) {
    return (
      <>
        {textInstalled && (
          <>
            <MenuMatch
              terms={['Color', 'Text color', 'Default text', 'Reset color']}
            >
              <Item disabled={!state.editable} onSelect={() => setText()}>
                <ColorSwatch label="A" />
                Default text
              </Item>
            </MenuMatch>
            {TEXT_COLORS.map(({ name, value }) => (
              <MenuMatch
                key={`text-${name}`}
                terms={['Color', 'Text color', `${name} text`, name]}
              >
                <Item
                  disabled={!state.editable}
                  onSelect={() => setText(value, name)}
                >
                  <ColorSwatch color={value} label="A" />
                  {name} text
                </Item>
              </MenuMatch>
            ))}
          </>
        )}
        {backgroundInstalled && (
          <>
            <MenuMatch
              terms={[
                'Color',
                'Background color',
                'Default background',
                'Reset background',
                'bg',
              ]}
            >
              <Item disabled={!state.editable} onSelect={() => setBackground()}>
                <ColorSwatch />
                Default background
              </Item>
            </MenuMatch>
            {BACKGROUND_COLORS.map(({ name, value }) => (
              <MenuMatch
                key={`bg-${name}`}
                terms={[
                  'Color',
                  'Background color',
                  'bg',
                  `${name} background`,
                  `${name} bg`,
                  name,
                ]}
              >
                <Item
                  disabled={!state.editable}
                  onSelect={() => setBackground(value, name)}
                >
                  <ColorSwatch background={value} />
                  {name} background
                </Item>
              </MenuMatch>
            ))}
          </>
        )}
      </>
    );
  }

  return (
    <Sub>
      <SubTrigger disabled={!state.editable}>
        <PaletteIcon />
        Color
      </SubTrigger>
      <SubContent
        className={cn(
          'flex w-[228px] flex-col overflow-hidden',
          subContentClassName
        )}
      >
        <ScrollableMenuArea>
          {textInstalled && (
            <>
              <div className="px-2 py-1 text-xs font-medium text-muted-foreground select-none">
                Text color
              </div>
              <Item onSelect={() => setText()}>
                <ColorSwatch label="A" />
                Default
              </Item>
              {TEXT_COLORS.map(({ name, value }) => (
                <Item key={name} onSelect={() => setText(value, name)}>
                  <ColorSwatch color={value} label="A" />
                  {name}
                </Item>
              ))}
            </>
          )}
          {textInstalled && backgroundInstalled && (
            <div
              aria-hidden="true"
              className="mx-1.5 my-1 h-px bg-border/80"
              role="separator"
            />
          )}
          {backgroundInstalled && (
            <>
              <div className="px-2 py-1 text-xs font-medium text-muted-foreground select-none">
                Background color
              </div>
              <Item onSelect={() => setBackground()}>
                <ColorSwatch />
                Default background
              </Item>
              {BACKGROUND_COLORS.map(({ name, value }) => (
                <Item key={name} onSelect={() => setBackground(value, name)}>
                  <ColorSwatch background={value} />
                  {name}
                </Item>
              ))}
            </>
          )}
        </ScrollableMenuArea>
      </SubContent>
    </Sub>
  );
}

// Mirrors the suggestion toolbar button: hidden where the user cannot propose.
function SuggestEditsItem({ Item }: { Item: MenuParts['Item'] }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const readOnly = useEditorReadOnly();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const view = useEditorSelector((current) => authoredView(current), {
    dependsOn: 'authored',
  });
  const viewing = useEditorSelector((current) => isEditorViewing(current), {
    dependsOn: 'readOnly',
  });
  const visible = useBlockMenuMatch(
    'Suggest edits',
    'Suggesting',
    'Stop suggesting'
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  if (!visible || readOnly || viewing || syncReadOnly || !('intent' in view)) {
    return null;
  }

  const isSuggesting = view.intent === 'propose';
  const lockedSuggesting =
    syncApi !== null && syncStatus.access === 'suggest' && isSuggesting;

  return (
    <Item
      disabled={lockedSuggesting}
      finalFocus={() => {
        focusEditor(editor);

        if (guard && !guard('suggestion')) return;

        authoredSetView(editor, { intent: isSuggesting ? 'edit' : 'propose' });
      }}
    >
      <PencilLineIcon />
      {isSuggesting ? 'Stop suggesting' : 'Suggest edits'}
    </Item>
  );
}

// Both open their own popover, so they act once the menu has moved focus back.
function QuickActionItems({
  parts,
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const handoff = useWorkspaceAiHandoff();
  const commentKeys = hasPlugin(editor, CommentsPlugin)
    ? pluginShortcuts(editor, CommentsPlugin).comment?.keys
    : undefined;
  const aiKeys = hasPlugin(editor, AIPlugin)
    ? pluginShortcuts(editor, AIPlugin).show?.keys
    : undefined;

  return (
    <>
      {hasPlugin(editor, CommentsPlugin) && (
        <BlockMenuQuickAction
          disabled={!state.hasSelection}
          finalFocus={() => {
            focusEditor(editor);

            if (guard && !guard('comment')) return;

            commentsBegin(editor);
          }}
          icon={<MessageSquareIcon />}
          keys={commentKeys}
          label="Comment"
          parts={parts}
        />
      )}
      {hasPlugin(editor, AIPlugin) && (
        <BlockMenuQuickAction
          disabled={!state.hasSelection || !state.editable}
          finalFocus={() => {
            focusEditor(editor);
            if (
              !hasPlugin(editor, AIPlugin) ||
              editor.state.readOnly ||
              (guard && !guard('ai'))
            ) {
              return;
            }

            aiShow(editor);
          }}
          icon={<PlateAiIcon still />}
          keys={aiKeys}
          label="Ask AI"
          parts={parts}
        />
      )}
      {hasPlugin(editor, AIPlugin) && handoff && (
        <BlockMenuQuickAction
          disabled={!state.hasSelection}
          finalFocus={() => {
            if (guard && !guard('ai')) return;

            const blocks = readBlocks(editor);

            handoff({
              blockIds: blocks.flatMap(([node]) =>
                typeof node.id === 'string' ? [node.id] : []
              ),
              selectionText: serializeAIVisibleMarkdown(editor, blocks),
            });
          }}
          icon={<MessagesSquareIcon />}
          label="Ask in Workspace AI"
          parts={parts}
        />
      )}
    </>
  );
}

// The Layout submenu's items after the moves. Alignment stays a flat radio
// group so it never opens a third menu level.
function LayoutItems({
  parts: { Item, RadioGroup, RadioItem, Separator },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const query = useBlockMenuQuery();
  const indentOrNumbering = state.indentInstalled || state.numberedActive;

  if (!state.alignInstalled && !indentOrNumbering) return null;

  return (
    <>
      <Separator />
      {state.alignInstalled && (
        <>
          {!query && (
            <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground select-none">
              Align
            </div>
          )}
          <RadioGroup
            value={
              alignItems.find((item) => item.value === state.alignValue)
                ?.value ?? ''
            }
            onValueChange={(value) => {
              const item = alignItems.find(
                (candidate) => candidate.value === value
              );
              const blocks = readBlocks(editor);

              if (
                !item ||
                !hasPlugin(editor, BaseTextAlignPlugin) ||
                blocks.length === 0 ||
                editor.state.readOnly
              ) {
                return;
              }

              if (selectionGet(editor)) {
                if (item.value === 'default') textAlignClear(editor);
                else textAlignSet(editor, item.value);
                return;
              }

              editor.update((tx) => {
                for (const [, path] of blocks) {
                  if (item.value === 'default') {
                    nodesUnset(tx, 'textAlign', { at: path });
                    nodesUnset(tx, 'align', { at: path });
                  } else {
                    nodesSet(tx, { textAlign: item.value }, { at: path });
                  }
                }
              });
            }}
          >
            {alignItems.map((item) => (
              <MenuMatch key={item.value} terms={['Align', item.label]}>
                <RadioItem disabled={!state.editable} value={item.value}>
                  {query ? `Align: ${item.label}` : item.label}
                </RadioItem>
              </MenuMatch>
            ))}
          </RadioGroup>
          {indentOrNumbering && <Separator />}
        </>
      )}

      {state.indentInstalled && (
        <>
          <MenuMatch terms={['Indent']}>
            <Item
              disabled={!state.can.indent}
              onSelect={() => {
                if (
                  !hasPlugin(editor, BaseIndentPlugin) ||
                  !readBlocks(editor).length ||
                  editor.state.readOnly
                ) {
                  return;
                }

                indentIncrease(editor);
              }}
            >
              <IndentIcon className="[&:dir(rtl)]:-scale-x-100" />
              Indent
            </Item>
          </MenuMatch>
          <MenuMatch terms={['Outdent']}>
            <Item
              disabled={!state.can.outdent}
              onSelect={() => {
                if (
                  !hasPlugin(editor, BaseIndentPlugin) ||
                  !readBlocks(editor).length ||
                  editor.state.readOnly
                ) {
                  return;
                }

                indentDecrease(editor);
              }}
            >
              <OutdentIcon className="[&:dir(rtl)]:-scale-x-100" />
              Outdent
            </Item>
          </MenuMatch>
        </>
      )}

      {state.numberedActive && (
        <>
          <MenuMatch terms={['Restart numbering']}>
            <Item
              disabled={!state.can.restartNumbering}
              onSelect={() => {
                if (
                  !hasPlugin(editor, BaseListPlugin) ||
                  editor.state.readOnly
                ) {
                  return;
                }

                listRestart(editor);
              }}
            >
              <RotateCcwIcon />
              Restart numbering
            </Item>
          </MenuMatch>
          <MenuMatch
            terms={['Continue previous numbering', 'Continue numbering']}
          >
            <Item
              disabled={!state.can.continueNumbering}
              onSelect={() => {
                if (
                  !hasPlugin(editor, BaseListPlugin) ||
                  editor.state.readOnly
                ) {
                  return;
                }

                listContinue(editor);
              }}
            >
              <ListOrderedIcon />
              Continue previous numbering
            </Item>
          </MenuMatch>
        </>
      )}
    </>
  );
}

// Rendered only while the Layout submenu is open or the search filters, so the
// dry runs cost nothing on each edit.
function MoveItems({ editable }: { editable: boolean }) {
  const editor = useEditor();
  const admits = (to: 'next' | 'previous') =>
    editable && transferCheck(editor, { to }).admitted;

  return (
    <>
      <MenuMatch terms={['Move up']}>
        <ContextMenuItem
          disabled={!admits('previous')}
          onSelect={() => {
            transferMove(editor, { announce: 'Moved up', to: 'previous' });
          }}
        >
          <ArrowUpIcon />
          Move up
        </ContextMenuItem>
      </MenuMatch>
      <MenuMatch terms={['Move down']}>
        <ContextMenuItem
          disabled={!admits('next')}
          onSelect={() => {
            transferMove(editor, { announce: 'Moved down', to: 'next' });
          }}
        >
          <ArrowDownIcon />
          Move down
        </ContextMenuItem>
      </MenuMatch>
    </>
  );
}

// The block handle menu's extra items. The handle has already selected its
// blocks, so they act on the selection like the context menu. Each slot is
// rendered only while the menu, or its Layout submenu, is open.
function BlockHandleMenuQuickActions() {
  const state = useBlockMenuState();

  return <QuickActionItems parts={dropdownMenuParts} state={state} />;
}

function BlockHandleMenuStart() {
  const state = useBlockMenuState();

  return (
    <DropdownMenuGroup>
      <TurnIntoItems parts={dropdownMenuParts} state={state} />
      <ColorItems parts={dropdownMenuParts} state={state} />
    </DropdownMenuGroup>
  );
}

function BlockHandleMenuLayout() {
  const state = useBlockMenuState();

  return <LayoutItems parts={dropdownMenuParts} state={state} />;
}

function BlockHandleMenuEnd() {
  const editor = useEditor();

  return hasPlugin(editor, AuthoredReactPlugin) ? (
    <SuggestEditsItem Item={DropdownMenuItem} />
  ) : null;
}

// One value for every render, so providing it re-renders no block handle.
const blockHandleMenuExtension: BlockHandleMenuExtension = {
  end: <BlockHandleMenuEnd />,
  layout: <BlockHandleMenuLayout />,
  quickActions: <BlockHandleMenuQuickActions />,
  start: <BlockHandleMenuStart />,
};

function resolveEventElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return null;
  }

  const node = target as Node;

  if (node.nodeType === 1) return node as Element;

  return node.parentElement;
}

function isPathInSelection(
  editor: ReturnType<typeof useEditor>,
  selection: ReturnType<typeof selectionGet>,
  path: readonly number[]
): boolean {
  if (selection && isNodeSelection(selection)) {
    return selection.paths.some(
      (selectedPath) =>
        selectedPath.length <= path.length &&
        selectedPath.every((segment, index) => path[index] === segment)
    );
  }

  return selectionContains(editor, path);
}

function dispatchForwardedContextMenu(
  container: HTMLDivElement,
  event: MouseEvent,
  forwardedTargetRef: React.RefObject<Element | null>,
  target: Element | null
) {
  const win = container.ownerDocument.defaultView;
  const MouseEventCtor = win?.MouseEvent ?? MouseEvent;

  forwardedTargetRef.current = target;
  try {
    container.dispatchEvent(
      new MouseEventCtor('contextmenu', {
        bubbles: true,
        button: event.button,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      })
    );
  } finally {
    forwardedTargetRef.current = null;
  }
}

function BlockContextMenuWithInk({ children }: WrapContentProps) {
  const inkDrawActive = useViewStore(InkPlugin, (state) => state.tool !== null);

  return (
    <BlockContextMenuInner inkDrawActive={inkDrawActive}>
      {children}
    </BlockContextMenuInner>
  );
}

export function BlockContextMenu({ children }: WrapContentProps) {
  const editor = useEditor();

  if (hasPlugin(editor, InkPlugin)) {
    return <BlockContextMenuWithInk>{children}</BlockContextMenuWithInk>;
  }

  return (
    <BlockContextMenuInner inkDrawActive={false}>
      {children}
    </BlockContextMenuInner>
  );
}

function BlockContextMenuInner({
  children,
  inkDrawActive,
}: WrapContentProps & { inkDrawActive: boolean }) {
  const editor = useEditor();
  const containerRef = React.useRef<HTMLDivElement>(null);
  const forwardedTargetRef = React.useRef<Element | null>(null);
  const nativeContextMenuRef = React.useRef<boolean | null>(null);
  const resetKeepNativeTimerRef = React.useRef<ReturnType<
    typeof globalThis.setTimeout
  > | null>(null);
  const [keepNativeMenu, setKeepNativeMenu] = React.useState(false);
  const isTouch = useCoarsePointer(resolveWindow(editor)?.document);
  const readOnly = useEditorReadOnly();

  const shouldKeepNativeContextMenu = (target: Element) => {
    if (target.closest('[data-board], [data-ink-layer]')) return true;

    if (
      isTouch ||
      readOnly ||
      target.closest('[data-editor-prevent-deselect]')
    ) {
      return false;
    }

    const selectable = target.closest<HTMLElement>(
      '[data-editor-node="element"]'
    );
    const node = selectable ? resolveNode(editor, selectable) : null;

    if (!isElementNode(node) || editor.state.schema.isVoid(node)) {
      return false;
    }

    const domSelection = selectable?.ownerDocument.getSelection();
    if (
      domSelection &&
      !domSelection.isCollapsed &&
      domSelection.rangeCount > 0 &&
      selectionNodeMode(editor) === null &&
      selectable &&
      (domSelection.containsNode(selectable, true) ||
        domSelection.getRangeAt(0).intersectsNode(selectable))
    ) {
      return true;
    }

    const selection = selectionGet(editor);

    if (
      !selection ||
      !isTextSelection(selection) ||
      selectionNodeMode(editor) !== null
    ) {
      return false;
    }

    const viewRoot = editor.state.root ?? 'main';
    const selectionRoot = plateSelectionRoot(selection) ?? 'main';

    if (selectionRoot !== viewRoot) return false;

    const path = nodesPath(editor, node);

    if (!path || !selectionIntersects(editor, path)) {
      return false;
    }

    if (selectionIsExpanded(editor)) return true;

    const openAttr = target
      .closest('[data-editor-open-context-menu]')
      ?.getAttribute('data-editor-open-context-menu');

    if (openAttr === 'true') {
      return false;
    }

    const editable = selectable?.closest('[data-editor="true"]');
    const rootNode = editable?.getRootNode();
    const activeEl =
      rootNode && 'activeElement' in rootNode
        ? (rootNode as Document | ShadowRoot).activeElement
        : editable?.ownerDocument.activeElement;

    return Boolean(
      isEditorFocused(editor) &&
      editable &&
      activeEl &&
      activeEl.closest('[data-editor="true"]') === editable
    );
  };

  const shouldPreventSecondaryPressDefault = (target: Element | null) => {
    if (!target || isTouch || readOnly) return false;
    if (
      target.closest(
        '[data-editor-prevent-deselect], button, a, input, textarea, select'
      )
    ) {
      return false;
    }

    const editable = target.closest('[data-editor="true"]');

    if (!editable || target === editable) return false;

    const selectable = target.closest<HTMLElement>(
      '[data-editor-node="element"]'
    );
    const node = selectable ? resolveNode(editor, selectable) : null;

    return isElementNode(node);
  };

  const onContainerSecondaryPress = React.useEffectEvent(
    (event: MouseEvent, fallbackOnly: boolean) => {
      if (inkDrawActive) return;

      if (resetKeepNativeTimerRef.current !== null) {
        globalThis.clearTimeout(resetKeepNativeTimerRef.current);
        resetKeepNativeTimerRef.current = null;
      }

      if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) {
        nativeContextMenuRef.current = null;
        setKeepNativeMenu(false);
        return;
      }

      const target = resolveEventElement(event.target);

      if (fallbackOnly && nativeContextMenuRef.current !== null) {
        const docSel = target?.ownerDocument.getSelection();
        const preserveExpanded =
          nativeContextMenuRef.current &&
          Boolean(docSel && !docSel.isCollapsed && docSel.rangeCount > 0);

        if (
          (!nativeContextMenuRef.current || preserveExpanded) &&
          shouldPreventSecondaryPressDefault(target)
        ) {
          event.preventDefault();
        }
        return;
      }

      // Snapshot before native right-click mousedown moves selection into
      // an unselected block, and toggle ContextMenu disabled synchronously
      // so native contextmenu bubbles to window unblocked when kept.
      const keepNative = target ? shouldKeepNativeContextMenu(target) : false;

      nativeContextMenuRef.current = keepNative;
      flushSync(() => {
        setKeepNativeMenu(keepNative);
      });

      // Prevent macOS right-click mousedown from selecting the word under
      // the pointer and collapsing an active NodeSelection or expanded text range.
      const docSel = target?.ownerDocument.getSelection();
      const preserveExpanded =
        keepNative &&
        Boolean(docSel && !docSel.isCollapsed && docSel.rangeCount > 0);

      if (
        (!keepNative || preserveExpanded) &&
        shouldPreventSecondaryPressDefault(target)
      ) {
        event.preventDefault();
      }
    }
  );

  const onContainerContextMenu = React.useEffectEvent(
    (container: HTMLDivElement, event: MouseEvent) => {
      if (event.target === container || isTouch || inkDrawActive) return;

      const target = resolveEventElement(event.target);
      const onCanvasSurface = Boolean(
        target?.closest('[data-board], [data-ink-layer]')
      );
      const hadSnapshot = nativeContextMenuRef.current !== null;
      const keepNative =
        onCanvasSurface ||
        (nativeContextMenuRef.current ??
          (target ? shouldKeepNativeContextMenu(target) : false));

      if (keepNative) {
        if (!hadSnapshot || !nativeContextMenuRef.current) {
          flushSync(() => {
            setKeepNativeMenu(true);
          });
        }
        if (resetKeepNativeTimerRef.current !== null) {
          globalThis.clearTimeout(resetKeepNativeTimerRef.current);
        }
        // Defer reset to a macrotask so `keepNativeMenu` stays true until
        // `contextmenu` finishes bubbling to React 19's delegated listener.
        resetKeepNativeTimerRef.current = globalThis.setTimeout(() => {
          resetKeepNativeTimerRef.current = null;
          nativeContextMenuRef.current = null;
          setKeepNativeMenu(false);
        }, 0);
        return;
      }

      if (readOnly || event.defaultPrevented) return;

      // Widget portals mount as React siblings of BlockContextMenu, so
      // synthetic React contextmenu events from portaled blocks bypass
      // ContextMenuTrigger. Forward once onto container so both portaled
      // and non-portaled descendants hit ContextMenuTrigger identically.
      event.preventDefault();
      event.stopPropagation();

      if (keepNativeMenu) {
        flushSync(() => {
          setKeepNativeMenu(false);
        });
      }

      dispatchForwardedContextMenu(
        container,
        event,
        forwardedTargetRef,
        target
      );
    }
  );

  React.useEffect(() => {
    const container = containerRef.current;

    if (!container) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      onContainerSecondaryPress(event, false);
    };
    const handleMouseDown = (event: MouseEvent) => {
      onContainerSecondaryPress(event, true);
    };
    const handleContextMenu = (event: MouseEvent) => {
      onContainerContextMenu(container, event);
    };

    container.addEventListener('pointerdown', handlePointerDown, true);
    container.addEventListener('mousedown', handleMouseDown, true);
    container.addEventListener('contextmenu', handleContextMenu);

    return () => {
      if (resetKeepNativeTimerRef.current !== null) {
        globalThis.clearTimeout(resetKeepNativeTimerRef.current);
        resetKeepNativeTimerRef.current = null;
      }
      container.removeEventListener('pointerdown', handlePointerDown, true);
      container.removeEventListener('mousedown', handleMouseDown, true);
      container.removeEventListener('contextmenu', handleContextMenu);
    };
  }, []);

  return (
    <ContextMenu
      disabled={isTouch || readOnly || inkDrawActive || keepNativeMenu}
      modal={false}
    >
      <ContextMenuTrigger
        onContextMenu={(event) => {
          if (isTouch || inkDrawActive) return;

          const target =
            forwardedTargetRef.current ?? resolveEventElement(event.target);
          const keepNative =
            Boolean(target?.closest('[data-board], [data-ink-layer]')) ||
            (nativeContextMenuRef.current ??
              (target ? shouldKeepNativeContextMenu(target) : false));

          nativeContextMenuRef.current = null;
          setKeepNativeMenu(false);

          if (keepNative) return;

          const openAttr = target
            ?.closest('[data-editor-open-context-menu]')
            ?.getAttribute('data-editor-open-context-menu');
          const disabled =
            (target as HTMLElement | null)?.dataset?.editor === 'true' ||
            readOnly ||
            openAttr === 'false';

          if (disabled) {
            event.preventDefault();
            return;
          }

          if (target?.closest('[data-editor-prevent-deselect]')) {
            return;
          }

          const selectable = target?.closest<HTMLElement>(
            '[data-editor-node="element"]'
          );
          const node = selectable ? resolveNode(editor, selectable) : null;

          const path = isElementNode(node) ? nodesPath(editor, node) : null;
          const selection = selectionGet(editor);
          const viewRoot = editor.state.root ?? 'main';
          const selectionRoot = selection
            ? (plateSelectionRoot(selection) ?? 'main')
            : null;

          if (
            !editor.state.readOnly &&
            isElementNode(node) &&
            (selectionNodeMode(editor) === 'object' ||
              !path ||
              selectionRoot !== viewRoot ||
              !isPathInSelection(editor, selection, path))
          ) {
            editor.update((tx) => {
              selectionSetNodes(tx, [node]);
            });
          }
        }}
      >
        <div className="w-full">
          <div
            ref={containerRef}
            className="w-full"
            onMouseDownCapture={(event) => {
              if (isTouch) return;

              const target = resolveEventElement(event.target);

              if (!target || containerRef.current?.contains(target)) return;
              if (
                event.button !== 2 &&
                !(event.button === 0 && event.ctrlKey)
              ) {
                nativeContextMenuRef.current = null;
                setKeepNativeMenu(false);
                return;
              }
              if (nativeContextMenuRef.current !== null) return;

              const keepNative = shouldKeepNativeContextMenu(target);

              nativeContextMenuRef.current = keepNative;
              if (keepNative !== keepNativeMenu) {
                flushSync(() => {
                  setKeepNativeMenu(keepNative);
                });
              }
            }}
            onPointerDownCapture={(event) => {
              if (isTouch) return;

              const target = resolveEventElement(event.target);

              if (!target || containerRef.current?.contains(target)) return;
              if (
                event.button !== 2 &&
                !(event.button === 0 && event.ctrlKey)
              ) {
                nativeContextMenuRef.current = null;
                setKeepNativeMenu(false);
                return;
              }

              // Portaled overlays (such as [data-ink-layer]) sit outside
              // containerRef in the DOM, so native listeners there miss them;
              // toggle ContextMenu disabled before contextmenu fires so native
              // contextmenu events bubble to window unblocked.
              const keepNative = shouldKeepNativeContextMenu(target);

              nativeContextMenuRef.current = keepNative;
              if (keepNative !== keepNativeMenu) {
                flushSync(() => {
                  setKeepNativeMenu(keepNative);
                });
              }
            }}
          >
            {children}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="flex max-h-[min(78dvh,640px)] w-[256px] max-w-[calc(100vw-16px)] animate-none! flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        data-editor-keep-selection-visible=""
        sideOffset={-16}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <BlockContextMenuItems />
      </ContextMenuContent>
    </ContextMenu>
  );
}

// Rendered only while the context menu is open, so its selectors and dry runs
// cost nothing on each edit.
function BlockContextMenuItems() {
  const editor = useEditor();
  const state = useBlockMenuState();
  const { can, editable, hasSelection } = state;
  const lockInstalled = hasPlugin(editor, BaseLockPlugin);
  const selectionLock = useEditorSelector(
    (current) => {
      const blocks = readBlocks(current);

      if (!hasPlugin(current, BaseLockPlugin) || blocks.length === 0) {
        return {
          canToggle: false,
          isSelectionAllLocked: false,
          isSelectionOwnLocked: false,
        };
      }

      const isSelectionOwnLocked = isOwnLocked(current);

      return {
        canToggle: current.can((tx) => {
          if (isSelectionOwnLocked) unlockNodes(tx);
          else lockNodes(tx);
        }),
        isSelectionAllLocked: blocks.every(([, path]) =>
          isLocked(current, path)
        ),
        isSelectionOwnLocked,
      };
    },
    {
      dependsOn: [
        'selection',
        'structure',
        'properties',
        'readOnly',
        'authored',
      ],
      equalityFn: (a, b) =>
        a.canToggle === b.canToggle &&
        a.isSelectionAllLocked === b.isSelectionAllLocked &&
        a.isSelectionOwnLocked === b.isSelectionOwnLocked,
    }
  );
  const { canToggle, isSelectionAllLocked, isSelectionOwnLocked } =
    selectionLock;
  // The hotkeys are DndPlugin's, so they show only where it binds them.
  const dndInstalled = hasPlugin(editor, DndPlugin);
  const lockDisabled =
    !hasSelection ||
    !canToggle ||
    (isSelectionAllLocked && !isSelectionOwnLocked);
  const lockShortcut = useFormatShortcut()(
    !lockDisabled && hasPlugin(editor, LockPlugin)
      ? pluginShortcuts(editor, LockPlugin).toggle?.keys
      : undefined
  );

  return (
    <BlockMenuSearch footer={<BlockMenuFooter />}>
      <BlockMenuHeader />
      <BlockMenuQuickActions>
        <BlockMenuQuickAction
          disabled={!can.duplicate}
          icon={<CopyIcon />}
          keys={dndInstalled ? DUPLICATE_BLOCK_KEYS : undefined}
          label="Duplicate"
          parts={contextMenuParts}
          onSelect={() => {
            if (editor.state.readOnly) return;

            editor.update((tx) => {
              blocksDuplicate(tx, { select: true });
            });
            focusEditor(editor);
          }}
        />
        <BlockMenuQuickAction
          disabled={!hasSelection}
          icon={<Link2Icon />}
          keys={dndInstalled ? BLOCK_LINK_KEYS : undefined}
          label="Copy link"
          parts={contextMenuParts}
          searchLabel="Copy link to block"
          onSelect={() => {
            const block = readBlocks(editor)[0]?.[0];

            if (isElementNode(block)) {
              void copyBlockLink(editor, block);
            }
          }}
        />
        <QuickActionItems parts={contextMenuParts} state={state} />
        <BlockMenuQuickAction
          disabled={!can.remove}
          icon={<Trash2Icon />}
          label="Delete"
          parts={contextMenuParts}
          shortcut="Del"
          variant="destructive"
          onSelect={() => {
            if (editor.state.readOnly) return;

            editor.update((tx) => {
              tx.run(RemoveNodes);
            });
          }}
        />
      </BlockMenuQuickActions>
      <ContextMenuBlockSeparator />

      <ContextMenuGroup>
        <TurnIntoItems parts={contextMenuParts} state={state} />
        <ColorItems parts={contextMenuParts} state={state} />
        <BlockMenuLayout parts={contextMenuParts}>
          <MoveItems editable={editable} />
          <LayoutItems parts={contextMenuParts} state={state} />
        </BlockMenuLayout>
      </ContextMenuGroup>
      <ContextMenuBlockSeparator />

      <ContextMenuGroup>
        {hasPlugin(editor, AuthoredReactPlugin) && (
          <SuggestEditsItem Item={ContextMenuItem} />
        )}
        <MenuMatch terms={['Cut']}>
          <ContextMenuItem
            disabled={!can.remove}
            onSelect={() => {
              if (editor.state.readOnly) return;

              void cutClipboard(editor, {
                at: transferNodes(editor),
              });
            }}
          >
            <ScissorsIcon />
            Cut
          </ContextMenuItem>
        </MenuMatch>
        {lockInstalled && (
          <MenuMatch terms={['Lock block', 'Unlock block']}>
            <ContextMenuItem
              aria-keyshortcuts={lockShortcut?.ariaKeyShortcuts}
              disabled={lockDisabled}
              onSelect={() => {
                if (editor.state.readOnly) return;

                editor.update((tx) => {
                  if (isSelectionOwnLocked) unlockNodes(tx);
                  else lockNodes(tx);
                });
              }}
            >
              {isSelectionOwnLocked ? <LockOpenIcon /> : <LockIcon />}
              {isSelectionOwnLocked
                ? 'Unlock block'
                : isSelectionAllLocked
                  ? 'Locked by parent'
                  : 'Lock block'}
              {lockShortcut && (
                <ContextMenuShortcut aria-hidden="true">
                  {lockShortcut.label}
                </ContextMenuShortcut>
              )}
            </ContextMenuItem>
          </MenuMatch>
        )}
      </ContextMenuGroup>
    </BlockMenuSearch>
  );
}

function BlockHandleMenuProvider({ children }: { children: React.ReactNode }) {
  return (
    <BlockHandleMenuContext value={blockHandleMenuExtension}>
      {children}
    </BlockHandleMenuContext>
  );
}

export const BlockMenuKit = [
  definePlugin({
    key: 'blockMenuUi',
    build() {
      return [
        provide(slotFacet, {
          component: BlockContextMenu,
          name: 'wrapContent',
          pluginKey: 'blockMenuUi',
        }),
        provide(slotFacet, {
          component: BlockHandleMenuProvider,
          name: 'wrapRoot',
          pluginKey: 'blockMenuUi',
        }),
      ];
    },
  }),
];
