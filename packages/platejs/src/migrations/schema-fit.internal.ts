import {
  MAIN_ROOT_KEY,
  isElementNode,
  isNodeSelection,
  isRange,
  isSafeObjectKey,
  isTextNode,
  pathEquals,
  sameValue,
  selectionRoot,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type Path,
  type Point,
  type Range,
  type SchemaIdentity,
  type Selection,
  type TextNode,
} from '../core';
import { fnv1a64, isPlainRecord, rootChildrenOf } from './envelope.internal';
import {
  collectAncestorTypes,
  matchesTarget,
  isValidProperty,
  matchPropertyKey,
  type PropertyRule,
  type RecordSetRule,
  type PropertyQuery,
  type SchemaIndex,
  validateProperty,
} from './schema-builtins.internal';

interface SchemaQueries {
  readonly isInline: (typeOrNode: ElementNode | string) => boolean;
  readonly isOpaqueUnknownElement: (element: ElementNode) => boolean;
  readonly isVoid: (typeOrNode: ElementNode | string) => boolean;
  readonly propertyFn: {
    (query: PropertyQuery): PropertyRule | null;
    (name: string): boolean;
  };
  readonly queryProperty: (query: PropertyQuery) => PropertyRule | null;
}

export const createSchemaQueries = (index: SchemaIndex): SchemaQueries => {
  const { elementProperties, elements, textProperties } = index;

  const isInline = (typeOrNode: ElementNode | string): boolean => {
    const t = typeof typeOrNode === 'string' ? typeOrNode : typeOrNode.type;

    return elements.get(t)?.behavior.inline === true;
  };

  const isVoid = (typeOrNode: ElementNode | string): boolean => {
    const t = typeof typeOrNode === 'string' ? typeOrNode : typeOrNode.type;

    return elements.get(t)?.behavior.void === true;
  };

  const isOpaqueUnknownElement = (element: ElementNode): boolean =>
    !elements.has(element.type);

  const queryProperty = (query: PropertyQuery): PropertyRule | null => {
    const list =
      query.placement === 'text' ? textProperties : elementProperties;
    const el = query.type ? elements.get(query.type) : undefined;
    const groups = el?.groups ?? new Set(['element']);
    const ancestors = query.ancestors ?? [];
    const root = query.root ?? null;
    const parentForbidsContentMarks =
      query.placement === 'text' && el?.behavior.contentMarks === false;

    for (let i = list.length - 1; i >= 0; i -= 1) {
      const prop = list[i];

      if (!matchPropertyKey(prop.key, query.key)) continue;
      if (
        parentForbidsContentMarks &&
        prop.role !== 'metadata' &&
        prop.target === null
      ) {
        continue;
      }
      if (
        matchesTarget(
          prop.target,
          query.type,
          groups,
          ancestors,
          root,
          elements
        )
      ) {
        return prop;
      }
    }

    return null;
  };

  function propertyFn(query: PropertyQuery): PropertyRule | null;
  function propertyFn(name: string): boolean;
  function propertyFn(
    queryOrName: PropertyQuery | string
  ): PropertyRule | null | boolean {
    if (typeof queryOrName === 'string') {
      return (
        isSafeObjectKey(queryOrName) &&
        queryOrName !== 'children' &&
        queryOrName !== 'text'
      );
    }

    return queryProperty(queryOrName);
  }

  return {
    isInline,
    isOpaqueUnknownElement,
    isVoid,
    propertyFn,
    queryProperty,
  };
};

