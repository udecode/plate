'use client';

import { PencilLineIcon } from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function SuggestionToolbarButton() {
  const installed = useEditorSelector(
    (editor) => editor.plugin(AuthoredReactPlugin).installed
  );

  if (!installed) return null;

  return <SuggestionToolbarButtonContent />;
}

function SuggestionToolbarButtonContent() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const authored = editor.plugin(AuthoredPlugin);
  const view = useEditorSelector(
    (current) => current.plugin(AuthoredPlugin).read.view(),
    { dependsOn: 'authored' }
  );
  const viewing = useEditorSelector(
    (current) => current.read.view.isViewing(),
    { dependsOn: 'readOnly' }
  );

  if (readOnly || viewing || !('intent' in view)) return null;

  const isSuggesting = view.intent === 'propose';

  return (
    <ToolbarButton
      pressed={isSuggesting}
      onClick={() => {
        authored.api.setView({ intent: isSuggesting ? 'edit' : 'propose' });
      }}
      tooltip={isSuggesting ? 'Turn off suggesting' : 'Suggestion edits'}
    >
      <PencilLineIcon />
    </ToolbarButton>
  );
}
