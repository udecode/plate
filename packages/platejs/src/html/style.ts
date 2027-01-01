import { getOrInit, isObj, isString } from '../core/plugin-utils';
import { words } from '../core/render-values';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../interchange/conversion-laws';
import * as CS from '../interchange/css-safety';
import { getHtmlByteLength, real } from './engine/dom';
import { type Css, NO_CSS } from './engine/read';
import { createMatcher, parseSelector, type Selector } from './engine/selector';
import { isUnsafeCssValue } from './engine/spec';
import type { HtmlParseLimits } from './types';

export {
  BLOCK_TAGS,
  childOf,
  codeTextOf,
  compileHtmlRule,
  createStyleReader,
  type Css,
  elementView,
  HEADING,
  type HtmlCodecLoss,
  type HtmlDocumentContext,
  type HtmlMatcher,
  isCodeElement,
  isInlineTag,
  isRawSpace,
  MARK_TAGS,
  matchesHtml,
  NO_CSS,
  parseStyleDeclarations,
  PLAIN_TAGS,
} from './engine/read';

const NO_COLOR = /^(?:transparent|none|initial|unset)$/;
const HEADING_PT = ['11pt', '20pt', '16pt', '14pt', '12pt', '11pt', '11pt'];
const MONO_RE = /^(?:['"]?)(?:consolas|courier\s+new|monospace)\b/i;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const BORDER_RE = /^([\d.]+)(px|pt)\s+(solid|dashed|dotted|double)\s+(.+)$/;
const normColor = (v: string) => v.toLowerCase().replaceAll(/\s/g, '');
export const canvasWhite = (v: string) =>
  ['rgb(255,255,255)', '#ffffff', '#fff', 'white'].includes(normColor(v));
export const isShade = (css: Css) => {
  const c = (css['background-color'] ?? '').trim().toLowerCase();
  return c !== '' && !NO_COLOR.test(c) && !canvasWhite(c);
};

const normFont = (v: string) =>
  v
    .split(',')
    .map((p) => {
      const t = p.trim();
      const s = /^'([^']+)'$/.exec(t);
      return s
        ? /\s/.test(s[1])
          ? `"${s[1]}"`
          : s[1]
        : t.replace(/^([\w-]+(?: [\w-]+)+)$/, '"$1"');
    })
    .join(', ');

