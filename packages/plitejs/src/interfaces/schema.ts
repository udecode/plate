import type {
  EditorSchemaSourceProvider,
  EditorSchemaPluginProvider,
  SchemaValueBrand,
} from '../core/schema-source.internal';
import type { SensitivityLabel } from '../core/sensitivity';
import type { Element } from './element';
import type { EditorJsonValue } from './json';
import type { Text } from './text';

/** Stable semantic actions performed by coercive schema fitting. */
export type EditorSchemaRepairCode =
  | 'canonicalize-set-property'
  | 'create-root'
  | 'default-property'
  | 'drop-unplaceable-text'
  | 'flatten-block-content'
  | 'generate-property'
  | 'insert-empty-text'
  | 'insert-inline-spacer'
  | 'insert-required-content'
  | 'merge-text'
  | 'omit-empty-text-property'
  | 'remove-empty-text'
  | 'remove-noncanonical-child'
  | 'replace-element-shell'
  | 'resolve-exclusive-property'
  | 'wrap-content';

export type PropertyValueKind =
  | 'boolean'
  | 'counter'
  | 'enum'
  | 'json'
  | 'number'
  | 'set'
  | 'string';

export type PropertyValidation<TValue> =
  | Readonly<{
      validate?: never;
      validationVersion?: never;
    }>
  | Readonly<{
      /** Narrow an untrusted JSON value to the declared property type. */
      validate: (value: unknown) => value is TValue;
      /** Bump whenever validation behavior changes. */
      validationVersion: number;
    }>;

type PropertyValueBaseOptions<TValue> = Readonly<{
  default?: TValue;
  /** Materialize a missing value during local construction. */
  generate?: () => TValue;
  omitDefault?: boolean;
  /** Reject canonical values that omit this property when no default exists. */
  required?: boolean;
}>;

export type PropertyValueOptions<TValue> = PropertyValueBaseOptions<TValue> &
  PropertyValidation<TValue>;

/** One immutable JSON value law shared by text and element properties. */
export interface PropertyValueDescriptor<
  TValue = unknown,
  TKind extends PropertyValueKind = PropertyValueKind,
  TOptions extends PropertyValueOptions<TValue> | undefined =
    | PropertyValueOptions<TValue>
    | undefined,
> {
  /** Type-only carrier for exact property-option inference. */
  readonly '~schema.options'?: TOptions;
  /** Type-only carrier for exact property-value inference. */
  readonly '~schema.value'?: TValue;
  readonly default?: TValue;
  readonly generate?: () => TValue;
  readonly kind: TKind;
  readonly omitDefault: [PropertyValueOptions<TValue> | undefined] extends [
    TOptions,
  ]
    ? boolean
    : TOptions extends { omitDefault: true }
      ? true
      : false;
  readonly required: [PropertyValueOptions<TValue> | undefined] extends [
    TOptions,
  ]
    ? boolean
    : TOptions extends { required: true }
      ? true
      : false;
  /** Runtime validator; excluded from structural schema identity. */
  readonly validate?: (value: unknown) => value is TValue;
  /** Structural identity for `validate`; required whenever it is present. */
  readonly validationVersion?: number;
}

export interface PropertyBooleanDescriptor<
  TOptions extends PropertyValueOptions<boolean> | undefined = undefined,
> extends PropertyValueDescriptor<boolean, 'boolean', TOptions> {}
/** Safe-integer counter property descriptor for record-set fields with PN-Counter merge semantics. */
export interface PropertyCounterDescriptor<
  TOptions extends PropertyValueOptions<number> | undefined = undefined,
> extends PropertyValueDescriptor<number, 'counter', TOptions> {}
export interface PropertyEnumDescriptor<
  TValues extends readonly string[] = readonly string[],
  TOptions extends PropertyValueOptions<TValues[number]> | undefined =
    undefined,
> extends PropertyValueDescriptor<TValues[number], 'enum', TOptions> {
  readonly values: TValues;
}
export interface PropertyJsonDescriptor<
  TValue = EditorJsonValue,
  TOptions extends PropertyValueOptions<TValue> | undefined = undefined,
> extends PropertyValueDescriptor<TValue, 'json', TOptions> {}
export interface PropertyNumberDescriptor<
  TOptions extends PropertyValueOptions<number> | undefined = undefined,
> extends PropertyValueDescriptor<number, 'number', TOptions> {}
export interface PropertyStringDescriptor<
  TOptions extends PropertyValueOptions<string> | undefined = undefined,
> extends PropertyValueDescriptor<string, 'string', TOptions> {}

export interface PropertySetDescriptor<
  TItemDescriptor extends PropertyValueDescriptor = PropertyValueDescriptor,
  TOptions extends
    | PropertySetOptions<PropertyValueOf<TItemDescriptor>>
    | undefined = undefined,
> extends PropertyValueDescriptor<
  ReadonlyArray<PropertyValueOf<TItemDescriptor>>,
  'set',
  TOptions
> {
  readonly item: TItemDescriptor;
}

export type PropertyValueOf<TDescriptor> =
  TDescriptor extends Readonly<{
    '~schema.value'?: infer TValue;
  }>
    ? TValue
    : never;

export type PropertyOptionsOf<TDescriptor> =
  TDescriptor extends Readonly<{
    '~schema.options'?: infer TOptions;
  }>
    ? TOptions
    : never;

export type PropertySetOptions<TItem> = PropertyValueOptions<readonly TItem[]>;

export type PropertyJsonOptions<TValue = EditorJsonValue> =
  PropertyValueOptions<TValue>;

export type SchemaKeyPrefix<TPrefix extends string = string> = Readonly<{
  kind: 'prefix';
  prefix: TPrefix;
}>;

/** Exact keys are strings; namespaces use `schema.key.prefix(...)`. */
export type SchemaPropertyKey = SchemaKeyPrefix | string;

export type SchemaTypesTarget<
  TTypes extends readonly string[] = readonly string[],
> = Readonly<{
  kind: 'types';
  types: TTypes;
}>;

/** Element-type-only target used by structural schema contributions. */
export type SchemaElementTarget =
  | Readonly<{
      kind: 'and';
      targets: readonly SchemaElementTarget[];
    }>
  | Readonly<{ group: string; kind: 'group' }>
  | Readonly<{ kind: 'not'; target: SchemaElementTarget }>
  | Readonly<{ kind: 'or'; targets: readonly SchemaElementTarget[] }>
  | Readonly<{ kind: 'type'; type: string }>
  | SchemaTypesTarget;

export type SchemaTarget =
  | Readonly<{ kind: 'and'; targets: readonly SchemaTarget[] }>
  | Readonly<{ group: string; kind: 'group' }>
  | Readonly<{ kind: 'not'; target: SchemaTarget }>
  | Readonly<{ kind: 'or'; targets: readonly SchemaTarget[] }>
  | Readonly<{ kind: 'parent'; target: SchemaTarget }>
  | Readonly<{ kind: 'root'; root: string | null }>
  | Readonly<{ kind: 'type'; type: string }>
  | SchemaTypesTarget;

export type SchemaPropertySplitPolicy = 'drop' | 'preserve';
export type SchemaPropertyCopyPolicy = 'drop' | 'preserve';
export type SchemaPropertyTypeChangePolicy = 'drop' | 'preserve-if-allowed';
/**
 * Peritext boundary expansion policy for a text property at mark edges.
 */
export type SchemaPropertyExpandPolicy = 'after' | 'before' | 'both' | 'none';
/**
 * Whether where content lands decides an element property. `rebase`: a text
 * move may change it, such as a depth. `adopt`: a text move may change it,
 * and a block copy or move may take it from where it lands, such as a list.
 */
export type SchemaPropertyLandingPolicy = 'adopt' | 'preserve' | 'rebase';
export type SchemaPropertyRole = 'content' | 'metadata';

export type SchemaPropertyExclusiveGroup<TId extends string = string> =
  Readonly<{
    id: TId;
    kind: 'exclusive';
  }>;

export type SchemaTextPropertyOptions = Readonly<{
  copy?: SchemaPropertyCopyPolicy;
  exclusive?: readonly SchemaPropertyExclusiveGroup[];
  /**
   * Peritext boundary expansion policy for inserts at this mark's edges.
   * Defaults to `'after'` when `inclusive !== false` and `'none'` when `inclusive === false`.
   */
  expand?: SchemaPropertyExpandPolicy;
  inclusive?: boolean;
  role?: SchemaPropertyRole;
  split?: SchemaPropertySplitPolicy;
  target?: SchemaTarget;
  typeChange?: SchemaPropertyTypeChangePolicy;
  /** Only an element property can be unique. */
  unique?: never;
}>;

/**
 * How an element property names elements by the values of a unique element
 * property. The property must have an exact key, target element types alone,
 * have no default value and not be unique itself, and `key` must be the key
 * of a unique string element property. No content slot or content default
 * may fix either property. The compiler refuses any other declaration.
 */
export type SchemaPropertyReferences<TValue> = Readonly<{
  /** The unique element property whose values this property names. */
  key: string;
  /**
   * The value with each name it holds replaced by `renamed(name)` where that
   * is defined, and must change nothing else. Runs on each valid reference
   * in a copy before a paste, duplicate or table fill places it, and again
   * on each reference the copy wrote when one of its targets was dropped.
   * `renamed` returns the value that replaces a holder's name in the same
   * copy, and `undefined` for any other name.
   */
  map: (value: TValue, renamed: (name: string) => string | undefined) => TValue;
}>;

export type SchemaElementPropertyOptions<TValue = unknown> = Readonly<{
  copy?: SchemaPropertyCopyPolicy;
  /** Defaults to `preserve`. */
  landing?: SchemaPropertyLandingPolicy;
  references?: SchemaPropertyReferences<TValue>;
  role?: SchemaPropertyRole;
  /** Defaults to `drop` for a generated value, and `preserve` otherwise. */
  split?: SchemaPropertySplitPolicy;
  target: SchemaTarget;
  typeChange?: SchemaPropertyTypeChangePolicy;
  /**
   * No two elements store one value of this property. A commit or a load that
   * stores a value another element holds gives one of them a fresh value from
   * the generator, so a write that stores a held value lands with a new one:
   * read the value back from the landed node. A peer's concurrent repair can
   * change it again. Requires a generator that never repeats a value, an
   * exact key, a value other than a set, the `metadata` role, a target that
   * holds wherever its types stand, `landing: 'preserve'` and
   * `typeChange: 'preserve-if-allowed'`. Where the target holds on a type that
   * is not a void, it holds on every type that can take that type's place, so
   * a retype keeps the value. A void may hold it alone: a retype between a
   * type that holds it and one that does not replaces the element. Editing
   * drops the value and undo brings it back; Suggesting records a deletion and
   * an insertion, so a rejection keeps the element and its value. Where the
   * two cannot stand side by side, such as in a slot at its maximum or under
   * one exclusive content root, Suggesting refuses the retype and changes
   * nothing. A format tag that a writer without this rule saved for such a
   * retype holds no value, so rejecting a tag that dropped the value returns
   * `invalid`. Only a holder of a declared type keeps its value this way; an
   * undeclared type that `unknown: 'preserve'` keeps does not. Sets `split` to
   * `drop`. A copy drops the value unless a `references` names this key. Then
   * a copied slice carries it, and a paste, duplicate or table fill gives each
   * holder it copies a fresh value before it places the copy. `tx.schema.copy`
   * still drops it. A move, an undo, a load and an import keep their values.
   * Copies, undo and peers keep values apart only while the generator gives
   * values that no writer has stored and no reference names, such as random
   * ids. The key takes no other element declaration, since every holder's
   * fresh value comes from this one's generator.
   * Suggesting writes the value in place, with no suggestion, except that a
   * suggested split that drops the value parks it in the split's history,
   * where no element holds it until someone decides.
   */
  unique?: true;
}>;