export const createAssertDocument = (
  index: SchemaIndex,
  queryProperty: SchemaQueries['queryProperty']
): ((doc: DocumentValue) => DocumentValue) => {
  const { elementProperties, elements, unknownPolicy } = index;

  const collectAllowedNamedRoots = (doc: DocumentValue): Set<string> => {
    const allowed = new Set<string>();
    const visit = (nodes: readonly Descendant[]) => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        const elDef = elements.get(node.type);
        const { childRoots } = node as Record<string, unknown>;

        if (elDef && isPlainRecord(childRoots)) {
          for (const [slot, rootKey] of Object.entries(childRoots)) {
            if (
              typeof rootKey === 'string' &&
              Object.hasOwn(elDef.contentRoots, slot)
            ) {
              allowed.add(rootKey);
            }
          }
        }
        visit(node.children);
      }
    };

    visit(doc.children);
    for (const rootChildren of Object.values(doc.roots ?? {})) {
      visit(rootChildren);
    }

    return allowed;
  };

  return (doc: DocumentValue): DocumentValue => {
    if (
      doc.meta &&
      isPlainRecord(doc.meta) &&
      Object.hasOwn(doc.meta, '__proto__')
    ) {
      throw new Error('Document metadata cannot hold the key "__proto__".');
    }
    if (doc.roots && isPlainRecord(doc.roots)) {
      const allowedRoots =
        unknownPolicy === 'reject' ? collectAllowedNamedRoots(doc) : null;

      for (const rootKey of Object.keys(doc.roots)) {
        if (rootKey.length === 0 || !isSafeObjectKey(rootKey)) {
          throw new Error(`Invalid document root key ${rootKey}.`);
        }
        if (allowedRoots && !allowedRoots.has(rootKey)) {
          throw new Error(`Undeclared editor root "${rootKey}".`);
        }
      }
    }

    const uniqueValues = new Map<string, Set<unknown>>();

    const validateNodes = (
      nodes: readonly Descendant[],
      ancestors: readonly string[],
      root: string | null
    ) => {
      const parentType = ancestors[0];

      for (const node of nodes) {
        if (isTextNode(node)) {
          for (const [k, v] of Object.entries(node)) {
            if (k === 'text') continue;
            const prop = queryProperty({
              ancestors: ancestors.slice(1),
              key: k,
              placement: 'text',
              root,
              type: parentType,
            });

            if (prop) {
              validateProperty(prop, v, k, 'text');
            } else if (unknownPolicy === 'reject') {
              throw new Error(
                `Unknown text property "${k}" in closed editor schema.`
              );
            }
          }
          continue;
        }
        if (!isElementNode(node)) throw new Error('Invalid document node.');

        const elDef = elements.get(node.type);

        if (!elDef && unknownPolicy === 'reject') {
          throw new Error(`Unknown element type "${node.type}".`);
        }

        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' || k === 'children' || k === 'id') continue;
          if (
            k === 'childRoots' &&
            elDef &&
            Object.keys(elDef.contentRoots).length > 0
          ) {
            continue;
          }
          const prop = queryProperty({
            ancestors,
            key: k,
            placement: 'element',
            root,
            type: node.type,
          });

          if (prop) {
            validateProperty(prop, v, k, 'element');
            if (prop.unique) {
              let seen = uniqueValues.get(prop.id);

              if (!seen) {
                seen = new Set();
                uniqueValues.set(prop.id, seen);
              }
              if (seen.has(v)) {
                throw new Error(
                  `Duplicate unique element property "${k}" value "${String(v)}".`
                );
              }
              seen.add(v);
            }
          } else if (unknownPolicy === 'reject') {
            throw new Error(
              `Unknown element property "${k}" on "${node.type}".`
            );
          }
        }

        if (elDef) {
          for (const prop of elementProperties) {
            if (!prop.value.required || typeof prop.key !== 'string') continue;
            if (
              !matchesTarget(
                prop.target,
                node.type,
                elDef.groups,
                ancestors,
                root,
                elements
              )
            ) {
              continue;
            }
            if (!Object.hasOwn(node, prop.key)) {
              throw new Error(
                `Missing required element property "${prop.key}" on "${node.type}".`
              );
            }
          }
        }

        validateNodes(node.children, [node.type, ...ancestors], root);
      }
    };

    validateNodes(doc.children, [], null);
    if (doc.roots) {
      for (const [rootKey, rootChildren] of Object.entries(doc.roots)) {
        validateNodes(rootChildren, [], rootKey);
      }
    }

    return doc;
  };
};

