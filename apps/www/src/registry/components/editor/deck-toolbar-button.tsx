'use client';

import { FileText, Frame, Play } from 'lucide-react';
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
  type DeckSlideAiContext,
  type DeckSlideClassNames,
  type DeckSlideRenderMode,
  type DeckSlideTransition,
  type DeckStepRevealMode,
  printDeck,
} from '@/registry/components/editor/deck-presenter';
import type {
  DeckSplitMode,
  DeckThemeName,
  DeckThemeTokens,
  ProjectDeckOptions,
} from '@/registry/components/editor/deck-projection';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

export type DeckToolbarButtonProps = DeckSlideClassNames &
  Readonly<{
    buttonClassName?: string;
    buttonRef?: React.Ref<HTMLButtonElement>;
    channelId?: string;
    /** Trigger content. Defaults to the play icon. */
    children?: React.ReactNode;
    editable?: boolean;
    isDropdown?: boolean;
    layoutGenerator?: DeckOutlineAiGenerator;
    mode?: DeckSlideRenderMode;
    /** Controls the presenter's open state with `open`. */
    onOpenChange?: (open: boolean) => void;
    onRequestSlideAi?: (context: DeckSlideAiContext) => Promise<void> | void;
    open?: boolean;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    presenterUrl?: string;
    projection?: 'accepted' | 'proposed';
    stepReveal?: DeckStepRevealMode;
    theme?: DeckThemeName | DeckThemeTokens;
    transition?: DeckSlideTransition;
  }>;

/**
 * Toolbar menu to launch full-screen presentation mode over headings and board
 * frames, present board frames only, generate slide layouts from an outline,
 * or print slides to 16:9 PDF.
 */
export function DeckToolbarButton({
  buttonClassName,
  buttonRef,
  channelId,
  children,
  contentClassName,
  editable,
  isDropdown = true,
  layoutGenerator,
  mode,
  onOpenChange,
  onRequestSlideAi,
  open: openProp,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  presenterUrl,
  projection = 'accepted',
  slideClassName,
  staticClassName,
  stepReveal,
  theme,
  transition,
}: DeckToolbarButtonProps) {
  const editor = useModelEditor();
  const [openState, setOpenState] = React.useState(false);
  const open = openProp ?? openState;
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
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
          <ToolbarButton
            className={buttonClassName}
            isDropdown={isDropdown}
            pressed={open}
            ref={buttonRef}
            tooltip="Present deck"
          >
            {children ?? <Play className="size-4" />}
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
            <PlateAiIcon className="mr-2 size-4" />
            Generate slides from outline
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              void printDeck(editor, {
                ...options,
                presentation,
                projection,
                splitBy: options?.splitBy ?? 'auto',
                theme,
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
        contentClassName={contentClassName}
        editable={editable}
        editor={editor}
        mode={mode}
        onOpenChange={setOpen}
        onRequestSlideAi={onRequestSlideAi}
        open={open}
        options={presenterOptions}
        presentation={presentation}
        presenterUrl={presenterUrl}
        projection={projection}
        slideClassName={slideClassName}
        staticClassName={staticClassName}
        stepReveal={stepReveal}
        theme={theme}
        transition={transition}
      />
    </>
  );
}