export type SchemaTextProperty<
  TKey extends SchemaPropertyKey = SchemaPropertyKey,
  TDescriptor extends PropertyValueDescriptor = PropertyValueDescriptor,
  TTarget extends SchemaTarget | undefined = SchemaTarget | undefined,
> = Readonly<{
  copy: SchemaPropertyCopyPolicy;
  exclusive?: readonly SchemaPropertyExclusiveGroup[];
  expand?: SchemaPropertyExpandPolicy;
  inclusive: boolean;
  key: TKey;
  placement: 'text';
  role: SchemaPropertyRole;
  split: SchemaPropertySplitPolicy;
  target?: TTarget;
  typeChange: SchemaPropertyTypeChangePolicy;
  value: TDescriptor;
}>;

type AnySchemaPropertyReferences = Readonly<{
  key: string;
  map: (value: never, renamed: (name: string) => string | undefined) => unknown;
}>;

type SchemaPropertyReferencesOf<TDescriptor extends PropertyValueDescriptor> =
  PropertyValueDescriptor extends TDescriptor
    ? AnySchemaPropertyReferences
    : SchemaPropertyReferences<PropertyValueOf<TDescriptor>>;

// `TReferences` is its own parameter, not derived from `TDescriptor` in the
// body: TypeScript 5 relates two instantiations by each parameter's measured
// variance, and a `map` over the value would make `TDescriptor` invariant, so
// a property with a specific descriptor would stop widening to the general one.
export type SchemaElementProperty<
  TKey extends SchemaPropertyKey = SchemaPropertyKey,
  TDescriptor extends PropertyValueDescriptor = PropertyValueDescriptor,
  TTarget extends SchemaTarget = SchemaTarget,
  TReferences extends SchemaPropertyReferencesOf<TDescriptor> =
    SchemaPropertyReferencesOf<TDescriptor>,
> = Readonly<{
  copy: SchemaPropertyCopyPolicy;
  key: TKey;
  landing: SchemaPropertyLandingPolicy;
  placement: 'element';
  references?: TReferences;
  role: SchemaPropertyRole;
  split: SchemaPropertySplitPolicy;
  target: TTarget;
  typeChange: SchemaPropertyTypeChangePolicy;
  unique?: true;
  value: TDescriptor;
}>;

export type SchemaProperty = SchemaElementProperty | SchemaTextProperty;

/** Element-property law before a keyed owner assigns persisted identity. */
export type SchemaElementPropertyDefinition<
  TDescriptor extends PropertyValueDescriptor = PropertyValueDescriptor,
  TTarget extends SchemaTarget = SchemaTarget,
  TReferences extends SchemaPropertyReferencesOf<TDescriptor> =
    SchemaPropertyReferencesOf<TDescriptor>,
> = Omit<
  SchemaElementProperty<SchemaPropertyKey, TDescriptor, TTarget, TReferences>,
  'key'
>;

/** Text-property law before a keyed owner assigns persisted identity. */
export type SchemaTextPropertyDefinition<
  TDescriptor extends PropertyValueDescriptor = PropertyValueDescriptor,
  TTarget extends SchemaTarget | undefined = SchemaTarget | undefined,
> = Omit<SchemaTextProperty<SchemaPropertyKey, TDescriptor, TTarget>, 'key'>;

/** Property law accepted by keyed schema-owner maps. */
export type SchemaPropertyDefinition =
  | SchemaElementPropertyDefinition
  | SchemaTextPropertyDefinition;

/** Content rule matching any declared element in a named group, optionally admitting unknown elements under preserve policies. */
export type SchemaContentGroupRule = Readonly<{
  group: string;
  kind: 'group';
  /** When true under preserve modes, admits unknown elements matching this parent's placement. */
  open?: true;
}>;

export type SchemaContentRule =
  | Readonly<{ kind: 'all'; rules: readonly SchemaContentRule[] }>
  | Readonly<{ kind: 'any'; rules: readonly SchemaContentRule[] }>
  | SchemaContentGroupRule
  | Readonly<{ kind: 'not'; rule: SchemaContentRule }>
  | Readonly<{ kind: 'open-blocks' }>
  | Readonly<{ kind: 'text' }>
  | Readonly<{ kind: 'type'; type: string }>
  | Readonly<{ kind: 'types'; types: readonly string[] }>;

/**
 * The child content creates when it needs one: an empty text, or a `type`
 * element with optional `properties`, such as a heading's required `level`.
 */
export type SchemaContentDefault =
  | 'text'
  | Readonly<{
      properties?: Readonly<Record<string, EditorJsonValue>>;
      type: string;
    }>;

export type SchemaContentOptions = Readonly<{
  default?: SchemaContentDefault;
  max?: number;
  min?: number;
}>;

/**
 * Options for a block-only content rule. `default` names a block element,
 * never `'text'`.
 */
export type SchemaBlockContentOptions = Readonly<{
  default?: Exclude<SchemaContentDefault, 'text'>;
  max?: number;
  min?: number;
}>;

/** One required child at a fixed position before ordinary content. */
export type SchemaContentPrefixSlot = Readonly<{
  element: string | Readonly<{ source: string; type: string }>;
  properties?: Readonly<Record<string, EditorJsonValue>>;
}>;

type SchemaContentRuleWitness<TAllowed extends SchemaContentRule> = Readonly<{
  /**
   * Exact rule witness; absent from runtime values.
   *
   * @internal
   */
  '~schema.content.rule'?: TAllowed;
}>;

export type SchemaContent<
  TAllowed extends SchemaContentRule = SchemaContentRule,
  TOptions extends SchemaContentOptions | undefined = undefined,
> = Readonly<
  { allowed: TAllowed; prefix?: readonly SchemaContentPrefixSlot[] } & ([
    TOptions,
  ] extends [undefined]
    ? SchemaContentOptions
    : TOptions) &
    ([SchemaContentRule] extends [TAllowed]
      ? {}
      : SchemaContentRuleWitness<TAllowed>)
>;

export type SchemaContentInput = SchemaContent | SchemaContentRule;

/**
 * `exclusive` allows one owner, and a copy of that owner gets a new key.
 * `shared` lets several owners show the root, and a copy of an owner names the
 * same key. The copy aliases the root when the document holds it and creates it
 * under the key when it does not. A shared key must be unique across every
 * document a copy can reach.
 */
export type SchemaContentRootOwnership = 'exclusive' | 'shared';

/**
 * A content root whose top-level blocks are members of a set: a text selection
 * stays in one member, and range removal never crosses two. Members keep their
 * stored order.
 */
export type SchemaContentRootStructure = Readonly<{ kind: 'set' }>;

/** One element-owned named-root grammar and its ownership law. */
export type SchemaContentRoot<
  TContent extends SchemaContent = SchemaContent,
  TOwnership extends SchemaContentRootOwnership = SchemaContentRootOwnership,
> = Readonly<{
  content: TContent;
  ownership: TOwnership;
  /** Needs `ownership: 'exclusive'` and a void owner. */
  structure?: SchemaContentRootStructure;
}>;

/** A one-owner root may use its grammar directly; ownership defaults to exclusive. */
export type SchemaContentRootInput = SchemaContent | SchemaContentRoot;

/** Persistence and sync lifetime scope for a declared record set. */
export type SchemaRecordScope = 'document' | 'session';

/** Per-field access-control and wire-filtering metadata on a record set field. */
export type SchemaRecordFieldAcl = Readonly<{
  /**
   * Optional scope tags for host-enforced wire filtering (`SyncServer` `onAdmit`
   * and `projectRead`).
   */
  scopeTags?: readonly string[];
  /**
   * Optional static monotonic sensitivity floor (`#41`) enforced by sensitivity
   * lenses, `#20` workspace queries, `#34` interchange exports, and `#8` CloudSafe.
   */
  sensitivity?: SensitivityLabel;
  /**
   * Set to `false` inside a `suggestWritable: true` record set to forbid
   * `access: 'suggest'` peers from modifying or clearing this field.
   */
  suggestWritable?: boolean;
}>;

/** Field declaration on a typed record set: a property descriptor or `{ property, acl }`. */
export type SchemaRecordField<
  TDescriptor extends PropertyValueDescriptor = PropertyValueDescriptor,
> =
  | TDescriptor
  | Readonly<{
      acl?: SchemaRecordFieldAcl;
      property: TDescriptor;
    }>;

/** Extract the underlying `PropertyValueDescriptor` from a `SchemaRecordField`. */
export type RecordFieldDescriptorOf<TField> =
  TField extends Readonly<{
    property: infer TDescriptor extends PropertyValueDescriptor;
  }>
    ? TDescriptor
    : TField extends PropertyValueDescriptor
      ? TField
      : never;

type RecordFieldIsRequired<TField> =
  RecordFieldDescriptorOf<TField> extends Readonly<{ required: true }>
    ? true
    : false;

type RecordFieldHasDefaultOrGenerator<TField> =
  RecordFieldDescriptorOf<TField> extends Readonly<{ default: unknown }>
    ? true
    : RecordFieldDescriptorOf<TField> extends Readonly<{
          generate: () => unknown;
        }>
      ? true
      : false;

type RecordFieldIsSet<TField> =
  RecordFieldDescriptorOf<TField> extends Readonly<{ kind: 'set' }>
    ? true
    : false;

type RecordFieldIsCounter<TField> =
  RecordFieldDescriptorOf<TField> extends Readonly<{ kind: 'counter' }>
    ? true
    : false;

type BaseRecordPatchIncrementMapOf<
  TFields extends Readonly<Record<string, SchemaRecordField>>,
