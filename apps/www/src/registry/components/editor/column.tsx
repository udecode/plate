'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BetweenVerticalEndIcon,
  BetweenVerticalStartIcon,
  GripHorizontal,
  Trash2Icon,
  UngroupIcon,
} from 'lucide-react';
import {
  columnGroupInsertColumn,
  ColumnGroupPlugin,
  columnGroupRemoveColumn,
  columnGroupResizeColumns,
  columnGroupSetColumns,
  columnGroupUnwrap,
  ColumnItemPlugin,
  elementOf,
  type ElementNode,
  findAbove,
  hasPlugin,
  isCollapsed,
  isElementNode,
  move,
  type NodeKey,
  pluginElementType,
  point,
  rangeOf,
  removeNode,
  selectionOf,
  widthOf,
} from 'platejs';
import { resolveDOMNode } from 'platejs/dom';
import { LockPlugin, containsLocked, isLocked } from 'platejs/lock';
import {
  EditorElement,
  nodeView,
  slotView,
  type Editor,
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  HandleActionsMenu,
  startBlockDrag,
} from '@/registry/components/editor/dnd';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  getOwnerWindow,
  useFloatingToolbarVisibility,
} from '@/registry/components/editor/toolbar-overlay';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';

// Smallest share of the resized pair either column keeps.
const MIN_PAIR_SHARE = 0.15;
const KEYBOARD_PAIR_STEP = 0.1;

const weightOf = (column: Record<string, unknown>) =>
  typeof column.width === 'number' ? column.width : 1;

const roundWeight = (weight: number) => Math.round(weight * 1000) / 1000;

const splitPair = (total: number, share: number): [number, number] => {
  const clamped = Math.min(1 - MIN_PAIR_SHARE, Math.max(MIN_PAIR_SHARE, share));
  const left = roundWeight(total * clamped);

  return [left, roundWeight(total - left)];
};

const readChildColumns = (editor: Editor, groupKey: NodeKey) => {
  const groupBlock = elementOf(editor, groupKey);
  if (
    !groupBlock ||
    groupBlock.node.type !== pluginElementType(editor, ColumnGroupPlugin)
  ) {
    return null;
  }
  const colType = pluginElementType(editor, ColumnItemPlugin);
  const columns: Array<{
    key: NodeKey;
    at: number;
    root: string | undefined;
    node: ElementNode;
  }> = [];
  let pos = groupBlock.at + 1;
  for (const child of groupBlock.node.children) {
    const width = widthOf(editor.state, child);
    if (isElementNode(child) && child.type === colType) {
      const entry = editor.doc.resolve(point(pos + 1, groupBlock.root)).at(-1);
      if (entry) {
        columns.push({
          key: entry.key,
          at: pos,
          root: groupBlock.root,
          node: child,
        });
      }
    }
    pos += width;
  }
  return { columns, group: groupBlock };
};

const readGroupColumns = (editor: Editor, columnKey: NodeKey) => {
  const block = elementOf(editor, columnKey);
  if (!block) return null;
  const groupType = pluginElementType(editor, ColumnGroupPlugin);
  const group = findAbove(
    editor,
    (node) => node.type === groupType,
    point(block.at, block.root)
  );
  if (!group) return null;
  const info = readChildColumns(editor, group.key);
  if (!info) return null;
  const index = info.columns.findIndex((c) => c.key === columnKey);
  if (index === -1) return null;
  return { ...info, index };
};

// The next content column the trailing divider resizes against, or null when
// this column is the last one or either side is locked.
const readResizePartner = (editor: Editor, columnKey: NodeKey) => {
  const group = readGroupColumns(editor, columnKey);
  if (!group) return null;

  const next = group.columns[group.index + 1];
  if (!next) return null;

  if (
    hasPlugin(editor, LockPlugin) &&
    (containsLocked(editor, columnKey) || containsLocked(editor, next.key))
  ) {
    return null;
  }

  return next.key;
};

// The editor wraps each React node view. The outer box is the flex item
// and is also the box measured for drops inside this column.
function setColumnWeight(column: HTMLElement, weight: number) {
  const box = column.parentElement;
  if (box?.matches('[data-editor-node]')) {
    box.style.setProperty('--column-weight', String(weight));
  }
  column.style.setProperty('--column-weight', String(weight));
}