export function htmlInlineMarks(
  base: Readonly<Record<string, unknown>>,
  tag: string,
  semantic: string | undefined,
  css: Css,
  keys: ReadonlySet<string>,
  {
    clipboard = false,
    docs = false,
    heading = 0,
    inherited = 400,
    shaded = false,
    tab = false,
  } = {}
) {
  const marks = { ...base };
  if (css === NO_CSS && !docs) {
    if (semantic === 'bold') {
      marks.bold = true;
    } else if (semantic) {
      marks[semantic] = true;
    }
    if (keys.has('script')) {
      if (tag === 'sub') marks.script = 'sub';
      else if (tag === 'sup') marks.script = 'sup';
      delete marks.subscript;
      delete marks.superscript;
    }
    return {
      computed: semantic === 'bold' ? 700 : inherited,
      marks,
    };
  }
  if (semantic && semantic !== 'bold') marks[semantic] = true;
  const w = css['font-weight'];
  const computed =
    w === 'normal' || w === 'initial'
      ? 400
      : w === 'bold'
        ? 700
        : w === 'inherit' || w === 'unset'
          ? inherited
          : w === 'lighter'
            ? inherited >= 900
              ? 700
              : inherited >= 600
                ? 400
                : 100
            : w === 'bolder'
              ? inherited < 350
                ? 400
                : inherited < 550
                  ? 700
                  : 900
              : w && Number.isFinite(Number(w))
                ? Number(w)
                : semantic === 'bold'
                  ? 700
                  : inherited;
  if (semantic === 'bold' || w) {
    if (computed >= 600) marks.bold = true;
    else delete marks.bold;
  } else if (keys.has('bold') && /\bbold\b/i.test(css['font-family'] ?? '')) {
    marks.bold = true;
  }
  if (keys.has('code') && MONO_RE.test((css['font-family'] ?? '').trim())) {
    marks.code = true;
  }
  if (css['font-style'] === 'italic') marks.italic = true;
  else if (css['font-style'] === 'normal') delete marks.italic;
  const dec = css['text-decoration-line'] ?? css['text-decoration'] ?? '';
  if (dec === 'none') {
    delete marks.underline;
    delete marks.strikethrough;
  }
  if (dec.includes('underline')) marks.underline = true;
  if (dec.includes('line-through')) marks.strikethrough = true;
  if (keys.has('script')) {
    if (css['vertical-align'] === 'sub' || tag === 'sub') marks.script = 'sub';
    else if (css['vertical-align'] === 'super' || tag === 'sup') {
      marks.script = 'sup';
    }
    delete marks.subscript;
    delete marks.superscript;
  }
  const bg = keys.has('backgroundColor') && css['background-color'];
  const hasBg = bg && bg !== 'transparent';
  const comp =
    css['-webkit-text-stroke-width'] || css['font-variant-ligatures'];
  for (const [key, prop] of [
    ['fontSize', 'font-size'],
    ['fontFamily', 'font-family'],
    ['color', 'color'],
    ['backgroundColor', 'background-color'],
  ]) {
    if (!keys.has(key)) continue;
    if (docs && !tab) delete marks[key];
    const val = css[prop];
    if (!val) continue;
    const c = normColor(val);
    if (
      (key === 'backgroundColor' && NO_COLOR.test(c)) ||
      (key === 'color' && /^(?:windowtext|initial|unset)$/.test(c))
    ) {
      delete marks[key];
      continue;
    }
    const skipDocs =
      docs &&
      ((key === 'fontFamily' && (c === 'arial' || c === 'arial,sans-serif')) ||
        (key === 'fontSize' &&
          (c === HEADING_PT[heading] ||
            (heading === -1 &&
              c === '11pt' &&
              ['#666666', 'rgb(102,102,102)'].includes(
                normColor(css.color ?? '')
              )))) ||
        (key === 'color' &&
          !shaded &&
          !hasBg &&
          (c === '#000000' ||
            c === 'rgb(0,0,0)' ||
            (heading === 3 && (c === '#434343' || c === 'rgb(67,67,67)')) ||
            (heading >= 4 && (c === '#666666' || c === 'rgb(102,102,102)')))));
    const skipClip =
      clipboard &&
      ((comp &&
        ((key === 'fontFamily' && (c === 'times' || c === '"timesnewroman"')) ||
          (key === 'fontSize' && c === 'medium'))) ||
        (key === 'backgroundColor' && canvasWhite(c)) ||
        (key === 'color' &&
          !shaded &&
          !marks.backgroundColor &&
          (!hasBg || canvasWhite(bg)) &&
          (c === 'rgb(0,0,0)' ||
            (comp &&
              /^rgb\(\d+,\d+,\d+\)$/.test(c) &&
              Math.max(...c.slice(4, -1).split(',').map(Number)) -
                Math.min(...c.slice(4, -1).split(',').map(Number)) <
                16))));
    if (!skipDocs && !skipClip) {
      marks[key] = key === 'fontFamily' ? normFont(val) : val;
    }
  }
  return { computed, marks };
}

const px = (n: string, u: string) => Number(n) * (u === 'pt' ? 4 / 3 : 1);
export function encodeParagraphStyle(
  node: Readonly<Record<string, unknown>>,
  keys: { has: (k: string) => boolean }
) {
  const css: Record<string, string> = {};
  let [between, stroke]: [boolean, string | undefined] = [false, undefined];
  const b =
    keys.has('paragraphBorder') && isObj(node.paragraphBorder)
      ? node.paragraphBorder
      : null;
  if (b) {
    stroke = `${typeof b.width === 'number' ? b.width : 1}px ${isString(b.style) && /^(?:solid|dashed|dotted|double)$/.test(b.style) ? b.style : 'solid'} ${isString(b.color) && !isUnsafeCssValue(b.color) ? b.color : 'currentColor'}`;
    for (const s of SIDES) if (b[s]) css[`border-${s}`] = stroke;
    if (typeof b.padding === 'number') css.padding = `${b.padding}px`;
    between = Boolean(b.between);
  }
  if (
    keys.has('paragraphShading') &&
    isString(node.paragraphShading) &&
    !isUnsafeCssValue(node.paragraphShading)
  ) {
    css['background-color'] = node.paragraphShading;
  }
  return { between, css, stroke };
}

