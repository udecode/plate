'use client';

import {
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  type CellValue,
  type DatabaseModel,
  type DatabaseProperties,
  type DatabaseRowGroup,
  type DatabaseView,
  type GroupableProperty,
  MAX_TITLE_LENGTH,
  type OptionColor,
  positionAtEnd,
  positionBetween,
  readCell,
  type RecordOp,
  type RecordRow,
  type RecordSource,
  type RowId,
  titleOf,
  type ValueProperty,
  writeOps,
  type WriteResult,
} from 'platejs/database';
import { useDatabaseHost, useDatabaseWrite } from 'platejs/database/react';
import { useEditorReadOnly } from 'platejs/react';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { FloatingPopoverContent } from '@/registry/components/editor/floating-popover';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  CommitInput,
  moveMenuFocusByArrow,
  OPTION_DOT_CLASSES,
  OptionTag,
  type TableEdit,
  takesOps,
} from './database-cell';

export { moveMenuFocusByArrow };

/** Strips the shadcn open/close keyframes from popovers and menus. */
export const NO_MOTION =
  'data-closed:animate-none! data-open:animate-none! data-[state=closed]:animate-none! data-[state=open]:animate-none!';

/** Bleeds a horizontally scrolling database container toward the right viewport edge while clearing any host right rail inset. */
export const MOBILE_BLEED_CLASS =
  'max-sm:mr-[min(0px,calc(50%-50vw+var(--editor-mobile-right-inset,0px)))] [[data-database-contain]_&]:mr-0';

export type AddRowOptions = {
  afterRowId?: RowId;
  cells?: Record<string, CellValue | null>;
  templateId?: string;
  title?: string | null;
};

export type AddRow = (options?: AddRowOptions) => void;

const byPosition = (a: RecordRow, b: RecordRow) =>
  a.pos === b.pos ? (a.id < b.id ? -1 : 1) : a.pos < b.pos ? -1 : 1;

/**
 * What this person can change in a table. Null for a reader, and in an editor that is read-only.
 * `onCommit` hears about each write that is on its way.
 */
export function useTableEdit(
  source: RecordSource | null,
  onCommit?: (answer: Promise<WriteResult>) => void
): TableEdit | null {
  const host = useDatabaseHost();
  const readOnly = useEditorReadOnly();
  const send = useDatabaseWrite(source);
  const subscribe = useCallback(
    (listener: () => void) => host?.subscribe?.(listener) ?? (() => {}),
    [host]
  );
  const read = () => (source && host?.edit?.(source.id)) || null;
  const own = useSyncExternalStore(subscribe, read, read);

  return useMemo(() => {
    if (!own || !source || readOnly) return null;

    const commit = (ops: readonly RecordOp[]) => {
      const answer = send(ops);

      onCommit?.(answer);

      return answer;
    };
    const write = (ops: readonly RecordOp[]) => {
      if (!takesOps(source, ops)) return false;
      if (ops.length === 0) return true;

      // A table inside of the document answers before `commit` returns, for example that it is full.
      let isRefused = false;
      const stop = source.settled((_, answer) => {
        if (!answer.ok) isRefused = true;
      });

      void commit(ops);
      stop();

      return !isRefused;
    };

    return {
      ...own,
      commit,
      rows: () => [...(source.rows()?.values() ?? [])].sort(byPosition),
      setRow: (row, values) => write(writeOps(row, values, source.hasPages)),
      source,
      write,
    };
  }, [onCommit, own, readOnly, send, source]);
}

/** Whether a write takes long enough to say so, and the callback that takes note of writes. */
export function useSaving() {
  const [open, setOpen] = useState(0);
  const track = useCallback((answer: Promise<unknown>) => {
    let isSlow = false;
    const timer = window.setTimeout(() => {
      isSlow = true;
      setOpen((count) => count + 1);
    }, 300);
    const end = () => {
      window.clearTimeout(timer);
      if (isSlow) setOpen((count) => count - 1);
    };

    answer.then(end, end);
  }, []);

  return [open > 0, track] as const;
}

