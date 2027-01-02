// The text of blocks that a virtual view does not have on the page, for what searches the page itself: the find command
// of the browser and links with `#:~:text=`.
import { provide } from '../core/facet';
import { viewFacet } from '../core/mounted';
import { point, span, widthOf } from '../core/read';
import type { Doc, NodeJSON, Point } from '../core/types';
import { countOf } from './aria';
import type { Mounted } from './focus';

/** With more blocks than this there is no index, since it would cost more memory than it is worth. */
export const MAX_NATIVE_FIND_BLOCKS = 20_000;
/**
 * Blocks that share an element. An element costs a page more than the text in it, so there are never more than 385 of
 * them, the one around the others included.
 */
const LEAST = 52;
const MOST = LEAST * 2;
/** Height of a line in the index. The browser scrolls to the line of a match. */
const LINE = 20;
/** How long to wait for that. */
const FRAMES = 30;

/** Text runs of blocks, on lines of their own, so nothing matches over two of them. `each` hears where a text starts. */
const textOf = (
  node: NodeJSON,
  each?: (from: number) => void,
  start = 0
): string => {
  if (node.type === undefined) {
    each?.(start);
    return node.text;
  }
  let text = '';
  node.children.forEach((child, i) => {
    if (i && child.type !== undefined && node.children[i - 1]?.type) {
      text += '\n';
    }
    text += textOf(child, each, start + text.length);
  });
  return text;
};
interface Chunk {
  readonly el: HTMLElement;
  readonly text: Text;
  size: number;
  /** The blocks that it leaves out, since they are on the page. They count from its first one. */
  without: string;
  /** Where the text of each block starts, with the number of the block. */
  parts: ReadonlyArray<readonly [start: number, block: number]>;
}

/**
 * Keeps the text of the blocks next to the editor, outside of what can be edited. The browser searches it although it is
 * hidden, and says which element matched before it shows it. It then scrolls to the match, which says the letter.
 */
