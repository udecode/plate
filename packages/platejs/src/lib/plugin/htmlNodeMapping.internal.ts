import type {
  Descendant,
  Element,
  PropertyValueDescriptor,
  PropertyValueOf,
  SchemaElement,
  SchemaElementProperty,
  SchemaProperty,
  SchemaTextProperty,
  Text,
} from '../../facade';
import type { ElementContentRootSlot } from '../types';
import type {
  HtmlContentToken,
  HtmlElementPatch,
  HtmlMatcher,
  HtmlNodeSpec,
  HtmlPrepareDiagnosticInput,
  HtmlWrapperSpec,
} from './HtmlNodeMapping';
import type { AnyBasePluginDefinition } from './PluginDefinition';
import type {
  HtmlMappingDiagnosticInput,
  PluginFormatContext,
  PluginFormatModelView,
} from './PluginFormatContext';
import type {
  InferExactPluginSchemaContribution,
  InferPluginDocumentType,
} from './pluginSchemaModel.internal';

type HtmlPluginFormatContext<C extends AnyBasePluginDefinition> =
  PluginFormatContext<C> &
    Readonly<{
      report: (diagnostic: HtmlMappingDiagnosticInput) => void;
    }>;

type HtmlDecodeContext<C extends AnyBasePluginDefinition> =
  HtmlPluginFormatContext<C> &
    Readonly<{
      element: Readonly<HTMLElement>;
      /**
       * Claim that the decoded result represents these attributes of
       * `element` (or of a descendant element passed as the first argument),
       * such as `'data-editor-html-list-type'`. Claims count only when the
       * decoded result is kept. Parsing reports each `data-editor-html-*`
       * attribute that no decoder claims on its owning element.
       */
      preserve: {
        (...attributes: readonly string[]): void;
        (element: globalThis.Element, ...attributes: readonly string[]): void;
      };
    }>;

type HtmlElementDecodeResult<TProperties extends object> = Readonly<
  Partial<TProperties> & {
    children?: readonly Descendant[];
    /**
     * The HTML element whose child nodes hold each content root's blocks, by
     * slot. A slot left out decodes as an empty root. A container is not
     * decoded as the element's own children.
     */
    contentRoots?: Readonly<Record<string, HTMLElement>>;
  }
>;

type HtmlModelContext<
  C extends AnyBasePluginDefinition,
  TNode,
> = HtmlPluginFormatContext<C> &
  Omit<PluginFormatModelView, 'node'> &
  Readonly<{ node: Readonly<TNode> }>;

type HtmlPreserve<C extends AnyBasePluginDefinition> = Readonly<{
  /**
   * Claim that the returned output represents these properties of `node`.
   * Claims count only when the encoder returns output; unclaimed content
   * properties are reported as omitted.
   */
  preserve: (
    ...keys: ReadonlyArray<Extract<keyof HtmlOwnedPropertyMap<C>, string>>
  ) => void;
}>;

type HtmlElementEncodeContext<
  C extends AnyBasePluginDefinition,
  TNode extends Element,
> = HtmlModelContext<C, TNode> &
  HtmlPreserve<C> &
  Readonly<{
    content: HtmlContentToken;
    /**
     * A token the output places where the blocks of the content root that
     * `slot` names on `node` render. Serializing reports each document root
     * no mapping read.
     */
    contentRoot: (slot: ElementContentRootSlot<TNode>) => HtmlContentToken;
  }>;

/**
 * A returned wrapper, or a patch that writes an attribute or style, represents
 * `value`; return `null` to leave it unrepresented.
 */
type HtmlPropertyEncodeContext<
  C extends AnyBasePluginDefinition,
  TNode,
  TValue,
> = HtmlModelContext<C, TNode> & Readonly<{ value: TValue }>;

type HtmlPropertiesEncodeContext<
  C extends AnyBasePluginDefinition,
  TNode,
  TValues extends object,
> = HtmlModelContext<C, TNode> &
  HtmlPreserve<C> &
  Readonly<{ values: Readonly<TValues> }>;

type HtmlRuleDirections<
  TDecodeContext,
  TDecodeResult,
  TEncodeContext,
  TEncodeResult,
> =
  | Readonly<{
      decode: (context: TDecodeContext) => TDecodeResult | undefined;
      decodeOnly?: never;
      encode: (context: TEncodeContext) => TEncodeResult | null;
    }>
  | Readonly<{
      decode: (context: TDecodeContext) => TDecodeResult | undefined;
      decodeOnly: true;
      encode?: never;
    }>;

type HtmlRuleBase = Readonly<{
  match: readonly [HtmlMatcher, ...HtmlMatcher[]];
  priority?: number;
}>;

type HtmlContribution<C extends AnyBasePluginDefinition> =
  InferExactPluginSchemaContribution<C>;

type HtmlContributionElements<C extends AnyBasePluginDefinition> =
  HtmlContribution<C> extends Readonly<{
    elements: infer TElements extends Readonly<Record<string, SchemaElement>>;
  }>
    ? TElements
    : Readonly<Record<never, never>>;

