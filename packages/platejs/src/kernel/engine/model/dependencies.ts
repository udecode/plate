import { type Core, type OpRecord, type Suggested, recordOf } from './core';
import { type RootId, MAIN } from './doc';
import { must } from './loom-helpers';
import {
  type Act,
  type Op,
  type TokenRun,
  type Verdict,
  RefusedError,
  partsOf,
} from './op';
import type { Roster, Rows } from './persistent';

export interface Part {
  readonly by: string;
  readonly order: number;
  readonly ops: readonly Op[];
  readonly needs: readonly string[];
  readonly turned?: OpRecord['turned'];
}
export interface Decision {
  readonly by: string;
  readonly order: number;
  readonly verdict: Verdict;
  readonly unseen: readonly string[];
}
export interface Proposal {
  readonly id: string;
  readonly author: string;
  readonly parts: Rows<Part>;
  readonly decisions: Rows<Decision>;
  readonly status: Verdict;
}
export type Proposals = Roster<Proposal>;
export type Ledger = Pick<Core, 'ops' | 'proposals' | 'suggested'>;
export const isOn = (
  { ops }: Pick<Core, 'ops'>,
  { by }: { readonly by: string }
): boolean => recordOf(ops, by)?.on !== false;
function outsideNeeds(
  ledger: Ledger,
  id: string,
  parts: Iterable<Part>
): readonly string[] {
  const needs = new Set<string>();
  for (const part of parts) {
    if (!part.needs.length || !isOn(ledger, part)) continue;
    for (const op of part.needs) {
      const owner = must(proposalAt(ledger.suggested, ...partsOf(op)));
      if (owner.proposal !== id || !isOn(ledger, owner)) needs.add(op);
    }
  }
  return [...needs];
}
export function proposalAt(
  suggested: Core['suggested'],
  writer: string,
  at: number
): Suggested | null {
  const found = suggested.get(writer)?.floor(at);
  return found && at < found.key + found.value.op.size ? found.value : null;
}
export const submittedAt = (
  suggested: Core['suggested'],
  { op, order }: OpRecord
): number => proposalAt(suggested, ...partsOf(op.id))?.order ?? order;
export const carriersOf = (
  suggested: Core['suggested'],
  ids: readonly string[]
): readonly string[] =>
  suggested.size
    ? ids.map((id) => {
        const found = proposalAt(suggested, ...partsOf(id));
        return found?.op.id === id ? found.by : id;
      })
    : ids;
