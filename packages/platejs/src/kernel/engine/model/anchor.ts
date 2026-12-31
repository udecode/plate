import type { Core, Home } from './core';
import {
  type Piece,
  type Pos,
  type RootId,
  MAIN,
  frameAt,
  rangeError,
  slicePieces,
  sliceTree,
} from './doc';
import type { Stamp } from './local';
import { must } from './loom-helpers';
import type { Gap, Token, TokenRun } from './op';
import { type ElementJSON, type Tree, childBy } from './tree';
import type { Span } from './weave';

export type Segment = Pick<
  Span,
  'writer' | 'at' | 'size' | 'hidden' | 'gone' | 'shown'
>;
export interface Place {
  readonly value: Segment;
  readonly start: number;
}
export interface Locations {
  spans: { at(pos: number): Place | null };
  tokenAt(pos: number): Token | null;
  positionOf(token: Token): { pos: number; shown: boolean } | null;
  runsIn(from: number, to: number): TokenRun[];
  within(run: TokenRun): Iterable<Place>;
}
export interface Indexed extends Pick<Core, 'doc' | 'schema' | 'order'> {
  /** The same object in all frames of a session without a log that read the same. */
  readonly stamp?: Stamp;
  readonly lines: Readonly<Record<string, { tree: Tree; weave: Locations }>>;
  find(id: string): Home | undefined;
  removal(root: string): readonly string[];
  reasons?(
    span: Segment,
    low: number,
    high: number
  ): Iterable<readonly [number, number, readonly string[]]>;
  waiting?(root: string, pieces: Mapped['pieces']): readonly Conflict[];
}
export type Side = -1 | 1;
export interface Anchor {
  readonly root: RootId;
  readonly gap: Gap;
  readonly side: Side;
  readonly skip: number;
}
function lastingFrom({ spans }: Locations, pos: Pos, side: Side) {
  let at = pos;
  for (;;) {
    const token = side < 0 ? at - 1 : at;
    const place = token < 0 ? null : spans.at(token);
    if (place?.value.writer !== '~') {
      const name: Token | null = place && [
        place.value.writer,
        place.value.at + token - place.start,
      ];
      return { token: name, skip: Math.abs(at - pos) };
    }
    at = place.start + (side < 0 ? 0 : place.value.size);
  }
}
function lineOf({ lines }: Indexed, root: RootId) {
  const line = lines[root];
  if (!line) rangeError(`No root "${root}"`);
  return line;
}
function removalOf(core: Indexed, root: RootId) {
  return Object.hasOwn(core.doc.roots, root) ? null : core.removal(root);
}
export function anchorAt(
  core: Indexed,
  pos: Pos,
  side: Side,
  root: RootId = MAIN
): Anchor {
  const { weave } = lineOf(core, root);
  const [left, right] = ([-1, 1] as const).map((way) =>
    lastingFrom(weave, pos, way)
  );
  const gap = { after: must(left).token, before: must(right).token };
  return { root, gap, side, skip: must(side < 0 ? left : right).skip };
}
export const locate = (core: Indexed, anchor: Anchor): Pos | null =>
  removalOf(core, anchor.root) ? null : placeOf(core, anchor);
