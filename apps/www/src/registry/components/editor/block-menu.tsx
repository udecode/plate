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
  blockOf,
  BlockquotePlugin,
  blockquoteToggle,
  definePlugin,
  editorOf,
  elementOf,
  ends,
  fontBackgroundColorClear,
  FontBackgroundColorPlugin,
  fontBackgroundColorSet,
  fontColorClear,
  FontColorPlugin,
  fontColorSet,
  hasPlugin,
  indentDecrease,
  indentIncrease,
  IndentPlugin,
  insertBlocks,
  isCollapsed,
  isElementNode,
  listContinue,
  listIsActive,
  ListPlugin,
  listRestart,
  move,
  type NodeKey,
  pluginShortcuts,
  point,
  rangeOf,
  removeNode,
  select,
  type Selection,
  selectionOf,
  setProps,
  textAlignClear,
  TextAlignPlugin,
  textAlignSet,
  textOf,
  type Transaction,
  widthOf,
} from 'platejs';
import { AIPlugin, aiShow } from 'platejs/ai/react';
import { AuthoredPlugin, authoredSetView } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { commentsBegin } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  focusEditor,
  isEditorFocused,
  mountedOf,
  resolveWindow,
} from 'platejs/dom';
import {
  LockPlugin as CoreLockPlugin,
  lockNodes,
  unlockNodes,
  containsLocked,
  isLocked,
  isOwnLocked,
} from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
import {
  slotView,
  type SlotProps,
  useActiveRoot,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
  useSelectionFragmentProp,
  useViewStore,
} from 'platejs/react';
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
import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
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
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';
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

const duplicateSelectedBlocks = (
  tx: Transaction,
  options?: { select?: boolean }
) => {
  const blocks = readBlocks(editorOf(tx));
  const last = blocks.at(-1);
  if (!last) return;
  const nodes = blocks.map((b) => b.node);
  const insertAt = last.at + widthOf(tx.state, last.node);
  insertBlocks(tx, nodes, last.key, 'after');
  if (options?.select) {
    select(tx, point(insertAt + 1, last.root));
  }
};

const removeSelectedBlocks = (tx: Transaction) => {
  const blocks = readBlocks(editorOf(tx));
  for (const blk of [...blocks].reverse()) {
    removeNode(tx, blk.key);
  }
};

const siblingMoveTarget = (
  editor: ReturnType<typeof useEditor>,
  keys: readonly NodeKey[],
  to: 'next' | 'previous'
) => {
  const edgeKey = to === 'previous' ? keys[0] : keys.at(-1);
  if (!edgeKey) return null;
  const blk = elementOf(editor, edgeKey);
  if (!blk) return null;
  const chain = editor.doc.resolve(point(blk.at, blk.root));
  const parentEntry = chain.at(-1);
  const parentBlock = parentEntry ? elementOf(editor, parentEntry.key) : null;
  const siblings = parentBlock
    ? parentBlock.node.children
    : editor.doc.toJSON().children;
  let pos = parentBlock ? parentBlock.at + 1 : 0;
  const positions: Array<{ start: number; end: number }> = [];
  for (const child of siblings) {
    const w = widthOf(editor.state, child);
    positions.push({ end: pos + w, start: pos });
    pos += w;
  }
  const idx = positions.findIndex((p) => p.start === blk.at);
  if (idx === -1) return null;
  if (to === 'previous') {
    const prev = positions[idx - 1];
    return prev ? point(prev.start, blk.root) : null;
  }
  const next = positions[idx + 1];
  return next ? point(next.end, blk.root) : null;
};

const resolveDomBlock = (
  editor: ReturnType<typeof useEditor>,
  domEl: HTMLElement | null
) => {
  if (!domEl) return null;
  const pt = mountedOf(editor)?.view.fromDOM(domEl, 0, 1);
  return pt ? blockOf(editor, pt) : null;
};

const selectionRootOf = (selection: Selection | null): string | undefined => {
  if (!selection) return undefined;
  const range = rangeOf(selection);
  if (range) return ends(range).root;
  return undefined;
};