export function* suggestedIn(
  suggested: Core['suggested'],
  [writer, at, size]: TokenRun
): Generator<Suggested> {
  const list = suggested.get(writer);
  if (!list) return;
  for (const { key, value } of list.from(list.floor(at)?.key ?? at)) {
    if (key >= at + size) return;
    if (key + value.op.size > at) yield value;
  }
}
export interface Named {
  readonly by: Suggested;
  readonly root: RootId;
  readonly run: TokenRun | null;
}
export function* namedIn(
  suggested: Core['suggested'],
  { acts }: Op
): Generator<Named> {
  for (const act of acts) {
    if (!('root' in act) || act.do === 'guard') continue;
    const { root } = act;
    for (const [writer, at, size] of runsOf(act)) {
      for (const by of suggestedIn(suggested, [writer, at, size])) {
        const [, first] = partsOf(by.op.id);
        const from = Math.max(at, first);
        const to = Math.min(at + size, first + by.op.size);
        yield { by, root, run: [writer, from, to - from] };
      }
    }
    if (root !== MAIN && !(act.do === 'root' && act.children)) {
      for (const by of makersOf(suggested, root)) yield { by, root, run: null };
    }
  }
}
/** Every token that an act names, with its boundaries as runs of one. */
export const runsOf = (act: Act): readonly TokenRun[] => {
  const ends =
    'gap' in act
      ? [act.gap.after, act.gap.before].filter((token) => token !== null)
      : [];
  const units = act.do === 'move' ? act.units.flat() : [];
  return [
    ...('runs' in act ? act.runs : []),
    ...[...ends, ...units].map((token): TokenRun => [...token, 1]),
  ];
};
export function* makersOf(
  suggested: Core['suggested'],
  root: RootId
): Generator<Suggested> {
  for (const list of suggested.values()) {
    for (const { value } of list.from()) {
      for (const act of value.op.acts) {
        if (act.do === 'root' && act.children && act.root === root) yield value;
      }
    }
  }
}
export function needsOf(
  suggested: Core['suggested'],
  ops: readonly Op[],
  isFree: (op: Op, named: Named) => boolean
): readonly string[] {
  const needs = new Set<string>();
  for (const op of ops) {
    for (const named of namedIn(suggested, op)) {
      if (!isFree(op, named)) needs.add(named.by.op.id);
    }
  }
  for (const { id } of ops) needs.delete(id);
  return [...needs];
}
function namesIn(ledger: Ledger, { id, parts }: Proposal): Iterable<string> {
  const needs = outsideNeeds(ledger, id, parts);
  if (!needs.length) return needs;
  const ownerOf = (op: string) =>
    must(proposalAt(ledger.suggested, ...partsOf(op))).proposal;
  const names = new Set(needs.map(ownerOf));
  names.delete(id);
  return names;
}
function reach(
  ids: readonly string[],
  next: (id: string) => Iterable<string>
): readonly string[] {
  const found = new Set(ids);
  const { size } = found;
  for (const id of found) for (const other of next(id)) found.add(other);
  return [...found].slice(size);
}
export function dependentsOf(
  ledger: Ledger,
  ids: readonly string[]
): readonly string[] {
  if (!ids.length) return [];
  const users = new Map<string, string[]>();
  for (const proposal of ledger.proposals) {
    for (const name of namesIn(ledger, proposal)) {
      const list = users.get(name) ?? [];
      if (!list.length) users.set(name, list);
      list.push(proposal.id);
    }
  }
  return reach(ids, (id) => users.get(id) ?? []);
}
export const requirementsOf = (
  ledger: Ledger,
  ids: readonly string[]
): readonly string[] =>
  reach(ids, (id) => {
    const proposal = ledger.proposals.get(id);
    return proposal ? namesIn(ledger, proposal) : [];
  });
export function lackOf(
  ledger: Ledger,
  { id, status, parts: all }: Proposal,
  parts: Iterable<Part> = all
): RefusedError | null {
  if (status === 'rejected') return null;
  const { proposals, suggested } = ledger;
  for (const op of outsideNeeds(ledger, id, parts)) {
    const owner = must(proposalAt(suggested, ...partsOf(op)));
    const { proposal } = owner;
    if (!isOn(ledger, owner)) {
      return new RefusedError('missing', `${id} builds on ${op}`, [proposal]);
    }
    const other = must(proposals.get(proposal)).status;
    if (other === 'accepted' || other === status) continue;
    const others = requirementsOf(ledger, [id]).filter(
      (name) => must(proposals.get(name)).status !== 'accepted'
    );
    return new RefusedError('requires', `${id} builds on others`, others);
  }
  return null;
}
/**
 * Throws when the new states of `changed` do not fit those of the proposals around them. What is accepted builds on
 * accepted work only, and what is pending never on something withdrawn or rejected.
 */
export function checkStates(
  ledger: Ledger,
  changed: readonly Proposal[],
  withdraws: boolean
): void {
  const lacking = (proposal: Proposal) => lackOf(ledger, proposal);
  const own = changed.filter(lacking);
  if (own.length && !withdraws) throw must(lacking(must(own[0])));
  const names = changed.map(({ id }) => id);
  const users = dependentsOf(ledger, names).map((id) =>
    must(ledger.proposals.get(id))
  );
  if (!own.length && !users.some(lacking)) return;
  const gone = withdraws || changed.some(({ status }) => status === 'rejected');
  const waiting = users.filter(
    ({ status }) => status === 'accepted' || (status === 'pending' && gone)
  );
  const proposals = [...own, ...waiting].map(({ id }) => id);
  throw new RefusedError('dependents', 'Others build on it', proposals);
}
