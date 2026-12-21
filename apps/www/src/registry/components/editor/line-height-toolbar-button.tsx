'use client';

import { WrapText } from 'lucide-react';
import { BaseLineHeightPlugin, BasePageFlowPlugin, ElementApi } from 'platejs';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useSelectionFragmentProp,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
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

export function LineHeightToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { installed } = editor.plugin(BaseLineHeightPlugin);
  const pageFlowInstalled = editor.plugin(BasePageFlowPlugin).installed;
  const beforeInputId = React.useId();
  const afterInputId = React.useId();

  const value = useSelectionFragmentProp({
    getProp: (node) =>
      ElementApi.isElement(node) ? (node.lineHeight ?? 'default') : undefined,
  });

  const spacingState = useEditorSelector(
    (current) => {
      const blocks = current.read.selection()
        ? current.read.nodes.blocks({ mode: 'lowest' })
        : [];
      const first = blocks[0]?.[0];

      if (!first || !ElementApi.isElement(first)) {
        return {
          keepWithNext: false,
          spaceAfter: undefined as number | undefined,
          spaceBefore: undefined as number | undefined,
        };
      }

      const spaceBefore =
        typeof first.spaceBefore === 'number' ? first.spaceBefore : undefined;
      const spaceAfter =
        typeof first.spaceAfter === 'number' ? first.spaceAfter : undefined;
      const keepWithNext = first.keepWithNext === true;

      return { keepWithNext, spaceAfter, spaceBefore };
    },
    { dependsOn: ['document', 'selection'] }
  );

  const [open, setOpen] = React.useState(false);
  const [draftBefore, setDraftBefore] = React.useState('');
  const [draftAfter, setDraftAfter] = React.useState('');

  if (!installed) return null;

  const hasSpaceBefore =
    spacingState.spaceBefore !== undefined && spacingState.spaceBefore > 0;
  const hasSpaceAfter =
    spacingState.spaceAfter !== undefined && spacingState.spaceAfter > 0;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setDraftBefore(pxToPtDisplay(spacingState.spaceBefore));
      setDraftAfter(pxToPtDisplay(spacingState.spaceAfter));
    }
  };

  const handleApplySpacing = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (editor.read.view.isReadOnly()) return;

    const before = parsePtInputToPx(draftBefore);
    const after = parsePtInputToPx(draftAfter);

    if (before === undefined || after === undefined) return;

    editor.plugin(BaseLineHeightPlugin).update.setSpacing({ after, before });
    setOpen(false);
    editor.api.dom.focus();
  };

  const handleResetSpacing = () => {
    if (editor.read.view.isReadOnly()) return;

    editor.plugin(BaseLineHeightPlugin).update.clearSpacing();
    setDraftBefore('');
    setDraftAfter('');
    setOpen(false);
    editor.api.dom.focus();
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger disabled={readOnly}>
        <ToolbarButton
          disabled={readOnly}
          pressed={open}
          tooltip="Line & paragraph spacing"
          isDropdown
        >
          <WrapText />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="w-60"
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <DropdownMenuRadioGroup
          value={
            typeof value === 'number' || value === 'default'
              ? String(value)
              : ''
          }
          onValueChange={(newValue) => {
            if (editor.read.view.isReadOnly()) return;

            const lineHeight = editor.plugin(BaseLineHeightPlugin);

            if (newValue === 'default') lineHeight.update.clear();
            else lineHeight.update.set(Number(newValue));
          }}
        >
          <DropdownMenuRadioItem className="min-w-[180px]" value="default">
            Default
          </DropdownMenuRadioItem>
          {PRESETS.map((preset) => (
            <DropdownMenuRadioItem
              key={preset}
              className="min-w-[180px]"
              value={String(preset)}
            >
              {preset}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onSelect={() => {
            if (editor.read.view.isReadOnly()) return;

            editor.plugin(BaseLineHeightPlugin).update.setSpacing({
              before: hasSpaceBefore ? null : DEFAULT_PARAGRAPH_SPACING_PX,
            });
          }}
        >
          {hasSpaceBefore
            ? 'Remove space before paragraph'
            : 'Add space before paragraph'}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            if (editor.read.view.isReadOnly()) return;

            editor.plugin(BaseLineHeightPlugin).update.setSpacing({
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
              checked={spacingState.keepWithNext}
              onCheckedChange={(checked) => {
                if (editor.read.view.isReadOnly()) return;

                editor
                  .plugin(BasePageFlowPlugin)
                  .update.setKeepWithNext(checked ? true : null);
              }}
            >
              Keep with next
            </DropdownMenuCheckboxItem>
          </>
        )}

        <DropdownMenuSeparator />

        <form className="flex flex-col gap-2 p-2" onSubmit={handleApplySpacing}>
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
                placeholder="0"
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
                placeholder="0"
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
              size="xs"
              type="button"
              variant="ghost"
              onClick={handleResetSpacing}
            >
              Reset
            </Button>
            <Button size="xs" type="submit" variant="secondary">
              Apply
            </Button>
          </div>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
