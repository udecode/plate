/** Attribute value allowed in a declarative DOM element or leaf spec. */
export type DOMSpecAttributeValue =
  | boolean
  | number
  | string
  | null
  | undefined;

/** Declarative wrapper element descriptor emitted inside a `DOMElementSpec` wrapper chain. */
export type DOMWrapperSpec = Readonly<{
  /** Plain HTML/ARIA/data attributes applied to the wrapper element. */
  attrs?: Readonly<Record<string, DOMSpecAttributeValue>>;
  /** CSS class string applied to the wrapper element. */
  className?: string;
  /** Inline CSS style properties applied to the wrapper element. */
  style?: Readonly<Record<string, string | number | undefined>>;
  /** Lowercase HTML tag name for the wrapper element. */
  tag: string;
}>;

/** Declarative native DOM template for an element node. */
export type DOMElementSpec = Readonly<{
  /** Plain HTML/ARIA/data attributes applied to the outer element host. */
  attrs?: Readonly<Record<string, DOMSpecAttributeValue>>;
  /** CSS class string applied to the outer element host. */
  className?: string;
  /** Inline CSS style properties applied to the outer element host. */
  style?: Readonly<Record<string, string | number | undefined>>;
  /** Lowercase HTML tag name for the outer element host. */
  tag: string;
  /** Optional nested wrapper elements rendered between the outer element host and its children. */
  wrappers?: readonly DOMWrapperSpec[];
}>;

/** Declarative tag wrapper descriptor inside a `DOMLeafSpec`. */
export type DOMLeafTagSpec =
  | string
  | Readonly<{
      /** Plain HTML/ARIA/data attributes applied to the leaf tag wrapper. */
      attrs?: Readonly<Record<string, DOMSpecAttributeValue>>;
      /** CSS class string applied to the leaf tag wrapper. */
      className?: string;
      /** Inline CSS style properties applied to the leaf tag wrapper. */
      style?: Readonly<Record<string, string | number | undefined>>;
      /** Lowercase HTML tag name for the leaf tag wrapper. */
      tag: string;
    }>;

/** Declarative native DOM template for a text leaf and its active marks. */
export type DOMLeafSpec = Readonly<{
  /** Plain HTML/ARIA/data attributes applied to the outer leaf host `<span>`. */
  attrs?: Readonly<Record<string, DOMSpecAttributeValue>>;
  /** CSS class string applied to the outer leaf host `<span>`. */
  className?: string;
  /** Inline CSS style properties applied to the outer leaf host `<span>`. */
  style?: Readonly<Record<string, string | number | undefined>>;
  /** Ordered wrapper tags applied inside the leaf host around the text node. */
  tags: readonly DOMLeafTagSpec[];
}>;
