import type { Editor } from '../core/editor';
import { recall } from '../core/recall';
import { createSignal, type Signal } from '../core/signal';
import { getPluginStore, type StateStore } from '../core/stores';
import type { Json } from '../core/types';
import type { SyncAccess } from './access';
import type { StoreOpener } from './browser-store';
import type { Client, SyncConnection } from './client';
import type { Store } from './log';
import type { Pen, Presence, SyncPeer } from './presence';
import type { Transport } from './transport';

/** An edit that the room refused, or whose place was gone. It is not in the document any more. */
export interface SyncKept {
  readonly id: string;
  readonly code: string;
  /** The text it would have written. */
  readonly text: string;
}
/** Something that the user may have to hear of, or the developer. */
export type SyncIssue =
  /** This copy did not agree with the room and loads the document again. */
  | Readonly<{ kind: 'restart'; error: Error }>
  /** The room has lost edits that it had confirmed. `missing` of them are gone for good. */
  | Readonly<{ kind: 'rollback'; repeated: number; missing: number }>
  /** Edits are not stored on this device any more. */
  | Readonly<{ kind: 'storage'; error: Error }>;
/** Reason why synced content triggered quarantine in `onContentError`. */
export type SyncContentErrorCode =
  | 'schema-mismatch'
  | 'unknown-node'
  | 'unknown-mark'
  | 'invalid-content';

/** Structured error passed to `SyncOptions.onContentError` when synced content violates the local schema. */
export class SyncContentError extends Error {
  override name = 'SyncContentError';
  readonly code: SyncContentErrorCode;
  readonly nodeType?: string | undefined;
  readonly mark?: string | undefined;
  readonly properties?: readonly string[] | undefined;
  readonly root?: string | undefined;

  constructor(
    code: SyncContentErrorCode,
    message: string,
    detail?: Readonly<{
      cause?: unknown;
      nodeType?: string | undefined;
      mark?: string | undefined;
      properties?: readonly string[] | undefined;
      root?: string | undefined;
    }>
  ) {
    super(
      message,
      detail?.cause !== undefined ? { cause: detail.cause } : undefined
    );
    this.code = code;
    this.nodeType = detail?.nodeType;
    this.mark = detail?.mark;
    this.properties = detail?.properties;
    this.root = detail?.root;
  }
}

/** Arguments delivered to `SyncOptions.onContentError` on a `null -> Error` quarantine transition. */
export interface SyncContentErrorContext {
  readonly editor: Editor;
  readonly error: SyncContentError;
  /** Pauses sync so this editor will not broadcast edits until restarted or re-enabled. */
  readonly disableSync: () => void;
}

/** Configuration options for SyncPlugin room connection, persistence, presence, and callbacks. */
export interface SyncOptions {
  /** The document, by the name that the host knows it by. */
  readonly room?: string;
  readonly transport?: Transport;
  /** Keeps the document on this device. Without it, edits that wait for a connection are gone with the page. */
  readonly store?: Store | StoreOpener;
  /** What others hear about this copy, until `syncSetPresence` says something else. */
  readonly presence?: Json;
  /** Milliseconds before the next connection, by the number of tries that failed. */
  readonly retry?: (attempt: number) => number;
  readonly onIssue?: (issue: SyncIssue) => void;
  /**
   * Called once when synced content violates this editor's declared schema or the room reports a schema mismatch.
   * Local edits, undo/redo, and presence broadcasts stay paused until compatible remote state arrives or plugins update.
   */
  readonly onContentError?: (context: SyncContentErrorContext) => void;
  /** Hears what the host sends with `Room.broadcast`. */
  readonly onText?: (text: string) => void;
}
/** Observable synchronization state snapshot tracked by SyncPlugin. */
export interface SyncState {
  /**
   * `loading` until this copy has the document of the room, then `live`, or `offline` and `joining` around a loss.
   * `stopped` is final: `error` says why, and `syncRestart` tries again.
   */
  readonly connection: SyncConnection;
  readonly error: string | null;
  /** What the room lets this user do. Null when it does not say, or not yet. */
  readonly access: SyncAccess | null;
  /** Whether this user can accept and reject suggestions. */
  readonly decide: boolean;
  /** Edits that the room has not confirmed yet. */
  readonly pending: number;
  readonly kept: readonly SyncKept[];
  readonly peers: readonly SyncPeer[];
  /** Active schema content error while this editor is quarantined, or null when healthy. */
  readonly contentError: SyncContentError | null;
  /** The name of this copy in the room. Null while it opens. */
  readonly writer: string | null;
}
export const KEY = 'sync';
export const STATE: SyncState = {
  connection: 'loading',
  error: null,
  access: null,
  decide: true,
  pending: 0,
  kept: [],
  peers: [],
  contentError: null,
  writer: null,
};
const STORE: Readonly<{ key: string; __store?: SyncState }> = { key: KEY };
export const storeOf = (editor: Editor): StateStore<SyncState> =>
  getPluginStore(editor, STORE);

/** What others do. Parts of a page can listen before there is a connection, and still do when there is another one. */
export interface News {
  /** Somebody has moved a caret or a pen, or said something else about a copy. */
  readonly presence: Signal<[]>;
  readonly text: Signal<[text: string]>;
}
const news =
  /*#__PURE__*/
  new WeakMap<StateStore<SyncState>, News>();
export const newsOf = (editor: Editor): News =>
  recall(news, storeOf(editor), () => ({
    presence: createSignal(),
    text: createSignal(),
  }));

/** The connection of one document. It outlives a change of the plugins. */
export interface Link {
  readonly room: string;
  readonly client: Promise<Client>;
  /** The last edit that the room has confirmed here. */
  readonly order: number;
  options: SyncOptions;
  /** What each of the others said last, by writer. */
  readonly presences: ReadonlyMap<string, Presence>;
  /** Shares the selection of an editor that is on the page. The result stops it. */
  follow(editor: Editor): () => void;
  setPresence(data: Json): void;
  setPen(pen: Pen | null): void;
  setOnline(isOnline: boolean): Promise<void>;
  restart(): Promise<void>;
  /** Keeps the connection when the plugin mounts again in the same task. */
  release(): void;
  hold(): void;
}
/** By the state of the plugin, which all readings of a document share. */
export const links =
  /*#__PURE__*/
  new WeakMap<StateStore<SyncState>, Link>();
export const linkOf = (editor: Editor): Link | undefined =>
  links.get(storeOf(editor));
