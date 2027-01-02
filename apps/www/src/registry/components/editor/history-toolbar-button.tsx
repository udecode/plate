'use client';

import { Redo2Icon, Undo2Icon } from 'lucide-react';
import {
  type Editor,
  useEditorHistory,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

// The editable's history keys, as Plate's `Hotkeys.isRedo` / `isUndo` match them.
const REDO_KEYS = { apple: 'cmd+shift+z', other: ['ctrl+y', 'ctrl+shift+z'] };
const UNDO_KEYS = 'mod+z';

export type HistoryToolbarButtonOptions = Readonly<{
  editor?: Editor;
}>;

export function RedoToolbarButton({
  editor,
  ...props
}: React.ComponentProps<typeof ToolbarButton> & HistoryToolbarButtonOptions) {
  const readOnly = useEditorReadOnly();
  const { canRedo, redo } = useEditorHistory(editor ? { editor } : {});
  const buttonProps = { tooltip: 'Redo', ...props };
  const shortcutProps = useShortcutProps(buttonProps, REDO_KEYS);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      disabled={props.disabled || readOnly || !canRedo}
      onClick={redo}
    >
      <Redo2Icon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}

export function UndoToolbarButton({
  editor,
  ...props
}: React.ComponentProps<typeof ToolbarButton> & HistoryToolbarButtonOptions) {
  const readOnly = useEditorReadOnly();
  const { canUndo, undo } = useEditorHistory(editor ? { editor } : {});
  const buttonProps = { tooltip: 'Undo', ...props };
  const shortcutProps = useShortcutProps(buttonProps, UNDO_KEYS);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      disabled={props.disabled || readOnly || !canUndo}
      onClick={undo}
    >
      <Undo2Icon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}
