import type { InkLine } from '..';
import {
  type Editor,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  span as docSpan,
} from '../../core';
import {
  INK_VOID,
  type InkBox,
  type InkLiveBlock,
  type InkText,
  inkText,
  inkWords,
} from '../lib/inkMatch.internal';
import {
  type InkPath,
  type InkSchemaLike,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
} from '../lib/inkRecords.internal';
import {
  readContainerFrameWithScale,
  resolveInkDOMNode,
} from './inkLayerHost.internal';

export const directionOf = (element: Element): 'ltr' | 'rtl' =>
  element.ownerDocument.defaultView?.getComputedStyle(element).direction ===
  'rtl'
    ? 'rtl'
    : 'ltr';

export type InkLayerOrigin = Readonly<{
  height?: number;
  left: number;
  scaleX?: number;
  scaleY?: number;
  top: number;
  width?: number;
}>;

/**
 * Resolve `layer`'s padding-box viewport origin, axis-aligned CSS scale, and
 * unscaled size in a single `getBoundingClientRect()` read via the shared
 * `readContainerFrame`. Returns `null` under non-axis-aligned or zero-scale transforms.
 */
export const inkLayerOriginOf = (
  layer: HTMLElement
): (InkLayerOrigin & Readonly<{ height: number; width: number }>) | null => {
  const frame = readContainerFrameWithScale(layer);

  if (!frame) return null;

  return {
    height: frame.height,
    left: frame.left,
    scaleX: frame.scaleX,
    scaleY: frame.scaleY,
    top: frame.top,
    width: frame.width,
  };
};

export const inkPointIn = (
  clientX: number,
  clientY: number,
  origin: InkLayerOrigin
): readonly [x: number, y: number] => [
  (clientX - origin.left) / (origin.scaleX ?? 1),
  (clientY - origin.top) / (origin.scaleY ?? 1),
];

export const inkToViewportY = (
  localY: number,
  origin: InkLayerOrigin
): number => origin.top + localY * (origin.scaleY ?? 1);

export type InkMeasuredBlock = InkLiveBlock &
  Readonly<{
    lines: readonly InkLine[];
    movedTo: (box: InkBox, origin: InkLayerOrigin) => InkMeasuredBlock;
  }>;

export type InkBand = Readonly<{ from: number; to: number }>;

export type InkTextBlock = InkText &
  Readonly<{
    element: HTMLElement;
    id: string;
    key: NodeKey;
    path: InkPath;
  }>;

const isInkObjectOrVoid = (schema: InkSchemaLike, node: NodeJSON) =>
  !schemaIsInline(schema, node) &&
  (schemaIsVoid(schema, node) || schemaIsObject(schema, node));

export const inkTextBlockOf = (
  schema: Editor['state']['schema'],
  node: NodeJSON
): (InkText & Readonly<{ id: string }>) | undefined =>
  isElementNode(node) &&
  typeof node.id === 'string' &&
  !isInkObjectOrVoid(schema, node) &&
  node.children.every(
    (child) => isTextNode(child) || schemaIsInline(schema, child)
  )
    ? { id: node.id, ...inkText(schema, node) }
    : undefined;

export const inkTextBlocks = (view: Editor): InkTextBlock[] => {
  const { doc, schema } = view.state;
  const out: InkTextBlock[] = [];

  for (const [key, at, node] of doc.nodes(docSpan(0, doc.size()))) {
    const block = inkTextBlockOf(schema, node);

    if (!block) continue;

    const path = doc.path(at)?.path ?? [];
    const element = resolveInkDOMNode(view, key, path);

    if (element) out.push({ element, key, path, ...block });
  }

  return out;
};

export type InkVoidBlock = Readonly<{
  element: HTMLElement;
  id: string;
  key: NodeKey;
  path: InkPath;
  text: '';
  voids?: string;
}>;

export const inkVoidBlockOf = (
  schema: Editor['state']['schema'],
  node: NodeJSON
): Readonly<{ id: string; text: ''; voids?: string }> | undefined => {
  if (
    !isElementNode(node) ||
    typeof node.id !== 'string' ||
    !isInkObjectOrVoid(schema, node)
  ) {
    return undefined;
  }

  const { voids } = inkText(schema, node);

  return voids === undefined
    ? { id: node.id, text: '' }
    : { id: node.id, text: '', voids };
};

export const inkVoidBlocks = (view: Editor): InkVoidBlock[] => {
  const { doc, schema } = view.state;
  const out: InkVoidBlock[] = [];

  for (const [key, at, node] of doc.nodes(docSpan(0, doc.size()))) {
    const block = inkVoidBlockOf(schema, node);

    if (!block) continue;

    const path = doc.path(at)?.path ?? [];
    const element = resolveInkDOMNode(view, key, path);

    if (element) out.push({ element, key, path, ...block });
  }

  return out;
};