export type HtmlContributionProperties<C extends AnyBasePluginDefinition> =
  HtmlContribution<C> extends Readonly<{
    properties: ReadonlyArray<infer TProperty extends SchemaProperty>;
  }>
    ? TProperty
    : never;

type HtmlPropertyName<TKey> = TKey extends string ? TKey : never;

type HtmlPropertyMap<TProperty> = Readonly<{
  [
    TMember in TProperty as TMember extends SchemaProperty
      ? HtmlPropertyName<TMember['key']>
      : never
  ]?: TMember extends SchemaProperty
    ? PropertyValueOf<TMember['value']>
    : never;
}>;

type HtmlElementSchema<C extends AnyBasePluginDefinition> =
  InferPluginDocumentType<C> extends keyof HtmlContributionElements<C>
    ? HtmlContributionElements<C>[InferPluginDocumentType<C>]
    : never;

// A plugin without an element schema owns no element properties; checking
// `never` directly would infer a string index from the constraint.
type HtmlElementOwnedProperties<C extends AnyBasePluginDefinition> = [
  HtmlElementSchema<C>,
] extends [never]
  ? Readonly<Record<never, never>>
  : HtmlElementSchema<C> extends Readonly<{
        properties?: infer TProperties extends Readonly<
          Record<string, PropertyValueDescriptor>
        >;
      }>
    ? Readonly<{
        [TKey in keyof TProperties]?: PropertyValueOf<TProperties[TKey]>;
      }>
    : Readonly<Record<never, never>>;

type HtmlOwnedPropertyMap<C extends AnyBasePluginDefinition> =
  HtmlElementOwnedProperties<C> &
    HtmlPropertyMap<HtmlContributionProperties<C>>;

type HtmlHasOnlyExactPropertyKeys<C extends AnyBasePluginDefinition> = [
  Exclude<
    HtmlContributionProperties<C>,
    SchemaProperty & Readonly<{ key: string }>
  >,
] extends [never]
  ? true
  : false;

type IsUnion<T, TWhole = T> = T extends TWhole
  ? [TWhole] extends [T]
    ? false
    : true
  : never;

type HtmlSoleExactProperty<C extends AnyBasePluginDefinition> =
  HtmlContributionProperties<C> extends infer TProperty
    ? [TProperty] extends [never]
      ? never
      : IsUnion<TProperty> extends true
        ? never
        : TProperty extends SchemaProperty & { key: string }
          ? TProperty
          : never
    : never;

type HtmlPropertyDecode<C extends AnyBasePluginDefinition> = [
  HtmlSoleExactProperty<C>,
] extends [never]
  ? HtmlPropertyMap<HtmlContributionProperties<C>>
  : HtmlSoleExactProperty<C> extends SchemaProperty
    ? PropertyValueOf<HtmlSoleExactProperty<C>['value']>
    : never;

type HtmlPropertyEncodeContextFor<C extends AnyBasePluginDefinition> = [
  HtmlSoleExactProperty<C>,
] extends [never]
  ? HtmlPropertiesEncodeContext<C, Element, HtmlOwnedPropertyMap<C>>
  : HtmlSoleExactProperty<C> extends SchemaProperty
    ? HtmlPropertyEncodeContext<
        C,
        Element,
        PropertyValueOf<HtmlSoleExactProperty<C>['value']>
      >
    : never;

type HtmlTextEncodeContextFor<C extends AnyBasePluginDefinition> = [
  HtmlSoleExactProperty<C>,
] extends [never]
  ? HtmlPropertiesEncodeContext<C, Text, HtmlOwnedPropertyMap<C>>
  : HtmlSoleExactProperty<C> extends SchemaProperty
    ? HtmlPropertyEncodeContext<
        C,
        Text,
        PropertyValueOf<HtmlSoleExactProperty<C>['value']>
      >
    : never;

type HtmlElementRule<C extends AnyBasePluginDefinition> = HtmlRuleBase &
  HtmlRuleDirections<
    HtmlDecodeContext<C>,
    HtmlElementDecodeResult<HtmlOwnedPropertyMap<C>>,
    HtmlElementEncodeContext<
      C,
      Element &
        Readonly<{ type: InferPluginDocumentType<C> }> &
        HtmlOwnedPropertyMap<C>
    >,
    HtmlNodeSpec
  > & {
    continuation?: never;
    createsElement?: never;
    unwrap?: never;
  };

type HtmlElementPropertyRule<C extends AnyBasePluginDefinition> = HtmlRuleBase &
  (HtmlElementPropertyPatchRule<C> | HtmlElementPropertyCreateRule<C>);

type HtmlElementPropertyPatchRule<C extends AnyBasePluginDefinition> =
  HtmlRuleBase &
    HtmlRuleDirections<
      HtmlDecodeContext<C>,
      HtmlPropertyDecode<C>,
      HtmlPropertyEncodeContextFor<C>,
      HtmlElementPatch
    > & {
      continuation?: never;
      createsElement?: never;
      unwrap?: never;
    };

