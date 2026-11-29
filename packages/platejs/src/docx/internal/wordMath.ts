import { type Descendant, TextApi } from '../../core';
import type { DocxDiagnostic } from './types';
import { WORD_MATH_ACCENTS, WORD_MATH_VARIANTS } from './wordMathVocabulary';
import {
  parseXmlTree,
  xmlAppendChild,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  xmlElements,
  xmlFindChild,
  xmlGetAttribute,
  xmlRemoveNode,
  xmlReplaceNode,
  xmlTextContent,
  type XmlElement,
} from './xmlTree';

const MATH_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/math';
const STRICT_MATH_NAMESPACE = 'http://purl.oclc.org/ooxml/officeDocument/math';
const WORD_NAMESPACE =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WORD_NAMESPACE =
  'http://purl.oclc.org/ooxml/wordprocessingml/main';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';

const isMathNamespace = (uri: string) =>
  uri === MATH_NAMESPACE || uri === STRICT_MATH_NAMESPACE;
const isWordNamespace = (uri: string) =>
  uri === WORD_NAMESPACE || uri === STRICT_WORD_NAMESPACE;

export type EquationMarkers = Readonly<{
  block: string;
  end: string;
  inline: string;
}>;

const elements = (element: Element) => Array.from(element.children);

const descendants = (element: Element): Element[] =>
  elements(element).flatMap((child) => [child, ...descendants(child)]);

const isMath = (element: Element, name: string) =>
  element.namespaceURI === MATH_NAMESPACE && element.localName === name;

const isWord = (element: Element, name: string) =>
  element.namespaceURI === WORD_NAMESPACE && element.localName === name;

const childNamed = (element: Element, name: string) =>
  elements(element).find((child) => isMath(child, name));

const mathValue = (element: Element | undefined) =>
  element?.getAttributeNS(MATH_NAMESPACE, 'val') ??
  element?.getAttribute('m:val') ??
  undefined;

const propertyValue = (element: Element, property: string) => {
  const properties = childNamed(element, `${element.localName}Pr`);

  return mathValue(properties && childNamed(properties, property));
};

const runText = (element: Element) =>
  descendants(element)
    .filter((child) => child.localName === 't')
    .map((text) => text.textContent ?? '')
    .join('');

const MATH_ESCAPES: Readonly<Record<string, string>> = {
  '\u00A0': '\\ ',
  '\u2003': '\\quad ',
  '\u2009': '\\,',
  '#': '\\#',
  $: '\\$',
  '%': '\\%',
  '&': '\\&',
  '\\': '\\backslash ',
  '^': '\\char"5E ',
  _: '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\char"7E ',
};

const TEXT_ESCAPES: Readonly<Record<string, string>> = {
  ...MATH_ESCAPES,
  '\u00A0': ' ',
  '\\': '\\textbackslash{}',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
};

const escape = (text: string, escapes: Readonly<Record<string, string>>) =>
  Array.from(text.replaceAll('\u2061', ''))
    .map((char) => escapes[char] ?? char)
    .join('');

/** Every delimiter KaTeX's \left accepts, as the TeX that draws it. */
const DELIMITERS: Readonly<Record<string, string>> = {
  '': '.',
  '(': '(',
  ')': ')',
  '/': '/',
  '<': '<',
  '>': '>',
  '[': '[',
  '\\': '\\backslash',
  ']': ']',
  '{': '\\{',
  '|': '|',
  '}': '\\}',
  '‖': '\\|',
  '↑': '\\uparrow',
  '↓': '\\downarrow',
  '↕': '\\updownarrow',
  '⇑': '\\Uparrow',
  '⇓': '\\Downarrow',
  '⇕': '\\Updownarrow',
  '∣': '|',
  '∥': '\\|',
  '⌈': '\\lceil',
  '⌉': '\\rceil',
  '⌊': '\\lfloor',
  '⌋': '\\rfloor',
  '⎰': '\\lmoustache',
  '⎱': '\\rmoustache',
  '⟨': '\\langle',
  '⟩': '\\rangle',
  '⟮': '\\lgroup',
  '⟯': '\\rgroup',
};

/** A named delimiter ends with a space, so the letters after it stay apart. */
const delimiter = (char: string) => {
  const tex = DELIMITERS[char];

  return tex && /[a-z]$/i.test(tex) ? `${tex} ` : tex;
};

