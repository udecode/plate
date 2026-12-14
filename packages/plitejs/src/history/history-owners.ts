import type {
  EditorEffectType,
  HistorySessionOwner,
  HistorySessionReplay,
} from '..';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { reportEditorLifecycleError } from '../core/lifecycle-error';
import { getPluginRegistry } from '../core/plugin-registry';
import { getEffectTypeRuntime } from '../core/state-handles';
import type { AnyEditor } from '../interfaces/editor';
import { getKernelLensSession } from '../kernel/editor-kernel';

type HistoryOwnerToken = {
  disposed: boolean;
  effect: EditorEffectType;
  flush?: () => void;
  replay?: HistorySessionReplay<any>;
};

type HistoryOwnerKeyEntry = {
  effect: EditorEffectType;
  tokens: HistoryOwnerToken[];
};

type AdmittedEffectEntry = {
  count: number;
  effect: EditorEffectType;
};

type HistoryOwnerScope = {
  admitted: Map<string, AdmittedEffectEntry>;
  byKey: Map<string, HistoryOwnerKeyEntry>;
  tokens: HistoryOwnerToken[];
};

type HistoryOwnerTable = {
  flushing: boolean;
  lensScopes: Set<WeakRef<object>>;
  preFlushedScopes: Set<object>;
  retained: Map<string, AdmittedEffectEntry>;
  scopes: WeakMap<object, HistoryOwnerScope>;
};

type RecordedSessionStepScope = Readonly<{
  fallbackToRoot: boolean;
  scope: object;
}>;

const HISTORY_OWNER_TABLES = new WeakMap<object, HistoryOwnerTable>();
const RECORDED_STEP_SCOPES = new WeakMap<object, RecordedSessionStepScope>();

const resolveScopeKey = (editor: AnyEditor): object =>
  getKernelLensSession(editor) ?? getEditorRuntimeOwner(editor);

const isPassthroughLens = (editor: AnyEditor): boolean =>
  getKernelLensSession(editor)?.getStateFieldsPolicy() === 'passthrough';

const getOwnerTable = (editor: AnyEditor): HistoryOwnerTable => {
  const runtimeOwner = getEditorRuntimeOwner(editor);
  let table = HISTORY_OWNER_TABLES.get(runtimeOwner);

  if (!table) {
    table = {
      flushing: false,
      lensScopes: new Set(),
      preFlushedScopes: new Set(),
      retained: new Map(),
      scopes: new WeakMap(),
    };
    HISTORY_OWNER_TABLES.set(runtimeOwner, table);
  }

  return table;
};

const peekOwnerTable = (editor: AnyEditor): HistoryOwnerTable | undefined =>
  HISTORY_OWNER_TABLES.get(getEditorRuntimeOwner(editor));

const lookupAdmittedInTable = (
  editor: AnyEditor,
  table: HistoryOwnerTable | undefined,
  key: string
): EditorEffectType | undefined => {
  if (!table) return undefined;

  const retained = table.retained.get(key);

  if (retained) return retained.effect;

  const runtimeOwner = getEditorRuntimeOwner(editor);
  const rootAdmitted = table.scopes.get(runtimeOwner)?.admitted.get(key);

  if (rootAdmitted) return rootAdmitted.effect;

  for (const ref of table.lensScopes) {
    const scopeKey = ref.deref();

    if (!scopeKey) {
      table.lensScopes.delete(ref);
      continue;
    }

    const scope = table.scopes.get(scopeKey);

    if (!scope || scope.admitted.size === 0) {
      table.lensScopes.delete(ref);
      continue;
    }

    const found = scope.admitted.get(key);

    if (found) return found.effect;
  }

  return undefined;
};

const assertNoEffectKeyCollision = (
  editor: AnyEditor,
  table: HistoryOwnerTable,
  effect: EditorEffectType
) => {
  const installed = getPluginRegistry(
    getEditorRuntimeOwner(editor)
  ).effectTypes.get(effect.key);

  if (installed && installed.type !== effect) {
    throw new Error(
      `Editor effect "${effect.key}" does not match the installed descriptor from "${installed.pluginName}".`
    );
  }

  const existing = lookupAdmittedInTable(editor, table, effect.key);

  if (existing && existing !== effect) {
    throw new Error(
      `Editor effect "${effect.key}" is already registered by a different effect descriptor.`
    );
  }
};

