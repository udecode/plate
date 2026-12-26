'use client';

import { FileText, Frame, Play } from 'lucide-react';
import type { BasePluginInput } from 'platejs';
import type {
  DeckSplitMode,
  DeckThemeName,
  DeckThemeTokens,
  ProjectDeckOptions,
} from 'platejs/labs/deck';
import { useModelEditor } from 'platejs/react';
import * as React from 'react';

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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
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
 * frames, present board frames only, or print slides to 16:9 PDF.
 */
export function DeckToolbarButton({
  buttonClassName,
  buttonRef,
  channelId,
  children,
  contentClassName,
  editable,
  isDropdown = true,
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
