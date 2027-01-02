'use client';

import { cn } from 'cn';
import { Loader2Icon } from 'lucide-react';
import { hasEdits, rootsReplace } from 'platejs';
import { EditorRoot, useCreateEditor, useDocumentStats } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';

import { draftValue, publishedValue } from './values/controlled-value';

function WordCount() {
  const { words } = useDocumentStats();

  return (
    <span className="shrink-0 text-muted-foreground tabular-nums @max-lg:hidden">
      {words} words
    </span>
  );
}

export default function ControlledDemo() {
  const [published, setPublished] = React.useState(false);
  const [edited, setEdited] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const editor = useCreateEditor({
    initialValue: draftValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...ListKit,
      ...CalloutKit,
      ...LinkKit,
    ],
  });

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (hasEdits(receipt)) setEdited(true);
      }),
    [editor]
  );

  React.useEffect(() => {
    if (!loading) return undefined;

    const timer = setTimeout(() => {
      editor.update((tx) => {
        rootsReplace(tx, undefined, publishedValue);
      });
      setPublished(true);
      setEdited(false);
      setLoading(false);
    }, 400);

    return () => clearTimeout(timer);
  }, [editor, loading]);

  const reset = () => {
    editor.update((tx) => {
      rootsReplace(tx, undefined, draftValue);
    });
    setPublished(false);
    setEdited(false);
    setLoading(false);
  };

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[560px]">
        <div
          className="@container shrink-0 border-b bg-muted/30"
          data-slot="controlled-demo-bar"
        >
          <div className="flex items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] @max-sm:flex-col @max-sm:items-stretch max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-3">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span
                aria-hidden
                className={cn(
                  'size-2 shrink-0 rounded-full border border-muted-foreground',
                  published && 'border-primary bg-primary'
                )}
              />
              <span className="truncate font-medium" role="status">
                {published ? 'Published' : 'Draft'}
                {edited ? ' · Edited' : published && ' · v2.4'}
              </span>
              <WordCount />
            </div>
            <div className="flex shrink-0 items-center gap-1 @max-sm:grid @max-sm:grid-cols-2">
              <Button
                className="h-11 sm:h-8"
                disabled={!published && !edited}
                size="sm"
                variant="ghost"
                onClick={reset}
              >
                Reset
              </Button>
              <Button
                aria-busy={loading}
                className="h-11 min-w-32 sm:h-8"
                disabled={loading || (published && !edited)}
                size="sm"
                onClick={() => setLoading(true)}
              >
                {loading ? (
                  <>
                    <Loader2Icon className="animate-spin" />
                    Loading…
                  </>
                ) : (
                  'Load published'
                )}
              </Button>
            </div>
          </div>
        </div>
        <EditorContainer>
          <Editor
            aria-label="Release notes"
            className="[&_h1]:mt-3 sm:[&_h1]:mt-6"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
