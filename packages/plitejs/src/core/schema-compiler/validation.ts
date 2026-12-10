import type {
  EditorSchemaDeclaration,
  EditorSchemaDefinition,
  EditorSchemaDerivedDefinition,
} from '../../interfaces/schema';
import {
  COMPLETE_SCHEMA_COMMON_FIELDS,
  COMPLETE_SCHEMA_FIELDS,
  EditorSchemaCompileError,
  type EditorSchemaContributionRecord,
  type EditorSchemaDiagnostic,
  isInlineVoid,
  type Source,
} from './types';

const DEFAULT_DERIVED_EDITOR_SCHEMA: EditorSchemaDefinition = Object.freeze({
  elements: Object.freeze({
    paragraph: Object.freeze({
      content: Object.freeze({
        allowed: Object.freeze({ kind: 'text' as const }),
        default: 'text' as const,
        min: 1,
      }),
    }),
  }),
  root: Object.freeze({
    allowed: Object.freeze({ kind: 'open-blocks' as const }),
    default: Object.freeze({ type: 'paragraph' }),
  }),
  unknown: 'preserve' as const,
});

const DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD: Readonly<{
  contribution: EditorSchemaDeclaration;
  pluginName: string;
}> = Object.freeze({
  contribution: DEFAULT_DERIVED_EDITOR_SCHEMA,
  pluginName: 'core:derived-base-schema',
});

export const isCompleteSchemaDeclaration = (
  declaration: EditorSchemaDeclaration
): declaration is EditorSchemaDefinition => Object.hasOwn(declaration, 'root');

export const isDerivedSchemaDefinition = (
  definition: EditorSchemaDefinition
): definition is EditorSchemaDerivedDefinition =>
  !Object.hasOwn(definition, 'id') && !Object.hasOwn(definition, 'version');

export const createDerivedBaseSchemaRecord = (
  explicitRecords: readonly EditorSchemaContributionRecord[]
): EditorSchemaContributionRecord => {
  const ownsParagraph = explicitRecords.some(({ contribution }) =>
    Object.hasOwn(contribution.elements ?? {}, 'paragraph')
  );

  if (!ownsParagraph) {
    const inlineTypes = [
      ...new Set(
        explicitRecords.flatMap(({ contribution }) =>
          Object.entries(contribution.elements ?? {})
            .filter(
              ([, element]) =>
                element.inline === true || isInlineVoid(element.void)
            )
            .map(([type]) => type)
        )
      ),
    ].sort((left, right) => left.localeCompare(right));

    if (inlineTypes.length === 0) return DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD;

    return Object.freeze({
      contribution: Object.freeze({
        ...DEFAULT_DERIVED_EDITOR_SCHEMA,
        elements: Object.freeze({
          paragraph: Object.freeze({
            content: Object.freeze({
              allowed: Object.freeze({
                kind: 'any' as const,
                rules: Object.freeze([
                  Object.freeze({ kind: 'text' as const }),
                  Object.freeze({
                    kind: 'types' as const,
                    types: Object.freeze(inlineTypes),
                  }),
                ]),
              }),
              default: 'text' as const,
              min: 1,
            }),
          }),
        }),
      }),
      pluginName: DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD.pluginName,
    });
  }

  const ownsInlineParagraph = explicitRecords.some(({ contribution }) => {
    const paragraph = contribution.elements?.paragraph;

    return (
      paragraph !== undefined &&
      (paragraph.inline === true || isInlineVoid(paragraph.void))
    );
  });

  return Object.freeze({
    contribution: Object.freeze({
      ...DEFAULT_DERIVED_EDITOR_SCHEMA,
      elements: Object.freeze({}),
      ...(ownsInlineParagraph
        ? {
            root: Object.freeze({
              allowed: Object.freeze({ kind: 'open-blocks' as const }),
            }),
          }
        : {}),
    }),
    pluginName: DEFAULT_DERIVED_EDITOR_SCHEMA_RECORD.pluginName,
  });
};

