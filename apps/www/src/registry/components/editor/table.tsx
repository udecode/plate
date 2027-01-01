'use client';

import { cn } from 'cn';
import { GripHorizontal, GripVertical, PlusIcon } from 'lucide-react';
import { domElementSpecFacet, elementOf, type NodeKey, provide } from 'platejs';
import type { Mounted } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  slotView,
  useEditor,
} from 'platejs/react';
import type {
  TableCellElement as TableCellElementNode,
  TableElement as TableElementNode,
  TableRowElement as TableRowElementNode,
} from 'platejs/table';
import {
  bindPassiveTableElement,
  type TableAxis,
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
  useTableSurface,
} from 'platejs/table/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { buttonVariants } from '@/components/ui/button';
import {
  readTableSlots,
  TableBandMenu,
  TableFloatingToolbar,
  type TableSurface,
} from '@/registry/components/editor/table-menus';
import {
  buildPassiveCellClassName,
  CELL_PASSIVE_NORMAL_CLASS,
  ROW_NO_CONTROLS_CLASS,
  TABLE_PASSIVE_SCROLL_CLASS,
  TABLE_PASSIVE_SCROLL_FRAME_CLASS,
  TABLE_PASSIVE_WRAPPER_CLASS,
  tableCellDomSpec,
  tableDomSpec,
  tableRowDomSpec,
} from '@/registry/components/editor/table-spec';
import { TableViewContext } from '@/registry/components/editor/table-toolbar-button';
import { isEditorReviewReadOnlyMode } from '@/registry/lib/editor-facets';
import { createSharedResizeObserver } from '@/registry/lib/resize-observer';

export { TableDataToolsContext } from '@/registry/components/editor/table-menus';
export { TableSplitCellPicker } from '@/registry/components/editor/table-toolbar-button';

const cssVar = (name: string, value: unknown) =>
  ({ [name]: value || undefined }) as React.CSSProperties;

const aside = (content: React.ReactNode) =>
  content ? (
    <div
      className="sticky start-0 ps-4 md:pe-7 [[data-readonly=true]_&]:md:pe-0"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      {content}
    </div>
  ) : null;

export function TableElement({
  afterTable,
  beforeTable,
  footer,
  tableMinWidth,
  ...props
}: EditorElementProps<TableElementNode> & {
  afterTable?: React.ReactNode;
  beforeTable?: React.ReactNode;
  /** Rows of the component's own, below the rows of the document. */
  footer?: React.ReactNode;
  /** Minimum table width in px so narrow viewports scroll instead of crushing columns. */
  tableMinWidth?: number;
}) {
  const { editor, element } = props;
  const {
    class: className,
    style,
    ...attrs
  } = tableDomSpec(element).attrs ?? {};
  return (
    <EditorElement
      {...props}
      {...attrs}
      className={cn(className, props.className)}
      style={style ? { paddingInlineStart: element.marginLeft } : undefined}
    >
      {aside(beforeTable)}
      <div
        className={TABLE_PASSIVE_SCROLL_FRAME_CLASS}
        data-table-scroll-frame="true"
      >
        <div className={TABLE_PASSIVE_SCROLL_CLASS} data-table-scroll="true">
          <div
            className={TABLE_PASSIVE_WRAPPER_CLASS}
            data-table-wrapper="true"
          >
            <table
              ref={(tableEl) =>
                bindPassiveTableElement(editor, element, tableEl)
              }
              className={cn(
                'me-0 table h-px w-full table-fixed border-separate border-spacing-0',
                tableMinWidth && 'min-w-[max(100%,var(--table-min-width))]'
              )}
              data-table-passive="true"
              style={cssVar(
                '--table-min-width',
                tableMinWidth && `${tableMinWidth}px`
              )}
            >
              <tbody className="min-w-full">{props.children}</tbody>
              {footer && <tfoot>{footer}</tfoot>}
            </table>
          </div>
        </div>
      </div>
      {aside(afterTable)}
    </EditorElement>
  );
}

export function TableRowElement(
  props: EditorElementProps<TableRowElementNode>
) {
  const { height } = props.element;
  return (
    <EditorElement
      {...props}
      as="tr"
      className={ROW_NO_CONTROLS_CLASS}
      style={cssVar('--tableRowMinHeight', height && `${height}px`)}
    />
  );
}

export function TableCellElement(
  props: EditorElementProps<TableCellElementNode>
) {
  const { backgroundColor, colSpan, header, locked, rowSpan } = props.element;
  const cellAttrs = {
    colSpan: colSpan && colSpan > 1 ? colSpan : undefined,
    'data-locked': locked === true ? 'true' : undefined,
    rowSpan: rowSpan && rowSpan > 1 ? rowSpan : undefined,
  };
  return (
    <EditorElement
      {...props}
      {...cellAttrs}
      as={header === true ? 'th' : 'td'}
      className={cn(buildPassiveCellClassName(props.element), props.className)}
      style={cssVar('--cellBackground', backgroundColor)}
    />
  );
}

