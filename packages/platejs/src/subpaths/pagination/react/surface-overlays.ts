import React, {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';

import type { PageLayoutPage, PageSettings } from '../../../pagination';
import type {
  InternalLayoutIntrospector,
  PaginationRenderFootnotesProps,
  PaginationRenderPageProps,
} from './types';

export function PageSurfacesOverlay({
  enabled,
  introspector,
  pageCount,
  renderPage,
  settings,
  surfaceWidth,
  totalHeight,
  visiblePages,
}: Readonly<{
  enabled: boolean;
  introspector: InternalLayoutIntrospector | null;
  pageCount: number;
  renderPage?: (props: PaginationRenderPageProps) => ReactNode;
  settings: PageSettings;
  surfaceWidth: number;
  totalHeight: number;
  visiblePages: readonly PageLayoutPage[];
}>): ReactElement | null {
  if (!enabled) return null;

  return React.createElement(
    'div',
    {
      'aria-hidden': 'true',
      'data-editor-page-surfaces': 'true',
      style: {
        height: totalHeight,
        left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
        pointerEvents: 'none',
        position: 'absolute',
        top: 0,
        width: surfaceWidth,
        zIndex: 0,
      },
    },
    visiblePages.map((pageItem) => {
      const pageLeft = (surfaceWidth - pageItem.width) / 2;
      const section = settings.sections?.[pageItem.sectionIndex];
      const renderProps: PaginationRenderPageProps = {
        ...(introspector ? { introspector } : {}),
        page: pageItem,
        pageCount,
        pageIndex: pageItem.index,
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

      return React.createElement(
        'div',
        {
          'data-editor-page-index': pageItem.index,
          'data-editor-page-margin-bottom': pageMarginBottom,
          'data-editor-page-margin-top': pageMarginTop,
          'data-editor-page-surface': 'true',
          key: pageItem.index,
          style: {
            height: pageItem.height,
            left: pageLeft,
            position: 'absolute',
            top: pageItem.top,
            width: pageItem.width,
          },
        },
        renderPage
          ? renderPage(renderProps)
          : React.createElement('div', {
              style: {
                backgroundColor:
                  'var(--editor-page-surface, var(--background, #ffffff))',
                boxShadow:
                  'var(--editor-page-shadow, 0 1px 3px rgba(0, 0, 0, 0.08))',
                height: '100%',
                width: '100%',
              },
            })
      );
    })
  );
}

export function PageBreaksOverlay({
  breaksRef,
  effectivePageGap,
  enabled,
  introspector,
  pageCount,
  printPageTops,
  renderFooter,
  renderFootnotes,
  renderHeader,
  settings,
  surfaceWidth,
  totalHeight,
  visiblePages,
}: Readonly<{
  breaksRef: RefObject<HTMLDivElement | null>;
  effectivePageGap: number;
  enabled: boolean;
  introspector: InternalLayoutIntrospector | null;
  pageCount: number;
  printPageTops: readonly number[];
  renderFooter?: (props: PaginationRenderPageProps) => ReactNode;
  renderFootnotes?: (props: PaginationRenderFootnotesProps) => ReactNode;
  renderHeader?: (props: PaginationRenderPageProps) => ReactNode;
  settings: PageSettings;
  surfaceWidth: number;
  totalHeight: number;
  visiblePages: readonly PageLayoutPage[];
}>): ReactElement | null {
  if (!enabled) return null;

  return React.createElement(
    'div',
    {
      'data-editor-page-breaks': 'true',
      ref: breaksRef,
      style: {
        height: totalHeight,
        left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
        pointerEvents: 'none',
        position: 'absolute',
        top: 0,
        width: surfaceWidth,
        zIndex: 1,
      },
    },
    visiblePages.map((pageItem) => {
      const pageLeft = (surfaceWidth - pageItem.width) / 2;
      const headerHeight = pageItem.contentRect.top;
      const footerHeight = Math.max(
        0,
        pageItem.height - pageItem.contentRect.top - pageItem.contentRect.height
      );
      const section = settings.sections?.[pageItem.sectionIndex];
      const renderProps: PaginationRenderPageProps = {
        ...(introspector ? { introspector } : {}),
        page: pageItem,
        pageCount,
        pageIndex: pageItem.index,
        ...(section !== undefined ? { section } : {}),
        sectionIndex: pageItem.sectionIndex,
        sectionPageIndex: pageItem.sectionPageIndex,
        settings,
      };

      return React.createElement(
        React.Fragment,
        { key: pageItem.index },
        renderHeader
          ? React.createElement(
              'div',
              {
                'data-editor-page-header': pageItem.index,
                style: {
                  height: headerHeight,
                  left: pageLeft,
                  overflow: 'hidden',
                  pointerEvents: 'auto',
                  position: 'absolute',
                  top: pageItem.top,
                  width: pageItem.width,
                },
              },
              renderHeader(renderProps)
            )
          : null,
        renderFootnotes &&
          introspector &&
          pageItem.footnoteRect &&
          pageItem.footnotes &&
          pageItem.footnotes.length > 0
          ? React.createElement(
              'div',
              {
                'data-editor-page-footnotes': pageItem.index,
                style: {
                  '--editor-fn-print-height': `${pageItem.footnoteRect.height}px`,
                  '--editor-fn-print-top': `${(printPageTops[pageItem.index] ?? 0) + (pageItem.footnoteRect.top - pageItem.contentRect.top)}px`,
                  height: pageItem.footnoteRect.height,
                  left: pageLeft + pageItem.footnoteRect.left,
                  overflow:
                    pageItem.footnotes.reduce((sum, fn) => sum + fn.height, 0) >
                    pageItem.footnoteRect.height + 1
                      ? 'auto'
                      : 'hidden',
                  pointerEvents: 'auto',
                  position: 'absolute',
                  top: pageItem.top + pageItem.footnoteRect.top,
                  width: pageItem.footnoteRect.width,
                } as CSSProperties,
              },
              renderFootnotes({
                footnotes: pageItem.footnotes,
                introspector,
                page: pageItem,
                pageCount,
                rect: pageItem.footnoteRect,
                ...(section !== undefined ? { section } : {}),
                sectionIndex: pageItem.sectionIndex,
                sectionPageIndex: pageItem.sectionPageIndex,
                settings,
              })
            )
          : null,
        renderFooter
          ? React.createElement(
              'div',
              {
                'data-editor-page-footer': pageItem.index,
                style: {
                  height: footerHeight,
                  left: pageLeft,
                  overflow: 'hidden',
                  pointerEvents: 'auto',
                  position: 'absolute',
                  top: pageItem.top + pageItem.height - footerHeight,
                  width: pageItem.width,
                },
              },
              renderFooter(renderProps)
            )
          : null,
        pageItem.index < pageCount - 1
          ? React.createElement('div', {
              'aria-hidden': 'true',
              'data-editor-page-gutter': pageItem.index,
              style: {
                backgroundColor: 'var(--editor-page-gutter, transparent)',
                height: effectivePageGap,
                left: pageLeft,
                pointerEvents: 'none',
                position: 'absolute',
                top: pageItem.top + pageItem.height,
                width: pageItem.width,
              },
            })
          : null
      );
    })
  );
}

export function FitContainerShell({
  fitContainerRef,
  fitContentRef,
  fitScaledHeight,
  fitToContainer,
  fitUnscaledWidth,
  fitZoom,
  isFitZoomed,
  shellElement,
}: Readonly<{
  fitContainerRef: RefObject<HTMLDivElement | null>;
  fitContentRef: RefObject<HTMLDivElement | null>;
  fitScaledHeight: number;
  fitToContainer: boolean;
  fitUnscaledWidth: number;
  fitZoom: number;
  isFitZoomed: boolean;
  shellElement: ReactElement;
}>): ReactElement {
  if (!fitToContainer) return shellElement;

  return React.createElement(
    'div',
    {
      ref: fitContainerRef,
      style: {
        marginInline: 'auto',
        minWidth: 0,
        position: 'relative',
        width: '100%',
      },
    },
    React.createElement(
      'div',
      {
        'data-page-fit-sizer': '',
        style: isFitZoomed
          ? {
              height: fitScaledHeight > 0 ? `${fitScaledHeight}px` : undefined,
              position: 'relative',
              width: '100%',
            }
          : { position: 'relative' },
      },
      React.createElement(
        'div',
        {
          'data-page-fit-content': '',
          'data-page-zoom': String(fitZoom),
          ref: fitContentRef,
          style: isFitZoomed
            ? {
                left: '50%',
                position: 'absolute',
                top: 0,
                transform: `translateX(-50%) scale(${fitZoom})`,
                transformOrigin: 'top center',
                width: `${fitUnscaledWidth}px`,
              }
            : undefined,
        },
        shellElement
      )
    )
  );
}
