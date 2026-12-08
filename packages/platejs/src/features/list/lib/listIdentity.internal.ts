import { nanoid } from 'nanoid';

import {
  ElementApi,
  PathApi,
  type Descendant,
  type EditorCoreStateView,
  type EditorUpdateTransaction,
  type Element,
  type NodeEntry,
  type Path,
  type TransferAdoptInput,
  type TransferPatch,
} from '../../../core';
import type { ListType } from './BaseListPlugin';
import {
  getElementListStyle,
  listDepth,
  listItemDepth,
  isListItem,
  isListLevels,
  type ListLevels,
  type ListStyleScheme,
} from './listIndex.internal';
import { rebaseListLevels } from './listSchemes.internal';

export type NodeReader = {
  nodes: {
    children: (at: Path) => readonly Descendant[];
    get: (
      at: Path,
      options: { match: (node: Descendant) => node is Element }
    ) => NodeEntry<Element> | undefined;
  };
};

const SIBLING_WALK_LIMIT = 64;

/** The identity an item takes: an existing list's, or a fresh one. */
export type ListIdentity = Readonly<{
  /** `undefined` keeps the item in its root's default list. */
  listId: string | undefined;
  listLevels: ListLevels | undefined;
}>;

const listIdOf = (node: Element) =>
  typeof node.listId === 'string' ? node.listId : undefined;

const identityOf = (element: Element): ListIdentity => ({
  listId: listIdOf(element),
  listLevels: isListLevels(element.listLevels) ? element.listLevels : undefined,
});

export const createListId = () => nanoid(10);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

export const sameUpToListIds = (
  a: readonly Descendant[],
  b: readonly Descendant[]
) => {
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();
  const same = (left: unknown, right: unknown, key?: string): boolean => {
    if (
      key === 'listId' &&
      typeof left === 'string' &&
      typeof right === 'string'
    ) {
      if (
        (forward.get(left) ?? right) !== right ||
        (backward.get(right) ?? left) !== left
      ) {
        return false;
      }
      forward.set(left, right);
      backward.set(right, left);

      return true;
    }
    if (!isRecord(left) || !isRecord(right)) return left === right;
    const keys = Object.keys(left);

    return (
      Array.isArray(left) === Array.isArray(right) &&
      keys.length === Object.keys(right).length &&
      keys.every(
        (name) =>
          Object.hasOwn(right, name) && same(left[name], right[name], name)
      )
    );
  };

  return same(a, b);
};

const compatible = (
  candidate: Element,
  listType: ListType,
  style: string | undefined,
  heading: boolean,
  headingType: string | undefined,
  matchStyle = true,
  scheme?: ListStyleScheme
) =>
  candidate.listType === listType &&
  (!matchStyle || getElementListStyle(candidate, scheme) === style) &&
  (headingType !== undefined && candidate.type === headingType) === heading;

export const siblingWalkMetrics = { visited: 0 };

const walkSiblings = (
  state: NodeReader,
  path: Path,
  direction: 'next' | 'previous',
  visit: (sibling: Element) => 'skip' | 'stop' | Element
): Element | undefined => {
  const siblings = state.nodes.children(PathApi.parent(path));
  const step = direction === 'next' ? 1 : -1;
  let index = path.at(-1) ?? 0;

  for (let visited = 0; visited < SIBLING_WALK_LIMIT; visited += 1) {
    index += step;
    siblingWalkMetrics.visited += 1;

    const sibling = siblings[index];

    if (!sibling || !ElementApi.isElement(sibling)) return undefined;

    const result = visit(sibling);

    if (result === 'stop') return undefined;
    if (result !== 'skip') return result;
  }

  return undefined;
};

type ListJoinTarget = Readonly<{
  depth: number;
  heading: boolean;
  headingType: string | undefined;
  listType: ListType;
  matchStyle?: boolean;
  style: string | undefined;
}>;