/**
 * The position right behind a row, or in front of all of them for null. A copy shares the position of its row and
 * nothing fits between the two, so `shifts` moves such rows on.
 */
export function placeAfter(
  rows: readonly RecordRow[],
  after: RowId | null,
  moving?: RowId
): { pos: string; shifts: RecordOp[] } {
  const others = rows.filter((row) => row.id !== moving);
  const at = others.findIndex((row) => row.id === after);

  if (after !== null && at === -1) {
    return { pos: positionAtEnd(others), shifts: [] };
  }

  const before = others[at]?.pos ?? null;
  const behind = others.slice(at + 1);
  const tied = behind.filter((row) => row.pos === before);
  const next = behind[tied.length]?.pos ?? null;
  const pos = positionBetween(before, next);
  let last = pos;
  const shifts = tied.map((row): RecordOp => {
    last = positionBetween(last, next);

    return { kind: 'move', pos: last, row: row.id };
  });

  return { pos, shifts };
}

/** Moves a row right behind another one, or in front of all of them for null. */
export function moveOps(
  rows: readonly RecordRow[],
  row: RowId,
  after: RowId | null
): RecordOp[] {
  const { pos, shifts } = placeAfter(rows, after, row);

  return [{ after, kind: 'move', pos, row }, ...shifts];
}

export type DateProperty = ValueProperty & {
  type: 'created-time' | 'date' | 'edited-time';
};

const isDateProperty = (
  property: DatabaseProperties[number]
): property is DateProperty =>
  property.type === 'date' ||
  property.type === 'created-time' ||
  property.type === 'edited-time';

export function dateProperties(properties: DatabaseProperties) {
  return properties.filter(isDateProperty);
}

