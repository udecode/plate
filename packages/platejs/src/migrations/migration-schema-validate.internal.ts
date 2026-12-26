import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isSafeObjectKey,
  MAIN_ROOT_KEY,
  type Path,
  type SchemaIdentity,
  isElementNode,
  isTextNode,
} from '../core';
import {
  isPlainRecord,
  readDocumentRootChildren,
} from './migration-envelope.internal';
import {
  collectAncestorTypes,
  type CompiledMigrationProperty,
  type CompiledRecordSetSpec,
  evaluateSchemaTarget,
  isValueValidForProperty,
  matchPropertyKey,
  type MigrationPropertyQuery,
  type MigrationSchemaIndex,
  validatePropertyValueStrict,
} from './migration-schema-types.internal';

export interface SchemaQueries {
  readonly isInline: (typeOrNode: ElementNode | string) => boolean;
  readonly isOpaqueUnknownElement: (element: ElementNode) => boolean;
  readonly isVoid: (typeOrNode: ElementNode | string) => boolean;
  readonly propertyFn: {
    (query: MigrationPropertyQuery): CompiledMigrationProperty | null;
    (name: string): boolean;
  };
  readonly queryProperty: (
    query: MigrationPropertyQuery
  ) => CompiledMigrationProperty | null;
}

export const createSchemaQueries = (
  index: MigrationSchemaIndex
): SchemaQueries => {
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

  const queryProperty = (
    query: MigrationPropertyQuery
  ): CompiledMigrationProperty | null => {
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
        evaluateSchemaTarget(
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

  function propertyFn(
    query: MigrationPropertyQuery
  ): CompiledMigrationProperty | null;
  function propertyFn(name: string): boolean;
  function propertyFn(
    queryOrName: MigrationPropertyQuery | string
  ): CompiledMigrationProperty | null | boolean {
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
  index: MigrationSchemaIndex,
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
              validatePropertyValueStrict(prop, v, k, 'text');
            } else if (unknownPolicy === 'reject') {
              throw new Error(
                `Unknown text property "${k}" in closed editor schema.`
              );
            }
          }
          continue;
        }
        if (!isElementNode(node)) {
          throw new Error('Invalid document node.');
        }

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
            validatePropertyValueStrict(prop, v, k, 'element');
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
              !evaluateSchemaTarget(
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

export const pruneNamedByRecords = (
  records: DocumentValue['records'],
  recordSets: ReadonlyMap<string, CompiledRecordSetSpec>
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
  (
    index: MigrationSchemaIndex,
    queryProperty: SchemaQueries['queryProperty']
  ) =>
  (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ): Readonly<Record<string, unknown>> => {
    const rootChildren = readDocumentRootChildren(at.value, at.root) ?? [];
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
      if (isValueValidForProperty(prop, v)) out[k] = v;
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
