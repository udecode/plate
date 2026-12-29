import { isSafeObjectKey } from '../core/clone';
import { getOrInit, isPlainObj, isString } from '../core/plugin-utils';
import { isUnsafeStyleAttr } from './core-html';
import { GRID, tagOf } from './engine/read';
import { words } from './html-scan';

export type Css = Readonly<Record<string, string>>;

/** Something in the source that the document cannot hold, as a codec reports it. */
export type HtmlCodecLoss = Readonly<{
  action?: 'dropped' | 'replaced' | 'unwrapped';
  kind: 'attribute' | 'element' | 'style';
  message: string;
}>;

/** What a codec gets to change a page before its elements are read. */
export interface HtmlDocumentContext {
  readonly document: Document;
  /** Whether the editor has a plugin, an element type or a mark with this name. */
  readonly has: (key: string) => boolean;
  /** Reports a loss with the place of the element that it is about. */
  readonly report: (
    loss: HtmlCodecLoss & Readonly<{ element?: Element }>
  ) => void;
}

/** Descriptor for matching and decoding/encoding an HTML element or mark codec. */
export interface HtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly encode?: (ctx: Record<string, unknown>) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly prepareDocument?: (context: HtmlDocumentContext) => void;
  readonly serialize?: (node: unknown, ctx?: unknown) => unknown;
  readonly tag?: string;
}

/** Tags that a browser gives lines of their own. All others stand in a line. */
export const BLOCK_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'address article aside blockquote body dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr legend li listing main menu nav ol p plaintext pre search section summary ul xmp'
  );
/** Block tags that say nothing by themselves. Those of a table show up without the plugin. */
export const PLAIN_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'caption center col colgroup dir html optgroup option table tbody td tfoot th thead tr'
  );
export const HEADING = /^h[1-6]$/;
/** The marks that tags stand for. */
export const MARK_TAGS: ReadonlyMap<string, string> = new Map([
  ['b', 'bold'],
  ['code', 'code'],
  ['del', 'strikethrough'],
  ['em', 'italic'],
  ['i', 'italic'],
  ['kbd', 'kbd'],
  ['mark', 'highlight'],
  ['s', 'strikethrough'],
  ['strike', 'strikethrough'],
  ['strong', 'bold'],
  ['u', 'underline'],
]);
const NO_CSS: Css = {};
/** The color of a `background`, which may go on with an image, a place and a size. */
const BACKGROUND = /^(?:#[\da-f]+|[a-z]+(?:\([^()]*\))?)(?=\s|$)/i;

export const isInlineTag = (tag: string): boolean =>
  !BLOCK_TAGS.has(tag) && !PLAIN_TAGS.has(tag);
export const childOf = (parent: Element, tag: string): Element | undefined => {
  let kid = parent.firstElementChild;
  while (kid && tagOf(kid) !== tag) kid = kid.nextElementSibling;
  return kid ?? undefined;
};

/** Parses a sanitized CSS inline style attribute into a lowercase property map. */
export function parseStyleDeclarations(
  style: string | undefined
): Record<string, string> {
  const map: Record<string, string> = {};
  if (!style) return map;
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (
      prop &&
      val &&
      isSafeObjectKey(prop) &&
      !isUnsafeStyleAttr(`${prop}: ${val}`)
    ) {
      map[prop] = val.replace(/\s*!important$/i, '');
    }
  }
  return map;
}

/** Whether an element shows a block of code, by its tag, its class or its font. */
export const isCodeElement = (
  element: Element,
  css: Css = parseStyleDeclarations(element.getAttribute('style') ?? undefined)
): boolean => {
  const tag = tagOf(element);
  const names = element.getAttribute('class') ?? '';
  return (
    tag === 'pre' ||
    (tag === 'p' &&
      (/(?:^|\s)SourceCode(?:\s|$)/i.test(names) ||
        /consolas/i.test(css['font-family'] ?? '')))
  );
};

/** Whether the styles of an element make content of its spaces. */
export const isRawSpace = (css: Css, outer: boolean): boolean => {
  const space = css['white-space-collapse'] ?? css['white-space'];
  return space ? /^(?:break-spaces|pre)/i.test(space) : outer;
};

/** Reads the styles of elements, with the color of a background under one name. */
export const createStyleReader = (): ((element: Element) => Css) => {
  const known = new Map<string, Css>();
  return (element) => {
    const style = element.getAttribute('style');
    if (!style) return NO_CSS;
    return getOrInit(known, style, () => {
      const css = parseStyleDeclarations(style);
      const color = BACKGROUND.exec(css.background ?? '')?.[0];
      return color && !css['background-color']
        ? { ...css, 'background-color': color }
        : css;
    });
  };
};

