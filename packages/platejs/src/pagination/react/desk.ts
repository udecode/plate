// The pages of one view for what is drawn around the text and for apps. It joins the engine with the page settings.
import {
  type DOMPart,
  type Editor,
  type EditorState,
  getPluginStore,
  hasPlugin,
  type NodeKey,
  type Point,
  rangeOf,
  type SelectionLook,
  type Span,
} from '../../core';
import { sameJson } from '../../core/json';
import type { MountedHost } from '../../core/mounted';
import {
  resolvePaginationFlow,
  setPagedFootnoteOrdinals,
  storePerOwner,
} from '../../core/page-flow';
import { createSignal } from '../../core/signal';
import { onPaper, required } from '../../dom/layout';
import {
  type ChromeMarginInsets,
  computeDisplayPageNumbers,
  type LayoutIntrospector,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageSettings,
  paperOf,
} from '../page-settings';
import { sameItems } from './book';
import { holdRuns } from './hold';
import type { PlacedSheet, Sheet } from './layout';
import { Paged, type PagedOptions } from './paged';
import { Press } from './press';
import { Screen } from './screen';

/** On what holds the text and all that is drawn around it. */
export const DESK = 'data-page-desk';
/** On all that lies around the text. Only this and the text go on paper, and never what an app lays over them. */
export const FURNITURE = 'data-page-furniture';
/** On the desk while the browser flows the text over paper itself. */
export const PLAIN = 'data-page-plain';
/** Views that `pagedPrint` prints. */
export const printers = new WeakSet<HTMLElement>();
/**
 * The name in `CSS.highlights` of the selected text. Chromium paints its own selection from where a line would be to
 * where it is drawn, over the lines between, so the view paints it instead.
 */
const PAGE_SELECTION = 'page-selection';
/** Space between two pages that lie side by side. */
export const FOLD = 24;
/** Sheets above and below those in sight that are drawn too. */
const OVERSCAN = 1;

/** What an app asks for. */
export interface DeskSettings {
  readonly page: PageSettings;
  readonly gap: number;
  readonly spread: boolean | 'cover';
  /** Whether pages have a header and a footer. */
  readonly bands: Readonly<Record<Area, boolean>>;
}
type Area = 'footer' | 'header';
const leadOf = (spread: DeskSettings['spread']) => (spread === 'cover' ? 1 : 0);
export const sheetOf = (
  page: PageSettings,
  section = 0,
  insets?: ChromeMarginInsets
): Sheet => {
  const own = page.sections?.[section];
  const { margins, pageHeight, pageWidth } = paperOf(page, own, insets);
  const { count = 1, spacePx = 24 } = own?.columns ?? page.columns ?? {};
  return {
    width: pageWidth,
    height: pageHeight,
    margin: margins,
    columns: count,
    columnGap: spacePx,
  };
};
/** What the engine makes of the settings, and all in them that decides where lines wrap but the ends of the sections. */
const optionsOf = (
  { page, gap, spread }: DeskSettings,
  insets: ChromeMarginInsets,
  editor: Editor
): readonly [options: PagedOptions, shape: string] => {
  const { sections = [] } = page;
  const sheets = (sections.length ? sections : [undefined]).map((_, i) =>
    sheetOf(page, i, insets)
  );
  const flows: number[] = [];
  for (const [i, { breakType }] of sections.entries()) {
    const goesOn =
      i > 0 && breakType === 'continuous' && sameJson(sheets[i], sheets[i - 1]);
    flows.push(goesOn ? flows[i - 1] : i);
  }
  const options = {
    ...resolvePaginationFlow(editor),
    sheet: (section: number) => sheets[section] ?? required(sheets.at(-1)),
    gap,
    facing: spread ? FOLD : undefined,
    lead: leadOf(spread),
    ends: sections
      .slice(0, -1)
      .map(({ afterBlockIndex = 1 / 0 }) => afterBlockIndex),
    flows,
    side: (section: number) =>
      ['oddPage', 'evenPage'].indexOf(sections[section]?.breakType ?? ''),
  };
  const breaks = sections.map(({ breakType }) => breakType);
  return [options, JSON.stringify([sheets, breaks])];
};
/** A sheet without text. */
const blank = (sheet: Sheet): PlacedSheet => {
  const { width, height } = sheet;
  return { sheet, x: 0, y: 0, width, height, first: 0, last: 0 };
};
const pageOf = (
  { spread, page }: DeskSettings,
  { sheet, x, y, width, height }: PlacedSheet,
  index: number,
  sectionIndex: number,
  sectionPageIndex: number,
  footnotes: NonNullable<PageLayoutPage['footnotes']>
): PageLayoutPage => {
  const { margin, columns, columnGap } = sheet;
  const contentRect = {
    left: margin.left,
    top: margin.top,
    width: width - margin.left - margin.right,
    height: height - margin.top - margin.bottom,
  };
  const wide = (contentRect.width - (columns - 1) * columnGap) / columns;
  const boxes = Array.from({ length: columns }, (_, columnIndex) => ({
    columnIndex,
    rect: {
      ...contentRect,
      left: margin.left + columnIndex * (wide + columnGap),
      width: wide,
    },
  }));
  return Object.freeze({
    index,
    left: x,
    top: y,
    width,
    height,
    contentRect,
    sectionIndex,
    sectionPageIndex,
    columns: columns > 1 ? boxes : undefined,
    columnSeparators: (page.sections?.[sectionIndex]?.columns ?? page.columns)
      ?.separator
      ? boxes.slice(1).map(({ rect: { height: tall, top, left } }) => ({
          height: tall,
          top,
          x: left - columnGap / 2,
        }))
      : undefined,
    footnotes,
    spreadIndex: spread ? (index + leadOf(spread)) >> 1 : undefined,
  });
};
/** The page that is there before any text was read. */
export const firstPage = (settings: DeskSettings) =>
  pageOf(settings, blank(sheetOf(settings.page)), 0, 0, 0, []);
