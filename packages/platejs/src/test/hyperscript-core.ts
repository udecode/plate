import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Selection,
  type TextNode,
} from '../core';

/** Child index path locating a node in hyperscript test fixtures. */
export type TestPath = readonly number[];

/** Node path and text offset identifying a point in hyperscript test fixtures. */
export type TestPoint = Readonly<{
  offset: number;
  path: TestPath;
  root?: string;
}>;

/** Anchor and focus point pair used in hyperscript test fixtures. */
export type TestRange = Readonly<{
  anchor: TestPoint;
  focus: TestPoint;
}>;

/** Text selection shape created by hyperscript test cursor and selection tags. */
export type TestTextSelection = Readonly<{
  anchor: TestPoint;
  focus: TestPoint;
  kind: 'text';
  root?: string;
}>;

/** Attribute record passed to a hyperscript tag creator. */
export type HyperscriptAttributes = Record<string, unknown>;

/** Map of custom hyperscript tag names to node creator functions. */
export type HyperscriptCreators<T = unknown> = Record<
  string,
  (tagName: string, attributes: HyperscriptAttributes, children: unknown[]) => T
>;

/** Map of shorthand tag names to preset element attributes. */
export type HyperscriptShorthands = Record<string, HyperscriptAttributes>;

/** Editor value and optional selection built from hyperscript JSX. */
export interface HyperscriptEditorFixture {
  readonly children: NodeJSON[];
  readonly selection?: Selection | TestRange | TestTextSelection | null;
  readonly [key: string]: unknown;
}

class Token {}

class AnchorToken extends Token {
  offset?: number;
  path?: TestPath;

  constructor(props: HyperscriptAttributes = {}) {
    super();
    this.offset = typeof props.offset === 'number' ? props.offset : undefined;
    this.path = Array.isArray(props.path)
      ? (props.path as TestPath)
      : undefined;
  }
}

class FocusToken extends Token {
  offset?: number;
  path?: TestPath;

  constructor(props: HyperscriptAttributes = {}) {
    super();
    this.offset = typeof props.offset === 'number' ? props.offset : undefined;
    this.path = Array.isArray(props.path)
      ? (props.path as TestPath)
      : undefined;
  }
}

const ANCHOR_MAP = new WeakMap<object, [number, AnchorToken]>();
const FOCUS_MAP = new WeakMap<object, [number, FocusToken]>();
const STRINGS = new WeakSet<object>();

function sameMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter((k) => k !== 'text');
  const bKeys = Object.keys(b).filter((k) => k !== 'text');
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function resolveDescendants(children: readonly unknown[]): NodeJSON[] {
  const nodes: NodeJSON[] = [];

  const addChild = (child: unknown): void => {
    if (child == null || child === false || child === true) return;
    if (Array.isArray(child)) {
      for (const nested of child) addChild(nested);
      return;
    }

    let normalized: unknown = child;
    const prev = nodes.at(-1);

    if (typeof normalized === 'string' || typeof normalized === 'number') {
      const text: TextNode = { text: String(normalized) };
      STRINGS.add(text);
      normalized = text;
    }

    if (isTextNode(normalized)) {
      if (
        prev &&
        isTextNode(prev) &&
        STRINGS.has(prev) &&
        STRINGS.has(normalized) &&
        sameMarks(prev, normalized)
      ) {
        (prev as { text: string }).text += normalized.text;
      } else {
        nodes.push(normalized);
      }
    } else if (isElementNode(normalized)) {
      nodes.push(normalized);
    } else if (normalized instanceof Token) {
      let target = nodes.at(-1);
      if (!target || !isTextNode(target)) {
        addChild('');
        target = nodes.at(-1);
      }
      if (!target || !isTextNode(target)) {
        throw new Error('Expected a text node for the selection token');
      }
      if (normalized instanceof AnchorToken) {
        ANCHOR_MAP.set(target, [target.text.length, normalized]);
      } else if (normalized instanceof FocusToken) {
        FOCUS_MAP.set(target, [target.text.length, normalized]);
      }
    } else {
      throw new Error(
        `Unexpected hyperscript child object: ${JSON.stringify(normalized)}`
      );
    }
  };

  addChild(children);
  return nodes;
}

