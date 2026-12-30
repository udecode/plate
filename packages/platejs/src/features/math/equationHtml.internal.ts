import {
  type DataTransferFormat,
  facet,
  formatFacet,
  isElementNode,
  type NodeJSON,
  sliceOf,
} from '../../core';
import { escapeHtmlAttr, escapeHtmlText } from '../../core/render-values';
import {
  type HtmlCodecLoss,
  type HtmlDocumentContext,
  isCodeElement,
  isInlineTag,
  parseLightHtml,
  tagOf,
} from '../../html/engine/read';
import { type MathmlTex, rebuildTexFromMathml } from './mathmlTex.internal';

const CARRIER = 'data-editor-html-equation';
const LATEX = `${CARRIER}-latex`;
const HEADING = /^h[1-6]$/;
/** Elements with content of their own. Display math in the first line of an item stays in it. */
const CONTAINER =
  /^(?:blockquote|d[dlt]|fig(?:caption|ure)|li|[ou]l|t(?:able|body|d|foot|h|head|r))$/;
/** The type that stands for each element that is content without any text. */
const MEDIA: ReadonlyMap<string, string> = new Map([
  ['audio', 'audio'],
  ['canvas', ''],
  ['iframe', 'mediaEmbed'],
  ['img', 'image'],
  ['video', 'video'],
]);

const isElement = (node: Node | null): node is Element => node?.nodeType === 1;
const isBlankText = (node: Node): boolean =>
  node.nodeType === 3 && !/[^\t\n\f\r ]/.test(node.nodeValue ?? '');
const isMath = (element: Element): boolean => tagOf(element) === 'math';
const isBlock = (element: Element): boolean =>
  element.getAttribute(CARRIER) === 'block' ||
  (isMath(element) && element.getAttribute('display') === 'block');
const hasClass = (element: Element, name: string): boolean =>
  element.getAttribute('class')?.split(/\s+/).includes(name) ?? false;
const kidsOf = (parent: Node): Node[] => {
  const kids: Node[] = [];
  for (let kid = parent.firstChild; kid; kid = kid.nextSibling) kids.push(kid);
  return kids;
};
const holdsOnly = (parent: Element, keeps: (node: Node) => boolean): boolean =>
  kidsOf(parent).every((node) => keeps(node) || isBlankText(node));
const outerOf = (
  element: Element,
  test: (outer: Element) => boolean
): Element | null => {
  let outer = element.parentElement;
  while (outer && !test(outer)) outer = outer.parentElement;
  return outer;
};

/** The TeX that a formula brings along: Plate's own, an annotation, or that of MediaWiki. */
const givenTexOf = (element: Element): string | undefined => {
  const latex = element.getAttribute(LATEX);
  if (latex !== null) return latex;
  if (isMath(element)) {
    const annotation = Array.from(
      element.querySelectorAll('annotation[encoding="application/x-tex"]')
    ).find((own) => outerOf(own, isMath) === element);
    if (annotation) return annotation.textContent ?? '';
  }
  const kinds = element.getAttribute('typeof')?.split(/\s+/);
  if (!kinds?.includes('mw:Extension/math')) return undefined;
  try {
    const data = JSON.parse(element.getAttribute('data-mw') ?? '');
    const tex: unknown = data?.body?.extsrc;
    return typeof tex === 'string' ? tex : undefined;
  } catch {
    return undefined;
  }
};

/** The formula in KaTeX's usual output, which is its MathML beside its drawn glyphs. */
const katexMathOf = (katex: Element): Element | undefined => {
  const [math, second] = Array.from(katex.querySelectorAll('math'));
  const mathml = math?.parentElement;
  const isUsual =
    mathml &&
    !second &&
    mathml.parentElement === katex &&
    hasClass(mathml, 'katex-mathml') &&
    holdsOnly(mathml, (node) => node === math) &&
    holdsOnly(
      katex,
      (node) =>
        node === mathml || (isElement(node) && hasClass(node, 'katex-html'))
    );
  return isUsual ? math : undefined;
};
/** The element around each formula of KaTeX that shows only that formula. */
const readKatex = (body: Element): Map<Element, Element> => {
  const found = new Map<Element, Element>();
  for (const katex of Array.from(body.querySelectorAll('span.katex'))) {
    const math = givenTexOf(katex) === undefined && katexMathOf(katex);
    if (!math) continue;
    const display = katex.parentElement;
    const isDisplay =
      display &&
      hasClass(display, 'katex-display') &&
      holdsOnly(display, (node) => node === katex);
    found.set(math, isDisplay ? display : katex);
  }
  return found;
};

/**
 * Finds formulas that also stand beside their own letters. MathJax 2 writes those as
 * text in a hidden element, so a formula made of the MathML would paste twice.
 */
