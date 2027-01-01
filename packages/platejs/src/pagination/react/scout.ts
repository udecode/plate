// Reads rows that were never on the page, in a drawing that nobody sees. With their real heights known, no page changes
// when they come into view.
import {
  type DOMPart,
  drawNode,
  type EditorState,
  type NodeKey,
  span,
} from '../../core';
import type { MountedHost } from '../../core/mounted';
import {
  required,
  type Sketch,
  type SketchSpec,
  sketch,
} from '../../dom/layout';
import type { PagedOptions } from './book';
import { Ruler, shellOf } from './measure';
import type { Known } from './rows';

/** Runs something when the browser has time. Returns what takes that back. */
export function idle(run: () => void) {
  if ('requestIdleCallback' in globalThis) {
    const id = requestIdleCallback(run, { timeout: 200 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
}
export interface Seen extends Known {
  /** Its own margin below. */
  readonly below: number;
}
export interface ScoutOptions extends Pick<PagedOptions, 'cites'> {
  readonly width: number;
  /** The style that a row has on its page. */
  readonly css: (i: number) => string | undefined;
  /** Whether a row is a note, which lies in no flow. */
  readonly isHeld: (i: number) => boolean;
  readonly room: (i: number) => number;
}
/** What a component draws is missing, so a row with one is an estimate until it is on the page. */
export class Scout {
  readonly #box: HTMLElement;
  readonly #shell: HTMLElement;
  readonly #drawing: Sketch;
  readonly #ruler: Ruler;
  readonly #mounted: MountedHost<HTMLElement>;
  readonly #options: ScoutOptions;
  constructor(mounted: MountedHost<HTMLElement>, options: ScoutOptions) {
    this.#mounted = mounted;
    this.#options = options;
    const { host, editor, root } = mounted;
    this.#box = host.ownerDocument.createElement('div');
    this.#box.dataset.pageScout = '';
    this.#box.setAttribute('aria-hidden', 'true');
    this.#box.inert = true;
    this.#box.style.cssText = `position:absolute;left:0;top:0;width:${options.width}px;height:0;overflow:hidden;visibility:hidden;contain:strict;pointer-events:none`;
    this.#shell = shellOf(host);
    this.#shell.style.cssText += `;width:${options.width}px;display:flow-root`;
    this.#box.append(this.#shell);
    host.after(this.#box);
    const spec: SketchSpec = (node, key) => {
      const drawn = drawNode(editor, node);
      return node.type === undefined
        ? drawn
        : {
            ...drawn,
            attrs: {
              'data-editor-node': 'element',
              'data-editor-node-key': key,
              ...drawn.attrs,
            },
          };
    };
    this.#drawing = sketch(this.#shell, root, spec, editor.state);
    this.#ruler = new Ruler(
      {
        editor,
        root,
        host: this.#shell,
        view: this.#drawing,
        closest: this.#drawing.closest,
      },
      options.cites
    );
  }
  /** Reads the rows from one up to another. Null for one without height. */
  read(
    state: EditorState,
    from: number,
    to: number
  ): Map<NodeKey, Seen | null> {
    const { doc } = state;
    const { root } = this.#mounted;
    const { css, isHeld, room } = this.#options;
    const startOf = (i: number) =>
      doc.point([i], 0, root)?.pos ?? doc.size(root);
    // Browsers tell where something is less exactly the farther it is from the screen.
    const { style } = this.#box;
    style.top = `${Number.parseFloat(style.top) - this.#box.getBoundingClientRect().top}px`;
    // The space above the first one needs the one before.
    let first = from - 1;
    while (first > 0 && isHeld(first)) first -= 1;
    first = Math.max(0, first);
    const looks = new Map<NodeKey, readonly DOMPart[]>();
    for (const [node, { pos }] of doc.nodes(
      span(startOf(first), startOf(to), root)
    )) {
      const at = doc.path(required(doc.node(node)).at)?.path;
      const own =
        at?.length === 1 && pos >= startOf(first) ? css(at[0]) : undefined;
      if (own) {
        looks.set(node, [{ kind: 'node', attrs: { style: own } }]);
      }
    }
    const rows = this.#drawing.draw(
      state,
      [span(startOf(first), startOf(to), root)],
      looks
    );
    this.#ruler.begin();
    const seen = new Map<NodeKey, Seen | null>();
    let prior: HTMLElement | null = null;
    rows.forEach(({ key, host }, k) => {
      const i = first + k;
      if (i >= from) {
        const row = this.#ruler.row(state, host, key, startOf(i + 1), room(i));
        const before = isHeld(i)
          ? 0
          : prior
            ? this.#ruler.between(prior, host)
            : this.#ruler.box(host).top - this.#ruler.box(this.#shell).top;
        seen.set(
          key,
          row && {
            ...row,
            before,
            below: Number.parseFloat(getComputedStyle(host).marginBottom) || 0,
          }
        );
      }
      if (!isHeld(i)) prior = host;
    });
    return seen;
  }
  stop() {
    this.#drawing.clear();
    this.#box.remove();
  }
}
