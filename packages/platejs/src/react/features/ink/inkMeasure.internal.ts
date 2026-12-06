import {
  ElementApi,
  type Node,
  type NodeKey,
  type Path,
  TextApi,
} from '../../../facade';
import type { InkLine } from '../../../features/ink/lib';
import {
  INK_VOID,
  type InkBox,
  type InkLiveBlock,
  type InkText,
  inkText,
  inkWords,
} from '../../../features/ink/lib/inkMatch.internal';
import type { Editor } from '../../core';

export type InkLayerOrigin = Readonly<{
  height?: number;
  left: number;
  scaleX?: number;
  scaleY?: number;
  top: number;
  width?: number;
}>;

const parseAxisAlignedTransform = (
  transform: string | null | undefined
): Readonly<{
  axisAligned: boolean;
  scaleX: number;
  scaleY: number;
}> | null => {
  if (!transform || transform === 'none') return null;

  if (typeof globalThis.DOMMatrixReadOnly === 'function') {
    try {
      const m = new globalThis.DOMMatrixReadOnly(transform);

      if (
        !Number.isFinite(m.m11) ||
        !Number.isFinite(m.m22) ||
        Math.abs(m.m12) > 1e-6 ||
        Math.abs(m.m13) > 1e-6 ||
        Math.abs(m.m14) > 1e-6 ||
        Math.abs(m.m21) > 1e-6 ||
        Math.abs(m.m23) > 1e-6 ||
        Math.abs(m.m24) > 1e-6 ||
        Math.abs(m.m31) > 1e-6 ||
        Math.abs(m.m32) > 1e-6 ||
        Math.abs(m.m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return {
        axisAligned: true,
        scaleX: Math.abs(m.m11),
        scaleY: Math.abs(m.m22),
      };
    } catch {
      // Fall through to regex parsing when DOMMatrixReadOnly is partial.
    }
  }

  const m2d = transform.match(/^matrix\(([^)]+)\)$/);

  if (m2d) {
    const nums = m2d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));

    if (nums.length === 6 && nums.every(Number.isFinite)) {
      const [a, b, c, d] = nums as [number, number, number, number];

      if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return { axisAligned: true, scaleX: Math.abs(a), scaleY: Math.abs(d) };
    }
  }

  const scaleFn = transform.match(
    /^scale\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)$/
  );

  if (scaleFn) {
    const sx = Number.parseFloat(scaleFn[1]);
    const sy = scaleFn[2] !== undefined ? Number.parseFloat(scaleFn[2]) : sx;

    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      return { axisAligned: true, scaleX: Math.abs(sx), scaleY: Math.abs(sy) };
    }
  }

  if (/\b(?:rotate|skew|matrix)/i.test(transform)) {
    return { axisAligned: false, scaleX: 0, scaleY: 0 };
  }

  return null;
};

const parseCssZoom = (style: CSSStyleDeclaration): number => {
  const raw = (style as CSSStyleDeclaration & { zoom?: string }).zoom;

  if (!raw || raw === 'normal' || raw === '1') return 1;
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw.slice(0, -1));

    return Number.isFinite(pct) && pct > 0 ? pct / 100 : 1;
  }

  const numeric = Number.parseFloat(raw);

  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
};

/**
 * Resolve `layer`'s padding-box viewport origin, axis-aligned CSS scale, and
 * unscaled size in a single `getBoundingClientRect()` read. Returns `null`
 * under non-axis-aligned (rotated/skewed) or zero-scale transforms.
 */
export const inkLayerOriginOf = (
  layer: HTMLElement
): (InkLayerOrigin & Readonly<{ height: number; width: number }>) | null => {
  const rect = layer.getBoundingClientRect();
  const view = layer.ownerDocument.defaultView;
  let scaleX = 1;
  let scaleY = 1;
  let hasExplicitCssScale = false;

  if (view?.getComputedStyle) {
    for (let cur: Element | null = layer; cur;) {
      const style = view.getComputedStyle(cur);
      const parsed = parseAxisAlignedTransform(style.transform);

      if (parsed) {
        if (!parsed.axisAligned) return null;
        scaleX *= parsed.scaleX;
        scaleY *= parsed.scaleY;
        if (
          Math.abs(parsed.scaleX - 1) > 1e-6 ||
          Math.abs(parsed.scaleY - 1) > 1e-6
        ) {
          hasExplicitCssScale = true;
        }
      }

      const zoom = parseCssZoom(style);

      if (Math.abs(zoom - 1) > 1e-6) {
        scaleX *= zoom;
        scaleY *= zoom;
        hasExplicitCssScale = true;
      }

      const parent: ParentNode | null = cur.parentNode;

      cur =
        cur.parentElement ??
        (parent && 'host' in parent ? (parent.host as Element | null) : null);
    }
  }

  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 1e-6 ||
    scaleY <= 1e-6
  ) {
    return null;
  }

  if (!hasExplicitCssScale) {
    if (
      layer.offsetWidth > 0 &&
      Math.abs(rect.width - layer.offsetWidth) > 0.501
    ) {
      scaleX = rect.width / layer.offsetWidth;
    }
    if (
      layer.offsetHeight > 0 &&
      Math.abs(rect.height - layer.offsetHeight) > 0.501
    ) {
      scaleY = rect.height / layer.offsetHeight;
    }
    if (
      !Number.isFinite(scaleX) ||
      !Number.isFinite(scaleY) ||
      scaleX <= 1e-6 ||
      scaleY <= 1e-6
    ) {
      return null;
    }
  }

  return {
    height: rect.height / scaleY,
    left: rect.left + layer.clientLeft * scaleX,
    scaleX,
    scaleY,
    top: rect.top + layer.clientTop * scaleY,
    width: rect.width / scaleX,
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
    path: Path;
  }>;

