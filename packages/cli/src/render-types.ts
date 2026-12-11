import type { EditorJsonValue, SchemaPropertyKey, SchemaTarget } from 'platejs';
import type {
  EditorSchemaContract,
  EditorSchemaContractContentProgram,
} from 'platejs/compiler';

import { failInvariant } from './internal/failInvariant';
import type { NativeTypeProperties } from './typescript';

export const SCHEMA_TYPES_START_MARKER = '// plate-schema-types:start';
export const SCHEMA_TYPES_END_MARKER = '// plate-schema-types:end';

export type ElementBinding = Readonly<{
  baseName: string;
  name: string;
  type: string;
  typeName: string;
}>;

export type CompiledPluginBinding = Readonly<{
  key?: string;
  name: string;
  type?: string;
}>;

export type CompiledApplicationProperty = Readonly<{
  id: string;
  key: SchemaPropertyKey;
  localId: string;
}>;

export type MaterializedProperties = Readonly<{
  byPropertyId: Readonly<
    Record<string, Readonly<{ optional: boolean; type: string }>>
  >;
}>;

export type ContractProperty =
  EditorSchemaContract['properties']['byId'][number];
export type ContractPropertyDescriptor = ContractProperty['descriptor'];

type TargetTruth = 'always' | 'conditional' | 'never';

const CAMEL_BOUNDARY_PATTERN = /([a-z\d])([A-Z])/g;
const EDITOR_JSON_VALUE_REF_PATTERN = /\bEditorJsonValue\b/;
const LEADING_DIGIT_PATTERN = /^\d/;
const NON_IDENTIFIER_PATTERN = /[^A-Z_a-z\d]+/;
const PROPERTY_NAME_PATTERN = /^[$A-Z_a-z][$\w]*$/;
const MAX_EXACT_TARGET_ATOMS = 6;

export const propertyName = (name: string) =>
  PROPERTY_NAME_PATTERN.test(name) ? name : JSON.stringify(name);

export const toPascalCase = (value: string) => {
  const result = value
    .replace(CAMEL_BOUNDARY_PATTERN, '$1 $2')
    .split(NON_IDENTIFIER_PATTERN)
    .filter(Boolean)
    .map((part) => `${part[0].toUpperCase()}${part.slice(1)}`)
    .join('');

  return LEADING_DIGIT_PATTERN.test(result)
    ? `Node${result}`
    : result || 'Node';
};

export const needsJsonMaterialization = (
  descriptor: ContractPropertyDescriptor
): boolean =>
  descriptor.kind === 'json' ||
  (descriptor.kind === 'set' && descriptor.item?.kind === 'json');

export const createBindings = (
  compiledBindings: readonly CompiledPluginBinding[],
  schema: EditorSchemaContract
): readonly ElementBinding[] => {
  const names = new Map(
    compiledBindings.flatMap(({ name, type }) =>
      type ? [[type, name] as const] : []
    )
  );
  const used = new Map<string, number>([
    ['Document', 1],
    ['EditorElement', 1],
    ['EditorText', 1],
    ['Schema', 1],
    ['Value', 1],
  ]);

  return schema.elements.byType.map(({ type }) => {
    const name = names.get(type);

    if (!name) {
      throw new Error(
        `Compiled element type "${type}" has no Plate plugin owner.`
      );
    }
    const baseName = toPascalCase(name);
    const base = `${baseName}Element`;
    const count = used.get(base) ?? 0;

    used.set(base, count + 1);

    return Object.freeze({
      baseName: count === 0 ? baseName : `${baseName}${count + 1}`,
      name,
      type,
      typeName: count === 0 ? base : `${base}${count + 1}`,
    });
  });
};

