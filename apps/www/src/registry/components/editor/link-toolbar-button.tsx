'use client';

import { Link } from 'lucide-react';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

import { linkPlugin } from './link';

export function LinkToolbarButton({
  children,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const portal = editor.plugin(linkPlugin);
  // A bare LinkPlugin has no link form to open.
  const canTrigger = portal.installed && 'trigger' in portal.api;
  const pressed = useEditorSelector(
    (innerEditor) =>
      canTrigger &&
      !!innerEditor.read.selection() &&
      innerEditor.read.nodes.some({ type: linkPlugin }),
    { dependsOn: ['document', 'selection'] }
  );
  const buttonProps = { tooltip: 'Link', ...props };
  const shortcutProps = useShortcutProps(
    buttonProps,
    canTrigger ? portal.shortcuts.trigger?.keys : undefined
  );

  if (!canTrigger) return null;

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      disabled={props.disabled || readOnly}
      pressed={pressed}
      onClick={() => {
        if (readOnly) return;

        const current = editor.plugin(linkPlugin);

        if (!current.installed || !('trigger' in current.api)) return;
        if (!editor.read.view.isFocused()) editor.api.dom.focus();
        current.api.trigger({ focused: true });
      }}
      data-editor-keep-selection-visible
    >
      {children ?? <Link />}
    </ToolbarButton>
  );
}
