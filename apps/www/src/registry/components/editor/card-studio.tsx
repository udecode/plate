'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleIcon,
  DownloadIcon,
  EraserIcon,
  FileUpIcon,
  FrameIcon,
  ImageIcon,
  LockIcon,
  MicIcon,
  PenToolIcon,
  PlaneIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditorView,
  ElementApi,
  NodeApi,
  type Path,
  type Point,
  type Value,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  type Editor as PlateEditor,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  buildPrintReadyPdf,
  CARD_FORMATS,
  type CardFormatId,
  type CardFormatSpec,
  type CardView,
  COVER_STICKERS,
  COVER_THEMES,
  type CoverStickerId,
  type CoverThemeId,
  type CoverThemeSpec,
  DEFAULT_COVER_SUBTITLE,
  DEFAULT_COVER_TITLE,
  DEFAULT_LETTER_BODY,
  DEFAULT_LETTER_CLOSING,
  DEFAULT_LETTER_SALUTATION,
  FULFILLMENT_RAILS,
  type FulfillmentRailId,
  type FulfillmentRailSpec,
  getBatchRecipient,
  getToneTargetBody,
  type GroupSigner,
  type InkPoint,
  type InkStroke,
  LETTER_TONES,
  type LetterFontId,
  type LetterToneId,
  parseRecipientCsv,
  type RecipientRecord,
  resolveMergeTemplate,
  SEEDED_GROUP_SIGNERS,
  serializeRecipientsCsv,
  SPOT_INK_OPTIONS,
  SPOT_INKS,
  type SpotInkId,
  type SpotInkSpec,
  strokesToSvgPath,
  TOTAL_BATCH_RECIPIENTS,
  VOICE_TAKES,
  type VoiceTakeSpec,
  computeWordDiffOps,
} from '@/registry/components/editor/card-studio-engine';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

/**
 * Inline red strike / green insert rendering for AI tone, language and voice
 * rewrites. Paper stays light in dark mode, so the diff colors stay light too.
 */
export const CardStudioLetterKit = [
  AuthoredReactPlugin.configure(() => ({
    render: {
      contentAttributes: {
        // Tailwind only sees literal class strings, so each selector is spelled out.
        className: [
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/12',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
          '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/70',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/14',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800',
          '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-2px_0_var(--color-emerald-500)]',
        ].join(' '),
      },
    },
  })),
];

const LETTER_AUTHOR_ID = 'card-studio-ai';
const LETTER_CHANGE_ID = 'card-studio-rewrite';

const EASE_PAPER = 'ease-[cubic-bezier(0.22,1,0.36,1)]';
const PAPER = '#fbf8f1';
const PAPER_BACK = '#f6f1e7';
const INK = '#2b2622';
const HAND_FONT =
  '"Bradley Hand", "Segoe Print", "Snell Roundhand", "Apple Chancery", cursive';
const SERIF_FONT =
  '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, ui-serif, serif';
const TYPE_FONT =
  '"American Typewriter", "Courier Prime", "Courier New", ui-monospace, monospace';

const VIEW_OPTIONS = [
  { id: 'cover', label: 'Cover', short: 'Cover' },
  { id: 'inside', label: 'Inside', short: 'Inside' },
  { id: 'back', label: 'Back & Mail', short: 'Back' },
] as const;

const FONT_OPTIONS = [
  {
    className: 'text-[17px] leading-[1.5]',
    family: HAND_FONT,
    id: 'handwriting',
    label: 'Handwriting',
  },
  {
    className: 'text-[14.5px] leading-[1.65]',
    family: SERIF_FONT,
    id: 'editorial',
    label: 'Editorial',
  },
  {
    className: 'text-[13px] leading-[1.7]',
    family: TYPE_FONT,
    id: 'typewriter',
    label: 'Typewriter',
  },
] as const;

const INK_COLORS = [
  { label: 'Midnight', value: '#1f2a44' },
  { label: 'Fountain Blue', value: '#1d4ed8' },
  { label: 'Terracotta', value: '#b4532a' },
  { label: 'Forest', value: '#2f5d43' },
] as const;

function renderStickerIcon(id: CoverStickerId): React.ReactNode {
  if (id === 'airmail') return <PlaneIcon />;
  if (id === 'postmark') return <CircleIcon />;
  if (id === 'star') return <PlateAiIcon />;

  return <PenToolIcon />;
}

const REWRITE_TONES = LETTER_TONES.filter((tone) => tone.id !== 'original');
const SORA = SEEDED_GROUP_SIGNERS.find((signer) => !signer.signed);
const TEAM_SIGNERS = SEEDED_GROUP_SIGNERS.filter((signer) => signer.signed);

const CARD_LAYOUT = {
  flat: { footprint: 'left-0 w-(--panel-w)', shift: '[--card-shift:0px]' },
  letter: {
    footprint:
      'left-0 w-(--panel-w) md:left-[calc(var(--panel-w)*-1)] md:w-[calc(var(--panel-w)*2)]',
    shift: '[--card-shift:0px] md:[--card-shift:calc(var(--panel-w)/2)]',
  },
  signers: {
    footprint:
      'left-[calc(var(--panel-w)*-1)] w-(--panel-w) md:w-[calc(var(--panel-w)*2)]',
    shift:
      '[--card-shift:var(--panel-w)] md:[--card-shift:calc(var(--panel-w)/2)]',
  },
} as const;

const SUN_RAYS = Array.from({ length: 17 }, (_, index) => {
  const angle = ((196 + index * 9.25) * Math.PI) / 180;
  const outer = index % 2 === 0 ? 66 : 60;

  return {
    id: `ray-${index}`,
    x1: (100 + Math.cos(angle) * 53).toFixed(2),
    x2: (100 + Math.cos(angle) * outer).toFixed(2),
    y1: (112 + Math.sin(angle) * 53).toFixed(2),
    y2: (112 + Math.sin(angle) * outer).toFixed(2),
  };
});

