'use client';

import {
  KeyboardIcon,
  MoreHorizontalIcon,
  SubscriptIcon,
  SuperscriptIcon,
} from 'lucide-react';
import { KbdPlugin, ScriptPlugin, useEditor } from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

export function MoreToolbarButton() {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);
  const formatShortcut = useFormatShortcut();
  const script = editor.plugin(ScriptPlugin);
  const superscript = formatShortcut(
    script.installed ? script.shortcuts.superscript?.keys : undefined
  );
  const subscript = formatShortcut(
    script.installed ? script.shortcuts.subscript?.keys : undefined
  );

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton pressed={open} tooltip="More formatting">
          <MoreHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="ignore-click-outside/toolbar flex min-w-[180px] flex-col overflow-y-auto"
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => {
              editor.update((tx) => {
                tx.plugin(KbdPlugin).toggle();
                tx.selection.collapse({ edge: 'end' });
              });
            }}
          >
            <KeyboardIcon />
            Keyboard input
          </DropdownMenuItem>

          <DropdownMenuItem
            aria-keyshortcuts={superscript?.ariaKeyShortcuts}
            onSelect={() => {
              editor.plugin(ScriptPlugin).update.toggle('sup');
            }}
          >
            <SuperscriptIcon />
            Superscript
            {superscript && (
              <DropdownMenuShortcut aria-hidden="true">
                {superscript.label}
              </DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            aria-keyshortcuts={subscript?.ariaKeyShortcuts}
            onSelect={() => {
              editor.plugin(ScriptPlugin).update.toggle('sub');
            }}
          >
            <SubscriptIcon />
            Subscript
            {subscript && (
              <DropdownMenuShortcut aria-hidden="true">
                {subscript.label}
              </DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