export const assertSchemaDeclarationOwnership = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const diagnostics: EditorSchemaDiagnostic[] = [];

  for (const { contribution, pluginName } of records) {
    if (isCompleteSchemaDeclaration(contribution)) {
      for (const field of COMPLETE_SCHEMA_COMMON_FIELDS) {
        if (Object.hasOwn(contribution, field)) continue;
        diagnostics.push(
          Object.freeze({
            code: 'missing-complete-schema-field',
            plugins: Object.freeze([pluginName]),
            message: `Complete schema definition "${pluginName}" must own schema field "${field}".`,
            path: `schema.${field}`,
          })
        );
      }
      if (
        Object.hasOwn(contribution, 'id') ||
        Object.hasOwn(contribution, 'version')
      ) {
        for (const field of ['id', 'version'] as const) {
          if (Object.hasOwn(contribution, field)) continue;
          diagnostics.push(
            Object.freeze({
              code: 'missing-complete-schema-field',
              plugins: Object.freeze([pluginName]),
              message: `Named schema definition "${pluginName}" must own schema field "${field}".`,
              path: `schema.${field}`,
            })
          );
        }
      }
      continue;
    }

    for (const field of COMPLETE_SCHEMA_FIELDS) {
      if (!Object.hasOwn(contribution, field)) continue;
      diagnostics.push(
        Object.freeze({
          code: 'partial-schema-complete-field',
          plugins: Object.freeze([pluginName]),
          message: `Partial schema contribution "${pluginName}" cannot declare complete schema field "${field}".`,
          path: `schema.${field}`,
        })
      );
    }
  }

  if (diagnostics.length > 0) throw new EditorSchemaCompileError(diagnostics);
};