export function decodeParagraphStyle(
  css: Css,
  keys: { has: (k: string) => boolean },
  between: boolean,
  betweenStroke?: string,
  clipboard = false
) {
  if (css === NO_CSS && !between) return {};
  const props: Record<string, unknown> = {};
  const bg = css['background-color'];
  if (
    keys.has('paragraphShading') &&
    bg &&
    bg !== 'transparent' &&
    !(clipboard && canvasWhite(bg))
  ) {
    props.paragraphShading = bg;
  }
  if (keys.has('paragraphBorder')) {
    const border: Record<string, unknown> = {};
    for (const s of [...SIDES, 'between'] as const) {
      const m = BORDER_RE.exec(
        (s === 'between' && between ? betweenStroke : css[`border-${s}`]) ?? ''
      );
      if (m && !isUnsafeCssValue(m[4])) {
        Object.assign(border, {
          [s]: true,
          color: m[4],
          style: m[3],
          width: px(m[1], m[2]),
        });
      }
    }
    if (border.width) {
      if (between) border.between = true;
      const pad = /^([\d.]+)(px|pt)$/.exec(css.padding ?? '');
      if (pad) border.padding = px(pad[1], pad[2]);
      props.paragraphBorder = border;
    }
  }
  return props;
}

const HTML_NS = 'http://www.w3.org/1999/xhtml';
/*#__PURE__*/
const CLOSED_STYLE_TAGS = words(
  'math noscript script style svg template textarea title'
);
type StyleDecl = Readonly<{ important: boolean; raw: string }>;
type StyleMatch = StyleDecl & Readonly<{ place: number; specificity: number }>;
const isScreenMedia = (m: string | null) =>
  !m?.trim() ||
  m.split(',').some((q) => /^\s*(?:only\s+)?(?:all|screen)\s*$/i.test(q));
const readDecls = (block: string, isSheet: boolean): StyleDecl[] =>
  CS.splitCssDeclarations(block, {
    maxItems: 256,
    skipNestedBlocks: true,
  }).flatMap((part) => {
    const p = CS.parseCssDeclaration(part);
    return !p || (isSheet && CS.isResourceBearingCss(p.value))
      ? []
      : [{ important: p.important, raw: `${p.property}: ${p.value}` }];
  });
const visitHtmlEls = (
  parent: Node,
  each: (el: Element, raw: Element) => boolean
): void => {
  for (let raw: Node | null = real(parent).firstChild; raw;) {
    const node = real(raw);
    const next = node.nextSibling;
    if (node.nodeType === 1) {
      const el = node as Element;
      if (
        (el.namespaceURI === null || el.namespaceURI === HTML_NS) &&
        each(el, raw as Element)
      ) {
        visitHtmlEls(raw, each);
      }
    }
    raw = next;
  }
};

