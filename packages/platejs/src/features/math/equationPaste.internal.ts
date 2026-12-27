import type { HtmlDiagnostic as Diagnostic } from '../../core/api-html';
import { words } from '../../core/render-values';
import {
  HtmlTreeElement as Element,
  HtmlTreeText as Text,
  type HtmlTreeNode as Node,
  isElement,
} from './equationTree.internal';
import { rebuildTexFromMathml, type MathmlTex } from './mathmlTex.internal';

const BLANK_TEXT_RE = /^[\t\n\f\r ]*$/u;

const SHOWN_SIBLINGS_READ = 2;

const INLINE_TAG_NAMES = words(
  'a abbr acronym b bdi bdo big br button canvas cite code content data datalist del dfn em embed font i iframe img input ins kbd label map mark marquee math menuitem meter mjx-assistive-mml mjx-container mjx-math mjx-mi mjx-c nobr noscript object output picture portal progress q s samp select shadow slot small source span strike strong sub sup svg textarea time track tt u var video wbr'
);

const CONTAINER_BOUNDARY_TAGS = words(
  'blockquote dd dl dt figcaption figure li ol table tbody td tfoot th thead tr ul'
);

const UNSAFE_HTML_TAGS = words(
  'applet base embed form frame frameset link meta noscript object param script style svg template title'
);

export const HEADING_TAGS = words('h1 h2 h3 h4 h5 h6');
export const carrier = 'data-editor-html-equation';
export const latexAttr = `${carrier}-latex`;
export const indentAttr = 'data-editor-html-indent';
const isMath = (el: Element) => el.localName === 'math';
export const isFormula = (el: Element) =>
  isMath(el) || el.hasAttribute(carrier);
export const block = (el: Element) =>
  el.attrs[carrier] === 'block' || (isMath(el) && el.attrs.display === 'block');
export const source = (el: Element) => ({
  kind: 'tree' as const,
  path: el.path,
  tag: el.localName,
});
const readEquationTex = (element: Element): string | undefined => {
  const latex = element.getAttribute(latexAttr);
  if (latex !== null) return latex;

  if (isMath(element)) {
    const annotation = element
      .queryAll(
        (el) =>
          el.localName === 'annotation' &&
          el.attrs.encoding === 'application/x-tex'
      )
      .find((el) => el.closest(isMath) === element);
    if (annotation) return annotation.textContent;
  }
  const typeOfAttr = element.getAttribute('typeof');
  if (
    !typeOfAttr ||
    !typeOfAttr.split(/[\t\n\f\r ]+/u).includes('mw:Extension/math')
  ) {
    return undefined;
  }
  try {
    const tex = JSON.parse(element.getAttribute('data-mw') ?? '')?.body?.extsrc;
    return typeof tex === 'string' ? tex : undefined;
  } catch {
    return undefined;
  }
};

const holdsOnly = (parent: Element, keeps: (node: Node) => boolean): boolean =>
  parent.nodes.every(
    (node) =>
      keeps(node) ||
      (node.nodeType === 3 && BLANK_TEXT_RE.test(node.textContent))
  );

// KaTeX writes a formula as its MathML beside its drawn glyphs.
const readKatexOutputMath = (katex: Element): Element | undefined => {
  const maths = katex.queryAll((el) => el.localName === 'math');
  const math = maths[0];
  const mathml = math?.parentElement;

  if (
    maths.length !== 1 ||
    mathml?.parentElement !== katex ||
    !mathml.classList.contains('katex-mathml') ||
    !holdsOnly(mathml, (node) => node === math) ||
    !holdsOnly(
      katex,
      (node) =>
        node === mathml ||
        (node instanceof Element && node.classList.contains('katex-html'))
    )
  ) {
    return undefined;
  }

  return math;
};
// MathJax 2 writes a formula's letters as text in one hidden element beside
// its MathML, so a formula rebuilt from that MathML would paste twice.
const findDrawnBesideLetters = (
  root: Element,
  maths: readonly Element[]
): Set<Element> => {
  const blank = new Map<Node, boolean>();
  const shown = new Map<Node, Node[]>();
  function isBlank(node: Node): boolean {
    let result = blank.get(node);
    if (result === undefined) {
      result = isElement(node)
        ? node.nodes.every(isBlank)
        : node.nodeType === 8 || BLANK_TEXT_RE.test(node.nodeValue);
      blank.set(node, result);
    }
    return result;
  }
  const shownChildren = (parent: Element): Node[] => {
    let children = shown.get(parent);
    if (children === undefined) {
      children = [];
      for (const child of parent.nodes) {
        if (children.length > SHOWN_SIBLINGS_READ) break;
        if (!isBlank(child)) children.push(child);
      }
      shown.set(parent, children);
    }
    return children;
  };

  const isDrawnBesideLetters = (math: Element): boolean => {
    for (let child: Element = math; child !== root;) {
      const parent = child.parentElement;
      if (!parent) return false;
      const [other, second] = shownChildren(parent).filter(
        (node) => node !== child
      );
      if (second) return false;
      if (other) {
        return (
          other instanceof Element &&
          other.getAttribute('aria-hidden') === 'true'
        );
      }
      child = parent;
    }
    return false;
  };

  return new Set(maths.filter(isDrawnBesideLetters));
};

