import type { Settle } from './edit';
import type { Schema } from './schema';
import { type NodeJSON, childBy, isText } from './tree';

const EMPTY_TEXT = Object.freeze({ text: '' });
const isEmptyText = (node: NodeJSON | undefined) =>
  !!node && isText(node) && !node.text;

/**
 * An empty text owns no token, so replicas cannot author one. They derive the
 * ones a caret needs on both sides of an inline element from its neighbors.
 */
export function inlineGaps(schema: Schema): Settle | undefined {
  if (!schema.types.has('*')) return undefined;
  const isInline = (node: NodeJSON | undefined) =>
    !!node && !isText(node) && !!schema.type(node.type).spec.inline;
  const fill = (
    items: readonly NodeJSON[],
    prev?: NodeJSON,
    next?: NodeJSON
  ) => {
    const out: NodeJSON[] = [];
    let left = prev;
    const visit = (node: NodeJSON | undefined) => {
      const beside = isInline(left) || isInline(node);
      if (beside && !(left && isText(left)) && !(node && isText(node))) {
        out.push(EMPTY_TEXT);
      }
      left = node;
    };
    for (const node of items) {
      if (isEmptyText(node)) continue;
      visit(node);
      out.push(node);
    }
    visit(next);
    return out;
  };
  return {
    content: fill,
    change(content, { from, to, run }) {
      const child = (i: number) =>
        i >= 0 && i < content.count ? childBy(content, i).node : undefined;
      let a = from;
      let b = to;
      while (isEmptyText(child(a - 1))) a -= 1;
      while (isEmptyText(child(b))) b += 1;
      return { from: a, to: b, run: fill(run, child(a - 1), child(b)) };
    },
  };
}
