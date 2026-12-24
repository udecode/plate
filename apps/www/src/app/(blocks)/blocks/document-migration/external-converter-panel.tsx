'use client';

import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type {
  ExternalDocumentFormat,
  ImportDiagnostic,
} from 'platejs/migrations';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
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

import {
  editText,
  openSession,
  pickFormat,
  type Conversion,
} from './external-conversion';
import { EXTERNAL_FORMATS, formatLabel } from './external-import-samples';

// Detection cannot tell these apart, so the prompt names them.
const AMBIGUOUS_FORMATS = new Set<ExternalDocumentFormat>([
  'prosemirror',
  'slate',
  'tiptap',
]);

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

const paneHeader =
  'flex min-h-12.25 shrink-0 flex-wrap items-center gap-x-1 gap-y-2 border-b px-3 py-2';

const statusPill =
  'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium tabular-nums data-[tone=amber]:border-amber-500/30 data-[tone=amber]:bg-amber-500/10 data-[tone=amber]:text-amber-800 data-[tone=emerald]:border-emerald-500/30 data-[tone=emerald]:bg-emerald-500/10 data-[tone=emerald]:text-emerald-700 data-[tone=red]:border-red-500/30 data-[tone=red]:bg-red-500/10 data-[tone=red]:text-red-700 dark:data-[tone=amber]:text-amber-300 dark:data-[tone=emerald]:text-emerald-400 dark:data-[tone=red]:text-red-300 [&>svg]:size-3.5';