const createLetterCheck = (body: Element) => {
  const blanks = new Map<Node, boolean>();
  const isBlank = (node: Node): boolean => {
    let known = blanks.get(node);
    if (known === undefined) {
      known = isElement(node) ? kidsOf(node).every(isBlank) : isBlankText(node);
      blanks.set(node, known);
    }
    return known;
  };
  const shown = new Map<Element, readonly Node[]>();
  /** The first children that show something. Three are enough to know that two are others. */
  const shownIn = (parent: Element): readonly Node[] => {
    let known = shown.get(parent);
    if (!known) {
      const kids: Node[] = [];
      let kid = parent.firstChild;
      while (kid && kids.length < 3) {
        if (!isBlank(kid)) kids.push(kid);
        kid = kid.nextSibling;
      }
      known = kids;
      shown.set(parent, known);
    }
    return known;
  };
  return (math: Element): boolean => {
    let inner = math;
    for (let outer = math.parentElement; outer && inner !== body;) {
      const here = inner;
      const [other, second] = shownIn(outer).filter((node) => node !== here);
      if (second) return false;
      if (other) {
        return isElement(other) && other.getAttribute('aria-hidden') === 'true';
      }
      inner = outer;
      outer = outer.parentElement;
    }
    return false;
  };
};

/** The display math in the first line of a list item, which holds the item's marker. */
const readFirstLine = (
  item: Element,
  has: HtmlDocumentContext['has']
): ReadonlySet<Element> => {
  const found = new Set<Element>();
  let hasContent = false;
  let isOver = false;
  /** Takes what a reader sees, unless the line in front of it is over. */
  const see = (): boolean => {
    hasContent = true;
    return !isOver;
  };
  const endLine = () => {
    isOver ||= hasContent;
  };
  const read = (parent: Element): boolean => {
    for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
      if (!isElement(kid)) {
        if (kid.nodeValue?.trim() && !see()) return false;
        continue;
      }
      if (kid.hasAttribute('data-editor-spacer')) continue;
      const tag = tagOf(kid);
      const media = MEDIA.get(tag);
      if (tag === 'math') {
        if (!see()) return false;
        found.add(kid);
      } else if (tag === 'br') {
        const isHint = hasClass(kid, 'Apple-interchange-newline');
        if (!isHint && !see()) return false;
      } else if (media !== undefined || tag === 'hr' || isBlock(kid)) {
        const isOwnBlock = media === undefined || has(media);
        if (isOwnBlock) endLine();
        if (!see()) return false;
        if (isOwnBlock) endLine();
      } else if (isInlineTag(tag)) {
        if (!read(kid)) return false;
      } else {
        endLine();
        if (!read(kid)) return false;
        endLine();
      }
    }
    return true;
  };
  read(item);
  return found;
};

/** The text that a browser draws for a node of MathML. */
const drawnTextOf = (node: Node): string => {
  if (!isElement(node)) return node.nodeValue ?? '';
  const first = node.firstElementChild;
  if (first && /^(?:maction|semantics)$/.test(tagOf(node))) {
    return drawnTextOf(first);
  }
  return kidsOf(node)
    .filter((kid) => !first || !isBlankText(kid))
    .map(drawnTextOf)
    .join('');
};

const listOf = (
  items: readonly string[],
  last: string,
  separator = ','
): string => {
  if (items.length < 2) return items.join('');
  const isShort = separator === ',';
  const lead = items.slice(0, -1).join(`${separator} `);
  return `${lead}${isShort ? '' : separator} ${last} ${items.at(-1)}`;
};
const rebuildLoss = (
  rebuilt: Exclude<MathmlTex, { kind: 'refused' }>
): HtmlCodecLoss | null => {
  const { picks } = rebuilt;
  const lost = rebuilt.kind === 'approximate' ? rebuilt.lost : null;
  if (!lost && !picks.length) return null;
  const choices = picks.map(
    ({ name, others }) => `${name} over ${listOf(others, 'or')}`
  );
  const parts = [
    ...(lost ? [`without its ${listOf(lost, 'and')}`] : []),
    ...(picks.length ? [`and picked ${listOf(choices, 'and', ';')}`] : []),
  ];
  return {
    action: 'replaced',
    kind: lost ? 'style' : 'attribute',
    message: `Plate HTML decode rebuilt the TeX of <math> from its MathML ${parts.join(', ')}.`,
  };
};

/**
 * Gives each formula of a page its TeX, so that the equation codecs only read an
 * attribute. Drawn copies of a formula go, and so do formulas without any TeX.
 */
