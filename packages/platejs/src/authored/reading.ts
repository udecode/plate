import { type Editor, historyOf } from '../core/editor';
import { rangeOf, span, textblockAt } from '../core/read';
import { hostOf, hostSlot, type PluginHost } from '../core/reader';
import { createSignal } from '../core/signal';
import { getPluginStore, type StateStore } from '../core/stores';
import type {
  CapabilitySlot,
  Change,
  Doc,
  DocumentSession,
  EditorState,
  Lens,
  NodeKey,
  Point,
  Receipt,
  Result,
  Selection,
  Span,
  Step,
  Transaction,
  UpdateMeta,
} from '../core/types';
import { shareVisit } from '../core/visits';
import { userOf } from '../sync/writer';
import { deskOf, makeId, originalOf, originals, proposalsOf } from './ledger';
import { type Parts, partsIn, partsOf, type Projection } from './parts';
import type { AuthoredView } from './types';

export const KEY = 'authored';
export const VIEW: AuthoredView = {
  mode: 'all',
  intent: 'edit',
  activeId: null,
};
const STORE: Readonly<{ key: string; __store?: AuthoredView }> = { key: KEY };
export const viewStoreOf = (editor: Editor): StateStore<AuthoredView> =>
  getPluginStore(editor, STORE);
const fixedModes =
  /*#__PURE__*/
  new WeakMap<Editor, 'original' | 'accepted'>();
const readerByEditor =
  /*#__PURE__*/
  new WeakMap<Editor, Reader>();
const modeReaders =
  /*#__PURE__*/
  new WeakMap<Editor, Map<'original' | 'accepted', Reader>>();

/** What an editor shows of its suggestions, and whether edits become suggestions. */
export const authoredView = (editor: Editor): AuthoredView => {
  const fixed = fixedModes.get(editor);
  const view = { ...VIEW, ...viewStoreOf(originalOf(editor)).get() };
  return fixed ? { ...view, mode: fixed } : view;
};

