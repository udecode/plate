'use client';

import { PencilLineIcon } from 'lucide-react';
import { isEditorViewing, hasPlugin } from 'platejs';
import { authoredView, authoredSetView } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';

import { useEditorActionGuard } from '@/registry/components/editor/editor';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function SuggestionToolbarButton({ className }: { className?: string }) {
  const installed = useEditorSelector(
    (editor) => hasPlugin(editor, AuthoredReactPlugin),
    { dependsOn: 'configuration' }
  );

  if (!installed) return null;

  return <SuggestionToolbarButtonContent className={className} />;
}

function SuggestionToolbarButtonContent({ className }: { className?: string }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const guard = useEditorActionGuard();
  const view = useEditorSelector((current) => authoredView(current), {
    dependsOn: 'authored',
  });
  const viewing = useEditorSelector((current) => isEditorViewing(current), {
    dependsOn: 'readOnly',
  });
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const syncSuggestOnly = syncApi !== null && syncStatus.access === 'suggest';

  if (readOnly || viewing || syncReadOnly || !('intent' in view)) return null;

  const isSuggesting = view.intent === 'propose';
  const lockedSuggesting = syncSuggestOnly && isSuggesting;

  return (
    <ToolbarButton
      className={className}
      disabled={lockedSuggesting}
      pressed={isSuggesting}
      onClick={() => {
        if (lockedSuggesting || (guard && !guard('suggestion'))) return;
        authoredSetView(editor, { intent: isSuggesting ? 'edit' : 'propose' });
      }}
      tooltip={isSuggesting ? 'Turn off suggesting' : 'Suggest edits'}
    >
      <PencilLineIcon />
    </ToolbarButton>
  );
}