export function ColumnElement({
  children,
  element,
  nodeKey,
  ref,
  ...props
}: EditorElementProps) {
  const readOnly = useEditorReadOnly();
  const partner = useEditorSelector((current) =>
    readResizePartner(current, nodeKey)
  );

  return (
    <div
      className="group/column relative min-w-0 sm:flex-(--column-weight) hover:[&>.editor-column-drag-handle]:opacity-100"
      ref={(column) => {
        if (column) setColumnWeight(column, weightOf(element));
      }}
      data-slot="column"
      style={{ '--column-weight': weightOf(element) } as React.CSSProperties}
    >
      {!readOnly && (
        <div
          contentEditable={false}
          className={cn(
            '-translate-y-1/2 absolute inset-x-0 top-2 z-50 mx-auto w-fit print:hidden',
            'pointer-events-auto flex items-center',
            'editor-column-drag-handle opacity-0 transition-opacity',
            'group-has-[>[data-editor-selected=true]]/column:[@media(hover:none)]:opacity-100'
          )}
        >
          <ColumnDragHandle element={element} nodeKey={nodeKey} />
        </div>
      )}

      <EditorElement
        {...props}
        ref={ref}
        data-node-selection-highlight="self"
        element={element}
        nodeKey={nodeKey}
        className="group/column-node h-full pt-2"
      >
        <div
          className={cn(
            'relative h-full border border-transparent px-2.5 py-2.5 sm:px-3.5 sm:py-3',
            '[&>*:first-child]:mt-0 [&_[data-widget-content]>*:first-child]:mt-0',
            !readOnly &&
              'rounded-lg border-border border-dashed print:border-transparent',
            '[[data-editor-dragging]>&]:opacity-50',
            'group-data-[editor-selection-mode~=node]/column-node:before:pointer-events-none group-data-[editor-selection-mode~=node]/column-node:before:absolute group-data-[editor-selection-mode~=node]/column-node:before:inset-0 group-data-[editor-selection-mode~=node]/column-node:before:z-1 group-data-[editor-selection-mode~=node]/column-node:before:rounded-[inherit] group-data-[editor-selection-mode~=node]/column-node:before:bg-(--node-selection-tint)'
          )}
        >
          {children}
        </div>
      </EditorElement>

      {!readOnly && partner && (
        <ColumnDivider element={element} nodeKey={nodeKey} partner={partner} />
      )}
    </div>
  );
}

type ColumnDividerDrag = {
  left: HTMLElement;
  leftKey: NodeKey;
  leftWeight: number;
  next: [number, number] | null;
  pairWidth: number;
  right: HTMLElement;
  rightKey: NodeKey;
  rightWeight: number;
  rtl: boolean;
  startX: number;
};

// React owns these variables; restore current document weights so an update
// that landed during the drag is not overwritten with stale pointer-down weights.
const restoreDragWeights = (editor: Editor, current: ColumnDividerDrag) => {
  const liveLeft = elementOf(editor, current.leftKey)?.node;
  const liveRight = elementOf(editor, current.rightKey)?.node;

  setColumnWeight(
    current.left,
    liveLeft ? weightOf(liveLeft) : current.leftWeight
  );
  setColumnWeight(
    current.right,
    liveRight ? weightOf(liveRight) : current.rightWeight
  );
};

/**
 * Resizes this column and the next one. A pointer drag previews through the
 * `--column-weight` variables and commits one history step on release.
 */
