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

/** A part of one text on the page that has a color. Places count from the start of the block. */
interface Piece {
  readonly channel: HighlightChannel;
  readonly row: PageRow;
  readonly node: Text;
  /** Where the text starts. */
  readonly at: number;
  readonly from: number;
  readonly to: number;
}
/** What the styles around a text do to a color behind it. */
interface Look {
  /** What cuts it off. */
  readonly cuts: readonly Element[];
  readonly fill: string;
  readonly line: string;
  readonly weight: number;
  /** Whether it looks like the one that the browser paints: nothing hides it, and the letters keep their own color. */
  readonly isFlat: boolean;
}
export interface PaintSource {
  /** Whether anything can have a color. Without it, a scroll does not look at the page. */
  readonly isPainting: () => boolean;
  /** The colors of a block, in order. The same list as long as they are in the same places. */
  readonly runs: (row: PageRow) => readonly Run[];
  /** How the colors look, when there are any but that of the selection. */
  readonly looks: () => (() => string) | undefined;
  /** Text that looks selected although the browser does not show it. */
  readonly selected: () => Span | null;
  /** Blocks with text that a style moves away from its line, so that it can be on the screen when they are not. */
  readonly moved: ReadonlySet<NodeKey>;
}

/** From this many ranges on, those that are not exact go on a canvas, until there are only half as many. */
const DENSE = 64;
/** With so few of them in a block, it costs more to ask where they are than to paint those that nobody sees. */
const FEW = 32;
/** From this many rows on, it looks for the first one on the screen, and not at all of them. */
const MANY = 1000;
/** What a reader looks for. There are few of them at a time. */
const EXACT = /-(active|hover)/;
/** How every browser writes a color that is not there. */
const CLEAR = /^rgba\(.*, 0\)$|\/ 0\)$/;

const aim = (range: Range, from: Piece, to = from) => {
  // An input method can have taken letters away since somebody counted them.
  range.setStart(from.node, Math.min(from.from - from.at, from.node.length));
  range.setEnd(to.node, Math.min(to.to - to.at, to.node.length));
  return range;
};
/** The parts of the texts of a row that runs go over, in order. */
function cutRuns(row: PageRow, runs: readonly Run[]) {
  const start = row.start + 1;
  // The line of a link is ready before the one around it, so its texts come first there.
  const leaves = row.lines
    .flatMap((line) => line.leaves)
    .sort((a, b) => a.start - b.start);
  let first = 0;
  return runs.flatMap(([channel, from, to]) => {
    // A run starts after the ones before it, so texts that end before this one have no color of the next ones either.
    while ((leaves[first]?.end ?? Infinity) - start <= from) first += 1;
    const all: Piece[] = [];
    for (const { end, node, start: place } of leaves.slice(first)) {
      const at = place - start;
      if (at >= to) break;
      const b = Math.min(to, end - start);
      const a = Math.max(from, at);
      if (a < b) all.push({ channel, row, node, at, from: a, to: b });
    }
    return all;
  });
}

