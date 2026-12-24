import type {
  CapabilitySlot,
  CommitAdmission,
  CommitDraft,
  Descendant,
  DocumentValue,
  EditorLensPort,
  PluginHandle,
  PluginNode,
} from '../core';
import type { ProjectedTxWrapper } from '../core/commit-pipeline';
import type { EditorLensTextSpec } from './text-mask';

/** Context supplied to block-level EditorLens callbacks. */
export interface EditorLensBlockContext<TPrepared = undefined> {
  readonly path?: readonly number[];
  readonly prepared?: TPrepared;
  readonly root: string;
}

/** Structured block selection and write-confinement specification. */
export interface EditorLensBlocksSpec<TPrepared = undefined> {
  /** Expose the block children of one uniquely identified top-level element. */
  readonly hoist?: string;
  /** Transform inserted blocks before the normal visibility and grant checks. */
  readonly prepareInsert?: (node: Descendant) => Descendant;
  readonly canInsert?: (
    node: Descendant,
    ctx: EditorLensBlockContext<TPrepared>
  ) => boolean;
  readonly canRemove?: (
    block: import('../core').ElementNode,
    ctx: EditorLensBlockContext<TPrepared>
  ) => boolean;
  readonly readOnly?: boolean;
  readonly select?: (
    blocks: readonly Descendant[],
    ctx: EditorLensBlockContext<TPrepared>
  ) => readonly number[];
  readonly where?: (
    block: any,
    ctx?: EditorLensBlockContext<TPrepared>
  ) => boolean;
  readonly writable?: (
    block: import('../core').ElementNode,
    ctx: EditorLensBlockContext<TPrepared>
  ) => boolean;
}

/** Structured element-level filtering specification. */
export interface EditorLensElementsSpec<TPrepared = undefined> {
  readonly where?: (
    block: any,
    ctx: {
      readonly path: any;
      readonly prepared: TPrepared;
      readonly root: string;
    }
  ) => boolean;
}

/** Structured root visibility and mutation policy specification. */
export interface EditorLensRootsSpec<TPrepared = undefined> {
  readonly allow?: (
    rootName: string,
    ctx: { readonly prepared: TPrepared }
  ) => boolean;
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
export interface LensDefinition<TPrepared = undefined> {
  readonly allowWrite?: (draft: CommitDraft) => CommitAdmission;
  readonly blocks?:
    | ((block: Descendant) => boolean)
    | EditorLensBlocksSpec<TPrepared>;
  readonly elements?: EditorLensElementsSpec<TPrepared>;
  readonly name?: string;
  readonly prepare?: (doc: DocumentValue) => TPrepared;
  readonly projectMeta?: (
    meta: Readonly<Record<string, unknown>>
  ) => Readonly<Record<string, unknown>>;
  readonly projectNodes?: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectRecords?: (
    records: NonNullable<DocumentValue['records']>
  ) => NonNullable<DocumentValue['records']>;
  readonly readOnly?: boolean;
  readonly records?:
    | ((collection: string, id: string, value: unknown) => boolean)
    | EditorLensRecordsSpec;
  readonly roots?:
    | ((rootName: string) => boolean)
    | EditorLensRootsSpec<TPrepared>;
  readonly scopeTags?: readonly string[];
  readonly stateFields?: 'allow' | 'deny' | readonly string[];
  readonly text?: EditorLensTextSpec;
}

/** Compiled editor lens exposing its capability slot, plugin, write check, and project helpers. */
export interface EditorLens extends EditorLensPort {
  readonly '~lens.handle': true;
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly capabilityId?: symbol;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition: LensDefinition<any>;
  readonly name: string;
  readonly plugin: PluginNode & PluginHandle<any>;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectSelection?: (
    rawSel: import('../core').Selection | null,
    rawView: import('../core').ReadView,
    projDoc: DocumentValue,
    session?: import('../core').InternalSession,
    parent?: number
  ) => import('../core').Selection | null;
  readonly projectTransaction?: ProjectedTxWrapper;
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
  readonly scopeTags?: readonly string[];
}
