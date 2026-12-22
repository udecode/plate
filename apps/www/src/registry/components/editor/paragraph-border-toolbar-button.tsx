'use client';

import { cn } from 'cn';
import { CheckIcon, FrameIcon, RotateCcwIcon } from 'lucide-react';
import {
  ElementApi,
  isParagraphBorder,
  isParagraphShading,
  normalizeParagraphBorder,
  type ParagraphBorder,
  type ParagraphBorderStyle,
  SelectionApi,
} from 'platejs';
import {
  ParagraphBorderPlugin,
  ParagraphShadingPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { sameColor } from '@/registry/lib/editor-colors';

type BorderSideKey = 'between' | 'bottom' | 'left' | 'right' | 'top';

type BorderDraft = {
  color: string | undefined;
  padding: number;
  style: ParagraphBorderStyle;
  width: number;
};

const BORDER_WIDTHS = [1, 1.5, 2, 3, 4] as const;
const BORDER_PADDINGS = [0, 4, 8, 12, 16] as const;

const BORDER_STYLE_OPTIONS: ReadonlyArray<{
  label: string;
  value: ParagraphBorderStyle;
}> = [
  { label: 'Solid', value: 'solid' },
  { label: 'Dashed', value: 'dashed' },
  { label: 'Dotted', value: 'dotted' },
];

const BORDER_SIDE_OPTIONS: ReadonlyArray<{
  key: BorderSideKey;
  label: string;
}> = [
  { key: 'top', label: 'Top border' },
  { key: 'bottom', label: 'Bottom border' },
  { key: 'left', label: 'Left border' },
  { key: 'right', label: 'Right border' },
  { key: 'between', label: 'Between paragraphs' },
];

const BORDER_COLORS: ReadonlyArray<{
  label: string;
  value: string;
}> = [
  { label: 'Slate', value: '#64748b' },
  { label: 'Blue', value: '#2563eb' },
  { label: 'Emerald', value: '#059669' },
  { label: 'Amber', value: '#d97706' },
  { label: 'Rose', value: '#e11d48' },
  { label: 'Violet', value: '#7c3aed' },
  { label: 'Charcoal', value: '#334155' },
];

const SHADING_COLORS: ReadonlyArray<{
  label: string;
  value: string;
}> = [
  { label: 'Soft slate', value: 'rgba(148, 163, 184, 0.16)' },
  { label: 'Soft blue', value: 'rgba(59, 130, 246, 0.14)' },
  { label: 'Soft emerald', value: 'rgba(16, 185, 129, 0.14)' },
  { label: 'Soft amber', value: 'rgba(245, 158, 11, 0.16)' },
  { label: 'Soft rose', value: 'rgba(244, 63, 94, 0.14)' },
  { label: 'Soft violet', value: 'rgba(139, 92, 246, 0.14)' },
  { label: 'Soft cyan', value: 'rgba(6, 182, 212, 0.14)' },
];

const DEFAULT_DRAFT: BorderDraft = {
  color: '#64748b',
  padding: 8,
  style: 'solid',
  width: 1,
};

function BorderSideIcon({ side }: { side: BorderSideKey }) {
  return (
    <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 16 16">
      <rect
        height="11"
        rx="1"
        stroke="currentColor"
        strokeDasharray="2 1.5"
        strokeOpacity="0.35"
        strokeWidth="1"
        width="11"
        x="2.5"
        y="2.5"
      />
      {side === 'top' && (
        <line
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
          x1="2.5"
          x2="13.5"
          y1="2.5"
          y2="2.5"
        />
      )}
      {side === 'bottom' && (
        <line
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
          x1="2.5"
          x2="13.5"
          y1="13.5"
          y2="13.5"
        />
      )}
      {side === 'left' && (
        <line
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
          x1="2.5"
          x2="2.5"
          y1="2.5"
          y2="13.5"
        />
      )}
      {side === 'right' && (
        <line
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
          x1="13.5"
          x2="13.5"
          y1="2.5"
          y2="13.5"
        />
      )}
      {side === 'between' && (
        <line
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
          x1="2.5"
          x2="13.5"
          y1="8"
          y2="8"
        />
      )}
    </svg>
  );
}

type ParagraphStyleState = Readonly<{
  border: ParagraphBorder | undefined;
  shading: string | undefined;
}>;

const NO_PARAGRAPH_STYLE: ParagraphStyleState = {
  border: undefined,
  shading: undefined,
};

export function ParagraphBorderToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton
        tooltip="Borders and shading"
        {...props}
        disabled
        isDropdown
      >
        <FrameIcon />
      </ToolbarButton>
    );
  }

  return <MountedParagraphBorderToolbarButton {...props} />;
}

function MountedParagraphBorderToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<BorderDraft>(DEFAULT_DRAFT);

  useYieldFloatingToolbar(open);

  const installed = useEditorSelector(
    (current) => ({
      border: current.plugin(ParagraphBorderPlugin).installed,
      shading: current.plugin(ParagraphShadingPlugin).installed,
    }),
    {
      dependsOn: 'configuration',
      equalityFn: (left, right) =>
        left.border === right.border && left.shading === right.shading,
    }
  );

  const selectionState = useEditorSelector(
    (current): ParagraphStyleState => {
      const selection = current.read.selection();

      if (!selection) return NO_PARAGRAPH_STYLE;

      const firstBlock = current.read.nodes.blocks({
        mode: 'lowest',
        root: SelectionApi.root(selection),
      })[0]?.[0];

      if (!firstBlock || !ElementApi.isElement(firstBlock)) {
        return NO_PARAGRAPH_STYLE;
      }

      return {
        border: isParagraphBorder(firstBlock.paragraphBorder)
          ? firstBlock.paragraphBorder
          : undefined,
        shading: isParagraphShading(firstBlock.paragraphShading)
          ? firstBlock.paragraphShading
          : undefined,
      };
    },
    {
      dependsOn: ['document', 'selection'],
      equalityFn: (left, right) =>
        left.border === right.border && left.shading === right.shading,
    }
  );

  if (!installed.border && !installed.shading) return null;

  const activeBorder = selectionState.border;
  const activeShading = selectionState.shading;
  const hasActiveStyle = Boolean(activeBorder || activeShading);
  const effectiveWidth = activeBorder?.width ?? draft.width;
  const effectiveStyle = activeBorder?.style ?? draft.style;
  const effectiveColor = activeBorder ? activeBorder.color : draft.color;
  const effectivePadding = activeBorder?.padding ?? draft.padding;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen && activeBorder) {
      setDraft({
        color: activeBorder.color,
        padding: activeBorder.padding ?? 0,
        style: activeBorder.style ?? 'solid',
        width: activeBorder.width ?? 1,
      });
    }
  };

  const canApply = () =>
    !editor.read.view.isReadOnly() && editor.read.selection() !== null;

  const applyBorder = (next: ParagraphBorder | undefined) => {
    if (!canApply() || !installed.border) return;

    const normalized = normalizeParagraphBorder(next);
    const borderPlugin = editor.plugin(ParagraphBorderPlugin);

    if (!normalized) {
      borderPlugin.update.clear();
    } else {
      borderPlugin.update.set(normalized);
    }
  };

  const toggleSide = (side: BorderSideKey) => {
    const base: ParagraphBorder = activeBorder ?? {
      color: draft.color,
      padding: draft.padding,
      style: draft.style,
      width: draft.width,
    };

    applyBorder({
      ...base,
      [side]: !base[side],
    });
  };

  const updateBorderOption = (patch: Partial<BorderDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    if (activeBorder) {
      applyBorder({
        ...activeBorder,
        ...patch,
      });
    }
  };

  const applyPreset = (preset: 'box' | 'callout') => {
    if (!canApply()) return;

    if (preset === 'box') {
      const next: ParagraphBorder = {
        bottom: true,
        color: effectiveColor ?? '#64748b',
        left: true,
        padding: effectivePadding || 8,
        right: true,
        style: effectiveStyle,
        top: true,
        width: effectiveWidth,
      };

      setDraft({
        color: next.color,
        padding: next.padding ?? 8,
        style: next.style ?? 'solid',
        width: next.width ?? 1,
      });
      applyBorder(next);

      return;
    }

    const calloutBorder: ParagraphBorder = {
      color: '#2563eb',
      left: true,
      padding: 12,
      style: 'solid',
      width: 3,
    };

    setDraft({
      color: calloutBorder.color,
      padding: 12,
      style: 'solid',
      width: 3,
    });
    editor.update((tx) => {
      if (installed.border) {
        tx.plugin(ParagraphBorderPlugin).set(calloutBorder);
      }
      if (installed.shading) {
        tx.plugin(ParagraphShadingPlugin).set('rgba(59, 130, 246, 0.14)');
      }
    });
  };

  const applyShading = (color: string | null) => {
    if (!canApply() || !installed.shading) return;

    const shadingPlugin = editor.plugin(ParagraphShadingPlugin);

    if (color === null) {
      shadingPlugin.update.clear();
    } else {
      shadingPlugin.update.set(color);
    }
  };

  const handleReset = () => {
    if (!canApply()) return;

    editor.update((tx) => {
      if (installed.border) tx.plugin(ParagraphBorderPlugin).clear();
      if (installed.shading) tx.plugin(ParagraphShadingPlugin).clear();
    });
  };

  const indicatorColor = activeBorder?.color ?? activeShading;

  return (
    <FloatingPopover open={open} onOpenChange={handleOpenChange}>
      <FloatingPopoverTrigger>
        <ToolbarButton
          tooltip="Borders and shading"
          {...props}
          data-paragraph-border-active={hasActiveStyle ? '' : undefined}
          data-slot="paragraph-border-toolbar-button"
          disabled={props.disabled || readOnly}
          pressed={open || hasActiveStyle}
          isDropdown
        >
          <span className="relative inline-flex">
            <FrameIcon />
            {hasActiveStyle && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 -bottom-1 h-[3px] rounded-full"
                data-slot="paragraph-border-indicator"
                style={{
                  backgroundColor: indicatorColor ?? 'currentColor',
                }}
              />
            )}
          </span>
        </ToolbarButton>
      </FloatingPopoverTrigger>

      <FloatingPopoverContent
        align="start"
        className="w-[280px] p-3"
        data-editor-keep-selection-visible=""
        data-slot="paragraph-border-popover"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <div className="flex flex-col gap-3">
          {installed.border && (
            <>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    Border position
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      className="h-6 px-1.5 text-xs"
                      size="xs"
                      type="button"
                      variant="ghost"
                      onClick={() => applyPreset('box')}
                    >
                      Box
                    </Button>
                    <Button
                      className="h-6 px-1.5 text-xs"
                      size="xs"
                      type="button"
                      variant="ghost"
                      onClick={() => applyPreset('callout')}
                    >
                      Left bar
                    </Button>
                  </div>
                </div>
                <div
                  aria-label="Border position"
                  className="grid grid-cols-5 gap-1"
                  role="group"
                >
                  {BORDER_SIDE_OPTIONS.map((option) => {
                    const active = Boolean(activeBorder?.[option.key]);

                    return (
                      <Button
                        key={option.key}
                        aria-label={option.label}
                        aria-pressed={active}
                        className={cn(
                          'h-8 px-0',
                          active && 'bg-accent text-accent-foreground'
                        )}
                        data-side={option.key}
                        size="sm"
                        title={option.label}
                        type="button"
                        variant={active ? 'secondary' : 'outline'}
                        onClick={() => toggleSide(option.key)}
                      >
                        <BorderSideIcon side={option.key} />
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Border width
                </span>
                <div
                  aria-label="Border width"
                  className="grid grid-cols-5 gap-1"
                  role="group"
                >
                  {BORDER_WIDTHS.map((width) => {
                    const selected = effectiveWidth === width;

                    return (
                      <Button
                        key={width}
                        aria-pressed={selected}
                        className="h-7 px-0 text-xs tabular-nums"
                        size="xs"
                        type="button"
                        variant={selected ? 'secondary' : 'outline'}
                        onClick={() => updateBorderOption({ width })}
                      >
                        {width}px
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Border dash
                </span>
                <div
                  aria-label="Border dash"
                  className="grid grid-cols-3 gap-1"
                  role="group"
                >
                  {BORDER_STYLE_OPTIONS.map((option) => {
                    const selected = effectiveStyle === option.value;

                    return (
                      <Button
                        key={option.value}
                        aria-label={option.label}
                        aria-pressed={selected}
                        className="h-7 gap-1.5 px-2 text-xs"
                        size="xs"
                        type="button"
                        variant={selected ? 'secondary' : 'outline'}
                        onClick={() =>
                          updateBorderOption({ style: option.value })
                        }
                      >
                        <span
                          aria-hidden="true"
                          className="inline-block h-0 w-4 border-t-2 border-current"
                          style={{ borderTopStyle: option.value }}
                        />
                        <span>{option.label}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Border color
                </span>
                <div
                  aria-label="Border color"
                  className="flex flex-wrap items-center gap-1.5"
                  role="group"
                >
                  <button
                    aria-label="Default border color"
                    aria-pressed={effectiveColor === undefined}
                    className={cn(
                      'flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                      effectiveColor === undefined &&
                        'ring-2 ring-ring ring-offset-1 ring-offset-popover'
                    )}
                    title="Default border color"
                    type="button"
                    onClick={() => updateBorderOption({ color: undefined })}
                  >
                    <RotateCcwIcon className="size-3" />
                  </button>
                  {BORDER_COLORS.map((swatch) => {
                    const selected =
                      !!effectiveColor &&
                      sameColor(effectiveColor, swatch.value);

                    return (
                      <button
                        key={swatch.value}
                        aria-label={`Border color ${swatch.label}`}
                        aria-pressed={selected}
                        className={cn(
                          'flex size-6 cursor-pointer items-center justify-center rounded-full border border-foreground/15 text-white transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                          selected &&
                            'ring-2 ring-ring ring-offset-1 ring-offset-popover'
                        )}
                        style={{ backgroundColor: swatch.value }}
                        title={swatch.label}
                        type="button"
                        onClick={() =>
                          updateBorderOption({ color: swatch.value })
                        }
                      >
                        {selected && <CheckIcon className="size-3" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Paragraph padding
                </span>
                <div
                  aria-label="Paragraph padding"
                  className="grid grid-cols-5 gap-1"
                  role="group"
                >
                  {BORDER_PADDINGS.map((padding) => {
                    const selected = effectivePadding === padding;

                    return (
                      <Button
                        key={padding}
                        aria-pressed={selected}
                        className="h-7 px-0 text-xs tabular-nums"
                        size="xs"
                        type="button"
                        variant={selected ? 'secondary' : 'outline'}
                        onClick={() => updateBorderOption({ padding })}
                      >
                        {padding}px
                      </Button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {installed.shading && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Paragraph shading
              </span>
              <div
                aria-label="Paragraph shading"
                className="flex flex-wrap items-center gap-1.5"
                role="group"
              >
                <button
                  aria-label="No shading"
                  aria-pressed={!activeShading}
                  className={cn(
                    'flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-xs font-medium text-muted-foreground transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    !activeShading &&
                      'ring-2 ring-ring ring-offset-1 ring-offset-popover'
                  )}
                  title="No shading"
                  type="button"
                  onClick={() => applyShading(null)}
                >
                  ×
                </button>
                {SHADING_COLORS.map((swatch) => {
                  const selected =
                    !!activeShading && sameColor(activeShading, swatch.value);

                  return (
                    <button
                      key={swatch.value}
                      aria-label={`Shading ${swatch.label}`}
                      aria-pressed={selected}
                      className={cn(
                        'flex size-6 cursor-pointer items-center justify-center rounded-full border border-foreground/15 text-foreground transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                        selected &&
                          'ring-2 ring-ring ring-offset-1 ring-offset-popover'
                      )}
                      style={{ backgroundColor: swatch.value }}
                      title={swatch.label}
                      type="button"
                      onClick={() => applyShading(swatch.value)}
                    >
                      {selected && <CheckIcon className="size-3" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-border pt-2">
            <Button
              disabled={!hasActiveStyle}
              size="xs"
              type="button"
              variant="ghost"
              onClick={handleReset}
            >
              <RotateCcwIcon className="size-3.5" />
              <span>Reset</span>
            </Button>
            <Button
              size="xs"
              type="button"
              variant="secondary"
              onClick={() => {
                setOpen(false);
                editor.api.dom.focus();
              }}
            >
              Done
            </Button>
          </div>
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
