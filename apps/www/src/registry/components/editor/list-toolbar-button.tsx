'use client';

import { cn } from 'cn';
import { List, ListOrdered, ListTodoIcon } from 'lucide-react';
import {
  ListPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  BULLETED_PRESETS,
  ChecklistPresetGrid,
  ListAffixForm,
  ListPresetGrid,
  ListStartAtForm,
  NUMBERED_PRESETS,
  readActiveChecklistPresetId,
  readActivePresetId,
  readSharedListStyle,
} from '@/registry/components/editor/list-presets';
import {
  ToolbarSplitButton,
  ToolbarSplitButtonPrimary,
  ToolbarSplitButtonSecondary,
} from '@/registry/components/editor/toolbar';

export function BulletedListToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const { installed } = editor.plugin(ListPlugin);

  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'bulleted' });
    },
    { dependsOn: ['document', 'selection'] }
  );
  const activeStyle = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readSharedListStyle(current, 'bulleted')
        : '',
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActivePresetId(current, 'bulleted', BULLETED_PRESETS)
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  return (
    <ToolbarSplitButton className="mx-px" pressed={open || pressed}>
      <ToolbarSplitButtonPrimary
        aria-label="Bulleted list"
        disabled={readOnly}
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.toggle({
            type: 'bulleted',
          });
          editor.api.dom.focus();
        }}
        data-state={pressed ? 'on' : 'off'}
      >
        <List className="size-4 [&:dir(rtl)]:-scale-x-100" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger disabled={readOnly}>
          <ToolbarSplitButtonSecondary
            aria-label="Bulleted list styles"
            disabled={readOnly}
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          className="w-60"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
          align="start"
          alignOffset={-32}
        >
          <ListPresetGrid
            activePresetId={activePresetId}
            disabled={readOnly}
            label="Bullet presets"
            presets={BULLETED_PRESETS}
            onSelect={(preset) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                levels: preset.levels,
                style: null,
                type: 'bulleted',
              });
              setOpen(false);
              editor.api.dom.focus();
            }}
          />
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={activeStyle}
            onValueChange={(value) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                style: value,
                type: 'bulleted',
              });
            }}
          >
            <DropdownMenuRadioItem disabled={readOnly} value="disc">
              <div className="flex items-center gap-2">
                <div className="size-2 rounded-full border border-current bg-current" />
                Default
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="circle">
              <div className="flex items-center gap-2">
                <div className="size-2 rounded-full border border-current" />
                Circle
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="square">
              <div className="flex items-center gap-2">
                <div className="size-2 border border-current bg-current" />
                Square
              </div>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}

export function NumberedListToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const [openCount, setOpenCount] = React.useState(0);
  const { installed } = editor.plugin(ListPlugin);

  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'numbered' });
    },
    { dependsOn: ['document', 'selection'] }
  );
  const activeStyle = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readSharedListStyle(current, 'numbered')
        : '',
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActivePresetId(current, 'numbered', NUMBERED_PRESETS)
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );
  const numberingDisabled = !pressed || readOnly;
  const canRestart = useEditorSelector(
    (current) =>
      open &&
      !readOnly &&
      pressed &&
      current.can((tx) => {
        tx.plugin(ListPlugin).restart();
      }),
    { dependsOn: ['document', 'selection'] }
  );
  const canContinue = useEditorSelector(
    (current) =>
      open &&
      !readOnly &&
      pressed &&
      current.can((tx) => {
        tx.plugin(ListPlugin).continue();
      }),
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  const closeAndFocus = () => {
    setOpen(false);
    editor.api.dom.focus();
  };

  return (
    <ToolbarSplitButton className="mx-px" pressed={open || pressed}>
      <ToolbarSplitButtonPrimary
        aria-label="Numbered list"
        disabled={readOnly}
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.toggle({
            type: 'numbered',
          });
          editor.api.dom.focus();
        }}
        data-state={pressed ? 'on' : 'off'}
      >
        <ListOrdered className="size-4" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setOpenCount((count) => count + 1);
        }}
        modal={false}
      >
        <DropdownMenuTrigger disabled={readOnly}>
          <ToolbarSplitButtonSecondary
            aria-label="Numbered list styles"
            disabled={readOnly}
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          className="w-76"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
          align="start"
          alignOffset={-32}
        >
          <ListPresetGrid
            activePresetId={activePresetId}
            disabled={readOnly}
            label="Numbering presets"
            presets={NUMBERED_PRESETS}
            onSelect={(preset) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                levels: preset.levels,
                style: null,
                type: 'numbered',
              });
              closeAndFocus();
            }}
          />
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={activeStyle}
            onValueChange={(value) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                style: value,
                type: 'numbered',
              });
            }}
          >
            <DropdownMenuRadioItem disabled={readOnly} value="decimal">
              Decimal (1, 2, 3)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem
              disabled={readOnly}
              value="decimal-leading-zero"
            >
              Decimal Leading Zero (01, 02, 03)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="lower-alpha">
              Lower Alpha (a, b, c)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="upper-alpha">
              Upper Alpha (A, B, C)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="lower-roman">
              Lower Roman (i, ii, iii)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="upper-roman">
              Upper Roman (I, II, III)
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={!canRestart}
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.restart();
              }}
            >
              Restart numbering
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canContinue}
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.continue();
              }}
            >
              Continue previous numbering
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <ListStartAtForm
            key={`start-${openCount}`}
            disabled={numberingDisabled}
            editor={editor}
            onApplied={closeAndFocus}
          />
          <DropdownMenuSeparator />
          <ListAffixForm
            key={`affix-${openCount}`}
            disabled={numberingDisabled}
            editor={editor}
            onSaved={closeAndFocus}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}

export function TodoListToolbarButton({
  className,
  disabled,
}: {
  className?: string;
  disabled?: boolean;
} = {}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const { installed } = editor.plugin(ListPlugin);
  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'task' });
    },
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActiveChecklistPresetId(current)
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  const isDisabled = disabled || readOnly;

  return (
    <ToolbarSplitButton
      className={cn('mx-px', className)}
      pressed={open || pressed}
    >
      <ToolbarSplitButtonPrimary
        aria-label="Todo"
        data-state={pressed ? 'on' : 'off'}
        disabled={isDisabled}
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.toggle({ type: 'task' });
          editor.api.dom.focus();
        }}
      >
        <ListTodoIcon className="size-4" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger disabled={isDisabled}>
          <ToolbarSplitButtonSecondary
            aria-label="Checklist styles"
            disabled={isDisabled}
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="start"
          alignOffset={-32}
          className="w-64"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          <ChecklistPresetGrid
            activePresetId={activePresetId}
            disabled={isDisabled}
            onSelect={(preset) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                style: preset.style,
                type: 'task',
              });
              setOpen(false);
              editor.api.dom.focus();
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}
