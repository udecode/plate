import {
  WORD_MATH_ACCENTS,
  WORD_MATH_VARIANTS,
} from '../../internal/wordMathVocabulary';
import {
  parseXmlTree,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  XMLNS_NAMESPACE,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import { escapeXml, stripIllegalXmlChars } from '../../internal/xmlWriter';

const MATH_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/math';

class UnsupportedMathError extends Error {
  override name = 'UnsupportedMathError';
}

/**
 * Accepted on any element: Word math spaces and sizes math by itself,
 * `isFence` reads `fence`, and `xmlns` draws nothing.
 */
const LAYOUT_ATTRIBUTES = new Set([
  'fence',
  'form',
  'largeop',
  'lspace',
  'maxsize',
  'minsize',
  'movablelimits',
  'rspace',
  'separator',
  'stretchy',
  'symmetric',
  'xmlns',
]);

const MEANINGFUL_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  annotation: ['encoding'],
  math: ['display'],
  menclose: ['notation'],
  mfrac: ['linethickness'],
  mi: ['mathvariant'],
  mn: ['mathvariant'],
  mo: ['mathvariant'],
  mover: ['accent'],
  mspace: ['width'],
  mstyle: ['displaystyle', 'scriptlevel'],
  munder: ['accentunder'],
};

/** The line KaTeX draws for `\overline` and `\underline`. */
const BAR_CHARS = new Set(['‾', '¯', '_', '\u0332']);

const NORMAL_TEXT_ONLY =
  /^(?:<m:r><m:rPr><m:nor\/><\/m:rPr><m:t xml:space="preserve">[^<]*<\/m:t><\/m:r>)+$/;

const mathRun = (text: string, properties = '') =>
  `<m:r>${properties ? `<m:rPr>${properties}</m:rPr>` : ''}<m:t xml:space="preserve">${escapeXml(text)}</m:t></m:r>`;

const checkAttributes = (element: XmlElement) => {
  const allowed = MEANINGFUL_ATTRIBUTES[element.local] ?? [];

  for (const attribute of element.attributes) {
    if (attribute.uri === XMLNS_NAMESPACE) continue;
    if (
      !LAYOUT_ATTRIBUTES.has(attribute.local) &&
      !allowed.includes(attribute.local)
    ) {
      throw new UnsupportedMathError(attribute.local);
    }
  }
};

const arity = (element: XmlElement, count: number): XmlElement[] => {
  const items = xmlChildElements(element);

  if (items.length !== count) throw new UnsupportedMathError(element.local);

  return items;
};

const convertToken = (element: XmlElement): string => {
  const text = xmlTextContent(element);
  const mathvariant = xmlGetAttribute(element, 'mathvariant');

  if (mathvariant) {
    const variant = WORD_MATH_VARIANTS.find(
      (entry) => entry.mathvariant === mathvariant
    );

    if (!variant) throw new UnsupportedMathError(mathvariant);

    return mathRun(
      text,
      `${variant.scr ? `<m:scr m:val="${variant.scr}"/>` : ''}${variant.sty ? `<m:sty m:val="${variant.sty}"/>` : ''}`
    );
  }

  // A multi-letter identifier, such as KaTeX's `sin`, is upright in TeX.
  return mathRun(
    text,
    element.local === 'mi' && Array.from(text).length > 1
      ? '<m:sty m:val="p"/>'
      : ''
  );
};

/** A brace KaTeX stretches over its base, which a Word limit draws as text. */
const isStretchy = (element: XmlElement) =>
  element.local === 'mo' && xmlGetAttribute(element, 'stretchy') === 'true';

const isFence = (element: XmlElement | undefined) =>
  element?.local === 'mo' && xmlGetAttribute(element, 'fence') === 'true';

const joinConverted = (elements: readonly XmlElement[]): string =>
  elements.map((element) => convertMathElement(element)).join('');

