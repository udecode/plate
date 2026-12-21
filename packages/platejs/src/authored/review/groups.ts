import {
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Range,
  SelectionApi,
} from '../../core';
import { getAuthoredEntries, getMarkAuthor } from '../node-helpers';
import type { SuggestionRecord } from '../projection';
import type { AuthoredChange } from '../types';
import type { CollectedInlineAuthoredEntry } from './inline';

export function toAuthoredChange(
  s: SuggestionRecord,
  sessionVersion: number
): AuthoredChange {
  const groupId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
  return {
    authorId: s.authorId,
    createdAt: s.createdAt,
    ...(s.data ? { data: s.data } : {}),
    groupId,
    id: s.id,
    incarnations: [`at:${s.createdAt}`],
    kind: s.kind,
    path: s.path,
    ranges: [
      {
        anchor: {
          offset: s.offset,
          path: s.path,
          ...(s.root !== undefined ? { root: s.root } : {}),
        },
        focus: {
          offset: s.offset + s.text.length,
          path: s.path,
          ...(s.root !== undefined ? { root: s.root } : {}),
        },
      },
    ],
    revision: sessionVersion,
    text: s.text,
  };
}

export const resolveNodeLeafRange = (
  node: Descendant | undefined,
  path: Path,
  root?: string
): Range => {
  const rootField = root !== undefined ? { root } : {};
  if (!node || isTextNode(node)) {
    return {
      anchor: { offset: 0, path, ...rootField },
      focus: {
        offset: node && isTextNode(node) ? node.text.length : 0,
        path,
        ...rootField,
      },
    };
  }
  let first: { readonly path: Path } | null = null;
  let last: { readonly offset: number; readonly path: Path } | null = null;
  const walkLeaves = (cur: Descendant, curPath: Path): void => {
    if (isTextNode(cur)) {
      if (!first) first = { path: curPath };
      last = { offset: cur.text.length, path: curPath };
      return;
    }
    for (let i = 0; i < cur.children.length; i += 1) {
      walkLeaves(cur.children[i], [...curPath, i]);
    }
  };
  walkLeaves(node, path);
  if (first && last) {
    return {
      anchor: {
        offset: 0,
        path: (first as { readonly path: Path }).path,
        ...rootField,
      },
      focus: {
        offset: (last as { readonly offset: number; readonly path: Path })
          .offset,
        path: (last as { readonly offset: number; readonly path: Path }).path,
        ...rootField,
      },
    };
  }
  return {
    anchor: { offset: 0, path, ...rootField },
    focus: { offset: 0, path, ...rootField },
  };
};

export function inlineToAuthoredChange(
  entry: CollectedInlineAuthoredEntry,
  sessionVersion: number
): AuthoredChange {
  return {
    authorId: entry.authorId,
    createdAt: entry.createdAt,
    ...(entry.data ? { data: entry.data } : {}),
    groupId: entry.groupId,
    id: entry.id,
    incarnations: [`at:${entry.createdAt}`],
    kind: entry.move
      ? 'move'
      : entry.kind === 'update'
        ? 'format'
        : entry.kind === 'split' ||
            entry.kind === 'join' ||
            entry.kind === 'wrap' ||
            entry.kind === 'unwrap' ||
            entry.kind === 'end' ||
            entry.kind === 'reserve'
          ? 'structure'
          : entry.kind,
    path: entry.path,
    ranges: [resolveNodeLeafRange(entry.node, entry.path, entry.root)],
    revision: sessionVersion,
    ...(entry.text !== undefined ? { text: entry.text } : {}),
  };
}

