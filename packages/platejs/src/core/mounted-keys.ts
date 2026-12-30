import { historyOf } from './editor';
import { type FacetNode, provide } from './facet';
import { keyFacet } from './facets';
import { domEvents, type MountedHost, mountedHostOf } from './mounted';
import { innerText, point, rangeOf, textblockAt } from './read';
import { selectionRoot } from './tree-selection';
import type { Point } from './types';
import { deleteUnit, select } from './verbs';

type RectLike = Readonly<{
  top: number;
  bottom: number;
  height: number;
}>;

/** Whether two boxes of text are on one line, also when one is raised or smaller. */
const isOneLine = (a: RectLike, b: RectLike) =>
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >
  Math.min(a.height, b.height) / 2;

const isAppleHost = ({ host }: MountedHost): boolean =>
  /mac|iphone|ipad|ipod/i.test(
    host.ownerDocument.defaultView?.navigator?.platform ?? ''
  );

/**
 * The point at the start or the end of the line of a caret, as the text wraps on the screen. It goes by the order of the
 * text, so it also holds where a line has text in two directions.
 */
function lineEdge(
  { editor, host, view }: MountedHost,
  { assoc, pos, root }: Point,
  isStart: boolean
): Point | null {
  const block = textblockAt(editor.state, point(pos, root));
  const close = block && view.toDOM(point(block.end, root));
  if (!close) return null;
  const text = innerText(editor.state, block);
  const at = pos - block.start;
  const min = text.slice(0, at).lastIndexOf('\n') + 1;
  const next = text.indexOf('\n', at);
  const max = next === -1 ? text.length : next;
  const boxAt = (index: number) => {
    const from = view.toDOM(point(block.start + index, root));
    if (!from) return undefined;
    const rest = host.ownerDocument.createRange();
    rest.setStart(from[0], from[1]);
    rest.setEnd(close[0], close[1]);
    return rest.getClientRects()[0];
  };
  // The text after a caret is on its line, or the text before it when the caret shows at the end of a wrapped line.
  let here = Math.min(assoc < 0 && at > min ? at - 1 : at, max - 1);
  let line = here < min ? undefined : boxAt(here);
  while (!line && here > min) {
    here -= 1;
    line = boxAt(here);
  }
  if (!line) return point(pos, root);
  const find = (from: number, to: number, isOn: boolean) => {
    let [low, high] = [from, to];
    while (low < high) {
      const middle = (low + high) >> 1;
      const box = boxAt(middle);
      if (!!box && isOneLine(box, line) === isOn) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  if (isStart) return point(block.start + find(min, here, true), root);
  const end = find(here, max, false);
  // A browser shows a caret after the last space of a line on the next one.
  const isPast = end < max && /\s/.test(text[end - 1] ?? '');
  return point(block.start + end - Number(isPast), root, -1);
}

/**
 * Moves the caret to an edge of its line with Home and End on a Mac, as on other platforms. A Mac scrolls the page
 * with these keys.
 */
export const lineKeys: FacetNode =
  /*#__PURE__*/
  provide(keyFacet, ({ editor, combos: [combo = ''] }) => {
    const [, shift, key] = /^(shift\+)?(home|end)$/.exec(combo) ?? [];
    const range = rangeOf(editor.selection);
    if (!key || !range) return false;
    const mounted = mountedHostOf(editor, { root: selectionRoot(range) });
    if (!mounted || !isAppleHost(mounted)) return false;
    const focus = lineEdge(mounted, range.focus, key === 'home');
    if (focus) {
      const anchor = shift ? range.anchor : focus;
      editor.update((tx) => select(tx, { anchor, focus }));
    }
    return true;
  });

interface Press {
  /** Control is down, and the keyboard did not say which key came with it. */
  isUnnamed: boolean;
  /** A delete that waits for the name of its key. */
  timer?: ReturnType<typeof setTimeout> | undefined;
}
const presses =
  /*#__PURE__*/
  new WeakMap<MountedHost, Press>();
const isAndroid = () =>
  typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
const settle = (press: Press) => {
  const { timer } = press;
  press.timer = undefined;
  if (timer !== undefined) clearTimeout(timer);
  return timer !== undefined;
};

/**
 * Undo and redo from a hardware keyboard on Android. Gboard sends Control and Z as a delete with an unnamed key, and
 * names the key only when it is released. So such a delete waits a moment for that name.
 */
export const androidKeys: FacetNode =
  /*#__PURE__*/
  domEvents({
    keydown({ event, mounted }) {
      if (!isAndroid()) return;
      const isUnnamed = event.ctrlKey && event.key === 'Unidentified';
      presses.set(mounted, { ...presses.get(mounted), isUnnamed });
    },
    beforeinput({ editor, event, mounted }) {
      const press = presses.get(mounted);
      const unit = /^delete(Content|Word)Backward$/.exec(event.inputType)?.[1];
      if (!press?.isUnnamed || !unit) return false;
      settle(press);
      press.isUnnamed = false;
      const { version } = editor.state;
      press.timer = setTimeout(() => {
        press.timer = undefined;
        if (editor.state.version !== version) return;
        editor.update((tx) =>
          deleteUnit(tx, -1, unit === 'Word' ? 'word' : 'character')
        );
      }, 80);
      return true;
    },
    keyup({ editor, event, mounted }) {
      const press = presses.get(mounted);
      const key = event.key?.toLowerCase();
      if (!press || (key !== 'z' && key !== 'y') || !settle(press)) {
        return false;
      }
      historyOf(editor)?.turn(key === 'y' || event.shiftKey ? 'redo' : 'undo');
      return true;
    },
  });
