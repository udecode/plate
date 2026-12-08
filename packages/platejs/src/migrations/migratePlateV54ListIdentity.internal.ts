import type { AuthoredMark } from '../authored';
import {
  deriveDocumentValue,
  type Descendant,
  type EditorDocumentValue,
  type Element,
  ElementApi,
  MAIN_ROOT_KEY,
  type Value,
} from '../facade';
import type { DocumentMigrationTarget } from './documentMigrations';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  createPropertyOwnership,
  type NodeContext,
} from './migratePlateV54Ownership.internal';

const LIST_TYPES = new Set<unknown>(['bulleted', 'numbered', 'task']);
const LIST_FORMAT_KEYS = new Set(['indent', 'listStyle', 'listType']);

type FormatMark = Extract<AuthoredMark, { kind: 'format' }>;

type ListItemView = Readonly<{
  indent: number;
  isList: boolean;
  listStyle: unknown;
  listType: unknown;
  node: Element;
}>;

const authoredMarksOf = (element: Element): readonly AuthoredMark[] =>
  Array.isArray(element.authored)
    ? (element.authored as readonly AuthoredMark[])
    : [];

const isPendingInsertedBlock = (element: Element): boolean =>
  authoredMarksOf(element).some((mark) => mark.kind === 'insert');

const isPendingDeletedBlock = (element: Element): boolean =>
  authoredMarksOf(element).some((mark) => mark.kind === 'delete');

const listFormatMarkOf = (element: Element): FormatMark | undefined =>
  authoredMarksOf(element).find(
    (mark): mark is FormatMark =>
      mark.kind === 'format' && LIST_FORMAT_KEYS.has(mark.key)
  );

const formatMarkForKey = (
  element: Element,
  key: string
): FormatMark | undefined =>
  authoredMarksOf(element).find(
    (mark): mark is FormatMark => mark.kind === 'format' && mark.key === key
  );

const baselinePropOf = (element: Element, key: string): unknown => {
  const mark = formatMarkForKey(element, key);

  if (!mark) return Reflect.get(element, key);

  return Object.hasOwn(mark, 'before') ? mark.before : undefined;
};

const listRelevantMarkOf = (element: Element): AuthoredMark | undefined =>
  listFormatMarkOf(element) ??
  authoredMarksOf(element).find(
    (mark) => mark.kind === 'insert' || mark.kind === 'delete'
  );

const normalizeIndent = (value: unknown) =>
  typeof value === 'number' ? value : 1;

const normalizeStyle = (listType: unknown, listStyle: unknown) =>
  (listType === 'numbered' && listStyle === 'decimal') ||
  (listType === 'bulleted' && listStyle === 'disc')
    ? undefined
    : listStyle;

const listIdOf = (element: Element) =>
  typeof element.listId === 'string' ? element.listId : undefined;

const collectListIds = (
  nodes: readonly Descendant[],
  used: Set<string>
): void => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;
    const held = listIdOf(node);

    if (held) used.add(held);
    collectListIds(node.children, used);
  }
};

/**
 * Assign deterministic `listId` values to v53 list runs when the target schema
 * declares `listId` via `BaseListPlugin`. Runs once after AST normalization so
 * legacy Toggle enclosures and indent shifts have already settled.
 */
