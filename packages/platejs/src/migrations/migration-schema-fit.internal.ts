import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  type Range,
  sameValue,
  type Selection,
  type TextNode,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  pathEquals,
  selectionRoot,
} from '../core';
import { fnv1a64, isPlainRecord } from './migration-envelope.internal';
import {
  evaluateSchemaTarget,
  type MigrationSchemaIndex,
} from './migration-schema-types.internal';
import {
  pruneNamedByRecords,
  type SchemaQueries,
} from './migration-schema-validate.internal';

const equalTextMarks = (a: TextNode, b: TextNode): boolean => {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );

  return (
    aKeys.length === bKeys.length && aKeys.every((k) => sameValue(a[k], b[k]))
  );
};

const createElementIdMinter = (
  doc: DocumentValue,
  idSeed: string,
  mode: 'fill' | 'mint'
): ((el: ElementNode) => ElementNode) => {
  if (mode !== 'mint') return (el) => el;
  const existing = new Set<string>();
  const collect = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        existing.add(node.id);
      }
      collect(node.children);
    }
  };

  collect(doc.children);
  for (const rootChildren of Object.values(doc.roots ?? {})) {
    collect(rootChildren);
  }

  const prefix = fnv1a64(idSeed).toString(36).padStart(8, '0');
  let seq = 0;

  return (el) => {
    const rawId = (el as Record<string, unknown>).id;

    if (
      typeof rawId === 'string' &&
      rawId.length > 0 &&
      !/^fill\.\d+$/.test(rawId)
    ) {
      return el;
    }
    let candidate = `${prefix}.${seq}`;

    while (existing.has(candidate)) {
      seq += 1;
      candidate = `${prefix}.${seq}`;
    }
    existing.add(candidate);
    seq += 1;

    return { ...el, id: candidate };
  };
};