export const assignLiveGroups = (
  items: readonly AuthoredChange[],
  docForLinks?: DocumentValue
): AuthoredChange[] => {
  if (items.length <= 1) return [...items];
  const getRoot = (c: AuthoredChange): string =>
    SelectionApi.root(c.ranges?.[0]) ?? 'main';
  const sorted = items
    .map((item, origIdx) => ({ item, origIdx, root: getRoot(item) }))
    .sort((a, b) => {
      if (a.root !== b.root) return a.root.localeCompare(b.root);
      const pa = a.item.path ?? [];
      const pb = b.item.path ?? [];
      const cmp = pathCompare(pa, pb);
      if (cmp !== 0) return cmp;
      const oa = a.item.ranges?.[0]?.anchor.offset ?? 0;
      const ob = b.item.ranges?.[0]?.anchor.offset ?? 0;
      if (oa !== ob) return oa - ob;
      if (a.item.createdAt !== b.item.createdAt) {
        return a.item.createdAt - b.item.createdAt;
      }
      return a.item.id.localeCompare(b.item.id);
    });

  const parent = sorted.map((_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const firstById = new Map<string, number>();
  const firstByExplicitGroup = new Map<string, number>();
  for (let i = 0; i < sorted.length; i += 1) {
    const { item } = sorted[i];
    const prevIdIdx = firstById.get(item.id);
    if (prevIdIdx !== undefined) union(prevIdIdx, i);
    else firstById.set(item.id, i);
    if (item.groupId && item.groupId !== item.id) {
      const prevGrpIdx = firstByExplicitGroup.get(item.groupId);
      if (prevGrpIdx !== undefined) union(prevGrpIdx, i);
      else firstByExplicitGroup.set(item.groupId, i);
    }
  }

  type DocUnitSpan = {
    readonly edgeFirstPath: Path;
    readonly edgeLastPath: Path;
    readonly first: number;
    readonly last: number;
  };
  const unitSpanByKey = new Map<string, DocUnitSpan>();
  if (docForLinks) {
    const indexDocUnits = (nodes: readonly Descendant[], rootKey: string) => {
      let units = 0;
      const walk = (
        node: Descendant,
        path: Path
      ): {
        readonly edgeFirstPath: Path;
        readonly edgeLastPath: Path;
      } => {
        const start = units;
        let edgeFirstPath = path;
        let edgeLastPath = path;
        if (isTextNode(node)) {
          if (node.text.length > 0) units += 1;
        } else {
          let sawFirst = false;
          for (let ci = 0; ci < node.children.length; ci += 1) {
            const child = node.children[ci];
            if (!child) continue;
            const sub = walk(child, [...path, ci]);
            if (!sawFirst) {
              ({ edgeFirstPath } = sub);
              sawFirst = true;
            }
            ({ edgeLastPath } = sub);
          }
          if (units === start) units += 1;
        }
        unitSpanByKey.set(`${rootKey}:${path.join(',')}`, {
          edgeFirstPath,
          edgeLastPath,
          first: start,
          last: units - 1,
        });
        return { edgeFirstPath, edgeLastPath };
      };
      for (let bi = 0; bi < nodes.length; bi += 1) {
        const block = nodes[bi];
        if (block) walk(block, [bi]);
      }
    };
    indexDocUnits(docForLinks.children, 'main');
    if (docForLinks.roots) {
      for (const rk of Object.keys(docForLinks.roots)) {
        if (!isSafeObjectKey(rk) || !Object.hasOwn(docForLinks.roots, rk)) {
          continue;
        }
        const rNodes = docForLinks.roots[rk];
        if (Array.isArray(rNodes)) indexDocUnits(rNodes, rk);
      }
    }
  }

  const isNextSiblingPath = (a: Path, b: Path): boolean =>
    a.length === b.length &&
    a.length > 0 &&
    pathEquals(a.slice(0, -1), b.slice(0, -1)) &&
    (b.at(-1) ?? 0) === (a.at(-1) ?? 0) + 1;

  const pathsTouch = (a: Path | undefined, b: Path | undefined): boolean => {
    if (!a || !b || a.length === 0 || b.length === 0) return false;
    if (pathEquals(a, b)) return true;
    if (pathIsAncestor(a, b) || pathIsAncestor(b, a)) return true;
    if (isNextSiblingPath(a, b)) return true;
    return false;
  };

  const isAtBlockEnd = (
    doc: DocumentValue,
    itemPath: Path,
    blockPath: Path,
    rootKey: string
  ): boolean => {
    if (!pathIsAncestor(blockPath, itemPath)) return false;
    const docRoot = rootKey === 'main' ? undefined : rootKey;
    const curParentPath = [...blockPath];
    for (let depth = blockPath.length; depth < itemPath.length; depth += 1) {
      const parentNode = getNodeAtDoc(doc, curParentPath, docRoot);
      if (!parentNode || !isElementNode(parentNode)) return false;
      const childIdx = itemPath[depth] ?? 0;
      for (let j = childIdx + 1; j < parentNode.children.length; j += 1) {
        const sib = parentNode.children[j];
        if (isTextNode(sib) && sib.text.length === 0) continue;
        return false;
      }
      curParentPath.push(childIdx);
    }
    return true;
  };

  const entriesTouchInDoc = (
    prevEntry: (typeof sorted)[number],
    curEntry: (typeof sorted)[number]
  ): boolean => {
    const a = prevEntry.item.path;
    const b = curEntry.item.path;
    if (pathsTouch(a, b)) return true;
    if (!docForLinks || !a || !b || a.length === 0 || b.length === 0) {
      return false;
    }
    const docRoot = curEntry.root === 'main' ? undefined : curEntry.root;

    // When prev is inside an ancestor block that is the immediate previous
    // sibling of cur, touch if that ancestor itself carries a mark by the
    // same author or if cur starts a same-author split/join boundary.
    if (a.length > b.length) {
      const prevAncPath = a.slice(0, b.length);
      if (isNextSiblingPath(prevAncPath, b)) {
        const prevAnc = getNodeAtDoc(docForLinks, prevAncPath, docRoot);
        if (
          prevAnc &&
          getAuthoredEntries(prevAnc).some(
            (m) => getMarkAuthor(m) === prevEntry.item.authorId
          )
        ) {
          return true;
        }
        if (isAtBlockEnd(docForLinks, a, prevAncPath, prevEntry.root)) {
          const curBlock = getNodeAtDoc(docForLinks, b, docRoot);
          if (
            curBlock &&
            getAuthoredEntries(curBlock).some(
              (m) =>
                (m.kind === 'split' || m.kind === 'join') &&
                getMarkAuthor(m) === curEntry.item.authorId
            )
          ) {
            return true;
          }
        }
      }
    }

    // Adjacent inline/text boundary within a shared ancestor block (e.g.
    // inside a <link> at [0, 1, 0] and right after it at [0, 2]).
    const lSpan = unitSpanByKey.get(`${prevEntry.root}:${a.join(',')}`);
    const rSpan = unitSpanByKey.get(`${curEntry.root}:${b.join(',')}`);
    if (lSpan && rSpan && rSpan.first === lSpan.last + 1) {
      const endParent = lSpan.edgeLastPath.slice(0, -1);
      const startParent = rSpan.edgeFirstPath.slice(0, -1);
      if (
        (startParent.length > 0 &&
          (pathEquals(startParent, lSpan.edgeLastPath) ||
            pathIsAncestor(startParent, lSpan.edgeLastPath))) ||
        (endParent.length > 0 &&
          (pathEquals(endParent, rSpan.edgeFirstPath) ||
            pathIsAncestor(endParent, rSpan.edgeFirstPath)))
      ) {
        return true;
      }
    }

    return false;
  };

  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const curPath = cur.item.path;
    let j = i - 1;
    if (curPath) {
      while (j > 0) {
        const cand = sorted[j];
        if (
          cand.root !== cur.root ||
          cand.item.authorId === cur.item.authorId ||
          !cand.item.path ||
          !pathEquals(cand.item.path, curPath)
        ) {
          break;
        }
        j -= 1;
      }
    }
    const prev = sorted[j];
    if (
      prev.root === cur.root &&
      prev.item.authorId === cur.item.authorId &&
      entriesTouchInDoc(prev, cur)
    ) {
      union(j, i);
    }
  }

  const groupRep = new Map<
    number,
    { readonly createdAt: number; readonly id: string }
  >();
  for (let i = 0; i < sorted.length; i += 1) {
    const rootIdx = find(i);
    const { item } = sorted[i];
    const cur = groupRep.get(rootIdx);
    const candId = item.id;
    if (
      !cur ||
      item.createdAt < cur.createdAt ||
      (item.createdAt === cur.createdAt && candId < cur.id)
    ) {
      groupRep.set(rootIdx, { createdAt: item.createdAt, id: candId });
    }
  }

  const out = new Array<AuthoredChange>(items.length);
  for (let i = 0; i < sorted.length; i += 1) {
    const rep = groupRep.get(find(i));
    const { item, origIdx } = sorted[i];
    out[origIdx] =
      rep && rep.id !== item.groupId ? { ...item, groupId: rep.id } : item;
  }
  return out;
};