const rgb = ([r, g, b]: readonly [number, number, number]) =>
  `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;

const padBatch = (value: number) => String(value).padStart(3, '0');

const toLetterValue = (text: string): Value =>
  text.split(/\n{2,}/u).map((paragraph, index) => ({
    children: [{ text: paragraph }],
    id: `letter-p${index}`,
    type: 'paragraph',
  }));

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Turns a merged letter back into its `{{token}}` template for this recipient. */
function unmergeLetter(text: string, recipient: RecipientRecord) {
  const fields = [
    [recipient.psNote, '{{ps_note}}'],
    [recipient.milestone, '{{milestone}}'],
    [recipient.company, '{{company}}'],
    [recipient.firstName, '{{first_name}}'],
  ]
    .filter(([value]) => value.length > 1)
    .sort((a, b) => b[0].length - a[0].length);

  return fields.reduce(
    (result, [value, token]) => result.replaceAll(value, token),
    text
  );
}

type LetterParagraph = { index: number; text: string };

function readLetterParagraphs(editor: PlateEditor) {
  const raw = editor.read.value();
  const projected = projectAuthoredDocument(raw, {
    editor,
    projection: 'accepted',
  });
  const resolved = projected.ok ? projected.document : raw;
  const children = Array.isArray(resolved) ? resolved : resolved.children;
  const paragraphs: LetterParagraph[] = [];

  children.forEach((node, index) => {
    if (!ElementApi.isElement(node)) return;

    const text = NodeApi.string(node);

    if (text.trim()) paragraphs.push({ index, text });
  });

  return paragraphs;
}

type LetterHunk = {
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
};

function buildLetterHunks(before: string, after: string) {
  const hunks: LetterHunk[] = [];
  let offset = 0;
  let open: LetterHunk | null = null;

  for (const segment of computeWordDiffOps(before, after)) {
    if (segment.kind === 'equal') {
      if (open) hunks.push(open);
      open = null;
      offset += segment.text.length;
      continue;
    }

    const base: LetterHunk = open ?? {
      deleteText: '',
      end: offset,
      insertText: '',
      start: offset,
    };

    if (segment.kind === 'delete') {
      open = {
        ...base,
        deleteText: base.deleteText + segment.text,
        end: base.end + segment.text.length,
      };
      offset += segment.text.length;
    } else {
      open = { ...base, insertText: base.insertText + segment.text };
    }
  }

  if (open) hunks.push(open);

  return hunks;
}

/**
 * Replaces any pending studio rewrite with a fresh tracked suggestion that
 * turns the accepted letter into `targetText`, word by word.
 */
function proposeLetterRewrite(
  editor: PlateEditor,
  targetText: string,
  reason: string
) {
  const current = readLetterParagraphs(editor);
  const target = targetText.split(/\n{2,}/u);
  const last = current.length - 1;
  const plans = current
    .map((paragraph, position) => ({
      hunks: buildLetterHunks(
        paragraph.text,
        position === last
          ? target.slice(position).join(' ')
          : (target[position] ?? '')
      ),
      index: paragraph.index,
    }))
    .filter((plan) => plan.hunks.length > 0);
  const existing = editor.plugin(AuthoredPlugin).read.change(LETTER_CHANGE_ID);

  if (plans.length === 0) return false;

  createEditorView(editor, { authorId: LETTER_AUTHOR_ID }).update((tx) => {
    tx.history.newBatch();

    if (existing) tx.plugin(AuthoredPlugin).withdraw([existing]);

    tx.plugin(AuthoredPlugin).propose({
      changeId: LETTER_CHANGE_ID,
      data: { reason },
    });

    for (const plan of plans) {
      // End to start, so earlier offsets in the block stay exact.
      for (const hunk of [...plan.hunks].reverse()) {
        const value = tx.value();
        const children = Array.isArray(value) ? value : value.children;
        const block = children[plan.index];

        if (!block || !ElementApi.isElement(block)) continue;

        const pointAt = (offset: number) => {
          let remaining = offset;
          let lastPoint: Point | null = null;

          for (const [leaf, relPath] of NodeApi.texts(block)) {
            const path: Path = [plan.index, ...relPath];

            if (remaining <= leaf.text.length) {
              return { offset: remaining, path };
            }

            remaining -= leaf.text.length;
            lastPoint = { offset: leaf.text.length, path };
          }

          return lastPoint;
        };
        const anchor = pointAt(hunk.start);
        const focus = pointAt(hunk.end);

        if (!anchor || !focus) continue;
        if (hunk.deleteText) tx.text.delete({ at: { anchor, focus } });
        if (hunk.insertText) tx.text.insert(hunk.insertText, { at: anchor });
      }
    }
  });

  return true;
}

function decideLetterRewrite(editor: PlateEditor, action: 'accept' | 'reject') {
  const change = editor.plugin(AuthoredPlugin).read.change(LETTER_CHANGE_ID);

  if (!change) return;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [change] }]);
  });
}

/** Physical card studio: 3D folding card, live mail merge and print-ready PDF. */
export function CardStudioWorkspace({ className }: { className?: string }) {
  const [view, setView] = React.useState<CardView>('cover');
  const [insidePanel, setInsidePanel] = React.useState<'letter' | 'signers'>(
    'letter'
  );
  const [themeId, setThemeId] = React.useState<CoverThemeId>('botanical');
  const [stickers, setStickers] = React.useState<CoverStickerId[]>([
    'wax',
    'postmark',
  ]);
  const [coverTitle, setCoverTitle] = React.useState(DEFAULT_COVER_TITLE);
  const [coverSubtitle, setCoverSubtitle] = React.useState(
    DEFAULT_COVER_SUBTITLE
  );
  const [photoUrl, setPhotoUrl] = React.useState<string | null>(null);
  const photoUrlRef = React.useRef<string | null>(null);
  const [showBleed, setShowBleed] = React.useState(false);
  const [formatId, setFormatId] = React.useState<CardFormatId>('5x7');
  const [railId, setRailId] = React.useState<FulfillmentRailId>('iridesse');
  const [spotInkId, setSpotInkId] = React.useState<SpotInkId>('gold');
  const [recipientIndex, setRecipientIndex] = React.useState(0);
  const [customRows, setCustomRows] = React.useState<RecipientRecord[] | null>(
    null
  );
  const [batchVersion, setBatchVersion] = React.useState(0);
  const [bodyMode, setBodyMode] = React.useState<'merged' | 'template'>(
    'merged'
  );
  const [seedTemplate, setSeedTemplate] = React.useState(DEFAULT_LETTER_BODY);
  const templateRef = React.useRef(DEFAULT_LETTER_BODY);
  const handleTemplateChange = React.useCallback((next: string) => {
    templateRef.current = next;
  }, []);
  const syncSeedTemplate = React.useCallback(() => {
    setSeedTemplate(templateRef.current);
  }, []);
  const [fontId, setFontId] = React.useState<LetterFontId>('handwriting');
  const [soraSigned, setSoraSigned] = React.useState(false);
  const [userStrokes, setUserStrokes] = React.useState<InkStroke[]>([]);
  const [inkColor, setInkColor] = React.useState<string>(INK_COLORS[0].value);
  const [exportBadge, setExportBadge] = React.useState<{
    filename: string;
    label: string;
  } | null>(null);
  const [settledInside, setSettledInside] = React.useState(false);

  const changeView = React.useCallback((next: CardView) => {
    setSettledInside(false);
    setView(next);
  }, []);

  React.useEffect(() => {
    if (view !== 'inside') return undefined;

    const timer = window.setTimeout(() => setSettledInside(true), 720);

    return () => window.clearTimeout(timer);
  }, [view]);

  const theme = COVER_THEMES[themeId];
  const format = CARD_FORMATS[formatId];
  const rail = FULFILLMENT_RAILS[railId];
  const spotInk = SPOT_INKS[spotInkId];
  const total = customRows?.length ?? TOTAL_BATCH_RECIPIENTS;
  const recipient = React.useMemo(
    () => getBatchRecipient(recipientIndex, customRows ?? undefined),
    [recipientIndex, customRows]
  );
  const editorKey = `${batchVersion}-${recipientIndex}-${bodyMode}`;

  const editor = useCreateEditor(
    {
      initialValue: toLetterValue(
        bodyMode === 'template'
          ? seedTemplate
          : resolveMergeTemplate(seedTemplate, recipient)
      ),
      plugins: [...BasicBlocksKit, ...BasicMarksKit, ...CardStudioLetterKit],
      userId: 'studio',
    },
    [batchVersion, recipientIndex, bodyMode]
  );

  const markSoraSigned = React.useCallback(() => setSoraSigned(true), []);

  React.useEffect(() => {
    if (!exportBadge) return undefined;

    const timer = window.setTimeout(() => setExportBadge(null), 5000);

    return () => window.clearTimeout(timer);
  }, [exportBadge]);

  React.useEffect(
    () => () => {
      if (photoUrlRef.current) URL.revokeObjectURL(photoUrlRef.current);
    },
    []
  );

  const stepRecipient = (delta: number) => {
    syncSeedTemplate();
    setRecipientIndex((current) => (current + delta + total) % total);
  };

  const jumpRecipient = (index: number) => {
    syncSeedTemplate();
    setRecipientIndex(index);
  };

  const changeBodyMode = (next: 'merged' | 'template') => {
    syncSeedTemplate();
    setBodyMode(next);
  };

  const loadRows = (rows: RecipientRecord[] | null) => {
    syncSeedTemplate();
    setCustomRows(rows);
    setRecipientIndex(0);
    setBatchVersion((current) => current + 1);
  };

  const changePhoto = (file: File | undefined) => {
    if (!file) return;
    if (photoUrlRef.current) URL.revokeObjectURL(photoUrlRef.current);

    const url = URL.createObjectURL(file);

    photoUrlRef.current = url;
    setPhotoUrl(url);
  };

  const exportPdf = () => {
    const { bytes, summary } = buildPrintReadyPdf({
      coverSubtitle,
      coverTheme: themeId,
      coverTitle,
      format: formatId,
      includeBleedAndMarks: showBleed,
      letterBody: templateRef.current,
      letterClosing: DEFAULT_LETTER_CLOSING,
      letterSalutation: DEFAULT_LETTER_SALUTATION,
      rail: railId,
      recipient,
      signers: SEEDED_GROUP_SIGNERS.map((signer) =>
        signer === SORA ? { ...signer, signed: soraSigned } : signer
      ),
      spotInk: spotInkId,
      stickers,
      totalRecipients: total,
      userStrokes,
    });

    downloadBlob(
      new Blob([bytes.slice()], { type: 'application/pdf' }),
      summary.filename
    );
    setExportBadge({
      filename: summary.filename,
      label: `${summary.dpi} DPI · ${spotPassLabel(spotInk)} · ${summary.pageCount}p · ${(summary.byteLength / 1024).toFixed(1)} KB`,
    });
  };

  const layout =
    view === 'inside' ? CARD_LAYOUT[insidePanel] : CARD_LAYOUT.flat;
  const panelWidthIn =
    formatId === 'bifold' ? format.trimWidthIn / 2 : format.trimWidthIn;

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-col bg-background text-foreground',
        className
      )}
      data-slot="card-studio"
    >
      <header
        className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-background px-2 sm:gap-2 sm:px-3"
        data-slot="card-studio-bar"
      >
        <div
          aria-label="Card side"
          className="flex shrink-0 items-center rounded-lg bg-muted p-0.5"
          role="group"
        >
          {VIEW_OPTIONS.map((option) => (
            <button
              aria-pressed={view === option.id}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:px-3"
              data-state={view === option.id ? 'active' : 'inactive'}
              key={option.id}
              onClick={() => changeView(option.id)}
              type="button"
            >
              <span className="sm:hidden">{option.short}</span>
              <span className="max-sm:hidden">{option.label}</span>
            </button>
          ))}
        </div>

        <div className="flex min-w-0 flex-1 justify-center">
          <RecipientStepper
            customRows={customRows}
            onJump={jumpRecipient}
            onLoadRows={loadRows}
            onStep={stepRecipient}
            recipient={recipient}
            total={total}
          />
        </div>

        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          <Button
            aria-label="Show bleed and crop marks"
            aria-pressed={showBleed}
            className="data-[state=on]:bg-fuchsia-500/10 data-[state=on]:text-fuchsia-700 max-sm:size-8 max-sm:px-0 dark:data-[state=on]:text-fuchsia-300"
            data-state={showBleed ? 'on' : 'off'}
            onClick={() => setShowBleed((current) => !current)}
            size="sm"
            variant="ghost"
          >
            <FrameIcon />
            <span className="max-sm:hidden">Bleed</span>
          </Button>
          <FormatPopover
            format={format}
            onFormat={setFormatId}
            onRail={setRailId}
            onSpotInk={setSpotInkId}
            rail={rail}
            spotInk={spotInk}
          />
          <Button
            aria-label="Export PDF"
            className="max-sm:size-8 max-sm:px-0"
            onClick={exportPdf}
            size="sm"
          >
            <DownloadIcon />
            <span className="max-sm:hidden">Export PDF</span>
          </Button>
        </div>
      </header>

      <EditorRoot editor={editor}>
        <div
          className="relative flex min-h-0 flex-1 flex-col bg-[#f4f1ea] bg-[radial-gradient(circle,rgb(120_100_70/0.16)_1px,transparent_1px)] bg-size-[18px_18px] [--panel-w:min(340px,calc(100vw_-_48px))] md:[--panel-w:min(380px,calc((100vw_-_140px)/2),calc((100dvh_-_250px)*0.7))] dark:bg-[#111114] dark:bg-[radial-gradient(circle,rgb(255_255_255/0.06)_1px,transparent_1px)]"
          data-slot="card-studio-stage"
          data-view={view}
        >
          {exportBadge && (
            <div
              className="absolute top-3 right-3 z-30 flex animate-in items-center gap-1.5 rounded-full border border-emerald-600/25 bg-background/90 px-3 py-1.5 text-xs shadow-sm backdrop-blur fade-in slide-in-from-top-1"
              data-slot="card-studio-preflight"
              role="status"
              title={exportBadge.filename}
            >
              <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="font-mono tabular-nums">
                {exportBadge.label}
              </span>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-x-clip overflow-y-auto">
            <div className="flex min-h-full flex-col items-center justify-center gap-10 px-4 py-8 lg:flex-row lg:gap-12">
              <div className="flex flex-col items-center gap-5">
                <div
                  className={cn(
                    'relative w-(--panel-w) shrink-0 perspective-[1800px]',
                    layout.shift
                  )}
                  data-slot="card-studio-object"
                  style={{
                    aspectRatio: `${panelWidthIn} / ${format.trimHeightIn}`,
                  }}
                >
                  <div
                    aria-hidden
                    className={cn(
                      'pointer-events-none absolute inset-y-0 transition-[transform,left,width] duration-700',
                      EASE_PAPER,
                      layout.footprint
                    )}
                    style={{ transform: 'translateX(var(--card-shift))' }}
                  >
                    <div className="absolute inset-x-[6%] -bottom-6 h-12 rounded-[50%] bg-black/30 blur-2xl dark:bg-black/80" />
                  </div>

                  <CoverTilt active={view === 'cover'}>
                    <div
                      className={cn(
                        'absolute inset-0 transition-transform duration-700 transform-3d',
                        EASE_PAPER
                      )}
                      data-slot="card-studio-card"
                      data-view={view}
                      style={{
                        transform: `translateX(var(--card-shift)) rotateY(${view === 'back' ? 180 : 0}deg)`,
                      }}
                    >
                      <CardFace
                        className={cn(
                          'transition-opacity duration-300',
                          view === 'inside'
                            ? 'opacity-100'
                            : 'pointer-events-none opacity-0 delay-450',
                          insidePanel === 'signers' &&
                            'max-md:pointer-events-none max-md:opacity-0'
                        )}
                        inert={view !== 'inside'}
                      >
                        <LetterSheet
                          fontId={fontId}
                          key={editorKey}
                          mode={bodyMode}
                          onFont={setFontId}
                          onMode={changeBodyMode}
                          onTemplateChange={handleTemplateChange}
                          recipient={recipient}
                          total={total}
                        />
                      </CardFace>
                      <CardFace back inert={view !== 'back'}>
                        <BackSheet
                          format={format}
                          rail={rail}
                          recipient={recipient}
                          showGuides={showBleed}
                          theme={theme}
                          total={total}
                        />
                      </CardFace>

                      <div
                        className={cn(
                          'absolute inset-0 origin-left transition-transform duration-700',
                          !(settledInside && view === 'inside') &&
                            'transform-3d',
                          EASE_PAPER
                        )}
                        data-slot="card-studio-cover-leaf"
                        style={{
                          transform:
                            settledInside && view === 'inside'
                              ? 'translateX(-100%)'
                              : `rotateY(${view === 'inside' ? -180 : 0}deg) translateZ(2px)`,
                        }}
                      >
                        <CardFace
                          className={cn(
                            'shadow-[1px_1px_0_#e9e2d4,2px_2px_0_#d8cfbe,3px_3px_0_#cbc1ae]',
                            settledInside && view === 'inside' && 'hidden'
                          )}
                          inert={view !== 'cover'}
                        >
                          <CoverSheet
                            onSubtitle={setCoverSubtitle}
                            onTitle={setCoverTitle}
                            photoUrl={photoUrl}
                            recipient={recipient}
                            spotInk={spotInk}
                            stickers={stickers}
                            subtitle={coverSubtitle}
                            theme={theme}
                            title={coverTitle}
                          />
                        </CardFace>
                        <CardFace
                          back={!(settledInside && view === 'inside')}
                          className={cn(
                            'transition-opacity duration-300',
                            view === 'inside'
                              ? 'opacity-100'
                              : 'pointer-events-none opacity-0 delay-450',
                            insidePanel === 'letter' &&
                              'max-md:pointer-events-none max-md:opacity-0'
                          )}
                          inert={view !== 'inside'}
                        >
                          <SignersSheet
                            inkColor={inkColor}
                            onInkColor={setInkColor}
                            onSoraSigned={markSoraSigned}
                            onStrokes={setUserStrokes}
                            soraSigned={soraSigned}
                            strokes={userStrokes}
                          />
                        </CardFace>
                      </div>
                    </div>

                    {showBleed && (
                      <PrintGuides
                        bleedFraction={format.bleedIn / panelWidthIn}
                        className={layout.footprint}
                        safeFraction={format.safeIn / panelWidthIn}
                        showFold={view === 'inside'}
                      />
                    )}
                  </CoverTilt>
                </div>

                {showBleed && (
                  <p className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background/85 px-2.5 py-1 font-mono text-xs text-muted-foreground backdrop-blur">
                    <span className="size-1.5 rounded-full bg-fuchsia-500" />
                    {formatSpecLabel(format)} · 300 DPI ·{' '}
                    {spotPassLabel(spotInk)} · {railShortLabel(rail)}
                  </p>
                )}
              </div>

              {view === 'back' && (
                <EnvelopeSheet
                  rail={rail}
                  recipient={recipient}
                  theme={theme}
                  total={total}
                />
              )}
            </div>
          </div>

          <div className="flex shrink-0 justify-center px-3 pb-3 md:pb-4">
            {view === 'cover' && (
              <StudioDock label="Cover styling">
                <div
                  aria-label="Paper stock"
                  className="flex items-center gap-1.5 px-1"
                  role="radiogroup"
                >
                  {Object.values(COVER_THEMES).map((option) => (
                    <button
                      aria-checked={option.id === themeId}
                      aria-label={option.label}
                      className={cn(
                        'size-6 rounded-full ring-1 ring-black/15 transition-transform hover:scale-110 dark:ring-white/20',
                        option.swatchClass,
                        option.id === themeId &&
                          'ring-2 ring-foreground ring-offset-2 ring-offset-background'
                      )}
                      key={option.id}
                      onClick={() => setThemeId(option.id)}
                      role="radio"
                      title={option.label}
                      type="button"
                    />
                  ))}
                </div>
                <SpotInkPopover onSpotInk={setSpotInkId} spotInk={spotInk} />
                <Separator
                  className="h-5! max-sm:hidden"
                  orientation="vertical"
                />
                <div className="flex items-center">
                  {COVER_STICKERS.map((sticker) => {
                    const active = stickers.includes(sticker.id);

                    return (
                      <Button
                        aria-label={sticker.label}
                        aria-pressed={active}
                        className="text-muted-foreground data-[state=on]:bg-accent data-[state=on]:text-foreground"
                        data-state={active ? 'on' : 'off'}
                        key={sticker.id}
                        onClick={() =>
                          setStickers((current) =>
                            current.includes(sticker.id)
                              ? current.filter((id) => id !== sticker.id)
                              : [...current, sticker.id]
                          )
                        }
                        size="icon-sm"
                        title={sticker.label}
                        variant="ghost"
                      >
                        {renderStickerIcon(sticker.id)}
                      </Button>
                    );
                  })}
                  <Button
                    asChild
                    className="cursor-pointer text-muted-foreground"
                    size="icon-sm"
                    title="Cover photo"
                    variant="ghost"
                  >
                    <label>
                      <ImageIcon />
                      <input
                        accept="image/*"
                        aria-label="Upload cover photo"
                        className="sr-only"
                        onChange={(event) => {
                          changePhoto(event.target.files?.[0]);
                          event.target.value = '';
                        }}
                        type="file"
                      />
                    </label>
                  </Button>
                </div>
                <Button
                  className="rounded-full"
                  onClick={() => changeView('inside')}
                  size="sm"
                >
                  Open inside
                  <ArrowRightIcon />
                </Button>
              </StudioDock>
            )}

            {view === 'inside' && (
              <LetterDock
                insidePanel={insidePanel}
                key={editorKey}
                mode={bodyMode}
                onInsidePanel={setInsidePanel}
                recipient={recipient}
              />
            )}

            {view === 'back' && (
              <StudioDock label="Mailing">
                <Button
                  className="rounded-full"
                  onClick={() => changeView('cover')}
                  size="sm"
                  variant="ghost"
                >
                  <ArrowLeftIcon />
                  Cover
                </Button>
                <span className="px-1 text-xs text-muted-foreground max-sm:hidden">
                  {rail.label} · {rail.postalClearZone}
                </span>
                <Button className="rounded-full" onClick={exportPdf} size="sm">
                  <DownloadIcon />
                  Export PDF
                </Button>
              </StudioDock>
            )}
          </div>
        </div>
      </EditorRoot>
    </div>
  );
}

function formatSpecLabel(format: CardFormatSpec) {
  if (format.id === 'a6') {
    return `${format.trimWidthMm} × ${format.trimHeightMm} mm · ${format.bleedMm} mm bleed`;
  }

  return `${format.trimWidthIn.toFixed(2)}" × ${format.trimHeightIn.toFixed(2)}" · ${format.bleedIn}" bleed`;
}

