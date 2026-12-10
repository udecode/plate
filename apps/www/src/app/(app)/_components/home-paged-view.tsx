'use client';

import { NodeApi } from 'platejs';
import { PaginationPlugin, usePageLayout } from 'platejs/pagination/react';
import { useEditor, useEditorHistory, useEditorSelector } from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import { BaseTocPlugin } from 'platejs/toc';
import * as React from 'react';

import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
} from '@/components/ui/menubar';
import { cn } from '@/lib/utils';
import { PagedEditor } from '@/registry/blocks/editor-paged/components/editor/paged-editor';
import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import { refreshPageChrome } from '@/registry/components/editor/page-chrome-plugin';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import { homePagedValue } from './home-content';

type PagedEditorInstance = ReturnType<typeof useEditor>;

const exportDocx = async (editor: PagedEditorInstance) => {
  refreshPageChrome(editor, editor.plugin(PaginationPlugin).api.getPage());

  const { exportDocx: run } = await import('platejs/docx/export');
  const result = await run(editor, {
    lossPolicy: 'allow',
    projection: 'accepted',
    styles: DOCX_EXPORT_STYLES,
  });

  if (!result.ok) return;

  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = 'master-services-agreement.docx';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const TRIGGER =
  'h-7 rounded-md px-2 text-[13px] font-normal text-foreground/80 hover:bg-muted data-[state=open]:bg-muted';

/** The document menubar. Only the Paged stage shows one. */
function PagedMenubar() {
  const editor = useEditor();
  const layout = usePageLayout();
  const pagination = editor.plugin(PaginationPlugin).api;
  const { canRedo, canUndo, redo, undo } = useEditorHistory({});
  const format = layout === null ? 'pageless' : pagination.getPage().preset;

  return (
    <Menubar
      className="h-8 shrink-0 gap-0 border-b bg-background px-2 print:hidden"
      data-slot="home-paged-menubar"
    >
      <MenubarMenu>
        <MenubarTrigger className={TRIGGER}>File</MenubarTrigger>
        <MenubarContent>
          <MenubarItem onSelect={() => void exportDocx(editor)}>
            Download as Word (.docx)
          </MenubarItem>
          <MenubarItem
            onSelect={() => {
              refreshPageChrome(editor, pagination.getPage());
              window.print();
            }}
          >
            Print / Save as PDF
            <MenubarShortcut>⌘P</MenubarShortcut>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger className={TRIGGER}>Edit</MenubarTrigger>
        <MenubarContent>
          <MenubarItem disabled={!canUndo} onSelect={undo}>
            Undo
            <MenubarShortcut>⌘Z</MenubarShortcut>
          </MenubarItem>
          <MenubarItem disabled={!canRedo} onSelect={redo}>
            Redo
            <MenubarShortcut>⇧⌘Z</MenubarShortcut>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger className={TRIGGER}>Insert</MenubarTrigger>
        <MenubarContent>
          <MenubarItem
            onSelect={() => {
              editor.update((tx) => {
                tx.plugin(BaseTablePlugin).insert(
                  { header: true },
                  { select: true }
                );
              });
            }}
          >
            Table
          </MenubarItem>
          <MenubarItem
            onSelect={() => {
              editor.update((tx) => {
                tx.plugin(BaseTocPlugin).insert({}, { select: true });
              });
            }}
          >
            Table of contents
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger className={TRIGGER}>View</MenubarTrigger>
        <MenubarContent>
          <MenubarRadioGroup
            value={format}
            onValueChange={(value) => {
              if (value === 'pageless') {
                pagination.setEnabled(false);

                return;
              }

              pagination.setEnabled(true);
              pagination.setPage({
                ...pagination.getPage(),
                preset: value === 'a4' ? 'a4' : 'letter',
              });
            }}
          >
            <MenubarRadioItem value="letter">Letter</MenubarRadioItem>
            <MenubarRadioItem value="a4">A4</MenubarRadioItem>
            <MenubarSeparator />
            <MenubarRadioItem value="pageless">Pageless</MenubarRadioItem>
          </MenubarRadioGroup>
        </MenubarContent>
      </MenubarMenu>
    </Menubar>
  );
}

const WORD_RE = /\S+/g;

function PagedStatusBar() {
  const editor = useEditor();
  const layout = usePageLayout();
  const ref = React.useRef<HTMLDivElement>(null);
  const [page, setPage] = React.useState(1);
  const pageCount = layout?.pageCount ?? 1;
  const words = useEditorSelector(
    (current) =>
      current.read
        .children()
        .reduce(
          (total, node) =>
            total + (NodeApi.string(node).match(WORD_RE)?.length ?? 0),
          0
        ),
    { dependsOn: ['document'] }
  );

  React.useEffect(() => {
    const canvas = ref.current
      ?.closest('[data-slot="paged-editor"]')
      ?.querySelector<HTMLElement>('[data-slot="editor-container"]');

    if (!canvas) return undefined;

    const update = () => {
      const perPage = canvas.scrollHeight / pageCount;
      const middle = canvas.scrollTop + canvas.clientHeight / 2;

      setPage(Math.min(pageCount, Math.max(1, Math.ceil(middle / perPage))));
    };

    update();
    canvas.addEventListener('scroll', update, { passive: true });

    return () => canvas.removeEventListener('scroll', update);
  }, [pageCount]);

  return (
    <div
      ref={ref}
      className="flex h-7 shrink-0 items-center justify-between gap-3 border-t bg-background px-3 text-xs text-muted-foreground tabular-nums print:hidden"
      data-slot="home-paged-status"
    >
      <span className="truncate">
        {layout === null ? 'Pageless' : `Page ${page} of ${pageCount}`}
        <span className="hidden sm:inline">{` · ${words} words`}</span>
      </span>
      <button
        className="inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 font-mono text-xs text-foreground hover:bg-muted"
        title="Download as Word (.docx)"
        type="button"
        onClick={() => void exportDocx(editor)}
      >
        DOCX ⇄
      </button>
    </div>
  );
}

export function HomePagedView() {
  return (
    <PagedEditor
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        '[&_[data-editor=true]]:font-[Iowan_Old_Style,Palatino_Linotype,Palatino,Georgia,serif]'
      )}
      footer={<PagedStatusBar />}
      header={<PagedMenubar />}
      initialValue={homePagedValue}
    />
  );
}
