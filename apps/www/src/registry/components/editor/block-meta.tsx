'use client';

import {
  blocksIn,
  elementOf,
  type ElementNode,
  getPluginViewStore,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  selectionOf,
} from 'platejs';
import { DndPlugin, dndMenuBlocks } from 'platejs/dnd';
import {
  copyBlockLink as copyNativeBlockLink,
  DndPlugin as BaseReactDndPlugin,
} from 'platejs/dnd/react';
import { type Editor, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { Avatar, AvatarImage } from '@/components/ui/avatar';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const BLOCK_TYPE_LABELS: Record<string, string> = {
  aiBlock: 'AI block',
  codeBlock: 'Code block',
  columnGroup: 'Columns',
  details: 'Toggle',
  horizontalRule: 'Divider',
  mediaEmbed: 'Embed',
  paragraph: 'Text',
  syncedBlock: 'Synced block',
  toc: 'Table of contents',
};

const LIST_TYPE_LABELS: Record<string, string> = {
  bulleted: 'Bulleted list',
  numbered: 'Numbered list',
  task: 'To-do list',
};

/** A block's type as the block menu names it, such as `Heading 2`. */
export const formatBlockTypeLabel = (element: ElementNode) => {
  const { level, listType, type } = element;

  if (typeof listType === 'string' && LIST_TYPE_LABELS[listType]) {
    return LIST_TYPE_LABELS[listType];
  }
  if (type === 'heading' && typeof level === 'number') {
    return `Heading ${level}`;
  }

  const words = type
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();

  return (
    BLOCK_TYPE_LABELS[type] ?? words.charAt(0).toUpperCase() + words.slice(1)
  );
};

/**
 * Optional page facts for the block menus. The app knows who edited the page
 * and how its blocks are linked; the editor does not.
 */
export type BlockMenuMetadata = {
  editedAt?: Date | number | string | null;
  editedBy?: { avatarUrl?: string | null; name: string } | null;
  /** The URL that opens the page at a block. Returns null when it has none. */
  getBlockUrl?: (blockId: string) => string | null;
};

const BlockMenuMetadataContext = React.createContext<BlockMenuMetadata | null>(
  null
);

/** Provides page facts to the block menus of the editor around it. */
export function BlockMenuMetadataProvider({
  children,
  value,
}: {
  children: React.ReactNode;
  value: BlockMenuMetadata;
}) {
  const editor = useEditor();
  const { getBlockUrl } = value;

  // The copy link shortcut runs outside React, so it reads the per-view store.
  React.useEffect(() => {
    if (!hasPlugin(editor, BaseReactDndPlugin)) return undefined;
    const next = getBlockUrl
      ? (element: ElementNode) =>
          typeof element.id === 'string' ? getBlockUrl(element.id) : null
      : null;

    getPluginViewStore(editor, BaseReactDndPlugin).set({ getBlockUrl: next });

    return () => {
      if (
        getPluginViewStore(editor, BaseReactDndPlugin).get('getBlockUrl') ===
        next
      ) {
        getPluginViewStore(editor, BaseReactDndPlugin).set({
          getBlockUrl: null,
        });
      }
    };
  }, [editor, getBlockUrl]);

  return (
    <BlockMenuMetadataContext value={value}>
      {children}
    </BlockMenuMetadataContext>
  );
}

export function useBlockMenuMetadata() {
  return React.useContext(BlockMenuMetadataContext);
}

/** Copies a URL that opens the page at `element`, and toasts the result. */
export const copyBlockLink = async (editor: Editor, element: ElementNode) => {
  const result = await copyNativeBlockLink(editor, element);
  if (result.copied) toast.success('Block link copied');
  else toast.error('Could not copy block link');
  return result;
};

export const readMenuBlocks = (
  editor: Editor
): ReadonlyArray<readonly [ElementNode, NodeKey]> => {
  if (hasPlugin(editor, DndPlugin)) return dndMenuBlocks(editor);
  const sel = selectionOf(editor);
  if (!sel) return [];
  if (sel.kind === 'node') {
    const out: Array<readonly [ElementNode, NodeKey]> = [];
    for (const key of sel.keys) {
      const blk = elementOf(editor, key);
      if (blk) out.push([blk.node, blk.key]);
    }
    return out;
  }

  return blocksIn(editor).map((blk) => [blk.node, blk.key] as const);
};

const countLabel = (count: number, noun: string) =>
  `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const formatEditedAt = (value: Date | number | string) => {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return null;

  const days = Math.round(
    (startOfDay(new Date()) - startOfDay(date)) / 86_400_000
  );
  const time = date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;

  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

const countBlocksText = (
  entries: ReadonlyArray<readonly [ElementNode, NodeKey]>
): Readonly<{ characters: number; words: number }> => {
  let characters = 0;
  let words = 0;

  for (const [node] of entries) {
    const text = nodeText(node);

    characters += text.length;
    words += text.match(/\S+/g)?.length ?? 0;
  }

  return { characters, words };
};

/**
 * Who last edited the page, when, and the selected blocks' word and character
 * counts, below the menu items.
 */
export function BlockMenuFooter({ hidden = false }: { hidden?: boolean }) {
  const metadata = useBlockMenuMetadata();
  const counts = useEditorSelector(
    (editor) => {
      if (hidden) return '';

      const { characters, words } = countBlocksText(readMenuBlocks(editor));

      return `${countLabel(words, 'word')}, ${countLabel(characters, 'character')}`;
    },
    { dependsOn: ['document', 'selection'] }
  );

  if (hidden) return null;

  const editedBy = metadata?.editedBy;
  const editedAt = metadata?.editedAt
    ? formatEditedAt(metadata.editedAt)
    : null;

  return (
    <div
      className="-mx-1 mt-1 flex shrink-0 flex-col gap-0.5 border-t border-border/60 px-3 pt-1.5 pb-1 text-xs text-muted-foreground tabular-nums select-none"
      data-slot="block-menu-footer"
    >
      {editedBy ? (
        <>
          <p className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">Last edited by </span>
            {editedBy.avatarUrl && (
              <Avatar className="size-4 shrink-0">
                <AvatarImage alt="" src={editedBy.avatarUrl} />
              </Avatar>
            )}
            <span className="truncate font-medium text-foreground/80">
              {editedBy.name}
            </span>
          </p>
          {editedAt && <p>{editedAt}</p>}
        </>
      ) : (
        editedAt && <p>Last edited {editedAt}</p>
      )}
      <p>{counts}</p>
    </div>
  );
}