> = {
  [
    K in keyof TFields as RecordFieldIsCounter<TFields[K]> extends true
      ? K
      : never
  ]?: number;
};

type MixinCounterFieldsOf<TSpec extends SchemaRecordSet> =
  TSpec['mixins'] extends Readonly<
    Record<string, Readonly<Record<string, SchemaRecordField>>>
  >
    ? Partial<
        UnionToIntersection<
          {
            [TMixin in keyof TSpec['mixins']]: {
              [
                K in keyof TSpec['mixins'][TMixin] as RecordFieldIsCounter<
                  TSpec['mixins'][TMixin][K]
                > extends true
                  ? K
                  : never
              ]?: number;
            };
          }[keyof TSpec['mixins']]
        >
      >
    : unknown;

type UnknownPreservedCounterFieldsOf<TSpec extends SchemaRecordSet> =
  TSpec['unknownFields'] extends 'preserve'
    ? Readonly<Record<string, number | undefined>>
    : unknown;

type RecordFieldSetItemOf<TField> =
  RecordFieldDescriptorOf<TField> extends Readonly<{
    item: infer TItem extends PropertyValueDescriptor;
    kind: 'set';
  }>
    ? PropertyValueOf<TItem>
    : never;

type UnionToIntersection<T> = (
  T extends unknown ? (value: T) => void : never
) extends (value: infer TResult) => void
  ? TResult
  : never;

type HasMixinRecordFields<TSpec extends SchemaRecordSet> =
  TSpec['mixins'] extends Readonly<
    Record<string, Readonly<Record<string, SchemaRecordField>>>
  >
    ? true
    : false;

type MixinFieldsOf<TSpec extends SchemaRecordSet> =
  TSpec['mixins'] extends Readonly<
    Record<string, Readonly<Record<string, SchemaRecordField>>>
  >
    ? Partial<
        UnionToIntersection<
          {
            [TMixin in keyof TSpec['mixins']]: {
              [K in keyof TSpec['mixins'][TMixin]]?: PropertyValueOf<
                RecordFieldDescriptorOf<TSpec['mixins'][TMixin][K]>
              >;
            };
          }[keyof TSpec['mixins']]
        >
      >
    : unknown;

type MixinSetFieldsOf<TSpec extends SchemaRecordSet> =
  TSpec['mixins'] extends Readonly<
    Record<string, Readonly<Record<string, SchemaRecordField>>>
  >
    ? Partial<
        UnionToIntersection<
          {
            [TMixin in keyof TSpec['mixins']]: {
              [
                K in keyof TSpec['mixins'][TMixin] as RecordFieldIsSet<
                  TSpec['mixins'][TMixin][K]
                > extends true
                  ? K
                  : never
              ]?: ReadonlyArray<
                RecordFieldSetItemOf<TSpec['mixins'][TMixin][K]>
              >;
            };
          }[keyof TSpec['mixins']]
        >
      >
    : unknown;

type BaseRecordValueOf<
  TFields extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<
  {
    [
      K in keyof TFields as RecordFieldIsRequired<TFields[K]> extends true
        ? K
        : never
    ]: PropertyValueOf<RecordFieldDescriptorOf<TFields[K]>>;
  } & {
    [
      K in keyof TFields as RecordFieldIsRequired<TFields[K]> extends true
        ? never
        : K
    ]?: PropertyValueOf<RecordFieldDescriptorOf<TFields[K]>>;
  }
>;

type BaseRecordPutInputOf<
  TFields extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<
  {
    [
      K in keyof TFields as RecordFieldIsRequired<TFields[K]> extends true
        ? RecordFieldHasDefaultOrGenerator<TFields[K]> extends true
          ? never
          : K
        : never
    ]: PropertyValueOf<RecordFieldDescriptorOf<TFields[K]>>;
  } & {
    [
      K in keyof TFields as RecordFieldIsRequired<TFields[K]> extends true
        ? RecordFieldHasDefaultOrGenerator<TFields[K]> extends true
          ? K
          : never
        : K
    ]?: PropertyValueOf<RecordFieldDescriptorOf<TFields[K]>>;
  }
>;

type BaseRecordPatchSetOf<
  TFields extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<{
  [K in keyof TFields]?: PropertyValueOf<RecordFieldDescriptorOf<TFields[K]>>;
}>;

type BaseRecordPatchUnsetKeyOf<
  TFields extends Readonly<Record<string, SchemaRecordField>>,
> = Extract<
  {
    [K in keyof TFields]: RecordFieldIsRequired<TFields[K]> extends true
      ? never
      : K;
  }[keyof TFields],
  string
>;

type BaseRecordPatchSetFieldMapOf<
  TFields extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<{
  [
    K in keyof TFields as RecordFieldIsSet<TFields[K]> extends true ? K : never
  ]?: ReadonlyArray<RecordFieldSetItemOf<TFields[K]>>;
}>;

type UnknownPreservedFieldsOf<TSpec extends SchemaRecordSet> =
  TSpec['unknownFields'] extends 'preserve'
    ? Readonly<Record<string, EditorJsonValue | undefined>>
    : unknown;

/** Inferred readonly record value type for a `SchemaRecordSet` declaration. */
export type RecordValueOfSpec<TSpec extends SchemaRecordSet> =
  TSpec['fields'] extends Readonly<Record<string, SchemaRecordField>>
    ? Readonly<
        BaseRecordValueOf<TSpec['fields']> &
          MixinFieldsOf<TSpec> &
          UnknownPreservedFieldsOf<TSpec>
      >
    : HasMixinRecordFields<TSpec> extends true
      ? Readonly<MixinFieldsOf<TSpec> & UnknownPreservedFieldsOf<TSpec>>
      : Readonly<Record<string, EditorJsonValue>>;

/** Inferred `put` input type for a `SchemaRecordSet` declaration. */
export type RecordPutInputOfSpec<TSpec extends SchemaRecordSet> =
  TSpec['fields'] extends Readonly<Record<string, SchemaRecordField>>
    ? Readonly<
        BaseRecordPutInputOf<TSpec['fields']> &
          MixinFieldsOf<TSpec> &
          UnknownPreservedFieldsOf<TSpec>
      >
    : HasMixinRecordFields<TSpec> extends true
      ? Readonly<MixinFieldsOf<TSpec> & UnknownPreservedFieldsOf<TSpec>>
      : Readonly<Record<string, unknown>>;

type UnknownPreservedSetFieldsOf<TSpec extends SchemaRecordSet> =
  TSpec['unknownFields'] extends 'preserve'
    ? Readonly<Record<string, readonly EditorJsonValue[] | undefined>>
    : unknown;

/** Inferred `patch` delta type for a `SchemaRecordSet` declaration. */
export type RecordPatchDeltaOfSpec<TSpec extends SchemaRecordSet> =
  TSpec['fields'] extends Readonly<Record<string, SchemaRecordField>>
    ? Readonly<{
        add?: Readonly<
          BaseRecordPatchSetFieldMapOf<TSpec['fields']> &
            MixinSetFieldsOf<TSpec> &
            UnknownPreservedSetFieldsOf<TSpec>
        >;
        increment?: Readonly<
          BaseRecordPatchIncrementMapOf<TSpec['fields']> &
            MixinCounterFieldsOf<TSpec> &
            UnknownPreservedCounterFieldsOf<TSpec>
        >;
        remove?: Readonly<
          BaseRecordPatchSetFieldMapOf<TSpec['fields']> &
            MixinSetFieldsOf<TSpec> &
            UnknownPreservedSetFieldsOf<TSpec>
        >;
        set?: Readonly<
          BaseRecordPatchSetOf<TSpec['fields']> &
            MixinFieldsOf<TSpec> &
            UnknownPreservedFieldsOf<TSpec>
        >;
        unset?: ReadonlyArray<
          TSpec['unknownFields'] extends 'preserve'
            ? string
            :
                | BaseRecordPatchUnsetKeyOf<TSpec['fields']>
                | Extract<keyof MixinFieldsOf<TSpec>, string>
        >;
      }>
    : HasMixinRecordFields<TSpec> extends true
      ? Readonly<{
          add?: Readonly<
            MixinSetFieldsOf<TSpec> & UnknownPreservedSetFieldsOf<TSpec>
          >;
          increment?: Readonly<
            MixinCounterFieldsOf<TSpec> & UnknownPreservedCounterFieldsOf<TSpec>
          >;
          remove?: Readonly<
            MixinSetFieldsOf<TSpec> & UnknownPreservedSetFieldsOf<TSpec>
          >;
          set?: Readonly<
            MixinFieldsOf<TSpec> & UnknownPreservedFieldsOf<TSpec>
          >;
          unset?: ReadonlyArray<
            TSpec['unknownFields'] extends 'preserve'
              ? string
              : Extract<keyof MixinFieldsOf<TSpec>, string>
          >;
        }>
      : Readonly<{
          add?: Readonly<Record<string, readonly EditorJsonValue[]>>;
          increment?: Readonly<Record<string, number>>;
          remove?: Readonly<Record<string, readonly EditorJsonValue[]>>;
          set?: Readonly<Record<string, EditorJsonValue>>;
          unset?: readonly string[];
        }>;

/** Typed handle returned by `defineRecordSet` for inferred record reads, writes, and selectors. */
export interface RecordSetHandle<
  TName extends string = string,
  TSpec extends SchemaRecordSet = SchemaRecordSet,
> {
  readonly '~recordSet.handle': true;
  readonly name: TName;
  readonly spec: TSpec;
}

/** Referential action taken when a foreign-key target record is dropped locally. */
export type SchemaRecordForeignKeyOnDelete =
  | 'cascade'
  | 'restrict'
  | 'set-null';

/** Declarative foreign-key constraint on a record set field (`string` or `set<string>`). */
export type SchemaRecordForeignKey = Readonly<{
  field: string;
  name: string;
  onDelete?: SchemaRecordForeignKeyOnDelete;
  references: string | RecordSetHandle;
}>;

/** Declarative unique constraint over one or more fields within a record set. */
export type SchemaRecordUniqueConstraint = Readonly<{
  fields: readonly [string, ...string[]];
  name: string;
  nullsDistinct?: boolean;
}>;

/** Declarative row-level check invariant evaluated on records within a record set. */
export type SchemaRecordCheckConstraint<
  TRecord = Readonly<Record<string, unknown>>,
> = Readonly<{
  check(record: TRecord, id: string): boolean;
  fields?: readonly string[];
  message?: string;
  name: string;
}>;

/** Declarative relational constraints declared on a `SchemaRecordSet`. */
export type SchemaRecordConstraints<
  TRecord = Readonly<Record<string, unknown>>,
> = Readonly<{
  checks?: ReadonlyArray<SchemaRecordCheckConstraint<TRecord>>;
  foreignKeys?: readonly SchemaRecordForeignKey[];
  unique?: readonly SchemaRecordUniqueConstraint[];
}>;