const PLAIN_CELL = { className: CELL_PASSIVE_NORMAL_CLASS, tag: 'td' };

TableCellElement.domSpec = ({ element }: { element: TableCellElementNode }) => {
  const { attrs = {}, tag } = tableCellDomSpec(element);
  const { class: className, ...own } = attrs;
  return className === PLAIN_CELL.className && !Object.keys(own).length
    ? PLAIN_CELL
    : { attrs: own, className, tag };
};

const AXES = {
  column: {
    extend:
      'inset-y-0 -end-6 w-5 [mask-image:var(--table-scroll-fade-mask,none)] before:inset-y-0 before:-start-1.25 before:w-1.25',
    grip: <GripHorizontal />,
    handle: 'top-0 h-4 w-6 -translate-x-1/2 -translate-y-2/3',
    insert: 'z-45 -translate-x-1/2 -translate-y-2/3',
    label: 'Resize column (double-click to auto-fit)',
    lock: 'columnInsertLocked',
    resize: 'w-2 -translate-x-1/2 cursor-col-resize',
  },
  row: {
    extend:
      '-bottom-6 start-4 end-0 h-5 group-has-[[data-table-bottom-toolbar-open=true]]/table:hidden before:inset-x-0 before:-top-1.25 before:h-1.25',
    grip: <GripVertical />,
    handle: 'start-0 h-6 w-4 -translate-y-1/2',
    insert:
      'z-55 -translate-x-1/2 -translate-y-1/2 md:-translate-x-full md:rtl:translate-x-0',
    label: 'Resize row',
    lock: 'tableLocked',
    resize: 'h-2 -translate-y-1/2 cursor-row-resize',
  },
} as const;
const HIDDEN = { display: 'none' };
const LINE_CLASS =
  'pointer-events-none absolute bg-ring/80 [mask-image:var(--table-scroll-fade-mask,none)]';
const EXTEND_CLASS =
  // Touch reaches row insertion through the table toolbar's 40px buttons.
  'pointer-events-auto absolute z-30 flex cursor-pointer touch-none items-center justify-center rounded-md border border-transparent bg-muted/50 text-muted-foreground opacity-0 transition-[opacity,background-color,color] duration-100 select-none before:absolute hover:border-border/80 hover:bg-accent hover:text-foreground focus-visible:opacity-100 pointer-coarse:hidden [@media(hover:none)]:hidden';
const INSERT_CLASS =
  'pointer-events-none absolute size-4 cursor-pointer rounded-full border border-border bg-background p-0 leading-none text-muted-foreground opacity-0 shadow-xs transition-[opacity,color,background-color,border-color] duration-100 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:[@media(hover:hover)]:pointer-events-auto';
const HANDLE_CLASS = cn(
  buttonVariants({ variant: 'outline' }),
  'absolute inset-0 size-full cursor-grab touch-none overflow-hidden p-0 text-muted-foreground opacity-0 transition-[opacity,background-color,border-color,color] duration-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-0 focus-visible:ring-offset-0 active:cursor-grabbing has-[>svg]:px-0 data-[selected=true]:border-editor-primary! data-[selected=true]:bg-editor-primary! data-[selected=true]:text-primary-foreground! data-[selected=true]:opacity-100 md:[@media(hover:hover)]:opacity-100'
);

