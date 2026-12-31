'use client';

import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  AtSignIcon,
  CheckIcon,
  CopyIcon,
  IndentIcon,
  KeyboardIcon,
  ListOrderedIcon,
  LockIcon,
  LockOpenIcon,
  OutdentIcon,
  PlusIcon,
  RefreshCwIcon,
  RemoveFormattingIcon,
  RotateCcwIcon,
  ScissorsIcon,
  SubscriptIcon,
  SuperscriptIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  type Block,
  BlockquotePlugin,
  blockquoteToggle,
  elementOf,
  type ElementNode,
  ends,
  fontBackgroundColorSet,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  fontColorSet,
  formattingClear,
  FormattingPlugin,
  hasPlugin,
  indentDecrease,
  indentIncrease,
  IndentPlugin,
  insertBlocks,
  insertText,
  isCollapsed,
  kbdIsActive,
  KbdPlugin,
  kbdToggle,
  listClear,
  listContinue,
  listIsActive,
  ListPlugin,
  listRestart,
  move,
  type NodeKey,
  ParagraphPlugin,
  pluginElementType,
  pluginShortcuts,
  point,
  rangeOf,
  removeNode,
  scriptIsActive,
  ScriptPlugin,
  scriptToggle,
  select,
  selectionOf,
  span,
  TextAlignPlugin,
  textAlignSet,
  textOf,
  type Transaction,
  valueOf,
  widthOf,
} from 'platejs';
import {
  containsLocked,
  isLocked,
  isOwnLocked,
  lockNodes,
  LockPlugin,
  unlockNodes,
} from 'platejs/lock';
import {
  type CommandDef,
  createCommandRegistry,
  type Editor,
  type ResolvedCommand,
  useEditor,
  useEditorSelector,
  type WhenExpr,
} from 'platejs/react';
import * as React from 'react';

import { readMenuBlocks } from '@/registry/components/editor/block-meta';
import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type ShortcutKeys,
  useFormatShortcut,
} from '@/registry/hooks/use-shortcut-props';
import {
  NAMED_COLORS,
  recordRecentEditorColor,
} from '@/registry/lib/editor-colors';
import { openOptionalAI } from '@/registry/lib/editor-facets';
import {
  getConfiguredHeadingLevels,
  getHeadingLeafFormats,
  getLeafFormat,
  getLeafFormatShortcutKeys,
  isLeafFormatActive,
  isWrappedInBlockquote,
  LIST_LEAF_FORMATS,
  type LeafFormat,
  readBlocks,
  turnIntoLeaf,
} from '@/registry/lib/turn-into-block';

/** The context and handle menus, or the floating toolbar and the bar of a phone. */
type BlockSurface = 'context' | 'floating';
type Run = (editor: Editor, tx: Transaction) => boolean | void;

type BlockCommand = CommandDef &
  Readonly<{
    hotkey?: (editor: Editor) => ShortcutKeys | undefined;
    icon?: React.ReactNode;
    /** Its name under a heading that says the rest, such as `Left` under Align. */
    label: string;
  }>;

const is = (key: string, value?: string): WhenExpr =>
  value ? { key, kind: 'eq', value } : { key, kind: 'truthy' };
const hotkeyOf = (plugin: { key: string }, name: string) => (editor: Editor) =>
  hasPlugin(editor, plugin)
    ? pluginShortcuts(editor, plugin).find((each) => each.name === name)?.keys
    : undefined;

export const readMenuKeys = (editor: Editor): readonly NodeKey[] =>
  readMenuBlocks(editor).map(([, key]) => key);

const KEYS: Record<BlockSurface, typeof readMenuKeys> = {
  /** The selected nodes, or the text blocks that a text selection is in. */
  context: (editor) => {
    const selection = selectionOf(editor);
    return selection?.kind === 'node'
      ? selection.keys.filter((key) => elementOf(editor, key))
      : readBlocks(editor).map(({ key }) => key);
  },
  floating: readMenuKeys,
};

export const areEditable = (editor: Editor, keys: readonly NodeKey[]) =>
  keys.length > 0 &&
  !(hasPlugin(editor, LockPlugin) && containsLocked(editor, keys));