const LARGE_OPERATORS = new Set('∑∏∐∫∬∭∮⋀⋁⋂⋃⨀⨁⨂⨄⨆');

const FUNCTIONS = new Set([
  'arccos',
  'arcsin',
  'arctan',
  'arg',
  'cos',
  'cosh',
  'cot',
  'coth',
  'csc',
  'deg',
  'det',
  'dim',
  'exp',
  'gcd',
  'hom',
  'inf',
  'ker',
  'lg',
  'lim',
  'liminf',
  'limsup',
  'ln',
  'log',
  'max',
  'min',
  'Pr',
  'sec',
  'sin',
  'sinh',
  'sup',
  'tan',
  'tanh',
]);

const largeOperator = (element: Element | undefined) => {
  const base = element && childNamed(element, 'e');
  const [only] = base ? elements(base) : [];

  return only && isMath(only, 'r') && LARGE_OPERATORS.has(runText(only))
    ? runText(only)
    : null;
};

const runTex = (run: Element, text: string, inFunctionName: boolean) => {
  const properties = childNamed(run, 'rPr');

  if (properties && childNamed(properties, 'nor')) {
    return `\\text{${escape(text, TEXT_ESCAPES)}}`;
  }
  const scr = mathValue(properties && childNamed(properties, 'scr'));
  const sty = mathValue(properties && childNamed(properties, 'sty'));

  if ((sty === 'p' || inFunctionName) && FUNCTIONS.has(text)) {
    return `\\${text} `;
  }
  // A lone italic letter, or an upright run with no letters, needs no command.
  const plain =
    sty === 'p' ? !/\p{L}/u.test(text) : sty === 'i' && /^\p{L}$/u.test(text);
  const variant =
    scr || (sty && !plain)
      ? (WORD_MATH_VARIANTS.find(
          (entry) => (entry.scr ?? null) === (scr ?? null) && entry.sty === sty
        ) ?? WORD_MATH_VARIANTS.find((entry) => scr && entry.scr === scr))
      : undefined;

  return variant
    ? `${variant.tex}{${escape(text, MATH_ESCAPES)}}`
    : escape(text, MATH_ESCAPES);
};

