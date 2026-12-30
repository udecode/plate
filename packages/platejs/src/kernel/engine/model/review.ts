import type { Core } from './core';
import {
  type Proposal,
  dependentsOf,
  namedIn,
  requirementsOf,
} from './dependencies';
import { applyOp } from './fold';
import { type Op, RefusedError } from './op';
import { isWithdrawn } from './proposal';

const pendingOf = ({ proposals }: Core): readonly Proposal[] =>
  [...proposals].filter(({ status }) => status === 'pending');
const LENS = '~lens:0';
export interface View {
  readonly core: Core;
  readonly blocked: ReadonlyMap<string, RefusedError>;
}
export function viewWith(core: Core, ids?: readonly string[]): View {
  const names = ids && new Set([...ids, ...requirementsOf(core, ids)]);
  const wanted = pendingOf(core).filter(
    (proposal) =>
      (!names || names.has(proposal.id)) && !isWithdrawn(core, proposal)
  );
  const blocked = new Map<string, RefusedError>();
  for (;;) {
    const out = [...blocked.keys()];
    const left = new Set([...out, ...dependentsOf(core, out)]);
    const proposals = wanted.flatMap(({ id }) => (left.has(id) ? [] : id));
    if (!proposals.length) return { core, blocked };
    const act = { do: 'decide', proposals, verdict: 'accepted' } as const;
    const op = { id: LENS, size: 1, seen: core.order, acts: [act] };
    try {
      return { core: applyOp(core, op).core, blocked };
    } catch (error) {
      if (!(error instanceof RefusedError)) throw error;
      const [id] = error.blockers;
      if (id === undefined || blocked.has(id)) throw error;
      blocked.set(id, error);
    }
  }
}
export const withProposals = (core: Core, ids?: readonly string[]): Core =>
  viewWith(core, ids).core;
export function suggestionOf(
  seen: Core,
  id: string,
  proposal: string,
  inner: Op
): Op {
  const named = [...namedIn(seen.suggested, inner)];
  const names = new Set(named.map(({ by }) => by.proposal));
  const loose = [...names].filter(
    (name) =>
      name !== proposal && seen.proposals.get(name)?.status !== 'accepted'
  );
  const op = loose.length ? { ...inner, loose } : inner;
  return {
    id,
    size: op.size + 1,
    seen: op.seen,
    acts: [{ do: 'propose', proposal, ops: [op] }],
  };
}
export const shownIn = (
  view: Core,
  main: Core,
  into: string
): readonly string[] => {
  const shown = pendingOf(main).filter(
    ({ id }) => id !== into && view.proposals.get(id)?.status === 'accepted'
  );
  return [into, ...shown.map(({ id }) => id)];
};
