'use client';

import { QuoteIcon } from 'lucide-react';
import {
  BlockquotePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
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
      current.read.nodes.above({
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
          editor.read.view.isReadOnly() ||
          !editor.plugin(BlockquotePlugin).installed
        ) {
          return;
        }

        editor.plugin(BlockquotePlugin).update.toggle();
        editor.api.dom.focus();
      }}
    >
      {props.children ?? <QuoteIcon />}
    </ToolbarButton>
  );
}