export type HtmlElementPropertyCreateRule<C extends AnyBasePluginDefinition> =
  HtmlRuleBase &
    HtmlRuleDirections<
      HtmlDecodeContext<C>,
      HtmlElementDecodeResult<HtmlOwnedPropertyMap<C>>,
      HtmlElementEncodeContext<C, Element & HtmlOwnedPropertyMap<C>>,
      HtmlNodeSpec
    > & {
      /**
       * Optional element properties merged onto each non-nested trailing block
       * decoded after the created item's head block (applied wherever the
       * block's schema admits each returned property, overriding any existing
       * value on that block).
       */
      continuation?: (
        context: HtmlDecodeContext<C> &
          Readonly<{
            block: Readonly<Element>;
            properties: Readonly<Record<string, unknown>>;
          }>
      ) => Readonly<Record<string, unknown>> | undefined;
      /**
       * Matched content becomes the plugin's primary target, the schema's
       * default block when that is a target, carrying the decoded properties;
       * a matched element holding a leading block those properties apply to
       * carries them on that block instead, and any trailing non-nested blocks
       * receive the properties returned by `continuation`. Encoding writes the
       * output in place of the primary target's element and around the HTML of
       * every other target.
       */
      createsElement: true;
      /**
       * Optional filter over non-owned, schema-admitted element properties when
       * the matched element unwraps a non-text leading block that cannot carry
       * this rule's properties. Returning `undefined` keeps no extra
       * properties; omitting `unwrap` keeps all schema-admitted properties.
       */
      unwrap?: (
        context: HtmlDecodeContext<C> &
          Readonly<{
            block: Readonly<Element>;
            properties: Readonly<Record<string, unknown>>;
          }>
      ) => Readonly<Record<string, unknown>> | undefined;
    };

type HtmlTextPropertyRule<C extends AnyBasePluginDefinition> = HtmlRuleBase &
  HtmlRuleDirections<
    HtmlDecodeContext<C>,
    HtmlPropertyDecode<C>,
    HtmlTextEncodeContextFor<C>,
    HtmlWrapperSpec
  > & {
    continuation?: never;
    createsElement?: never;
    unwrap?: never;
  };

type HtmlForeignElementPropertyRule<C extends AnyBasePluginDefinition> =
  HtmlRuleBase &
    HtmlRuleDirections<
      HtmlDecodeContext<C>,
      HtmlPropertyDecode<C>,
      HtmlPropertyEncodeContextFor<C>,
      HtmlElementPatch
    > & {
      continuation?: never;
      createsElement?: never;
      unwrap?: never;
    };

export type HtmlSelfRule<C extends AnyBasePluginDefinition> =
  HtmlHasOnlyExactPropertyKeys<C> extends false
    ? never
    : [HtmlElementSchema<C>] extends [never]
      ? [HtmlContributionProperties<C>] extends [never]
        ? never
        : [Exclude<HtmlContributionProperties<C>, SchemaTextProperty>] extends [
              never,
            ]
          ? HtmlTextPropertyRule<C>
          : [
                Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
              ] extends [never]
            ? HtmlElementPropertyRule<C>
            : never
      : [
            Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
          ] extends [never]
        ? C extends Readonly<{
            schema: Readonly<{ element: unknown }>;
          }>
          ? HtmlElementRule<C>
          : HtmlElementPropertyRule<C>
        : never;

export type HtmlSelfNonCreatingRule<C extends AnyBasePluginDefinition> =
  HtmlHasOnlyExactPropertyKeys<C> extends false
    ? never
    : [HtmlElementSchema<C>] extends [never]
      ? [HtmlContributionProperties<C>] extends [never]
        ? never
        : [Exclude<HtmlContributionProperties<C>, SchemaTextProperty>] extends [
              never,
            ]
          ? HtmlTextPropertyRule<C>
          : [
                Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
              ] extends [never]
            ? HtmlElementPropertyPatchRule<C>
            : never
      : [
            Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
          ] extends [never]
        ? HtmlElementRule<C>
        : never;

export type HtmlForeignRule<C extends AnyBasePluginDefinition> =
  HtmlHasOnlyExactPropertyKeys<C> extends false
    ? never
    : [HtmlElementSchema<C>] extends [never]
      ? [HtmlContributionProperties<C>] extends [never]
        ? never
        : [Exclude<HtmlContributionProperties<C>, SchemaTextProperty>] extends [
              never,
            ]
          ? HtmlTextPropertyRule<C>
          : [
                Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
              ] extends [never]
            ? HtmlForeignElementPropertyRule<C>
            : never
      : [
            Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
          ] extends [never]
        ? HtmlElementRule<C>
        : never;

export type HtmlPrepareDocument<C extends AnyBasePluginDefinition> = Readonly<{
  prepareDocument?: (
    context: PluginFormatContext<C> &
      Readonly<{
        document: Document;
        report: (diagnostic: HtmlPrepareDiagnosticInput) => void;
      }>
  ) => void;
}>;

export type PluginHtmlMappingInput<
  C extends AnyBasePluginDefinition,
  TRule,
> = TRule & HtmlPrepareDocument<C>;
