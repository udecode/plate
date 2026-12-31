import {
  type Block,
  type Change,
  type Confine,
  type Doc,
  type Editor,
  type EditorState,
  type ElementNode,
  elementOf,
  ends,
  facet,
  insertBlocks,
  isElementNode,
  isInline,
  type Json,
  type NodeJSON,
  type NodeKey,
  replace,
  sessionOf,
  span,
  type Span,
  type Step,
  suggestionFacet,
  type Transaction,
  widthOf,
} from '../core';
import { joinLists, rewriteBlocks } from '../core/answer';
import { sameJson } from '../core/json';
import { flat, patchText, rewriteContent } from '../core/rewrite';
import type { EditorLens } from '../lens';
import {
  buildBlock,
  checkMedia,
  cleanText,
  mediaRule,
  type Nodes,
  notFound,
  type Reader,
  readerOf,
  refuse,
  repairBreaks,
} from './content';
import { type Gap, hold } from './overlay';
import {
  blockIn,
  isReadOnly,
  lensOf,
  lockOf,
  markdownOf,
  type Target,
  topKeyOf,
} from './shown';
import type {
  AIBlock,
  AIEdit,
  AIRefusal,
  AIWriteOptions,
  AIWritten,
  EditorAIOptions,
} from './types';
import { dataIn, describe, type Reading, type View, viewOf } from './view';

/** An agent of an editor. */
export interface Owner extends Reading {
  readonly editor: Editor;
  /** What else each suggestion says, for the plugin that finds it by that. */
  readonly note?: Readonly<Record<string, Json>>;
  readonly options: EditorAIOptions;
}
/** One write, while it is made. */
export interface Writer {
  readonly tx: Transaction;
  /** The block as the document has it now. Refused when it is not as it was read. */
  readonly live: (target: Target) => Block;
  /** The block, however it reads now. */
  readonly find: (target: Target) => Block;
  readonly fail: (
    code: AIRefusal['code'],
    reason: string,
    blockId?: string
  ) => never;
  /** Runs a step that refuses on its own, and says why. */
  readonly explain: <T>(reason: string, blockId: string, run: () => T) => T;
}

const MAX_BLOCKS = 200;
export const LOST_MARK =
  'The changed text has a format that Markdown cannot write. Change it with mode "text", which keeps the format.';
const REASONS: Readonly<Record<AIRefusal['code'], string>> = {
  aborted: 'It was stopped.',
  denied: 'The document does not allow this edit.',
  invalid: 'This content does not fit there.',
  limit: 'This is more than one edit may change.',
  locked: 'The block is locked.',
  not_found: 'The block is not there.',
  stale: 'The block has changed since it was read. Read it again.',
  unchanged: 'The edit changes nothing.',
};
const isCode = (code: string): code is AIRefusal['code'] =>
  Object.hasOwn(REASONS, code);
/** What the code of a refused transaction means to an agent. */
function codeOf(code: string): AIRefusal['code'] {
  if (isCode(code)) return code;
  if (/(?:^|-)locked(?::|$)/.test(code)) return 'locked';
  if (code.startsWith('stale')) return 'stale';
  return /^(?:bad|duplicate|empty|illegal|invalid|malformed|missing|text-outside|unbalanced|unknown)-|^(?:conflict|malformed|position)$/.test(
    code
  )
    ? 'invalid'
    : 'denied';
}

const encoder = new TextEncoder();
const sizeOf = (text: string): number => encoder.encode(text).length;
const sizeOfProps = (props: object): number =>
  Object.entries(props).reduce(
    (sum, [name, value]) =>
      sum +
      sizeOf(name) +
      sizeOf(typeof value === 'string' ? value : (JSON.stringify(value) ?? '')),
    0
  );
const sizeOfNodes = (nodes: Nodes): number =>
  nodes.reduce((sum, { children, text, ...props }) => {
    const own = typeof text === 'string' ? sizeOf(text) : 0;
    return sum + sizeOfProps(props) + own + sizeOfNodes(children ?? []);
  }, 0);