/** One incoming foreign-key reference returned by `records.referencing()`. */
export type RecordReferenceMatch = Readonly<{
  constraint: string;
  field: string;
  onDelete: SchemaRecordForeignKeyOnDelete;
  sourceRecordId: string;
  sourceSet: string;
}>;

/** Optional filter narrowing incoming foreign-key lookups in `records.referencing()`. */
export type RecordReferenceFilter = Readonly<{
  constraint?: string;
  field?: string;
  sourceSet?: string | RecordSetHandle;
}>;

/** One deterministic relational constraint violation reported by `records.violations()` or `EditorRecordConstraintError`. */
export type RecordConstraintViolation =
  | Readonly<{
      constraint: string;
      field: string;
      kind: 'foreign-key';
      message: string;
      missingTargetId: string;
      recordId: string;
      recordSet: string;
      targetRecordSet: string;
    }>
  | Readonly<{
      constraint: string;
      fields: readonly string[];
      kind: 'unique';
      message: string;
      recordIds: readonly string[];
      recordSet: string;
      tupleKey: string;
    }>
  | Readonly<{
      constraint: string;
      fields?: readonly string[];
      kind: 'check';
      message: string;
      recordId: string;
      recordSet: string;
    }>;

/** Optional filter narrowing `records.violations()` queries. */
export type RecordConstraintViolationFilter = Readonly<{
  constraint?: string;
  kind?: RecordConstraintViolation['kind'];
  recordId?: string;
  recordSet?: string | RecordSetHandle;
}>;

/** One set of keyed records the document keeps beside its children. */
export type SchemaRecordSet = Readonly<{
  /**
   * Declarative relational constraints (`foreignKeys`, `unique`, `checks`).
   * Enforced on local authoring commits while preserving Strong Eventual
   * Consistency across remote merges, undo/redo, and branch replays.
   */
  constraints?: SchemaRecordConstraints;
  /**
   * Typed field schemas using `schema.property.*` descriptors (or `{ property, acl }`).
   * When declared, records validate on `put`, `patch`, document load, and sync admission.
   */
  fields?: Readonly<Record<string, SchemaRecordField>>;
  /**
   * `retain` leaves this set's writes out of undo and redo, so a record another
   * change still points at outlives the undo of the commit that wrote it.
   */
  history?: 'retain';
  /**
   * Composable mixin field schemas keyed by tag name. Active when a record's
   * `tagField` contains that tag; dormant mixin fields remain type-checked and
   * valid under concurrent edits while their `required` constraints apply only
   * when the tag is active.
   */
  mixins?: Readonly<
    Record<string, Readonly<Record<string, SchemaRecordField>>>
  >;
  /**
   * Enables field-granular mutation (`tx.records.patch`), overwrite `put`, and
   * per-field CRDT/OT merge via `patch_record`. Defaults to `false` (strict
   * append-only/immutable sets that throw `EditorRecordConflictError` on overwrite).
   */
  mutable?: boolean;
  /**
   * Records of `set` name this set's records by id. `names` gets a plain copy
   * of a record of `set` and returns the ids it names, or null when it cannot
   * read them; a throw counts as null. `keep` returns true for an id whose
   * record stays when no record names it. An editor created on a saved value
   * leaves out, unread, each record of this set that no record of `set` names
   * and `keep` does not accept, and keeps them all when one `names` gives
   * null. A replacement and a room keep every record. Restoring a saved
   * history keeps only the steps that replay before the first one that names a
   * missing record or drops a record still named.
   */
  namedBy?: Readonly<{
    keep?: (id: string) => boolean;
    names: (
      record: Readonly<Record<string, unknown>>
    ) => readonly string[] | null;
    set: string;
  }>;
  /**
   * Record field holding a base-62 fractional-index ordering key validated by
   * `isValidFractionalKey` and sorted by `read.records.ordered(set)`.
   */
  orderField?: string;
  /**
   * Record property naming the owning actor for per-author access checks.
   * Requires `suggestWritable: true`. Under `access: 'suggest'`, puts require
   * `after[ownerField] === grant.actor` (and matching `before[ownerField]` when
   * overwriting), and drops require `before[ownerField] === grant.actor`.
   */
  ownerField?: string;
  /**
   * Persistence and sync scope: `'document'` (default) persists in `doc.records`
   * and syncs via `DocumentChange`; `'session'` stays ephemeral per editor
   * runtime with zero document, history, or sync writes.
   */
  scope?: SchemaRecordScope;
  /**
   * Optional scope tags for host-enforced wire filtering (`SyncServer` `onAdmit`
   * and `projectRead`).
   */
  scopeTags?: readonly string[];
  /**
   * Allows a peer with `access: 'suggest'` in an authored sync room to write
   * records in this non-authored set. Defaults to false (requires `access: 'edit'`).
   */
  suggestWritable?: boolean;
  /**
   * Record field naming active mixin tags (string or set of strings).
   * Required when `mixins` is declared.
   */
  tagField?: string;
  /**
   * Unknown field policy when `fields` is declared. Defaults to `'reject'`;
   * `'preserve'` permits undeclared JSON fields.
   */
  unknownFields?: 'preserve' | 'reject';
}>;

/** One content-root slot projected onto matching element types. */
export type SchemaContentRootContribution<
  TSlot extends string = string,
  TRoot extends SchemaContentRoot = SchemaContentRoot,
  TTarget extends SchemaElementTarget = SchemaElementTarget,
> = Readonly<
  TRoot & {
    slot: TSlot;
    target: TTarget;
  }
>;

export type SchemaGroupOptions = Readonly<{
  extends?: readonly string[];
}>;

export type SchemaGroup<
  TOptions extends SchemaGroupOptions = SchemaGroupOptions,
> = Readonly<TOptions>;

export type SchemaElementProperties = Readonly<
  Record<string, PropertyValueDescriptor>
>;

export type SchemaElementSlicePolicy = Readonly<{
  endMatter?: boolean;
  /** Flatten semantic pastes inside this block to plain text. Valid only on block text elements. */
  plainText?: boolean;
  preserveContext?: boolean;
  replaceWhenCovered?: boolean;
}>;

/** Declarative logical structure read by document comparison and range removal. */
export type SchemaElementStructure =
  | Readonly<{
      /** Grid column-sizes array property. Only valid for the `grid` role. */
      columnSizes?: string;
      /** Cell column-span property. Only valid for the `cell` role. */
      columnSpan?: string;
      kind: 'grid';
      role: 'cell' | 'grid' | 'row';
      /** Cell row-span property. Only valid for the `cell` role. */
      rowSpan?: string;
    }>
  | Readonly<{
      /** Element property containing the logical nesting depth. */
      depth: string;
      kind: 'list';
      /** Optional element property identifying one logical list. */
      membership?: string;
    }>
  | Readonly<{
      kind: 'outline';
      /** Element property containing the outline level. */
      level: string;
    }>;

export type SchemaElementInput = Readonly<{
  atom?: boolean;
  content?: SchemaContent;
  /**
   * Whether direct text children admit `role: 'content'` text properties
   * (formatting marks). Defaults to `true`. Set `false` for plain-text
   * containers such as code blocks; `role: 'metadata'` text properties
   * (such as review marks) remain allowed.
   */
  contentMarks?: boolean;
  /** Projected named-root grammars keyed by the element's `childRoots` slot. */
  contentRoots?: Readonly<Record<string, SchemaContentRootInput>>;
  /** Explicit product groups. Structural groups are compiler-derived. */
  groups?: readonly string[];
  inline?: boolean;
  /** Grid and grid cell roles are always isolating, and refuse `false`. */
  isolating?: boolean;
  markableVoid?: boolean;
  object?: boolean;
  /**
   * Declares the text block a structure of its own, such as a code block:
   * `tx.break.exit` leaves it before any container around it. Text blocks
   * only; voids and objects always own their exit.
   */
  ownsExit?: boolean;
  properties?: SchemaElementProperties;
  readOnly?: boolean;
  selectable?: boolean;
  slice?: SchemaElementSlicePolicy;
  structure?: SchemaElementStructure;
  void?: 'block' | 'inline' | 'markable-inline';
}>;

export type SchemaElement<
  TInput extends SchemaElementInput = SchemaElementInput,
> = Readonly<TInput>;

export type SchemaTextBlockOptions = Omit<
  SchemaElementInput,
  'content' | 'inline' | 'structure' | 'void'
>;

/** Immutable compiled content facts exposed by `state.schema.element()`. */
export type EditorSchemaContent = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  default: SchemaContentDefault | null;
  max: number | null;
  min: number;
  prefix?: ReadonlyArray<
    Readonly<{
      properties: Readonly<Record<string, EditorJsonValue>>;
      type: string;
    }>
  >;
  remainder?: EditorSchemaContent;
}>;

/** Immutable compiled element-owned root facts. */
export type EditorSchemaContentRoot = Readonly<{
  content: EditorSchemaContent;
  ownership: SchemaContentRootOwnership;
  structure?: SchemaContentRootStructure;
}>;

/** One compiled property identity used by a logical structure facet. */
export type EditorSchemaStructureProperty = SchemaPropertyHandle<
  string,
  unknown,
  'element'
>;

/** Immutable logical structure facts compiled for one element type. */
export type EditorSchemaElementStructure =
  | Readonly<{
      columnSizes?: EditorSchemaStructureProperty | null;
      columnSpan: EditorSchemaStructureProperty | null;
      kind: 'grid';
      role: 'cell' | 'grid' | 'row';
      rowSpan: EditorSchemaStructureProperty | null;
    }>
  | Readonly<{
      depth: EditorSchemaStructureProperty;
      kind: 'list';
      membership: EditorSchemaStructureProperty | null;
    }>
  | Readonly<{
      kind: 'outline';
      level: EditorSchemaStructureProperty;
    }>;

/** Immutable compiled element facts for one declared element type. */
export type EditorSchemaElement = Readonly<{
  behavior: Readonly<{
    atom: boolean;
    /**
     * Whether direct text children admit `role: 'content'` text properties
     * (formatting marks). Defaults to `true`; `role: 'metadata'` text
     * properties remain allowed even when `false`.
     */
    contentMarks: boolean;
    inline: boolean;
    isolating: boolean;
    markableVoid: boolean;
    object: boolean;
    /**
     * Whether the element owns its exit, which every void and object does, as
     * does a text block that declares `ownsExit`. `tx.break.exit` treats a
     * selected block that owns its exit as a structure of its own.
     */
    ownsExit: boolean;
    readOnly: boolean;
    selectable: boolean;
    void: boolean;
    voidKind: SchemaElement['void'] | null;
  }>;
  content: EditorSchemaContent | null;
  contentRoots: Readonly<Record<string, EditorSchemaContentRoot>>;
  groups: readonly string[];
  propertyIds: readonly string[];
  slice: Readonly<{
    endMatter: boolean;
    plainText: boolean;
    preserveContext: boolean;
    replaceWhenCovered: boolean;
  }>;
  structure: EditorSchemaElementStructure | null;
  type: string;
}>;