function AxisControls({
  axis,
  surface,
}: {
  axis: TableAxis;
  surface: TableSurface;
}) {
  const editor = useEditor();
  const { grip, label, lock, ...classes } = AXES[axis];
  const controls = surface.controls[axis];
  const handle = surface.handle[axis];
  const insert = surface.insert[axis];
  const resize = surface.resize[axis];
  const extend = surface.extend?.axis === axis ? surface.extend : null;
  const isMenuOpen = surface.menu?.axis === axis;
  const drags = axis === 'row' ? readTableSlots(editor, 'table.dnd') : [];
  const startDrag = (event: React.DragEvent) => {
    const key = handle?.key as NodeKey;
    const element = elementOf(editor, key)?.node;
    if (!element || isEditorReviewReadOnlyMode(editor)) {
      event.preventDefault();
      return;
    }
    const { readOnly } = editor;
    drags.some(
      (render) => render({ element, event, readOnly, tableKey: key }) !== false
    );
  };
  return (
    <>
      {!surface.isLocked && !surface.locks[lock] && (
        <button
          {...controls.extend}
          aria-label={`Add ${axis}`}
          className={cn(
            EXTEND_CLASS,
            classes.extend,
            extend && 'border-ring bg-accent opacity-100'
          )}
          title={`Click to add a ${axis}, or drag to add several`}
          type="button"
        >
          {extend?.count ? (
            <span className="text-xs font-medium">+{extend.count}</span>
          ) : (
            <PlusIcon className="size-3.5" />
          )}
        </button>
      )}
      <div
        {...controls.resize}
        aria-label={label}
        className={cn(
          'pointer-events-auto absolute touch-none outline-none focus-visible:bg-ring/50',
          classes.resize
        )}
        style={resize ?? HIDDEN}
      />
      <button
        {...controls.insert}
        aria-label={`Insert ${axis}`}
        className={cn(INSERT_CLASS, classes.insert)}
        style={insert ?? HIDDEN}
        title={`Insert ${axis}`}
        type="button"
      >
        <PlusIcon className="mx-auto block size-3" />
      </button>
      {handle && (
        <div
          className={cn(
            'pointer-events-none absolute z-51 md:[@media(hover:hover)]:pointer-events-auto',
            classes.handle
          )}
          data-table-row-handle-slot={axis === 'row' ? 'true' : undefined}
          style={handle.style}
        >
          <button
            {...controls.handle}
            aria-expanded={isMenuOpen}
            aria-haspopup="menu"
            aria-label={`Drag ${axis} or open ${axis} actions`}
            className={cn(
              HANDLE_CLASS,
              axis === 'row' && 'editor-row-drag-handle'
            )}
            data-editor-keep-selection-visible=""
            data-selected={handle.isSelected}
            data-table-column-handle={axis === 'column' ? 'true' : undefined}
            draggable={drags.length > 0}
            type="button"
            onDragStart={startDrag}
          >
            {grip}
          </button>
          {isMenuOpen && <TableBandMenu surface={surface} />}
        </div>
      )}
    </>
  );
}

/** Draws inside the wrapper of a table. */
function TablePortal({
  children,
  mounted,
  wrapperEl,
}: {
  children: React.ReactNode;
  mounted: Mounted | null;
  wrapperEl: HTMLElement;
}) {
  const [host] = React.useState(() => {
    const el = wrapperEl.ownerDocument.createElement('div');
    el.className = 'pointer-events-none absolute inset-0';
    el.setAttribute('contenteditable', 'false');
    el.dataset.editorRootChromeIgnore = 'true';
    el.dataset.foreignSurface = 'table-controls';
    el.dataset.tableOverlay = 'true';
    el.dataset.tablePortalHost = 'true';
    return el;
  });
  React.useLayoutEffect(() => {
    let focused: HTMLElement | null = null;
    const isFocused = () =>
      host.contains((host.getRootNode() as Document).activeElement);
    // Each draw of the table by the view takes out an element that is not its own, unless that is hidden from a screen
    // reader. These controls are not, so they go back in at once, with the focus that they had.
    const attach = () => {
      if (host.parentNode === wrapperEl) return;
      wrapperEl.append(host);
      focused?.focus({ preventScroll: true });
    };
    const onFocusIn = ({ target }: FocusEvent) => {
      focused = target as HTMLElement;
    };
    // Chromium also sends this for a control that a draw takes out.
    const onFocusOut = () =>
      queueMicrotask(() => {
        if (!isFocused()) focused = null;
      });
    attach();
    host.addEventListener('focusin', onFocusIn);
    host.addEventListener('focusout', onFocusOut);
    const stop = mounted?.view.subscribe(attach);
    return () => {
      stop?.();
      host.removeEventListener('focusin', onFocusIn);
      host.removeEventListener('focusout', onFocusOut);
      host.remove();
    };
  }, [host, mounted, wrapperEl]);
  return createPortal(children, host);
}

/** Leaves out the space between pages, which lies above the text of each row that starts a page. */
function fadeMaskOf(wrapperEl: HTMLElement) {
  const origin = wrapperEl.getBoundingClientRect();
  const scale = origin.height / wrapperEl.offsetHeight || 1;
  const starts = wrapperEl.querySelectorAll<HTMLElement>('[data-page-row]');
  const stops = [...starts].map((start) => {
    const row = (start.closest('tr') ?? start).getBoundingClientRect();
    const top = (row.top - origin.top) / scale;
    const bottom = top + Number(start.dataset.pageSpace);
    return `#000 ${top}px, transparent ${top}px ${bottom}px, #000 ${bottom}px`;
  });
  return stops.length ? `linear-gradient(to bottom, ${stops.join(', ')})` : '';
}

