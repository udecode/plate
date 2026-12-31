import { createEditor, type Editor, type EditorOptions } from './editor';
import type { Plugin } from './facet';
import { contributionFacet } from './facets';
import { hasEdits, isCollapsed, valueOf } from './read';
import { createSignal } from './signal';
import { copyPluginStores } from './stores';
import type {
  DocumentJSON,
  Point,
  Receipt,
  Result,
  Span,
  Transaction,
} from './types';

/**
 * A copy of an editor to try edits in. It has the same plugins, plugin states and text selection, and nothing in it
 * reaches the editor it came from.
 */
export function createBranch(
  editor: Editor,
  options: Omit<EditorOptions, 'plugins'> &
    Readonly<{
      /** Keys of plugins that stay out, such as one that connects to a room. */
      without?: readonly string[];
    }> = {}
): Editor {
  const { without = [], ...rest } = options;
  const excluded = new Set(['sync', ...without]);
  const isIn = (plugin: Plugin): boolean =>
    Array.isArray(plugin) || !('key' in plugin) || !excluded.has(plugin.key);
  const prune = (plugins: readonly Plugin[]): readonly Plugin[] =>
    plugins
      .filter(isIn)
      .map((plugin) => (Array.isArray(plugin) ? prune(plugin) : plugin));
  const { selection } = editor;
  let baseValue: DocumentJSON | null = null;
  if (!options.initialValue) {
    for (const contrib of editor.plugins.getFacet(contributionFacet)) {
      if (
        contrib.id === 'core.branchValue' &&
        typeof contrib.value === 'function'
      ) {
        const projected = (
          contrib.value as (ed: Editor) => DocumentJSON | null
        )(editor);
        if (projected) {
          baseValue = projected;
          break;
        }
      }
    }
  }
  const initialValue = options.initialValue ?? baseValue ?? valueOf(editor);
  const branch = createEditor({
    userId: editor.userId,
    readOnly: editor.readOnly,
    initialValue,
    initialSelection:
      !baseValue && selection?.kind === 'text' && !options.initialValue
        ? selection
        : null,
    ...rest,
    plugins: prune(editor.plugins.input),
  });
  copyPluginStores(editor, branch);
  return branch;
}

/** Read-only snapshot of a speculative branch lane's state and metadata. */
export interface LaneSnapshot<T, M> {
  readonly id: string;
  readonly status: 'active' | 'committed' | 'aborted';
  /** Where the content would go. It moves with the edits around it. */
  readonly at: Span;
  /** The content so far. */
  readonly tail: T;
  readonly meta: M;
}
/** Isolated speculative editing branch that can commit or discard changes independently. */
export interface SpeculativeLane<T, M> {
  snapshot(): LaneSnapshot<T, M>;
  /** Changes what is proposed. A lane that has ended stays as it is. */
  revise(
    patch: Partial<Pick<LaneSnapshot<T, M>, 'tail'>> &
      Readonly<{ at?: Span; meta?: Partial<M> }>
  ): LaneSnapshot<T, M>;
  /** Puts the content into the document and ends the lane. A refused edit leaves it open. */
  promote<R>(
    apply: (tx: Transaction, lane: LaneSnapshot<T, M>) => R
  ): Result<R>;
  abort(): void;
  subscribe(listener: (lane: LaneSnapshot<T, M>) => void): () => void;
}
interface Lane extends SpeculativeLane<unknown, unknown> {}
const lanes =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, Lane>>();
const laneSignals =
  /*#__PURE__*/
  new WeakMap<Editor, ReturnType<typeof createSignal<[]>>>();

const tellLanes = (editor: Editor): void => {
  laneSignals.get(editor)?.tell();
};
const isSamePlace = (a: Span, b: Span): boolean =>
  a.anchor.pos === b.anchor.pos &&
  a.focus.pos === b.focus.pos &&
  a.anchor.root === b.anchor.root;
let count = 0;

/**
 * Holds content that is not in the document yet, such as a completion while it streams in. Other edits move the lane, or
 * end it when its place is gone. A second lane with the same id ends the first.
 */
export function openSpeculativeLane<T, M extends object = object>(
  editor: Editor,
  options: Readonly<{
    id?: string;
    at: Span | Point;
    tail: T;
    meta?: M;
    /** What an edit to the document does. It moves the lane when omitted. */
    onEdit?: 'move' | 'abort';
  }>
): SpeculativeLane<T, M> {
  const { at, tail, onEdit = 'move', meta = {} as M } = options;
  const { id = `lane-${(count += 1)}` } = options;
  const signal = createSignal<[lane: LaneSnapshot<T, M>]>();
  let isOwn = false;
  let now: LaneSnapshot<T, M> = {
    id,
    status: 'active',
    at: 'pos' in at ? { anchor: at, focus: at } : at,
    tail,
    meta,
  };
  const open = lanes.get(editor) ?? new Map<string, Lane>();
  lanes.set(editor, open);
  const tell = (next: Partial<LaneSnapshot<T, M>>) => {
    const last = now;
    now = { ...now, ...next };
    if (now.status !== 'active') {
      stop();
      if (open.get(id) === lane) open.delete(id);
    }
    // Content streams in many times a second. Only those who subscribed to the lane hear about it.
    const isElsewhere =
      now.status !== last.status || !isSamePlace(now.at, last.at);
    signal.tell(now);
    tellLanes(editor);
    if (isElsewhere) editor.refresh();
  };
  const onCommit = (receipt: Receipt) => {
    if (isOwn || !hasEdits(receipt)) return;
    // A range without content has no pieces, so a caret goes in as a point.
    const from = isCollapsed(now.at) ? now.at.anchor : now.at;
    const [place] = onEdit === 'move' ? receipt.map(from).pieces : [];
    if (!place) tell({ status: 'aborted' });
    else if (!isSamePlace(place, now.at)) tell({ at: place });
  };
  const lane: SpeculativeLane<T, M> = {
    snapshot: () => now,
    revise({ meta: more, ...patch }) {
      if (now.status === 'active') {
        tell({ ...patch, ...(more && { meta: { ...now.meta, ...more } }) });
      }
      return now;
    },
    promote(apply) {
      if (now.status !== 'active') {
        return { status: 'refused', code: 'lane-closed', blockers: [] };
      }
      isOwn = true;
      try {
        const result = editor.updateResult((tx) => apply(tx, now));
        if (result.status !== 'refused') tell({ status: 'committed' });
        return result;
      } finally {
        isOwn = false;
      }
    },
    abort() {
      if (now.status === 'active') tell({ status: 'aborted' });
    },
    subscribe: signal.subscribe,
  };
  open.get(id)?.abort();
  open.set(id, lane);
  const stop = editor.subscribe(onCommit);
  tellLanes(editor);
  editor.refresh();
  return lane;
}
/** Subscribes to any open, revision, or close event across an editor's speculative lanes. */
export const subscribeSpeculativeLanes = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  let signal = laneSignals.get(editor);
  if (!signal) {
    signal = createSignal();
    laneSignals.set(editor, signal);
  }
  return signal.subscribe(listener);
};
/** The open lanes of an editor. */
export const speculativeLanes = (
  editor: Editor
): ReadonlyArray<LaneSnapshot<unknown, unknown>> =>
  [...(lanes.get(editor)?.values() ?? [])].map((lane) => lane.snapshot());