/** Where blocks go to pass the block beside them, or null when nothing is there. */
export function pastSibling(
  editor: Editor,
  keys: readonly NodeKey[],
  side: 'next' | 'previous'
) {
  const edge = side === 'previous' ? keys[0] : keys.at(-1);
  const block = edge ? elementOf(editor, edge) : null;
  if (!block) return null;
  const { at, node, root } = block;
  const above = editor.doc.resolve(point(at, root)).at(-1);
  const parent = above ? elementOf(editor, above.key) : null;
  const { children, roots } = valueOf(editor);
  const top = root ? (roots?.[root] ?? []) : children;
  let pos = parent ? parent.at + 1 : 0;
  for (const child of parent?.node.children ?? top) {
    const end = pos + widthOf(editor.state, child);
    if (side === 'previous' && end === at) return point(pos, root);
    if (side === 'next' && pos === at + widthOf(editor.state, node)) {
      return point(end, root);
    }
    pos = end;
  }
  return null;
}

const FORMATS = [
  ['text', 'Text'] as const,
  ...getHeadingLeafFormats([1, 2, 3, 4, 5, 6]),
  ...LIST_LEAF_FORMATS,
];
const FORMAT_KEYWORDS: Partial<Record<LeafFormat, readonly string[]>> = {
  bulleted: ['ul'],
  numbered: ['Ordered list', 'ol'],
  task: ['Todo', 'Checklist', 'Task'],
  text: ['Paragraph', 'p'],
};
const ONLY: Record<BlockSurface, ReadonlySet<string>> = {
  context: new Set(['background', 'format', 'numbering', 'quote', 'text']),
  floating: new Set(['clear', 'insert', 'marks', 'typing']),
};

