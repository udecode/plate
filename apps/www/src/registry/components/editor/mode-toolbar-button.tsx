'use client';

import {
  CheckCheckIcon,
  CheckIcon,
  EyeIcon,
  PencilLineIcon,
  PenIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import { type Location, type NodeKey, setEditorViewing } from 'platejs';
import {
  type AuthoredChange,
  AuthoredPlugin,
  type AuthoredView,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { BaseLockPlugin, isLockRefusal } from 'platejs/lock';
import { type Editor, useEditor, useEditorSelector } from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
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
    icon: <PencilLineIcon />,
    label: 'Suggestion',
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
    (editor) => editor.plugin(AuthoredReactPlugin).installed,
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
      const view = current.plugin(AuthoredPlugin).read.view();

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
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const viewing = useEditorSelector(
    (current) => current.read.view.isViewing(),
    { dependsOn: 'readOnly' }
  );
  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const [open, setOpen] = React.useState(false);
  const suggestionsInstalled = authoredMode !== null;
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const syncSuggestOnly = syncApi !== null && syncStatus.access === 'suggest';
  const editingDisabled = syncReadOnly || syncSuggestOnly;
  const suggestionDisabled = syncReadOnly;
  const decideDisabled =
    readOnly ||
    syncReadOnly ||
    (syncApi !== null && syncStatus.decide === false);
  const value =
    viewing || syncReadOnly ? 'viewing' : (authoredMode ?? 'editing');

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
          if (!editor.read.view.isViewing()) {
            event.preventDefault();
            editor.api.dom.focus();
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
              const authored = editor.plugin(AuthoredPlugin);

              authored.api.setView({ intent: 'propose' });
              if (proposes(authored.read.view())) {
                setEditorViewing(editor, false);
              }

              return;
            }
            if (editingDisabled) return;
            setEditorViewing(editor, false);
            if (suggestionsInstalled) {
              editor.plugin(AuthoredPlugin).api.setView({ intent: 'edit' });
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
  if (editor.read.selection.nodeMode() === 'block') {
    return editor.read.selection.nodes().map(([node]) => editor.key(node));
  }

  const ranges = editor.read.selection.ranges();

  if (ranges.length > 0) return ranges;

  const selection = editor.read.selection();

  return selection ? [selection] : [];
};

const sameAuthorIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

// A decision closes each conversation whose suggestion it settled. Resolving
// keeps the messages, and a failed resolve must not undo the decision.
const watchSuggestionThreads = (editor: Editor) => {
  const comments = editor.plugin(CommentsPlugin);
  const pending = comments.installed
    ? comments.api.getThreads().flatMap(({ id, resolution, target }) => {
        if (resolution !== null || target.type !== 'change') return [];
        const attachment = comments.api.attachment(id);
        return attachment?.type === 'change' && attachment.status === 'pending'
          ? [id]
          : [];
      })
    : [];

  return () => {
    for (const id of pending) {
      const attachment = comments.api.attachment(id);
      if (attachment?.type === 'change' && attachment.status !== 'pending') {
        void Promise.resolve()
          .then(() => comments.api.resolve(id, { history: 'skip' }))
          .catch(() => undefined);
      }
    }
  };
};

function DecideItems({ readOnly }: { readOnly: boolean }) {
  const editor = useEditor();
  const pending = useEditorSelector(
    (current) =>
      current.plugin(AuthoredPlugin).read.changes({ limit: 1 }).items.length >
      0,
    { dependsOn: ['document', 'authored'] }
  );
  const selectionPending = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return (
        authored.read.view().preview === undefined &&
        selectionPlaces(current).some(
          (at) => authored.read.groups({ at }).length > 0
        )
      );
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );
  const authorIds = useEditorSelector(
    (current) => [
      ...new Set(
        current
          .plugin(AuthoredPlugin)
          .read.groups()
          .map((group) => group.authorId)
      ),
    ],
    { dependsOn: ['document', 'authored'], equalityFn: sameAuthorIds }
  );

  const decide = (
    action: 'accept' | 'reject',
    scope:
      | { kind: 'all' }
      | { authorId: string; kind: 'author'; name: string }
      | { kind: 'selection' }
  ) => {
    const authored = editor.plugin(AuthoredPlugin);
    const places =
      scope.kind === 'selection' && authored.read.view().preview === undefined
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
    const resolveSettledThreads = watchSuggestionThreads(editor);
    const reportOutcome = (
      status: 'applied' | 'blocked' | 'invalid' | 'stale' | 'unchanged',
      skipped: number
    ) => {
      if (status === 'applied') resolveSettledThreads();
      if (status === 'invalid') {
        toast.error(
          `${verb} ${where ? `the suggestions${where}` : 'every suggestion'} would leave the document invalid, so nothing changed.`
        );

        return;
      }
      if (status === 'blocked') {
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

    let fast = editor.update.result((tx) =>
      tx
        .plugin(AuthoredPlugin)
        .decide(
          scope.kind === 'selection'
            ? places.map((at) => ({ action, at }))
            : scope.kind === 'author'
              ? { action, all: true, authorId: scope.authorId }
              : { action, all: true }
        )
    );

    // A selection over part of a card whose touched changes wait on the card's
    // other changes decides the whole card rather than leave it blocked.
    if (
      scope.kind === 'selection' &&
      fast.status !== 'refused' &&
      fast.value.status === 'blocked'
    ) {
      const touching = new Map(
        places
          .flatMap((at) => authored.read.groups({ at }))
          .map((group) => [group.id, group])
      );
      const { with: needed } = fast.value;

      if (
        needed.every((id) => {
          const group = authored.read.groupOf(id);

          return group !== null && touching.has(group.id);
        })
      ) {
        fast = editor.update.result((tx) =>
          tx
            .plugin(AuthoredPlugin)
            .decide({ action, groups: [...touching.values()] })
        );
      }
    }

    if (fast.status !== 'refused') {
      reportOutcome(fast.value.status, 0);

      return;
    }
    if (!isLockRefusal(fast.refusal)) {
      toast.info(
        'Some suggestions could not be decided right now, so nothing changed.'
      );

      return;
    }

    const changes = new Map<string, AuthoredChange>();
    const queries =
      scope.kind === 'selection'
        ? places.map((at) => ({ at }))
        : [{ authorId: scope.kind === 'author' ? scope.authorId : undefined }];

    for (const query of queries) {
      for (let cursor: string | undefined; ;) {
        const page = authored.read.changes({ ...query, cursor, limit: 200 });

        for (const change of page.items) changes.set(change.id, change);
        if (!page.cursor) break;
        ({ cursor } = page);
      }
    }

    const lock = editor.plugin(BaseLockPlugin);
    const scoped = [...changes.values()];
    const decidable = lock.installed
      ? scoped.filter(
          (change) => !change.ranges.some((range) => lock.read.isLocked(range))
        )
      : scoped;
    const skipped = scoped.length - decidable.length;

    if (decidable.length === 0) {
      toast.info(
        `${where ? `Every suggestion${where} is` : 'Every suggestion is'} inside a locked block. Unlock the blocks to accept or reject them.`
      );

      return;
    }
    const fallback = editor.update.result((tx) =>
      tx.plugin(AuthoredPlugin).decide({ action, changes: decidable })
    );

    if (fallback.status === 'refused') {
      toast.info(
        'Some suggestions could not be decided because a locked block blocked the edit.'
      );

      return;
    }

    reportOutcome(fallback.value.status, skipped);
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
