// What lint and other diagnostics share: places in the text of a block, the order of findings, and how a view shows them.
import {
  type Block,
  cutRange,
  type DecorationSource,
  type DOMPart,
  draw,
  type Editor,
  type EditorState,
  type ends,
  type HighlightPart,
  isElementNode,
  isInline,
  type NodeJSON,
  type NodeKey,
  span,
  type Span,
  type ViewId,
  widthOf,
} from '../../core';
import { isSame } from '../../core/lanes';
import { recall } from '../../core/recall';
import type { DiagnosticSeverity } from './types';

export const isPromiseLike = <T>(value: unknown): value is PromiseLike<T> =>
  typeof (value as PromiseLike<T> | null | undefined)?.then === 'function';
export const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));
/** Leaves out what is undefined, so that a record has only the fields that somebody gave it. */
export const given = <T extends object>(fields: T): T =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as T;

type Edges = ReturnType<typeof ends>;
const rootOf = ({ root }: Edges) => (root === 'main' ? '' : (root ?? ''));
/** Document order, one root after another. */
export const compareEdges = (a: Edges, b: Edges): number =>
  rootOf(a).localeCompare(rootOf(b)) || a.from - b.from || a.to - b.to;
/** Whether two ranges share a place. An edge is one. */
export const isTouching = (a: Edges, b: Edges): boolean =>
  rootOf(a) === rootOf(b) && a.from <= b.to && b.from <= a.to;
/**
 * The index of the range to go to from a selection, round the ends. `isOpen` also takes the one that starts where the
 * selection does.
 */
export function neighborOf(
  all: readonly Edges[],
  at: Edges | null,
  delta: -1 | 1,
  isOpen = false
): number {
  const edge = delta > 0 ? 0 : all.length - 1;
  if (!at) return edge;
  const exact = all.findIndex((each) => !compareEdges(each, at));
  if (exact !== -1) return (exact + delta + all.length) % all.length;
  const start = { ...at, to: 0 };
  const isPast = (each: Edges) => {
    const by = compareEdges({ ...each, to: 0 }, start);
    return delta < 0 ? by < 0 : by > 0 || (isOpen && !by);
  };
  const next = delta > 0 ? all.findIndex(isPast) : all.findLastIndex(isPast);
  return next === -1 ? edge : next;
}

/** Whether two offsets have text between them. */
export const isInText = (text: string, start: number, end: number): boolean =>
  Number.isInteger(start) &&
  Number.isInteger(end) &&
  start >= 0 &&
  start < end &&
  end <= text.length;
/** The text of a block as rules and analyzers read it, and the way back to the document. */
export interface Projection {
  readonly block: Block;
  /** The range of a part of the text, or null for offsets that are not in it or that have an inline void between them. */
  readonly spanOf: (start: number, end: number) => Span | null;
  readonly text: string;
}
/** Reads a block through its inline elements. What holds no text of the block, such as a mention, is one U+FFFC. */
export function project(state: EditorState, block: Block): Projection {
  const runs: Array<
    Readonly<{ start: number; end: number; pos: number | null }>
  > = [];
  let text = '';
  const read = (nodes: readonly NodeJSON[], from: number) => {
    let pos = from;
    for (const node of nodes) {
      const isText = !isElementNode(node);
      if (
        isText ||
        !isInline(state, node) ||
        state.schema.nodes[node.type]?.void
      ) {
        const start = text.length;
        text += isText ? node.text : '\uFFFC';
        runs.push({ start, end: text.length, pos: isText ? pos : null });
      } else read(node.children, pos + 1);
      pos += widthOf(state, node);
    }
  };
  read(block.node.children, block.start);
  return {
    block,
    spanOf: (start, end) => {
      if (!isInText(text, start, end)) return null;
      let from: number | undefined;
      let to = 0;
      for (const run of runs) {
        if (run.start >= end) break;
        if (run.end <= start) continue;
        if (run.pos === null) return null;
        from ??= run.pos + start - run.start;
        to = run.pos + Math.min(end, run.end) - run.start;
      }
      return from === undefined ? null : span(from, to, block.root);
    },
    text,
  };
}

/** A finding as a view shows it. */
interface Finding {
  readonly attrs: Readonly<Record<string, string | undefined>>;
  readonly id: string;
  readonly range: Span;
  readonly severity: DiagnosticSeverity;
}
type Lights = Map<NodeJSON, Readonly<{ key: NodeKey; parts: HighlightPart[] }>>;
const channelOf = (severity: DiagnosticSeverity) =>
  `lint-${severity === 'hint' ? 'info' : severity}` as const;
/** Colors the text of findings. An element with the attributes of each one is there too, for what looks for it on the page. */
export function showFindings({
  pluginKey,
  read,
  subscribe,
  versionOf,
}: Readonly<{
  pluginKey: string;
  read: (editor: Editor) => Iterable<Finding>;
  subscribe: (editor: Editor, listener: () => void) => (() => void) | void;
  /** Something else whenever `read` would find something else. */
  versionOf: (editor: Editor) => unknown;
}>): DecorationSource {
  const editors = new WeakMap<ViewId, Editor>();
  const known = new WeakMap<
    Editor,
    Readonly<{
      lights: Lights;
      marks: ReadonlyArray<readonly [NodeKey, DOMPart]>;
      doc: EditorState['doc'];
      version: unknown;
    }>
  >();
  const shownIn = (editor: Editor) => {
    const { doc } = editor.state;
    const version = versionOf(editor);
    const was = known.get(editor);
    if (was?.doc === doc && was.version === version) return was;
    const lights: Lights = new Map();
    const marks: Array<readonly [NodeKey, DOMPart]> = [];
    for (const { attrs, id, range, severity } of read(editor)) {
      const spec = draw({ attrs, tag: 'span' });
      const look = {
        kind: 'highlight',
        channel: channelOf(severity),
        key: id,
        print: false,
      } as const;
      for (const [key, from, to] of cutRange(editor.state, range)) {
        marks.push([key, { kind: 'mark', from, to, spec }]);
        const node = doc.node(key)?.value;
        if (!node) continue;
        recall(lights, node, () => ({ key, parts: [] })).parts.push({
          ...look,
          from,
          to,
        });
      }
    }
    const now = { doc, lights, marks, version };
    known.set(editor, now);
    return now;
  };
  return {
    pluginKey,
    isPaint: true,
    block(node, { id }) {
      const editor = editors.get(id);
      return (editor && shownIn(editor).lights.get(node)?.parts) ?? [];
    },
    nodes: (_, { editor }) => shownIn(editor).marks,
    observe({ editor, id, refresh }) {
      editors.set(id, editor);
      let { lights } = shownIn(editor);
      return subscribe(editor, () => {
        const was = lights;
        ({ lights } = shownIn(editor));
        const now = lights;
        const partsIn = (all: Lights, node: NodeJSON) =>
          all.get(node)?.parts ?? [];
        refresh(
          [...was, ...now].flatMap(([node, { key }]) =>
            isSame(partsIn(was, node), partsIn(now, node)) ? [] : key
          )
        );
      });
    },
  };
}
