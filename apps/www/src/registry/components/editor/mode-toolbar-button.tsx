'use client';

import {
  CheckCheckIcon,
  CheckIcon,
  EyeIcon,
  PenIcon,
  SquarePenIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import {
  type Location,
  type NodeKey,
  setEditorViewing,
  focusEditor,
  isEditorViewing,
  selectionGet,
  selectionNodeEntries,
  selectionNodeMode,
  selectionRanges,
  hasPlugin,
} from 'platejs';
import {
  type AuthoredView,
  authoredChanges,
  authoredGroups,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { type Editor, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUser } from '@/registry/components/editor/user-directory';
import {
  decideSuggestionBatch,
  type SuggestionDecisionAction,
} from '@/registry/lib/suggestion-review';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

const MODE_ITEMS = {
  editing: {
    icon: <PenIcon />,
    label: 'Editing',
  },
  preview: {
    icon: <EyeIcon />,
    label: 'Preview',
  },
  suggestion: {
    icon: <SquarePenIcon />,
    label: 'Suggesting',
  },
  viewing: {
    icon: <EyeIcon />,
    label: 'Viewing',
  },
} satisfies Record<string, { icon: React.ReactNode; label: string }>;

const proposes = (view: AuthoredView) =>
  'intent' in view && view.intent === 'propose';

export function ModeToolbarButton() {
  const suggestionsAvailable = useEditorSelector(
    (editor) => hasPlugin(editor, AuthoredReactPlugin),
    { dependsOn: 'configuration' }
  );

  return suggestionsAvailable ? (
    <SuggestionModeToolbarButton />
  ) : (
    <ModeToolbarButtonContent authoredMode={null} />
  );
}

function SuggestionModeToolbarButton() {
  const authoredMode = useEditorSelector(
    (current): 'editing' | 'preview' | 'suggestion' => {
      const view = authoredView(current);

      if ('preview' in view) return 'preview';

      return proposes(view) ? 'suggestion' : 'editing';
    },
    { dependsOn: 'authored' }
  );

  return <ModeToolbarButtonContent authoredMode={authoredMode} />;
}

function ModeToolbarButtonContent({
  authoredMode,
}: {
  authoredMode: 'editing' | 'preview' | 'suggestion' | null;
}) {
  const editor = useEditor();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const viewing = useEditorSelector((current) => isEditorViewing(current), {
    dependsOn: 'readOnly',
  });
  const readOnly = useEditorSelector((current) => current.state.readOnly, {
    dependsOn: 'readOnly',
  });
  const [open, setOpen] = React.useState(false);
  const suggestionsInstalled = authoredMode !== null;
  const syncOpening = syncApi !== null && syncStatus.connection === 'opening';
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const syncSuggestOnly = syncApi !== null && syncStatus.access === 'suggest';
  const editingDisabled = syncReadOnly || syncSuggestOnly;
  const suggestionDisabled = syncReadOnly;
  const decideDisabled =
    readOnly ||
    syncOpening ||
    syncReadOnly ||
    (syncApi !== null && syncStatus.decide === false);
  const value =
    authoredMode === 'preview'
      ? 'preview'
      : readOnly || viewing || syncReadOnly
        ? 'viewing'
        : (authoredMode ?? 'editing');

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label={`Editing mode: ${MODE_ITEMS[value].label}`}
          pressed={open}
          tooltip="Editing mode"
          isDropdown
        >
          {MODE_ITEMS[value].icon}
          <span className="hidden lg:inline">{MODE_ITEMS[value].label}</span>
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="min-w-[180px]"
        onFinalFocus={(event) => {
          if (!isEditorViewing(editor)) {
            event.preventDefault();
            focusEditor(editor);
          }
        }}
      >
        <DropdownMenuRadioGroup
          onValueChange={(newValue) => {
            if (newValue === 'viewing') {
              setEditorViewing(editor, true);

              return;
            }
            if (syncReadOnly) return;
            if (newValue === 'suggestion') {
              authoredSetView(editor, { intent: 'propose' });
              if (proposes(authoredView(editor))) {
                setEditorViewing(editor, false);
              }

              return;
            }
            if (editingDisabled) return;
            setEditorViewing(editor, false);
            if (suggestionsInstalled) {
              authoredSetView(editor, { intent: 'edit' });
            }
          }}
          value={value}
        >
          {value === 'preview' && (
            <DropdownMenuRadioItem
              className="*:[svg]:text-muted-foreground"
              disabled
              value="preview"
            >
              {MODE_ITEMS.preview.icon}
              {MODE_ITEMS.preview.label}
            </DropdownMenuRadioItem>
          )}
          <DropdownMenuRadioItem
            className="*:[svg]:text-muted-foreground"
            disabled={editingDisabled}
            value="editing"
          >
            {MODE_ITEMS.editing.icon}
            {MODE_ITEMS.editing.label}
          </DropdownMenuRadioItem>

          <DropdownMenuRadioItem
            className="*:[svg]:text-muted-foreground"
            finalFocus={false}
            value="viewing"
          >
            {MODE_ITEMS.viewing.icon}
            {MODE_ITEMS.viewing.label}
          </DropdownMenuRadioItem>

          {suggestionsInstalled && (
            <DropdownMenuRadioItem
              className="*:[svg]:text-muted-foreground"
              disabled={suggestionDisabled}
              value="suggestion"
            >
              {MODE_ITEMS.suggestion.icon}
              {MODE_ITEMS.suggestion.label}
            </DropdownMenuRadioItem>
          )}
        </DropdownMenuRadioGroup>

        {suggestionsInstalled && <DecideItems readOnly={decideDisabled} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const selectionPlaces = (editor: Editor): ReadonlyArray<Location | NodeKey> => {
  if (selectionNodeMode(editor) === 'block') {
    return selectionNodeEntries(editor).map(([node]) => editor.key(node));
  }

  const ranges = selectionRanges(editor);

  if (ranges.length > 0) return ranges;

  const selection = selectionGet(editor);

  return selection ? [selection] : [];
};

const sameAuthorIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

function DecideItems({ readOnly }: { readOnly: boolean }) {
  const editor = useEditor();
  const pending = useEditorSelector(
    (current) => authoredChanges(current, { limit: 1 }).items.length > 0,
    { dependsOn: ['document', 'authored'] }
  );
  const selectionPending = useEditorSelector(
    (current) =>
      authoredView(current).preview === undefined &&
      selectionPlaces(current).some(
        (at) => authoredGroups(current, { at }).length > 0
      ),
    { dependsOn: ['document', 'selection', 'authored'] }
  );
  const authorIds = useEditorSelector(
    (current) => [
      ...new Set(authoredGroups(current).map((group) => group.authorId)),
    ],
    { dependsOn: ['document', 'authored'], equalityFn: sameAuthorIds }
  );

  const decide = (
    action: SuggestionDecisionAction,
    scope:
      | { kind: 'all' }
      | { authorId: string; kind: 'author'; name: string }
      | { kind: 'selection' }
  ) => {
    const places =
      scope.kind === 'selection' && authoredView(editor).preview === undefined
        ? selectionPlaces(editor)
        : [];

    if (scope.kind === 'selection' && places.length === 0) return;

    const verb = action === 'accept' ? 'Accepting' : 'Rejecting';
    const where =
      scope.kind === 'all'
        ? ''
        : scope.kind === 'author'
          ? ` by ${scope.name}`
          : ' in the selection';

    const { allLocked, outcome, skipped } = decideSuggestionBatch({
      action,
      editor,
      scope:
        scope.kind === 'selection'
          ? { kind: 'selection', places }
          : scope.kind === 'author'
            ? { authorId: scope.authorId, kind: 'author' }
            : { kind: 'all' },
      skipLocked: true,
    });

    if (outcome.status === 'sync-decide-denied') {
      toast.info(
        'Your room permission does not allow accepting or rejecting other authors’ suggestions.'
      );

      return;
    }
    if (outcome.status === 'locked') {
      toast.info(
        allLocked
          ? `${where ? `Every suggestion${where} is` : 'Every suggestion is'} inside a locked block. Unlock the blocks to accept or reject them.`
          : 'Some suggestions could not be decided because a locked block blocked the edit.'
      );

      return;
    }
    if (outcome.status === 'refused') {
      toast.info(
        'Some suggestions could not be decided right now, so nothing changed.'
      );

      return;
    }
    if (outcome.status === 'invalid') {
      toast.error(
        `${verb} ${where ? `the suggestions${where}` : 'every suggestion'} would leave the document invalid, so nothing changed.`
      );

      return;
    }
    if (outcome.status === 'blocked') {
      toast.info(
        skipped > 0
          ? `The unlocked suggestions${where} depend on suggestions inside locked blocks, so nothing changed.`
          : where
            ? `The suggestions${where} depend on other suggestions, so nothing changed.`
            : 'Some suggestions could not be decided right now, so nothing changed.'
      );

      return;
    }
    if (skipped > 0) {
      toast.info(
        `Skipped ${skipped} suggestion${skipped === 1 ? '' : 's'}${where} inside locked blocks.`
      );
    }
  };

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        {selectionPending && (
          <>
            <DropdownMenuItem
              className="*:[svg]:text-muted-foreground"
              disabled={readOnly}
              onSelect={() => decide('accept', { kind: 'selection' })}
            >
              <CheckIcon />
              Accept in selection
            </DropdownMenuItem>
            <DropdownMenuItem
              className="*:[svg]:text-muted-foreground"
              disabled={readOnly}
              onSelect={() => decide('reject', { kind: 'selection' })}
            >
              <XIcon />
              Reject in selection
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem
          className="*:[svg]:text-muted-foreground"
          disabled={readOnly || !pending}
          onSelect={() => decide('accept', { kind: 'all' })}
        >
          <CheckCheckIcon />
          Accept all suggestions
        </DropdownMenuItem>
        <DropdownMenuItem
          className="*:[svg]:text-muted-foreground"
          disabled={readOnly || !pending}
          onSelect={() => decide('reject', { kind: 'all' })}
        >
          <XIcon />
          Reject all suggestions
        </DropdownMenuItem>
        {authorIds.length > 1 && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="*:[svg]:text-muted-foreground"
              disabled={readOnly}
            >
              <UsersIcon />
              By author
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-[180px]">
              {authorIds.map((authorId) => (
                <AuthorDecideItems
                  authorId={authorId}
                  key={authorId}
                  onDecide={(action, name) =>
                    decide(action, { authorId, kind: 'author', name })
                  }
                />
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
      </DropdownMenuGroup>
    </>
  );
}

function AuthorDecideItems({
  authorId,
  onDecide,
}: {
  authorId: string;
  onDecide: (action: 'accept' | 'reject', name: string) => void;
}) {
  const name = useUser(authorId)?.name ?? authorId;

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{name}</DropdownMenuLabel>
      <DropdownMenuItem
        aria-label={`Accept all by ${name}`}
        className="*:[svg]:text-muted-foreground"
        onSelect={() => onDecide('accept', name)}
      >
        <CheckIcon />
        Accept all
      </DropdownMenuItem>
      <DropdownMenuItem
        aria-label={`Reject all by ${name}`}
        className="*:[svg]:text-muted-foreground"
        onSelect={() => onDecide('reject', name)}
      >
        <XIcon />
        Reject all
      </DropdownMenuItem>
    </DropdownMenuGroup>
  );
}