export const inkVoidBoxOf = (
  element: Element,
  origin: InkLayerOrigin
): InkBox | undefined => {
  const target = element.querySelector('[data-ink-box]') ?? element;
  const box = inkBoxOf(target, origin);

  return box.width > 0 && box.height > 0 ? box : undefined;
};

export const inkBoxIn = (
  rect: DOMRectReadOnly,
  origin: InkLayerOrigin
): InkBox => {
  const sx = origin.scaleX ?? 1;
  const sy = origin.scaleY ?? 1;

  return {
    height: rect.height / sy,
    left: (rect.left - origin.left) / sx,
    top: (rect.top - origin.top) / sy,
    width: rect.width / sx,
  };
};

export const inkBoxOf = (element: Element, origin: InkLayerOrigin) =>
  inkBoxIn(element.getBoundingClientRect(), origin);

/** Below one layout unit in every engine (1/64px, and 1/60px in Firefox), above float drift. */
export const INK_MOVE_TOLERANCE = 0.01;

export const sameInkBox = (a: InkBox, b: InkBox) =>
  Math.abs(a.left - b.left) <= INK_MOVE_TOLERANCE &&
  Math.abs(a.top - b.top) <= INK_MOVE_TOLERANCE &&
  Math.abs(a.width - b.width) <= INK_MOVE_TOLERANCE &&
  Math.abs(a.height - b.height) <= INK_MOVE_TOLERANCE;

const isInlineVoid = (element: Element) =>
  element.getAttribute('data-editor-void') === 'true' &&
  (element.getAttribute('data-editor-node') === 'element' ||
    element.getAttribute('data-editor-widget') === 'element') &&
  (element.getAttribute('data-editor-inline') === 'true' ||
    element.parentElement?.closest('[data-editor-node="element"]') !== null);

const isWidgetContent = (child: Element) =>
  child.getAttribute('data-widget-content') === 'true';

const isWidgetHost = (child: Element) =>
  child.hasAttribute('data-widget-key') ||
  child.getAttribute('data-editor-widget') === 'element';

const isNonTextChrome = (child: Element) =>
  !isWidgetContent(child) &&
  (child.hasAttribute('data-editor-zero-width') ||
    child.getAttribute('contenteditable') === 'false' ||
    child.hasAttribute('data-foreign-surface') ||
    child.hasAttribute('data-editor-placeholder') ||
    child.hasAttribute('data-editor-decoration-widget') ||
    child.hasAttribute('data-editor-decoration-replace'));

const collectOwnedWidgetContents = (portal: Element, out: Element[]): void => {
  for (const child of portal.children) {
    if (isWidgetContent(child)) {
      out.push(child);
      continue;
    }
    if (isWidgetHost(child) || child.hasAttribute('data-editor-root')) {
      continue;
    }
    collectOwnedWidgetContents(child, out);
  }
};

type Piece = Element | Readonly<{ length: number; node: Text }>;

export type InkElementSpan = Readonly<{
  end: number;
  piece: Piece;
  start: number;
}>;

const piecesOf = (block: Element, strictTextHost: boolean) => {
  const pieces: Piece[] = [];
  const rest = new Map<Element, number>();
  const visit = (node: Element, inText: boolean) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) {
        if (strictTextHost && !inText) continue;

        const owner = node.closest('[data-editor-length]');
        const left =
          owner === null
            ? child.length
            : (rest.get(owner) ??
              Number(owner.getAttribute('data-editor-length')));
        const length = Math.min(child.length, left);

        if (owner) rest.set(owner, left - length);
        pieces.push({ length, node: child });
      } else if (!(child instanceof Element)) {
        continue;
      } else if (isInlineVoid(child)) {
        pieces.push(child);
      } else if (child.hasAttribute('data-widget-portal')) {
        const contents: Element[] = [];

        collectOwnedWidgetContents(child, contents);
        for (const content of contents) {
          visit(content, inText);
        }
      } else if (!isNonTextChrome(child)) {
        visit(
          child,
          inText || child.getAttribute('data-editor-node') === 'text'
        );
      }
    }
  };

  visit(block, !strictTextHost);

  return pieces;
};

const union = (boxes: readonly InkBox[]): InkBox => {
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));

  return {
    height: Math.max(...boxes.map((box) => box.top + box.height)) - top,
    left,
    top,
    width: Math.max(...boxes.map((box) => box.left + box.width)) - left,
  };
};

