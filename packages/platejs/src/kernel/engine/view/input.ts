import type { Point, Span, Transaction } from '../../model';
import { textblockAt } from '../../model/slice';
import type { InputIntent } from '../../view/types';
import { cursor, finish, put } from './dom';
import { block, DEL, ordered, point, sameBlock, span } from './edit';
import { selection, writeSelection } from './geometry';
import type { View } from './index';
import type { Line } from './rows';

/** The key that a command handled. Its release can reach another view, because an undo can move focus. */
let handledKey = '';
const wordsIn = new Intl.Segmenter(undefined, { granularity: 'word' });
export function claim(event: Event) {
  // native-override: A model command already consumed this gesture.
  if (!event.defaultPrevented) event.preventDefault();
}
function diff(was: string, now: string, caret: number) {
  let a = 0;
  let b = 0;
  const max = Math.min(was.length, now.length);
  const same = () => was.at(-1 - b) === now.at(-1 - b);
  while (b < Math.min(max, now.length - caret) && same()) b += 1;
  while (a < max - b && was[a] === now[a]) a += 1;
  while (b < max - a && same()) b += 1;
  if (a && /[\uD800-\uDBFF]/.test(was.charAt(a - 1))) a -= 1;
  if (b && /[\uDC00-\uDFFF]/.test(was.at(-b) ?? '')) b -= 1;
  return { a, end: was.length - b, text: now.slice(a, now.length - b) };
}

/** Remembers what a node holds. The result puts it back. */
function remember(node: Node): () => void {
  const { nodeValue } = node;
  const children = [...node.childNodes];
  const inner = children.map(remember);
  return () => {
    node.nodeValue = nodeValue;
    const c = cursor(node as HTMLElement);
    for (const child of children) put(c, child);
    finish(c);
    for (const restore of inner) restore();
  };
}

