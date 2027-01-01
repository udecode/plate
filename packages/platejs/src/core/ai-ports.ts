import type {
  EditorState,
  Ledger,
  Lens,
  Result,
  Transaction,
} from '../kernel/model';
import type { Editor } from './editor';
import { defineFacet } from './facet';
import type {
  DocumentJSON,
  ElementNode,
  Json,
  NodeJSON,
  NodeKey,
  Span,
  Turn,
} from './types';

/**
 * Synchronous proposal admission context provided by review plugins so write guards
 * can inspect the active proposal transaction without importing `authored/`.
 */
export interface ProposalScope {
  /** Returns the active proposal transaction whose base matches `state`, if any. */
  readonly proposal: (state: EditorState) => Transaction | undefined;
}

/** Facet exposing the active proposal transaction to Layer 3 write guards. */
export const proposalScopeFacet =
  /*#__PURE__*/
  defineFacet<ProposalScope>('core.proposalScope');

/** The JSON Schema of what a tool takes. */
export type JsonSchema = Readonly<Record<string, Json>>;
/** The schema of an object that has only these fields. */
export const objectSchema = (
  properties: JsonSchema,
  required: readonly string[] = []
): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  ...(required.length && { required: [...required] }),
});

/** Why an agent's read or write was refused. A hidden block and a missing one give the same code. */
export type AgentRefusalCode =
  | 'aborted'
  | 'denied'
  | 'invalid'
  | 'limit'
  | 'locked'
  | 'not_found'
  | 'stale'
  | 'unchanged';

/** A block as the agent's lens shows it. */
export interface AgentBlock {
  readonly id: string;
  /** Where the block is stored. Null when the lens shows it changed or when it cannot be told which one it is. */
  readonly key: NodeKey | null;
  readonly node: ElementNode;
  readonly revision: string;
}

/** Wraps what a transaction does. It is refused when a lens does not let that be written. */
export type Confine = <T>(
  run: (tx: Transaction) => T
) => (tx: Transaction) => T;

/** What a tool can see. The editor behind it is not redacted, so only tools of a plugin that keeps to `block` and `value` use it. */
export interface AgentToolContext {
  readonly access: 'edit' | 'suggest';
  readonly authorId: string;
  readonly editor: Editor;
  /** Whether a lens limits what the agent sees. Then what cannot be told apart from hidden text stays hidden too. */
  readonly isConfined: boolean;
  readonly signal?: AbortSignal | undefined;
  /** The document as the lens shows it, with the pending suggestions in it. */
  readonly value: DocumentJSON;
  /** A block that the lens shows, at any depth. */
  readonly block: (id: string, root?: string) => AgentBlock | null;
  /** The top-level block that the lens shows for a stored one or for what is around it. */
  readonly blockAt: (key: NodeKey) => AgentBlock | null;
  /**
   * For each transaction of a tool, as `editor` does not know the lens. A lens with read-only blocks refuses all of them,
   * also what only hangs on a block, such as a comment.
   */
  readonly confine: Confine;
  /** Whether the lens shows all that a suggestion changes. */
  readonly isShown: (changeId: string) => boolean;
  /** A document as the lens shows it. Also one that a plugin made, with records in it of what it keeps somewhere else. */
  readonly project: (value: DocumentJSON) => DocumentJSON;
  /** Ends the call. The agent answers with the code and the reason. */
  readonly refuse: (
    code: AgentRefusalCode,
    reason: string,
    blockId?: string
  ) => never;
}

/** A tool that a model can call. Plugins provide theirs through `agentToolFacet`. */
export interface AgentTool {
  readonly description: string;
  /** `edit` changes the document, and an agent that may only suggest does not get it. */
  readonly effect: 'edit' | 'read' | 'suggest';
  readonly input: JsonSchema;
  /** Whether the editor has what the tool is about. Without this every editor does. */
  readonly isOffered?: (editor: Editor) => boolean;
  readonly name: string;
  /** Takes what the model sent, after it was checked against `input`. */
  run(context: AgentToolContext, input: Json): Json | Promise<Json>;
}

/** The tools that plugins add to every agent of an editor. */
export const agentToolFacet =
  /*#__PURE__*/
  defineFacet<AgentTool>('core.agentTool');

/** The records in which suggestions keep what their makers said about them. They become part of the document with the suggestion. */
export const SUGGESTED = 'authored';

/** Who made a suggestion, and why. A plugin can say more, by names of its own. */
export type SuggestionNote = Readonly<Record<string, Json>> &
  Readonly<{ authorId: string; reason?: string }>;

