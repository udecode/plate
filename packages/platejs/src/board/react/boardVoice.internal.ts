import type {
  BoardArrowAnchor,
  BoardArrowSide,
  BoardMemberEntry,
  BoardPlace,
} from '..';
import {
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
} from '../../core';
import { collectNodeText } from '../boardGeometry.internal';
import type { BoardIndex, BoardShapeLayout } from '../boardIndex.internal';
import { boardTypesOf } from '../boardTypes.internal';
import type { BoardCorner } from '../lib/boardBounds.internal';
import type { BoardTool } from './boardViewTypes.internal';
import { sharedBoardElement } from './boardWindow.internal';

const liveRegions =
  /*#__PURE__*/
  sharedBoardElement((doc: Document) => {
    const el = doc.createElement('div');
    el.dataset.boardLive = '';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.style.cssText =
      'border:0;clip-path:inset(50%);height:1px;left:0;margin:-1px;overflow:hidden;padding:0;position:fixed;top:0;white-space:nowrap;width:1px';
    doc.body.append(el);
    return el;
  });
export const mountBoardLiveRegion = liveRegions.mount;
const announceBoardMessage = (host: HTMLElement, text: string): void => {
  const region = liveRegions.get(host.ownerDocument);
  if (!region) return;
  // Clear first if identical so screen readers and MutationObservers observe repeated utterances.
  if (region.textContent === text) region.textContent = '';
  region.textContent = text;
};

/**
 * A board shape as the board's words describe it. `kind` comes from the
 * shape's type, and any shape type the board does not ship reads `shape`.
 * `text` is the shape's top-level blocks' text joined with a space, a frame's
 * name, or an image shape's caption or trimmed `alt` text. An arrow's `ends`
 * describe the shapes its two ends attach to, or `null` for a free end.
 */
export type BoardShapeDescription =
  | Readonly<{
      kind: 'arrow';
      text: string;
      ends: Readonly<{
        start: BoardShapeDescription | null;
        end: BoardShapeDescription | null;
      }>;
    }>
  | Readonly<{
      kind: 'frame' | 'geo' | 'image' | 'note' | 'shape' | 'stroke' | 'text';
      text: string;
    }>;

/**
 * Where picking stands when the board says `pick` or `picking`: whether the
 * shape under the cursor is `selected`, how many shapes are selected
 * (`count`), and that shape's 1-based `position` in stored order among the
 * board's `total` shapes.
 */
export type BoardPickState = Readonly<{
  count: number;
  position: number;
  selected: boolean;
  total: number;
}>;

/**
 * Every word a board says. The view whose surface holds focus puts one
 * message per action into the editor's status region, read from the latest
 * `messages` it rendered with. A member that returns an empty string says
 * nothing.
 */
export type BoardMessages = Readonly<{
  aim: (
    shape: BoardShapeDescription,
    at: Readonly<{
      anchor: Readonly<{ across: number; down: number }>;
      position: number;
      side: BoardArrowSide;
      total: number;
    }>
  ) => string;
  connecting: (from: BoardShapeDescription | null) => string;
  free: (place: BoardPlace, end: Readonly<{ side: BoardArrowSide }>) => string;
  label: string;
  instructions: string;
  pick: (shape: BoardShapeDescription, state: BoardPickState) => string;
  picking: (shape: BoardShapeDescription, state: BoardPickState) => string;
  shape: (
    shape: BoardShapeDescription,
    at: Readonly<{ position: number; total: number }>
  ) => string;
  shapes: (count: number) => string;
  starting: (
    place: BoardPlace,
    start: Readonly<{ from: BoardShapeDescription | null }>
  ) => string;
  tool: (tool: BoardTool) => string;
  toolLock: (locked: boolean) => string;
  zoom: (percent: number) => string;
  removed: (count: number) => string;
  resize: (size: ResizeSize) => string;
  resizing: (shape: BoardShapeDescription, size: ResizeSize) => string;
}>;

type ResizeSize = Readonly<{
  corner: BoardCorner;
  height: number;
  width: number;
}>;

type Announcement = (words: BoardMessages) => string;
const textOf = (
  node: ElementNode,
  frameType: string | undefined,
  imageType: string | undefined
) => {
  if (node.type === frameType) {
    return typeof node.name === 'string' ? node.name : '';
  }

  const text = node.children
    .map((child) => collectNodeText(child))
    .filter(Boolean)
    .join(' ');

  if (node.type === imageType) {
    const caption = text.trim();

    if (caption) return caption;

    const [child] = node.children;

    return isElementNode(child) && typeof child.alt === 'string'
      ? child.alt.trim()
      : '';
  }

  return text;
};

export const activeElementOf = (host: HTMLElement) =>
  (host.getRootNode() as Document | ShadowRoot).activeElement;

const inWholeUnits = ({ corner, height, width }: ResizeSize) => ({
  corner,
  height: Math.round(height),
  width: Math.round(width),
});

const sameKeys = (a: readonly NodeKey[], b: readonly NodeKey[]) =>
  a.length === b.length && a.every((key, at) => key === b[at]);

