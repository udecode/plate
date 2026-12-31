'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  PencilLineIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from 'lucide-react';
import { hasPlugin } from 'platejs';
import type {
  LineNumberRestartMode,
  PagelessWidthPreset,
  WatermarkLayout,
} from 'platejs/page-chrome';
import type { PageColumns, PagePreset } from 'platejs/pagination';
import { PAGE_PRESETS, paginationGetPage } from 'platejs/pagination';
import { PaginationPlugin } from 'platejs/pagination/react';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import {
  readPageChromeSectionBreaks,
  refreshPageChrome,
} from './page-chrome-plugin';

export type PageSetupMode = 'paged' | 'pageless';
export type PageSetupOrientation = 'landscape' | 'portrait';
export type PageSetupPreset = PagePreset;
/** Page margins in CSS pixels (96 per inch). */
export type PageSetupMargins = Readonly<
  Record<'bottom' | 'left' | 'right' | 'top', number>
>;

export type PageSetupApplyPayload = Readonly<{
  applyTo?: 'section' | 'whole';
  columns?: PageColumns;
  differentFirstPage: boolean;
  differentOddEven: boolean;
  footerMarginPx?: number;
  headerMarginPx?: number;
  lineNumbers: Readonly<{
    enabled: boolean;
    restart: LineNumberRestartMode;
    step: number;
  }>;
  margins: PageSetupMargins;
  mode: PageSetupMode;
  orientation: PageSetupOrientation;
  pageColor: string | null;
  pagelessWidth: PagelessWidthPreset;
  preset: PageSetupPreset;
  watermark: Readonly<{
    enabled: boolean;
    layout: WatermarkLayout;
    text: string;
  }>;
}>;

export type PageSetupDialogContentProps = Readonly<{
  className?: string;
  defaultValues?: Partial<PageSetupApplyPayload>;
  /** Enables the field refresh action. */
  editor?: Editor | null;
  readOnly?: boolean;
  /** Story root that field refreshes target. */
  root?: string;
  onApply: (payload: PageSetupApplyPayload) => Promise<void> | void;
  onCancel: () => void;
  onConfigurePageNumbers?: () => void;
  onEditStory?: (
    area: 'footer' | 'header',
    options: Readonly<{
      differentFirstPage: boolean;
      differentOddEven: boolean;
    }>
  ) => void;
  onFieldsRefreshed?: () => void;
}>;

export type PageSetupDialogProps = Omit<
  PageSetupDialogContentProps,
  'onCancel'
> &
  Readonly<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
  }>;

const PX_PER_INCH = 96;
const MAX_MARGIN_INCHES = 3;
const MARGIN_ERROR = `Margins must be between 0 and ${MAX_MARGIN_INCHES} inches.`;

export const DEFAULT_PAGE_MARGINS: PageSetupMargins = Object.freeze({
  bottom: PX_PER_INCH,
  left: PX_PER_INCH,
  right: PX_PER_INCH,
  top: PX_PER_INCH,
});

export const PAGE_COLOR_SWATCHES: ReadonlyArray<
  Readonly<{
    label: string;
    value: string | null;
  }>
> = [
  { label: 'Default', value: null },
  { label: 'White', value: '#FFFFFF' },
  { label: 'Warm cream', value: '#FEF3C7' },
  { label: 'Soft rose', value: '#FFE4E6' },
  { label: 'Ice blue', value: '#E0F2FE' },
  { label: 'Mint tint', value: '#DCFCE7' },
  { label: 'Lavender mist', value: '#F3E8FF' },
  { label: 'Cool slate', value: '#E2E8F0' },
];

const PAPER_SIZE_LABELS: Record<PageSetupPreset, string> = {
  a3: 'A3 (11.69 × 16.54 in)',
  a4: 'A4 (8.27 × 11.69 in)',
  a5: 'A5 (5.83 × 8.27 in)',
  b4: 'B4 (9.84 × 13.90 in)',
  b5: 'B5 (6.93 × 9.84 in)',
  executive: 'Executive (7.25 × 10.5 in)',
  folio: 'Folio (8.5 × 13 in)',
  legal: 'Legal (8.5 × 14 in)',
  letter: 'Letter (8.5 × 11 in)',
  statement: 'Statement (5.5 × 8.5 in)',
  tabloid: 'Tabloid (11 × 17 in)',
};

