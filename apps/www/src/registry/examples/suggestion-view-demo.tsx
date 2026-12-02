'use client';

import { AuthoredPlugin } from 'platejs/authored';
import { useAuthoredGroups } from 'platejs/authored/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { createSuggestionDocument } from '@/registry/examples/values/suggestion-document';

export default function SuggestionViewDemo() {
  const [initialValue] = React.useState(createSuggestionDocument);
  const editor = useCreateEditor({
    plugins: [...BasicBlocksKit, ...SuggestionKit],
    initialValue,
    userId: 'alice',
  });

  return (
    <EditorRoot editor={editor} readOnly>
      <SuggestionViewContent />
    </EditorRoot>
  );
}

function SuggestionViewContent() {
  const editor = useEditor();
  const pending = useAuthoredGroups().length;
  const projection = useEditorSelector(
    (current) => {
      const view = current.plugin(AuthoredPlugin).read.view();

      return view.preview ?? 'markup';
    },
    { dependsOn: 'authored' }
  );

  return (
    <div className="p-4 sm:p-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
        <div className="flex h-11 items-center justify-between gap-3 border-b bg-muted/30 px-4">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-400"
            />
            <span className="truncate font-medium text-foreground">
              {pending === 0
                ? 'No pending edits'
                : `${pending} pending ${pending === 1 ? 'edit' : 'edits'}`}
            </span>
          </div>
          <ToggleGroup
            aria-label="Document projection"
            className="rounded-md bg-muted p-0.5"
            onValueChange={(value) => {
              const authored = editor.plugin(AuthoredPlugin);
              if (value === 'accepted' || value === 'proposed') {
                authored.api.setView({ preview: value });
              } else if (value === 'markup') {
                authored.api.setView({ intent: 'edit' });
              }
            }}
            size="sm"
            type="single"
            value={projection}
          >
            {(['accepted', 'proposed', 'markup'] as const).map((value) => (
              <ToggleGroupItem
                className="h-7 rounded-[5px] px-2.5 text-xs text-muted-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                key={value}
                value={value}
              >
                {value === 'accepted'
                  ? 'Accepted'
                  : value === 'proposed'
                    ? 'Proposed'
                    : 'Markup'}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <EditorContainer className="min-h-[320px] flex-1">
          <Editor
            aria-label="Suggestion projection document"
            className="h-auto ps-[clamp(24px,8%,48px)] pe-13 pt-6 pb-10"
            readOnly
            variant="demo"
          />
        </EditorContainer>
      </div>
    </div>
  );
}
