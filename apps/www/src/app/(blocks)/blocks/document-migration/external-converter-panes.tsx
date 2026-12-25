'use client';

import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  EraserIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type {
  ExternalDocumentFormat,
  ImportDiagnostic,
} from 'platejs/migrations';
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
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { TableKit } from '@/registry/components/editor/table';

import type { Conversion } from './external-conversion';
import { formatLabel } from './external-import-samples';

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

export const statusPill =
  'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium tabular-nums data-[tone=amber]:border-amber-500/30 data-[tone=amber]:bg-amber-500/10 data-[tone=amber]:text-amber-800 data-[tone=emerald]:border-emerald-500/30 data-[tone=emerald]:bg-emerald-500/10 data-[tone=emerald]:text-emerald-700 data-[tone=red]:border-red-500/30 data-[tone=red]:bg-red-500/10 data-[tone=red]:text-red-700 dark:data-[tone=amber]:text-amber-300 dark:data-[tone=emerald]:text-emerald-400 dark:data-[tone=red]:text-red-300 [&>svg]:size-3.5';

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
      <div className={cn(paneHeader, '@container/source flex-nowrap gap-x-0')}>
        <label
          className="me-auto min-w-0 truncate text-xs font-medium"
          htmlFor={id}
        >
          Source JSON
        </label>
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
        <Button
          className={sourceAction}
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
          className={sourceAction}
          disabled={!text}
          onClick={() => onTextChange('', { isNewDocument: true })}
          size="xs"
          variant="ghost"
        >
          <span className="@max-[22rem]/source:sr-only">Clear</span>
          <EraserIcon className="@[22rem]/source:hidden" />
        </Button>
      </div>
      <textarea
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={error !== null}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="h-42 w-full shrink-0 resize-none overflow-auto bg-transparent p-3 font-mono text-base leading-relaxed whitespace-pre outline-none placeholder:whitespace-pre-wrap placeholder:text-muted-foreground focus-visible:bg-muted/30 md:text-xs md:leading-relaxed @xl:h-52 @3xl:h-auto @3xl:min-h-0 @3xl:flex-1"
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
      <TabsContent className="relative min-h-0" value="json">
        <Button
          className="absolute end-4 top-2.5 bg-background"
          onClick={() => copyToClipboard(json)}
          size="xs"
          variant="outline"
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          {isCopied ? 'Copied' : 'Copy JSON'}
        </Button>
        <textarea
          aria-label="Plate JSON"
          className="block size-full resize-none overflow-auto bg-transparent p-3 font-mono text-base leading-relaxed whitespace-pre outline-none focus-visible:bg-muted/30 md:text-xs md:leading-relaxed"
          dir="ltr"
          readOnly
          spellCheck={false}
          value={json}
        />
      </TabsContent>
    </>
  );
}

export function UnconvertedMessage({
  conversion,
  detected,
  onConvertAs,
}: {
  conversion: Exclude<Conversion, { status: 'converted' }>;
  detected: ExternalDocumentFormat | null;
  onConvertAs: (format: ExternalDocumentFormat) => void;
}) {
  if (conversion.status === 'rejected' || conversion.status === 'unreadable') {
    const { diagnostics, format, status } = conversion;
    const lossy = diagnostics.filter((entry) => entry.impact === 'lossy');

    return (
      <div
        className="flex items-start gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-red-800 dark:text-red-200"
        role="alert"
      >
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0">
          <p className="font-medium">
            {status === 'rejected'
              ? 'Import rejected'
              : `Cannot read this JSON as ${formatLabel(format)}`}
          </p>
          <p className="mt-0.5 text-pretty">
            {status === 'rejected'
              ? `${lossy.length} lossy ${lossy.length === 1 ? 'change' : 'changes'} blocked the import, so no document was created.`
              : 'No document was created. Pick the editor this JSON came from.'}
          </p>
          {status === 'unreadable' && detected && detected !== format && (
            <Button
              className="mt-2.5 text-foreground"
              onClick={() => onConvertAs(detected)}
              size="xs"
              variant="outline"
            >
              Convert as {formatLabel(detected)}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <p className="text-muted-foreground">
      {conversion.status === 'empty' &&
        'Paste JSON on the left, or pick a format to load its sample.'}
      {conversion.status === 'invalid-json' &&
        'Fix the JSON to see the converted document.'}
      {conversion.status === 'ambiguous' &&
        'Several editors export this shape. Choose the one it came from.'}
    </p>
  );
}

export function DiagnosticsPanel({
  className,
  diagnostics,
  failed,
}: {
  className?: string;
  diagnostics: readonly ImportDiagnostic[];
  failed: boolean;
}) {
  const lossy = diagnostics.filter((entry) => entry.impact === 'lossy').length;
  const tone = failed ? 'red' : lossy > 0 ? 'amber' : 'emerald';

  return (
    <section
      aria-label="Diagnostics"
      className={cn('flex min-h-0 shrink-0 flex-col border-t', className)}
      data-slot="import-diagnostics"
    >
      <div className="flex shrink-0 px-3 py-2">
        <span className={statusPill} data-tone={tone} role="status">
          {tone === 'emerald' ? <CheckIcon /> : <TriangleAlertIcon />}
          {diagnostics.length === 0
            ? '0 diagnostics · Lossless'
            : `${diagnostics.length} ${diagnostics.length === 1 ? 'diagnostic' : 'diagnostics'} (${lossy} lossy)`}
        </span>
      </div>
      {diagnostics.length > 0 && (
        <ul className="min-h-0 divide-y overflow-y-auto border-t text-xs">
          {diagnostics.map((entry, index) => (
            <li
              className="flex flex-col gap-1 px-3 py-2"
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- One path can report the same code twice, and rows hold no state.
              key={index}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(statusPill, 'h-5 px-1.5')}
                  data-tone={
                    entry.impact === 'lossless'
                      ? 'emerald'
                      : failed
                        ? 'red'
                        : 'amber'
                  }
                >
                  {entry.impact}
                </span>
                <code className="shrink-0 font-mono font-medium">
                  {entry.code}
                </code>
                <span className="min-w-0 truncate text-muted-foreground">
                  {entry.sourceType}
                </span>
                <MiddleTruncate className="ms-auto shrink font-mono text-muted-foreground">
                  {entry.path}
                </MiddleTruncate>
              </div>
              <p className="break-words text-muted-foreground">
                {entry.message}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
