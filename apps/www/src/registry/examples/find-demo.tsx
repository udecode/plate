'use client';

import { cn } from 'cn';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FindKit, openFind } from '@/registry/components/editor/find';
import { EditorKit } from '@/registry/components/editor/plugins';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { findValue } from './values/find-value';

export default function FindDemo() {
  const [secondView, setSecondView] = React.useState(false);
  const findShortcut = useFormatShortcut()('mod+f');
  const editor = useCreateEditor(
    {
      plugins: [...EditorKit, ...FindKit],
      initialValue: findValue,
    },
    []
  );

  React.useEffect(() => {
    openFind(editor, {
      focus: false,
      preserveCase: true,
      query: 'draft',
      replace: true,
      replacement: 'final',
    });
  }, [editor]);

  return (
    <div className="flex h-full min-h-[600px] w-full min-w-0 flex-col bg-background">
      <div
        className={cn(
          'grid min-h-0 flex-1 grid-cols-1',
          secondView &&
            'grid-rows-2 divide-y lg:grid-cols-2 lg:grid-rows-1 lg:divide-x lg:divide-y-0'
        )}
      >
        <FindPane
          caption={secondView ? 'View 1' : undefined}
          containerLabel="First view"
          editor={editor}
          editorLabel="First editor"
        />
        {secondView && (
          <FindPane
            caption="View 2"
            containerLabel="Second view"
            editor={editor}
            editorLabel="Second editor"
          />
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-2 text-sm">
        <p className="min-w-0 truncate text-muted-foreground">
          {secondView ? (
            'Two views, one document'
          ) : (
            <>
              {findShortcut && (
                <kbd className="me-1.5 hidden rounded border bg-muted px-1 font-sans text-xs sm:inline-block">
                  {findShortcut.label}
                </kbd>
              )}
              Find and replace
            </>
          )}
        </p>
        <Button
          className="shrink-0"
          onClick={() => setSecondView(!secondView)}
          size="sm"
          variant="outline"
        >
          {secondView ? 'Hide second view' : 'Show second view'}
        </Button>
      </div>
    </div>
  );
}

function FindPane({
  caption,
  containerLabel,
  editor,
  editorLabel,
}: {
  caption?: string;
  containerLabel: string;
  editor: ReturnType<typeof useCreateEditor>;
  editorLabel: string;
}) {
  return (
    <section className="flex min-h-0 min-w-0 flex-col">
      {caption && (
        <h2 className="shrink-0 border-b px-4 py-1.5 text-xs font-medium text-muted-foreground">
          {caption}
        </h2>
      )}
      <EditorRoot editor={editor}>
        <EditorFrame className="min-h-0 flex-1">
          <EditorContainer aria-label={containerLabel} role="region">
            <Editor aria-label={editorLabel} className="pb-16 sm:pt-20" />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </section>
  );
}
