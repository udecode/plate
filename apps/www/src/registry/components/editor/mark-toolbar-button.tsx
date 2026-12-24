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
} from 'platejs';
import {
  type BoldPlugin,
  type CodePlugin,
  type HighlightPlugin,
  type ItalicPlugin,
  type KbdPlugin,
  type ScriptPlugin,
  type StrikethroughPlugin,
  type UnderlinePlugin,
  useEditor,
  useEditorReadOnly,
  useOptionalEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

type BooleanMarkPlugin =
  | typeof BoldPlugin
  | typeof CodePlugin
  | typeof HighlightPlugin
  | typeof ItalicPlugin
  | typeof KbdPlugin
  | typeof StrikethroughPlugin
  | typeof UnderlinePlugin;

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
    const { plugin, value, ...buttonProps } = props;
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
  const portal = editor.plugin(plugin);
  const disabled = props.disabled || readOnly || !portal.installed;
  const shortcutName = value === undefined ? 'toggle' : SCRIPT_SHORTCUTS[value];
  const shortcutProps = useShortcutProps(
    props,
    disabled ? undefined : portal.shortcuts[shortcutName]?.keys
  );
  const pressed = useEditorSelector(
    (innerEditor) => {
      if (!innerEditor.plugin(plugin).installed) return false;
      if (value !== undefined) return scriptIsActive(innerEditor, value);
      if (plugin.name === 'kbd') return kbdIsActive(innerEditor);
      return isBasicMarkActive(innerEditor, plugin.name);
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
        if (editor.state.readOnly || !editor.plugin(plugin).installed) {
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
        } else if (plugin.name === 'kbd') {
          kbdToggle(editor);
        } else {
          toggleBasicMark(editor, plugin.name);
        }

        focusEditor(editor);
      }}
    />
  );
}
