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
  elementOf,
  ends,
  hasPlugin,
  type NodeKey,
  rangeOf,
  selectionOf,
  type Span,
} from 'platejs';
import {
  type AuthoredChange,
  type AuthoredView,
  authoredRanges,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import {
  AuthoredReactPlugin,
  useAuthoredChanges,
  useAuthoredView,
} from 'platejs/authored/react';
import { focusEditor } from 'platejs/dom';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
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

const viewingLockedEditors = new WeakSet<Editor>();

const lockForViewing = (target: Editor) => {
  if (!target.readOnly) {
    viewingLockedEditors.add(target);
    target.readOnly = true;
  }
};

const unlockFromViewing = (target: Editor): boolean => {
  if (target.readOnly && !viewingLockedEditors.has(target)) {
    return false;
  }
  viewingLockedEditors.delete(target);
  target.readOnly = false;
  return true;
};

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

const isPreviewMode = (view: AuthoredView) =>
  view.mode === 'accepted' || view.mode === 'original';

const proposes = (view: AuthoredView) => view.intent === 'propose';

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
  const view = useAuthoredView();
  const authoredMode: 'editing' | 'preview' | 'suggestion' = isPreviewMode(view)
    ? 'preview'
    : proposes(view)
      ? 'suggestion'
      : 'editing';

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
  const readOnly = useEditorReadOnly();
  const viewing = readOnly;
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
          if (!editor.readOnly) {
            event.preventDefault();
            focusEditor(editor);
          }
        }}
      >
        <DropdownMenuRadioGroup
          onValueChange={(newValue) => {
            if (newValue === 'viewing') {
              lockForViewing(editor);

              return;
            }
            if (syncReadOnly) return;
            if (newValue === 'suggestion') {
              if (editor.readOnly && !viewingLockedEditors.has(editor)) return;
              authoredSetView(editor, { intent: 'propose' });
              if (proposes(authoredView(editor))) {
                unlockFromViewing(editor);
              }

              return;
            }
            if (editingDisabled) return;
            if (!unlockFromViewing(editor)) return;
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

const selectionPlaces = (editor: Editor): ReadonlyArray<Span | NodeKey> => {
  const selection = selectionOf(editor);
  if (!selection) return [];
  if (selection.kind === 'node') return selection.keys;
  const range = rangeOf(selection);
  return range ? [range] : [];
};

const changeTouchesPlace = (
  editor: Editor,
  change: AuthoredChange,
  place: Span | NodeKey
): boolean => {
  const ranges = authoredRanges(editor, change.id);
  const spans = ranges.length > 0 ? ranges : change.parts.map((p) => p.base);
  if (typeof place === 'string') {
    if (change.parts.some((part) => part.node === place)) return true;
    const block = elementOf(editor, place);
    if (!block) return false;
    return spans.some((s) => {
      const e = ends(s);
      return (
        e.root === block.root && e.from <= block.end + 1 && e.to >= block.at
      );
    });
  }
  const target = ends(place);
  return spans.some((s) => {
    const e = ends(s);
    return e.root === target.root && e.from <= target.to && e.to >= target.from;
  });
};

function DecideItems({ readOnly }: { readOnly: boolean }) {
  const editor = useEditor();
  const view = useAuthoredView();
  const changes = useAuthoredChanges();
  const pending = changes.length > 0;
  const selectionPending = useEditorSelector(
    (current) => {
      if (isPreviewMode(view)) return false;
      const places = selectionPlaces(current);
      if (places.length === 0) return false;
      return changes.some((change) =>
        places.some((place) => changeTouchesPlace(current, change, place))
      );
    },
    { dependsOn: ['document', 'selection', 'configuration'] }
  );
  const authorIds = React.useMemo(
    () => [...new Set(changes.map((change) => change.author))],
    [changes]
  );

  const decide = (
    action: SuggestionDecisionAction,
    scope:
      | { kind: 'all' }
      | { authorId: string; kind: 'author'; name: string }
      | { kind: 'selection' }
  ) => {
    const places =
      scope.kind === 'selection' && !isPreviewMode(authoredView(editor))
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
