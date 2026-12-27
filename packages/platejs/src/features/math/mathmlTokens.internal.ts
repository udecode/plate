import {
  once,
  tables,
  withoutPrototype,
  MATHML_TEX_ASCII_ITSELF,
  MATHML_TEX_STYLE_EM_SCALES,
  type MathmlTexName,
  type MathmlTexPick,
} from './mathmlTexSymbols.internal';
/** Structural attribute shape accepted by the DOM-free MathML-to-TeX converter. */
export interface MathmlAttrLike {
  readonly name: string;
  readonly value: string;
}

/** Structural node shape accepted by the DOM-free MathML-to-TeX converter. */
export interface MathmlNodeLike {
  readonly nodeType: number;
  readonly textContent: string | null;
}

/** Structural element shape accepted by the DOM-free MathML-to-TeX converter. */
export interface MathmlElementLike extends MathmlNodeLike {
  readonly attributes: ArrayLike<MathmlAttrLike> & Iterable<MathmlAttrLike>;
  readonly childNodes: ArrayLike<MathmlNodeLike> & Iterable<MathmlNodeLike>;
  readonly children: ArrayLike<MathmlElementLike> & Iterable<MathmlElementLike>;
  readonly firstElementChild?: MathmlElementLike | null;
  readonly getAttribute: (name: string) => string | null;
  readonly localName: string;
}

/** Category of MathML formatting or symbol information omitted during TeX conversion. */
export type MathmlTexLoss =
  | 'color'
  | 'enclosure'
  | 'label'
  | 'size'
  | 'spacing'
  | 'stretch'
  | `maction <${string}>`
  | `symbol U+${string}`;

/** Disambiguated TeX command selected alongside alternative MathML spellings. */
export type MathmlTexChoice = {
  readonly name: MathmlTexName;
  readonly others: readonly MathmlTexName[];
};

/** Result of converting a MathML element tree into LaTeX or refusing unsupported markup. */
export type MathmlTex =
  | {
      readonly kind: 'approximate';
      readonly lost: readonly MathmlTexLoss[];
      readonly picks: readonly MathmlTexChoice[];
      readonly tex: string;
    }
  | {
      readonly kind: 'exact';
      readonly picks: readonly MathmlTexChoice[];
      readonly tex: string;
    }
  | { readonly element: MathmlElementLike; readonly kind: 'refused' };

export type Context = {
  readonly block: boolean;
  readonly displayStyle: boolean;
  readonly lost: Set<MathmlTexLoss>;
  readonly picks: Map<MathmlTexName, MathmlTexChoice>;
  readonly emScale: number | undefined;
};

export type Operator = {
  readonly displayLimits: boolean;
  readonly limitsTex: string;
  readonly tex: string;
};

export type Tex = {
  /** One `mo` token, which braces would give the spacing of a braced operator. */
  readonly bare?: boolean;
  readonly operator?: Operator;
  readonly positionalPair?: readonly [MathmlTexName, MathmlTexName];
  readonly tex: string;
  readonly unbraced?: string;
  readonly unit: boolean;
};

export class RefusalError extends Error {
  readonly element: MathmlElementLike;

  constructor(element: MathmlElementLike) {
    super(`<${element.localName}> has no TeX form`);
    this.name = 'RefusalError';
    this.element = element;
  }
}

export const refuse = (element: MathmlElementLike): never => {
  throw new RefusalError(element);
};

