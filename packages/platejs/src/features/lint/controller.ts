import {
  blocksIn,
  type Editor,
  ends,
  hasEdits,
  type NodeKey,
  point,
  type Receipt,
  select,
  selectionOf,
  span,
} from '../../core';
import { hostOf } from '../../core/reader';
import { recall } from '../../core/recall';
import { selectionRoot } from '../../core/tree-selection';
import {
  DIAGNOSTICS_CONTROLLERS,
  nameOf,
  rangeOn,
  resolveDiagnosticTarget,
  WRITE_GUARDS,
} from './actions';
import {
  compareEdges,
  given,
  isInText,
  isPromiseLike,
  isTouching,
  neighborOf,
  project,
  toError,
} from './shared';
import {
  type BlockDiagnosticInput,
  type Diagnostic,
  type DiagnosticActionProvider,
  type DiagnosticAnalyzer,
  type DiagnosticInput,
  type DiagnosticQuery,
  type DiagnosticsController,
  type DiagnosticSeverityCounts,
  type DiagnosticsPluginOptions,
  type DiagnosticStore,
  type DiagnosticStoreChange,
  SEVERITY_RANK,
} from './types';

function countsOf(all: readonly Diagnostic[]): DiagnosticSeverityCounts {
  const counts = { error: 0, hint: 0, info: 0, warning: 0 };
  for (const { severity } of all) counts[severity] += 1;
  return Object.freeze({ ...counts, total: all.length });
}
const isIn = <T>(value: T, filter: T | readonly T[] | undefined): boolean =>
  filter === undefined ||
  (Array.isArray(filter) ? filter.includes(value) : filter === value);
/** The root that a diagnostic is in, or null for a record and for a range that names two. */
const rootOf = ({ range, target }: Diagnostic): string | null =>
  target.kind === 'record' || (target.kind === 'range' && !range)
    ? null
    : ('root' in target && target.root) || 'main';
const matches = (diagnostic: Diagnostic, query: DiagnosticQuery): boolean => {
  const { code, docId, owner, severity } = diagnostic;
  return (
    isIn(code, query.code) &&
    isIn(docId, query.docId) &&
    isIn(owner, query.owner) &&
    isIn(severity, query.severity) &&
    (query.root === undefined || rootOf(diagnostic) === query.root) &&
    (query.minSeverity === undefined ||
      SEVERITY_RANK[severity] >= SEVERITY_RANK[query.minSeverity])
  );
};