const findJoiningListItem = (
  state: NodeReader,
  path: Path,
  next: ListJoinTarget,
  {
    scheme,
    walk = 'both',
  }: Readonly<{ scheme?: ListStyleScheme; walk?: 'both' | 'previous' }> = {}
): Element | undefined => {
  const { depth, heading, headingType, listType, matchStyle, style } = next;
  let parent: Element | undefined;
  const sameDepth = (sibling: Element) => {
    const siblingDepth = listItemDepth(sibling);

    if (siblingDepth > depth) return 'skip' as const;
    if (siblingDepth < depth) {
      parent ??= isListItem(sibling) ? sibling : undefined;

      return 'stop' as const;
    }

    return isListItem(sibling) &&
      compatible(
        sibling,
        listType,
        style,
        heading,
        headingType,
        matchStyle,
        scheme
      )
      ? sibling
      : ('stop' as const);
  };

  const previous = walkSiblings(state, path, 'previous', sameDepth);

  if (previous) return previous;
  if (parent) return parent;
  if (walk === 'previous') return undefined;

  const following = walkSiblings(state, path, 'next', sameDepth);

  return following;
};

const newListIdentity = (): ListIdentity => ({
  listId: createListId(),
  listLevels: undefined,
});

export const resolveListIdentity = (
  state: NodeReader,
  path: Path,
  next: ListJoinTarget,
  scheme?: ListStyleScheme
): ListIdentity => {
  const joined = findJoiningListItem(state, path, next, { scheme });

  if (!joined) return newListIdentity();

  const { listId, listLevels } = identityOf(joined);

  return {
    listId,
    listLevels: joined.listType === next.listType ? listLevels : undefined,
  };
};

export const joinInsertedListItem = (
  tx: Pick<EditorUpdateTransaction, 'nodes'>,
  [node, path]: NodeEntry<Element>,
  headingType: string | undefined,
  scheme?: ListStyleScheme
) => {
  const { listId, listLevels } = resolveListIdentity(
    tx,
    path,
    {
      depth: listItemDepth(node),
      heading: headingType !== undefined && node.type === headingType,
      headingType,
      listType: node.listType as ListType,
      style: getElementListStyle(node, scheme),
    },
    scheme
  );

  if (listId !== undefined) {
    tx.nodes.set(
      { listId, ...(listLevels === undefined ? {} : { listLevels }) },
      { at: path }
    );
  }
};

type LevelStyle = Readonly<{ style: string | undefined }>;

/**
 * The marker style each moved list item takes at its new depth, keyed by the
 * item as read before the move, for the items whose style changes. A level's
 * style is the style of the nearest item of the same list and list type at
 * that depth within the sibling walk, preferring one with no shallower item of
 * its list between them, then one before over one after. Failing that, the
 * item keeps its style. A moved item passes on the level style it found, never
 * its own old style.
 */
export const planMovedListStyles = (
  state: NodeReader,
  moved: ReadonlyArray<Readonly<{ node: Element; path: Path }>>,
  offset: 1 | -1,
  scheme?: ListStyleScheme
) => {
  const moving = new Set(moved.map(({ node }) => node));
  const planned = new Map<Element, LevelStyle | null>();
  const changes = new Map<Element, LevelStyle>();
  const depthOf = (node: Element) =>
    listDepth(node) + (moving.has(node) ? offset : 0);

  for (const { node, path } of moved) {
    const depth = depthOf(node);

    if (!isListItem(node) || node.listType === 'task' || depth < 1) continue;

    const listId = listIdOf(node);
    const find = (direction: 'next' | 'previous') => {
      let unbroken = true;
      const source = walkSiblings(state, path, direction, (sibling) => {
        if (!isListItem(sibling) || listIdOf(sibling) !== listId) {
          return 'skip';
        }

        const siblingDepth = depthOf(sibling);

        if (siblingDepth < 1 || siblingDepth > depth) return 'skip';
        if (siblingDepth < depth) {
          unbroken = false;

          return 'skip';
        }

        return sibling.listType === node.listType &&
          (!moving.has(sibling) || planned.has(sibling))
          ? sibling
          : 'skip';
      });

      return source && { unbroken, source };
    };
    const before = find('previous');
    const after = before?.unbroken ? undefined : find('next');
    const found =
      [before, after].find((side) => side?.unbroken) ?? before ?? after;
    const level = found
      ? moving.has(found.source)
        ? (planned.get(found.source) ?? null)
        : { style: getElementListStyle(found.source, scheme) }
      : null;

    planned.set(node, level);

    if (level && level.style !== getElementListStyle(node, scheme)) {
      changes.set(node, level);
    }
  }

  return changes;
};