const pruneNamedByRecords = (
  records: DocumentValue['records'],
  recordSets: ReadonlyMap<string, RecordSetRule>
): Readonly<{ pruned: boolean; records: DocumentValue['records'] }> => {
  if (!records) return { pruned: false, records };

  let pruned = false;
  const filteredRecords: Record<
    string,
    Record<string, Readonly<Record<string, unknown>>>
  > = {};

  for (const [setName, setEntries] of Object.entries(records)) {
    const spec = recordSets.get(setName);

    if (spec?.namedBy) {
      const ownerSet = records[spec.namedBy.set];
      const keptNames = new Set<string>();

      if (ownerSet) {
        for (const ownerRec of Object.values(ownerSet)) {
          for (const n of spec.namedBy.names(ownerRec)) keptNames.add(n);
        }
      }
      const keptEntries: Record<string, Readonly<Record<string, unknown>>> = {};

      for (const [recId, recVal] of Object.entries(setEntries)) {
        if (keptNames.has(recId)) {
          Object.defineProperty(keptEntries, recId, {
            configurable: true,
            enumerable: true,
            value: recVal,
            writable: true,
          });
        } else {
          pruned = true;
        }
      }
      filteredRecords[setName] = keptEntries;
    } else {
      filteredRecords[setName] = setEntries;
    }
  }

  return pruned
    ? { pruned: true, records: filteredRecords }
    : { pruned: false, records };
};

export const createLandTextPropertiesAt =
  (index: SchemaIndex, queryProperty: SchemaQueries['queryProperty']) =>
  (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ): Readonly<Record<string, unknown>> => {
    const rootChildren = rootChildrenOf(at.value, at.root) ?? [];
    const [parentType, ...restAncestors] = collectAncestorTypes(
      rootChildren,
      at.path
    );
    const out: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(marks)) {
      const prop = queryProperty({
        ancestors: restAncestors,
        key: k,
        placement: 'text',
        root: at.root === MAIN_ROOT_KEY ? null : at.root,
        type: parentType,
      });

      if (!prop) {
        // Declared marks disallowed at this target drop on landing; undeclared marks pass through for downstream migration steps.
        const declaredAnywhere = index.textProperties.some((candidate) =>
          matchPropertyKey(candidate.key, k)
        );

        if (!declaredAnywhere) out[k] = v;
        continue;
      }
      if (isValidProperty(prop, v)) out[k] = v;
    }

    return Object.freeze(out);
  };

export const assertUniqueElementIds = (value: DocumentValue): void => {
  const seen = new Map<string, string>();
  const visit = (
    nodes: readonly Descendant[],
    root: string,
    prefix: readonly number[]
  ) => {
    nodes.forEach((node, index) => {
      if (!isElementNode(node)) return;
      const path = [...prefix, index];

      if (typeof node.id === 'string' && node.id.length > 0) {
        const loc = `${root}:[${path}]`;
        const existing = seen.get(node.id);

        if (existing) {
          throw new Error(
            `Duplicate element ID "${node.id}" at ${existing} and ${loc}.`
          );
        }
        seen.set(node.id, loc);
      }
      visit(node.children, root, path);
    });
  };

  visit(value.children, 'main', []);
  for (const [root, children] of Object.entries(value.roots ?? {})) {
    visit(children, root, []);
  }
};

export const createVerifyCompatiblePersistedLoad =
  (assertDocument: (doc: DocumentValue) => DocumentValue) =>
  <T>(
    _sourceSchema: SchemaIdentity,
    run: () => Readonly<{
      completed: DocumentValue;
      fitted: DocumentValue;
      inputRecords?: DocumentValue['records'];
      repaired: DocumentValue;
      repairs?: ReadonlyArray<{ code: string; impact: string }>;
      result: T;
    }>
  ): T => {
    try {
      const out = run();

      if (out.repairs?.some((r) => r.impact === 'lossy')) {
        throw new Error(
          'Persisted document does not match current schema (lossy repair required).'
        );
      }
      assertDocument(out.completed);

      return out.result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);

      if (msg.includes('does not match current schema')) throw error;
      throw new Error(
        `Persisted document does not match current schema: ${msg}`,
        { cause: error }
      );
    }
  };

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
  index: SchemaIndex,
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
            !matchesTarget(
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