/** Context for resolving one compiled property declaration. */
export type EditorSchemaPropertyQuery = Readonly<{
  /** Immediate parent type first. */
  ancestors?: readonly string[];
  key: string;
  placement: 'element' | 'text';
  /** `null` or omission addresses the implicit primary root. */
  root?: string | null;
  /** Target element type, or text-parent type for text properties. */
  type?: string;
}>;

/** Immutable compiled property facts returned by `state.schema.property()`. */
export type EditorSchemaProperty = Readonly<{
  /** Exclusive group IDs declared for this text property (empty for element properties). */
  exclusive: readonly string[];
  id: string;
  key: SchemaPropertyKey;
  lifecycle: Readonly<{
    copy: SchemaPropertyCopyPolicy;
    /** Peritext boundary expansion policy (`null` for element properties). */
    expand: SchemaPropertyExpandPolicy | null;
    inclusive: boolean | null;
    /** Always `preserve` for a text property. */
    landing: SchemaPropertyLandingPolicy;
    split: SchemaPropertySplitPolicy;
    typeChange: SchemaPropertyTypeChangePolicy;
  }>;
  merge: 'replace' | 'set';
  placement: 'element' | 'text';
  role: SchemaPropertyRole;
  target: SchemaTarget | null;
  value: PropertyValueDescriptor;
}>;

export type EditorSchemaUnknownPolicy =
  | 'preserve'
  | 'preserve-remote'
  | 'reject';

/** Exact semantic identity for a schema without application-owned lineage. */
export type DerivedEditorSchemaIdentity = Readonly<{
  fingerprint: string;
  kind: 'derived';
}>;

/** Stable application-owned lineage plus its exact semantic fingerprint. */
export type NamedEditorSchemaIdentity = Readonly<{
  fingerprint: string;
  id: string;
  kind: 'named';
  version: number;
}>;

/** Published schema identity. Runtime configuration revisions stay separate. */
export type EditorSchemaIdentity =
  | DerivedEditorSchemaIdentity
  | NamedEditorSchemaIdentity;

/** Semantic schema resources changed by the last configuration publication. */
export type EditorSchemaDelta = Readonly<{
  constructionTypes: readonly string[];
  elementTypes: readonly string[];
  propertyIds: readonly string[];
  /** `null` identifies the implicit primary root. */
  roots: ReadonlyArray<string | null>;
}>;

/** One closed-composition element relationship override. */
export type EditorSchemaElementOverride = Readonly<{
  /** Element type owned by `source` before application overrides. */
  element: string;
  kind: 'element';
  /** Plugin that owns the element declaration. */
  source: string;
  /** Replace the element's child grammar. */
  content?: SchemaContent;
  /** Replace explicit product-group membership. */
  groups?: readonly string[];
  /** Replace the persisted element discriminator. */
  type?: string;
}>;

/** One closed-composition property relationship override. */
export type EditorSchemaPropertyOverride = Readonly<{
  /** Compiled id of the property before application overrides. */
  id: string;
  kind: 'property';
  /** Plugin that owns the property declaration. */
  source: string;
  /** Replace the property's target relationship. */
  target?: SchemaTarget | null;
}>;

/** Narrow schema policy applied before deterministic compilation. */
export type EditorSchemaOverride =
  | EditorSchemaElementOverride
  | EditorSchemaPropertyOverride;

/** Element facets accepted by one closed-application override. */
export type EditorSchemaElementOverrideInput = Readonly<{
  content?: SchemaContent;
  groups?: readonly string[];
  type?: string;
}>;

/** Property relationship facets accepted by one closed-application override. */
export type EditorSchemaPropertyOverrideInput = Readonly<{
  target?: SchemaTarget | null;
}>;

/** Source-bound policy authored before the owning schema is compiled. */
type EditorSchemaOverrideSourceName<TSource> = TSource extends string
  ? TSource
  : TSource extends Readonly<{ name: infer TName extends string }>
    ? TName
    : never;

export type EditorSchemaOverrideInput<
  TSource extends string | Readonly<{ name: string }> =
    | string
    | Readonly<{ name: string }>,
  TProperties extends Readonly<
    Record<string, EditorSchemaPropertyOverrideInput>
  > = Readonly<Record<string, EditorSchemaPropertyOverrideInput>>,
> = Readonly<{
  element?: EditorSchemaElementOverrideInput;
  kind: 'schema-override';
  properties?: TProperties;
  source: EditorSchemaOverrideSourceName<TSource>;
}>;

/** One partial schema declaration. Complete lineage and primary-root fields are forbidden. */
export type EditorSchemaContribution<
  TElements extends Readonly<Record<string, SchemaElement>> = Readonly<
    Record<string, SchemaElement>
  >,
  TProperties extends readonly SchemaProperty[] = readonly SchemaProperty[],
  TGroups extends Readonly<Record<string, SchemaGroup>> = Readonly<
    Record<string, SchemaGroup>
  >,
  TRoots extends Readonly<Record<string, SchemaContent>> = Readonly<
    Record<string, SchemaContent>
  >,
  TContentRoots extends readonly SchemaContentRootContribution[] =
    readonly SchemaContentRootContribution[],
> = Readonly<{
  /** Element-owned root slots projected onto matching element types. */
  contentRoots?: TContentRoots;
  elements?: TElements;
  groups?: TGroups;
  id?: never;
  /** Closed-composition policy; ordinary feature contributions omit this. */
  overrides?: readonly EditorSchemaOverride[];
  properties?: TProperties;
  /**
   * Keyed record sets beside the document's children, such as review records.
   * Changes, history and collaboration carry them; no read of `children` or
   * `roots` meets them.
   */
  records?: Readonly<Record<string, RecordSetHandle | SchemaRecordSet>>;
  /** The complete schema definition exclusively owns the primary root. */
  root?: never;
  /** Named secondary roots only. The reserved key `main` is invalid. */
  roots?: TRoots;
  unknown?: never;
  version?: never;
}>;

type EditorSchemaDefinitionBase<
  TElements extends Readonly<Record<string, SchemaElement>>,
  TProperties extends readonly SchemaProperty[],
  TGroups extends Readonly<Record<string, SchemaGroup>>,
  TRoots extends Readonly<Record<string, SchemaContent>>,
  TContentRoots extends readonly SchemaContentRootContribution[],
> = Readonly<{
  contentRoots?: TContentRoots;
  elements?: TElements;
  groups?: TGroups;
  overrides?: never;
  properties?: TProperties;
  /** Keyed record sets beside the document's children. */
  records?: Readonly<Record<string, RecordSetHandle | SchemaRecordSet>>;
  /** The implicit primary document root. */
  root: SchemaContent;
  /** Named secondary roots only. The reserved key `main` is invalid. */
  roots?: TRoots;
  unknown?: EditorSchemaUnknownPolicy;
}>;

/** One complete schema whose identity is derived only from compiled semantics. */
export type EditorSchemaDerivedDefinition<
  TElements extends Readonly<Record<string, SchemaElement>> = Readonly<
    Record<string, SchemaElement>
  >,
  TProperties extends readonly SchemaProperty[] = readonly SchemaProperty[],
  TGroups extends Readonly<Record<string, SchemaGroup>> = Readonly<
    Record<string, SchemaGroup>
  >,
  TRoots extends Readonly<Record<string, SchemaContent>> = Readonly<
    Record<string, SchemaContent>
  >,
  TContentRoots extends readonly SchemaContentRootContribution[] =
    readonly SchemaContentRootContribution[],
> = EditorSchemaDefinitionBase<
  TElements,
  TProperties,
  TGroups,
  TRoots,
  TContentRoots
> &
  Readonly<{
    id?: never;
    version?: never;
  }>;

/** One complete schema with application-owned persisted lineage. */
export type EditorSchemaNamedDefinition<
  TId extends string = string,
  TElements extends Readonly<Record<string, SchemaElement>> = Readonly<
    Record<string, SchemaElement>
  >,
  TProperties extends readonly SchemaProperty[] = readonly SchemaProperty[],
  TGroups extends Readonly<Record<string, SchemaGroup>> = Readonly<
    Record<string, SchemaGroup>
  >,
  TRoots extends Readonly<Record<string, SchemaContent>> = Readonly<
    Record<string, SchemaContent>
  >,
  TContentRoots extends readonly SchemaContentRootContribution[] =
    readonly SchemaContentRootContribution[],
> = EditorSchemaDefinitionBase<
  TElements,
  TProperties,
  TGroups,
  TRoots,
  TContentRoots
> &
  Readonly<{
    id: TId;
    identity?: never;
    version: number;
  }>;

export type EditorSchemaDefinition<
  TId extends string = string,
  TElements extends Readonly<Record<string, SchemaElement>> = Readonly<
    Record<string, SchemaElement>
  >,
  TProperties extends readonly SchemaProperty[] = readonly SchemaProperty[],
  TGroups extends Readonly<Record<string, SchemaGroup>> = Readonly<
    Record<string, SchemaGroup>
  >,
  TRoots extends Readonly<Record<string, SchemaContent>> = Readonly<
    Record<string, SchemaContent>
  >,
  TContentRoots extends readonly SchemaContentRootContribution[] =
    readonly SchemaContentRootContribution[],
> =
  | EditorSchemaDerivedDefinition<
      TElements,
      TProperties,
      TGroups,
      TRoots,
      TContentRoots
    >
  | EditorSchemaNamedDefinition<
      TId,
      TElements,
      TProperties,
      TGroups,
      TRoots,
      TContentRoots
    >;

export type EditorSchemaDeclaration =
  | EditorSchemaContribution
  | EditorSchemaDefinition;

/** A complete schema packaged as one editor plugin contribution. */
export type EditorSchemaPlugin<
  TDefinition extends EditorSchemaDefinition = EditorSchemaDefinition,
  TName extends string = string,
> = Readonly<{
  name: TName;
  schema: TDefinition;
}>;

/** Descriptor shape accepted by schema inference utilities. */
export type EditorSchemaSource =
  | EditorSchemaSourceProvider
  | Readonly<{
      schema:
        | EditorSchemaDeclaration
        | ((...args: any[]) => EditorSchemaDeclaration);
    }>;