/** What a view needs a projection for, or null when it shows the document itself. */
function lensOf({ mode, intent, activeId }: AuthoredView): Lens | null {
  if (mode === 'accepted') return { kind: 'proposed' };
  if (mode === 'active') {
    return { kind: 'proposed', ids: activeId === null ? [] : [activeId] };
  }
  if (mode === 'original') return { kind: 'base' };
  return intent === 'propose' ? { kind: 'proposed' } : null;
}
const isSameLens = (a: Lens | null, b: Lens | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
export const showsProjection = (editor: Editor): boolean =>
  lensOf(authoredView(editor)) !== null;

/** Where the place of a point is in another reading of the same document. Text that is not there leaves its left side. */
function placeIn(to: Doc, from: Doc, at: Point): Point {
  const hit = to.locate(from.anchor(at)).pieces[0];
  if (hit) return hit.anchor;
  const { root, pos } = at;
  const starts = [...from.resolve(at).map(({ start }) => start), 0];
  for (const start of starts.sort((a, b) => b - a)) {
    if (start >= pos) continue;
    const last = to.locate(from.anchor(span(start, pos, root))).pieces.at(-1);
    if (last) return { ...at, pos: last.focus.pos };
  }
  return { ...at, pos: 0 };
}
function selectionIn(
  doc: Doc,
  from: Doc,
  selection: Selection | null
): Selection | null {
  if (!selection || doc === from || selection.kind === 'record') {
    return selection;
  }
  if (selection.kind === 'node') {
    return selection.keys.every((key) => doc.node(key)) ? selection : null;
  }
  if (selection.kind === 'grid') {
    const { anchor, focus } = selection;
    return doc.node(anchor) && doc.node(focus) ? selection : null;
  }
  const move = ({ anchor, focus }: Span): Span => ({
    anchor: placeIn(doc, from, anchor),
    focus: placeIn(doc, from, focus),
  });
  return selection.kind === 'text'
    ? { kind: 'text', range: move(selection.range) }
    : { ...selection, ranges: selection.ranges.map(move) };
}

/** A transaction that can move the selection and nothing else. */
function lookOnly(tx: Transaction): Transaction {
  const own: Transaction = {
    get start() {
      return tx.start;
    },
    get state() {
      return tx.state;
    },
    step(edit: Step) {
      if (edit.kind !== 'selection') tx.refuse('read-only');
      tx.step(edit);
    },
    run: (command, input) => command(own, input),
    marks: (next) => tx.marks(next),
    emit: (key, value) => tx.emit(key, value),
    refuse: (code) => tx.refuse(code),
  };
  return own;
}

interface Reading {
  /** The state of the document that this was read from. */
  readonly on: EditorState;
  readonly view: AuthoredView;
  readonly state: EditorState;
  readonly projection: Projection | null;
  parts?: Parts;
}
type Caret = Pick<EditorState, 'doc' | 'selection' | 'storedMarks'>;

interface Reader {
  readonly editor: Editor;
  readonly read: () => Reading;
  /** The suggestion that takes what is typed at a place: one of this user next to it, or a new one. */
  readonly idAt: (range: Span | null) => string;
  /** Adds an edit to a suggestion, starting from what a view with suggestions in the text shows. */
  propose<T>(
    id: string,
    run: (tx: Transaction) => T,
    meta?: UpdateMeta
  ): Result<T>;
}
const readers =
  /*#__PURE__*/
  new WeakMap<Editor, Reader>();
export const readerOf = (editor: Editor): Reader | undefined =>
  readerByEditor.get(editor) ??
  (isReading(editor) ? readers.get(originalOf(editor)) : undefined);
/** Whether `authoredEditor` made an editor. */
export const isReading = (editor: Editor): boolean => originals.has(editor);
/** Which suggestions are in the text of an editor. */
export const lensShown = (editor: Editor): Lens =>
  (isReading(editor) && lensOf(authoredView(editor))) || { kind: 'base' };
/** The suggestions in a projection that a view shows, with their places in it. */
export function partsShown(editor: Editor): Reading['parts'] | null {
  const reading = readerOf(editor)?.read();
  if (!reading?.projection || reading.view.mode === 'original') return null;
  const desk = deskOf(editor);
  reading.parts ??= partsIn(reading.on, reading.projection, proposalsOf(desk));
  return reading.parts;
}

/**
 * The editor as its view shows it. Give it to views, toolbars and shortcuts, and give the editor itself to whatever saves
 * or connects the document. They are the same until `authoredSetView` asks for suggestions in the text: then this one
 * reads as if they were accepted, and its edits become suggestions. Pass `mode` to bind a read-only projection view
 * (`'original'` or `'accepted'`) over the same underlying editor without creating a second editor.
 */
export function authoredEditor(
  from: Editor,
  mode?: 'original' | 'accepted'
): Editor {
  const editor = originalOf(from);
  if (mode) {
    let byMode = modeReaders.get(editor);
    if (!byMode) {
      byMode = new Map();
      modeReaders.set(editor, byMode);
    }
    const existing = byMode.get(mode);
    if (existing) return existing.editor;
    const reader = createReader(editor, mode);
    byMode.set(mode, reader);
    fixedModes.set(reader.editor, mode);
    readerByEditor.set(reader.editor, reader);
    return reader.editor;
  }
  const known = readers.get(editor);
  if (known) return known.editor;
  const reader = createReader(editor);
  readers.set(editor, reader);
  readerByEditor.set(reader.editor, reader);
  return reader.editor;
}

function createReader(
  base: Editor,
  fixedMode?: 'original' | 'accepted'
): Reader {
  const { session } = deskOf(base);
  const store = viewStoreOf(base);
  const activeView = (): AuthoredView => {
    const view = authoredView(base);
    return fixedMode ? { ...view, mode: fixedMode } : view;
  };
  const { tell, subscribe } = createSignal<[receipt: Receipt]>();
  let listening = 0;
  let stop: (() => void) | null = null;
  let last: Reading | null = null;
  /** What an edit in progress leaves selected. */
  let next: Caret | null = null;
  /** Counts down, so that a view never takes a reading for a version of the document. */
  let version = 0;

  const host: PluginHost = Object.create(hostOf(base), {
    session: { get: () => own },
    editor: { get: () => editor },
  });
  const { key } = hostSlot(host);
  const fieldOf =
    (state: EditorState): EditorState['field'] =>
    <T>(slot: CapabilitySlot<T>) =>
      slot.key === key ? (host as T) : state.field(slot);
  const dress = (on: EditorState): EditorState => ({
    version: on.version,
    schema: on.schema,
    doc: on.doc,
    selection: on.selection,
    storedMarks: on.storedMarks,
    field: fieldOf(on),
  });
  const wear = (
    on: EditorState,
    doc: Doc,
    { selection, storedMarks }: Omit<Caret, 'doc'>
  ): EditorState => {
    version -= 1;
    return {
      version,
      schema: on.schema,
      doc,
      selection,
      storedMarks,
      field: fieldOf(on),
    };
  };
  const read = (): Reading => {
    const on = session.state;
    const view = fixedMode ? activeView() : store.get();
    if (last?.on === on && last.view === view) return last;
    const lens = lensOf(activeView());
    if (!lens) {
      last = { on, view, state: dress(on), projection: null };
      return last;
    }
    const before = last?.projection ? last : null;
    if (
      before?.on === on &&
      isSameLens(lensOf({ ...VIEW, ...before.view }), lens)
    ) {
      last = { ...before, view };
      return last;
    }
    const projection = deskOf(base).ledger.project(lens);
    const doc = lens.kind === 'base' ? on.doc : projection.doc;
    const caret = next ?? before?.state ?? on;
    const state = wear(on, doc, {
      selection: selectionIn(doc, caret.doc, caret.selection),
      storedMarks: next?.storedMarks ?? {},
    });
    last = { on, view, projection, state };
    return last;
  };
  const between = (
    before: EditorState,
    after: EditorState,
    from: Pick<Receipt, 'change' | 'changes' | 'dirty'>
  ): Receipt => ({
    ...from,
    before,
    after,
    // An edit inside of a block can bring or take the blocks of a suggestion.
    reshaped: before.doc !== after.doc,
    map: (target) =>
      after.doc.locate(
        'encoded' in target ? target : before.doc.anchor(target)
      ),
  });
  const receipts = new WeakMap<Receipt, Receipt>();
  /** The state that listeners know. */
  let heard: EditorState | null = null;
  let lastOriginalParts = new Map<string, readonly unknown[]>();
  const translate = (receipt: Receipt, start: EditorState): Receipt => {
    const known = receipts.get(receipt);
    if (known) return known;
    const { state, projection, view } = read();
    let { dirty } = receipt;
    if (projection && view.mode === 'original' && dirty.length === 0) {
      const nextParts = partsOf(deskOf(base)).read();
      const extra = new Set<NodeKey>();
      const addPartBlocks = (list: ReadonlyArray<{ readonly base: Span }>) => {
        for (const part of list) {
          for (const pt of [part.base.anchor, part.base.focus]) {
            const chain = state.doc.resolve(pt);
            if (chain[0]) extra.add(chain[0].key);
          }
        }
      };
      for (const [id, list] of nextParts) {
        if (lastOriginalParts.get(id) !== list) {
          addPartBlocks(list);
        }
      }
      for (const [id, prev] of lastOriginalParts) {
        if (!nextParts.has(id)) {
          addPartBlocks(prev as ReadonlyArray<{ readonly base: Span }>);
        }
      }
      lastOriginalParts = new Map(nextParts);
      if (extra.size > 0) dirty = [...extra];
    }
    // The steps of the log count positions in other documents, so a view has to compare what it shows.
    const own: Receipt = projection
      ? between(start, state, {
          ...receipt,
          changes:
            view.mode === 'original' &&
            receipt.dirty.length === 0 &&
            dirty.length > 0
              ? [quiet('review', [])]
              : [],
          dirty,
        })
      : { ...receipt, before: start, after: state };
    receipts.set(receipt, own);
    return own;
  };
  const say = (receipt: Receipt) => {
    heard = receipt.after;
    tell(receipt);
  };
  const quiet = (origin: Change['origin'], steps: readonly Step[]): Change => ({
    id: '',
    actor: base.userId,
    steps,
    inverse: [],
    effects: [],
    origin,
    tags: [],
  });
  const listen = () => {
    heard = read().state;
    const stopSession = session.subscribe((receipt) =>
      say(translate(receipt, heard ?? read().state))
    );
    const stopStore = store.subscribe(() => {
      const before = heard ?? read().state;
      const { state } = read();
      if (state === before || state.doc === before.doc) {
        heard = state;
        return;
      }
      // Without changes, listeners take the document for another one, and that is what it is to them.
      say(
        between(before, state, {
          change: quiet('review', []),
          changes: [],
          dirty: [],
        })
      );
    });
    return () => {
      stopSession();
      stopStore();
      heard = null;
    };
  };

  const run = <T>(
    id: string,
    lens: Lens,
    edit: (tx: Transaction) => T,
    meta?: UpdateMeta
  ): Result<T> => {
    const { state: before } = read();
    const canEdit = !isPreview();
    let result: Result<T>;
    try {
      result = deskOf(base).ledger.propose(
        id,
        lens,
        (tx) => {
          tx.step({ kind: 'selection', value: before.selection });
          tx.marks(before.storedMarks);
          const value = edit(canEdit ? tx : lookOnly(tx));
          next = tx.state;
          return value;
        },
        undefined,
        meta
      );
      if (result.status === 'committed') {
        return {
          ...result,
          receipt: translate(result.receipt, before),
        };
      }
    } finally {
      const { selection, storedMarks } = next ?? before;
      next = null;
      caret = { selection, storedMarks };
    }
    if (result.status !== 'unchanged') return result;
    const { selection, storedMarks } = caret;
    if (selection === before.selection && storedMarks === before.storedMarks) {
      return result;
    }
    if (selection !== before.selection) historyOf(base)?.boundary();
    const { on, projection, view, parts } = read();
    const state = wear(on, before.doc, caret);
    last = { on, projection, view, state, ...(parts && { parts }) };
    const change = quiet('user', [{ kind: 'selection', value: selection }]);
    const receipt = between(before, state, {
      change,
      changes: [change],
      dirty: [],
    });
    if (listening) say(receipt);
    return { status: 'committed', value: result.value, receipt };
  };
  let caret: Omit<Caret, 'doc'> = { selection: null, storedMarks: {} };

  const isPreview = () => activeView().mode !== 'all';
  const idAt = (range: Span | null): string => {
    const own = userOf(base.userId);
    if (range) {
      const from = Math.min(range.anchor.pos, range.focus.pos);
      const to = Math.max(range.anchor.pos, range.focus.pos);
      const proposals = proposalsOf(deskOf(base));
      for (const [id, parts] of [...(partsShown(editor) ?? [])].reverse()) {
        const { author = '' } = proposals.get(id) ?? {};
        if (userOf(author) !== own) continue;
        for (const { shown, kind } of parts) {
          if (kind !== 'insert' && kind !== 'delete') continue;
          const { anchor, focus } = shown;
          if (anchor.root !== range.anchor.root) continue;
          if (anchor.pos <= to && focus.pos >= from) return id;
        }
      }
    }
    return makeId();
  };
  const update = <T>(
    edit: (tx: Transaction) => T,
    meta?: UpdateMeta
  ): Result<T> => {
    const lens = lensOf(activeView());
    if (lens) {
      return run(idAt(rangeOf(read().state.selection)), lens, edit, meta);
    }
    const { state: before } = read();
    const result = session.update(edit, meta);
    return result.status === 'committed'
      ? { ...result, receipt: translate(result.receipt, before) }
      : result;
  };
  const can = (edit: (tx: Transaction) => void): boolean => {
    const lens = lensOf(activeView());
    const baseHost = hostOf(base);
    const prevDry = baseHost.isDry;
    baseHost.isDry = true;
    try {
      if (!lens) return session.can(edit);
      if (isPreview()) return false;
      let isDone = false;
      const { selection, storedMarks } = read().state;
      // The ledger has no way to ask, so this makes the edit and refuses it at the end.
      deskOf(base).ledger.propose(makeId(), lens, (tx) => {
        tx.step({ kind: 'selection', value: selection });
        tx.marks(storedMarks);
        edit(tx);
        isDone = true;
        tx.refuse('only-asked');
      });
      return isDone;
    } finally {
      baseHost.isDry = prevDry;
    }
  };
  const onCommit = (listener: (receipt: Receipt) => void) => {
    if (!listening) stop = listen();
    listening += 1;
    const off = subscribe(listener);
    let isOn = true;
    return () => {
      if (!isOn) return;
      isOn = false;
      off();
      listening -= 1;
      if (!listening) stop?.();
    };
  };
  const own: DocumentSession = {
    id: session.id,
    get epoch() {
      return session.epoch;
    },
    get state() {
      return read().state;
    },
    update,
    can,
    subscribe: onCommit,
    reconfigure: (program) => session.reconfigure(program),
    detach: () => session.detach(),
    destroy: () => session.destroy(),
  };
  const editor: Editor = {
    id: base.id,
    userId: base.userId,
    get state() {
      return read().state;
    },
    get doc() {
      return read().state.doc;
    },
    get selection() {
      return read().state.selection;
    },
    get plugins() {
      return base.plugins;
    },
    get readOnly() {
      return base.readOnly || isPreview();
    },
    set readOnly(value) {
      base.readOnly = value;
    },
    update(edit, meta) {
      const result = update(edit, meta);
      return result.status === 'committed' ? result.receipt : null;
    },
    updateResult: update,
    can,
    subscribe: onCommit,
    onConfigure: base.onConfigure,
    refresh: () => base.refresh(),
    configure: (plugins) => base.configure(plugins),
    unmount() {
      base.unmount();
    },
    destroy: () => base.destroy(),
  };
  originals.set(editor, base);
  shareVisit(own, session);
  return {
    editor,
    read,
    idAt,
    propose: (id, edit, meta) =>
      run(id, lensOf(authoredView(base)) ?? { kind: 'base' }, edit, meta),
  };
}

/** Changes what an editor shows of its suggestions. The caret stays at the text it was in. */
export function authoredSetView(
  from: Editor,
  patch: Partial<AuthoredView>
): void {
  const base = originalOf(from);
  const now = authoredView(base);
  const next = { ...now, ...patch };
  const shown = readers.get(base)?.read();
  if (shown?.projection && !lensOf(next)) {
    // The document itself has a selection of its own, from before the suggestions were in the text.
    const { state } = shown;
    const { state: on } = deskOf(base).session;
    const value = selectionIn(on.doc, state.doc, state.selection);
    const isPlace = (at: Point) => textblockAt(on, at) !== null;
    const range = rangeOf(value);
    if (!range || (isPlace(range.anchor) && isPlace(range.focus))) {
      base.update((tx) => tx.step({ kind: 'selection', value }), {
        save: false,
      });
    }
  }
  const wasReadOnly = now.mode !== 'all';
  viewStoreOf(base).set(patch);
  if (wasReadOnly !== (next.mode !== 'all')) base.refresh();
}