/** Word math as TeX; `onUnknown` hears about structure only its text survives. */
const toTex = (
  element: Element,
  onUnknown: (name: string) => void,
  inFunctionName = false
): string => {
  const join = (node: Element, functionName = inFunctionName) =>
    elements(node)
      .map((child) => toTex(child, onUnknown, functionName))
      .join('');
  const part = (name: string) => {
    const child = childNamed(element, name);

    return child ? toTex(child, onUnknown, inFunctionName) : '';
  };

  if (element.namespaceURI !== MATH_NAMESPACE) {
    return isWord(element, 'r') ? escape(runText(element), MATH_ESCAPES) : '';
  }
  if (element.localName.endsWith('Pr')) return '';
  switch (element.localName) {
    case 'oMathPara':
    case 'oMath':
    case 'e':
    case 'num':
    case 'den':
    case 'sub':
    case 'sup':
    case 'deg':
    case 'lim':
    case 'box': {
      return join(element);
    }
    case 'fName': {
      return join(element, true);
    }
    case 'r': {
      return runTex(element, runText(element), inFunctionName);
    }
    case 'eqArr': {
      let aligned = false;
      // A `&` in a run of a row is the row's alignment point, not a character.
      const rows = elements(element)
        .filter((row) => isMath(row, 'e'))
        .map((row) =>
          elements(row)
            .map((child) => {
              const text = isMath(child, 'r') ? runText(child) : '';

              if (!text.includes('&')) {
                return toTex(child, onUnknown, inFunctionName);
              }
              aligned = true;

              return text
                .split('&')
                .map((piece) => piece && runTex(child, piece, inFunctionName))
                .join('&');
            })
            .join('')
        );
      const environment = aligned ? 'aligned' : 'gathered';

      return `\\begin{${environment}} ${rows.join(' \\\\ ')} \\end{${environment}}`;
    }
    case 'm': {
      const rows = elements(element)
        .filter((row) => isMath(row, 'mr'))
        .map((row) =>
          elements(row)
            .filter((cell) => isMath(cell, 'e'))
            .map((cell) => join(cell))
            .join(' & ')
        );

      return `\\begin{matrix} ${rows.join(' \\\\ ')} \\end{matrix}`;
    }
    case 'sPre': {
      return `{}_{${part('sub')}}^{${part('sup')}}{${part('e')}}`;
    }
    case 'f': {
      const type = propertyValue(element, 'type');
      const parts = `{${part('num')}}{${part('den')}}`;

      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}${parts}`;
      if (type === 'lin') return `${part('num')}/${part('den')}`;

      return `\\frac${parts}`;
    }
    case 'sSup': {
      return `{${part('e')}}^{${part('sup')}}`;
    }
    case 'sSub': {
      return `{${part('e')}}_{${part('sub')}}`;
    }
    case 'sSubSup': {
      return `{${part('e')}}_{${part('sub')}}^{${part('sup')}}`;
    }
    case 'rad': {
      const degree = part('deg');

      return propertyValue(element, 'degHide') === '1' || !degree
        ? `\\sqrt{${part('e')}}`
        : `\\sqrt[${degree}]{${part('e')}}`;
    }
    case 'nary': {
      const operator = propertyValue(element, 'chr') ?? '∫';
      const sub = propertyValue(element, 'subHide') === '1' ? '' : part('sub');
      const sup = propertyValue(element, 'supHide') === '1' ? '' : part('sup');

      return `${operator}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}{${part('e')}}`;
    }
    case 'd': {
      const openChar = propertyValue(element, 'begChr') ?? '(';
      const closeChar = propertyValue(element, 'endChr') ?? ')';
      const [open, close] = [openChar, closeChar].map(delimiter);
      const separator = escape(
        propertyValue(element, 'sepChr') ?? '|',
        MATH_ESCAPES
      );
      const items = elements(element)
        .filter((child) => isMath(child, 'e'))
        .map((child) => join(child));

      if (open === undefined || close === undefined) {
        onUnknown('d');

        return `${escape(openChar, MATH_ESCAPES)}${items.join(separator)}${escape(closeChar, MATH_ESCAPES)}`;
      }

      return `\\left${open}${items.join(` ${separator} `)}\\right${close}`;
    }
    case 'acc': {
      const char = propertyValue(element, 'chr') ?? '\u0302';
      const accent = WORD_MATH_ACCENTS.find(
        (entry) => entry.combining === char
      );

      if (!accent) onUnknown('acc');

      return accent ? `${accent.tex}{${part('e')}}` : part('e');
    }
    case 'bar': {
      return propertyValue(element, 'pos') === 'bot'
        ? `\\underline{${part('e')}}`
        : `\\overline{${part('e')}}`;
    }
    case 'limLow': {
      const operator = largeOperator(element);

      return operator
        ? `${operator}_{${part('lim')}}`
        : `\\underset{${part('lim')}}{${part('e')}}`;
    }
    case 'limUpp': {
      const base = childNamed(element, 'e');
      const [lower] = base ? elements(base) : [];
      const operator =
        lower && isMath(lower, 'limLow')
          ? largeOperator(lower)
          : largeOperator(element);

      if (operator && lower && isMath(lower, 'limLow')) {
        return `${operator}_{${toTex(childNamed(lower, 'lim') ?? lower, onUnknown)}}^{${part('lim')}}`;
      }

      return operator
        ? `${operator}^{${part('lim')}}`
        : `\\overset{${part('lim')}}{${part('e')}}`;
    }
    case 'func': {
      return `${part('fName')}${part('e')}`;
    }
    case 'borderBox': {
      return `\\boxed{${part('e')}}`;
    }
    default: {
      onUnknown(element.localName);

      return escape(runText(element), MATH_ESCAPES);
    }
  }
};

/** An equation of normal-text runs only is TeX the exporter kept verbatim. */
const verbatimTex = (math: Element) => {
  const nodes = descendants(math).filter(
    (node) => node.namespaceURI === MATH_NAMESPACE
  );
  const runs = nodes.filter((node) => node.localName === 'r');
  const structured = nodes.some(
    (node) =>
      !['oMath', 'r', 'rPr', 'nor', 't', 'ctrlPr'].includes(node.localName)
  );

  return runs.length > 0 &&
    !structured &&
    runs.every((run) => {
      const properties = childNamed(run, 'rPr');

      return properties && childNamed(properties, 'nor');
    })
    ? runs.map(runText).join('')
    : null;
};

const mathTex = (math: Element, onUnknown: (name: string) => void) =>
  verbatimTex(math) ?? toTex(math, onUnknown);

const isXmlMath = (element: XmlElement, name: string) =>
  isMathNamespace(element.uri) && element.local === name;

const isXmlWord = (element: XmlElement, name: string) =>
  isWordNamespace(element.uri) && element.local === name;

const xmlChildMath = (element: XmlElement, name: string) =>
  xmlChildElements(element).find((child) => isXmlMath(child, name));

const xmlMathValue = (element: XmlElement | undefined) => {
  if (!element) return undefined;

  return (
    xmlGetAttribute(element, 'val', MATH_NAMESPACE) ??
    xmlGetAttribute(element, 'val', STRICT_MATH_NAMESPACE) ??
    xmlGetAttribute(element, 'val')
  );
};

const xmlPropertyValue = (element: XmlElement, property: string) => {
  const properties = xmlChildMath(element, `${element.local}Pr`);

  return xmlMathValue(properties && xmlChildMath(properties, property));
};

const xmlRunText = (element: XmlElement) =>
  xmlElements(element)
    .filter((child) => child.local === 't')
    .map((text) => xmlTextContent(text))
    .join('');

const xmlLargeOperator = (element: XmlElement | undefined) => {
  const base = element && xmlChildMath(element, 'e');
  const [only] = base ? xmlChildElements(base) : [];

  return only && isXmlMath(only, 'r') && LARGE_OPERATORS.has(xmlRunText(only))
    ? xmlRunText(only)
    : null;
};

const xmlRunTex = (run: XmlElement, text: string, inFunctionName: boolean) => {
  const properties = xmlChildMath(run, 'rPr');

  if (properties && xmlChildMath(properties, 'nor')) {
    return `\\text{${escape(text, TEXT_ESCAPES)}}`;
  }
  const scr = xmlMathValue(properties && xmlChildMath(properties, 'scr'));
  const sty = xmlMathValue(properties && xmlChildMath(properties, 'sty'));

  if ((sty === 'p' || inFunctionName) && FUNCTIONS.has(text)) {
    return `\\${text} `;
  }
  const plain =
    sty === 'p' ? !/\p{L}/u.test(text) : sty === 'i' && /^\p{L}$/u.test(text);
  const variant =
    scr || (sty && !plain)
      ? (WORD_MATH_VARIANTS.find(
          (entry) => (entry.scr ?? null) === (scr ?? null) && entry.sty === sty
        ) ?? WORD_MATH_VARIANTS.find((entry) => scr && entry.scr === scr))
      : undefined;

  return variant
    ? `${variant.tex}{${escape(text, MATH_ESCAPES)}}`
    : escape(text, MATH_ESCAPES);
};

const xmlToTex = (
  element: XmlElement,
  onUnknown: (name: string) => void,
  inFunctionName = false
): string => {
  const join = (node: XmlElement, functionName = inFunctionName) =>
    xmlChildElements(node)
      .map((child) => xmlToTex(child, onUnknown, functionName))
      .join('');
  const part = (name: string) => {
    const child = xmlChildMath(element, name);

    return child ? xmlToTex(child, onUnknown, inFunctionName) : '';
  };

  if (!isMathNamespace(element.uri)) {
    return isXmlWord(element, 'r')
      ? escape(xmlRunText(element), MATH_ESCAPES)
      : '';
  }
  if (element.local.endsWith('Pr')) return '';
  switch (element.local) {
    case 'oMathPara':
    case 'oMath':
    case 'e':
    case 'num':
    case 'den':
    case 'sub':
    case 'sup':
    case 'deg':
    case 'lim':
    case 'box': {
      return join(element);
    }
    case 'fName': {
      return join(element, true);
    }
    case 'r': {
      return xmlRunTex(element, xmlRunText(element), inFunctionName);
    }
    case 'eqArr': {
      let aligned = false;
      const rows = xmlChildElements(element)
        .filter((row) => isXmlMath(row, 'e'))
        .map((row) =>
          xmlChildElements(row)
            .map((child) => {
              const text = isXmlMath(child, 'r') ? xmlRunText(child) : '';

              if (!text.includes('&')) {
                return xmlToTex(child, onUnknown, inFunctionName);
              }
              aligned = true;

              return text
                .split('&')
                .map(
                  (piece) => piece && xmlRunTex(child, piece, inFunctionName)
                )
                .join('&');
            })
            .join('')
        );
      const environment = aligned ? 'aligned' : 'gathered';

      return `\\begin{${environment}} ${rows.join(' \\\\ ')} \\end{${environment}}`;
    }
    case 'm': {
      const rows = xmlChildElements(element)
        .filter((row) => isXmlMath(row, 'mr'))
        .map((row) =>
          xmlChildElements(row)
            .filter((cell) => isXmlMath(cell, 'e'))
            .map((cell) => join(cell))
            .join(' & ')
        );

      return `\\begin{matrix} ${rows.join(' \\\\ ')} \\end{matrix}`;
    }
    case 'sPre': {
      return `{}_{${part('sub')}}^{${part('sup')}}{${part('e')}}`;
    }
    case 'f': {
      const type = xmlPropertyValue(element, 'type');
      const parts = `{${part('num')}}{${part('den')}}`;

      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}${parts}`;
      if (type === 'lin') return `${part('num')}/${part('den')}`;

      return `\\frac${parts}`;
    }
    case 'sSup': {
      return `{${part('e')}}^{${part('sup')}}`;
    }
    case 'sSub': {
      return `{${part('e')}}_{${part('sub')}}`;
    }
    case 'sSubSup': {
      return `{${part('e')}}_{${part('sub')}}^{${part('sup')}}`;
    }
    case 'rad': {
      const degree = part('deg');

      return xmlPropertyValue(element, 'degHide') === '1' || !degree
        ? `\\sqrt{${part('e')}}`
        : `\\sqrt[${degree}]{${part('e')}}`;
    }
    case 'nary': {
      const operator = xmlPropertyValue(element, 'chr') ?? '∫';
      const sub =
        xmlPropertyValue(element, 'subHide') === '1' ? '' : part('sub');
      const sup =
        xmlPropertyValue(element, 'supHide') === '1' ? '' : part('sup');

      return `${operator}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}{${part('e')}}`;
    }
    case 'd': {
      const openChar = xmlPropertyValue(element, 'begChr') ?? '(';
      const closeChar = xmlPropertyValue(element, 'endChr') ?? ')';
      const [open, close] = [openChar, closeChar].map(delimiter);
      const separator = escape(
        xmlPropertyValue(element, 'sepChr') ?? '|',
        MATH_ESCAPES
      );
      const items = xmlChildElements(element)
        .filter((child) => isXmlMath(child, 'e'))
        .map((child) => join(child));

      if (open === undefined || close === undefined) {
        onUnknown('d');

        return `${escape(openChar, MATH_ESCAPES)}${items.join(separator)}${escape(closeChar, MATH_ESCAPES)}`;
      }

      return `\\left${open}${items.join(` ${separator} `)}\\right${close}`;
    }
    case 'acc': {
      const char = xmlPropertyValue(element, 'chr') ?? '\u0302';
      const accent = WORD_MATH_ACCENTS.find(
        (entry) => entry.combining === char
      );

      if (!accent) onUnknown('acc');

      return accent ? `${accent.tex}{${part('e')}}` : part('e');
    }
    case 'bar': {
      return xmlPropertyValue(element, 'pos') === 'bot'
        ? `\\underline{${part('e')}}`
        : `\\overline{${part('e')}}`;
    }
    case 'limLow': {
      const operator = xmlLargeOperator(element);

      return operator
        ? `${operator}_{${part('lim')}}`
        : `\\underset{${part('lim')}}{${part('e')}}`;
    }
    case 'limUpp': {
      const base = xmlChildMath(element, 'e');
      const [lower] = base ? xmlChildElements(base) : [];
      const operator =
        lower && isXmlMath(lower, 'limLow')
          ? xmlLargeOperator(lower)
          : xmlLargeOperator(element);

      if (operator && lower && isXmlMath(lower, 'limLow')) {
        return `${operator}_{${xmlToTex(xmlChildMath(lower, 'lim') ?? lower, onUnknown)}}^{${part('lim')}}`;
      }

      return operator
        ? `${operator}^{${part('lim')}}`
        : `\\overset{${part('lim')}}{${part('e')}}`;
    }
    case 'func': {
      return `${part('fName')}${part('e')}`;
    }
    case 'borderBox': {
      return `\\boxed{${part('e')}}`;
    }
    default: {
      onUnknown(element.local);

      return escape(xmlRunText(element), MATH_ESCAPES);
    }
  }
};

