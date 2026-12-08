'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ImageIcon,
  LockIcon,
  TableIcon,
} from 'lucide-react';
import { ImagePlugin } from 'platejs/media/react';
import {
  type EditorElementProps,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import {
  buildDocumentSafeCsv,
  createPhotoUrlStore,
  createSamplePhotoSvg,
  DEFAULT_VISION_ENDPOINT,
  DEFAULT_VISION_MODEL,
  extractFromDroppedFile,
  type PhotoExtraction,
  type PhotoKind,
  readImageAspectRatio,
  SAMPLE_PHOTO_ORDER,
  SAMPLE_PHOTOS,
  streamPhotoTableExtraction,
} from '@/previews/screenshot-to-table/screenshot-to-table-engine';
import { ImageElement } from '@/registry/components/editor/media-image';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

const SAMPLE_MIME = 'application/x-sample-photo';
const DONE_LINGER_MS = 1600;
const NOTICE_MS = 4200;

type ScanState = Readonly<{
  done: boolean;
  imageId: string;
  rowCount: number;
  tableId: string;
  total: number;
}>;

const isPhotoKind = (value: string): value is PhotoKind =>
  value in SAMPLE_PHOTOS;

function useScreenshotToTableController() {
  const editor = useEditor();
  const [scan, setScan] = React.useState<ScanState | null>(null);
  const [lastTableId, setLastTableId] = React.useState<string | null>(null);
  const [reading, setReading] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const [vision, setVision] = React.useState({
    apiKey: '',
    enabled: false,
    endpoint: DEFAULT_VISION_ENDPOINT,
    model: DEFAULT_VISION_MODEL,
  });
  const urlsRef = React.useRef<ReturnType<typeof createPhotoUrlStore> | null>(
    null
  );
  const cancelStreamRef = React.useRef<(() => void) | null>(null);
  const lingerRef = React.useRef<number | null>(null);
  const noticeTimerRef = React.useRef<number | null>(null);
  const requestRef = React.useRef(0);

  const urls = () => {
    urlsRef.current ??= createPhotoUrlStore();

    return urlsRef.current;
  };

  const stopStream = React.useCallback(() => {
    cancelStreamRef.current?.();
    cancelStreamRef.current = null;
    if (lingerRef.current !== null) window.clearTimeout(lingerRef.current);
    lingerRef.current = null;
  }, []);

  const showNotice = React.useCallback((message: string | null) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice(message);
    noticeTimerRef.current = message
      ? window.setTimeout(() => setNotice(null), NOTICE_MS)
      : null;
  }, []);

  React.useEffect(
    () => () => {
      stopStream();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      urlsRef.current?.revokeAll();
      urlsRef.current = null;
    },
    [stopStream]
  );

  const run = (extraction: Omit<PhotoExtraction, 'imageId' | 'tableId'>) => {
    stopStream();

    const key = `${Date.now().toString(36)}-${requestRef.current}`;
    const imageId = `photo-${key}`;
    const tableId = `ledger-${key}`;

    setLastTableId(tableId);
    cancelStreamRef.current = streamPhotoTableExtraction(
      editor,
      { ...extraction, imageId, tableId },
      {
        onProgress: (progress) => {
          setScan({ ...progress, imageId, tableId });
          if (!progress.done) return;
          cancelStreamRef.current = null;
          lingerRef.current = window.setTimeout(() => {
            lingerRef.current = null;
            setScan((current) =>
              current?.imageId === imageId ? null : current
            );
          }, DONE_LINGER_MS);
        },
      }
    );
  };

  const extractSample = (id: PhotoKind) => {
    requestRef.current += 1;
    showNotice(null);
    setReading(false);
    run({
      alt: SAMPLE_PHOTOS[id].alt,
      table: SAMPLE_PHOTOS[id].table,
      url: urls().sample(id),
      width: id === 'whiteboard' ? 196 : 124,
    });
  };

  const extractFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      showNotice('Drop an image file to extract a table.');

      return;
    }

    requestRef.current += 1;

    const request = requestRef.current;
    const url = urls().create(file);

    showNotice(null);
    setReading(true);

    const aspectRatio = await readImageAspectRatio(url);
    const result = await extractFromDroppedFile(file, {
      aspectRatio,
      vision: vision.enabled ? vision : null,
    });

    if (request !== requestRef.current) return;

    setReading(false);
    showNotice(result.notice);
    run({
      alt: `Photo: ${result.table.title}`,
      table: result.table,
      url,
      width: aspectRatio !== null && aspectRatio > 1.15 ? 196 : 124,
    });
  };

  return {
    dragActive,
    extractFile,
    extractSample,
    lastTableId,
    notice,
    reading,
    scan,
    setDragActive,
    setVision,
    vision,
  };
}