function walkTextNodes(
  nodes: readonly NodeJSON[],
  prefix: number[],
  visit: (node: TextNode, path: TestPath) => void
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    const path = [...prefix, i];
    if (isTextNode(child)) {
      visit(child, path);
    } else if (isElementNode(child)) {
      walkTextNodes(child.children, path, visit);
    }
  }
}

/** Creates a hyperscript anchor point marker token. */
export function createAnchor(
  _tagName: string,
  attributes: HyperscriptAttributes,
  _children: unknown[]
): AnchorToken {
  return new AnchorToken(attributes);
}

/** Creates a hyperscript focus point marker token. */
export function createFocus(
  _tagName: string,
  attributes: HyperscriptAttributes,
  _children: unknown[]
): FocusToken {
  return new FocusToken(attributes);
}

/** Creates a collapsed hyperscript cursor token pair. */
export function createCursor(
  _tagName: string,
  attributes: HyperscriptAttributes,
  _children: unknown[]
): Token[] {
  return [new AnchorToken(attributes), new FocusToken(attributes)];
}

/** Builds a text selection from anchor and focus hyperscript tokens. */
export function createSelection(
  _tagName: string,
  attributes: HyperscriptAttributes,
  children: unknown[]
): TestTextSelection {
  const flat = children.flat(Number.POSITIVE_INFINITY);
  const anchor = flat.find((c): c is AnchorToken => c instanceof AnchorToken);
  const focus = flat.find((c): c is FocusToken => c instanceof FocusToken);

  if (!anchor || anchor.offset == null || anchor.path == null) {
    throw new Error(
      'The <selection> hyperscript tag must have an <anchor> tag as a child with `path` and `offset` attributes defined.'
    );
  }
  if (!focus || focus.offset == null || focus.path == null) {
    throw new Error(
      'The <selection> hyperscript tag must have a <focus> tag as a child with `path` and `offset` attributes defined.'
    );
  }

  return {
    ...attributes,
    anchor: { offset: anchor.offset, path: anchor.path },
    focus: { offset: focus.offset, path: focus.path },
    kind: 'text',
  };
}

/** Creates a text node from hyperscript attributes and children. */
export function createText(
  _tagName: string,
  attributes: HyperscriptAttributes,
  children: unknown[]
): TextNode {
  const nodes = resolveDescendants(children);
  if (nodes.length > 1) {
    throw new Error(
      "The <text> hyperscript tag must only contain a single node's worth of children."
    );
  }
  let node = nodes[0];
  if (node == null) {
    node = { text: '' };
  }
  if (!isTextNode(node)) {
    throw new Error(
      'The <text> hyperscript tag can only contain text content as children.'
    );
  }
  STRINGS.delete(node);
  return Object.assign(node, attributes);
}

/** Creates an element node from hyperscript attributes and children. */
export function createElement(
  _tagName: string,
  attributes: HyperscriptAttributes,
  children: unknown[]
): ElementNode {
  const resolved = resolveDescendants(children);
  return {
    ...attributes,
    children: resolved.length > 0 ? resolved : [{ text: '' }],
  } as unknown as ElementNode;
}

/** Resolves hyperscript children into a flat descendant fragment array. */
export function createFragment(
  _tagName: string,
  _attributes: HyperscriptAttributes,
  children: unknown[]
): NodeJSON[] {
  return resolveDescendants(children);
}

function isTestPoint(value: unknown): value is TestPoint {
  return (
    typeof value === 'object' &&
    value !== null &&
    'offset' in value &&
    'path' in value &&
    Array.isArray((value as { path?: unknown }).path)
  );
}

function isTextSelectionObj(value: unknown): value is TestTextSelection {
  return (
    typeof value === 'object' &&
    value !== null &&
    'anchor' in value &&
    'focus' in value &&
    isTestPoint((value as { anchor?: unknown }).anchor) &&
    isTestPoint((value as { focus?: unknown }).focus) &&
    (!('kind' in value) || (value as { kind?: unknown }).kind === 'text')
  );
}

