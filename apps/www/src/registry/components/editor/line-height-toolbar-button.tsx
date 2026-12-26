'use client';

import { WrapText } from 'lucide-react';
import {
  LineHeightPlugin,
  PageFlowPlugin,
  focusEditor,
  lineHeightClear,
  lineHeightClearSpacing,
  lineHeightSet,
  lineHeightSetSpacing,
  nodesBlocks,
  pageFlowSetKeepLinesTogether,
  pageFlowSetKeepWithNext,
  pageFlowSetPageBreakBefore,
  pageFlowSetWidowControl,
  pointsEnd,
  selectionGet,
  selectionSet,
  hasPlugin,
} from 'platejs';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

const PRESETS = [1, 1.2, 1.5, 2, 3];
const DEFAULT_PARAGRAPH_SPACING_PX = 16;
const PX_PER_PT = 4 / 3;

const pxToPtDisplay = (px: number | undefined): string => {
  if (px === undefined || !Number.isFinite(px)) return '';
  const pt = Math.round((px / PX_PER_PT) * 10) / 10;

  return String(pt);
};

const parsePtInputToPx = (raw: string): number | null | undefined => {
  const trimmed = raw.trim();

  if (trimmed === '') return null;
  const pt = Number(trimmed);

  if (!Number.isFinite(pt) || pt < 0) return undefined;

  return Math.round(pt * PX_PER_PT * 100) / 100;
};

const getTargetBlocks = (editor: Editor) =>
  selectionGet(editor)
    ? nodesBlocks(editor, { mode: 'lowest' })
    : nodesBlocks(editor, { at: [0], mode: 'lowest' }).slice(0, 1);

const ensureSelection = (editor: Editor) => {
  if (selectionGet(editor)) return;

  const block = getTargetBlocks(editor)[0];
  const point = block && pointsEnd(editor, block[1]);

  if (point && !editor.state.readOnly) {
    editor.update((tx) => {
      selectionSet(tx, point);
    });
  }
};

