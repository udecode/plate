/** @jsxRuntime automatic */
import {
  type ComponentType,
  createContext,
  type CSSProperties,
  type HTMLAttributes,
  memo,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { type Editor, hasPlugin } from '../../core';
import type { MountedHost } from '../../core/mounted';
import { ScopeContext, ViewContext } from '../../react/context';
import type { SlotProps } from '../../react/plate-view';
import type {
  PageLayoutPage,
  PageLayoutSnapshot,
  PageSectionSettings,
  PageSettings,
} from '../page-settings';
import { paginationGetPage, paginationStore } from '../plugin-state';
import { frames, heads, type Read, show } from './copies';
import {
  DESK,
  Desk,
  type DeskSettings,
  firstPage,
  FOLD,
  FURNITURE,
  PLAIN,
  sheetOf,
} from './desk';
import { DeskContext, fitOf, useDeskLayout, useSizes } from './hooks';
import { onSizes } from './screen';

/** Props passed to `renderPage`, `renderHeader`, and `renderFooter`. */
export type PaginationRenderPageProps = Readonly<{
  page: PageLayoutPage;
  pageCount: number;
  section?: PageSectionSettings | undefined;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;
type RenderPage = (props: PaginationRenderPageProps) => ReactNode;

/** Props for `PaginationContent`. It also takes the props of a view slot, so it can be one. */
export type PaginationContentProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> &
  Partial<SlotProps> &
  Readonly<{
    [dataAttr: `data-${string}`]: unknown;
    children?: ReactNode;
    /** Shows pages. The state of `PaginationPlugin` when omitted. */
    enabled?: boolean;
    /** Makes the pages smaller when they are wider than what holds them. */
    fitToContainer?: boolean;
    /** Chooses the roots that lie on pages. Only the main one when omitted. */
    matchRoot?: (root: string) => boolean;
    /** The page setup. That of the document when omitted. */
    page?: PageSettings;
    renderFooter?: RenderPage;
    renderHeader?: RenderPage;
    renderPage?: RenderPage;
    /** Puts two pages side by side. With `'cover'` the first page lies alone on the right, as in a book. */
    spread?: boolean | 'cover';
  }>;

/** What a `PaginationContent` around a whole view asks of the one that the plugin puts into it. */
const AskedContext =
  /*#__PURE__*/
  createContext<PaginationContentProps | null>(null);

/** On all that is only drawn. */
const DRAWN = { [FURNITURE]: '', 'aria-hidden': true } as const;
const TEXT = '[data-editor][data-editor-paged]';
// Blocks that lie on columns beside each other are drawn part by part, so all that is around their text is not.
const STYLE = `@property --page-space{syntax:"<length>";inherits:false;initial-value:0px}
${TEXT}{position:relative!important;display:flow-root!important;box-sizing:border-box!important;width:auto!important;height:auto!important;max-width:none!important;min-height:100%!important;padding:0 var(--page-after) 0 var(--page-before)!important;margin:0 0 0 calc(-1*var(--page-out))!important;background:none!important;overflow-anchor:none;-webkit-nbsp-mode:normal}
${TEXT}>[data-editor-chunk]{content-visibility:visible!important;contain-intrinsic-size:none!important}
[data-page-writing]>*,[data-page-writing]>[data-editor-chunk]>*{clip-path:none!important}
@media screen{
${TEXT}::selection,${TEXT} :not(input,textarea)::selection{color:currentcolor;background:transparent}
${TEXT} ::highlight(editor-secondary){color:var(--editor-page-selection-foreground,var(--primary-foreground,HighlightText));background:var(--editor-page-selection,var(--editor-primary,var(--primary,Highlight)))}
}
[data-page-lift],[data-page-lift]>*{pointer-events:none}[data-page-lift]>*>*{pointer-events:auto}
[data-page-hold]::before,[data-page-joined]::before{content:"\\A";white-space:pre}
[data-page-inner] :has(>[data-page-run]),[data-page-on=end][data-page-inner]:not(:has([data-page-run])){padding-bottom:var(--page-pad)}
[data-editor-page-break=true]{height:0!important;margin-block:0!important;padding-block:0!important}
[data-page-frame],[data-page-frame] :has([data-page-at]){&,&::before,&::after{border-color:transparent!important;background:none!important;box-shadow:none!important;overflow:visible!important}}
[data-page-at] tr{background:none!important}
[data-page-note=first]::before,[data-note-part]::before{content:"";position:absolute;top:-7px;left:0;width:33%;border-top:1px solid}
[data-note-part]::before{width:200px}
@media print{:has([${PLAIN}]),[${PLAIN}],[${PLAIN}] ${TEXT}{display:block!important;position:static!important;overflow:visible!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;transform:none!important}
[${PLAIN}] [${FURNITURE}]{display:none!important}}`;

const useRead = <T,>(subscribe: Desk['subscribe'], read: () => T) =>
  useSyncExternalStore(subscribe, read, read);
const useDeskVersion = (desk: Desk) =>
  useRead(desk.subscribe, () => desk.version);

interface FrameProps {
  readonly page: PageLayoutPage;
  readonly pageCount: number;
  readonly settings: PageSettings;
}
const renderPropsOf = (frame: FrameProps): PaginationRenderPageProps => {
  const { sectionIndex, sectionPageIndex } = frame.page;
  const section = frame.settings.sections?.[sectionIndex];
  return { ...frame, section, sectionIndex, sectionPageIndex };
};
/** The margin of a page below its text. */
const belowOf = ({ contentRect, height }: PageLayoutPage) =>
  Math.max(0, height - contentRect.top - contentRect.height);
const placeOf = ({ left, top, width, height }: PageLayoutPage) => ({
  position: 'absolute' as const,
  left,
  top,
  width,
  height,
});

/** The paper of a page, below the text. */
function PaperView({
  renderPage,
  ...frame
}: FrameProps & { renderPage?: RenderPage | undefined }) {
  const { page } = frame;
  return (
    <div
      {...DRAWN}
      data-editor-page-margin-bottom={Math.round(belowOf(page))}
      data-editor-page-margin-top={Math.round(page.contentRect.top)}
      data-editor-page-surface="true"
      style={placeOf(page)}
    >
      {renderPage ? (
        renderPage(renderPropsOf(frame))
      ) : (
        <div
          style={{
            backgroundColor:
              'var(--editor-page-surface, var(--background, #fff))',
            boxShadow: 'var(--editor-page-shadow, 0 1px 3px #00000014)',
            height: '100%',
          }}
        />
      )}
      {page.columnSeparators?.map(({ x, top, height }) => (
        <div
          key={x}
          style={{
            backgroundColor: 'var(--border, #94a3b873)',
            position: 'absolute',
            left: x,
            top,
            width: 1,
            height,
          }}
        />
      ))}
    </div>
  );
}
const Paper =
  /*#__PURE__*/
  memo(PaperView);

/**
 * A header or footer. It tells how tall it wants to be, since the margins of all pages hold the tallest one. Its first
 * row is as high as its content, and the second one takes what is left. The content lies on both, so it can still fill
 * the margin, while what lies on the first one alone has the height that it wants.
 */
function Band({
  area,
  desk,
  render,
  ...frame
}: FrameProps & {
  area: 'header' | 'footer';
  desk: Desk;
  render: RenderPage;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { index } = frame.page;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    // A band that is not drawn, as on paper, has no width, and its height says nothing.
    const read = () =>
      el.offsetWidth > 0 && desk.reserve(area, index, el.offsetHeight);
    read();
    return onSizes(el, () => [el], read).stop;
  }, [area, desk, index]);
  const isHeader = area === 'header';
  const height = isHeader ? frame.page.contentRect.top : belowOf(frame.page);
  const props = renderPropsOf(frame);
  const name = `${area}MarginPx` as const;
  const margin = props.section?.[name] ?? props.settings[name];
  return (
    <div
      {...{ [`data-editor-page-${area}`]: index }}
      style={{
        display: 'grid',
        gridTemplate: 'min-content minmax(0,auto)/minmax(0,1fr)',
        height,
        overflow: 'hidden',
        [`--editor-${area}-margin`]:
          margin === undefined ? undefined : `${margin}px`,
        pointerEvents: 'auto',
        position: 'absolute',
        insetInline: 0,
        [isHeader ? 'top' : 'bottom']: 0,
      }}
    >
      <div ref={ref} style={{ gridArea: '1/1' }} />
      <div
        style={{
          boxSizing: 'border-box',
          gridArea: '1/1/3',
          [isHeader ? 'paddingTop' : 'paddingBottom']:
            margin && Math.min(margin, Math.max(0, height - 16)),
        }}
      >
        {render(props)}
      </div>
    </div>
  );
}
/** What lies over a page: its header, its footer, and the gap to the next one. */
function CoverView({
  desk,
  gap,
  renderFooter,
  renderHeader,
  ...frame
}: FrameProps & {
  desk: Desk;
  /** The space between two pages that lie below each other, or 0. */
  gap: number;
  renderFooter?: RenderPage | undefined;
  renderHeader?: RenderPage | undefined;
}) {
  const { page } = frame;
  return (
    <div
      {...{ [FURNITURE]: '' }}
      style={{ ...placeOf(page), pointerEvents: 'none' }}
    >
      {renderHeader ? (
        <Band {...frame} area="header" desk={desk} render={renderHeader} />
      ) : null}
      {renderFooter ? (
        <Band {...frame} area="footer" desk={desk} render={renderFooter} />
      ) : null}
      {gap && page.index < frame.pageCount - 1 ? (
        <div
          aria-hidden
          data-editor-page-gutter={page.index}
          style={{
            backgroundColor: 'var(--editor-page-gutter, transparent)',
            position: 'absolute',
            insetInline: 0,
            top: page.height,
            height: gap,
          }}
        />
      ) : null}
    </div>
  );
}
const Cover =
  /*#__PURE__*/
  memo(CoverView);

/** Copies of what is in the text, as the last boundary left it. */
function Copies({ desk, read }: { desk: Desk; read: Read }) {
  const ref = useRef<HTMLDivElement>(null);
  const version = useDeskVersion(desk);
  useLayoutEffect(() => {
    if (ref.current) show(ref.current, desk, read);
  }, [desk, read, version]);
  return <div ref={ref} aria-hidden inert style={{ pointerEvents: 'none' }} />;
}

/** Draws something for each of the pages in sight. */
function Pages<P extends object>({
  desk,
  layout: { pages, settings },
  of: Page,
  own,
}: {
  desk: Desk;
  layout: Pick<PageLayoutSnapshot, 'pages' | 'settings'>;
  of: ComponentType<FrameProps & P>;
  own: P;
}) {
  useDeskVersion(desk);
  const [from, to] = desk.sight;
  return pages
    .slice(from, to + 1)
    .map((page) => (
      <Page
        key={page.index}
        page={page}
        pageCount={pages.length}
        settings={settings}
        {...own}
      />
    ));
}

/** Shrinks pages that are wider than what holds them. */
function Fit({
  children,
  pageWidth,
}: {
  children: ReactNode;
  pageWidth: number;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { width, height } = useSizes(canvasRef, contentRef);
  const zoom = fitOf(width, pageWidth);
  const isSmaller = zoom < 1;
  return (
    <div
      ref={canvasRef}
      style={{
        height: isSmaller ? Math.ceil(height * zoom) : undefined,
        minWidth: 0,
        position: 'relative',
      }}
    >
      <div
        ref={contentRef}
        data-page-zoom={`${zoom}`}
        style={
          isSmaller
            ? {
                left: 0,
                position: 'absolute',
                top: 0,
                transform: `scale(${zoom})`,
                transformOrigin: 'top left',
                width: Math.max(pageWidth, Math.floor((width - 0.5) / zoom)),
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
}

function Shown({
  children,
  className,
  editor,
  enabled: ownEnabled,
  fitToContainer = false,
  matchRoot: _matchRoot,
  mounted,
  page: ownPage,
  renderFooter,
  renderHeader,
  renderPage,
  spread = false,
  style,
  ...rest
}: PaginationContentProps & {
  editor: Editor;
  mounted: MountedHost<HTMLElement> | null;
}) {
  // The state of the plugin counts unless the app says something else.
  const store = paginationStore(editor);
  const { enabled, pageGap: gap } = useRead(store.subscribe, () => store.get());
  const isOn = ownEnabled ?? enabled;
  const page = useRead(
    (changed) => editor.subscribe(changed),
    () => ownPage ?? paginationGetPage(editor)
  );
  const bands = { header: !!renderHeader, footer: !!renderFooter };
  // An app can make the same settings again for each render.
  const says = JSON.stringify({ page, gap, spread, bands });
  const settings = useMemo((): DeskSettings => JSON.parse(says), [says]);
  const [desk] = useState(() => new Desk(settings));
  useLayoutEffect(() => desk.configure(settings), [desk, settings]);
  useLayoutEffect(
    () => (mounted && isOn ? desk.mount(mounted) : undefined),
    [desk, isOn, mounted]
  );
  const drawn = useDeskLayout(desk);
  const base = sheetOf(settings.page);
  const { margin } = base;
  const first = useMemo(
    () => ({ pages: [firstPage(settings)], settings: settings.page }),
    [settings]
  );
  const layout = drawn ?? first;
  const { pages } = layout;
  const left = Math.min(
    // The place beside the first page is there before a second one is.
    spread === 'cover' ? -FOLD - base.width : 0,
    ...pages.map((each) => each.left)
  );
  const right = Math.max(...pages.map((each) => each.left + each.width));
  const bottom = Math.max(...pages.map((each) => each.top + each.height));
  // The margins beside the text belong to the element that is edited, so that a click or a drag can start there.
  const out = Math.max(0, -left);
  const deskStyle: CSSProperties = isOn
    ? ({
        '--page-before': `${margin.left + out}px`,
        '--page-after': `${margin.right + right - base.width}px`,
        '--page-out': `${out}px`,
        boxSizing: 'border-box',
        height: bottom,
        marginInline: `max(${out}px, calc(50% - ${(right - left) / 2 - out}px)) auto`,
        paddingTop: pages[0].contentRect.top,
        position: 'relative',
        width: right,
      } as CSSProperties)
    : { display: 'contents' };
  const shell = (
    <div
      {...rest}
      className={className}
      data-editor-paged={isOn ? 'true' : undefined}
      data-editor-pagination-shell="true"
      style={
        isOn
          ? {
              overflowAnchor: 'none',
              // `auto` on one axis alone makes the other one scroll too, and the view would take this for its scroller.
              ...(fitToContainer
                ? { overflowX: 'clip' }
                : { overflowX: 'auto', overflowY: 'hidden' }),
              position: 'relative',
              width: '100%',
              ...style,
            }
          : { display: 'contents', ...style }
      }
    >
      <div {...{ [DESK]: isOn ? '' : undefined }} style={deskStyle}>
        {isOn ? (
          <>
            <style>{`${STYLE}@page{size:${base.width}px ${base.height}px;margin:${margin.top}px ${margin.right}px ${margin.bottom}px ${margin.left}px}`}</style>
            <Pages
              desk={desk}
              layout={layout}
              of={Paper}
              own={{ renderPage }}
            />
            <Copies desk={desk} read={frames} />
          </>
        ) : null}
        {children}
        {isOn ? (
          <>
            <Copies desk={desk} read={heads} />
            <Pages
              desk={desk}
              layout={layout}
              of={Cover}
              own={{
                desk,
                gap: spread ? 0 : gap,
                renderFooter,
                renderHeader,
              }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
  return (
    <DeskContext value={desk}>
      {fitToContainer ? (
        <Fit pageWidth={isOn ? right - left : 0}>{shell}</Fit>
      ) : (
        shell
      )}
    </DeskContext>
  );
}

/**
 * Puts the text of a view on pages. Use it as a `wrapRoot` slot, or around a whole view. The editor needs
 * `PaginationPlugin`.
 */
export function PaginationContent(props: PaginationContentProps): ReactNode {
  const { children } = props;
  const scope = useContext(ScopeContext);
  const mounted = useContext(ViewContext)?.mounted;
  const isNested = !!useContext(DeskContext);
  const outer = useContext(AskedContext);
  const editor = scope?.editor;
  if (!editor || isNested || !hasPlugin(editor, 'pagination')) return children;
  // A view around the one that this belongs to shows another editor.
  if (mounted === undefined || (mounted && mounted.editor !== editor)) {
    return <AskedContext value={props}>{children}</AskedContext>;
  }
  const asked = { ...outer, ...props };
  const root = scope.root ?? 'main';
  if (!(asked.matchRoot?.(root) ?? root === 'main')) return children;
  return (
    <Shown {...asked} editor={editor} mounted={mounted}>
      {children}
    </Shown>
  );
}
