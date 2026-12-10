import type {
  EditorSchemaOverrideInput,
  EditorSchemaUnknownPolicy,
  SchemaContent,
  SchemaContentPrefixSlot,
  SchemaProperty,
  SchemaPropertyDefinition,
} from '../../facade';

export type EditorSchemaIdentity = Readonly<{
  id: string;
  version: number;
}>;

type EditorSchemaLineage =
  | EditorSchemaIdentity
  | Readonly<{
      id?: never;
      version?: never;
    }>;

/** Application-owned schema policy and optional persisted lineage. */
export type EditorApplicationSchema = Readonly<{
  overrides?: readonly EditorSchemaOverrideInput[];
  properties?: Readonly<
    Record<string, SchemaProperty | SchemaPropertyDefinition>
  >;
  /**
   * Primary-root grammar with a positive integer minimum. Omit it for Plate's
   * standard paragraph root. Descriptor sources must match the installed
   * plugin family; the first source in `schema.content.elements` is default.
   */
  root?: SchemaContent &
    (
      | Readonly<{ min: number }>
      | Readonly<{ prefix: readonly SchemaContentPrefixSlot[] }>
    );
  /**
   * Unknown element/property/record policy. Named schemas (`id` + `version`)
   * default to `'preserve'` (closed local writes, opaque remote preservation);
   * unnamed derived schemas default to `'reject'`.
   */
  unknown?: EditorSchemaUnknownPolicy;
}> &
  EditorSchemaLineage;

/**
 * Extract schema lineage only when the application declares it.
 *
 * @internal
 */
export const getEditorSchemaIdentity = (
  schema: EditorApplicationSchema | undefined
): EditorSchemaIdentity | undefined => {
  if (schema?.id === undefined) {
    if (schema?.version !== undefined) {
      throw new TypeError(
        'Editor schema lineage requires both id and version.'
      );
    }

    return undefined;
  }
  if (
    typeof schema.id !== 'string' ||
    schema.id.length === 0 ||
    typeof schema.version !== 'number'
  ) {
    throw new TypeError('Editor schema lineage requires both id and version.');
  }

  return Object.freeze({ id: schema.id, version: schema.version });
};