function placeOf({ lines }: Indexed, anchor: Anchor): Pos | null {
  const { root, gap, side, skip } = anchor;
  const line = lines[root];
  if (!line) return null;
  const { weave, tree } = line;
  const edge = (way: Side): Pos | null => {
    const token = way < 0 ? gap.after : gap.before;
    if (!token) return way < 0 ? 0 : tree.size;
    const found = weave.positionOf(token);
    return found && found.pos + (found.shown && way < 0 ? 1 : 0);
  };
  const near = edge(side);
  if (near === null) return edge(side < 0 ? 1 : -1);
  const { skip: made } = skip
    ? lastingFrom(weave, near, side < 0 ? 1 : -1)
    : { skip };
  return near - side * Math.min(skip, made);
}
export function positionOf(
  core: Indexed,
  id: string
): { readonly root: RootId; readonly pos: Pos } | null {
  const home = core.find(id);
  if (!home || removalOf(core, home.root)) return null;
  const { root, token } = home;
  const found = must(core.lines[root]).weave.positionOf(token);
  return found?.shown ? { root, pos: found.pos } : null;
}
export function elementOf(core: Indexed, id: string): ElementJSON | null {
  const at = positionOf(core, id);
  if (!at) return null;
  const { tree } = must(core.lines[at.root]);
  const { content, index } = frameAt(tree, at.pos);
  return childBy(content, index).node as ElementJSON;
}
export interface Mapped {
  readonly pieces: ReadonlyArray<{ readonly from: Pos; readonly to: Pos }>;
  readonly deleted: ReadonlyArray<{
    readonly at: Pos;
    readonly content: readonly Piece[];
    readonly by: readonly string[];
  }>;
  readonly conflicts: readonly Conflict[];
}
export type Conflict =
  | { readonly kind: 'settled'; readonly runs: readonly TokenRun[] }
  | { readonly kind: 'waiting-move'; readonly op: string };
export type Capture =
  | { readonly root: RootId; readonly runs: readonly TokenRun[] }
  | { readonly root: RootId; readonly anchor: Anchor };
export function mapCapture(core: Indexed, captured: Capture): Mapped {
  const removal = removalOf(core, captured.root);
  if ('anchor' in captured) {
    const pos = placeOf(core, captured.anchor);
    if (pos !== null && removal) {
      return {
        pieces: [],
        deleted: [{ at: pos, content: [], by: removal }],
        conflicts: [],
      };
    }
    if (pos !== null) {
      return { pieces: [{ from: pos, to: pos }], deleted: [], conflicts: [] };
    }
    const { after, before } = captured.anchor.gap;
    const runs = [after, before].flatMap((token) =>
      token ? [[...token, 1] as const] : []
    );
    return { pieces: [], deleted: [], conflicts: [{ kind: 'settled', runs }] };
  }
  const { root, runs } = captured;
  const line = core.lines[root];
  if (!line) {
    return { pieces: [], deleted: [], conflicts: [{ kind: 'settled', runs }] };
  }
  const { weave, tree } = line;
  const live: Array<{ from: Pos; to: Pos }> = [];
  const deleted: Array<Mapped['deleted'][number]> = [];
  const lost: TokenRun[] = [];
  for (const run of runs) {
    let next = run[1];
    const end = run[1] + run[2];
    for (const { value, start } of weave.within(run)) {
      const low = Math.max(next, value.at);
      const high = Math.min(end, value.at + value.size);
      if (low > next) lost.push([run[0], next, low - next]);
      next = high;
      const [a, b] = [low - value.at, high - value.at];
      const { shown, hidden } = value;
      if (shown && removal) {
        deleted.push({
          at: start + a,
          content: sliceTree(tree, start + a, start + b),
          by: removal,
        });
      } else if (shown) live.push({ from: start + a, to: start + b });
      else {
        for (const [from, to, gone] of core.reasons?.(value, low, high) ?? [
          [low, high, value.gone] as const,
        ]) {
          deleted.push({
            at: start,
            content: slicePieces(must(hidden), from - value.at, to - value.at),
            by: removal ? [...gone, ...removal] : gone,
          });
        }
      }
    }
    if (next < end) lost.push([run[0], next, end - next]);
  }
  const pieces: Array<{ from: Pos; to: Pos }> = [];
  for (const { from, to } of live.sort((a, b) => a.from - b.from)) {
    const last = pieces.at(-1);
    if (last?.to === from) last.to = to;
    else pieces.push({ from, to });
  }
  const conflicts: Conflict[] = lost.length
    ? [{ kind: 'settled', runs: lost }]
    : [];
  if (core.waiting) conflicts.push(...core.waiting(root, pieces));
  return { pieces, deleted, conflicts };
}
