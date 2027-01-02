import {
  type Core,
  type Fact,
  type Line,
  coreOf,
  Homes,
  hiddenIn,
  ordered,
} from './core';
import type { Decision, Part, Proposal } from './dependencies';
import { type DocumentJSON, type RootId, fromJSON, toJSON } from './doc';
import { applyOp } from './fold';
import { must } from './loom-helpers';
import { type Op, ownOp } from './op';
import { Names, Rows } from './persistent';
import type { Schema } from './schema';
import { marked } from './settle';
import { suggestions } from './suggestions';
import { deepFreeze } from './tree';
import { type SpanInit, type Weave, weaveFrom } from './weave';

// Sharing a state with a new client
/** A pending proposal without its past: what counts in it, and no decisions. */
export interface ProposalJSON {
  readonly id: string;
  readonly author: string;
  readonly parts: readonly Part[];
}
export interface CoreJSON {
  readonly order: number;
  /** Updates in the document below, and at the last checkpoint after it. */
  readonly base: number;
  readonly floor: number | null;
  readonly doc: DocumentJSON;
  readonly spans: Readonly<Record<RootId, readonly SpanInit[]>>;
  /** Pending proposals from before the checkpoint. */
  readonly proposals: readonly ProposalJSON[];
  /** Names of proposals that were settled. */
  readonly closed: readonly string[];
  /** Missing in a checkpoint of version 1 that was saved before there were facts. */
  readonly facts?: Readonly<
    Record<string, ReadonlyArray<readonly [at: number, fact: Fact]>>
  >;
  /** Operations since the checkpoint, oldest first. */
  readonly ops: ReadonlyArray<readonly [order: number, op: Op]>;
}
/** A state as plain JSON. Its size follows the document and the operations since the last checkpoint. */
export function saveCore(core: Core): CoreJSON {
  const { base, log, floor, order } = core;
  const spans = Object.entries(base.weaves).map(([root, weave]) => [
    root,
    [...weave.spans.from()].map(({ value }): SpanInit => {
      const { writer, at, size, shown, gone, kept, hidden } = value;
      const { forced, refit } = value;
      return {
        writer,
        at,
        size,
        ...(!shown && { shown, hidden }),
        ...(gone.length > 0 && { gone }),
        ...(kept.length > 0 && { kept }),
        ...(forced && { forced }),
        ...(refit && { refit }),
      };
    }),
  ]);
  return {
    order,
    base: base.order,
    floor: floor?.order ?? null,
    doc: toJSON(base.doc),
    spans: Object.fromEntries(spans),
    proposals: [...base.proposals].map(({ id, author, parts }) => ({
      id,
      author,
      parts: parts.toArray(),
    })),
    closed: [...base.closed.all()].map(([id]) => id),
    facts: Object.fromEntries(
      [...base.facts]
        .filter(([, list]) => list.size)
        .map(([name, list]) => [
          name,
          [...list.from()].map(({ key, value }) => [key, value] as const),
        ])
    ),
    ops: [...log.from()].map(({ key, value }) => [key, value]),
  };
}
/** A proposal as it was saved. */
export const proposalOf = ({ id, author, parts }: ProposalJSON): Proposal => ({
  id,
  author,
  status: 'pending',
  decisions: Rows.of<Decision>(),
  parts: Rows.of(parts.map((part) => ({ ...part, ops: part.ops.map(ownOp) }))),
});
export function loadCore(schema: Schema, json: CoreJSON): Core {
  const { order, floor, spans, proposals: pending, ops } = json;
  const doc = fromJSON(json.doc);
  const start = coreOf(schema, doc);
  const weaves: Record<RootId, Weave> = {};
  const lines: Record<RootId, Line> = {};
  for (const [root, list] of Object.entries(spans)) {
    const weave = weaveFrom(list);
    weaves[root] = weave;
    lines[root] = { ...must(start.lines[root]), weave };
  }
  const { proposals, suggested } = suggestions(pending.map(proposalOf));
  const closed = json.closed.reduce(
    (names, id) => names.with(id, true),
    Names.empty<true>()
  );
  const { base: from } = json;
  const facts = new Map(
    Object.entries(json.facts ?? {}).map(([name, list]) => {
      const own = ordered<Fact>();
      for (const [at, fact] of list) own.set(at, deepFreeze(fact));
      return [name, own] as const;
    })
  );
  const base = {
    order: from,
    doc,
    weaves,
    hidden: hiddenIn(weaves),
    proposals,
    closed,
    facts,
    homes: Homes.of(doc, weaves),
  };
  let core: Core = { ...start, base, lines, proposals, suggested };
  core = { ...core, order: from };
  for (const [key, op] of ops) {
    if (floor !== null && key > floor && !core.floor) {
      core = marked(core, floor);
    }
    ({ core } = applyOp(core, op, key));
  }
  if (floor !== null && !core.floor) core = marked(core, floor);
  return { ...core, order };
}
