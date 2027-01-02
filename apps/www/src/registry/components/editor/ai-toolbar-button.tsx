'use client';

import { cn } from 'cn';
import {
  blockOf,
  blocksIn,
  ends,
  firstBlock,
  hasPlugin,
  lastBlock,
  type NodeKey,
  pluginShortcuts,
  point,
  rangeOf,
  select,
  selectionOf,
} from 'platejs';
import {
  aiOpen,
  AIPlugin,
  type InlineAIAsk,
  type InlineAIChat,
  type InlineAIChatStatus,
  type InlineAIIntent,
} from 'platejs/ai/react';
import { focusEditor } from 'platejs/dom';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export type { InlineAIAsk, InlineAIChat, InlineAIChatStatus, InlineAIIntent };

export function resolveInlineAIAnchorKey(editor: Editor): NodeKey | undefined {
  const selection = selectionOf(editor);
  if (selection?.kind === 'node') return selection.keys.at(-1);
  if (selection?.kind === 'grid') return selection.focus;
  const range = rangeOf(selection);
  if (!range) return firstBlock(editor)?.key;
  const { root, to } = ends(range);
  return (
    blockOf(editor, point(to, root))?.key ??
    blocksIn(editor, range).at(-1)?.key ??
    lastBlock(editor, root)?.key ??
    firstBlock(editor, root)?.key
  );
}

/** Provided by `AIKit` around each editor root. */
export const InlineAIChatContext = React.createContext<InlineAIChat | null>(
  null
);

/** The Ask AI face. It follows the inline AI session of the editor around it. */
export function AIToolbarIcon() {
  const chat = React.use(InlineAIChatContext);
  const session = usePluginStore(AIPlugin, (ai) =>
    ai.status === 'streaming'
      ? ai.nodes.length > 0
        ? 'writing'
        : 'thinking'
      : ai.refusal
        ? 'blocked'
        : ai.nodes.length > 0 || ai.changeId !== null
          ? 'confirm'
          : ai.isOpen
            ? 'listening'
            : 'idle'
  );

  return (
    <PlateAiIcon
      blink
      state={
        session === 'thinking' || session === 'writing'
          ? session
          : chat?.status === 'submitted'
            ? 'thinking'
            : chat?.status === 'streaming'
              ? 'writing'
              : chat?.error
                ? 'blocked'
                : session
      }
    />
  );
}

/** Opens inline Ask AI; renders PlateAiIcon and "Ask AI" when given no children. */
export function AIToolbarButton({
  children,
  className,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const guard = useEditorActionGuard();
  const shortcutProps = useShortcutProps(
    props,
    hasPlugin(editor, AIPlugin)
      ? pluginShortcuts(editor, AIPlugin).find(
          (shortcut) => shortcut.name === 'show'
        )?.keys
      : undefined
  );

  if (!hasPlugin(editor, AIPlugin)) return null;

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      className={cn(
        'transition-[color,background-color,border-color,box-shadow,opacity,scale] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none [&_svg]:text-editor-primary',
        children === undefined && 'gap-1.5 px-2',
        className
      )}
      data-slot="ai-toolbar-button"
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly || (guard && !guard('ai'))) return;

        if (!selectionOf(editor)) {
          const target = firstBlock(editor);
          if (target) {
            editor.update((tx) => select(tx, point(target.end, target.root)));
          }
        }
        focusEditor(editor);
        aiOpen(editor, resolveInlineAIAnchorKey(editor));
      }}
    >
      {children ?? (
        <>
          <AIToolbarIcon />
          Ask AI
        </>
      )}
    </ToolbarButton>
  );
}
