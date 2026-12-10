import type {
  EditorSchemaDefinition,
  EditorSchemaUnknownPolicy,
  SchemaContent,
  SchemaContentRoot,
  SchemaContentRootContribution,
  SchemaContentRootInput,
  SchemaElement,
} from '../../interfaces/schema';
import { getDefined } from '../../internal/get-defined';
import { isDocumentRootKey } from '../change/document-change';
import { isExplicitEditorSchemaDefinition } from '../schema-definition';
import {
  canonicalMinimumReach,
  compileContent,
  compileElementBehavior,
  freezeContentProgram,
  resolveGroupClosure,
  resolveMembership,
  ruleAllowsUnknownBlocks,
} from './content';
import { compileSchemaRecordSets } from './runtime-bindings';
import { cloneElementTarget, targetCombinationIsSatisfiable } from './targets';
import {
  assertName,
  BUILT_IN_GROUP_SET,
  BUILT_IN_GROUPS,
  CANONICAL_VOID_CONTENT,
  type CompiledEditorSchema,
  type CompiledSchemaConstructionPlan,
  type CompiledSchemaContentProgram,
  type CompiledSchemaRecordSet,
  compileFailure,
  type EditorSchemaContributionRecord,
  type MutableContentProgram,
  type MutableElement,
  RESERVED_PRIMARY_ROOT,
  sortedStrings,
  type Source,
} from './types';
import {
  assertSchemaDeclarationOwnership,
  collectSchemaKeyDiagnostics,
  collectSchemaOwnershipConflictDiagnostics,
  createDerivedBaseSchemaRecord,
  isCompleteSchemaDeclaration,
  isDerivedSchemaDefinition,
} from './validation';

export type CompiledElementsStage = Readonly<{
  closedLocalWrites: boolean;
  compiledRecordSets: ReadonlyMap<string, CompiledSchemaRecordSet>;
  defaultPlans: Map<string, CompiledSchemaConstructionPlan>;
  definition: EditorSchemaDefinition;
  derived: boolean;
  elementTypes: Set<string>;
  frozenPrograms: Map<string, CompiledSchemaContentProgram>;
  groupParents: Map<string, readonly string[]>;
  inlineTypes: Set<string>;
  memberships: Map<string, Set<string>>;
  mutableElements: Map<string, MutableElement>;
  mutableGroups: Map<string, Set<string>>;
  mutablePrograms: Map<string, MutableContentProgram>;
  primaryProgram: MutableContentProgram;
  records: readonly EditorSchemaContributionRecord[];
  rootNames: Set<string>;
  rootsByName: Map<string, Source<SchemaContent>>;
  targetSatisfiabilityCache: Map<string, boolean>;
  targetSchema: Pick<CompiledEditorSchema, 'elements' | 'roots' | 'unknown'>;
  textGroups: ReadonlySet<string>;
  unknownPolicy: EditorSchemaUnknownPolicy;
}>;

