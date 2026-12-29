import type { Scope } from './engine/read';
import { htmlInlineMarks, isShade } from './html-inline-style';
import {
  createStyleReader,
  elementView,
  type HtmlCodecLoss,
  isRawSpace,
  MARK_TAGS,
  matchesHtml,
} from './html-parse.rules.internal';
import { decodeParagraphStyle } from './paragraph-style';
import type { HtmlCodec, HtmlCodecs } from './registry';

export type Own = Readonly<Record<string, unknown>>;

/** Something in the source that the document cannot hold. */
export type HtmlLoss = HtmlCodecLoss &
  Readonly<{
    attribute?: string;
    owner: string;
    /** The place of each element around it, and its own, among their siblings. */
    path?: readonly number[];
    tag?: string;
  }>;

/** What holds for the whole source. */
interface ReadContext {
  readonly codecs: HtmlCodecs | null;
  /** How an indent is measured, when the editor has any. */
  readonly indent: Readonly<{
    indentMax: number;
    offset: number;
    unit: string;
  }> | null;
  readonly isClipboard: boolean;
  /** Google Docs gives each text a style, also text that looks like all other. */
  readonly isGoogleDocs: boolean;
  readonly known: ReadonlySet<string>;
  readonly report: (loss: HtmlLoss) => void;
  readonly source: string;
  readonly stateOf: (pluginKey: string) => unknown;
}

export interface ReadScope extends Scope {
  /** The depth of a list that starts here. */
  readonly depth: number;
  /** The level of the heading around, or -1 for one that the editor does not know. */
  readonly heading: number;
  readonly isCode: boolean;
  readonly isPre: boolean;
  readonly isRtl: boolean;
  /** Whether a color stands around the text, on which black says something. */
  readonly isShaded: boolean;
  /** The list that a list inside of its items goes on with. */
  readonly listId?: string;
  readonly weight: number;
}

/** Plate's own attributes. */
export const OWN = 'data-editor-html-';
/** Values that only say what holds without them. */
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

export const integerOf = (value?: string | null): number | undefined => {
  const integer = value ? Number(value) : Number.NaN;
  return Number.isSafeInteger(integer) ? integer : undefined;
};
export const positiveOf = (value?: string | null): number | undefined => {
  const number = value ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
};
export const hasClass = (element: Element, name: string): boolean =>
  element.getAttribute('class')?.split(/\s+/).includes(name) ?? false;

/** A line height without a unit. */
const ratioOf = (value: string): number => {
  const parts = /^\+?((?:\d*\.)?\d+)(?:e([+-]?\d+))?(%|em)?$/i.exec(value);
  if (!parts) return 0;
  const [, digits, exponent = '0', unit] = parts;
  const ratio = Number(
    `${digits}e${Number(exponent) - (unit === '%' ? 2 : 0)}`
  );
  return Number.isFinite(ratio) ? ratio : 0;
};