const retainInMap = (
  map: Map<string, AdmittedEffectEntry>,
  effect: EditorEffectType
): (() => void) => {
  const existing = map.get(effect.key);

  if (existing) {
    existing.count += 1;
  } else {
    map.set(effect.key, { count: 1, effect });
  }

  let released = false;

  return () => {
    if (released) return;
    released = true;
    const current = map.get(effect.key);

    if (!current || current.effect !== effect) return;
    if (current.count <= 1) {
      map.delete(effect.key);
    } else {
      current.count -= 1;
    }
  };
};

export const registerHistorySessionOwner = <TValue>(
  editor: AnyEditor,
  effect: EditorEffectType<TValue, 'session'>,
  owner: HistorySessionOwner<TValue>
): (() => void) => {
  if (getEffectTypeRuntime(effect).history !== 'session') {
    throw new Error(
      `History register only accepts session effects; "${effect.key}" is not a session effect.`
    );
  }
  if (typeof owner !== 'object' || owner === null) {
    throw new Error(
      `History register for "${effect.key}" requires an owner with replay or flush.`
    );
  }
  if (owner.replay !== undefined && typeof owner.replay !== 'function') {
    throw new Error(
      `History register replay for "${effect.key}" must be a function.`
    );
  }
  if (owner.flush !== undefined && typeof owner.flush !== 'function') {
    throw new Error(
      `History register flush for "${effect.key}" must be a function.`
    );
  }
  if (owner.replay === undefined && owner.flush === undefined) {
    throw new Error(
      `History register for "${effect.key}" requires replay or flush.`
    );
  }

  const table = getOwnerTable(editor);

  assertNoEffectKeyCollision(editor, table, effect);

  const runtimeOwner = getEditorRuntimeOwner(editor);
  const scopeKey = resolveScopeKey(editor);
  let scope = table.scopes.get(scopeKey);

  if (!scope) {
    scope = {
      admitted: new Map(),
      byKey: new Map(),
      tokens: [],
    };
    table.scopes.set(scopeKey, scope);
  }

  if (scopeKey !== runtimeOwner && scope.admitted.size === 0) {
    table.lensScopes.add(new WeakRef(scopeKey));
  }

  const token: HistoryOwnerToken = {
    disposed: false,
    effect,
    ...(owner.flush ? { flush: owner.flush } : {}),
    ...(owner.replay ? { replay: owner.replay } : {}),
  };

  scope.tokens.push(token);

  let keyEntry = scope.byKey.get(effect.key);

  if (!keyEntry) {
    keyEntry = { effect, tokens: [] };
    scope.byKey.set(effect.key, keyEntry);
  }
  keyEntry.tokens.push(token);

  const releaseAdmitted = retainInMap(scope.admitted, effect);

  return () => {
    if (token.disposed) return;
    token.disposed = true;

    const tokenIdx = scope.tokens.indexOf(token);

    if (tokenIdx !== -1) {
      scope.tokens.splice(tokenIdx, 1);
    }

    const currentEntry = scope.byKey.get(effect.key);

    if (currentEntry) {
      const entryIdx = currentEntry.tokens.indexOf(token);

      if (entryIdx !== -1) {
        currentEntry.tokens.splice(entryIdx, 1);
      }
      if (currentEntry.tokens.length === 0) {
        scope.byKey.delete(effect.key);
      }
    }

    releaseAdmitted();
  };
};

export const getAdmittedSessionEffect = (
  editor: AnyEditor,
  key: string
): EditorEffectType | undefined =>
  lookupAdmittedInTable(editor, peekOwnerTable(editor), key);

export const retainAdmittedSessionEffect = (
  editor: AnyEditor,
  effect: EditorEffectType
): (() => void) => retainInMap(getOwnerTable(editor).retained, effect);

const resolveReplayInScope = <TValue = unknown>(
  table: HistoryOwnerTable | undefined,
  scopeKey: object,
  effect: EditorEffectType<TValue>
): HistorySessionReplay<TValue> | undefined => {
  const scope = table?.scopes.get(scopeKey);
  const entry = scope?.byKey.get(effect.key);

  if (!entry || entry.effect !== effect) return undefined;

  for (let i = entry.tokens.length - 1; i >= 0; i -= 1) {
    const token = entry.tokens[i];

    if (!token.disposed && token.replay) {
      return token.replay as HistorySessionReplay<TValue>;
    }
  }

  return undefined;
};