export const createFitDocument = (
  index: MigrationSchemaIndex,
  queries: Pick<SchemaQueries, 'isInline'>,
  assertDocument: (doc: DocumentValue) => DocumentValue
) => {
  const {
    elementProperties,
    elements,
    recordSets,
    schemaConfig,
    schemaIdentity,
  } = index;
  const { isInline } = queries;
  const tableType = elements.has('table') ? 'table' : undefined;
  const tableRowType = elements.has('tableRow') ? 'tableRow' : undefined;
  const tableCellType = elements.has('tableCell') ? 'tableCell' : undefined;

  return (
    doc: DocumentValue,
    options: Readonly<{
      elementIds?: 'fill' | 'mint';
      ranges?: readonly Range[];
      selection?: Readonly<{ root: string; selection: NonNullable<Selection> }>;
    }> = {}
  ): Readonly<{
    document: DocumentValue;
    ranges: ReadonlyArray<Range | null>;
    repairs: ReadonlyArray<{ code: string; impact: string }>;
    selection?: NonNullable<Selection>;
  }> => {
    const repairs: Array<{ code: string; impact: string }> = [];
    const rootCfg = isPlainRecord(schemaConfig?.root)
      ? schemaConfig.root
      : null;
    const defaultBlockType =
      Array.isArray(rootCfg?.types) && typeof rootCfg.types[0] === 'string'
        ? rootCfg.types[0]
        : 'paragraph';
    const rootMin =
      typeof rootCfg?.min === 'number' && rootCfg.min > 0 ? rootCfg.min : 1;

    const ensureElementId = createElementIdMinter(
      doc,
      `${schemaIdentity.id ?? 'doc'}:${schemaIdentity.version ?? 1}:${doc.children.length}`,
      options.elementIds ?? 'fill'
    );
    const leafMap = new Map<
      string,
      Readonly<{ offsetDelta: number; path: Path }>
    >();
    const elemMap = new Map<string, Path>();
    const pk = (root: string, path: readonly number[]) =>
      `${root}:${path.join('.')}`;

    const normalizeInlineItems = (
      items: ReadonlyArray<Readonly<{ fromPath: Path; node: Descendant }>>,
      toParent: Path,
      root: string,
      ancestors: readonly string[],
      recordRepairs: boolean
    ): Descendant[] => {
      if (items.length === 0) return [{ text: '' }];
      const out: Descendant[] = [];
      let mergedAny = false;
      let paddedAny = false;

      for (const { fromPath, node } of items) {
        const prev = out.at(-1);

        if (isTextNode(node)) {
          if (prev && isTextNode(prev) && equalTextMarks(prev, node)) {
            out[out.length - 1] = { ...prev, text: prev.text + node.text };
            leafMap.set(pk(root, fromPath), {
              offsetDelta: prev.text.length,
              path: [...toParent, out.length - 1],
            });
            mergedAny = true;
            continue;
          }
          const toPath = [...toParent, out.length];

          if (!pathEquals(fromPath, toPath)) {
            leafMap.set(pk(root, fromPath), { offsetDelta: 0, path: toPath });
          }
          out.push(node);
          continue;
        }
        if (!prev || !isTextNode(prev)) {
          out.push({ text: '' });
          paddedAny = true;
        }
        out.push(
          fitElement(node, fromPath, [...toParent, out.length], root, ancestors)
        );
      }

      const lastOut = out.at(-1);

      if (lastOut !== undefined && !isTextNode(lastOut)) {
        out.push({ text: '' });
        paddedAny = true;
      }
      if (recordRepairs) {
        if (mergedAny) repairs.push({ code: 'merge-text', impact: 'lossless' });
        if (paddedAny) repairs.push({ code: 'pad-inline', impact: 'lossless' });
      }

      return out;
    };

    const fitElement = (
      element: ElementNode,
      fromPath: Path,
      toPath: Path,
      root: string,
      ancestors: readonly string[]
    ): ElementNode => {
      const elDef = elements.get(element.type);
      const childAncestors = [element.type, ...ancestors];
      const hasOnlyInlineOrText = element.children.every(
        (c) => isTextNode(c) || (isElementNode(c) && isInline(c))
      );
      const expectsBlocks =
        elDef !== undefined &&
        !elDef.behavior.void &&
        !elDef.behavior.inline &&
        !elDef.content.allowsText;

      const nextChildren = expectsBlocks
        ? fitBlockList(
            element.children,
            fromPath,
            toPath,
            root,
            childAncestors,
            elDef.content.default && typeof elDef.content.default === 'object'
              ? elDef.content.default.type
              : defaultBlockType,
            elDef.content.min
          )
        : elDef?.content.allowsText ||
            hasOnlyInlineOrText ||
            element.children.length === 0
          ? normalizeInlineItems(
              element.children.map((node, i) => ({
                fromPath: [...fromPath, i],
                node,
              })),
              toPath,
              root,
              childAncestors,
              true
            )
          : fitBlockList(
              element.children,
              fromPath,
              toPath,
              root,
              childAncestors,
              defaultBlockType,
              0
            );

      let withProps: ElementNode =
        nextChildren === element.children
          ? element
          : { ...element, children: nextChildren };

      if (elDef) {
        let patched: Record<string, unknown> | null = null;

        for (const prop of elementProperties) {
          if (
            typeof prop.key !== 'string' ||
            prop.value.omitDefault === true ||
            !Object.hasOwn(prop.value, 'default') ||
            prop.value.default === undefined ||
            Object.hasOwn(withProps, prop.key) ||
            !evaluateSchemaTarget(
              prop.target,
              withProps.type,
              elDef.groups,
              ancestors,
              root === MAIN_ROOT_KEY ? null : root,
              elements
            )
          ) {
            continue;
          }
          patched ??= { ...withProps };
          patched[prop.key] = prop.value.default;
        }
        if (patched) withProps = patched as ElementNode;
      }

      const withId = ensureElementId(withProps);

      if (!pathEquals(fromPath, toPath)) {
        elemMap.set(pk(root, fromPath), toPath);
      }

      return withId;
    };

    const wrapTopLevelTable = (
      node: ElementNode,
      fromPath: Path,
      toPath: Path,
      root: string,
      ancestors: readonly string[]
    ): ElementNode | null => {
      if (ancestors.length !== 0 || !tableType || !tableRowType) return null;
      if (tableCellType && node.type === tableCellType) {
        const cell = fitElement(node, fromPath, [...toPath, 0, 0], root, [
          tableRowType,
          tableType,
        ]);

        repairs.push({ code: 'wrap-table-cell', impact: 'lossless' });

        return ensureElementId({
          children: [ensureElementId({ children: [cell], type: tableRowType })],
          type: tableType,
        });
      }
      if (node.type === tableRowType) {
        const row = fitElement(node, fromPath, [...toPath, 0], root, [
          tableType,
        ]);

        repairs.push({ code: 'wrap-table-row', impact: 'lossless' });

        return ensureElementId({ children: [row], type: tableType });
      }

      return null;
    };

    const fitBlockList = (
      nodes: readonly Descendant[],
      fromParent: Path,
      toParent: Path,
      root: string,
      ancestors: readonly string[],
      wrapType: string,
      minBlocks: number
    ): Descendant[] => {
      const out: Descendant[] = [];
      let pendingInline: Array<
        Readonly<{ fromIndex: number; node: Descendant }>
      > = [];

      const flushInline = () => {
        if (pendingInline.length === 0) return;
        const children = normalizeInlineItems(
          pendingInline.map(({ fromIndex, node }) => ({
            fromPath: [...fromParent, fromIndex],
            node,
          })),
          [...toParent, out.length],
          root,
          [wrapType, ...ancestors],
          false
        );

        repairs.push({ code: 'wrap-inline', impact: 'lossless' });
        out.push(ensureElementId({ children, type: wrapType }));
        pendingInline = [];
      };

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];

        if (isTextNode(node) || (isElementNode(node) && isInline(node))) {
          pendingInline.push({ fromIndex: i, node });
          continue;
        }
        flushInline();
        const fromPath = [...fromParent, i];
        const toPath = [...toParent, out.length];

        out.push(
          wrapTopLevelTable(node, fromPath, toPath, root, ancestors) ??
            fitElement(node, fromPath, toPath, root, ancestors)
        );
      }
      flushInline();

      while (out.length < minBlocks) {
        out.push(ensureElementId({ children: [{ text: '' }], type: wrapType }));
      }

      return out;
    };

    const nextChildren = fitBlockList(
      doc.children,
      [],
      [],
      MAIN_ROOT_KEY,
      [],
      defaultBlockType,
      rootMin
    );
    const nextRoots = doc.roots
      ? Object.fromEntries(
          Object.entries(doc.roots).map(([rootKey, rootChildren]) => [
            rootKey,
            fitBlockList(
              rootChildren,
              [],
              [],
              rootKey,
              [],
              defaultBlockType,
              0
            ),
          ])
        )
      : undefined;

    const pruned = pruneNamedByRecords(doc.records, recordSets);

    if (pruned.pruned) repairs.push({ code: 'prune-records', impact: 'lossy' });

    const fittedDoc: DocumentValue = {
      children: nextChildren,
      ...(doc.meta !== undefined ? { meta: doc.meta } : {}),
      ...(pruned.records !== undefined ? { records: pruned.records } : {}),
      ...(nextRoots !== undefined ? { roots: nextRoots } : {}),
    };

    assertDocument(fittedDoc);

    const mapPoint = (point: Point): Point => {
      const hit = leafMap.get(pk(point.root ?? MAIN_ROOT_KEY, point.path));

      return hit
        ? {
            ...(point.root !== undefined ? { root: point.root } : {}),
            offset: point.offset + hit.offsetDelta,
            path: [...hit.path],
          }
        : point;
    };

    const mappedRanges: Array<Range | null> = (options.ranges ?? []).map(
      (r) => ({
        anchor: mapPoint(r.anchor),
        focus: mapPoint(r.focus),
      })
    );

    let mappedSelection: NonNullable<Selection> | undefined;

    if (options.selection) {
      const sel = options.selection.selection;

      if (isRange(sel)) {
        mappedSelection = {
          ...sel,
          anchor: mapPoint(sel.anchor),
          focus: mapPoint(sel.focus),
        };
      } else if (isNodeSelection(sel)) {
        const root = selectionRoot(sel) ?? MAIN_ROOT_KEY;
        const mapNodePath = (p: Path) => elemMap.get(pk(root, p)) ?? p;

        mappedSelection = {
          ...sel,
          ...(sel.anchorPath !== undefined
            ? { anchorPath: mapNodePath(sel.anchorPath) }
            : {}),
          ...(sel.focusPath !== undefined
            ? { focusPath: mapNodePath(sel.focusPath) }
            : {}),
          paths: sel.paths.map(mapNodePath),
        };
      } else {
        mappedSelection = sel;
      }
    }

    return {
      document: fittedDoc,
      ranges: mappedRanges,
      repairs,
      ...(mappedSelection !== undefined ? { selection: mappedSelection } : {}),
    };
  };
};
