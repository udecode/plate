'use client';

import { PencilLineIcon } from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function SuggestionToolbarButton({ className }: { className?: string }) {
  const installed = useEditorSelector(
    (editor) => editor.plugin(AuthoredReactPlugin).installed,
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
  const authored = editor.plugin(AuthoredPlugin);
  const guard = useEditorActionGuard();
  const view = useEditorSelector(
    (current) => current.plugin(AuthoredPlugin).read.view(),
    { dependsOn: 'authored' }
  );
  const viewing = useEditorSelector(
    (current) => current.read.view.isViewing(),
    { dependsOn: 'readOnly' }
  );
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
        authored.api.setView({ intent: isSuggesting ? 'edit' : 'propose' });
      }}
      tooltip={isSuggesting ? 'Turn off suggesting' : 'Suggestion edits'}
    >
      <PencilLineIcon />
    </ToolbarButton>
  );
}
