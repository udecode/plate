import type { Change, Json, Point, Step } from '../../model/types';
import {
  META_RECORD_KEY,
  fromG3Node,
  parseRecordKey,
  piecesToSlice,
} from './bridge';
import type { Core } from './core';
import { MAIN, type Piece, piecesSize, sliceTree } from './doc';
import { applyEdits } from './edit';
import type { Folded } from './fold';
import { inlineGaps } from './inline-gaps';
import { type Op, partsOf } from './op';
import type { Session } from './session';
import { arrive } from './stacks';
import { type Props, deepFreeze, toArray } from './tree';

/** What an edit of attributes sets and what it takes away. */
export function propsOf(attrs: Props) {
  const set: Record<string, Json> = {};
  const unset: string[] = [];
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null) unset.push(key);
    else set[key] = value as Json;
  }
  return { set, unset };
}
/** An edit that came from the room. */
export interface Arrival {
  readonly op: Op;
  change(): Change;
}
/** Null for one that only gives up its numbers. It holds on to the documents only, not to their logs. */
export function arrivalOf(
  { doc, schema }: Core,
  { core, patches }: Folded,
  op: Op
): Arrival | null {
  if (!op.acts.length) return null;
  const next = { core: { doc: core.doc }, patches };
  return { op, change: () => changeFor({ doc, schema }, next, op, 'remote') };
}

/** A commit of what came from the room. One edit keeps its name, and edits of several people have no actor. */
export function commitOf(rec: Session, arrived: readonly Arrival[]) {
  const [first, ...others] = arrived;
  const actors = new Set(arrived.map(({ op }) => partsOf(op.id)[0]));
  const [actor] = actors;
  return {
    op: null,
    origin: 'remote' as const,
    arrived,
    settle: () => arrive(rec),
    ...(actor !== undefined && { actor: actors.size > 1 ? '' : actor }),
    ...(first && !others.length && { id: first.op.id }),
  };
}

// Only the fold knows which writes won, which moved, and which no longer show.
// Compute the public change from that result before consulting policy.
export function changeFor(
  before: Pick<Core, 'doc' | 'schema'>,
  { core, patches }: { core: Pick<Core, 'doc'> } & Pick<Folded, 'patches'>,
  op: Op,
  origin: Change['origin']
): Change {
  const steps: Step[] = [];
  const inverse: Step[] = [];
  const effects: Array<{ key: string; value: Json }> = [];
  const roots = new Set([
    ...Object.keys(before.doc.roots),
    ...Object.keys(core.doc.roots),
  ]);
  for (const name of roots) {
    let previous = Object.hasOwn(before.doc.roots, name)
      ? before.doc.roots[name]
      : undefined;
    const current = Object.hasOwn(core.doc.roots, name)
      ? core.doc.roots[name]
      : undefined;
    if (previous === current) continue;
    if (name !== MAIN && (!previous || !current)) {
      steps.push({
        kind: 'root',
        name,
        children: current ? toArray(current).map(fromG3Node) : null,
      });
      inverse.push({
        kind: 'root',
        name,
        children: previous ? toArray(previous).map(fromG3Node) : null,
      });
      continue;
    }
    const point = (pos: number): Point => ({
      pos,
      assoc: 1,
      ...(name !== MAIN && { root: name }),
    });
    const replace = (
      start: number,
      end: number,
      pieces: readonly Piece[]
    ): Step => ({
      kind: 'replace',
      fit: 'precise',
      range: { anchor: point(start), focus: point(end) },
      insert: piecesToSlice(pieces),
    });
    const layers = patches.get(name) ?? [];
    for (const [index, layer] of layers.entries()) {
      if (!previous || !current) break;
      const next =
        index === layers.length - 1
          ? current
          : applyEdits(previous, layer, inlineGaps(before.schema));
      let offset = 0;
      const forward: Step[] = [];
      const backward: Step[] = [];
      for (const { from, to, insert, attrs, node } of layer) {
        const delta = attrs ? to - from : piecesSize(insert ?? []);
        const at = from + offset;
        const old = sliceTree(previous, from, to);
        const value = sliceTree(next, at, at + delta);
        if (attrs) {
          const { set, unset } = propsOf(attrs);
          if (node) {
            forward.push({ kind: 'props', at: point(from), set, unset });
          } else {
            forward.push({
              kind: 'mark',
              range: { anchor: point(from), focus: point(to) },
              add: set,
              rem: Object.fromEntries(unset.map((key) => [key, null])),
            });
          }
        } else forward.push(replace(from, to, value));
        backward.push(replace(from, from + delta, old));
        offset += delta - (to - from);
      }
      steps.push(...forward.reverse());
      inverse.push(...backward.reverse());
      previous = next;
    }
  }
  if (before.doc.records !== core.doc.records) {
    for (const key of new Set([
      ...Object.keys(before.doc.records),
      ...Object.keys(core.doc.records),
    ])) {
      const old = before.doc.records[key];
      const next = core.doc.records[key];
      if (old === next) continue;
      const pair = parseRecordKey(key);
      if (!pair && key !== META_RECORD_KEY) continue;
      const edit = (raw: unknown): Step => {
        const value = (raw ?? null) as Readonly<Record<string, Json>> | null;
        return pair
          ? { kind: 'record', collection: pair[0], id: pair[1], value }
          : { kind: 'meta', value };
      };
      steps.push(edit(next));
      inverse.push(edit(old));
    }
  }
  for (const act of op.acts) {
    if (act.do === 'propose') {
      effects.push({ key: 'propose', value: act.proposal });
    }
    if (act.do === 'decide') {
      effects.push({
        key: 'decide',
        value: { ids: act.proposals, verdict: act.verdict },
      });
    }
    if (act.do === 'switch') {
      effects.push({ key: 'switch', value: { ops: act.ops, on: act.on } });
    }
  }
  return deepFreeze({
    id: op.id,
    actor: partsOf(op.id)[0],
    origin,
    steps,
    inverse: inverse.reverse(),
    effects,
    tags: [],
  });
}
