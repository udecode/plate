'use client';

import { CheckIcon, CircleAlertIcon, CopyIcon, EraserIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { TabsContent } from '@/components/ui/tabs';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';
import { AlignKit } from '@/registry/components/editor/align';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import { DetailsKit } from '@/registry/components/editor/details';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FontKit } from '@/registry/components/editor/font';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MathKit } from '@/registry/components/editor/math';
import { MediaKit } from '@/registry/components/editor/media';
import { MentionKit } from '@/registry/components/editor/mention';
import { TableKit } from '@/registry/components/editor/table';

import type { Conversion } from './external-conversion';

export {
  DiagnosticsPanel,
  statusPill,
  UnconvertedMessage,
} from './conversion-status';

// Every node and mark the importers can emit has a component here.
const ImportedDocumentKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...FontKit,
  ...AlignKit,
  ...LinkKit,
  ...CodeBlockKit,
  ...CalloutKit,
  ...DetailsKit,
  ...ListKit,
  ...MathKit,
  ...MediaKit,
  ...MentionKit,
  ...TableKit,
] as const;

export const paneHeader =
  'flex min-h-12.25 shrink-0 flex-wrap items-center gap-x-1 gap-y-2 border-b px-3 py-2';

// Copy and Clear drop to icons when the pane cannot hold every label.
const sourceAction =
  'px-1.5 text-muted-foreground hover:text-foreground has-[>svg]:px-1.5 pointer-coarse:h-9';

export function SourcePane({
  error,
  isLossySample,
  onLoadSample,
  onTextChange,
  text,
}: {
  error: string | null;
  isLossySample: boolean;
  onLoadSample: (variant: 'clean' | 'lossy') => void;
  onTextChange: (text: string, change: { isNewDocument: boolean }) => void;
  text: string;
}) {
  const id = React.useId();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const isNewDocument = React.useRef(false);

  // Paste, drop, and typing over a selection all announce themselves here,
  // while the old text and selection can still be read. React's onBeforeInput
  // is synthesized from other events and misses some of them.
  React.useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return undefined;

    const onBeforeInput = () => {
      const kept =
        textarea.value.slice(0, textarea.selectionStart) +
        textarea.value.slice(textarea.selectionEnd);
      isNewDocument.current = !kept.trim();
    };

    textarea.addEventListener('beforeinput', onBeforeInput);
    return () => textarea.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className={cn(paneHeader, '@container/source')}>
        <label
          className="me-auto min-w-0 truncate text-xs font-medium"
          htmlFor={id}
        >
          Source JSON
        </label>
        <div className="flex shrink-0 @max-[22rem]/source:order-last @max-[22rem]/source:w-full @max-[22rem]/source:gap-2 @max-[22rem]/source:*:h-8 @max-[22rem]/source:*:flex-1 @max-[22rem]/source:*:border @max-[22rem]/source:*:text-foreground/85">
          <Button
            className={sourceAction}
            onClick={() => onLoadSample('clean')}
            size="xs"
            variant="ghost"
          >
            Load sample
          </Button>
          <Button
            aria-pressed={isLossySample}
            className={cn(
              sourceAction,
              'aria-pressed:bg-accent aria-pressed:text-foreground'
            )}
            onClick={() => onLoadSample(isLossySample ? 'clean' : 'lossy')}
            size="xs"
            variant="ghost"
          >
            Test lossy input
          </Button>
        </div>
        <div className="-me-1.5 flex shrink-0">
          <Button
            className={cn(sourceAction, 'pointer-coarse:min-w-9')}
            disabled={!text}
            onClick={() => copyToClipboard(text)}
            size="xs"
            variant="ghost"
          >
            <span className="@max-[22rem]/source:sr-only">
              {isCopied ? 'Copied' : 'Copy'}
            </span>
            {isCopied ? (
              <CheckIcon className="@[22rem]/source:hidden" />
            ) : (
              <CopyIcon className="@[22rem]/source:hidden" />
            )}
          </Button>
          <Button
            className={cn(sourceAction, 'pointer-coarse:min-w-9')}
            disabled={!text}
            onClick={() => onTextChange('', { isNewDocument: true })}
            size="xs"
            variant="ghost"
          >
            <span className="@max-[22rem]/source:sr-only">Clear</span>
            <EraserIcon className="@[22rem]/source:hidden" />
          </Button>
        </div>
      </div>
      <textarea
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={error !== null}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="h-30 w-full shrink-0 resize-none overflow-auto bg-transparent p-3 font-mono text-base leading-relaxed whitespace-pre outline-none placeholder:whitespace-pre-wrap placeholder:text-muted-foreground focus-visible:bg-muted/30 md:text-xs md:leading-relaxed @sm:h-42 @xl:h-52 @3xl:h-auto @3xl:min-h-0 @3xl:flex-1"
        dir="ltr"
        id={id}
        onChange={(event) => {
          onTextChange(event.target.value, {
            isNewDocument: isNewDocument.current,
          });
          isNewDocument.current = false;
        }}
        placeholder="Paste editor JSON, or pick a format above to load its sample."
        ref={textareaRef}
        spellCheck={false}
        value={text}
      />
      {error && (
        <div
          className="flex shrink-0 items-start gap-2 border-t border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          id={`${id}-error`}
          role="alert"
        >
          <CircleAlertIcon className="mt-px size-3.5 shrink-0" />
          <p className="min-w-0 break-words">
            <span className="font-medium">Invalid JSON.</span> {error}
          </p>
        </div>
      )}
    </div>
  );
}

export function ConvertedOutput({
  document,
}: {
  document: Extract<Conversion, { status: 'converted' }>['document'];
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const editor = useCreateEditor(
    {
      initialValue: document,
      plugins: ImportedDocumentKit,
      userId: 'migration-demo',
    },
    [document]
  );
  const json = JSON.stringify(document, null, 2);

  return (
    <>
      <TabsContent className="flex min-h-0 flex-col" value="preview">
        <EditorRoot editor={editor} key={editor.id}>
          <EditorFrame className="h-auto flex-1 after:pointer-events-none after:absolute after:start-0 after:end-3 after:bottom-0 after:z-10 after:h-12 after:bg-linear-to-t after:from-background after:to-transparent [&_h1]:mt-0 [&_h2]:mt-6">
            <EditorContainer>
              <Editor
                aria-label="Converted document"
                className="pt-6 pb-16 sm:pt-6"
                placeholder="Type something..."
                variant="demo"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </TabsContent>
      <TabsContent className="flex min-h-0 flex-col" value="json">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5">
          <span className="text-xs text-muted-foreground">Read-only</span>
          <Button
            className="shadow-none pointer-coarse:h-9"
            onClick={() => copyToClipboard(json)}
            size="xs"
            variant="outline"
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
            {isCopied ? 'Copied' : 'Copy JSON'}
          </Button>
        </div>
        <textarea
          aria-label="Plate JSON"
          className="block min-h-0 w-full flex-1 resize-none overflow-auto bg-transparent p-3 font-mono text-base leading-relaxed whitespace-pre outline-none focus-visible:bg-muted/30 md:text-xs md:leading-relaxed"
          dir="ltr"
          readOnly
          spellCheck={false}
          value={json}
        />
      </TabsContent>
    </>
  );
}
