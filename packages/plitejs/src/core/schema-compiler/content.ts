import type {
  EditorSchemaUnknownPolicy,
  SchemaContent,
  SchemaContentRule,
  SchemaElement,
} from '../../interfaces/schema';
import { freezeSet } from '../freeze-collections';
import { canonicalJson, ownsExitByKind } from './canonical';
import {
  type CompiledSchemaConstructionPlan,
  type CompiledSchemaContentProgram,
  type CompiledSchemaElementBehavior,
  compileFailure,
  isInlineVoid,
  isSchemaVoidKind,
  type MutableContentProgram,
  sortedStrings,
  type Source,
} from './types';

export const compileElementBehavior = (
  source: Source<SchemaElement>
): CompiledSchemaElementBehavior => {
  const input = source.value;
  const voidKind = input.void ?? null;

  if (voidKind !== null && !isSchemaVoidKind(voidKind)) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} has invalid void kind "${voidKind}".`,
      [source],
      source.path
    );
  }

  const inlineFromVoid = isInlineVoid(voidKind ?? undefined);

  if (inlineFromVoid && input.inline === false) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} cannot declare an inline void as block.`,
      [source],
      source.path
    );
  }

  const inline = input.inline ?? inlineFromVoid;
  const selectable = input.selectable ?? true;
  const atom = input.atom ?? isSchemaVoidKind(voidKind);
  const object = input.object ?? false;
  const ownsExit = input.ownsExit ?? false;
  const ownedByKind = ownsExitByKind({
    object,
    void: isSchemaVoidKind(voidKind),
  });

  if (
    input.contentMarks !== undefined &&
    typeof input.contentMarks !== 'boolean'
  ) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} contentMarks must be a boolean.`,
      [source],
      `${source.path}.contentMarks`
    );
  }
  if (input.contentMarks !== undefined && isSchemaVoidKind(voidKind)) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} declares contentMarks, which only an element whose content admits text can declare.`,
      [source],
      `${source.path}.contentMarks`
    );
  }
  const contentMarks = input.contentMarks ?? true;

  if (ownsExit && (inline || ownedByKind)) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} declares ownsExit, which only a block text element can declare; voids and objects always own their exit.`,
      [source],
      `${source.path}.ownsExit`
    );
  }

  if (
    object &&
    (inline ||
      voidKind !== null ||
      atom ||
      !selectable ||
      input.isolating === false ||
      Object.hasOwn(input.slice ?? {}, 'preserveContext'))
  ) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} has incompatible object behavior.`,
      [source],
      `${source.path}.object`
    );
  }

  const gridBoundary =
    input.structure?.kind === 'grid' && input.structure.role !== 'row';

  if (gridBoundary && input.isolating === false) {
    compileFailure(
      'invalid-element-behavior',
      `Schema element at ${source.path} is a grid or grid cell, which is always isolating.`,
      [source],
      `${source.path}.isolating`
    );
  }

  return Object.freeze({
    atom,
    contentMarks,
    inline,
    isolating: object || gridBoundary || (input.isolating ?? false),
    markableVoid: input.markableVoid ?? voidKind === 'markable-inline',
    object,
    ownsExit: ownsExit || ownedByKind,
    readOnly: input.readOnly ?? false,
    selectable,
    void: isSchemaVoidKind(voidKind),
    voidKind,
  });
};

export const resolveGroupClosure = (
  group: string,
  parents: ReadonlyMap<string, readonly string[]>,
  cache: Map<string, ReadonlySet<string>>,
  visiting: string[] = []
): ReadonlySet<string> => {
  const cached = cache.get(group);

  if (cached) return cached;
  const cycleIndex = visiting.indexOf(group);

  if (cycleIndex !== -1) {
    const cycle = [...visiting.slice(cycleIndex), group];

    compileFailure(
      'group-cycle',
      `Schema groups contain a cycle: ${cycle.join(' -> ')}.`,
      [],
      `groups.${group}`
    );
  }

  const result = new Set([group]);

  for (const parent of parents.get(group) ?? []) {
    for (const inherited of resolveGroupClosure(parent, parents, cache, [
      ...visiting,
      group,
    ])) {
      result.add(inherited);
    }
  }

  const frozen = freezeSet(result);

  cache.set(group, frozen);

  return frozen;
};