/** The text of code, with a line for each block in it and a tab between cells. */
export const codeTextOf = (element: Element): string => {
  const parts: string[] = [];
  const isAtStart = () => parts.at(-1)?.endsWith('\n') ?? true;
  const read = (parent: Element) => {
    const isGrid = GRID.test(tagOf(parent));
    for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
      const text = kid.nodeType === 3 && kid.nodeValue;
      if (text && !(isGrid && !text.trim())) parts.push(text);
      if (kid.nodeType !== 1) continue;
      const tag = tagOf(kid as Element);
      if (tag === 'select' || tag === 'button') continue;
      if (tag === 'br') parts.push('\n');
      const isCell = tag === 'td' || tag === 'th';
      const isLine = !isCell && !isInlineTag(tag);
      if ((isCell || isLine) && !isAtStart()) parts.push(isCell ? '\t' : '\n');
      read(kid as Element);
      if (isLine && kid.nextSibling && !isAtStart()) parts.push('\n');
    }
  };
  read(element);
  return parts.join('').replace(/\r\n?/g, '\n');
};

/** What a rule may ask of an element. */
interface HtmlFacts {
  readonly css: () => Css;
  readonly get: (attribute: string) => string | null | undefined;
}

/** One entry of a codec's `match`, ready to ask elements. */
export interface HtmlMatcher {
  readonly asksStyle: boolean;
  /** Whether an element with one of the tags matches. */
  readonly matches: (facts: HtmlFacts) => boolean;
  /** The tags that it takes, or `null` for any. */
  readonly tags: readonly string[] | null;
}

const toTags = (given: unknown): string[] | null =>
  isString(given)
    ? [given.toLowerCase()]
    : Array.isArray(given)
      ? given.filter(isString).map((tag) => tag.toLowerCase())
      : null;

const toTest = (
  expected: unknown,
  isStyle: boolean
): ((value: string | null | undefined) => boolean) | null => {
  if (typeof expected === 'boolean') {
    return (value) => (value != null) === expected;
  }
  if (isStyle && expected === '*') return (value) => value != null;
  if (isString(expected)) return (value) => value === expected;
  if (expected instanceof RegExp) {
    return (value) => value != null && value.search(expected) !== -1;
  }
  return Array.isArray(expected) && !isStyle
    ? (value) => value != null && expected.includes(value)
    : null;
};

export const compileHtmlRule = (
  rule: Readonly<Record<string, unknown>>
): HtmlMatcher => {
  const { attributes, classes, className } = rule;
  const styles = rule.styles ?? rule.style;
  const tests: Array<HtmlMatcher['matches']> = [];
  const [first, ...others] = [rule.tag, rule.tags, rule.nodeNames].flatMap(
    (given) => {
      const own = toTags(given);
      return own ? [own] : [];
    }
  );
  const tags =
    first?.filter((tag) => others.every((own) => own.includes(tag))) ?? null;
  for (const [name, expected] of Object.entries(
    isPlainObj(attributes) ? attributes : {}
  )) {
    const key = name.toLowerCase();
    const test = toTest(expected, false);
    if (test) tests.push(({ get }) => test(get(key)));
  }
  for (const [name, expected] of Object.entries(
    isPlainObj(styles) ? styles : {}
  )) {
    const key = name.replace(/[A-Z]/g, (letter) => `-${letter}`).toLowerCase();
    const test = toTest(expected, true);
    if (!test) continue;
    tests.push(({ css }) => {
      const own = css();
      return test(Object.hasOwn(own, key) ? own[key] : null);
    });
  }
  const names = [className, ...(Array.isArray(classes) ? classes : [])].filter(
    (name): name is string => isString(name) && name !== ''
  );
  if (names.length) {
    tests.push(({ get }) => {
      const own = get('class')?.split(/\s+/) ?? [];
      return names.every((name) => own.includes(name));
    });
  }
  return {
    asksStyle: isPlainObj(styles),
    matches: (facts) => tests.every((test) => test(facts)),
    tags,
  };
};

/** Whether one of a codec's rules takes an element. */
export const matchesHtml = (
  match: readonly HtmlMatcher[],
  tag: string,
  facts: HtmlFacts
): boolean =>
  match.some(
    ({ matches, tags }) => (tags?.includes(tag) ?? true) && matches(facts)
  );

/** An element as codecs read it: attributes as a record, and its own style parsed. */
export const elementView = (element: Element): Element =>
  new Proxy(element, {
    get(target, name) {
      if (name === 'children') return Array.from(target.children, elementView);
      if (name === 'attributes') {
        return Object.fromEntries(
          Array.from(target.attributes, (attribute) => [
            attribute.name.toLowerCase(),
            attribute.value,
          ])
        );
      }
      if (name === 'style') {
        const css = parseStyleDeclarations(
          target.getAttribute('style') ?? undefined
        );
        const style: Record<string, unknown> = {
          getPropertyValue: (key: string) => css[key.toLowerCase()] ?? '',
        };
        for (const [key, value] of Object.entries(css)) {
          style[key] = value;
          style[
            key.replace(/-([a-z])/g, (_, letter: string) =>
              letter.toUpperCase()
            )
          ] = value;
        }
        return style;
      }
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
