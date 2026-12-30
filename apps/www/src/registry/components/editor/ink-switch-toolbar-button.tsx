'use client';

import {
  EyeIcon,
  EyeOffIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon,
} from 'lucide-react';
import { focusEditor, hasPlugin } from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import {
  InkPlugin as CoreInkPlugin,
  type InkDigitizedMode,
  inkDropDigitized,
  inkMarks,
  inkCanRemoveMark,
  inkShownMarks,
} from 'platejs/labs/ink';
import {
  InkPlugin,
  inkSetDigitizedMode,
  inkSetHidden,
  inkSetPrintInk,
  inkToggleAuthor,
  inkReplayMarks,
  inkStopReplay,
} from 'platejs/labs/ink/react';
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

  if (!hasPlugin(editor, InkPlugin) || !hasPlugin(editor, CoreInkPlugin)) {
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
      const raw =
        digitizedMode === 'hide' ? inkShownMarks(current) : inkMarks(current);

      return raw.some((mark) => !hiddenAuthors.includes(mark.author));
    },
    { dependsOn: ['records', 'authored'] }
  );
  const authors = useEditorSelector(
    (current) => {
      const names = new Set<string>();

      for (const mark of inkMarks(current)) {
        if (mark.author) names.add(mark.author);
      }

      return [...names].sort();
    },
    { dependsOn: ['records', 'authored'], equalityFn: sameStringArray }
  );
  const readOnly = useEditorSelector(
    (current) => {
      if (current.state.readOnly) return true;
      return (
        hasPlugin(current, AuthoredPlugin) && 'preview' in authoredView(current)
      );
    },
    { dependsOn: ['readOnly', 'authored'] }
  );
  const hasRemovableDigitized = useEditorSelector(
    (current) => {
      const shown = new Set(inkShownMarks(current).map((mark) => mark.id));

      return inkMarks(current).some(
        (mark) => !shown.has(mark.id) && inkCanRemoveMark(current, mark.id)
      );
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
            if (!editor.state.readOnly) {
              event.preventDefault();
              focusEditor(editor);
            }
          }}
        >
          <DropdownMenuCheckboxItem
            checked={hidden}
            onSelect={() => inkSetHidden(editor, !hidden)}
          >
            Hide ink
          </DropdownMenuCheckboxItem>

          <DropdownMenuCheckboxItem
            checked={printInk}
            onSelect={() => inkSetPrintInk(editor, !printInk)}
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

                if (mode) inkSetDigitizedMode(editor, mode);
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
                      onSelect={() => inkToggleAuthor(editor, author)}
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
              if (replaying) inkStopReplay(editor);
              else inkReplayMarks(editor);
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
              Permanently removes digitized ink marks you can remove and their
              unreferenced saved copies, bypassing undo. Visible ink stays
              untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                editor.update((tx) => {
                  inkDropDigitized(tx);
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