type SchemaDefinitionOf<TSchema extends EditorSchemaSource> =
  TSchema extends EditorSchemaSourceProvider<infer TDeclarationFactory>
    ? ReturnType<TDeclarationFactory>
    : TSchema extends { schema: infer TSchemaDeclaration }
      ? TSchemaDeclaration extends (...args: any[]) => infer TDeclaration
        ? Extract<TDeclaration, EditorSchemaDeclaration>
        : Extract<TSchemaDeclaration, EditorSchemaDeclaration>
      : never;

export type SchemaElementTypes<TSchema extends EditorSchemaSource> = Extract<
  keyof NonNullable<SchemaDefinitionOf<TSchema>['elements']>,
  string
>;

export type SchemaElementHandle<
  TSchema extends object = EditorSchemaSource,
  TType extends string = TSchema extends EditorSchemaSource
    ? SchemaElementTypes<TSchema>
    : string,
> = Readonly<{
  kind: 'schema-element';
  schema: TSchema;
  type: TType;
}>;

export type SchemaBuiltInGroupName =
  | 'all'
  | 'block'
  | 'element'
  | 'inline'
  | 'text'
  | 'textBlock';

export type SchemaGroupNames<TSchema extends EditorSchemaSource> =
  | SchemaBuiltInGroupName
  | Extract<keyof NonNullable<SchemaDefinitionOf<TSchema>['groups']>, string>;

export type SchemaRootNames<TSchema extends EditorSchemaSource> = Extract<
  keyof NonNullable<SchemaDefinitionOf<TSchema>['roots']>,
  string
>;

type SchemaPropertyName<TKey extends SchemaPropertyKey> = TKey extends string
  ? TKey
  : TKey extends SchemaKeyPrefix
    ? `${TKey['prefix']}${string}`
    : never;

type SchemaPropertyLabel<TKey extends SchemaPropertyKey> = TKey extends string
  ? TKey
  : TKey extends SchemaKeyPrefix
    ? `${TKey['prefix']}*`
    : never;

type SchemaOwnedPropertyRecord<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  NonNullable<
    SchemaDefinitionOf<TSchema>['elements']
  >[TType] extends SchemaElement<infer TInput>
    ? TInput extends { properties: infer TProperties }
      ? TProperties extends SchemaElementProperties
        ? TProperties
        : Readonly<Record<never, never>>
      : Readonly<Record<never, never>>
    : Readonly<Record<never, never>>;

type SchemaElementInputForType<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  NonNullable<
    SchemaDefinitionOf<TSchema>['elements']
  >[TType] extends SchemaElement<infer TInput>
    ? TInput
    : SchemaElementInput;

type SchemaTargetAnd<TMatch> = false extends TMatch
  ? false
  : 'unknown' extends TMatch
    ? 'unknown'
    : true;

type SchemaTargetOr<TMatch> = true extends TMatch
  ? true
  : 'unknown' extends TMatch
    ? 'unknown'
    : false;

type SchemaTargetNot<TMatch> = [TMatch] extends [true]
  ? false
  : [TMatch] extends [false]
    ? true
    : 'unknown';

type SchemaTargetCollapse<TMatch> = [TMatch] extends [true]
  ? true
  : [TMatch] extends [false]
    ? false
    : 'unknown';

type SchemaIsUnion<TValue, TWhole = TValue> = TValue extends unknown
  ? [TWhole] extends [TValue]
    ? false
    : true
  : never;

type SchemaHasRuntimeUnion<TValue> =
  true extends SchemaIsUnion<TValue> ? true : false;

type SchemaVoidIsInline<TVoid> = [TVoid] extends ['inline' | 'markable-inline']
  ? true
  : [Extract<TVoid, 'inline' | 'markable-inline'>] extends [never]
    ? false
    : 'unknown';

type SchemaElementIsInlineVariant<TInput> = SchemaElementInput extends TInput
  ? 'unknown'
  : TInput extends { inline: infer TInline }
    ? [TInline] extends [true]
      ? true
      : [TInline] extends [false]
        ? false
        : 'unknown'
    : TInput extends { void: infer TVoid }
      ? SchemaVoidIsInline<TVoid>
      : false;

type SchemaElementIsInline<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> = SchemaTargetCollapse<
  SchemaElementInputForType<TSchema, TType> extends infer TInput
    ? TInput extends unknown
      ? SchemaElementIsInlineVariant<TInput>
      : never
    : 'unknown'
>;

type SchemaElementDerivedGroupMatch<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TGroup extends string,
> = TGroup extends 'all' | 'element'
  ? true
  : TGroup extends 'inline'
    ? SchemaElementIsInline<TSchema, TType>
    : TGroup extends 'block'
      ? SchemaTargetNot<SchemaElementIsInline<TSchema, TType>>
      : false;

type SchemaGroupListReachesVariant<
  TSchema extends EditorSchemaSource,
  TGroups extends readonly string[],
  TTarget extends string,
  TSeen extends string,
> = number extends TGroups['length']
  ? 'unknown'
  : TGroups extends readonly [
        infer THead extends string,
        ...infer TTail extends readonly string[],
      ]
    ? SchemaTargetOr<
        | SchemaGroupReaches<TSchema, THead, TTarget, TSeen>
        | SchemaGroupListReachesVariant<TSchema, TTail, TTarget, TSeen>
      >
    : false;

type SchemaGroupListReaches<
  TSchema extends EditorSchemaSource,
  TGroups extends readonly string[],
  TTarget extends string,
  TSeen extends string,
> = SchemaTargetCollapse<
  TGroups extends unknown
    ? SchemaGroupListReachesVariant<TSchema, TGroups, TTarget, TSeen>
    : never
>;

type SchemaGroupReachesVariant<
  TSchema extends EditorSchemaSource,
  TCurrent extends string,
  TTarget extends string,
  TSeen extends string = never,
> = TCurrent extends TTarget
  ? true
  : TCurrent extends TSeen
    ? false
    : TCurrent extends SchemaGroupNames<TSchema>
      ? NonNullable<
          SchemaDefinitionOf<TSchema>['groups']
        >[TCurrent] extends infer TDefinition
        ? TDefinition extends object
          ? 'extends' extends keyof TDefinition
            ? TDefinition extends {
                extends: infer TParents extends readonly string[];
              }
              ? SchemaGroupListReaches<
                  TSchema,
                  TParents,
                  TTarget,
                  TSeen | TCurrent
                >
              : 'unknown'
            : false
          : 'unknown'
        : 'unknown'
      : false;

type SchemaGroupReaches<
  TSchema extends EditorSchemaSource,
  TCurrent extends string,
  TTarget extends string,
  TSeen extends string = never,
> = string extends TCurrent | TTarget
  ? 'unknown'
  : SchemaTargetCollapse<
      TCurrent extends unknown
        ? SchemaGroupReachesVariant<TSchema, TCurrent, TTarget, TSeen>
        : never
    >;

type SchemaElementDeclaredGroupMatchVariant<
  TSchema extends EditorSchemaSource,
  TInput,
  TGroup extends string,
> = SchemaElementInput extends TInput
  ? 'unknown'
  : TInput extends { groups: infer TGroups extends readonly string[] }
    ? SchemaGroupListReaches<TSchema, TGroups, TGroup, never>
    : false;

type SchemaElementDeclaredGroupMatch<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TGroup extends string,
> = SchemaTargetCollapse<
  SchemaElementInputForType<TSchema, TType> extends infer TInput
    ? TInput extends unknown
      ? SchemaElementDeclaredGroupMatchVariant<TSchema, TInput, TGroup>
      : never
    : 'unknown'
>;

type SchemaElementInGroup<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TGroup extends string,
> = SchemaTargetOr<
  | SchemaElementDerivedGroupMatch<TSchema, TType, TGroup>
  | SchemaElementDeclaredGroupMatch<TSchema, TType, TGroup>
>;

type SchemaTypeListContainsVariant<
  TTypes extends readonly string[],
  TType extends string,
> = number extends TTypes['length']
  ? 'unknown'
  : TTypes extends readonly [
        infer THead extends string,
        ...infer TTail extends readonly string[],
      ]
    ? SchemaHasRuntimeUnion<THead> extends true
      ? 'unknown'
      : SchemaTargetOr<
          | (TType extends THead ? true : false)
          | SchemaTypeListContainsVariant<TTail, TType>
        >
    : false;

type SchemaTypeListContains<
  TTypes extends readonly string[],
  TType extends string,
> = SchemaTargetCollapse<
  TTypes extends unknown ? SchemaTypeListContainsVariant<TTypes, TType> : never
>;

type SchemaTargetListAndVariant<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TTargets extends readonly SchemaTarget[],
  TAncestors extends readonly string[] | undefined,
  TRoot extends string | null | undefined,
> = number extends TTargets['length']
  ? 'unknown'
  : TTargets extends readonly [
        infer THead extends SchemaTarget,
        ...infer TTail extends readonly SchemaTarget[],
      ]
    ? SchemaTargetAnd<
        | SchemaTargetMatch<TSchema, TType, THead, TAncestors, TRoot>
        | SchemaTargetListAndVariant<TSchema, TType, TTail, TAncestors, TRoot>
      >
    : true;

type SchemaTargetListAnd<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TTargets extends readonly SchemaTarget[],
  TAncestors extends readonly string[] | undefined,
  TRoot extends string | null | undefined,
> = SchemaTargetCollapse<
  TTargets extends unknown
    ? SchemaTargetListAndVariant<TSchema, TType, TTargets, TAncestors, TRoot>
    : never
>;

type SchemaTargetListOrVariant<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TTargets extends readonly SchemaTarget[],
  TAncestors extends readonly string[] | undefined,
  TRoot extends string | null | undefined,
> = number extends TTargets['length']
  ? 'unknown'
  : TTargets extends readonly [
        infer THead extends SchemaTarget,
        ...infer TTail extends readonly SchemaTarget[],
      ]
    ? SchemaTargetOr<
        | SchemaTargetMatch<TSchema, TType, THead, TAncestors, TRoot>
        | SchemaTargetListOrVariant<TSchema, TType, TTail, TAncestors, TRoot>
      >
    : false;

type SchemaTargetListOr<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TTargets extends readonly SchemaTarget[],
  TAncestors extends readonly string[] | undefined,
  TRoot extends string | null | undefined,
> = SchemaTargetCollapse<
  TTargets extends unknown
    ? SchemaTargetListOrVariant<TSchema, TType, TTargets, TAncestors, TRoot>
    : never
>;

type SchemaTargetMatchVariant<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TTarget extends SchemaTarget,
  TAncestors extends readonly string[] | undefined = undefined,
  TRoot extends string | null | undefined = undefined,
