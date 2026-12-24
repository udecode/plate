'use client';

import { cn } from 'cn';
import { GripHorizontal, GripVertical } from 'lucide-react';
import { nodesAbove, nodesGet, provide, slotFacet } from 'platejs';
import { readDndGutterTop } from 'platejs/dnd/react';
import {
  type Editor as PlateEditor,
  definePlugin,
  EditorRoot,
  type RenderNodeWrapperProps,
  useCreateEditor,
} from 'platejs/react';
import { BaseTablePlugin, BaseTableRowPlugin } from 'platejs/table';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { CalloutKit } from '@/registry/components/editor/callout';
import { ColumnKit } from '@/registry/components/editor/column';
import { DndKit, startBlockDrag } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { TableKit } from '@/registry/components/editor/table';

import {
  dndDocumentValue,
  dndOtherEditorValue,
} from './values/dnd-multi-editor-value';
import { dndTableValue } from './values/dnd-table-value';

type DndMultiEditorDemoTab = 'multi-editor' | 'table';

const TABS: ReadonlyArray<{ id: DndMultiEditorDemoTab; label: string }> = [
  { id: 'multi-editor', label: 'Multi-Editor' },
  { id: 'table', label: 'Table Rows & Columns' },
];

function RestingGrip({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      className={cn(
        'absolute -start-5.5 z-10 flex h-6 w-4.5 cursor-grab select-none items-center justify-center rounded-sm text-muted-foreground/45 hover:bg-accent hover:text-foreground active:cursor-grabbing print:hidden',
        // DndKit and TableKit show their own handles here on hover, so the
        // pointer has to reach the gutter underneath.
        '[@media(hover:hover)]:sm:pointer-events-none',
        className
      )}
      contentEditable={false}
      data-slot="resting-grip"
      draggable
      tabIndex={-1}
      type="button"
      {...props}
    >
      <GripVertical className="size-4" />
    </button>
  );
}

function BlockGrip({ children, editor, element }: RenderNodeWrapperProps) {
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const gripRef = React.useRef<HTMLButtonElement>(null);

  // Centers the grip on the first line, where the hover handle sits.
  React.useLayoutEffect(() => {
    if (!wrapperRef.current || !gripRef.current) return;

    const top = readDndGutterTop(editor, element, wrapperRef.current);

    if (top !== null) gripRef.current.style.top = `${Math.round(top)}px`;
  }, [editor, element]);

  return (
    <div ref={wrapperRef} className="group/dnd-cue relative">
      {children}
      <RestingGrip
        ref={gripRef}
        aria-label="Drag block"
        className="top-0.5 group-has-[[data-slot=column]]/dnd-cue:top-[17px]! [@media(hover:hover)]:sm:group-hover/dnd-cue:opacity-0 [@media(hover:hover)]:sm:group-has-[[data-gutter-active],[data-actions-open]]/dnd-cue:opacity-0"
        onDragStart={(event) => startBlockDrag(editor, event, element)}
      />
    </div>
  );
}

function TableGrip({
  children,
  editor,
  element,
  renderPath,
}: RenderNodeWrapperProps) {
  const isHeader = renderPath[1] === 0;
  const isFirstCol = renderPath[2] === 0;

  return (
    <div className="*:py-0!">
      {children}
      {isHeader && (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 left-1/2 z-10 flex h-4 w-6 -translate-x-1/2 -translate-y-full items-center justify-center text-muted-foreground/45 select-none print:hidden"
          contentEditable={false}
          data-slot="resting-col-grip"
        >
          <GripHorizontal className="size-4" />
        </span>
      )}
      {isHeader && isFirstCol && (
        <RestingGrip
          aria-label="Drag table"
          className="top-0 h-4 -translate-y-full"
          title="Drag table"
          onDragStart={(event) => {
            const table = nodesAbove(editor, {
              at: element,
              type: BaseTablePlugin,
            })?.[0];

            if (table) startBlockDrag(editor, event, table);
          }}
        />
      )}
      {!isHeader && (
        <RestingGrip
          aria-label="Drag row"
          className="top-1/2 -translate-y-1/2 md:[@media(hover:hover)]:group-hover/row:opacity-0"
          onDragStart={(event) => {
            const row = nodesAbove(editor, {
              at: element,
              type: BaseTableRowPlugin,
            })?.[0];

            if (row) startBlockDrag(editor, event, row);
          }}
        />
      )}
    </div>
  );
}