const buildSpansIfMatch = (
  pieces: readonly Piece[],
  text: string
): readonly InkElementSpan[] | undefined => {
  const rendered = pieces
    .map((piece) =>
      piece instanceof Element
        ? INK_VOID
        : piece.node.data.slice(0, piece.length)
    )
    .join('');

  if (rendered !== text) {
    const tail = pieces.at(-1);
    if (
      !text.endsWith('\n') ||
      rendered !== `${text}\n` ||
      !tail ||
      tail instanceof Element
    ) {
      return undefined;
    }
    return buildSpansIfMatch(
      [...pieces.slice(0, -1), { ...tail, length: tail.length - 1 }],
      text
    );
  }

  const spans: InkElementSpan[] = [];

  for (const piece of pieces) {
    const start = spans.at(-1)?.end ?? 0;
    const end = start + (piece instanceof Element ? 1 : piece.length);

    if (end > start) spans.push({ end, piece, start });
  }

  return spans;
};

export const inkElementSpans = (
  element: Element,
  text: string
): readonly InkElementSpan[] | undefined =>
  buildSpansIfMatch(piecesOf(element, false), text) ??
  buildSpansIfMatch(piecesOf(element, true), text);

export const measureInkBlock = (
  element: Element,
  text: string,
  origin: InkLayerOrigin
): InkMeasuredBlock | undefined => {
  const spans = inkElementSpans(element, text);

  if (!spans) return undefined;

  const range = element.ownerDocument.createRange();
  const blockBoxesBySpanRange = new Map<string, InkBox>();
  const readerAt = (client: InkLayerOrigin) => {
    const spanBox = (
      span: (typeof spans)[number],
      from: number,
      to: number
    ) => {
      const key = `${from}:${to}`;
      let found = blockBoxesBySpanRange.get(key);

      if (!found) {
        const { piece } = span;

        if (!(piece instanceof Element)) {
          range.setStart(piece.node, from - span.start);
          range.setEnd(piece.node, to - span.start);
        }

        if (piece instanceof Element) {
          found = inkBoxIn(piece.getBoundingClientRect(), client);
        } else {
          const clientRects = Array.from(range.getClientRects?.() ?? []).filter(
            (candidate) => candidate.width > 0 || candidate.height > 0
          );

          const rawRect =
            clientRects.length === 0 ? range.getBoundingClientRect() : null;

          found =
            clientRects.length > 0
              ? union(
                  clientRects.map((candidate) => inkBoxIn(candidate, client))
                )
              : rawRect && rawRect.width === 0 && rawRect.height === 0
                ? { height: 0, left: 0, top: 0, width: 0 }
                : inkBoxIn(rawRect ?? range.getBoundingClientRect(), client);
        }
        blockBoxesBySpanRange.set(key, found);
      }

      return found;
    };

    return {
      char: (at: number) => {
        const span = spans.find((each) => at < each.end);

        return span ? spanBox(span, at, at + 1) : undefined;
      },
      run: (start: number, end: number) =>
        union(
          spans
            .filter((span) => span.start < end && span.end > start)
            .map((span) =>
              spanBox(
                span,
                Math.max(start, span.start),
                Math.min(end, span.end)
              )
            )
        ),
    };
  };
  const sx = origin.scaleX ?? 1;
  const sy = origin.scaleY ?? 1;
  const rect = element.getBoundingClientRect();
  const box = inkBoxIn(rect, origin);
  const blockClient: InkLayerOrigin = {
    left: rect.left,
    scaleX: sx,
    scaleY: sy,
    top: rect.top,
  };
  const { char, run } = readerAt(blockClient);
  const size = text.length;
  const firstRenderedOffsetFrom = (offset: number) => {
    let at = offset;

    while (at < size) {
      const { height = 0, width = 0 } = char(at) ?? {};

      if (height > 0 || width > 0) break;
      at += 1;
    }

    return at;
  };
  const firstOffsetBelowByHalving = (
    from: number,
    isBelow: (offset: number) => boolean
  ) => {
    let low = from;
    let high = size;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (isBelow(middle)) high = middle;
      else low = middle + 1;
    }

    return low;
  };
  const computed = element.ownerDocument.defaultView?.getComputedStyle(element);
  const writingMode = computed?.writingMode ?? '';
  const vertical =
    writingMode.startsWith('vertical') || writingMode.startsWith('sideways');
  const verticalRl =
    writingMode === 'vertical-rl' || writingMode === 'sideways-rl';
  const rtlBlock = computed?.direction === 'rtl';
  const lines: InkLine[] = [];

  for (let first = 0; first < size;) {
    const headAt = firstRenderedOffsetFrom(first);
    let end = size;

    if (headAt < size) {
      const head = char(headAt);
      const nextLine = vertical
        ? verticalRl
          ? (offset: number) => {
              const at = firstRenderedOffsetFrom(offset);
              const boxAt = at < size ? char(at) : undefined;

              return (
                boxAt !== undefined &&
                boxAt.left + boxAt.width <=
                  (head?.left ?? 0) + (head?.width ?? 0) / 2
              );
            }
          : (offset: number) => {
              const at = firstRenderedOffsetFrom(offset);
              const boxAt = at < size ? char(at) : undefined;

              return (
                boxAt !== undefined &&
                boxAt.left >= (head?.left ?? 0) + (head?.width ?? 0) / 2
              );
            }
        : (offset: number) => {
            const at = firstRenderedOffsetFrom(offset);

            return (
              at < size &&
              (char(at)?.top ?? 0) >= (head?.top ?? 0) + (head?.height ?? 0) / 2
            );
          };

      end = firstRenderedOffsetFrom(
        firstOffsetBelowByHalving(headAt + 1, nextLine)
      );
    }
    lines.push({ end, ...run(first, end) });
    first = end;
  }
  if (size === 0) {
    const caret = element.querySelector('[data-editor-node="text"]');

    lines.push({
      end: 0,
      ...(caret
        ? inkBoxIn(caret.getBoundingClientRect(), blockClient)
        : { ...box, left: 0, top: 0 }),
      width: 0,
    });
  }

  const indexAt = (offset: number) => {
    if (offset >= size) return lines.length - 1;

    let low = 0;
    let high = lines.length - 1;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (offset < lines[middle].end) high = middle;
      else low = middle + 1;
    }

    return low;
  };

  const blockAt = (
    where: InkBox,
    reader: ReturnType<typeof readerAt>
  ): InkMeasuredBlock => ({
    box: where,
    line: (offset) => lines[indexAt(offset)],
    lines,
    movedTo: (next, layer) => {
      const lx = layer.scaleX ?? 1;
      const ly = layer.scaleY ?? 1;

      return blockAt(
        next,
        readerAt({
          left: layer.left + next.left * lx,
          scaleX: lx,
          scaleY: ly,
          top: layer.top + next.top * ly,
        })
      );
    },
    measure: (start, end) => {
      const index = indexAt(start);
      const { height, left: lineLeft, top, width: lineWidth } = lines[index];

      if (start === end) {
        const after =
          start > 0 && indexAt(start - 1) === index
            ? reader.char(start - 1)
            : undefined;

        if (vertical) {
          const caretTop = after
            ? after.top + after.height
            : (reader.char(start)?.top ?? top);

          return { height: 0, left: lineLeft, top: caretTop, width: lineWidth };
        }

        const before =
          start < size && indexAt(start) === index
            ? reader.char(start)
            : undefined;
        const left = after
          ? rtlBlock && before && before.left < after.left
            ? after.left
            : after.left + after.width
          : (before?.left ?? lineLeft);

        return { height, left, top, width: 0 };
      }
      if (indexAt(end - 1) !== index) return undefined;

      const measured = reader.run(start, end);

      if (vertical) {
        return {
          height: measured.height,
          left: lineLeft,
          top: measured.top,
          width: lineWidth,
        };
      }

      return { height, left: measured.left, top, width: measured.width };
    },
    text,
  });

  return blockAt(box, { char, run });
};