/** Counts what a transaction does, and refuses what no agent may do. */
function track(
  tx: Transaction,
  { limits = {} }: EditorAIOptions,
  lens: EditorLens | null,
  fail: Writer['fail'],
  targets: ReadonlySet<NodeKey | null>
) {
  const steps: Step[] = [];
  const inverse: Step[] = [];
  const touched = new Set(targets);
  const prepare = lens?.prepareInsert;
  let blocks = targets.size;
  let inserted = 0;
  let deleted = 0;
  const isBlock = (node: NodeJSON): node is ElementNode =>
    isElementNode(node) && !isInline(tx.state, node);
  const isKnown = ({ id }: ElementNode): boolean =>
    typeof id === 'string' && tx.start.doc.byId(id) !== null;
  const arrive = (nodes: Nodes): void => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (!Object.hasOwn(tx.state.schema.nodes, node.type)) {
        fail('invalid', `There are no blocks of type "${node.type}" here.`);
      }
      if (isBlock(node) && !isKnown(node)) blocks += 1;
      arrive(node.children);
    }
  };
  const leave = (doc: Doc, step: Extract<Step, { kind: 'replace' }>): Nodes => {
    const { from, to } = ends(step.range);
    if (from === to) return [];
    const removed = doc.slice(step.range).value.children;
    if (removed.some(isBlock)) {
      for (const [key, , node] of doc.nodes(step.range)) {
        if (!isBlock(node) || touched.has(key) || !tx.start.doc.node(key)) {
          continue;
        }
        touched.add(key);
        blocks += 1;
      }
    }
    return removed;
  };
  const step = (raw: Step): void => {
    const { doc } = tx.state;
    let next = raw;
    if (raw.kind === 'replace') {
      const { insert, range } = raw;
      const { from, root, to } = ends(range);
      let { children } = insert.value;
      if (
        prepare &&
        children.some(isBlock) &&
        doc.resolve(range.anchor).length <= (lens?.blockParent ? 1 : 0)
      ) {
        children = children.map((node) =>
          isBlock(node) && !isKnown(node) ? prepare(node) : node
        );
        const value = { ...insert.value, children };
        next = { ...raw, insert: { ...insert, value } };
      }
      arrive(children);
      inserted += sizeOfNodes(children);
      deleted += sizeOfNodes(leave(doc, raw));
      const size = doc.size(root);
      tx.step(next);
      // How much came in, which is all that the check of a lens asks of an inverse.
      inverse.unshift({
        ...raw,
        insert: doc.slice(range),
        range: span(from, to + tx.state.doc.size(root) - size, root),
      });
    } else {
      if (raw.kind === 'props') {
        inserted += sizeOfProps(raw.set);
        const { pos, root } = raw.at;
        for (const [, at, node] of doc.nodes(span(pos, pos + 1, root))) {
          if (at.pos !== pos) continue;
          for (const key of [...Object.keys(raw.set), ...raw.unset]) {
            if (Object.hasOwn(node, key)) {
              deleted += sizeOfProps({ [key]: Reflect.get(node, key) });
            }
          }
          break;
        }
      } else if (raw.kind === 'mark') {
        inserted += sizeOfProps(raw.add);
        deleted += sizeOfProps(raw.rem);
      }
      tx.step(raw);
      inverse.unshift(raw);
    }
    steps.push(next);
    if (
      blocks > (limits.blocks ?? MAX_BLOCKS) ||
      inserted > (limits.insertedBytes ?? Number.POSITIVE_INFINITY) ||
      deleted > (limits.deletedBytes ?? Number.POSITIVE_INFINITY)
    ) {
      fail('limit', REASONS.limit);
    }
  };
  const tracked: Transaction = {
    ...tx,
    get state() {
      return tx.state;
    },
    step,
  };
  return { inverse, steps, tracked };
}

/** Whether a lens lets in what a transaction did. */
const isAdmitted = (
  { userId }: Editor,
  lens: EditorLens,
  { start, state }: Transaction,
  { inverse, steps }: Pick<Change, 'inverse' | 'steps'>,
  origin: Change['origin']
): boolean =>
  lens.checkWrite(start, state, {
    actor: userId ?? '',
    effects: [],
    id: 'ai',
    inverse,
    origin,
    steps,
    tags: [],
  }).allow;
/** Holds what a tool writes to the lens of its agent. */
export const confineTo =
  ({ editor, lens: option, options }: Owner): Confine =>
  (run) =>
  (tx) => {
    const lens = lensOf(editor, option);
    if (!lens) return run(tx);
    const fail = () => tx.refuse('lens-write-denied');
    if (isReadOnly(lens)) fail();
    const { tracked, ...own } = track(tx, options, lens, fail, new Set());
    const value = run(tracked);
    if (!isAdmitted(editor, lens, tx, own, 'user')) fail();
    return value;
  };

