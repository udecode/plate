'use client';

import { useQueryStates } from 'nuqs';
import { childrenGet, type EditorStateField } from 'platejs';
import type { DOMSpec } from 'platejs/dom';
import { history } from 'platejs/history';
import type { PageLayoutSnapshot, PageSettings } from 'platejs/pagination';
import { PaginationSurface, usePageLayout } from 'platejs/pagination/react';
import {
  PlateView,
  EditorRoot,
  nodeViews,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useSetStateField,
} from 'platejs/react';
import { tableViewFeature } from 'platejs/table/react';
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { cn } from '@/utils/cn';

import {
  createPageSettingsField,
  PAGE_GAP,
  PAGE_STACK_SAFE_INLINE,
  paginationControlParsers,
  paginationControlUrlKeys,
  type PaginationControls,
  type SetPaginationControls,
} from './pagination/controls';
import {
  createInitialValue,
  syncPaginationStressPages,
  syncPaginationTableRows,
} from './pagination/document-fixtures';
import {
  createPaginationComponents,
  handlePaginationKeyDown,
  paginationElement,
  paginationLeaf,
} from './pagination/elements';
import { PaginationControlsToolbar } from './pagination/toolbar';
import { replaceQueryOptions } from './query-controls';

type ElementSize = { height: number; width: number };

const useLayoutSize = <T extends HTMLElement>(): [
  RefObject<T | null>,
  ElementSize,
] => {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState<ElementSize>({ height: 0, width: 0 });

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = () => {
      const nextHeight = element.offsetHeight;
      const nextWidth = element.offsetWidth;
      setSize((prev) =>
        prev.height === nextHeight && prev.width === nextWidth
          ? prev
          : { height: nextHeight, width: nextWidth }
      );
    };
    const observer = new ResizeObserver(update);

    update();
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, size];
};

const usePaginationLayoutProbe = (layout: PageLayoutSnapshot | null) => {
  useEffect(() => {
    const target = globalThis as Record<string, unknown>;
    target.__PLITE_PAGINATION_LAYOUT__ = layout;
    return () => {
      if (target.__PLITE_PAGINATION_LAYOUT__ === layout) {
        delete target.__PLITE_PAGINATION_LAYOUT__;
      }
    };
  }, [layout]);
};

