import type { Json, NodeJSON } from '../kernel/model';

export type { StillStep } from '../kernel/model/bulk';
export type { Block } from '../kernel/model/slice';
export type {
  Anchor,
  CapabilitySlot,
  Change,
  Doc,
  DocumentJSON,
  DocumentSession,
  DOMSpec,
  EditorState,
  Json,
  Ledger,
  Lens,
  Mapping,
  NodeJSON,
  NodeKey,
  Point,
  Program,
  Receipt,
  Result,
  Rule,
  Selection,
  Slice,
  Span,
  Step,
  Transaction,
  Turn,
} from '../kernel/model';

/** A node with children, or a void node. */
export type ElementNode = Extract<NodeJSON, { type: string }>;
/** A run of text. Its other properties are its marks, as `Props`. */
export type TextNode = Extract<NodeJSON, { text: string }>;
/** Readonly JSON property map carried on elements and marks. */
export type Props = Readonly<Record<string, Json>>;
/** Options of an update. Edits of one `group` made in a row are one undo step. */
export interface UpdateMeta {
  readonly tags?: readonly string[];
  readonly group?: string;
  /** False keeps the update out of the undo history. */
  readonly save?: boolean;
  /** True joins the last undo step, and false never does. */
  readonly merge?: boolean;
}

/** Whether a node is an element. */
export const isElementNode = (node: unknown): node is ElementNode =>
  typeof node === 'object' &&
  node !== null &&
  typeof (node as { type?: unknown }).type === 'string';
/** Whether a node is a run of text. */
export const isTextNode = (node: unknown): node is TextNode =>
  typeof node === 'object' &&
  node !== null &&
  typeof (node as { text?: unknown }).text === 'string';
