'use client';

import { cn } from 'cn';
import { Copy, KeyboardIcon } from 'lucide-react';
import {
  cutRange,
  decoration,
  definePlugin,
  type DOMPart,
  draw,
  getPluginStore,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  pluginStoreFacet,
  provide,
  span,
  valueOf,
  widthOf,
} from 'platejs';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import type {
  AuthorshipOrigin,
  DocumentProvenance,
  ReplayEvent,
} from './writing-replay-model';

export const ORIGINS: readonly AuthorshipOrigin[] = ['typed', 'pasted', 'ai'];

export const ORIGIN_META = {
  ai: {
    active: 'bg-violet-500/34 ring-1 ring-violet-500/65 dark:bg-violet-400/34',
    bar: 'bg-violet-600 dark:bg-violet-400',
    Icon: PlateAiIcon,
    label: 'AI',
    span: 'bg-violet-500/20 dark:bg-violet-400/24',
    text: 'text-violet-700 dark:text-violet-300',
  },
  pasted: {
    active: 'bg-amber-500/34 ring-1 ring-amber-500/65 dark:bg-amber-400/34',
    bar: 'bg-amber-700 dark:bg-amber-400',
    Icon: Copy,
    label: 'Pasted',
    span: 'bg-amber-500/22 dark:bg-amber-400/24',
    text: 'text-amber-800 dark:text-amber-300',
  },
  typed: {
    active:
      'bg-emerald-500/28 ring-1 ring-emerald-500/55 dark:bg-emerald-400/30',
    bar: 'bg-emerald-700 dark:bg-emerald-400',
    Icon: KeyboardIcon,
    label: 'Typed',
    span: 'bg-emerald-500/14 dark:bg-emerald-400/18',
    text: 'text-emerald-700 dark:text-emerald-300',
  },
} as const;

/** Compact outline button shared by every secondary control. */
export function ControlButton({
  className,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      className={cn(
        'h-9 px-2.5 text-xs tabular-nums aria-pressed:border-transparent aria-pressed:bg-muted md:h-7 dark:aria-pressed:bg-muted',
        className
      )}
      size="sm"
      variant="outline"
      {...props}
    />
  );
}

export const createReplayState = (events: readonly ReplayEvent[]) => ({
  chainRestored: false,
  currentIndex: events.length - 1,
  events,
  filter: 'all' as 'all' | AuthorshipOrigin,
  highlightEnabled: true,
  isPlaying: false,
  mode: 'replay' as 'compose' | 'replay',
  /** Commit verified under a false origin. The signed `events` never change. */
  relabeledIndex: null as number | null,
  speed: 2,
  /** Sample text still to insert into `blockId`, one commit per chunk. */
  stream: null as Readonly<{
    blockId: string;
    chunks: readonly string[];
    tag: 'ai' | 'paste';
  }> | null,
});

export type ReplayState = ReturnType<typeof createReplayState>;
export type PatchReplayState = (next: Partial<ReplayState>) => void;

type PaintState = {
  activeEventId: string;
  brokenEventId: string | null;
  filter: ReplayState['filter'];
  provenance: DocumentProvenance;
};

/** Paints character-level authorship without mutating the document. */
const BaseWritingReplayPlugin = definePlugin({
  key: 'writingReplay',
  build: () => [
    provide(pluginStoreFacet, {
      key: 'writingReplay',
      initialState: (): PaintState => ({
        activeEventId: '',
        brokenEventId: null,
        filter: 'all',
        provenance: {},
      }),
    }),
    decoration({
      pluginKey: 'writingReplay',
      nodes: (state, { editor }): Array<readonly [NodeKey, DOMPart]> => {
        const paint = getPluginStore(editor, WritingReplayPlugin).get();
        const out: Array<readonly [NodeKey, DOMPart]> = [];
        const walk = (
          nodes: readonly NodeJSON[],
          startPos: number,
          prefix: readonly number[]
        ) => {
          let pos = startPos;
          for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i];
            const path = [...prefix, i];
            const width = widthOf(state, node);
            if (isElementNode(node)) {
              walk(node.children, pos + 1, path);
            } else {
              const pathKey = path.join(',');
              for (const item of paint.provenance[pathKey] ?? []) {
                const { eventId, origin, start } = item;
                const end = Math.min(item.end, node.text.length);
                if (end <= start) continue;
                const active = eventId === paint.activeEventId;
                const broken = eventId === paint.brokenEventId;
                const muted =
                  !broken && paint.filter !== 'all' && paint.filter !== origin;
                const { active: activeClass, span: spanClass } =
                  ORIGIN_META[origin];
                const spec = draw({
                  attrs: {
                    ...(muted ? { 'data-replay-muted': '' } : {}),
                    'data-replay-origin': origin,
                  },
                  className: cn(
                    'rounded-[3px] transition-colors duration-150',
                    !muted && !broken && [spanClass, active && activeClass],
                    muted && 'text-neutral-500 dark:text-neutral-400',
                    broken &&
                      'bg-red-500/20 ring-1 ring-red-600/75 dark:bg-red-500/28 dark:ring-red-400/75'
                  ),
                  tag: 'span',
                });
                for (const [key, from, to] of cutRange(
                  state,
                  span(pos + start, pos + end)
                )) {
                  out.push([key, { kind: 'mark', from, to, spec }]);
                }
              }
            }
            pos += width;
          }
        };
        walk(valueOf(state).children, 0, []);
        return out;
      },
      observe: ({ editor, refresh }): (() => void) =>
        getPluginStore(editor, WritingReplayPlugin).subscribe(() =>
          refresh([])
        ),
    }),
  ],
});

export const WritingReplayPlugin =
  BaseWritingReplayPlugin as typeof BaseWritingReplayPlugin & {
    readonly __store?: PaintState;
  };

export const WritingReplayKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  WritingReplayPlugin,
] as const;