export const collectSchemaKeyDiagnostics = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const diagnostics: EditorSchemaDiagnostic[] = [];
  const reportShape = (pluginName: string, path: string, shape: string) => {
    diagnostics.push(
      Object.freeze({
        code: 'invalid-schema-shape',
        plugins: Object.freeze([pluginName]),
        message: `Schema declaration at ${path} must be ${shape}.`,
        path,
      })
    );
  };
  const object = (
    value: unknown,
    pluginName: string,
    path: string
  ): Readonly<Record<string, unknown>> | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      reportShape(pluginName, path, 'a plain object');
      return null;
    }
    const prototype = Object.getPrototypeOf(value);
    const plainObject =
      prototype === Object.prototype ||
      prototype === null ||
      Object.getPrototypeOf(prototype) === null;

    if (!plainObject) {
      reportShape(pluginName, path, 'a plain object');
      return null;
    }

    return value as Readonly<Record<string, unknown>>;
  };
  const array = (
    value: unknown,
    pluginName: string,
    path: string
  ): readonly unknown[] | null => {
    if (Array.isArray(value)) return value;
    reportShape(pluginName, path, 'an array');
    return null;
  };
  const check = (
    value: unknown,
    allowed: readonly string[],
    pluginName: string,
    path: string,
    options: Readonly<{
      nonEnumerable?: readonly string[];
      symbols?: boolean;
    }> = {}
  ) => {
    const record = object(value, pluginName, path);

    if (!record) return null;
    const supported = new Set(allowed);
    const supportedNonEnumerable = new Set(options.nonEnumerable);

    for (const key of Reflect.ownKeys(record)) {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (typeof key === 'symbol' && options.symbols) continue;
      const supportedKey = typeof key === 'string' && supported.has(key);
      const supportedHiddenKey =
        typeof key === 'string' &&
        descriptor?.enumerable === false &&
        supportedNonEnumerable.has(key);

      if (
        supportedKey &&
        (descriptor?.enumerable !== false || supportedHiddenKey)
      ) {
        continue;
      }
      const label = typeof key === 'symbol' ? `[${String(key)}]` : key;

      diagnostics.push(
        Object.freeze({
          code: 'unknown-schema-key',
          plugins: Object.freeze([pluginName]),
          message: `Schema declaration at ${path} does not support key "${String(
            key
          )}".`,
          path: `${path}.${label}`,
        })
      );
    }

    return record;
  };
  const visitDescriptor = (value: unknown, owner: string, path: string) => {
    const descriptor = check(
      value,
      [
        'default',
        'generate',
        'item',
        'kind',
        'omitDefault',
        'required',
        'validate',
        'validationVersion',
        'values',
      ],
      owner,
      path,
      { nonEnumerable: ['generate', 'validate'] }
    );

    if (!descriptor) return;
    if (descriptor.item !== undefined) {
      visitDescriptor(descriptor.item, owner, `${path}.item`);
    }
  };
  const visitTarget = (value: unknown, owner: string, path: string): void => {
    if (value === null) return;
    const target = object(value, owner, path);

    if (!target) return;
    const keys =
      target.kind === 'and' || target.kind === 'or'
        ? ['kind', 'targets']
        : target.kind === 'group'
          ? ['group', 'kind']
          : target.kind === 'not' || target.kind === 'parent'
            ? ['kind', 'target']
            : target.kind === 'root'
              ? ['kind', 'root']
              : target.kind === 'type'
                ? ['kind', 'type']
                : target.kind === 'types'
                  ? ['kind', 'types']
                  : ['kind'];

    check(target, keys, owner, path);
    if (target.targets !== undefined) {
      array(target.targets, owner, `${path}.targets`)?.forEach(
        (child, index) => {
          visitTarget(child, owner, `${path}.targets.${index}`);
        }
      );
    }
    if (target.types !== undefined) {
      array(target.types, owner, `${path}.types`);
    }
    if (target.target !== undefined) {
      visitTarget(target.target, owner, `${path}.target`);
    }
  };
  const visitContentRule = (
    value: unknown,
    owner: string,
    path: string
  ): void => {
    const rule = object(value, owner, path);

    if (!rule) return;
    const keys =
      rule.kind === 'all' || rule.kind === 'any'
        ? ['kind', 'rules']
        : rule.kind === 'group'
          ? ['group', 'kind', 'open']
          : rule.kind === 'not'
            ? ['kind', 'rule']
            : rule.kind === 'type'
              ? ['kind', 'type']
              : rule.kind === 'types'
                ? ['kind', 'types']
                : ['kind'];

    check(rule, keys, owner, path);
    if (rule.rules !== undefined) {
      array(rule.rules, owner, `${path}.rules`)?.forEach((child, index) => {
        visitContentRule(child, owner, `${path}.rules.${index}`);
      });
    }
    if (rule.types !== undefined) {
      array(rule.types, owner, `${path}.types`);
    }
    if (rule.rule !== undefined) {
      visitContentRule(rule.rule, owner, `${path}.rule`);
    }
  };
  const visitContent = (value: unknown, owner: string, path: string) => {
    const content = check(
      value,
      ['allowed', 'default', 'max', 'min', 'prefix'],
      owner,
      path
    );

    if (!content) return;
    visitContentRule(content.allowed, owner, `${path}.allowed`);
    if (content.default && content.default !== 'text') {
      const entry = check(
        content.default,
        ['properties', 'type'],
        owner,
        `${path}.default`
      );

      if (entry?.properties !== undefined) {
        object(entry.properties, owner, `${path}.default.properties`);
      }
    }
    if (content.prefix !== undefined) {
      array(content.prefix, owner, `${path}.prefix`)?.forEach((slot, index) => {
        const at = `${path}.prefix.${index}`;
        const entry = check(slot, ['element', 'properties'], owner, at);

        if (!entry) return;
        if (entry.element !== undefined && typeof entry.element !== 'string') {
          check(
            entry.element,
            ['kind', 'source', 'type'],
            owner,
            `${at}.element`
          );
        }
        if (entry.properties !== undefined) {
          object(entry.properties, owner, `${at}.properties`);
        }
      });
    }
  };
  const visitContentRoot = (
    value: unknown,
    owner: string,
    path: string,
    targeted: boolean
  ) => {
    if (
      !targeted &&
      typeof value === 'object' &&
      value !== null &&
      Object.hasOwn(value, 'allowed')
    ) {
      visitContent(value, owner, path);
      return;
    }
    const root = check(
      value,
      targeted
        ? ['content', 'ownership', 'slot', 'structure', 'target']
        : ['content', 'ownership', 'structure'],
      owner,
      path
    );

    if (!root) return;
    visitContent(root.content, owner, `${path}.content`);
    if (root.structure !== undefined) {
      check(root.structure, ['kind'], owner, `${path}.structure`);
    }
    if (root.target !== undefined) {
      visitTarget(root.target, owner, `${path}.target`);
    }
  };

  for (const { contribution, pluginName } of records) {
    const complete = isCompleteSchemaDeclaration(contribution);
    const declaration = check(
      contribution,
      complete
        ? [
            'contentRoots',
            'elements',
            'groups',
            'id',
            'properties',
            'records',
            'root',
            'roots',
            'unknown',
            'version',
          ]
        : [
            'contentRoots',
            'elements',
            'groups',
            'properties',
            'records',
            'roots',
          ],
      pluginName,
      'schema'
    );

    if (!declaration) continue;
    const elements =
      declaration.elements === undefined
        ? null
        : object(declaration.elements, pluginName, 'elements');

    for (const [type, value] of Object.entries(elements ?? {})) {
      const path = `elements.${type}`;
      const element = check(
        value,
        [
          'atom',
          'content',
          'contentMarks',
          'contentRoots',
          'groups',
          'inline',
          'isolating',
          'markableVoid',
          'object',
          'ownsExit',
          'properties',
          'readOnly',
          'selectable',
          'slice',
          'structure',
          'void',
        ],
        pluginName,
        path
      );

      if (!element) continue;
      if (element.content !== undefined) {
        visitContent(element.content, pluginName, `${path}.content`);
      }
      if (element.groups !== undefined) {
        array(element.groups, pluginName, `${path}.groups`);
      }
      const contentRoots =
        element.contentRoots === undefined
          ? null
          : object(element.contentRoots, pluginName, `${path}.contentRoots`);

      for (const [slot, contentRoot] of Object.entries(contentRoots ?? {})) {
        visitContentRoot(
          contentRoot,
          pluginName,
          `${path}.contentRoots.${slot}`,
          false
        );
      }
      const properties =
        element.properties === undefined
          ? null
          : object(element.properties, pluginName, `${path}.properties`);

      for (const [key, descriptor] of Object.entries(properties ?? {})) {
        visitDescriptor(descriptor, pluginName, `${path}.properties.${key}`);
      }
      if (element.slice !== undefined) {
        check(
          element.slice,
          ['endMatter', 'plainText', 'preserveContext', 'replaceWhenCovered'],
          pluginName,
          `${path}.slice`
        );
      }
      if (element.structure !== undefined) {
        const structure = object(
          element.structure,
          pluginName,
          `${path}.structure`
        );
        const keys =
          structure?.kind === 'outline'
            ? ['kind', 'level']
            : structure?.kind === 'list'
              ? ['depth', 'kind', 'membership']
              : structure?.kind === 'grid'
                ? ['columnSizes', 'columnSpan', 'kind', 'role', 'rowSpan']
                : [
                    'columnSizes',
                    'columnSpan',
                    'depth',
                    'kind',
                    'level',
                    'membership',
                    'role',
                    'rowSpan',
                  ];

        check(element.structure, keys, pluginName, `${path}.structure`);
      }
    }
    const groups =
      declaration.groups === undefined
        ? null
        : object(declaration.groups, pluginName, 'groups');

    for (const [group, value] of Object.entries(groups ?? {})) {
      const groupPath = `groups.${group}`;
      const groupDeclaration = check(value, ['extends'], pluginName, groupPath);

      if (groupDeclaration?.extends !== undefined) {
        array(groupDeclaration.extends, pluginName, `${groupPath}.extends`);
      }
    }
    if (declaration.root !== undefined) {
      visitContent(declaration.root, pluginName, 'root');
    }
    const roots =
      declaration.roots === undefined
        ? null
        : object(declaration.roots, pluginName, 'roots');

    for (const [name, value] of Object.entries(roots ?? {})) {
      visitContent(value, pluginName, `roots.${name}`);
    }
    const recordSets =
      declaration.records === undefined
        ? null
        : object(declaration.records, pluginName, 'records');

    for (const [name, value] of Object.entries(recordSets ?? {})) {
      const rawSet =
        typeof value === 'object' &&
        value !== null &&
        '~recordSet.handle' in value &&
        (value as { '~recordSet.handle'?: unknown })['~recordSet.handle'] ===
          true &&
        'spec' in value
          ? (value as { spec: unknown }).spec
          : value;

      const checkedSet = check(
        rawSet,
        [
          'constraints',
          'fields',
          'history',
          'mixins',
          'mutable',
          'namedBy',
          'orderField',
          'ownerField',
          'scope',
          'scopeTags',
          'suggestWritable',
          'tagField',
          'unknownFields',
        ],
        pluginName,
        `records.${name}`
      );
      if (checkedSet?.constraints !== undefined) {
        const constraintsPath = `records.${name}.constraints`;
        const constraintsObj = check(
          checkedSet.constraints,
          ['checks', 'foreignKeys', 'unique'],
          pluginName,
          constraintsPath
        );

        if (constraintsObj?.foreignKeys !== undefined) {
          array(
            constraintsObj.foreignKeys,
            pluginName,
            `${constraintsPath}.foreignKeys`
          )?.forEach((fk, index) => {
            check(
              fk,
              ['field', 'name', 'onDelete', 'references'],
              pluginName,
              `${constraintsPath}.foreignKeys.${index}`
            );
          });
        }
        if (constraintsObj?.unique !== undefined) {
          array(
            constraintsObj.unique,
            pluginName,
            `${constraintsPath}.unique`
          )?.forEach((uniq, index) => {
            const uniqObj = check(
              uniq,
              ['fields', 'name', 'nullsDistinct'],
              pluginName,
              `${constraintsPath}.unique.${index}`
            );

            if (uniqObj?.fields !== undefined) {
              array(
                uniqObj.fields,
                pluginName,
                `${constraintsPath}.unique.${index}.fields`
              );
            }
          });
        }
        if (constraintsObj?.checks !== undefined) {
          array(
            constraintsObj.checks,
            pluginName,
            `${constraintsPath}.checks`
          )?.forEach((chk, index) => {
            const chkObj = check(
              chk,
              ['check', 'fields', 'message', 'name'],
              pluginName,
              `${constraintsPath}.checks.${index}`
            );

            if (chkObj?.fields !== undefined) {
              array(
                chkObj.fields,
                pluginName,
                `${constraintsPath}.checks.${index}.fields`
              );
            }
          });
        }
      }
    }
    if (declaration.contentRoots !== undefined) {
      array(declaration.contentRoots, pluginName, 'contentRoots')?.forEach(
        (value, index) => {
          visitContentRoot(value, pluginName, `contentRoots.${index}`, true);
        }
      );
    }
    if (declaration.properties !== undefined) {
      array(declaration.properties, pluginName, 'properties')?.forEach(
        (value, index) => {
          const path = `properties.${index}`;
          const property = object(value, pluginName, path);
          const placement = property?.placement;

          if (!property) return;
          check(
            property,
            placement === 'text'
              ? [
                  'copy',
                  'exclusive',
                  'expand',
                  'inclusive',
                  'key',
                  'placement',
                  'role',
                  'split',
                  'target',
                  'typeChange',
                  'value',
                ]
              : [
                  'copy',
                  'key',
                  'landing',
                  'placement',
                  'references',
                  'role',
                  'split',
                  'target',
                  'typeChange',
                  'unique',
                  'value',
                ],
            pluginName,
            path,
            { symbols: true }
          );
          if (property.exclusive !== undefined) {
            array(property.exclusive, pluginName, `${path}.exclusive`)?.forEach(
              (innerValue, groupIndex) => {
                const groupPath = `${path}.exclusive.${groupIndex}`;
                const group = check(
                  innerValue,
                  ['id', 'kind'],
                  pluginName,
                  groupPath
                );

                if (
                  group &&
                  (typeof group.id !== 'string' ||
                    group.id.length === 0 ||
                    group.kind !== 'exclusive')
                ) {
                  diagnostics.push(
                    Object.freeze({
                      code: 'invalid-schema-declaration',
                      plugins: Object.freeze([pluginName]),
                      message: `Schema declaration at ${groupPath} must be an exclusive property group with a non-empty id.`,
                      path: groupPath,
                    })
                  );
                }
              }
            );
          }
          if (
            property.key !== null &&
            typeof property.key === 'object' &&
            !Array.isArray(property.key)
          ) {
            check(property.key, ['kind', 'prefix'], pluginName, `${path}.key`);
          }
          if (property.references !== undefined) {
            check(
              property.references,
              ['key', 'map'],
              pluginName,
              `${path}.references`
            );
          }
          visitDescriptor(property.value, pluginName, `${path}.value`);
          if (property.target !== undefined) {
            visitTarget(property.target, pluginName, `${path}.target`);
          }
        }
      );
    }
  }

  if (diagnostics.length > 0) throw new EditorSchemaCompileError(diagnostics);
};