const isKeyInSelection = (
  editor: ReturnType<typeof useEditor>,
  selection: Selection | null,
  key: NodeKey
): boolean => {
  if (!selection) return false;
  if (selection.kind === 'node') {
    return selection.keys.includes(key);
  }
  const range = rangeOf(selection);
  const blk = range ? elementOf(editor, key) : null;
  if (!range || !blk) return false;
  const sel = ends(range);
  return (
    sel.root === blk.root &&
    sel.to >= blk.at &&
    sel.from <= blk.at + widthOf(editor.state, blk.node)
  );
};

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
      hasPlugin(current, ListPlugin) &&
      readBlocks(current).length > 0 &&
      listIsActive(current, { type: 'numbered' })
  );
  // A lock on the blocks, an ancestor or a descendant blocks editing them.
  const locked = useEditorSelector(
    (current) =>
      hasPlugin(current, CoreLockPlugin) &&
      readBlocks(current).length > 0 &&
      containsLocked(current)
  );
  const can = useEditorSelector(
    (current) => {
      const blocks = readBlocks(current).length > 0;
      const indent = hasPlugin(current, IndentPlugin);
      return {
        duplicate:
          blocks &&
          current.can((tx) => {
            duplicateSelectedBlocks(tx);
          }),
        indent:
          blocks &&
          indent &&
          current.can((tx) => {
            if (!indentIncrease(tx)) tx.refuse('no-op');
          }),
        continueNumbering:
          blocks &&
          hasPlugin(current, ListPlugin) &&
          listIsActive(current, { type: 'numbered' }) &&
          current.can((tx) => {
            if (!listContinue(tx)) tx.refuse('no-op');
          }),
        restartNumbering:
          blocks &&
          hasPlugin(current, ListPlugin) &&
          listIsActive(current, { type: 'numbered' }) &&
          current.can((tx) => {
            if (!listRestart(tx)) tx.refuse('no-op');
          }),
        outdent:
          blocks &&
          indent &&
          current.can((tx) => {
            if (!indentDecrease(tx)) tx.refuse('no-op');
          }),
        remove:
          blocks &&
          current.can((tx) => {
            removeSelectedBlocks(tx);
          }),
      };
    },
    {
      dependsOn: ['document', 'selection', 'configuration'],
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
    ...(hasPlugin(editor, ListPlugin)
      ? LIST_LEAF_FORMATS.map(([value, label]) => ({
          label,
          value,
          onSelect: () => setLeafFormat(editor, value),
        }))
      : []),
  ];

  return {
    alignInstalled: hasPlugin(editor, TextAlignPlugin),
    alignValue,
    can,
    editable: hasSelection && !locked,
    hasSelection,
    indentInstalled: hasPlugin(editor, IndentPlugin),
    leafItems,
    leafValue,
    numberedActive,
    quoteActive,
    quoteInstalled: hasPlugin(editor, BlockquotePlugin),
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
      equalityFn: (a, b) =>
        a.length === b.length && a.every((value, index) => value === b[index]),
    }
  );
  const quoteRefused = useEditorSelector(
    (current) =>
      state.quoteInstalled &&
      !current.can((tx) => {
        if (!blockquoteToggle(tx)) tx.refuse('no-op');
      }),
    { dependsOn: ['document', 'selection', 'configuration'] }
  );
  const quoteShortcut = formatShortcut(
    hasPlugin(editor, BlockquotePlugin)
      ? pluginShortcuts(editor, BlockquotePlugin).find(
          (shortcut) => shortcut.name === 'toggle'
        )?.keys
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
              !hasPlugin(editor, BlockquotePlugin) ||
              !readBlocks(editor).length ||
              editor.readOnly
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
      equalityFn: (a, b) =>
        a.length === b.length && a.every((value, index) => value === b[index]),
    }
  );
  const quoteRefused = useEditorSelector(
    (current) =>
      state.quoteInstalled &&
      !current.can((tx) => {
        if (!blockquoteToggle(tx)) tx.refuse('no-op');
      }),
    { dependsOn: ['document', 'selection', 'configuration'] }
  );
  const quoteShortcut = formatShortcut(
    hasPlugin(editor, BlockquotePlugin)
      ? pluginShortcuts(editor, BlockquotePlugin).find(
          (shortcut) => shortcut.name === 'toggle'
        )?.keys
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
                !hasPlugin(editor, BlockquotePlugin) ||
                !readBlocks(editor).length ||
                editor.readOnly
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
  const modelEditor = useEditor();
  const query = useBlockMenuQuery();
  const textInstalled = hasPlugin(editor, FontColorPlugin);
  const backgroundInstalled = hasPlugin(editor, FontBackgroundColorPlugin);

  if (!textInstalled && !backgroundInstalled) return null;

  const writable = () => readBlocks(editor).length > 0 && !editor.readOnly;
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
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const view = usePluginStore(AuthoredPlugin);
  const viewing = useEditorSelector((current) => current.readOnly, {
    dependsOn: 'configuration',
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
    ? pluginShortcuts(editor, CommentsPlugin).find(
        (shortcut) => shortcut.name === 'comment'
      )?.keys
    : undefined;
  const aiKeys = hasPlugin(editor, AIPlugin)
    ? pluginShortcuts(editor, AIPlugin).find(
        (shortcut) => shortcut.name === 'show'
      )?.keys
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
              editor.readOnly ||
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
            const entries: Array<
              readonly [(typeof blocks)[number]['node'], number[]]
            > = blocks.flatMap((blk) => {
              const p = editor.doc.path(point(blk.at, blk.root));
              return p ? [[blk.node, [...p.path]] as const] : [];
            });

            handoff({
              blockIds: blocks.flatMap((blk) =>
                typeof blk.node.id === 'string' ? [blk.node.id] : []
              ),
              selectionText: serializeAIVisibleMarkdown(editor, entries),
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
                !hasPlugin(editor, TextAlignPlugin) ||
                blocks.length === 0 ||
                editor.readOnly
              ) {
                return;
              }

              if (selectionOf(editor)) {
                if (item.value === 'default') textAlignClear(editor);
                else textAlignSet(editor, item.value);
                return;
              }

              editor.update((tx) => {
                for (const blk of blocks) {
                  if (item.value === 'default') {
                    setProps(tx, blk.key, { align: null, textAlign: null });
                  } else {
                    setProps(tx, blk.key, { textAlign: item.value });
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
                  !hasPlugin(editor, IndentPlugin) ||
                  !readBlocks(editor).length ||
                  editor.readOnly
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
                  !hasPlugin(editor, IndentPlugin) ||
                  !readBlocks(editor).length ||
                  editor.readOnly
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
                if (!hasPlugin(editor, ListPlugin) || editor.readOnly) {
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
                if (!hasPlugin(editor, ListPlugin) || editor.readOnly) {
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
  const admits = (to: 'next' | 'previous') => {
    if (!editable) return false;
    const keys = readBlocks(editor).map((b) => b.key);
    const target = siblingMoveTarget(editor, keys, to);
    if (!target || keys.length === 0) return false;
    return editor.can((tx) => {
      for (const key of keys) move(tx, key, target);
    });
  };
  const runMove = (to: 'next' | 'previous') => {
    const keys = readBlocks(editor).map((b) => b.key);
    const target = siblingMoveTarget(editor, keys, to);
    if (!target || keys.length === 0) return;
    editor.update((tx) => {
      for (const key of keys) move(tx, key, target);
    });
  };

  return (
    <>
      <MenuMatch terms={['Move up']}>
        <ContextMenuItem
          disabled={!admits('previous')}
          onSelect={() => {
            runMove('previous');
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
            runMove('next');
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

const INK_PLUGIN_REF = { key: 'ink' } as const;

function BlockContextMenuWithInk({ children }: SlotProps) {
  const inkDrawActive = useViewStore(
    INK_PLUGIN_REF,
    (state: { tool?: unknown }) => state.tool !== null
  );

  return (
    <BlockContextMenuInner inkDrawActive={inkDrawActive}>
      {children}
    </BlockContextMenuInner>
  );
}

export function BlockContextMenu(props: SlotProps) {
  const editor = useEditor();

  if (hasPlugin(editor, 'ink')) {
    return <BlockContextMenuWithInk {...props} />;
  }

  return (
    <BlockContextMenuInner inkDrawActive={false}>
      {props.children}
    </BlockContextMenuInner>
  );
}

function BlockContextMenuInner({
  children,
  inkDrawActive,
}: {
  children?: React.ReactNode;
  inkDrawActive: boolean;
}) {
  const editor = useEditor();
  const { root: activeRoot } = useActiveRoot();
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
    const blk = resolveDomBlock(editor, selectable);

    if (!blk || editor.state.schema.nodes[blk.node.type]?.void === true) {
      return false;
    }

    const sel = selectionOf(editor);
    const domSelection = selectable?.ownerDocument.getSelection();
    if (
      domSelection &&
      !domSelection.isCollapsed &&
      domSelection.rangeCount > 0 &&
      sel?.kind !== 'node' &&
      selectable &&
      (domSelection.containsNode(selectable, true) ||
        domSelection.getRangeAt(0).intersectsNode(selectable))
    ) {
      return true;
    }

    const range = rangeOf(sel);
    if (!range || sel?.kind === 'node') {
      return false;
    }

    const viewRoot = activeRoot ?? 'main';
    const selRoot = selectionRootOf(sel) ?? 'main';

    if (selRoot !== viewRoot) return false;

    if (!isKeyInSelection(editor, sel, blk.key)) {
      return false;
    }

    if (!isCollapsed(range)) return true;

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
    const blk = resolveDomBlock(editor, selectable);

    return blk !== null;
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
          const blk = resolveDomBlock(editor, selectable ?? null);

          const selection = selectionOf(editor);
          const viewRoot = activeRoot ?? 'main';
          const selRoot = selection
            ? (selectionRootOf(selection) ?? 'main')
            : null;

          if (
            !editor.readOnly &&
            blk &&
            ((selection?.kind === 'node' && selection.mode === 'object') ||
              selRoot !== viewRoot ||
              !isKeyInSelection(editor, selection, blk.key))
          ) {
            editor.update((tx) => {
              select(tx, { kind: 'node', keys: [blk.key], mode: 'block' });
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
  const lockInstalled = hasPlugin(editor, CoreLockPlugin);
  const selectionLock = useEditorSelector(
    (current) => {
      const blocks = readBlocks(current);

      if (!hasPlugin(current, CoreLockPlugin) || blocks.length === 0) {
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
        isSelectionAllLocked: blocks.every((blk) => isLocked(current, blk.key)),
        isSelectionOwnLocked,
      };
    },
    {
      dependsOn: ['document', 'selection', 'configuration'],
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
      ? pluginShortcuts(editor, LockPlugin).find(
          (shortcut) => shortcut.name === 'toggle'
        )?.keys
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
            if (editor.readOnly) return;

            editor.update((tx) => {
              duplicateSelectedBlocks(tx, { select: true });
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
            const block = readBlocks(editor)[0]?.node;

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
            if (editor.readOnly) return;

            editor.update((tx) => {
              removeSelectedBlocks(tx);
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
              if (editor.readOnly) return;

              const blocks = readBlocks(editor);
              const text = blocks.map((b) => textOf(editor, b.key)).join('\n');
              void globalThis.navigator?.clipboard?.writeText(text);
              editor.update((tx) => {
                removeSelectedBlocks(tx);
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
                if (editor.readOnly) return;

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

function BlockHandleMenuProvider({ children }: SlotProps) {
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
        slotView('wrapRoot', BlockContextMenu),
        slotView('wrapRoot', BlockHandleMenuProvider),
      ];
    },
  }),
];