/** The date property a calendar or timeline keys on, or `null` for created time. */
export function resolveDateProperty(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>
): DateProperty | null {
  const candidates = dateProperties(properties);

  return (
    candidates.find((property) => property.id === view.config.datePropertyId) ??
    candidates.find((property) => property.type === 'date') ??
    candidates[0] ??
    null
  );
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Local `YYYY-MM-DD` key for a date. */
export function dayKey(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}`;
}

/** Parse a `YYYY-MM-DD` key as a local midnight date. */
export function parseDayKey(key: string) {
  const [year, month, day] = key.split('-').map(Number);

  return new Date(year, month - 1, day);
}

/** The local day a row lands on for the given date property. */
export function rowDay(
  property: DateProperty | null,
  row: RecordRow
): string | null {
  if (!property) {
    return row.createdAt ? dayKey(new Date(row.createdAt)) : null;
  }

  const view = readCell(property, row.cells[property.id], row);

  if (view.type === 'date') return view.value;
  if (view.type !== 'created-time' && view.type !== 'edited-time') return null;

  return view.value ? dayKey(new Date(view.value)) : null;
}

/** Callback ref plus the element's content-box width, kept in sync on resize. */
export function useElementWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    if (!element) return undefined;

    return observeResize(element, (entry) => {
      setWidth(Math.round(entry.contentRect.width));
    });
  }, [element]);

  return [setElement, width] as const;
}

/** Tracks whether a horizontally scrollable strip overflows past its left or right edge. */
export function useHorizontalScrollFade<T extends HTMLElement>(
  refreshKey: string
) {
  const scrollRef = useRef<T>(null);
  const [scrollElement, setScrollElement] = useState<T | null>(null);
  const [setWidthElement, clientWidth] = useElementWidth<T>();
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const attach = (node: T | null) => {
    scrollRef.current = node;
    setScrollElement(node);
    setWidthElement(node);
  };

  useEffect(() => {
    if (!scrollElement) return undefined;

    const update = () => {
      // Trailing edge-bleed padding is scrollable but empty; only clipped content earns the fade.
      const paddingEnd =
        Number.parseFloat(getComputedStyle(scrollElement).paddingRight) || 0;

      setCanScrollLeft(scrollElement.scrollLeft > 1);
      setCanScrollRight(
        scrollElement.scrollLeft + scrollElement.clientWidth <
          scrollElement.scrollWidth - paddingEnd - 2
      );
    };

    const frame = window.requestAnimationFrame(update);
    scrollElement.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });

    return () => {
      window.cancelAnimationFrame(frame);
      scrollElement.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [clientWidth, refreshKey, scrollElement]);

  return {
    attach,
    canScrollLeft,
    canScrollRight,
    clientWidth,
    scrollElement,
    scrollRef,
  };
}

/** Measures flush editor-root horizontal padding so scrollable views bleed edge-to-edge without escaping nested columns. */
export function useEditorEdgeBleed(hostRef: RefObject<HTMLDivElement | null>) {
  const [bleed, setBleed] = useState({ left: 0, right: 0 });

  useEffect(() => {
    const host = hostRef.current;
    const editorRoot = host?.closest<HTMLElement>(
      '[data-editor-root]:not([data-editor-node="element"]):not([data-editor-node="text"])'
    );

    if (!host || !editorRoot) return undefined;

    const update = () => {
      if (host.closest('[data-database-contain]')) {
        setBleed((current) =>
          current.left === 0 && current.right === 0
            ? current
            : { left: 0, right: 0 }
        );

        return;
      }

      const style = window.getComputedStyle(editorRoot);

      if (style.direction === 'rtl') {
        setBleed((current) =>
          current.left === 0 && current.right === 0
            ? current
            : { left: 0, right: 0 }
        );

        return;
      }

      const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
      const paddingRight = Number.parseFloat(style.paddingRight) || 0;
      const editorRect = editorRoot.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      const flushLeft =
        Math.abs(hostRect.left - (editorRect.left + paddingLeft)) < 8;
      const flushRight =
        Math.abs(editorRect.right - paddingRight - hostRect.right) < 8;
      const inNestedColumn =
        (paddingLeft > 0 && !flushLeft) || (paddingRight > 0 && !flushRight);
      const left =
        !inNestedColumn && flushLeft ? Math.max(0, Math.floor(paddingLeft)) : 0;
      const right =
        !inNestedColumn && flushRight
          ? Math.max(0, Math.floor(paddingRight))
          : 0;

      setBleed((current) =>
        current.left === left && current.right === right
          ? current
          : { left, right }
      );
    };

    const frame = window.requestAnimationFrame(update);
    const stopResize = observeResize([editorRoot, host], update);
    window.addEventListener('resize', update, { passive: true });

    return () => {
      window.cancelAnimationFrame(frame);
      stopResize();
      window.removeEventListener('resize', update);
    };
  }, [hostRef]);

  return bleed;
}

/** Keeps an active cell editor scrolled into view on entry and after the mobile soft keyboard shrinks visualViewport. */
export function useScrollEditingCellIntoView(
  editingRow: number | null,
  editingCol: number | null,
  rowCount: number,
  colCount: number,
  gridWindow: {
    scrollToCell: (row: number, col: number, align?: 'auto') => boolean;
  },
  tableRef: RefObject<HTMLTableElement | null>
) {
  const lastScrolledEditRef = useRef<string | null>(null);

  const revealFocusedInput = useCallback(
    (block: ScrollLogicalPosition) => {
      const table = tableRef.current;
      if (!table) return;
      const active = table.ownerDocument.activeElement;
      const target =
        active instanceof HTMLElement && table.contains(active)
          ? active
          : table.querySelector<HTMLElement>(
              'input, textarea, [contenteditable="true"]'
            );
      target?.scrollIntoView?.({ block, inline: 'nearest' });
    },
    [tableRef]
  );

  useLayoutEffect(() => {
    const editKey =
      editingRow === null || editingCol === null
        ? null
        : `${editingRow}:${editingCol}`;

    if (editKey === lastScrolledEditRef.current) return undefined;
    if (editingRow === null || editingCol === null) {
      lastScrolledEditRef.current = null;
      return undefined;
    }
    if (editingRow >= rowCount || editingCol >= colCount) return undefined;

    lastScrolledEditRef.current = editKey;
    gridWindow.scrollToCell(editingRow, editingCol, 'auto');
    const frame = window.requestAnimationFrame(() =>
      revealFocusedInput('nearest')
    );
    return () => window.cancelAnimationFrame(frame);
  }, [
    colCount,
    editingCol,
    editingRow,
    gridWindow,
    revealFocusedInput,
    rowCount,
  ]);

  useEffect(() => {
    if (
      editingRow === null ||
      editingCol === null ||
      editingRow >= rowCount ||
      editingCol >= colCount
    ) {
      return undefined;
    }
    const vv = window.visualViewport;
    if (!vv) return undefined;

    let lastHeight = vv.height;
    let frame = 0;
    const onResize = () => {
      const nextHeight = vv.height;
      const shrunk = nextHeight < lastHeight - 24;
      lastHeight = nextHeight;
      if (!shrunk) return;
      gridWindow.scrollToCell(editingRow, editingCol, 'auto');
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => revealFocusedInput('center'));
    };

    vv.addEventListener('resize', onResize, { passive: true });
    return () => {
      vv.removeEventListener('resize', onResize);
      window.cancelAnimationFrame(frame);
    };
  }, [
    colCount,
    editingCol,
    editingRow,
    gridWindow,
    revealFocusedInput,
    rowCount,
  ]);
}

/** Put a freshly added row's title into edit mode once it renders. */
export function usePendingTitleEdit(
  pendingNewRowId: string | null | undefined,
  rows: readonly RecordRow[]
) {
  const [handledId, setHandledId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  if (
    pendingNewRowId &&
    pendingNewRowId !== handledId &&
    rows.some((row) => row.id === pendingNewRowId)
  ) {
    setHandledId(pendingNewRowId);
    setEditingId(pendingNewRowId);
  }

  return [editingId, setEditingId] as const;
}

/** The table that a layout shows. Its rows come from the view. */
export interface TableModel extends DatabaseModel {
  readonly source: RecordSource;
}

export type LayoutProps = {
  database: TableModel;
  edit: TableEdit | null;
  hasActiveQuery: boolean;
  onClearQuery: () => void;
  openPage: (pageId: string) => void;
  /** What the view shows, in its order. */
  rows: readonly RecordRow[];
  view: DatabaseView;
  groupBy?: GroupableProperty | null;
  onAddRow?: AddRow;
  onPinRows?: (rowIds: readonly RowId[]) => void;
  pendingNewRowId?: RowId | null;
};

export const ROW_MENU_ITEM_CLASS =
  'flex min-h-12 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded pointer-coarse:min-h-12 pointer-coarse:rounded-md [&_svg]:size-4';

/** Dot color from the first status (or select) value on a row. */
export function rowAccent(
  properties: DatabaseProperties,
  row: RecordRow
): OptionColor | null {
  const property =
    properties.find((candidate) => candidate.type === 'status') ??
    properties.find((candidate) => candidate.type === 'select');

  if (!property || property.type === 'title') return null;

  const view = readCell(property, row.cells[property.id], row);

  return (view.type === 'status' || view.type === 'select') && view.value
    ? view.value.color
    : null;
}

export function RowActionsMenuContent({
  onArchive,
  onDuplicate,
  onOpenChange,
  onReturnFocus,
  openPage,
  row,
}: {
  onArchive: () => void;
  onDuplicate: () => void;
  onOpenChange: (open: boolean) => void;
  openPage: (pageId: string) => void;
  row: RecordRow;
  onReturnFocus?: () => void;
}) {
  const skipReturnFocusRef = useRef(false);

  return (
    <FloatingPopoverContent
      align="start"
      className="w-44 p-1"
      onFinalFocus={
        onReturnFocus
          ? (event) => {
              event.preventDefault();
              if (skipReturnFocusRef.current) {
                skipReturnFocusRef.current = false;

                return;
              }
              onReturnFocus();
            }
          : undefined
      }
      onKeyDownCapture={moveMenuFocusByArrow}
      role="menu"
    >
      {row.canOpen && (
        <button
          className={ROW_MENU_ITEM_CLASS}
          onClick={() => {
            skipReturnFocusRef.current = true;
            onOpenChange(false);
            openPage(row.id);
          }}
          role="menuitem"
          type="button"
        >
          <ExternalLinkIcon />
          Open
        </button>
      )}
      <button
        className={ROW_MENU_ITEM_CLASS}
        onClick={() => {
          onOpenChange(false);
          onDuplicate();
        }}
        role="menuitem"
        type="button"
      >
        <CopyIcon />
        Duplicate
      </button>
      <div className="my-1 border-t border-border" />
      <button
        className={cn(
          ROW_MENU_ITEM_CLASS,
          'text-destructive hover:text-destructive'
        )}
        onClick={() => {
          onOpenChange(false);
          onArchive();
        }}
        role="menuitem"
        type="button"
      >
        <Trash2Icon />
        Move to Trash
      </button>
    </FloatingPopoverContent>
  );
}

/** Row title that opens the page, or an inline input while renaming. */
export function RowTitle({
  className,
  edit,
  editing,
  onDone,
  openPage,
  row,
  stretch = false,
}: {
  edit: TableEdit | null;
  editing: boolean;
  onDone: () => void;
  openPage: (pageId: string) => void;
  row: RecordRow;
  className?: string;
  stretch?: boolean;
}) {
  const title = titleOf(row);

  if (edit && editing) {
    return (
      <CommitInput
        aria-label="Name"
        autoFocus
        className={cn('relative z-10 font-medium', className)}
        keepDraftOnFailure
        maxLength={MAX_TITLE_LENGTH}
        onCommit={(next) => edit.setRow(row.id, { title: next })}
        onDone={onDone}
        placeholder="Untitled"
        value={title ?? ''}
      />
    );
  }

  return (
    <button
      className={cn(
        'min-w-0 truncate text-left font-medium outline-none focus-visible:underline disabled:cursor-default',
        !title && 'text-muted-foreground',
        stretch && 'after:absolute after:inset-0 after:rounded-[inherit]',
        className
      )}
      disabled={!row.canOpen}
      onClick={() => openPage(row.id)}
      type="button"
    >
      {title || 'Untitled'}
    </button>
  );
}

export function GroupLabel({ group }: { group: DatabaseRowGroup }) {
  if (group.option) {
    return <OptionTag option={group.option} status />;
  }

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
      {group.color && (
        <span
          aria-hidden="true"
          className={cn(
            'size-2 shrink-0 rounded-full',
            OPTION_DOT_CLASSES[group.color]
          )}
        />
      )}
      <span className="truncate">{group.label}</span>
    </span>
  );
}

const groupKey = (group: DatabaseRowGroup) => group.key ?? '\u0000none';

/** Collapsed-state bookkeeping shared by every grouped layout. */
export function useCollapsedGroups() {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  return {
    isCollapsed: (group: DatabaseRowGroup) => collapsed.has(groupKey(group)),
    toggle: (group: DatabaseRowGroup) =>
      setCollapsed((current) => {
        const next = new Set(current);
        const key = groupKey(group);

        if (next.has(key)) next.delete(key);
        else next.add(key);

        return next;
      }),
  };
}

export function GroupHeader({
  collapsed,
  group,
  onAdd,
  onToggle,
}: {
  collapsed: boolean;
  group: DatabaseRowGroup;
  onToggle: () => void;
  onAdd?: () => void;
}) {
  return (
    <div className="group/group flex min-w-0 items-center gap-1.5 md:py-1 pointer-coarse:py-0">
      <button
        aria-expanded={!collapsed}
        aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${group.label}`}
        className="inline-flex size-12 min-h-12 min-w-12 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-5 md:min-h-0 md:min-w-0 md:rounded pointer-coarse:size-12 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:rounded-md"
        onClick={onToggle}
        type="button"
      >
        <ChevronRightIcon
          className={cn(
            'size-4 transition-transform duration-150 md:size-3.5 pointer-coarse:size-4',
            !collapsed && 'rotate-90'
          )}
        />
      </button>
      <GroupLabel group={group} />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {group.rows.length}
      </span>
      {onAdd && (
        <button
          aria-label={`New page in ${group.label}`}
          className="inline-flex size-12 min-h-12 min-w-12 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover/group:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 md:size-5 md:min-h-0 md:min-w-0 md:rounded pointer-coarse:size-12 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:rounded-md pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={onAdd}
          type="button"
        >
          <PlusIcon className="size-4 md:size-3.5 pointer-coarse:size-4" />
        </button>
      )}
    </div>
  );
}