export const createBoardVoice = ({
  editing,
  editor,
  index,
  messages,
  selectedShapes,
  surface,
}: Readonly<{
  editing: () => boolean;
  editor: Editor;
  index: BoardIndex;
  messages: () => BoardMessages;
  selectedShapes: () => readonly BoardShapeLayout[];
  surface: () => HTMLElement | null;
}>) => {
  let owed: Announcement | null = null;
  let pending: Announcement | null = null;
  let selection: readonly NodeKey[] = [];
  const types = boardTypesOf(editor);

  const kinds = ['frame', 'geo', 'image', 'note', 'stroke', 'text'] as const;
  const kindOf = (type: string) =>
    kinds.find((kind) => types[kind]() === type) ?? 'shape';
  const describe = (
    entry: BoardMemberEntry,
    entries: readonly BoardMemberEntry[]
  ): BoardShapeDescription => {
    const text = textOf(entry.node, types.frame(), types.image());

    if (entry.kind !== 'arrow') {
      return { kind: kindOf(entry.node.type), text };
    }

    const endOf = (side: 'end' | 'start') => {
      const shape = index.drawnTo(entry[side]);
      const key = shape === undefined ? undefined : index.byId(shape)?.key;
      const target =
        key === undefined ? undefined : entries[index.position(key)];
      return target ? describe(target, entries) : null;
    };

    return {
      ends: { end: endOf('end'), start: endOf('start') },
      kind: 'arrow',
      text,
    };
  };

  const shapeWords = (
    key: NodeKey | undefined,
    say: BoardMessages['shape']
  ): string => {
    index.update();
    const entries = index.entries();
    const at = key === undefined ? -1 : index.position(key);

    return at === -1
      ? ''
      : say(describe(entries[at], entries), {
          position: at + 1,
          total: entries.length,
        });
  };

  const selected: Announcement = (words) => {
    const current = selectedShapes();
    return current.length > 1
      ? words.shapes(current.length)
      : shapeWords(current[0]?.key, words.shape);
  };
  const repeat: Announcement = (words) =>
    !selectedShapes().length && !editing() ? words.shapes(0) : selected(words);
  const flush = () => {
    const read = pending;
    pending = null;
    const host = surface();
    if (!read || !host?.contains(activeElementOf(host))) return;
    const text = read(messages());
    if (text) announceBoardMessage(host, text);
  };
  const say = (read: Announcement) => {
    if (!pending) queueMicrotask(flush);
    if (read !== selected || pending !== repeat) pending = read;
  };
  const pick = (kind: 'pick' | 'picking') => (key: NodeKey) =>
    say((words) => {
      const shapes = selectedShapes();
      return shapeWords(key, (shape, at) =>
        words[kind](shape, {
          ...at,
          count: shapes.length,
          selected: shapes.some((item) => item.key === key),
        })
      );
    });
  return {
    aim: (key: NodeKey, [x, y]: BoardArrowAnchor, side: BoardArrowSide) =>
      say((words) =>
        shapeWords(key, (shape, at) =>
          words.aim(shape, {
            ...at,
            side,
            anchor: { across: Math.round(x * 100), down: Math.round(y * 100) },
          })
        )
      ),
    connecting: (key: NodeKey | null) =>
      say((words) =>
        key === null
          ? words.connecting(null)
          : shapeWords(key, words.connecting)
      ),
    free: ({ x, y }: BoardPlace, side: BoardArrowSide) =>
      say((words) =>
        words.free({ x: Math.round(x), y: Math.round(y) }, { side })
      ),
    hold: (owesSelection = false) => {
      owed = owesSelection ? selected : pending;
      pending = null;
    },
    release: () => {
      if (owed) say(owed);
      owed = null;
    },
    pick: pick('pick'),
    picking: pick('picking'),
    quiet: () => say(() => ''),
    removed: (count: number) =>
      say((words) => (count > 0 ? words.removed(count) : '')),
    repeatSelection: () => say(repeat),
    resize: (size: ResizeSize) =>
      say((words) => words.resize(inWholeUnits(size))),
    resizing: (key: NodeKey, size: ResizeSize) =>
      say((words) =>
        shapeWords(key, (shape) => words.resizing(shape, inWholeUnits(size)))
      ),
    sayShape: (key: NodeKey) => say((words) => shapeWords(key, words.shape)),
    starting: (at: BoardPlace, key: NodeKey | null) =>
      say((words) =>
        key === null
          ? words.starting(at, { from: null })
          : shapeWords(key, (from) => words.starting(at, { from }))
      ),
    selectionChanged: () => {
      const next = selectedShapes().map(({ key }) => key);
      if (sameKeys(next, selection)) return;
      selection = next;
      owed = null;
      say(selected);
    },
    tool: (tool: BoardTool) => say((words) => words.tool(tool)),
    toolLock: (locked: boolean) => say((words) => words.toolLock(locked)),
    zoom: (percent: number) => say((words) => words.zoom(percent)),
  };
};
export type BoardVoice = ReturnType<typeof createBoardVoice>;