const isInkObjectOrVoid = (
  schema: Pick<Editor['read']['schema'], 'isInline' | 'isObject' | 'isVoid'>,
  node: Node
) => !schema.isInline(node) && (schema.isVoid(node) || schema.isObject(node));

export const inkTextBlockOf = (
  schema: Editor['read']['schema'],
  node: Node
): (InkText & Readonly<{ id: string }>) | undefined =>
  ElementApi.isElement(node) &&
  typeof node.id === 'string' &&
  !isInkObjectOrVoid(schema, node) &&
  node.children.every(
    (child) => TextApi.isText(child) || schema.isInline(child)
  )
    ? { id: node.id, ...inkText(schema, node) }
    : undefined;

export const inkTextBlocks = (view: Editor): InkTextBlock[] => {
  const { schema } = view.read;

  return view.read.nodes
    .blocks({ at: [], mode: 'lowest' })
    .flatMap(([node, path]) => {
      const block = inkTextBlockOf(schema, node);

      if (!block) return [];

      const key = view.key(node);
      const element = view.api.dom.resolveDOMNode(key);

      return element ? [{ element, key, path, ...block }] : [];
    });
};

export type InkVoidBlock = Readonly<{
  element: HTMLElement;
  id: string;
  key: NodeKey;
  path: Path;
  text: '';
}>;

export const inkVoidBlockOf = (
  schema: Editor['read']['schema'],
  node: Node
): Readonly<{ id: string; text: '' }> | undefined =>
  ElementApi.isElement(node) &&
  typeof node.id === 'string' &&
  isInkObjectOrVoid(schema, node)
    ? { id: node.id, text: '' }
    : undefined;

export const inkVoidBlocks = (view: Editor): InkVoidBlock[] => {
  const { schema } = view.read;

  return view.read.nodes
    .blocks({ at: [], mode: 'lowest' })
    .flatMap(([node, path]) => {
      const block = inkVoidBlockOf(schema, node);

      if (!block) return [];

      const key = view.key(node);
      const element = view.api.dom.resolveDOMNode(key);

      return element ? [{ element, key, path, ...block }] : [];
    });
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
  element.getAttribute('data-editor-node') === 'element' &&
  element.getAttribute('data-editor-inline') === 'true' &&
  element.getAttribute('data-editor-void') === 'true';

type Piece = Element | Readonly<{ length: number; node: Text }>;

export type InkElementSpan = Readonly<{
  end: number;
  piece: Piece;
  start: number;
}>;

const piecesOf = (block: Element) => {
  const pieces: Piece[] = [];
  const rest = new Map<Element, number>();
  const visit = (node: Element, inText: boolean) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) {
        if (!inText) continue;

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
      } else if (
        !child.hasAttribute('data-editor-zero-width') &&
        child.getAttribute('contenteditable') !== 'false'
      ) {
        visit(
          child,
          inText || child.getAttribute('data-editor-node') === 'text'
        );
      }
    }
  };

  visit(block, false);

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

export const inkElementSpans = (
  element: Element,
  text: string
): readonly InkElementSpan[] | undefined => {
  const pieces = piecesOf(element);
  const rendered = pieces
    .map((piece) =>
      piece instanceof Element
        ? INK_VOID
        : piece.node.data.slice(0, piece.length)
    )
    .join('');

  if (rendered !== text) return undefined;

  const spans: InkElementSpan[] = [];

  for (const piece of pieces) {
    const start = spans.at(-1)?.end ?? 0;
    const end = start + (piece instanceof Element ? 1 : piece.length);

    if (end > start) spans.push({ end, piece, start });
  }

  return spans;
};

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

        const rect = (
          piece instanceof Element ? piece : range
        ).getBoundingClientRect();

        found = inkBoxIn(rect, client);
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
  const lines: InkLine[] = [];

  for (let first = 0; first < size;) {
    const headAt = firstRenderedOffsetFrom(first);
    let end = size;

    if (headAt < size) {
      const head = char(headAt);
      const threshold = (head?.top ?? 0) + (head?.height ?? 0) / 2;
      const below = (offset: number) => {
        const at = firstRenderedOffsetFrom(offset);

        return at < size && (char(at)?.top ?? 0) >= threshold;
      };

      end = firstRenderedOffsetFrom(
        firstOffsetBelowByHalving(headAt + 1, below)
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
      const { height, top } = lines[index];

      if (start === end) {
        const after =
          start > 0 && indexAt(start - 1) === index
            ? reader.char(start - 1)
            : undefined;
        const left = after
          ? after.left + after.width
          : (reader.char(start)?.left ?? lines[index].left);

        return { height, left, top, width: 0 };
      }
      if (indexAt(end - 1) !== index) return undefined;

      const { left, width } = reader.run(start, end);

      return { height, left, top, width };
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