const INERT_ATTRIBUTE = /^(?:xmlns(?::.*)?|id|data-.*|aria-.*|intent|arg)$/u;
const SINGLE_TOKEN = /^(?:\\[A-Za-z]+|\\[^A-Za-z]|[^\\{}\s])$/u;
const PRINTABLE = /^[\p{L}\p{N}\p{P}\p{S}]$/u;
const KATEX_COLOR = /^(?:#[\da-f]{3}|#[\da-f]{6}|[a-z]+)$/iu;
export const INVISIBLE_OPERATOR = /^[\u2061-\u2064]$/u;
export const FENCE_TEXT = new Set('()[]{}|‖∣∥⟨⟩⌈⌉⌊⌋⟦⟧⟮⟯⦃⦄');
export const LARGE_OPERATOR_TEXT = new Set('∑∏∐∫∬∭∮∯∰⋀⋁⋂⋃⨀⨁⨂⨄⨆');
export const TALL_TAGS = new Set(['mfrac', 'mroot', 'msqrt', 'mtable']);
const OPENING_TEXT = new Set('([{⟨⌈⌊⟮⎰⟦⦃');
const CLOSING_TEXT = new Set(')]}⟩⌉⌋⟯⎱⟧⦄');
const POSITION_PAIRS = new Set(['\\lVert', '\\lvert']);
export const PRESENTATION_ENCODING =
  /^(?:mathml-presentation|application\/mathml-presentation\+xml)$/iu;
const MATH_ALPHANUMERIC_LETTERS = [
  'bold',
  'italic',
  'bold-italic',
  'script',
  'bold-script',
  'fraktur',
  'double-struck',
  'bold-fraktur',
  'sans-serif',
  'bold-sans-serif',
  'sans-serif-italic',
  'sans-serif-bold-italic',
  'monospace',
] as const;
const MATH_ALPHANUMERIC_DIGITS = [
  'bold',
  'double-struck',
  'sans-serif',
  'bold-sans-serif',
  'monospace',
] as const;

const symbolSignatures =
  /*#__PURE__*/
  once(() => {
    const result = new Map<string, string[]>();
    for (const [signature, texts] of Object.entries(tables().symbols)) {
      for (const text of texts) {
        result.set(text, [...(result.get(text) ?? []), signature]);
      }
    }
    return result;
  });
export const attributesOf = (element: MathmlElementLike) =>
  new Map(
    Array.from(element.attributes)
      .filter((attribute) => !INERT_ATTRIBUTE.test(attribute.name))
      .map((attribute) => [attribute.name, attribute.value])
  );

export const signatureOf = (
  tag: string,
  attributes: ReadonlyMap<string, string>
) =>
  [
    tag,
    ...[...attributes]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => `${name}="${value}"`),
  ].join(' ');

export const signature = (element: MathmlElementLike) =>
  signatureOf(element.localName, attributesOf(element));

export const without = (
  attributes: ReadonlyMap<string, string>,
  ...names: readonly string[]
) => new Map([...attributes].filter(([name]) => !names.includes(name)));

export const readOrRefuse = (
  element: MathmlElementLike,
  names: readonly string[]
) => {
  const attributes = attributesOf(element);
  for (const name of attributes.keys()) {
    if (name !== 'class' && !names.includes(name)) refuse(element);
  }
  return attributes;
};

export const childrenOf = (element: MathmlElementLike) => {
  for (const node of element.childNodes) {
    if (node.nodeType === 3 && !/^[\t\n\r ]*$/u.test(node.textContent ?? '')) {
      refuse(element);
    }
  }
  return Array.from(element.children);
};

export const exactly = (element: MathmlElementLike, count: number) => {
  const children = childrenOf(element);
  if (children.length !== count) refuse(element);
  return children;
};

export const isLeaf = (element: MathmlElementLike) =>
  element.children.length === 0;

/** A token's text as MathML draws it, with XML white space trimmed and collapsed. */
export const textOf = (element: MathmlElementLike) =>
  (element.textContent ?? '')
    .replaceAll(/^[\t\n\r ]+|[\t\n\r ]+$/gu, '')
    .replaceAll(/[\t\n\r ]+/gu, ' ');

export const isFunctionApplication = (element: MathmlElementLike | undefined) =>
  element?.localName === 'mo' &&
  isLeaf(element) &&
  textOf(element) === '\u2061';

export const pick = (entry: MathmlTexPick, context: Context) => {
  if (typeof entry === 'string') return entry;
  const [name, ...others] = entry;
  context.picks.set(name, { name, others });
  return name;
};

