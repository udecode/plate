'use client';

import type { ScriptValue } from 'platejs';
import {
  focusEditor,
  isBasicMarkActive,
  kbdIsActive,
  kbdToggle,
  pointsStart,
  scriptIsActive,
  scriptToggle,
  selectionGet,
  selectionSet,
  toggleBasicMark,
  hasPlugin,
  pluginShortcuts,
} from 'platejs';
import {
  type BoldPlugin,
  type KbdPlugin,
  type ScriptPlugin,
  useEditor,
  useEditorReadOnly,
  useOptionalEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

type BooleanMarkPlugin = typeof BoldPlugin | typeof KbdPlugin;

const SCRIPT_SHORTCUTS = {
  sub: 'subscript',
  sup: 'superscript',
} as const;

export function MarkToolbarButton(
  props: Omit<React.ComponentProps<typeof ToolbarButton>, 'value'> &
    (
      | {
          plugin: BooleanMarkPlugin;
          value?: never;
        }
      | {
          plugin: typeof ScriptPlugin;
          value: ScriptValue;
        }
    )
) {
  const editor = useOptionalEditor();
  if (!editor) {
    const buttonProps = { ...props };
    delete (buttonProps as { plugin?: unknown }).plugin;
    delete (buttonProps as { value?: unknown }).value;
    return <ToolbarButton {...buttonProps} disabled />;
  }
  return <MountedMarkToolbarButton {...props} />;
}

function MountedMarkToolbarButton({
  plugin,
  value,
  ...props
}: React.ComponentProps<typeof MarkToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const disabled = props.disabled || readOnly || !hasPlugin(editor, plugin);
  const shortcutName = value === undefined ? 'toggle' : SCRIPT_SHORTCUTS[value];
  const shortcutProps = useShortcutProps(
    props,
    disabled ? undefined : pluginShortcuts(editor, plugin)[shortcutName]?.keys
  );
  const pressed = useEditorSelector(
    (innerEditor) => {
      if (!hasPlugin(innerEditor, plugin)) return false;
      if (value !== undefined) return scriptIsActive(innerEditor, value);
      if (plugin.key === 'kbd') return kbdIsActive(innerEditor);
      return isBasicMarkActive(innerEditor, plugin.key);
    },
    { dependsOn: ['document', 'selection', 'marks'] }
  );

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      disabled={disabled}
      pressed={pressed}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (editor.state.readOnly || !hasPlugin(editor, plugin)) {
          return;
        }
        if (!selectionGet(editor)) {
          const start = pointsStart(editor, []);

          if (start) {
            editor.update({ history: 'skip' }, (tx) => {
              selectionSet(tx, start);
            });
          }
        }
        if (value !== undefined) {
          scriptToggle(editor, value);
        } else if (plugin.key === 'kbd') {
          kbdToggle(editor);
        } else {
          toggleBasicMark(editor, plugin.key);
        }

        focusEditor(editor);
      }}
    />
  );
}