/** Builds an editor fixture with children and resolved selection from hyperscript. */
export function createEditorFixture(
  _tagName: string,
  attributes: HyperscriptAttributes,
  children: unknown[]
): HyperscriptEditorFixture {
  const otherChildren: unknown[] = [];
  let selectionChild: TestTextSelection | undefined;

  for (const child of children.flat(Number.POSITIVE_INFINITY)) {
    if (isTextSelectionObj(child)) {
      selectionChild = {
        anchor: child.anchor,
        focus: child.focus,
        kind: 'text',
      };
    } else {
      otherChildren.push(child);
    }
  }

  const descendants = resolveDescendants(otherChildren);
  let anchorPt: TestPoint | undefined;
  let focusPt: TestPoint | undefined;

  walkTextNodes(descendants, [], (node, path) => {
    const a = ANCHOR_MAP.get(node);
    const f = FOCUS_MAP.get(node);
    if (a) anchorPt = { offset: a[0], path };
    if (f) focusPt = { offset: f[0], path };
  });

  if (anchorPt && !focusPt) {
    throw new Error(
      'Hyperscript ranges must have both `<anchor />` and `<focus />` defined if one is defined.'
    );
  }
  if (!anchorPt && focusPt) {
    throw new Error(
      'Hyperscript ranges must have both `<anchor />` and `<focus />` defined if one is defined.'
    );
  }

  const attrSelection =
    'selection' in attributes
      ? (attributes.selection as
          | Selection
          | TestRange
          | TestTextSelection
          | null
          | undefined)
      : undefined;

  const selection: Selection | TestRange | TestTextSelection | null =
    selectionChild ??
    (anchorPt && focusPt
      ? { anchor: anchorPt, focus: focusPt, kind: 'text' }
      : (attrSelection ?? null));

  return {
    ...attributes,
    children:
      descendants.length > 0
        ? descendants
        : [{ children: [{ text: '' }], type: 'paragraph' }],
    selection,
  };
}

const DEFAULT_CREATORS: HyperscriptCreators = {
  anchor: createAnchor,
  cursor: createCursor,
  editor: createEditorFixture,
  element: createElement,
  focus: createFocus,
  fragment: createFragment,
  htext: createText,
  selection: createSelection,
  text: createText,
};

function stripJsxDevAttrs(attrs: object): HyperscriptAttributes {
  const out = Object.fromEntries(Object.entries(attrs));
  delete out.__self;
  delete out.__source;
  return out;
}

/** Creates a JSX hyperscript factory with optional custom creators and element shorthands. */
export function createHyperscript<
  const TCreators extends HyperscriptCreators = Record<string, never>,
  const TElements extends HyperscriptShorthands = Record<string, never>,
>(
  config: {
    readonly creators?: TCreators;
    readonly elements?: TElements;
  } = {}
) {
  const elementCreators: HyperscriptCreators<ElementNode> = {};
  if (config.elements) {
    for (const [tagName, preset] of Object.entries(config.elements)) {
      elementCreators[tagName] = (_tag, attrs, children) =>
        createElement('element', { ...preset, ...attrs }, children);
    }
  }

  const creators: HyperscriptCreators = Object.assign(
    {},
    DEFAULT_CREATORS,
    elementCreators,
    config.creators
  );

  function customH(
    tag: 'editor',
    props?: Readonly<Record<string, unknown>> | null,
    ...children: unknown[]
  ): HyperscriptEditorFixture;
  function customH(
    tag: 'fragment',
    props?: Readonly<Record<string, unknown>> | null,
    ...children: unknown[]
  ): NodeJSON[];
  function customH(
    tag: 'htext' | 'text',
    props?: Readonly<Record<string, unknown>> | null,
    ...children: unknown[]
  ): TextNode;
  function customH(
    tag: string,
    props?: Readonly<Record<string, unknown>> | null,
    ...children: unknown[]
  ): unknown;
  function customH(
    tag: string,
    props: unknown = null,
    ...children: unknown[]
  ): unknown {
    let normalizedAttrs: HyperscriptAttributes = {};
    let normalizedChildren = children;

    if (props != null) {
      if (typeof props !== 'object') {
        normalizedChildren = [props, ...normalizedChildren];
      } else {
        normalizedAttrs = stripJsxDevAttrs(props);
      }
    }

    normalizedChildren = normalizedChildren
      .filter((c) => c != null && c !== false)
      .flat();

    const creator = creators[tag];
    if (creator) {
      return creator(tag, normalizedAttrs, normalizedChildren);
    }
    return createElement(
      'element',
      { type: tag, ...normalizedAttrs },
      normalizedChildren
    );
  }

  return customH;
}
