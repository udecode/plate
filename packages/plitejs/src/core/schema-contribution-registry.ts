import type {
  EditorSchemaDeclaration,
  EditorSchemaDelta,
} from '../interfaces/schema';
import { freezeMap } from './freeze-collections';
import {
  areEditorSchemaIdentitiesEqual,
  compileEditorSchemaContributions,
  type CompiledEditorSchema,
  createCompiledEditorSchemaDelta,
  type EditorSchemaContributionRecord,
  getEditorSchemaDeclarationKey,
  isDeeplyFrozenDeclaration,
  rebindCompiledEditorSchemaRuntimeValidations,
  stripCompiledEditorSchemaRuntimeValidations,
  type StructuralCompiledEditorSchema,
} from './schema-compiler';

export type EditorSchemaContributionRegistration =
  EditorSchemaContributionRecord;

export type EditorSchemaContributionRegistry = {
  compiled: CompiledEditorSchema;
  declarationKey: string | null;
  delta: EditorSchemaDelta | null;
  records: Map<string, EditorSchemaContributionRegistration>;
};

const COMPILED_SCHEMA_CACHE_LIMIT = 64;
const COMPILED_SCHEMA_CACHE = new Map<string, StructuralCompiledEditorSchema>();

const getCachedSchema = (key: string) => {
  const compiled = COMPILED_SCHEMA_CACHE.get(key);

  if (compiled) {
    COMPILED_SCHEMA_CACHE.delete(key);
    COMPILED_SCHEMA_CACHE.set(key, compiled);
  }

  return compiled ?? null;
};

const cacheSchema = (key: string, compiled: CompiledEditorSchema) => {
  COMPILED_SCHEMA_CACHE.delete(key);
  COMPILED_SCHEMA_CACHE.set(
    key,
    stripCompiledEditorSchemaRuntimeValidations(compiled)
  );

  while (COMPILED_SCHEMA_CACHE.size > COMPILED_SCHEMA_CACHE_LIMIT) {
    const oldest = COMPILED_SCHEMA_CACHE.keys().next().value;

    if (oldest === undefined) break;
    COMPILED_SCHEMA_CACHE.delete(oldest);
  }
};

const EMPTY_SCHEMA_DECLARATION_KEY = getEditorSchemaDeclarationKey([]);
let emptyBaseSchema: CompiledEditorSchema | null = null;

const getDerivedBaseSchema = (revision: number) => {
  if (revision === 0 && emptyBaseSchema) {
    return emptyBaseSchema;
  }

  const cached = getCachedSchema(EMPTY_SCHEMA_DECLARATION_KEY);
  const compiled = cached
    ? rebindCompiledEditorSchemaRuntimeValidations(cached, [], revision)
    : compileEditorSchemaContributions([], { revision });

  if (!cached) cacheSchema(EMPTY_SCHEMA_DECLARATION_KEY, compiled);
  if (revision === 0) emptyBaseSchema = compiled;

  return compiled;
};

const IMMUTABLE_REGISTRY_MESSAGE =
  'Published schema contribution registries are immutable.';

export const createSchemaContributionRegistry = (
  revision = 0
): EditorSchemaContributionRegistry => ({
  compiled: getDerivedBaseSchema(revision),
  declarationKey: EMPTY_SCHEMA_DECLARATION_KEY,
  delta: null,
  records: new Map(),
});

export const finalizeSchemaContributionRegistry = (
  registry: EditorSchemaContributionRegistry
): EditorSchemaContributionRegistry =>
  Object.freeze({
    compiled: registry.compiled,
    declarationKey: registry.declarationKey,
    delta: registry.delta,
    records: freezeMap(registry.records, IMMUTABLE_REGISTRY_MESSAGE) as Map<
      string,
      EditorSchemaContributionRegistration
    >,
  });

export const registerSchemaContribution = (
  registry: EditorSchemaContributionRegistry,
  pluginName: string,
  contribution: EditorSchemaDeclaration
) => {
  if (registry.records.has(pluginName)) {
    throw new Error(
      `Editor plugin "${pluginName}" cannot register schema twice.`
    );
  }

  const registration = Object.freeze({
    contribution,
    pluginName,
  });

  registry.records.set(pluginName, registration);

  return () => {
    if (registry.records.get(pluginName) === registration) {
      registry.records.delete(pluginName);
    }
  };
};

type DeclarationKeyTrieNode = {
  byNames?: Map<string, string>;
  children: WeakMap<object, DeclarationKeyTrieNode>;
};

const DECLARATION_KEY_TRIE_ROOT: DeclarationKeyTrieNode = {
  children: new WeakMap(),
};

