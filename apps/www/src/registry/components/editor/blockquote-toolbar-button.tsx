'use client';

import { QuoteIcon } from 'lucide-react';
import { focusEditor, nodesAbove } from 'platejs';
import {
  BlockquotePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
  blockquoteToggle,
} from 'platejs/react';
import type * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export function BlockquoteToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();
  if (!editor) {
    return (
      <ToolbarButton {...props} disabled>
        {props.children ?? <QuoteIcon />}
      </ToolbarButton>
    );
  }
  return <MountedBlockquoteToolbarButton {...props} />;
}

function MountedBlockquoteToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const portal = editor.plugin(BlockquotePlugin);
  const disabled = props.disabled || readOnly || !portal.installed;
  const buttonProps = { tooltip: 'Blockquote', ...props };
  const shortcutProps = useShortcutProps(
    buttonProps,
    disabled ? undefined : portal.shortcuts.toggle?.keys
  );
  const pressed = useEditorSelector(
    (current) =>
      current.plugin(BlockquotePlugin).installed &&
      nodesAbove(current, {
        match: (node) => 'type' in node && node.type === BlockquotePlugin.name,
      }) !== undefined,
    { dependsOn: ['document', 'selection'] }
  );

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      disabled={disabled}
      pressed={pressed}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (
          editor.state.readOnly ||
          !editor.plugin(BlockquotePlugin).installed
        ) {
          return;
        }

        blockquoteToggle(editor);
        focusEditor(editor);
      }}
    >
      {props.children ?? <QuoteIcon />}
    </ToolbarButton>
  );
}