/** Marks the sides of each table that has more columns to scroll to. */
function useTableScrollIndicators(mounted: Mounted | null) {
  React.useEffect(() => {
    if (!mounted) return undefined;
    const { host: root, view } = mounted;
    let frame = 0;
    const mark = (el: Element, name: string, isOn: boolean) => {
      if (el.hasAttribute(name) === isOn) return;
      if (isOn) el.setAttribute(name, 'true');
      else el.removeAttribute(name);
    };
    // The list is live, so the page is not searched again for each draw.
    const tables = root.getElementsByTagName('table');
    const sync = (tableEl: HTMLTableElement) => {
      const wrapperEl = tableEl.parentElement;
      const scroller = wrapperEl?.parentElement;
      const frameEl = scroller?.parentElement;
      if (!wrapperEl || !frameEl || !scroller.dataset.tableScroll) return;
      observer.observe(scroller);
      observer.observe(tableEl);
      const box = scroller.getBoundingClientRect();
      const own = tableEl.getBoundingClientRect();
      const left = box.left - own.left > 2;
      const right = own.right - box.right > 2;
      const isRtl = getComputedStyle(scroller).direction === 'rtl';
      mark(scroller, 'data-table-scroll-x-fit', !left && !right);
      mark(frameEl, 'data-table-scroll-start', isRtl ? right : left);
      mark(frameEl, 'data-table-scroll-end', isRtl ? left : right);
      const mask = root.dataset.editorPaged === 'true' && fadeMaskOf(wrapperEl);
      frameEl.style.setProperty('--table-scroll-fade-mask', mask || '');
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        for (const tableEl of tables) sync(tableEl);
      });
    };
    const observer = createSharedResizeObserver(schedule);
    const onScroll = ({ target }: Event) => {
      const tableEl = (target as HTMLElement).querySelector('table');
      if (tableEl) sync(tableEl);
    };
    const stop = view.subscribe(schedule);
    const abort = new AbortController();
    const options = { capture: true, passive: true, signal: abort.signal };
    root.addEventListener('editor-dom-freeze-change', schedule, options);
    root.addEventListener('scroll', onScroll, options);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      stop();
      observer.disconnect();
      abort.abort();
    };
  }, [mounted]);
}

/** The one set of controls and the one toolbar that all tables of a `PlateView` share. */
export function TableActiveOverlay() {
  const surface = useTableSurface();
  const { active, controls, cursor, line, mounted, selected, setGuide } =
    surface;
  useTableScrollIndicators(mounted);
  return (
    <TableViewContext value={mounted}>
      {selected && (
        <TablePortal
          key={`bar:${selected.key}`}
          mounted={mounted}
          wrapperEl={selected.wrapperEl}
        >
          <TableFloatingToolbar surface={surface} table={selected} />
        </TablePortal>
      )}
      {active && (
        <TablePortal
          key={active.key}
          mounted={mounted}
          wrapperEl={active.wrapperEl}
        >
          <div
            {...controls.overlay}
            className={cn(
              'pointer-events-none absolute inset-0 z-40 select-none',
              cursor && 'pointer-events-auto'
            )}
            contentEditable={false}
            data-editor-root-chrome-ignore="true"
            style={{ cursor: cursor ?? undefined }}
          >
            <div
              className={cn(
                LINE_CLASS,
                'start-4 end-0 h-0.75 -translate-y-1/2'
              )}
              style={line.row ?? HIDDEN}
            />
            <div
              className={cn(LINE_CLASS, 'inset-y-0 w-0.75 -translate-x-1/2')}
              data-table-drag-indicator="true"
              style={line.column ?? HIDDEN}
            />
            <div
              ref={setGuide}
              className={cn(
                LINE_CLASS,
                'inset-y-0 hidden w-0.75 -translate-x-1/2',
                !cursor && 'opacity-0 md:[@media(hover:hover)]:opacity-100'
              )}
              data-table-hover-indicator="true"
            />
            <AxisControls axis="column" surface={surface} />
            <AxisControls axis="row" surface={surface} />
          </div>
        </TablePortal>
      )}
    </TableViewContext>
  );
}

const drawnBy = (type: string, renderer: typeof tableRowDomSpec) =>
  provide(domElementSpecFacet, { renderer, type });

export const TableKit = [
  TablePlugin.configure({ initialState: { defaultTableWidth: null } }),
  drawnBy(TablePlugin.key, tableDomSpec),
  slotView('afterEditable', TableActiveOverlay),
  TableRowPlugin,
  drawnBy(TableRowPlugin.key, tableRowDomSpec),
  TableCellPlugin,
  drawnBy(TableCellPlugin.key, tableCellDomSpec),
];