/** Inlines matching `<style>` rules into element `style` attributes within parse limits. */
export const inlineHtmlDocumentStyleRules = (
  target: Node,
  limits?: Partial<HtmlParseLimits>,
  { removeStyleNodes = true }: Readonly<{ removeStyleNodes?: boolean }> = {}
) => {
  const [sheets, nodes]: [string[], Element[]] = [[], []];
  visitHtmlEls(target, (el) => {
    const tag = el.localName.toLowerCase();
    if (tag === 'style') {
      nodes.push(el);
      if (
        /^\s*(?:text\/css\s*)?$/i.test(el.getAttribute('type') ?? '') &&
        el.getAttribute('disabled') === null &&
        isScreenMedia(el.getAttribute('media'))
      ) {
        sheets.push(el.textContent ?? '');
      }
    }
    return !CLOSED_STYLE_TAGS.has(tag);
  });
  const rules: Array<{
    declarations: readonly StyleDecl[];
    selectors: readonly Selector[];
  }> = [];
  const readSheet = (css: string, depth: number) => {
    for (let at = 0; at < css.length && rules.length < 4000;) {
      while (at < css.length && /[\s}]/.test(css[at])) at += 1;
      if (at >= css.length) return;
      const start = at;
      const brace = css.indexOf('{', at);
      const semi = css[at] === '@' ? css.indexOf(';', at) : -1;
      if (brace === -1 || (semi !== -1 && semi < brace)) {
        at = semi === -1 ? css.length : semi + 1;
        continue;
      }
      const end = CS.skipBalancedCssBlock(css, brace);
      const head = css.slice(start, brace).trim();
      const body = css.slice(
        brace + 1,
        end > brace + 1 && css[end - 1] === '}' ? end - 1 : end
      );
      at = end;
      if (head.startsWith('@')) {
        const media = /^@media(?=\s|$)([^]*)$/i.exec(head);
        if (media && depth < 8 && isScreenMedia(media[1])) {
          readSheet(body, depth + 1);
        }
        continue;
      }
      const declarations = readDecls(body, true);
      const selectors = declarations.length
        ? CS.splitCssTopLevel(head, ',', 64).flatMap(
            (p) => parseSelector(p) ?? []
          )
        : [];
      if (selectors.length) rules.push({ declarations, selectors });
    }
  };
  let left = limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
  for (const sheet of sheets) {
    if (left <= 0) break;
    const css =
      getHtmlByteLength(sheet) > left
        ? sheet.slice(0, left).replace(/[\uD800-\uDBFF]$/, '')
        : sheet;
    left -= getHtmlByteLength(css);
    readSheet(CS.stripCssComments(css, { stripHtmlDelimiters: true }), 0);
  }
  const budget = { left: rules.length ? 500_000 : 0 };
  let [declared, inlined] = [0, 0];
  if (rules.length) {
    const index = new Map<string, Element[]>();
    const file = (k: string, el: Element) =>
      getOrInit(index, k, () => []).push(el);
    visitHtmlEls(target, (el, raw) => {
      const tag = el.localName.toLowerCase();
      if (CLOSED_STYLE_TAGS.has(tag)) return false;
      file('*', raw);
      file(tag, raw);
      if (el.getAttribute('id')) file(`#${el.getAttribute('id')}`, raw);
      for (const name of new Set(el.getAttribute('class')?.split(/\s+/))) {
        if (name) file(`.${name}`, raw);
      }
      return true;
    });
    const found = new Map<Element, StyleMatch[]>();
    const spent = () => budget.left <= 0 || declared >= 200_000;
    for (const { declarations, selectors } of rules) {
      let matched = 0;
      for (const sel of selectors) {
        const key = sel.last.ids[0]
          ? `#${sel.last.ids[0]}`
          : sel.last.classes[0]
            ? `.${sel.last.classes[0]}`
            : (sel.last.tag ?? '*');
        const matches = createMatcher(sel, budget);
        for (const el of index.get(key) ?? []) {
          if (spent() || matched >= 20_000) break;
          if (!matches(el)) continue;
          matched += 1;
          const all = getOrInit(found, el, () => []);
          for (const decl of declarations) {
            if (spent()) break;
            budget.left -= 1;
            all.push({
              ...decl,
              place: declared,
              specificity: sel.specificity,
            });
            declared += 1;
          }
        }
      }
    }
    for (const [raw, matches] of found) {
      const el = real(raw);
      matches.sort(
        (a, b) => a.specificity - b.specificity || a.place - b.place
      );
      const own = el.getAttribute('style');
      const css = own?.trim() ? CS.stripCssComments(own) : '';
      const inline = readDecls(css, false);
      const wr = (all: readonly StyleDecl[], imp: boolean) =>
        all
          .filter((d) => d.important === imp)
          .map(({ raw: r }) => (imp ? `${r} !important` : r));
      const lost =
        own &&
        CS.isResourceBearingCss(own) &&
        !CS.isResourceBearingCss(inline.map((d) => d.raw).join('; '))
          ? [css.trim()]
          : [];
      const style = [
        ...wr(matches, false),
        ...wr(inline, false),
        ...lost,
        ...wr(matches, true),
        ...wr(inline, true),
      ].join('; ');
      if (style && inlined + style.length <= 5 * 1024 * 1024) {
        inlined += style.length;
        el.setAttribute('style', style);
      }
    }
  }
  if (removeStyleNodes) nodes.forEach((n) => n.remove());
  return {
    evalSteps: rules.length ? 500_000 - budget.left : 0,
    inlinedStyleBytes: inlined,
    matchedDeclarations: declared,
  };
};
