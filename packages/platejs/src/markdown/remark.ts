import { sameValue } from '../core';
import { MarkdownPluginConfigurationError } from './diagnostics';
import type { Root } from './mdast';
import type {
  MarkdownSyncPluggable,
  MarkdownSyncPlugin,
  MarkdownUnsafePattern,
} from './types';

type Phase = 'parse' | 'serialize';

export type RemarkEntry = {
  index: number;
  isLocal: boolean;
  options: unknown[];
  phase: Phase | 'both';
  plugin: MarkdownSyncPlugin;
  unsafe: MarkdownUnsafePattern[];
};

/** What the plugins of one phase add up to. */
type AttachedPlugins = Readonly<{
  data: Readonly<Record<string, unknown>>;
  /** Whether there is no transform. */
  isEmpty: boolean;
  /** Whether no transform needs more than one block at a time. */
  isLocal: boolean;
  /** Runs the transforms, which may return another tree. */
  transform: (tree: Root, source?: string) => Root;
}>;

type Fail = (problem: string) => never;

const failAt =
  (index: number): Fail =>
  (problem) => {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin at index ${index} ${problem}`
    );
  };

const failIn =
  (index: number): Fail =>
  (problem) => {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin descriptor at index ${index} ${problem}`
    );
  };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isThenable = (value: unknown): boolean =>
  isRecord(value) && typeof value.then === 'function';

const isPattern = (source: string): boolean => {
  try {
    return !!new RegExp(source);
  } catch {
    return false;
  }
};

const readUnsafe = (value: unknown, fail: Fail): MarkdownUnsafePattern => {
  if (!isRecord(value)) return fail('has an invalid "unsafe" pattern.');
  if (typeof value.character !== 'string' || !value.character) {
    fail('requires a non-empty string "character" on every "unsafe" pattern.');
  }
  for (const side of ['before', 'after']) {
    const pattern = value[side];

    if (pattern === undefined) continue;
    if (typeof pattern !== 'string') {
      return fail(`must set string "${side}" on "unsafe" patterns.`);
    }
    if (!isPattern(pattern)) {
      fail(`has an invalid "${side}" regular expression.`);
    }
  }

  return value as MarkdownUnsafePattern;
};

const DESCRIPTOR_KEYS = new Set(['local', 'phase', 'plugin', 'unsafe']);
const PHASES = new Set<unknown>(['both', 'parse', 'serialize']);

const readEntry = (value: unknown, index: number): RemarkEntry => {
  const isDescriptor = isRecord(value);
  const fail = failIn(index);

  for (const key of isDescriptor ? Object.keys(value) : []) {
    if (!DESCRIPTOR_KEYS.has(key)) fail(`has unknown option "${key}".`);
  }
  const {
    local = false,
    phase = 'both',
    plugin: entry,
    unsafe = [],
  }: Record<string, unknown> = isDescriptor ? value : { plugin: value };
  const [plugin, ...options] = Array.isArray(entry) ? entry : [entry];

  if (typeof plugin !== 'function') {
    failAt(index)('must be a function, plugin tuple, or descriptor object.');
  }
  if (typeof local !== 'boolean') fail('must set boolean "local".');
  if (!PHASES.has(phase)) {
    fail('must set "phase" to "both", "parse", or "serialize".');
  }
  if (!Array.isArray(unsafe)) return fail('must set "unsafe" to an array.');

  return {
    index,
    isLocal: local as boolean,
    options,
    phase: phase as RemarkEntry['phase'],
    plugin: plugin as MarkdownSyncPlugin,
    unsafe: unsafe.map((pattern) => readUnsafe(pattern, fail)),
  };
};

export const readRemarkPlugins = (
  plugins: ReadonlyArray<Readonly<MarkdownSyncPluggable>>
): RemarkEntry[] => plugins.map(readEntry);

const isSameEntry = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    // A plugin may keep state in its options, so equal copies differ.
    return a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);

  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      key === 'plugin'
        ? isSameEntry(a.plugin, b.plugin)
        : key in b && sameValue(a[key], b[key])
    )
  );
};

/** Whether two lists attach the same plugins with the same options. */
export const isSameRemarkPlugins = (
  a: readonly unknown[],
  b: readonly unknown[]
): boolean =>
  a === b ||
  (a.length === b.length && a.every((it, i) => isSameEntry(it, b[i])));

const isDisabled = ({ options }: RemarkEntry) => options[0] === false;

/**
 * What the writer escapes for these plugins. A plugin that only reads still
 * decides which text would read back as something else.
 */
export const unsafePatterns = (
  entries: readonly RemarkEntry[]
): MarkdownUnsafePattern[] => {
  const patterns = new Map<MarkdownSyncPlugin, MarkdownUnsafePattern[]>();

  for (const entry of entries) {
    const known = isDisabled(entry) ? [] : (patterns.get(entry.plugin) ?? []);

    patterns.set(entry.plugin, [...known, ...entry.unsafe]);
  }

  return [...patterns.values()].flat();
};

const mergeOptions = (before: unknown, after: unknown): unknown =>
  isRecord(before) && isRecord(after)
    ? Object.fromEntries(
        Object.keys({ ...before, ...after }).map((key) => [
          key,
          key in after ? mergeOptions(before[key], after[key]) : before[key],
        ])
      )
    : after;