const codePoint = (ch: string) =>
  (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');

export const join = (parts: readonly string[]) =>
  parts.reduce(
    (tex, part) =>
      tex +
      (/\\[A-Za-z]+$/u.test(tex) && /^[A-Za-z]/u.test(part) ? ' ' : '') +
      part,
    ''
  );

export const group = (tex: string): Tex => ({
  tex: `{${tex}}`,
  unbraced: tex,
  unit: true,
});

export const unit = (tex: string): Tex => ({ tex, unit: true });

export const argument = (tex: Tex) => (tex.bare ? tex.tex : `{${tex.tex}}`);

/** An optional argument, braced unless it is plain, because KaTeX ends one at the first `]` outside braces. */
export const optional = (tex: string) =>
  /^(?:\\?[A-Za-z]+|\d+)$/u.test(tex) ? `[${tex}]` : `[{${tex}}]`;

export const scriptArgument = (tex: Tex) => {
  if (tex.bare || tex.unbraced !== undefined) return tex.tex;
  if (SINGLE_TOKEN.test(tex.tex) && !tex.tex.startsWith('\\')) return tex.tex;
  return `{${tex.tex}}`;
};

export const base = (tex: Tex) => {
  if (tex.tex === '') return '{}';
  return tex.unit ? tex.tex : `{${tex.tex}}`;
};

// KaTeX keeps the em scale in scripts, fractions and root indexes, and changes
// it only at a style or size switch.
export const scriptContext = (context: Context): Context => ({
  ...context,
  displayStyle: false,
});

/** KaTeX's `makeEm` rounds each width it writes to 4 decimals. */
const KATEX_EM_DIGITS = 4;
const MOST_LENGTH_DIGITS = 8;

export const roundTripEm = (width: number, context: Context) => {
  const { emScale } = context;
  const written = Number(width.toFixed(KATEX_EM_DIGITS));
  if (emScale === undefined) {
    context.lost.add('spacing');
    return `${written}em`;
  }
  for (let digits = 0; digits <= MOST_LENGTH_DIGITS; digits++) {
    const length = Number((width / emScale).toFixed(digits));
    if (Number((length * emScale).toFixed(KATEX_EM_DIGITS)) === written) {
      return `${length}em`;
    }
  }
  context.lost.add('spacing');
  return `${Number((width / emScale).toFixed(MOST_LENGTH_DIGITS))}em`;
};

export const styleEmScale = (
  name: MathmlTexName | undefined,
  context: Context
) =>
  name === undefined || context.emScale === undefined
    ? context.emScale
    : MATHML_TEX_STYLE_EM_SCALES[name];

export const styledContext = (
  style: MathmlElementLike,
  context: Context
): Context => {
  const switched = tables().sizes[signature(style)];
  const displaystyle = style.getAttribute('displaystyle');
  return {
    ...context,
    displayStyle:
      displaystyle === null ? context.displayStyle : displaystyle === 'true',
    emScale: styleEmScale(
      typeof switched === 'string' ? switched : switched?.[0],
      context
    ),
  };
};

/** JavaScript writes a number from this size up with an exponent, which TeX cannot read. */
const EXPONENT_FORM = 1e21;

export const emWidth = (value: string | undefined) => {
  if (value === undefined || !/^-?(?:\d+\.?\d*|\.\d+)em$/u.test(value)) {
    return undefined;
  }
  const width = Number.parseFloat(value);
  return Math.abs(width) < EXPONENT_FORM ? width : undefined;
};

const mathAlphanumeric = (ch: string, tag: string, context: Context) => {
  const code = ch.codePointAt(0) ?? 0;
  let variant: string | undefined;
  let letter: string | undefined;
  if (code >= 0x1_d4_00 && code < 0x1_d4_00 + 52 * 13) {
    const offset = code - 0x1_d4_00;
    variant = MATH_ALPHANUMERIC_LETTERS[Math.floor(offset / 52)];
    const index = offset % 52;
    letter = String.fromCodePoint(
      index < 26 ? 0x41 + index : 0x61 + index - 26
    );
  } else if (code >= 0x1_d7_ce && code <= 0x1_d7_ff) {
    const offset = code - 0x1_d7_ce;
    variant = MATH_ALPHANUMERIC_DIGITS[Math.floor(offset / 10)];
    letter = String(offset % 10);
  }
  if (variant === undefined || letter === undefined) return undefined;
  if (variant === 'italic' && /[A-Za-z]/u.test(letter)) return letter;
  const font =
    tables().fonts[
      `${/\d/u.test(letter) ? 'mn' : tag === 'mn' ? 'mi' : tag} mathvariant="${variant}"`
    ];
  return font === undefined ? undefined : `${pick(font, context)}{${letter}}`;
};

export const character = (
  element: MathmlElementLike,
  tag: string,
  ch: string,
  context: Context
): string => {
  const named = tables().math[tag]?.[ch];
  if (named !== undefined) return pick(named, context);
  if (/^[!-~]$/u.test(ch)) {
    return MATHML_TEX_ASCII_ITSELF.includes(ch) ? ch : refuse(element);
  }
  const signatures = symbolSignatures().get(ch);
  if (signatures !== undefined) {
    const chosen =
      signatures.find((key) => key.split(' ')[0] === tag) ?? signatures[0];
    return pick(tables().math[chosen][ch], context);
  }
  const alphanumeric = mathAlphanumeric(ch, tag, context);
  if (alphanumeric !== undefined) return alphanumeric;
  if (!PRINTABLE.test(ch)) refuse(element);
  context.lost.add(`symbol U+${codePoint(ch)}`);
  return ch;
};

/**
 * MathML Core draws an `mn` with no space around its signs, where TeX sets
 * `1,5` with a space after the comma and `1-2` with one around the minus.
 */
const numeral = (element: MathmlElementLike, ch: string, context: Context) => {
  if (/^[*+,:;<=>-]$/u.test(ch)) return `{${ch}}`;
  if (/\s/u.test(ch) || (/\p{L}/u.test(ch) && !/^[A-Za-z]$/u.test(ch))) {
    refuse(element);
  }
  const tex = character(element, 'mn', ch, context);
  return /^[\p{N}\u0020-\u007E]$/u.test(ch) ? tex : `{${tex}}`;
};

const letterByLetter = (
  element: MathmlElementLike,
  attributes: ReadonlyMap<string, string>,
  context: Context,
  text: string
): Tex => {
  const letters = Array.from(text, (ch) =>
    leaf(element, 'mi', attributes, context, ch)
  );
  return letters.length === 1
    ? letters[0]
    : { tex: join(letters.map((letter) => letter.tex)), unit: false };
};

/**
 * MathML Core draws an `mn`, `mo` or `mtext` upright, so its
 * `mathvariant="normal"` changes nothing, and draws an `mi` of more than one
 * character upright, as `mathvariant="normal"` does.
 */
export const tokenAttributes = (element: MathmlElementLike) => {
  const attributes = attributesOf(element);
  if (!isLeaf(element)) return attributes;
  if (
    element.localName !== 'mi' &&
    attributes.get('mathvariant') === 'normal'
  ) {
    attributes.delete('mathvariant');
  }
  if (element.localName !== 'mi' || attributes.has('mathvariant')) {
    return attributes;
  }
  const text = textOf(element);
  if (
    Array.from(text).length > 1 &&
    tables().math[signatureOf('mi', attributes)]?.[text] === undefined &&
    tables().math.mi?.[text] === undefined
  ) {
    attributes.set('mathvariant', 'normal');
  }
  return attributes;
};

const textCharacter = (
  element: MathmlElementLike,
  ch: string,
  context: Context
) => {
  const named = tables().text.mtext[ch] ?? tables().spaces.text.mtext[ch];
  if (named !== undefined) return pick(named, context);
  if (ch === ' ' || ch === '\u00A0') return '\\ ';
  if (/^[./@]$/u.test(ch)) return ch;
  if (!PRINTABLE.test(ch)) refuse(element);
  context.lost.add(`symbol U+${codePoint(ch)}`);
  return ch;
};

const longest = (
  text: string,
  at: number,
  entries: Readonly<Record<string, MathmlTexPick>> | undefined
) => {
  if (entries === undefined) return undefined;
  for (let length = Math.min(5, text.length - at); length > 0; length--) {
    const key = text.slice(at, at + length);
    if (entries[key] !== undefined) return { entry: entries[key], key };
  }
  return undefined;
};

export const textRun = (
  element: MathmlElementLike,
  text: string,
  context: Context
) => {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    const match =
      longest(text, at, tables().text.mtext) ??
      longest(text, at, tables().spaces.text.mtext);
    if (match !== undefined) {
      parts.push(pick(match.entry, context));
      at += match.key.length;
      continue;
    }
    const ch = String.fromCodePoint(text.codePointAt(at) ?? 0);
    parts.push(textCharacter(element, ch, context));
    at += ch.length;
  }
  return join(parts);
};