const ORIENTATION_OPTIONS: ReadonlyArray<
  Readonly<{
    label: string;
    value: PageSetupOrientation;
  }>
> = [
  { label: 'Portrait', value: 'portrait' },
  { label: 'Landscape', value: 'landscape' },
];

const PAGELESS_WIDTH_LABELS: Record<PagelessWidthPreset, string> = {
  full: 'Full width',
  medium: 'Medium (760px)',
  narrow: 'Narrow (640px)',
  wide: 'Wide (920px)',
};

const WATERMARK_LAYOUT_LABELS: Record<WatermarkLayout, string> = {
  banner: 'Banner',
  diagonal: 'Diagonal',
  tiled: 'Tiled',
};

const LINE_NUMBER_RESTART_LABELS: Record<LineNumberRestartMode, string> = {
  continuous: 'Continuous',
  newPage: 'Restart each page',
  newSection: 'Restart each section',
};

const LINE_NUMBER_STEPS = [1, 5, 10] as const;

const MARGIN_FIELDS = [
  ['Top', 'top'],
  ['Bottom', 'bottom'],
  ['Left', 'left'],
  ['Right', 'right'],
] as const;

const pxToInchInput = (px: number) =>
  String(Number((px / PX_PER_INCH).toFixed(2)));

const MARGIN_INPUT_RE = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/u;

const parseInchMarginValue = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!MARGIN_INPUT_RE.test(trimmed)) {
    return null;
  }

  const value = Number.parseFloat(trimmed.replace(',', '.'));
  if (!Number.isFinite(value) || value < 0 || value > MAX_MARGIN_INCHES) {
    return null;
  }

  return value;
};

const parseInchMargin = (raw: string): number | null => {
  const value = parseInchMarginValue(raw);
  return value === null ? null : Math.round(value * PX_PER_INCH);
};

const lineStepLabel = (step: number) =>
  step === 1 ? 'Every line' : `Every ${step} lines`;

type FormState = Omit<
  PageSetupApplyPayload,
  'footerMarginPx' | 'headerMarginPx' | 'margins'
> &
  Readonly<{
    footerMarginIn: string;
    headerMarginIn: string;
    margins: Record<keyof PageSetupMargins, string>;
  }>;

const toFormState = (
  values: Partial<PageSetupApplyPayload> | undefined
): FormState => {
  const margins = values?.margins ?? DEFAULT_PAGE_MARGINS;

  return {
    applyTo: values?.applyTo ?? 'whole',
    columns: values?.columns,
    differentFirstPage: values?.differentFirstPage ?? false,
    differentOddEven: values?.differentOddEven ?? false,
    footerMarginIn: pxToInchInput(values?.footerMarginPx ?? 36),
    headerMarginIn: pxToInchInput(values?.headerMarginPx ?? 36),
    lineNumbers: values?.lineNumbers ?? {
      enabled: false,
      restart: 'newPage',
      step: 1,
    },
    margins: {
      bottom: pxToInchInput(margins.bottom),
      left: pxToInchInput(margins.left),
      right: pxToInchInput(margins.right),
      top: pxToInchInput(margins.top),
    },
    mode: values?.mode ?? 'paged',
    orientation: values?.orientation ?? 'portrait',
    pageColor: values?.pageColor ?? null,
    pagelessWidth: values?.pagelessWidth ?? 'medium',
    preset: values?.preset ?? 'letter',
    watermark: values?.watermark ?? {
      enabled: false,
      layout: 'diagonal',
      text: 'CONFIDENTIAL',
    },
  };
};

