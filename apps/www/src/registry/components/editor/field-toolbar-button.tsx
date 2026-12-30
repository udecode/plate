'use client';

import { BracesIcon } from 'lucide-react';
import { hasPlugin } from 'platejs';
import { focusEditor } from 'platejs/dom';
import { FieldPlugin, fieldInsert, fieldList } from 'platejs/field';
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
  { kind: 'initials', label: 'Initials' },
] as const;

export function FieldToolbarButton({
  label,
}: { label?: React.ReactNode } = {}) {
  const editor = useEditor();

  if (!hasPlugin(editor, FieldPlugin)) return null;

  return <FieldToolbarButtonInner label={label} />;
}

function FieldToolbarButtonInner({ label }: { label?: React.ReactNode }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const filling = usePluginStore(
    FieldPlugin,
    (state) => state.fillRole != null
  );
  const [open, setOpen] = React.useState(false);
  const disabled = readOnly || filling;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          disabled={disabled}
          pressed={open}
          tooltip="Insert field"
          isDropdown
        >
          <BracesIcon />
          {label && <span className="text-xs font-medium">{label}</span>}
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="min-w-0"
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        {KINDS.map(({ kind, label: kindLabel }) => (
          <DropdownMenuItem
            key={kind}
            className="min-w-[180px]"
            onSelect={() => {
              if (editor.readOnly) return;
              const role = fieldList(editor)[0]?.node.role ?? 'signer';

              editor.update((tx) => {
                fieldInsert(
                  tx,
                  { kind, label: kindLabel, role },
                  { select: true }
                );
              });
            }}
          >
            {kindLabel}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