export const compileSchemaElementsAndPrograms = (
  inputRecords: readonly EditorSchemaContributionRecord[],
  revision: number
): CompiledElementsStage => {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    compileFailure(
      'invalid-schema-revision',
      'Compiled schema revision must be a non-negative integer.',
      [],
      'revision'
    );
  }
  assertSchemaDeclarationOwnership(inputRecords);
  collectSchemaKeyDiagnostics(inputRecords);

  const explicitRecords = [...inputRecords].sort((left, right) =>
    left.pluginName.localeCompare(right.pluginName)
  );
  const duplicatePlugin = explicitRecords.find(
    (record, index) =>
      explicitRecords[index - 1]?.pluginName === record.pluginName
  );

  if (duplicatePlugin) {
    compileFailure(
      'duplicate-schema-contribution',
      `Editor plugin "${duplicatePlugin.pluginName}" contributes schema more than once.`,
      [duplicatePlugin.pluginName],
      'schema'
    );
  }

  const complete = explicitRecords.filter(({ contribution }) =>
    isCompleteSchemaDeclaration(contribution)
  );

  if (complete.length > 1) {
    compileFailure(
      'duplicate-complete-schema',
      `Schema contributions contain multiple complete schemas: ${complete
        .map(({ pluginName }) => pluginName)
        .join(', ')}.`,
      complete.map(({ pluginName }) => pluginName),
      'schema'
    );
  }

  const derivedBaseRecord = createDerivedBaseSchemaRecord(explicitRecords);
  const completeRecord: EditorSchemaContributionRecord =
    complete[0] ?? derivedBaseRecord;
  const records: readonly EditorSchemaContributionRecord[] = (
    complete.length === 0
      ? [...explicitRecords, derivedBaseRecord]
      : explicitRecords
  ).sort((left, right) => left.pluginName.localeCompare(right.pluginName));

  collectSchemaOwnershipConflictDiagnostics(records);
  const definition = completeRecord.contribution as EditorSchemaDefinition;
  const identitySource: Source<unknown> = {
    pluginName: completeRecord.pluginName,
    path: 'schema',
    value: definition,
  };

  const derived = isDerivedSchemaDefinition(definition);

  if (!derived) {
    assertName(definition.id, 'Editor schema id', identitySource);
    if (
      typeof definition.version !== 'number' ||
      !Number.isSafeInteger(definition.version) ||
      definition.version < 1
    ) {
      compileFailure(
        'invalid-schema-version',
        `Editor schema "${definition.id}" version must be a positive integer.`,
        [identitySource],
        'schema.version'
      );
    }
  }
  const unknownPolicy = definition.unknown ?? 'reject';

  if (unknownPolicy !== 'preserve' && unknownPolicy !== 'reject') {
    compileFailure(
      'invalid-unknown-policy',
      `${
        derived ? 'Derived editor schema' : `Editor schema "${definition.id}"`
      } unknown policy must be "preserve" or "reject".`,
      [identitySource],
      'schema.unknown'
    );
  }
  const closedLocalWrites =
    complete.length > 0 &&
    isExplicitEditorSchemaDefinition(definition) &&
    unknownPolicy === 'preserve';
  const groupParents = new Map<string, readonly string[]>(
    BUILT_IN_GROUPS.map((group) => [group, Object.freeze([])] as const)
  );
  const groupSources = new Map<string, Source<unknown>>();

  for (const record of records) {
    for (const [group, declaration] of Object.entries(
      record.contribution.groups ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<unknown> = {
        pluginName: record.pluginName,
        path: `groups.${group}`,
        value: declaration,
      };

      assertName(group, 'Schema group name', source);
      if (BUILT_IN_GROUP_SET.has(group)) {
        compileFailure(
          'reserved-group',
          `Schema group "${group}" is compiler-owned and cannot be redeclared.`,
          [source],
          source.path
        );
      }
      const known = groupSources.get(group);

      if (known) {
        compileFailure(
          'duplicate-group',
          `Schema group "${group}" is owned by both "${known.pluginName}" and "${record.pluginName}".`,
          [known, source],
          source.path
        );
      }
      const parents = sortedStrings(declaration.extends ?? []);

      groupSources.set(group, source);
      groupParents.set(group, Object.freeze(parents));
    }
  }

  for (const [group, parents] of groupParents) {
    for (const parent of parents) {
      if (!groupParents.has(parent)) {
        const source = getDefined(groupSources.get(group));

        compileFailure(
          'unknown-group',
          `Schema group "${group}" extends unknown group "${parent}".`,
          source ? [source] : [],
          `groups.${group}`
        );
      }
    }
  }
  const groupClosure = new Map<string, ReadonlySet<string>>();

  for (const group of [...groupParents.keys()].sort()) {
    resolveGroupClosure(group, groupParents, groupClosure);
  }

  const mutableElements = new Map<string, MutableElement>();

  for (const record of records) {
    for (const [type, input] of Object.entries(
      record.contribution.elements ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<SchemaElement> = {
        pluginName: record.pluginName,
        path: `elements.${type}`,
        value: input,
      };

      assertName(type, 'Schema element type', source);
      const known = mutableElements.get(type);

      if (known) {
        compileFailure(
          'duplicate-element-type',
          `Schema element type "${type}" is owned by both "${known.source.pluginName}" and "${record.pluginName}".`,
          [known.source, source],
          source.path
        );
      }

      const behavior = compileElementBehavior(source);
      const derivesVoidContent = behavior.void;

      if (derivesVoidContent && input.content) {
        compileFailure(
          'redundant-void-content',
          `Schema element "${type}" derives its canonical empty text child from void kind "${behavior.voidKind}" and cannot declare content.`,
          [source],
          `${source.path}.content`
        );
      }
      if (!derivesVoidContent && !input.content) {
        compileFailure(
          'missing-element-content',
          `Schema element "${type}" must declare content explicitly. Use schema.content.openBlocks() for open block content or schema.element.textBlock() for text content.`,
          [source],
          `${source.path}.content`
        );
      }
      const elementContent = derivesVoidContent
        ? CANONICAL_VOID_CONTENT
        : getDefined(input.content);
      const directGroups = new Set<string>([
        'all',
        'element',
        behavior.inline ? 'inline' : 'block',
      ]);

      for (const group of input.groups ?? []) {
        if (!groupParents.has(group)) {
          compileFailure(
            'unknown-group',
            `Schema element "${type}" references unknown group "${group}".`,
            [source],
            source.path
          );
        }
        if (group === 'text' || group === 'inline' || group === 'block') {
          compileFailure(
            'invalid-built-in-group',
            `Schema element "${type}" cannot declare compiler-owned group "${group}". Element and text membership is derived from the element definition.`,
            [source],
            source.path
          );
        }
        directGroups.add(group);
      }

      mutableElements.set(type, {
        behavior,
        content: elementContent,
        contentRoots: new Map(
          Object.entries(input.contentRoots ?? {}).map(
            ([slot, contentRoot]: [string, SchemaContentRootInput]) => [
              slot,
              {
                pluginName: record.pluginName,
                path: `${source.path}.contentRoots.${slot}`,
                value: Object.hasOwn(contentRoot, 'allowed')
                  ? Object.freeze({
                      content: contentRoot as SchemaContent,
                      ownership: 'exclusive' as const,
                    })
                  : (contentRoot as SchemaContentRoot),
              },
            ]
          )
        ),
        directGroups,
        input,
        source,
        type,
      });
    }
  }

  const elementTypes = new Set(mutableElements.keys());
  const inlineTypes = new Set(
    [...mutableElements].flatMap(([type, element]) =>
      element.behavior.inline ? [type] : []
    )
  );
  const textGroups = resolveMembership(
    new Set(['all', 'inline', 'text']),
    groupParents,
    groupClosure
  );
  const getMemberships = () => {
    const memberships = new Map<string, Set<string>>();

    for (const [type, element] of mutableElements) {
      memberships.set(
        type,
        resolveMembership(element.directGroups, groupParents, groupClosure)
      );
    }

    return memberships;
  };
  const toGroupMembers = (
    memberships: ReadonlyMap<string, ReadonlySet<string>>
  ) => {
    const groups = new Map<string, Set<string>>(
      [...groupParents.keys()].map((group) => [group, new Set()])
    );

    for (const [type, names] of memberships) {
      for (const group of names) groups.get(group)?.add(type);
    }

    return groups;
  };

  const initialMemberships = getMemberships();
  for (const [type, names] of initialMemberships) {
    const element = getDefined(mutableElements.get(type));
    const invalidClassification =
      names.has('text') ||
      names.has('inline') !== element.behavior.inline ||
      (element.behavior.inline &&
        (names.has('block') || names.has('textBlock')));

    if (invalidClassification) {
      const { source } = element;

      compileFailure(
        'invalid-built-in-group',
        `Schema element "${type}" has compiler-owned group membership that contradicts its behavior.`,
        [source],
        source.path
      );
    }
  }
  const initialGroups = toGroupMembers(initialMemberships);

  for (const element of mutableElements.values()) {
    if (!element.behavior.inline) {
      const source: Source<SchemaContent> = {
        pluginName: element.source.pluginName,
        path: `${element.source.path}.content`,
        value: element.content,
      };
      const program = compileContent(
        source,
        elementTypes,
        inlineTypes,
        initialGroups,
        textGroups,
        unknownPolicy
      );

      if (program.allowsText && !element.behavior.void) {
        element.directGroups.add('textBlock');
      } else {
        if (initialMemberships.get(element.type)?.has('textBlock')) {
          compileFailure(
            'invalid-built-in-group',
            `Schema element "${element.type}" declares compiler-owned group "textBlock", but its content admits no text.`,
            [element.source],
            element.source.path
          );
        }
        if (element.input.ownsExit) {
          compileFailure(
            'invalid-element-behavior',
            `Schema element "${element.type}" declares ownsExit but is not a text block.`,
            [element.source],
            `${element.source.path}.ownsExit`
          );
        }
      }
    }
  }

  const memberships = getMemberships();
  const mutableGroups = toGroupMembers(memberships);
  const rootsByName = new Map<string, Source<SchemaContent>>();
  const primaryRoot: Source<SchemaContent> = {
    pluginName: completeRecord.pluginName,
    path: 'root',
    value: definition.root,
  };

  for (const record of records) {
    for (const [name, root] of Object.entries(
      record.contribution.roots ?? {}
    ).sort(([left], [right]) => left.localeCompare(right))) {
      const source: Source<SchemaContent> = {
        pluginName: record.pluginName,
        path: `roots.${name}`,
        value: root,
      };

      assertName(name, 'Schema root name', source);
      if (name === RESERVED_PRIMARY_ROOT) {
        compileFailure(
          'reserved-primary-root',
          'Named schema roots cannot declare "main"; use the singular root field.',
          [source],
          source.path
        );
      }
      if (!isDocumentRootKey(name)) {
        compileFailure(
          'invalid-root-name',
          `Invalid document root key ${name}.`,
          [source],
          source.path
        );
      }
      const known = rootsByName.get(name);

      if (known) {
        compileFailure(
          'duplicate-root',
          `Schema root "${name}" is owned by both "${known.pluginName}" and "${record.pluginName}".`,
          [known, source],
          source.path
        );
      }
      rootsByName.set(name, source);
    }
  }
  const compiledRecordSets = compileSchemaRecordSets(records);

  const rootNames = new Set(rootsByName.keys());
  const targetSchema = {
    elements: {
      byType: mutableElements,
      groups: mutableGroups,
    },
    roots: rootsByName,
    unknown: unknownPolicy,
  } as unknown as Pick<CompiledEditorSchema, 'elements' | 'roots' | 'unknown'>;
  const targetSatisfiabilityCache = new Map<string, boolean>();
  const assertContentRoot = (
    root: SchemaContentRoot,
    source: Source<unknown>
  ) => {
    if (root.ownership !== 'exclusive' && root.ownership !== 'shared') {
      compileFailure(
        'invalid-content-root-ownership',
        `Schema content root at ${source.path} ownership must be "exclusive" or "shared".`,
        [source],
        `${source.path}.ownership`
      );
    }
    if (root.structure === undefined) return;
    if (root.structure?.kind !== 'set') {
      compileFailure(
        'invalid-content-root-structure',
        `Schema content root at ${source.path} structure must be { kind: "set" }.`,
        [source],
        `${source.path}.structure`
      );
    }
    if (root.ownership !== 'exclusive') {
      compileFailure(
        'invalid-content-root-structure',
        `Schema content root at ${source.path} declares a set, which needs ownership "exclusive".`,
        [source],
        `${source.path}.structure`
      );
    }
  };

  for (const element of mutableElements.values()) {
    for (const [slot, root] of element.contentRoots) {
      assertName(slot, 'Schema content root slot', root);
      assertContentRoot(root.value, root);
    }
  }
  for (const record of records) {
    for (const [index, contribution] of (
      record.contribution.contentRoots ?? []
    ).entries()) {
      const source: Source<SchemaContentRootContribution> = {
        pluginName: record.pluginName,
        path: `contentRoots.${index}`,
        value: contribution,
      };

      assertName(contribution.slot, 'Schema content root slot', source);
      assertContentRoot(contribution, source);
      const projectedTarget = cloneElementTarget(
        contribution.target,
        {
          ...source,
          path: `${source.path}.target`,
        },
        elementTypes,
        mutableGroups,
        rootNames
      );
      let matched = false;

      for (const [type, element] of mutableElements) {
        if (
          !targetCombinationIsSatisfiable(
            targetSchema,
            [projectedTarget],
            type,
            targetSatisfiabilityCache
          )
        ) {
          continue;
        }
        matched = true;
        const previous = element.contentRoots.get(contribution.slot);

        if (previous) {
          compileFailure(
            'content-root-slot-conflict',
            `Schema content root slot "${contribution.slot}" for element type "${type}" is declared by both "${previous.pluginName}" and "${record.pluginName}".`,
            [previous, source],
            source.path
          );
        }
        element.contentRoots.set(
          contribution.slot,
          Object.freeze({
            pluginName: record.pluginName,
            path: source.path,
            value: Object.freeze({
              content: contribution.content,
              ownership: contribution.ownership,
              ...(contribution.structure
                ? { structure: contribution.structure }
                : {}),
            }),
          })
        );
      }
      if (!matched) {
        compileFailure(
          'unsatisfied-content-root-target',
          `Schema content root slot "${contribution.slot}" at ${source.path} does not target any element type.`,
          [source],
          `${source.path}.target`
        );
      }
    }
  }

  for (const element of mutableElements.values()) {
    for (const root of element.contentRoots.values()) {
      if (root.value.structure && !element.behavior.void) {
        compileFailure(
          'invalid-content-root-structure',
          `Schema content root at ${root.path} declares a set, which needs a void owner, and element type "${element.type}" is not void.`,
          [root],
          `${root.path}.structure`
        );
      }
    }
  }

  const assertRootHasNoInlineTypes = (
    program: MutableContentProgram,
    label: string,
    source: Source<SchemaContent>
  ) => {
    const inlineChildTypes = sortedStrings(
      [...program.allowedElementTypes].filter((type) => inlineTypes.has(type))
    );

    if (inlineChildTypes.length === 0) return;

    const inlineChildren =
      inlineChildTypes.length === 1
        ? `inline element type "${inlineChildTypes[0]}"`
        : `inline element types ${inlineChildTypes
            .map((type) => `"${type}"`)
            .join(', ')}`;

    compileFailure(
      'inline-in-root-content',
      `${label} allows ${inlineChildren}, but a root holds blocks only. Use schema.content.openBlocks() or block types instead.`,
      [
        source,
        ...inlineChildTypes.map(
          (type) => getDefined(mutableElements.get(type)).source
        ),
      ],
      source.path
    );
  };

  const mutablePrograms = new Map<string, MutableContentProgram>();
  for (const element of mutableElements.values()) {
    const source: Source<SchemaContent> = {
      pluginName: element.source.pluginName,
      path: `${element.source.path}.content`,
      value: element.content,
    };
    const program = compileContent(
      source,
      elementTypes,
      inlineTypes,
      mutableGroups,
      textGroups,
      unknownPolicy
    );

    if (element.input.contentMarks !== undefined && !program.allowsText) {
      compileFailure(
        'invalid-element-behavior',
        `Schema element "${element.type}" declares contentMarks, which only an element whose content admits text can declare.`,
        [element.source],
        `${element.source.path}.contentMarks`
      );
    }

    const blockChildTypes = sortedStrings(
      [...program.allowedElementTypes].filter(
        (type) => mutableElements.get(type)?.behavior.inline === false
      )
    );
    const inlineChildTypes = sortedStrings(
      [...program.allowedElementTypes].filter(
        (type) => mutableElements.get(type)?.behavior.inline
      )
    );

    if (element.behavior.inline && blockChildTypes.length > 0) {
      const blockChildren =
        blockChildTypes.length === 1
          ? `block child type "${blockChildTypes[0]}"`
          : `block child types ${blockChildTypes
              .map((type) => `"${type}"`)
              .join(', ')}`;

      compileFailure(
        'inline-content-rejects-blocks',
        `Schema inline element "${element.type}" allows ${blockChildren}, but inline element content can contain only text and inline elements.`,
        [
          source,
          ...blockChildTypes.map(
            (type) => getDefined(mutableElements.get(type)).source
          ),
        ],
        source.path
      );
    }
    const allowsUnknownBlocks = ruleAllowsUnknownBlocks(
      element.content.allowed,
      textGroups,
      unknownPolicy
    );

    if (element.behavior.inline && allowsUnknownBlocks) {
      compileFailure(
        'inline-content-rejects-unknown-elements',
        `Schema inline element "${element.type}" allows unknown element children, but undeclared elements cannot be proven inline.`,
        [source],
        source.path
      );
    }

    if (
      (program.allowsText || inlineChildTypes.length > 0) &&
      (blockChildTypes.length > 0 ||
        allowsUnknownBlocks ||
        (program.prefix?.length ?? 0) > 0)
    ) {
      const mixedWith = [
        ...(blockChildTypes.length > 0 ? ['blocks'] : []),
        ...(allowsUnknownBlocks ? ['undeclared elements'] : []),
        ...((program.prefix?.length ?? 0) > 0 ? ['a required prefix'] : []),
      ].join(' and ');
      const prefixSources = (program.prefix ?? []).map(
        (slot) => getDefined(mutableElements.get(slot.type)).source
      );

      compileFailure(
        'mixed-element-content',
        `Schema element "${element.type}" mixes text or inline content with ${mixedWith}. Use schema.element.textBlock() for text and inline elements, or schema.content.openBlocks() or block types for block content.`,
        [
          source,
          ...blockChildTypes.map(
            (type) => getDefined(mutableElements.get(type)).source
          ),
          ...inlineChildTypes.map(
            (type) => getDefined(mutableElements.get(type)).source
          ),
          ...prefixSources,
        ],
        source.path
      );
    }

    if (inlineChildTypes.length > 0) {
      const inlineChildren =
        inlineChildTypes.length === 1
          ? `inline child type "${inlineChildTypes[0]}"`
          : `inline child types ${inlineChildTypes
              .map((type) => `"${type}"`)
              .join(', ')}`;

      if (!program.allowsText) {
        compileFailure(
          'inline-content-requires-text',
          `Schema element "${element.type}" allows ${inlineChildren}, but canonical inline content requires text spacers.`,
          [source],
          source.path
        );
      }
      if (program.max !== null && program.max < 3) {
        compileFailure(
          'inline-content-requires-spacers',
          `Schema element "${element.type}" allows ${inlineChildren}, but maximum content cardinality ${program.max} cannot fit one inline child and its two canonical text spacers.`,
          [source],
          source.path
        );
      }
    }

    const reach = canonicalMinimumReach(program.remainder ?? program, (type) =>
      Boolean(mutableElements.get(type)?.behavior.inline)
    );

    if (reach !== null) {
      compileFailure(
        'unconstructible-content-minimum',
        `Schema element "${element.type}" requires ${reach.min} children after any prefix, but canonical content reaches ${reach.reached} with its default.`,
        [source],
        source.path
      );
    }

    mutablePrograms.set(`element:${element.type}`, program);
    for (const [slot, root] of element.contentRoots) {
      const contentSource: Source<SchemaContent> = {
        pluginName: root.pluginName,
        path: `${root.path}.content`,
        value: root.value.content,
      };

      assertName(slot, 'Schema content root slot', contentSource);
      const innerProgram = compileContent(
        contentSource,
        elementTypes,
        inlineTypes,
        mutableGroups,
        textGroups,
        unknownPolicy
      );

      if (innerProgram.allowsText) {
        compileFailure(
          'text-in-root-content',
          `Projected root grammar at ${contentSource.path} cannot allow text nodes.`,
          [contentSource],
          contentSource.path
        );
      }
      assertRootHasNoInlineTypes(
        innerProgram,
        `Projected root grammar at ${contentSource.path}`,
        contentSource
      );
      if (root.value.structure) {
        const joinable = [...innerProgram.allowedElementTypes].find((type) => {
          const behavior = mutableElements.get(type)?.behavior;

          return !behavior?.object && !behavior?.void;
        });

        if (joinable !== undefined || innerProgram.allowsUnknownElements) {
          compileFailure(
            'invalid-content-root-structure',
            `Schema content root at ${
              root.path
            } declares a set, whose members must each be an object or a void element, and ${
              joinable === undefined ? 'an unknown element' : `"${joinable}"`
            } is neither.`,
            [root],
            `${root.path}.structure`
          );
        }
      }
      mutablePrograms.set(`contentRoot:${element.type}:${slot}`, innerProgram);
    }
  }

  const primaryProgram = compileContent(
    primaryRoot,
    elementTypes,
    inlineTypes,
    mutableGroups,
    textGroups,
    unknownPolicy
  );

  if (primaryProgram.allowsText) {
    compileFailure(
      'text-in-root-content',
      'The primary root grammar cannot allow text nodes.',
      [primaryRoot],
      primaryRoot.path
    );
  }
  assertRootHasNoInlineTypes(
    primaryProgram,
    'The primary root grammar',
    primaryRoot
  );
  mutablePrograms.set('root', primaryProgram);
  for (const [name, source] of [...rootsByName].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const program = compileContent(
      source,
      elementTypes,
      inlineTypes,
      mutableGroups,
      textGroups,
      unknownPolicy
    );

    if (program.allowsText) {
      compileFailure(
        'text-in-root-content',
        `Named root "${name}" grammar cannot allow text nodes.`,
        [source],
        source.path
      );
    }
    assertRootHasNoInlineTypes(program, `Named root "${name}" grammar`, source);
    mutablePrograms.set(`root:${name}`, program);
  }

  const constructible = new Set<string>();
  const constructing: string[] = [];
  const validateElementConstruction = (type: string) => {
    if (constructible.has(type)) return;
    const cycleIndex = constructing.indexOf(type);

    if (cycleIndex !== -1) {
      const cycle = [...constructing.slice(cycleIndex), type];
      const element = getDefined(mutableElements.get(type));

      compileFailure(
        'cyclic-content-default',
        `Schema construction defaults contain a cycle: ${cycle.join(' -> ')}.`,
        [element.source],
        element.source.path
      );
    }

    constructing.push(type);
    const contentRootProgramIds = [
      ...(mutableElements.get(type)?.contentRoots.keys() ?? []),
    ].map((slot) => `contentRoot:${type}:${slot}`);

    for (const programId of [`element:${type}`, ...contentRootProgramIds]) {
      const program = mutablePrograms.get(programId);
      const plan =
        program?.declaredDefaultPlan ??
        program?.remainder?.declaredDefaultPlan ??
        program?.defaultPlan;

      if (plan?.kind === 'element') validateElementConstruction(plan.type);
      for (const slot of program?.prefix ?? []) {
        validateElementConstruction(slot.type);
      }
    }
    constructing.pop();
    constructible.add(type);
  };

  for (const program of mutablePrograms.values()) {
    const plan =
      program.declaredDefaultPlan ??
      program.remainder?.declaredDefaultPlan ??
      program.defaultPlan;

    if (plan?.kind === 'element') {
      validateElementConstruction(plan.type);
    }
    for (const slot of program.prefix ?? []) {
      validateElementConstruction(slot.type);
    }
  }

  const frozenPrograms = new Map<string, CompiledSchemaContentProgram>();
  const defaultPlans = new Map<string, CompiledSchemaConstructionPlan>();

  for (const [id, program] of [...mutablePrograms].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    const frozen = freezeContentProgram(program);

    frozenPrograms.set(id, frozen);
    if (frozen.defaultPlan) defaultPlans.set(id, frozen.defaultPlan);
  }

  return {
    closedLocalWrites,
    compiledRecordSets,
    defaultPlans,
    definition,
    derived,
    elementTypes,
    frozenPrograms,
    groupParents,
    inlineTypes,
    memberships,
    mutableElements,
    mutableGroups,
    mutablePrograms,
    primaryProgram,
    records,
    rootNames,
    rootsByName,
    targetSatisfiabilityCache,
    targetSchema,
    textGroups,
    unknownPolicy,
  };
};
