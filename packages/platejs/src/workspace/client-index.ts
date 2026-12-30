import type {
  WorkspaceBucketIndex,
  WorkspaceGraphReader,
  WorkspaceIndex,
  WorkspaceIndexKey,
  WorkspaceIndexReadContext,
  WorkspaceKeyedIndex,
} from './client-types';
import { type DocId, type DocSummary, readSummaryField } from './types';
import { sameValue } from './value-utils.internal';

type RuntimeIndexDescriptor = Readonly<{
  compute?: (
    ctx: WorkspaceIndexReadContext,
    key?: WorkspaceIndexKey
  ) => unknown;
  equals?: (a: unknown, b: unknown) => boolean;
  from?: string;
  key?: string;
  keyed?: boolean;
  keys?: (summary: DocSummary) => readonly WorkspaceIndexKey[];
  name: string;
}>;

interface IndexSubscription {
  readonly equals: (a: unknown, b: unknown) => boolean;
  readonly hasKey: boolean;
  readonly index: RuntimeIndexDescriptor;
  readonly key?: WorkspaceIndexKey;
  readonly listener: () => void;
  prevValue: unknown;
}

const isRuntimeIndexDescriptor = (
  value: unknown
): value is RuntimeIndexDescriptor =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { readonly name?: unknown }).name === 'string';

function extractBuiltinKeys(
  summary: DocSummary,
  fieldName: string
): readonly WorkspaceIndexKey[] {
  if (fieldName === 'tags' || fieldName === 'tag') return summary.tags;
  if (fieldName === 'aliases' || fieldName === 'alias') return summary.aliases;
  if (fieldName === 'collection') {
    return summary.collection !== undefined ? [summary.collection] : [];
  }
  if (fieldName === 'title') return summary.title ? [summary.title] : [];
  if (fieldName === 'id' || fieldName === 'docId') return [summary.id];
  const direct = readSummaryField(summary, fieldName);
  const prop =
    direct !== undefined
      ? direct
      : readSummaryField(summary, `properties.${fieldName}`);
  if (typeof prop === 'string' || typeof prop === 'number') return [prop];
  return Array.isArray(prop)
    ? prop.filter(
        (item): item is WorkspaceIndexKey =>
          typeof item === 'string' ||
          (typeof item === 'number' && Number.isFinite(item))
      )
    : [];
}

function computeBucketDocIds(
  docs: readonly DocSummary[],
  key: WorkspaceIndexKey,
  extractor: (summary: DocSummary) => readonly WorkspaceIndexKey[]
): readonly DocId[] {
  return Object.freeze(
    docs
      .filter((summary) => extractor(summary).includes(key))
      .map((summary) => summary.id)
      .sort((a, b) => a.localeCompare(b))
  );
}

function computeAllBuckets(
  docs: readonly DocSummary[],
  extractor: (summary: DocSummary) => readonly WorkspaceIndexKey[]
): Readonly<Record<string, readonly DocId[]>> {
  const buckets = new Map<string, DocId[]>();
  for (const summary of docs) {
    for (const k of new Set(extractor(summary).map(String))) {
      let list = buckets.get(k);
      if (!list) {
        list = [];
        buckets.set(k, list);
      }
      list.push(summary.id);
    }
  }
  const out: Record<string, readonly DocId[]> = Object.create(null) as Record<
    string,
    readonly DocId[]
  >;
  for (const [k, ids] of buckets) {
    out[k] = Object.freeze(ids.sort((a, b) => a.localeCompare(b)));
  }
  return Object.freeze(out);
}