const BlockGripPlugin = definePlugin({
  key: 'demoBlockGrip',
  build() {
    return [
      provide(slotFacet, {
        component: {
          component: BlockGrip,
          match: ({
            editor,
            renderPath,
          }: {
            readonly editor: PlateEditor;
            readonly renderPath: readonly number[];
          }) =>
            renderPath.length === 1 &&
            !nodesGet(editor, renderPath, { type: BaseTablePlugin }),
        },
        name: 'wrapNode',
        pluginKey: 'demoBlockGrip',
      }),
    ];
  },
});

const TableGripPlugin = definePlugin({
  key: 'demoTableGrip',
  build() {
    return [
      provide(slotFacet, {
        component: {
          component: TableGrip,
          match: ({
            editor,
            renderPath: [table, row, cell, block, ...rest],
          }: {
            readonly editor: PlateEditor;
            readonly renderPath: readonly number[];
          }) =>
            block === 0 &&
            rest.length === 0 &&
            (row === 0 || (row > 0 && cell === 0)) &&
            Boolean(nodesGet(editor, [table], { type: BaseTablePlugin })),
        },
        name: 'wrapNode',
        pluginKey: 'demoTableGrip',
      }),
    ];
  },
});

const DOCUMENT_PLUGINS = [
  ...BasicNodesKit,
  ...ListKit,
  ...CalloutKit,
  ...DndKit,
  BlockGripPlugin,
];

function Card({
  badge,
  children,
  detail,
  dot,
  title,
}: React.PropsWithChildren<
  Record<'badge' | 'title', string> & { detail?: string; dot?: string }
>) {
  return (
    <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card max-md:shrink-0 md:min-h-0 md:flex-1">
      <header className="flex h-8.5 shrink-0 items-center justify-between gap-2 border-b bg-muted/25 px-3 md:h-9.5">
        <h3 className="flex min-w-0 items-baseline gap-1.5 text-xs font-medium">
          <span className="shrink-0">{title}</span>
          <span className="truncate font-normal text-muted-foreground md:max-lg:hidden">
            {detail}
          </span>
        </h3>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 text-[11px]/4.5 text-muted-foreground',
            dot && 'rounded-full border bg-background px-2'
          )}
        >
          {dot && <span className={cn('size-1.5 rounded-full', dot)} />}
          {badge}
        </span>
      </header>
      {children}
    </section>
  );
}

function PaneEditor({ editor }: { editor: PlateEditor }) {
  return (
    <EditorRoot editor={editor}>
      <EditorContainer>
        <Editor
          className="min-h-full ps-8 pe-3 pt-1.5 pb-2.5 text-sm md:py-4 md:ps-11 md:pe-4 max-md:[&_h3]:mt-0 max-md:[&_h3]:text-base md:[&_h3]:mt-1"
          variant="none"
        />
      </EditorContainer>
    </EditorRoot>
  );
}

