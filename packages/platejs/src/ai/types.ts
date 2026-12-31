import type {
  AgentRefusalCode,
  AgentTool,
  DocumentJSON,
  ElementNode,
  Json,
  JsonSchema,
  NodeJSON,
  Selection,
} from '../core';
import type { EditorLens } from '../lens';

/** What an agent may see. `allow-all` has to be said, so that no document is shown to a model by accident. */
export type AIVisibilityLens = 'allow-all' | EditorLens;

/** A block as an agent reads it, with the pending suggestions in it. */
export type AIBlock = Readonly<{
  id: string;
  type: string;
  markdown: string;
  /** Which characters of the Markdown these are, when the block is longer than one read takes. */
  part?: Readonly<{ from: number; of: number }>;
  /** What an adapter in `blocks` reads from the block. */
  data?: Json;
  /** Goes with an edit of the block. The edit is refused when the block reads otherwise by then. */
  revision: string;
  isWritable: boolean;
  suggestions?: ReadonlyArray<
    Readonly<{
      id: string;
      authorId: string;
      /** What it takes out and puts in. */
      summary: string;
      reason?: string;
    }>
  >;
}>;

/** What to read. The first blocks of the main part when nothing is said. */
export type AIReadQuery = Readonly<{
  ids?: readonly string[];
  /** A named part of the document, such as a tab. The main part when omitted. */
  root?: string;
  /** Only blocks with this text in them, in any case. */
  find?: string;
  /** Only headings. */
  outline?: boolean;
  /** Only blocks with suggestions: any, or those that this agent made. Deleted blocks are in the list too. */
  suggestions?: 'all' | 'mine';
  /** Adds what the person has selected. */
  selection?: boolean;
  /** Goes on where the last read stopped, also inside a long block. */
  cursor?: string;
  limit?: number;
  maxChars?: number;
}>;
/** Text that is selected, and the blocks it is in. */
export type AISelection = Readonly<{
  text: string;
  blockIds: readonly string[];
}>;
/** Blocks and optional selection returned from reading an editor. */
export type AIRead = Readonly<{
  ok: true;
  blocks: readonly AIBlock[];
  selection?: AISelection | null;
  nextCursor: string | null;
}>;

/** What goes into the document: Markdown, or the data of a block that has an adapter in `blocks`. */
export type AIContent =
  | Readonly<{ markdown: string; block?: never }>
  | Readonly<{
      block: Readonly<{ type: string; input: Json }>;
      markdown?: never;
    }>;
/** An edit of one block, as it was read. */
export type AIEdit = Readonly<{
  blockId: string;
  revision: string;
  root?: string;
}> &
  (
    | Readonly<{ mode: 'delete' }>
    | (Readonly<{ mode: 'insert_after' | 'insert_before' | 'replace' }> &
        AIContent)
    | Readonly<{
        mode: 'text';
        find: string;
        text: string;
        /** Which one, from 1, when the text is there more than once. */
        nth?: number;
      }>
  );
/** What a draft writes. Offsets count the letters of the text of the block. */
export type AITarget = Readonly<{ root?: string }> &
  (
    | Readonly<{
        kind: 'blocks';
        ids: readonly string[];
        /** Those of the blocks that have to stay. The answer has `<Locked ref="id" />` in their place. */
        locked?: readonly string[];
      }>
    | Readonly<{ kind: 'text'; id: string; from: number; to: number }>
    | Readonly<{ kind: 'cells'; ids: readonly string[] }>
  );

/** The blocks come back as they read now, so that the next edit needs no second read. */
export type AIWritten = Readonly<{
  ok: true;
  /** The suggestion that was made, or null after a direct edit. */
  changeId: string | null;
  blocks: readonly AIBlock[];
}>;
/** One refusal for reads, edits, drafts and tools. Hidden and missing blocks are both `not_found`. */
export type AIRefusal = Readonly<{
  ok: false;
  code: AgentRefusalCode;
  blockId?: string;
  reason: string;
}>;
/** Delivery mode, review reason, and idempotency key for an AI write. */
export type AIWriteOptions = Readonly<{
  /** Never wider than the `access` of the agent. */
  delivery?: 'direct' | 'suggest';
  /** Why, for the person who reviews it. */
  reason?: string;
  /** The same key writes once, also after a retry. */
  key?: string;
}>;
/** Write options plus placement when landing a completed AI draft. */
export type AIFinishOptions = AIWriteOptions &
  Readonly<{
    /** `below` puts the answer under the target, which stays as it is. `replace` when omitted. */
    place?: 'below' | 'replace';
  }>;

