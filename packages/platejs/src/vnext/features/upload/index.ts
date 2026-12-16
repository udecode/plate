import { definePlugin, type ElementNode, type NodeKey } from '../../core';

export const UPLOAD_KINDS = ['audio', 'file', 'image', 'video'] as const;

/** Destination media kind carried by an upload draft element. */
export type UploadKind = (typeof UPLOAD_KINDS)[number];

/** Byte transfer progress reported by an upload handler. */
export type UploadProgress = Readonly<{
  fraction: number;
  loaded: number;
  total: number;
}>;

/** Progress and cancellation hooks passed to an upload handler. */
export type UploadHandlerOptions = Readonly<{
  onProgress: (progress: UploadProgress) => void;
  signal: AbortSignal;
}>;

/** Uploads one file and resolves to its durable URL. */
export type UploadHandler = (
  file: File,
  options: UploadHandlerOptions
) => Promise<string>;

/** Per-kind file validation limits and HTML `accept` allowlist. */
export type UploadRule = {
  accept?: readonly string[];
  maxBytes?: number;
  maxFiles?: number;
};

/** Upload validation rules keyed by destination media kind. */
export type UploadRules = Partial<Record<UploadKind, UploadRule>>;

/** Admission failure emitted before any upload draft is committed. */
export type UploadAdmissionError =
  | Readonly<{
      code: 'unsupported-file-type';
      files: readonly File[];
      kind?: UploadKind;
    }>
  | Readonly<{
      code: 'file-too-large';
      files: readonly File[];
      kind: UploadKind;
      maxBytes: number;
    }>
  | Readonly<{
      code: 'too-many-files';
      files: readonly File[];
      kind: UploadKind | null;
      maxFiles: number;
    }>;

/** Failure reported to `onError` across admission, placement, upload, and completion. */
export type UploadFailure =
  | (UploadAdmissionError & Readonly<{ phase: 'admission' }>)
  | Readonly<{
      code: 'missing-upload';
      files: readonly File[];
      phase: 'configuration';
    }>
  | Readonly<{
      code: 'missing-destination';
      files: readonly File[];
      kind: UploadKind;
      phase: 'configuration';
    }>
  | Readonly<{
      code: 'does-not-fit';
      files: readonly File[];
      phase: 'placement';
    }>
  | Readonly<{
      code: 'upload-error';
      error: unknown;
      file: File;
      key: NodeKey;
      phase: 'upload';
    }>
  | Readonly<{
      code: 'invalid-url';
      file: File;
      key: NodeKey;
      phase: 'result';
      url: unknown;
    }>
  | Readonly<{
      code: 'completion-error';
      error: unknown;
      file: File;
      key: NodeKey;
      phase: 'result';
      url: string;
    }>;

/** Live status snapshot exposed by an upload task. */
export type UploadTaskState =
  | Readonly<{ progress: UploadProgress; status: 'uploading' }>
  | Readonly<{
      failure: Extract<UploadFailure, { phase: 'result' | 'upload' }>;
      progress: UploadProgress;
      status: 'failed';
    }>;

/** One editor-owned request with progress independent of a mounted preview. */
export type UploadTask = Readonly<{
  file: File;
  getSnapshot: () => UploadTaskState;
  subscribe: (listener: () => void) => () => void;
}>;

/** Configures upload admission, validation rules, and the upload handler. */
export type UploadPluginState = {
  maxFiles: number;
  onError: ((failure: UploadFailure) => void) | null;
  rules: UploadRules;
  tasks: Partial<Record<NodeKey, UploadTask>>;
  upload: UploadHandler | null;
};

/** Fill a live draft slot or insert drafts beside a block. */
export type UploadSubmitOptions =
  | Readonly<{
      after?: never;
      at?: never;
      before?: never;
      kind?: never;
      replaceEmpty?: never;
      slot: NodeKey;
    }>
  | Readonly<{
      after?: NodeKey;
      at?: unknown;
      before?: NodeKey;
      kind?: UploadKind;
      replaceEmpty?: boolean;
      slot?: never;
    }>;

/** Limits the batch `admit` checks to one upload kind. */
export type UploadAdmitOptions = Readonly<{
  kind?: UploadKind;
}>;

/** A batch that passed every check and waits for the caller to insert its drafts. */
export type UploadAdmission = Readonly<{
  drafts: readonly ElementNode[];
  fill: (keys: readonly NodeKey[]) => void;
}>;

/** A batch `admit` refused. */
export type UploadRefusal = Readonly<{
  failure: Extract<UploadFailure, { phase: 'admission' | 'configuration' }>;
}>;

export interface BaseUploadOptions {
  readonly initialState?: Partial<UploadPluginState>;
  readonly maxFiles?: number;
  readonly onError?: ((failure: UploadFailure) => void) | null;
  readonly onUpload?: UploadHandler;
  readonly rules?: UploadRules;
  readonly upload?: UploadHandler | null;
}

const DEFAULT_UPLOAD_OPTIONS: BaseUploadOptions = {};

export const BaseUploadPlugin = definePlugin({
  key: 'upload',
  node: { type: 'upload', void: true },
  options: DEFAULT_UPLOAD_OPTIONS,
  stateFields: (): UploadPluginState => ({
    maxFiles: Number.POSITIVE_INFINITY,
    onError: null,
    rules: {},
    tasks: {},
    upload: null,
  }),
});

export type UploadElement = ElementNode & {
  readonly kind: UploadKind;
  readonly type: 'upload';
};