const railShortLabel = (rail: FulfillmentRailSpec) =>
  rail.id === 'iridesse' ? 'Iridesse' : rail.label;

const spotPassLabel = (spot: SpotInkSpec) =>
  spot.id === 'none' ? 'CMYK' : `${spot.shortLabel} spot`;

const spotChannelLabel = (spot: SpotInkSpec) =>
  spot.id === 'none'
    ? 'CMYK 4-color process'
    : `CMYK + /Separation /${spot.pdfName} · Overprint ON`;

type CoverLight = Readonly<{ x: number; y: number }>;

const CENTER_LIGHT: CoverLight = { x: 0.5, y: 0.5 };
const MAX_TILT_DEG = 6;

/** Damped pointer position over the cover, `0..1` on each axis. */
const CoverLightContext = React.createContext<CoverLight>(CENTER_LIGHT);

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Tilts the closed card toward the pointer and feeds a damped light position to
 * the foil layers. Light lives here so only the foil consumers re-render per
 * frame, never the letter editor passed in as children.
 */
function CoverTilt({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}) {
  const [light, setLight] = React.useState(CENTER_LIGHT);
  const [hovering, setHovering] = React.useState(false);
  const current = React.useRef(CENTER_LIGHT);
  const target = React.useRef(CENTER_LIGHT);
  const frame = React.useRef(0);

  React.useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    []
  );

  const tick = () => {
    const { x, y } = current.current;
    const goal = target.current;
    const settled = Math.abs(goal.x - x) + Math.abs(goal.y - y) < 0.002;
    const next = settled
      ? goal
      : { x: x + (goal.x - x) * 0.18, y: y + (goal.y - y) * 0.18 };

    current.current = next;
    setLight(next);
    frame.current = settled ? 0 : requestAnimationFrame(tick);
  };

  const aim = (next: CoverLight) => {
    target.current = next;
    if (!frame.current) frame.current = requestAnimationFrame(tick);
  };

  const shown = active ? light : CENTER_LIGHT;

  return (
    <div
      className={cn(
        'absolute inset-0 transition-transform transform-3d motion-reduce:transform-none!',
        hovering && active ? 'duration-200 ease-out' : 'duration-500'
      )}
      data-slot="card-studio-tilt"
      onPointerLeave={() => {
        setHovering(false);
        aim(CENTER_LIGHT);
      }}
      onPointerMove={(event) => {
        if (!active || event.pointerType === 'touch') return;

        const rect = event.currentTarget.getBoundingClientRect();

        setHovering(true);
        aim({
          x: clamp01((event.clientX - rect.left) / rect.width),
          y: clamp01((event.clientY - rect.top) / rect.height),
        });
      }}
      style={
        active
          ? {
              transform: `rotateX(${((0.5 - shown.y) * MAX_TILT_DEG * 2).toFixed(2)}deg) rotateY(${((shown.x - 0.5) * MAX_TILT_DEG * 2).toFixed(2)}deg)`,
            }
          : undefined
      }
    >
      <CoverLightContext value={shown}>{children}</CoverLightContext>
    </div>
  );
}

function StudioDock({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div
      aria-label={label}
      className="flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-border/70 bg-background/90 p-1.5 shadow-[0_10px_30px_-12px_rgb(0_0_0/0.3)] backdrop-blur-md"
      data-slot="card-studio-dock"
      role="toolbar"
    >
      {children}
    </div>
  );
}

function CardFace({
  back = false,
  children,
  className,
  inert,
}: {
  back?: boolean;
  children: React.ReactNode;
  className?: string;
  inert?: boolean;
}) {
  return (
    <div
      className={cn(
        'absolute inset-0 overflow-hidden rounded-[3px] shadow-[0_1px_2px_rgb(0_0_0/0.12),0_18px_36px_-18px_rgb(0_0_0/0.45)] backface-hidden',
        back && 'rotate-y-180',
        className
      )}
      data-slot="card-studio-face"
      inert={inert}
    >
      {children}
    </div>
  );
}

function PrintGuides({
  bleedFraction,
  className,
  safeFraction,
  showFold,
}: {
  bleedFraction: number;
  className: string;
  safeFraction: number;
  showFold: boolean;
}) {
  const bleed = `calc(var(--panel-w) * ${bleedFraction.toFixed(4)})`;
  const outside = `calc(100% + ${bleed} + 4px)`;
  const marks: Array<{ id: string; style: React.CSSProperties }> = [
    { id: 'tl-h', style: { height: 1, right: outside, top: 0, width: 14 } },
    { id: 'tl-v', style: { bottom: outside, height: 14, left: 0, width: 1 } },
    { id: 'tr-h', style: { height: 1, left: outside, top: 0, width: 14 } },
    { id: 'tr-v', style: { bottom: outside, height: 14, right: 0, width: 1 } },
    { id: 'bl-h', style: { bottom: 0, height: 1, right: outside, width: 14 } },
    { id: 'bl-v', style: { height: 14, left: 0, top: outside, width: 1 } },
    { id: 'br-h', style: { bottom: 0, height: 1, left: outside, width: 14 } },
    { id: 'br-v', style: { height: 14, right: 0, top: outside, width: 1 } },
  ];

  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-y-0 z-20 animate-in transition-[transform,left,width] duration-700 fade-in',
        EASE_PAPER,
        className
      )}
      data-slot="card-studio-guides"
      style={{ transform: 'translateX(var(--card-shift))' }}
    >
      <div
        className="absolute border-fuchsia-500/25 outline-1 outline-fuchsia-500/60"
        style={{ borderWidth: bleed, inset: `calc(${bleed} * -1)` }}
      />
      <div
        className="absolute border border-dashed border-cyan-500/55"
        style={{ inset: `calc(var(--panel-w) * ${safeFraction.toFixed(4)})` }}
      />
      {showFold && (
        <div className="absolute inset-y-[-12px] left-1/2 border-l border-dashed border-fuchsia-500/70 max-md:hidden" />
      )}
      {marks.map((mark) => (
        <span
          className="absolute bg-foreground/75"
          key={mark.id}
          style={mark.style}
        />
      ))}
    </div>
  );
}

