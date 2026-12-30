'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  KeyboardIcon,
  MoreHorizontalIcon,
  SubscriptIcon,
  SuperscriptIcon,
} from 'lucide-react';
import {
  ends,
  hasPlugin,
  kbdIsActive,
  KbdPlugin,
  kbdToggle,
  pluginShortcuts,
  point,
  rangeOf,
  scriptIsActive,
  ScriptPlugin,
  scriptToggle,
  select,
  selectionOf,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import {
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
import { useIsInFixedToolbarOverflow } from '@/registry/components/editor/toolbar-overlay';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

/** `card` opens the menu without animation. */
export function MoreToolbarButton(props: {
  className?: string;
  variant?: 'card' | 'default';
}) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton
        className={props.className}
        tooltip="More formatting"
        disabled
      >
        <MoreHorizontalIcon />
      </ToolbarButton>
    );
  }

  return <MountedMoreToolbarButton {...props} />;
}

function MountedMoreToolbarButton({
  className,
  variant = 'default',
}: React.ComponentProps<typeof MoreToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const inOverflow = useIsInFixedToolbarOverflow();
  const [open, setOpen] = React.useState(false);
  const formatShortcut = useFormatShortcut();
  const kbdEnabled = hasPlugin(editor, KbdPlugin) && !readOnly;
  const scriptEnabled = hasPlugin(editor, ScriptPlugin) && !readOnly;
  const superscript = formatShortcut(
    scriptEnabled
      ? pluginShortcuts(editor, ScriptPlugin).find(
          (shortcut) => shortcut.name === 'superscript'
        )?.keys
      : undefined
  );
  const subscript = formatShortcut(
    scriptEnabled
      ? pluginShortcuts(editor, ScriptPlugin).find(
          (shortcut) => shortcut.name === 'subscript'
        )?.keys
      : undefined
  );
  const kbdActive = useEditorSelector(
    (innerEditor) =>
      hasPlugin(innerEditor, KbdPlugin) && kbdIsActive(innerEditor),
    { dependsOn: ['document', 'selection', 'marks'] }
  );
  const scriptActive = useEditorSelector(
    (innerEditor) => {
      if (!hasPlugin(innerEditor, ScriptPlugin)) return null;

      return scriptIsActive(innerEditor, 'sup')
        ? 'sup'
        : scriptIsActive(innerEditor, 'sub')
          ? 'sub'
          : null;
    },
    { dependsOn: ['document', 'selection', 'marks'] }
  );

  if (inOverflow) {
    return (
      <>
        <ToolbarButton
          className={className}
          disabled={!kbdEnabled}
          pressed={kbdActive}
          tooltip="Keyboard input"
          onClick={() => {
            if (editor.readOnly) return;

            editor.update((tx) => {
              kbdToggle(tx);
              const range = rangeOf(selectionOf(tx));
              if (range) {
                const { root, to } = ends(range);
                select(tx, point(to, root));
              }
            });
            focusEditor(editor);
          }}
        >
          <KeyboardIcon />
        </ToolbarButton>

        <ToolbarButton
          aria-keyshortcuts={superscript?.ariaKeyShortcuts}
          className={className}
          disabled={!scriptEnabled}
          pressed={scriptActive === 'sup'}
          tooltip={
            superscript ? `Superscript (${superscript.label})` : 'Superscript'
          }
          onClick={() => {
            if (editor.readOnly) return;

            scriptToggle(editor, 'sup');
            focusEditor(editor);
          }}
        >
          <SuperscriptIcon />
        </ToolbarButton>

        <ToolbarButton
          aria-keyshortcuts={subscript?.ariaKeyShortcuts}
          className={className}
          disabled={!scriptEnabled}
          pressed={scriptActive === 'sub'}
          tooltip={subscript ? `Subscript (${subscript.label})` : 'Subscript'}
          onClick={() => {
            if (editor.readOnly) return;

            scriptToggle(editor, 'sub');
            focusEditor(editor);
          }}
        >
          <SubscriptIcon />
        </ToolbarButton>
      </>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={className}
          disabled={!kbdEnabled && !scriptEnabled}
          pressed={open}
          tooltip="More formatting"
        >
          <MoreHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className={cn(
          variant === 'card' && 'animate-none! transition-none!',
          'ignore-click-outside/toolbar flex min-w-[180px] flex-col overflow-y-auto'
        )}
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <DropdownMenuGroup>
          <DropdownMenuItem
            disabled={!kbdEnabled}
            onSelect={() => {
              if (editor.readOnly) return;

              editor.update((tx) => {
                kbdToggle(tx);
                const range = rangeOf(selectionOf(tx));
                if (range) {
                  const { root, to } = ends(range);
                  select(tx, point(to, root));
                }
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
              if (editor.readOnly) return;

              scriptToggle(editor, 'sup');
            }}
          >
            <SuperscriptIcon />
            Superscript
            {(superscript || scriptActive === 'sup') && (
              <span className="ms-auto flex items-center gap-2">
                {scriptActive === 'sup' && <CheckIcon />}
                {superscript && (
                  <DropdownMenuShortcut aria-hidden="true" className="ms-0">
                    {superscript.label}
                  </DropdownMenuShortcut>
                )}
              </span>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            aria-keyshortcuts={subscript?.ariaKeyShortcuts}
            disabled={!scriptEnabled}
            onSelect={() => {
              if (editor.readOnly) return;

              scriptToggle(editor, 'sub');
            }}
          >
            <SubscriptIcon />
            Subscript
            {(subscript || scriptActive === 'sub') && (
              <span className="ms-auto flex items-center gap-2">
                {scriptActive === 'sub' && <CheckIcon />}
                {subscript && (
                  <DropdownMenuShortcut aria-hidden="true" className="ms-0">
                    {subscript.label}
                  </DropdownMenuShortcut>
                )}
              </span>
            )}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
