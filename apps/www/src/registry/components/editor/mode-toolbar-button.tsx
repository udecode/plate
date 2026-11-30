'use client';

import {
  CheckIcon,
  EyeIcon,
  PencilLineIcon,
  PenIcon,
  XIcon,
} from 'lucide-react';
import { setEditorViewing } from 'platejs';
import {
  type AuthoredChange,
  AuthoredPlugin,
  type AuthoredView,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { BaseLockPlugin, isLockRefusal } from 'platejs/lock';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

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
import { ToolbarButton } from '@/registry/components/editor/toolbar';

const MODE_ITEMS = {
  editing: {
    icon: <PenIcon />,
    label: 'Editing',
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

const proposes = (view: AuthoredView) => view.intent === 'propose';

export function ModeToolbarButton() {
  const suggestionsAvailable = useEditorSelector(
    (editor) => editor.plugin(AuthoredReactPlugin).installed
  );

  return suggestionsAvailable ? (
    <SuggestionModeToolbarButton />
  ) : (
    <ModeToolbarButtonContent isSuggesting={null} />
  );
}

function SuggestionModeToolbarButton() {
  const isSuggesting = useEditorSelector(
    (current) => proposes(current.plugin(AuthoredPlugin).read.view()),
    { dependsOn: 'authored' }
  );

  return <ModeToolbarButtonContent isSuggesting={isSuggesting} />;
}

function ModeToolbarButtonContent({
  isSuggesting,
}: {
  isSuggesting: boolean | null;
}) {
  const editor = useEditor();
  const viewing = useEditorSelector(
    (current) => current.read.view.isViewing(),
    { dependsOn: 'readOnly' }
  );
  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const [open, setOpen] = React.useState(false);
  const suggestionsInstalled = isSuggesting !== null;
  const value = viewing ? 'viewing' : isSuggesting ? 'suggestion' : 'editing';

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
            if (newValue === 'suggestion') {
              const authored = editor.plugin(AuthoredPlugin);

              authored.api.setView({ intent: 'propose' });
              if (proposes(authored.read.view())) {
                setEditorViewing(editor, false);
              }

              return;
            }
            setEditorViewing(editor, false);
            if (suggestionsInstalled) {
              editor.plugin(AuthoredPlugin).api.setView({ intent: 'edit' });
            }
          }}
          value={value}
        >
          <DropdownMenuRadioItem
            className="*:[svg]:text-muted-foreground"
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
              value="suggestion"
            >
              {MODE_ITEMS.suggestion.icon}
              {MODE_ITEMS.suggestion.label}
            </DropdownMenuRadioItem>
          )}
        </DropdownMenuRadioGroup>

        {suggestionsInstalled && <DecideAllItems readOnly={readOnly} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DecideAllItems({ readOnly }: { readOnly: boolean }) {
  const editor = useEditor();
  const pending = useEditorSelector(
    (current) =>
      current.plugin(AuthoredPlugin).read.changes({ limit: 1 }).items.length > 0
  );
  const decideAll = (action: 'accept' | 'reject') => {
    const verb = action === 'accept' ? 'Accepting' : 'Rejecting';
    const reportOutcome = (
      status: 'applied' | 'blocked' | 'invalid' | 'stale' | 'unchanged',
      skipped: number
    ) => {
      if (status === 'invalid') {
        toast.error(
          `${verb} every suggestion would leave the document invalid, so nothing changed.`
        );

        return;
      }
      if (status === 'blocked') {
        toast.info(
          skipped > 0
            ? 'The unlocked suggestions depend on suggestions inside locked blocks, so nothing changed.'
            : 'Some suggestions could not be decided right now, so nothing changed.'
        );

        return;
      }
      if (skipped > 0) {
        toast.info(
          `Skipped ${skipped} suggestion${skipped === 1 ? '' : 's'} inside locked blocks.`
        );
      }
    };

    const fast = editor.update.result((tx) =>
      tx.plugin(AuthoredPlugin).decide({ action, all: true })
    );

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

    const authored = editor.plugin(AuthoredPlugin);
    const changes: AuthoredChange[] = [];

    for (let cursor: string | undefined; ;) {
      const page = authored.read.changes({ cursor, limit: 200 });

      changes.push(...page.items);
      if (!page.cursor) break;
      ({ cursor } = page);
    }

    const lock = editor.plugin(BaseLockPlugin);
    const decidable = lock.installed
      ? changes.filter(
          (change) => !change.ranges.some((range) => lock.read.isLocked(range))
        )
      : changes;
    const skipped = changes.length - decidable.length;

    if (decidable.length === 0) {
      toast.info(
        'Every suggestion is inside a locked block. Unlock the blocks to accept or reject them.'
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
        <DropdownMenuItem
          className="*:[svg]:text-muted-foreground"
          disabled={readOnly || !pending}
          onSelect={() => decideAll('accept')}
        >
          <CheckIcon />
          Accept all suggestions
        </DropdownMenuItem>
        <DropdownMenuItem
          className="*:[svg]:text-muted-foreground"
          disabled={readOnly || !pending}
          onSelect={() => decideAll('reject')}
        >
          <XIcon />
          Reject all suggestions
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </>
  );
}