export class Input {
  composing = false;
  readonly #observer: MutationObserver;
  readonly #touched = new Set<Line>();
  #ending: ReturnType<typeof globalThis.setTimeout> | undefined;
  #finalText = '';
  /** Where the page writes the composed text, when starting it changed the page. */
  #start: readonly [Node, number] | null = null;
  #relocated = false;
  /**
   * What a composition writes over at the edge of a component. The browser can write it outside of the content, so the
   * page goes back to how it was, and the text goes in at the end. Undefined until the composition writes something.
   */
  #over: Span | null | undefined;
  #restores: Array<() => void> = [];
  #group = 0;
  /** Where a run of Shift+Up and Shift+Down started, so each line ends at the same place. */
  #column: number | null = null;
  #reading = false;
  #suppress = false;
  /** The browser announced an edit, so the next page change is its own. */
  #asked = false;
  readonly #view: View;
  constructor(view: View) {
    this.#view = view;
    const { host, win } = view;
    this.#observer = new win.MutationObserver((records) => this.#read(records));
    this.#watch();
    view.on('compositionstart', () => {
      if (view.readOnly) return;
      this.#wait();
      if (this.composing) return;
      this.#relocated = false;
      this.#finalText = '';
      this.#start = null;
      this.#over = undefined;
      if (!view.isWhole) {
        view.flush();
        this.boundary();
        const { range } = view;
        // The page can only write over a range inside one text.
        if (
          range &&
          (!sameBlock(view.state.doc, range) ||
            view.state.doc.slice(ordered(range)).value.children.length > 1)
        ) {
          if (/android/i.test(view.win.navigator.userAgent)) {
            // An Android keyboard loses its text when the page changes under it, so the edit waits for the end.
            this.#relocated = true;
          } else this.#put(DEL, range);
          const { focusNode = null, focusOffset = 0 } = selection(host) ?? {};
          this.#start = focusNode && [focusNode, focusOffset];
        }
      }
      this.composing = true;
      view.notify();
    });
    view.on('compositionend', (e) => {
      this.#finalText = e.data || this.#finalText;
      const finalText = this.#finalText;
      // The browser wrote into a node that moved or never held text, so the text is inserted as if typed.
      if (this.#relocated || (this.composing && view.isWhole)) {
        this.cancel();
        view.decorate();
        if (finalText && !(view.isWhole && view.isSet)) {
          this.#put({ kind: 'insert', text: finalText });
        }
        return;
      }
      if (e.data ? this.changed || view.isBehind : !this.changed) {
        this.finish();
        return;
      }
      // Korean syllables can restart in the same task while the IME still owns the leaf.
      this.#ending = globalThis.setTimeout(() => this.finish(), 0);
    });
    view.on('compositioncancel', () => {
      this.cancel();
      view.decorate();
    });
    view.on('keydown', (e) => this.key(e));
    view.on('keyup', (e) => {
      if (this.composing) return;
      if (
        !handledKey &&
        (e.ctrlKey || e.metaKey) &&
        /^(z|y)$/i.test(e.key) &&
        view.intent(e)
      ) {
        claim(e);
      }
      handledKey = '';
      view.flush();
    });
    view.on('beforeinput', (e) => this.#before(e));
    view.on('input', (e) => {
      if (
        !host.firstChild &&
        !this.composing &&
        !this.#suppress &&
        e instanceof win.InputEvent &&
        e.inputType === 'deleteContentBackward'
      ) {
        this.#discard();
        this.#put({ kind: 'delete', backward: true });
        view.decorate();
        return;
      }
      if (this.#suppress) {
        this.#suppress = false;
        this.#discard();
        view.decorate();
      } else {
        this.drain();
        this.#correct(e);
      }
    });
    for (const name of [
      'pointerdown',
      'pointermove',
      'pointerup',
      'pointercancel',
    ] as const) {
      view.on(name, (e) => {
        const isDown = name === 'pointerdown';
        const isUp = name === 'pointerup';
        const isMove = name === 'pointermove';
        const isTouch = e.pointerType === 'touch';
        if (isMove && !e.buttons) return;
        if (isUp && isTouch) view.touchReleased = true;
        if (isDown) {
          view.touchReleased = false;
          this.finish();
        }
        view.flush(isUp);
        if (!isMove) {
          if (isDown && !e.shiftKey) view.pressed = null;
          else delete view.pressed;
          view.touching = isDown && isTouch;
        }
        const taken = e.defaultPrevented;
        if (view.intent(e, view.hit(e.clientX, e.clientY))) {
          claim(e);
          if (!taken && isDown && e.isPrimary && e.buttons && e.isTrusted) {
            host.setPointerCapture(e.pointerId);
          }
        }
        if (!isMove && !isDown && host.hasPointerCapture(e.pointerId)) {
          host.releasePointerCapture(e.pointerId);
        }
      });
    }
  }
  /** Chromium counts from the text before the composition, so its caret can miss the end. */
  #correct(e: Event) {
    const sel = selection(this.#view.host);
    const [node, offset] = this.#start ?? [];
    const data = 'data' in e && typeof e.data === 'string' ? e.data : '';
    if (
      !this.composing ||
      !data ||
      !sel?.isCollapsed ||
      !node ||
      sel.focusNode !== node
    ) {
      return;
    }
    const end = Number(offset) + data.length;
    if (sel.focusOffset !== end && node.nodeValue?.startsWith(data, offset)) {
      writeSelection(this.#view.host, [node, end]);
    }
  }
  get #history() {
    return `view-${this.#view.id}-${this.#group}`;
  }
  boundary() {
    this.#group += 1;
  }
  /** Makes one edit where the selection is, or in place of a range. */
  #put(intent: InputIntent, range?: Span) {
    const view = this.#view;
    const at = range ?? (view.isWhole ? null : view.range);
    view.change((tx) => view.put(tx, intent, at), this.#history);
  }
  #watch() {
    if (this.#view.signal.aborted) return;
    this.#observer.observe(this.#view.host, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }
  /** Drops pending page changes. The next draw puts those rows back. */
  #discard() {
    for (const { target } of this.#observer.takeRecords()) {
      this.#view.renderer.changed(target);
    }
  }
  silent(draw: () => void) {
    this.#discard();
    this.#observer.disconnect();
    try {
      draw();
    } finally {
      this.#watch();
    }
  }
  destroy() {
    this.cancel();
    this.#observer.disconnect();
  }
  relocate() {
    this.cancel();
    this.#relocated = true;
  }
  cancel() {
    this.#relocated = false;
    this.#wait();
    this.silent(() => {
      for (const restore of this.#restores.splice(0)) restore();
    });
    this.#over = null;
    this.composing = false;
    this.#touched.clear();
  }
  get changed() {
    this.drain();
    return this.#touched.size > 0;
  }
  settle() {
    if (this.#ending !== undefined) this.finish();
  }
  /** Drops the end of a composition that was going to come by itself. */
  #wait() {
    globalThis.clearTimeout(this.#ending);
    this.#ending = undefined;
  }
  finish() {
    this.#wait();
    if (!this.composing) return;
    this.drain();
    this.composing = false;
    this.#commit();
    this.boundary();
  }
  drain() {
    if (!this.#reading) this.#read(this.#observer.takeRecords());
  }
  #read(records: readonly MutationRecord[]) {
    if (!records.length || this.#reading) return;
    const { renderer, host } = this.#view;
    let dirty = false;
    const foreign = (n: Node) => this.#view.foreign(n);
    // A script that adds elements broke the page. Only the browser writes new ones as an edit.
    const broken =
      !this.composing &&
      !this.#asked &&
      records.some((r) =>
        [...r.addedNodes].some((n) => n.nodeType === 1 && !foreign(n))
      );
    this.#asked = false;
    for (const { target, addedNodes, removedNodes } of records) {
      if (
        (addedNodes.length || removedNodes.length) &&
        [...addedNodes, ...removedNodes].every(foreign)
      ) {
        continue;
      }
      renderer.changed(target);
      if (
        (target === host &&
          (this.#view.hooks.viewport || !removedNodes.length)) ||
        !this.#view.has(target)
      ) {
        continue;
      }
      const line = renderer.lineOf(target);
      if (line) {
        if (!broken) this.#touched.add(line);
      } else if (renderer.up(target, renderer.portals)) continue;
      dirty = true;
    }
    if (this.composing || !dirty) return;
    this.#commit();
  }
  /** Where a range of the drawn document is in the one being edited. What others put inside it stays. */
  #follow(tx: Transaction, at: Span) {
    const view = this.#view;
    const { doc } = tx.state;
    const locate = (target: Span | Point) =>
      doc.locate(view.state.doc.anchor(target));
    const { conflicts, pieces } = locate(at);
    if (conflicts.length) tx.refuse('composition-context');
    const [first] = pieces;
    if (first && pieces.length > 1) {
      for (const part of [...pieces].reverse()) {
        view.put(tx, DEL, part);
      }
      return span(first.anchor);
    }
    return (
      first ?? locate(at.anchor).pieces[0] ?? tx.refuse('composition-context')
    );
  }
  #commit() {
    const over = this.#over;
    const view = this.#view;
    const { renderer, root } = view;
    const sel = selection(view.host);
    const lines = [...this.#touched].sort((a, b) => b.start - a.start);
    if (over) this.cancel();
    this.#touched.clear();
    this.#reading = true;
    try {
      const written = (line: Line) => {
        const now = renderer.textOf(line);
        if (now === line.text || now === line.text.replaceAll('\u00A0', ' ')) {
          return [];
        }
        const caret =
          sel?.focusNode && line.hole.contains(sel.focusNode)
            ? renderer.textOf(line, sel.focusNode, sel.focusOffset).length
            : now.length;
        const { a, end, text } = diff(line.text, now, caret);
        const from = point(line.start + a, root);
        const to = point(line.start + end, root, -1);
        const at = a === end ? span(from) : span(from, to);
        return [{ at, text: text.replaceAll('\uFFFC', '') }];
      };
      const edits = over
        ? [{ at: over, text: this.#finalText }]
        : lines.flatMap(written);
      const committed =
        edits.length > 0 &&
        view.change((tx) => {
          for (const { at, text } of edits) {
            const now = view.isBehind ? this.#follow(tx, at) : at;
            if (text) view.put(tx, { kind: 'insert', text }, now);
            else if (now.anchor.pos !== now.focus.pos) {
              view.put(tx, DEL, now);
            }
          }
        }, this.#history);
      // The end of a composition also draws what waited for it.
      if (!committed) view.decorate();
    } finally {
      this.#reading = false;
    }
  }
  key(e: KeyboardEvent) {
    const v = this.#view;
    const isIme =
      e.defaultPrevented ||
      e.isComposing ||
      (e as { keyCode?: number }).keyCode === 229;
    if (!isIme) this.settle();
    if (isIme || this.composing) {
      v.intent(e);
      return;
    }
    v.flush(true);
    handledKey = '';
    if (!e.shiftKey || !/^(Shift|Arrow(Up|Down))$/.test(e.key)) {
      this.#column = null;
    }
    if (v.intent(e)) {
      handledKey = e.key;
      claim(e);
      this.boundary();
      return;
    }
    const { range, root } = v;
    const { key } = e;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && key?.toLowerCase() === 'a') {
      claim(e);
      v.choose(span(point(0, root), point(v.state.doc.size(root), root, -1)));
      return;
    }
    if (!range || !/^(Arrow|Page|Home|End)/.test(key)) return;
    this.boundary();
    const isRight = key === 'ArrowRight';
    if (isRight || key === 'ArrowLeft') {
      const { pos } = range.focus;
      const fold = v.renderer.folds.find(
        (d) => (isRight ? d.range.anchor : d.range.focus).pos === pos
      );
      const dest =
        ((e.altKey || e.ctrlKey) && this.#word(range.focus, isRight)) ||
        (fold?.atomic
          ? fold.range[isRight ? 'focus' : 'anchor']
          : fold && point(pos + (isRight ? 1 : -1), root));
      if (dest) {
        claim(e);
        v.choose(e.shiftKey ? span(range.anchor, dest) : span(dest));
        return;
      }
    }
    if (!v.hooks.viewport) return;
    void v.reveal(range.focus);
    v.surround(range.focus);
    const line = /^Arrow(Up|Down)$/.exec(key)?.[1];
    if (!line || !e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    const box = v.paint.ranges(span(range.focus))[0]?.getBoundingClientRect();
    this.#column ??= box?.left ?? null;
    if (box && this.#line(box, line === 'Up' ? -1 : 1)) claim(e);
  }
  /** Extends the range by one line. The browser forgets the column when the view writes the selection again. */
  #line(from: DOMRectReadOnly, dir: -1 | 1) {
    const v = this.#view;
    const { range } = v;
    const { scroller } = v.viewport;
    const view = v.viewport.frame();
    const room = 2 * from.height;
    const { scrollTop } = scroller;
    // The page only finds text that is on the screen.
    scroller.scrollTop +=
      dir > 0
        ? Math.max(
            0,
            from.bottom + room - Math.min(view.bottom, v.win.innerHeight)
          )
        : Math.min(0, from.top - room - Math.max(view.top, 0));
    const moved = scroller.scrollTop - scrollTop;
    const edge = (dir > 0 ? from.bottom : from.top) - moved;
    const step = Math.max(4, from.height / 2);
    const column = this.#column;
    if (!range || column === null) return false;
    for (let i = 1; i <= 12; i += 1) {
      const at = v.hit(column, edge + dir * step * i);
      const box = at && v.paint.ranges(span(at))[0]?.getBoundingClientRect();
      if (
        at &&
        box &&
        (dir > 0 ? box.top >= edge - 2 : box.bottom <= edge + 2)
      ) {
        v.choose(span(range.anchor, at));
        void v.reveal(at);
        return true;
      }
    }
    return false;
  }
  /** The end of the word next to a place, on one side. */
  #word(at: Point, right: boolean) {
    const line = this.#view.renderer.lineAt(at);
    if (!line) return null;
    const offset = at.pos - line.start;
    const near =
      line.text[right ? offset : offset - 1] ?? line.text[offset] ?? '';
    const forward = right !== /[\u0590-\u08FF]/.test(near);
    const words = [...wordsIn.segment(line.text)].filter((s) => s.isWordLike);
    const word = forward
      ? words.find((s) => s.index + s.segment.length > offset)
      : words.findLast((s) => s.index < offset);
    if (!word) return null;
    return point(
      line.start + word.index + (forward ? word.segment.length : 0),
      at.root,
      forward ? -1 : 1
    );
  }
  /** What an edit replaces. At a caret that can be the word before it. */
  #target(e: InputEvent) {
    const v = this.#view;
    const [range] =
      typeof e.getTargetRanges === 'function' ? e.getTargetRanges() : [];
    const a = range && v.at(range.startContainer, range.startOffset);
    const b = range && v.at(range.endContainer, range.endOffset);
    return a &&
      b &&
      a.pos !== b.pos &&
      textblockAt(v.state, a)?.key === textblockAt(v.state, b)?.key
      ? span(a, b)
      : v.range && ordered(v.range);
  }
  #before(e: InputEvent) {
    const v = this.#view;
    const { renderer } = v;
    const type = e.inputType;
    this.#suppress = false;
    this.#asked = true;
    if (type === 'insertFromComposition' && e.data) {
      this.#finalText = e.data;
    }
    if (this.composing && this.#over === undefined) {
      const over = this.#target(e);
      this.#restores = renderer.beside(over).map(remember);
      this.#over = this.#restores.length ? over : null;
    }
    if (this.#over) this.#finalText = e.data ?? '';
    // Chromium blanks an input type that it does not know.
    const blank = !type && !!e.data;
    if (
      e.isComposing ||
      ((blank || type.includes('Composition')) &&
        this.composing &&
        this.#ending === undefined)
    ) {
      return;
    }
    if (type === 'insertFromPaste' && this.composing) {
      claim(e);
      return;
    }
    this.finish();
    if (
      type === 'insertFromComposition' ||
      (blank && e.data === this.#finalText)
    ) {
      // The composition already wrote this text.
      claim(e);
      return;
    }
    v.flush();
    const prevent = () => {
      if (e.cancelable) claim(e);
      else this.#suppress = true;
    };
    if (!v.readOnly && !v.state.selection && v.range && type === 'insertText') {
      v.choose(v.range);
    }
    const enter = type === 'insertParagraph';
    const deletion = type.startsWith('delete');
    const isContent = deletion || type.startsWith('insert');
    if (
      v.readOnly ||
      (!isContent && v.intent(e)) ||
      /^(history|format|insertFromPaste|insertFromDrop|deleteByCut|deleteByDrag)/.test(
        type
      )
    ) {
      prevent();
      return;
    }
    if (!isContent) return;
    const backward = type.endsWith('Backward');
    const intent: InputIntent = deletion
      ? { kind: 'delete', backward }
      : enter || type === 'insertLineBreak'
        ? { kind: 'break', soft: !enter }
        : {
            kind: 'insert',
            text: e.data ?? e.dataTransfer?.getData('text/plain') ?? '',
          };
    if (v.isWhole) {
      prevent();
      if (!v.isSet || deletion) this.#put(intent);
      return;
    }
    const { doc } = v.state;
    if (!v.range) return;
    let range = ordered(v.range);
    const { anchor } = range;
    const { pos } = anchor;
    const isCaret = pos === range.focus.pos;
    const target = this.#target(e) ?? range;
    const isBeside =
      intent.kind !== 'break' && renderer.beside(target).length > 0;
    const fold =
      deletion &&
      isCaret &&
      renderer.folds.find(
        (d) =>
          d.atomic && (backward ? d.range.focus : d.range.anchor).pos === pos
      );
    if (fold) ({ range } = fold);
    else if (isBeside) range = target;
    else if (deletion && isCaret) {
      const here = block(v.state, anchor);
      if (pos !== (backward ? here?.start : here?.end)) return;
    } else if (
      // The browser edits text in one block itself. It reads better there, and input methods depend on it.
      intent.kind !== 'break' &&
      sameBlock(doc, range) &&
      (isCaret || !renderer.folds.length)
    ) {
      return;
    }
    prevent();
    // At the edge of a component this is typing as anywhere else, and typing in a row is one step.
    if (!isBeside) this.boundary();
    this.#put(intent, renderer.expandAtomic(range));
    if (!isBeside) this.boundary();
  }
}
