import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import type { CompiledPlugins } from './plugin-core';
import type { CapabilitySlot } from './ports';
import type { CompiledSchema } from './schema';
import type { InternalSession } from './session';
import type { Transaction } from './tx-types';
import type {
  Commit,
  CommitMeta,
  DocumentValue,
  ReadView,
  Selection,
} from './types';

interface EditorViewStatePatch {
  readonly focused?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly viewing?: boolean;
}

export interface TxProjectorContext {
  readonly projectView: (
    raw: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<Record<string, unknown>> | null
  ) => ReadView;
  readonly txEditor?: Editor;
  readonly wrap: ProjectedTxWrapper;
}

export type ProjectedTxWrapper = (
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<Record<string, unknown>> | null,
  projectView: TxProjectorContext['projectView'],
  session: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>,
  txEditor?: Editor
) => Transaction;

export interface EditorInternalControls {
  readonly activeEffectCount?: () => number | undefined;
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  readonly admitStandaloneChange?: (meta: CommitMeta) => boolean;
  readonly getActiveProjectionMode?: () => 'accepted' | 'proposed' | undefined;
  readonly getActiveTransaction?: () => Transaction | null;
  readonly getRawActiveTransaction?: () => Transaction | null;
  readonly getCapabilities?: () => ReadonlyArray<CapabilitySlot<any, any>>;
  readonly getCapRuntime?: () =>
    | import('./capability-runtime').CapabilityRuntime
    | undefined;
  readonly getHookMask?: () => number;
  readonly getLastRefusal?: () => unknown;
  readonly getPlugins: () => CompiledPlugins;
  readonly getRawSession: () => InternalSession;
  readonly getSchema: () => CompiledSchema;
  readonly getSchemaConfig?: () =>
    | import('./schema').SchemaIdentityConfig
    | undefined;
  readonly getStoredMarks?: () => Readonly<Record<string, unknown>> | null;
  readonly getViewFlags: () => EditorViewStatePatch;
  readonly getViewScopeChain?: () => readonly CoreEditorViewScope[];
  readonly historyMetaStack?: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }>;
  readonly idService?: typeof import('./element-ids').elementIdServices;
  readonly isDestroyed: () => boolean;
  readonly isDryRun: () => boolean;
  readonly isReadOnly?: (ignoreHost?: unknown) => boolean;
  readonly isReadOnlyGuarded: () => boolean;
  readonly isView?: boolean;
  readonly notifyViewState?: () => void;
  readonly parentEditor?: Editor;
  readonly projectRawReadView: (skipCapIds?: ReadonlySet<symbol>) => ReadView;
  readonly queuedCommits?: () => readonly Commit[];
  reactViewHost?: unknown;
  readonly registerAdmissionCheck?: (check: EditorAdmissionCheck) => () => void;
  readonly retireView?: () => void;
  retiring?: boolean;
  readonly runReadOnlyGuarded: <T>(fn: () => T) => T;
  readonly runReadTransaction: <T>(
    source: Editor,
    fn: (tx: Transaction) => T
  ) => T;
  readonly runWithAdmissionCheck: <T>(
    check: EditorAdmissionCheck,
    fn: () => T
  ) => T;
  readonly runWithTxProjector: <T>(
    projector: TxProjectorContext,
    fn: () => T
  ) => T;
  readonly setViewFlags: (patch: EditorViewStatePatch) => void;
  readonly subscribeChange: (
    event: 'nodeChange' | 'textChange',
    listener: (commit: Commit) => void
  ) => () => void;
  readonly subscribeViewState: (listener: () => void) => () => void;
}

export const EDITOR_INTERNALS =
  /*#__PURE__*/
  new WeakMap<Editor, EditorInternalControls>();