/** Colors the text of a view. */
export function painterOf(
  host: HTMLElement,
  layer: Layer,
  { isPainting, looks: sheet, moved, runs, selected }: PaintSource
) {
  const { ownerDocument: doc, style: own } = host;
  const win = doc.defaultView as Realm;
  const known = new WeakMap<
    PageRow,
    Readonly<{ said: readonly unknown[]; pieces: readonly Piece[] }>
  >();
  /** What the browser paints. While an input method writes, it follows the letters, which the document does not know yet. */
  const ranges = new WeakMap<Piece, AbstractRange>();
  const measure = doc.createRange();
  const forced = win.matchMedia?.('(forced-colors:active)');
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
  let ignore: (() => void) | undefined;

  const later = () => {
    if (page) frame ||= win.requestAnimationFrame?.(update) ?? 0;
  };
  const restyle = () => {
    looks = new WeakMap();
    later();
  };
  const piecesOf = (row: PageRow) => {
    const was = known.get(row);
    // What an input method wrote is not what the block says, so that one keeps what it had.
    if (was && row === composing) return was.pieces;
    const all = runs(row);
    const range = selected();
    const said = [all, range, row.value];
    if (was?.said.every((each, i) => each === said[i])) return was.pieces;
    const now = [...all];
    if (range) {
      const { from, to } = ends(range);
      const start = row.start + 1;
      now.push(['secondary', from - start, to - start]);
      now.sort((a, b) => a[1] - b[1]);
    }
    // A row finds its texts when somebody asks, and most of them have no color.
    const pieces = now.length ? cutRuns(row, now) : [];
    known.set(row, { said, pieces });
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
        return {
          cuts: ancestors(el),
          fill: style.backgroundColor,
          line: style.textDecorationLine.includes('under')
            ? style.textDecorationColor
            : '',
          weight: Number.parseFloat(style.textDecorationThickness) || 1,
          isFlat:
            style.color === styleOf(el).color &&
            trail(el, host).every((each) => {
              const around = styleOf(each);
              return (
                around.backgroundImage === 'none' &&
                CLEAR.test(around.backgroundColor)
              );
            }),
        };
      }
    );
  };
  /** The part of the screen that is left when some elements cut it off. */
  const clipOf = (cuts: readonly Element[]) => {
    const { innerHeight: bottom, innerWidth: right } = win;
    return cuts
      .map(boxOf)
      .reduce<Box>(meet, { left: 0, top: 0, right, bottom });
  };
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
      const [first] = list;
      if (!first || list.length <= FEW) return list;
      const last = list.reduce((a, b) => (b.to > a.to ? b : a));
      const box = boxOf(aim(measure, first, last));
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
    const first = isStacked
      ? firstNot(rows.length, (i) => {
          for (let p = i; p < rows.length; p += 1) {
            const box = boxOf(rows[p].host);
            if (box.width || box.height) return isAbove(box);
          }
          return false;
        })
      : 0;
    for (let i = first; i < rows.length; i += 1) {
      const row = rows[i];
      if (isStacked) {
        const box = boxOf(row.host);
        if (!box.width && !box.height) continue;
        if (isBelow(box)) break;
      }
      visit(row);
    }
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
    const attributeFilter = [
      'class',
      'style',
      'data-theme',
      'data-export-clean-preview',
    ];
    for (const el of trail(host)) {
      sizes.observe(el);
      styles.observe(el, { attributeFilter, subtree: el === host });
    }
    styles.observe(doc.head, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    const stops = [
      listen(host, 'load', restyle, true),
      listen(host, 'input', later),
      listen(doc.fonts, 'loadingdone', restyle),
      listen(forced, 'change', restyle),
      listen(
        win.matchMedia?.('(prefers-color-scheme:dark)'),
        'change',
        restyle
      ),
      () => styles.disconnect(),
      () => sizes.disconnect(),
    ];
    return () => stopAll(stops);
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
    // A browser paints whole pixels too.
    const snap = (at: number) => Math.round(at * scale);
    for (const piece of [...flat].sort(
      (a, b) => CHANNELS.indexOf(a.channel) - CHANNELS.indexOf(b.channel)
    )) {
      const { cuts, fill, line, weight } = lookOf(piece);
      const clip = clipOf(cuts);
      const range = ranges.get(piece);
      for (const rect of (range instanceof win.Range
        ? range
        : aim(measure, piece)
      ).getClientRects()) {
        const box = meet(clip, rect);
        const x = snap(box.left - left);
        const y = snap(box.top - top);
        const width = snap(box.right - left) - x;
        const height = snap(box.bottom - top) - y;
        if (width <= 0 || height <= 0) continue;
        pen.fillStyle = fill;
        pen.fillRect(x, y, width, height);
        if (!line) continue;
        pen.fillStyle = line;
        pen.fillRect(x, y + height, width, -weight * scale);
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
      ignore ??= watch();
      screen = clipOf(ancestors(host));
    }
    near = now ? find(now) : [];
    const loose = near.filter(({ channel }) => !EXACT.test(channel));
    // An input method keeps the way that colors are painted. A user who set colors of their own gets them from the browser.
    if (!composing) {
      isDense =
        loose.length > (isDense ? DENSE / 2 : DENSE) && !forced?.matches;
    }
    flat = new Set(isDense ? loose.filter((each) => lookOf(each).isFlat) : []);
    register();
    draw();
  }
  return {
    show(next: Page, now: Parameters<Painter['show']>[1]) {
      page = next;
      if (composing !== now.composing) {
        // What the input method wrote is not what the block says, so it is read again.
        if (composing) known.delete(composing);
        // The edit that makes room for it can wait for its colors still.
        else if (frame) update();
        if (now.composing) piecesOf(now.composing);
        ({ composing } = now);
        for (const piece of near) {
          if (piece.row === composing) {
            ranges.set(piece, aim(new win.Range(), piece));
          }
        }
        if (composing) register();
      }
      if (now.isLaidOut) update();
      else later();
    },
    update,
    clear() {
      page = undefined;
      ignore?.();
      ignore = undefined;
      update();
    },
  };
}
