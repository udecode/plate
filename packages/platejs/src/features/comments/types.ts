import type {
  Anchor,
  Editor,
  Ledger,
  NodeJSON,
  NodeKey,
  Span,
} from '../../core';
import type { CommentStore } from './store';

/** What the plugin of suggestions tells about one of them. */
export interface AuthoredChangeBridgeLike {
  readonly ledger?: Pick<Ledger, 'project'>;
  readonly change?: (
    id: string,
    incarnation?: string
  ) => { readonly ranges?: readonly Span[] } | null | undefined;
  readonly groupOf?: (id: string) => { readonly id: string } | null | undefined;
  readonly outcome?: (
    id: string,
    incarnation?: string
  ) => CommentChangeTargetStatus | null | undefined;
}

/** JSON-compatible metadata value stored on a comment thread or message. */
export type CommentDataValue =
  | boolean
  | null
  | number
  | string
  | CommentDataList
  | CommentData;

/** Readonly array of JSON-compatible comment metadata values. */
export interface CommentDataList extends ReadonlyArray<CommentDataValue> {}

/** Key-value metadata map attached to a comment thread or message. */
export interface CommentData {
  readonly [key: string]: CommentDataValue | undefined;
}

/** Rich-text node array representing the body of a comment message. */
export type CommentBodyValue = readonly NodeJSON[];

/** An emoji on a message, and the users who put it there. */
export type CommentReaction = Readonly<{
  emoji: string;
  userIds: readonly string[];
}>;

/** Single authored message inside a comment thread. */
export type CommentMessage = Readonly<{
  body: CommentBodyValue;
  createdAt: string;
  data?: CommentData;
  editedAt?: string;
  id: string;
  reactions?: readonly CommentReaction[];
  userId: string;
}>;

/** Tracked-change member reference associated with a change-targeted comment thread. */
export type CommentChangeMember = Readonly<{
  id: string;
  incarnations?: readonly string[];
}>;

/** Target descriptor attaching a comment thread to a text range or tracked change. */
export type CommentTarget =
  | Readonly<{ type: 'range' }>
  | Readonly<{
      id: string;
      incarnation?: string;
      members?: readonly CommentChangeMember[];
      type: 'change';
    }>;

/** Resolution timestamp and actor metadata for a resolved comment thread. */
export type CommentResolution = Readonly<{
  resolvedAt: string | null;
  userId: string | null;
}> | null;

/** Lifecycle status of a tracked change targeted by a comment thread. */
export type CommentChangeTargetStatus =
  | 'accepted'
  | 'contested'
  | 'deleted'
  | 'pending'
  | 'rejected'
  | 'unavailable'
  | 'withdrawn';

/** Resolved live document range or tracked-change attachment for a comment thread. */
export type CommentAttachment =
  | Readonly<{
      elementId: string | null;
      /** Whether some of the text is gone. */
      isPartial: boolean;
      quote: string;
      /** The first of `ranges`. */
      range: Span;
      /** Each part of the text, in order. What somebody typed or moved in between is in none of them. */
      ranges: readonly Span[];
      status: 'attached';
      type: 'range';
    }>
  | Readonly<{
      /**
       * `detached` when the text was deleted, which undo can bring back. `waiting` when it is newer than this copy of the
       * document. `unavailable` when the document has nothing like it.
       */
      status: 'detached' | 'unavailable' | 'waiting';
      type: 'range';
    }>
  | Readonly<{
      activeChangeId: string | null;
      groupId: string | null;
      id: string;
      incarnation?: string;
      locations: ReadonlyArray<Readonly<{ changeId: string; range: Span }>>;
      members?: readonly CommentChangeMember[];
      ranges: readonly Span[];
      status: CommentChangeTargetStatus;
      type: 'change';
    }>;

/** Block element ID and character offset marking one end of a comment anchor. */
export type CommentAnchorEndpoint = Readonly<{
  elementId: string;
  offset: number;
}>;

/** Exact quoted text and surrounding context used to reanchor comments. */
export type CommentAnchorQuote = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

/** One run of the text that a comment is about. Its start is also its end for a comment on a place without text. */
export type CommentAnchorPart = Readonly<{
  end: CommentAnchorEndpoint;
  quote: CommentAnchorQuote;
  start: CommentAnchorEndpoint;
}>;

/** Persistent document anchor locating a range-targeted comment thread. */
export type CommentAnchor = CommentAnchorPart &
  Readonly<{
    /** What the letters were called before somebody cut and pasted them, the last time first. An undo brings them back. */
    before?: readonly Anchor[];
    /** Names the letters themselves. The other fields are only for a document with other names, as after an export. */
    docAnchor?: Anchor;
    /** Whether the quote went away together with the message that picked it. Then no later place has one either. */
    erased?: true;
    /** The parts after the first one, when something else was written between them. */
    more?: readonly CommentAnchorPart[];
    /** The last edit of the room that the anchor can be about. */
    order?: number;
    revision?: string;
    root?: string;
    /** Whether some of the text was only suggested. The quote is not looked for then, as it can be about other text. */
    suggested?: true;
    /** The only copy of the document that knows `docAnchor`, when no room gave the names of its text. */
    visit?: string;
  }>;