/** Creates an in-memory diagnostic store supporting producers, queries, and subscriptions. */
export function createDiagnosticStore(): DiagnosticStore {
  /** By owner and document. */
  const buckets = new Map<string, readonly Diagnostic[]>();
  const byId = new Map<string, Diagnostic>();
  const providers = new Map<string, Set<DiagnosticActionProvider>>();
  const listeners = new Set<(change: DiagnosticStoreChange) => void>();
  const changed = { docIds: new Set<string>(), owners: new Set<string>() };
  let version = 0;
  let seq = 0;
  let depth = 0;

  const flush = () => {
    if (depth || !changed.owners.size) return;
    const change: DiagnosticStoreChange = Object.freeze({
      docIds: Object.freeze([...changed.docIds]),
      nodeKeys: 'all',
      owners: Object.freeze([...changed.owners]),
      version,
    });
    changed.docIds.clear();
    changed.owners.clear();
    for (const listener of listeners) listener(change);
  };
  /** Puts other lists in some buckets, and null takes one out. */
  const write = (
    next: ReadonlyArray<
      readonly [
        owner: string,
        docId: string,
        list: readonly Diagnostic[] | null,
      ]
    >
  ) => {
    if (!next.length) return;
    for (const [owner, docId, list] of next) {
      const key = `${owner}\0${docId}`;
      if (list) buckets.set(key, Object.freeze(list));
      else buckets.delete(key);
      changed.owners.add(owner);
      changed.docIds.add(docId);
    }
    byId.clear();
    for (const each of [...buckets.values()].flat()) byId.set(each.id, each);
    version += 1;
    flush();
  };
  const stamp = (
    owner: string,
    docId: string,
    inputs: readonly DiagnosticInput[]
  ): Diagnostic[] =>
    inputs.map(({ actions = [], hasLazyActions, target, ...input }) => {
      const range = (target.kind === 'range' && rangeOn(target)) || undefined;
      return Object.freeze(
        given({
          ...input,
          actions: Object.freeze([...actions]),
          docId,
          hasLazyActions: Boolean(hasLazyActions),
          id: `diag_${(seq += 1)}`,
          owner,
          range,
          target:
            target.kind === 'range' && range
              ? given({ ...target, range, root: selectionRoot(range) })
              : target,
        })
      );
    });
  const set = (
    owner: string,
    docId: string,
    inputs: readonly DiagnosticInput[]
  ) => {
    const list = stamp(owner, docId, inputs);
    write([[owner, docId, list]]);
    return list;
  };
  /** Puts other ones in place of those of one block. Returns null when there is nothing to change. */
  const setBlock = (
    owner: string,
    docId: string,
    blockKey: NodeKey,
    inputs: readonly DiagnosticInput[] = []
  ) => {
    const was = buckets.get(`${owner}\0${docId}`) ?? [];
    const rest = was.filter(
      ({ target }) =>
        (target.kind !== 'block-text' && target.kind !== 'node') ||
        target.blockKey !== blockKey
    );
    const list = stamp(owner, docId, inputs);
    if (rest.length === was.length && !list.length) return null;
    const next = [...rest, ...list];
    write([[owner, docId, next.length ? next : null]]);
    return list;
  };
  const namesOf = (owner?: string, docId?: string) =>
    [...buckets.keys()]
      .map((key) => key.split('\0') as [owner: string, docId: string])
      .filter((name) => isIn(name[0], owner) && isIn(name[1], docId));
  const query = (by: DiagnosticQuery = {}) =>
    [...byId.values()].filter((each) => matches(each, by));

  const store: DiagnosticStore = {
    batch: (run) => {
      depth += 1;
      try {
        return run();
      } finally {
        depth -= 1;
        flush();
      }
    },
    clear: (filter) => {
      const { docId, owner } =
        typeof filter === 'string'
          ? { docId: undefined, owner: filter }
          : (filter ?? {});
      const names = namesOf(owner, docId);
      write(names.map((name) => [...name, null] as const));
      return names.length > 0;
    },
    counts: (by) => countsOf(query(by)),
    docIds: (owner) => [...new Set(namesOf(owner).map(([, docId]) => docId))],
    get: (id) => byId.get(id),
    getAll: () => query(),
    getBySource: (name) =>
      query().filter(({ owner, source }) => owner === name || source === name),
    openProducer: (owner, docId) => {
      let isActive = true;
      return {
        batch: store.batch,
        clear: () => isActive && store.clear({ docId, owner }),
        close: () => {
          isActive = false;
        },
        deleteBlock: (key) => isActive && !!setBlock(owner, docId, key),
        docId,
        isActive: () => isActive,
        owner,
        set: (inputs) => (isActive ? set(owner, docId, inputs) : []),
        setBlock: (key, inputs) =>
          (isActive && setBlock(owner, docId, key, inputs)) || [],
      };
    },
    owners: (docId) => [
      ...new Set(namesOf(undefined, docId).map(([owner]) => owner)),
    ],
    query,
    registerActionProvider: (owner, provider) => {
      const all = recall(providers, owner, () => new Set());
      all.add(provider);
      return () => {
        all.delete(provider);
      };
    },
    resolveActions: async (diagnosticOrId, context = {}) => {
      const diagnostic =
        typeof diagnosticOrId === 'string'
          ? byId.get(diagnosticOrId)
          : diagnosticOrId;
      if (!diagnostic) return [];
      const actions = [...diagnostic.actions];
      for (const provider of providers.get(diagnostic.owner) ?? []) {
        actions.push(...(await provider(diagnostic, context)));
      }
      return actions;
    },
    set: (owner, docIdOrInputs, inputs = []) =>
      typeof docIdOrInputs === 'string'
        ? set(owner, docIdOrInputs, inputs)
        : set(owner, 'default', docIdOrInputs),
    snapshot: (by) => {
      const diagnostics = query(by);
      return Object.freeze({
        counts: countsOf(diagnostics),
        diagnostics,
        version,
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
  return store;
}

const blocksOf = (editor: Editor, within?: string) =>
  blocksIn(editor, span(0, editor.doc.size(within), within)).map((block) => {
    const { key, node, root, start } = block;
    return given({
      block: node,
      blockId: typeof node.id === 'string' && node.id ? node.id : undefined,
      blockKey: key,
      path: editor.doc.path(point(start, root))?.path ?? [],
      root,
      text: project(editor.state, block).text,
    });
  });
type CheckedBlock = ReturnType<typeof blocksOf>[number];
type Found = readonly DiagnosticInput[];
/** What the analyzers of an owner say of one block, each in its place as soon as it is done. */
type Job = Readonly<{ found: Found[]; stop: AbortController }>;
type Jobs = Map<NodeKey | null, Job>;

/** Creates a diagnostics controller bound to an editor or diagnostic store. */
export function createDiagnosticsController(
  editorOrStore?: Editor | DiagnosticStore,
  options: DiagnosticsPluginOptions = {}
): DiagnosticsController {
  const isStore = !!editorOrStore && 'openProducer' in editorOrStore;
  const editor = isStore ? undefined : editorOrStore;
  const store = isStore
    ? editorOrStore
    : (options.store ?? createDiagnosticStore());
  const docId = options.docId ?? editor?.id ?? 'default';
  const { canWrite, captureQuotes } = options;
  const root = nameOf(options.root);
  let analyzers = options.analyzers ?? [];
  let active = true;
  let isDisposed = false;
  let isInitialized = false;
  let version = 0;
  let failure: Error | null = null;
  let stopProviders: ReadonlyArray<() => void> = [];
  let lastBlocks: ReadonlyMap<NodeKey, CheckedBlock> = new Map();
  /** The jobs of each owner by their block. The one for the analyzers of the whole document has none. */
  const work = new Map<string, Jobs>();
  /** The jobs with an answer that is not in the store yet. */
  const answered = new Map<string, Set<NodeKey | null>>();
  const dismissed = new Set<string>();
  const listeners = new Set<() => void>();

  const notify = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  const setProviders = (all: readonly DiagnosticAnalyzer[]) => {
    for (const stop of stopProviders) stop();
    stopProviders = all.flatMap(({ owner, resolveActions }) =>
      resolveActions ? store.registerActionProvider(owner, resolveActions) : []
    );
  };
  const attempt = <T>(
    check: () => Iterable<T> | PromiseLike<Iterable<T>>,
    convert: (items: Iterable<T>) => Found
  ): Found | Promise<Found> => {
    try {
      const items = check();
      return isPromiseLike<Iterable<T>>(items)
        ? Promise.resolve(items).then(convert)
        : convert(items);
    } catch (error) {
      failure = toError(error);
      return [];
    }
  };
  const toInputs = (
    { blockId, blockKey, root: own, text }: CheckedBlock,
    items: Iterable<BlockDiagnosticInput>
  ): Found =>
    [...items].flatMap(({ end, start, ...item }) => {
      if (!isInText(text, start, end)) return [];
      const matchedText = text.slice(start, end);
      const quote = captureQuotes
        ? Object.freeze({ exact: matchedText })
        : undefined;
      const target = { blockId, blockKey, end, quote, root: own, start };
      return {
        ...item,
        matchedText,
        target: Object.freeze(
          given({ ...target, kind: 'block-text' as const })
        ),
      };
    });

  /** Puts what the jobs of an owner found in the store, for some blocks or for all of them. */
  const publish = (owner: string, keys?: Iterable<NodeKey | null>) => {
    const jobs = work.get(owner);
    if (!jobs) return;
    if (!keys || jobs.has(null)) {
      const all = [...jobs.values()].flatMap(({ found }) => found.flat());
      store.set(owner, docId, all);
      return;
    }
    const producer = store.openProducer(owner, docId);
    for (const key of keys) {
      if (key) producer.setBlock(key, jobs.get(key)?.found.flat() ?? []);
    }
  };
  /** Publishes the answers that come in together at once. */
  const answer = (owner: string, key: NodeKey | null) => {
    if (!answered.size) {
      queueMicrotask(() => {
        const all = [...answered];
        answered.clear();
        if (isDisposed) return;
        store.batch(() => all.forEach((each) => publish(...each)));
        notify();
      });
    }
    recall(answered, owner, () => new Set()).add(key);
  };
  const begin = (
    jobs: Jobs,
    owner: string,
    key: NodeKey | null,
    checks: ReadonlyArray<(signal: AbortSignal) => Found | Promise<Found>>
  ) => {
    jobs.get(key)?.stop.abort();
    const stop = new AbortController();
    const { signal } = stop;
    const found: Found[] = [];
    jobs.set(key, { found, stop });
    for (const [index, check] of checks.entries()) {
      const said = check(signal);
      found[index] = isPromiseLike<Found>(said) ? [] : said;
      if (!isPromiseLike<Found>(said)) continue;
      void said.then(
        (inputs) => {
          if (signal.aborted) return;
          found[index] = inputs;
          answer(owner, key);
        },
        (error: unknown) => {
          if (signal.aborted) return;
          failure = toError(error);
          notify();
        }
      );
    }
  };
  /** Stops the jobs of an owner and forgets what they found. */
  const cancel = (owner: string) => {
    const jobs = work.get(owner);
    for (const { stop } of jobs?.values() ?? []) stop.abort();
    jobs?.clear();
  };

  const run = (receipt?: Receipt) => {
    if (isDisposed) return;
    isInitialized = true;
    if (!receipt) [...work.keys()].forEach(cancel);
    setProviders(analyzers);
    if (!editor || !active) {
      notify();
      return;
    }
    failure = null;
    const blocks = blocksOf(editor, root);
    const before: typeof lastBlocks = receipt ? lastBlocks : new Map();
    lastBlocks = new Map(blocks.map((each) => [each.blockKey, each]));
    const dirty = blocks.filter(
      ({ block, blockKey }) => before.get(blockKey)?.block !== block
    );
    const dirtyBlockKeys = dirty.map(({ blockKey }) => blockKey);
    const gone = [...before.keys()].filter((key) => !lastBlocks.has(key));
    const groups = new Map<string, DiagnosticAnalyzer[]>();
    for (const analyzer of analyzers) {
      recall(groups, analyzer.owner, () => []).push(analyzer);
    }
    const changes = [...groups].map(([owner, group]) => {
      const isKnown = !!receipt && work.has(owner);
      const jobs = recall(work, owner, (): Jobs => new Map());
      for (const key of gone) {
        jobs.get(key)?.stop.abort();
        jobs.delete(key);
      }
      const whole = group.filter((each) => each.scope === 'document');
      const local = group.filter((each) => each.scope === 'block');
      if (whole.length) {
        const context = { dirtyBlockKeys, docId, editor, receipt, root };
        begin(
          jobs,
          owner,
          null,
          whole.map(
            (analyzer) => (signal) =>
              attempt(
                () => analyzer.check(given({ ...context, signal })),
                (items) => [...items]
              )
          )
        );
      }
      for (const each of local.length ? (isKnown ? dirty : blocks) : []) {
        begin(
          jobs,
          owner,
          each.blockKey,
          local.map(
            (analyzer) => (signal) =>
              attempt(
                () => analyzer.check({ ...each, docId, editor, signal }),
                (items) => toInputs(each, items)
              )
          )
        );
      }
      return [
        owner,
        isKnown ? [...gone, ...dirtyBlockKeys] : undefined,
      ] as const;
    });
    store.batch(() => {
      for (const owner of work.keys()) {
        if (groups.has(owner)) continue;
        cancel(owner);
        work.delete(owner);
        store.clear({ docId, owner });
      }
      for (const change of changes) publish(...change);
    });
    notify();
  };
  const ensure = () => {
    if (!isInitialized && active) run();
  };
  const current = (): readonly Diagnostic[] => {
    ensure();
    return store.query({ docId }).filter(({ id }) => !dismissed.has(id));
  };
  const placed = (target: Editor) =>
    current().flatMap((diagnostic) => {
      const resolved = resolveDiagnosticTarget(target, diagnostic);
      return resolved.kind === 'range'
        ? { diagnostic, edges: ends(resolved.range) }
        : [];
    });

  const controller: DiagnosticsController = {
    acquire: () => {
      active = true;
      ensure();
      notify();
      return () => {
        active = false;
        notify();
      };
    },
    at: () => {
      if (!editor) return current();
      const selection = selectionOf(editor);
      if (selection?.kind !== 'text') {
        ensure();
        return [];
      }
      const at = ends(selection.range);
      return placed(editor)
        .filter(({ edges }) => isTouching(edges, at))
        .map(({ diagnostic }) => diagnostic)
        .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
    },
    beforePublish: () => {},
    clear: (owner) => {
      for (const each of owner ? [owner] : work.keys()) cancel(each);
      store.clear(given({ docId, owner: owner || undefined }));
      notify();
    },
    clearDismissals: () => {
      dismissed.clear();
      notify();
    },
    diagnostics: current,
    dismiss: (id) => {
      if (dismissed.has(id)) return false;
      dismissed.add(id);
      notify();
      return true;
    },
    dispose: () => {
      isDisposed = true;
      active = false;
      for (const owner of work.keys()) cancel(owner);
      setProviders([]);
      listeners.clear();
      if (!editor) return;
      const { stores } = hostOf(editor);
      WRITE_GUARDS.get(stores)?.delete(controller);
      if (DIAGNOSTICS_CONTROLLERS.get(stores) === controller) {
        DIAGNOSTICS_CONTROLLERS.delete(stores);
      }
    },
    docId: () => docId,
    getDiagnostics: () => {
      ensure();
      return store.query({ docId });
    },
    handleCommit: (receipt) => {
      if (active && hasEdits(receipt)) run(receipt);
    },
    moveInTx: (target, tx, delta) => {
      const all = placed(target)
        .map(({ edges }) => edges)
        .sort(compareEdges);
      if (!all.length) return false;
      const selection = selectionOf(target);
      const at = selection?.kind === 'text' ? ends(selection.range) : null;
      const { from, root: own, to } = all[neighborOf(all, at, delta)];
      select(tx, span(from, to, own));
      return true;
    },
    range: (id) => {
      ensure();
      const diagnostic = store.get(id);
      if (!diagnostic) return null;
      if (!editor) return diagnostic.range ?? null;
      const resolved = resolveDiagnosticTarget(editor, diagnostic);
      return resolved.kind === 'range' ? resolved.range : null;
    },
    registerAnalyzer: (_, analyzer) => {
      const change = (next: readonly DiagnosticAnalyzer[]) => {
        analyzers = next;
        if (isInitialized && active) run();
      };
      change([...analyzers, analyzer]);
      return () => change(analyzers.filter((each) => each !== analyzer));
    },
    run: (next) => {
      analyzers = next ?? analyzers;
      run();
    },
    selectInTx: (target, tx, id) => {
      ensure();
      const diagnostic = dismissed.has(id) ? undefined : store.get(id);
      const resolved =
        diagnostic && resolveDiagnosticTarget(target, diagnostic);
      if (resolved?.kind !== 'range') return false;
      const { from, root: own, to } = ends(resolved.range);
      select(tx, span(from, to, own));
      return true;
    },
    state: () => ({ active, analyzers, error: failure, version }),
    store,
    subscribeState: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  if (editor && canWrite) {
    recall(WRITE_GUARDS, hostOf(editor).stores, () => new Map()).set(
      controller,
      canWrite
    );
  }
  return controller;
}