export const resolveHistorySessionRecordScope = (
  editor: AnyEditor,
  effect: EditorEffectType
): RecordedSessionStepScope | null => {
  const table = peekOwnerTable(editor);
  const runtimeOwner = getEditorRuntimeOwner(editor);
  const scope = resolveScopeKey(editor);

  if (resolveReplayInScope(table, scope, effect)) {
    return { fallbackToRoot: false, scope };
  }

  if (
    scope !== runtimeOwner &&
    isPassthroughLens(editor) &&
    resolveReplayInScope(table, runtimeOwner, effect)
  ) {
    return { fallbackToRoot: true, scope };
  }

  return null;
};

export const recordHistorySessionStepScope = (
  stepIdentity: object,
  scope: object,
  fallbackToRoot: boolean
): void => {
  RECORDED_STEP_SCOPES.set(stepIdentity, { fallbackToRoot, scope });
};

export const isSessionStepAllowedInScope = (
  editor: AnyEditor,
  stepIdentity: object
): boolean => {
  const callerScope = resolveScopeKey(editor);
  const runtimeOwner = getEditorRuntimeOwner(editor);

  if (callerScope === runtimeOwner) return true;

  const recorded = RECORDED_STEP_SCOPES.get(stepIdentity);

  return recorded !== undefined && recorded.scope === callerScope;
};

export const resolveHistorySessionReplay = <TValue = unknown>(
  editor: AnyEditor,
  effect: EditorEffectType<TValue>,
  stepIdentity?: object
): HistorySessionReplay<TValue> | undefined => {
  const table = peekOwnerTable(editor);
  const runtimeOwner = getEditorRuntimeOwner(editor);
  const recorded = stepIdentity
    ? RECORDED_STEP_SCOPES.get(stepIdentity)
    : undefined;

  if (recorded) {
    const direct = resolveReplayInScope(table, recorded.scope, effect);

    if (direct) return direct;
    if (recorded.scope !== runtimeOwner && recorded.fallbackToRoot) {
      return resolveReplayInScope(table, runtimeOwner, effect);
    }

    return undefined;
  }

  const scopeKey = resolveScopeKey(editor);
  const direct = resolveReplayInScope(table, scopeKey, effect);

  if (direct) return direct;
  if (scopeKey !== runtimeOwner && isPassthroughLens(editor)) {
    return resolveReplayInScope(table, runtimeOwner, effect);
  }

  return undefined;
};

export const isFlushingHistorySessionOwners = (editor: AnyEditor): boolean =>
  peekOwnerTable(editor)?.flushing === true;

export const hasHistorySessionFlushOwners = (editor: AnyEditor): boolean => {
  const scope = peekOwnerTable(editor)?.scopes.get(resolveScopeKey(editor));

  if (!scope) return false;

  for (const token of scope.tokens) {
    if (!token.disposed && token.flush) return true;
  }

  return false;
};

/**
 * Run `fn` after flushing the caller's session owners once, suppressing a
 * second flush inside nested `history.undo`/`redo`/`revert` calls during the
 * same synchronous turn.
 */
export const withPreFlushedHistorySession = <T>(
  editor: AnyEditor,
  direction: 'redo' | 'undo',
  fn: () => T
): T => {
  const table = peekOwnerTable(editor);

  if (!table) return fn();

  const scopeKey = resolveScopeKey(editor);

  if (table.preFlushedScopes.has(scopeKey)) return fn();

  flushHistorySessionOwners(editor, direction);
  table.preFlushedScopes.add(scopeKey);
  try {
    return fn();
  } finally {
    table.preFlushedScopes.delete(scopeKey);
  }
};

export const flushHistorySessionOwners = (
  editor: AnyEditor,
  direction: 'redo' | 'undo'
): void => {
  const table = peekOwnerTable(editor);

  if (!table || table.flushing) return;

  const scopeKey = resolveScopeKey(editor);

  if (table.preFlushedScopes.has(scopeKey)) return;

  const primaryScope = table.scopes.get(scopeKey);

  if (!primaryScope) return;

  const tokens: HistoryOwnerToken[] = [];

  for (const token of primaryScope.tokens) {
    if (!token.disposed && token.flush) tokens.push(token);
  }

  if (tokens.length === 0) return;

  table.flushing = true;
  try {
    for (const token of tokens) {
      if (token.disposed || !token.flush) continue;
      try {
        token.flush();
      } catch (error) {
        reportEditorLifecycleError({
          cause: error,
          direction,
          editor,
          phase: 'replay',
          source: 'history',
        });
      }
    }
  } finally {
    table.flushing = false;
  }
};

export const clearHistorySessionOwners = (editor: AnyEditor): void => {
  HISTORY_OWNER_TABLES.delete(getEditorRuntimeOwner(editor));
};