export const collectSchemaOwnershipConflictDiagnostics = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const diagnostics: EditorSchemaDiagnostic[] = [];
  const collect = (
    code: string,
    label: string,
    pathFor: (key: string) => string,
    declarationsFor: (
      contribution: EditorSchemaDeclaration
    ) => Readonly<Record<string, unknown>> | undefined
  ) => {
    const sources = new Map<string, Array<Source<unknown>>>();

    for (const record of records) {
      for (const [key, value] of Object.entries(
        declarationsFor(record.contribution) ?? {}
      )) {
        const source: Source<unknown> = {
          pluginName: record.pluginName,
          path: pathFor(key),
          value,
        };

        sources.set(key, [...(sources.get(key) ?? []), source]);
      }
    }

    for (const [key, owners] of sources) {
      if (owners.length < 2) continue;
      const names = owners.map(({ pluginName }) => pluginName);
      const ownership =
        names.length === 2
          ? `both "${names[0]}" and "${names[1]}"`
          : `plugins ${names.map((name) => `"${name}"`).join(', ')}`;

      diagnostics.push(
        Object.freeze({
          code,
          plugins: Object.freeze(names),
          message: `Schema ${label} "${key}" is owned by ${ownership}.`,
          path: pathFor(key),
        })
      );
    }
  };

  collect(
    'duplicate-group',
    'group',
    (key) => `groups.${key}`,
    ({ groups }) => groups
  );
  collect(
    'duplicate-element-type',
    'element type',
    (key) => `elements.${key}`,
    ({ elements }) => elements
  );
  collect(
    'duplicate-root',
    'root',
    (key) => `roots.${key}.content`,
    ({ roots }) => roots
  );

  if (diagnostics.length > 0) throw new EditorSchemaCompileError(diagnostics);
};
