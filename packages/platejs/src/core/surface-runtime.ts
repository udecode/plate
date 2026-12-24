import type { Editor } from './editor-types';
import type { HistoryReplayPortApi } from './ports';
import type { InternalSession } from './session';
import type { Transaction } from './tx-types';
import type {
  Commit,
  CommitMeta,
  DocumentValue,
  HistoryReplayExtensions,
  ReadView,
} from './types';

export interface EditorSurfaceRuntime {
  readonly allowReadOnlyLensTx?: boolean;
  readonly canAnnotate?: () => boolean;
  readonly getDocValue: () => DocumentValue;
  readonly getEditor: () => Editor;
  readonly getHistoryPort: () =>
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined;
  readonly getLastCommit: () => Commit | null;
  readonly getLastRefusal?: () => unknown;
  readonly getProjectedRead: () => ReadView;
  readonly getSession: () => InternalSession;
  readonly hasReadMiddleware: (readName: string) => boolean;
  readonly historyMetaStack?: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }>;
  readonly isDestroyed: () => boolean;
  readonly isFocused: () => boolean;
  readonly isProjected: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly isViewing: () => boolean;
  readonly isWriteBlocked: () => boolean;
  readonly resolveInstalledPluginApi: (
    keys: readonly string[]
  ) => Record<string, unknown> | undefined;
  readonly rootName: () => string | undefined;
  readonly runWithCommandMiddleware: <T>(
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T
  ) => T;
  readonly runWithReadMiddleware: <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T
  ) => T;
  readonly scopedRoot?: string;
  readonly setFocused: (focused: boolean) => void;
  readonly tx: (
    fn: (t: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly withoutMerging?: (fn: () => void) => void;
  readonly withoutSaving?: (fn: () => void) => void;
}

export const SURFACE_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<object, EditorSurfaceRuntime>();

export const walkProto = <T>(
  map: WeakMap<object, T>,
  target: object | null | undefined
): T | undefined => {
  for (let cur = target; cur; cur = Object.getPrototypeOf(cur)) {
    const hit = map.get(cur);
    if (hit) return hit;
  }
  return undefined;
};

export function getSurfaceRuntime(
  target: object | null | undefined
): EditorSurfaceRuntime | undefined {
  return walkProto(SURFACE_RUNTIMES, target);
}

export const writableSurface = (
  editor: Editor
): EditorSurfaceRuntime | undefined => {
  const rt = getSurfaceRuntime(editor);
  return rt && !rt.isWriteBlocked() ? rt : undefined;
};