export type ListLanding =
  | Readonly<{
      /** The block where the content lands, which stays (`kept`) or which the content replaces (`replaced`). */
      block: Element | undefined;
      kind: 'kept' | 'replaced';
    }>
  | Readonly<{
      /** An empty line the content replaces; the content's first list may join a list above it. */
      kind: 'line';
      line: NodeEntry<Element>;
    }>;

export const landListContent = <N extends Descendant>(
  state: NodeReader,
  content: readonly N[],
  landing: ListLanding,
  {
    headingType,
    placement,
    scheme,
  }: Readonly<{
    headingType: string | undefined;
    placement: 'land' | 'move' | 'paste';
    scheme?: ListStyleScheme;
  }>
): ReadonlyArray<Element | N> => {
  const sourceOf = (node: Element) =>
    typeof node.listId === 'string' ? node.listId : '';
  const heads = new Map<string, Element>();
  let first: Element | undefined;
  const scan = (nodes: readonly Descendant[], top: boolean) => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      if (isListItem(node)) {
        const source = sourceOf(node);

        if (!heads.has(source)) heads.set(source, node);
        if (top) first ??= node;
      }
      scan(node.children, false);
    }
  };

  scan(content, true);

  const into = landing.kind === 'line' ? landing.line[0] : landing.block;
  const land = placement === 'land';
  const move = placement === 'move';
  const shift = land && into ? listItemDepth(into) - 1 : 0;

  if (heads.size === 0 && shift === 0) return content;

  const joinedSource = first && sourceOf(first);
  let anchor: Element | undefined;

  if (first) {
    const listType = first.listType as ListType;
    const style = getElementListStyle(first, scheme);
    const heading = headingType !== undefined && first.type === headingType;

    anchor =
      landing.kind === 'line'
        ? findJoiningListItem(
            state,
            landing.line[1],
            {
              depth: land ? listItemDepth(landing.line[0]) : 1,
              matchStyle: land,
              heading,
              headingType,
              listType,
              style,
            },
            { scheme, walk: 'previous' }
          )
        : into &&
            isListItem(into) &&
            compatible(
              into,
              listType,
              style,
              heading,
              headingType,
              land,
              scheme
            )
          ? into
          : undefined;
  }

  const joined = anchor && identityOf(anchor);
  const landingDepth = into && isListItem(into) ? listItemDepth(into) : 1;
  const depths = new Map<Element, number>();
  const ancestors: Array<{ source: number; landed: number }> = [];

  if (!land) {
    for (const node of content) {
      if (!ElementApi.isElement(node) || !isListItem(node)) {
        ancestors.length = 0;
        continue;
      }

      const source = listItemDepth(node);

      let parent = ancestors.at(-1);

      while (parent && parent.source >= source) {
        ancestors.pop();
        parent = ancestors.at(-1);
      }

      const landed = parent
        ? parent.landed + source - parent.source
        : landingDepth;

      depths.set(node, landed);
      ancestors.push({ source, landed });
    }
  }

  const fresh = new Map(
    [...heads.keys()].map((source) => [source, createListId()])
  );
  const joinedHead =
    joined && joinedSource !== undefined ? heads.get(joinedSource) : undefined;
  const landElement = (node: Element, top: boolean): Element => {
    const children = node.children.map((child) =>
      ElementApi.isElement(child) ? landElement(child, false) : child
    );
    const pastedDepth = depths.get(node);
    const depth =
      pastedDepth !== undefined
        ? { indent: pastedDepth }
        : top &&
            shift !== 0 &&
            (isListItem(node) || typeof node.indent === 'number')
          ? { indent: listItemDepth(node) + shift }
          : {};

    if (!isListItem(node)) return { ...node, ...depth, children };

    const {
      listId: _listId,
      listStyle,
      listLevels,
      listRestart,
      listStart,
      ...rest
    } = node;
    const source = sourceOf(node);
    const { listId, listLevels: levels } =
      joined && source === joinedSource
        ? joined
        : move
          ? identityOf(node)
          : { listId: fresh.get(source), listLevels };
    const levelOffset =
      depth.indent === undefined ? 0 : depth.indent - listItemDepth(node);
    const landedLevels =
      !(joined && source === joinedSource) &&
      !move &&
      levelOffset !== 0 &&
      isListLevels(levels)
        ? rebaseListLevels(levels, levelOffset)
        : levels;
    const style =
      !land &&
      joined &&
      source === joinedSource &&
      pastedDepth === landingDepth &&
      node.listType === anchor?.listType
        ? anchor?.listStyle
        : listStyle;
    const starts =
      land && node === joinedHead
        ? landing.kind === 'replaced'
          ? {
              listRestart: landing.block?.listRestart,
              listStart: landing.block?.listStart,
            }
          : { listRestart, listStart: undefined }
        : { listRestart, listStart };

    return {
      ...rest,
      ...depth,
      children,
      ...(listId === undefined ? {} : { listId }),
      ...(style === undefined ? {} : { listStyle: style }),
      ...(landedLevels === undefined ? {} : { listLevels: landedLevels }),
      ...(starts.listRestart === undefined
        ? {}
        : { listRestart: starts.listRestart }),
      ...(starts.listStart === undefined
        ? {}
        : { listStart: starts.listStart }),
    };
  };

  return content.map((node) =>
    ElementApi.isElement(node) ? landElement(node, true) : node
  );
};

