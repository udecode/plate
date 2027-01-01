import type { Point, Span, Transaction } from '../../model';
import { isMidSurrogatePair } from '../../model/search';
import { textblockAt } from '../../model/slice';
import type { InputIntent } from '../../view/types';
import { cursor, finish, put } from './dom';
import { block, DEL, ordered, point, sameBlock, span } from './edit';
import { selection, writeSelection } from './geometry';
import type { Events, View } from './index';
import type { Line, Row } from './rows';

/** The key that a command handled. Its release can reach another view, because an undo can move focus. */
let handledKey = '';
let serial = 0;
const wordsIn = new Intl.Segmenter(undefined, { granularity: 'word' });
const selectAll = (v: View) =>
  v.choose(span(point(0, v.root), point(v.state.doc.size(v.root), v.root, -1)));
/** The word of a text that an offset is in, or the nearest one on a side of it. */
export function wordAt(text: string, offset: number, isBefore: boolean) {
  const words = [...wordsIn.segment(text)].filter((s) => s.isWordLike);
  return isBefore
    ? words.findLast((s) => s.index < offset)
    : words.find((s) => s.index + s.segment.length > offset);
}
export function claim(event: Event) {
  // native-override: A model command already consumed this gesture.
  event.preventDefault();
}
function diff(was: string, now: string, caret: number) {
  let a = 0;
  let b = 0;
  const max = Math.min(was.length, now.length);
  const same = () => was.at(-1 - b) === now.at(-1 - b);
  while (b < Math.min(max, now.length - caret) && same()) b += 1;
  while (a < max - b && was[a] === now[a]) a += 1;
  while (b < max - a && same()) b += 1;
  if (isMidSurrogatePair(was, a)) a -= 1;
  if (isMidSurrogatePair(was, was.length - b)) b -= 1;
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

function follow(view: View, tx: Transaction, at: Span) {
  const locate = (target: Span | Point) =>
    tx.state.doc.locate(view.state.doc.anchor(target));
  const { conflicts, pieces } = locate(at);
  if (conflicts.length) tx.refuse('composition-context');
  const [first] = pieces;
  if (first && pieces.length > 1) {
    for (const part of [...pieces].reverse()) view.put(tx, DEL, part);
    return span(first.anchor);
  }
  return (
    first ?? locate(at.anchor).pieces[0] ?? tx.refuse('composition-context')
  );
}
function wordEnd(view: View, at: Point, right: boolean) {
  const line = view.renderer.lineAt(at);
  if (!line) return null;
  const offset = at.pos - line.start;
  const near =
    line.text[right ? offset : offset - 1] ?? line.text[offset] ?? '';
  const forward = right !== /[\u0590-\u08FF]/.test(near);
  const word = wordAt(line.text, offset, !forward);
  return word
    ? point(
        line.start + word.index + (forward ? word.segment.length : 0),
        at.root,
        forward ? -1 : 1
      )
    : null;
}
/** Takes the place that a pointer is at, and offers the event to the host. */
function pointed(view: View, e: PointerEvent) {
  const { host } = view;
  const isDown = e.type === 'pointerdown';
  const isUp = e.type === 'pointerup';
  const isMove = e.type === 'pointermove';
  const isTouch = e.pointerType === 'touch';
  if (isMove && !e.buttons) return;
  if (isUp && isTouch) view.touchReleased = true;
  if (isDown) {
    view.touchReleased = false;
    view.input.finish();
  }
  view.flush(isUp);
  if (!isMove) {
    view.pressed = isDown && !e.shiftKey ? null : undefined;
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
  /** Span a composition overwrites at a component edge; undefined until the composition writes. */
  #over: Span | null | undefined;
  #restores: Array<() => void> = [];
  /** Names the undo step that the next edit joins. */
  #history = '';
  /** The block that an input method writes in, or wrote in last. */
  row: Row | undefined;
  reading = false;
  #suppress = false;
  /** The browser announced an edit, so the next page change is its own. */
  #asked = false;
  /** macOS consumes Cmd+A to commit marked IME text, so select all once composition ends. */
  #all = false;
  readonly #view: View;
  constructor(view: View) {
    this.#view = view;
    this.#observer = new view.win.MutationObserver((r) => this.#read(r));
    this.#watch();
    this.boundary();
  }
  /** One table for all views. A page with many of them makes no functions for each. */
  static readonly events: Events = {
    compositionstart(view) {
      const { host, input } = view;
      if (view.readOnly) return;
      input.#wait();
      if (input.composing) return;
      input.#all = false;
      input.#relocated = false;
      input.#finalText = '';
      input.#start = null;
      input.#over = undefined;
      if (!view.isWhole) {
        view.flush();
        input.boundary();
        const { range } = view;
        // The page can only write over a range inside one text, and not over one of several.
        if (
          range &&
          (!sameBlock(view.state.doc, range) ||
            view.state.doc.slice(ordered(range)).value.children.length >
              Number(!view.isMulti))
        ) {
          // An Android keyboard loses its text when the page changes under it, so the edit waits for the end. With several
          // ranges it also waits, because a text that is cancelled leaves all of them.
          input.#relocated =
            view.isMulti || /android/i.test(view.win.navigator.userAgent);
          if (!input.#relocated) input.#put(DEL, range);
          const sel = selection(host);
          input.#start = sel?.focusNode
            ? [sel.focusNode, sel.focusOffset]
            : null;
        }
      }
      input.composing = true;
      input.row = view.range
        ? view.renderer.lineAt(view.range.focus)?.row
        : undefined;
      view.refresh([]);
    },
    compositionend(view, { data }) {
      const { input } = view;
      const all = input.#all;
      input.#all = false;
      input.drain();
      input.#finalText = data || input.#finalText;
      if (input.#relocated || (input.composing && view.isWhole)) input.#type();
      else if (
        all ||
        (data ? input.changed || view.isBehind : !input.changed)
      ) {
        input.finish();
      } else {
        // Korean syllables can restart in the same task while the IME still owns the leaf.
        input.#ending = globalThis.setTimeout(() => input.finish(), 0);
        return;
      }
      if (all && !view.isGone && !view.composing) selectAll(view);
    },
    compositioncancel(view) {
      view.input.cancel();
      view.decorate();
    },
    keydown: ({ input }, e) => input.key(e),
    keyup(view, e) {
      view.input.#all = false;
      if (view.composing) return;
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
    },
    beforeinput: ({ input }, e) => input.#before(e),
    input(view, e) {
      const { host, input } = view;
      // TypeScript 5 has only an `Event` here.
      const { data, inputType }: Partial<InputEvent> = e;
      const isSuppressed = input.#suppress;
      const isEmptied =
        !host.firstChild &&
        !input.composing &&
        inputType === 'deleteContentBackward';
      if (isSuppressed || isEmptied) {
        input.#suppress = false;
        input.#discard();
        if (!isSuppressed) input.#put({ kind: 'delete', backward: true });
        view.decorate();
      } else {
        input.drain();
        // Chromium counts from the text before the composition, so its caret can miss the end.
        const sel = selection(host);
        const [node, offset = 0] = input.#start ?? [];
        if (!input.composing || !data || !sel?.isCollapsed) return;
        const end = offset + data.length;
        if (
          node &&
          sel.focusNode === node &&
          sel.focusOffset !== end &&
          node.nodeValue?.startsWith(data, offset)
        ) {
          writeSelection(host, [node, end]);
        }
      }
    },
    pointerdown: pointed,
    pointermove: pointed,
    pointerup: pointed,
    pointercancel: pointed,
  };
  boundary() {
    this.#history = `view-${(serial += 1)}`;
  }
  /** Makes one edit where the selection is, or in place of a range. Typing in a row is one undo step. */
  #put(intent: InputIntent, range?: Span, isOwnStep?: boolean) {
    const view = this.#view;
    const at = range ?? (view.isWhole ? null : view.range);
    if (isOwnStep) this.boundary();
    view.change((tx) => view.put(tx, intent, at), this.#history);
    if (isOwnStep) this.boundary();
  }
  #watch() {
    if (this.#view.isGone) return;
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
    this.#all = false;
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
  /** The browser wrote into a node that moved or never held text, so the text is inserted as if typed. */
  #type() {
    const view = this.#view;
    const text = this.#finalText;
    this.cancel();
    view.decorate();
    if (text && !(view.isSet && view.isWhole)) {
      this.#put({ kind: 'insert', text });
    }
  }
  finish() {
    this.#all = false;
    this.#wait();
    if (!this.composing) return;
    if (this.#relocated) this.#type();
    else {
      this.drain();
      this.composing = false;
      this.#commit();
    }
    this.boundary();
  }
  drain() {
    if (!this.reading) this.#read(this.#observer.takeRecords());
  }
  #read(records: readonly MutationRecord[]) {
    if (!records.length || this.reading) return;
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
      const line = renderer.lineOf(target);
      if (
        this.composing &&
        this.row &&
        (!this.#view.has(this.row.host) || (line && line.row !== this.row))
      ) {
        this.#relocated = true;
      }
      if (
        (target === host &&
          (this.#view.hooks.viewport || !removedNodes.length)) ||
        !this.#view.has(target)
      ) {
        continue;
      }
      if (line) {
        if (!broken) this.#touched.add(line);
      } else if (renderer.up(target, renderer.portals)) continue;
      dirty = true;
    }
    if (!this.composing && dirty) this.#commit();
  }
  #commit() {
    const over = this.#over;
    const view = this.#view;
    const { renderer, root } = view;
    const sel = selection(view.host);
    const lines = [...this.#touched].sort((a, b) => b.start - a.start);
    if (over) this.cancel();
    this.#touched.clear();
    this.reading = true;
    try {
      const written = (line: Line) => {
        // The browser mostly writes in one text, and a line can have many.
        const { hurt } = renderer;
        const leaf =
          hurt && hurt === sel?.focusNode && renderer.leaves.get(hurt);
        const [part, hole] =
          leaf && leaf.line === line ? [leaf, hurt] : [line, line.hole];
        const { start } = part;
        // `textOf` reads every space as a plain one, so a no-break space of the document is no difference.
        const was = part.text.replaceAll('\u00A0', ' ');
        const now = renderer.textOf(hole);
        if (now === was) return [];
        const caret =
          sel?.focusNode && hole.contains(sel.focusNode)
            ? renderer.textOf(hole, sel.focusNode, sel.focusOffset).length
            : now.length;
        const { a, end, text } = diff(was, now, caret);
        const from = point(start + a, root);
        const to = point(start + end, root, -1);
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
            const now = view.isBehind ? follow(view, tx, at) : at;
            if (text) view.put(tx, { kind: 'insert', text }, now);
            else if (now.anchor.pos !== now.focus.pos) {
              view.put(tx, DEL, now);
            }
          }
        }, this.#history);
      // The end of a composition also draws what waited for it.
      if (!committed) view.decorate();
    } finally {
      this.reading = false;
    }
  }
  key(e: KeyboardEvent) {
    const v = this.#view;
    // Native dragstart cancels the pointer stream before the browser delivers drop.
    if (e.key === 'Escape') {
      v.transfers.release();
      if (this.composing) e.stopPropagation();
    }
    // A key that only changes others does nothing by itself.
    if (/^(Alt|Control|Meta|Shift)$/.test(e.key)) return;
    this.#all = false;
    if (e.defaultPrevented) {
      // A command took it before, so neither the key nor its release asks for anything.
      handledKey = e.key;
      return;
    }
    const isIme =
      e.isComposing ||
      (e as { keyCode?: number }).keyCode === 229 ||
      e.key === 'Process';
    const k = e.key ?? '';
    const low = k.toLowerCase();
    if (!isIme) this.settle();
    if (isIme || this.composing) {
      this.#all =
        !v.readOnly &&
        e.metaKey &&
        !(e.ctrlKey || e.altKey || e.shiftKey || e.repeat) &&
        /mac|iphone|ipad|ipod/i.test(v.win.navigator?.platform ?? '') &&
        (low === 'a' ||
          (e.code === 'KeyA' &&
            (k === 'Process' || (k.length === 1 && !/[a-z]/.test(low)))));
      v.intent(e);
      return;
    }
    v.flush(true);
    handledKey = '';
    if (v.intent(e)) {
      handledKey = k;
      claim(e);
      this.boundary();
      return;
    }
    const { range, root } = v;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && low === 'a') {
      claim(e);
      selectAll(v);
      return;
    }
    if (!range || !/^(Arrow|Page|Home|End)/.test(k)) return;
    this.boundary();
    const isRight = k === 'ArrowRight';
    if (isRight || k === 'ArrowLeft') {
      const { pos } = range.focus;
      const fold = v.renderer.folds.find(
        (d) => (isRight ? d.range.anchor : d.range.focus).pos === pos
      );
      const dest =
        ((e.altKey || e.ctrlKey) && wordEnd(v, range.focus, isRight)) ||
        (fold?.atomic
          ? fold.range[isRight ? 'focus' : 'anchor']
          : fold && point(pos + (isRight ? 1 : -1), root));
      if (dest) {
        claim(e);
        v.choose(e.shiftKey ? span(range.anchor, dest) : span(dest));
        return;
      }
    }
    if (v.hooks.viewport) void v.reveal(range.focus);
  }
  /** What an edit replaces. At a caret that can be the word before it. */
  #target(e: InputEvent) {
    const v = this.#view;
    const [range] = e.getTargetRanges?.() ?? [];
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
    if (type.includes('Composition') && e.data) {
      this.#finalText = e.data;
    }
    if (this.composing && this.#over === undefined) {
      const over = this.#target(e);
      this.#restores = renderer.beside(over).map(remember);
      this.#over = this.#restores.length ? over : null;
    }
    if (this.#over || this.#relocated) this.#finalText = e.data ?? '';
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
      ? { kind: 'delete', backward, by: type }
      : enter || type === 'insertLineBreak'
        ? { kind: 'break', soft: !enter }
        : {
            kind: 'insert',
            text: e.data ?? e.dataTransfer?.getData('text/plain') ?? '',
          };
    if (v.isWhole || v.isMulti) {
      prevent();
      if (!v.isSet || deletion) {
        this.#put(intent, undefined, intent.kind === 'break');
      }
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
    // At the edge of a component this is typing as anywhere else.
    this.#put(intent, renderer.expandAtomic(range), !isBeside);
  }
}
