'use client';

import { TypeIcon } from 'lucide-react';
import {
  formattingCapitalize,
  FormattingPlugin,
  hasPlugin,
  isCollapsed,
  rangeOf,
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
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';

const CAPITALIZATION_ITEMS: ReadonlyArray<
  Readonly<{
    badge: string;
    label: string;
    value: 'lowercase' | 'title' | 'uppercase';
  }>
> = [
  { badge: 'aa', label: 'lowercase', value: 'lowercase' },
  { badge: 'AA', label: 'UPPERCASE', value: 'uppercase' },
  { badge: 'Aa', label: 'Title Case', value: 'title' },
];

export function CapitalizationToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton tooltip="Capitalization" {...props} disabled isDropdown>
        <TypeIcon />
      </ToolbarButton>
    );
  }

  return <MountedCapitalizationToolbarButton {...props} />;
}

function MountedCapitalizationToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const hasExpandedSelection = useEditorSelector(
    (current) => {
      const selection = selectionOf(current);
      if (!selection) return false;
      if (selection.kind === 'node') return selection.keys.length > 0;
      const range = rangeOf(selection);

      return !!range && !isCollapsed(range);
    },
    { dependsOn: ['selection'] }
  );
  const [open, setOpen] = React.useState(false);

  useYieldFloatingToolbar(open);

  if (!hasPlugin(editor, FormattingPlugin)) return null;

  const disabled = props.disabled || readOnly || !hasExpandedSelection;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger disabled={disabled}>
        <ToolbarButton
          tooltip="Capitalization"
          {...props}
          data-slot="capitalization-toolbar-button"
          disabled={disabled}
          pressed={open}
          isDropdown
        >
          <TypeIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="min-w-44"
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        {CAPITALIZATION_ITEMS.map((item) => (
          <DropdownMenuItem
            key={item.value}
            className="flex items-center justify-between gap-3"
            disabled={disabled}
            onSelect={() => {
              if (editor.readOnly) return;

              formattingCapitalize(editor, item.value);
              setOpen(false);
              focusEditor(editor);
            }}
          >
            <span>{item.label}</span>
            <span className="font-mono text-xs text-muted-foreground">
              {item.badge}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
