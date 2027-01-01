import { type Editor, isElementNode } from '../core';
import { indentTargetTypes, resolveIndentOptions } from './engine/list';
import {
  hasClass,
  integerOf,
  OWN,
  type Own,
  positiveOf,
  type ReadScope,
} from './lists-tables';
import { createStateReader, type HtmlCodec, type HtmlCodecs } from './registry';
import {
  createStyleReader,
  decodeParagraphStyle,
  elementView,
  type HtmlCodecLoss,
  htmlInlineMarks,
  isRawSpace,
  isShade,
  MARK_TAGS,
  matchesHtml,
  NO_CSS,
} from './style';

const NO_VALUE = /^(?:inherit|initial|revert(?:-layer)?|unset)$/i;
const NO_CODECS: readonly HtmlCodec[] = [];
const PIXELS = new Map([
  ['cm', 96 / 2.54],
  ['em', 16],
  ['in', 96],
  ['mm', 96 / 25.4],
  ['pt', 96 / 72],
  ['px', 1],
  ['rem', 16],
]);

export type HtmlLoss = HtmlCodecLoss &
  Readonly<{
    attribute?: string;
    owner: string;
    path?: readonly number[];
    tag?: string;
  }>;

export const without = (own: Own, name: string): Own => {
  if (!(name in own)) return own;
  const { [name]: _, ...rest } = own;
  return rest;
};

const ratioOf = (v: string): number => {
  const m = /^\+?((?:\d*\.)?\d+)(?:e([+-]?\d+))?(%|em)?$/i.exec(v);
  if (!m) return 0;
  const r = Number(`${m[1]}e${Number(m[2] ?? '0') - (m[3] === '%' ? 2 : 0)}`);
  return Number.isFinite(r) ? r : 0;
};