export function LineHeightToolbarButton({
  showLabel = false,
  ...props
}: React.ComponentProps<typeof ToolbarButton> & {
  showLabel?: boolean;
} = {}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const installed = hasPlugin(editor, LineHeightPlugin);
  const pageFlowInstalled = hasPlugin(editor, PageFlowPlugin);
  const beforeInputId = React.useId();
  const afterInputId = React.useId();

  const {
    canReset,
    keepLinesTogether,
    keepWithNext,
    lineHeight,
    pageBreakBefore,
    spaceAfter,
    spaceBefore,
    widowControl,
  } = useEditorSelector(
    (current) => {
      const blocks = getTargetBlocks(current).map(([node]) => node);
      const first = blocks[0];
      const firstLineHeight = first?.lineHeight ?? 'default';

      return {
        canReset: blocks.some(
          (node) =>
            node.spaceBefore !== undefined || node.spaceAfter !== undefined
        ),
        keepLinesTogether: first?.keepLinesTogether === true,
        keepWithNext: first?.keepWithNext === true,
        lineHeight:
          first &&
          (typeof firstLineHeight === 'number' ||
            firstLineHeight === 'default') &&
          blocks.every(
            (node) => (node.lineHeight ?? 'default') === firstLineHeight
          )
            ? firstLineHeight
            : undefined,
        pageBreakBefore: first?.pageBreakBefore === true,
        spaceAfter:
          typeof first?.spaceAfter === 'number' ? first.spaceAfter : undefined,
        spaceBefore:
          typeof first?.spaceBefore === 'number'
            ? first.spaceBefore
            : undefined,
        widowControl: first?.widowControl !== false,
      };
    },
    { dependsOn: ['document', 'selection'] }
  );

  const [open, setOpen] = React.useState(false);
  const [draftBefore, setDraftBefore] = React.useState('');
  const [draftAfter, setDraftAfter] = React.useState('');

  if (!installed) return null;

  const isDisabled = Boolean(props.disabled || readOnly);
  const hasSpaceBefore = spaceBefore !== undefined && spaceBefore > 0;
  const hasSpaceAfter = spaceAfter !== undefined && spaceAfter > 0;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      ensureSelection(editor);
      focusEditor(editor, { preventScroll: true });
      setDraftBefore(pxToPtDisplay(spaceBefore));
      setDraftAfter(pxToPtDisplay(spaceAfter));
    }
  };

  const handleApplySpacing = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (editor.state.readOnly) return;

    const before = parsePtInputToPx(draftBefore);
    const after = parsePtInputToPx(draftAfter);

    if (before === undefined || after === undefined) return;

    ensureSelection(editor);
    lineHeightSetSpacing(editor, { after, before });
    setOpen(false);
    focusEditor(editor, { preventScroll: true });
  };

  const handleResetSpacing = () => {
    if (editor.state.readOnly) return;

    ensureSelection(editor);
    lineHeightClearSpacing(editor);
    setDraftBefore('');
    setDraftAfter('');
    setOpen(false);
    focusEditor(editor, { preventScroll: true });
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger disabled={isDisabled}>
        <ToolbarButton
          {...props}
          disabled={isDisabled}
          pressed={open}
          tooltip="Line & paragraph spacing"
          isDropdown
        >
          <WrapText />
          {showLabel && (
            <>
              <span className="text-xs font-medium">Spacing</span>
              {lineHeight !== undefined && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {typeof lineHeight === 'number'
                    ? Number(lineHeight.toFixed(2))
                    : 'Default'}
                </span>
              )}
            </>
          )}
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="w-70"
        align="start"
        sideOffset={6}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor, { preventScroll: true });
        }}
      >
        <DropdownMenuRadioGroup
          aria-label="Line height"
          value={lineHeight === undefined ? '' : String(lineHeight)}
          onValueChange={(newValue) => {
            if (editor.state.readOnly) return;

            ensureSelection(editor);
            if (newValue === 'default') lineHeightClear(editor);
            else lineHeightSet(editor, Number(newValue));
          }}
        >
          <DropdownMenuLabel
            className="py-1 text-xs font-medium text-muted-foreground"
            inset
          >
            Line height
          </DropdownMenuLabel>
          <DropdownMenuRadioItem className="py-1" value="default">
            Default
          </DropdownMenuRadioItem>
          {PRESETS.map((preset) => (
            <DropdownMenuRadioItem
              key={preset}
              className="py-1"
              value={String(preset)}
            >
              {preset}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          className="py-1"
          inset
          onSelect={() => {
            if (editor.state.readOnly) return;

            ensureSelection(editor);
            lineHeightSetSpacing(editor, {
              before: hasSpaceBefore ? null : DEFAULT_PARAGRAPH_SPACING_PX,
            });
          }}
        >
          {hasSpaceBefore
            ? 'Remove space before paragraph'
            : 'Add space before paragraph'}
        </DropdownMenuItem>
        <DropdownMenuItem
          className="py-1"
          inset
          onSelect={() => {
            if (editor.state.readOnly) return;

            ensureSelection(editor);
            lineHeightSetSpacing(editor, {
              after: hasSpaceAfter ? null : DEFAULT_PARAGRAPH_SPACING_PX,
            });
          }}
        >
          {hasSpaceAfter
            ? 'Remove space after paragraph'
            : 'Add space after paragraph'}
        </DropdownMenuItem>

        {pageFlowInstalled && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={keepWithNext}
              className="py-1"
              onCheckedChange={(checked) => {
                if (editor.state.readOnly) return;

                ensureSelection(editor);
                pageFlowSetKeepWithNext(editor, checked ? true : null);
              }}
            >
              Keep with next
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={keepLinesTogether}
              className="py-1"
              onCheckedChange={(checked) => {
                if (editor.state.readOnly) return;

                ensureSelection(editor);
                pageFlowSetKeepLinesTogether(editor, checked ? true : null);
              }}
            >
              Keep lines together
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={widowControl}
              className="py-1"
              onCheckedChange={(checked) => {
                if (editor.state.readOnly) return;

                ensureSelection(editor);
                pageFlowSetWidowControl(editor, checked ? null : false);
              }}
            >
              Prevent single lines
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={pageBreakBefore}
              className="py-1"
              onCheckedChange={(checked) => {
                if (editor.state.readOnly) return;

                ensureSelection(editor);
                pageFlowSetPageBreakBefore(editor, checked ? true : null);
              }}
            >
              Add page break before
            </DropdownMenuCheckboxItem>
          </>
        )}

        <DropdownMenuSeparator />

        <form
          className="flex flex-col gap-2 py-2 ps-8 pe-3"
          onSubmit={handleApplySpacing}
        >
          <div className="text-xs font-medium text-muted-foreground">
            Custom paragraph spacing (pt)
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label
                className="text-xs text-muted-foreground"
                htmlFor={beforeInputId}
              >
                Before
              </label>
              <Input
                id={beforeInputId}
                className="h-7 px-2 text-xs"
                min={0}
                placeholder="—"
                step="any"
                type="number"
                value={draftBefore}
                onChange={(event) => setDraftBefore(event.target.value)}
                // Keep dropdown typeahead from intercepting numeric edits.
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') event.stopPropagation();
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                className="text-xs text-muted-foreground"
                htmlFor={afterInputId}
              >
                After
              </label>
              <Input
                id={afterInputId}
                className="h-7 px-2 text-xs"
                min={0}
                placeholder="—"
                step="any"
                type="number"
                value={draftAfter}
                onChange={(event) => setDraftAfter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') event.stopPropagation();
                }}
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-1.5 pt-0.5">
            <Button
              className="h-7 px-2.5 text-xs"
              disabled={!canReset}
              size="xs"
              type="button"
              variant="ghost"
              onClick={handleResetSpacing}
            >
              Reset
            </Button>
            <Button
              className="h-7 px-2.5 text-xs"
              size="xs"
              type="submit"
              variant="default"
            >
              Apply
            </Button>
          </div>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
