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
  Selection,
  Step,
} from './types';

const { freeze } = Object;
const STEP_KINDS: Readonly<Record<string, string>> = {
  recordOp: 'records',
  rootOp: 'structure root-order',
  setLeafMarks: 'marks properties',
  setMeta: 'properties',
  setProps: 'properties',
  setSelection: '',
  spliceText: 'text',
};
const EMPTY_ROOTS: ReadonlySet<string> =
  /*#__PURE__*/
  freeze(new Set<string>());
export const EMPTY_STRING_LIST: readonly string[] =
  EMPTY_CHILDREN as readonly never[];
export const SEMANTIC_COMMAND_META: CommitMeta =
  /*#__PURE__*/
  freeze({
    tags: ['semantic-command'],
  });
const HIST_TAGS: Readonly<Record<string, string>> = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  'new-batch': 'history-push',
  skip: 'history-skip',
};
const nRoot = (r?: string): string | null => normalizeRoot(r) ?? null;

function collectDirtyStateKeys(
  steps: readonly Step[],
  extra?: readonly string[]
): readonly string[] {
  const keys = new Set<string>(extra);
  for (const s of steps) {
    if (
      s.kind === 'recordOp' &&
      (s.collection === 'shared-state' || s.collection === 'v4.registers')
    ) {
      keys.add(s.id);
    } else if (s.kind === 'setMeta') {
      for (const k of [...Object.keys(s.prev), ...Object.keys(s.next)]) {
        keys.add(k);
      }
    }
  }
  return keys.size ? freeze([...keys]) : EMPTY_STRING_LIST;
}

export function resolveCommitTags(
  meta: CommitMeta,
  tags: readonly string[],
  isHist: boolean
): readonly string[] {
  const raw = (meta as { readonly history?: unknown }).history;
  const tag = isString(raw) ? getOwn(HIST_TAGS, raw) : undefined;
  if (!tag) return tags;
  const nx = new Set(tags);
  if (!isHist) for (const p of Object.values(HIST_TAGS)) nx.delete(p);
  nx.add(tag);
  return [...nx];
}

export interface CommitSummaryFlags {
  readonly afterValue?: DocumentValue;
  readonly dirtyFieldKeys?: readonly string[];
  readonly hasFieldUpdates?: boolean;
  readonly replaced?: boolean;
  readonly session?: InternalSession;
  readonly storedMarksChanged?: boolean;
}

export function buildCommit(
  doc: DocumentValue,
  selection: Selection | null,
  version: number,
  metaOrOrigin: string | CommitMeta,
  ov: Partial<Commit> = {},
  flags?: CommitSummaryFlags
): Commit {
  const {
    docChanged = false,
    selectionChanged = false,
    steps = EMPTY_CHILDREN as unknown as readonly Step[],
  } = ov;
  const dirtyStateKeys =
    ov.dirtyStateKeys ?? collectDirtyStateKeys(steps, flags?.dirtyFieldKeys);
  return {
    after: doc,
    before: doc,
    ...buildCommitSummary(steps, dirtyStateKeys, ov, flags),
    dirtyStateKeys,
    docChanged,
    effects: EMPTY_CHILDREN as readonly never[],
    meta: isString(metaOrOrigin)
      ? { origin: metaOrOrigin, save: false }
      : metaOrOrigin,
    selectionAfter: selection,
    selectionBefore: selection,
    selectionChanged,
    steps,
    tags: EMPTY_STRING_LIST,
    version,
    ...ov,
  };
}