export function NewRowButton({
  'aria-label': ariaLabel,
  className,
  label = 'New',
  onClick,
}: {
  onClick: () => void;
  'aria-label'?: string;
  className?: string;
  label?: string;
}) {
  return (
    <button
      aria-label={ariaLabel}
      className={cn(
        'flex min-h-12 w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground md:min-h-0 pointer-coarse:min-h-12',
        className
      )}
      onClick={onClick}
      type="button"
    >
      <PlusIcon className="size-4" />
      {label}
    </button>
  );
}

export function EmptyRows({
  children,
  hasActiveQuery,
  onClearQuery,
}: {
  hasActiveQuery: boolean;
  onClearQuery: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
      {hasActiveQuery ? (
        <>
          <span>No matching rows.</span>
          <button
            className="inline-flex min-h-12 items-center rounded-md border border-border bg-background px-3 text-sm text-foreground hover:bg-accent md:min-h-0 md:rounded md:px-2 md:py-0.5 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-3 pointer-coarse:text-sm"
            onClick={onClearQuery}
            type="button"
          >
            Clear search and filters
          </button>
        </>
      ) : (
        (children ?? <span>No pages yet.</span>)
      )}
    </div>
  );
}

/** Compact registry `Select` for view header settings. */
export function ViewSelect({
  label,
  onValueChange,
  options,
  value,
}: {
  label: string;
  onValueChange: (value: string) => void;
  options: ReadonlyArray<{ label: string; value: string }>;
  value: string;
}) {
  return (
    <Select
      onValueChange={(next) => {
        if (next != null) onValueChange(next);
      }}
      value={value}
    >
      <SelectTrigger
        aria-label={label}
        className="h-12 min-h-12 max-w-48 min-w-0 gap-1 text-sm data-[size=sm]:h-12 md:h-7 md:min-h-0 md:text-xs md:data-[size=sm]:h-7 pointer-coarse:h-12 pointer-coarse:min-h-12 pointer-coarse:text-sm pointer-coarse:data-[size=sm]:h-12"
        size="sm"
      >
        <span className="shrink-0 text-muted-foreground">{label}</span>
        <SelectValue>
          {options.find((option) => option.value === value)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className={NO_MOTION}>
        {options.map((option) => (
          <SelectItem
            className="min-h-12 text-sm md:min-h-0 md:text-xs pointer-coarse:min-h-12 pointer-coarse:text-sm"
            key={option.value}
            value={option.value}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Non-title properties a card or list row shows, minus hidden ones. */
export function visibleValueProperties(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>,
  exclude: ReadonlyArray<string | undefined> = []
) {
  const hidden = new Set(view.config.hiddenProperties);
  const skip = new Set(exclude);

  return properties.filter(
    (property): property is ValueProperty =>
      property.type !== 'title' &&
      !hidden.has(property.id) &&
      !skip.has(property.id)
  );
}
