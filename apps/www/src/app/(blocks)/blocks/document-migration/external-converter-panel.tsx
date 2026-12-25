'use client';

import { CheckIcon, TriangleAlertIcon } from 'lucide-react';
import type { ExternalDocumentFormat } from 'platejs/migrations';
import * as React from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import { editText, openSession, pickFormat } from './external-conversion';
import {
  ConvertedOutput,
  DiagnosticsPanel,
  paneHeader,
  SourcePane,
  statusPill,
  UnconvertedMessage,
} from './external-converter-panes';
import { EXTERNAL_FORMATS, formatLabel } from './external-import-samples';

// Detection cannot tell these apart, so the prompt names them.
const AMBIGUOUS_FORMATS = new Set<ExternalDocumentFormat>([
  'prosemirror',
  'slate',
  'tiptap',
]);

// A narrow pane shows the first word and keeps the full accessible name.
const LOSS_POLICIES = [
  { detail: ' with diagnostics', label: 'Allow', value: 'allow' },
  { detail: ' on loss', label: 'Reject', value: 'reject' },
] as const;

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
  const formatStripRef = React.useRef<HTMLDivElement>(null);
  const { conversion, detected, format, lossPolicy, source, text } = session;
  const ambiguous = conversion.status === 'ambiguous';

  // A linked or detected format can sit past the edge of the phone strip.
  React.useEffect(() => {
    const strip = formatStripRef.current;
    const active = strip?.querySelector<HTMLElement>('[data-state=on]');
    if (!format || !strip || !active) return;

    strip.scrollLeft =
      active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }, [format]);

  return (
    <div data-slot="external-converter">
      <div className="flex flex-col border-b @3xl:flex-row @3xl:flex-wrap @3xl:items-center">
        <ToggleGroup
          aria-label="Source format"
          className="relative no-scrollbar w-full flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain rounded-none px-3 py-2 @3xl:w-fit"
          onValueChange={(value) => {
            const next = EXTERNAL_FORMATS.find(
              (entry) => entry.format === value
            );
            if (next) setSession(pickFormat(session, next.format));
          }}
          ref={formatStripRef}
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
        <div
          className="px-3 text-xs not-empty:pb-2 @3xl:ps-0 @3xl:not-empty:py-2"
          role="status"
        >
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

      <div className="grid @3xl:h-[min(50rem,calc(100dvh-8rem))] @3xl:min-h-[26rem] @3xl:grid-cols-[minmax(18rem,34%)_minmax(0,1fr)]">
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
          className="h-[max(30rem,calc(100dvh-21.25rem))] min-h-0 min-w-0 gap-0 border-t @xl:h-[max(30rem,calc(100dvh-24.25rem))] @3xl:h-auto @3xl:border-s @3xl:border-t-0"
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
              {LOSS_POLICIES.map(({ detail, label, value }) => (
                <ToggleGroupItem
                  className="h-6.5 gap-0 rounded-md border border-transparent px-2 text-xs whitespace-pre text-muted-foreground hover:bg-transparent data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm dark:data-[state=on]:border-input dark:data-[state=on]:bg-input/30"
                  key={value}
                  value={value}
                >
                  {label}
                  <span className="@max-lg:sr-only">{detail}</span>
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