function MultiEditorTab() {
  const documentEditor = useCreateEditor({
    id: 'dnd-document',
    plugins: DOCUMENT_PLUGINS,
    initialValue: dndDocumentValue,
  });
  const otherEditor = useCreateEditor({
    id: 'dnd-other-editor',
    plugins: DOCUMENT_PLUGINS,
    initialValue: dndOtherEditorValue,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 md:grid md:grid-cols-3 md:grid-rows-[minmax(0,1fr)] md:gap-4 md:p-4">
      <Card badge="Synced · Move" dot="bg-emerald-500" title="Launch Brief">
        <PaneEditor editor={documentEditor} />
      </Card>
      <Card
        badge="Synced · Move"
        detail="Split view"
        dot="bg-emerald-500"
        title="Launch Brief"
      >
        <PaneEditor editor={documentEditor} />
      </Card>
      <Card
        badge="Separate doc · Copy"
        dot="bg-amber-500"
        title="Weekly Update"
      >
        <PaneEditor editor={otherEditor} />
      </Card>
    </div>
  );
}

function TableDndTab() {
  const editor = useCreateEditor({
    plugins: [...DOCUMENT_PLUGINS, ...TableKit, ...ColumnKit, TableGripPlugin],
    initialValue: dndTableValue,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col p-2 md:p-4">
      <Card badge="Q3 release · 4 milestones" title="Launch Readiness">
        <EditorRoot editor={editor}>
          <EditorFrame className="flex-1">
            <EditorContainer>
              <Editor
                className={cn(
                  'mx-auto min-h-full w-full max-w-4xl pt-1.5 pb-3 ps-8 pe-3 text-sm max-md:[&_h2]:mt-0 max-md:[&_h2]:text-base md:px-14 md:py-5 md:[&_h2]:mt-1',
                  // Align table row/column grips and hover pills onto the same rail with unbroken hairlines and compact block rhythm.
                  '[&_td:first-child]:overflow-visible [&_th]:overflow-visible max-md:[&_table]:text-xs max-md:[&_:is(td,th)]:px-1.5! [&_th:nth-child(1)]:w-[32%] [&_th:nth-child(2)]:w-[25%] [&_th:nth-child(3)]:w-[26%] [&_th:nth-child(4)]:w-[17%]',
                  '[&_[data-node-type=table]]:-ms-5.5! [&_[data-node-type=table]_div:has(>table)]:ps-5.5! [&_.editor-row-drag-handle]:start-[1px]! [&_.editor-row-drag-handle]:h-5!',
                  '[&_[data-node-type=table]_div:has(>div>table)]:overflow-visible! [&_[data-node-type=table]_div:has(>div>table)]:pb-3!',
                  '[&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="row"]]:-bottom-3.5! [&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="row"]]:start-5.5! [&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="row"]]:h-3! [&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="row"]_svg]:size-2.5!',
                  '[&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="column"]]:-end-3.5! [&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="column"]]:w-3! [&_[data-node-type=table]_button[aria-label*="Add"][aria-label$="column"]_svg]:size-2.5!',
                  '[&_[data-table-overlay]_button[aria-label*="Insert"][aria-label$="row"]]:-translate-x-1/2!',
                  '[&_[data-table-overlay]_div:has(>[data-table-column-handle])]:-translate-y-full!',
                  '[&_[data-slot=column]_[data-node-type=column]>div]:px-2! md:[&_[data-slot=column]_[data-node-type=column]>div]:px-3!',
                  '[&_[data-node-type=callout]]:mt-5! max-md:[&_[data-slot=callout-body]]:pe-0!',
                  '[&_.editor-column-drag-handle]:rounded-sm [&_.editor-column-drag-handle]:bg-card [&_.editor-column-drag-handle]:opacity-100 [&_.editor-column-drag-handle_button]:h-3.5! [&_.editor-column-drag-handle_button]:w-5! [&_.editor-column-drag-handle_button]:p-0! [&_.editor-column-drag-handle_svg]:opacity-45 [&_.editor-column-drag-handle:hover_svg]:opacity-100'
                )}
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </Card>
    </div>
  );
}

export default function DndMultiEditorDemo({
  defaultTab = 'multi-editor',
}: {
  defaultTab?: DndMultiEditorDemoTab;
}) {
  const [activeTab, setActiveTab] =
    React.useState<DndMultiEditorDemoTab>(defaultTab);

  return (
    <div
      className="flex h-full min-h-[620px] w-full flex-col bg-background [&_.editor-gutterLeft_svg]:size-4"
      data-slot="dnd-multi-editor-demo"
    >
      <div className="flex shrink-0 items-center gap-3 border-b bg-muted/30 px-2.5 py-1.5 md:px-4">
        <div
          aria-label="Drag and drop demo views"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {TABS.map((tab) => (
            <Button
              key={tab.id}
              aria-selected={activeTab === tab.id}
              className="h-7 px-2.5 text-xs"
              role="tab"
              size="sm"
              type="button"
              variant={activeTab === tab.id ? 'secondary' : 'ghost'}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>
        <p className="ms-auto hidden truncate text-xs text-muted-foreground sm:block">
          {activeTab === 'multi-editor'
            ? 'Synced views move · Separate docs copy · ⌥ / Ctrl always copies'
            : 'Drag grips to reorder rows, columns, or blocks'}
        </p>
        <p className="ms-auto truncate text-[11px] text-muted-foreground sm:hidden">
          {activeTab === 'multi-editor'
            ? 'Drag to move or copy'
            : 'Drag grips to reorder'}
        </p>
      </div>
      {activeTab === 'multi-editor' && <MultiEditorTab />}
      {activeTab === 'table' && <TableDndTab />}
    </div>
  );
}