export const withFreshContainedLists = <N extends Descendant>(
  content: readonly N[]
): readonly N[] => {
  const topLevelListIds = new Set(
    content.flatMap((node) =>
      ElementApi.isElement(node) && isListItem(node)
        ? [listIdOf(node) ?? '']
        : []
    )
  );
  const fresh = new Map<string, string>();
  let changed = false;
  const visit = (node: Element, top = false): Element => {
    const children = node.children.map((child) =>
      ElementApi.isElement(child) ? visit(child) : child
    );
    const source = listIdOf(node) ?? '';
    if (top || !isListItem(node) || topLevelListIds.has(source)) {
      return { ...node, children };
    }
    let listId = fresh.get(source);
    if (!listId) {
      listId = createListId();
      fresh.set(source, listId);
    }
    changed = true;
    return { ...node, children, listId };
  };
  const landed = content.map((node) =>
    ElementApi.isElement(node) ? (visit(node, true) as unknown as N) : node
  );
  return changed ? landed : content;
};

export const adoptMetrics = { visited: 0 };

type CopiedItem = Readonly<{ node: Element; path: Path }>;

type ListJoin = Readonly<{ anchor: Element; source: string; start: unknown }>;

export const adoptListBlocks = (
  state: Pick<EditorCoreStateView, 'nodes' | 'view'>,
  { edge, from, intent, payload, target: [, targetPath] }: TransferAdoptInput,
  patches: readonly TransferPatch[],
  {
    headingType,
    scheme,
  }: Readonly<{
    headingType: string | undefined;
    scheme?: ListStyleScheme;
  }>
): readonly TransferPatch[] => {
  const move = intent === 'move';
  const moving = new Set<Descendant>(move ? payload.nodes : []);
  const lists = new Map<string, CopiedItem[]>();
  const top: string[] = [];
  const sourceOf = (node: Element) =>
    typeof node.listId === 'string' ? node.listId : '';
  const scan = (nodes: readonly Descendant[], parentPath: Path) => {
    nodes.forEach((node, index) => {
      if (!ElementApi.isElement(node)) return;

      const path = [...parentPath, index];

      if (isListItem(node)) {
        const source = sourceOf(node);

        const items = lists.get(source);

        if (items) items.push({ node, path });
        else lists.set(source, [{ node, path }]);
        if (parentPath.length === 0) top.push(source);
      }
      scan(node.children, path);
    });
  };

  scan(payload.nodes, []);
  if (lists.size === 0) return patches;

  const levels = new Map(
    [...lists].map(([source, items]) => [
      source,
      items.reduce(
        (level, { node }) => Math.min(level, listItemDepth(node)),
        Number.POSITIVE_INFINITY
      ),
    ])
  );
  const levelOf = (source: string) =>
    levels.get(source) ?? Number.POSITIVE_INFINITY;
  const joinable = (source: string) =>
    !(lists.get(source) ?? [])
      .slice(1)
      .some(
        ({ node }) =>
          Object.hasOwn(node, 'listRestart') || Object.hasOwn(node, 'listStart')
      );
  const topLevelEdgeItem = (source: string, side: 'end' | 'start') => {
    const items = lists.get(source) ?? [];
    const atTopLevel = ({ node }: CopiedItem) =>
      listItemDepth(node) === levelOf(source);

    return (
      side === 'start' ? items.find(atTopLevel) : items.findLast(atTopLevel)
    )?.node;
  };
  const matches = (candidate: Element, node: Element | undefined) =>
    !!node &&
    compatible(
      candidate,
      node.listType as ListType,
      undefined,
      headingType !== undefined && node.type === headingType,
      headingType,
      false,
      scheme
    );
  const siblings = state.nodes.children(targetPath.slice(0, -1));
  const gap = (targetPath.at(-1) as number) + (edge === 'after' ? 1 : 0);
  const nearestNotDeeper = (step: -1 | 1, depth: number) => {
    for (
      let index = step < 0 ? gap - 1 : gap;
      index >= 0 && index < siblings.length;
      index += step
    ) {
      adoptMetrics.visited += 1;

      const sibling = siblings[index];

      if (moving.has(sibling)) continue;
      if (!ElementApi.isElement(sibling)) return undefined;
      if (listItemDepth(sibling) <= depth) {
        return {
          shallower: listItemDepth(sibling) < depth,
          sibling,
        };
      }
    }

    return undefined;
  };
  const first = top[0];
  const last = top.at(-1);
  const lastNode = payload.nodes.at(-1);
  const endsInListItem = ElementApi.isElement(lastNode) && isListItem(lastNode);
  const before =
    first !== undefined && (move || joinable(first))
      ? nearestNotDeeper(-1, levelOf(first))
      : undefined;
  const afterOf = () =>
    last === undefined ? undefined : nearestNotDeeper(1, levelOf(last));
  const after = move ? afterOf() : undefined;
  const inList = (beside: typeof before, source: string | undefined) =>
    !!beside &&
    isListItem(beside.sibling) &&
    sourceOf(beside.sibling) === source;

  // A move beside its own list stays in it, whatever kind the item beside it
  // is. Lists without ids in two roots are two lists.
  if (
    move &&
    from.read.view.root() === state.view.root() &&
    (inList(before, first) || inList(after, last))
  ) {
    return patches;
  }

  const joinBefore = (): ListJoin | undefined =>
    first !== undefined &&
    joinable(first) &&
    before &&
    !before.shallower &&
    isListItem(before.sibling) &&
    matches(before.sibling, topLevelEdgeItem(first, 'start'))
      ? { anchor: before.sibling, source: first, start: undefined }
      : undefined;
  const joinAfter = (): ListJoin | undefined => {
    if (last === undefined || !endsInListItem || !joinable(last)) {
      return undefined;
    }

    const beside = move ? after : afterOf();

    return beside &&
      !beside.shallower &&
      isListItem(beside.sibling) &&
      matches(beside.sibling, topLevelEdgeItem(last, 'end')) &&
      !Object.hasOwn(beside.sibling, 'listRestart')
      ? {
          anchor: beside.sibling,
          source: last,
          start: beside.sibling.listStart,
        }
      : undefined;
  };
  const joinUnderShallower = (): ListJoin | undefined =>
    first !== undefined &&
    joinable(first) &&
    before?.shallower &&
    isListItem(before.sibling)
      ? { anchor: before.sibling, source: first, start: undefined }
      : undefined;
  const joined = joinBefore() ?? joinAfter() ?? joinUnderShallower();

  const adopted = [...lists].flatMap(([source, items]): TransferPatch[] => {
    if (joined?.source !== source) {
      if (move) return [];

      const listId = createListId();

      return items.map(({ path }) => ({ at: path, properties: { listId } }));
    }

    const { anchor, start } = joined;
    const { listId, listLevels } = identityOf(anchor);

    return items.map(({ node, path }, index) => ({
      at: path,
      properties: {
        listId,
        ...(node.listType === anchor.listType ? { listLevels } : {}),
        ...(listItemDepth(node) === listItemDepth(anchor) &&
        node.listType === anchor.listType
          ? { listStyle: anchor.listStyle }
          : {}),
        ...(index === 0 ? { listRestart: undefined, listStart: start } : {}),
      },
    }));
  });

  return [...patches, ...adopted];
};