/** A plugin runs once per phase. Its later options change the earlier ones. */
const addEntry = (entries: RemarkEntry[], entry: RemarkEntry): void => {
  const known = entries.find(({ plugin }) => plugin === entry.plugin);

  if (!known) {
    entries.push({ ...entry });

    return;
  }
  known.isLocal = entry.isLocal;
  if (entry.options.length === 0) return;
  const [first, ...rest] = entry.options;

  known.options = [mergeOptions(known.options[0], first), ...rest];
};

/** The extensions in a list, which may hold lists of them. */
export const extensionsIn = (value: unknown): Array<Record<string, unknown>> =>
  [value ?? []].flat(Number.POSITIVE_INFINITY).filter(isRecord);

const NEEDS_PARSER =
  'which only the parser it was made for can run. Turn on built-in syntax with the "syntax" option, such as { gfm: true }, or pass that parser as "processor".';

/** Plate reads the source itself, so no plugin may change how that is done. */
const checkReader = (
  host: Record<string, unknown>,
  data: Record<string, unknown>,
  fail: Fail
): void => {
  if (extensionsIn(data.micromarkExtensions).length > 0) {
    fail(`adds a tokenizer, ${NEEDS_PARSER}`);
  }
  if (host.parser || host.Parser) fail(`sets a parser, ${NEEDS_PARSER}`);
  for (const extension of extensionsIn(data.fromMarkdownExtensions)) {
    for (const key of ['canContainEols', 'enter', 'exit']) {
      if (Object.keys(extension[key] ?? {}).length > 0) {
        fail(`handles tokens, ${NEEDS_PARSER}`);
      }
    }
  }
};

/** The parts of a virtual file that a transformer may use. */
const fileOf = (value: string) => {
  const messages: unknown[] = [];

  return {
    data: {},
    fail(reason: unknown) {
      throw reason instanceof Error ? reason : new Error(String(reason));
    },
    message(reason: unknown) {
      messages.push(reason);

      return reason;
    },
    messages,
    toString: () => value,
    value,
  };
};

type Transform = (tree: unknown, file: unknown) => unknown;

/**
 * Runs synchronous remark plugins without unified. As `this`, a plugin gets a
 * host with `data`, `use` and `parse`. It may return a transform, and it may
 * add transforms, writer extensions and settings to `data`.
 */
export const attachRemarkPlugins = (
  plugins: readonly RemarkEntry[],
  phase: Phase,
  read: (source: string) => Root
): AttachedPlugins => {
  const entries: RemarkEntry[] = [];
  const transforms: Array<{ fail: Fail; run: Transform }> = [];
  let data: Record<string, unknown> = {};
  let isLocal = true;
  let at = 0;
  const host: Record<string, unknown> = {
    data(...args: unknown[]) {
      const [key, value] = args;

      if (args.length === 0) return data;
      if (typeof key !== 'string') data = key as typeof data;
      else if (args.length === 1) return data[key];
      else data[key] = value;

      return host;
    },
    parse: read,
    use(plugin: unknown, ...options: unknown[]) {
      const entry = readEntry([plugin, ...options], entries[at].index);

      addEntry(entries, { ...entry, isLocal: entries[at].isLocal });

      return host;
    },
  };

  for (const entry of plugins) {
    if (entry.phase === 'both' || entry.phase === phase) {
      addEntry(entries, entry);
    }
  }
  // A plugin may use another one, which then runs behind all of these.
  for (; at < entries.length; at += 1) {
    const entry = entries[at];
    const fail = failAt(entry.index);

    if (isDisabled(entry)) continue;
    const [first, ...rest] = entry.options;
    const options =
      entry.options.length > 0
        ? [first === true ? undefined : first, ...rest]
        : [];
    const run = (entry.plugin as (...args: unknown[]) => unknown).apply(
      host,
      options
    );

    if (isThenable(run)) fail('returned a thenable attacher result.');
    if (phase === 'parse') checkReader(host, data, fail);
    else if (host.compiler || host.Compiler) {
      fail('sets a compiler. Pass it in "processor" instead.');
    }
    if (run === undefined) continue;
    if (typeof run !== 'function') {
      fail('must return a synchronous transformer or undefined.');
    }
    if ((run as Transform).length >= 3) {
      fail(
        'returned a callback-style transformer. Only synchronous transformers are supported.'
      );
    }
    isLocal &&= entry.isLocal;
    transforms.push({ fail, run: run as Transform });
  }
  if (phase === 'parse') {
    // These see the tree right after the parser, so before all others.
    const early = extensionsIn(data.fromMarkdownExtensions).flatMap(
      ({ transforms: runs }) => (runs ?? []) as Transform[]
    );

    if (early.length > 0) {
      isLocal &&= entries.every((entry) => entry.isLocal);
      transforms.unshift(
        ...early.map((run) => ({ fail: failAt(entries[0].index), run }))
      );
    }
  }

  return {
    data,
    isEmpty: transforms.length === 0,
    isLocal,
    transform(tree, source = '') {
      if (transforms.length === 0) return tree;
      const file = fileOf(source);

      return transforms.reduce((current, { fail, run }) => {
        const result = run(current, file);

        if (isThenable(result)) fail('returned a thenable transformer result.');
        if (result instanceof Error) throw result;

        return (result ?? current) as Root;
      }, tree);
    },
  };
};
