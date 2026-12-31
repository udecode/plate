import type { Editor } from '../core/editor';
import { facet } from '../core/facet';
import { gridFacet } from '../core/facets';
import { ends, span, widthOf } from '../core/read';
import type { Anchor, Doc, Json, Point, Span } from '../core/types';
import { userOf } from './writer';

/** Another open copy of the document. A user with two tabs has two. */
export interface SyncPeer {
  readonly writer: string;
  readonly user: string;
  /** What `syncSetPresence` sent there. Anybody in the room can send anything, so check it before use. */
  readonly data: Json;
}
/** What somebody else has selected, in the document that an editor shows. */
export interface PeerSelection {
  /** One range for text, and one for each selected element or cell. */
  readonly ranges: readonly Span[];
  /** Null when whole elements are selected. */
  readonly caret: Point | null;
}
/** Where a pen or a pointer is on something to draw on, and what it looks like. */
export interface Pen {
  readonly pointer: Readonly<{ surface?: string; x: number; y: number }>;
  readonly meta?: Readonly<Record<string, unknown>>;
}
/** A message about one copy, once it was read. */
export interface Presence {
  readonly peer: SyncPeer;
  readonly pen: Pen | null;
  readonly places: readonly Anchor[];
  readonly side: Side;
}
/** Which end of the range has the caret, and 0 for whole elements. */
type Side = -1 | 0 | 1;
/** How many selected elements others hear of. */
const LIMIT = 50;

function selected({ selection, state }: Editor): {
  readonly ranges: readonly Span[];
  readonly side: Side;
} {
  if (selection?.kind === 'text') {
    const { anchor, focus } = selection.range;
    return { ranges: [selection.range], side: focus.pos < anchor.pos ? -1 : 1 };
  }
  if (selection?.kind === 'multi-range') {
    return { ranges: selection.ranges, side: 0 };
  }
  if (selection?.kind === 'node') {
    const ranges = selection.keys.flatMap((key) => {
      const { at, value } = state.doc.node(key) ?? {};
      return at && value
        ? span(at.pos, at.pos + widthOf(state, value), at.root)
        : [];
    });
    return { ranges, side: 0 };
  }
  if (selection?.kind !== 'grid') return { ranges: [], side: 0 };
  // The content of a cell starts right after the start of the cell.
  const cells = facet(state, gridFacet)?.cells(state) ?? [];
  const ranges = cells.map((cell) => {
    const { from, to, root } = ends(cell);
    return span(from - 1, to + 1, root);
  });
  return { ranges, side: 0 };
}
/** Says where the caret of an editor is, in a way that stays true while others edit. */
export function writePresence(
  editor: Editor,
  data: Json,
  pen: Pen | null
): string {
  const { doc } = editor;
  const { ranges, side } = selected(editor);
  let sent: string | null = null;
  const places = ranges.slice(0, LIMIT).map((range) => {
    const { from, to, root } = ends(range);
    const at = from === to ? range.focus : span(from, to, root);
    const { encoded, epoch, root: name } = doc.anchor(at);
    sent = epoch;
    return name === undefined ? [encoded] : [encoded, name];
  });
  return JSON.stringify([data, side, places, pen, sent]);
}
function readPen(value: unknown): Pen | null {
  const { pointer, meta } = (value ?? {}) as Partial<Pen>;
  if (!Number.isFinite(pointer?.x) || !Number.isFinite(pointer?.y)) return null;
  return {
    pointer: pointer as Pen['pointer'],
    ...(meta && typeof meta === 'object' && { meta }),
  };
}
export function readPresence(writer: string, message: string): Presence {
  const peer = { writer, user: userOf(writer) };
  try {
    const [data = null, side, places, pen, sent] = JSON.parse(message) as [
      Json,
      Side,
      ReadonlyArray<readonly [encoded: string, root?: string]>,
      unknown?,
      unknown?,
    ];
    // An older version does not say which document its places are in.
    const known = typeof sent === 'string' ? places.slice(0, LIMIT) : [];
    return {
      peer: { ...peer, data },
      pen: readPen(pen),
      side,
      places: known.map(([encoded, root]) => ({
        encoded,
        epoch: sent as string,
        version: 0,
        ...(root !== undefined && { root }),
      })),
    };
  } catch {
    return { peer: { ...peer, data: null }, pen: null, side: 0, places: [] };
  }
}
/** Finds what somebody has selected in a document. Null when nothing of it is there. */
export function locatePresence(
  doc: Doc,
  { places, side }: Presence
): PeerSelection | null {
  let ranges: readonly Span[];
  try {
    ranges = places.flatMap((place) => doc.locate(place).pieces);
  } catch {
    // It is not an anchor.
    return null;
  }
  const last = side < 0 ? ranges[0] : ranges.at(-1);
  if (!last) return null;
  const { from, to, root } = ends(last);
  const caret = span(side < 0 ? from : to, undefined, root).focus;
  return { ranges, caret: side === 0 ? null : caret };
}
