import {
  byId,
  type Editor,
  elementOf,
  historyOf,
  isElementNode,
  isTextNode,
  type NodeJSON,
  point,
  widthOf,
} from 'platejs/core';
import { mountedOf } from 'platejs/dom';
import {
  inkAdd,
  type InkBox,
  type InkBrush,
  type InkDirection,
  type InkMargin,
  type InkMarkInput,
  type InkSample,
} from 'platejs/ink';

/** A block, or some of its text. An inline void counts as one character. */
export type InkAnchorTarget =
  | Readonly<{ blockId: string; kind: 'block' }>
  | Readonly<{ blockId: string; end: number; kind: 'range'; start: number }>
  | Readonly<{
      blockId: string;
      kind: 'text';
      occurrence?: number;
      text: string;
    }>;

/** A pen sample from 0 to 1 over the width and the height of its target. */
export type InkAnchoredSample =
  | readonly [u: number, v: number]
  | readonly [u: number, v: number, pressure: number]
  | readonly [u: number, v: number, pressure: number, time: number];

type InkAnchoredMarkInput = Readonly<{
  at?: number;
  brush: InkBrush;
  direction?: InkDirection;
  history?: 'isolate' | 'merge' | 'skip';
  margin?: InkMargin;
  samples: readonly InkAnchoredSample[];
  target: InkAnchorTarget;
}>;

const INLINE_VOID = '\uFFFC';

const isBox = (box: InkBox | null): box is InkBox => box !== null;

const unionOf = (boxes: readonly InkBox[]): InkBox | null => {
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  return {
    height: Math.max(...boxes.map((box) => box.top + box.height)) - top,
    left,
    top,
    width: Math.max(...boxes.map((box) => box.left + box.width)) - left,
  };
};

/** One window box for each character of a block, and `null` for one that does not show. */
const readCharacters = (
  editor: Editor,
  node: NodeJSON,
  start: number,
  root?: string
) => {
  const mounted = mountedOf(editor);
  const { state } = editor;
  const boxes: Array<InkBox | null> = [];
  const range = document.createRange();
  let text = '';

  const take = (character: string, from: number, to: number) => {
    const isVoid = character === INLINE_VOID;
    const first = mounted?.view.toDOM(point(from, root));
    const last = isVoid ? mounted?.view.toDOM(point(to, root, -1)) : undefined;
    text += character;
    if (!first || (isVoid && !last)) {
      boxes.push(null);
      return;
    }
    range.setStart(...first);
    if (last) range.setEnd(...last);
    else range.setEnd(first[0], first[1] + 1);
    const rects = [...range.getClientRects()].filter(
      ({ height, width }) => height > 0 && width > 0
    );
    boxes.push(unionOf(rects));
  };

  const walk = (nodes: readonly NodeJSON[], at: number) => {
    let position = at;
    for (const child of nodes) {
      const end = position + widthOf(state, child);
      if (isTextNode(child)) {
        for (let i = 0; i < child.text.length; i += 1) {
          take(child.text[i], position + i, position + i + 1);
        }
      } else if (state.schema.nodes[child.type]?.void) {
        take(INLINE_VOID, position, end);
      } else {
        walk(child.children, position + 1);
      }
      position = end;
    }
  };

  if (isElementNode(node) && !state.schema.nodes[node.type]?.void) {
    walk(node.children, start);
  }
  return { boxes, text };
};

type Line = { box: InkBox | null; end: number; start: number };

const linesOf = (boxes: ReadonlyArray<InkBox | null>): readonly Line[] => {
  const lines: Line[] = [];
  for (const [at, box] of boxes.entries()) {
    const last = lines.at(-1);
    const isBelow =
      box && last?.box && box.top >= last.box.top + last.box.height / 2;
    if (!last || isBelow) {
      lines.push({ box, end: at + 1, start: at });
    } else {
      last.end = at + 1;
      last.box = unionOf([last.box, box].filter(isBox));
    }
  }
  return lines;
};

