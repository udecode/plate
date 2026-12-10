import type {
  EditorSchemaUnknownPolicy,
  SchemaElementTarget,
  SchemaPropertyKey,
  SchemaTarget,
} from '../../interfaces/schema';
import { failInvariant } from '../../internal/fail-invariant';
import { hashSchemaIdentityString } from './canonical';
import {
  compiledSchemaPropertyIdentity,
  type CompiledSchemaTargetContext,
  compileFailure,
  overriddenPropertyIds,
  propertyKeyLabel,
  RESERVED_PRIMARY_ROOT,
  sortedStrings,
  type Source,
  UNKNOWN_TYPE,
} from './types';

export const cloneTarget = (
  target: SchemaTarget,
  source: Source<unknown>,
  elementTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  roots: ReadonlySet<string>
): SchemaTarget => {
  switch (target.kind) {
    case 'type': {
      if (!elementTypes.has(target.type)) {
        compileFailure(
          'unknown-element-type',
          `Schema target at ${source.path} references unknown element type "${target.type}".`,
          [source],
          source.path
        );
      }
      return Object.freeze({ kind: 'type', type: target.type });
    }
    case 'types': {
      const types = sortedStrings(target.types);

      if (types.length === 0) {
        compileFailure(
          'invalid-target',
          `Schema target at ${source.path} must reference at least one type.`,
          [source],
          source.path
        );
      }
      for (const type of types) {
        if (!elementTypes.has(type)) {
          compileFailure(
            'unknown-element-type',
            `Schema target at ${source.path} references unknown element type "${type}".`,
            [source],
            source.path
          );
        }
      }
      return Object.freeze({ kind: 'types', types: Object.freeze(types) });
    }
    case 'group': {
      if (!groups.has(target.group)) {
        compileFailure(
          'unknown-group',
          `Schema target at ${source.path} references unknown group "${target.group}".`,
          [source],
          source.path
        );
      }
      return Object.freeze({ group: target.group, kind: 'group' });
    }
    case 'root': {
      if (target.root === RESERVED_PRIMARY_ROOT) {
        compileFailure(
          'reserved-primary-root',
          'Schema targets cannot expose the internal primary root name "main".',
          [source],
          source.path
        );
      }
      if (target.root !== null && !roots.has(target.root)) {
        compileFailure(
          'unknown-root',
          `Schema target at ${source.path} references unknown root "${target.root}".`,
          [source],
          source.path
        );
      }
      return Object.freeze({ kind: 'root', root: target.root });
    }
    case 'parent': {
      return Object.freeze({
        kind: 'parent',
        target: cloneTarget(target.target, source, elementTypes, groups, roots),
      });
    }
    case 'not': {
      return Object.freeze({
        kind: 'not',
        target: cloneTarget(target.target, source, elementTypes, groups, roots),
      });
    }
    case 'and':
    case 'or': {
      if (target.targets.length < 2) {
        compileFailure(
          'invalid-target',
          `Schema target ${target.kind} at ${source.path} needs at least two operands.`,
          [source],
          source.path
        );
      }
      const targets = target.targets.map((child) =>
        cloneTarget(child, source, elementTypes, groups, roots)
      );

      targets.sort((left, right) =>
        canonicalTarget(left).localeCompare(canonicalTarget(right))
      );

      return Object.freeze({
        kind: target.kind,
        targets: Object.freeze(targets),
      });
    }
  }

  return failInvariant('Unexpected schema target');
};

export const cloneElementTarget = (
  target: SchemaElementTarget,
  source: Source<unknown>,
  elementTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  roots: ReadonlySet<string>
): SchemaElementTarget => {
  const cloned = cloneTarget(
    target,
    source,
    elementTypes,
    groups,
    roots
  ) as SchemaElementTarget;
  const hasContextualTarget = (candidate: SchemaTarget): boolean => {
    if (candidate.kind === 'parent' || candidate.kind === 'root') return true;
    if (candidate.kind === 'not') {
      return hasContextualTarget(candidate.target);
    }
    if (candidate.kind === 'and' || candidate.kind === 'or') {
      return candidate.targets.some(hasContextualTarget);
    }

    return false;
  };

  if (hasContextualTarget(cloned)) {
    compileFailure(
      'invalid-content-root-target',
      `Schema content root target at ${source.path} must select element types without parent or root context.`,
      [source],
      source.path
    );
  }

  return cloned;
};