const canonicalTargetAtomKey = (target: SchemaTarget): string => {
  switch (target.kind) {
    case 'type': {
      return `type:${JSON.stringify(target.type)}`;
    }
    case 'types': {
      return `types:${JSON.stringify([...target.types].sort())}`;
    }
    case 'group': {
      return `group:${JSON.stringify(target.group)}`;
    }
    case 'root': {
      return `root:${JSON.stringify(target.root)}`;
    }
    case 'parent': {
      return `parent(${canonicalTargetAtomKey(target.target)})`;
    }
    case 'not': {
      return `not(${canonicalTargetAtomKey(target.target)})`;
    }
    case 'and':
    case 'or': {
      return `${target.kind}(${target.targets
        .map(canonicalTargetAtomKey)
        .sort()
        .join(',')})`;
    }
    default: {
      return '';
    }
  }
};

type TargetEvalContext = Readonly<{
  elementGroups?: ReadonlySet<string>;
  elementType?: string;
}>;

const collectUnknownTargetAtoms = (
  target: SchemaTarget,
  context: TargetEvalContext,
  atoms: Set<string>
): void => {
  switch (target.kind) {
    case 'type':
    case 'types':
    case 'group': {
      if (context.elementType === undefined) {
        atoms.add(canonicalTargetAtomKey(target));
      }
      return;
    }
    case 'parent':
    case 'root': {
      atoms.add(canonicalTargetAtomKey(target));
      return;
    }
    case 'not': {
      collectUnknownTargetAtoms(target.target, context, atoms);
      return;
    }
    case 'and':
    case 'or': {
      target.targets.forEach((child) =>
        collectUnknownTargetAtoms(child, context, atoms)
      );
    }
  }
};

const evaluateTargetBoolean = (
  target: SchemaTarget,
  context: TargetEvalContext,
  assignment: ReadonlyMap<string, boolean>
): boolean => {
  switch (target.kind) {
    case 'type': {
      return context.elementType !== undefined
        ? target.type === context.elementType
        : (assignment.get(canonicalTargetAtomKey(target)) ?? false);
    }
    case 'types': {
      return context.elementType !== undefined
        ? target.types.includes(context.elementType)
        : (assignment.get(canonicalTargetAtomKey(target)) ?? false);
    }
    case 'group': {
      return context.elementType !== undefined
        ? (context.elementGroups?.has(target.group) ?? false)
        : (assignment.get(canonicalTargetAtomKey(target)) ?? false);
    }
    case 'parent':
    case 'root': {
      return assignment.get(canonicalTargetAtomKey(target)) ?? false;
    }
    case 'not': {
      return !evaluateTargetBoolean(target.target, context, assignment);
    }
    case 'and': {
      return target.targets.every((child) =>
        evaluateTargetBoolean(child, context, assignment)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        evaluateTargetBoolean(child, context, assignment)
      );
    }
    default: {
      return false;
    }
  }
};

const evaluateTargetKleene = (
  target: SchemaTarget,
  context: TargetEvalContext
): TargetTruth => {
  switch (target.kind) {
    case 'type': {
      if (context.elementType === undefined) return 'conditional';

      return target.type === context.elementType ? 'always' : 'never';
    }
    case 'types': {
      if (context.elementType === undefined) return 'conditional';

      return target.types.includes(context.elementType) ? 'always' : 'never';
    }
    case 'group': {
      if (context.elementType === undefined) return 'conditional';

      return context.elementGroups?.has(target.group) ? 'always' : 'never';
    }
    case 'parent':
    case 'root': {
      return 'conditional';
    }
    case 'not': {
      const inner = evaluateTargetKleene(target.target, context);

      return inner === 'always'
        ? 'never'
        : inner === 'never'
          ? 'always'
          : 'conditional';
    }
    case 'and': {
      let hasConditional = false;

      for (const child of target.targets) {
        const result = evaluateTargetKleene(child, context);

        if (result === 'never') return 'never';
        if (result === 'conditional') hasConditional = true;
      }

      return hasConditional ? 'conditional' : 'always';
    }
    case 'or': {
      let hasConditional = false;

      for (const child of target.targets) {
        const result = evaluateTargetKleene(child, context);

        if (result === 'always') return 'always';
        if (result === 'conditional') hasConditional = true;
      }

      return hasConditional ? 'conditional' : 'never';
    }
    default: {
      return 'conditional';
    }
  }
};

