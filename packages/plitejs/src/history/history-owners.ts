import type {
  EditorEffectType,
  HistorySessionOwner,
  HistorySessionReplay,
} from '..';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getViewLensSession } from '../core/lens-host';
import { getPluginRegistry } from '../core/plugin-registry';
import { getEffectTypeRuntime } from '../core/state-handles';
import type { AnyEditor } from '../interfaces/editor';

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

type HistoryOwnerScope = {
  byKey: Map<string, HistoryOwnerKeyEntry>;
  flushing: boolean;
  tokens: HistoryOwnerToken[];
};

type AdmittedEffectEntry = {
  count: number;
  effect: EditorEffectType;
};

type HistoryOwnerTable = {
  admitted: Map<string, AdmittedEffectEntry>;
  scopes: WeakMap<object, HistoryOwnerScope>;
};

const HISTORY_OWNER_TABLES = new WeakMap<object, HistoryOwnerTable>();

const resolveScopeKey = (editor: AnyEditor): object =>
  getViewLensSession(editor) ?? getEditorRuntimeOwner(editor);

const getOwnerTable = (editor: AnyEditor): HistoryOwnerTable => {
  const runtimeOwner = getEditorRuntimeOwner(editor);
  let table = HISTORY_OWNER_TABLES.get(runtimeOwner);

  if (!table) {
    table = {
      admitted: new Map(),
      scopes: new WeakMap(),
    };
    HISTORY_OWNER_TABLES.set(runtimeOwner, table);
  }

  return table;
};

const peekOwnerTable = (editor: AnyEditor): HistoryOwnerTable | undefined =>
  HISTORY_OWNER_TABLES.get(getEditorRuntimeOwner(editor));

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

  const existing = table.admitted.get(effect.key);

  if (existing && existing.effect !== effect) {
    throw new Error(
      `Editor effect "${effect.key}" is already registered by a different effect descriptor.`
    );
  }
};

const retainAdmitted = (
  table: HistoryOwnerTable,
  effect: EditorEffectType
): (() => void) => {
  const existing = table.admitted.get(effect.key);

  if (existing) {
    existing.count += 1;
  } else {
    table.admitted.set(effect.key, { count: 1, effect });
  }

  let released = false;

  return () => {
    if (released) return;
    released = true;
    const current = table.admitted.get(effect.key);

    if (!current || current.effect !== effect) return;
    if (current.count <= 1) {
      table.admitted.delete(effect.key);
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

  const scopeKey = resolveScopeKey(editor);
  let scope = table.scopes.get(scopeKey);

  if (!scope) {
    scope = {
      byKey: new Map(),
      flushing: false,
      tokens: [],
    };
    table.scopes.set(scopeKey, scope);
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

  const releaseAdmitted = retainAdmitted(table, effect);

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
  peekOwnerTable(editor)?.admitted.get(key)?.effect;

export const retainAdmittedSessionEffect = (
  editor: AnyEditor,
  effect: EditorEffectType
): (() => void) => retainAdmitted(getOwnerTable(editor), effect);

export const resolveHistorySessionReplay = <TValue = unknown>(
  editor: AnyEditor,
  effect: EditorEffectType<TValue>
): HistorySessionReplay<TValue> | undefined => {
  const scope = peekOwnerTable(editor)?.scopes.get(resolveScopeKey(editor));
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

export const hasHistorySessionReplay = (
  editor: AnyEditor,
  effect: EditorEffectType
): boolean => resolveHistorySessionReplay(editor, effect) !== undefined;

export const flushHistorySessionOwners = (editor: AnyEditor): void => {
  const scope = peekOwnerTable(editor)?.scopes.get(resolveScopeKey(editor));

  if (!scope || scope.flushing || scope.tokens.length === 0) return;

  scope.flushing = true;
  try {
    const snapshot = [...scope.tokens];

    for (const token of snapshot) {
      if (token.disposed || !token.flush) continue;
      token.flush();
    }
  } finally {
    scope.flushing = false;
  }
};

export const clearHistorySessionOwners = (editor: AnyEditor): void => {
  HISTORY_OWNER_TABLES.delete(getEditorRuntimeOwner(editor));
};