export const canonicalTarget = (target: SchemaTarget | null): string => {
  if (!target) return 'all';

  switch (target.kind) {
    case 'type': {
      return `type:${JSON.stringify(target.type)}`;
    }
    case 'types': {
      return `types:${JSON.stringify(sortedStrings(target.types))}`;
    }
    case 'group': {
      return `group:${JSON.stringify(target.group)}`;
    }
    case 'root': {
      return `root:${JSON.stringify(target.root)}`;
    }
    case 'parent': {
      return `parent(${canonicalTarget(target.target)})`;
    }
    case 'not': {
      return `not(${canonicalTarget(target.target)})`;
    }
    case 'and':
    case 'or': {
      return `${target.kind}(${target.targets
        .map(canonicalTarget)
        .sort()
        .join(',')})`;
    }
  }

  return failInvariant('Unexpected schema target');
};

export type TargetSchemaLookup = Readonly<{
  elements: Readonly<{
    byType: ReadonlyMap<string, unknown>;
    groups: ReadonlyMap<string, ReadonlySet<string>>;
  }>;
  roots: ReadonlyMap<string, unknown>;
  unknown: EditorSchemaUnknownPolicy;
}>;

export const matchesCompiledSchemaTarget = (
  schema: Pick<TargetSchemaLookup, 'elements'>,
  target: SchemaTarget | null,
  context: CompiledSchemaTargetContext
): boolean => {
  if (!target) return true;

  switch (target.kind) {
    case 'type': {
      return context.type === target.type;
    }
    case 'types': {
      return target.types.includes(context.type);
    }
    case 'group': {
      return (
        schema.elements.groups.get(target.group)?.has(context.type) ?? false
      );
    }
    case 'root': {
      return context.root === target.root;
    }
    case 'parent': {
      const [parent, ...ancestors] = context.ancestors ?? [];

      return parent
        ? matchesCompiledSchemaTarget(schema, target.target, {
            ancestors,
            root: context.root,
            type: parent,
          })
        : false;
    }
    case 'not': {
      return !matchesCompiledSchemaTarget(schema, target.target, context);
    }
    case 'and': {
      return target.targets.every((child) =>
        matchesCompiledSchemaTarget(schema, child, context)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        matchesCompiledSchemaTarget(schema, child, context)
      );
    }
  }

  return failInvariant('Unexpected schema target');
};

const collectTargetAtoms = (
  target: SchemaTarget | null,
  types: Set<string>,
  groups: Set<string>
) => {
  if (!target) return;

  switch (target.kind) {
    case 'type': {
      types.add(target.type);
      break;
    }
    case 'types': {
      for (const type of target.types) types.add(type);
      break;
    }
    case 'group': {
      groups.add(target.group);
      break;
    }
    case 'parent':
    case 'not': {
      collectTargetAtoms(target.target, types, groups);
      break;
    }
    case 'and':
    case 'or': {
      for (const child of target.targets) {
        collectTargetAtoms(child, types, groups);
      }
      break;
    }
    case 'root': {
      break;
    }
  }
};

const getTargetDepth = (target: SchemaTarget | null): number => {
  if (!target) return 0;
  if (target.kind === 'parent') return 1 + getTargetDepth(target.target);
  if (target.kind === 'not') return getTargetDepth(target.target);
  if (target.kind === 'and' || target.kind === 'or') {
    return Math.max(0, ...target.targets.map(getTargetDepth));
  }

  return 0;
};

