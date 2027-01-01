import { toHTML } from '../core/draw';
import type { Editor } from '../core/editor';
import type { DecorationSource, DOMPart } from '../core/facets';
import {
  cutRange,
  ends,
  isInline,
  isTextblock,
  point,
  span,
  textblockAt,
  widthOf,
} from '../core/read';
import {
  type EditorState,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Point,
  type Span,
} from '../core/types';
import { userColorOf } from '../sync/color';
import { userOf } from '../sync/writer';
import { authoredChange } from './changes';
import { deskOf } from './ledger';
import { partsOf } from './parts';
import { authoredView, KEY, partsShown, viewStoreOf } from './reading';
import { authoredThreadRange, authoredThreads } from './threads';
import type { AuthoredChange, AuthoredPart } from './types';

/** A part of a block, with the block. */
type Drawn = readonly [NodeKey, DOMPart];
type Attrs = Readonly<Record<string, string>>;

/** Attributes by which a theme colors a suggestion and an app finds it on the page. */
export function suggestionAttributes(
  editor: Editor,
  { id, author }: Pick<AuthoredChange, 'id' | 'author'>,
  kind: AuthoredPart['kind']
): Attrs {
  const userId = userOf(editor.userId);
  return {
    'data-suggestion': id,
    'data-suggestion-kind': kind,
    'data-suggestion-author': author,
    'data-suggestion-color': `${userColorOf(author, { self: userId })}`,
    ...(authoredView(editor).activeId === id && {
      'data-suggestion-active': '',
    }),
  };
}

const plainTextOf = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) =>
      isElementNode(node) ? plainTextOf(node.children) : node.text
    )
    .join('');

const hasInlineElementWithText = (
  state: EditorState,
  nodes: readonly NodeJSON[],
  type: string,
  text: string
): boolean =>
  nodes.some((node) => {
    if (!isElementNode(node)) return false;
    if (
      state.schema.nodes[node.type]?.inline &&
      node.type === type &&
      plainTextOf(node.children) === text
    ) {
      return true;
    }
    return hasInlineElementWithText(state, node.children, type, text);
  });

function* mark(
  state: EditorState,
  range: Span,
  tag: string,
  attrs: Attrs
): Generator<Drawn> {
  const spec = { tag, attrs };
  for (const [key, from, to] of cutRange(state, range)) {
    yield [key, { kind: 'mark', from, to, spec }];
  }
}
/** Text and whole elements of a range in the part of the document that is on the page. */
function* cover(
  state: EditorState,
  range: Span,
  visible: readonly Span[],
  tag: string,
  attrs: Attrs,
  unwrap?: (node: NodeJSON) => boolean
): Generator<Drawn> {
  const { from, to, root } = ends(range);
  let done = from;
  for (const each of visible) {
    const near = ends(each);
    const [low, high] = [Math.max(from, near.from), Math.min(to, near.to)];
    if (near.root !== root || low >= high) continue;
    for (const [key, { pos }, node] of state.doc.nodes(span(low, high, root))) {
      if (pos < done && pos + widthOf(state, node) <= done) continue;
      const end = pos + widthOf(state, node);
      if (!isElementNode(node)) {
        const text = span(Math.max(pos, from), Math.min(end, to), root);
        yield* mark(state, text, tag, attrs);
      } else if (pos >= from && end <= to) {
        const nodeAttrs = unwrap?.(node)
          ? { ...attrs, 'data-suggestion-kind': 'unwrap' }
          : attrs;
        yield [key, { kind: 'node', attrs: nodeAttrs }];
        done = end;
      }
    }
  }
}
/** Whether content is only the end of one block and the start of the next. */
const isBreak = (state: EditorState, nodes: readonly NodeJSON[]): boolean =>
  nodes.every(
    (node) =>
      isElementNode(node) &&
      !state.schema.nodes[node.type]?.void &&
      isBreak(state, node.children)
  );

const TAGS = { insert: 'ins', delete: 'del', format: 'span', move: 'span' };
const SEPARATOR = ':';
const isNear = (range: Span, visible: readonly Span[]) => {
  const { from, to, root } = ends(range);
  return visible.some((each) => {
    const near = ends(each);
    return near.root === root && from <= near.to && to >= near.from;
  });
};

