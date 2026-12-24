'use client';

import { TypeIcon } from 'lucide-react';
import {
  type TextCapitalization,
  rangeIsCollapsed,
  focusEditor,
  selectionGet,
  selectionNodeMode,
} from 'platejs';
import {
  FormattingPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
  formattingCapitalize,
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
    value: TextCapitalization;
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
  const formatting = editor.plugin(FormattingPlugin);
  const hasExpandedSelection = useEditorSelector(
    (current) => {
      if (selectionNodeMode(current) !== null) return true;

      const selection = selectionGet(current);

      return !!selection && !rangeIsCollapsed(selection);
    },
    { dependsOn: ['selection'] }
  );
  const [open, setOpen] = React.useState(false);

  useYieldFloatingToolbar(open);

  if (!formatting.installed) return null;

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
        data-editor-keep-selection-visible=""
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
              if (editor.state.readOnly) return;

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