function CoverEngraving({
  accent,
  filter,
  shimmer,
}: {
  accent: string;
  filter?: string;
  shimmer: string | null;
}) {
  const light = React.use(CoverLightContext);
  const gradientId = React.useId();
  const paint = shimmer ? `url(#${gradientId})` : accent;
  // Project the pointer onto the gradient axis (0,0)→(200,90) in viewBox space,
  // so the glint crosses the engraving right under the light.
  const glint =
    (light.x * 200 * 200 + light.y * 132 * 90) / (200 * 200 + 90 * 90);
  const at = (delta: number) => clamp01(glint + delta);
  const sprig = (
    <g>
      <path d="M40 112C36 92 44 74 38 52" />
      <path
        d="M39 98C30 96 25 90 24 82C32 84 37 90 39 98Z"
        fill={paint}
        fillOpacity={0.14}
      />
      <path
        d="M40 88C49 86 54 80 55 72C47 74 42 80 40 88Z"
        fill={paint}
        fillOpacity={0.14}
      />
      <path
        d="M39 76C31 73 28 67 28 60C35 63 38 69 39 76Z"
        fill={paint}
        fillOpacity={0.14}
      />
      <path
        d="M39 66C46 63 49 57 49 51C43 54 40 60 39 66Z"
        fill={paint}
        fillOpacity={0.14}
      />
      <circle cx={38} cy={50} fill={paint} r={1.8} />
    </g>
  );

  return (
    <svg
      aria-hidden
      className="w-full"
      fill="none"
      stroke={paint}
      strokeLinecap="round"
      strokeWidth={0.9}
      style={{ filter }}
      viewBox="0 0 200 132"
    >
      {shimmer && (
        <defs>
          <linearGradient
            gradientUnits="userSpaceOnUse"
            id={gradientId}
            x1={0}
            x2={200}
            y1={0}
            y2={90}
          >
            <stop offset={0} stopColor={accent} />
            <stop offset={at(-0.16)} stopColor={accent} />
            <stop offset={at(-0.05)} stopColor={shimmer} />
            <stop offset={at(0)} stopColor="#fffdf4" />
            <stop offset={at(0.05)} stopColor={shimmer} />
            <stop offset={at(0.16)} stopColor={accent} />
            <stop offset={1} stopColor={accent} />
          </linearGradient>
        </defs>
      )}
      {SUN_RAYS.map((ray) => (
        <line
          key={ray.id}
          strokeOpacity={0.75}
          x1={ray.x1}
          x2={ray.x2}
          y1={ray.y1}
          y2={ray.y2}
        />
      ))}
      {[22, 33, 44].map((radius) => (
        <path
          d={`M${100 - radius} 112A${radius} ${radius} 0 0 1 ${100 + radius} 112`}
          key={radius}
        />
      ))}
      <circle cx={100} cy={112} fill={paint} fillOpacity={0.3} r={11} />
      <line x1={12} x2={188} y1={112} y2={112} />
      <line strokeOpacity={0.45} x1={30} x2={170} y1={118} y2={118} />
      <line strokeOpacity={0.25} x1={52} x2={148} y1={124} y2={124} />
      {sprig}
      <g transform="translate(200 0) scale(-1 1)">{sprig}</g>
      <path d="M100 24v8M96 28h8" strokeOpacity={0.8} />
      <path
        d="M64 36v5M61.5 38.5h5M136 36v5M133.5 38.5h5"
        strokeOpacity={0.5}
      />
    </svg>
  );
}

function CoverSheet({
  onSubtitle,
  onTitle,
  photoUrl,
  recipient,
  spotInk,
  stickers,
  subtitle,
  theme,
  title,
}: {
  onSubtitle: (value: string) => void;
  onTitle: (value: string) => void;
  photoUrl: string | null;
  recipient: RecipientRecord;
  spotInk: SpotInkSpec;
  stickers: readonly CoverStickerId[];
  subtitle: string;
  theme: CoverThemeSpec;
  title: string;
}) {
  const muted = rgb(theme.mutedHex);
  // Clear gloss varnishes over the stock's own accent; every other spot ink
  // replaces it.
  const foil = spotInk.id === 'none' || spotInk.isClearGloss ? null : spotInk;
  const accent = foil?.accentColor ?? theme.accent;
  const shimmer = foil && foil.id !== 'white' ? foil.shimmerColor : null;
  // Near-white foils vanish on pale stock, so they read as a blind deboss.
  const debossed =
    foil !== null && theme.bgHex.every((channel) => channel > 0.85);
  const engravingFilter =
    [
      debossed &&
        'drop-shadow(0 0.6px 0 rgb(120 88 52 / 0.55)) drop-shadow(0 -0.4px 0 rgb(255 255 255 / 0.9))',
      foil?.id === 'pink' && 'drop-shadow(0 0 1.5px rgb(255 79 163 / 0.6))',
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  const hairline: React.CSSProperties = {
    borderColor: accent,
    boxShadow: debossed
      ? '0 1px 0 rgb(120 88 52 / 0.32), inset 0 1px 0 rgb(120 88 52 / 0.32)'
      : undefined,
  };

  return (
    <div
      className="relative flex size-full flex-col items-center px-[12%] pt-[14%] pb-[11%] text-center"
      data-slot="card-studio-cover"
      data-spot-ink={spotInk.id}
      style={{ backgroundColor: rgb(theme.bgHex), color: rgb(theme.inkHex) }}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_28%_18%,rgb(255_255_255/0.16),transparent_55%),radial-gradient(ellipse_at_82%_92%,rgb(0_0_0/0.14),transparent_60%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-[4.5%] border"
        style={hairline}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-[6.2%] border opacity-45"
        style={hairline}
      />

      <input
        aria-label="Cover subtitle"
        className="relative mt-[6%] w-full rounded-sm bg-transparent px-[8%] text-center text-[9px] font-medium tracking-[0.28em] uppercase outline-offset-4 focus-visible:outline-1 focus-visible:outline-dashed"
        onChange={(event) => onSubtitle(event.target.value)}
        style={{ color: muted }}
        value={subtitle}
      />

      <div className="relative mt-[9%] w-[80%]">
        {photoUrl ? (
          <div
            aria-label="Cover photo"
            className="aspect-[4/3] w-full rounded-t-full bg-cover bg-center"
            role="img"
            style={{
              backgroundImage: `url(${photoUrl})`,
              boxShadow: `0 0 0 1px ${accent}, 0 0 0 5px transparent, 0 0 0 6px ${accent}`,
            }}
          />
        ) : (
          <CoverEngraving
            accent={accent}
            filter={engravingFilter}
            shimmer={shimmer}
          />
        )}
      </div>

      <textarea
        aria-label="Cover headline"
        className="relative mt-[7%] w-full resize-none rounded-sm bg-transparent text-center text-[clamp(20px,calc(var(--panel-w)*0.074),29px)] leading-[1.12] tracking-[-0.01em] outline-offset-4 focus-visible:outline-1 focus-visible:outline-dashed"
        onChange={(event) => onTitle(event.target.value)}
        rows={3}
        style={{ fontFamily: SERIF_FONT }}
        value={title}
      />

      <FoilStamp accent={accent} debossed={debossed} shimmer={shimmer}>
        Prepared for {recipient.firstName} {recipient.lastName} ·{' '}
        {recipient.company}
      </FoilStamp>

      {shimmer && <CoverSheen shimmer={shimmer} />}
      {spotInk.isClearGloss && <CoverSheen />}

      {stickers.includes('airmail') && (
        <div
          aria-hidden
          className="absolute top-[6%] -left-[9%] -rotate-[32deg] bg-[repeating-linear-gradient(135deg,#c8102e_0_7px,#f8f5ee_7px_11px,#1d3f8f_11px_18px,#f8f5ee_18px_22px)] p-[3px] shadow-sm"
        >
          <div className="bg-[#f8f5ee] px-7 py-0.5 text-[7px] font-bold tracking-[0.3em] text-[#1d3f8f]">
            PAR AVION
          </div>
        </div>
      )}
      {stickers.includes('postmark') && (
        <div
          aria-hidden
          className="absolute top-[7%] right-[7%] aspect-square w-[16%] -rotate-[12deg] opacity-70"
          style={{ color: muted }}
        >
          <svg
            className="absolute top-1/2 right-[82%] w-[85%] -translate-y-1/2"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.2}
            viewBox="0 0 80 30"
          >
            <path d="M0 6c7-4 13 4 20 0s13 4 20 0 13 4 20 0 13 4 20 0" />
            <path d="M0 15c7-4 13 4 20 0s13 4 20 0 13 4 20 0 13 4 20 0" />
            <path d="M0 24c7-4 13 4 20 0s13 4 20 0 13 4 20 0 13 4 20 0" />
          </svg>
          <div className="relative flex size-full flex-col items-center justify-center rounded-full border-[1.5px] border-current text-[5px] leading-tight font-semibold tracking-[0.12em]">
            <span>SAN FRANCISCO</span>
            <span className="my-px text-[7px] tracking-normal">
              SPRING · 26
            </span>
            <span>STUDIO POST</span>
          </div>
        </div>
      )}
      {stickers.includes('wax') && (
        <div
          aria-hidden
          className="absolute top-[70%] -right-[4.5%] grid aspect-square w-[15%] place-items-center rounded-[46%_54%_50%_50%] bg-[radial-gradient(circle_at_35%_30%,#d24b3c,#8e1c17_62%,#5f0f0c)] shadow-[0_2px_5px_rgb(0_0_0/0.4),inset_0_-2px_3px_rgb(0_0_0/0.35),inset_0_2px_2px_rgb(255_255_255/0.25)]"
        >
          <div
            className="grid size-[68%] place-items-center rounded-full border border-[#f3b9ad]/40 text-[15px] text-[#f6cfc6]/85"
            style={{ fontFamily: SERIF_FONT }}
          >
            P
          </div>
        </div>
      )}
      {stickers.includes('star') && (
        <svg
          aria-hidden
          className="absolute bottom-[14%] left-[9%] w-[10%] rotate-12 drop-shadow-[0_1px_1px_rgb(0_0_0/0.35)]"
          viewBox="0 0 24 24"
        >
          <defs>
            <linearGradient id="card-studio-gold" x1="0" x2="1" y1="0" y2="1">
              <stop offset="0" stopColor="#f8e08e" />
              <stop offset="0.5" stopColor="#d4a23c" />
              <stop offset="1" stopColor="#a8741c" />
            </linearGradient>
          </defs>
          <path
            d="M12 1.8l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 18l-6.4 3.4L7 14.3l-5.3-5 7.2-.9z"
            fill="url(#card-studio-gold)"
            stroke="#8a5e14"
            strokeWidth={0.6}
          />
        </svg>
      )}
    </div>
  );
}

