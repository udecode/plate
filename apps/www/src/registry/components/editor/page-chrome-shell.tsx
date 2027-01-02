'use no memo';

import { cn } from 'cn';
import { valueOf } from 'platejs';
import {
  type PageChromeConfig,
  type PageChromeDocumentLike,
  type PageChromeNodeLike,
  type PageWatermarkConfig,
  INLINE_CAPTION_LABELS,
  PAGELESS_WIDTH_PX,
  UNRESOLVED_CROSS_REF_LABEL,
  compilePageChromeBrowserPrintCss,
  formatCrossRefLabel,
  isInlineCaptionKind,
  isSafeCoverImageUrl,
  readDocumentPageSettings,
  renderWatermarkSvg,
  resolvePageHeaderFooterRoots,
} from 'platejs/page-chrome';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import type * as React from 'react';

import {
  BaseBookmarkPlugin,
  BaseCrossRefPlugin,
  BaseInlineCaptionPlugin,
  BasePageFlowPlugin,
  BaseSectionBreakPlugin,
  BaseTableOfCaptionsPlugin,
  PAGE_CHROME_PRINT_CSS,
  PageBreakPlugin,
  getCaptionBookmark,
  getCaptionNumber,
  readPageChromeIndex,
  readSectionBreakProps,
} from './page-chrome-plugin';

const BREAK_LABELS = {
  continuous: 'Continuous',
  evenPage: 'Even page',
  nextPage: 'Next page',
  oddPage: 'Odd page',
} as const;

/** Watermark SVG as an image source, so no markup is injected into the page. */
export function watermarkImageSrc(config: PageWatermarkConfig): string | null {
  const svg = renderWatermarkSvg(config);
  return svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    : null;
}

const PRESET_SHORT_LABELS: Readonly<Record<string, string>> = {
  a3: 'A3',
  a4: 'A4',
  a5: 'A5',
  b4: 'B4',
  b5: 'B5',
  executive: 'Executive',
  folio: 'Folio',
  legal: 'Legal',
  letter: 'Letter',
  statement: 'Statement',
  tabloid: 'Tabloid',
};

