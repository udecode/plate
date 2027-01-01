import type {
  DocumentSession,
  EditorState,
  NodeKey,
  Point,
  Receipt,
  Span,
  Transaction,
} from '../../model';
import { rangeOf } from '../../model/slice';
import type {
  ContentSlice,
  Coverage,
  InputIntent,
  MountedView,
  MountOptions,
  ViewHooks,
} from '../../view/types';
import { apply, isSame, ordered, point, select, span } from './edit';
import {
  active,
  ends,
  focused,
  isAt,
  placeAt,
  rangesOf,
  rectsOf,
  selection,
  sideOf,
  writeSelection,
} from './geometry';
import { Input } from './input';
import { Renderer } from './render';
import { type Row, blockAt } from './rows';
import { Transfers } from './transfer';
import {
  listen,
  type Listening,
  stopAll,
  trail,
  Viewport,
  type ViewWindow,
} from './viewport';

const mounted = new WeakMap<EventTarget, View>();
const claimed = new WeakMap<Event, HTMLElement>();
/** The views on each page. */
const pages = new WeakMap<Document, Set<View>>();
/** Most rounds of drawing that filling the viewport takes. */
const ROUNDS = 12;
export class View implements MountedView {
  readonly doc: Document;
  readonly win: ViewWindow;
  readonly viewport: Viewport;
  readonly renderer: Renderer;
  readonly input: Input;
  readonly transfers: Transfers;
  readonly signal: AbortSignal;
  readonly #controller: AbortController;
  readonly #close: () => void;
  readonly #resize: ResizeObserver;
  readonly #listeners = new Set<() => void>();
  #parked: Span | null = null;
  #parkedReview = false;
  #intended: Span | null = null;
  #drawing = false;
  #pending = false;
  readonly #stops: Array<() => void> = [];
  #writing = false;
  /** The host may draw every block another way. */
  #isStale = true;
  /** Takes what an input method writes while nodes or cells are selected. */
  #ime: HTMLElement | undefined;
  touchReleased = false;
  touching = false;
  /** Where the drag in progress started. Null until the browser says. */
  pressed?: Point | null;
  #held = false;
  /** Rows that stay until the view has scrolled to one of them. */
  #around: readonly NodeKey[] = [];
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
    mounted.get(host)?.destroy();
    this.session = session;
    this.host = host;
    this.hooks = hooks;
    this.root = root;
    this.isSet = rootKind === 'set';
    this.doc = host.ownerDocument;
    // It can come from another copy of this code, so its class says nothing.
    this.viewport =
      (hooks.viewport?.(host, root) as Viewport | undefined) ??
      new Viewport(host, root);
    this.win = this.viewport.win;
    this.#controller = new this.win.AbortController();
    this.signal = this.#controller.signal;
    this.state = session.state;
    this.renderer = new Renderer(host, hooks, this.viewport, session.state.doc);
    const wasEditable = host.getAttribute('contenteditable');
    const whitespace = host.style.whiteSpace;
    if (host.getAttribute('style') === null) host.style.whiteSpace = 'pre-wrap';
    this.input = new Input(this);
    this.transfers = new Transfers(this);
    mounted.set(host, this);
    const unsubscribe = session.subscribe((r) => this.#receive(r));
    this.on('focus', () => {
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
    });
    this.on('blur', () => {
      this.input.finish();
      this.#show();
    });
    const views = pages.get(this.doc) ?? new Set();
    pages.set(this.doc, views.add(this));
    this.listen(this.doc, 'selectionchange', () => this.#follow(views));
    this.listen(this.doc, 'keydown', (e: KeyboardEvent) =>
      this.#hear(e, views)
    );
    const now = () => {
      this.viewport.found = undefined;
      // A resize frame can run between pointer movement and selectionchange.
      this.flush();
      if (hooks.viewport) this.decorate();
      else this.#show(true);
    };
    let frame = 0;
    const schedule = () => {
      frame ||=
        this.win.requestAnimationFrame?.(() => {
          frame = 0;
          if (!this.signal.aborted) now();
        }) ?? 0;
    };
    // The browser sends one scroll event a frame, before it paints. Rows drawn now are in that paint.
    for (const target of [...trail(host), this.win]) {
      this.listen(target, 'scroll', now);
    }
    // What scrolls in the host moves its text only.
    const look = ({ target }: Event) => {
      if (target !== host) this.#show(true);
    };
    this.listen(host, 'scroll', look, true);
    this.#resize = new this.win.ResizeObserver(() => {
      const { viewport } = this;
      viewport.steady();
      // The last draw knows the heights it made itself.
      if (viewport.measure() || !viewport.filled()) schedule();
      else this.#show(true);
    });
    this.viewport.start(this);
    this.listen(this.win.visualViewport, 'resize', () => {
      this.viewport.found = undefined;
      if (active(host) && this.range) this.#scroll(this.range.focus);
      schedule();
    });
    this.#close = () => {
      unsubscribe();
      this.#controller.abort();
      stopAll(this.#stops);
      if (frame) this.win.cancelAnimationFrame?.(frame);
      this.#resize.disconnect();
      this.#listeners.clear();
      this.input.destroy();
      this.transfers.destroy();
      hooks.painter?.clear();
      this.renderer.destroy();
      mounted.delete(host);
      pages.get(this.doc)?.delete(this);
      host.style.whiteSpace = whitespace;
      host.style.overflowAnchor = '';
      if (wasEditable === null) host.removeAttribute('contenteditable');
      else host.setAttribute('contenteditable', wasEditable);
    };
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
  /** Takes over a selection that the browser changed. */
  #follow(views: ReadonlySet<View>) {
    const { doc, host, range } = this;
    const view = doc.activeElement && mounted.get(doc.activeElement);
    if (view) {
      if (view === this) this.flush();
      return;
    }
    const anchor = doc.getSelection?.()?.anchorNode;
    if (
      this.readOnly &&
      !anchor &&
      views.size === 1 &&
      range &&
      range.anchor.pos !== range.focus.pos
    ) {
      // A click inside the range removes it, and a read-only view keeps no caret.
      this.session.update((tx) => tx.step({ kind: 'selection', value: null }), {
        save: false,
      });
    } else if ((anchor && this.readOnly && this.has(anchor)) || active(host)) {
      this.flush(true);
    }
  }
  /** Takes a key that no element has. A view that only reads never has the focus. */
  #hear(event: KeyboardEvent, views: ReadonlySet<View>) {
    const { doc } = this;
    const { target } = event;
    if (event.defaultPrevented || (target !== doc && target !== doc.body)) {
      return;
    }
    const anchor = doc.getSelection?.()?.anchorNode;
    const reads = (view: View) =>
      view.readOnly &&
      (anchor ? view.has(anchor) : view.range && view.host.isConnected);
    // Without a selection on the page, a key is for the only view that has one.
    if (reads(this) && (anchor || [...views].filter(reads).length < 2)) {
      this.input.key(event);
    }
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
  /** Listens to the events of this view, and not to those of another one inside of it, until it is destroyed. */
  on<K extends keyof HTMLElementEventMap>(
    name: K | 'compositioncancel',
    run: (event: HTMLElementEventMap[K]) => void
  ) {
    this.listen(this.host, name, (event: HTMLElementEventMap[K]) => {
      if (this.#owns(event)) run(event);
    });
  }
  /** Listens until the view is destroyed. */
  listen<E extends Event>(...on: Listening<E>) {
    this.#stops.push(listen(...on));
  }
  #owns(event: Event) {
    // A handled key can unmount its own host before the event reaches the hosts around it.
    const owner = claimed.get(event);
    const mine = owner ? owner === this.host : this.#targets(event);
    if (mine) claimed.set(event, this.host);
    return mine;
  }
  #targets(event: Event) {
    const [target] = event.composedPath() as Node[];
    return (
      (!event.defaultPrevented || event.type === 'keydown') &&
      this.live &&
      !!target &&
      !this.foreign(target) &&
      !this.#path(target).some((el) =>
        el.matches(
          'input,textarea,select,[contenteditable]:not([contenteditable=false])'
        )
      )
    );
  }
  has(node: Node) {
    return this.host.contains(node) && !this.foreign(node);
  }
  foreign(node: Node) {
    const path = this.#path(node);
    return (
      path.some((el) => mounted.has(el)) ||
      this.hooks.foreign.owns([...path, this.host])
    );
  }
  /** The elements around a node in the host. */
  #path(node: Node) {
    return trail(
      node.nodeType === 1 ? (node as Element) : node.parentElement,
      this.host
    );
  }
  project() {
    const review = this.hooks.review?.();
    return review?.ledger.project(review.lens);
  }
  #unpark() {
    this.#parked = null;
    this.#parkedReview = false;
    this.#intended = null;
  }
  #park(range: Span, review: boolean) {
    this.#parked = range;
    this.#parkedReview = review;
    this.range = range;
  }
  #receive(r: Receipt) {
    if (this.signal.aborted) return;
    // A view that hides a suggestion still names the block it is in.
    for (const key of r.dirty) this.renderer.again(key, r.after.doc);
    const inReview = !!this.hooks.review?.();
    if (this.#parkedReview && !inReview) this.#unpark();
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
      this.#unpark();
    }
    if (
      !active(this.host) &&
      (r.before.doc !== r.after.doc || r.before.selection !== r.after.selection)
    ) {
      this.#intended = null;
    }
    if (!this.live) {
      this.#unpark();
      this.transfers.destroy();
      this.input.cancel();
    }
    if (this.composing && this.range) {
      const chain = this.state.doc.resolve(this.range.focus);
      const key = chain.at(-1)?.key;
      const next = rangeOf(r.after.selection);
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
          next = rangeOf(tx.state.selection);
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
  put(
    tx: Transaction,
    intent: InputIntent,
    range: Span | null = null,
    isOne = false
  ) {
    const { multi } = this.hooks;
    if (multi && !isOne && tx.state.selection?.kind === 'multi-range') {
      multi.edit(tx, intent, range, (each, at) => this.put(tx, each, at, true));
      return;
    }
    const now = rangeOf(tx.state.selection);
    if (
      range &&
      (now?.anchor.root !== range.anchor.root || !isSame(now, range))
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
    if (this.hooks.review?.()) {
      this.#park(range, true);
      this.#redraw();
      return;
    }
    const { storedMarks } = this.session.state;
    const moved = !isSame(rangeOf(this.session.state.selection), range);
    const res = this.session.update(
      (tx) => {
        // Marks chosen for the next letter belong to the caret they were chosen at.
        if (moved && Object.keys(storedMarks).length) tx.marks({});
        select(tx, range);
      },
      { save: false }
    );
    if (res.status !== 'refused') this.#park(range, false);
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
        if (this.#parkedReview && !projection) this.#unpark();
        const { state } = this.session;
        const doc = projection?.doc ?? state.doc;
        const selected = rangeOf(state.selection);
        const here =
          selected?.anchor.root === this.root &&
          selected?.focus.root === this.root
            ? selected
            : null;
        let range =
          projection && doc !== state.doc
            ? (this.#parked ??
              (here && projection.fromBase(here).pieces[0]) ??
              here)
            : (here ?? this.#parked);
        if (
          !range ||
          !this.live ||
          ordered(range).focus.pos > doc.size(this.root)
        ) {
          range = null;
        }
        this.range = range;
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
        const { hooks } = this;
        const { selection: held } = this.state;
        const keys = [...this.#around];
        const pins = range ? [range.anchor, range.focus] : [];
        for (const at of [this.transfers.pin(), this.pressed]) {
          if (at) pins.push(at);
        }
        if (hooks.viewport) {
          // The row around whatever has focus stays.
          let at: Node | null = focused(this.host);
          while (at && at.parentNode !== this.host) at = at.parentNode;
          while (at && !this.renderer.rows.has(at)) at = at.nextSibling;
          const row = at && this.renderer.rows.get(at);
          if (row) keys.push(row.key);
          keys.push(...(hooks.foreign.active?.() ?? []));
          if (held?.kind === 'node') keys.push(...held.keys);
          if (held?.kind === 'grid') keys.push(held.anchor, held.focus);
          if (held) pins.push(...(hooks.multi?.pins(held) ?? []));
        }
        this.viewport.steady();
        this.#ime?.remove();
        this.#ime = undefined;
        const { folds } = this.renderer;
        this.#fill(this.state, pins, keys);
        this.#repairPaint(folds);
        if (!this.range && active(this.host)) {
          const native = this.#intended ? null : ends(this.host);
          const [a, b] = native?.map((end) => this.at(...end)) ?? [];
          const [first] = this.renderer.lines();
          if (a && b) this.#park(span(a, b), !!projection);
          else if (first) {
            this.range = span(point((first.parent ?? first).start, this.root));
          }
        }
        const end = this.range && this.toDOM(this.range.focus);
        this.renderer.show(end && end[0]);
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
      viewport.look();
      const spans = this.live ? viewport.visible(state.doc, pins, keys) : [];
      this.#render(state, spans, island);
      viewport.measure();
      viewport.keep();
      if (viewport.filled()) break;
    }
    viewport.look();
    viewport.watch(this.#resize);
  }
  /** Draws the rows in some ranges, and leaves those alone that nothing changed. */
  #render(state: EditorState, spans: Span[], island?: Row) {
    this.viewport.spans = spans;
    const { stale } = this.hooks;
    if (stale) this.#reread(stale(state, spans));
    this.renderer.draw(state, spans, this.#isStale, island);
    this.#isStale = false;
  }
  /** Colors the rows, and tells those who place something next to them. Only a scroll and a virtual view know the layout. */
  #show(isLaidOut = !!this.hooks.viewport) {
    this.hooks.painter?.show(this.renderer, {
      isLaidOut,
      composing: this.composing ? this.input.row : undefined,
    });
    if (!this.#drawing) this.notify();
  }
  /** Whether the parts of some blocks are other ones. */
  #reread(blocks: Iterable<NodeKey> | null) {
    const { renderer } = this;
    let isOther = false;
    const read = (row: Row | undefined) => {
      if (!row) return;
      const { key, parts, up, value } = row;
      if (parts !== renderer.parts(value, key, up?.value)) {
        renderer.changed(row.host);
        isOther = true;
      }
      row.rows.forEach(read);
    };
    if (!blocks) this.viewport.rows.forEach(read);
    for (const key of blocks ?? []) {
      const row = renderer.rows.get(key);
      // An element in a line has no row, so the one around it is drawn again.
      const inline = row ? null : renderer.elementOf(key);
      if (inline) renderer.changed(inline);
      isOther ||= !!inline;
      read(row);
    }
    return isOther;
  }
  refresh(blocks: Iterable<NodeKey> | null) {
    if (this.signal.aborted) return;
    if (this.#reread(blocks) || this.#drawing) this.decorate();
    else this.#show();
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
  /** Several ranges are selected. The browser only knows the primary one. */
  get isMulti() {
    return !!this.hooks.multi && this.state.selection?.kind === 'multi-range';
  }
  /** Makes an edit where the selection is, as input does. */
  enter(intent: InputIntent) {
    return this.change((tx) => this.put(tx, intent));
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
  get visibleRange() {
    return this.viewport.shown;
  }
  elementOf(key: NodeKey) {
    return this.renderer.elementOf(key);
  }
  adopt(into: HTMLElement, content: HTMLElement) {
    if (content.parentNode === into) return;
    // A caret written into a page that has the focus elsewhere would take it from there.
    const held =
      (active(this.host) || this.readOnly) && ends(this.host, content);
    into.append(content);
    // Moving a node drops the caret it holds.
    if (held) writeSelection(this.host, ...held);
    else this.write();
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
        (this.readOnly && this.host.contains(sel?.anchorNode ?? null))
      )
    ) {
      return;
    }
    const shown = this.#shown(range);
    if (!sel || !shown) return;
    const [a, b] = shown;
    // This browser reports the shadow host only, and not where the selection is in the shadow root.
    if (sel.anchorNode === (this.host.getRootNode() as ShadowRoot).host) return;
    const now = ends(this.host);
    if (!isAt(now?.[0], a) || !isAt(now?.[1], b)) {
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
    const native = ends(this.host);
    if (!native) return;
    const isCaret = isAt(...native);
    const aimed = this.hooks.aim?.()?.selection();
    let hidden: Point | null = null;
    const intended = this.#intended;
    const [start, end] = (!aimed && intended && this.#shown(intended)) || [];
    if (intended && isAt(native[0], start)) {
      if (this.state.selection && isAt(native[1], end)) return;
      if (!isAt(this.toDOM(intended.anchor), start)) hidden = intended.anchor;
    }
    /** A range over the whole host can end at a row without text. */
    const place = (node: Node, offset: number) => {
      const isEdge = (side: 'previousSibling' | 'nextSibling') =>
        node === this.host || (this.renderer.chunks.has(node) && !node[side]);
      return (
        this.at(node, offset) ??
        (isCaret ||
        (offset
          ? node.childNodes[offset] || !isEdge('nextSibling')
          : !isEdge('previousSibling'))
          ? null
          : point(offset && doc.size(this.root), this.root))
      );
    };
    const a = aimed?.anchor ?? hidden ?? place(...native[0]);
    const b = aimed?.focus ?? place(...native[1]);
    if (!a || !b) return;
    const current = this.state.selection && this.#intended;
    const same = (p: Point, q: Point) =>
      p.pos === q.pos && this.toDOM(p)?.[0] === this.toDOM(q)?.[0];
    if (this.pressed === null || (aimed && this.pressed)) this.pressed = a;
    if (
      current &&
      same(current.anchor, a) &&
      same(current.focus, b) &&
      (!aimed || current.focus.assoc === b.assoc)
    ) {
      if (aimed) this.write();
      return;
    }
    this.input.boundary();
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
    const { folds } = this.renderer;
    const { spans } = this.viewport;
    const rules = this.viewport.collapsed.map((c) => ({
      ...c,
      range: ordered(c.range),
    }));
    const cuts = [...[...rules, ...folds].map((c) => c.range), ...spans]
      .flatMap((s) => [s.anchor.pos, s.focus.pos])
      .filter((pos) => pos > anchor.pos && pos < focus.pos);
    const result: Coverage[] = [];
    let last = '';
    let lo = anchor.pos;
    for (const hi of new Set([...cuts.sort((a, b) => a - b), focus.pos])) {
      const holds = (s: Span) => s.anchor.pos <= lo && s.focus.pos >= hi;
      const fold = folds.find((c) => holds(c.range));
      const rule = rules.find((c) => holds(c.range));
      const [reason, otherwise] =
        fold || rule
          ? (['app-collapse', 'skip'] as const)
          : spans.some(holds)
            ? (['mounted', 'native'] as const)
            : (['virtualized', 'reveal'] as const);
      const selectionPolicy = rule?.selectionPolicy ?? otherwise;
      const copyPolicy =
        fold && !fold.atomic
          ? 'exclude'
          : (!fold && rule?.copyPolicy) || 'model';
      const name = reason + selectionPolicy + copyPolicy;
      const before = name === last && result.pop();
      last = name;
      result.push({
        reason,
        selectionPolicy,
        copyPolicy,
        range: span(
          before ? before.range.anchor : point(lo, this.root),
          point(hi, this.root, -1)
        ),
      });
      lo = hi;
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
      !this.has(node) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > (node.nodeValue ?? node.childNodes).length
    ) {
      return null;
    }
    return this.renderer.fromDOM(node, offset, assoc);
  }
  hit(x: number, y: number) {
    if (!this.live) return null;
    const [left = x, top = y] = this.hooks.aim?.()?.at(x, y) ?? [];
    const at = placeAt(this.host, left, top);
    return at && this.at(...at);
  }
  rects(range: Span) {
    return this.rectsBatch([range])[0] ?? [];
  }
  rectsBatch(spans: readonly Span[]) {
    return this.live ? rectsOf(this.renderer, spans) : [];
  }
  #scroll(at: Point) {
    const node = this.toDOM(at)?.[0];
    const el = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
    if (!el) return false;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // A block can be higher than the screen, and a keyboard can lie over a part of that.
    const box = rangesOf(this.renderer, span(at))[0]?.getBoundingClientRect();
    const { height = this.win.innerHeight, offsetTop = 0 } =
      this.win.visualViewport ?? {};
    const { scroller } = this.viewport;
    const { top, bottom } = scroller.getBoundingClientRect();
    if (box?.height) {
      const by =
        Math.max(0, box.bottom - Math.min(bottom, height + offsetTop)) ||
        Math.min(0, box.top - Math.max(top, offsetTop));
      if (by) scroller.scrollTop += by;
    }
    return true;
  }
  reveal(at: Point) {
    let isThere = false;
    if (
      this.live &&
      at.root === this.root &&
      at.pos >= 0 &&
      at.pos <= this.state.doc.size(this.root)
    ) {
      this.flush();
      const { viewport } = this;
      viewport.reveal(at);
      // The browser moves the caret itself, so the rows it can move into are there too.
      const { doc } = this.state;
      const index = blockAt(doc, at) ?? 0;
      this.#around = [index - 1, index, index + 1].flatMap(
        (i) => viewport.keyAt(doc, i) ?? []
      );
      if (!this.#around.every((key) => this.elementOf(key))) this.#redraw();
      isThere = this.#scroll(at);
      this.#around = [];
      viewport.look(doc.resolve(at)[0]?.key);
    }
    return Promise.resolve(isThere);
  }
  focus() {
    if (!this.live) return;
    this.host.focus({ preventScroll: true });
    this.write();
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
    if (at && !state.doc.resolve(at).length) {
      this.input.silent(() => {
        this.#fill(state, [at], [island.key], island);
      });
    }
    this.#show();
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
    if (!this.signal.aborted) this.#close();
  }
}