/** A widget in a line, or for a place between blocks one next to the top block that holds it. */
function* widgetAt(
  state: EditorState,
  at: Point,
  key: string
): Generator<Drawn> {
  const line = textblockAt(state, at);
  if (line) yield [line.key, { kind: 'widget', at: at.pos - line.start, key }];
  if (line) return;
  const end = Number(at.pos === state.doc.size(at.root));
  const from = at.pos - end;
  const row = state.doc
    .blocks(span(from, from + 1, at.root))
    .find(({ pos, size }) => pos <= from && from < pos + size);
  if (row) yield [row.key, { kind: 'widget', at: end, key, block: true }];
}

function* drawParts(
  editor: Editor,
  state: EditorState,
  visible: readonly Span[]
): Generator<Drawn> {
  const { mode } = authoredView(editor);
  if (mode === 'accepted' || mode === 'original') return;
  const projected = partsShown(editor);
  const side = projected ? 'shown' : 'base';
  /** What is not in the text that the view shows, and has to be drawn next to it. */
  const absent = projected ? 'delete' : 'insert';
  for (const [id, parts] of projected ?? partsOf(deskOf(editor)).read()) {
    const change = authoredChange(editor, id);
    if (!change || (mode === 'active' && !projected)) continue;
    for (const [index, part] of parts.entries()) {
      const range = part[side];
      if (!isNear(range, visible)) continue;
      const { anchor } = range;
      const fromPos = ends(range).from;
      let widgetPos = fromPos;
      if (
        part.kind === absent &&
        absent === 'insert' &&
        (
          editor.plugins.options.get(KEY) as
            | Readonly<{ insertAfterDelete?: boolean }>
            | undefined
        )?.insertAfterDelete === true
      ) {
        for (const sibling of parts) {
          if (sibling.kind !== 'delete') continue;
          const sibEnds = ends(sibling[side]);
          if (
            sibEnds.root === anchor.root &&
            sibEnds.from === fromPos &&
            sibEnds.to > widgetPos
          ) {
            widgetPos = sibEnds.to;
          }
        }
      }
      const at = point(widgetPos, anchor.root);
      const isPlace =
        part.kind === absent ||
        (part.node === null && isBreak(state, part.content.value.children));
      if (isPlace) {
        // The key changes with the content, so that a component draws it again.
        const key = [KEY, side, index, change.edits.at(-1), id].join(SEPARATOR);
        yield* widgetAt(state, at, key);
      } else {
        let attrs = suggestionAttributes(editor, change, part.kind);
        if (part.kind === 'format' && part.node !== null) {
          const baseNode = state.doc.node(part.node)?.value;
          const nextNode = part.content.value.children[0];
          const beforeUrl =
            baseNode &&
            isElementNode(baseNode) &&
            typeof baseNode.url === 'string'
              ? baseNode.url
              : null;
          const afterUrl =
            nextNode &&
            isElementNode(nextNode) &&
            typeof nextNode.url === 'string'
              ? nextNode.url
              : null;
          if (
            beforeUrl !== null &&
            afterUrl !== null &&
            beforeUrl !== afterUrl
          ) {
            attrs = {
              ...attrs,
              'data-editor-authored-url-after': afterUrl,
              'data-editor-authored-url-before': beforeUrl,
              title: `${beforeUrl} → ${afterUrl}`,
            };
          }
        }
        const unwrapCheck =
          part.kind === 'delete'
            ? (node: NodeJSON): boolean => {
                if (
                  !isElementNode(node) ||
                  !state.schema.nodes[node.type]?.inline
                ) {
                  return false;
                }
                const deletedText = plainTextOf(node.children);
                if (!deletedText) return false;
                return parts.some((sibling) => {
                  if (sibling.kind !== 'insert') return false;
                  const sibNodes = sibling.content.value.children;
                  return (
                    plainTextOf(sibNodes).includes(deletedText) &&
                    !hasInlineElementWithText(
                      state,
                      sibNodes,
                      node.type,
                      deletedText
                    )
                  );
                });
              }
            : undefined;
        if (part.node !== null) {
          const baseNode = state.doc.node(part.node)?.value;
          const nodeAttrs =
            baseNode && unwrapCheck?.(baseNode)
              ? { ...attrs, 'data-suggestion-kind': 'unwrap' }
              : attrs;
          yield [part.node, { kind: 'node', attrs: nodeAttrs }];
        } else {
          yield* cover(
            state,
            range,
            visible,
            TAGS[part.kind],
            attrs,
            unwrapCheck
          );
        }
      }
    }
  }
}
function* drawThreads(
  editor: Editor,
  state: EditorState,
  visible: readonly Span[]
): Generator<Drawn> {
  for (const { id } of authoredThreads(editor, { resolved: false })) {
    const range = authoredThreadRange(editor, id);
    if (range) {
      yield* cover(state, range, visible, 'span', { 'data-thread': id });
    }
  }
}
export const suggestions: DecorationSource = {
  pluginKey: KEY,
  *nodes(state, { editor, visible }) {
    yield* drawThreads(editor, state, visible);
    yield* drawParts(editor, state, visible);
  },
  observe: ({ editor, refresh }) =>
    viewStoreOf(editor).subscribe(() => refresh([])),
};

