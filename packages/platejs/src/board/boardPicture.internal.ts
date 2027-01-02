import type { Editor, Plugin } from '../core';
import type { BoardArrowEnds } from './boardArrow.internal';

/** How `exportPicture` draws the board. */
export type BoardPictureOptions = Readonly<{
  /** `png` draws pixels, and `svg` keeps the shapes as markup. */
  format: 'png' | 'svg';
  /**
   * Shape and content plugins supported in the picture. The SVG renderer
   * uses their schemas and draws portable shapes and text. It reads the
   * selection before waiting for a kit loaded by dynamic import. The kit can
   * bring `BoardExportPlugin` when the editor does not have it.
   */
  kit: Promise<readonly Plugin[]> | readonly Plugin[];
}>;

/**
 * Something the picture shows differently from the board. `content-undrawn`
 * means some content fell back to plain text, `downscaled` that the
 * PNG is the SVG drawn at less than twice its size, and `font-missing` that a
 * font the text uses could not be read. `image-unreadable` means an image in
 * `shapeId` could not be read and draws as a gray box, or stays a web link in
 * an SVG, and `shape-undrawn` that the kit draws no shape for `shapeId`, so a
 * gray box stands in for it.
 */
export type BoardPictureWarning =
  | Readonly<{ code: 'content-undrawn' | 'downscaled' | 'font-missing' }>
  | Readonly<{ code: 'image-unreadable' | 'shape-undrawn'; shapeId: string }>;

/** A picture of the board, with its size in pixels and what it could not show. */
export type BoardPicture = Readonly<{
  blob: Blob;
  height: number;
  warnings: readonly BoardPictureWarning[];
  width: number;
}>;

/** The shapes to draw, in stacking order, and the mounted board surface that shows them. */
export type BoardPictureSource = Readonly<{
  editor: Editor;
  host: Element;
  ids: readonly string[];
  root: string;
}>;

/** Draws a board as a picture. The view calls it through the `board.exportPicture` contribution. */
export type DrawBoardPicture = (
  source: BoardPictureSource,
  options: Readonly<{
    format: BoardPictureOptions['format'];
    kit: readonly Plugin[];
  }>
) => Promise<BoardPicture | null>;

export const BOARD_OFF_PAGE = 'The board is no longer mounted.';

export const endTransform = ({ end, start }: BoardArrowEnds) =>
  `translate(${end.x} ${end.y}) rotate(${(Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI})`;

export const svgNode =
  (doc: Document) =>
  <K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string | number | undefined>
  ) => {
    const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value !== undefined) element.setAttribute(name, String(value));
    }
    return element;
  };