const xmlVerbatimTex = (math: XmlElement) => {
  const nodes = xmlElements(math).filter((node) => isMathNamespace(node.uri));
  const runs = nodes.filter((node) => node.local === 'r');
  const structured = nodes.some(
    (node) => !['oMath', 'r', 'rPr', 'nor', 't', 'ctrlPr'].includes(node.local)
  );

  return runs.length > 0 &&
    !structured &&
    runs.every((run) => {
      const properties = xmlChildMath(run, 'rPr');

      return properties && xmlChildMath(properties, 'nor');
    })
    ? runs.map(xmlRunText).join('')
    : null;
};

/**
 * Flatten tracked revisions inside a cloned OMML `XmlElement` tree and convert
 * the equation to TeX without requiring `DOMParser`.
 */
export const ommlElementToTex = (
  element: XmlElement,
  onUnknown: (name: string) => void
): Readonly<{ flattenedRevisions: number; tex: string }> => {
  const clone = xmlCloneElement(element);
  let flattenedRevisions = 0;

  for (const node of xmlElements(clone)) {
    if (!isWordNamespace(node.uri) || !node.parent) continue;
    if (['del', 'moveFrom', 'rPrChange'].includes(node.local)) {
      xmlRemoveNode(node);
      flattenedRevisions += 1;
    } else if (['ins', 'moveTo'].includes(node.local)) {
      xmlReplaceNode(node, ...node.children);
      flattenedRevisions += 1;
    }
  }

  return {
    flattenedRevisions,
    tex: xmlVerbatimTex(clone) ?? xmlToTex(clone, onUnknown),
  };
};

