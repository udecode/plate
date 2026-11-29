import type { HtmlMappingDiagnosticInput } from './PluginFormatContext';

/** Single string or list of string values matched in an HTML matcher. */
export type HtmlMatchValue = string | readonly string[];

type HtmlMatcherFields = {
  attributes?: Readonly<Record<string, true | HtmlMatchValue>>;
  className?: string;
  style?: Readonly<Record<string, HtmlMatchValue>>;
  tag?: HtmlMatchValue;
};

/** Selector matching an HTML element by tag, class name, attribute, or style. */
export type HtmlMatcher = Readonly<
  | (HtmlMatcherFields & {
      attributes: NonNullable<HtmlMatcherFields['attributes']>;
    })
  | (HtmlMatcherFields & { className: string })
  | (HtmlMatcherFields & { style: NonNullable<HtmlMatcherFields['style']> })
  | (HtmlMatcherFields & { tag: HtmlMatchValue })
>;

/** Map of serialized HTML attribute values. */
export type HtmlAttributes = Readonly<
  Record<string, boolean | number | string | null | undefined>
>;

/** Attribute and inline style patch applied to a serialized HTML element. */
export type HtmlElementPatch = Readonly<{
  attributes?: HtmlAttributes;
  children?: never;
  style?: Readonly<Record<string, number | string | null | undefined>>;
  tag?: never;
}>;

/** Placeholder token marking where child or content-root HTML renders. */
export type HtmlContentToken = Readonly<{
  readonly __htmlContentToken: true;
}>;

/** Inline wrapper element serialized around a text mark. */
export type HtmlWrapperSpec = Readonly<{
  attributes?: HtmlAttributes;
  style?: Readonly<Record<string, number | string | null | undefined>>;
  tag: string;
}>;

/** Declarative HTML element tree returned by an element HTML encoder. */
export type HtmlNodeSpec = Readonly<{
  attributes?: HtmlAttributes;
  children?:
    | HtmlContentToken
    | ReadonlyArray<
        HtmlContentToken | HtmlNodeSpec | Readonly<{ text: string }>
      >;
  patchTarget?: true;
  style?: Readonly<Record<string, number | string | null | undefined>>;
  tag: string;
}>;

/** Diagnostic reported by an HTML `prepareDocument` hook. */
export type HtmlPrepareDiagnosticInput = HtmlMappingDiagnosticInput &
  Readonly<{
    /**
     * The element the loss is about. Each element reports its own diagnostic,
     * so two dropped elements with the same message stay two. While the
     * parsed HTML still holds the element, the diagnostic names its place
     * there, so report a loss before removing its element.
     */
    element?: globalThis.Element;
  }>;