export const prepareEquationHtml = ({
  document,
  has,
  report,
}: HtmlDocumentContext): void => {
  const { body } = document;
  const formulas = Array.from(body.querySelectorAll(`math, [${CARRIER}]`));
  if (!formulas.length) return;
  const hasBlock = has('equation');
  const hasInline = has('inlineEquation');
  const katex = readKatex(body);
  const standsBesideLetters = createLetterCheck(body);
  const firstLines = new Map<Element, ReadonlySet<Element>>();
  const isInFirstLine = (math: Element): boolean => {
    const item = outerOf(math, (outer) => CONTAINER.test(tagOf(outer)));
    if (!item || tagOf(item) !== 'li') return false;
    let line = firstLines.get(item);
    if (!line) {
      line = readFirstLine(item, has);
      firstLines.set(item, line);
    }
    return line.has(math);
  };
  const isCode = (element: Element): boolean =>
    has('codeBlock') && isCodeElement(element);

  const code = new Set<Element>();
  const dropped = new Set<Element>();
  const kept = new Set<Element>();
  const links = new Set<Element>();
  for (const element of formulas) {
    if (outerOf(element, (outer) => kept.has(outer) || dropped.has(outer))) {
      continue;
    }
    const isFormula = isMath(element);
    if (
      isFormula &&
      element.getAttribute('display') === 'block' &&
      (!hasBlock ||
        outerOf(element, (outer) => HEADING.test(tagOf(outer))) ||
        isInFirstLine(element))
    ) {
      element.removeAttribute('display');
    }
    const isTaken = hasInline || (hasBlock && isBlock(element));
    let reason = isTaken
      ? 'which holds no TeX source'
      : 'which has no equation plugin to take it';
    let tex = isTaken ? givenTexOf(element) : undefined;
    let loss: HtmlCodecLoss | null = null;
    if (
      isFormula &&
      isTaken &&
      tex === undefined &&
      (katex.has(element) || !standsBesideLetters(element))
    ) {
      const rebuilt = rebuildTexFromMathml(
        element,
        isBlock(element) ? 'block' : 'inline'
      );
      if (rebuilt.kind === 'refused') {
        reason = `whose <${rebuilt.element.localName}> has no TeX form`;
      } else {
        ({ tex } = rebuilt);
        loss = rebuildLoss(rebuilt);
      }
    }
    if (tex === undefined) {
      if (!isFormula) continue;
      report({
        action: 'dropped',
        element,
        kind: 'element',
        message: `Plate HTML decode dropped <math>, ${reason}.`,
      });
      dropped.add(element);
      continue;
    }
    kept.add(element);
    if (isFormula && outerOf(element, isCode)) {
      report({
        action: 'replaced',
        element,
        kind: 'element',
        message:
          'Plate HTML decode kept only the drawn text of <math> in a code block.',
      });
      code.add(element);
      continue;
    }
    element.setAttribute(LATEX, tex);
    if (loss) report({ ...loss, element });
    const link =
      has('link') &&
      outerOf(element, (outer) => tagOf(outer) === 'a' && !links.has(outer));
    if (link && link.getAttribute('href')) {
      report({
        action: 'unwrapped',
        element: link,
        kind: 'attribute',
        message:
          'Plate HTML decode removed the link around an equation, because a link holds only text.',
      });
      links.add(link);
    }
  }
  for (const [math, around] of katex) {
    if (kept.has(math)) around.replaceWith(math);
  }
  for (const math of code) {
    math.replaceWith(document.createTextNode(drawnTextOf(math)));
  }
  for (const math of dropped) math.remove();
  for (const link of links) link.replaceWith(...kidsOf(link));
};

/** Reads an equation from the element that holds its TeX. */
export const decodeEquationHtml = ({
  element,
  preserve,
}: Readonly<{
  element: Pick<Element, 'getAttribute'>;
  preserve: (...attributes: readonly string[]) => void;
}>) => {
  const latex = element.getAttribute(LATEX);
  if (latex === null) return undefined;
  preserve(CARRIER, LATEX);
  return { children: [{ text: '' }], latex };
};

const hasEquation = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some(
    (node) =>
      isElementNode(node) &&
      (/^(?:equation|inlineEquation)$/.test(node.type) ||
        hasEquation(node.children))
  );

/** Pastes formulas into an editor without `HtmlPlugin`, which otherwise reads them. */
export const equationTransferFormat: DataTransferFormat = {
  decode: (data, state) => {
    if (!/<math\b|data-editor-html-equation/i.test(data)) return null;
    const htmlCodecs = facet(state, formatFacet).get('html');
    const inlineElementTypes = new Set<string>();
    const voidElementTypes = new Set<string>();
    for (const [name, spec] of Object.entries(state.schema.nodes)) {
      if (spec.inline) inlineElementTypes.add(name);
      if (spec.void) voidElementTypes.add(name);
    }
    const content = parseLightHtml(data, {
      htmlCodecs,
      inlineElementTypes,
      voidElementTypes,
    }) as readonly NodeJSON[];
    return hasEquation(content) ? sliceOf(content, 0, 0) : null;
  },
  type: 'text/html',
};

/** Writes an equation as an element that holds its TeX, and shows it between dollar signs. */
export const serializeEquationHtml = (
  latex: string,
  isInline: boolean
): string => {
  const [kind, sign, tag] = isInline
    ? ['', '$', 'span']
    : ['="block"', '$$', 'div'];
  const attribute = escapeHtmlAttr(latex).replaceAll('\r', '&#13;');
  const text = escapeHtmlText(latex);
  return `<${tag} ${CARRIER}${kind} ${LATEX}="${attribute}">${sign}${text}${sign}</${tag}>`;
};
