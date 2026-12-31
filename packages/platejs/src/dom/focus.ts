import type { Editor } from '../core/editor';
import { type MountedHost, mountedRegistry } from '../core/mounted';
import { ends, point, span, textblockAt } from '../core/read';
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
const caretOf = ({ doc, selection }: Editor): Point | undefined => {
  if (selection?.kind === 'text') return selection.range.focus;
  const [key] = selection?.kind === 'node' ? selection.keys : [];
  return key && doc.node(key)?.at;
};
/**
 * The view of a root. The one with the focus comes first, then the last one that draws the caret, since a view can leave
 * out most of the document, then the one that was mounted last.
 */
export function mountedOf(
  editor: Editor,
  { root }: ViewChoice = {}
): Mounted | null {
  const views = [...mountsOf(editor)].filter((each) => each.root === root);
  const at = views.length > 1 ? caretOf(editor) : undefined;
  return (
    views.find(hasFocus) ??
    (at && views.findLast(({ view }) => view.toDOM(at))) ??
    views.at(-1) ??
    null
  );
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
  const target = at ?? caretOf(editor);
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
 * The box of a caret. Browsers have none in an empty block, WebKit has none at the end of a block that reads from the
 * right, and Firefox puts one after a line break on the line before it. There it comes from the page around it.
 * `isWhole` also counts what a scroller hides of it.
 */
export function caretBox(
  { editor, host, root, view }: Mounted,
  pos: number,
  isWhole = false
): DOMRect | undefined {
  const at = point(pos, root);
  const [own] = view.rects(span(pos, pos, root));
  const block = textblockAt(editor.state, at);
  const [node, offset = 0] = view.toDOM(at) ?? [];
  const el = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
  if (!block || !node || !el) return own;
  const boxesOf = (...[from, start, to, end]: [Node, number, Node, number]) => {
    const range = host.ownerDocument.createRange();
    range.setStart(from, start);
    range.setEnd(to, end);
    return [...range.getClientRects()];
  };
  const boxes = (from: number, to = pos): readonly DOMRect[] => {
    if (!isWhole) return view.rects(span(from, to, root));
    const start = view.toDOM(point(from, root));
    const end = view.toDOM(point(to, root, -1));
    return start && end ? boxesOf(...start, ...end) : [];
  };
  const isRtl = getComputedStyle(el).direction === 'rtl';
  // Something always follows a line break on the page, if only another one that keeps the last line open.
  const isLineStart = (node as Partial<Text>).data?.[offset - 1] === '\n';
  const next = isLineStart
    ? boxesOf(node, offset, node, offset + 1)[0]
    : pos < block.end && boxes(pos, pos + 1)[0];
  // The last letter, or what is before the end of a link.
  const last =
    boxes(Math.max(pos - 1, block.start)).at(-1) ?? boxes(block.start).at(-1);
  return (
    (!isLineStart && (boxes(pos)[0] ?? (last && edgeOf(last, isRtl)))) ||
    (next && edgeOf(next, !isRtl)) ||
    el.getBoundingClientRect()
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
