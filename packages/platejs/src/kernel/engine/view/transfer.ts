import type { Anchor, Mapping, Point, Slice, Span } from '../../model';
import { elementAt, sliceRange } from '../../model/slice';
import { fresh, point, required, select, span } from './edit';
import type { View } from './index';

function claim(event: Event) {
  // native-override: Prevent duplicate browser insertion or removal during an owned transfer.
  event.preventDefault();
}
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
  private readonly pending = new Set<(success: boolean) => void>();
  private pendingDrag: ((success: boolean) => void) | undefined;
  private generation = 0;
  private lifetime = 0;
  private readonly view: View;
  constructor(view: View) {
    this.view = view;
    const { host, signal } = view;
    for (const name of ['copy', 'cut', 'paste'] as const) {
      host.addEventListener(
        name,
        (e) => {
          if (!view.owns(e)) return;
          view.flush();
          if (!view.hooks.transfer) {
            if (name !== 'copy') claim(e);
            return;
          }
          // Selected nodes and cells have no text range. What is pasted takes their place.
          const target = view.isWhole ? null : view.range;
          if (name === 'paste') {
            if (
              (!target && !view.isWhole) ||
              !e.clipboardData ||
              view.readOnly
            ) {
              claim(e);
              return;
            }
            if (target && !view.state.selection) view.choose(target);
            this.read(e, e.clipboardData, target);
          } else this.write(e, e.clipboardData, name);
        },
        { signal }
      );
    }
    for (const name of [
      'dragstart',
      'dragenter',
      'dragover',
      'dragleave',
      'drop',
      'dragend',
    ] as const) {
      host.addEventListener(
        name,
        (e) => {
          if (!view.owns(e)) return;
          view.flush();
          const at = view.hit(e.clientX, e.clientY);
          if (view.intent(e, at)) {
            if (name === 'dragend' || name === 'drop') this.release();
            claim(e);
            return;
          }
          if (name === 'dragstart') {
            this.release();
            this.write(e, e.dataTransfer, 'drag');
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
              this.read(e, e.dataTransfer, span(at), drags.get(view.doc));
            }
            drags.delete(view.doc);
          }
          if (name === 'dragend') this.release();
        },
        { signal }
      );
    }
    // Native dragstart cancels the pointer stream before the browser delivers drop.
    host.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !view.foreign(e.target as Node)) {
          this.release();
        }
      },
      { signal }
    );
  }
  pin() {
    const drag = drags.get(this.view.doc);
    return drag?.source === this
      ? single(this.view.state.doc.locate(drag.anchor))?.anchor
      : null;
  }
  private release() {
    this.pendingDrag?.(false);
    if (drags.get(this.view.doc)?.source === this) drags.delete(this.view.doc);
  }
  destroy() {
    this.release();
    this.lifetime += 1;
    for (const end of this.pending) end(false);
  }
  private allowed(
    anchor: Anchor,
    op: 'move' | 'paste' | 'drop' | 'copy' | 'cut'
  ) {
    const v = this.view;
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
  private spots(): Anchor[] {
    const { state } = this.view;
    const { selection } = state;
    const keys =
      selection?.kind === 'node'
        ? selection.keys
        : selection?.kind === 'grid'
          ? [selection.table]
          : [];
    return keys.flatMap((key) => {
      const { at, end, root } = elementAt(state, key) ?? {};
      return at === undefined || end === undefined
        ? []
        : state.doc.anchor(span(point(at, root), point(end + 1, root)));
    });
  }
  private allowsAll(
    spots: readonly Anchor[],
    op: 'paste' | 'drop' | 'copy' | 'cut'
  ) {
    return spots.length > 0 && spots.every((spot) => this.allowed(spot, op));
  }
  /** What selected nodes or cells copy. */
  private whole(): Slice | null {
    const { hooks, state } = this.view;
    if (state.selection?.kind !== 'node') {
      return hooks.transfer?.cells?.(state) ?? null;
    }
    const children = state.selection.keys.flatMap(
      (key) => state.doc.node(key)?.value ?? []
    );
    return children.length
      ? { value: { children }, openStart: 0, openEnd: 0 }
      : null;
  }
  private write(
    e: ClipboardEvent | DragEvent,
    data: DataTransfer | null,
    op: 'copy' | 'cut' | 'drag'
  ) {
    const v = this.view;
    const { transfer } = v.hooks;
    if (transfer && v.isWhole) {
      const spots = this.spots();
      const isAllowed = this.allowsAll(spots, op === 'drag' ? 'copy' : op);
      if (op !== 'drag' || !isAllowed) claim(e);
      if (op === 'drag') return;
      const nodes = isAllowed ? this.whole() : null;
      if (!nodes) return;
      this.publish(e, data, op, transfer.encode(nodes, op), () => {
        if (op !== 'cut' || !this.allowsAll(spots, op)) return;
        v.change((tx) => v.put(tx, { kind: 'delete', backward: false }));
      });
      return;
    }
    if (!transfer || !v.range || v.range.anchor.pos === v.range.focus.pos) {
      return;
    }
    if (op !== 'drag') claim(e);
    const range = v.renderer.expandAtomic(v.range);
    const anchor = v.state.doc.anchor(range);
    if (!this.allowed(anchor, op === 'drag' ? 'copy' : op)) {
      if (op === 'drag') claim(e);
      return;
    }
    const coverage = v.coverage(range);
    const parts = coverage.filter((c) => c.copyPolicy === 'model');
    if (!parts.length) {
      if (op === 'drag') claim(e);
      return;
    }
    // Rows that are not drawn split the range, but only an excluded part leaves a gap in it.
    const whole = parts.length === coverage.length;
    const slice =
      whole || parts.length === 1
        ? sliceRange(v.state, whole ? range : required(parts[0]).range)
        : {
            openStart: 0,
            openEnd: 0,
            value: {
              children: parts.flatMap(
                (c) => sliceRange(v.state, c.range).value.children
              ),
            },
          };
    const encoded = transfer.encode(slice, op);
    this.publish(e, data, op, encoded, () => {
      if (op === 'cut' && this.allowed(anchor, 'cut')) {
        v.change((tx) => {
          for (const part of [...parts].reverse()) {
            const { anchor: from, focus: to } = part.range;
            const left = v.renderer.folds.some(
              (c) => c.block && c.range.focus.pos === from.pos
            );
            const right = v.renderer.folds.some(
              (c) => c.block && c.range.anchor.pos === to.pos
            );
            // Keep the surrounding blocks when the cut stops at a hidden block.
            const a = left ? { ...from, pos: from.pos + 1 } : from;
            const b = right ? { ...to, pos: to.pos - 1 } : to;
            if (a.pos < b.pos) {
              v.put(tx, { kind: 'delete', backward: false }, span(a, b));
            }
          }
        });
      }
      if (op === 'drag') {
        drags.set(v.doc, {
          source: this,
          anchor,
          move: whole && !!this.allowed(anchor, 'move'),
        });
      }
    });
  }
  private publish(
    e: ClipboardEvent | DragEvent,
    data: DataTransfer | null,
    op: 'copy' | 'cut' | 'drag',
    encoded: {
      data: ReadonlyMap<string, string>;
      finish(written: boolean): void;
    },
    complete: () => void
  ) {
    const v = this.view;
    const { epoch } = v.session;
    this.generation += 1;
    const { generation } = this;
    const revision = v.state.version;
    const end = (written: boolean) => {
      if (!this.pending.delete(end)) return;
      if (op === 'drag') this.pendingDrag = undefined;
      const success =
        written &&
        generation === this.generation &&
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
    this.pending.add(end);
    if (op === 'drag') this.pendingDrag = end;
    if (!data || !encoded.data.size) {
      end(false);
      return;
    }
    const writes: Array<Promise<unknown>> = [];
    try {
      for (const [type, value] of encoded.data) {
        const writer: { setData(mime: string, content: string): unknown } =
          data;
        const result = writer.setData(type, value);
        if (result && typeof result === 'object' && 'then' in result) {
          writes.push(Promise.resolve(result).catch(() => false));
        } else if (
          result === false ||
          (data.types
            ? !Array.from(data.types).includes(type.toLowerCase())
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
  private read(
    e: ClipboardEvent | DragEvent,
    data: DataTransfer,
    target: Span | null,
    drag?: Drag
  ) {
    const v = this.view;
    const { transfer } = v.hooks;
    const op = e.type === 'drop' ? 'drop' : 'paste';
    const spots = target
      ? [v.state.doc.anchor(v.renderer.expandAtomic(target))]
      : this.spots();
    const [anchor] = spots;
    const { lifetime } = this;
    const review = v.hooks.review?.();
    if (!transfer || !anchor || !this.allowsAll(spots, op)) {
      claim(e);
      return;
    }
    const move = drag?.move && 'altKey' in e && !e.altKey && !e.ctrlKey;
    const source = drag?.source;
    const same = source?.view.session === v.session;
    const inside = (range: Span, at: Point) =>
      range.anchor.root === at.root &&
      range.anchor.pos <= at.pos &&
      at.pos <= range.focus.pos;
    const complete = (slice: Slice | null) => {
      if (
        !slice?.value.children.length ||
        this.lifetime !== lifetime ||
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
      const range = this.allowed(anchor, op);
      if (!range || !this.allowsAll(spots, op)) return;
      const original =
        drag && source?.allowed(drag.anchor, move ? 'move' : 'copy');
      if (drag && (!original || (same && inside(original, range.anchor)))) {
        return;
      }
      if (same && move && original) {
        if (!this.allowed(anchor, 'move')) return;
        v.change((tx) => {
          // Layer 0 moves whole siblings. An inline move must fit both edits in the same transaction.
          if (
            tx.state.doc.resolve(original.anchor).length ||
            original.anchor.root !== range.anchor.root
          ) {
            const content = fresh(sliceRange(tx.state, original));
            v.put(tx, { kind: 'delete', backward: false }, original);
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
        const remove = source.allowed(drag.anchor, 'move');
        if (remove) {
          source.view.change((tx) =>
            source.view.put(tx, { kind: 'delete', backward: false }, remove)
          );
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
      result = transfer.decode(mime, Array.from(data.files ?? []), anchor);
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