export function ExternalConverterPanel({
  initialFormat,
}: {
  initialFormat: ExternalDocumentFormat;
}) {
  const [session, setSession] = React.useState(() =>
    openSession(
      { format: initialFormat, kind: 'sample', variant: 'clean' },
      'allow'
    )
  );
  const [view, setView] = React.useState('preview');
  const { conversion, detected, format, lossPolicy, source, text } = session;
  const ambiguous = conversion.status === 'ambiguous';

  return (
    <div data-slot="external-converter">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
        <ToggleGroup
          aria-label="Source format"
          className="flex-wrap gap-1.5"
          onValueChange={(value) => {
            const next = EXTERNAL_FORMATS.find(
              (entry) => entry.format === value
            );
            if (next) setSession(pickFormat(session, next.format));
          }}
          size="sm"
          spacing={1}
          type="single"
          value={format ?? ''}
        >
          {EXTERNAL_FORMATS.map((entry) => (
            <ToggleGroupItem
              className={cn(
                'h-7 rounded-full border px-2.5 text-xs text-muted-foreground data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground pointer-coarse:h-9',
                ambiguous &&
                  AMBIGUOUS_FORMATS.has(entry.format) &&
                  'border-amber-500/60 text-foreground'
              )}
              key={entry.format}
              value={entry.format}
            >
              {entry.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="text-xs" role="status">
          {detected && (
            <span
              className={statusPill}
              data-slot="detected-format"
              data-tone="emerald"
            >
              <CheckIcon />
              Detected: {formatLabel(detected)}
            </span>
          )}
          {ambiguous && (
            <span
              className="inline-flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300"
              data-slot="ambiguous-format"
            >
              <TriangleAlertIcon className="size-3.5 shrink-0" />
              Format is ambiguous. Choose Tiptap, ProseMirror, or Slate to
              convert.
            </span>
          )}
        </div>
      </div>

      <div className="grid @3xl:h-[min(42rem,calc(100dvh-9rem))] @3xl:min-h-[26rem] @3xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <SourcePane
          error={
            conversion.status === 'invalid-json' ? conversion.message : null
          }
          isLossySample={source.kind === 'sample' && source.variant === 'lossy'}
          onLoadSample={(variant) =>
            setSession(
              openSession(
                { format: format ?? 'tiptap', kind: 'sample', variant },
                lossPolicy
              )
            )
          }
          onTextChange={(next, change) =>
            setSession(editText(session, next, change))
          }
          text={text}
        />

        <Tabs
          className="h-[36rem] min-h-0 min-w-0 gap-0 border-t @3xl:h-auto @3xl:border-s @3xl:border-t-0"
          data-status={conversion.status}
          onValueChange={setView}
          value={view}
        >
          <div className={cn(paneHeader, 'justify-between')}>
            <TabsList className="h-8!">
              <TabsTrigger className="px-2.5 text-xs" value="preview">
                Live Preview
              </TabsTrigger>
              <TabsTrigger className="px-2.5 text-xs" value="json">
                Plate JSON
              </TabsTrigger>
            </TabsList>
            <ToggleGroup
              aria-label="Loss policy"
              className="rounded-lg bg-muted p-[3px]"
              onValueChange={(value) => {
                if (value === 'allow' || value === 'reject') {
                  setSession(openSession(source, value));
                }
              }}
              size="sm"
              spacing={1}
              type="single"
              value={lossPolicy}
            >
              {(
                [
                  ['allow', 'Allow with diagnostics'],
                  ['reject', 'Reject on loss'],
                ] as const
              ).map(([value, label]) => (
                <ToggleGroupItem
                  className="h-6.5 rounded-md border border-transparent px-2 text-xs text-muted-foreground hover:bg-transparent data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm dark:data-[state=on]:border-input dark:data-[state=on]:bg-input/30"
                  key={value}
                  value={value}
                >
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {conversion.status === 'converted' ? (
            <ConvertedOutput document={conversion.document} />
          ) : (
            <TabsContent
              className={cn(
                'min-h-0 p-4 text-sm',
                'diagnostics' in conversion && 'flex-none'
              )}
              value={view}
            >
              <UnconvertedMessage
                conversion={conversion}
                detected={detected}
                onConvertAs={(next) => setSession(pickFormat(session, next))}
              />
            </TabsContent>
          )}

          {'diagnostics' in conversion && (
            <DiagnosticsPanel
              className={
                conversion.status === 'converted' ? 'max-h-[40%]' : 'flex-1'
              }
              diagnostics={conversion.diagnostics}
              failed={conversion.status !== 'converted'}
            />
          )}
        </Tabs>
      </div>
    </div>
  );
}

function SourcePane({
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
      <div className={paneHeader}>
        <div className="me-auto text-xs font-medium">
          <label className="sr-only @md:not-sr-only" htmlFor={id}>
            Source JSON
          </label>
        </div>
        <Button onClick={() => onLoadSample('clean')} size="xs" variant="ghost">
          Load sample
        </Button>
        <Button
          aria-pressed={isLossySample}
          className="aria-pressed:bg-accent"
          onClick={() => onLoadSample(isLossySample ? 'clean' : 'lossy')}
          size="xs"
          variant="ghost"
        >
          Test lossy input
        </Button>
        <Button
          disabled={!text}
          onClick={() => copyToClipboard(text)}
          size="xs"
          variant="ghost"
        >
          {isCopied ? 'Copied' : 'Copy'}
        </Button>
        <Button
          disabled={!text}
          onClick={() => onTextChange('', { isNewDocument: true })}
          size="xs"
          variant="ghost"
        >
          Clear
        </Button>
      </div>
      <textarea
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={error !== null}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="min-h-56 w-full flex-1 resize-none overflow-auto bg-transparent p-3 font-mono text-base leading-relaxed whitespace-pre outline-none placeholder:whitespace-pre-wrap placeholder:text-muted-foreground focus-visible:bg-muted/30 md:text-xs md:leading-relaxed @3xl:min-h-0"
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

function ConvertedOutput({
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
          <EditorFrame className="h-auto flex-1 [&_h1]:mt-0 [&_h2]:mt-6">
            <EditorContainer>
              <Editor
                aria-label="Converted document"
                className="pt-6 pb-10 sm:pt-6"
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

function UnconvertedMessage({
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

function DiagnosticsPanel({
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
