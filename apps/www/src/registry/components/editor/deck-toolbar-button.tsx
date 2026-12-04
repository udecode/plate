'use client';

import { FileText, Frame, Play, Sparkles } from 'lucide-react';
import type { BasePluginInput } from 'platejs';
import { useModelEditor } from 'platejs/react';
import * as React from 'react';

import {
  DeckLayoutPanel,
  type DeckOutlineAiGenerator,
} from '@/registry/components/editor/deck';
import {
  DEFAULT_DECK_PRESENTATION,
  DeckPresenter,
  printDeck,
} from '@/registry/components/editor/deck-presenter';
import type {
  DeckSplitMode,
  ProjectDeckOptions,
} from '@/registry/components/editor/deck-projection';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

export type DeckToolbarButtonProps = Readonly<{
  channelId?: string;
  layoutGenerator?: DeckOutlineAiGenerator;
  options?: ProjectDeckOptions;
  presentation?: readonly BasePluginInput[];
  projection?: 'accepted' | 'proposed';
}>;

/**
 * Toolbar menu to launch full-screen presentation mode over headings and board
 * frames, present board frames only, generate slide layouts from an outline,
 * or print slides to 16:9 PDF.
 */
export function DeckToolbarButton({
  channelId,
  layoutGenerator,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  projection = 'accepted',
}: DeckToolbarButtonProps) {
  const editor = useModelEditor();
  const [open, setOpen] = React.useState(false);
  const [layoutOpen, setLayoutOpen] = React.useState(false);
  const [splitBy, setSplitBy] = React.useState<DeckSplitMode>(
    options?.splitBy ?? 'auto'
  );

  const presenterOptions = React.useMemo<ProjectDeckOptions>(
    () => ({
      ...options,
      splitBy,
    }),
    [options, splitBy]
  );

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger>
          <ToolbarButton isDropdown pressed={open} tooltip="Present deck">
            <Play className="size-4" />
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            onSelect={() => {
              setSplitBy(options?.splitBy ?? 'auto');
              setOpen(true);
            }}
          >
            <Play className="mr-2 size-4" />
            Present deck
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setSplitBy('frames');
              setOpen(true);
            }}
          >
            <Frame className="mr-2 size-4" />
            Present board frames
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setLayoutOpen(true);
            }}
          >
            <Sparkles className="mr-2 size-4" />
            Generate slides from outline
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              void printDeck(editor, {
                ...options,
                presentation,
                projection,
                splitBy: options?.splitBy ?? 'auto',
              }).catch(() => {});
            }}
          >
            <FileText className="mr-2 size-4" />
            Print slides (PDF)
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DeckLayoutPanel
        editor={editor}
        generator={layoutGenerator}
        onOpenChange={setLayoutOpen}
        open={layoutOpen}
      />

      <DeckPresenter
        channelId={channelId}
        editor={editor}
        onOpenChange={setOpen}
        open={open}
        options={presenterOptions}
        presentation={presentation}
        projection={projection}
      />
    </>
  );
}
