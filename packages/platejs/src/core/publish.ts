import { cloneValue, getOwn } from './clone';
import { collectChangedNodeKeys, EMPTY_CHILDREN } from './commit-pipeline';
import type { Editor, UpdateContext } from './editor-types';
import { isFunction, isString } from './plugin-utils';
import type { InternalSession } from './session';
import { normalizeRoot } from './step-validate';
import type { Transaction } from './tx-types';
import type {
  Commit,
  CommitChangedSet,
  CommitMeta,
  DocumentValue,
  Step,
} from './types';

const STEP_CHANGE_KINDS: Readonly<Record<string, string>> = {
  recordOp: 'records',
  rootOp: 'structure root-order',
  setLeafMarks: 'marks properties',
  setMeta: 'properties',
  setProps: 'properties',
  setSelection: '',
  spliceText: 'text',
};

const EMPTY_ROOT_SET: ReadonlySet<string> =
  /*#__PURE__*/
  Object.freeze(new Set<string>());

export const EMPTY_STRING_LIST: readonly string[] =
  EMPTY_CHILDREN as readonly never[];

export const SEMANTIC_COMMAND_META: CommitMeta =
  /*#__PURE__*/
  Object.freeze({
    tags: ['semantic-command'],
  });

const HISTORY_POLICY_TAGS: Readonly<Record<string, string>> = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  'new-batch': 'history-push',
  skip: 'history-skip',
};

const normCommitRoot = (root?: string): string | null =>
  normalizeRoot(root) ?? null;

export function collectDirtyStateKeys(
  steps: readonly Step[],
  meta?: CommitMeta
): readonly string[] {
  const keys = new Set<string>();
  for (const s of steps) {
    if (
      s.kind === 'recordOp' &&
      (s.collection === 'shared-state' || s.collection === 'v4.registers')
    ) {
      keys.add(s.id);
    }
  }
  const extra = (meta as { readonly __dirtyStateKeys?: unknown } | undefined)
    ?.__dirtyStateKeys;
  if (Array.isArray(extra)) {
    for (const k of extra) if (isString(k) && k.length) keys.add(k);
  }
  return keys.size ? Object.freeze([...keys]) : EMPTY_STRING_LIST;
}

export function resolveCommitTags(
  meta: CommitMeta,
  tags: readonly string[],
  isHistoryReplay: boolean
): readonly string[] {
  const rawHistory = (meta as { readonly history?: unknown }).history;
  const historyPolicyTag = isString(rawHistory)
    ? getOwn(HISTORY_POLICY_TAGS, rawHistory)
    : undefined;
  if (!historyPolicyTag) return tags;
  const next = new Set(tags);
  if (!isHistoryReplay) {
    for (const p of Object.values(HISTORY_POLICY_TAGS)) next.delete(p);
  }
  next.add(historyPolicyTag);
  return [...next];
}

