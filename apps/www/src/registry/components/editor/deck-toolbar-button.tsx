'use client';

import { FileText, Frame, Play } from 'lucide-react';
import type { BasePluginInput } from 'platejs';
import { useModelEditor } from 'platejs/react';
import * as React from 'react';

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
  options?: ProjectDeckOptions;
  presentation?: readonly BasePluginInput[];
  projection?: 'accepted' | 'proposed';
}>;

/**
 * Toolbar menu to launch full-screen presentation mode over headings and board
 * frames, present board frames only, or print slides to 16:9 PDF.
 */
export function DeckToolbarButton({
  channelId,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  projection = 'accepted',
}: DeckToolbarButtonProps) {
  const editor = useModelEditor();
  const [open, setOpen] = React.useState(false);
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