export function createHtmlPropReaders(args: {
  readonly codecs: HtmlCodecs | null;
  readonly editor?: Editor;
  readonly hasBlocks: () => (el: Element) => boolean;
  readonly isClipboard: boolean;
  readonly isGoogleDocs: boolean;
  readonly known: ReadonlySet<string>;
  readonly report: (loss: HtmlLoss) => void;
  readonly source: string;
}) {
  const {
    codecs,
    editor,
    hasBlocks,
    isClipboard,
    isGoogleDocs,
    known,
    report,
    source,
  } = args;
  const opts = (k: string): Readonly<Record<string, unknown>> =>
    codecs?.options.get(k) ?? {};
  const [indentOpts, listOpts] = [opts('indent'), opts('list')];
  const typesOf = (o: Readonly<Record<string, unknown>>) =>
    o.targetPlugins ? indentTargetTypes(o) : undefined;
  const listTypes = new Set(typesOf(listOpts) ?? ['paragraph', 'image']);
  const indentTypes = new Set(typesOf(indentOpts) ?? listTypes);
  const indent = known.has('indent') ? resolveIndentOptions(indentOpts) : null;
  const stateOf = createStateReader(editor);
  const cssOf = createStyleReader();

  const codecsOf = (
    el: Element,
    tag: string,
    kind: HtmlCodec['kind']
  ): readonly HtmlCodec[] => {
    if (!codecs || !codecs.hasReaders) return NO_CODECS;
    const entry = codecs.byTag.get(tag) ?? codecs.otherTags;
    if (!entry.any[kind].length) return NO_CODECS;
    const all = (el.hasAttributes() ? entry.any : entry.bare)[kind];
    if (!all.length) return all;
    const facts = {
      css: () => cssOf(el),
      get: (n: string) => el.getAttribute(n),
    };
    return all.filter(({ match }) => matchesHtml(match, tag, facts));
  };

  const valueOf = (codec: HtmlCodec, el: Element, tag: string): unknown => {
    const view = elementView(el);
    try {
      return codec.decode
        ? codec.decode({
            element: view,
            html: source,
            pluginState: stateOf(codec.pluginKey) ?? codec.pluginState,
            preserve: () => {},
            tag,
          })
        : codec.deserialize?.(view, { html: source, tag });
    } catch {
      return undefined;
    }
  };

  const lengthOf = (v?: string): number => {
    const m = /^(-?(?:\d*\.)?\d+)(px|em|rem|pt|in|cm|mm)?$/i.exec(
      v?.trim() ?? ''
    );
    return m
      ? (Number(m[1]) * (PIXELS.get(m[2]?.toLowerCase()) ?? 1)) /
          (PIXELS.get(indent?.unit ?? '') ?? 1)
      : 0;
  };

  const indentOf = (el: Element, { isRtl }: ReadScope): Own => {
    if (!indent || !el.hasAttributes()) return {};
    const css = cssOf(el);
    const isFloat = /^(?:left|right|inline-(?:start|end))$/.test(
      css.float ?? ''
    );
    const side = (s: string) => (isFloat ? 0 : lengthOf(css[`margin-${s}`]));
    const margin = side('inline-start') || side(isRtl ? 'right' : 'left');
    const end = side('inline-end') || side(isRtl ? 'left' : 'right');
    const line = lengthOf(css['text-indent']);
    const start = positiveOf(el.getAttribute(`${OWN}indent-start`));
    const level =
      integerOf(
        el.getAttribute(`${OWN}indent`) ?? el.getAttribute('data-indent')
      ) ?? Math.round(margin / indent.offset);
    return {
      ...(start
        ? { indentStart: start }
        : Number.isSafeInteger(level) &&
          level > 0 &&
          indent.indentMax > 0 && {
            indent: Math.min(level, indent.indentMax),
          }),
      ...(end > 0 && { indentEnd: end }),
      ...(line && { firstLineIndent: line }),
    };
  };

  const propsOf = (
    el: Element,
    tag: string,
    scope: ReadScope,
    readsIndent = true
  ): Own => {
    const own = codecsOf(el, tag, 'property');
    if (!own.length && !el.hasAttributes()) return {};
    const css = cssOf(el);
    const props: Record<string, unknown> = {};
    const bookmark = el.getAttribute('data-bookmark');
    if (bookmark && known.has('bookmark')) props.bookmark = bookmark;
    if (tag === 'p') {
      Object.assign(
        props,
        decodeParagraphStyle(
          css,
          known,
          el.getAttribute(`${OWN}paragraph-border-between`) === 'true',
          el.getAttribute(`${OWN}paragraph-border-stroke`) ?? undefined,
          isClipboard
        )
      );
    }
    if (known.has('lineHeight')) {
      const h = css['line-height']?.trim();
      const ratio = h ? ratioOf(h) : 0;
      if (ratio > 0) props.lineHeight = ratio;
      else if (h && !NO_VALUE.test(h)) {
        report({
          kind: 'style',
          message: `HTML line height "${h}" is not a positive number, percent or em value; it was omitted.`,
          owner: 'lineHeight',
          tag,
        });
      }
      for (const [key, side, name] of [
        ['spaceBefore', 'top', 'before'],
        ['spaceAfter', 'bottom', 'after'],
      ]) {
        const given = el.getAttribute(`${OWN}space-${name}`);
        const margin =
          given === null && !isGoogleDocs && !known.has('list')
            ? /^(\d+(?:\.\d+)?)(px|pt)$/i.exec(css[`margin-${side}`] ?? '')
            : null;
        const space = margin
          ? Number(margin[1]) * (margin[2] === 'pt' ? 4 / 3 : 1)
          : Number(given ?? Number.NaN);
        if (Number.isFinite(space) && space >= 0) {
          props[key] = Math.min(1000, space);
        }
      }
    }
    if (known.has('textAlign') || known.has('align')) {
      const given = css['text-align']?.trim();
      if (given) {
        const align = given.toLowerCase().replace(/^-(?:webkit|moz)-/, '');
        if (/^(?:left|right|center|justify|start|end)$/.test(align)) {
          if (
            !(
              align === 'start' &&
              isClipboard &&
              (css['-webkit-text-stroke-width'] ||
                css['font-variant-ligatures'])
            )
          ) {
            props.textAlign = align;
          }
        } else if (!NO_VALUE.test(align)) {
          report({
            kind: 'style',
            message: `Unsupported text-align "${given}".`,
            owner: 'textAlign',
            tag,
          });
        }
      }
    }
    if (known.has('pageFlow')) {
      const keeps = el.getAttribute('data-editor-keep-with-next');
      if (keeps === 'true' || keeps === 'false') {
        props.keepWithNext = keeps === 'true';
      } else if (css['break-after'] === 'avoid') props.keepWithNext = true;
    }
    if (readsIndent) Object.assign(props, indentOf(el, scope));
    for (const codec of own) {
      const val = valueOf(codec, el, tag);
      if (val === undefined) continue;
      if (codec.match.some(({ asksStyle }) => asksStyle) && hasBlocks()(el)) {
        report({
          kind: 'style',
          message: `Dropped ${codec.key}.`,
          owner: codec.key,
          tag,
        });
      } else props[codec.key] = val;
    }
    return props as Own;
  };

  const styled = (
    el: Element,
    tag: string,
    scope: ReadScope,
    isSemantic = true
  ): ReadScope => {
    const { heading, isCode, marks: outer } = scope;
    let { isShaded, marks, weight } = scope;
    const hasAttrs = el.hasAttributes();
    let copiedMarks: Record<string, unknown> | null = null;
    for (const codec of codecsOf(el, tag, 'mark')) {
      const val = valueOf(codec, el, tag);
      if (val !== undefined && val !== null && val !== false) {
        if (!copiedMarks) copiedMarks = { ...marks };
        copiedMarks[codec.key] = val;
      }
    }
    if (copiedMarks) marks = copiedMarks;
    const script = tag === 'sub' || tag === 'sup' ? tag : undefined;
    const semantic =
      isSemantic &&
      !(tag === 'mark' && !known.has('highlight')) &&
      !(isCode && tag === 'code')
        ? MARK_TAGS.get(tag)
        : undefined;
    const hasStyle = hasAttrs && el.hasAttribute('style');
    if (semantic || script || hasStyle) {
      const css = hasStyle ? cssOf(el) : NO_CSS;
      isShaded ||=
        hasStyle &&
        (tag === 'td' ||
          tag === 'th' ||
          (tag === 'p' &&
            (known.has('paragraphShading') || known.has('backgroundColor')))) &&
        isShade(css);
      const read = htmlInlineMarks(marks, tag, semantic, css, known, {
        clipboard: isClipboard,
        docs: isGoogleDocs,
        heading,
        inherited: weight,
        shaded: isShaded,
        tab: hasAttrs && hasClass(el, 'Apple-tab-span'),
      });
      const next: Record<string, unknown> = read.marks;
      weight = read.computed;
      if (script) next.script = script;
      if (
        isClipboard &&
        !isGoogleDocs &&
        outer.backgroundColor &&
        hasStyle &&
        css['background-color']?.trim().toLowerCase() === 'transparent'
      ) {
        next.backgroundColor = outer.backgroundColor;
      }
      if (isCode && !outer.code) delete next.code;
      marks = next;
    }
    if (
      tag === 'p' &&
      marks.backgroundColor !== undefined &&
      known.has('paragraphShading')
    ) {
      marks = without(marks as Own, 'backgroundColor');
    }
    return marks === outer && weight === scope.weight
      ? scope
      : { ...scope, isShaded, marks, weight };
  };

  const entered = (el: Element, scope: ReadScope): ReadScope => {
    if (!el.hasAttributes()) return scope;
    const dir = el.getAttribute('dir');
    const isPre = isRawSpace(cssOf(el), scope.isPre);
    const isRtl = dir === null ? scope.isRtl : dir.toLowerCase() === 'rtl';
    return isPre === scope.isPre && isRtl === scope.isRtl
      ? scope
      : { ...scope, isPre, isRaw: isPre || scope.isCode, isRtl };
  };

  const reportUnknown = (el: Element, tag: string): void => {
    if (!el.hasAttributes()) return;
    for (const name of el.getAttributeNames()) {
      if (!name.startsWith(OWN)) continue;
      const k = name.slice(OWN.length);
      const ok =
        (known.has('list') && /^(?:list-|checked$)/.test(k)) ||
        (indent && /^indent(?:-start)?$/.test(k)) ||
        (known.has('paragraphBorder') &&
          /^paragraph-border-(?:between|stroke)$/.test(k)) ||
        (known.has('lineHeight') && /^space-(?:before|after)$/.test(k)) ||
        (known.has('codeBlock') && /^(?:code-|language$)/.test(k)) ||
        (known.has('columnGroup') && /^column(?:-group|-width)?$/.test(k));
      if (!ok) {
        report({
          attribute: name,
          kind: 'attribute',
          message: `No HTML mapping represents attribute "${name}" on <${tag}>; it was omitted.`,
          owner: 'core:html',
          tag,
        });
      }
    }
  };

  return {
    codecsOf,
    cssOf,
    entered,
    indent,
    indentOf,
    indentTypes,
    listTypes,
    propsOf,
    reportUnknown,
    stateOf,
    styled,
    valueOf,
  };
}

export const withoutColumns = (
  nodes: ReadonlyArray<import('../core').NodeJSON>
): Array<import('../core').NodeJSON> =>
  nodes.flatMap((n) =>
    !isElementNode(n)
      ? [n]
      : n.type === 'columnGroup' || n.type === 'column'
        ? withoutColumns(n.children)
        : [{ ...n, children: withoutColumns(n.children) }]
  );