const ScreenshotToTableContext = React.createContext<ReturnType<
  typeof useScreenshotToTableController
> | null>(null);

const useScreenshotToTable = () => {
  const context = React.useContext(ScreenshotToTableContext);

  if (!context) {
    throw new Error('Wrap screenshot UI in <ScreenshotToTableProvider>.');
  }

  return context;
};

/** Coordinates photo drops, the streaming scan, vision settings and the CSV report. */
export function ScreenshotToTableProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const value = useScreenshotToTableController();

  return (
    <ScreenshotToTableContext value={value}>
      {children}
    </ScreenshotToTableContext>
  );
}

const SCAN_KEYFRAMES =
  '@keyframes screenshot-scan-sweep{0%{transform:translateY(0)}100%{transform:translateY(400%)}}';

function ScanOverlay({
  scan,
  target,
}: {
  scan: ScanState;
  target: HTMLElement;
}) {
  const label = scan.done
    ? `${scan.total} rows`
    : scan.rowCount === 0
      ? 'Scanning…'
      : `Row ${Math.min(scan.rowCount + 1, scan.total)}/${scan.total}…`;

  return createPortal(
    <div
      aria-hidden="true"
      className="group pointer-events-none absolute inset-0 overflow-hidden rounded-sm"
      data-slot="screenshot-scan"
      data-state={scan.done ? 'done' : 'scanning'}
    >
      <style>{SCAN_KEYFRAMES}</style>
      <div className="absolute inset-0 rounded-sm bg-emerald-400/5 ring-2 ring-emerald-400/70 transition-opacity duration-700 ring-inset group-data-[state=done]:opacity-0 motion-reduce:animate-pulse dark:ring-emerald-300/70" />
      <div className="absolute inset-x-0 -top-1/3 h-1/3 animate-[screenshot-scan-sweep_1.5s_cubic-bezier(0.45,0,0.55,1)_infinite] border-b-2 border-sky-300 bg-linear-to-b from-transparent via-emerald-400/20 to-sky-400/45 shadow-[0_6px_18px_rgb(56_189_248/0.55)] transition-opacity duration-500 group-data-[state=done]:opacity-0 motion-reduce:hidden" />
      <span className="absolute top-1.5 left-1.5 inline-flex max-w-[calc(100%-0.75rem)] items-center gap-1 truncate rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium whitespace-nowrap text-white shadow-sm backdrop-blur-sm transition-opacity duration-700 group-data-[state=done]:opacity-0 group-data-[state=done]:delay-700">
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-400 group-data-[state=scanning]:animate-pulse" />
        <span className="truncate">{label}</span>
      </span>
    </div>,
    target
  );
}

function ScreenshotImageElement(props: EditorElementProps<typeof ImagePlugin>) {
  const context = React.useContext(ScreenshotToTableContext);
  const imageId = props.element.id;
  const scan =
    imageId && context?.scan?.imageId === imageId ? context.scan : null;
  const [inkBox, setInkBox] = React.useState<HTMLElement | null>(null);
  const attachRoot = React.useCallback((root: HTMLDivElement | null) => {
    setInkBox(root?.querySelector<HTMLElement>('[data-ink-box]') ?? null);
  }, []);

  return (
    <>
      <ImageElement
        {...props}
        attributes={{
          ...props.attributes,
          className: '[&_[data-ink-box]]:relative',
          'data-scan-state': scan ? (scan.done ? 'done' : 'scanning') : 'idle',
        }}
        ref={attachRoot}
      />
      {scan && inkBox && <ScanOverlay scan={scan} target={inkBox} />}
    </>
  );
}

