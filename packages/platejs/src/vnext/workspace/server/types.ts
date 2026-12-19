import type { DocumentValue } from '../../core';
import type { SensitivityLabel } from '../../core/sensitivity';
import type {
  DocId,
  DocSummary,
  ShapeCursor,
  ShapeSpec,
  WorkspaceShapeOp,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import type { WorkspaceGrant } from './acl';
import type {
  WorkspaceServerStorage,
  WorkspaceServerStorageEntry,
} from './storage';

/** Input accepted by `WorkspaceSyncServer.putDocument`. */
export interface WorkspacePutDocumentInput {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly docId?: string;
  readonly document?: DocumentValue;
  readonly id?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly sensitivity?: SensitivityLabel;
  readonly tags?: readonly string[];
  readonly title?: string;
  readonly updatedAt?: number;
}

/** Request payload for `WorkspaceSyncServer.syncShape`. */
export interface WorkspaceShapeSyncRequest {
  readonly cursor?: ShapeCursor | null;
  readonly grant: WorkspaceGrant;
  readonly shape: ShapeSpec;
}

/** Response returned by `WorkspaceSyncServer.syncShape`. */
export type WorkspaceShapeSyncResult =
  | Readonly<{
      control: 'up-to-date';
      cursor: ShapeCursor;
      docs: readonly DocSummary[];
      grantGeneration: number;
      ops: readonly WorkspaceShapeOp[];
    }>
  | Readonly<{
      control: 'must-refetch';
      grantGeneration: number;
      handle: string;
      reason: 'acl-changed' | 'compacted' | 'shape-changed';
    }>;

/** Peer connection handle returned by `WorkspaceSyncServer.connect`. */
export interface WorkspacePeerHandle {
  readonly close: () => void;
  readonly peerId: string;
  readonly send: (message: WorkspaceWireClientMessage) => Promise<void>;
}

/** Authentication payload presented when connecting a peer to a `WorkspaceSyncServer`. */
export interface WorkspaceAuthRequest {
  readonly actor: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly token?: string;
}

/** Configuration options for `createWorkspaceSyncServer`. */
export interface CreateWorkspaceSyncServerOptions<TEditor = unknown> {
  readonly authorize?: (
    req: WorkspaceAuthRequest
  ) => WorkspaceGrant | null | Promise<WorkspaceGrant | null>;
  readonly createEditor?: (ctx: {
    readonly docId: DocId;
    readonly initialValue?: DocumentValue;
  }) => TEditor;
  readonly createId?: () => DocId;
  readonly maxLogEntries?: number;
  readonly maxPeerSubscriptions?: number;
  readonly onAdmit?: (ctx: {
    readonly docId: DocId;
    readonly grant: WorkspaceGrant;
    readonly op: 'delete' | 'put';
    readonly summary?: DocSummary;
  }) =>
    | Promise<{ readonly allow: boolean; readonly reason?: string }>
    | { readonly allow: boolean; readonly reason?: string };
  readonly projection?: {
    readonly compute?: (
      ctx: {
        readonly value: () => DocumentValue;
        readonly [key: string]: unknown;
      },
      docId: DocId
    ) => Partial<DocSummary>;
    readonly project?: (
      doc: DocumentValue,
      docId: DocId
    ) => Partial<DocSummary>;
  };
  readonly storage?: WorkspaceServerStorage;
}

/** Authoritative multi-document Shape sync server enforcing project-before-filter ACLs. */
export interface WorkspaceSyncServer<_TEditor = unknown> {
  readonly connect: (
    req: {
      readonly actor?: string;
      readonly grant?: WorkspaceGrant;
      readonly token?: string;
    },
    handlers: Readonly<{
      onClose: (reason?: string) => void;
      onMessage: (message: WorkspaceWireServerMessage) => void;
    }>
  ) => WorkspacePeerHandle;
  readonly createDoc: (
    input: {
      readonly document?: DocumentValue;
      readonly id: string;
      readonly initialValue?: DocumentValue;
      readonly summary?: Readonly<Record<string, unknown>>;
    },
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry>;
  readonly deleteDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<boolean>;
  readonly destroy: () => void;
  readonly dispose: () => void;
  readonly getDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry | null>;
  readonly putDocument: (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry>;
  readonly syncShape: (
    request: WorkspaceShapeSyncRequest
  ) => Promise<WorkspaceShapeSyncResult>;
  readonly updateGrant: (
    peerId: string,
    nextGrant: WorkspaceGrant | null
  ) => void;
}