/** What a widget stands for: content that a suggestion adds or removes and that is not in the text of the view. */
export interface AuthoredWidget {
  readonly change: AuthoredChange;
  readonly part: AuthoredPart;
  /** The content as HTML. It is empty when the suggestion only splits a block or joins two. */
  readonly html: string;
}
/** Blocks that go into a line of text lose their elements, and a sign stands for the break between two. */
const BREAK = '<span data-suggestion-break="">\u00B6</span>';
function htmlOf(
  editor: Editor,
  change: AuthoredChange,
  part: AuthoredPart,
  place: Point
): string {
  const { state } = editor;
  const { children } = part.content.value;
  if (part.node === null && isBreak(state, children)) return BREAK;
  if (!textblockAt(state, place)) return toHTML(state, children);
  const inlineNodes = children.flatMap((node) =>
    isElementNode(node) && isTextblock(state, node.type)
      ? node.children
      : [node]
  );
  const isWrappedInline = (node: NodeJSON): boolean =>
    part.kind === 'insert' &&
    isElementNode(node) &&
    !!state.schema.nodes[node.type]?.inline &&
    plainTextOf(node.children).length > 0 &&
    change.parts.some(
      (sibling) =>
        sibling.kind === 'delete' &&
        plainTextOf(sibling.content.value.children).includes(
          plainTextOf(node.children)
        ) &&
        !hasInlineElementWithText(
          state,
          sibling.content.value.children,
          node.type,
          plainTextOf(node.children)
        )
    );
  const renderNode = (node: NodeJSON): string => {
    const raw = toHTML(state, [node]);
    if (!isWrappedInline(node)) return raw;
    return raw.replace(
      /^<([a-zA-Z0-9-]+)/,
      '<$1 data-editor-node="element" data-editor-inline="true" data-suggestion-kind="wrap"'
    );
  };
  return inlineNodes
    .map(renderNode)
    .join(children.every((node) => isInline(state, node)) ? '' : BREAK);
}
/** Reads the key of a widget. Null when its suggestion is gone. */
export function authoredWidget(
  editor: Editor,
  key: string
): AuthoredWidget | null {
  const [name, side, index] = key.split(SEPARATOR, 3);
  // An id can have the separator in it, and so can the name of an edit before it.
  const change = [...key.matchAll(/:/g)]
    .map(({ index: at }) => authoredChange(editor, key.slice(at + 1)))
    .find((each) => each !== null);
  if (name !== KEY || !change) return null;
  const parts =
    side === 'shown' ? partsShown(editor)?.get(change.id) : change.parts;
  const part = parts?.[Number(index)];
  if (!part) return null;
  const range = 'shown' in part && side === 'shown' ? part.shown : part.base;
  const html = htmlOf(editor, change, part, (range as Span).anchor);
  return { change, part, html };
}
