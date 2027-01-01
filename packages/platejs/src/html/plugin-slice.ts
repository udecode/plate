import {
  blockOf,
  type EditorState,
  isTextblock,
  type EditorSchema,
  type NodeJSON,
  type Slice,
} from '../core';

export function htmlSlice(
  nodes: readonly NodeJSON[],
  state: EditorState,
  roots: Record<string, NodeJSON[]>,
  schema: EditorSchema,
  source: string
): Slice | null {
  let content = false;
  function fit(items: readonly NodeJSON[]): NodeJSON[] {
    return items.map((n) => {
      content ||= n.type ? n.type !== 'paragraph' : !!n.text;
      const bad = schema.invalid(schema, n);
      if (!n.type && !bad.length) return n;
      const next = n.type ? { ...n, children: fit(n.children) } : { ...n };
      for (const k of bad) delete next[k];
      return next;
    });
  }
  const children = fit(nodes);
  if (!content && !/<br\b/i.test(source)) return null;
  for (const [key, items] of Object.entries(roots)) roots[key] = fit(items);
  const first = children.length === 1 ? children[0] : undefined;
  const type = first?.type;
  const spec = type && state.schema.nodes[type];
  let open = 0;
  if (
    type &&
    spec &&
    !spec.isolating &&
    spec.allowMarks?.length !== 0 &&
    !first.listType &&
    isTextblock(state, type)
  ) {
    const target = blockOf(state);
    if (target && target.start < target.end) open = 1;
  }
  return {
    value: {
      children: Object.freeze(children),
      ...(Object.keys(roots).length && { roots }),
    },
    openStart: open,
    openEnd: open,
  };
}
