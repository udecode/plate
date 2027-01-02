'use client';

import { Link } from 'lucide-react';
import {
  findAbove,
  pluginElementType,
  pluginShortcuts,
  rangeOf,
  selectionOf,
} from 'platejs';
import { focusEditor, isEditorFocused } from 'platejs/dom';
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
  // A bare LinkPlugin has no link form to open.
  const canTrigger = hasLinkForm(editor);
  const pressed = useEditorSelector(
    (innerEditor) => {
      if (!canTrigger) return false;
      const range = rangeOf(selectionOf(innerEditor));
      if (!range) return false;
      const linkType = pluginElementType(innerEditor, linkPlugin);
      return Boolean(
        findAbove(innerEditor, (node) => node.type === linkType, range.anchor)
      );
    },
    { dependsOn: ['document', 'selection'] }
  );
  const buttonProps = { tooltip: 'Link', ...props };
  const shortcutProps = useShortcutProps(
    buttonProps,
    canTrigger
      ? pluginShortcuts(editor, linkPlugin).find(
          (shortcut) => shortcut.name === 'trigger'
        )?.keys
      : undefined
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
