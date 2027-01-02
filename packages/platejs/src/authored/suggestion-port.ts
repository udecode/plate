import {
  SUGGESTED,
  type SuggestionNote,
  type SuggestionPort,
} from '../core/ai-ports';
import type { Json, Receipt } from '../core/types';
import {
  authoredAccept,
  authoredChange,
  authoredPropose,
  authoredReject,
  authoredWithdraw,
  authorOf,
} from './changes';
import { type Desk, deskOf, ledgerOf, proposalsOf } from './ledger';
import type { AuthoredChange } from './types';

const nameIn = (value: Json | undefined): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const notes =
  /*#__PURE__*/
  new WeakMap<Desk, Map<string, SuggestionNote>>();
/** What suggestions say, by their ids. An edit that says it anew drops what is known. */
function notesOf(desk: Desk): Map<string, SuggestionNote> {
  const known = notes.get(desk);
  if (known) return known;
  const found = new Map<string, SuggestionNote>();
  notes.set(desk, found);
  desk.onCommit.add(({ changes }: Receipt) => {
    // A checkpoint of the room replaced the document.
    if (!changes.length) found.clear();
    for (const { effects, steps } of changes) {
      for (const step of steps) {
        if (step.kind === 'record' && step.collection === SUGGESTED) {
          found.delete(step.id);
        }
      }
      for (const { key, value } of effects) {
        if (key === 'propose' && typeof value === 'string') {
          found.delete(value);
        }
      }
    }
  });
  return found;
}

/** Suggestions for code that has no import of this module. */
export const suggestionPort: SuggestionPort = {
  about(editor, id) {
    const desk = deskOf(editor);
    const known = notesOf(desk);
    const note = known.get(id);
    if (note) return note;
    // Working out the document with every suggestion in it tells what all of them say, for the price of one.
    const { blocked, doc } = desk.ledger.project({ kind: 'proposed' });
    for (const proposal of proposalsOf(desk).values()) {
      if (known.has(proposal.id) || blocked.has(proposal.id)) continue;
      const data = (doc.record(SUGGESTED, proposal.id) ??
        {}) as AuthoredChange['data'];
      const { reason: said, ...more } = data;
      const reason = nameIn(said);
      known.set(proposal.id, {
        ...more,
        authorId: authorOf(desk, proposal, () => data),
        ...(reason !== undefined && { reason }),
      });
    }
    return (
      known.get(id) ?? { authorId: authoredChange(editor, id)?.author ?? '' }
    );
  },
  decide: (editor, id, action) =>
    action === 'accept'
      ? authoredAccept(editor, id)
      : authoredReject(editor, id),
  ledger: ledgerOf,
  propose(editor, run, { data, on }) {
    const result = authoredPropose(editor, run, { data, on });
    if (result.status === 'committed') {
      notesOf(deskOf(editor)).set(result.id, data);
    }
    return result;
  },
  withdraw: authoredWithdraw,
};
