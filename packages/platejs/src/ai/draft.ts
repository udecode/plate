import {
  type Block,
  type EditorState,
  type ElementNode,
  isElementNode,
  isInline,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  openSpeculativeLane,
  replace,
  select,
  span,
  type Span,
  widthOf,
} from '../core';
import { joinLists, rebase, rewritePartial } from '../core/answer';
import { sameJson } from '../core/json';
import { textblocksIn } from '../core/read';
import { caretAt, cut, flat, rewriteContent } from '../core/rewrite';
import {
  cleanText,
  LOCKED_BLOCK_PLACEHOLDER_TAG,
  mediaRule,
  type Nodes,
  notFound,
  type Reader,
  readerOf,
  refuse,
  withoutMedia,
} from './content';
import { blockIn, lockIn, lockOf, type Target, topKeyOf } from './shown';
import type {
  AIAnswer,
  AIDraft,
  AIFinishOptions,
  AIRefusal,
  AITarget,
  AIWritten,
} from './types';
import { type View, viewOf } from './view';
import {
  isCell,
  land,
  LOST_MARK,
  type Owner,
  rewrite,
  type Writer,
} from './write';

const LOCKED = 'The block is locked.';
type Kept = Target & Readonly<{ key: NodeKey }>;
/** What an answer is for, as it was when the answer began. */
interface Aim {
  readonly kind: AITarget['kind'];
  readonly locked: readonly string[];
  /** The document that the blocks were read from. */
  readonly old: EditorState;
  readonly part: Readonly<{ from: number; to: number }> | null;
  readonly root: string | undefined;
  readonly targets: readonly Kept[];
}
/** Blocks of an answer, and the blocks that they take the place of. */
interface Section {
  readonly nodes: Nodes;
  readonly targets: readonly Kept[];
  /** The locked block next to it, for an answer where no block was. */
  readonly gap?: Readonly<{ beside: Kept; side: 'after' | 'before' }>;
}

const endOf = (state: EditorState, { at, node }: Pick<Block, 'at' | 'node'>) =>
  at + widthOf(state, node);
/** Whether blocks follow each other. What is hidden between them must not get lost. */
const isInRow = (
  state: EditorState,
  blocks: ReadonlyArray<Pick<Block, 'at' | 'node'>>
): boolean =>
  blocks.every(({ at }, i) => i === 0 || at === endOf(state, blocks[i - 1]));

function aimOf(view: View, where: AITarget): Aim | AIRefusal {
  const { kind, root } = where;
  const ids = kind === 'text' ? [where.id] : where.ids;
  const locked = (kind === 'blocks' && where.locked) || [];
  const isOrdered = sameJson(
    ids.filter((id) => locked.includes(id)),
    locked
  );
  if (!ids.length || new Set(ids).size !== ids.length || !isOrdered) {
    return refuse(
      'invalid',
      'Name each block once, and the locked ones in their order.'
    );
  }
  const targets: Kept[] = [];
  for (const id of ids) {
    const target = blockIn(view, id, root);
    if (!target) return notFound(id);
    const isKept = locked.includes(id);
    const key = target.key ?? (isKept ? topKeyOf(view, target) : null);
    if (!key) return refuse('denied', 'A part of the block is hidden.', id);
    const lock = lockOf(view, target);
    if (lock === 'around' || (lock && !isKept)) {
      return refuse('locked', LOCKED, id);
    }
    if (kind === 'cells' && !isCell(target)) {
      return refuse('invalid', 'This is no cell of a table.', id);
    }
    targets.push({ ...target, key });
  }
  const part = kind === 'text' ? { from: where.from, to: where.to } : null;
  if (
    part &&
    !(
      Number.isInteger(part.from) &&
      Number.isInteger(part.to) &&
      part.from >= 0 &&
      part.from <= part.to &&
      part.to <= flat(targets[0].node).length
    )
  ) {
    return refuse('invalid', 'The text has no such part.', ids[0]);
  }
  const pending = targets.find(({ key }) => view.idsAt(key).length > 0);
  const doc = view.docAt(pending?.key ?? null);
  const old = { ...view.state, doc };
  const blocks = targets.flatMap(({ key }) => {
    const found = doc.node(key);
    return found && isElementNode(found.value)
      ? [{ at: found.at.pos, node: found.value }]
      : [];
  });
  return kind !== 'blocks' || isInRow(old, blocks)
    ? { kind, locked, old, part, root, targets }
    : refuse('invalid', 'The blocks do not follow each other.');
}
/** Where the blocks are in the document without suggestions, for a preview. */
function placeOf(view: View, { root, targets }: Aim): Span {
  const { doc } = view.state;
  const places = targets.flatMap((target) => {
    const top = topKeyOf(view, target);
    return doc.node(target.key) ?? (top && doc.node(top)) ?? [];
  });
  const [first] = places;
  const last = places.at(-1);
  return first && last
    ? span(first.at.pos, last.at.pos + widthOf(view.state, last.value), root)
    : span(0, 0, root);
}

