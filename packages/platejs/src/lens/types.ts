import type {
  Change,
  DocumentJSON,
  EditorState,
  ElementNode,
  Json,
  NodeJSON,
  NodeKey,
  PluginHandle,
  PluginNode,
} from '../core';
import type { EditorLensTextSpec } from './text-mask';

/** Write admission outcome returned by lens write checks. */
export type LensWriteAdmission =
  | Readonly<{ allow: true }>
  | Readonly<{ allow: false; reason?: string }>;

/** Context passed to lens write-confinement checks on kernel commits. */
export interface LensWriteContext {
  readonly change: Change;
  readonly next: EditorState;
  readonly start: EditorState;
}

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
  readonly prepareInsert?: (node: NodeJSON) => NodeJSON;
  readonly canInsert?: (
    node: NodeJSON,
    ctx: EditorLensBlockContext<TPrepared>
  ) => boolean;
  readonly canRemove?: (
    block: ElementNode,
    ctx: EditorLensBlockContext<TPrepared>
  ) => boolean;
  readonly readOnly?: boolean;
  readonly select?: (
    blocks: readonly NodeJSON[],
    ctx: EditorLensBlockContext<TPrepared>
  ) => readonly number[];
  readonly where?: (
    block: NodeJSON,
    ctx?: EditorLensBlockContext<TPrepared>
  ) => boolean;
  readonly writable?: (
    block: ElementNode,
    ctx: EditorLensBlockContext<TPrepared>
  ) => boolean;
}

/** Structured element-level filtering specification. */
export interface EditorLensElementsSpec<TPrepared = undefined> {
  readonly where?: (
    block: NodeJSON,
    ctx: {
      readonly path: readonly number[];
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
  readonly allowWrite?: (context: LensWriteContext) => LensWriteAdmission;
  readonly blocks?:
    | ((block: NodeJSON) => boolean)
    | EditorLensBlocksSpec<TPrepared>;
  readonly elements?: EditorLensElementsSpec<TPrepared>;
  readonly name?: string;
  readonly prepare?: (doc: DocumentJSON) => TPrepared;
  readonly projectMeta?: (
    meta: Readonly<Record<string, Json>>
  ) => Readonly<Record<string, Json>>;
  readonly projectNodes?: (
    nodes: readonly NodeJSON[],
    root?: string
  ) => readonly NodeJSON[];
  readonly projectRecords?: (
    records: NonNullable<DocumentJSON['records']>
  ) => NonNullable<DocumentJSON['records']>;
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

/** Compiled editor lens exposing its plugin, write check, and project helpers. */
export interface EditorLens {
  readonly '~lens.handle': true;
  readonly blockParent?: (blocks: readonly NodeJSON[]) => number;
  /**
   * Whether `next` may replace `start`. Leave `change` out for a projection that no steps lead to, such as a pending
   * suggestion. The keys of the blocks that are in the way are added to `refused`, all of them and not only the first.
   */
  readonly checkWrite: (
    start: EditorState,
    next: EditorState,
    change?: Change,
    refused?: Set<NodeKey>
  ) => LensWriteAdmission;
  readonly createLensError: (message: string, code?: string) => Error;
  readonly definition: LensDefinition<unknown>;
  readonly isIdentity?: boolean;
  /** The lenses that this one was composed of. Their rules count, each on its own. */
  readonly members?: readonly EditorLens[];
  readonly name: string;
  readonly plugin: PluginNode & PluginHandle;
  readonly prepareInsert?: (node: NodeJSON) => NodeJSON;
  readonly project: (
    nodes: readonly NodeJSON[],
    root?: string
  ) => readonly NodeJSON[];
  readonly projectValue: (value: DocumentJSON) => DocumentJSON;
  readonly readOnly: boolean;
  readonly scopeTags?: readonly string[];
}