/** The suggestions of an editor, for code that must work without them too. */
export interface SuggestionPort {
  /** What is known about a suggestion without working out the document it makes. */
  about(editor: Editor, id: string): SuggestionNote;
  /** Puts a suggestion into the document or drops it, with those that hang on it. */
  decide(editor: Editor, id: string, action: 'accept' | 'reject'): Result<void>;
  ledger(editor: Editor): Ledger;
  propose(
    editor: Editor,
    run: (tx: Transaction) => void,
    options: Readonly<{ data: SuggestionNote; on: Lens }>
  ): Result<void> & Readonly<{ id: string }>;
  withdraw(editor: Editor, id: string): Turn;
}

/** Provided by the review plugin. */
export const suggestionFacet =
  /*#__PURE__*/
  defineFacet<SuggestionPort>('core.suggestion');

/** What a comment thread is about when that is a suggestion, which can come in several parts. */
export type CommentedChange = Readonly<{
  id: string;
  /** The first edit of the suggestion, since an id that somebody chose can be used again. */
  incarnation?: string;
  members?: ReadonlyArray<Readonly<{ id: string }>>;
  type: 'change';
}>;
type Told = Readonly<{
  /** Who it is by, when that is not the user of the editor. */
  author?: string;
  body: readonly NodeJSON[];
  data?: Readonly<Record<string, Json>>;
}>;
/** A comment thread, for code that must work without comments too. */
export interface CommentedThread {
  readonly data?: Readonly<Record<string, unknown>>;
  /** The text it was about when it started. */
  readonly excerpt: string;
  readonly id: string;
  readonly messages: ReadonlyArray<
    Readonly<{
      body: readonly NodeJSON[];
      createdAt: string;
      editedAt?: string;
      id: string;
      reactions?: ReadonlyArray<
        Readonly<{ emoji: string; userIds: readonly string[] }>
      >;
      userId: string;
    }>
  >;
  readonly resolution: Readonly<{
    resolvedAt: string | null;
    userId?: string | null;
  }> | null;
  readonly target: CommentedChange | Readonly<{ type: 'range' }>;
  readonly userId: string;
}
type Written = Promise<
  | Readonly<{ status: 'applied'; value: string }>
  | Readonly<{ status: 'aborted' | 'invalid' | 'rejected' | 'stale' }>
>;
/** The comments of an editor. They are no part of its document. */
export interface CommentPort {
  /** Where a thread is now. Text has ranges only while the document has some of it. */
  attachment(
    id: string,
    editor: Editor
  ): Readonly<{
    quote?: string;
    ranges?: readonly Span[];
    status: string;
  }> | null;
  getThread(id: string): CommentedThread | undefined;
  getThreads(): readonly CommentedThread[];
  /** Changes a thread. The result of a reply has its id. */
  send(
    id: string,
    edit:
      | (Told & Readonly<{ kind: 'reply' }>)
      | Readonly<{ body: Told['body']; kind: 'edit'; message: string }>
      | Readonly<{ kind: 'delete'; message: string }>
      | Readonly<{ kind: 'reopen' | 'resolve' }>,
    options?: Readonly<{ signal?: AbortSignal | undefined }>
  ): Written;
  /** Starts a thread about some text or a suggestion. The result has its id. */
  start(
    about: CommentedChange | Span,
    told: Told,
    editor: Editor,
    options?: Readonly<{ signal?: AbortSignal | undefined }>
  ): Written;
}

/** Provided by the comments plugin. */
export const commentFacet =
  /*#__PURE__*/
  defineFacet<(editor: Editor) => CommentPort>('core.comment');

/** Converts blocks to Markdown and back, and keeps going where Markdown cannot say something. */
export interface MarkdownPort {
  encode(editor: Editor, nodes: readonly NodeJSON[]): string;
  parse(editor: Editor, text: string): readonly NodeJSON[] | null;
  /**
   * Reads text with `<tag ref="..." />` in the place of blocks that are not in it. Those come back as their refs, between
   * the blocks that were written. Null also when one of them is inside of a block.
   */
  parts(
    editor: Editor,
    text: string,
    tag: string
  ): ReadonlyArray<readonly NodeJSON[] | string> | null;
  /** Reads text that is still being written. */
  stream(editor: Editor): Readonly<{
    finish(): readonly NodeJSON[] | null;
    set(text: string): readonly NodeJSON[] | null;
  }>;
}

/** Provided by the Markdown plugin. Without it, text is read and written plain. */
export const markdownReadFacet =
  /*#__PURE__*/
  defineFacet<MarkdownPort>('core.markdownRead');