/** Variable-data foil line; a shimmering ink catches the cover light. */
function FoilStamp({
  accent,
  children,
  debossed,
  shimmer,
}: {
  accent: string;
  children: React.ReactNode;
  debossed: boolean;
  shimmer: string | null;
}) {
  const light = React.use(CoverLightContext);
  const at = Math.round(light.x * 100);
  const edge = debossed
    ? '0 1px 0 rgb(120 88 52 / 0.5), 0 -0.5px 0 rgb(255 255 255 / 0.9)'
    : '0 1px 0 rgb(0 0 0 / 0.18)';

  return (
    <p
      className={cn(
        'relative mt-auto text-[8.5px] font-semibold tracking-[0.28em] uppercase',
        shimmer && 'bg-clip-text text-transparent'
      )}
      data-slot="card-studio-foil"
      style={
        shimmer
          ? {
              backgroundImage: `linear-gradient(100deg, ${accent} 0%, ${accent} ${at - 16}%, ${shimmer} ${at - 6}%, #fffdf4 ${at}%, ${shimmer} ${at + 6}%, ${accent} ${at + 16}%, ${accent} 100%)`,
              // text-shadow would paint over clipped text, so the edge is a filter.
              filter: debossed
                ? 'drop-shadow(0 1px 0 rgb(120 88 52 / 0.45))'
                : 'drop-shadow(0 1px 0 rgb(0 0 0 / 0.22))',
            }
          : { color: accent, textShadow: edge }
      }
    >
      {children}
    </p>
  );
}

/**
 * Light sweep over the whole cover: a soft metallic band for foils, or a crisp
 * clear-varnish streak when `shimmer` is absent.
 */
function CoverSheen({ shimmer }: { shimmer?: string }) {
  const light = React.use(CoverLightContext);
  // At 200% size, a position of (1 - x) centers the band under the pointer.
  const backgroundPosition = `${((1 - light.x) * 100).toFixed(1)}% ${((1 - light.y) * 100).toFixed(1)}%`;

  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-0 bg-size-[200%_200%]',
        shimmer ? 'opacity-80 mix-blend-soft-light' : 'mix-blend-screen'
      )}
      data-slot="card-studio-sheen"
      style={{
        backgroundImage: shimmer
          ? `linear-gradient(118deg, transparent 26%, ${shimmer} 47%, rgba(255, 255, 255, 0.72) 50%, ${shimmer} 53%, transparent 74%)`
          : 'linear-gradient(118deg, transparent 44.5%, rgba(255, 255, 255, 0.28) 45%, rgba(255, 255, 255, 0.28) 49%, transparent 49.5%, transparent 50.5%, rgba(255, 255, 255, 0.16) 51%, rgba(255, 255, 255, 0.16) 52%, transparent 52.5%)',
        backgroundPosition,
      }}
    />
  );
}

function SunMark({
  accent,
  className,
}: {
  accent: string;
  className?: string;
}) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="none"
      stroke={accent}
      strokeLinecap="round"
      strokeWidth={1.4}
      viewBox="0 0 40 24"
    >
      <path d="M8 20A12 12 0 0 1 32 20" />
      <path d="M13 20A7 7 0 0 1 27 20" />
      <path d="M2 20h36M20 2v4M8 7l2.5 2.5M32 7l-2.5 2.5" />
    </svg>
  );
}

function Barcode({ seed }: { seed: number }) {
  const bars = Array.from({ length: 52 }, (_, index) => ({
    id: `bar-${index}`,
    kind: (index * 7 + seed * 13 + (index >> 2)) % 4,
  }));

  return (
    <div aria-hidden className="flex h-2.5 items-center gap-[1.5px]">
      {bars.map((bar) => (
        <span
          className={cn(
            'w-px bg-current',
            bar.kind === 0 && 'h-full',
            bar.kind === 1 && 'h-2/3 self-start',
            bar.kind === 2 && 'h-2/3 self-end',
            bar.kind === 3 && 'h-1/3'
          )}
          key={bar.id}
        />
      ))}
    </div>
  );
}

function AddressLines({ recipient }: { recipient: RecipientRecord }) {
  return (
    <>
      <p className="font-semibold">
        {recipient.firstName} {recipient.lastName}
      </p>
      <p>{recipient.company}</p>
      <p>{recipient.addressLine}</p>
      <p>
        {recipient.city} {recipient.postalCode}
      </p>
      <p className="tracking-[0.18em] uppercase">{recipient.country}</p>
    </>
  );
}

function BackSheet({
  format,
  rail,
  recipient,
  showGuides,
  theme,
  total,
}: {
  format: CardFormatSpec;
  rail: FulfillmentRailSpec;
  recipient: RecipientRecord;
  showGuides: boolean;
  theme: CoverThemeSpec;
  total: number;
}) {
  return (
    <div
      className="relative flex size-full flex-col px-[10%] pt-[11%] pb-[9%]"
      data-slot="card-studio-back"
      style={{ backgroundColor: PAPER_BACK, color: INK }}
    >
      <div className="flex flex-col items-center text-center">
        <SunMark accent={theme.accent} className="w-10" />
        <p className="mt-2 text-[16px]" style={{ fontFamily: SERIF_FONT }}>
          Plate Card Studio
        </p>
        <p className="mt-1 text-[7.5px] tracking-[0.28em] text-[#8a8173] uppercase">
          Letterpress · archival 350gsm cotton
        </p>
      </div>

      <div className="mt-[9%] grid grid-cols-2 gap-2 font-mono text-[#6f675b]">
        <div className="rounded-sm border border-[#d9d1c2] px-2 py-1.5">
          <p className="text-[7px] tracking-[0.2em] text-[#9a9081] uppercase">
            Batch
          </p>
          <p className="mt-0.5 text-[8.5px] tracking-[0.08em] uppercase tabular-nums">
            No. {padBatch(recipient.index + 1)} / {total}
          </p>
        </div>
        <div className="rounded-sm border border-[#d9d1c2] px-2 py-1.5">
          <p className="text-[7px] tracking-[0.2em] text-[#9a9081] uppercase">
            Press
          </p>
          <p className="mt-0.5 text-[8.5px] tracking-[0.08em] uppercase">
            {format.shortLabel} · 300 DPI
          </p>
        </div>
      </div>

      <p
        className="mt-[8%] text-center text-[12px] text-[#6f675b] italic"
        style={{ fontFamily: SERIF_FONT }}
      >
        “Some milestones deserve real ink.”
      </p>

      <div
        className={cn(
          'relative mt-auto rounded-sm border px-3 pt-2.5 pb-2 text-[9px] leading-[1.5] tracking-[0.06em] uppercase',
          showGuides
            ? 'border-dashed border-fuchsia-500/60 bg-[repeating-linear-gradient(45deg,rgb(217_70_239/0.09)_0_5px,transparent_5px_10px)]'
            : 'border-[#e2dacb]'
        )}
        data-slot="card-studio-postal-zone"
      >
        {showGuides && (
          <p className="mb-1.5 font-mono text-[7px] tracking-[0.12em] text-fuchsia-700 uppercase">
            Postal clear zone · {rail.postalClearZone}
          </p>
        )}
        <AddressLines recipient={recipient} />
        <div className="mt-1.5 text-[#2b2622]">
          <Barcode seed={recipient.index} />
        </div>
      </div>
    </div>
  );
}

function EnvelopeSheet({
  rail,
  recipient,
  theme,
  total,
}: {
  rail: FulfillmentRailSpec;
  recipient: RecipientRecord;
  theme: CoverThemeSpec;
  total: number;
}) {
  return (
    <div
      className={cn(
        'relative aspect-[7.25/5.25] w-[min(calc(var(--panel-w)*1.38),calc(100vw_-_32px))] shrink-0 animate-in overflow-hidden rounded-[4px] bg-[#e2cda6] text-[#2b2622] shadow-[0_1px_2px_rgb(0_0_0/0.15),0_22px_40px_-20px_rgb(0_0_0/0.5)] duration-700 fade-in slide-in-from-bottom-6 lg:slide-in-from-right-8 lg:slide-in-from-bottom-0',
        EASE_PAPER
      )}
      data-slot="card-studio-envelope"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_20%_15%,rgb(255_255_255/0.35),transparent_55%),radial-gradient(ellipse_at_85%_95%,rgb(120_80_30/0.18),transparent_60%)]"
      />
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full"
        fill="none"
        preserveAspectRatio="none"
        stroke="rgb(90 60 20 / 0.12)"
        strokeWidth={0.4}
        viewBox="0 0 100 72"
      >
        <path d="M0 0L50 40L100 0" />
        <path d="M0 72L43 35M100 72L57 35" />
      </svg>

      <div className="absolute top-[7%] left-[5%] text-[8px] leading-[1.45] tracking-[0.08em] text-[#5c4a32] uppercase">
        <p className="font-semibold tracking-wide">Plate Studio</p>
        <p>1 Ferry Building, Ste 50</p>
        <p>San Francisco · CA 94111</p>
      </div>

      <div
        aria-hidden
        className="absolute top-[6%] right-[5%] w-[13%] rotate-2 border-[3px] border-dotted border-[#fbf7ee] bg-[#fbf7ee] shadow-[0_1px_2px_rgb(0_0_0/0.2)]"
      >
        <div
          className="flex aspect-[4/5] flex-col items-center justify-between p-1"
          style={{ backgroundColor: rgb(theme.bgHex) }}
        >
          <span
            className="self-start text-[7px] font-semibold"
            style={{ color: theme.accent }}
          >
            73
          </span>
          <SunMark accent={theme.accent} className="w-[70%]" />
          <span
            className="text-[5px] tracking-[0.2em]"
            style={{ color: theme.accent }}
          >
            USA
          </span>
        </div>
      </div>
      <div
        aria-hidden
        className="absolute top-[9%] right-[13%] flex aspect-square w-[14%] -rotate-12 flex-col items-center justify-center rounded-full border-[1.5px] border-[#2a2f45]/55 text-[5px] leading-tight font-semibold tracking-[0.12em] text-[#2a2f45]/60"
      >
        <span>SAN FRANCISCO</span>
        <span className="my-px text-[7px] tracking-normal">FIRST-CLASS</span>
        <span>CA 941</span>
      </div>

      <div
        className="absolute top-[44%] left-[33%] w-[54%] rounded-[3px] bg-white/85 px-3 py-2 text-[9.5px] leading-[1.45] tracking-[0.06em] uppercase shadow-[inset_0_1px_3px_rgb(0_0_0/0.12)] ring-1 ring-black/5"
        data-slot="card-studio-envelope-window"
      >
        <AddressLines recipient={recipient} />
        <div className="mt-1">
          <Barcode seed={recipient.index + 7} />
        </div>
      </div>

      <p className="absolute bottom-[6%] left-[5%] font-mono text-[7.5px] tracking-[0.1em] text-[#6b5638] uppercase">
        No. {padBatch(recipient.index + 1)}/{total} · {rail.label}
      </p>
    </div>
  );
}