/**
 * The items one toggle changes besides the item itself: its neighbors at the
 * same depth in the same list, of the same kind and heading role, walking past
 * deeper blocks. A forced restart bounds the run: it opens one and ends the
 * one before it.
 */
export const getListRunSiblings = (
  state: NodeReader,
  [node, path]: NodeEntry<Element>,
  headingType: string | undefined
): Array<NodeEntry<Element>> => {
  const depth = listItemDepth(node);
  const heading = headingType !== undefined && node.type === headingType;
  const run: Array<NodeEntry<Element>> = [];
  const inRun = (sibling: Element) =>
    sibling.listType === node.listType &&
    sibling.listId === node.listId &&
    (headingType !== undefined && sibling.type === headingType) === heading;

  for (const direction of ['previous', 'next'] as const) {
    if (direction === 'previous' && Object.hasOwn(node, 'listRestart')) {
      continue;
    }

    let siblingPath = path;

    for (;;) {
      if (direction === 'previous' && !PathApi.hasPrevious(siblingPath)) break;
      siblingPath =
        direction === 'next'
          ? PathApi.next(siblingPath)
          : PathApi.previous(siblingPath);

      const sibling = state.nodes.get(siblingPath, {
        match: ElementApi.isElement,
      });

      if (!sibling) break;

      const [siblingNode] = sibling;
      const siblingDepth = listItemDepth(siblingNode);

      if (siblingDepth > depth) continue;
      if (siblingDepth < depth || !inRun(siblingNode)) break;
      if (direction === 'next') {
        if (Object.hasOwn(siblingNode, 'listRestart')) break;
        run.push(sibling);
      } else {
        run.unshift(sibling);
        if (Object.hasOwn(siblingNode, 'listRestart')) break;
      }
    }
  }

  return run;
};

