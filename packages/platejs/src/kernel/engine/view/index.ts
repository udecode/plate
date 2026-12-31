import type {
  DocumentSession,
  EditorState,
  NodeKey,
  Point,
  Receipt,
  Span,
  Transaction,
} from '../../model';
import type {
  ContentSlice,
  Coverage,
  Decoration,
  InputIntent,
  Mount,
  MountedView,
  MountOptions,
  ViewHooks,
} from '../../view/types';
import { apply, ordered, point, primary, required, select, span } from './edit';
import {
  active,
  focused,
  hit,
  Paint,
  selection,
  sideOf,
  writeSelection,
} from './geometry';
import { Input } from './input';
import { Renderer } from './render';
import { type Row, blockAt } from './rows';
import { Transfers } from './transfer';
import { ancestors, parent, Viewport } from './viewport';

const mounted = new WeakMap<EventTarget, View>();
const claimed = new WeakMap<Event, HTMLElement>();
const selections = new WeakMap<Document, Set<View>>();
function trackSelection(view: View) {
  const { doc } = view;
  let views = selections.get(doc);
  if (!views) {
    views = new Set();
    selections.set(doc, views);
    doc.addEventListener('selectionchange', flushSelection);
    doc.addEventListener('keydown', selectionKey);
  }
  views.add(view);
  view.signal.addEventListener(
    'abort',
    () => {
      views.delete(view);
      if (!views.size) {
        doc.removeEventListener('selectionchange', flushSelection);
        doc.removeEventListener('keydown', selectionKey);
        selections.delete(doc);
      }
    },
    { once: true }
  );
}
function selectionKey(event: KeyboardEvent) {
  const doc = event.currentTarget as Document;
  if (
    event.defaultPrevented ||
    (event.target !== doc && event.target !== doc.body)
  ) {
    return;
  }
  const anchor = doc.getSelection?.()?.anchorNode;
  if (!anchor) {
    const readers = Array.from(selections.get(doc) ?? []).filter(
      (view) => view.readOnly && view.range && view.host.isConnected
    );
    if (readers.length === 1) readers[0]?.input.key(event, true);
    return;
  }
  for (const view of selections.get(doc) ?? []) {
    if (view.readOnly && view.host.contains(anchor) && !view.foreign(anchor)) {
      view.input.key(event, true);
      return;
    }
  }
}
function flushSelection(event: Event) {
  const doc = event.currentTarget as Document;
  const host = doc.activeElement;
  const view = host && mounted.get(host);
  if (view) {
    view.flush();
    return;
  }
  const anchor = doc.getSelection?.()?.anchorNode;
  const views = selections.get(doc) ?? new Set();
  for (const nested of views) {
    const { range } = nested;
    if (
      nested.readOnly &&
      !anchor &&
      views.size === 1 &&
      range &&
      range.anchor.pos !== range.focus.pos
    ) {
      // A click inside the range removes it, and a read-only view keeps no caret.
      nested.session.update(
        (tx) => tx.step({ kind: 'selection', value: null }),
        { save: false }
      );
      return;
    }
    // A read-only view never holds the focus.
    const read =
      nested.readOnly &&
      !!anchor &&
      nested.host.contains(anchor) &&
      !nested.foreign(anchor);
    if (read || active(nested.host)) nested.flush(true);
  }
}
/** Most rounds of drawing that filling the viewport takes. */
const ROUNDS = 12;
let serial = 0;
export class View implements MountedView {
  readonly id: number;
  readonly doc: Document;
  readonly win: Window & typeof globalThis;
  readonly viewport: Viewport;
  readonly renderer: Renderer;
  readonly paint: Paint;
  readonly input: Input;
  readonly transfers: Transfers;
  readonly signal: AbortSignal;
  readonly #controller: AbortController;
  readonly #unsubscribe: () => void;
  readonly #resize: ResizeObserver;
  readonly #listeners = new Set<() => void>();
  #parked: Span | null = null;
  #parkedReview = false;
  #intended: Span | null = null;
  #drawing = false;
  #pending = false;
  #writing = false;
  /** The host may draw every block another way. */
  #isStale = true;
  #decorations: readonly Decoration[] = [];
  /** Takes what an input method writes while nodes or cells are selected. */
  #ime: HTMLElement | undefined;
  touchReleased = false;
  touching = false;
  /** Where the drag in progress started. Null until the browser says. */
  pressed?: Point | null;
  #held = false;
  #blurred = false;
  #frame = 0;
  #revealed: readonly Point[] = [];
  readonly #wasEditable: string | null;
  readonly #whitespace: string;
  state: EditorState;
  range: Span | null = null;
  readonly session: DocumentSession;
  readonly host: HTMLElement;
  readonly hooks: ViewHooks;
  readonly root: string | undefined;
  readonly isSet: boolean;
  constructor(
    session: DocumentSession,
    host: HTMLElement,
    hooks: ViewHooks,
    { root, rootKind }: MountOptions = {}
  ) {
    serial += 1;
    this.id = serial;
    this.session = session;
    this.host = host;
    this.hooks = hooks;
    this.root = root;
    this.isSet = rootKind === 'set';
    this.doc = host.ownerDocument;
    this.win = required(this.doc.defaultView);
    this.#controller = new this.win.AbortController();
    this.signal = this.#controller.signal;
    this.state = session.state;
    this.viewport = new Viewport(host, hooks.viewport, root);
    this.renderer = new Renderer(host, hooks, this.viewport, session.state.doc);
    this.paint = new Paint(this.renderer);
    this.#wasEditable = host.getAttribute('contenteditable');
    this.#whitespace = host.style.whiteSpace;
    if (!host.hasAttribute('style')) host.style.whiteSpace = 'pre-wrap';
    // The view keeps the rows still itself.
    if (hooks.viewport) host.style.overflowAnchor = 'none';
    this.input = new Input(this);
    this.transfers = new Transfers(this);
    mounted.set(host, this);
    this.#unsubscribe = session.subscribe((r) => this.#receive(r));
    const { signal } = this;
    host.addEventListener(
      'focus',
      () => {
        this.#blurred = false;
        // A long press selects a word before the page gets the focus.
        if (
          this.touchReleased ||
          (this.touching && !selection(host)?.isCollapsed)
        ) {
          this.touchReleased = false;
          this.flush(true);
        }
        // A press places its caret after the focus, and writing the old range first would keep that.
        this.#held = this.pressed !== undefined && !this.touching;
        this.#redraw();
        this.#held = false;
      },
      { signal }
    );
    host.addEventListener(
      'blur',
      () => {
        this.input.finish();
        this.#blurred = true;
        this.paint.clear();
      },
      { signal }
    );
    trackSelection(this);
    const now = () => {
      // A resize frame can run between pointer movement and selectionchange.
      this.flush();
      if (hooks.viewport) this.decorate();
      else if (!this.composing) this.#show();
    };
    const schedule = () => {
      this.#frame ||= this.win.requestAnimationFrame(() => {
        this.#frame = 0;
        now();
      });
    };
    // The browser sends one scroll event a frame, before it paints. Rows drawn now are in that paint.
    for (const target of hooks.viewport
      ? [...ancestors(host), this.win]
      : ancestors(host)) {
      target.addEventListener('scroll', hooks.viewport ? now : schedule, {
        signal,
        passive: true,
      });
    }
    this.#resize = new this.win.ResizeObserver(() => {
      if (!this.#drawing) this.viewport.steady();
      schedule();
    });
    if (hooks.viewport) {
      this.#resize.observe(host);
      this.win.addEventListener(
        'resize',
        () => {
          this.viewport.locate();
          schedule();
        },
        { signal }
      );
    }
    this.win.visualViewport?.addEventListener(
      'resize',
      () => {
        if (active(host) && this.range) this.#scroll(this.range.focus);
        schedule();
      },
      { signal }
    );
    try {
      this.#redraw();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
  get composing() {
    return this.input.composing;
  }
  get live() {
    return (
      !this.signal.aborted &&
      (this.root === undefined ||
        this.session.state.doc.roots().includes(this.root))
    );
  }
  get readOnly() {
    const review = this.hooks.review?.();
    return (
      !this.live ||
      this.hooks.readOnly() ||
      (!!review && review.into === undefined)
    );
  }
  owns(event: Event) {
    // A handled key can unmount its own host before the event reaches the hosts around it.
    const owner = claimed.get(event);
    const mine = owner ? owner === this.host : this.#targets(event);
    if (mine) claimed.set(event, this.host);
    return mine;
  }
  #targets(event: Event) {
    const path = event.composedPath();
    if (
      (event.defaultPrevented && event.type !== 'keydown') ||
      !this.live ||
      this.hooks.foreign.owns(path.slice(0, path.indexOf(this.host) + 1))
    ) {
      return false;
    }
    for (const target of path) {
      if (mounted.has(target)) return target === this.host;
      if (
        target instanceof this.win.HTMLElement &&
        ((target.isContentEditable && target.hasAttribute('contenteditable')) ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return false;
      }
    }
    return false;
  }
  foreign(node: Node) {
    const path: EventTarget[] = [];
    for (
      let el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      el && el !== this.host;
      el = parent(el)
    ) {
      if (mounted.has(el)) return true;
      path.push(el);
    }
    return this.hooks.foreign.owns([...path, this.host]);
  }
  project() {
    const review = this.hooks.review?.();
    return review?.ledger.project(review.lens);
  }
  #receive(r: Receipt) {
    if (this.signal.aborted) return;
    // A view that hides a suggestion still names the block it is in.
    for (const key of r.dirty) this.renderer.again(key, r.after.doc);
    const inReview = !!this.hooks.review?.();
    if (this.#parkedReview && !inReview) {
      this.#parked = null;
      this.#parkedReview = false;
      this.#intended = null;
    }
    if (this.#parked && this.live && !inReview) {
      const map = (at: Point) => {
        try {
          const to = r.map(at).pieces[0]?.anchor;
          // The place of a deleted block can be between two blocks, where no text can go.
          return to && r.after.doc.resolve(to).length ? to : null;
        } catch (error) {
          if ((error as { code?: unknown })?.code !== 'invalid-point') {
            throw error;
          }
          return null;
        }
      };
      const a = map(this.#parked.anchor);
      const b = map(this.#parked.focus);
      this.#parked = a && b ? span(a, b) : null;
      if (!this.#parked) this.#intended = null;
    } else if (
      r.before.selection !== r.after.selection &&
      r.change.steps.every((step) => step.kind === 'selection')
    ) {
      // A caret set through the session replaces the one that a review view kept.
      this.#parked = null;
      this.#parkedReview = false;
      this.#intended = null;
    }
    if (
      !active(this.host) &&
      (r.before.doc !== r.after.doc || r.before.selection !== r.after.selection)
    ) {
      this.#intended = null;
    }
    if (!this.live) {
      this.#parked = null;
      this.#parkedReview = false;
      this.#intended = null;
      this.transfers.destroy();
      this.input.cancel();
    }
    if (this.composing && this.range) {
      const chain = this.state.doc.resolve(this.range.focus);
      const key = chain.at(-1)?.key;
      const next = primary(r.after.selection);
      if (
        next &&
        r.change.steps.some(
          (step) => step.kind === 'split' || step.kind === 'move'
        ) &&
        r.after.doc.resolve(next.focus)[0]?.key !== chain[0]?.key
      ) {
        this.input.relocate();
      } else if (key && !this.session.state.doc.node(key)) {
        const wholeBlock = r.change.steps.some(
          (step) =>
            step.kind === 'replace' &&
            r.before.doc.resolve(step.range.anchor).length === 0
        );
        if (wholeBlock || (!next && chain.length > 1) || !this.input.changed) {
          this.input.cancel();
        }
      }
    }
    if (this.composing) {
      this.paint.clear();
      this.decorate();
      return;
    }
    if (!this.#writing) {
      this.input.drain();
      this.#redraw();
    }
  }
  change(run: (tx: Transaction) => void, group?: string) {
    if (this.readOnly) return false;
    const review = this.hooks.review?.();
    this.#writing = true;
    let next: Span | null = null;
    try {
      const make = (tx: Transaction) => {
        run(tx);
        if (tx.state.selection !== tx.start.selection) {
          next = primary(tx.state.selection) ?? null;
        }
      };
      const result =
        review && review.into !== undefined
          ? review.ledger.propose(review.into, review.lens, make)
          : this.session.update(make, group === undefined ? {} : { group });
      if (result.status === 'committed' && review && next) {
        this.#parked = next;
        this.#parkedReview = true;
      }
      return result.status === 'committed';
    } finally {
      this.#writing = false;
      if (
        !this.composing &&
        (this.session.state.version !== this.state.version || review)
      ) {
        this.#redraw();
      }
    }
  }
  /** Makes an edit the way the host wants it, or else the way the view does. A range is what the edit replaces. */
  put(tx: Transaction, intent: InputIntent, range: Span | null = null) {
    const now = primary(tx.state.selection);
    if (
      range &&
      (now?.anchor.root !== range.anchor.root ||
        now?.anchor.pos !== range.anchor.pos ||
        now.focus.pos !== range.focus.pos)
    ) {
      select(tx, range);
    }
    if (!this.hooks.beforeInput?.(intent, tx)) apply(tx, intent);
  }
  intent(
    event: Parameters<ViewHooks['intent']>[0],
    at: Point | null = this.range?.focus ?? null
  ) {
    let handled = false;
    if (!this.readOnly && !this.composing) {
      this.change((tx) => {
        handled = this.hooks.intent(event, at, tx);
      });
    }
    return handled;
  }
  choose(range: Span) {
    if (!this.live) return;
    if (!this.hooks.review?.()) {
      const { storedMarks } = this.session.state;
      const now = primary(this.session.state.selection);
      const moved =
        now?.anchor.pos !== range.anchor.pos ||
        now.focus.pos !== range.focus.pos;
      const res = this.session.update(
        (tx) => {
          // Marks chosen for the next letter belong to the caret they were chosen at.
          if (moved && Object.keys(storedMarks).length) tx.marks({});
          select(tx, range);
        },
        { save: false }
      );
      if (res.status !== 'refused') {
        this.#parked = range;
        this.#parkedReview = false;
        this.range = range;
      }
    } else {
      this.#parked = range;
      this.#parkedReview = true;
      this.range = range;
      this.#redraw();
    }
  }
  #redraw() {
    if (this.signal.aborted || this.composing) return;
    if (this.#drawing) {
      this.#pending = true;
      return;
    }
    this.#drawing = true;
    try {
      this.input.silent(() => {
        const projection = this.project();
        if (this.#parkedReview && !projection) {
          this.#parked = null;
          this.#parkedReview = false;
          this.#intended = null;
        }
        const { state } = this.session;
        const doc = projection?.doc ?? state.doc;
        const selected = primary(state.selection);
        const here =
          selected?.anchor.root === this.root &&
          selected?.focus.root === this.root
            ? selected
            : null;
        const projected =
          projection && doc !== state.doc && here
            ? projection.fromBase(here).pieces[0]
            : null;
        let range =
          projection && doc !== state.doc
            ? (this.#parked ?? projected ?? here)
            : (here ?? this.#parked);
        if (
          !this.live ||
          (range &&
            Math.max(range.anchor.pos, range.focus.pos) > doc.size(this.root))
        ) {
          range = null;
        }
        this.range = range ?? null;
        if (here && !projection) {
          this.#parked = here;
          this.#parkedReview = false;
        }
        if (state.schema !== this.state.schema) this.#isStale = true;
        this.state = projection
          ? { ...state, doc, selection: range ? { kind: 'text', range } : null }
          : state;
        const editable = String(!this.readOnly);
        if (this.host.contentEditable !== editable) {
          this.host.contentEditable = editable;
        }
        const keys: NodeKey[] = [];
        const pins = range ? [range.anchor, range.focus] : [];
        pins.push(...this.#revealed);
        const drag = this.transfers.pin();
        if (drag) pins.push(drag);
        if (this.hooks.viewport) {
          // The row around whatever has focus stays. `held` names rows whose surfaces have it somewhere else.
          const el = focused(this.host);
          const row = el && this.renderer.rowNear(el);
          if (row) keys.push(row.key);
          if (state.selection?.kind === 'node') {
            keys.push(...state.selection.keys);
          }
          if (state.selection?.kind === 'grid') {
            keys.push(state.selection.anchor, state.selection.focus);
          }
        }
        this.viewport.steady();
        this.#ime?.remove();
        this.#ime = undefined;
        const { folds } = this.renderer;
        this.#fill(this.state, pins, keys);
        this.#repairPaint(folds);
        if (!this.range && active(this.host) && !this.#intended) {
          const native = selection(this.host);
          if (
            native?.anchorNode &&
            native.focusNode &&
            this.host.contains(native.anchorNode) &&
            this.host.contains(native.focusNode)
          ) {
            const a = this.at(native.anchorNode, native.anchorOffset);
            const b = this.at(native.focusNode, native.focusOffset);
            if (a && b) {
              this.range = span(a, b);
              this.#parked = this.range;
              this.#parkedReview = !!projection;
            }
          }
        }
        if (!this.range && active(this.host)) {
          const [first] = this.renderer.lines();
          if (first) {
            this.range = span(point((first.parent ?? first).start, this.root));
          }
        }
        if (
          active(this.host) &&
          this.isWhole &&
          !this.isSet &&
          !this.readOnly
        ) {
          this.#catchText();
        } else this.write();
        this.#show();
      });
    } finally {
      this.#drawing = false;
    }
    this.notify();
    if (this.#pending) {
      this.#pending = false;
      this.#redraw();
    }
  }
  /** Draws until rows cover the viewport. Heights are known once rows are drawn, so short ones take another round. */
  #fill(
    state: EditorState,
    pins: readonly Point[],
    keys: readonly NodeKey[],
    island?: Row
  ) {
    const { viewport } = this;
    for (let round = 0; round < ROUNDS; round += 1) {
      const restore = viewport.anchor();
      const spans = this.live
        ? viewport.visible(state.doc, pins, keys, round > 0)
        : [];
      this.#render(state, spans, island);
      viewport.measure();
      restore?.();
      if (viewport.filled()) break;
    }
    viewport.settle();
    viewport.watch(this.#resize);
  }
  /** Draws the rows in some ranges, and leaves those alone that nothing changed. */
  #render(state: EditorState, spans: Span[], island?: Row) {
    const projection = this.project();
    const decorations = this.live
      ? [...this.hooks.decorations(state, spans)]
      : [];
    if (projection && this.hooks.review?.().lens.kind === 'review') {
      for (const [key, mapping] of projection.ranges) {
        for (const range of mapping.pieces) {
          decorations.push({ kind: 'review', key, range });
        }
      }
    }
    this.#decorations = decorations;
    this.viewport.spans = spans;
    this.renderer.draw(state, spans, decorations, this.#isStale, island);
    this.#isStale = false;
  }
  /** Paints highlights over the rows, and tells those who place something next to them. */
  #show() {
    if (!this.#blurred) {
      this.paint.paint(
        this.#decorations,
        active(this.host) ? this.range : null
      );
    }
    if (!this.#drawing) this.notify();
  }
  /** WebKit retains stale selection paint when folds inside the range open during a drag. */
  #repairPaint(before: Renderer['folds']) {
    const { range } = this;
    if (!before.length || !range || !active(this.host)) return;
    const { anchor, focus } = ordered(range);
    const hasOpened = before.some(
      (d) =>
        !d.atomic &&
        anchor.pos < d.range.anchor.pos &&
        d.range.focus.pos < focus.pos &&
        !this.renderer.folds.some((f) => f.key === d.key)
    );
    const end = hasOpened && this.renderer.toDOM(focus)?.[0];
    const container = end && end.parentNode;
    if (!container || end.nodeType !== 3) return;
    writeSelection(this.host, null);
    const next = end.nextSibling;
    (end as Text).remove();
    if (next) next.before(end);
    else container.append(end);
  }
  /** The document changed while the page waited for an input method. */
  get isBehind() {
    return this.state.version !== this.session.state.version;
  }
  /** Nodes or cells are selected, so the browser has no text to edit. */
  get isWhole() {
    const { kind } = this.state.selection ?? {};
    return kind === 'node' || kind === 'grid';
  }
  #catchText() {
    const native = selection(this.host);
    this.#ime = this.doc.createElement('span');
    this.#ime.style.cssText =
      'position:absolute;width:0;height:0;overflow:hidden';
    this.host.append(this.#ime);
    if (
      native &&
      (!native.anchorNode ||
        native.isCollapsed ||
        this.host.contains(native.anchorNode))
    ) {
      writeSelection(this.host, [this.#ime, 0]);
    }
  }
  get rows() {
    return this.viewport.counts;
  }
  adopt(into: HTMLElement, content: HTMLElement) {
    if (content.parentNode === into) return;
    const native = selection(this.host);
    const { anchorNode, anchorOffset, focusNode, focusOffset } = native ?? {};
    // A caret written into a page that has the focus elsewhere would take it from there.
    const holds =
      (active(this.host) || this.readOnly) &&
      anchorNode &&
      focusNode &&
      content.contains(anchorNode) &&
      content.contains(focusNode);
    into.append(content);
    // Moving a node drops the caret it holds.
    if (holds) {
      writeSelection(
        this.host,
        [anchorNode, required(anchorOffset)],
        [focusNode, required(focusOffset)]
      );
    } else this.write();
  }
  slice(content: HTMLElement, slices: readonly ContentSlice[]) {
    this.renderer.slices.set(content, slices);
    this.renderer.changed(content);
    this.#redraw();
  }
  /** A range can end inside a surface that draws its own text. The caret then stands at its other end. */
  #shown(range: Span) {
    const a = this.toDOM(range.anchor);
    const b = this.toDOM(range.focus);
    const [anchor, focus] = [a ?? b, b ?? a];
    return anchor && focus && ([anchor, focus] as const);
  }
  write() {
    const { range } = this;
    const sel = selection(this.host);
    if (
      !range ||
      this.#held ||
      this.composing ||
      this.isWhole ||
      !(
        active(this.host) ||
        (this.readOnly &&
          !!sel?.anchorNode &&
          this.host.contains(sel.anchorNode))
      )
    ) {
      return;
    }
    const shown = this.#shown(range);
    if (!sel || !shown) return;
    const [a, b] = shown;
    if (
      sel.anchorNode &&
      sel.anchorNode !== this.host &&
      !this.host.contains(sel.anchorNode) &&
      sel.anchorNode === Reflect.get(this.host.getRootNode(), 'host')
    ) {
      return;
    }
    if (
      sel.anchorNode !== a[0] ||
      sel.anchorOffset !== a[1] ||
      sel.focusNode !== b[0] ||
      sel.focusOffset !== b[1]
    ) {
      const { anchor, focus } = range;
      const isBefore = focus.assoc < 0 && anchor.pos === focus.pos;
      writeSelection(this.host, a, b, isBefore);
    }
    this.#intended = range;
  }
  flush(targeted = false) {
    if (this.signal.aborted || this.#drawing || this.#writing) return;
    this.input.settle();
    if (this.composing) {
      return;
    }
    this.input.drain();
    if (!targeted && !active(this.host)) return;
    const { doc, selection: held } = this.state;
    if (
      held?.kind === 'grid' ||
      // A deleted block leaves nothing selected, so the next caret counts.
      (held?.kind === 'node' && held.keys.some((key) => doc.node(key)))
    ) {
      return;
    }
    const sel = selection(this.host);
    if (
      !sel?.anchorNode ||
      !sel.focusNode ||
      !this.host.contains(sel.anchorNode) ||
      !this.host.contains(sel.focusNode)
    ) {
      return;
    }
    let hidden: Point | null = null;
    const intended = this.#intended;
    const [start, end] = (intended && this.#shown(intended)) ?? [];
    if (
      start &&
      end &&
      sel.anchorNode === start[0] &&
      sel.anchorOffset === start[1]
    ) {
      if (
        this.state.selection &&
        sel.focusNode === end[0] &&
        sel.focusOffset === end[1]
      ) {
        return;
      }
      const own = intended && this.toDOM(intended.anchor);
      if (intended && (own?.[0] !== start[0] || own[1] !== start[1])) {
        hidden = intended.anchor;
      }
    }
    /** A range over the whole host can end at a row without text. */
    const place = (node: Node, offset: number) =>
      this.at(node, offset) ??
      (sel.isCollapsed ||
      node !== this.host ||
      (offset && node.childNodes[offset])
        ? null
        : point(offset && doc.size(this.root), this.root));
    const a = hidden ?? place(sel.anchorNode, sel.anchorOffset);
    const b = place(sel.focusNode, sel.focusOffset);
    if (!a || !b) return;
    const current = this.state.selection && this.#intended;
    const same = (p: Point, q: Point) =>
      p.pos === q.pos && this.toDOM(p)?.[0] === this.toDOM(q)?.[0];
    if (current && same(current.anchor, a) && same(current.focus, b)) return;
    this.input.boundary();
    if (this.pressed === null) this.pressed = a;
    // A drag covers the place it started at. Across table cells Firefox forgets that place and reports the last cell
    // only.
    const from = this.pressed;
    const isLost =
      from &&
      (from.pos < Math.min(a.pos, b.pos) || from.pos > Math.max(a.pos, b.pos));
    this.choose(span(isLost ? from : a, b));
    if (
      targeted &&
      !active(this.host) &&
      this.doc.activeElement === this.doc.body
    ) {
      this.focus();
    }
  }
  coverage(range: Span): readonly Coverage[] {
    const { anchor, focus } = ordered(range);
    if (!this.live || anchor.root !== this.root || focus.root !== this.root) {
      return [];
    }
    const result: Coverage[] = [];
    const cuts = new Set([anchor.pos, focus.pos]);
    const { folds } = this.renderer;
    const intervals = [
      ...this.viewport.collapsed.map((c) => ordered(c.range)),
      ...folds.map((f) => f.range),
      ...this.viewport.spans,
    ];
    for (const item of intervals) {
      for (const p of [item.anchor, item.focus]) {
        if (p.pos > anchor.pos && p.pos < focus.pos) cuts.add(p.pos);
      }
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < Math.max(1, sorted.length - 1); i++) {
      const lo = required(sorted[i]);
      const hi = sorted[i + 1] ?? lo;
      const contains = (s: Span) => s.anchor.pos <= lo && s.focus.pos >= hi;
      const fold = folds.find((f) => contains(f.range));
      const rule = this.viewport.collapsed.find((c) =>
        contains(ordered(c.range))
      );
      const onPage = this.viewport.spans.some(contains);
      const reason =
        fold || rule ? 'app-collapse' : onPage ? 'mounted' : 'virtualized';
      const selectionPolicy =
        rule?.selectionPolicy ??
        (reason === 'mounted'
          ? 'native'
          : reason === 'virtualized'
            ? 'reveal'
            : 'skip');
      const copyPolicy = fold
        ? fold.atomic
          ? 'model'
          : 'exclude'
        : (rule?.copyPolicy ?? 'model');
      const prev = result.at(-1);
      const start =
        prev?.reason === reason &&
        prev.copyPolicy === copyPolicy &&
        prev.selectionPolicy === selectionPolicy
          ? required(result.pop()).range.anchor
          : point(lo, this.root);
      result.push({
        reason,
        selectionPolicy,
        copyPolicy,
        range: span(start, point(hi, this.root, -1)),
      });
    }
    return result;
  }
  toDOM(at: Point) {
    const shown = this.live ? this.renderer.toDOM(at) : null;
    // A component can take its text off the page and draw it another way.
    return shown && this.host.contains(shown[0]) ? shown : null;
  }
  at(node: Node, offset: number) {
    return this.fromDOM(node, offset, sideOf(node, offset));
  }
  fromDOM(node: Node, offset: number, assoc: -1 | 1) {
    if (
      !this.live ||
      this.foreign(node) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >
        (node.nodeType === 3
          ? (node.nodeValue?.length ?? 0)
          : node.childNodes.length)
    ) {
      return null;
    }
    return this.renderer.fromDOM(node, offset, assoc);
  }
  hit(x: number, y: number) {
    return this.live ? hit(this.renderer, x, y) : null;
  }
  rects(range: Span) {
    return this.live ? this.paint.rects(range) : [];
  }
  #scroll(at: Point) {
    const node = this.toDOM(at)?.[0];
    const el = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
    if (!el) return false;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const viewport = this.win.visualViewport;
    if (viewport && viewport.height < this.win.innerHeight) {
      const bottom = this.paint
        .ranges(span(at))[0]
        ?.getBoundingClientRect().bottom;
      if (bottom && bottom > viewport.height + viewport.offsetTop) {
        this.viewport.scroller.scrollTop +=
          bottom - viewport.height - viewport.offsetTop;
      }
    }
    return true;
  }
  reveal(at: Point) {
    if (
      !this.live ||
      at.root !== this.root ||
      at.pos < 0 ||
      at.pos > this.state.doc.size(this.root)
    ) {
      return Promise.resolve(false);
    }
    this.flush();
    this.hooks.viewport?.reveal?.(at);
    this.#mountAt([at]);
    return Promise.resolve(this.#scroll(at));
  }
  #mountAt(points: readonly Point[]) {
    this.#revealed = points;
    this.#redraw();
    this.#revealed = [];
  }
  /** Puts the rows around the caret on the page, so that the browser can move into them. */
  surround(at: Point) {
    const { doc } = this.state;
    const index = blockAt(doc, at);
    if (index === undefined) return;
    this.#mountAt(
      [index - 1, index, index + 1].flatMap(
        (i) => (i >= 0 && doc.point([i], 0, this.root)) || []
      )
    );
  }
  focus() {
    if (!this.live) return;
    this.host.focus({ preventScroll: true });
    if (this.range) this.write();
  }
  invalidate() {
    this.#isStale = true;
    this.decorate();
  }
  decorate() {
    if (this.signal.aborted) return;
    this.input.drain();
    if (!this.composing || !this.range) {
      this.#redraw();
      return;
    }
    const pinned = this.state.doc.resolve(this.range.focus)[0]?.key;
    const island = this.viewport.rows.find((r) => r.key === pinned);
    const { state } = this.session;
    const at = island && state.doc.node(island.key)?.at;
    // Someone else moved the row into another block, so the page waits for the input method to end.
    if (!at || state.doc.resolve(at).length) return;
    this.input.silent(() => {
      this.#fill(state, [at], [island.key], island);
    });
  }
  notify() {
    for (const fn of this.#listeners) fn();
  }
  subscribe(fn: () => void) {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }
  destroy() {
    if (this.signal.aborted) return;
    this.#unsubscribe();
    this.#controller.abort();
    if (this.#frame) this.win.cancelAnimationFrame(this.#frame);
    this.#resize.disconnect();
    this.#listeners.clear();
    this.input.destroy();
    this.transfers.destroy();
    this.paint.clear();
    this.renderer.destroy();
    mounted.delete(this.host);
    this.host.style.whiteSpace = this.#whitespace;
    this.host.style.overflowAnchor = '';
    if (this.#wasEditable === null) {
      this.host.removeAttribute('contenteditable');
    } else this.host.setAttribute('contenteditable', this.#wasEditable);
  }
}

export const mount: Mount = (session, host, hooks, options) => {
  mounted.get(host)?.destroy();
  return new View(session, host, hooks, options);
};