function ColumnDivider({
  element,
  nodeKey,
  partner,
}: {
  element: EditorElementProps['element'];
  nodeKey: NodeKey;
  partner: NodeKey;
}) {
  const editor = useEditor();
  const [resizing, setResizing] = React.useState(false);
  const partnerWeight = useEditorSelector((current) => {
    const node = elementOf(current, partner)?.node;

    return node ? weightOf(node) : 1;
  });
  const drag = React.useRef<ColumnDividerDrag | null>(null);
  const leftWeight = weightOf(element);
  const total = leftWeight + partnerWeight;

  const resize = (
    widths: [number, number],
    columns: [NodeKey, NodeKey] = [nodeKey, partner]
  ) => {
    columnGroupResizeColumns(editor, {
      columns,
      widths,
    });
  };

  React.useEffect(
    () => () => {
      const { current } = drag;

      if (!current) return;

      drag.current = null;
      restoreDragWeights(editor, current);
    },
    [editor]
  );

  const finish = (
    event: React.PointerEvent<HTMLDivElement>,
    commit: boolean
  ) => {
    const { current } = drag;

    if (!current) return;

    drag.current = null;
    setResizing(false);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    restoreDragWeights(editor, current);

    if (
      commit &&
      current.next &&
      (current.next[0] !== current.leftWeight ||
        current.next[1] !== current.rightWeight)
    ) {
      resize(current.next, [current.leftKey, current.rightKey]);
    }
  };

  return (
    <div
      aria-label="Resize columns"
      aria-orientation="vertical"
      aria-valuemax={(1 - MIN_PAIR_SHARE) * 100}
      aria-valuemin={MIN_PAIR_SHARE * 100}
      aria-valuenow={Math.round((leftWeight / total) * 100)}
      className={cn(
        'group/divider absolute top-2 bottom-0 -end-3 z-10 hidden w-2 cursor-col-resize touch-none select-none justify-center outline-none sm:flex print:hidden',
        // A block drag over the gap must reach the editor's side-drop target.
        '[[data-editor=true][data-editor-has-dragging]_&]:pointer-events-none'
      )}
      contentEditable={false}
      data-editor-column-divider=""
      data-resizing={resizing || undefined}
      draggable={false}
      role="separator"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

        event.preventDefault();
        event.stopPropagation();

        const rtl =
          getOwnerWindow(event.currentTarget)?.getComputedStyle(
            event.currentTarget
          ).direction === 'rtl';
        const grow = (event.key === 'ArrowRight') !== rtl;

        resize(
          splitPair(
            total,
            leftWeight / total +
              (grow ? KEYBOARD_PAIR_STEP : -KEYBOARD_PAIR_STEP)
          )
        );
      }}
      onPointerCancel={(event) => finish(event, false)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;

        const left = event.currentTarget.closest<HTMLElement>(
          '[data-slot="column"]'
        );
        const rightDom = resolveDOMNode(editor, partner);
        const groupEl = left?.closest('[data-node-type="columnGroup"]');
        const groupCols = groupEl
          ? Array.from(
              groupEl.querySelectorAll<HTMLElement>('[data-slot="column"]')
            ).filter(
              (el) => el.closest('[data-node-type="columnGroup"]') === groupEl
            )
          : [];
        const right =
          rightDom?.closest<HTMLElement>('[data-slot="column"]') ??
          rightDom?.querySelector<HTMLElement>('[data-slot="column"]') ??
          (left ? (groupCols[groupCols.indexOf(left) + 1] ?? null) : null);

        if (!left || !right) return;

        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          left,
          leftKey: nodeKey,
          leftWeight,
          next: null,
          pairWidth:
            left.getBoundingClientRect().width +
            right.getBoundingClientRect().width,
          right,
          rightKey: partner,
          rightWeight: partnerWeight,
          rtl: getOwnerWindow(left)?.getComputedStyle(left).direction === 'rtl',
          startX: event.clientX,
        };
        setResizing(true);
      }}
      onPointerMove={(event) => {
        const { current } = drag;

        if (!current || current.pairWidth <= 0) return;

        const deltaX =
          (event.clientX - current.startX) * (current.rtl ? -1 : 1);
        const pairTotal = current.leftWeight + current.rightWeight;
        const next = splitPair(
          pairTotal,
          current.leftWeight / pairTotal + deltaX / current.pairWidth
        );

        current.next = next;
        setColumnWeight(current.left, next[0]);
        setColumnWeight(current.right, next[1]);
      }}
      onPointerUp={(event) => finish(event, true)}
    >
      <div className="relative flex h-full w-0.5 items-center justify-center rounded-full bg-transparent transition-colors group-hover/divider:bg-ring group-focus-visible/divider:bg-ring group-data-resizing/divider:bg-ring">
        <span
          aria-hidden
          className="h-7 w-1 shrink-0 rounded-full bg-muted-foreground/30 transition-colors group-hover/divider:bg-ring group-focus-visible/divider:bg-ring group-data-resizing/divider:bg-ring"
        />
      </div>
    </div>
  );
}

