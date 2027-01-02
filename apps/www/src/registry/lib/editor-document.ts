import {
  type Span,
  type EditorState,
  type NodeJSON,
  type NodeKey,
  type Reader,
  stateOf,
  blocksIn,
  ends,
  elementOf,
  type DocumentJSON,
  type Editor,
  hasEdits,
  type Receipt,
  span,
  valueOf,
} from 'platejs';

/** An input rule can commit again before the outer receipt reaches listeners. */
export function subscribeDocumentEdits(
  editor: Editor,
  notify: (receipt: Receipt) => void
) {
  let last = editor.state;
  return editor.subscribe((receipt) => {
    const next = editor.state;
    if (last === next || !hasEdits(receipt)) return;
    last = next;
    notify(receipt);
  });
}

/** Controlled hosts need a synchronous document export for each distinct edit. */
export function onDocumentChange(
  editor: Editor,
  emit: (value: DocumentJSON, receipt: Receipt) => void
) {
  return subscribeDocumentEdits(editor, (receipt) =>
    emit(valueOf(editor), receipt)
  );
}

export function topBlockAt(reader: Reader, index: number, root?: string) {
  const { doc } = stateOf(reader);
  const at = doc.point([index], 0, root);
  if (!at) return null;
  const block = doc.blocks(span(at.pos, at.pos + 1, root))[0];
  return block ? elementOf(reader, block.key) : null;
}

/** Update a root's top-level projection by reading only the blocks replaced between states. */
export function syncRootList<T>(
  list: readonly T[],
  before: EditorState,
  after: EditorState,
  project: (node: NodeJSON) => T,
  root?: string
): readonly T[] {
  const ranges = after.doc.splices(before.doc, root);
  if (ranges.length === 0) return list;
  const next = [...list];
  for (let s = ranges.length - 1; s >= 0; s -= 1) {
    const [from, to, start, end] = ranges[s];
    const added: T[] = [];
    for (let i = start; i < end; i += 1) {
      const at = after.doc.point([i], 0, root);
      const blk = at
        ? after.doc.blocks(span(at.pos, at.pos + 1, root))[0]
        : undefined;
      if (blk) added.push(project(blk.node));
    }
    next.splice(from, to - from, ...added);
  }
  return next;
}

/** Keep per-root top-level node lists in sync with live state via structural splices. */
export function createRootTracker(initial: EditorState) {
  let prev = initial;
  const seeded = valueOf(initial);
  const lists = new Map<string | undefined, readonly NodeJSON[]>([
    [undefined, seeded.children],
  ]);
  for (const root of initial.doc.roots()) {
    lists.set(root, seeded.roots?.[root] ?? []);
  }
  return {
    read(state: EditorState, root?: string): readonly NodeJSON[] {
      if (state.doc !== prev.doc) {
        const active = new Set<string | undefined>([
          undefined,
          ...state.doc.roots(),
        ]);
        for (const key of lists.keys()) {
          if (!active.has(key)) lists.delete(key);
        }
        for (const key of active) {
          lists.set(
            key,
            syncRootList(lists.get(key) ?? [], prev, state, (node) => node, key)
          );
        }
        prev = state;
      }
      return lists.get(root) ?? [];
    },
  };
}

export function* visibleTextBlocks(
  state: EditorState,
  visible: readonly Span[]
) {
  const seen = new Set<NodeKey>();
  for (const range of visible) {
    if (ends(range).root) continue;
    for (const block of blocksIn(state, range)) {
      if (seen.has(block.key)) continue;
      seen.add(block.key);
      yield block;
    }
  }
}