export const nativeFind = () =>
  provide(viewFacet, (mounted) => {
    const { editor, host, view, root } = mounted as Mounted;
    const isVirtual = host.hasAttribute('data-editor-virtualized');
    if (!isVirtual || editor.plugins.keys.has('find')) return undefined;
    const page = host.ownerDocument;
    const win = page.defaultView as Window;
    const index = page.createElement('div');
    index.setAttribute('aria-hidden', 'true');
    index.dataset.editorFind = '';
    // Fixed, so the browser does not scroll away from the block when it goes to the match in here.
    index.style.cssText = `position:fixed;top:0;left:0;width:1px;height:1px;overflow:hidden;white-space:pre;pointer-events:none;font:10px/${LINE}px monospace`;
    host.after(index);
    let doc: Doc | undefined;
    let chunks: Chunk[] = [];
    let frame = 0;
    const blockAt = (from: Doc, i: number) => {
      const at = from.point([i], 0, root);
      const [found] = at ? from.nodes(span(at.pos, at.pos + 1, root)) : [];
      return found;
    };
    const chunkOf = (size: number): Chunk => {
      const el = page.createElement('div');
      el.setAttribute('hidden', 'until-found');
      // The first line is out of sight too, so that each match makes the browser scroll.
      el.style.paddingTop = `${LINE}px`;
      const text = el.appendChild(page.createTextNode(''));
      return { el, text, size, without: '', parts: [] };
    };
    /** Makes all chunks hold from LEAST to MOST blocks again. */
    const balance = (dirty: Set<Chunk>) => {
      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i];
        const near = chunks[i + 1] ?? chunks[i - 1];
        if (chunk.size < LEAST && near) {
          near.size += chunk.size;
          dirty.add(near);
          dirty.delete(chunk);
          chunk.el.remove();
          chunks.splice(i, 1);
          i = Math.max(-1, chunks.indexOf(near) - 1);
          continue;
        }
        const count = Math.ceil(chunk.size / MOST);
        if (count < 2) continue;
        const all = Array.from({ length: count }, (_, k) =>
          Math.floor((chunk.size + k) / count)
        );
        chunk.size = all[0];
        const made = all.slice(1).map(chunkOf);
        chunk.el.after(...made.map(({ el }) => el));
        chunks.splice(i + 1, 0, ...made);
        for (const each of [chunk, ...made]) dirty.add(each);
        i += made.length;
      }
    };
    /** Takes blocks out of the chunks around a place, and puts others in there. */
    const splice = (
      from: number,
      to: number,
      added: number,
      dirty: Set<Chunk>
    ) => {
      let i = 0;
      let at = from;
      while (i < chunks.length - 1 && at >= chunks[i].size) {
        at -= chunks[i].size;
        i += 1;
      }
      const first = chunks[i];
      dirty.add(first);
      for (let left = to - from; left > 0; i += 1) {
        const chunk = chunks[i];
        const gone = Math.min(left, chunk.size - at);
        chunk.size -= gone;
        left -= gone;
        at = 0;
        dirty.add(chunk);
      }
      first.size += added;
    };
    const write = (next: Doc, chunk: Chunk, from: number, out: Set<number>) => {
      let text = '';
      const parts: Array<readonly [number, number]> = [];
      for (let i = 0; i < chunk.size; i += 1) {
        const own = out.has(from + i) ? undefined : blockAt(next, from + i);
        const line = own && textOf(own[2]);
        if (!line) continue;
        if (text) text += '\n';
        parts.push([text.length, i]);
        text += line;
      }
      chunk.parts = parts;
      const { data } = chunk.text;
      if (data === text) return;
      // Only what differs is written, so a match elsewhere in here stays one.
      const most = Math.min(data.length, text.length);
      let a = 0;
      while (a < most && data[a] === text[a]) a += 1;
      let b = 0;
      while (b < most - a && data.at(-1 - b) === text.at(-1 - b)) b += 1;
      chunk.text.replaceData(
        a,
        data.length - a - b,
        text.slice(a, text.length - b)
      );
    };
    const update = () => {
      const next = editor.state.doc;
      const dirty = new Set<Chunk>();
      if (next !== doc) {
        const count = countOf(next, root);
        // Checked before anything is made. Below the limit again, the index starts anew.
        if (count > MAX_NATIVE_FIND_BLOCKS) {
          chunks = [];
          index.replaceChildren();
          doc = undefined;
          return;
        }
        if (doc) {
          for (const [from, to, start, end] of [
            ...next.splices(doc, root),
          ].reverse()) {
            splice(from, to, end - start, dirty);
          }
        } else {
          const all = chunkOf(count);
          chunks = [all];
          index.replaceChildren(all.el);
          dirty.add(all);
        }
        balance(dirty);
        doc = next;
      }
      // A block on the page is found there, and counts once.
      const out = new Set<number>();
      for (const row of host.children) {
        const [key] = mounted.closest(row) ?? [];
        const at = key && next.node(key)?.at;
        const i = at && next.path(at)?.path[0];
        if (i !== undefined) out.add(i);
      }
      const all = [...out].sort((a, b) => a - b);
      let from = 0;
      let k = 0;
      for (const chunk of chunks) {
        const to = from + chunk.size;
        let without = '';
        for (; k < all.length && all[k] < to; k += 1) {
          without += `${all[k] - from} `;
        }
        if (dirty.has(chunk) || chunk.without !== without) {
          chunk.without = without;
          write(next, chunk, from, out);
        }
        from = to;
      }
    };
    /**
     * The letter that the browser scrolled to, which lies at the top left of the index. That is the first one of a match
     * in Firefox, and the one in the middle in Chromium.
     */
    const letterAt = ({ text }: Chunk) => {
      const { top, left } = index.getBoundingClientRect();
      const range = page.createRange();
      const boxOf = (i: number) => {
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        return range.getBoundingClientRect();
      };
      let line = Math.floor((top + 0.5 - boxOf(0).top) / LINE);
      let start = 0;
      while (line > 0 && text.data.includes('\n', start)) {
        start = text.data.indexOf('\n', start) + 1;
        line -= 1;
      }
      const found = text.data.indexOf('\n', start);
      const end = found === -1 ? text.length : found;
      // Firefox can count the line break before a match as a part of it, and goes to that.
      if (found > start && left > boxOf(found - 1).right) return found + 1;
      let best = start;
      let gap = Number.POSITIVE_INFINITY;
      for (let i = start; i < end; i += 1) {
        const box = boxOf(i);
        const far = Math.max(box.left - left - 1, left + 1 - box.right);
        if (far < gap) [best, gap] = [i, far];
      }
      return best;
    };
    /** The place in the document of a letter of the index. */
    const placeOf = (chunk: Chunk, letter: number): Point | null => {
      const [start, block] = chunk.parts.findLast(([a]) => a <= letter) ?? [
        0, 0,
      ];
      let from = 0;
      for (const each of chunks) {
        if (each === chunk) break;
        from += each.size;
      }
      const own = doc && blockAt(doc, from + block);
      if (!doc || !own) return null;
      const [, { pos }, value] = own;
      const starts: number[] = [];
      textOf(value, (at) => starts.push(at));
      const i = starts.findLastIndex((at) => at <= letter - start);
      const range = span(pos, pos + widthOf(editor.state, value), root);
      const texts = [...doc.nodes(range)].filter(({ 2: node }) => !node.type);
      const at = texts[i]?.[1].pos ?? pos + 1;
      return point(at + letter - start - (starts[i] ?? 0), root);
    };
    index.addEventListener('beforematch', ({ target }) => {
      const chunk = chunks.find(({ el }) => el === target);
      if (!chunk) return;
      win.cancelAnimationFrame(frame);
      index.scrollTo(0, 0);
      let left = FRAMES;
      // The browser shows the element after this event, and scrolls to the match in it a moment later. Firefox sends the
      // event once more for a match that is on the page by then. Nothing scrolls after that one.
      const wait = () => {
        const isThere =
          !chunk.el.hasAttribute('hidden') && index.scrollTop >= 1;
        left -= 1;
        if (!isThere && left > 0) {
          frame = win.requestAnimationFrame(wait);
          return;
        }
        const at =
          isThere && chunk.text.length ? placeOf(chunk, letterAt(chunk)) : null;
        chunk.el.setAttribute('hidden', 'until-found');
        index.scrollTo(0, 0);
        if (at) void view.reveal(at);
      };
      frame = win.requestAnimationFrame(wait);
    });
    // The first time, after the view is on the page. Then with each draw, so a block is never here and on the page.
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      update();
      stop = view.subscribe(update);
    }, 0);
    return () => {
      clearTimeout(timer);
      win.cancelAnimationFrame(frame);
      stop?.();
      index.remove();
    };
  });
