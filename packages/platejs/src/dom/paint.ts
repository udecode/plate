// Colors text without elements around it. A few ranges go to the highlights of the browser. A page with many of them would
// spend most of a frame there, since a browser asks each piece of text about each range, so then those that nobody looks
// for in particular go on one canvas behind the text. It is as large as the part of the view on the screen.
import { CHANNELS, type HighlightChannel, highlightName } from '../core/facets';
import type { Run } from '../core/lanes';
import { ends } from '../core/read';
import { recall } from '../core/recall';
import { firstNot } from '../core/search';
import type { NodeKey, Span } from '../core/types';
import type { Page, PageRow, Painter } from '../kernel/view';
import {
  ancestors,
  type Box,
  listen,
  meet,
  stopAll,
  trail,
} from '../kernel/view/parts';
import { dress, type Realm, type Shown, swap } from './highlights';
import type { Layer } from './over';

/** A part of one text on the page that has a color. Places count as in the document that it was cut for. */
interface Piece {
  readonly channel: HighlightChannel;
  readonly node: Text;
  /** Where the text starts. */
  readonly at: number;
  readonly from: number;
  readonly to: number;
}
/** What the styles around a text do to a color behind it. */
type Look = readonly [
  cuts: readonly Element[],
  fill: string,
  line: string | false,
  weight: number,
  isFlat: boolean,
];

/** From this many ranges on, those that are not exact go on a canvas, until there are only half as many. */
const DENSE = 64;
/** With so few of them in a block, it costs more to ask where they are than to paint those that nobody sees. */
const FEW = 32;
/** From this many rows on, it looks for the first one on the screen, and not at all of them. */
const MANY = 1000;
/** What a reader looks for. There are few of them at a time. */
const EXACT = /-(active|hover)/;

const aim = (range: Range, from: Piece, to = from) => {
  // An input method can have taken letters away since somebody counted them.
  range.setStart(from.node, Math.min(from.from - from.at, from.node.length));
  range.setEnd(to.node, Math.min(to.to - to.at, to.node.length));
  return range;
};
/** The parts of the texts of a row that runs go over, in order. */
function cutRuns(row: PageRow, runs: readonly Run[]) {
  const home = row.start + 1;
  // The line of a link is ready before the one around it, so its texts come first there.
  const leaves = row.lines
    .flatMap((line) => line.leaves)
    .sort((a, b) => a.start - b.start);
  return runs.flatMap(([channel, start, stop]) =>
    leaves.flatMap(({ end, node, start: at }): Piece[] => {
      const from = Math.max(home + start, at);
      const to = Math.min(home + stop, end);
      return from < to ? [{ channel, node, at, from, to }] : [];
    })
  );
}