const representativeTypes = (
  schema: Pick<TargetSchemaLookup, 'elements' | 'unknown'>,
  targets: ReadonlyArray<SchemaTarget | null>
) => {
  const exactTypes = new Set<string>();
  const groupNames = new Set<string>();

  for (const target of targets) {
    collectTargetAtoms(target, exactTypes, groupNames);
  }

  const representatives = new Map<string, string>();

  const types = [
    ...schema.elements.byType.keys(),
    ...(schema.unknown !== 'reject' ? [UNKNOWN_TYPE] : []),
  ];

  for (const type of types) {
    const signature = [
      ...[...exactTypes].sort().map((candidate) => type === candidate),
      ...[...groupNames]
        .sort()
        .map((group) => schema.elements.groups.get(group)?.has(type) ?? false),
    ].join(',');

    if (!representatives.has(signature)) representatives.set(signature, type);
  }

  return [...representatives.values()];
};

const collectDirectParentTargets = (
  target: SchemaTarget | null,
  collected: Map<string, SchemaTarget>
) => {
  if (!target) return;

  switch (target.kind) {
    case 'parent': {
      collected.set(canonicalTarget(target.target), target.target);
      break;
    }
    case 'not': {
      collectDirectParentTargets(target.target, collected);
      break;
    }
    case 'and':
    case 'or': {
      for (const child of target.targets) {
        collectDirectParentTargets(child, collected);
      }
      break;
    }
    default: {
      break;
    }
  }
};

const evaluateTargetWithParentValues = (
  schema: Pick<TargetSchemaLookup, 'elements'>,
  target: SchemaTarget | null,
  type: string,
  root: string | null,
  parentValues: ReadonlyMap<string, boolean>
): boolean => {
  if (!target) return true;

  switch (target.kind) {
    case 'type': {
      return type === target.type;
    }
    case 'types': {
      return target.types.includes(type);
    }
    case 'group': {
      return schema.elements.groups.get(target.group)?.has(type) ?? false;
    }
    case 'root': {
      return root === target.root;
    }
    case 'parent': {
      return parentValues.get(canonicalTarget(target.target)) ?? false;
    }
    case 'not': {
      return !evaluateTargetWithParentValues(
        schema,
        target.target,
        type,
        root,
        parentValues
      );
    }
    case 'and': {
      return target.targets.every((child) =>
        evaluateTargetWithParentValues(schema, child, type, root, parentValues)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        evaluateTargetWithParentValues(schema, child, type, root, parentValues)
      );
    }
  }

  return failInvariant('Unexpected schema target');
};

