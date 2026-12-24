'use client';

import { Link } from 'lucide-react';
import { focusEditor, isEditorFocused, nodesSome, selectionGet } from 'platejs';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

import { hasLinkForm, linkPlugin, triggerLink } from './link';

export function LinkToolbarButton({
  children,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const portal = editor.plugin(linkPlugin);
  // A bare LinkPlugin has no link form to open.
  const canTrigger = hasLinkForm(editor);
  const pressed = useEditorSelector(
    (innerEditor) =>
      canTrigger &&
      !!selectionGet(innerEditor) &&
      nodesSome(innerEditor, { type: linkPlugin }),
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
        if (readOnly || !hasLinkForm(editor)) return;
        if (!isEditorFocused(editor)) focusEditor(editor);
        triggerLink(editor, { focused: true });
      }}
      data-editor-keep-selection-visible
    >
      {children ?? <Link />}
    </ToolbarButton>
  );
}