function ColumnDragHandle({
  element,
  nodeKey,
}: {
  element: ElementNode;
  nodeKey: NodeKey;
}) {
  const editor = useEditor();
  const handleRef = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);
  const [rtl, setRtl] = React.useState(false);
  const [actions, setActions] = React.useState({
    canInsert: false,
    canRemove: false,
    next: false,
    previous: false,
  });
  const moveTarget = (to: 'next' | 'previous') => {
    const info = readGroupColumns(editor, nodeKey);
    if (!info) return null;
    if (to === 'previous') {
      const prev = info.columns[info.index - 1];
      return prev ? point(prev.at, prev.root) : null;
    }
    const next = info.columns[info.index + 1];
    return next
      ? point(next.at + widthOf(editor.state, next.node), next.root)
      : null;
  };
  const moveColumn = (to: 'next' | 'previous') => {
    const target = moveTarget(to);
    if (!target) return;
    editor.update((tx) => {
      move(tx, nodeKey, target);
    });
  };

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          aria-label="Drag column or open column actions"
          className="h-5 cursor-grab !px-1"
          onClick={(event) => {
            event.preventDefault();
            setRtl(
              getOwnerWindow(event.currentTarget)?.getComputedStyle(
                event.currentTarget
              ).direction === 'rtl'
            );
            // A lock on the column, around it or inside it keeps it in place.
            const locked =
              hasPlugin(editor, LockPlugin) && containsLocked(editor, nodeKey);
            const admits = (to: 'next' | 'previous') => {
              if (locked) return false;
              const target = moveTarget(to);
              return Boolean(
                target &&
                editor.can((tx) => {
                  move(tx, nodeKey, target);
                })
              );
            };

            setActions({
              canInsert: editor.can((tx) => {
                columnGroupInsertColumn(tx, {
                  at: nodeKey,
                  side: 'after',
                });
              }),
              canRemove: editor.can((tx) => {
                columnGroupRemoveColumn(tx, {
                  at: nodeKey,
                });
              }),
              next: admits('next'),
              previous: admits('previous'),
            });
            setOpen(true);
          }}
          onDragStart={(event) =>
            startBlockDrag(editor, event, element, nodeKey)
          }
          render={
            <Button
              ref={handleRef}
              aria-expanded={open}
              aria-haspopup="menu"
              variant="ghost"
              draggable
            />
          }
        >
          <GripHorizontal className="text-muted-foreground" />
        </TooltipTrigger>

        <TooltipContent className="pointer-events-none">
          Drag to move column, click for actions
        </TooltipContent>
      </Tooltip>
      <HandleActionsMenu
        actions={[
          {
            disabled: !actions[rtl ? 'next' : 'previous'],
            icon: <ArrowLeftIcon />,
            label: 'Move left',
            run: () => moveColumn(rtl ? 'next' : 'previous'),
          },
          {
            disabled: !actions[rtl ? 'previous' : 'next'],
            icon: <ArrowRightIcon />,
            label: 'Move right',
            run: () => moveColumn(rtl ? 'previous' : 'next'),
          },
          {
            disabled: !actions.canInsert,
            icon: <BetweenVerticalStartIcon />,
            label: 'Add column left',
            run: () =>
              columnGroupInsertColumn(editor, {
                at: nodeKey,
                side: rtl ? 'after' : 'before',
              }),
          },
          {
            disabled: !actions.canInsert,
            icon: <BetweenVerticalEndIcon />,
            label: 'Add column right',
            run: () =>
              columnGroupInsertColumn(editor, {
                at: nodeKey,
                side: rtl ? 'before' : 'after',
              }),
          },
          {
            disabled: !actions.canRemove,
            icon: <Trash2Icon />,
            label: 'Delete column',
            run: () => columnGroupRemoveColumn(editor, { at: nodeKey }),
          },
        ]}
        className="inset-0"
        open={open}
        rtl={rtl}
        triggerRef={handleRef}
        onOpenChange={setOpen}
      />
    </TooltipProvider>
  );
}

export function ColumnGroupElement(props: EditorElementProps) {
  return (
    <EditorElement className="my-4" {...props}>
      <div className="flex size-full flex-col gap-4 rounded sm:flex-row [&>[data-editor-content-host]>[data-widget-content]]:contents [&>[data-editor-content-host]>[data-widget-content]>[data-widget-key]]:contents [&>[data-widget-key]]:contents [&>span>div]:contents [&>span>div>[data-editor-node]]:min-w-0 sm:[&>span>div>[data-editor-node]]:flex-(--column-weight)">
        {props.children}
      </div>
    </EditorElement>
  );
}

const PRESET_SHARE_TOLERANCE = 0.02;

const sharesOf = (weights: readonly number[]) => {
  const total = weights.reduce((sum, weight) => sum + weight, 0);

  return weights.map((weight) => weight / total);
};