export const parseClipboardEquation = (markup: string) => {
  let root: XmlElement;

  try {
    ({ root } = parseXmlTree(
      `<root xmlns:m="${MATH_NAMESPACE}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word">${markup.replaceAll('&nbsp;', '&#160;')}</root>`
    ));
  } catch {
    return null;
  }
  const math = xmlChildElements(root).find(
    (element) => isXmlMath(element, 'oMathPara') || isXmlMath(element, 'oMath')
  );

  if (!math) return null;
  for (const node of xmlElements(math).slice(1).reverse()) {
    if (!isMathNamespace(node.uri)) {
      xmlReplaceNode(node, ...node.children);
    }
  }
  for (const run of xmlElements(math)) {
    if (!isXmlMath(run, 'r') || xmlFindChild(run, 't')) continue;
    const text = xmlCreateElement('m:t', MATH_NAMESPACE);

    for (const child of [...run.children]) {
      if (child.kind === 'text') xmlAppendChild(text, child);
    }
    xmlAppendChild(run, text);
  }
  const tex = xmlVerbatimTex(math) ?? xmlToTex(math, () => {});

  return tex.trim() ? { block: math.local === 'oMathPara', tex } : null;
};

const flattenRevisions = (math: Element) => {
  let flattened = 0;

  for (const revision of descendants(math).filter(
    (node) => node.namespaceURI === WORD_NAMESPACE
  )) {
    if (!revision.parentNode) continue;
    if (['del', 'moveFrom', 'rPrChange'].includes(revision.localName)) {
      revision.remove();
      flattened += 1;
    } else if (['ins', 'moveTo'].includes(revision.localName)) {
      while (revision.firstChild) revision.before(revision.firstChild);
      revision.remove();
      flattened += 1;
    }
  }

  return flattened;
};

