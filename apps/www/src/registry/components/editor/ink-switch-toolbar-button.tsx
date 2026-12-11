'use client';

import {
  EyeIcon,
  EyeOffIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon,
} from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseInkPlugin, type InkDigitizedMode } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import { useEditor, useEditorSelector, useViewStore } from 'platejs/react';
import * as React from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

const DIGITIZED_MODES = [
  { label: 'Hide', value: 'hide' },
  { label: 'Dim', value: 'dim' },
  { label: 'Show', value: 'show' },
] as const satisfies ReadonlyArray<{ label: string; value: InkDigitizedMode }>;

const sameStringArray = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export function InkSwitchToolbarButton() {
  const editor = useEditor();

  if (
    !editor.plugin(InkPlugin).installed ||
    !editor.plugin(BaseInkPlugin).installed
  ) {
    return null;
  }

  return <InkSwitchToolbarButtonInner />;
}

function InkSwitchToolbarButtonInner() {
  const editor = useEditor();
  const hidden = useViewStore(InkPlugin, (state) => state.hidden);
  const hiddenAuthors = useViewStore(InkPlugin, (state) => state.hiddenAuthors);
  const digitizedMode = useViewStore(InkPlugin, (state) => state.digitizedMode);
  const printInk = useViewStore(InkPlugin, (state) => state.printInk);
  const replaying = useViewStore(InkPlugin, (state) => state.replaying);
  const hasVisibleMarks = useEditorSelector(
    (current) => {
      const ink = current.plugin(BaseInkPlugin);
      const raw =
        digitizedMode === 'hide' ? ink.read.shownMarks() : ink.read.marks();

      return raw.some((mark) => !hiddenAuthors.includes(mark.author));
    },
    { dependsOn: ['records', 'authored'] }
  );
  const authors = useEditorSelector(
    (current) => {
      const names = new Set<string>();

      for (const mark of current.plugin(BaseInkPlugin).read.marks()) {
        if (mark.author) names.add(mark.author);
      }

      return [...names].sort();
    },
    { dependsOn: ['records', 'authored'], equalityFn: sameStringArray }
  );
  const readOnly = useEditorSelector(
    (current) => {
      if (current.read.view.isReadOnly()) return true;

      const authored = current.plugin(AuthoredPlugin);

      return authored.installed && 'preview' in authored.read.view();
    },
    { dependsOn: ['readOnly', 'authored'] }
  );
  const hasRemovableDigitized = useEditorSelector(
    (current) => {
      const ink = current.plugin(BaseInkPlugin);
      const shown = new Set(ink.read.shownMarks().map((mark) => mark.id));

      return ink.read
        .marks()
        .some((mark) => !shown.has(mark.id) && ink.read.canRemoveMark(mark.id));
    },
    { dependsOn: ['records', 'authored'] }
  );
  const [open, setOpen] = React.useState(false);
  const [confirmDropOpen, setConfirmDropOpen] = React.useState(false);

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger>
          <ToolbarButton
            aria-label="Ink visibility"
            isDropdown
            pressed={open || hidden}
            tooltip="Ink visibility"
          >
            {hidden ? <EyeOffIcon /> : <EyeIcon />}
          </ToolbarButton>
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="start"
          onFinalFocus={(event) => {
            if (!editor.read.view.isReadOnly()) {
              event.preventDefault();
              editor.api.dom.focus();
            }
          }}
        >
          <DropdownMenuCheckboxItem
            checked={hidden}
            onSelect={() => editor.plugin(InkPlugin).api.setHidden(!hidden)}
          >
            Hide ink
          </DropdownMenuCheckboxItem>

          <DropdownMenuCheckboxItem
            checked={printInk}
            onSelect={() => editor.plugin(InkPlugin).api.setPrintInk(!printInk)}
          >
            Include ink when printing
          </DropdownMenuCheckboxItem>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuLabel>Digitized ink</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={digitizedMode}
              onValueChange={(value) => {
                const mode = DIGITIZED_MODES.find(
                  (item) => item.value === value
                )?.value;

                if (mode) editor.plugin(InkPlugin).api.setDigitizedMode(mode);
              }}
            >
              {DIGITIZED_MODES.map((item) => (
                <DropdownMenuRadioItem key={item.value} value={item.value}>
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          {authors.length > 0 && (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel>Authors</DropdownMenuLabel>
                {authors.map((author) => {
                  const visible = !hiddenAuthors.includes(author);

                  return (
                    <DropdownMenuCheckboxItem
                      checked={visible}
                      key={author}
                      onSelect={() =>
                        editor.plugin(InkPlugin).api.toggleAuthor(author)
                      }
                    >
                      {author}
                    </DropdownMenuCheckboxItem>
                  );
                })}
              </DropdownMenuGroup>

              <DropdownMenuSeparator />
            </>
          )}

          <DropdownMenuItem
            disabled={!replaying && (hidden || !hasVisibleMarks)}
            onSelect={() => {
              const ink = editor.plugin(InkPlugin).api;

              if (replaying) ink.stopReplay();
              else ink.replayMarks();
            }}
          >
            {replaying ? <SquareIcon /> : <PlayIcon />}
            {replaying ? 'Stop replay' : 'Replay ink'}
          </DropdownMenuItem>

          <DropdownMenuItem
            disabled={readOnly || !hasRemovableDigitized}
            finalFocus={false}
            onSelect={() => setConfirmDropOpen(true)}
            variant="destructive"
          >
            <Trash2Icon />
            Drop digitized ink
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmDropOpen} onOpenChange={setConfirmDropOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Drop digitized ink?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the digitized ink marks you can remove
              and their saved block copies. You cannot undo this action.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                editor.update((tx) => {
                  tx.plugin(BaseInkPlugin).dropDigitized();
                });
                setConfirmDropOpen(false);
              }}
              variant="destructive"
            >
              Drop digitized ink
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