/** Image block with the optical scan sweep shown while its table streams in. */
export const ScreenshotToTableKit = [
  ImagePlugin.configure({ component: ScreenshotImageElement }),
];

const pickImageFile = (files: FileList | null | undefined) =>
  [...(files ?? [])].find((file) => file.type.startsWith('image/'));

/** Drop, paste and drag-over handling around the editor frame. */
export function ScreenshotDropSurface({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const shot = useScreenshotToTable();
  const internalDragRef = React.useRef(false);

  const acceptsDrag = (dataTransfer: DataTransfer) =>
    dataTransfer.types.includes(SAMPLE_MIME) ||
    (!internalDragRef.current && dataTransfer.types.includes('Files'));

  return (
    <div
      className={cn('relative min-h-0 min-w-0 flex-1', className)}
      data-slot="screenshot-drop-surface"
      data-state={shot.dragActive ? 'drag-over' : 'idle'}
      onDragEndCapture={() => {
        internalDragRef.current = false;
      }}
      onDragLeaveCapture={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          shot.setDragActive(false);
        }
      }}
      onDragOverCapture={(event) => {
        if (!acceptsDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
        if (!shot.dragActive) shot.setDragActive(true);
      }}
      onDragStartCapture={() => {
        internalDragRef.current = true;
      }}
      onDropCapture={(event) => {
        if (!acceptsDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        internalDragRef.current = false;
        shot.setDragActive(false);

        const sample = event.dataTransfer.getData(SAMPLE_MIME);

        if (isPhotoKind(sample)) {
          shot.extractSample(sample);

          return;
        }

        const file = pickImageFile(event.dataTransfer.files);

        if (file) void shot.extractFile(file);
      }}
      onPasteCapture={(event) => {
        const file = pickImageFile(event.clipboardData.files);

        if (!file || event.clipboardData.types.includes('text/html')) return;
        event.preventDefault();
        event.stopPropagation();
        void shot.extractFile(
          file.name && file.name !== 'image.png'
            ? file
            : new File([file], 'Pasted screenshot.png', { type: file.type })
        );
      }}
    >
      {children}
      {shot.dragActive && (
        <div
          className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-emerald-500/70 bg-emerald-500/6 backdrop-blur-[1px] sm:inset-4 dark:border-emerald-400/70 dark:bg-emerald-400/8"
          data-slot="screenshot-drop-overlay"
        >
          <span className="inline-flex items-center gap-2 rounded-full bg-background/95 px-4 py-2 text-sm font-medium text-foreground shadow-lg ring-1 ring-border">
            <ImageIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
            Drop photo to extract table
          </span>
        </div>
      )}
    </div>
  );
}

const SAMPLE_THUMBNAILS = Object.fromEntries(
  SAMPLE_PHOTO_ORDER.map((id) => [
    id,
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(createSamplePhotoSvg(id))}`,
  ])
);

/** Floating tray of sample photos: click one, or drag it onto the page. */
export function ScreenshotSampleDock({ className }: { className?: string }) {
  const shot = useScreenshotToTable();
  const cue = shot.reading
    ? 'Reading photo…'
    : (shot.notice ??
      (shot.lastTableId ? null : 'Drag a photo onto the page, or tap one'));

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col items-center px-3 pb-3 sm:px-6 sm:pb-5',
        className
      )}
      data-slot="screenshot-sample-dock"
      data-state={shot.scan && !shot.scan.done ? 'scanning' : 'idle'}
    >
      {cue && (
        <span
          aria-live="polite"
          className="mb-2 max-w-full truncate rounded-full bg-foreground/90 px-3 py-1 text-xs font-medium text-background shadow-sm"
          data-slot="screenshot-cue"
          role="status"
        >
          {cue}
        </span>
      )}
      <div className="pointer-events-auto flex w-full max-w-xl items-center gap-1.5 rounded-2xl border border-border/80 bg-background/95 p-1.5 shadow-lg backdrop-blur-md sm:gap-2 sm:p-2">
        {SAMPLE_PHOTO_ORDER.map((id) => {
          const sample = SAMPLE_PHOTOS[id];

          return (
            <button
              aria-label={`Extract table from ${sample.label}`}
              className="group/card flex min-w-0 flex-1 cursor-grab items-center gap-1.5 rounded-xl p-1 text-start transition-[transform,background-color] duration-200 hover:-translate-y-0.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none active:cursor-grabbing motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:gap-2.5"
              data-slot="screenshot-sample"
              data-state={id}
              draggable
              key={id}
              onClick={() => shot.extractSample(id)}
              onDragStart={(event) => {
                event.dataTransfer.setData(SAMPLE_MIME, id);
                event.dataTransfer.effectAllowed = 'copy';
              }}
              type="button"
            >
              {/* oxlint-disable-next-line nextjs/no-img-element -- inline SVG artwork thumbnail, nothing to optimize */}
              <img
                alt=""
                className="size-7 shrink-0 rounded-md object-cover shadow-sm ring-1 ring-black/10 transition-transform duration-200 group-hover/card:-rotate-2 group-hover/card:shadow-md motion-reduce:group-hover/card:rotate-0 sm:size-11 sm:rounded-lg dark:ring-white/10"
                draggable={false}
                height={44}
                src={SAMPLE_THUMBNAILS[id]}
                width={44}
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[11px] font-semibold text-foreground sm:text-xs">
                  {sample.label}
                </span>
                <span className="hidden truncate text-[11px] text-muted-foreground sm:block">
                  {sample.place}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Toolbar button that opens the file picker for any local photo. */
export function ScreenshotAddPhotoButton() {
  const shot = useScreenshotToTable();
  const inputRef = React.useRef<HTMLInputElement>(null);

  return (
    <>
      <ToolbarButton
        aria-label="Add photo"
        className="gap-1.5 px-2 text-xs font-medium"
        disabled={shot.reading}
        onClick={() => inputRef.current?.click()}
        tooltip="Add a receipt or whiteboard photo"
      >
        <ImageIcon className="size-4" />
        <span className="hidden sm:inline">Add photo</span>
      </ToolbarButton>
      <input
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = pickImageFile(event.target.files);

          event.target.value = '';
          if (file) void shot.extractFile(file);
        }}
        ref={inputRef}
        tabIndex={-1}
        type="file"
      />
    </>
  );
}

/** Toolbar popover with the OWASP-safe CSV of the latest extracted table. */
export function ScreenshotCsvPopover() {
  const shot = useScreenshotToTable();
  const [copied, setCopied] = React.useState(false);
  const tableId = shot.lastTableId;
  const report = useEditorSelector(
    (editor) => buildDocumentSafeCsv(editor, tableId),
    {
      dependsOn: ['text', 'structure', 'properties'],
      equalityFn: (next, previous) => next?.csv === previous?.csv,
    }
  );
  const neutralized = report?.neutralizedCells ?? [];

  const download = () => {
    if (!report) return;

    const url = URL.createObjectURL(
      new Blob([`\uFEFF${report.csv}`], { type: 'text/csv;charset=utf-8' })
    );
    const anchor = document.createElement('a');

    anchor.href = url;
    anchor.download = report.fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const copy = () => {
    if (!report) return;
    void navigator.clipboard
      ?.writeText(report.csv)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => {});
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolbarButton
          aria-label="Export CSV"
          className="gap-1.5 px-2 text-xs font-medium"
          disabled={!report}
        >
          {neutralized.length > 0 ? (
            <LockIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <TableIcon className="size-4" />
          )}
          <span className="hidden sm:inline">CSV</span>
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-3 p-3 text-xs"
        data-slot="screenshot-csv"
      >
        {report && (
          <>
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-sm font-medium">
                  {report.title}
                </span>
                <span className="text-muted-foreground">
                  {report.rowCount} rows · totals included
                </span>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 font-medium text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
                <LockIcon className="size-3" />
                OWASP CSV-safe
              </span>
            </div>
            {neutralized.length > 0 && (
              <div
                className="flex flex-col gap-1.5"
                data-slot="screenshot-csv-neutralized"
              >
                <span className="text-muted-foreground">
                  {neutralized.length} formula-lead{' '}
                  {neutralized.length === 1 ? 'cell' : 'cells'} neutralized
                </span>
                <div className="flex flex-wrap gap-1">
                  {neutralized.map((cell, index) => (
                    <code
                      className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]"
                      key={`${index}-${cell.original}`}
                      title={`${cell.original} → ${cell.safe}`}
                    >
                      {cell.safe}
                    </code>
                  ))}
                </div>
              </div>
            )}
            <pre className="max-h-44 overflow-auto rounded-md border bg-muted/50 p-2 font-mono text-[11px] leading-relaxed whitespace-pre">
              {report.csv.replaceAll('\r\n', '\n')}
            </pre>
            <div className="flex gap-2">
              <Button
                className="flex-1"
                onClick={download}
                size="sm"
                variant="default"
              >
                <DownloadIcon className="size-3.5" />
                Download .csv
              </Button>
              <Button
                className="flex-1"
                onClick={copy}
                size="sm"
                variant="outline"
              >
                {copied ? (
                  <CheckIcon className="size-3.5" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                {copied ? 'Copied' : 'Copy CSV'}
              </Button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Toolbar popover switching between offline reading and a bring-your-own-key vision model. */
export function ScreenshotVisionPopover() {
  const shot = useScreenshotToTable();
  const switchId = React.useId();
  const fieldId = React.useId();
  const { vision } = shot;
  const field = (key: 'apiKey' | 'endpoint' | 'model', value: string) =>
    shot.setVision((current) => ({ ...current, [key]: value }));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolbarButton
          aria-label="Photo reader"
          className="gap-1.5 px-2 text-xs font-medium"
        >
          <PlateAiIcon className="size-3.5" />
          <span className="hidden sm:inline">
            {vision.enabled && vision.apiKey ? 'Vision' : 'Offline'}
          </span>
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[min(20rem,calc(100vw-1.5rem))] flex-col gap-3 p-3 text-xs"
        data-slot="screenshot-vision"
      >
        <div className="flex items-start gap-2">
          <span
            className={cn(
              'mt-1 size-2 shrink-0 rounded-full',
              vision.enabled ? 'bg-sky-500' : 'bg-emerald-500'
            )}
          />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {vision.enabled ? 'Vision model' : 'Offline reader'}
            </span>
            <span className="text-muted-foreground">
              {vision.enabled
                ? 'Photos go straight from this tab to your endpoint. The key lives in memory only.'
                : 'Reads photos in this tab. No server, no API key.'}
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <label className="font-medium" htmlFor={switchId}>
            Use a vision model
          </label>
          <Switch
            checked={vision.enabled}
            id={switchId}
            onCheckedChange={(enabled) =>
              shot.setVision((current) => ({ ...current, enabled }))
            }
          />
        </div>
        {vision.enabled && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-1">
              <label
                className="text-muted-foreground"
                htmlFor={`${fieldId}-endpoint`}
              >
                Endpoint
              </label>
              <Input
                id={`${fieldId}-endpoint`}
                className="h-8 text-xs"
                onChange={(event) => field('endpoint', event.target.value)}
                spellCheck={false}
                value={vision.endpoint}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                className="text-muted-foreground"
                htmlFor={`${fieldId}-model`}
              >
                Model
              </label>
              <Input
                id={`${fieldId}-model`}
                className="h-8 text-xs"
                onChange={(event) => field('model', event.target.value)}
                spellCheck={false}
                value={vision.model}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                className="text-muted-foreground"
                htmlFor={`${fieldId}-apiKey`}
              >
                API key
              </label>
              <Input
                id={`${fieldId}-apiKey`}
                autoComplete="off"
                className="h-8 text-xs"
                onChange={(event) => field('apiKey', event.target.value)}
                placeholder="sk-…"
                spellCheck={false}
                type="password"
                value={vision.apiKey}
              />
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