function createBlockCommands(surface: BlockSurface) {
  const isContext = surface === 'context';
  const readKeys = KEYS[surface];
  const registry = createCommandRegistry();
  let order = 0;
  const add = (
    group: string,
    title: string,
    icon: React.ReactNode,
    run: Run,
    {
      menu,
      when,
      ...more
    }: Partial<BlockCommand> & { menu?: string; when?: WhenExpr } = {}
  ) => {
    if (ONLY[isContext ? 'floating' : 'context'].has(group)) return;
    order += 1;
    registry.registerCommand({
      icon,
      id: title,
      label: title,
      run,
      surfaces: [{ group, order, submenuId: menu, surface, when }],
      title,
      ...more,
    });
  };
  /** The same, but off while a try of it changes nothing. */
  const addTried: typeof add = (group, title, icon, run, more) =>
    add(group, title, icon, run, { canRun: run, ...more });

  const remove: Run = (editor, tx) => {
    const keys = readKeys(editor);
    for (const key of [...keys].reverse()) removeNode(tx, key);
    return keys.length > 0;
  };
  const cut: Run = (editor, tx) => {
    const text = readKeys(editor).map((key) => textOf(editor, key));
    void globalThis.navigator?.clipboard?.writeText(text.join('\n'));
    return remove(editor, tx);
  };
  const lock = (set: typeof lockNodes) => (editor: Editor, tx: Transaction) => {
    for (const key of readKeys(editor)) set(tx, { at: key });
  };
  /** Puts blocks after the last one, with the caret in the first of them. */
  const insertAfter = (
    tx: Transaction,
    after: Block | null | undefined,
    nodes: readonly ElementNode[],
    movesCaret = true
  ) => {
    if (!after) return false;
    const end = after.at + widthOf(tx.state, after.node);
    insertBlocks(tx, nodes, after.key, 'after');
    if (movesCaret) select(tx, point(end + 1, after.root));
    return true;
  };
  addTried('duplicate', 'Duplicate', <CopyIcon />, (editor, tx) => {
    const blocks = readKeys(editor).flatMap((key) => elementOf(tx, key) ?? []);
    const nodes = blocks.map(({ node }) => node);
    return insertAfter(tx, blocks.at(-1), nodes, isContext);
  });
  addTried('insert', 'Insert below', <PlusIcon />, (editor, tx) => {
    const key = readKeys(editor).at(-1);
    const type = pluginElementType(editor, ParagraphPlugin);
    const node = { children: [{ text: '' }], type };
    return insertAfter(tx, key && elementOf(tx, key), [node]);
  });
  add('block', 'Cut', <ScissorsIcon />, cut, { canRun: remove });
  const addLock = (
    state: string,
    title: string,
    icon: React.ReactNode,
    run: Run
  ) =>
    addTried('block', title, icon, run, {
      hotkey: hotkeyOf(LockPlugin, 'toggle'),
      keywords: ['Lock block', 'Unlock block'],
      when: is('at.lock', state),
    });
  addLock('none', 'Lock block', <LockIcon />, lock(lockNodes));
  addLock('own', 'Unlock block', <LockOpenIcon />, lock(unlockNodes));
  addLock('inherited', 'Locked by parent', <LockIcon />, () => false);
  addTried('delete', 'Delete', <Trash2Icon />, remove);

  const editable = is('at.editable');
  add('ai', 'Ask AI', <PlateAiIcon />, () => {}, {
    hotkey: hotkeyOf({ key: 'ai' }, 'show'),
    precondition: editable,
    runAsync: openOptionalAI,
    when: is('ai'),
  });
  const layout = isContext ? { menu: 'layout' } : {};
  const addMove = (
    side: 'next' | 'previous',
    title: string,
    icon: React.ReactNode
  ) => {
    const run: Run = (editor, tx) => {
      const keys = readKeys(editor);
      const to = pastSibling(editor, keys, side);
      if (!to) return false;
      // They all go to the same place, so on the way up the last one goes first.
      const inOrder = side === 'previous' ? [...keys].reverse() : keys;
      for (const key of inOrder) move(tx, key, to);
      return true;
    };
    addTried('move', title, icon, run, { ...layout, precondition: editable });
  };
  addMove('previous', 'Move up', <ArrowUpIcon />);
  addMove('next', 'Move down', <ArrowDownIcon />);
  const addAlign = (label: string, icon: React.ReactNode) => {
    const value = label.toLowerCase();
    const align = value === 'default' ? undefined : value;
    const set: Run = (_, tx) => void textAlignSet(tx, align);
    add('align', `Align: ${label}`, icon, set, {
      ...layout,
      id: `Align ${value}`,
      label,
      precondition: editable,
      toggled: is('at.align', value),
      when: is(TextAlignPlugin.key),
    });
  };
  addAlign('Default', null);
  addAlign('Left', <AlignLeftIcon />);
  addAlign('Center', <AlignCenterIcon />);
  addAlign('Right', <AlignRightIcon />);
  addAlign('Justify', <AlignJustifyIcon />);
  const addList = (
    group: 'indent' | 'numbering',
    title: string,
    icon: React.ReactNode,
    run: (tx: Transaction) => boolean | void
  ) =>
    addTried(group, title, icon, (_, tx) => run(tx), {
      ...layout,
      keywords: [title.replace('previous ', '')],
      when: is(group === 'indent' ? IndentPlugin.key : 'at.numbered'),
    });
  addList('indent', 'Indent', <IndentIcon />, indentIncrease);
  addList('indent', 'Outdent', <OutdentIcon />, indentDecrease);
  addList('numbering', 'Restart numbering', <RotateCcwIcon />, listRestart);
  addList(
    'numbering',
    'Continue previous numbering',
    <ListOrderedIcon />,
    listContinue
  );

  add(
    'clear',
    'Clear formatting',
    <RemoveFormattingIcon />,
    (_, tx) => {
      formattingClear(tx);
    },
    {
      hotkey: hotkeyOf(FormattingPlugin, 'clear'),
      when: is(FormattingPlugin.key),
    }
  );
  const toggleKbd: Run = (_, tx) => {
    kbdToggle(tx);
    const range = rangeOf(tx.state.selection);
    if (range) select(tx, point(ends(range).to, ends(range).root));
  };
  add('marks', 'Keyboard input', <KeyboardIcon />, toggleKbd, {
    toggled: is('at.kbd'),
    when: is(KbdPlugin.key),
  });
  const addScript = (
    value: 'sub' | 'sup',
    title: string,
    icon: React.ReactNode
  ) =>
    add('marks', title, icon, (_, tx) => void scriptToggle(tx, value), {
      hotkey: hotkeyOf(ScriptPlugin, title.toLowerCase()),
      toggled: is('at.script', value),
      when: is(ScriptPlugin.key),
    });
  addScript('sup', 'Superscript', <SuperscriptIcon />);
  addScript('sub', 'Subscript', <SubscriptIcon />);
  const mention: Run = (editor, tx) => {
    const range = rangeOf(selectionOf(editor));
    const { root, to } = range ? ends(range) : { root: undefined, to: 0 };
    const isCaret = !!range && isCollapsed(range) && to > 0;
    const before = isCaret ? textOf(editor, span(to - 1, to, root)) : '';
    insertText(tx, before && !/[\s"']/.test(before) ? ' @' : '@');
  };
  add('typing', 'Mention', <AtSignIcon />, mention);

  for (const [format, label] of FORMATS) {
    const run: Run = (editor, tx) => {
      const listInstalled = hasPlugin(editor, ListPlugin);
      return tx.run(turnIntoLeaf, { format, listInstalled });
    };
    add('format', `Turn into: ${label}`, <RefreshCwIcon />, run, {
      // Nothing changes for the current format, but it stays on.
      canRun: (editor, tx) =>
        isLeafFormatActive(editor, format) || run(editor, tx),
      hotkey: (editor) => getLeafFormatShortcutKeys(editor, format),
      id: format,
      keywords: FORMAT_KEYWORDS[format] ?? [format.replace('eading-', '')],
      label,
      menu: 'turn-into',
      toggled: is('at.format', format),
      when: is(`at.has.${format}`),
    });
  }
  const quote: Run = (editor, tx) => {
    if (!blockquoteToggle(tx)) return false;
    if (hasPlugin(editor, ListPlugin)) listClear(tx, { preserveProps: true });
    return true;
  };
  addTried('quote', 'Turn into: Blockquote', <RefreshCwIcon />, quote, {
    hotkey: hotkeyOf(BlockquotePlugin, 'toggle'),
    label: 'Blockquote',
    menu: 'turn-into',
    toggled: is('at.quote'),
    when: is(BlockquotePlugin.key),
  });
  for (const { kind, label, value } of [
    { kind: 'text', label: 'Default text', value: undefined } as const,
    {
      kind: 'background',
      label: 'Default background',
      value: undefined,
    } as const,
    ...NAMED_COLORS,
  ]) {
    const isText = kind === 'text';
    const [name] = label.split(' ');
    const set = isText ? fontColorSet : fontBackgroundColorSet;
    add(kind, label, null, (_, tx) => set(tx, value), {
      icon: (
        <span
          aria-hidden="true"
          className="me-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-md border border-border/80 text-[13px] leading-none font-medium"
          style={isText ? { color: value } : { backgroundColor: value }}
        >
          {isText && 'A'}
        </span>
      ),
      keywords: [
        `${kind} color`,
        ...(isText ? [] : [`${name} bg`]),
        ...(value ? [] : [`Reset ${isText ? 'color' : 'background'}`]),
      ],
      label: value || isText ? name : label,
      menu: 'color',
      precondition: editable,
      when: is((isText ? FontColorPlugin : FontBackgroundColorPlugin).key),
    });
  }
  for (const id of ['turn-into', 'color', 'layout']) {
    registry.registerSubmenu({ group: id, id, order, surface, title: id });
  }
  return registry;
}

const REGISTRIES = {
  context: createBlockCommands('context'),
  floating: createBlockCommands('floating'),
};

/** What the commands ask about: the installed plugins by key, and the state of the selected blocks. */
function readContext(editor: Editor, keys: readonly NodeKey[]) {
  const blocks = readBlocks(editor);
  const hasList = hasPlugin(editor, ListPlugin);
  const shared = <T,>(values: readonly T[]) =>
    values.every((value) => value === values[0]) ? values[0] : undefined;
  const lockOf = () =>
    keys.every((key) => isOwnLocked(editor, key))
      ? 'own'
      : keys.every((key) => isLocked(editor, key))
        ? 'inherited'
        : 'none';
  const context: Record<string, unknown> = {
    'at.align': shared(blocks.map(({ node }) => node.textAlign ?? 'default')),
    'at.editable': areEditable(editor, keys),
    'at.format': shared(blocks.map(({ node }) => getLeafFormat(editor, node))),
    'at.has.text': true,
    'at.kbd': hasPlugin(editor, KbdPlugin) && kbdIsActive(editor),
    'at.lock': hasPlugin(editor, LockPlugin) && keys.length > 0 && lockOf(),
    'at.numbered':
      hasList &&
      blocks.length > 0 &&
      listIsActive(editor, { type: 'numbered' }),
    'at.quote': isWrappedInBlockquote(editor, blocks),
    'at.script':
      hasPlugin(editor, ScriptPlugin) &&
      ['sup', 'sub'].find((each) => scriptIsActive(editor, each)),
  };
  for (const key of editor.plugins.keys) context[key] = true;
  const levels = getConfiguredHeadingLevels(editor);
  for (const [format] of [
    ...getHeadingLeafFormats(levels, { maxCount: 3 }),
    ...(hasList ? LIST_LEAF_FORMATS : []),
  ]) {
    context[`at.has.${format}`] = true;
  }
  return context;
}

const readMenu = (
  editor: Editor,
  surface: BlockSurface,
  menu: string | undefined,
  query: string
) => {
  const keys = KEYS[surface](editor);
  const context = readContext(editor, keys);
  const rows = REGISTRIES[surface]
    .listForSurface(editor, surface, context, query, {
      submenuId: query ? undefined : menu,
    })
    .filter(({ submenuId }) => submenuId === menu);
  return {
    firstKey: keys[0] ?? null,
    hasBlocks: keys.length > 0,
    isEditable: context['at.editable'] === true,
    rows: rows as unknown as ReadonlyArray<
      ResolvedCommand & Readonly<{ def: BlockCommand }>
    >,
  };
};
const signatureOf = ({
  firstKey,
  hasBlocks,
  isEditable,
  rows,
}: ReturnType<typeof readMenu>) =>
  [
    firstKey ?? '',
    hasBlocks,
    isEditable,
    ...rows.map((row) => [row.def.id, row.enabled, row.toggled]),
  ].join(',');

/** Lists the commands of a menu and runs them. It tries most of them, so call it only in an open menu. */
export function useBlockCommands(
  surface: BlockSurface,
  { menu, query = '' }: { menu?: string; query?: string } = {}
) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const state = useEditorSelector(
    (current) => readMenu(current, surface, menu, query),
    {
      dependsOn: ['document', 'selection', 'configuration', 'marks'],
      equalityFn: (a, b) => signatureOf(a) === signatureOf(b),
    }
  );
  return {
    ...state,
    has: (...groups: readonly string[]) =>
      state.rows.some(({ group }) => groups.includes(group)),
    query,
    run: (id: string) => {
      if (id !== 'Ask AI' || !guard || guard('ai')) {
        runBlockCommand(editor, surface, id);
      }
    },
  };
}

/** Runs a command where the editor takes edits, so never in a review preview. */
export function runBlockCommand(
  editor: Editor,
  surface: BlockSurface,
  id: string
) {
  const context = readContext(editor, KEYS[surface](editor));
  const color = NAMED_COLORS.find(({ label }) => label === id);
  if (REGISTRIES[surface].execute(editor, id, context) && color) {
    recordRecentEditorColor(editor, color);
  }
}

type ItemProps = {
  'aria-keyshortcuts'?: string;
  children: React.ReactNode;
  disabled?: boolean;
};

/** What a menu renders its rows with. */
export type CommandItemParts = Readonly<{
  Item: React.ComponentType<ItemProps & { onSelect?: () => void }>;
  Shortcut: React.ComponentType<{ children: React.ReactNode }>;
}>;
export type CommandChoiceParts = CommandItemParts &
  Readonly<{
    CheckboxItem: React.ComponentType<
      ItemProps & { checked: boolean; onSelect: () => void }
    >;
    RadioGroup: React.ComponentType<{
      children: React.ReactNode;
      value: string;
      onValueChange: (value: string) => void;
    }>;
    RadioItem: React.ComponentType<ItemProps & { value: string }>;
  }>;

/** The rows of one group, as actions or as the choices of `choices`. */
export function CommandItems({
  choices,
  commands: { query, rows, run },
  group,
  parts,
  showShortcuts = true,
}: {
  commands: ReturnType<typeof useBlockCommands>;
  group: string;
  showShortcuts?: boolean;
} & (
  | { choices: 'many' | 'one'; parts: CommandChoiceParts }
  | { choices?: undefined; parts: CommandItemParts }
)) {
  const editor = useEditor();
  const formatShortcut = useFormatShortcut();
  const { Item, Shortcut } = parts;
  const shown = rows.filter((row) => row.group === group);
  const items = shown.map(({ def, enabled, toggled }) => {
    const hotkey = formatShortcut(def.hotkey?.(editor));
    const props = {
      'aria-keyshortcuts': hotkey?.ariaKeyShortcuts,
      children: (
        <>
          {!choices && def.icon}
          {query ? def.title : def.label}
          {!choices && !query && toggled && <CheckIcon className="ms-auto" />}
          {showShortcuts && hotkey && (
            <Shortcut aria-hidden="true">{hotkey.label}</Shortcut>
          )}
        </>
      ),
      disabled: !enabled,
      onSelect: () => run(def.id),
    };

    if (choices === 'one') {
      const { onSelect: _, ...radio } = props;
      return <parts.RadioItem key={def.id} value={def.id} {...radio} />;
    }
    return choices ? (
      <parts.CheckboxItem key={def.id} checked={toggled} {...props} />
    ) : (
      <Item key={def.id} {...props} />
    );
  });

  return choices === 'one' && items.length > 0 ? (
    <parts.RadioGroup
      value={shown.find(({ toggled }) => toggled)?.def.id ?? ''}
      onValueChange={run}
    >
      {items}
    </parts.RadioGroup>
  ) : (
    items
  );
}
