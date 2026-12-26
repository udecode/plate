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

const buildRenderProps = (
  page: PageLayoutPage,
  pageCount: number,
  settings: PageSettings,
  introspector: InternalLayoutIntrospector | null
): PaginationRenderPageProps => {
  const section = settings.sections?.[page.sectionIndex];
  return {
    ...(introspector ? { introspector } : {}),
    page,
    pageCount,
    pageIndex: page.index,
    ...(section !== undefined ? { section } : {}),
    sectionIndex: page.sectionIndex,
    sectionPageIndex: page.sectionPageIndex,
    settings,
  };
};

const overlayBaseStyle = (
  surfaceWidth: number,
  totalHeight: number,
  zIndex: number
): CSSProperties => ({
  height: totalHeight,
  left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
  pointerEvents: 'none',
  position: 'absolute',
  top: 0,
  width: surfaceWidth,
  zIndex,
});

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
      style: overlayBaseStyle(surfaceWidth, totalHeight, 0),
    },
    visiblePages.map((pageItem) => {
      const rp = buildRenderProps(pageItem, pageCount, settings, introspector);
      const mb = Math.round(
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
          'data-editor-page-margin-bottom': mb,
          'data-editor-page-margin-top': Math.round(pageItem.contentRect.top),
          'data-editor-page-surface': 'true',
          key: pageItem.index,
          style: {
            height: pageItem.height,
            left: (surfaceWidth - pageItem.width) / 2,
            position: 'absolute',
            top: pageItem.top,
            width: pageItem.width,
          },
        },
        renderPage
          ? renderPage(rp)
          : React.createElement('div', {
              style: {
                backgroundColor:
                  'var(--editor-page-surface, var(--background, #ffffff))',
                boxShadow:
                  'var(--editor-page-shadow, 0 1px 3px rgba(0, 0, 0, 0.08))',
                height: '100%',
                width: '100%',
              },
            }),
        ...(pageItem.columnSeparators ?? []).map((sep, si) =>
          React.createElement('div', {
            'aria-hidden': 'true',
            'data-editor-column-separator': 'true',
            key: `col-sep-${si}`,
            style: {
              backgroundColor: 'var(--border, rgba(148, 163, 184, 0.45))',
              height: sep.height,
              left: sep.x,
              pointerEvents: 'none',
              position: 'absolute',
              top: sep.top,
              width: 1,
            },
          })
        )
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
      style: overlayBaseStyle(surfaceWidth, totalHeight, 3),
    },
    visiblePages.map((p) => {
      const left = (surfaceWidth - p.width) / 2;
      const headerH = p.contentRect.top;
      const footerH = Math.max(
        0,
        p.height - p.contentRect.top - p.contentRect.height
      );
      const rp = buildRenderProps(p, pageCount, settings, introspector);
      const section = settings.sections?.[p.sectionIndex];
      const headerMarginPx = section?.headerMarginPx ?? settings.headerMarginPx;
      const footerMarginPx = section?.footerMarginPx ?? settings.footerMarginPx;

      return React.createElement(
        React.Fragment,
        { key: p.index },
        renderHeader
          ? React.createElement(
              'div',
              {
                'data-editor-page-header': p.index,
                style: {
                  ...(headerMarginPx !== undefined
                    ? { '--editor-header-margin': `${headerMarginPx}px` }
                    : {}),
                  height: headerH,
                  left,
                  overflow: 'hidden',
                  paddingTop:
                    headerMarginPx !== undefined
                      ? Math.min(headerMarginPx, Math.max(0, headerH - 16))
                      : undefined,
                  pointerEvents: 'auto',
                  position: 'absolute',
                  top: p.top,
                  width: p.width,
                },
              },
              renderHeader(rp)
            )
          : null,
        renderFootnotes &&
          introspector &&
          p.footnoteRect &&
          p.footnotes &&
          p.footnotes.length > 0
          ? React.createElement(
              'div',
              {
                'data-editor-page-footnotes': p.index,
                style: {
                  '--editor-fn-print-height': `${p.footnoteRect.height}px`,
                  '--editor-fn-print-top': `${(printPageTops[p.index] ?? 0) + (p.footnoteRect.top - p.contentRect.top)}px`,
                  height: p.footnoteRect.height,
                  left: left + p.footnoteRect.left,
                  overflow:
                    p.footnotes.reduce((s, fn) => s + fn.height, 0) >
                    p.footnoteRect.height + 1
                      ? 'auto'
                      : 'hidden',
                  pointerEvents: 'auto',
                  position: 'absolute',
                  top: p.top + p.footnoteRect.top,
                  width: p.footnoteRect.width,
                } as CSSProperties,
              },
              renderFootnotes({
                footnotes: p.footnotes,
                introspector,
                page: p,
                pageCount,
                rect: p.footnoteRect,
                ...(section !== undefined ? { section } : {}),
                sectionIndex: p.sectionIndex,
                sectionPageIndex: p.sectionPageIndex,
                settings,
              })
            )
          : null,
        renderFooter
          ? React.createElement(
              'div',
              {
                'data-editor-page-footer': p.index,
                style: {
                  ...(footerMarginPx !== undefined
                    ? { '--editor-footer-margin': `${footerMarginPx}px` }
                    : {}),
                  height: footerH,
                  left,
                  overflow: 'hidden',
                  paddingBottom:
                    footerMarginPx !== undefined
                      ? Math.min(footerMarginPx, Math.max(0, footerH - 16))
                      : undefined,
                  pointerEvents: 'auto',
                  position: 'absolute',
                  top: p.top + p.height - footerH,
                  width: p.width,
                },
              },
              renderFooter(rp)
            )
          : null,
        p.index < pageCount - 1
          ? React.createElement('div', {
              'aria-hidden': 'true',
              'data-editor-page-gutter': p.index,
              style: {
                backgroundColor: 'var(--editor-page-gutter, transparent)',
                height: effectivePageGap,
                left,
                pointerEvents: 'none',
                position: 'absolute',
                top: p.top + p.height,
                width: p.width,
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
