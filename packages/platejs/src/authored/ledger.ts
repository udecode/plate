import { type Editor, historyOf, sessionOf } from '../core/editor';
import { nanoid } from '../core/nanoid';
import type {
  DocumentSession,
  Receipt,
  Result,
  Transaction,
  Turn,
  UpdateMeta,
} from '../core/types';
import {
  attachHistory,
  type Ledger,
  type Lens,
  openLedger,
  type Proposal,
} from '../kernel/model';

/** The kernel ledger. It also takes how an edit was made, so that undo joins letters typed in a row in a suggestion. */
export interface AuthoredLedger extends Ledger {
  propose<T>(
    id: string,
    lens: Lens,
    run: (tx: Transaction) => T,
    expectedRevision?: number,
    meta?: UpdateMeta
  ): Result<T>;
}
/** What this module keeps for one document. */
export interface Desk {
  readonly editor: Editor;
  readonly session: DocumentSession;
  readonly ledger: AuthoredLedger;
  /** The change that decided a suggestion, by anybody, to take the decision back. */
  readonly decisions: Map<string, string>;
  /** Calls these after each commit, for as long as the plugin is on. */
  readonly onCommit: Set<(receipt: Receipt) => void>;
  /** Imported proposal authors (e.g. from Word .docx tracked changes). */
  readonly importedAuthors: Map<string, string>;
}

const desks =
  /*#__PURE__*/
  new WeakMap<DocumentSession, Desk>();
/** Sessions that took in a saved ledger. That works once, before the first edit. */
const resumed =
  /*#__PURE__*/
  new WeakSet<DocumentSession>();
/** Tells this document from the one of another page. Sessions count from 1 in each page, and so do names of text. */
const visits =
  /*#__PURE__*/
  new WeakMap<DocumentSession, string>();
export function visitOf(session: DocumentSession): string {
  const visit = visits.get(session) ?? nanoid(12);
  visits.set(session, visit);
  return visit;
}
export const isResumedSession = (session: DocumentSession): boolean =>
  resumed.has(session);

const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const entries = Object.keys(rec)
    .sort()
    .filter((k) => rec[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`);
  return `{${entries.join(',')}}`;
};
/** The editor behind the one that `authoredEditor` made. */
export const originals =
  /*#__PURE__*/
  new WeakMap<Editor, Editor>();
export const originalOf = (editor: Editor): Editor =>
  originals.get(editor) ?? editor;

/** Opens the ledger of an editor. The first call can bring back a saved one. */
export function deskOf(from: Editor, saved?: string): Desk {
  const editor = originalOf(from);
  const session = sessionOf(editor);
  const known = desks.get(session);
  if (known) return known;
  if (saved !== undefined && !resumed.has(session)) {
    openLedger(session, saved);
    try {
      const parsed = JSON.parse(saved) as Readonly<{
        authoredVisit?: unknown;
      }>;
      if (
        typeof parsed?.authoredVisit === 'string' &&
        parsed.authoredVisit.length > 0
      ) {
        visits.set(session, parsed.authoredVisit);
      }
    } catch {
      // Ignore malformed optional metadata; openLedger already validated the ledger.
    }
    resumed.add(session);
  }
  const rawLedger: AuthoredLedger = openLedger(session);
  const ledger: AuthoredLedger = {
    decide: (expected, action) => rawLedger.decide(expected, action),
    detach: () => rawLedger.detach(),
    project: (lens) => rawLedger.project(lens),
    proposals: () => rawLedger.proposals(),
    propose: (id, lens, run, expectedRevision, meta) =>
      rawLedger.propose(id, lens, run, expectedRevision, meta),
    save: () => {
      const base = JSON.parse(rawLedger.save()) as Record<string, unknown>;
      return canonicalJson({ ...base, authoredVisit: visitOf(session) });
    },
  };
  const desk: Desk = {
    editor,
    session,
    ledger,
    decisions: new Map(),
    onCommit: new Set(),
    importedAuthors: new Map(),
  };
  desk.onCommit.add(({ changes }) => {
    for (const { id, effects } of changes) {
      for (const { key, value } of effects) {
        if (key !== 'decide') continue;
        const { ids } = value as Readonly<{ ids: readonly string[] }>;
        for (const each of ids) desk.decisions.set(each, id);
      }
    }
  });
  desks.set(session, desk);
  return desk;
}
export const openDeskOf = (editor: Editor): Desk | undefined =>
  desks.get(sessionOf(originalOf(editor)));
export function closeDesk(editor: Editor): void {
  const desk = openDeskOf(editor);
  desk?.ledger.detach();
  desk?.onCommit.clear();
  if (desk) desks.delete(desk.session);
}
/** The kernel ledger of an editor, for what this module has no function for. */
export const ledgerOf = (editor: Editor): AuthoredLedger =>
  deskOf(editor).ledger;

export const proposalsOf = ({ ledger }: Desk): ReadonlyMap<string, Proposal> =>
  new Map([...ledger.proposals()].map((each) => [each.id, each]));
export const isPending = ({ status, changes }: Proposal): boolean =>
  status === 'pending' && changes.length > 0;

/** An id made here starts with this and tells when it was made. */
const MARK = '~';
export const makeId = (now = Date.now()): string =>
  `${MARK}${now.toString(36)}.${nanoid(8)}`;
export const isMadeHere = (id: string): boolean => id.startsWith(MARK);
export const timeOf = (id: string): number | null =>
  isMadeHere(id) ? Number.parseInt(id.slice(MARK.length), 36) : null;

export const refused = (
  code: string,
  blockers: readonly string[] = []
): Extract<Result<never>, { status: 'refused' }> => ({
  status: 'refused',
  code,
  blockers,
});
/** Takes back one of the changes that this copy made. It works without an undo history as well. */
export function takeBack({ editor, session }: Desk, changeId: string): Turn {
  const history = historyOf(editor);
  if (history) return history.revert(changeId);
  const own = attachHistory(session, { limit: 1 });
  try {
    return own.revert(changeId);
  } finally {
    own.detach();
  }
}
/** The change that added an edit to a suggestion. The kernel names the edit right after it. */
export function carrierOf(edit: string): string {
  const at = edit.lastIndexOf(':') + 1;
  return `${edit.slice(0, at)}${Number(edit.slice(at)) - 1}`;
}
