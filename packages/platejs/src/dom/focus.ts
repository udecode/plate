import { directionOf } from '../core/draw';
import type { Editor } from '../core/editor';
import { type MountedHost, mountedRegistry } from '../core/mounted';
import { ends, innerText, point, span, textblockAt } from '../core/read';
import { selectionRoot } from '../core/tree-selection';
import type { NodeKey, Point, Span } from '../core/types';
import { getActiveElement } from './active';

export { getActiveElement } from './active';

/** One view of an editor on the page. */
export type Mounted = MountedHost<HTMLElement>;

/** The views of an editor that are on the page. */
export const mountsOf = (editor: Editor): ReadonlySet<Mounted> =>
  (mountedRegistry.get(editor) as ReadonlySet<Mounted> | undefined) ??
  new Set();

/** Names one of the views of an editor. */
export interface ViewChoice {
  /** The root it shows. */
  readonly root?: string | undefined;
}
const hasFocus = ({ host }: Mounted) =>
  getActiveElement(host.ownerDocument) === host;
/** The view of a root. The one with the focus comes first, then the one that was mounted last. */
export function mountedOf(
  editor: Editor,
  { root }: ViewChoice = {}
): Mounted | null {
  const views = [...mountsOf(editor)].filter((each) => each.root === root);
  return views.find(hasFocus) ?? views.at(-1) ?? null;
}
/** The element that an editor is mounted in, or null when it is not on the page. */
export const getEditableElement = (
  editor: Editor,
  options?: ViewChoice
): HTMLElement | null => mountedOf(editor, options)?.host ?? null;
/** The window that shows an editor, which is another one inside of a frame. */
export const resolveWindow = (
  editor: Editor
): (Window & typeof globalThis) | null =>
  getEditableElement(editor)?.ownerDocument.defaultView ??
  [...mountsOf(editor)][0]?.host.ownerDocument.defaultView ??
  null;

/** Puts the caret back into an editor. False when it is not on the page. */
export function focusEditor(editor: Editor, options?: ViewChoice): boolean {
  const mounted = mountedOf(editor, options);
  mounted?.view.focus();
  return !!mounted;
}
/** Takes the caret out of an editor. */
export function blurEditor(editor: Editor): void {
  for (const mounted of mountsOf(editor)) {
    if (hasFocus(mounted)) mounted.host.blur();
  }
}
/** Whether a view of an editor has the caret. A field inside of a block has the focus for itself. */
export const isEditorFocused = (editor: Editor): boolean =>
  [...mountsOf(editor)].some(hasFocus);

/** Scrolls until a point shows, also when its block is not on the page yet. The focus of the selection when omitted. */
export function scrollEditorIntoView(
  editor: Editor,
  at?: Point
): Promise<boolean> {
  const { selection, doc } = editor;
  const [key] = selection?.kind === 'node' ? selection.keys : [];
  const target =
    at ??
    (selection?.kind === 'text'
      ? selection.range.focus
      : key && doc.node(key)?.at);
  const mounted = target && mountedOf(editor, { root: target.root });
  return mounted ? mounted.view.reveal(target) : Promise.resolve(false);
}
/** The element of a block or an inline element, or null when it is not on the page. */
export function resolveDOMNode(
  editor: Editor,
  key: NodeKey
): HTMLElement | null {
  const { pos, root } = editor.doc.node(key)?.at ?? {};
  const mounted = pos !== undefined && mountedOf(editor, { root });
  if (!mounted) return null;
  // The first place is inside of the element. One without content only has the place before it.
  for (const at of [pos + 1, pos]) {
    const [node, offset = 0] = mounted.view.toDOM(point(at, root)) ?? [];
    let hit = mounted.closest(node?.childNodes[offset] ?? node ?? null);
    while (hit && hit[0] !== key) hit = mounted.closest(hit[1].parentNode);
    if (hit) return hit[1];
  }
  return null;
}
const edgeOf = (box: DOMRect, isLeft: boolean) =>
  new DOMRect(isLeft ? box.left : box.right, box.top, 0, box.height);
/**
 * The box of a caret. Browsers have none in an empty line, WebKit has none at the end of a block that reads from the
 * right, and Firefox puts one after a line break on the line before it. There it comes from the text around it.
 */
function caretBox({ editor, root, view }: Mounted, pos: number) {
  const boxes = (from: number, to = pos) => view.rects(span(from, to, root));
  const block = textblockAt(editor.state, point(pos, root));
  const [node] = view.toDOM(point(pos, root)) ?? [];
  const el = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
  if (!block || !el) return boxes(pos)[0];
  const style = getComputedStyle(el);
  const text = innerText(editor.state, block);
  const at = pos - block.start;
  const isRtl = (from: number, to: number) =>
    (directionOf({ text: text.slice(from, to) }) ?? style.direction) === 'rtl';
  const isLineStart = text[at - 1] === '\n';
  if (!isLineStart) {
    const [box] = boxes(pos);
    if (box) return box;
    for (let index = at - 1; index >= 0; index -= 1) {
      const last = boxes(block.start + index).at(-1);
      if (last) return edgeOf(last, isRtl(index, at));
    }
  }
  const [next] = at < text.length ? boxes(pos, pos + 1) : [];
  if (next) return edgeOf(next, !isRtl(at, at + 1));
  const around = el.getBoundingClientRect();
  const above = isLineStart && boxes(pos - 1).at(-1);
  if (!above) return around;
  const px = (value: string) => Number.parseFloat(value) || 0;
  return new DOMRect(
    style.direction === 'rtl'
      ? around.right - px(style.paddingRight)
      : around.left + px(style.paddingLeft),
    above.top + (px(style.lineHeight) || above.height),
    0,
    above.height
  );
}
/** The box around a range on the screen, or that of a caret. Null when none of it is on the page. */
export function resolveRangeRect(editor: Editor, range?: Span): DOMRect | null {
  const { selection } = editor;
  const target =
    range ?? (selection?.kind === 'text' ? selection.range : undefined);
  const mounted = target && mountedOf(editor, { root: selectionRoot(target) });
  if (!mounted) return null;
  const { from, to } = ends(target);
  if (from === to) return caretBox(mounted, from) ?? null;
  const boxes = mounted.view.rects(target);
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  return new DOMRect(
    left,
    top,
    Math.max(...boxes.map((box) => box.right)) - left,
    Math.max(...boxes.map((box) => box.bottom)) - top
  );
}
/** The box of a caret. */
export const resolveCaretRect = (editor: Editor, at: Point): DOMRect | null =>
  resolveRangeRect(editor, span(at.pos, at.pos, at.root));