/** The shown top-level blocks that a write made or changed, and the blocks in them that it was about. */
export function changedSince(
  owner: Owner,
  before: View,
  targets: readonly Target[]
): readonly AIBlock[] {
  const now = viewOf(owner.editor, owner.lens);
  const found: AIBlock[] = [];
  const roots = targets.length
    ? targets.map((target) => target.root)
    : ['main', ...Object.keys(now.value.roots ?? {})];
  for (const root of new Set(roots)) {
    const [was, is] = [before.part(root), now.part(root)];
    if (!is) continue;
    const old = was?.shown ?? [];
    const known = new Set(old);
    const isSame = (i: number): boolean => {
      const place = was?.places.get(is.names[i]);
      return (
        known.has(is.shown[i]) ||
        (place !== undefined && sameJson(old[place], is.shown[i]))
      );
    };
    const nested = targets.flatMap((target) => {
      const block =
        target.root === root && old[target.index]?.id !== target.id
          ? blockIn(now, target.id, root)
          : null;
      return block && !is.places.has(block.id) ? [block] : [];
    });
    for (const [i, name] of is.names.entries()) {
      if (isSame(i)) continue;
      const inside = nested.filter(({ index }) => index === i);
      const top = inside.length ? null : blockIn(now, name, root);
      for (const block of top ? [top] : inside) {
        found.push(describe(owner.editor, now, owner, block));
      }
    }
  }
  return found;
}

/** Makes one write in the document or as a suggestion. Everything that an agent changes goes through here. */
export function land(
  owner: Owner,
  view: View,
  targets: readonly Target[],
  run: (writer: Writer) => void,
  {
    delivery = owner.options.access === 'edit' ? 'direct' : 'suggest',
    reason,
  }: AIWriteOptions,
  gap?: Gap
): AIRefusal | AIWritten {
  const { editor, options } = owner;
  const lens = lensOf(editor, owner.lens);
  if (editor.readOnly) return refuse('denied', 'The document is read-only.');
  if (delivery === 'direct' && options.access !== 'edit') {
    return refuse('denied', 'This agent may only suggest.');
  }
  const [port] = facet(editor, suggestionFacet);
  if (delivery === 'suggest' && !port) {
    return refuse('denied', 'This document takes no suggestions.');
  }
  const pendingAt = (target: Target): boolean =>
    [target.key, topKeyOf(view, target)].some(
      (key) => key !== null && view.idsAt(key).length > 0
    );

  let refusal: AIRefusal | undefined;
  let made: readonly [start: EditorState, tx: Transaction] | undefined;
  const edit = (tx: Transaction): void => {
    const fail: Writer['fail'] = (code, why, blockId) => {
      refusal = refuse(code, why, blockId);
      return tx.refuse(code);
    };
    const { tracked, ...own } = track(
      tx,
      options,
      lens,
      fail,
      new Set(targets.map(({ key }) => key))
    );
    const find: Writer['find'] = (target) =>
      (target.key && elementOf(tx, target.key)) ||
      fail('stale', REASONS.stale, target.id);
    run({
      explain(why, blockId, work) {
        const last = refusal;
        refusal = refuse('invalid', why, blockId);
        const value = work();
        refusal = last;
        return value;
      },
      fail,
      find,
      live(target) {
        const block = find(target);
        if (sameJson(block.node, target.node)) return block;
        return fail(
          'stale',
          delivery === 'direct' && pendingAt(target)
            ? 'The block has a suggestion that waits. Suggest this edit too, or have that one decided first.'
            : REASONS.stale,
          target.id
        );
      },
      tx: tracked,
    });
    if (!own.steps.length) fail('unchanged', REASONS.unchanged);
    const origin = delivery === 'direct' ? 'user' : 'review';
    if (lens && !isAdmitted(editor, lens, tx, own, origin)) {
      fail('denied', 'The edit reaches text that this agent cannot see.');
    }
    made = [tx.start, tx];
  };

  const isAlone =
    view.isApart &&
    targets.length === 1 &&
    targets[0].root === 'main' &&
    !pendingAt(targets[0]);
  const { authorId } = options;
  const result =
    delivery === 'suggest' && port
      ? port.propose(editor, edit, {
          data: {
            ...owner.note,
            authorId,
            ...(reason && { reason: cleanText(reason) }),
          },
          on: isAlone
            ? { kind: 'base' }
            : { ids: [...view.pending.keys()], kind: 'proposed' },
        })
      : editor.updateResult(edit);
  if (result.status === 'refused') {
    const code = codeOf(result.code);
    return refusal?.code === code ? refusal : refuse(code, REASONS[code]);
  }
  if (result.status === 'unchanged') {
    return refuse('unchanged', REASONS.unchanged);
  }
  const changeId =
    'id' in result && typeof result.id === 'string' ? result.id : null;
  if (changeId !== null && isAlone && port && made) {
    const [start, tx] = made;
    hold(
      port.ledger(editor),
      [view.state, sessionOf(editor).state],
      changeId,
      [start, tx.state],
      result.receipt.change.steps,
      gap
    );
  }
  return { ok: true, blocks: changedSince(owner, view, targets), changeId };
}

