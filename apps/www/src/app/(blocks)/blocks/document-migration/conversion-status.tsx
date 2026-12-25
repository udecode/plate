import { CheckIcon, CircleAlertIcon, TriangleAlertIcon } from 'lucide-react';
import type {
  ExternalDocumentFormat,
  ImportDiagnostic,
} from 'platejs/migrations';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import type { Conversion } from './external-conversion';
import { formatLabel } from './external-import-samples';

export const statusPill =
  'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium tabular-nums data-[tone=amber]:border-amber-500/30 data-[tone=amber]:bg-amber-500/10 data-[tone=amber]:text-amber-800 data-[tone=emerald]:border-emerald-500/30 data-[tone=emerald]:bg-emerald-500/10 data-[tone=emerald]:text-emerald-700 data-[tone=red]:border-red-500/30 data-[tone=red]:bg-red-500/10 data-[tone=red]:text-red-700 dark:data-[tone=amber]:text-amber-300 dark:data-[tone=emerald]:text-emerald-400 dark:data-[tone=red]:text-red-300 [&>svg]:size-3.5';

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
              className="mt-2.5 text-foreground pointer-coarse:h-9"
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