// The preset whose split the group's content columns match, if any.
const readActivePreset = (editor: Editor, groupKey: NodeKey) => {
  const info = readChildColumns(editor, groupKey);

  if (!info) return null;

  const shares = sharesOf(info.columns.map((column) => weightOf(column.node)));

  return (
    COLUMN_PRESETS.find(({ widths }) => {
      const presetShares = sharesOf(widths);

      return (
        presetShares.length === shares.length &&
        presetShares.every(
          (share, index) =>
            Math.abs(share - shares[index]) <= PRESET_SHARE_TOLERANCE
        )
      );
    })?.label ?? null
  );
};

function ColumnFloatingToolbarOverlay() {
  const editor = useEditor();
  const activeGroupKey = useEditorSelector(
    (current) => {
      const range = rangeOf(selectionOf(current));
      if (!range || !isCollapsed(range)) return null;

      const groupType = pluginElementType(current, ColumnGroupPlugin);
      const group = findAbove(
        current,
        (node) => node.type === groupType,
        range.anchor
      );

      return group?.key ?? null;
    },
    { dependsOn: ['selection', 'document'] }
  );
  const { barRef, open } = useFloatingToolbarVisibility({
    active: activeGroupKey !== null,
    focusMode: 'focusedLast',
  });
  const anchor =
    open && activeGroupKey ? resolveDOMNode(editor, activeGroupKey) : null;

  if (!activeGroupKey || !anchor) return null;

  return (
    <FloatingPopover open={open} modal={false}>
      <FloatingPopoverAnchor element={anchor} />
      <FloatingPopoverContent
        ref={barRef}
        className="w-auto p-1 print:hidden"
        onInitialFocus={(e) => {
          e.preventDefault();
        }}
        align="center"
        side="top"
        sideOffset={4}
      >
        {open && <ColumnFloatingToolbarControls groupKey={activeGroupKey} />}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

// Rendered only while the floating toolbar is open, so dry-run action checks
// cost nothing on ordinary edits.
function ColumnFloatingToolbarControls({ groupKey }: { groupKey: NodeKey }) {
  const editor = useEditor();
  const state = useEditorSelector(
    (current) => {
      const info = readChildColumns(current, groupKey);

      if (!info) return REMOVED_GROUP_STATE;

      const activePreset = readActivePreset(current, groupKey);
      const groupSelfLocked =
        hasPlugin(current, LockPlugin) && isLocked(current, groupKey);
      const allColumnsLocked =
        info.columns.length > 0 &&
        info.columns.every(
          (column) =>
            hasPlugin(current, LockPlugin) &&
            containsLocked(current, column.key)
        );
      const presetDisabled = COLUMN_PRESETS.map(({ label, widths }) => {
        if (groupSelfLocked) return true;
        if (label === activePreset) return allColumnsLocked;

        return !current.can((tx) => {
          columnGroupSetColumns(tx, {
            at: groupKey,
            widths,
          });
        });
      });

      return {
        activePreset,
        canRemove: current.can((tx) => {
          removeNode(tx, groupKey);
        }),
        canUnwrap: current.can((tx) => {
          columnGroupUnwrap(tx, { at: groupKey });
        }),
        presetDisabled,
      };
    },
    {
      dependsOn: ['document', 'configuration'],
      equalityFn: (a, b) =>
        a.activePreset === b.activePreset &&
        a.canRemove === b.canRemove &&
        a.canUnwrap === b.canUnwrap &&
        a.presetDisabled.every(
          (value, index) => value === b.presetDisabled[index]
        ),
    }
  );
  return (
    <TooltipProvider>
      <div className="box-content flex h-8 items-center">
        {COLUMN_PRESETS.map(({ icon, label, widths }, index) => (
          <ColumnToolbarButton
            key={label}
            active={label === state.activePreset}
            disabled={state.presetDisabled[index]}
            label={label}
            onClick={() => {
              columnGroupSetColumns(editor, { at: groupKey, widths });
            }}
          >
            {icon}
          </ColumnToolbarButton>
        ))}

        <Separator orientation="vertical" className="mx-1 h-6" />
        <ColumnToolbarButton
          disabled={!state.canUnwrap}
          label="Unwrap columns"
          onClick={() => {
            columnGroupUnwrap(editor, { at: groupKey });
          }}
        >
          <UngroupIcon />
        </ColumnToolbarButton>
        <ColumnToolbarButton
          disabled={!state.canRemove}
          label="Delete columns"
          onClick={() => {
            editor.update((tx) => {
              removeNode(tx, groupKey);
            });
          }}
        >
          <Trash2Icon />
        </ColumnToolbarButton>
      </div>
    </TooltipProvider>
  );
}

function ColumnToolbarButton({
  active,
  children,
  disabled,
  label,
  onClick,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={label}
        aria-pressed={active}
        className={cn('size-8', active && 'bg-accent')}
        data-active={active || undefined}
        onClick={onClick}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        render={<Button variant="ghost" disabled={disabled} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const DoubleColumnOutlined = () => (
  <svg
    fill="none"
    height="16"
    viewBox="0 0 16 16"
    width="16"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      clipRule="evenodd"
      d="M8.5 3H13V13H8.5V3ZM7.5 2H8.5H13C13.5523 2 14 2.44772 14 3V13C14 13.5523 13.5523 14 13 14H8.5H7.5H3C2.44772 14 2 13.5523 2 13V3C2 2.44772 2.44772 2 3 2H7.5ZM7.5 13H3L3 3H7.5V13Z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);

const ThreeColumnOutlined = () => (
  <svg
    fill="none"
    height="16"
    viewBox="0 0 16 16"
    width="16"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      clipRule="evenodd"
      d="M9.25 3H6.75V13H9.25V3ZM9.25 2H6.75H5.75H3C2.44772 2 2 2.44772 2 3V13C2 13.5523 2.44772 14 3 14H5.75H6.75H9.25H10.25H13C13.5523 14 14 13.5523 14 13V3C14 2.44772 13.5523 2 13 2H10.25H9.25ZM10.25 3V13H13V3H10.25ZM3 13H5.75V3H3L3 13Z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);

const RightSideDoubleColumnOutlined = () => (
  <svg
    fill="none"
    height="16"
    viewBox="0 0 16 16"
    width="16"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      clipRule="evenodd"
      d="M11.25 3H13V13H11.25V3ZM10.25 2H11.25H13C13.5523 2 14 2.44772 14 3V13C14 13.5523 13.5523 14 13 14H11.25H10.25H3C2.44772 14 2 13.5523 2 13V3C2 2.44772 2.44772 2 3 2H10.25ZM10.25 13H3L3 3H10.25V13Z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);

const LeftSideDoubleColumnOutlined = () => (
  <svg
    fill="none"
    height="16"
    viewBox="0 0 16 16"
    width="16"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      clipRule="evenodd"
      d="M5.75 3H13V13H5.75V3ZM4.75 2H5.75H13C13.5523 2 14 2.44772 14 3V13C14 13.5523 13.5523 14 13 14H5.75H4.75H3C2.44772 14 2 13.5523 2 13V3C2 2.44772 2.44772 2 3 2H4.75ZM4.75 13H3L3 3H4.75V13Z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);

const DoubleSideDoubleColumnOutlined = () => (
  <svg
    fill="none"
    height="16"
    viewBox="0 0 16 16"
    width="16"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      clipRule="evenodd"
      d="M10.25 3H5.75V13H10.25V3ZM10.25 2H5.75H4.75H3C2.44772 2 2 2.44772 2 3V13C2 13.5523 2.44772 14 3 14H4.75H5.75H10.25H11.25H13C13.5523 14 14 13.5523 14 13V3C14 2.44772 13.5523 2 13 2H11.25H10.25ZM11.25 3V13H13V3H11.25ZM3 13H4.75V3H3L3 13Z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);

const COLUMN_PRESETS = [
  { icon: <DoubleColumnOutlined />, label: '2 columns', widths: [1, 1] },
  { icon: <ThreeColumnOutlined />, label: '3 columns', widths: [1, 1, 1] },
  {
    icon: <RightSideDoubleColumnOutlined />,
    label: 'Right sidebar (70/30)',
    widths: [7, 3],
  },
  {
    icon: <LeftSideDoubleColumnOutlined />,
    label: 'Left sidebar (30/70)',
    widths: [3, 7],
  },
  {
    icon: <DoubleSideDoubleColumnOutlined />,
    label: '3 columns (25/50/25)',
    widths: [1, 2, 1],
  },
];

const REMOVED_GROUP_STATE = {
  activePreset: null,
  canRemove: false,
  canUnwrap: false,
  presetDisabled: COLUMN_PRESETS.map(() => true),
};

export const ColumnKit = [
  ColumnGroupPlugin,
  nodeView({
    component: ColumnGroupElement,
    type: ColumnGroupPlugin.key,
  }),
  slotView('afterEditable', ColumnFloatingToolbarOverlay),
  ColumnItemPlugin,
  nodeView({
    component: ColumnElement,
    type: ColumnItemPlugin.key,
  }),
];
