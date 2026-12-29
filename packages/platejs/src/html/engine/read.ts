import type { Builder, Props } from './builder';

/** What content takes from the elements around it. A reader never edits one. */
export interface Scope {
  /** Whether spaces and line endings are content, as in `white-space: pre`. */
  readonly isRaw: boolean;
  readonly marks: Props;
}

/**
 * What an element does to the text around it. A block has lines of its own. A `cut` is
 * a block that stood in a line, such as an image. A void element hides what it holds.
 */
export type HtmlElementKind = 'block' | 'cut' | 'inline' | 'void';

/** What the elements mean to a reader. */
interface HtmlRules<S extends Scope> {
  readonly element: (element: Element, tag: string, scope: S) => void;
  readonly kindOf: (element: Element, tag: string) => HtmlElementKind;
}

/** Between items, rows and cells, spaces are layout, also under `white-space: pre`. */
export const GRID = /^(?:colgroup|ol|table|tbody|tfoot|thead|tr|ul)$/;

export const tagOf = (element: Element): string =>
  element.localName.toLowerCase();

/** Walks the content of an element, and gives its text to the builder. */
export const createWalker = <S extends Scope>(
  out: Builder,
  { element, kindOf }: HtmlRules<S>
) => {
  const known = new WeakMap<Element, HtmlElementKind>();
  /** What the content of an element does. Each one is asked once, so nesting is cheap. */
  const contentOf = (parent: Element): HtmlElementKind => {
    let found = known.get(parent);
    if (found) return found;
    found = 'inline';
    let kid = parent.firstElementChild;
    while (kid && found !== 'block') {
      const own = kindOf(kid, tagOf(kid));
      const kind = own === 'inline' ? contentOf(kid) : own;
      if (kind === 'block' || kind === 'cut') found = kind;
      kid = kid.nextElementSibling;
    }
    known.set(parent, found);
    return found;
  };
  const hasBlocks = (parent: Element): boolean =>
    contentOf(parent) !== 'inline';
  const walk = (parent: Element, scope: S, skipped?: Element): void => {
    const { isRaw, marks } = scope;
    let kid = parent.firstChild;
    while (kid) {
      const { nodeType, nodeValue } = kid;
      if (nodeType === 1 && kid !== skipped) {
        element(kid as Element, tagOf(kid as Element), scope);
      } else if (nodeType === 3 && nodeValue) {
        const isBlank = isRaw && !/[^ \t\r\n\f]/.test(nodeValue);
        if (isBlank && contentOf(parent) === 'block') {
          out.gap(nodeValue, marks);
        } else if (!isBlank || !GRID.test(tagOf(parent))) {
          out.text(nodeValue, marks, isRaw);
        }
      }
      kid = kid.nextSibling;
    }
  };
  return { hasBlocks, walk };
};