export const evaluateTargetTruth = (
  target: SchemaTarget | null,
  context: TargetEvalContext
): TargetTruth => {
  if (!target) return 'always';
  const atomSet = new Set<string>();

  collectUnknownTargetAtoms(target, context, atomSet);
  const atoms = [...atomSet];

  if (atoms.length > MAX_EXACT_TARGET_ATOMS) {
    return evaluateTargetKleene(target, context);
  }
  const rows = 1 << atoms.length;
  let sawTrue = false;
  let sawFalse = false;
  const assignment = new Map<string, boolean>();

  for (let mask = 0; mask < rows; mask++) {
    for (let index = 0; index < atoms.length; index++) {
      assignment.set(atoms[index], ((mask >> index) & 1) === 1);
    }
    if (evaluateTargetBoolean(target, context, assignment)) {
      sawTrue = true;
    } else {
      sawFalse = true;
    }
    if (sawTrue && sawFalse) return 'conditional';
  }

  return sawTrue ? 'always' : 'never';
};

export const propertyTypeFromContract = (
  descriptor: ContractPropertyDescriptor
): Readonly<{ optional: boolean; type: string }> => {
  let type: string;

  switch (descriptor.kind) {
    case 'boolean': {
      type = 'boolean';
      break;
    }
    case 'enum': {
      type =
        descriptor.values?.map((value) => JSON.stringify(value)).join(' | ') ||
        'string';
      break;
    }
    case 'json': {
      type = 'EditorJsonValue';
      break;
    }
    case 'number': {
      type = 'number';
      break;
    }
    case 'set': {
      type = `readonly (${descriptor.item ? propertyTypeFromContract(descriptor.item).type : 'unknown'})[]`;
      break;
    }
    case 'string': {
      type = 'string';
      break;
    }
    default: {
      type = 'unknown';
    }
  }

  return Object.freeze({ optional: !descriptor.required, type });
};

const escapeTemplateLiteralText = (value: string) =>
  value
    .replaceAll('\\', '\\\\')
    .replaceAll('\r', '\\r')
    .replaceAll('`', '\\`')
    .replaceAll('${', '\\${');

const mergeTypeStrings = (types: readonly string[]): string => {
  const unique = [...new Set(types)];

  if (unique.includes('unknown')) return 'unknown';
  const filtered = unique.filter((item) => item !== 'never');

  if (filtered.length === 0) {
    return unique.includes('never') ? 'never' : 'unknown';
  }
  if (filtered.includes('false') && filtered.includes('true')) {
    filtered.splice(filtered.indexOf('false'), 1);
    filtered.splice(filtered.indexOf('true'), 1);
    filtered.push('boolean');
  }

  return filtered.sort().join(' | ') || 'unknown';
};

const mergeScopedPrefixProperties = (
  candidates: readonly ContractProperty[],
  properties: MaterializedProperties,
  context: TargetEvalContext
): Readonly<Record<string, string>> => {
  const grouped = new Map<string, string[]>();

  for (const property of candidates) {
    if (typeof property.key === 'string') continue;
    const truth = evaluateTargetTruth(property.target, context);

    if (truth === 'never') continue;
    const fallback = propertyTypeFromContract(property.descriptor);
    const type = needsJsonMaterialization(property.descriptor)
      ? (properties.byPropertyId[property.id]?.type ?? fallback.type)
      : fallback.type;
    const list = grouped.get(property.key.prefix) ?? [];

    list.push(type);
    grouped.set(property.key.prefix, list);
  }

  const resolved: Record<string, string> = {};

  for (const [prefix, types] of grouped) {
    resolved[prefix] = mergeTypeStrings(types);
  }

  return Object.freeze(resolved);
};