function InkPath({
  delay = 0,
  draw = false,
  stroke,
}: {
  delay?: number;
  draw?: boolean;
  stroke: InkStroke;
}) {
  const ref = React.useRef<SVGPathElement>(null);

  React.useEffect(() => {
    if (!draw || !ref.current) return undefined;

    const animation = ref.current.animate(
      [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
      { delay, duration: 1100, easing: 'ease-in-out', fill: 'both' }
    );

    return () => animation.cancel();
  }, [delay, draw]);

  return (
    <path
      d={strokesToSvgPath(stroke.points)}
      fill="none"
      pathLength={draw ? 1 : undefined}
      ref={ref}
      stroke={stroke.color}
      strokeDasharray={draw ? 1 : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={stroke.width}
    />
  );
}

function SignerNote({
  draw = false,
  note,
  signer,
  showInk = true,
}: {
  draw?: boolean;
  note: React.ReactNode;
  signer: GroupSigner;
  showInk?: boolean;
}) {
  return (
    <div className="min-w-0" data-slot="card-studio-signer">
      <p
        className="text-[15px] leading-[1.25]"
        style={{ color: signer.color, fontFamily: HAND_FONT }}
      >
        {note}
      </p>
      <svg aria-hidden className="mt-0.5 h-8 w-auto" viewBox="0 0 160 56">
        {showInk &&
          signer.strokes.map((stroke, order) => (
            <InkPath
              delay={order * 350}
              draw={draw}
              key={stroke.id}
              stroke={stroke}
            />
          ))}
      </svg>
      <p className="text-[7.5px] tracking-[0.18em] text-[#9a9081] uppercase">
        {signer.name} · {signer.role}
      </p>
    </div>
  );
}

function toPadPoint(event: React.PointerEvent<SVGSVGElement>) {
  const rect = event.currentTarget.getBoundingClientRect();

  return {
    x: Math.min(
      220,
      Math.max(0, ((event.clientX - rect.left) / rect.width) * 220)
    ),
    y: Math.min(
      120,
      Math.max(0, ((event.clientY - rect.top) / rect.height) * 120)
    ),
  };
}

function InkPad({
  color,
  onStrokes,
  strokes,
}: {
  color: string;
  onStrokes: (strokes: InkStroke[]) => void;
  strokes: InkStroke[];
}) {
  const [draft, setDraft] = React.useState<InkPoint[] | null>(null);
  const sequence = React.useRef(0);

  const finish = () => {
    if (draft && draft.length > 0) {
      sequence.current += 1;
      onStrokes([
        ...strokes,
        { color, id: `ink-${sequence.current}`, points: draft, width: 2.4 },
      ]);
    }
    setDraft(null);
  };

  return (
    <svg
      aria-label="Signature pad"
      className="aspect-[220/120] w-[min(200px,62%)] shrink-0 cursor-crosshair touch-none rounded-sm border border-dashed border-[#d6ccba] bg-white/55"
      data-slot="card-studio-ink-pad"
      onPointerCancel={finish}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft([toPadPoint(event)]);
      }}
      onPointerMove={(event) => {
        if (!draft) return;

        const point = toPadPoint(event);
        const previous = draft.at(-1);

        if (
          previous &&
          Math.abs(previous.x - point.x) + Math.abs(previous.y - point.y) < 1.2
        ) {
          return;
        }

        setDraft([...draft, point]);
      }}
      onPointerUp={finish}
      role="img"
      viewBox="0 0 220 120"
    >
      <line
        stroke="#d6ccba"
        strokeDasharray="3 4"
        x1={16}
        x2={204}
        y1={96}
        y2={96}
      />
      <text fill="#b3a891" fontSize={12} x={16} y={92}>
        ×
      </text>
      {strokes.length === 0 && !draft && (
        <text
          fill="#b3a891"
          fontSize={11}
          textAnchor="middle"
          x={110}
          y={62}
          style={{ fontFamily: HAND_FONT }}
        >
          Sign here
        </text>
      )}
      {strokes.map((stroke) => (
        <InkPath key={stroke.id} stroke={stroke} />
      ))}
      {draft && (
        <InkPath stroke={{ color, id: 'draft', points: draft, width: 2.4 }} />
      )}
    </svg>
  );
}

type SoraPhase = 'arriving' | 'done' | 'drawing' | 'idle' | 'typing';

