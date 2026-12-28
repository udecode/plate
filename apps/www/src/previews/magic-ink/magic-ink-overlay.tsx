'use client';

import { cn } from 'cn';
import { ScissorsIcon, Table2Icon, Trash2Icon, XIcon } from 'lucide-react';
import type { Editor } from 'platejs';
import type { InkBox } from 'platejs/labs/ink';
import { inkMeasureAnchor } from 'platejs/labs/ink/react';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import {
  type MagicAction,
  PRESS_CLASS,
  type StructureTarget,
} from './magic-ink-data';

type OverlayState = Readonly<{
  actions: readonly MagicAction[];
  onClear: (markIds: readonly string[]) => void;
  onReplace: (markIds: readonly string[], value: string) => void;
  onRun: () => void;
  onStructure: (markIds: readonly string[], target: StructureTarget) => void;
}>;

export const OverlayCtx = React.createContext<OverlayState>({
  actions: [],
  onClear: () => undefined,
  onReplace: () => undefined,
  onRun: () => undefined,
  onStructure: () => undefined,
});

const TAGS = {
  'delete-block': {
    clearLabel: 'Clear delete scribble',
    frame: 'border-rose-400/40 bg-rose-500/[0.07]',
    Icon: Trash2Icon,
    label: 'Delete',
    slot: 'magic-tag-delete',
    tag: 'text-rose-700 dark:text-rose-300',
  },
  'split-block': {
    clearLabel: 'Clear split slice',
    frame: null,
    Icon: ScissorsIcon,
    label: 'Split',
    slot: 'magic-tag-split',
    tag: '-translate-x-1/2',
  },
  // The ring breaks the loop's line around its tag.
  'structure-block': {
    clearLabel: 'Clear structure loop',
    frame: null,
    Icon: null,
    label: null,
    slot: 'magic-tag-structure',
    tag: 'gap-0.5 ps-px ring-4 ring-[#FAF9F6] dark:ring-zinc-950',
  },
  'to-table': {
    clearLabel: 'Clear table sketch',
    frame: 'border-dashed border-violet-400/65 bg-violet-500/[0.04]',
    Icon: Table2Icon,
    label: 'Table',
    slot: 'magic-tag-table',
    tag: '',
  },
} as const;

const actionKeyOf = ({ kind, markIds }: MagicAction) => `${kind}:${markIds[0]}`;

const measureAction = (editor: Editor, action: MagicAction) => {
  const { blockId } = action;
  if (action.kind === 'rewrite-word') {
    const { end, fromWord, start } = action;
    const hit =
      inkMeasureAnchor(editor, { blockId, end, kind: 'range', start }) ??
      inkMeasureAnchor(editor, { blockId, kind: 'text', text: fromWord });
    return hit?.box;
  }
  if (action.kind === 'split-block') {
    const hit = inkMeasureAnchor(editor, {
      blockId,
      end: action.offset + 1,
      kind: 'range',
      start: action.offset,
    });
    return hit && { ...hit.blockBox, left: hit.box.left, width: 0 };
  }
  return inkMeasureAnchor(editor, { blockId, kind: 'block' })?.blockBox;
};

function ClearButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      className={cn(
        PRESS_CLASS,
        'grid size-5 place-items-center rounded-full opacity-70 hover:bg-current/10 hover:opacity-100'
      )}
      data-ink-passthrough=""
      type="button"
      onClick={onClick}
    >
      <XIcon className="size-2.5" />
    </button>
  );
}

function RewriteField({
  action,
  autoFocusedMarksRef,
  style,
}: {
  action: Extract<MagicAction, { kind: 'rewrite-word' }>;
  autoFocusedMarksRef: React.RefObject<Set<string>>;
  style: React.CSSProperties;
}) {
  const { onClear, onReplace, onRun } = React.useContext(OverlayCtx);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const seen = autoFocusedMarksRef.current;
    const isNew = action.markIds.some((id) => !seen.has(id));
    for (const id of action.markIds) seen.add(id);
    if (isNew && action.toWord.length === 0) {
      inputRef.current?.focus();
    }
  }, [action.markIds, action.toWord.length, autoFocusedMarksRef]);

  return (
    <div
      className="pointer-events-auto absolute inline-flex items-baseline gap-1 rounded px-0.5 text-violet-700 dark:text-violet-300"
      data-ink-passthrough=""
      data-rewrite-word={action.key}
      data-slot="magic-rewrite-inline"
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <input
        aria-label={`Replace ${action.fromWord} with`}
        className="h-6 border-b border-violet-400 bg-[#FAF9F6]/85 px-0.5 font-['Bradley_Hand','Caveat',cursive] text-lg leading-none font-medium outline-none placeholder:text-violet-400 dark:bg-zinc-950/85"
        data-ink-passthrough=""
        data-slot="magic-rewrite-input"
        placeholder="replace…"
        ref={inputRef}
        style={{
          minWidth: '78px',
          width: `${Math.max(8, action.toWord.length + 1.5)}ch`,
        }}
        value={action.toWord}
        onChange={(event) => onReplace(action.markIds, event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onRun();
          } else if (event.key === 'Escape') event.currentTarget.blur();
        }}
      />
      <span className="rounded-full bg-violet-100 px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums dark:bg-violet-950">
        {action.count}×
      </span>
      <ClearButton
        label={`Clear ${action.fromWord} rewrite`}
        onClick={() => onClear(action.markIds)}
      />
    </div>
  );
}