/** The whole answer so far, or one answer for each table cell. */
export type AIAnswer = Readonly<Record<string, string>> | string;
/** An answer that is still being written. The document changes when it is finished. */
export interface AIDraft {
  readonly ok: true;
  snapshot(): Readonly<{
    status: 'done' | 'streaming';
    nodes: readonly NodeJSON[];
  }>;
  subscribe(listener: () => void): () => void;
  /** `isDone` says that nothing comes after this. The preview is then what lands. */
  set(answer: AIAnswer, isDone?: boolean): void;
  /** Lands next to what people changed meanwhile. Changes to the same words are `stale`. */
  finish(options?: AIFinishOptions): AIRefusal | AIWritten;
  discard(): void;
}

/** What an agent does now and where, for a caret. A room peer passes it on with `syncSetPresence`. */
export type AIActivity = Readonly<{
  state: 'reading' | 'thinking' | 'writing';
  selection: Selection | null;
  label?: string;
}>;
/** Reactive store holding the agent's current editor activity state. */
export interface AIActivityStore {
  readonly get: () => AIActivity | null;
  readonly set: (next: AIActivity | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** What a model SDK needs of a tool. */
export type AITool = Pick<
  AgentTool,
  'description' | 'effect' | 'input' | 'name'
>;
/** Normalized tool invocation passed to approval hooks before execution. */
export type AIToolCall = Readonly<{
  name: string;
  input: Json;
  effect: AgentTool['effect'];
  key?: string;
}>;
/** Outcome returned by running an editor AI tool call. */
export type AIToolResult =
  | AIRead
  | AIRefusal
  | AIWritten
  | Readonly<{ ok: true; value: Json }>;
/** Lifecycle trace record emitted when an editor AI tool starts or finishes. */
export type AITraceEvent = Readonly<{
  authorId: string;
  tool: string;
  status: 'done' | 'refused' | 'started';
  code?: AgentRefusalCode;
  changeId?: string;
  blockIds?: readonly string[];
  ms?: number;
}>;
/** The most that one write may do. */
export type AILimits = Readonly<{
  blocks?: number;
  insertedBytes?: number;
  deletedBytes?: number;
}>;
/** Where results are kept by key. An agent that lives for one turn needs one that outlives it. */
export type AIKeyStore = Readonly<{
  get(
    key: string
  ): AIToolResult | Promise<AIToolResult | undefined> | undefined;
  set(key: string, result: AIToolResult): Promise<void> | void;
}>;
/** A block that a model reads and writes as data and not as Markdown, such as a chart. */
export type AIBlockInput = Readonly<{
  description: string;
  input: JsonSchema;
  /** Makes the block, or changes `current`. Null refuses the input. */
  build(
    input: Json,
    context: Readonly<{
      current: ElementNode | null;
      allowMediaUrl(url: string): boolean;
    }>
  ): NodeJSON | null;
  /** `document` is the document through the lens, for a block that keeps its state in a record. */
  read?(block: ElementNode, document: DocumentJSON): Json | null;
}>;

/** Configuration for creating an editor AI facade and its tool set. */
export type EditorAIOptions = Readonly<{
  /** What the agent sees and may change. A lens that the editor has already always counts too. */
  lens: AIVisibilityLens;
  authorId: string;
  /** `suggest` when omitted. */
  access?: 'edit' | 'suggest';
  /** Asked before each tool call. */
  allow?(
    call: AIToolCall,
    context: Readonly<{ signal?: AbortSignal }>
  ): Promise<boolean> | boolean;
  /** Remote media is refused when omitted. */
  allowMediaUrl?(url: string): boolean;
  /** Blocks that the agent reads and writes as data, by their types. */
  blocks?: Readonly<Record<string, AIBlockInput>>;
  /** The tools of the app. One with the name of a tool that is there takes its place. */
  tools?: readonly AgentTool[];
  /** The tools to offer, by their names. All of them when omitted. */
  only?: readonly string[];
  limits?: AILimits;
  keys?: AIKeyStore;
  onTrace?(event: AITraceEvent): void;
}>;
/** The one way for a model to read and write a document. */
export interface EditorAI {
  read(query?: AIReadQuery): AIRead | AIRefusal;
  /** Makes all of the edits in one go, or none of them. */
  edit(
    edits: readonly AIEdit[],
    options?: AIWriteOptions
  ): AIRefusal | AIWritten;
  /** Nothing reaches the document before `finish`, which says how it lands. */
  draft(target: AITarget): AIDraft | AIRefusal;
  /** Takes back a suggestion that this agent made. */
  withdraw(changeId: string): AIRefusal | AIWritten;
  /** `editor_read`, `editor_edit`, `editor_withdraw`, what plugins provide and what the app adds. */
  readonly tools: readonly AITool[];
  run(
    name: string,
    input: unknown,
    options?: Readonly<{ key?: string; signal?: AbortSignal }>
  ): Promise<AIToolResult>;
  readonly activity: AIActivityStore;
}