const convertMathElement = (element: XmlElement): string => {
  checkAttributes(element);
  switch (element.local) {
    case 'mrow': {
      const items = xmlChildElements(element);
      const inner = items.slice(1, -1);

      if (items.length < 2 || !isFence(items[0]) || !isFence(items.at(-1))) {
        return joinConverted(items);
      }
      if (inner.some(isFence)) throw new UnsupportedMathError('middle fence');

      const openText = xmlTextContent(items[0]);
      const closeElement = items.at(-1);
      const closeText = closeElement ? xmlTextContent(closeElement) : '';

      return `<m:d><m:dPr><m:begChr m:val="${escapeXml(openText)}"/><m:endChr m:val="${escapeXml(closeText)}"/></m:dPr><m:e>${joinConverted(inner)}</m:e></m:d>`;
    }
    case 'mstyle': {
      return joinConverted(xmlChildElements(element));
    }
    case 'mi':
    case 'mn':
    case 'mo': {
      const nested = xmlChildElements(element);

      // KaTeX wraps a stacked symbol, such as `\overset{+}{=}`, in a token element.
      if (nested.length > 0) return joinConverted(nested);

      return xmlTextContent(element) === '\u2061' ? '' : convertToken(element);
    }
    case 'mtext': {
      return mathRun(xmlTextContent(element), '<m:nor/>');
    }
    case 'mspace': {
      const width = Number.parseFloat(xmlGetAttribute(element, 'width') ?? '0');

      // Wider than this, the equation keeps its TeX instead of a long run of em spaces.
      if (width > 100) throw new UnsupportedMathError('width');
      if (width >= 1) return mathRun('\u2003'.repeat(Math.round(width)));

      return width > 0 ? mathRun('\u2009') : '';
    }
    case 'mfrac': {
      const [numerator, denominator] = arity(element, 2);
      const thickness = xmlGetAttribute(element, 'linethickness');

      if (thickness !== undefined && Number.parseFloat(thickness) !== 0) {
        throw new UnsupportedMathError('linethickness');
      }

      return `<m:f>${thickness === undefined ? '' : '<m:fPr><m:type m:val="noBar"/></m:fPr>'}<m:num>${convertMathElement(numerator)}</m:num><m:den>${convertMathElement(denominator)}</m:den></m:f>`;
    }
    case 'msqrt': {
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${joinConverted(xmlChildElements(element))}</m:e></m:rad>`;
    }
    case 'mroot': {
      const [base, degree] = arity(element, 2);

      return `<m:rad><m:deg>${convertMathElement(degree)}</m:deg><m:e>${convertMathElement(base)}</m:e></m:rad>`;
    }
    case 'msub': {
      const [base, sub] = arity(element, 2);

      return `<m:sSub><m:e>${convertMathElement(base)}</m:e><m:sub>${convertMathElement(sub)}</m:sub></m:sSub>`;
    }
    case 'msup': {
      const [base, sup] = arity(element, 2);

      return `<m:sSup><m:e>${convertMathElement(base)}</m:e><m:sup>${convertMathElement(sup)}</m:sup></m:sSup>`;
    }
    case 'msubsup': {
      const [base, sub, sup] = arity(element, 3);

      return `<m:sSubSup><m:e>${convertMathElement(base)}</m:e><m:sub>${convertMathElement(sub)}</m:sub><m:sup>${convertMathElement(sup)}</m:sup></m:sSubSup>`;
    }
    case 'mover': {
      const [base, over] = arity(element, 2);

      if (xmlGetAttribute(element, 'accent') !== 'true') {
        if (isStretchy(over)) throw new UnsupportedMathError('stretchy');

        return `<m:limUpp><m:e>${convertMathElement(base)}</m:e><m:lim>${convertMathElement(over)}</m:lim></m:limUpp>`;
      }
      const char = xmlTextContent(over);

      if (BAR_CHARS.has(char)) {
        return `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${convertMathElement(base)}</m:e></m:bar>`;
      }
      const accent = WORD_MATH_ACCENTS.find((entry) =>
        entry.chars.includes(char)
      );

      if (!accent) throw new UnsupportedMathError(char);

      return `<m:acc><m:accPr><m:chr m:val="${accent.combining}"/></m:accPr><m:e>${convertMathElement(base)}</m:e></m:acc>`;
    }
    case 'munder': {
      const [base, under] = arity(element, 2);

      if (xmlGetAttribute(element, 'accentunder') !== 'true') {
        if (isStretchy(under)) throw new UnsupportedMathError('stretchy');

        return `<m:limLow><m:e>${convertMathElement(base)}</m:e><m:lim>${convertMathElement(under)}</m:lim></m:limLow>`;
      }
      if (!BAR_CHARS.has(xmlTextContent(under))) {
        throw new UnsupportedMathError(xmlTextContent(under));
      }

      return `<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${convertMathElement(base)}</m:e></m:bar>`;
    }
    case 'munderover': {
      const [base, under, over] = arity(element, 3);

      return `<m:limUpp><m:e><m:limLow><m:e>${convertMathElement(base)}</m:e><m:lim>${convertMathElement(under)}</m:lim></m:limLow></m:e><m:lim>${convertMathElement(over)}</m:lim></m:limUpp>`;
    }
    case 'menclose': {
      if (xmlGetAttribute(element, 'notation') !== 'box') {
        throw new UnsupportedMathError('notation');
      }

      return `<m:borderBox><m:e>${joinConverted(xmlChildElements(element))}</m:e></m:borderBox>`;
    }
    default: {
      throw new UnsupportedMathError(element.local);
    }
  }
};

const presentationOf = (math: XmlElement): XmlElement[] => {
  const children = xmlChildElements(math);
  const [first] = children;
  const items =
    first?.local === 'semantics'
      ? xmlChildElements(first).filter((child) => child.local !== 'annotation')
      : children;

  if (items.length === 0) throw new UnsupportedMathError('empty');

  return items;
};

const texOf = (math: XmlElement): string => {
  for (const element of xmlElements(math)) {
    if (
      element.local === 'annotation' &&
      xmlGetAttribute(element, 'encoding') === 'application/x-tex'
    ) {
      return xmlTextContent(element);
    }
  }

  return '';
};

const wrapOmml = (body: string, display: 'block' | 'inline'): string => {
  const omath = `<m:oMath xmlns:m="${MATH_NAMESPACE}">${body}</m:oMath>`;

  return display === 'block'
    ? `<m:oMathPara xmlns:m="${MATH_NAMESPACE}">${omath}</m:oMathPara>`
    : omath;
};

const convertMathmlToOmml = (
  mathml: string,
  options?: Readonly<{
    display?: 'block' | 'inline';
    fallbackLatex?: string;
  }>
): Readonly<{ fallback: boolean; omml: string }> => {
  const parsed = parseXmlTree(stripIllegalXmlChars(mathml));
  const math = xmlElements(parsed).find((element) => element.local === 'math');
  const display =
    options?.display ??
    (math && xmlGetAttribute(math, 'display') === 'block' ? 'block' : 'inline');

  if (!math) {
    return {
      fallback: true,
      omml: wrapOmml(
        mathRun(options?.fallbackLatex ?? '', '<m:nor/>'),
        display
      ),
    };
  }

  let body: string;
  let fallback = false;

  try {
    checkAttributes(math);
    const items = presentationOf(math);

    body =
      items.length === 1 ? convertMathElement(items[0]) : joinConverted(items);
    if (NORMAL_TEXT_ONLY.test(body)) {
      throw new UnsupportedMathError('text only');
    }
  } catch (error) {
    if (!(error instanceof UnsupportedMathError)) throw error;
    fallback = true;
    body = mathRun(texOf(math) || (options?.fallbackLatex ?? ''), '<m:nor/>');
  }

  return {
    fallback,
    omml: wrapOmml(body, display),
  };
};

/**
 * Convert a MathML string (bare `<math>` or KaTeX `<span class="katex">...</span>`)
 * into an OOXML `<m:oMath>` or `<m:oMathPara>` XML string.
 * Anything Word math cannot express becomes a normal-text run holding the TeX
 * so import can read it back cleanly.
 */
export const mathmlToOmml = (
  mathml: string,
  options?: Readonly<{
    display?: 'block' | 'inline';
    fallbackLatex?: string;
  }>
): string => convertMathmlToOmml(mathml, options).omml;

type KatexModule = Readonly<{
  default?: Readonly<{
    renderToString: (
      tex: string,
      options?: Readonly<{
        displayMode?: boolean;
        output?: 'html' | 'htmlAndMathml' | 'mathml';
        strict?: boolean;
        throwOnError?: boolean;
      }>
    ) => string;
  }>;
  renderToString?: (
    tex: string,
    options?: Readonly<{
      displayMode?: boolean;
      output?: 'html' | 'htmlAndMathml' | 'mathml';
      strict?: boolean;
      throwOnError?: boolean;
    }>
  ) => string;
}>;

let katexLoader: Promise<KatexModule> | undefined;

const loadKatex = () => {
  katexLoader ??= import('katex') as Promise<KatexModule>;

  return katexLoader;
};

/**
 * Render LaTeX to OOXML `<m:oMath>` / `<m:oMathPara>` using lazily imported `katex`.
 * Falls back to a normal-text OMML run carrying the LaTeX when KaTeX fails or is
 * unavailable.
 */
export const renderLatexToOmml = async (
  latex: string,
  display: 'block' | 'inline'
): Promise<Readonly<{ fallback: boolean; omml: string }>> => {
  try {
    const mod = await loadKatex();
    const renderToString = mod.default?.renderToString ?? mod.renderToString;

    if (!renderToString) {
      return {
        fallback: true,
        omml: wrapOmml(mathRun(latex, '<m:nor/>'), display),
      };
    }
    const mathml = renderToString(latex, {
      displayMode: display === 'block',
      output: 'mathml',
      strict: false,
      throwOnError: true,
    });

    return convertMathmlToOmml(mathml, { display, fallbackLatex: latex });
  } catch {
    return {
      fallback: true,
      omml: wrapOmml(mathRun(latex, '<m:nor/>'), display),
    };
  }
};
