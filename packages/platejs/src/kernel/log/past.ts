import {
  compileProgram,
  parseRecordKey,
  wrapDoc,
} from '../engine/model/bridge';
import { type Piece, isClose, isOpen, isTextPiece } from '../engine/model/doc';
import { applyOp } from '../engine/model/fold';
import { indexed } from '../engine/model/lineage';
import { must } from '../engine/model/loom-helpers';
import type { Op } from '../engine/model/op';
import { withProposals } from '../engine/model/review';
import type { Page } from '../engine/model/sorted';
import type { NodeJSON as TreeNodeJSON } from '../engine/model/tree';
import type { Span } from '../engine/model/weave';
import type { DocumentJSON, Json, NodeJSON, Program } from '../model/types';
import { BadBytesError, bytesOf, In } from './bytes';
import * as F from './frames';
import { Journal } from './journal';
import { writeSpan } from './pages';
import type { Image } from './store';

/** What a room asks about its own log. A client does not load this. */
export interface Past {
  /**
   * Every document that a copy goes through when it loads the log: the one of the checkpoint, and the one after each
   * edit. Pending suggestion parts and operations are also yielded so deleted text inside stored ops cannot slip past.
   */
  readonly documents: () => Iterable<DocumentJSON>;
  /**
   * The pages of the checkpoint. It keeps what somebody deleted shortly before it, because an edit on its way can stand
   * next to that. Here only the length of it is left.
   */
  readonly pages: () => Image['parts'];
}
const EMPTY_BLOCK: NodeJSON = { type: 'paragraph', children: [{ text: '' }] };
const toPublicNode = (node: TreeNodeJSON): NodeJSON =>
  'text' in node
    ? (node as unknown as NodeJSON)
    : {
        ...node,
        children: node.children?.length
          ? node.children.map(toPublicNode)
          : [{ text: '' }],
      };
const docFor = (root: string, children: readonly NodeJSON[]): DocumentJSON => {
  const blocks = children.length ? children : [EMPTY_BLOCK];
  return root === 'main'
    ? { children: blocks }
    : { children: [EMPTY_BLOCK], roots: { [root]: blocks } };
};
function inspectPieces(
  root: string,
  pieces: readonly Piece[]
): DocumentJSON | null {
  const blocks: NodeJSON[] = [];
  const stack: Array<
    Record<string, unknown> & { type: string; children: NodeJSON[] }
  > = [];
  let inline: NodeJSON[] = [];
  const flush = () => {
    if (inline.length) blocks.push({ type: 'paragraph', children: inline });
    inline = [];
  };
  const pop = () => {
    const top = stack.pop();
    if (!top) return;
    if (!top.children.length) top.children.push({ text: '' });
    const node = top as unknown as NodeJSON;
    (stack.at(-1)?.children ?? blocks).push(node);
  };
  for (const piece of pieces) {
    if (isOpen(piece)) {
      if (!stack.length) flush();
      stack.push({
        ...piece.open,
        type:
          typeof piece.open.type === 'string' ? piece.open.type : 'paragraph',
        children: [],
      });
    } else if (isClose(piece)) pop();
    else if (isTextPiece(piece)) {
      (stack.at(-1)?.children ?? inline).push(piece as unknown as NodeJSON);
    } else {
      const node = toPublicNode(piece);
      const parent = stack.at(-1);
      if (parent) parent.children.push(node);
      else {
        flush();
        blocks.push(node);
      }
    }
  }
  while (stack.length) pop();
  flush();
  return blocks.length ? docFor(root, blocks) : null;
}
function stringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string' && value) out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsOf(item, out);
  else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) stringsOf(item, out);
  }
  return out;
}
function* inspectOp(op: Op): Iterable<DocumentJSON> {
  for (const act of op.acts) {
    if (act.do === 'propose') {
      for (const inner of act.ops) yield* inspectOp(inner);
    } else if (act.do === 'insert') {
      const doc = inspectPieces(act.root, act.pieces);
      if (doc) yield doc;
    } else if (act.do === 'keep' && act.lost?.length) {
      for (const lost of act.lost) {
        const doc = inspectPieces(act.root, lost.pieces);
        if (doc) yield doc;
      }
    } else if (act.do === 'root' && act.children?.length) {
      yield docFor(act.root, act.children.map(toPublicNode));
    } else if (act.do === 'write') {
      const text = stringsOf(act.writes).join(' ');
      if (text) {
        yield docFor(act.root, [{ type: 'paragraph', children: [{ text }] }]);
      }
    } else if (act.do === 'record') {
      const parsed = parseRecordKey(act.id);
      if (
        parsed &&
        act.value &&
        typeof act.value === 'object' &&
        !Array.isArray(act.value)
      ) {
        yield {
          children: [EMPTY_BLOCK],
          records: {
            [parsed[0]]: {
              [parsed[1]]: act.value as Readonly<Record<string, Json>>,
            },
          },
        };
      }
    }
  }
}
/** Names stay, because edits go by them. */
const blank = (piece: Piece): Piece =>
  isClose(piece)
    ? piece
    : JSON.parse(JSON.stringify(piece), (key, value: unknown) =>
        typeof value === 'string' && !['id', 'line', 'type'].includes(key)
          ? ' '.repeat(value.length)
          : value
      );
export function pastOf(hooks: Program, { head, parts, log }: Image): Past {
  const { program, g3 } = compileProgram(hooks);
  const open = () => {
    const found = Journal.read(g3, head, parts, { holds: false });
    if (!found) throw new BadBytesError('Unknown version');
    return found;
  };
  return {
    *documents() {
      const { line, journal } = open();
      const { identity, names } = journal;
      const context = {
        ...identity,
        schema: program.schema,
        sessionPrefix: '',
      };
      const shown = () =>
        [...new Set([line.core, withProposals(line.core)])].map((core) =>
          wrapDoc(indexed(core), context).toJSON()
        );
      yield* shown();
      for (const proposal of line.start.base.proposals) {
        let step = line.core;
        let canStep = true;
        for (const part of proposal.parts.toArray()) {
          for (const op of part.ops) {
            if (canStep) {
              try {
                step = applyOp(step, op, step.order + 1).core;
                yield wrapDoc(indexed(step), context).toJSON();
              } catch {
                canStep = false;
              }
            }
            yield* inspectOp(op);
          }
        }
      }
      for (const record of log) {
        const input = new In(record);
        const kind = input.u();
        if (kind === F.NAME) {
          F.readName(input, names);
          continue;
        }
        const { op, horizon } = F.readEvent(kind, input, names);
        if (op) {
          line.apply(op);
          yield* shown();
          yield* inspectOp(op);
        } else line.settle(horizon);
      }
    },
    pages() {
      const { line, journal } = open();
      const pages = new Map(parts);
      const visit = ({ height, items, keys, place }: Page<Span>) => {
        if (height) {
          for (const item of items) visit(item as Page<Span>);
          return;
        }
        const spans = items as readonly Span[];
        if (!spans.some(({ hidden }) => hidden?.length)) return;
        const bytes = bytesOf((out) => {
          out.u(0).u(spans.length);
          for (const [i, span] of spans.entries()) {
            const hidden = span.hidden?.map(blank) ?? null;
            writeSpan(out.f(must(keys[i])), { ...span, hidden }, journal.names);
          }
        });
        pages.set(must(place).id, bytes);
      };
      for (const { spans } of Object.values(line.start.base.weaves)) {
        visit(spans.top);
      }
      return pages;
    },
  };
}