export function createWorkspaceIndexManager(
  ctx: Readonly<{
    getSummary: (id: DocId) => DocSummary | null;
    graph: WorkspaceGraphReader;
    listSummaries: () => readonly DocSummary[];
  }>
) {
  const subscriptions = new Set<IndexSubscription>();
  const activeStack = new Set<string>();

  const evaluate = (
    index: RuntimeIndexDescriptor,
    hasKey: boolean,
    key?: WorkspaceIndexKey
  ): unknown => {
    if (!isRuntimeIndexDescriptor(index)) {
      throw new TypeError('Invalid workspace index descriptor.');
    }

    if (typeof index.compute === 'function') {
      const evalKey = `${index.name}:${hasKey ? String(key) : '*'}`;
      if (activeStack.has(evalKey)) {
        throw new Error(
          `Cycle detected while evaluating index "${index.name}"`
        );
      }
      activeStack.add(evalKey);
      try {
        const readCtx: WorkspaceIndexReadContext = {
          backlinks: ctx.graph.backlinks,
          doc: ctx.getSummary,
          docs: ctx.listSummaries,
          index: readIndex,
          outgoing: ctx.graph.outgoing,
          resolveAlias: ctx.graph.resolveAlias,
          unresolved: ctx.graph.unresolved,
        };
        return index.keyed || hasKey
          ? index.compute(readCtx, key)
          : index.compute(readCtx);
      } finally {
        activeStack.delete(evalKey);
      }
    }

    const docs = ctx.listSummaries();
    if (typeof index.keys === 'function') {
      return hasKey && key !== undefined
        ? computeBucketDocIds(docs, key, index.keys)
        : computeAllBuckets(docs, index.keys);
    }
    if (hasKey && key !== undefined) {
      const fieldName = index.key ?? index.name;
      return computeBucketDocIds(docs, key, (summary) =>
        extractBuiltinKeys(summary, fieldName)
      );
    }
    return Object.freeze([...docs]);
  };

  function readIndex<TValue>(index: WorkspaceIndex<TValue>): TValue;
  function readIndex<TKey extends WorkspaceIndexKey, TValue>(
    index: WorkspaceKeyedIndex<TKey, TValue>,
    key: NoInfer<TKey>
  ): TValue;
  function readIndex<TKey extends WorkspaceIndexKey>(
    index: WorkspaceBucketIndex<TKey>,
    key: NoInfer<TKey>
  ): readonly DocId[];
  function readIndex(
    index: RuntimeIndexDescriptor,
    key?: WorkspaceIndexKey
  ): unknown {
    return evaluate(index, key !== undefined, key);
  }

  function subscribeIndex<TValue>(
    index: WorkspaceIndex<TValue>,
    listener: () => void
  ): () => void;
  function subscribeIndex<TKey extends WorkspaceIndexKey, TValue>(
    index: WorkspaceKeyedIndex<TKey, TValue>,
    key: NoInfer<TKey>,
    listener: () => void
  ): () => void;
  function subscribeIndex<TKey extends WorkspaceIndexKey>(
    index: WorkspaceBucketIndex<TKey>,
    key: NoInfer<TKey>,
    listener: () => void
  ): () => void;
  function subscribeIndex(
    index: RuntimeIndexDescriptor,
    keyOrListener: WorkspaceIndexKey | (() => void),
    maybeListener?: () => void
  ): () => void {
    const hasKey = typeof keyOrListener !== 'function';
    const key = hasKey ? keyOrListener : undefined;
    const listener = hasKey ? maybeListener : keyOrListener;
    if (typeof listener !== 'function') {
      throw new TypeError('subscribeIndex requires a listener function.');
    }
    const sub: IndexSubscription = {
      equals: typeof index.equals === 'function' ? index.equals : sameValue,
      hasKey,
      index,
      key,
      listener,
      prevValue: evaluate(index, hasKey, key),
    };
    subscriptions.add(sub);
    return () => {
      subscriptions.delete(sub);
    };
  }

  return {
    clear: () => {
      subscriptions.clear();
    },
    notifyChange: (): void => {
      if (subscriptions.size === 0) return;
      for (const sub of [...subscriptions]) {
        if (!subscriptions.has(sub)) continue;
        const nextValue = evaluate(sub.index, sub.hasKey, sub.key);
        if (!sub.equals(sub.prevValue, nextValue)) {
          sub.prevValue = nextValue;
          sub.listener();
        }
      }
    },
    readIndex,
    subscribeIndex,
  };
}
