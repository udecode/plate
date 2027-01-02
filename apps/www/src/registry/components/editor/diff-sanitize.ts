import type { DocumentJSON, EditorOptions, NodeJSON } from 'platejs';

const isLegacyAuthoredDeleteLeaf = (
  node: Readonly<Record<string, unknown>>
): boolean =>
  Array.isArray(node.authored) &&
  node.authored.length > 0 &&
  node.authored.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      (entry as Readonly<Record<string, unknown>>).kind === 'delete'
  );

export const stripLegacyAuthoredTextMarks = (
  nodes: readonly NodeJSON[]
): { changed: boolean; nodes: readonly NodeJSON[] } => {
  let changed = false;
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') {
      out.push(node);
      continue;
    }
    const rec = node as Readonly<Record<string, unknown>>;
    if (typeof rec.text === 'string') {
      if (!Object.hasOwn(rec, 'authored')) {
        out.push(node);
        continue;
      }
      changed = true;
      if (isLegacyAuthoredDeleteLeaf(rec)) continue;
      const { authored: _authored, ...rest } = rec;
      out.push(rest as unknown as NodeJSON);
      continue;
    }
    if (Array.isArray(rec.children)) {
      const childRes = stripLegacyAuthoredTextMarks(
        rec.children as readonly NodeJSON[]
      );
      if (childRes.changed) {
        changed = true;
        const nextChildren =
          childRes.nodes.length > 0
            ? childRes.nodes
            : rec.children.some(
                  (c) =>
                    typeof c === 'object' &&
                    c !== null &&
                    typeof (c as Readonly<Record<string, unknown>>).text ===
                      'string'
                )
              ? ([{ text: '' }] as readonly NodeJSON[])
              : childRes.nodes;
        out.push({ ...rec, children: nextChildren } as unknown as NodeJSON);
        continue;
      }
    }
    out.push(node);
  }
  return changed ? { changed: true, nodes: out } : { changed: false, nodes };
};

export const unwrapDocumentValue = (
  value: EditorOptions['initialValue']
): DocumentJSON | readonly NodeJSON[] => {
  if (!value || typeof value === 'string') return { children: [] };
  if ('children' in value) {
    const childrenRes = stripLegacyAuthoredTextMarks(value.children);
    let rootsChanged = false;
    let nextRoots = value.roots;
    if (value.roots) {
      const updated: Record<string, readonly NodeJSON[]> = {};
      for (const [key, list] of Object.entries(value.roots)) {
        const res = stripLegacyAuthoredTextMarks(list);
        if (res.changed) rootsChanged = true;
        updated[key] = res.nodes;
      }
      if (rootsChanged) nextRoots = updated;
    }
    if (!childrenRes.changed && !rootsChanged) return value;
    return {
      ...value,
      children: childrenRes.nodes,
      ...(nextRoots ? { roots: nextRoots } : {}),
    };
  }
  return stripLegacyAuthoredTextMarks(value).nodes;
};
