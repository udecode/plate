import type {
  Change,
  DocumentSession,
  Ledger,
  Lens,
  Mapping,
  Proposal,
  Result,
  Span,
  Transaction,
} from '../../model/types';
import { mapCapture } from './anchor';
import { mappedToMapping } from './bridge';
import { canonicalParse, canonicalStringify, refuse } from './canonical';
import type { Core } from './core';
import { type Proposal as G3Proposal, requirementsOf } from './dependencies';
import { piecesSize } from './doc';
import { applyOp } from './fold';
import { indexed } from './lineage';
import { partsOf, type TokenRun, idOf, ownOp } from './op';
import { opsOf } from './proposal';
import { type Retained, retained, resume } from './retained';
import { viewWith, shownIn, suggestionOf, withProposals } from './review';
import { mapPointAcrossCores, refused } from './session';
import { control, promote, shared } from './shared';

function proposalRanges(core: Core, view: Core, p: G3Proposal): Mapping {
  const pieces: Span[] = [];
  const conflicts: Array<Mapping['conflicts'][number]> = [];
  const deleted: Array<Mapping['deleted'][number]> = [];
  for (const op of opsOf(core, p)) {
    const [writer, clock] = partsOf(op.id);
    for (const act of op.acts) {
      if (!('root' in act)) continue;
      const runs: readonly TokenRun[] =
        act.do === 'insert'
          ? [[writer, clock + act.at, piecesSize(act.pieces)]]
          : 'runs' in act
            ? act.runs
            : act.do === 'move'
              ? act.units.flatMap((unit) =>
                  unit.map(([id, n]) => [id, n, 1] as const)
                )
              : [];
      if (!runs.length) continue;
      const mapped = mappedToMapping(
        mapCapture(indexed(view), { root: act.root, runs }),
        act.root
      );
      pieces.push(...mapped.pieces);
      deleted.push(...mapped.deleted);
      conflicts.push(...mapped.conflicts);
    }
  }
  return { pieces, deleted, conflicts };
}

function toContractProposal(core: Core, p: G3Proposal): Proposal {
  const changes: Change[] = opsOf(core, p).map((op) => ({
    actor: p.author,
    effects: [],
    id: op.id,
    inverse: [],
    origin: 'review',
    steps: [],
    tags: [],
  }));
  return {
    author: p.author,
    changes,
    id: p.id,
    needs: requirementsOf(core, [p.id]),
    revision: p.parts.length,
    status: p.status,
  };
}

/** A ledger that also takes how an edit was made, so undo joins a typed run in a suggestion as it does elsewhere. */
export interface OpenLedger extends Ledger {
  propose<T>(
    id: string,
    lens: Lens,
    run: (tx: Transaction) => T,
    expectedRevision?: number,
    meta?: Parameters<DocumentSession['update']>[1]
  ): Result<T>;
}
export function openLedger(
  session: DocumentSession,
  saved?: string
): OpenLedger {
  const rec = promote(session);
  if (saved) {
    const data = canonicalParse<Retained & { proposals: unknown[] }>(saved);
    if (!Array.isArray(data.proposals)) {
      refuse('malformed', 'Invalid ledger');
    }
    resume(session, data, true);
  }
  return {
    ...ledgerOn(session),
    save(): string {
      const { core } = rec;
      return canonicalStringify({
        ...retained(session),
        proposals: [...core.proposals].map((p) => ({
          author: p.author,
          id: p.id,
          needs: requirementsOf(core, [p.id]),
          operations: opsOf(core, p).map((op) => op.id),
          revision: p.parts.length,
        })),
      });
    },
  };
}
/** A ledger whose proposals live in the log of its session, so there is nothing of its own to save. */
export function ledgerOn(session: DocumentSession): Omit<OpenLedger, 'save'> {
  const rec = promote(session);
  let detached = false;
  return {
    decide(expected, action): Result<void> {
      if (detached || rec.destroyed) {
        return refused('session-closed');
      }
      const { core } = rec;
      for (const [id, rev] of expected) {
        const p = core.proposals.get(id);
        if (!p) return refused('missing', [id]);
        if (p.parts.length !== rev) return refused('grown', [id]);
      }
      return control(
        rec,
        [
          {
            do: 'decide',
            proposals: expected.map(([id]) => id),
            verdict: action === 'accept' ? 'accepted' : 'rejected',
          },
        ],
        'review'
      );
    },
    detach(): void {
      detached = true;
    },
    project(lens: Lens) {
      const baseCore = rec.core;
      if (lens.kind === 'base') {
        const identity = (target: Span): Mapping => ({
          conflicts: [],
          deleted: [],
          pieces: [target],
        });
        return {
          blocked: new Map<string, string>(),
          doc: rec.wrap(indexed(baseCore)),
          fromBase: identity,
          ranges: [] as Array<readonly [string, Mapping]>,
          toBase: identity,
        };
      }
      const {
        blocked: g3Blocked,
        core: viewCore,
        isOutdated,
      } = viewWith(baseCore, lens.ids);
      const blocked = new Map<string, string>();
      for (const [id, err] of g3Blocked) blocked.set(id, err.code);
      const ranges: Array<readonly [string, Mapping]> = [];
      for (const p of baseCore.proposals) {
        if (p.status === 'pending' && (!lens.ids || lens.ids.includes(p.id))) {
          ranges.push([p.id, proposalRanges(baseCore, viewCore, p)]);
        }
      }
      return {
        blocked,
        isOutdated,
        doc: rec.wrap(indexed(viewCore)),
        fromBase: (target: Span) =>
          mapPointAcrossCores(indexed(baseCore), indexed(viewCore), target),
        ranges,
        toBase: (target: Span) =>
          mapPointAcrossCores(indexed(viewCore), indexed(baseCore), target),
      };
    },
    isOutdated: (id) => viewWith(rec.core, [id]).isOutdated,
    *proposals(): Iterable<Proposal> {
      const { core } = rec;
      for (const p of core.proposals) yield toContractProposal(core, p);
    },
    propose<T>(
      id: string,
      lens: Lens,
      run: (tx: Transaction) => T,
      expectedRevision?: number,
      meta?: Parameters<DocumentSession['update']>[1]
    ): Result<T> {
      if (detached || rec.destroyed) {
        return refused('session-closed');
      }
      const existing = rec.core.proposals.get(id);
      if (
        expectedRevision !== undefined &&
        expectedRevision !== (existing ? existing.parts.length : 0)
      ) {
        return refused('grown', [id]);
      }
      const base = rec.core;
      const view = lens.kind === 'base' ? base : withProposals(base, lens.ids);
      const frame = shared(view);
      return rec.execute(run, meta, false, {
        ...frame,
        // The suggestion takes the next number, and what is in it the one after that.
        begin(name, seen) {
          const [writer, clock] = partsOf(name);
          return frame.begin.call(this, idOf(writer, clock + 1), seen, {
            saw: shownIn(view, base, id),
            propose(inner) {
              const op = ownOp(suggestionOf(view, name, id, inner));
              return { op, core: applyOp(base, op).core };
            },
          });
        },
      });
    },
  };
}