export const inkWordBoxes = (
  live: InkMeasuredBlock,
  band?: InkBand
): InkBox[] => {
  const lines = live.lines.flatMap((line, index) => {
    const top = live.box.top + line.top;

    return band && (top > band.to || top + line.height < band.from)
      ? []
      : [{ end: line.end, start: index === 0 ? 0 : live.lines[index - 1].end }];
  });

  return inkWords(live.text).flatMap(([start, end]) =>
    lines.flatMap((line) => {
      const from = Math.max(start, line.start);
      const to = Math.min(end, line.end);
      const box = from < to ? live.measure(from, to) : undefined;

      return box
        ? [
            {
              ...box,
              left: live.box.left + box.left,
              top: live.box.top + box.top,
            },
          ]
        : [];
    })
  );
};

export const sameInkLayout = (
  a: InkMeasuredBlock,
  b: InkMeasuredBlock | undefined
) => {
  if (
    !b ||
    !sameInkBox(a.box, b.box) ||
    a.lines.length !== b.lines.length ||
    a.lines.some(
      (line, index) =>
        line.end !== b.lines[index].end || !sameInkBox(line, b.lines[index])
    )
  ) {
    return false;
  }

  const before = inkWordBoxes(a);
  const after = inkWordBoxes(b);

  return (
    before.length === after.length &&
    before.every((box, index) => sameInkBox(box, after[index]))
  );
};

export const normalizeRulerAngle = (raw: number): number => {
  if (!Number.isFinite(raw)) return 0;

  let deg = ((((raw + 180) % 360) + 360) % 360) - 180;

  if (deg === -180) deg = 180;

  return Math.round(deg * 10) / 10;
};