const getCachedDeclarationKey = (
  recordList: readonly EditorSchemaContributionRegistration[]
): string => {
  if (recordList.length === 0) return EMPTY_SCHEMA_DECLARATION_KEY;
  let node = DECLARATION_KEY_TRIE_ROOT;
  let namesKey = '';

  for (let i = 0; i < recordList.length; i += 1) {
    const { contribution, pluginName } = recordList[i];

    if (
      !contribution ||
      typeof contribution !== 'object' ||
      !isDeeplyFrozenDeclaration(contribution)
    ) {
      return getEditorSchemaDeclarationKey(recordList);
    }
    let next = node.children.get(contribution);

    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(contribution, next);
    }
    node = next;
    namesKey += i === 0 ? pluginName : `\u0000${pluginName}`;
  }

  let key = node.byNames?.get(namesKey);

  if (key === undefined) {
    key = getEditorSchemaDeclarationKey(recordList);
    let { byNames } = node;

    if (!byNames) {
      byNames = new Map();
      node.byNames = byNames;
    }

    if (byNames.size < 16) byNames.set(namesKey, key);
  }

  return key;
};

const NULL_PREVIOUS_SCHEMA_KEY = Object.freeze({});
const SCHEMA_DELTA_CACHE = new WeakMap<
  object,
  WeakMap<object, ReturnType<typeof createCompiledEditorSchemaDelta>>
>();

const getOrCreateCachedSchemaDelta = (
  previousKey: object,
  nextStructuralKey: object,
  previousCompiled: CompiledEditorSchema | null,
  compiled: CompiledEditorSchema
) => {
  let inner = SCHEMA_DELTA_CACHE.get(previousKey);

  if (!inner) {
    inner = new WeakMap();
    SCHEMA_DELTA_CACHE.set(previousKey, inner);
  }
  let delta = inner.get(nextStructuralKey);

  if (!delta) {
    delta = createCompiledEditorSchemaDelta(previousCompiled, compiled);
    inner.set(nextStructuralKey, delta);
  }

  return delta;
};

export const mergeSchemaContributionRegistries = (
  configured: EditorSchemaContributionRegistry,
  base: EditorSchemaContributionRegistry,
  revision: number,
  previous: EditorSchemaContributionRegistry | null = null,
  options: Readonly<{ incrementRevisionOnSchemaChange?: boolean }> = {}
): EditorSchemaContributionRegistry => {
  const records = new Map<string, EditorSchemaContributionRegistration>();

  for (const registration of [
    ...configured.records.values(),
    ...base.records.values(),
  ]) {
    const known = records.get(registration.pluginName);

    if (known) {
      throw new Error(
        `Configured schema contribution from "${registration.pluginName}" conflicts with a built-in contribution.`
      );
    }
    records.set(registration.pluginName, registration);
  }

  const recordList = [...records.values()];
  const declarationKey = getCachedDeclarationKey(recordList);
  const fromPrevious = previous?.declarationKey === declarationKey;
  const cachedStructural = fromPrevious
    ? null
    : getCachedSchema(declarationKey);
  const reusable = fromPrevious ? previous.compiled : cachedStructural;
  const elementIdMint = previous?.compiled.elementIdMint;
  const compiledBase = reusable
    ? rebindCompiledEditorSchemaRuntimeValidations(
        reusable,
        recordList,
        revision,
        elementIdMint
      )
    : compileEditorSchemaContributions(recordList, {
        elementIdMint,
        revision,
      });
  const prev = previous?.compiled ?? null;
  const declarativeSchemaChanged =
    options.incrementRevisionOnSchemaChange === true &&
    !fromPrevious &&
    (!prev ||
      prev.identityMeta.kind !== compiledBase.identityMeta.kind ||
      (prev.identityMeta.kind === 'named' &&
        compiledBase.identityMeta.kind === 'named' &&
        (prev.identityMeta.id !== compiledBase.identityMeta.id ||
          prev.identityMeta.version !== compiledBase.identityMeta.version)) ||
      prev.vocabulary.elementTypes.length !==
        compiledBase.vocabulary.elementTypes.length ||
      prev.vocabulary.propertyIds.length !==
        compiledBase.vocabulary.propertyIds.length ||
      !areEditorSchemaIdentitiesEqual(
        prev.getIdentity(),
        compiledBase.getIdentity()
      ));
  const compiled = declarativeSchemaChanged
    ? Object.freeze({
        ...compiledBase,
        revision: revision + 1,
      })
    : compiledBase;

  if (!cachedStructural) {
    cacheSchema(declarationKey, compiled);
  }
  const previousDeltaKey = previous
    ? (getCachedSchema(previous.declarationKey ?? '') ?? previous.compiled)
    : NULL_PREVIOUS_SCHEMA_KEY;
  const delta = cachedStructural
    ? getOrCreateCachedSchemaDelta(
        previousDeltaKey,
        cachedStructural,
        previous?.compiled ?? null,
        compiled
      )
    : createCompiledEditorSchemaDelta(previous?.compiled ?? null, compiled);

  return finalizeSchemaContributionRegistry({
    compiled,
    declarationKey,
    delta,
    records,
  });
};
