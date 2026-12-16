import type {
  AnyPluginHandle,
  CapabilitySlot,
  CommitAdmission,
  CommitDraft,
  Descendant,
  DocumentValue,
  EditorLensPort,
} from '../core';
import type { EditorLensTextSpec } from './text-mask';

/** Context supplied to block-level EditorLens callbacks. */
export interface EditorLensBlockContext {
  readonly root: string;
}

/** Structured block selection and write-confinement specification. */
export interface EditorLensBlocksSpec {
  readonly canInsert?: (
    node: Descendant,
    ctx: EditorLensBlockContext
  ) => boolean;
  readonly canRemove?: (
    block: import('../core').ElementNode,
    ctx: EditorLensBlockContext
  ) => boolean;
  readonly readOnly?: boolean;
  readonly select?: (
    blocks: readonly Descendant[],
    ctx: EditorLensBlockContext
  ) => readonly number[];
  readonly writable?: (
    block: import('../core').ElementNode,
    ctx: EditorLensBlockContext
  ) => boolean;
}

/** Structured root visibility and mutation policy specification. */
export interface EditorLensRootsSpec {
  readonly allow?: (rootName: string) => boolean;
  readonly allowCreate?: boolean;
  readonly allowDelete?: boolean;
}

/** Per-collection record filtering and projection specification. */
export interface RecordLensSpec {
  readonly fields?: readonly string[];
  readonly project?: (record: unknown, id: string) => unknown;
  readonly readOnly?: boolean;
  readonly where?: (record: unknown, id: string) => boolean;
}

/** Compiled handle describing access and filtering rules for one record collection. */
export interface RecordLensHandle {
  readonly collection: string;
  readonly name: string;
  readonly readOnly: boolean;
  readonly spec: RecordLensSpec;
}

/** Structured multi-collection record access specification. */
export interface EditorLensRecordsSpec {
  readonly defaultAccess?: 'allow' | 'deny' | 'read-only';
  readonly sets?: readonly RecordLensHandle[];
}

/** Declarative specification of a read-projection and write-confinement lens. */
export interface LensDefinition {
  readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  readonly blocks?: ((block: Descendant) => boolean) | EditorLensBlocksSpec;
  readonly name?: string;
  readonly projectMeta?: (
    meta: Readonly<Record<string, unknown>>
  ) => Readonly<Record<string, unknown>>;
  readonly projectNodes?: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectRecords?: (
    records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  ) => Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly readOnly?: boolean;
  readonly records?:
    | ((collection: string, id: string, value: unknown) => boolean)
    | EditorLensRecordsSpec;
  readonly roots?: ((rootName: string) => boolean) | EditorLensRootsSpec;
  readonly scopeTags?: readonly string[];
  readonly stateFields?: 'allow' | 'deny' | readonly string[];
  readonly text?: EditorLensTextSpec;
}

/** Compiled editor lens exposing its capability slot, plugin, write check, and project helpers. */
export interface EditorLens extends EditorLensPort {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition: LensDefinition;
  readonly name: string;
  readonly plugin: AnyPluginHandle;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
  readonly scopeTags?: readonly string[];
}