/** Colors the text of a view. */
export function painterOf(
  host: HTMLElement,
  layer: Layer,
  moved: ReadonlySet<NodeKey>,
  isPainting: () => boolean,
  runs: (row: PageRow) => readonly Run[],
  sheet: () => (() => string) | undefined,
  selected: () => Span | null
) {
  const { ownerDocument: doc, style: own } = host;
  const win = doc.defaultView as Realm;
  const known = new WeakMap<
    PageRow,
    readonly [readonly Piece[], unknown, unknown, unknown]
  >();
  /** What the browser paints. While an input method writes, it follows the letters, which the document does not know yet. */
  const ranges = new WeakMap<Piece, AbstractRange>();
  const measure = doc.createRange();
  const media = (query: string) => win.matchMedia?.(query);
  const forced = media('(forced-colors:active)');
  let looks = new WeakMap<Element, Map<HighlightChannel, Look>>();
  let page: Page | undefined;
  let composing: PageRow | undefined;
  /** What has a color near the screen, and the part of it that the browser does not paint. */
  let near: readonly Piece[] = [];
  let flat: ReadonlySet<Piece> = new Set();
  let shown: Shown = new Map();
  let screen!: Box;
  let frame = 0;
  let isDense = false;
  let canvas: HTMLCanvasElement | undefined;
  let isolation = '';
  let heard: ReadonlyArray<() => void> | undefined;

  const later = () => {
    if (page) frame ||= win.requestAnimationFrame?.(update) ?? 0;
  };
  const restyle = () => {
    looks = new WeakMap();
    later();
  };
  const piecesOf = (row: PageRow) => {
    const was = known.get(row);
    const all = runs(row);
    const range = selected();
    // What an input method wrote is not what the block says, so that one keeps what it had.
    if (was) {
      const [pieces, a, b, c] = was;
      if (row === composing || (a === all && b === range && c === row.value)) {
        return pieces;
      }
    }
    const start = row.start + 1;
    const over = range && ends(range);
    const now = over
      ? [
          ...all,
          ['secondary', over.from - start, over.to - start] as const,
        ].sort((a, b) => a[1] - b[1])
      : all;
    // A row finds its texts when somebody asks, and most of them have no color.
    const pieces = now.length ? cutRuns(row, now) : [];
    known.set(row, [pieces, all, range, row.value]);
    return pieces;
  };
  const styleOf = (el: Element, pseudo?: string) =>
    win.getComputedStyle(el, pseudo);
  const boxOf = (el: Element | Range) => el.getBoundingClientRect();
  const lookOf = ({ channel, node }: Piece) => {
    const el = node.parentElement ?? host;
    return recall(
      recall(looks, el, () => new Map<HighlightChannel, Look>()),
      channel,
      () => {
        const style = styleOf(el, `::highlight(${highlightName(channel)})`);
        return [
          ancestors(el),
          style.backgroundColor,
          style.textDecorationLine.includes('under') &&
            style.textDecorationColor,
          Number.parseFloat(style.textDecorationThickness) || 1,
          style.color === styleOf(el).color &&
            trail(el, host).every((each) => {
              const around = styleOf(each);
              return (
                around.backgroundImage === 'none' &&
                // Every browser writes a color that is not there in one of these ways.
                /(^rgba.*,|\/) 0\)$/.test(around.backgroundColor)
              );
            }),
        ] as const;
      }
    );
  };
  /** The part of the screen that is left when some elements cut it off. */
  const clipOf = (cuts: readonly Element[]) =>
    cuts.map(boxOf).reduce<Box>(meet, {
      left: 0,
      top: 0,
      right: win.innerWidth,
      bottom: win.innerHeight,
    });
  /** Finds what has a color near the screen. */
  const find = (now: Page) => {
    const { rows } = now.viewport;
    const slack = (screen.bottom - screen.top) / 4;
    const isAbove = ({ bottom }: Box) => bottom < screen.top - slack;
    const isBelow = ({ top }: Box) => top > screen.bottom + slack;
    const isNear = (box: Box) => !isAbove(box) && !isBelow(box);
    const isSeen = (each: Element | Range) => isNear(boxOf(each));
    /** Leaves out what is away from the screen. The box of a range has all of its text in it, whichever way that goes. */
    const cut = (list: readonly Piece[]): readonly Piece[] => {
      if (list.length <= FEW) return list;
      const last = list.reduce((a, b) => (b.to > a.to ? b : a));
      const box = boxOf(aim(measure, list[0], last));
      const middle = list.length >> 1;
      // WebKit has an empty box for all letters of some long lines, and can measure no more than a few in a frame.
      return box.width &&
        isNear(box) &&
        box.right >= screen.left - slack &&
        box.left <= screen.right + slack
        ? [list.slice(0, middle), list.slice(middle)].flatMap(cut)
        : [];
    };
    const all = new Set<PageRow>();
    const visit = (row: PageRow) => {
      if (!isSeen(row.host)) return;
      if (!row.rows.length) all.add(row);
      row.rows.forEach(visit);
    };
    const isStacked =
      rows.length > MANY &&
      trail(host).every((el) => styleOf(el).columns === 'auto');
    if (isStacked) {
      const shownBox = (row: PageRow) => {
        const box = boxOf(row.host);
        return box.width || box.height ? box : null;
      };
      const first = firstNot(rows.length, (i) => {
        for (let p = i; p < rows.length; p += 1) {
          const box = shownBox(rows[p]);
          if (box) return isAbove(box);
        }
        return false;
      });
      for (let i = first; i < rows.length; i += 1) {
        const box = shownBox(rows[i]);
        if (!box) continue;
        if (isBelow(box)) break;
        visit(rows[i]);
      }
    } else rows.forEach(visit);
    // Letters of these can be anywhere.
    for (const key of moved) {
      const row = now.rowAt(key);
      if (row) all.add(row);
    }
    return [...all].flatMap((row) =>
      moved.has(row.key)
        ? piecesOf(row).filter((piece) => isSeen(aim(measure, piece)))
        : cut(piecesOf(row))
    );
  };
  /** Gives the browser the ranges that it paints, and takes the others back. */
  const register = () => {
    const now = new Map<HighlightChannel, Set<AbstractRange>>();
    for (const piece of near) {
      if (flat.has(piece)) continue;
      recall(now, piece.channel, () => new Set()).add(
        recall(ranges, piece, () => new win.StaticRange(aim(measure, piece)))
      );
    }
    shown = swap(win, shown, now);
  };
  /** Hears of what gives the letters other places or the colors other values, and of a box around that shows more of them. */
  const watch = () => {
    const sizes = new win.ResizeObserver(later);
    const styles = new win.MutationObserver((all) => {
      if (all.some(({ target }) => !layer.holds(target))) restyle();
    });
    for (const el of trail(host)) {
      sizes.observe(el);
      // An app can hang its theme on any attribute of what is around.
      styles.observe(
        el,
        el === host
          ? { attributeFilter: ['class', 'style', 'data-theme'], subtree: true }
          : { attributes: true }
      );
    }
    styles.observe(doc.head, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    return [
      listen(host, 'load', restyle, true),
      listen(host, 'input', later),
      listen(doc.fonts, 'loadingdone', restyle),
      listen(forced, 'change', restyle),
      listen(media('(prefers-color-scheme:dark)'), 'change', restyle),
      () => styles.disconnect(),
      () => sizes.disconnect(),
    ];
  };
  const draw = () => {
    if (!flat.size) {
      if (canvas) own.isolation = isolation;
      canvas?.remove();
      canvas = undefined;
      return;
    }
    if (!canvas) {
      canvas = layer.add('canvas');
      // It is behind the text and in front of the background of the host.
      ({ isolation } = own);
      own.isolation = 'isolate';
    }
    const left = Math.floor(screen.left);
    const top = Math.floor(screen.top);
    const right = Math.ceil(screen.right);
    const bottom = Math.ceil(screen.bottom);
    const scale = win.devicePixelRatio;
    canvas.width = (right - left) * scale;
    canvas.height = (bottom - top) * scale;
    canvas.style.cssText = `${layer.place()({ left, top, right, bottom })}z-index:-1`;
    const pen = canvas.getContext('2d');
    if (!pen) return;
    for (const piece of [...flat].sort(
      (a, b) => CHANNELS.indexOf(a.channel) - CHANNELS.indexOf(b.channel)
    )) {
      const [cuts, fill, line, weight] = lookOf(piece);
      const clip = clipOf(cuts);
      const range = ranges.get(piece);
      for (const rect of (range instanceof win.Range
        ? range
        : aim(measure, piece)
      ).getClientRects()) {
        const box = meet(clip, rect);
        // A browser paints whole pixels too.
        const [x, y, end, base] = [
          box.left - left,
          box.top - top,
          box.right - left,
          box.bottom - top,
        ].map((at) => Math.round(at * scale));
        if (end <= x || base <= y) continue;
        pen.fillStyle = fill;
        pen.fillRect(x, y, end - x, base - y);
        if (!line) continue;
        pen.fillStyle = line;
        pen.fillRect(x, base, end - x, -weight * scale);
      }
    }
  };
  /** Looks at the page, which has its layout or needs it for this frame. */
  function update() {
    win.cancelAnimationFrame?.(frame);
    frame = 0;
    // Nothing on the page changes before all colors are known, so a source that throws leaves what is there.
    const now = isPainting() ? page : undefined;
    if (now) {
      const css = sheet();
      if (css) dress(host, win, css);
      heard ??= watch();
      screen = clipOf(ancestors(host));
      near = find(now);
    } else {
      stopAll(heard ?? []);
      heard = undefined;
      // Nobody hears of a new theme until something has a color again.
      looks = new WeakMap();
      near = [];
    }
    const loose = near.filter(({ channel }) => !EXACT.test(channel));
    // An input method keeps the way that colors are painted. A user who set colors of their own gets them from the browser.
    if (!composing) {
      isDense = loose.length * (isDense ? 2 : 1) > DENSE && !forced?.matches;
    }
    flat = new Set(isDense ? loose.filter((each) => lookOf(each)[4]) : []);
    register();
    draw();
  }
  return {
    composing: () => composing,
    show(next: Page, now: Parameters<Painter['show']>[1]) {
      page = next;
      if (composing !== now.composing) {
        // What the input method wrote is not what the block says, so it is read again.
        if (composing) known.delete(composing);
        // The edit that makes room for it can wait for its colors still.
        else if (frame) update();
        ({ composing } = now);
        for (const piece of composing ? piecesOf(composing) : []) {
          ranges.set(piece, aim(doc.createRange(), piece));
        }
        register();
      }
      if (!heard && !isPainting()) return;
      if (now.isLaidOut) update();
      else later();
    },
    update,
    clear() {
      page = undefined;
      update();
    },
  };
}
