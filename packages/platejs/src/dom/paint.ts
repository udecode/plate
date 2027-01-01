// Colors text without elements around it. A few ranges go to the highlights of the browser. A page with many of them would
// spend most of a frame there, since a browser asks each piece of text about each range, so then those that nobody looks
// for in particular go on one canvas behind the text. It is as large as the part of the view on the screen.
import type { HighlightChannel } from '../core/facets';
import { CHANNELS, isSame, type Light, runsOf } from '../core/lanes';
import { recall } from '../core/recall';
import type { NodeJSON, NodeKey } from '../core/types';
import type { Page, PageRow, Painter } from '../kernel/view';
import {
  ancestors,
  type Box,
  firstNot,
  listen,
  meet,
  stopAll,
  trail,
} from '../kernel/view/parts';
import { dress, nameOf, type Realm, type Shown, swap } from './highlights';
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
  /** What the browser paints. While an input method writes, it follows the letters, which the document does not know yet. */
  range?: AbstractRange;
}
interface Look {
  readonly fill: string;
  readonly line: string;
  readonly weight: number;
  /** Whether the letters keep their color, so that a color behind them says all. */
  readonly isPlain: boolean;
}
/** What the styles around a text do to a color behind it. */
interface Facts {
  /** What cuts it off. */
  readonly cuts: readonly Element[];
  /** Whether something in the host hides what is behind it. */
  readonly isCovered: boolean;
  readonly looks: Map<HighlightChannel, Look>;
}
export interface PaintSource {
  /** Whether anything can have a color. Without it, a scroll does not look at the page. */
  readonly isPainting: () => boolean;
  readonly lights: (
    node: NodeJSON,
    key: NodeKey,
    up?: NodeJSON
  ) => readonly Light[];
  /** Another one says that blocks can have other colors although they are the same. */
  readonly version: () => number;
  /** Blocks with text that a style moves away from its line, so that it can be on the screen when they are not. */
  readonly moved: ReadonlySet<NodeKey>;
}

/** From this many ranges on, those that are not exact go on a canvas, until there are only half as many. */
const DENSE = 64;
/** With so few of them in a block, it costs more to ask where they are than to paint those that nobody sees. */
const FEW = 32;
/** What a reader looks for. There are few of them at a time. */
const EXACT = /-(active|hover)/;
/** How every browser writes a color that is not there. */
const CLEAR = /[,/] 0\)$/;

const aim = (range: Range, from: Piece, to = from) => {
  // An input method can have taken letters away since somebody counted them.
  range.setStart(from.node, Math.min(from.from - from.at, from.node.length));
  range.setEnd(to.node, Math.min(to.to - to.at, to.node.length));
  return range;
};

