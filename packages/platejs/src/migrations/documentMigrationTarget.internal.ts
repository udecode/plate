import type {
  CompiledMigrationSchema,
  CompiledModelBinding,
} from './migration-schema.internal';

const migrationBindings = new WeakMap<
  object,
  ReadonlyMap<string, CompiledModelBinding>
>();
const migrationSchemas = new WeakMap<object, CompiledMigrationSchema>();

export const registerMigrationBindings = (
  target: object,
  modelBindings: readonly CompiledModelBinding[],
  schema: CompiledMigrationSchema
): void => {
  const bindings = new Map<string, CompiledModelBinding>();

  for (const binding of modelBindings) {
    if (binding.family) bindings.set(binding.family, binding);
  }
  migrationBindings.set(target, bindings);
  migrationSchemas.set(target, schema);
};

export const getMigrationSchema = (
  target: object
): CompiledMigrationSchema | undefined => migrationSchemas.get(target);

export const isDeclaredMigrationTextProperty = (
  target: object,
  key: string
): boolean => {
  const schema = migrationSchemas.get(target);

  if (!schema) {
    throw new Error(
      'A document migration requires the migration target from defineDocumentMigrations.'
    );
  }

  const { exact, prefixes } = schema.textPropertyLookup;

  return (
    exact.has(key) || prefixes.some(({ prefix }) => key.startsWith(prefix))
  );
};

export const getMigrationBinding = (
  target: object,
  family: string
): CompiledModelBinding | undefined => {
  const bindings = migrationBindings.get(target);

  if (!bindings) {
    throw new Error(
      'A document migration requires the migration target from defineDocumentMigrations.'
    );
  }

  return bindings.get(family);
};
