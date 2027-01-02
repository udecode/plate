'use client';

import { PencilLineIcon } from 'lucide-react';
import { hasPlugin } from 'platejs';
import { authoredSetView } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useIsEditorSuggesting } from '@/registry/lib/editor-facets';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

type SuggestEditsProps = {
  children: (state: {
    /** Set for someone who may only suggest. */
    disabled: boolean;
    isSuggesting: boolean;
    toggle: () => void;
  }) => React.ReactNode;
};

/** The switch between editing and suggesting. Renders nothing where the user can do neither. */
export function SuggestEdits(props: SuggestEditsProps) {
  const installed = useEditorSelector(
    (editor) => hasPlugin(editor, AuthoredReactPlugin),
    { dependsOn: 'configuration' }
  );

  return installed ? <InstalledSuggestEdits {...props} /> : null;
}

function InstalledSuggestEdits({ children }: SuggestEditsProps) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const guard = useEditorActionGuard();
  const isSuggesting = useIsEditorSuggesting(editor);
  const viewing = useEditorSelector((current) => current.readOnly, {
    dependsOn: 'configuration',
  });
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  if (readOnly || viewing || syncReadOnly) return null;

  const disabled =
    syncApi !== null && syncStatus.access === 'suggest' && isSuggesting;

  return children({
    disabled,
    isSuggesting,
    toggle: () => {
      if (disabled || (guard && !guard('suggestion'))) return;
      authoredSetView(editor, { intent: isSuggesting ? 'edit' : 'propose' });
    },
  });
}

export function SuggestionToolbarButton({ className }: { className?: string }) {
  return (
    <SuggestEdits>
      {({ disabled, isSuggesting, toggle }) => (
        <ToolbarButton
          className={className}
          disabled={disabled}
          pressed={isSuggesting}
          onClick={toggle}
          tooltip={isSuggesting ? 'Turn off suggesting' : 'Suggest edits'}
        >
          <PencilLineIcon />
        </ToolbarButton>
      )}
    </SuggestEdits>
  );
}
