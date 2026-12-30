'use client';

import {
  type BoldPlugin,
  caretInto,
  hasPlugin,
  isBasicMarkActive,
  kbdIsActive,
  type KbdPlugin,
  kbdToggle,
  pluginShortcuts,
  scriptIsActive,
  type ScriptPlugin,
  scriptToggle,
  selectionOf,
  toggleBasicMark,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

type ScriptValue = 'sub' | 'sup';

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
  const rawShortcutKeys = disabled
    ? undefined
    : pluginShortcuts(editor, plugin).find(
        (shortcut) => shortcut.name === shortcutName
      )?.keys;
  const displayShortcutKeys = React.useMemo(() => {
    if (!rawShortcutKeys) return undefined;
    const set = new Set(rawShortcutKeys);
    return rawShortcutKeys.filter((combo) => {
      if (combo.endsWith('+period') && set.has(`${combo.slice(0, -6)}.`)) {
        return false;
      }
      if (combo.endsWith('+comma') && set.has(`${combo.slice(0, -5)},`)) {
        return false;
      }
      if (combo.endsWith('+shift+<') && set.has(`${combo.slice(0, -1)},`)) {
        return false;
      }
      return true;
    });
  }, [rawShortcutKeys]);
  const shortcutProps = useShortcutProps(props, displayShortcutKeys);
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
        if (editor.readOnly || !hasPlugin(editor, plugin)) {
          return;
        }
        if (!selectionOf(editor)) {
          editor.update(
            (tx) => {
              caretInto(tx, 0, undefined, 1);
            },
            { save: false }
          );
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
