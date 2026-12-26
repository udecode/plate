import type { Plugin } from './facet';
import type { EditorLensPort, PortToken } from './ports';
import type { EditorState, Reader } from './reader';
import type { SchemaIdentityConfig } from './schema';
import type {
  AnchorHandle,
  DocumentSession,
  RangeAnchorHandle,
} from './session';
import type { Transaction } from './tx-types';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  Path,
  Point,
  ReplayMeta,
  Selection,
  Step,
} from './types';

export type { Transaction } from './tx-types';
export { type Transaction as EditorCanTransaction } from './tx-types';

type Rec = Record<string, unknown>;
type ExtraRec = { readonly [key: string]: unknown };
type AnyFn = (...args: any[]) => any;
type NodeListLike<T> = Iterable<T> & {
  readonly length: number;
  readonly [index: number]: T;
};

/** Outcome union returned when running `updateResult(editor, fn)`. */
export type EditorUpdateResult<T> =
  | {
      readonly commit?: Commit | null;
      readonly status: 'committed';
      readonly value: T;
    }
  | {
      readonly commit?: null;
      readonly reason?: string;
      readonly refusal?: any;
      readonly status: 'refused';
      readonly value?: T;
    }
  | { readonly commit?: null; readonly status: 'unchanged'; readonly value: T };

/** Schedule work that needs the commit produced by this update. */
export interface UpdateContext {
  readonly afterCommit: (callback: (commit: Commit) => void) => void;
}

/** Helper resolving stable node keys and the editor instance identifier. */
export interface EditorKeyHelper {
  (node?: Descendant | Path): string;
  readonly id: string;
}

