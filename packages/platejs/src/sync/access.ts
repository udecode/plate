import type { Change, Doc, Json, Step } from '../core/types';
import { userOf } from './writer';

/** `comment` can answer, `suggest` can also propose edits, and `edit` can write into the document. */
export type SyncAccess = 'read' | 'comment' | 'suggest' | 'edit';
/** What a room lets one connection do. A host gives it out after it has checked who is there. */
export interface SyncGrant {
  /** The user. Every writer of this connection starts with this name. */
  readonly actor: string;
  readonly access: SyncAccess;
  /** False takes away the right to accept and reject suggestions, and to take back the edits of others. */
  readonly decide?: boolean;
  /**
   * True also lets a connection that can suggest record which ink it dealt with, in its own name. Only for an editor on
   * the server that checked the ink first, such as the one that runs an agent's tool.
   */
  readonly digitize?: boolean;
  /** Milliseconds since 1970. The connection ends then. */
  readonly expiresAt?: number;
}
/** Returns true when a sync grant carries an expiration timestamp at or before now. */
export const isExpired = (
  grant: SyncGrant | null | undefined,
  now: number
): boolean => grant?.expiresAt !== undefined && grant.expiresAt <= now;

/** The records next to the text that people without the right to edit write to: threads, and the comments in them. */
export const THREADS = 'authored-threads';
/** In the name of a comment, between its thread and its own id. */
export const COMMENT = '/';

type Props = Readonly<Record<string, Json>>;
const listOf = (value: Json | undefined): readonly Json[] =>
  Array.isArray(value) ? value : [];
/** Whether an effect only takes back, or brings back, edits of this user. */
function isOwnSwitch(value: Json, actor: string): boolean {
  const { ops } = value as Readonly<Record<string, Json>>;
  // The kernel marks an edit that took something back with a dash.
  const writer = (id: string) => id.replace(/^-/, '').replace(/:\d+$/, '');
  return listOf(ops).every(
    (id) => typeof id === 'string' && userOf(writer(id)) === actor
  );
}
/** Whether a user leaves alone what others wrote. Anybody can close a thread, open it again and answer. */
function isOwn(
  name: string,
  before: Props | null,
  after: Props | null,
  actor: string
): boolean {
  if (!name.includes(COMMENT) && before && after) {
    const [{ resolved: _, ...old }, { resolved, ...next }] = [before, after];
    return (
      JSON.stringify(old) === JSON.stringify(next) &&
      (resolved === undefined || (resolved as Props).by === actor)
    );
  }
  return [before, after].every((record) => !record || record.by === actor);
}
/** Whether a change writes to one set of records only, and each of them as `check` lets it. */
function writesOnly(
  collection: string,
  { steps, inverse }: Change,
  check: (id: string, before: Props | null, after: Props | null) => boolean
): boolean {
  const [before, after] = [inverse, steps].map((list: readonly Step[]) => {
    const records = new Map<string, Props | null>();
    for (const step of list) {
      if (step.kind !== 'record' || step.collection !== collection) return null;
      records.set(step.id, step.value);
    }
    return records;
  });
  if (!before || !after) return false;
  return [...after].every(([id, value]) =>
    check(id, before.get(id) ?? null, value)
  );
}
/** Whether a change writes to threads only, and there only what this user may. */
const isDiscussion = (change: Change, actor: string): boolean =>
  writesOnly(THREADS, change, (name, before, after) =>
    isOwn(name, before, after, actor)
  );
/**
 * Whether a change only records, in this user's name, which ink of the document was dealt with. Ink comes open again
 * when its suggestions are rejected, so the next one to deal with it replaces the record of the last one.
 */
const isDigitizing = (change: Change, actor: string, doc: Doc): boolean =>
  writesOnly(
    'ink-digitized',
    change,
    (id, before, after) =>
      (after ?? before)?.by === actor && Boolean(doc.record('ink-marks', id))
  );
/** Whether a connection with this grant can make a change to `doc`. */
export function isAllowed(
  { access, actor, decide = access === 'edit', digitize }: SyncGrant,
  change: Change,
  doc: Doc
): boolean {
  if (access === 'read') return false;
  const mayDecide = decide && access === 'edit';
  let hasProposalOrSwitch = false;
  for (const { key, value } of change.effects) {
    if (key === 'decide' && !mayDecide) return false;
    if (key === 'switch') {
      if (!mayDecide && !isOwnSwitch(value, actor)) return false;
      hasProposalOrSwitch = true;
    }
    if (key === 'propose') {
      if (access === 'comment') return false;
      hasProposalOrSwitch = true;
    }
  }
  if (access === 'edit') return true;
  if (
    access === 'suggest' &&
    hasProposalOrSwitch &&
    change.steps.length === 0
  ) {
    return true;
  }
  return (
    isDiscussion(change, actor) ||
    (access === 'suggest' &&
      digitize === true &&
      isDigitizing(change, actor, doc))
  );
}