const mergeScopedProperties = (
  candidates: readonly ContractProperty[],
  properties: MaterializedProperties,
  context: TargetEvalContext,
  isAlwaysPresentWhenMatched: (property: ContractProperty) => boolean
): NativeTypeProperties => {
  const grouped = new Map<
    string,
    Array<
      Readonly<{
        alwaysPresentWhenMatched: boolean;
        property: ContractProperty;
        truth: TargetTruth;
        type: string;
      }>
    >
  >();

  for (const property of candidates) {
    if (typeof property.key !== 'string') continue;
    const truth = evaluateTargetTruth(property.target, context);

    if (truth === 'never') continue;
    const fallback = propertyTypeFromContract(property.descriptor);
    const type = needsJsonMaterialization(property.descriptor)
      ? (properties.byPropertyId[property.id]?.type ?? fallback.type)
      : fallback.type;
    const list = grouped.get(property.key) ?? [];

    list.push({
      alwaysPresentWhenMatched: isAlwaysPresentWhenMatched(property),
      property,
      truth,
      type,
    });
    grouped.set(property.key, list);
  }

  const resolved: Record<
    string,
    Readonly<{ optional: boolean; type: string }>
  > = {};

  for (const [key, items] of grouped) {
    const requiredItems = items.filter((item) => item.alwaysPresentWhenMatched);
    let alwaysPresent = requiredItems.some((item) => item.truth === 'always');

    if (!alwaysPresent && requiredItems.length > 1) {
      const targets = requiredItems.flatMap((item) =>
        item.property.target ? [item.property.target] : []
      );

      if (targets.length === requiredItems.length) {
        alwaysPresent =
          evaluateTargetTruth({ kind: 'or', targets }, context) === 'always';
      }
    }

    resolved[key] = Object.freeze({
      optional: !alwaysPresent,
      type: mergeTypeStrings(items.map((item) => item.type)),
    });
  }

  return Object.freeze(resolved);
};

const renderProperties = (properties: NativeTypeProperties, indent: string) =>
  Object.entries(properties)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([name, value]) =>
        `${indent}readonly ${propertyName(name)}${value.optional ? '?' : ''}: ${value.type};`
    )
    .join('\n');

const renderPrefixProperties = (
  prefixProperties: Readonly<Record<string, string>>,
  exactProperties: NativeTypeProperties,
  builtInFields: Readonly<Record<string, string>>,
  indent: string
) => {
  const entries = Object.entries(prefixProperties).sort(([left], [right]) =>
    left.localeCompare(right)
  );

  if (entries.length === 0) return '';

  return entries
    .map(([prefix, rawType]) => {
      const types = [rawType];

      for (const [key, field] of Object.entries(exactProperties)) {
        if (!key.startsWith(prefix)) continue;
        types.push(field.type);
        if (field.optional) types.push('undefined');
      }
      for (const [key, fieldType] of Object.entries(builtInFields)) {
        if (key.startsWith(prefix)) types.push(fieldType);
      }
      for (const [otherPrefix, otherType] of entries) {
        if (otherPrefix !== prefix && otherPrefix.startsWith(prefix)) {
          types.push(otherType);
        }
      }

      return `${indent}readonly [key: \`${escapeTemplateLiteralText(prefix)}\${string}\`]: ${mergeTypeStrings(types)};`;
    })
    .join('\n');
};

const joinRenderedFields = (...sections: readonly string[]) =>
  sections.filter(Boolean).join('\n');

const renderExactReadonlyRecord = (fields: string, closingIndent = '') =>
  fields
    ? `Readonly<{\n${fields}\n${closingIndent}}>`
    : 'Readonly<Record<PropertyKey, never>>';

const renderJsonLiteralType = (value: EditorJsonValue): string => {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `readonly [${value.map(renderJsonLiteralType).join(', ')}]`;
  }
  const fields = Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([key, item]) =>
        `readonly ${propertyName(key)}: ${renderJsonLiteralType(item)};`
    )
    .join(' ');

  return fields ? `Readonly<{ ${fields} }>` : 'Readonly<Record<string, never>>';
};

