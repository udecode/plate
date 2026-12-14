'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  MousePointer2Icon,
  ScanIcon,
  StickyNoteIcon,
  XIcon,
} from 'lucide-react';
import { NodeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useBoardActions, useBoardView } from 'platejs/board/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

import { FAIRY_BY_ID, useBoardFairiesContext } from './board-fairies-context';
import {
  BOARD_FAIRIES,
  type BoardFairyProfile,
  decideFairySummary,
  FAIRY_SUMMARY_CHANGE_ID,
  FAIRY_SUMMARY_PLACEHOLDER,
} from './board-fairies-engine';
import { FairySpriteIcon } from './board-fairies-sprites';

export function BoardFairiesMiniTools() {
  const tool = useBoardView((view) => view.tool);
  const { fit, setTool } = useBoardActions();

  return (
    <Toolbar
      aria-label="Board tools"
      className="absolute top-2.5 right-2.5 z-20 flex items-center gap-0.5 rounded-full border bg-background/95 px-1.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]"
    >
      <ToolbarButton
        aria-label="Select tool"
        className="size-7 rounded-full p-0"
        pressed={tool === 'select'}
        tooltip="Select (V)"
        onClick={() => setTool('select')}
      >
        <MousePointer2Icon className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton
        aria-label="Add sticky note"
        className="size-7 rounded-full p-0"
        pressed={tool === 'note'}
        tooltip="Sticky Note (N)"
        onClick={() => setTool('note')}
      >
        <StickyNoteIcon className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton
        aria-label="Fit board in view"
        className="size-7 rounded-full p-0"
        tooltip="Fit all (Shift+1)"
        onClick={fit}
      >
        <ScanIcon className="size-3.5" />
      </ToolbarButton>
    </Toolbar>
  );
}

export function BoardFairiesDock() {
  const {
    dragState,
    dropAllFairies,
    dropFairy,
    poses,
    recallFairies,
    setDragState,
    surfaceClientToBoard,
  } = useBoardFairiesContext();

  const anyFlying = BOARD_FAIRIES.some(
    (fairy) => poses[fairy.id].phase === 'flying'
  );
  const allDone = BOARD_FAIRIES.every(
    (fairy) => poses[fairy.id].phase === 'done'
  );

  const handleFairyPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    profile: BoardFairyProfile
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;

    event.preventDefault();
    event.stopPropagation();

    const target = event.currentTarget;

    target.setPointerCapture(event.pointerId);

    const startX = event.clientX;
    const startY = event.clientY;

    setDragState({
      accent: profile.accent,
      boardPoint: surfaceClientToBoard(startX, startY),
      clientX: startX,
      clientY: startY,
      fairyId: profile.id,
      moved: false,
      startX,
      startY,
      tilt: 0,
    });
  };

  const handleFairyPointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
    profile: BoardFairyProfile
  ) => {
    if (!dragState || dragState.fairyId !== profile.id) return;

    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    const moved = dragState.moved || Math.hypot(dx, dy) > 6;
    const vx = event.clientX - dragState.clientX;

    setDragState({
      ...dragState,
      boardPoint: surfaceClientToBoard(event.clientX, event.clientY),
      clientX: event.clientX,
      clientY: event.clientY,
      moved,
      tilt: Math.max(-18, Math.min(18, vx * 1.3)),
    });
  };

  const handleFairyPointerUp = (
    event: React.PointerEvent<HTMLButtonElement>,
    profile: BoardFairyProfile
  ) => {
    if (!dragState || dragState.fairyId !== profile.id) return;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const finalBoardPoint = surfaceClientToBoard(event.clientX, event.clientY);
    const wasDrag = dragState.moved;

    setDragState(null);

    if (wasDrag) {
      if (finalBoardPoint) {
        dropFairy(profile.id, finalBoardPoint);
      }
    } else {
      dropFairy(profile.id, null);
    }
  };

  return (
    <div
      aria-label="Agent fairies dock"
      className="absolute inset-x-0 bottom-2.5 z-20 mx-auto flex w-max max-w-[calc(100%-1rem)] items-center gap-1 rounded-full border bg-background/95 px-1.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md sm:gap-1.5 sm:px-2 sm:py-1.5 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]"
      data-slot="board-fairies-dock"
      role="group"
    >
      {BOARD_FAIRIES.map((profile) => {
        const pose = poses[profile.id];
        const isOnBoard = pose.phase === 'flying' || pose.phase === 'done';
        const isBeingDragged =
          dragState?.fairyId === profile.id && dragState.moved;

        return (
          <button
            key={profile.id}
            aria-label={`Drop ${profile.name} (${profile.role}) onto board`}
            className={cn(
              'group relative flex min-w-0 touch-none items-center gap-1 rounded-full border px-1.5 py-1 text-left transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:gap-1.5 sm:px-2.5',
              isBeingDragged
                ? 'scale-95 border-dashed opacity-40'
                : isOnBoard
                  ? 'border-border/80 bg-muted/60 hover:bg-muted'
                  : 'cursor-grab border-border bg-background shadow-xs active:cursor-grabbing [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-sm'
            )}
            data-fairy={profile.id}
            data-slot="board-fairy-token"
            data-state={pose.phase}
            title={`Drag or click ${profile.name}: ${profile.tagline}`}
            type="button"
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                dropFairy(profile.id, null);
              }
            }}
            onPointerCancel={() => setDragState(null)}
            onPointerDown={(event) => handleFairyPointerDown(event, profile)}
            onPointerMove={(event) => handleFairyPointerMove(event, profile)}
            onPointerUp={(event) => handleFairyPointerUp(event, profile)}
          >
            <span
              className="flex size-6 shrink-0 items-center justify-center rounded-full sm:size-7"
              style={{ backgroundColor: profile.accentSoft }}
            >
              <FairySpriteIcon
                accent={profile.accent}
                className="size-5 sm:size-6.5"
                size={26}
                wingSpeed={pose.phase === 'flying' ? 2.6 : 1}
              />
            </span>
            <span className="flex flex-col leading-none">
              <span className="text-xs font-semibold text-foreground">
                {profile.name}
              </span>
              <span className="mt-0.5 hidden text-xs font-normal text-muted-foreground sm:block">
                {pose.phase === 'flying'
                  ? 'flying'
                  : pose.phase === 'done'
                    ? 'done'
                    : profile.role}
              </span>
            </span>
          </button>
        );
      })}

      <div className="mx-0.5 h-5 w-px shrink-0 bg-border sm:h-6" />

      {anyFlying ? (
        <Button
          className="h-7 shrink-0 rounded-full px-2.5 text-xs font-medium sm:h-8 sm:px-3"
          data-slot="board-fairies-recall"
          size="xs"
          type="button"
          variant="outline"
          onClick={recallFairies}
        >
          Recall
        </Button>
      ) : (
        <Button
          className="h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs font-medium sm:h-8 sm:gap-1.5 sm:px-3"
          data-slot="board-fairies-drop-all"
          size="xs"
          type="button"
          onClick={dropAllFairies}
        >
          <PlateAiIcon className="size-3.5" />
          {allDone ? 'Run again' : 'Drop all 3'}
        </Button>
      )}
    </div>
  );
}

