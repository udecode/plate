import { type Descendant, type ElementNode, isTextNode } from '../../core';
import {
  isMathNamespace,
  isWordElement,
  isWordNamespace,
  STRICT_WORD_MATH_NAMESPACE,
  WORD_MATH_NAMESPACE,
  xmlChildElements,
  xmlCloneElement,
  xmlElements,
  xmlGetAttribute,
  xmlRemoveNode,
  xmlReplaceNode,
  xmlTextContent,
  type XmlElement,
  parseXmlTree,
  xmlAppendChild,
  xmlCreateElement,
  xmlFindChild,
} from './xmlTree';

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

const FUNCTIONS = new Set(
  'arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom inf ker lg lim liminf limsup ln log max min Pr sec sin sinh sup tan tanh'.split(
    ' '
  )
);

const isXmlMath = (element: XmlElement, name: string) =>
  isMathNamespace(element.uri) && element.local === name;

const xmlChildMath = (element: XmlElement, name: string) =>
  xmlChildElements(element).find((child) => isXmlMath(child, name));

const xmlMathValue = (element: XmlElement | undefined) => {
  if (!element) return undefined;

  return (
    xmlGetAttribute(element, 'val', WORD_MATH_NAMESPACE) ??
    xmlGetAttribute(element, 'val', STRICT_WORD_MATH_NAMESPACE) ??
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
    return isWordElement(element, 'r')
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
        (entry) => entry.combining === char || entry.chars.includes(char)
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
    (node) =>
      !['oMathPara', 'oMath', 'r', 'rPr', 'nor', 't', 'ctrlPr'].includes(
        node.local
      )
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

const isConnectedTo = (node: XmlElement, root: XmlElement): boolean => {
  let current = node.parent;

  while (current && current !== root) {
    current = current.parent;
  }

  return current === root;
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
    if (!isWordNamespace(node.uri) || !isConnectedTo(node, clone)) continue;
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

export const WORD_MATH_VARIANTS: ReadonlyArray<
  Readonly<{
    mathvariant: string;
    scr?: string;
    sty?: string;
    tex: string;
  }>
> = [
  { mathvariant: 'normal', sty: 'p', tex: '\\mathrm' },
  { mathvariant: 'bold', sty: 'b', tex: '\\mathbf' },
  { mathvariant: 'italic', sty: 'i', tex: '\\mathit' },
  { mathvariant: 'bold-italic', sty: 'bi', tex: '\\boldsymbol' },
  { mathvariant: 'double-struck', scr: 'double-struck', tex: '\\mathbb' },
  { mathvariant: 'script', scr: 'script', tex: '\\mathcal' },
  { mathvariant: 'fraktur', scr: 'fraktur', tex: '\\mathfrak' },
  { mathvariant: 'sans-serif', scr: 'sans-serif', sty: 'p', tex: '\\mathsf' },
  { mathvariant: 'monospace', scr: 'monospace', sty: 'p', tex: '\\mathtt' },
];

/** Accents KaTeX draws over a base, as Word's combining character and TeX. */
export const WORD_MATH_ACCENTS: ReadonlyArray<
  Readonly<{
    chars: readonly string[];
    combining: string;
    tex: string;
  }>
> = [
  { chars: ['^', 'ˆ'], combining: '\u0302', tex: '\\hat' },
  { chars: ['ˇ'], combining: '\u030C', tex: '\\check' },
  { chars: ['~', '˜'], combining: '\u0303', tex: '\\tilde' },
  { chars: ['ˊ', '´'], combining: '\u0301', tex: '\\acute' },
  { chars: ['ˋ', '`'], combining: '\u0300', tex: '\\grave' },
  { chars: ['˙'], combining: '\u0307', tex: '\\dot' },
  { chars: ['¨'], combining: '\u0308', tex: '\\ddot' },
  { chars: ['ˉ', '¯'], combining: '\u0304', tex: '\\bar' },
  { chars: ['\u20D7', '→'], combining: '\u20D7', tex: '\\vec' },
  { chars: ['˘'], combining: '\u0306', tex: '\\breve' },
  { chars: ['˚'], combining: '\u030A', tex: '\\mathring' },
];

export type EquationMarkers = Readonly<{
  block: string;
  end: string;
  inline: string;
}>;

export const parseClipboardEquation = (markup: string) => {
  let root: XmlElement;

  try {
    ({ root } = parseXmlTree(
      `<root xmlns:m="${WORD_MATH_NAMESPACE}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word">${markup.replaceAll('&nbsp;', '&#160;')}</root>`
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
    const text = xmlCreateElement('m:t', WORD_MATH_NAMESPACE);

    for (const child of [...run.children]) {
      if (child.kind === 'text') xmlAppendChild(text, child);
    }
    xmlAppendChild(run, text);
  }
  const tex = xmlVerbatimTex(math) ?? xmlToTex(math, () => {});

  return tex.trim() ? { block: math.local === 'oMathPara', tex } : null;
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

export type MaterializeEquationOptions = Readonly<{
  allowsBlockReplacement?: (node: ElementNode) => boolean;
  allowsChild?: (parentType: string | undefined, childType: string) => boolean;
  block: boolean;
  blockType?: string;
  inline: boolean;
  inlineType?: string;
}>;

export const materializeEquations = (
  nodes: readonly Descendant[],
  markers: EquationMarkers,
  kinds: MaterializeEquationOptions,
  parentType?: string
): Descendant[] => {
  const blockType = kinds.blockType ?? 'equation';
  const inlineType = kinds.inlineType ?? 'inlineEquation';
  const canInline =
    kinds.inline &&
    (!kinds.allowsChild || kinds.allowsChild(parentType, inlineType));
  const canBlock =
    kinds.block &&
    (!kinds.allowsChild || kinds.allowsChild(parentType, blockType));

  return nodes.flatMap((node): Descendant[] => {
    if (isTextNode(node)) {
      const pieces = splitEquations(node.text, markers);

      // TeX kept as text stays in this leaf, so comment markers beside it keep their offsets.
      if (!canInline) {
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
              type: inlineType,
            }
      );
    }
    const [before, equation, after, ...rest] =
      node.children.length === 1 && isTextNode(node.children[0])
        ? splitEquations(node.children[0].text, markers)
        : [];
    const keepsLayout = 'listType' in node || 'indent' in node;

    if (
      canBlock &&
      !keepsLayout &&
      (!kinds.allowsBlockReplacement || kinds.allowsBlockReplacement(node)) &&
      rest.length === 0 &&
      before === '' &&
      after === '' &&
      typeof equation === 'object' &&
      equation.block
    ) {
      return [
        { children: [{ text: '' }], latex: equation.tex, type: blockType },
      ] as Descendant[];
    }

    return [
      {
        ...node,
        children: materializeEquations(
          node.children,
          markers,
          kinds,
          node.type
        ),
      },
    ];
  });
};