const measureBlock = (
  editor: Editor,
  blockId: string,
  container?: HTMLElement | null
) => {
  const mounted = mountedOf(editor);
  const key = byId(editor.state, blockId);
  const block = key && elementOf(editor, key);
  if (!mounted || !block) return null;

  let parent = mounted.host.parentElement;
  while (parent && !parent.querySelector('[data-ink-layer]')) {
    parent = parent.parentElement;
  }
  const within =
    container ?? parent?.querySelector<HTMLElement>('[data-ink-layer]');
  let element: HTMLElement | undefined;
  // The first place is inside the element. One without content only has the place before it.
  for (const position of [block.at + 1, block.at]) {
    const [home, offset = 0] =
      mounted.view.toDOM(point(position, block.root)) ?? [];
    let hit = mounted.closest(home?.childNodes[offset] ?? home ?? null);
    while (hit && hit[0] !== key) hit = mounted.closest(hit[1].parentNode);
    element ??= hit?.[1];
  }
  if (!within || !element) return null;

  const frame = within.getBoundingClientRect();
  const scaleX = frame.width / within.offsetWidth || 1;
  const scaleY = frame.height / within.offsetHeight || 1;
  const inContainer = ({ height, left, top, width }: InkBox): InkBox => ({
    height: height / scaleY,
    left: (left - frame.left) / scaleX,
    top: (top - frame.top) / scaleY,
    width: width / scaleX,
  });
  const inWindow = ({ height, left, top, width }: InkBox): InkBox => ({
    height: height * scaleY,
    left: frame.left + left * scaleX,
    top: frame.top + top * scaleY,
    width: width * scaleX,
  });

  const isVoid = Boolean(editor.state.schema.nodes[block.node.type]?.void);
  const inked = (isVoid && element.querySelector('[data-ink-box]')) || element;
  const box = inContainer(inked.getBoundingClientRect());
  if (box.width <= 0 || box.height <= 0) return null;

  const read = readCharacters(editor, block.node, block.start, block.root);
  const boxes = read.boxes.map((each) => each && inContainer(each));
  const lines =
    boxes.length > 0 || isVoid
      ? linesOf(boxes)
      : [{ box: { ...box, width: 0 }, end: 0, start: 0 }];
  /** The part of each line that a range takes, on the whole height of the line. */
  const partsOf = (start: number, end: number) =>
    lines.flatMap((line) => {
      const from = Math.max(start, line.start);
      const to = Math.min(end, line.end);
      const own =
        from < to ? unionOf(boxes.slice(from, to).filter(isBox)) : null;
      if (!own || !line.box) return [];
      const { height, top } = line.box;
      return [{ box: { ...own, height, top }, end: to, start: from }];
    });
  const direction: InkDirection =
    getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr';

  return { box, direction, inWindow, isVoid, lines, partsOf, text: read.text };
};

const rangeOf = (
  text: string,
  target: Exclude<InkAnchorTarget, { kind: 'block' }>
) => {
  if (target.kind === 'range') {
    const { end, start } = target;
    return start >= 0 && end > start && end <= text.length
      ? { end, start }
      : null;
  }
  const { occurrence = 0, text: wanted } = target;
  let start = wanted ? text.indexOf(wanted) : -1;
  for (let i = 0; i < occurrence && start !== -1; i += 1) {
    start = text.indexOf(wanted, start + wanted.length);
  }
  return start === -1 ? null : { end: start + wanted.length, start };
};

const locate = (
  editor: Editor,
  target: InkAnchorTarget,
  container?: HTMLElement | null
) => {
  const block = measureBlock(editor, target.blockId, container);
  if (!block) return null;
  if (target.kind === 'block') {
    return { block, box: block.box, parts: null, range: null };
  }
  const range = rangeOf(block.text, target);
  const parts = range && block.partsOf(range.start, range.end);
  const box = parts && unionOf(parts.map((part) => part.box));
  return box ? { block, box, parts, range } : null;
};

/**
 * Measures where a block or some of its text is on the page. Boxes are relative
 * to the container, which is the ink layer when omitted.
 */