export function MagicPaperOverlay() {
  const editor = useEditor();
  const { actions, onClear, onStructure } = React.useContext(OverlayCtx);
  const hostRef = React.useRef<HTMLDivElement>(null);
  const autoFocusedMarksRef = React.useRef(new Set<string>());
  const [layout, setLayout] = React.useState<{
    boxes: ReadonlyMap<string, InkBox>;
    width: number;
  }>({ boxes: new Map(), width: 0 });

  React.useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const observer = new ResizeObserver(() => {
      const boxes = new Map<string, InkBox>();
      for (const action of actions) {
        const box = measureAction(editor, action);
        if (box) boxes.set(actionKeyOf(action), box);
      }
      setLayout({ boxes, width: host.clientWidth });
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [actions, editor]);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[60]"
      data-slot={actions.length > 0 ? 'magic-paper-overlay' : undefined}
      ref={hostRef}
    >
      {actions.map((action) => {
        const key = actionKeyOf(action);
        const box = layout.boxes.get(key);
        if (!box) return null;
        if (action.kind === 'rewrite-word') {
          const left = Math.max(8, Math.min(layout.width - 156, box.left - 2));
          const top = Math.max(2, box.top - 26);
          return (
            <RewriteField
              action={action}
              autoFocusedMarksRef={autoFocusedMarksRef}
              key={key}
              style={{ left, top }}
            />
          );
        }

        const { clearLabel, frame, Icon, label, slot, tag } = TAGS[action.kind];
        const end = layout.width - box.left - box.width;
        return (
          <React.Fragment key={key}>
            {frame && (
              <div
                aria-hidden="true"
                className={cn('absolute rounded-lg border', frame)}
                style={{
                  height: box.height + 8,
                  left: box.left - 6,
                  top: box.top - 5,
                  width: box.width + 12,
                }}
              />
            )}
            <div
              className={cn(
                'pointer-events-auto absolute inline-flex h-6 items-center gap-1 rounded-full border border-border bg-background ps-2 pe-px text-xs font-medium text-violet-700 shadow-xs dark:text-violet-300',
                tag
              )}
              data-ink-passthrough=""
              data-slot={slot}
              data-structure-target={
                action.kind === 'structure-block' ? action.target : undefined
              }
              style={{
                // Centers the tag on the top edge of its block's frame or loop.
                top: Math.max(2, box.top - 17),
                ...(action.kind === 'split-block'
                  ? {
                      left: Math.max(42, Math.min(layout.width - 42, box.left)),
                    }
                  : { right: Math.max(8, end + 8) }),
              }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {Icon && <Icon className="size-3 shrink-0" />}
              {label && (
                <span>
                  {label}
                  {action.kind === 'to-table' && ` · ${action.rowCount} rows`}
                </span>
              )}
              {action.kind === 'structure-block' &&
                (['bullets', 'callout'] as const).map((target) => (
                  <button
                    aria-pressed={action.target === target}
                    className={cn(
                      PRESS_CLASS,
                      'h-5 rounded-full px-2 capitalize hover:bg-violet-50 aria-pressed:bg-violet-600 aria-pressed:text-white dark:hover:bg-violet-950'
                    )}
                    data-ink-passthrough=""
                    data-slot={`magic-structure-${target}`}
                    key={target}
                    type="button"
                    onClick={() => onStructure(action.markIds, target)}
                  >
                    {target}
                  </button>
                ))}
              <ClearButton
                label={clearLabel}
                onClick={() => onClear(action.markIds)}
              />
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}
