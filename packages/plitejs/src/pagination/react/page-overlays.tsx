import React from 'react';

import type {
  LayoutIntrospector,
  PageLayoutPage,
  PageSettings,
} from '../index';
import type {
  PaginationRenderFootnotesProps,
  PaginationRenderPageProps,
} from './contracts';

export type PaginationOverlaysProps = Readonly<{
  breaksRef: React.RefObject<HTMLDivElement | null>;
  effectivePageGap: number;
  introspector: LayoutIntrospector | null;
  pageCount: number;
  printPageTops: readonly number[];
  renderFooter?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderFootnotes?: (props: PaginationRenderFootnotesProps) => React.ReactNode;
  renderHeader?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderPage?: (props: PaginationRenderPageProps) => React.ReactNode;
  settings: PageSettings;
  surfaceWidth: number;
  totalHeight: number;
  visiblePages: readonly PageLayoutPage[];
}>;

export function PaginationOverlays({
  breaksRef,
  effectivePageGap,
  introspector,
  pageCount,
  printPageTops,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  settings,
  surfaceWidth,
  totalHeight,
  visiblePages,
}: PaginationOverlaysProps) {
  return (
    <>
      {/* Child 0: paper sheets behind editable (z-index: 0, DOM order before children) */}
      <div
        aria-hidden="true"
        data-editor-page-surfaces="true"
        style={{
          height: totalHeight,
          left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
          pointerEvents: 'none',
          position: 'absolute',
          top: 0,
          width: surfaceWidth,
          zIndex: 0,
        }}
      >
        {visiblePages.map((pageItem) => {
          const pageLeft = (surfaceWidth - pageItem.width) / 2;
          const section = settings.sections?.[pageItem.sectionIndex];
          const renderProps: PaginationRenderPageProps = {
            ...(introspector ? { introspector } : {}),
            page: pageItem,
            pageCount,
            ...(section !== undefined ? { section } : {}),
            sectionIndex: pageItem.sectionIndex,
            sectionPageIndex: pageItem.sectionPageIndex,
            settings,
          };

          const pageMarginTop = Math.round(pageItem.contentRect.top);
          const pageMarginBottom = Math.round(
            Math.max(
              0,
              pageItem.height -
                pageItem.contentRect.top -
                pageItem.contentRect.height
            )
          );

          return (
            <div
              data-editor-page-index={pageItem.index}
              data-editor-page-margin-bottom={pageMarginBottom}
              data-editor-page-margin-top={pageMarginTop}
              data-editor-page-surface="true"
              key={pageItem.index}
              style={{
                height: pageItem.height,
                left: pageLeft,
                position: 'absolute',
                top: pageItem.top,
                width: pageItem.width,
              }}
            >
              {renderPage ? (
                renderPage(renderProps)
              ) : (
                <div
                  style={{
                    backgroundColor:
                      'var(--editor-page-surface, var(--background, #ffffff))',
                    boxShadow:
                      'var(--editor-page-shadow, 0 1px 3px rgba(0, 0, 0, 0.08))',
                    height: '100%',
                    width: '100%',
                  }}
                />
              )}
              {pageItem.columnSeparators?.map((sep, sepIdx) => (
                <div
                  aria-hidden="true"
                  data-editor-page-column-separator="true"
                  key={`${sep.bandIndex}-${sepIdx}`}
                  style={{
                    backgroundColor:
                      'var(--editor-page-column-separator, rgba(0, 0, 0, 0.14))',
                    height: sep.height,
                    left: sep.x,
                    pointerEvents: 'none',
                    position: 'absolute',
                    top: sep.top,
                    width: 1,
                  }}
                />
              ))}
            </div>
          );
        })}
      </div>

      {/* Child 1: inter-page gutter bands + optional headers, footnotes & footers */}
      <div
        data-editor-page-breaks="true"
        ref={breaksRef}
        style={{
          height: totalHeight,
          left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
          pointerEvents: 'none',
          position: 'absolute',
          top: 0,
          width: surfaceWidth,
          zIndex: 1,
        }}
      >
        {visiblePages.map((pageItem) => {
          const pageLeft = (surfaceWidth - pageItem.width) / 2;
          const headerHeight = pageItem.contentRect.top;
          const footerHeight = Math.max(
            0,
            pageItem.height -
              pageItem.contentRect.top -
              pageItem.contentRect.height
          );
          const section = settings.sections?.[pageItem.sectionIndex];
          const renderProps: PaginationRenderPageProps = {
            ...(introspector ? { introspector } : {}),
            page: pageItem,
            pageCount,
            ...(section !== undefined ? { section } : {}),
            sectionIndex: pageItem.sectionIndex,
            sectionPageIndex: pageItem.sectionPageIndex,
            settings,
          };

          return (
            <React.Fragment key={pageItem.index}>
              {renderHeader ? (
                <div
                  data-editor-page-header={pageItem.index}
                  style={{
                    height: headerHeight,
                    left: pageLeft,
                    overflow: 'hidden',
                    pointerEvents: 'auto',
                    position: 'absolute',
                    top: pageItem.top,
                    width: pageItem.width,
                  }}
                >
                  {renderHeader(renderProps)}
                </div>
              ) : null}
              {renderFootnotes &&
              introspector &&
              pageItem.footnoteRect &&
              pageItem.footnotes &&
              pageItem.footnotes.length > 0 ? (
                <div
                  data-editor-page-footnotes={pageItem.index}
                  style={
                    {
                      '--editor-fn-print-height': `${pageItem.footnoteRect.height}px`,
                      '--editor-fn-print-top': `${(printPageTops[pageItem.index] ?? 0) + (pageItem.footnoteRect.top - pageItem.contentRect.top)}px`,
                      height: pageItem.footnoteRect.height,
                      left: pageLeft + pageItem.footnoteRect.left,
                      overflow:
                        pageItem.footnotes.reduce(
                          (sum, fn) => sum + fn.height,
                          0
                        ) >
                        pageItem.footnoteRect.height + 1
                          ? 'auto'
                          : 'hidden',
                      pointerEvents: 'auto',
                      position: 'absolute',
                      top: pageItem.top + pageItem.footnoteRect.top,
                      width: pageItem.footnoteRect.width,
                    } as React.CSSProperties
                  }
                >
                  {renderFootnotes({
                    footnotes: pageItem.footnotes,
                    introspector,
                    page: pageItem,
                    pageCount,
                    rect: pageItem.footnoteRect,
                    ...(section !== undefined ? { section } : {}),
                    sectionIndex: pageItem.sectionIndex,
                    sectionPageIndex: pageItem.sectionPageIndex,
                    settings,
                  })}
                </div>
              ) : null}
              {renderFooter ? (
                <div
                  data-editor-page-footer={pageItem.index}
                  style={{
                    height: footerHeight,
                    left: pageLeft,
                    overflow: 'hidden',
                    pointerEvents: 'auto',
                    position: 'absolute',
                    top: pageItem.top + pageItem.height - footerHeight,
                    width: pageItem.width,
                  }}
                >
                  {renderFooter(renderProps)}
                </div>
              ) : null}
              {pageItem.index < pageCount - 1 ? (
                <div
                  aria-hidden="true"
                  data-editor-page-gutter={pageItem.index}
                  style={{
                    backgroundColor: 'var(--editor-page-gutter, transparent)',
                    height: effectivePageGap,
                    left: pageLeft,
                    pointerEvents: 'none',
                    position: 'absolute',
                    top: pageItem.top + pageItem.height,
                    width: pageItem.width,
                  }}
                />
              ) : null}
            </React.Fragment>
          );
        })}
      </div>
    </>
  );
}