export const inkMeasureAnchor = (
  editor: Editor,
  target: InkAnchorTarget,
  { container }: Readonly<{ container?: HTMLElement | null }> = {}
) => {
  const found = locate(editor, target, container);
  if (!found) return null;
  const { block, box, parts } = found;
  const inBoth = (relativeRect: InkBox) => ({
    relativeRect,
    viewportRect: block.inWindow(relativeRect),
  });
  return {
    blockBox: block.box,
    blockId: target.blockId,
    box,
    geometry: inBoth(block.box),
    isVoid: block.isVoid,
    lineBoxes: block.lines.flatMap(({ box: own, end, start }) =>
      own ? [{ ...inBoth(own), endOffset: end, startOffset: start }] : []
    ),
    /** The text range on each line that the target takes. Empty for a whole block. */
    lineRanges: parts?.map(({ end, start }) => ({ end, start })) ?? [],
    ...(parts && {
      rangeGeometry: { rects: parts.map((part) => block.inWindow(part.box)) },
    }),
    segmentBoxes: parts ? parts.map((part) => part.box) : [block.box],
  };
};

/**
 * Draws a mark on a block or some of its text, and returns its id, or `null`
 * when the target is not on the page or the document refuses the mark.
 */
export const inkAddAnchoredMark = (
  editor: Editor,
  {
    at = Date.now(),
    brush,
    direction,
    history,
    margin,
    samples,
    target,
  }: InkAnchoredMarkInput
): string | null => {
  const found = editor.readOnly ? null : locate(editor, target);
  if (!found || samples.length === 0) return null;
  const { block, box, range } = found;
  if (
    margin &&
    (block.isVoid || target.kind !== 'block' || !(margin.reach >= 0))
  ) {
    return null;
  }

  const width = margin ? margin.reach : box.width;
  const left =
    margin?.side === 'right'
      ? box.left + box.width
      : box.left - (margin?.reach ?? 0);
  const drawn: InkSample[] = [];
  for (const [i, [u, v, pressure = 0.5, time]] of samples.entries()) {
    const last = drawn.at(-1)?.[3] ?? 0;
    drawn.push([
      left + u * width,
      box.top + v * box.height,
      pressure,
      Math.round(time ?? Math.max(last, i * 16)),
    ]);
  }
  const isValid = drawn.every(
    ([x, y, pressure, time], i) =>
      [x, y, pressure, time].every(Number.isFinite) &&
      pressure >= 0 &&
      pressure <= 1 &&
      time >= (drawn[i - 1]?.[3] ?? 0)
  );
  if (!isValid) return null;

  const wordsInRange = [...block.text.matchAll(/\S+/gu)].flatMap(
    ({ 0: word, index }) => {
      const from = Math.max(index, range?.start ?? 0);
      const to = Math.min(index + word.length, range?.end ?? block.text.length);
      return from < to ? [block.partsOf(from, to)] : [];
    }
  );
  const reach = brush.size / 2;
  const isTouched = (word: InkBox) =>
    drawn.some(
      ([x, y]) =>
        x >= word.left - reach &&
        x <= word.left + word.width + reach &&
        y >= word.top - reach &&
        y <= word.top + word.height + reach
    );
  const touched = range
    ? []
    : wordsInRange.filter((parts) => parts.some((part) => isTouched(part.box)));
  const marked = margin
    ? []
    : (touched.length > 0 ? touched : wordsInRange).flat();
  const copy: InkMarkInput['blocks'][number] = {
    block: target.blockId,
    height: block.box.height,
    left: block.box.left,
    lines: block.lines.map(({ box: own, end }) => ({
      end,
      height: own?.height ?? 0,
      left: (own?.left ?? block.box.left) - block.box.left,
      top: (own?.top ?? block.box.top) - block.box.top,
      width: own?.width ?? 0,
    })),
    runs: marked.map((part) => ({
      end: part.end,
      left: part.box.left - block.box.left,
      start: part.start,
      width: part.box.width,
    })),
    text: block.text,
    top: block.box.top,
    width: block.box.width,
  };

  const isOwnStep = history === 'isolate';
  if (isOwnStep) historyOf(editor)?.boundary();
  const result = editor.updateResult(
    (tx) =>
      inkAdd(tx, {
        at,
        blocks: [copy],
        brush,
        direction: direction ?? block.direction,
        ...(margin && { margin }),
        samples: drawn,
      }),
    {
      ...(history === 'skip' && { save: false }),
      ...(history === 'merge' && { merge: true }),
    }
  );
  if (isOwnStep) historyOf(editor)?.boundary();
  return result.status === 'committed' ? result.value : null;
};