export function describeSectionBreak(node: unknown): string {
  const props = readSectionBreakProps(node);
  return [
    BREAK_LABELS[props.breakType ?? 'nextPage'],
    props.orientation === 'landscape' ? 'Landscape' : null,
    props.preset ? (PRESET_SHORT_LABELS[props.preset] ?? props.preset) : null,
    props.columns && props.columns.count > 1
      ? `${props.columns.count} columns`
      : null,
    props.linkHeaderToPrevious === false ? 'Unlinked header' : null,
    props.lineNumbers?.enabled ? 'Line numbers' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

// Story nodes render once per page and never hold state, so their tree path
// is a stable key.
function renderStoryInlines(
  nodes: readonly PageChromeNodeLike[] | undefined,
  base: string,
  page: number | null | undefined,
  pageCount: number | undefined
): React.ReactNode[] {
  return (nodes ?? []).map((node, offset) => {
    const path = `${base}.${offset}`;
    if (typeof node.text === 'string') {
      return (
        <span
          className={cn(
            node.bold === true && 'font-semibold',
            node.italic === true && 'italic',
            node.underline === true && 'underline'
          )}
          key={path}
        >
          {node.text}
        </span>
      );
    }
    if (node.type === 'field' && typeof node.wordInstruction === 'string') {
      const instruction = node.wordInstruction
        .trim()
        .split(/\s+/)[0]
        ?.toUpperCase();
      const cached = typeof node.value === 'string' ? node.value : '';
      if (instruction === 'PAGE' && page === null) {
        return null;
      }
      const value =
        instruction === 'PAGE' && page !== undefined
          ? String(page)
          : instruction === 'NUMPAGES' && pageCount !== undefined
            ? String(pageCount)
            : cached;
      return (
        <span className="tabular-nums" key={path}>
          {value}
        </span>
      );
    }
    return (
      <span key={path}>
        {renderStoryInlines(node.children, path, page, pageCount)}
      </span>
    );
  });
}

/**
 * Read-only header or footer story with Word `PAGE`/`NUMPAGES` fields resolved
 * for one page.
 */
export function StoryPreview({
  className,
  nodes,
  page,
  pageCount,
}: {
  className?: string;
  nodes: readonly PageChromeNodeLike[];
  page?: number | null;
  pageCount?: number;
}) {
  return (
    <div className={className} data-slot="page-chrome-story-preview">
      {nodes.map((block, offset) => {
        const path = String(offset);
        const align = block.textAlign ?? block.align;
        return (
          <p
            className={cn(
              'm-0 min-h-[1lh]',
              align === 'center' && 'text-center',
              (align === 'right' || align === 'end') && 'text-end'
            )}
            key={path}
          >
            {renderStoryInlines(block.children, path, page, pageCount)}
          </p>
        );
      })}
    </div>
  );
}

export function PageBreakStatic(props: EditorElementProps) {
  return (
    <EditorElement
      {...props}
      className="my-4 print:my-0"
      data-editor-page-break="true"
      data-editor-page-break-after="true"
      style={{ breakAfter: 'page' }}
    >
      <div
        className="flex items-center gap-3 text-[11px] font-medium tracking-wide text-muted-foreground uppercase print:hidden"
        contentEditable={false}
        data-slot="page-break"
      >
        <span className="h-px flex-1 border-t border-dashed" />
        Page break
        <span className="h-px flex-1 border-t border-dashed" />
      </div>
      {props.children}
    </EditorElement>
  );
}

export function SectionBreakStatic(props: EditorElementProps) {
  const breakType = props.element.breakType ?? 'nextPage';

  return (
    <EditorElement
      {...props}
      className="my-6 print:my-0"
      style={{ breakAfter: breakType === 'continuous' ? undefined : 'page' }}
    >
      <div
        className="flex items-center gap-3 text-[11px] font-medium tracking-wide text-muted-foreground uppercase print:hidden"
        data-slot="section-break"
      >
        <span className="h-px flex-1 border-t border-dashed" />
        Section break · {describeSectionBreak(props.element)}
        <span className="h-px flex-1 border-t border-dashed" />
      </div>
      {props.children}
    </EditorElement>
  );
}

export function InlineCaptionStatic(props: EditorElementProps) {
  const { editor, element, path } = props;
  const kind: 'equation' | 'figure' | 'listing' | 'table' = isInlineCaptionKind(
    element.captionKind
  )
    ? element.captionKind
    : 'figure';
  const number = getCaptionNumber(valueOf(editor).children, path);
  const bookmark = getCaptionBookmark(element, kind, number);

  return (
    <EditorElement
      {...props}
      as="p"
      data-bookmark={bookmark}
      data-slot="inline-caption"
      id={bookmark}
      className="my-2 text-center text-sm text-muted-foreground"
    >
      <span className="font-semibold text-foreground">
        {INLINE_CAPTION_LABELS[kind]} {number}:{' '}
      </span>
      {props.children}
    </EditorElement>
  );
}

export function CrossRefStatic(props: EditorElementProps) {
  const { editor, element } = props;
  const targetId = typeof element.targetId === 'string' ? element.targetId : '';
  const target = readPageChromeIndex(valueOf(editor).children).bookmarksById[
    targetId
  ];
  const format =
    element.format === 'full' ||
    element.format === 'label-and-number' ||
    element.format === 'page-number' ||
    element.format === 'text'
      ? element.format
      : 'label-and-number';
  const fallbackLabel =
    typeof element.label === 'string'
      ? element.label
      : UNRESOLVED_CROSS_REF_LABEL;
  const label = target ? formatCrossRefLabel(target, format) : fallbackLabel;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn(
        'rounded px-1 font-medium',
        target
          ? 'bg-primary/15 text-foreground'
          : 'border border-dashed border-amber-500/70 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      )}
      data-slot="cross-ref"
    >
      {props.children}
      {target ? (
        <a
          className="no-underline hover:underline"
          href={`#${target.bookmark}`}
        >
          {label}
        </a>
      ) : (
        <span>{label}</span>
      )}
    </EditorElement>
  );
}

export function TableOfCaptionsStatic(props: EditorElementProps) {
  const { editor, element } = props;
  const kind: 'all' | 'equation' | 'figure' | 'listing' | 'table' =
    isInlineCaptionKind(element.captionKind) ? element.captionKind : 'all';
  const entries = readPageChromeIndex(valueOf(editor).children).captions.filter(
    (caption) => kind === 'all' || caption.captionKind === kind
  );
  const title =
    typeof element.title === 'string'
      ? element.title
      : kind === 'all'
        ? 'List of Figures & Tables'
        : `List of ${INLINE_CAPTION_LABELS[kind]}s`;

  return (
    <EditorElement {...props} data-slot="table-of-captions" className="my-4">
      <nav aria-label={title} className="rounded-lg border bg-muted/30 p-4">
        <p className="m-0 mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </p>
        {entries.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">No captions yet.</p>
        ) : (
          <ol className="m-0 list-none space-y-1 p-0 text-sm">
            {entries.map((entry) => (
              <li key={entry.bookmark}>
                <a
                  className="flex gap-2 no-underline hover:underline"
                  href={`#${entry.bookmark}`}
                >
                  <span className="shrink-0 font-medium">
                    {entry.displayLabel}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {entry.captionText}
                  </span>
                </a>
              </li>
            ))}
          </ol>
        )}
      </nav>
      {props.children}
    </EditorElement>
  );
}

/**
 * Static document frame: cover banner, watermark, default header and footer,
 * and the print rules for page flow and repeating table headers.
 */
export function PageChromeStatic({
  children,
  chrome,
  className,
  document,
}: {
  children: React.ReactNode;
  chrome?: PageChromeConfig;
  className?: string;
  document?: PageChromeDocumentLike;
}) {
  const settings = readDocumentPageSettings(document);
  const roots = settings
    ? resolvePageHeaderFooterRoots({
        pageIndex: 0,
        pageSettings: settings,
        section: settings.sections?.[0],
        sectionPageIndex: 1,
      })
    : null;
  const header = roots?.headerRoot
    ? document?.roots?.[roots.headerRoot]
    : undefined;
  const footer = roots?.footerRoot
    ? document?.roots?.[roots.footerRoot]
    : undefined;
  const cover = chrome?.cover;
  const watermark = chrome?.watermark
    ? watermarkImageSrc(chrome.watermark)
    : null;
  const width = PAGELESS_WIDTH_PX[chrome?.pagelessWidth ?? 'medium'];
  const printCss = settings
    ? compilePageChromeBrowserPrintCss({
        pageSettings: settings,
        roots: document?.roots,
      })
    : '';

  return (
    <div
      className={cn('relative mx-auto', className)}
      data-slot="page-chrome-static"
      style={{ maxWidth: width ?? undefined }}
    >
      <style>{PAGE_CHROME_PRINT_CSS}</style>
      {printCss && (
        <style data-slot="page-chrome-print-style">{printCss}</style>
      )}
      {cover && isSafeCoverImageUrl(cover.url) && (
        // oxlint-disable-next-line nextjs/no-img-element -- Static HTML export renders the vetted cover URL without the Next image loader.
        <img
          alt={cover.alt ?? ''}
          className="mb-8 h-48 w-full rounded-lg object-cover print:hidden"
          src={cover.url}
          style={{ objectPosition: `50% ${(cover.focalY ?? 0.5) * 100}%` }}
        />
      )}
      {header && (
        <StoryPreview
          className="mb-6 border-b pb-3 text-xs text-muted-foreground"
          nodes={header}
        />
      )}
      {watermark && (
        // oxlint-disable-next-line nextjs/no-img-element -- Engine-escaped watermark SVG travels only as a data: URL, never inline markup.
        <img
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full select-none print:fixed"
          src={watermark}
        />
      )}
      {children}
      {footer && (
        <StoryPreview
          className="mt-6 border-t pt-3 text-xs text-muted-foreground"
          nodes={footer}
        />
      )}
    </div>
  );
}

export const BasePageChromeStaticKit = [
  BaseSectionBreakPlugin.configure({ component: SectionBreakStatic }),
  PageBreakPlugin.configure({ component: PageBreakStatic }),
  BasePageFlowPlugin,
  BaseBookmarkPlugin,
  BaseInlineCaptionPlugin.configure({ component: InlineCaptionStatic }),
  BaseCrossRefPlugin.configure({ component: CrossRefStatic }),
  BaseTableOfCaptionsPlugin.configure({ component: TableOfCaptionsStatic }),
];
