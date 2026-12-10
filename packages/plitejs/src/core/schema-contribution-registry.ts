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

type SchemaTupleEntry = {
  compiled?: StructuralCompiledEditorSchema;
  declarationKey?: string;
};

type DeclarationKeyTrieNode = {
  byNames?: Map<string, SchemaTupleEntry>;
  children: WeakMap<object, DeclarationKeyTrieNode>;
};

const DECLARATION_KEY_TRIE_ROOT: DeclarationKeyTrieNode = {
  children: new WeakMap(),
};

const lookupFrozenSchemaTupleEntry = (
  recordList: readonly EditorSchemaContributionRegistration[]
): SchemaTupleEntry | null => {
  if (recordList.length === 0) return null;
  let node = DECLARATION_KEY_TRIE_ROOT;
  let namesKey = '';

  for (let i = 0; i < recordList.length; i += 1) {
    const { contribution, pluginName } = recordList[i];

    if (
      !contribution ||
      typeof contribution !== 'object' ||
      !isDeeplyFrozenDeclaration(contribution)
    ) {
      return null;
    }
    let next = node.children.get(contribution);

    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(contribution, next);
    }
    node = next;
    namesKey += i === 0 ? pluginName : `\u0000${pluginName}`;
  }

  let { byNames } = node;

  if (!byNames) {
    byNames = new Map();
    node.byNames = byNames;
  }

  let entry = byNames.get(namesKey);

  if (!entry) {
    if (byNames.size >= 16) return null;
    entry = {};
    byNames.set(namesKey, entry);
  }

  return entry;
};

const resolveSchemaDeclarationKey = (
  recordList: readonly EditorSchemaContributionRegistration[],
  tupleEntry: SchemaTupleEntry | null
): string => {
  if (recordList.length === 0) return EMPTY_SCHEMA_DECLARATION_KEY;
  if (tupleEntry?.declarationKey !== undefined) {
    return tupleEntry.declarationKey;
  }

  const key = getEditorSchemaDeclarationKey(recordList);

  if (tupleEntry) {
    tupleEntry.declarationKey = key;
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

  for (const registration of configured.records.values()) {
    records.set(registration.pluginName, registration);
  }
  for (const registration of base.records.values()) {
    if (records.has(registration.pluginName)) {
      throw new Error(
        `Configured schema contribution from "${registration.pluginName}" conflicts with a built-in contribution.`
      );
    }
    records.set(registration.pluginName, registration);
  }

  const recordList = [...records.values()];
  const isInitialFromEmpty = !previous || previous.records.size === 0;
  const tupleEntry = lookupFrozenSchemaTupleEntry(recordList);

  let declarationKey: string | null = null;
  let fromPrevious = false;
  let cachedStructural: StructuralCompiledEditorSchema | null = null;

  if (recordList.length === 0) {
    declarationKey = EMPTY_SCHEMA_DECLARATION_KEY;
    fromPrevious = previous?.records.size === 0;
    if (!fromPrevious) {
      cachedStructural = getCachedSchema(EMPTY_SCHEMA_DECLARATION_KEY);
    }
  } else if (isInitialFromEmpty && tupleEntry) {
    cachedStructural = tupleEntry.compiled ?? null;
  } else {
    declarationKey = resolveSchemaDeclarationKey(recordList, tupleEntry);
    const previousKey =
      previous === null
        ? null
        : (previous.declarationKey ??
          resolveSchemaDeclarationKey(
            [...previous.records.values()],
            lookupFrozenSchemaTupleEntry([...previous.records.values()])
          ));

    fromPrevious = previousKey === declarationKey;
    if (!fromPrevious) {
      cachedStructural =
        tupleEntry?.compiled ?? getCachedSchema(declarationKey);
    }
  }

  const reusable =
    fromPrevious && previous ? previous.compiled : cachedStructural;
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

  let structuralKey = cachedStructural;

  if (!structuralKey) {
    const stripped = stripCompiledEditorSchemaRuntimeValidations(compiled);

    if (tupleEntry) {
      tupleEntry.compiled = stripped;
    }
    if (declarationKey !== null) {
      COMPILED_SCHEMA_CACHE.delete(declarationKey);
      COMPILED_SCHEMA_CACHE.set(declarationKey, stripped);
      while (COMPILED_SCHEMA_CACHE.size > COMPILED_SCHEMA_CACHE_LIMIT) {
        const oldest = COMPILED_SCHEMA_CACHE.keys().next().value;

        if (oldest === undefined) break;
        COMPILED_SCHEMA_CACHE.delete(oldest);
      }
    }
    structuralKey = stripped;
  }

  const previousDeltaKey = !previous
    ? NULL_PREVIOUS_SCHEMA_KEY
    : previous.records.size === 0
      ? (getCachedSchema(EMPTY_SCHEMA_DECLARATION_KEY) ?? previous.compiled)
      : previous.declarationKey !== null
        ? (getCachedSchema(previous.declarationKey) ?? previous.compiled)
        : (lookupFrozenSchemaTupleEntry([...previous.records.values()])
            ?.compiled ?? previous.compiled);
  const delta = structuralKey
    ? getOrCreateCachedSchemaDelta(
        previousDeltaKey,
        structuralKey,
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
