/**
 * Zero-baseline formal invariant checker for the `compiler` scope:
 *   1. JSON `default` array-order sensitivity in `canonicalDeclaration` across
 *      schema-keyword keys (`types`, `groups`, `properties`, `rules`, `targets`,
 *      `extends`), map-key non-collision (`elements`, `properties`, `roots`),
 *      and reconfiguration parity with cold compilation.
 *   2. Explicit `defineEditorSchema` (`closedLocalWrites: true`) vs plain
 *      contribution (`closedLocalWrites: false`) cache isolation in
 *      `COMPILED_SCHEMA_CACHE` and delta reporting.
 *   3. Cold-compile === warm-path (`COMPILED_SCHEMA_CACHE` rebind miss,
 *      `REBIND_CACHE_ROOT` hit, `isBoundTo` hit, and `plugin-publication`
 *      blueprint hit) parity for stateful custom validators on scalar defaults,
 *      nested `set.item` defaults, record-set field defaults, and content
 *      `prefix` slot properties — asserting identical diagnostic message, path,
 *      owning plugin, and single invocation on `isBoundTo`.
 *   4. Zero closure retention and zero stale `hasCustomValidators` leakage
 *      through `stripCompiledEditorSchemaRuntimeValidations`, `REBIND_CACHE_ROOT`,
 *      and `getIdentity()`.
 *   5. Cross-editor `VALIDATED_BY_SCHEMA` isolation (via `ed1.read.document()`)
 *      under shared frozen stateful validators, and same-editor
 *      `CompiledEditorSchema` identity preservation across 2+ non-schema
 *      reconfigures.
 *   6. Canonical `EditorSchemaContract` JSON key-order round-trip, valid-hash
 *      `counter` rejection with positive `string` control, and `preserve`-mode
 *      wire-contract diffing.
 *   7. `createCompiledEditorSchemaDelta` completeness for `exclusiveGroupIds`
 *      and `closedLocalWrites`.
 *
 * Run:
 *   pnpm check:compiler-invariants
 *   pnpm check:compiler-invariants --light
 *   pnpm check:compiler-invariants --case='<id>'
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  createEditor,
  defineEditorSchema,
  definePlugin,
  definePluginCompartment,
  defineRecordSet,
  property,
  schema,
  target,
} from '../src';
import {
  diffEditorSchemaContracts,
  readEditorSchemaContract,
} from '../src/compiler';
import { deepFreeze } from '../src/core/change/json';
import {
  compileEditorSchemaContributions,
  createCompiledEditorSchemaDelta,
  createEditorSchemaContract,
  getEditorSchemaDeclarationKey,
  rebindCompiledEditorSchemaRuntimeValidations,
  stripCompiledEditorSchemaRuntimeValidations,
} from '../src/core/schema-compiler';
import { computeSchemaFingerprint } from '../src/core/schema-compiler/fingerprint';
import {
  createSchemaContributionRegistry,
  mergeSchemaContributionRegistries,
  registerSchemaContribution,
} from '../src/core/schema-contribution-registry';
import { getCompiledEditorSchema } from '../src/internal';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const caseArg = args.find((arg) => arg.startsWith('--case='));
const selectedCase = caseArg ? caseArg.slice('--case='.length) : null;
const seedArg = args.find((arg) => arg.startsWith('--seed='));
const seed = seedArg ? Number(seedArg.slice('--seed='.length)) : 20_261_213;

const failures: Array<{ detail: string; id: string }> = [];
const reached = new Set<string>();
let matchedCases = 0;

const markReached = (label: string) => {
  reached.add(label);
};

const runCase = (id: string, fn: () => void) => {
  if (selectedCase && id !== selectedCase) return;
  matchedCases += 1;
  try {
    fn();
  } catch (error) {
    failures.push({
      detail:
        error instanceof Error ? (error.stack ?? error.message) : String(error),
      id,
    });
  }
};

const captureCompileError = (fn: () => unknown): Error => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof Error, 'expected Error to be thrown');
    return error;
  }
  throw new Error('Expected function to throw a compile error');
};

const assertDiagnosticParity = (
  warmError: Error,
  coldError: Error,
  label: string
) => {
  assert.equal(
    warmError.message,
    coldError.message,
    `${label}: message mismatch`
  );
  const warmDiags = (
    warmError as Error & {
      diagnostics?: ReadonlyArray<{
        code: string;
        path: string;
        plugins: readonly string[];
      }>;
    }
  ).diagnostics;
  const coldDiags = (
    coldError as Error & {
      diagnostics?: ReadonlyArray<{
        code: string;
        path: string;
        plugins: readonly string[];
      }>;
    }
  ).diagnostics;

  if (coldDiags || warmDiags) {
    assert.deepEqual(warmDiags, coldDiags, `${label}: diagnostics mismatch`);
  }
};

const assertNoClosures = (
  value: unknown,
  path: string,
  allowedFunctionKeys = new Set(['getIdentity']),
  seen = new Set<object>()
): void => {
  if (value === null || value === undefined) return;
  if (typeof value === 'function') {
    throw new Error(`COMPILER-STRIP-001: live function retained at ${path}`);
  }
  if (typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);

  if (value instanceof Map) {
    for (const [key, entry] of value) {
      assertNoClosures(
        entry,
        `${path}.get(${String(key)})`,
        allowedFunctionKeys,
        seen
      );
    }
    return;
  }
  if (value instanceof Set) {
    let i = 0;
    for (const entry of value) {
      assertNoClosures(entry, `${path}[${i}]`, allowedFunctionKeys, seen);
      i += 1;
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoClosures(value[i], `${path}[${i}]`, allowedFunctionKeys, seen);
    }
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    const keyLabel = String(key);
    const entry = Reflect.get(value, key);

    if (typeof entry === 'function' && allowedFunctionKeys.has(keyLabel)) {
      continue;
    }
    assertNoClosures(entry, `${path}.${keyLabel}`, allowedFunctionKeys, seen);
  }
};

runCase('json-default-array-order-cache', () => {
  const schemaKeywords = [
    'extends',
    'groups',
    'properties',
    'rules',
    'targets',
    'types',
  ] as const;

  fc.assert(
    fc.property(
      fc.constantFrom(...schemaKeywords),
      fc.string({ minLength: 1, maxLength: 6 }),
      fc.string({ minLength: 1, maxLength: 6 }),
      (keyword, first, second) => {
        fc.pre(first !== second);
        const makeContribution = (items: readonly string[]) => ({
          elements: {
            p: {
              ...schema.element.textBlock(),
              properties: {
                meta: property.json({ default: { [keyword]: items } }),
              },
            },
          },
        });
        const keyA = getEditorSchemaDeclarationKey([
          { contribution: makeContribution([first, second]), pluginName: 'p' },
        ]);
        const keyB = getEditorSchemaDeclarationKey([
          { contribution: makeContribution([second, first]), pluginName: 'p' },
        ]);

        assert.notEqual(
          keyA,
          keyB,
          `COMPILER-KEY-001: JSON default array order under "${keyword}" must change declarationKey`
        );
      }
    ),
    { numRuns: isLight ? 12 : 40, seed }
  );

  const makePlugin = (order: readonly string[]) =>
    definePlugin('json-order-plugin', {
      schema: {
        elements: {
          p: {
            ...schema.element.textBlock(),
            properties: {
              meta: property.json({ default: { types: order } }),
            },
          },
        },
      },
    });
  const slot = definePluginCompartment('json-order-slot');
  const editor = createEditor({
    plugins: [slot.of(makePlugin(['a', 'b']))],
  });
  const fpAB = getCompiledEditorSchema(editor).getIdentity().fingerprint;

  editor.update((tx) => {
    tx.plugins.reconfigure(slot, makePlugin(['b', 'a']));
  });
  const fpBA = getCompiledEditorSchema(editor).getIdentity().fingerprint;
  const coldBA = createEditor({ plugins: [makePlugin(['b', 'a'])] });
  const fpColdBA = getCompiledEditorSchema(coldBA).getIdentity().fingerprint;

  assert.notEqual(
    fpAB,
    fpBA,
    'COMPILER-KEY-002: reconfigure must reflect JSON default array order'
  );
  assert.equal(
    fpBA,
    fpColdBA,
    'COMPILER-KEY-003: reconfigured fingerprint must match cold compile'
  );

  // User map keys matching schema keywords must not trigger inValueData false positives
  const elementsCollision = (groups: readonly string[]) => ({
    elements: {
      element: schema.element.textBlock(),
      properties: { ...schema.element.textBlock(), groups },
    },
  });

  assert.equal(
    getEditorSchemaDeclarationKey([
      { contribution: elementsCollision(['g1', 'g2']), pluginName: 'p' },
    ]),
    getEditorSchemaDeclarationKey([
      { contribution: elementsCollision(['g2', 'g1']), pluginName: 'p' },
    ]),
    'COMPILER-KEY-004: elements map containing "element" and "properties" must still normalize groups'
  );

  const rootsCollision = (types: readonly string[]) => ({
    elements: {
      a: schema.element.textBlock(),
      b: schema.element.textBlock(),
    },
    roots: {
      allowed: schema.content.type('a', { min: 1 }),
      default: schema.content.types(types, {
        default: { type: 'a' },
        min: 1,
      }),
    },
  });

  assert.equal(
    getEditorSchemaDeclarationKey([
      { contribution: rootsCollision(['a', 'b']), pluginName: 'p' },
    ]),
    getEditorSchemaDeclarationKey([
      { contribution: rootsCollision(['b', 'a']), pluginName: 'p' },
    ]),
    'COMPILER-KEY-005: roots map containing "allowed" and "default" must still normalize types'
  );

  const propMapCollision = (items: readonly string[]) => ({
    elements: {
      card: {
        ...schema.element.textBlock(),
        properties: {
          allowed: property.boolean(),
          default: property.set(property.string(), { default: items }),
        },
      },
    },
  });

  assert.equal(
    getEditorSchemaDeclarationKey([
      { contribution: propMapCollision(['a', 'b']), pluginName: 'p' },
    ]),
    getEditorSchemaDeclarationKey([
      { contribution: propMapCollision(['b', 'a']), pluginName: 'p' },
    ]),
    'COMPILER-KEY-006: properties map containing "allowed" and "default" must still normalize set defaults'
  );

  markReached('json-default-array-order-cache');
});

runCase('explicit-schema-closed-local-writes-cache', () => {
  const plainContribution = {
    elements: { p: schema.element.textBlock() },
    root: schema.content.type('p', { min: 1 }),
    unknown: 'preserve' as const,
  };
  const explicitDef = defineEditorSchema('explicit-closed-local-test', {
    elements: { p: schema.element.textBlock() },
    root: schema.content.type('p', { min: 1 }),
    unknown: 'preserve',
  });

  const plainKey = getEditorSchemaDeclarationKey([
    { contribution: plainContribution, pluginName: 'schema:explicit-test' },
  ]);
  const explicitKey = getEditorSchemaDeclarationKey([
    { contribution: explicitDef.schema, pluginName: 'schema:explicit-test' },
  ]);

  assert.notEqual(
    plainKey,
    explicitKey,
    'COMPILER-EXPLICIT-001: explicit defineEditorSchema must not share declarationKey with plain contribution'
  );

  const plainReg = createSchemaContributionRegistry();
  registerSchemaContribution(
    plainReg,
    'schema:explicit-test',
    plainContribution
  );
  const plainMerged = mergeSchemaContributionRegistries(
    plainReg,
    createSchemaContributionRegistry(),
    0
  );

  const explicitReg = createSchemaContributionRegistry();
  registerSchemaContribution(
    explicitReg,
    'schema:explicit-test',
    explicitDef.schema
  );
  const explicitMerged = mergeSchemaContributionRegistries(
    explicitReg,
    createSchemaContributionRegistry(),
    0,
    plainMerged
  );

  assert.equal(plainMerged.compiled.closedLocalWrites, false);
  assert.equal(explicitMerged.compiled.closedLocalWrites, true);
  assert.ok(
    explicitMerged.delta !== null,
    'COMPILER-EXPLICIT-002: closedLocalWrites transition must produce a non-null schema delta'
  );
  markReached('explicit-schema-closed-local-writes-cache');
});

runCase('warm-custom-validator-parity', () => {
  // 3a. Prefix slot stateful validator across cold, blueprint hit, trie hit, isBoundTo, AND rebind miss
  let allowPrefix = true;
  const makePrefixContribution = () => ({
    elements: {
      box: {
        content: {
          allowed: { kind: 'type' as const, type: 'item' },
          min: 1,
          prefix: [{ element: 'item', properties: { tag: 'ok' } }],
        },
      },
      item: {
        ...schema.element.textBlock(),
        properties: {
          tag: property.string({
            validate: (v: string) => allowPrefix && v === 'ok',
            validationVersion: 1,
          }),
        },
      },
      p: schema.element.textBlock(),
    },
    root: schema.content.types(['p', 'box'], {
      default: { type: 'p' },
      min: 1,
    }),
  });
  const frozenPrefixSchema = deepFreeze(makePrefixContribution());
  const frozenPrefixPlugin = definePlugin('frozen-prefix-blueprint', {
    schema: frozenPrefixSchema,
  });

  const ed1 = createEditor({ plugins: [frozenPrefixPlugin] });
  const coldPrefixCompiled = getCompiledEditorSchema(ed1);
  const strippedPrefix =
    stripCompiledEditorSchemaRuntimeValidations(coldPrefixCompiled);
  const frozenPrefixRecords = [
    { contribution: frozenPrefixSchema, pluginName: 'frozen-prefix-blueprint' },
  ];

  // Populate REBIND_CACHE_ROOT on strippedPrefix while allowed
  const reboundPrefix = rebindCompiledEditorSchemaRuntimeValidations(
    strippedPrefix,
    frozenPrefixRecords,
    0
  );

  allowPrefix = false;
  const coldPrefixError = captureCompileError(() =>
    compileEditorSchemaContributions(frozenPrefixRecords)
  );
  const blueprintPrefixError = captureCompileError(() =>
    createEditor({ plugins: [frozenPrefixPlugin] })
  );
  const triePrefixError = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      strippedPrefix,
      frozenPrefixRecords,
      0
    )
  );
  const isBoundPrefixError = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      reboundPrefix,
      frozenPrefixRecords,
      0
    )
  );
  // Non-frozen fresh records force rebind-miss -> replaceCompiledPropertyDescriptors
  const rebindMissPrefixError = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      strippedPrefix,
      [
        {
          contribution: makePrefixContribution(),
          pluginName: 'frozen-prefix-blueprint',
        },
      ],
      0
    )
  );

  assertDiagnosticParity(
    blueprintPrefixError,
    coldPrefixError,
    'COMPILER-WARM-PREFIX-BLUEPRINT'
  );
  assertDiagnosticParity(
    triePrefixError,
    coldPrefixError,
    'COMPILER-WARM-PREFIX-TRIE'
  );
  assertDiagnosticParity(
    isBoundPrefixError,
    coldPrefixError,
    'COMPILER-WARM-PREFIX-BOUND'
  );
  assertDiagnosticParity(
    rebindMissPrefixError,
    coldPrefixError,
    'COMPILER-WARM-PREFIX-MISS'
  );

  // 3b. Scalar property default (non-enumerable builder validate) across cold & all warm paths
  let allowScalar = true;
  const makeScalarContribution = () => ({
    elements: {
      p: {
        ...schema.element.textBlock(),
        properties: {
          code: property.string({
            default: 'ok',
            validate: (v: string) => allowScalar && v === 'ok',
            validationVersion: 1,
          }),
        },
      },
    },
  });
  const frozenScalar = deepFreeze(makeScalarContribution());
  const nonFrozenScalar = makeScalarContribution();
  const scalarPlugin = definePlugin('scalar-default-plugin', {
    schema: frozenScalar,
  });

  const scalarEd = createEditor({ plugins: [scalarPlugin] });
  const strippedScalar = stripCompiledEditorSchemaRuntimeValidations(
    getCompiledEditorSchema(scalarEd)
  );
  const frozenScalarRecords = [
    { contribution: frozenScalar, pluginName: 'scalar-default-plugin' },
  ];
  const reboundScalar = rebindCompiledEditorSchemaRuntimeValidations(
    strippedScalar,
    frozenScalarRecords,
    0
  );

  allowScalar = false;
  const coldScalarErr = captureCompileError(() =>
    compileEditorSchemaContributions(frozenScalarRecords)
  );
  const blueprintScalarErr = captureCompileError(() =>
    createEditor({ plugins: [scalarPlugin] })
  );
  const trieScalarErr = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      strippedScalar,
      frozenScalarRecords,
      0
    )
  );
  const boundScalarErr = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      reboundScalar,
      frozenScalarRecords,
      0
    )
  );
  const missScalarErr = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      strippedScalar,
      [
        {
          contribution: nonFrozenScalar,
          pluginName: 'scalar-default-plugin',
        },
      ],
      0
    )
  );

  assertDiagnosticParity(
    blueprintScalarErr,
    coldScalarErr,
    'COMPILER-WARM-SCALAR-BLUEPRINT'
  );
  assertDiagnosticParity(
    trieScalarErr,
    coldScalarErr,
    'COMPILER-WARM-SCALAR-TRIE'
  );
  assertDiagnosticParity(
    boundScalarErr,
    coldScalarErr,
    'COMPILER-WARM-SCALAR-BOUND'
  );
  assertDiagnosticParity(
    missScalarErr,
    coldScalarErr,
    'COMPILER-WARM-SCALAR-MISS'
  );

  // 3c. Nested set-of-set item default with NO outer set default across cold & warm paths
  let allowNestedSet = true;
  const nestedSetContribution = deepFreeze({
    elements: {
      p: {
        ...schema.element.textBlock(),
        properties: {
          tags: property.set(
            property.set(
              property.string({
                validate: (item: string) => allowNestedSet && item === 'ok',
                validationVersion: 1,
              }),
              { default: ['ok'] }
            )
          ),
        },
      },
    },
  });
  const nestedSetPlugin = definePlugin('nested-set-default-plugin', {
    schema: nestedSetContribution,
  });

  const nestedEd = createEditor({ plugins: [nestedSetPlugin] });
  const strippedNested = stripCompiledEditorSchemaRuntimeValidations(
    getCompiledEditorSchema(nestedEd)
  );
  const nestedRecords = [
    {
      contribution: nestedSetContribution,
      pluginName: 'nested-set-default-plugin',
    },
  ];
  const reboundNested = rebindCompiledEditorSchemaRuntimeValidations(
    strippedNested,
    nestedRecords,
    0
  );

  allowNestedSet = false;
  const coldNestedErr = captureCompileError(() =>
    compileEditorSchemaContributions(nestedRecords)
  );
  const blueprintNestedErr = captureCompileError(() =>
    createEditor({ plugins: [nestedSetPlugin] })
  );
  const trieNestedErr = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      strippedNested,
      nestedRecords,
      0
    )
  );
  const boundNestedErr = captureCompileError(() =>
    rebindCompiledEditorSchemaRuntimeValidations(
      reboundNested,
      nestedRecords,
      0
    )
  );

  assertDiagnosticParity(
    blueprintNestedErr,
    coldNestedErr,
    'COMPILER-WARM-NESTED-BLUEPRINT'
  );
  assertDiagnosticParity(
    trieNestedErr,
    coldNestedErr,
    'COMPILER-WARM-NESTED-TRIE'
  );
  assertDiagnosticParity(
    boundNestedErr,
    coldNestedErr,
    'COMPILER-WARM-NESTED-BOUND'
  );

  // 3d. Record-set field default: exact diagnostic parity + single call on isBoundTo
  let allowRecordDefault = true;
  let recordValidateCalls = 0;
  const CustomRecord = defineRecordSet('custom-rec', {
    fields: {
      code: property.string({
        default: 'ok',
        validate: (v: string) => {
          recordValidateCalls += 1;
          return allowRecordDefault && v === 'ok';
        },
        validationVersion: 1,
      }),
    },
    mutable: true,
  });
  const recContribution = deepFreeze({
    elements: { p: schema.element.textBlock() },
    records: { customRec: CustomRecord },
  });
  const recPlugin = definePlugin('frozen-rec-default-owner', {
    schema: recContribution,
  });
  const recRecords = [
    { contribution: recContribution, pluginName: 'frozen-rec-default-owner' },
  ];
  const coldRecCompiled = compileEditorSchemaContributions(recRecords);

  // isBoundTo must invoke record default validator exactly once (inside compileSchemaRecordSets), not twice
  recordValidateCalls = 0;
  rebindCompiledEditorSchemaRuntimeValidations(
    coldRecCompiled,
    [
      {
        contribution: { ...recContribution },
        pluginName: 'frozen-rec-default-owner',
      },
    ],
    0
  );
  assert.equal(
    recordValidateCalls,
    1,
    'COMPILER-WARM-REC-ONCE: isBoundTo must validate record default exactly once'
  );

  createEditor({ plugins: [recPlugin] });
  allowRecordDefault = false;
  const coldRecErr = captureCompileError(() =>
    compileEditorSchemaContributions(recRecords)
  );
  const blueprintRecErr = captureCompileError(() =>
    createEditor({ plugins: [recPlugin] })
  );

  assertDiagnosticParity(
    blueprintRecErr,
    coldRecErr,
    'COMPILER-WARM-REC-BLUEPRINT'
  );

  markReached('warm-custom-validator-parity');
});

runCase('structural-strip-no-closures-no-stale-flag', () => {
  const closedOver = { secret: 'must-not-leak' };
  const secretValidator = (v: string) => v !== closedOver.secret;
  const compiled = compileEditorSchemaContributions([
    {
      contribution: {
        elements: {
          p: {
            ...schema.element.textBlock(),
            properties: {
              title: property.string({
                validate: secretValidator,
                validationVersion: 1,
              }),
            },
          },
        },
        records: {
          items: defineRecordSet('strip-items', {
            constraints: {
              checks: [{ check: () => true, name: 'always' }],
            },
            fields: {
              label: property.string({
                validate: secretValidator,
                validationVersion: 1,
              }),
            },
            mutable: true,
          }),
        },
      },
      pluginName: 'strip-test',
    },
  ]);

  const stripped = stripCompiledEditorSchemaRuntimeValidations(compiled);

  assert.equal('hasCustomValidators' in stripped, false);
  assert.equal('customValueChecks' in stripped, false);
  assert.equal('elementIdMint' in stripped, false);
  assert.equal('reservedElementId' in stripped, false);
  assertNoClosures(stripped, 'stripped');
  assert.equal(
    stripped.getIdentity().fingerprint,
    compiled.getIdentity().fingerprint
  );

  // Validator-free structural schema rebound twice onto frozen validator-carrying records
  // (1st call populates REBIND_CACHE_ROOT leaf, 2nd call hits REBIND_CACHE_ROOT leaf).
  const noValContribution = {
    elements: {
      p: {
        ...schema.element.textBlock(),
        properties: { code: property.string() },
      },
    },
  };
  const withValContribution = deepFreeze({
    elements: {
      p: {
        ...schema.element.textBlock(),
        properties: {
          code: property.string({
            validate: (v: string) => v === 'ok',
            validationVersion: 1,
          }),
        },
      },
    },
  });
  const noValRecords = [
    { contribution: noValContribution, pluginName: 'shared-shape-kit' },
  ];
  const withValRecords = [
    { contribution: withValContribution, pluginName: 'shared-shape-kit' },
  ];

  const compiledNoVal = compileEditorSchemaContributions(noValRecords);
  assert.equal(compiledNoVal.hasCustomValidators, false);
  const strippedNoVal =
    stripCompiledEditorSchemaRuntimeValidations(compiledNoVal);

  const reboundFirst = rebindCompiledEditorSchemaRuntimeValidations(
    strippedNoVal,
    withValRecords,
    0
  );
  const reboundTrieHit = rebindCompiledEditorSchemaRuntimeValidations(
    strippedNoVal,
    withValRecords,
    0
  );

  assert.equal(
    reboundFirst.hasCustomValidators,
    true,
    'COMPILER-STRIP-002: first rebind onto validator-free structural schema must set hasCustomValidators=true'
  );
  assert.equal(
    reboundTrieHit.hasCustomValidators,
    true,
    'COMPILER-STRIP-003: REBIND_CACHE_ROOT hit onto validator-free structural schema must set hasCustomValidators=true'
  );
  markReached('structural-strip-no-closures-no-stale-flag');
});

runCase('validated-by-schema-isolation-and-reconfigure', () => {
  let rejectMagic = false;
  const frozenStatefulPlugin = definePlugin('stateful-doc-validator', {
    schema: deepFreeze({
      elements: {
        p: {
          ...schema.element.textBlock(),
          properties: {
            code: property.string({
              validate: (v: string) => !(rejectMagic && v === 'magic'),
              validationVersion: 1,
            }),
          },
        },
      },
    }),
  });
  const noopSlot = definePluginCompartment('noop-reconfig-slot');
  const ed1 = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'hi' }], code: 'magic', type: 'p' }],
    },
    plugins: [frozenStatefulPlugin, noopSlot.of([])],
  });
  const schema1Before = getCompiledEditorSchema(ed1);
  // Use the exact immutable validated root array owned by ed1 (present in VALIDATED_BY_SCHEMA)
  const ed1ValidatedChildren = ed1.read.children();

  // Flip stateful validator: ed2 MUST NOT trust ed1's VALIDATED_BY_SCHEMA entry when adopting ed1ValidatedChildren
  rejectMagic = true;
  const ed2 = createEditor({
    plugins: [frozenStatefulPlugin],
  });

  assert.throws(
    () => {
      ed2.update((tx) => {
        tx.value.replace({ children: ed1ValidatedChildren });
      });
    },
    /magic|invalid|property|custom validation/i,
    'COMPILER-ISO-001: second editor adopting ed1.read.children() must not reuse ed1 VALIDATED_BY_SCHEMA owner'
  );

  // Same-editor 2+ non-schema reconfigures must preserve CompiledEditorSchema identity
  rejectMagic = false;
  const noopA = definePlugin('noop-a', {});
  const noopB = definePlugin('noop-b', {});

  ed1.update((tx) => {
    tx.plugins.reconfigure(noopSlot, noopA);
  });
  const schema1AfterFirst = getCompiledEditorSchema(ed1);

  ed1.update((tx) => {
    tx.plugins.reconfigure(noopSlot, noopB);
  });
  const schema1AfterSecond = getCompiledEditorSchema(ed1);

  assert.equal(
    schema1AfterFirst,
    schema1Before,
    'COMPILER-ISO-002: first non-schema reconfigure must preserve CompiledEditorSchema identity'
  );
  assert.equal(
    schema1AfterSecond,
    schema1Before,
    'COMPILER-ISO-003: second non-schema reconfigure (REBIND_CACHE_ROOT hit) must preserve CompiledEditorSchema identity'
  );
  markReached('validated-by-schema-isolation-and-reconfigure');
});

runCase('contract-canonical-roundtrip-and-diff', () => {
  const named = defineEditorSchema('contract-inv-named', {
    elements: { p: schema.element.textBlock() },
    id: 'contract-inv',
    properties: [
      schema.elementProperty('tag', property.string(), {
        target: target.type('p'),
      }),
    ],
    root: schema.content.type('p', { min: 1 }),
    unknown: 'preserve',
    version: 1,
  });
  const contract = createEditorSchemaContract(
    compileEditorSchemaContributions([
      { contribution: named.schema, pluginName: named.name },
    ])
  );
  const json = JSON.stringify(contract, null, 2);
  const parsed = readEditorSchemaContract(JSON.parse(json));

  assert.ok(parsed, 'COMPILER-CONTRACT-001: round-tripped contract must parse');
  assert.deepEqual(Object.keys(contract.identity), [
    'fingerprint',
    'id',
    'kind',
    'version',
  ]);
  assert.equal(JSON.stringify(parsed, null, 2), json);

  // Recompute a cryptographically matching fingerprint for both positive ('string')
  // and negative ('counter') variants so rejection proves isContractDescriptor rejected 'counter'.
  const buildMutatedContract = (kind: 'counter' | 'string') => {
    const mutated = structuredClone(JSON.parse(json));
    mutated.properties.byId[0].descriptor.kind = kind;
    const fp = computeSchemaFingerprint({
      elements: mutated.elements.byType,
      groups: mutated.elements.groups,
      primaryRootContent: mutated.primaryRoot.content,
      properties: mutated.properties.byId,
      roots: mutated.roots,
      storageRevision: mutated.storageRevision,
      unknown: mutated.unknown,
    });
    mutated.fingerprint = fp;
    mutated.identity.fingerprint = fp;
    return mutated;
  };

  assert.ok(
    readEditorSchemaContract(buildMutatedContract('string')),
    'COMPILER-CONTRACT-002: positive control with kind:"string" and recomputed fingerprint must pass'
  );
  assert.equal(
    readEditorSchemaContract(buildMutatedContract('counter')),
    undefined,
    'COMPILER-CONTRACT-003: readEditorSchemaContract must reject kind:"counter" even with valid fingerprint'
  );

  // Preserve-mode wire-contract property addition (unique: true) requires migration
  const withUnique = createEditorSchemaContract(
    compileEditorSchemaContributions([
      {
        contribution: defineEditorSchema('contract-inv-named-v2', {
          elements: { p: schema.element.textBlock() },
          id: 'contract-inv',
          properties: [
            schema.elementProperty('tag', property.string(), {
              target: target.type('p'),
            }),
            schema.elementProperty(
              'slug',
              property.string({ generate: () => 'slug-1' }),
              {
                role: 'metadata',
                target: target.type('p'),
                typeChange: 'preserve-if-allowed',
                unique: true,
              }
            ),
          ],
          root: schema.content.type('p', { min: 1 }),
          unknown: 'preserve',
          version: 2,
        }).schema,
        pluginName: 'contract-inv-named',
      },
    ])
  );
  const diff = diffEditorSchemaContracts(contract, withUnique);

  assert.equal(
    diff.requiresMigration,
    true,
    'COMPILER-CONTRACT-004: adding unique element property in preserve mode must require migration'
  );
  markReached('contract-canonical-roundtrip-and-diff');
});

runCase('delta-completeness', () => {
  const toneGroup = schema.property.exclusive('tone');
  const otherToneGroup = schema.property.exclusive('otherTone');
  const baseMark = compileEditorSchemaContributions([
    {
      contribution: {
        elements: { p: schema.element.textBlock() },
        properties: [
          schema.textProperty('toneA', property.boolean(), {
            exclusive: [toneGroup],
          }),
        ],
      },
      pluginName: 'delta-mark',
    },
  ]);
  const changedMark = compileEditorSchemaContributions([
    {
      contribution: {
        elements: { p: schema.element.textBlock() },
        properties: [
          schema.textProperty('toneA', property.boolean(), {
            exclusive: [otherToneGroup],
          }),
        ],
      },
      pluginName: 'delta-mark',
    },
  ]);

  const delta = createCompiledEditorSchemaDelta(baseMark, changedMark);

  assert.ok(
    delta !== null && delta.propertyIds.length > 0,
    'COMPILER-DELTA-001: changing exclusiveGroupIds must produce a non-null delta'
  );
  markReached('delta-completeness');
});

runCase('calibration:closure-oracle-catches-leak', () => {
  let caught = false;

  try {
    assertNoClosures({ nested: { leaked: () => true } }, 'calibration');
  } catch {
    caught = true;
  }
  assert.equal(
    caught,
    true,
    'COMPILER-CAL-001: assertNoClosures must reject leaked functions'
  );
  markReached('calibration');
});

if (selectedCase && matchedCases === 0) {
  console.error(`[compiler-invariants] FAIL unknown --case=${selectedCase}`);
  process.exit(1);
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      `[compiler-invariants] FAIL ${failure.id}: ${failure.detail}`
    );
  }
  process.exit(1);
}

if (!selectedCase) {
  for (const label of [
    'json-default-array-order-cache',
    'explicit-schema-closed-local-writes-cache',
    'warm-custom-validator-parity',
    'structural-strip-no-closures-no-stale-flag',
    'validated-by-schema-isolation-and-reconfigure',
    'contract-canonical-roundtrip-and-diff',
    'delta-completeness',
    'calibration',
  ]) {
    assert.ok(
      reached.has(label),
      `[compiler-invariants] witness not reached: ${label}`
    );
  }
}

console.log(
  `[compiler-invariants] PASS (${reached.size} boundary witnesses, mode=${isLight ? 'light' : 'full'}, seed=${seed})`
);