function buildCommitSummary(
  steps: readonly Step[],
  dirtyStateKeys: readonly string[],
  ov: Partial<Commit>,
  flags?: CommitSummaryFlags
): { readonly changed: CommitChangedSet; readonly changes: Commit['changes'] } {
  const {
    docChanged = false,
    kitChanged,
    selectionChanged = false,
    sessionSwapped,
  } = ov;
  const nodeKeys = freeze(
    docChanged && flags?.session && flags?.afterValue
      ? collectChangedNodeKeys(flags.session, steps, flags.afterValue)
      : []
  );
  const kinds = new Set<string>();
  const hasSt = Boolean(dirtyStateKeys.length || flags?.hasFieldUpdates);
  const stored = flags?.storedMarksChanged;
  const rep = flags?.replaced;
  if (docChanged) kinds.add('document');
  if (selectionChanged) kinds.add('selection');
  if (stored) kinds.add('marks');
  if (hasSt) kinds.add('state');
  if (kitChanged) kinds.add('configuration');
  if (sessionSwapped || rep) kinds.add('replace');
  if (docChanged || selectionChanged || stored || hasSt || rep) {
    kinds.add('snapshot');
  }
  const cr = new Set<string>();
  const dl = new Set<string>();
  for (const s of steps) {
    const m = getOwn(STEP_KINDS, s.kind) ?? 'structure';
    if (m) for (const k of m.split(' ')) kinds.add(k);
    if (s.kind === 'rootOp' && s.root) {
      const [f, t] = s.op === 'create' ? [dl, cr] : [cr, dl];
      if (!f.delete(s.root)) t.add(s.root);
    }
  }
  return {
    changed: {
      anchors: () => [],
      document: docChanged,
      has: (k: string, r?: string) => {
        if (!kinds.has(k)) return false;
        if (r === undefined) return true;
        const tgt = nRoot(r);
        return steps.some((s) =>
          s.kind === 'moveNode'
            ? nRoot(s.fromRoot) === tgt || nRoot(s.toRoot) === tgt
            : ('path' in s || s.kind === 'rootOp') && nRoot(s.root) === tgt
        );
      },
      hasAny: (...ks: string[]) => ks.some((k) => kinds.has(k)),
      nodeKeys: () => nodeKeys,
      selection: selectionChanged,
    },
    changes: {
      createRoots: cr.size ? cr : EMPTY_ROOTS,
      deleteRoots: dl.size ? dl : EMPTY_ROOTS,
      empty: !docChanged && !cr.size && !dl.size,
      iterChangedRanges: (
        visit: (
          r: string | null,
          a0: number,
          a1: number,
          b0: number,
          b1: number
        ) => void
      ) => {
        for (const s of steps) {
          const k = s.kind;
          if (k === 'moveNode') {
            const f = s.from[0] ?? 0;
            const t = s.to[0] ?? 0;
            visit(nRoot(s.fromRoot), f, f + 1, f, f);
            visit(nRoot(s.toRoot), t, t, t, t + 1);
            continue;
          }
          const r = nRoot('root' in s ? s.root : undefined);
          if (k === 'spliceText' || k === 'spliceChildren') {
            const i = k === 'spliceText' ? s.offset : s.index;
            visit(r, i, i + s.removed.length, i, i + s.insert.length);
          } else if ('path' in s) {
            const j = k === 'joinNodes';
            const i = j ? Math.max(0, (s.path[0] ?? 1) - 1) : (s.path[0] ?? 0);
            visit(r, i, i + (j ? 2 : 1), i, i + (k === 'splitNode' ? 2 : 1));
          }
        }
      },
      steps,
      toJSON: () =>
        freeze({ empty: !docChanged, steps: cloneValue(steps), version: 4 }),
    } as Commit['changes'],
  };
}

export const isRefusalError = (
  er: unknown
): er is Error & { readonly refusal: unknown } =>
  er instanceof Error && er.name === 'EditorRefusalError' && 'refusal' in er;

export function runEditorUpdate(
  a: ((tx: Transaction, ctx: UpdateContext) => unknown) | CommitMeta,
  b:
    | ((tx: Transaction, ctx: UpdateContext) => unknown)
    | CommitMeta
    | undefined,
  runTx: Editor['tx'],
  isBlockedOrRefused: () => boolean,
  before?: () => boolean,
  catchRefusal = false
): unknown {
  const f1 = isFunction(a);
  const fn = f1 ? a : isFunction(b) ? b : undefined;
  if (!fn || before?.() === false) return null;
  let res: unknown;
  let cbs: Array<(c: Commit) => void> | undefined;
  try {
    const c = runTx(
      (t) => {
        res = fn(t, { afterCommit: (cb) => (cbs ??= []).push(cb) });
      },
      (f1 ? b : a) as CommitMeta | undefined
    );
    if (c && cbs) for (const cb of cbs) cb(c);
    return c === null
      ? isBlockedOrRefused()
        ? res !== undefined
          ? undefined
          : null
        : (res ?? null)
      : res !== undefined
        ? res
        : c;
  } catch (error) {
    if (catchRefusal && isRefusalError(error)) return undefined;
    throw error;
  }
}

export function createEditorUpdate(
  runTx: Editor['tx'],
  isBlockedOrRefused: () => boolean,
  before?: () => boolean,
  catchRefusal = false
): Editor['update'] {
  return ((
    a: ((tx: Transaction, ctx: UpdateContext) => unknown) | CommitMeta,
    b?: ((tx: Transaction, ctx: UpdateContext) => unknown) | CommitMeta
  ) =>
    runEditorUpdate(
      a,
      b,
      runTx,
      isBlockedOrRefused,
      before,
      catchRefusal
    )) as Editor['update'];
}