/** Compact status bar paired with the live Plate summary block drafted by Sera. */
export function BoardFairiesSummaryBar() {
  const editor = useEditor();
  const { dropFairy, isSummaryStreaming, summaryBlockId } =
    useBoardFairiesContext();
  const summaryState = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      if (authored.installed && authored.read.change(FAIRY_SUMMARY_CHANGE_ID)) {
        return 'pending' as const;
      }

      const block = current.read.nodes.byId(summaryBlockId)?.node;
      const text = block ? NodeApi.string(block).trim() : '';

      if (!text) return 'dismissed' as const;
      if (text === FAIRY_SUMMARY_PLACEHOLDER) return 'idle' as const;

      return 'accepted' as const;
    },
    { dependsOn: ['document', 'authored'] }
  );

  const { sera } = FAIRY_BY_ID;
  const hasPendingProposal = summaryState === 'pending';

  return (
    <div
      className="flex w-full items-center justify-between gap-2 rounded-xl border bg-muted/25 px-3 py-2 sm:px-3.5"
      data-slot="board-fairies-summary-bar"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-full"
          style={{ backgroundColor: sera.accentSoft }}
        >
          <span
            className={cn(
              'size-2 rounded-full',
              isSummaryStreaming && 'animate-pulse'
            )}
            style={{ backgroundColor: sera.accent }}
          />
        </span>
        <span
          className="truncate rounded-full bg-background/90 px-2.5 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border/70"
          data-slot="board-fairies-summary-status"
        >
          {isSummaryStreaming
            ? 'Sera is drafting…'
            : hasPendingProposal
              ? 'Tracked suggestion'
              : summaryState === 'accepted'
                ? 'Accepted into doc'
                : summaryState === 'dismissed'
                  ? 'Dismissed'
                  : 'Live Plate block'}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {hasPendingProposal ? (
          <>
            <Button
              aria-label="Accept Sera's summary"
              className="h-6 gap-1 rounded-full px-2.5 text-xs"
              data-slot="board-fairies-accept-summary"
              size="xs"
              type="button"
              onClick={() => decideFairySummary(editor, 'accept')}
            >
              <CheckIcon className="size-3" />
              Accept
            </Button>
            <Button
              aria-label="Dismiss Sera's summary"
              className="h-6 gap-1 rounded-full px-2 text-xs text-muted-foreground"
              data-slot="board-fairies-dismiss-summary"
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => decideFairySummary(editor, 'reject')}
            >
              <XIcon className="size-3" />
              Dismiss
            </Button>
          </>
        ) : (
          <Button
            className="h-6 rounded-full px-2.5 text-xs text-muted-foreground"
            disabled={isSummaryStreaming}
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => dropFairy('sera', null)}
          >
            {summaryState === 'accepted' ? 'Redraft' : 'Draft with Sera'}
          </Button>
        )}
      </div>
    </div>
  );
}