export const color = (value: string, body: Tex, context: Context): Tex => {
  if (KATEX_COLOR.test(value)) {
    return unit(`\\textcolor{${value}}{${body.tex}}`);
  }
  context.lost.add('color');
  return body;
};

const ATTRIBUTE_LOSSES: Readonly<Record<string, MathmlTexLoss | null>> =
  withoutPrototype({
    accent: null,
    fence: null,
    form: 'spacing',
    largeop: 'size',
    lspace: 'spacing',
    mathbackground: 'color',
    mathsize: 'size',
    maxsize: 'size',
    minsize: 'size',
    movablelimits: null,
    rspace: 'spacing',
    separator: null,
    stretchy: 'stretch',
    symmetric: 'stretch',
  });

export const leaf = (
  element: MathmlElementLike,
  tag: string,
  attributes: ReadonlyMap<string, string>,
  context: Context,
  text = textOf(element)
): Tex => {
  const key = signatureOf(tag, attributes);
  const named = tables().math[key]?.[text];
  if (named !== undefined) {
    if (typeof named !== 'string' && POSITION_PAIRS.has(named[0])) {
      return {
        positionalPair: [named[0], named[1]],
        tex: named[0],
        unit: true,
      };
    }
    const tex = pick(named, context);
    return { bare: tag === 'mo' && SINGLE_TOKEN.test(tex), tex, unit: true };
  }
  const mathcolor = attributes.get('mathcolor');
  if (mathcolor !== undefined) {
    return color(
      mathcolor,
      leaf(element, tag, without(attributes, 'mathcolor'), context, text),
      context
    );
  }
  if (tag === 'mo') {
    if (
      attributes.get('lspace') === '0em' &&
      attributes.get('rspace') === '0em'
    ) {
      const inner = leaf(
        element,
        tag,
        without(attributes, 'lspace', 'rspace'),
        context,
        text
      );
      return group(inner.tex);
    }
    const sized = tables().delimiterSizes[key];
    const delimiter = tables().delimiters[text];
    if (sized !== undefined && attributes.has('minsize') && delimiter) {
      return unit(
        join([sizedName(sized, text, context), pick(delimiter, context)])
      );
    }
    const wrapper = tables().classes[key];
    if (wrapper !== undefined && attributes.size > 0) {
      const inner = leaf(element, tag, new Map(), context, text);
      return unit(`${pick(wrapper, context)}{${inner.tex}}`);
    }
  }
  // KaTeX writes `\not` as U+0338 after the character it crosses out. `\not`
  // is an atom of its own, so a script takes the pair only in braces.
  if (tag === 'mo' && text.length > 1 && text.endsWith('\u0338')) {
    const crossed = leaf(element, tag, attributes, context, text.slice(0, -1));
    return { tex: join(['\\not', crossed.tex]), unit: false };
  }
  const variant = attributes.get('mathvariant');
  // `\mathrm` sets a symbol as an operator, and only `\char` sets it upright
  // as an identifier.
  if (
    tag === 'mi' &&
    variant === 'normal' &&
    attributes.size === 1 &&
    /^[^\p{L}\p{N}]$/u.test(text)
  ) {
    return group(`\\char"${codePoint(text)}`);
  }
  if (variant !== undefined && tag !== 'mo') {
    const font =
      tables().fonts[signatureOf(tag, new Map([['mathvariant', variant]]))];
    if (font === undefined && (tag !== 'mi' || variant !== 'italic')) {
      refuse(element);
    }
    const plain = without(attributes, 'mathvariant');
    const inner =
      tag === 'mi'
        ? letterByLetter(element, plain, context, text)
        : leaf(element, tag, plain, context, text);
    return font === undefined
      ? inner
      : unit(`${pick(font, context)}{${inner.tex}}`);
  }
  for (const name of attributes.keys()) {
    if (!(name in ATTRIBUTE_LOSSES) && name !== 'class') refuse(element);
    const loss = ATTRIBUTE_LOSSES[name];
    if (loss) context.lost.add(loss);
  }
  if (attributes.size > 0) {
    const plain = tables().math[tag]?.[text];
    if (plain !== undefined) {
      const tex = pick(plain, context);
      return { bare: tag === 'mo' && SINGLE_TOKEN.test(tex), tex, unit: true };
    }
  }
  const operator =
    tag === 'mo' ? nameOperator(element, text, context) : undefined;
  if (operator !== undefined) return unit(operator.tex);
  if (text === '') refuse(element);
  const characters = Array.from(text, (ch) =>
    tag === 'mn'
      ? numeral(element, ch, context)
      : character(element, tag, ch, context)
  );
  const tex = join(characters);
  return {
    bare: tag === 'mo' && characters.length === 1 && SINGLE_TOKEN.test(tex),
    tex,
    unit: characters.length === 1 && SINGLE_TOKEN.test(tex),
  };
};

