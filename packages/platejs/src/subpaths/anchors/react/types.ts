import type { RefObject } from 'react';

import type { Range, NodeKey, Path, TextQuoteAnchor } from '../../../core';
import type { ViewportRect } from '../../../dom/geometry';
import type { Editor } from '../../../react/types';

/** Measured bounding rect, clip bounds, scale, and padding origin for an anchored node. */
export interface AnchorGeometry extends ViewportRect {
  readonly boundingRect: ViewportRect;
  readonly clipRect?: ViewportRect | null;
  readonly containerScaleX?: number | null;
  readonly containerScaleY?: number | null;
  readonly estimated?: boolean;
  readonly focusRect?: ViewportRect | null;
  readonly layoutRect?: ViewportRect | null;
  readonly paddingOriginLeft?: number;
  readonly paddingOriginTop: number;
  readonly rects: readonly ViewportRect[];
  readonly relativeRect: ViewportRect | null;
  readonly relativeRects: readonly ViewportRect[] | null;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scrollLeft?: number;
  readonly scrollTop?: number;
  readonly viewportRect: ViewportRect;
  readonly visible: boolean;
  readonly visibleRect?: ViewportRect | null;
  readonly visibleRects?: readonly ViewportRect[];
}

/** Bounding box, focus caret rect, and line rects measured for a DOM range. */
export interface RangeRects {
  readonly boundingRect: ViewportRect;
  readonly focusRect: ViewportRect | null;
  readonly rects: readonly ViewportRect[];
}

/** Measured range rectangles paired with container clip bounds and visible subset. */
export interface RangeGeometry extends RangeRects {
  readonly clipRect: ViewportRect | null;
  readonly visible: RangeRects | null;
}

/** Resolution status indicating whether a range anchor matched exact, fuzzy, or detached. */
export type RangeAnchorStatus = 'detached' | 'exact' | 'fuzzy';

/** Anchor geometry extended with per-line range rects, relative rects, and resolved Range. */
export interface RangeAnchorGeometry extends AnchorGeometry {
  readonly clipRect: ViewportRect | null;
  readonly containerScaleX: number | null;
  readonly containerScaleY: number | null;
  readonly estimated: boolean;
  readonly focusRect: ViewportRect | null;
  readonly rects: readonly ViewportRect[];
  readonly relativeRect: ViewportRect | null;
  readonly relativeRects: readonly ViewportRect[] | null;
  readonly resolvedRange: Range;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly status: RangeAnchorStatus;
  readonly viewportRect: ViewportRect;
  readonly visible: boolean;
  readonly visibleRect: ViewportRect | null;
  readonly visibleRects: readonly ViewportRect[];
}

/** Measured single visual line box with character offsets and viewport coordinates. */
export interface LineBox {
  readonly endOffset: number;
  readonly index: number;
  readonly relativeRect: ViewportRect | null;
  readonly startOffset: number;
  readonly viewportRect: ViewportRect;
}

/** Block geometry, text content, and measured visual line boxes for a block target. */
export interface LineBoxAnchors {
  readonly blockGeometry: AnchorGeometry;
  readonly lines: readonly LineBox[];
  readonly text: string;
}

/** Target descriptor accepted by line-box measurement hooks and functions. */
export type LineBoxAnchorTarget =
  | { readonly id: string; readonly kind: 'node-id'; readonly root?: string }
  | { readonly key: NodeKey; readonly kind: 'node-key'; readonly root?: string }
  | { readonly kind: 'node-path'; readonly path: Path; readonly root?: string }
  | { readonly kind: 'path'; readonly path: Path; readonly root?: string }
  | { readonly element: HTMLElement | null; readonly kind: 'element' }
  | HTMLElement
  | globalThis.Range
  | RefObject<HTMLElement | null>
  | string;

/** Target descriptor accepted by anchor geometry hooks and frame subscribers. */
export type NodeAnchorTarget =
  | LineBoxAnchorTarget
  | { readonly id: string; readonly kind: 'named' };

/** Horizontal and vertical pixel deltas relative to a text anchor. */
export interface RelativeAnchorOffset {
  readonly dx: number;
  readonly dy: number;
  readonly textAnchor: unknown;
}

/** Options supplying container, editable ref, editor, and epsilon for geometry hooks. */
export interface UseAnchorGeometryOptions {
  readonly containerRef?: RefObject<HTMLElement | null>;
  readonly editableRef?: RefObject<HTMLElement | null>;
  readonly editor?: Editor | null;
  readonly epsilon?: number;
  readonly [key: string]: unknown;
}

/** Target descriptor resolving a model range, anchor, or text quote for geometry measurement. */
export type RangeAnchorTarget =
  | Readonly<{ kind: 'range'; range: Range; root?: string }>
  | Readonly<{
      anchor: {
        readonly resolve: (editor?: any) => Range | null;
        readonly root?: string;
      };
      kind: 'anchor';
    }>
  | Readonly<{
      kind: 'quote';
      maxErrorRatio?: number;
      quote: TextQuoteAnchor;
      root?: string;
    }>
  | Readonly<{
      readonly kind?: string;
      readonly range?: Range;
      readonly root?: string;
      readonly [key: string]: unknown;
    }>;