> = TTarget extends { kind: 'type'; type: infer TTargetType extends string }
  ? SchemaHasRuntimeUnion<TTargetType> extends true
    ? 'unknown'
    : string extends TTargetType
      ? 'unknown'
      : TType extends TTargetType
        ? true
        : false
  : TTarget extends SchemaTypesTarget<infer TTypes>
    ? SchemaTypeListContains<TTypes, TType>
    : TTarget extends { group: infer TGroup extends string; kind: 'group' }
      ? SchemaHasRuntimeUnion<TGroup> extends true
        ? 'unknown'
        : string extends TGroup
          ? 'unknown'
          : SchemaElementInGroup<TSchema, TType, TGroup>
      : TTarget extends {
            kind: 'and';
            targets: infer TTargets extends readonly SchemaTarget[];
          }
        ? SchemaTargetListAnd<TSchema, TType, TTargets, TAncestors, TRoot>
        : TTarget extends {
              kind: 'or';
              targets: infer TTargets extends readonly SchemaTarget[];
            }
          ? SchemaTargetListOr<TSchema, TType, TTargets, TAncestors, TRoot>
          : TTarget extends {
                kind: 'not';
                target: infer TChild extends SchemaTarget;
              }
            ? SchemaTargetNot<
                SchemaTargetMatch<TSchema, TType, TChild, TAncestors, TRoot>
              >
            : TTarget extends {
                  kind: 'root';
                  root: infer TTargetRoot extends string | null;
                }
              ? [TRoot] extends [undefined]
                ? 'unknown'
                : string extends Exclude<TRoot, null | undefined>
                  ? 'unknown'
                  : SchemaHasRuntimeUnion<TRoot> extends true
                    ? 'unknown'
                    : [TRoot] extends [TTargetRoot]
                      ? [TTargetRoot] extends [TRoot]
                        ? true
                        : false
                      : false
              : TTarget extends {
                    kind: 'parent';
                    target: infer TParentTarget extends SchemaTarget;
                  }
                ? [TAncestors] extends [undefined]
                  ? 'unknown'
                  : TAncestors extends readonly [
                        infer TParent extends SchemaElementTypes<TSchema>,
                        ...infer TRest extends readonly string[],
                      ]
                    ? SchemaTargetMatch<
                        TSchema,
                        TParent,
                        TParentTarget,
                        TRest,
                        TRoot
                      >
                    : number extends NonNullable<TAncestors>['length']
                      ? 'unknown'
                      : false
                : 'unknown';

type SchemaTargetMatch<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TTarget extends SchemaTarget,
  TAncestors extends readonly string[] | undefined = undefined,
  TRoot extends string | null | undefined = undefined,
> = SchemaTarget extends TTarget
  ? 'unknown'
  : SchemaElementTarget extends TTarget
    ? 'unknown'
    : SchemaTargetCollapse<
        TTarget extends unknown
          ? SchemaTargetMatchVariant<TSchema, TType, TTarget, TAncestors, TRoot>
          : never
      >;

type SchemaOwnedContentRootSlots<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  SchemaElementInputForType<TSchema, TType> extends infer TInput
    ? TInput extends {
        contentRoots: infer TRoots extends Readonly<
          Record<string, SchemaContentRootInput>
        >;
      }
      ? Extract<keyof TRoots, string>
      : never
    : never;

type SchemaDeclaredContentRoot<TSchema extends EditorSchemaSource> =
  NonNullable<SchemaDefinitionOf<TSchema>['contentRoots']>[number];

type SchemaTargetedContentRootSlot<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TRoot = SchemaDeclaredContentRoot<TSchema>,
> =
  TRoot extends SchemaContentRootContribution<
    infer TSlot,
    SchemaContentRoot,
    infer TTarget
  >
    ? [SchemaTargetMatch<TSchema, TType, TTarget>] extends [true]
      ? TSlot
      : never
    : never;

/** Required `childRoots` slots inferred for one schema element type. */
export type SchemaContentRootSlotsFor<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  | SchemaOwnedContentRootSlots<TSchema, TType>
  | SchemaTargetedContentRootSlot<TSchema, TType>;

type SchemaElementContentRootsFor<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  SchemaContentRootSlotsFor<TSchema, TType> extends infer TSlots extends string
    ? [TSlots] extends [never]
      ? Readonly<Record<never, never>>
      : Readonly<{
          childRoots: Readonly<Record<TSlots, string>>;
        }>
    : never;

type SchemaOwnedElementPropertyEntry<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> = {
  [TKey in Extract<keyof SchemaOwnedPropertyRecord<TSchema, TType>, string>]: {
    definite: true;
    key: TKey;
    placement: 'element';
    value: SchemaOwnedPropertyRecord<TSchema, TType>[TKey];
  };
}[Extract<keyof SchemaOwnedPropertyRecord<TSchema, TType>, string>];

type SchemaDeclaredProperty<TSchema extends EditorSchemaSource> = NonNullable<
  SchemaDefinitionOf<TSchema>['properties']
>[number];

type SchemaTargetedElementPropertyEntry<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TAncestors extends readonly string[] | undefined = undefined,
  TRoot extends string | null | undefined = undefined,
  TIncludePossible extends boolean = false,
  TProperty = SchemaDeclaredProperty<TSchema>,
> =
  TProperty extends SchemaElementProperty<
    infer TKey,
    infer TDescriptor,
    infer TTarget
  >
    ? SchemaTargetMatch<
        TSchema,
        TType,
        TTarget,
        TAncestors,
        TRoot
      > extends infer TMatch
      ? TIncludePossible extends true
        ? [TMatch] extends [false]
          ? never
          : {
              definite: [TMatch] extends [true] ? true : false;
              key: TKey;
              placement: 'element';
              value: TDescriptor;
            }
        : [TMatch] extends [true]
          ? {
              definite: true;
              key: TKey;
              placement: 'element';
              value: TDescriptor;
            }
          : never
      : never
    : never;

type SchemaElementPropertyEntry<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TAncestors extends readonly string[] | undefined = undefined,
  TRoot extends string | null | undefined = undefined,
  TIncludePossible extends boolean = false,
> =
  | SchemaOwnedElementPropertyEntry<TSchema, TType>
  | SchemaTargetedElementPropertyEntry<
      TSchema,
      TType,
      TAncestors,
      TRoot,
      TIncludePossible
    >;

type SchemaTextPropertyEntry<
  TSchema extends EditorSchemaSource,
  TParent extends SchemaElementTypes<TSchema> | undefined = undefined,
  TAncestors extends readonly string[] | undefined = undefined,
  TRoot extends string | null | undefined = undefined,
  TIncludePossible extends boolean = false,
  TProperty = SchemaDeclaredProperty<TSchema>,
> =
  TProperty extends SchemaTextProperty<
    infer TKey,
    infer TDescriptor,
    infer TTarget extends SchemaTarget | undefined
  >
    ? TTarget extends SchemaTarget
      ? TParent extends SchemaElementTypes<TSchema>
        ? SchemaTargetMatch<
            TSchema,
            TParent,
            TTarget,
            TAncestors,
            TRoot
          > extends infer TMatch
          ? TIncludePossible extends true
            ? [TMatch] extends [false]
              ? never
              : {
                  definite: [TMatch] extends [true] ? true : false;
                  key: TKey;
                  placement: 'text';
                  value: TDescriptor;
                }
            : [TMatch] extends [true]
              ? {
                  definite: true;
                  key: TKey;
                  placement: 'text';
                  value: TDescriptor;
                }
              : never
          : never
        : TIncludePossible extends true
          ? {
              definite: false;
              key: TKey;
              placement: 'text';
              value: TDescriptor;
            }
          : never
      : {
          definite: true;
          key: TKey;
          placement: 'text';
          value: TDescriptor;
        }
    : never;

type SchemaEntryKey<TEntry> = TEntry extends {
  key: infer TKey extends SchemaPropertyKey;
}
  ? SchemaPropertyName<TKey>
  : never;

type SchemaEntryValue<TEntry, TKey extends string> = TEntry extends {
  key: infer TPropertyKey extends SchemaPropertyKey;
  value: infer TDescriptor;
}
  ? TPropertyKey extends string
    ? TKey extends TPropertyKey
      ? PropertyValueOf<TDescriptor>
      : never
    : TPropertyKey extends SchemaKeyPrefix
      ? TKey extends `${TPropertyKey['prefix']}${string}`
        ? PropertyValueOf<TDescriptor>
        : never
      : never
  : never;

type SchemaEntryRequiredKey<TEntry> = TEntry extends {
  definite: true;
  key: infer TKey extends string;
  value: infer TDescriptor;
}
  ? TDescriptor extends { required: true }
    ? TKey
    : PropertyOptionsOf<TDescriptor> extends {
          generate: (...args: never[]) => unknown;
        }
      ? TKey
      : PropertyOptionsOf<TDescriptor> extends { default: unknown }
        ? TDescriptor extends { omitDefault: false }
          ? TKey
          : never
        : never
  : never;

type SchemaEntryConstructionRequiredKey<TEntry> = TEntry extends {
  definite: true;
  key: infer TKey extends string;
  value: infer TDescriptor;
}
  ? TDescriptor extends { required: true }
    ? TKey
    : never
  : never;

type SchemaPropertiesFromEntries<TEntry> = Readonly<
  {
    [TKey in SchemaEntryRequiredKey<TEntry>]: SchemaEntryValue<TEntry, TKey>;
  } & {
    [
      TKey in Exclude<SchemaEntryKey<TEntry>, SchemaEntryRequiredKey<TEntry>>
    ]?: SchemaEntryValue<TEntry, TKey>;
  }
>;

type SchemaConstructionPropertiesFromEntries<TEntry> = Readonly<
  {
    [TKey in SchemaEntryConstructionRequiredKey<TEntry>]: SchemaEntryValue<
      TEntry,
      TKey
    >;
  } & {
    [
      TKey in Exclude<
        SchemaEntryKey<TEntry>,
        SchemaEntryConstructionRequiredKey<TEntry>
      >
    ]?: SchemaEntryValue<TEntry, TKey>;
  }
>;

/** Element property keys accepted for one schema element type. */
export type SchemaElementPropertyKeys<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  string extends SchemaElementTypes<TSchema>
    ? string
    : SchemaEntryKey<
        SchemaElementPropertyEntry<TSchema, TType, undefined, undefined, true>
      >;

/** Optional JSON property values accepted for one schema element type. */
export type SchemaElementPropertiesFor<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  string extends SchemaElementTypes<TSchema>
    ? Readonly<Record<string, unknown>>
    : SchemaPropertiesFromEntries<
        SchemaElementPropertyEntry<TSchema, TType, undefined, undefined, true>
      >;

/** Element properties accepted before schema defaults are materialized. */
export type SchemaElementConstructionPropertiesFor<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
> =
  string extends SchemaElementTypes<TSchema>
    ? Readonly<Record<string, unknown>>
    : SchemaConstructionPropertiesFromEntries<
        SchemaElementPropertyEntry<TSchema, TType, undefined, undefined, true>
      >;

