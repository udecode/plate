'use client';

import { BracesIcon } from 'lucide-react';
import { BaseFieldPlugin } from 'platejs/field';
import { useEditor, useEditorReadOnly, usePluginStore } from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

const KINDS = [
  { kind: 'text', label: 'Text' },
  { kind: 'number', label: 'Number' },
  { kind: 'date', label: 'Date' },
  { kind: 'checkbox', label: 'Checkbox' },
  { kind: 'choice', label: 'Choice' },
  { kind: 'multiple', label: 'Multiple choice' },
  { kind: 'signature', label: 'Signature' },
] as const;

export function FieldToolbarButton() {
  const editor = useEditor();

  if (!editor.plugin(BaseFieldPlugin).installed) return null;

  return <FieldToolbarButtonInner />;
}

function FieldToolbarButtonInner() {
  const readOnly = useEditorReadOnly();
  const filling = usePluginStore(
    BaseFieldPlugin,
    (state) => state.fillRole != null
  );

  if (readOnly || filling) {
    return (
      <ToolbarButton disabled tooltip="Insert field" isDropdown>
        <BracesIcon />
      </ToolbarButton>
    );
  }

  return <FieldToolbarButtonMenu />;
}

function FieldToolbarButtonMenu() {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton pressed={open} tooltip="Insert field" isDropdown>
          <BracesIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="min-w-0"
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        {KINDS.map(({ kind, label }) => (
          <DropdownMenuItem
            key={kind}
            className="min-w-[180px]"
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              const fields = editor.plugin(BaseFieldPlugin);
              const role = fields.read.fields()[0]?.node.role ?? 'signer';

              editor.update((tx) => {
                tx.plugin(BaseFieldPlugin).insert(
                  { kind, label, role },
                  { select: true }
                );
              });
            }}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