/** Reads what the attributes of an element say about its block and its text. */
export const createPropertyReader = (
  context: ReadContext,
  hasBlocks: (element: Element) => boolean
) => {
  const { codecs, indent, isClipboard, isGoogleDocs, known, report } = context;
  const cssOf = createStyleReader();

  /** The codecs that take an element, the first ones first. */
  const codecsOf = (
    element: Element,
    tag: string,
    kind: HtmlCodec['kind']
  ): readonly HtmlCodec[] => {
    if (!codecs) return NO_CODECS;
    const { any, bare } = codecs.byTag.get(tag) ?? codecs.otherTags;
    const all = (element.hasAttributes() ? any : bare)[kind];
    if (!all.length) return all;
    const facts = {
      css: () => cssOf(element),
      get: (name: string) => element.getAttribute(name),
    };
    return all.filter(({ match }) => matchesHtml(match, tag, facts));
  };
  const valueOf = (
    codec: HtmlCodec,
    element: Element,
    tag: string
  ): unknown => {
    const { source: html, stateOf } = context;
    const view = elementView(element);
    try {
      return codec.decode
        ? codec.decode({
            element: view,
            html,
            pluginState: stateOf(codec.pluginKey) ?? codec.pluginState,
            preserve: () => {},
            tag,
          })
        : codec.deserialize?.(view, { html, tag });
    } catch {
      return undefined;
    }
  };

  const lengthOf = (value?: string): number => {
    const parts = /^(-?(?:\d*\.)?\d+)(px|em|rem|pt|in|cm|mm)?$/i.exec(
      value?.trim() ?? ''
    );
    if (!parts) return 0;
    const pixels = PIXELS.get(parts[2]?.toLowerCase()) ?? 1;
    return (Number(parts[1]) * pixels) / (PIXELS.get(indent?.unit ?? '') ?? 1);
  };
  const indentOf = (element: Element, { isRtl }: ReadScope): Own => {
    if (!indent || !element.hasAttributes()) return {};
    const css = cssOf(element);
    // The margins of a box that floats keep the text beside it away.
    const isFloating = /^(?:left|right|inline-(?:start|end))$/.test(
      css.float ?? ''
    );
    const sideOf = (side: string): number =>
      isFloating ? 0 : lengthOf(css[`margin-${side}`]);
    const margin = sideOf('inline-start') || sideOf(isRtl ? 'right' : 'left');
    const end = sideOf('inline-end') || sideOf(isRtl ? 'left' : 'right');
    const line = lengthOf(css['text-indent']);
    const start = positiveOf(element.getAttribute(`${OWN}indent-start`));
    const level =
      integerOf(
        element.getAttribute(`${OWN}indent`) ??
          element.getAttribute('data-indent')
      ) ?? Math.round(margin / indent.offset);
    const hasLevel =
      Number.isSafeInteger(level) && level > 0 && indent.indentMax > 0;
    return {
      ...(start
        ? { indentStart: start }
        : hasLevel && { indent: Math.min(level, indent.indentMax) }),
      ...(end > 0 && { indentEnd: end }),
      ...(line && { firstLineIndent: line }),
    };
  };

  /** Line height and the space around a block, which one plugin owns. */
  const spacingOf = (element: Element, tag: string): Own => {
    const css = cssOf(element);
    const spacing: Record<string, number> = {};
    const height = css['line-height']?.trim();
    const ratio = height ? ratioOf(height) : 0;
    if (ratio > 0) spacing.lineHeight = ratio;
    else if (height && !NO_VALUE.test(height)) {
      report({
        kind: 'style',
        message: `HTML line height "${height}" is not a positive number, percent or em value; it was omitted.`,
        owner: 'lineHeight',
        tag,
      });
    }
    for (const [key, side, name] of [
      ['spaceBefore', 'top', 'before'],
      ['spaceAfter', 'bottom', 'after'],
    ]) {
      const given = element.getAttribute(`${OWN}space-${name}`);
      const margin =
        given === null && !isGoogleDocs && !known.has('list')
          ? /^(\d+(?:\.\d+)?)(px|pt)$/i.exec(css[`margin-${side}`] ?? '')
          : null;
      const space = margin
        ? Number(margin[1]) * (margin[2] === 'pt' ? 4 / 3 : 1)
        : Number(given ?? Number.NaN);
      if (Number.isFinite(space) && space >= 0) {
        spacing[key] = Math.min(1000, space);
      }
    }
    return spacing;
  };
  const alignmentOf = (element: Element, tag: string): string | undefined => {
    const css = cssOf(element);
    const given = css['text-align']?.trim();
    if (!given) return undefined;
    const align = given.toLowerCase().replace(/^-(?:webkit|moz)-/, '');
    if (/^(?:left|right|center|justify|start|end)$/.test(align)) {
      const isComputed =
        isClipboard &&
        (css['-webkit-text-stroke-width'] || css['font-variant-ligatures']);
      return align === 'start' && isComputed ? undefined : align;
    }
    if (!NO_VALUE.test(align)) {
      report({
        kind: 'style',
        message: `Unsupported text-align "${given}".`,
        owner: 'textAlign',
        tag,
      });
    }
    return undefined;
  };

  /** The properties of the block that an element makes. */
  const propsOf = (
    element: Element,
    tag: string,
    scope: ReadScope,
    readsIndent = true
  ): Own => {
    const own = codecsOf(element, tag, 'property');
    if (!own.length && !element.hasAttributes()) return {};
    const css = cssOf(element);
    const props: Record<string, unknown> = {};
    const bookmark = element.getAttribute('data-bookmark');
    if (bookmark && known.has('bookmark')) props.bookmark = bookmark;
    if (tag === 'p') {
      Object.assign(
        props,
        decodeParagraphStyle(
          css,
          known,
          element.getAttribute(`${OWN}paragraph-border-between`) === 'true',
          element.getAttribute(`${OWN}paragraph-border-stroke`) ?? undefined,
          isClipboard
        )
      );
    }
    if (known.has('lineHeight')) Object.assign(props, spacingOf(element, tag));
    if (known.has('textAlign') || known.has('align')) {
      const align = alignmentOf(element, tag);
      if (align) props.textAlign = align;
    }
    if (known.has('pageFlow')) {
      const keeps = element.getAttribute('data-editor-keep-with-next');
      if (keeps === 'true' || keeps === 'false') {
        props.keepWithNext = keeps === 'true';
      } else if (css['break-after'] === 'avoid') props.keepWithNext = true;
    }
    if (readsIndent) Object.assign(props, indentOf(element, scope));
    for (const codec of own) {
      const { key, match } = codec;
      const value = valueOf(codec, element, tag);
      if (value === undefined) continue;
      if (match.some(({ asksStyle }) => asksStyle) && hasBlocks(element)) {
        report({ kind: 'style', message: `Dropped ${key}.`, owner: key, tag });
      } else props[key] = value;
    }
    return props;
  };

  /** The scope inside an element, with the marks that its tag and style give. */
  const styled = (
    element: Element,
    tag: string,
    scope: ReadScope,
    isSemantic = true
  ): ReadScope => {
    const { heading, isCode, marks: outer } = scope;
    let { isShaded, marks, weight } = scope;
    for (const codec of codecsOf(element, tag, 'mark')) {
      const value = valueOf(codec, element, tag);
      if (value !== undefined && value !== null && value !== false) {
        marks = { ...marks, [codec.key]: value };
      }
    }
    const css = cssOf(element);
    const script = tag === 'sub' || tag === 'sup' ? tag : undefined;
    const isUnknown = tag === 'mark' && !known.has('highlight');
    const semantic =
      isSemantic && !isUnknown && !(isCode && tag === 'code')
        ? MARK_TAGS.get(tag)
        : undefined;
    if (semantic || script || element.hasAttribute('style')) {
      const holdsShade =
        tag === 'td' ||
        tag === 'th' ||
        (tag === 'p' &&
          (known.has('paragraphShading') || known.has('backgroundColor')));
      isShaded ||= holdsShade && isShade(css);
      const read = htmlInlineMarks(marks, tag, semantic, css, known, {
        clipboard: isClipboard,
        docs: isGoogleDocs,
        heading,
        inherited: weight,
        shaded: isShaded,
        tab: hasClass(element, 'Apple-tab-span'),
      });
      const next: Record<string, unknown> = read.marks;
      weight = read.computed;
      if (script) next.script = script;
      if (
        isClipboard &&
        !isGoogleDocs &&
        outer.backgroundColor &&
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
      const { backgroundColor: _, ...rest } = marks;
      marks = rest;
    }
    return marks === outer && weight === scope.weight
      ? scope
      : { ...scope, isShaded, marks, weight };
  };

  /** The scope inside an element, with the spaces and direction that it sets. */
  const entered = (element: Element, scope: ReadScope): ReadScope => {
    const dir = element.getAttribute('dir');
    const isPre = isRawSpace(cssOf(element), scope.isPre);
    const isRtl = dir === null ? scope.isRtl : dir.toLowerCase() === 'rtl';
    return isPre === scope.isPre && isRtl === scope.isRtl
      ? scope
      : { ...scope, isPre, isRaw: isPre || scope.isCode, isRtl };
  };

  /** Reports Plate's own attributes that no plugin of this editor reads. */
  const reportUnknown = (element: Element, tag: string): void => {
    for (const name of element.getAttributeNames()) {
      if (!name.startsWith(OWN)) continue;
      const key = name.slice(OWN.length);
      const isKnown =
        (known.has('list') && /^(?:list-|checked$)/.test(key)) ||
        (indent && /^indent(?:-start)?$/.test(key)) ||
        (known.has('paragraphBorder') &&
          /^paragraph-border-(?:between|stroke)$/.test(key)) ||
        (known.has('lineHeight') && /^space-(?:before|after)$/.test(key)) ||
        (known.has('codeBlock') && /^(?:code-|language$)/.test(key)) ||
        (known.has('columnGroup') && /^column(?:-group|-width)?$/.test(key));
      if (isKnown) continue;
      report({
        attribute: name,
        kind: 'attribute',
        message: `No HTML mapping represents attribute "${name}" on <${tag}>; it was omitted.`,
        owner: 'core:html',
        tag,
      });
    }
  };

  return {
    codecsOf,
    cssOf,
    entered,
    indentOf,
    propsOf,
    reportUnknown,
    styled,
  };
};

export type PropertyReader = ReturnType<typeof createPropertyReader>;