function SignersSheet({
  inkColor,
  onInkColor,
  onSoraSigned,
  onStrokes,
  soraSigned,
  strokes,
}: {
  inkColor: string;
  onInkColor: (color: string) => void;
  onSoraSigned: () => void;
  onStrokes: (strokes: InkStroke[]) => void;
  soraSigned: boolean;
  strokes: InkStroke[];
}) {
  const [sora, setSora] = React.useState<{ phase: SoraPhase; typed: number }>({
    phase: soraSigned ? 'done' : 'idle',
    typed: 0,
  });
  const cursorRef = React.useRef<HTMLDivElement>(null);
  const noteLength = SORA?.note.length ?? 0;
  const live = sora.phase !== 'idle' && sora.phase !== 'done';

  React.useEffect(() => {
    let timer = 0;

    if (sora.phase === 'arriving') {
      timer = window.setTimeout(
        () => setSora({ phase: 'typing', typed: 0 }),
        950
      );
    } else if (sora.phase === 'typing') {
      const typedAll = sora.typed >= noteLength;

      timer = window.setTimeout(
        () =>
          setSora({
            phase: typedAll ? 'drawing' : 'typing',
            typed: typedAll ? sora.typed : sora.typed + 1,
          }),
        typedAll ? 280 : 42
      );
    } else if (sora.phase === 'drawing') {
      timer = window.setTimeout(() => {
        setSora({ phase: 'done', typed: noteLength });
        onSoraSigned();
      }, 1500);
    }

    return () => window.clearTimeout(timer);
  }, [noteLength, onSoraSigned, sora]);

  React.useEffect(() => {
    if (sora.phase !== 'arriving' || !cursorRef.current) return undefined;

    const animation = cursorRef.current.animate(
      [
        { opacity: 0, transform: 'translate(190px, -150px)' },
        { opacity: 1, offset: 0.2 },
        { opacity: 1, transform: 'translate(0, 0)' },
      ],
      { duration: 900, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
    );

    return () => animation.cancel();
  }, [sora.phase]);

  const signedCount = TEAM_SIGNERS.length + (sora.phase === 'done' ? 1 : 0);

  return (
    <div
      className="relative flex size-full flex-col px-[7%] pt-[6%] pb-[5%]"
      data-slot="card-studio-signers"
      style={{ backgroundColor: PAPER, color: INK }}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-black/10 to-transparent"
      />

      <div className="flex items-center justify-between gap-2">
        <p className="text-[8px] font-medium tracking-[0.26em] text-[#8a8173] uppercase">
          Signed by the team
        </p>
        <div
          className="flex items-center gap-1.5"
          data-slot="card-studio-presence"
        >
          <div className="flex -space-x-1.5">
            {SEEDED_GROUP_SIGNERS.map((signer) => (
              <span
                className={cn(
                  'grid size-5 place-items-center rounded-full text-[7px] font-semibold tracking-wide text-white uppercase ring-2 ring-[#fbf8f1] transition-opacity',
                  signer === SORA && sora.phase === 'idle' && 'opacity-35'
                )}
                key={signer.id}
                style={{ backgroundColor: signer.color }}
                title={signer.name}
              >
                {signer.initials}
              </span>
            ))}
          </div>
          <span className="flex items-center gap-1 text-[8px] tracking-[0.14em] text-[#8a8173] uppercase">
            {live && (
              <span className="size-1.5 animate-pulse rounded-full bg-teal-600" />
            )}
            {live ? 'Sora is signing' : `${signedCount} of 3 signed`}
          </span>
        </div>
      </div>

      <div className="mt-[6%] grid grid-cols-2 gap-x-4 gap-y-3">
        {TEAM_SIGNERS.map((signer) => (
          <SignerNote key={signer.id} note={signer.note} signer={signer} />
        ))}
      </div>

      {SORA && (
        <div
          className="relative mt-[5%] min-h-[72px]"
          data-slot="card-studio-live-signer"
        >
          {sora.phase === 'idle' ? (
            <div className="flex h-full items-center justify-between gap-2 rounded-md border border-dashed border-[#d9d1c2] px-3 py-2.5">
              <span
                className="text-[13px] text-[#a39882]"
                style={{ fontFamily: HAND_FONT }}
              >
                Sora hasn’t signed yet…
              </span>
              <button
                className="flex shrink-0 items-center gap-1 rounded-full bg-[#2b2622] px-2.5 py-1 text-xs font-medium text-[#fbf8f1] transition-transform hover:scale-[1.03] active:scale-95"
                onClick={() => setSora({ phase: 'arriving', typed: 0 })}
                type="button"
              >
                <UsersIcon className="size-3" />
                Invite Sora to sign
              </button>
            </div>
          ) : (
            <SignerNote
              draw={sora.phase === 'drawing'}
              note={
                <>
                  {SORA.note.slice(
                    0,
                    sora.phase === 'done' ? noteLength : sora.typed
                  )}
                  {sora.phase === 'typing' && (
                    <span
                      className="ml-0.5 inline-block h-[1em] w-px translate-y-0.5 animate-pulse"
                      style={{ backgroundColor: SORA.color }}
                    />
                  )}
                </>
              }
              showInk={sora.phase === 'drawing' || sora.phase === 'done'}
              signer={SORA}
            />
          )}
          {(sora.phase === 'arriving' || sora.phase === 'typing') && (
            <div
              aria-hidden
              className="pointer-events-none absolute top-1 left-[46%] flex items-start"
              ref={cursorRef}
            >
              <svg className="size-4 drop-shadow-sm" viewBox="0 0 16 16">
                <path
                  d="M2 1.5l11 5.2-4.6 1.3-1.8 4.5z"
                  fill={SORA.color}
                  stroke="white"
                  strokeWidth={1}
                />
              </svg>
              <span
                className="mt-3 rounded-full px-1.5 py-px text-[8px] font-medium tracking-wide text-white uppercase shadow-sm"
                style={{ backgroundColor: SORA.color }}
              >
                {SORA.name}
              </span>
            </div>
          )}
        </div>
      )}

      <div className="mt-auto border-t border-[#ebe3d4] pt-2.5">
        <p className="mb-1.5 text-[8px] font-medium tracking-[0.26em] text-[#8a8173] uppercase">
          Your signature
        </p>
        <div className="flex items-end gap-3">
          <InkPad color={inkColor} onStrokes={onStrokes} strokes={strokes} />
          <div className="flex flex-col gap-2">
            <div
              aria-label="Ink color"
              className="grid grid-cols-2 gap-1.5"
              role="radiogroup"
            >
              {INK_COLORS.map((ink) => (
                <button
                  aria-checked={ink.value === inkColor}
                  aria-label={ink.label}
                  className={cn(
                    'size-4 rounded-full ring-offset-2 ring-offset-[#fbf8f1] transition-transform hover:scale-110',
                    ink.value === inkColor && 'ring-[1.5px] ring-[#2b2622]'
                  )}
                  key={ink.value}
                  onClick={() => onInkColor(ink.value)}
                  role="radio"
                  style={{ backgroundColor: ink.value }}
                  title={ink.label}
                  type="button"
                />
              ))}
            </div>
            <div className="flex gap-0.5">
              <button
                aria-label="Undo stroke"
                className="grid size-6 place-items-center rounded-md text-[#6f675b] hover:bg-black/5 disabled:opacity-35"
                disabled={strokes.length === 0}
                onClick={() => onStrokes(strokes.slice(0, -1))}
                title="Undo stroke"
                type="button"
              >
                <Undo2Icon className="size-3.5" />
              </button>
              <button
                aria-label="Clear signature"
                className="grid size-6 place-items-center rounded-md text-[#6f675b] hover:bg-black/5 disabled:opacity-35"
                disabled={strokes.length === 0}
                onClick={() => onStrokes([])}
                title="Clear signature"
                type="button"
              >
                <EraserIcon className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function LetterSheet({
  fontId,
  mode,
  onFont,
  onMode,
  onTemplateChange,
  recipient,
  total,
}: {
  fontId: LetterFontId;
  mode: 'merged' | 'template';
  onFont: (font: LetterFontId) => void;
  onMode: (mode: 'merged' | 'template') => void;
  onTemplateChange: (template: string) => void;
  recipient: RecipientRecord;
  total: number;
}) {
  const editor = useEditor();
  const font =
    FONT_OPTIONS.find((option) => option.id === fontId) ?? FONT_OPTIONS[0];

  React.useEffect(() => {
    const sync = () => {
      const bodyText = readLetterParagraphs(editor)
        .map((paragraph) => paragraph.text)
        .join('\n\n');

      onTemplateChange(
        mode === 'template' ? bodyText : unmergeLetter(bodyText, recipient)
      );
    };

    sync();

    return editor.subscribeCommit((commit) => {
      if (commit.changed.hasAny('document')) {
        sync();
      }
    });
  }, [editor, mode, onTemplateChange, recipient]);

  return (
    <div
      className="relative flex size-full flex-col px-[8%] pt-[6%] pb-[5%]"
      data-slot="card-studio-letter"
      style={{ backgroundColor: PAPER, color: INK }}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-linear-to-r from-black/12 to-transparent"
      />

      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div
          aria-label="Letter font"
          className="flex items-center"
          role="radiogroup"
        >
          {FONT_OPTIONS.map((option) => (
            <button
              aria-checked={option.id === fontId}
              className="rounded-full px-1.5 py-0.5 text-xs font-medium text-[#7a7163] transition-colors hover:bg-black/5 data-[state=on]:bg-[#2b2622] data-[state=on]:text-[#fbf8f1]"
              data-state={option.id === fontId ? 'on' : 'off'}
              key={option.id}
              onClick={() => onFont(option.id)}
              role="radio"
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>
        <div
          aria-label="Letter source"
          className="flex items-center rounded-full bg-black/5 p-0.5"
          role="radiogroup"
        >
          {(['merged', 'template'] as const).map((option) => (
            <button
              aria-checked={option === mode}
              className="rounded-full px-1.5 py-0.5 text-xs font-medium text-[#7a7163] data-[state=on]:bg-white data-[state=on]:text-[#2b2622] data-[state=on]:shadow-sm"
              data-state={option === mode ? 'on' : 'off'}
              key={option}
              onClick={() => onMode(option)}
              role="radio"
              title={
                option === 'merged'
                  ? `Merged for ${recipient.firstName} · ${recipient.company}`
                  : 'Template with {{tokens}}'
              }
              type="button"
            >
              {option === 'merged' ? recipient.firstName : '{{ }}'}
            </button>
          ))}
        </div>
      </div>

      <div
        className="mt-[6%] flex min-h-0 flex-1 flex-col"
        style={{ fontFamily: font.family }}
      >
        <p className={cn('mb-1', font.className)}>
          {mode === 'template'
            ? 'Dear {{first_name}},'
            : `Dear ${recipient.firstName},`}
        </p>
        <EditorContainer className="min-h-0 flex-1 bg-transparent">
          <Editor
            aria-label="Inside letter"
            className={cn('pb-2', font.className)}
            variant="none"
          />
        </EditorContainer>
        <div className={cn('mt-2', font.className)}>
          <p>Warmly,</p>
          <p>The Studio Team</p>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#ebe3d4] pt-2 text-[7.5px] tracking-[0.14em] text-[#9a9081] uppercase">
        <span className="flex items-center gap-1">
          <LockIcon className="size-2.5" />
          Locked brand footer · 350gsm cotton
        </span>
        <span className="font-mono tabular-nums max-sm:hidden">
          No. {padBatch(recipient.index + 1)}/{total}
        </span>
      </div>
    </div>
  );
}

type SpeechRecognitionLike = {
  interimResults: boolean;
  lang: string;
  addEventListener: ((
    type: 'end' | 'error',
    listener: () => void,
    options: { signal: AbortSignal }
  ) => void) &
    ((
      type: 'result',
      listener: (event: {
        results: ArrayLike<ArrayLike<{ transcript: string }>>;
      }) => void,
      options: { signal: AbortSignal }
    ) => void);
  start: () => void;
  stop: () => void;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

const subscribeToNothing = () => () => {};

const getSpeechRecognition = () => {
  const speechWindow: SpeechWindow = window;

  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
};

function VoiceDictation({
  onTake,
  onTranscript,
}: {
  onTake: (take: VoiceTakeSpec) => void;
  onTranscript: (transcript: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const supported = React.useSyncExternalStore(
    subscribeToNothing,
    () => Boolean(getSpeechRecognition()),
    () => false
  );
  const [voice, setVoice] = React.useState<{
    caption: string;
    status: 'error' | 'idle' | 'listening' | 'speaking';
  }>({ caption: '', status: 'idle' });
  const [tick, setTick] = React.useState(0);
  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  const listenAbortRef = React.useRef<AbortController | null>(null);
  const busy = voice.status === 'listening' || voice.status === 'speaking';

  React.useEffect(
    () => () => {
      listenAbortRef.current?.abort();
      recognitionRef.current?.stop();
    },
    []
  );

  React.useEffect(() => {
    if (!busy) return undefined;

    const interval = window.setInterval(
      () => setTick((current) => current + 1),
      90
    );

    return () => window.clearInterval(interval);
  }, [busy]);

  const playTake = (take: VoiceTakeSpec) => {
    setVoice({ caption: take.spokenTranscript, status: 'speaking' });
    window.setTimeout(() => {
      onTake(take);
      setVoice({ caption: '', status: 'idle' });
      setOpen(false);
    }, 1200);
  };

  const listen = () => {
    const Recognition = getSpeechRecognition();

    if (!Recognition) return;

    const recognition = new Recognition();
    const listening = new AbortController();

    listenAbortRef.current?.abort();
    listenAbortRef.current = listening;

    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.addEventListener(
      'result',
      (event) => {
        const transcript = event.results[0]?.[0]?.transcript.trim() ?? '';

        if (transcript) {
          onTranscript(transcript);
          setOpen(false);
        }
      },
      { signal: listening.signal }
    );
    recognition.addEventListener(
      'error',
      () => setVoice({ caption: 'Microphone unavailable', status: 'error' }),
      { signal: listening.signal }
    );
    recognition.addEventListener(
      'end',
      () =>
        setVoice((current) =>
          current.status === 'listening'
            ? { caption: '', status: 'idle' }
            : current
        ),
      { signal: listening.signal }
    );
    recognitionRef.current = recognition;
    setVoice({ caption: 'Listening…', status: 'listening' });
    recognition.start();
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          className="rounded-full"
          data-state={busy ? 'on' : 'off'}
          size="sm"
          variant="ghost"
        >
          <MicIcon />
          <span className="max-sm:hidden">Dictate</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-72 p-2" side="top">
        {busy ? (
          <div className="flex flex-col items-center gap-3 px-2 py-3">
            <div aria-hidden className="flex h-8 items-center gap-[3px]">
              {Array.from({ length: 24 }, (_, bar) => ({
                height: 20 + Math.abs(Math.sin((bar + tick) * 0.7)) * 80,
                id: `wave-${bar}`,
              })).map((bar) => (
                <span
                  className="w-[3px] rounded-full bg-primary transition-[height] duration-100"
                  key={bar.id}
                  style={{ height: `${bar.height}%` }}
                />
              ))}
            </div>
            <p className="text-center text-xs text-muted-foreground italic">
              {voice.caption}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {supported && (
              <button
                className="flex items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent"
                onClick={listen}
                type="button"
              >
                <MicIcon className="size-4 text-foreground" />
                <span className="font-medium">Dictate live</span>
              </button>
            )}
            {VOICE_TAKES.map((take) => (
              <button
                className="flex flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
                key={take.id}
                onClick={() => playTake(take)}
                type="button"
              >
                <span className="text-sm font-medium">{take.label}</span>
                <span className="line-clamp-1 text-xs text-muted-foreground">
                  “{take.spokenTranscript}”
                </span>
              </button>
            ))}
            {voice.status === 'error' && (
              <p className="px-2 pb-1 text-xs text-destructive">
                {voice.caption}
              </p>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function LetterDock({
  insidePanel,
  mode,
  onInsidePanel,
  recipient,
}: {
  insidePanel: 'letter' | 'signers';
  mode: 'merged' | 'template';
  onInsidePanel: (panel: 'letter' | 'signers') => void;
  recipient: RecipientRecord;
}) {
  const editor = useEditor();
  const pending = useEditorSelector(
    (current) =>
      Boolean(current.plugin(AuthoredPlugin).read.change(LETTER_CHANGE_ID)),
    { dependsOn: 'authored' }
  );
  const { canUndo, undo } = useEditorHistory({ editor });
  const [activeTone, setActiveTone] = React.useState<LetterToneId | null>(null);

  const project = (templateText: string) =>
    mode === 'template'
      ? templateText
      : resolveMergeTemplate(templateText, recipient);

  const propose = (
    templateText: string,
    reason: string,
    tone: LetterToneId | null
  ) => {
    onInsidePanel('letter');
    if (proposeLetterRewrite(editor, project(templateText), reason)) {
      setActiveTone(tone);
    }
  };

  const decide = (action: 'accept' | 'reject') => {
    decideLetterRewrite(editor, action);
    setActiveTone(null);
  };

  return (
    <StudioDock label="Letter tone">
      <div
        aria-label="Inside panel"
        className="flex items-center rounded-full bg-muted p-0.5 md:hidden"
        role="group"
      >
        {(['signers', 'letter'] as const).map((panel) => (
          <button
            aria-pressed={insidePanel === panel}
            className="rounded-full px-2.5 py-1 text-xs font-medium text-muted-foreground capitalize data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
            data-state={insidePanel === panel ? 'on' : 'off'}
            key={panel}
            onClick={() => onInsidePanel(panel)}
            type="button"
          >
            {panel}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-0.5">
        {REWRITE_TONES.map((tone) => (
          <Button
            className="h-7 rounded-full px-2.5 text-xs data-[state=on]:bg-emerald-500/12 data-[state=on]:text-emerald-800 dark:data-[state=on]:text-emerald-300"
            data-state={pending && activeTone === tone.id ? 'on' : 'off'}
            key={tone.id}
            onClick={() =>
              propose(
                getToneTargetBody(tone.id, DEFAULT_LETTER_BODY),
                `Tone · ${tone.label}`,
                tone.id
              )
            }
            size="sm"
            title={tone.label}
            variant="ghost"
          >
            {tone.shortLabel}
          </Button>
        ))}
      </div>
      <Separator className="h-5! max-sm:hidden" orientation="vertical" />
      <VoiceDictation
        onTake={(take) => propose(take.targetBody, take.label, null)}
        onTranscript={(transcript) => {
          const paragraphs = readLetterParagraphs(editor).map(
            (paragraph) => paragraph.text
          );
          const sentence = `${transcript.charAt(0).toUpperCase()}${transcript.slice(1)}${/[.!?]$/u.test(transcript) ? '' : '.'}`;
          const [first = '', ...rest] = paragraphs;

          onInsidePanel('letter');
          proposeLetterRewrite(
            editor,
            [`${first} ${sentence}`.trim(), ...rest].join('\n\n'),
            'Voice dictation'
          );
          setActiveTone(null);
        }}
      />
      {pending && (
        <div
          className="flex animate-in items-center gap-0.5 rounded-full bg-muted p-0.5 zoom-in-95 fade-in"
          data-slot="card-studio-decision"
        >
          <Button
            className="h-7 rounded-full px-2.5 text-xs"
            onClick={() => decide('accept')}
            size="sm"
          >
            <CheckIcon />
            Accept
          </Button>
          <Button
            className="h-7 rounded-full px-2.5 text-xs"
            onClick={() => decide('reject')}
            size="sm"
            variant="ghost"
          >
            <XIcon />
            Reject
          </Button>
        </div>
      )}
      <Button
        aria-label="Undo"
        className={cn(
          'rounded-full text-muted-foreground',
          !canUndo && 'max-sm:hidden'
        )}
        disabled={!canUndo}
        onClick={undo}
        size="icon-sm"
        title="Undo"
        variant="ghost"
      >
        <Undo2Icon />
      </Button>
    </StudioDock>
  );
}

function RecipientStepper({
  customRows,
  onJump,
  onLoadRows,
  onStep,
  recipient,
  total,
}: {
  customRows: RecipientRecord[] | null;
  onJump: (index: number) => void;
  onLoadRows: (rows: RecipientRecord[] | null) => void;
  onStep: (delta: number) => void;
  recipient: RecipientRecord;
  total: number;
}) {
  const [csv, setCsv] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const preview = Array.from({ length: Math.min(8, total) }, (_, index) =>
    getBatchRecipient(index, customRows ?? undefined)
  );
  const jumpTargets = [...new Set([Math.min(42, total), total])];

  const loadCsv = (text: string) => {
    const rows = parseRecipientCsv(text);

    if (rows.length === 0) {
      setError('Add a header row and at least one recipient.');

      return;
    }

    setError(null);
    setCsv('');
    onLoadRows(rows);
  };

  const exportCsv = () => {
    const rows =
      customRows ??
      Array.from({ length: total }, (_, index) => getBatchRecipient(index));

    downloadBlob(
      new Blob([serializeRecipientsCsv(rows)], { type: 'text/csv' }),
      'card-studio-recipients.csv'
    );
  };

  return (
    <div
      className="flex min-w-0 items-center gap-0.5 rounded-lg border border-border bg-background p-0.5"
      data-slot="card-studio-merge"
    >
      <Button
        aria-label="Previous recipient"
        onClick={() => onStep(-1)}
        size="icon-xs"
        variant="ghost"
      >
        <ChevronLeftIcon />
      </Button>
      <Popover>
        <PopoverTrigger asChild>
          <button
            className="flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-xs tabular-nums hover:bg-accent"
            title={`${recipient.index + 1} / ${total} · ${recipient.firstName} ${recipient.lastName}`}
            type="button"
          >
            <span className="shrink-0 font-medium">{recipient.index + 1}</span>
            <span className="shrink-0 text-muted-foreground">/ {total}</span>
            <span className="max-w-36 shrink-0 truncate text-muted-foreground max-sm:hidden">
              · {recipient.firstName} {recipient.lastName}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0">
          <div className="border-b px-3 py-2.5">
            <p className="text-sm font-medium">Mail-merge batch</p>
            <p className="text-xs text-muted-foreground">
              {total} recipients · every card merges live
            </p>
          </div>
          <ul className="max-h-56 overflow-y-auto p-1">
            {preview.map((row) => (
              <li key={row.index}>
                <button
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent data-[state=active]:bg-accent"
                  data-state={
                    row.index === recipient.index ? 'active' : 'inactive'
                  }
                  onClick={() => onJump(row.index)}
                  type="button"
                >
                  <span className="w-7 font-mono text-muted-foreground tabular-nums">
                    #{row.index + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {row.firstName} {row.lastName}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {row.company}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-1.5 border-t px-3 py-2 text-xs">
            <span className="text-muted-foreground">Jump to</span>
            {jumpTargets.map((target) => (
              <Button
                className="font-mono"
                key={target}
                onClick={() => onJump(target - 1)}
                size="xs"
                variant="outline"
              >
                #{target}
              </Button>
            ))}
          </div>
          <div className="space-y-2 border-t p-3">
            <Textarea
              aria-label="Paste recipient CSV"
              className="min-h-16 font-mono text-xs md:text-xs"
              onChange={(event) => setCsv(event.target.value)}
              placeholder="first_name,last_name,company,city,milestone,ps_note"
              value={csv}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button
                disabled={!csv.trim()}
                onClick={() => loadCsv(csv)}
                size="xs"
              >
                <UsersIcon />
                Load CSV
              </Button>
              <Button
                asChild
                className="cursor-pointer"
                size="xs"
                variant="outline"
              >
                <label>
                  <FileUpIcon />
                  Upload
                  <input
                    accept=".csv,text/csv"
                    aria-label="Upload recipient CSV"
                    className="sr-only"
                    onChange={async (event) => {
                      const file = event.target.files?.[0];

                      event.target.value = '';
                      if (file) loadCsv(await file.text());
                    }}
                    type="file"
                  />
                </label>
              </Button>
              <Button onClick={exportCsv} size="xs" variant="ghost">
                <DownloadIcon />
                Export CSV
              </Button>
              {customRows && (
                <Button
                  onClick={() => onLoadRows(null)}
                  size="xs"
                  variant="ghost"
                >
                  Sample batch
                </Button>
              )}
            </div>
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </PopoverContent>
      </Popover>
      <Button
        aria-label="Next recipient"
        onClick={() => onStep(1)}
        size="icon-xs"
        variant="ghost"
      >
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

function SpotSwatch({
  className,
  spot,
}: {
  className?: string;
  spot: SpotInkSpec;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'size-3 shrink-0 rounded-full shadow-[inset_0_1px_1px_rgb(255_255_255/0.5)] ring-1 ring-black/15 dark:ring-white/20',
        className
      )}
      style={{ background: spot.swatchBackground }}
    />
  );
}

function SpotInkPicker({
  onSpotInk,
  spotInk,
}: {
  onSpotInk: (spotInk: SpotInkId) => void;
  spotInk: SpotInkSpec;
}) {
  return (
    <div className="space-y-1.5">
      <div
        aria-label="Specialty dry ink"
        className="grid grid-cols-3 gap-1"
        role="radiogroup"
      >
        {SPOT_INK_OPTIONS.map((option) => (
          <button
            aria-checked={option.id === spotInk.id}
            aria-label={option.label}
            className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-xs font-medium transition-colors hover:bg-accent data-[state=on]:border-foreground data-[state=on]:bg-accent"
            data-state={option.id === spotInk.id ? 'on' : 'off'}
            key={option.id}
            onClick={() => onSpotInk(option.id)}
            role="radio"
            title={option.label}
            type="button"
          >
            <SpotSwatch spot={option} />
            {option.shortLabel}
          </button>
        ))}
      </div>
      <p
        className="font-mono text-xs text-muted-foreground"
        data-slot="card-studio-spot-channel"
      >
        {spotChannelLabel(spotInk)}
      </p>
    </div>
  );
}

function SpotInkPopover({
  onSpotInk,
  spotInk,
}: {
  onSpotInk: (spotInk: SpotInkId) => void;
  spotInk: SpotInkSpec;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label={`Spot ink: ${spotInk.label}`}
          className="rounded-full px-2.5"
          size="sm"
          variant="ghost"
        >
          <SpotSwatch spot={spotInk} />
          {spotInk.shortLabel}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-72 space-y-2" side="top">
        <p className="text-xs font-medium text-muted-foreground">
          Specialty dry ink · {spotInk.label}
        </p>
        <SpotInkPicker onSpotInk={onSpotInk} spotInk={spotInk} />
      </PopoverContent>
    </Popover>
  );
}

function FormatPopover({
  format,
  onFormat,
  onRail,
  onSpotInk,
  rail,
  spotInk,
}: {
  format: CardFormatSpec;
  onFormat: (format: CardFormatId) => void;
  onRail: (rail: FulfillmentRailId) => void;
  onSpotInk: (spotInk: SpotInkId) => void;
  rail: FulfillmentRailSpec;
  spotInk: SpotInkSpec;
}) {
  const iridesse = rail.id === 'iridesse';

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label="Format and print rail"
          className="max-sm:size-8 max-sm:gap-1 max-sm:px-0"
          size="sm"
          variant="ghost"
        >
          <SlidersHorizontalIcon />
          <span className="max-md:hidden">
            {format.shortLabel} · {railShortLabel(rail)}
          </span>
          {spotInk.id !== 'none' && (
            <SpotSwatch className="size-1.5 ring-0" spot={spotInk} />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <section>
          <p className="text-xs font-medium text-muted-foreground">Format</p>
          <div className="mt-1.5 grid grid-cols-3 gap-1">
            {Object.values(CARD_FORMATS).map((option) => (
              <button
                aria-pressed={option.id === format.id}
                className="rounded-md border border-border px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent data-[state=on]:border-foreground data-[state=on]:bg-accent"
                data-state={option.id === format.id ? 'on' : 'off'}
                key={option.id}
                onClick={() => onFormat(option.id)}
                type="button"
              >
                <span className="block font-medium">{option.shortLabel}</span>
                <span className="block text-xs text-muted-foreground">
                  {option.trimWidthMm}×{option.trimHeightMm} mm
                </span>
              </button>
            ))}
          </div>
        </section>
        <section>
          <p className="text-xs font-medium text-muted-foreground">
            Print rail
          </p>
          <div className="mt-1.5 grid grid-cols-2 gap-1">
            {Object.values(FULFILLMENT_RAILS).map((option) => (
              <button
                aria-pressed={option.id === rail.id}
                className="rounded-md border border-border px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-accent data-[state=on]:border-foreground data-[state=on]:bg-accent"
                data-state={option.id === rail.id ? 'on' : 'off'}
                key={option.id}
                onClick={() => onRail(option.id)}
                type="button"
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>
        <section>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">
              Specialty dry ink
            </p>
            {iridesse && (
              <span className="font-mono text-xs text-amber-700 dark:text-amber-300">
                6-color press
              </span>
            )}
          </div>
          <div className="mt-1.5">
            <SpotInkPicker onSpotInk={onSpotInk} spotInk={spotInk} />
          </div>
        </section>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-muted/60 p-2.5 font-mono text-xs">
          <dt className="text-muted-foreground">Trim</dt>
          <dd>{formatSpecLabel(format).split(' · ')[0]}</dd>
          <dt className="text-muted-foreground">300 DPI</dt>
          <dd>
            {format.pxWidthWithBleed} × {format.pxHeightWithBleed} px
          </dd>
          <dt className="text-muted-foreground">Bleed</dt>
          <dd>{rail.bleedNote}</dd>
          <dt className="text-muted-foreground">
            {iridesse ? 'Press' : 'Postal'}
          </dt>
          <dd className={cn(iridesse && 'text-amber-700 dark:text-amber-300')}>
            {rail.postalClearZone}
          </dd>
          <dt className="text-muted-foreground">Route</dt>
          <dd>{rail.endpoint}</dd>
        </dl>
      </PopoverContent>
    </Popover>
  );
}
