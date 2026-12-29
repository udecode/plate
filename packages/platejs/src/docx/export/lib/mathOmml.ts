import { WORD_MATH_ACCENTS, WORD_MATH_VARIANTS } from '../../internal/wordMath';
import {
  escapeXml,
  parseXmlTree,
  stripIllegalXmlChars,
  xmlChildElements,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
  XMLNS_NAMESPACE,
  xmlTextContent,
} from '../../internal/xmlTree';
import type { DocxExportOptions } from './exportTypes';

const MATH_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
class UnsupportedMathError extends Error {
  override name = 'UnsupportedMathError';
}
const LAYOUT_ATTRS = new Set([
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
const MEANINGFUL_ATTRS: Readonly<Record<string, readonly string[]>> = {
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
const BAR_CHARS = new Set(['‾', '¯', '_', '\u0332']);
const NORMAL_TEXT_ONLY =
  /^(?:<m:r><m:rPr><m:nor\/><\/m:rPr><m:t xml:space="preserve">[^<]*<\/m:t><\/m:r>)+$/;

const mathRun = (text: string, props = '') =>
  `<m:r>${props ? `<m:rPr>${props}</m:rPr>` : ''}<m:t xml:space="preserve">${escapeXml(text)}</m:t></m:r>`;

const isFence = (e: XmlElement | undefined) =>
  e?.local === 'mo' && xmlGetAttribute(e, 'fence') === 'true';

const convertEl = (el: XmlElement): string => {
  const allowed = MEANINGFUL_ATTRS[el.local] ?? [];
  for (const attr of el.attributes) {
    if (
      attr.uri !== XMLNS_NAMESPACE &&
      !LAYOUT_ATTRS.has(attr.local) &&
      !allowed.includes(attr.local)
    ) {
      throw new UnsupportedMathError(attr.local);
    }
  }
  const kids = xmlChildElements(el);
  const arity = (n: number) => {
    if (kids.length !== n) throw new UnsupportedMathError(el.local);
    return kids;
  };
  const join = (list: readonly XmlElement[]) => list.map(convertEl).join('');

  switch (el.local) {
    case 'mrow': {
      const inner = kids.slice(1, -1);
      const last = kids.at(-1);
      if (kids.length < 2 || !isFence(kids[0]) || !last || !isFence(last)) {
        return join(kids);
      }
      if (inner.some(isFence)) throw new UnsupportedMathError('middle fence');
      return `<m:d><m:dPr><m:begChr m:val="${escapeXml(xmlTextContent(kids[0]))}"/><m:endChr m:val="${escapeXml(xmlTextContent(last))}"/></m:dPr><m:e>${join(inner)}</m:e></m:d>`;
    }
    case 'mstyle': {
      return join(kids);
    }
    case 'mi':
    case 'mn':
    case 'mo': {
      if (kids.length > 0) return join(kids);
      const text = xmlTextContent(el);
      if (text === '\u2061') return '';
      const mv = xmlGetAttribute(el, 'mathvariant');
      if (mv) {
        const v = WORD_MATH_VARIANTS.find((e) => e.mathvariant === mv);
        if (!v) throw new UnsupportedMathError(mv);
        return mathRun(
          text,
          `${v.scr ? `<m:scr m:val="${v.scr}"/>` : ''}${v.sty ? `<m:sty m:val="${v.sty}"/>` : ''}`
        );
      }
      return mathRun(
        text,
        el.local === 'mi' && Array.from(text).length > 1
          ? '<m:sty m:val="p"/>'
          : ''
      );
    }
    case 'mtext': {
      return mathRun(xmlTextContent(el), '<m:nor/>');
    }
    case 'mspace': {
      const w = Number.parseFloat(xmlGetAttribute(el, 'width') ?? '0');
      if (w > 100) throw new UnsupportedMathError('width');
      return w >= 1
        ? mathRun('\u2003'.repeat(Math.round(w)))
        : w > 0
          ? mathRun('\u2009')
          : '';
    }
    case 'mfrac': {
      const [num, den] = arity(2);
      const th = xmlGetAttribute(el, 'linethickness');
      if (th !== undefined && Number.parseFloat(th) !== 0) {
        throw new UnsupportedMathError('linethickness');
      }
      return `<m:f>${th === undefined ? '' : '<m:fPr><m:type m:val="noBar"/></m:fPr>'}<m:num>${convertEl(num)}</m:num><m:den>${convertEl(den)}</m:den></m:f>`;
    }
    case 'msqrt': {
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${join(kids)}</m:e></m:rad>`;
    }
    case 'mroot': {
      const [base, deg] = arity(2);
      return `<m:rad><m:deg>${convertEl(deg)}</m:deg><m:e>${convertEl(base)}</m:e></m:rad>`;
    }
    case 'msub': {
      const [b, s] = arity(2);
      return `<m:sSub><m:e>${convertEl(b)}</m:e><m:sub>${convertEl(s)}</m:sub></m:sSub>`;
    }
    case 'msup': {
      const [b, s] = arity(2);
      return `<m:sSup><m:e>${convertEl(b)}</m:e><m:sup>${convertEl(s)}</m:sup></m:sSup>`;
    }
    case 'msubsup': {
      const [b, sub, sup] = arity(3);
      return `<m:sSubSup><m:e>${convertEl(b)}</m:e><m:sub>${convertEl(sub)}</m:sub><m:sup>${convertEl(sup)}</m:sup></m:sSubSup>`;
    }
    case 'mover':
    case 'munder': {
      const isOver = el.local === 'mover';
      const [base, lim] = arity(2);
      if (xmlGetAttribute(el, isOver ? 'accent' : 'accentunder') !== 'true') {
        if (lim.local === 'mo' && xmlGetAttribute(lim, 'stretchy') === 'true') {
          throw new UnsupportedMathError('stretchy');
        }
        const tag = isOver ? 'm:limUpp' : 'm:limLow';
        return `<${tag}><m:e>${convertEl(base)}</m:e><m:lim>${convertEl(lim)}</m:lim></${tag}>`;
      }
      const ch = xmlTextContent(lim);
      if (BAR_CHARS.has(ch)) {
        return `<m:bar><m:barPr><m:pos m:val="${isOver ? 'top' : 'bot'}"/></m:barPr><m:e>${convertEl(base)}</m:e></m:bar>`;
      }
      const accent = isOver
        ? WORD_MATH_ACCENTS.find((a) => a.chars.includes(ch))
        : undefined;
      if (!accent) throw new UnsupportedMathError(ch);
      return `<m:acc><m:accPr><m:chr m:val="${accent.combining}"/></m:accPr><m:e>${convertEl(base)}</m:e></m:acc>`;
    }
    case 'munderover': {
      const [b, u, o] = arity(3);
      return `<m:limUpp><m:e><m:limLow><m:e>${convertEl(b)}</m:e><m:lim>${convertEl(u)}</m:lim></m:limLow></m:e><m:lim>${convertEl(o)}</m:lim></m:limUpp>`;
    }
    case 'menclose': {
      if (xmlGetAttribute(el, 'notation') !== 'box') {
        throw new UnsupportedMathError('notation');
      }
      return `<m:borderBox><m:e>${join(kids)}</m:e></m:borderBox>`;
    }
    default: {
      throw new UnsupportedMathError(el.local);
    }
  }
};

const wrapOmml = (body: string, display: 'block' | 'inline') => {
  const omath = `<m:oMath xmlns:m="${MATH_NS}">${body}</m:oMath>`;
  return display === 'block'
    ? `<m:oMathPara xmlns:m="${MATH_NS}">${omath}</m:oMathPara>`
    : omath;
};

export const renderLatexToOmml = async (
  latex: string,
  display: 'block' | 'inline',
  renderMathML?: DocxExportOptions['renderMathML']
): Promise<Readonly<{ fallback: boolean; omml: string }>> => {
  if (renderMathML) {
    try {
      const mathml = await renderMathML(latex, {
        displayMode: display === 'block',
        output: 'mathml',
        strict: false,
        throwOnError: true,
      });
      const parsed = parseXmlTree(stripIllegalXmlChars(mathml));
      const all = xmlElements(parsed);
      const math = all.find((e) => e.local === 'math');
      if (math) {
        let body: string;
        let fallback = false;
        try {
          const kids = xmlChildElements(math);
          const items =
            kids[0]?.local === 'semantics'
              ? xmlChildElements(kids[0]).filter(
                  (c) => c.local !== 'annotation'
                )
              : kids;
          if (items.length === 0) throw new UnsupportedMathError('empty');
          // Validate math element attributes too.
          for (const attr of math.attributes) {
            if (
              attr.uri !== XMLNS_NAMESPACE &&
              !LAYOUT_ATTRS.has(attr.local) &&
              attr.local !== 'display'
            ) {
              throw new UnsupportedMathError(attr.local);
            }
          }
          body = items.map(convertEl).join('');
          if (NORMAL_TEXT_ONLY.test(body)) {
            throw new UnsupportedMathError('text only');
          }
        } catch (error) {
          if (!(error instanceof UnsupportedMathError)) throw error;
          fallback = true;
          const texEl = all.find(
            (e) =>
              e.local === 'annotation' &&
              xmlGetAttribute(e, 'encoding') === 'application/x-tex'
          );
          body = mathRun(
            (texEl ? xmlTextContent(texEl) : '') || latex,
            '<m:nor/>'
          );
        }
        return { fallback, omml: wrapOmml(body, display) };
      }
    } catch {
      // Preserve source when renderer rejects the equation.
    }
  }
  return {
    fallback: true,
    omml: wrapOmml(mathRun(latex, '<m:nor/>'), display),
  };
};