export type SchemaElementPropertyValue<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema>,
  TKey extends SchemaElementPropertyKeys<TSchema, TType>,
> = SchemaEntryValue<
  SchemaElementPropertyEntry<TSchema, TType, undefined, undefined, true>,
  TKey
>;

declare const schemaPropertyHandleValue: unique symbol;

/** One exact authored or compiled property identity. */
export type SchemaPropertyHandle<
  TKey extends SchemaPropertyKey = SchemaPropertyKey,
  TValue = unknown,
  TPlacement extends 'element' | 'text' = 'element' | 'text',
> = Readonly<{
  id: string;
  key: TKey;
  kind: 'schema-property';
  placement: TPlacement;
  /**
   * Covariant value witness; absent from runtime values.
   *
   * @internal
   */
  readonly [schemaPropertyHandleValue]?: TValue;
}>;

export type SchemaPropertyHandleValue<THandle> =
  THandle extends SchemaPropertyHandle<SchemaPropertyKey, infer TValue>
    ? TValue
    : never;

/** Exact and prefix-pattern text property keys declared by a schema. */
export type SchemaTextPropertyKeys<TSchema extends EditorSchemaSource> =
  string extends SchemaElementTypes<TSchema>
    ? string
    : SchemaEntryKey<
        SchemaTextPropertyEntry<TSchema, undefined, undefined, undefined, true>
      >;

/** Optional JSON property values accepted on schema text leaves. */
export type SchemaTextProperties<TSchema extends EditorSchemaSource> =
  string extends SchemaElementTypes<TSchema>
    ? Readonly<Record<string, unknown>>
    : SchemaPropertiesFromEntries<
        SchemaTextPropertyEntry<TSchema, undefined, undefined, undefined, true>
      >;

type SchemaAllPropertyEntry<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema> = SchemaElementTypes<TSchema>,
> =
  TType extends SchemaElementTypes<TSchema>
    ?
        | SchemaElementPropertyEntry<TSchema, TType>
        | SchemaTextPropertyEntry<
            TSchema,
            undefined,
            undefined,
            undefined,
            true
          >
    : never;

/** Stable compiled property-ID patterns. Hash suffixes remain runtime-derived. */
export type SchemaPropertyIds<TSchema extends EditorSchemaSource> =
  SchemaAllPropertyEntry<TSchema> extends infer TEntry
    ? TEntry extends {
        key: infer TKey extends SchemaPropertyKey;
        placement: infer TPlacement extends 'element' | 'text';
      }
      ? `${TPlacement}:${SchemaPropertyLabel<TKey>}@${string}`
      : never
    : never;

/** One text leaf inferred from a frozen schema definition. */
export type SchemaText<TSchema extends EditorSchemaSource> =
  string extends SchemaElementTypes<TSchema>
    ? Text
    : Readonly<{ text: string }> & SchemaTextProperties<TSchema>;

type SchemaAllElementPropertyEntry<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema> = SchemaElementTypes<TSchema>,
> =
  TType extends SchemaElementTypes<TSchema>
    ? SchemaElementPropertyEntry<TSchema, TType>
    : never;

type PreservedSchemaElementProperties<TSchema extends EditorSchemaSource> = {
  readonly [
    TKey in SchemaEntryKey<SchemaAllElementPropertyEntry<TSchema>>
  ]?: SchemaEntryValue<SchemaAllElementPropertyEntry<TSchema>, TKey>;
};

type PreservedSchemaElement<TSchema extends EditorSchemaSource> = {
  readonly [key: string]: unknown;
  readonly children: Element['children'];
  readonly id?: string;
  readonly type: string;
} & PreservedSchemaElementProperties<TSchema>;

type SchemaNodeElementFor<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema> = SchemaElementTypes<TSchema>,
> =
  string extends SchemaElementTypes<TSchema>
    ? Element
    : TType extends SchemaElementTypes<TSchema>
      ? Readonly<{
          children: Element['children'];
          id?: string;
          type: TType;
        }> &
          SchemaElementPropertiesFor<TSchema, TType> &
          SchemaElementContentRootsFor<TSchema, TType>
      : never;

type SchemaNodeTypeProviderFor<TSchema extends EditorSchemaSource> =
  TSchema extends EditorSchemaSource
    ? Readonly<{
        element: () => Extract<SchemaNodeElementFor<TSchema>, Element>;
        text: () => Extract<SchemaText<TSchema>, Text>;
      }>
    : never;

/**
 * One element variant inferred from a frozen schema definition.
 *
 * Its discriminator and properties are exact. Its descendants stay broad;
 * runtime schema owns parent/child grammar and recursive validation.
 */
export type SchemaElementFor<
  TSchema extends EditorSchemaSource,
  TType extends SchemaElementTypes<TSchema> = SchemaElementTypes<TSchema>,
> =
  string extends SchemaElementTypes<TSchema>
    ? Element
    : TType extends SchemaElementTypes<TSchema>
      ? Readonly<{
          '~schema.node'?: SchemaNodeTypeProviderFor<TSchema>;
        }> &
          SchemaNodeElementFor<TSchema, TType>
      : never;

/** Any descendant accepted by a closed schema definition. */
export type SchemaDescendant<TSchema extends EditorSchemaSource> =
  string extends SchemaElementTypes<TSchema>
    ? Element | Text
    : SchemaElementFor<TSchema> | SchemaText<TSchema>;

/**
 * Finite installed element vocabulary inferred from one complete schema.
 * Runtime schema validates primary and named-root grammar.
 */
export type SchemaValue<TSchema extends EditorSchemaPlugin> = ReadonlyArray<
  // A schema of properties alone, such as review marks, names no element.
  string extends SchemaElementTypes<TSchema>
    ? Element
    : [SchemaElementTypes<TSchema>] extends [never]
      ? Element
      :
          | SchemaElementFor<TSchema>
          | (SchemaDefinitionOf<TSchema>['unknown'] extends
              | 'preserve'
              | 'preserve-remote'
              ? PreservedSchemaElement<TSchema>
              : never)
> &
  SchemaValueBrand<SchemaNodeTypeProviderFor<TSchema>>;

type SchemaDeclarationOf<TInput> = TInput extends readonly unknown[]
  ? SchemaDeclarationOf<TInput[number]>
  : TInput extends EditorSchemaPluginProvider<infer TSchemaFactory>
    ? ReturnType<TSchemaFactory>['schema']
    : TInput extends { schema: infer TSchema }
      ? TSchema extends (...args: any[]) => infer TResult
        ? TResult extends EditorSchemaDeclaration
          ? TResult
          : never
        : TSchema extends EditorSchemaDeclaration
          ? TSchema
          : never
      : never;

type SchemaUnionToIntersection<TValue> = (
  TValue extends unknown ? (value: TValue) => void : never
) extends (value: infer TIntersection) => void
  ? TIntersection
  : never;

type SchemaDeclarationElements<TDeclaration> = TDeclaration extends {
  elements?: infer TElements;
}
  ? NonNullable<TElements>
  : Readonly<Record<never, never>>;

type SchemaDeclarationGroups<TDeclaration> = TDeclaration extends {
  groups?: infer TGroups;
}
  ? NonNullable<TGroups>
  : Readonly<Record<never, never>>;

type SchemaDeclarationContentRoot<TDeclaration> = TDeclaration extends {
  contentRoots?: ReadonlyArray<infer TContentRoot>;
}
  ? Extract<TContentRoot, SchemaContentRootContribution>
  : never;

type SchemaDeclarationRoots<TDeclaration> = TDeclaration extends {
  roots?: infer TRoots;
}
  ? NonNullable<TRoots>
  : Readonly<Record<never, never>>;

type SchemaDeclarationProperty<TDeclaration> = TDeclaration extends {
  properties?: ReadonlyArray<infer TProperty>;
}
  ? TProperty
  : never;

type SchemaCompleteDeclaration<TInput> = Extract<
  SchemaDeclarationOf<TInput>,
  EditorSchemaDefinition
>;

type SchemaDefaultDerivedDefinition = EditorSchemaDerivedDefinition<
  Readonly<Record<never, never>>,
  readonly [],
  Readonly<Record<never, never>>,
  Readonly<Record<never, never>>
>;

type SchemaCompleteOrDerivedDeclaration<TInput> = [
  SchemaCompleteDeclaration<TInput>,
] extends [never]
  ? SchemaDefaultDerivedDefinition
  : SchemaCompleteDeclaration<TInput>;

type SchemaComposedLineage<TComplete extends EditorSchemaDefinition> =
  TComplete extends {
    id: infer TId extends string;
    version: infer TVersion extends number;
  }
    ? Readonly<{ id: TId; version: TVersion }>
    : Readonly<Record<never, never>>;

type SchemaComposedUnknown<TComplete extends EditorSchemaDefinition> =
  TComplete extends Readonly<{
    unknown: infer TUnknown extends EditorSchemaUnknownPolicy;
  }>
    ? TUnknown
    : 'reject';

type SchemaComposedDefinition<
  TInput,
  TComplete extends EditorSchemaDefinition,
  TDeclarations = SchemaDeclarationOf<TInput>,
> = Readonly<
  {
    contentRoots: ReadonlyArray<SchemaDeclarationContentRoot<TDeclarations>>;
    elements: SchemaUnionToIntersection<
      SchemaDeclarationElements<TDeclarations>
    >;
    groups: SchemaUnionToIntersection<SchemaDeclarationGroups<TDeclarations>>;
    properties: ReadonlyArray<SchemaDeclarationProperty<TDeclarations>>;
    root: TComplete['root'];
    roots: SchemaUnionToIntersection<SchemaDeclarationRoots<TDeclarations>>;
    unknown: SchemaComposedUnknown<TComplete>;
  } & SchemaComposedLineage<TComplete>
>;

type SchemaComposedPlugin<TInput> = [SchemaDeclarationOf<TInput>] extends [
  never,
]
  ? never
  : SchemaCompleteOrDerivedDeclaration<TInput> extends infer TComplete
    ? TComplete extends EditorSchemaDefinition
      ? SchemaComposedDefinition<TInput, TComplete> extends infer TDefinition
        ? TDefinition extends EditorSchemaDefinition
          ? EditorSchemaPlugin<TDefinition>
          : never
        : never
      : never
    : never;

/** Complete schema vocabulary composed from every installed contribution. */
export type SchemaPluginsOf<TInput> = SchemaComposedPlugin<TInput>;

/** Default document value derived from the composed installed schema. */
export type SchemaValueFromPlugins<TInput> =
  SchemaComposedPlugin<TInput> extends infer TSchema
    ? TSchema extends EditorSchemaPlugin
      ? SchemaValue<TSchema>
      : never
    : never;
