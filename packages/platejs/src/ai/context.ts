import {
  type Block,
  blocksIn,
  chainAt,
  covered,
  type DocumentJSON,
  type Editor,
  type EditorState,
  ends,
  facet,
  gridFacet,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  runsIn,
  span,
  widthOf,
} from '../core';
import { cut, flat } from '../core/rewrite';
import { selectionRoot } from '../core/tree-selection';
import { isRootAllowed } from '../lens/write-check';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from './content';
import {
  blockAround,
  blockIn,
  isWritable,
  lockOf,
  markdownOf,
  type Target,
} from './shown';
import type { AITarget, AIVisibilityLens } from './types';
import { selectedIn, type View, viewOf } from './view';

export { LOCKED_BLOCK_PLACEHOLDER_TAG } from './content';

type Nodes = readonly NodeJSON[];

const MAIN = 'main';
const SUMMARY = 180;
const START = '<Selection>';
const END = '</Selection>';

const rootOf = ({ state }: View): string => {
  const [range] = covered(state);
  return (range && selectionRoot(range)) ?? MAIN;
};
/** Null when the lens hides the part of the document that the selection is in. */
function shownView(editor: Editor, lens: AIVisibilityLens): View | null {
  const view = viewOf(editor, lens);
  const root = rootOf(view);
  const { image } = view;
  return view.part(root) &&
    (!image || isRootAllowed(image.lens.definition, root, image.prepared))
    ? view
    : null;
}
/**
 * The document as a model may see it, with the pending suggestions that the lens lets in. Null when the lens hides the
 * part that the selection is in.
 */
export const resolveAIVisibleView = (
  editor: Editor,
  lens: AIVisibilityLens
): DocumentJSON | null => shownView(editor, lens)?.value ?? null;

// ---- Markdown

/** The lines of text in the parts that blocks keep their content in, such as the notes of a board. */
function partsIn(view: View, nodes: Nodes, seen = new Set<string>()): Nodes {
  return nodes.flatMap((node): Nodes => {
    if (!isElementNode(node)) return [];
    const { childRoots } = node;
    const names =
      childRoots && typeof childRoots === 'object'
        ? Object.values(childRoots)
        : [];
    const own = names.flatMap((name): Nodes => {
      if (typeof name !== 'string' || seen.has(name)) return [];
      seen.add(name);
      const shown = view.part(name)?.shown ?? [];
      return [...linesIn(shown), ...partsIn(view, shown, seen)];
    });
    return [...own, ...partsIn(view, node.children, seen)];
  });
}
const linesIn = (nodes: Nodes): Nodes =>
  nodes.flatMap((node): Nodes => {
    if (!isElementNode(node)) return [];
    if (node.children.some(isElementNode)) return linesIn(node.children);
    return flat(node).trim() ? [node] : [];
  });