const listOf = (
  items: readonly string[],
  last: string,
  separator = ','
): string =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(`${separator} `)}${separator === ',' ? '' : separator} ${last} ${items.at(-1)}`;

const rebuildWarning = (
  rebuilt: Exclude<MathmlTex, { kind: 'refused' }>,
  element: Element
): Diagnostic => {
  const lost =
    rebuilt.kind === 'approximate'
      ? ` without its ${listOf(rebuilt.lost, 'and')}`
      : '';
  const picks =
    rebuilt.picks.length === 0
      ? ''
      : `${lost ? ',' : ''} and picked ${listOf(
          rebuilt.picks.map(
            ({ name, others }) => `${name} over ${listOf(others, 'or')}`
          ),
          'and',
          ';'
        )}`;

  return {
    action: 'replaced',
    code: 'html-unsupported-content',
    impact: 'lossy',
    kind: rebuilt.kind === 'approximate' ? 'style' : 'attribute',
    message: `Plate HTML decode rebuilt the TeX of <math> from its MathML${lost}${picks}.`,
    owner: 'equation',
    phase: 'parse',
    severity: 'warning',
    source: { kind: 'tree', path: element.path, tag: 'math' },
  };
};

const isHtmlBlockElement = (el: Element): boolean => {
  if (el.localName === 'math') {
    return el.getAttribute('display') === 'block';
  }
  const styleDisplay = el.getStyleMap().display?.toLowerCase();
  if (
    styleDisplay === 'block' ||
    styleDisplay === 'flex' ||
    styleDisplay === 'grid'
  ) {
    return true;
  }
  if (styleDisplay === 'inline' || styleDisplay === 'inline-block') {
    return false;
  }
  return !INLINE_TAG_NAMES.has(el.localName);
};

export const isCodeBlockHtmlElement = (
  el: Element,
  hasCodeBlock: boolean
): boolean => {
  if (!hasCodeBlock) return false;
  if (el.localName === 'pre') return true;
  if (el.localName === 'p' || el.localName === 'div') {
    const ff = el.getStyleMap()['font-family'] ?? '';
    if (/\b(?:consolas|courier|menlo|monaco|monospace)\b/iu.test(ff)) {
      return true;
    }
  }
  return false;
};

const isHtmlMappedBlock = (el: Element, hasImage: boolean): boolean => {
  if (el.localName === 'img' && hasImage) return true;
  if (block(el)) return true;
  if (el.localName === 'hr' || el.localName === 'table') return true;
  return false;
};

export function prepare(
  head: Element,
  body: Element,
  has: (key: string) => boolean,
  diagnostics: Diagnostic[],
  strict: boolean
) {
  const hasBlock = has('equation');
  const hasInline = has('inlineEquation');
  const hasImage = has('image') || has('img');
  const unsafe = (parent: Element) => {
    for (const child of [...parent.nodes]) {
      if (!isElement(child)) continue;
      const tag = child.localName;
      if (
        UNSAFE_HTML_TAGS.has(tag) ||
        (!hasBlock && !hasInline && tag === 'math')
      ) {
        diagnostics.push({
          action: 'removed',
          code: 'html-unsafe-content',
          impact: 'lossy',
          kind: 'element',
          message: `Removed unsafe HTML element <${tag}>.`,
          severity: strict ? 'error' : 'warning',
          source: source(child),
        });
        child.replaceWith();
      } else unsafe(child);
    }
  };
  unsafe(head);
  unsafe(body);
  const accepted = new Map<Element, string>();
  const formulas = body.queryAll(isFormula);
  const wrappers = new Map<Element, Element>();
  for (const el of body.queryAll(
    (node) => node.localName === 'span' && node.classList.contains('katex')
  )) {
    if (readEquationTex(el) !== undefined) continue;
    const math = readKatexOutputMath(el);
    if (!math) continue;
    const display = el.parentElement;
    wrappers.set(
      math,
      display?.classList.contains('katex-display') &&
        holdsOnly(display, (n) => n === el)
        ? display
        : el
    );
  }
  const beside = findDrawnBesideLetters(
    body,
    formulas.filter((el) => isMath(el) && !wrappers.has(el))
  );
  const visible = (n: Node): boolean =>
    isElement(n)
      ? !n.hasAttribute('data-editor-spacer') &&
        (n.localName === 'br'
          ? !n.classList.contains('Apple-interchange-newline')
          : isHtmlMappedBlock(n, hasImage) ||
            /^(img|math|video|audio|iframe|canvas)$/.test(n.localName) ||
            n.nodes.some(visible))
      : n.nodeType === 3 && !!n.nodeValue.trim();
  const containsBlock = (n: Node): boolean =>
    isElement(n) &&
    !n.hasAttribute('data-editor-spacer') &&
    (isHtmlBlockElement(n) ||
      isHtmlMappedBlock(n, hasImage) ||
      n.nodes.some(containsBlock));
  function inItemHead(math: Element) {
    const item = math.parentElement?.closest((el) =>
      CONTAINER_BOUNDARY_TAGS.has(el.localName)
    );
    if (item?.localName !== 'li') return false;
    for (let child = math; child !== item;) {
      const parent = child.parentElement;
      if (!parent) return false;
      for (const sibling of parent.nodes) {
        if (sibling === child) break;
        if (
          visible(sibling) &&
          ((child !== math && isHtmlBlockElement(child)) ||
            containsBlock(sibling))
        ) {
          return false;
        }
      }
      child = parent;
    }
    return true;
  }
  const links = new Set<Element>();
  const kept = new Set<Element>();
  const code = new Set<Element>();
  const dropped = new Set<Element>();
  const report = (
    el: Element,
    action: 'dropped' | 'replaced' | 'unwrapped',
    message: string
  ) => {
    diagnostics.push({
      action,
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind: action === 'unwrapped' ? 'attribute' : 'element',
      message: `Plate HTML decode ${message}.`,
      owner: 'equation',
      phase: 'parse',
      severity: strict && action === 'replaced' ? 'error' : 'warning',
      source: source(el),
    });
  };
  for (const el of formulas) {
    if (el.parentElement?.closest((p) => kept.has(p) || dropped.has(p))) {
      continue;
    }
    const math = isMath(el);
    if (
      math &&
      el.attrs.display === 'block' &&
      (!hasBlock ||
        el.closest((p) => HEADING_TAGS.has(p.localName)) ||
        inItemHead(el))
    ) {
      delete el.attrs.display;
    }
    const take = hasInline || (hasBlock && block(el));
    let tex = take ? readEquationTex(el) : undefined;
    let reason = take
      ? 'which holds no TeX source'
      : 'which has no equation plugin to take it';
    let warning: Diagnostic | undefined;
    if (math && take && tex === undefined && !beside.has(el)) {
      const rebuilt = rebuildTexFromMathml(
        el,
        el.attrs.display === 'block' ? 'block' : 'inline'
      );
      if (rebuilt.kind === 'refused') {
        reason = `whose <${rebuilt.element.localName}> has no TeX form`;
      } else {
        ({ tex } = rebuilt);
        el.attrs[latexAttr] = tex;
        if (rebuilt.kind === 'approximate' || rebuilt.picks.length) {
          warning = rebuildWarning(rebuilt, el);
        }
      }
    }
    if (tex === undefined) {
      if (math) {
        report(el, 'dropped', `dropped <math>, ${reason}`);
        dropped.add(el);
      }
      continue;
    }
    kept.add(el);
    if (
      math &&
      has('codeBlock') &&
      el.closest((p) => isCodeBlockHtmlElement(p, true))
    ) {
      report(
        el,
        'replaced',
        'kept only the drawn text of <math> in a code block'
      );
      code.add(el);
      continue;
    }
    accepted.set(el, tex);
    if (warning) diagnostics.push(warning);
    const link =
      has('link') && el.closest((p) => p.localName === 'a' && !links.has(p));
    if (link && link.attrs.href) {
      report(
        link,
        'unwrapped',
        'removed the link around an equation, because a link holds only text'
      );
      links.add(link);
    }
    if (math && el.attrs.display === 'block') {
      const indent = el.closest((p) => p.localName === 'p')?.attrs[indentAttr];
      if (indent) el.attrs[indentAttr] ??= indent;
    }
  }
  for (const [math, wrapper] of wrappers) {
    if (kept.has(math)) wrapper.replaceWith(math);
  }
  for (const math of code) {
    for (const el of math.queryAll((e) => e.localName === 'annotation')) {
      el.replaceWith();
    }
    for (const el of math.queryAll((e) => e.localName === 'maction')) {
      const first = el.nodes.find(isElement);
      if (first) el.replaceWith(first);
    }
    const pre = math.closest((p) => isCodeBlockHtmlElement(p, true));
    if (
      !math.hasAttribute(latexAttr) ||
      !pre?.queryAll((p) => p.hasAttribute(carrier)).length
    ) {
      math.replaceWith(new Text(math.textContent));
    }
  }
  for (const el of dropped) el.replaceWith();
  for (const link of links) link.replaceWith(...link.nodes);
  return accepted;
}