export interface Shown {
  readonly layout: PageLayoutSnapshot;
  readonly introspector: Omit<LayoutIntrospector, 'getRunningMarker'>;
}
const desks = new WeakMap<object, Desk>();
/** The pages of a view, by its element. Another view of the same document can have other paper, or none. */
export const deskOf = (host: object) => desks.get(host);

/** The views of an editor that show pages. What lies outside of all of them reads the first one. */
export const shelfOf =
  /*#__PURE__*/
  storePerOwner<{ readonly desks: readonly Desk[] }>({ desks: [] });

export class Desk {
  mounted: MountedHost<HTMLElement> | null = null;
  paged: Paged | null = null;
  press: Press | null = null;
  /** The pages and what tells where things lie. Null while no pages show. */
  shown: Shown | null = null;
  /** The first and the last sheet to draw, and the one that fills most of the screen. */
  sight: readonly [first: number, last: number, main: number] = [0, 0, 0];
  /** Changes with each boundary, also when all pages stay the same. */
  version = 0;
  #settings: DeskSettings;
  #shape = '';
  /** Draws all pages at once, and not only those in sight. */
  isPrinted = false;
  #screen: Screen | null = null;
  /** How tall the headers and footers want to be, by their page. */
  readonly #bands = {
    header: new Map<number, number>(),
    footer: new Map<number, number>(),
  };
  /** What each page was made of last, and the numbers of the pages and of their notes. */
  readonly #made: Array<readonly unknown[]> = [];
  #numbers: readonly number[] = [];
  #ordinals: ReadonlyMap<string, number> = new Map();
  /** What the table of contents was told last: all pages, and the page of each row. */
  #told: readonly [layout?: PageLayoutSnapshot, homes?: Int32Array] = [];
  readonly #signal = createSignal();
  readonly subscribe = this.#signal.subscribe;
  constructor(settings: DeskSettings) {
    this.#settings = settings;
  }
  #tell() {
    this.version += 1;
    this.#signal.tell();
  }
  /** Shows a view on pages. */
  mount(mounted: MountedHost<HTMLElement>) {
    const { editor, host } = mounted;
    const [options, shape] = optionsOf(this.#settings, this.#insets, editor);
    this.mounted = mounted;
    this.#shape = shape;
    const life = new AbortController();
    const { signal } = life;
    const shelf = shelfOf(editor);
    const paged = new Paged(mounted, options, signal, () => this.#update());
    this.paged = paged;
    this.press = new Press(mounted, paged, signal);
    desks.set(host, this);
    host.dataset.editorPaged = 'true';
    this.#screen = new Screen(host, () => this.look(), signal);
    const plain = (isOn: boolean) => {
      paged.isPlain = isOn;
      host.closest(`[${DESK}]`)?.toggleAttribute(PLAIN, isOn);
    };
    onPaper(required(host.ownerDocument.defaultView), signal, (isOn) => {
      if (printers.has(host)) return;
      plain(isOn);
      mounted.view.decorate();
    });
    holdRuns(mounted, signal);
    paged.sync();
    shelf.set('desks', [...shelf.get('desks'), this]);
    this.#update();
    return () => {
      life.abort();
      plain(false);
      delete host.dataset.editorPaged;
      desks.delete(host);
      this.paged = null;
      this.shown = null;
      this.mounted = null;
      const others = shelf.get('desks').filter((desk) => desk !== this);
      shelf.set('desks', others);
      setPagedFootnoteOrdinals(host, null);
      (others[0] ?? this).#publish(editor);
      // The boundaries go with the pages, unless the view goes too.
      if (host.isConnected) mounted.view.decorate();
      this.#tell();
    };
  }
  /** Takes other settings. Rows are read again only when they can lie somewhere else. */
  configure(settings: DeskSettings) {
    const { paged, mounted } = this;
    const isSame = this.#settings === settings;
    this.#settings = settings;
    if (!paged || !mounted) return;
    const [options, shape] = optionsOf(settings, this.#insets, mounted.editor);
    if (isSame && shape === this.#shape) return;
    if (shape === this.#shape && paged.book.rows.isDivided(options.ends)) {
      paged.arrange(options);
      return;
    }
    this.#shape = shape;
    paged.configure(options);
  }
  /** Height of the tallest header and footer of the pages that there are. The margins of all of them hold those. */
  get #insets(): ChromeMarginInsets {
    const { pageCount = 1 / 0 } = this.shown?.layout ?? {};
    const most = (area: Area) =>
      Math.max(
        0,
        ...Array.from(this.#bands[area], ([page, height]) =>
          this.#settings.bands[area] && page < pageCount ? height : 0
        )
      );
    return { headerHeight: most('header'), footerHeight: most('footer') };
  }
  /**
   * Takes the height that a header or footer wants to have, and returns whether that is another one. A band that is out
   * of sight keeps what it had.
   */
  reserve(area: Area, page: number, height: number) {
    const all = this.#bands[area];
    const was = all.get(page) ?? 0;
    if (Math.abs(was - height) < 1) return false;
    if (height < was) {
      for (const other of all.keys()) {
        if (other < this.sight[0] || other > this.sight[1]) all.delete(other);
      }
    }
    all.set(page, height);
    this.configure(this.#settings);
    return true;
  }
  /** Boundaries of the rows that the kernel draws. */
  decorations(
    state: EditorState,
    visible: readonly Span[]
  ): Array<readonly [NodeKey, DOMPart]> {
    const { paged } = this;
    if (!paged || paged.isPlain) return [];
    return paged.decorations(state, visible);
  }
  /** The text that is selected over paged rows. */
  selection(state: EditorState): SelectionLook[] {
    const { paged, mounted } = this;
    if (!paged || paged.isPlain) return [];
    const range = rangeOf(state.selection);
    if (
      !range ||
      range.anchor.root !== mounted?.root ||
      range.anchor.pos === range.focus.pos
    ) {
      return [];
    }
    return [
      {
        channel: 'secondary',
        key: PAGE_SELECTION,
        range,
        visibility: 'always',
      },
    ];
  }
  #update() {
    this.#make();
    this.sight = this.#sightOf();
    this.#tell();
    // The margins let go of a header whose page is gone.
    this.configure(this.#settings);
  }
  look() {
    const sight = this.#sightOf();
    if (sameItems(sight, this.sight)) return false;
    this.sight = sight;
    this.#tell();
    return true;
  }
  #sightOf(): Desk['sight'] {
    if (!this.paged || !this.#screen) return [0, 0, 0];
    const { layout } = this.paged.book;
    const end = Math.max(0, layout.sheets.length - 1);
    const clip = this.#screen.clip();
    const { top, bottom } = this.paged.places.onScreen({
      left: 0,
      top: 0,
      width: 0,
      height: 1,
    });
    const zoom = bottom - top || 1;
    const [from, to] = [(clip.top - top) / zoom, (clip.bottom - top) / zoom];
    const [first, last] = layout.sheetsIn(from, to);
    let main = first;
    let most = 0;
    for (const [i, { y, height }] of layout.sheets
      .slice(first, last + 1)
      .entries()) {
      const shown = Math.min(to, y + height) - Math.max(from, y);
      if (shown > most + 0.5) [main, most] = [first + i, shown];
    }
    const more = this.isPrinted ? 1 / 0 : OVERSCAN;
    return [Math.max(0, first - more), Math.min(end, last + more), main];
  }
  /** Works out the pages. A page that an edit did not change stays the same object. */
  #make() {
    const { paged, mounted } = this;
    const settings = this.#settings;
    if (!paged || !mounted) return;
    const { book, places } = paged;
    const { layout, pages, rows } = book;
    const was = this.shown?.layout;
    let section = 0;
    let nth = -1;
    // A view that is not shown yet has no lines to make pages of, and still has a first page.
    const sheets = layout.sheets.length
      ? layout.sheets
      : [blank(layout.sheetOf())];
    const all = sheets.map((sheet, index) => {
      const frame = Math.min(sheet.first, Math.max(0, sheet.last));
      const own = rows.sections[pages[frame]?.start.block ?? -1] ?? section;
      nth = own === section ? nth + 1 : 0;
      section = own;
      const notes = pages
        .slice(sheet.first, sheet.last + 1)
        .flatMap((page) => page.notes)
        .flatMap(({ id, height: tall }) => {
          const key = rows.notes.get(id);
          const citing = rows.order[rows.citing(id) ?? -1];
          return key
            ? [{ height: tall, id: key, originBlockKey: citing ?? key }]
            : [];
        });
      const old = was?.pages[index];
      const last = this.#made[index];
      const { sheet: paper, y, height } = sheet;
      // Other settings make other options, and so does a header that wants more room.
      const now = [book.options, paper, y, height, section, nth];
      this.#made[index] = now;
      return old && sameItems(last, now) && sameJson(old.footnotes, notes)
        ? old
        : pageOf(settings, sheet, index, section, nth, notes);
    });
    const isSame = was && sameItems(was.pages, all);
    if (!isSame) {
      this.#numbers = computeDisplayPageNumbers(all, settings.page);
      const ordinals = new Map<string, number>();
      for (const { footnotes = [] } of all) {
        for (const [i, { id }] of footnotes.entries()) {
          if (!ordinals.has(id)) ordinals.set(id, i + 1);
        }
      }
      this.#ordinals = ordinals;
    }
    const introspector = this.#introspect(paged, all);
    this.shown = {
      introspector,
      layout: isSame
        ? was
        : Object.freeze({
            pageCount: all.length,
            pageGap: settings.gap,
            pageOfPoint: introspector.pageOfPoint,
            pages: Object.freeze(all),
            rectOf: introspector.rectOf,
            settings: settings.page,
            get zoom() {
              return places.zoom;
            },
          }),
    };
    const { editor, host } = mounted;
    setPagedFootnoteOrdinals(host, this.#ordinals);
    if (shelfOf(editor).get('desks')[0] === this) this.#publish(editor);
  }
  #introspect(
    { book, places }: Paged,
    pages: readonly PageLayoutPage[]
  ): Shown['introspector'] {
    const { rows } = book;
    const numbers = this.#numbers;
    const numberOf = (index: number) => numbers[index] ?? null;
    return Object.freeze({
      getDisplayPageNumber: numberOf,
      getPageOfBlock: (key: string) => {
        const own = key as NodeKey;
        const at =
          rows.at(own) ??
          (book.state ? rows.at(book.pathOf(book.state, own)[0]) : undefined);
        if (at === undefined) return null;
        const [pageIndex, endPageIndex] = places.pagesOfBlock(rows.order[at]);
        const page = pages[pageIndex];
        return {
          pageIndex,
          endPageIndex,
          displayPageNumber: numberOf(pageIndex),
          endDisplayPageNumber: numberOf(endPageIndex),
          sectionIndex: page?.sectionIndex ?? 0,
          sectionPageIndex: page?.sectionPageIndex ?? 0,
        };
      },
      pageCount: pages.length,
      pageOfPoint: (at: Point) => (rows.around(at) ? places.pageAt(at) : null),
      rectOf: (index: number) => {
        const { left, top, width, height } = pages[index] ?? {};
        return left === undefined ? null : { left, top, width, height };
      },
    });
  }
  /** Tells what lies outside of all views and shows page numbers of its own. */
  #publish(editor: Editor) {
    const introspector = this.shown?.introspector ?? null;
    if (hasPlugin(editor, 'toc')) {
      const [layout, homes] = this.#told;
      this.#told = [this.shown?.layout, this.paged?.book.layout.homes];
      if (layout !== this.#told[0] || !sameItems(homes, this.#told[1])) {
        getPluginStore(editor, 'toc').set({ layoutIntrospector: introspector });
      }
    }
    setPagedFootnoteOrdinals(editor, introspector && this.#ordinals);
  }
}