const CELL = /^(?:tableCell|tableCellHeader|t[dh])$/;
const ROW = /^(?:tableRow|tr|codeLine|code_line)$/;
const CODE = /^code_?block$/i;
export const isCell = ({ node }: Target): boolean => CELL.test(node.type);
const isInsert = (mode: AIEdit['mode']): boolean =>
  mode === 'insert_after' || mode === 'insert_before';

/** Finds the block of an edit, and says why it cannot be edited when it cannot. */
function targetOf(
  reading: Reading,
  view: View,
  edit: AIEdit
): AIRefusal | Target {
  const { blockId, mode, revision, root } = edit;
  const target = blockIn(view, blockId, root);
  if (!target) return notFound(blockId);
  if (revision !== dataIn(view, reading, target).revision) {
    return refuse('stale', REASONS.stale, blockId);
  }
  if (!target.key) {
    return refuse('denied', 'A part of the block is hidden.', blockId);
  }
  const lock = lockOf(view, target);
  if (lock === 'around' || (lock && !isInsert(mode))) {
    return refuse('locked', REASONS.locked, blockId);
  }
  const isPart =
    ROW.test(target.node.type) ||
    (isCell(target) &&
      ((mode !== 'replace' && mode !== 'text') ||
        ('block' in edit && !!edit.block)));
  return isPart
    ? refuse(
        'invalid',
        'Rows and cells cannot come or go. Replace the text of a cell, or the whole table.',
        blockId
      )
    : target;
}

/** Where a text is in a block. Null when it is not there, or there more than once and nobody said which. */
function placeOf(text: string, find: string, nth?: number): number | null {
  const places: number[] = [];
  let at = find ? text.indexOf(find) : -1;
  while (at !== -1) {
    places.push(at);
    at = text.indexOf(find, at + 1);
  }
  if (nth === undefined && places.length > 1) return null;
  return places[(nth ?? 1) - 1] ?? null;
}

/** Gives a block another content, and keeps what Markdown cannot say. */
export function rewrite(
  { explain, tx }: Writer,
  target: Target,
  range: Span,
  nodes: Nodes,
  { roundTrip }: Reader,
  isLine = false
): void {
  explain(LOST_MARK, target.id, () => {
    rewriteBlocks(tx, nodes, range, roundTrip, isLine);
  });
}
/** All of a block, or what is in a cell, which itself stays. */
const rangeOf = (
  { tx }: Writer,
  target: Target,
  { at, end, node, root, start }: Block
): Span =>
  isCell(target)
    ? span(start, end, root)
    : span(at, at + widthOf(tx.state, node), root);

type Words = readonly [from: number, to: number, text: string];
/** What a batch does to one block. */
interface Plan {
  readonly target: Target;
  after: Nodes;
  before: Nodes;
  /** What becomes of the block itself. */
  change: ((writer: Writer, block: Block) => void) | null;
  /** The words that are replaced, when that is all. */
  words: Words[] | null;
}