/** Minimal structural representation of a browser `DOMRect`. */
export interface DOMRectLike {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly toJSON: () => any;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

/** Minimal structural representation of a browser `Range`. */
export interface DOMRangeLike extends ExtraRec {
  readonly END_TO_END: number;
  readonly END_TO_START: number;
  readonly START_TO_END: number;
  readonly START_TO_START: number;
  readonly cloneContents: () => any;
  readonly cloneRange: () => any;
  readonly collapse: (toStart?: boolean) => void;
  readonly collapsed: boolean;
  readonly commonAncestorContainer: any;
  readonly compareBoundaryPoints: (how: number, sourceRange: any) => number;
  readonly comparePoint: (node: any, offset: number) => number;
  readonly createContextualFragment: (fragment: string) => any;
  readonly deleteContents: () => void;
  readonly detach: () => void;
  readonly endContainer: any;
  readonly endOffset: number;
  readonly extractContents: () => any;
  readonly getBoundingClientRect: () => DOMRectLike;
  readonly getClientRects: () => readonly DOMRectLike[];
  readonly insertNode: (node: any) => void;
  readonly intersectsNode: (node: any) => boolean;
  readonly isPointInRange: (node: any, offset: number) => boolean;
  readonly selectNode: (node: any) => void;
  readonly selectNodeContents: (node: any) => void;
  readonly setEnd: (node: any, offset: number) => void;
  readonly setEndAfter: (node: any) => void;
  readonly setEndBefore: (node: any) => void;
  readonly setStart: (node: any, offset: number) => void;
  readonly setStartAfter: (node: any) => void;
  readonly setStartBefore: (node: any) => void;
  readonly startContainer: any;
  readonly startOffset: number;
  readonly surroundContents: (newParent: any) => void;
}

/** Minimal structural representation of a browser `Element`. */
export interface DOMElementLike extends ExtraRec {
  readonly before: AnyFn;
  readonly children: NodeListLike<DOMElementLike>;
  readonly closest: <T = DOMElementLike>(selector: string) => T | null;
  readonly dataset?: Record<string, string | undefined>;
  readonly elements?: Iterable<any>;
  readonly firstChild?: any;
  readonly getAttribute: (name: string) => string | null;
  readonly getBoundingClientRect: () => DOMRectLike;
  readonly hasAttribute: (name: string) => boolean;
  readonly id?: string;
  readonly ownerDocument?: any;
  readonly querySelector: <T = DOMElementLike>(selector: string) => T | null;
  readonly querySelectorAll: <T = DOMElementLike>(
    selector: string
  ) => NodeListLike<T>;
  readonly remove: () => void;
  readonly scrollIntoView?: (arg?: any) => void;
}

/** Host DOM type registry augmented by browser/React entrypoints (DOM-free in core). */
export interface EditorDomTypeRegistry {
  readonly __domRegistry?: never;
}

/** Resolved DOM element type from the ambient editor DOM type registry. */
export type ResolvedDOMElement = EditorDomTypeRegistry extends {
  element: infer E;
}
  ? E
  : DOMElementLike;

/** Resolved DOM range type from the ambient editor DOM type registry. */
export type ResolvedDOMRange = EditorDomTypeRegistry extends { range: infer R }
  ? R
  : DOMRangeLike;

interface EditorHtmlDiagnosticBase {
  readonly action?: string;
  readonly impact?: string;
  readonly kind?: string;
  readonly message: string;
  readonly model?: ExtraRec & { readonly property?: string };
  readonly severity: 'error' | 'info' | 'warning';
  readonly source?: ExtraRec & {
    readonly attribute?: string;
    readonly kind?: string;
    readonly tag?: string;
  };
}

/** Diagnostic record emitted when parsing or validating editor HTML. */
export type EditorHtmlDiagnosticLike =
  | (EditorHtmlDiagnosticBase & {
      readonly code: 'html-unsupported-content';
      readonly owner: string;
    })
  | (EditorHtmlDiagnosticBase & {
      readonly code?:
        | 'authored-lossy-projection'
        | 'authored-uncorrected'
        | 'html-invalid-source'
        | 'html-limit-exceeded'
        | 'html-multiple-editor-roots'
        | 'html-parser-recovery'
        | 'html-schema-invalid'
        | 'html-schema-repair'
        | 'html-unsafe-content'
        | 'html-unsupported-metadata'
        | 'html-unsupported-root';
      readonly owner?: string;
    });

/** Non-generic headless Plate editor instance managing transactions, sessions, plugins, and reads. */
export interface Editor extends Reader {
  readonly anchor: <T = any>(
    target: any,
    options?: Readonly<Rec>
  ) => {
    readonly release: () => T | null;
    readonly resolve: (editor?: any) => T | null;
  };
  readonly applySteps: (
    steps: readonly Step[],
    meta?: ReplayMeta
  ) => Commit | null;
  readonly attach: (plugins: Plugin | readonly Plugin[]) => void;
  readonly can: (fn: (tx: Transaction) => unknown) => boolean;
  readonly createAnchor: (point: Point, root?: string) => AnchorHandle;
  readonly createRangeAnchor: (
    anchor: Point,
    focus: Point,
    root?: string
  ) => RangeAnchorHandle;
  readonly destroy: () => void;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getSession: () => DocumentSession;
  readonly id: string;
  readonly install: (...plugins: readonly Plugin[]) => () => void;
  readonly key: EditorKeyHelper;
  readonly lastCommit: () => Commit | null;
  readonly state: EditorState;
  readonly subscribe: (listener: (commit: Commit) => void) => () => void;
  readonly subscribeCommit: (
    listener: (commit: Commit) => void,
    options?: { readonly catchUpFromVersion: number }
  ) => () => void;
  readonly swapSession: (next: DocumentSession) => DocumentSession;
  readonly tx: (
    fn: (tx: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly update: {
    <T = void>(
      fn: (tx: Transaction, context: UpdateContext) => T,
      meta?: CommitMeta
    ): [T] extends [void] ? Commit | boolean | null : T;
    <T = void>(
      meta: CommitMeta,
      fn: (tx: Transaction, context: UpdateContext) => T
    ): [T] extends [void] ? Commit | boolean | null : T;
  };
  readonly userId: string;
}

/** Optional editor creation settings including plugins, value, selection, id, userId, and schema. */
export interface CreateEditorOptions {
  readonly defaultHistoryPlugin?: Plugin;
  readonly elementIdServices?: typeof import('./element-ids').elementIdServices;
  readonly history?: boolean | Readonly<Rec>;
  readonly id?: string;
  readonly initialSelection?: Selection | 'start' | 'end' | null;
  readonly initialValue?:
    | DocumentValue
    | readonly Descendant[]
    | {
        readonly document: DocumentValue;
        readonly schema?: unknown;
        readonly selection?: unknown;
      }
    | ((ctx: {
        readonly editor: Editor;
        readonly schema: import('./schema').CompiledSchema;
      }) => unknown);
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly maxLength?: number;
  readonly plugins?: readonly Plugin[];
  readonly readOnly?: boolean;
  readonly schema?: SchemaIdentityConfig;
  readonly selection?: Selection | null;
  readonly session?: DocumentSession;
  readonly skipPluginActivation?: boolean;
  readonly unknownRecords?: 'omit' | 'reject';
  readonly userId?: string;
  readonly value?: DocumentValue | readonly Descendant[];
}

/** Admission check predicate registered on an editor via `registerEditorAdmissionCheck`. */
export type EditorAdmissionCheck = (
  draft: CommitDraft
) => boolean | { readonly allow: boolean; readonly reason?: string } | void;

/** Scope configuration used when creating a scoped or lensed `EditorView` via `createView`. */
export interface CoreEditorViewScope {
  readonly author?: string | Readonly<{ readonly id?: string }>;
  readonly authorId?: string;
  readonly authored?: Readonly<{
    readonly authorId?: string;
    readonly intent?: 'edit' | 'propose' | 'suggest';
    readonly mode?: string;
    readonly preview?: 'accepted' | 'proposed' | boolean;
    readonly proposeOnly?: boolean;
  }>;
  readonly document?: DocumentValue;
  readonly lens?: EditorLensPort & {
    readonly capabilityId?: symbol;
    readonly projectTransaction?: import('./commit-pipeline').ProjectedTxWrapper;
  };
  readonly projectAuthored?: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projection?: string;
  readonly projectionMode?: 'accepted' | 'proposed';
  readonly projectTransaction?: import('./commit-pipeline').ProjectedTxWrapper;
  readonly proposeOnly?: boolean;
  readonly rawOptions?: Rec;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly userId?: string;
  readonly writePolicy?: string;
}
