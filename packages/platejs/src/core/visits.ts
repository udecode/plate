import { nanoid } from './nanoid';
import { recall } from './recall';
import type { Anchor, DocumentSession } from './types';

/**
 * Tells this copy of a document from others. Sessions count from 1 in each page, and so do the names of text, so without a
 * room the copy of another page can have the same names for other text.
 */
interface Visit {
  readonly id: string;
  /** Whether a saved ledger brought back the names of another page. */
  readonly isResumed: boolean;
}
const visits =
  /*#__PURE__*/
  new WeakMap<DocumentSession, Visit>();
const read = (session: DocumentSession): Visit =>
  recall(visits, session, () => ({ id: nanoid(12), isResumed: false }));

export const visitOf = (session: DocumentSession): string => read(session).id;
export const isOwnVisit = (session: DocumentSession, visit: string): boolean =>
  visits.get(session)?.id === visit;
/** Goes on with the names that a saved document had. */
export const resumeVisit = (session: DocumentSession, id = nanoid(12)): void =>
  void visits.set(session, { id, isResumed: true });
/** A view of a document has its names. */
export const shareVisit = (
  view: DocumentSession,
  session: DocumentSession
): void => void visits.set(view, read(session));
/** The only copy that an anchor is good in. Undefined when a room gave the names, as then they are the same for everybody. */
export function visitIn(
  session: DocumentSession,
  { encoded }: Anchor
): string | undefined {
  const { room } = JSON.parse(encoded) as Readonly<{ room: string }>;
  const { id, isResumed } = read(session);
  return room === session.id || isResumed ? id : undefined;
}