export const assignPlateV54ListIdentity = (
  target: DocumentMigrationTarget,
  document: EditorDocumentValue
): EditorDocumentValue => {
  const { declared, elementType } = resolveV54BuiltIns(target);

  if (declared.list.size === 0) return document;

  const { declares } = createPropertyOwnership(target);
  const headingType = elementType('heading');
  const usedIds = new Set<string>();

  collectListIds(document.children, usedIds);
  for (const rootChildren of Object.values(document.roots ?? {})) {
    collectListIds(rootChildren, usedIds);
  }

  let nextCounter = 0;
  const allocateListId = () => {
    while (usedIds.has(`list.${nextCounter}`)) {
      nextCounter += 1;
    }
    const id = `list.${nextCounter}`;

    usedIds.add(id);
    nextCounter += 1;

    return id;
  };

  let nextFormatMarkIndex = 0;

  const sameRun = (previous: ListItemView, item: ListItemView) =>
    previous.listType === item.listType &&
    normalizeStyle(previous.listType, previous.listStyle) ===
      normalizeStyle(item.listType, item.listStyle) &&
    (previous.node.type === headingType) === (item.node.type === headingType);

  const collectRuns = (items: readonly ListItemView[]): Element[][] => {
    const runs: Element[][] = [];
    const runByIndent = new Map<number, ListItemView[]>();

    for (const item of items) {
      for (const runIndent of runByIndent.keys()) {
        if (runIndent > item.indent) runByIndent.delete(runIndent);
      }

      if (!item.isList) {
        runByIndent.delete(item.indent);
        continue;
      }

      let run = runByIndent.get(item.indent);
      const previous = run?.at(-1);

      if (!run || !previous || !sameRun(previous, item)) {
        run = [];
        runs.push(run as unknown as Element[]);
        runByIndent.set(item.indent, run);
      }
      run.push(item);
    }

    return runs.map((run) =>
      (run as unknown as readonly ListItemView[]).map((item) => item.node)
    );
  };

  const migrateChildren = (
    children: readonly Descendant[],
    context: NodeContext
  ): readonly Descendant[] => {
    const elements = children.filter((node): node is Element =>
      ElementApi.isElement(node)
    );
    const baselineViews: ListItemView[] = [];
    const proposedViews: ListItemView[] = [];

    for (const node of elements) {
      const ownsListId = declares(declared.list, node.type, 'listId', context);

      if (!isPendingInsertedBlock(node)) {
        const listType = baselinePropOf(node, 'listType');

        baselineViews.push({
          indent: normalizeIndent(baselinePropOf(node, 'indent')),
          isList: ownsListId && LIST_TYPES.has(listType),
          listStyle: baselinePropOf(node, 'listStyle'),
          listType,
          node,
        });
      }

      if (!isPendingDeletedBlock(node)) {
        proposedViews.push({
          indent: normalizeIndent(node.indent),
          isList: ownsListId && LIST_TYPES.has(node.listType),
          listStyle: node.listStyle,
          listType: node.listType,
          node,
        });
      }
    }

    const baselineRuns = collectRuns(baselineViews);
    const proposedRuns = collectRuns(proposedViews);

    const baselineIds = new Map<Element, string>();

    for (const run of baselineRuns) {
      let id = run.map(listIdOf).find(Boolean) ?? allocateListId();

      for (const item of run) {
        const held = listIdOf(item);

        if (held) id = held;
        baselineIds.set(item, id);
      }
    }

    const proposedIds = new Map<Element, string>();
    const claimedBaselineIds = new Set<string>();

    for (const run of proposedRuns) {
      const explicitId = run.map(listIdOf).find(Boolean);
      const reusableBaselineId = run
        .map((item) => baselineIds.get(item))
        .find(
          (id): id is string => id !== undefined && !claimedBaselineIds.has(id)
        );
      let id = explicitId ?? reusableBaselineId ?? allocateListId();

      claimedBaselineIds.add(id);

      for (const item of run) {
        const held = listIdOf(item);

        if (held) {
          id = held;
          claimedBaselineIds.add(held);
        }
        proposedIds.set(item, id);
      }
    }

    const findOwningSuggestionMark = (
      elementIndex: number
    ): AuthoredMark | undefined => {
      const own = listFormatMarkOf(elements[elementIndex]);

      if (own) return own;

      for (let i = elementIndex - 1; i >= 0; i -= 1) {
        const mark = listRelevantMarkOf(elements[i]);

        if (mark) return mark;
      }
      for (let i = elementIndex + 1; i < elements.length; i += 1) {
        const mark = listRelevantMarkOf(elements[i]);

        if (mark) return mark;
      }

      return undefined;
    };

    const elementIndexByNode = new Map<Element, number>(
      elements.map((node, index) => [node, index])
    );

    let changed = false;
    const next = children.map((node) => {
      if (!ElementApi.isElement(node)) return node;

      const nested = migrateChildren(node.children, {
        ancestors: [node.type, ...context.ancestors],
        root: context.root,
      });

      const held = listIdOf(node);
      const inserted = isPendingInsertedBlock(node);
      const deleted = isPendingDeletedBlock(node);
      const bId = baselineIds.get(node);
      const pId = proposedIds.get(node);

      let nextListId: string | undefined = held;
      let listIdMark: AuthoredMark | undefined;

      if (inserted) {
        nextListId = held ?? pId;
      } else if (deleted) {
        nextListId = held ?? bId;
      } else if (bId === pId) {
        nextListId = held ?? pId;
      } else {
        nextListId = pId;
        const elementIndex = elementIndexByNode.get(node) ?? -1;
        const sourceMark =
          elementIndex >= 0
            ? findOwningSuggestionMark(elementIndex)
            : undefined;

        if (sourceMark) {
          const markId = `${sourceMark.change}:listId:${nextFormatMarkIndex}`;

          nextFormatMarkIndex += 1;
          listIdMark = {
            at: sourceMark.at,
            author: sourceMark.author,
            ...(bId === undefined ? {} : { before: bId }),
            change: sourceMark.change,
            id: markId,
            key: 'listId',
            kind: 'format',
            write:
              pId === undefined
                ? { kind: 'remove' }
                : { kind: 'set', value: pId },
          };
        }
      }

      const listIdChanged = nextListId !== held;

      if (!listIdChanged && !listIdMark && nested === node.children) {
        return node;
      }

      changed = true;
      const { listId: _droppedListId, ...rest } = node;

      return {
        ...rest,
        ...(nextListId === undefined ? {} : { listId: nextListId }),
        ...(listIdMark
          ? { authored: [...authoredMarksOf(node), listIdMark] }
          : {}),
        children: nested,
      };
    });

    return changed ? next : children;
  };

  const children = migrateChildren(document.children, {
    ancestors: [],
    root: null,
  }) as Value;
  let { roots } = document;

  if (roots) {
    let changed = false;
    const next: Record<string, Value> = {};

    for (const [root, rootChildren] of Object.entries(roots)) {
      next[root] = migrateChildren(rootChildren, {
        ancestors: [],
        root: root === MAIN_ROOT_KEY ? null : root,
      }) as Value;
      if (next[root] !== rootChildren) changed = true;
    }
    if (changed) roots = next;
  }

  if (children === document.children && roots === document.roots) {
    return document;
  }

  return deriveDocumentValue(document, {
    children,
    ...(roots ? { roots } : {}),
  });
};
