import type {
  Anchor,
  Mapping,
  Point,
  Slice,
  Span,
  Transaction,
} from '../../model';
import { elementAt, sliceOf, sliceRange } from '../../model/slice';
import type { Transfer } from '../../view/types';
import { DEL, fresh, point, select, span } from './edit';
import type { View } from './index';
import { claim } from './input';

type Drag = { source: Transfers; anchor: Anchor; move: boolean };
const drags = new WeakMap<Document, Drag>();
function single(mapped: Mapping) {
  return !mapped.conflicts.length &&
    !mapped.deleted.length &&
    mapped.pieces.length === 1
    ? mapped.pieces[0]
    : null;
}
export class Transfers {
  /** Ends the writes to a clipboard or a drag that are not done. */
  readonly #pending = new Map<(success: boolean) => void, string>();
  #generation = 0;
  #lifetime = 0;
  readonly #view: View;
  constructor(view: View) {
    this.#view = view;
    for (const name of ['copy', 'cut', 'paste'] as const) {
      view.on(name, (e) => {
        const { clipboardData: data } = e;
        view.flush();
        // Selected nodes and cells have no text range. What is pasted takes their place.
        const target = view.isWhole ? null : view.range;
        if (name !== 'paste') this.#write(e, data, name);
        else if ((target || view.isWhole) && data && !view.readOnly) {
          if (target && !view.state.selection) view.choose(target);
          this.#read(e, data, target);
        } else claim(e);
      });
    }
    for (const name of [
      'dragstart',
      'dragenter',
      'dragover',
      'dragleave',
      'drop',
      'dragend',
    ] as const) {
      view.on(name, (e) => {
        view.flush();
        const at = view.hit(e.clientX, e.clientY);
        if (view.intent(e, at)) {
          if (name === 'dragend' || name === 'drop') this.#release();
          claim(e);
          return;
        }
        if (name === 'dragstart') {
          this.#release();
          this.#write(e, e.dataTransfer, 'drag');
        }
        if (
          (name === 'dragover' || name === 'dragenter') &&
          !view.readOnly &&
          at &&
          view.hooks.transfer
        ) {
          claim(e);
          const drag = drags.get(view.doc);
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect =
              drag?.move && !e.altKey && !e.ctrlKey ? 'move' : 'copy';
          }
          const { scroller } = view.viewport;
          const rect = scroller.getBoundingClientRect();
          if (e.clientY < rect.top + 16) scroller.scrollTop -= 16;
          if (e.clientY > rect.bottom - 16) scroller.scrollTop += 16;
        }
        if (name === 'drop' && e.dataTransfer) {
          if (view.readOnly) claim(e);
          else if (at) {
            this.#read(e, e.dataTransfer, span(at), drags.get(view.doc));
          }
          drags.delete(view.doc);
        }
        if (name === 'dragend') this.#release();
      });
    }
    // Native dragstart cancels the pointer stream before the browser delivers drop.
    view.on('keydown', (e) => {
      if (e.key === 'Escape') this.#release();
    });
  }
  pin() {
    const drag = drags.get(this.#view.doc);
    return drag?.source === this
      ? single(this.#view.state.doc.locate(drag.anchor))?.anchor
      : null;
  }
  #release() {
    for (const [end, op] of this.#pending) if (op === 'drag') end(false);
    if (drags.get(this.#view.doc)?.source === this) {
      drags.delete(this.#view.doc);
    }
  }
  destroy() {
    this.#release();
    this.#lifetime += 1;
    for (const [end] of this.#pending) end(false);
  }
  #allowed(anchor: Anchor, op: 'move' | 'paste' | 'drop' | 'copy' | 'cut') {
    const v = this.#view;
    if (
      !v.live ||
      (op !== 'copy' && v.readOnly) ||
      anchor.root !== v.root ||
      anchor.epoch !== v.session.epoch
    ) {
      return null;
    }
    const mapped = v.state.doc.locate(anchor);
    return v.hooks.transfer?.allow(op, mapped) ? single(mapped) : null;
  }
  /** The selected nodes, or the table with the selected cells. */
  #spots(): Anchor[] {
    const { state } = this.#view;
    const { selection } = state;
    const keys =
      selection?.kind === 'node'
        ? selection.keys
        : selection?.kind === 'grid'
          ? [selection.table]
          : [];
    return keys.flatMap((key) => {
      const found = elementAt(state, key);
      if (!found) return [];
      const { at, end, root } = found;
      return state.doc.anchor(span(point(at, root), point(end + 1, root)));
    });
  }
  #allowsAll(spots: readonly Anchor[], op: 'paste' | 'drop' | 'copy' | 'cut') {
    return spots.length > 0 && spots.every((spot) => this.#allowed(spot, op));
  }
  /** What selected nodes or cells copy. */
  #whole(): Slice | null {
    const { hooks, state } = this.#view;
    if (state.selection?.kind !== 'node') {
      return hooks.transfer?.cells?.(state) ?? null;
    }
    const children = state.selection.keys.flatMap(
      (key) => state.doc.node(key)?.value ?? []
    );
    return children.length ? sliceOf(children) : null;
  }
  /** What a range gives away, or null when it may not. What a view hides stays behind. */
  take(range: Span, op: 'copy' | 'cut') {
    const v = this.#view;
    const at = v.state.doc.anchor(range);
    if (!this.#allowed(at, op)) return null;
    const all = v.coverage(range);
    const parts = all.flatMap((c) => (c.copyPolicy === 'model' ? c.range : []));
    // Rows that are not drawn split the range, but only an excluded part leaves a gap in it.
    const isWhole = parts.length === all.length;
    const slices = (isWhole ? [range] : parts).map((part) =>
      sliceRange(v.state, part)
    );
    const [only] = slices;
    const slice =
      only && slices.length === 1
        ? only
        : sliceOf(slices.flatMap(({ value }) => value.children));
    return { at, isWhole, parts, slice };
  }
  /** Deletes the parts that a range gave away. */
  cut(tx: Transaction, parts: readonly Span[]) {
    const { renderer, root } = this.#view;
    /** Keeps the surrounding blocks when the cut stops at a hidden block. */
    const gap = (end: 'anchor' | 'focus', { pos }: Point) =>
      Number(renderer.folds.some((c) => c.block && c.range[end].pos === pos));
    for (const { anchor, focus } of [...parts].reverse()) {
      const from = anchor.pos + gap('focus', anchor);
      const to = focus.pos - gap('anchor', focus);
      if (from < to) {
        this.#view.put(
          tx,
          DEL,
          span(point(from, root), point(to, root, -1)),
          true
        );
      }
    }
  }
  #write(
    e: ClipboardEvent | DragEvent,
    data: DataTransfer | null,
    op: 'copy' | 'cut' | 'drag'
  ) {
    const v = this.#view;
    const { transfer } = v.hooks;
    const isDrag = op === 'drag';
    const use = isDrag ? 'copy' : op;
    if (!transfer) {
      if (op === 'cut') claim(e);
      return;
    }
    if (v.isWhole) {
      const spots = this.#spots();
      const isAllowed = this.#allowsAll(spots, use);
      if (!isDrag || !isAllowed) claim(e);
      const nodes = !isDrag && isAllowed && this.#whole();
      if (!nodes) return;
      this.publish(e, data, op, transfer.encode(nodes, op), () => {
        if (op !== 'cut' || !this.#allowsAll(spots, op)) return;
        v.enter(DEL);
      });
      return;
    }
    if (!v.range || v.range.anchor.pos === v.range.focus.pos) return;
    const taken = this.take(v.renderer.expandAtomic(v.range), use);
    // A drag that carries nothing does not start.
    const isSome = taken?.parts.length;
    if (!isDrag || !isSome) claim(e);
    if (!isSome) return;
    this.publish(e, data, op, transfer.encode(taken.slice, op), () => {
      if (op === 'cut' && this.#allowed(taken.at, op)) {
        v.change((tx) => this.cut(tx, taken.parts));
      }
      if (isDrag) {
        drags.set(v.doc, {
          source: this,
          anchor: taken.at,
          move: taken.isWhole && !!this.#allowed(taken.at, 'move'),
        });
      }
    });
  }
  /** Writes to a clipboard or a drag, and goes on only once all of it is there. */
  publish(
    e: ClipboardEvent | DragEvent,
    data: DataTransfer | null,
    op: 'copy' | 'cut' | 'drag',
    encoded: ReturnType<Transfer['encode']>,
    complete: () => void
  ) {
    const v = this.#view;
    const { epoch } = v.session;
    this.#generation += 1;
    const generation = this.#generation;
    const revision = v.state.version;
    const end = (written: boolean) => {
      if (!this.#pending.delete(end)) return;
      const success =
        written &&
        generation === this.#generation &&
        v.live &&
        v.session.epoch === epoch &&
        (op !== 'cut' || revision === v.state.version);
      encoded.finish(success);
      if (!success) {
        if (op === 'drag' && data && e.eventPhase) claim(e);
        return;
      }
      complete();
    };
    this.#pending.set(end, op);
    if (!data || !encoded.data.size) {
      end(false);
      return;
    }
    const writer: { setData(mime: string, content: string): unknown } = data;
    const writes: unknown[] = [];
    try {
      for (const [type, value] of encoded.data) {
        const result = writer.setData(type, value);
        if (result instanceof Object) writes.push(result);
        else if (
          result === false ||
          (data.types
            ? ![...data.types].includes(type.toLowerCase())
            : data.getData(type) !== value)
        ) {
          end(false);
          return;
        }
      }
    } catch {
      end(false);
      return;
    }
    if (writes.length) {
      void Promise.all(writes).then(
        (results) => end(!results.includes(false)),
        () => end(false)
      );
    } else end(true);
  }
  #read(
    e: ClipboardEvent | DragEvent,
    data: DataTransfer,
    target: Span | null,
    drag?: Drag
  ) {
    const v = this.#view;
    const { transfer } = v.hooks;
    const op = e.type === 'drop' ? 'drop' : 'paste';
    const spots = target
      ? [v.state.doc.anchor(v.renderer.expandAtomic(target))]
      : this.#spots();
    const [anchor] = spots;
    const lifetime = this.#lifetime;
    const review = v.hooks.review?.();
    if (!transfer || !anchor || !this.#allowsAll(spots, op)) {
      claim(e);
      return;
    }
    const move = drag?.move && 'altKey' in e && !e.altKey && !e.ctrlKey;
    const source = drag?.source;
    const same = !!source && source.#view.session === v.session;
    const complete = (slice: Slice | null) => {
      if (
        !slice?.value.children.length ||
        this.#lifetime !== lifetime ||
        !v.live ||
        v.hooks.transfer !== transfer
      ) {
        return;
      }
      const current = v.hooks.review?.();
      if (
        current?.ledger !== review?.ledger ||
        current?.into !== review?.into
      ) {
        return;
      }
      v.flush();
      const range = this.#allowed(anchor, op);
      if (!range || !this.#allowsAll(spots, op)) return;
      const original =
        drag && source && source.#allowed(drag.anchor, move ? 'move' : 'copy');
      if (
        drag &&
        (!original ||
          (same &&
            original.anchor.root === range.anchor.root &&
            original.anchor.pos <= range.anchor.pos &&
            range.anchor.pos <= original.focus.pos))
      ) {
        return;
      }
      if (same && move && original) {
        if (!this.#allowed(anchor, 'move')) return;
        v.change((tx) => {
          // Layer 0 moves whole siblings. An inline move must fit both edits in the same transaction.
          if (
            tx.state.doc.resolve(original.anchor).length ||
            original.anchor.root !== range.anchor.root
          ) {
            const content = fresh(sliceRange(tx.state, original));
            v.put(tx, DEL, original);
            const destination = single(tx.state.doc.locate(anchor));
            if (!destination) tx.refuse('drop-target');
            v.put(tx, { kind: 'paste', slice: content }, destination);
            return;
          }
          tx.step({ kind: 'move', range: original, to: range.anchor });
          const pos =
            range.anchor.pos +
            (range.anchor.pos < original.anchor.pos
              ? original.focus.pos - original.anchor.pos
              : 0);
          select(tx, span({ ...range.anchor, pos }));
        });
        v.focus();
        return;
      }
      const committed = v.change((tx) =>
        v.put(tx, { kind: 'paste', slice: fresh(slice) }, target && range)
      );
      if (op === 'drop') v.focus();
      if (committed && move && source && drag && !same) {
        const remove = source.#allowed(drag.anchor, 'move');
        if (remove) {
          source.#view.change((tx) => source.#view.put(tx, DEL, remove));
        }
      }
    };
    const mime = new Map<string, string>();
    let result: ReturnType<typeof transfer.decode>;
    try {
      for (const type of data.types) {
        if (type !== 'Files' && !mime.has(type)) {
          mime.set(type, data.getData(type));
        }
      }
      result = transfer.decode(mime, [...(data.files ?? [])], anchor);
    } catch {
      claim(e);
      return;
    }
    if (result === null) return;
    claim(e);
    if ('then' in result) void result.then(complete, () => {});
    else complete(result);
  }
}
