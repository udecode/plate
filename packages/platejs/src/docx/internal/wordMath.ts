import { type Descendant, type ElementNode, isTextNode } from '../../core';
import { isXmlMath, xmlToTex, xmlVerbatimTex } from './wordMathOmml.internal';
import {
  isMathNamespace,
  parseXmlTree,
  WORD_MATH_NAMESPACE,
  xmlAppendChild,
  xmlChildElements,
  xmlCreateElement,
  xmlElements,
  xmlFindChild,
  xmlReplaceNode,
  type XmlElement,
} from './xmlTree';

export { ommlElementToTex } from './wordMathOmml.internal';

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