/**
 * Collects the contiguous multi-depth run of id-less items sharing `node.listType`
 * around `[node, path]`. Stops at non-list blocks, items with an explicit `listId`,
 * or items of another kind at the same or shallower depth.
 */
export const getContiguousIdlessListRun = (
  state: NodeReader,
  [node, path]: NodeEntry<Element>
): Array<NodeEntry<Element>> => {
  const sourceType = node.listType;
  const parentPath = PathApi.parent(path);
  const siblings = state.nodes.children(parentPath);
  const startIndex = path.at(-1) ?? 0;
  const isUnnamed = (candidate: Element) =>
    isListItem(candidate) &&
    (typeof candidate.listId !== 'string' || candidate.listId.length === 0);
  const matches = (candidate: Element) =>
    isUnnamed(candidate) && candidate.listType === sourceType;

  let first = startIndex;

  while (first > 0) {
    const prev = siblings[first - 1];

    if (!ElementApi.isElement(prev) || !isUnnamed(prev)) break;
    if (!matches(prev) && listItemDepth(prev) <= listItemDepth(node)) break;
    first -= 1;
  }

  let last = startIndex;

  while (last + 1 < siblings.length) {
    const next = siblings[last + 1];

    if (!ElementApi.isElement(next) || !isUnnamed(next)) break;
    if (!matches(next) && listItemDepth(next) <= listItemDepth(node)) break;
    last += 1;
  }

  const run: Array<NodeEntry<Element>> = [];

  for (let i = first; i <= last; i += 1) {
    const sibling = siblings[i];

    if (ElementApi.isElement(sibling) && matches(sibling)) {
      run.push([sibling, [...parentPath, i]]);
    }
  }

  return run;
};