export const resolveMembership = (
  direct: ReadonlySet<string>,
  parents: ReadonlyMap<string, readonly string[]>,
  cache: Map<string, ReadonlySet<string>>
) => {
  const result = new Set<string>();

  for (const group of direct) {
    for (const inherited of resolveGroupClosure(group, parents, cache)) {
      result.add(inherited);
    }
  }

  return result;
};

const compileContentRule = (
  rule: SchemaContentRule,
  source: Source<SchemaContent>,
  elementTypes: ReadonlySet<string>,
  inlineTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  textGroups: ReadonlySet<string>,
  unknownPolicy: EditorSchemaUnknownPolicy
): Readonly<{
  allowsText: boolean;
  allowsUnknownElements: boolean;
  types: Set<string>;
}> => {
  switch (rule.kind) {
    case 'open-blocks': {
      return {
        allowsText: false,
        allowsUnknownElements: unknownPolicy !== 'reject',
        types: new Set(
          [...elementTypes].filter((type) => !inlineTypes.has(type))
        ),
      };
    }
    case 'text': {
      return {
        allowsText: true,
        allowsUnknownElements: false,
        types: new Set(),
      };
    }
    case 'type': {
      if (!elementTypes.has(rule.type)) {
        compileFailure(
          'unknown-element-type',
          `Schema content at ${source.path} references unknown element type "${rule.type}".`,
          [source],
          source.path
        );
      }

      return {
        allowsText: false,
        allowsUnknownElements: false,
        types: new Set([rule.type]),
      };
    }
    case 'types': {
      const types = new Set<string>();

      for (const type of rule.types) {
        if (!elementTypes.has(type)) {
          compileFailure(
            'unknown-element-type',
            `Schema content at ${source.path} references unknown element type "${type}".`,
            [source],
            source.path
          );
        }
        types.add(type);
      }

      return { allowsText: false, allowsUnknownElements: false, types };
    }
    case 'group': {
      const members = groups.get(rule.group);

      if (!members) {
        compileFailure(
          'unknown-group',
          `Schema content at ${source.path} references unknown group "${rule.group}".`,
          [source],
          source.path
        );
      }

      return {
        allowsText: textGroups.has(rule.group),
        allowsUnknownElements: unknownPolicy !== 'reject' && rule.open === true,
        types: new Set(members),
      };
    }
    case 'not': {
      const excluded = compileContentRule(
        rule.rule,
        source,
        elementTypes,
        inlineTypes,
        groups,
        textGroups,
        unknownPolicy
      );

      return {
        allowsText: !excluded.allowsText,
        allowsUnknownElements:
          unknownPolicy !== 'reject' && !excluded.allowsUnknownElements,
        types: new Set(
          [...elementTypes].filter((type) => !excluded.types.has(type))
        ),
      };
    }
    case 'any': {
      const result = {
        allowsText: false,
        allowsUnknownElements: false,
        types: new Set<string>(),
      };

      for (const child of rule.rules) {
        const compiled = compileContentRule(
          child,
          source,
          elementTypes,
          inlineTypes,
          groups,
          textGroups,
          unknownPolicy
        );

        result.allowsText ||= compiled.allowsText;
        result.allowsUnknownElements ||= compiled.allowsUnknownElements;
        for (const type of compiled.types) result.types.add(type);
      }

      return result;
    }
    case 'all': {
      let allowsText = true;
      let allowsUnknownElements = unknownPolicy !== 'reject';
      let types = new Set(elementTypes);

      for (const child of rule.rules) {
        const compiled = compileContentRule(
          child,
          source,
          elementTypes,
          inlineTypes,
          groups,
          textGroups,
          unknownPolicy
        );

        allowsText &&= compiled.allowsText;
        allowsUnknownElements &&= compiled.allowsUnknownElements;
        types = new Set([...types].filter((type) => compiled.types.has(type)));
      }

      return { allowsText, allowsUnknownElements, types };
    }
  }

  return compileFailure(
    'invalid-content-rule',
    `Schema content at ${source.path} uses unsupported rule kind "${String((rule as { kind?: unknown }).kind)}". Use schema.content.openBlocks() for open block content or schema.element.textBlock() for text content.`,
    [source],
    source.path
  );
};