const sizedName = (sized: MathmlTexPick, text: string, context: Context) => {
  if (typeof sized !== 'string' && sized.length === 2) {
    if (OPENING_TEXT.has(text)) return sized[0];
    if (CLOSING_TEXT.has(text)) return sized[1];
  }
  return pick(sized, context);
};

export const mtext = (element: MathmlElementLike, context: Context): Tex => {
  readOrRefuse(element, ['mathcolor', 'mathvariant']);
  const attributes = tokenAttributes(element);
  const mathcolor = attributes.get('mathcolor');
  if (mathcolor !== undefined) {
    return color(
      mathcolor,
      mtextBody(element, without(attributes, 'mathcolor'), context),
      context
    );
  }
  return mtextBody(element, attributes, context);
};

const mtextBody = (
  element: MathmlElementLike,
  attributes: ReadonlyMap<string, string>,
  context: Context
): Tex => {
  const text = textOf(element);
  const key = signatureOf('mtext', attributes);
  const named = tables().math[key]?.[text] ?? tables().spaces.math[key]?.[text];
  if (named !== undefined) return unit(pick(named, context));
  const font = tables().fonts[key];
  if (font === undefined) refuse(element);
  if (attributes.size > 0) {
    return unit(`${pick(font, context)}{${textRun(element, text, context)}}`);
  }
  const spaces = (from: number, to: number) => {
    const parts: string[] = [];
    for (let at = from; at < to;) {
      const match = longest(text.slice(0, to), at, tables().spaces.math.mtext);
      if (match === undefined) {
        context.lost.add('spacing');
        parts.push('\\ ');
        at += 1;
        continue;
      }
      parts.push(pick(match.entry, context));
      at += match.key.length;
    }
    return parts;
  };
  const isSpace = (ch: string) =>
    /^[\s\u00A0\u2000-\u200A\u2063\u205F]$/u.test(ch);
  let start = 0;
  while (start < text.length && isSpace(text[start])) start += 1;
  let end = text.length;
  while (end > start && isSpace(text[end - 1])) end -= 1;
  const parts = [
    ...spaces(0, start),
    ...(end > start
      ? [
          `${pick(font, context)}{${textRun(element, text.slice(start, end), context)}}`,
        ]
      : []),
    ...spaces(end, text.length),
  ];
  if (parts.length === 0) refuse(element);
  const tex = join(parts);
  return { tex, unit: parts.length === 1 };
};