/** Blocks as Markdown for a prompt. Those that say nothing on their own are read with their parts. */
function write(editor: Editor, view: View, nodes: Nodes): string {
  const own = markdownOf(editor, nodes);
  const text = own.trim() ? own : markdownOf(editor, partsIn(view, nodes));
  return text
    .replaceAll('&#x20;', ' ')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

// ---- the selection

/** The top-level blocks that a range touches. */
function topsIn(state: EditorState, range: ReturnType<typeof ends>): NodeKey[] {
  const { from, root, to } = range;
  if (from === to) {
    const [top] = state.doc.resolve(point(from, root));
    return top ? [top.key] : [];
  }
  const keys: NodeKey[] = [];
  let end = -1;
  for (const [key, { pos }, node] of state.doc.nodes(span(from, to, root))) {
    if (pos < end) continue;
    keys.push(key);
    end = pos + widthOf(state, node);
  }
  return keys;
}
/** The shown block for a stored one. Without an id it is the top-level block that it is or that it is in. */
function shownFor(view: View, key: NodeKey, root: string): Target | null {
  const id = view.state.doc.node(key)?.value.id;
  return typeof id === 'string'
    ? blockIn(view, id, root)
    : blockAround(view, key);
}
/** What the person has selected, as the view shows it. */
interface Picked {
  /** The shown top-level blocks, with new ones between them that are still suggestions. */
  readonly blocks: readonly Target[];
  /** Whether blocks between them are not selected. */
  readonly hasGap: boolean;
  /** The document with the suggestions that the view shows, and the selection in it. */
  readonly now: Place;
  /** The document without them. */
  readonly base: Place;
}
interface Place {
  readonly range: Readonly<{ from: number; to: number }>;
  readonly state: EditorState;
}
function pickedIn(view: View): Picked | null {
  const ranges = covered(view.state).map(ends);
  if (!ranges.length) return null;
  const root = rootOf(view);
  const tops = new Set(ranges.flatMap((range) => topsIn(view.state, range)));
  const whole = {
    from: Math.min(...ranges.map(({ from }) => from)),
    root: ranges[0].root,
    to: Math.max(...ranges.map(({ to }) => to)),
  };
  const hasGap =
    ranges.length > 1 && topsIn(view.state, whole).length !== tops.size;
  const found = [...tops].flatMap((key) => blockAround(view, key) ?? []);
  if (!found.length) return null;
  const names = view.part(root)?.names ?? [];
  const places = found.map(({ index }) => index);
  const blocks = hasGap
    ? found
    : names
        .slice(Math.min(...places), Math.max(...places) + 1)
        .flatMap((name) => blockIn(view, name, root) ?? []);

  const base = { range: whole, state: view.state };
  const projection = view.pending.size ? view.project() : null;
  if (!projection) return { base, blocks, hasGap, now: base };
  const pieces = projection
    .fromBase(span(whole.from, whole.to, whole.root))
    .pieces.map(ends);
  const range = pieces.length
    ? {
        from: Math.min(...pieces.map(({ from }) => from)),
        to: Math.max(...pieces.map(({ to }) => to)),
      }
    : { from: 0, to: 0 };
  const now = { range, state: { ...view.state, doc: projection.doc } };
  return { base, blocks, hasGap, now };
}
type Letters = Readonly<{ from: number; isAll: boolean; to: number }>;
/** Which letters of a block are selected in a document that has it. */
function lettersAt({ range, state }: Place, { key, root }: Target) {
  const found = key && state.doc.node(key);
  if (!found) return null;
  const { at, value } = found;
  const end = at.pos + widthOf(state, value);
  const offsetOf = (pos: number): number => {
    const to = Math.max(at.pos, Math.min(pos, end));
    let sum = 0;
    for (const { text } of runsIn(
      state.doc,
      span(at.pos, to, root === MAIN ? undefined : root)
    )) {
      sum += text.length;
    }
    return sum;
  };
  const [from, to] = [offsetOf(range.from), offsetOf(range.to)];
  return { from, isAll: from === 0 && to === flat(value).length, to };
}
/** Which letters of a shown block are selected. All of them when the lens shows other letters than the document has. */
function lettersIn({ base, now }: Picked, block: Target): Letters {
  // What is suggested at the edge of a block belongs to it when all of the block is selected.
  const letters = lettersAt(base, block)?.isAll ? null : lettersAt(now, block);
  return letters ?? { from: 0, isAll: true, to: flat(block.node).length };
}

/** Puts a sign in the text of a block. Between two texts it goes to the one that is selected. */
function putSign(
  node: NodeJSON,
  offset: number,
  sign: string,
  isStart: boolean
): NodeJSON {
  if (!isElementNode(node)) {
    const { text } = node;
    return {
      ...node,
      text: `${text.slice(0, offset)}${sign}${text.slice(offset)}`,
    };
  }
  let left = offset;
  const last = node.children.length - 1;
  const at = node.children.findIndex((child, i) => {
    const { length } = flat(child);
    if (i === last || (isStart ? left < length : left <= length)) return true;
    left -= length;
    return false;
  });
  return {
    ...node,
    children: node.children.map((child, i) =>
      i === at ? putSign(child, left, sign, isStart) : child
    ),
  };
}

/** The blocks with these ids as Markdown, as far as the lens shows them. */
export function serializeAIVisibleMarkdown(
  editor: Editor,
  blockIds: Iterable<string>,
  lens: AIVisibilityLens
): string {
  const view = shownView(editor, lens);
  if (!view) return '';
  const root = rootOf(view);
  const nodes = [...blockIds].flatMap(
    (id) => blockIn(view, id, root)?.node ?? []
  );
  return nodes.length ? write(editor, view, nodes) : '';
}

/**
 * What a question is about: the selected text when it is in one block, and else each block that the selection touches or
 * the one with the cursor.
 */
export function readAISelectionExcerpt(
  editor: Editor,
  lens: AIVisibilityLens
): Readonly<{ blockIds: readonly string[]; markdown: string }> {
  const view = shownView(editor, lens);
  if (!view) return { blockIds: [], markdown: '' };
  const { state } = view;
  const { selection } = state;
  const root = rootOf(view);
  const keys =
    selection?.kind === 'node'
      ? selection.keys
      : blocksIn(state).map(({ key }) => key);
  const range = rangeOf(selection);
  if (range && keys.length === 1) {
    const selected = selectedIn(view, root);
    const text = selected?.text.trim();
    if (selected && text) {
      return { blockIds: selected.blockIds, markdown: text };
    }
  }
  const blocks = new Map<string, Target>();
  for (const key of keys) {
    const block = shownFor(view, key, root);
    if (block) blocks.set(block.id, block);
  }
  const nodes = [...blocks.values()].map(({ node }) => node);
  return {
    blockIds: [...blocks.keys()],
    markdown: nodes.length ? write(editor, view, nodes) : '',
  };
}

/** The top-level blocks of the part that the selection is in, by their ids. */
export function visibleIds(
  editor: Editor,
  lens: AIVisibilityLens
): readonly string[] {
  const view = shownView(editor, lens);
  return view?.part(rootOf(view))?.names ?? [];
}
/** The block that new text goes under: the last one that is selected, or that of the document. It can be a locked one. */
export function targetBelow(
  editor: Editor,
  lens: AIVisibilityLens
): AITarget | null {
  const id =
    readAISelectionExcerpt(editor, lens).blockIds.at(-1) ??
    visibleIds(editor, lens).at(-1);
  if (id === undefined) return null;
  const view = viewOf(editor, lens);
  const root = rootOf(view);
  const block = blockIn(view, id, root);
  return {
    ...(root !== MAIN && { root }),
    ids: [id],
    kind: 'blocks',
    ...(block && lockOf(view, block) === 'self' && { locked: [id] }),
  };
}

/** The selection as Markdown. Without selected text it is the block with the cursor. */
export function serializeAISelectionMarkdown(
  editor: Editor,
  {
    includeSelectionMarkers = false,
    lens,
  }: Readonly<{
    /** Gives the whole blocks, with `<Selection>` around what is selected in them. */
    includeSelectionMarkers?: boolean;
    lens: AIVisibilityLens;
  }>
): string {
  const view = shownView(editor, lens);
  const picked = view && pickedIn(view);
  if (!view || !picked) return '';
  const { blocks } = picked;
  const { range } = picked.now;
  const isText = view.state.selection?.kind !== 'node' && range.from < range.to;
  const nodes = blocks.flatMap((block, i): Nodes => {
    const { node } = block;
    if (!isText) return [node];
    const { from, isAll, to } = lettersIn(picked, block);
    if (includeSelectionMarkers) {
      const closed =
        i === blocks.length - 1 ? putSign(node, to, END, false) : node;
      return [i === 0 ? putSign(closed, from, START, true) : closed];
    }
    if (isAll) return [node];
    const children = cut(node.children, from, to, true, true);
    return children.length ? [{ ...node, children }] : [];
  });
  const text = write(editor, view, nodes);
  return includeSelectionMarkers
    ? text.replace(/\\?<(\/?)Selection\\?>/g, '<$1Selection>')
    : text;
}

// ---- an edit of the selection

/** What a model needs to edit the selection, and where its answer goes. */
export interface AIEditContext {
  /** The selected cells of a table, each with its content. */
  readonly cells?: ReadonlyArray<Readonly<{ id: string; markdown: string }>>;
  /** What the locked blocks say. A model may read them and cannot change them. */
  readonly lockedContext: string;
  /** The content, with `<Locked ref="id" />` in the place of each block that has to stay. */
  readonly markdown: string;
  /** Null when nothing that is selected can be changed. */
  readonly target: AITarget | null;
}
const EMPTY: AIEditContext = { lockedContext: '', markdown: '', target: null };

/** The cells of a table, when more than one of them is selected. */
function cellsIn(editor: Editor, view: View): readonly Target[] | null {
  const { state } = view;
  const cells = facet(state, gridFacet)?.cells(state);
  if (!cells || cells.length < 2) return null;
  return cells.flatMap(({ anchor }) => {
    const id = chainAt(state, anchor).at(-1)?.node.id;
    const cell =
      typeof id === 'string' ? blockIn(view, id, rootOf(view)) : null;
    return cell && isWritable(editor, view, cell) ? [cell] : [];
  });
}
/** The one block of text that the selection is in, when an answer can go into it. */
function lineIn(editor: Editor, view: View): Target | null {
  const { state } = view;
  const range = rangeOf(state.selection);
  if (!range || ends(range).from === ends(range).to) return null;
  const [line, ...others]: readonly Block[] = blocksIn(state, range);
  const block = line && shownFor(view, line.key, rootOf(view));
  if (!block || others.length) return null;
  // Without an id a line inside of another block has no name that an answer could go to.
  const isNamed = typeof line.node.id === 'string' || block.key === line.key;
  return isNamed && isWritable(editor, view, block) ? block : null;
}

/** The selection for a model that edits it. The target goes to a draft as it is. */
export function serializeAIEditContext(
  editor: Editor,
  { lens }: Readonly<{ lens: AIVisibilityLens }>
): AIEditContext {
  const view = shownView(editor, lens);
  const picked = view && pickedIn(view);
  if (!view || !picked) return EMPTY;
  const { root } = picked.blocks[0];
  const part = root === MAIN ? {} : { root };
  const inside = cellsIn(editor, view);
  if (inside) {
    const cells = inside.map(({ id, node }) => ({
      id,
      markdown: write(editor, view, node.children),
    }));
    return {
      cells,
      lockedContext: '',
      markdown: write(
        editor,
        view,
        picked.blocks.map(({ node }) => node)
      ),
      target: cells.length
        ? { ...part, ids: cells.map(({ id }) => id), kind: 'cells' }
        : null,
    };
  }

  const line = lineIn(editor, view);
  if (line) {
    const letters = lettersIn(picked, line);
    const text = flat(line.node).slice(letters.from, letters.to);
    const from = letters.from + (text.length - text.trimStart().length);
    const to = letters.to - (text.length - text.trimEnd().length);
    const isInLocked = !picked.blocks.some((block) =>
      isWritable(editor, view, block)
    );
    // A line inside of a block goes alone, as the block around it, such as a table, is not selected.
    const isInside = line.key !== picked.blocks[0].key;
    if (from < to && (!letters.isAll || isInLocked || isInside)) {
      const children = cut(line.node.children, from, to);
      return {
        lockedContext: '',
        markdown: write(editor, view, [{ children, type: 'paragraph' }]),
        target: { ...part, from, id: line.id, kind: 'text', to },
      };
    }
  }

  const parts: string[] = [];
  const locked: string[] = [];
  const lines: string[] = [];
  let run: NodeJSON[] = [];
  const close = () => {
    const text = run.length ? write(editor, view, run) : '';
    if (text) parts.push(text);
    run = [];
  };
  for (const block of picked.blocks) {
    const { id, node } = block;
    if (isWritable(editor, view, block)) {
      run.push(node);
      continue;
    }
    close();
    locked.push(id);
    const tag = `<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${id}" />`;
    const text = write(editor, view, [node]).replaceAll(/\s+/g, ' ');
    parts.push(tag);
    lines.push(
      `${tag}: ${text.length > SUMMARY ? `${text.slice(0, SUMMARY)}…` : text}`
    );
  }
  close();
  const ids = picked.blocks.map(({ id }) => id);
  return {
    lockedContext: lines.join('\n'),
    markdown: parts.join('\n\n'),
    target:
      picked.hasGap || locked.length === ids.length
        ? null
        : { ...part, ids, kind: 'blocks', ...(locked.length && { locked }) },
  };
}

/** Whether something that is selected can be changed. */
export const hasEditableAISelection = (
  editor: Editor,
  options: Readonly<{ lens: AIVisibilityLens }>
): boolean => serializeAIEditContext(editor, options).target !== null;