export const ruleAllowsUnknownBlocks = (
  rule: SchemaContentRule,
  textGroups: ReadonlySet<string>,
  unknownPolicy: EditorSchemaUnknownPolicy
): boolean => {
  if (unknownPolicy === 'reject') return false;

  switch (rule.kind) {
    case 'open-blocks': {
      return true;
    }
    case 'group': {
      return rule.open === true && !textGroups.has(rule.group);
    }
    case 'not': {
      return !ruleAllowsUnknownBlocks(rule.rule, textGroups, unknownPolicy);
    }
    case 'any': {
      return rule.rules.some((child) =>
        ruleAllowsUnknownBlocks(child, textGroups, unknownPolicy)
      );
    }
    case 'all': {
      return rule.rules.every((child) =>
        ruleAllowsUnknownBlocks(child, textGroups, unknownPolicy)
      );
    }
    default: {
      return false;
    }
  }
};

export const compileContent = (
  source: Source<SchemaContent>,
  elementTypes: ReadonlySet<string>,
  inlineTypes: ReadonlySet<string>,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  textGroups: ReadonlySet<string>,
  unknownPolicy: EditorSchemaUnknownPolicy
): MutableContentProgram => {
  const { value } = source;
  const min = value.min ?? 0;
  const max = value.max ?? null;

  if (!Number.isSafeInteger(min) || min < 0) {
    compileFailure(
      'invalid-cardinality',
      `Schema content at ${source.path} has invalid minimum ${min}.`,
      [source],
      source.path
    );
  }
  if (max !== null && (!Number.isSafeInteger(max) || max < min)) {
    compileFailure(
      'invalid-cardinality',
      `Schema content at ${source.path} has invalid maximum ${max}.`,
      [source],
      source.path
    );
  }

  const allowed = compileContentRule(
    value.allowed,
    source,
    elementTypes,
    inlineTypes,
    groups,
    textGroups,
    unknownPolicy
  );
  let defaultPlan: CompiledSchemaConstructionPlan | null = null;

  if (value.default === 'text') {
    if (!allowed.allowsText) {
      compileFailure(
        'invalid-content-default',
        `Schema content at ${source.path} defaults to text, but text is not allowed.`,
        [source],
        source.path
      );
    }
    defaultPlan = Object.freeze({ kind: 'text' });
  } else if (value.default) {
    if (!elementTypes.has(value.default.type)) {
      compileFailure(
        'unknown-element-type',
        `Schema content at ${source.path} defaults to unknown element type "${value.default.type}".`,
        [source],
        source.path
      );
    }
    if (!allowed.types.has(value.default.type)) {
      compileFailure(
        'invalid-content-default',
        `Schema content at ${source.path} defaults to disallowed element type "${value.default.type}".`,
        [source],
        source.path
      );
    }
    defaultPlan = Object.freeze({
      kind: 'element',
      ...(value.default.properties
        ? { properties: Object.freeze({ ...value.default.properties }) }
        : {}),
      type: value.default.type,
    });
  } else if (min > 0) {
    const candidateCount = allowed.types.size + (allowed.allowsText ? 1 : 0);

    if (candidateCount === 1 && allowed.allowsText) {
      defaultPlan = Object.freeze({ kind: 'text' });
    } else if (candidateCount === 1) {
      defaultPlan = Object.freeze({
        kind: 'element',
        type: allowed.types.values().next().value as string,
      });
    } else {
      const candidates = sortedStrings(allowed.types);

      compileFailure(
        'ambiguous-content-default',
        candidates.length === 0
          ? `Required schema content at ${source.path} has no constructible default.`
          : `Required schema content at ${
              source.path
            } needs an explicit default; candidates are ${candidates.join(
              ', '
            )}.`,
        [source],
        source.path
      );
    }
  }

  const remainder: MutableContentProgram =
    max === 0
      ? {
          allowedElementTypes: new Set(),
          allowsText: false,
          allowsUnknownElements: false,
          declaredDefaultPlan: defaultPlan,
          defaultPlan: null,
          max: 0,
          min: 0,
          source,
        }
      : {
          allowedElementTypes: allowed.types,
          allowsText: allowed.allowsText,
          allowsUnknownElements: allowed.allowsUnknownElements,
          defaultPlan,
          max,
          min,
          source,
        };

  if (!value.prefix) return remainder;
  if (value.prefix.length === 0) {
    compileFailure(
      'invalid-content-prefix',
      `Schema content at ${source.path} needs at least one required prefix slot.`,
      [source],
      `${source.path}.prefix`
    );
  }
  const prefix = value.prefix.map((slot, index) => {
    const type =
      typeof slot.element === 'string' ? slot.element : slot.element.type;
    const path = `${source.path}.prefix.${index}`;

    if (!elementTypes.has(type)) {
      compileFailure(
        'unknown-element-type',
        `Schema content at ${path} references unknown element type "${type}".`,
        [source],
        path
      );
    }
    if (inlineTypes.has(type)) {
      compileFailure(
        'invalid-content-prefix',
        `Schema content at ${path} puts inline element "${type}" in a prefix slot, which holds a block.`,
        [source],
        path
      );
    }

    return Object.freeze({
      type,
      properties: Object.freeze({ ...slot.properties }),
    });
  });

  return {
    ...remainder,
    allowedElementTypes: new Set([
      ...remainder.allowedElementTypes,
      ...prefix.map(({ type }) => type),
    ]),
    max: remainder.max === null ? null : remainder.max + prefix.length,
    min: remainder.min + prefix.length,
    prefix: Object.freeze(prefix),
    remainder,
  };
};