export const targetCombinationIsSatisfiable = (
  schema: TargetSchemaLookup,
  targets: ReadonlyArray<SchemaTarget | null>,
  fixedType?: string,
  cache?: Map<string, boolean>
) => {
  const roots: Array<string | null> = [null, ...schema.roots.keys()];
  const depth = Math.max(0, ...targets.map(getTargetDepth));

  if (fixedType && depth === 0) {
    return roots.some((root) =>
      targets.every((target) =>
        matchesCompiledSchemaTarget(schema, target, {
          ancestors: [],
          root,
          type: fixedType,
        })
      )
    );
  }

  const exactTypes = new Set<string>();
  const groupNames = new Set<string>();

  for (const target of targets) {
    collectTargetAtoms(target, exactTypes, groupNames);
  }
  const sortedExactTypes = [...exactTypes].sort();
  const sortedGroupNames = [...groupNames].sort();
  const signatureOf = (type: string) =>
    [
      ...sortedExactTypes.map((candidate) => type === candidate),
      ...sortedGroupNames.map(
        (group) => schema.elements.groups.get(group)?.has(type) ?? false
      ),
    ].join(',');
  const cacheTypeKey = fixedType ? signatureOf(fixedType) : '*';
  const cacheKey = `${cacheTypeKey}\u0000${targets
    .map(canonicalTarget)
    .sort()
    .join('\u0001')}`;
  const cached = cache?.get(cacheKey);

  if (cached !== undefined) return cached;

  const types = representativeTypes(schema, targets);
  const currentTypes = fixedType ? [fixedType] : types;
  const emptyAssignment = new Map<string, boolean>();
  const computeAchievableParentAssignments = (
    subTargets: ReadonlyArray<readonly [string, SchemaTarget]>,
    root: string | null,
    remaining: number
  ): ReadonlyArray<ReadonlyMap<string, boolean>> => {
    if (subTargets.length === 0) return [emptyAssignment];
    const nestedParents = new Map<string, SchemaTarget>();

    if (remaining > 0) {
      for (const [, subTarget] of subTargets) {
        collectDirectParentTargets(subTarget, nestedParents);
      }
    }
    const childAssignments: ReadonlyArray<ReadonlyMap<string, boolean>> =
      remaining > 0 && nestedParents.size > 0
        ? [
            emptyAssignment,
            ...computeAchievableParentAssignments(
              [...nestedParents.entries()],
              root,
              remaining - 1
            ),
          ]
        : [emptyAssignment];
    const seen = new Set<string>();
    const achievable: Array<ReadonlyMap<string, boolean>> = [];

    for (const type of types) {
      for (const childAssignment of childAssignments) {
        const assignment = new Map<string, boolean>();
        let bits = '';

        for (const [key, subTarget] of subTargets) {
          const matched = evaluateTargetWithParentValues(
            schema,
            subTarget,
            type,
            root,
            childAssignment
          );

          assignment.set(key, matched);
          bits += matched ? '1' : '0';
        }
        if (!seen.has(bits)) {
          seen.add(bits);
          achievable.push(assignment);
        }
      }
    }

    return achievable;
  };

  const topParents = new Map<string, SchemaTarget>();

  for (const target of targets) {
    collectDirectParentTargets(target, topParents);
  }
  const topParentEntries = [...topParents.entries()];
  const result = roots.some((root) => {
    const parentAssignments: ReadonlyArray<ReadonlyMap<string, boolean>> =
      depth > 0 && topParentEntries.length > 0
        ? [
            emptyAssignment,
            ...computeAchievableParentAssignments(
              topParentEntries,
              root,
              depth - 1
            ),
          ]
        : [emptyAssignment];

    return currentTypes.some((type) =>
      parentAssignments.some((assignment) =>
        targets.every((target) =>
          evaluateTargetWithParentValues(schema, target, type, root, assignment)
        )
      )
    );
  });

  cache?.set(cacheKey, result);
  return result;
};

export type ContextAncestor =
  | Readonly<{ type?: unknown }>
  | Readonly<Record<string, unknown>>;

export const toCompiledTargetContext = (
  type: string,
  {
    ancestors = [],
    root,
  }: Readonly<{
    ancestors?: readonly ContextAncestor[];
    root?: string;
  }> = {}
): CompiledSchemaTargetContext => ({
  ancestors: ancestors.flatMap((ancestor) =>
    typeof ancestor.type === 'string' && ancestor.type.length > 0
      ? [ancestor.type]
      : []
  ),
  root: root === undefined || root === 'main' ? null : root,
  type,
});

export const toCompiledNodeContext = (
  node: Readonly<{ text?: unknown; type?: unknown }>,
  ancestors: readonly ContextAncestor[],
  root?: string
): CompiledSchemaTargetContext => {
  const typeOf = (at?: ContextAncestor) =>
    typeof at?.type === 'string' ? at.type : '';

  return typeof node.text === 'string'
    ? toCompiledTargetContext(typeOf(ancestors[0]), {
        ancestors: ancestors.slice(1),
        root,
      })
    : toCompiledTargetContext(typeOf(node), { ancestors, root });
};