/** Colors the text of a view. */
export function painterOf(
  host: HTMLElement,
  layer: Layer,
  { isPainting, lights, moved, version }: PaintSource
) {
  const { ownerDocument: doc, style: own } = host;
  const win = doc.defaultView as Realm;
  const known = new WeakMap<
    PageRow,
    Readonly<{
      version: number;
      up: NodeJSON | undefined;
      runs: ReturnType<typeof runsOf>;
      pieces: readonly Piece[];
    }>
  >();
  const measure = doc.createRange();
  const forced = win.matchMedia?.('(forced-colors:active)');
  let facts = new WeakMap<Element, Facts>();
  let page: Page | undefined;
  let composing: PageRow | undefined;
  /** What has a color near the screen, and the part of it that the browser paints. */
  let near: readonly Piece[] = [];
  let flat: ReadonlySet<Piece> = new Set();
  let shown: Shown = new Map();
  let frame = 0;
  let isDense = false;
  let canvas: HTMLCanvasElement | undefined;
  let isolation = '';
  let forget: (() => void) | undefined;

  const later = () => {
    if (page) frame ||= win.requestAnimationFrame?.(update) ?? 0;
  };
  const restyle = () => {
    facts = new WeakMap();
    later();
  };
  const factsOf = (el: Element): Facts =>
    recall(facts, el, () => ({
      cuts: ancestors(el),
      isCovered: trail(el, host).some((each) => {
        const { backgroundColor, backgroundImage } = win.getComputedStyle(each);
        return backgroundImage !== 'none' || !CLEAR.test(backgroundColor);
      }),
      looks: new Map(),
    }));
  const lookOf = (el: Element, channel: HighlightChannel): Look =>
    recall(factsOf(el).looks, channel, () => {
      const style = win.getComputedStyle(el, `::highlight(${nameOf(channel)})`);
      return {
        fill: style.backgroundColor,
        line: style.textDecorationLine.includes('under')
          ? style.textDecorationColor
          : '',
        weight: Number.parseFloat(style.textDecorationThickness) || 1,
        isPlain: style.color === win.getComputedStyle(el).color,
      };
    });
  /** The part of the screen that shows an element. */
  const clipOf = (el: Element): Box => {
    const { innerHeight: bottom, innerWidth: right } = win;
    return factsOf(el)
      .cuts.map((each) => each.getBoundingClientRect())
      .reduce<Box>(meet, { left: 0, top: 0, right, bottom });
  };
  const around = ({ node }: Piece) => node.parentElement ?? host;
  /** Whether a color behind the text looks like the one that the browser paints. */
  const isFlat = (piece: Piece) => {
    const el = around(piece);
    return !factsOf(el).isCovered && lookOf(el, piece.channel).isPlain;
  };
  const read = (row: PageRow): readonly Piece[] => {
    const was = known.get(row);
    if (row === composing) return was?.pieces ?? [];
    const now = version();
    const up = row.up?.value;
    if (was?.version === now && was.up === up) return was.pieces;
    const runs = runsOf(lights(row.value, row.key, up));
    let pieces = was?.pieces;
    if (!pieces || !isSame(was?.runs ?? [], runs)) {
      const start = row.start + 1;
      // The line of a link is ready before the one around it, so its texts come first there.
      const leaves = row.lines
        .flatMap((line) => line.leaves)
        .sort((a, b) => a.start - b.start);
      const found = runs.flatMap(([channel, from, to]) => {
        const all: Piece[] = [];
        let i = firstNot(
          leaves.length,
          (at) => (leaves[at]?.end ?? 0) - start <= from
        );
        for (let leaf = leaves[i]; leaf; leaf = leaves[(i += 1)]) {
          const at = leaf.start - start;
          if (at >= to) break;
          const a = Math.max(from, at);
          const b = Math.min(to, leaf.end - start);
          const { node } = leaf;
          if (a < b) all.push({ channel, row, node, at, from: a, to: b });
        }
        return all;
      });
      pieces = found.sort((a, b) => a.from - b.from);
    }
    known.set(row, { version: now, up, runs, pieces });
    return pieces;
  };
  /** Finds what has a color near the screen. */
  const find = ({ chunks, rows, viewport }: Page) => {
    const screen = clipOf(host);
    const slack = (screen.bottom - screen.top) / 4;
    const isNear = ({ bottom, top }: Box) =>
      bottom >= screen.top - slack && top <= screen.bottom + slack;
    const isSeen = (each: Element | Range) =>
      isNear(each.getBoundingClientRect());
    /** Leaves out what is away from the screen. The box of a range has all of its text in it, whichever way that goes. */
    const cut = (list: readonly Piece[]): readonly Piece[] => {
      const [first] = list;
      if (!first) return list;
      const last = list.reduce((a, b) => (b.to > a.to ? b : a));
      const box = aim(measure, first, last).getBoundingClientRect();
      // WebKit has an empty box for all letters of some long lines, and can measure no more than a few in a frame.
      if (
        !box.width ||
        !isNear(box) ||
        box.right < screen.left - slack ||
        box.left > screen.right + slack
      ) {
        return [];
      }
      if (list.length <= FEW) return list;
      const middle = list.length >> 1;
      return [list.slice(0, middle), list.slice(middle)].flatMap(cut);
    };
    const all = new Set<PageRow>();
    const visit = (row: PageRow) => {
      if (!isSeen(row.host)) return;
      if (row.lines.length) all.add(row);
      row.rows.forEach(visit);
    };
    let home: Element | null = null;
    let isOut = false;
    for (const row of viewport.rows) {
      const { parentElement } = row.host;
      if (parentElement && home !== parentElement) {
        home = parentElement;
        // The rows of a chunk away from the screen get no layout for this.
        isOut = chunks.has(home) && !isSeen(home);
      }
      if (!isOut) visit(row);
    }
    // Letters of these can be anywhere.
    for (const key of moved) {
      const row = rows.get(key);
      if (row) all.add(row);
    }
    return [...all].flatMap((row) => {
      const pieces = read(row);
      if (moved.has(row.key)) {
        return pieces.filter((piece) => isSeen(aim(measure, piece)));
      }
      return pieces.length > FEW ? cut(pieces) : pieces;
    });
  };
  /** Gives the browser the ranges that it paints, and takes the others back. */
  const register = () => {
    const now = new Map<HighlightChannel, Set<AbstractRange>>();
    for (const piece of near) {
      if (flat.has(piece)) continue;
      piece.range ??= new win.StaticRange(aim(measure, piece));
      recall(now, piece.channel, () => new Set()).add(piece.range);
    }
    shown = swap(win, shown, now);
  };
  /** Hears of what gives the letters other places or the colors other values, and of a box around that shows more of them. */
  const watch = () => {
    const sizes = new win.ResizeObserver(later);
    const styles = new win.MutationObserver((all) => {
      if (all.some(({ target }) => !layer.holds(target))) restyle();
    });
    const attributeFilter = ['class', 'style', 'data-theme'];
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
      listen(doc.fonts, 'loadingdone', restyle),
      listen(forced, 'change', restyle),
      listen(
        win.matchMedia?.('(prefers-color-scheme:dark)'),
        'change',
        restyle
      ),
    ];
    return () => {
      stopAll(stops);
      styles.disconnect();
      sizes.disconnect();
    };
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
    const screen = clipOf(host);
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
      const el = around(piece);
      const { fill, line, weight } = lookOf(el, piece.channel);
      const clip = clipOf(el);
      const { range } = piece;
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
      dress(host, win);
      forget ??= watch();
    }
    near = now ? find(now) : [];
    const loose = near.filter(({ channel }) => !EXACT.test(channel));
    // An input method keeps the way that colors are painted. A user who set colors of their own gets them from the browser.
    if (!composing) {
      isDense =
        loose.length > (isDense ? DENSE / 2 : DENSE) && !forced?.matches;
    }
    flat = new Set(isDense ? loose.filter(isFlat) : []);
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
        ({ composing } = now);
        for (const piece of near) {
          if (piece.row === composing) {
            piece.range = aim(new win.Range(), piece);
          }
        }
        if (composing && near.length) register();
      }
      if (now.isLaidOut) update();
      else later();
    },
    update,
    clear() {
      page = undefined;
      forget?.();
      forget = undefined;
      update();
    },
  };
}