/**
 * Whether completion can reach an element's minimum in canonical children
 * within its maximum, or the counts that refuse it. An empty stretch that
 * admits text holds one empty text; a text default then merges into it, an
 * inline default arrives with a spacer text after it, and a block default
 * replaces the empty text with itself.
 */
export const canonicalMinimumReach = (
  program: MutableContentProgram,
  isInline: (type: string) => boolean
): Readonly<{ min: number; reached: string }> | null => {
  const anchor =
    program.allowsText && (program.max === null || program.max > 0) ? 1 : 0;
  const plan = program.defaultPlan;

  if (program.min <= anchor || !plan) return null;
  if (plan.kind === 'text') {
    return { min: program.min, reached: `only ${anchor}` };
  }
  if (!isInline(plan.type)) return null;

  const units = Math.ceil((program.min - 1) / 2);
  const count = 2 * units + 1;

  return program.max === null || count <= program.max
    ? null
    : {
        min: program.min,
        reached: `${count}, past its maximum of ${program.max},`,
      };
};

export const freezeContentProgram = (
  program: MutableContentProgram
): CompiledSchemaContentProgram =>
  Object.freeze({
    allowedElementTypes: freezeSet(program.allowedElementTypes),
    allowsText: program.allowsText,
    allowsUnknownElements: program.allowsUnknownElements,
    defaultPlan: program.defaultPlan,
    max: program.max,
    min: program.min,
    ...(program.prefix ? { prefix: program.prefix } : {}),
    ...(program.remainder
      ? { remainder: freezeContentProgram(program.remainder) }
      : {}),
  });

export type ComparableContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  max: number | null;
  min: number;
  prefix?: unknown;
  remainder?: ComparableContentProgram;
}>;

const canonicalEqualJson = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalJson(left)) === JSON.stringify(canonicalJson(right));

/**
 * Compares two content programs on the subset of types declared in `beforeDeclaredTypes`.
 * Open containers (`allowsUnknownElements: true`) ignore newly added types outside
 * `beforeDeclaredTypes`, but reject adding or removing already-declared types.
 *
 * @internal
 */
export const contentProgramMatchesOnTypes = (
  after: ComparableContentProgram | undefined,
  before: ComparableContentProgram | undefined,
  beforeDeclaredTypes: ReadonlySet<string>
): boolean => {
  if (after === undefined || before === undefined) {
    return after === before;
  }
  if (
    after.allowsText !== before.allowsText ||
    after.allowsUnknownElements !== before.allowsUnknownElements ||
    after.min !== before.min ||
    after.max !== before.max ||
    !canonicalEqualJson(after.prefix ?? null, before.prefix ?? null)
  ) {
    return false;
  }
  if (!before.allowsUnknownElements) {
    if (
      !canonicalEqualJson(after.allowedElementTypes, before.allowedElementTypes)
    ) {
      return false;
    }
  } else {
    const afterOnBefore = after.allowedElementTypes.filter((type) =>
      beforeDeclaredTypes.has(type)
    );
    const beforeOnBefore = before.allowedElementTypes.filter((type) =>
      beforeDeclaredTypes.has(type)
    );

    if (!canonicalEqualJson(afterOnBefore, beforeOnBefore)) {
      return false;
    }
  }
  if ((after.remainder === undefined) !== (before.remainder === undefined)) {
    return false;
  }
  if (after.remainder && before.remainder) {
    return contentProgramMatchesOnTypes(
      after.remainder,
      before.remainder,
      beforeDeclaredTypes
    );
  }

  return true;
};