export const isPlaceFreeTarget = (target: SchemaTarget | null): boolean => {
  if (!target) return true;

  switch (target.kind) {
    case 'parent':
    case 'root': {
      return false;
    }
    case 'not': {
      return isPlaceFreeTarget(target.target);
    }
    case 'and':
    case 'or': {
      return target.targets.every(isPlaceFreeTarget);
    }
    default: {
      return true;
    }
  }
};

/** Canonical persisted identity for one schema property declaration. */
export const getCompiledSchemaPropertyId = (
  declaration: Readonly<{
    key: SchemaPropertyKey;
    placement: 'element' | 'text';
    target?: SchemaTarget | null;
  }>
): string => {
  const reflected = Reflect.get(declaration, compiledSchemaPropertyIdentity);
  const overridden =
    overriddenPropertyIds.get(declaration) ??
    (typeof reflected === 'string' ? reflected : undefined);

  if (overridden) return overridden;
  const selector =
    typeof declaration.key === 'string'
      ? `exact:${declaration.key}`
      : `prefix:${declaration.key.prefix}`;

  return `${declaration.placement}:${propertyKeyLabel(
    declaration.key
  )}@${hashSchemaIdentityString(
    `${selector}\u0000${canonicalTarget(declaration.target ?? null)}`
  )}`;
};

/**
 * Preserve one authored property's semantic identity after lowering.
 *
 * @internal
 */
export const preserveCompiledSchemaPropertyIdentity = <
  TProperty extends Readonly<{
    key: SchemaPropertyKey;
    placement: 'element' | 'text';
    target?: SchemaTarget | null;
  }>,
>(
  property: TProperty,
  authored: TProperty
): TProperty => {
  const preserved = { ...property };

  Object.defineProperty(preserved, compiledSchemaPropertyIdentity, {
    value: getCompiledSchemaPropertyId(authored),
  });

  return Object.freeze(preserved);
};

export type TargetMatchInterval = Readonly<{ may: boolean; must: boolean }>;

/**
 * Over- and under-approximates whether `target` matches an element of `type`
 * using group membership `groups` (`groupName -> elementTypes`). Context-dependent
 * `root`/`parent` predicates evaluate to `{ may: true, must: false }`.
 *
 * @internal
 */
export const evaluateTargetIntervalForType = (
  target: SchemaTarget | null | undefined,
  type: string,
  groups: ReadonlyMap<string, ReadonlySet<string>>
): TargetMatchInterval => {
  if (target === null || target === undefined) {
    return { may: true, must: true };
  }

  switch (target.kind) {
    case 'type': {
      const matches = target.type === type;

      return { may: matches, must: matches };
    }
    case 'types': {
      const matches = target.types.includes(type);

      return { may: matches, must: matches };
    }
    case 'group': {
      const matches = groups.get(target.group)?.has(type) ?? false;

      return { may: matches, must: matches };
    }
    case 'root':
    case 'parent': {
      return { may: true, must: false };
    }
    case 'not': {
      const inner = evaluateTargetIntervalForType(target.target, type, groups);

      return { may: !inner.must, must: !inner.may };
    }
    case 'and': {
      let may = true;
      let must = true;

      for (const child of target.targets) {
        const part = evaluateTargetIntervalForType(child, type, groups);

        may &&= part.may;
        must &&= part.must;
      }

      return { may, must };
    }
    case 'or': {
      let may = false;
      let must = false;

      for (const child of target.targets) {
        const part = evaluateTargetIntervalForType(child, type, groups);

        may ||= part.may;
        must ||= part.must;
      }

      return { may, must };
    }
    default: {
      return { may: true, must: false };
    }
  }
};

/**
 * Returns `true` if `target` may match any element type in `declaredTypes`.
 *
 * @internal
 */
export const targetMayMatchAnyType = (
  target: SchemaTarget | null | undefined,
  declaredTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>
): boolean => {
  if (target === null || target === undefined) {
    return declaredTypes.size > 0;
  }

  for (const type of declaredTypes) {
    if (evaluateTargetIntervalForType(target, type, groups).may) {
      return true;
    }
  }

  return false;
};