const childUnion = (
  program: EditorSchemaContractContentProgram,
  bindingByType: ReadonlyMap<string, ElementBinding>,
  textName: string
) => {
  const children = program.allowedElementTypes.map((type) => {
    const binding = bindingByType.get(type);

    return binding?.typeName ?? 'Element';
  });

  // Under `unknown: 'preserve'`, open content preserves opaque remote elements
  // while keeping local authoring closed; unioning `Element` with concrete
  // element interfaces collapses the union to `Element` for writes and narrowing.
  if (
    program.allowsUnknownElements &&
    children.length === 0 &&
    !program.allowsText
  ) {
    children.push('Element');
  }
  if (program.allowsText) children.push(textName);

  return [...new Set(children)].join(' | ') || 'never';
};

const parenthesizeUnion = (value: string) =>
  value.includes(' | ') ? `(${value})` : value;

const childrenType = (
  program: EditorSchemaContractContentProgram | null,
  bindingByType: ReadonlyMap<string, ElementBinding>,
  textName: string
): string => {
  if (!program) return 'readonly []';
  if (program.prefix && program.prefix.length > 0) {
    const prefixSlots = program.prefix.map((slot) => {
      const base = bindingByType.get(slot.type)?.typeName ?? 'Element';
      const propEntries = Object.entries(slot.properties).sort(([a], [b]) =>
        a.localeCompare(b)
      );

      if (propEntries.length === 0) return base;
      const literalFields = propEntries
        .map(
          ([key, value]) =>
            `readonly ${propertyName(key)}: ${renderJsonLiteralType(value)};`
        )
        .join(' ');

      return `(${base} & Readonly<{ ${literalFields} }>)`;
    });
    const { remainder } = program;

    if (!remainder || remainder.max === 0) {
      return `readonly [${prefixSlots.join(', ')}]`;
    }
    const restType = childUnion(remainder, bindingByType, textName);

    if (restType === 'never') {
      return `readonly [${prefixSlots.join(', ')}]`;
    }
    const restAtom = parenthesizeUnion(restType);

    if (
      remainder.max !== null &&
      remainder.max <= 32 &&
      remainder.max - remainder.min <= 16
    ) {
      const tuples: string[] = [];

      for (let count = remainder.min; count <= remainder.max; count += 1) {
        const tail = Array.from({ length: count }, () => restType);

        tuples.push(`readonly [${[...prefixSlots, ...tail].join(', ')}]`);
      }

      return tuples.join(' | ');
    }
    const requiredTail = Array.from(
      { length: Math.min(remainder.min, 16) },
      () => restType
    );

    return `readonly [${[...prefixSlots, ...requiredTail, `...${restAtom}[]`].join(', ')}]`;
  }
  const child = childUnion(program, bindingByType, textName);

  if (program.max === 1 && program.min === 1) return `readonly [${child}]`;
  if (program.max === 1 && program.min === 0) {
    return `readonly [] | readonly [${child}]`;
  }

  return `readonly (${child})[]`;
};