export const mspace = (element: MathmlElementLike, context: Context): Tex => {
  const attributes = readOrRefuse(element, [
    'depth',
    'height',
    'linebreak',
    'mathbackground',
    'width',
  ]);
  const named =
    context.emScale === 1
      ? tables().spaces.math[signatureOf('mspace', attributes)]?.['']
      : undefined;
  const width = emWidth(attributes.get('width'));
  let space = '';
  if (named !== undefined) space = pick(named, context);
  else if (width !== undefined && attributes.size === 1) {
    space = `\\hspace{${roundTripEm(width, context)}}`;
  } else context.lost.add('spacing');
  if (childrenOf(element).length > 0) refuse(element);
  return unit(space);
};

/** An `mo` of letters, such as MathJax's `max`, which MathML Core draws upright. */
const OPERATOR_LETTERS = /^\p{L}{2,}$/u;
export const knownOperator = (
  name: MathmlTexPick | undefined
): Operator | undefined =>
  typeof name === 'string' && name in tables().operators
    ? { displayLimits: tables().operators[name], limitsTex: name, tex: name }
    : undefined;
export const customOperator = (body: string): Operator => ({
  displayLimits: false,
  limitsTex: `\\operatorname*{${body}}`,
  tex: `\\operatorname{${body}}`,
});
export const nameOperator = (
  element: MathmlElementLike,
  text: string,
  context: Context
) =>
  knownOperator(tables().operatorNames[text.replace(/\s/gu, '')]) ??
  (OPERATOR_LETTERS.test(text)
    ? customOperator(
        join(Array.from(text, (ch) => character(element, 'mi', ch, context)))
      )
    : undefined);