export function PageSetupDialogContent({
  className,
  defaultValues,
  editor,
  readOnly = false,
  root,
  onApply,
  onCancel,
  onConfigurePageNumbers,
  onEditStory,
  onFieldsRefreshed,
}: PageSetupDialogContentProps) {
  const [form, setForm] = React.useState(() => toFormState(defaultValues));
  const [marginError, setMarginError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const disabled = saving || readOnly;
  const hasSections = Boolean(
    editor && readPageChromeSectionBreaks(editor, root ?? 'main').length > 0
  );

  // Move initial dialog auto-focus off the first segmented tab onto the dialog
  // container so pointer opens do not paint a focus ring on "Pages".
  React.useEffect(() => {
    const focusDialog = () => {
      const dialog = bodyRef.current?.closest<HTMLElement>('[role="dialog"]');
      const active = document.activeElement;

      if (
        dialog &&
        active instanceof HTMLElement &&
        dialog.contains(active) &&
        active.getAttribute('role') === 'tab'
      ) {
        dialog.focus({ preventScroll: true });
      }
    };

    focusDialog();
    const frame = window.requestAnimationFrame(focusDialog);

    return () => window.cancelAnimationFrame(frame);
  }, []);

  const update = (patch: Partial<FormState>) =>
    setForm((prev) => ({ ...prev, ...patch }));
  const setWatermark = (patch: Partial<FormState['watermark']>) =>
    setForm((prev) => ({
      ...prev,
      watermark: { ...prev.watermark, ...patch },
    }));
  const setLineNumbers = (patch: Partial<FormState['lineNumbers']>) =>
    setForm((prev) => ({
      ...prev,
      lineNumbers: { ...prev.lineNumbers, ...patch },
    }));

  const handleApply = async () => {
    const top = parseInchMargin(form.margins.top);
    const bottom = parseInchMargin(form.margins.bottom);
    const left = parseInchMargin(form.margins.left);
    const right = parseInchMargin(form.margins.right);

    const headerMarginPx = parseInchMargin(form.headerMarginIn);
    const footerMarginPx = parseInchMargin(form.footerMarginIn);

    if (
      top === null ||
      bottom === null ||
      left === null ||
      right === null ||
      headerMarginPx === null ||
      footerMarginPx === null
    ) {
      setMarginError(MARGIN_ERROR);
      return;
    }

    setMarginError(null);
    setSaving(true);

    try {
      const { footerMarginIn: _f, headerMarginIn: _h, ...restForm } = form;
      await onApply({
        ...restForm,
        footerMarginPx,
        headerMarginPx,
        margins: { bottom, left, right, top },
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshFields = () => {
    if (!editor || readOnly) return;
    refreshPageChrome(
      editor,
      hasPlugin(editor, PaginationPlugin)
        ? paginationGetPage(editor)
        : undefined,
      { root }
    );
    onFieldsRefreshed?.();
  };

  const activePageColorLabel =
    PAGE_COLOR_SWATCHES.find(
      (swatch) =>
        swatch.value?.toLowerCase() === form.pageColor?.toLowerCase() ||
        (swatch.value === null && form.pageColor === null)
    )?.label ?? 'Custom';

  const pageColorPicker = (
    <div className="space-y-2">
      <div className="flex h-6 items-center justify-between">
        <div className="flex items-center gap-2">
          <Label>Page color</Label>
          <span className="text-xs text-muted-foreground">
            {activePageColorLabel}
          </span>
        </div>
        {form.pageColor !== null && (
          <Button
            className="h-6 px-2 text-xs text-muted-foreground"
            disabled={disabled}
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => update({ pageColor: null })}
          >
            <RotateCcwIcon className="size-3" />
            Reset
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {PAGE_COLOR_SWATCHES.map((swatch) => {
          const selected =
            swatch.value?.toLowerCase() === form.pageColor?.toLowerCase() ||
            (swatch.value === null && form.pageColor === null);

          return (
            <button
              key={swatch.label}
              aria-label={swatch.label}
              aria-pressed={selected}
              className={cn(
                'relative flex size-7 items-center justify-center overflow-hidden rounded-full border border-input outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50',
                swatch.value === null && 'bg-muted/30',
                selected &&
                  'ring-2 ring-primary ring-offset-2 ring-offset-background'
              )}
              disabled={disabled}
              style={
                swatch.value ? { backgroundColor: swatch.value } : undefined
              }
              title={swatch.label}
              type="button"
              onClick={() => update({ pageColor: swatch.value })}
            >
              {swatch.value === null && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0.5 h-[1.5px] -rotate-45 bg-destructive/70"
                />
              )}
              {selected && swatch.value !== null && (
                <CheckIcon className="relative z-10 size-3.5 text-neutral-800" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const watermarkRow = (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-3">
        <Label className="cursor-pointer" htmlFor="page-setup-watermark">
          Watermark
        </Label>
        <Switch
          checked={form.watermark.enabled}
          disabled={disabled}
          id="page-setup-watermark"
          onCheckedChange={(checked) => setWatermark({ enabled: checked })}
        />
      </div>
      {form.watermark.enabled && (
        <div className="grid gap-2 sm:grid-cols-[1fr_128px]">
          <Input
            aria-label="Watermark text"
            className="text-base sm:text-sm pointer-coarse:text-base"
            disabled={disabled}
            maxLength={80}
            placeholder="CONFIDENTIAL"
            value={form.watermark.text}
            onChange={(event) => setWatermark({ text: event.target.value })}
          />
          <Select
            disabled={disabled}
            value={form.watermark.layout}
            onValueChange={(value) => {
              if (
                value === 'diagonal' ||
                value === 'tiled' ||
                value === 'banner'
              ) {
                setWatermark({ layout: value });
              }
            }}
          >
            <SelectTrigger
              aria-label="Watermark layout"
              className="w-full data-[size=default]:h-8"
            >
              <SelectValue>
                {WATERMARK_LAYOUT_LABELS[form.watermark.layout]}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="diagonal">Diagonal</SelectItem>
              <SelectItem value="tiled">Tiled</SelectItem>
              <SelectItem value="banner">Banner</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );

  const lineNumbersRow = (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-3">
        <Label className="cursor-pointer" htmlFor="page-setup-line-numbers">
          Line numbers
        </Label>
        <Switch
          checked={form.lineNumbers.enabled}
          disabled={disabled}
          id="page-setup-line-numbers"
          onCheckedChange={(checked) => setLineNumbers({ enabled: checked })}
        />
      </div>
      {form.lineNumbers.enabled && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Select
            disabled={disabled}
            value={form.lineNumbers.restart}
            onValueChange={(value) => {
              if (
                value === 'continuous' ||
                value === 'newPage' ||
                value === 'newSection'
              ) {
                setLineNumbers({ restart: value });
              }
            }}
          >
            <SelectTrigger
              aria-label="Line number restart"
              className="w-full data-[size=default]:h-8"
            >
              <SelectValue>
                {LINE_NUMBER_RESTART_LABELS[form.lineNumbers.restart]}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="continuous">Continuous</SelectItem>
              <SelectItem value="newPage">Restart each page</SelectItem>
              <SelectItem value="newSection">Restart each section</SelectItem>
            </SelectContent>
          </Select>
          <Select
            disabled={disabled}
            value={String(form.lineNumbers.step)}
            onValueChange={(value) => {
              const step = LINE_NUMBER_STEPS.find(
                (option) => String(option) === value
              );
              if (step) setLineNumbers({ step });
            }}
          >
            <SelectTrigger
              aria-label="Line number interval"
              className="w-full data-[size=default]:h-8"
            >
              <SelectValue>{lineStepLabel(form.lineNumbers.step)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {LINE_NUMBER_STEPS.map((step) => (
                <SelectItem key={step} value={String(step)}>
                  {lineStepLabel(step)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );

  return (
    <DialogContent
      className={cn(
        'flex max-h-[min(85dvh,760px)] flex-col gap-0 overflow-hidden p-4 sm:max-w-[528px] sm:p-6',
        className
      )}
      data-slot="page-setup-dialog"
    >
      <DialogHeader className="-mx-4 shrink-0 border-b px-4 pb-4 sm:-mx-6 sm:px-6">
        <DialogTitle>Page setup</DialogTitle>
        <DialogDescription>
          Configure layout, margins, page color, and document chrome.
        </DialogDescription>
      </DialogHeader>

      <div
        ref={bodyRef}
        className="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 py-4"
      >
        <Tabs
          className="flex-col gap-0"
          value={form.mode}
          onValueChange={(value) => {
            if (value === 'paged' || value === 'pageless') {
              update({ mode: value });
            }
          }}
        >
          <TabsList className="grid h-9 w-full grid-cols-2 p-[3px]">
            <TabsTrigger value="paged">Pages</TabsTrigger>
            <TabsTrigger value="pageless">Pageless</TabsTrigger>
          </TabsList>

          <TabsContent className="space-y-4 pt-4" value="paged">
            {hasSections && (
              <div className="space-y-1.5">
                <Label htmlFor="page-setup-apply-to">Apply to</Label>
                <Select
                  disabled={disabled}
                  value={form.applyTo ?? 'whole'}
                  onValueChange={(value) => {
                    if (value === 'whole' || value === 'section') {
                      update({ applyTo: value });
                    }
                  }}
                >
                  <SelectTrigger
                    className="w-full data-[size=default]:h-8"
                    id="page-setup-apply-to"
                  >
                    <SelectValue>
                      {form.applyTo === 'section'
                        ? 'This section'
                        : 'Whole document'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="whole">Whole document</SelectItem>
                    <SelectItem value="section">This section</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Orientation</Label>
                <div
                  aria-label="Orientation"
                  className="grid h-8 grid-cols-2 items-center rounded-lg bg-muted p-[3px] text-muted-foreground"
                  role="group"
                >
                  {ORIENTATION_OPTIONS.map((option) => {
                    const active = form.orientation === option.value;

                    return (
                      <button
                        key={option.value}
                        aria-pressed={active}
                        className={cn(
                          'inline-flex h-[calc(100%-1px)] items-center justify-center rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap outline-none transition-[color,background-color,border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
                          active
                            ? 'bg-background text-foreground shadow-sm dark:border-input dark:bg-input/30 dark:text-foreground'
                            : 'text-foreground/60 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground'
                        )}
                        disabled={disabled}
                        type="button"
                        onClick={() => update({ orientation: option.value })}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="page-setup-paper-size">Paper size</Label>
                <Select
                  disabled={disabled}
                  value={form.preset}
                  onValueChange={(value) => {
                    const next = PAGE_PRESETS.find((p) => p === value);
                    if (next) update({ preset: next });
                  }}
                >
                  <SelectTrigger
                    className="w-full data-[size=default]:h-8"
                    id="page-setup-paper-size"
                  >
                    <SelectValue>{PAPER_SIZE_LABELS[form.preset]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_PRESETS.map((preset) => (
                      <SelectItem key={preset} value={preset}>
                        {PAPER_SIZE_LABELS[preset]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Margins (inches)</Label>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {MARGIN_FIELDS.map(([label, key]) => (
                  <div key={key} className="space-y-1">
                    <Label
                      className="text-xs font-normal text-muted-foreground"
                      htmlFor={`page-setup-margin-${key}`}
                    >
                      {label}
                    </Label>
                    <Input
                      aria-invalid={marginError ? true : undefined}
                      className="h-8 text-base tabular-nums sm:text-sm pointer-coarse:text-base"
                      disabled={disabled}
                      id={`page-setup-margin-${key}`}
                      inputMode="decimal"
                      lang="en-US"
                      type="text"
                      value={form.margins[key]}
                      onBlur={() => {
                        const parsed = parseInchMarginValue(form.margins[key]);
                        if (parsed === null) return;
                        const normalized = String(Number(parsed.toFixed(2)));
                        if (normalized !== form.margins[key]) {
                          setForm((prev) => ({
                            ...prev,
                            margins: { ...prev.margins, [key]: normalized },
                          }));
                        }
                      }}
                      onChange={(event) => {
                        const { value } = event.target;
                        setMarginError(null);
                        setForm((prev) => ({
                          ...prev,
                          margins: { ...prev.margins, [key]: value },
                        }));
                      }}
                    />
                  </div>
                ))}
              </div>
              {marginError && (
                <p className="text-xs text-destructive" role="alert">
                  {marginError}
                </p>
              )}
            </div>

            {pageColorPicker}

            <Separator />

            <div className="divide-y rounded-lg border">
              <div className="space-y-2.5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label>Headers &amp; footers</Label>
                  <div className="flex items-center gap-1.5">
                    <Button
                      disabled={disabled || !onEditStory}
                      size="xs"
                      type="button"
                      variant="outline"
                      onClick={() =>
                        onEditStory?.('header', {
                          differentFirstPage: form.differentFirstPage,
                          differentOddEven: form.differentOddEven,
                        })
                      }
                    >
                      <PencilLineIcon />
                      Edit header
                    </Button>
                    <Button
                      disabled={disabled || !onEditStory}
                      size="xs"
                      type="button"
                      variant="outline"
                      onClick={() =>
                        onEditStory?.('footer', {
                          differentFirstPage: form.differentFirstPage,
                          differentOddEven: form.differentOddEven,
                        })
                      }
                    >
                      <PencilLineIcon />
                      Edit footer
                    </Button>
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label
                      className="cursor-pointer text-sm font-normal text-foreground"
                      htmlFor="page-setup-different-first"
                    >
                      Different first page
                    </Label>
                    <Switch
                      checked={form.differentFirstPage}
                      disabled={disabled}
                      id="page-setup-different-first"
                      onCheckedChange={(checked) =>
                        update({ differentFirstPage: checked })
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Label
                      className="cursor-pointer text-sm font-normal text-foreground"
                      htmlFor="page-setup-different-odd-even"
                    >
                      Different odd &amp; even
                    </Label>
                    <Switch
                      checked={form.differentOddEven}
                      disabled={disabled}
                      id="page-setup-different-odd-even"
                      onCheckedChange={(checked) =>
                        update({ differentOddEven: checked })
                      }
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <div className="space-y-1">
                      <Label
                        className="text-xs font-normal text-muted-foreground"
                        htmlFor="page-setup-header-margin"
                      >
                        Header from top (in)
                      </Label>
                      <Input
                        className="h-8 text-base tabular-nums sm:text-sm pointer-coarse:text-base"
                        disabled={disabled}
                        id="page-setup-header-margin"
                        inputMode="decimal"
                        lang="en-US"
                        type="text"
                        value={form.headerMarginIn}
                        onChange={(event) => {
                          setMarginError(null);
                          update({ headerMarginIn: event.target.value });
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label
                        className="text-xs font-normal text-muted-foreground"
                        htmlFor="page-setup-footer-margin"
                      >
                        Footer from bottom (in)
                      </Label>
                      <Input
                        className="h-8 text-base tabular-nums sm:text-sm pointer-coarse:text-base"
                        disabled={disabled}
                        id="page-setup-footer-margin"
                        inputMode="decimal"
                        lang="en-US"
                        type="text"
                        value={form.footerMarginIn}
                        onChange={(event) => {
                          setMarginError(null);
                          update({ footerMarginIn: event.target.value });
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 p-3">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="page-setup-columns">Columns</Label>
                  <Select
                    disabled={disabled}
                    value={String(form.columns?.count ?? 1)}
                    onValueChange={(value) => {
                      const count = Number(value);
                      if (count === 1) update({ columns: undefined });
                      else if (count === 2 || count === 3) {
                        update({
                          columns: {
                            count,
                            separator: form.columns?.separator ?? false,
                            spacePx: form.columns?.spacePx ?? 24,
                          },
                        });
                      }
                    }}
                  >
                    <SelectTrigger
                      className="w-32 data-[size=default]:h-8"
                      id="page-setup-columns"
                    >
                      <SelectValue>
                        {(form.columns?.count ?? 1) === 1
                          ? '1 column'
                          : `${form.columns?.count ?? 1} columns`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">1 column</SelectItem>
                      <SelectItem value="2">2 columns</SelectItem>
                      <SelectItem value="3">3 columns</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {(form.columns?.count ?? 1) > 1 && (
                  <div className="flex items-center justify-between gap-3">
                    <Label
                      className="cursor-pointer text-sm font-normal text-foreground"
                      htmlFor="page-setup-column-separator"
                    >
                      Line between columns
                    </Label>
                    <Switch
                      checked={form.columns?.separator === true}
                      disabled={disabled}
                      id="page-setup-column-separator"
                      onCheckedChange={(separator) =>
                        update({
                          columns: {
                            count: form.columns?.count ?? 2,
                            separator,
                            spacePx: form.columns?.spacePx ?? 24,
                          },
                        })
                      }
                    />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 p-3">
                <Label>Page numbers</Label>
                <Button
                  disabled={disabled || !onConfigurePageNumbers}
                  size="xs"
                  type="button"
                  variant="outline"
                  onClick={onConfigurePageNumbers}
                >
                  Configure
                </Button>
              </div>

              {watermarkRow}
              {lineNumbersRow}
            </div>
          </TabsContent>

          <TabsContent className="space-y-4 pt-4" value="pageless">
            <p className="text-sm text-muted-foreground">
              Remove page breaks so wide tables, images, and text flow
              continuously across the viewport.
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="page-setup-pageless-width">Content width</Label>
              <Select
                disabled={disabled}
                value={form.pagelessWidth}
                onValueChange={(value) => {
                  if (
                    value === 'narrow' ||
                    value === 'medium' ||
                    value === 'wide' ||
                    value === 'full'
                  ) {
                    update({ pagelessWidth: value });
                  }
                }}
              >
                <SelectTrigger
                  className="w-full data-[size=default]:h-8"
                  id="page-setup-pageless-width"
                >
                  <SelectValue>
                    {PAGELESS_WIDTH_LABELS[form.pagelessWidth]}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="narrow">
                    {PAGELESS_WIDTH_LABELS.narrow}
                  </SelectItem>
                  <SelectItem value="medium">
                    {PAGELESS_WIDTH_LABELS.medium}
                  </SelectItem>
                  <SelectItem value="wide">
                    {PAGELESS_WIDTH_LABELS.wide}
                  </SelectItem>
                  <SelectItem value="full">
                    {PAGELESS_WIDTH_LABELS.full}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {pageColorPicker}

            <div className="divide-y rounded-lg border">
              {watermarkRow}
              {lineNumbersRow}
            </div>
          </TabsContent>
        </Tabs>
      </div>

      <DialogFooter className="-mx-4 -mb-4 shrink-0 flex-row flex-wrap items-center gap-2 border-t px-4 py-4 sm:-mx-6 sm:-mb-6 sm:px-6">
        {editor && form.mode === 'paged' && (
          <div className="-ml-2.5 flex flex-wrap items-center gap-1 text-muted-foreground">
            <Button
              className="max-sm:h-9"
              disabled={disabled}
              size="sm"
              type="button"
              variant="ghost"
              onClick={handleRefreshFields}
            >
              <RefreshCwIcon />
              Refresh fields
            </Button>
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            disabled={saving}
            type="button"
            variant="outline"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            className="bg-clip-border"
            disabled={disabled}
            type="button"
            variant="default"
            onClick={() => void handleApply()}
          >
            {saving ? 'Saving…' : 'OK'}
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  );
}

export function PageSetupDialog({
  open,
  onApply,
  onOpenChange,
  ...props
}: PageSetupDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <PageSetupDialogContent
          {...props}
          onApply={async (payload) => {
            await onApply(payload);
            onOpenChange(false);
          }}
          onCancel={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}
