'use client';

import {
  CheckIcon,
  KeyboardIcon,
  MoreHorizontalIcon,
  SubscriptIcon,
  SuperscriptIcon,
} from 'lucide-react';
import {
  KbdPlugin,
  ScriptPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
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
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton tooltip="More formatting" disabled>
        <MoreHorizontalIcon />
      </ToolbarButton>
    );
  }

  return <MountedMoreToolbarButton />;
}

function MountedMoreToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const formatShortcut = useFormatShortcut();
  const kbdEnabled = editor.plugin(KbdPlugin).installed && !readOnly;
  const script = editor.plugin(ScriptPlugin);
  const scriptEnabled = script.installed && !readOnly;
  const superscript = formatShortcut(
    scriptEnabled ? script.shortcuts.superscript?.keys : undefined
  );
  const subscript = formatShortcut(
    scriptEnabled ? script.shortcuts.subscript?.keys : undefined
  );
  const kbdActive = useEditorSelector(
    (innerEditor) => {
      const kbd = innerEditor.plugin(KbdPlugin);

      return kbd.installed && kbd.read.isActive();
    },
    { dependsOn: ['document', 'selection', 'marks'] }
  );
  const scriptActive = useEditorSelector(
    (innerEditor) => {
      const innerScript = innerEditor.plugin(ScriptPlugin);

      if (!innerScript.installed) return null;

      return innerScript.read.isActive('sup')
        ? 'sup'
        : innerScript.read.isActive('sub')
          ? 'sub'
          : null;
    },
    { dependsOn: ['document', 'selection', 'marks'] }
  );

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          disabled={!kbdEnabled && !scriptEnabled}
          pressed={open}
          tooltip="More formatting"
        >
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
            disabled={!kbdEnabled}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              editor.update((tx) => {
                tx.plugin(KbdPlugin).toggle();
                tx.selection.collapse({ edge: 'end' });
              });
            }}
          >
            <KeyboardIcon />
            Keyboard input
            {kbdActive && <CheckIcon className="ms-auto" />}
          </DropdownMenuItem>

          <DropdownMenuItem
            aria-keyshortcuts={superscript?.ariaKeyShortcuts}
            disabled={!scriptEnabled}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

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
            {scriptActive === 'sup' && (
              <CheckIcon className={superscript ? undefined : 'ms-auto'} />
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            aria-keyshortcuts={subscript?.ariaKeyShortcuts}
            disabled={!scriptEnabled}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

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
            {scriptActive === 'sub' && (
              <CheckIcon className={subscript ? undefined : 'ms-auto'} />
            )}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