const PaginationSurfaceView = ({
  controls,
  pageSettings,
  setControls,
}: {
  controls: PaginationControls;
  pageSettings: EditorStateField<PageSettings>;
  setControls: SetPaginationControls;
}) => {
  const editor = useEditor();
  const setSettings = useSetStateField(pageSettings);
  const [viewportRef, viewportSize] = useLayoutSize<HTMLDivElement>();
  const [editableRef, editableSize] = useLayoutSize<HTMLDivElement>();
  const layout = usePageLayout(editableRef);
  const blockCount = useEditorSelector(
    (current) => childrenGet(current).length
  );
  const tableRowsEffectMounted = useRef(false);
  const stressPagesEffectMounted = useRef(false);

  useEffect(() => {
    setSettings((previous) =>
      previous.margins === controls.margins &&
      previous.preset === controls.preset
        ? previous
        : { margins: controls.margins, preset: controls.preset }
    );
  }, [controls.margins, controls.preset, setSettings]);

  useEffect(() => {
    if (!tableRowsEffectMounted.current) {
      tableRowsEffectMounted.current = true;
      return;
    }
    syncPaginationTableRows(editor, controls.tableRows);
  }, [controls.tableRows, editor]);

  useEffect(() => {
    if (!stressPagesEffectMounted.current) {
      stressPagesEffectMounted.current = true;
      return;
    }
    syncPaginationStressPages(editor, controls.stressPages);
  }, [controls.stressPages, editor]);

  const components = useMemo(
    () =>
      createPaginationComponents(controls.mediaHeight, controls.tableRowHeight),
    [controls.mediaHeight, controls.tableRowHeight]
  );
  const domSpec = useMemo<DOMSpec>(
    () => ({
      element: (element, path) =>
        Object.hasOwn(components, element.type)
          ? null
          : paginationElement(element, path),
      leaf: paginationLeaf,
    }),
    [components]
  );
  const stages = useMemo(
    () => [nodeViews({ components }), tableViewFeature],
    [components]
  );
  const renderPage = useCallback(
    ({ page: currentPage }: { page: PageLayoutSnapshot['pages'][number] }) => (
      <div
        className={cn(
          'editor-pagination-page h-full w-full',
          controls.debugFrames && 'editor-pagination-page-debug'
        )}
      >
        {controls.debugFrames && (
          <>
            <div
              className="editor-pagination-content-frame"
              data-testid="pagination-content-frame"
              style={{
                height: currentPage.contentRect.height,
                left: currentPage.contentRect.left,
                top: currentPage.contentRect.top,
                width: currentPage.contentRect.width,
              }}
            />
            <div className="editor-pagination-page-label">
              page {currentPage.index + 1} | {currentPage.width}x
              {currentPage.height}px
            </div>
          </>
        )}
      </div>
    ),
    [controls.debugFrames]
  );

  usePaginationLayoutProbe(layout);
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) =>
      handlePaginationKeyDown(editor, event),
    [editor]
  );
  const canvasWidth = editableSize.width || layout?.pages[0]?.width || 0;
  const canvasHeight =
    editableSize.height ||
    (layout?.pages.reduce((height, page) => height + page.height, 0) ?? 0);
  const availableWidth = Math.max(
    0,
    viewportSize.width - PAGE_STACK_SAFE_INLINE * 2
  );
  const pageScale =
    controls.paged && canvasWidth > 0 && availableWidth > 0
      ? Math.min(1, availableWidth / canvasWidth)
      : 1;

  return (
    <div className="editor-pagination-shell">
      <PaginationControlsToolbar
        controls={controls}
        setControls={setControls}
      />
      <div className="editor-pagination-title-row">
        <div className="editor-pagination-title">Untitled document</div>
        <div className="editor-pagination-meta">
          mode {controls.paged ? 'paged' : 'pageless'} | pages{' '}
          {layout?.pages.length ?? 0} | rows {controls.tableRows} x{' '}
          {controls.tableRowHeight}px | stress pages {controls.stressPages} |
          blocks {blockCount}
        </div>
      </div>
      <div
        className="editor-pagination-viewport"
        data-pagination-layout-version={layout?.pageCount ?? 0}
        data-testid="pagination-viewport"
        ref={viewportRef}
      >
        <div className="editor-pagination-viewport-inner">
          <div
            style={
              controls.paged
                ? {
                    height: canvasHeight * pageScale,
                    width: canvasWidth * pageScale,
                  }
                : { maxWidth: 794, width: '100%' }
            }
          >
            <div
              className="editor-pagination-scaled-surface"
              style={
                controls.paged
                  ? { transform: `scale(${pageScale})`, width: canvasWidth }
                  : undefined
              }
            >
              <PaginationSurface
                editableRef={editableRef}
                enabled={controls.paged}
                page={pageSettings}
                pageGap={PAGE_GAP}
                renderPage={renderPage}
              >
                <PlateView
                  className={cn(
                    'editor-pagination-editor',
                    controls.debugFrames && 'editor-pagination-debug'
                  )}
                  domSpec={domSpec}
                  onKeyDown={onKeyDown}
                  ref={editableRef}
                  features={stages}
                  spellCheck
                />
              </PaginationSurface>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const PaginationEditor = ({
  controls,
  setControls,
}: {
  controls: PaginationControls;
  setControls: SetPaginationControls;
}) => {
  const [{ pageSettings, pageSettingsPlugin }] = useState(() =>
    createPageSettingsField({
      margins: controls.margins,
      preset: controls.preset,
    })
  );
  const editor = useCreateEditor({
    initialValue: {
      children: createInitialValue({
        longBlockPages: controls.longBlockPages,
        stressPages: controls.stressPages,
        tableRows: controls.tableRows,
      }),
    },
    plugins: [history(), pageSettingsPlugin],
  });

  return (
    <EditorRoot editor={editor}>
      <PaginationSurfaceView
        controls={controls}
        pageSettings={pageSettings}
        setControls={setControls}
      />
    </EditorRoot>
  );
};

const PaginationExample = () => {
  const [queryControls, setQueryControls] = useQueryStates(
    paginationControlParsers,
    {
      ...replaceQueryOptions,
      urlKeys: paginationControlUrlKeys,
    }
  );
  const [controls, setLocalControls] = useState(queryControls);
  const controlsRef = useRef(controls);
  const setControls = useCallback<SetPaginationControls>(
    (update) => {
      const patch =
        typeof update === 'function' ? update(controlsRef.current) : update;
      const next = { ...controlsRef.current, ...patch };

      controlsRef.current = next;
      setLocalControls(next);
      void setQueryControls(next);
    },
    [setQueryControls]
  );

  return <PaginationEditor controls={controls} setControls={setControls} />;
};

export default PaginationExample;