/** Reads one edit into the plan of its block. */
function plan(
  { editor, options }: Owner,
  reader: Reader,
  { target, ...known }: Plan,
  edit: AIEdit
): AIRefusal | Partial<Plan> {
  const { id, node } = target;
  if (
    edit.mode === 'text'
      ? typeof edit.find !== 'string' || typeof edit.text !== 'string'
      : edit.mode !== 'delete' &&
        !edit.block &&
        typeof edit.markdown !== 'string'
  ) {
    return refuse(
      'invalid',
      `Mode "${edit.mode}" needs ${edit.mode === 'text' ? 'find and text' : 'markdown'}.`,
      id
    );
  }
  if (
    !isInsert(edit.mode) &&
    known.change &&
    !(edit.mode === 'text' && known.words)
  ) {
    return refuse('invalid', 'Two of the edits change the same block.', id);
  }
  if (edit.mode === 'delete') {
    return {
      change({ tx }, { at, node: now, root }) {
        replace(tx, at, at + widthOf(tx.state, now), root, []);
      },
    };
  }
  if (edit.mode === 'text') {
    const { find, nth } = edit;
    const isCodeBlock = CODE.test(node.type);
    const text = cleanText(
      isCodeBlock ? edit.text : repairBreaks(edit.text, true)
    );
    const refusal = checkMedia(mediaRule(options, [node]), text);
    if (refusal) return refusal;
    const whole = flat(node);
    const from = placeOf(whole, find, nth);
    if (from === null) {
      return refuse(
        'invalid',
        find && whole.includes(find)
          ? 'The text is there more than once. Say which one with nth, or give more of the words around it.'
          : 'The text is not in the block.',
        id
      );
    }
    // Several lines can be several blocks, which only Markdown can say.
    if (
      !isCodeBlock &&
      !known.words &&
      text.includes('\n') &&
      reader.roundTrip
    ) {
      const source = markdownOf(editor, [node]);
      const at = placeOf(source, find, nth);
      const nodes =
        at === null
          ? null
          : reader.parse(
              source.slice(0, at) + text + source.slice(at + find.length)
            );
      if (nodes?.length) {
        return {
          change: (writer, block) => {
            rewrite(
              writer,
              target,
              rangeOf(writer, target, block),
              nodes,
              reader
            );
          },
        };
      }
    }
    const to = from + find.length;
    const words = known.words ?? [];
    if (words.some((each) => from < each[1] && to > each[0])) {
      return refuse('invalid', 'Two of the edits change the same words.', id);
    }
    // The last ones first, so that the others stay where they are.
    const all = [...words, [from, to, text] as const].sort(
      (a, b) => b[0] - a[0]
    );
    return {
      change({ tx }, { at, node: now, root }) {
        for (const [low, high, next] of all) {
          patchText(tx, now, at, root, low, high, next ? [{ text: next }] : []);
        }
      },
      words: all,
    };
  }
  if (edit.mode !== 'replace' && !isInsert(edit.mode)) {
    return refuse('invalid', 'There is no such mode.', id);
  }
  const current = edit.mode === 'replace' ? node : null;
  const allow = mediaRule(options, current ? [current] : []);
  let nodes: Nodes | null;
  if (edit.block) {
    const built = buildBlock(options.blocks, edit.block, current, allow);
    if (!('type' in built)) return built;
    nodes = [built];
  } else {
    const text = cleanText(repairBreaks(edit.markdown));
    nodes = reader.parse(text);
    const refusal = checkMedia(allow, text, nodes ?? []);
    if (refusal) return refusal;
  }
  if (!nodes?.length) {
    return refuse('invalid', 'There are no blocks in the content.', id);
  }
  const content = nodes;
  if (edit.mode === 'replace') {
    return {
      change(writer, block) {
        const range = rangeOf(writer, target, block);
        if (edit.block) rewriteContent(writer.tx, content, range);
        else rewrite(writer, target, range, content, reader);
      },
    };
  }
  const joined = edit.block ? content : joinLists(content, node);
  return edit.mode === 'insert_after'
    ? { after: known.after.concat(joined) }
    : { before: known.before.concat(joined) };
}

/** Makes several edits, all of them or none. */
export function editBlocks(
  owner: Owner,
  edits: readonly AIEdit[],
  options: AIWriteOptions = {}
): AIRefusal | AIWritten {
  const view = viewOf(owner.editor, owner.lens);
  const reader = readerOf(owner.editor);
  const plans = new Map<NodeKey, Plan>();
  for (const each of edits) {
    const target = targetOf(owner, view, each);
    if ('ok' in target) return target;
    const key = target.key as NodeKey;
    const known = plans.get(key) ?? {
      after: [],
      before: [],
      change: null,
      target,
      words: null,
    };
    const next = plan(owner, reader, known, each);
    if ('ok' in next) return next;
    plans.set(key, { ...known, ...next });
  }
  if (!plans.size) return refuse('invalid', 'There are no edits.');

  const doc = view.docAt(null);
  for (const [key, { target }] of plans) {
    const at = doc.node(key)?.at;
    if (at && doc.resolve(at).some((around) => plans.has(around.key))) {
      return refuse(
        'invalid',
        'One of the edits changes a block that another one is in.',
        target.id
      );
    }
  }
  const [only] = plans.values();
  const isOneGap =
    plans.size === 1 &&
    !only.change &&
    (only.after.length === 0) !== (only.before.length === 0);
  return land(
    owner,
    view,
    [...plans.values()].map(({ target }) => target),
    (writer) => {
      const { find, live, tx } = writer;
      for (const { after, before, change, target } of plans.values()) {
        const { key } = change ? live(target) : find(target);
        // New blocks go in while the block next to them is as it was read.
        if (before.length) insertBlocks(tx, before, key, 'before');
        if (after.length) insertBlocks(tx, after, key, 'after');
        change?.(writer, find(target));
      }
    },
    options,
    isOneGap
      ? {
          key: only.target.key as NodeKey,
          side: only.after.length ? 'after' : 'before',
        }
      : undefined
  );
}