export const renderGeneratedTypes = (
  header: string,
  schema: EditorSchemaContract,
  bindings: readonly ElementBinding[],
  properties: MaterializedProperties,
  compiledBindings: readonly CompiledPluginBinding[],
  applicationProperties: readonly CompiledApplicationProperty[],
  applicationName: string
): string => {
  const bindingByType = new Map(
    bindings.map((binding) => [binding.type, binding])
  );
  const elementByType = new Map(
    schema.elements.byType.map((element) => [element.type, element])
  );
  const propertyById = new Map(
    schema.properties.byId.map((property) => [property.id, property])
  );
  const textAllowedByParentType = new Map(
    schema.properties.textAllowedByParentType
  );
  const getProperty = (propertyId: string) => {
    const property = propertyById.get(propertyId);

    if (!property) {
      throw new Error(
        `Generated property binding "${propertyId}" does not exist in the compiled schema.`
      );
    }

    return property;
  };
  const renderPropertyKeyType = (key: SchemaPropertyKey) =>
    typeof key === 'string'
      ? JSON.stringify(key)
      : `Readonly<{ readonly kind: 'prefix'; readonly prefix: ${JSON.stringify(key.prefix)} }>`;
  const renderPropertyKeyValue = (key: SchemaPropertyKey) =>
    typeof key === 'string'
      ? JSON.stringify(key)
      : `Object.freeze({ kind: 'prefix' as const, prefix: ${JSON.stringify(key.prefix)} })`;
  const renderPropertyHandleType = (propertyId: string) => {
    const property = getProperty(propertyId);
    const type = needsJsonMaterialization(property.descriptor)
      ? (properties.byPropertyId[propertyId]?.type ??
        propertyTypeFromContract(property.descriptor).type)
      : propertyTypeFromContract(property.descriptor).type;

    return `SchemaPropertyHandle<${renderPropertyKeyType(property.key)}, ${type}, ${JSON.stringify(property.placement)}>`;
  };
  const renderPropertyHandleValue = (propertyId: string) => {
    const property = getProperty(propertyId);

    return `Object.freeze({ id: ${JSON.stringify(property.id)}, key: ${renderPropertyKeyValue(property.key)}, kind: 'schema-property' as const, placement: ${JSON.stringify(property.placement)} })`;
  };
  const applicationOwner = `schema:application:${applicationName}`;
  const resolvedApplicationProperties = applicationProperties.map(
    ({ id, localId }) => {
      const property = propertyById.get(id);

      if (!property || property.owner !== applicationOwner) {
        throw new Error(
          `Application property "${localId}" (${id}) does not exist in the compiled schema.`
        );
      }

      return Object.freeze({ localId, property });
    }
  );
  const schemaPluginBindings = compiledBindings.filter(
    (binding) => binding.type || binding.key
  );
  const schemaPluginTypeFields = schemaPluginBindings
    .map((binding) => {
      const identity = [
        binding.type ? `readonly type: ${JSON.stringify(binding.type)};` : '',
        binding.key ? `readonly key: ${JSON.stringify(binding.key)};` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return `    readonly ${propertyName(binding.name)}: Readonly<{ ${identity} }>;`;
    })
    .join('\n');
  const schemaApplicationTypeFields = resolvedApplicationProperties
    .map(
      ({ localId, property }) =>
        `    readonly ${propertyName(localId)}: ${renderPropertyHandleType(property.id)};`
    )
    .join('\n');
  const schemaPluginValueFields = schemaPluginBindings
    .map((binding) => {
      const identity = [
        binding.type ? `type: ${JSON.stringify(binding.type)}` : '',
        binding.key ? `key: ${JSON.stringify(binding.key)}` : '',
      ]
        .filter(Boolean)
        .join(', ');

      return `    ${propertyName(binding.name)}: Object.freeze({ ${identity} }),`;
    })
    .join('\n');
  const schemaApplicationValueFields = resolvedApplicationProperties
    .map(
      ({ localId, property }) =>
        `    ${propertyName(localId)}: ${renderPropertyHandleValue(property.id)},`
    )
    .join('\n');

  const textAllowingElementTypes = schema.elements.byType
    .filter((element) => element.content?.allowsText)
    .map((element) => element.type);
  const isAllowedOnAllTextParents = (propertyId: string) =>
    textAllowingElementTypes.length > 0 &&
    textAllowingElementTypes.every((type) =>
      (textAllowedByParentType.get(type) ?? []).includes(propertyId)
    );
  const allTextProperties = schema.properties.byId.filter(
    (property) => property.placement === 'text'
  );
  const resolvedEditorTextProperties = mergeScopedProperties(
    allTextProperties,
    properties,
    {},
    (property) =>
      property.descriptor.required && isAllowedOnAllTextParents(property.id)
  );
  const resolvedEditorTextPrefixes = mergeScopedPrefixProperties(
    allTextProperties,
    properties,
    {}
  );
  const editorTextFields = joinRenderedFields(
    renderProperties(resolvedEditorTextProperties, '  '),
    renderPrefixProperties(
      resolvedEditorTextPrefixes,
      resolvedEditorTextProperties,
      { text: 'string' },
      '  '
    )
  );

  const usedTypeNames = new Set<string>([
    'Document',
    'EditorElement',
    'EditorText',
    'Schema',
    'Value',
    ...bindings.map((binding) => binding.typeName),
  ]);
  const reserveTypeName = (candidate: string) => {
    let name = candidate;
    let suffix = 2;

    while (usedTypeNames.has(name)) {
      name = `${candidate}${suffix}`;
      suffix += 1;
    }
    usedTypeNames.add(name);

    return name;
  };

  const allExactTextKeys = Object.keys(resolvedEditorTextProperties).sort();
  const allTextPrefixes = Object.keys(resolvedEditorTextPrefixes).sort();
  const narrowedTextDeclarations: string[] = [];
  const textNameByElementType = new Map<string, string>();

  for (const binding of bindings) {
    const element =
      elementByType.get(binding.type) ??
      failInvariant('Expected value to be defined');

    if (!element.content?.allowsText) continue;
    const allowedIds = textAllowedByParentType.get(element.type) ?? [];
    const allowedTextProps = allowedIds.flatMap((id) => {
      const prop = propertyById.get(id);

      return prop && prop.placement === 'text' ? [prop] : [];
    });
    const elementGroups = new Set(element.groups);
    const parentTextProps = mergeScopedProperties(
      allowedTextProps,
      properties,
      { elementGroups, elementType: element.type },
      (property) => property.descriptor.required
    );
    const parentTextPrefixes = mergeScopedPrefixProperties(
      allowedTextProps,
      properties,
      { elementGroups, elementType: element.type }
    );
    const allowedParentPrefixes = Object.keys(parentTextPrefixes);
    const disallowedKeys = allExactTextKeys.filter(
      (key) =>
        !(key in parentTextProps) &&
        !allowedParentPrefixes.some((prefix) => key.startsWith(prefix))
    );
    const disallowedPrefixes = allTextPrefixes.filter(
      (prefix) =>
        !(prefix in parentTextPrefixes) &&
        !allowedParentPrefixes.some((allowed) => prefix.startsWith(allowed))
    );
    const narrowedTextProps: Record<
      string,
      Readonly<{ optional: boolean; type: string }>
    > = { ...parentTextProps };

    for (const key of disallowedKeys) {
      narrowedTextProps[key] = Object.freeze({ optional: true, type: 'never' });
    }
    const narrowedTextPrefixes: Record<string, string> = {
      ...parentTextPrefixes,
    };

    for (const prefix of disallowedPrefixes) {
      narrowedTextPrefixes[prefix] = 'never';
    }
    const parentTextFields = joinRenderedFields(
      renderProperties(narrowedTextProps, '  '),
      renderPrefixProperties(
        narrowedTextPrefixes,
        narrowedTextProps,
        { text: 'string' },
        '  '
      )
    );

    if (
      disallowedKeys.length === 0 &&
      disallowedPrefixes.length === 0 &&
      parentTextFields === editorTextFields
    ) {
      textNameByElementType.set(element.type, 'EditorText');
    } else {
      const textTypeName = reserveTypeName(`${binding.baseName}Text`);

      textNameByElementType.set(element.type, textTypeName);
      narrowedTextDeclarations.push(
        `export interface ${textTypeName} extends Text {\n  readonly text: string;${parentTextFields ? `\n${parentTextFields}` : ''}\n}`
      );
    }
  }

  const elementDeclarations = bindings
    .map((binding) => {
      const element =
        elementByType.get(binding.type) ??
        failInvariant('Expected value to be defined');
      const materializedPropertyIds = new Set(
        element.construction.materializedPropertyIds
      );
      const elementGroups = new Set(element.groups);
      const elementProps = element.propertyIds.flatMap((propertyId) => {
        const prop = propertyById.get(propertyId);

        return prop ? [prop] : [];
      });
      const persisted = mergeScopedProperties(
        elementProps,
        properties,
        { elementGroups, elementType: element.type },
        (property) =>
          property.descriptor.required ||
          (materializedPropertyIds.has(property.id) &&
            !property.descriptor.omitDefault)
      );
      const persistedPrefixes = mergeScopedPrefixProperties(
        elementProps,
        properties,
        { elementGroups, elementType: element.type }
      );
      const textName = textNameByElementType.get(element.type) ?? 'EditorText';
      const children = childrenType(element.content, bindingByType, textName);
      const childRootsType =
        element.contentRoots.length > 0
          ? `Readonly<{ ${element.contentRoots
              .map(([slot]) => `${propertyName(slot)}: string;`)
              .join(' ')} }>`
          : undefined;
      const builtInFields: Record<string, string> = {
        children,
        type: JSON.stringify(binding.type),
        ...(childRootsType ? { childRoots: childRootsType } : {}),
      };
      const fields = joinRenderedFields(
        renderProperties(persisted, '  '),
        renderPrefixProperties(
          persistedPrefixes,
          persisted,
          builtInFields,
          '  '
        )
      );
      const childRoots = childRootsType
        ? `\n  readonly childRoots: ${childRootsType};`
        : '';

      return `export interface ${binding.typeName} extends Element {\n  readonly children: ${children};${childRoots}\n  readonly type: ${JSON.stringify(binding.type)};${fields ? `\n${fields}` : ''}\n}`;
    })
    .join('\n\n');

  const rootType = childrenType(
    schema.primaryRoot.content,
    bindingByType,
    'EditorText'
  );
  const namedRootDeclarations = schema.roots
    .filter(
      (root): root is typeof root & Readonly<{ name: string }> =>
        typeof root.name === 'string'
    )
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((root) => {
      const rootTypeName = reserveTypeName(
        `${toPascalCase(root.name)}RootValue`
      );

      return `export type ${rootTypeName} = ${childrenType(
        root.content,
        bindingByType,
        'EditorText'
      )};`;
    });
  const elementUnion =
    bindings.map(({ typeName }) => typeName).join(' | ') || 'Element';
  const textSection = [
    `export interface EditorText extends Text {\n  readonly text: string;${editorTextFields ? `\n${editorTextFields}` : ''}\n}`,
    ...narrowedTextDeclarations,
  ].join('\n\n');
  const schemaTypesBody = [
    textSection,
    elementDeclarations,
    [
      `export type EditorElement = ${elementUnion};`,
      `export type Value = ${rootType};`,
      'export type Document = EditorDocumentValue<Value>;',
      ...namedRootDeclarations,
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const schemaObjectSection = `export type Schema = Readonly<{\n  readonly plugins: ${renderExactReadonlyRecord(schemaPluginTypeFields, '  ')};\n  readonly properties: ${renderExactReadonlyRecord(schemaApplicationTypeFields, '  ')};\n}>;\n\nexport const schema = Object.freeze({\n  plugins: Object.freeze({${schemaPluginValueFields ? `\n${schemaPluginValueFields}\n  ` : ''}}),\n  properties: Object.freeze({${schemaApplicationValueFields ? `\n${schemaApplicationValueFields}\n  ` : ''}}),\n}) satisfies Schema;\n`;
  const usesEditorJsonValue =
    EDITOR_JSON_VALUE_REF_PATTERN.test(schemaTypesBody) ||
    EDITOR_JSON_VALUE_REF_PATTERN.test(schemaApplicationTypeFields);
  const coreTypeImports = [
    'EditorDocumentValue',
    ...(usesEditorJsonValue ? ['EditorJsonValue'] : []),
    'Element',
    // Plugin bindings emit only invariant type/key identities. Application
    // properties are the sole generated SchemaPropertyHandle surface.
    ...(schemaApplicationTypeFields ? ['SchemaPropertyHandle'] : []),
    'Text',
  ].join(', ');

  return `${header}\nimport type { ${coreTypeImports} } from 'platejs';\n\n${SCHEMA_TYPES_START_MARKER}\n${schemaTypesBody}\n${SCHEMA_TYPES_END_MARKER}\n\n${schemaObjectSection}`;
};