export function buildCommitSummary(
  steps: readonly Step[],
  dirtyStateKeys: readonly string[],
  overrides: Partial<Commit>,
  flags?: {
    readonly afterValue?: DocumentValue;
    readonly hasFieldUpdates?: boolean;
    readonly replaced?: boolean;
    readonly session?: InternalSession;
    readonly storedMarksChanged?: boolean;
  }
): { readonly changed: CommitChangedSet; readonly changes: Commit['changes'] } {
  const {
    docChanged = false,
    kitChanged,
    selectionChanged = false,
    sessionSwapped,
  } = overrides;
  const nodeKeys = Object.freeze(
    docChanged && flags?.session && flags?.afterValue
      ? collectChangedNodeKeys(flags.session, steps, flags.afterValue)
      : []
  );
  const kinds = new Set<string>();
  const hasState = Boolean(dirtyStateKeys.length || flags?.hasFieldUpdates);
  for (const [ok, kind] of [
    [docChanged, 'document'],
    [selectionChanged, 'selection'],
    [flags?.storedMarksChanged, 'marks'],
    [hasState, 'state'],
    [kitChanged, 'configuration'],
    [sessionSwapped || flags?.replaced, 'replace'],
    [
      docChanged ||
        selectionChanged ||
        flags?.storedMarksChanged ||
        hasState ||
        flags?.replaced,
      'snapshot',
    ],
  ] as const) {
    if (ok) kinds.add(kind);
  }
  const createRoots = new Set<string>();
  const deleteRoots = new Set<string>();
  for (const s of steps) {
    const mapped = getOwn(STEP_CHANGE_KINDS, s.kind ?? '') ?? 'structure';
    if (mapped) for (const k of mapped.split(' ')) kinds.add(k);
    if (s.kind === 'rootOp' && s.root) {
      if (s.op === 'create') {
        if (!deleteRoots.delete(s.root)) createRoots.add(s.root);
      } else if (s.op === 'delete' && !createRoots.delete(s.root)) {
        deleteRoots.add(s.root);
      }
    }
  }
  return {
    changed: {
      anchors: () => [],
      document: docChanged,
      has: (kind: string, root?: string) => {
        if (!kinds.has(kind)) return false;
        if (root === undefined) return true;
        const target = normCommitRoot(root);
        return steps.some((s) =>
          s.kind === 'moveNode'
            ? normCommitRoot(s.fromRoot) === target ||
              normCommitRoot(s.toRoot) === target
            : s.kind !== undefined &&
              ('path' in s || s.kind === 'rootOp') &&
              normCommitRoot(s.root) === target
        );
      },
      hasAny: (...ks: string[]) => ks.some((k) => kinds.has(k)),
      nodeKeys: () => nodeKeys,
      selection: selectionChanged,
    },
    changes: {
      createRoots: createRoots.size ? createRoots : EMPTY_ROOT_SET,
      deleteRoots: deleteRoots.size ? deleteRoots : EMPTY_ROOT_SET,
      empty: !docChanged && !createRoots.size && !deleteRoots.size,
      iterChangedRanges: (
        visit: (
          root: string | null,
          fromA: number,
          toA: number,
          fromB: number,
          toB: number
        ) => void
      ) => {
        for (const s of steps) {
          const k = s.kind;
          if (k === 'moveNode') {
            const f = s.from[0] ?? 0;
            const t = s.to[0] ?? 0;
            visit(normCommitRoot(s.fromRoot), f, f + 1, f, f);
            visit(normCommitRoot(s.toRoot), t, t, t, t + 1);
            continue;
          }
          const r = normCommitRoot('root' in s ? s.root : undefined);
          if (k === 'spliceText' || k === 'spliceChildren') {
            const i = k === 'spliceText' ? s.offset : s.index;
            visit(r, i, i + s.removed.length, i, i + s.insert.length);
          } else if (
            k === 'setProps' ||
            k === 'setLeafMarks' ||
            k === 'splitNode' ||
            k === 'joinNodes'
          ) {
            const j = k === 'joinNodes';
            const i = j ? Math.max(0, (s.path[0] ?? 1) - 1) : (s.path[0] ?? 0);
            visit(r, i, i + (j ? 2 : 1), i, i + (k === 'splitNode' ? 2 : 1));
          }
        }
      },
      steps,
      toJSON: () =>
        Object.freeze({
          empty: !docChanged,
          steps: cloneValue(steps),
          version: 4,
        }),
    } as Commit['changes'],
  };
}

export const isRefusalError = (
  error: unknown
): error is Error & { readonly refusal: unknown } =>
  error instanceof Error &&
  error.name === 'EditorRefusalError' &&
  'refusal' in error;

export function createEditorUpdate(
  runTx: Editor['tx'],
  isBlockedOrRefused: () => boolean,
  before?: () => boolean,
  catchRefusal = false
): Editor['update'] {
  return ((
    fnOrMeta: ((tx: Transaction, ctx: UpdateContext) => unknown) | CommitMeta,
    maybeFnOrMeta?:
      | ((tx: Transaction, ctx: UpdateContext) => unknown)
      | CommitMeta
  ): unknown => {
    const fnFirst = isFunction(fnOrMeta);
    const fn = fnFirst
      ? fnOrMeta
      : isFunction(maybeFnOrMeta)
        ? maybeFnOrMeta
        : undefined;
    if (!fn || before?.() === false) return null;
    const extra = fnFirst
      ? (maybeFnOrMeta as CommitMeta | undefined)
      : fnOrMeta;
    let result: unknown;
    let cbs: Array<(commit: Commit) => void> | undefined;
    try {
      const commit = runTx((t) => {
        result = fn(t, { afterCommit: (cb) => (cbs ??= []).push(cb) });
      }, extra);
      if (commit && cbs) for (const cb of cbs) cb(commit);
      return commit === null
        ? isBlockedOrRefused()
          ? result !== undefined
            ? undefined
            : null
          : (result ?? null)
        : result !== undefined
          ? result
          : commit;
    } catch (error) {
      if (catchRefusal && isRefusalError(error)) {
        return undefined;
      }
      throw error;
    }
  }) as Editor['update'];
}