/**
 * Replace each Word equation in a part with one text run holding its TeX
 * between equation markers, before Mammoth reads the part and drops its math.
 */
export const instrumentWordMath = (
  document: Document,
  markers: EquationMarkers,
  diagnostics: DocxDiagnostic[],
  part: string
) => {
  const equations: Element[] = [];
  const pending: Element[] = document.documentElement
    ? [document.documentElement]
    : [];

  for (let element = pending.pop(); element; element = pending.pop()) {
    if (isMath(element, 'oMathPara') || isMath(element, 'oMath')) {
      equations.push(element);
    } else {
      for (
        let child = element.firstElementChild;
        child;
        child = child.nextElementSibling
      ) {
        pending.push(child);
      }
    }
  }
  let simplified = false;

  for (const math of equations) {
    const ends: Element[] = [];

    for (const marker of descendants(math).filter(
      (node) => node.namespaceURI === WORD_NAMESPACE
    )) {
      if (marker.localName === 'commentRangeStart') {
        math.before(marker);
      } else if (
        marker.localName === 'commentRangeEnd' ||
        (marker.localName === 'r' &&
          descendants(marker).some(
            (node) => node.localName === 'commentReference'
          ))
      ) {
        ends.push(marker);
      }
    }
    math.after(...ends);
    if (flattenRevisions(math) > 0) {
      diagnostics.push({
        action: 'replaced',
        code: 'unsupported-content',
        feature: 'tracked-revision',
        impact: 'lossy',
        message: 'A tracked revision inside an equation was flattened.',
        part,
        severity: 'warning',
      });
    }
    const tex = mathTex(math, () => {
      simplified = true;
    });

    if (!tex.trim()) {
      math.remove();
      continue;
    }
    const run = document.createElementNS(WORD_NAMESPACE, 'w:r');
    const text = document.createElementNS(WORD_NAMESPACE, 'w:t');

    text.setAttributeNS(XML_NAMESPACE, 'xml:space', 'preserve');
    text.textContent = `${math.localName === 'oMathPara' ? markers.block : markers.inline}${tex}${markers.end}`;
    run.append(text);
    math.replaceWith(run);
  }
  if (simplified) {
    diagnostics.push({
      code: 'converter-message',
      message: 'An equation used Word math that imports as its text only.',
      severity: 'warning',
    });
  }
};

