'use client';

import { HighlighterIcon, PenToolIcon, PlusIcon } from 'lucide-react';
import {
  InkPlugin,
  inkSetFingerDraws,
  inkSetTool,
} from 'platejs/labs/ink/react';
import { useEditor, useViewStore } from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import * as M from './spaceink-model';
import { Btn, SpaceInkContext } from './spaceink-ui';

const BRUSHES = { ...M.PROGRAM_HIGHLIGHTERS, edit: null, pen: M.PEN_BRUSH };
const TOOLS = [
  { active: 'bg-foreground text-background', id: 'edit', label: 'Edit' },
  { active: 'bg-foreground text-background', id: 'pen', label: 'Pen' },
  { active: 'bg-emerald-700 text-white', id: 'citation', label: 'Cite' },
  { active: 'bg-orange-700 text-white', id: 'claim', label: 'Verify' },
] as const;
const PILL =
  'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium';
const IDLE = 'text-foreground/80 hover:bg-muted aria-expanded:bg-muted';

export function SpaceInkDock({
  onInsert,
}: {
  onInsert: (layout: M.PocketLayout) => void;
}) {
  const editor = useEditor();
  const { cards, setClean } = React.useContext(SpaceInkContext);
  const tool = useViewStore(InkPlugin, (s) => s.tool);
  const kind = M.programKindOf(tool);
  const current = tool ? (kind ?? 'pen') : 'edit';
  return (
    <div
      className="relative z-40 flex shrink-0 justify-center bg-(--paper) px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-t before:from-(--paper) before:to-transparent"
      data-ink-ui=""
    >
      <div className="group/dock relative flex max-w-full flex-col items-center gap-1.5">
        {kind && !cards.some((card) => card.kind === kind) && (
          <div
            className="animate-in rounded-full border bg-card px-2.5 py-1 text-xs font-medium whitespace-nowrap text-(--quiet) shadow-2xs fade-in-0 slide-in-from-bottom-1 group-has-aria-expanded/dock:hidden motion-reduce:animate-none sm:absolute sm:top-1/2 sm:left-full sm:ml-2.5 sm:-translate-y-1/2"
            data-slot="spaceink-cue"
            key={kind}
            role="status"
          >
            Drag or tap a {kind}
          </div>
        )}
        <div
          aria-label="SpaceInk tools"
          className="flex max-w-full items-center gap-1 rounded-full border bg-(--paper) px-2 py-1.5 shadow-lg"
          data-slot="spaceink-dock"
          role="toolbar"
        >
          {TOOLS.map(({ active, id, label }) => {
            const on = current === id;
            const brush = BRUSHES[id];
            const next = on ? null : brush;
            const isProgram = id === 'citation' || id === 'claim';
            const Icon = isProgram ? HighlighterIcon : PenToolIcon;
            return (
              <Btn
                aria-pressed={on}
                className={`${PILL} ${on ? active : IDLE}`}
                data-highlighter={isProgram ? id : undefined}
                key={id}
                onClick={() => {
                  if (isProgram) setClean(false);
                  if (next) inkSetFingerDraws(editor, true);
                  inkSetTool(editor, next && { brush: next, type: 'draw' });
                }}
              >
                {brush && (
                  <Icon color={on ? undefined : brush.color} size={14} />
                )}
                {label}
              </Btn>
            );
          })}
          <span className="mx-0.5 h-4 w-px bg-border" />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Btn
                aria-label="Add pocket"
                className={`${PILL} ${IDLE}`}
                data-slot="spaceink-add-pocket"
              >
                <PlusIcon className="size-3.5" />
                <span className="max-[380px]:hidden">Pocket</span>
              </Btn>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="rounded-xl bg-card"
              data-slot="spaceink-pocket-menu"
              side="top"
              sideOffset={14}
            >
              {(Object.keys(M.POCKETS) as M.PocketLayout[]).map((layout) => (
                <DropdownMenuItem
                  className="rounded-lg px-3 text-xs font-medium"
                  data-insert-pocket={layout}
                  key={layout}
                  onSelect={() => onInsert(layout)}
                >
                  {M.POCKETS[layout].label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}