const isLine = (node: NodeJSON): node is ElementNode =>
  isElementNode(node) &&
  /^(?:paragraph|p)$/.test(node.type) &&
  node.listType === undefined &&
  node.children.every(isTextNode);
/** An answer without the empty lines that models end with. */
function trimEnd(nodes: Nodes): Nodes {
  const last = nodes.at(-1);
  if (!last || !isLine(last)) return nodes;
  if (/^[\s\u200B\uFEFF]*$/.test(flat(last))) {
    return trimEnd(nodes.slice(0, -1));
  }
  const run = last.children.at(-1);
  if (!run || !isTextNode(run) || !/[\r\n]$/.test(run.text)) return nodes;
  const text = run.text.trimEnd();
  const children = [
    ...last.children.slice(0, -1),
    ...(text ? [{ ...run, text }] : []),
  ];
  return trimEnd([...nodes.slice(0, -1), { ...last, children }]);
}

/** The blocks and their text, without what can mark a part of it. */
const outline = (nodes: Nodes): string =>
  nodes
    .map((node) =>
      isElementNode(node)
        ? `<${node.type}>${outline(node.children)}</>`
        : node.text.replace(/[*_~`]/g, '')
    )
    .join('');

/** Pairs the parts of an answer with the blocks between the locked ones. Null when a locked block is not in its place. */
function sectionsOf(
  parts: ReadonlyArray<Nodes | string>,
  { locked, targets }: Aim
): readonly Section[] | null {
  const refs = parts.filter((part) => typeof part === 'string');
  if (!sameJson(refs, locked)) return null;
  const sections: Section[] = [];
  let from = 0;
  let nodes: NodeJSON[] = [];
  const close = (to: number) => {
    const isLast = to === targets.length;
    sections.push({
      gap: {
        beside: targets[isLast ? to - 1 : to],
        side: isLast ? 'after' : 'before',
      },
      nodes,
      targets: targets.slice(from, to),
    });
    from = to + 1;
    nodes = [];
  };
  for (const part of parts) {
    if (typeof part !== 'string') nodes.push(...part);
    else close(targets.findIndex(({ id }) => id === part));
  }
  close(targets.length);
  return sections;
}

/** Reads an answer while it is written. */
function answerFor(owner: Owner, aim: Aim, reader: Reader) {
  const allow = mediaRule(
    owner.options,
    aim.targets.map(({ node }) => node)
  );
  const stream = reader.stream();
  let text = '';
  let shown: Nodes = [];
  let parts: ReadonlyArray<Nodes | string> = [];
  let refusal: AIRefusal | null = null;
  let isMediaGone = false;

  const clean = (nodes: Nodes): Nodes => {
    const kept = withoutMedia(nodes, allow);
    if (kept !== nodes) isMediaGone = true;
    return trimEnd(kept);
  };
  const read = (isDone: boolean): typeof parts | null => {
    if (
      aim.locked.length ||
      text.includes(`<${LOCKED_BLOCK_PLACEHOLDER_TAG}`)
    ) {
      const found = reader.parts(text);
      return (
        found &&
        found.map((part) => (typeof part === 'string' ? part : clean(part)))
      );
    }
    if (!isDone) {
      const nodes = stream.set(text);
      if (nodes) shown = nodes;
      return nodes && [clean(nodes)];
    }
    const nodes = stream.finish();
    // An answer that stops inside of bold text stays bold, as it was shown.
    const isSame = nodes && outline(nodes) === outline(shown);
    return nodes && [clean(isSame ? shown : nodes)];
  };
  const readCells = (answer: Readonly<Record<string, string>>): typeof parts =>
    aim.targets.flatMap(({ id }) =>
      Object.hasOwn(answer, id)
        ? [id, clean(reader.parse(cleanText(answer[id]).trim()) ?? [])]
        : []
    );
  return {
    /** The space around the answer, which Markdown drops and the words next to it need. */
    edges: () => [/^\s*/.exec(text)?.[0] ?? '', /\s*$/.exec(text)?.[0] ?? ''],
    nodes: (): Nodes =>
      parts.flatMap((part): Nodes => {
        if (typeof part !== 'string') return part;
        const target = aim.targets.find(({ id }) => id === part);
        return target && aim.kind !== 'cells' ? [target.node] : [];
      }),
    set(answer: AIAnswer, isDone: boolean): void {
      isMediaGone = false;
      refusal = null;
      if (typeof answer !== 'string') {
        const other = Object.keys(answer).find(
          (id) =>
            aim.kind !== 'cells' ||
            !aim.targets.some((target) => target.id === id)
        );
        if (other !== undefined) {
          refusal = refuse(
            'denied',
            'The answer is for a cell that nobody asked for.',
            other
          );
        }
        parts = readCells(answer);
      } else if (aim.kind === 'cells') {
        refusal = refuse(
          'invalid',
          'Give one answer for each cell, by its id.'
        );
      } else {
        text = cleanText(answer);
        // The last preview stays while a tag is half written.
        parts = read(false) ?? parts;
        if (isDone) parts = read(true) ?? parts;
      }
    },
    /** The whole answer, with what it takes the place of. Under its blocks it need not name the locked ones. */
    sections(isBelow: boolean): AIRefusal | readonly Section[] {
      if (refusal) return refusal;
      let sections: readonly Section[] | null;
      if (aim.kind === 'cells') {
        sections = parts.flatMap((nodes, i) =>
          typeof nodes === 'string'
            ? []
            : [
                {
                  nodes,
                  targets: aim.targets.filter(({ id }) => id === parts[i - 1]),
                },
              ]
        );
      } else {
        const final = read(true);
        parts = final ?? parts;
        const isPlain = final?.every((part) => typeof part !== 'string');
        sections =
          isBelow && isPlain
            ? [{ nodes: final.flat(), targets: aim.targets }]
            : final && sectionsOf(final, aim);
      }
      if (!sections) {
        return refuse(
          'invalid',
          `Each locked block stays, in its place, as <${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="id" /> on a line of its own.`
        );
      }
      const isEmpty = !sections.some(({ nodes }) => nodes.length);
      const isLost = sections.some(
        ({ nodes, targets }) => targets.length && !nodes.length
      );
      if (isMediaGone && isLost) {
        return refuse(
          'denied',
          'The answer is media that is not allowed here.'
        );
      }
      return isEmpty ? refuse('invalid', 'The answer is empty.') : sections;
    },
  };
}

/** Puts blocks in the place of a part of a text. The first and the last of them join what is around it. */
function splice(
  { tx }: Writer,
  block: Block,
  { from, to }: Readonly<{ from: number; to: number }>,
  answer: Nodes
): void {
  const { at, node, root } = block;
  const isText = (each: NodeJSON | undefined): each is ElementNode =>
    !!each &&
    isElementNode(each) &&
    !tx.state.schema.nodes[each.type]?.void &&
    each.children.every((child) => isInline(tx.state, child));
  const nodes = [...answer];
  const { id: _, ...props } = node;
  const before = cut(node.children, 0, from, true, false);
  const after = cut(node.children, to, flat(node).length, false, true);
  const [first] = nodes;
  if (isText(first)) {
    nodes[0] = { ...node, children: [...before, ...first.children] };
  } else if (from > 0) nodes.unshift({ ...node, children: before });
  const last = nodes.at(-1);
  if (isText(last)) {
    nodes[nodes.length - 1] = {
      ...last,
      children: [...last.children, ...after],
    };
  } else if (after.length) {
    nodes.push({ ...props, type: node.type, children: after });
  }
  rewriteContent(tx, nodes, span(at, endOf(tx.state, block), root));
}

/** Lands one section. When a person changed its block meanwhile, both changes stay. */
function put(
  writer: Writer,
  { old, part }: Aim,
  { gap, nodes, targets }: Section,
  reader: Reader,
  [lead, tail]: readonly string[]
): void {
  const { tx } = writer;
  if (!targets.length) {
    if (!nodes.length || !gap) return;
    const block = writer.find(gap.beside);
    const pos = gap.side === 'before' ? block.at : endOf(tx.state, block);
    replace(tx, pos, pos, block.root, joinLists(nodes, block.node));
    return;
  }
  const blocks = targets.map(writer.find);
  const [block] = blocks;
  const [target] = targets;
  const [reply] = nodes;
  const { root } = block;
  const end = endOf(tx.state, blocks.at(-1) ?? block);
  const other = targets.find(({ node }, i) => !sameJson(node, blocks[i].node));
  if (other) {
    const at = old.doc.node(target.key)?.at.pos;
    if (targets.length > 1 || nodes.length !== 1 || at === undefined) {
      writer.live(other);
    } else {
      writer.explain(LOST_MARK, target.id, () => {
        rebase(
          tx,
          old,
          target.node,
          at,
          root,
          reply as ElementNode,
          part ?? undefined,
          reader.roundTrip
        );
      });
    }
  } else if (!nodes.length) replace(tx, block.at, end, root, []);
  else if (!part) {
    const range = isCell(target)
      ? span(block.start, block.end, root)
      : span(block.at, end, root);
    rewrite(writer, target, range, nodes, reader, true);
  } else if (nodes.length > 1 || !isElementNode(reply)) {
    splice(writer, block, part, nodes);
  } else {
    const children = [
      ...(lead ? [{ text: lead }] : []),
      ...reply.children,
      ...(tail ? [{ text: tail }] : []),
    ];
    writer.explain(LOST_MARK, target.id, () => {
      rewritePartial(
        tx,
        block.node,
        block.at,
        root,
        part.from,
        part.to,
        { ...reply, children },
        reader.roundTrip
      );
    });
  }
}

/** Starts an answer that takes the place of blocks, of a part of a text or of what is in cells. */
export function draft(owner: Owner, where: AITarget): AIDraft | AIRefusal {
  const { editor, options: own } = owner;
  const view = viewOf(editor, owner.lens);
  const aim = aimOf(view, where);
  if ('ok' in aim) return aim;
  const reader = readerOf(editor);
  const answer = answerFor(owner, aim, reader);
  const lane = openSpeculativeLane<Nodes>(editor, {
    at: placeOf(view, aim),
    meta: { authorId: own.authorId, kind: 'ai-draft' },
    tail: [],
  });
  let status: 'discarded' | 'done' | 'streaming' = 'streaming';
  let written: AIWritten | undefined;

  const finish = (options: AIFinishOptions = {}): AIRefusal | AIWritten => {
    if (written) return written;
    if (status !== 'streaming') {
      return refuse('aborted', 'The draft was discarded.');
    }
    if (lane.snapshot().status !== 'active') {
      return refuse('stale', 'The block is not there anymore.');
    }
    const [only, ...more] = aim.targets;
    // Under an empty line means in its place.
    const isBelow =
      options.place === 'below' &&
      (more.length > 0 ||
        aim.locked.length > 0 ||
        !isLine(only.node) ||
        !!flat(only.node));
    const sections = answer.sections(isBelow);
    if ('ok' in sections) return sections;
    if (options.place === 'below' && aim.kind === 'cells') {
      return refuse('invalid', 'What is written for cells goes into them.');
    }
    const now = viewOf(editor, owner.lens);
    const targets: Kept[] = [];
    for (const target of aim.targets) {
      const here = blockIn(now, target.id, aim.root);
      if (!here || (here.key ?? topKeyOf(now, here)) !== target.key) {
        return refuse('stale', 'The block is not there anymore.', target.id);
      }
      targets.push({ ...target, index: here.index });
    }
    const last = targets.at(-1) ?? targets[0];
    const { delivery = own.access === 'edit' ? 'direct' : 'suggest' } = options;
    const result = land(
      owner,
      now,
      isBelow ? [last] : targets,
      (writer) => {
        const { tx } = writer;
        const { root, state } = { root: aim.root, state: tx.state };
        const blocks = targets.map(writer.find);
        for (const [i, { id, key }] of targets.entries()) {
          // Somebody can have locked it while the answer was written.
          const lock = lockIn(state.doc, key, blocks[i].node);
          const isKept = isBelow || aim.locked.includes(id);
          if (lock === 'around' || (lock && !isKept)) {
            writer.fail('locked', LOCKED, id);
          }
        }
        if (aim.kind === 'blocks' && !isInRow(state, blocks)) {
          writer.fail(
            'stale',
            'Something new is between the blocks. Read them again.'
          );
        }
        const [first] = blocks;
        const end = endOf(state, blocks.at(-1) ?? first);
        if (isBelow) {
          const nodes = sections.flatMap((section) => section.nodes);
          replace(tx, end, end, root, joinLists(nodes, last.node));
        } else {
          for (const section of sections) {
            put(writer, aim, section, reader, answer.edges());
          }
        }
        if (delivery !== 'direct') return;
        // The person sees what came in. All before and behind it has kept its size.
        const { part } = aim;
        const grown = tx.state.doc.size(root) - state.doc.size(root);
        if (part && !isBelow) {
          const { at, node } = first;
          const from = at + caretAt(state, node, part.from, 'before');
          const to = at + caretAt(state, node, part.to) + grown;
          select(tx, span(from, Math.max(from, to), root));
          return;
        }
        const texts = textblocksIn(
          tx.state,
          span(isBelow ? end : first.at, end + grown, root)
        );
        const [start] = texts;
        if (start) {
          const { end: to } = texts.at(-1) ?? start;
          select(tx, span(start.start, to, root));
        }
      },
      options,
      isBelow ? { key: last.key, side: 'after' } : undefined
    );
    if (result.ok) {
      written = result;
      status = 'done';
      lane.abort();
    }
    return result;
  };

  return {
    ok: true,
    discard() {
      if (status !== 'streaming') return;
      status = 'discarded';
      lane.abort();
    },
    finish,
    set(next, isDone = false) {
      if (status !== 'streaming') return;
      answer.set(next, isDone);
      lane.revise({ tail: answer.nodes() });
    },
    snapshot: () => ({
      nodes: status === 'discarded' ? [] : answer.nodes(),
      status: status === 'streaming' ? 'streaming' : 'done',
    }),
    subscribe: (listener) => lane.subscribe(() => listener()),
  };
}