type Equation = Readonly<{ block: boolean; tex: string }>;

const splitEquations = (text: string, markers: EquationMarkers) => {
  const pieces: Array<Equation | string> = [];
  let rest = text;

  for (;;) {
    const block = rest.indexOf(markers.block);
    const inline = rest.indexOf(markers.inline);
    const start =
      block === -1 ? inline : inline === -1 ? block : Math.min(block, inline);

    if (start === -1) break;
    const marker = start === block ? markers.block : markers.inline;
    const end = rest.indexOf(markers.end, start + marker.length);

    if (end === -1) break;
    pieces.push(rest.slice(0, start), {
      block: marker === markers.block,
      tex: rest.slice(start + marker.length, end),
    });
    rest = rest.slice(end + markers.end.length);
  }
  pieces.push(rest);

  return pieces;
};

export const materializeEquations = (
  nodes: readonly Descendant[],
  markers: EquationMarkers,
  kinds: Readonly<{ block: boolean; inline: boolean }>
): Descendant[] =>
  nodes.flatMap((node): Descendant[] => {
    if (TextApi.isText(node)) {
      const pieces = splitEquations(node.text, markers);

      // TeX kept as text stays in this leaf, so comment markers beside it keep their offsets.
      if (!kinds.inline) {
        return [
          {
            ...node,
            text: pieces
              .map((piece) => (typeof piece === 'string' ? piece : piece.tex))
              .join(''),
          },
        ];
      }

      return pieces.map((piece) =>
        typeof piece === 'string'
          ? { ...node, text: piece }
          : {
              children: [{ text: '' }],
              latex: piece.tex,
              type: 'inlineEquation',
            }
      );
    }
    const [before, equation, after, ...rest] =
      node.children.length === 1 && TextApi.isText(node.children[0])
        ? splitEquations(node.children[0].text, markers)
        : [];
    const keepsLayout = 'listType' in node || 'indent' in node;

    if (
      kinds.block &&
      !keepsLayout &&
      rest.length === 0 &&
      before === '' &&
      after === '' &&
      typeof equation === 'object' &&
      equation.block
    ) {
      return [
        { children: [{ text: '' }], latex: equation.tex, type: 'equation' },
      ] as Descendant[];
    }

    return [
      {
        ...node,
        children: materializeEquations(node.children, markers, kinds),
      },
    ];
  });