/** Map of comment thread IDs to their persistent document anchors. */
export type CommentAnchors = Readonly<Record<string, CommentAnchor>>;

/** Comment thread containing messages, target metadata, and resolution state. */
export type CommentThread = Readonly<{
  createdAt: string;
  data?: CommentData;
  excerpt: string;
  id: string;
  messages: readonly CommentMessage[];
  resolution: CommentResolution;
  target: CommentTarget;
  userId: string;
  version?: number;
}>;

/** Draft comment anchor awaiting submission in the editor. */
export type PendingComment = Readonly<{
  excerpt: string;
  id: string;
}>;

/** Serializable bundle of comment threads and their persistent anchors. */
export type SavedComments = Readonly<{
  anchors: CommentAnchors;
  threads: readonly CommentThread[];
}>;

/** Diagnostic issue reported while loading saved comment threads or anchors. */
export type CommentsLoadIssue = Readonly<{
  code:
    | 'duplicate-thread'
    | 'invalid-anchor'
    | 'invalid-thread'
    | 'orphan-anchor';
  id: string | null;
}>;

/** Target specifier for creating a comment thread on a range, element, or change. */
export type CreateCommentThreadTarget =
  | Readonly<{ range?: Span; type: 'range' }>
  | Readonly<{
      id: string;
      occurrence?: number;
      quote?: string;
      root?: string;
      type: 'element';
    }>
  | Extract<CommentTarget, { type: 'change' }>;

/** Abort signal and author options passed to comment mutation commands. */
export type CommentMutationOptions = Readonly<{
  signal?: AbortSignal;
  /** Who the message is by, when it is not the user of this editor, as for an assistant. */
  userId?: string;
}>;

/** Input payload for creating a new comment thread on a target. */
export type CreateCommentThreadInput = CommentMutationOptions &
  Readonly<{
    body: CommentBodyValue | string;
    data?: CommentData;
    excerpt?: string;
    target: CreateCommentThreadTarget;
  }>;

/** Validation failure code explaining why a comment mutation was rejected locally. */
export type CommentInvalidReason =
  | 'ambiguous-quote'
  | 'anchor-unavailable'
  | 'element-not-found'
  | 'empty-body'
  | 'empty-range'
  | 'invalid-data'
  | 'invalid-occurrence'
  | 'invalid-range'
  | 'invalid-target'
  | 'message-not-found'
  | 'no-pending-comment'
  | 'not-resolved'
  | 'occurrence-out-of-range'
  | 'quote-not-found'
  | 'root-not-found'
  | 'thread-not-found'
  | 'thread-resolved';

/** Outcome returned by a comment mutation command. */
export type CommentMutationResult<T = undefined> =
  | Readonly<{ status: 'applied'; value: T }>
  | Readonly<{ status: 'aborted' }>
  | Readonly<{ reason: CommentInvalidReason; status: 'invalid' }>
  | Readonly<{ code?: string; status: 'rejected' }>
  | Readonly<{ status: 'stale' }>;

/** Snapshot of loaded comment thread IDs, visibility, pending draft, and issues. */
export type CommentsSnapshot = Readonly<{
  issues: readonly CommentsLoadIssue[];
  pending: PendingComment | null;
  threadIds: readonly string[];
  visibleThreadIds: readonly string[];
}>;

/** Event payload listing comment thread IDs affected by a change. */
export type CommentsChange = Readonly<{
  ids: readonly string[];
}>;

/** Per-view state tracking which comment thread IDs are currently active. */
export type CommentsPluginViewState = Readonly<{
  activeIds: readonly string[];
}>;

/** Source and destination editor options for fitting a comment body. */
export type FitCommentBodyOptions = Readonly<{
  from?: Editor;
  to: Editor;
}>;

/** Configuration options for the headless comments plugin. */
export interface CommentsPluginOptions {
  /** Names this copy of the editor in the store. A store that knows its writers, as an encrypted one does, says which. */
  readonly actorId?: string;
  /**
   * Shown until the store answers. Without a store, comments in memory begin with them. A function gets the new editor, for
   * comments whose places are positions in its document, as those of a Word file are.
   */
  readonly initialComments?:
    | SavedComments
    | ((editor: Editor) => SavedComments)
    | null;
  /** The plugin has no state to begin with. Its comments are in `initialComments`, so that one in here is an error. */
  readonly initialState?: never;
  /** Where the comments are. Without one they are in memory and go with the editor. */
  readonly store?: CommentStore | null;
}

/** Comment threads whose place in the document could be another one, and why. */
export type AttachmentChange = CommentsChange & {
  readonly nodeKeys: readonly NodeKey[];
  readonly reason: 'editor' | 'comments';
};