export const findContinuedItem = (
  state: NodeReader,
  [node, path]: NodeEntry<Element>,
  scheme?: ListStyleScheme
) => {
  const depth = listItemDepth(node);
  const style = getElementListStyle(node, scheme);

  return walkSiblings(state, path, 'previous', (candidate) => {
    if (!isListItem(candidate)) return 'skip';

    const candidateDepth = listItemDepth(candidate);

    if (candidateDepth < depth) return 'stop';

    return candidateDepth === depth &&
      candidate.listType === 'numbered' &&
      candidate.type === node.type &&
      getElementListStyle(candidate, scheme) === style
      ? candidate
      : 'skip';
  });
};

export const hasNeighborInList = (
  state: NodeReader,
  [node, path]: NodeEntry<Element>
) => {
  const depth = listItemDepth(node);
  const listmate = (sibling: Element) =>
    isListItem(sibling) && sibling.listId === node.listId;

  return (['previous', 'next'] as const).some((direction) =>
    walkSiblings(state, path, direction, (sibling) => {
      if (listmate(sibling)) return sibling;

      return listItemDepth(sibling) < depth ? 'stop' : 'skip';
    })
  );
};

type ListPosition = Readonly<{
  /** Items of the target's list, in document order. */
  items: ReadonlyArray<NodeEntry<Element>>;
  previousCompatible: NodeEntry<Element> | undefined;
  index: number;
}>;

export const readListPosition = (
  children: readonly Descendant[],
  target: Element,
  headingType: string | undefined,
  scheme?: ListStyleScheme
): ListPosition | undefined => {
  const id = target.listId;
  const depth = listItemDepth(target);
  const heading = headingType !== undefined && target.type === headingType;
  const style = getElementListStyle(target, scheme);
  const items: Array<NodeEntry<Element>> = [];
  let previousCompatible: NodeEntry<Element> | undefined;
  let index = -1;
  const visit = (nodes: readonly Descendant[], parentPath: Path) => {
    nodes.forEach((node, offset) => {
      if (!ElementApi.isElement(node)) return;

      const path = [...parentPath, offset];

      if (isListItem(node)) {
        if (node.listId === id) {
          if (node === target) index = items.length;
          items.push([node, path]);
        } else if (
          index < 0 &&
          listItemDepth(node) === depth &&
          compatible(
            node,
            'numbered',
            style,
            heading,
            headingType,
            true,
            scheme
          )
        ) {
          previousCompatible = [node, path];
        }
      }
      visit(node.children, path);
    });
  };

  visit(children, []);

  return index < 0 ? undefined : { index, items, previousCompatible };
};
