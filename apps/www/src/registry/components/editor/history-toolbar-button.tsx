'use client';

import { Redo2Icon, Undo2Icon } from 'lucide-react';
import { useEditorHistory } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

// The editable's history keys, as Plite's `Hotkeys.isRedo` / `isUndo` match them.
const REDO_KEYS = { apple: 'cmd+shift+z', other: ['ctrl+y', 'ctrl+shift+z'] };
const UNDO_KEYS = 'mod+z';

export function RedoToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const { canRedo, pending, redo } = useEditorHistory();
  const buttonProps = { tooltip: 'Redo', ...props };
  const shortcutProps = useShortcutProps(buttonProps, REDO_KEYS);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      aria-busy={pending !== null}
      disabled={!canRedo}
      onClick={redo}
    >
      <Redo2Icon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}

export function UndoToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const { canUndo, pending, undo } = useEditorHistory();
  const buttonProps = { tooltip: 'Undo', ...props };
  const shortcutProps = useShortcutProps(buttonProps, UNDO_KEYS);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      aria-busy={pending !== null}
      disabled={!canUndo}
      onClick={undo}
    >
      <Undo2Icon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}
