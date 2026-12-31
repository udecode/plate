import type { Json, NodeKey, Slice, Span } from '../core/types';

/**
 * What an editor shows of its suggestions: all of them, only the active one, or the document as it would be with all of
 * them accepted or rejected. The last two are for reading.
 */
export type AuthoredViewMode = 'all' | 'active' | 'accepted' | 'original';
/** Active review display mode, authoring intent, and focused suggestion id. */
export interface AuthoredView {
  readonly mode: AuthoredViewMode;
  /** With `propose`, every edit in the view of `authoredEditor` becomes a suggestion. */
  readonly intent: 'edit' | 'propose';
  /** The suggestion that the reader looks at. */
  readonly activeId: string | null;
}
/** A withdrawn suggestion was taken back by its author. */
export type AuthoredReviewState =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'withdrawn';

/** One place that a suggestion changes. */
export interface AuthoredPart {
  readonly kind: 'insert' | 'delete' | 'format' | 'move';
  /** Where it is in the document without the suggestion. An insertion is a point there. */
  readonly base: Span;
  /** The element, when the part is about an element as a whole. */
  readonly node: NodeKey | null;
  /** What comes in or goes out. For the other kinds, what is there with the suggestion. */
  readonly content: Slice;
}
/** A suggestion: edits that wait next to the document until somebody decides. */
export interface AuthoredChange {
  readonly id: string;
  /** The user who made it. */
  readonly author: string;
  /** The open copy of the document it was made in. */
  readonly writer: string;
  /** Milliseconds since 1970, or null when the caller gave the suggestion its id. */
  readonly createdAt: number | null;
  readonly state: AuthoredReviewState;
  /**
   * Whether the text that it is about has changed since it was made. `authoredAccept` refuses it with `changed` then,
   * and it can still be rejected or made again on the text of now.
   */
  readonly isOutdated: boolean;
  /** Names of its edits. They tell whether it has changed since it was read. */
  readonly edits: readonly string[];
  /** Suggestions that it builds on. Accepting it accepts them too. */
  readonly needs: readonly string[];
  /** Suggestions that build on it. Rejecting it rejects them too. */
  readonly neededBy: readonly string[];
  /** Names of the edits of the suggestions in `needs` and `neededBy`, by the ids of those. A decision takes them along. */
  readonly linkedEdits: Readonly<Record<string, readonly string[]>>;
  /** What its maker said about it, such as a reason. */
  readonly data: Readonly<Record<string, Json>>;
  /** The places it changes, as they are now. The suggestion stays the same object while they only move. */
  readonly parts: readonly AuthoredPart[];
}

/** One comment entry inside an `AuthoredThread`. */
export interface AuthoredComment {
  readonly id: string;
  readonly author: string;
  readonly createdAt: number;
  readonly editedAt: number | null;
  /** Text, or rich content in a form that the app chooses. */
  readonly body: Json;
}
/** Comments about a suggestion, about a range of text, or about the whole document. */
export interface AuthoredThread {
  readonly id: string;
  readonly author: string;
  readonly createdAt: number;
  readonly changeId: string | null;
  /** The text it was about when it started. */
  readonly quote: string | null;
  readonly resolved: Readonly<{ by: string; at: number }> | null;
  /** The oldest one first. */
  readonly comments: readonly AuthoredComment[];
}
