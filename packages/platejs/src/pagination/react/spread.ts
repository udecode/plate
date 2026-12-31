// Up and down on pages that lie side by side. The browser looks for the next line right below and keeps a column that
// belongs to the other page, so spreads find the line and the column themselves.
import { type Point, point, provide, select, span, widthOf } from '../../core';
import { type MountedHost, viewFacet } from '../../core/mounted';
import { deskOf } from './desk';
import { isText } from './measure';

/** Moves the caret with Up and Down between the lines of pages and columns that lie beside each other. */
export const spreadKeys = () =>
  provide(viewFacet, (mounted) => {
    const { editor, host, root, view } = mounted as MountedHost<HTMLElement>;
    /** The column from the left edge of the page, in the pixels of the document, while up and down follow each other. */
    let goal: number | null = null;
    const boxOf = (pos: number) =>
      view.rects(span(pos, pos + 1, root)).findLast((r) => r.height > 0);
    const inCell = (pos: number) =>
      !!view.toDOM(point(pos, root))?.[0].parentElement?.closest('td,th');
    /** Letters from a place on, up or down, through the blocks of text around it. */
    function* letters(from: number, step: 1 | -1) {
      const { doc } = editor.state;
      const size = doc.size(root);
      const i = doc.path(point(from, root))?.path[0] ?? 0;
      const rows = [i, i + step]
        .sort((a, b) => a - b)
        .map((k) => (k < 0 ? 0 : (doc.point([k], 0, root)?.pos ?? size)));
      const end = doc.point([Math.max(i, i + step) + 1], 0, root)?.pos ?? size;
      const texts = [...doc.nodes(span(rows[0], end, root))].filter((each) =>
        isText(editor.state, each[2])
      );
      for (const [, { pos }, node] of step > 0 ? texts : texts.reverse()) {
        const [a, b] = [pos + 1, pos + widthOf(editor.state, node) - 1];
        if (step > 0 ? b < from : a > from) continue;
        if (a === b) yield { pos: a, box: undefined };
        for (
          let at = step > 0 ? Math.max(a, from) : Math.min(b, from) - 1;
          at >= a && at < b;
          at += step
        ) {
          yield { pos: at, box: boxOf(at), isLast: at + 1 === b };
        }
      }
    }
    const onKey = (event: KeyboardEvent) => {
      const isUp = event.key === 'ArrowUp';
      const { selection } = editor.state;
      const paged = deskOf(host)?.paged;
      if (
        event.defaultPrevented ||
        !paged?.book.layout.isBeside ||
        (!isUp && event.key !== 'ArrowDown') ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        selection?.kind !== 'text'
      ) {
        if (event.key !== 'Shift') goal = null;
        return;
      }
      const { anchor, focus } = selection.range;
      const before = boxOf(focus.pos - 1);
      const after = boxOf(focus.pos);
      const own = (focus.assoc === -1 ? before : after) ?? before ?? after;
      if (!own) return;
      const caret = {
        left: own === before ? own.right : own.left,
        top: own.top,
        height: own.height,
      };
      const { places } = paged;
      const { zoom } = places;
      /** How far the page of a place lies to the right of where the flow has it. */
      const shiftOf = (at: Point) =>
        paged.book.layout.offset(places.frameAt(at)).x;
      const { left: origin } = host.getBoundingClientRect();
      goal ??= (caret.left - origin) / zoom - shiftOf(focus);
      let line: number | null = null;
      let best: number | null = null;
      let x = 0;
      let gap = 1 / 0;
      for (const { pos, box, isLast } of letters(focus.pos, isUp ? -1 : 1)) {
        if (line === null) {
          if (box && Math.abs(box.top - caret.top) < caret.height / 2) continue;
          best = pos;
          if (!box) break;
          line = box.top;
          x = origin + (goal + shiftOf(point(pos, root))) * zoom;
        }
        if (!box || Math.abs(box.top - line) > box.height / 2) break;
        // The place behind a line that wraps is the start of the next one. Safari rounds each letter on its own, so the right
        // edge of one is not always the left edge of the next.
        for (const [at, left] of [
          [pos, box.left],
          ...(isLast ? [[pos + 1, box.right] as const] : []),
        ] as const) {
          if (Math.abs(left - x) < gap) [best, gap] = [at, Math.abs(left - x)];
        }
      }
      // Cells have lines beside each other, which the browser knows how to pass.
      if (best === null || inCell(focus.pos) || inCell(best)) return;
      // native-override: the next line can lie on the page beside this one
      event.preventDefault();
      const next = point(best, root);
      editor.update(
        (tx) => select(tx, event.shiftKey ? { anchor, focus: next } : next),
        { save: false }
      );
    };
    const forget = () => (goal = null);
    host.addEventListener('keydown', onKey);
    host.addEventListener('pointerdown', forget);
    return () => {
      host.removeEventListener('keydown', onKey);
      host.removeEventListener('pointerdown', forget);
    };
  });
